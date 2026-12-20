// @ts-check

export const TENDER_METHODS = Object.freeze([
  'cash',
  'card',
  'mobile_money',
  'bank_transfer',
  'customer_credit',
  'voucher',
  'room_charge',
  'external'
])

export const PROVIDER_STATUSES = Object.freeze(['not_applicable', 'locally_asserted'])

const MONEY_TWO = /^\d+(?:\.\d{1,2})?$/
const QUANTITY_SIX = /^\d+(?:\.\d{1,6})?$/

/** @param {unknown} value */
export function moneyToCents(value) {
  const text = String(value ?? '').trim()
  if (!MONEY_TWO.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const cents = Number(whole) * 100 + Number((fraction + '00').slice(0, 2))
  return Number.isSafeInteger(cents) ? cents : null
}

/**
 * Strict integer-cents parser for server *_cents fields, which are already
 * minor units (e.g. total_cents 2500 means P25.00). Applying moneyToCents
 * to them multiplies by 100 again (F03). Accepts a safe-integer number or a
 * plain integer string; anything else (decimals, negatives, unsafe) is null.
 * @param {unknown} value
 */
export function centsValue(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null
  const text = String(value ?? '').trim()
  if (!/^\d+$/.test(text)) return null
  const cents = Number(text)
  return Number.isSafeInteger(cents) ? cents : null
}

/** @param {number} cents */
export function centsToMoney(cents) {
  if (!Number.isSafeInteger(cents)) throw new Error('Amount must be whole minor units.')
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`
}

/**
 * Canonical fingerprint input for a card-terminal attempt (F07/F08).
 * Versioned JSON over exact integer cents and the full price-affecting
 * basket (modifiers included, unordered selections sorted) — never
 * delimited display strings or rounded Number totals. Returns null when
 * the amount cannot be represented exactly, so the caller refuses to
 * dispatch instead of falling back to a weaker digest.
 * @param {{currency?:unknown, businessId?:unknown, outletId?:unknown, deviceId?:unknown,
 *   authorityEpoch?:unknown, operatorId?:unknown, shiftId?:unknown, kind?:unknown,
 *   tabId?:unknown, tabVersion?:unknown, method?:unknown, paymentMethod?:unknown,
 *   due?:unknown, splitCash?:unknown, tip?:unknown, quoteHash?:unknown,
 *   lines?: Array<Record<string, unknown>>}} input
 */
export function buildTerminalFingerprintInput(input) {
  const dueCents = moneyToCents(input?.due)
  if (dueCents === null) return null
  const tipCents = moneyToCents(input?.tip ?? '0') ?? null
  const splitCashCents = moneyToCents(input?.splitCash ?? '0')
  if (tipCents === null || splitCashCents === null) return null
  const lines = (Array.isArray(input?.lines) ? input.lines : []).map((line) => ({
    id: String(line?.menu_item_id || line?.id || line?.sku || line?.name || ''),
    quantity: String(line?.quantity ?? ''),
    unit_price_cents: moneyToCents(line?.unit_price ?? line?.price),
    modifiers: (Array.isArray(line?.modifiers) ? line.modifiers : [])
      .map((modifier) => String(modifier?.option_id ?? modifier ?? '')).sort()
  }))
  if (lines.some((line) => line.unit_price_cents === null)) return null
  return {
    v: 3,
    currency: String(input?.currency || 'BWP').trim().toUpperCase(),
    business_id: String(input?.businessId || ''),
    outlet_id: String(input?.outletId || ''),
    device_id: String(input?.deviceId || ''),
    authority_epoch: String(input?.authorityEpoch ?? ''),
    operator_id: String(input?.operatorId || ''),
    shift_id: String(input?.shiftId || ''),
    kind: input?.kind === 'tab' ? 'tab' : 'sale',
    tab_id: String(input?.tabId || ''),
    tab_version: input?.tabVersion === null || input?.tabVersion === undefined ? null : Number(input.tabVersion),
    method: String(input?.method || ''),
    payment_method: String(input?.paymentMethod || ''),
    card_cents: dueCents,
    split_cash_cents: splitCashCents,
    tip_cents: tipCents,
    quote_hash: String(input?.quoteHash || ''),
    lines
  }
}

/**
 * Pure saved-tab settlement quote validator (F03, contract
 * bar-local-tab-settlement-quote-v1 / 0159). Cross-checks the server quote
 * internally before any payment: integer-cent totals, per-line tax basis
 * (inclusive gross vs exclusive subtotal), line identity set, tab/version
 * binding and zero-discount evidence. Scope/complete/watermark checks
 * stay in the calling adapter. Identical copies live in the Modern and
 * Legacy tenderMath modules and are exercised by shared fixtures.
 * @param {unknown} quote
 * @param {{tabId:string, expectedVersion:number, tipCents:number, tabLineIds:string[]}} expected
 * @returns {{ok:true, totalCents:number, quoteHash:string} | {ok:false, error:string}}
 */
export function validateTabSettlementQuote(quote, expected) {
  const fail = (error) => ({ ok: false, error })
  if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return fail('The tab settlement quote is unavailable.')
  const quoteLines = Array.isArray(quote.lines) ? quote.lines : null
  if (!quoteLines || quoteLines.length === 0) return fail('The tab settlement quote has no lines.')
  const quotedIds = quoteLines.map((line) => String(line?.tab_line_id || '')).sort()
  const expectedIds = [...(expected.tabLineIds || [])].map(String).sort()
  if (quotedIds.length !== expectedIds.length || quotedIds.some((id, index) => !id || id !== expectedIds[index])) {
    return fail('The tab settlement quote lines do not match the saved tab.')
  }
  if (!['exclusive', 'inclusive', 'mixed'].includes(quote.tax_mode)) return fail('The tab settlement quote tax mode is invalid.')
  if (String(quote.tab_id || '') !== String(expected.tabId || '')) return fail('The tab settlement quote belongs to another tab.')
  if (!Number.isSafeInteger(expected.expectedVersion) || Number(quote.tab_version) !== expected.expectedVersion) {
    return fail('The saved tab changed. Refresh Open tabs before taking payment.')
  }
  if (!/^[0-9a-f]{64}$/.test(String(quote.quote_hash || ''))) return fail('The tab settlement quote hash is invalid.')
  let lineSubtotal = 0
  let lineTax = 0
  let lineGross = 0
  for (const line of quoteLines) {
    const hasTaxFlag = line?.tax_included === true || line?.tax_included === false
    const gross = moneyToCents(line?.gross_subtotal)
    const subtotal = moneyToCents(line?.line_subtotal)
    const tax = moneyToCents(line?.line_tax)
    if (!hasTaxFlag || gross === null || subtotal === null || tax === null) {
      return fail('A quoted tab line is missing its tax evidence.')
    }
    lineSubtotal += subtotal
    lineTax += tax
    lineGross += line.tax_included === true ? gross : subtotal
    if (!Number.isSafeInteger(lineSubtotal) || !Number.isSafeInteger(lineTax) || !Number.isSafeInteger(lineGross)) {
      return fail('The tab settlement quote totals overflow.')
    }
  }
  const quoteSubtotal = centsValue(quote.subtotal_cents)
  const quoteTax = centsValue(quote.tax_cents)
  const quoteTip = centsValue(quote.tip_cents)
  const quoteDue = centsValue(quote.total_cents)
  const quoteGross = centsValue(quote.gross_subtotal_cents)
  if (quoteSubtotal === null || quoteTax === null || quoteTip === null || quoteDue === null || quoteGross === null) {
    return fail('The tab settlement quote totals are invalid.')
  }
  if (quoteTip !== expected.tipCents) return fail('The tab settlement tip does not match the quote.')
  if (centsValue(quote.gross_discount_cents) !== 0 || centsValue(quote.discount_cents) !== 0) {
    return fail('Saved-tab discounts are not available in this Till flow. Clear the discount and refresh the tab.')
  }
  if (quoteSubtotal !== lineSubtotal || quoteTax !== lineTax || quoteGross !== lineGross) {
    return fail('The tab settlement quote totals do not match its lines.')
  }
  if (quoteSubtotal + quoteTax + quoteTip !== quoteDue) return fail('The tab settlement quote total does not balance.')
  return { ok: true, totalCents: quoteDue, quoteHash: String(quote.quote_hash) }
}

/**
 * Quick-cash shortcuts for a simple positive cash bill (W02). Exact is
 * always first; presets at or below the amount due are excluded and
 * duplicates collapse. Display-only: clicking sets the received field;
 * the existing tender validator still decides what is applied.
 * @param {number} dueCents integer minor units already confirmed by a quote
 * @param {readonly number[]} presetCents integer minor units
 * @returns {{exact:boolean, received:number, change:number}[]}
 */
export function cashOptions(dueCents, presetCents) {
  if (!Number.isSafeInteger(dueCents) || dueCents <= 0) return []
  const larger = [...new Set(Array.isArray(presetCents) ? presetCents : [])]
    .filter((amount) => Number.isSafeInteger(amount) && amount > dueCents)
    .sort((a, b) => a - b)
  return [dueCents, ...larger].map((received) => ({
    exact: received === dueCents,
    received,
    change: received - dueCents
  }))
}

/** Reviewed local denomination presets in integer minor units (W08). */
export const DENOMINATION_PRESETS_CENTS = Object.freeze({
  BWP: Object.freeze([20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5]),
  ZAR: Object.freeze([20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10]),
  USD: Object.freeze([10000, 5000, 2000, 1000, 500, 100, 25, 10, 5, 1])
})

/**
 * Blank denomination rows for a currency, or [] when no reviewed preset
 * exists (manual entry remains the fallback — never fabricate a breakdown).
 * @param {unknown} currency
 * @returns {{denominationCents:number, countText:string}[]}
 */
export function denominationRows(currency) {
  const presets = DENOMINATION_PRESETS_CENTS[String(currency || '').trim().toUpperCase()]
  if (!presets) return []
  return presets.map((denominationCents) => ({ denominationCents, countText: '' }))
}

/** Largest total the server money type numeric(14,2) can hold, in cents. */
export const MAX_MONEY_CENTS = 99999999999999

/**
 * Parse denomination count rows (digit strings) into an exact total.
 * Rejects fractional, exponential, negative, unsafe and overflowing
 * quantities; empty text counts as zero untouched rows.
 * @param {Array<{denominationCents:number, countText:string}>} rows
 * @returns {{ok:true, totalCents:number, rows:{denominationCents:number,count:number,valueCents:number}[]} | {ok:false, error:string}}
 */
export function parseDenominationCounts(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: 'Enter at least one denomination count.' }
  const parsed = []
  let totalCents = 0
  for (const row of rows) {
    const denominationCents = row?.denominationCents
    if (!Number.isSafeInteger(denominationCents) || denominationCents <= 0) {
      return { ok: false, error: 'A denomination value is invalid. Refresh the count screen.' }
    }
    const text = String(row?.countText ?? '').trim()
    if (text === '') {
      parsed.push({ denominationCents, count: 0, valueCents: 0 })
      continue
    }
    if (!/^\d+$/.test(text)) {
      return { ok: false, error: 'Counts must be whole numbers — check the highlighted row.' }
    }
    const count = Number(text)
    if (!Number.isSafeInteger(count) || count < 0) {
      return { ok: false, error: 'A count is too large. Check the highlighted row.' }
    }
    const valueCents = denominationCents * count
    if (!Number.isSafeInteger(valueCents)) {
      return { ok: false, error: 'The counted total is too large. Check the highlighted row.' }
    }
    totalCents += valueCents
    if (!Number.isSafeInteger(totalCents) || totalCents > MAX_MONEY_CENTS) {
      return { ok: false, error: 'The counted total exceeds the supported money limit.' }
    }
    parsed.push({ denominationCents, count, valueCents })
  }
  return { ok: true, totalCents, rows: parsed }
}

/**
 * Exact add/subtract calculator for cash counts (NEXT-11): decimal amounts
 * with up to two places, + - and parentheses only. Returns minor units or
 * null for anything else (multiplication/division, excess precision,
 * malformed input, overflow). No expression evaluation of arbitrary code.
 * @param {unknown} value
 * @returns {number|null}
 */
export function evaluateAddSubExpression(value) {
  const text = String(value ?? '').trim()
  if (!text || text.length > 200) return null
  /** @type {Array<number|string>} */
  const tokens = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t') { i++; continue }
    if (ch === '+' || ch === '-' || ch === '(' || ch === ')') { tokens.push(ch); i++; continue }
    const match = /^\d+(?:\.\d{1,2})?/.exec(text.slice(i))
    if (!match) return null
    const cents = moneyToCents(match[0])
    if (cents === null) return null
    tokens.push(cents)
    i += match[0].length
  }
  let pos = 0
  const peek = () => tokens[pos]
  function parseTerm() {
    const tok = peek()
    if (tok === '(') {
      pos++
      const inner = parseExpr()
      if (inner === null || peek() !== ')') return null
      pos++
      return inner
    }
    if (tok === '-') { pos++; const v = parseTerm(); return v === null ? null : -v }
    if (typeof tok === 'number') { pos++; return tok }
    return null
  }
  function parseExpr() {
    let total = parseTerm()
    if (total === null) return null
    while (peek() === '+' || peek() === '-') {
      const op = tokens[pos++]
      const rhs = parseTerm()
      if (rhs === null) return null
      total = op === '+' ? total + rhs : total - rhs
      if (!Number.isSafeInteger(total)) return null
    }
    return total
  }
  const total = parseExpr()
  if (total === null || pos !== tokens.length) return null
  if (!Number.isSafeInteger(total) || Math.abs(total) > MAX_MONEY_CENTS) return null
  return total
}

/** @param {unknown} value */
export function displayMinor(value) {
  if (value === null || value === undefined || value === '') return '-'
  const number = Number(value)
  if (!Number.isFinite(number)) return String(value)
  return number.toFixed(2)
}

/** @param {unknown} value */
export function isValidQuantity(value) {
  const text = String(value ?? '').trim()
  return QUANTITY_SIX.test(text) && Number(text) > 0
}

/** @param {Record<string, unknown>} [overrides] */
export function makeTenderRow(overrides = {}) {
  return {
    id: String(overrides.id ?? globalThis.crypto?.randomUUID?.() ?? `tender-${Math.random().toString(16).slice(2)}`),
    method: 'cash',
    amount: '',
    tendered: '',
    reference: '',
    provider_status: 'not_applicable',
    customer_id: '',
    voucher_code: '',
    ...overrides
  }
}

/** @param {string} method */
export function referenceRequired(method) {
  return ['card', 'mobile_money', 'bank_transfer', 'room_charge', 'external'].includes(method)
}

/** @param {string} method */
export function providerStatusRequired(method) {
  return ['card', 'mobile_money', 'bank_transfer', 'external'].includes(method)
}

/** @param {string} method */
export function defaultProviderStatus(method) {
  return providerStatusRequired(method) ? 'locally_asserted' : 'not_applicable'
}

/**
 * Evaluates split tender rows against the exact amount due.
 * Returns a ready-to-submit tender array or an actionable error.
 * @param {{ totalCents: number, rows: Array<Record<string, unknown>>, fillSingleCash?: boolean }} input
 */
export function evaluateTenders({ totalCents, rows, fillSingleCash = true }) {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    return { error: 'The amount due is not available. Refresh the total before taking payment.', tenders: [], sumCents: 0, remainingCents: 0, changeCents: 0 }
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { error: 'Add at least one tender before taking payment.', tenders: [], sumCents: 0, remainingCents: totalCents, changeCents: 0 }
  }
  if (rows.length > 20) {
    return { error: 'A sale can carry at most 20 tenders.', tenders: [], sumCents: 0, remainingCents: totalCents, changeCents: 0 }
  }

  const tenders = []
  let sumCents = 0
  let changeCents = 0
  let singleCashBlank = fillSingleCash && rows.length === 1 && rows[0].method === 'cash' && String(rows[0].amount ?? '').trim() === ''

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const method = String(row.method ?? '')
    const label = `Tender ${index + 1}`
    if (!TENDER_METHODS.includes(method)) return { error: `${label}: choose a supported payment method.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
    if (method === 'room_charge') return { error: `${label}: room charges are unavailable in local Bar and require the hotel authority. Choose another tender.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
    const amountCents = singleCashBlank ? totalCents : moneyToCents(row.amount)
    if (amountCents === null || amountCents <= 0) return { error: `${label}: enter an amount greater than zero with up to two decimals.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
    sumCents += amountCents

    /** @type {Record<string, unknown>} */
    const tender = { method, amount: centsToMoney(amountCents) }

    if (method === 'cash') {
      const tenderedText = String(row.tendered ?? '').trim()
      if (tenderedText) {
        const tenderedCents = moneyToCents(tenderedText)
        if (tenderedCents === null || tenderedCents <= 0) return { error: `${label}: cash received must be greater than zero with up to two decimals.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
        if (tenderedCents < amountCents) return { error: `${label}: cash received cannot be less than the cash amount applied.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
        tender.tendered = centsToMoney(tenderedCents)
        changeCents += tenderedCents - amountCents
      } else {
        tender.tendered = centsToMoney(amountCents)
      }
      tender.provider_status = 'not_applicable'
    } else {
      if (providerStatusRequired(method)) {
        const status = String(row.provider_status ?? '')
        if (status !== 'locally_asserted') {
          return { error: `${label}: external provider confirmation is unavailable. Record this tender as locally asserted only.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
        }
        tender.provider_status = status
      } else {
        tender.provider_status = 'not_applicable'
      }
      if (referenceRequired(method) && !String(row.reference ?? '').trim()) {
        return { error: `${label}: enter the terminal, bank or room-charge reference.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
      }
      if (String(row.reference ?? '').trim()) tender.reference = String(row.reference).trim()
      if (method === 'customer_credit') {
        if (!String(row.customer_id ?? '').trim()) return { error: `${label}: select the customer account taking the credit.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
        tender.customer_id = String(row.customer_id).trim()
      }
      if (method === 'voucher') {
        if (!String(row.voucher_code ?? '').trim()) return { error: `${label}: enter the voucher code being redeemed.`, tenders: [], sumCents, remainingCents: totalCents - sumCents, changeCents }
        tender.voucher_code = String(row.voucher_code).trim().toUpperCase()
      }
    }
    tenders.push(tender)
  }

  const remainingCents = totalCents - sumCents
  if (remainingCents !== 0) {
    return {
      error: remainingCents > 0
        ? `Tenders are short by ${centsToMoney(remainingCents)}. Add the missing amount before taking payment.`
        : `Tenders exceed the amount due by ${centsToMoney(-remainingCents)}. Reduce a tender; only cash received above the cash applied may produce change.`,
      tenders: [],
      sumCents,
      remainingCents,
      changeCents
    }
  }
  return { error: '', tenders, sumCents, remainingCents: 0, changeCents }
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {string} id
 * @param {Record<string, unknown>} patch
 */
export function updateTenderRow(rows, id, patch) {
  return rows.map((row) => (row.id === id ? { ...row, ...patch } : row))
}

/** @param {Array<Record<string, unknown>>} rows */
export function addTenderRow(rows, overrides = {}) {
  if (rows.length >= 20) return rows
  return [...rows, makeTenderRow(overrides)]
}

/** @param {Array<Record<string, unknown>>} rows @param {string} id */
export function removeTenderRow(rows, id) {
  if (rows.length <= 1) return rows
  return rows.filter((row) => row.id !== id)
}
