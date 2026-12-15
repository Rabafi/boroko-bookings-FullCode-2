import { state } from '../state.js';
import { captureReadScope, assertReadScopeCurrent, isReadScopeCurrent } from './readScope.js';
// Login can start cache hydration after binding the backend client but before
// publishing currentUser. Pin its business, cache directory and authenticated
// client; that same client's initial actor publication must not cancel hydration.
import { normalizeUserRecord } from './shared.js';
import { readCache, writeCache } from './cacheStore.js';
import { broadcastSyncStatus } from './connectivity.js';
import { mergeSessionUserScope } from './authCache.js';
import { mergeRemoteBookingsWithLocalState } from './bookingMerge.js';
import { mergeRemotePosOrdersWithLocalState } from './posMerge.js';
import { applyQueuedPosInventoryReservations, applyQueuedDayUseInventoryReservations } from './posOffline.js';
import { mergeRemoteInventoryWithLocalState } from './inventoryMerge.js';
import { mergeRemoteQuotationsWithLocalState } from './quotationMerge.js';
import { mergeDayUseChargeMarkers } from './dayUseChargeMarkers.js';
import { getRuntimeProductId } from '../../shared/productIdentity.js';
import { EVENT_BOOKING_CACHE_MAX_ROWS, EVENT_BOOKING_CACHE_PAGE_SIZE, EVENT_BOOKING_CACHE_SELECT } from './eventBookingProjection.js';

/** Error-like values are read as-is; this type view does not validate them. */
/** Existing thrown errors expose string messages; this view does not validate arbitrary errors. */
/** @typedef {{message?: string}} SyncRefreshErrorExpectedView */

const SYNC_REFRESH_RETRY_BASE_DELAY_MS = 5_000;
const SYNC_REFRESH_RETRY_MAX_DELAY_MS = 60_000;
const USER_SELECT = 'id, auth_user_id, name, email, role, status, lodge_id, created_at, last_sign_in_at, last_desktop_sign_in_at, last_pwa_sign_in_at, last_activity_at, invite_sent_at, password_updated_at, pwa_enabled, pwa_password_set_at, pwa_disabled_reason, pwa_password_reset_by, allowed_outlet_ids, pin_hash, capability_overrides';
const LEGACY_USER_SELECT = 'id, auth_user_id, name, email, role, lodge_id, created_at, pwa_enabled, pwa_password_set_at, pwa_disabled_reason, pwa_password_reset_by, allowed_outlet_ids, pin_hash';
const BOOKING_LIST_SELECT = 'id, customer_id, room_id, check_in, check_out, adults, children, tents_count, vehicles_count, accommodation_kind, total_amount, status, payment_status, amount_paid, charges_total, deposit_amount, notes, is_exclusive_event, invoice_number, created_at, updated_at, created_by, payment_method, source, quotation_id, event_daily_rate, corporate_account_id';
const BOOKING_LIST_SELECT_LEGACY = 'id, customer_id, room_id, check_in, check_out, adults, children, total_amount, status, payment_status, amount_paid, charges_total, deposit_amount, notes, is_exclusive_event, invoice_number, created_at, updated_at, created_by, payment_method, source, quotation_id, event_daily_rate';
const INVENTORY_ITEM_SELECT = 'id, name, category, unit, current_stock, reorder_level, selling_price, outlet_id, latest_unit_cost, lodge_id, created_at, updated_at, sku, barcode, is_active';
const INVENTORY_ITEM_LEGACY_SELECT = 'id, name, category, unit, current_stock, reorder_level, selling_price, outlet_id, latest_unit_cost, lodge_id, created_at';
const INVENTORY_PURCHASE_SELECT = 'id, item_id, quantity_purchased, unit_cost, total_cost, supplier, date, notes, lodge_id, created_at, updated_at';
const POOL_DAY_USE_SELECT = 'id, lodge_id, date, guest_name, phone, adults, children, fee_per_adult, fee_per_child, template_key, template_name, activity_type, includes_pool, includes_facility_access, includes_braai, status, start_time, end_time, duration_hours, pricing_mode, flat_fee, hourly_rate, package_name, package_fee, base_total, extras_total, extras, total, deposit_amount, balance_due, resource_key, resource_name, resource_type, service_notes, payment_method, notes, created_at, updated_at, created_by';
const MAINTENANCE_TICKET_SELECT = 'id, room_id, title, issue, description, status, priority, reported_date, labour_cost, parts_cost, total_cost, vendor_name, cost_notes, completed_at, created_at, updated_at, rooms(room_number, room_type)';
const MAINTENANCE_TICKET_LEGACY_SELECT = 'id, room_id, title, description, status, priority, reported_date, labour_cost, parts_cost, total_cost, vendor_name, cost_notes, created_at, rooms(room_number, room_type)';
const BOOKING_PAGE_SIZE = 1000;
const BOOKING_REFRESH_MAX_ROWS = 10000;
const CACHE_REFRESH_CONCURRENCY = 3;
const FULL_CACHE_NAMES = Object.freeze([
  'users',
  'rooms',
  'customers',
  'bookings',
  'booking-invoice-groups',
  'booking-invoice-group-lines',
  'maintenance',
  'inventory-items',
  'inventory-purchases',
  'inventory-stocktakes',
  'quotations',
  'conference-bookings',
  'event-line-items',
  'pool-day-use',
  'pos-orders',
  'pos-shifts',
  'pos-menu-items',
  'outlets',
  'expenses',
  'booking-charges',
  'room-rate-overrides',
  'customer-credit-summary',
  'supply-items',
  'supply-purchases',
  'room-supply-stock',
  'room-supply-movements',
  'room-supply-allocations',
  'supply-stocktakes',
  'room-supply-stocktakes'
]);
const RESTAURANT_CACHE_NAMES = Object.freeze([
  'users',
  'customers',
  'inventory-items',
  'inventory-purchases',
  'inventory-stocktakes',
  'pos-orders',
  'pos-shifts',
  'pos-menu-items',
  'outlets',
  'expenses',
  'customer-credit-summary'
]);
const PRESERVE_PENDING_LOCAL_CACHE_NAMES = new Set([
  'booking-charges',
  'room-rate-overrides',
  'event-line-items',
  'expenses',
  'maintenance',
  'inventory-purchases',
  'inventory-stocktakes',
  'supply-items',
  'supply-purchases',
  'room-supply-stock',
  'room-supply-movements',
  'room-supply-allocations',
  'supply-stocktakes',
  'room-supply-stocktakes'
]);

// Infrastructure installs `state.supabase` before online cache refresh is
// reachable. These direct type views preserve the existing property access
// (including its existing failure if the client is absent); they add no guard.

/** @param {string[]} [names] */
function uniqueSyncNames(names = []) {
  return [...new Set((names || []).filter(Boolean))];
}

/** @param {string} name */
function isSyncRefreshStaleFor(name) {
  return state.syncRefreshState.stale && state.syncRefreshState.names.includes(name);
}

/** @param {string[]} [names] @param {string} [errorMessage] */
function markSyncRefreshStale(names = [], errorMessage = 'Cache refresh failed.') {
  const mergedNames = uniqueSyncNames([...state.syncRefreshState.names, ...names]);
  state.syncRefreshState = {
    stale: mergedNames.length > 0,
    names: mergedNames,
    attempts: Math.max(1, Number(state.syncRefreshState.attempts || 0)),
    lastError: String(errorMessage || 'Cache refresh failed.'),
    lastFailedAt: new Date().toISOString()
  };
  broadcastSyncStatus();
}

/** @param {string[]} [names] */
function clearSyncRefreshStale(names = []) {
  if (!state.syncRefreshState.stale) return;
  const clearNames = new Set(uniqueSyncNames(names));
  const remainingNames = clearNames.size === 0 ?
  [] :
  state.syncRefreshState.names.filter((name) => !clearNames.has(name));
  state.syncRefreshState = {
    stale: remainingNames.length > 0,
    names: remainingNames,
    attempts: remainingNames.length > 0 ? state.syncRefreshState.attempts : 0,
    lastError: remainingNames.length > 0 ? state.syncRefreshState.lastError : '',
    lastFailedAt: remainingNames.length > 0 ? state.syncRefreshState.lastFailedAt : null
  };
  if (!state.syncRefreshState.stale && state.syncRefreshRetryTimer) {
    clearTimeout(state.syncRefreshRetryTimer);
    state.syncRefreshRetryTimer = null;
  }
  broadcastSyncStatus();
}

/** @param {unknown} error */
function isLegacyUserSchemaError(error) {
  const message = String((/** @type {SyncRefreshErrorExpectedView|null|undefined} */ (error))?.message || '');
  return /column users\.(status|last_sign_in_at|last_desktop_sign_in_at|last_pwa_sign_in_at|last_activity_at|invite_sent_at|password_updated_at|capability_overrides) does not exist/i.test(message);
}

/** @param {unknown} error */
function isMissingInventoryCompatibilityColumnError(error) {
  return /column\s+inventory_items\.(barcode|is_active|sku|updated_at)\s+does\s+not\s+exist/i.test(String((/** @type {SyncRefreshErrorExpectedView|null|undefined} */ (error))?.message || ''));
}

/** @param {unknown} error */
function isMaintenanceTicketSchemaCompatibilityError(error) {
  return /column maintenance_tickets\.(issue|completed_at|updated_at) does not exist/i.test(String((/** @type {SyncRefreshErrorExpectedView|null|undefined} */ (error))?.message || ''));
}

/** @param {{title?: unknown, issue?: unknown, description?: unknown, notes?: unknown, completed_at?: unknown, updated_at?: unknown, created_at?: unknown}} [row] */
function normalizeMaintenanceTicketRowForCache(row = {}) {
  return {
    ...row,
    title: row.title || row.issue || '',
    issue: row.issue || row.title || '',
    description: row.description || row.notes || '',
    completed_at: row.completed_at || null,
    updated_at: row.updated_at || row.created_at || null
  };
}

/** @param {string} name @param {Array<Record<string, unknown>>} [rows] */
function mergeRemoteRowsPreservingPendingLocal(name, rows = []) {
  const localPending = /** @type {Array<Record<string, unknown>>} */ (readCache(name) || []).filter((row) =>
  row?._pending_sync === true ||
  row?._deleted_offline === true ||
  row?._sync_state === 'pending');
  const pendingIds = new Set(localPending.map((row) => row?.id).filter(Boolean));
  return [
    ...localPending,
    ...(rows || []).filter((row) => !pendingIds.has(row?.id))
  ];
}

async function fetchUsersForRefresh() {
  const primary = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .from('users')
    .select(USER_SELECT)
    .eq('lodge_id', state.lodgeId)
    .order('name');
  if (!primary.error || !isLegacyUserSchemaError(primary.error)) {
    return primary;
  }
  return /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .from('users')
    .select(LEGACY_USER_SELECT)
    .eq('lodge_id', state.lodgeId)
    .order('name');
}

async function fetchInventoryItemsForRefresh() {
  const primary = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('inventory_items').select(INVENTORY_ITEM_SELECT).eq('lodge_id', state.lodgeId).order('category').order('name').limit(500);
  if (!primary.error || !isMissingInventoryCompatibilityColumnError(primary.error)) {
    return primary;
  }
  const legacy = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('inventory_items').select(INVENTORY_ITEM_LEGACY_SELECT).eq('lodge_id', state.lodgeId).order('category').order('name').limit(500);
  return legacy.error ? legacy : {
    data: (legacy.data || []).map((/** @type {Record<string, unknown> & {created_at?: unknown, updated_at?: unknown}} */ row) => ({
      ...row,
      updated_at: row.updated_at || row.created_at || null,
      sku: null,
      barcode: null,
      is_active: true
    })),
    error: null
  };
}

async function fetchMaintenanceForRefresh() {
  const primary = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .from('maintenance_tickets')
    .select(MAINTENANCE_TICKET_SELECT)
    .eq('lodge_id', state.lodgeId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (!primary.error || !isMaintenanceTicketSchemaCompatibilityError(primary.error)) {
    return primary;
  }
  const legacy = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
    .from('maintenance_tickets')
    .select(MAINTENANCE_TICKET_LEGACY_SELECT)
    .eq('lodge_id', state.lodgeId)
    .order('created_at', { ascending: false })
    .limit(200);
  return legacy.error ? legacy : {
    data: (legacy.data || []).map(normalizeMaintenanceTicketRowForCache),
    error: null
  };
}

async function fetchBookingsForRefresh() {
  const rows = [];
  for (let from = 0; from < BOOKING_REFRESH_MAX_ROWS; from += BOOKING_PAGE_SIZE) {
    const to = Math.min(from + BOOKING_PAGE_SIZE - 1, BOOKING_REFRESH_MAX_ROWS - 1);
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
      .from('bookings')
      .select(`${BOOKING_LIST_SELECT}, customers(name, phone, email), rooms(room_number, room_type, rate_per_night)`)
      .eq('lodge_id', state.lodgeId)
      .order('check_in', { ascending: false })
      .range(from, to);
    if (error) return { data: rows, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < to - from + 1) break;
  }
  return { data: rows, error: null };
}

async function fetchConferenceBookingsForRefresh() {
  const rows = [];
  for (let from = 0; from < EVENT_BOOKING_CACHE_MAX_ROWS; from += EVENT_BOOKING_CACHE_PAGE_SIZE) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
      .from('conference_bookings')
      .select(EVENT_BOOKING_CACHE_SELECT)
      .eq('lodge_id', state.lodgeId)
      .order('booking_date', { ascending: false })
      .order('start_time', { ascending: true })
      .range(from, from + EVENT_BOOKING_CACHE_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < EVENT_BOOKING_CACHE_PAGE_SIZE) return { data: rows, error: null };
  }
  return {
    data: null,
    error: new Error('The event cache exceeds the supported read size; the previous complete cache was retained.')
  };
}

/** @param {...string} names */
async function refreshCacheStrict(...names) {
  if (!state.lodgeId) return;
  const scope = captureReadScope({ includeActor: false });
  if (!state.replayAuthReady && !state.backendSession?.token && !state.currentUser?.isMasterAdmin) {
    markSyncRefreshStale(names, 'Waiting for sign-in before refreshing live data.');
    return;
  }
  const fetchers = {
    users: () => fetchUsersForRefresh(),
    rooms: () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('rooms').select('id, room_number, room_type, rate_per_night, max_occupancy, status, amenities, description, photo, photos, lodge_id, created_at, updated_at, housekeeping_status, housekeeping_notes').eq('lodge_id', state.lodgeId).order('room_number').limit(200),
    customers: () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('customers').select('id, name, email, phone, id_number, nationality, created_at, updated_at, is_blacklisted, blacklist_reason, lodge_id').eq('lodge_id', state.lodgeId).order('name').limit(500),
    bookings: () => fetchBookingsForRefresh(),
    maintenance: () => fetchMaintenanceForRefresh(),
    'inventory-items': () => fetchInventoryItemsForRefresh(),
    'inventory-purchases': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('inventory_purchases').select(INVENTORY_PURCHASE_SELECT).eq('lodge_id', state.lodgeId).order('date', { ascending: false }).limit(500),
    'inventory-stocktakes': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('inventory_stocktakes').select('*, outlets(name, type)').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(100),
    'booking-charges': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('booking_charges').select('*, outlets(name)').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(1000),
    'room-rate-overrides': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('room_rate_overrides').select('*').eq('lodge_id', state.lodgeId).order('start_date').limit(500),
    'customer-credit-summary': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('get_customer_credit_summary', {
      p_lodge_id: state.lodgeId,
      p_search: null,
      p_limit: 1000,
      p_offset: 0
    }),
    quotations: () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('quotations').select('id, customer_id, customer_name, customer_phone, room_id, room_name, check_in, check_out, adults, children, subtotal, tax_amount, total_amount, currency, notes, status, valid_until, quotation_number, created_at, updated_at, created_by, lodge_id, parent_quotation_id, converted_booking_id, quotation_type, event_name, event_daily_rate').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(200),
    'conference-bookings': () => fetchConferenceBookingsForRefresh(),
    'event-line-items': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('event_booking_line_items').select('*').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(1000),
    'pool-day-use': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('pool_day_use').select(POOL_DAY_USE_SELECT).eq('lodge_id', state.lodgeId).order('date', { ascending: false }).limit(500),
    expenses: () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('expenses').select('id, date, category, description, amount, outlet_id, created_at, updated_at, outlets(name)').eq('lodge_id', state.lodgeId).order('date', { ascending: false }).limit(500),
    'supply-items': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('supply_items').select('id, name, category, unit, current_stock, reorder_level, latest_unit_cost, lodge_id, created_at, updated_at, is_active').eq('lodge_id', state.lodgeId).order('category').order('name').limit(500),
    'supply-purchases': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('supply_purchases').select('*').eq('lodge_id', state.lodgeId).order('date', { ascending: false }).limit(500),
    'room-supply-stock': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('room_supply_room_stock').select('*, rooms(room_number, room_type), supply_items(name, unit, category)').eq('lodge_id', state.lodgeId).order('updated_at', { ascending: false }).limit(1000),
    'room-supply-movements': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('room_supply_movements').select('*, rooms(room_number, room_type), supply_items(name, unit, category)').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(1000),
    'room-supply-allocations': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('room_supply_allocations').select('*, supply_items(name, unit, category), rooms(room_number)').eq('lodge_id', state.lodgeId).order('week_start', { ascending: false }).limit(1000),
    'supply-stocktakes': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('supply_stocktakes').select('*').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(100),
    'room-supply-stocktakes': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('room_supply_stocktakes').select('*').eq('lodge_id', state.lodgeId).order('created_at', { ascending: false }).limit(100),
    'pos-orders': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('pos_orders').
    select('id, room_id, booking_id, walk_in_name, total, gross_total, discount_total, tax_rate, tax_total, tip_total, notes, payment_method, payment_breakdown, outlet_id, service_mode, table_name, tab_name, waiter_name, cashier_id, cashier_name, shift_id, ticket_status, status, created_at, pos_order_items(*), outlets(name)').
    eq('lodge_id', state.lodgeId).
    order('created_at', { ascending: false }).
    limit(500),
    'pos-shifts': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('pos_shifts').select('*').eq('lodge_id', state.lodgeId).order('opened_at', { ascending: false }).limit(200),
    'pos-menu-items': () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('pos_menu_items').select('id, name, category, price, is_available, archived_at, barcode, inventory_item_id, depletion_qty, outlet_id, template_kind, lodge_id, created_at, updated_at, kitchen_station_id').eq('lodge_id', state.lodgeId).order('category').order('name').limit(500),
    outlets: () => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('outlets').select('id, name, type, sort_order, is_active').eq('lodge_id', state.lodgeId).order('sort_order').limit(100)
  };

  const targetNames = uniqueSyncNames(names).filter((name) => fetchers[/** @type {keyof typeof fetchers} */ (name)]);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < targetNames.length) {
      assertReadScopeCurrent(scope);
      const name = targetNames[nextIndex];
      nextIndex += 1;
      const { data, error } = await fetchers[/** @type {keyof typeof fetchers} */ (name)]();
      assertReadScopeCurrent(scope);
      if (error) throw error;
      if (!data) continue;
      if (Array.isArray(data) && data.length === 0) {
        const cachedRows = readCache(name);
        if (Array.isArray(cachedRows) && cachedRows.length > 0) {
          if (name === 'outlets') {
            writeCache(name, cachedRows, { source: 'cache' });
            continue;
          }
          markSyncRefreshStale([name], 'Live refresh returned no rows; keeping cached data.');
          continue;
        }
      }
      if (name === 'users') {
        // The users fetcher and its legacy retry are list selects. Keep the
        // rows untrusted while letting normalizeUserRecord narrow each entry.
        const userRows = /** @type {unknown[]} */ (data);
        const normalizedUsers = userRows.map(normalizeUserRecord).filter((entry) => entry !== null);
        writeCache(name, normalizedUsers, { source: 'remote' });
        if (state.currentUser && !state.currentUser.isMasterAdmin) {
          const refreshedUser = normalizedUsers.find((entry) =>
          /** @type {NonNullable<typeof state.currentUser>} */ (state.currentUser).id && entry.id === /** @type {NonNullable<typeof state.currentUser>} */ (state.currentUser).id ||
          !/** @type {NonNullable<typeof state.currentUser>} */ (state.currentUser).id && /** @type {NonNullable<typeof state.currentUser>} */ (state.currentUser).email && entry.email === /** @type {NonNullable<typeof state.currentUser>} */ (state.currentUser).email
          );
          if (refreshedUser) {
            state.currentUser = /** @type {typeof state.currentUser} */ (mergeSessionUserScope(state.currentUser, refreshedUser));
          }
        }
        continue;
      }
      if (name === 'bookings') {
        writeCache(name, mergeRemoteBookingsWithLocalState(data || []), { source: 'remote' });
        continue;
      }
      if (name === 'inventory-items') {
        // Merge with local state so pending-sync offline creations are preserved
        const liveRows = applyQueuedDayUseInventoryReservations(applyQueuedPosInventoryReservations(data || []));
        writeCache(name, mergeRemoteInventoryWithLocalState(liveRows), { source: 'remote' });
        continue;
      }
      if (name === 'quotations') {
        writeCache(name, mergeRemoteQuotationsWithLocalState(data || []), { source: 'remote' });
        continue;
      }
      if (name === 'room-rate-overrides') {
        writeCache(name, mergeRemoteRowsPreservingPendingLocal(name, data || []), { source: 'remote' });
        continue;
      }
      if (name === 'pool-day-use') {
        // Re-apply the durable repair markers after the 500-row refresh. The
        // marker cache is separate, so this cannot resurrect a stale row.
        writeCache(name, mergeDayUseChargeMarkers(mergeRemoteRowsPreservingPendingLocal(name, data || [])), { source: 'remote' });
        continue;
      }
      if (name === 'customer-credit-summary') {
        writeCache(name, (data || []).map(/** @param {Record<string, unknown>} row */ (row) => ({ ...row, _confirmed_balance: true })), { source: 'remote' });
        continue;
      }
      if (name === 'pos-orders') {
        writeCache(name, mergeRemotePosOrdersWithLocalState(data || []), { source: 'remote' });
        continue;
      }
      if (name === 'room-supply-stock') {
        const normalized = (data || []).map(/** @param {Record<string, unknown> & {rooms?: {room_number?: unknown, room_type?: unknown}|null, supply_items?: {name?: unknown, unit?: unknown, category?: unknown}|null}} row */ (row) => ({
          ...row,
          room_number: row.rooms?.room_number,
          room_type: row.rooms?.room_type,
          supply_name: row.supply_items?.name,
          supply_unit: row.supply_items?.unit,
          supply_category: row.supply_items?.category
        }));
        writeCache(name, mergeRemoteRowsPreservingPendingLocal(name, normalized), { source: 'remote' });
        continue;
      }
      if (name === 'room-supply-movements') {
        const normalized = (data || []).map(/** @param {Record<string, unknown> & {rooms?: {room_number?: unknown, room_type?: unknown}|null, supply_items?: {name?: unknown, unit?: unknown, category?: unknown}|null}} row */ (row) => ({
          ...row,
          room_number: row.rooms?.room_number,
          room_type: row.rooms?.room_type,
          supply_name: row.supply_items?.name,
          supply_unit: row.supply_items?.unit,
          supply_category: row.supply_items?.category
        }));
        writeCache(name, mergeRemoteRowsPreservingPendingLocal(name, normalized), { source: 'remote' });
        continue;
      }
      if (name === 'room-supply-allocations') {
        const normalized = (data || []).map(/** @param {Record<string, unknown> & {week_start?: unknown, rooms?: {room_number?: unknown}|null, supply_items?: {name?: unknown, unit?: unknown, category?: unknown}|null}} row */ (row) => ({
          ...row,
          source: 'allocation',
          entry_date: row.week_start,
          supply_name: row.supply_items?.name,
          supply_unit: row.supply_items?.unit,
          supply_category: row.supply_items?.category,
          room_number: row.rooms?.room_number
        }));
        writeCache(name, mergeRemoteRowsPreservingPendingLocal(name, normalized), { source: 'remote' });
        continue;
      }
      if (PRESERVE_PENDING_LOCAL_CACHE_NAMES.has(name)) {
        writeCache(name, mergeRemoteRowsPreservingPendingLocal(name, data || []), { source: 'remote' });
        continue;
      }
      writeCache(name, data, { source: 'remote' });
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(CACHE_REFRESH_CONCURRENCY, targetNames.length) },
      worker
    )
  );
}

/** @param {string[]} [names] @param {string} [reason] */
function scheduleSyncRefreshRetry(names = [], reason = 'Background refresh failed.') {
  const scope = captureReadScope({ includeActor: false });
  const mergedNames = uniqueSyncNames([...state.syncRefreshState.names, ...names]);
  if (mergedNames.length === 0) return;

  const nextAttempts = Math.max(1, Number(state.syncRefreshState.attempts || 0) + 1);
  state.syncRefreshState = {
    stale: true,
    names: mergedNames,
    attempts: nextAttempts,
    lastError: String(reason || 'Background refresh failed.'),
    lastFailedAt: new Date().toISOString()
  };
  broadcastSyncStatus();

  if (state.syncRefreshRetryTimer) return;

  const waitMs = Math.min(
    SYNC_REFRESH_RETRY_MAX_DELAY_MS,
    SYNC_REFRESH_RETRY_BASE_DELAY_MS * Math.pow(2, Math.max(0, nextAttempts - 1))
  );

  state.syncRefreshRetryTimer = setTimeout(async () => {
    state.syncRefreshRetryTimer = null;
    if (!isReadScopeCurrent(scope)) return;
    const retryNames = [...state.syncRefreshState.names];
    if (!retryNames.length || !state.isOnline || !state.lodgeId) return;
    try {
      await refreshCacheStrict(...retryNames);
      assertReadScopeCurrent(scope);
      clearSyncRefreshStale(retryNames);
    } catch (error) {
      if (!isReadScopeCurrent(scope)) return;
      console.error('[Sync] Background cache refresh retry failed:', error);
      scheduleSyncRefreshRetry(retryNames, (/** @type {SyncRefreshErrorExpectedView|null|undefined} */ (error))?.message || 'Background refresh retry failed.');
    }
  }, waitMs);
}

/** @param {...string} names */
export async function refreshCachesAfterSync(...names) {
  const scope = captureReadScope({ includeActor: false });
  const targetNames = uniqueSyncNames(names);
  if (targetNames.length === 0) return;
  /** @type {{name: string, error: unknown}[]} */
  const failures = [];
  for (const name of targetNames) {
    if (!isReadScopeCurrent(scope)) return;
    try {
      await refreshCacheStrict(name);
      assertReadScopeCurrent(scope);
      clearSyncRefreshStale([name]);
    } catch (error) {
      if (!isReadScopeCurrent(scope)) return;
      console.error(`[Sync] Post-sync cache refresh failed for ${name}:`, error);
      failures.push({ name, error });
    }
  }
  if (failures.length > 0) {
    const failedNames = failures.map((entry) => entry.name);
    const reason = (/** @type {SyncRefreshErrorExpectedView|null|undefined} */ (failures[0]?.error))?.message || 'Post-sync cache refresh failed.';
    markSyncRefreshStale(failedNames, reason);
    scheduleSyncRefreshRetry(failedNames, reason);
  }
}

/** @param {...string} names */
export async function refreshCache(...names) {
  const scope = captureReadScope({ includeActor: false });
  try {
    await refreshCacheStrict(...names);
    assertReadScopeCurrent(scope);
    clearSyncRefreshStale(uniqueSyncNames(names).filter((name) => isSyncRefreshStaleFor(name)));
  } catch (e) {
    if (!isReadScopeCurrent(scope)) return;
    console.error('Cache refresh failed:', e);
  }
}

export async function refreshAllCaches() {
  if (!state.lodgeId) return;
  const names = getRuntimeProductId() === 'hospitality-pos'
    ? RESTAURANT_CACHE_NAMES
    : FULL_CACHE_NAMES;
  await refreshCache(...names);
}
