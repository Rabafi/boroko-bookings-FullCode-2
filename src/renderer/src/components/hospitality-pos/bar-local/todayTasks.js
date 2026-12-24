// @ts-check
/**
 * Pure Today task projection (W14a). Inputs are already-verified local
 * read results (or explicit per-section failures); this function only
 * ranks them into the three manager groups. No writes, no dates from the
 * renderer clock alone — `now` is supplied by the caller from its verified
 * state load. Denied sections produce no tasks and no counts.
 */

export const TODAY_STAGES = Object.freeze(['before-opening', 'during-shift', 'before-close'])

const PAYMENT_INTENT_COMMANDS = new Set(['sale.commit', 'tab.settle', 'terminal.reconcile_no_charge', 'sale.comp'])

/** Three hours is a fixture default for "unusually old", never a close rule. */
export const OLD_TAB_MS = 3 * 60 * 60 * 1000

/**
 * @param {{
 *   now: number,
 *   unresolvedIntents?: Array<Record<string, unknown>>,
 *   openTabs?: Array<Record<string, unknown>>,
 *   lowStockCount?: number,
 *   cashupPendingCount?: number,
 *   billsSummary?: Record<string, unknown>|null,
 *   accountingChecks?: {period:string,groups:Record<string,number|null>}|null,
 *   protectionIssue?: {label:string, reasonCode:string}|null,
 * }} snapshot
 * @returns {Array<{kind:string, id:string, stage:string, urgency:number, reasonCode:string, entityRef:string|null, asOf:string, requiredCapability:string|null, actionKey:string}>}
 */
export function buildTodayTasks(snapshot) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const now = Number(snap.now || 0)
  const asOf = Number.isFinite(now) && now > 0 ? new Date(now).toISOString() : ''
  /** @type {Array<Record<string, unknown>>} */ const tasks = []
  const push = (/** @type {Record<string, unknown>} */ task) => tasks.push({ asOf, ...task })

  for (const intent of Array.isArray(snap.unresolvedIntents) ? snap.unresolvedIntents : []) {
    if (!intent || typeof intent !== 'object') continue
    const command = String(intent.command || '')
    if (!PAYMENT_INTENT_COMMANDS.has(command)) continue
    push({
      kind: 'unresolved-payment', id: `unresolved:${String(intent.operation_id || command)}`,
      stage: 'during-shift', urgency: 0, reasonCode: 'unresolved-payment',
      entityRef: String(intent.operation_id || ''), requiredCapability: 'pos.view', actionKey: 'till-recovery'
    })
  }

  const openTabs = Array.isArray(snap.openTabs) ? snap.openTabs : []
  for (const tab of openTabs) {
    if (!tab || typeof tab !== 'object') continue
    const openedAt = Date.parse(String(tab.opened_at || tab.created_at || ''))
    if (Number.isFinite(openedAt) && now - openedAt > OLD_TAB_MS) {
      push({
        kind: 'old-tab', id: `tab:${String(tab.id || tab.tab_id || '')}`,
        stage: 'during-shift', urgency: 2, reasonCode: 'tab-open-over-3h',
        entityRef: String(tab.id || tab.tab_id || ''), requiredCapability: 'pos.view', actionKey: 'open-tabs'
      })
    }
  }
  if (openTabs.length > 0) {
    push({
      kind: 'open-tabs', id: 'tabs:open', stage: 'before-close', urgency: 2, reasonCode: 'open-tabs-remain',
      entityRef: null, requiredCapability: 'pos.view', actionKey: 'open-tabs'
    })
  }

  if (Number(snap.lowStockCount || 0) > 0) {
    push({
      kind: 'low-stock', id: 'stock:low', stage: 'during-shift', urgency: 3, reasonCode: 'low-stock',
      entityRef: null, requiredCapability: 'inventory.view', actionKey: 'low-stock'
    })
  }

  const bills = snap.billsSummary && typeof snap.billsSummary === 'object' ? snap.billsSummary : null
  if (bills) {
    const dueToday = Number(bills.due_today_outstanding || 0)
    const dueSeven = Number(bills.due_in_seven_days_outstanding || 0)
    if (dueToday > 0 || dueSeven > 0) {
      push({
        kind: 'due-bills', id: 'bills:due', stage: 'during-shift', urgency: dueToday > 0 ? 1 : 3,
        reasonCode: dueToday > 0 ? 'bills-due-today' : 'bills-due-in-seven-days',
        entityRef: null, requiredCapability: 'accounting.manage', actionKey: 'due-bills'
      })
    }
    if (Number(bills.overdue_outstanding || 0) > 0) {
      push({
        kind: 'overdue-bills', id: 'bills:overdue', stage: 'during-shift', urgency: 1, reasonCode: 'bills-overdue',
        entityRef: null, requiredCapability: 'accounting.manage', actionKey: 'due-bills'
      })
    }
  }

  if (Number(snap.cashupPendingCount || 0) > 0) {
    push({
      kind: 'cashup-review', id: 'cashup:pending', stage: 'before-close', urgency: 1, reasonCode: 'cashup-awaiting-review',
      entityRef: null, requiredCapability: 'pos.cashup', actionKey: 'cashups'
    })
  }

  const accounting = snap.accountingChecks
  if (accounting && /^\d{4}-(0[1-9]|1[0-2])$/.test(accounting.period)) {
    const definitions = [
      ['bank', 'during-shift', 'bank-checks'], ['documents', 'during-shift', 'document-checks'],
      ['payroll', 'before-close', 'payroll-checks'], ['close', 'before-close', 'close-checks']
    ]
    for (const [kind, stage, reason] of definitions) {
      const count = accounting.groups?.[kind]
      if (!Number.isSafeInteger(count) || count <= 0) continue
      push({ kind: `${kind}-review`, id: `accounting:${kind}:${accounting.period}`, stage, urgency: 2,
        reasonCode: reason, entityRef: accounting.period, requiredCapability: 'accounting.manage', actionKey: kind })
    }
  }

  // The caller supplies only a verified local protection action.
  const protection = snap.protectionIssue
  if (protection && ['save_now', 'setup_copy', 'reconnect_drive', 'retry_copy', 'check_key', 'test_backup', 'review_result'].includes(protection.reasonCode)) {
    push({
      kind: 'protection-review', id: 'protection:local', stage: 'before-opening',
      urgency: 2, reasonCode: 'protection-incomplete', entityRef: null,
      requiredCapability: 'backup.manage', actionKey: 'local-protection',
      label: protection.label
    })
  }

  tasks.sort((a, b) =>
    (TODAY_STAGES.indexOf(String(a.stage)) - TODAY_STAGES.indexOf(String(b.stage)))
    || (Number(a.urgency) - Number(b.urgency))
    || String(a.id).localeCompare(String(b.id)))
  return tasks
}

/**
 * Classify a Today section load failure. Package/capability refusals are
 * 'denied' (retrying will not help — the operator needs the add-on or a
 * different role); everything else is a transient 'failed' worth a refresh.
 * @param {unknown} error
 * @returns {'denied'|'failed'}
 */
export function classifyTodaySectionError(error) {
  const text = `${(error && typeof error === 'object' ? (error.code || '') : '')} ${(error && typeof error === 'object' ? (error.message || '') : String(error || ''))}`.toUpperCase()
  return /ENTITLEMENT|LICENSE|CAPABIL|FORBIDDEN|NOT_ENTITLED|401|403|NOT ENABLED|PACKAGE/.test(text) ? 'denied' : 'failed'
}

/**
 * Human "checked at" label for the Today footer (never raw ISO/UTC).
 * @param {string} asOfIso
 * @param {number} nowMs
 * @param {string} [timeZone] Verified business timezone when displaying a business report.
 */
export function formatTodayCheckedAt(asOfIso, nowMs, timeZone) {
  const t = Date.parse(String(asOfIso || ''))
  if (!Number.isFinite(t)) return ''
  const now = Number(nowMs || 0)
  if (Number.isFinite(now) && now > 0 && t > now) return ''
  let dateParts, clock, shortDate
  try {
    dateParts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    clock = new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit' })
    shortDate = new Intl.DateTimeFormat(undefined, { timeZone, day: 'numeric', month: 'short' })
  } catch { return '' }
  const dateKey = (/** @type {number} */ value) => {
    const parts = Object.fromEntries(dateParts.formatToParts(value).map(part => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}`
  }
  const diff = Number.isFinite(now) && now > 0 ? now - t : -1
  if (diff >= 0 && diff < 45_000) return 'just now'
  if (diff >= 60_000 && diff < 60 * 60_000) return `${Math.round(diff / 60000)} min ago`
  const time = clock.format(t)
  if (Number.isFinite(now) && now > 0) {
    const today = dateKey(now)
    if (dateKey(t) === today) return `Today at ${time}`
    // Subtract a calendar day in UTC after resolving the business-local date.
    // This also works across daylight-saving changes.
    const yesterday = new Date(`${today}T00:00:00Z`)
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    if (dateKey(t) === yesterday.toISOString().slice(0, 10)) return `Yesterday at ${time}`
  }
  return `${shortDate.format(t)} at ${time}`
}

const TODAY_REASON_TEXT = Object.freeze({
  'unresolved-payment': 'Check the previous result before charging again',
  'tab-open-over-3h': 'Open for over 3 hours',
  'open-tabs-remain': 'Settle or close before cash-up completes',
  'low-stock': 'At or below reorder level',
  'bills-due-today': 'Due today',
  'bills-due-in-seven-days': 'Due within 7 days',
  'bills-overdue': 'Past its due date',
  'cashup-awaiting-review': 'Awaiting manager review',
  'bank-checks': 'Review this month’s bank reconciliation checks',
  'document-checks': 'Review draft supplier documents for this month',
  'payroll-checks': 'Review unfinished payroll runs for this month',
  'close-checks': 'Review this month’s journal checks'
})

/** Operator-readable reason line for a Today task (never the raw reasonCode). */
export function todayTaskReasonText(task) {
  if (task?.kind === 'protection-review') return 'Review the latest local protection check'
  const code = String(task?.reasonCode || '')
  const reason = TODAY_REASON_TEXT[code] || String(task?.kind || '')
  return ['bank-checks','document-checks','payroll-checks','close-checks'].includes(code) && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(task?.entityRef || ''))
    ? `${reason} · ${task.entityRef}` : reason
}

/** Top tasks per stage with critical blockers always retained. */
export function groupTodayTasks(tasks, perGroup = 3) {
  /** @type {Record<string, Array<Record<string, unknown>>>} */
  const grouped = { 'before-opening': [], 'during-shift': [], 'before-close': [] }
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const stage = String(task?.stage || '')
    if (grouped[stage]) grouped[stage].push(task)
  }
  /** @type {Record<string, {visible: Array<Record<string, unknown>>, overflow: number}>} */
  const result = {}
  for (const stage of TODAY_STAGES) {
    const list = grouped[stage]
    const critical = list.filter((task) => Number(task.urgency) === 0)
    const rest = list.filter((task) => Number(task.urgency) !== 0)
    const visible = [...critical, ...rest.slice(0, Math.max(0, perGroup - critical.length))]
    result[stage] = { visible, overflow: Math.max(0, list.length - visible.length) }
  }
  return result
}
