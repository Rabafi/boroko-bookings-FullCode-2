// @ts-check
/**
 * Ranked work-list builder for Today (CC06, bounded).
 * Pure presentation logic over the existing app_get_admin_today task types:
 * one ranked list — immediate integrity/trading, then waiting/overdue,
 * then upcoming — with a factual reason and one next step per row.
 * Duplicates for the same underlying issue are grouped under one row.
 * A missing/failed source is reported as unavailable, never as zero.
 * Persistence (CC06): when the caller supplies persisted per-issue states
 * (assignment, snooze-until, explicit resolution — see
 * normalizeWorkItemStates), items are annotated and snoozed/resolved
 * items move to `snoozedItems`; they resurface here when the snooze
 * expires or the severity materially worsens. This module never writes
 * state itself.
 */

import { isLeadWorkStage as sharedIsLeadWorkStage, isOpenTicketStatus } from '../../utils/commandCentralCards.js'
import { presentMoneyAmount } from '../../utils/adminMetrics.js'
import { localSupportFollowups } from '../../../../shared/commandCentralIncidents.js'

export const LIVE_WORK_STATUSES = Object.freeze(['open', 'acknowledged', 'in_progress'])

/**
 * Shared live-work predicate (same contract as commandCentralCards /
 * SupportTickets / getCompanyStats): open, acknowledged and in_progress
 * count; closed and resolved never do.
 * @param {unknown} status
 */
export function isLiveWorkStatus(status) {
  return isOpenTicketStatus(status)
}

/**
 * Lead work predicate (CC11): delegates to the shared normaliser so Today,
 * Leads, Cockpit and Bulk agree. Historic converted/dropped are terminal,
 * and unrecognised stages fall in the review bucket — neither is live work.
 * @param {unknown} stage
 */
export function isLeadWorkStage(stage) {
  return sharedIsLeadWorkStage(stage)
}

export const WORK_BUCKET_LABELS = Object.freeze({
  0: 'Immediate',
  1: 'Waiting / overdue',
  2: 'Upcoming'
})

/** Existing task types only. recent_payments is informational and excluded from ranked work. */
export const WORK_SOURCES = Object.freeze([
  { key: 'failed_devices', label: 'Device sync & reconciliation', section: 'fleet', nextStep: 'Open Devices and check the failing upload' },
  { key: 'urgent_tickets', label: 'Support cases needing attention', section: 'tickets', nextStep: 'Open Support and review the case' },
  { key: 'overdue_bookings', label: 'Overdue bookings', section: 'finance', nextStep: 'Open Access & billing and follow up the balance' },
  { key: 'lead_followups', label: 'Prospect follow-ups due', section: 'leads', nextStep: 'Open Customers → Prospects and make the follow-up' },
  { key: 'trials_ending', label: 'Trials ending soon', section: 'licensing', nextStep: 'Open Access & billing and agree the renewal or conversion' }
])

const SOURCE_BY_KEY = Object.fromEntries(WORK_SOURCES.map((s) => [s.key, s]))

/** @param {unknown} value */
function text(value) {
  const t = value === null || value === undefined ? '' : String(value).trim()
  return t || null
}

/**
 * Normalise persisted per-issue work states into a Map keyed by the
 * builder's deterministic issue id (`<sourceKey>:<entityKey>`). Accepts
 * an array of records, a Map, or a plain object keyed by issue id.
 * Records keep only operator-work fields (assignee, snooze, resolution,
 * version, severity at snooze, audit identity/time); malformed records
 * and records without a stable issue key are ignored.
 * @param {unknown} input
 * @returns {Map<string, Record<string, unknown>>}
 */
export function normalizeWorkItemStates(input) {
  const map = new Map()
  const entries = []
  if (Array.isArray(input)) {
    for (const record of input) entries.push([null, record])
  } else if (input instanceof Map) {
    for (const [key, record] of input.entries()) entries.push([key, record])
  } else if (input && typeof input === 'object') {
    for (const [key, record] of Object.entries(/** @type {Record<string, unknown>} */ (input))) entries.push([key, record])
  }
  for (const [mapKey, record] of entries) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue
    const row = /** @type {Record<string, unknown>} */ (record)
    const issueId = text(row.issueId || row.issue_id || row.subjectKey || row.subject_key || row.id) || text(mapKey)
    if (!issueId) continue
    map.set(issueId, {
      assignee: text(row.assignee_email || row.assigneeEmail || row.assignee_id || row.assigneeId || row.assignee),
      assigneeName: text(row.assignee_name || row.assigneeName),
      snoozeUntil: text(row.snooze_until || row.snoozeUntil),
      resolution: text(row.resolution),
      status: text(row.status),
      severityAtSnooze: text(row.severity_at_snooze || row.severityAtSnooze),
      version: Number.isSafeInteger(row.version) ? row.version : null,
      updatedBy: text(row.updated_by || row.updatedBy || row.updated_by_email),
      updatedAt: text(row.updated_at || row.updatedAt)
    })
  }
  return map
}

// Work state is persisted against these keys. Display names and document
// numbers can collide across companies and must never identify an issue.
/** @param {unknown} value */
function stableId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : null
}

/** @param {Record<string, unknown>} row */
function companyIdOf(row) {
  return stableId(row.lodge_id) || stableId(row.company_id) || stableId(row.companyId)
}

/**
 * @param {{data?: unknown, loadFailed?: boolean, now?: number, states?: unknown}} input
 * `data` is the raw app_get_admin_today payload. ok:false, a thrown load,
 * a non-object payload, or a missing/non-array section makes that source
 * unavailable (unknown), never an empty/zero count. `states` optionally
 * carries persisted per-issue assignment/snooze/resolution records
 * (see normalizeWorkItemStates).
 */
export function buildWorkList(input = {}) {
  const now = typeof input?.now === 'number' ? input.now : Date.now()
  const data = input?.data
  const unavailableSources = []
  /** @type {Record<string, number|null>} */
  const countsBySource = {}
  for (const source of WORK_SOURCES) countsBySource[source.key] = null

  const payloadUsable = !!input?.loadFailed !== true && !!data && typeof data === 'object' && !Array.isArray(data) && /** @type {Record<string, unknown>} */ (data).ok !== false
  if (!payloadUsable) {
    for (const source of WORK_SOURCES) unavailableSources.push({ ...source })
    return { items: [], snoozedItems: [], unavailableSources, incompleteSources: [], countsBySource, totalLive: 0, totalSnoozed: 0, totalObservations: 0 }
  }
  const payload = /** @type {Record<string, unknown>} */ (data)
  const items = []
  /** @type {Map<string, number>} */
  const skipped = new Map()
  /** @param {string} key */
  const markIncomplete = (key) => skipped.set(key, (skipped.get(key) || 0) + 1)

  // ── failed_devices: group repeat reports per company+device into one issue ──
  {
    const key = 'failed_devices'
    const rows = payload[key]
    if (!Array.isArray(rows)) {
      unavailableSources.push({ ...SOURCE_BY_KEY[key] }); countsBySource[key] = null
    } else {
      const groups = new Map()
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { markIncomplete(key); continue }
        const row = /** @type {Record<string, unknown>} */ (raw)
        const companyId = companyIdOf(row)
        const deviceId = stableId(row.device_id)
        if (!companyId || !deviceId) { markIncomplete(key); continue }
        const companyLabel = text(row.lodge_name || row.company_name) || companyId
        const groupKey = `${companyId}|${deviceId}`
        const existing = groups.get(groupKey)
        const failed = Number(row.failed_queue_count || 0)
        const latest = text(row.reported_at)
        if (existing) {
          existing.observations += 1
          existing.failedQueue = Math.max(existing.failedQueue, failed)
          existing.issueTypes = [...new Set([...existing.issueTypes, text(row.issue_type) || 'sync_failure'])]
          if (latest && (!existing.dueAt || latest > existing.dueAt)) existing.dueAt = latest
          existing.reconciliation = text(row.reconciliation_state) || existing.reconciliation
        } else {
          groups.set(groupKey, {
            id: `failed_devices:${groupKey}`,
            bucket: 0,
            kind: key,
            sourceKey: key,
            companyId,
            entityId: deviceId,
            title: `${companyLabel} — ${deviceId}`,
            failedQueue: failed,
            issueTypes: [text(row.issue_type) || 'sync_failure'],
            reconciliation: text(row.reconciliation_state),
            dueAt: latest || null,
            observations: 1
          })
        }
      }
      for (const g of groups.values()) {
        const issueLabel = g.issueTypes.includes('mismatch') && g.issueTypes.includes('sync_failure')
          ? 'failed uploads and reconciliation mismatch'
          : g.issueTypes.includes('mismatch') ? 'reconciliation mismatch' : 'failed uploads'
        items.push({
          ...g,
          reason: `${g.failedQueue} failed upload(s) · ${issueLabel}${g.reconciliation ? ` · reconciliation ${g.reconciliation}` : ''}${g.observations > 1 ? ` · ${g.observations} reports grouped` : ''}`,
          nextStep: SOURCE_BY_KEY[key].nextStep,
          section: SOURCE_BY_KEY[key].section,
          status: null,
          severity: g.issueTypes.includes('mismatch') ? 'high' : 'medium'
        })
      }
      countsBySource[key] = groups.size
    }
  }

  // ── urgent_tickets: live predicate + dedupe by ticket id ──
  {
    const key = 'urgent_tickets'
    const rows = payload[key]
    if (!Array.isArray(rows)) {
      unavailableSources.push({ ...SOURCE_BY_KEY[key] }); countsBySource[key] = null
    } else {
      const seen = new Map()
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { markIncomplete(key); continue }
        const row = /** @type {Record<string, unknown>} */ (raw)
        if (!isLiveWorkStatus(row.status)) continue
        const id = stableId(row.id) || stableId(row.entity_id)
        if (!id) { markIncomplete(key); continue }
        const dedupeKey = id
        const existing = seen.get(dedupeKey)
        if (existing) { existing.observations += 1; continue }
        const priority = text(row.priority) || 'Normal'
        const urgent = ['urgent', 'critical'].includes(priority.toLowerCase())
        const item = {
          id: `urgent_tickets:${id}`,
          bucket: urgent ? 0 : 1,
          kind: key,
          sourceKey: key,
          companyId: companyIdOf(row),
          entityId: id,
          title: text(row.title) || 'Untitled ticket',
          reason: `${text(row.company_name || row.lodge_name) || 'Unknown company'} · ${priority} priority · ${text(row.status) || 'open'}`,
          nextStep: SOURCE_BY_KEY[key].nextStep,
          section: SOURCE_BY_KEY[key].section,
          status: text(row.status),
          dueAt: text(row.created_at),
          severity: urgent ? 'high' : 'medium',
          observations: 1
        }
        seen.set(dedupeKey, item)
        items.push(item)
      }
      countsBySource[key] = seen.size
    }
  }

  // ── overdue_bookings: unpaid/partial only, dedupe by booking id ──
  {
    const key = 'overdue_bookings'
    const rows = payload[key]
    if (!Array.isArray(rows)) {
      unavailableSources.push({ ...SOURCE_BY_KEY[key] }); countsBySource[key] = null
    } else {
      const seen = new Map()
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { markIncomplete(key); continue }
        const row = /** @type {Record<string, unknown>} */ (raw)
        const paymentStatus = (text(row.payment_status) || '').toLowerCase()
        if (paymentStatus && !['unpaid', 'partial'].includes(paymentStatus)) continue
        const id = stableId(row.id) || stableId(row.booking_id)
        if (!id) { markIncomplete(key); continue }
        const dedupeKey = id
        const existing = seen.get(dedupeKey)
        if (existing) { existing.observations += 1; continue }
        const daysOverdue = Number(row.days_overdue || 0)
        const item = {
          id: `overdue_bookings:${dedupeKey}`,
          bucket: 1,
          kind: key,
          sourceKey: key,
          companyId: companyIdOf(row),
          entityId: id,
          title: `${text(row.booking_number) ? `#${text(row.booking_number)} — ` : ''}${text(row.lodge_name) || 'Unknown company'}`,
          // CC14: balance money is shown only with its source-declared
          // currency; the Today RPC does not declare one, so the amount is
          // labelled unavailable rather than guessed ($/bare-number defect).
          reason: `${presentMoneyAmount({ amount: row.balance, currency: row.currency }) || 'Balance amount unavailable — currency not declared by source'}${daysOverdue ? ` · ${daysOverdue}d overdue` : ''}${paymentStatus ? ` · ${paymentStatus}` : ''}`,
          nextStep: SOURCE_BY_KEY[key].nextStep,
          section: SOURCE_BY_KEY[key].section,
          status: text(row.payment_status),
          dueAt: null,
          severity: daysOverdue >= 7 ? 'high' : 'medium',
          observations: 1,
          _sortDaysOverdue: daysOverdue
        }
        seen.set(dedupeKey, item)
        items.push(item)
      }
      countsBySource[key] = seen.size
    }
  }

  // ── lead_followups: lead-stage predicate, overdue ranks before upcoming ──
  {
    const key = 'lead_followups'
    const rows = payload[key]
    if (!Array.isArray(rows)) {
      unavailableSources.push({ ...SOURCE_BY_KEY[key] }); countsBySource[key] = null
    } else {
      const seen = new Map()
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { markIncomplete(key); continue }
        const row = /** @type {Record<string, unknown>} */ (raw)
        if (!isLeadWorkStage(row.stage || row.status)) continue
        const id = stableId(row.id) || stableId(row.lead_id)
        if (!id) { markIncomplete(key); continue }
        const dedupeKey = id
        const existing = seen.get(dedupeKey)
        if (existing) { existing.observations += 1; continue }
        const followUpAt = text(row.follow_up_at)
        const dueTime = followUpAt ? new Date(followUpAt).getTime() : NaN
        const overdue = Number.isFinite(dueTime) ? dueTime <= now : Number(row.days_overdue || 0) >= 0
        const item = {
          id: `lead_followups:${dedupeKey}`,
          bucket: overdue ? 1 : 2,
          kind: key,
          sourceKey: key,
          companyId: companyIdOf(row),
          entityId: id,
          title: `${text(row.contact_name) || 'Prospect'} — ${text(row.lodge_name) || 'Unknown company'}`,
          reason: followUpAt ? `Follow-up ${overdue ? 'was due' : 'due'} ${followUpAt}${text(row.stage || row.status) ? ` · ${text(row.stage || row.status)}` : ''}` : 'Follow-up due',
          nextStep: SOURCE_BY_KEY[key].nextStep,
          section: SOURCE_BY_KEY[key].section,
          status: text(row.stage || row.status),
          dueAt: followUpAt,
          severity: 'medium',
          observations: 1
        }
        seen.set(dedupeKey, item)
        items.push(item)
      }
      countsBySource[key] = seen.size
    }
  }

  // ── trials_ending: explicit upcoming renewal warnings ──
  {
    const key = 'trials_ending'
    const rows = payload[key]
    if (!Array.isArray(rows)) {
      unavailableSources.push({ ...SOURCE_BY_KEY[key] }); countsBySource[key] = null
    } else {
      const seen = new Map()
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { markIncomplete(key); continue }
        const row = /** @type {Record<string, unknown>} */ (raw)
        const id = stableId(row.id) || companyIdOf(row)
        if (!id) { markIncomplete(key); continue }
        const dedupeKey = id
        const existing = seen.get(dedupeKey)
        if (existing) { existing.observations += 1; continue }
        const daysLeft = row.days_left === null || row.days_left === undefined ? null : Number(row.days_left)
        const item = {
          id: `trials_ending:${dedupeKey}`,
          bucket: 2,
          kind: key,
          sourceKey: key,
          companyId: id,
          entityId: id,
          title: text(row.lodge_name) || 'Unknown company',
          reason: `${daysLeft === null ? 'Trial ending soon' : `Trial ends in ${daysLeft} day(s)`}${text(row.trial_ends_at) ? ` · ${text(row.trial_ends_at)}` : ''}`,
          nextStep: SOURCE_BY_KEY[key].nextStep,
          section: SOURCE_BY_KEY[key].section,
          status: null,
          dueAt: text(row.trial_ends_at),
          severity: daysLeft !== null && daysLeft <= 1 ? 'high' : 'medium',
          observations: 1
        }
        seen.set(dedupeKey, item)
        items.push(item)
      }
      countsBySource[key] = seen.size
    }
  }

  const incompleteSources = [...skipped].map(([key, skippedRows]) => {
    countsBySource[key] = null
    return { ...SOURCE_BY_KEY[key], skippedRows }
  })

  // Each verified fact has its own revision-bound work item. Stale evidence
  // requests a refresh without asserting that any previous fault persists.
  items.push(...localSupportFollowups(payload.local_support_evidence, now))

  const severityRank = { high: 0, medium: 1, low: 2 }
  // Within a bucket, integrity/trading sources precede customer-waiting ones.
  const kindRank = { failed_devices: 0, local_support: 1, urgent_tickets: 2, overdue_bookings: 3, lead_followups: 4, trials_ending: 5 }
  // Prepare sort keys once for large cached fleets.
  const ranked = items.map((item) => {
    const time = item.dueAt ? Date.parse(item.dueAt) : NaN
    return { item, bucket: item.bucket, kind: kindRank[item.sourceKey] ?? 9,
      severity: severityRank[item.severity] ?? 1, days: Number(item._sortDaysOverdue || 0),
      time: Number.isFinite(time) ? time : Infinity, id: String(item.id) }
  })
  ranked.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket
    const kind = a.kind - b.kind
    if (kind !== 0) return kind
    const sev = a.severity - b.severity
    if (sev !== 0) return sev
    const days = b.days - a.days
    if (days !== 0) return days
    if (a.time !== b.time) return a.time - b.time
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  for (let i = 0; i < ranked.length; i++) {
    items[i] = ranked[i].item
    if ('_sortDaysOverdue' in items[i]) delete items[i]._sortDaysOverdue
  }

  // CC06 persistence application: annotate each issue with its persisted
  // state when the caller supplied one. Snoozed (unexpired) or explicitly
  // resolved issues move to snoozedItems; expiry or a materially worse
  // severity than the one recorded at snooze time resurfaces the issue.
  const totalObservations = items.reduce((sum, i) => sum + Math.max(0, (i.observations || 1) - 1), 0)
  const stateMap = normalizeWorkItemStates(input?.states)
  const activeItems = []
  const snoozedItems = []
  for (const item of items) {
    const state = stateMap.get(item.id) || null
    item.state = state
    if (!state) { activeItems.push(item); continue }
    const snoozeTime = state.snoozeUntil ? Date.parse(state.snoozeUntil) : Number.NaN
    const snoozed = Number.isFinite(snoozeTime) && snoozeTime > now
    const resolved = !!state.resolution
      || ['resolved', 'done', 'closed', 'completed'].includes(String(state.status || '').toLowerCase())
    const worsened = !!state.severityAtSnooze
      && (severityRank[item.severity] ?? 1) < (severityRank[state.severityAtSnooze] ?? 1)
    if ((snoozed || resolved) && !worsened) {
      item.snoozed = snoozed && !resolved
      item.resolvedByState = resolved
      snoozedItems.push(item)
    } else {
      if (worsened) item.resurfaced = true
      activeItems.push(item)
    }
  }

  return {
    items: activeItems,
    snoozedItems,
    unavailableSources,
    incompleteSources,
    countsBySource,
    totalLive: activeItems.length,
    totalSnoozed: snoozedItems.length,
    // Extra observations folded into grouped rows (duplicates/repeat reports).
    totalObservations
  }
}
