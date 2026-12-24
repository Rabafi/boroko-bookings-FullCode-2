import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

// Compile only this self-contained source in memory. The normal service build
// separately type-checks it, and this test never writes the shared build tree.
const source = await readFile(new URL('../src/operations/stockObservationProjection.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext
} }).outputText
const { projectStockObservationDay: project } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

const scope = { authorityId: 'authority', authorityEpoch: 2, businessId: 'business', outletId: 'outlet',
  productId: 'product', businessDate: '2026-12-18', calendarRevision: 3, unitId: 'bottle', unitRevision: 1 }
const lot = (quantityMicros, extra = {}) => ({ id: 'lot', quantityMicros, saleEligible: true,
  held: false, quarantined: false, expiresAt: null, ...extra })
const checkpoint = (sourceId, at, sequence, lots) => ({ scope: { ...scope }, watermark: 100, sourceId,
  verified: true, at, sequence, onHandMicros: lots.reduce((n, l) => n + l.quantityMicros, 0n), lots })
const day = (openingLots = [lot(6n)], closingLots = openingLots, events = [], openIntervals = [{ start: 1100, end: 1900 }]) => ({
  scope: { ...scope }, watermark: 100, start: 1000, end: 2000,
  coverage: { scope: { ...scope }, watermark: 100, sourceId: 'coverage', actualIntervalsVerified: true,
    allTransitionsRecorded: true, tillsCaughtUp: true, openIntervals },
  opening: checkpoint('opening', 1000, 20, openingLots), events,
  closing: checkpoint('closing', 2000, 20 + events.length, closingLots)
})
const event = (sourceId, sequence, at, kind, depletionMicros, before, after) => ({
  scope: { ...scope }, sourceId, sequence, commitSequence: sequence, at, kind, depletionMicros,
  changes: [{ before, after }]
})

test('distinguishes verified closed, stocked zero and fully stocked demand', () => {
  assert.equal(project(day([], [], [], [])).status, 'closed')
  assert.equal(project(day()).status, 'stocked-zero')
  const sale = event('sale', 21, 1200, 'sale', 2n, lot(6n), lot(4n))
  const result = project(day([lot(6n)], [lot(4n)], [sale]))
  assert.equal(result.status, 'stocked')
  assert.equal(result.depletionMicros, 2n)
  assert.equal(result.openMilliseconds, 800)
  assert.deepEqual(result.stockoutIntervals, [])
})

test('stockout intervals include expiry and hold without double subtracting overlapping exclusions', () => {
  const before = lot(6n, { expiresAt: 1500 })
  const held = lot(6n, { held: true, quarantined: true, expiresAt: 1500 })
  const release = lot(6n, { expiresAt: 1800 })
  const events = [event('hold', 21, 1300, 'hold', 0n, before, held),
    event('release', 22, 1600, 'quarantine', 0n, held, release)]
  const result = project(day([before], [release], events))
  assert.equal(result.status, 'stockout')
  assert.deepEqual(result.stockoutIntervals, [{ start: 1300, end: 1600 }, { start: 1800, end: 1900 }])
})

test('replays receipts and sales, keeps quarantined returns unusable and preserves signed depletion', () => {
  const received = lot(3n), sold = lot(1n), quarantined = lot(2n, { id: 'return-lot', quarantined: true })
  const events = [event('receipt', 21, 1100, 'receipt', 0n, null, received),
    event('sale', 22, 1200, 'sale', 2n, received, sold),
    event('return', 23, 1400, 'return', -2n, null, quarantined)]
  const result = project(day([], [sold, quarantined], events))
  assert.equal(result.status, 'stocked-zero')
  assert.equal(result.depletionMicros, 0n)
})

test('unknown when acknowledgements, actual opening, unit, authority, scope or revisions are missing or mixed', () => {
  for (const mutate of [
    d => { d.coverage.tillsCaughtUp = false }, d => { d.coverage.actualIntervalsVerified = false },
    d => { d.coverage.allTransitionsRecorded = false }, d => { d.opening.verified = false },
    d => { d.closing.scope.unitRevision++ }, d => { d.closing.scope.authorityEpoch++ },
    d => { d.coverage.scope.outletId = 'other' }, d => { d.closing.watermark++ },
    d => { d.coverage.sourceId = 'opening' }, d => { d.opening.onHandMicros = 0n }
  ]) {
    const d = day(); mutate(d)
    assert.equal(project(d).status, 'unknown')
  }
})

test('gaps, duplicates, stale before images, mismatched closing and unauthorized sale lots fail closed', () => {
  const sale = event('sale', 21, 1200, 'sale', 2n, lot(6n), lot(4n))
  const make = () => day([lot(6n)], [lot(4n)], [structuredClone(sale)])
  for (const mutate of [
    d => { d.events[0].sequence++ }, d => { d.events[0].commitSequence = 101 },
    d => { d.events[0].sourceId = 'opening' }, d => { d.events[0].changes[0].before.quantityMicros = 5n },
    d => { d.closing.lots[0].quantityMicros = 3n; d.closing.onHandMicros = 3n },
    d => { d.events[0].depletionMicros = 3n }, d => { d.events[0].at = 1001 },
    d => { d.opening.lots[0].held = true; d.events[0].changes[0].before.held = true },
    d => { d.opening.lots[0].expiresAt = 1200; d.events[0].changes[0].before.expiresAt = 1200 }
  ]) {
    const d = make(); mutate(d)
    assert.equal(project(d).status, 'unknown')
  }
})

test('uses authority-resolved intervals across midnight or DST without assuming 24 hours', () => {
  for (const hours of [23, 25]) {
    const d = day([], [], [], [{ start: 1000, end: 1000 + hours * 3600000 }])
    d.end = d.closing.at = 1000 + hours * 3600000
    const result = project(d)
    assert.equal(result.status, 'stockout')
    assert.equal(result.openMilliseconds, hours * 3600000)
    assert.deepEqual(result.stockoutIntervals, [{ start: 1000, end: d.end }])
  }
  const d = day(); d.coverage.openIntervals.push({ start: 1800, end: 1950 })
  assert.equal(project(d).status, 'unknown')
})
