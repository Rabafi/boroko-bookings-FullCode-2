// @ts-check
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import CataloguePriceReversal from './CataloguePriceReversal.jsx'
import { isPriceBatchId } from './cataloguePriceReversal.js'

/** @param {{bridge:any, items:any[], businessId:string, staffId:string, outletId:string, onApplied:()=>Promise<void>,onBusyChange?:(busy:boolean)=>void,catalogueVerified:boolean}} props */
export default function CataloguePriceBatch({ bridge, items, businessId, staffId, outletId, onApplied, onBusyChange, catalogueVerified }) {
  const [selected, setSelected] = useState(/** @type {string[]} */ ([]))
  const [search, setSearch] = useState('')
  const [method, setMethod] = useState('percent')
  const [amount, setAmount] = useState('')
  const [basis, setBasis] = useState('exclusive')
  const [preview, setPreview] = useState(/** @type {any} */ (null))
  const [request, setRequest] = useState(/** @type {any} */ (null))
  const [reason, setReason] = useState('')
  const [pin, setPin] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [historyRevision, setHistoryRevision] = useState(0)
  useEffect(() => { onBusyChange?.(busy); return () => { onBusyChange?.(false) } }, [busy, onBusyChange])
  const [journal, setJournal] = useState(/** @type {any[]|null} */ (null))
  const generation = useRef(0)

  const readJournal = async () => {
    const started = generation.current
    try {
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('Journal unavailable')
      if (generation.current === started) setJournal(open)
    } catch { if (generation.current === started) setJournal(null) }
  }
  useLayoutEffect(() => {
    generation.current += 1
    setJournal(null); setBusy(false)
    return () => { generation.current += 1 }
  }, [bridge, businessId, staffId, outletId])
  useEffect(() => { void readJournal() }, [bridge, businessId, staffId, outletId])
  const invalidate = () => { setPreview(null); setRequest(null); setPin(''); setMessage('') }
  const toggle = (id) => {
    invalidate()
    setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
  }
  const previewPrices = async () => {
    if (!catalogueVerified || !journal || journal.length || busy) return
    const started = generation.current
    setBusy(true); invalidate()
    try {
      const input = { ids: selected, method, amount: amount.trim(), effective_date: null, tax_basis: basis, rounding: 'half_up' }
      const result = await bridge.query('catalogue.price_preview', input)
      if (result?.complete !== true || result?.data?.scope !== 'business_wide' || !Array.isArray(result.data.rows)
        || result.data.rows.length !== selected.length || !Number.isSafeInteger(result.data.tax_version)
        || typeof result.data.effective_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(result.data.effective_date)
        || result.scope?.business_id !== businessId || result.scope?.actor_staff_id !== staffId || result.scope?.outlet_id !== outletId
        || result.data.tax_basis !== basis || !/^[0-9a-f]{64}$/.test(String(result.data.preview_hash || ''))
        || new Set(result.data.rows.map(row => row?.product_id)).size !== selected.length
        || result.data.rows.some(row => !isPriceBatchId(row?.product_id) || !selected.includes(row.product_id)
          || (!row.excluded && (!Number.isSafeInteger(row.version) || row.version < 1
            || !/^\d+(?:\.\d{1,2})?$/.test(String(row.old_price)) || !/^\d+(?:\.\d{1,2})?$/.test(String(row.new_price)))))) throw new Error('The price preview could not be verified.')
      if (generation.current !== started) return
      setPreview(result.data); setRequest({ ...input, effective_date: result.data.effective_date })
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'Price preview failed. Check the current tax basis and business date.') }
    finally { if (generation.current === started) setBusy(false) }
  }
  const apply = async () => {
    if (!catalogueVerified || !preview || !request || !journal || journal.length || busy || !reason.trim() || !/^\d{4,12}$/.test(pin)
      || preview.rows.some((row) => row.excluded)) return
    const started = generation.current
    setBusy(true); setMessage('')
    const operationId = crypto.randomUUID()
    const payload = { ...request, tax_version: preview.tax_version, preview_hash: preview.preview_hash, reason: reason.trim(), rows: preview.rows.map((row) => ({
      product_id: row.product_id, expected_version: row.version, old_price: row.old_price, new_price: row.new_price
    })) }
    try {
      const approval = await bridge.requestApprovalForCommand({ command: 'catalogue.price.batch', payload, operation_id: operationId, pin })
      if (generation.current !== started) return
      if (!approval?.approval_id) throw new Error('A different authorised manager must approve this exact price batch.')
      const result = await bridge.command({ command: 'catalogue.price.batch', payload: { ...payload, approval_id: approval.approval_id }, operation_id: operationId })
      if (generation.current !== started) return
      if (result?.outcome !== 'committed_local' || result?.receipt?.operation_id !== operationId) {
        throw new Error(result?.error?.message || 'Check the saved operation before making another price change.')
      }
      setPreview(null); setRequest(null); setSelected([]); setReason(''); setMessage(`The approved price batch was confirmed locally. Source operation ${operationId}.`)
      setHistoryRevision(value => value + 1)
      await onApplied()
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'The price batch could not be confirmed. Check the saved operation.') }
    finally { if (generation.current === started) { setPin(''); await readJournal(); setBusy(false) } }
  }
  const retry = async (entry) => {
    if (busy || entry?.scope?.business_id !== businessId || entry?.scope?.actor_staff_id !== staffId || entry?.scope?.outlet_id !== outletId) return
    const started = generation.current
    setBusy(true); setMessage('')
    try {
      const result = await bridge.retryOperation(entry.operation_id)
      if (generation.current !== started) return
      if (result?.outcome !== 'committed_local' || result?.receipt?.operation_id !== entry.operation_id) throw new Error(result?.error?.message || 'The original price batch remains unresolved.')
      setPreview(null); setRequest(null); setSelected([]); setMessage(`The original price batch was confirmed. Source operation ${entry.operation_id}.`)
      setHistoryRevision(value => value + 1)
      await onApplied()
    } catch (error) { if (generation.current === started) setMessage(error?.message || 'The saved price batch remains unresolved.') }
    finally { if (generation.current === started) { await readJournal(); setBusy(false) } }
  }
  const filtered = items.filter((item) => String(item.name || '').toLowerCase().includes(search.toLowerCase()))
  return <section className="catalogue-price-batch">
    <h3>Bulk price review</h3>
    <p>Changes apply to the business catalogue today. Select products, review the exact prices and obtain a different manager’s approval. Pack prices change only when selected.</p>
    {!journal && <p role="alert">The local journal is unavailable. <button type="button" onClick={() => void readJournal()}>Check journal</button></p>}
    {journal?.length > 0 && <div role="alert">Resolve saved operations before changing prices.
      {journal.filter((entry) => entry.command === 'catalogue.price.batch').map((entry) => <button key={entry.operation_id} type="button" disabled={busy || entry.scope?.actor_staff_id !== staffId || entry.scope?.outlet_id !== outletId} onClick={() => void retry(entry)}>Check saved price batch</button>)}
    </div>}
    {!catalogueVerified && <p role="alert">Refresh and verify the product catalogue before changing prices.</p>}
    <fieldset disabled={busy || !catalogueVerified || !journal || journal.length > 0}>
      <label>Find products <input value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <div style={{ maxHeight: 180, overflow: 'auto' }}>{filtered.map((item) => <label key={item.id} style={{ display: 'block' }}>
        <input type="checkbox" checked={selected.includes(String(item.id))} onChange={() => toggle(String(item.id))} /> {item.name}
      </label>)}</div>
      <label>Change <select value={method} onChange={(event) => { invalidate(); setMethod(event.target.value) }}><option value="percent">Percentage</option><option value="fixed">Fixed amount</option></select></label>
      <label>Amount, positive or negative <input value={amount} onChange={(event) => { invalidate(); setAmount(event.target.value) }} /></label>
      <label>Tax basis <select value={basis} onChange={(event) => { invalidate(); setBasis(event.target.value) }}><option value="exclusive">Tax exclusive</option><option value="inclusive">Tax inclusive</option></select></label>
      <p>Prices round half up to two decimal places. Changes take effect on the current business date shown in the preview. Future dates cannot be scheduled here.</p>
      <button type="button" disabled={!selected.length || !amount.trim()} onClick={() => void previewPrices()}>Preview selected prices</button>
      {preview && <div><h3>Review for {preview.effective_date}</h3>
        {preview.rows.map((row) => {
          const net = Number(row.new_price) / (preview.tax_basis === 'inclusive' ? 1 + Number(row.tax_rate) : 1)
          const margin = row.unit_cost == null || !(net > 0) ? null : ((net - Number(row.unit_cost)) / net * 100).toFixed(2)
          return <p key={row.product_id}><strong>{row.name || row.product_id}</strong> · {row.excluded || `${row.old_price} → ${row.new_price}`} · Estimated margin {margin === null ? 'unavailable' : `${margin}%`}
            {row.pack_variants?.length > 0 && <small style={{ display: 'block' }}>Pack variants: {row.pack_variants.map((pack) => `${pack.pack_size} (${pack.price})`).join(', ')}. Select each to change its price.</small>}
          </p>
        })}
        <label>Reason <input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></label>
        <label>Different manager’s PIN <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(event) => setPin(event.target.value)} /></label>
        <button type="button" disabled={!reason.trim() || !/^\d{4,12}$/.test(pin) || preview.rows.some((row) => row.excluded)} onClick={() => void apply()}>Approve and apply batch</button>
        <button type="button" onClick={invalidate}>Cancel preview</button>
      </div>}
    </fieldset>
    <CataloguePriceReversal bridge={bridge} businessId={businessId} outletId={outletId} staffId={staffId}
      journal={journal} busy={busy} setBusy={setBusy} readJournal={readJournal} historyRevision={historyRevision} catalogueVerified={catalogueVerified}
      onApplied={async () => { setHistoryRevision(value => value + 1); await onApplied() }} />
    {message && <p role="status">{message}</p>}
  </section>
}
