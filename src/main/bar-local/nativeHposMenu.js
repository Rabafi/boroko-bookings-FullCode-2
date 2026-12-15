// @ts-check
import { localBarCatalogueSnapshotProof } from '../../shared/barLocalCatalogueSnapshot.js'

/** Query result shape after the client validator has checked the envelope and
 * scope metadata. Query payload contents remain untrusted and are narrowed by
 * the adapter's existing guards.
 * @typedef {{complete: boolean, unavailable: unknown[], snapshot_watermark: number, scope: {business_id: string|null, outlet_id: string|null, actor_staff_id: string, device_id: string, role: string}, pagination: {has_more: boolean, next_cursor?: string|null}, data: Record<string, unknown>|unknown[]|null}} NativeMenuQueryExpectedData
 */
/** Fields consumed from each product in the `menu.modifiers` query payload.
 * The query validator does not validate these payload rows; this expected-data
 * view follows the query producer's product projection and keeps recipe lines
 * unknown until the adapter's existing array/object guard filters them.
 * @typedef {{product_id: unknown, recipe_lines?: unknown, [field: string]: unknown}} NativeMenuModifierProductExpectedData
 */
/** Successful command result variants returned by the client and its Electron
 * unknown-outcome fallback. The payload and error details remain expected data.
 * @typedef {{ok: true, outcome: 'committed_local', replayed: boolean, from_journal?: true, receipt: Record<string, unknown>, result: Record<string, unknown>|null, operation_id?: string|null, error?: unknown}|{ok: false, outcome: 'refused', replayed?: boolean, from_journal?: true, operation_id?: string|null, error: {code: string, message: string, retry_same_operation: false, requires_manager?: boolean}}|{ok: false, outcome: 'unknown', operation_id: string|null, error: {code: string, message: string, retry_same_operation: true}}} NativeMenuCommandExpectedData
 */
/** The runtime returns generic JSON records; named views below describe only
 * fields this adapter reads and do not validate service data.
 * @typedef {{query(name: string, filters?: Record<string, unknown>): Promise<Record<string, unknown>>, command(request: Record<string, unknown>): Promise<Record<string, unknown>>, retryOperation(id: string): Promise<Record<string, unknown>>}} NativeMenuRuntime
 */

/** @param {unknown} row @returns {row is Record<string, unknown>} */
function isObjectRow(row) { return Boolean(row) && typeof row === 'object' }

/** @param {unknown} value @returns {Record<string, unknown>[]} */
function records(value) { return Array.isArray(value) ? value.filter(isObjectRow) : [] }

/** @param {Record<string, unknown>} payload @param {string[]} fields */
function normalizeDecimalNumberFields(payload, fields) {
  for (const field of fields) {
    if (typeof payload[field] === 'number' && Number.isFinite(payload[field])) payload[field] = String(payload[field])
  }
}

/** @param {NativeMenuRuntime} runtime @param {string} name @param {Record<string, unknown>} [filters] */
async function collectQuery(runtime, name, filters = {}) {
  /** @type {Record<string, unknown>[]} */
  const rows = []
  let cursor
  let proof
  for (let page = 0; page < 200; page += 1) {
    const result = /** @type {NativeMenuQueryExpectedData} */ (await runtime.query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) }))
    if (result?.complete !== true || result?.unavailable?.length) throw new Error('The local Bar read was incomplete. Refresh before changing products or stock.')
    const currentProof = localBarCatalogueSnapshotProof(result)
    if (proof !== undefined && proof !== currentProof) throw new Error('The Bar data changed during the read. Refresh the screen before continuing.')
    proof = currentProof
    rows.push(...records(result.data))
    if (result.pagination?.has_more !== true) return { rows, proof, scope: result.scope }
    const next = result.pagination?.next_cursor
    if (typeof next !== 'string' || !next || next === cursor) throw new Error('The local Bar returned an invalid page cursor. Refresh before continuing.')
    cursor = next
  }
  throw new Error('The local Bar product list is too large to verify in one read. Narrow the list before continuing.')
}

/** @param {Record<string, unknown>} row */
function menuRow(row) {
  const pack = Number(row.template_pack_size) || null
  return {
    id: String(row.product_id), sku: String(row.sku || ''), name: String(row.name || ''), category: String(row.category || ''), price: row.price,
    tax_rate: row.tax_rate,
    barcode: row.barcode || row.pack_barcode || null, inventory_item_id: row.inventory_item_id || null,
    depletion_qty: row.depletion_qty, stock_method: row.inventory_item_id ? 'direct' : row.has_recipe === true ? 'recipe' : 'non_stock',
    is_available: row.available === true, available: row.available === true,
    archived_at: row.product_active === true ? null : row.product_active === false ? 'archived' : null,
    track_stock: row.track_stock === true, availability_version: Number(row.availability_version) || 0,
    product_version: Number(row.product_version) || 1, updated_at: String(Number(row.product_version) || 1),
    kitchen_station_id: typeof row.kitchen_station_id === 'string' ? row.kitchen_station_id : null,
    kitchen_station_name: typeof row.kitchen_station_name === 'string' ? row.kitchen_station_name : null,
    kitchen_station_enabled: row.kitchen_station_enabled === true,
    prep_route_version: Number.isSafeInteger(row.prep_route_version) ? row.prep_route_version : null,
    stock_quantity: row.stock_quantity, stock_version: Number(row.stock_version) || 0,
    unit: row.unit || 'unit', reorder_level: row.reorder_level ?? 0,
    latest_unit_cost: row.unit_cost ?? 0, selling_price: row.selling_price ?? row.price,
    template_kind: pack ? 'bar_pack' : null, template_pack_size: pack,
    template_parent_product_id: row.template_parent_product_id || null, outlet_id: null
  }
}

/** @param {NativeMenuRuntime} runtime @param {'menu'|'stock'|'modifiers'|'outlets'} kind */
export async function readNativeHposMenu(runtime, kind) {
  if (kind === 'menu') {
    const result = await collectQuery(runtime, 'menu.availability', { include_inactive: true })
    return { rows: result.rows.map(menuRow), complete: true, snapshot: result.proof }
  }
  if (kind === 'stock') {
    const result = await collectQuery(runtime, 'stock.list')
    const rows = result.rows.filter((row) => row.track_stock === true).map((row) => ({
      id: String(row.product_id), name: String(row.name || ''), category: String(row.category || ''),
      barcode: row.barcode || null, unit: row.unit || 'unit', current_stock: row.quantity ?? 0,
      is_active: row.active === true, track_stock: true, reorder_level: row.reorder_level ?? 0,
      latest_unit_cost: row.unit_cost ?? 0, selling_price: row.selling_price ?? 0,
      product_version: Number(row.product_version) || 1, stock_version: Number(row.version) || 0,
      updated_at: String(Number(row.version) || 0), outlet_id: result.scope.outlet_id
    })).sort((a, b) => a.name.localeCompare(b.name))
    return { rows, complete: true, snapshot: result.proof }
  }
  if (kind === 'modifiers') {
    const [rawResult, menu] = await Promise.all([
      runtime.query('menu.modifiers', {}), collectQuery(runtime, 'menu.availability', { include_inactive: true })
    ])
    const result = /** @type {NativeMenuQueryExpectedData} */ (rawResult)
    if (result?.complete !== true || result?.unavailable?.length || !Array.isArray(menu?.rows)) throw new Error('Modifier and recipe settings could not be verified locally.')
    const modifierProof = localBarCatalogueSnapshotProof(result)
    if (modifierProof !== menu.proof) throw new Error('The local modifier and product snapshots changed during the read. Refresh before editing.')
    const data = result.data && typeof result.data === 'object'
      ? /** @type {Record<string, unknown>} */ (result.data)
      : {}
    const products = /** @type {NativeMenuModifierProductExpectedData[]} */ (records(data.products))
    const config = {
      groups: records(data.groups),
      products: products.map((product) => ({
        ...product,
        stock_linked: menu.rows.some((row) => row.product_id === product.product_id && Boolean(row.inventory_item_id))
      })),
      promotions: records(data.promotions)
    }
    return {
      groups: records(data.groups).map((group) => ({ ...group, id: group.modifier_group_id, applies_to_categories: [],
        options: records(group.options).map((option) => ({ ...option, id: option.modifier_option_id })) })),
      recipes: config.products.filter((product) => product.stock_linked !== true).map((product) => ({ menu_item_id: product.product_id,
        ingredients: records(product.recipe_lines).map((line) => ({ ...line, product_id: line.ingredient_product_id })) })),
      config,
      snapshot: menu.proof,
      complete: true
    }
  }
  if (kind === 'outlets') {
    const result = /** @type {NativeMenuQueryExpectedData} */ (await runtime.query('bootstrap', {}))
    const data = result?.data && typeof result.data === 'object'
      ? /** @type {Record<string, unknown>} */ (result.data)
      : {}
    const outlet = data.outlet && typeof data.outlet === 'object' ? data.outlet : null
    return { rows: outlet ? [{ ...outlet, is_active: true, type: 'beverage' }] : [], complete: true }
  }
  throw new TypeError('This local Bar native-menu read is not supported.')
}

/** @param {Record<string, unknown>|null|undefined} outcome @param {string} expectedOperationId */
function wizardResult(outcome, expectedOperationId) {
  // This expected response view documents the existing command consumer; the
  // service result remains unvalidated and all leaves stay unknown.
  const expectedOutcome = /** @type {NativeMenuCommandExpectedData|null|undefined} */ (outcome)
  if (expectedOutcome?.outcome === 'committed_local') {
    const receipt = expectedOutcome.receipt && typeof expectedOutcome.receipt === 'object'
      ? /** @type {Record<string, unknown>} */ (expectedOutcome.receipt)
      : null
    const receiptVerified = Boolean(receipt
      && receipt.operation_id === expectedOperationId
      && typeof receipt.authority_id === 'string' && receipt.authority_id.length > 0
      && typeof receipt.authority_epoch === 'number' && Number.isSafeInteger(receipt.authority_epoch)
      && typeof receipt.commit_sequence === 'number' && Number.isSafeInteger(receipt.commit_sequence))
    if (!receiptVerified) {
      return {
        success: false,
        outcome: 'unknown',
        operation_key: expectedOperationId,
        receipt: receipt || null,
        code: 'LOCAL_OUTCOME_UNKNOWN',
        error: 'The operation response did not include its exact verified local receipt. Resolve this same operation before trying another change.'
      }
    }
    const result = expectedOutcome.result && typeof expectedOutcome.result === 'object'
      ? /** @type {Record<string, unknown>} */ (expectedOutcome.result)
      : {}
    return { success: true, id: result.menu_item_id || result.product_id, menu_item_id: result.menu_item_id, inventory_item_id: result.inventory_item_id, publication: 'published', outcome: expectedOutcome.outcome, operation_key: expectedOperationId, receipt, result }
  }
  const error = expectedOutcome?.error && typeof expectedOutcome.error === 'object'
    ? /** @type {Record<string, unknown>} */ (expectedOutcome.error)
    : {}
  const unknown = expectedOutcome?.outcome === 'unknown'
  return {
    success: false,
    outcome: unknown ? 'unknown' : (typeof expectedOutcome?.outcome === 'string' ? expectedOutcome.outcome : 'refused'),
    operation_key: expectedOperationId,
    code: typeof error.code === 'string' ? error.code : (unknown ? 'LOCAL_OUTCOME_UNKNOWN' : 'LOCAL_COMMAND_REFUSED'),
    error: typeof error.message === 'string' ? error.message : (unknown ? 'The local result is unknown. Retry this same operation before making another change.' : 'The local service refused this product change. Nothing was committed.')
  }
}

/**
 * Structured pre-dispatch refusals for the wizard edge. A definite rejection
 * BEFORE anything was journaled (canonical payload validation) or a definite
 * "no saved intent" answer is returned in the wizard result shape instead of
 * being rethrown and re-derived from message text in the renderer. Genuine
 * unknown outcomes (outcomeUnknown) and every other failure still throw, so
 * the IPC boundary keeps them explicitly ambiguous.
 * @param {unknown} error @param {string} operationId
 */
function structuredWizardRefusal(error, operationId) {
  if (!error || typeof error !== 'object') return null
  if (/** @type {{outcomeUnknown?: unknown}} */ (error).outcomeUnknown === true) return null
  const code = typeof (/** @type {{code?: unknown}} */ (error)).code === 'string' ? String((/** @type {{code: string}} */ (error)).code) : ''
  if (code !== 'VALIDATION_FAILED' && code !== 'OPERATION_NOT_FOUND') return null
  const message = typeof (/** @type {{message?: unknown}} */ (error)).message === 'string' && String((/** @type {{message: string}} */ (error)).message)
    ? String((/** @type {{message: string}} */ (error)).message)
    : 'The local service refused this product change. Nothing was committed.'
  const field = message.match(/\$\.payload\.([A-Za-z0-9_]+)/)?.[1] || null
  return {
    success: false,
    outcome: 'refused',
    operation_key: operationId,
    code,
    ...(field ? { field } : {}),
    error: message,
  }
}

/**
 * Narrow compatibility adapter for the original HposProductWizard. The old
 * renderer command never reaches its cloud IPC handler in local Bar mode.
 * @param {NativeMenuRuntime} runtime
 * @param {Record<string, unknown>} request
 */
export async function saveNativeHposBarProduct(runtime, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new TypeError('A Bar product save request is required.')
  const operationId = String(request.operation_key || '')
  if (!operationId) throw new TypeError('A stable Bar product operation key is required.')
  try {
  const payload = { ...request }
  delete payload.operation_key
  if (payload.local_stock_only === true) {
    delete payload.local_stock_only
    normalizeDecimalNumberFields(payload, ['opening_stock', 'reorder_level', 'unit_cost'])
    return wizardResult(await runtime.command({ command: 'catalogue.stock_item.save', operation_id: operationId, payload }), operationId)
  }
  if (payload.local_recipe_update === true) {
    delete payload.local_recipe_update
    const recipeUpdate = {
      product_id: payload.menu_item_id, expected_version: Number(payload.expected_menu_version),
      sku: payload.sku, name: payload.name, category: payload.category, price: payload.price,
      tax_rate: payload.tax_rate, track_stock: payload.track_stock, active: payload.active
    }
    normalizeDecimalNumberFields(recipeUpdate, ['price', 'tax_rate'])
    const outcome = await runtime.command({ command: 'catalogue.upsert', operation_id: operationId, payload: recipeUpdate })
    return wizardResult(outcome, operationId)
  }
  // `catalogue.bar_product.save` permits no existing stock ID when creating
  // stock, but canonical operation hashing rejects an owned `undefined` value.
  // Normalize only that absent stock-link value; keep create/link + opening
  // stock + product fields in the same atomic operation. Linked IDs are intact.
  if (payload.inventory_item_id === undefined) payload.inventory_item_id = null
  // A new product has no route to clear. Keep optional prep-routing keys absent
  // for older local contracts; never strip explicit route removal on editing.
  if (payload.menu_item_id == null) {
    if (payload.kitchen_station_id == null || payload.kitchen_station_id === '') delete payload.kitchen_station_id
    if (payload.prep_route_version == null) delete payload.prep_route_version
  }
  // Bar Local canonical JSON rejects non-integer JS numbers. Money and
  // quantity contracts accept canonical decimal STRINGS; versions stay integers.
  normalizeDecimalNumberFields(payload, ['price', 'depletion_qty', 'opening_stock', 'reorder_level', 'unit_cost', 'selling_price'])
  payload.expected_menu_version = payload.expected_menu_version == null ? null : Number(payload.expected_menu_version)
  payload.expected_stock_version = payload.expected_stock_version == null ? null : Number(payload.expected_stock_version)
  const outcome = await runtime.command({ command: 'catalogue.bar_product.save', operation_id: operationId, payload })
  return wizardResult(outcome, operationId)
  } catch (error) {
    const refused = structuredWizardRefusal(error, operationId)
    if (refused) return refused
    throw error
  }
}

/** @param {NativeMenuRuntime} runtime @param {string} operationId */
export async function retryNativeHposBarProduct(runtime, operationId) {
  try {
    return wizardResult(await runtime.retryOperation(operationId), operationId)
  } catch (error) {
    const refused = structuredWizardRefusal(error, operationId)
    if (refused) return refused
    throw error
  }
}
