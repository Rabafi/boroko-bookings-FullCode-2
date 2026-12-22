import test from 'node:test'
import assert from 'node:assert/strict'
import { compareLocalApInvoice, hasPendingLocalInvoiceRetry, invoiceComparisonKey } from '../../src/renderer/src/components/restaurant-accounting/apInvoiceComparison.js'

const lines = [{ quantity: '2', unit_cost: '5.00', tax_amount: '0' }]
const bill = (id, extra = {}) => ({ id, supplier_id: 'supplier-a', bill_number: 'INV-001',
  bill_date: '2026-12-22', total: 10, currency: 'BWP', ...extra })

test('invoice comparison preserves leading zeroes and distinguishes exact from similar bills', () => {
  assert.equal(invoiceComparisonKey('  INV-001  '), 'inv-001')
  const bills = [bill('exact'), bill('similar', { bill_number: 'INV-002' }),
    bill('different-supplier', { supplier_id: 'supplier-b' }),
    bill('different-currency', { bill_number: 'INV-003', currency: 'USD' }),
    bill('different-date', { bill_number: 'INV-004', bill_date: '2026-12-21' })]
  const result = compareLocalApInvoice({ supplierId: 'supplier-a', invoiceNumber: ' inv-001 ',
    invoiceDate: '2026-12-22', lines, bills })
  assert.deepEqual(result.exact.map(b => b.id), ['exact'])
  assert.deepEqual(result.similar.map(b => b.id), ['similar'])
  assert.equal(bills[0].bill_number, 'INV-001')
  assert.equal(compareLocalApInvoice({ supplierId: 'supplier-a', invoiceNumber: 'INV-1', lines: [], bills }).exact.length, 0)
})

test('incomplete amounts never imply a similar invoice', () => {
  const result = compareLocalApInvoice({ supplierId: 'supplier-a', invoiceNumber: 'NEW',
    invoiceDate: '2026-12-22', lines: [{ quantity: '1', unit_cost: '' }], bills: [bill('a')] })
  assert.deepEqual(result, { exact: [], similar: [] })
})

test('an existing retry identity remains available for the exact original input', () => {
  const storage = { getItem: key => key === 'restaurant-accounting:pending:bill:supplier-a: INV-001 ' ? 'operation-id' : null }
  const empty = { getItem: () => null }
  assert.equal(hasPendingLocalInvoiceRetry(storage, empty, 'supplier-a', ' INV-001 '), true)
  assert.equal(hasPendingLocalInvoiceRetry(storage, empty, 'supplier-a', 'INV-001'), false)
  assert.equal(hasPendingLocalInvoiceRetry(empty, storage, 'supplier-a', ' INV-001 '), true)
})
