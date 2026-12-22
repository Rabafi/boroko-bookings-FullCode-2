// @ts-check
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useAuth } from '../app-context'
import { commandCentralOperatorScope } from './command-central/operatorScope'
import { createCcReadFence } from './command-central/readFence'
import { Bell, CheckCheck, Trash2, Info, AlertTriangle, AlertCircle, CheckCircle, Zap, RefreshCw, Play } from 'lucide-react'
import Pagination, { usePagination } from './shared/Pagination'
import { useToast } from './shared/Toast'
import { DarkConfirmDialog } from './shared/DarkConfirmDialog'
import { ErrorNotice } from './shared/ErrorNotice'
import { timeAgo as sharedTimeAgo } from '../utils/timeAgo'
import {
  buildMarkAllPreview,
  buildNotificationCleanupPreview,
  decodeNotificationCleanupResult,
  decodeNotificationCountResult,
  groupNotificationEventsBySource,
  notificationEventTransportView,
  validateNotificationRuleRevision
} from '../utils/commandCentralCards'

// CC16: inbox, rules (case) and events (transport) state stay in their own
// components. Failures are explicit results — a failed count/mark/cleanup
// never decodes as zero or empty.

/** @param {unknown} value */
function readAdminNotifications(value) {
  return Array.isArray(value) ? value : []
}

/** @param {unknown} value */
function readNotificationRules(value) {
  return Array.isArray(value) ? /** @type {unknown[]} */ (value) : []
}

/** @param {unknown} value */
function readNotificationEvents(value) {
  return Array.isArray(value) ? /** @type {unknown[]} */ (value) : []
}

/** @param {unknown} value @param {string} fallback @returns {unknown} */
function readErrorMessage(value, fallback) {
  const errorView = /** @type {{message?: unknown} | null | undefined} */ (value)
  return errorView?.message || fallback
}

/** @template {object} T @param {T} record @param {string} key @returns {key is keyof T} */
function hasOwnKey(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key)
}

const TYPE_CONFIG = {
  info:              { icon: Info,         color: 'text-blue-400',    bg: 'bg-blue-500/10',    border: 'border-blue-500/20' },
  warning:           { icon: AlertTriangle, color: 'text-amber-400',  bg: 'bg-amber-500/10',   border: 'border-amber-500/20' },
  error:             { icon: AlertCircle,  color: 'text-red-400',     bg: 'bg-red-500/10',     border: 'border-red-500/20' },
  success:           { icon: CheckCircle,  color: 'text-green-400',   bg: 'bg-green-500/10',   border: 'border-green-500/20' },
  action_required:   { icon: Zap,          color: 'text-purple-400',  bg: 'bg-purple-500/10',  border: 'border-purple-500/20' }
}

const SEVERITY_COLORS = {
  info: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
  warning: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
  critical: 'bg-red-500/20 text-red-300 border-red-500/30'
}

const RULE_LABELS = {
  trial_ending: { label: 'Trial Ending', desc: 'Alerts when a company trial is within 3 days of expiry' },
  trial_expired: { label: 'Trial Expired', desc: 'Alerts when a company trial has expired' },
  invoice_overdue: { label: 'Invoice Overdue', desc: 'Alerts when an invoice is 7+ days past due' },
  sync_failure: { label: 'Sync Failure', desc: 'Alerts when a device reports sync errors' },
  license_expiring: { label: 'License Expiring', desc: 'Alerts when a license expires within 7 days' },
  support_urgent: { label: 'Urgent Support Ticket', desc: 'Alerts on open urgent/critical support tickets' },
  lead_followup_overdue: { label: 'Lead Follow-up Overdue', desc: 'Alerts when a scheduled lead follow-up has passed' }
}

const timeAgo = sharedTimeAgo

/** @param {string} scope */
function useNotificationFence(scope) {
  const ref = useRef(createCcReadFence())
  ref.current.setScope(scope)
  useLayoutEffect(() => {
    const fence = ref.current
    return () => fence.invalidate()
  }, [])
  return ref
}

/** @typedef {{lodge_id: string, lodge_name: string}} AdminCompanyReadView */

/**
 * @template {AdminCompanyReadView} TCompany
 * @param {{onOpenCompany?: (company: TCompany) => void, companies: TCompany[]}} props
 */
function InboxTab({ onOpenCompany, companies }) {
  const [notifications, setNotifications] = useState(/** @type {unknown[]} */ ([]))
  const [unreadCount, setUnreadCount] = useState(0)
  const [filter, setFilter] = useState({ unread_only: false, type: '' })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(/** @type {unknown} */ (null))
  const [countError, setCountError] = useState(/** @type {string|null} */ (null))
  const [actionError, setActionError] = useState(/** @type {string|null} */ (null))
  const [markAllPreview, setMarkAllPreview] = useState(/** @type {ReturnType<typeof buildMarkAllPreview>|null} */ (null))
  const [cleanupPreview, setCleanupPreview] = useState(/** @type {ReturnType<typeof buildNotificationCleanupPreview>|null} */ (null))
  const toast = useToast()
  const [confirmCleanup, setConfirmCleanup] = useState(false)
  const readFence = useNotificationFence(JSON.stringify(filter))
  const actionFence = useNotificationFence(JSON.stringify(filter))

  const load = useCallback(async () => {
    const request = readFence.current.begin()
    setLoading(true)
    setError(null)
    // Inbox list and unread count fail independently: a broken count must
    // not blank a good list, and a failed count is never shown as zero.
    try {
      const data = await window.api.admin.getNotifications({ unread_only: filter.unread_only, type: filter.type || null, limit: 100 })
      if (!readFence.current.isCurrent(request)) return
      if (!Array.isArray(data)) throw new Error('Notification list returned an unexpected shape')
      setNotifications(readAdminNotifications(data))
    } catch (err) {
      if (!readFence.current.isCurrent(request)) return
      setError(readErrorMessage(err, 'Failed to load'))
    }
    try {
      const decoded = decodeNotificationCountResult(await window.api.admin.getUnreadCount())
      if (!readFence.current.isCurrent(request)) return
      if (decoded.ok) { setUnreadCount(decoded.count); setCountError(null) }
      else setCountError(decoded.error.message)
    } catch (err) {
      if (!readFence.current.isCurrent(request)) return
      setCountError(String(readErrorMessage(err, 'Unread count unavailable')))
    }
    setLoading(false)
  }, [filter])

  useEffect(() => { load() }, [load])
  const { page, setPage, totalPages, paginated } = usePagination(notifications)

  /** @param {string[]} ids */
  const markReadExplicit = async (ids) => {
    const request = actionFence.current.begin()
    setActionError(null)
    try {
      const decoded = decodeNotificationCountResult(await window.api.admin.markNotificationsRead(ids))
      if (!actionFence.current.isCurrent(request)) return false
      if (!decoded.ok) {
        // Preserve the unread state exactly as shown: no reload, no zero.
        setActionError(`${decoded.error.message} Unread state was not changed.`)
        return false
      }
      return true
    } catch (err) {
      if (!actionFence.current.isCurrent(request)) return false
      setActionError(`${String(readErrorMessage(err, 'Marking read failed'))} Unread state was not changed.`)
      return false
    }
  }

  // Mark-all previews audience, filter and a watermark, then sends only the
  // frozen candidate IDs so alerts arriving afterwards stay unread.
  const openMarkAllPreview = () => {
    setActionError(null)
    setMarkAllPreview(buildMarkAllPreview(notifications, filter, { nowIso: new Date().toISOString() }))
  }
  const confirmMarkAll = async () => {
    if (!markAllPreview || markAllPreview.candidateIds.length === 0) { setMarkAllPreview(null); return }
    if (await markReadExplicit(markAllPreview.candidateIds)) {
      setMarkAllPreview(null)
      load()
    }
  }
  /** @param {string[]} ids */
  const markSelectedRead = async (ids) => { if (await markReadExplicit(ids)) load() }
  const deleteOld = () => {
    setActionError(null)
    setCleanupPreview(buildNotificationCleanupPreview(notifications, 90))
    setConfirmCleanup(true)
  }
  const confirmDeleteOld = async () => {
    const request = actionFence.current.begin()
    setActionError(null)
    try {
      const decoded = decodeNotificationCleanupResult(await window.api.admin.cleanupNotifications(90))
      if (!actionFence.current.isCurrent(request)) return
      if (!decoded.ok) {
        setActionError(`${decoded.error.message} No cleanup success is claimed.`)
        setConfirmCleanup(false)
        return
      }
      toast(`Deleted ${decoded.count} old notifications`, { type: 'success' })
    } catch (err) {
      if (!actionFence.current.isCurrent(request)) return
      setActionError(`${String(readErrorMessage(err, 'Cleanup failed'))} No cleanup success is claimed.`)
      setConfirmCleanup(false)
      return
    }
    setConfirmCleanup(false)
    load()
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {unreadCount > 0 && <span className="bg-red-500 text-white text-xs font-bold px-2 py-0.5 rounded-full">{unreadCount}</span>}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={openMarkAllPreview} disabled={unreadCount === 0}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-40">
            <CheckCheck size={13} /> Mark all read
          </button>
          <button onClick={deleteOld}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-red-400 transition-colors">
            <Trash2 size={13} /> Cleanup old
          </button>
        </div>
      </div>
      {countError && (
        <p className="text-[11px] text-amber-300" role="status">Unread count unavailable — the badge above may be stale and was not reset to zero. {countError}</p>
      )}
      {actionError && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertCircle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{actionError}</p>
          <button onClick={() => setActionError(null)} className="text-xs text-red-400 hover:text-white underline">Dismiss</button>
        </ErrorNotice>
      )}
      {markAllPreview && (
        <div className="bg-gray-800 border border-gray-700 rounded-xl p-4 space-y-2" role="group" aria-label="Mark all read preview">
          <p className="text-xs font-semibold text-white">Mark all read — review before confirming</p>
          <p className="text-[11px] text-gray-400">
            Audience: {markAllPreview.audienceLabel} · Filter: {markAllPreview.filterLabel} · Watermark: {markAllPreview.watermarkAt ? new Date(markAllPreview.watermarkAt).toLocaleString() : 'preview time'}
          </p>
          <p className="text-[11px] text-gray-400">
            {markAllPreview.candidateCount} loaded unread alert(s) will be marked. Alerts arriving after this preview stay unread.
          </p>
          <div className="flex gap-2">
            <button onClick={confirmMarkAll} disabled={markAllPreview.candidateCount === 0}
              className="text-xs px-3 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-500 transition-colors disabled:opacity-50">
              Confirm — mark {markAllPreview.candidateCount} read
            </button>
            <button onClick={() => setMarkAllPreview(null)} className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors">Cancel</button>
          </div>
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={() => { setMarkAllPreview(null); setConfirmCleanup(false); setFilter(f => ({ ...f, unread_only: false })) }}
          className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${!filter.unread_only ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>All</button>
        <button onClick={() => { setMarkAllPreview(null); setConfirmCleanup(false); setFilter(f => ({ ...f, unread_only: true })) }}
          className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${filter.unread_only ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>Unread ({unreadCount})</button>
        <div className="w-px h-5 bg-gray-700" />
        {/** @type {(keyof typeof TYPE_CONFIG)[]} */ (['info', 'warning', 'error', 'success', 'action_required']).map(t => {
          const cfg = TYPE_CONFIG[t]
          return (
            <button key={t} onClick={() => { setMarkAllPreview(null); setConfirmCleanup(false); setFilter(f => ({ ...f, type: f.type === t ? '' : t })) }}
              className={`text-xs px-2.5 py-1 rounded-lg transition-colors border ${filter.type === t ? `${cfg.bg} ${cfg.color} ${cfg.border}` : 'bg-gray-800 text-gray-500 border-gray-700 hover:text-white'}`}>
              {t.replace(/_/g, ' ')}
            </button>
          )
        })}
      </div>
      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="px-6 py-16 text-center text-gray-500 animate-pulse">Loading notifications...</div>
        ) : error ? (
          <div className="px-6 py-16 text-center">
            <AlertCircle size={32} className="mx-auto mb-3 text-red-400 opacity-60" />
            <p className="text-red-300 text-sm">{error}</p>
            <button onClick={load} className="mt-3 text-xs text-gray-400 hover:text-white underline">Retry</button>
          </div>
        ) : notifications.length === 0 ? (
          <div className="px-6 py-16 text-center text-gray-500">
            <Bell size={32} className="mx-auto mb-3 opacity-40" />
            <p>No notifications.</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-700">
            {paginated.map(n => {
              const cfg = hasOwnKey(TYPE_CONFIG, n.type) ? TYPE_CONFIG[n.type] : TYPE_CONFIG.info
              const Icon = cfg.icon
              const isUnread = !n.read_at
              return (
                <div key={n.id} className={`flex items-start gap-3 px-5 py-3 transition-colors ${isUnread ? 'bg-gray-750' : ''} hover:bg-gray-700`}>
                  <div className={`mt-0.5 p-1.5 rounded-lg ${cfg.bg}`}><Icon size={14} className={cfg.color} /></div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <p className={`text-sm ${isUnread ? 'text-white font-medium' : 'text-gray-300'}`}>{n.title}</p>
                      <div className="flex items-center gap-2">
                        {isUnread && <span className="w-2 h-2 rounded-full bg-purple-400 shrink-0" />}
                        <p className="text-xs text-gray-500 shrink-0">{timeAgo(n.created_at)}</p>
                      </div>
                    </div>
                    {n.body && <p className="text-xs text-gray-400 mt-0.5 line-clamp-2">{n.body}</p>}
                    <div className="flex items-center gap-2 mt-1">
                      {n.lodge_name && <button onClick={() => { const c = companies.find(co => co.lodge_name === n.lodge_name || co.lodge_id === n.lodge_id); if (c && onOpenCompany) onOpenCompany(c) }} className="text-[10px] text-purple-400 bg-gray-700 px-1.5 py-0.5 rounded hover:text-purple-300 hover:underline">{n.lodge_name}</button>}
                      {n.entity_type && <span className="text-[10px] text-blue-400 bg-blue-500/10 px-1.5 py-0.5 rounded">{n.entity_type}</span>}
                    </div>
                  </div>
                  {isUnread && (
                    <button onClick={() => markSelectedRead([n.id])} className="text-xs text-gray-500 hover:text-purple-400 transition-colors shrink-0 mt-1" title="Mark as read">
                      <CheckCheck size={14} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      <DarkConfirmDialog open={confirmCleanup} title="Cleanup old notifications?" message={cleanupPreview ? `Retention preview: ${cleanupPreview.eligibleLoadedCount} of ${cleanupPreview.loadedCount} loaded alert(s) are older than ${cleanupPreview.retentionDays} days${cleanupPreview.oldestEligibleAt ? ` (oldest ${new Date(cleanupPreview.oldestEligibleAt).toLocaleDateString()})` : ''}. The server may hold more than the loaded list. Audit and event history are retained. This cannot be undone.` : 'Delete all notifications older than 90 days. This cannot be undone.'} confirmLabel="Delete" onConfirm={confirmDeleteOld} onCancel={() => setConfirmCleanup(false)} />
    </div>
  )
}

function RulesTab() {
  const [rules, setRules] = useState(/** @type {unknown[]} */ ([]))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(/** @type {unknown} */ (null))
  const [preview, setPreview] = useState(/** @type {{ruleKey: string, groups: ReturnType<typeof groupNotificationEventsBySource>, error: string|null, loading: boolean}|null} */ (null))

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await window.api.admin.getNotificationRules()
      if (!Array.isArray(r)) throw new Error('Rules returned an unexpected shape')
      setRules(readNotificationRules(r))
    } catch (e) { setError(readErrorMessage(e, 'Failed to load')) }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // CC16: evaluation preview is read-only. The evaluate RPCs write events
  // and inbox notifications (auto-send), so they are deliberately not
  // called here; there is no read-only preview RPC yet (backend gap). The
  // preview validates the saved revision and groups existing source events
  // so identical facts dedupe under one outstanding issue.
  /** @param {string} ruleKey */
  const previewEvaluation = async (ruleKey) => {
    setPreview({ ruleKey, groups: [], error: null, loading: true })
    try {
      const opts = /** @type {{limit: number, ruleKey?: string}} */ ({ limit: 100 })
      if (ruleKey) opts.ruleKey = ruleKey
      const ev = await window.api.admin.getNotificationEvents(opts)
      if (!Array.isArray(ev)) throw new Error('Events returned an unexpected shape')
      setPreview({ ruleKey, groups: groupNotificationEventsBySource(readNotificationEvents(ev)), error: null, loading: false })
    } catch (e) {
      setPreview({ ruleKey, groups: [], error: String(readErrorMessage(e, 'Preview events unavailable')), loading: false })
    }
  }

  /** @param {unknown} rule */
  const toggleRule = async (rule) => {
    const validation = validateNotificationRuleRevision(rule)
    if (!validation.ok) {
      setError(validation.errors.join(' '))
      return
    }
    setError(null)
    try {
      const result = await window.api.admin.upsertNotificationRule({ ...rule, enabled: !/** @type {{enabled?: unknown}} */ (rule).enabled })
      if (result?.ok === false || result?.success === false || result?.error) {
        setError(String(readErrorMessage(result, 'Rule change was refused')))
        return
      }
      await load()
    } catch (e) { setError(readErrorMessage(e, 'Rule change failed')) }
  }

  const previewRule = preview ? rules.find(r => r.rule_key === preview.ruleKey) : null
  const previewValidation = previewRule ? validateNotificationRuleRevision(previewRule) : null

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">{rules.filter(r => r.enabled).length} of {rules.length} rules active</p>
        <button onClick={() => previewEvaluation('')} disabled={preview?.loading}
          className="text-xs px-4 py-2 rounded-lg bg-purple-600 text-white hover:bg-purple-500 transition-colors disabled:opacity-50 flex items-center gap-2">
          <Play size={12} /> {preview?.loading ? 'Loading preview…' : 'Preview all (read-only)'}
        </button>
      </div>
      <p className="text-[11px] text-gray-500">Previews never send, auto-close or delete anything. A live evaluation writes events, so it is not run from here.</p>
      {preview && (
        <div className="bg-gray-800 border border-gray-700 rounded-xl p-4 space-y-2" role="group" aria-label="Rule evaluation preview">
          <p className="text-xs font-semibold text-white">
            Evaluation preview (read-only) — {preview.ruleKey ? (previewRule?.rule_key || preview.ruleKey) : 'all rules'}
            {previewRule?.updated_at ? ` · saved revision ${new Date(previewRule.updated_at).toLocaleString()}` : ''}
          </p>
          {previewValidation && !previewValidation.ok && (
            <p className="text-[11px] text-amber-300">Saved revision needs attention: {previewValidation.errors.join(' ')}</p>
          )}
          {preview.loading ? (
            <p className="text-[11px] text-gray-500 animate-pulse">Loading existing events…</p>
          ) : preview.error ? (
            <p className="text-[11px] text-red-300">Preview unavailable — {preview.error}</p>
          ) : preview.groups.length === 0 ? (
            <p className="text-[11px] text-gray-500">No existing events for this rule in the loaded set. Matching organisations are not computed here (no read-only preview RPC yet).</p>
          ) : (
            <div className="space-y-1">
              {preview.groups.map(g => (
                <p key={g.key} className="text-[11px] text-gray-300">
                  {g.entityLabel || g.entityId || 'Unknown'} · {g.entityType || 'source'} · {g.count} observation{g.count === 1 ? '' : 's'} grouped as one issue{g.lastAt ? ` · latest ${new Date(g.lastAt).toLocaleString()}` : ''}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
      {error && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{error}</p>
          <button onClick={() => { setError(null); load() }} className="text-xs text-red-400 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}
      <div className="space-y-2">
        {loading ? (
          <div className="bg-gray-800 rounded-xl p-8 text-center text-gray-500 animate-pulse">Loading rules...</div>
        ) : rules.length === 0 ? (
          <div className="bg-gray-800 rounded-xl p-8 text-center text-gray-500">No rules found.</div>
        ) : (
          rules.map(rule => {
            const meta = hasOwnKey(RULE_LABELS, rule.rule_key) ? RULE_LABELS[rule.rule_key] : { label: rule.rule_key, desc: '' }
            const revision = validateNotificationRuleRevision(rule)
            return (
              <div key={rule.rule_key} className={`bg-gray-800 rounded-xl p-4 flex items-center gap-4 border transition-colors ${rule.enabled ? 'border-gray-700' : 'border-gray-800 opacity-60'}`}>
                <button onClick={() => toggleRule(rule)} disabled={!revision.ok}
                  title={revision.ok ? (rule.enabled ? 'Turn rule off' : 'Turn rule on') : `Saved revision invalid: ${revision.errors.join(' ')}`} aria-label={rule.enabled ? 'Turn rule off' : 'Turn rule on'}
                  className={`w-10 h-6 rounded-full flex items-center transition-colors disabled:opacity-40 ${rule.enabled ? 'bg-purple-600 justify-end' : 'bg-gray-700 justify-start'}`}>
                  <div className="w-4 h-4 bg-white rounded-full mx-1" />
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white">{meta.label}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${SEVERITY_COLORS[rule.severity]}`}>{rule.severity}</span>
                    <span className="text-[10px] text-gray-500">{rule.enabled ? 'On' : 'Off'}</span>
                  </div>
                  <p className="text-[11px] text-gray-500 mt-0.5">{meta.desc}</p>
                  <p className="text-[10px] text-gray-600 mt-1">
                    Cooldown: {rule.cooldown_minutes}min | Channel: {rule.channel} | Saved revision: {rule.updated_at ? new Date(rule.updated_at).toLocaleString() : 'missing'}
                    {!revision.ok && <span className="text-amber-400"> · {revision.errors[0]}</span>}
                  </p>
                </div>
                <button onClick={() => previewEvaluation(rule.rule_key)} disabled={preview?.loading}
                  className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-50 flex items-center gap-1">
                  <Play size={10} /> Preview
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

function EventsTab() {
  const [events, setEvents] = useState(/** @type {unknown[]} */ ([]))
  const [rules, setRules] = useState(/** @type {unknown[]} */ ([]))
  const [rulesError, setRulesError] = useState(/** @type {string|null} */ (null))
  const [filterRule, setFilterRule] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(/** @type {unknown} */ (null))
  const eventFence = useNotificationFence(filterRule)
  const rulesFence = useNotificationFence('notification-event-rules')

  const loadEvents = useCallback(async () => {
    const request = eventFence.current.begin()
    setLoading(true)
    setError(null)
    try {
      const opts = /** @type {{limit: number, ruleKey?: string}} */ ({ limit: 100 })
      if (filterRule) opts.ruleKey = filterRule
      const ev = await window.api.admin.getNotificationEvents(opts)
      if (!eventFence.current.isCurrent(request)) return
      if (!Array.isArray(ev)) throw new Error('Events returned an unexpected shape')
      setEvents(readNotificationEvents(ev))
    } catch (e) {
      if (!eventFence.current.isCurrent(request)) return
      setError(readErrorMessage(e, 'Failed to load events'))
    }
    setLoading(false)
  }, [filterRule])

  // Rules lookup is guarded and reported separately: its failure must not
  // masquerade as "no rules" or break the events list.
  const loadRules = useCallback(async () => {
    const request = rulesFence.current.begin()
    setRulesError(null)
    try {
      const r = await window.api.admin.getNotificationRules()
      if (!rulesFence.current.isCurrent(request)) return
      if (!Array.isArray(r)) throw new Error('Rules returned an unexpected shape')
      setRules(readNotificationRules(r))
    } catch (e) {
      if (!rulesFence.current.isCurrent(request)) return
      setRules([]); setRulesError(String(readErrorMessage(e, 'Rules lookup unavailable')))
    }
  }, [])

  useEffect(() => { loadRules() }, [loadRules])
  useEffect(() => { loadEvents() }, [loadEvents])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button onClick={() => setFilterRule('')}
          className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${!filterRule ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>All Rules</button>
        {rules.map(r => (
          <button key={r.rule_key} onClick={() => setFilterRule(r.rule_key)}
            className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${filterRule === r.rule_key ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
            {hasOwnKey(RULE_LABELS, r.rule_key) ? RULE_LABELS[r.rule_key].label : r.rule_key}
          </button>
        ))}
      </div>
      {rulesError && (
        <p className="text-[11px] text-amber-300" role="status">Rule filter unavailable — events are shown unfiltered by rule. {rulesError}{' '}
          <button onClick={loadRules} className="underline hover:text-white">Retry rules</button>
        </p>
      )}
      <p className="text-[11px] text-gray-400">Operator acknowledgement is unavailable until a separate acknowledgement record is supported. The existing dispatch flag cannot record review safely.</p>
      {error ? (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">Events unavailable — {String(error)}</p>
          <button onClick={() => { setError(null); loadEvents() }} className="text-xs text-red-400 hover:text-white underline">Retry</button>
        </ErrorNotice>
      ) : null}
      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-gray-500 animate-pulse">Loading events...</div>
        ) : error ? (
          <div className="p-8 text-center text-red-300">Events could not be verified.</div>
        ) : events.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No events found.</div>
        ) : (
          <div className="divide-y divide-gray-700 max-h-[500px] overflow-y-auto">
            {events.map(ev => {
              const view = notificationEventTransportView(ev)
              return (
                <div key={ev.id} className="px-4 py-3 flex items-center gap-3 hover:bg-gray-750">
                  <div className={`w-2 h-2 rounded-full shrink-0 ${ev.dispatched ? 'bg-gray-400' : 'bg-amber-400'}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-white truncate">{ev.entity_label || ev.entity_type}</p>
                    <p className="text-[10px] text-gray-500">{RULE_LABELS[ev.rule_key]?.label || ev.rule_key} | {new Date(ev.created_at).toLocaleString()}</p>
                    <p className="text-[10px] text-gray-500">Source: {view.sourceLabel}</p>
                    <p className="text-[10px] text-gray-500">
                      Attempt: {view.attemptLabel} · Recipients: {view.recipientCountLabel} · Retry: {view.retryLabel} · Last error: {view.lastErrorCategoryLabel}
                    </p>
                    <p className="text-[10px] text-gray-600">Provider evidence: {view.providerEvidenceLabel} · {view.operatorStateLabel}</p>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * @template {AdminCompanyReadView} TCompany
 * @param {{onOpenCompany?: (company: TCompany) => void, companies?: TCompany[]}} props
 */
export default function Notifications({ onOpenCompany, companies = [] }) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  if (!scope) return <p className="text-sm text-amber-300">Sign in to view notifications.</p>
  return <ScopedNotifications key={scope} onOpenCompany={onOpenCompany} companies={companies} />
}

/** @template {AdminCompanyReadView} TCompany @param {{onOpenCompany?:(company:TCompany)=>void,companies:TCompany[]}} props */
function ScopedNotifications({ onOpenCompany, companies }) {
  const [tab, setTab] = useState('inbox')

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Bell className="text-purple-400" size={20} />
        <h2 className="text-white font-semibold text-lg">Notifications</h2>
      </div>
      <div className="flex gap-1 bg-gray-800 rounded-lg p-1">
        {[['inbox', 'Inbox'], ['rules', 'Rules'], ['events', 'Events']].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex-1 text-xs py-2 rounded-md transition-colors ${tab === id ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'inbox' && <InboxTab onOpenCompany={onOpenCompany} companies={companies} />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'events' && <EventsTab />}
    </div>
  )
}
