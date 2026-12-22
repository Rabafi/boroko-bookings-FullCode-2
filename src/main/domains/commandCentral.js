// @ts-check
import { state } from '../state.js'
import { requireAdmin, dedupePromise } from './infrastructure.js'
import { localBarModeActive } from '../barNetworkPolicy.js'

function assertHostedCommandCentralAvailable() {
  if (localBarModeActive() !== false) {
    throw Object.assign(new Error('Hosted Command Central exchange is unavailable for this local Bar workspace. Use local evidence or the approved Cloud Sync path.'), { code: 'NETWORK_POLICY' })
  }
}

/** @param {string} key @param {() => Promise<unknown>} factory */
function dedupeHostedCommandCentral(key, factory) {
  try { assertHostedCommandCentralAvailable() } catch (error) { return Promise.reject(error) }
  return dedupePromise(key, factory)
}

/** @param {string} fn @param {Record<string, unknown>} args @param {boolean} [useAdmin] @returns {Promise<unknown>} */
async function callCommandCentralRpc(fn, args, useAdmin = false) {
  // Local Bar administration must use verified local evidence or Cloud Sync.
  // A missing runtime detector cannot establish that hosted RPC is safe.
  assertHostedCommandCentralAvailable()
  // The desktop profile initializes state.supabase before command-central IPC;
  // a premature call still fails at `.rpc` exactly as it did before this view.
  const db = /** @type {NonNullable<typeof state.supabase>} */ (useAdmin ? requireAdmin() : state.supabase)
  const { data, error } = await db.rpc(fn, args)
  assertHostedCommandCentralAvailable()
  if (error) throw error
  // The Supabase SDK exposes RPC `data` as upstream `any`; preserve the
  // existing envelope property reads without asserting that remote JSON is validated.
  if (data?.success === false) throw new Error(data.error || 'Command central operation failed')
  return data
}

/** @param {unknown} lodgeId @returns {Promise<unknown>} */
async function _getEffectiveFeatureFlags(lodgeId) {
  const currentLodgeId = lodgeId || state.lodgeId
  if (!currentLodgeId) throw new Error('No lodge selected')
  return callCommandCentralRpc('get_effective_feature_flags', { p_lodge_id: currentLodgeId })
}

/** @param {unknown} lodgeId @returns {Promise<unknown>} */
export function getEffectiveFeatureFlags(lodgeId) {
  return dedupeHostedCommandCentral(`cmdCentral:features:${lodgeId || state.lodgeId}`, () => _getEffectiveFeatureFlags(lodgeId))
}

/** @param {unknown} licenseId @returns {Promise<unknown[]>} */
async function _getActivationHistory(licenseId) {
  if (!licenseId) throw new Error('License ID is required')
  const data = await callCommandCentralRpc('get_activation_history', { p_license_id: licenseId }, true)
  return Array.isArray(data) ? /** @type {unknown[]} */ (data) : []
}

/** @param {unknown} licenseId @returns {Promise<unknown[]>} */
export function getActivationHistory(licenseId) {
  // `_getActivationHistory` returns only the array accepted by its guard.
  return /** @type {Promise<unknown[]>} */ (dedupeHostedCommandCentral(`cmdCentral:history:${licenseId}`, () => _getActivationHistory(licenseId)))
}

/** @param {unknown} lodgeId @param {unknown} addonKey @param {unknown} [deactivatedBy] @param {unknown} [reason] @returns {Promise<unknown>} */
export async function deactivateEnterpriseAddon(lodgeId, addonKey, deactivatedBy = 'admin', reason = null) {
  const currentLodgeId = lodgeId || state.lodgeId
  if (!currentLodgeId) throw new Error('No lodge selected')
  return callCommandCentralRpc('deactivate_enterprise_addon', {
    p_lodge_id: currentLodgeId,
    p_addon_key: addonKey,
    p_deactivated_by: deactivatedBy,
    p_reason: reason
  }, true)
}

/** @param {unknown} [status] @returns {Promise<unknown[]>} */
async function _getPendingUpgradeRequests(status = 'pending') {
  const data = await callCommandCentralRpc('get_pending_upgrade_requests', { p_status: status }, true)
  return Array.isArray(data) ? /** @type {unknown[]} */ (data) : []
}

/** @param {unknown} status @returns {Promise<unknown[]>} */
export function getPendingUpgradeRequests(status) {
  // `_getPendingUpgradeRequests` returns only the array accepted by its guard.
  return /** @type {Promise<unknown[]>} */ (dedupeHostedCommandCentral(`cmdCentral:upgrades:${status || 'all'}`, () => _getPendingUpgradeRequests(status)))
}
