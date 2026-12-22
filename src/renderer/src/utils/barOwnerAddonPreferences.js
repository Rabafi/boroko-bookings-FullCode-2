import { BAR_POS_ADDON_CATALOG, deriveLocalAddonLists } from '../../../shared/commercialEntitlements.js'

export const OWNER_ADDON_KEYS = Object.freeze(['bar_stock_purchasing_pro', 'bar_accounting_workforce'])
// The local Bar release commissions these two add-ons. Keep the broader
// commercial catalogue available to other products and future releases.
export const LOCAL_BAR_ADDON_CATALOG = Object.freeze(
  BAR_POS_ADDON_CATALOG.filter(addon => OWNER_ADDON_KEYS.includes(addon.addonKey))
)

// The local service checks the signed bundle key. Individual feature names
// cannot establish that the owner can switch this bundle.
export function deriveLocalBarAddonLists({ trialActive, enabledKeys, preferenceEnabled }) {
  const bundles = new Set([...enabledKeys].filter(key => OWNER_ADDON_KEYS.includes(key)))
  return deriveLocalAddonLists(LOCAL_BAR_ADDON_CATALOG, { trialActive, enabledKeys: bundles, preferenceEnabled })
}

export function canChangeOwnerAddonPreferences({ role, businessId, actorId, capabilities, entitlementStatus }) {
  return role === 'owner' && Boolean(businessId && actorId) && capabilities?.['settings.manage'] === true
    && entitlementStatus === 'verified'
}

// Treat an incomplete, stale or cross-session read as unavailable.
export function readOwnerAddonPreferences(result, scope) {
  const actual = result?.scope
  const data = result?.data
  if (result?.complete !== true || !scope?.businessId || !scope?.actorId || !scope?.deviceId
    || actual?.business_id !== scope.businessId || actual?.actor_staff_id !== scope.actorId
    || actual?.device_id !== scope.deviceId || actual?.outlet_id !== scope.outletId
    || data?.business_id !== scope.businessId || !Array.isArray(data?.preferences)
    || data.preferences.length !== OWNER_ADDON_KEYS.length) return null
  const values = {}
  for (const row of data.preferences) {
    if (!OWNER_ADDON_KEYS.includes(row?.addon_key) || Object.hasOwn(values, row.addon_key)
      || typeof row.enabled !== 'boolean' || !Number.isSafeInteger(row.version) || row.version < 0) return null
    values[row.addon_key] = { enabled: row.enabled, version: row.version }
  }
  return values
}

export function ownerAddonEnabled(values, key) {
  return OWNER_ADDON_KEYS.includes(key) && values?.[key]?.enabled === true
}

// A saved Bar-wide choice supersedes an older per-till trial preference.
// Until the owner saves a choice, preserve the existing till preference.
export function ownerAddonDisplayEnabled(values, key, legacyEnabled) {
  if (!ownerAddonEnabled(values, key)) return false
  return values[key].version > 0 || legacyEnabled === true
}
