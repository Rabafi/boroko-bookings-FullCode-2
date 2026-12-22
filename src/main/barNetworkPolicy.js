// @ts-check
/**
 * Main-process mirror of the local Bar network policy (R17/R18, §2/RS12
 * purpose completion). The service is authoritative
 * (BAR_LOCAL_NETWORK_POLICY env, installer writes an explicit value); this
 * reader mirrors its parsing for Main-side egress gates. An unrecognised
 * value fails closed to 'offline' here — the service itself refuses to
 * start on an invalid value, so a mismatch can only mean
 * misconfiguration, where sending nothing is the safe side.
 *
 * Closed purposes (§2 item 3a): every Main egress names its purpose.
 *   - 'licence' and 'sync' — direct Main-process exchange is refused for
 *                 local Bar or an unknown workspace. Public exchange belongs
 *                 to the Cloud Sync worker.
 *   - 'nonsync' — everything else (SMTP above all). REFUSED whenever a
 *                 local Bar authority is active, even under 'full': a
 *                 local Bar may use the internet for its sync purposes
 *                 only. Outside local Bar mode the historic rule stands
 *                 (allowed only under 'full'). When local-Bar activity is
 *                 UNKNOWN the gate fails closed — Main must never widen
 *                 egress on an unproven workspace state.
 * Local-Bar activity comes from the live Bar-local runtime via
 * registerLocalBarModeDetector (electronRuntime registers a closure over
 * its authority mode); tests/callers may pass it explicitly instead.
 * @returns {'offline'|'licence_only'|'reporting_only'|'full'}
 */
export function barNetworkPolicy() {
  // Absent env fails closed to 'offline' (R17): the installer always writes
  // an explicit BAR_LOCAL_NETWORK_POLICY on fresh install and on upgrade
  // (preserving the existing value), so absence means a legacy/hand-run
  // Main where sending nothing is the safe side. The service remains the
  // authority and exposes its effective policy in the capabilities
  // handshake; Main mirrors the env for its own SMTP/sign-in gates.
  const raw = String(process.env.BAR_LOCAL_NETWORK_POLICY || 'offline').trim()
  return raw === 'offline' || raw === 'licence_only' || raw === 'reporting_only' || raw === 'full' ? raw : 'offline'
}

/** @type {(() => boolean) | null} */
let localBarModeDetector = null

/**
 * Register the live local-Bar activity detector (BarLocalElectronRuntime).
 * Returns an unregister function. A detector that throws or returns a
 * non-boolean is treated as UNKNOWN by the gate (fail closed).
 * @param {(() => boolean) | null} detector
 * @returns {() => void}
 */
export function registerLocalBarModeDetector(detector) {
  localBarModeDetector = typeof detector === 'function' ? detector : null
  return () => { if (localBarModeDetector === detector) localBarModeDetector = null }
}

/**
 * @returns {boolean | null} true = local Bar authority active,
 *   false = proven not local Bar, null = unknown (fail closed).
 */
export function localBarModeActive() {
  if (!localBarModeDetector) return null
  try {
    const value = localBarModeDetector()
    return value === true ? true : value === false ? false : null
  } catch { return null }
}

/** Direct release discovery contacts public GitHub and may write hosted drafts. */
export function assertDirectReleaseDiscoveryAllowed() {
  if (localBarModeActive() !== false) {
    throw networkPolicyError('Direct release discovery is unavailable for local or unverified Bar workspaces. Review retained release evidence locally.')
  }
}

/** @param {string} integration */
export function assertDirectHostedIntegrationAllowed(integration) {
  if (localBarModeActive() !== false) {
    throw networkPolicyError(`${integration} is unavailable for local or unverified Bar workspaces. Use the local workflow or an approved Cloud Sync purpose.`)
  }
}

/** Hosted Supabase transport used by cloud workspaces. Local Bar never uses it.
 * @param {RequestInfo | URL} input @param {RequestInit} [init] */
export async function fetchHostedWorkspace(input, init) {
  if (localBarModeActive() !== false) {
    throw networkPolicyError('Hosted workspace requests are disabled while local Bar is active. Use Cloud Sync for approved public exchange.')
  }
  return globalThis.fetch(input, init)
}

function networkPolicyError(message) {
  const error = new Error(message)
  error.code = 'NETWORK_POLICY'
  return error
}

/**
 * Throws a NETWORK_POLICY-coded error unless the named purpose may egress
 * under the current policy/workspace state. Pure gate: no network attempt
 * of any kind happens before this returns (callers assert first).
 * @param {'sync' | 'licence' | 'nonsync'} [purpose]
 * @param {{ localBarActive?: boolean | null }} [options]
 */
export function assertExternalNetworkAllowed(purpose = 'nonsync', options = {}) {
  const policy = barNetworkPolicy()
  const localBar = options.localBarActive !== undefined ? options.localBarActive : localBarModeActive()
  if ((purpose === 'licence' || purpose === 'sync') && localBar !== false) {
    throw networkPolicyError('Direct Main-process public exchange is unavailable for local Bar. Use the approved Cloud Sync worker or local recovery paths.')
  }
  if (purpose === 'licence') {
    if (policy === 'full' || policy === 'licence_only') return
    throw networkPolicyError(
      'Licence delivery over the internet is disabled by this Bar network policy. '
      + 'Import the signed grant file instead, or have support widen the policy for an authorised decision.'
    )
  }
  if (purpose === 'sync') {
    if (policy === 'full') return
    throw networkPolicyError(
      'Cloud Sync over the internet is disabled by this Bar network policy. '
      + 'Queued work is kept locally for an authorised policy decision.'
    )
  }
  if (purpose !== 'nonsync') {
    throw networkPolicyError('Unknown network purpose refused by the Bar network policy. No traffic was sent.')
  }
  if (localBar === true) {
    throw networkPolicyError(
      'Email and other non-sync internet sending are not available on a local Bar, even when network access is on for Cloud Sync. '
      + 'The sale stays recorded on this Bar; hand over a printed receipt or use the signed/offline paths.'
    )
  }
  if (localBar === null || localBar !== false) {
    throw networkPolicyError(
      'Non-sync internet sending cannot be proven safe for this workspace, so nothing was sent. '
      + 'Queued work is kept locally for an authorised decision.'
    )
  }
  if (policy === 'full') return
  throw networkPolicyError(
    'External network sending is disabled by this Bar network policy. '
    + 'Only Cloud Sync may use the internet on this Bar; queued work is kept for an authorised decision.'
  )
}
