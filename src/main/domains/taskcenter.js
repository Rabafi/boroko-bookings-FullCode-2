/**
 * Task Center domain — Admin Daily Tasks, Global Search, Bulk Actions, Fleet Deep Health, Release Rollout
 * Schema-corrected: settings=lodge/company, bookings=financial truth, real device_health_reports columns
 */
import { state } from '../state.js'
import { getRuntimeProductId } from '../../shared/productIdentity.js'
import { assertDirectReleaseDiscoveryAllowed } from '../barNetworkPolicy.js'

function adminRpc(name, params = {}) {
  return state.adminDb.rpc(name, params)
}

// ── Daily Task Center ──

export async function getAdminToday() {
  try {
    const { data, error } = await adminRpc('app_get_admin_today')
    if (error) throw error
    if (!data || typeof data !== 'object') {
      return { ok: false, error: 'Admin today returned no data', summary: {}, overdue_bookings: [], trials_ending: [], failed_devices: [], urgent_tickets: [], lead_followups: [], recent_payments: [] }
    }
    return data
  } catch (err) {
    console.error('[TaskCenter] getAdminToday error:', err)
    return { ok: false, error: err.message, summary: {}, overdue_bookings: [], trials_ending: [], failed_devices: [], urgent_tickets: [], lead_followups: [], recent_payments: [] }
  }
}

// ── Global Search ──

export async function globalSearch(query, limit = 20) {
  try {
    const { data, error } = await adminRpc('app_global_search', { p_query: query, p_limit: limit })
    if (error) throw error
    if (!data || typeof data !== 'object') return { ok: false, error: 'Global search returned no data', results: [] }
    return data
  } catch (err) {
    console.error('[TaskCenter] globalSearch error:', err)
    return { ok: false, error: err.message, results: [] }
  }
}

// ── Bulk Actions (leads, tickets only — no financial mutations) ──

export async function bulkUpdateStatus(entityType, entityIds, newStatus) {
  try {
    const { data, error } = await adminRpc('app_bulk_update_status', {
      p_entity_type: entityType,
      p_entity_ids: entityIds,
      p_new_status: newStatus
    })
    if (error) throw error
    return data || { ok: true, updated: 0 }
  } catch (err) {
    console.error('[TaskCenter] bulkUpdateStatus error:', err)
    return { ok: false, error: err.message }
  }
}

export async function bulkDelete(entityType, entityIds) {
  try {
    const { data, error } = await adminRpc('app_bulk_delete', {
      p_entity_type: entityType,
      p_entity_ids: entityIds
    })
    if (error) throw error
    return data || { ok: true, deleted: 0 }
  } catch (err) {
    console.error('[TaskCenter] bulkDelete error:', err)
    return { ok: false, error: err.message }
  }
}

export async function bulkNotify(entityType, entityIds, message) {
  try {
    const { data, error } = await adminRpc('app_bulk_notify', {
      p_entity_type: entityType,
      p_entity_ids: entityIds,
      p_message: message
    })
    if (error) throw error
    return data || { ok: true, notified: 0 }
  } catch (err) {
    console.error('[TaskCenter] bulkNotify error:', err)
    return { ok: false, error: err.message }
  }
}

// ── Fleet Deep Health + Update Control ──

export async function getSyncQueueStatus() {
  try {
    const { data, error } = await adminRpc('app_get_sync_queue_status')
    if (error) throw error
    return data || { ok: true, devices: [], stale_count: 0, total_devices: 0 }
  } catch (err) {
    console.error('[TaskCenter] getSyncQueueStatus error:', err)
    return { ok: false, error: err.message, devices: [], stale_count: 0, total_devices: 0 }
  }
}

const CC19_PRODUCT_IDS = new Set(['lodge-camp', 'hotel', 'hospitality-pos'])
const CC19_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export const UNSCOPED_PUSH_REFUSAL = 'Unscoped fleet-wide push is disabled. Use the scoped device push with explicit targets — no notification was sent.'

/**
 * CC19: the legacy unscoped fleet broadcast is retired at this boundary
 * too (never dispatched, even before the hosted retirement deploys), so
 * no caller can accidentally push to every lodge without targets.
 * @param {string} version @param {string} [message] @param {boolean} [force]
 */
export async function pushUpdateNotification(version, message = '', force = false) {
  void version; void message; void force
  return { ok: false, code: 'UNSCOPED_PUSH_DISABLED', error: UNSCOPED_PUSH_REFUSAL }
}

/**
 * CC19 scoped device push: explicit lodge+device targets for one product,
 * immutable operation ID, per-target receipt from the authority. Actor
 * identity is bound by Main (never renderer-supplied).
 * @param {{operation_id?: unknown, product_id?: unknown, version?: unknown, message?: unknown, force?: unknown, targets?: unknown}} payload
 * @param {string|null} [actorEmail]
 */
export async function pushUpdateToDevices(payload = {}, actorEmail = null) {
  try {
    const operationId = String(payload?.operation_id || '').trim()
    if (!CC19_UUID_PATTERN.test(operationId)) throw new Error('A stable operation ID is required before pushing to devices.')
    const productId = String(payload?.product_id || '').trim()
    if (!CC19_PRODUCT_IDS.has(productId)) throw new Error('Choose a valid product for this device push.')
    const version = String(payload?.version || '').trim()
    if (!version || version.length > 32) throw new Error('Enter the version to announce (1-32 characters).')
    const rawTargets = Array.isArray(payload?.targets) ? payload.targets : []
    if (!rawTargets.length || rawTargets.length > 100) throw new Error('Choose between 1 and 100 device targets.')
    const seen = new Set()
    const targets = []
    for (const raw of rawTargets) {
      if (!raw || typeof raw !== 'object') throw new Error('Each device target needs a lodge and device.')
      const lodgeId = String(raw.lodge_id || '').trim().toLowerCase()
      const deviceId = String(raw.device_id || '').trim()
      if (!CC19_UUID_PATTERN.test(lodgeId) || !deviceId || deviceId.length > 128) {
        throw new Error('Each device target needs a valid lodge and device.')
      }
      const key = `${lodgeId}|${deviceId}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({ lodge_id: lodgeId, device_id: deviceId })
    }
    const { data, error } = await adminRpc('cc_push_update_to_devices', {
      p_operation_id: operationId,
      p_product_id: productId,
      p_version: version,
      p_message: String(payload?.message || ''),
      p_force: payload?.force === true,
      p_targets: targets,
      p_actor_email: actorEmail
    })
    if (error) {
      if (/cc_push_update_to_devices|PGRST202|Could not find the function/i.test(String(error.message || '')) || error.code === 'PGRST202') {
        throw new Error('Scoped device push is unavailable until the database device-push update is applied. Nothing was sent.')
      }
      throw error
    }
    if (!data || typeof data !== 'object') return { ok: false, error: 'Scoped device push returned no receipt' }
    return data
  } catch (err) {
    console.error('[TaskCenter] pushUpdateToDevices error:', err)
    return { ok: false, error: err.message }
  }
}

// ── Release Rollout Control ──

// `actorUserId` is ALWAYS supplied by the authenticated main process, never by a renderer field.
export async function createRelease(release, actorUserId = null) {
  try {
    const { data, error } = await adminRpc('app_create_product_release', {
      p_product_id: release.product_id || getRuntimeProductId(),
      p_version: release.version,
      p_release_notes: release.release_notes || '',
      p_channel: release.channel || 'stable',
      p_force_update: release.force_update || false,
      p_min_version: release.min_version || null,
      p_actor_user_id: actorUserId || null
    })
    if (error) throw error
    return data || { ok: false, error: 'Release creation outcome is unknown. Review the release list before retrying.' }
  } catch (err) {
    console.error('[TaskCenter] createRelease error:', err)
    return { ok: false, error: err.message, code: err.code || null }
  }
}

// Legacy update entry point; server enforces verified transitions. Cannot bypass activation.
export async function updateRelease(version, updates = {}, actorUserId = null) {
  try {
    const { data, error } = await adminRpc('app_update_product_release', {
      p_product_id: updates.product_id || getRuntimeProductId(),
      p_version: version,
      ...(updates.rollout_pct !== undefined ? { p_rollout_pct: updates.rollout_pct } : {}),
      ...(updates.status ? { p_status: updates.status } : {}),
      ...(updates.release_notes ? { p_release_notes: updates.release_notes } : {}),
      p_actor_user_id: actorUserId || null,
      ...(updates.operation_id ? { p_operation_id: updates.operation_id } : {}),
      ...(updates.expected_revision !== undefined ? { p_expected_revision: updates.expected_revision } : {})
    })
    if (error) throw error
    return data || { ok: true }
  } catch (err) {
    console.error('[TaskCenter] updateRelease error:', err)
    return { ok: false, error: err.message, code: err.code || null }
  }
}

// ── Release automation: discovery + authoritative activation ──

/** Authorized manual "Check for releases". Discovery only registers + verifies drafts. */
export async function checkForReleases(productId = getRuntimeProductId(), options = {}, actor = {}) {
  try {
    assertDirectReleaseDiscoveryAllowed()
    const { runReleaseDiscovery } = await import('../releases/releaseDiscoveryService.js')
    const yamlModule = await import('js-yaml').catch(() => null)
    if (!state.adminDb) throw new Error('Admin database is not configured')
    return await runReleaseDiscovery({
      db: state.adminDb,
      yamlModule: yamlModule?.default ?? yamlModule,
      productIds: [productId],
      tagOrVersion: options.tagOrVersion || undefined,
      actorKind: 'user',
      actorId: actor.actorId || 'command-central',
      operationId: options.operationId || null,
      token: process.env.GITHUB_TOKEN || process.env.RELEASE_DISCOVERY_GITHUB_TOKEN || undefined
    })
  } catch (err) {
    console.error('[TaskCenter] checkForReleases error:', err)
    return { ok: false, error: err.message, code: err.code || null, results: [{ product_id: productId, ok: false, error: { message: err.message } }] }
  }
}

/** Explicit staged/full approval + pause/resume/percentage/retire. Fresh reauth + master admin enforced by caller. */
export async function applyReleaseAction(params = {}, actorUserId = null) {
  try {
    const { data, error } = await adminRpc('app_release_apply_action', {
      p_product_id: params.product_id,
      p_version: params.version,
      p_action: params.action,
      ...(params.rollout_pct !== undefined && params.rollout_pct !== null ? { p_rollout_pct: params.rollout_pct } : {}),
      ...(params.expected_revision !== undefined && params.expected_revision !== null ? { p_expected_revision: params.expected_revision } : {}),
      ...(params.operation_id ? { p_operation_id: params.operation_id } : {}),
      p_actor_user_id: actorUserId || null,   // derived server-side-channel; renderer cannot set actor
      p_actor_kind: params.actor_kind === 'job' ? 'job' : 'user',
      p_detail: params.detail && typeof params.detail === 'object' ? params.detail : {},
      ...(params.expected_artifact_fingerprint ? { p_expected_artifact_fingerprint: params.expected_artifact_fingerprint } : {})
    })
    if (error) throw error
    return data || { ok: false, error: 'Release action outcome is unknown. Review the release audit before retrying.' }
  } catch (err) {
    console.error('[TaskCenter] applyReleaseAction error:', err)
    return { ok: false, error: err.message, code: err.code || null }
  }
}

/** Read-only updater gate used by the desktop updater (specific product+version+artifact). */
export async function checkReleaseAuthorization(productId, currentVersion, deviceId = null) {
  try {
    // read-only gate; customer machines use the ordinary (anon+session) client, NOT service-role adminDb
    const client = state.supabase || state.adminDb
    if (!client) throw new Error('The client update service is not initialized')
    const { data, error } = await client.rpc('app_check_product_release_authorization', {
      p_product_id: productId || getRuntimeProductId(),
      p_current_version: currentVersion,
      p_device_id: deviceId || null
    })
    if (error) throw error
    return data || { ok: true, authorized: false }
  } catch (err) {
    console.error('[TaskCenter] checkReleaseAuthorization error:', err)
    return { ok: false, authorized: false, error: err.message }
  }
}

export async function getReleaseDiscoveryState(productId = null) {
  try {
    const { data, error } = await adminRpc('app_release_get_discovery_state', { p_product_id: productId || null })
    if (error) throw error
    return data || []
  } catch (err) {
    console.error('[TaskCenter] getReleaseDiscoveryState error:', err)
    return { ok: false, error: err.message, rows: [] }
  }
}

export async function getReleaseAudit(productId, version = null, limit = 100) {
  try {
    const { data, error } = await adminRpc('app_release_get_events', { p_product_id: productId, p_version: version || null, p_limit: limit })
    if (error) throw error
    return data || []
  } catch (err) {
    console.error('[TaskCenter] getReleaseAudit error:', err)
    return { ok: false, error: err.message, rows: [] }
  }
}

export async function checkUpdateAvailability(currentVersion, deviceId = null) {
  try {
    if (!state.supabase) {
      throw new Error('The client update service is not initialized')
    }
    const { data, error } = await state.supabase.rpc('app_check_product_update_availability', {
      p_product_id: getRuntimeProductId(),
      p_current_version: currentVersion,
      ...(deviceId ? { p_device_id: deviceId } : {})
    })
    if (error) throw error
    return data || { ok: true, update_available: false }
  } catch (err) {
    console.error('[TaskCenter] checkUpdateAvailability error:', err)
    return { ok: false, error: err.message, update_available: false }
  }
}

export async function getReleases(productId = getRuntimeProductId()) {
  const { data, error } = await adminRpc('app_get_product_releases', { p_product_id: productId })
  if (error) throw new Error(error.message)
  return data || []
}

// ── Cross-Surface Intelligence ──

function daysAgoIso(days) {
  return new Date(Date.now() - Number(days || 0) * 24 * 60 * 60 * 1000).toISOString()
}

async function safeAdminSelect(table, select, configure = (query) => query) {
  try {
    if (!state.adminDb) throw new Error('Admin database is not configured')
    const query = configure(state.adminDb.from(table).select(select))
    const { data, error } = await query
    if (error) throw error
    return { rows: Array.isArray(data) ? data : [], error: null }
  } catch (err) {
    return { rows: [], error: `${table}: ${err?.message || String(err)}` }
  }
}

function normalizeSurfaceClientType(value = '') {
  const raw = String(value || '').toLowerCase().replace(/[-\s]+/g, '_')
  if (raw === 'pos' || raw === 'legacypos' || raw === 'legacy_pos') return 'legacy_pos'
  if (raw === 'booking_site' || raw === 'bookings_site' || raw === 'online_booking') return 'bookings_site'
  if (raw === 'marketing' || raw === 'marketing_site') return 'marketing_site'
  return raw || 'unknown'
}

function maxIso(rows, fields = ['reported_at', 'last_seen_at', 'created_at', 'updated_at']) {
  let max = 0
  for (const row of rows || []) {
    for (const field of fields) {
      const value = row?.[field]
      if (!value) continue
      const time = new Date(value).getTime()
      if (Number.isFinite(time) && time > max) max = time
    }
  }
  return max ? new Date(max).toISOString() : null
}

function isRecent(value, days = 7) {
  if (!value) return false
  const time = new Date(value).getTime()
  return Number.isFinite(time) && time >= Date.now() - days * 24 * 60 * 60 * 1000
}

function countBy(rows, field, fallback = 'unknown') {
  const counts = {}
  for (const row of rows || []) {
    const key = String(row?.[field] || fallback).trim() || fallback
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}

function deviceIssueCount(rows = []) {
  return rows.reduce((sum, row) => {
    const failed = Number(row.failed_queue_count || 0)
    const unresolved = Number(row.unresolved_local_count || 0)
    const pending = Number(row.pending_queue_count || 0)
    const mismatch = String(row.reconciliation_state || '').toLowerCase() === 'mismatch' ? 1 : 0
    const stale = !isRecent(row.reported_at, 2) ? 1 : 0
    return sum + failed + unresolved + mismatch + stale + (pending > 25 ? 1 : 0)
  }, 0)
}

// CC18: every surface read is explicitly capped and windowed. When a
// source returns the cap, its counts are lower bounds, never totals, and
// the coverage entry says so instead of silently presenting a subset.
const SURFACE_SOURCE_LIMIT = 1000

function surfaceCoverage(res, source, windowDays, limit = SURFACE_SOURCE_LIMIT) {
  const rowsReturned = Array.isArray(res?.rows) ? res.rows.length : 0
  return {
    source,
    window_days: windowDays,
    limit,
    rows_returned: rowsReturned,
    capped: rowsReturned >= limit,
    error: res?.error || null
  }
}

// Heartbeat, last confirmed sync, app version and usage are separate
// signals. Neither current source reports an app version, so it stays
// explicitly not-reported rather than being inferred from activity.
function surfaceSignals({ deviceRows = [], usageLabel = null, usageValue = null }) {
  return {
    heartbeat_at: maxIso(deviceRows, ['reported_at']),
    last_successful_sync_at: maxIso(deviceRows, ['last_successful_sync_at']),
    app_version: null,
    app_version_status: 'not-reported',
    usage: usageLabel ? { label: usageLabel, value: Number(usageValue || 0) } : null
  }
}

function buildSurface({ id, label, description, primaryMetric, secondaryMetric, rows = [], issues = 0, lastSeen = null, status = 'unknown', details = {}, signals = null, emptyStatus = 'unknown' }) {
  const issueCount = Number(issues || 0)
  // No signal is unknown, not quiet: absence of a report must never be
  // presented as proof of no activity. Event sources with a successful
  // bounded window query may pass emptyStatus 'quiet' explicitly.
  const inferredStatus = status !== 'unknown'
    ? status
    : issueCount > 0
      ? 'attention'
      : (Number(primaryMetric?.value || 0) > 0 || lastSeen ? 'healthy' : emptyStatus)
  return {
    id,
    label,
    description,
    status: inferredStatus,
    issue_count: issueCount,
    last_seen_at: lastSeen || maxIso(rows),
    primary_metric: primaryMetric || { label: 'Records', value: rows.length },
    secondary_metric: secondaryMetric || null,
    signals: signals || null,
    details
  }
}

export async function getSurfaceIntelligence() {
  const since30 = daysAgoIso(30)
  const since90 = daysAgoIso(90)
  const [
    deviceRes,
    sessionRes,
    userRes,
    bookingRes,
    posRes,
    leadRes,
    ticketRes
  ] = await Promise.all([
    safeAdminSelect(
      'device_health_reports',
      'lodge_id, device_id, client_type, reported_at, pending_queue_count, failed_queue_count, unresolved_local_count, replay_auth_ready, last_successful_sync_at, reconciliation_state, top_fault_types, raw_summary',
      (query) => query.order('reported_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'app_sessions',
      'id, session_type, lodge_id, role, created_at, last_seen_at, expires_at, revoked_at',
      (query) => query.gte('last_seen_at', since30).order('last_seen_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'users',
      'id, lodge_id, role, status, pwa_enabled, last_desktop_sign_in_at, last_pwa_sign_in_at, last_activity_at, created_at',
      (query) => query.order('created_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'bookings',
      'id, lodge_id, status, payment_status, total_amount, amount_paid, source, created_at, check_in, check_out',
      (query) => query.gte('created_at', since90).order('created_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'pos_orders',
      'id, lodge_id, status, total, created_at, completed_at, payment_method, outlet_id',
      (query) => query.gte('created_at', since30).order('created_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'marketing_leads',
      'id, lodge_name, source, status, stage, created_at',
      (query) => query.gte('created_at', since90).order('created_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    ),
    safeAdminSelect(
      'support_tickets',
      'id, lodge_id, status, priority, category, created_at, updated_at',
      (query) => query.gte('created_at', since90).order('created_at', { ascending: false }).limit(SURFACE_SOURCE_LIMIT)
    )
  ])

  const deviceRows = deviceRes.rows.map((row) => ({ ...row, client_type: normalizeSurfaceClientType(row.client_type) }))
  const sessions = sessionRes.rows
  const users = userRes.rows
  const bookings = bookingRes.rows
  const posOrders = posRes.rows
  const leads = leadRes.rows
  const tickets = ticketRes.rows
  const errors = [deviceRes, sessionRes, userRes, bookingRes, posRes, leadRes, ticketRes]
    .map((res) => res.error)
    .filter(Boolean)
  // Independent coverage per source: window, cap and whether the cap was
  // hit. A capped source makes every count derived from it a lower bound.
  const coverage = [
    surfaceCoverage(deviceRes, 'device_health_reports', null),
    surfaceCoverage(sessionRes, 'app_sessions', 30),
    surfaceCoverage(userRes, 'users', null),
    surfaceCoverage(bookingRes, 'bookings', 90),
    surfaceCoverage(posRes, 'pos_orders', 30),
    surfaceCoverage(leadRes, 'marketing_leads', 90),
    surfaceCoverage(ticketRes, 'support_tickets', 90)
  ]

  const desktopDevices = deviceRows.filter((row) => row.client_type === 'desktop')
  const legacyDevices = deviceRows.filter((row) => ['legacy_pos', 'pos'].includes(row.client_type))
  const pwaDevices = deviceRows.filter((row) => row.client_type === 'pwa')
  const desktopSessions = sessions.filter((row) => row.session_type === 'desktop' && !row.revoked_at)
  const pwaSessions = sessions.filter((row) => row.session_type === 'pwa' && !row.revoked_at)
  const pwaUsers = users.filter((row) => row.pwa_enabled === true && String(row.status || 'active') === 'active')
  const recentPwaUsers = pwaUsers.filter((row) => isRecent(row.last_pwa_sign_in_at, 30))
  const onlineBookings = bookings.filter((row) => !['desktop', ''].includes(String(row.source || '').toLowerCase()))
  const pendingBookings = bookings.filter((row) => String(row.status || '').toLowerCase() === 'pending')
  const unpaidBookings = bookings.filter((row) => ['unpaid', 'partial', ''].includes(String(row.payment_status || '').toLowerCase()))
  const activeTickets = tickets.filter((row) => ['open', 'in_progress', 'acknowledged'].includes(String(row.status || '').toLowerCase()))
  const hotLeads = leads.filter((row) => !['won', 'lost', 'dropped'].includes(String(row.stage || row.status || '').toLowerCase()))

  const surfaces = [
    buildSurface({
      id: 'desktop',
      label: 'Desktop App',
      description: 'Installed lodge desktop clients, sync health, and active office sessions.',
      rows: [...desktopDevices, ...desktopSessions],
      issues: deviceIssueCount(desktopDevices),
      primaryMetric: { label: 'Reporting devices', value: desktopDevices.length },
      secondaryMetric: { label: 'Active sessions in 30d', value: desktopSessions.length },
      signals: surfaceSignals({ deviceRows: desktopDevices, usageLabel: 'Active sessions (30d)', usageValue: desktopSessions.length }),
      details: {
        reconciliation: countBy(desktopDevices, 'reconciliation_state'),
        sessions_by_role: countBy(desktopSessions, 'role')
      }
    }),
    buildSurface({
      id: 'legacy_pos',
      label: 'Legacy POS',
      description: 'POS terminals, offline queue pressure, and recent bar/restaurant sales activity.',
      rows: [...legacyDevices, ...posOrders],
      issues: deviceIssueCount(legacyDevices),
      primaryMetric: { label: 'POS orders in 30d', value: posOrders.length },
      secondaryMetric: { label: 'Reporting POS devices', value: legacyDevices.length },
      signals: surfaceSignals({ deviceRows: legacyDevices, usageLabel: 'POS orders (30d)', usageValue: posOrders.length }),
      details: {
        order_status: countBy(posOrders, 'status'),
        payment_methods: countBy(posOrders, 'payment_method'),
        sales_total: posOrders.reduce((sum, row) => sum + Number(row.total || 0), 0)
      }
    }),
    buildSurface({
      id: 'pwa',
      label: 'Manager PWA',
      description: 'Mobile manager access, PWA sessions, and enabled staff coverage.',
      rows: [...pwaDevices, ...pwaSessions, ...pwaUsers],
      issues: deviceIssueCount(pwaDevices),
      primaryMetric: { label: 'PWA-enabled users', value: pwaUsers.length },
      secondaryMetric: { label: 'Recent PWA users', value: recentPwaUsers.length },
      signals: surfaceSignals({ deviceRows: pwaDevices, usageLabel: 'PWA sessions (30d)', usageValue: pwaSessions.length }),
      details: {
        sessions_30d: pwaSessions.length,
        users_by_role: countBy(pwaUsers, 'role')
      }
    }),
    buildSurface({
      id: 'bookings_site',
      label: 'Bookings Site',
      description: 'Website/online booking intake, pending requests, and unpaid booking exposure.',
      rows: onlineBookings.length ? onlineBookings : bookings,
      issues: pendingBookings.length,
      primaryMetric: { label: 'Online bookings in 90d', value: onlineBookings.length },
      secondaryMetric: { label: 'Pending review', value: pendingBookings.length },
      emptyStatus: 'quiet',
      signals: surfaceSignals({ usageLabel: 'Online bookings (90d)', usageValue: onlineBookings.length }),
      details: {
        booking_sources: countBy(bookings, 'source'),
        unpaid_or_partial: unpaidBookings.length
      }
    }),
    buildSurface({
      id: 'marketing_site',
      label: 'Marketing Site',
      description: 'Lead capture, campaign sources, and active sales pipeline intake.',
      rows: leads,
      issues: hotLeads.filter((row) => !isRecent(row.created_at, 14)).length,
      primaryMetric: { label: 'Leads in 90d', value: leads.length },
      secondaryMetric: { label: 'Open pipeline', value: hotLeads.length },
      emptyStatus: 'quiet',
      signals: surfaceSignals({ usageLabel: 'Leads (90d)', usageValue: leads.length }),
      details: {
        lead_sources: countBy(leads, 'source'),
        lead_stages: countBy(leads, 'stage')
      }
    }),
    buildSurface({
      id: 'support',
      label: 'Support Desk',
      description: 'Client issues, bugs, upgrade requests, and follow-up workload.',
      rows: tickets,
      issues: activeTickets.length,
      primaryMetric: { label: 'Tickets in 90d', value: tickets.length },
      secondaryMetric: { label: 'Active tickets', value: activeTickets.length },
      emptyStatus: 'quiet',
      signals: surfaceSignals({ usageLabel: 'Tickets (90d)', usageValue: tickets.length }),
      details: {
        by_status: countBy(tickets, 'status'),
        by_priority: countBy(tickets, 'priority'),
        by_category: countBy(tickets, 'category')
      }
    })
  ]

  return {
    ok: errors.length === 0,
    generated_at: new Date().toISOString(),
    errors,
    coverage,
    surfaces,
    totals: {
      reporting_devices: deviceRows.length,
      sessions_30d: sessions.length,
      pwa_enabled_users: pwaUsers.length,
      bookings_90d: bookings.length,
      pos_orders_30d: posOrders.length,
      leads_90d: leads.length,
      tickets_90d: tickets.length,
      attention_count: surfaces.reduce((sum, surface) => sum + Number(surface.issue_count || 0), 0),
      capped_sources: coverage.filter((entry) => entry.capped).map((entry) => entry.source)
    }
  }
}
