import { randomUUID } from 'crypto'
import { state } from '../state.js'
import { checkExclusiveEventConflict } from './bookings.js'
import { logActivity } from './operationalLog.js'
import { MAX_FINANCIAL_AMOUNT } from './shared.js'
import {
  applyOfflineDayUseInventoryReservation,
  queueOperation,
  readCache,
  restoreOfflineDayUseInventoryReservation,
  writeCache
} from './infrastructure.js'
import { readFailedSyncQueue, readSyncQueue, writeFailedSyncQueue, writeSyncQueue } from './syncStore.js'
import { patchQueuedDayUseEntryPayload } from './dayUseDrafts.js'
import { getCachedDayUseTemplate } from './dayUseConfig.js'
import {
  mergeDayUseChargeMarkers,
  getDayUseChargeMarker,
  mergePendingDayUseRows,
  removeDayUseChargeMarker,
  upsertDayUseChargeMarker
} from './dayUseChargeMarkers.js'
import {
  getDayUseChargeMarker,
  mergePendingDayUseRows,
  removeDayUseChargeMarker,
  upsertDayUseChargeMarker
} from './dayUseChargeMarkers.js'
import { DAY_USE_CHARGE_PENDING } from '../../shared/dayUseCharge.js'
import {
  computeDayUseBaseTotal,
  computeDayUseEndTime,
  evaluateDayUseRules,
  evaluateDayUseSlotRules,
  findDayUseResourceConflict,
  normalizeDayUseActivityTypeForStorage,
  normalizeDayUsePricingMode,
  normalizeDayUseStartTime,
  normalizeDayUseStatus
} from '../../shared/dayUseConfig.js'
import { DAY_USE_CHARGE_PENDING, DAY_USE_CHARGE_POSTED, DAY_USE_CHARGE_QUEUED } from '../../shared/dayUseCharge.js'

const POOL_DAY_USE_LIST_SELECT = 'id, date, resource_key, resource_name, start_time, end_time, status, total, adults, children, notes, created_at, updated_at, deposit_amount, balance_due, payment_method, guest_name, fee_per_adult, fee_per_child, flat_fee, hourly_rate, package_fee, pricing_mode, created_by';

const POOL_DAY_USE_LIST_SELECT = 'id, lodge_id, date, guest_name, phone, adults, children, fee_per_adult, fee_per_child, template_key, template_name, activity_type, includes_pool, includes_facility_access, includes_braai, status, start_time, end_time, duration_hours, pricing_mode, flat_fee, hourly_rate, package_name, package_fee, base_total, extras_total, extras, total, deposit_amount, balance_due, resource_key, resource_name, resource_type, service_notes, payment_method, notes, created_at, updated_at, created_by';

/** Persisted cache/RPC row fields read by the day-use flows. These are expected-data views only; cache JSON and RPC results remain unvalidated. */
/** @typedef {Record<string, unknown> & {id?: unknown, date?: unknown, resource_key?: unknown, resource_name?: unknown, start_time?: unknown, end_time?: unknown, status?: unknown, total?: number, adults?: number, children?: number, notes?: unknown, created_at?: unknown, updated_at?: unknown, deposit_amount?: unknown, balance_due?: unknown, payment_method?: unknown, extras?: unknown, _pending_sync?: unknown, _sync_state?: unknown, _sync_error?: unknown}} PoolDayUseExpectedData */
/** @typedef {Record<string, unknown> & {id?: unknown, name?: unknown, unit?: unknown, current_stock?: unknown}} PoolInventoryExpectedData */
/** @typedef {Record<string, unknown> & {date?: unknown, resource_key?: unknown, resource_name?: unknown, start_time?: unknown, adults?: unknown, children?: unknown, template_key?: unknown, template_name?: unknown, activity_type?: unknown, activity_rules?: unknown}} PoolDayUsePayloadExpectedData */
/** @typedef {Record<string, unknown> & {success?: unknown, error?: unknown, id?: unknown, deleted?: unknown, idempotent?: unknown, total?: unknown, status?: unknown, deposit_amount?: unknown, balance_due?: unknown, payment_method?: unknown, updated_at?: unknown}} PoolDayUseMutationResultExpectedData */
/** Expected day-use extras read from caller payloads/queue/cache; values are not validated here.
 * @typedef {Record<string, unknown> & {inventory_item_id?: unknown, quantity?: unknown, unit_price?: unknown, name?: unknown, unit?: unknown}} PoolDayUseExtraExpectedData
 */
/** Queue row fields read by the local draft patch; persisted queue JSON stays unvalidated.
 * @typedef {Record<string, unknown> & {type?: unknown, table?: unknown, id?: unknown, data?: (Record<string, unknown> & {payload?: Record<string, unknown>})|null}} PoolDayUseQueueExpectedData
 * @typedef {Record<string, unknown> & {id?: unknown, status?: unknown, start_time?: unknown, adults?: unknown, children?: unknown}} PoolDayUseSlotRowExpectedData
 * @typedef {Record<string, unknown> & {archived?: unknown}} PoolDayUseTemplateExpectedData
 */

/** @template T @param {T[]} rows @param {string} source @param {boolean} complete @returns {T[] & {_source: string, _complete: boolean}} */
function withReadMetadata(rows, source, complete) {
  const result = /** @type {T[] & {_source: string, _complete: boolean}} */ (Array.isArray(rows) ? rows : [])
  Object.defineProperties(result, {
    _source: { value: source, enumerable: true, configurable: true },
    _complete: { value: complete === true, enumerable: true, configurable: true }
  })
  return result
}

/** @param {unknown[]} [extras] @param {number} [direction] */
function adjustLocalInventoryExtras(extras = [], direction = -1) {
  const usage = new Map();
  for (const entry of /** @type {PoolDayUseExtraExpectedData[]} */ (extras || [])) {
    if (!entry?.inventory_item_id) continue;
    const quantity = Math.max(0, Number(entry.quantity || 0));
    if (!quantity) continue;
    usage.set(entry.inventory_item_id, (usage.get(entry.inventory_item_id) || 0) + quantity);
  }
  if (usage.size === 0) return;
  writeCache('inventory-items', /** @type {PoolInventoryExpectedData[]} */ (readCache('inventory-items')).map((item) => {
    const quantity = usage.get(item?.id) || 0;
    if (!quantity) return item;
    return {
      ...item,
      current_stock: Math.max(0, Number(item.current_stock || 0) + direction * quantity)
    };
  }), { source: 'local' });
}

/** Full canonical business input for local intent reuse and exact committed-row matching. @param {Record<string, unknown>} data */
function canonicalDayUseIntent(data) {
  const inventory = new Map((Array.isArray(readCache('inventory-items')) ? /** @type {PoolInventoryExpectedData[]} */ (readCache('inventory-items')) : []).map((item) => [item.id, item]));
  const durationHours = Math.max(0, Number(data.duration_hours || 0));
  const pricingMode = normalizeDayUsePricingMode(data.pricing_mode);
  const extras = (Array.isArray(data.extras) ? /** @type {PoolDayUseExtraExpectedData[]} */ (data.extras) : []).map((extra) => {
    const item = extra.inventory_item_id ? inventory.get(extra.inventory_item_id) : null;
    const quantity = Math.max(0, Number(extra.quantity || 0));
    const unitPrice = Math.max(0, Number(extra.unit_price || 0));
    return { inventory_item_id: extra.inventory_item_id || null, name: String(extra.name || item?.name || 'Extra').trim() || 'Extra', quantity, unit_price: unitPrice, subtotal: quantity * unitPrice, unit: item?.unit || extra.unit || null };
  }).filter((extra) => extra.quantity > 0 && (extra.inventory_item_id || extra.name));
  const baseTotal = computeDayUseBaseTotal({ ...data, pricing_mode: pricingMode, duration_hours: durationHours });
  const extrasTotal = extras.reduce((sum, extra) => sum + extra.subtotal, 0);
  const total = baseTotal + extrasTotal;
  const deposit = Math.min(Math.max(0, Number(data.deposit_amount || 0)), total);
  return JSON.stringify({
    date: String(data.date || ''), guest_name: String(data.guest_name || 'Walk-in'), phone: data.phone || null,
    adults: Number(data.adults || 1), children: Number(data.children || 0),
    fee_per_adult: Number(data.fee_per_adult || 0), fee_per_child: Number(data.fee_per_child || 0),
    template_key: data.template_key || null, template_name: data.template_name || null,
    activity_type: normalizeDayUseActivityTypeForStorage(data.activity_type || 'facility', { includes_pool: data.includes_pool === true, includes_facility_access: data.includes_facility_access === true, includes_braai: data.includes_braai === true }),
    includes_pool: data.includes_pool === true, includes_facility_access: data.includes_facility_access === true, includes_braai: data.includes_braai === true,
    status: normalizeDayUseStatus(data.status), start_time: data.start_time || null,
    end_time: data.end_time || computeDayUseEndTime(data.start_time, durationHours) || null,
    duration_hours: durationHours, pricing_mode: pricingMode,
    flat_fee: Number(data.flat_fee || 0), hourly_rate: Number(data.hourly_rate || 0), package_name: data.package_name || null,
    package_fee: Number(data.package_fee || 0), base_total: baseTotal, extras_total: extrasTotal, extras, total,
    deposit_amount: deposit, balance_due: Math.max(0, total - deposit), resource_key: data.resource_key || null,
    resource_name: data.resource_name || null, resource_type: data.resource_type || null,
    service_notes: data.service_notes || null, payment_method: String(data.payment_method || 'cash').trim().toLowerCase(), notes: data.notes || null,
  });
}

/** @param {unknown} date @returns {Promise<PoolDayUseExpectedData[]>} */
async function getComparableDayUseEntriesForDate(date) {
  if (!date) return []
  if (!state.isOnline) return /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).filter((row) => row?.date === date)
  const rows = []
  for (let from = 0; ; from += 500) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
      .from('pool_day_use')
      .select('id, date, template_key, template_name, start_time, end_time, status, adults, children, resource_key, resource_name, payment_method')
      .eq('lodge_id', state.lodgeId)
      .eq('date', date)
      .range(from, from + 499)
    if (error) throw new Error(error.message)
    const page = /** @type {PoolDayUseExpectedData[]} */ (data || [])
    rows.push(...page)
    if (page.length < 500) break
  }
  // A locally queued create may not have reached the server yet. It still
  // occupies its slot, so capacity must count it before replay.
  const remoteIds = new Set(rows.map((row) => String(row?.id || '')))
  const pendingLocal = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'))
    .filter((row) => row?.date === date && row?._pending_sync === true && !remoteIds.has(String(row?.id || '')))
  return pendingLocal.length > 0 ? [...rows, ...pendingLocal] : rows
}

/** @param {unknown} entry */
export function resolveDayUseActivityIdentity(entry = {}) {
  const e = /** @type {Record<string, unknown>} */ (entry || {})
  const key = String(e.template_key || '').trim().toLowerCase()
  if (key) return { type: 'key', value: key }
  const name = String(e.template_name || '').trim().toLowerCase()
  if (name) return { type: 'name', value: name }
  return { type: 'type', value: String(e.activity_type || '').trim().toLowerCase() }
}

/** @param {unknown} a @param {unknown} b */
function sameActivityIdentity(a, b) {
  const ia = resolveDayUseActivityIdentity(a)
  const ib = resolveDayUseActivityIdentity(b)
  if (!ia.value || !ib.value) return false
  // match when template_key matches OR normalized template_name matches OR both absent and activity_type matches
  if (ia.type === 'key' && ib.type === 'key') return ia.value === ib.value
  if (ia.type === 'name' && ib.type === 'name') return ia.value === ib.value
  if (ia.type === 'type' && ib.type === 'type') return ia.value === ib.value
  // cross-kind: prefer name/key equality by value
  if (ia.value === ib.value) return true
  return false
}
/** @param {PoolDayUsePayloadExpectedData} [payload] @param {unknown} [excludeId] */
async function assertResourceAvailability(payload = /** @type {PoolDayUsePayloadExpectedData} */ ({}), excludeId = null) {
  const resourceIdentity = String(payload?.resource_key || payload?.resource_name || '').trim();
  if (!resourceIdentity) return;
  const entries = await getComparableDayUseEntriesForDate(payload.date);
  const conflict = findDayUseResourceConflict(entries, payload, excludeId);
  if (!conflict) return;
  const start = conflict?.start_time ? `${conflict.start_time}${conflict?.end_time ? `-${conflict.end_time}` : ''}` : 'time not set';
  throw new Error(`"${conflict.resource_name || resourceIdentity}" is already assigned for ${payload.date} (${start}). Choose another time or resource.`);
}

/** @param {unknown} id @param {Record<string, unknown>} [update] */
function patchLocalQueuedDayUseEntry(id, update = {}) {
  /** @param {ReturnType<typeof readSyncQueue>} [queue] */
  const patchQueue = (queue = []) => {
    let updated = false;
    let nextQueue = /** @type {PoolDayUseQueueExpectedData[]} */ (Array.isArray(queue) ? queue : []).map((item) => {
      if (item?.type === 'update' && item?.table === 'pool_day_use' && item?.id === id) {
        updated = true;
        return {
          ...item,
          data: {
            ...(item.data || {}),
            ...update
          }
        };
      }
      if (item?.type === 'rpc' && item?.table === 'update_pool_day_use' && item?.data?.payload?.id === id) {
        updated = true;
        const currentPayload = item.data?.payload || {};
        return {
          ...item,
          data: {
            payload: {
              ...currentPayload,
              ...(Object.prototype.hasOwnProperty.call(update, 'status') ? { status: update.status } : {}),
              ...(Object.prototype.hasOwnProperty.call(update, 'payment_method') ? { payment_method: update.payment_method } : {}),
              ...(Number(update.balance_due) === 0 ? { settle_balance: true } : {})
            }
          }
        };
      }
      return item;
    });
    if (!updated) {
      const draftResult = patchQueuedDayUseEntryPayload(nextQueue, id, update);
      updated = draftResult.updated;
      // The draft helper preserves the queue array and only patches the
      // matching RPC data payload; the persisted queue remains unvalidated.
      nextQueue = /** @type {PoolDayUseQueueExpectedData[]} */ (draftResult.queue);
    }
    return { updated, queue: nextQueue };
  };

  const queuedResult = patchQueue(readSyncQueue());
  if (queuedResult.updated) writeSyncQueue(queuedResult.queue);
  const failedResult = patchQueue(readFailedSyncQueue());
  if (failedResult.updated) writeFailedSyncQueue(failedResult.queue);
  return queuedResult.updated || failedResult.updated;
}

/** @param {unknown} id @param {Record<string, unknown>} [update] */
async function updatePoolDayUseEntryFields(id, update = {}) {
  if (!id) throw new Error('Day-use entry ID is required');
  let cachedEntries = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'));
  let existing = cachedEntries.find((row) => row.id === id);
  if (!existing && state.isOnline) {
    // Loading another date range, or a background refresh, can evict the row
    // from the local cache. Fetch it before updating so retrying a charge
    // marker still works instead of failing with "entry could not be found".
    existing = await getPoolDayUseById(id) || undefined;
    if (existing) cachedEntries = [existing, ...cachedEntries.filter((row) => row.id !== id)];
  }
  if (!existing) throw new Error('Day-use entry could not be found.');
  const marker = getDayUseChargeMarker(String(id));
  if (Object.prototype.hasOwnProperty.call(update, 'payment_method') && (
    (marker && ['queued', 'pending', 'unknown'].includes(marker.state)) ||
    (!marker && String(existing.payment_method || '').trim().toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase())
  )) {
    throw new Error('This booking charge is pending or queued, or its result is uncertain. Its tender cannot be changed until the same charge is reconciled from Bookings → Charges.');
  }
  const nextEntry = { ...existing, ...update };
  const operationPayload = {
    id,
    lodge_id: state.lodgeId,
    idempotency_key: `dayuse-update:${id}:${randomUUID()}`,
    expected_updated_at: existing.updated_at || null,
    ...(Object.prototype.hasOwnProperty.call(update, 'status') ? { status: update.status } : {}),
    ...(Object.prototype.hasOwnProperty.call(update, 'payment_method') ? { payment_method: update.payment_method } : {}),
    ...(Number(update.balance_due) === 0 && Number(update.deposit_amount) >= Number(existing.total || 0)
      ? { settle_balance: true }
      : {})
  };

  // The update_pool_day_use RPC supports only status, payment_method and
  // settle_balance. Those fields never create a new activity booking, so an
  // archived activity does not block a status change, a balance settlement or
  // a payment-method correction. The archived rejection lives on the add
  // path and in assertSlotCapacity. If this ever grows support for changing
  // date, start_time, adults, children, template_key or template_name, the
  // archived and slot-capacity checks must be scoped to those fields here.

  /** @param {PoolDayUseExpectedData} entry */
  const writeUpdatedEntry = (entry) => {
    const nextRows = cachedEntries.some((row) => row.id === id)
      ? cachedEntries.map((row) => row.id === id ? entry : row)
      : [entry, ...cachedEntries];
    writeCache('pool-day-use', nextRows, { source: 'local' });
  };

  if (state.isOnline) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('update_pool_day_use', { payload: operationPayload });
    if (error) throw new Error(error.message);
    if (!/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (data)?.success) throw new Error(/** @type {string} */ (/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (data)?.error || 'Could not update day-use entry'));
    const confirmed = {
      ...existing,
      ...update,
      status: (/** @type {PoolDayUseMutationResultExpectedData} */ (data)).status || update.status || existing.status,
      deposit_amount: (/** @type {PoolDayUseMutationResultExpectedData} */ (data)).deposit_amount ?? update.deposit_amount ?? existing.deposit_amount,
      balance_due: (/** @type {PoolDayUseMutationResultExpectedData} */ (data)).balance_due ?? update.balance_due ?? existing.balance_due,
      payment_method: (/** @type {PoolDayUseMutationResultExpectedData} */ (data)).payment_method || update.payment_method || existing.payment_method,
      updated_at: (/** @type {PoolDayUseMutationResultExpectedData} */ (data)).updated_at || existing.updated_at
    };
    writeUpdatedEntry(confirmed);
    return { success: true, offline: false, entry: confirmed };
  }

  const patchedQueuedDraft = patchLocalQueuedDayUseEntry(id, update);
  if (!patchedQueuedDraft) {
    queueOperation('rpc', 'update_pool_day_use', { payload: operationPayload }, id, {
      _queue_id: `dayuse-update-${id}`,
      ...(existing?._pending_sync ? { _depends_on: `dayuse-${id}` } : {})
    });
  }
  writeUpdatedEntry({
    ...existing,
    ...update,
    _pending_sync: true,
    _sync_state: 'pending',
    _sync_error: null
  });
  return { success: true, offline: true, entry: { ...nextEntry, _pending_sync: true, _sync_state: 'pending', _sync_error: null } };
}

// ─── POOL / DAY USE ────────────────────────────────────────────────────────────

/** @param {string|null|undefined} [start] @param {string|null|undefined} [end] */
export async function getPoolDayUse(start, end) {
  const cached = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'));
  if (!state.isOnline) {
    return withReadMetadata(mergeDayUseChargeMarkers(cached.
      filter((row) => (!start || String(row.date || '') >= start) && (!end || String(row.date || '') <= end)).
      sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')))), 'offline-cache', false);
  }
  const rows = [];
  for (let from = 0; from < 100000; from += 500) {
    let q = /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('pool_day_use').select(POOL_DAY_USE_LIST_SELECT).eq('lodge_id', state.lodgeId);
    if (start) q = q.gte('date', start);
    if (end) q = q.lte('date', end);
    const { data, error } = await q.order('date', { ascending: false }).order('created_at', { ascending: false }).range(from, from + 499);
    if (error) throw new Error(error.message);
    const page = /** @type {PoolDayUseExpectedData[]} */ (data || []);
    rows.push(...page);
    if (page.length < 500) break;
  }
  // Merge the local charge marker before caching, so the marker is not
  // lost when the server rows replace the cached rows.
  const merged = mergeDayUseChargeMarkers(rows);
  writeCache('pool-day-use', merged, { source: 'remote' });
  return withReadMetadata(merged, 'server', rows.length < 100000);
}

/** @param {unknown} id @returns {Promise<PoolDayUseExpectedData|null>} */
export async function getPoolDayUseById(id) {
  if (!id) return null;
  if (!state.isOnline) return /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === id) || null;
  const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
  from('pool_day_use').
  select('*').
  eq('lodge_id', state.lodgeId).
  eq('id', id).
  maybeSingle();
  if (error) throw new Error(error.message);
  return /** @type {PoolDayUseExpectedData|null} */ (data || null);
}

/**
 * Resolve the saved activity template for a day-use payload from the cached
 * Activity Setup config. Falls back to the renderer snapshot only when the
 * activity is not in the saved config (legacy rows).
 * @param {unknown} payload
 */
function resolveStoredDayUseTemplate(payload) {
  const p = /** @type {Record<string, unknown>} */ (payload || {})
  try {
    // getCachedDayUseTemplate returns a matching saved template from the
    // existing Activity Setup cache; callers consume only its archived flag.
    return /** @type {PoolDayUseTemplateExpectedData|null} */ (getCachedDayUseTemplate({ templateKey: p.template_key, templateName: p.template_name }))
  } catch {
    return null
  }
}

/**
 * Count the guests already booked into the same activity, date and time slot.
 * Cancelled entries are excluded and the entry being edited is excluded, so
 * the caller can add to a slot without counting itself twice.
 * @param {unknown[]} entries
 * @param {unknown} payload
 * @param {unknown} [excludeId]
 */
export function computeDayUseSlotBookedGuests(entries, payload, excludeId = null) {
  const p = /** @type {Record<string, unknown>} */ (payload || {})
  const normalizedSlot = normalizeDayUseStartTime(p.start_time)
  const rows = /** @type {PoolDayUseSlotRowExpectedData[]} */ (Array.isArray(entries) ? entries : [])
  let bookedGuests = 0
  for (const e of rows) {
    if (e?.id === excludeId) continue
    if (String(e?.status || '').toLowerCase() === 'cancelled') continue
    if (!sameActivityIdentity(e, p)) continue
    const entrySlot = normalizeDayUseStartTime(e?.start_time)
    if (entrySlot !== normalizedSlot) continue
    bookedGuests += Number(e?.adults || 0) + Number(e?.children || 0)
  }
  return bookedGuests
}

/** @param {unknown} payload @param {unknown} [excludeId] */
async function assertSlotCapacity(payload = {}, excludeId = null) {
  const p = /** @type {Record<string, unknown>} */ (payload || {})
  const date = String(p.date || '').trim()
  if (!date) return { verified: true, warnings: [] }
  const identity = resolveDayUseActivityIdentity(p)
  if (!identity.value) return { verified: true, warnings: [] }

  let template = resolveStoredDayUseTemplate(p)
  if (!template && p.activity_rules) {
    console.warn('[DAY_USE] slot capacity falling back to payload activity_rules (legacy row)')
    template = /** @type {PoolDayUseTemplateExpectedData} */ (p.activity_rules)
  }
  if (!template) return { verified: false, warnings: [] }

  if (template.archived === true) {
    throw new Error('This activity is archived. Restore it in Activity Setup before adding entries.')
  }

  const entries = await getComparableDayUseEntriesForDate(date)
  const bookedGuests = computeDayUseSlotBookedGuests(entries, p, excludeId)

  const result = evaluateDayUseSlotRules(template, {
    date,
    adults: p.adults || 1,
    children: p.children || 0,
    start_time: p.start_time
  }, { bookedGuests })
  if (result.errors.length > 0) throw new Error(result.errors[0])
  return { verified: true, warnings: result.warnings }
}

/** @param {Record<string, unknown> & {date: string}} data */
export async function addPoolDayUse(data) {
  const requestedId = String(data.intent_id || data.operation_id || '').trim()
  const id = DAY_USE_UUID_PATTERN.test(requestedId) ? requestedId.toLowerCase() : randomUUID();
  let replayCandidate = null;
  if (state.isOnline) {
    replayCandidate = await getPoolDayUseById(id);
    if (replayCandidate && canonicalDayUseIntent(data) !== canonicalDayUseIntent(replayCandidate)) {
      throw new Error('This Day Use operation ID was already used with different details. Reopen the saved entry and create a new operation.');
    }
  }
  if (!state.isOnline) {
    const prior = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === id && row._pending_sync === true);
    if (prior) {
      const signature = canonicalDayUseIntent(data);
      if (prior._day_use_intent_signature !== signature) throw new Error('This Day Use operation ID was already used with different details. Reopen the entry and create a new operation.');
      return { id, capacityUnverified: false, total: Number(prior.total || 0), balance_due: Number(prior.balance_due || 0), idempotent: true };
    }
  }
  if (!replayCandidate) await checkExclusiveEventConflict(data.date, data.date + 'T23:59:59');
  if (
    Number(data.fee_per_adult || 0) < 0 ||
    Number(data.fee_per_child || 0) < 0 ||
    Number(data.flat_fee || 0) < 0 ||
    Number(data.hourly_rate || 0) < 0 ||
    Number(data.package_fee || 0) < 0 ||
    Number(data.deposit_amount || 0) < 0
  ) {
    throw new Error('Day-use pricing values cannot be negative');
  }
  // Local/offline defence for the RPC's own upper bound.
  if (
    Number(data.fee_per_adult || 0) > MAX_FINANCIAL_AMOUNT ||
    Number(data.fee_per_child || 0) > MAX_FINANCIAL_AMOUNT ||
    Number(data.flat_fee || 0) > MAX_FINANCIAL_AMOUNT ||
    Number(data.hourly_rate || 0) > MAX_FINANCIAL_AMOUNT ||
    Number(data.package_fee || 0) > MAX_FINANCIAL_AMOUNT ||
    Number(data.deposit_amount || 0) > MAX_FINANCIAL_AMOUNT
  ) {
    throw new Error(`Day-use pricing values cannot exceed P${MAX_FINANCIAL_AMOUNT.toLocaleString('en-BW')}`);
  }
  // Resolve the saved activity so all rules (closed days, season, minimum
  // age, minimum/maximum) are checked against the stored template. The
  // renderer snapshot is only a fallback for legacy rows that are not in the
  // saved config.
  const storedTemplate = resolveStoredDayUseTemplate(data);
  if (!replayCandidate && storedTemplate && storedTemplate.archived === true) {
    throw new Error('This activity is archived. Restore it in Activity Setup before adding entries.');
  }
  const ruleTemplate = storedTemplate || data.activity_rules || {};
  const ruleResult = evaluateDayUseRules(ruleTemplate, {
    date: data.date,
    adults: data.adults || 1,
    children: data.children || 0
  });
  if (!replayCandidate && ruleResult.errors.length > 0) {
    throw new Error(ruleResult.errors[0]);
  }
  if (!replayCandidate && ruleResult.warnings.length > 0 && data.rule_exceptions_accepted !== true) {
    throw new Error(`${ruleResult.warnings[0]} Confirm the exception before saving.`)
  }
  const durationHours = Math.max(0, Number(data.duration_hours || 0));
  const resourceKey = String(data.resource_key || '').trim() || null;
  const resourceName = String(data.resource_name || '').trim() || null;
  const pricingMode = normalizeDayUsePricingMode(data.pricing_mode);
  const inventoryById = new Map((Array.isArray(readCache('inventory-items')) ? /** @type {PoolInventoryExpectedData[]} */ (readCache('inventory-items')) : []).map((item) => [item.id, item]));
  const extras = (Array.isArray(data.extras) ? /** @type {PoolDayUseExtraExpectedData[]} */ (data.extras) : []).map((entry) => {
    const quantity = Math.max(0, Number(entry.quantity || 0));
    const unitPrice = Math.max(0, Number(entry.unit_price || 0));
    const inventoryItemId = entry.inventory_item_id || null;
    const linkedInventory = inventoryItemId ? inventoryById.get(inventoryItemId) : null;
    const name = String(entry.name || linkedInventory?.name || 'Extra').trim() || 'Extra';
    if (!replayCandidate && inventoryItemId && !linkedInventory) {
      throw new Error(`Inventory item for "${name}" could not be found.`);
    }
    if (!replayCandidate && inventoryItemId && quantity > Number(linkedInventory?.current_stock || 0)) {
      throw new Error(`Not enough stock for "${name}".`);
    }
    return {
      inventory_item_id: inventoryItemId,
      name,
      quantity,
      unit_price: unitPrice,
      subtotal: quantity * unitPrice,
      unit: linkedInventory?.unit || entry.unit || null
    };
  }).filter((entry) => entry.quantity > 0 && (entry.inventory_item_id || entry.name));
  const baseTotal = computeDayUseBaseTotal({
    ...data,
    pricing_mode: pricingMode,
    duration_hours: durationHours
  });
  const extrasTotal = extras.reduce((sum, entry) => sum + Number(entry.subtotal || 0), 0);
  const total = baseTotal + extrasTotal;
  const depositAmount = Math.min(Math.max(0, Number(data.deposit_amount || 0)), total);
  const balanceDue = Math.max(0, total - depositAmount);
  const chargeTender = DAY_USE_BOOKING_OWNED_TENDERS.has(String(data.payment_method || '').trim().toLowerCase())
  if (chargeTender && depositAmount > 0) {
    throw new Error('A deposit is already recorded for this entry. Clear or refund the deposit before charging the booking, so the same money is not collected twice.')
  }
  if (chargeTender && total <= 0) {
    throw new Error('A booking charge needs a positive total. Record a zero-value visit with a non-booking tender instead.')
  }
  if (!replayCandidate) await assertResourceAvailability(/** @type {PoolDayUsePayloadExpectedData} */ ({
    ...data,
    resource_key: resourceKey,
    resource_name: resourceName,
    duration_hours: durationHours
  }));
  let capacityUnverified = false
  const slotResult = replayCandidate ? { verified: true, warnings: [] } : await assertSlotCapacity({
    ...data,
    template_key: data.template_key,
    template_name: data.template_name,
    start_time: data.start_time,
    adults: data.adults || 1,
    children: data.children || 0,
    date: data.date
  })
  if (slotResult.verified === false) capacityUnverified = true
  // Reuse the caller's intent ID when it is already a UUID. A timeout after a
  // successful commit followed by Save must replay the same entry instead of
  // creating a second one (and a second charge key).
  // Online replay identity and payload equality belong to the authoritative RPC.
  const payload = {
    id,
    lodge_id: state.lodgeId,
    date: data.date,
    guest_name: data.guest_name || 'Walk-in',
    phone: data.phone || null,
    adults: data.adults || 1,
    children: data.children || 0,
    fee_per_adult: data.fee_per_adult || 0,
    fee_per_child: data.fee_per_child || 0,
    template_key: data.template_key || null,
    template_name: data.template_name || null,
    activity_type: normalizeDayUseActivityTypeForStorage(data.activity_type || 'facility', {
      includes_pool: data.includes_pool === true,
      includes_facility_access: data.includes_facility_access === true,
      includes_braai: data.includes_braai === true
    }),
    includes_pool: data.includes_pool === true,
    includes_facility_access: data.includes_facility_access === true,
    includes_braai: data.includes_braai === true,
    status: normalizeDayUseStatus(data.status),
    start_time: data.start_time || null,
    end_time: data.end_time || computeDayUseEndTime(data.start_time, durationHours) || null,
    duration_hours: durationHours,
    pricing_mode: pricingMode,
    flat_fee: Number(data.flat_fee || 0),
    hourly_rate: Number(data.hourly_rate || 0),
    package_name: data.package_name || null,
    package_fee: Number(data.package_fee || 0),
    base_total: baseTotal,
    extras_total: extrasTotal,
    extras,
    total,
    deposit_amount: depositAmount,
    balance_due: balanceDue,
    resource_key: resourceKey,
    resource_name: resourceName,
    resource_type: data.resource_type || null,
    service_notes: data.service_notes || null,
    payment_method: data.payment_method || 'cash',
    notes: data.notes || null,
    activity_rules: data.activity_rules || null
  };
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('add_pool_day_use', { payload });
    if (error) throw new Error(error.message);
    if (!/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (result)?.success) throw new Error(/** @type {string} */ (/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (result)?.error || 'Could not add pool day-use entry'));
    if (result?.deleted === true) {
      const deletedId = String(result.id || id)
      const cachedRows = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'))
      if (cachedRows.some((row) => String(row?.id || '') === deletedId)) {
        writeCache('pool-day-use', cachedRows.filter((row) => String(row?.id || '') !== deletedId), { source: 'local' })
      }
      return { id: deletedId, deleted: true, idempotent: result.idempotent === true }
    }
    if (extras.length > 0 && result?.idempotent !== true) adjustLocalInventoryExtras(extras, -1);
    // The RPC is authoritative for the stored totals.
    const confirmedTotal = Number((/** @type {PoolDayUseMutationResultExpectedData} */ (result)).total ?? total);
    const confirmedBalance = Number((/** @type {PoolDayUseMutationResultExpectedData} */ (result)).balance_due ?? balanceDue);
    const confirmedPayload = {
      ...payload,
      total: confirmedTotal,
      balance_due: confirmedBalance
    };
      writeCache('pool-day-use', [confirmedPayload, .../** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).filter((row) => row.id !== id)], { source: 'local' });
    logActivity('pool_day_use_added', `Day use · ${data.guest_name || 'Walk-in'} · ${data.date} · P${confirmedTotal}`);
    return {
      id: (/** @type {PoolDayUseMutationResultExpectedData} */ (result)).id || id,
      capacityUnverified,
      total: confirmedTotal,
      balance_due: confirmedBalance,
      ...(result?.idempotent === true ? { idempotent: true } : {})
    };
  }
  const offlineRow = {
    ...payload,
    _pending_sync: true,
    _sync_state: 'pending',
    _sync_error: null,
    _day_use_intent_signature: canonicalDayUseIntent(data),
    created_at: new Date().toISOString()
  };
  writeCache('pool-day-use', [offlineRow, .../** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).filter((row) => row.id !== id)], { source: 'local' });
  if (extras.length > 0) {
    applyOfflineDayUseInventoryReservation(extras);
  }
  queueOperation('rpc', 'add_pool_day_use', { payload }, null, {
    _queue_id: `dayuse-${id}`
  });
  logActivity('pool_day_use_added', `(Offline) Day use · ${data.guest_name || 'Walk-in'} · ${data.date} · P${total}`);
  return { id, capacityUnverified, total, balance_due: balanceDue };
}

/**
 * Record the outcome of a charge-to-booking attempt in the durable marker
 * cache. This deliberately does not depend on the `pool-day-use` row still
 * being cached: loading another date range or a background refresh must not
 * destroy the recovery record.
 *
 * Options:
 * - `bookingId`: the booking the charge is posted against.
 * - `bookingNumber`: the human booking reference shown to the operator.
 * - `total`: the authoritative entry total the charge was made for.
 * - `previousPaymentMethod`: the tender the entry carried before the charge,
 *   so a cleared charge can be restored to it.
 * - `state`: 'pending' | 'posted' | 'failed' | 'queued' | 'unknown'.
 * - `tenderUpdated`: true once the entry itself carries the posted tender.
 * - `cleared`: removes the marker entirely, after the operator has verified
 *   that no charge exists (or has voided the posted charge).
 * @param {unknown} id
 * @param {{bookingNumber?: unknown, bookingId?: unknown, total?: unknown, failed?: unknown, pending?: unknown, state?: unknown, tenderUpdated?: unknown, error?: unknown, cleared?: unknown, voidedConfirmed?: unknown, guestName?: unknown, date?: unknown, activityName?: unknown, status?: unknown, previousPaymentMethod?: unknown, expectedUpdatedAt?: unknown, queuedChargeId?: unknown, intent?: object|null}} [options]
 */
export async function markDayUseBookingCharge(id, options = {}) {
  const entryId = String(id || '').trim();
  if (!entryId) throw new Error('Day-use entry ID is required');
  if (options?.cleared === true) {
    const current = getDayUseChargeMarker(entryId);
    const entry = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === entryId);
    if ((current && ['pending', 'queued', 'unknown'].includes(current.state)) || (!current && String(entry?.payment_method || '').trim().toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase())) {
      throw new Error('This charge is pending, queued, uncertain, or posted. Reconcile it in Bookings → Charges before clearing the link.');
    }
    if (current?.state === 'posted' && options?.voidedConfirmed !== true) throw new Error('Confirm the booking charge was voided in Bookings → Charges before clearing its link.');
    removeDayUseChargeMarker(entryId);
    return { success: true };
  }
  const state = options?.failed === true
    ? 'failed'
    : options?.pending === true
      ? 'pending'
      : options?.state === 'failed' || options?.state === 'pending' || options?.state === 'posted' || options?.state === 'queued' || options?.state === 'unknown'
        ? options.state
        : 'posted';
  upsertDayUseChargeMarker(entryId, {
    state,
    bookingId: String(options?.bookingId || ''),
    bookingNumber: String(options?.bookingNumber || ''),
    total: Number(options?.total || 0),
    error: options?.error ? String(options.error) : null,
    previousPaymentMethod: options?.previousPaymentMethod ? String(options.previousPaymentMethod) : null,
    tenderUpdated: options?.tenderUpdated === true,
    guestName: String(options?.guestName || ''),
    date: String(options?.date || ''),
    activityName: String(options?.activityName || ''),
    status: String(options?.status || ''),
    expectedUpdatedAt: options?.expectedUpdatedAt ? String(options.expectedUpdatedAt) : null,
    queuedChargeId: String(options?.queuedChargeId || ''),
    intent: options?.intent && typeof options.intent === 'object' ? options.intent : null
  });
  return { success: true };
}

/**
 * Record that a booking charge was accepted into the local offline queue.
 *
 * The charge is not posted, so the entry keeps the pending tender. When the
 * queue replays the charge successfully, the entry tender is flipped by a
 * dependent queue operation, so the Day Use state follows the ledger instead
 * of being patched optimistically.
 *
 * @param {unknown} id
 * @param {{queuedChargeId?: unknown, bookingId?: unknown, bookingNumber?: unknown, total?: unknown, guestName?: unknown, date?: unknown, activityName?: unknown}} [options]
 */
export async function confirmQueuedDayUseCharge(id, options = {}) {
  const entryId = String(id || '').trim();
  if (!entryId) throw new Error('Day-use entry ID is required');
  const queuedChargeId = String(options?.queuedChargeId || '').trim();
  if (!queuedChargeId) throw new Error('The queued charge reference is required.');
  const existing = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === entryId);
  const priorMarker = getDayUseChargeMarker(entryId);
  if (!existing && !priorMarker) throw new Error('The durable Day Use charge record could not be found. Check Bookings → Charges before retrying.');
  if (priorMarker?.state === 'posted' && priorMarker.tenderUpdated) {
    return { success: true, queued: false, offline: false, posted: true };
  }
  if (priorMarker?.state !== 'posted') upsertDayUseChargeMarker(entryId, {
    state: 'queued',
    bookingId: String(options?.bookingId || ''),
    bookingNumber: String(options?.bookingNumber || ''),
    total: Number(options?.total || 0),
    guestName: String(options?.guestName || ''),
    date: String(options?.date || ''),
    activityName: String(options?.activityName || ''),
    queuedChargeId,
    tenderUpdated: false,
    error: null
  });
  {
    // Always persist the dependent operation. If connectivity returns between
    // enqueue and this callback, replay still sees the same dependency graph.
    const applyQueueId = `dayuse-charge-apply-${entryId}`;
    const applyExists = [...readSyncQueue(), ...readFailedSyncQueue()].some((item) => item?._queue_id === applyQueueId);
    if (!applyExists) queueOperation('rpc', 'update_pool_day_use', {
      payload: {
        id: entryId,
        lodge_id: state.lodgeId,
        idempotency_key: `dayuse-charge-apply:${entryId}`,
        expected_updated_at: existing?.updated_at || null,
        payment_method: 'Charge to booking'
      }
    }, null, {
      _queue_id: applyQueueId,
      _depends_on: `booking-charge-${queuedChargeId}`
    });
  }
  return { success: true, queued: true, offline: !state.isOnline };
}

/**
 * Update the payment method of an existing day-use entry.
 * The update_pool_day_use RPC supports status, payment_method and
 * settle_balance only, so this is the whole supported update surface.
 * @param {unknown} id @param {string} paymentMethod
 */
export async function updatePoolDayUsePaymentMethod(id, paymentMethod) {
  const method = String(paymentMethod || '').trim();
  if (!method) throw new Error('Payment method is required');
  return updatePoolDayUseEntryFields(id, { payment_method: method });
}

/** @param {unknown} id @param {unknown} status */
export async function updatePoolDayUseStatus(id, status) {
  const normalizedStatus = normalizeDayUseStatus(status);
  if (normalizedStatus !== 'cancelled') {
    // Reopening a cancelled row returns its places to sale. Recheck the
    // activity archive state, closed/season rules, resource overlap and the
    // slot capacity against the current rows before restoring it.
    let existing = /** @type {PoolDayUseExpectedData|undefined} */ (/** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === id))
    if (!existing && state.isOnline) existing = (await getPoolDayUseById(id)) || undefined
    if (existing && String(existing.status || '').trim().toLowerCase() === 'cancelled') {
      await checkExclusiveEventConflict(String(existing.date || ''), `${String(existing.date || '')}T23:59:59`)
      await assertResourceAvailability(/** @type {PoolDayUsePayloadExpectedData} */ (existing), id)
      const capacity = await assertSlotCapacity(existing, id)
      if (capacity.verified === false) {
        throw new Error('The activity rules for this entry could not be verified. Restore the activity in Activity Setup before reopening the entry.')
      }
    }
  }
  const result = await updatePoolDayUseEntryFields(id, { status: normalizedStatus });
  return { success: true, status: normalizedStatus, offline: result.offline === true };
}

/** Persist the exact local marker for a Day Use charge and refuse unsafe clearing. */
export async function markDayUseBookingCharge(id, options = {}) {
  const entryId = String(id || '').trim();
  if (!entryId) throw new Error('Day-use entry ID is required');
  if (options?.cleared === true) {
    const current = getDayUseChargeMarker(entryId);
    const entry = readCache('pool-day-use').find((row) => row.id === entryId);
    if ((current && ['pending', 'queued', 'unknown'].includes(current.state)) || (!current && String(entry?.payment_method || '').trim().toLowerCase() === DAY_USE_CHARGE_PENDING.toLowerCase())) {
      throw new Error('This charge is pending, queued, uncertain, or posted. Reconcile it in Bookings → Charges before clearing the link.');
    }
    if (current?.state === 'posted' && options?.voidedConfirmed !== true) {
      throw new Error('Confirm the booking charge was voided in Bookings → Charges before clearing its link.');
    }
    removeDayUseChargeMarker(entryId);
    return { success: true };
  }
  const markerState = options?.failed === true
    ? 'failed'
    : options?.pending === true
      ? 'pending'
      : ['failed', 'pending', 'posted', 'queued', 'unknown'].includes(options?.state) ? options.state : 'posted';
  upsertDayUseChargeMarker(entryId, {
    state: markerState,
    bookingId: String(options?.bookingId || ''),
    bookingNumber: String(options?.bookingNumber || ''),
    total: Number(options?.total || 0),
    error: options?.error ? String(options.error) : null,
    previousPaymentMethod: options?.previousPaymentMethod ? String(options.previousPaymentMethod) : null,
    tenderUpdated: options?.tenderUpdated === true,
    guestName: String(options?.guestName || ''),
    date: String(options?.date || ''),
    activityName: String(options?.activityName || ''),
    status: String(options?.status || ''),
    expectedUpdatedAt: options?.expectedUpdatedAt ? String(options.expectedUpdatedAt) : null,
    queuedChargeId: String(options?.queuedChargeId || ''),
    intent: options?.intent && typeof options.intent === 'object' ? options.intent : null
  });
  return { success: true };
}

/** Preserve a booking-charge operation as pending until the exact ledger replay settles. */
export async function confirmQueuedDayUseCharge(id, options = {}) {
  const entryId = String(id || '').trim();
  if (!entryId) throw new Error('Day-use entry ID is required');
  const queuedChargeId = String(options?.queuedChargeId || '').trim();
  if (!queuedChargeId) throw new Error('The queued charge reference is required.');
  const existing = readCache('pool-day-use').find((row) => row.id === entryId);
  const priorMarker = getDayUseChargeMarker(entryId);
  if (!existing && !priorMarker) throw new Error('The durable Day Use charge record could not be found. Check Bookings → Charges before retrying.');
  if (priorMarker?.state === 'posted' && priorMarker.tenderUpdated) {
    return { success: true, queued: false, offline: false, posted: true };
  }
  if (priorMarker?.state !== 'posted') upsertDayUseChargeMarker(entryId, {
    state: 'queued',
    bookingId: String(options?.bookingId || ''),
    bookingNumber: String(options?.bookingNumber || ''),
    total: Number(options?.total || 0),
    guestName: String(options?.guestName || ''),
    date: String(options?.date || ''),
    activityName: String(options?.activityName || ''),
    queuedChargeId,
    tenderUpdated: false,
    error: null
  });
  const applyQueueId = `dayuse-charge-apply-${entryId}`;
  const applyExists = [...readSyncQueue(), ...readFailedSyncQueue()].some((item) => item?._queue_id === applyQueueId);
  if (!applyExists) queueOperation('rpc', 'update_pool_day_use', {
    payload: {
      id: entryId,
      lodge_id: state.lodgeId,
      idempotency_key: `dayuse-charge-apply:${entryId}`,
      expected_updated_at: existing?.updated_at || null,
      payment_method: 'Charge to booking'
    }
  }, null, {
    _queue_id: applyQueueId,
    _depends_on: `booking-charge-${queuedChargeId}`
  });
  return { success: true, queued: true, offline: !state.isOnline };
}

/** Update tender through the existing server command, preserving offline replay behavior. */
export async function updatePoolDayUsePaymentMethod(id, paymentMethod) {
  const method = String(paymentMethod || '').trim();
  if (!method) throw new Error('Payment method is required');
  return updatePoolDayUseEntryFields(id, { payment_method: method });
}

export async function settlePoolDayUseBalance(id, method = 'Cash', markCompleted = true) {
  if (!id) throw new Error('Day-use entry ID is required');
  const existing = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).find((row) => row.id === id);
  if (!existing) throw new Error('Day-use entry could not be found.');
  // The booking ledger owns a charged entry. Collecting a desk balance as
  // well would take the same money twice.
  if (DAY_USE_BOOKING_OWNED_TENDERS.has(String(existing.payment_method || '').trim().toLowerCase())) {
    throw new Error('This entry is charged to a booking. Settle it in Bookings; the Day Use desk must not collect the balance again.');
  }
  const chargeMarker = getDayUseChargeMarker(String(id));
  if (chargeMarker && ['pending', 'queued', 'unknown'].includes(chargeMarker.state)) {
    throw new Error('A booking charge is pending or uncertain. Check Bookings → Charges before collecting at the Day Use desk.');
  }
  const total = Number(existing.total || 0);
  const update = {
    deposit_amount: total,
    balance_due: 0,
    payment_method: method || existing.payment_method || 'Cash',
    ...(markCompleted ? { status: 'completed' } : {})
  };
  const result = await updatePoolDayUseEntryFields(id, update);
  logActivity(
    'pool_day_use_balance_settled',
    `${result.offline ? '(Offline) ' : ''}Day use balance settled · ${existing.guest_name || 'Walk-in'} · ${existing.date} · P${Math.max(0, Number(existing.balance_due || 0)).toFixed(2)}`
  );
  return {
    success: true,
    offline: result.offline === true,
    status: markCompleted ? 'completed' : existing.status,
    balance_due: 0,
    payment_method: update.payment_method
  };
}

/** @param {string} id */
export async function deletePoolDayUse(id) {
  if (!id) throw new Error('Pool day-use ID is required');
  if (!state.isOnline) {
    const cached = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'));
    const existing = cached.find((row) => row.id === id);
    const dependsOn = existing?._pending_sync ? `dayuse-${id}` : null;
    if (Array.isArray(existing?.extras) && existing.extras.length > 0) {
      restoreOfflineDayUseInventoryReservation(existing.extras);
    }
    writeCache('pool-day-use', cached.filter((row) => row.id !== id), { source: 'local' });
    queueOperation('rpc', 'delete_pool_day_use', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      p_idempotency_key: `dayuse-delete:${id}`
    }, null, {
      ...(dependsOn ? { _depends_on: dependsOn } : {}),
      _inventory_extras: Array.isArray(existing?.extras) ? existing.extras : []
    });
    removeDayUseChargeMarker(id);
    return { success: true };
  }
  const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('delete_pool_day_use', {
    p_id: id,
    p_lodge_id: state.lodgeId,
    p_idempotency_key: `dayuse-delete:${id}`
  });
  if (error) throw new Error(error.message);
  if (!/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (result)?.success) throw new Error(/** @type {string} */ (/** @type {PoolDayUseMutationResultExpectedData|null|undefined} */ (result)?.error || 'Could not delete pool day-use entry'));
  // The checked-in delete RPC removes the entry without reversing its extras,
  // so adding the extras back to the local cache would invent stock the server
  // never restored. Wait for the next authoritative inventory refresh.
  writeCache('pool-day-use', /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).filter((row) => row.id !== id), { source: 'local' });
  removeDayUseChargeMarker(id);
  return { success: true };
}

/**
 * Read every day-use entry whose booking charge has not settled, across all
 * dates, so an unresolved charge can be reconstructed after a reload.
 * @returns {Promise<PoolDayUseExpectedData[]>}
 */
export async function getPendingDayUseCharges() {
  const pendingMarker = 'Charge to booking (pending)';
  const cached = /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use'));
  if (!state.isOnline) return /** @type {PoolDayUseExpectedData[]} */ (mergePendingDayUseRows(cached, cached));
  try {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase)
      .from('pool_day_use')
      .select(POOL_DAY_USE_LIST_SELECT)
      .eq('lodge_id', state.lodgeId)
      .eq('payment_method', pendingMarker);
    if (error) throw new Error(error.message);
    const rows = /** @type {PoolDayUseExpectedData[]} */ (data || []);
    return /** @type {PoolDayUseExpectedData[]} */ (mergePendingDayUseRows(rows, cached));
  } catch {
    return /** @type {PoolDayUseExpectedData[]} */ (mergePendingDayUseRows(cached, cached));
  }
}

/** @param {string} date */
export async function getPoolDayUseSummary(date) {
  const entries = state.isOnline ?
  /** @type {PoolDayUseExpectedData[]} */ ((await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('pool_day_use').select('*').eq('lodge_id', state.lodgeId).eq('date', date)).data || []) :
  /** @type {PoolDayUseExpectedData[]} */ (readCache('pool-day-use')).filter((row) => row.date === date);
  return {
    total: entries.reduce((s, e) => s + (e.total || 0), 0),
    adults: entries.reduce((s, e) => s + (e.adults || 0), 0),
    children: entries.reduce((s, e) => s + (e.children || 0), 0),
    entries
  };
}

/** Load unresolved booking charges. Online read failures remain errors, not an empty recovery list. */
export async function getPendingDayUseCharges() {
  const cached = readCache('pool-day-use');
  if (!state.isOnline) return mergePendingDayUseRows(cached, cached);
  if (!state.supabase || !state.lodgeId) throw new Error('The active lodge authority is unavailable for the pending-charge read.');
  const { data, error } = await state.supabase
    .from('pool_day_use')
    .select(POOL_DAY_USE_LIST_SELECT)
    .eq('lodge_id', state.lodgeId)
    .eq('payment_method', DAY_USE_CHARGE_PENDING);
  if (error) throw new Error(error.message);
  return mergePendingDayUseRows(Array.isArray(data) ? data : [], cached);
}
