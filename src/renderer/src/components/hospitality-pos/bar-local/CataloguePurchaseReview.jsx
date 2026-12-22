import { useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { loadCatalogueOpenPurchases } from './cataloguePurchaseReview.js'

export default function CataloguePurchaseReview({ businessId, outletId, actorStaffId }) {
  const [rows, setRows] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const review = async () => {
    if (loading) return
    setLoading(true); setRows(null); setError('')
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.query !== 'function') throw new Error('Local purchasing is unavailable.')
      setRows(await loadCatalogueOpenPurchases((name, filters) => bridge.query(name, filters), { businessId, outletId, actorStaffId }))
    } catch (cause) { setError(cause?.message || 'Open purchasing could not be verified.') }
    finally { setLoading(false) }
  }
  return <section className="mt-3 space-y-2" aria-label="Open purchasing review">
    <button type="button" className="hpos-secondary-action" disabled={loading} onClick={() => void review()}>
      {loading ? 'Checking open purchasing…' : 'Review open purchasing'}
    </button>
    <p>Check outstanding order lines before changing or archiving stock. This review makes no changes.</p>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {rows && (rows.length ? <ul>{rows.map((line, index) => <li key={`${line.orderId}:${line.productId}:${index}`}>
      {line.name} · {line.orderNumber} · {line.status === 'partially_received' ? 'Partially received' : 'Ordered'} · {line.received} of {line.ordered} received
    </li>)}</ul> : <p>No outstanding lines in the verified open orders for this outlet.</p>)}
  </section>
}
