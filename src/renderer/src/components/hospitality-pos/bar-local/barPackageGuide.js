// Presentation only. A verified ownership projection is required before
// offering an optional bundle. Device preferences never imply ownership.
export function getBarPackageGuideKeys(entitlement, { isOwner = false, canManage = false } = {}) {
  if (!isOwner || !canManage || entitlement?.local_entitlement_status !== 'verified'
    || entitlement?.status !== 'licensed' || entitlement?.expired === true
    || !Array.isArray(entitlement?.owned_addons)) return []
  const owned = new Set(entitlement.owned_addons.map(value => typeof value === 'string'
    ? value : value?.addon_key || value?.addonKey || value?.key).filter(Boolean))
  return ['bar_stock_purchasing_pro', 'bar_accounting_workforce'].filter(key => !owned.has(key))
}
