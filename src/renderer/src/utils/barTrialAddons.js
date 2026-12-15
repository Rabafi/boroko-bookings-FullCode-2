// Per-Bar display preference for add-ons during the 30-day trial.
// This is NOT an entitlement: the local service's trial gate decides access,
// and a signed grant decides it after the trial. These toggles only let the
// owner choose which included add-on screens are shown during the trial.
import { createContext } from 'react'
import { BAR_POS_ADDON_CATALOG } from '../../../shared/commercialEntitlements'

const KEY_PREFIX = 'bar-local:trial-addons:'
export const TRIAL_ADDON_KEYS = BAR_POS_ADDON_CATALOG.map((addon) => addon.addonKey)

/** One shared source for the shell and the Settings toggles. */
export const TrialAddonContext = createContext({ trialActive: false, businessId: '', license: null })

function readMap(businessId) {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(KEY_PREFIX + String(businessId || '')) || 'null')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/** @param {string} businessId @param {string} addonKey @returns {boolean} */
export function isTrialAddonEnabled(businessId, addonKey) {
  if (!TRIAL_ADDON_KEYS.includes(addonKey)) return false
  const value = readMap(businessId)[addonKey]
  // Included by default; the owner can turn an add-on off.
  return value === undefined ? true : value === true
}

/** @param {string} businessId @param {string} addonKey @param {boolean} enabled */
export function setTrialAddonEnabled(businessId, addonKey, enabled) {
  if (!TRIAL_ADDON_KEYS.includes(addonKey)) return
  const map = { ...readMap(businessId), [addonKey]: enabled === true }
  try { globalThis.localStorage?.setItem(KEY_PREFIX + String(businessId || ''), JSON.stringify(map)) } catch {
    // A storage failure only loses the display preference; access is unchanged.
  }
  // Let the shell recompute route visibility immediately (no reload needed).
  try { globalThis.dispatchEvent(new CustomEvent('bar-trial-addon-preference-changed', { detail: { businessId: String(businessId || '') } })) } catch { /* display refresh is best-effort */ }
}
