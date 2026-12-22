import React, { useEffect, useRef, useState } from 'react'
import { verifiedLedgerReconciliation } from './ledgerReconciliation.js'
import { HposNotice } from '../HposUi'

const labels = {
  unbalanced_journals: 'Unbalanced journals', duplicate_postings: 'Duplicate postings',
  missing_postings: 'Missing postings', orphan_entries: 'Unlinked journal entries',
  stock_balance_drift: 'Stock balance differences', sale_tender_mismatch: 'Sale tender differences'
}

export default function LedgerReconciliation({ business, outlet, device, actor }) {
  const generation = useRef(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    generation.current += 1
    setResult(null); setError(''); setBusy(false)
    return () => { generation.current += 1 }
  }, [business, outlet, device, actor])
  const check = async () => {
    const current = ++generation.current
    setBusy(true); setError(''); setResult(null)
    try {
      const response = await window.api.barLocal.query('reports.ledger_reconciliation', { outlet_id: outlet, limit: 100 })
      if (current !== generation.current) return
      const verified = verifiedLedgerReconciliation(response, { business, outlet, device, actor })
      if (!verified) throw new Error('The reconciliation is incomplete or belongs to another session. Review the source records and check again.')
      setResult(verified)
    } catch (cause) {
      if (current === generation.current) setError(cause?.message || 'The local reconciliation could not be checked.')
    } finally {
      if (current === generation.current) setBusy(false)
    }
  }
  return <section className="hpos-report-panel">
    <h2>Ledger reconciliation</h2>
    <p>Check committed local records for this outlet. This check makes no adjustments.</p>
    <button type="button" disabled={busy || !business || !outlet || !device || !actor} onClick={check}>
      {busy ? 'Checking…' : 'Check ledger'}
    </button>
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {result && <div role="status">
      <p>{result.balanced ? 'No differences found in the checked records.' : 'Differences require review. No adjustments were made.'}</p>
      <ul>{result.checks.map((item) => <li key={item.code}>{labels[item.code]}: {item.count}</li>)}</ul>
      <small>Checked {result.checkedAt}</small>
    </div>}
  </section>
}
