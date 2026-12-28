// @ts-check
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { loadVerifiedPriceHistory } from './cataloguePriceHistory.js'
import { isPriceBatchId, isPriceReversalConfirmed, verifiedPriceReversalPreview } from './cataloguePriceReversal.js'

/** @type {import('react').CSSProperties} */
const fieldStyle = { display: 'block', margin: '10px 0' }
/** @type {import('react').CSSProperties} */
const inputStyle = { display: 'block', boxSizing: 'border-box', width: 'min(100%, 26rem)', padding: '6px 8px', marginTop: 4 }

/** @param {{bridge:any,businessId:string,outletId:string,staffId:string,journal:any[]|null,busy:boolean,setBusy:(v:boolean)=>void,readJournal:()=>Promise<void>,onApplied:()=>Promise<void>,historyRevision:number,catalogueVerified:boolean}} props */
export default function CataloguePriceReversal({ bridge, businessId, outletId, staffId, journal, busy, setBusy, readJournal, onApplied, historyRevision, catalogueVerified }) {
  const [source, setSource] = useState('')
  const [history, setHistory] = useState(/** @type {Awaited<ReturnType<typeof loadVerifiedPriceHistory>>} */ ([]))
  const [historyError, setHistoryError] = useState('')
  const [historyReload, setHistoryReload] = useState(0)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [preview, setPreview] = useState(/** @type {any} */ (null))
  const [reason, setReason] = useState('')
  const [pin, setPin] = useState('')
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(/** @type {{operationId:string,sourceId:string}|null} */ (null))
  const generation = useRef(0)
  useLayoutEffect(() => {
    generation.current += 1
    setSource(''); setPreview(null); setReason(''); setPin(''); setMessage(''); setPending(null); setBusy(false)
    return () => { generation.current += 1 }
  }, [bridge, businessId, outletId, staffId, setBusy])
  useEffect(() => {
    let active = true
    setHistory([]); setHistoryError(''); setHistoryLoading(true)
    void loadVerifiedPriceHistory(bridge, { businessId, outletId, staffId }).then((rows) => {
      if (active) setHistory(rows)
    }).catch((error) => {
      if (active) setHistoryError(error?.message || 'Price history is unavailable. Refresh to retry.')
    }).finally(() => { if (active) setHistoryLoading(false) })
    return () => { active = false }
  }, [bridge, businessId, outletId, staffId, historyRevision, historyReload])
  /** @param {number} started */
  const finish = async (started) => {
    if (generation.current !== started) return
    try { await readJournal() } catch { /* The journal remains unavailable until checked again. */ }
    finally { if (generation.current === started) setBusy(false) }
  }
  const scoped = (entry) => entry?.scope?.business_id === businessId && entry?.scope?.outlet_id === outletId && entry?.scope?.actor_staff_id === staffId
  const review = async () => {
    const sourceId = source.trim().toLowerCase()
    if (!catalogueVerified || busy || !journal || journal.length || pending || !isPriceBatchId(sourceId)) return
    const started = generation.current
    setBusy(true); setPreview(null); setMessage('')
    try {
      const response = await bridge.query('catalogue.price_reversal_preview', { source_operation_id: sourceId })
      const data = verifiedPriceReversalPreview(response, { businessId, outletId, staffId, sourceId })
      if (generation.current === started) setPreview(data)
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'The reversal could not be reviewed.') }
    finally { if (generation.current === started) setBusy(false) }
  }
  const confirm = async () => {
    if (!catalogueVerified || !preview || busy || !journal || journal.length || pending || !reason.trim() || !/^\d{4,12}$/.test(pin)) return
    const started = generation.current
    const operationId = crypto.randomUUID(), sourceId = preview.source_operation_id
    const payload = { source_operation_id: sourceId, preview_hash: preview.preview_hash, reason: reason.trim() }
    setBusy(true); setMessage('')
    try {
      const approval = await bridge.requestApprovalForCommand({ command: 'catalogue.price.reverse', payload, operation_id: operationId, pin })
      if (generation.current !== started) return
      if (!approval?.approval_id) throw new Error('A different authorised manager must approve this exact reversal.')
      setPending({ operationId, sourceId })
      const result = await bridge.command({ command: 'catalogue.price.reverse', payload: { ...payload, approval_id: approval.approval_id }, operation_id: operationId })
      if (generation.current !== started) return
      if (!isPriceReversalConfirmed(result, operationId, sourceId)) throw new Error(result?.error?.message || 'Check the saved reversal before making another change.')
      setPending(null); setPreview(null); setReason(''); setMessage(`Reversal confirmed locally. Operation ${operationId}.`)
      await onApplied()
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'Check the saved reversal before making another change.') }
    finally { if (generation.current === started) setPin(''); await finish(started) }
  }
  const recover = async (operationId, sourceId = '') => {
    if (busy || !isPriceBatchId(operationId)) return
    const started = generation.current
    setBusy(true); setMessage('')
    try {
      const result = await bridge.retryOperation(operationId)
      if (generation.current !== started) return
      const confirmedSource = sourceId || result?.result?.source_operation_id
      if (!isPriceBatchId(confirmedSource) || !isPriceReversalConfirmed(result, operationId, confirmedSource)) {
        if (result?.outcome === 'refused' && result?.from_journal === true) { setPending(null); setPreview(null); setMessage(`Saved reversal ${operationId} was refused. Review the batch again.`); return }
        throw new Error(result?.error?.message || 'The saved reversal remains unresolved.')
      }
      setPending(null); setPreview(null); setReason(''); setMessage(`Original reversal confirmed locally. Operation ${operationId}.`)
      await onApplied()
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'The saved reversal remains unresolved.') }
    finally { await finish(started) }
  }
  return <section aria-label="Reverse a confirmed price batch" style={{ borderTop: '1px solid #d7c4ba', marginTop: 16, paddingTop: 8 }}>
    <h3>Reverse a confirmed price batch</h3>
    <p>Choose a verified batch from this outlet’s recent audit history. Prices must still match the confirmed batch. A different authorised manager must approve.</p>
    {journal?.filter(entry => entry.command === 'catalogue.price.reverse').map(entry => <button key={entry.operation_id} type="button" disabled={busy || !scoped(entry)} onClick={() => void recover(entry.operation_id)}>Check saved reversal {entry.operation_id}</button>)}
    {pending && <p role="alert">Reversal {pending.operationId} is awaiting confirmation. <button type="button" disabled={busy} onClick={() => void recover(pending.operationId, pending.sourceId)}>Check original reversal</button></p>}
    <fieldset disabled={busy || !catalogueVerified || !journal || journal.length > 0 || !!pending || !businessId || !outletId || !staffId} style={{ padding: 12, border: '1px solid #d7c4ba', borderRadius: 8 }}>
      {historyLoading && <p role="status">Loading verified price history…</p>}
      {historyError && <p role="alert">{historyError} <button type="button" onClick={() => setHistoryReload(value => value + 1)}>Refresh history</button></p>}
      {!historyLoading && !historyError && !history.length && <p>No confirmed batches were found in this outlet’s recent history.</p>}
      <label style={fieldStyle}>Confirmed price batch <select style={inputStyle} value={history.some(row => row.operationId === source) ? source : ''} onChange={event => { setSource(event.target.value); setPreview(null); setPin(''); setMessage('') }}>
        <option value="">Choose a verified batch</option>
        {history.map(row => <option key={row.operationId} value={row.operationId}>{row.effectiveDate} · {row.productCount} product{row.productCount === 1 ? '' : 's'} · {row.reason || 'Price batch'} · {row.createdAt}</option>)}
      </select></label>
      <details><summary>Find an older batch by reference</summary>
        <label style={fieldStyle}>Original batch operation ID <input style={inputStyle} value={source} onChange={event => { setSource(event.target.value.trim().toLowerCase()); setPreview(null); setPin(''); setMessage('') }} /></label>
      </details>
      <button type="button" disabled={!isPriceBatchId(source.trim())} onClick={() => void review()}>Review reversal</button>
      {preview && <div><h4>Review restoration for {preview.effective_date}</h4><p>Business-wide catalogue</p>
        {preview.rows.map(row => <p key={row.product_id}>{row.name || row.product_id} · {row.old_price} → {row.new_price} · version {row.expected_version}</p>)}
        <label style={fieldStyle}>Reason <input style={inputStyle} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} /></label>
        <label style={fieldStyle}>Different manager’s PIN <input style={inputStyle} type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={event => setPin(event.target.value)} /></label>
        <button type="button" disabled={!reason.trim() || !/^\d{4,12}$/.test(pin)} onClick={() => void confirm()}>Approve and reverse</button>
      </div>}
    </fieldset>
    {message && <p role="status">{message}</p>}
  </section>
}
