import test from 'node:test'
import assert from 'node:assert/strict'
import { verifiedLedgerReconciliation } from '../../src/renderer/src/components/hospitality-pos/bar-local/ledgerReconciliation.js'

const scope = { business: 'b', outlet: 'o', device: 'd', actor: 'a' }
const codes = ['unbalanced_journals', 'duplicate_postings', 'missing_postings', 'orphan_entries', 'stock_balance_drift', 'sale_tender_mismatch']
function response() {
  return { complete: true, unavailable: [], pagination: { has_more: false }, snapshot_watermark: 7,
    scope: { business_id: 'b', outlet_id: 'o', device_id: 'd', actor_staff_id: 'a' },
    data: { business_id: 'b', outlet_id: 'o', through_sequence: 7, current_sequence: 7, complete: true,
      checks: codes.map((code) => ({ code, count: 0, rows: [], detail_truncated: false })) } }
}
test('reconciliation distinguishes verified differences from incomplete or foreign results', () => {
  assert.equal(verifiedLedgerReconciliation(response(), scope).balanced, true)
  const dirty = response()
  dirty.data.complete = false
  dirty.data.checks[0] = { code: codes[0], count: 1, rows: [{ entry_id: 'x' }], detail_truncated: false }
  assert.equal(verifiedLedgerReconciliation(dirty, scope).balanced, false)
  for (const mutate of [
    (r) => { r.scope.actor_staff_id = 'other' }, (r) => { r.complete = false },
    (r) => { r.data.current_sequence = 8 }, (r) => { r.data.checks[0].detail_truncated = true },
    (r) => { r.data.checks[0] = r.data.checks[1] }
  ]) {
    const invalid = response(); mutate(invalid)
    assert.equal(verifiedLedgerReconciliation(invalid, scope), null)
  }
})
