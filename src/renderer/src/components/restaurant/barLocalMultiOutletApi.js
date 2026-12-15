// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MONEY = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const QUANTITY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const validMoney = (value) => typeof value === 'string' && MONEY.test(value)
const validQuantity = (value) => QUANTITY.test(String(value ?? ''))

function decimalUnits(value) {
  const [whole, fraction = ''] = String(value).split('.')
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
}

/** @param {any} bridge @param {{businessId:string,outletId:string,staffId:string}} expectedScope */
export function createBarLocalMultiOutletApi(bridge, expectedScope) {
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function') {
    throw new Error('The local Multi-outlet service is unavailable. Restart the Bar app after updating it.')
  }

  const scope = {
    business_id: String(expectedScope?.businessId || ''),
    outlet_id: String(expectedScope?.outletId || ''),
    actor_staff_id: String(expectedScope?.staffId || '')
  }
  if (Object.values(scope).some(value => !UUID.test(value))) {
    throw new Error('The local business, outlet, or staff scope could not be verified. Sign in again before continuing.')
  }

  const assertEnvelope = (result) => {
    if (!isRecord(result) || result.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || !isRecord(result.scope) || result.scope.business_id !== scope.business_id
      || result.scope.outlet_id !== scope.outlet_id || result.scope.actor_staff_id !== scope.actor_staff_id) {
      throw new Error('The local service returned incomplete data or a different business, outlet, or staff scope. No cloud data was used.')
    }
  }

  const openIntents = async () => {
    const rows = await bridge.getOpenIntents()
    if (!Array.isArray(rows) || rows.some(row => !isRecord(row) || !UUID.test(String(row.operation_id || '')) || typeof row.command !== 'string')) {
      throw new Error('The local operation journal could not be verified. No stock transfer was submitted.')
    }
    return rows
  }

  return {
    async loadOverview({ from, to }) {
      const result = await bridge.query('outlets.overview', { from, to })
      assertEnvelope(result)
      if (result.pagination?.has_more !== false || result.pagination?.next_cursor !== null || !isRecord(result.data)
        || result.data.sales_basis !== 'net_receipts_including_tax_and_tips'
        || !isRecord(result.data.period) || result.data.period.from !== from || result.data.period.to !== to
        || !Array.isArray(result.data.outlets) || result.data.outlets.length > 500
        || result.data.outlet_count !== result.data.outlets.length) {
        throw new Error('The local outlet overview is incomplete. Refresh before relying on the displayed totals.')
      }
      const seen = new Set()
      let currentCount = 0
      const outlets = result.data.outlets.map((row) => {
        if (!isRecord(row) || !UUID.test(String(row.id || '')) || seen.has(row.id)
          || typeof row.name !== 'string' || !row.name.trim() || typeof row.code !== 'string' || !row.code.trim()
          || typeof row.active !== 'boolean' || typeof row.is_current !== 'boolean'
          || !validMoney(row.net_sales) || !Number.isSafeInteger(row.transaction_count) || row.transaction_count < 0) {
          throw new Error('The local outlet overview contains an invalid or duplicated outlet. Refresh before relying on it.')
        }
        seen.add(row.id)
        if (row.is_current) currentCount += 1
        return {
          id: row.id,
          name: row.name,
          code: row.code,
          active: row.active,
          is_current: row.is_current,
          net_sales: row.net_sales,
          transaction_count: row.transaction_count
        }
      })
      if (currentCount !== 1 || !seen.has(scope.outlet_id)) {
        throw new Error('The local outlet overview does not include exactly one current outlet. Refresh before continuing.')
      }
      return { outlets, watermark: result.snapshot_watermark, period: result.data.period }
    },

    async loadSourceStock() {
      const rows = []
      const ids = new Set()
      const cursors = new Set()
      let cursor = null
      let watermark = null
      for (let page = 0; page < 100; page += 1) {
        const result = await bridge.query('stock.list', { limit: 200, ...(cursor ? { cursor } : {}) })
        assertEnvelope(result)
        if (!Array.isArray(result.data) || typeof result.pagination?.has_more !== 'boolean') {
          throw new Error('The local stock list is incomplete. Refresh before transferring stock.')
        }
        if (watermark !== null && watermark !== result.snapshot_watermark) {
          throw new Error('Stock changed while it was loading. Refresh before transferring stock.')
        }
        watermark = result.snapshot_watermark
        for (const row of result.data) {
          if (!isRecord(row) || !UUID.test(String(row.product_id || '')) || ids.has(row.product_id)
            || typeof row.name !== 'string' || !row.name.trim() || row.track_stock !== true
            || typeof row.active !== 'boolean' || !validQuantity(row.quantity)) {
            throw new Error('The local stock list contains an invalid or duplicated item. Refresh before transferring stock.')
          }
          ids.add(row.product_id)
          if (row.active && decimalUnits(row.quantity) > 0n) {
            rows.push({ product_id: row.product_id, name: row.name, quantity: String(row.quantity), unit: String(row.unit || 'units') })
          }
        }
        if (!result.pagination.has_more) return { rows, watermark }
        cursor = result.pagination.next_cursor
        if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || result.data.length === 0) {
          throw new Error('The local stock list could not finish loading. Refresh before transferring stock.')
        }
        cursors.add(cursor)
      }
      throw new Error('The local stock list exceeds its safe loading limit. No transfer was submitted.')
    },

    openIntents,

    async transfer({ outlets, productId, destinationOutletId, quantity, reason, operationId }) {
      if (!UUID.test(String(productId || '')) || !UUID.test(String(destinationOutletId || ''))
        || !UUID.test(String(operationId || '')) || !validQuantity(quantity) || decimalUnits(quantity) <= 0n
        || typeof reason !== 'string' || reason.trim().length < 1 || reason.trim().length > 500) {
        throw new Error('Choose a valid product and destination, then enter a positive quantity and a reason up to 500 characters.')
      }
      if (!Array.isArray(outlets)) throw new Error('Refresh the authorized outlet list before starting a transfer.')
      const destination = outlets.find(row => row?.id === destinationOutletId)
      if (!destination || !destination.active || destination.id === scope.outlet_id) {
        throw new Error('Choose a different active outlet from this same local business.')
      }
      const stock = await this.loadSourceStock()
      const item = stock.rows.find(row => row.product_id === productId)
      if (!item || decimalUnits(quantity) > decimalUnits(item.quantity)) {
        throw new Error('The source outlet does not have enough verified stock for that quantity. Refresh the stock list and try again.')
      }
      const open = await openIntents()
      if (open.length) throw new Error('Resolve the saved local operation in Manage before starting another stock transfer.')

      let result
      try {
        result = await bridge.command({
          command: 'stock.transfer',
          operation_id: operationId,
          payload: { product_id: productId, to_outlet_id: destinationOutletId, quantity: String(quantity), reason: reason.trim() }
        })
      } catch (error) {
        throw Object.assign(new Error(error?.message || 'The transfer result is uncertain. Keep the original operation and retry it from Manage.'), { operationId })
      }
      if (result?.outcome === 'committed_local') return result
      if (result?.outcome === 'unknown') {
        throw Object.assign(new Error('The transfer result is uncertain. Retry the saved operation with the same operation ID from Manage before starting another transfer.'), { operationId })
      }
      throw new Error(result?.error?.message || 'The local authority refused the stock transfer. Refresh source stock before trying again.')
    },

    async retryTransfer(operationId) {
      if (!UUID.test(String(operationId || ''))) throw new Error('The saved stock transfer operation ID is invalid.')
      const open = await openIntents()
      if (!open.some(row => row.operation_id === operationId && row.command === 'stock.transfer')) {
        throw new Error('That saved stock transfer is no longer pending. Refresh the operation list before continuing.')
      }
      const result = await bridge.retryOperation(operationId)
      if (result?.outcome === 'committed_local') return result
      if (result?.outcome === 'unknown') throw new Error('The saved transfer is still unresolved. Retry the same operation from Manage later; do not create a replacement transfer.')
      throw new Error(result?.error?.message || 'The local authority refused the saved stock transfer.')
    }
  }
}
