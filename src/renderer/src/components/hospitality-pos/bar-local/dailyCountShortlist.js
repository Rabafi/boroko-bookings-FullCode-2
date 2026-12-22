const scopeFields = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
const reasons = new Set(['current-value', 'repeated-variance', 'frequent-usage', 'rotation'])
const statuses = new Set(['open', 'pending', 'conflict', 'no_variance', 'applied', 'unavailable'])

/** Read the authority's frozen daily selection. No stock mutation is issued. */
export async function loadDailyCountShortlist(query, outletId, _storage, actorStaffId) {
  const result = await query('stock.daily_count_shortlist', { outlet_id: outletId })
  const data = result?.data
  if (result?.complete !== true || result?.pagination?.has_more !== false
    || !Array.isArray(result.unavailable) || result.unavailable.length
    || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
    || !scopeFields.every(key => typeof result.scope?.[key] === 'string' && result.scope[key])
    || result.scope.outlet_id !== outletId || result.scope.actor_staff_id !== actorStaffId
    || !data || !/^\d{4}-\d{2}-\d{2}$/.test(data.date || '')
    || !Number.isSafeInteger(data.configured_limit) || data.configured_limit < 1 || data.configured_limit > 10
    || !Number.isSafeInteger(data.setting_version) || data.setting_version < 1
    || !Array.isArray(data.items) || data.items.length > 10) {
    throw new Error('The daily count plan could not be verified for this reviewer and outlet.')
  }
  if (data.available !== true) throw new Error('The daily plan is unavailable. Check local coverage and retry.')
  if (!Number.isSafeInteger(data.item_limit) || data.item_limit < 1 || data.item_limit > 10
    || data.items.length > data.item_limit || !/^\d+$/.test(data.source_revision || '')) {
    throw new Error('The daily count plan has invalid source evidence.')
  }
  const ids = new Set()
  for (const item of data.items) {
    if (!item || typeof item.product_id !== 'string' || !item.product_id || ids.has(item.product_id)
      || typeof item.name !== 'string' || !item.name || typeof item.unit !== 'string' || !item.unit
      || (item.reason !== null && !reasons.has(item.reason)) || !statuses.has(item.status)) throw new Error('The daily count plan contains invalid items.')
    ids.add(item.product_id)
  }
  return { date: data.date, stable: true, items: data.items.map(item => ({ id: item.product_id,
    name: item.name, unit: item.unit, reason: item.reason, status: item.status })),
    configuredLimit: data.configured_limit, settingVersion: data.setting_version, itemLimit: data.item_limit }
}
