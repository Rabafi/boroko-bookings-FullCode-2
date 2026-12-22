import { useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { loadStockExpiryExposure } from './stockExpiryExposure.js'

export default function StockExpiryExposure({ businessId, outletId, actorStaffId }) {
  const [expanded, setExpanded] = useState(false)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const review = async () => {
    if (loading) return
    setExpanded(true); setLoading(true); setResult(null); setError('')
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.query !== 'function') throw new Error('Local stock evidence is unavailable.')
      setResult(await loadStockExpiryExposure((name, filters) => bridge.query(name, filters), { businessId, outletId, actorStaffId }))
    } catch (cause) { setError(cause?.message || 'Stock expiry evidence could not be verified.') }
    finally { setLoading(false) }
  }
  return <section className="mt-4 rounded-xl border border-[#decfd0] bg-[#fffaf7] p-4 text-sm text-[#49303a]" aria-label="Stock expiry exposure">
    <button type="button" aria-expanded={expanded} className="font-bold underline"
      onClick={() => expanded ? setExpanded(false) : void review()}>Review stock expiry exposure</button>
    {expanded && <div className="mt-2 space-y-2">
      <p>Recorded remaining lots that expire within 30 days or have already expired. Review the physical stock before taking action. This review does not change stock.</p>
      {loading && <p role="status">Checking scoped stock and lot balances…</p>}
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {result && <>
        <p>Business date {result.businessDate} · {result.exposures.length} verified dated lot(s) in this window.</p>
        {result.exposures.length ? <ul className="ml-4 list-disc">{result.exposures.slice(0, 100).map(lot =>
          <li key={lot.lotId}>{lot.name} · {lot.lotCode || lot.lotId} · {lot.expiresOn} · {lot.quantity} {lot.unit} · {lot.expired ? 'Expired' : 'Expiring soon'}{lot.quarantined ? ' · Quarantined' : ''}</li>)}
        </ul> : <p>No verified dated lots in this window.</p>}
        {result.exposures.length > 100 && <p>Showing the first 100 dated lots.</p>}
        {result.undated.length > 0 && <p>{result.undated.length} remaining lot(s) have no recorded expiry date.</p>}
        {result.unverified.length > 0 && <p>{result.unverified.length} product balance(s) or units could not be verified and are excluded from the dated results.</p>}
      </>}
      <button type="button" disabled={loading} onClick={() => void review()} className="font-bold underline">Refresh expiry evidence</button>
    </div>}
  </section>
}
