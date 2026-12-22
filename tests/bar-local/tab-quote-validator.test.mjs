import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildTerminalFingerprintInput, cashOptions as cashOptionsModern, denominationRows as denominationRowsModern, parseDenominationCounts as parseCountsModern, validateTabSettlementQuote as validateModern } from '../../src/renderer/src/components/hospitality-pos/bar-local/tenderMath.js'
import { cashOptions as cashOptionsLegacy, denominationRows as denominationRowsLegacy, parseDenominationCounts as parseCountsLegacy, validateTabSettlementQuote as validateLegacy } from '../../legacy-pos/src/renderer/src/components/bar-local/tenderMath.js'

const HASH = 'a'.repeat(64)
const TAB = '11111111-1111-4111-8111-111111111111'
const LINE_A = '22222222-2222-4222-8222-222222222222'
const LINE_B = '33333333-3333-4333-8333-333333333333'

function quote(overrides = {}) {
  return {
    quote_hash: HASH,
    tax_mode: 'inclusive',
    tab_id: TAB,
    tab_version: 3,
    subtotal_cents: 2500,
    gross_subtotal_cents: 2500,
    gross_discount_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    tip_cents: 0,
    total_cents: 2500,
    lines: [{
      tab_line_id: LINE_A, tax_included: true, gross_subtotal: '25.00',
      line_subtotal: '25.00', line_tax: '0.00'
    }],
    ...overrides
  }
}

const expected = { tabId: TAB, expectedVersion: 3, tipCents: 0, tabLineIds: [LINE_A] }

test('terminal fingerprint input is canonical, exact-cents and modifier-order independent (F08)', () => {
  const base = {
    currency: 'bwp', businessId: 'biz', outletId: 'out', deviceId: 'dev', authorityEpoch: 1,
    operatorId: 'op-1', shiftId: 'shift-1', kind: 'sale', method: 'card', paymentMethod: 'card',
    due: '25.00', splitCash: '0', tip: '1.50', quoteHash: HASH,
    lines: [{ id: 'p1', quantity: '2', unit_price: '10.00', modifiers: ['m2', 'm1'] }]
  }
  const a = buildTerminalFingerprintInput(base)
  const b = buildTerminalFingerprintInput({ ...base, lines: [{ id: 'p1', quantity: '2', unit_price: '10.00', modifiers: ['m1', 'm2'] }] })
  assert.equal(JSON.stringify(a), JSON.stringify(b))
  assert.equal(a.v, 3)
  assert.equal(a.currency, 'BWP')
  assert.equal(a.card_cents, 2500)
  assert.equal(a.tip_cents, 150)
  assert.notEqual(JSON.stringify(a), JSON.stringify(buildTerminalFingerprintInput({ ...base, due: '25.01' })))
  assert.equal(buildTerminalFingerprintInput({ ...base, due: '25.005' }), null)
  assert.equal(buildTerminalFingerprintInput({ ...base, due: 'abc' }), null)
  assert.equal(buildTerminalFingerprintInput({ ...base, lines: [{ id: 'p1', quantity: '1', unit_price: '1.005' }] }), null)
})

test('terminal fingerprint digest is a fixed 67 chars (v3:+SHA-256) at 1/14/200-line boundaries (F08)', () => {
  // Mirrors HposTerminal.currentTerminalFingerprint: SHA-256 over
  // `v3:${JSON.stringify(canonicalInput)}`, returned as `v3:<hex>`.
  const digestOf = (input) => `v3:${createHash('sha256').update(`v3:${JSON.stringify(input)}`).digest('hex')}`
  const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const makeLines = (count, overrides = {}) => Array.from({ length: count }, (_, i) => ({
    id: uuid(i + 1), quantity: String((i % 3) + 1), unit_price: '10.00',
    modifiers: i % 2 ? ['m1', 'm2'] : [], ...overrides
  }))
  const base = {
    currency: 'BWP', businessId: 'biz', outletId: 'out', deviceId: 'dev', authorityEpoch: 1,
    operatorId: 'op-1', shiftId: 'shift-1', kind: 'sale', method: 'card', paymentMethod: 'card',
    due: '25.00', splitCash: '0', tip: '0', quoteHash: HASH
  }
  for (const count of [1, 14, 200]) {
    const input = buildTerminalFingerprintInput({ ...base, lines: makeLines(count) })
    assert.ok(input, `${count} lines must build a canonical input`)
    assert.equal(input.v, 3)
    assert.equal(input.lines.length, count)
    const digest = digestOf(input)
    assert.equal(digest.length, 67, `${count}-line digest must fit the 512-char approval contract`)
    assert.match(digest, /^v3:[0-9a-f]{64}$/)
    // Deterministic: identical basket rebuilds the identical digest.
    assert.equal(digestOf(buildTerminalFingerprintInput({ ...base, lines: makeLines(count) })), digest)
  }
  // The 14-line boundary is the historical breaking case: UUID ids plus
  // separators alone push any raw delimited fingerprint past 512 chars.
  const fourteen = buildTerminalFingerprintInput({ ...base, lines: makeLines(14) })
  assert.ok(JSON.stringify(fourteen).length > 512, '14-line canonical input must exceed the old raw-fingerprint contract')
  assert.equal(digestOf(fourteen).length, 67)
  // Exact cents survive at scale (no rounded Number display totals).
  const big = buildTerminalFingerprintInput({ ...base, due: '2500.00', lines: makeLines(200) })
  assert.equal(big.card_cents, 250000)
  // A single malformed line refuses the whole fingerprint (null = caller
  // refuses BEFORE dispatch) instead of truncating or falling back.
  const malformed = makeLines(200)
  malformed[199] = { ...malformed[199], unit_price: '1.005' }
  assert.equal(buildTerminalFingerprintInput({ ...base, lines: malformed }), null)
  const missingPrice = makeLines(14)
  delete missingPrice[13].unit_price
  assert.equal(buildTerminalFingerprintInput({ ...base, lines: missingPrice }), null)
  // Unsafe magnitudes refuse rather than rounding.
  assert.equal(buildTerminalFingerprintInput({ ...base, due: '99999999999999999999' }), null)
  assert.ok(buildTerminalFingerprintInput({ ...base, due: '0.01', lines: makeLines(1) }))
  // The builder alone does not require lines; the caller gates on amount due.
  assert.equal(digestOf(buildTerminalFingerprintInput({ ...base, lines: [] })).length, 67)
})

test('terminal fingerprint binds modifier splits and tip variations exactly (F08)', () => {
  const digestOf = (input) => `v3:${createHash('sha256').update(`v3:${JSON.stringify(input)}`).digest('hex')}`
  const base = {
    currency: 'BWP', businessId: 'biz', outletId: 'out', deviceId: 'dev', authorityEpoch: 1,
    operatorId: 'op-1', shiftId: 'shift-1', kind: 'sale', method: 'card', paymentMethod: 'card',
    due: '25.00', splitCash: '0', quoteHash: HASH,
    lines: [{ id: 'p1', quantity: '2', unit_price: '10.00', modifiers: ['m2', 'm1'] }]
  }
  const withLines = (lines, extra = {}) => digestOf(buildTerminalFingerprintInput({ ...base, ...extra, lines }))
  const plain = withLines(base.lines, { tip: '1.50' })
  // Modifier order is canonicalized; object and string spellings converge.
  assert.equal(withLines([{ ...base.lines[0], modifiers: ['m1', 'm2'] }], { tip: '1.50' }), plain)
  assert.equal(withLines([{ ...base.lines[0], modifiers: [{ option_id: 'm2' }, { option_id: 'm1' }] }], { tip: '1.50' }), plain)
  // Adding, removing or duplicating a modifier changes the binding.
  assert.notEqual(withLines([{ ...base.lines[0], modifiers: ['m1'] }], { tip: '1.50' }), plain)
  assert.notEqual(withLines([{ ...base.lines[0], modifiers: ['m1', 'm2', 'm3'] }], { tip: '1.50' }), plain)
  assert.notEqual(withLines([{ ...base.lines[0], modifiers: ['m1', 'm1', 'm2'] }], { tip: '1.50' }), plain)
  // Tip spellings that mean the same cents converge; a different tip binds.
  assert.equal(withLines(base.lines, { tip: '1.5' }), plain)
  assert.notEqual(withLines(base.lines, { tip: '1.51' }), plain)
  assert.notEqual(withLines(base.lines, {}), plain)
  assert.equal(withLines(base.lines, {}), withLines(base.lines, { tip: '0' }))
  assert.equal(withLines(base.lines, {}), withLines(base.lines, { tip: '0.00' }))
  // Split-cash tender split is bound as well.
  assert.notEqual(withLines(base.lines, { tip: '1.50', splitCash: '5.00' }), plain)
  // Line sequence is preserved (only modifiers are sorted): swapping two
  // distinct lines is a different basket for recovery purposes.
  const twoLines = [
    { id: 'p1', quantity: '1', unit_price: '10.00', modifiers: [] },
    { id: 'p2', quantity: '1', unit_price: '20.00', modifiers: [] }
  ]
  assert.notEqual(withLines(twoLines, { tip: '0' }), withLines([...twoLines].reverse(), { tip: '0' }))
  // Quantity number/string spellings converge to the same canonical text.
  assert.equal(
    withLines([{ ...base.lines[0], quantity: 2 }], { tip: '1.50' }),
    plain
  )
})

for (const [name, cashOptions, parseCounts, denominationRows] of [
  ['Modern', cashOptionsModern, parseCountsModern, denominationRowsModern],
  ['Legacy', cashOptionsLegacy, parseCountsLegacy, denominationRowsLegacy]
]) {
  test(`${name}: cash shortcuts offer Exact plus larger presets only (W02)`, () => {
    assert.deepEqual(cashOptions(7350, [2000, 5000, 10000, 20000]), [
      { exact: true, received: 7350, change: 0 },
      { exact: false, received: 10000, change: 2650 },
      { exact: false, received: 20000, change: 12650 }
    ])
    assert.deepEqual(cashOptions(2000, [2000, 5000]), [
      { exact: true, received: 2000, change: 0 },
      { exact: false, received: 5000, change: 3000 }
    ])
    assert.deepEqual(cashOptions(26000, [2000, 5000, 10000, 20000]), [
      { exact: true, received: 26000, change: 0 }
    ])
    assert.deepEqual(cashOptions(0, [2000]), [])
    assert.deepEqual(cashOptions(-5, [2000]), [])
    assert.deepEqual(cashOptions(1.5, [2000]), [])
  })

  test(`${name}: denomination counts total exactly and reject malformed input (W08)`, () => {
    const rows = denominationRows('BWP')
    assert.ok(rows.length > 0)
    assert.deepEqual(denominationRows('XXX'), [])
    const withCounts = rows.map((row) => ({
      denominationCents: row.denominationCents,
      countText: row.denominationCents === 10000 ? '3' : row.denominationCents === 2000 ? '2' : row.denominationCents === 500 ? '1' : ''
    }))
    const parsed = parseCounts(withCounts)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.totalCents, 34500)
    assert.equal(parseCounts([{ denominationCents: 10000, countText: '1.5' }]).ok, false)
    assert.equal(parseCounts([{ denominationCents: 10000, countText: '-1' }]).ok, false)
    assert.equal(parseCounts([{ denominationCents: 10000, countText: '1e3' }]).ok, false)
    assert.equal(parseCounts([{ denominationCents: 10000, countText: '99999999999999999' }]).ok, false)
    assert.equal(parseCounts([{ denominationCents: 20000, countText: '9999999999999' }]).ok, false)
    assert.equal(parseCounts([]).ok, false)
  })
}

for (const [name, validate] of [['Modern', validateModern], ['Legacy', validateLegacy]]) {
  test(`${name}: inclusive P25 quote validates to 2500 cents`, () => {
    assert.deepEqual(validate(quote(), expected), { ok: true, totalCents: 2500, quoteHash: HASH })
  })

  test(`${name}: exclusive quote uses subtotal as gross basis (F03 included-flag regression)`, () => {
    const exclusive = quote({
      tax_mode: 'exclusive',
      lines: [{ tab_line_id: LINE_A, tax_included: false, gross_subtotal: '25.00', line_subtotal: '25.00', line_tax: '0.00' }]
    })
    assert.equal(validate(exclusive, expected).ok, true)
  })

  test(`${name}: exclusive line with differing gross fails closed`, () => {
    const exclusive = quote({
      tax_mode: 'exclusive',
      gross_subtotal_cents: 3000,
      lines: [{ tab_line_id: LINE_A, tax_included: false, gross_subtotal: '30.00', line_subtotal: '25.00', line_tax: '0.00' }]
    })
    assert.equal(validate(exclusive, expected).ok, false)
  })

  test(`${name}: mixed inclusive+exclusive lines sum per-line bases`, () => {
    const mixed = quote({
      tax_mode: 'mixed',
      subtotal_cents: 4000,
      gross_subtotal_cents: 4500,
      tax_cents: 500,
      total_cents: 4500,
      lines: [
        { tab_line_id: LINE_A, tax_included: true, gross_subtotal: '25.00', line_subtotal: '20.00', line_tax: '5.00' },
        { tab_line_id: LINE_B, tax_included: false, gross_subtotal: '20.00', line_subtotal: '20.00', line_tax: '0.00' }
      ]
    })
    assert.deepEqual(validate(mixed, { ...expected, tabLineIds: [LINE_A, LINE_B] }), { ok: true, totalCents: 4500, quoteHash: HASH })
  })

  test(`${name}: missing tax flag, stale version, discount and line mismatch all refuse`, () => {
    assert.equal(validate(quote({ lines: [{ tab_line_id: LINE_A, gross_subtotal: '25.00', line_subtotal: '25.00', line_tax: '0.00' }] }), expected).ok, false)
    assert.equal(validate(quote({ tab_version: 2 }), expected).ok, false)
    assert.equal(validate(quote({ discount_cents: 100 }), expected).ok, false)
    assert.equal(validate(quote({ lines: [{ tab_line_id: LINE_B, tax_included: true, gross_subtotal: '25.00', line_subtotal: '25.00', line_tax: '0.00' }] }), expected).ok, false)
    assert.equal(validate(quote({ tip_cents: 50 }), expected).ok, false)
    assert.equal(validate(quote({ total_cents: 2600 }), expected).ok, false)
    assert.equal(validate(quote({ total_cents: '2500.5' }), expected).ok, false)
    assert.equal(validate(null, expected).ok, false)
  })
}

test('W08 denomination draft is preserved across count-mode switches (controlled counts)', () => {
  const input = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/DenominationCountInput.jsx', import.meta.url), 'utf8')
  assert.match(input, /counts: controlledCounts = null, onCountsChange = null/, 'counts can be lifted to the parent')
  assert.match(input, /onCountsChange\(nextCounts\)/, 'every edit reports the preserved draft upward')
  const cashup = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/HposMyCashup.jsx', import.meta.url), 'utf8')
  assert.match(cashup, /const \[denomCounts, setDenomCounts\] = useState\(null\)/)
  assert.match(cashup, /counts=\{denomCounts\} onCountsChange=\{setDenomCounts\}/)
  assert.match(cashup, /countMode === 'manual'\) manualDraftRef\.current = cashCount; setCashCount\(''\); setCountMode\('denominations'\)/, 'returning restores the denomination total through the mounted controlled input')
  assert.match(input, /onTotalCents\(parsed\.totalCents\)/, 'the preserved controlled counts re-emit their exact total')
  // Manual totals are still never fabricated into counts.
  assert.match(cashup, /manualDraftRef\.current = cashCount/)
  assert.doesNotMatch(cashup, /setDenomCounts\(.*cashCount/)
})
