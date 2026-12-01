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
      const value = JSON.parse(storage?.getItem(key) || 'null')
      return isRecord(value) && typeof value.command === 'string' && UUID.test(String(value.operation_id || '')) && isRecord(value.payload)
        ? value : null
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
