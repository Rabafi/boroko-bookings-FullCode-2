// @ts-check
// Local Bar adapter for the original Kitchen Stations setup page.
import { createHposLocalOps } from './hposLocalOps.js'

/**
 * @param {any} bridge
 * @param {{outletId?: string|null, storage?: Storage|null}} [scope]
 */
export function createLocalHposStationsApi(bridge, scope = {}) {
  const ops = createHposLocalOps(bridge, { scopeKey: 'hpos:bar-local:stations', storage: scope.storage, outletId: scope.outletId })

  /** @param {Record<string, any>} row */
  const mapStation = (row) => ({
    id: row.id,
    name: row.name,
    type: row.type || 'kitchen',
    enabled: row.enabled !== false,
    version: Number(row.version || 1),
    created_at: row.created_at,
    updated_at: row.updated_at
  })

  return {
    async listStations() {
      const query = { include_disabled: true }
      if (scope.outletId) query.outlet_id = scope.outletId
      const rows = await ops.list('pos.stations', query)
      return rows.map(mapStation)
    },

    saveStation(station) {
      return ops.submit({
        key: `station.save:${station.id || 'new'}`,
        command: 'station.save',
        payload: {
          station_id: station.id || null,
          name: station.name,
          type: station.type || 'kitchen',
          enabled: station.enabled !== false,
          expected_version: station.expected_version ?? station.version ?? null
        }
      })
    },

    deleteStation(stationId) {
      return ops.submit({
        key: `station.delete:${stationId}`,
        command: 'station.delete',
        payload: { station_id: stationId }
      })
    }
  }
}
