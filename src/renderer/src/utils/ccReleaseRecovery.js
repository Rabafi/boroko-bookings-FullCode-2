// @ts-check
// Pure guards for CC20 (release rollout) and CC21 (starter recovery).
// No React/IPC imports: safe to unit-test with synthetic fixtures only.
// Server policy mirrored here is `app_release_apply_action` /
// `app_update_product_release` (20261204100000_command_central_release_automation)
// and the starterRecovery domain transitions in src/main/domains/starterRecovery.js.
// The server remains authoritative; these guards only stop the UI from
// staging an invalid or stale intent.

// ── CC20: rollout percentage ────────────────────────────────────────────────

/**
 * Validate a rollout percentage typed by the operator.
 * Empty, non-integer, decimal and out-of-policy values are rejected.
 * Zero is never coerced to a default (the old `Number(x) || 10` bug).
 * Policy: staged approval is 1–100; adjusting an active rollout is 0–100.
 * @param {unknown} value
 * @param {{min?: number, max?: number, policyLabel?: string}} [options]
 * @returns {{ok: true, value: number} | {ok: false, code: string, message: string}}
 */
export function validateRolloutPercentage(value, options = {}) {
  const min = options.min ?? 1
  const max = options.max ?? 100
  const label = options.policyLabel || `whole-number percentage between ${min} and ${max}`
  const rangeMessage = `Enter a ${label}. Blank, decimal and out-of-range values are rejected — no default is substituted.`
  if (value === null || value === undefined) return { ok: false, code: 'empty', message: rangeMessage }
  let intValue
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return { ok: false, code: 'noninteger', message: rangeMessage }
    intValue = value
  } else if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return { ok: false, code: 'empty', message: rangeMessage }
    if (text.includes('.')) {
      return { ok: false, code: 'noninteger', message: rangeMessage }
    }
    if (!/^-?\d+$/.test(text)) return { ok: false, code: 'noninteger', message: rangeMessage }
    intValue = Number.parseInt(text, 10)
  } else {
    return { ok: false, code: 'noninteger', message: rangeMessage }
  }
  if (!Number.isInteger(intValue)) return { ok: false, code: 'noninteger', message: rangeMessage }
  if (intValue < min) {
    return {
      ok: false,
      code: 'below_min',
      message: min === 1
        ? 'Staged rollout must be between 1 and 100. Enter an explicit percentage — 0 is not treated as a default.'
        : rangeMessage
    }
  }
  if (intValue > max) return { ok: false, code: 'above_max', message: rangeMessage }
  return { ok: true, value: intValue }
}

/** Human cohort wording for a validated percentage. Never invents device counts. @param {number} pct */
export function describeRolloutCohort(pct) {
  if (pct >= 100) return 'All eligible installations (100%) are in this cohort.'
  if (pct <= 0) return 'No installations are in this cohort (0%); the release would offer to nobody while at 0%.'
  return `About ${pct} of every 100 eligible installations are in this cohort (deterministic per-installation assignment); the other ${100 - pct} stay on their current version.`
}

// ── CC20: full release identity ─────────────────────────────────────────────

/**
 * @typedef {{productId: string, channel: string, version: string, revision: string, artifactFingerprint: string}} ReleaseIdentity
 */

/** @param {Record<string, any> | null | undefined} rel @returns {ReleaseIdentity} */
export function releaseIdentity(rel) {
  return {
    productId: String(rel?.product_id || '').trim(),
    channel: String(rel?.channel || '').trim(),
    version: String(rel?.version || '').trim(),
    revision: rel?.revision === null || rel?.revision === undefined ? '' : String(rel.revision),
    artifactFingerprint: String(rel?.artifact_fingerprint || '').trim()
  }
}

/** @param {Record<string, any> | ReleaseIdentity | null | undefined} relOrIdentity */
export function releaseIdentityKey(relOrIdentity) {
  const id = relOrIdentity && 'productId' in relOrIdentity && !('product_id' in relOrIdentity)
    ? /** @type {ReleaseIdentity} */ (relOrIdentity)
    : releaseIdentity(/** @type {Record<string, any>} */ (relOrIdentity))
  return [id.productId, id.channel, id.version, id.revision, id.artifactFingerprint].join('|')
}

/** Full-identity match: product + channel + version + revision + artifact fingerprint. Version alone never matches. @param {any} a @param {any} b */
export function sameReleaseIdentity(a, b) {
  if (!a || !b) return false
  return releaseIdentityKey(a) === releaseIdentityKey(b)
}

/** Re-find the exact frozen row in a fresh list; null when it changed or vanished. @param {any[]} rows @param {any} frozen */
export function findReleaseByIdentity(rows, frozen) {
  if (!frozen) return null
  return (rows || []).find((row) => sameReleaseIdentity(row, frozen)) || null
}

/** @param {any} rel @returns {boolean} */
export function isApprovalBound(rel) {
  return !!rel?.artifact_fingerprint && rel?.approved_artifact_fingerprint === rel?.artifact_fingerprint
}

/** Verified artifact whose approval is not bound to the current fingerprint. @param {any} rel */
export function needsArtifactApproval(rel) {
  return rel?.verification_state === 'verified'
    && !!rel?.artifact_fingerprint
    && ['full', 'rolling_out', 'paused'].includes(rel?.status)
    && rel?.approved_artifact_fingerprint !== rel?.artifact_fingerprint
}

/**
 * Mirror the server transition gates so unsupported mutations can be hidden
 * with a precise explanation instead of a doomed click.
 * @param {any} rel @param {string} action
 * @returns {{supported: boolean, reason: string}}
 */
export function releaseActionAvailability(rel, action) {
  const no = (/** @type {string} */ reason) => ({ supported: false, reason })
  const yes = { supported: true, reason: '' }
  if (!rel) return no('No release is selected.')
  const status = String(rel.status || '')
  const verified = rel.verification_state === 'verified' && !!rel.artifact_fingerprint
  const stable = rel.channel === 'stable' && rel.github_prerelease !== true
  switch (action) {
    case 'approve_staged':
      if (status !== 'draft') return no(`Only a draft can start a staged rollout (this release is ${status || 'unknown'}).`)
      if (!verified) return no('Artifacts must be verified (Check for releases) before staged approval.')
      if (!stable) return no('Only stable, non-prerelease releases can be activated.')
      return yes
    case 'approve_full':
      if (!['draft', 'rolling_out'].includes(status)) return no(`A ${status || 'unknown'} release cannot be approved full.`)
      if (!verified) return no('Artifacts must be verified (Check for releases) before full approval.')
      if (!stable) return no('Only stable, non-prerelease releases can be activated.')
      return yes
    case 'approve_artifact':
      if (!verified) return no('Artifacts must be verified before artifact approval.')
      if (status === 'retired') return no('A retired release cannot be re-approved.')
      if (!stable) return no('Only stable, non-prerelease releases can be activated.')
      return yes
    case 'set_rollout':
      if (status !== 'rolling_out') return no('Percentage can only be adjusted while the release is rolling out.')
      if (!verified) return no('Artifacts must be verified before adjusting the percentage.')
      if (!isApprovalBound(rel)) return no('Approve the verified artifact first, then adjust the percentage.')
      return yes
    case 'pause':
      if (!['rolling_out', 'full'].includes(status)) return no('Only an active (rolling out or full) release can be paused.')
      return yes
    case 'resume':
      if (status !== 'paused') return no('Only a paused release can be resumed.')
      if (!verified) return no('Artifacts must be verified before resuming.')
      if (!isApprovalBound(rel)) return no('Approve the verified artifact first (approval preserves the paused state), then resume separately.')
      return yes
    case 'retire':
      if (status === 'retired') return no('This release is already retired.')
      return yes
    default:
      return no(`Unknown release action: ${action}`)
  }
}

/**
 * Stable fingerprint of one frozen release intent. A retained operation ID is
 * reused only while this fingerprint is unchanged.
 * @param {any} rel @param {string} action @param {number|null} [pct]
 */
export function releaseIntentFingerprint(rel, action, pct = null) {
  return `${releaseIdentityKey(rel)}|${action}|${pct === null || pct === undefined ? '' : pct}`
}

/**
 * Reuse the retained operation ID for the same frozen intent; mint a new one
 * only when the intent changed or no ID is retained yet. Passing a mint
 * function keeps this pure and testable.
 * @param {{fingerprint: string, operationId: string} | null} pending
 * @param {string} fingerprint
 * @param {() => string} mint
 * @returns {{operationId: string, reused: boolean}}
 */
export function reuseOrMintOperationId(pending, fingerprint, mint) {
  if (pending && pending.fingerprint === fingerprint && pending.operationId) {
    return { operationId: pending.operationId, reused: true }
  }
  return { operationId: mint(), reused: false }
}

// ── CC21: starter recovery ──────────────────────────────────────────────────

/** Product families whose Starter (.tbbackup) packages this workspace may stage. Local Bar (hospitality-pos) recovery is a separate local flow. */
export const STARTER_RECOVERY_SOURCE_FAMILIES = Object.freeze(['lodge-camp', 'hotel'])

/**
 * @param {any} company @param {string} family resolved product family for the company
 */
export function isApprovedStarterRecoverySource(company, family) {
  if (!company || !String(company.lodge_id || '').trim()) return false
  if (company.deleted === true) return false
  return STARTER_RECOVERY_SOURCE_FAMILIES.includes(String(family || '').trim().toLowerCase())
}

/**
 * @param {any[]} companies @param {(company: any) => string} familyOf
 */
export function approvedStarterRecoverySources(companies, familyOf) {
  return (companies || []).filter((c) => isApprovedStarterRecoverySource(c, familyOf(c)))
}

/**
 * True only for a proven disposable destination: server target mode is
 * disposable, live restore is unavailable, and any recovery lodge ID differs
 * from the live source lodge ID.
 * @param {any} operation
 */
export function isDisposableRecoveryDestination(operation) {
  if (!operation) return false
  if (operation.target_mode !== 'disposable') return false
  if (operation.live_restore_available === true) return false
  if (operation.target_environment && operation.target_environment !== 'disposable_recovery_directory') return false
  if (operation.recovery_lodge_id && String(operation.recovery_lodge_id) === String(operation.lodge_id || '')) return false
  return true
}

/**
 * Derive enabled recovery steps from the authority's allowed transitions
 * (starterRecovery.js): begin → choose → stage → seal → preview → approve →
 * execute → verify, with discard available except while executing/discarded.
 * `allowed` mirrors the domain; the workspace additionally requires its
 * unlocked/busy/input gates before acting.
 * @param {any} operation @param {{hasPreview?: boolean}} [ctx]
 * @returns {Array<{id: string, label: string, phase: 'done'|'current'|'upcoming'|'blocked'|'terminal', allowed: boolean, reason: string}>}
 */
export function deriveRecoverySteps(operation, ctx = {}) {
  const steps = [
    { id: 'begin', label: 'Begin' },
    { id: 'choose', label: 'Choose package' },
    { id: 'stage', label: 'Stage' },
    { id: 'seal', label: 'Seal & validate' },
    { id: 'preview', label: 'Preview' },
    { id: 'approve', label: 'Approve' },
    { id: 'execute', label: 'Execute into disposable lodge' },
    { id: 'verify', label: 'Verify' },
    { id: 'discard', label: 'Discard operation' }
  ]
  const build = (/** @type {(id: string) => {phase: any, allowed: boolean, reason: string}} */ decide) =>
    steps.map((s) => ({ ...s, ...decide(s.id) }))

  if (!operation) {
    return build((id) => id === 'begin'
      ? { phase: 'current', allowed: true, reason: 'Choose the exact source lodge, ticket and reason to begin.' }
      : { phase: 'blocked', allowed: false, reason: 'Begin a recovery operation first.' })
  }
  const status = String(operation.status || '')
  const verifyAllowed = !!(operation.recovery_lodge_id && operation.server_request_binding && operation.server_table_counts)
  const disposable = isDisposableRecoveryDestination(operation)
  const stageAllowed = ['draft', 'staging', 'failed'].includes(status)
  const sealAllowed = ['staging', 'sealed', 'failed'].includes(status)
  const previewAllowed = ['sealed', 'preview_ready', 'approved'].includes(status)
  const approveAllowed = ['sealed', 'preview_ready'].includes(status) && (status === 'preview_ready' || ctx.hasPreview === true)
  const executeAllowed = status === 'approved' && disposable
  const discardAllowed = !['executing', 'discarded'].includes(status)

  const phaseOf = (/** @type {string} */ id) => {
    if (status === 'discarded') return 'terminal'
    const order = ['begin', 'choose', 'stage', 'seal', 'preview', 'approve', 'execute', 'verify']
    const currentByStatus = {
      draft: 'choose', staging: 'seal', sealed: 'preview', preview_ready: 'approve',
      approved: 'execute', executing: 'execute', verified: 'verify', failed: 'stage'
    }
    const current = currentByStatus[/** @type {keyof typeof currentByStatus} */ (status)] || 'begin'
    if (id === 'discard') return 'upcoming'
    if (id === 'verify' && status === 'verified') return 'done'
    if (order.indexOf(id) < order.indexOf(current)) return 'done'
    if (id === current) return 'current'
    return 'upcoming'
  }

  return build((id) => {
    const phase = phaseOf(id)
    switch (id) {
      case 'begin': return { phase: 'done', allowed: false, reason: 'Operation already begun; reuse this operation ID and its binding.' }
      case 'choose': return { phase, allowed: stageAllowed, reason: stageAllowed ? 'Choose the .tbbackup package to stage.' : `Cannot choose a package in status ${status}.` }
      case 'stage': return { phase, allowed: stageAllowed, reason: stageAllowed ? 'Stage copies the package into the private operation workspace.' : `Cannot stage in status ${status}.` }
      case 'seal': return { phase, allowed: sealAllowed && status !== 'sealed', reason: sealAllowed ? 'Seal re-validates the staged copy and its hash.' : `Cannot seal in status ${status}.` }
      case 'preview': return { phase, allowed: previewAllowed, reason: previewAllowed ? 'Preview shows counts and consistency before approval.' : 'Seal the package before preview.' }
      case 'approve': return { phase, allowed: approveAllowed, reason: approveAllowed ? 'Approval binds this exact sealed package.' : 'Preview the sealed package before approval.' }
      case 'execute': return {
        phase,
        allowed: executeAllowed,
        reason: status === 'approved' && !disposable
          ? 'Destination is not a proven disposable target. Execution against a live source is blocked.'
          : executeAllowed ? 'Execute only into the disposable recovery lodge.' : `Cannot execute in status ${status}.`
      }
      case 'verify': return { phase, allowed: verifyAllowed, reason: verifyAllowed ? 'Verify re-checks the server-confirmed disposable lodge.' : 'Execute first; verification needs the server-bound target and counts.' }
      case 'discard': return {
        phase: status === 'discarded' ? 'terminal' : 'upcoming',
        allowed: discardAllowed,
        reason: status === 'discarded' ? 'Operation already discarded.'
          : status === 'executing' ? 'Cannot discard while executing.'
          : 'Discard removes only this operation\'s local staged copy/workspace after separate review; it never touches the live source lodge.'
      }
      default: return { phase, allowed: false, reason: '' }
    }
  })
}

/**
 * Display summary for one operation. Every field comes from the persisted
 * operation/preview only; missing evidence reads as "Not recorded".
 * @param {any} operation @param {any} preview @param {number} [nowMs]
 */
export function recoveryOperationSummary(operation, preview, nowMs = Date.now()) {
  const op = operation || {}
  const manifest = op.manifest_summary || preview?.manifest_summary || null
  const coherence = op.snapshot_coherence || preview?.snapshot_coherence || null
  let consistencyWarning = null
  if (coherence && coherence.snapshot_coherent !== true) {
    const warnings = Array.isArray(coherence.warnings) ? coherence.warnings.filter((w) => typeof w === 'string' && w.trim()) : []
    consistencyWarning = warnings.length
      ? `Source export was not captured in one transaction: ${warnings.join(', ')}`
      : 'Source export was not captured in one transaction. Review its warnings before approval.'
  }
  const expiresAt = op.expires_at || null
  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN
  const approvedBy = op.approved_by?.email || op.approved_by?.id || null
  const auditActor = Array.isArray(op.audit)
    ? [...op.audit].reverse().find((e) => e?.actor_email)?.actor_email || null
    : null
  return {
    operationId: op.operation_id || null,
    sourceLodgeId: op.lodge_id || manifest?.lodge_id || null,
    sourceManifestLodgeId: manifest?.lodge_id || null,
    destinationId: op.recovery_lodge_id || null,
    destinationLabel: op.recovery_lodge_id || 'Not created yet — disposable recovery lodge only',
    caseRef: op.ticket_ref || null,
    operator: approvedBy || auditActor,
    reason: op.reason || null,
    capturedAt: manifest?.generated_at || null,
    consistencyWarning,
    expiresAt,
    expired: Number.isFinite(expiresMs) && expiresMs <= nowMs,
    packageSha256: op.package_sha256 || preview?.source_package_fingerprint || null,
    status: op.status || null,
    disposable: isDisposableRecoveryDestination(op)
  }
}
