// @ts-check
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { encodeJournalRecord, decodeJournalRecord, hasJournalSecret, protectExistingJournal } from '../../../../src/shared/barLocalJournalProtection.js';

export const INTENT_JOURNAL_VERSION = 1;
export const INTENT_AUTHORITY_MODE = 'bar_local';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{64}$/;
const TERMINAL_STATES = new Set(['committed', 'refused']);
const ALLOWED_TRANSITIONS = Object.freeze({
  pending: new Set(['submitting', 'uncertain', 'refused']),
  // A till can die between writing `submitting` and receiving the reply. The
  // same operation identifier must be re-attempted after restart, never re-keyed.
  submitting: new Set(['submitting', 'committed', 'refused', 'uncertain']),
  uncertain: new Set(['submitting', 'committed', 'refused']),
  committed: new Set(),
  refused: new Set()
});

/** @param {unknown} value @returns {value is string} */
export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function randomUuid() {
  const runtime = /** @type {typeof globalThis & {crypto?: {randomUUID?: () => string}}} */ (globalThis);
  if (runtime.crypto && typeof runtime.crypto.randomUUID === 'function') {
    return runtime.crypto.randomUUID();
  }
  return crypto.randomUUID();
}

/**
 * @param {string} text
 * @returns {boolean}
 */
/** @param {string} text */
function hasUnpairedSurrogate(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Canonical JSON accepts arbitrary input and rejects unsupported structures
 * while walking them; the input is deliberately unknown until each branch is
 * narrowed here.
 * @param {unknown} value
 * @param {string} location
 * @param {Set<object>} seen
 * @returns {string}
 */
function canonicalValue(value, location, seen) {
  if (value === null) return 'null';
  const type = typeof value;
  if (typeof value === 'string') {
    if (hasUnpairedSurrogate(value)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} contains an unpaired UTF-16 surrogate`);
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} must be a safe integer; use decimal strings for money`);
    }
    return String(value);
  }
  if (typeof value === 'undefined') {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} is undefined`);
  }
  if (type !== 'object' || value === null) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} has unsupported type ${type}`);
  }
  if (seen.has(value)) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} contains a cycle`);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      /** @type {string[]} */
      const parts = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!(index in value)) {
          throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location}[${index}] is a sparse array hole`);
        }
        parts.push(canonicalValue(value[index], `${location}[${index}]`, seen));
      }
      return `[${parts.join(',')}]`;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `${location} must be a plain object`);
    }
    const record = /** @type {Record<string, unknown>} */ (value);
    const keys = Object.keys(record).sort();
    const parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalValue(record[key], `${location}.${key}`, seen)}`);
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  return canonicalValue(value, '$', new Set());
}

/**
 * @param {unknown} value Values are stringified using the existing runtime
 *   conversion before hashing; this does not validate or normalize them.
 * @returns {string}
 */
export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** @param {Record<string, unknown>} envelope */
export function operationPayloadHash(envelope) {
  return sha256Hex(canonicalJson({
    contract_version: envelope && envelope.contract_version,
    command: envelope && envelope.command,
    payload_version: envelope && envelope.payload_version,
    authority_id: envelope && envelope.authority_id,
    authority_epoch: envelope && envelope.authority_epoch,
    business_id: envelope && envelope.business_id,
    outlet_id: envelope && envelope.outlet_id,
    device_id: envelope && envelope.device_id,
    payload: envelope && envelope.payload
  }));
}

/** @param {Record<string, unknown>} envelope */
export function approvalPayloadHash(envelope) {
  const payload = envelope && envelope.payload
  const filtered = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'approval_id'))
    : payload
  return operationPayloadHash({ ...envelope, payload: filtered })
}

export class IntentJournalError extends Error {
  /** @param {string} code @param {string} message @param {{details?: unknown, recovered?: boolean, cause?: unknown}|null} [options] */
  constructor(code, message, options) {
    super(message);
    this.name = 'IntentJournalError';
    this.code = code;
    this.details = (options && options.details) || null;
    this.recovered = Boolean(options && options.recovered);
    if (options && options.cause) this.cause = options.cause;
  }
}

/** @param {Record<string, unknown>} record */
function checksumFor(record) {
  const body = { ...record };
  delete body.checksum;
  return sha256Hex(canonicalJson(body));
}

/** @param {unknown} value @param {string} location @returns {Record<string, unknown>} */
function assertObject(value, location) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new IntentJournalError('JOURNAL_CORRUPT', `${location} must be a JSON object`);
  }
  // Callers use this for JSON-decoded objects; keys are dynamic and values
  // remain unknown until validated by the record-specific checks.
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {Record<string, unknown>} intent @param {Record<string, unknown>} outcome */
function assertCommittedOutcome(intent, outcome) {
  const receipt = outcome && outcome.receipt;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A committed local intent requires its verified service receipt');
  }
  const receiptRecord = /** @type {Record<string, unknown>} */ (receipt);
  if (receiptRecord.outcome !== 'committed_local' || receiptRecord.operation_id !== intent.operation_id) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'The service receipt does not belong to this local intent');
  }
  for (const field of ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id']) {
    if (receiptRecord[field] !== intent[field]) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', `The service receipt does not match the intent ${field}`);
    }
  }
  if (!Number.isSafeInteger(receiptRecord.commit_sequence) || /** @type {number} */ (receiptRecord.commit_sequence) < 1) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'The service receipt has no valid commit sequence');
  }
  if (!isUuid(receiptRecord.actor_staff_id) || typeof receiptRecord.business_date !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(receiptRecord.business_date)
    || typeof receiptRecord.server_committed_at !== 'string'
    || receiptRecord.cloud_status !== 'integration_disabled') {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'The service receipt is incomplete');
  }
  const result = outcome.result;
  if (result !== undefined && result !== null && (typeof result !== 'object' || Array.isArray(result))) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A committed local result must be a JSON object');
  }
}

/** @param {unknown} error */
function assertRefusal(error) {
  if (!error || typeof error !== 'object' || Array.isArray(error)) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A terminal refusal requires a code, message and false retry flag');
  }
  // This function accepts an expected service refusal shape and checks every
  // field it reads; values remain untrusted until those checks pass.
  const refusal = /** @type {Record<string, unknown>} */ (error);
  if (typeof refusal.code !== 'string' || refusal.code.length < 1
    || typeof refusal.message !== 'string' || refusal.message.length < 1
    || refusal.retry_same_operation === true) {
    throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A terminal refusal requires a code, message and false retry flag');
  }
}

/** @param {unknown} value @param {string} location */
function validateJournalRecord(value, location) {
  const record = assertObject(value, location);
  if (record.record_version !== INTENT_JOURNAL_VERSION) {
    throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an unsupported record version`);
  }
  if (typeof record.journal_id !== 'string' || !isUuid(record.journal_id)) {
    throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid journal identifier`);
  }
  if (typeof record.checksum !== 'string' || !HASH_RE.test(record.checksum)) {
    throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid checksum`);
  }
  if (checksumFor(record) !== record.checksum) {
    throw new IntentJournalError('JOURNAL_CORRUPT', `${location} checksum does not match its contents`);
  }
  if (record.record_type === 'journal') {
    return record;
  }
  if (record.record_type === 'intent') {
    if (!isUuid(record.operation_id)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid operation identifier`);
    }
    if (!record.envelope || typeof record.envelope !== 'object' || Array.isArray(record.envelope)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has no command envelope`);
    }
    if (record.envelope.operation_id !== record.operation_id
      || operationPayloadHash(record.envelope) !== record.payload_hash
      || (record.approval_hash != null && approvalPayloadHash(record.envelope) !== record.approval_hash)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} does not match its command envelope`);
    }
    if (typeof record.payload_hash !== 'string' || !HASH_RE.test(record.payload_hash)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid payload hash`);
    }
    if (operationPayloadHash(record.envelope) !== record.payload_hash
      || (record.approval_hash != null && approvalPayloadHash(record.envelope) !== record.approval_hash)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} does not match its repaired command envelope`);
    }
    if (record.approval_hash !== undefined && record.approval_hash !== null
      && (typeof record.approval_hash !== 'string' || !HASH_RE.test(record.approval_hash))) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid approval hash`);
    }
    if (record.actor_staff_id !== undefined && record.actor_staff_id !== null && !isUuid(record.actor_staff_id)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid actor identity`);
    }
    if (record.state !== 'pending') {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} must start in the pending state`);
    }
    return record;
  }
  if (record.record_type === 'intent_state') {
    if (!isUuid(record.operation_id)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid operation identifier`);
    }
    // Property access below used ordinary JS property-key coercion. Parsed
    // JSON cannot contain symbols, so String preserves its key lookup behavior.
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_TRANSITIONS, String(record.state))) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an unsupported intent state`);
    }
    return record;
  }
  if (record.record_type === 'intent_repair') {
    if (!isUuid(record.operation_id)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid operation identifier`);
    }
    if (!record.envelope || typeof record.envelope !== 'object' || Array.isArray(record.envelope)
      || record.envelope.operation_id !== record.operation_id) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid repaired envelope`);
    }
    if (typeof record.payload_hash !== 'string' || !HASH_RE.test(record.payload_hash)) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid payload hash`);
    }
    if (record.approval_hash !== undefined && record.approval_hash !== null
      && (typeof record.approval_hash !== 'string' || !HASH_RE.test(record.approval_hash))) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an invalid approval hash`);
    }
    return record;
  }
  throw new IntentJournalError('JOURNAL_CORRUPT', `${location} has an unknown record type`);
}

/** @param {string} filePath @param {number} length */
function truncateDurably(filePath, length) {
  const fd = fs.openSync(filePath, 'r+');
  try {
    fs.ftruncateSync(fd, length);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} filePath @param {string} text */
function appendDurably(filePath, text) {
  const fd = fs.openSync(filePath, 'a');
  try {
    const buffer = Buffer.from(text, 'utf8');
    let offset = 0;
    while (offset < buffer.length) {
      const written = fs.writeSync(fd, buffer, offset, buffer.length - offset, null);
      if (written <= 0) throw new IntentJournalError('JOURNAL_WRITE_FAILED', 'The intent journal write made no progress');
      offset += written;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** @typedef {{encrypt(text: string): string, decrypt(text: string): string}} LegacyJournalProtection */
/**
 * @param {string} filePath
 * @param {LegacyJournalProtection|null} protection
 * @returns {{records: Record<string, unknown>[], needs_protection?: boolean, truncated_bytes: number, recovered: boolean, repaired_newline: boolean}}
 */
function readJournal(filePath, protection = null) {
  if (!fs.existsSync(filePath)) {
    return { records: [], truncated_bytes: 0, recovered: false, repaired_newline: false };
  }
  const raw = fs.readFileSync(filePath);
  /** @type {Record<string, unknown>[]} */
  const records = [];
  let offset = 0;
  let validEnd = 0;
  let lineNumber = 0;
  let trailing = null;
  let needsProtection = false;

  while (offset < raw.length) {
    const newline = raw.indexOf(0x0a, offset);
    if (newline === -1) {
      trailing = raw.subarray(offset);
      break;
    }
    lineNumber += 1;
    const line = raw.subarray(offset, newline).toString('utf8').replace(/\r$/, '');
    const location = `line ${lineNumber}`;
    if (line.trim() === '') {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} is an unexpected blank record`);
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new IntentJournalError('JOURNAL_CORRUPT', `${location} is not valid JSON`, { cause: error });
    }
    records.push(validateJournalRecord(decodeJournalRecord(parsed, protection), location));
    if (parsed.protected_journal_record !== 1 && hasJournalSecret(parsed)) needsProtection = true;
    validEnd = newline + 1;
    offset = newline + 1;
  }

  let recovered = false;
  let repairedNewline = false;
  let truncatedBytes = 0;

  if (trailing !== null) {
    const text = trailing.toString('utf8');
    if (text.trim() === '') {
      if (raw.length > validEnd) {
        truncatedBytes = raw.length - validEnd;
        truncateDurably(filePath, validEnd);
        recovered = true;
      }
    } else {
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (parsed !== null) {
        // A complete frame with a bad checksum or unavailable encryption key
        // is corruption/recovery work, not a disposable torn write.
        records.push(validateJournalRecord(decodeJournalRecord(parsed, protection), `line ${lineNumber + 1}`));
        if (parsed.protected_journal_record !== 1 && hasJournalSecret(parsed)) needsProtection = true;
        appendDurably(filePath, '\n');
        validEnd = raw.length + 1;
        repairedNewline = true;
      } else {
        truncatedBytes = raw.length - validEnd;
        truncateDurably(filePath, validEnd);
        recovered = true;
      }
    }
  }

  return {
    records,
    needs_protection: needsProtection,
    truncated_bytes: truncatedBytes,
    recovered: recovered || repairedNewline,
    repaired_newline: repairedNewline
  };
}

/** @param {ReadonlySet<string>} allowed @param {unknown} state @returns {boolean} */
function transitionAllowed(allowed, state) {
  // Set.has accepts arbitrary runtime values; strict equality against the
  // finite string states preserves its result without asserting input data.
  return Array.from(allowed).some((candidate) => candidate === state);
}

/** @param {string} filePath @param {LegacyJournalProtection|null} protection */
export function recoverIntentJournal(filePath, protection = null) {
  const result = readJournal(filePath, protection);
  const header = result.records.find((record) => record.record_type === 'journal') || null;
  return {
    ...result,
    journal_id: header ? header.journal_id : null
  };
}

/** @param {string} journalId @param {string} operationId @param {string} state @param {Record<string, unknown>} fields */
function stateRecord(journalId, operationId, state, fields) {
  return {
    record_version: INTENT_JOURNAL_VERSION,
    journal_id: journalId,
    record_id: randomUuid(),
    recorded_at: new Date().toISOString(),
    record_type: 'intent_state',
    operation_id: operationId,
    state,
    ...fields
  };
}

export class IntentJournal {
  constructor(options) {
    const filePath = options && options.filePath;
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw new IntentJournalError('JOURNAL_PATH_REQUIRED', 'A durable intent journal path is required');
    }
    this.filePath = path.resolve(filePath);
    this.protection = options.protection || null;
    this.writeFailed = false;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.journalId = null;
    this.nextSequence = 1;
    this.intents = new Map();
    this.lastRecovery = null;
    this._load();
    this._recoverInterruptedSubmissions();
  }

  _recoverInterruptedSubmissions() {
    for (const intent of this.intents.values()) {
      if (intent.state !== 'submitting') continue;
      this.markUncertain(intent.operation_id, {
        code: 'PROCESS_RESTART',
        message: 'The till restarted while this operation was being sent. Retry the same saved operation to check its result.'
      });
    }
  }

  _load() {
    const result = recoverIntentJournal(this.filePath, this.protection);
    if (result.needs_protection) protectExistingJournal(this.filePath, result.records, this.protection);
    this.lastRecovery = {
      recovered: result.recovered,
      truncated_bytes: result.truncated_bytes,
      repaired_newline: result.repaired_newline
    };

    let header = result.records.find((record) => record.record_type === 'journal');
    if (!header) {
      if (result.records.length > 0) {
        throw new IntentJournalError('JOURNAL_CORRUPT', 'The intent journal has records but no journal header');
      }
      header = {
        record_version: INTENT_JOURNAL_VERSION,
        journal_id: randomUuid(),
        record_id: randomUuid(),
        recorded_at: new Date().toISOString(),
        record_type: 'journal',
        created_at: new Date().toISOString()
      };
      header.checksum = checksumFor(header);
      appendDurably(this.filePath, `${JSON.stringify(header)}\n`);
      result.records.push(header);
    }

    this.journalId = header.journal_id;
    let maxSequence = 0;

    for (const record of result.records) {
      if (record.record_type === 'journal') continue;
      if (record.journal_id !== this.journalId) {
        throw new IntentJournalError('JOURNAL_CORRUPT', 'The intent journal contains records from another journal');
      }
      maxSequence = Math.max(maxSequence, Number(record.seq) || 0);
      if (record.record_type === 'intent') {
        if (this.intents.has(record.operation_id)) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has duplicate intent records`);
        }
        const envelope = record.envelope && typeof record.envelope === 'object' && !Array.isArray(record.envelope)
          ? /** @type {Record<string, unknown>} */ (record.envelope) : null;
        this.intents.set(record.operation_id, {
          operation_id: record.operation_id,
          journal_id: this.journalId,
          authority_mode: record.authority_mode || INTENT_AUTHORITY_MODE,
          authority_id: record.authority_id || null,
          authority_epoch: record.authority_epoch || null,
          business_id: record.business_id || null,
          outlet_id: record.outlet_id || null,
          device_id: record.device_id || null,
          command: record.command || (envelope && envelope.command) || null,
          payload_version: record.payload_version || null,
          payload_hash: record.payload_hash,
          approval_hash: typeof record.approval_hash === 'string' ? record.approval_hash : null,
          actor_staff_id: typeof record.actor_staff_id === 'string' && isUuid(record.actor_staff_id) ? record.actor_staff_id : null,
          envelope: record.envelope,
          state: 'pending',
          attempts: 0,
          created_at: record.recorded_at,
          updated_at: record.recorded_at,
          receipt: null,
          result: null,
          error: null
        });
      } else if (record.record_type === 'intent_state') {
        const intent = this.intents.get(record.operation_id);
        if (!intent) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has state before its intent record`);
        }
        if (TERMINAL_STATES.has(intent.state)) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has a state after a terminal state`);
        }
        const allowed = ALLOWED_TRANSITIONS[/** @type {keyof typeof ALLOWED_TRANSITIONS} */ (intent.state)];
        if (!allowed || !transitionAllowed(allowed, record.state)) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has an invalid transition ${intent.state} -> ${record.state}`);
        }
        intent.state = record.state;
        intent.updated_at = record.recorded_at;
        if (typeof record.attempts === 'number') intent.attempts = record.attempts;
        if (record.receipt !== undefined) intent.receipt = record.receipt;
        if (record.result !== undefined) intent.result = record.result;
        if (record.error !== undefined) intent.error = record.error;
      } else if (record.record_type === 'intent_repair') {
        const intent = this.intents.get(record.operation_id);
        if (!intent) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has a repair before its intent record`);
        }
        if (TERMINAL_STATES.has(intent.state)) {
          throw new IntentJournalError('JOURNAL_CORRUPT', `Operation ${record.operation_id} has a repair after a terminal state`);
        }
        intent.envelope = record.envelope;
        intent.payload_hash = record.payload_hash;
        intent.approval_hash = typeof record.approval_hash === 'string' ? record.approval_hash : null;
        intent.state = 'pending';
        intent.updated_at = record.recorded_at;
        intent.error = null;
      }
    }

    this.nextSequence = maxSequence + 1;
  }

  newOperationId() {
    return randomUuid();
  }

  /** @param {string} type @param {Record<string, unknown>} fields */
  _record(type, fields) {
    return {
      record_version: INTENT_JOURNAL_VERSION,
      journal_id: this.journalId,
      record_id: randomUuid(),
      recorded_at: new Date().toISOString(),
      seq: this.nextSequence,
      record_type: type,
      ...fields
    };
  }

  _append(record) {
    if (this.writeFailed) throw new IntentJournalError('JOURNAL_WRITE_FAILED', 'Saved-operation storage failed. Restore disk space and restart this till before continuing.');
    const complete = { ...record, checksum: checksumFor(record) };
    const line = `${encodeJournalRecord(complete, this.protection)}\n`;
    try { appendDurably(this.filePath, line); }
    catch (cause) {
      this.writeFailed = true;
      throw new IntentJournalError('JOURNAL_WRITE_FAILED', 'Saved-operation storage failed. Trading is paused. Restore disk space and restart this till to recover its original operations.');
    }
    this.nextSequence += 1;
    return complete;
  }

  _cloneIntent(intent) {
    return intent ? JSON.parse(JSON.stringify(intent)) : null;
  }

  getIntent(operationId) {
    return this._cloneIntent(this.intents.get(operationId));
  }

  listOpenIntents() {
    const open = [];
    for (const intent of this.intents.values()) {
      if (!TERMINAL_STATES.has(intent.state)) open.push(this._cloneIntent(intent));
    }
    return open;
  }

  listIntents() {
    return [...this.intents.values()].map((intent) => this._cloneIntent(intent));
  }

  createIntent(options) {
    const operationId = options.operationId || randomUuid();
    if (!isUuid(operationId)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'operationId must be a UUID');
    }
    const envelope = options.envelope;
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A command envelope is required');
    }
    if (envelope.operation_id !== operationId) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'The envelope operation identifier does not match the intent');
    }
    const payloadHash = options.payloadHash || operationPayloadHash(envelope);
    if (typeof payloadHash !== 'string' || !HASH_RE.test(payloadHash)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'A valid payload hash is required');
    }

    const existing = this.intents.get(operationId);
    if (existing) {
      if (existing.payload_hash !== payloadHash) {
        throw new IntentJournalError(
          'IDEMPOTENCY_PAYLOAD_CONFLICT',
          'This operation identifier was already recorded with different command content. Keep the original payload and operation identifier.'
        );
      }
      return this._cloneIntent(existing);
    }

    if (options.authorityMode && options.authorityMode !== INTENT_AUTHORITY_MODE) {
      throw new IntentJournalError('LOCAL_INTENT_AUTHORITY_REQUIRED', 'Local intent journals only accept bar_local operations');
    }
    const actorStaffId = options.actorStaffId === undefined || options.actorStaffId === null
      ? null
      : options.actorStaffId;
    if (actorStaffId !== null && !isUuid(actorStaffId)) {
      throw new IntentJournalError('JOURNAL_VALIDATION_FAILED', 'actor_staff_id must be a verified local staff identity');
    }
    const approvalHash = approvalPayloadHash(envelope);

    const record = this._record('intent', {
      operation_id: operationId,
      authority_mode: INTENT_AUTHORITY_MODE,
      authority_id: envelope.authority_id || null,
      authority_epoch: envelope.authority_epoch || null,
      business_id: envelope.business_id || null,
      outlet_id: envelope.outlet_id || null,
      device_id: envelope.device_id || null,
      command: envelope.command || null,
      payload_version: envelope.payload_version || null,
      payload_hash: payloadHash,
      approval_hash: approvalHash,
      actor_staff_id: actorStaffId,
      envelope,
      state: 'pending'
    });
    this._append(record);
    this.intents.set(operationId, {
      operation_id: operationId,
      journal_id: this.journalId,
      authority_mode: INTENT_AUTHORITY_MODE,
      authority_id: envelope.authority_id || null,
      authority_epoch: envelope.authority_epoch || null,
      business_id: envelope.business_id || null,
      outlet_id: envelope.outlet_id || null,
      device_id: envelope.device_id || null,
      command: envelope.command || null,
      payload_version: envelope.payload_version || null,
      payload_hash: payloadHash,
      approval_hash: approvalHash,
      actor_staff_id: actorStaffId,
      envelope,
      state: 'pending',
      attempts: 0,
      created_at: record.recorded_at,
      updated_at: record.recorded_at,
      receipt: null,
      result: null,
      error: null
    });
    return this.getIntent(operationId);
  }

  /** @param {string} operationId @param {string} state @param {Record<string, unknown>} fields */
  _transition(operationId, state, fields) {
    const intent = this.intents.get(operationId);
    if (!intent) {
      throw new IntentJournalError('JOURNAL_OPERATION_NOT_FOUND', `Operation ${operationId} is not in the local intent journal`);
    }
    if (TERMINAL_STATES.has(intent.state)) {
      throw new IntentJournalError('JOURNAL_TERMINAL_STATE', `Operation ${operationId} is already ${intent.state}`);
    }
    const allowed = ALLOWED_TRANSITIONS[/** @type {keyof typeof ALLOWED_TRANSITIONS} */ (intent.state)];
    if (!allowed || !allowed.has(state)) {
      throw new IntentJournalError('JOURNAL_INVALID_TRANSITION', `Operation ${operationId} cannot move from ${intent.state} to ${state}`);
    }
    const record = this._record('intent_state', {
      operation_id: operationId,
      state,
      attempts: fields && typeof fields.attempts === 'number' ? fields.attempts : intent.attempts,
      ...(fields && fields.receipt !== undefined ? { receipt: fields.receipt } : {}),
      ...(fields && fields.result !== undefined ? { result: fields.result } : {}),
      ...(fields && fields.error !== undefined ? { error: fields.error } : {})
    });
    this._append(record);
    intent.state = state;
    intent.updated_at = record.recorded_at;
    if (fields && typeof fields.attempts === 'number') intent.attempts = fields.attempts;
    if (fields && fields.receipt !== undefined) intent.receipt = fields.receipt;
    if (fields && fields.result !== undefined) intent.result = fields.result;
    if (fields && fields.error !== undefined) intent.error = fields.error;
    return this.getIntent(operationId);
  }

  /**
   * F03 repair: a tab.settle intent journalled before settlement quotes were
   * required carries no quote_hash and can never pass server validation —
   * retrying it verbatim blocks the till forever. Attach the tab's current
   * server quote (same operation_id; the original never reached the server,
   * so no server-side binding exists yet) and reset to pending. Only
   * hash-less tab.settle intents in a non-terminal state may be repaired.
   * @param {string} operationId @param {Record<string, unknown>} envelope
   */
  repairTabSettleQuote(operationId, envelope) {
    const intent = this.intents.get(operationId);
    if (!intent) {
      throw new IntentJournalError('JOURNAL_OPERATION_NOT_FOUND', `Operation ${operationId} is not in the local intent journal`);
    }
    if (TERMINAL_STATES.has(intent.state)) {
      throw new IntentJournalError('JOURNAL_TERMINAL_STATE', `Operation ${operationId} is already ${intent.state}`);
    }
    if (intent.command !== 'tab.settle' || !envelope || envelope.operation_id !== operationId
      || !envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)
      || intent.envelope?.payload?.quote_hash
      || typeof envelope.payload.quote_hash !== 'string' || !HASH_RE.test(envelope.payload.quote_hash)) {
      throw new IntentJournalError('JOURNAL_REPAIR_INVALID', 'Only a hash-less tab.settle intent can be repaired with a settlement quote.');
    }
    if (String(envelope.payload.tab_id || '') !== String(intent.envelope?.payload?.tab_id || '')
      || Number(envelope.payload.expected_version) !== Number(intent.envelope?.payload?.expected_version)) {
      throw new IntentJournalError('JOURNAL_REPAIR_INVALID', 'The repair quote does not belong to the journalled tab and version.');
    }
    const payloadHash = operationPayloadHash(envelope);
    const approvalHash = approvalPayloadHash(envelope);
    const record = this._record('intent_repair', {
      operation_id: operationId,
      envelope,
      payload_hash: payloadHash,
      approval_hash: approvalHash
    });
    this._append(record);
    intent.envelope = envelope;
    intent.payload_hash = payloadHash;
    intent.approval_hash = approvalHash;
    intent.state = 'pending';
    intent.updated_at = record.recorded_at;
    intent.error = null;
    return this.getIntent(operationId);
  }

  /** @param {string} operationId */
  beginAttempt(operationId) {
    const intent = this.intents.get(operationId);
    if (!intent) {
      throw new IntentJournalError('JOURNAL_OPERATION_NOT_FOUND', `Operation ${operationId} is not in the local intent journal`);
    }
    return this._transition(operationId, 'submitting', { attempts: intent.attempts + 1 });
  }

  /** @param {string} operationId @param {unknown} error */
  markUncertain(operationId, error) {
    const intent = this.intents.get(operationId);
    const attempts = intent ? intent.attempts : 0;
    return this._transition(operationId, 'uncertain', { attempts, error });
  }

  /** @param {string} operationId @param {Record<string, unknown>} outcome */
  markCommitted(operationId, outcome) {
    const intent = this.intents.get(operationId);
    if (!intent) {
      throw new IntentJournalError('JOURNAL_OPERATION_NOT_FOUND', `Operation ${operationId} is not in the local intent journal`);
    }
    assertCommittedOutcome(intent, outcome);
    return this._transition(operationId, 'committed', {
      receipt: outcome.receipt,
      result: outcome.result === undefined ? null : outcome.result,
      error: null
    });
  }

  /** @param {string} operationId @param {unknown} error */
  markRefused(operationId, error) {
    assertRefusal(error);
    return this._transition(operationId, 'refused', { error });
  }
}

/** @param {unknown} item */
export function classifyLegacyWorkItem(item) {
  if (!item || typeof item !== 'object') {
    return {
      accepted: false,
      code: 'UNRECOGNISED_LEGACY_WORK_FENCED',
      reason: 'This work item has no verifiable legacy or local intent identity.',
      replay_to_local: false,
      requires_manual_review: true
    };
  }
  // Preserve the existing property reads for every object value, including
  // arrays; this is a read view, not a claim that the item was validated.
  const workItem = /** @type {Record<string, unknown>} */ (item);
  const mesh = Boolean(workItem._mesh_imported || workItem._mesh_source_node_id || workItem._mesh_imported_at
    || workItem.transport === 'mesh' || workItem.origin === 'mesh' || workItem.source === 'mesh');
  if (mesh) {
    return {
      accepted: false,
      code: 'LEGACY_MESH_QUEUE_FENCED',
      reason: 'Mesh-imported operations are not local Bar authority commands and must not be replayed into the local journal.',
      replay_to_local: false,
      requires_manual_review: true
    };
  }
  if (workItem.authority_mode === INTENT_AUTHORITY_MODE && workItem.journal_kind === 'bar_local_intent') {
    return {
      accepted: true,
      code: 'LOCAL_BAR_INTENT',
      reason: 'This is a local Bar intent and may be recovered from its own journal.',
      replay_to_local: true,
      requires_manual_review: false
    };
  }
  if (workItem.type === 'rpc' || workItem.functionName || workItem.table || workItem.payload !== undefined) {
    return {
      accepted: false,
      code: 'LEGACY_CLOUD_QUEUE_FENCED',
      reason: 'The old cloud/mesh submission queue cannot be replayed into local Bar authority. Resolve it in cloud mode only.',
      replay_to_local: false,
      requires_manual_review: true
    };
  }
  return {
    accepted: false,
    code: 'UNRECOGNISED_LEGACY_WORK_FENCED',
    reason: 'Unrecognised legacy work is fenced rather than guessed into local financial authority.',
    replay_to_local: false,
    requires_manual_review: true
  };
}

/** @param {unknown} item */
export function fenceLegacyWorkItem(item) {
  return { item, ...classifyLegacyWorkItem(item) };
}

/** @param {unknown} items */
export function fenceLegacyWorkItems(items) {
  return (Array.isArray(items) ? items : []).map((item) => fenceLegacyWorkItem(item));
}

export function assertLocalIntent(intent, scope) {
  if (!intent || intent.authority_mode !== INTENT_AUTHORITY_MODE) {
    throw new IntentJournalError('LOCAL_INTENT_AUTHORITY_REQUIRED', 'Only journaled bar_local intents may be replayed against local authority');
  }
  if (!scope) return true;
  const fields = ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id'];
  for (const field of fields) {
    if (scope[field] !== undefined && intent[field] !== scope[field]) {
      throw new IntentJournalError('LOCAL_INTENT_SCOPE_MISMATCH', `The local intent does not belong to the commissioned ${field}`);
    }
  }
  return true;
}

export function assertCloudReplayForbidden(intent) {
  if (intent && intent.authority_mode === INTENT_AUTHORITY_MODE) {
    throw new IntentJournalError(
      'LOCAL_INTENT_CLOUD_REPLAY_FORBIDDEN',
      'Local Bar intents must never be replayed to cloud or mesh authority.'
    );
  }
  return true;
}

export function partitionKey(scope) {
  return [
    scope && (scope.authority_mode || INTENT_AUTHORITY_MODE),
    scope && scope.authority_id,
    scope && scope.authority_epoch,
    scope && scope.business_id,
    scope && scope.outlet_id
  ].map((value) => (value === undefined || value === null ? '' : String(value))).join(':');
}
