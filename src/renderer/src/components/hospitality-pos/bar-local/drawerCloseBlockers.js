// @ts-check
/**
 * Before-close evaluation for the shared-drawer close surface (R09).
 * Pure: every input is a verified read outcome — a present count only when
 * its read completed for this outlet scope, otherwise an explicit
 * 'failed'/'unknown' section. The order mirrors deriveWorkAction's
 * finishBlockers: unresolved saved work first, then open tabs, then the
 * missing handovers (open Till shifts). A returned (rejected) period is
 * not a blocker here — it routes to the recount form instead. The server
 * command (cmd_drawer_period_submit, 0255) re-checks the same blockers
 * inside the locked commit; this only chooses which repair to offer first
 * and must never claim "all clear" from an unverified section.
 *
 * @typedef {'verified'|'failed'|'unknown'} SectionState
 */

/**
 * @param {{
 *   savedActionPending?: boolean,
 *   openTabState?: SectionState,
 *   openTabCount?: number,
 *   openShiftState?: SectionState,
 *   openShiftCount?: number,
 * }} snapshot
 * @returns {{
 *   blockers: Array<{kind: string, count: number|null, repair: string, repairHash: string|null}>,
 *   first: {kind: string, count: number|null, repair: string, repairHash: string|null}|null,
 *   unverifiedSections: string[],
 * }}
 */
export function deriveDrawerCloseBlockers(snapshot) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {}
  /** @type {Array<{kind: string, count: number|null, repair: string, repairHash: string|null}>} */ const blockers = []
  /** @type {string[]} */ const unverifiedSections = []

  if (snap.savedActionPending === true) {
    blockers.push({
      kind: 'unresolved-saved-action', count: null,
      repair: 'Recover the saved shared-drawer action below with its original operation ID before entering another count.',
      repairHash: null,
    })
  }

  const tabState = snap.openTabState || 'unknown'
  if (tabState !== 'verified') unverifiedSections.push('open-tabs')
  else if (Number(snap.openTabCount || 0) > 0) {
    blockers.push({
      kind: 'open-tabs', count: Number(snap.openTabCount),
      repair: 'Settle or transfer the open tabs in Open tabs, then return to this draft count.',
      repairHash: '/hpos/checks',
    })
  }

  const shiftState = snap.openShiftState || 'unknown'
  if (shiftState !== 'verified') unverifiedSections.push('open-shifts')
  else if (Number(snap.openShiftCount || 0) > 0) {
    blockers.push({
      kind: 'open-shifts', count: Number(snap.openShiftCount),
      repair: 'Hand over and clock out each operator in shared shift close / My Shift, then submit the final count.',
      repairHash: '/hpos/shift-close',
    })
  }

  return { blockers, first: blockers[0] || null, unverifiedSections }
}
