/**
 * Offline catalogue spreadsheet transfer for the local Bar authority.
 *
 * The only business effect of an import is one `catalogue.bar_product.save`
 * command per validated row, dispatched through the authenticated local Bar
 * runtime exactly like the original product wizard. Nothing here talks to
 * Supabase, and a parse/validation failure never reaches the database.
 *
 * The export is read-only: it renders already-verified local query rows into a
 * workbook on the operator's disk.
 */
import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import * as XLSX from '@e965/xlsx'

export const CATALOGUE_IMPORT_LIMIT = 1000
export const CATALOGUE_IMPORT_MAX_BYTES = 10 * 1024 * 1024

/** Column order written on export and accepted on import (case-insensitive). */
export const CATALOGUE_COLUMNS = Object.freeze([
  'name',
  'category',
  'price',
  'barcode',
  'track_stock',
  'stock_name',
  'stock_category',
  'stock_unit',
  'opening_stock',
  'reorder_level',
  'unit_cost',
  'selling_price',
  'available'
])

const MAX_DECIMALS = 2

/** @param {unknown} value */
function text(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** @param {unknown} value */
function parseMoney(value) {
  // Do not silently reinterpret locale-formatted values such as "1,23" as
  // "123". The import template uses a plain decimal point and rejects group
  // separators until their locale can be established explicitly.
  const raw = text(value)
  if (!raw) return null
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(raw)) return null
  const amount = Number(raw)
  if (!Number.isFinite(amount) || amount < 0) return null
  return amount
}

/** @param {unknown} value */
function parseQuantity(value) {
  const raw = text(value)
  if (!raw) return 0
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(raw)) return null
  const quantity = Number(raw)
  if (!Number.isFinite(quantity) || quantity < 0) return null
  return quantity
}

/** @param {unknown} value @param {boolean} fallback */
function parseBoolean(value, fallback) {
  const raw = text(value).toLowerCase()
  if (!raw) return fallback
  if (['true', 'yes', 'y', '1', 'available', 'active'].includes(raw)) return true
  if (['false', 'no', 'n', '0', 'unavailable', 'inactive'].includes(raw)) return false
  return null
}

/**
 * Normalize one spreadsheet row into a validated product request.
 * @param {Record<string, unknown>} raw
 * @param {number} index zero-based data row index (row 2 in a spreadsheet)
 * @returns {{ok: true, row: Record<string, unknown>} | {ok: false, error: string}}
 */
export function normalizeCatalogueRow(raw, index) {
  const suppliedRow = Number(raw?.row_number)
  const displayRow = Number.isSafeInteger(suppliedRow) && suppliedRow >= 2 ? suppliedRow : index + 2
  const name = text(raw?.name)
  if (!name) return { ok: false, error: `Row ${displayRow}: a product name is required.` }
  if (name.length > 200) return { ok: false, error: `Row ${displayRow}: the product name must be 200 characters or fewer.` }
  const price = parseMoney(raw?.price)
  if (price === null) return { ok: false, error: `Row ${displayRow}: price must be a number greater than zero with at most ${MAX_DECIMALS} decimals.` }
  if (price <= 0) return { ok: false, error: `Row ${displayRow}: price must be greater than zero.` }
  const category = text(raw?.category) || 'General'
  if (category.length > 80) return { ok: false, error: `Row ${displayRow}: the category must be 80 characters or fewer.` }
  const barcode = text(raw?.barcode)
  if (barcode.length > 128) return { ok: false, error: `Row ${displayRow}: the barcode must be 128 characters or fewer.` }
  const trackStock = parseBoolean(raw?.track_stock, true)
  if (trackStock === null) return { ok: false, error: `Row ${displayRow}: track_stock must be yes or no.` }
  const available = parseBoolean(raw?.available, true)
  if (available === null) return { ok: false, error: `Row ${displayRow}: available must be yes or no.` }
  const stockName = text(raw?.stock_name) || name
  if (stockName.length > 200) return { ok: false, error: `Row ${displayRow}: the stock name must be 200 characters or fewer.` }
  const stockCategory = text(raw?.stock_category) || category
  if (stockCategory.length > 80) return { ok: false, error: `Row ${displayRow}: the stock category must be 80 characters or fewer.` }
  const stockUnit = text(raw?.stock_unit) || 'unit'
  if (stockUnit.length > 32) return { ok: false, error: `Row ${displayRow}: the stock unit must be 32 characters or fewer.` }
  const openingStock = parseQuantity(raw?.opening_stock)
  if (openingStock === null) return { ok: false, error: `Row ${displayRow}: opening_stock must be a number of zero or more.` }
  if (!trackStock && openingStock > 0) return { ok: false, error: `Row ${displayRow}: opening stock requires track_stock to be yes.` }
  const reorderLevel = parseQuantity(raw?.reorder_level)
  if (reorderLevel === null) return { ok: false, error: `Row ${displayRow}: reorder_level must be a number of zero or more.` }
  const unitCost = parseMoney(raw?.unit_cost)
  if (unitCost === null && text(raw?.unit_cost)) return { ok: false, error: `Row ${displayRow}: unit_cost must be a number of zero or more.` }
  const sellingPrice = text(raw?.selling_price) ? parseMoney(raw?.selling_price) : price
  if (sellingPrice === null) return { ok: false, error: `Row ${displayRow}: selling_price must be a number of zero or more.` }
  return {
    ok: true,
    row: {
      row_number: displayRow,
      name,
      category,
      price,
      barcode: barcode || null,
      track_stock: trackStock,
      stock_name: stockName,
      stock_category: stockCategory,
      stock_unit: stockUnit,
      opening_stock: openingStock,
      reorder_level: reorderLevel,
      unit_cost: unitCost ?? 0,
      selling_price: sellingPrice,
      available
    }
  }
}

/**
 * Parse and validate a spreadsheet without writing anything.
 * @param {string} filePath
 * @returns {{ok: true, fileName: string, sheetName: string, sourceSha256: string, rows: Record<string, unknown>[], errors: string[]} | {ok: false, error: string}}
 */
export function parseCatalogueWorkbook(filePath) {
  let workbook
  let sourceBytes
  try {
    sourceBytes = readFileSync(filePath)
  } catch {
    return { ok: false, error: 'The selected file could not be read as a spreadsheet. Use the exported .xlsx template or a .csv with the same column headings.' }
  }
  if (sourceBytes.byteLength > CATALOGUE_IMPORT_MAX_BYTES) {
    return { ok: false, error: `The selected spreadsheet is larger than ${Math.round(CATALOGUE_IMPORT_MAX_BYTES / (1024 * 1024))} MB. Split it into smaller imports and try again.` }
  }
  try {
    // Keep workbook expansion bounded before converting sheet cells into
    // JavaScript objects. One extra row lets us detect an oversized import.
    workbook = XLSX.read(sourceBytes, { type: 'buffer', sheetRows: CATALOGUE_IMPORT_LIMIT + 1 })
  } catch {
    return { ok: false, error: 'The selected file is not a readable spreadsheet. Use the exported .xlsx template or a .csv with the same column headings.' }
  }
  const sheetName = workbook.SheetNames[0]
  const sheet = sheetName ? workbook.Sheets[sheetName] : null
  if (!sheet) return { ok: false, error: 'The selected workbook has no worksheet.' }
  const fullRange = typeof sheet['!fullref'] === 'string' ? XLSX.utils.decode_range(sheet['!fullref']) : null
  if (fullRange && fullRange.e.r >= CATALOGUE_IMPORT_LIMIT + 1) {
    return { ok: false, error: `Import at most ${CATALOGUE_IMPORT_LIMIT} products at a time.` }
  }
  const parsedRange = typeof sheet['!ref'] === 'string' ? XLSX.utils.decode_range(sheet['!ref']) : null
  if (parsedRange && parsedRange.e.c >= CATALOGUE_COLUMNS.length) {
    return { ok: false, error: `The spreadsheet has columns beyond the ${CATALOGUE_COLUMNS.length} supported catalogue fields.` }
  }
  /** @type {unknown[][]} */
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: true })
  const headings = (matrix[0] || []).map((value) => text(value).toLowerCase())
  const knownHeadings = new Set(CATALOGUE_COLUMNS)
  const seenHeadings = new Set()
  for (const heading of headings) {
    if (!heading) continue
    if (!knownHeadings.has(heading)) return { ok: false, error: `The spreadsheet contains an unsupported column heading “${heading}”. Use the exported catalogue template.` }
    if (seenHeadings.has(heading)) return { ok: false, error: `The spreadsheet repeats the “${heading}” column heading.` }
    seenHeadings.add(heading)
  }
  if (!seenHeadings.has('name') || !seenHeadings.has('price')) {
    return { ok: false, error: 'The spreadsheet must include the name and price headings from the exported catalogue template.' }
  }
  const rowIndexes = headings.map((heading, index) => heading ? index : -1)
  /** @type {Record<string, unknown>[]} */
  const rawRows = matrix.slice(1).flatMap((cells, offset) => {
    if (!cells.some((cell) => text(cell))) return []
    if (cells.some((cell, index) => (typeof rowIndexes[index] !== 'number' || rowIndexes[index] < 0) && Boolean(text(cell)))) {
      return [{ row_number: offset + 2, _unsupported_column_data: true }]
    }
    /** @type {Record<string, unknown>} */
    const row = { row_number: offset + 2 }
    rowIndexes.forEach((column, index) => {
      if (column >= 0) row[headings[index]] = cells[column] ?? ''
    })
    return [row]
  })
  if (rawRows.length === 0) return { ok: false, error: 'The selected sheet has no product rows below its headings.' }
  if (rawRows.length > CATALOGUE_IMPORT_LIMIT) return { ok: false, error: `Import at most ${CATALOGUE_IMPORT_LIMIT} products at a time.` }
  /** @type {Record<string, unknown>[]} */
  const rows = []
  /** @type {string[]} */
  const errors = []
  const seenNames = new Set()
  rawRows.forEach((raw, index) => {
    if (raw._unsupported_column_data === true) {
      errors.push(`Row ${raw.row_number}: values appear under a blank column heading.`)
      return
    }
    const normalized = normalizeCatalogueRow(raw, index)
    if (!normalized.ok) { errors.push(normalized.error); return }
    const key = String(normalized.row.name).toLowerCase()
    if (seenNames.has(key)) { errors.push(`Row ${normalized.row.row_number}: “${normalized.row.name}” appears more than once in the file.`); return }
    seenNames.add(key)
    rows.push(normalized.row)
  })
  return {
    ok: true,
    fileName: filePath,
    sheetName,
    sourceSha256: createHash('sha256').update(sourceBytes).digest('hex'),
    rows,
    errors
  }
}

/**
 * Create the immutable identity of a validated import before any row is
 * written. Electron main persists this exact plan in the protected,
 * business/outlet/actor-bound recovery store; the renderer must never
 * regenerate row or operation IDs when resuming it.
 *
 * @param {{fileName?:string,sheetName?:string,sourceSha256?:string,rows:Record<string,unknown>[],errors?:string[]}} parsed
 * @param {{businessId:string,outletId:string|null,actorId:string}} scope
 */
export function createCatalogueImportPlan(parsed, scope) {
  const businessId = typeof scope?.businessId === 'string' ? scope.businessId.trim() : ''
  const outletId = typeof scope?.outletId === 'string' && scope.outletId.trim() ? scope.outletId.trim() : null
  const actorId = typeof scope?.actorId === 'string' ? scope.actorId.trim() : ''
  if (!businessId || !actorId) throw new TypeError('A verified business and operator are required to prepare a catalogue import.')
  const validationErrors = Array.isArray(parsed?.errors) ? parsed.errors.slice(0, CATALOGUE_IMPORT_LIMIT) : []
  if (!Array.isArray(parsed?.rows) || parsed.rows.length > CATALOGUE_IMPORT_LIMIT
    || (parsed.rows.length < 1 && validationErrors.length === 0)) {
    throw new TypeError('The catalogue import plan has an invalid row count.')
  }
  const normalizedRows = parsed.rows.map((candidate, index) => {
    const normalized = normalizeCatalogueRow(candidate, index)
    if (!normalized.ok) throw new TypeError(normalized.error)
    return {
      ...normalized.row,
      row_id: randomUUID(),
      operation_id: randomUUID()
    }
  })
  const body = {
    preview_id: randomUUID(),
    scope: { business_id: businessId, outlet_id: outletId, actor_id: actorId },
    source: {
      file_name: typeof parsed.fileName === 'string' ? parsed.fileName.split(/[\\/]/).pop() : null,
      sheet_name: typeof parsed.sheetName === 'string' ? parsed.sheetName : null,
      sha256: /^[a-f0-9]{64}$/i.test(String(parsed.sourceSha256 || '')) ? String(parsed.sourceSha256).toLowerCase() : null
    },
    rows: normalizedRows,
    validation_errors: validationErrors
  }
  const plan_hash = createHash('sha256').update(JSON.stringify(body)).digest('hex')
  return { ...body, plan_hash }
}

/**
 * Build the read-only catalogue workbook for export.
 * @param {{menu: Record<string, unknown>[], stock: Record<string, unknown>[]}} data
 * @returns {Buffer}
 */
export function buildCatalogueWorkbook(data) {
  const menu = Array.isArray(data?.menu) ? data.menu : []
  const stock = Array.isArray(data?.stock) ? data.stock : []
  const worksheetRows = menu.map((item) => {
    const linked = item.inventory_item_id
      ? stock.find((row) => row.id === item.inventory_item_id) || null
      : null
    return {
      name: text(item.name),
      category: text(item.category),
      price: item.price ?? '',
      barcode: text(item.barcode),
      track_stock: item.track_stock === true ? 'yes' : 'no',
      stock_name: text(linked?.name ?? item.name),
      stock_category: text(linked?.category ?? item.category),
      stock_unit: text(linked?.unit ?? item.unit ?? 'unit'),
      opening_stock: '',
      reorder_level: linked?.reorder_level ?? '',
      unit_cost: linked?.latest_unit_cost ?? '',
      selling_price: linked?.selling_price ?? item.price ?? '',
      available: item.is_available === false ? 'no' : 'yes'
    }
  })
  const sheet = XLSX.utils.json_to_sheet(worksheetRows, { header: [...CATALOGUE_COLUMNS] })
  sheet['!cols'] = CATALOGUE_COLUMNS.map((column) => ({ wch: column.length <= 6 ? 12 : 20 }))
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, 'Products')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
}

/**
 * Map a validated preview row onto the exact product-save request the original
 * wizard sends, so imports use the same scoped local command and contract.
 * @param {Record<string, unknown>} row
 * @param {{operationKey: string, operationId?: string, outletId: string|null} | {operationKey?: string, operationId: string, outletId: string|null}} scope
 */
export function buildProductSaveRequest(row, scope) {
  return {
    operation_key: scope.operationId || scope.operationKey,
    name: String(row.name),
    category: String(row.category),
    price: Number(row.price),
    barcode: row.barcode || null,
    is_available: row.available !== false,
    stock_mode: 'create',
    track_stock: row.track_stock === true,
    stock_name: String(row.stock_name),
    stock_category: String(row.stock_category),
    stock_unit: String(row.stock_unit),
    stock_barcode: row.barcode || null,
    outlet_id: scope.outletId || null,
    opening_stock: Number(row.opening_stock || 0),
    reorder_level: Number(row.reorder_level || 0),
    unit_cost: Number(row.unit_cost || 0),
    selling_price: Number(row.selling_price || row.price || 0),
    depletion_qty: 1,
    pack6: false,
    pack12: false,
    pack24: false,
    pack6Barcode: null,
    pack12Barcode: null,
    pack24Barcode: null
  }
}
