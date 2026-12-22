// @ts-check
/**
 * Device timeline join (CC19, bounded).
 * Pure logic joining the Fleet Overview source (get_fleet_health_rollup)
 * and the Devices source (app_get_sync_queue_status) on the scoped pair
 * (lodge_id, device_id) — never on a display name. Each signal keeps its
 * own timestamp: heartbeat (reported_at), last confirmed sync
 * (last_successful_sync_at), queue counts and reconciliation. App version
 * is not reported by either current source, so it stays explicitly
 * unknown (null) instead of being inferred.
 */

export const DEVICE_SOURCE_FLEET = 'fleet-health'
export const DEVICE_SOURCE_SYNC = 'sync-queue'

/** Matches the fleet rollup stale definition (no heartbeat for 24 hours). */
export const DEVICE_STALE_MS = 24 * 60 * 60 * 1000

export const DEVICE_SORT_FIELDS = Object.freeze([
  Object.freeze({ field: 'heartbeatAt', label: 'Heartbeat' }),
  Object.freeze({ field: 'lastSyncAt', label: 'Last confirmed sync' }),
  Object.freeze({ field: 'pending', label: 'Pending' }),
  Object.freeze({ field: 'failed', label: 'Failed' }),
  Object.freeze({ field: 'unresolved', label: 'Unresolved' }),
  Object.freeze({ field: 'version', label: 'App version' })
])

/** @param {unknown} value */
function text(value) {
  if (value === null || value === undefined) return null
  const t = String(value).trim()
  return t || null
}

/** @param {unknown} value */
function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** @param {unknown} value @returns {string|null} */
function isoOrNull(value) {
  const t = text(value)
  if (!t) return null
  const time = new Date(t).getTime()
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/**
 * Scoped join key. Both halves are required: a device_id alone (or a lodge
 * name) must never join rows across companies.
 * @param {unknown} lodgeId
 * @param {unknown} deviceId
 * @returns {string|null}
 */
export function deviceTimelineKey(lodgeId, deviceId) {
  const lodge = text(lodgeId)
  const device = text(deviceId)
  return lodge && device ? `${lodge}|${device}` : null
}

/** @param {Record<string, unknown>} row */
function normalizeOverviewRow(row) {
  return {
    lodgeId: text(row.lodge_id),
    deviceId: text(row.device_id),
    lodgeName: text(row.lodge_name),
    clientType: text(row.client_type),
    heartbeatAt: isoOrNull(row.reported_at),
    lastSyncAt: isoOrNull(row.last_sync_at),
    pending: numOrNull(row.pending_queue),
    failed: numOrNull(row.failed_queue),
    unresolved: numOrNull(row.unresolved),
    syncReady: row.sync_ready === null || row.sync_ready === undefined ? null : row.sync_ready === true,
    stale: row.stale === null || row.stale === undefined ? null : row.stale === true,
    reconciliation: text(row.reconciliation),
    topFaults: Array.isArray(row.top_faults) ? row.top_faults : []
  }
}

/** @param {Record<string, unknown>} row */
function normalizeSyncRow(row) {
  return {
    lodgeId: text(row.lodge_id),
    deviceId: text(row.device_id),
    lodgeName: text(row.lodge_name),
    clientType: text(row.client_type),
    heartbeatAt: isoOrNull(row.reported_at),
    lastSyncAt: isoOrNull(row.last_successful_sync_at),
    pending: numOrNull(row.pending_queue_count),
    failed: numOrNull(row.failed_queue_count),
    unresolved: numOrNull(row.unresolved_local_count),
    syncReady: row.replay_auth_ready === null || row.replay_auth_ready === undefined ? null : row.replay_auth_ready === true,
    stale: null,
    reconciliation: text(row.reconciliation_state),
    topFaults: Array.isArray(row.top_fault_types) ? row.top_fault_types : []
  }
}

/** @param {string|null} a @param {string|null} b */
function latestIso(a, b) {
  if (!a) return b
  if (!b) return a
  return a >= b ? a : b
}

/**
 * Join Overview + Devices rows. Rows missing lodge_id or device_id are
 * never merged (not even with a same-named row); they stay as separate
 * unjoinable entries so the operator can see the coverage gap.
 * @param {{overviewRows?: unknown[], syncRows?: unknown[]}} input
 */
export function joinDeviceTimeline(input = {}) {
  const overviewRows = Array.isArray(input?.overviewRows) ? input.overviewRows : []
  const syncRows = Array.isArray(input?.syncRows) ? input.syncRows : []
  /** @type {Map<string, any>} */
  const byKey = new Map()
  /** @type {any[]} */
  const devices = []
  let droppedRows = 0
  let unjoinableCount = 0

  const addRows = (rows, source, normalize) => {
    rows.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { droppedRows += 1; return }
      const row = normalize(/** @type {Record<string, unknown>} */ (raw))
      const key = deviceTimelineKey(row.lodgeId, row.deviceId)
      if (!key) {
        unjoinableCount += 1
        devices.push({
          ...row,
          entryId: `unjoinable:${source}:${index}`,
          key: null,
          joinable: false,
          heartbeatBySource: { [source]: row.heartbeatAt },
          version: null,
          versionStatus: 'not-reported',
          reportingSources: [source],
          sources: { [DEVICE_SOURCE_FLEET]: source === DEVICE_SOURCE_FLEET, [DEVICE_SOURCE_SYNC]: source === DEVICE_SOURCE_SYNC }
        })
        return
      }
      const existing = byKey.get(key)
      if (!existing) {
        const entry = {
          ...row,
          entryId: key,
          key,
          joinable: true,
          heartbeatBySource: { [source]: row.heartbeatAt },
          version: null,
          versionStatus: 'not-reported',
          reportingSources: [source],
          sources: { [DEVICE_SOURCE_FLEET]: source === DEVICE_SOURCE_FLEET, [DEVICE_SOURCE_SYNC]: source === DEVICE_SOURCE_SYNC }
        }
        byKey.set(key, entry)
        devices.push(entry)
        return
      }
      // Second source for the same scoped device: sync-source counts win
      // when present (they carry the queue fields), timestamps keep the
      // newest evidence per signal, and both sources stay recorded.
      existing.heartbeatBySource[source] = row.heartbeatAt
      existing.heartbeatAt = latestIso(existing.heartbeatAt, row.heartbeatAt)
      existing.lastSyncAt = latestIso(existing.lastSyncAt, row.lastSyncAt)
      if (row.lodgeName) existing.lodgeName = row.lodgeName
      if (row.clientType) existing.clientType = row.clientType
      if (row.pending !== null) existing.pending = row.pending
      if (row.failed !== null) existing.failed = row.failed
      if (row.unresolved !== null) existing.unresolved = row.unresolved
      if (row.syncReady !== null) existing.syncReady = row.syncReady
      if (row.stale !== null) existing.stale = row.stale
      if (row.reconciliation) existing.reconciliation = row.reconciliation
      if (row.topFaults.length) existing.topFaults = row.topFaults
      existing.sources[source] = true
      if (!existing.reportingSources.includes(source)) existing.reportingSources.push(source)
    })
  }

  addRows(overviewRows, DEVICE_SOURCE_FLEET, normalizeOverviewRow)
  addRows(syncRows, DEVICE_SOURCE_SYNC, normalizeSyncRow)
  return { devices, droppedRows, unjoinableCount }
}

/** @param {Record<string, any>} entry @param {string} field @returns {number|null} */
function sortValue(entry, field) {
  if (field === 'heartbeatAt' || field === 'lastSyncAt') {
    const value = entry?.[field]
    if (!value) return null
    const time = new Date(value).getTime()
    return Number.isFinite(time) ? time : null
  }
  if (field === 'version') {
    const value = entry?.version
    return value === null || value === undefined || value === '' ? null : Number.NaN
  }
  const n = numOrNull(entry?.[field])
  return n === null ? null : n
}

/**
 * Sort device rows by one signal. Unknown values sort last in BOTH
 * directions, so a missing heartbeat/sync/version can never look newest.
 * @param {any[]} devices
 * @param {{field?: string, direction?: 'asc'|'desc'}} [sort]
 */
export function sortDeviceTimeline(devices, sort = {}) {
  const field = DEVICE_SORT_FIELDS.some((f) => f.field === sort?.field) ? sort.field : 'heartbeatAt'
  const direction = sort?.direction === 'asc' ? 1 : -1
  return [...(Array.isArray(devices) ? devices : [])].sort((a, b) => {
    const av = sortValue(a, field)
    const bv = sortValue(b, field)
    const aUnknown = av === null || (typeof av === 'number' && Number.isNaN(av))
    const bUnknown = bv === null || (typeof bv === 'number' && Number.isNaN(bv))
    if (aUnknown && bUnknown) return String(a.entryId || '').localeCompare(String(b.entryId || ''))
    if (aUnknown) return 1
    if (bUnknown) return -1
    if (av !== bv) return ((av /** @type {number} */) - (bv /** @type {number} */)) * direction
    return String(a.entryId || '').localeCompare(String(b.entryId || ''))
  })
}

/**
 * @param {{field: string, direction: string}} current
 * @param {string} field
 */
export function nextDeviceSort(current, field) {
  if (current?.field === field) {
    return { field, direction: current.direction === 'desc' ? 'asc' : 'desc' }
  }
  return { field, direction: 'desc' }
}

/**
 * Resolve a device's customer by complete lodge_id only. Accepts a
 * Map<lodgeId, company> or a plain companies array (lodge_id || id).
 * A display-name match is never used.
 * @param {Record<string, any>} device
 * @param {Map<string, any>|any[]|null|undefined} companiesByIdOrList
 */
export function companyForDevice(device, companiesByIdOrList) {
  const lodgeId = text(device?.lodgeId || device?.lodge_id)
  if (!lodgeId || !companiesByIdOrList) return null
  if (companiesByIdOrList instanceof Map) return companiesByIdOrList.get(lodgeId) || null
  if (Array.isArray(companiesByIdOrList)) {
    return companiesByIdOrList.find((c) => String(c?.lodge_id || c?.id || '') === lodgeId) || null
  }
  return null
}

/**
 * Invalidate a drawer selection when scope is lost: the device's company
 * leaves the permitted set, or the device disappears from refreshed rows.
 * Pass null for either input to skip that check (scope not yet known).
 * @param {Record<string, any>|null|undefined} selected
 * @param {any[]|null} devices
 * @param {Iterable<string>|null} permittedLodgeIds
 */
export function pruneStaleDeviceSelection(selected, devices, permittedLodgeIds) {
  if (!selected) return null
  const lodgeId = text(selected.lodgeId || selected.lodge_id)
  if (permittedLodgeIds !== null && permittedLodgeIds !== undefined) {
    const permitted = permittedLodgeIds instanceof Set
      ? permittedLodgeIds
      : new Set([...permittedLodgeIds].map((v) => String(v)))
    if (!lodgeId || !permitted.has(lodgeId)) return null
  }
  if (Array.isArray(devices)) {
    const selectedKey = selected.key || selected.entryId || deviceTimelineKey(selected.lodgeId || selected.lodge_id, selected.deviceId || selected.device_id)
    const stillPresent = devices.some((d) => (d.key || d.entryId) === selectedKey && selectedKey)
    if (!stillPresent) return null
  }
  return selected
}

/**
 * One next step per device, keeping the signals separate: a stale
 * heartbeat with a recent successful sync is a reporting problem, not a
 * queue problem; a fresh heartbeat with failed uploads is the reverse.
 * @param {Record<string, any>|null|undefined} entry
 * @param {{now?: number}} [options]
 */
export function deviceNextStep(entry, options = {}) {
  if (!entry) return { kind: 'unknown', label: 'Select a device to see its evidence.' }
  const now = typeof options?.now === 'number' ? options.now : Date.now()
  const failed = numOrNull(entry.failed ?? entry.failed_queue_count ?? entry.failed_queue)
  const pending = numOrNull(entry.pending ?? entry.pending_queue_count ?? entry.pending_queue)
  const unresolved = numOrNull(entry.unresolved ?? entry.unresolved_local_count)
  const heartbeat = isoOrNull(entry.heartbeatAt || entry.reported_at)
  const lastSync = isoOrNull(entry.lastSyncAt || entry.last_successful_sync_at || entry.last_sync_at)
  const reconciliation = text(entry.reconciliation || entry.reconciliation_state)
  const syncReady = entry.syncReady ?? entry.replay_auth_ready ?? entry.sync_ready
  const heartbeatAge = heartbeat ? now - new Date(heartbeat).getTime() : null
  const lastSyncAge = lastSync ? now - new Date(lastSync).getTime() : null
  const heartbeatStale = heartbeatAge === null || heartbeatAge > DEVICE_STALE_MS

  if (heartbeatAge !== null && heartbeatAge < 0) {
    return { kind: 'unknown', label: 'Heartbeat time is ahead of this clock. Check device time and request a fresh report.' }
  }
  if (!heartbeat && !lastSync) {
    return { kind: 'no-signal', label: 'No report received for this device. Request a fresh report or check the local setup — no signal is not proof of no activity.' }
  }
  if (failed !== null && failed > 0) {
    return { kind: 'failed-queue', label: `${failed} failed upload(s). Review on site using the local runbook. Do not replay financial work from Command Central.` }
  }
  if (reconciliation === 'mismatch') {
    return { kind: 'mismatch', label: 'Reconciliation mismatch reported. Review the local evidence with the customer; Command Central cannot correct local books.' }
  }
  if (unresolved !== null && unresolved > 0) {
    return { kind: 'unresolved', label: `${unresolved} unresolved local item(s). Review the local evidence before further work.` }
  }
  if (heartbeatStale && lastSyncAge !== null && lastSyncAge <= DEVICE_STALE_MS) {
    return { kind: 'stale-heartbeat', label: 'Last confirmed sync succeeded, but the heartbeat is stale. Check whether the app is open and reporting on site — the queue evidence is not current.' }
  }
  if (heartbeatStale) {
    return { kind: 'stale-heartbeat', label: 'Heartbeat is stale. Check whether the app is open on site, then request a fresh report.' }
  }
  if (syncReady === false) {
    return { kind: 'auth-not-ready', label: 'Device reports replay auth is not ready. Follow the local runbook; do not force logout or replay from Command Central.' }
  }
  if (pending !== null && pending > 0) {
    return { kind: 'pending', label: 'Device is reporting with pending uploads. Recheck after the next heartbeat before escalating.' }
  }
  if (failed === null || pending === null || unresolved === null || syncReady !== true || !lastSync ||
      lastSyncAge === null || lastSyncAge < 0 || lastSyncAge > DEVICE_STALE_MS || reconciliation !== 'clear') {
    return { kind: 'unknown', label: 'Some queue, authorization, synchronization or reconciliation evidence is missing. Request a fresh report.' }
  }
  return { kind: 'healthy', label: 'Reported queue and sync signals are clear. App version is not reported by this source.' }
}
