import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareCommercialRenewalDraft, storeCommercialRenewalDraft } from '../src/renderer/src/utils/commercialRenewalDraft.js'

const license = () => ({ id: 'subscription-1', lodge_id: 'lodge-1', product_id: 'hospitality-pos',
  updated_at: 'revision-1', expires_at: '2027-01-15', currency: 'BWP', commercial_package_key: 'bar_pos',
  commercial_catalog_version: 'v1', commercial_pricing_snapshot: { product_id: 'hospitality-pos',
    commercial_package_key: 'bar_pos', currency: 'BWP', catalog_version: 'v1',
    selection: { selected_addon_keys: ['stock'] },
    lines: [{ line_type: 'package', key: 'bar_pos', billing_basis: 'initial_purchase', recurring_amount: 0 },
      { line_type: 'addon', key: 'stock', billing_basis: 'annual_addon', recurring_amount: '2500.00' }],
    totals: { recurring_annual: '2500.00' } } })
const prepare = (row = license(), extra = {}) => prepareCommercialRenewalDraft({ license: row, today: '2026-12-22', leadDays: 30, operatorId: 'operator-1', ...extra })
const storage = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) } }

test('renewal preparation preserves historical price provenance and leaves ledger facts unknown', () => {
  const result = prepare()
  assert.equal(result.ok, true)
  assert.equal(result.draft.state, 'review-required')
  assert.equal(result.draft.recurringMinor, '250000')
  assert.equal(result.draft.catalogueVersion, 'v1')
  assert.equal(result.draft.pendingChange, 'unknown')
  assert.equal(result.draft.credits, 'unknown')
  assert.equal(result.draft.outstanding, 'unknown')
  assert.equal(result.draft.discounts, 'unknown')
})

test('missing, mismatched, duplicate or inexact price evidence blocks pricing', () => {
  for (const change of [
    l => { l.commercial_pricing_snapshot.currency = null },
    l => { l.commercial_pricing_snapshot.catalog_version = 'v2' },
    l => { l.commercial_pricing_snapshot.product_id = 'hotel' },
    l => { l.commercial_pricing_snapshot.lines[1].recurring_amount = '2500.001' },
    l => { l.commercial_pricing_snapshot.lines[1].key = 'bar_pos' },
    l => { l.commercial_pricing_snapshot.selection.selected_addon_keys = [] },
    l => { l.commercial_pricing_snapshot.totals.recurring_annual = '2501' }
  ]) {
    const row = license(); change(row)
    assert.equal(prepare(row).draft.state, 'blocked-pricing')
    assert.equal(prepare(row).draft.recurringMinor, null)
  }
})

test('repeat preparation reuses a term draft and refuses a changed revision', () => {
  const local = storage()
  assert.equal(storeCommercialRenewalDraft(local, prepare()).reused, false)
  assert.equal(storeCommercialRenewalDraft(local, prepare()).reused, true)
  const changed = license(); changed.updated_at = 'revision-2'
  assert.equal(storeCommercialRenewalDraft(local, prepare(changed)).ok, false)
  assert.equal(prepare(license(), { leadDays: 10 }).ok, false)
  assert.equal(prepare({ ...license(), updated_at: '' }).ok, false)
  assert.equal(storeCommercialRenewalDraft({ getItem() { throw Error('denied') }, setItem() {} }, prepare()).ok, false)
})
