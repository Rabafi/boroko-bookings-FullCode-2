export const OWNER_ADDON_KEYS = Object.freeze(['bar_stock_purchasing_pro', 'bar_accounting_workforce'])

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
