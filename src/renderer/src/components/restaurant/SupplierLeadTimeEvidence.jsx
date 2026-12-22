import { useState } from 'react'
import { loadSupplierLeadTimes } from './supplierLeadTimeEvidence.js'
import { ErrorNotice } from '../shared/ErrorNotice'

// Mount with the current business, outlet and operator key.
export default function SupplierLeadTimeEvidence({ scope }) {
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const review = async () => {
    if (loading) return
    setExpanded(true); setLoading(true); setError(''); setResult(null)
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.query !== 'function') throw new Error('Local purchasing evidence is unavailable.')
      setResult(await loadSupplierLeadTimes((name, filters) => bridge.query(name, filters), scope))
    } catch (cause) { setError(cause?.message || 'Supplier delivery evidence could not be verified.') }
    finally { setLoading(false) }
  }
  return <section className="mt-4 rounded-xl border border-[#decfd0] bg-[#fffaf7] p-4 text-sm text-[#49303a]" aria-label="Observed supplier lead times">
    <button type="button" aria-expanded={expanded} onClick={() => expanded ? setExpanded(false) : void review()}
      className="font-bold underline">Observed supplier lead times</button>
    {expanded && <div className="mt-2 space-y-2">
      <p>Recorded order-to-final-receipt days. These observations do not establish a promised lead time or change an order.</p>
      {loading && <p role="status">Checking completed orders…</p>}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {result && <>
        <p>Orders placed {result.from} to {result.today} · {result.examined} of {result.availableOrders} fully received orders reviewed
          {result.excluded > 0 && ` · ${result.excluded} without reconcilable receipt evidence`}.</p>
        {!result.suppliers.length && <p>No comparable completed orders were verified.</p>}
        {result.suppliers.map(supplier => <details key={supplier.supplierId}>
          <summary>{supplier.supplierName} · {supplier.samples.length} order(s) · {supplier.medianDays === null
            ? 'Insufficient history for median' : `Median ${supplier.medianDays} days`}</summary>
          <ul className="ml-4 list-disc">{supplier.samples.map(sample => <li key={sample.orderId}>
            {sample.poNumber} · {sample.orderedOn} to {sample.receivedOn} · {sample.days} days
          </li>)}</ul>
        </details>)}
      </>}
      <button type="button" disabled={loading} onClick={() => void review()} className="font-bold underline">Refresh evidence</button>
    </div>}
  </section>
}
