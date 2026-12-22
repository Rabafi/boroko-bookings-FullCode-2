import { useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { formatSlowMoverRecordedDate, loadCatalogueSlowMovers } from './catalogueSlowMoverReview.js'

export default function CatalogueSlowMoverReview({ businessId, outletId, actorStaffId }) {
  const [result, setResult] = useState(null), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const review = async () => {
    if (loading) return
    setLoading(true); setResult(null); setError('')
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.query !== 'function') throw new Error('Local sales history is unavailable.')
      setResult(await loadCatalogueSlowMovers((name, filters) => bridge.query(name, filters), { businessId, outletId, actorStaffId }))
    } catch (cause) { setError(cause?.message || 'Sales history could not be verified.') }
    finally { setLoading(false) }
  }
  return <section className="mt-3 space-y-2" aria-label="Slow-moving catalogue review">
    <button type="button" className="hpos-secondary-action" disabled={loading} onClick={() => void review()}>
      {loading ? 'Checking recorded sales…' : 'Review slow-moving stock'}
    </button>
    <p>Review stocked products whose last recorded sale was more than 30 days ago. Products without a recorded sale are excluded.</p>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {result && <>
      {result.rows.length ? <ul>{result.rows.slice(0, 100).map(row => <li key={row.productId}>{row.name} · Last recorded sale <time dateTime={row.lastSoldAt} title={row.lastSoldAt}>{formatSlowMoverRecordedDate(row.lastSoldAt, result.displayTimeZone, result.displayLanguage)}</time> ({result.displayTimeZone})</li>)}</ul>
        : <p>No qualifying recorded sales in this review.</p>}
      {result.rows.length > 100 && <p>Showing the first 100 results.</p>}
      {result.omittedUnknown > 0 && <p>{result.omittedUnknown} product(s) have no verified sale date.</p>}
    </>}
  </section>
}
