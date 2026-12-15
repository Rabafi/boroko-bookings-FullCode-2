// @ts-check
// Local Bar adapter for the original Kitchen Stations setup page.
import { createHposLocalOps } from './hposLocalOps.js'
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STATION_TYPES = new Set(['kitchen', 'bar', 'prep', 'other'])

/**
 * @param {any} bridge
 * @param {{businessId?: string|null, outletId?: string|null, storage?: Storage|null}} [scope]
 */
export function createLocalHposStationsApi(bridge, scope = {}) {
  const businessId = String(scope.businessId || '')
  const outletId = String(scope.outletId || '')
  if (!UUID_RE.test(outletId)) throw new Error('The authenticated Bar outlet is unavailable. Refresh the local session before loading stations.')
  if (businessId && !UUID_RE.test(businessId)) throw new Error('The authenticated Bar business scope is invalid. Sign in again before loading stations.')
  const ops = createHposLocalOps(bridge, { scopeKey: `hpos:bar-local:stations:${businessId}:${outletId}`, storage: scope.storage, outletId })

  /** @param {Record<string, any>} row */
  const mapStation = (row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || !UUID_RE.test(String(row.id || ''))
      || typeof row.name !== 'string' || !row.name.trim() || row.name.length > 120
      || !STATION_TYPES.has(String(row.type || ''))
      || typeof row.enabled !== 'boolean'
      || !Number.isSafeInteger(row.version) || row.version < 1
      || !Number.isFinite(Date.parse(String(row.created_at || '')))
      || !Number.isFinite(Date.parse(String(row.updated_at || '')))) {
      throw new Error('The local station list is incomplete. Refresh before changing station routing.')
    }
    return { id: row.id, name: row.name, type: row.type, enabled: row.enabled,
      version: row.version, created_at: row.created_at, updated_at: row.updated_at }
  }

  return {
    async listStations() {
      const query = { include_disabled: true }
      query.outlet_id = outletId
      const rows = await loadCompleteBarList(async (name, filters) => {
        const result = await bridge.query(name, filters)
        if (result?.scope?.outlet_id !== outletId
          || (businessId && result?.scope?.business_id !== businessId)) {
          throw new Error('The local station list belongs to a different Bar outlet. Sign in again before continuing.')
        }
        return result
      }, 'pos.stations', query)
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

    deleteStation(stationId, expectedVersion) {
      if (!UUID_RE.test(String(stationId || '')) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new Error('Refresh the selected station before removing it.')
      }
      return ops.submit({
        key: `station.delete:${stationId}`,
        command: 'station.delete',
        payload: { station_id: stationId, expected_version: expectedVersion }
      })
    }
  }
}
