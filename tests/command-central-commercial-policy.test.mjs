import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { commercialInvoiceExecutionPolicy } from '../src/shared/commercialInvoicePolicy.js'

test('commissioned and unverified Bar cannot post commercial invoices; cloud remains unchanged', () => {
  assert.equal(commercialInvoiceExecutionPolicy({ productId: 'hospitality-pos', localBarActive: true }).allowed, false)
  assert.equal(commercialInvoiceExecutionPolicy({ productId: 'hospitality-pos', localBarActive: null }).allowed, false)
  assert.equal(commercialInvoiceExecutionPolicy({ productId: 'hospitality-pos', localBarActive: false }).allowed, true)
  assert.equal(commercialInvoiceExecutionPolicy({ productId: 'hotel', localBarActive: null }).allowed, true)
  assert.equal(commercialInvoiceExecutionPolicy({ productId: 'lodge-camp', localBarActive: false }).allowed, true)
})

test('main checks invoice policy before any online check or RPC', () => {
  const source = readFileSync(new URL('../src/main/domains/commercialBilling.js', import.meta.url), 'utf8')
  const fn = source.slice(source.indexOf('export async function generateCommercialInvoice'), source.indexOf('export async function recordCommercialPayment'))
  assert.ok(fn.indexOf('commercialInvoiceExecutionPolicy(') < fn.indexOf('requireOnline()'))
  assert.ok(fn.indexOf('if (!policy.allowed)') < fn.indexOf("callBillingRpc('admin_generate_commercial_invoice'"))
})

test('main boundary refuses local Bar without touching the hosted RPC and preserves cloud dispatch', async () => {
  const source = readFileSync(new URL('../src/main/domains/commercialBilling.js', import.meta.url), 'utf8')
  const fn = source.slice(source.indexOf('export async function generateCommercialInvoice'), source.indexOf('/** Records one allocation'))
    .replace('export async function', 'async function')
  for (const local of [true, null, false]) {
    const calls = []
    const generate = new Function('commercialInvoiceExecutionPolicy', 'getRuntimeProductId', 'localBarModeActive', 'requireOnline', 'assertBillingPayload', 'callBillingRpc', `${fn}; return generateCommercialInvoice`)(
      commercialInvoiceExecutionPolicy, () => 'hospitality-pos', () => local,
      () => calls.push('online'), () => calls.push('validate'), async name => { calls.push(name); return { success: true } })
    if (local === false) {
      assert.deepEqual(await generate({ operation_id: 'test' }), { success: true })
      assert.deepEqual(calls, ['online', 'validate', 'admin_generate_commercial_invoice'])
    } else {
      await assert.rejects(generate({ operation_id: 'test' }))
      assert.deepEqual(calls, [])
    }
  }
})
