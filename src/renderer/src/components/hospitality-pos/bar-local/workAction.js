// @ts-check
/**
 * One next-action decision for the staff start/finish path (R05, after
 * Daily-trading "Implement one decision function"). Pure: every input is a
 * verified read state — explicit unknown / failed / verified-none /
 * verified-present, never a null that conflates them. Evaluation order is
 * fixed: reconnect/lock → unresolved previous work → permission →
 * rejected drawer recount → failed sections → entry action, with exit
 * blockers always computed in their fixed order for the Finish surface.
 * The server independently validates every action; this only chooses
 * which button exists.
 */

/**
 * @typedef {'verified-open'|'verified-none'|'failed'|'unknown'} ReadState
 */

/**
 * @param {{
 *   authorityReachable?: boolean,
 *   sessionVerified?: boolean,
 *   unresolvedMine?: boolean,
 *   canTrade?: boolean,
 *   cashModel?: 'shared_drawer'|'personal_bank'|null,
 *   attendanceRequired?: boolean,
 *   attendanceState?: ReadState,
 *   shiftState?: ReadState,
 *   drawerState?: ReadState|'verified-rejected',
 *   unresolvedPayment?: boolean,
 *   basketUnsettled?: boolean,
 *   openTabCount?: number,
 *   returnedPending?: boolean,
 * }} snapshot
 * @returns {{action: string, blockers: string[], failedSections: string[], attendanceAction: string|null, finishBlockers: string[]}}
 */
export function deriveWorkAction(snapshot) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const attendanceState = snap.attendanceState || 'unknown'
  const shiftState = snap.shiftState || 'unknown'
  const drawerState = snap.drawerState || 'unknown'
  const attendanceRequired = snap.attendanceRequired === true

  /** @type {string[]} */ const finishBlockers = []
  if (snap.unresolvedPayment === true) finishBlockers.push('unresolved-payment')
  if (snap.basketUnsettled === true) finishBlockers.push('unsettled-basket')
  if (Number(snap.openTabCount || 0) > 0) finishBlockers.push('open-tabs')
  if (snap.returnedPending === true) finishBlockers.push('returned-count')
  if (attendanceState === 'verified-open') finishBlockers.push('handover-with-attendance')

  const done = (/** @type {string} */ action, /** @type {Partial<{blockers:string[], failedSections:string[], attendanceAction:string|null}>} */ extra = {}) => ({
    action,
    blockers: extra.blockers || [],
    failedSections: extra.failedSections || [],
    attendanceAction: extra.attendanceAction || null,
    finishBlockers
  })

  if (snap.authorityReachable === false) return done('reconnect')
  if (snap.sessionVerified !== true) return done('lock')
  if (snap.unresolvedMine === true) return done('check-previous')
  if (snap.canTrade !== true) return done('none', { blockers: ['no-trading-permission'] })
  if (drawerState === 'verified-rejected') return done('resolve-recount')

  /** @type {string[]} */ const failedSections = []
  if (shiftState === 'failed' || shiftState === 'unknown') failedSections.push('shift')
  if (attendanceState === 'failed' || attendanceState === 'unknown') failedSections.push('attendance')
  const drawerRelevant = snap.cashModel === 'shared_drawer' && shiftState !== 'verified-open'
  if (drawerRelevant && (drawerState === 'failed' || drawerState === 'unknown')) failedSections.push('drawer')
  if (snap.cashModel == null && shiftState !== 'verified-open') failedSections.push('cash-model')

  if (shiftState === 'verified-open') {
    return done('resume-selling', {
      failedSections: failedSections.filter((section) => section === 'attendance'),
      attendanceAction: attendanceRequired && attendanceState === 'verified-none' ? 'clock-in-offered' : null,
    })
  }
  if (failedSections.length > 0) return done('check-status', { failedSections })

  if (attendanceState === 'verified-open') return done('start-selling')
  return done('start-work', {
    attendanceAction: attendanceRequired ? 'clock-in-then-start' : null,
  })
}

/** Surfaces that must agree on the one next action (R05 unification). */
export const WORK_SURFACES = Object.freeze(['my-shift', 'team', 'till', 'sell'])

/**
 * Surface view of the single decision above. Every surface shares the
 * same underlying decision and blockers; only the primary affordance is
 * surface-specific. Till/Sell never start trading from a start-work
 * decision — they route the operator to My Shift instead of inventing a
 * second start path.
 * @param {Parameters<typeof deriveWorkAction>[0]} snapshot
 * @param {string} surface
 * @returns {ReturnType<typeof deriveWorkAction> & {surface: string, primaryAction: string, blocked: boolean}}
 */
export function deriveSurfaceWorkAction(snapshot, surface) {
  const decision = deriveWorkAction(snapshot)
  const normalizedSurface = WORK_SURFACES.includes(surface) ? surface : 'my-shift'
  const onTradingSurface = normalizedSurface === 'till' || normalizedSurface === 'sell'
  let primaryAction = decision.action
  let blocked = false
  if (onTradingSurface) {
    if (decision.action === 'resume-selling' || decision.action === 'start-selling') {
      primaryAction = 'sell'
    } else if (decision.action === 'start-work') {
      primaryAction = 'start-from-my-shift'
      blocked = true
    } else {
      blocked = true
    }
  }
  return { ...decision, surface: normalizedSurface, primaryAction, blocked }
}

const READ_STATES = Object.freeze(['verified-open', 'verified-none', 'failed', 'unknown'])
const DRAWER_STATES = Object.freeze([...READ_STATES, 'verified-rejected'])
const isRecord = (/** @type {unknown} */ value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Attendance read state from an already-validated list of open attendance
 * rows (e.g. the Team board's verified snapshot): 'verified-open' only
 * when the actor's own row is present, 'verified-none' only from a verified
 * load with no such row, otherwise the honest 'unknown'.
 * @param {unknown} rows @param {unknown} staffId @param {unknown} verified
 * @returns {ReadState}
 */
export function attendanceStateFromOpenRows(rows, staffId, verified) {
  if (verified !== true || !Array.isArray(rows) || typeof staffId !== 'string' || !staffId) return 'unknown'
  const ownOpen = rows.some((row) => isRecord(row) && (row.staff_user_id ?? row.staff_id) === staffId)
  return ownOpen ? 'verified-open' : 'verified-none'
}

/**
 * Build a deriveWorkAction snapshot ONLY from verified evidence, or return
 * null so the caller omits the mount instead of guessing a field. Gating
 * evidence must be actual booleans — a caller whose capability snapshot is
 * absent (rather than verified-false) passes undefined and gets null;
 * 'unknown'/'failed' read states are honest assertions a caller makes from
 * its own not-read/failed evidence, never conflated with verified-none.
 * `unresolvedMine` is required on every surface except 'team': Team does
 * not read Till unresolved work and must never assert check-previous from
 * its separate pending-attendance state (Team renders that warning itself).
 *
 * Till/Sell adoption still needs, from Till itself: a verified attendance
 * read state, a shift read state that distinguishes failed/not-loaded from
 * verified-none, an unresolved boolean that distinguishes a failed recovery
 * probe from verified-none, and a boolean trading capability for the
 * serving operator. Until those reads exist Till must not build a snapshot.
 *
 * @param {{
 *   authorityReachable?: boolean, sessionVerified?: boolean,
 *   unresolvedMine?: boolean, canTrade?: boolean,
 *   cashModel?: 'shared_drawer'|'personal_bank'|null,
 *   attendanceRequired?: boolean, attendanceState?: string, shiftState?: string,
 *   drawerState?: string, unresolvedPayment?: boolean, basketUnsettled?: boolean,
 *   openTabCount?: number, returnedPending?: boolean,
 * } | null | undefined} input
 * @param {string} [surface]
 * @returns {Parameters<typeof deriveWorkAction>[0] | null}
 */
export function buildWorkSnapshot(input, surface = 'my-shift') {
  if (!isRecord(input)) return null
  const normalizedSurface = WORK_SURFACES.includes(surface) ? surface : 'my-shift'
  if (typeof input.authorityReachable !== 'boolean') return null
  if (typeof input.sessionVerified !== 'boolean') return null
  if (typeof input.canTrade !== 'boolean') return null
  if (!READ_STATES.includes(input.attendanceState)) return null
  if (!READ_STATES.includes(input.shiftState)) return null
  if (normalizedSurface !== 'team' && typeof input.unresolvedMine !== 'boolean') return null
  if (input.unresolvedMine !== undefined && typeof input.unresolvedMine !== 'boolean') return null
  const cashModel = input.cashModel === undefined ? null : input.cashModel
  if (cashModel !== null && cashModel !== 'shared_drawer' && cashModel !== 'personal_bank') return null
  const attendanceRequired = input.attendanceRequired === undefined ? false : input.attendanceRequired
  if (typeof attendanceRequired !== 'boolean') return null
  const drawerState = input.drawerState === undefined ? 'unknown' : input.drawerState
  if (!DRAWER_STATES.includes(drawerState)) return null
  const unresolvedPayment = input.unresolvedPayment === undefined ? false : input.unresolvedPayment
  const basketUnsettled = input.basketUnsettled === undefined ? false : input.basketUnsettled
  const returnedPending = input.returnedPending === undefined ? false : input.returnedPending
  if ([unresolvedPayment, basketUnsettled, returnedPending].some((value) => typeof value !== 'boolean')) return null
  const openTabCount = input.openTabCount === undefined ? 0 : input.openTabCount
  if (typeof openTabCount !== 'number' || !Number.isFinite(openTabCount) || openTabCount < 0) return null
  return {
    authorityReachable: input.authorityReachable,
    sessionVerified: input.sessionVerified,
    ...(typeof input.unresolvedMine === 'boolean' ? { unresolvedMine: input.unresolvedMine } : {}),
    canTrade: input.canTrade,
    cashModel,
    attendanceRequired,
    attendanceState: /** @type {ReadState} */ (input.attendanceState),
    shiftState: /** @type {ReadState} */ (input.shiftState),
    drawerState: /** @type {ReadState|'verified-rejected'} */ (drawerState),
    unresolvedPayment,
    basketUnsettled,
    openTabCount,
    returnedPending,
  }
}
