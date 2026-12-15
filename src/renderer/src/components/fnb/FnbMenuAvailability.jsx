// @ts-check
import { useEffect, useMemo, useState } from 'react'
import { NavLink } from 'react-router'
import { useAccess } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import FnbRecipeEditor from './FnbRecipeEditor'

const PAGE_SIZE = 25

/**
 * @typedef {{id: string, name?: string|null, unit?: string|null, latest_unit_cost?: number|string|null, outlet_id?: string|null, is_active?: boolean|null}} InventoryRow
 * @typedef {Record<string, unknown> & {id?: string, name?: string|null, category?: string|null, price?: number|string|null, is_available?: boolean, stock_method?: string|null, inventory_item_id?: string|null, outlet_id?: string|null, _pending_sync?: boolean, _sync_state?: string|null}} MenuRow
 * @typedef {Record<string, unknown> & {id?: string, menu_item_id?: string|null, name?: string|null, serving_size?: number|string|null, ingredients?: unknown[]}} RecipeRow
 */

const numberOrZero = (/** @type {unknown} */ value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** @param {{ outletId?: string | null }} props */
export default function FnbMenuAvailability({ outletId }) {
  const access = useAccess()
  const canManageMenu = canAccessCapability(access, 'pos.menu_manage')
  const [items, setItems] = useState(/** @type {MenuRow[]} */ ([]))
  const [recipes, setRecipes] = useState(/** @type {RecipeRow[]} */ ([]))
  const [inventory, setInventory] = useState(/** @type {InventoryRow[]} */ ([]))
  const [readiness, setReadiness] = useState(/** @type {Map<string, string>} */ (new Map()))
  const [readinessUnavailable, setReadinessUnavailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyId, setBusyId] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [editingRecipeFor, setEditingRecipeFor] = useState('')

  const load = async () => {
    setLoading(true)
    setError('')
    setActionError('')
    try {
      const rows = await window.api?.pos?.getMenuItems?.()
      if (!Array.isArray(rows)) throw new Error('Menu items could not be loaded.')
      setItems(/** @type {MenuRow[]} */ (rows))
    } catch (e) {
      setItems([])
      setError(String(/** @type {{message?: unknown}} */ (e)?.message || 'Menu items could not be loaded. Retry when the connection is back.'))
    } finally {
      setLoading(false)
    }

    const [readinessResult, recipeResult, inventoryResult] = await Promise.allSettled([
      window.api?.pos?.getMenuStockReadiness?.(),
      window.api?.pos?.getRecipes?.(),
      window.api?.inventory?.getItems?.()
    ])

    if (readinessResult.status === 'fulfilled') {
      const readinessValue = /** @type {{success?: boolean, rows?: Array<{menu_item_id?: unknown, readiness?: unknown}>}|null|undefined} */ (readinessResult.value)
      if (readinessValue?.success === true) {
        const map = new Map()
        for (const row of readinessValue.rows || []) {
          const key = String(row?.menu_item_id || '')
          if (key) map.set(key, String(row?.readiness || ''))
        }
        setReadiness(map)
        setReadinessUnavailable(false)
      } else {
        setReadiness(new Map())
        setReadinessUnavailable(true)
      }
    } else {
      setReadiness(new Map())
      setReadinessUnavailable(true)
    }
    setRecipes(recipeResult.status === 'fulfilled' && Array.isArray(recipeResult.value) ? /** @type {RecipeRow[]} */ (recipeResult.value) : [])
    setInventory(inventoryResult.status === 'fulfilled' && Array.isArray(inventoryResult.value) ? /** @type {InventoryRow[]} */ (inventoryResult.value) : [])
  }

  useEffect(() => {
    let active = true
    setPage(1)
    setEditingRecipeFor('')
    const run = async () => {
      if (!active) return
      await load()
    }
    void run()
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outletId])

  const outletItems = useMemo(() => items.filter((row) => !row?.outlet_id || row.outlet_id === outletId), [items, outletId])

  const recipeByMenu = useMemo(() => {
    const map = new Map()
    for (const recipe of recipes) {
      const key = String(recipe?.menu_item_id || '')
      if (key) map.set(key, recipe)
    }
    return map
  }, [recipes])

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return outletItems
    return outletItems.filter((row) => `${row.name || ''} ${row.category || ''}`.toLowerCase().includes(term))
  }, [outletItems, query])

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount)
  const visible = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const inventoryById = useMemo(() => new Map(inventory.map((row) => [String(row.id), row])), [inventory])

  /** @param {MenuRow} row */
  const availabilityOf = (row) => row.available !== false && row.is_available !== false

  /** @param {MenuRow} row */
  const readinessOf = (row) => {
    const id = String(row.id || '')
    const fromServer = readiness.get(id)
    if (fromServer) return fromServer
    if (row.inventory_item_id) return 'direct'
    if (recipeByMenu.has(id)) return 'recipe'
    return ''
  }

  /** @param {MenuRow} row */
  const readinessView = (row) => {
    const id = String(row.id || '')
    if (row._pending_sync) return { ready: false, label: 'Waiting to sync', tone: 'amber' }
    if (readinessUnavailable) return { ready: false, label: 'Stock status needs a refresh', tone: 'amber' }
    const state = readinessOf(row)
    const recipe = recipeByMenu.get(id)
    if (state === 'conflict') return { ready: false, label: 'Stock item and recipe both linked', tone: 'red' }
    if (state === 'missing' || !state) return { ready: false, label: 'Link a stock item or recipe', tone: 'red' }
    if (!availabilityOf(row)) {
      return { ready: false, label: state === 'recipe' && !recipe ? 'Recipe needed' : 'Marked unavailable', tone: 'slate' }
    }
    return { ready: true, label: 'Ready to sell', tone: 'emerald' }
  }

  /** @param {MenuRow} row */
  const toggleAvailability = async (row) => {
    if (!canManageMenu || busyId) return
    const id = String(row.id || '')
    if (!id) return
    const state = readinessOf(row)
    if (state === 'recipe') {
      setActionError('A recipe item follows its recipe. Save or remove the recipe to change availability.')
      return
    }
    setBusyId(id)
    setActionError('')
    setNotice('')
    const next = !availabilityOf(row)
    try {
      const result = /** @type {{success?: boolean, error?: string}|null|undefined} */ (await window.api?.pos?.updateMenuItem?.(id, { partial: true, is_available: next }))
      if (result?.success !== true) {
        const message = String(result?.error || 'Could not update availability.')
        if (message.startsWith('Availability was saved, but catalog publication failed:')) {
          setItems((current) => current.map((entry) => String(entry.id) === id ? { ...entry, is_available: next } : entry))
          setActionError('Availability was saved, but the till catalogue did not update. Save the item again from its editor to republish.')
          return
        }
        throw new Error(message)
      }
      setItems((current) => current.map((entry) => String(entry.id) === id ? { ...entry, is_available: next } : entry))
      setNotice(next ? 'Item is available at this outlet.' : 'Item is unavailable at this outlet.')
    } catch (e) {
      setActionError(String(/** @type {{message?: unknown}} */ (e)?.message || 'Could not update availability.'))
    } finally {
      setBusyId('')
    }
  }

  const outletParam = outletId ? `outlet=${encodeURIComponent(outletId)}` : ''
  const menuBase = `/food-beverage/menu${outletId ? `?${outletParam}` : ''}`
  const addItemHref = `${menuBase}${outletId ? '&' : '?'}addItem=1`
  const editorBase = `/pos?tab=menu&from=food-beverage${outletId ? `&${outletParam}` : ''}`

  const readyCount = outletItems.filter((row) => readinessView(row).ready).length
  const needsSetupCount = outletItems.filter((row) => {
    const view = readinessView(row)
    return !view.ready && view.label !== 'Marked unavailable' && view.label !== 'Waiting to sync'
  }).length

  return (
    <section aria-label="Menu" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Menu</h2>
          <p className="mt-1 text-xs text-slate-500">Selected outlet menu. Ready to sell means the item is available here and its stock setup is complete.</p>
          {!loading && !error && outletId && (
            <p className="mt-1 text-xs font-semibold text-slate-600">{readyCount} ready · {needsSetupCount} need setup · {outletItems.length} total</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {canManageMenu && outletId && <NavLink to={addItemHref} className="bb-btn-primary inline-flex min-h-[40px] items-center gap-2">Add item</NavLink>}
          <button type="button" onClick={() => { setNotice(''); void load() }} disabled={loading} className="bb-btn-outline inline-flex min-h-[40px] items-center gap-2">{loading ? 'Refreshing…' : 'Refresh'}</button>
          {canManageMenu && <NavLink to={editorBase} className="bb-btn-outline inline-flex min-h-[40px] items-center gap-2">Open full menu editor</NavLink>}
        </div>
      </div>

      {outletId && (
        <label className="mt-4 grid max-w-md gap-1 text-xs font-semibold text-slate-600">Search this outlet
          <input className="input min-h-[40px]" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1) }} placeholder="Name or category" />
        </label>
      )}

      {error && (
        <div role="alert" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
          {error}
          <button type="button" onClick={() => void load()} className="ml-2 underline">Retry</button>
        </div>
      )}
      {actionError && <p role="alert" className="mt-3 text-xs font-semibold text-amber-900">{actionError}</p>}
      {notice && <p role="status" className="mt-3 text-xs font-semibold text-emerald-800">{notice}</p>}

      {loading ? (
        <p className="mt-4 text-sm text-slate-500">Loading menu items…</p>
      ) : error ? null : !outletId ? (
        <p className="mt-4 text-sm text-slate-500">Select an outlet to view its menu.</p>
      ) : outletItems.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">This outlet has no menu items yet. Add the first item to start selling.</p>
      ) : filtered.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">No item matches “{query.trim()}”.</p>
      ) : (
        <>
          <ul className="mt-4 divide-y divide-slate-100">
            {visible.map((row) => {
              const id = String(row.id || '')
              const view = readinessView(row)
              const recipe = recipeByMenu.get(id)
              const stock = row.inventory_item_id ? inventoryById.get(String(row.inventory_item_id)) : null
              const recipeCost = recipe
                ? (/** @type {Record<string, unknown>[]} */ (Array.isArray(recipe.ingredients) ? recipe.ingredients : [])).reduce((sum, raw) => {
                    const ing = /** @type {Record<string, unknown>} */ (raw || {})
                    const unitCost = numberOrZero(ing.recipe_unit_cost ?? ing.latest_unit_cost)
                    const qty = numberOrZero(ing.quantity)
                    const waste = Math.max(0, numberOrZero(ing.waste_percent))
                    return sum + qty * unitCost * (1 + waste / 100)
                  }, 0) / Math.max(1, numberOrZero(recipe.serving_size) || 1)
                : null
              return (
                <li key={id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{String(row.name || row.item_name || 'Item')}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {String(row.category || 'Other')} · {Number(row.price || 0).toFixed(2)}
                        {row.stock_method === 'direct' && stock ? ` · ${String(stock.name)} (${Number(stock.latest_unit_cost || 0) > 0 ? `${Number(stock.latest_unit_cost).toFixed(2)} per ${stock.unit || 'unit'}` : 'no unit cost'})` : ''}
                        {row.stock_method === 'recipe' && recipe ? ` · portion cost ${recipeCost && recipeCost > 0 ? recipeCost.toFixed(4) : 'unknown'}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex min-h-[24px] items-center rounded-full px-2 text-xs font-bold ${
                        view.tone === 'emerald' ? 'bg-emerald-100 text-emerald-800'
                          : view.tone === 'red' ? 'bg-red-100 text-red-800'
                            : view.tone === 'amber' ? 'bg-amber-100 text-amber-900'
                              : 'bg-slate-200 text-slate-600'
                      }`}>{view.label}</span>
                      {canManageMenu && (
                        <>
                          <button
                            type="button"
                            onClick={() => void toggleAvailability(row)}
                            disabled={Boolean(busyId) || readinessOf(row) === 'recipe' || row._pending_sync === true}
                            title={readinessOf(row) === 'recipe' ? 'Recipe items follow their recipe availability.' : undefined}
                            className="bb-btn-outline min-h-[32px] px-3 text-xs"
                          >
                            {availabilityOf(row) ? 'Set unavailable' : 'Set available'}
                          </button>
                          <NavLink to={`${menuBase}${outletId ? '&' : '?'}edit=${encodeURIComponent(id)}`} className="bb-btn-outline min-h-[32px] px-3 text-xs">Edit</NavLink>
                          <button type="button" onClick={() => setEditingRecipeFor((current) => current === id ? '' : id)} className="bb-btn-outline min-h-[32px] px-3 text-xs">{recipe ? 'Recipe' : 'Add recipe'}</button>
                        </>
                      )}
                    </div>
                  </div>
                  {canManageMenu && editingRecipeFor === id && (
                    <FnbRecipeEditor
                      item={row}
                      recipe={recipe || null}
                      inventory={inventory}
                      onClose={() => setEditingRecipeFor('')}
                      onSaved={() => { setEditingRecipeFor(''); void load() }}
                    />
                  )}
                </li>
              )
            })}
          </ul>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length}</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={safePage <= 1} className="bb-btn-outline min-h-[34px] px-3 text-xs">Previous</button>
              <button type="button" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={safePage >= pageCount} className="bb-btn-outline min-h-[34px] px-3 text-xs">Next</button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
