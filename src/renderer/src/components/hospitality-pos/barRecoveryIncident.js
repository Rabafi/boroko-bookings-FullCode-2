// @ts-check
// RS10/RS11 pure incident guidance for BarRecoveryPanel.
//
// This module turns ALREADY-VERIFIED panel state into plain guidance:
// what happened, what is preserved, and the next safe step. It invents
// no restore mechanics, reads no storage and claims no inventory the
// panel cannot prove (this screen sees this PC/till only — it never
// lists other tills). Replacement activation stays gated to the
// existing Welcome restore wizard (BarReplacementRestoreWizard +
// recoveryReplacement.ts primitives); this screen cannot make a
// replacement writable, and forced promotion stays unavailable.

/**
 * @typedef {Object} IncidentGuidanceInput
 * @property {'loading'|'verified'|'unavailable'} [statusState]
 * @property {boolean} [pending] a saved recovery operation is unresolved
 * @property {boolean} [pollExhausted] automatic status checking paused
 * @property {string} [jobState] last job state shown by the panel
 * @property {'verified'|'pending'|'mismatch'|'failed'|null} [keyCheck]
 * @property {boolean} [hasVerifiedCheck] an earlier verified key check stands
 * @property {boolean} [offlineFrozen] an offline package froze this till
 */

/**
 * @param {IncidentGuidanceInput} input
 * @returns {Array<{id: string, title: string, happened: string, preserved: string, next: string}>}
 */
export function buildIncidentGuidance(input) {
  const entries = []

  if (input.statusState === 'unavailable') {
    entries.push({
      id: 'status-unavailable',
      title: 'Recovery status could not be verified',
      happened: 'The local service did not return a complete recovery status just now. Nothing is assumed protected or unprotected from this read.',
      preserved: 'Backups, recovery bases, till journals and any saved recovery request on this PC are unchanged by a failed status read.',
      next: 'Refresh status above. If it keeps failing, send the support code from Status details. Do not start a new backup or test while a saved request below is unresolved.'
    })
  }

  if (input.pending) {
    entries.push({
      id: 'pending-job',
      title: 'A recovery operation is saved and unresolved',
      happened: input.pollExhausted
        ? 'A backup, copy or test was started and automatic status checking has paused after repeated attempts'
        : 'A backup, copy or test was started and its result has not been confirmed on this screen yet (this also covers restarting the app mid-operation)',
      preserved: 'The exact saved request on this PC is kept unchanged, with its original request ID. The service job record is the evidence — completed steps recorded there stay completed.',
      next: 'Let this screen check its status, or choose Check status now. Do not start the same backup, copy or test again: it reuses the same saved request instead of creating a second one.'
    })
  }

  if (input.jobState === 'failed' || input.jobState === 'interrupted') {
    entries.push({
      id: 'job-ended',
      title: `The saved operation ended: ${input.jobState}`,
      happened: 'The service recorded a final result for the saved request shown above.',
      preserved: 'The saved result and error stay visible, and anything the operation already completed (for example a base saved on this PC before a copy failed) stays saved.',
      next: 'Read the result above, fix the named cause, then start again only when no saved request is unresolved. Never edit or delete the saved job evidence to force a retry.'
    })
  }

  if (input.keyCheck === 'pending') {
    entries.push({
      id: 'key-check-pending',
      title: 'Recovery keys saved — check pending',
      happened: 'The encrypted recovery-key file was saved, but saving a file does not prove it can unlock this Bar’s backups and WAL archive.',
      preserved: 'The saved file and all earlier keys remain valid. Nothing was changed by leaving the check pending.',
      next: 'Reopen the exact file you saved, enter its passphrase and choose Check. The local service proves it against this Bar before anything reads as verified.'
    })
  }

  if (input.keyCheck === 'mismatch') {
    entries.push({
      id: 'key-check-mismatch',
      title: 'That recovery key does not belong to this Bar',
      happened: 'The trusted check refused the reopened file: it is for a different Bar, or it is from an older backup/WAL key generation than this Bar now uses.',
      preserved: input.hasVerifiedCheck
        ? 'Nothing was changed by the refused check, and your earlier verified check stays as it was.'
        : 'Nothing was changed by the refused check. Earlier backups still keep the keys they were made with.',
      next: 'Choose your own saved bar-recovery-keys.json for this Bar, or save a fresh key file here and check that. If a key was rotated, the pre-rotation file no longer proves the current generation.'
    })
  }

  if (input.keyCheck === 'failed') {
    entries.push({
      id: 'key-check-failed',
      title: 'The recovery-key check could not be completed',
      happened: 'The reopened file could not be checked (wrong passphrase, damaged file, or the local service could not read this Bar’s configured keys).',
      preserved: input.hasVerifiedCheck
        ? 'Nothing was changed, and your earlier verified check stays as it was.'
        : 'Nothing was changed. The saved key file itself is untouched.',
      next: 'Re-enter the passphrase used when the file was saved, or choose the original file, then check again. A failed check never reads as verified.'
    })
  }

  if (input.offlineFrozen) {
    entries.push({
      id: 'offline-frozen-till',
      title: 'This till saved an offline recovery package',
      happened: 'Saving that package freezes this till’s local operation creation until it rejoins a verified replacement.',
      preserved: 'This till’s original journal and protected profile are unchanged. The package holds this till’s operation snapshots up to its recorded sequence — it does not include other tills.',
      next: 'Keep this till and its profile unchanged, keep the one-time recovery key recorded separately from the package, and do not trade on this till until the replacement confirms reconciliation.'
    })
  }

  // RS10 per-till preservation: always shown, because no other surface
  // inventories tills from this PC. Truthful scope limits only.
  entries.push({
    id: 'preserve-every-till',
    title: 'Preserve every till before anything is replaced',
    happened: 'This screen only sees this PC. Each till keeps its own journal, queue and saved operations on that till.',
    preserved: 'A backup or copy from this PC does not include another till’s unpublished work, and a missing till is never treated as empty.',
    next: 'On each till, save its signed till journal — and, for the replacement path, its encrypted recovery operations — from that till. Never reset a till queue, delete its journal, or re-pair it to move its work.'
  })

  // RS11 gate: standby, planned handover and true replacement are
  // separate paths. The replacement state machine already lives in the
  // Welcome wizard; this panel only gates and points to it.
  entries.push({
    id: 'replacement-gate',
    title: 'Replacing this Bar’s main PC happens from Welcome',
    happened: 'Standby, a planned move and a true replacement are different paths. None of them is activated from this screen, and forced promotion here stays unavailable.',
    preserved: 'Existing backups, the recovery chain and till evidence stay as they are until a verified fence proof exists. Keeping an old server powered on while a copy also trades could accept the same sales twice.',
    next: 'Use Welcome → Restore an existing Bar on the new PC. Activation there requires the old host fenced with signed proof bound to this Bar and the next authority epoch, the required WAL archive range, per-till journals reconciled by their original operation IDs, and no unresolved critical conflicts. Until then, keep every server stopped for trading if the main PC is lost.'
  })

  return entries
}
