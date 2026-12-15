// @ts-check
import { useMemo, useState } from 'react'

/**
 * @typedef {{id: string, name?: string|null, unit?: string|null, latest_unit_cost?: number|string|null, outlet_id?: string|null, is_active?: boolean|null}} RecipeInventoryRow
 * @typedef {{id?: string, inventory_item_id: string, quantity: string, waste_percent: string}} IngredientDraft
 * @typedef {Record<string, unknown> & {id?: string, name?: string|null, serving_size?: number|string|null, ingredients?: unknown[]}} RecipeRow
 * @typedef {Record<string, unknown> & {id?: string, name?: string|null}} MenuItemRow
 */

const numberOrZero = (/** @type {unknown} */ value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * @param {{ item: MenuItemRow, recipe: RecipeRow | null, inventory: RecipeInventoryRow[], onSaved: () => void, onClose: () => void }} props
 */
export default function FnbRecipeEditor({ item, recipe, inventory, onSaved, onClose }) {
  const initialIngredients = useMemo(() => {
    const rows = Array.isArray(recipe?.ingredients) ? recipe.ingredients : []
    return rows.map((raw) => {
      const row = /** @type {Record<string, unknown>} */ (raw || {})
      return {
        id: row.id ? String(row.id) : undefined,
        inventory_item_id: String(row.inventory_item_id || ''),
        quantity: row.quantity != null ? String(row.quantity) : '1',
        waste_percent: row.waste_percent != null ? String(row.waste_percent) : '0'
      }
    })
  }, [recipe])

  const [name, setName] = useState(String(recipe?.name || `${item.name || 'Item'} recipe`))
  const [servingSize, setServingSize] = useState(recipe?.serving_size != null ? String(recipe.serving_size) : '1')
  const [rows, setRows] = useState(/** @type {IngredientDraft[]} */ (
    initialIngredients.length ? initialIngredients : [{ inventory_item_id: '', quantity: '1', waste_percent: '0' }]
  ))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const eligibleInventory = inventory.filter((row) => row.is_active !== false)

  const costing = useMemo(() => {
    const total = rows.reduce((sum, row) => {
      const inv = eligibleInventory.find((entry) => entry.id === row.inventory_item_id)
      if (!inv) return sum
      const unitCost = numberOrZero(inv.latest_unit_cost)
      const quantity = numberOrZero(row.quantity)
      const waste = Math.max(0, numberOrZero(row.waste_percent))
      return sum + quantity * unitCost * (1 + waste / 100)
    }, 0)
    const portions = Math.max(0, numberOrZero(servingSize)) || 1
    return { total, portion: total / portions, known: rows.some((row) => {
      const inv = eligibleInventory.find((entry) => entry.id === row.inventory_item_id)
      return inv && numberOrZero(inv.latest_unit_cost) > 0
    }) }
  }, [rows, eligibleInventory, servingSize])

  /** @param {number} index @param {Partial<IngredientDraft>} patch */
  const updateRow = (index, patch) => {
    setRows((current) => current.map((row, position) => position === index ? { ...row, ...patch } : row))
  }

  const save = async () => {
    if (saving) return
    const ingredients = rows
      .map((row, index) => {
        const inv = eligibleInventory.find((entry) => entry.id === row.inventory_item_id)
        if (!inv || numberOrZero(row.quantity) <= 0) return null
        return {
          ...(row.id ? { id: row.id } : {}),
          inventory_item_id: inv.id,
          quantity: numberOrZero(row.quantity),
          unit: String(inv.unit || 'each'),
          waste_percent: Math.max(0, numberOrZero(row.waste_percent)),
          sort_order: index
        }
      })
      .filter(Boolean)
    if (ingredients.length === 0) {
      setError('Add at least one ingredient with a stock item and a positive quantity.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = /** @type {{success?: boolean, error?: string}|null|undefined} */ (await window.api?.pos?.saveRecipe?.({
        ...(recipe?.id ? { id: String(recipe.id) } : {}),
        menu_item_id: String(item.id || ''),
        name: name.trim() || `${item.name || 'Item'} recipe`,
        serving_size: Math.max(0, numberOrZero(servingSize)) || 1,
        version: Number(recipe?.version || 1),
        active: true,
        ingredients
      }))
      if (result?.success !== true) throw new Error(result?.error || 'Could not save the recipe.')
      setNotice('Recipe saved. The item is available for sale at this outlet.')
      onSaved()
    } catch (e) {
      setError(String(/** @type {{message?: unknown}} */ (e)?.message || 'Could not save the recipe.'))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!recipe?.id || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = /** @type {{success?: boolean, error?: string}|null|undefined} */ (await window.api?.pos?.deleteRecipe?.(String(recipe.id)))
      if (result?.success !== true) throw new Error(result?.error || 'Could not remove the recipe.')
      setNotice('Recipe removed. The item is unavailable until a recipe is saved again.')
      onSaved()
    } catch (e) {
      setError(String(/** @type {{message?: unknown}} */ (e)?.message || 'Could not remove the recipe.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-slate-900">Recipe for {String(item.name || 'item')}</h4>
        <button type="button" onClick={onClose} className="bb-btn-outline min-h-[36px] px-3 text-xs">Close</button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs font-semibold text-slate-600">Recipe name
          <input className="input min-h-[40px]" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-600">Yield (portions)
          <input className="input min-h-[40px]" inputMode="decimal" value={servingSize} onChange={(e) => setServingSize(e.target.value)} />
        </label>
      </div>
      <div className="mt-3 grid gap-2">
        {rows.map((row, index) => {
          const inv = eligibleInventory.find((entry) => entry.id === row.inventory_item_id)
          return (
            <div key={`${row.id || 'new'}-${index}`} className="grid gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
              <label className="grid gap-1 text-[11px] font-semibold text-slate-600">Stock item
                <select className="input min-h-[38px]" value={row.inventory_item_id} onChange={(e) => updateRow(index, { inventory_item_id: e.target.value })}>
                  <option value="">Choose an item</option>
                  {eligibleInventory.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}{entry.unit ? ` · ${entry.unit}` : ''}{Number(entry.latest_unit_cost || 0) > 0 ? ` · cost ${Number(entry.latest_unit_cost).toFixed(2)}` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-[11px] font-semibold text-slate-600">Quantity {inv?.unit ? `(${inv.unit})` : ''}
                <input className="input min-h-[38px]" inputMode="decimal" value={row.quantity} onChange={(e) => updateRow(index, { quantity: e.target.value })} />
              </label>
              <label className="grid gap-1 text-[11px] font-semibold text-slate-600">Waste %
                <input className="input min-h-[38px]" inputMode="decimal" value={row.waste_percent} onChange={(e) => updateRow(index, { waste_percent: e.target.value })} />
              </label>
              <button type="button" onClick={() => setRows((current) => current.length > 1 ? current.filter((_, position) => position !== index) : current)} className="bb-btn-outline min-h-[38px] self-end px-3 text-xs">Remove</button>
            </div>
          )
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={() => setRows((current) => [...current, { inventory_item_id: '', quantity: '1', waste_percent: '0' }])} className="bb-btn-outline min-h-[36px] px-3 text-xs">Add ingredient</button>
      </div>
      <div className="mt-3 rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-600">
        <p className="font-semibold text-slate-800">
          Portion cost: {costing.known ? costing.portion.toFixed(4) : 'unknown'}
          {costing.known ? ` · batch ${costing.total.toFixed(4)} for ${Math.max(0, numberOrZero(servingSize)) || 1} portion(s)` : ''}
        </p>
        <p className="mt-1">Costing uses each stock item&apos;s latest unit cost. Historical sale costs stay recorded in the stock movement history and are not rewritten when a cost changes.</p>
        {!costing.known && <p className="mt-1 font-semibold text-amber-900">A stock unit cost is not recorded yet. Set it in Lodge Inventory before relying on the margin.</p>}
      </div>
      {error && <p role="alert" className="mt-2 text-xs font-semibold text-amber-900">{error}</p>}
      {notice && <p role="status" className="mt-2 text-xs font-semibold text-emerald-800">{notice}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={save} disabled={saving} className="bb-btn-primary min-h-[40px] px-3 text-xs">{saving ? 'Saving…' : 'Save recipe'}</button>
        {recipe?.id && <button type="button" onClick={remove} disabled={saving} className="bb-btn-outline min-h-[40px] px-3 text-xs">Remove recipe</button>}
      </div>
    </div>
  )
}
