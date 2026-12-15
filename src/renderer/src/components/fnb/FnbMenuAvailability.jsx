// @ts-check
import { useEffect, useState } from 'react'
import { NavLink } from 'react-router'

/** @param {{ outletId?: string | null }} props */
export default function FnbMenuAvailability({ outletId }) {
  const [items, setItems] = useState(/** @type {unknown[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const rows = await window.api?.pos?.getMenuItems?.()
      setItems(Array.isArray(rows) ? rows : [])
    } catch (e) {
      const errView = /** @type {{message?: unknown} | null | undefined} */ (e)
      setError(String(errView?.message || 'Menu items could not be loaded.'))
      setItems([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [outletId])

  const editorLink = outletId ? `/food-beverage/menu?tab=menu&outlet=${encodeURIComponent(outletId)}` : '/food-beverage/menu?tab=menu'

  return (
    <section aria-label="Menu availability" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900">Menu availability</h2>
          <p className="text-xs text-slate-500">Item status for the selected outlet. Open the canonical menu to change availability.</p>
        </div>
        <NavLink to={editorLink} className="bb-btn-primary inline-flex min-h-[40px] items-center gap-2">Open menu editor</NavLink>
      </div>
      {error && <p role="alert" className="mt-3 text-xs font-semibold text-amber-900">{error}</p>}
      {loading ? (
        <p className="mt-4 text-sm text-slate-500">Loading menu items…</p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">No menu items found for this outlet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-slate-100">
          {items.slice(0, 80).map((item) => {
            const row = /** @type {Record<string, unknown>} */ (item || {})
            const available = row.available !== false && row.is_available !== false
            return (
              <li key={String(row.id)} className="flex items-center justify-between gap-3 py-2">
                <span className="text-sm font-semibold text-slate-900">{String(row.name || row.item_name || 'Item')}</span>
                <span className={`inline-flex min-h-[24px] items-center rounded-full px-2 text-xs font-bold ${available ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                  {available ? 'Available' : 'Unavailable'}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}