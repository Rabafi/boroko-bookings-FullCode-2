// @ts-check
// Local Bar adapter for the Kitchen boards and the Kitchen Analytics report.
// Ticket transitions use the caller-supplied stable operation ID so a retry
// after an uncertain outcome cannot advance the same ticket twice.
import { createHposLocalOps } from './hposLocalOps.js'
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOCAL_TICKET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOCAL_TICKET_STATES = new Set(['new', 'preparing', 'ready', 'served', 'cancelled'])

/**
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, storage?: Storage|null}} [scope]
 */
export function createLocalHposKitchenApi(bridge, scope = {}) {
  const businessId = String(scope.businessId || '')
  const outletId = String(scope.outletId || '')
  if (!UUID_RE.test(outletId)) throw new Error('The authenticated Bar outlet is unavailable. Refresh before opening the prep board.')
  if (businessId && !UUID_RE.test(businessId)) throw new Error('The authenticated Bar business scope is invalid. Sign in again before opening the prep board.')
  const ops = createHposLocalOps(bridge, { scopeKey: `hpos:bar-local:kitchen:${businessId}:${outletId}`, storage: scope.storage, outletId })

  /** @param {Record<string, any>} row */
  const mapTicket = (row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || !LOCAL_TICKET_ID.test(String(row.id || ''))
      || !LOCAL_TICKET_STATES.has(String(row.status || ''))
      || !['completed', 'voided', 'returned'].includes(String(row.sale_status || ''))
      || !Number.isSafeInteger(row.version) || row.version < 1
      || !Array.isArray(row.items)
      || !Number.isFinite(Date.parse(String(row.created_at || '')))
      || typeof row.sale_voided !== 'boolean') {
      throw new Error('The local prep board returned an incomplete ticket identity or state. Refresh before updating tickets.')
    }
    return {
    id: row.id,
    order_id: row.id,
    order_number: row.order_number || null,
    receipt_number: row.receipt_number || null,
    sale_id: row.sale_id,
    sale_status: row.sale_status,
    sale_voided: row.sale_voided,
    table_name: row.table_name || null,
    table_number: row.table_name || null,
    tab_name: row.service_mode === 'tab' ? row.table_name || 'Tab' : null,
    service_mode: row.service_mode || 'counter',
    station: row.station || 'Unassigned',
    station_id: row.station_id || null,
    status: row.status,
    items: row.items,
    notes: row.notes || null,
    waiter_name: row.waiter_name || null,
    version: row.version,
    created_at: row.created_at,
    started_at: row.started_at || null,
    ready_at: row.ready_at || null,
    served_at: row.served_at || null
    }
  }

  /** @param {{station?: string|null, status?: string|null, from?: string|null, to?: string|null}} filters */
  const filtersFor = (filters = {}) => {
    const query = {}
    if (scope.outletId) query.outlet_id = scope.outletId
    if (filters.station && filters.station !== 'all') query.station = filters.station
    if (filters.status && filters.status !== 'all') query.status = filters.status
    if (filters.from) query.from = filters.from
    if (filters.to) query.to = filters.to
    return query
  }

  return {
    async listTickets(filters = {}) {
    const rows = await loadCompleteBarList(async (name, query) => {
      const result = await bridge.query(name, query)
      if (result?.scope?.outlet_id !== outletId
        || (businessId && result?.scope?.business_id !== businessId)) {
        throw new Error('The local prep ticket read belongs to a different Bar outlet. Sign in again before continuing.')
      }
      return result
    }, 'pos.tickets', filtersFor(filters))
      return rows.map(mapTicket)
    },

    setTicketStatus(payload) {
      return ops.submit({
        key: `ticket.status:${payload.ticketId}:${payload.status}`,
        command: 'ticket.status',
        payload: {
          ticket_id: payload.ticketId,
          status: payload.status,
          expected_version: payload.expectedVersion ?? payload.version ?? null
        }
      })
    },

    async getKitchenTiming(filters = {}) {
      const query = {}
      if (scope.outletId) query.outlet_id = scope.outletId
      if (filters.from) query.from = filters.from
      if (filters.to) query.to = filters.to
      if (filters.station && filters.station !== 'all') query.station = filters.station
      if (query.outlet_id !== outletId) throw new Error('The authenticated local outlet is unavailable. Refresh before opening kitchen timing.')
      const result = await ops.readOne('reports.kitchen_timing', query)
      return Array.isArray(result.data) ? result.data : []
    }
  }
}
