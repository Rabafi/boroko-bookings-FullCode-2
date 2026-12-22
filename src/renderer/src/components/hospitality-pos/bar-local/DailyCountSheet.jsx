import { useEffect, useRef, useState } from 'react'
import { ErrorNotice } from '../../shared/ErrorNotice'

/** Blind daily count entry. Expected stock and ranking reasons never enter this view. */
export default function DailyCountSheet({ outletId, actorStaffId, onPendingChange }) {
  const [items, setItems] = useState(null)
  const [date, setDate] = useState('')
  const [selected, setSelected] = useState(null)
  const [quantity, setQuantity] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const pending = useRef(null)
  const hasPending = Boolean(pending.current)
  useEffect(() => { onPendingChange?.(hasPending) }, [hasPending, onPendingChange])
  useEffect(() => () => { onPendingChange?.(false) }, [onPendingChange])
  useEffect(() => {
    let current = true
    setItems(null); setError('')
    const query = window.api?.barLocal?.query
    if (!query || !outletId || !actorStaffId) {
      setError('A verified local count session is required.')
      return () => { current = false }
    }
    void query('stock.daily_count_sheet', { outlet_id: outletId }).then(result => {
      if (!current) return
      const rows = result?.data?.items
      if (result?.complete !== true || result?.pagination?.has_more !== false
        || !Array.isArray(result.unavailable) || result.unavailable.length
        || result.scope?.outlet_id !== outletId || result.scope?.actor_staff_id !== actorStaffId
        || result.data?.available !== true || !/^\d{4}-\d{2}-\d{2}$/.test(result.data.date || '')
        || !Array.isArray(rows) || rows.length > 10 || new Set(rows.map(row => row?.product_id)).size !== rows.length
        || rows.some(row => !row || typeof row.product_id !== 'string' || !row.product_id
          || typeof row.name !== 'string' || !row.name || typeof row.unit !== 'string' || !row.unit
          || !Number.isSafeInteger(row.expected_stock_version) || row.expected_stock_version < 0
          || Object.keys(row).some(key => !['product_id','name','unit','expected_stock_version'].includes(key)))) {
        throw new Error('The blind count sheet could not be verified. Retry when the local plan is available.')
      }
      setDate(result.data.date); setItems(rows)
    }).catch(cause => { if (current) setError(cause?.message || 'The blind count sheet is unavailable.') })
    return () => { current = false }
  }, [outletId, actorStaffId, revision])
  const submit = async (event) => {
    event.preventDefault()
    if (busy || !selected || (!pending.current && !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(quantity))) return
    if (!pending.current) pending.current = { command: 'stock.batch.record', operation_id: crypto.randomUUID(),
      payload: { mode: 'count', lines: [{ product_id: selected.product_id, quantity,
        expected_stock_version: selected.expected_stock_version, reason: 'Daily physical count' }] } }
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await window.api.barLocal.command(pending.current)
      if (result?.ok === true) {
        pending.current = null; setSelected(null); setQuantity(''); setNotice('Count recorded. Any variance needs separate review.')
        setRevision(value => value + 1)
      } else if (result?.outcome === 'refused') {
        pending.current = null; setSelected(null); setQuantity(''); setError(result.error?.message || 'Count refused. Refresh and recount.')
        setRevision(value => value + 1)
      } else setError('The count outcome is unknown. Retry the same saved operation.')
    } catch { setError('The count outcome is unknown. Retry the same saved operation.') }
    finally { setBusy(false) }
  }
  return <section className="no-print" aria-label="Daily blind count sheet" style={{ margin: '12px 0', padding: 14, border: '1px solid #d7c4ba', borderRadius: 14 }}>
    <h3>Daily blind count sheet</h3><p>Count the physical items shown. Expected quantities stay hidden.</p>
    {error && <ErrorNotice>{error}</ErrorNotice>}{notice && <p role="status">{notice}</p>}
    {!items && !error && <p role="status">Checking the local count sheet…</p>}
    {items && !selected && <><p>{date}</p>{items.length ? <ul>{items.map(item => <li key={item.product_id}>
      <button type="button" onClick={() => { setSelected(item); setQuantity(''); setError(''); setNotice('') }}>{item.name} · {item.unit}</button>
    </li>)}</ul> : <p>No outstanding items on this sheet.</p>}</>}
    {selected && <form onSubmit={submit}><label>{selected.name} · {selected.unit} · Physical quantity{' '}
      <input autoFocus required inputMode="decimal" value={quantity} disabled={busy || Boolean(pending.current)}
        onChange={event => setQuantity(event.target.value)} /></label>{' '}
      <button type="submit" disabled={busy}>{pending.current ? 'Retry saved count' : 'Record physical count'}</button>{' '}
      <button type="button" disabled={busy || Boolean(pending.current)} onClick={() => { setSelected(null); setQuantity('') }}>Cancel</button>
    </form>}
    <button type="button" disabled={busy || Boolean(pending.current)} onClick={() => setRevision(value => value + 1)}>Refresh sheet</button>
  </section>
}
