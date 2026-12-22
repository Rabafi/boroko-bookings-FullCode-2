import { useState } from 'react'
import { ErrorNotice } from '../shared/ErrorNotice'

/** @param {{productName:string, supplierName:string, unit:string, currency:string, saving:boolean, onCancel:()=>void, onConfirm:(cost:string)=>Promise<void>}} props */
export default function LocalPreferredSupplierReview({ productName, supplierName, unit, currency, saving, onCancel, onConfirm }) {
  const [cost, setCost] = useState('')
  const [error, setError] = useState('')
  const submit = async () => {
    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(cost.trim())) {
      setError('Enter the confirmed supplier unit cost using up to four decimal places.')
      return
    }
    setError('')
    await onConfirm(cost.trim())
  }
  return <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="preferred-supplier-title"
      className="w-full max-w-md rounded-2xl border border-[#decfd0] bg-[#fffaf7] p-5 text-sm text-[#49303a] shadow-xl">
      <h2 id="preferred-supplier-title" className="text-lg font-bold">Review preferred supplier</h2>
      <p className="mt-2">{productName} · {supplierName}</p>
      <p className="mt-2">Enter the supplier’s confirmed price per {unit || 'stock unit'}. This saves the preferred supplier and cost. It creates no purchase order.</p>
      <form onSubmit={event => { event.preventDefault(); if (!saving) void submit() }}>
        <label className="mt-3 block font-bold">Confirmed unit cost ({currency})
          <input autoFocus required inputMode="decimal" value={cost} onChange={event => { setCost(event.target.value); setError('') }}
            className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-3 py-2" />
        </label>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        <div className="mt-4 flex gap-3"><button type="button" disabled={saving} onClick={onCancel} className="rounded-lg border px-3 py-2">Cancel</button>
          <button type="submit" disabled={saving} className="rounded-lg bg-[#e8994e] px-3 py-2 font-bold">{saving ? 'Saving…' : 'Save preferred supplier'}</button></div>
      </form>
    </section>
  </div>
}
