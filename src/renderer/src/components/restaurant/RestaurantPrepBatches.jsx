// @ts-check
import { useState, useEffect, useMemo } from 'react'
import { Plus, X, FlaskConical, CheckCircle2, Clock } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { createBarLocalStockProApi } from './barLocalStockProApi.js'
import { ErrorNotice } from '../shared/ErrorNotice'
import { createBarLocalStockProApi } from './barLocalStockProApi'

/** Ingredient fields read from the current prep-item query and copied into the existing edit form. */
/** @typedef {{product_id?: string | null, quantity?: string | number | null, unit?: string | null, waste_percent?: string | number | null}} PrepIngredientReadView */
/** Expected read projection only: the local bridge checks row objects, while the hosted IPC returns database rows; neither path validates each field. */
/** @typedef {{id: string, name: string, default_yield_quantity: string | number, yield_unit: string, active: boolean, produced_product_id?: string | null, produced_inventory_item_id?: string | null, ingredients?: PrepIngredientReadView[], version?: number}} PrepItemReadView */
/** Expected row fields used by the batch list and post action; transport values remain unvalidated. */
/** @typedef {{id: string, batch_code: string, status: string, planned_yield_quantity: string | number, actual_yield_quantity: string | number, unit: string, notes: string | null, created_at: string | number | null, version?: number}} PrepBatchReadView */
/** Local inventory rows are projected to string IDs and names; hosted inventory IPC rows are consumed as this expected view. */
/** @typedef {{id: string, name: string, unit?: string}} PrepInventoryReadView */
/** The local adapter validates the saved intent envelope, but its parsed payload fields remain untrusted. */
/** @typedef {{key: string, operationId: string, command: string, payload: Record<string, unknown>}} PendingPrepOperationReadView */
/** Controlled form values remain strings because they are bound directly to HTML inputs. */
/** @typedef {{inventoryItemId: string, quantity: string, unit: string, wastePercent: string}} PrepIngredientForm */
/** @typedef {{name: string, producedInventoryItemId: string, defaultYieldQuantity: string, yieldUnit: string, active: boolean, ingredients: PrepIngredientForm[]}} PrepItemForm */
/** @typedef {{prepItemId: string, batchCode: string, plannedYieldQuantity: string, actualYieldQuantity: string, unit: string, notes: string, idempotencyKey: string}} PrepBatchForm */
/** Existing IPC/local action envelopes; the assertion at each call site does not validate the returned value. */
/** @typedef {{success?: boolean, error?: string} | null | undefined} PrepActionResultExpected */
/** Expected Error.message property read; catches remain unvalidated and preserve the existing direct read/fallback behavior. */
/** @typedef {{message?: string}} PrepCaughtMessageReadView */

export default function RestaurantPrepBatches() {
  const access = useAccess()
  const { settings } = useSettings()
  const { user } = useAuth()
  const barOnly = isBarOnlyMode(settings)
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const localScope = useMemo(() => ({
    businessId: String(settings?.id || settings?.lodge_id || user?.lodge_id || ''),
    outletId: String(settings?.outlet_id || ''),
    staffId: String(user?.id || user?.user_id || '')
  }), [settings?.id, settings?.lodge_id, settings?.outlet_id, user?.lodge_id, user?.id, user?.user_id])
  const localApi = useMemo(() => {
    if (!localAuthority) return null
    try { return createBarLocalStockProApi(window.api?.barLocal, localScope) }
    catch (error) { return { error } }
  }, [localAuthority, localScope])
  const requireLocalApi = () => {
    if (!localApi || localApi.error) throw localApi?.error || new Error('The signed-in local Stock Pro scope is unavailable. No hosted prep request was made.')
    return localApi
  }
  const [prepItems, setPrepItems] = useState([])
  const [batches, setBatches] = useState([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('batches')
  const [showItemForm, setShowItemForm] = useState(false)
  const [showBatchForm, setShowBatchForm] = useState(false)
  const [editingPrepItem, setEditingPrepItem] = useState(/** @type {PrepItemReadView | null} */ (null))
  const [itemForm, setItemForm] = useState(/** @type {PrepItemForm} */ ({ name: '', producedInventoryItemId: '', defaultYieldQuantity: '1', yieldUnit: 'portion', active: true, ingredients: [] }))
  const [batchForm, setBatchForm] = useState(/** @type {PrepBatchForm} */ ({ prepItemId: '', batchCode: '', plannedYieldQuantity: '1', actualYieldQuantity: '1', unit: 'portion', notes: '', idempotencyKey: crypto.randomUUID() }))
  const [inventoryItems, setInventoryItems] = useState(/** @type {PrepInventoryReadView[]} */ ([]))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [postingId, setPostingId] = useState(/** @type {string | PrepBatchReadView | null} */ (null))

  useEffect(() => { loadData() }, [localAuthority, localApi])

  async function loadData() {
    try {
      setLoading(true)
      setError('')
      if (localAuthority) {
        const loaded = await requireLocalApi().loadPrep()
        setPrepItems(Array.isArray(loaded.prepItems) ? loaded.prepItems : [])
        setBatches(Array.isArray(loaded.batches) ? loaded.batches : [])
        setInventoryItems(Array.isArray(loaded.inventoryItems) ? loaded.inventoryItems : [])
        return
      }
      const [pi, b, inv] = await Promise.allSettled([
        window.api.pos.getRestaurantPrepItems(),
        window.api.pos.getRestaurantPrepBatches(),
        window.api.inventory?.getItems ? window.api.inventory.getItems() : Promise.resolve([])
      ])
      setPrepItems(Array.isArray((/** @type {{value?: unknown}} */ (pi)).value) ? /** @type {PrepItemReadView[]} */ ((/** @type {{value?: unknown}} */ (pi)).value) : [])
      setBatches(Array.isArray((/** @type {{value?: unknown}} */ (b)).value) ? /** @type {PrepBatchReadView[]} */ ((/** @type {{value?: unknown}} */ (b)).value) : [])
      setInventoryItems(Array.isArray((/** @type {{value?: unknown}} */ (inv)).value) ? /** @type {PrepInventoryReadView[]} */ ((/** @type {{value?: unknown}} */ (inv)).value) : [])
      if ([pi, b, inv].some(result => result.status === 'rejected')) setError('Some production information could not be loaded.')
    } catch (err) {
      console.error('Failed to load prep data:', err)
      setError((/** @type {PrepCaughtMessageReadView} */ (err)).message || 'Could not load prep and batch production.')
    } finally {
      setLoading(false)
    }
  }

  function openNewPrepItem() {
    setEditingPrepItem(null)
    setItemForm({ name: '', producedInventoryItemId: '', defaultYieldQuantity: '1', yieldUnit: 'portion', active: true, ingredients: [] })
    setShowItemForm(true)
  }

  /** @param {PrepItemReadView} item */
  function openEditPrepItem(item) {
    setEditingPrepItem(item)
    setItemForm({
      name: item.name || '',
      producedInventoryItemId: item.produced_product_id || '',
      defaultYieldQuantity: String(item.default_yield_quantity || '1'),
      yieldUnit: item.yield_unit || 'portion',
      active: item.active !== false,
      ingredients: (Array.isArray(item.ingredients) ? item.ingredients : []).map(ingredient => ({
        inventoryItemId: ingredient.product_id || '',
        quantity: String(ingredient.quantity || '1'),
        unit: ingredient.unit || '',
        wastePercent: String(ingredient.waste_percent || '0')
      }))
    })
    setShowItemForm(true)
  }

  function refreshPendingLocal() {
    if (!localAuthority) return
    try { setPendingLocal(localApi().pending(window.localStorage)) } catch {}
  }

  async function savePrepItem() {
    if (!itemForm.name.trim()) return
    const validIngredients = itemForm.ingredients.filter(item => item.inventoryItemId && Number(item.quantity) > 0)
    if (!itemForm.producedInventoryItemId || validIngredients.length === 0) {
      setError('Choose the produced stock item and add at least one stock ingredient with a positive quantity.')
      return
    }
    try {
      setSaving(true)
      setError('')
      setNotice('')
      if (localAuthority) {
        const result = await requireLocalApi().savePrepItem(window.localStorage, {
          name: itemForm.name.trim(),
          produced_product_id: itemForm.producedInventoryItemId,
          default_yield_quantity: String(itemForm.defaultYieldQuantity || '1').trim(),
          yield_unit: itemForm.yieldUnit || 'portion',
          ingredients: validIngredients.map(i => ({
            product_id: i.inventoryItemId,
            quantity: String(i.quantity ?? '').trim(),
            unit: i.unit || null,
            waste_percent: String(i.wastePercent ?? '0').trim()
          }))
        })
        if (result?.success === false) throw new Error(result.error || 'Could not save prep item.')
        setShowItemForm(false)
        setItemForm({ name: '', producedInventoryItemId: '', defaultYieldQuantity: '1', yieldUnit: 'portion', ingredients: [] })
        setNotice('Prep item and ingredient specification saved.')
        await loadData()
        return
      }
      const result = await window.api.pos.saveRestaurantPrepItem({
        name: itemForm.name.trim(),
        produced_inventory_item_id: itemForm.producedInventoryItemId,
        default_yield_quantity: Number(itemForm.defaultYieldQuantity) || 1,
        yield_unit: itemForm.yieldUnit || 'portion',
        ingredients: validIngredients.map(i => ({
          inventory_item_id: i.inventoryItemId,
          quantity: Number(i.quantity) || 0,
          unit: i.unit || null,
          waste_percent: Number(i.wastePercent) || 0
        }))
      } else {
        result = /** @type {PrepActionResultExpected} */ (await window.api.pos.saveRestaurantPrepItem({
          name: itemForm.name.trim(),
          produced_inventory_item_id: itemForm.producedInventoryItemId,
          default_yield_quantity: Number(itemForm.defaultYieldQuantity) || 1,
          yield_unit: itemForm.yieldUnit || 'portion',
          ingredients: validIngredients.map(i => ({
            inventory_item_id: i.inventoryItemId,
            quantity: Number(i.quantity) || 0,
            unit: i.unit || null,
            waste_percent: Number(i.wastePercent) || 0
          }))
        }))
      }
      if (result?.success === false) throw new Error(result.error || 'Could not save prep item.')
      setShowItemForm(false)
      setEditingPrepItem(null)
      setItemForm({ name: '', producedInventoryItemId: '', defaultYieldQuantity: '1', yieldUnit: 'portion', active: true, ingredients: [] })
      setNotice(editingPrepItem ? 'Prep item and ingredient specification updated.' : 'Prep item and ingredient specification saved.')
      await loadData()
    } catch (err) {
      console.error('Failed to save prep item:', err)
      setError((/** @type {PrepCaughtMessageReadView} */ (err)).message || 'Could not save prep item.')
      refreshPendingLocal()
    } finally {
      setSaving(false)
    }
  }

  async function createBatch() {
    if (!batchForm.prepItemId || !batchForm.batchCode.trim()) return
    if (Number(batchForm.plannedYieldQuantity) <= 0 || Number(batchForm.actualYieldQuantity) <= 0) {
      setError('Planned and actual yield must both be greater than zero.')
      return
    }
    try {
      const prepItem = prepItems.find(p => p.id === batchForm.prepItemId)
      if (!prepItem?.produced_inventory_item_id) throw new Error('This prep item is not linked to a produced stock item.')
      setSaving(true)
      setError('')
      setNotice('')
      if (localAuthority) {
        const result = await requireLocalApi().createPrepBatch(window.localStorage, {
          prep_item_id: batchForm.prepItemId,
          batch_code: batchForm.batchCode.trim(),
          planned_yield_quantity: String(batchForm.plannedYieldQuantity).trim(),
          actual_yield_quantity: String(batchForm.actualYieldQuantity).trim(),
          unit: batchForm.unit || 'portion',
          notes: batchForm.notes.trim() || null
        })
        if (result?.success === false) throw new Error(result.error || 'Could not create batch.')
        setShowBatchForm(false)
        setBatchForm({ prepItemId: '', batchCode: '', plannedYieldQuantity: '1', actualYieldQuantity: '1', unit: 'portion', notes: '', idempotencyKey: crypto.randomUUID() })
        setNotice('Draft batch created. Review the actual yield before posting stock movements.')
        await loadData()
        return
      }
      const result = await window.api.pos.createRestaurantPrepBatch({
        prep_item_id: batchForm.prepItemId,
        batch_code: batchForm.batchCode.trim(),
        produced_inventory_item_id: prepItem.produced_inventory_item_id,
        planned_yield_quantity: Number(batchForm.plannedYieldQuantity),
        actual_yield_quantity: Number(batchForm.actualYieldQuantity),
        unit: batchForm.unit || 'portion',
        notes: batchForm.notes.trim() || null,
        idempotency_key: batchForm.idempotencyKey
      })
      if (result?.success === false) throw new Error(result.error || 'Could not create batch.')
      setShowBatchForm(false)
      setBatchForm({ prepItemId: '', batchCode: '', plannedYieldQuantity: '1', actualYieldQuantity: '1', unit: 'portion', notes: '', idempotencyKey: crypto.randomUUID() })
      setNotice('Draft batch created. Review the actual yield before posting stock movements.')
      await loadData()
    } catch (err) {
      console.error('Failed to create batch:', err)
      setError((/** @type {PrepCaughtMessageReadView} */ (err)).message || 'Could not create prep batch.')
      refreshPendingLocal()
    } finally {
      setSaving(false)
    }
  }

  async function postBatch(batch) {
    const batchId = typeof batch === 'string' ? batch : batch?.id
    if (!confirm('Post this batch? This will consume ingredients and increase produced stock.')) return
    const batchId = batch?.id || batch
    try {
      setPostingId(batchId)
      setError('')
      setNotice('')
      if (localAuthority) {
        const result = await requireLocalApi().postPrepBatch(window.localStorage, {
          batch_id: batchId,
          expected_version: Number(typeof batch === 'object' ? batch?.version : NaN)
        })
        if (result?.success === false) throw new Error(result.error || 'Could not post batch.')
        setNotice('Batch posted. Ingredient consumption and produced stock were recorded atomically.')
        await loadData()
        return
      }
      const result = await window.api.pos.postRestaurantPrepBatch(batchId)
      if (result?.success === false) throw new Error(result.error || 'Could not post batch.')
      setNotice('Batch posted. Ingredient consumption and produced stock were recorded atomically.')
      await loadData()
    } catch (err) {
      console.error('Failed to post batch:', err)
      setError((/** @type {PrepCaughtMessageReadView} */ (err)).message || 'Could not post batch.')
      refreshPendingLocal()
    } finally {
      setPostingId(null)
    }
  }

  function addIngredient() {
    setItemForm({ ...itemForm, ingredients: [...itemForm.ingredients, { inventoryItemId: '', quantity: '1', unit: '', wastePercent: '0' }] })
  }

  /** @param {number} idx @param {keyof PrepIngredientForm} field @param {string} value */
  function updateIngredient(idx, field, value) {
    const updated = [...itemForm.ingredients]
    updated[idx] = { ...updated[idx], [field]: value }
    setItemForm({ ...itemForm, ingredients: updated })
  }

  /** @param {number} idx */
  function removeIngredient(idx) {
    setItemForm({ ...itemForm, ingredients: itemForm.ingredients.filter((_, i) => i !== idx) })
  }

  /** @param {PendingPrepOperationReadView} row */
  async function retryPending(row) {
    try {
      setError('')
      await localApi().retry(window.localStorage, row.key)
      setNotice('The saved prep operation was confirmed.')
      await loadData()
    } catch (err) {
      setError((/** @type {PrepCaughtMessageReadView} */ (err)).message || 'The saved prep operation remains unresolved.')
      refreshPendingLocal()
    }
  }

  /** @param {string} s */
  const statusColor = (s) => {
    switch (s) {
      case 'draft': return 'bg-gray-100 text-gray-600'
      case 'posted': return 'bg-emerald-100 text-emerald-700'
      case 'voided': return 'bg-red-100 text-red-600'
      default: return 'bg-gray-100 text-gray-600'
    }
  }

  return (
    <div className="restaurant-native-page max-w-6xl">
      <div className="restaurant-native-hero">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{barOnly ? 'Bar Prep & Batches' : 'Prep & Batch Production'}</h1>
          <p className="text-sm text-gray-500 mt-1">{barOnly ? 'Record cocktail mixes, garnishes and prepared portions with their actual ingredient use.' : 'Manage prep items, production batches, and ingredient consumption'}</p>
        </div>
        <div className="flex gap-2">
          <button onClick={openNewPrepItem} className="bb-btn-outline text-sm flex items-center gap-1.5">
            <Plus size={14} /> New Prep Item
          </button>
          <button onClick={() => setShowBatchForm(true)} className="bb-btn-primary text-sm flex items-center gap-1.5">
            <Plus size={14} /> New Batch
          </button>
        </div>
      </div>

      {error && <ErrorNotice className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</ErrorNotice>}
      {notice && <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
      {pendingLocal.length > 0 && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium">A saved prep operation is waiting for confirmation.</p>
          <p className="mt-1 text-xs">Retry the exact saved operation before starting another prep change.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {pendingLocal.map((row) => (
              <button key={row.key} onClick={() => retryPending(row)} className="rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900">Retry saved operation</button>
            ))}
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="restaurant-native-segmented mb-6 w-fit">
        {['items', 'batches'].map(t => (
          <button key={t} onClick={() => setTab(t)} className={`px-4 py-1.5 rounded-md text-xs font-medium transition ${tab === t ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            {t === 'items' ? 'Prep Items' : 'Batches'}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="restaurant-native-loading">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
        </div>
      ) : (
        <div className="space-y-4">
          {tab === 'items' ? (
            prepItems.length === 0 ? (
            <div className="restaurant-native-empty">
                <FlaskConical size={32} className="mx-auto mb-3 text-gray-300" />
                <p className="mb-2">No prep items yet</p>
                <button onClick={openNewPrepItem} className="bb-btn-primary text-sm">Create Prep Item</button>
              </div>
            ) : prepItems.map(item => (
              <div key={item.id} className="bb-card p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium">{item.name}</div>
                    <div className="text-xs text-gray-500">
                      Yield: {item.default_yield_quantity} {item.yield_unit}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-sm text-gray-500">{item.active ? 'Active' : 'Inactive'}</div>
                    {localAuthority && <button onClick={() => openEditPrepItem(item)} className="bb-btn-outline px-3 py-1 text-xs flex items-center gap-1"><Pencil size={12} /> Edit</button>}
                  </div>
                </div>
              </div>
            ))
          ) : (
            batches.length === 0 ? (
            <div className="restaurant-native-empty">
                <FlaskConical size={32} className="mx-auto mb-3 text-gray-300" />
                <p className="mb-2">No batches yet</p>
                <button onClick={() => setShowBatchForm(true)} className="bb-btn-primary text-sm">Create Batch</button>
              </div>
            ) : batches.map(batch => (
              <div key={batch.id} className="bb-card p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-medium">{batch.batch_code}</span>
                      <span className={`text-xs font-medium px-2 py-0.5 rounded ${statusColor(batch.status)}`}>{batch.status}</span>
                    </div>
                    <div className="text-sm text-gray-500">
                      Planned: {batch.planned_yield_quantity} {batch.unit} | Actual: {batch.actual_yield_quantity} {batch.unit}
                    </div>
                    {batch.notes && <div className="text-xs text-gray-400 mt-1">{batch.notes}</div>}
                    <div className="text-xs text-gray-400 mt-0.5">
                      {batch.created_at ? new Date(batch.created_at).toLocaleString() : ''}
                    </div>
                  </div>
                  <div>
                    {batch.status === 'draft' && (
                      <button onClick={() => postBatch(batch)} disabled={postingId === batch.id} className="bb-btn-primary px-4 text-xs">
                        {postingId === batch.id ? 'Posting…' : 'Post Batch'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Prep Item Form Modal */}
      {showItemForm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">{editingPrepItem ? 'Edit Prep Item' : 'New Prep Item'}</h2>
              <button onClick={() => { setShowItemForm(false); setEditingPrepItem(null) }} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-gray-600">Name *</label>
                <input value={itemForm.name} onChange={e => setItemForm({ ...itemForm, name: e.target.value })} className="bb-input w-full mt-1" placeholder="e.g. Burger Sauce" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-gray-600">Default Yield</label>
                  <input type="number" min="0.01" step="0.01" value={itemForm.defaultYieldQuantity} onChange={e => setItemForm({ ...itemForm, defaultYieldQuantity: e.target.value })} className="bb-input w-full mt-1" />
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-600">Yield Unit</label>
                  <select value={itemForm.yieldUnit} onChange={e => setItemForm({ ...itemForm, yieldUnit: e.target.value })} className="bb-input w-full mt-1">{['portion','each','g','kg','ml','l'].map(unit => <option key={unit}>{unit}</option>)}</select>
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600">Produced Inventory Item *</label>
                <select value={itemForm.producedInventoryItemId} onChange={e => setItemForm({ ...itemForm, producedInventoryItemId: e.target.value })} className="bb-input w-full mt-1">
                  <option value="">Select item...</option>
                  {inventoryItems.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
              {localAuthority && editingPrepItem && (
                <label className="flex items-center gap-2 text-xs font-medium text-gray-600">
                  <input type="checkbox" checked={itemForm.active} onChange={event => setItemForm({ ...itemForm, active: event.target.checked })} /> Active for new batches
                </label>
              )}
              <div className="border-t pt-3">
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-medium text-gray-600">Ingredients</label>
                  <button onClick={addIngredient} className="text-xs text-[#174c3a] hover:underline">+ Add</button>
                </div>
                {itemForm.ingredients.map((ing, i) => (
                  <div key={i} className="flex gap-2 mb-2">
                    <select value={ing.inventoryItemId} onChange={e => updateIngredient(i, 'inventoryItemId', e.target.value)} className="bb-input flex-1 text-sm">
                      <option value="">Ingredient...</option>
                      {inventoryItems.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </select>
                    <input type="number" min="0.01" step="0.01" value={ing.quantity} onChange={e => updateIngredient(i, 'quantity', e.target.value)} className="bb-input w-16 text-sm" placeholder="Qty" />
                    <select value={ing.unit} onChange={e => updateIngredient(i, 'unit', e.target.value)} className="bb-input w-20 text-sm"><option value="">Unit</option>{['each','g','kg','ml','l','portion'].map(unit => <option key={unit}>{unit}</option>)}</select>
                    <input type="number" min="0" max="100" value={ing.wastePercent} onChange={e => updateIngredient(i, 'wastePercent', e.target.value)} className="bb-input w-16 text-sm" placeholder="%" />
                    <button onClick={() => removeIngredient(i)} className="text-red-400 hover:text-red-600"><X size={14} /></button>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => { setShowItemForm(false); setEditingPrepItem(null) }} className="bb-btn-outline flex-1">Cancel</button>
              <button onClick={savePrepItem} disabled={!itemForm.name.trim() || !itemForm.producedInventoryItemId || saving} className="bb-btn-primary flex-1">{saving ? 'Saving…' : editingPrepItem ? 'Save Changes' : 'Save Prep Item'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Form Modal */}
      {showBatchForm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">New Batch</h2>
              <button onClick={() => setShowBatchForm(false)} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-gray-600">Prep Item *</label>
                <select value={batchForm.prepItemId} onChange={e => setBatchForm({ ...batchForm, prepItemId: e.target.value })} className="bb-input w-full mt-1">
                  <option value="">Select prep item...</option>
                  {prepItems.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600">Batch Code *</label>
                <input value={batchForm.batchCode} onChange={e => setBatchForm({ ...batchForm, batchCode: e.target.value })} className="bb-input w-full mt-1" placeholder="e.g. SAUCE-001" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-gray-600">Planned Yield</label>
                  <input type="number" min="0.01" step="0.01" value={batchForm.plannedYieldQuantity} onChange={e => setBatchForm({ ...batchForm, plannedYieldQuantity: e.target.value })} className="bb-input w-full mt-1" />
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-600">Actual Yield</label>
                  <input type="number" min="0.01" step="0.01" value={batchForm.actualYieldQuantity} onChange={e => setBatchForm({ ...batchForm, actualYieldQuantity: e.target.value })} className="bb-input w-full mt-1" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600">Yield Unit</label>
                <select value={batchForm.unit} onChange={e => setBatchForm({ ...batchForm, unit: e.target.value })} className="bb-input w-full mt-1">{['portion','each','g','kg','ml','l'].map(unit => <option key={unit}>{unit}</option>)}</select>
              </div>
              <div>
                <label className="text-xs font-medium text-gray-600">Notes</label>
                <textarea value={batchForm.notes} onChange={e => setBatchForm({ ...batchForm, notes: e.target.value })} className="bb-input w-full mt-1" rows={2} placeholder="Preparation notes..." />
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => setShowBatchForm(false)} className="bb-btn-outline flex-1">Cancel</button>
              <button onClick={createBatch} disabled={!batchForm.prepItemId || !batchForm.batchCode.trim() || saving} className="bb-btn-primary flex-1">{saving ? 'Creating…' : 'Create Batch'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
