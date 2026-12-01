import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[0-9a-f]{64}$/i
const LIMIT = 1000

/** @typedef {'unattempted'|'committed'|'refused'|'unknown'} CatalogueImportRowStatus */

/** @typedef {{business_id:string,outlet_id:string|null,actor_id:string}} CatalogueImportScope */

/** @typedef {{sha256:string,file_name?:unknown,sheet_name?:unknown,[key:string]:unknown}} CatalogueImportSource */

/**
 * Expected durable row shape. The JSON reader checks row identity, row number,
 * status and product presence below; this type view does not validate any
 * additional persisted values.
 * @typedef {Record<string,unknown> & {row_id:string,operation_id:string,row_number:number,status:CatalogueImportRowStatus,product:Record<string,unknown>,outcome:unknown,product_id:unknown,inventory_item_id:unknown,error:unknown,updated_at?:unknown}} CatalogueImportRow
 */

/** @typedef {{committed:number,refused:number,unknown:number,unattempted:number}} CatalogueImportCounts */

/** @typedef {{version:1,state?:'active'|'superseded',batch_id:string,preview_id:string,plan_hash:string,scope:CatalogueImportScope,source:CatalogueImportSource,created_at:unknown,superseded_at?:unknown,rows:CatalogueImportRow[]}} CatalogueImportRecord */

/**
 * This is the concrete main-process producer payload. Outlet nullability is
 * preserved even though the existing recovery scope guard rejects a null
 * outlet; that fail-closed behavior is not changed here.
 * @typedef {{batch_id:string,preview_id:string,plan_hash:string,scope:CatalogueImportScope,source:{file_name:string|null,sheet_name:string|null,sha256:string|null},rows:Array<{row_id:string,operation_id:string,row_number:number,name:string,product:Record<string,unknown>}>,created_at?:string}} CatalogueImportPlanInput
 */

/** @param {CatalogueImportScope} scope */
function scopeKey(scope) {
  return [scope.business_id, scope.outlet_id || 'none', scope.actor_id]
    .map((value) => String(value).toLowerCase())
    .join(':')
}

/** @param {unknown} scope */
function assertScope(scope) {
  // Keep the existing runtime validator authoritative. This dictionary view
  // only types its property reads; it adds no coercion or validation.
  if (!scope || !UUID.test(String(/** @type {Record<string, unknown>} */ (scope).business_id || '')) || !UUID.test(String(/** @type {Record<string, unknown>} */ (scope).actor_id || ''))
    || !UUID.test(String(/** @type {Record<string, unknown>} */ (scope).outlet_id || ''))) {
    throw new Error('The authenticated Bar business, outlet, and operator scope could not be verified; no catalogue import was started.')
  }
}

/** @param {CatalogueImportRow[]} rows @returns {CatalogueImportCounts} */
function countRows(rows) {
  return {
    committed: rows.filter((row) => row.status === 'committed').length,
    refused: rows.filter((row) => row.status === 'refused').length,
    unknown: rows.filter((row) => row.status === 'unknown').length,
    unattempted: rows.filter((row) => row.status === 'unattempted').length
  }
}

/** @param {unknown} value @param {string} fileBatchId @returns {CatalogueImportRecord} */
function validateRecord(value, fileBatchId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Saved catalogue import record is invalid.')
  const record = /** @type {Record<string, unknown>} */ (value)
  if (record.version !== 1 || !UUID.test(String(record.batch_id || '')) || record.batch_id !== fileBatchId
    || !UUID.test(String(record.preview_id || '')) || !SHA256.test(String(record.plan_hash || ''))
    || !record.scope || !record.source || !SHA256.test(String(/** @type {Record<string, unknown>} */ (record.source).sha256 || ''))
    // The cast supplies the `includes` argument type; this existing membership
    // test remains the only runtime state check.
    || (record.state !== undefined && !['active', 'superseded'].includes(/** @type {string} */ (record.state)))
    || !Array.isArray(record.rows) || record.rows.length < 1 || record.rows.length > LIMIT) {
    throw new Error('Saved catalogue import identity or plan is incomplete; the import was not resumed.')
  }
  assertScope(record.scope)
  const rowIds = new Set()
  const operationIds = new Set()
  // The view enables the existing row checks to inspect candidate properties;
  // malformed JSON still passes through every runtime check below.
  for (const row of /** @type {CatalogueImportRow[]} */ (record.rows)) {
    if (!row || !UUID.test(String(row.row_id || '')) || !UUID.test(String(row.operation_id || ''))
      || !Number.isSafeInteger(row.row_number) || row.row_number < 2
      || !['unattempted', 'committed', 'refused', 'unknown'].includes(row.status)
      || !row.product || typeof row.product !== 'object' || Array.isArray(row.product)) {
      throw new Error('A saved catalogue row is incomplete or invalid; no import rows were dispatched.')
    }
    if (rowIds.has(row.row_id) || operationIds.has(row.operation_id)) throw new Error('Saved catalogue row identities are duplicated; no import rows were dispatched.')
    rowIds.add(row.row_id)
    operationIds.add(row.operation_id)
  }
  const planBody = {
    preview_id: record.preview_id,
    scope: record.scope,
    source: record.source,
    rows: /** @type {CatalogueImportRow[]} */ (record.rows).map((row) => ({ row_number: row.row_number, ...row.product, row_id: row.row_id, operation_id: row.operation_id })),
    validation_errors: []
  }
  const computedPlanHash = createHash('sha256').update(JSON.stringify(planBody)).digest('hex')
  if (computedPlanHash !== record.plan_hash) throw new Error('The saved catalogue import rows no longer match their original preview digest.')
  // The required dispatch fields have passed the checks above. Optional and
  // ancillary persisted values remain expected-data views, not validated JSON.
  return /** @type {CatalogueImportRecord} */ (record)
}

/**
 * Protected restart-safe catalogue import batches. The normalized plan and
 * every operation identity are encrypted at rest and bound to the local Bar
 * business, outlet and operator that previewed the workbook.
 * @param {{userDataPath:string,safeStorage:{isEncryptionAvailable():boolean,encryptString(value:string):Buffer,decryptString(value:Buffer):string}}} options
 */
export function createCatalogueImportRecoveryStore({ userDataPath, safeStorage }) {
  const directory = join(userDataPath, 'bar-local', 'catalogue-imports-protected')
  const ensureEncryption = () => {
    if (!safeStorage?.isEncryptionAvailable?.()) throw new Error('Protected catalogue-import storage is unavailable; no catalogue rows were sent.')
    mkdirSync(directory, { recursive: true })
  }
  /** @param {string} batchId */
  const fileFor = (batchId) => {
    if (!UUID.test(String(batchId || ''))) throw new Error('The catalogue import batch ID is invalid.')
    return join(directory, `${batchId}.enc`)
  }
  /** @param {string} batchId @returns {CatalogueImportRecord|null} */
  const read = (batchId) => {
    ensureEncryption()
    const file = fileFor(batchId)
    if (!existsSync(file)) return null
    try {
      const decoded = JSON.parse(safeStorage.decryptString(readFileSync(file)))
      if (decoded?.version !== 1) throw new Error('Unsupported record version.')
      return validateRecord(decoded.record, batchId)
    } catch (cause) {
      throw new Error('A protected catalogue import record could not be verified. Keep the Bar profile and resolve it before starting another import.', { cause })
    }
  }
  /** @param {CatalogueImportRecord} record @returns {CatalogueImportRecord} */
  const write = (record) => {
    ensureEncryption()
    const file = fileFor(record.batch_id)
    const plaintext = JSON.stringify({ version: 1, record })
    if (Buffer.byteLength(plaintext, 'utf8') > 4 * 1024 * 1024) throw new Error('The protected catalogue plan is too large to save safely.')
    const temporary = `${file}.${randomUUID()}.tmp`
    const handle = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(handle, safeStorage.encryptString(plaintext))
      fsyncSync(handle)
    } finally { closeSync(handle) }
    try {
      renameSync(temporary, file)
      try { const directoryHandle = openSync(directory, 'r'); try { fsyncSync(directoryHandle) } finally { closeSync(directoryHandle) } } catch {}
    } catch (cause) {
      try { unlinkSync(temporary) } catch {}
      throw cause
    }
    return record
  }
  /** @param {CatalogueImportScope} scope @returns {CatalogueImportRecord[]} */
  const listForScope = (scope) => {
    assertScope(scope)
    ensureEncryption()
    const wanted = scopeKey(scope)
    const legacyDirectory = join(userDataPath, 'bar-local', 'catalogue-imports')
    const legacyPlaintext = existsSync(legacyDirectory)
      && readdirSync(legacyDirectory, { withFileTypes: true }).some((entry) => entry.isFile() && entry.name.endsWith('.json'))
    if (legacyPlaintext) throw new Error('An earlier unprotected catalogue-import record exists. Reconcile its saved operations before creating or resuming a protected import.')
    /** @type {CatalogueImportRecord[]} */
    const records = []
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.enc')) continue
      const batchId = entry.name.slice(0, -4)
      const record = read(batchId)
      if (record && scopeKey(record.scope) === wanted) records.push(record)
    }
    return records.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  }

  return Object.freeze({
    /** @param {CatalogueImportPlanInput} input */
    createPlan(input) {
      assertScope(input?.scope)
      if (!UUID.test(String(input?.batch_id || '')) || !UUID.test(String(input?.preview_id || '')) || !SHA256.test(String(input?.plan_hash || ''))
        || !SHA256.test(String(input?.source?.sha256 || ''))
        || !Array.isArray(input?.rows) || input.rows.length < 1 || input.rows.length > LIMIT) throw new Error('The validated catalogue preview is incomplete; no import plan was saved.')
      const existing = read(input.batch_id)
      if (existing) {
        if (existing.plan_hash !== input.plan_hash || scopeKey(existing.scope) !== scopeKey(input.scope)) throw new Error('This catalogue import batch ID is already bound to a different plan or Bar scope.')
        return existing
      }
      const existingBatches = listForScope(input.scope)
      const active = existingBatches.find((record) => record.state !== 'superseded'
        && (record.rows.some((row) => row.status === 'unknown')
          || (record.rows.some((row) => row.status === 'unattempted') && record.rows.some((row) => row.status !== 'unattempted'))))
      if (active) throw new Error('A saved catalogue batch has attempted or unknown rows. Resolve that exact batch before previewing another workbook.')
      // Replacing a preview is safe only while every saved row is still
      // unattempted. Keep the encrypted historical plan but make it ineligible
      // for dispatch after the operator chooses a different workbook.
      for (const old of existingBatches.filter((record) => record.state !== 'superseded' && record.rows.every((row) => row.status === 'unattempted'))) {
        write({ ...old, state: 'superseded', superseded_at: new Date().toISOString() })
      }
      const record = validateRecord({
        version: 1,
        state: 'active',
        batch_id: input.batch_id,
        preview_id: input.preview_id,
        plan_hash: input.plan_hash,
        scope: { business_id: input.scope.business_id, outlet_id: input.scope.outlet_id ?? null, actor_id: input.scope.actor_id },
        source: input.source,
        created_at: input.created_at || new Date().toISOString(),
        rows: input.rows.map((row) => ({ ...row, status: 'unattempted', outcome: null, product_id: null, inventory_item_id: null, error: null }))
      }, input.batch_id)
      return write(record)
    },
    /** @param {CatalogueImportScope} scope */
    status(scope) {
      const records = listForScope(scope)
      const active = records.filter((record) => record.state !== 'superseded' && record.rows.some((row) => row.status === 'unknown' || row.status === 'unattempted'))
      if (active.length > 1) throw new Error('Multiple catalogue batches need recovery. Preserve all row IDs and contact the local Bar administrator before importing again.')
      const record = active[0] || records[0] || null
      return record ? { ...record, counts: countRows(record.rows) } : null
    },
    /** @param {string} batchId @param {CatalogueImportScope} scope */
    get(batchId, scope) {
      assertScope(scope)
      const record = read(batchId)
      if (!record) return null
      if (scopeKey(record.scope) !== scopeKey(scope)) throw new Error('This catalogue import batch belongs to a different Bar business, outlet, or operator.')
      if (record.state === 'superseded') throw new Error('This preview was replaced before import. Use the latest saved preview and its batch ID.')
      return { ...record, counts: countRows(record.rows) }
    },
    /** @param {{batchId:string,scope:CatalogueImportScope,rowId:string,status:Exclude<CatalogueImportRowStatus,'unattempted'>,outcome?:unknown,productId?:unknown,inventoryItemId?:unknown,error?:unknown}} input */
    updateRow({ batchId, scope, rowId, status, outcome = null, productId = null, inventoryItemId = null, error = null }) {
      assertScope(scope)
      if (!['committed', 'refused', 'unknown'].includes(status)) throw new Error('The catalogue import row status is invalid.')
      const record = read(batchId)
      if (!record || scopeKey(record.scope) !== scopeKey(scope)) throw new Error('This catalogue import batch does not belong to the authenticated Bar, outlet and operator.')
      if (record.state === 'superseded') throw new Error('A replaced catalogue preview cannot be dispatched.')
      const index = record.rows.findIndex((row) => row.row_id === rowId)
      if (index < 0) throw new Error('This catalogue import row is not part of the saved batch.')
      const current = record.rows[index]
      if (current.status === 'committed' && status !== 'committed') throw new Error('A committed catalogue row is immutable and was not changed.')
      if (current.status === 'refused' && status !== 'refused') throw new Error('A refused catalogue row is immutable; preview a corrected workbook after the batch is reconciled.')
      record.rows[index] = { ...current, status, outcome, product_id: productId, inventory_item_id: inventoryItemId, error, updated_at: new Date().toISOString() }
      return { ...write(record), counts: countRows(record.rows) }
    }
  })
}
