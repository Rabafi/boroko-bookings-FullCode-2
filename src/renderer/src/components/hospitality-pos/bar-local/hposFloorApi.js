// @ts-check
// Local Bar adapter for the live Floor plan and the original Table setup page.
// Reads server-derived occupancy from pos.tables; writes use the atomic,
// version-checked table.save command.
import { createHposLocalOps } from './hposLocalOps.js'

/**
 * @param {any} bridge
 * @param {{outletId?: string|null, storage?: Storage|null}} [scope]
 */
export function createLocalHposFloorApi(bridge, scope = {}) {
  const ops = createHposLocalOps(bridge, { scopeKey: 'hpos:bar-local:floor', storage: scope.storage, outletId: scope.outletId })

  /** @param {Record<string, any>} row */
  const mapTable = (row) => ({
    id: row.id,
    table_number: row.table_number,
    name: row.name || row.table_number,
    seats: Number(row.seats || 0),
    area: row.area || 'Main dining',
    active: row.active !== false,
    version: Number(row.version || 1),
    status: ['occupied', 'reserved', 'available'].includes(row.status) ? row.status : 'available',
    tab: row.tab || null,
    reservation: row.reservation || null,
    outlet_id: scope.outletId || null,
    financial_complete: true
  })

  return {
    async listTables() {
      const rows = await ops.list('pos.tables', scope.outletId ? { outlet_id: scope.outletId } : {})
      return rows.map(mapTable)
    },

    async saveTable(request) {
      const payload = {
        table_id: request.id || null,
        table_number: String(request.table_number ?? request.name ?? '').trim(),
        name: String(request.name ?? request.table_number ?? '').trim() || null,
        seats: Number(request.seats),
        area: request.area || null,
        active: request.active !== false,
        expected_version: request.expected_version ?? request.version ?? null
      }
      return ops.submit({ key: `table.save:${payload.table_id || 'new'}`, command: 'table.save', payload })
    },

    async archiveTable(table) {
      return this.saveTable({
        id: table.id,
        table_number: table.table_number || table.name,
        name: table.name || table.table_number,
        seats: table.seats,
        area: table.area,
        active: false,
        expected_version: table.version
      })
    }
  }
}
