import { randomUUID } from 'crypto';
import crypto from 'crypto';
import { state } from '../state.js';
import { getAllRooms, getRoomById } from './rooms.js';
import { getAllCustomers } from './customers.js';
import { normalizeLodgeId } from './shared.js';
import { getLocalDateKey, recordCriticalError } from './operationalLog.js';
import {
  DEBUG_CACHE_FALLBACKS,
  readCache,
  writeCache,
  refreshCache,
  queueOperation,
  queueRpcGraph,
  readSyncQueue,
  readFailedSyncQueue,
  appendOperationJournalEntry,
  logActivity,
  createBackup,
  dedupePromise
} from './infrastructure.js';
import { assertCreationWithinUsageLimit } from './usage.js';
import {
  isMissingInvoiceNumberRpcError,
  roundMoneyValue
} from './finance.js';
import { mergeRemoteBookingsWithLocalState } from './bookingMerge.js';
import {
  cleanDisplayText,
  resolveBookingDisplayName,
  resolveCustomerDisplayName,
  summarizeEventInvoiceGroup
} from './bookingInvoiceModel.js';
import { EVENT_BOOKING_CACHE_SELECT } from './eventBookingProjection.js';
import { patchCachedQuotationSyncState } from './syncCache.js';
import { getDayUseChargeMarker, upsertDayUseChargeMarker } from './dayUseChargeMarkers.js';
import { computeStayTotal, isCampsitePriced, normalizeRateMode, validateAccommodationOccupancy } from '../../shared/accommodation.js';
import { getBookingFinancialView } from '../../shared/bookingFinancials.js';

// initDatabase installs this client before the connectivity probe can mark the
// app online and before IPC handlers call this domain. The local non-null views
// below preserve existing dereferences; they do not add runtime validation.
/** @typedef {import('../../shared/desktopIpcContracts.js').ReadMetadataRows} ReadMetadataRows */
/**
 * Expected query projection and locally merged booking view used by the list
 * readers below. Cache JSON remains unvalidated; this view documents the fields
 * those readers already consume.
 * @typedef {{id: string, booking_id?: string, booking_number?: unknown, booking_reference?: unknown, lodge_id?: string | null | undefined, customer_id?: string | null | undefined, room_id?: string | null | undefined, check_in: string, check_out?: string | null | undefined, status?: string | null | undefined, payment_status?: string | null | undefined, total_amount?: number | string | null | undefined, amount_paid?: number | string | null | undefined, charges_total?: number | string | null | undefined, deposit_amount?: number | string | null | undefined, notes?: string | null | undefined, is_exclusive_event?: boolean, invoice_number?: string | null | undefined, _local_invoice_number?: unknown, created_at?: string | null, updated_at?: string | null, customer_name?: string | null | undefined, customer_phone?: string | null | undefined, customer_email?: string | null | undefined, room_number?: string | null | undefined, room_type?: string | null | undefined, rate_per_night?: number | string | null | undefined, _pending_sync?: boolean, _sync_state?: string, _financial_estimate?: boolean, _pending_payment?: boolean, _pricing_estimate?: boolean, _sync_created_offline?: boolean, _queue_id?: unknown, _estimated_total_amount?: number | string | null, _estimated_amount_paid?: number | string | null, _estimated_payment_status?: unknown, _pending_refund_request?: BookingRefundRequestExpectedData, refund_request_pending?: boolean, refund_request_saved_at?: string | null, refund_settled?: boolean, refund_amount?: number | null, retained_amount?: number | null, retained_percent?: number | null, refund_method?: string | null, refund_approved_at?: string | null, customers?: {name?: string | null, phone?: string | null, email?: string | null} | null, rooms?: {room_number?: string | null, room_type?: string | null, rate_per_night?: number | string | null} | null}} BookingListExpectedData
 * @typedef {BookingListExpectedData & {source?: string | null}} PendingOnlineBookingExpectedData
 * @typedef {{booking_id: string, refund_amount: number, retained_amount: number, retained_percent: number, method: string, created_at: string}} RefundSettlementExpectedData
 * @typedef {{customer_id: string|null|undefined, room_id: string|null|undefined, check_in: string, check_out: string, adults?: number|string|null, children?: number|string|null, tents?: number|string|null, vehicles?: number|string|null, total_amount?: number|string|null, deposit_amount?: number|string|null, payment_method?: string|null, notes?: string|null, created_by?: string|null, allow_total_override?: boolean, corporate_account_id?: string|null}} BookingCreateExpectedData
 * @typedef {{room_id: string|null|undefined, check_in: string, check_out: string, adults?: number|string|null, children?: number|string|null, tents?: number|string|null, tents_count?: number|string|null, vehicles?: number|string|null, vehicles_count?: number|string|null, customer_id?: string|null, total_amount?: number|string|null, deposit_amount?: number|string|null, payment_method?: string|null, notes?: string|null, expected_updated_at?: string|null, corporate_account_id?: string|null}} BookingUpdateExpectedData
 * @typedef {{event_name: string, check_in: string, check_out: string, operation_id?: string|null, contact_email?: string|null, contact_phone?: string|null, created_by?: string|null, deposit_amount?: number|string|null, event_daily_rate?: number|string|null, notes?: string|null, payment_method?: string|null}} EventBookingCreateExpectedData
 * Room fields consumed by the existing booking pricing path; getRoomById returns an expected-data row without runtime validation.
 * @typedef {Record<string, unknown> & {max_occupancy?: number|string|null, rate_per_night?: number|string|null, accommodation_kind?: unknown, rate_mode?: unknown}} BookingPricingRoomExpectedData
 * @typedef {{id: string, booking_id: string, status: string, updated_at?: string | null, created_at?: string | null, approved_at?: string | null, retained_percent?: number | string | null, method?: string | null, notes?: string | null, proof_reference?: string | null, approval_note?: string | null, [field: string]: unknown}} BookingRefundRequestExpectedData
 * The multi-room idempotency checks read persisted queue rows through this existing reader view; fields remain unknown and are not validated.
 * @typedef {ReturnType<typeof readSyncQueue>[number] & {
 *   data: (NonNullable<ReturnType<typeof readSyncQueue>[number]['data']> & {
 *     p_group_key: unknown | undefined,
 *     p_total_amount: unknown | undefined,
 *     p_id: unknown | undefined,
 *     payload: ({id: unknown | undefined, quotation_id: unknown | undefined} & Record<string, unknown>) | null | undefined
 *   }) | null | undefined,
 *   _local_booking_ids: unknown | undefined
 * }} MultiRoomBookingQueueReadView
 * Day Use charge retry reads only these persisted optional queue metadata
 * fields; the queue JSON remains unvalidated expected data.
 * @typedef {ReturnType<typeof readSyncQueue>[number] & {
 *   _local_charge_id?: unknown,
 *   _depends_on_all?: unknown
 * }} BookingDayUseQueueReadExpectedView
 *
 * Fields consumed from the booking-refund IPC payload and legacy aliases.
 * This is an expected read view only: the IPC payload is not validated, and
 * optional keys preserve the existing partial/default-input behavior.
 * @typedef {{retained_percent?: unknown, retainedPercent?: unknown, method?: unknown, notes?: unknown, proof_reference?: unknown, proofReference?: unknown, approval_note?: unknown, approvalNote?: unknown, approver_pin?: unknown, approverPin?: unknown, request_id?: unknown, requestId?: unknown}} RefundBookingOptionsExpectedData
 * @typedef {{id: string, customer_id?: string | null, name?: string | null, phone?: string | null, email?: string | null, _pending_sync?: boolean}} BookingCustomerCacheExpectedData
 * The event customer lookup selects only `id`; this is an expected PostgREST row view, not runtime validation.
 * @typedef {{id: string}} EventCustomerIdQueryExpectedData
 * @typedef {{id: string, room_number?: string | null, room_type?: string | null, rate_per_night?: number | string | null, status?: string|null}} BookingRoomCacheExpectedData
 * Offline quotation conversion reads these fields from the persisted room cache; JSON remains unvalidated.
 * @typedef {BookingRoomCacheExpectedData & {status?: unknown, rate_mode?: unknown}} OfflineQuotationRoomCacheExpectedData
 * Quotations selected from public.quotations or read back from the local cache. Cache/RPC rows are expected data, not validated by this view.
 * room_number and customer_email are optional legacy-cache display fallbacks, not columns in public.quotations.
 * @typedef {{id: string, quotation_number?: string | null | undefined, quotation_type?: string | null, event_name?: string | null, event_daily_rate?: number | string | null, customer_id?: string | null | undefined, customer_name?: string | null | undefined, customer_phone?: string | null, customer_email?: string | null, room_id?: string | null, room_name?: string | null, room_number?: string | null, check_in?: string | null, check_out?: string | null, adults?: number | string | null, children?: number | string | null, subtotal?: number | string | null, tax_amount?: number | string | null, tax_rate?: number | string | null, total_amount?: number | string | null, currency?: string | null, notes?: string | null, status?: string | null | undefined, valid_until?: string | null, converted_booking_id?: string | null, accommodation_lines?: unknown, customers?: {email?: string | null} | null, created_at?: string | null, updated_at?: string | null}} QuotationExpectedData
 * Offline createQuotation adds _pending_sync before updateQuotation and markQuotationSent consume these cached rows.
 * @typedef {QuotationExpectedData & {_pending_sync?: boolean}} QuotationLifecycleCacheExpectedData
 * Read-only customer fields consumed by quotation presentation; cached customer JSON is not runtime-validated.
 * @typedef {{id: string, name?: string | null, phone?: string | null, email?: string | null}} QuotationCustomerExpectedData
 * Read-only room fields consumed by quotation presentation; cached room JSON is not runtime-validated.
 * @typedef {{id: string, room_number?: string | null, room_type?: string | null, rate_per_night?: number | string | null}} QuotationRoomExpectedData
 * Renderer create and duplicateQuotation construct this field set before passing it through the existing quotations IPC call. The IPC payload and duplicate source are expected data only; neither is runtime-validated here. duplicateQuotation may pass tax_amount, but buildQuotationRecord currently recalculates it from tax_rate and ignores the supplied amount. Optional tax_rate and parent_quotation_id reflect their absence from one or both producers.
 * @typedef {{customer_id: string | null | undefined, customer_name: string | null | undefined, customer_phone: string | null | undefined, quotation_type: string | null | undefined, event_name: string | null | undefined, event_daily_rate: number | string | null | undefined, room_id: string | null | undefined, room_name: string | null | undefined, accommodation_lines: unknown, check_in: string | null | undefined, check_out: string | null | undefined, adults: number | string | null | undefined, children: number | string | null | undefined, subtotal: number | string | null | undefined, tax_amount?: number | string | null, currency: string | null | undefined, notes: string | null | undefined, valid_until: string | null | undefined, tax_rate?: number | string | null, parent_quotation_id?: string | null}} QuotationRecordInputExpectedData
 * Partial field overrides used only by createQuotation's online/offline record creation branches.
 * @typedef {{id?: string, quotation_number?: string, created_at?: string, updated_at?: string}} QuotationRecordOverridesExpectedData
 * Booking projection returned by the local quotation link query and cached bookings; this does not validate returned or persisted JSON.
 * @typedef {{id: string, quotation_id: string | null}} QuotationBookingLinkExpectedData

/** Error metadata already read/written by booking operation branches. The view
 * preserves existing thrown values and does not add runtime validation.
 * @typedef {Error & {code?: string, booking_id?: string, definitiveIntent?: boolean}} BookingOperationErrorExpectedView
 */
/** @typedef {{message?: string} | null | undefined} BookingThrownMessageReadView */
/** @typedef {{message: string}} BookingDirectThrownMessageReadView */

/**
 * Local/offline cache writes preserve the current profile's nullable lodge id and raw actor id; cache values are not validated.
 * @typedef {{id: string, lodge_id: string | null, group_key: string, customer_id: string | null, invoice_number: string, issued_at: string, due_date?: string | null, notes: string | null, created_by?: unknown, created_at: string, updated_at: string, event_booking_id?: unknown, _pending_sync?: boolean, _sync_state?: string, _financial_estimate?: boolean}} BookingInvoiceGroupCacheRow
 * @typedef {Omit<BookingInvoiceGroupCacheRow, 'id' | 'group_key'> & ({id: string, group_key?: string} | {id?: string, group_key: string})} BookingInvoiceGroupInput
 * @typedef {{group_id: string, booking_id: string, lodge_id: string, line_order: number, created_at?: string | null, _pending_sync?: boolean, _sync_state?: string}} BookingInvoiceGroupLineCacheRow
 * @typedef {{booking_id: string, line_order?: number, lodge_id?: string | null, group_id?: string, created_at?: string | null, _pending_sync?: boolean, _sync_state?: string}} BookingInvoiceGroupLineInput
 * @typedef {{id: string, booking_id: string, lodge_id: string, invoice_number: string | null, issued_at: string, due_date?: string | null, notes?: string | null, created_at?: string | null}} BookingInvoiceRecord
 * Group-invoice consumer view assembled by getBookingInvoices; cached and query source rows remain expected data, not runtime-validated.
 * @typedef {{booking_id: string, balance_due?: unknown, amount_paid?: unknown}} BookingInvoiceGroupConsumerLineExpectedData
 * @typedef {{booking_id: string, invoice_number: string, _accommodation_group?: unknown, accommodation_group_id?: unknown, balance_due?: unknown, _room_lines?: BookingInvoiceGroupConsumerLineExpectedData[]}} BookingInvoiceGroupConsumerExpectedData
 * @typedef {{success: true, group_id: string, group_key: string, invoice_number: string, booking_ids: string[]} | {success: false, error: string}} CreateBookingInvoiceGroupRpcResult
 * Multi-room request and row views document existing producer/consumer expectations; persisted/cache input is not validated by these declarations.
 * @typedef {{room_id: string, adults?: number | string | null, children?: number | string | null, tents?: number | string | null, vehicles?: number | string | null}} MultiRoomBookingRoomInput
 * @typedef {{customer_id: string, check_in: string | null, check_out: string | null, rooms: MultiRoomBookingRoomInput[], deposit_amount?: number | string | null, total_amount?: number | string | null, payment_method?: string | null, notes?: string | null, group_id?: string, idempotency_key?: string, created_by?: string | null, quotation_id?: string, corporate_account_id?: string, tents?: number | string | null, vehicles?: number | string | null, lodge_id?: string | null} | Record<string, undefined>} MultiRoomBookingRequest
 * @typedef {{room_id: string, adults: number, children: number, tents: number, vehicles: number}} MultiRoomBookingRoomLineExpectedData
 * @typedef {{p_lodge_id: string | null, p_customer_id: string, p_check_in: string, p_check_out: string, p_rooms: Array<{room_id: string, adults: number, children: number, tents: number, vehicles: number}>, p_total_amount: number | string | null, p_deposit_amount: number, p_deposit_method: string | null, p_notes: string, p_created_by: string | null, p_group_key: string, p_idempotency_key: string}} CreateMultiRoomBookingRpcPayload
 * @typedef {{id: string, notes?: string | null, _estimated_total_amount?: number | string | null, _estimated_amount_paid?: number | string | null, room_id?: string | null, room_number?: string | null, _pending_sync?: boolean, _financial_estimate?: boolean}} MultiRoomCachedBooking
 * @typedef {{id: string, room_number?: string | null, max_occupancy?: number | string | null, rate_per_night?: number | string | null}} MultiRoomExpectedRoom
 * The offline reschedule path reads these database/cache columns. Cache JSON and IPC input remain unvalidated expected data.
 * @typedef {Record<string, unknown> & {id: string, status: string, room_id?: string | null, check_in: string, check_out: string, updated_at?: string | null, customer_id?: string | null, adults?: number | string | null, children?: number | string | null, tents?: number | string | null, tents_count?: number | string | null, vehicles?: number | string | null, vehicles_count?: number | string | null, total_amount?: number | string | null, amount_paid?: number | string | null, charges_total?: number | string | null, _estimated_total_amount?: number | string | null, _estimated_amount_paid?: number | string | null, _estimated_payment_status?: unknown, _financial_estimate?: boolean, _pending_payment?: boolean, _pricing_estimate?: boolean, _sync_created_offline?: boolean, _pending_sync?: boolean, _sync_state?: string}} BookingRescheduleCacheExpectedData
 * Local room columns consumed by rescheduling; persisted cache values are not validated here.
 * @typedef {Record<string, unknown> & {id: string, status: string, room_number: string, rate_per_night: number | string, accommodation_kind?: unknown, kind?: unknown, rate_mode?: unknown, rate_per_person?: number | string | null, rate_per_tent?: number | string | null, rate_per_vehicle?: number | string | null}} BookingRescheduleRoomExpectedData
 * Quotation fields consumed by the multi-room conversion branch. Online SQL rows and cached quotation projections are expected-data inputs; this view does not validate either source.
 * @typedef {{id: string, status: string, quotation_type?: unknown, customer_id?: string | null, check_in: string | null, check_out: string | null, accommodation_lines: unknown, notes?: string | null, subtotal: number | string | null, converted_booking_id?: unknown}} MultiRoomQuotationConversionExpectedData
 * @typedef {{room_id: string, adults: number, children: number, tents: number, vehicles: number, room: MultiRoomExpectedRoom, campsite: boolean, total: number}} MultiRoomPlan
 * @typedef {{booking_id: string, room_id: string, room_number: string | null, total_amount: number, deposit_amount: number, _local_booking_id: string, _estimated_total_amount: number, _estimated_amount_paid: number, _estimated_payment_status: string, _pending_sync: true, _financial_estimate: true, _sync_created_offline: true, _sync_state: 'pending'}} MultiRoomLocalChild
 * SQL RPC envelope; local pending flags are added only by the offline producer below.
 * @typedef {{success: false, error?: string, code?: string, operation_id?: string} | {success: true, group_id: string, group_invoice_number?: string | null, booking_ids: string[], bookings?: Array<{_pending_sync?: boolean}>, total_amount?: number, deposit_amount?: number, operation_id?: string, lodge_id?: string, actor_id?: string | null, receipt?: {group_id?: string, group_key?: string, booking_ids?: string[]}, quotation_id?: string | null, quotation_recovery_required?: boolean, quotation_error?: string | null}} CreateMultiRoomBookingExpectedResult
 * @typedef {Extract<CreateMultiRoomBookingExpectedResult, {success: true}>} CreateMultiRoomBookingRpcSuccessResult
 * Offline return rows are provisional cached estimates; fields stay distinct from the authoritative online RPC receipt.
 * @typedef {{success: true, offline?: true, pendingSync?: true, idempotent?: true, group_id: string, group_invoice_number: string|null, booking_ids: string[], bookings: Array<{booking_id: string, room_id: string | null | undefined, total_amount: number, deposit_amount: number, _pending_sync: true, _financial_estimate: true}>, total_amount: number, deposit_amount: number, quotation_id?: undefined, quotation_recovery_required?: undefined, quotation_error?: undefined}} CreateMultiRoomBookingOfflineSuccessResult
 * @typedef {(CreateMultiRoomBookingRpcSuccessResult & {offline: false}) | CreateMultiRoomBookingOfflineSuccessResult} CreateMultiRoomBookingSuccessResult
 */

// ─── BOOKINGS ─────────────────────────────────────────────────────────────────

/** @param {unknown} rows @param {unknown} source @param {unknown} complete @returns {ReadMetadataRows} */
function withReadMetadata(rows, source, complete) {
  const result = Array.isArray(rows) ? rows : []
  Object.defineProperties(result, {
    _source: { value: source, enumerable: true, configurable: true },
    _complete: { value: complete === true, enumerable: true, configurable: true }
  })
  return /** @type {ReadMetadataRows} */ (result)
}

/** @param {unknown} bookingId */
function buildLocalPendingInvoiceNumber(bookingId) {
  const suffix = String(bookingId || randomUUID()).replace(/-/g, '').slice(0, 8).toUpperCase();
  return `PENDING-${suffix}`;
}

/**
 * @param {{lodgeId?: unknown, customerId?: unknown, checkIn?: unknown, checkOut?: unknown, rooms?: Array<{room_id?: unknown}>}} input
 */
function buildAccommodationGroupId({ lodgeId, customerId, checkIn, checkOut, rooms = [] }) {
  const signature = JSON.stringify({
    lodge_id: normalizeLodgeId(lodgeId) || 'no-lodge',
    customer_id: String(customerId || ''),
    check_in: String(checkIn || ''),
    check_out: String(checkOut || ''),
    room_ids: [...rooms].map((room) => String(room.room_id || '')).sort()
  });
  return 'stay-' + crypto.createHash('sha256').update('booking-group-intent:' + signature).digest('hex').slice(0, 24);
}

function appendAccommodationGroupMetadata(notes = '', groupId = '', roomCount = 1) {
  const cleanNotes = String(notes || '').
  replace(/\[STAY_GROUP:[^\]]+\]/g, '').
  replace(/\[STAY_ROOMS:\d+\]/g, '').
  trim();
  return [
  cleanNotes,
  groupId ? `[STAY_GROUP:${groupId}]` : '',
  roomCount > 1 ? `[STAY_ROOMS:${roomCount}]` : ''].
  filter(Boolean).
  join(' ');
}

/** @param {string | null} [notes] */
function parseAccommodationGroupId(notes = '') {
  return String(notes || '').match(/\[STAY_GROUP:([^\]]+)\]/)?.[1] || null;
}

function parseAccommodationRoomCount(notes = '') {
  const count = Number(String(notes || '').match(/\[STAY_ROOMS:(\d+)\]/)?.[1] || 0);
  return Number.isFinite(count) && count > 0 ? count : null;
}

/** @param {string | null} [notes] */
function stripAccommodationGroupMetadata(notes = '') {
  return String(notes || '').
  replace(/\[STAY_GROUP:[^\]]+\]/g, '').
  replace(/\[STAY_ROOMS:\d+\]/g, '').
  trim();
}

/**
 * Project the already-constructed group invoice intent and lines into cache.
 * These views describe this module's cache/RPC producer shapes; cache JSON is
 * not validated here, preserving the existing cache behavior. The asserted
 * empty default is an existing sentinel: the id/group_key guard returns before
 * any required group field is consumed.
 * @param {BookingInvoiceGroupInput} [group]
 * @param {BookingInvoiceGroupLineInput[]} lines
 * @returns {(BookingInvoiceGroupInput & {id: string}) | null}
 */
function upsertCachedBookingInvoiceGroup(group = /** @type {BookingInvoiceGroupInput} */ ({}), lines = []) {
  if (!group?.id && !group?.group_key) return null;
  const groupId = group.id || `local-${group.group_key}`;
  const normalizedGroup = { ...group, id: groupId };
  // Keep the original .filter receiver: a malformed truthy cache value still
  // throws at the same operation; the assertion only describes expected rows.
  writeCache('booking-invoice-groups', [
    normalizedGroup,
    .../** @type {BookingInvoiceGroupCacheRow[]} */ (readCache('booking-invoice-groups') || []).filter((row) =>
      row?.id !== groupId && row?.group_key !== group.group_key)
  ]);
  const normalizedLines = (lines || []).map((line, index) => ({
    ...line,
    group_id: groupId,
    lodge_id: line.lodge_id || group.lodge_id || state.lodgeId,
    line_order: Number(line.line_order || index + 1)
  })).filter((line) => line.booking_id);
  const lineBookingIds = new Set(normalizedLines.map((line) => line.booking_id));
  writeCache('booking-invoice-group-lines', [
    ...normalizedLines,
    .../** @type {BookingInvoiceGroupLineCacheRow[]} */ (readCache('booking-invoice-group-lines') || []).filter((line) => !lineBookingIds.has(line?.booking_id))
  ]);
  return normalizedGroup;
}

/**
 * @param {{groupKey: string, customerId?: string | null, bookingIds: string[], notes?: string, createdBy?: string | null}} input
 */
async function createBookingInvoiceGroup({ groupKey, customerId, bookingIds, notes = '', createdBy = null }) {
  const cleanBookingIds = [...new Set((bookingIds || []).filter(Boolean))];
  if (!groupKey || cleanBookingIds.length < 2) return null;
  if (state.isOnline) {
    // initializeInfrastructure creates the client before connectivity can mark
    // the app online; retain this RPC's existing call/failure behavior.
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_booking_invoice_group', {
      p_lodge_id: state.lodgeId,
      p_group_key: groupKey,
      p_customer_id: customerId || null,
      p_booking_ids: cleanBookingIds,
      p_invoice_number: null,
      p_notes: notes || null,
      p_created_by: createdBy || state.currentUser?.id || null
    });
    if (error) throw new Error(error.message);
    // The RPC's SQL producer returns this JSON envelope. Its existing success
    // check remains the runtime guard; this view adds no further validation.
    const groupResult = /** @type {CreateBookingInvoiceGroupRpcResult | null} */ (data);
    if (!groupResult || !groupResult.success) throw new Error(groupResult?.error || 'Could not create group invoice');
    const now = new Date().toISOString();
    return upsertCachedBookingInvoiceGroup({
      id: groupResult.group_id,
      lodge_id: state.lodgeId,
      group_key: groupResult.group_key || groupKey,
      customer_id: customerId || null,
      invoice_number: groupResult.invoice_number,
      issued_at: now,
      due_date: null,
      notes: notes || '',
      created_by: createdBy || state.currentUser?.id || null,
      created_at: now,
      updated_at: now
    }, cleanBookingIds.map((bookingId, index) => ({
      booking_id: bookingId,
      line_order: index + 1
    })));
  }

  const now = new Date().toISOString();
  const group = upsertCachedBookingInvoiceGroup({
    id: `local-${groupKey}`,
    lodge_id: state.lodgeId,
    group_key: groupKey,
    customer_id: customerId || null,
    invoice_number: buildLocalPendingInvoiceNumber(groupKey),
    issued_at: now,
    due_date: null,
    notes: notes || '',
    created_by: createdBy || state.currentUser?.id || null,
    created_at: now,
    updated_at: now,
    _pending_sync: true,
    _sync_state: 'pending'
  }, cleanBookingIds.map((bookingId, index) => ({
    booking_id: bookingId,
    line_order: index + 1,
    _pending_sync: true,
    _sync_state: 'pending'
  })));
  queueOperation('rpc', 'create_booking_invoice_group', {
    p_lodge_id: state.lodgeId,
    p_group_key: groupKey,
    p_customer_id: customerId || null,
    p_booking_ids: cleanBookingIds,
    p_invoice_number: null,
    p_notes: notes || null,
    p_created_by: createdBy || state.currentUser?.id || null
  }, null, {
    _queue_id: `booking-invoice-group-${groupKey}`,
    _depends_on: `booking-${cleanBookingIds[cleanBookingIds.length - 1]}`
  });
  return group;
}

/** @param {unknown} totalAmount @param {unknown} [depositAmount] */
function buildOfflineBookingFinancialState(totalAmount, depositAmount = 0) {
  const total = Math.max(0, Number(totalAmount || 0));
  const paid = Math.max(0, Number(depositAmount || 0));
  const amountPaid = Math.min(paid, total);
  return {
    _estimated_total_amount: total,
    _estimated_amount_paid: amountPaid,
    _estimated_payment_status: amountPaid >= total && total > 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid'
  };
}

const VALID_STATUS_TRANSITIONS = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['checked_in', 'cancelled'],
  checked_in: ['checked_out']
};

/** @param {string} bookingId */
export function createBookingIdempotencyKey(bookingId) {
  return `create-booking:${bookingId}`;
}

/** @param {string} prefix @param {Record<string, unknown>} [payload] */
function createOperationIdempotencyKey(prefix, payload = {}) {
  const digest = crypto.
  createHash('sha256').
  update(JSON.stringify(payload)).
  digest('hex').
  slice(0, 32);
  return `${prefix}:${digest}`.slice(0, 128);
}

/** @param {unknown} totalOwed @param {unknown} amountPaid */
function calculateBookingPaymentStatus(totalOwed, amountPaid) {
  const total = Math.max(0, Number(totalOwed || 0));
  const paid = Math.max(0, Number(amountPaid || 0));
  if (total > 0 && paid >= total) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
}

/**
 * These views describe only fields already read or written in the booking,
 * charge and rate-override caches. Cache JSON remains unvalidated.
 * @typedef {{id?: unknown, _estimated_total_amount?: unknown, total_amount?: unknown, charges_total?: unknown, _estimated_amount_paid?: unknown, amount_paid?: unknown, _estimated_payment_status?: unknown}} BookingFinancialEstimateCacheReadView
 * @typedef {{id?: unknown, booking_id?: unknown, created_at?: unknown, voided_at?: unknown, source_reference?: unknown}} BookingChargeExpectedDataReadView
 * @typedef {{id?: unknown, lodge_id?: unknown, room_id?: unknown, name?: unknown, start_date?: unknown, end_date?: unknown, rate_per_night?: unknown, _pending_sync?: unknown, _deleted_offline?: unknown, _sync_state?: unknown}} RateOverrideExpectedDataReadView
 * @typedef {{is_exclusive_event?: unknown, status?: unknown, check_in: string, check_out: string, notes?: string|null}} ExclusiveEventBookingExpectedDataReadView
  * The Rooms rate form and booking-charge form supply these IPC payload fields; IPC values are still unvalidated expected data.
  * @typedef {{id?: unknown, room_id: unknown, name: unknown, start_date: unknown, end_date: unknown, rate_per_night: unknown}} RateOverrideMutationExpectedData
  * @typedef {{description: unknown, quantity: unknown, unit_price: unknown, category?: unknown, amount?: unknown, outlet_id?: unknown, id?: unknown, idempotency_key?: unknown, expected_updated_at?: unknown, depends_on?: unknown}} BookingChargeMutationExpectedData
 * @typedef {{id?: string, lodge_id?: string|null, room_id?: string|null, status?: string|null, check_in: string, check_out: string, customer_name?: unknown, customers?: {name?: unknown}|Array<{name?: unknown}>|null}} CachedActiveBookingReadExpectedData
 * @typedef {{id?: unknown, customer_id?: unknown, customer_name?: unknown, customers?: {name?: unknown}|Array<{name?: unknown}>|null}} ActiveBookingServerReadExpectedData
  * @typedef {{id?: unknown, name?: unknown}} BookingOutletCacheExpectedData
 * Date columns are text in SQL and UI form values are date strings; this view is only used at the existing comparisons.
  * @typedef {{start_date: string, end_date: string}} RateOverrideDateExpectedDataReadView
 */

/** @param {unknown} bookingId @param {object} [patch] */
function patchCachedBookingFinancialEstimate(bookingId, patch = {}) {
  if (!bookingId) return null;
  // Expected cache shape at existing array operations; no cache validation is added.
  const cachedBookings = /** @type {BookingFinancialEstimateCacheReadView[]} */ (readCache('bookings'));
  const idx = cachedBookings.findIndex((booking) => booking?.id === bookingId);
  if (idx < 0) return null;
  const current = cachedBookings[idx];
  const next = {
    ...current,
    ...patch,
    _pending_sync: true,
    _financial_estimate: true,
    _sync_state: 'pending',
    _sync_error: null,
    updated_at: new Date().toISOString()
  };
  const totalOwed = Number(next._estimated_total_amount ?? next.total_amount ?? 0) + Number(next.charges_total || 0);
  const estimatedPaid = Number(next._estimated_amount_paid ?? next.amount_paid ?? 0);
  next._estimated_total_amount = Math.max(0, Number(next._estimated_total_amount ?? next.total_amount ?? 0));
  next._estimated_amount_paid = Math.max(0, estimatedPaid);
  next._estimated_payment_status = calculateBookingPaymentStatus(totalOwed, estimatedPaid);
  cachedBookings[idx] = next;
  writeCache('bookings', cachedBookings);
  return next;
}

/** @param {unknown} bookingId @param {BookingChargeExpectedDataReadView[]} [rows] */
function mergeCachedBookingChargesForBooking(bookingId, rows = []) {
  // SQL rows and persisted cache rows remain expected-data views, not validated records.
  const existing = /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges'));
  const next = [
  ...existing.filter((row) => row?.booking_id !== bookingId),
  ...(rows || [])].
  sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  writeCache('booking-charges', next);
  return next.filter((row) => row?.booking_id === bookingId && !row?.voided_at);
}

/** @param {BookingChargeExpectedDataReadView} [row] */
function upsertCachedBookingCharge(row = {}) {
  if (!row?.id) return;
  const cached = /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges'));
  const next = [row, ...cached.filter((charge) => charge?.id !== row.id)].
  sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  writeCache('booking-charges', next);
}

/** @param {unknown} chargeId @param {object} [patch] */
function patchCachedBookingCharge(chargeId, patch = {}) {
  if (!chargeId) return null;
  const cached = /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges'));
  const idx = cached.findIndex((charge) => charge?.id === chargeId);
  if (idx < 0) return null;
  const next = [...cached];
  next[idx] = { ...next[idx], ...patch };
  writeCache('booking-charges', next);
  return next[idx];
}

/** @param {unknown} chargeId */
function getCachedBookingChargeById(chargeId) {
  return /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges')).find((charge) => charge?.id === chargeId) || null;
}

function readActiveRateOverrideCache() {
  return /** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides')).
  filter((override) => override?._deleted_offline !== true).
  sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
}

/** @param {RateOverrideExpectedDataReadView[]} [rows] */
function mergeRemoteRateOverridesWithLocal(rows = []) {
  const local = /** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides'));
  const localPending = local.filter((override) =>
  override?._pending_sync === true ||
  override?._deleted_offline === true ||
  override?._sync_state === 'pending');
  const pendingIds = new Set(localPending.map((override) => override?.id).filter(Boolean));
  const merged = [
  ...localPending,
  ...(rows || []).filter((override) => !pendingIds.has(override?.id))].
  sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
  writeCache('room-rate-overrides', merged);
  return merged.filter((override) => override?._deleted_offline !== true);
}

/** @param {unknown} id */
function getCachedRateOverrideById(id) {
  return /** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides')).find((override) => override?.id === id) || null;
}

/** @param {string | null | undefined} roomId @param {string} checkIn @param {string} checkOut */
function findApplicableRateOverrideFromCache(roomId, checkIn, checkOut) {
  if (!checkIn || !checkOut) return null;
  const overrides = readActiveRateOverrideCache().filter((override) =>
  override?.lodge_id === state.lodgeId &&
  (/** @type {RateOverrideDateExpectedDataReadView} */ (override))?.start_date <= checkOut &&
  (/** @type {RateOverrideDateExpectedDataReadView} */ (override))?.end_date >= checkIn);
  if (overrides.length === 0) return null;
  const specific = overrides.find((override) => override.room_id === roomId);
  const global = overrides.find((override) => !override.room_id);
  const applicable = specific || global;
  return applicable ? { rate: applicable.rate_per_night, name: applicable.name, offline: !state.isOnline } : null;
}

/** @param {string} bookingId @param {string} [type] @param {string|null} [intentId] @param {string|null} [fallbackSignature] */
function createPaymentIdempotencyKey(bookingId, type = 'payment', intentId = null, fallbackSignature = null) {
  if (type === 'deposit') {
    // Deterministic — bound to the booking, safe to replay without generating a duplicate
    return `payment:deposit:${bookingId}`;
  }
  // If intentId is provided, use it for deterministic idempotency across sessions
  if (intentId) {
    return `payment:${type}:${bookingId}:${intentId}`;
  }
  // Fallback: if signature is provided (booking+status+amount), use it for deterministic key
  // This prevents double-payments even if intentKey is lost after app restart
  if (fallbackSignature) {
    return `payment:${type}:${fallbackSignature}`;
  }
  // Last resort: generate random key (logs warning in caller)
  return `payment:${type}:${bookingId}:${randomUUID()}`;
}

/** @param {string} bookingId @param {string} type @param {number} amount @param {unknown} [bookingVersion] */
function buildPaymentFallbackSignature(bookingId, type, amount, bookingVersion = null) {
  const normalizedAmount = roundMoneyValue(Math.abs(amount)).toFixed(2);
  const normalizedVersion = bookingVersion || 'no-version';
  // Booking timestamps are expected as strings here; the cache value itself remains unvalidated.
  return `${bookingId}:${type}:${normalizedAmount}:${/** @type {string} */ (normalizedVersion)}`;
}

/** @param {string} checkIn @param {string} checkOut @param {string|null} [excludeGroupId] */
export async function checkExclusiveEventConflict(checkIn, checkOut, excludeGroupId = null) {
  if (state.isOnline) {
    const { data } = /** @type {{data: Array<{notes?: string|null}>|null}} */ (await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('bookings').select('id, notes').
    eq('lodge_id', state.lodgeId).
    eq('is_exclusive_event', true).
    neq('status', 'cancelled').
    lt('check_in', checkOut).
    gt('check_out', checkIn));
    if ((/** @type {number} */ (data?.length)) > 0) {
      if (excludeGroupId && /** @type {Array<{notes?: string|null}>} */ (data).every((b) => b.notes?.includes(`[GROUP:${excludeGroupId}]`))) return;
      throw new Error('The lodge is fully reserved for an exclusive event on these dates. No other bookings can be made.');
    }
  } else {
    const events = /** @type {ExclusiveEventBookingExpectedDataReadView[]} */ (readCache('bookings')).filter((b) =>
    b.is_exclusive_event && b.status !== 'cancelled' &&
    b.check_in < checkOut && b.check_out > checkIn &&
    !(excludeGroupId && b.notes?.includes(`[GROUP:${excludeGroupId}]`))
    );
    if (events.length > 0)
    throw new Error('The lodge is fully reserved for an exclusive event on these dates. No other bookings can be made.');
  }
}

const BOOKING_LIST_SELECT = 'id, customer_id, customer_name, room_id, check_in, check_out, adults, children, total_amount, status, payment_status, amount_paid, charges_total, deposit_amount, notes, is_exclusive_event, invoice_number, created_at, updated_at, created_by, payment_method, source, quotation_id, event_daily_rate';
const BOOKING_PAGE_SIZE = 1000;
const BOOKING_MAX_ROWS = 10000;

/**
 * @template T
 * @param {() => {range: (from: number, to: number) => PromiseLike<{data: T[] | null, error: {message: string} | null}>}} buildQuery
 * @param {number} [maxRows]
 * @returns {Promise<T[]>}
 */
async function fetchPagedBookingRows(buildQuery, maxRows = BOOKING_MAX_ROWS) {
  /** @type {T[]} */
  const rows = [];
  for (let from = 0; from < maxRows; from += BOOKING_PAGE_SIZE) {
    const to = Math.min(from + BOOKING_PAGE_SIZE - 1, maxRows - 1);
    const { data, error } = await buildQuery().range(from, to);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < to - from + 1) break;
  }
  if (rows.length >= maxRows) {
    console.warn(`[Bookings] Reached ${maxRows} row read cap; narrow the date range to load older bookings.`);
  }
  return rows;
}

/** @param {string[]} [bookingIds] @returns {Promise<Map<string | undefined, RefundSettlementExpectedData>>} */
async function fetchRefundSettlementMap(bookingIds = []) {
  if (!state.isOnline || !state.lodgeId) return new Map();
  // This query is reachable only after the online guard; initialization creates
  // the client before connectivity can mark the app online.
  let query = /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('refund_approval_log').
    select('booking_id, refund_amount, retained_amount, retained_percent, method, created_at').
    eq('lodge_id', state.lodgeId).
    order('created_at', { ascending: false });

  if (bookingIds.length > 0) {
    query = query.in('booking_id', bookingIds);
  }

  const { data, error } = await query;
  if (error) {
    console.warn('Could not load refund settlement state:', error.message);
    return new Map();
  }

  /** @type {Map<string | undefined, RefundSettlementExpectedData>} */
  const byBooking = new Map();
  for (const row of /** @type {RefundSettlementExpectedData[]} */ (data || [])) {
    if (row?.booking_id && !byBooking.has(row.booking_id)) {
      byBooking.set(row.booking_id, row);
    }
  }
  return byBooking;
}

/** @param {BookingListExpectedData[]} rows @param {Map<string | undefined, RefundSettlementExpectedData>} settlementMap */
function applyRefundSettlementState(rows, settlementMap) {
  return rows.map((row) => {
    const settlement = settlementMap.get(row.id || row.booking_id);
    return {
      ...row,
      refund_settled: Boolean(settlement),
      refund_amount: settlement ? Number(settlement.refund_amount || 0) : null,
      retained_amount: settlement ? Number(settlement.retained_amount || 0) : null,
      retained_percent: settlement ? Number(settlement.retained_percent || 0) : null,
      refund_method: settlement?.method || null,
      refund_approved_at: settlement?.created_at || null
    };
  });
}

function readPendingRefundRequests() {
  // Persisted JSON is not validated; retain the original .filter receiver and its malformed-input behavior.
  return (/** @type {BookingRefundRequestExpectedData[]} */ (readCache('booking-refund-requests') || [])).
  filter((request) => request?.status === 'pending_approval' && request?.booking_id);
}

/** @param {string} bookingId */
function getPendingRefundRequestForBooking(bookingId) {
  return readPendingRefundRequests().
  find((request) => request.booking_id === bookingId) || null;
}

/** @overload @param {BookingListExpectedData} row @returns {BookingListExpectedData} */
/** @overload @param {Record<string, undefined>} [row] @returns {Record<string, undefined>} */
/** @overload @param {BookingListExpectedData | Record<string, undefined>} [row] @returns {BookingListExpectedData | Record<string, undefined>} */
/** @param {BookingListExpectedData | Record<string, undefined>} [row] */
function clearRefundRequestFields(row = {}) {
  const next = { ...(row || {}) };
  delete next._pending_refund_request;
  delete next.refund_request_pending;
  delete next.refund_request_saved_at;
  return next;
}

/** @typedef {{_pending_refund_request: BookingRefundRequestExpectedData, refund_request_pending: true, refund_request_saved_at: string | null}} PendingRefundRequestOverlayExpectedData */
/** @overload @param {BookingListExpectedData} row @param {BookingRefundRequestExpectedData | null | undefined} [request] @returns {BookingListExpectedData} */
/** @overload @param {Record<string, undefined>} [row] @param {BookingRefundRequestExpectedData | null | undefined} [request] @returns {Record<string, undefined> | PendingRefundRequestOverlayExpectedData} */
/** @overload @param {BookingListExpectedData | Record<string, undefined>} [row] @param {BookingRefundRequestExpectedData | null | undefined} [request] @returns {BookingListExpectedData | Record<string, undefined> | PendingRefundRequestOverlayExpectedData} */
/** @param {BookingListExpectedData | Record<string, undefined>} [row] @param {BookingRefundRequestExpectedData | null | undefined} [request] @returns {BookingListExpectedData | Record<string, undefined> | PendingRefundRequestOverlayExpectedData} */
function applyRefundRequestState(row = {}, request = null) {
  if (!request || request.status !== 'pending_approval' || row?.refund_settled === true) {
    return clearRefundRequestFields(row);
  }
  return {
    ...row,
    _pending_refund_request: request,
    refund_request_pending: true,
    refund_request_saved_at: request.updated_at || request.created_at || null
  };
}

/** @param {BookingListExpectedData[]} [rows] @returns {BookingListExpectedData[]} */
function annotateRowsWithLocalRefundRequests(rows = []) {
  const requests = readPendingRefundRequests();
  if (!requests.length) {
    return rows.map((row) => clearRefundRequestFields(row));
  }
  const byBooking = new Map();
  for (const request of requests) {
    if (!byBooking.has(request.booking_id)) {
      byBooking.set(request.booking_id, request);
    }
  }
  return rows.map((row) => applyRefundRequestState(row, byBooking.get(row?.booking_id || row?.id)));
}

/** @overload @param {BookingRefundRequestExpectedData} request @returns {BookingRefundRequestExpectedData} */
/** @overload @param {Record<string, undefined>} [request] @returns {BookingRefundRequestExpectedData | null} */
/** @param {BookingRefundRequestExpectedData | Record<string, undefined>} [request] @returns {BookingRefundRequestExpectedData | Record<string, undefined> | null} */
function writeRefundRequest(request = {}) {
  if (!request?.id || !request?.booking_id) return null;
  // The persisted cache is unvalidated; this view preserves the existing .filter call/error behavior.
  const existingRows = /** @type {BookingRefundRequestExpectedData[]} */ (readCache('booking-refund-requests') || []);
  const nextRows = [
  request,
  ...existingRows.filter((row) =>
  row?.id !== request.id &&
  !(row?.booking_id === request.booking_id && row?.status === 'pending_approval'))].
  sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  writeCache('booking-refund-requests', nextRows);
  return request;
}

/** @param {string} bookingId @param {{approved_by?: string | null, approved_by_name?: string | null, proof_reference?: string, approval_note?: string, approval_result?: unknown, approved_at?: string}} [approvalPatch] */
function markRefundRequestApproved(bookingId, approvalPatch = {}) {
  // The persisted cache is unvalidated; the expected array view does not add a runtime check.
  const rows = /** @type {BookingRefundRequestExpectedData[]} */ (readCache('booking-refund-requests') || []);
  let changed = false;
  const now = new Date().toISOString();
  const nextRows = rows.map((row) => {
    if (row?.booking_id !== bookingId || row?.status !== 'pending_approval') return row;
    changed = true;
    return {
      ...row,
      ...approvalPatch,
      status: 'approved',
      approved_at: approvalPatch.approved_at || now,
      updated_at: now
    };
  });
  if (changed) writeCache('booking-refund-requests', nextRows);
  patchCachedBookingRefundRequest(bookingId, null);
}

/** @param {string} bookingId @param {BookingRefundRequestExpectedData | null} [request] */
function patchCachedBookingRefundRequest(bookingId, request = null) {
  if (!bookingId) return null;
  // Cache contents remain unvalidated; preserve the existing .map receiver.
  const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings') || []);
  let patched = null;
  const next = cached.map((booking) => {
    if (booking?.id !== bookingId) return booking;
    patched = applyRefundRequestState(booking, request);
    return patched;
  });
  if (patched) writeCache('bookings', next);
  return patched;
}

async function _getAllBookings() {
  try {
    const data = await fetchPagedBookingRows(() => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
      from('bookings').
      select(`${BOOKING_LIST_SELECT}, customers(name, phone, email), rooms(room_number, room_type, rate_per_night)`).
      eq('lodge_id', state.lodgeId).
      order('check_in', { ascending: false }));

    const eventResult = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
      from('conference_bookings').
      select('id, lodge_id, customer_id, client_name, event_name').
      eq('lodge_id', state.lodgeId);
    const eventReadComplete = !eventResult.error;
    const eventParents = Array.isArray(eventResult.data)
      ? eventResult.data
      : /** @type {{id?: unknown, lodge_id?: unknown, client_name?: unknown, event_name?: unknown}[]} */ (readCache('conference-bookings'))
        .filter((event) => String(event?.lodge_id || '') === String(state.lodgeId || ''));
    const eventParentById = new Map(eventParents.map((event) => [String(event.id), event]));

    // The cache is persisted JSON; this is an expected-data view, not validation.
    const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
    if ((data || []).length === 0 && cached.length > 0) {
      if (DEBUG_CACHE_FALLBACKS) {
        console.warn('getAllBookings received empty live result; using cached bookings instead');
      }
      return withReadMetadata(cached, 'cache', false);
    }

    const localRowsForMerge = cached;
    // This projection follows BOOKING_LIST_SELECT and its two joined selects; Supabase data is not runtime-validated here.
    const mapped = /** @type {BookingListExpectedData[]} */ (data || []).map((b) => {
      // The note marker is only an event-ID pointer. Resolve it against the
      // same-lodge event table/cache before using the parent's contact name.
      return {
      ...b,
      customer_name: resolveBookingDisplayName({ customerName: b.customers?.name, snapshotName: b.customer_name, notes: b.notes, eventParentById }) || undefined,
      customer_phone: b.customers?.phone ?? b.customer_phone,
      customer_email: b.customers?.email ?? b.customer_email,
      room_number: b.rooms?.room_number,
      room_type: b.rooms?.room_type,
      rate_per_night: b.rooms?.rate_per_night
    }});
    const refundSettlements = await fetchRefundSettlementMap(mapped.map((row) => row.id).filter(Boolean));
    const mappedWithRefundState = applyRefundSettlementState(mapped, refundSettlements);
    // The merge preserves local cache entries as supplied; use the expected
    // booking view only at the existing annotation consumer, without validation.
    const mergedLiveRows = mergeRemoteBookingsWithLocalState(mappedWithRefundState, localRowsForMerge);
    const annotatedRows = annotateRowsWithLocalRefundRequests(/** @type {BookingListExpectedData[]} */ (mergedLiveRows));
    writeCache('bookings', annotatedRows);
    return withReadMetadata(
      annotatedRows,
      'server',
      eventReadComplete && annotatedRows.every((row) => row?._pending_sync !== true && row?._sync_state !== 'pending')
    );
  } catch (error) {
    if (state.isOnline) {
      const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
      if (cached.length > 0) {
        console.warn('getAllBookings falling back to cache:', (/** @type {BookingThrownMessageReadView} */ (error))?.message || error);
      } else if (error) {
        console.error('getAllBookings failed:', error);
      }
    }
  }

  // These persisted JSON values are not validated. Keep the same direct array operations and fallback behavior.
  const bookings = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
  const customers = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers'));
  const rooms = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms'));
  const eventParents = /** @type {{id?: unknown, lodge_id?: unknown, customer_id?: unknown, client_name?: unknown, event_name?: unknown}[]} */ (readCache('conference-bookings'));
  const eventParentById = new Map(eventParents.filter((event) => event?.id && String(event?.lodge_id || '') === String(state.lodgeId || '')).map((event) => [String(event.id), event]));

  const mappedBookings = bookings.map((b) => {
    const customer = customers.find((c) => c.id === b.customer_id);
    const room = rooms.find((r) => r.id === b.room_id);
    return {
      ...b,
      customer_name: resolveBookingDisplayName({ customerName: customer?.name, snapshotName: b.customer_name, notes: b.notes, eventParentById }) || undefined,
      customer_phone: customer?.phone ?? b.customer_phone,
      customer_email: customer?.email ?? b.customer_email,
      room_number: room?.room_number,
      room_type: room?.room_type,
      rate_per_night: room?.rate_per_night
    };
  });

  return withReadMetadata(
    annotateRowsWithLocalRefundRequests(mappedBookings).
    sort((a, b) => new Date(b.check_in).getTime() - new Date(a.check_in).getTime()),
    state.isOnline ? 'cache' : 'offline-cache',
    false
  );
}

export function getAllBookings() {
  return dedupePromise('getAllBookings', _getAllBookings);
}

/**
 * These views describe the rows and accumulators already consumed by the
 * collections summary. Cache JSON and query results are not runtime-validated;
 * amount coercion stays at the existing Number(...) expressions below.
 * @typedef {{is_exclusive_event?: unknown, notes?: unknown, check_in: string, total_amount?: unknown, charges_total?: unknown, amount_paid?: unknown, status?: unknown}} CollectionsBookingExpectedData
 * @typedef {{payment_status?: unknown, total_amount?: unknown, deposit_paid?: unknown}} CollectionsConferenceBookingExpectedData
 * @typedef {{total_amount: number, charges_total: number, amount_paid: number}} CollectionsEventAccumulator
 * @typedef {{total_amount: number, charges_total: number, amount_paid: number, status?: unknown}} CollectionsOpenBalanceCandidate
 */
export async function getCollectionsSummary() {
  if (!state.lodgeId) return { count: 0, amount: 0 };
  const invoices = /** @type {(Record<string, unknown> & {balance_due?: number|null, status?: string, reconciliation_required?: boolean, total_is_estimate?: boolean})[] & ReadMetadataRows} */ (await getBookingInvoices());
  if (state.isOnline && invoices._complete !== true) throw new Error('The consolidated invoice list is incomplete. Refresh invoices before relying on collection totals.');
  const activeInvoices = invoices.filter((invoice) => String(invoice.status || '').toLowerCase() !== 'cancelled');
  const unresolved = activeInvoices.filter((invoice) => invoice.reconciliation_required || invoice.balance_due == null);
  if (unresolved.length > 0) {
    return { count: null, amount: null, unavailable: true, reason: 'reconciliation_required', needs_attention_count: unresolved.length };
  }
  const open = activeInvoices.filter((invoice) => Number(invoice.balance_due || 0) > 0);
  return {
    count: open.length,
    amount: open.reduce((sum, invoice) => sum + Number(invoice.balance_due || 0), 0),
    financial_estimate: !state.isOnline || invoices._complete !== true
  };
}

/** @param {string} id */
export async function getBookingById(id) {
  if (!id) return null;
  try {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('bookings').
    select('*').
    eq('id', id).
    eq('lodge_id', state.lodgeId).
    single();
    if (error) throw error;
    return data || null;
  } catch {
    return /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((booking) => booking.id === id) || null;
  }
}

/** @returns {Promise<import('../../shared/desktopIpcContracts.js').PendingOnlineBookingReadView[]>} */
export async function getPendingOnlineBookings() {
  try {
    if (state.isOnline) {
      const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
      from('bookings').
      select(`id, lodge_id, customer_id, customer_name, room_id, check_in, check_out, adults, children, total_amount, amount_paid, payment_status, status, source, created_at, notes, customers(name, phone, email), rooms(room_number, room_type)`).
      eq('lodge_id', state.lodgeId).
      eq('source', 'online').
      eq('status', 'pending').
      order('created_at', { ascending: false }).
      limit(100);
      if (error) throw error;
      // This consumer expects the same object-shaped booking/customer/room view
      // as getAllBookings; the Supabase response is not runtime-validated here.
      return (/** @type {PendingOnlineBookingExpectedData[]} */ (data || [])).map((b) => ({
        ...b,
        customer_name: resolveCustomerDisplayName({ customerName: b.customers?.name, snapshotName: b.customer_name }) || undefined,
        customer_phone: b.customers?.phone ?? b.customer_phone,
        customer_email: b.customers?.email ?? b.customer_email,
        room_number: b.rooms?.room_number,
        room_type: b.rooms?.room_type
      }));
    }
    // Offline fallback — filter from cache
    const cached = /** @type {PendingOnlineBookingExpectedData[]} */ (readCache('bookings'));
    return cached.filter((b) => b.source === 'online' && b.status === 'pending');
  } catch {
    const cached = /** @type {PendingOnlineBookingExpectedData[]} */ (readCache('bookings'));
    return cached.filter((b) => b.source === 'online' && b.status === 'pending');
  }
}

/** @param {string} startDate @param {string} endDate */
export async function getBookingsByDateRange(startDate, endDate) {
  if (state.isOnline) {
    const data = await fetchPagedBookingRows(() => /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
      from('bookings').
      select(`*, customers(name), rooms(room_number, room_type, rate_per_night)`).
      eq('lodge_id', state.lodgeId).
      neq('status', 'cancelled').
      lte('check_in', endDate).
      gt('check_out', startDate), 5000);

    if (data) {
      return data.map((b) => ({
        ...b,
        customer_name: resolveCustomerDisplayName({ customerName: b.customers?.name, snapshotName: b.customer_name }) || undefined,
        room_number: b.rooms?.room_number,
        room_type: b.rooms?.room_type,
        rate_per_night: b.rooms?.rate_per_night
      }));
    }
    return [];
  }

  const bookings = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
  const customers = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers'));
  const rooms = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms'));

  // public.bookings.check_out is NOT NULL; this expected-data view does not validate persisted cache JSON.
  return bookings.
  filter(
    (b) => b.status !== 'cancelled' && b.check_in <= endDate && /** @type {string} */ (b.check_out) > startDate
  ).
  map((b) => {
    const customer = customers.find((c) => c.id === b.customer_id);
    const room = rooms.find((r) => r.id === b.room_id);
    return {
      ...b,
      customer_name: resolveCustomerDisplayName({ customerName: customer?.name, snapshotName: b.customer_name }) || undefined,
      room_number: room?.room_number,
      room_type: room?.room_type,
      rate_per_night: room?.rate_per_night
    };
  }).
  sort((a, b) => (a.room_number || '').localeCompare(b.room_number || ''));
}

/** @param {unknown} [value] */
function normalizeEventBookingName(value = '') {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** @param {{eventName: unknown, checkIn: unknown, checkOut: unknown}} input */
function buildEventGroupId({ eventName, checkIn, checkOut }) {
  const signature = [
  normalizeLodgeId(state.lodgeId) || 'no-lodge',
  normalizeEventBookingName(eventName),
  String(checkIn || '').trim(),
  String(checkOut || '').trim()].
  join('|');
  return `evt-${crypto.createHash('sha256').update(signature).digest('hex').slice(0, 24)}`;
}

/** @param {string} groupId */
function buildEventBookingId(groupId) {
  const bytes = crypto.createHash('sha256').update('tsa-bonno-event-booking:' + String(groupId)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}
/** @param {string | null} [notes] */
function parseEventRoomCount(notes = '') {
  const match = String(notes || '').match(/\[ROOMS:(\d+)\]/);
  const count = Number(match?.[1] || 0);
  return Number.isFinite(count) && count > 0 ? count : null;
}

/** @param {string | null} [notes] */
function stripEventMetadata(notes = '') {
  return String(notes || '').replace(/\[GROUP:[^\]]+\]/g, '').replace(/\[ROOMS:\d+\]/g, '').trim();
}

/** Cache lookup view only; this does not validate persisted booking JSON. */
/** @typedef {{is_exclusive_event?: unknown, notes?: unknown, status?: unknown}} CachedEventBookingLookupExpectedData */
/** @param {string} groupId */
function findCachedEventBookingByGroup(groupId) {
  return /** @type {CachedEventBookingLookupExpectedData[]} */ (readCache('bookings')).find((booking) =>
  booking?.is_exclusive_event &&
  String(booking?.notes || '').includes(`[GROUP:${groupId}]`) &&
  String(booking?.status || '').toLowerCase() !== 'cancelled'
  );
}

/** @param {string} groupId */
async function findRemoteEventBookingByGroup(groupId) {
  if (!state.isOnline) return null;
  const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
  from('bookings').
  select('id, notes, total_amount, check_in, check_out').
  eq('lodge_id', state.lodgeId).
  eq('is_exclusive_event', true).
  neq('status', 'cancelled').
  ilike('notes', `%[GROUP:${groupId}]%`).
  limit(1);
  if (error) throw new Error(error.message);
  return data?.[0] || null;
}

/** @param {string | null | undefined} checkIn @param {string | null | undefined} checkOut */
function validateBookingDates(checkIn, checkOut) {
  if (!checkIn || !checkOut) throw new Error('Check-in and check-out dates are required');
  const inMs = new Date(checkIn).getTime();
  const outMs = new Date(checkOut).getTime();
  if (isNaN(inMs) || isNaN(outMs)) throw new Error('Invalid date format');
  if (outMs <= inMs) throw new Error('Check-out must be after check-in');
  const nights = Math.ceil((outMs - inMs) / (1000 * 60 * 60 * 24));
  if (nights < 1) throw new Error('Booking must be at least one night');
  return { nights };
}

/** @param {string | null | undefined} roomId @param {string} checkIn @param {string} checkOut @param {string|null} [excludeId] */
async function checkRoomConflict(roomId, checkIn, checkOut, excludeId = null) {
  await checkExclusiveEventConflict(checkIn, checkOut);
  const existingBookings = state.isOnline ?
  (() => {
    let q = /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('bookings').
    select('id, check_in, check_out').
    eq('lodge_id', state.lodgeId).
    eq('room_id', roomId).
    neq('status', 'cancelled');
    if (excludeId) q = q.neq('id', excludeId);
    return q;
  })().then((r) => r.data || []) :
  Promise.resolve(
    (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).filter(
      (b) => b.room_id === roomId && b.status !== 'cancelled' && b.id !== excludeId
    )
  );

  const bookings = await existingBookings;
  const conflict = bookings.find((b) => b.check_in < checkOut && b.check_out > checkIn);
  if (conflict) throw new Error('Room is already booked for these dates');
}

/** @param {BookingCreateExpectedData} data */
export async function createBooking(data) {
  try {
    await assertCreationWithinUsageLimit('booking', {
      forceRemoteRefresh: state.isOnline,
      monthDate: data?.check_in ? new Date(data.check_in) : new Date()
    });
    const { nights } = validateBookingDates(data.check_in, data.check_out);
    await checkRoomConflict(data.room_id, data.check_in, data.check_out);

    const room = /** @type {BookingPricingRoomExpectedData|null} */ (await getRoomById(data.room_id));
    if (!room) throw new Error('Room not found');
    // Priced family (campsite + tent kinds) takes the campsite RPC/pricing
    // path and the independent server-mirrored caps with NO earlier generic
    // max_occupancy gate — a valid 2-adult + 1-child stay must pass when the
    // adult/child caps allow it even if max_occupancy is 2. Room/unit kinds
    // keep the existing generic gate. The server RPC stays authoritative;
    // this pre-check is fail-fast input validation only.
    const campsite = isCampsitePriced(room);
    const adults = Math.max(0, Number(data.adults ?? 1));
    const children = Math.max(0, Number(data.children ?? 0));
    const tents = campsite ? Math.max(0, Number(data.tents ?? 0)) : 0;
    const vehicles = campsite ? Math.max(0, Number(data.vehicles ?? 0)) : 0;
    if (campsite) {
      const occupancyCheck = validateAccommodationOccupancy(room, { adults, children, tents, vehicles });
      if (!occupancyCheck.ok) {
        throw new Error(occupancyCheck.errors[0] || 'Check campsite occupancy before saving.');
      }
    } else {
      const totalGuests = (/** @type {number} */ (data.adults || 1)) + (/** @type {number} */ (data.children || 0));
      // rooms.max_occupancy is an integer column; this erased view preserves
      // the existing relational operator and does not validate or coerce cache data.
      if (totalGuests > /** @type {number} */ (room.max_occupancy || 2)) {
        throw new Error(`Number of guests (${totalGuests}) exceeds room maximum occupancy (${room.max_occupancy || 2})`);
      }
    }
    let baseTotal = campsite
      ? computeStayTotal(room, { nights, adults, children, tents, vehicles })
      : Number(room.rate_per_night || 0) * nights;
    // Prefer server quote (rate plans + night overrides). Fall back to local override/base.
    try {
      if (state.isOnline && typeof state.supabase?.rpc === 'function') {
        const { data: quote, error: quoteError } = await state.supabase.rpc(campsite ? 'accommodation_booking_expected_total' : 'quote_room_stay', campsite ? {
          p_lodge_id: state.lodgeId,
          p_room_id: data.room_id,
          p_check_in: data.check_in,
          p_check_out: data.check_out,
          p_adults: adults,
          p_children: children,
          p_tents: tents,
          p_vehicles: vehicles,
          p_corporate_account_id: data.corporate_account_id || null
        } : {
          p_lodge_id: state.lodgeId,
          p_room_id: data.room_id,
          p_check_in: data.check_in,
          p_check_out: data.check_out,
          p_corporate_account_id: data.corporate_account_id || null
        });
        if (!quoteError && (campsite ? Number.isFinite(Number(quote)) : quote?.success && Number.isFinite(Number(quote.total))) && Number(campsite ? quote : quote.total) >= 0) {
          baseTotal = Number(campsite ? quote : quote.total);
        } else {
          const override = await getApplicableRate(data.room_id, data.check_in, data.check_out);
          if (override && Number.isFinite(Number(override.rate)) && Number(override.rate) > 0) {
            baseTotal = Number(override.rate) * nights;
          }
        }
      } else {
        const override = await getApplicableRate(data.room_id, data.check_in, data.check_out);
        if (override && Number.isFinite(Number(override.rate)) && Number(override.rate) > 0) {
          baseTotal = Number(override.rate) * nights;
        }
      }
    } catch { /* fall back to base rate */ }
    const requestedTotal = Number(data.total_amount);
    const allowTotalOverride = data.allow_total_override === true &&
    Number.isFinite(requestedTotal) &&
    requestedTotal > 0 &&
    Math.abs(requestedTotal - baseTotal) > 0.01;
    const total = allowTotalOverride ? requestedTotal : baseTotal;
    if (isNaN(total) || total <= 0) throw new Error('Invalid total — check room rate and dates');

    const deposit = Number(data.deposit_amount) || 0;
    const paymentMethod = data.payment_method || 'cash';
    const invoice_number = await getNextBookingInvoiceNumber();
    const id = randomUUID();
    const booking = {
      id,
      customer_id: data.customer_id,
      room_id: data.room_id,
      check_in: data.check_in,
      check_out: data.check_out,
      adults: data.adults || 1,
      children: data.children || 0,
      tents,
      vehicles,
      accommodation_kind: campsite ? 'campsite' : (room.accommodation_kind || 'room'),
      rate_mode: campsite ? normalizeRateMode(room.rate_mode) : null,
      total_amount: total,
      status: 'confirmed',
      deposit_amount: deposit,
      payment_method: null,
      notes: data.notes || '',
      created_by: data.created_by || null,
      invoice_number,
      lodge_id: state.lodgeId
    };
    const bookingCreateIdempotencyKey = createBookingIdempotencyKey(id);

    if (state.isOnline) {
      if (!booking.customer_id) {
        throw new Error('Customer ID is required for booking');
      }

      const rpcName = campsite ? 'create_campsite_booking' : 'create_booking';
      const rpcPayload = campsite ? {
        p_lodge_id: booking.lodge_id,
        p_customer_id: booking.customer_id,
        p_room_id: booking.room_id,
        p_check_in: booking.check_in,
        p_check_out: booking.check_out,
        p_adults: booking.adults,
        p_children: booking.children,
        p_tents: booking.tents,
        p_vehicles: booking.vehicles,
        p_total_amount: booking.total_amount,
        p_invoice_number: booking.invoice_number,
        p_notes: booking.notes,
        p_created_by: booking.created_by,
        p_deposit_amount: deposit,
        p_booking_id: booking.id,
        p_idempotency_key: bookingCreateIdempotencyKey,
        p_deposit_method: deposit > 0 ? paymentMethod : null
      } : {
        p_lodge_id: booking.lodge_id,
        p_customer_id: booking.customer_id,
        p_room_id: booking.room_id,
        p_check_in: booking.check_in,
        p_check_out: booking.check_out,
        p_adults: booking.adults,
        p_children: booking.children,
        p_total_amount: booking.total_amount,
        p_invoice_number: booking.invoice_number,
        p_notes: booking.notes,
        p_created_by: booking.created_by,
        p_deposit_amount: deposit,
        p_booking_id: booking.id,
        p_idempotency_key: bookingCreateIdempotencyKey,
        p_deposit_method: deposit > 0 ? paymentMethod : null,
        p_allow_total_override: allowTotalOverride
      };
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc(rpcName, rpcPayload);

      if (error) {
        if (/function create_booking|function create_campsite_booking|p_booking_id|p_idempotency_key|create_idempotency_key|p_allow_total_override/i.test(error.message || '')) {
          throw new Error('The Supabase booking sync contract is outdated. Run the latest checked-in booking sync migration, then try again.');
        }
        if (error.message?.includes('no_overlapping_bookings')) {
          throw new Error('This room is already booked for the selected dates.');
        }
        throw new Error('Network Error: ' + error.message);
      }
      if (!result || !result.success) {
        throw new Error(result?.error || 'Booking failed');
      }
      await refreshCache('bookings');
      const _r = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms')).find((r) => r.id === booking.room_id);
      const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === booking.customer_id);
      logActivity('booking_created', `Booking created · ${_c?.name || 'Guest'} · Room ${_r?.room_number || ''} · ${booking.check_in} → ${booking.check_out}`);
      createBackup();

      const bookingId = result.booking_id || id;
      if (result.depositWarning) {
        const err = /** @type {BookingOperationErrorExpectedView} */ (new Error(result.depositWarning));
        err.code = 'DEPOSIT_FAILED';
        err.booking_id = bookingId;
        throw err;
      }
      return bookingId;
    } else {
      const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
      const cachedCustomer = booking.customer_id ?
      (/** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers'))).find((customer) => customer.id === booking.customer_id) :
      null;
      const optimisticPayment = buildOfflineBookingFinancialState(total, deposit);
      const newBooking = {
        ...booking,
        ...optimisticPayment,
        // The local row is a display projection.  Keep canonical money
        // columns empty/zero until the authoritative RPC replays.
        total_amount: 0,
        _local_invoice_number: buildLocalPendingInvoiceNumber(id),
        _pending_sync: true,
        _pending_payment: deposit > 0,
        _financial_estimate: true,
        _sync_created_offline: true,
        _sync_state: 'pending',
        _sync_error: null,
        created_at: new Date().toISOString()
      };

      queueOperation('rpc', campsite ? 'create_campsite_booking' : 'create_booking', {
        p_lodge_id: booking.lodge_id,
        p_customer_id: booking.customer_id,
        p_room_id: booking.room_id,
        p_check_in: booking.check_in,
        p_check_out: booking.check_out,
        p_adults: booking.adults,
        p_children: booking.children || 0,
        ...(campsite ? { p_tents: booking.tents, p_vehicles: booking.vehicles } : {}),
        p_total_amount: booking.total_amount,
        p_invoice_number: booking.invoice_number,
        p_notes: booking.notes || '',
        p_created_by: booking.created_by,
        p_deposit_amount: deposit,
        p_booking_id: booking.id,
        p_idempotency_key: bookingCreateIdempotencyKey,
        p_deposit_method: deposit > 0 ? paymentMethod : null,
        p_allow_total_override: allowTotalOverride
      }, null, {
        _queue_id: `booking-${id}`,
        ...(cachedCustomer?._pending_sync ? { _depends_on: `customer-${booking.customer_id}` } : {})
      });

      cached.push(newBooking);
      writeCache('bookings', cached);

      const _r = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms')).find((r) => r.id === newBooking.room_id);
      const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === newBooking.customer_id);

      logActivity(
        'booking_created',
        `Booking created · ${_c?.name || 'Guest'} · Room ${_r?.room_number || ''} · ${newBooking.check_in} → ${newBooking.check_out}`
      );

      createBackup();

      return id;
    }
  } catch (error) {
    recordCriticalError('booking.create', error, {
      customer_id: data?.customer_id || null,
      room_id: data?.room_id || null,
      check_in: data?.check_in || null,
      check_out: data?.check_out || null,
      deposit_amount: Number(data?.deposit_amount || 0)
    });
    throw error;
  }
}

/**
 * @param {MultiRoomBookingRequest} [data]
 * @returns {Promise<CreateMultiRoomBookingSuccessResult>}
 */
export async function createMultiRoomBooking(data = {}) {
  const requestedRooms = Array.isArray(data.rooms) ? data.rooms : [];
  /** @type {MultiRoomBookingRoomLineExpectedData[]} */
  const roomLines = requestedRooms.
  map((entry) => ({
    room_id: String(entry?.room_id || '').trim(),
    adults: Math.max(1, Number(entry?.adults || 1)),
    children: Math.max(0, Number(entry?.children || 0)),
    tents: Math.max(0, Number(entry?.tents ?? data.tents ?? 0)),
    vehicles: Math.max(0, Number(entry?.vehicles ?? data.vehicles ?? 0))
  })).
  filter((entry) => entry.room_id);
  const uniqueRoomIds = [...new Set(roomLines.map((entry) => entry.room_id))];
  if (uniqueRoomIds.length < 2) {
    throw new Error('Select at least two rooms for a multi-room booking.');
  }
  if (uniqueRoomIds.length !== roomLines.length) {
    throw new Error('Each room can only be selected once.');
  }
  if (!data.customer_id) {
    throw new Error('Customer ID is required for multi-room booking.');
  }

  const { nights } = validateBookingDates(data.check_in, data.check_out);
  const requestedDeposit = Number(data.deposit_amount || 0);
  if (!Number.isFinite(requestedDeposit) || requestedDeposit < 0) {
    throw new Error('Deposit amount must be a finite non-negative amount.');
  }
  const groupId = data.group_id || buildAccommodationGroupId({ lodgeId: state.lodgeId, customerId: data.customer_id, checkIn: data.check_in, checkOut: data.check_out, rooms: roomLines });
  const groupIdempotencyKey = data.idempotency_key || ('booking-group:' + groupId);
  const groupNotes = appendAccommodationGroupMetadata(data.notes || '', groupId, roomLines.length);
  const rpcPayload = /** @type {CreateMultiRoomBookingRpcPayload} */ ({
    p_lodge_id: state.lodgeId,
    p_customer_id: data.customer_id,
    p_check_in: data.check_in,
    p_check_out: data.check_out,
    p_rooms: roomLines,
    p_total_amount: data.total_amount ?? null,
    p_deposit_amount: requestedDeposit,
    p_deposit_method: data.payment_method || null,
    p_notes: groupNotes,
    p_created_by: data.created_by || state.currentUser?.id || null,
    p_group_key: groupId,
    p_idempotency_key: groupIdempotencyKey
  });

  if (!state.isOnline) {
    const queueId = `booking-group-${groupId}`;
    const priorGroupIntent = /** @type {MultiRoomBookingQueueReadView[]} */ ([...readSyncQueue(), ...readFailedSyncQueue()]).find((item) =>
      item?._queue_id === queueId || item?.data?.p_idempotency_key === groupIdempotencyKey
    );
    if (priorGroupIntent) {
      const samePayload = JSON.stringify(priorGroupIntent.data) === JSON.stringify(rpcPayload);
      const compatibleLegacyQuotationPayload = /^quotation-[0-9a-f-]{36}$/i.test(String(rpcPayload.p_group_key || '')) &&
        priorGroupIntent.data?.p_group_key === rpcPayload.p_group_key &&
        priorGroupIntent.data?.p_total_amount === null &&
        JSON.stringify({ ...priorGroupIntent.data, p_total_amount: rpcPayload.p_total_amount }) === JSON.stringify(rpcPayload);
      if (priorGroupIntent.table !== 'create_multi_room_booking' || (!samePayload && !compatibleLegacyQuotationPayload)) {
        throw new Error('A multi-room booking already uses this operation key with different details. Retry the original request after sync or review it in System Health.');
      }
      const localIds = Array.isArray(priorGroupIntent._local_booking_ids) ? priorGroupIntent._local_booking_ids : [];
      const pendingBookings = /** @type {MultiRoomCachedBooking[]} */ (readCache('bookings')).filter((booking) => localIds.includes(booking?.id));
      if (localIds.length !== roomLines.length || pendingBookings.length !== localIds.length) {
        throw new Error('The saved multi-room operation has an incomplete local child mapping. Reconnect and review it in System Health; no replacement was created.');
      }
      const localGroup = /** @type {BookingInvoiceGroupCacheRow[]} */ (readCache('booking-invoice-groups') || []).find((group) => group?.group_key === groupId);
      return {
        success: true,
        offline: true,
        pendingSync: true,
        idempotent: true,
        group_id: groupId,
        group_invoice_number: localGroup?.invoice_number || null,
        booking_ids: pendingBookings.map((booking) => booking.id),
        bookings: pendingBookings.map((booking) => ({
          booking_id: booking.id,
          room_id: booking.room_id,
          total_amount: Number(booking._estimated_total_amount || 0),
          deposit_amount: Number(booking._estimated_amount_paid || 0),
          _pending_sync: true,
          _financial_estimate: true
        })),
        total_amount: pendingBookings.reduce((sum, booking) => sum + Number(booking._estimated_total_amount || 0), 0),
        deposit_amount: pendingBookings.reduce((sum, booking) => sum + Number(booking._estimated_amount_paid || 0), 0)
      };
    }
    if (/** @type {MultiRoomCachedBooking[]} */ (readCache('bookings')).some((booking) => parseAccommodationGroupId(booking?.notes) === groupId)) {
      throw new Error('This multi-room group exists in the local cache without a matching pending operation. Reconnect and review it before creating another group.');
    }
  }
  // The server owns current availability, quote, usage and group idempotency.
  // Replay goes straight to the intent envelope before any mutable cache reads.
  if (state.isOnline) {
    const { data: rpcData, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_multi_room_booking', rpcPayload);
    if (error) throw new Error(error.message);
    // SQL returns this JSONB envelope. The assertions below check its operation and receipt identity; this view alone is not runtime validation.
    const result = /** @type {CreateMultiRoomBookingExpectedResult | null} */ (rpcData);
    if (!result?.success) {
      const rejection = /** @type {Error & {definitiveIntent?: boolean}} */ (new Error(result?.error || 'Could not create multi-room booking'));
      rejection.definitiveIntent = result?.operation_id === groupIdempotencyKey;
      throw rejection;
    }
    const resultIds = Array.isArray(result.booking_ids) ? result.booking_ids : [];
    const receiptIds = Array.isArray(result.receipt?.booking_ids) ? result.receipt.booking_ids : [];
    const expectedActor = data.created_by || state.currentUser?.id || null;
    if (result.operation_id !== groupIdempotencyKey || result.lodge_id !== state.lodgeId || result.actor_id !== expectedActor ||
      !result.group_id || result.receipt?.group_id !== result.group_id || result.receipt?.group_key !== groupId ||
      resultIds.length !== roomLines.length || receiptIds.length !== resultIds.length ||
      resultIds.some((id, index) => id !== receiptIds[index])) {
      throw new Error('The server response did not match the saved multi-room intent receipt. Retry the same request or review System Health; do not create a replacement group.');
    }
    await refreshCache('bookings', 'booking-invoice-groups', 'booking-invoice-group-lines', 'quotations');
    logActivity('booking_group_created', `Multi-room booking created · ${result.booking_ids?.length || roomLines.length} rooms · ${data.check_in} → ${data.check_out}`);
    return { ...result, offline: false };
  }

  // validateBookingDates above has already rejected missing dates. These
  // expected-input views preserve the original values without coercing them.
  await assertCreationWithinUsageLimit('booking', {
    forceRemoteRefresh: false,
    monthDate: new Date(/** @type {string} */ (data.check_in)),
    requestedUnits: roomLines.length
  });
  await checkExclusiveEventConflict(/** @type {string} */ (data.check_in), /** @type {string} */ (data.check_out));
  /** @type {MultiRoomPlan[]} */
  const roomPlans = [];
  for (const line of roomLines) {
    await checkRoomConflict(line.room_id, /** @type {string} */ (data.check_in), /** @type {string} */ (data.check_out));
    const room = await getRoomById(line.room_id);
    if (!room) throw new Error('Room not found');
    // getRoomById reads this room from the current rooms query or the matching cache projection.
    const expectedRoom = /** @type {MultiRoomExpectedRoom} */ (room);
    // Priced-family lines (campsite + tent) validate against the independent
    // caps with no earlier generic gate; room/unit lines keep the generic
    // gate. Server RPC remains the authority on replay.
    const campsite = isCampsitePriced(expectedRoom);
    const tents = campsite ? Math.max(0, Number(line.tents || data.tents || 0)) : 0;
    const vehicles = campsite ? Math.max(0, Number(line.vehicles || data.vehicles || 0)) : 0;
    if (campsite) {
      const occupancyCheck = validateAccommodationOccupancy(expectedRoom, { adults: line.adults, children: line.children, tents, vehicles });
      if (!occupancyCheck.ok) {
        throw new Error(`Room ${expectedRoom.room_number || ''}: ${occupancyCheck.errors[0] || 'Check campsite occupancy before saving.'}`);
      }
    } else {
      const totalGuests = (/** @type {number} */ (line.adults)) + (/** @type {number} */ (line.children));
      // Preserve the existing relational comparison; the assertion is type-only.
      if (totalGuests > /** @type {number} */ (expectedRoom.max_occupancy || 2)) {
        throw new Error(`Room ${expectedRoom.room_number || ''} exceeds maximum occupancy (${expectedRoom.max_occupancy || 2}).`);
      }
    }
    let effectiveRate = campsite
      ? computeStayTotal(expectedRoom, { nights, adults: line.adults, children: line.children, tents, vehicles })
      : Number(expectedRoom.rate_per_night || 0) * nights;
    try {
      if (state.isOnline && typeof state.supabase?.rpc === 'function') {
        const { data: quote, error: quoteError } = await state.supabase.rpc(
          campsite ? 'accommodation_booking_expected_total' : 'quote_room_stay',
          campsite ? {
            p_lodge_id: state.lodgeId,
            p_room_id: line.room_id,
            p_check_in: data.check_in,
            p_check_out: data.check_out,
            p_adults: line.adults,
            p_children: line.children,
            p_tents: tents,
            p_vehicles: vehicles,
            p_corporate_account_id: data.corporate_account_id || null
          } : {
            p_lodge_id: state.lodgeId,
            p_room_id: line.room_id,
            p_check_in: data.check_in,
            p_check_out: data.check_out,
            p_corporate_account_id: data.corporate_account_id || null
          }
        );
        const quotedTotal = campsite ? Number(quote) : Number(quote?.total);
        if (!quoteError && Number.isFinite(quotedTotal) && quotedTotal > 0) effectiveRate = quotedTotal;
      } else {
        const override = await getApplicableRate(line.room_id, /** @type {string} */ (data.check_in), /** @type {string} */ (data.check_out));
        if (override && Number.isFinite(Number(override.rate)) && Number(override.rate) > 0) {
          effectiveRate = Number(override.rate) * nights;
        }
      }
    } catch { /* fall back to base rate */ }
    const total = Number(effectiveRate || 0);
    if (!Number.isFinite(total) || total <= 0) {
      throw new Error(`Invalid total for room ${expectedRoom.room_number || ''}. Check room rate and dates.`);
    }
    roomPlans.push({ ...line, room: expectedRoom, tents, vehicles, campsite, total });
  }

  const groupTotal = roomPlans.reduce((sum, plan) => sum + Number(plan.total || 0), 0);
  if (requestedDeposit > groupTotal) throw new Error('Deposit cannot exceed the current estimated group total.');

  // Offline is one group intent. Child records are display-only estimates and
  // are never emitted as independent create/payment queue operations.
  let remainingDeposit = Math.min(requestedDeposit, groupTotal);
  /** @type {MultiRoomLocalChild[]} */
  const created = roomPlans.map((plan) => {
    const lineDeposit = Math.min(remainingDeposit, plan.total);
    remainingDeposit = Math.max(0, Math.round((remainingDeposit - lineDeposit) * 100) / 100);
    const localId = randomUUID();
    return {
      booking_id: localId,
      room_id: plan.room_id,
      room_number: plan.room.room_number || null,
      total_amount: plan.total,
      deposit_amount: lineDeposit,
      _local_booking_id: localId,
      _estimated_total_amount: plan.total,
      _estimated_amount_paid: lineDeposit,
      _estimated_payment_status: calculateBookingPaymentStatus(plan.total, lineDeposit),
      _pending_sync: true,
      _financial_estimate: true,
      _sync_created_offline: true,
      _sync_state: 'pending'
    };
  });
  const now = new Date().toISOString();
  const cachedBookings = /** @type {MultiRoomCachedBooking[]} */ (readCache('bookings'));
  const localBookings = created.map((entry, index) => ({
    id: entry.booking_id,
    lodge_id: state.lodgeId,
    customer_id: data.customer_id,
    room_id: entry.room_id,
    room_number: entry.room_number,
    check_in: data.check_in,
    check_out: data.check_out,
    adults: roomPlans[index].adults,
    children: roomPlans[index].children,
    status: 'confirmed',
    deposit_amount: entry.deposit_amount,
    payment_method: entry.deposit_amount > 0 ? data.payment_method || 'cash' : null,
    notes: groupNotes,
    invoice_number: null,
    _local_invoice_number: buildLocalPendingInvoiceNumber(entry.booking_id),
    .../** @type {Record<string, unknown>} */ (entry),
    // `entry.total_amount` is the best-available estimate, never the
    // server-authoritative booking total while this group is offline.
    total_amount: 0,
    created_at: now,
    updated_at: now
  }));
  // Persist the single authoritative group intent before exposing optimistic
  // children. If queue persistence fails, no local booking projection is
  // allowed to imply that recoverable work exists.
  /** Queue IDs are copied exactly as read; the queue reader leaves persisted values unknown. @type {Set<unknown>} */
  const groupDependencies = new Set();
  if (/** @type {Array<{id: string, _pending_sync?: boolean}>} */ (readCache('customers')).find((customer) => customer.id === data.customer_id)?._pending_sync) {
    groupDependencies.add(`customer-${data.customer_id}`);
  }
  if (data.quotation_id) {
    const quotation = /** @type {Array<{id: string, status?: string, _pending_sync?: boolean}>} */ (readCache('quotations')).find((entry) => entry?.id === data.quotation_id);
    const quotationQueueItems = /** @type {MultiRoomBookingQueueReadView[]} */ ([...readSyncQueue(), ...readFailedSyncQueue()]).filter((item) => {
      if (item?.type !== 'rpc' || !item?._queue_id) return false;
      const itemQuotationId = item?.data?.p_id || item?.data?.payload?.id || item?.data?.payload?.quotation_id;
      return itemQuotationId === data.quotation_id &&
        /** @type {unknown[]} */ (['create_quotation', 'update_quotation', 'mark_quotation_sent']).includes(item.table);
    });
    if (quotation?._pending_sync && quotationQueueItems.length === 0) {
      throw new Error('This quotation is marked pending, but its saved server operation is missing. Reconnect and review it in System Health before converting it.');
    }
    if (quotation?._pending_sync && /** @type {unknown[]} */ (['sent', 'accepted']).includes(quotation.status) &&
      !quotationQueueItems.some((item) => /** @type {unknown[]} */ (['update_quotation', 'mark_quotation_sent']).includes(item.table))) {
      throw new Error('This quotation’s pending acceptance has no saved server operation. Reconnect and review it before converting it.');
    }
    for (const item of quotationQueueItems) groupDependencies.add(item._queue_id);
  }
  const dependencyIds = [...groupDependencies];
  queueOperation('rpc', 'create_multi_room_booking', rpcPayload, null, {
    _queue_id: `booking-group-${groupId}`,
    _local_booking_ids: created.map((entry) => entry.booking_id),
    _group_id: groupId,
    ...(dependencyIds.length ? { _depends_on: dependencyIds[0], _depends_on_all: dependencyIds } : {})
  });
  writeCache('bookings', [...localBookings, ...cachedBookings.filter((booking) => !created.some((entry) => entry.booking_id === booking.id))]);
  upsertCachedBookingInvoiceGroup({
    id: `local-${groupId}`,
    lodge_id: state.lodgeId,
    group_key: groupId,
    customer_id: data.customer_id,
    invoice_number: buildLocalPendingInvoiceNumber(groupId),
    issued_at: now,
    notes: stripAccommodationGroupMetadata(data.notes || ''),
    created_by: data.created_by || state.currentUser?.id || null,
    created_at: now,
    updated_at: now,
    _pending_sync: true,
    _sync_state: 'pending',
    _financial_estimate: true
  }, created.map((entry, index) => ({ booking_id: entry.booking_id, line_order: index + 1, _pending_sync: true })));
  logActivity(
    'booking_group_created',
    `Multi-room booking queued · ${created.length} rooms · ${data.check_in} → ${data.check_out}`
  );

  return {
    success: true,
    group_id: groupId,
    group_invoice_number: (/** @type {BookingInvoiceGroupCacheRow[]} */ (readCache('booking-invoice-groups') || [])).find((group) => group?.group_key === groupId)?.invoice_number || null,
    booking_ids: created.map((entry) => entry.booking_id),
    bookings: created,
    total_amount: groupTotal,
    deposit_amount: Math.min(Math.max(0, Number(data.deposit_amount || 0)), groupTotal)
  };
}

/** @param {string} id @param {BookingUpdateExpectedData} data */
export async function updateBooking(id, data) {
  try {
    const { nights } = validateBookingDates(data.check_in, data.check_out);
    await checkRoomConflict(data.room_id, data.check_in, data.check_out, id);

    const room = /** @type {BookingPricingRoomExpectedData|null} */ (await getRoomById(data.room_id));
    if (!room) throw new Error('Room not found');
    // Same priced-family ordering as create: independent caps first for
    // campsite/tent kinds, generic max_occupancy gate for room/unit only.
    const campsite = isCampsitePriced(room);
    const campsiteTents = campsite ? Math.max(0, Number(data.tents ?? data.tents_count ?? 0)) : 0;
    const campsiteVehicles = campsite ? Math.max(0, Number(data.vehicles ?? data.vehicles_count ?? 0)) : 0;
    if (campsite) {
      const occupancyCheck = validateAccommodationOccupancy(room, {
        adults: data.adults ?? 1,
        children: data.children ?? 0,
        tents: campsiteTents,
        vehicles: campsiteVehicles
      });
      if (!occupancyCheck.ok) {
        throw new Error(occupancyCheck.errors[0] || 'Check campsite occupancy before saving.');
      }
    } else {
      const totalGuests = (/** @type {number} */ (data.adults || 1)) + (/** @type {number} */ (data.children || 0));
      // rooms.max_occupancy is an integer column; this erased view preserves
      // the existing relational operator and does not validate or coerce cache data.
      if (totalGuests > /** @type {number} */ (room.max_occupancy || 2)) {
        throw new Error(`Number of guests (${totalGuests}) exceeds room maximum occupancy (${room.max_occupancy || 2})`);
      }
    }
    let total = campsite
      ? computeStayTotal(room, {
        nights,
        adults: Math.max(1, Number(data.adults || 1)),
        children: Math.max(0, Number(data.children || 0)),
        tents: campsiteTents,
        vehicles: campsiteVehicles
      })
      : Number(room.rate_per_night || 0) * nights;
    try {
      if (state.isOnline && typeof state.supabase?.rpc === 'function') {
        const quoteArgs = campsite ? {
          p_lodge_id: state.lodgeId,
          p_room_id: data.room_id,
          p_check_in: data.check_in,
          p_check_out: data.check_out,
          p_adults: Math.max(1, Number(data.adults || 1)),
          p_children: Math.max(0, Number(data.children || 0)),
          p_tents: campsiteTents,
          p_vehicles: campsiteVehicles,
          p_corporate_account_id: data.corporate_account_id || null
        } : {
          p_lodge_id: state.lodgeId,
          p_room_id: data.room_id,
          p_check_in: data.check_in,
          p_check_out: data.check_out,
          p_corporate_account_id: data.corporate_account_id || null
        };
        const { data: quote, error: quoteError } = await state.supabase.rpc(
          campsite ? 'accommodation_booking_expected_total' : 'quote_room_stay',
          quoteArgs
        );
        const quotedTotal = campsite ? Number(quote) : Number(quote?.total);
        if (quoteError || !Number.isFinite(quotedTotal) || quotedTotal <= 0) {
          throw new Error(quoteError?.message || 'Server quote unavailable');
        }
        total = quotedTotal;
      } else {
        const override = await getApplicableRate(data.room_id, data.check_in, data.check_out);
        if (override && Number.isFinite(Number(override.rate)) && Number(override.rate) > 0) {
          total = Number(override.rate) * nights;
        }
      }
    } catch (quoteError) {
      if (state.isOnline) throw new Error(`Could not verify the booking quote: ${(/** @type {BookingDirectThrownMessageReadView} */ (quoteError)).message}`);
    }
    if (isNaN(total) || total <= 0) throw new Error('Invalid total — check room rate and dates');

    // Local payment_status estimate for the offline cache only.
    // The server ALWAYS recomputes payment_status authoritatively (Phase 2 hardening).
    // payment_status is intentionally NOT sent in the RPC payload — the server ignores it anyway.
    const currentBooking = /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((b) => b.id === id);
    const expectedUpdatedAt = data.expected_updated_at || currentBooking?.updated_at || null;
    const currentFinancial = getBookingFinancialView(currentBooking || {});
    const amountPaid = currentFinancial.amountPaid;
    // Include charges_total so the offline estimate matches server logic
    const chargesTotal = Number(currentBooking?.charges_total) || 0;
    const totalOwed = total + chargesTotal;
    const offlinePaymentStatus = amountPaid >= totalOwed ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';

    // payment_status is NOT included — server derives it from authoritative fields
    const update = {
      customer_id: data.customer_id,
      room_id: data.room_id,
      check_in: data.check_in,
      check_out: data.check_out,
      adults: data.adults,
      children: data.children,
      ...(campsite ? { tents: campsiteTents, vehicles: campsiteVehicles } : {}),
      total_amount: total,
      notes: data.notes,
      updated_at: new Date().toISOString()
    };

    const rpcPayload = {
      ...update,
      ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {})
    };
    const idempotencyKey = createOperationIdempotencyKey(`booking:update:${id}`, {
      expected_updated_at: expectedUpdatedAt,
      customer_id: update.customer_id,
      room_id: update.room_id,
      check_in: update.check_in,
      check_out: update.check_out,
      adults: update.adults,
      children: update.children,
      ...(campsite ? { tents: campsiteTents, vehicles: campsiteVehicles } : {}),
      total_amount: update.total_amount,
      notes: update.notes
    });

    if (state.isOnline) {
      const updateRpc = campsite ? 'update_campsite_booking' : 'update_booking';
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc(updateRpc, {
        p_id: id,
        p_lodge_id: state.lodgeId,
        payload: rpcPayload,
        p_expected_updated_at: rpcPayload.expected_updated_at || null,
        p_idempotency_key: idempotencyKey
      });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not update booking');
      await refreshCache('bookings');
    } else {
      const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
      const idx = cached.findIndex((b) => b.id === id);
      const _updDepend = cached[idx]?._pending_sync ? `booking-${id}` : null;
      // Queue FIRST — dependency resolved from pre-write cache; no second read needed
      queueOperation('rpc', campsite ? 'update_campsite_booking' : 'update_booking', {
        p_id: id,
        p_lodge_id: state.lodgeId,
        payload: rpcPayload,
        p_expected_updated_at: rpcPayload.expected_updated_at || null,
        p_idempotency_key: idempotencyKey
      }, null, _updDepend ? { _depends_on: _updDepend } : {});
      // Cache SECOND. Keep canonical money fields untouched; the quote and
      // derived payment status are provisional until replay revalidates them.
      if (idx >= 0) {
        cached[idx] = {
          ...cached[idx],
          ...update,
          total_amount: cached[idx].total_amount,
          _estimated_total_amount: total,
          _estimated_amount_paid: amountPaid,
          _estimated_payment_status: offlinePaymentStatus,
          _pricing_estimate: true,
          _financial_estimate: true,
          _pending_sync: true,
          _sync_state: 'pending'
        };
      }
      writeCache('bookings', cached);
    }
  } catch (error) {
    recordCriticalError('booking.update', error, {
      booking_id: id,
      room_id: data?.room_id || null,
      check_in: data?.check_in || null,
      check_out: data?.check_out || null
    });
    throw error;
  }
}

/**
 * @param {string} id
 * @param {string} status
 */
export async function updateBookingStatus(id, status) {
  // Enforce state machine — read current status from cache first
  const currentBooking = /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((b) => b.id === id);
  if (currentBooking) {
    // Cache JSON is unvalidated. String preserves the property-key coercion
    // used by the original bracket access for JSON values, including null.
    const allowed = (/** @type {Record<string, string[]>} */ (VALID_STATUS_TRANSITIONS))[String(currentBooking.status)];
    if (allowed && !allowed.includes(status)) {
      throw new Error(`Cannot transition booking from '${currentBooking.status}' to '${status}'`);
    }
  }

  if (status === 'checked_in' && currentBooking) {
    if (String(currentBooking.check_in) > getLocalDateKey()) {
      throw new Error(`Cannot check in before the check-in date (${currentBooking.check_in}).`);
    }
  }

  if (status === 'checked_out' && currentBooking) {
    const outstanding = Math.max(
      0,
      Number(currentBooking.total_amount || 0) + Number(currentBooking.charges_total || 0) - Number(currentBooking.amount_paid || 0)
    );
    if (outstanding > 0) {
      throw new Error(`Cannot check out this guest until the full balance is paid. Outstanding: ${outstanding.toFixed(2)}`);
    }
  }

  const expectedUpdatedAt = currentBooking?.updated_at || null;
  const update = { status, updated_at: new Date().toISOString() };
  const idempotencyKey = createOperationIdempotencyKey(`booking:status:${id}`, {
    expected_updated_at: expectedUpdatedAt,
    status
  });

  const roomStatus =
  status === 'checked_in' ? 'occupied' :
  status === 'checked_out' || status === 'cancelled' ? 'available' : null;

  const actionLabel = ({
    checked_in: 'Check-in',
    checked_out: 'Check-out',
    cancelled: 'Booking cancelled',
    confirmed: 'Booking confirmed'
  })[status] || `Status → ${status}`;

  const actionKey = ({
    checked_in: 'check_in',
    checked_out: 'check_out',
    cancelled: 'booking_cancelled',
    confirmed: 'booking_confirmed'
  })[status] || 'booking_updated';

  if (state.isOnline) {
    const { data: booking } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('bookings').select('room_id, customer_id').
    eq('id', id).eq('lodge_id', state.lodgeId).single();
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('update_booking_status', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      p_status: status,
      p_expected_updated_at: expectedUpdatedAt,
      p_idempotency_key: idempotencyKey
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not update booking status');
    await refreshCache('bookings', 'rooms');
    const _r = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms')).find((r) => r.id === booking?.room_id);
    const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === booking?.customer_id);
    logActivity(actionKey, `${actionLabel} · ${_c?.name || 'Guest'} · Room ${_r?.room_number || ''}`);
    if (status === 'checked_in' || status === 'checked_out') createBackup();
  } else {
    const bookings = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
    const idx = bookings.findIndex((b) => b.id === id);
    const bk = bookings[idx] || {};
    const roomId = bk.room_id;
    const _stDepend = bookings[idx]?._pending_sync ? `booking-${id}` : null;
    // Queue FIRST — single entry; update_booking_status updates room status atomically server-side.
    // IMPORTANT: Do NOT reintroduce set_room_status here.
    // update_booking_status RPC already updates room status atomically server-side.
    // Adding it again creates duplicate writes and potential race conditions.
    queueOperation('rpc', 'update_booking_status', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      p_status: status,
      p_expected_updated_at: _stDepend ? null : expectedUpdatedAt,
      p_idempotency_key: idempotencyKey
    }, null, _stDepend ? { _depends_on: _stDepend } : {});
    // Cache SECOND — booking
    if (idx >= 0) bookings[idx] = { ...bookings[idx], ...update };
    writeCache('bookings', bookings);
    // Cache SECOND — room (read rooms only when needed; room variable preserved for logActivity)
    if (roomStatus && roomId) {
      const rooms = /** @type {BookingRoomCacheExpectedData[]} */ (readCache('rooms'));
      const rIdx = rooms.findIndex((r) => r.id === roomId);
      const room = rooms[rIdx];
      if (rIdx >= 0) rooms[rIdx] = { ...rooms[rIdx], status: roomStatus };
      writeCache('rooms', rooms);
      const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === bk.customer_id);
      logActivity(actionKey, `${actionLabel} · ${_c?.name || 'Guest'} · Room ${room?.room_number || ''}`);
    } else {
      logActivity(actionKey, `${actionLabel} · Booking #${id}`);
    }
    if (status === 'checked_in' || status === 'checked_out') createBackup();
  }
}

/**
 * @param {string} id
 * @param {number | string | null | undefined} paymentAmount
 * @param {string | null} [paymentMethod]
 * @param {'payment' | 'refund'} [type]
 * @param {string | null} [dependsOn]
 * @param {string | null} [callerKey]
 */
export async function updateBookingPayment(id, paymentAmount, paymentMethod, type = 'payment', dependsOn = null, callerKey = null) {
  const numericAmount = Number(paymentAmount) || 0;
  const currentBooking = /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((b) => b.id === id) || null;
  const expectedUpdatedAt = currentBooking?.updated_at || null;
  if (type === 'refund') {
    if (numericAmount >= 0) throw new Error('Refund amount must be negative');
  } else if (numericAmount <= 0) {
    throw new Error('Payment amount must be greater than zero');
  }
  // Generate deterministic fallback signature (booking+status+amount) to prevent double-payments
  // even if intentKey is lost after app restart. Format: booking_id:status:amount
  const fallbackSignature = buildPaymentFallbackSignature(id, type, numericAmount, expectedUpdatedAt);
  if (type === 'payment' && !callerKey) {
    console.warn('[PAYMENT] Missing intent key — using deterministic fallback signature. Booking:', id, 'Signature:', fallbackSignature);
  }
  const idempotencyKey = callerKey ?
  createPaymentIdempotencyKey(id, type, callerKey) :
  createPaymentIdempotencyKey(id, type, null, fallbackSignature);
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('update_booking_payment', {
      p_booking_id: id,
      p_lodge_id: state.lodgeId,
      p_amount: numericAmount,
      p_method: paymentMethod || 'cash',
      p_type: type,
      p_idempotency_key: idempotencyKey,
      p_recorded_by: state.currentUser?.id || null,
      p_expected_updated_at: expectedUpdatedAt
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Payment failed');

    await refreshCache('bookings');
    const bk = /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((b) => b.id === id);
    const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === bk?.customer_id);
    const activityLabel = type === 'refund' ? 'refund_processed' : 'payment_updated';
    const verb = type === 'refund' ? 'Refund recorded' : 'Payment updated';
    logActivity(activityLabel, `${verb} · ${_c?.name || 'Guest'} · ${result.payment_status} · ${Math.abs(numericAmount).toFixed(2)} (${paymentMethod})`);
    return { success: true, offline: false, ...result };
  } else {
    const cached = /** @type {BookingListExpectedData[]} */ (readCache('bookings'));
    const idx = cached.findIndex((b) => b.id === id);
    if (idx >= 0) {
      const b = cached[idx];
      const financial = getBookingFinancialView(b);
      const newPaid = financial.amountPaid + numericAmount;
      if (newPaid < 0) {
        throw new Error('Payment update would result in a negative amount paid.');
      }
      // Canonical amount owed = room total + charges; || 0 guards against null/undefined charges_total
      const totalOwed = financial.grandTotal;

      if (type === 'payment' && newPaid > totalOwed + 0.01) {
        throw new Error(`Amount paid (${newPaid.toFixed(2)}) cannot exceed total booking value (${totalOwed.toFixed(2)}).`);
      }

      // Use b._pending_sync (pre-write value) — only depend on booking creation entry;
      // avoids false dependency when booking is already synced to server
      const autoDepend = dependsOn || (b._pending_sync ? `booking-${id}` : null);
      const paymentMeta = autoDepend ? { _depends_on: autoDepend } : {};
      // Queue FIRST — intent is durable before local state changes
      queueOperation('rpc', 'update_booking_payment', {
        p_booking_id: id,
        p_lodge_id: state.lodgeId,
        p_amount: numericAmount,
        p_method: paymentMethod || 'cash',
        p_type: type,
        p_idempotency_key: idempotencyKey,
        p_recorded_by: state.currentUser?.id || null,
        p_expected_updated_at: b.updated_at || null
      }, null, paymentMeta);
      // Cache SECOND
      cached[idx] = {
        ...b,
        // Payment writes are ledger-authoritative on replay.  Keep the
        // optimistic delta outside canonical amount_paid/payment_status.
        _estimated_total_amount: financial.total,
        _estimated_amount_paid: newPaid,
        _estimated_payment_status: newPaid >= totalOwed && totalOwed > 0 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid',
        _pending_payment: true, // local estimate — not server-confirmed; cleared by refreshCache
        _financial_estimate: true,
        _pending_sync: true, // UI-only flag — never sent to Supabase; cleared by next refreshCache from DB
        updated_at: new Date().toISOString()
      };
      writeCache('bookings', cached);
      const _c = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((c) => c.id === b.customer_id);
      const activityLabel = type === 'refund' ? 'refund_processed' : 'payment_updated';
      const verb = type === 'refund' ? 'Refund recorded (offline)' : 'Payment updated (offline)';
      logActivity(activityLabel, `${verb} · ${_c?.name || 'Guest'} · Pending sync · ${Math.abs(numericAmount).toFixed(2)} (${paymentMethod})`);
      return { success: true, offline: true, queued: true };
    } else {
      // Booking not found in cache — queue with no dependency (prevents false links)
      queueOperation('rpc', 'update_booking_payment', {
        p_booking_id: id,
        p_lodge_id: state.lodgeId,
        p_amount: numericAmount,
        p_method: paymentMethod || 'cash',
        p_type: type,
        p_idempotency_key: idempotencyKey,
        p_recorded_by: state.currentUser?.id || null,
        p_expected_updated_at: expectedUpdatedAt
      }, null, dependsOn ? { _depends_on: dependsOn } : {});
      return { success: true, offline: true, queued: true };
    }
  }
}

/** @param {string|null|undefined} bookingId */
export async function getBookingPayments(bookingId) {
  if (!bookingId) return [];
  // NOTE: Payment history is only available when online.
  // When offline, callers should display the booking's amount_paid and note that detailed payment history is unavailable.
  if (!state.isOnline) return [];
  const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('get_booking_payments', {
    p_booking_id: bookingId,
    p_lodge_id: state.lodgeId
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data : [];
}

/** @param {string} eventId */
export async function getEventInvoicePayments(eventId) {
  if (!eventId) return [];
  if (!state.isOnline) throw new Error('The consolidated event ledger is available when online.');
  const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('get_event_invoice_payments', {
    p_event_id: eventId,
    p_lodge_id: state.lodgeId
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data : [];
}

/** @param {string} groupId @param {number} amount @param {string} method @param {string|null} [intentKey] */
export async function updateGroupInvoicePayment(groupId, amount, method, intentKey = null) {
  if (!groupId) throw new Error('Group invoice is required');
  const paymentAmount = Math.max(0, Number(amount || 0));
  if (paymentAmount <= 0) throw new Error('Payment amount must be greater than zero');
  const invoices = /** @type {BookingInvoiceGroupConsumerExpectedData[]} */ (await getBookingInvoices());
  const group = invoices.find((invoice) => invoice?._accommodation_group && invoice.accommodation_group_id === groupId);
  if (!group) throw new Error('Group invoice not found');
  let remaining = Math.min(paymentAmount, Math.max(0, Number(group.balance_due || 0)));
  if (remaining <= 0) throw new Error('This group invoice is already settled');
  const allocations = [];
  const baseIntent = intentKey || randomUUID();
  for (const line of group._room_lines || []) {
    if (remaining <= 0) break;
    const lineDue = Math.max(0, Number(line.balance_due || 0));
    if (lineDue <= 0) continue;
    const lineAmount = Math.min(remaining, lineDue);
    const result = await updateBookingPayment(line.booking_id, lineAmount, method, 'payment', null, `${baseIntent}:${line.booking_id}`);
    allocations.push({ booking_id: line.booking_id, amount: lineAmount, result });
    remaining = Math.max(0, Math.round((remaining - lineAmount) * 100) / 100);
  }
  return {
    success: true,
    group_id: groupId,
    invoice_number: group.invoice_number,
    amount_applied: paymentAmount - remaining,
    unallocated_amount: remaining,
    allocations,
    offline: allocations.some((entry) => entry.result?.offline)
  };
}

/** @param {string} groupId @param {Record<string, unknown>} [options] */
export async function refundGroupInvoice(groupId, options = {}) {
  if (!groupId) throw new Error('Group invoice is required');
  const invoices = /** @type {BookingInvoiceGroupConsumerExpectedData[]} */ (await getBookingInvoices());
  const group = invoices.find((invoice) => invoice?._accommodation_group && invoice.accommodation_group_id === groupId);
  if (!group) throw new Error('Group invoice not found');
  const lines = (group._room_lines || []).filter((line) => line?.booking_id && Number(line.amount_paid || 0) > 0.01);
  if (lines.length === 0) throw new Error('This group invoice has no paid amount available to refund');
  const results = [];
  for (const line of lines) {
    const result = await refundBooking(line.booking_id, {
      ...options,
      notes: [options.notes || '', `Group invoice refund ${group.invoice_number || groupId}`].filter(Boolean).join('\n')
    });
    results.push({ booking_id: line.booking_id, refund_amount: result.refund_amount || 0, retained_amount: result.retained_amount || 0, result });
  }
  return {
    success: true,
    group_id: groupId,
    invoice_number: group.invoice_number,
    refund_amount: results.reduce((sum, entry) => sum + Number(entry.refund_amount || 0), 0),
    retained_amount: results.reduce((sum, entry) => sum + Number(entry.retained_amount || 0), 0),
    results
  };
}

/** @param {string} bookingId @param {RefundBookingOptionsExpectedData} [options] @returns {Promise<import('../../shared/desktopIpcContracts.js').BookingRefundSuccessResult>} */
export async function refundBooking(bookingId, options = {}) {
  try {
    // The reader can return server rows or unvalidated cache JSON; this view
    // types the existing consumer only and adds no runtime validation.
    const booking = (/** @type {BookingListExpectedData[]} */ (await getAllBookings())).find((entry) => entry.id === bookingId);
    if (!booking) throw new Error('Booking not found');
    const bookingStatus = String(booking.status || '').toLowerCase();
    if (bookingStatus === 'checked_in') {
      throw new Error('Refunds are not allowed while guest is checked in. Please wait until check-out or cancel the booking.');
    }

    const pendingRequest = getPendingRefundRequestForBooking(bookingId);
    const retainedPercent = Math.min(100, Math.max(0, Number(options.retained_percent ?? options.retainedPercent ?? pendingRequest?.retained_percent ?? 0) || 0));
    const baseAmount = Math.max(0, Number(booking.amount_paid || 0));
    if (baseAmount <= 0) throw new Error('This booking has no paid amount available to refund');

    const refundAmount = Math.round(baseAmount * ((100 - retainedPercent) / 100) * 100) / 100;
    const retainedAmount = Math.max(0, Math.round((baseAmount - refundAmount) * 100) / 100);
    if (refundAmount <= 0) throw new Error('Retained percentage leaves nothing to refund');

    const paymentMethod = String(options.method || pendingRequest?.method || 'refund').trim() || 'refund';
    const isCreditTransfer = paymentMethod === 'customer_credit_transfer';
    const notes = String(options.notes ?? pendingRequest?.notes ?? '').trim();
    const proofReference = String(options.proof_reference ?? options.proofReference ?? pendingRequest?.proof_reference ?? '').trim();
    const approvalNote = String(options.approval_note ?? options.approvalNote ?? pendingRequest?.approval_note ?? '').trim();
    const approverPin = String(options.approver_pin ?? options.approverPin ?? '').trim();

    if (!proofReference) throw new Error('Proof reference is required before a refund can be approved');
    if (!state.isOnline) {
      const now = new Date().toISOString();
      const request = writeRefundRequest({
        id: String(options.request_id ?? options.requestId ?? pendingRequest?.id ?? randomUUID()),
        lodge_id: state.lodgeId || booking.lodge_id || null,
        booking_id: bookingId,
        invoice_number: booking.invoice_number || booking._local_invoice_number || null,
        customer_id: booking.customer_id || null,
        customer_name: booking.customer_name || null,
        amount_paid_before: baseAmount,
        refund_amount: refundAmount,
        retained_amount: retainedAmount,
        retained_percent: retainedPercent,
        method: paymentMethod,
        settlement_mode: isCreditTransfer ? 'customer_credit' : 'external_refund',
        proof_reference: proofReference,
        approval_note: approvalNote,
        notes,
        status: 'pending_approval',
        requires_online_approval: true,
        requested_by: state.currentUser?.id || null,
        requested_by_name: state.currentUser?.name || state.currentUser?.email || null,
        created_at: pendingRequest?.created_at || now,
        updated_at: now
      });
      patchCachedBookingRefundRequest(bookingId, request);
      appendOperationJournalEntry('refund_request_saved', {
        type: 'local',
        table: 'booking_refund_request',
        id: request.id,
        lodge_id: request.lodge_id,
        data: request
      }, {
        financial: true,
        state: 'pending_approval',
        message: 'Booking refund request saved locally; live manager approval is still required online.'
      });

      // Cache JSON is unvalidated; preserve the same direct array operation.
      const customer = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((entry) => entry.id === booking.customer_id);
      logActivity(
        'refund_requested',
        `Refund request saved locally · ${customer?.name || booking.customer_name || 'Guest'} · refundable ${refundAmount.toFixed(2)} · retained ${retainedAmount.toFixed(2)} (${retainedPercent.toFixed(2)}%)`
      );

      return {
        success: true,
        offline: true,
        pending_approval: true,
        booking_id: bookingId,
        request_id: request.id,
        request,
        refund_amount: refundAmount,
        retained_amount: retainedAmount,
        retained_percent: retainedPercent,
        method: paymentMethod,
        proof_reference: proofReference,
        notes
      };
    }
    if (!approverPin) throw new Error('Manager/Admin approval PIN is required');

    const { data: approver, error: approverError } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('verify_refund_approver_pin', {
      p_lodge_id: state.lodgeId,
      p_pin: approverPin
    });
    if (approverError) throw new Error(approverError.message);
    if (!approver?.success) throw new Error(approver?.error || 'Invalid approval PIN or unauthorized approver');

    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('approve_booking_refund', {
      p_booking_id: bookingId,
      p_lodge_id: state.lodgeId,
      p_retained_percent: retainedPercent,
      p_method: paymentMethod,
      p_notes: notes,
      p_requested_by: state.currentUser?.id || null,
      p_approved_by: approver.approved_by,
      p_proof_reference: proofReference,
      p_approval_note: approvalNote,
      p_idempotency_key: createOperationIdempotencyKey(`booking:refund:${bookingId}`, {
        expected_updated_at: booking.updated_at || null,
        retained_percent: retainedPercent,
        method: paymentMethod,
        notes,
        requested_by: state.currentUser?.id || null,
        approved_by: approver.approved_by,
        proof_reference: proofReference,
        approval_note: approvalNote
      })
    });

    if (error) throw new Error(error.message || 'Refund failed');
    if (!data?.success) throw new Error(data?.error || 'Refund failed');

    markRefundRequestApproved(bookingId, {
      approved_by: approver?.approved_by || null,
      approved_by_name: approver?.approved_by_name || null,
      proof_reference: proofReference,
      approval_note: approvalNote,
      approval_result: data
    });

    await refreshCache('bookings');

    // Cache JSON is unvalidated; preserve the same direct array operation.
    const customer = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers')).find((entry) => entry.id === booking.customer_id);
    logActivity(
      isCreditTransfer ? 'customer_credit_adjusted' : 'refund_processed',
      isCreditTransfer
        ? `Cancelled booking credit transfer · ${customer?.name || booking.customer_name || 'Guest'} · credited ${refundAmount.toFixed(2)} · retained ${retainedAmount.toFixed(2)} (${retainedPercent.toFixed(2)}%) · approved by ${approver?.approved_by_name || 'manager'}`
        : `Refund processed · ${customer?.name || booking.customer_name || 'Guest'} · refunded ${refundAmount.toFixed(2)} · retained ${retainedAmount.toFixed(2)} (${retainedPercent.toFixed(2)}%) · approved by ${approver?.approved_by_name || 'manager'}`
    );

    return {
      success: true,
      booking_id: bookingId,
      refund_amount: refundAmount,
      retained_amount: retainedAmount,
      retained_percent: retainedPercent,
      approved_by: approver?.approved_by || null,
      approved_by_name: approver?.approved_by_name || null,
      credit_transfer: data?.credit_transfer === true,
      credit_entry_id: data?.credit_entry_id || null,
      credit_balance: data?.credit_balance ?? null
    };
  } catch (error) {
    recordCriticalError('booking.refund', error, {
      booking_id: bookingId,
      retained_percent: options?.retained_percent ?? options?.retainedPercent ?? null,
      method: options?.method || 'refund'
    });
    throw error;
  }
}

/** @param {EventBookingCreateExpectedData} data */
export async function createEventBooking(data) {
  let customerId;
  let bookingCustomerDepend = null;
  const eventName = String(data.event_name || '').trim();
  if (!eventName) throw new Error('Event / group name is required');
  const { nights } = validateBookingDates(data.check_in, data.check_out);
  const operationId = String(data.operation_id || '').trim();
  const groupId = operationId ? 'evt-' + operationId.replace(/-/g, '') : buildEventGroupId({ eventName, checkIn: data.check_in, checkOut: data.check_out });
  const contactCustomer = {
    name: eventName,
    phone: data.contact_phone || '',
    email: data.contact_email || '',
    id_number: '',
    nationality: '',
    lodge_id: state.lodgeId
  };

  if (state.isOnline) {
    const { data: existing } = /** @type {{data: EventCustomerIdQueryExpectedData[]|null}} */ (
      await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
        from('customers').select('id').eq('lodge_id', state.lodgeId).eq('name', eventName).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1)
    )
    if (existing && existing.length > 0) {
      // The preceding length check establishes a nonempty selected row array; this view adds no validation.
      customerId = (/** @type {[EventCustomerIdQueryExpectedData, ...EventCustomerIdQueryExpectedData[]]} */ (existing))[0].id;
    } else {
      const newCustomer = { ...contactCustomer, id: randomUUID() };
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_customer', { payload: newCustomer });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not create customer');
      customerId = result?.id;
    }
  } else {
    const cached = /** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers'));
    const existing = cached.find((c) => c.name === eventName);
    if (existing) {
      customerId = existing.id;
      if (existing._pending_sync) {
        bookingCustomerDepend = `customer-${customerId}`;
      }
    } else {
      customerId = randomUUID();
      const newCustomer = { ...contactCustomer, id: customerId, _pending_sync: true, created_at: new Date().toISOString() };
      cached.push(newCustomer);
      writeCache('customers', cached);
      // P2-15: assign a stable _queue_id so booking records can declare _depends_on
      bookingCustomerDepend = `customer-${customerId}`;
      queueOperation('rpc', 'create_customer', {
        payload: {
          ...contactCustomer,
          id: customerId,
          created_at: newCustomer.created_at
        }
      }, null, { _queue_id: bookingCustomerDepend });
    }
  }

  const allRooms = await getAllRooms();
  const bookableRooms = allRooms.filter((r) => r.status !== 'maintenance');

  const conflicting = state.isOnline ? [] : (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).filter(
    (b) =>
    b.status !== 'cancelled' &&
    b.check_in < data.check_out &&
    b.check_out > data.check_in &&
    !(b.id === buildEventBookingId(groupId) && b._pending_sync === true && b.is_exclusive_event === true &&
      String(b.notes || '').includes(`[GROUP:${groupId}]`))
  );

  if (conflicting.length > 0) {
    const roomCount = new Set(conflicting.map((b) => b.room_id)).size;
    throw new Error(
      `Cannot create exclusive event — ${roomCount} room${roomCount !== 1 ? 's' : ''} already have bookings on these dates. Cancel or move existing bookings first.`
    );
  }

  if (bookableRooms.length === 0) {
    throw new Error('No rooms available — all rooms are under maintenance.');
  }

  const eventDailyRate = Number(data.event_daily_rate) || 0;
  const totalEventPrice = eventDailyRate * nights;
  const totalDeposit = Number(data.deposit_amount) || 0;
  const paymentMethod = data.payment_method || 'cash';
  const eventNotes = `[GROUP:${groupId}][ROOMS:${bookableRooms.length}]${data.notes ? '\n' + data.notes : ''}`;
  const representativeRoom = [...bookableRooms].sort((left, right) =>
  String(left.room_number || '').localeCompare(String(right.room_number || ''), undefined, { numeric: true, sensitivity: 'base' })
  )[0];

  const invoice_number = null;
  const bookingId = buildEventBookingId(groupId);
  const eventIdempotencyKey = `event-booking:${groupId}`;

  const booking = {
    id: bookingId,
    customer_id: customerId,
    room_id: representativeRoom.id,
    check_in: data.check_in,
    check_out: data.check_out,
    adults: 1,
    children: 0,
    total_amount: totalEventPrice,
    status: 'confirmed',
    payment_status: 'unpaid',
    amount_paid: 0,
    deposit_amount: totalDeposit,
    payment_method: null,
    notes: eventNotes,
    is_exclusive_event: true,
    event_daily_rate: eventDailyRate,
    invoice_number,
    created_by: data.created_by || null,
    lodge_id: state.lodgeId
  };

  const eventRpcData = {
    payload: {
      ...booking,
      invoice_number: null,
      deposit_method: totalDeposit > 0 ? paymentMethod : null,
      create_idempotency_key: eventIdempotencyKey,
      allow_total_override: true
    }
  };
  let createdBookingId = bookingId;
  let authoritativeEventResult = null;

  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_booking_record', eventRpcData);
    if (error) throw new Error(error.message);
    if (!result?.success) {
      const rejection = /** @type {BookingOperationErrorExpectedView} */ (new Error(result?.error || 'Could not create event booking'));
      rejection.definitiveIntent = result?.operation_id === eventIdempotencyKey;
      throw rejection;
    }
    authoritativeEventResult = result.receipt || {};
    if (result.operation_id !== eventIdempotencyKey || result.lodge_id !== state.lodgeId ||
      result.actor_id !== (data.created_by || state.currentUser?.id || null) ||
      result.booking_id !== bookingId || authoritativeEventResult.booking_id !== bookingId ||
      !Number.isInteger(Number(authoritativeEventResult.room_count)) || Number(authoritativeEventResult.room_count) < 1 ||
      !Number.isFinite(Number(authoritativeEventResult.total_amount))) {
      throw new Error('The server response did not match the saved event booking receipt. Retry the same request or review System Health; do not create a replacement.');
    }
    createdBookingId = result.booking_id;
  } else {
    const optimisticPayment = buildOfflineBookingFinancialState(totalEventPrice, totalDeposit);
    const newBooking = {
      ...booking,
      total_amount: 0,
      ...optimisticPayment,
      _local_invoice_number: buildLocalPendingInvoiceNumber(bookingId),
      _pending_sync: true,
      _pending_payment: totalDeposit > 0,
      _financial_estimate: true,
      _sync_created_offline: true,
      _sync_state: 'pending',
      _sync_error: null,
      created_at: new Date().toISOString()
    };
    const eventQueueId = `booking-${bookingId}`;
    const priorEventIntent = [...readSyncQueue(), ...readFailedSyncQueue()].find((item) =>
      item?._queue_id === eventQueueId ||
      (item?.type === 'rpc' && item?.table === 'create_booking_record' &&
        item?.data?.payload?.create_idempotency_key === eventIdempotencyKey)
    );
    if (priorEventIntent) {
      if (priorEventIntent.table !== 'create_booking_record' || JSON.stringify(priorEventIntent.data) !== JSON.stringify(eventRpcData)) {
        throw new Error('An event booking with this operation key is already queued with different details. Retry the original details after sync or review it in System Health.');
      }
      return { bookingId, count: parseEventRoomCount(eventNotes) || 1, groupId, rooms: [], totalPrice: totalEventPrice, nights, pendingSync: true, idempotent: true };
    }
    if ((/** @type {{id?: unknown}[]} */ (readCache('bookings'))).some((entry) => entry?.id === bookingId)) {
      throw new Error('This event already exists in the local booking cache without a matching pending operation. Reconnect and review it before creating another event.');
    }
    // Queue FIRST — crash before cache write means booking syncs but won't appear locally until refresh.
    queueOperation('rpc', 'create_booking_record', eventRpcData, null, {
      _queue_id: eventQueueId,
      ...(bookingCustomerDepend ? { _depends_on: bookingCustomerDepend } : {})
    });    // Cache SECOND.
    const cachedBookings = /** @type {{id?: unknown}[]} */ (readCache('bookings'));
    cachedBookings.push(newBooking);
    writeCache('bookings', cachedBookings);
  }

  if (state.isOnline) await refreshCache('bookings');

  const eventRoomCount = Number(authoritativeEventResult?.room_count || bookableRooms.length);
  const eventTotal = Number(authoritativeEventResult?.total_amount ?? totalEventPrice);
  logActivity(
    'event_booking_created',
    `Exclusive event · ${eventName} · ${eventRoomCount} room${eventRoomCount !== 1 ? 's' : ''} · ${data.check_in} → ${data.check_out} · ${eventTotal.toFixed(2)}`
  );
  createBackup();

  return {
    bookingId: createdBookingId,
    count: eventRoomCount,
    groupId,
    rooms: bookableRooms.map((r) => r.room_number),
    totalPrice: eventTotal,
    nights
  };
}

/** @param {string} bookingId */
export async function getBookingCharges(bookingId) {
  if (state.isOnline) {
    const { data } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('booking_charges').
    select('*, outlets(name)').
    eq('lodge_id', state.lodgeId).
    eq('booking_id', bookingId).
    is('voided_at', null).
    order('created_at');
    return mergeCachedBookingChargesForBooking(bookingId, data || []);
  }
  return /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges')).
  filter((charge) => charge?.booking_id === bookingId && !charge?.voided_at).
  sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

/** @param {string} chargeId */
export async function getBookingChargeById(chargeId) {
  if (!chargeId) return null;
  if (state.isOnline) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('booking_charges').
    select('*').
    eq('lodge_id', state.lodgeId).
    eq('id', chargeId).
    single();
    if (error) throw new Error(error.message);
    return data || null;
  }
  return getCachedBookingChargeById(chargeId);
}

/** @param {string} bookingId @param {BookingChargeMutationExpectedData} data */
export async function addBookingCharge(bookingId, data) {
  try {
    if (Number(data.unit_price) <= 0) throw new Error('Charge unit price must be greater than zero');
    const currentBooking = /** @type {BookingListExpectedData[]} */ (readCache('bookings')).find((booking) => booking.id === bookingId) || null;
    if (!currentBooking && !state.isOnline) throw new Error('Booking not found in offline cache');
    const quantity = Number(data.quantity) || 1;
    const unitPrice = Number(data.unit_price) || 0;
    // The caller may pin the booking revision it originally read. Replaying a
    // Day Use charge must reuse that exact revision instead of whatever the
    // cache happens to hold now, otherwise the same key can carry a different
    // payload and the recovery is stranded.
    const expectedUpdatedAt = Object.prototype.hasOwnProperty.call(data, 'expected_updated_at')
      ? (data.expected_updated_at === null ? null : String(data.expected_updated_at || ''))
      : (currentBooking?.updated_at || null);
    const idempotencyKey = data.idempotency_key || createOperationIdempotencyKey(`booking:charge:${bookingId}`, {
      expected_updated_at: expectedUpdatedAt,
      description: data.description,
      category: data.category || 'other',
      quantity,
      unit_price: unitPrice,
      outlet_id: data.outlet_id || null
    });
    if (state.isOnline) {
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('add_booking_charge', {
        p_booking_id: bookingId,
        p_lodge_id: state.lodgeId,
        p_description: data.description,
        p_category: data.category || 'other',
        p_quantity: quantity,
        p_unit_price: unitPrice,
        p_outlet_id: data.outlet_id || null, // explicit outlet attribution; null = Unassigned
        p_expected_updated_at: expectedUpdatedAt,
        p_idempotency_key: idempotencyKey
      });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not add booking charge');
      return { success: true, id: result?.id };
    }

    const dayUseDependency = String(data.depends_on || '').match(/^dayuse-(.+)$/);
    const savedMarker = dayUseDependency ? getDayUseChargeMarker(dayUseDependency[1]) : null;
    /** @type {Record<string, unknown>} */
    const chargeIntent = {
      description: data.description, category: data.category || 'other', quantity,
      unit_price: unitPrice, outlet_id: data.outlet_id || null,
      idempotency_key: idempotencyKey, depends_on: data.depends_on || null,
      expected_updated_at: expectedUpdatedAt
    };
    if (savedMarker) {
      const original = /** @type {Record<string, unknown>} */ (savedMarker.intent || {});
      if (savedMarker.bookingId !== bookingId || Object.keys(chargeIntent).some((key) => original[key] !== chargeIntent[key])) {
        throw new Error('This Day Use charge has different saved details. Recover the original operation before continuing.');
      }
      if (savedMarker.state === 'posted') return { success: true, id: savedMarker.queuedChargeId || null };
    }
    const originalQueuedCharge = dayUseDependency ? (/** @type {BookingDayUseQueueReadExpectedView[]} */ (readSyncQueue())).find((item) =>
      item.table === 'add_booking_charge' && item.data?.p_idempotency_key === idempotencyKey) : null;
    const originalQueueId = String(originalQueuedCharge?._queue_id || '');
    const chargeId = savedMarker?.queuedChargeId || originalQueuedCharge?._local_charge_id ||
      (originalQueueId.startsWith('booking-charge-') ? originalQueueId.slice('booking-charge-'.length) : '') || data.id || randomUUID();
    const amount = Math.round(quantity * unitPrice * 100) / 100;
    const outlet = /** @type {BookingOutletCacheExpectedData[]} */ (readCache('outlets')).find((entry) => entry?.id === data.outlet_id) || null;
    const queuedCharge = {
      id: chargeId,
      lodge_id: state.lodgeId,
      booking_id: bookingId,
      description: data.description,
      category: data.category || 'other',
      quantity,
      unit_price: unitPrice,
      amount,
      outlet_id: data.outlet_id || null,
      outlets: outlet ? { name: outlet.name } : null,
      source_reference: idempotencyKey,
      created_at: new Date().toISOString(),
      _pending_sync: true,
      _sync_state: 'pending',
      _sync_error: null
    };
    const dependencyIds = [
      data.depends_on ? String(data.depends_on) : '',
      currentBooking?._pending_sync ? `booking-${bookingId}` : ''
    ].map((value) => String(value || '').trim()).filter(Boolean);
    const chargeRpcData = {
      p_booking_id: bookingId,
      p_lodge_id: state.lodgeId,
      p_description: data.description,
      p_category: data.category || 'other',
      p_quantity: quantity,
      p_unit_price: unitPrice,
      p_outlet_id: data.outlet_id || null,
      p_expected_updated_at: expectedUpdatedAt,
      p_idempotency_key: idempotencyKey
    };
    const chargeQueueMeta = {
      _queue_id: `booking-charge-${chargeId}`,
      _local_charge_id: chargeId,
      // Both dependencies are preserved. A pending booking and the Day Use
      // entry must both exist before the charge is replayed.
      ...(dependencyIds.length ? { _depends_on: dependencyIds[0] } : {}),
      ...(dependencyIds.length > 1 ? { _depends_on_all: dependencyIds } : {})
    };
    if (dayUseDependency && originalQueuedCharge) {
      // A charge estimate can mark an existing booking pending. It must not
      // invent a booking-create dependency on retry; preserve the saved graph.
      const original = originalQueuedCharge;
      if (original) {
        delete chargeQueueMeta._depends_on;
        delete chargeQueueMeta._depends_on_all;
        if (original._depends_on) chargeQueueMeta._depends_on = String(original._depends_on);
        if (Array.isArray(original._depends_on_all)) chargeQueueMeta._depends_on_all = original._depends_on_all.map(String);
      }
    }
    if (dayUseDependency) {
      const entryId = dayUseDependency[1];
      const dayUseEntry = /** @type {Record<string, unknown>[]} */ (readCache('pool-day-use')).find((entry) => entry?.id === entryId) || {};
      // Write recoverable intent first. A crash before the graph snapshot has
      // no dispatchable charge; retry reuses this identity and exact envelope.
      upsertDayUseChargeMarker(entryId, {
        state: 'pending',
        bookingId,
        bookingNumber: String(currentBooking?.booking_number || currentBooking?.booking_reference || bookingId),
        total: amount,
        guestName: String(dayUseEntry.guest_name || 'Walk-in'),
        date: String(dayUseEntry.date || ''),
        activityName: String(dayUseEntry.template_name || dayUseEntry.activity_type || 'Day Use'),
        previousPaymentMethod: String(dayUseEntry.payment_method || ''),
        queuedChargeId: chargeId,
        intent: chargeIntent
      });
      // Persist the complete operation graph in the main process as part of
      // the same offline writer call. Renderer disconnect/reconnect timing
      // cannot leave a posted booking charge without its entry-side update.
      queueRpcGraph([
        { table: 'add_booking_charge', data: chargeRpcData, meta: chargeQueueMeta },
        { table: 'update_pool_day_use', data: {
          payload: {
            id: entryId,
            lodge_id: state.lodgeId,
            idempotency_key: `dayuse-charge-apply:${entryId}`,
            expected_updated_at: null,
            payment_method: 'Charge to booking'
          }
        }, meta: {
          _queue_id: `dayuse-charge-apply-${entryId}`,
          _depends_on: `booking-charge-${chargeId}`
        } }
      ]);
      upsertDayUseChargeMarker(entryId, { state: 'queued', queuedChargeId: chargeId });
    } else {
      queueOperation('rpc', 'add_booking_charge', chargeRpcData, null, chargeQueueMeta);
    }
    // Cache projections follow the durable graph and never add a retry twice.
    const alreadyProjected = /** @type {BookingChargeExpectedDataReadView[]} */ (readCache('booking-charges'))
      .some((charge) => charge.id === chargeId || charge.source_reference === idempotencyKey);
    upsertCachedBookingCharge(queuedCharge);
    if (!alreadyProjected) patchCachedBookingFinancialEstimate(bookingId, {
      charges_total: Number(currentBooking?.charges_total || 0) + amount
    });
    return { success: true, id: chargeId, offline: true, queued: true };
  } catch (error) {
    recordCriticalError('booking.charge.add', error, {
      booking_id: bookingId,
      description: data?.description || '',
      amount: Number(data?.unit_price || 0) * Number(data?.quantity || 1)
    });
    throw error;
  }
}

/** @param {string} chargeId @param {string} [reason] */
export async function deleteBookingCharge(chargeId, reason = '') {
  try {
    const charge = await getBookingChargeById(chargeId).catch(() => null);
    if (!charge && !state.isOnline) throw new Error('Charge not found in offline cache');
    const currentBooking = charge?.booking_id ?
    (/** @type {BookingListExpectedData[]} */ (readCache('bookings'))).find((booking) => booking.id === charge.booking_id) || null :
    null;
    if (state.isOnline) {
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('delete_booking_charge', {
        p_charge_id: chargeId,
        p_lodge_id: state.lodgeId,
        p_reason: reason || null,
        p_expected_booking_updated_at: currentBooking?.updated_at || null
      });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not void booking charge');
      return { success: true, voided: !!result?.voided };
    }
    const amount = Number(charge?.amount ?? Number(charge?.quantity || 1) * Number(charge?.unit_price || 0));
    patchCachedBookingCharge(chargeId, {
      voided_at: new Date().toISOString(),
      void_reason: reason || null,
      _pending_sync: true,
      _sync_state: 'pending',
      _sync_error: null
    });
    if (currentBooking) {
      patchCachedBookingFinancialEstimate(charge.booking_id, {
        charges_total: Math.max(0, Number(currentBooking.charges_total || 0) - amount)
      });
    }
    queueOperation('rpc', 'delete_booking_charge', {
      p_charge_id: chargeId,
      p_lodge_id: state.lodgeId,
      p_reason: reason || null,
      p_expected_booking_updated_at: currentBooking?._pending_sync ? null : currentBooking?.updated_at || null
    }, null, {
      _queue_id: `booking-charge-void-${chargeId}`,
      ...(charge?._pending_sync ? { _depends_on: `booking-charge-${chargeId}` } : {}),
      ...(currentBooking?._pending_sync && !charge?._pending_sync ? { _depends_on: `booking-${charge.booking_id}` } : {})
    });
    return { success: true, voided: true, offline: true, queued: true };
  } catch (error) {
    recordCriticalError('booking.charge.delete', error, {
      charge_id: chargeId,
      reason: reason || null
    });
    throw error;
  }
}

export async function getRateOverrides() {
  if (state.isOnline) {
    const { data } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('room_rate_overrides').
    select('*').
    eq('lodge_id', state.lodgeId).
    order('start_date');
    return mergeRemoteRateOverridesWithLocal(data || []);
  }
  return readActiveRateOverrideCache();
}

/** @param {string} id */
export async function getRateOverrideById(id) {
  if (!id) return null;
  if (!state.isOnline) return getCachedRateOverrideById(id);
  const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
  from('room_rate_overrides').
  select('*').
  eq('lodge_id', state.lodgeId).
  eq('id', id).
  single();
  if (error) throw new Error(error.message);
  return data || null;
}

/** @param {RateOverrideMutationExpectedData} data */
export async function createRateOverride(data) {
  const id = data.id || randomUUID();
  const override = {
    id,
    lodge_id: state.lodgeId,
    room_id: data.room_id || null,
    name: data.name,
    start_date: data.start_date,
    end_date: data.end_date,
    rate_per_night: Number(data.rate_per_night)
  };
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_room_rate_override', { payload: override });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not create rate override');
    return { success: true, id: result?.id };
  }
  const offlineRow = {
    ...override,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    _pending_sync: true,
    _sync_state: 'pending',
    _sync_error: null
  };
  writeCache('room-rate-overrides', [offlineRow, .../** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides')).filter((row) => row?.id !== id)]);
  queueOperation('rpc', 'create_room_rate_override', { payload: override }, null, {
    _queue_id: `rate-override-${id}`
  });
  return { success: true, id, offline: true, queued: true };
}

/** @param {string} id @param {RateOverrideMutationExpectedData} data */
export async function updateRateOverride(id, data) {
  const update = {
    room_id: data.room_id || null,
    name: data.name,
    start_date: data.start_date,
    end_date: data.end_date,
    rate_per_night: Number(data.rate_per_night)
  };
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('update_room_rate_override', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      payload: update
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not update rate override');
    return { success: true };
  }
  const existing = getCachedRateOverrideById(id);
  if (!existing) return { success: false, error: 'Rate override not found in offline cache' };
  writeCache('room-rate-overrides', /** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides')).map((row) => row?.id === id ? {
    ...row,
    ...update,
    _pending_sync: true,
    _sync_state: 'pending',
    _sync_error: null,
    updated_at: new Date().toISOString()
  } : row));
  queueOperation('rpc', 'update_room_rate_override', {
    p_id: id,
    p_lodge_id: state.lodgeId,
    payload: update
  }, null, {
    _queue_id: `rate-override-update-${id}-${Date.now()}`,
    ...(existing?._pending_sync ? { _depends_on: `rate-override-${id}` } : {})
  });
  return { success: true, offline: true, queued: true };
}

/** @param {string} id */
export async function deleteRateOverride(id) {
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('delete_room_rate_override', {
      p_id: id,
      p_lodge_id: state.lodgeId
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not delete rate override');
    return { success: true };
  }
  const existing = getCachedRateOverrideById(id);
  if (!existing) return { success: false, error: 'Rate override not found in offline cache' };
  writeCache('room-rate-overrides', /** @type {RateOverrideExpectedDataReadView[]} */ (readCache('room-rate-overrides')).map((row) => row?.id === id ? {
    ...row,
    _deleted_offline: true,
    _pending_sync: true,
    _sync_state: 'pending',
    _sync_error: null,
    updated_at: new Date().toISOString()
  } : row));
  queueOperation('rpc', 'delete_room_rate_override', {
    p_id: id,
    p_lodge_id: state.lodgeId
  }, null, {
    _queue_id: `rate-override-delete-${id}-${Date.now()}`,
    ...(existing?._pending_sync ? { _depends_on: `rate-override-${id}` } : {})
  });
  return { success: true, offline: true, queued: true };
}

/** @param {string | null | undefined} roomId @param {string} checkIn @param {string} checkOut */
export async function getApplicableRate(roomId, checkIn, checkOut) {
  if (!state.isOnline) return findApplicableRateOverrideFromCache(roomId, checkIn, checkOut);
  try {
    const { data: overrides } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('room_rate_overrides').
    select('*').
    eq('lodge_id', state.lodgeId).
    lte('start_date', checkOut).
    gte('end_date', checkIn);
    if (!overrides || overrides.length === 0) return null;
    mergeRemoteRateOverridesWithLocal(overrides || []);
    const specific = overrides.find((o) => o.room_id === roomId);
    const global = overrides.find((o) => !o.room_id);
    const applicable = specific || global;
    return applicable ? { rate: applicable.rate_per_night, name: applicable.name } : null;
  } catch {
    return findApplicableRateOverrideFromCache(roomId, checkIn, checkOut);
  }
}

/** @param {string} roomId */
function getCachedActiveBookingForRoom(roomId) {
  if (!roomId) return null;
  const today = new Date().toISOString().split('T')[0];
  const cached = (/** @type {CachedActiveBookingReadExpectedData[]} */ (readCache('bookings')) || []).find((entry) =>
    entry?.lodge_id === state.lodgeId &&
    entry?.room_id === roomId &&
    ['confirmed', 'checked_in'].includes(String(entry?.status || '').toLowerCase()) &&
    entry?.check_in <= today &&
    entry?.check_out > today
  );
  if (!cached) return null;
  return {
    ...cached,
      customer_name: cached.customer_name || (/** @type {{name?: unknown}|null|undefined} */ (cached.customers))?.name || null
  };
}

/** @param {string} roomId */
export async function getActiveBookingForRoom(roomId) {
  if (!state.isOnline) return getCachedActiveBookingForRoom(roomId);
  const today = new Date().toISOString().split('T')[0];
  try {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('bookings').
    select('id, customer_id, customers(name)').
    eq('lodge_id', state.lodgeId).
    eq('room_id', roomId).
    in('status', ['confirmed', 'checked_in']).
    lte('check_in', today).
    gt('check_out', today).
    limit(1).
    maybeSingle();
    if (error) throw error;
    const bookingView = /** @type {ActiveBookingServerReadExpectedData|null} */ (data);
    return bookingView ?
    {
      ...bookingView,
      customer_name: bookingView.customer_name || (/** @type {{name?: unknown}|null|undefined} */ (bookingView.customers))?.name || null
    } :
    null;
  } catch {
    return getCachedActiveBookingForRoom(roomId);
  }
}

/**
 * Values sent by the existing Bookings reschedule form; the IPC boundary does not validate them.
 * @param {string} bookingId
 * @param {{newRoomId: string, newCheckIn: string, newCheckOut: string, reason: string, overpaymentAction?: string, allowTotalOverride?: boolean, overrideTotal?: unknown}} input
 */
export async function rescheduleBooking(bookingId, {
  newRoomId,
  newCheckIn,
  newCheckOut,
  reason,
  overpaymentAction = 'reject',
  allowTotalOverride = false,
  overrideTotal = null
}) {
  try {
    if (!bookingId) throw new Error('Booking ID is required');
    if (!newRoomId) throw new Error('New room is required');
    if (!newCheckIn || !newCheckOut) throw new Error('New check-in and check-out dates are required');
    if (!reason || !reason.trim()) throw new Error('A reason is required for rescheduling');
    if (newCheckOut <= newCheckIn) throw new Error('Check-out must be after check-in');
    if (!['reject', 'transfer_to_customer_credit'].includes(overpaymentAction)) {
      throw new Error('overpayment_action must be reject or transfer_to_customer_credit');
    }

    const currentBooking = (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).find((b) => b.id === bookingId) || null;
    const expectedUpdatedAt = currentBooking?.updated_at || null;

    const idempotencyKey = createOperationIdempotencyKey(`booking:reschedule:${bookingId}`, {
      new_room_id: newRoomId,
      new_check_in: newCheckIn,
      new_check_out: newCheckOut,
      reason: reason.trim(),
      overpayment_action: overpaymentAction,
      allow_total_override: Boolean(allowTotalOverride),
      override_total: allowTotalOverride ? overrideTotal : null,
      expected_updated_at: expectedUpdatedAt
    });

    if (state.isOnline) {
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('reschedule_accommodation_booking', {
        p_booking_id: bookingId,
        p_lodge_id: state.lodgeId,
        p_new_room_id: newRoomId,
        p_new_check_in: newCheckIn,
        p_new_check_out: newCheckOut,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
        p_overpayment_action: overpaymentAction,
        p_allow_total_override: allowTotalOverride,
        p_override_total: overrideTotal,
        p_expected_updated_at: expectedUpdatedAt,
        p_actor_id: state.currentUser?.id || null
      });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not reschedule booking');

      await refreshCache('bookings');
      const bk = (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).find((b) => b.id === bookingId);
      const _c = (/** @type {BookingCustomerCacheExpectedData[]} */ (readCache('customers'))).find((c) => c.id === bk?.customer_id);
      const _r = (/** @type {BookingRescheduleRoomExpectedData[]} */ (readCache('rooms'))).find((r) => r.id === newRoomId);
      logActivity(
        'booking_rescheduled',
        `Rescheduled · ${_c?.name || 'Guest'} · Room ${_r?.room_number || ''} · ${newCheckIn} → ${newCheckOut}`
      );
      createBackup();

      return {
        success: true,
        new_total: result.new_total,
        amount_paid: result.amount_paid,
        payment_status: result.payment_status,
        overpayment_transferred: result.overpayment_transferred,
        additional_due: result.additional_due,
        offline: false
      };
    } else {
      const cached = /** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'));
      const idx = cached.findIndex((b) => b.id === bookingId);
      if (idx < 0) throw new Error('Booking not found in local cache');

      const b = cached[idx];
      if (!['pending', 'confirmed'].includes(b.status)) {
        throw new Error(`Cannot reschedule a booking in status "${b.status}"`);
      }

      const room = (/** @type {BookingRescheduleRoomExpectedData[]} */ (readCache('rooms'))).find((r) => r.id === newRoomId);
      if (!room) throw new Error('Room not found');
      if (room.status === 'maintenance') throw new Error('Selected room is under maintenance');

      const conflict = (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).find((bk) =>
        bk.room_id === newRoomId &&
        bk.status !== 'cancelled' &&
        bk.id !== bookingId &&
        bk.check_in < newCheckOut &&
        bk.check_out > newCheckIn
      );
      if (conflict) throw new Error('Room is already booked for these dates');

      const eventConflict = (/** @type {BookingRescheduleCacheExpectedData[]} */ (readCache('bookings'))).find((bk) =>
        bk.is_exclusive_event &&
        bk.status !== 'cancelled' &&
        bk.check_in < newCheckOut &&
        bk.check_out > newCheckIn
      );
      if (eventConflict) throw new Error('The lodge is fully reserved for an exclusive event on these dates');

      const nights = Math.ceil((new Date(newCheckOut).getTime() - new Date(newCheckIn).getTime()) / (1000 * 60 * 60 * 24));
      // Priced family (campsite + tent) reprices via the campsite estimator;
      // room/unit kinds keep the nightly-rate path.
      const campsite = isCampsitePriced(room);
      let newTotal = campsite
        ? computeStayTotal(room, {
          nights,
          adults: Number(b.adults || 1),
          children: Number(b.children || 0),
          tents: Number(b.tents || b.tents_count || 0),
          vehicles: Number(b.vehicles || b.vehicles_count || 0)
        })
        : Number(room.rate_per_night || 0) * nights;
      const offlineOverride = await getApplicableRate(newRoomId, newCheckIn, newCheckOut);
      if (!campsite && offlineOverride && Number.isFinite(Number(offlineOverride.rate)) && Number(offlineOverride.rate) > 0) {
        newTotal = Number(offlineOverride.rate) * nights;
      }
      const currentFinancial = getBookingFinancialView(b);
      const amountPaid = currentFinancial.amountPaid;
      const chargesTotal = Number(b.charges_total) || 0;
      const newOwed = newTotal + chargesTotal;
      const overpayment = Math.max(0, amountPaid - newOwed);

      if (overpayment > 0 && overpaymentAction === 'reject') {
        throw new Error(`Reschedule creates an overpayment of ${overpayment.toFixed(2)}. Use transfer_to_customer_credit or cancel.`);
      }

      let finalPaid = amountPaid;
      if (overpayment > 0 && overpaymentAction === 'transfer_to_customer_credit') {
        finalPaid = Math.max(0, amountPaid - overpayment);
      }

      const paymentStatus = finalPaid >= newOwed && newOwed > 0 ? 'paid' : finalPaid > 0 ? 'partial' : 'unpaid';

      queueOperation('rpc', 'reschedule_accommodation_booking', {
        p_booking_id: bookingId,
        p_lodge_id: state.lodgeId,
        p_new_room_id: newRoomId,
        p_new_check_in: newCheckIn,
        p_new_check_out: newCheckOut,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
        p_overpayment_action: overpaymentAction,
        p_allow_total_override: allowTotalOverride,
        p_override_total: overrideTotal,
        p_expected_updated_at: expectedUpdatedAt,
        p_actor_id: state.currentUser?.id || null
      }, null, { _queue_id: `reschedule-${bookingId}` });

      cached[idx] = {
        ...b,
        room_id: newRoomId,
        check_in: newCheckIn,
        check_out: newCheckOut,
        _estimated_total_amount: newTotal,
        _estimated_amount_paid: finalPaid,
        _estimated_payment_status: paymentStatus,
        _pricing_estimate: true,
        _financial_estimate: true,
        _pending_sync: true,
        _sync_state: 'pending',
        updated_at: new Date().toISOString()
      };
      writeCache('bookings', cached);

      logActivity(
        'booking_rescheduled',
        `Rescheduled (offline) · Room ${room.room_number || ''} · ${newCheckIn} → ${newCheckOut}`
      );
      createBackup();

      return {
        success: true,
        new_total: newTotal,
        amount_paid: finalPaid,
        payment_status: paymentStatus,
        estimated: true,
        overpayment_transferred: overpayment,
        additional_due: Math.max(0, newOwed - finalPaid),
        offline: true,
        queued: true
      };
    }
  } catch (error) {
    recordCriticalError('booking.reschedule', error, {
      booking_id: bookingId,
      new_room_id: newRoomId,
      new_check_in: newCheckIn,
      new_check_out: newCheckOut
    });
    throw error;
  }
}

async function getNextBookingInvoiceNumber() {
  if (state.isOnline) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('get_next_invoice_number', { p_lodge_id: state.lodgeId });
    if (error) {
      if (!isMissingInvoiceNumberRpcError(error)) {
        throw new Error('Failed to generate invoice number: ' + error.message);
      }
      throw new Error('The atomic invoice-number service is unavailable. Refresh the server migration before creating a booking.');
    }
    return data;
  }
  // Offline: return null — server generates the real invoice number when the queued RPC fires.
  // Previously generated a provisional INV-YYYY-XXXX locally, but two offline devices could
  // produce the same number, causing a UNIQUE constraint failure on sync.
  return null;
}

export async function getBookingInvoices() {
  // The row list is produced by the booking reader and its existing local
  // merge; this expected-data view does not validate cached or RPC values.
  /**
   * The SQL booking table requires both stay dates; invoice_number is nullable
   * in that schema and offline values remain unvalidated expected data.
   * @typedef {BookingListExpectedData & {check_out: string, adults?: number | string | null, children?: number | string | null, _local_invoice_number?: string | null}} BookingInvoiceBookingExpectedData
   */
  const bookings = /** @type {(BookingInvoiceBookingExpectedData[] & ReadMetadataRows)} */ (await getAllBookings());
  let authoritative = state.isOnline && bookings?._complete === true;
  /** @type {BookingInvoiceRecord[]} */
  let invoiceRows = [];
  // Cache JSON is not validated by readCache. These expected-data views match
  // the explicit columns selected below and the offline producers above.
  let groupRows = /** @type {BookingInvoiceGroupCacheRow[]} */ (readCache('booking-invoice-groups') || []);
  let groupLineRows = /** @type {BookingInvoiceGroupLineCacheRow[]} */ (readCache('booking-invoice-group-lines') || []);
  // Event-linked room bookings and their event parents. These expected-data
  // rows let the customer-facing projection collapse child room invoices into
  // one event invoice without changing the operational room records.
  /** @type {{event_booking_id?: unknown, booking_id?: unknown}[]} */
  let eventRoomRows = /** @type {{event_booking_id?: unknown, booking_id?: unknown}[]} */ (readCache('event-booking-rooms') || []);
  /** @type {import('./bookingInvoiceModel.js').EventInvoiceParent[]} */
  let eventParentRows = /** @type {import('./bookingInvoiceModel.js').EventInvoiceParent[]} */ (readCache('conference-bookings') || []);
  if (state.isOnline) {
    /**
     * Paginate the selected invoice projections. Query/cache values remain
     * expected data and are narrowed at each table-specific consumer below.
     * @param {string} table
     * @param {string} select
     * @param {string} orderColumn
     * @param {boolean} [excludeUnlinkedInvoices]
     * @returns {Promise<{data: unknown[] | null, error: {message: string} | null}>}
     */
    const loadRows = async (table, select, orderColumn, excludeUnlinkedInvoices = false) => {
      /** @type {unknown[]} */
      const rows = [];
      for (let from = 0; from < 100000; from += 500) {
        let query = /** @type {import('@supabase/supabase-js').SupabaseClient} */ (state.supabase).from(table).select(select).eq('lodge_id', state.lodgeId);
        if (excludeUnlinkedInvoices) query = query.not('booking_id', 'is', null);
        const { data, error } = await query.order(orderColumn, { ascending: false }).range(from, from + 499);
        if (error) return { data: null, error };
        const page = /** @type {unknown[]} */ (data || []);
        rows.push(...page);
        if (page.length < 500) break;
      }
      return { data: rows, error: null };
    };

    let invoiceResult = await loadRows(
      'invoices',
      'id, booking_id, lodge_id, invoice_number, issued_at, due_date, notes, created_at',
      'issued_at',
      true
    );
    if (invoiceResult.error) {
      invoiceResult = await loadRows(
        'invoices',
        'id, booking_id, lodge_id, invoice_number, issued_at',
        'issued_at',
        true
      );
    }

    if (invoiceResult.error) {
      console.warn('getBookingInvoices using booking-only fallback:', invoiceResult.error.message);
      authoritative = false;
      invoiceRows = [];
    } else {
      // The query's explicit select list is the record producer; this is not
      // runtime validation of values returned by Supabase.
      invoiceRows = /** @type {BookingInvoiceRecord[]} */ (invoiceResult.data || []);
    }

    const [groupsResult, linesResult] = await Promise.all([
      loadRows('booking_invoice_groups', 'id, lodge_id, group_key, customer_id, invoice_number, issued_at, due_date, notes, created_at, updated_at', 'issued_at'),
      loadRows('booking_invoice_group_lines', 'group_id, booking_id, lodge_id, line_order, created_at', 'line_order')
    ]);
    if (groupsResult.error || linesResult.error) authoritative = false;
    if (!groupsResult.error && Array.isArray(groupsResult.data)) {
      groupRows = /** @type {BookingInvoiceGroupCacheRow[]} */ (groupsResult.data);
      writeCache('booking-invoice-groups', groupRows, { source: 'remote' });
    }
    if (!linesResult.error && Array.isArray(linesResult.data)) {
      groupLineRows = /** @type {BookingInvoiceGroupLineCacheRow[]} */ (linesResult.data);
      writeCache('booking-invoice-group-lines', groupLineRows, { source: 'remote' });
    }

    const [eventRoomResult, eventParentResult] = await Promise.all([
      loadRows('event_booking_rooms', 'event_booking_id, booking_id, lodge_id', 'created_at'),
      loadRows('conference_bookings', EVENT_BOOKING_CACHE_SELECT, 'booking_date')
    ]);
    if (eventRoomResult.error || eventParentResult.error) authoritative = false;
    if (!eventRoomResult.error && Array.isArray(eventRoomResult.data)) {
      eventRoomRows = /** @type {{event_booking_id?: unknown, booking_id?: unknown}[]} */ (eventRoomResult.data);
      writeCache('event-booking-rooms', eventRoomRows, { source: 'remote' });
    }
    if (!eventParentResult.error && Array.isArray(eventParentResult.data)) {
      eventParentRows = /** @type {import('./bookingInvoiceModel.js').EventInvoiceParent[]} */ (eventParentResult.data);
    }
  }

  const invoiceByBookingId = new Map(
    invoiceRows.
    filter((invoice) => invoice?.booking_id).
    map((invoice) => [invoice.booking_id, invoice])
  );

  const rows = bookings.
  map((booking) => {
    const invoice = invoiceByBookingId.get(booking.id);
    const invoice_number = invoice?.invoice_number || booking.invoice_number || booking._local_invoice_number || null;
    if (!invoice_number) return null;

    const total_amount = Number(booking.total_amount || 0);
    const amount_paid = Number(booking.amount_paid || 0);
    const charges_total = Number(booking.charges_total || 0); // || 0 guards against null on older rows
    const nights = Math.max(
      0,
      Math.ceil((new Date(booking.check_out).getTime() - new Date(booking.check_in).getTime()) / (1000 * 60 * 60 * 24))
    );

    return {
      ...booking,
      booking_id: booking.id,
      invoice_id: invoice?.id || null,
      invoice_number,
      issued_at: invoice?.issued_at || booking.created_at || null,
      due_date: invoice?.due_date || booking.check_in || null,
      invoice_notes: invoice?.notes || '',
      total_amount,
      amount_paid,
      charges_total,
      balance_due: Math.max(0, total_amount + charges_total - amount_paid),
      nights,
      ...(booking.is_exclusive_event ? {
        _event_group: true,
        room_count: parseEventRoomCount(booking.notes) || 1,
        room_type: 'Full Lodge',
        room_number: 'Full Lodge',
        display_notes: stripEventMetadata(booking.notes)
      } : {})
    };
  }).
  filter(Boolean);
  // The mapper above emits only a row object or null, so Boolean removes the
  // null sentinel here while retaining the original runtime predicate.
  const nonNullRows = /** @type {Array<NonNullable<(typeof rows)[number]>>} */ (rows);

  const regularRows = nonNullRows.filter((row) => !row.is_exclusive_event);
  const eventRows = nonNullRows.filter((row) => row.is_exclusive_event);

  // Event-linked room bookings: authoritative link table first, then the
  // persisted [EVENT:<id>] note that create_event_booking writes as a fallback
  // for historical records whose link row was never backfilled.
  const linkedEventIdByBookingId = new Map();
  for (const link of eventRoomRows || []) {
    const bookingId = String(link?.booking_id || '');
    const eventId = String(link?.event_booking_id || '');
    if (bookingId && eventId) linkedEventIdByBookingId.set(bookingId, eventId);
  }
  for (const row of regularRows) {
    const bookingId = String(row.booking_id || '');
    if (!bookingId || linkedEventIdByBookingId.has(bookingId)) continue;
    const match = String(row.notes || '').match(/\[EVENT:([0-9a-fA-F-]{36})\]/);
    if (match) linkedEventIdByBookingId.set(bookingId, match[1]);
  }
  const eventParentById = new Map((eventParentRows || []).
    filter((event) => event?.id).
    map((event) => [String(event.id), event]));
  const groupByEventId = new Map();
  for (const group of groupRows || []) {
    const eventId = String(group?.event_booking_id || '') || String(group?.group_key || '').match(/^(?:event:|evt-)([0-9a-fA-F-]{36})$/)?.[1];
    if (eventId) groupByEventId.set(eventId, group);
  }
  const customerNameById = new Map((/** @type {{id?: unknown, name?: unknown}[]} */ (readCache('customers') || [])).
    filter((customer) => customer?.id).
    map((customer) => [String(customer.id), customer.name]));

  /** @type {Map<string, {event: import('./bookingInvoiceModel.js').EventInvoiceParent, rows: import('./bookingInvoiceModel.js').EventRoomInvoiceLine[]}>} */
  const linkedEventBuckets = new Map();
  const plainRegularRows = [];
  for (const row of regularRows) {
    const eventId = linkedEventIdByBookingId.get(String(row.booking_id || ''));
    const event = eventId ? eventParentById.get(eventId) : null;
    if (!eventId || !event) {
      // Never hide a room invoice just because its event link is missing.
      plainRegularRows.push(row);
      continue;
    }
    let bucket = linkedEventBuckets.get(eventId);
    if (!bucket) {
      bucket = { event, rows: [] };
      linkedEventBuckets.set(eventId, bucket);
    }
    bucket.rows.push(row);
  }
  const linkedEventInvoices = [];
  for (const [eventId, bucket] of linkedEventBuckets) {
    const group = groupByEventId.get(eventId);
    const roomRows = bucket.rows;
    const customerName = bucket.event.customer_id
      ? customerNameById.get(String(bucket.event.customer_id))
      : null;
    const consolidated = /** @type {ReturnType<typeof summarizeEventInvoiceGroup> & {accommodation_group_id?: string, event_parent_status?: string|null}} */ (summarizeEventInvoiceGroup({
      event: { ...bucket.event, customer_name: cleanDisplayText(customerName) || null },
      roomRows,
      groupInvoiceNumber: group?.invoice_number || roomRows[0]?.invoice_number || null,
      groupIssuedAt: group?.issued_at || roomRows[0]?.issued_at || null,
      groupDueDate: group?.due_date || roomRows[0]?.due_date || null,
      groupNotes: group?.notes || ''
    }));
    consolidated.accommodation_group_id = group?.id || undefined;
    const roomStatuses = roomRows.map((row) => String(row.status || '').toLowerCase());
    consolidated.status = roomStatuses.every((status) => status === 'cancelled')
      ? 'cancelled'
      : roomStatuses.some((status) => status === 'checked_in')
        ? 'checked_in'
        : roomStatuses.length > 0 && roomStatuses.every((status) => status === 'checked_out')
          ? 'checked_out'
          : 'confirmed';
    consolidated.event_parent_status = bucket.event.status || null;
    if (!consolidated.customer_name) {
      // Preserve unresolved identity visibly; BookingInvoices renders an
      // actionable state instead of a fabricated walk-in name.
      consolidated.customer_name = '';
    }
    linkedEventInvoices.push(consolidated);
  }

  // Cache IDs are not validated; retain the original Map lookup semantics for
  // every runtime key, including null and other malformed values.
  const groupById = new Map((groupRows || []).map((group) =>
    /** @type {readonly [unknown, BookingInvoiceGroupCacheRow]} */ ([group.id, group])
  ));
  const groupIdByBookingId = new Map(
    (groupLineRows || []).
    filter((line) => line?.booking_id && line?.group_id).
    map((line) => [line.booking_id, line.group_id])
  );
  const accommodationGroups = new Map();
  const ungroupedRegularRows = [];
  for (const row of plainRegularRows) {
    const groupId = groupIdByBookingId.get(row.booking_id) || (parseAccommodationGroupId(row.notes) ? `local-${parseAccommodationGroupId(row.notes)}` : null);
    const group = groupById.get(groupId) || groupRows.find((entry) => entry?.group_key && entry.group_key === parseAccommodationGroupId(row.notes));
    if (!group) {
      ungroupedRegularRows.push(row);
      continue;
    }
    if (!accommodationGroups.has(group.id)) {
      accommodationGroups.set(group.id, {
        ...row,
        _accommodation_group: true,
        accommodation_group_id: group.id,
        accommodation_group_key: group.group_key,
        booking_id: row.booking_id,
        invoice_id: group.id,
        invoice_number: group.invoice_number,
        issued_at: group.issued_at || row.issued_at,
        due_date: group.due_date || row.due_date,
        invoice_notes: group.notes || row.invoice_notes || '',
        room_count: 0,
        room_number: 'Multiple Rooms',
        room_type: 'Accommodation Group',
        display_notes: stripAccommodationGroupMetadata(row.notes),
        total_amount: 0,
        amount_paid: 0,
        charges_total: 0,
        balance_due: 0,
        _booking_ids: [],
        _room_lines: []
      });
    }
    const grouped = accommodationGroups.get(group.id);
    grouped._booking_ids.push(row.booking_id);
    grouped._room_lines.push({
      booking_id: row.booking_id,
      room_id: row.room_id,
      room_number: row.room_number,
      room_type: row.room_type,
      check_in: row.check_in,
      check_out: row.check_out,
      nights: row.nights,
      adults: row.adults,
      children: row.children,
      total_amount: row.total_amount,
      amount_paid: row.amount_paid,
      balance_due: row.balance_due,
      status: row.status,
      payment_status: row.payment_status
    });
    grouped.room_count = grouped._room_lines.length;
    grouped.total_amount += Number(row.total_amount || 0);
    grouped.amount_paid += Number(row.amount_paid || 0);
    grouped.charges_total += Number(row.charges_total || 0);
    grouped.balance_due = Math.max(0, grouped.total_amount + grouped.charges_total - grouped.amount_paid);
    grouped.payment_status = calculateBookingPaymentStatus(grouped.total_amount + grouped.charges_total, grouped.amount_paid);
  }

  const eventGroups = new Map();
  for (const row of eventRows) {
    const groupId = String(row.notes || '').match(/\[GROUP:([^\]]+)\]/)?.[1] || row.booking_id;
    const parentEventId = String(groupId).match(/^(?:event:|evt-)([0-9a-fA-F-]{36})$/)?.[1] || null;
    const parentEvent = parentEventId ? eventParentById.get(parentEventId) : null;
    if (!eventGroups.has(groupId)) {
      eventGroups.set(groupId, {
        ...row,
        _event_group: true,
        event_id: parentEventId,
        event_name: parentEvent?.event_name || null,
        customer_id: row.customer_id || parentEvent?.customer_id || null,
        customer_name: resolveCustomerDisplayName({
          customerName: row.customer_name || (parentEvent?.customer_id ? customerNameById.get(String(parentEvent.customer_id)) : null),
          snapshotName: row.customer_name,
          eventName: parentEvent?.client_name
        }),
        total_amount: Number(row.total_amount || 0) + Number(parentEvent?.total_amount || 0),
        amount_paid: Number(row.amount_paid || 0) + Number(parentEvent?.amount_paid || 0),
        event_group_id: groupId,
        room_type: 'Full Lodge',
        room_count: parseEventRoomCount(row.notes) || 0,
        room_number: 'Full Lodge',
        display_notes: stripEventMetadata(row.notes),
        reconciliation_required: (
          Number(row.amount_paid || 0) > 0 && Number(parentEvent?.amount_paid || 0) > 0
        ) || (
          Number(parentEvent?.amount_paid || 0) > 0 && Number(parentEvent?.total_amount || 0) <= 0
        ),
        _booking_ids: [],
        _event_booking_ids: parentEventId ? [parentEventId] : []
      });
    }
    const grouped = eventGroups.get(groupId);
    grouped._booking_ids.push(row.booking_id);
    grouped.room_count = Math.max(Number(grouped.room_count || 0), parseEventRoomCount(row.notes) || 0, grouped._event_booking_ids.length);
    if (row.booking_id !== grouped.booking_id) {
      grouped.total_amount += Number(row.total_amount || 0);
      grouped.amount_paid += Number(row.amount_paid || 0);
      grouped.charges_total += Number(row.charges_total || 0);
      grouped.balance_due = Math.max(0, grouped.total_amount + grouped.charges_total - grouped.amount_paid);
    }
    if (grouped.reconciliation_required) {
      grouped.balance_due = null;
      grouped.payment_status = 'reconciliation_required';
      grouped.total_is_estimate = true;
    }
  }

  return withReadMetadata(
    [...ungroupedRegularRows, ...accommodationGroups.values(), ...linkedEventInvoices, ...eventGroups.values()].
    sort((a, b) => {
    const left = String(a.issued_at || a.created_at || a.check_in || '');
    const right = String(b.issued_at || b.created_at || b.check_in || '');
    return right.localeCompare(left);
    }),
    authoritative ? 'server' : 'cache',
    authoritative
  );
}

async function getNextQuotationNumber() {
  const year = new Date().getFullYear();
  const prefix = `Q-${year}-`;
  let nums = [];
  if (state.isOnline) {
    const { data } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('quotations').
    select('quotation_number').
    eq('lodge_id', state.lodgeId).
    like('quotation_number', `${prefix}%`);
    nums = (data || []).
    map((r) => parseInt((r.quotation_number || '').replace(prefix, ''), 10)).
    filter((n) => !isNaN(n));
  } else {
    nums = /** @type {QuotationExpectedData[]} */ (readCache('quotations')).
    filter((q) => (q.quotation_number || '').startsWith(prefix)).
    // The preceding filter excludes absent/empty numbers before this existing replace call.
    map((q) => parseInt((/** @type {string} */ (q.quotation_number)).replace(prefix, ''), 10)).
    filter((n) => !isNaN(n));
  }
  const next = nums.length > 0 ? Math.max(...nums) + 1 : 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
}

/** @param {unknown} currentNumber */
function getNextQuotationNumberAfter(currentNumber) {
  const match = String(currentNumber || '').match(/^(Q-\d{4}-)(\d+)$/);
  if (!match) return getNextQuotationNumber();
  const [, prefix, seq] = match;
  return `${prefix}${String(Number(seq) + 1).padStart(seq.length, '0')}`;
}

function isQuotationNumberConflict(message = '') {
  return /quotations_lodge_id_quotation_number_key|duplicate key value/i.test(String(message));
}

/** @param {{quotation_type?: unknown} | null | undefined} [quotation] */
function isExclusiveEventQuotation(quotation = {}) {
  return quotation?.quotation_type === 'exclusive_event';
}

/** @param {unknown} value @returns {Array<{room_id: string, room_name: string, adults: number, children: number, tents: number, vehicles: number, amount: number}>} */
function normalizeQuotationAccommodationLines(value = []) {
  const rawLines = Array.isArray(value) ? value : [];
  return rawLines.
  map((line) => ({
    room_id: String(line?.room_id || '').trim(),
    room_name: String(line?.room_name || '').trim(),
    adults: Math.max(1, Number(line?.adults || 1)),
    children: Math.max(0, Number(line?.children || 0)),
    // Campsite occupancy carry: tents/vehicles persist on quotation lines so
    // multi-room conversion can route sites through the campsite contract.
    // Room lines and legacy quotations without these keys default to 0.
    tents: Math.max(0, Number(line?.tents || 0)),
    vehicles: Math.max(0, Number(line?.vehicles || 0)),
    amount: Math.max(0, Number(line?.amount || line?.total_amount || 0))
  })).
  filter((line) => line.room_id);
}

/** @param {string|null|undefined} checkIn @param {string|null|undefined} checkOut */
function getQuotationNights(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const start = new Date(checkIn).getTime();
  const end = new Date(checkOut).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.ceil((end - start) / (1000 * 60 * 60 * 24));
}

/** @param {unknown} value @param {unknown} [fallback] */
function normalizeQuotationCurrency(value, fallback = 'BWP') {
  const candidate = String(value || '').trim();
  if (candidate && candidate.length <= 8 && !/\d/.test(candidate)) return candidate;
  const safeFallback = String(fallback || 'BWP').trim();
  return safeFallback && safeFallback.length <= 8 && !/\d/.test(safeFallback) ? safeFallback : 'BWP';
}

/** @param {{id: unknown, event_name?: unknown, customer_name?: unknown, notes?: unknown}} quotation @param {number} roomCount */
function buildQuotationEventNotes(quotation, roomCount) {
  const groupId = `evt-quotation-${quotation.id}`;
  const notes = [
  `[GROUP:${groupId}][ROOMS:${roomCount}]`,
  `Event: ${quotation.event_name || quotation.customer_name || 'Exclusive event'}`,
  String(quotation.notes || '').trim()].
  filter(Boolean);
  return notes.join('\n');
}

/** @param {QuotationRecordInputExpectedData} data @param {QuotationRecordOverridesExpectedData} [overrides] */
function buildQuotationRecord(data, overrides = {}) {
  const customers = /** @type {QuotationCustomerExpectedData[]} */ (readCache('customers'));
  const customer = customers.find((c) => c.id === data.customer_id);
  const quotationType = data.quotation_type === 'exclusive_event' ? 'exclusive_event' : 'room';
  const isEvent = quotationType === 'exclusive_event';
  const room = !isEvent && data.room_id ?
  /** @type {QuotationRoomExpectedData[]} */ (readCache('rooms')).find((r) => r.id === data.room_id) : null;

  const eventDailyRate = isEvent ? Number(data.event_daily_rate || 0) : null;
  const eventTotal = isEvent ? /** @type {number} */ (eventDailyRate) * getQuotationNights(data.check_in, data.check_out) : null;
  const accommodationLines = isEvent ? [] : normalizeQuotationAccommodationLines(data.accommodation_lines);
  const linesTotal = accommodationLines.reduce((sum, line) => sum + Number(line.amount || 0), 0);
  const subtotal = isEvent ? /** @type {number} */ (eventTotal) : (linesTotal > 0 ? linesTotal : Number(data.subtotal ?? 0));
  const tax_amount = isEvent ? 0 : Number(calcTax(subtotal, data.tax_rate ?? 0));
  const total_amount = subtotal + tax_amount;

  return {
    id: overrides.id || randomUUID(),
    quotation_number: overrides.quotation_number,
    lodge_id: state.lodgeId,
    customer_id: data.customer_id,
    customer_name: data.customer_name || customer?.name || '',
    customer_phone: data.customer_phone || customer?.phone || '',
    quotation_type: quotationType,
    event_name: isEvent ? String(data.event_name || '').trim() : null,
    event_daily_rate: eventDailyRate,
    room_id: isEvent ? null : data.room_id || null,
    room_name: isEvent ? 'Full Lodge' : data.room_name || (room ? `Room ${room.room_number}` : ''),
    accommodation_lines: isEvent ? null : accommodationLines,
    check_in: data.check_in || null,
    check_out: data.check_out || null,
    adults: isEvent ? 1 : Number(data.adults) || 1,
    children: isEvent ? 0 : Number(data.children) || 0,
    subtotal,
    tax_amount,
    total_amount,
    currency: normalizeQuotationCurrency(data.currency),
    notes: data.notes || '',
    status: 'draft',
    valid_until: data.valid_until || null,
    parent_quotation_id: data.parent_quotation_id || null,
    created_by: state.currentUser?.id || null,
    created_at: overrides.created_at || new Date().toISOString(),
    updated_at: overrides.updated_at || new Date().toISOString()
  };
}

/**
 * @param {QuotationExpectedData} q Expected row from the quotation query/cache; not runtime-validated here.
 * @param {{customer?: QuotationCustomerExpectedData | null | undefined, room?: QuotationRoomExpectedData | null | undefined, convertedBookingId?: string | null | undefined, todayStr?: string | null | undefined, status?: string | null | undefined}} [options]
 */
function normalizeQuotationForDisplay(q, { customer = null, room = null, convertedBookingId = null, todayStr = null } = {}) {
  if (!q || typeof q !== 'object') return q;
  const quotationType = q.quotation_type === 'exclusive_event' ? 'exclusive_event' : 'room';
  const isEvent = quotationType === 'exclusive_event';
  const subtotal = Number(q.subtotal ?? 0);
  const taxAmount = Number(q.tax_amount ?? calcTax(subtotal, q.tax_rate ?? 0));
  const totalAmount = Number(q.total_amount ?? subtotal + taxAmount);
  const roomNumber = room?.room_number || q.room_number || '';
  const normalizedConvertedBookingId = q.converted_booking_id || convertedBookingId || null;
  const accommodationLines = isEvent ? [] : normalizeQuotationAccommodationLines(q.accommodation_lines);
  const baseStatus = normalizedConvertedBookingId ? 'converted' : q.status || 'draft';
  const status = todayStr && q.valid_until && q.valid_until < todayStr && ['draft', 'sent', 'accepted'].includes(baseStatus) ?
  'expired' :
  baseStatus;

  return {
    ...q,
    converted_booking_id: normalizedConvertedBookingId,
    status,
    quotation_number: q.quotation_number || 'Unnumbered',
    customer_name: q.customer_name || customer?.name || 'Unknown guest',
    customer_phone: q.customer_phone || customer?.phone || '',
    customer_email: q.customer_email || q.customers?.email || customer?.email || '',
    quotation_type: quotationType,
    event_name: isEvent ? q.event_name || q.customer_name || 'Exclusive event' : null,
    event_daily_rate: isEvent ? Number(q.event_daily_rate || 0) : null,
    room_name: isEvent ? 'Full Lodge' : q.room_name || (roomNumber ? `Room ${roomNumber}` : ''),
    accommodation_lines: isEvent ? [] : accommodationLines,
    check_in: q.check_in || null,
    check_out: q.check_out || null,
    adults: Number(q.adults) || 1,
    children: Number(q.children) || 0,
    subtotal,
    tax_amount: taxAmount,
    total_amount: totalAmount,
    currency: normalizeQuotationCurrency(q.currency),
    notes: q.notes || '',
    valid_until: q.valid_until || null,
    created_at: q.created_at || q.updated_at || new Date(0).toISOString(),
    updated_at: q.updated_at || q.created_at || new Date(0).toISOString()
  };
}

export async function getAllQuotations() {
  const cachedQuotations = /** @type {QuotationExpectedData[]} */ (readCache('quotations'));
  if (state.isOnline) {
    /** @type {QuotationBookingLinkExpectedData[]} */
    let linkedBookings = [];
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('quotations').
    select('*').
    eq('lodge_id', state.lodgeId).
    order('created_at', { ascending: false });
    if (error) {
      if (cachedQuotations.length > 0) {
        console.warn('getAllQuotations falling back to cache:', error.message);
        return cachedQuotations;
      }
      throw new Error(error.message);
    }

    const customers = /** @type {QuotationCustomerExpectedData[]} */ (readCache('customers'));
    const rooms = /** @type {QuotationRoomExpectedData[]} */ (readCache('rooms'));
    const liveRows = /** @type {QuotationExpectedData[]} */ ((data || []).length === 0 && cachedQuotations.length > 0 ?
    cachedQuotations :
    data || []);
    try {
      const bookingsResult = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
      from('bookings').
      select('id, quotation_id').
      eq('lodge_id', state.lodgeId).
      not('quotation_id', 'is', null);
      linkedBookings = /** @type {QuotationBookingLinkExpectedData[]} */ (bookingsResult?.data || []);
    } catch {
      linkedBookings = [];
    }
    const convertedIds = new Map(
      (linkedBookings || []).filter((booking) => booking?.quotation_id).map((booking) => [booking.quotation_id, booking.id])
    );
    const todayStr = new Date().toISOString().split('T')[0];
    const mapped = liveRows.map((q) => {
      const customer = customers.find((c) => c.id === q.customer_id);
      const room = rooms.find((r) => r.id === q.room_id);
      const convertedBookingId = q.converted_booking_id || convertedIds.get(q.id) || null;
      return normalizeQuotationForDisplay(q, { customer, room, convertedBookingId, todayStr });
    });
    writeCache('quotations', mapped);
    return mapped;
  }
  const quotations = cachedQuotations;
  const customers = /** @type {QuotationCustomerExpectedData[]} */ (readCache('customers'));
  const rooms = /** @type {QuotationRoomExpectedData[]} */ (readCache('rooms'));
  const bookings = /** @type {QuotationBookingLinkExpectedData[]} */ (readCache('bookings'));
  const convertedIds = new Map(
    (bookings || []).filter((booking) => booking?.quotation_id).map((booking) => [booking.quotation_id, booking.id])
  );
  const todayStr = new Date().toISOString().split('T')[0];
  return quotations.
  map((q) => {
    const customer = customers.find((c) => c.id === q.customer_id);
    const room = rooms.find((r) => r.id === q.room_id);
    // Auto-expire offline (UI-only; DB will be corrected when back online)
    const convertedBookingId = q.converted_booking_id || convertedIds.get(q.id) || null;
    const baseStatus = convertedBookingId ? 'converted' : q.status;
    // The cached status may be nullish; widening this literal's read type
    // keeps includes()'s existing false result for nonmatching values.
    const status = q.valid_until && q.valid_until < todayStr && /** @type {Array<string | null | undefined>} */ (['draft', 'sent', 'accepted']).includes(baseStatus) ?
    'expired' :
    baseStatus;
    return normalizeQuotationForDisplay(q, { customer, room, convertedBookingId, todayStr, status });
  }).
  sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

/** @param {number | string | null | undefined} subtotal @param {number | string | null | undefined} [rate] */
function calcTax(subtotal, rate = 0) {
  return Math.round(Number(subtotal || 0) * Number(rate || 0)) / 100;
}

/** @param {QuotationRecordInputExpectedData & {status?: string|null, converted_booking_id?: string|null, adults?: number|string|null, children?: number|string|null, tax_rate?: number|string|null}} data */
export async function createQuotation(data) {
  if (state.isOnline) {
    let quotation_number = await getNextQuotationNumber();
    let lastError = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const record = buildQuotationRecord(data, {
        id: randomUUID(),
        quotation_number
      });
      const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('create_quotation', { payload: record });
      const failureMessage = error?.message || result?.error || '';

      if (!error && result?.success) {
        // This unvalidated cache filter reads only the quotation identity.
        writeCache('quotations', [record, .../** @type {{id: string}[]} */ (readCache('quotations')).filter((q) => q.id !== record.id)]);
        await refreshCache('quotations');
        logActivity('quotation_created', `Quotation ${quotation_number} created for ${record.customer_name}`);
        return { id: record.id, quotation_number };
      }

      lastError = new Error(failureMessage || 'Could not create quotation');
      if (!isQuotationNumberConflict(failureMessage) || attempt === 4) {
        throw lastError;
      }

      // The number starts in Q-YYYY-NNNN form and this helper advances that
      // matched path synchronously; keep its malformed-input async fallback intact.
      quotation_number = /** @type {string} */ (getNextQuotationNumberAfter(quotation_number));
    }

    throw lastError || new Error('Could not create quotation');
  } else {
    const quotation_number = await getNextQuotationNumber();
    const record = buildQuotationRecord(data, { quotation_number });
    const offlineRecord = {
      ...record,
      _pending_sync: true,
      _sync_state: 'pending',
      _sync_error: null
    };
    // Expected local cache row shape; readCache returns unknown and does not validate it.
    const cached = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations'));
    cached.unshift(offlineRecord);
    writeCache('quotations', cached);
    queueOperation('rpc', 'create_quotation', { payload: record }, null, {
      _queue_id: `quotation-${record.id}`
    });
    logActivity('quotation_created', `Quotation ${quotation_number} created for ${record.customer_name}`);
    return { id: record.id, quotation_number };
  }
}

/**
 * @param {string} id
 * @param {QuotationExpectedData} data Expected form update payload; IPC data is not runtime-validated here.
 */
export async function updateQuotation(id, data) {
  // Determine if financial fields are locked (sent/accepted/converted)
  const LOCKED_STATUSES = ['sent', 'accepted', 'converted'];
  const cachedQuotations = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations'));
  const current = cachedQuotations.find((q) => q.id === id);

  // When online, verify lock status from server — cache may be stale
  let isLocked = current && /** @type {Array<string | null | undefined>} */ (LOCKED_STATUSES).includes(current.status);
  if (state.isOnline) {
    const { data: live } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('quotations').select('status').eq('id', id).eq('lodge_id', state.lodgeId).single();
    if (live) isLocked = LOCKED_STATUSES.includes(live.status);
  }

  const quotationType = data.quotation_type === 'exclusive_event' ? 'exclusive_event' : 'room';
  const isEvent = quotationType === 'exclusive_event';
  const eventDailyRate = isEvent ? Number(data.event_daily_rate || 0) : null;
  const accommodationLines = isEvent ? [] : normalizeQuotationAccommodationLines(data.accommodation_lines);
  const linesTotal = accommodationLines.reduce((sum, line) => sum + Number(line.amount || 0), 0);
  const subtotal = isEvent ?
  /** @type {number} */ (eventDailyRate) * getQuotationNights(data.check_in, data.check_out) :
  (linesTotal > 0 ? linesTotal : Number(data.subtotal ?? 0));
  const tax_amount = isEvent ? 0 : Number(calcTax(subtotal, data.tax_rate ?? 0));
  const total_amount = subtotal + tax_amount;

  // Full update object
  const update = {
    customer_name: data.customer_name,
    customer_phone: data.customer_phone || '',
    currency: data.currency || 'BWP',
    notes: data.notes || '',
    status: data.status,
    converted_booking_id: data.converted_booking_id || null,
    valid_until: data.valid_until || null,
    updated_at: new Date().toISOString()
  };

  // Financial + date fields — only allowed when not locked
  if (!isLocked) {
    Object.assign(update, {
      customer_id: data.customer_id,
      quotation_type: quotationType,
      event_name: isEvent ? String(data.event_name || '').trim() : null,
      event_daily_rate: eventDailyRate,
      room_id: isEvent ? null : data.room_id || null,
      room_name: isEvent ? 'Full Lodge' : data.room_name || '',
      accommodation_lines: isEvent ? null : accommodationLines,
      check_in: data.check_in || null,
      check_out: data.check_out || null,
      adults: isEvent ? 1 : Number(data.adults) || 1,
      children: isEvent ? 0 : Number(data.children) || 0,
      subtotal,
      tax_amount,
      total_amount
    });
  }

  const expectedUpdatedAt = current?.updated_at || null;

  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('update_quotation', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      payload: update,
      p_expected_updated_at: expectedUpdatedAt
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not update quotation');
    const cached = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations'));
    const idx = cached.findIndex((q) => q.id === id);
    if (idx >= 0) {
      cached[idx] = { ...cached[idx], ...update };
      writeCache('quotations', cached);
    }
    await refreshCache('quotations');
  } else {
    const cached = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations'));
    const idx = cached.findIndex((q) => q.id === id);
    if (idx >= 0) cached[idx] = { ...cached[idx], ...update };
    writeCache('quotations', cached);
    const dependsOn = current?._pending_sync ? `quotation-${id}` : null;
    queueOperation('rpc', 'update_quotation', {
      p_id: id,
      p_lodge_id: state.lodgeId,
      payload: update,
      p_expected_updated_at: expectedUpdatedAt
    }, null, dependsOn ? { _depends_on: dependsOn } : {});
  }

  logActivity('quotation_updated', `Quotation ${id} updated — status: ${data.status}`);
}

/** @param {string} id */
export async function markQuotationSent(id) {
  const update = { status: 'sent', updated_at: new Date().toISOString() };
  if (state.isOnline) {
    const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('mark_quotation_sent', {
      p_id: id,
      p_lodge_id: state.lodgeId
    });
    if (error) throw new Error(error.message);
    if (!result?.success) throw new Error(result?.error || 'Could not mark quotation as sent');
  } else {
    const cached = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations'));
    const idx = cached.findIndex((q) => q.id === id);
    if (idx >= 0 && cached[idx].status === 'draft') {
      cached[idx] = { ...cached[idx], ...update };
      writeCache('quotations', cached);
      const dependsOn = cached[idx]?._pending_sync ? `quotation-${id}` : null;
      queueOperation('rpc', 'mark_quotation_sent', {
        p_id: id,
        p_lodge_id: state.lodgeId
      }, null, {
        _queue_id: `quotation-sent-${id}`,
        ...(dependsOn ? { _depends_on: dependsOn } : {})
      });
    }
  }
}

/** @param {string} id */
export async function duplicateQuotation(id) {
  const source = state.isOnline ?
  (await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).from('quotations').select('*').eq('id', id).eq('lodge_id', state.lodgeId).single()).data :
  /** @type {QuotationExpectedData[]} */ (readCache('quotations')).find((q) => q.id === id);
  if (!source) throw new Error('Quotation not found');

  return createQuotation({
    customer_id: source.customer_id,
    customer_name: source.customer_name,
    customer_phone: source.customer_phone,
    quotation_type: source.quotation_type || 'room',
    event_name: source.event_name,
    event_daily_rate: source.event_daily_rate,
    room_id: source.room_id,
    room_name: source.room_name,
    accommodation_lines: source.accommodation_lines || [],
    check_in: source.check_in,
    check_out: source.check_out,
    adults: source.adults,
    children: source.children,
    subtotal: source.subtotal || source.total_amount,
    tax_amount: source.tax_amount || 0,
    currency: source.currency,
    notes: source.notes,
    valid_until: source.valid_until,
    parent_quotation_id: source.parent_quotation_id || source.id // chain to root
  });
}

/** @param {string} id */
export async function getQuotationById(id) {
  if (!id) return null;
  if (state.isOnline) {
    const { data, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).
    from('quotations').
    select('*').
    eq('lodge_id', state.lodgeId).
    eq('id', id).
    single();
    if (error) throw new Error(error.message);
    return data || null;
  }
  const cachedQuotations = /** @type {QuotationExpectedData[]} */ (readCache('quotations'));
  return cachedQuotations.find((quotation) => quotation.id === id) || null;
}

/** @param {string} quotationId @param {number|string} [depositAmount] @param {string} [paymentMethod] */
export async function convertQuotationToBooking(quotationId, depositAmount = 0, paymentMethod = 'cash') {
  const deposit = Number(depositAmount) || 0;
  const method = paymentMethod || 'cash';
  /** @param {MultiRoomQuotationConversionExpectedData | null} quotation */
  const convertMultiRoomQuotation = async (quotation) => {
    if (!quotation) throw new Error('Quotation not found');
    const lines = normalizeQuotationAccommodationLines(quotation.accommodation_lines);
    if (isExclusiveEventQuotation(quotation) || lines.length < 2) return null;
    if (!quotation.customer_id) throw new Error('Customer is required before converting a multi-room quotation.');
    const mayBeOnlineReplay = state.isOnline && (quotation.status === 'converted' || Boolean(quotation.converted_booking_id));
    if (!['sent', 'accepted'].includes(quotation.status) && !mayBeOnlineReplay) {
      throw new Error('Quotation must be sent or accepted before conversion.');
    }
    const result = await createMultiRoomBooking({
      customer_id: quotation.customer_id,
      check_in: quotation.check_in,
      check_out: quotation.check_out,
      rooms: lines.map((line) => ({
        room_id: line.room_id,
        adults: line.adults,
        children: line.children,
        // Campsite lines carry tents/vehicles into the per-line campsite
        // contract; createMultiRoomBooking zeroes them for non-campsite units.
        tents: Math.max(0, Number(line?.tents || 0)),
        vehicles: Math.max(0, Number(line?.vehicles || 0))
      })),
      deposit_amount: deposit,
      payment_method: method,
      notes: quotation.notes || '',
      group_id: 'quotation-' + quotation.id,
      idempotency_key: 'quotation-conversion:' + quotation.id,
      quotation_id: quotation.id,
      total_amount: quotation.subtotal,
      // AuthSession hydrates this principal from the Supabase user record; its id is the expected UUID input, not runtime-validated here.
      created_by: /** @type {string | null} */ (state.currentUser?.id || null)
    });
    const convertedBookingId = result.booking_ids?.[0] || null;
    if (state.isOnline) {
      if (result.quotation_recovery_required) {
        throw new Error(result.quotation_error || 'The booking group exists, but the quotation link needs manager review. Preserve both records and do not create a replacement.');
      }
      if (result.quotation_id !== quotation.id) {
        throw new Error('The server response did not confirm this quotation against the booking group. Retry the same operation or review it before creating another group.');
      }
    } else {
      patchCachedQuotationSyncState(quotation.id, {
        status: 'converted',
        converted_booking_id: convertedBookingId,
        _pending_sync: true,
        _pending_conversion: true,
        _local_converted_booking_id: convertedBookingId,
        _sync_state: 'pending',
        _sync_error: null,
        updated_at: new Date().toISOString()
      });
    }
    return {
      booking_id: convertedBookingId,
      booking_ids: result.booking_ids || [],
      group_id: result.group_id,
      invoice_number: result.group_invoice_number,
      pendingSync: result.bookings?.some((entry) => entry?._pending_sync) || !state.isOnline,
      group_invoice: true
    };
  };

  if (!state.isOnline) {
    const quotation = /** @type {QuotationLifecycleCacheExpectedData[]} */ (readCache('quotations')).find((q) => q.id === quotationId);
    if (!quotation) throw new Error('Quotation not found');
    if (quotation.converted_booking_id || quotation.status === 'converted') {
      throw new Error('This quotation has already been converted to a booking.');
    }
    if (!(/** @type {Array<string | null | undefined>} */ (['sent', 'accepted'])).includes(quotation.status)) {
      throw new Error('Quotation must be sent or accepted before conversion.');
    }
    // The status guard above establishes the allowed state; the conversion helper consumes the persisted quotation columns without validating cached JSON.
    const multiRoomResult = await convertMultiRoomQuotation(/** @type {MultiRoomQuotationConversionExpectedData} */ (quotation));
    if (multiRoomResult) return multiRoomResult;
    const isEvent = isExclusiveEventQuotation(quotation);
    if (!isEvent && quotation.room_id && quotation.check_in && quotation.check_out) {
      await checkRoomConflict(quotation.room_id, quotation.check_in, quotation.check_out);
    }

    const localBookingId = randomUUID();
    const now = new Date().toISOString();
    const total = Number(quotation.total_amount || 0);
    const optimisticPayment = buildOfflineBookingFinancialState(total, deposit);
    const cachedRooms = /** @type {OfflineQuotationRoomCacheExpectedData[]} */ (readCache('rooms'));
    const eventRooms = isEvent ? cachedRooms.filter((entry) => entry.status !== 'maintenance') : [];
    // Single-line campsite carry (display projection only): mirror the server
    // conversion contract so the pending row shows the quoted occupancy until
    // the queued convert_quotation_to_booking RPC writes authoritative values.
    // The queue payload itself is unchanged (the server reads the quotation
    // row), preserving legacy replay compatibility.
    const offlineSingleLines = isEvent ? [] : normalizeQuotationAccommodationLines(quotation.accommodation_lines);
    const offlineSingleLine = offlineSingleLines.length === 1 ? offlineSingleLines[0] : null;
    const offlineSingleRoom = offlineSingleLine ?
      cachedRooms.find((entry) => entry.id === offlineSingleLine.room_id) :
      null;
    // Priced-family carry (campsite + tent): mirrors the server conversion
    // contract, which routes both kinds through the campsite path. The
    // stamped 'campsite' family label matches the server-priced rows; the
    // rooms inventory row keeps its truthful kind for display.
    const offlineSingleCampsite = Boolean(
      offlineSingleLine && offlineSingleRoom && isCampsitePriced(offlineSingleRoom)
    );
    const room = isEvent ?
    [...eventRooms].sort((left, right) =>
    String(left.room_number || '').localeCompare(String(right.room_number || ''), undefined, { numeric: true, sensitivity: 'base' })
    )[0] :
    quotation.room_id ? cachedRooms.find((entry) => entry.id === quotation.room_id) : null;
    if (isEvent) {
      if (!quotation.check_in || !quotation.check_out || !quotation.event_name || Number(quotation.event_daily_rate || 0) <= 0) {
        throw new Error('Event / lodge quotation details are incomplete.');
      }
      if (!room || eventRooms.length === 0) {
        throw new Error('No rooms are available for an exclusive event booking.');
      }
      // Baseline schema declares public.bookings.check_out NOT NULL (20260526101632_baseline_20260526_remote_schema.sql:9608); this is an expected-data view only, and cached JSON is not validated (same assumption as getAllBookings above).
      const conflict = (/** @type {BookingListExpectedData[]} */ (readCache('bookings'))).find((booking) =>
      booking.status !== 'cancelled' &&
      booking.check_in < /** @type {string} */ (quotation.check_out) &&
      /** @type {string} */ (booking.check_out) > /** @type {string} */ (quotation.check_in)
      );
      if (conflict) {
        throw new Error('Cannot create exclusive event — the lodge already has bookings during these dates.');
      }
    }
    const localBooking = {
      id: localBookingId,
      lodge_id: state.lodgeId,
      customer_id: quotation.customer_id || null,
      customer_name: quotation.customer_name || '',
      customer_phone: quotation.customer_phone || '',
      room_id: isEvent ? room?.id || null : quotation.room_id || null,
      room_number: isEvent ? 'Full Lodge' : room?.room_number || quotation.room_name || '',
      room_name: isEvent ? 'Full Lodge' : quotation.room_name || (room?.room_number ? `Room ${room.room_number}` : ''),
      check_in: quotation.check_in || null,
      check_out: quotation.check_out || null,
      adults: isEvent ? 1 : Number(quotation.adults) || 1,
      children: isEvent ? 0 : Number(quotation.children) || 0,
      // The campsite flag is true only when both source values are present and
      // the room is campsite-priced; these casts express that existing guard.
      // Occupancy is display-only here; the queued RPC writes authoritative
      // counts, kind and totals on replay.
      tents: offlineSingleCampsite ? /** @type {NonNullable<typeof offlineSingleLine>} */ (offlineSingleLine).tents : 0,
      vehicles: offlineSingleCampsite ? /** @type {NonNullable<typeof offlineSingleLine>} */ (offlineSingleLine).vehicles : 0,
      accommodation_kind: offlineSingleCampsite ? 'campsite' : null,
      rate_mode: offlineSingleCampsite ? normalizeRateMode(/** @type {NonNullable<typeof offlineSingleRoom>} */ (offlineSingleRoom).rate_mode) : null,
      // Keep canonical money fields unconfirmed while this conversion is
      // offline.  The queued RPC will write the authoritative ledger values.
      total_amount: 0,
      ...optimisticPayment,
      deposit_amount: deposit,
      payment_method: deposit > 0 ? method : null,
      status: 'confirmed',
      invoice_number: null,
      quotation_id: quotationId,
      created_by: state.currentUser?.id || null,
      notes: isEvent ? buildQuotationEventNotes(quotation, eventRooms.length) : quotation.notes || '',
      is_exclusive_event: isEvent,
      event_daily_rate: isEvent ? Number(quotation.event_daily_rate || 0) : null,
      ...(isEvent ? {
        _event_group: true,
        room_count: eventRooms.length,
        room_type: 'Full Lodge'
      } : {}),
      _local_invoice_number: buildLocalPendingInvoiceNumber(localBookingId),
      _pending_sync: true,
      _pending_payment: deposit > 0,
      _financial_estimate: true,
      _sync_created_offline: true,
      _sync_state: 'pending',
      _sync_error: null,
      _sync_source: 'quotation_conversion',
      created_at: now,
      updated_at: now
    };

    writeCache('bookings', [
    localBooking,
    .../** @type {BookingListExpectedData[]} */ (readCache('bookings')).filter((booking) => booking.id !== localBookingId)]
    );
    patchCachedQuotationSyncState(quotationId, {
      status: 'converted',
      converted_booking_id: localBookingId,
      _pending_sync: true,
      _pending_conversion: true,
      _local_converted_booking_id: localBookingId,
      _sync_state: 'pending',
      _sync_error: null,
      updated_at: now
    });

    queueOperation('rpc', 'convert_quotation_to_booking', {
      p_quotation_id: quotationId,
      p_lodge_id: state.lodgeId,
      p_deposit_amount: deposit,
      p_payment_method: method,
      p_created_by: state.currentUser?.id || null
    }, null, {
      _queue_id: `quotation-convert-${quotationId}`,
      _local_booking_id: localBookingId,
      _previous_status: quotation.status || 'accepted',
      ...(quotation?._pending_sync ? { _depends_on: `quotation-${quotationId}` } : {})
    });

    logActivity('quotation_converted', `(Offline) Quotation ${quotationId} queued for conversion to booking ${localBookingId}`);
    return {
      booking_id: localBookingId,
      invoice_number: localBooking._local_invoice_number,
      pendingSync: true
    };
  }

  const fullQuotation = await getQuotationById(quotationId);
  const multiRoomResult = await convertMultiRoomQuotation(fullQuotation);
  if (multiRoomResult) return multiRoomResult;

  const { data: result, error } = await /** @type {NonNullable<typeof state.supabase>} */ (state.supabase).rpc('convert_quotation_to_booking', {
    p_quotation_id: quotationId,
    p_lodge_id: state.lodgeId,
    p_deposit_amount: deposit,
    p_payment_method: method,
    p_created_by: state.currentUser?.id || null
  });

  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Conversion failed');
  const conversionKey = 'quotation-conversion:' + quotationId;
  if (result.operation_id !== conversionKey || result.lodge_id !== state.lodgeId ||
    result.actor_id !== (state.currentUser?.id || null) ||
    result.receipt?.quotation_id !== quotationId || result.receipt?.booking_id !== (result.booking_id || result.id)) {
    throw new Error('The server response did not match the saved quotation conversion receipt. Retry the same operation or review it before starting another conversion.');
  }

  await refreshCache('bookings');
  await refreshCache('quotations');

  const bookingId = result.booking_id || result.id;
  logActivity('quotation_converted', `Quotation ${quotationId} converted to booking ${bookingId}`);
  return {
    booking_id: bookingId,
    invoice_number: result.invoice_number,
    ...(result.depositWarning ? { depositWarning: result.depositWarning } : {})
  };
}
