// @ts-check

const BLOCKER_GUIDANCE = Object.freeze({
  authority_not_commissioned: { label: 'Local Bar setup is not commissioned.', route: '/hpos/setup' },
  no_active_staff: { label: 'Add or activate at least one local staff account.', route: '/staff' },
  empty_catalogue: { label: 'Add at least one active product to the local catalogue.', route: '/hpos/menu' },
  accounting_chart_incomplete: { label: 'The local service reports an incomplete accounting chart. Review the chart with an authorised finance operator.', route: '/restaurant/chart-of-accounts' },
  authority_read_only: { label: 'The local database is read-only. Stop trading and ask the owner to review service health.', route: '/hpos/system-health' },
  durable_storage_settings_required: { label: 'Required database durability settings are unavailable. Local writes remain blocked; ask the owner to review service health.', route: '/hpos/system-health' },
  authority_fenced: { label: 'This local authority is fenced. Do not trade until the owner resolves the authority state.', route: '/hpos/system-health' },
  local_database_unavailable: { label: 'The local database is unavailable. Local trading cannot be verified.', route: '/hpos/system-health' },
})

// Count only catalogue rows that can be confirmed from the scoped menu
// read used by Sell. Recipe availability needs separate ingredient evidence.
const stockUnits = (value) => {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value
  if (typeof text !== 'string' || !/^-?\d{1,12}(?:\.\d{1,6})?$/.test(text)) return null
  const negative = text.startsWith('-')
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.')
  const units = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  return negative ? -units : units
}
const PRODUCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** @param {unknown} rows @returns {number|null} */
export function countVerifiedSellableProducts(rows) {
  if (!Array.isArray(rows)) return null
  let count = 0, unverified = false
  for (const row of rows) {
    if (!row || !PRODUCT_ID.test(String(row.product_id || ''))
      || typeof row.product_active !== 'boolean' || typeof row.available !== 'boolean') return null
    if (!row.product_active || !row.available) continue
    const price = stockUnits(row.price)
    if (price === null) { unverified = true; continue }
    if (price <= 0n) continue
    if (row.has_recipe === true) { unverified = true; continue }
    if (row.has_recipe !== false || typeof row.track_stock !== 'boolean') { unverified = true; continue }
    if (row.inventory_item_id != null) {
      if (typeof row.inventory_item_id !== 'string' || !PRODUCT_ID.test(row.inventory_item_id)) { unverified = true; continue }
      const onHand = stockUnits(row.stock_quantity), perSale = stockUnits(row.depletion_qty)
      if (onHand === null || perSale === null || perSale <= 0n) { unverified = true; continue }
      if (onHand < perSale) continue
    } else if (row.track_stock) {
      unverified = true
      continue
    }
    count++
  }
  return count === 0 && unverified ? null : count
}

/** @typedef {{ready:boolean, blockers:string[], authority_epoch:number, authority_id:string, business_id:string, outlet_id:string, schema_version:string, commit_sequence:number, cloud_export:'integration_disabled', fenced?:boolean, checked_at?:string}} BarLocalReadiness */

/**
 * NEXT-04 Ready-to-trade rows: one row per trading gate with state,
 * reason, evidence time, capability, required-for-operation flag and the
 * next local action. Unknown/failed reads stay visibly unverified —
 * never rendered as passing. Pure: same inputs, same rows.
 * @param {{readiness: BarLocalReadiness|null, loadError?: string|null, canTrade?: boolean, sellableProductCount?: number|null, checkedAt?: string|null}} input
 * @returns {Array<{key:string,label:string,state:'pass'|'blocked'|'unknown',reason:string,evidenceAt:string|null,capability:string|null,requiredForOperation:boolean,nextAction:{label:string,route:string}|null}>}
 */
export function buildReadyToTradeRows({ readiness, loadError = null, canTrade = null, sellableProductCount = null, checkedAt = null } = {}) {
  const evidenceAt = checkedAt || (typeof readiness?.checked_at === 'string' ? readiness.checked_at : null)
  const blocked = new Set(Array.isArray(readiness?.blockers) ? readiness.blockers : [])
  const row = (/** @type {{key:string,label:string,capability?:string|null,route:string,actionLabel:string}} */ spec) => {
    if (!readiness) {
      return { key: spec.key, label: spec.label, state: /** @type {'unknown'} */ ('unknown'),
        reason: loadError ? 'Local readiness could not be verified. Refresh before trading.' : 'Waiting for the local readiness check.',
        evidenceAt: null, capability: spec.capability || null, requiredForOperation: true,
        nextAction: loadError ? { label: 'Review service health', route: '/hpos/system-health' } : null }
    }
    if (blocked.has(spec.key)) {
      const guidance = BLOCKER_GUIDANCE[spec.key]
      return { key: spec.key, label: spec.label, state: /** @type {'blocked'} */ ('blocked'), reason: guidance?.label || `The local service reported: ${spec.key.replaceAll('_', ' ')}.`, evidenceAt, capability: spec.capability || null, requiredForOperation: true, nextAction: { label: spec.actionLabel, route: guidance?.route || spec.route } }
    }
    return { key: spec.key, label: spec.label, state: /** @type {'pass'} */ ('pass'), reason: 'Confirmed by the local Bar service.', evidenceAt, capability: spec.capability || null, requiredForOperation: true, nextAction: null }
  }
  const serviceRow = row({ key: 'local_database_unavailable', label: 'Local database reachable', route: '/hpos/system-health', actionLabel: 'Review service health' })
  if (readiness?.fenced === true && !blocked.has('authority_fenced')) blocked.add('authority_fenced')
  const rows = [
    serviceRow,
    row({ key: 'authority_not_commissioned', label: 'Bar commissioned', route: '/hpos/setup', actionLabel: 'Open Bar setup' }),
    row({ key: 'authority_read_only', label: 'Database writable', capability: 'settings.manage', route: '/hpos/system-health', actionLabel: 'Review service health' }),
    row({ key: 'durable_storage_settings_required', label: 'Durable storage settings', route: '/hpos/system-health', actionLabel: 'Review service health' }),
    row({ key: 'authority_fenced', label: 'Authority not fenced', route: '/hpos/system-health', actionLabel: 'Review authority state' })
  ]
  // Optional accounting is a trading blocker only when the service explicitly
  // reports it. Paid Basic can trade without an accounting chart.
  if (blocked.has('accounting_chart_incomplete')) rows.push(
    row({ key: 'accounting_chart_incomplete', label: 'Accounting chart complete', capability: 'accounting.manage', route: '/restaurant/chart-of-accounts', actionLabel: 'Open chart of accounts' })
  )
  if (blocked.has('no_active_staff')) rows.push(
    row({ key: 'no_active_staff', label: 'Active local staff', route: '/staff', actionLabel: 'Review staff accounts' })
  )
  const known = new Set(['local_database_unavailable', 'authority_not_commissioned', 'authority_read_only',
    'durable_storage_settings_required', 'authority_fenced', 'accounting_chart_incomplete', 'no_active_staff', 'empty_catalogue'])
  for (const code of blocked) {
    if (!known.has(code)) rows.push(row({ key: code, label: 'Additional service blocker', route: '/hpos/system-health', actionLabel: 'Review service health' }))
  }
  if (canTrade === null) {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'unknown', reason: 'Operator permission has not been verified on this screen yet.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: null })
  } else if (canTrade === false) {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'blocked', reason: 'This operator cannot trade from the Till. Ask a manager for Till access.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: { label: 'Open My Shift', route: '/hpos/my-shift' } })
  } else {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'pass', reason: 'This operator may trade.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: null })
  }
  if (blocked.has('empty_catalogue')) {
    rows.push(row({ key: 'empty_catalogue', label: 'At least one sellable product', capability: 'pos.menu_manage', route: '/hpos/menu', actionLabel: 'Add your first product' }))
  } else if (typeof sellableProductCount !== 'number' || !Number.isSafeInteger(sellableProductCount) || sellableProductCount < 0) {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'unknown', reason: 'The catalogue and stock evidence could not confirm a sellable product. Review product availability and stock, then refresh.', evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: { label: 'Review products', route: '/hpos/menu' } })
  } else if (sellableProductCount < 1) {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'blocked', reason: 'No active, priced product is available in this outlet with sufficient confirmed stock. Review products and stock.', evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: { label: 'Review products', route: '/hpos/menu' } })
  } else {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'pass', reason: `${sellableProductCount} sellable product${sellableProductCount === 1 ? '' : 's'} available.`, evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: null })
  }
  return rows
}

/**
 * Validate the renderer bridge response and derive only actionable labels.
 * The service remains authoritative; unknown blockers are surfaced verbatim
 * as a human-readable key and never treated as a successful readiness result.
 * @param {unknown} value
 * @returns {{readiness:BarLocalReadiness, blockers:{code:string,label:string,route:string}[]}}
 */
export function parseBarLocalSetupReadiness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The local Bar service returned an invalid readiness response.')
  const row = /** @type {Record<string, unknown>} */ (value)
  const blockers = row.blockers
  if (typeof row.ready !== 'boolean' || !Array.isArray(blockers) || blockers.some((blocker) => typeof blocker !== 'string' || blocker.length === 0)) {
    throw new Error('The local Bar service returned incomplete readiness evidence.')
  }
  if (row.checked_at !== undefined && row.checked_at !== null && (typeof row.checked_at !== 'string' || !Number.isFinite(Date.parse(row.checked_at)))) {
    throw new Error('The local Bar service returned incomplete readiness evidence.')
  }
  if (row.ready !== (blockers.length === 0) || row.cloud_export !== 'integration_disabled'
      || !Number.isSafeInteger(row.authority_epoch) || !Number.isSafeInteger(row.commit_sequence)
      || typeof row.authority_id !== 'string' || typeof row.business_id !== 'string' || typeof row.outlet_id !== 'string'
      || typeof row.schema_version !== 'string') {
    throw new Error('The local Bar service returned inconsistent or incomplete readiness evidence.')
  }
  const readiness = /** @type {BarLocalReadiness} */ ({ ...row, blockers })
  return {
    readiness,
    blockers: blockers.map((code) => ({
      code,
      label: BLOCKER_GUIDANCE[code]?.label || `The local service reported: ${code.replaceAll('_', ' ')}.`,
      route: BLOCKER_GUIDANCE[code]?.route || '/hpos/system-health',
    })),
  }
}
