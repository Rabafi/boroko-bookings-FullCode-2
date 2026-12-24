import http from 'http';
import https from 'https';
import { createHash } from 'crypto';
import { URL } from 'url';
import {
  INTENT_AUTHORITY_MODE,
  IntentJournalError,
  canonicalJson,
  isUuid,
  operationPayloadHash,
  randomUuid
} from './intents.js';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_CHECKPOINT_REQUEST_BYTES = 32 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Fixed allowlists keep the Legacy adapter a thin client. A name is sent only
// when the local service registry offers that exact versioned contract.
export const ALLOWED_COMMANDS = Object.freeze(new Set([
  'settings.trading_calendar.set',
  'sale.commit', 'sale.comp', 'terminal.reconcile_no_charge', 'terminal.intent_record', 'sale.return', 'sale.void', 'sale.correct_after_close', 'tab.open', 'tab.add', 'tab.settle', 'tab.transfer',
  'tab.split', 'tab.merge', 'shift.open', 'shift.close', 'drawer.movement', 'cashup.submit', 'cashup.proof.attach',
  'cashup.handover', 'cashup.delegated_handover', 'cashup.review', 'cashup.reopen', 'reports.close.approve', 'staff.pin.change_own', 'stock.receive', 'stock.adjust', 'stock.stocktake', 'stock.waste', 'stock.lot.waste', 'stock.liquor_count', 'stock.unit_conversion.update', 'stock.case.receive', 'stock.lot.release',
  'stock.transfer', 'supplier.upsert', 'supplier_item.set', 'purchase_order.create', 'purchase_order.cancel',
  'purchase_order.receive', 'customer.create', 'customer.profile.update', 'customer.credit.payment', 'voucher.issue',
  'catalogue.upsert', 'catalogue.bar_product.save', 'catalogue.stock_item.save', 'stock.batch.record', 'catalogue.availability.set', 'expense.create', 'expense.void',
  'accounting.account.upsert', 'control.checklist.start', 'control.checklist.item.set',
  'control.incident.log', 'control.incident.resolve', 'workforce.shift.schedule',
  'workforce.shift.cancel', 'workforce.clock.in', 'workforce.clock.out',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out', 'workforce.attendance.repair_clock_out', 'staff.create',
  'staff.status', 'staff.update', 'settings.update', 'outlet.cash_model.update', 'business.profile.update', 'accounting.manual.submit', 'accounting.manual.approve', 'accounting.manual.post', 'accounting.journal.post',
  'accounting.period_close.prepare', 'accounting.period_close.close', 'accounting.period_close.reopen',
  'catalogue.modifier_group.upsert', 'catalogue.modifier_option.upsert',
  'catalogue.product_modifier.set', 'catalogue.recipe.set', 'promotion.upsert',
  'loyalty.program.upsert', 'loyalty.account.enrol', 'loyalty.points.earn',
  'loyalty.points.redeem', 'loyalty.points.adjust', 'workforce.tip.allocate',
  'workforce.tip.payout', 'workforce.tip.payout.reverse', 'support.report.create',
  'export.bundle.create', 'accounting.ap.invoice.upsert', 'accounting.ap.invoice.approve',
  'accounting.ap.payment.post', 'accounting.ap.payment.reverse', 'accounting.bank_account.upsert',
  'accounting.bank_statement.import', 'accounting.bank.reconcile', 'accounting.tax_code.upsert',
  'accounting.tax_return.prepare', 'accounting.tax_return.record_filing', 'accounting.payroll_run.create',
  'accounting.payroll_run.prepare', 'accounting.payroll_run.finalise', 'accounting.budget.upsert',
  'accounting.payroll.terms.upsert', 'accounting.payroll.terms.approve',
  'accounting.payroll.config.upsert', 'accounting.payroll.config.approve',
  'accounting.payroll.time.upsert', 'accounting.payroll.time.approve',
  'accounting.payroll.roster.upsert', 'accounting.payroll.roster.approve',
  'accounting.payroll.run.calculate', 'accounting.payroll.run.supersede', 'accounting.payroll.export',
  'catalogue.combo.save', 'catalogue.combo.delete', 'catalogue.prep_item.save',
  'stock.prep_batch.create', 'stock.prep_batch.post',
  'drawer.period.open', 'drawer.period.movement', 'drawer.period.count',
  'drawer.period.submit', 'drawer.period.review', 'drawer.period.handover',
  // Additional authoritative local Bar workflows (Areas 2, 3, 4 and 6).
  'accounting.journal.reverse', 'accounting.gl_duplicate.resolve', 'accounting.pos_mapping.upsert', 'accounting.pos_order.post',
  'accounting.ap.credit_note.upsert', 'accounting.ap.credit_note.submit', 'accounting.ap.credit_note.approve',
  'accounting.bank.reconciliation.create', 'accounting.bank.reconciliation.complete',
  'accounting.bank.transaction.except', 'accounting.bank.allocation.propose', 'accounting.bank.allocation.review',
  'outlet.upsert', 'table.save', 'reservation.create', 'reservation.update', 'reservation.action',
  'waitlist.create', 'waitlist.update', 'waitlist.seat', 'waitlist.remove', 'ticket.status',
  'station.save', 'station.delete', 'customer_display.write', 'device.preferences.update', 'owner.addon.set', 'stock.count.apply', 'lot.register', 'lot.expiry.correct',
  'accounting.expense.recurring', 'catalogue.price.batch', 'catalogue.price.reverse', 'briefing.publish'
]));

export const ALLOWED_QUERIES = Object.freeze(new Set([
  'settings.trading_calendar', 'stock.trading_calendar_day',
  'accounting.records', 'accounting.manual_journal', 'accounting.manual_journal_drafts', 'accounting.journal_entries', 'accounting.period_close.checklist',
  'accounting.payroll.workspace', 'accounting.payroll.detail', 'accounting.payroll.roster', 'accounting.payroll.roster.snapshot',
  'drawer.open_shifts',
  'workforce.tip_payouts',
  'bootstrap', 'menu.list', 'menu.availability', 'menu.promotions', 'menu.modifiers', 'expenses.list', 'expense.get',
  'accounting.accounts.list', 'tabs.list', 'tab.get', 'tab.provenance', 'sales.list', 'reports.sales_controls', 'sales.mine', 'sales.quote', 'tabs.settlement_quote', 'reports.sales_summary',
  'control.templates.list', 'control.checklists.list', 'control.checklist.get',
  'control.incidents.list', 'workforce.roster', 'workforce.performance', 'workforce.attendance.list', 'workforce.attendance.stranded', 'cashup.delegated_candidates',
  'workforce.attendance.current', 'workforce.attendance.self', 'sale.get', 'shift.current', 'cashup.summary', 'cashup.proof_attachments', 'cashup.proof_content', 'cashup.pending', 'cashup.mine', 'cashup.returned_mine', 'stock.list', 'stock.history', 'stock.aging', 'stock.lot_expiry', 'stock.lot_balances', 'stock.replenishment',
  'suppliers.list', 'supplier_items.list', 'purchase_orders.list', 'purchase_order.get', 'customers.list', 'vouchers.list',
  'staff.list', 'audit.search', 'outbox.status', 'outbox.bundle.get', 'loyalty.programs.list', 'loyalty.account.get', 'accounting.trial_balance',
  'reports.stock', 'reports.slow_movers', 'reports.cashup', 'reports.post_close_corrections', 'reports.ledger_reconciliation', 'support.reports.list',
  'menu.combos', 'menu.prep_items', 'menu.prep_batches',
  'reports.recipe_variance', 'reports.liquor_count_variance', 'reports.prep_yield_variance', 'reports.preparation_loss', 'reports.preparation_loss_by_ingredient', 'stock.unit_conversions', 'outlets.overview',
  'drawer.period',
  // Additional authoritative local Bar reads (Areas 4 and 6).
  'accounting.pos_mappings', 'accounting.ap_supplier_statement', 'outlets.admin_list',
  'pos.tables', 'pos.reservations', 'pos.waitlist', 'pos.tickets', 'pos.stations',
  'reports.kitchen_timing', 'pos.customer_display', 'device.preferences', 'owner.addon_preferences', 'sales.suggestions', 'stock.blind_count_sheet', 'stock.counts', 'stock.daily_count_shortlist', 'stock.daily_count_sheet', 'device.receipt_profile', 'device.till_profile', 'business.profile',
  'accounting.expense.recurring', 'catalogue.price_preview', 'catalogue.price_reversal_preview', 'briefing.snapshot'
]));

/** @type {Readonly<Record<string, string|undefined>>} */
const APPROVAL_CAPABILITY_BY_COMMAND = Object.freeze({
  'drawer.movement': 'pos.cashup',
  'sale.commit': 'pos.discount',
  'sale.comp': 'pos.discount',
  'catalogue.price.batch': 'pos.discount',
  'catalogue.price.reverse': 'pos.discount',
  'terminal.reconcile_no_charge': 'pos.cashup',
  'sale.return': 'pos.void',
  'sale.void': 'pos.void',
  'sale.correct_after_close': 'pos.void',
  'tab.settle': 'pos.discount',
  'tab.transfer': 'pos.manage',
  'tab.split': 'pos.manage',
  'tab.merge': 'pos.manage',
  'cashup.review': 'pos.cashup',
  'cashup.reopen': 'pos.cashup',
  'stock.adjust': 'inventory.approve',
  'stock.waste': 'inventory.approve',
  'stock.count.apply': 'inventory.approve',
  'stock.liquor_count': 'inventory.approve',
  'stock.lot.waste': 'inventory.approve',
  'stock.lot.release': 'inventory.approve',
  'purchase_order.create': 'inventory.approve',
  'purchase_order.cancel': 'inventory.approve',
  'voucher.issue': 'vouchers.manage',
  'expense.void': 'accounting.approve',
  'staff.status': 'staff.manage',
  'accounting.period_close.close': 'accounting.approve',
  'accounting.period_close.reopen': 'accounting.approve',
  'loyalty.points.adjust': 'accounting.approve',
  'workforce.tip.payout': 'pos.cashup',
  'workforce.tip.payout.reverse': 'pos.cashup',
  'workforce.attendance.repair_clock_out': 'staff.manage',
  'accounting.ap.invoice.approve': 'accounting.approve',
  'accounting.ap.payment.post': 'accounting.approve',
  'accounting.ap.payment.reverse': 'accounting.approve',
  'accounting.payroll_run.finalise': 'accounting.approve',
  'accounting.payroll.run.supersede': 'accounting.approve'
});

const AMBIGUOUS_ERROR_CODES = new Set([
  'AUTH_REQUIRED', 'AUTH_INVALID', 'SESSION_EXPIRED', 'SESSION_REVOKED',
  'DEVICE_REVOKED', 'DEVICE_UNKNOWN', 'OPERATION_EXECUTING',
  'SERVICE_UNAVAILABLE', 'DATABASE_UNAVAILABLE', 'DISK_UNAVAILABLE',
  'UNKNOWN_OUTCOME', 'RECOVERY_REQUIRED', 'INTERNAL_ERROR'
]);

/** Object property view only; callers still apply the guards present in each path. */
/** @typedef {Record<string, unknown>} LegacyObjectView */
/** @typedef {{status?: unknown, retry_same_operation?: boolean, operation_id?: string|null, outcome_unknown?: boolean}} LegacyErrorOptions */
/** @typedef {{code: string, message: string, has_message: boolean, has_retry_flag: boolean, retry_same_operation: boolean, requires_manager: boolean, operation_id: string|null, correlation_id: string|null}} LegacyServiceFailure */
/** @typedef {{authority_id: string, authority_epoch: number, business_id: string, outlet_id: string, device_id: string, deviceToken: string}} LegacyAuthorityScope */
/** @typedef {{body?: unknown, bodyJson?: string, sessionToken?: unknown, deviceToken?: unknown, deviceId?: unknown, query?: Record<string, unknown>}} LegacyTransportRequestOptions */
/** @typedef {{status: number, body: unknown}} LegacyTransportResponse */
/** @typedef {{request: (method: string, pathname: string, options?: LegacyTransportRequestOptions) => Promise<LegacyTransportResponse>, close: () => void, fingerprint: string|null, baseUrl: string}} LegacyTransport */
/** @typedef {{certificateFingerprint?: string|null, timeoutMs?: number, scope?: LegacyAuthorityScope, journal?: import('./intents.js').IntentJournal, pairingCode?: string, deviceName?: string, provisioningId?: string, deviceToken?: string, journalPublicKey?: string, onJournalChanged?: () => void} & ({baseUrl: string, transport?: LegacyTransport} | {baseUrl?: string, transport: LegacyTransport})} LegacyClientOptions */
/** @typedef {{operationId?: unknown, expectedVersions?: unknown, dependencies?: unknown}} LegacyOperationOptions */
/** Caught values are arbitrary; this view preserves fields read by existing paths without validation. */
/** @typedef {{code?: unknown, message?: unknown, status?: unknown, retry_same_operation?: unknown, operation_id?: unknown, outcome_unknown?: unknown}} LegacyCaughtErrorView */

/** @param {unknown} value @returns {value is LegacyObjectView} */
function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** @type {Set<unknown>} */
const ADMIN_DURABILITY_PROFILES = new Set(['single_host', 'synchronous_one_standby']);
const BACKUP_FILE_RE = /^[^\\/:*?"<>|]+\.(blbkup|blb)$/i;
const SETUP_BODY_KEYS = new Set(['label']);
const VERIFY_BODY_KEYS = new Set(['file_name']);
const RESTORE_DRILL_BODY_KEYS = new Set(['file_name', 'authorized_by', 'reason', 'confirm']);
const DURABILITY_BODY_KEYS = new Set(['profile']);
const SWITCHOVER_BODY_KEYS = new Set(['confirm', 'reason']);
const CLOUD_SYNC_CONFIG_BODY_KEYS = new Set(['enabled', 'receiver_url', 'schedule_mode', 'daily_at', 'batch_limit', 'signing_key_id']);
/** @type {Set<unknown>} */
const CLOUD_SYNC_TRANSPORTS = new Set(['disabled', 'local_test', 'approved']);
/** @type {Set<unknown>} */
const CLOUD_SYNC_RUN_STATES = new Set(['disabled', 'not_primary', 'not_configured', 'busy', 'ok', 'failed']);

/** @param {unknown} value @param {Set<string>} allowed @param {string} name @returns {LegacyObjectView} */
function adminRequestBody(value, allowed, name) {
  if (!plainObject(value)) {
    throw new LegacyBarLocalError('VALIDATION_FAILED', `${name} must be a plain object.`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', `The local administration field "${key}" is not accepted.`);
    }
  }
  return value;
}

/** @param {number} status */
function ambiguousStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** @param {unknown} [detail] */
function invalidCloudSyncStatus(detail) {
  return new LegacyBarLocalError('INVALID_RESPONSE', `The local service returned an unverified cloud synchronisation status${detail ? ` (${detail})` : ''}.`);
}

// The local authority is the only source of cloud-sync truth. Accept a status
// only when its counts and transport are well formed so the till never shows
// an invented "synced" or "pending" figure.
/** @param {unknown} value @returns {LegacyObjectView} */
function validateCloudSyncStatus(value) {
  if (!plainObject(value) || typeof value.available !== 'boolean'
    || !CLOUD_SYNC_TRANSPORTS.has(value.transport)
    || typeof value.signing_secret_configured !== 'boolean') {
    throw invalidCloudSyncStatus();
  }
  if (value.available !== true) return value;
  for (const field of ['configured', 'enabled']) {
    if (typeof value[field] !== 'boolean') throw invalidCloudSyncStatus(field);
  }
  for (const field of [
    'pending_events', 'unbatched_events', 'prepared_batches', 'acknowledged_batches', 'failed_batches'
  ]) {
    const count = value[field];
    if (count !== undefined && count !== null && (!Number.isSafeInteger(count) || /** @type {number} */ (count) < 0)) {
      throw invalidCloudSyncStatus(field);
    }
  }
  for (const field of [
    'acknowledged_watermark', 'oldest_pending_sequence', 'batch_limit'
  ]) {
    const number = value[field];
    if (number !== undefined && number !== null && (!Number.isSafeInteger(number) || /** @type {number} */ (number) < 0)) {
      throw invalidCloudSyncStatus(field);
    }
  }
  if (value.receiver_url !== undefined && value.receiver_url !== null && typeof value.receiver_url !== 'string') {
    throw invalidCloudSyncStatus('receiver_url');
  }
  if (value.latest_batch !== undefined && value.latest_batch !== null && !plainObject(value.latest_batch)) {
    throw invalidCloudSyncStatus('latest_batch');
  }
  return value;
}

// Accept both the command outcome refusal (`error` nested) and the HTTP error
// envelope (fields at the top level). Returns null for a body without a machine
// code so callers never invent a terminal result from an unknown shape.
/** @param {unknown} body @param {number} status @returns {LegacyServiceFailure|null} */
function serviceFailure(body, status) {
  if (!plainObject(body)) return null;
  const nested = plainObject(body.error) ? body.error : body;
  const code = typeof nested.code === 'string' && nested.code.length > 0 ? nested.code : null;
  if (code === null) return null;
  const hasRetryFlag = typeof nested.retry_same_operation === 'boolean';
  const hasMessage = typeof nested.message === 'string' && nested.message.length > 0;
  return {
    code,
    message: hasMessage ? nested.message : 'The local Bar service refused the request.',
    has_message: hasMessage,
    has_retry_flag: hasRetryFlag,
    retry_same_operation: hasRetryFlag ? nested.retry_same_operation : ambiguousStatus(status),
    requires_manager: nested.requires_manager === true,
    operation_id: typeof body.operation_id === 'string' ? body.operation_id : null,
    correlation_id: typeof body.correlation_id === 'string' ? body.correlation_id : null
  };
}

/** @param {unknown} receipt @param {LegacyObjectView} intent @param {string} operationId */
function validReceipt(receipt, intent, operationId) {
  if (!plainObject(receipt)) return false;
  if (receipt.operation_id !== operationId || receipt.outcome !== 'committed_local') return false;
  for (const field of ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id']) {
    if (receipt[field] !== intent[field]) return false;
  }
  return Number.isSafeInteger(receipt.commit_sequence) && /** @type {number} */ (receipt.commit_sequence) > 0
    && typeof receipt.actor_staff_id === 'string' && UUID_RE.test(receipt.actor_staff_id)
    && typeof receipt.business_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(receipt.business_date)
    && typeof receipt.server_committed_at === 'string' && !Number.isNaN(Date.parse(receipt.server_committed_at))
    && receipt.cloud_status === 'integration_disabled';
}

export class LegacyBarLocalError extends Error {
  /** @param {unknown} code @param {string} message @param {LegacyErrorOptions} [options] */
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'LegacyBarLocalError';
    this.code = code;
    this.status = options.status || 0;
    this.retry_same_operation = options.retry_same_operation === true;
    this.operation_id = options.operation_id || null;
    this.outcome_unknown = options.outcome_unknown === true;
  }
}

/** @param {unknown} value */
function fingerprint(value) {
  const normalized = String(value || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new LegacyBarLocalError('TLS_PIN_REQUIRED', 'A SHA-256 certificate fingerprint is required for the Legacy Bar local service.');
  }
  return normalized;
}

/** @param {string} value @param {string|null} pinnedFingerprint */
function endpoint(value, pinnedFingerprint) {
  let url;
  try { url = new URL(value); } catch {
    throw new LegacyBarLocalError('SERVICE_URL_INVALID', 'The local Bar service address is invalid.');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new LegacyBarLocalError('SERVICE_URL_INVALID', 'The local Bar service address must not include credentials, a path, query or fragment.');
  }
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname.toLowerCase())) {
    throw new LegacyBarLocalError('TLS_REQUIRED', 'Legacy POS requires HTTPS with a pinned certificate for LAN connections.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LegacyBarLocalError('SERVICE_URL_INVALID', 'The local Bar service must use HTTP loopback or HTTPS.');
  }
  if (url.protocol === 'https:' && !pinnedFingerprint) {
    throw new LegacyBarLocalError('TLS_PIN_REQUIRED', 'A pinned server certificate is required for HTTPS pairing.');
  }
  return url;
}

/** @param {unknown} body @param {number} status */
function machineCode(body, status) {
  const bodyFields = /** @type {LegacyObjectView|null|undefined} */ (body);
  const nested = bodyFields && typeof bodyFields.error === 'object' ? bodyFields.error : bodyFields;
  const nestedFields = /** @type {LegacyObjectView|null|undefined} */ (nested);
  return nestedFields && typeof nestedFields.code === 'string' ? nestedFields.code : `HTTP_${status}`;
}

/** @param {unknown} body */
function message(body) {
  const bodyFields = /** @type {LegacyObjectView|null|undefined} */ (body);
  const nested = bodyFields && typeof bodyFields.error === 'object' ? bodyFields.error : bodyFields;
  const nestedFields = /** @type {LegacyObjectView|null|undefined} */ (nested);
  return nestedFields && typeof nestedFields.message === 'string' ? nestedFields.message : 'The local Bar service refused the request.';
}

/** @param {LegacyClientOptions & {baseUrl: string}} options @returns {LegacyTransport} */
export function createLegacyBarLocalTransport(options) {
  const pin = options.certificateFingerprint ? fingerprint(options.certificateFingerprint) : null;
  const base = endpoint(options.baseUrl, pin);
  const timeoutMs = Number.isInteger(options.timeoutMs) ? Math.max(1000, Math.min(options.timeoutMs, 120000)) : 15000;
  const agent = base.protocol === 'https:'
    ? new https.Agent({
      keepAlive: true,
      rejectUnauthorized: false,
      checkServerIdentity(_host, cert) {
        const actual = String(cert && cert.fingerprint256 || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
        return actual === pin ? undefined : new Error('TLS_FINGERPRINT_MISMATCH');
      }
    })
    : new http.Agent({ keepAlive: true });

  /** @param {string} method @param {string} pathname @param {LegacyTransportRequestOptions} [options] @returns {Promise<LegacyTransportResponse>} */
  function request(method, pathname, options = {}) {
    return new Promise((resolve, reject) => {
      const client = base.protocol === 'https:' ? https : http;
      if (options.body !== undefined && options.bodyJson !== undefined) {
        reject(new LegacyBarLocalError('VALIDATION_FAILED', 'Provide either a JSON value or exact JSON body bytes, not both.'));
        return;
      }
      const bodyText = options.bodyJson === undefined
        ? options.body === undefined ? null : JSON.stringify(options.body)
        : options.bodyJson;
      if (bodyText !== null && typeof bodyText !== 'string') {
        reject(new LegacyBarLocalError('VALIDATION_FAILED', 'The request body must be valid JSON text.'));
        return;
      }
      if (bodyText !== null) {
        try { JSON.parse(bodyText); } catch {
          reject(new LegacyBarLocalError('VALIDATION_FAILED', 'The exact request body must contain valid JSON.'));
          return;
        }
      }
      const body = bodyText === null ? null : Buffer.from(bodyText, 'utf8');
      const maxRequestBytes = pathname === '/v1/recovery/checkpoints' ? MAX_CHECKPOINT_REQUEST_BYTES : MAX_RESPONSE_BYTES;
      if (body && body.length > maxRequestBytes) {
        reject(new LegacyBarLocalError('REQUEST_TOO_LARGE', 'The local Bar request exceeds the supported size.'));
        return;
      }
      const headers = {
        accept: 'application/json',
        'x-correlation-id': randomUuid(),
        ...(options.deviceToken ? { 'x-bar-device-token': options.deviceToken } : {}),
        ...(options.deviceId ? { 'x-bar-device-id': options.deviceId } : {}),
        ...(options.sessionToken ? { authorization: `Bearer ${options.sessionToken}` } : {}),
        ...(body ? { 'content-type': 'application/json', 'content-length': String(body.length) } : {})
      };
      const requestUrl = new URL(pathname, base);
      if (options.query !== undefined) {
        if (!plainObject(options.query)) {
          reject(new LegacyBarLocalError('VALIDATION_FAILED', 'Request query parameters must be a plain object.'));
          return;
        }
        for (const [key, value] of Object.entries(options.query)) {
          if (!/^[a-z][a-z0-9_]{0,31}$/i.test(key) || (typeof value !== 'string' && typeof value !== 'number') || !String(value).length) {
            reject(new LegacyBarLocalError('VALIDATION_FAILED', 'A request query parameter is invalid.'));
            return;
          }
          requestUrl.searchParams.set(key, String(value));
        }
      }
      const req = client.request(requestUrl, { method, agent, headers }, (res) => {
        // Do not rely solely on Node's hostname verifier: this protocol trusts
        // an owner-confirmed certificate pin, including self-signed service
        // certificates, and must verify it before accepting any response body.
        if (base.protocol === 'https:') {
          const cert = res.socket && typeof (/** @type {import('tls').TLSSocket} */ (res.socket)).getPeerCertificate === 'function'
            ? (/** @type {import('tls').TLSSocket} */ (res.socket)).getPeerCertificate()
            : null;
          const actual = String(cert && cert.fingerprint256 || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
          if (actual !== pin) {
            req.destroy(new LegacyBarLocalError('TLS_FINGERPRINT_MISMATCH', 'The local Bar service certificate does not match the paired fingerprint.', {
              retry_same_operation: true,
              outcome_unknown: method === 'POST'
            }));
            return;
          }
        }
        /** @type {Buffer[]} */
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy(new LegacyBarLocalError('RESPONSE_TOO_LARGE', 'The local Bar service response exceeds the supported size.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try { parsed = JSON.parse(raw); } catch {
            reject(new LegacyBarLocalError('INVALID_RESPONSE', 'The local Bar service returned an invalid response.', { status: res.statusCode }));
            return;
          }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new LegacyBarLocalError('REQUEST_TIMEOUT', 'The local Bar request timed out.')));
      req.on('error', (error) => {
        const errorView = /** @type {LegacyCaughtErrorView} */ (error);
        const code = errorView.code === 'TLS_FINGERPRINT_MISMATCH' || errorView.message === 'TLS_FINGERPRINT_MISMATCH'
          ? 'TLS_FINGERPRINT_MISMATCH'
          : errorView.code === 'REQUEST_TIMEOUT' || errorView.message === 'REQUEST_TIMEOUT'
            ? 'UNKNOWN_OUTCOME'
            : 'SERVICE_UNAVAILABLE';
        reject(error instanceof LegacyBarLocalError ? error : new LegacyBarLocalError(code, code === 'TLS_FINGERPRINT_MISMATCH'
          ? 'The local Bar service certificate does not match the paired fingerprint.'
          : 'The local Bar service could not be reached.', { retry_same_operation: true, outcome_unknown: method === 'POST' }));
      });
      if (body) req.write(body);
      req.end();
    });
  }

  return Object.freeze({ request, close: () => agent.destroy(), fingerprint: pin, baseUrl: base.origin });
}

/** @param {LegacyAuthorityScope} scope */
function validateScope(scope) {
  for (const field of ['authority_id', 'business_id', 'outlet_id', 'device_id']) {
    if (!isUuid(scope[field])) throw new LegacyBarLocalError('AUTHORITY_CONFIG_INVALID', `${field} must be a UUID.`);
  }
  if (!Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 1) {
    throw new LegacyBarLocalError('AUTHORITY_CONFIG_INVALID', 'authority_epoch must be a positive integer.');
  }
  if (typeof scope.deviceToken !== 'string' || scope.deviceToken.length < 20) {
    throw new LegacyBarLocalError('DEVICE_CREDENTIAL_UNAVAILABLE', 'The paired device credential is missing.');
  }
}

/** Complete a single-use pairing code and return main-process-only profile material. */
/** @param {LegacyClientOptions & {baseUrl: string, pairingCode: string, deviceName: string, provisioningId: string, deviceToken: string}} options */
export async function completeLegacyBarPairing(options) {
  const transport = options.transport || createLegacyBarLocalTransport(options);
  const pairingCode = String(options.pairingCode || '');
  const deviceName = String(options.deviceName || '').trim();
  const provisioningId = String(options.provisioningId || '');
  const deviceToken = String(options.deviceToken || '');
  if (!/^\d{6,12}$/.test(pairingCode) || deviceName.length < 1 || deviceName.length > 120
    || !isUuid(provisioningId) || !/^bld_[A-Za-z0-9_-]{32,}$/.test(deviceToken)) {
    if (!options.transport) transport.close();
    throw new LegacyBarLocalError('VALIDATION_FAILED', 'A valid one-time pairing code and device name are required.');
  }
  try {
    const response = await transport.request('POST', '/v1/pairing/complete', {
      body: {
        pairing_code: pairingCode,
        name: deviceName,
        platform: 'legacy',
        provisioning_id: provisioningId,
        device_token: deviceToken,
        ...(typeof options.journalPublicKey === 'string' ? { journal_public_key: options.journalPublicKey } : {}),
        certificate_fingerprint: transport.fingerprint
      }
    });
    /** The response is untrusted JSON; this read view preserves existing checks below. */
    const body = /** @type {(LegacyObjectView & {authority_epoch?: number})|null|undefined} */ (response.body);
    if (response.status !== 201 || !body || body.ok !== true || body.outcome !== 'device_paired') {
      throw new LegacyBarLocalError(machineCode(body, response.status), message(body), { status: response.status });
    }
    if (!isUuid(body.authority_id) || !isUuid(body.business_id) || !isUuid(body.outlet_id)
      || !isUuid(body.device_id) || !Number.isSafeInteger(body.authority_epoch) || /** @type {number} */ (body.authority_epoch) < 1) {
      throw new LegacyBarLocalError('PAIRING_RESPONSE_INVALID', 'The Bar service did not return a complete authority identity.');
    }
    if (transport.fingerprint && fingerprint(body.server_certificate_fingerprint) !== transport.fingerprint) {
      throw new LegacyBarLocalError('TLS_FINGERPRINT_MISMATCH', 'The paired service identity differs from the pinned certificate.');
    }
    return Object.freeze({
      profile: Object.freeze({
        authority_mode: INTENT_AUTHORITY_MODE,
        base_url: transport.baseUrl,
        certificate_fingerprint: transport.fingerprint,
        authority_id: body.authority_id,
        authority_epoch: body.authority_epoch,
        business_id: body.business_id,
        outlet_id: body.outlet_id,
        device_id: body.device_id
      }),
      deviceToken,
      transport
    });
  } catch (error) {
    if (!options.transport) transport.close();
    throw error;
  }
}

export class LegacyBarLocalClient {
  /** @param {LegacyClientOptions & {scope: LegacyAuthorityScope, journal: import('./intents.js').IntentJournal}} options */
  constructor(options) {
    validateScope(options.scope);
    if (!options.journal || typeof options.journal.createIntent !== 'function') {
      throw new LegacyBarLocalError('RECOVERY_REQUIRED', 'A durable Legacy Bar intent journal is required.');
    }
    this.scope = Object.freeze({ ...options.scope });
    this.transport = options.transport || createLegacyBarLocalTransport(options);
    this.journal = options.journal;
    this.sessionToken = null;
    this.sessionId = null;
    this.sessionStaffId = null;
    this.displayWriteChain = Promise.resolve();
    this.onJournalChanged = typeof options.onJournalChanged === 'function' ? options.onJournalChanged : null;
  }

  /** @param {unknown} staffId @param {unknown} [pin] */
  async login(staffId, pin) {
    let body;
    if (plainObject(staffId)) {
      const email = typeof staffId.email === 'string' ? staffId.email.trim().toLowerCase() : '';
      const password = typeof staffId.password === 'string' ? staffId.password : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 128) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter the owner email and password.');
      }
      body = { email, password, outlet_id: this.scope.outlet_id };
    } else {
      if (!isUuid(staffId) || typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter a valid local staff identity and numeric PIN.');
      }
      body = { staff_id: staffId, pin, outlet_id: this.scope.outlet_id };
    }
    const response = await this.transport.request('POST', '/v1/sessions', {
      deviceToken: this.scope.deviceToken,
      body
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || !plainObject(response.body)) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status), failure ? failure.message : message(response.body), { status: response.status });
    }
    const responseBody = response.body;
    if (responseBody.ok !== true
      || responseBody.authority_epoch !== this.scope.authority_epoch
      || responseBody.business_id !== this.scope.business_id
      || responseBody.outlet_id !== this.scope.outlet_id) {
      throw new LegacyBarLocalError('WRONG_AUTHORITY', 'The local login response does not match this till’s committed authority scope.', { status: response.status });
    }
    if (typeof responseBody.session_token !== 'string' || responseBody.session_token.length < 20
      || !isUuid(responseBody.session_id) || !plainObject(responseBody.staff)) {
      throw new LegacyBarLocalError('LOGIN_RESPONSE_INVALID', 'The local service did not return a complete staff session.', { status: response.status });
    }
    const sessionStaffId = responseBody.staff.staff_id ?? responseBody.staff.id;
    if (!isUuid(sessionStaffId)) throw new LegacyBarLocalError('LOGIN_RESPONSE_INVALID', 'The local login response has no verified staff identity.', { status: response.status });
    this.sessionToken = responseBody.session_token;
    this.sessionId = responseBody.session_id;
    this.sessionStaffId = sessionStaffId;
    return responseBody;
  }

  async logout() {
    if (!this.sessionToken) return { ok: true, outcome: 'already_logged_out' };
    try {
      await this.transport.request('POST', '/v1/sessions/revoke', {
        sessionToken: this.sessionToken,
        deviceToken: this.scope.deviceToken,
        deviceId: this.scope.device_id,
        body: { session_id: this.sessionId }
      });
    } finally {
      this.sessionToken = null;
      this.sessionId = null;
      this.sessionStaffId = null;
    }
    return { ok: true, outcome: 'logged_out' };
  }

  /** @param {unknown} [options] */
  async startPairing(options = {}) {
    this.#requireSession();
    if (!plainObject(options)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Pairing options must be a plain object.');
    }
    const request = {};
      if (options.ttl_seconds !== undefined) {
      if (!Number.isInteger(options.ttl_seconds) || /** @type {number} */ (options.ttl_seconds) < 60 || /** @type {number} */ (options.ttl_seconds) > 900) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'ttl_seconds must be an integer between 60 and 900.');
      }
      request.ttl_seconds = options.ttl_seconds;
    }
    const response = await this.transport.request('POST', '/v1/pairing/start', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      body: request
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : 'INVALID_RESPONSE', failure ? failure.message : 'The local service did not start pairing.', { status: response.status });
    }
    const body = response.body;
    if (!plainObject(body) || body.ok !== true
      || typeof body.pairing_code !== 'string' || !/^\d{6,12}$/.test(body.pairing_code)
      || !Number.isSafeInteger(body.expires_in) || /** @type {number} */ (body.expires_in) < 1) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an invalid pairing code response.', { status: response.status });
    }
    return { ok: true, pairing_code: body.pairing_code, expires_in: body.expires_in,
      server_certificate_fingerprint: typeof body.server_certificate_fingerprint === 'string' ? body.server_certificate_fingerprint : null,
      server_addresses: Array.isArray(body.server_addresses) ? body.server_addresses.filter((/** @type {unknown} */ value) => typeof value === 'string' && /^https:\/\//.test(value)).slice(0, 32) : [] };
  }

  async adminStatus() {
    const body = await this.#adminRequest('GET', '/v1/admin/status');
    const status = body.status;
    if (!plainObject(status)
      || !plainObject(status.service) || !plainObject(status.network) || !plainObject(status.replication)
      || !plainObject(status.backup) || !plainObject(status.update) || !plainObject(status.devices)
      || !plainObject(status.database) || typeof status.database.reachable !== 'boolean') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an incomplete administration status.');
    }
    return body;
  }

  async getRecoveryCheckpointRecipient() {
    const body = await this.#adminRequest('GET', '/v1/recovery/checkpoints/recipient');
    const recipient = body.recipient;
    if (!plainObject(recipient)
      || recipient.algorithm !== 'X25519-HKDF-SHA256-AES-256-GCM'
      || recipient.business_id !== this.scope.business_id
      || recipient.authority_id !== this.scope.authority_id
      || recipient.authority_epoch !== this.scope.authority_epoch
      || typeof recipient.public_key_b64 !== 'string'
      || typeof recipient.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(recipient.fingerprint)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified recovery checkpoint recipient.');
    }
    const publicKey = Buffer.from(recipient.public_key_b64, 'base64');
    if (publicKey.length !== 32 || publicKey.toString('base64') !== recipient.public_key_b64
      || createHash('sha256').update(publicKey).digest('hex') !== recipient.fingerprint) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The recovery checkpoint recipient key or fingerprint is invalid.');
    }
    return { ...recipient };
  }

  /** @param {unknown} envelope @param {string} [bodyJson] */
  async uploadRecoveryCheckpoint(envelope, bodyJson) {
    this.#requireSession();
    if (!plainObject(envelope) || envelope.format !== 'bar-local-recovery-checkpoint-v1' || envelope.version !== 1
      || !isUuid(envelope.package_id) || !plainObject(envelope.scope)
      || envelope.scope.business_id !== this.scope.business_id || envelope.scope.authority_id !== this.scope.authority_id
      || envelope.scope.authority_epoch !== this.scope.authority_epoch || envelope.scope.outlet_id !== this.scope.outlet_id
      || envelope.scope.device_id !== this.scope.device_id || !plainObject(envelope.sequence)
      || !Number.isSafeInteger(envelope.sequence.first) || !Number.isSafeInteger(envelope.sequence.last)
      || !Number.isSafeInteger(envelope.sequence.row_count) || !/^[a-f0-9]{64}$/.test(String(envelope.sequence.log_sha256 || ''))
      || typeof envelope.ciphertext_b64 !== 'string' || typeof envelope.ciphertext_sha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(envelope.ciphertext_sha256) || typeof envelope.signature_b64 !== 'string'
      || !Number.isFinite(Date.parse(String(envelope.exported_at || '')))) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The encrypted recovery checkpoint does not match this paired till scope.');
    }
    const exactBody = bodyJson === undefined ? canonicalJson({ checkpoint: envelope }) : bodyJson;
    let parsed;
    try { parsed = JSON.parse(exactBody); } catch {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The saved recovery checkpoint request is malformed.');
    }
    if (!plainObject(parsed) || !plainObject(parsed.checkpoint)
      || canonicalJson(parsed.checkpoint) !== canonicalJson(envelope)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The saved recovery checkpoint bytes do not match the signed envelope.');
    }
    const body = await this.#adminRequest('POST', '/v1/recovery/checkpoints', undefined, exactBody);
    const checkpoint = body.checkpoint;
    if (!['stored', 'replayed'].includes(String(body.outcome)) || !plainObject(checkpoint)
      || checkpoint.package_id !== envelope.package_id
      || checkpoint.business_id !== this.scope.business_id || checkpoint.authority_id !== this.scope.authority_id
      || checkpoint.authority_epoch !== this.scope.authority_epoch || checkpoint.outlet_id !== this.scope.outlet_id
      || checkpoint.device_id !== this.scope.device_id
      || !plainObject(checkpoint.sequence)
      || canonicalJson(checkpoint.sequence) !== canonicalJson(envelope.sequence)
      || checkpoint.ciphertext_sha256 !== envelope.ciphertext_sha256
      || typeof checkpoint.acknowledged_at !== 'string' || !Number.isFinite(Date.parse(checkpoint.acknowledged_at))) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The service did not acknowledge this exact recovery checkpoint.');
    }
    return body;
  }

  /** @param {unknown} reason */
  async adminAuthorizeJournalExport(reason) {
    if (typeof reason !== 'string' || reason.trim().length < 8 || reason.trim().length > 500) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter a reason of at least eight characters for the till-journal export.');
    }
    const body = await this.#adminRequest('POST', '/v1/admin/recovery/journal-export', {
      confirm: 'EXPORT_SIGNED_DEVICE_JOURNAL', reason: reason.trim()
    });
    if (!plainObject(body.result) || body.result.authorized !== true) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local authority did not confirm backup permission for the journal export.');
    }
    return body.result;
  }

  async probeHealthLive() {
    // This unauthenticated read is used only to distinguish an unreachable
    // service from a live service that must enforce owner capability. Any HTTP
    // response means the authority is reachable; malformed/non-live responses
    // fail closed and must never trigger the offline owner-key path.
    const response = await this.transport.request('GET', '/v1/health/live');
    if (!Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local Bar service returned no trustworthy reachability response.');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new LegacyBarLocalError('SERVICE_REACHABLE', 'The local Bar service responded but could not confirm health. Online authorization is required; offline recovery-key authorization is not available.', { status: response.status });
    }
    if (!plainObject(response.body) || response.body.ok !== true || response.body.status !== 'live' || response.body.service !== 'bar-local') {
      throw new LegacyBarLocalError('SERVICE_REACHABLE', 'The local Bar service responded with an unverified health result. Offline recovery-key authorization is not available.', { status: response.status });
    }
    return { reachable: true, status: response.status };
  }

  async adminBackups() {
    const body = await this.#adminRequest('GET', '/v1/admin/backup');
    if (body.command !== 'backup-list' || !Array.isArray(body.packages)
      || (body.latest !== null && !plainObject(body.latest))) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified backup list.');
    }
    return body;
  }

  /** @param {unknown} [request] */
  async adminRunBackup(request = {}) {
    const input = adminRequestBody(request, SETUP_BODY_KEYS, 'Backup request');
    let label = null;
    if (input.label !== undefined && input.label !== null) {
      if (typeof input.label !== 'string') {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'Backup label must be text.');
      }
      label = input.label.trim();
      if (label.length < 1 || label.length > 120) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'Backup label must be between 1 and 120 characters.');
      }
    }
    const body = await this.#adminRequest('POST', '/v1/admin/backup', label ? { label } : {});
    if (body.command !== 'backup' || !plainObject(body.backup)
      || typeof body.backup.file_name !== 'string' || !BACKUP_FILE_RE.test(body.backup.file_name)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service did not return a verifiable backup result.');
    }
    return body;
  }

  /** @param {unknown} request */
  async adminVerifyBackup(request) {
    const input = adminRequestBody(request, VERIFY_BODY_KEYS, 'Backup verification request');
    if (typeof input.file_name !== 'string') {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'A backup file name is required.');
    }
    const fileName = input.file_name.trim();
    if (fileName.length < 1 || fileName.length > 255 || !BACKUP_FILE_RE.test(fileName)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter the basename of a .blbkup or .blb backup package.');
    }
    const body = await this.#adminRequest('POST', '/v1/admin/backup/verify', { file_name: fileName });
    if (body.command !== 'backup-verify' || body.file_name !== fileName
      || body.integrity_verified !== true || typeof body.restore_verified !== 'boolean') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service return did not prove backup integrity for that exact package.');
    }
    return body;
  }

  /** @param {unknown} request */
  async adminRestoreDrill(request) {
    const input = adminRequestBody(request, RESTORE_DRILL_BODY_KEYS, 'Restore drill request');
    if (input.confirm !== 'RESTORE_DRILL') {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Type RESTORE_DRILL to confirm a restore drill.');
    }
    if (typeof input.file_name !== 'string' || !BACKUP_FILE_RE.test(input.file_name.trim())) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Choose the basename of a .blbkup or .blb backup package.');
    }
    const fileName = input.file_name.trim();
    if (fileName.length < 1 || fileName.length > 255) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter the basename of a .blbkup or .blb backup package.');
    }
    if (typeof input.authorized_by !== 'string' || input.authorized_by.trim().length < 3 || input.authorized_by.trim().length > 120) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The authorising owner or manager name must be between 3 and 120 characters.');
    }
    if (typeof input.reason !== 'string' || input.reason.trim().length < 8 || input.reason.trim().length > 500) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'A restore drill reason of 8 to 500 characters is required.');
    }
    const body = await this.#adminRequest('POST', '/v1/admin/backup/restore-drill', {
      confirm: 'RESTORE_DRILL',
      file_name: fileName,
      authorized_by: input.authorized_by.trim(),
      reason: input.reason.trim()
    });
    if (body.command !== 'backup-restore-drill' || body.status !== 'verified'
      || body.file_name !== fileName || !plainObject(body.verification)
      || typeof body.evidence_path !== 'string' || body.pitr_available !== false) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service did not return verified, timestamped restore drill evidence.');
    }
    return body;
  }

  async adminCreateSupportSnapshot() {
    const body = await this.#adminRequest('POST', '/v1/admin/support-snapshot', {});
    const snapshot = body.snapshot;
    if (!plainObject(snapshot) || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1
      || typeof snapshot.payload_hash !== 'string' || !/^[0-9a-f]{64}$/.test(snapshot.payload_hash)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service did not return a verified support snapshot.');
    }
    return body;
  }

  async adminGetSupportSnapshot() {
    const body = await this.#adminRequest('GET', '/v1/admin/support-snapshot');
    const snapshot = body.snapshot;
    if (snapshot !== null && (!plainObject(snapshot) || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1
      || typeof snapshot.payload_hash !== 'string' || !/^[0-9a-f]{64}$/.test(snapshot.payload_hash))) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified support snapshot.');
    }
    return body;
  }

  async adminReplicationStatus() {
    const body = await this.#adminRequest('GET', '/v1/admin/replication');
    if (body.command !== 'replication-status'
      || !plainObject(body.replication) || !plainObject(body.config)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an incomplete replication status.');
    }
    return body;
  }

  /** @param {unknown} request */
  async adminSetDurability(request) {
    const input = adminRequestBody(request, DURABILITY_BODY_KEYS, 'Durability request');
    if (!ADMIN_DURABILITY_PROFILES.has(input.profile)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Durability profile must be single_host or synchronous_one_standby.');
    }
    const body = await this.#adminRequest('POST', '/v1/admin/replication/durability', { profile: input.profile });
    if (body.command !== 'replication-durability' || body.profile !== input.profile) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service did not confirm the requested durability profile.');
    }
    return body;
  }

  /** @param {unknown} request */
  async adminSwitchover(request) {
    const input = adminRequestBody(request, SWITCHOVER_BODY_KEYS, 'Switchover request');
    if (input.confirm !== 'SWITCHOVER') {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Switchover confirmation must be the exact value SWITCHOVER.');
    }
    if (typeof input.reason !== 'string') {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'A switchover reason is required.');
    }
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 500) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Switchover reason must be between 3 and 500 characters.');
    }
    this.#requireSession();
    const response = await this.transport.request('POST', '/v1/admin/replication/switchover', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      body: { confirm: 'SWITCHOVER', reason }
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status === 409 && plainObject(response.body) && plainObject(response.body.recovery)) {
      const recovery = response.body.recovery;
      const guidance = typeof recovery.message === 'string' ? recovery.message : 'Keep all clients stopped and complete manual recovery.';
      throw new LegacyBarLocalError(failure ? failure.code : 'REPLICATION_SWITCHOVER_FAILED',
        `${failure ? failure.message : 'The local replication switchover did not complete.'} ${guidance}`,
        { status: response.status, retry_same_operation: false });
    }
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status),
        failure ? failure.message : message(response.body), { status: response.status });
    }
    const body = /** @type {LegacyObjectView|null|undefined} */ (response.body);
    if (!plainObject(body) || body.ok !== true || body.command !== 'replication-switchover'
      || !plainObject(body.promoted) || typeof body.client_repoint_required !== 'boolean') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service did not return a verified switchover result.');
    }
    return body;
  }

  async adminUpdateStatus() {
    const body = await this.#adminRequest('GET', '/v1/admin/update');
    if (body.command !== 'update-status' || typeof body.service_version !== 'string'
      || typeof body.update_available !== 'boolean' || typeof body.automatic_install_supported !== 'boolean') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an incomplete update status.');
    }
    return body;
  }

  /**
   * Cloud-sync status from the local authority. Only a receiver `ingested`
   * acknowledgement advances the acknowledged watermark; a saved local export
   * is not an upload and is not shown as accepted.
   */
  async adminCloudSyncStatus() {
    const body = await this.#adminRequest('GET', '/v1/admin/cloud-sync');
    if (body.command !== 'cloud-sync-status') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified cloud synchronisation response.');
    }
    return { ...body, status: validateCloudSyncStatus(body.status) };
  }

  /** @param {unknown} request */
  async adminCloudSyncConfig(request) {
    const input = adminRequestBody(request, CLOUD_SYNC_CONFIG_BODY_KEYS, 'Cloud synchronisation configuration');
    /** @type {Record<string, unknown>} */
    const payload = {};
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'Cloud synchronisation enabled must be true or false.');
      }
      payload.enabled = input.enabled;
    }
    if (input.receiver_url !== undefined) {
      if (input.receiver_url !== null && typeof input.receiver_url !== 'string') {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'The receiver URL must be text or empty.');
      }
      let receiverUrl = input.receiver_url === null ? null : input.receiver_url.trim();
      if (receiverUrl !== null) {
        if (receiverUrl.length < 1 || receiverUrl.length > 500) {
          throw new LegacyBarLocalError('VALIDATION_FAILED', 'The receiver URL must be between 1 and 500 characters.');
        }
        let parsed;
        try { parsed = new URL(receiverUrl); } catch {
          throw new LegacyBarLocalError('VALIDATION_FAILED', 'The receiver URL must be a valid http or https address.');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new LegacyBarLocalError('VALIDATION_FAILED', 'The receiver URL must use http or https.');
        }
        receiverUrl = parsed.toString();
      }
      payload.receiver_url = receiverUrl;
    }
    if (input.schedule_mode !== undefined) {
      if (input.schedule_mode !== 'fifteen_minutes' && input.schedule_mode !== 'daily') {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'The schedule must be fifteen_minutes or daily.');
      }
      payload.schedule_mode = input.schedule_mode;
    }
    if (input.daily_at !== undefined && input.daily_at !== null) {
      if (typeof input.daily_at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.daily_at)) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'The daily sync time must use 24-hour HH:MM, for example 23:30.');
      }
      payload.daily_at = input.daily_at;
    }
    if (input.batch_limit !== undefined) {
      if (!Number.isInteger(input.batch_limit) || /** @type {number} */ (input.batch_limit) < 1 || /** @type {number} */ (input.batch_limit) > 1000) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'The batch limit must be a whole number between 1 and 1000.');
      }
      payload.batch_limit = input.batch_limit;
    }
    if (input.signing_key_id !== undefined) {
      if (input.signing_key_id !== null && (typeof input.signing_key_id !== 'string'
        || input.signing_key_id.trim().length < 1 || input.signing_key_id.trim().length > 120)) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'The signing key identifier must be text between 1 and 120 characters, or empty.');
      }
      payload.signing_key_id = input.signing_key_id === null ? null : input.signing_key_id.trim();
    }
    const body = await this.#adminRequest('POST', '/v1/admin/cloud-sync/config', payload);
    if (body.command !== 'cloud-sync-config') {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified cloud synchronisation configuration response.');
    }
    return { ...body, status: validateCloudSyncStatus(body.status) };
  }

  /**
   * Requests one bounded upload pass. A failed pass is a reported operational
   * result with its durable status, not a fabricated success and not an
   * unverifiable refusal.
   */
  /** @param {unknown} [request] */
  async adminCloudSyncRun(request = {}) {
    const input = adminRequestBody(request, new Set(['final']), 'Cloud synchronisation run request');
    if (input.final !== undefined && typeof input.final !== 'boolean') {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'final must be true or false.');
    }
    this.#requireSession();
    const response = await this.transport.request('POST', '/v1/admin/cloud-sync/run', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      body: input.final === true ? { final: true } : {}
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status),
        failure ? failure.message : message(response.body), { status: response.status });
    }
    if (!plainObject(response.body) || response.body.command !== 'cloud-sync-run'
      || !CLOUD_SYNC_RUN_STATES.has(response.body.status)
      || (response.body.ok !== undefined && typeof response.body.ok !== 'boolean')) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified cloud synchronisation run result.');
    }
    return {
      ...response.body,
      status_detail: response.body.status_detail === undefined || response.body.status_detail === null
        ? null
        : validateCloudSyncStatus(response.body.status_detail)
    };
  }

  /** @param {string} method @param {string} pathname @param {unknown} [body] @param {string} [bodyJson] @returns {Promise<LegacyObjectView>} */
  async #adminRequest(method, pathname, body, bodyJson) {
    this.#requireSession();
    const response = await this.transport.request(method, pathname, {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      ...(body === undefined ? {} : { body }),
      ...(bodyJson === undefined ? {} : { bodyJson })
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status),
        failure ? failure.message : message(response.body), { status: response.status });
    }
    if (!plainObject(response.body) || response.body.ok !== true) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified administration response.');
    }
    return response.body;
  }

  /** @param {unknown} name @param {unknown} [filters] */
  async query(name, filters = {}) {
    this.#requireSession();
    this.#assertAllowedQuery(name);
    if (!plainObject(filters)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Query filters must be a plain object.');
    }
    const response = await this.transport.request('POST', `/v1/queries/${encodeURIComponent(name)}`, {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      body: { contract_version: 1, authority_id: this.scope.authority_id, authority_epoch: this.scope.authority_epoch, filters }
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status), failure ? failure.message : message(response.body), { status: response.status });
    }
    const body = response.body;
    if (!plainObject(body) || body.ok !== true || (body.query !== undefined && body.query !== name)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified query response.', { status: response.status });
    }
    return body;
  }

  /** @param {number} [after] @param {number} [limit] */
  async events(after = 0, limit = 200) {
    this.#requireSession();
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The local menu event cursor is invalid.');
    }
    const response = await this.transport.request('GET', '/v1/events', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      query: { after: String(after), limit: String(limit) }
    });
    const body = response.body;
    const failure = serviceFailure(body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(body, response.status), failure ? failure.message : message(body), { status: response.status });
    }
    if (!plainObject(body) || body.ok !== true || !Array.isArray(body.events)
      || !Number.isSafeInteger(body.next_cursor) || /** @type {number} */ (body.next_cursor) < 0
      || typeof body.gap_detected !== 'boolean'
      || !body.scope
      || (/** @type {LegacyObjectView} */ (body.scope)).business_id !== this.scope.business_id
      || (/** @type {LegacyObjectView} */ (body.scope)).outlet_id !== this.scope.outlet_id
      || (/** @type {LegacyObjectView} */ (body.scope)).device_id !== this.scope.device_id) {
      throw new LegacyBarLocalError('EVENT_FEED_INVALID', 'The local Bar event feed is incomplete or outside this paired device scope.');
    }
    for (const [index, event] of /** @type {unknown[]} */ (body.events).entries()) {
      if (!plainObject(event) || !Number.isSafeInteger(event.commit_sequence) || /** @type {number} */ (event.commit_sequence) < 0
        || !Number.isSafeInteger(event.event_index) || /** @type {number} */ (event.event_index) < 0
        || typeof event.event_type !== 'string' || event.event_type.length > 120) {
        throw new LegacyBarLocalError('EVENT_FEED_INVALID', `The local Bar event at position ${index} is malformed.`);
      }
    }
    if (body.gap_detected && (!Number.isSafeInteger(body.retention_floor_sequence) || /** @type {number} */ (body.retention_floor_sequence) < 0)) {
      throw new LegacyBarLocalError('EVENT_FEED_INVALID', 'The incomplete local event feed has no safe full-refresh cursor.');
    }
    if (!body.gap_detected && /** @type {number} */ (body.next_cursor) < after) {
      throw new LegacyBarLocalError('EVENT_FEED_INVALID', 'The local menu event cursor moved backwards.');
    }
    return body;
  }

  // F28 capabilities handshake (parity with the Modern client): refuse
  // readiness when the paired Main Server is an older/different build.
  async #assertServiceCapabilities() {
    if (this._capabilitiesPromise) return this._capabilitiesPromise;
    this._capabilitiesPromise = (async () => {
      const updateRequired = () => new LegacyBarLocalError(
        'LOCAL_SERVICE_UPDATE_REQUIRED',
        'The Main Server is incompatible with this app. Ask an authorized Windows administrator to upgrade the existing Bar service after reconciling every till and closing shifts and tabs. Preserve the database and verified backup. No sale was taken.'
      );
      let body;
      try {
        const response = await this.transport.request('GET', '/v1/capabilities', {
          sessionToken: this.sessionToken,
          deviceToken: this.scope.deviceToken,
          deviceId: this.scope.device_id
        });
        body = response.body;
      } catch { throw updateRequired(); }
      if (!body || typeof body !== 'object' || body.ok !== true || body.service !== 'bar-local'
        || typeof body.migration_version !== 'string' || !/^\d{4}_/.test(body.migration_version) || body.migration_version < '0296'
        || body.command_count !== 161 || body.query_count !== 109) {
        throw updateRequired();
      }
      return body;
    })();
    try { return await this._capabilitiesPromise; } catch (error) { this._capabilitiesPromise = null; throw error; }
  }

  async healthReady() {
    this.#requireSession();
    const response = await this.transport.request('GET', '/v1/health/ready', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id
    });
    if (!response.body || typeof (/** @type {LegacyObjectView} */ (response.body)).ready !== 'boolean'
      || !Array.isArray((/** @type {LegacyObjectView} */ (response.body)).blockers)
      || (/** @type {LegacyObjectView} */ (response.body)).authority_id !== this.scope.authority_id
      || (/** @type {LegacyObjectView} */ (response.body)).authority_epoch !== this.scope.authority_epoch
      || (/** @type {LegacyObjectView} */ (response.body)).business_id !== this.scope.business_id
      || (/** @type {LegacyObjectView} */ (response.body)).outlet_id !== this.scope.outlet_id) {
      const bodyView = (response.body && typeof response.body === 'object') ? /** @type {LegacyObjectView} */ (response.body) : {}
      const nested = (bodyView.error && typeof bodyView.error === 'object') ? /** @type {LegacyObjectView} */ (bodyView.error) : bodyView
      const code = typeof nested.code === 'string' && nested.code ? nested.code : 'READINESS_INVALID'
      const message = typeof nested.message === 'string' && nested.message ? nested.message : 'The local service returned an invalid readiness response.'
      throw new LegacyBarLocalError(code, message, { status: response.status });
    }
    await this.#assertServiceCapabilities();
    return /** @type {LegacyObjectView} */ (response.body);
  }

  /** @param {unknown} command @param {unknown} payload @param {unknown} pin @param {unknown} [options] */
  async requestApproval(command, payload, pin, options = {}) {
    this.#requireSession();
    this.#assertAllowedCommand(command);
    if (!plainObject(payload)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'Approval payload must be an object.');
    if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'Enter the approving manager’s numeric PIN.');
    if (!plainObject(options) || (options.operationId !== undefined && !isUuid(options.operationId))) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Approval operation identity is invalid.');
    }
    const envelope = {
      contract_version: 1,
      authority_id: this.scope.authority_id,
      authority_epoch: this.scope.authority_epoch,
      business_id: this.scope.business_id,
      outlet_id: this.scope.outlet_id,
      device_id: this.scope.device_id,
      operation_id: options.operationId || randomUuid(),
      command,
      payload_version: 1,
      payload,
      expected_versions: options.expectedVersions || {},
      dependencies: options.dependencies || [],
      client_occurred_at: new Date().toISOString()
    };
    const capability = APPROVAL_CAPABILITY_BY_COMMAND[command];
    if (!capability) throw new LegacyBarLocalError('VALIDATION_FAILED', 'This local workflow has no registered approval capability.');
    const saleDiscountApproval = command === 'sale.commit' && plainObject(payload) && payload.discount_percent !== undefined;
    const response = await this.transport.request('POST', '/v1/approvals', {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id,
      body: {
        operation: envelope,
        capability,
        pin,
        target_type: command === 'sale.comp' ? 'sale_comp' : saleDiscountApproval ? 'sale_discount' : command,
        ...(command === 'sale.comp' || saleDiscountApproval ? { target_id: envelope.operation_id } : {})
      }
    });
    const failure = serviceFailure(response.body, response.status);
    if (response.status < 200 || response.status >= 300 || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status), failure ? failure.message : message(response.body), { status: response.status });
    }
    const body = response.body;
    if (!plainObject(body) || body.ok !== true || !isUuid(body.approval_id)
      || body.operation_hash !== operationPayloadHash(envelope)) {
      throw new LegacyBarLocalError('APPROVAL_SCOPE_MISMATCH', 'The local authority did not prove that approval is bound to this exact operation.');
    }
    return { approval_id: body.approval_id, operation_id: envelope.operation_id, expires_in: body.expires_in };
  }

  /** @param {unknown} command @param {unknown} payload @param {unknown} [options] */
  async command(command, payload, options = {}) {
    this.#requireSession();
    this.#assertAllowedCommand(command);
    if (!plainObject(payload)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'A registered command and object payload are required.');
    }
    if (!plainObject(options)) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'Command options must be a plain object.');
    }
    const operationId = options.operationId || randomUuid();
    if (!isUuid(operationId)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'operationId must be a UUID.');
    const envelope = {
      contract_version: 1,
      authority_id: this.scope.authority_id,
      authority_epoch: this.scope.authority_epoch,
      business_id: this.scope.business_id,
      outlet_id: this.scope.outlet_id,
      device_id: this.scope.device_id,
      operation_id: operationId,
      command,
      payload_version: 1,
      payload,
      expected_versions: options.expectedVersions || {},
      dependencies: options.dependencies || [],
      client_occurred_at: new Date().toISOString()
    };
    const hash = operationPayloadHash(envelope);
    const prior = this.journal.getIntent(operationId);
    if (prior && prior.payload_hash !== hash) {
      throw new IntentJournalError('IDEMPOTENCY_PAYLOAD_CONFLICT', 'This operation ID already belongs to a different local command.');
    }
    if (prior && (prior.device_id !== this.scope.device_id || prior.authority_id !== this.scope.authority_id
      || prior.authority_epoch !== this.scope.authority_epoch || prior.business_id !== this.scope.business_id
      || prior.outlet_id !== this.scope.outlet_id)) {
      throw new LegacyBarLocalError('WRONG_AUTHORITY', 'The saved operation belongs to a different authority or device.', { operation_id: operationId });
    }
    if (prior && prior.state === 'committed') {
      return { ok: true, outcome: 'committed_local', replayed: true, operation_id: operationId, receipt: prior.receipt, result: prior.result };
    }
    if (prior && prior.state === 'refused') {
      return { ok: false, outcome: 'refused', replayed: true, operation_id: operationId, error: prior.error };
    }
    const unresolved = this.journal.listOpenIntents().find((intent) => intent.operation_id !== operationId);
    if (unresolved) {
      throw new LegacyBarLocalError('UNRESOLVED_OPERATION', 'Resolve the earlier local operation with its original ID before starting another operation.', {
        operation_id: unresolved.operation_id, retry_same_operation: true
      });
    }
    if (!prior) {
      if (!isUuid(this.sessionStaffId)) throw new LegacyBarLocalError('AUTH_REQUIRED', 'The authenticated staff identity is unavailable. The operation was not sent or saved.');
      this.journal.createIntent({ operationId, envelope, payloadHash: hash, authorityMode: INTENT_AUTHORITY_MODE, actorStaffId: this.sessionStaffId });
      this.#notifyJournalChanged();
    }
    return this.#dispatch(operationId);
  }

  /**
   * Live customer-display previews are replaceable presentation state. Send
   * them through the authenticated, outlet/device-scoped local command, but
   * keep them out of the durable financial operation journal. The service
   * returns only presentation_updated for live baskets; committed receipts
   * continue to be published from the saved sale identity.
   * @param {unknown} snapshot
   */
  writeCustomerDisplay(snapshot) {
    this.#requireSession();
    if (!plainObject(snapshot) || !Array.isArray(snapshot.items) || snapshot.items.length > 200) {
      throw new LegacyBarLocalError('VALIDATION_FAILED', 'The customer display preview is incomplete or too large.');
    }
    const label = (value, max, name) => {
      if (value === null || value === undefined || value === '') return null;
      if (typeof value !== 'string' || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', `The customer display ${name} is invalid.`);
      }
      return value.trim() || null;
    };
    const items = snapshot.items.map((item) => {
      if (!plainObject(item)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display item is invalid.');
      const itemName = label(item.item_name, 180, 'item name');
      const quantity = Number(item.quantity);
      if (!itemName || !Number.isFinite(quantity) || quantity <= 0) {
        throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display item needs a name and positive quantity.');
      }
      /** @type {Record<string, unknown>} */
      const row = { item_name: itemName, quantity };
      if (item.unit_price !== null && item.unit_price !== undefined) {
        const unitPrice = Number(item.unit_price);
        if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display item price is invalid.');
        row.unit_price = unitPrice;
      }
      if (item.modifiers !== undefined && item.modifiers !== null) {
        if (!Array.isArray(item.modifiers) || item.modifiers.length > 40) throw new LegacyBarLocalError('VALIDATION_FAILED', 'Customer display modifiers are invalid.');
        row.modifiers = item.modifiers.map((modifier) => {
          if (!plainObject(modifier)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display modifier is invalid.');
          const name = label(modifier.name || modifier.group, 120, 'modifier');
          if (!name) throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display modifier needs a name.');
          /** @type {Record<string, unknown>} */
          const clean = { name };
          if (modifier.price !== null && modifier.price !== undefined) {
            const price = Number(modifier.price);
            if (!Number.isFinite(price) || price < 0) throw new LegacyBarLocalError('VALIDATION_FAILED', 'A customer display modifier price is invalid.');
            clean.price = price;
          }
          return clean;
        });
      } else row.modifiers = [];
      if (item.item_notes !== null && item.item_notes !== undefined && item.item_notes !== '') {
        if (typeof item.item_notes !== 'string' || item.item_notes.length > 500) throw new LegacyBarLocalError('VALIDATION_FAILED', 'Customer display notes are invalid.');
        row.item_notes = item.item_notes;
      }
      return row;
    });
    const payload = {
      source: 'live_basket',
      table_name: label(snapshot.table_name, 120, 'table name'),
      staff_name: label(snapshot.staff_name, 120, 'staff name'),
      items,
      sale_id: null,
      cash_received: null,
      change_due: null,
      message: null
    };
    const run = this.displayWriteChain.then(async () => {
      this.#requireSession();
      const operationId = randomUuid();
      const envelope = {
        contract_version: 1,
        authority_id: this.scope.authority_id,
        authority_epoch: this.scope.authority_epoch,
        business_id: this.scope.business_id,
        outlet_id: this.scope.outlet_id,
        device_id: this.scope.device_id,
        operation_id: operationId,
        command: 'customer_display.write',
        payload_version: 1,
        payload,
        expected_versions: {},
        dependencies: [],
        client_occurred_at: new Date().toISOString()
      };
      const response = await this.transport.request('POST', '/v1/commands', {
        sessionToken: this.sessionToken,
        deviceToken: this.scope.deviceToken,
        deviceId: this.scope.device_id,
        body: { operation: envelope }
      });
      const failure = serviceFailure(response.body, response.status);
      if (response.status < 200 || response.status >= 300 || failure) {
        throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status), failure ? failure.message : message(response.body), { status: response.status });
      }
      const body = response.body;
      const result = plainObject(body) && plainObject(body.result) ? body.result : null;
      if (!plainObject(body) || body.ok !== true || body.outcome !== 'presentation_updated' || !result
        || result.authority_id !== this.scope.authority_id
        || result.authority_epoch !== this.scope.authority_epoch
        || result.business_id !== this.scope.business_id
        || result.outlet_id !== this.scope.outlet_id
        || result.device_id !== this.scope.device_id
        || typeof result.display_id !== 'string' || !UUID_RE.test(result.display_id)
        || typeof result.updated_at !== 'string' || Number.isNaN(Date.parse(result.updated_at))) {
        throw new LegacyBarLocalError('DISPLAY_RESULT_UNVERIFIED', 'The local authority did not confirm this device-scoped display update.');
      }
      return { success: true, outcome: 'presentation_updated', result };
    });
    this.displayWriteChain = run.catch(() => {});
    return run;
  }

  /** @param {unknown} operationId */
  async retry(operationId) {
    const intent = this.#requireScopedIntent(operationId);
    if (intent.state === 'committed') return { ok: true, outcome: 'committed_local', replayed: true, operation_id: operationId, receipt: intent.receipt, result: intent.result };
    if (intent.state === 'refused') return { ok: false, outcome: 'refused', operation_id: operationId, error: intent.error };
    this.#requireSession();
    return this.#dispatch(operationId);
  }

  /**
   * Resolve an unresolved operation from the authority's own record without
   * re-submitting it. The journal only moves to a terminal state when the
   * service returns a receipt or refusal that proves this exact operation.
   */
  /** @param {unknown} operationId */
  async resolve(operationId) {
    this.#requireSession();
    if (!isUuid(operationId)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'operationId must be a UUID.');
    const intent = this.#requireScopedIntent(operationId);
    if (intent.state === 'committed') return { ok: true, outcome: 'committed_local', replayed: true, resolved: true, operation_id: operationId, receipt: intent.receipt, result: intent.result };
    if (intent.state === 'refused') return { ok: false, outcome: 'refused', replayed: true, resolved: true, operation_id: operationId, error: intent.error };
    const status = await this.getOperation(operationId);
    if (status.status === 'committed') {
      const receipt = status.receipt;
      if (!validReceipt(receipt, intent, operationId) || !plainObject(status.result)) {
        throw new LegacyBarLocalError('RECEIPT_INVALID', 'The local service did not prove this operation committed under the paired authority. Keep this operation and retry the same ID.', {
          operation_id: operationId, retry_same_operation: true, outcome_unknown: true
        });
      }
      this.journal.markCommitted(operationId, { receipt, result: status.result });
      this.#notifyJournalChanged();
      return { ok: true, outcome: 'committed_local', replayed: true, resolved: true, operation_id: operationId, receipt, result: status.result };
    }
    if (status.status === 'refused') {
      const refusal = status.error;
      if (!plainObject(refusal) || typeof refusal.code !== 'string' || refusal.code.length < 1
        || typeof refusal.message !== 'string' || refusal.message.length < 1
        || refusal.retry_same_operation === true) {
        throw new LegacyBarLocalError('REFUSAL_INVALID', 'The local service returned an unverified refusal. Keep this operation and retry the same ID.', {
          operation_id: operationId, retry_same_operation: true, outcome_unknown: true
        });
      }
      const error = { code: refusal.code, message: refusal.message, retry_same_operation: false, requires_manager: refusal.requires_manager === true };
      this.journal.markRefused(operationId, error);
      this.#notifyJournalChanged();
      return { ok: false, outcome: 'refused', replayed: true, resolved: true, operation_id: operationId, error };
    }
    return { ok: true, outcome: 'executing', resolved: false, operation_id: operationId, status: 'executing' };
  }

  /** @param {unknown} operationId */
  async getOperation(operationId) {
    this.#requireSession();
    if (!isUuid(operationId)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'operationId must be a UUID.');
    const response = await this.transport.request('GET', `/v1/operations/${encodeURIComponent(operationId)}`, {
      sessionToken: this.sessionToken,
      deviceToken: this.scope.deviceToken,
      deviceId: this.scope.device_id
    });
    // A refused operation record carries an `error` field inside a successful
    // status response. That is the outcome being queried, not an HTTP failure.
    const succeeded = response.status >= 200 && response.status < 300
      && plainObject(response.body) && response.body.ok === true;
    const failure = succeeded ? null : serviceFailure(response.body, response.status);
    if (!succeeded || failure) {
      throw new LegacyBarLocalError(failure ? failure.code : machineCode(response.body, response.status), failure ? failure.message : message(response.body), { status: response.status, operation_id: operationId });
    }
    const body = response.body;
    if (!plainObject(body)
      || (body.operation_id !== undefined && body.operation_id !== operationId)
      || !/** @type {unknown[]} */ (['executing', 'committed', 'refused']).includes(body.status)) {
      throw new LegacyBarLocalError('INVALID_RESPONSE', 'The local service returned an unverified operation status.', { status: response.status, operation_id: operationId });
    }
    return body;
  }

  /** @param {unknown} operationId */
  #requireScopedIntent(operationId) {
    if (!isUuid(operationId)) throw new LegacyBarLocalError('VALIDATION_FAILED', 'operationId must be a UUID.');
    const intent = this.journal.getIntent(operationId);
    if (!intent) throw new LegacyBarLocalError('OPERATION_NOT_FOUND', 'The original local operation is not in this till journal.', { operation_id: operationId });
    if (intent.device_id !== this.scope.device_id || intent.authority_id !== this.scope.authority_id
      || intent.authority_epoch !== this.scope.authority_epoch || intent.business_id !== this.scope.business_id
      || intent.outlet_id !== this.scope.outlet_id) {
      throw new LegacyBarLocalError('WRONG_AUTHORITY', 'The saved operation belongs to a different authority or device.', { operation_id: operationId });
    }
    return intent;
  }

  #requireSession() {
    if (!this.sessionToken) throw new LegacyBarLocalError('AUTH_REQUIRED', 'Log in to the local Bar authority first.');
  }

  #notifyJournalChanged() {
    try { this.onJournalChanged?.(); } catch { /* Recovery upload never interrupts local trading. */ }
  }

  /** @param {unknown} command @returns {asserts command is string} */
  #assertAllowedCommand(command) {
    if (typeof command !== 'string' || !ALLOWED_COMMANDS.has(command)) {
      throw new LegacyBarLocalError('COMMAND_NOT_REGISTERED', 'This command is not registered for local Bar authority.');
    }
  }

  /** @param {unknown} name @returns {asserts name is string} */
  #assertAllowedQuery(name) {
    if (typeof name !== 'string' || !ALLOWED_QUERIES.has(name)) {
      throw new LegacyBarLocalError('QUERY_NOT_REGISTERED', 'This query is not registered for local Bar authority.');
    }
  }

  /** @param {string} operationId */
  async #dispatch(operationId) {
    let intent = this.journal.getIntent(operationId);
    if (!intent) throw new LegacyBarLocalError('OPERATION_NOT_FOUND', 'The original local operation is missing.', { operation_id: operationId });
    // F03: repair a pre-quote tab.settle intent (journalled before the
    // settlement quote was required) by attaching the tab's current server
    // quote under the SAME operation_id before dispatch. The original body
    // never reached the server (validation refused it), so no server-side
    // payload binding exists to break.
    if (intent.command === 'tab.settle' && intent.envelope?.payload && !intent.envelope.payload.quote_hash
      && intent.envelope.payload.tab_id && Number.isSafeInteger(Number(intent.envelope.payload.expected_version))
      && typeof this.journal.repairTabSettleQuote === 'function') {
      const payload = intent.envelope.payload;
      const quoteResult = await this.query('tabs.settlement_quote', {
        tab_id: payload.tab_id, expected_version: payload.expected_version,
        tip_amount: typeof payload.tip_amount === 'string' ? payload.tip_amount : '0.00'
      });
      const quoteHash = quoteResult?.data?.quote_hash;
      if (typeof quoteHash === 'string' && /^[0-9a-f]{64}$/.test(quoteHash)) {
        this.journal.repairTabSettleQuote(operationId, {
          ...intent.envelope, payload: { ...payload, quote_hash: quoteHash }
        });
        intent = this.journal.getIntent(operationId);
      }
    }
    this.journal.beginAttempt(operationId);
    this.#notifyJournalChanged();
    try {
      const response = await this.transport.request('POST', '/v1/commands', {
        sessionToken: this.sessionToken,
        deviceToken: this.scope.deviceToken,
        deviceId: this.scope.device_id,
        body: intent.envelope
      });
      const body = response.body;
      const failure = serviceFailure(body, response.status);
      const terminalRefusal = failure
        && plainObject(body)
        && body.ok !== true
        && body.outcome === 'refused'
        && failure.has_retry_flag
        && failure.retry_same_operation === false
        && failure.has_message
        && !AMBIGUOUS_ERROR_CODES.has(failure.code)
        && !ambiguousStatus(response.status)
        && (failure.operation_id === null || failure.operation_id === operationId);
      if (terminalRefusal) {
        const error = {
          code: failure.code,
          message: failure.message,
          retry_same_operation: false,
          requires_manager: failure.requires_manager
        };
        this.journal.markRefused(operationId, error);
        this.#notifyJournalChanged();
        return {
          ok: false,
          outcome: 'refused',
          replayed: false,
          operation_id: operationId,
          error,
          correlation_id: failure.correlation_id
        };
      }
      if (response.status >= 200 && response.status < 300 && plainObject(body)
        && body.ok === true && body.outcome === 'committed_local') {
        const receiptMatches = body.operation_id === operationId
          && validReceipt(body.receipt, intent, operationId)
          && plainObject(body.result);
        if (receiptMatches) {
          this.journal.markCommitted(operationId, body);
          this.#notifyJournalChanged();
          return body;
        }
        this.journal.markUncertain(operationId, { code: 'RECEIPT_INVALID', message: 'The service response did not prove this operation committed under the paired authority.' });
        this.#notifyJournalChanged();
        throw new LegacyBarLocalError('RECEIPT_INVALID', 'The local service returned an unverified receipt. Keep this operation and retry the same operation ID after checking its status.', {
          status: response.status, retry_same_operation: true, operation_id: operationId, outcome_unknown: true
        });
      }
      const uncertain = ambiguousStatus(response.status)
        || !plainObject(body)
        || body.outcome === 'executing'
        || (failure !== null && (failure.retry_same_operation || AMBIGUOUS_ERROR_CODES.has(failure.code)))
        || (failure !== null && !failure.has_retry_flag);
      const code = failure ? failure.code : machineCode(body, response.status);
      const text = failure ? failure.message : message(body);
      if (uncertain) {
        this.journal.markUncertain(operationId, { code, message: text });
        this.#notifyJournalChanged();
        throw new LegacyBarLocalError(code, text, { status: response.status, retry_same_operation: true, operation_id: operationId, outcome_unknown: true });
      }
      // An unexpected but non-ambiguous envelope is still not proof of a
      // terminal refusal; keep the original intent for same-ID recovery.
      this.journal.markUncertain(operationId, { code, message: text });
      this.#notifyJournalChanged();
      throw new LegacyBarLocalError(code, text, { status: response.status, retry_same_operation: true, operation_id: operationId, outcome_unknown: true });
    } catch (error) {
      if (error instanceof LegacyBarLocalError && error.operation_id === operationId && error.outcome_unknown) throw error;
      // beginAttempt was durable before send. A failed checkpoint must not
      // erase the original operation ID or turn an ambiguous send into refusal.
      const errorView = /** @type {LegacyCaughtErrorView} */ (error);
      try { this.journal.markUncertain(operationId, { code: errorView.code || 'SERVICE_UNAVAILABLE', message: errorView.message || 'Local outcome is unknown.' }); this.#notifyJournalChanged(); } catch {}
      // Preserve the original Error-constructor coercion after all arguments, including status, are read. This erased view does not coerce the caught value.
      throw new LegacyBarLocalError(errorView.code || 'UNKNOWN_OUTCOME', /** @type {string} */ (errorView.message || 'The local outcome is unknown; retry the same operation.'), {
        status: errorView.status,
        retry_same_operation: true,
        operation_id: operationId,
        outcome_unknown: true
      });
    }
  }
}
