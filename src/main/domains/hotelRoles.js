// @ts-check
import { state } from '../state.js'
import { dedupePromise } from './cacheStore.js'

/** @typedef {'get_hotel_role_templates' | 'get_role_capabilities'} HotelRolesRpcName */
/** @typedef {{ get_hotel_role_templates: {}; get_role_capabilities: { p_role_key: string } }} HotelRolesRpcArgs */

/**
 * @template {HotelRolesRpcName} Name
 * @param {Name} fn
 * @param {HotelRolesRpcArgs[Name]} args
 * @returns {Promise<unknown[]>}
 */
async function callRolesRpc(fn, args) {
  // Both private callers synchronously guard state.supabase before invoking
  // this helper; this assertion adds no runtime check or fallback behavior.
  const client = /** @type {import('@supabase/supabase-js').SupabaseClient} */ (state.supabase)
  const { data, error } = await client.rpc(fn, args)
  if (error) throw error
  if (data?.success === false) throw new Error(data.error || 'Hotel roles operation failed')
  // The only callers already expose only arrays and otherwise return []; this
  // keeps that exact outward RPC view while retaining unknown row contents.
  return Array.isArray(data) ? data : []
}

/** @returns {Promise<unknown[]>} */
async function _getHotelRoleTemplates() {
  if (!state.supabase) return []
  try {
    const data = await callRolesRpc('get_hotel_role_templates', {})
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

/** @returns {Promise<unknown[]>} */
export function getHotelRoleTemplates() {
  // This keyed promise is produced only by the array-returning private loader.
  return /** @type {ReturnType<typeof _getHotelRoleTemplates>} */ (dedupePromise('hotelRoles:templates', () => _getHotelRoleTemplates()))
}

/** @param {string} roleKey @returns {Promise<unknown[]>} */
async function _getRoleCapabilities(roleKey) {
  if (!state.supabase) return []
  try {
    const data = await callRolesRpc('get_role_capabilities', { p_role_key: roleKey })
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

/** @param {string} roleKey @returns {Promise<unknown[]>} */
export function getRoleCapabilities(roleKey) {
  // Preserve dedupePromise's returned promise identity and the loader's row type.
  return /** @type {ReturnType<typeof _getRoleCapabilities>} */ (dedupePromise(`hotelRoles:capabilities:${roleKey}`, () => _getRoleCapabilities(roleKey)))
}
