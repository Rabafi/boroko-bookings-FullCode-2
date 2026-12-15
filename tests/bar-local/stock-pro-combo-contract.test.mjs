import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { validateEnvelope } from '@tsa-bonno/bar-contracts'
import { estimateNativeHposTill } from '../../src/renderer/src/components/hospitality-pos/bar-local/nativeTillApi.js'

function saleEnvelope(items) {
  return {
    contract_version: 1,
    authority_id: randomUUID(),
    authority_epoch: 1,
    business_id: randomUUID(),
    outlet_id: randomUUID(),
    device_id: randomUUID(),
    operation_id: randomUUID(),
    command: 'sale.commit',
    payload_version: 1,
    payload: {
      shift_id: randomUUID(),
      quote_hash: 'a'.repeat(64),
      items,
      tenders: [{ method: 'cash', amount: '1.00', tendered: '1.00' }]
    }
  }
}

const validCombo = () => ({
  combo_id: randomUUID(),
  combo_version: 2,
  quantity: '2',
  selections: [{ slot_id: randomUUID(), menu_item_id: randomUUID(), modifiers: [] }]
})

test('sale contract accepts Stock Pro combos beside regular menu items', () => {
  const combo = validCombo()
  const productId = randomUUID()
  const parsed = validateEnvelope(saleEnvelope([
    combo,
    { product_id: productId, quantity: '1', modifiers: [] }
  ]))

  assert.deepEqual(parsed.payload.items[0], combo)
  assert.equal(parsed.payload.items[1].product_id, productId)
  assert.equal(parsed.payload.items[1].quantity, '1')
})

test('sale contract refuses client prices and extra combo fields', () => {
  const combo = validCombo()
  assert.throws(
    () => validateEnvelope(saleEnvelope([{ ...combo, unit_price: '0.01' }])),
    /unit_price is not an allowed field/i
  )
})

test('sale contract refuses fractional or over-limit combo quantities', () => {
  assert.throws(
    () => validateEnvelope(saleEnvelope([{ ...validCombo(), quantity: '1.5' }])),
    /whole number/i
  )
  assert.throws(
    () => validateEnvelope(saleEnvelope([{ ...validCombo(), quantity: '1001' }])),
    /whole number/i
  )
})

test('sale contract refuses duplicate choices in a combo slot', () => {
  const selection = { slot_id: randomUUID(), menu_item_id: randomUUID(), modifiers: [] }
  assert.throws(
    () => validateEnvelope(saleEnvelope([{ ...validCombo(), selections: [selection, selection] }])),
    /must not repeat/i
  )
})

test('original Till combo estimate matches server bundle price and receipt-line tax rounding', () => {
  const comboId = randomUUID()
  const firstSlot = randomUUID()
  const secondSlot = randomUUID()
  const firstProduct = randomUUID()
  const secondProduct = randomUUID()
  const combos = [{
    id: comboId, version: 1, active: true, base_price: '12.00',
    slots: [
      { id: firstSlot, slot_name: 'Main', min_selections: 1, max_selections: 1, required: true,
        items: [{ menu_item_id: firstProduct, price_delta: '0.00' }] },
      { id: secondSlot, slot_name: 'Side', min_selections: 1, max_selections: 1, required: true,
        items: [{ menu_item_id: secondProduct, price_delta: '1.00' }] }
    ]
  }]
  const menu = [
    { id: firstProduct, price: '10.00', tax_rate: '0.10', active: true, is_available: true },
    { id: secondProduct, price: '5.00', tax_rate: '0.10', active: true, is_available: true }
  ]
  const estimate = estimateNativeHposTill([{
    combo_id: comboId, combo_version: 1, quantity: 1, modifiers: [],
    combo_selections: [
      { slot_id: firstSlot, menu_item_id: firstProduct, modifiers: [] },
      { slot_id: secondSlot, menu_item_id: secondProduct, modifiers: [] }
    ]
  }], menu, null, true, combos)

  assert.equal(estimate.subtotalCents, 1300n)
  assert.equal(estimate.taxCents, 130n)
  assert.equal(estimate.totalCents, 1430n)
  assert.throws(() => estimateNativeHposTill([{
    combo_id: comboId, combo_version: 1, quantity: 1,
    combo_selections: [
      { slot_id: firstSlot, menu_item_id: firstProduct, modifiers: [] },
      { slot_id: secondSlot, menu_item_id: secondProduct, modifiers: [] }
    ]
  }], [menu[0], { ...menu[1], tax_rate: '0.05' }], null, true, combos), /mixed tax rates/i)
})
