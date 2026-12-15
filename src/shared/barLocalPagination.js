// @ts-check

/**
 * Read ONE validated page of a scoped list (W07 customer picker search).
 * Unlike loadCompleteBarList this publishes a single consistent page
 * (stable watermark + scope) and its continuation cursor; callers must
 * treat has_more honestly and never present a page as the complete list.
 * @param {(name: string, filters: Record<string, unknown>) => Promise<{ data: unknown, complete?: boolean, scope?: Record<string, unknown>, snapshot_watermark?: number, pagination?: { has_more?: boolean, next_cursor?: string|null } }>} query
 * @param {string} name
 * @param {Record<string, unknown>} [filters]
 * @returns {Promise<{rows:Record<string,unknown>[], nextCursor:string|null, hasMore:boolean, watermark:number, scope:Record<string,unknown>}>}
 */
export async function loadBarListPage(query, name, filters = {}) {
  const result = await query(name, filters)
  if (result?.complete !== true || !Array.isArray(result.data) ||
      !result.scope?.business_id || !result.scope.outlet_id ||
      !Number.isSafeInteger(result.snapshot_watermark)) {
    throw new Error('The local list is incomplete or cannot be verified. Refresh before relying on it.')
  }
  const rows = []
  for (const row of result.data) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Error('The local list contains an invalid record. Refresh it.')
    rows.push(row)
  }
  const hasMore = result.pagination?.has_more === true
  const nextCursor = result.pagination?.next_cursor
  if (hasMore && (typeof nextCursor !== 'string' || !nextCursor)) {
    throw new Error('The local list could not finish loading. Refresh it; no partial list has been accepted.')
  }
  return {
    rows,
    nextCursor: hasMore ? /** @type {string} */ (nextCursor) : null,
    hasMore,
    watermark: /** @type {number} */ (result.snapshot_watermark),
    scope: result.scope
  }
}

/**
 * Read a complete list without publishing partial, mixed-scope or mixed-version
 * data. A concurrent commit restarts the read once, then asks for a refresh.
 * @param {(name: string, filters: Record<string, unknown>) => Promise<{ data: unknown, complete?: boolean, scope?: Record<string, unknown>, snapshot_watermark?: number, pagination?: { has_more?: boolean, next_cursor?: string|null } }>} query
 * @param {string} name
 * @param {Record<string, unknown>} [filters]
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function loadCompleteBarList(query, name, filters = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    /** @type {Record<string, unknown>[]} */
    const rows = []
    const cursors = new Set()
    let cursor = null
    let watermark = null
    let scope = null
    let changed = false
    for (let page = 0; page < 1000; page += 1) {
      const result = await query(name, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (result?.complete !== true || !Array.isArray(result.data) ||
          !result.scope?.business_id || !result.scope.outlet_id ||
          !Number.isSafeInteger(result.snapshot_watermark)) {
        throw new Error('The local list is incomplete or cannot be verified. Refresh before relying on it.')
      }
      const currentScope = JSON.stringify([result.scope.business_id, result.scope.outlet_id, result.scope.device_id, result.scope.actor_staff_id])
      if (scope !== null && currentScope !== scope) throw new Error('The local list changed business or operator. Sign in again before continuing.')
      if (watermark !== null && watermark !== result.snapshot_watermark) { changed = true; break }
      scope = currentScope
      watermark = result.snapshot_watermark
      for (const row of result.data) {
        if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Error('The local list contains an invalid record. Refresh it.')
        rows.push(row)
      }
      if (result.pagination?.has_more === false) return rows
      const next = result.pagination?.next_cursor
      if (typeof next !== 'string' || !next || cursors.has(next) || result.data.length === 0) {
        throw new Error('The local list could not finish loading. Refresh it; no partial list has been accepted.')
      }
      cursors.add(next)
      cursor = next
    }
    if (!changed) throw new Error('The local list exceeds the safe loading limit. Use a scoped export.')
  }
  throw new Error('Local records changed while loading. Refresh the list before continuing.')
}

// ---------------------------------------------------------------------------
// Certified local sales report (R14/R15): the ONE normalization/binding
// boundary for `sales.list` rows consumed by Reports and its export.
//
// 0253 serves rows keyed by `id`; older projections used `sale_id`. Both are
// accepted here and only here. When both are present they must agree — a
// conflicting row is refused, never silently resolved. The list and
// `reports.sales_controls` must agree on scope and snapshot watermark (and
// on the controls date basis and sale/return/void counts); a concurrent
// commit between the two reads restarts the WHOLE read once, and a second
// mismatch withholds certification instead of certifying stale data.
// ---------------------------------------------------------------------------

const REPORT_SALE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const REPORT_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** @param {string} message @param {string} code @returns {Error & {code: string}} */
function reportReadError(message, code) {
  return Object.assign(new Error(message), { code })
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value @returns {boolean} */
function isReportDateString(value) {
  if (typeof value !== 'string') return false
  const match = REPORT_DATE.exec(value)
  if (!match) return false
  const month = Number(match[2])
  const day = Number(match[3])
  return month >= 1 && month <= 12 && day >= 1 && day <= 31
}

/** @param {unknown} value @returns {boolean} */
function hasNumericValue(value) {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.trim() !== '' && Number.isFinite(Number(value))
  return false
}

/** @param {unknown} row @param {string} field @returns {never} */
function invalidSaleRow(row, field) {
  throw reportReadError(`The local sales report contains an invalid row (${field}). Refresh the report.`, 'REPORTS_SALES_INVALID')
}

/**
 * Normalize one `sales.list` row to the frozen Reports shape. Accepts the
 * 0253 `id` identity and the legacy `sale_id` alias; conflicting aliases,
 * malformed money/tenders/dates and non-UUID identities are refused.
 * Money and tender values are preserved verbatim (never recomputed).
 * @param {unknown} row
 * @returns {Record<string, unknown>}
 */
export function normalizeReportSaleRow(row) {
  if (!isPlainRecord(row)) invalidSaleRow(row, 'row')
  const record = /** @type {Record<string, unknown>} */ (row)
  const hasId = record.id !== undefined && record.id !== null && record.id !== ''
  const hasSaleId = record.sale_id !== undefined && record.sale_id !== null && record.sale_id !== ''
  if (hasId && hasSaleId && String(record.id).toLowerCase() !== String(record.sale_id).toLowerCase()) {
    throw reportReadError('The local sales report contains a receipt with conflicting identities. Refresh the report.', 'REPORTS_SALES_INVALID')
  }
  const canonicalId = String(hasId ? record.id : record.sale_id)
  if (!REPORT_SALE_UUID.test(canonicalId)) invalidSaleRow(record, 'id')
  for (const field of ['subtotal', 'discount', 'tax', 'tip', 'total']) {
    if (!hasNumericValue(record[field])) invalidSaleRow(record, field)
  }
  if (!isReportDateString(record.business_date)) invalidSaleRow(record, 'business_date')
  const receiptNumber = record.receipt_number
  const receiptNumberOk = (typeof receiptNumber === 'number' && Number.isSafeInteger(receiptNumber) && receiptNumber >= 0)
    || (typeof receiptNumber === 'string' && /^\d+$/.test(receiptNumber))
  if (!receiptNumberOk) invalidSaleRow(record, 'receipt_number')
  if (record.receipt_series !== undefined && record.receipt_series !== null && typeof record.receipt_series !== 'string') {
    invalidSaleRow(record, 'receipt_series')
  }
  if (typeof record.status !== 'string' || record.status.trim() === '') invalidSaleRow(record, 'status')
  if (record.actor_staff_id !== undefined && record.actor_staff_id !== null
    && (typeof record.actor_staff_id !== 'string' || !REPORT_SALE_UUID.test(record.actor_staff_id))) {
    invalidSaleRow(record, 'actor_staff_id')
  }
  if (record.created_at !== undefined && record.created_at !== null && typeof record.created_at !== 'string') {
    invalidSaleRow(record, 'created_at')
  }
  const originalSaleId = record.original_sale_id ?? null
  if (originalSaleId !== null && (typeof originalSaleId !== 'string' || !REPORT_SALE_UUID.test(originalSaleId))) {
    invalidSaleRow(record, 'original_sale_id')
  }
  const rawTenders = record.tenders === undefined ? [] : record.tenders
  if (!Array.isArray(rawTenders)) invalidSaleRow(record, 'tenders')
  const tenders = rawTenders.map((tender) => {
    if (!isPlainRecord(tender) || typeof tender.method !== 'string' || tender.method.trim() === '' || !hasNumericValue(tender.amount)) {
      invalidSaleRow(record, 'tenders')
    }
    const tenderRecord = /** @type {Record<string, unknown>} */ (tender)
    return Object.freeze({ ...tenderRecord, method: tenderRecord.method, amount: tenderRecord.amount })
  })
  const frozenTenders = Object.freeze(tenders)
  return Object.freeze({
    ...record,
    id: canonicalId,
    sale_id: canonicalId,
    original_sale_id: originalSaleId,
    tip_total: record.tip,
    tax_total: record.tax,
    discount_total: record.discount,
    payment_method: frozenTenders.length === 1 ? String(frozenTenders[0].method || '') : frozenTenders.length > 1 ? 'split' : '',
    payment_breakdown: frozenTenders,
    tenders: frozenTenders,
    order_items: [],
  })
}

/**
 * @param {Record<string, unknown>} row
 * @returns {[string, string, bigint, string]}
 */
function reportSaleTuple(row) {
  return [
    String(row.business_date),
    String(row.receipt_series ?? ''),
    BigInt(String(row.receipt_number)),
    String(row.id).toLowerCase(),
  ]
}

/** @param {[string, string, bigint, string]} left @param {[string, string, bigint, string]} right @returns {number} */
function compareReportSaleTuples(left, right) {
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] < right[i]) return -1
    if (left[i] > right[i]) return 1
  }
  return 0
}

/**
 * Normalize a complete row set: every receipt exactly once, in the exact
 * DESC (business_date, receipt_series, receipt_number, id) tuple order the
 * server paginates in. Duplicates or out-of-order pages are refused.
 * @param {unknown} rows
 * @returns {ReadonlyArray<Record<string, unknown>>}
 */
export function normalizeReportSaleRows(rows) {
  if (!Array.isArray(rows)) {
    throw reportReadError('The local sales report contains an invalid row. Refresh the report.', 'REPORTS_SALES_INVALID')
  }
  const normalized = rows.map((row) => normalizeReportSaleRow(row))
  const seen = new Set()
  for (let i = 0; i < normalized.length; i += 1) {
    const id = String(normalized[i].id)
    if (seen.has(id)) {
      throw reportReadError('The local sales report contains a duplicated receipt. Refresh the report.', 'REPORTS_SALES_INVALID')
    }
    seen.add(id)
    if (i > 0 && compareReportSaleTuples(reportSaleTuple(normalized[i - 1]), reportSaleTuple(normalized[i])) <= 0) {
      throw reportReadError('The local sales report rows are out of order. Refresh the report.', 'REPORTS_SALES_INVALID')
    }
  }
  return Object.freeze(normalized)
}

/**
 * @param {unknown} result
 * @param {'list'|'controls'} kind
 * @returns {{scope: Record<string, unknown>, scopeKey: string, watermark: number}}
 */
function validateCertifiedEnvelope(result, kind) {
  if (!isPlainRecord(result) || result.complete !== true) {
    throw reportReadError('The local sales report is incomplete or cannot be verified. Refresh before relying on it.', 'REPORTS_SALES_INCOMPLETE')
  }
  if (!Array.isArray(result.unavailable)) {
    throw reportReadError('The local sales report returned invalid availability metadata. Refresh before relying on it.', 'REPORTS_SALES_INVALID')
  }
  if (result.unavailable.length !== 0) {
    throw reportReadError('Part of the local sales report is unavailable, so it cannot be certified. Refresh before relying on it.', 'REPORTS_SALES_INCOMPLETE')
  }
  const expectedData = kind === 'list' ? Array.isArray(result.data) : isPlainRecord(result.data)
  if (!expectedData) {
    throw reportReadError('The local sales report returned an invalid data section. Refresh the report.', 'REPORTS_SALES_INVALID')
  }
  const scope = result.scope
  if (!isPlainRecord(scope)) {
    throw reportReadError('The local sales report returned an invalid scope. Refresh before relying on it.', 'REPORTS_SALES_INVALID')
  }
  for (const field of ['business_id', 'outlet_id', 'device_id', 'actor_staff_id', 'role']) {
    if (typeof scope[field] !== 'string' || /** @type {string} */ (scope[field]).trim() === '') {
      throw reportReadError('The local sales report returned an invalid scope. Refresh before relying on it.', 'REPORTS_SALES_INVALID')
    }
  }
  if (!Number.isSafeInteger(result.snapshot_watermark) || /** @type {number} */ (result.snapshot_watermark) < 0) {
    throw reportReadError('The local sales report returned an invalid snapshot watermark. Refresh before relying on it.', 'REPORTS_SALES_INVALID')
  }
  const pagination = result.pagination
  if (!isPlainRecord(pagination) || typeof pagination.has_more !== 'boolean'
    || (pagination.next_cursor !== undefined && pagination.next_cursor !== null && typeof pagination.next_cursor !== 'string')) {
    throw reportReadError('The local sales report returned invalid pagination metadata. Refresh before relying on it.', 'REPORTS_SALES_INVALID')
  }
  if (pagination.has_more && (typeof pagination.next_cursor !== 'string' || pagination.next_cursor === '')) {
    throw reportReadError('The local sales report could not finish loading. Refresh it; no partial report has been accepted.', 'REPORTS_SALES_INCOMPLETE')
  }
  const scopeRecord = /** @type {Record<string, unknown>} */ (scope)
  return {
    scope: Object.freeze({ ...scopeRecord }),
    scopeKey: JSON.stringify([scopeRecord.business_id, scopeRecord.outlet_id, scopeRecord.device_id, scopeRecord.actor_staff_id, scopeRecord.role]),
    watermark: /** @type {number} */ (result.snapshot_watermark),
  }
}

/** @param {Record<string, unknown>} row @returns {'sale'|'return'|'void'|'failed'} */
function reportSaleClassification(row) {
  // Mirrors the 0253 controls CASE exactly: void first, then negative total.
  if (String(row.status) === 'voided') return 'void'
  if (Number(row.total) < 0) return 'return'
  if (String(row.status) === 'completed') return 'sale'
  return 'failed'
}

/**
 * Read the full certified local sales report: every `sales.list` page and
 * the `reports.sales_controls` aggregate under ONE scope + snapshot
 * watermark + date basis. A watermark/scope/count mismatch between the
 * list and controls restarts the whole read once; a second mismatch
 * withholds certification (throws REPORTS_SNAPSHOT_STALE) rather than
 * presenting a stale mix as certified. `options.isCurrent` lets the
 * caller abort late generations (scope/filter change or unmount).
 * @param {(name: string, filters: Record<string, unknown>) => Promise<unknown>} query
 * @param {{from?: string, to?: string}} [filters]
 * @param {{pageLimit?: number, isCurrent?: () => boolean}} [options]
 * @returns {Promise<{certified: true, rows: ReadonlyArray<Record<string, unknown>>, controls: Readonly<Record<string, unknown>>, scope: Readonly<Record<string, unknown>>, snapshot_watermark: number, from: string, to: string, selection: {kind: 'full', count: number, ids: ReadonlyArray<string>, certified_count: number}}>}
 */
export async function loadCertifiedLocalSalesReport(query, filters = {}, options = {}) {
  const from = filters.from
  const to = filters.to
  if ((from !== undefined && !isReportDateString(from)) || (to !== undefined && !isReportDateString(to))) {
    throw reportReadError('The local sales report dates are invalid. Refresh the report.', 'REPORTS_SALES_INVALID')
  }
  const pageLimit = options.pageLimit ?? 200
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 1000) {
    throw reportReadError('The local sales report page size is invalid. Refresh the report.', 'REPORTS_SALES_INVALID')
  }
  const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : null
  const assertCurrent = () => {
    if (isCurrent && !isCurrent()) {
      throw reportReadError('This report read was superseded by a newer one and has been ignored.', 'REPORTS_GENERATION_STALE')
    }
  }
  const controlsFilters = /** @type {Record<string, unknown>} */ ({})
  if (from !== undefined) controlsFilters.from = from
  if (to !== undefined) controlsFilters.to = to

  for (let attempt = 0; attempt < 2; attempt += 1) {
    assertCurrent()
    /** @type {unknown[]} */
    const rawRows = []
    const cursors = new Set()
    let cursor = null
    let scope = null
    let scopeKey = null
    let watermark = null
    let changed = false
    let finished = false
    for (let page = 0; page < 1000; page += 1) {
      assertCurrent()
      const result = await query('sales.list', { ...filters, limit: pageLimit, ...(cursor ? { cursor } : {}) })
      assertCurrent()
      const env = validateCertifiedEnvelope(result, 'list')
      if (scopeKey !== null && env.scopeKey !== scopeKey) {
        throw reportReadError('The local sales report changed business or operator. Sign in again before continuing.', 'REPORTS_SCOPE_CHANGED')
      }
      if (watermark !== null && env.watermark !== watermark) { changed = true; break }
      scope = env.scope
      scopeKey = env.scopeKey
      watermark = env.watermark
      const data = /** @type {{data: unknown[], pagination: {has_more: boolean, next_cursor?: string|null}}} */ (result).data
      for (const row of data) rawRows.push(row)
      const pagination = /** @type {{data: unknown[], pagination: {has_more: boolean, next_cursor?: string|null}}} */ (result).pagination
      if (pagination.has_more === false) { finished = true; break }
      const next = pagination.next_cursor
      if (typeof next !== 'string' || !next || cursors.has(next) || data.length === 0) {
        throw reportReadError('The local sales report could not finish loading. Refresh it; no partial report has been accepted.', 'REPORTS_SALES_INCOMPLETE')
      }
      cursors.add(next)
      cursor = next
    }
    if (changed) continue
    if (!finished) {
      throw reportReadError('The local sales report exceeds the safe loading limit. Use a narrower date range.', 'REPORTS_SALES_INCOMPLETE')
    }
    assertCurrent()
    const rows = normalizeReportSaleRows(rawRows)
    const controlsResult = await query('reports.sales_controls', { ...controlsFilters })
    assertCurrent()
    const controlsEnv = validateCertifiedEnvelope(controlsResult, 'controls')
    const controls = /** @type {Record<string, unknown>} */ (/** @type {{data: Record<string, unknown>}} */ (controlsResult).data)
    let mismatch = controlsEnv.scopeKey !== scopeKey || controlsEnv.watermark !== watermark
    if (controls.dataset_complete !== true) mismatch = true
    if (!isReportDateString(controls.from) || !isReportDateString(controls.to)) mismatch = true
    if (from !== undefined && controls.from !== from) mismatch = true
    if (to !== undefined && controls.to !== to) mismatch = true
    if (!mismatch) {
      const counts = { completed_sale_count: 0, return_count: 0, void_count: 0 }
      for (const row of rows) {
        const classification = reportSaleClassification(row)
        if (classification === 'sale') counts.completed_sale_count += 1
        else if (classification === 'return') counts.return_count += 1
        else if (classification === 'void') counts.void_count += 1
      }
      for (const field of /** @type {Array<keyof typeof counts>} */ (['completed_sale_count', 'return_count', 'void_count'])) {
        if (controls[field] !== undefined && Number(controls[field]) !== counts[field]) mismatch = true
      }
    }
    if (mismatch) {
      if (attempt === 0) continue
      throw reportReadError(
        'Local sales changed while the report was loading. This view is stale and is not certified — refresh the report before relying on or exporting it.',
        'REPORTS_SNAPSHOT_STALE',
      )
    }
    const modelFrom = isReportDateString(controls.from) ? /** @type {string} */ (controls.from) : from
    const modelTo = isReportDateString(controls.to) ? /** @type {string} */ (controls.to) : to
    const ids = rows.map((row) => String(row.id))
    return Object.freeze({
      certified: true,
      rows,
      controls: Object.freeze({ ...controls }),
      // Scope/watermark are proven non-null by the completed read above
      // (finished=true only after a validated envelope); casts are types-only.
      scope: /** @type {Readonly<Record<string, unknown>>} */ (scope),
      snapshot_watermark: /** @type {number} */ (watermark),
      from: /** @type {string} */ (modelFrom),
      to: /** @type {string} */ (modelTo),
      selection: Object.freeze({
        kind: 'full',
        count: ids.length,
        ids: Object.freeze([...ids]),
        certified_count: ids.length,
      }),
    })
  }
  throw reportReadError(
    'Local sales changed while the report was loading. This view is stale and is not certified — refresh the report before relying on or exporting it.',
    'REPORTS_SNAPSHOT_STALE',
  )
}

/**
 * The exact export projection of a frozen certified model (or its rows).
 * Display and export therefore read the same normalized rows.
 * @param {{rows: Record<string, unknown>[]} | Record<string, unknown>[]} input
 * @returns {Record<string, unknown>[]}
 */
export function buildReportExportRows(input) {
  const rows = Array.isArray(input) ? input : input?.rows
  if (!Array.isArray(rows)) {
    throw reportReadError('There is nothing to export for these dates.', 'REPORTS_SALES_INVALID')
  }
  return rows.map((row) => {
    const normalized = normalizeReportSaleRow(row)
    return {
      Receipt: normalized.receipt_number,
      ReceiptId: normalized.id,
      Date: String(normalized.business_date || normalized.created_at || '').slice(0, 10),
      Table: String(normalized.table_name || normalized.service_mode || ''),
      Payment: String(normalized.payment_method || ''),
      Total: Number(normalized.total),
      Tip: Number(normalized.tip_total ?? normalized.tip),
      Status: String(normalized.status || ''),
    }
  })
}

/**
 * Writer-side spreadsheet formula injection guard (shared by Main writers):
 * formula-leading text cells are written as text, never as formulas.
 * @param {unknown} value
 * @returns {unknown}
 */
export function escapeSpreadsheetCell(value) {
  if (typeof value !== 'string') return value
  return /^\s*[=+\-@\t\r|]/.test(value) ? `'${value}` : value
}

/**
 * Validate a renderer export request against the trusted Main boundary
 * (authenticated local session capabilities + scope). The actual rows are
 * rebuilt in Main from a fresh certified read; this checks the approved
 * selection identity/count and snapshot shape before any file work.
 * @param {unknown} request
 * @param {{capabilities: string[], scope: Record<string, unknown>}} boundary
 * @returns {{subset: boolean, certified: boolean, label: string, format: string, from: string, to: string, snapshot_watermark: number, ids: ReadonlyArray<string>, count: number}}
 */
export function validateReportExportRequest(request, boundary) {
  const capabilities = Array.isArray(boundary?.capabilities) ? boundary.capabilities : []
  if (!capabilities.includes('pos.reports')) {
    throw reportReadError('Exporting a sales report needs the report permission.', 'REPORTS_EXPORT_DENIED')
  }
  if (!capabilities.includes('export.manage')) {
    throw reportReadError('Exporting a sales report needs export permission (export.manage).', 'REPORTS_EXPORT_DENIED')
  }
  if (!isPlainRecord(request)) {
    throw reportReadError('The sales report export request is invalid.', 'REPORTS_EXPORT_INVALID')
  }
  const req = /** @type {Record<string, unknown>} */ (request)
  const boundaryScope = boundary?.scope
  if (!isPlainRecord(boundaryScope)) {
    throw reportReadError('The signed-in Bar scope could not be verified for export.', 'REPORTS_EXPORT_INVALID')
  }
  const requestedScope = req.scope
  if (!isPlainRecord(requestedScope)) {
    throw reportReadError('The sales report export scope is invalid.', 'REPORTS_EXPORT_INVALID')
  }
  for (const field of ['business_id', 'outlet_id', 'device_id', 'actor_staff_id']) {
    if (typeof boundaryScope[field] !== 'string' || boundaryScope[field] === '' || requestedScope[field] !== boundaryScope[field]) {
      throw reportReadError(`The sales report export scope does not match the signed-in ${field === 'actor_staff_id' ? 'operator' : field.replace('_id', '')}. Refresh the report under the current sign-in.`, 'REPORTS_EXPORT_SCOPE_MISMATCH')
    }
  }
  if (typeof boundaryScope.role === 'string' && boundaryScope.role !== ''
    && requestedScope.role !== undefined && requestedScope.role !== boundaryScope.role) {
    throw reportReadError('The sales report export scope does not match the signed-in role. Refresh the report under the current sign-in.', 'REPORTS_EXPORT_SCOPE_MISMATCH')
  }
  if (req.format !== 'excel' && req.format !== 'pdf') {
    throw reportReadError('The sales report export format is invalid.', 'REPORTS_EXPORT_INVALID')
  }
  if (!isReportDateString(req.from) || !isReportDateString(req.to) || /** @type {string} */ (req.from) > /** @type {string} */ (req.to)) {
    throw reportReadError('The sales report export dates are invalid.', 'REPORTS_EXPORT_INVALID')
  }
  if (!Number.isSafeInteger(req.snapshot_watermark) || /** @type {number} */ (req.snapshot_watermark) < 0) {
    throw reportReadError('The sales report export snapshot is invalid. Refresh the report before exporting.', 'REPORTS_EXPORT_INVALID')
  }
  const selection = req.selection
  if (!isPlainRecord(selection) || !Array.isArray(selection.ids) || selection.ids.length === 0) {
    throw reportReadError('The sales report export selection is empty or invalid.', 'REPORTS_EXPORT_INVALID')
  }
  const ids = /** @type {unknown[]} */ (selection.ids).map((id) => String(id))
  if (ids.some((id) => !REPORT_SALE_UUID.test(id))) {
    throw reportReadError('The sales report export selection contains an invalid receipt.', 'REPORTS_EXPORT_INVALID')
  }
  if (new Set(ids).size !== ids.length) {
    throw reportReadError('The sales report export selection contains a duplicated receipt.', 'REPORTS_EXPORT_INVALID')
  }
  if (!Number.isSafeInteger(selection.count) || selection.count !== ids.length) {
    throw reportReadError('The sales report export selection count does not match the approved selection. Refresh the report before exporting.', 'REPORTS_EXPORT_INVALID')
  }
  const kind = selection.kind === undefined ? 'full' : selection.kind
  if (kind !== 'full' && kind !== 'subset') {
    throw reportReadError('The sales report export selection kind is invalid.', 'REPORTS_EXPORT_INVALID')
  }
  const subset = kind === 'subset'
  if (subset) {
    if (!Number.isSafeInteger(selection.certified_count) || /** @type {number} */ (selection.certified_count) <= ids.length) {
      throw reportReadError('A subset export must state the full certified row count.', 'REPORTS_EXPORT_INVALID')
    }
  } else if (selection.certified_count !== undefined && selection.certified_count !== ids.length) {
    throw reportReadError('The sales report export selection is not the full certified selection. Refresh the report before exporting.', 'REPORTS_EXPORT_INVALID')
  }
  const from = /** @type {string} */ (req.from)
  const to = /** @type {string} */ (req.to)
  const watermark = /** @type {number} */ (req.snapshot_watermark)
  return Object.freeze({
    subset,
    certified: !subset,
    label: subset
      ? `SUBSET — ${ids.length} of ${selection.certified_count} certified rows for ${from} to ${to}; not the full certified report.`
      : `Full certified report for ${from} to ${to} at snapshot ${watermark}.`,
    format: /** @type {string} */ (req.format),
    from,
    to,
    snapshot_watermark: watermark,
    ids: Object.freeze([...ids]),
    count: ids.length,
  })
}

/**
 * Save-dialog gate shared by the trusted export writer: a cancelled picker
 * (or a scope/capability change while the picker was open) writes NOTHING.
 * @param {{pickSaveDialog: () => Promise<{canceled?: boolean, filePath?: string}>, writeExport: (filePath: string) => Promise<void>|void, revalidate?: () => Promise<boolean>|boolean}} deps
 * @returns {Promise<{success: boolean, canceled: boolean, written: boolean, filePath?: string, error?: string}>}
 */
export async function saveFrozenReportExport({ pickSaveDialog, writeExport, revalidate }) {
  const pick = await pickSaveDialog()
  if (!pick || pick.canceled || !pick.filePath) return { success: false, canceled: true, written: false }
  if (revalidate) {
    const stillValid = await revalidate()
    if (!stillValid) {
      return { success: false, canceled: false, written: false, error: 'The signed-in Bar, outlet or operator changed while the save dialog was open. Nothing was written — reopen the report under the current sign-in.' }
    }
  }
  await writeExport(pick.filePath)
  return { success: true, canceled: false, written: true, filePath: pick.filePath }
}
