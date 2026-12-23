import { useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'
import { loadLargeStockMovements } from './stockMovementReview.js'

/** @param {{bridge:any, businessId:string, outletId:string, actorStaffId:string, productId:string}} props */
export default function StockMovementReview({ bridge, businessId, outletId, actorStaffId, productId }) {
  const [signals, setSignals] = useState(/** @type {any[]|null} */ (null))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const review = async () => {
    setBusy(true); setError(''); setSignals(null)
    try {
      const result = await loadLargeStockMovements((name, filters) => bridge.query(name, filters),
        { businessId, outletId, actorStaffId, productId })
      setSignals(result)
    } catch (cause) { setError(cause?.message || 'Movement evidence could not be verified.') }
    finally { setBusy(false) }
  }
  return <section className="no-print" aria-label="Unusually large sale movements">
    <h3>Review unusually large sale movements</h3>
    <p>Compares gross sale depletion by local posting date with earlier operations. Returns are excluded. A signal does not establish a cause.</p>
    <button type="button" disabled={busy || !bridge || !businessId || !outletId || !actorStaffId || !productId} onClick={() => void review()}>
      {busy ? 'Reviewing movement evidence…' : 'Review movement evidence'}
    </button>
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {signals && (signals.length ? <ul>{signals.map(signal => <li key={`${signal.operationId}:${signal.reason}`}>
      <strong>{signal.date} · {signal.quantity} {signal.unit}</strong> · {signal.reason === 'sale.recipe.depletion' ? 'Recipe sale' : 'Sale'}
      <small style={{ display: 'block' }}>Earlier median {signal.median} {signal.unit} across {signal.sample} operations on {signal.days} posting dates.</small>
      <small style={{ display: 'block' }}>Operation {signal.operationId} · Movements {signal.movementIds.join(', ')}</small>
    </li>)}</ul> : <p role="status">No qualifying signals in the verified bounded history. The comparison needs at least 20 earlier operations on five dates.</p>)}
  </section>
}
