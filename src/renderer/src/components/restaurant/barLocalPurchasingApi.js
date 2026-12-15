// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PREFIX = 'restaurant:bar-local:purchasing:'
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const scaledDecimal = (value, scale, maxIntegerDigits = 16) => {
  const source = String(value ?? '')
  if (!Number.isSafeInteger(maxIntegerDigits) || maxIntegerDigits < 1) return null
  const pattern = new RegExp(`^(?:0|[1-9]\\d{0,${maxIntegerDigits - 1}})(?:\\.(\\d{1,10}))?$`)
  if (!pattern.test(source)) return null
  const [whole, fraction = ''] = source.split('.')
  if (fraction.length > scale) return null
  return BigInt(whole) * (10n ** BigInt(scale)) + BigInt(fraction.padEnd(scale, '0'))
}

const roundPositiveRatioToScale = (numerator, denominator, scale) => {
  if (numerator < 0n || denominator <= 0n || !Number.isSafeInteger(scale) || scale < 0) return null
  const scaledNumerator = numerator * (10n ** BigInt(scale))
  const quotient = scaledNumerator / denominator
  const remainder = scaledNumerator % denominator
  return remainder * 2n >= denominator ? quotient + 1n : quotient
}

/** @param {any} bridge @param {{businessId:string, outletId:string, staffId:string}} scope */
export function createBarLocalPurchasingApi(bridge, scope) {
  const { businessId, outletId, staffId } = scope || {}
  if (!bridge || !businessId || !outletId || !staffId) throw new Error('The signed-in Bar, outlet, or operator scope is unavailable.')
  const key = `${PREFIX}${businessId}:${outletId}:${staffId}:pending`
  const readPending = (storage) => {
    try {
      const value = JSON.parse(storage?.getItem(key) || 'null')
      if (value === null) return null
      if (!isRecord(value) || !UUID.test(String(value.operation_id || '')) || typeof value.command !== 'string' || !isRecord(value.payload)) {
        throw new Error('The saved purchasing recovery record is invalid.')
      }
      return value
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('Saved purchasing recovery data could not be read. Stop and contact support before continuing.')
      throw error
    }
  }
  const confirmed = (storage, result) => {
    if (result?.outcome === 'committed_local') { storage.removeItem(key); return result }
    if (result?.outcome === 'refused') { storage.removeItem(key); throw new Error(result.error?.message || 'The local Bar service refused this purchasing change.') }
    throw new Error('The purchasing result is uncertain. Retry the exact saved operation before starting another change.')
  }
  const dispatch = async (storage, intent) => {
    try {
      return confirmed(storage, await bridge.command({ command: intent.command, operation_id: intent.operation_id, payload: intent.payload }))
    } catch (error) {
      if (readPending(storage)) throw new Error('The purchasing result is uncertain. Retry the exact saved operation before starting another change.')
      throw error
    }
  }
  const ensureNoOtherOpenIntent = async (operationId = '') => {
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No purchasing change was sent.')
    if (open.some((row) => row?.operation_id !== operationId)) throw new Error('Resolve the existing local operation before changing purchasing records.')
    return open
  }
  const send = async (storage, command, payload, options = {}) => {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
      throw new Error('Durable purchasing recovery storage is unavailable. No change was sent.')
    }
    const current = readPending(storage)
    if (current) {
      if (current.command !== command || JSON.stringify(current.base_payload) !== JSON.stringify(payload)) {
        throw new Error('A different purchasing operation is unresolved. Retry it before making another change.')
      }
      const open = await ensureNoOtherOpenIntent(current.operation_id)
      if (open.some((row) => row?.operation_id === current.operation_id)) {
        if (typeof bridge.retryOperation !== 'function') throw new Error('Local purchasing retry is unavailable. Keep the saved operation pending and contact support.')
        try { return confirmed(storage, await bridge.retryOperation(current.operation_id)) }
        catch { throw new Error('The purchasing result is uncertain. Retry the exact saved operation before starting another change.') }
      }
      return dispatch(storage, current)
    }
    await ensureNoOtherOpenIntent()
    const operation_id = globalThis.crypto?.randomUUID?.()
    if (!UUID.test(String(operation_id || ''))) throw new Error('A stable purchasing operation ID could not be created. No change was sent.')
    let savedPayload = payload
    if (options.requiresManagerApproval) {
      if (!/^\d{4,12}$/.test(String(options.pin || ''))) throw new Error('A manager PIN of 4–12 digits is required to approve this purchase order.')
      if (typeof bridge.requestApprovalForCommand !== 'function') throw new Error('Local manager approval is unavailable. No purchase order was created.')
      const approval = await bridge.requestApprovalForCommand({ command, payload, pin: options.pin, operation_id })
      if (!approval?.approval_id) throw new Error('Manager approval was not confirmed. No purchase order was created.')
      savedPayload = { ...payload, approval_id: approval.approval_id }
    }
    const intent = { command, operation_id, payload: savedPayload, base_payload: payload }
    storage.setItem(key, JSON.stringify(intent))
    return dispatch(storage, intent)
  }

  return {
    pending(storage) { return readPending(storage) },
    retry(storage) {
      const intent = readPending(storage)
      if (!intent) throw new Error('There is no saved purchasing operation to retry.')
      return send(storage, intent.command, intent.base_payload || intent.payload, {})
    },
    saveSupplier(storage, supplier, pin = '') {
      const payload = {
        ...(supplier.id ? { supplier_id: supplier.id, expected_version: supplier.version } : {}),
        name: String(supplier.name || '').trim(), contact_name: String(supplier.contact_person || '').trim(),
        phone: String(supplier.phone || '').trim(), email: String(supplier.email || '').trim(),
        address: String(supplier.address || '').trim(), active: true
      }
      if (!payload.name || (supplier.id && !Number.isSafeInteger(supplier.version))) throw new Error('Enter a supplier name and refresh before editing a changed supplier.')
      return send(storage, 'supplier.upsert', payload)
    },
    setPreferredSupplier(storage, preference) {
      const payload = {
        product_id: String(preference?.product_id || ''),
        supplier_id: String(preference?.supplier_id || ''),
        expected_product_version: Number(preference?.expected_product_version),
        expected_supplier_version: Number(preference?.expected_supplier_version),
        expected_version: preference?.expected_version == null ? null : Number(preference.expected_version),
        unit_cost: preference?.unit_cost == null ? null : String(preference.unit_cost)
      }
      if (!UUID.test(payload.product_id) || !UUID.test(payload.supplier_id) ||
          !Number.isSafeInteger(payload.expected_product_version) || payload.expected_product_version < 1 ||
          !Number.isSafeInteger(payload.expected_supplier_version) || payload.expected_supplier_version < 1 ||
          (payload.expected_version !== null && (!Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1)) ||
          (payload.unit_cost !== null && !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(payload.unit_cost))) {
        throw new Error('Refresh stock and supplier records before saving a preferred supplier.')
      }
      return send(storage, 'supplier_item.set', payload)
    },
    createPurchaseOrder(storage, order, managerPin) {
      const lines = Array.isArray(order?.items) ? order.items.map((item) => ({
        product_id: String(item.inventory_item_id || ''), quantity: String(item.quantity || ''), unit_cost: String(item.unit_cost || ''),
        ...(item.tax_rate == null ? {} : { tax_rate: String(item.tax_rate) }),
        // Reviewed-suggestion binding (W04): pinned when the caller reviewed
        // a suggestion snapshot; the server refuses RECOMMENDATION_STALE.
        ...(Number.isSafeInteger(item.expected_product_version) ? { expected_product_version: item.expected_product_version } : {}),
        ...(Number.isSafeInteger(item.expected_supplier_item_version) ? { expected_supplier_item_version: item.expected_supplier_item_version } : {}),
        ...(item.expected_unit_cost == null ? {} : { expected_unit_cost: String(item.expected_unit_cost) })
      })) : []
      const payload = {
        supplier_id: String(order?.supplier_id || ''),
        expected_supplier_version: Number(order?.supplier_version),
        expected_on: order?.expected_delivery || null, notes: String(order?.notes || '').trim() || null, lines
      }
      if (!UUID.test(payload.supplier_id) || !Number.isSafeInteger(payload.expected_supplier_version) || payload.expected_supplier_version < 1 ||
          !lines.length || lines.some((line) => !UUID.test(line.product_id) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(line.quantity) || Number(line.quantity) <= 0 ||
            !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(line.unit_cost) || Number(line.unit_cost) < 0)) {
        throw new Error('Choose an active supplier and enter valid positive quantities and non-negative unit costs for every stock item.')
      }
      return send(storage, 'purchase_order.create', payload, { requiresManagerApproval: true, pin: managerPin })
    },
    receivePurchaseOrder(storage, order, receipt) {
      const suppliedLines = Array.isArray(receipt?.lines) ? receipt.lines : []
      if (suppliedLines.some((line) =>
        !line || typeof line !== 'object' || Array.isArray(line) ||
        (line.receipt_unit !== undefined && !['base', 'case'].includes(line.receipt_unit)) ||
        (line.receipt_unit !== 'case' && line.expected_conversion_version != null))) {
        throw new Error('Choose base units or a verified saved case conversion for each purchase-order receipt line.')
      }
      const lines = suppliedLines.filter((line) => Number(line.quantity) > 0).map((line) => ({
        purchase_order_line_id: String(line.id || ''), quantity: String(line.quantity),
        lot_code: String(line.lot_code || '').trim() || null, expires_on: String(line.expires_on || '').trim() || null,
        ...(line.receipt_unit === 'case' ? {
          receipt_unit: 'case', expected_conversion_version: Number(line.expected_conversion_version)
        } : {})
      }))
      const payload = {
        purchase_order_id: String(order?.id || ''), expected_version: Number(order?.version),
        supplier_reference: String(receipt?.supplier_reference || '').trim() || null,
        lines
      }
      if (!UUID.test(payload.purchase_order_id) || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1 || !lines.length ||
          lines.some((line) => !UUID.test(line.purchase_order_line_id) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(line.quantity) || Number(line.quantity) <= 0 ||
            (line.receipt_unit === 'case' && (!Number.isSafeInteger(line.expected_conversion_version) || line.expected_conversion_version < 1 || !Number.isSafeInteger(Number(line.quantity)) || !Number.isInteger(Number(line.quantity)))))) {
        throw new Error('Enter a valid base quantity, or a whole number of cases using the displayed saved conversion version.')
      }
      return send(storage, 'purchase_order.receive', payload)
    },
    async getPurchaseReceiptConversions(order) {
      const orderId = String(order?.id || '')
      const expectedVersion = Number(order?.version)
      if (!UUID.test(orderId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new Error('Refresh this purchase order before checking its saved case conversions.')
      }
      const detail = await bridge.query('purchase_order.get', { purchase_order_id: orderId })
      if (detail?.complete !== true || !Array.isArray(detail.unavailable) || detail.unavailable.length !== 0 ||
          !detail.data || Array.isArray(detail.data) || detail.data.purchase_order_id !== orderId ||
          detail.data.version !== expectedVersion || !Array.isArray(detail.data.lines) ||
          !Number.isSafeInteger(detail.snapshot_watermark) || detail.snapshot_watermark < 0 ||
          detail.scope?.business_id !== businessId || detail.scope?.outlet_id !== outletId ||
          detail.scope?.actor_staff_id !== staffId) {
        throw new Error('This purchase order or its local scope changed. Refresh purchasing before opening the receipt again.')
      }
      const productIds = new Set()
      const orderLines = []
      for (const line of detail.data.lines) {
        const productId = String(line?.product_id || '')
        const lineId = String(line?.purchase_order_line_id || '')
        if (!UUID.test(productId) || !UUID.test(lineId) || productIds.has(productId) ||
            !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(line.quantity_remaining ?? '')) ||
            typeof line.base_unit !== 'string' || !line.base_unit.trim() ||
            !Number.isSafeInteger(line.product_version) || line.product_version < 1 ||
            typeof line.product_active !== 'boolean' || typeof line.track_stock !== 'boolean') {
          throw new Error('The purchase order has invalid or duplicated stock-item lines. Refresh it before receiving.')
        }
        productIds.add(productId)
        orderLines.push({ id: lineId, product_id: productId, base_unit: line.base_unit, product_version: line.product_version,
          product_active: line.product_active, track_stock: line.track_stock, quantity_remaining: String(line.quantity_remaining) })
      }
      const conversions = new Map()
      const cursors = new Set()
      let cursor = null
      let watermark = null
      let conversionError = ''
      try {
      for (let page = 0; page < 100; page += 1) {
        const result = await bridge.query('stock.unit_conversions', { outlet_id: outletId, limit: 200, ...(cursor ? { cursor } : {}) })
        if (result?.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length !== 0 ||
            !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0 ||
            result.scope?.business_id !== businessId || result.scope?.outlet_id !== outletId ||
            result.scope?.actor_staff_id !== staffId || typeof result.pagination?.has_more !== 'boolean') {
          throw new Error('Saved case conversions could not be verified for this Bar outlet. Base-unit receipt remains available; do not enter cases without a verified version.')
        }
        if (watermark !== null && watermark !== result.snapshot_watermark) throw new Error('Stock conversions changed while loading. Refresh purchasing before receiving cases.')
        watermark = result.snapshot_watermark
        if (watermark !== detail.snapshot_watermark) throw new Error('This purchase order and saved stock conversions are from different snapshots. Refresh purchasing before receiving cases.')
        for (const row of result.data) {
          const productId = String(row?.product_id || '')
          if (!UUID.test(productId) || row.id !== productId || !Number.isSafeInteger(row.product_version) || row.product_version < 1 ||
              !Number.isSafeInteger(row.conversion_version) || row.conversion_version < 0 || typeof row.base_unit !== 'string' ||
              !row.product_name || typeof row.product_name !== 'string' || conversions.has(productId)) {
            throw new Error('The local case-conversion list contains invalid or duplicated product data. Do not receive cases until it is refreshed.')
          }
          if (row.conversion_version === 0) {
            if (row.base_per_bottle !== null || row.bottles_per_case !== null || row.base_per_pour !== null) {
              throw new Error('An unconfigured product returned case factors. Stop and refresh Stock Pro before continuing.')
            }
          } else if (!['ml', 'l'].includes(row.base_unit) ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(row.base_per_bottle || '')) || Number(row.base_per_bottle) <= 0 ||
              !Number.isSafeInteger(row.bottles_per_case) || row.bottles_per_case < 1 ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(row.base_per_pour || '')) || Number(row.base_per_pour) <= 0 ||
              Number(row.base_per_pour) > Number(row.base_per_bottle)) {
            throw new Error('A saved case conversion is incomplete or inconsistent. Do not receive cases until the manager reviews Stock Pro.')
          }
          if (productIds.has(productId)) {
            const orderLine = orderLines.find(line => line.product_id === productId)
            if (!orderLine || row.product_version !== orderLine.product_version || row.base_unit !== orderLine.base_unit ||
                orderLine.product_active !== true || orderLine.track_stock !== true) {
              throw new Error('A saved case conversion does not match the current active stock item and base unit. Do not receive cases until Stock Pro is refreshed.')
            }
            conversions.set(productId, row)
          }
        }
        if (!result.pagination.has_more) {
          return { conversions, order_lines: orderLines, snapshot_watermark: watermark, conversion_error: '' }
        }
        cursor = result.pagination.next_cursor
        if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) {
          throw new Error('Case-conversion pagination is invalid. Refresh Stock Pro before receiving cases.')
        }
        cursors.add(cursor)
      }
      throw new Error('The local case-conversion list exceeds its safe page limit. Use the base-unit receipt until Stock Pro can be refreshed.')
      } catch (error) {
        conversionError = error instanceof Error ? error.message : 'Saved case conversions could not be verified. Base-unit receipt remains available.'
        conversions.clear()
      }
      return { conversions, order_lines: orderLines, snapshot_watermark: detail.snapshot_watermark, conversion_error: conversionError }
    },
    async getPurchaseOrderReceiptHistory(order) {
      const orderId = String(order?.id || '')
      const expectedVersion = Number(order?.version)
      if (!UUID.test(orderId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new Error('Refresh this purchase order before reading its receipt history.')
      }
      const detail = await bridge.query('purchase_order.get', { purchase_order_id: orderId })
      if (detail?.complete !== true || !Array.isArray(detail.unavailable) || detail.unavailable.length !== 0 ||
          !detail.data || Array.isArray(detail.data) || detail.data.purchase_order_id !== orderId ||
          detail.data.version !== expectedVersion || !Array.isArray(detail.data.receipts) ||
          !Number.isSafeInteger(detail.snapshot_watermark) || detail.snapshot_watermark < 0 ||
          detail.scope?.business_id !== businessId || detail.scope?.outlet_id !== outletId || detail.scope?.actor_staff_id !== staffId) {
        throw new Error('Purchase-order receipt history is incomplete or changed. Refresh purchasing before relying on these details.')
      }
      return detail.data.receipts.map(receipt => {
        if (!UUID.test(String(receipt?.receipt_id || '')) || typeof receipt.received_on !== 'string' ||
            !Array.isArray(receipt.lines) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(receipt.subtotal ?? '')) ||
            !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(receipt.tax_total ?? '')) ||
            !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(receipt.total ?? ''))) {
          throw new Error('A purchase-order receipt has invalid history or cost totals. Stop and refresh before relying on it.')
        }
        const lines = receipt.lines.map(line => {
          if (!UUID.test(String(line?.receipt_line_id || '')) || !UUID.test(String(line.purchase_order_line_id || '')) ||
              !UUID.test(String(line.product_id || '')) || !UUID.test(String(line.stock_movement_id || '')) ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(line.quantity ?? '')) ||
              !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(String(line.unit_cost ?? '')) ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(line.line_subtotal ?? '')) ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(line.line_tax ?? '')) ||
              !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(line.line_total ?? ''))) {
            throw new Error('A purchase-order receipt line has invalid quantity, identity or frozen-cost data.')
          }
          const conversion = line.case_conversion
          if (conversion !== null && conversion !== undefined) {
            const caseQuantityMicros = scaledDecimal(conversion.case_quantity, 6, 12)
            const bottleQuantityMicros = scaledDecimal(conversion.bottle_quantity, 6, 12)
            const basePerBottleMicros = scaledDecimal(conversion.base_per_bottle, 6, 12)
            const basePerPourMicros = scaledDecimal(conversion.base_per_pour, 6, 12)
            const baseQuantityMicros = scaledDecimal(conversion.base_quantity, 6, 12)
            const equivalentPoursMicros = scaledDecimal(conversion.equivalent_pours, 6, 18)
            const baseUnitCostTenThousandths = scaledDecimal(conversion.base_unit_cost, 4, 10)
            const caseUnitCostTenBillionths = scaledDecimal(conversion.case_unit_cost, 10, 14)
            const totalCostCents = scaledDecimal(conversion.total_cost, 2, 12)
            const bottlesPerCaseValid = Number.isSafeInteger(conversion.bottles_per_case)
              && conversion.bottles_per_case >= 1 && conversion.bottles_per_case <= 10000
            const bottlesPerCase = bottlesPerCaseValid ? BigInt(conversion.bottles_per_case) : null
            const caseQuantityValid = /^(?:[1-9]\d{0,11})(?:\.0{1,6})?$/.test(String(conversion.case_quantity ?? ''))
            const bottleQuantityValid = /^(?:[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(conversion.bottle_quantity ?? ''))
            const basePerBottleValid = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(conversion.base_per_bottle ?? ''))
            const basePerPourValid = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(conversion.base_per_pour ?? ''))
            const baseQuantityValid = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(conversion.base_quantity ?? ''))
            const equivalentPoursValid = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(String(conversion.equivalent_pours ?? ''))
            const baseUnitCostValid = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(String(conversion.base_unit_cost ?? ''))
            const caseUnitCostValid = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,10})?$/.test(String(conversion.case_unit_cost ?? ''))
            const totalCostValid = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(conversion.total_cost ?? ''))
            const bottleQuantityFromCases = caseQuantityMicros !== null && bottlesPerCase !== null
              ? caseQuantityMicros * bottlesPerCase : null
            const baseProduct = bottleQuantityMicros !== null && basePerBottleMicros !== null
              ? bottleQuantityMicros * basePerBottleMicros : null
            const expectedPoursMicros = baseQuantityMicros !== null && basePerPourMicros !== null
              ? roundPositiveRatioToScale(baseQuantityMicros, basePerPourMicros, 6) : null
            const expectedCaseCostTenBillionths = baseUnitCostTenThousandths !== null
              && bottlesPerCase !== null && basePerBottleMicros !== null
              ? baseUnitCostTenThousandths * bottlesPerCase * basePerBottleMicros : null
            if (conversion.receipt_unit !== 'case' || !UUID.test(String(conversion.stock_lot_id || '')) ||
                conversion.stock_movement_id !== line.stock_movement_id || !Number.isSafeInteger(conversion.conversion_version) || conversion.conversion_version < 1 ||
                !bottlesPerCaseValid || !caseQuantityValid || !bottleQuantityValid || !basePerBottleValid || !basePerPourValid ||
                !baseQuantityValid || !equivalentPoursValid || !baseUnitCostValid || !caseUnitCostValid || !totalCostValid ||
                !['ml', 'l'].includes(String(conversion.base_unit || '')) ||
                caseQuantityMicros === null || bottleQuantityMicros === null || basePerBottleMicros === null ||
                basePerPourMicros === null || baseQuantityMicros === null || equivalentPoursMicros === null ||
                baseUnitCostTenThousandths === null || caseUnitCostTenBillionths === null || totalCostCents === null ||
                basePerBottleMicros <= 0n || basePerPourMicros <= 0n || baseQuantityMicros <= 0n || equivalentPoursMicros <= 0n ||
                basePerPourMicros > basePerBottleMicros || bottleQuantityFromCases !== bottleQuantityMicros ||
                baseProduct === null || baseProduct % 1000000n !== 0n || baseProduct / 1000000n !== baseQuantityMicros ||
                expectedPoursMicros !== equivalentPoursMicros ||
                expectedCaseCostTenBillionths !== caseUnitCostTenBillionths ||
                baseQuantityMicros !== scaledDecimal(line.quantity, 6) ||
                baseUnitCostTenThousandths !== scaledDecimal(line.unit_cost, 4) ||
                totalCostCents !== scaledDecimal(line.line_subtotal, 2)) {
              throw new Error('A case receipt conversion does not match its saved case, bottle, pour, frozen-cost, stock-movement or lot identity.')
            }
          }
          return {
            receipt_line_id: String(line.receipt_line_id), purchase_order_line_id: String(line.purchase_order_line_id),
            product_id: String(line.product_id), stock_movement_id: String(line.stock_movement_id),
            quantity: String(line.quantity), unit_cost: String(line.unit_cost), lot_code: line.lot_code || null,
            expires_on: line.expires_on || null, line_subtotal: String(line.line_subtotal ?? ''),
            line_tax: String(line.line_tax ?? ''), line_total: String(line.line_total), case_conversion: conversion || null
          }
        })
        return {
          receipt_id: String(receipt.receipt_id), received_on: receipt.received_on,
          supplier_reference: receipt.supplier_reference || null, subtotal: String(receipt.subtotal),
          tax_total: String(receipt.tax_total), total: String(receipt.total), lines
        }
      })
    },
    cancelPurchaseOrder(storage, order, reason, pin) {
      const payload = {
        purchase_order_id: String(order?.id || ''),
        expected_version: Number(order?.version),
        reason: String(reason || '').trim()
      }
      if (!UUID.test(payload.purchase_order_id) || !Number.isSafeInteger(payload.expected_version) || payload.expected_version < 1 ||
          payload.reason.length < 1 || payload.reason.length > 500) {
        throw new Error('Refresh this purchase order and enter a cancellation reason before cancelling it.')
      }
      return send(storage, 'purchase_order.cancel', payload, { requiresManagerApproval: true, pin })
    }
  }
}
