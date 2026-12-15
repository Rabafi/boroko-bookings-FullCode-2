import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRepeatPreview, modifierIdsOfSnapshot } from '../../src/renderer/src/components/hospitality-pos/bar-local/repeatRound.js'

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const OPT = '33333333-3333-4333-8333-333333333333'
const menu = [
  { id: P1, name: 'Castle Lager', price: '25.00', is_available: true, modifier_groups: [{ options: [{ option_id: OPT, name: 'Chilled', price_delta: '-1.50' }] }] },
  { id: P2, name: 'Tonic', price: 10, is_available: true, modifier_groups: [] }
]
const line = (id, productId, price, extra = {}) => ({
  tab_line_id: id, product_id: productId, quantity: 2, unit_price: price, status: 'open', notes: '', ...extra
})
const prov = (tabLineId, operationId, seq, extra = {}) => ({
  tab_line_id: tabLineId, operation_id: operationId, is_tab_add: true,
  addition_commit_sequence: seq, modifier_snapshot: [],
  operation_tab_id: 'tab-1', operation_line_count: 1, ...extra
})
const tab = (lines) => ({ tab_id: 'tab-1', version: 4, table_label: 'Table 4', lines })

test('latest complete addition is offered as the last round (W10)', () => {
  const provenance = { lines: [
    prov('l1', 'op-a', 10, { operation_line_count: 2 }), prov('l2', 'op-a', 10, { operation_line_count: 2 }),
    prov('l3', 'op-b', 20, { operation_line_count: 2 }), prov('l4', 'op-b', 20, { operation_line_count: 2 })
  ] }
  const preview = buildRepeatPreview({
    tab: tab([line('l1', P1, '25.00'), line('l2', P2, '10.00'), line('l3', P1, '25.00'), line('l4', P2, '10.00')]),
    provenance, menuItems: menu
  })
  assert.equal(preview.mode, 'last-round')
  assert.deepEqual(preview.items.map((item) => item.tabLineId), ['l3', 'l4'])
  assert.equal(preview.items[0].expectedUnitPriceCents, 2500)
  assert.equal(preview.items[0].selectable, true)
})

test('modifier snapshot prices replicate the server formula incl. negative deltas', () => {
  const snapshot = [{ group_id: 'g', option_id: OPT, option_name: 'Chilled', price_delta: '-1.50' }]
  assert.deepEqual(modifierIdsOfSnapshot(snapshot), [OPT])
  const provenance = { lines: [prov('l1', 'op-a', 10, { modifier_snapshot: snapshot })] }
  const preview = buildRepeatPreview({ tab: tab([line('l1', P1, '23.50')]), provenance, menuItems: menu })
  assert.equal(preview.items[0].expectedUnitPriceCents, 2350)
  assert.equal(preview.items[0].priceChanged, false)
  assert.deepEqual(preview.items[0].modifiers, [OPT])
})

test('price change since the round is flagged for review', () => {
  const provenance = { lines: [prov('l1', 'op-a', 10)] }
  const preview = buildRepeatPreview({ tab: tab([line('l1', P1, '20.00')]), provenance, menuItems: menu })
  assert.equal(preview.items[0].expectedUnitPriceCents, 2500)
  assert.equal(preview.items[0].priceChanged, true)
})

test('partially cancelled latest round degrades to manual selection', () => {
  const provenance = { lines: [
    prov('l1', 'op-a', 10),
    prov('l2', 'op-b', 20, { operation_line_count: 2 }), prov('l3', 'op-b', 20, { operation_line_count: 2 })
  ] }
  const preview = buildRepeatPreview({
    tab: tab([line('l1', P1, '25.00'), line('l2', P1, '25.00'), line('l3', P2, '10.00', { status: 'void' })]),
    provenance, menuItems: menu
  })
  assert.equal(preview.mode, 'manual')
  assert.equal(preview.reason, 'partial-round')
  assert.deepEqual(preview.items.map((item) => item.tabLineId), ['l1', 'l2'])
})

test('split-created lines are not addition provenance', () => {
  const provenance = { lines: [
    prov('l1', 'op-a', 10),
    { tab_line_id: 'l2', operation_id: 'op-split', is_tab_add: false, addition_commit_sequence: null, modifier_snapshot: [] }
  ] }
  const preview = buildRepeatPreview({
    tab: tab([line('l1', P1, '25.00'), line('l2', P2, '10.00')]),
    provenance, menuItems: menu
  })
  // Latest addition (op-a) is complete on its own lines even though a
  // split line exists alongside; the split line is never guessed into it.
  assert.equal(preview.mode, 'last-round')
  assert.deepEqual(preview.items.map((item) => item.tabLineId), ['l1'])
})

test('round partly moved by split degrades to manual selection (W10)', () => {
  // op-b created 2 lines on tab-1; one now lives on another tab.
  const provenance = { lines: [
    prov('l1', 'op-a', 10),
    prov('l2', 'op-b', 20, { operation_line_count: 2 })
  ] }
  const preview = buildRepeatPreview({
    tab: tab([line('l1', P1, '25.00'), line('l2', P1, '25.00')]),
    provenance, menuItems: menu
  })
  assert.equal(preview.mode, 'manual')
  assert.equal(preview.reason, 'partial-round')
})

test('merged-in round from another tab is never auto-offered (W10)', () => {
  const provenance = { lines: [
    prov('l1', 'op-b', 20, { operation_tab_id: 'tab-other', operation_line_count: 1 })
  ] }
  const preview = buildRepeatPreview({ tab: tab([line('l1', P1, '25.00')]), provenance, menuItems: menu })
  assert.equal(preview.mode, 'manual')
  assert.equal(preview.reason, 'partial-round')
})

test('no trustworthy provenance yields manual mode with explicit reason', () => {
  const preview = buildRepeatPreview({ tab: tab([line('l1', P1, '25.00')]), provenance: null, menuItems: menu })
  assert.equal(preview.mode, 'manual')
  assert.equal(preview.reason, 'no-provenance')
})

test('removed product and missing modifier block selection but stay visible', () => {
  const snapshot = [{ option_id: 'missing-opt' }]
  const provenance = { lines: [
    prov('l1', 'op-a', 10),
    prov('l2', 'op-a', 10, { modifier_snapshot: snapshot })
  ] }
  const preview = buildRepeatPreview({
    tab: tab([line('l1', '99999999-9999-4999-8999-999999999999', '9.00'), line('l2', P1, '25.00')]),
    provenance, menuItems: menu
  })
  assert.equal(preview.items[0].selectable, false)
  assert.deepEqual(preview.items[0].issues, ['removed'])
  assert.equal(preview.items[1].selectable, false)
  assert.ok(preview.items[1].issues.includes('modifier-removed'))
})
