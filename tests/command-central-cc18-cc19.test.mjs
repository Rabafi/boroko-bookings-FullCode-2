import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  DIAGNOSTIC_CONCURRENCY,
  buildDiagnosticHistoryPayload,
  classifyDiagnosticOutcome,
  createDiagnosticRunGuard,
  diagnosticRunStatus,
  extractDiagnosticSourceTime,
  mergeDiagnosticResult,
  runDiagnosticPool,
  summarizeDiagnosticResults
} from '../src/renderer/src/components/command-central/diagnostics.js'
import {
  companyForDevice,
  deviceNextStep,
  deviceTimelineKey,
  joinDeviceTimeline,
  nextDeviceSort,
  pruneStaleDeviceSelection,
  sortDeviceTimeline
} from '../src/renderer/src/components/command-central/deviceTimeline.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const CHECKED_AT = '2026-12-14T09:00:00.000Z'

function check(overrides = {}) {
  return { id: 'fleet', method: 'getFleetHealthSummary', timeout: 20000, expect: 'object', coverage: 'aggregate', ...overrides }
}
function classify(checkDef, outcome, ctx = {}) {
  return classifyDiagnosticOutcome(checkDef, outcome, { elapsedMs: 120, checkedAt: CHECKED_AT, runId: 'run-1', ...ctx })
}

// ── CC18 classification: valid empty, denied, unsupported, offline, malformed ──

test('CC18-A valid empty success is validated healthy, distinct from every failure', () => {
  const emptyArray = classify(check({ expect: 'array' }), { type: 'resolved', result: [] })
  assert.equal(emptyArray.status, 'healthy')
  assert.equal(emptyArray.validated, true)
  assert.equal(emptyArray.empty, true)
  assert.equal(emptyArray.rowCount, 0)
  assert.equal(emptyArray.supported, true)
  assert.equal(emptyArray.authorised, true)

  const nullSummary = classify(check({ allowNull: true }), { type: 'resolved', result: null })
  assert.equal(nullSummary.status, 'healthy')
  assert.equal(nullSummary.validated, true)
  assert.equal(nullSummary.empty, true)

  const delayed = classify(check(), { type: 'resolved', result: { ok: true, total_devices: 3 } }, { elapsedMs: 9000 })
  assert.equal(delayed.status, 'slow')
  assert.equal(delayed.validated, true)
})

test('CC18 denied, unsupported, offline and timed-out are distinct from failure', () => {
  const denied = classify(check(), { type: 'rejected', error: new Error('Access denied: super_admin required') })
  assert.equal(denied.status, 'denied')
  assert.equal(denied.validated, false)
  assert.equal(denied.authorised, false)
  assert.equal(denied.supported, true)
  assert.match(denied.remediation, /permission/i)

  const deniedEnvelope = classify(check(), { type: 'resolved', result: { ok: false, error: 'Access denied: admin only' } })
  assert.equal(deniedEnvelope.status, 'denied')

  const unsupported = classify(check(), { type: 'resolved', result: { unavailable: true, error: 'Command Central API "x" is unavailable. Restart or update the desktop app.' } })
  assert.equal(unsupported.status, 'unsupported')
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.validated, false)

  const unsupportedMethod = classify(check(), { type: 'rejected', error: new Error('method_unavailable') })
  assert.equal(unsupportedMethod.status, 'unsupported')

  const offline = classify(check(), { type: 'rejected', error: new Error('Command Central companies require an online connection') })
  assert.equal(offline.status, 'offline')
  assert.equal(offline.validated, false)

  const timedOut = classify(check(), { type: 'timeout', timeoutMs: 20000 })
  assert.equal(timedOut.status, 'timed_out')
  assert.equal(timedOut.validated, false)
  assert.match(timedOut.error, /did not respond/)

  const failed = classify(check(), { type: 'resolved', result: { ok: false, error: 'RPC exploded' } })
  assert.equal(failed.status, 'failed')
})

test('CC18 malformed shapes are malformed, never healthy empty', () => {
  assert.equal(classify(check({ expect: 'array' }), { type: 'resolved', result: { ok: true } }).status, 'malformed')
  assert.equal(classify(check({ expect: 'array' }), { type: 'resolved', result: [7] }).status, 'malformed')
  assert.equal(classify(check(), { type: 'resolved', result: null }).status, 'malformed')
  assert.equal(classify(check(), { type: 'resolved', result: 'raw scalar' }).status, 'malformed')
  assert.equal(classify(check({ expect: 'object' }), { type: 'resolved', result: [] }).status, 'malformed')
})

test('CC18 source time comes from payload evidence, and transport success alone proves no freshness', () => {
  const withEvidence = classify(check({ expect: 'array' }), {
    type: 'resolved',
    result: [{ reported_at: '2026-12-14T07:00:00Z' }, { reported_at: '2026-12-14T08:30:00Z' }]
  })
  assert.equal(withEvidence.validated, true)
  assert.equal(withEvidence.sourceTime, '2026-12-14T08:30:00.000Z')
  assert.equal(extractDiagnosticSourceTime({ generated_at: '2026-12-14T06:00:00Z' }), '2026-12-14T06:00:00.000Z')

  const noEvidence = classify(check(), { type: 'resolved', result: { ok: true, mrr: 10 } })
  assert.equal(noEvidence.validated, true)
  assert.equal(noEvidence.sourceTime, null, 'validated shape with no payload timestamp stays freshness-unknown')
})

test('CC18 last verified value survives denied/offline/timed-out retries and updates only on validation', () => {
  const healthy = classify(check(), { type: 'resolved', result: { ok: true, generated_at: '2026-12-14T08:00:00Z' } })
  const mergedHealthy = mergeDiagnosticResult(undefined, healthy)
  assert.equal(mergedHealthy.lastVerified.status, 'healthy')
  assert.equal(mergedHealthy.lastVerified.checkedAt, CHECKED_AT)

  for (const outcome of [
    { type: 'rejected', error: new Error('Access denied') },
    { type: 'rejected', error: new Error('requires an online connection') },
    { type: 'timeout', timeoutMs: 20000 },
    { type: 'rejected', error: new Error('boom') }
  ]) {
    const next = classify(check(), outcome, { checkedAt: '2026-12-14T10:00:00.000Z' })
    const merged = mergeDiagnosticResult(mergedHealthy, next)
    assert.equal(merged.validated, false)
    assert.equal(merged.lastVerified.status, 'healthy', `${next.status} must not overwrite last verified`)
    assert.equal(merged.lastVerified.checkedAt, CHECKED_AT)
    assert.equal(merged.lastVerified.sourceTime, '2026-12-14T08:00:00.000Z')
  }

  const slow = classify(check(), { type: 'resolved', result: { ok: true } }, { elapsedMs: 8000, checkedAt: '2026-12-14T11:00:00.000Z' })
  const mergedSlow = mergeDiagnosticResult(mergedHealthy, slow)
  assert.equal(mergedSlow.lastVerified.status, 'slow')
  assert.equal(mergedSlow.lastVerified.checkedAt, '2026-12-14T11:00:00.000Z')
})

// ── CC18 run guard + bounded pool ─────────────────────────────────────────────

test('CC18 run guard: per-key sequences survive full-run tokens, cancel invalidates all, A-B-A stays stale', () => {
  const guard = createDiagnosticRunGuard()
  const full = guard.begin('diagnostics-run')
  const retry = guard.begin('check:fleet')
  assert.equal(guard.isCurrent(full), true, 'a row retry must not invalidate the full run token')
  assert.equal(guard.isCurrent(retry), true)

  const firstA = guard.begin('check:fleet')
  guard.begin('check:other')
  const secondA = guard.begin('check:fleet')
  assert.equal(guard.isCurrent(firstA), false, 'first A stays stale after A-B-A')
  assert.equal(guard.isCurrent(secondA), true)
  assert.equal(guard.isCurrent(full), true)

  guard.invalidate()
  assert.equal(guard.isCurrent(full), false)
  assert.equal(guard.isCurrent(secondA), false)
})

test('CC18 bounded pool never exceeds three in flight and keeps check order', async () => {
  assert.equal(DIAGNOSTIC_CONCURRENCY, 3)
  const checks = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}` }))
  let active = 0
  let peak = 0
  const settled = []
  const { results, dropped } = await runDiagnosticPool(checks, async (c) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active -= 1
    return { id: c.id, status: 'healthy' }
  }, { concurrency: DIAGNOSTIC_CONCURRENCY, onSettled: (r) => settled.push(r.id) })
  assert.ok(peak <= 3, `peak concurrency ${peak} must stay bounded at 3`)
  assert.ok(peak >= 2, 'pool must actually run checks in parallel')
  assert.deepEqual(results.map((r) => r.id), checks.map((c) => c.id))
  assert.deepEqual(settled.sort(), checks.map((c) => c.id).sort())
  assert.equal(dropped, false)
})

test('CC18 superseded settlements are dropped and never reach onSettled or the snapshot', async () => {
  const checks = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  let current = true
  let resolveFirst
  const firstPromise = new Promise((resolve) => { resolveFirst = resolve })
  const seen = []
  const poolPromise = runDiagnosticPool(checks, (c) => (
    c.id === 'a' ? firstPromise.then(() => ({ id: 'a', status: 'failed' })) : Promise.resolve({ id: c.id, status: 'healthy' })
  ), { concurrency: 1, isCurrent: () => current, onSettled: (r) => seen.push(r.id) })
  // New run supersedes while check a is still in flight.
  current = false
  resolveFirst()
  const { results, dropped } = await poolPromise
  assert.equal(dropped, true)
  assert.deepEqual(results, [])
  assert.deepEqual(seen, [], 'late settlement from the old run must not be applied')
})

test('CC18-B history payload is built from one snapshot with distinct categories; summary counts every status', () => {
  const results = [
    classify(check({ id: 'ok' }), { type: 'resolved', result: [] }, {}),
    classify(check({ id: 'denied' }), { type: 'rejected', error: new Error('Access denied: admin only') }),
    classify(check({ id: 'slow' }), { type: 'resolved', result: { ok: true } }, { elapsedMs: 9000 })
  ]
  // give the first a rowCount-bearing shape
  results[0] = classify(check({ id: 'ok', expect: 'array' }), { type: 'resolved', result: [{ id: 1 }] })
  const payload = buildDiagnosticHistoryPayload({ startedAt: new Date('2026-12-14T09:00:00Z'), completedAt: new Date('2026-12-14T09:01:00Z'), results })
  assert.equal(payload.status, 'degraded', 'denied without failure degrades, not fails, the run')
  assert.equal(payload.results.length, 3)
  assert.equal(payload.results[0].row_count, 1)
  assert.equal(payload.results[1].error_code, 'denied')
  assert.match(payload.results[1].error_message, /Access denied/)
  assert.equal(payload.results[1].coverage, 'aggregate')

  const summary = summarizeDiagnosticResults([
    { status: 'healthy' }, { status: 'slow' }, { status: 'failed' }, { status: 'denied' },
    { status: 'unsupported' }, { status: 'offline' }, { status: 'timed_out' }, { status: 'malformed' },
    { status: 'running' }, { status: 'pending' }
  ])
  assert.deepEqual(
    { completed: summary.completed, healthy: summary.healthy, notValidated: summary.notValidated },
    { completed: 8, healthy: 1, notValidated: 6 }
  )
  assert.equal(summary.timedOut, 1)
  assert.equal(diagnosticRunStatus([{ status: 'malformed' }]), 'failed')
  assert.equal(diagnosticRunStatus([{ status: 'healthy' }]), 'healthy')
  assert.equal(diagnosticRunStatus([]), 'failed')
})

test('CC18 SystemHealth inventory uses bounded probes and labels uncovered reads honestly', () => {
  const health = read('src/renderer/src/components/SystemHealth.jsx')
  assert.match(health, /method: 'getNotificationEventSummary'/, 'automation check is the aggregate summary, not the full rules list')
  assert.doesNotMatch(health, /method: 'getNotificationRules'/)
  assert.match(health, /args: \[\{ priority: 'Urgent' \}\]/, 'tickets probe is narrowed to urgent tickets')
  assert.match(health, /args: \[\{ limit: 1 \}\]/, 'notifications probe reads one row')
  assert.match(health, /'health-check-probe'/, 'search probe is a documented sentinel, limit 1')
  assert.match(health, /coverage: 'Full company directory read \(main caps at 1000 rows\)/)
  assert.match(health, /createDiagnosticRunGuard/)
  assert.match(health, /mergeDiagnosticResult/)
  assert.match(health, /buildDiagnosticHistoryPayload/)
  assert.match(health, /Retry recording history/, 'failed history write keeps results and offers a safe retry')
  assert.match(health, /recordCommandCentralHealthRun/)
  assert.match(health, /listCommandCentralHealthRuns/)
  assert.match(health, /Recent diagnostic runs/)
  assert.match(health, /Last verified/)
})

test('CC18 SurfaceIntelligence shows labelled subsets with drill-down and separate signals', () => {
  const surface = read('src/renderer/src/components/SurfaceIntelligence.jsx')
  assert.doesNotMatch(surface, /\.slice\(0, 5\)/, 'silent top-five suppression is gone')
  assert.match(surface, /showing \$\{entries\.length\} of \$\{allEntries\.length\}/)
  assert.match(surface, /Show all \{allEntries\.length\} categories/)
  assert.match(surface, /SurfaceSignals/)
  assert.match(surface, /heartbeat_at/)
  assert.match(surface, /last_successful_sync_at/)
  assert.match(surface, /Not reported by this source/)
  assert.match(surface, /Source coverage/)
  assert.match(surface, /lower bounds/)
  assert.match(surface, /No signal — unknown/, 'no signal is unknown, not quiet')

  const taskcenter = read('src/main/domains/taskcenter.js')
  assert.match(taskcenter, /SURFACE_SOURCE_LIMIT = 1000/)
  assert.match(taskcenter, /capped: rowsReturned >= limit/)
  assert.match(taskcenter, /app_version_status: 'not-reported'/)
  assert.match(taskcenter, /emptyStatus = 'unknown'/, 'device surfaces default to unknown when there is no signal')
  assert.match(taskcenter, /capped_sources/)
  assert.match(taskcenter, /surfaceCoverage\(deviceRes, 'device_health_reports', null\)/)
})

// ── CC19 timeline join ───────────────────────────────────────────────────────

const NOW = Date.parse('2026-12-14T09:00:00Z')

test('CC19-A join keys on scoped lodge+device: same device name/id in two lodges stays separate', () => {
  assert.equal(deviceTimelineKey('lodge-a', 'dev-1'), 'lodge-a|dev-1')
  assert.equal(deviceTimelineKey(null, 'dev-1'), null)
  assert.equal(deviceTimelineKey('lodge-a', ''), null)

  const { devices } = joinDeviceTimeline({
    overviewRows: [
      { lodge_id: 'lodge-a', lodge_name: 'Same Name', device_id: 'dev-1', client_type: 'desktop', reported_at: '2026-12-12T08:00:00Z', stale: true, pending_queue: 0, failed_queue: 0, unresolved: 0, sync_ready: true, last_sync_at: '2026-12-14T08:00:00Z', reconciliation: 'clear' },
      { lodge_id: 'lodge-b', lodge_name: 'Same Name', device_id: 'dev-1', client_type: 'desktop', reported_at: '2026-12-14T08:30:00Z', stale: false, pending_queue: 2, failed_queue: 3, unresolved: 1, sync_ready: true, last_sync_at: '2026-12-14T07:00:00Z', reconciliation: 'clear' }
    ],
    syncRows: [
      { lodge_id: 'lodge-a', lodge_name: 'Same Name', device_id: 'dev-1', client_type: 'desktop', reported_at: '2026-12-12T08:00:00Z', pending_queue_count: 0, failed_queue_count: 0, unresolved_local_count: 0, replay_auth_ready: true, last_successful_sync_at: '2026-12-14T08:00:00Z', reconciliation_state: 'clear', top_fault_types: [] },
      { lodge_id: 'lodge-b', lodge_name: 'Same Name', device_id: 'dev-1', client_type: 'desktop', reported_at: '2026-12-14T08:30:00Z', pending_queue_count: 2, failed_queue_count: 3, unresolved_local_count: 1, replay_auth_ready: true, last_successful_sync_at: '2026-12-14T07:00:00Z', reconciliation_state: 'clear', top_fault_types: ['sync'] }
    ]
  })
  assert.equal(devices.length, 2, 'identical device_id under different lodges must not merge')
  const a = devices.find((d) => d.lodgeId === 'lodge-a')
  const b = devices.find((d) => d.lodgeId === 'lodge-b')
  assert.deepEqual(a.reportingSources.sort(), ['fleet-health', 'sync-queue'])
  assert.equal(a.heartbeatAt, '2026-12-12T08:00:00.000Z')
  assert.equal(a.lastSyncAt, '2026-12-14T08:00:00.000Z')
  assert.equal(b.failed, 3)
  assert.equal(b.version, null)
  assert.equal(b.versionStatus, 'not-reported')
})

test('CC19 rows missing lodge or device id never join by name and stay visible as unjoinable', () => {
  const { devices, unjoinableCount } = joinDeviceTimeline({
    overviewRows: [
      { lodge_id: null, lodge_name: 'Ghost Lodge', device_id: 'dev-x', reported_at: '2026-12-14T08:00:00Z' },
      { lodge_id: 'lodge-a', lodge_name: 'Ghost Lodge', device_id: null, reported_at: '2026-12-14T08:00:00Z' }
    ],
    syncRows: [
      { lodge_id: null, lodge_name: 'Ghost Lodge', device_id: 'dev-x', reported_at: '2026-12-14T08:05:00Z' }
    ]
  })
  assert.equal(devices.length, 3)
  assert.equal(unjoinableCount, 3)
  assert.ok(devices.every((d) => d.joinable === false && d.key === null))
})

test('CC19-C rows present in only one source keep that source and null everything else', () => {
  const { devices } = joinDeviceTimeline({
    overviewRows: [{ lodge_id: 'lodge-a', device_id: 'only-overview', reported_at: '2026-12-14T08:00:00Z', last_sync_at: null, pending_queue: 4, failed_queue: 0, unresolved: 0, sync_ready: false, reconciliation: 'unknown' }],
    syncRows: [{ lodge_id: 'lodge-a', device_id: 'only-sync', reported_at: '2026-12-14T08:10:00Z', last_successful_sync_at: '2026-12-14T08:05:00Z', pending_queue_count: 1, failed_queue_count: 2, unresolved_local_count: 3, replay_auth_ready: true, reconciliation_state: 'mismatch' }]
  })
  const overviewOnly = devices.find((d) => d.deviceId === 'only-overview')
  const syncOnly = devices.find((d) => d.deviceId === 'only-sync')
  assert.deepEqual(overviewOnly.reportingSources, ['fleet-health'])
  assert.equal(overviewOnly.lastSyncAt, null)
  assert.deepEqual(syncOnly.reportingSources, ['sync-queue'])
  assert.equal(syncOnly.failed, 2)
  assert.equal(syncOnly.reconciliation, 'mismatch')
})

test('CC19 sorting keeps unknown heartbeat/sync/version/counts last in both directions', () => {
  const rows = [
    { entryId: 'lodge-a|new', heartbeatAt: '2026-12-14T08:00:00Z', lastSyncAt: '2026-12-14T08:00:00Z', pending: 5, failed: 0, unresolved: 0, version: null },
    { entryId: 'lodge-a|old', heartbeatAt: '2026-12-13T08:00:00Z', lastSyncAt: null, pending: null, failed: 2, unresolved: null, version: null },
    { entryId: 'lodge-a|none', heartbeatAt: null, lastSyncAt: null, pending: 1, failed: null, unresolved: 7, version: null }
  ]
  assert.deepEqual(sortDeviceTimeline(rows, { field: 'heartbeatAt', direction: 'desc' }).map((d) => d.entryId), ['lodge-a|new', 'lodge-a|old', 'lodge-a|none'])
  assert.deepEqual(sortDeviceTimeline(rows, { field: 'heartbeatAt', direction: 'asc' }).map((d) => d.entryId), ['lodge-a|old', 'lodge-a|new', 'lodge-a|none'], 'unknown stays last even ascending')
  assert.deepEqual(sortDeviceTimeline(rows, { field: 'lastSyncAt', direction: 'asc' }).map((d) => d.entryId), ['lodge-a|new', 'lodge-a|none', 'lodge-a|old'])
  assert.deepEqual(sortDeviceTimeline(rows, { field: 'pending', direction: 'asc' }).map((d) => d.entryId), ['lodge-a|none', 'lodge-a|new', 'lodge-a|old'])
  // Version is unknown for every current source: stable by entry id, never invented.
  assert.deepEqual(sortDeviceTimeline(rows, { field: 'version', direction: 'desc' }).map((d) => d.entryId), ['lodge-a|new', 'lodge-a|none', 'lodge-a|old'])
  assert.deepEqual(nextDeviceSort({ field: 'pending', direction: 'desc' }, 'pending'), { field: 'pending', direction: 'asc' })
  assert.deepEqual(nextDeviceSort({ field: 'pending', direction: 'asc' }, 'failed'), { field: 'failed', direction: 'desc' })
})

test('CC19-A next step separates stale heartbeat with good sync from failed queue with fresh heartbeat', () => {
  const staleHeartbeatGoodSync = deviceNextStep({
    heartbeatAt: '2026-12-12T08:00:00Z', lastSyncAt: '2026-12-14T08:00:00Z', failed: 0, pending: 0, reconciliation: 'clear', syncReady: true
  }, { now: NOW })
  assert.equal(staleHeartbeatGoodSync.kind, 'stale-heartbeat')
  assert.match(staleHeartbeatGoodSync.label, /heartbeat is stale/)
  assert.match(staleHeartbeatGoodSync.label, /sync succeeded/)

  const freshHeartbeatFailedQueue = deviceNextStep({
    heartbeatAt: '2026-12-14T08:30:00Z', lastSyncAt: '2026-12-14T07:00:00Z', failed: 3, pending: 2, reconciliation: 'clear', syncReady: true
  }, { now: NOW })
  assert.equal(freshHeartbeatFailedQueue.kind, 'failed-queue')
  assert.match(freshHeartbeatFailedQueue.label, /Do not replay/)

  assert.equal(deviceNextStep({ heartbeatAt: null, lastSyncAt: null }, { now: NOW }).kind, 'no-signal')
  assert.equal(deviceNextStep({ heartbeatAt: '2026-12-14T08:30:00Z', failed: 0, pending: 0, reconciliation: 'mismatch', syncReady: true }, { now: NOW }).kind, 'mismatch')
  assert.equal(deviceNextStep({ heartbeatAt: '2026-12-14T08:30:00Z', failed: 0, pending: 4, reconciliation: 'clear', syncReady: true }, { now: NOW }).kind, 'pending')
  assert.equal(deviceNextStep({ heartbeatAt: '2026-12-14T08:30:00Z', lastSyncAt: '2026-12-14T08:00:00Z', failed: 0, pending: 0, unresolved: 0, reconciliation: 'clear', syncReady: true }, { now: NOW }).kind, 'healthy')
  assert.equal(deviceNextStep({ heartbeatAt: '2026-12-14T08:30:00Z', failed: null, pending: null, syncReady: null }, { now: NOW }).kind, 'unknown')
  assert.equal(deviceNextStep({ heartbeatAt: '2026-12-15T08:30:00Z' }, { now: NOW }).kind, 'unknown')
})

test('CC19 customer link resolves by complete lodge id only, and stale selection prunes on scope loss', () => {
  const companies = [
    { lodge_id: 'lodge-a', lodge_name: 'Same Name' },
    { lodge_id: 'lodge-b', lodge_name: 'Same Name' }
  ]
  assert.equal(companyForDevice({ lodgeId: 'lodge-a' }, companies).lodge_id, 'lodge-a')
  assert.equal(companyForDevice({ lodgeId: 'lodge-zzz' }, companies), null, 'same display name under another id must not resolve')
  assert.equal(companyForDevice({ lodgeId: null, lodgeName: 'Same Name' }, companies), null)
  const byId = new Map(companies.map((c) => [c.lodge_id, c]))
  assert.equal(companyForDevice({ lodgeId: 'lodge-b' }, byId).lodge_id, 'lodge-b')

  const selected = { key: 'lodge-a|dev-1', lodgeId: 'lodge-a' }
  assert.equal(pruneStaleDeviceSelection(selected, [{ key: 'lodge-a|dev-1' }], new Set(['lodge-a'])), selected)
  assert.equal(pruneStaleDeviceSelection(selected, [{ key: 'lodge-a|dev-1' }], new Set(['lodge-b'])), null, 'scope loss invalidates the drawer selection')
  assert.equal(pruneStaleDeviceSelection(selected, [{ key: 'lodge-a|dev-2' }], new Set(['lodge-a'])), null, 'device gone from refreshed rows invalidates')
  assert.equal(pruneStaleDeviceSelection(selected, null, null), selected, 'unknown scope does not prune')
})

test('CC19 Fleet joins both sources in both tabs, sorts with aria-sort, and push stays disabled with frozen intent', () => {
  const fleet = read('src/renderer/src/components/Fleet.jsx')
  const overview = fleet.slice(fleet.indexOf('function OverviewTab'), fleet.indexOf('function DevicesTab'))
  const devicesTab = fleet.slice(fleet.indexOf('function DevicesTab'), fleet.indexOf('// Real fleet delivery'))
  assert.match(overview, /getSyncQueueStatus/)
  assert.match(overview, /joinDeviceTimeline/)
  assert.match(devicesTab, /getFleetHealthRollup/)
  assert.match(devicesTab, /joinDeviceTimeline/)
  assert.match(devicesTab, /sortDeviceTimeline/)
  assert.match(devicesTab, /aria-sort/)
  assert.match(devicesTab, /Last confirmed sync/)
  assert.match(devicesTab, /Not reported/)
  assert.match(fleet, /pruneStaleDeviceSelection/)
  assert.match(fleet, /companyForDevice\(selectedDevice, companyById\)/)

  const push = fleet.slice(fleet.indexOf('function PushTab'), fleet.indexOf('export default function Fleet'))
  assert.match(fleet, /FLEET_PUSH_DELIVERY_AVAILABLE = true/, 'scoped delivery is wired (Main still fails closed until the hosted contract deploys)')
  assert.match(push, /productId: pushProductId/)
  assert.match(push, /targets: Object\.freeze\(targets\.map/)
  assert.match(push, /intentRef/)
  assert.match(push, /Select at least one device target — fleet-wide push is disabled/)
  assert.match(push, /not a verified installation/)
  assert.match(push, /window\.api\.admin\.pushUpdateToDevices\(/)
  assert.match(push, /operation_id: draft\.intentRef/)
  assert.doesNotMatch(push, /pushUpdateNotification\(/, 'the retired unscoped broadcast is never called from Fleet')

  const client360 = read('src/renderer/src/components/Client360.jsx')
  assert.match(client360, /Last confirmed sync/)
  assert.match(client360, /Version: not reported/)
})

test('CC19 scoped device push: immutable request/receipt, stale targets refused, unscoped broadcast retired (source only)', () => {
  const sql = read('supabase/migrations/20261215127000_command_central_scoped_device_push.sql')
  assert.match(sql, /create table if not exists public\.cc_device_push_requests/)
  assert.match(sql, /create or replace function public\.cc_push_update_to_devices\(/)
  assert.match(sql, /idempotency_conflict/)
  assert.match(sql, /unknown_device/)
  assert.match(sql, /stale_device/)
  assert.match(sql, /interval '30 days'/)
  assert.match(sql, /NO_ELIGIBLE_TARGETS/)
  assert.match(sql, /revoke all on table public\.cc_device_push_requests from public, anon, authenticated/)
  // 2026-12-18 successor: insertion is 'requested', never 'delivered';
  // acknowledged/installed are separate immutable device evidence.
  const ackSql = read('supabase/migrations/20261215134000_command_central_device_push_acknowledgement.sql')
  assert.match(ackSql, /create table if not exists public\.cc_device_push_acknowledgements/)
  assert.match(ackSql, /create or replace function public\.cc_device_push_ack\(/)
  assert.match(ackSql, /create or replace function public\.cc_device_push_report_installed\(/)
  assert.match(ackSql, /create or replace function public\.cc_device_push_target_states\(/)
  assert.match(ackSql, /'requested_count'/)
  assert.match(ackSql, /push_target_mismatch/)
  assert.match(ackSql, /push_not_acknowledged/)
  assert.match(ackSql, /install_conflict/)
  assert.match(ackSql, /bar_recovery_owner_links/)
  assert.doesNotMatch(ackSql, /delivered_count/)
  const fleet = read('src/renderer/src/components/Fleet.jsx')
  assert.match(fleet, /requested_count/)
  assert.doesNotMatch(fleet, /delivered_count/)
  // The legacy broadcast now refuses and inserts nothing.
  const retire = sql.slice(sql.indexOf('create or replace function public.app_push_update_notification'))
  assert.match(retire, /UNSCOPED_PUSH_DISABLED/)
  assert.doesNotMatch(retire, /insert into public\.admin_notifications/i)
  const domain = read('src/main/domains/taskcenter.js')
  const legacy = domain.slice(domain.indexOf('export async function pushUpdateNotification'), domain.indexOf('export async function pushUpdateToDevices'))
  assert.doesNotMatch(legacy, /adminRpc\('app_push_update_notification'/, 'unscoped push never dispatches from Main either')
  assert.match(legacy, /UNSCOPED_PUSH_DISABLED/)
  const scoped = domain.slice(domain.indexOf('export async function pushUpdateToDevices'))
  assert.match(scoped, /adminRpc\('cc_push_update_to_devices'/)
  assert.match(scoped, /p_actor_email: actorEmail/)
  const ipc = read('src/main/index.js')
  const start = ipc.indexOf("ipcMain.handle('admin:pushUpdateToDevices'")
  assert.notEqual(start, -1)
  const handler = ipc.slice(start, start + 420)
  assert.match(handler, /requireCapability\('command_central\.releases\.manage'\)/)
  assert.match(handler, /admin\.email/, 'actor identity is bound in Main, never from the renderer')
  const versionControl = read('src/renderer/src/components/VersionControl.jsx')
  assert.doesNotMatch(versionControl, /window\.api\.admin\.pushUpdateNotification\(/, 'VersionControl no longer calls the retired broadcast')
  assert.match(versionControl, /Fleet-wide push is disabled/)
})
