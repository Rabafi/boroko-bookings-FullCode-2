const scopeFields = ['business_id', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
const reasons = new Set(['current-value', 'repeated-variance', 'frequent-usage', 'rotation'])
const statuses = new Set(['open', 'pending', 'conflict', 'no_variance', 'applied', 'unavailable'])
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const decimal = value => typeof value === 'string' && /^\d{1,18}(?:\.\d{1,10})?$/.test(value)
const nonnegative = value => Number.isSafeInteger(value) && value >= 0
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))

// Older saved jobs have no evidence snapshot. Never reconstruct one from
// today's stock or expose a selection's evidence to the blind counter.
export function verifiedCountSelectionEvidence(value, date, revision) {
  if (!value || value.version !== 1 || value.business_date !== date || value.source_revision !== revision
    || typeof value.time_zone !== 'string' || !value.time_zone || !timestamp(value.captured_at)
    || !/^[A-Z]{3}$/.test(value.currency || '') || !decimal(value.balance_quantity)
    || !Number.isSafeInteger(value.balance_version) || value.balance_version < 1
    || !nonnegative(value.variance_days) || !nonnegative(value.usage_operations)
    || (value.last_count_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(value.last_count_date || ''))
    || !Array.isArray(value.variance_sources) || value.variance_sources.length > 10
    || !value.variance_sources.every(x => uuid(x?.count_id) && timestamp(x.created_at))
    || !Array.isArray(value.usage_sources) || value.usage_sources.length > 10
    || !value.usage_sources.every(x => uuid(x?.movement_id) && uuid(x.operation_id) && timestamp(x.created_at))) return null
  if (value.unit_cost === null) {
    if (value.recorded_value !== null || value.cost_movement_id !== null || value.cost_operation_id !== null) return null
  } else if (!decimal(value.unit_cost) || !decimal(value.recorded_value)
    || !uuid(value.cost_movement_id) || !uuid(value.cost_operation_id)) return null
  return value
}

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
      || (item.reason !== null && !reasons.has(item.reason)) || !statuses.has(item.status)
      || (item.count_id != null && !uuid(item.count_id))
      || (item.reason !== null && !item.count_id)) throw new Error('The daily count plan contains invalid items.')
    ids.add(item.product_id)
  }
  return { date: data.date, stable: true, items: data.items.map(item => ({ id: item.product_id,
    name: item.name, unit: item.unit, reason: item.reason, status: item.status,
    ...(item.count_id ? { countId: item.count_id,
      evidence: verifiedCountSelectionEvidence(item.selection_evidence, data.date, data.source_revision) } : {}) })),
    configuredLimit: data.configured_limit, settingVersion: data.setting_version, itemLimit: data.item_limit }
}
