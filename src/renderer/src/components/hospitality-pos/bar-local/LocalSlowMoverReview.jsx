import { useEffect, useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { loadLocalSlowMoverReview, SLOW_REVIEW_DAYS } from './localSlowMoverReview.js'

export default function LocalSlowMoverReview({ businessId, outletId, actorStaffId }) {
  const [days, setDays] = useState(45)
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let current = true
    setResult(null); setError(''); setLoading(true)
    const bridge = window.api?.barLocal
    const query = typeof bridge?.query === 'function' ? (name, filters) => bridge.query(name, filters) : null
    loadLocalSlowMoverReview(query, { businessId, outletId, actorStaffId }, days)
      .then(value => { if (current) setResult(value) })
      .catch(cause => { if (current) setError(cause?.message || 'The local slow-mover review is unavailable.') })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [businessId, outletId, actorStaffId, days, refresh])
  return <div>
    <label>Review window <select value={days} onChange={event => setDays(Number(event.target.value))}>
      {SLOW_REVIEW_DAYS.map(value => <option key={value} value={value}>{value} days</option>)}
    </select></label>{' '}
    <button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh review</button>
    <p>Direct product sale and return records only. Recipe use, stockouts and opening history are unverified. On-hand quantities can include held or expired stock. Review stock before acting.</p>
    {loading && <p role="status">Checking local stock and direct-sale records…</p>}
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {result && <>
      <p>Snapshot {result.asOf} · {result.rows.length} recorded candidate{result.rows.length === 1 ? '' : 's'}.</p>
      {result.rows.slice(0, 100).map(row => <div className="hpos-insight-row" key={row.productId}>
        <span>{row.name}</span><strong>{row.quantity} {row.unit} · {row.lastDirectRecordAt ? `last direct sale/return record ${row.lastDirectRecordAt}` : 'No direct sale/return on record · age unknown'}</strong>
      </div>)}
      {!result.rows.length && <p>No verified candidates in this review.</p>}
      {result.rows.length > 100 && <p>Showing the first 100 candidates.</p>}
      {result.unverified > 0 && <p>{result.unverified} candidate(s) excluded because stock or sale evidence could not be verified.</p>}
    </>}
  </div>
}
