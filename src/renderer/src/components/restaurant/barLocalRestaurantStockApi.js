import { createLocalHposStockApi } from '../hospitality-pos/bar-local/nativeStockApi.js'
import { classifySuggestions } from './purchaseSuggestionClassifier.js'
import { buildPlanningBalances } from './stockPlanningReview.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DECIMAL_QUANTITY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const DECIMAL_STOCK = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const DECIMAL_MONEY = /^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/
const DECIMAL_NONNEGATIVE_MONEY = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/
const DECIMAL_UNIT_COST = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const DECIMAL_SEQUENCE = /^(?:0|[1-9]\d{0,18})$/
const LOT_WASTE_KEY = 'restaurant:bar-local:stock-lots'

/**
 * @typedef {import('../../types/desktop-api.js').DesktopApi['barLocal']} LocalBarBridge
 * @typedef {{businessId?: string|null, outletId?: string|null, staffId?: string|null}} RestaurantStockExpectedScope
 * @typedef {{complete?: unknown, data?: unknown, unavailable?: unknown[], snapshot_watermark?: unknown, as_of?: string, scope?: {business_id?: unknown, outlet_id?: unknown, actor_staff_id?: unknown}|null, pagination?: {has_more?: unknown, next_cursor?: unknown}|null, business_date?: string}} LocalStockQueryReplyExpectedView
 * @typedef {{command: string, operation_id: string, base_payload: Record<string, unknown>, payload: Record<string, unknown>, business_id: string, outlet_id: string, actor_staff_id: string}} PendingLotIntentExpectedView
 * @typedef {{id: string, lot_id?: string, movement_id?: string, supplier_id?: string, purchase_order_id?: string, product_id?: string}} LocalStockRowIdentityExpectedView
 *
 * Query row types below describe the expected SQL projection only. The query
 * and local-storage values remain untrusted; the method-specific checks below
 * are the only runtime validation. These shapes are traced to migrations
 * 0069/0160, 0012/0162, 0150/0166 and 0188.
 * @typedef {Record<string, unknown> & {product_id: string, name: string, category: string|null, unit: string|null, track_stock: boolean, active: boolean, quantity: string, version: number, product_version: number, reorder_level: string|null, unit_cost: string|null, barcode?: string|null}} RestaurantStockListRowExpectedView
 * @typedef {Record<string, unknown> & {id: string, created_at: string, item_id?: string|null, product_id?: string|null, movement_type?: string|null, quantity?: string|null, delta?: string|null, notes?: string|null, operation_id?: string|null, actual_qty?: string|null, name?: string|null}} RestaurantStockHistoryRowExpectedView
 * @typedef {Record<string, unknown> & {lot_id: string, product_id: string, version: number, sale_eligible: boolean, received_quantity: string, allocated_quantity: string, remaining_quantity: string, expires_on: string|null, lot_code: string|null, unit_cost: string|null, supplier_reference: string|null, created_at: string|null, source_kind: string, provenance: string|null, expiry_status: string|null, conversion_version: number|null, conversion_base_unit: string|null, base_per_bottle: string|null, bottles_per_case: number|null, base_per_pour: string|null, case_receipt_id: string|null, receipt_case_quantity: string|null, receipt_bottle_quantity: string|null, receipt_base_quantity: string|null, receipt_equivalent_pours: string|null, receipt_case_unit_cost: string|null, receipt_total_cost: string|null, receipt_base_unit_cost: string|null, receipt_supplier_reference: string|null, name: string|null}} RestaurantStockLotBalanceRowExpectedView
 * @typedef {Record<string, unknown> & {id: string, product_id: string, product_name: string, base_unit: string, product_version: number, conversion_version: number, base_per_bottle: string|null, bottles_per_case: number|null, base_per_pour: string|null}} RestaurantStockUnitConversionRowExpectedView
 * @typedef {{operation_id: string, commit_sequence: string|number, operation_command: string, movement_class: 'comp'|'sale'|'return'|'transfer'|'count_adjustment'|'waste'|'other', reason: string, quantity: string|number, reference: string|null, sale_id: string|null, receipt_number: string|null, sale_lines: Array<{sale_line_id: string, product_id: string, name: string, quantity: string|number, gross_discount: string|number|null}>, comp: {comp_id: string, sale_line_id: string, product_id: string, reason: string, menu_value_discount: string|number, approved_by_staff_id: string, approved_by_name: string, tax_removed: true}|null, event_kind: 'opening_unknown'|'receipt'|'allocate'|'waste'|'transfer_in'|'return_restore'|'return_quarantine'|'other_positive', linked_lot_id: string|null, event_lot_id?: string, event_lot_code?: string|null, frozen_cost: string|number|null}} RestaurantStockMovementBreakdownExpectedView
 * @typedef {Record<string, unknown> & {id: string, product_id: string, lot_id: string, operation_id: string, commit_sequence: string, business_date: string, created_at: string|null, item_name: string, unit: string, lot_code: string|null, source_kind: string, origin_reason: string|null, origin_reference: string|null, product_version: number, expected_quantity: string, counted_quantity: string, variance_quantity: string, variance_value: string|null, cost_complete: boolean, unit_cost: string|null, disposition_code: string, reason: string, counted_by: string, counted_by_name: string, approved_by: string, approved_by_name: string, movement_breakdown: RestaurantStockMovementBreakdownExpectedView[], conversion_version: number|null, counted_bottles: string|null, counted_pours: string|null, base_per_bottle_snapshot: string|null, bottles_per_case_snapshot: number|null, base_per_pour_snapshot: string|null}} RestaurantStockCountHistoryRowExpectedView
 * @typedef {Record<string, unknown> & {product_id: string, inventory_item_name: string, unit: string, recipe_basis: string, cost_complete: boolean, severity: string, theoretical_quantity: string|null, actual_quantity: string, variance_quantity: string, variance_value: string|null, linked_recipes: Array<{recipe_name: string}>, lot_attribution: unknown}} RestaurantRecipeVarianceRowExpectedView
 * @typedef {Record<string, unknown> & {business_date: string, item_names: string, reason: string, receipt_number: string|null, operator_name: string|null, cost_complete: boolean, preparation_loss_cost: string|null}} RestaurantPreparationLossRowExpectedView
 * @typedef {Record<string, unknown> & {supplier_id: string, name: string, contact_name: string|null, phone: string|null, email: string|null, address: string|null, version: number, active: boolean}} RestaurantSupplierRowExpectedView
 * @typedef {Record<string, unknown> & {purchase_order_id: string, po_number: string}} RestaurantPurchaseOrderListRowExpectedView
 * @typedef {Record<string, unknown> & {purchase_order_line_id: string, product_id: string, name_snapshot: string, quantity_ordered: string, quantity_received: string, quantity_remaining: string, unit_cost: string, line_total: string}} RestaurantPurchaseOrderLineExpectedView
 * @typedef {Record<string, unknown> & {supplier: {supplier_id: string, name: string, email: string|null}|null, purchase_order_id: string, version: number, status: string, ordered_on: string, expected_on: string|null, notes: string|null, total: string, created_at: string|null, updated_at: string|null, lines: RestaurantPurchaseOrderLineExpectedView[]}} RestaurantPurchaseOrderDetailExpectedView
 * @typedef {{'stock.list': RestaurantStockListRowExpectedView, 'stock.history': RestaurantStockHistoryRowExpectedView, 'stock.lot_balances': RestaurantStockLotBalanceRowExpectedView, 'stock.unit_conversions': RestaurantStockUnitConversionRowExpectedView, 'reports.liquor_count_variance': RestaurantStockCountHistoryRowExpectedView, 'reports.recipe_variance': RestaurantRecipeVarianceRowExpectedView, 'reports.preparation_loss': RestaurantPreparationLossRowExpectedView, 'suppliers.list': RestaurantSupplierRowExpectedView, 'purchase_orders.list': RestaurantPurchaseOrderListRowExpectedView}} RestaurantStockQueryRowsByName
 * @typedef {{status: 'complete'|'historical_unavailable'|'not_applicable', component_count: number, historical_unavailable_components: number, allocation_count: number, basis: 'immutable_sale_line_recipe_and_fefo_lot_event', scope: {business_id: string, outlet_id: string, ingredient_product_id: string, from: string, to: string}, allocations: Array<{source_kind: 'sale'|'comp', sale_id: string, sale_line_id: string, sale_operation_id: string, operation_id: string, menu_product_id: string, ingredient_product_id: string, recipe_component_id: string, stock_movement_id: string, stock_lot_event_id: string, lot_id: string, business_date: string, menu_item_name: string, sale_line_number: number, recipe_component_line_number: number, allocation_version: number, receipt_number: string|null, lot_code_snapshot: string|null, expires_on_snapshot: string|null, component_expected_quantity: string, component_frozen_unit_cost: string, component_frozen_cost: string, allocated_quantity: string, allocated_frozen_cost: string, comp_id: string|null, comp_reason: string|null, approved_by_staff_id: string|null, approved_by_name: string|null}>}} RestaurantRecipeLotAttributionExpectedView
 * @typedef {{scope: {business_id: string, outlet_id: string, actor_staff_id: string}, period: {from: string, to: string}, valuation_totals: {valued_amount: string, valued_products: number, missing_cost_products: number}}} RestaurantStockValuationDataExpectedView
 * @typedef {{product_id: string, lot_id: string, expected_product_version: number, expected_lot_version: number, expected_stock_version: number, expected_conversion_version: number, counted_bottles: number, counted_pours: string, disposition_code: string, reason: string}|{product_id: string, lot_id: string, expected_product_version: number, expected_lot_version: number, expected_stock_version: number, counted_quantity: string, disposition_code: string, reason: string}} RestaurantBlindCountPayloadExpectedView
 * @typedef {Record<string, unknown> & {count_record_id: string, product_id: string, lot_id: string, product_version: number, counted_by: string, approved_by: string, business_date: string, unit: string, cost_complete: boolean, expected_quantity: string, counted_quantity: string, variance_quantity: string, disposition_code: string, variance_value: string|null, conversion_version?: number, counted_bottles?: string|number|null, counted_pours?: string|null}} RestaurantBlindCountCommittedExpectedView
 * @typedef {{product_id: string, expected_product_version: number, expected_conversion_version: number, base_per_bottle: string, bottles_per_case: number, base_per_pour: string}} RestaurantUnitConversionPayloadExpectedView
 * @typedef {{product_id: string, expected_product_version: number, expected_conversion_version: number, case_quantity: string, case_unit_cost: string}} RestaurantCaseReceiptPayloadExpectedView
 * @typedef {{approval?: boolean, validateCommitted?: (value: unknown, payload: Record<string, unknown>)=>void}} ProtectedStockSenderOptionsExpectedView
 * @typedef {{operation_id: string}} OpenLocalIntentExpectedView
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObjectRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObjectValue(value) {
  return value !== null && typeof value === 'object'
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPropertyRecord(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

/** @param {unknown} value @returns {unknown} */
function operationIdFrom(value) {
  return isPropertyRecord(value) ? value.operation_id : undefined
}

/** @param {unknown} value @returns {value is number} */
function isSafeInteger(value) {
  return Number.isSafeInteger(value)
}

/** @param {unknown} value @returns {value is string} */
const isDateOnly = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** @param {unknown} left @param {unknown} right */
function compareQuantity(left, right) {
  /** @param {unknown} value */
  const scaled = (value) => {
    const [whole, fraction = ''] = String(value).split('.')
    return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  }
  return scaled(left) <= scaled(right)
}

/** @param {unknown} value */
function stockMicros(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 1000000)))) return null
  const source = String(value ?? '')
  if (!DECIMAL_STOCK.test(source)) return null
  const negative = source.startsWith('-')
  const unsigned = negative ? source.slice(1) : source
  const [whole, fraction = ''] = unsigned.split('.')
  const amount = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  return negative ? -amount : amount
}

/** @param {bigint} value */
function stockQuantityFromMicros(value) {
  const negative = value < 0n
  const amount = negative ? -value : value
  const whole = (amount / 1000000n).toString()
  const fraction = (amount % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

/** @param {unknown} value @param {string} productId @param {string} from @param {string} to @returns {value is RestaurantRecipeLotAttributionExpectedView} */
function validRecipeLotAttribution(value, productId, from, to) {
  if (!isObjectRecord(value)) return false
  const status = value.status
  const componentCount = value.component_count
  const unavailableComponents = value.historical_unavailable_components
  const allocationCount = value.allocation_count
  const scope = value.scope
  if ((status !== 'complete' && status !== 'historical_unavailable' && status !== 'not_applicable') ||
      !isSafeInteger(componentCount) || componentCount < 0 ||
      !isSafeInteger(unavailableComponents) || unavailableComponents < 0 || unavailableComponents > componentCount ||
      !isSafeInteger(allocationCount) || allocationCount < 0 ||
      !Array.isArray(value.allocations) || allocationCount !== value.allocations.length ||
      value.basis !== 'immutable_sale_line_recipe_and_fefo_lot_event' || !isObjectRecord(scope) ||
      scope.ingredient_product_id !== productId || scope.from !== from || scope.to !== to ||
      !UUID.test(String(scope.business_id || '')) || !UUID.test(String(scope.outlet_id || ''))) return false

  if ((status === 'complete' && (componentCount < 1 || unavailableComponents !== 0)) ||
      (status === 'historical_unavailable' && unavailableComponents < 1) ||
      (status === 'not_applicable' && (componentCount !== 0 || allocationCount !== 0))) return false

  /** @type {unknown[]} */
  const allocations = value.allocations
  /** @type {Map<string, {expected: bigint, unitCost: string, lineCost: string, sourceKind: 'sale'|'comp', compId: unknown, allocated: bigint}>} */
  const componentTotals = new Map()
  for (const rawAllocation of allocations) {
    if (!isObjectRecord(rawAllocation)) return false
    const allocation = rawAllocation
    const sourceKind = allocation.source_kind
    if ((sourceKind !== 'sale' && sourceKind !== 'comp') ||
        !UUID.test(String(allocation.sale_id || '')) || !UUID.test(String(allocation.sale_line_id || '')) ||
        !UUID.test(String(allocation.sale_operation_id || '')) || !UUID.test(String(allocation.operation_id || '')) ||
        !UUID.test(String(allocation.menu_product_id || '')) || allocation.ingredient_product_id !== productId ||
        !UUID.test(String(allocation.recipe_component_id || '')) || !UUID.test(String(allocation.stock_movement_id || '')) ||
        !UUID.test(String(allocation.stock_lot_event_id || '')) || !UUID.test(String(allocation.lot_id || '')) ||
        !isDateOnly(String(allocation.business_date || '')) || allocation.business_date < from || allocation.business_date > to ||
        typeof allocation.menu_item_name !== 'string' ||
        !isSafeInteger(allocation.sale_line_number) || allocation.sale_line_number < 1 ||
        !isSafeInteger(allocation.recipe_component_line_number) || allocation.recipe_component_line_number < 1 ||
        !isSafeInteger(allocation.allocation_version) || allocation.allocation_version !== 1 ||
        (allocation.receipt_number !== null && typeof allocation.receipt_number !== 'string') ||
        (allocation.lot_code_snapshot !== null && typeof allocation.lot_code_snapshot !== 'string') ||
        (allocation.expires_on_snapshot !== null && !isDateOnly(String(allocation.expires_on_snapshot))) ||
        !DECIMAL_UNIT_COST.test(String(allocation.component_expected_quantity ?? '')) ||
        !DECIMAL_UNIT_COST.test(String(allocation.component_frozen_unit_cost ?? '')) ||
        !DECIMAL_UNIT_COST.test(String(allocation.component_frozen_cost ?? '')) ||
        !DECIMAL_UNIT_COST.test(String(allocation.allocated_quantity ?? '')) ||
        !DECIMAL_UNIT_COST.test(String(allocation.allocated_frozen_cost ?? ''))) return false
    if ((sourceKind === 'comp' &&
        (!UUID.test(String(allocation.comp_id || '')) || typeof allocation.comp_reason !== 'string' ||
         !UUID.test(String(allocation.approved_by_staff_id || '')) || typeof allocation.approved_by_name !== 'string')) ||
        (sourceKind === 'sale' &&
        (allocation.comp_id !== null || allocation.comp_reason !== null ||
         allocation.approved_by_staff_id !== null || allocation.approved_by_name !== null))) return false

    const allocated = stockMicros(allocation.allocated_quantity)
    const expected = stockMicros(allocation.component_expected_quantity)
    if (allocated === null || allocated <= 0n || expected === null || expected <= 0n) return false
    const key = `${allocation.sale_line_id}:${allocation.recipe_component_id}`
    const previous = componentTotals.get(key)
    if (previous && (previous.expected !== expected ||
        previous.unitCost !== String(allocation.component_frozen_unit_cost) ||
        previous.lineCost !== String(allocation.component_frozen_cost) ||
        previous.sourceKind !== sourceKind || previous.compId !== allocation.comp_id)) return false
    componentTotals.set(key, { expected, unitCost: String(allocation.component_frozen_unit_cost),
      lineCost: String(allocation.component_frozen_cost), sourceKind,
      compId: allocation.comp_id, allocated: (previous?.allocated || 0n) + allocated })
  }
  return componentTotals.size === componentCount - unavailableComponents &&
    [...componentTotals.values()].every((component) => component.allocated === component.expected)
}

/** @param {unknown} value */
function moneyCents(value) {
  const source = String(value ?? '')
  if (!DECIMAL_NONNEGATIVE_MONEY.test(source)) return null
  const [whole, fraction = ''] = source.split('.')
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
}

/**
 * @param {LocalBarBridge} bridge
 * @param {RestaurantStockExpectedScope} expectedScope
 */
function createReader(bridge, expectedScope) {
  const scope = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  if (Object.values(scope).some(value => !UUID.test(value))) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')

  /**
   * @template {keyof RestaurantStockQueryRowsByName} QueryName
   * @param {QueryName} name
   * @param {Record<string, unknown>} [filters]
   * @returns {Promise<{rows: Array<RestaurantStockQueryRowsByName[QueryName]>, watermark: number, business_date: string|null}>}
   */
  return async (name, filters = {}) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const rows = /** @type {Array<RestaurantStockQueryRowsByName[QueryName]>} */ ([])
      const ids = new Set()
      const cursors = new Set()
      let cursor = null
      let watermark = null
      let businessDate = null
      let changed = false
      for (let page = 0; page < 100; page += 1) {
        // This expected query envelope is not a runtime validation of its row
        // payload. client.js validates completeness, scope, watermark and
        // pagination metadata; query rows remain expected SQL projection data
        // until this file's existing report-specific checks run. Their field
        // expectations below are tied to the listed migration projections.
        const result = /** @type {LocalStockQueryReplyExpectedView} */ (await bridge.query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) }))
        if (result?.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length !== 0 ||
            typeof result.snapshot_watermark !== 'number' || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0 ||
            result.scope?.business_id !== scope.business_id || result.scope?.outlet_id !== scope.outlet_id ||
            result.scope?.actor_staff_id !== scope.actor_staff_id || typeof result.pagination?.has_more !== 'boolean') {
          throw new Error('The local Stock Pro list is incomplete or has the wrong Bar/outlet scope. Refresh before relying on it.')
        }
        if (watermark !== null && watermark !== result.snapshot_watermark) { changed = true; break }
        watermark = result.snapshot_watermark
        if (result.business_date !== undefined) {
          if (businessDate !== null && businessDate !== result.business_date) { changed = true; break }
          businessDate = result.business_date
        }
        // The SQL projection assertion is expected data only. Keep this
        // existing minimal row guard; it does not validate the row's fields.
        const data = /** @type {Array<RestaurantStockQueryRowsByName[QueryName]>} */ (result.data)
        for (const row of data) {
          const id = String(row?.id || row?.lot_id || row?.movement_id || row?.supplier_id || row?.purchase_order_id || row?.product_id || '')
          if (!row || typeof row !== 'object' || Array.isArray(row) || !id || ids.has(id)) throw new Error('The local Stock Pro list contains an invalid or duplicated row.')
          ids.add(id)
          rows.push(row)
        }
        if (!result.pagination.has_more) return { rows, watermark, business_date: businessDate }
        cursor = result.pagination.next_cursor
        if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) throw new Error('The local Stock Pro pagination is invalid. Refresh before relying on it.')
        cursors.add(cursor)
      }
      if (!changed) throw new Error('The local Stock Pro list exceeds its safe page limit.')
    }
    throw new Error('Stock changed while loading. Refresh the page before relying on inventory totals.')
  }
}

/**
 * @param {LocalBarBridge} bridge
 * @param {RestaurantStockExpectedScope} expectedScope
 * @param {{canManageMenu?: boolean, onMutation?: ()=>Promise<void>}} [options]
 */
export function createBarLocalRestaurantStockApi(bridge, expectedScope, options = {}) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.readHposMenu !== 'function' || typeof bridge.command !== 'function') {
    throw new Error('The local Stock Pro service is unavailable. Restart the Bar app after updating it.')
  }
  const expected = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  const read = createReader(bridge, expectedScope)
  const stockCommands = createLocalHposStockApi(bridge, options)
  const lotWasteKey = `${LOT_WASTE_KEY}:${expected.business_id}:${expected.outlet_id}:${expected.actor_staff_id}:pending`
  /** @param {Storage} storage @returns {PendingLotIntentExpectedView|null} */
  const readPendingLotWaste = (storage) => {
    /** @type {unknown} */
    let value
    try { value = JSON.parse(storage?.getItem(lotWasteKey) || 'null') }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('The saved lot write-off recovery record cannot be read. Stop and contact support before continuing.')
      throw error
    }
    if (value === null) return null
    if (!isObjectRecord(value)) {
      throw new Error('The saved lot write-off recovery record is invalid or belongs to another Bar session.')
    }
    const payload = value.payload
    const basePayload = value.base_payload
    const operationId = String(value.operation_id || '')
    if (value.command !== 'stock.lot.waste' || !UUID.test(operationId) || !isObjectRecord(payload) || !isObjectRecord(basePayload) ||
        value.business_id !== expected.business_id || value.outlet_id !== expected.outlet_id || value.actor_staff_id !== expected.actor_staff_id) {
      throw new Error('The saved lot write-off recovery record is invalid or belongs to another Bar session.')
    }
    // Preserve the parsed recovery object and its extra fields. These checks
    // establish only the expected envelope; payload members remain unknown.
    return /** @type {PendingLotIntentExpectedView} */ (value)
  }
  /** @param {Storage} storage @param {unknown} result */
  const settleLotWaste = (storage, result) => {
    if (!isPropertyRecord(result)) throw new Error('The lot write-off result is uncertain. Retry the exact saved operation before starting another stock change.')
    if (result?.outcome === 'committed_local') { storage.removeItem(lotWasteKey); return result }
    if (result?.outcome === 'refused') {
      storage.removeItem(lotWasteKey)
      const error = result.error
      const message = isPropertyRecord(error) ? error.message : undefined
      throw new Error(String(message || 'The local Bar service refused this lot write-off. Refresh the lot balance before trying again.'))
    }
    throw new Error('The lot write-off result is uncertain. Retry the exact saved operation before starting another stock change.')
  }
  /** @param {Storage} storage @param {PendingLotIntentExpectedView} intent */
  const dispatchLotWaste = async (storage, intent) => {
    try {
      return settleLotWaste(storage, await bridge.command({ command: intent.command, operation_id: intent.operation_id, payload: intent.payload }))
    } catch (error) {
      if (readPendingLotWaste(storage)) throw new Error('The lot write-off result is uncertain. Retry the exact saved operation before starting another stock change.')
      throw error
    }
  }
  /** @param {string} [operationId] */
  const ensureLotWasteHasNoOtherIntent = async (operationId = '') => {
    if (typeof bridge.getOpenIntents !== 'function') throw new Error('The local operation journal could not be checked. No lot write-off was sent.')
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No lot write-off was sent.')
    /** @type {unknown[]} */
    const intents = open
    if (intents.some((row) => operationIdFrom(row) !== operationId)) throw new Error('Resolve the existing local operation before recording lot waste.')
    return intents
  }
  /** @param {Storage} storage @param {Record<string, unknown>} basePayload @param {string} [pin] */
  const sendLotWaste = async (storage, basePayload, pin = '') => {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
      throw new Error('Durable lot write-off recovery storage is unavailable. No stock was changed.')
    }
    const current = readPendingLotWaste(storage)
    if (current) {
      if (JSON.stringify(current.base_payload) !== JSON.stringify(basePayload)) {
        throw new Error('A different lot write-off is unresolved. Retry the saved operation before changing its quantity or reason.')
      }
      const open = await ensureLotWasteHasNoOtherIntent(current.operation_id)
      if (open.some((row) => row?.operation_id === current.operation_id)) {
        if (typeof bridge.retryOperation !== 'function') throw new Error('Local operation retry is unavailable. Keep this write-off saved and contact support.')
        try { return settleLotWaste(storage, await bridge.retryOperation(current.operation_id)) }
        catch { throw new Error('The lot write-off result is uncertain. Retry the exact saved operation before starting another stock change.') }
      }
      return dispatchLotWaste(storage, current)
    }

    await ensureLotWasteHasNoOtherIntent()
    if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('A different manager’s 4–12 digit PIN is required to approve this stock write-off.')
    if (typeof bridge.requestApprovalForCommand !== 'function') throw new Error('Local manager approval is unavailable. No stock was changed.')
    const operation_id = globalThis.crypto?.randomUUID?.()
    if (!UUID.test(String(operation_id || ''))) throw new Error('A stable lot write-off operation ID could not be created. No stock was changed.')
    const approval = await bridge.requestApprovalForCommand({ command: 'stock.lot.waste', payload: basePayload, pin: String(pin), operation_id })
    const approvalId = isPropertyRecord(approval) ? approval.approval_id : undefined
    if (!UUID.test(String(approvalId || ''))) throw new Error('Manager approval was not confirmed. No stock was changed.')
    const intent = /** @type {PendingLotIntentExpectedView} */ ({
      command: 'stock.lot.waste', operation_id, base_payload: basePayload,
      payload: { ...basePayload, approval_id: approvalId },
      business_id: expected.business_id, outlet_id: expected.outlet_id, actor_staff_id: expected.actor_staff_id
    })
    try { storage.setItem(lotWasteKey, JSON.stringify(intent)) }
    catch { throw new Error('The approved lot write-off could not be saved for recovery. No stock was changed; request approval again when storage is available.') }
    return dispatchLotWaste(storage, intent)
  }

  // Same durable-approval/recovery contract as sendLotWaste, with distinct
  // storage keys so a registration or expiry correction never collides with an
  // unresolved write-off. PIN and approval proof stay out of browser storage
  // except for the returned, non-secret approval_id.
  /**
   * @param {string} storageKey
   * @param {string} command
   * @param {string} noun
   * @param {((value: unknown, payload: Record<string, unknown>)=>void)|null} [validateCommitted]
   */
  const createApprovedLotSender = (storageKey, command, noun, validateCommitted = null) => {
    /** @param {Storage} storage @returns {PendingLotIntentExpectedView|null} */
    const readPending = (storage) => {
      /** @type {unknown} */
      let value
      try { value = JSON.parse(storage?.getItem(storageKey) || 'null') }
      catch (error) {
        if (error instanceof SyntaxError) throw new Error(`The saved lot ${noun} recovery record cannot be read. Stop and contact support before continuing.`)
        throw error
      }
      if (value === null) return null
      if (!isObjectRecord(value)) {
        throw new Error(`The saved lot ${noun} recovery record is invalid or belongs to another Bar session.`)
      }
      const payload = value.payload
      const basePayload = value.base_payload
      const operationId = String(value.operation_id || '')
      if (value.command !== command || !UUID.test(operationId) || !isObjectRecord(payload) || !isObjectRecord(basePayload) ||
          value.business_id !== expected.business_id || value.outlet_id !== expected.outlet_id || value.actor_staff_id !== expected.actor_staff_id) {
        throw new Error(`The saved lot ${noun} recovery record is invalid or belongs to another Bar session.`)
      }
      // Keep returning the parsed object itself; the saved payload stays unknown.
      return /** @type {PendingLotIntentExpectedView} */ (value)
    }
    /** @param {Storage} storage @param {unknown} result @param {PendingLotIntentExpectedView} intent */
    const settle = (storage, result, intent) => {
      if (!isPropertyRecord(result)) throw new Error(`The lot ${noun} result is uncertain. Retry the exact saved operation before starting another stock change.`)
      if (result?.outcome === 'committed_local') {
        if (validateCommitted) validateCommitted(result.result, intent?.base_payload)
        storage.removeItem(storageKey)
        return result
      }
      if (result?.outcome === 'refused') {
        storage.removeItem(storageKey)
        const error = result.error
        const message = isPropertyRecord(error) ? error.message : undefined
        throw new Error(String(message || `The local Bar service refused this lot ${noun}. Refresh the lot and try again.`))
      }
      throw new Error(`The lot ${noun} result is uncertain. Retry the exact saved operation before starting another stock change.`)
    }
    /** @param {Storage} storage @param {PendingLotIntentExpectedView} intent */
    const dispatch = async (storage, intent) => {
      try {
        return settle(storage, await bridge.command({ command: intent.command, operation_id: intent.operation_id, payload: intent.payload }), intent)
      } catch (error) {
        if (readPending(storage)) throw new Error(`The lot ${noun} result is uncertain. Retry the exact saved operation before starting another stock change.`)
        throw error
      }
    }
    /** @param {string} [operationId] */
    const ensureNoOtherIntent = async (operationId = '') => {
      if (typeof bridge.getOpenIntents !== 'function') throw new Error('The local operation journal could not be checked. No lot change was sent.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No lot change was sent.')
      /** @type {unknown[]} */
      const intents = open
      if (intents.some((row) => operationIdFrom(row) !== operationId)) throw new Error('Resolve the existing local operation before changing lot records.')
      return intents
    }
    return {
      readPending,
      /** @param {Storage} storage @param {Record<string, unknown>} basePayload @param {string} [pin] */
      async send(storage, basePayload, pin) {
        if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
          throw new Error('Durable lot recovery storage is unavailable. No stock was changed.')
        }
        const current = readPending(storage)
        if (current) {
          if (JSON.stringify(current.base_payload) !== JSON.stringify(basePayload)) {
            throw new Error(`A different lot ${noun} is unresolved. Retry the saved operation before changing its details.`)
          }
          const open = await ensureNoOtherIntent(current.operation_id)
          if (open.some((row) => row?.operation_id === current.operation_id)) {
            if (typeof bridge.retryOperation !== 'function') throw new Error('Local operation retry is unavailable. Keep this operation saved and contact support.')
            try { return settle(storage, await bridge.retryOperation(current.operation_id), current) }
            catch { throw new Error(`The lot ${noun} result is uncertain. Retry the exact saved operation before starting another stock change.`) }
          }
          return dispatch(storage, current)
        }
        await ensureNoOtherIntent()
        if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('A different manager’s 4–12 digit PIN is required to approve this lot change.')
        if (typeof bridge.requestApprovalForCommand !== 'function') throw new Error('Local manager approval is unavailable. No stock was changed.')
        const operation_id = globalThis.crypto?.randomUUID?.()
        if (!UUID.test(String(operation_id || ''))) throw new Error('A stable lot operation ID could not be created. No stock was changed.')
        const approval = await bridge.requestApprovalForCommand({ command, payload: basePayload, pin: String(pin), operation_id })
        const approvalId = isPropertyRecord(approval) ? approval.approval_id : undefined
        if (!UUID.test(String(approvalId || ''))) throw new Error('Manager approval was not confirmed. No stock was changed.')
        const intent = /** @type {PendingLotIntentExpectedView} */ ({
          command, operation_id, base_payload: basePayload,
          payload: { ...basePayload, approval_id: approvalId },
          business_id: expected.business_id, outlet_id: expected.outlet_id, actor_staff_id: expected.actor_staff_id
        })
        try { storage.setItem(storageKey, JSON.stringify(intent)) }
        catch { throw new Error('The approved lot change could not be saved for recovery. No stock was changed; request approval again when storage is available.') }
        return dispatch(storage, intent)
      }
    }
  }
  const lotRegisterSender = createApprovedLotSender(`${LOT_WASTE_KEY}:register:pending`, 'lot.register', 'registration')
  const lotExpirySender = createApprovedLotSender(`${LOT_WASTE_KEY}:expiry:pending`, 'lot.expiry.correct', 'expiry correction')
  const liquorCountSender = createApprovedLotSender(
    `${LOT_WASTE_KEY}:${expected.business_id}:${expected.outlet_id}:${expected.actor_staff_id}:blind-count:pending`,
    'stock.liquor_count', 'blind count',
    /** @param {unknown} value @param {Record<string, unknown>} payload */
    (value, payload) => {
      if (!isObjectRecord(value)) {
        throw new Error('The committed blind count reply is incomplete or does not match the saved operation. Keep the exact operation pending and retry it.')
      }
      const expectedQuantity = stockMicros(value?.expected_quantity)
      const countedQuantity = stockMicros(value?.counted_quantity)
      const varianceQuantity = stockMicros(value?.variance_quantity)
      if (!UUID.test(String(value.count_record_id || '')) || value.product_id !== payload.product_id || value.lot_id !== payload.lot_id ||
          value.product_version !== payload?.expected_product_version || !UUID.test(String(value.counted_by || '')) ||
          value.counted_by !== expected.actor_staff_id || !UUID.test(String(value.approved_by || '')) || value.approved_by === value.counted_by ||
          !isDateOnly(String(value.business_date || '')) || typeof value.unit !== 'string' || typeof value.cost_complete !== 'boolean' ||
          !DECIMAL_QUANTITY.test(String(value.expected_quantity ?? '')) || expectedQuantity === null || expectedQuantity < 0n ||
          !DECIMAL_QUANTITY.test(String(value.counted_quantity ?? '')) || countedQuantity === null ||
          !DECIMAL_STOCK.test(String(value.variance_quantity ?? '')) || varianceQuantity === null || varianceQuantity !== countedQuantity - expectedQuantity ||
          (value.disposition_code !== 'waste' && value.disposition_code !== 'comp' && value.disposition_code !== 'unexplained') ||
          (value.cost_complete && !DECIMAL_NONNEGATIVE_MONEY.test(String(value.variance_value ?? ''))) ||
          (!value.cost_complete && value.variance_value !== null)) {
        throw new Error('The committed blind count reply is incomplete or does not match the saved operation. Keep the exact operation pending and retry it.')
      }
      if (payload?.expected_conversion_version !== undefined &&
          (value.conversion_version !== payload.expected_conversion_version ||
           // This field is written only by recordLiquorBlindCount after its safe-integer check.
           // The annotation preserves BigInt's existing runtime conversion/error behavior for saved operations.
           stockMicros(value.counted_bottles) !== BigInt(/** @type {number} */ (payload.counted_bottles)) * 1000000n ||
           stockMicros(value.counted_pours) !== stockMicros(payload.counted_pours))) {
        throw new Error('The committed blind count did not confirm the saved bottle/pour conversion input. Keep the exact operation pending and retry it.')
      }
    }
  )
  const unitConversionRecoveryKey = `stock:conversion:${expected.business_id}:${expected.outlet_id}:${expected.actor_staff_id}`
  const caseReceiptRecoveryKey = `stock:case:${expected.business_id}:${expected.outlet_id}:${expected.actor_staff_id}`
  /** @param {unknown} value @param {Record<string, unknown>} payload */
  const validateUnitConversion = (value, payload) => {
    if (!isObjectRecord(value) ||
        value.product_id !== payload?.product_id || value.product_version !== payload?.expected_product_version ||
        value.conversion_version !== Number(payload?.expected_conversion_version) + 1 ||
        (value.base_unit !== 'ml' && value.base_unit !== 'l') || !DECIMAL_QUANTITY.test(String(value.base_per_bottle || '')) ||
        stockMicros(value.base_per_bottle) !== stockMicros(payload?.base_per_bottle) ||
        !isSafeInteger(value.bottles_per_case) || value.bottles_per_case < 1 ||
        value.bottles_per_case !== payload?.bottles_per_case ||
        !DECIMAL_QUANTITY.test(String(value.base_per_pour || '')) ||
        stockMicros(value.base_per_pour) !== stockMicros(payload?.base_per_pour) ||
        !UUID.test(String(value.changed_by || '')) || value.changed_by !== expected.actor_staff_id ||
        !UUID.test(String(value.approved_by || '')) || value.approved_by === value.changed_by ||
        !isSafeInteger(value.assigned_existing_lots) || value.assigned_existing_lots < 0) {
      throw new Error('The saved unit conversion reply is incomplete or does not match the approved operation. Keep the protected operation pending and retry it.')
    }
  }
  /** @param {unknown} row @param {Record<string, unknown>} payload */
  const validateCaseReceipt = (row, payload) => {
    if (isObjectRecord(row)) {
      const caseMicros = stockMicros(payload.case_quantity)
      const bottleMicros = stockMicros(row.bottle_quantity)
      const baseMicros = stockMicros(row.base_quantity)
      const bottleSizeMicros = stockMicros(row.base_per_bottle)
      const pourSizeMicros = stockMicros(row.base_per_pour)
      const pourCountMicros = stockMicros(row.equivalent_pours)
      const caseCostCents = moneyCents(payload.case_unit_cost)
      const rowCaseCostCents = moneyCents(row.case_unit_cost)
      const totalCostCents = moneyCents(row.total_cost)
      const expectedCaseMicros = BigInt(payload.case_quantity) * 1000000n
      if (UUID.test(String(row.receipt_id || '')) && row.product_id === payload.product_id &&
          row.conversion_version === payload.expected_conversion_version &&
          UUID.test(String(row.lot_id || '')) && UUID.test(String(row.movement_id || '')) &&
          stockMicros(row.case_quantity) === expectedCaseMicros &&
          isSafeInteger(row.bottles_per_case) && row.bottles_per_case >= 1 &&
          (row.base_unit === 'ml' || row.base_unit === 'l') &&
          DECIMAL_QUANTITY.test(String(row.bottle_quantity || '')) && bottleMicros !== null && caseMicros !== null && bottleMicros === caseMicros * BigInt(row.bottles_per_case) &&
          DECIMAL_QUANTITY.test(String(row.base_per_bottle || '')) && bottleSizeMicros !== null && bottleSizeMicros > 0n &&
          DECIMAL_QUANTITY.test(String(row.base_quantity || '')) && baseMicros !== null && baseMicros === bottleMicros * bottleSizeMicros / 1000000n && (bottleMicros * bottleSizeMicros) % 1000000n === 0n &&
          DECIMAL_QUANTITY.test(String(row.base_per_pour || '')) && pourSizeMicros !== null && pourSizeMicros > 0n &&
          DECIMAL_QUANTITY.test(String(row.equivalent_pours || '')) && pourCountMicros !== null && pourCountMicros * pourSizeMicros === baseMicros * 1000000n &&
          rowCaseCostCents !== null && rowCaseCostCents === caseCostCents &&
          totalCostCents !== null && caseCostCents !== null && totalCostCents === caseCostCents * BigInt(payload.case_quantity) &&
          DECIMAL_UNIT_COST.test(String(row.base_unit_cost || '')) &&
          isDateOnly(String(row.business_date || '')) && row.received_by === expected.actor_staff_id) return
    }
    throw new Error('The saved case receipt reply is incomplete or does not match its exact operation. Keep the protected operation pending and retry it.')
  }
  /** @param {string} command @param {string} noun @param {string} key @param {ProtectedStockSenderOptionsExpectedView} [options] */
  const createProtectedStockSender = (command, noun, key, options = {}) => {
    if (typeof bridge.getControlRecovery !== 'function' || typeof bridge.setControlRecovery !== 'function' ||
        typeof bridge.clearControlRecovery !== 'function' || typeof bridge.getOpenIntents !== 'function' ||
        typeof bridge.command !== 'function' || typeof bridge.retryOperation !== 'function') {
      throw new Error('Encrypted local stock-operation recovery is unavailable. No stock change was sent.')
    }
    const readPending = async () => {
      const record = await bridge.getControlRecovery(key)
      if (record == null) return null
      if (!isObjectRecord(record)) {
        throw new Error(`The protected ${noun} recovery record is invalid. Preserve it and contact the local Bar administrator.`)
      }
      const payload = record.payload
      const operationId = String(record.operation_id || '')
      if (record.kind !== 'operation' || record.command !== command || !UUID.test(operationId) || !isObjectRecord(payload) ||
          Object.keys(payload).some(field => /pin|password|secret/i.test(field))) {
        throw new Error(`The protected ${noun} recovery record is invalid. Preserve it and contact the local Bar administrator.`)
      }
      return { operation_id: operationId, command, payload }
    }
    const ensureNoOtherIntent = async (operationId = '') => {
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open) || open.some((row) => operationIdFrom(row) !== operationId)) {
        throw new Error(`Resolve the existing local operation before starting another ${noun}.`)
      }
      /** @type {unknown[]} */
      const intents = open
      return intents
    }
    /** @param {unknown} result @param {{operation_id: string, command: string, payload: Record<string, unknown>}} intent */
    const settle = async (result, intent) => {
      if (!isPropertyRecord(result)) throw new Error(`The ${noun} result is uncertain. Retry the exact protected operation before starting another stock change.`)
      if (result?.outcome === 'committed_local') {
        options.validateCommitted?.(result.result, intent.payload)
        await bridge.clearControlRecovery({ key, operation_id: intent.operation_id, expected_state: 'committed_local' })
        return result
      }
      if (result?.outcome === 'refused') {
        await bridge.clearControlRecovery({ key, operation_id: intent.operation_id, expected_state: 'terminal_refusal' })
        const error = result.error
        const message = isPropertyRecord(error) ? error.message : undefined
        throw new Error(String(message || `The local Bar service refused this ${noun}. Refresh before trying again.`))
      }
      throw new Error(`The ${noun} result is uncertain. Retry the exact protected operation before starting another stock change.`)
    }
    /** @param {{operation_id: string, command: string, payload: Record<string, unknown>}} intent */
    const dispatch = async (intent) => {
      try {
        return settle(await bridge.command({ command, operation_id: intent.operation_id, payload: intent.payload }), intent)
      } catch (error) {
        if (await readPending()) throw new Error(`The ${noun} result is uncertain. Retry the exact protected operation before starting another stock change.`)
        throw error
      }
    }
    /** @param {Record<string, unknown>} payload @param {string} [pin] */
    const send = async (payload, pin = '') => {
      const current = await readPending()
      if (current) {
        const comparable = { ...current.payload }
        delete comparable.approval_id
        if (JSON.stringify(comparable) !== JSON.stringify(payload)) {
          throw new Error(`A different ${noun} is unresolved. Retry the saved operation before changing its details.`)
        }
        const open = await ensureNoOtherIntent(current.operation_id)
        if (open.some((row) => operationIdFrom(row) === current.operation_id)) {
          const result = await bridge.retryOperation(current.operation_id)
          return settle(result, current)
        }
        return dispatch(current)
      }
      await ensureNoOtherIntent()
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error(`A stable ${noun} operation ID could not be created. No stock was changed.`)
      let approvedPayload = payload
      if (options.approval) {
        if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('A different manager’s 4–12 digit PIN is required to approve these stock factors.')
        const approval = await bridge.requestApprovalForCommand({ command, payload, pin: String(pin), operation_id })
        const approvalId = isPropertyRecord(approval) ? approval.approval_id : undefined
        if (!UUID.test(String(approvalId || ''))) throw new Error('Manager approval was not confirmed. No stock was changed.')
        approvedPayload = { ...payload, approval_id: approvalId }
      }
      const intent = { operation_id, command, payload: approvedPayload }
      await bridge.setControlRecovery({ key, record: { kind: 'operation', operation_id, command, payload: approvedPayload } })
      return dispatch(intent)
    }
    return { readPending, send, async retry() {
      const current = await readPending()
      if (!current) throw new Error(`There is no saved ${noun} to retry.`)
      const open = await ensureNoOtherIntent(current.operation_id)
      if (open.some((row) => operationIdFrom(row) === current.operation_id)) return settle(await bridge.retryOperation(current.operation_id), current)
      return dispatch(current)
    } }
  }
  const unitConversionSender = createProtectedStockSender(
    'stock.unit_conversion.update', 'unit conversion', unitConversionRecoveryKey,
    { approval: true, validateCommitted: validateUnitConversion }
  )
  const caseReceiptSender = createProtectedStockSender(
    'stock.case.receive', 'case receipt', caseReceiptRecoveryKey,
    { validateCommitted: validateCaseReceipt }
  )
  return {
    inventory: {
      ...stockCommands.inventory,
      /** @param {string} movementDate */
      async getRestaurantStockSnapshot(movementDate) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const [stock, movements, counts] = await Promise.all([
            read('stock.list'), read('stock.history'), read('stock.history', { counts_only: true })
          ])
          if (stock.watermark !== movements.watermark || stock.watermark !== counts.watermark) continue
          const items = stock.rows.filter(row => row.track_stock === true).map(row => ({
            id: String(row.product_id), name: String(row.name || ''), category: row.category || null,
            unit: row.unit || 'each', current_stock: row.quantity ?? 0, reorder_level: row.reorder_level ?? 0,
            latest_unit_cost: row.unit_cost ?? 0, unit_cost: row.unit_cost ?? 0,
            is_active: row.active === true, product_version: row.product_version, stock_version: row.version
          }))
          const byId = new Map(items.map(item => [item.id, item]))
          const movementRows = movements.rows.filter(row => String(row.created_at || '').slice(0, 10) === movementDate).map(row => ({
            id: String(row.id), created_at: row.created_at, item_name: byId.get(String(row.item_id || row.product_id))?.name || 'Inventory item',
            movement_type: row.movement_type || 'stock movement', quantity: row.quantity ?? row.delta ?? '0', notes: row.notes || null
          }))
          const countGroups = new Map()
          for (const row of counts.rows) {
            const operationId = String(row.operation_id || '')
            if (!UUID.test(operationId)) throw new Error('The local stock count history has an invalid operation identity.')
            const group = countGroups.get(operationId) || { id: operationId, title: `Physical count · ${String(row.created_at || '').slice(0, 10)}`, status: 'posted', created_at: row.created_at }
            countGroups.set(operationId, group)
          }
          const lowStock = items.filter(item => Number(item.reorder_level) > 0 && Number(item.current_stock) <= Number(item.reorder_level))
          return { items, lowStock, movements: movementRows, stocktakes: [...countGroups.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))), complete: true, snapshot_watermark: stock.watermark }
        }
        throw new Error('Stock changed while reading its movements. Refresh before relying on the displayed list.')
      },
      /** @param {number} horizonDays */
      async getLotExpirySnapshot(horizonDays) {
        const horizon = Number(horizonDays)
        if (![7, 14, 30, 60].includes(horizon)) throw new Error('Choose a supported local expiry horizon.')
        const [stock, lots, conversionRead] = await Promise.all([
          read('stock.list'), read('stock.lot_balances'), read('stock.unit_conversions')
        ])
        if (stock.watermark !== lots.watermark || stock.watermark !== conversionRead.watermark) {
          throw new Error('Stock changed while loading lot balances and bottle conversions. Refresh before relying on them.')
        }
        const stockRows = new Map(stock.rows.map(row => [String(row.product_id), row]))
        const conversions = new Map()
        for (const row of conversionRead.rows) {
          const productId = String(row?.product_id || '')
          const version = row?.conversion_version
          if (!row || typeof row !== 'object' || Array.isArray(row) || !UUID.test(productId) || row.id !== productId ||
              conversions.has(productId) || !Number.isSafeInteger(row.product_version) || row.product_version < 1 ||
              !Number.isSafeInteger(version) || version < 0 || typeof row.product_name !== 'string' || !row.product_name.trim() ||
              typeof row.base_unit !== 'string') {
            throw new Error('The local bottle-conversion list has an invalid or duplicated product row. Refresh before receiving or counting.')
          }
          const stockRow = stockRows.get(productId)
          if (!stockRow || stockRow.active !== true || stockRow.track_stock !== true ||
              Number(stockRow.product_version) !== row.product_version || String(stockRow.unit || '') !== row.base_unit ||
              !Number.isSafeInteger(Number(stockRow.version)) || Number(stockRow.version) < 0 ||
              !DECIMAL_STOCK.test(String(stockRow.quantity ?? ''))) {
            throw new Error('Bottle conversions do not match the verified active stock list. Refresh before receiving or counting.')
          }
          const unconfigured = version === 0
          if (unconfigured) {
            if (row.base_per_bottle !== null || row.bottles_per_case !== null || row.base_per_pour !== null) {
              throw new Error('An unconfigured product returned unexpected bottle factors. Stop and refresh Stock Pro.')
            }
          } else if (!['ml', 'l'].includes(row.base_unit) ||
              !DECIMAL_QUANTITY.test(String(row.base_per_bottle || '')) || Number(row.base_per_bottle) <= 0 ||
              !isSafeInteger(row.bottles_per_case) || row.bottles_per_case < 1 ||
              !DECIMAL_QUANTITY.test(String(row.base_per_pour || '')) || Number(row.base_per_pour) <= 0 ||
              Number(row.base_per_pour) > Number(row.base_per_bottle) ||
              // Both factors have just passed DECIMAL_QUANTITY, a subset of the stockMicros grammar.
              /** @type {bigint} */ (stockMicros(row.base_per_bottle)) % /** @type {bigint} */ (stockMicros(row.base_per_pour)) !== 0n) {
            throw new Error('The saved bottle factors are incomplete or inconsistent with the stock unit. Do not use them until the manager reviews the conversion.')
          }
          conversions.set(productId, {
            ...row,
            stock_version: Number(stockRow.version),
            stock_quantity: String(stockRow.quantity ?? ''),
            active: stockRow.active === true,
            track_stock: stockRow.track_stock === true
          })
        }
        const expectedProducts = stock.rows.filter(row => row.track_stock === true && row.active === true)
        if (conversions.size !== expectedProducts.length || expectedProducts.some(row => !conversions.has(String(row.product_id)))) {
          throw new Error('The bottle-conversion list is incomplete for active tracked products. Refresh before using Stock Pro.')
        }
        const today = lots.business_date
        if (!isDateOnly(today)) {
          throw new Error('The local business date is unavailable. Refresh the Bar authority before relying on expiry status.')
        }
        const until = new Date(`${today}T00:00:00.000Z`)
        until.setUTCDate(until.getUTCDate() + horizon)
        const endDate = until.toISOString().slice(0, 10)
        const names = new Map(stock.rows.map(row => [String(row.product_id), String(row.name || 'Inventory item')]))
        const units = new Map(stock.rows.map(row => [String(row.product_id), String(row.unit || 'unit')]))
        const allRows = lots.rows.map(row => {
          if (!UUID.test(String(row.lot_id || '')) || !UUID.test(String(row.product_id || '')) ||
              !Number.isSafeInteger(row.version) || row.version < 1 || typeof row.sale_eligible !== 'boolean' ||
              !DECIMAL_QUANTITY.test(String(row.received_quantity || '')) || !DECIMAL_QUANTITY.test(String(row.allocated_quantity || '')) ||
              !DECIMAL_QUANTITY.test(String(row.remaining_quantity || '')) ||
              (row.expires_on !== null && !isDateOnly(row.expires_on))) {
            throw new Error('The local lot ledger returned incomplete balance or version data. Refresh before relying on it.')
          }
          const stockRow = stockRows.get(String(row.product_id))
          const conversion = conversions.get(String(row.product_id))
          if (!stockRow || typeof stockRow.active !== 'boolean' || typeof stockRow.track_stock !== 'boolean' ||
              !Number.isSafeInteger(Number(stockRow.product_version)) || Number(stockRow.product_version) < 1 ||
              !Number.isSafeInteger(Number(stockRow.version)) || Number(stockRow.version) < 0 ||
              !DECIMAL_STOCK.test(String(stockRow.quantity ?? '')) || !conversion ||
              (row.conversion_version === null && conversion.conversion_version > 0 && Number(row.remaining_quantity) > 0) ||
              (row.conversion_version !== null && (!isSafeInteger(row.conversion_version) || row.conversion_version < 1 || row.conversion_version > conversion.conversion_version)) ||
              (row.conversion_version !== null && (row.conversion_base_unit !== conversion.base_unit ||
                !DECIMAL_QUANTITY.test(String(row.base_per_bottle || '')) || !isSafeInteger(row.bottles_per_case) || row.bottles_per_case < 1 ||
                !DECIMAL_QUANTITY.test(String(row.base_per_pour || '')) || Number(row.base_per_pour) <= 0 ||
                // These two factors were checked against the same decimal grammar immediately above.
                /** @type {bigint} */ (stockMicros(row.base_per_bottle)) % /** @type {bigint} */ (stockMicros(row.base_per_pour)) !== 0n ||
                (row.conversion_version === conversion.conversion_version &&
                  (stockMicros(row.base_per_bottle) !== stockMicros(conversion.base_per_bottle) ||
                   row.bottles_per_case !== conversion.bottles_per_case ||
                   stockMicros(row.base_per_pour) !== stockMicros(conversion.base_per_pour))) ||
                (Number(row.remaining_quantity) > 0 && row.conversion_version !== conversion.conversion_version)))) {
            throw new Error('The outlet stock version could not be verified for this lot. Refresh before starting a count.')
          }
          // A zero-balance lot still needs to be countable: it is how an operator
          // can reconcile physically found stock after an earlier count set the
          // recorded quantity to zero. A depleted lot may also retain the exact
          // conversion version used when it was originally received, even after
          // the product has a newer conversion. Never relabel that lot with the
          // current factors; its own server-returned factors are authoritative.
          const lotConversion = row.conversion_version === null ? null : (
            row.conversion_version === conversion.conversion_version
              ? conversion
              : {
                  ...conversion,
                  conversion_version: row.conversion_version,
                  base_unit: row.conversion_base_unit,
                  base_per_bottle: String(row.base_per_bottle),
                  bottles_per_case: row.bottles_per_case,
                  base_per_pour: String(row.base_per_pour)
                }
          )
          return {
            id: String(row.lot_id), lot_id: String(row.lot_id), inventory_item_id: String(row.product_id),
            inventory_item_name: names.get(String(row.product_id)) || String(row.name || 'Inventory item'),
            unit: units.get(String(row.product_id)) || 'unit',
            barcode: typeof stockRow.barcode === 'string' ? stockRow.barcode : null,
            lot_code: row.lot_code || null, expires_on: row.expires_on,
            received_quantity: row.received_quantity, allocated_quantity: row.allocated_quantity,
            remaining_quantity: row.remaining_quantity,
            unit_cost: row.unit_cost === undefined || row.unit_cost === null ? null : String(row.unit_cost),
            stock_version: Number(stockRow.version), stock_quantity: String(stockRow.quantity),
            product_version: Number(stockRow.product_version),
            countable: stockRow.active === true && stockRow.track_stock === true,
            supplier_reference: row.supplier_reference || null, received_at: row.created_at || null,
            source_kind: row.source_kind || null, sale_eligible: row.sale_eligible,
            version: row.version, provenance: row.provenance || null, expiry_status: row.expiry_status || null,
            conversion_version: row.conversion_version, conversion_base_unit: row.conversion_base_unit || null,
            base_per_bottle: row.base_per_bottle || null, bottles_per_case: row.bottles_per_case ?? null,
            base_per_pour: row.base_per_pour || null, conversion: lotConversion,
            case_receipt_id: row.case_receipt_id || null, receipt_case_quantity: row.receipt_case_quantity || null,
            receipt_bottle_quantity: row.receipt_bottle_quantity || null, receipt_base_quantity: row.receipt_base_quantity || null,
            receipt_equivalent_pours: row.receipt_equivalent_pours || null,
            receipt_case_unit_cost: row.receipt_case_unit_cost || null, receipt_total_cost: row.receipt_total_cost || null,
            receipt_base_unit_cost: row.receipt_base_unit_cost || null, receipt_supplier_reference: row.receipt_supplier_reference || null
          }
        })
        const rows = allRows.filter(row => row.expires_on && row.expires_on <= endDate && Number(row.remaining_quantity) > 0)
        return { rows, conversions: [...conversions.values()], business_date: today, complete: true, snapshot_watermark: stock.watermark,
          all_rows: allRows, unallocated_stock_lot_count: lots.rows.filter(row => row.source_kind === 'legacy_unallocated' && Number(row.remaining_quantity) > 0).length }
      },
      /** @param {Storage} storage */
      pendingLotWaste(storage) { return readPendingLotWaste(storage) },
      /** @param {Storage} storage */
      retryLotWaste(storage) {
        const intent = readPendingLotWaste(storage)
        if (!intent) throw new Error('There is no saved lot write-off to retry.')
        return sendLotWaste(storage, intent.base_payload)
      },
      /** @param {Storage} storage @param {Record<string, unknown>} input @param {string} [pin] */
      writeOffLot(storage, input, pin) {
        const payload = {
          lot_id: String(input?.lot_id || ''), product_id: String(input?.product_id || ''),
          expected_version: Number(input?.expected_version), quantity: String(input?.quantity || '').trim(),
          reason: String(input?.reason || '').trim()
        }
        if (!UUID.test(payload.lot_id) || !UUID.test(payload.product_id) || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1 ||
            !DECIMAL_QUANTITY.test(payload.quantity) || Number(payload.quantity) <= 0 || payload.reason.length < 1 || payload.reason.length > 500 ||
            !DECIMAL_QUANTITY.test(String(input?.remaining_quantity || '')) || !compareQuantity(payload.quantity, input.remaining_quantity) ||
            !isDateOnly(input?.expires_on) || !isDateOnly(input?.business_date) || input.expires_on >= input.business_date) {
          throw new Error('Refresh this lot, enter a valid quantity within its current balance, and include a write-off reason.')
        }
        return sendLotWaste(storage, payload, pin)
      },
      async getLotRegistrationItems() {
        const result = await read('stock.list')
        return result.rows
          .filter(row => row.track_stock === true && row.active === true)
          .map(row => ({ id: String(row.product_id), name: String(row.name || ''), unit: String(row.unit || 'each') }))
          .filter(row => row.id && row.name)
      },
      /** @param {Storage} storage */
      pendingLotRegistration(storage) { return lotRegisterSender.readPending(storage) },
      /** @param {Storage} storage */
      retryLotRegistration(storage) {
        const intent = lotRegisterSender.readPending(storage)
        if (!intent) throw new Error('There is no saved lot registration to retry.')
        return lotRegisterSender.send(storage, intent.base_payload)
      },
      /** @param {Storage} storage @param {Record<string, unknown>} input @param {string} [pin] */
      registerLot(storage, input, pin) {
        const payload = {
          product_id: String(input?.product_id || ''),
          lot_code: String(input?.lot_code || '').trim() || null,
          quantity: String(input?.quantity || '').trim(),
          unit_cost: input?.unit_cost === '' || input?.unit_cost == null ? null : String(input.unit_cost),
          expires_on: String(input?.expires_on || '').trim() || null,
          sale_eligible: input?.sale_eligible === true,
          reason: String(input?.reason || '').trim() || null
        }
        if (!UUID.test(payload.product_id) || !DECIMAL_QUANTITY.test(payload.quantity) || Number(payload.quantity) <= 0 ||
            (payload.unit_cost !== null && !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(payload.unit_cost)) ||
            (payload.expires_on !== null && !isDateOnly(payload.expires_on))) {
          throw new Error('Choose a stock item and enter a positive quantity, an optional unit cost and a valid expiry date.')
        }
        return lotRegisterSender.send(storage, payload, pin)
      },
      /** @param {Storage} storage */
      pendingExpiryCorrection(storage) { return lotExpirySender.readPending(storage) },
      /** @param {Storage} storage */
      retryExpiryCorrection(storage) {
        const intent = lotExpirySender.readPending(storage)
        if (!intent) throw new Error('There is no saved expiry correction to retry.')
        return lotExpirySender.send(storage, intent.base_payload)
      },
      /** @param {Storage} storage @param {Record<string, unknown>} input @param {string} [pin] */
      correctLotExpiry(storage, input, pin) {
        const payload = {
          lot_id: String(input?.lot_id || ''),
          expected_version: Number(input?.expected_version),
          expires_on: String(input?.expires_on || '').trim(),
          reason: String(input?.reason || '').trim()
        }
        if (!UUID.test(payload.lot_id) || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1 ||
            !isDateOnly(payload.expires_on) || payload.reason.length < 1 || payload.reason.length > 500) {
          throw new Error('Refresh this lot, enter a valid expiry date and a reason before saving the correction.')
        }
        return lotExpirySender.send(storage, payload, pin)
      },
      pendingUnitConversion() { return unitConversionSender.readPending() },
      retryUnitConversion() { return unitConversionSender.retry() },
      /** @param {Record<string, unknown>} input @param {string} [pin] */
      updateUnitConversion(input, pin) {
        const payload = {
          product_id: String(input?.product_id || ''),
          expected_product_version: Number(input?.expected_product_version),
          expected_conversion_version: Number(input?.expected_conversion_version),
          base_per_bottle: String(input?.base_per_bottle || '').trim(),
          bottles_per_case: Number(input?.bottles_per_case),
          base_per_pour: String(input?.base_per_pour || '').trim(),
          apply_to_existing_lots: input?.apply_to_existing_lots === true,
          reason: String(input?.reason || '').trim()
        }
        if (!UUID.test(payload.product_id) || !Number.isSafeInteger(payload.expected_product_version) || payload.expected_product_version < 1 ||
            !Number.isSafeInteger(payload.expected_conversion_version) || payload.expected_conversion_version < 0 ||
            !DECIMAL_QUANTITY.test(payload.base_per_bottle) || Number(payload.base_per_bottle) <= 0 ||
            !Number.isSafeInteger(payload.bottles_per_case) || payload.bottles_per_case < 1 || payload.bottles_per_case > 10000 ||
            !DECIMAL_QUANTITY.test(payload.base_per_pour) || Number(payload.base_per_pour) <= 0 ||
            Number(payload.base_per_pour) > Number(payload.base_per_bottle) || payload.reason.length < 8 || payload.reason.length > 500) {
          throw new Error('Enter owner-confirmed bottle and pour sizes, whole bottles per case, and an 8–500 character reason. No conversion was saved.')
        }
        return unitConversionSender.send(payload, pin)
      },
      pendingCaseReceipt() { return caseReceiptSender.readPending() },
      retryCaseReceipt() { return caseReceiptSender.retry() },
      /** @param {Record<string, unknown>} input */
      receiveCase(input) {
        const payload = {
          product_id: String(input?.product_id || ''),
          expected_product_version: Number(input?.expected_product_version),
          expected_stock_version: Number(input?.expected_stock_version),
          expected_conversion_version: Number(input?.expected_conversion_version),
          case_quantity: String(input?.case_quantity || '').trim(),
          case_unit_cost: String(input?.case_unit_cost || '').trim(),
          supplier_reference: String(input?.supplier_reference || '').trim() || null,
          lot_code: String(input?.lot_code || '').trim() || null,
          expires_on: String(input?.expires_on || '').trim() || null,
          reason: String(input?.reason || '').trim()
        }
        if (!UUID.test(payload.product_id) || !Number.isSafeInteger(payload.expected_product_version) || payload.expected_product_version < 1 ||
            !Number.isSafeInteger(payload.expected_stock_version) || payload.expected_stock_version < 0 ||
            !Number.isSafeInteger(payload.expected_conversion_version) || payload.expected_conversion_version < 1 ||
            !/^[1-9]\d{0,11}$/.test(payload.case_quantity) ||
            !DECIMAL_NONNEGATIVE_MONEY.test(payload.case_unit_cost) ||
            (payload.supplier_reference !== null && payload.supplier_reference.length > 160) ||
            (payload.lot_code !== null && payload.lot_code.length > 80) ||
            (payload.expires_on !== null && !isDateOnly(payload.expires_on)) || payload.reason.length < 3 || payload.reason.length > 500) {
          throw new Error('Choose a converted ml/l product and enter whole cases, a valid total case cost, optional supplier/batch/expiry details and a reason.')
        }
        return caseReceiptSender.send(payload)
      },
      /** @param {Storage} storage */
      pendingLiquorCount(storage) { return liquorCountSender.readPending(storage) },
      /** @param {Storage} storage */
      retryLiquorCount(storage) {
        const intent = liquorCountSender.readPending(storage)
        if (!intent) throw new Error('There is no saved blind count to retry.')
        return liquorCountSender.send(storage, intent.base_payload)
      },
      /** @param {Storage} storage @param {Record<string, unknown>} input @param {string} [pin] */
      recordLiquorBlindCount(storage, input, pin) {
        const payload = {
          product_id: String(input?.product_id || ''),
          lot_id: String(input?.lot_id || ''),
          expected_product_version: Number(input?.expected_product_version),
          expected_lot_version: Number(input?.expected_lot_version),
          expected_stock_version: Number(input?.expected_stock_version),
          ...(input?.expected_conversion_version !== undefined ? {
            expected_conversion_version: Number(input.expected_conversion_version),
            counted_bottles: Number(input.counted_bottles),
            counted_pours: String(input.counted_pours ?? '').trim()
          } : { counted_quantity: String(input?.counted_quantity ?? '').trim() }),
          disposition_code: String(input?.disposition_code || ''),
          reason: String(input?.reason || '').trim()
        }
        if (!UUID.test(payload.product_id) || !UUID.test(payload.lot_id) ||
            !Number.isSafeInteger(payload.expected_product_version) || payload.expected_product_version < 1 ||
            !Number.isSafeInteger(payload.expected_lot_version) || payload.expected_lot_version < 1 ||
            !Number.isSafeInteger(payload.expected_stock_version) || payload.expected_stock_version < 0 ||
            ('counted_bottles' in payload
              ? (!Number.isSafeInteger(payload.expected_conversion_version) || payload.expected_conversion_version < 1 ||
                !Number.isSafeInteger(payload.counted_bottles) || payload.counted_bottles < 0 ||
                !DECIMAL_QUANTITY.test(payload.counted_pours))
              : !DECIMAL_QUANTITY.test(payload.counted_quantity)) ||
            !['waste', 'comp', 'unexplained'].includes(payload.disposition_code) ||
            payload.reason.length < 1 || payload.reason.length > 500) {
          throw new Error('Refresh the lot and enter a valid non-negative quantity, disposition and reason before submitting the blind count.')
        }
        return liquorCountSender.send(storage, payload, pin)
      },
      /** @param {string} [from] @param {string} [to] */
      async getLiquorCountHistory(from, to) {
        const result = await read('reports.liquor_count_variance', { ...(from ? { from } : {}), ...(to ? { to } : {}) })
        const rows = result.rows.map((row) => {
          const expectedMicros = stockMicros(row.expected_quantity)
          const countedMicros = stockMicros(row.counted_quantity)
          const varianceMicros = stockMicros(row.variance_quantity)
          let conversionSnapshotValid = row.conversion_version === null && row.counted_bottles === null && row.counted_pours === null &&
            row.base_per_bottle_snapshot === null && row.bottles_per_case_snapshot === null && row.base_per_pour_snapshot === null
          if (isSafeInteger(row.conversion_version) && row.conversion_version > 0) {
            const bottleInput = stockMicros(row.counted_bottles)
            const pourInput = stockMicros(row.counted_pours)
            const bottleSize = stockMicros(row.base_per_bottle_snapshot)
            const pourSize = stockMicros(row.base_per_pour_snapshot)
            const bottleProduct = bottleInput !== null && bottleSize !== null ? bottleInput * bottleSize : null
            const pourProduct = pourInput !== null && pourSize !== null ? pourInput * pourSize : null
            conversionSnapshotValid = bottleInput !== null && bottleInput >= 0n && bottleInput % 1000000n === 0n &&
              pourInput !== null && pourInput >= 0n && bottleSize !== null && bottleSize > 0n &&
              pourSize !== null && pourSize > 0n && isSafeInteger(row.bottles_per_case_snapshot) && row.bottles_per_case_snapshot > 0 &&
              bottleProduct !== null && pourProduct !== null && bottleProduct % 1000000n === 0n && pourProduct % 1000000n === 0n &&
              bottleProduct / 1000000n + pourProduct / 1000000n === countedMicros
          }
          if (!UUID.test(String(row.id || '')) || !UUID.test(String(row.product_id || '')) ||
              !UUID.test(String(row.lot_id || '')) || !UUID.test(String(row.operation_id || '')) ||
              !DECIMAL_SEQUENCE.test(String(row.commit_sequence ?? '')) || BigInt(String(row.commit_sequence)) < 1n ||
              BigInt(String(row.commit_sequence)) > BigInt(result.watermark) ||
              !isDateOnly(String(row.business_date || '')) || typeof row.cost_complete !== 'boolean' ||
              !Number.isSafeInteger(row.product_version) || row.product_version < 1 ||
              typeof row.source_kind !== 'string' ||
              (row.origin_reason !== null && typeof row.origin_reason !== 'string') ||
              (row.origin_reference !== null && typeof row.origin_reference !== 'string') ||
              !DECIMAL_STOCK.test(String(row.expected_quantity ?? '')) || expectedMicros === null || expectedMicros < 0n ||
              !DECIMAL_QUANTITY.test(String(row.counted_quantity ?? '')) ||
              !conversionSnapshotValid ||
              countedMicros === null || !DECIMAL_STOCK.test(String(row.variance_quantity ?? '')) || varianceMicros === null ||
              varianceMicros !== countedMicros - expectedMicros || !Array.isArray(row.movement_breakdown) ||
              !row.movement_breakdown.every((movement) => isObjectRecord(movement) &&
                UUID.test(String(movement.operation_id || '')) && DECIMAL_SEQUENCE.test(String(movement.commit_sequence ?? '')) &&
                BigInt(String(movement.commit_sequence)) >= 1n && BigInt(String(movement.commit_sequence)) <= BigInt(result.watermark) &&
                typeof movement.operation_command === 'string' &&
                ['comp', 'sale', 'return', 'transfer', 'count_adjustment', 'waste', 'other'].includes(movement.movement_class) &&
                typeof movement.reason === 'string' && DECIMAL_STOCK.test(String(movement.quantity ?? '')) &&
                (movement.reference === null || typeof movement.reference === 'string') &&
                (movement.sale_id === null || UUID.test(String(movement.sale_id))) &&
                (movement.receipt_number === null || typeof movement.receipt_number === 'string') &&
                Array.isArray(movement.sale_lines) && movement.sale_lines.every((line) => line && typeof line === 'object' &&
                  !Array.isArray(line) && UUID.test(String(line.sale_line_id || '')) && UUID.test(String(line.product_id || '')) &&
                  typeof line.name === 'string' && DECIMAL_QUANTITY.test(String(line.quantity ?? '')) &&
                  (line.gross_discount === null || DECIMAL_MONEY.test(String(line.gross_discount)))) &&
                (movement.comp === null || (movement.comp && typeof movement.comp === 'object' && !Array.isArray(movement.comp) &&
                  UUID.test(String(movement.comp.comp_id || '')) && UUID.test(String(movement.comp.sale_line_id || '')) &&
                  UUID.test(String(movement.comp.product_id || '')) && typeof movement.comp.reason === 'string' &&
                  DECIMAL_NONNEGATIVE_MONEY.test(String(movement.comp.menu_value_discount ?? '')) &&
                  UUID.test(String(movement.comp.approved_by_staff_id || '')) && typeof movement.comp.approved_by_name === 'string' &&
                  movement.comp.tax_removed === true)) &&
                ['opening_unknown', 'receipt', 'allocate', 'waste', 'transfer_in', 'return_restore', 'return_quarantine', 'other_positive'].includes(movement.event_kind) &&
                (movement.linked_lot_id === null || UUID.test(String(movement.linked_lot_id))) &&
                (movement.event_lot_id === undefined || UUID.test(String(movement.event_lot_id))) &&
                (movement.event_lot_code === undefined || movement.event_lot_code === null || typeof movement.event_lot_code === 'string') &&
                (movement.frozen_cost === null || DECIMAL_NONNEGATIVE_MONEY.test(String(movement.frozen_cost))))) {
            throw new Error('The blind count report returned incomplete or malformed local evidence. Refresh before relying on it.')
          }
          if (row.cost_complete && !DECIMAL_NONNEGATIVE_MONEY.test(String(row.variance_value ?? ''))) {
            throw new Error('The blind count cost evidence is malformed. Refresh before relying on it.')
          }
          if (row.cost_complete && !DECIMAL_UNIT_COST.test(String(row.unit_cost ?? ''))) {
            throw new Error('The blind count frozen unit cost is malformed. Refresh before relying on it.')
          }
          if (!row.cost_complete && (row.variance_value !== null || row.unit_cost !== null)) {
            throw new Error('The blind count report presents a cost despite incomplete frozen-cost evidence. Stop and refresh.')
          }
          return row
        })
        return { rows, business_date: result.business_date, complete: true, snapshot_watermark: result.watermark }
      },
      /** @param {string} from @param {string} to */
      async getLiquorSalesLossReconciliation(from, to) {
        if (!isDateOnly(from) || !isDateOnly(to) || to < from) throw new Error('Choose a valid recipe variance date range.')
        const [result, lossResult] = await Promise.all([
          read('reports.recipe_variance', { from, to }),
          read('reports.preparation_loss', { from, to })
        ])
        if (result.watermark !== lossResult.watermark) throw new Error('Stock changed while the sales and preparation-loss evidence was loading. Refresh before comparing it with counts.')
        const rows = result.rows.map((row) => {
          const hasExpected = row.theoretical_quantity !== null && row.theoretical_quantity !== undefined
          if (!UUID.test(String(row.product_id || '')) || typeof row.inventory_item_name !== 'string' ||
              typeof row.unit !== 'string' || row.recipe_basis !== 'sale_time_snapshot' ||
              typeof row.cost_complete !== 'boolean' || !['unverified', 'ok', 'watch', 'high', 'critical'].includes(row.severity) ||
              (hasExpected && !DECIMAL_STOCK.test(String(row.theoretical_quantity))) ||
              !DECIMAL_STOCK.test(String(row.actual_quantity ?? '')) || !DECIMAL_STOCK.test(String(row.variance_quantity ?? '')) ||
              !Array.isArray(row.linked_recipes) || !row.linked_recipes.every((recipe) => recipe && typeof recipe === 'object' &&
                !Array.isArray(recipe) && typeof recipe.recipe_name === 'string') ||
              !validRecipeLotAttribution(row.lot_attribution, String(row.product_id || ''), from, to)) {
            throw new Error('The recipe and sales report returned incomplete or malformed local evidence. Refresh before relying on it.')
          }
          if (row.cost_complete && !DECIMAL_MONEY.test(String(row.variance_value ?? ''))) {
            throw new Error('The recipe and sales frozen-cost evidence is malformed. Refresh before relying on it.')
          }
          if (!row.cost_complete && row.variance_value !== null) {
            throw new Error('The recipe and sales report presents a cost despite incomplete frozen-cost evidence. Stop and refresh.')
          }
          return row
        })
        const preparation_losses = lossResult.rows.map((row) => {
          if (!isDateOnly(String(row.business_date || '')) || typeof row.item_names !== 'string' ||
              typeof row.reason !== 'string' || typeof row.cost_complete !== 'boolean' ||
              (row.cost_complete && !DECIMAL_NONNEGATIVE_MONEY.test(String(row.preparation_loss_cost ?? ''))) ||
              (!row.cost_complete && row.preparation_loss_cost !== null)) {
            throw new Error('The preparation-loss report returned incomplete or malformed frozen-cost evidence. Refresh before relying on it.')
          }
          return row
        })
        return { rows, preparation_losses, complete: true, snapshot_watermark: result.watermark }
      },
      /** @param {string} from @param {string} to */
      async getStockValuationReport(from, to) {
        // client.js validates the query envelope metadata and scope. The SQL
        // projection in reports.stock supplies the nested period and totals;
        // those values remain expected data and retain the existing checks and coercions below.
        const result = /** @type {LocalStockQueryReplyExpectedView} */ (await bridge.query('reports.stock', { from, to }))
        const scope = result?.scope
        const dataValue = result?.data
        const snapshotWatermark = result?.snapshot_watermark
        if (result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0 ||
            !isSafeInteger(snapshotWatermark) || snapshotWatermark < 0 ||
            !isObjectRecord(scope) || scope.business_id !== expected.business_id || scope.outlet_id !== expected.outlet_id ||
            scope.actor_staff_id !== expected.actor_staff_id || !isObjectRecord(dataValue) ||
            !isObjectValue(dataValue.period) || !dataValue.valuation_totals) {
          throw new Error('The local stock valuation report is incomplete, has missing costs, or belongs to another Bar session.')
        }
        const reportData = /** @type {RestaurantStockValuationDataExpectedView} */ (dataValue)
        if (String(reportData.period.from || '') !== String(from) || String(reportData.period.to || '') !== String(to)) {
          throw new Error('The local stock valuation report covers a different period. Refresh before relying on it.')
        }
        return {
          complete: true,
          snapshot_watermark: snapshotWatermark,
          as_of: result.as_of || null,
          period: { from: reportData.period.from, to: reportData.period.to },
          valued_amount: String(reportData.valuation_totals.valued_amount ?? '0'),
          valued_products: Number(reportData.valuation_totals.valued_products ?? 0),
          missing_cost_products: Number(reportData.valuation_totals.missing_cost_products ?? 0)
        }
      },
      async getPurchasingSnapshot() {
        const [supplierResult, orderResult, stockResult] = await Promise.all([
          read('suppliers.list'), read('purchase_orders.list'), read('stock.list')
        ])
        if (new Set([supplierResult.watermark, orderResult.watermark, stockResult.watermark]).size !== 1) {
          throw new Error('Local purchasing records changed while loading. Refresh before relying on them.')
        }
        const details = await Promise.all(orderResult.rows.map(async (row) => {
          const orderId = String(row.purchase_order_id || '')
          if (!UUID.test(orderId)) throw new Error('The local purchase order list contains an invalid order identity.')
          // The query adapter validates the envelope; the purchase-order SQL
          // projection is still expected data until the checks below and the
          // per-line checks later in this method have run.
          const detail = /** @type {LocalStockQueryReplyExpectedView} */ (await bridge.query('purchase_order.get', { purchase_order_id: orderId }))
          const detailScope = detail?.scope
          const detailData = detail?.data
          if (detail?.complete !== true || detail.unavailable?.length || !detailData || Array.isArray(detailData) ||
              detail.snapshot_watermark !== orderResult.watermark || !isObjectRecord(detailScope) ||
              detailScope.business_id !== expected.business_id || detailScope.outlet_id !== expected.outlet_id || detailScope.actor_staff_id !== expected.actor_staff_id ||
              !isObjectRecord(detailData) || String(detailData.purchase_order_id || '') !== orderId || !isSafeInteger(detailData.version) || detailData.version < 1) {
            throw new Error('Purchasing records changed or are incomplete while loading order details. Refresh before relying on them.')
          }
          return /** @type {RestaurantPurchaseOrderDetailExpectedView} */ (detailData)
        }))
        const supplierRows = supplierResult.rows.map(row => {
          const id = String(row.supplier_id || '')
          if (!UUID.test(id) || typeof row.name !== 'string' || !row.name.trim() || !Number.isSafeInteger(row.version) ||
              row.version < 1 || typeof row.active !== 'boolean') throw new Error('The local supplier list contains incomplete supplier data.')
          return {
            id, name: row.name, contact_person: row.contact_name || null,
            phone: row.phone || null, email: row.email || null, address: row.address || null,
            payment_terms: null, version: row.version, is_active: row.active
          }
        })
        const suppliers = new Map(supplierRows.map(row => [row.id, row]))
        const orders = details.map(detail => {
          const supplierId = String(detail.supplier?.supplier_id || '')
          if (!UUID.test(supplierId) || !['ordered', 'partially_received', 'received', 'cancelled'].includes(detail.status) || !Array.isArray(detail.lines)) {
            throw new Error('A local purchase order has incomplete supplier, state or line details.')
          }
          const supplier = suppliers.get(supplierId)
          const status = detail.status === 'ordered' ? 'approved' : detail.status
          return {
            id: String(detail.purchase_order_id), supplier_id: supplierId, stock_location_id: expected.outlet_id,
            stock_location_name: 'This Bar outlet', status, order_date: detail.ordered_on,
            version: Number(detail.version),
            expected_delivery: detail.expected_on || null, notes: detail.notes || null, total: detail.total,
            created_at: detail.created_at || null, updated_at: detail.updated_at || null,
            supplier_name: supplier?.name || detail.supplier?.name || 'Supplier',
            supplier: supplier ? { name: supplier.name, contact_person: supplier.contact_person, phone: supplier.phone, email: supplier.email } : null,
            items: detail.lines.map(line => {
              if (!UUID.test(String(line.purchase_order_line_id || '')) || !UUID.test(String(line.product_id || '')) ||
                  !Number.isFinite(Number(line.quantity_ordered)) || Number(line.quantity_ordered) <= 0 ||
                  !Number.isFinite(Number(line.quantity_received)) || !Number.isFinite(Number(line.quantity_remaining)) ||
                  !Number.isFinite(Number(line.unit_cost)) || !Number.isFinite(Number(line.line_total))) {
                throw new Error('A local purchase-order line contains incomplete quantity or cost data.')
              }
              return {
                id: String(line.purchase_order_line_id), inventory_item_id: String(line.product_id),
                description: String(line.name_snapshot || 'Inventory item'), quantity: line.quantity_ordered,
                quantity_received: line.quantity_received, quantity_remaining: line.quantity_remaining,
                unit_cost: line.unit_cost, total: line.line_total, unit: 'unit'
              }
            })
          }
        })
        const inventoryItems = stockResult.rows.filter(row => row.track_stock === true && row.active === true).map(row => ({
          id: String(row.product_id), name: String(row.name || ''), unit: row.unit || 'unit',
          latest_unit_cost: row.unit_cost ?? null, unit_cost: row.unit_cost ?? null
        }))
        return { suppliers: supplierRows, orders, inventoryItems, complete: true, snapshot_watermark: orderResult.watermark }
      },
      async getPurchaseSuggestionsSnapshot() {
        const [stockResult, supplierResult, preferenceResult] = await Promise.all([
          read('stock.list'), read('suppliers.list', { include_inactive: true }), read('supplier_items.list')
        ])
        if (new Set([stockResult.watermark, supplierResult.watermark, preferenceResult.watermark]).size !== 1) {
          throw new Error('Local stock, supplier and preference records changed while loading. Refresh before relying on suggestions.')
        }
        const suppliers = supplierResult.rows.map(row => {
          const id = String(row.supplier_id || '')
          if (!UUID.test(id) || typeof row.name !== 'string' || !row.name.trim() || !Number.isSafeInteger(row.version) ||
              row.version < 1 || typeof row.active !== 'boolean') throw new Error('The local supplier list contains incomplete supplier data.')
          return { id, name: row.name, version: row.version, is_active: row.active }
        })
        const suppliersById = new Map(suppliers.map(row => [row.id, row]))
        const preferencesByProduct = new Map(preferenceResult.rows.map(row => {
          const productId = String(row.product_id || '')
          const supplierId = String(row.supplier_id || '')
          const supplier = suppliersById.get(supplierId)
          if (!UUID.test(productId) || !UUID.test(supplierId) || !supplier ||
              !Number.isSafeInteger(row.version) || row.version < 1 ||
              !Number.isSafeInteger(row.product_version) || row.product_version < 1 ||
              !Number.isSafeInteger(row.supplier_version) || row.supplier_version < 1 ||
              row.supplier_version !== supplier.version || row.supplier_active !== supplier.is_active ||
              (row.last_unit_cost != null && !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(String(row.last_unit_cost)))) {
            throw new Error('The local preferred-supplier list is incomplete or inconsistent. Refresh before ordering.')
          }
          return [productId, {
            supplier_id: supplierId, supplier_name: String(row.supplier_name || supplier.name),
            supplier_active: row.supplier_active, supplier_version: row.supplier_version,
            product_version: row.product_version, supplier_item_version: row.version,
            last_unit_cost: row.last_unit_cost ?? null
          }]
        }))
        // W04: pure classifier — malformed identity/quantity still fails
        // closed for the whole snapshot; supplier/cost/version defects and
        // at-threshold watch rows classify per-row instead of throwing.
        const classified = classifySuggestions(stockResult.rows, (productId) => preferencesByProduct.get(productId) || null)
        if (classified.malformedCount > 0) {
          throw new Error('The local stock list contains an invalid quantity or item identity. Refresh before ordering.')
        }
        const suggestions = classified.suggestions
        return { suggestions, suppliers: suppliers.filter(row => row.is_active), complete: true, snapshot_watermark: stockResult.watermark }
      },
      // W11: read the complete quantity-only snapshot. Never combine pages
      // from different revisions, operators, or business dates.
      async getReplenishmentSnapshot(horizonDays = 14) {
        const horizon = Number.isSafeInteger(horizonDays) ? Math.min(90, Math.max(1, horizonDays)) : 14
        const rows = []
        const productIds = new Set()
        const cursors = new Set()
        let cursor = null
        let signature = null
        for (let page = 0; page < 1000; page += 1) {
          const result = await bridge.query('stock.replenishment', { horizon_days: horizon, limit: 500, ...(cursor ? { cursor } : {}) })
          const data = result?.data
          if (result?.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
            || !Number.isSafeInteger(result.snapshot_watermark) || typeof result.pagination?.has_more !== 'boolean'
            || result.scope?.business_id !== expected.business_id || result.scope?.outlet_id !== expected.outlet_id
            || result.scope?.actor_staff_id !== expected.actor_staff_id
            || !isObjectRecord(data) || !Array.isArray(data.rows)
            || !Number.isSafeInteger(data.trading_days) || data.trading_days < 0
            || data.horizon_days !== horizon
            || !['known', 'unknown'].includes(data.inbound_state)
            || !isDateOnly(data.window_start) || !isDateOnly(data.window_end) || !isDateOnly(data.as_of_date)) {
            throw new Error('The replenishment snapshot is incomplete or outside this outlet. Refresh before planning.')
          }
          const currentSignature = JSON.stringify([result.snapshot_watermark, result.scope, data.trading_days,
            data.horizon_days, data.inbound_state, data.window_start, data.window_end, data.as_of_date])
          if (signature !== null && signature !== currentSignature) {
            throw new Error('Stock changed while loading the replenishment snapshot. Refresh before planning.')
          }
          signature = currentSignature
          for (const row of data.rows) {
            if (!isObjectRecord(row) || !UUID.test(String(row.product_id || ''))
              || productIds.has(row.product_id)
              || stockMicros(row.on_hand) === null || stockMicros(row.net_demand_units) === null
              || stockMicros(row.inbound_confirmed_units) === null
              || !Number.isSafeInteger(row.positive_demand_days) || row.positive_demand_days < 0) {
              throw new Error('The replenishment snapshot contains an invalid product row. Refresh before planning.')
            }
            productIds.add(row.product_id)
            rows.push(row)
          }
          if (result.pagination.has_more) {
            const next = result.pagination.next_cursor
            if (typeof next !== 'string' || !UUID.test(next) || cursors.has(next) || data.rows.length === 0
              || next !== data.rows[data.rows.length - 1].product_id) {
              throw new Error('The replenishment snapshot could not finish loading. Refresh before planning.')
            }
            cursors.add(next)
            cursor = next
            continue
          }
          return {
            rows,
            tradingDays: data.trading_days,
            windowStart: data.window_start,
            windowEnd: data.window_end,
            horizonDays: data.horizon_days,
            inboundState: data.inbound_state,
            businessDate: data.as_of_date,
            snapshot_watermark: result.snapshot_watermark
          }
        }
        throw new Error('The replenishment snapshot exceeds the safe loading limit. Use a scoped export.')
      },
      // Reconcile the aggregate against the scoped base-unit balance and every
      // lot. The aggregate alone cannot identify expired sale-eligible stock.
      async getPlanningBalances(snapshot) {
        const [stock, lots, orders] = await Promise.all([
          read('stock.list'), read('stock.lot_balances'), read('purchase_orders.list')
        ])
        if (stock.watermark !== snapshot.snapshot_watermark || lots.watermark !== snapshot.snapshot_watermark
          || orders.watermark !== snapshot.snapshot_watermark
          || (lots.business_date && lots.business_date !== snapshot.businessDate)) {
          throw new Error('Stock changed while loading planning evidence. Refresh before planning.')
        }
        const open = orders.rows.filter(row => ['ordered', 'partially_received'].includes(String(row.status)))
        if (orders.rows.some(row => !['ordered', 'partially_received', 'received', 'cancelled', 'draft'].includes(String(row.status)))
          || open.length > 200) throw new Error('Open purchase order coverage cannot be verified for planning.')
        const details = []
        for (let i = 0; i < open.length; i += 8) {
          const batch = await Promise.all(open.slice(i, i + 8).map(async (row) => {
            const id = String(row.purchase_order_id || '')
            if (!UUID.test(id)) throw new Error('An open purchase order has an invalid identity.')
            const reply = await bridge.query('purchase_order.get', { purchase_order_id: id })
            const detail = reply?.data
            if (reply?.complete !== true || !Array.isArray(reply.unavailable) || reply.unavailable.length
              || reply.snapshot_watermark !== snapshot.snapshot_watermark || reply.scope?.business_id !== expected.business_id
              || reply.scope?.outlet_id !== expected.outlet_id || reply.scope?.actor_staff_id !== expected.actor_staff_id
              || !isObjectRecord(detail) || detail.purchase_order_id !== id || detail.version !== row.version
              || detail.status !== row.status || !Array.isArray(detail.lines)) {
              throw new Error('Purchase orders changed while loading planning evidence. Refresh before planning.')
            }
            return detail
          }))
          details.push(...batch)
        }
        return buildPlanningBalances({ stockRows: stock.rows, lotRows: lots.rows,
          orderRows: details, replenishmentRows: snapshot.rows, businessDate: snapshot.businessDate,
          horizonDays: snapshot.horizonDays, inboundState: snapshot.inboundState })
      }
    }
  }
}
