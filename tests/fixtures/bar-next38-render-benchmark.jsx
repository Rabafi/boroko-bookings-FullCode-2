// Isolated presentation fixture. No authority, payment, or inventory writes.
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ProductCard } from 'virtual:bar-terminal-card'
import { createBarcodeScannerDecoder } from '../../src/shared/barcodeScanner.js'
import { buildProductSearchIndex, filterIndexedProducts, lookupBarcode } from '../../src/renderer/src/components/hospitality-pos/bar-local/productSearchIndex.js'
import { parseQuickQuantity, createBasketInverse } from '../../src/renderer/src/components/hospitality-pos/bar-local/basketEdits.js'

const products = Array.from({ length: 5000 }, (_, i) => ({
  id: `synthetic-${i}`, name: `Synthetic drink ${i}`, category: 'Drinks',
  barcode: String(10000000 + i), price: 5, available: true
}))
const index = buildProductSearchIndex(products)
const decoder = createBarcodeScannerDecoder()
const options = { category: 'All', favouriteIdSet: new Set(), favouritesCategory: 'Favourites',
  topSellersCategory: 'Top Sellers', topSellerPopularity: 10 }
const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

function Fixture() {
  const [query, setQuery] = useState('')
  const [cart, setCart] = useState([])
  const [revision, setRevision] = useState(0)
  const pending = useRef(null), cartRef = useRef([])
  const matched = useMemo(() => filterIndexedProducts(index, { ...options, query }), [query])
  function add(item) {
    if (parseQuickQuantity(1) === null) throw Error('Invalid fixture quantity')
    const previous = cartRef.current
    const next = previous.some(line => line.id === item.id)
      ? previous.map(line => line.id === item.id ? { ...line, quantity: line.quantity + 1 } : line)
      : [...previous, { id: item.id, quantity: 1 }]
    createBasketInverse(previous, next, 'Synthetic add')
    cartRef.current = next
    setCart(next)
    setRevision(n => n + 1)
  }
  useLayoutEffect(() => {
    function scan(event) {
      const outcome = decoder.consumeKey(event)
      if (outcome.type !== 'completed') return
      const hits = outcome.result.success && lookupBarcode(index, outcome.result.barcode)
      if (!hits || hits.length !== 1) throw Error('Invalid synthetic scan')
      add(hits[0])
    }
    window.addEventListener('keydown', scan)
    window.__barBench = {
      ready: false,
      run(kind, iteration) {
        if (pending.current) throw Error('Overlapping samples')
        return new Promise((resolve, reject) => {
          const before = cartRef.current.reduce((n, line) => n + line.quantity, 0)
          pending.current = { start: performance.now(), resolve, reject, kind, before }
          if (kind === 'scan') {
            for (const key of '10000000') window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          } else if (kind === 'line-add') {
            document.querySelector('[data-card="synthetic-0"] button[aria-label^="Add "]').click()
          } else if (kind === 'lookup') {
            const input = document.querySelector('#search')
            const value = iteration % 2 ? 'drink 2' : 'drink 1'
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
            input.dispatchEvent(new Event('input', { bubbles: true }))
          } else throw Error('Unknown sample')
        })
      }
    }
    frame().then(() => { window.__barBench.ready = true })
    return () => window.removeEventListener('keydown', scan)
  }, [])
  useLayoutEffect(() => {
    const measurement = pending.current
    if (!measurement) return
    const committedMs = performance.now() - measurement.start
    frame().then(() => {
      const quantity = cartRef.current.reduce((n, line) => n + line.quantity, 0)
      const displayedQuantity = Number(document.querySelector('[data-basket-quantity]')?.dataset.basketQuantity)
      const search = document.querySelector('#search')?.value
      const firstCard = document.querySelector('[data-card]')?.dataset.card
      const expectedFirst = search === 'drink 1' ? 'synthetic-1' : search === 'drink 2' ? 'synthetic-2' : null
      if (measurement.kind !== 'lookup' && (quantity !== measurement.before + 1 || displayedQuantity !== quantity)) measurement.reject(Error('Basket did not update'))
      else if (measurement.kind === 'lookup' && (!expectedFirst || firstCard !== expectedFirst)) measurement.reject(Error('Search results did not update'))
      else measurement.resolve({ committedMs, frameMs: performance.now() - measurement.start })
      pending.current = null
    })
  }, [revision, query, cart])
  return <main style={{ fontFamily: 'Arial', padding: 12 }}>
    <label>Search <input id="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div>Matches {matched.length} · Basket <span data-basket-quantity={cart.reduce((n, line) => n + line.quantity, 0)}>{cart.reduce((n, line) => n + line.quantity, 0)}</span></div>
    <section style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
      {matched.slice(0, 24).map(item => <div key={item.id} data-card={item.id}>
        <ProductCard item={item} onAdd={add} inBasketQty={cart.find(line => line.id === item.id)?.quantity || 0} />
      </div>)}
    </section>
  </main>
}
createRoot(document.getElementById('root')).render(<Fixture />)
