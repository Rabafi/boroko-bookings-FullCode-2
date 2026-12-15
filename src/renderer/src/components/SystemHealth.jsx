import { useState, useEffect, useCallback, useRef } from 'react'
import { Shield, CheckCircle, XCircle, AlertTriangle, RefreshCw, Database, Server, Bell, CreditCard, Users, Activity, Clock, WifiOff } from 'lucide-react'
import { callAdminApi } from '../utils/adminApi'
import {
  DIAGNOSTIC_CONCURRENCY,
  buildDiagnosticHistoryPayload,
  classifyDiagnosticOutcome,
  createDiagnosticRunGuard,
  diagnosticRunStatus,
  mergeDiagnosticResult,
  runDiagnosticPool,
  summarizeDiagnosticResults
} from './command-central/diagnostics.js'

// CC18 check-definition inventory. Each entry states its real coverage:
// what was actually read, its cap/window, and what a success does NOT
// prove. Where the current authority exposes no count-only diagnostic
// (companies, licenses, collections, releases), the full-read coverage is
// labelled instead of being disguised as a cheap probe — replacing those
// needs a scoped aggregate RPC (backend gap, see coverage text).
const CHECKS = [
  { id: 'companies', label: 'Companies Database', detail: 'Company directory and lodge access', icon: Database, method: 'getCompanies', timeout: 20000, expect: 'array', coverage: 'Full company directory read (main caps at 1000 rows). Proves directory reachability and shape only, not freshness.' },
  { id: 'licenses', label: 'License System', detail: 'Subscriptions and entitlements', icon: CreditCard, method: 'getLicenses', timeout: 20000, expect: 'array', coverage: 'License list read (main caps at 500 rows). Reachability and shape only; no count-only diagnostic is exposed.' },
  { id: 'tickets', label: 'Support Tickets', detail: 'Urgent support tickets (bounded probe)', icon: Bell, method: 'getSupportTickets', args: [{ priority: 'Urgent' }], timeout: 20000, expect: 'array', coverage: 'Urgent tickets only (main caps at 200 rows plus messages). An empty list is a valid healthy result for this probe.' },
  { id: 'fleet', label: 'Fleet Health', detail: 'Device heartbeat reporting', icon: Server, method: 'getFleetHealthSummary', timeout: 20000, expect: 'object', allowNull: true, coverage: 'Single aggregate row from get_fleet_health_summary (device counts, 24h stale window). Null means no devices reported yet.' },
  { id: 'activity', label: 'Activity Logs', detail: 'Command Central audit trail', icon: Activity, method: 'getActivityLogs', args: [{ limit: 5 }], timeout: 20000, expect: 'array', coverage: 'Newest 5 audit rows only. Empty means the trail returned no rows in scope, not that no activity happened.' },
  { id: 'mrr', label: 'Subscription Revenue', detail: 'MRR and ARR reporting', icon: CreditCard, method: 'getMrrSummary', timeout: 30000, expect: 'object', coverage: 'Aggregate MRR/ARR RPC result (no row list). Proves the billing aggregate responds.' },
  { id: 'revenue', label: 'Payment Revenue', detail: 'Recent payment reporting (7 days)', icon: CreditCard, method: 'getRevenueSummary', args: [7], timeout: 30000, expect: 'object', coverage: '7-day payment revenue aggregate. Outside the window is not covered.' },
  { id: 'collections', label: 'Collections Queue', detail: 'Outstanding booking balances', icon: CreditCard, method: 'getCollectionsQueue', timeout: 30000, expect: 'object', coverage: 'Full collections queue RPC (no limit parameter is exposed). Reachability only; the queue itself is read on the Finance surface.' },
  { id: 'releases', label: 'Release Management', detail: 'Desktop update rollout service', icon: Server, method: 'getReleases', timeout: 20000, expect: 'array', coverage: 'All releases for the runtime product. Reachability only; rollout state is reviewed under Releases.' },
  { id: 'notifications', label: 'Notification Inbox', detail: 'Admin notification delivery (newest 1)', icon: Bell, method: 'getNotifications', args: [{ limit: 1 }], timeout: 20000, expect: 'array', coverage: 'Newest 1 notification. Backend gap: the domain also returns [] on internal error, so empty can overstate health.' },
  { id: 'automation', label: 'Automation Rules', detail: 'Scheduled admin alerts (aggregate)', icon: Activity, method: 'getNotificationEventSummary', timeout: 20000, expect: 'object', coverage: 'Aggregate counts only: active rules and events in the last 7 days. Does not list rules.' },
  { id: 'diagnostic-counts', label: 'Scoped Diagnostic Counts', detail: 'Narrow per-source counts (companies, licenses, urgent tickets, failed devices, overdue leads)', icon: Activity, method: 'getDiagnosticCounts', args: [null], timeout: 20000, expect: 'object', coverage: 'One narrow counts RPC; each section reports its own availability — an unavailable section is never a zero. Point-in-time at generated_at; transport success alone does not prove freshness.' },
  { id: 'search', label: 'Global Search', detail: 'Cross-system search (single-term probe)', icon: Users, method: 'globalSearch', args: ['health-check-probe', 1], timeout: 30000, expect: 'object', coverage: 'Documented sentinel probe: one term, limit 1 per source table. Proves the search RPC and result shape respond; it does not prove index completeness or freshness. No dedicated ping exists (backend gap).' },
  { id: 'surfaces', label: 'App & Website Surfaces', detail: 'Desktop, PWA, POS, and website telemetry', icon: Server, method: 'getSurfaceIntelligence', timeout: 30000, expect: 'object', coverage: 'Capped aggregate snapshot (1000-row cap per source, 30/90-day windows; capped sources are labelled lower bounds). Reachability only.' },
]

const CONCURRENCY = DIAGNOSTIC_CONCURRENCY

function withTimeout(promise, timeout, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`${label} did not respond within ${Math.round(timeout / 1000)} seconds`)
      error.__diagnosticTimeout = true
      reject(error)
    }, timeout)
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) }
    )
  })
}

async function executeCheck(check, runId = null) {
  const start = Date.now()
  let outcome
  try {
    const result = await withTimeout(
      callAdminApi(check.method, check.args || [], {}),
      check.timeout,
      check.label
    )
    outcome = { type: 'resolved', result }
  } catch (error) {
    outcome = error?.__diagnosticTimeout
      ? { type: 'timeout', timeoutMs: check.timeout, label: check.label }
      : { type: 'rejected', error }
  }
  const classified = classifyDiagnosticOutcome(check, outcome, {
    elapsedMs: Date.now() - start,
    checkedAt: new Date().toISOString(),
    runId,
    timeoutMs: check.timeout
  })
  // A timed-out attempt that resolves late is discarded by the race above;
  // the run guard in the caller additionally drops superseded settlements.
  return { ...classified, source: check.method, rowCount: classified.rowCount }
}

function newRunId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  return uuid ? `run-${uuid}` : `run-${Date.now()}`
}

export default function SystemHealth() {
  const [results, setResults] = useState({})
  const [loading, setLoading] = useState(false)
  const [runningAt, setRunningAt] = useState(null)
  const [historyState, setHistoryState] = useState(null)
  const [historyRows, setHistoryRows] = useState([])
  const [historyLoadState, setHistoryLoadState] = useState(null)

  const loadHistory = useCallback(async () => {
    const result = await callAdminApi('listCommandCentralHealthRuns', [20], {})
    if (result?.unavailable || result?.ok === false || result?.error) {
      setHistoryLoadState({ ok: false, error: result.error || 'Diagnostic history is unavailable.' })
      return
    }
    setHistoryRows(Array.isArray(result) ? result : [])
    setHistoryLoadState({ ok: true })
  }, [])

  const guardRef = useRef(null)
  if (!guardRef.current) guardRef.current = createDiagnosticRunGuard()
  // Exact snapshot payload of the last completed run, kept so a failed
  // history write can be retried without re-running (or mixing) checks.
  const historyPayloadRef = useRef(null)

  const recordHistory = useCallback(async (payload) => {
    let historyResult
    try {
      historyResult = await callAdminApi('recordCommandCentralHealthRun', [payload], {})
    } catch (error) {
      historyResult = { ok: false, error: error?.message || 'Diagnostic history could not be recorded.' }
    }
    if (historyResult?.ok) {
      setHistoryState({ ok: true, runId: historyResult.run_id })
      await loadHistory()
    } else {
      // Results stay visible; only the recording is outstanding.
      setHistoryState({ ok: false, error: historyResult?.error || 'Diagnostic history could not be recorded.' })
    }
    return historyResult
  }, [loadHistory])

  const runOne = useCallback(async (check) => {
    const token = guardRef.current.begin(`check:${check.id}`)
    const runId = newRunId()
    setResults(current => ({ ...current, [check.id]: { id: check.id, status: 'running', lastVerified: mergeDiagnosticResult(current[check.id], { validated: false }).lastVerified } }))
    const result = await executeCheck(check, runId)
    if (!guardRef.current.isCurrent(token)) return // superseded or cancelled: never overwrite the newer attempt
    setResults(current => ({ ...current, [check.id]: mergeDiagnosticResult(current[check.id], result) }))
  }, [])

  const runChecks = useCallback(async () => {
    const token = guardRef.current.begin('diagnostics-run')
    const runId = newRunId()
    const startedAt = new Date()
    setLoading(true)
    setHistoryState(null)
    historyPayloadRef.current = null
    setRunningAt(startedAt)
    setResults(current => Object.fromEntries(CHECKS.map(check => [check.id, {
      id: check.id,
      status: 'pending',
      lastVerified: mergeDiagnosticResult(current[check.id], { validated: false }).lastVerified
    }])))

    const { results: runResults } = await runDiagnosticPool(
      CHECKS,
      (check) => executeCheck(check, runId),
      {
        concurrency: CONCURRENCY,
        isCurrent: () => guardRef.current.isCurrent(token),
        onSettled: (result) => {
          setResults(current => ({ ...current, [result.id]: mergeDiagnosticResult(current[result.id], result) }))
        }
      }
    )
    // Cancelled or superseded runs record no history and do not end the
    // newer run's loading state.
    if (!guardRef.current.isCurrent(token)) return

    const payload = buildDiagnosticHistoryPayload({
      startedAt,
      completedAt: new Date(),
      results: runResults
    })
    historyPayloadRef.current = payload
    await recordHistory(payload)
    if (guardRef.current.isCurrent(token)) setLoading(false)
  }, [recordHistory])

  const cancelRun = useCallback(() => {
    guardRef.current.invalidate()
    setLoading(false)
    setResults(current => {
      const next = { ...current }
      for (const check of CHECKS) {
        const row = next[check.id]
        if (row && ['pending', 'running'].includes(row.status)) {
          const lastVerified = row.lastVerified || null
          next[check.id] = lastVerified
            ? { ...lastVerified, id: check.id, lastVerified, coverage: check.coverage }
            : { id: check.id, status: 'pending', lastVerified: null, coverage: check.coverage }
        }
      }
      return next
    })
  }, [])

  const retryHistory = useCallback(() => {
    if (historyPayloadRef.current) recordHistory(historyPayloadRef.current)
  }, [recordHistory])

  useEffect(() => {
    runChecks()
    loadHistory()
    return () => { guardRef.current.invalidate() }
  }, [loadHistory, runChecks])

  const summary = summarizeDiagnosticResults(Object.values(results))
  const completed = Object.values(results).filter(result => !['pending', 'running'].includes(result.status))
  const healthy = summary.healthy
  const slow = summary.slow
  const failed = summary.notValidated
  const allHealthy = summary.completed === CHECKS.length && failed === 0 && slow === 0
  const runStatusLabel = summary.completed === CHECKS.length ? diagnosticRunStatus(completed) : null

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <Shield className="text-purple-400" size={20} />
            <h2 className="text-white font-semibold text-lg">Command Central Diagnostics</h2>
          </div>
          <p className="text-xs text-gray-500 mt-1">Checks whether each admin service responds, and states exactly what each check covers. A reachable service is not proof its data is fresh. This does not alter business data.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {loading && (
            <button onClick={cancelRun}
              className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors flex items-center gap-1">
              <XCircle size={12} /> Cancel
            </button>
          )}
          <button onClick={runChecks} disabled={loading}
            className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-50 flex items-center gap-1">
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> {loading ? `${completed.length}/${CHECKS.length}` : 'Run All'}
          </button>
        </div>
      </div>

      {runningAt && <p className="text-[10px] text-gray-500">Last started: {runningAt.toLocaleString()}{runStatusLabel ? ` · run ${runStatusLabel}` : ''}</p>}
      {historyState && (
        <p className={`text-[10px] ${historyState.ok ? 'text-emerald-500' : 'text-amber-400'}`}>
          {historyState.ok ? `Diagnostic history recorded · ${historyState.runId}` : `History unavailable · ${historyState.error} Results above are kept.`}
          {!historyState.ok && (
            <button onClick={retryHistory} className="ml-2 text-gray-300 hover:text-white underline">Retry recording history</button>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5 text-[10px]">
        <LegendChip label="Healthy" count={summary.healthy} className="text-green-300 border-green-900/50 bg-green-950/30" />
        <LegendChip label="Slow" count={summary.slow} className="text-amber-300 border-amber-900/50 bg-amber-950/30" />
        <LegendChip label="Failed" count={summary.failed} className="text-red-300 border-red-900/50 bg-red-950/30" />
        <LegendChip label="Denied" count={summary.denied} className="text-amber-300 border-amber-900/50 bg-amber-950/30" />
        <LegendChip label="Unsupported" count={summary.unsupported} className="text-gray-300 border-gray-700 bg-gray-800" />
        <LegendChip label="Offline" count={summary.offline} className="text-gray-300 border-gray-700 bg-gray-800" />
        <LegendChip label="Timed out" count={summary.timedOut} className="text-amber-300 border-amber-900/50 bg-amber-950/30" />
        <LegendChip label="Malformed" count={summary.malformed} className="text-red-300 border-red-900/50 bg-red-950/30" />
        <span className="text-gray-500 self-center">Denied, unsupported and offline are not failures. Last verified values are kept below each row.</span>
      </div>

      <div className="bg-gray-800 rounded-xl p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <div>
            <p className="text-sm text-white font-medium">Recent diagnostic runs</p>
            <p className="text-[10px] text-gray-500">Server-recorded summaries only; individual evidence is bounded and sanitized.</p>
          </div>
          {historyLoadState?.ok && <span className="text-[10px] text-gray-500">{historyRows.length} recorded</span>}
        </div>
        {historyLoadState?.error && <p className="text-xs text-amber-400">History unavailable · {historyLoadState.error}</p>}
        {!historyLoadState?.error && historyRows.length === 0 && <p className="text-xs text-gray-500">No recorded runs are available yet.</p>}
        {historyRows.length > 0 && (
          <div className="space-y-2">
            {historyRows.slice(0, 5).map((run) => (
              <div key={run.id} className="flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <p className="text-gray-300 truncate">{run.created_at ? new Date(run.created_at).toLocaleString() : 'Unknown time'}</p>
                  <p className="text-[10px] text-gray-500">{run.actor_email || 'Master administrator'} · {run.id}</p>
                </div>
                <span className={run.status === 'healthy' ? 'text-emerald-400' : run.status === 'degraded' ? 'text-amber-400' : 'text-red-400'}>{run.status || 'unknown'}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Summary label="Completed" value={`${completed.length}/${CHECKS.length}`} color="text-white" />
        <Summary label="Healthy" value={healthy} color="text-green-400" />
        <Summary label="Slow" value={slow} color="text-amber-400" />
        <Summary label="Not verified" value={failed} color={failed ? 'text-red-400' : 'text-green-400'} />
      </div>

      {completed.length > 0 && (
        <div className={`rounded-xl p-4 flex items-start gap-3 ${
          allHealthy ? 'bg-green-950/30 border border-green-900/40' :
          failed ? 'bg-red-950/30 border border-red-900/40' :
          'bg-amber-950/30 border border-amber-900/40'
        }`}>
          {allHealthy ? <CheckCircle size={16} className="text-green-400 mt-0.5" /> :
            failed ? <XCircle size={16} className="text-red-400 mt-0.5" /> :
              <AlertTriangle size={16} className="text-amber-400 mt-0.5" />}
          <div>
            <p className={`text-sm font-medium ${allHealthy ? 'text-green-300' : failed ? 'text-red-300' : 'text-amber-300'}`}>
              {allHealthy ? 'All Command Central services responded normally.' :
                failed ? `${failed} service${failed === 1 ? '' : 's'} could not be verified.` :
                  `${slow} service${slow === 1 ? '' : 's'} responded slowly.`}
            </p>
            <p className="text-xs text-gray-400 mt-1">
              A slow or failed diagnostic does not mean financial data is wrong. Retry that service and review its exact message.
            </p>
          </div>
        </div>
      )}

      <div className="bg-gray-800 rounded-xl overflow-hidden">
        <div className="divide-y divide-gray-700">
          {CHECKS.map(check => {
            const result = results[check.id]
            const Icon = check.icon
            return (
              <div key={check.id} className="px-4 py-3 flex items-center gap-3">
                <Icon size={14} className="text-gray-400 shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white">{check.label}</p>
                  <p className="text-[10px] text-gray-500">{check.detail}</p>
                  <p className="text-[10px] text-gray-500 mt-1">Coverage: {result?.coverage || check.coverage}</p>
                  {result?.sourceTime && <p className="text-[10px] text-gray-500 mt-1">Source evidence up to {new Date(result.sourceTime).toLocaleString()}</p>}
                  {result?.checkedAt && result?.validated && !result?.sourceTime && <p className="text-[10px] text-gray-500 mt-1">No source timestamp in response — freshness unknown</p>}
                  {result?.error && <p className="text-[10px] text-red-400 mt-1">{result.error}</p>}
                  {result?.remediation && <p className="text-[10px] text-amber-300/80 mt-1">{result.remediation}</p>}
                  {result && !result.error && result.rowCount != null && <p className="text-[10px] text-gray-500 mt-1">{result.rowCount} record{result.rowCount === 1 ? '' : 's'} returned</p>}
                  {result?.lastVerified && result?.validated !== true && (
                    <p className="text-[10px] text-gray-500 mt-1">
                      Last verified {result.lastVerified.status || 'healthy'} at {result.lastVerified.checkedAt ? new Date(result.lastVerified.checkedAt).toLocaleString() : 'unknown time'}
                      {result.lastVerified.sourceTime ? ` · source evidence up to ${new Date(result.lastVerified.sourceTime).toLocaleString()}` : ''}
                    </p>
                  )}
                </div>
                <Status result={result} />
                {result && !['pending', 'running'].includes(result.status) && (
                  <button onClick={() => runOne(check)} disabled={result.status === 'running'}
                    className="text-[10px] text-gray-400 hover:text-white underline">
                    Retry
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Summary({ label, value, color }) {
  return (
    <div className="bg-gray-800 rounded-xl p-3">
      <p className="text-[10px] uppercase text-gray-400 font-semibold">{label}</p>
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
    </div>
  )
}

function LegendChip({ label, count, className }) {
  return (
    <span className={`rounded-full border px-2 py-0.5 font-semibold ${className} ${count === 0 ? 'opacity-40' : ''}`}>
      {label} {count}
    </span>
  )
}

function Status({ result }) {
  if (!result || result.status === 'pending') return <span className="text-[10px] text-gray-500">Waiting</span>
  if (result.status === 'running') return <RefreshCw size={14} className="text-purple-400 animate-spin" />

  const config = {
    healthy: { label: 'Healthy', color: 'text-green-400', icon: CheckCircle },
    slow: { label: 'Slow', color: 'text-amber-400', icon: Clock },
    failed: { label: 'Failed', color: 'text-red-400', icon: XCircle },
    denied: { label: 'Denied', color: 'text-amber-400', icon: AlertTriangle },
    unsupported: { label: 'Unsupported', color: 'text-gray-400', icon: AlertTriangle },
    offline: { label: 'Offline', color: 'text-gray-400', icon: WifiOff },
    timed_out: { label: 'Timed out', color: 'text-amber-400', icon: Clock },
    malformed: { label: 'Malformed', color: 'text-red-400', icon: AlertTriangle },
  }[result.status] || { label: result.status, color: 'text-gray-400', icon: AlertTriangle }
  const Icon = config.icon

  return (
    <div className={`flex items-center gap-1.5 ${config.color} shrink-0`}>
      <span className="text-[10px]">{result.ms != null ? `${result.ms}ms · ` : ''}{config.label}</span>
      <Icon size={14} />
    </div>
  )
}
