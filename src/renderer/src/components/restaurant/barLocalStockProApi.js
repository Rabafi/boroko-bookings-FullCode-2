// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const PREFIX = 'restaurant:bar-local:stockpro:'

async function completeList(bridge, name, scope, filters = {}) {
  const rows = []
  const cursors = new Set()
  let cursor = null
  let watermark = null
  let metadata = null
  let metadataInitialized = false
  for (let page = 0; page < 1000; page += 1) {
    const result = await bridge.query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
    if (result?.complete !== true || !Array.isArray(result.data) || !isRecord(result.scope)
      || result.scope.business_id !== scope.businessId || result.scope.outlet_id !== scope.outletId
      || result.scope.actor_staff_id !== scope.staffId || !Number.isSafeInteger(result.snapshot_watermark)
      || !Array.isArray(result.unavailable) || result.unavailable.length !== 0) {
      throw new Error(`Local ${name} records are incomplete or belong to another Bar session.`)
    }
    const pageMetadata = {}
    for (const field of ['unsnapshotted_sale_lines', 'preparation_loss_unvalued_lines']) {
      if (field in result) {
        if (!Number.isSafeInteger(result[field]) || result[field] < 0) throw new Error('Local report evidence is incomplete. Refresh before relying on it.')
        pageMetadata[field] = result[field]
      }
    }
    const hasMetadata = Object.keys(pageMetadata).length > 0
    const currentMetadata = hasMetadata ? pageMetadata : null
    if (metadataInitialized && JSON.stringify(metadata) !== JSON.stringify(currentMetadata)) {
      throw new Error('Local report evidence changed while the page was loading. Refresh before relying on it.')
    }
    metadata = currentMetadata
    metadataInitialized = true
    if (watermark !== null && watermark !== result.snapshot_watermark) throw new Error('Bar records changed while the page was loading. Refresh before editing.')
    watermark = result.snapshot_watermark
    if (!result.data.every(isRecord)) throw new Error(`Local ${name} returned an invalid row. No partial list was accepted.`)
    rows.push(...result.data)
    if (result.pagination?.has_more === false) return { rows, watermark, metadata }
    const next = result.pagination?.next_cursor
    if (typeof next !== 'string' || !next || cursors.has(next) || result.data.length === 0) throw new Error(`Local ${name} pagination could not be verified; no partial list was accepted.`)
    cursors.add(next)
    cursor = next
  }
  throw new Error(`Local ${name} records exceed the safe page limit.`)
}

function withCompleteMarker(rows) {
  /** @type {any} */ (rows)._source = 'server'
  /** @type {any} */ (rows)._complete = true
  return rows
}

/** @param {any} bridge @param {{businessId:string, outletId:string, staffId:string}} expectedScope */
export function createBarLocalStockProApi(bridge, expectedScope) {
  const scope = {
    businessId: String(expectedScope?.businessId || ''),
    outletId: String(expectedScope?.outletId || ''),
    staffId: String(expectedScope?.staffId || '')
  }
  if (!bridge || Object.values(scope).some((value) => !UUID.test(value))) {
    throw new Error('The signed-in Bar, outlet, or operator scope is unavailable for Stock Pro.')
  }
  const base = `${PREFIX}${scope.businessId}:${scope.outletId}:${scope.staffId}:`
  const keyFor = (kind, target) => `${base}${kind}:${target || 'new'}`
  const readIntent = (storage, key) => {
    try {
      const raw = storage?.getItem(key)
      if (raw == null || raw === '') return null
      const value = JSON.parse(raw)
      if (!isRecord(value) || typeof value.command !== 'string' || !UUID.test(String(value.operation_id || '')) || !isRecord(value.payload)) {
        throw new Error('Saved operation fields are incomplete.')
      }
      return value
    } catch {
      throw new Error('Saved Stock Pro recovery data could not be read. Stop and contact support before continuing.')
    }
  }
  const pending = (storage) => {
    if (!storage || !Number.isSafeInteger(storage.length)) return []
    const rows = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (typeof key !== 'string' || !key.startsWith(base)) continue
      const intent = readIntent(storage, key)
      if (intent) rows.push({ key, operationId: intent.operation_id, command: intent.command, payload: intent.payload })
    }
    return rows
  }
  const finish = (storage, key, result) => {
    if (result?.outcome === 'committed_local') { storage.removeItem(key); return { success: true, ...result.result, outcome: result.outcome } }
    if (result?.outcome === 'refused') { storage.removeItem(key); throw new Error(result.error?.message || 'The local Bar service refused this Stock Pro change.') }
    throw new Error('The Stock Pro result is uncertain. Retry the exact saved operation before starting another change.')
  }
  const dispatch = async (storage, key, command, payload) => {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
      throw new Error('Durable local recovery storage is unavailable. No Stock Pro change was made.')
    }
    let intent = readIntent(storage, key)
    if (intent && (intent.command !== command || JSON.stringify(intent.payload) !== JSON.stringify(payload))) {
      throw new Error('A different Stock Pro operation is unresolved. Restore its exact saved details and retry before making another change.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No Stock Pro change was made.')
    if (intent && open.some((row) => row?.operation_id === intent.operation_id)) {
      if (typeof bridge.retryOperation !== 'function') throw new Error('Local operation retry is unavailable. Keep this Stock Pro operation pending and contact support.')
      return finish(storage, key, await bridge.retryOperation(intent.operation_id))
    }
    if (!intent) {
      if (open.length) throw new Error('Resolve the existing local operation before changing Stock Pro records.')
      const operation_id = globalThis.crypto?.randomUUID?.()
      if (!UUID.test(String(operation_id || ''))) throw new Error('A stable Stock Pro operation ID could not be created. No change was made.')
      intent = { command, operation_id, payload }
      storage.setItem(key, JSON.stringify(intent))
    }
    try {
      return finish(storage, key, await bridge.command({ command: intent.command, operation_id: intent.operation_id, payload: intent.payload }))
    } catch (error) {
      if (readIntent(storage, key)) throw new Error('The Stock Pro result is uncertain. Retry the exact saved operation before starting another change.')
      throw error
    }
  }

  return {
    async loadBlindCountLots() {
      const [stock, lots, conversions] = await Promise.all([
        completeList(bridge, 'stock.list', scope, { outlet_id: scope.outletId }),
        completeList(bridge, 'stock.lot_balances', scope, { outlet_id: scope.outletId }),
        completeList(bridge, 'stock.unit_conversions', scope, { outlet_id: scope.outletId })
      ])
      if (new Set([stock.watermark, lots.watermark, conversions.watermark]).size !== 1) {
        throw new Error('Stock items, lots and bottle/pour factors changed while loading. Refresh before counting.')
      }
      const stockById = new Map(stock.rows.map((row) => [String(row.product_id || ''), row]))
      const conversionsById = new Map(conversions.rows.map((row) => [String(row.product_id || ''), row]))
      const rows = lots.rows.map((lot) => {
        const productId = String(lot.product_id || '')
        const item = stockById.get(productId)
        const conversion = conversionsById.get(productId)
        if (!item || !conversion || !UUID.test(productId) || !UUID.test(String(lot.lot_id || ''))
          || !Number.isSafeInteger(Number(item.version)) || Number(item.version) < 0
          || !Number.isSafeInteger(Number(conversion.product_version)) || Number(conversion.product_version) < 1
          || !Number.isSafeInteger(Number(lot.version)) || Number(lot.version) < 1
          || (lot.conversion_version !== null && lot.conversion_version !== undefined
            && (!Number.isSafeInteger(Number(lot.conversion_version)) || Number(lot.conversion_version) < 1))) {
          throw new Error('A lot is missing its exact product, stock, lot or conversion version. No partial count list was accepted.')
        }
        const hasBottlePour = Number(lot.conversion_version) > 0
          && Number.isFinite(Number(lot.base_per_bottle)) && Number(lot.base_per_bottle) > 0
          && Number.isFinite(Number(lot.base_per_pour)) && Number(lot.base_per_pour) > 0
        return {
          ...lot,
          id: String(lot.lot_id),
          inventory_item_name: String(lot.name || item.name || 'Stock item'),
          unit: String(conversion.base_unit || 'unit'),
          expected_product_version: Number(conversion.product_version),
          expected_stock_version: Number(item.version),
          expected_lot_version: Number(lot.version),
          expected_conversion_version: hasBottlePour ? Number(lot.conversion_version) : null,
          count_uses_bottles: hasBottlePour,
          countable: item.active === true && item.track_stock === true
            && (lot.conversion_version == null || hasBottlePour)
        }
      })
      return { rows, watermark: stock.watermark }
    },
    async countLiquor(storage, request, managerPin) {
      const payload = {
        product_id: String(request?.product_id || ''),
        lot_id: String(request?.lot_id || ''),
        expected_product_version: Number(request?.expected_product_version),
        expected_lot_version: Number(request?.expected_lot_version),
        expected_stock_version: Number(request?.expected_stock_version),
        disposition_code: String(request?.disposition_code || ''),
        reason: String(request?.reason || '').trim()
      }
      if (!UUID.test(payload.product_id) || !UUID.test(payload.lot_id)
        || !Number.isSafeInteger(payload.expected_product_version) || payload.expected_product_version < 1
        || !Number.isSafeInteger(payload.expected_lot_version) || payload.expected_lot_version < 1
        || !Number.isSafeInteger(payload.expected_stock_version) || payload.expected_stock_version < 0
        || !['waste', 'comp', 'unexplained'].includes(payload.disposition_code)
        || payload.reason.length < 1 || payload.reason.length > 500) {
        throw new Error('The saved lot, version, disposition or reason is incomplete. Refresh and review the count.')
      }
      if (request?.count_uses_bottles === true) {
        const bottles = String(request.counted_bottles ?? '')
        const pours = String(request.counted_pours ?? '')
        if (!/^(?:0|[1-9]\d*)$/.test(bottles) || !/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(pours)) {
          throw new Error('Enter whole bottles and a non-negative measured-pour count to six decimal places.')
        }
        payload.expected_conversion_version = Number(request.expected_conversion_version)
        if (!Number.isSafeInteger(payload.expected_conversion_version) || payload.expected_conversion_version < 1) {
          throw new Error('This lot’s saved bottle/pour conversion version is unavailable. Refresh before counting.')
        }
        payload.counted_bottles = bottles
        payload.counted_pours = pours
      } else {
        const quantity = String(request?.counted_quantity ?? '')
        if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(quantity)) throw new Error(`Enter a non-negative physical quantity in ${String(request?.unit || 'the saved stock unit')}, to six decimal places.`)
        payload.counted_quantity = quantity
      }
      const key = keyFor('liquor-count', payload.lot_id)
      let intent = readIntent(storage, key)
      if (intent) {
        const savedPayload = { ...intent.payload }
        delete savedPayload.approval_id
        if (intent.command !== 'stock.liquor_count' || JSON.stringify(savedPayload) !== JSON.stringify(payload)) {
          throw new Error('A different blind count is unresolved for this lot. Resolve its exact saved approval or operation before recounting.')
        }
      } else {
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No count was submitted.')
        if (open.length) throw new Error('Resolve the existing local operation before submitting a blind count.')
        const operation_id = globalThis.crypto?.randomUUID?.()
        if (!UUID.test(String(operation_id || ''))) throw new Error('A stable count operation ID could not be created. No count was submitted.')
        intent = { command: 'stock.liquor_count', operation_id, payload, phase: 'approval_required' }
        storage.setItem(key, JSON.stringify(intent))
      }
      if (!intent.payload.approval_id) {
        const pin = String(managerPin || '')
        if (!/^\d{4,12}$/.test(pin)) throw new Error('Enter a different authorised manager’s 4–12 digit PIN. The count has not been submitted.')
        const approval = await bridge.requestApprovalForCommand({
          command: intent.command, operation_id: intent.operation_id, payload: intent.payload, pin
        })
        if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('A verifiable manager approval was not returned. The count was not submitted.')
        intent = { ...intent, payload: { ...intent.payload, approval_id: approval.approval_id }, phase: 'approved_pending' }
        storage.setItem(key, JSON.stringify(intent))
      }
      return dispatch(storage, key, intent.command, intent.payload)
    },
    async retryLiquorCount(storage, key, managerPin = '') {
      const intent = readIntent(storage, key)
      if (!intent || intent.command !== 'stock.liquor_count') throw new Error('There is no saved blind count for this lot.')
      if (!intent.payload.approval_id) {
        const pin = String(managerPin || '')
        if (!/^\d{4,12}$/.test(pin)) throw new Error('The approval request did not complete. Re-enter a different authorised manager’s PIN to resolve this same count.')
        const approval = await bridge.requestApprovalForCommand({
          command: intent.command, operation_id: intent.operation_id, payload: intent.payload, pin
        })
        if (!UUID.test(String(approval?.approval_id || ''))) throw new Error('A verifiable manager approval was not returned. The count was not submitted.')
        intent.payload = { ...intent.payload, approval_id: approval.approval_id }
        intent.phase = 'approved_pending'
        storage.setItem(key, JSON.stringify(intent))
      }
      return dispatch(storage, key, intent.command, intent.payload)
    },
    async loadCombos() {
      const [combos, menu] = await Promise.all([
        completeList(bridge, 'menu.combos', scope, { include_inactive: true }),
        completeList(bridge, 'menu.availability', scope, { include_inactive: true })
      ])
      if (combos.watermark !== menu.watermark) throw new Error('The local combo and product snapshots do not match. Refresh before editing combos.')
      return {
        combos: combos.rows,
        menuItems: menu.rows.map((row) => ({ id: String(row.product_id), name: String(row.name || ''), price: row.price, active: row.product_active !== false }))
      }
    },
    async loadPrep() {
      const [items, batches, stock] = await Promise.all([
        completeList(bridge, 'menu.prep_items', scope, { include_inactive: true }),
        completeList(bridge, 'menu.prep_batches', scope),
        completeList(bridge, 'stock.list', scope)
      ])
      if (new Set([items.watermark, batches.watermark, stock.watermark]).size !== 1) {
        throw new Error('The local preparation, batch, and stock snapshots do not match. Refresh before editing or posting a batch.')
      }
      return {
        prepItems: items.rows,
        batches: batches.rows,
        inventoryItems: stock.rows.map((row) => ({ id: String(row.product_id), name: String(row.name || ''), unit: String(row.unit || 'unit') }))
      }
    },
    async loadVariance(from, to) {
      const [report, prepYield, losses, ingredients] = await Promise.all([
        completeList(bridge, 'reports.recipe_variance', scope, { from, to }),
        completeList(bridge, 'reports.prep_yield_variance', scope, { from, to }),
        completeList(bridge, 'reports.preparation_loss', scope, { from, to }),
        completeList(bridge, 'reports.preparation_loss_by_ingredient', scope, { from, to })
      ])
      if (new Set([report.watermark, prepYield.watermark, losses.watermark, ingredients.watermark]).size !== 1) {
        throw new Error('Stock Pro report sources changed while the report was loading. Refresh before relying on the combined view.')
      }
      if (!Number.isSafeInteger(report.metadata?.unsnapshotted_sale_lines) ||
          !report.rows.every((row) => typeof row.cost_complete === 'boolean') ||
          !Number.isSafeInteger(losses.metadata?.preparation_loss_unvalued_lines) ||
          !losses.rows.every((row) => typeof row.cost_complete === 'boolean')) {
        throw new Error('Local recipe variance cost evidence is unavailable. Update the local Bar service before using this report.')
      }
      return {
        report: withCompleteMarker([
          ...report.rows,
          ...prepYield.rows.map((row) => ({
            ...row,
            cost_complete: row.variance_value != null && row.unit_cost != null && Number.isFinite(Number(row.variance_value)) && Number.isFinite(Number(row.unit_cost))
          }))
        ]),
        unsnapshottedSaleLines: report.metadata.unsnapshotted_sale_lines,
        unvaluedPreparationLossLines: losses.metadata.preparation_loss_unvalued_lines,
        preparationLosses: withCompleteMarker(losses.rows),
        preparationLossIngredients: withCompleteMarker(ingredients.rows)
      }
    },
    pending,
    async retry(storage, key) {
      const intent = readIntent(storage, key)
      if (!intent) throw new Error('There is no saved Stock Pro operation to retry.')
      return dispatch(storage, key, intent.command, intent.payload)
    },
    saveCombo(storage, payload) {
      if (!isRecord(payload) || typeof payload.name !== 'string' || !payload.name.trim()) throw new Error('Enter a combo name before saving.')
      return dispatch(storage, keyFor('combo', payload.combo_id), 'catalogue.combo.save', payload)
    },
    deleteCombo(storage, payload) {
      if (!UUID.test(String(payload?.combo_id || '')) || !Number.isSafeInteger(payload?.expected_version)) throw new Error('The combo version is unavailable. Refresh before deleting.')
      return dispatch(storage, keyFor('combo-delete', payload.combo_id), 'catalogue.combo.delete', {
        combo_id: payload.combo_id, expected_version: payload.expected_version
      })
    },
    savePrepItem(storage, payload) {
      if (!isRecord(payload) || typeof payload.name !== 'string' || !payload.name.trim()) throw new Error('Enter a prep item name before saving.')
      return dispatch(storage, keyFor('prep', payload.prep_item_id), 'catalogue.prep_item.save', payload)
    },
    createPrepBatch(storage, payload) {
      if (!UUID.test(String(payload?.prep_item_id || '')) || typeof payload?.batch_code !== 'string' || !payload.batch_code.trim()) throw new Error('Choose a prep item and batch code before creating a batch.')
      return dispatch(storage, keyFor('batch-create', null), 'stock.prep_batch.create', payload)
    },
    postPrepBatch(storage, payload) {
      if (!UUID.test(String(payload?.batch_id || '')) || !Number.isSafeInteger(payload?.expected_version)) throw new Error('The batch version is unavailable. Refresh before posting.')
      return dispatch(storage, keyFor('batch-post', payload.batch_id), 'stock.prep_batch.post', {
        batch_id: payload.batch_id, expected_version: payload.expected_version
      })
    }
  }
}
