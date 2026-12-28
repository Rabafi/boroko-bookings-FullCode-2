import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'

export default function LocalReplenishmentReview({ review, onClose }) {
  const heading = useRef(null)
  const navigate = useNavigate()
  useEffect(() => { heading.current?.focus() }, [])
  return <section className="mt-4 rounded-2xl border border-[#d9b59e] bg-[#fffaf7] p-5 text-[#35242c]" aria-label="Planned purchase draft preview">
    <h2 ref={heading} tabIndex={-1} className="text-lg font-black">Review planned purchase draft</h2>
    <p className="mt-1 text-sm">{review.supplierName} · Inbound reviewed through {review.needDate} · Stock revision {review.watermark}</p>
    <p className="mt-2 text-sm font-semibold">Preview only. No purchase order has been created, sent or received.</p>
    <ul className="mt-3 divide-y divide-[#ecdfdc]">
      {review.lines.map(line => <li key={line.productId} className="py-3 text-sm">
        <strong>{line.name} · {line.quantity} {line.unit} ({line.packs} packs)</strong>
        <p>Target {line.target} − usable {line.usable} − dated inbound {line.inbound} = gap {line.gap} {line.unit}.</p>
        <p>Pack {line.pack} {line.unit} · surplus {line.surplus} {line.unit} · unit cost {line.unitCost} · {line.reason}.</p>
        {line.expiry.map(lot => <p key={lot.lotId} className="text-amber-800">Lot {lot.lotId}: {lot.quantity ?? 'Unknown quantity'} {line.unit} expires {lot.expiresOn}. Review expiry risk.</p>)}
      </li>)}
    </ul>
    <p className="mt-2 text-sm">Review the source stock and purchasing records before ordering. This preview is not a saved draft.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" onClick={() => navigate('/hpos/stock')} className="underline">Review stock</button>
      <button type="button" onClick={() => navigate('/restaurant/purchasing')} className="underline">Review purchasing</button>
    </div>
    <button type="button" className="mt-3 rounded-lg border border-[#d9b59e] px-3 py-2 font-semibold" onClick={onClose}>Close preview</button>
  </section>
}
