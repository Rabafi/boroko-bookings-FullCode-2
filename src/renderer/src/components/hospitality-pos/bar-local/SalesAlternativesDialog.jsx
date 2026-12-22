import { useEffect, useRef } from 'react'
import { centsToMoney } from './tenderMath.js'

// The browser dialog provides focus containment and Escape handling.
export default function SalesAlternativesDialog({ item, alternatives, currency, onClose, onSelect }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    const previous = document.activeElement
    element?.showModal()
    return () => {
      element?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  return <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); onClose() }}
    aria-label={`Alternatives for ${item.name}`}
    style={{ background: 'var(--bb-surface, white)', color: 'var(--bb-text, #24362c)', border: 0,
      borderRadius: 16, padding: 22, width: 'min(360px, 90vw)' }}>
    <h2 className="text-lg font-bold">Alternatives for {item.name}</h2>
    <p className="mt-2 text-sm">Available items with a similar type, unit and price.</p>
    {alternatives.length ? <ul className="my-4 grid gap-2">{alternatives.map(({ id, priceCents, item: alternative }) => alternative && <li key={id}>
      <button type="button" className="hpos-button w-full" style={{ minHeight: 44 }} onClick={() => onSelect(alternative)}>
        Add {alternative.name} · {currency} {centsToMoney(priceCents)}
      </button>
    </li>)}</ul> : <p>No verified alternatives are available.</p>}
    <button type="button" className="hpos-button mt-3" style={{ minHeight: 44 }} onClick={onClose}>Close</button>
  </dialog>
}
