// @ts-check
// Local Bar adapter for the full-screen Customer Display and Prep boards.
// The customer display is a presentation feed: live baskets are replaceable,
// non-journalled presentation state; committed sale snapshots use the durable
// operation journal and authoritative local receipt.
import { createHposLocalOps } from './hposLocalOps.js'

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObjectRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const LOCAL_TICKET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOCAL_TICKET_STATES = new Set(['new', 'preparing', 'ready', 'served'])

/**
 * Nested ticket item JSON remains expected data from the POS ticket projection;
 * the ticket adapter validates the container but does not validate each item.
 * @typedef {{item_name?: string|null, quantity?: number|string|null, modifiers?: Array<{name?: string|null}>, item_notes?: string|null}} HposDisplayTicketItemExpectedView
 */

/**
 * The local query adapter verifies ticket identity/state/version and the
 * `items` array container. Text fields and nested item values are expected
 * SQLite row data, not a runtime-validated record.
 * @typedef {{id: string, order_number: unknown, table_name: unknown, tab_name: unknown, station: unknown, status: string, version: number, items: unknown[], notes: unknown, waiter_name: unknown, created_at: unknown}} HposDisplayTicketExpectedView
 */

/** @typedef {{success: boolean, ok: boolean, outcome: 'committed_local'|'refused', replayed?: boolean, result?: unknown, receipt?: unknown, code?: string, error?: string, error_object?: unknown}} HposDisplayTicketStatusResultExpectedView */
/** @typedef {{source?: unknown, table_name?: unknown, staff_name?: unknown, items?: Array<HposDisplayTicketItemExpectedView & {unit_price?: number|string|null}>, sale_id?: unknown, cash_received?: unknown, change_due?: unknown, message?: unknown}} HposDisplayCustomerSnapshotExpectedView */
/** The preload IPC result is not validated in the renderer; main emits this expected presentation envelope on success. */
/** @typedef {{ok?: unknown, outcome?: unknown, error?: {message?: string|null}|null}} HposDisplayCommandResultExpectedView */
/** @typedef {Window['api']['barLocal']} HposDisplaysBridge */
/** @typedef {{outletId?: string|null|undefined, deviceId?: unknown, storage?: Storage|null|undefined}} HposDisplaysScope */
/** @typedef {{
 *   readCustomerDisplay: () => Promise<Record<string, unknown>|null>,
 *   writeCustomerDisplay: (snapshot: HposDisplayCustomerSnapshotExpectedView) => Promise<unknown>,
 *   listTickets: (filters?: {station?: string|undefined, status?: string|undefined}) => Promise<HposDisplayTicketExpectedView[]>,
 *   setTicketStatus: (payload: {ticketId: string, status: string, version?: number|null|undefined}) => Promise<HposDisplayTicketStatusResultExpectedView>
 * }} HposDisplaysApi */

/**
 * @param {HposDisplaysBridge} bridge
 * @param {HposDisplaysScope} [scope]
 * @returns {HposDisplaysApi}
 */
export function createLocalHposDisplaysApi(bridge, scope = {}) {
  const ops = createHposLocalOps(bridge, { scopeKey: 'hpos:bar-local:displays', storage: scope.storage, outletId: scope.outletId })
  /** @type {Promise<unknown>} */
  let writeChain = Promise.resolve()

  /** @param {unknown} row @returns {HposDisplayTicketExpectedView} */
  const mapTicket = (row) => {
    if (!isObjectRecord(row)
      || !LOCAL_TICKET_ID.test(String(row.id || ''))
      || !LOCAL_TICKET_STATES.has(String(row.status || ''))
      || !Number.isSafeInteger(row.version) || /** @type {number} */ (row.version) < 1
      || !Array.isArray(row.items)
      || !Number.isFinite(Date.parse(String(row.created_at || '')))) {
      throw new Error('The local prep board returned an incomplete ticket identity or state. Refresh before updating tickets.')
    }
    // The UUID/state/date checks above operate on string-coerced row values,
    // while the local SQLite query supplies its documented scalar columns.
    // Nested `items` JSON is deliberately left unvalidated and unknown.
    return {
      id: /** @type {string} */ (row.id),
      order_number: row.order_number || null,
      table_name: row.table_name || null,
      tab_name: row.service_mode === 'tab' ? row.table_name || 'Tab' : null,
      station: row.station || 'Unassigned',
      status: /** @type {string} */ (row.status),
      // Ticket transitions are version-checked by the local authority. Keep the
      // authoritative row version so boards do not accidentally send a blind
      // status update.
      version: /** @type {number} */ (row.version),
      items: /** @type {unknown[]} */ (row.items),
      notes: row.notes || null,
      waiter_name: row.waiter_name || null,
      created_at: row.created_at
    }
  }

  return {
    /** @returns {Promise<Record<string, unknown>|null>} */
    async readCustomerDisplay() {
      const filters = {
        ...(scope.outletId ? { outlet_id: scope.outletId } : {}),
        ...(scope.deviceId ? { device_id: scope.deviceId } : {})
      }
      // `readOne` enforces completeness, scope, and watermark invariants; the
      // response's display fields remain unvalidated cache/service data.
      const result = /** @type {{scope: {outlet_id?: unknown, device_id?: unknown}, data: unknown}} */ (
        await ops.readOne('pos.customer_display', filters, false)
      )
      if ((scope.outletId && result.scope.outlet_id !== scope.outletId)
          || (scope.deviceId && result.scope.device_id !== scope.deviceId)) {
        throw new Error('The local customer display scope changed. Refresh the authenticated device before showing a customer order.')
      }
      const row = result.data
      if (!isObjectRecord(row)) return null
      if (!['live_basket', 'committed_sale'].includes(String(row.source || ''))
        || !Array.isArray(row.items) || !Number.isFinite(Date.parse(String(row.created_at || '')))) {
        throw new Error('The local customer display returned an incomplete presentation. Refresh before showing it.')
      }
      if (row.source === 'committed_sale'
        && (row.estimated !== false || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(row.sale_id || ''))
          || ['subtotal', 'discount_total', 'tax_total', 'tip_total', 'total'].some((field) => !Number.isFinite(Number(row[field]))))) {
        throw new Error('The committed display receipt could not be verified. Refresh before showing totals.')
      }
      if (row.source === 'live_basket' && (row.estimated !== true || row.sale_id != null)) {
        throw new Error('The live display preview has an invalid source identity. Refresh before showing it.')
      }
      return /** @type {Record<string, unknown>} */ ({
        id: row.id,
        source: row.source || 'live_basket',
        estimated: row.estimated === true,
        table_name: row.table_name || null,
        staff_name: row.staff_name || null,
        items: Array.isArray(row.items) ? row.items : [],
        subtotal: row.subtotal,
        discount_total: row.discount_total,
        tax_total: row.tax_total,
        tip_total: row.tip_total,
        total: row.total,
        cash_received: row.cash_received,
        change_due: row.change_due,
        message: row.message || null,
        sale_id: row.sale_id || null,
        created_at: row.created_at
      })
    },

    /** Serialize previews with committed snapshots so late work cannot clobber a receipt. */
    /** @param {HposDisplayCustomerSnapshotExpectedView} snapshot */
    writeCustomerDisplay(snapshot) {
      const payload = {
        source: snapshot.source === 'committed_sale' ? 'committed_sale' : 'live_basket',
        table_name: snapshot.table_name || null,
        staff_name: snapshot.staff_name || null,
        items: Array.isArray(snapshot.items) ? snapshot.items.map((item) => ({
          item_name: String(item.item_name || ''),
          quantity: Number(item.quantity || 0),
          unit_price: item.unit_price == null ? null : Number(item.unit_price),
          modifiers: Array.isArray(item.modifiers) ? item.modifiers : [],
          item_notes: item.item_notes || null
        })) : [],
        sale_id: snapshot.sale_id || null,
        cash_received: snapshot.cash_received == null ? null : Number(snapshot.cash_received),
        change_due: snapshot.change_due == null ? null : Number(snapshot.change_due),
        message: snapshot.message || null
      }
      const run = writeChain.then(async () => {
        // Both live previews and committed-sale projections are bounded
        // latest-only presentation state. The local service verifies sale_id
        // and sources committed money/lines; display delivery never blocks a
        // later financial operation.
        const operationId = globalThis.crypto?.randomUUID?.()
        if (!operationId) throw new Error('The display update could not be identified. Refresh the Till before continuing.')
        const result = /** @type {HposDisplayCommandResultExpectedView|null|undefined} */ (
          await bridge.command({ command: 'customer_display.write', operation_id: operationId, payload })
        )
        if (result?.ok === true && result?.outcome === 'presentation_updated') return result
        if (result?.outcome === 'refused') throw new Error(result.error?.message || 'The local Bar refused the display update.')
        throw new Error('The local Bar did not confirm the display update. Refresh the preview without repeating payment.')
      })
      writeChain = run.catch(() => {})
      return run
    },

    /** @param {{station?: string|undefined, status?: string|undefined}} [filters] @returns {Promise<HposDisplayTicketExpectedView[]>} */
    async listTickets(filters = {}) {
      /** @type {Record<string, unknown>} */
      const query = {}
      if (scope.outletId) query.outlet_id = scope.outletId
      if (filters.station && filters.station !== 'all') query.station = filters.station
      if (filters.status) query.status = filters.status
      const rows = await ops.list('pos.tickets', query)
      return rows.map(mapTicket)
    },

    /** @param {{ticketId: string, status: string, version?: number|null|undefined}} payload @returns {Promise<HposDisplayTicketStatusResultExpectedView>} */
    setTicketStatus(payload) {
      // createHposLocalOps.submit constructs committed/refused envelopes after
      // checking the local command outcome; nested result/error values remain unknown.
      return /** @type {Promise<HposDisplayTicketStatusResultExpectedView>} */ (ops.submit({
        key: `display.ticket.status:${payload.ticketId}:${payload.status}`,
        command: 'ticket.status',
        payload: { ticket_id: payload.ticketId, status: payload.status, expected_version: payload.version ?? null }
      }))
    }
  }
}
