// @ts-check
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useAccess } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'

// Kept in step with public.restaurant_menu_category_requires_recipe. A category
// on this list is forced to recipe stock on the server, so the form must not
// pretend a direct or untracked choice is available for it.
const RECIPE_REQUIRED_CATEGORIES = ['breakfast', 'starters', 'mains', 'sides', 'desserts', 'cocktails', 'food']
const CATEGORY_CHOICES = ['Breakfast', 'Starters', 'Mains', 'Sides', 'Desserts', 'Drinks', 'Cocktails', 'Other']

/** @param {string} category */
function categoryRequiresRecipe(category) {
  return RECIPE_REQUIRED_CATEGORIES.includes(String(category || '').trim().toLowerCase())
}

function newOperationKey() {
  const cryptoApi = /** @type {{randomUUID?: () => string}} */ (globalThis.crypto)
  if (typeof cryptoApi?.randomUUID === 'function') return `lodge-menu-${cryptoApi.randomUUID()}`
  return `lodge-menu-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * @typedef {{id: string, name: string, unit?: string|null, latest_unit_cost?: number|string|null, outlet_id?: string|null, is_active?: boolean|null}} InventoryRow
 * @typedef {Record<string, unknown> & {id?: string, name?: string, category?: string|null, price?: number|string|null, is_available?: boolean, barcode?: string|null, stock_method?: string|null, inventory_item_id?: string|null, depletion_qty?: number|string|null, outlet_id?: string|null, dietary_flags?: unknown, prep_time_minutes?: number|string|null, is_popular?: boolean}} MenuItemRow
 */

/** @param {{ outletId?: string | null, editItemId?: string | null }} props */
export default function FnbAddItem({ outletId, editItemId = null }) {
  const navigate = useNavigate()
  const access = useAccess()
  const canManageMenu = canAccessCapability(access, 'pos.menu_manage')
  const isEdit = Boolean(editItemId)
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [category, setCategory] = useState('Other')
  const [available, setAvailable] = useState(true)
  const [stockMethod, setStockMethod] = useState('recipe')
  const [stockItemId, setStockItemId] = useState('')
  const [depletionQty, setDepletionQty] = useState('1')
  const [barcode, setBarcode] = useState('')
  const [prepTime, setPrepTime] = useState('0')
  const [popular, setPopular] = useState(false)
  const [outletName, setOutletName] = useState('')
  const [inventory, setInventory] = useState(/** @type {InventoryRow[]} */ ([]))
  const [inventoryError, setInventoryError] = useState(false)
  const [loadingItem, setLoadingItem] = useState(isEdit)
  const [itemMissing, setItemMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [alreadySaved, setAlreadySaved] = useState(false)
  const submitting = useRef(false)
  // One key per form instance. Retrying the same submission reuses it, so the
  // server returns the original save instead of creating a second item.
  const operationKey = useRef(newOperationKey())
  const submittedPayload = useRef(/** @type {Record<string, unknown> | null} */ (null))

  const requiresRecipe = categoryRequiresRecipe(category)

  useEffect(() => {
    if (!canManageMenu || !outletId) return
    let active = true
    const load = async () => {
      try {
        const rows = await window.api?.outlets?.getAll?.()
        const match = (Array.isArray(rows) ? rows : []).find((row) => String(/** @type {{id?: unknown}} */ (row)?.id) === String(outletId))
        if (active) setOutletName(String(/** @type {{name?: unknown}} */ (match)?.name || ''))
      } catch {
        if (active) setOutletName('')
      }
    }
    void load()
    return () => { active = false }
  }, [canManageMenu, outletId])

  useEffect(() => {
    if (!canManageMenu || !outletId) return
    let active = true
    setInventoryError(false)
    const load = async () => {
      try {
        const response = await window.api?.inventory?.getItems?.()
        if (!Array.isArray(response)) throw new Error('Inventory unavailable')
        if (active) setInventory(/** @type {InventoryRow[]} */ (response))
      } catch {
        if (active) setInventoryError(true)
      }
    }
    void load()
    return () => { active = false }
  }, [canManageMenu, outletId])

  useEffect(() => {
    if (!canManageMenu || !isEdit || !editItemId) return
    let active = true
    setLoadingItem(true)
    setItemMissing(false)
    const load = async () => {
      try {
        const rows = await window.api?.pos?.getMenuItems?.()
        const row = /** @type {MenuItemRow|undefined} */ (
          (Array.isArray(rows) ? rows : []).find((item) => String(/** @type {{id?: unknown}} */ (item)?.id) === String(editItemId))
        )
        if (!row) {
          if (active) setItemMissing(true)
          return
        }
        if (row.outlet_id && row.outlet_id !== outletId) {
          // A direct link must not move another outlet's item into this one.
          if (active) setItemMissing(true)
          return
        }
        if (!active) return
        setName(String(row.name || ''))
        setPrice(row.price != null ? String(row.price) : '')
        setCategory(String(row.category || 'Other'))
        setAvailable(row.is_available !== false)
        setStockMethod(String(row.stock_method || (row.inventory_item_id ? 'direct' : 'recipe')))
        setStockItemId(String(row.inventory_item_id || ''))
        setDepletionQty(row.depletion_qty != null ? String(row.depletion_qty) : '1')
        setBarcode(String(row.barcode || ''))
        setPrepTime(row.prep_time_minutes != null ? String(row.prep_time_minutes) : '0')
        setPopular(row.is_popular === true)
      } catch (e) {
        if (active) setError(String(/** @type {{message?: unknown}} */ (e)?.message || 'Could not load the item.'))
      } finally {
        if (active) setLoadingItem(false)
      }
    }
    void load()
    return () => { active = false }
  }, [canManageMenu, isEdit, editItemId])

  const outletInventory = inventory.filter((item) =>
    item.is_active !== false && (!item.outlet_id || item.outlet_id === outletId)
  )
  const selectedStock = outletInventory.find((item) => item.id === stockItemId) || null

  const backToMenu = () => navigate(outletId ? `/food-beverage/menu?outlet=${encodeURIComponent(outletId)}` : '/food-beverage/menu')

  if (!canManageMenu) {
    return <section className="rounded-2xl border border-slate-200 bg-white p-4">Menu management permission required.</section>
  }

  /** @param {unknown} message @returns {boolean} */
  const isPublicationFailure = (message) => String(message || '').startsWith('Menu item was saved, but catalog publication failed:')

  /** @param {Record<string, unknown>} payload */
  const submit = async (payload) => {
    if (submitting.current) return
    submitting.current = true
    setSaving(true)
    setError('')
    submittedPayload.current = payload
    try {
      const res = isEdit && editItemId
        ? /** @type {{success?: boolean, error?: string}|null|undefined} */ (await window.api?.pos?.updateMenuItem?.(editItemId, payload))
        : /** @type {{success?: boolean, error?: string}|null|undefined} */ (await window.api?.pos?.createMenuItem?.(payload))
      if (res?.success !== true) {
        const message = res?.error || 'Could not save item.'
        if (isPublicationFailure(message)) {
          setAlreadySaved(true)
          setError('The item was saved, but the till catalogue did not update. Retry the till update below. Do not add the item again.')
          return
        }
        throw new Error(message)
      }
      backToMenu()
    } catch (err) {
      const message = String(/** @type {{message?: unknown}} */ (err)?.message || 'Could not save item.')
      if (isPublicationFailure(message)) {
        setAlreadySaved(true)
        setError('The item was saved, but the till catalogue did not update. Retry the till update below. Do not add the item again.')
        return
      }
      setError(message)
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  /** @param {import('react').FormEvent} e */
  const onSubmit = async (e) => {
    e.preventDefault()
    if (submitting.current || alreadySaved) return
    const sellingPrice = Number(price)
    if (!outletId) {
      setError('Choose an outlet in the header before saving an item.')
      return
    }
    if (!name.trim() || !price.trim() || !Number.isFinite(sellingPrice) || sellingPrice < 0) {
      setError('Enter an item name and a valid selling price.')
      return
    }
    const method = requiresRecipe ? 'recipe' : stockMethod
    if (method === 'direct' && !outletInventory.some((item) => item.id === stockItemId)) {
      setError('Choose an inventory item for this outlet.')
      return
    }
    const data = {
      name: name.trim(),
      price: sellingPrice,
      category: category.trim() || 'Other',
      is_available: method === 'recipe' ? false : available,
      stock_method: method,
      inventory_item_id: method === 'direct' ? stockItemId : null,
      depletion_qty: method === 'direct' ? Number(depletionQty) || 1 : null,
      barcode: barcode.trim() || null,
      prep_time_minutes: Number(prepTime) || 0,
      is_popular: popular,
      outlet_id: outletId,
      ...(isEdit ? {} : { operation_key: operationKey.current })
    }
    await submit(data)
  }

  // A lost response is recovered by re-sending the exact recorded payload with
  // the same operation key. The server returns the original save, then this
  // path retries catalogue publication.
  const retryPublication = async () => {
    const payload = submittedPayload.current
    if (!payload) {
      backToMenu()
      return
    }
    setAlreadySaved(false)
    await submit(payload)
  }

  if (loadingItem) {
    return <section className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Loading item…</section>
  }
  if (itemMissing) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <p className="text-sm font-semibold text-slate-900">This item is no longer in the current outlet menu.</p>
        <button type="button" onClick={backToMenu} className="bb-btn-outline mt-3 inline-flex min-h-[40px] items-center gap-2">← Back to menu</button>
      </section>
    )
  }

  return (
    <section aria-label={isEdit ? 'Edit item' : 'Add item'} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={backToMenu} className="bb-btn-outline inline-flex min-h-[40px] items-center gap-2">← Back to menu</button>
        {outletId && <span className="text-xs font-semibold text-slate-500">Outlet: {outletName || outletId}</span>}
      </div>
      <h2 className="text-base font-bold text-slate-900">{isEdit ? 'Edit item' : 'Add item'}</h2>
      <p className="mt-1 text-xs text-slate-500">Name, selling price, category and outlet are enough to start. Stock tracking decides whether the item can be sold.</p>
      <form onSubmit={onSubmit} className="mt-4 grid gap-3">
        <label className="grid gap-1 text-xs font-semibold text-slate-600">Name
          <input className="input min-h-[44px]" value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs font-semibold text-slate-600">Selling price
            <input className="input min-h-[44px]" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required />
          </label>
          <label className="grid gap-1 text-xs font-semibold text-slate-600">Category
            <select className="input min-h-[44px]" value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORY_CHOICES.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              {!CATEGORY_CHOICES.includes(category) && <option value={category}>{category}</option>}
            </select>
          </label>
        </div>
        <div className="grid gap-1 text-xs font-semibold text-slate-600">Outlet
          <span className="min-h-[44px] rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-800">
            {outletId ? (outletName || outletId) : 'Choose an outlet in the header'}
          </span>
        </div>
        <label className="grid gap-1 text-xs font-semibold text-slate-600">Stock tracking
          <select className="input min-h-[44px]" value={requiresRecipe ? 'recipe' : stockMethod} onChange={(e) => setStockMethod(e.target.value)} disabled={requiresRecipe}>
            <option value="direct">Existing inventory item</option>
            <option value="recipe">Recipe ingredients</option>
            <option value="non_stock">No stock tracking</option>
          </select>
        </label>
        {requiresRecipe && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
            {category} items must use a recipe. Save the item, then add ingredients under Menu → Recipe. The item stays unavailable until the recipe is complete.
          </p>
        )}
        {!requiresRecipe && stockMethod === 'recipe' && <p className="text-xs text-slate-600">Save the item, then add ingredients under Menu → Recipe. The item stays unavailable until the recipe is complete.</p>}
        {!requiresRecipe && stockMethod === 'non_stock' && <p className="text-xs text-slate-600">No stock movement is recorded for this item. Use it only for services or products you deliberately do not track.</p>}
        {!requiresRecipe && stockMethod === 'direct' && (
          <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <label className="grid gap-1 text-xs font-semibold text-slate-600">Inventory item
              <select className="input min-h-[44px]" value={stockItemId} onChange={(e) => setStockItemId(e.target.value)} required>
                <option value="">Choose an item</option>
                {outletInventory.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}{item.unit ? ` · ${item.unit}` : ''}{Number(item.latest_unit_cost || 0) > 0 ? ` · cost ${Number(item.latest_unit_cost).toFixed(2)}` : ''}
                  </option>
                ))}
              </select>
            </label>
            {selectedStock && (
              <p className="text-xs text-slate-600">
                Unit cost: {Number(selectedStock.latest_unit_cost || 0) > 0 ? Number(selectedStock.latest_unit_cost).toFixed(4) : 'not recorded'} per {selectedStock.unit || 'unit'}. Each sale depletes the quantity below.
              </p>
            )}
            <label className="grid gap-1 text-xs font-semibold text-slate-600">Quantity used per sale
              <input className="input min-h-[44px]" inputMode="decimal" value={depletionQty} onChange={(e) => setDepletionQty(e.target.value)} />
            </label>
          </div>
        )}
        {!requiresRecipe && stockMethod === 'direct' && inventoryError && <p role="alert" className="text-xs text-amber-900">Inventory could not be loaded. Reopen the form to retry.</p>}
        <label className={`flex items-center gap-2 text-sm font-semibold ${requiresRecipe ? 'text-slate-400' : 'text-slate-700'}`}>
          <input type="checkbox" checked={requiresRecipe ? false : available} onChange={(e) => setAvailable(e.target.checked)} disabled={requiresRecipe} /> Available
        </label>
        {requiresRecipe && <p className="text-xs text-slate-500">A recipe item becomes available when its recipe is saved.</p>}
        {error && <p role="alert" className="text-xs font-semibold text-amber-900">{error}</p>}
        {alreadySaved ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={retryPublication} disabled={saving} className="bb-btn-primary inline-flex min-h-[44px] items-center justify-center gap-2">{saving ? 'Retrying…' : 'Retry till update'}</button>
            <button type="button" onClick={backToMenu} className="bb-btn-outline inline-flex min-h-[44px] items-center justify-center gap-2">Back to menu</button>
          </div>
        ) : (
          <button type="submit" disabled={saving || !outletId} className="bb-btn-primary inline-flex min-h-[44px] items-center justify-center gap-2">{saving ? 'Saving…' : (isEdit ? 'Save changes' : 'Save item')}</button>
        )}
        <details className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <summary className="cursor-pointer text-xs font-bold uppercase tracking-wide text-slate-600">More details</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-semibold text-slate-600">Barcode
              <input className="input min-h-[44px]" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-600">Prep time (minutes)
              <input className="input min-h-[44px]" inputMode="numeric" value={prepTime} onChange={(e) => setPrepTime(e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 sm:col-span-2">
              <input type="checkbox" checked={popular} onChange={(e) => setPopular(e.target.checked)} /> Mark as popular
            </label>
          </div>
        </details>
      </form>
    </section>
  )
}
