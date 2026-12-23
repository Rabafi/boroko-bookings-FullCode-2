// @ts-check
import { useEffect, useMemo, useState } from 'react'
import { CalendarCheck, AlertTriangle, RefreshCw, Receipt, Server, LifeBuoy, Users, Clock } from 'lucide-react'
import { useAuth } from '../app-context'
import { useScopedRead } from '../utils/useScopedRead'
import { buildWorkList, WORK_BUCKET_LABELS } from './command-central/workList.js'
import { commandCentralOperatorScope } from './command-central/operatorScope.js'

const TASK_ICONS = {
  overdue_bookings: Receipt,
  trials_ending: Clock,
  failed_devices: Server,
  urgent_tickets: LifeBuoy,
  lead_followups: Users,
  recent_payments: Receipt
}

const TASK_COLORS = {
  overdue_bookings: 'text-red-400',
  trials_ending: 'text-amber-400',
  failed_devices: 'text-red-400',
  urgent_tickets: 'text-orange-400',
  lead_followups: 'text-blue-400',
  recent_payments: 'text-green-400'
}

/**
 * Today work list (CC06, bounded): one ranked list over the existing
 * app_get_admin_today task types — immediate integrity/trading first,
 * then waiting/overdue, then upcoming — with a reason and one next step
 * per row. Duplicate reports for one issue are grouped into one row.
 * A source that failed to load is shown as unavailable, never as zero.
 * Recent payments stay informational below the ranked work.
 *
 * @param {{onNavigate?: (section: string) => void,onOpenCompanyById?: (id:string) => void}} props
 */
export default function AdminToday({ onNavigate, onOpenCompanyById }) {
  const { user, authRuntimeStatus } = useAuth()
  const operatorScope = commandCentralOperatorScope(user, authRuntimeStatus)
  const [stateSavingId, setStateSavingId] = useState(/** @type {string|null} */ (null))
  const [stateError, setStateError] = useState('')
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])
  const [visible, setVisible] = useState(/** @type {{scope:string|null, active:number, snoozed:number}} */ ({ scope: null, active: 50, snoozed: 30 }))
  const activeLimit = visible.scope === operatorScope ? visible.active : 50
  const snoozedLimit = visible.scope === operatorScope ? visible.snoozed : 30
  const { data, error, loading, reload } = useScopedRead(
    operatorScope ? `admin-today:${operatorScope}` : null,
    async () => {
      try {
        const localStatus = await window.api?.barLocal?.getStatus?.()
        if (localStatus?.authority_mode === 'bar_local') {
          const evidence = await window.api.admin.getCurrentLocalSupportEvidence()
          return { ok: true, value: { local_support_evidence: evidence, local_only: true } }
        }
        const api = /** @type {{admin?: {getAdminToday?: () => Promise<unknown>, getWorkItemStates?: (companyId?: string|null) => Promise<unknown>}}} */ (window.api)
        if (!api?.admin?.getAdminToday) return { ok: false, error: { message: 'Today’s work list is unavailable in this session.' } }
        const result = await api.admin.getAdminToday()
        if (!result || typeof result !== 'object') return { ok: false, error: { message: 'Today’s work list returned no data.' } }
        const view = /** @type {{ok?: unknown, error?: unknown}} */ (result)
        if (view.ok === false) return { ok: false, error: { message: typeof view.error === 'string' ? view.error : 'Today’s work list could not be verified.' } }
        // CC06: persisted assignment/snooze states ride along; their
        // failure is explicit and never fails the work list itself.
        let workItemStates = null
        let workItemStatesError = null
        try {
          if (typeof api.admin.getWorkItemStates === 'function') {
            const statesResult = await api.admin.getWorkItemStates(null)
            const statesView = /** @type {{ok?: unknown, states?: unknown, error?: unknown}|null} */ (statesResult)
            if (statesView && statesView.ok !== false && Array.isArray(statesView.states)) {
              workItemStates = statesView.states
            } else {
              workItemStatesError = typeof statesView?.error === 'string' ? statesView.error : 'Assignment/snooze storage is unavailable.'
            }
          } else {
            workItemStatesError = 'Assignment/snooze storage is unavailable in this session.'
          }
        } catch (statesError) {
          workItemStatesError = /** @type {{message?: unknown}|null|undefined} */ (statesError)?.message ? String(/** @type {{message?: unknown}} */ (statesError).message) : 'Assignment/snooze storage is unavailable.'
        }
        return { ok: true, value: { ...result, work_item_states: workItemStates, work_item_states_error: workItemStatesError } }
      } catch (e) {
        const errorView = /** @type {{message?: unknown} | null | undefined} */ (e)
        return { ok: false, error: { message: typeof errorView?.message === 'string' ? errorView.message : 'Today’s work list could not be loaded.' } }
      }
    },
    { enabled: !!operatorScope }
  )

  const work = useMemo(() => buildWorkList({ data, loadFailed: !!error, states: data?.work_item_states ?? undefined, now: clock }), [data, error, clock])

  /** @param {{id:string, companyId?:string|null, severity?:string, state?: {assignee?:string|null, snoozeUntil?:string|null, resolution?:string|null, status?:string|null, severityAtSnooze?:string|null, version?:number|null}|null}} item @param {{assignee_email?: string|null, snooze_until?: string|null, clear?: boolean}} change */
  const saveItemState = async (item, change) => {
    if (stateSavingId) return
    setStateSavingId(item.id)
    setStateError('')
    try {
      const api = /** @type {{admin?: {setWorkItemState?: (payload: unknown) => Promise<unknown>}}} */ (window.api)
      if (typeof api?.admin?.setWorkItemState !== 'function') throw new Error('Assignment/snooze saving is unavailable in this session. Nothing was changed.')
      const result = /** @type {{ok?: unknown, error?: unknown}|null} */ (await api.admin.setWorkItemState({
        issue_id: item.id,
        company_id: item.companyId || null,
        assignee_email: change.clear ? null : (change.assignee_email ?? item.state?.assignee ?? null),
        snooze_until: change.clear ? null : (change.snooze_until ?? item.state?.snoozeUntil ?? null),
        resolution: change.clear ? null : (item.state?.resolution ?? null),
        status: change.clear ? null : (item.state?.status ?? null),
        severity_at_snooze: change.clear ? null : (change.snooze_until ? item.severity || null : (item.state?.severityAtSnooze ?? null)),
        expected_version: item.state?.version ?? 0
      }))
      if (!result || result.ok === false) {
        throw new Error(typeof result?.error === 'string' ? result.error : 'Could not save this work item state.')
      }
      await reload()
    } catch (saveError) {
      setStateError(/** @type {{message?: unknown}|null|undefined} */ (saveError)?.message ? String(/** @type {{message?: unknown}} */ (saveError).message) : 'Could not save this work item state.')
    } finally {
      setStateSavingId(null)
    }
  }
  const recentPayments = Array.isArray(data?.recent_payments) ? data.recent_payments : null

  /** @param {string} section */
  const go = (section) => {
    if (onNavigate) onNavigate(section)
    else if (typeof window !== 'undefined') /** @type {{__adminNavigate?: (section: string) => void}} */ (window).__adminNavigate?.(section)
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <CalendarCheck className="text-purple-400" size={20} aria-hidden="true" />
          <h2 className="text-white font-semibold text-lg">Today — work needing attention</h2>
        </div>
        <button onClick={() => reload()} className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors flex items-center gap-1">
          <RefreshCw size={12} aria-hidden="true" /> Refresh
        </button>
      </div>

      {work.unavailableSources.length > 0 && !loading && (
        <div className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-4 space-y-2" role="status">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-300">
            <AlertTriangle size={16} className="text-amber-400 shrink-0" aria-hidden="true" />
            {error ? 'Today’s sources could not be verified' : 'Some sources are unavailable'}
          </p>
          {error && <p className="text-xs text-amber-200/80">{error} Counts below are unknown for these sources — never read as zero.</p>}
          <ul className="space-y-1">
            {work.unavailableSources.map((source) => (
              <li key={source.key} className="flex items-center gap-2 text-xs text-amber-200">
                <span className="flex-1">{source.label}: unavailable — not counted as zero</span>
                <button onClick={() => reload()} className="underline hover:text-white">Retry</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {work.incompleteSources.length > 0 && !loading && (
        <div className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-4 space-y-2" role="status">
          <p className="text-sm font-semibold text-amber-300">Some work could not be identified safely</p>
          <p className="text-xs text-amber-200/80">Verified items remain visible. Counts for these sources are incomplete. Retry to reload the missing identifiers.</p>
          <ul className="space-y-1">
            {work.incompleteSources.map((source) => <li key={source.key} className="flex items-center gap-2 text-xs text-amber-200">
              <span className="flex-1">{source.label}: {source.skippedRows} unidentified {source.skippedRows === 1 ? 'row' : 'rows'} skipped</span>
              <button onClick={() => reload()} className="underline hover:text-white">Retry</button>
            </li>)}
          </ul>
        </div>
      )}

      {loading && !data && (
        <div className="bg-gray-800 rounded-xl p-8 text-center text-gray-500 animate-pulse" role="status">Loading today’s work…</div>
      )}

      {!loading && work.items.length === 0 && work.unavailableSources.length === 0 && work.incompleteSources.length === 0 && (
        <div className="bg-gray-800 rounded-xl p-6 text-center text-gray-400 text-sm" role="status">
          No open work in the checked sources.
        </div>
      )}

      {work.items.length > 0 && (
        <ol className="space-y-2" aria-label="Ranked work list">
          {work.items.slice(0, activeLimit).map((item) => {
            const Icon = TASK_ICONS[item.sourceKey] || Clock
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => item.localOnly && item.companyId && onOpenCompanyById ? onOpenCompanyById(item.companyId) : go(item.section)}
                  aria-label={`${WORK_BUCKET_LABELS[item.bucket]}: ${item.title}. ${item.reason}. Next step: ${item.nextStep}`}
                  className="w-full text-left rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 hover:bg-gray-750 transition-colors"
                >
                  <span className="flex items-center gap-3">
                    <Icon size={16} className={TASK_COLORS[item.sourceKey]} aria-hidden="true" />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium text-white truncate">{item.title}</span>
                      <span className="block text-xs text-gray-400">{item.reason}</span>
                      <span className="block text-xs text-gray-300">Next: {item.nextStep}{item.state?.assignee ? ` · Assigned to ${item.state.assignee}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                      {WORK_BUCKET_LABELS[item.bucket]}
                      {item.observations > 1 ? ` · ${item.observations} grouped` : ''}
                    </span>
                  </span>
                </button>
                {!item.localOnly && <div className="flex flex-wrap items-center gap-2 px-1 pt-1.5">
                  <button type="button" disabled={!!stateSavingId || !user?.email} onClick={() => void saveItemState(item, { assignee_email: String(user?.email || '') })} className="text-[11px] px-2 py-1 rounded bg-gray-700 text-gray-200 hover:bg-gray-650 disabled:opacity-50">
                    {stateSavingId === item.id ? 'Saving…' : 'Assign to me'}
                  </button>
                  <button type="button" disabled={!!stateSavingId} onClick={() => void saveItemState(item, { snooze_until: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })} className="text-[11px] px-2 py-1 rounded bg-gray-700 text-gray-200 hover:bg-gray-650 disabled:opacity-50">
                    Snooze 1 day
                  </button>
                  {item.state && (
                    <button type="button" disabled={!!stateSavingId} onClick={() => void saveItemState(item, { clear: true })} className="text-[11px] px-2 py-1 rounded bg-gray-800 text-gray-400 hover:text-white disabled:opacity-50">
                      Clear assignment/snooze
                    </button>
                  )}
                </div>}
              </li>
            )
          })}
        </ol>
      )}
      {work.items.length > activeLimit && <button type="button" className="underline text-sm text-gray-300"
        onClick={() => setVisible({ scope: operatorScope, active: activeLimit + 50, snoozed: snoozedLimit })}>
        Show more work ({activeLimit} of {work.items.length} shown)
      </button>}

      {stateError && (
        <p className="text-xs text-amber-300 bg-amber-950/30 border border-amber-900/40 rounded-xl px-3 py-2" role="alert">{stateError}</p>
      )}
      {data?.work_item_states_error && !loading && (
        <p className="text-xs text-gray-400" role="status">Assignment/snooze storage is unavailable — showing work without persisted assignments. {String(data.work_item_states_error)}</p>
      )}

      {work.snoozedItems.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-400">Snoozed or resolved — resurfaces automatically</h3>
          <ul className="space-y-1.5">
            {work.snoozedItems.slice(0, snoozedLimit).map((item) => (
              <li key={item.id} className="flex items-center gap-2 rounded-xl border border-gray-800 bg-gray-900/60 px-3 py-2 text-xs text-gray-400">
                <span className="flex-1 min-w-0 truncate">{item.title}{item.state?.assignee ? ` · ${item.state.assignee}` : ''}{item.resolvedByState ? ' · resolved' : item.state?.snoozeUntil ? ` · snoozed until ${String(item.state.snoozeUntil).slice(0, 10)}` : ''}</span>
                <button type="button" disabled={!!stateSavingId} onClick={() => void saveItemState(item, { clear: true })} className="shrink-0 px-2 py-1 rounded bg-gray-800 text-gray-300 hover:text-white disabled:opacity-50">Restore to active</button>
              </li>
            ))}
          </ul>
          {work.snoozedItems.length > snoozedLimit && <button type="button" className="underline text-sm text-gray-300"
            onClick={() => setVisible({ scope: operatorScope, active: activeLimit, snoozed: snoozedLimit + 30 })}>
            Show more snoozed work ({snoozedLimit} of {work.snoozedItems.length} shown)
          </button>}
        </div>
      )}

      {recentPayments && recentPayments.length > 0 && (
        <p className="text-xs text-gray-500">
          Recent payments (24h): {recentPayments.length} — informational only, see Access &amp; billing.
        </p>
      )}
    </div>
  )
}
