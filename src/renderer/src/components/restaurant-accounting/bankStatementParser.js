// @ts-check
/**
 * Exact bank-statement amount parsing (B1). String/BigInt arithmetic only:
 * amounts become signed integer cents and serialize back to exact
 * two-decimal strings — never through Number(). Profiles are explicit:
 * 'point' (default) accepts plain point decimals and valid comma triplets
 * (1,234.56) but refuses ambiguous groupings (12,34); 'comma' accepts
 * decimal-comma with space/dot triplets (1 234,56 / 1.234,56 / 12,34).
 * Exponent/hex/internal spaces/conflicting punctuation/signs on
 * debit/credit, >2dp scale and invalid calendar dates are precise errors.
 */

export const BANK_STATEMENT_MAX_ROWS = 1000
const MAX_ROWS = BANK_STATEMENT_MAX_ROWS
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** @param {bigint} cents */
export function formatCentsSigned(cents) {
  const negative = cents < 0n
  const absolute = negative ? -cents : cents
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}

/**
 * @param {string} text
 * @param {{profile?: 'point'|'comma', allowNegative?: boolean}} [options]
 * @returns {bigint|null} cents, or null when blank
 * @throws {Error} precise parse failure
 */
export function parseBankAmountToCents(text, options = {}) {
  const profile = options.profile === 'comma' ? 'comma' : 'point'
  const allowNegative = options.allowNegative === true
  const raw = String(text ?? '')
  const trimmed = raw.trim()
  if (trimmed === '') return null
  if (/\s/.test(trimmed) && profile === 'point') {
    throw new Error(`Amount "${raw}" contains internal spaces; use digits with the selected decimal profile.`)
  }
  let sign = 1n
  let body = trimmed
  if (body.startsWith('-') || body.startsWith('+')) {
    if (body.startsWith('-') && !allowNegative) throw new Error(`Amount "${raw}" must not be negative in this column.`)
    if (body.startsWith('-')) sign = -1n
    body = body.slice(1)
  }
  if (/[eExX]/.test(body)) throw new Error(`Amount "${raw}" uses exponent or hex notation, which statements must not contain.`)
  /** @type {bigint} */
  let cents
  if (profile === 'point') {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(body)) {
      throw new Error(`Amount "${raw}" is not a valid point-decimal amount (use digits with optional .cents; ambiguous groupings like 12,34 are refused — select the comma-decimal profile if the statement uses it).`)
    }
    const [wholePart, fraction = ''] = body.replace(/,/g, '').split('.')
    cents = BigInt(wholePart) * 100n + BigInt((fraction + '00').slice(0, 2))
  } else {
    if (!/^(?:\d+|\d{1,3}(?:[. ]\d{3})+),\d{1,2}$/.test(body)) {
      throw new Error(`Amount "${raw}" is not a valid comma-decimal amount (use digits with a decimal comma and optional space/dot triplets).`)
    }
    const [wholePart, fraction] = body.split(',')
    cents = BigInt(wholePart.replace(/[. ]/g, '')) * 100n + BigInt((fraction + '00').slice(0, 2))
  }
  return sign * cents
}

/** @param {string} text YYYY-MM-DD real calendar date */
export function isValidStatementDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '').trim())
  if (!match) return false
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * Validate mapped statement rows exactly. Returns parsed rows (integer
 * cents) plus every row/column error; never throws for row problems.
 * @param {Array<Array<unknown>>} records raw CSV records (cells)
 * @param {{date:number, description:number, debit:number, credit:number, balance:number, reference?:number}} mapping
 * @param {{profile?: 'point'|'comma'}} [options]
 */
export function validateBankStatementRows(records, mapping, options = {}) {
  const profile = options.profile === 'comma' ? 'comma' : 'point'
  /** @type {Array<{row:number, column:string, raw:string, message:string}>} */ const errors = []
  /** @type {Array<Record<string, unknown>>} */ const rows = []
  const list = Array.isArray(records) ? records : []
  if (list.length > MAX_ROWS) {
    errors.push({ row: 0, column: 'rows', raw: String(list.length), message: `Statement has ${list.length} rows; the limit is ${MAX_ROWS} until an atomic multi-part import exists.` })
  }
  /** @type {(rowIdx:number, column:string, raw:unknown, message:string) => void} */
  const fail = (rowIdx, column, raw, message) => errors.push({ row: rowIdx + 2, column, raw: String(raw ?? ''), message })

  list.forEach((columns, index) => {
    const cell = (/** @type {number} */ columnIndex) => String(columns?.[columnIndex] ?? '')
    const rawDate = cell(mapping.date).trim()
    const description = cell(mapping.description).trim()
    const rawReference = mapping.reference != null && mapping.reference >= 0 ? cell(mapping.reference).trim() : ''
    let debitCents = null
    let creditCents = null
    let balanceCents = null
    let debitFailed = false
    let creditFailed = false
    try { debitCents = parseBankAmountToCents(cell(mapping.debit), { profile }) } catch (e) { debitFailed = true; fail(index, 'debit', cell(mapping.debit), /** @type {Error} */ (e).message) }
    try { creditCents = parseBankAmountToCents(cell(mapping.credit), { profile }) } catch (e) { creditFailed = true; fail(index, 'credit', cell(mapping.credit), /** @type {Error} */ (e).message) }
    try { balanceCents = parseBankAmountToCents(cell(mapping.balance), { profile, allowNegative: true }) } catch (e) { fail(index, 'balance', cell(mapping.balance), /** @type {Error} */ (e).message) }
    if (balanceCents === null && !errors.some((entry) => entry.row === index + 2 && entry.column === 'balance')) {
      fail(index, 'balance', cell(mapping.balance), 'Balance after is missing evidence; every statement row must carry its running balance.')
    }
    if (!isValidStatementDate(rawDate)) fail(index, 'date', rawDate, 'Date must be a real calendar date as YYYY-MM-DD.')
    if (!description) fail(index, 'description', description, 'Description is required.')
    const debit = debitCents ?? 0n
    const credit = creditCents ?? 0n
    if (!debitFailed && !creditFailed) {
      if (debit > 0n && credit > 0n) fail(index, 'debit/credit', `${cell(mapping.debit)} / ${cell(mapping.credit)}`, 'Exactly one of debit or credit may be positive.')
      else if (debit === 0n && credit === 0n) fail(index, 'debit/credit', `${cell(mapping.debit)} / ${cell(mapping.credit)}`, 'One side must be a positive debit or credit.')
    }
    rows.push({
      rowNumber: index + 2,
      transaction_date: rawDate,
      description,
      debitCents: debit,
      creditCents: credit,
      signedCents: credit - debit,
      balanceCents,
      reference: rawReference || null,
      raw: {
        date: cell(mapping.date), description: cell(mapping.description), debit: cell(mapping.debit),
        credit: cell(mapping.credit), balance: cell(mapping.balance), reference: mapping.reference != null && mapping.reference >= 0 ? cell(mapping.reference) : ''
      }
    })
  })

  // Direction + running-balance chain (never silently reorder rows).
  let direction = 'ascending'
  const datedRows = rows.filter((row) => isValidStatementDate(row.transaction_date))
  if (datedRows.length > 1) {
    let ascending = true
    let descending = true
    for (let i = 1; i < datedRows.length; i += 1) {
      if (datedRows[i].transaction_date > datedRows[i - 1].transaction_date) descending = false
      if (datedRows[i].transaction_date < datedRows[i - 1].transaction_date) ascending = false
    }
    if (!ascending && !descending) {
      errors.push({ row: 0, column: 'date', raw: '', message: 'Statement dates change direction; rows must be in one consistent order.' })
    } else if (descending && !ascending) {
      direction = 'descending'
    }
  }
  for (let i = 1; i < rows.length; i += 1) {
    const previous = rows[i - 1]
    const current = rows[i]
    if (previous.balanceCents === null || current.balanceCents === null) continue
    const expected = direction === 'ascending'
      ? previous.balanceCents + current.signedCents
      : previous.balanceCents - previous.signedCents
    if (expected !== current.balanceCents) {
      errors.push({
        row: current.rowNumber, column: 'balance', raw: current.raw.balance,
        message: `Running balance does not reconcile: expected ${formatCentsSigned(expected)} from the previous row, statement shows ${formatCentsSigned(current.balanceCents)}.`
      })
    }
  }

  const debitTotal = rows.reduce((sum, row) => sum + row.debitCents, 0n)
  const creditTotal = rows.reduce((sum, row) => sum + row.creditCents, 0n)
  return {
    rows,
    errors,
    direction,
    totals: { debitCents: debitTotal, creditCents: creditTotal, count: rows.length }
  }
}

/** Statement direction from YYYY-MM-DD strings (rows already validated). */
function statementDirection(dates) {
  let ascending = true
  let descending = true
  for (let i = 1; i < dates.length; i += 1) {
    if (dates[i] > dates[i - 1]) descending = false
    if (dates[i] < dates[i - 1]) ascending = false
  }
  if (!ascending && !descending) return null
  return descending && !ascending ? 'descending' : 'ascending'
}

/** @param {unknown} value @returns {Record<string, unknown>} */
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return /** @type {Record<string, unknown>} */ (value)
}

const INTENT_MAPPING_KEYS = ['date', 'description', 'debit', 'credit', 'balance', 'reference']

/**
 * Build one immutable, reviewed local import intent from the EFFECTIVE
 * (post manual re-map) column mapping. The local service contract requires a
 * usable bank reference on every row, so reference-free statements are
 * refused here (the hosted contract, which allows a null reference, keeps
 * using validateBankStatementRows directly). Filename is display metadata
 * only and is never part of the canonical digest. Throws precise errors.
 * @param {{businessId:string, outletId:string, bankAccountId:string, fileName?:string, headers?:string[], records:Array<Array<unknown>>, mapping:Record<string, unknown>, profile?:string}} input
 */
export function buildBankStatementIntent(input) {
  const businessId = String(input?.businessId || '')
  const outletId = String(input?.outletId || '')
  const bankAccountId = String(input?.bankAccountId || '')
  if (!UUID_RE.test(businessId) || !UUID_RE.test(outletId) || !UUID_RE.test(bankAccountId)) {
    throw new Error('The statement review needs a verified business, outlet and bank account. Nothing was frozen.')
  }
  const profile = input?.profile === 'comma' ? 'comma' : (input?.profile === 'point' || input?.profile === undefined ? 'point' : null)
  if (!profile) throw new Error(`Amount format "${String(input?.profile)}" is not supported; choose point or comma decimal.`)
  const mappingInput = (input?.mapping && typeof input.mapping === 'object') ? input.mapping : {}
  /** @type {Record<string, number>} */
  const mapping = {}
  for (const key of ['date', 'description', 'debit', 'credit', 'balance']) {
    const value = mappingInput[key]
    if (!Number.isInteger(value) || /** @type {number} */ (value) < 0) {
      throw new Error(`Map the ${key} column before reviewing this statement. Nothing was frozen.`)
    }
    mapping[key] = /** @type {number} */ (value)
  }
  const referenceIndex = mappingInput.reference
  if (!Number.isInteger(referenceIndex) || /** @type {number} */ (referenceIndex) < 0) {
    throw new Error('Reference-free statements cannot be imported on this Bar: map a Reference column with a bank reference on every row. Nothing was frozen.')
  }
  mapping.reference = /** @type {number} */ (referenceIndex)
  const mappedColumns = INTENT_MAPPING_KEYS.map((key) => mapping[key])
  if (new Set(mappedColumns).size !== mappedColumns.length) {
    throw new Error('Each statement column must be mapped once; two fields share a column. Nothing was frozen.')
  }
  const records = Array.isArray(input?.records) ? input.records : []
  if (records.length === 0) throw new Error('The statement has no transaction rows to review. Nothing was frozen.')
  if (records.length > MAX_ROWS) {
    throw new Error(`Statement has ${records.length} rows; the limit is ${MAX_ROWS} until an atomic multi-part import exists. Nothing was frozen.`)
  }
  const parsed = validateBankStatementRows(records, /** @type {{date:number,description:number,debit:number,credit:number,balance:number,reference:number}} */ (mapping), { profile })
  if (parsed.errors.length) {
    const first = parsed.errors[0]
    throw new Error(`Statement is not ready to freeze: row ${first.row} (${first.column}): ${first.message}${parsed.errors.length > 1 ? ` (+${parsed.errors.length - 1} more statement errors)` : ''}`)
  }
  const seen = new Map()
  const lines = parsed.rows.map((row) => {
    const reference = String(row.reference ?? '')
    if (!reference.trim()) {
      throw new Error(`Statement row ${row.rowNumber} has no bank reference; every row needs its statement reference before import. Nothing was frozen.`)
    }
    if (reference.trim().length > 120) {
      throw new Error(`Statement row ${row.rowNumber} reference exceeds 120 characters. Nothing was frozen.`)
    }
    const key = `${row.transaction_date}|${reference}`
    if (seen.has(key)) {
      throw new Error(`Duplicate date+reference inside this file at row ${row.rowNumber} (same as row ${seen.get(key)}). Two genuine fees need distinct bank references. Nothing was frozen.`)
    }
    seen.set(key, row.rowNumber)
    if (String(row.description).length > 500) {
      throw new Error(`Statement row ${row.rowNumber} description exceeds 500 characters. Nothing was frozen.`)
    }
    if (row.balanceCents === null || row.signedCents === 0n) {
      throw new Error(`Statement row ${row.rowNumber} is missing signed amount or balance evidence. Nothing was frozen.`)
    }
    const raw = /** @type {{date:string,description:string,debit:string,credit:string,balance:string,reference:string}} */ (row.raw)
    return {
      row_number: row.rowNumber,
      external_ref: reference,
      statement_date: row.transaction_date,
      amount: formatCentsSigned(/** @type {bigint} */ (row.signedCents)),
      debit: formatCentsSigned(/** @type {bigint} */ (row.debitCents)),
      credit: formatCentsSigned(/** @type {bigint} */ (row.creditCents)),
      balance_after: formatCentsSigned(/** @type {bigint} */ (row.balanceCents)),
      description: row.description,
      raw: {
        date: raw.date, description: raw.description, debit: raw.debit,
        credit: raw.credit, balance: raw.balance, reference: raw.reference
      }
    }
  })
  const firstLine = parsed.rows[0]
  const lastLine = parsed.rows[parsed.rows.length - 1]
  const openingCents = parsed.direction === 'ascending'
    ? /** @type {bigint} */ (firstLine.balanceCents) - /** @type {bigint} */ (firstLine.signedCents)
    : /** @type {bigint} */ (lastLine.balanceCents) - /** @type {bigint} */ (lastLine.signedCents)
  const closingCents = parsed.direction === 'ascending'
    ? /** @type {bigint} */ (lastLine.balanceCents)
    : /** @type {bigint} */ (firstLine.balanceCents)
  const debitTotal = lines.reduce((sum, line) => sum + parseBankAmountToCents(line.debit) /** @type {bigint} */, 0n)
  const creditTotal = lines.reduce((sum, line) => sum + parseBankAmountToCents(line.credit) /** @type {bigint} */, 0n)
  return {
    version: 2,
    kind: 'bank-statement-import',
    scope: { business_id: businessId.toLowerCase(), outlet_id: outletId.toLowerCase(), bank_account_id: bankAccountId.toLowerCase() },
    file_name: String(input?.fileName || ''),
    profile,
    mapping,
    headers: (Array.isArray(input?.headers) ? input.headers : []).map((header) => String(header ?? '')),
    records: records.map((row) => (Array.isArray(row) ? row : []).map((cell) => String(cell ?? ''))),
    direction: parsed.direction,
    opening_balance: formatCentsSigned(openingCents),
    closing_balance: formatCentsSigned(closingCents),
    totals: {
      count: lines.length,
      debit: formatCentsSigned(debitTotal),
      credit: formatCentsSigned(creditTotal),
      signed: formatCentsSigned(creditTotal - debitTotal)
    },
    lines
  }
}

/**
 * Canonical text for the scope identity digest: business/outlet/account plus
 * source records, effective mapping and amount format. Filename is display
 * metadata only and is excluded, as is the digest field itself.
 * @param {Record<string, any>} intent
 */
export function canonicalBankStatementIntent(intent) {
  const scope = intent?.scope || {}
  const totals = intent?.totals || {}
  return JSON.stringify({
    version: 2,
    kind: 'bank-statement-import',
    scope: {
      business_id: String(scope.business_id || '').toLowerCase(),
      outlet_id: String(scope.outlet_id || '').toLowerCase(),
      bank_account_id: String(scope.bank_account_id || '').toLowerCase()
    },
    profile: intent?.profile,
    mapping: {
      date: intent?.mapping?.date, description: intent?.mapping?.description, debit: intent?.mapping?.debit,
      credit: intent?.mapping?.credit, balance: intent?.mapping?.balance, reference: intent?.mapping?.reference
    },
    headers: intent?.headers || [],
    records: intent?.records || [],
    direction: intent?.direction,
    opening_balance: intent?.opening_balance,
    closing_balance: intent?.closing_balance,
    totals: { count: totals.count, debit: totals.debit, credit: totals.credit, signed: totals.signed },
    lines: (Array.isArray(intent?.lines) ? intent.lines : []).map((line) => ({
      row_number: line?.row_number,
      external_ref: line?.external_ref,
      statement_date: line?.statement_date,
      amount: line?.amount,
      debit: line?.debit,
      credit: line?.credit,
      balance_after: line?.balance_after,
      description: line?.description,
      raw: {
        date: line?.raw?.date, description: line?.raw?.description, debit: line?.raw?.debit,
        credit: line?.raw?.credit, balance: line?.raw?.balance, reference: line?.raw?.reference
      }
    }))
  })
}

/** @param {Record<string, any>} intent @returns {Promise<string>} lowercase SHA-256 hex */
export async function computeBankStatementDigest(intent) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle?.digest || typeof TextEncoder === 'undefined') {
    throw new Error('Secure SHA-256 is unavailable in this session; the statement review was not frozen and nothing was sent.')
  }
  const bytes = new TextEncoder().encode(canonicalBankStatementIntent(intent))
  const digest = await subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Build the reviewed intent and seal it with its canonical digest. The
 * result is deeply frozen; submission must use it verbatim, never re-parse.
 * @param {Parameters<typeof buildBankStatementIntent>[0]} input
 */
export async function freezeBankStatementIntent(input) {
  const draft = buildBankStatementIntent(input)
  const digest = await computeBankStatementDigest(draft)
  return deepFreeze({ ...draft, digest })
}

/**
 * Re-validate a frozen intent at the submission boundary without re-parsing
 * any CSV: scope, references, one-side rule, exact BigInt amounts, balance
 * chain, opening/closing derivation and reviewed totals are all checked
 * against the intent's own lines. Returns normalized submission lines.
 * @param {Record<string, any>} intent
 * @param {{businessId:string, outletId:string}} expectedScope
 */
export function validateFrozenBankStatementIntent(intent, expectedScope) {
  /** @param {string} message @returns {never} */
  const failIntent = (message) => { throw new Error(message) }
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) failIntent('The reviewed statement intent is missing. Review and freeze the statement again; nothing was sent.')
  if (intent.version !== 2 || intent.kind !== 'bank-statement-import') failIntent('The reviewed statement intent version is unsupported. Review and freeze the statement again; nothing was sent.')
  const scope = intent.scope || {}
  const businessId = String(expectedScope?.businessId || '').toLowerCase()
  const outletId = String(expectedScope?.outletId || '').toLowerCase()
  if (String(scope.business_id || '').toLowerCase() !== businessId || String(scope.outlet_id || '').toLowerCase() !== outletId) {
    failIntent('The reviewed statement belongs to another Bar session (scope mismatch). Nothing was sent.')
  }
  if (!UUID_RE.test(String(scope.bank_account_id || ''))) failIntent('The reviewed statement has no verified bank account. Review the statement again; nothing was sent.')
  if (intent.profile !== 'point' && intent.profile !== 'comma') failIntent('The reviewed statement amount format is unsupported. Review the statement again; nothing was sent.')
  const mapping = intent.mapping || {}
  const mappedColumns = INTENT_MAPPING_KEYS.map((key) => mapping[key])
  if (mappedColumns.some((value) => !Number.isInteger(value) || value < 0) || new Set(mappedColumns).size !== mappedColumns.length) {
    failIntent('The reviewed statement column mapping is invalid. Review the statement again; nothing was sent.')
  }
  if (!Array.isArray(intent.records) || intent.records.length < 1 || intent.records.length > MAX_ROWS) {
    failIntent(`The reviewed statement row count is outside the supported limit of ${MAX_ROWS}. Nothing was sent.`)
  }
  if (!Array.isArray(intent.lines) || intent.lines.length !== intent.records.length) {
    failIntent('The reviewed statement lines do not match its source rows. Review the statement again; nothing was sent.')
  }
  const lines = []
  const seen = new Set()
  let debitTotal = 0n
  let creditTotal = 0n
  intent.lines.forEach((/** @type {Record<string, any>} */ line, index) => {
    const rowNumber = index + 2
    const reference = String(line?.external_ref ?? '').trim()
    if (line?.row_number !== rowNumber) failIntent(`Reviewed statement line at row ${rowNumber} has the wrong row evidence. Nothing was sent.`)
    if (!reference || reference.length > 120) failIntent(`Reviewed statement row ${rowNumber} has no usable bank reference; reference-free imports are refused on this Bar. Nothing was sent.`)
    const key = `${line.statement_date}|${reference}`
    if (seen.has(key)) failIntent(`Duplicate date+reference inside the reviewed statement at row ${rowNumber}. Nothing was sent.`)
    seen.add(key)
    if (!isValidStatementDate(String(line?.statement_date || ''))) failIntent(`Reviewed statement row ${rowNumber} has an invalid date. Nothing was sent.`)
    const description = String(line?.description ?? '').trim()
    if (!description || description.length > 500) failIntent(`Reviewed statement row ${rowNumber} has no usable description. Nothing was sent.`)
    if (!line?.raw || typeof line.raw !== 'object' || Array.isArray(line.raw)) failIntent(`Reviewed statement row ${rowNumber} is missing its raw source evidence. Nothing was sent.`)
    /** @type {bigint} */ let debitCents
    /** @type {bigint} */ let creditCents
    /** @type {bigint|null} */ let amountCents
    /** @type {bigint|null} */ let balanceCents
    try {
      debitCents = /** @type {bigint} */ (parseBankAmountToCents(String(line.debit ?? ''), { profile: 'point' }))
      creditCents = /** @type {bigint} */ (parseBankAmountToCents(String(line.credit ?? ''), { profile: 'point' }))
      amountCents = parseBankAmountToCents(String(line.amount ?? ''), { profile: 'point', allowNegative: true })
      balanceCents = parseBankAmountToCents(String(line.balance_after ?? ''), { profile: 'point', allowNegative: true })
    } catch (e) {
      failIntent(`Reviewed statement row ${rowNumber} amount evidence is invalid: ${/** @type {Error} */ (e).message}`)
    }
    if (balanceCents === null || amountCents === null) failIntent(`Reviewed statement row ${rowNumber} is missing amount or balance evidence. Nothing was sent.`)
    if (!((debitCents > 0n && creditCents === 0n) || (creditCents > 0n && debitCents === 0n))) {
      failIntent(`Reviewed statement row ${rowNumber} must have exactly one positive side (debit or credit). Nothing was sent.`)
    }
    if (amountCents !== creditCents - debitCents) failIntent(`Reviewed statement row ${rowNumber} signed amount does not equal credit minus debit. Nothing was sent.`)
    debitTotal += debitCents
    creditTotal += creditCents
    lines.push({
      row_number: rowNumber,
      external_ref: reference,
      statement_date: String(line.statement_date),
      amount: formatCentsSigned(amountCents),
      debit: formatCentsSigned(debitCents),
      credit: formatCentsSigned(creditCents),
      balance_after: formatCentsSigned(/** @type {bigint} */ (balanceCents)),
      description,
      signedCents: amountCents,
      balanceCents
    })
  })
  const direction = statementDirection(lines.map((line) => line.statement_date))
  if (!direction) failIntent('Reviewed statement dates change direction; rows must be in one consistent order. Nothing was sent.')
  for (let i = 1; i < lines.length; i += 1) {
    const expected = direction === 'ascending'
      ? lines[i - 1].balanceCents + lines[i].signedCents
      : lines[i - 1].balanceCents - lines[i - 1].signedCents
    if (expected !== lines[i].balanceCents) {
      failIntent(`Reviewed statement running balance does not reconcile at row ${lines[i].row_number}: expected ${formatCentsSigned(expected)}, intent shows ${lines[i].balance_after}. Nothing was sent.`)
    }
  }
  const openingCents = /** @type {bigint} */ (direction === 'ascending'
    ? lines[0].balanceCents - lines[0].signedCents
    : lines[lines.length - 1].balanceCents - lines[lines.length - 1].signedCents)
  const closingCents = /** @type {bigint} */ (direction === 'ascending' ? lines[lines.length - 1].balanceCents : lines[0].balanceCents)
  const openingBalance = formatCentsSigned(openingCents)
  const closingBalance = formatCentsSigned(closingCents)
  const intentCents = (/** @type {unknown} */ value, /** @type {string} */ field) => {
    try { return parseBankAmountToCents(String(value ?? ''), { profile: 'point', allowNegative: true }) }
    catch { return failIntent(`Reviewed statement ${field} evidence is invalid. Nothing was sent.`) }
  }
  if (intentCents(intent.opening_balance, 'opening balance') !== openingCents) failIntent('Reviewed statement opening balance does not match its balance evidence. Nothing was sent.')
  if (intentCents(intent.closing_balance, 'closing balance') !== closingCents) failIntent('Reviewed statement closing balance does not match its balance evidence. Nothing was sent.')
  const totals = intent.totals || {}
  if (totals.count !== lines.length
    || intentCents(totals.debit, 'debit total') !== debitTotal
    || intentCents(totals.credit, 'credit total') !== creditTotal
    || intentCents(totals.signed, 'signed total') !== creditTotal - debitTotal) {
    failIntent('Reviewed statement totals do not match its lines. Review the statement again; nothing was sent.')
  }
  return {
    bankAccountId: String(scope.bank_account_id).toLowerCase(),
    direction,
    openingBalance,
    closingBalance,
    totals: { count: lines.length, debitCents: debitTotal, creditCents: creditTotal, signedCents: creditTotal - debitTotal },
    lines: lines.map(({ signedCents: _signed, balanceCents: _balance, ...line }) => line)
  }
}
