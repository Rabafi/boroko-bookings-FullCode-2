import { useEffect, useRef, useState } from 'react'
import { centsToMoney } from './tenderMath.js'

// A price check requests the same read-only quote as Till. It never changes
// the basket or reserves stock. Required modifiers may prevent a quote.
export default function PriceCheckDialog({ item, api, stockLabel, currency, onClose }) {
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const closeRef = useRef(null)
  useEffect(() => {
    let active = true
    Promise.resolve().then(() => api.quoteSale({ items: [{
      menu_item_id: item.id, quantity: 1, modifiers: []
    }] })).then((quote) => {
      if (!active) return
      if (quote?.complete !== true || !Number.isSafeInteger(quote.data?.totalCents)
        || quote.data.totalCents < 0 || !Number.isFinite(Date.parse(quote.as_of))) throw new Error('The current price could not be verified.')
      setResult({ total: quote.data.totalCents, asOf: quote.as_of })
    }).catch((failure) => {
      if (active) setError(failure?.message || 'The current price could not be verified.')
    })
    const previous = document.activeElement
    closeRef.current?.focus()
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      if (event.key === 'Tab') { event.preventDefault(); closeRef.current?.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      active = false
      window.removeEventListener('keydown', onKey)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [api, item, onClose])
  return <div style={{ position: 'fixed', inset: 0, zIndex: 1600, display: 'grid', placeItems: 'center', background: '#0007' }}>
    <section role="dialog" aria-modal="true" aria-label={`Price check for ${item.name}`}
      style={{ background: 'var(--bb-surface, white)', color: 'var(--bb-text, #24362c)', borderRadius: 16, padding: 22, width: 'min(360px, 90vw)' }}>
      <h2>Price check · {item.name}</h2>
      {item.template_pack_size && <p>Pack size · {item.template_pack_size}</p>}
      <p>{stockLabel}</p>
      <div role="status">{error ? `Price unavailable. ${error}` : result
        ? <><strong>Quoted total · {currency || ''} {centsToMoney(result.total)}</strong><p>Checked {new Date(result.asOf).toLocaleString()}</p></>
        : 'Checking the local price…'}</div>
      <p>The basket is unchanged. Stock has not been reserved.</p>
      <button ref={closeRef} type="button" onClick={onClose}>Close price check</button>
    </section>
  </div>
}
