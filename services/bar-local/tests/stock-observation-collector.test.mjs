import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/operations/stockObservationCollector.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const { prepareStockObservationCollection: prepare } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))
const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const scope = { authority_id: id(1), authority_epoch: 1, business_id: id(2), outlet_id: id(3), product_id: id(4),
  business_date: '2026-12-21', calendar_revision: 1, unit_revision: 1, unit_id: id(5) }
const lot = quantity => ({ id: id(6), quantity, sale_eligible: true, source_kind: 'stock.receive', expires_on: null, conversion_version: null })
const boundary = (kind, balance, cursor, at) => ({ ...scope, id: id(kind === 'open' ? 7 : 8), kind, interval_number: 1,
  recorded_at: `2026-12-21T${at}Z`, event_cursor: String(cursor), balance, lots: { [id(6)]: lot(balance) } })
const event = (kind, sequence, extra) => ({ ...scope, source_id: id(20 + sequence), kind, sequence: String(sequence),
  transaction_id: '100', recorded_at: '2026-12-21T12:00:00.123456Z', unit_revision: 1,
  source_row_id: null, before_state: null, after_state: null, movement_reason: null, movement_delta: null,
  business_date: null, ...extra })
const fixture = () => ({ boundaries: [boundary('open', '8.000000', 10, '08:00:00'), boundary('close', '6.000000', 13, '18:00:00')],
  events: [event('balance', 11, { before_state: '8.000000', after_state: '6.000000' }),
    event('lot', 12, { source_row_id: id(6), before_state: lot('8.000000'), after_state: lot('6.000000') }),
    event('movement', 13, { source_row_id: id(9), movement_reason: 'sale.depletion', movement_delta: '-2.000000', business_date: scope.business_date })] })

test('reconciled captured rows yield a bound candidate and never certify a day', () => {
  const { boundaries, events } = fixture()
  const result = prepare(scope, boundaries, events)
  assert.equal(result.status, 'requires-authority-evidence')
  assert.deepEqual(result.boundaryIds, [id(7), id(8)])
  assert.equal(result.transactionCount, 1)
  assert.match(result.evidenceSha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(prepare(scope, boundaries, events), result)
  const reverseKeys = object => Object.fromEntries(Object.entries(object).reverse())
  assert.equal(prepare(reverseKeys(scope), boundaries.map(reverseKeys), events.map(reverseKeys)).evidenceSha256, result.evidenceSha256)
  assert.equal(prepare({ ...scope, verified: true, tillsCaughtUp: true }, boundaries, events).status, 'requires-authority-evidence')
  const changed = structuredClone(events); changed[0].recorded_at = '2026-12-21T12:00:00.123455Z'
  assert.notEqual(prepare(scope, boundaries, changed).evidenceSha256, result.evidenceSha256)
})

test('missing, conflicting, cross-scope and unsupported evidence stays unknown', () => {
  for (const mutate of [
    f => f.boundaries.pop(),
    f => { f.boundaries[1].authority_epoch = 2 },
    f => { f.events[1].outlet_id = id(99) },
    f => { f.events[1].unit_revision = 2 },
    f => { f.events[1].before_state.quantity = '7.000000' },
    f => { f.events[2].movement_delta = '-1.000000' },
    f => { f.events[2].movement_reason = 'unreviewed.reason' },
    f => { f.events[2].source_id = f.events[1].source_id },
    f => { f.events[2].recorded_at = '2026-12-21T19:00:00Z' },
    f => { f.events[1].transaction_id = '101' },
    f => { f.events[1].before_state.sale_eligible = false },
    f => { f.boundaries[1].lots[id(6)].quantity = '7.000000' }
  ]) {
    const f = fixture(); mutate(f)
    assert.equal(prepare(scope, f.boundaries, f.events).status, 'unknown')
  }
  assert.equal(prepare({ ...scope, unit_id: '' }, ...Object.values(fixture())).status, 'unknown')
  assert.equal(prepare(scope, [], []).status, 'unknown', 'no observed boundaries cannot mean a closed day')
})

test('empty stock can reconcile without inventing sales or actual opening proof', () => {
  const { boundaries } = fixture()
  for (const b of boundaries) { b.balance = '0.000000'; b.lots = {}; b.event_cursor = '10' }
  const result = prepare(scope, boundaries, [])
  assert.equal(result.status, 'requires-authority-evidence')
  assert.equal(result.transactionCount, 0)
})
