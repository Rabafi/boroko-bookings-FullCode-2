// @ts-check
// Local Bar adapter for the original Reservations & waitlist screens. All
// capacity checks, seat assignments and logical removals are server-authoritative
// atomic commands; the adapter only projects the resulting rows for the UI.
import { createHposLocalOps } from './hposLocalOps.js'
import { createLocalHposFloorApi } from './hposFloorApi.js'

/**
 * @param {any} bridge
 * @param {{outletId?: string|null, storage?: Storage|null}} [scope]
 */
export function createLocalHposReservationsApi(bridge, scope = {}) {
  const ops = createHposLocalOps(bridge, { scopeKey: 'hpos:bar-local:reservations', storage: scope.storage, outletId: scope.outletId })
  const floor = createLocalHposFloorApi(bridge, scope)

  /** @param {Record<string, any>} row */
  const mapReservation = (row) => ({
    id: row.id,
    reservation_date: row.reservation_date,
    reservation_time: row.reservation_time || null,
    duration_minutes: Number(row.duration_minutes || 90),
    customer_name: row.customer_name,
    customer_phone: row.customer_phone || null,
    party_size: Number(row.party_size || 0),
    source: row.source || 'phone',
    notes: row.notes || null,
    status: row.status || 'booked',
    table_ids: Array.isArray(row.table_ids) ? row.table_ids : [],
    reason: row.reason || null,
    version: Number(row.version || 1),
    created_at: row.created_at,
    updated_at: row.updated_at
  })

  /** @param {Record<string, any>} row */
  const mapWaitlist = (row) => ({
    id: row.id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone || null,
    party_size: Number(row.party_size || 0),
    quoted_wait_minutes: row.quoted_wait_minutes == null ? null : Number(row.quoted_wait_minutes),
    notes: row.notes || null,
    waitlist_type: row.waitlist_type || 'walk_in',
    requested_reservation_date: row.requested_reservation_date || null,
    requested_reservation_time: row.requested_reservation_time || null,
    requested_duration_minutes: row.requested_duration_minutes == null ? null : Number(row.requested_duration_minutes),
    status: row.status || 'waiting',
    table_ids: Array.isArray(row.table_ids) ? row.table_ids : [],
    removal_reason: row.removal_reason || null,
    version: Number(row.version || 1),
    created_at: row.created_at
  })

  /** @param {any} result */
  const normalize = (result) => result

  return {
    async listReservations(filters = {}) {
      const query = {}
      if (scope.outletId) query.outlet_id = scope.outletId
      if (filters.from) query.from = filters.from
      if (filters.to) query.to = filters.to
      if (filters.status) query.status = filters.status
      const rows = await ops.list('pos.reservations', query)
      return rows.map(mapReservation)
    },

    async listWaitlist(filters = {}) {
      const query = {}
      if (scope.outletId) query.outlet_id = scope.outletId
      if (filters.include_seated) query.include_seated = true
      const rows = await ops.list('pos.waitlist', query)
      return rows.map(mapWaitlist)
    },

    listTables() { return floor.listTables() },

    createReservation(payload) {
      return normalize(ops.submit({
        key: 'reservation.create',
        command: 'reservation.create',
        payload: {
          customer_name: payload.customer_name,
          customer_phone: payload.customer_phone || null,
          party_size: Number(payload.party_size),
          reservation_date: payload.reservation_date,
          reservation_time: payload.reservation_time || null,
          duration_minutes: Number(payload.duration_minutes || 90),
          source: payload.source || 'phone',
          notes: payload.notes || null,
          table_ids: Array.isArray(payload.table_ids) ? payload.table_ids : []
        }
      }))
    },

    updateReservation(payload) {
      return normalize(ops.submit({
        key: `reservation.update:${payload.reservation_id}`,
        command: 'reservation.update',
        payload: {
          reservation_id: payload.reservation_id,
          customer_name: payload.customer_name,
          customer_phone: payload.customer_phone || null,
          party_size: Number(payload.party_size),
          reservation_date: payload.reservation_date,
          reservation_time: payload.reservation_time || null,
          duration_minutes: Number(payload.duration_minutes || 90),
          notes: payload.notes || null,
          expected_version: payload.expected_version ?? payload.version ?? null
        }
      }))
    },

    reservationAction(payload) {
      return normalize(ops.submit({
        key: `reservation.action:${payload.reservation_id}:${payload.action}`,
        command: 'reservation.action',
        payload: {
          reservation_id: payload.reservation_id,
          action: payload.action,
          table_ids: Array.isArray(payload.table_ids) ? payload.table_ids : [],
          reason: payload.reason || null
        }
      }))
    },

    createWaitlist(payload) {
      return normalize(ops.submit({
        key: 'waitlist.create',
        command: 'waitlist.create',
        payload: {
          customer_name: payload.customer_name,
          customer_phone: payload.customer_phone || null,
          party_size: Number(payload.party_size),
          quoted_wait_minutes: payload.quoted_wait_minutes == null ? null : Number(payload.quoted_wait_minutes),
          notes: payload.notes || null,
          waitlist_type: payload.waitlist_type || 'walk_in',
          requested_reservation_date: payload.requested_reservation_date || null,
          requested_reservation_time: payload.requested_reservation_time || null,
          requested_duration_minutes: payload.requested_duration_minutes == null ? null : Number(payload.requested_duration_minutes)
        }
      }))
    },

    updateWaitlist(payload) {
      return normalize(ops.submit({
        key: `waitlist.update:${payload.waitlist_id}`,
        command: 'waitlist.update',
        payload: {
          waitlist_id: payload.waitlist_id,
          customer_name: payload.customer_name,
          customer_phone: payload.customer_phone || null,
          party_size: Number(payload.party_size),
          quoted_wait_minutes: payload.quoted_wait_minutes == null ? null : Number(payload.quoted_wait_minutes),
          notes: payload.notes || null,
          expected_version: payload.expected_version ?? payload.version ?? null
        }
      }))
    },

    seatWaitlist(payload) {
      return normalize(ops.submit({
        key: `waitlist.seat:${payload.waitlist_id}`,
        command: 'waitlist.seat',
        payload: { waitlist_id: payload.waitlist_id, table_ids: Array.isArray(payload.table_ids) ? payload.table_ids : [] }
      }))
    },

    removeWaitlist(payload) {
      return normalize(ops.submit({
        key: `waitlist.remove:${payload.waitlist_id}`,
        command: 'waitlist.remove',
        payload: { waitlist_id: payload.waitlist_id, reason: payload.reason }
      }))
    }
  }
}
