// @ts-check
// CC23 (bounded) — provable scope for the Activity Log, its export and bulk
// outcomes. Pure helpers:
// - one canonical filter set (company, dates, normalised search) drives the
//   list read, the totals/summary decision and the export preview;
// - search is applied to the full fetched set BEFORE paging (the previous
//   code filtered only the visible page slice, hiding matches beyond it);
// - ordering is stable: created_at desc, then id desc as the tie-break
//   cursor, so paging cannot skip or repeat rows sharing a timestamp;
// - spreadsheet formula-leading text cells are escaped as text;
// - bulk result envelopes are decoded before any reload, so a refusal is
//   never mistaken for success.

/** @param {unknown} value @returns {string} trimmed lower-case search term */
export function normalizeSearchTerm(value) {
  return String(value ?? '').trim().toLowerCase()
}

/**
 * @param {Record<string, unknown>} log
 * @param {string} term normalized term (empty matches everything)
 */
export function matchesActivitySearch(log, term) {
  if (!term) return true
  const haystacks = [
    log?.action,
    log?.actor_email,
    log?.lodge_name,
    log?.lodge_id,
    log?.entity_type,
    log?.entity_id,
    typeof log?.details === 'string' ? log.details : JSON.stringify(log?.details ?? '')
  ]
  return haystacks.some((value) => String(value ?? '').toLowerCase().includes(term))
}

/** Stable audit order: newest first, id descending as tie-break cursor. */
/** @param {Record<string, unknown>} a @param {Record<string, unknown>} b */
export function compareActivityLogs(a, b) {
  const timeDiff = new Date(String(b?.created_at ?? '')).getTime() - new Date(String(a?.created_at ?? '')).getTime()
  if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff
  return String(b?.id ?? '').localeCompare(String(a?.id ?? ''))
}

/**
 * Search-then-page over the fetched set.
 * @param {Array<Record<string, unknown>>} logs
 * @param {{search?:unknown, page?:number, pageSize?:number}} [options]
 */
export function filterAndPageActivityLogs(logs, { search = '', page = 1, pageSize = 25 } = {}) {
  const term = normalizeSearchTerm(search)
  const filtered = (Array.isArray(logs) ? logs : [])
    .filter((log) => matchesActivitySearch(log, term))
    .sort(compareActivityLogs)
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 25
  const totalPages = Math.max(1, Math.ceil(filtered.length / size))
  const currentPage = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages)
  const start = (currentPage - 1) * size
  return {
    rows: filtered.slice(start, start + size),
    filtered,
    page: currentPage,
    totalPages,
    total: filtered.length
  }
}

/**
 * Canonical filter object sent to list + totals + export. `summarySupported`
 * records whether the current summary RPC can represent the filter: it
 * accepts only start/end, so lodge/search/product-filtered views must hide
 * the summary until the RPC is extended (backend gap, see report).
 * @param {{lodgeId?:unknown, start?:unknown, end?:unknown, search?:unknown, productId?:unknown}} filters
 */
export function buildCanonicalActivityFilters({ lodgeId = '', start = '', end = '', search = '', productId = '' } = {}) {
  const canonical = {
    lodge_id: String(lodgeId ?? '').trim() || null,
    start: String(start ?? '').trim() || null,
    end: String(end ?? '').trim() || null,
    search: normalizeSearchTerm(search),
    product_id: String(productId ?? '').trim() || null
  }
  canonical.summarySupported = !canonical.lodge_id && !canonical.search && !canonical.product_id
  return canonical
}

/** Human-readable scope sentence for the export preview. */
export function describeActivityScope(filters) {
  const parts = []
  if (filters?.lodge_id) parts.push('selected company only')
  if (filters?.start || filters?.end) parts.push(`${filters.start || '…'} to ${filters.end || '…'}`)
  if (filters?.search) parts.push(`search “${filters.search}”`)
  if (filters?.product_id) parts.push(`product ${filters.product_id}`)
  return parts.length ? parts.join(' · ') : 'all companies, all dates'
}

/**
 * Escape a spreadsheet text cell that would otherwise be interpreted as a
 * formula (leading =, +, -, @, tab or carriage return, optionally after
 * spaces). Prefixing with an apostrophe forces text in Excel/Sheets.
 * Non-strings (numbers, booleans, null) pass through untouched.
 * @param {unknown} value @returns {unknown}
 */
export function escapeSpreadsheetCell(value) {
  if (typeof value !== 'string') return value
  if (/^\s*[=+\-@\t\r|]/.test(value)) return `'${value}`
  return value
}

/** Map rows to export-safe rows for the given keys. */
export function prepareExportRows(rows, keys) {
  const list = Array.isArray(rows) ? rows : []
  const cols = Array.isArray(keys) ? keys : []
  return list.map((row) => {
    const out = {}
    for (const key of cols) out[key] = escapeSpreadsheetCell(row?.[key] ?? '')
    return out
  })
}

/**
 * Export scope preview: explicit Current selection vs All matching, with the
 * exact row count that will be written. Callers must confirm this preview
 * before invoking the exporter ('all' fetches matching pages first).
 * @param {{mode:'current'|'all', currentCount:number, matchingCount:number|null, filters:ReturnType<typeof buildCanonicalActivityFilters>}} input
 */
export function previewActivityExport({ mode, currentCount = 0, matchingCount = null, filters } = {}) {
  const scope = describeActivityScope(filters)
  if (mode === 'all') {
    return {
      mode,
      count: matchingCount,
      label: 'All matching rows',
      description: `Every row matching: ${scope}.${matchingCount === null ? ' Count not loaded yet — fetch matching rows first.' : ''}`
    }
  }
  return {
    mode: 'current',
    count: currentCount,
    label: 'Current selection',
    description: `Rows currently matching the filters/search on screen (${currentCount} loaded): ${scope}.`
  }
}

/**
 * Decode a bulk-action envelope BEFORE any reload. Negative envelopes
 * (ok:false / success:false / error text / non-object) are failures with a
 * message; only an explicit positive receipt counts as success.
 * @param {unknown} result
 * @returns {{ok:boolean, message:string, affected:number|null}}
 */
export function decodeBulkOutcome(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, message: 'The bulk action returned no usable receipt. Selection kept — check outcome before retrying.', affected: null }
  }
  const record = /** @type {Record<string, unknown>} */ (result)
  const errorText = typeof record.error === 'string' && record.error.trim() ? record.error : ''
  if (record.ok !== true && record.success !== true) {
    return { ok: false, message: errorText || 'The bulk action was refused. Selection and action kept for retry.', affected: null }
  }
  if (errorText) return { ok: false, message: errorText, affected: null }
  const affectedRaw = record.updated ?? record.deleted ?? record.notified
  const affected = typeof affectedRaw === 'number' && Number.isFinite(affectedRaw) ? affectedRaw : null
  return { ok: true, message: affected === null ? 'Bulk action completed.' : `Bulk action completed. ${affected} item(s) affected.`, affected }
}
