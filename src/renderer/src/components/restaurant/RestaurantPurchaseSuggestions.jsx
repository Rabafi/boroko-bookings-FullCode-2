// @ts-check
import { useMemo, useEffect, useState } from 'react'
import { AlertTriangle, Package, RefreshCw, ShoppingCart, Truck } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl.js'
import { createBarLocalRestaurantStockApi } from './barLocalRestaurantStockApi.js'
import { createBarLocalPurchasingApi } from './barLocalPurchasingApi.js'

const PURCHASE_QUANTITY = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const PURCHASE_UNIT_COST = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/

export default function RestaurantPurchaseSuggestions() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const canManageLocal = canAccessCapability(access, 'inventory.manage')
  const canApproveLocal = canAccessCapability(access, 'inventory.approve')
  const localScope = { businessId: String(settings?.lodge_id || user?.lodge_id || settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(user?.id || '') }
  const localStockApi = useMemo(() => {
    if (!localAuthority) return null
    try { return createBarLocalRestaurantStockApi(window.api?.barLocal, { businessId: localScope.businessId, outletId: localScope.outletId, staffId: localScope.staffId }) }
    catch { return null }
  }, [localAuthority, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const currency = settings?.currency || 'P'
  const [suggestions, setSuggestions] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState([])
  const [supplierChoiceByItem, setSupplierChoiceByItem] = useState({})
  const [quantityByItem, setQuantityByItem] = useState({})
  const [unitCostByItem, setUnitCostByItem] = useState({})
  const [managerPin, setManagerPin] = useState('')
  const [pendingPurchase, setPendingPurchase] = useState(null)
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState('info')
  const [saving, setSaving] = useState(false)

  const loadSuggestions = async ({ preserveMessage = false } = {}) => {
    setLoading(true); if (!preserveMessage) setMessage('')
    try {
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')
        const snapshot = await localStockApi.inventory.getPurchaseSuggestionsSnapshot()
        if (snapshot?.complete !== true) throw new Error('Local stock suggestions are incomplete. Refresh before relying on them.')
        setSuggestions(snapshot.suggestions)
        setSuppliers(snapshot.suppliers)
        setSelected([])
        setSupplierChoiceByItem(Object.fromEntries(snapshot.suggestions.map(row => [row.inventory_item_id, row.supplier_id || ''])))
        setQuantityByItem(Object.fromEntries(snapshot.suggestions.map(row => [row.inventory_item_id, Number(row.suggested_quantity) > 0 ? String(row.suggested_quantity) : ''])))
        setUnitCostByItem(Object.fromEntries(snapshot.suggestions.map(row => [row.inventory_item_id, row.last_unit_cost == null ? '' : String(row.last_unit_cost)])))
        setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
        return
      }
      const [suggestionData, supplierData] = await Promise.all([
        window.api.pos.getLowStockPurchaseSuggestions(),
        window.api.pos.getSuppliers()
      ])
      setSuggestions(Array.isArray(suggestionData) ? suggestionData : [])
      setSuppliers(Array.isArray(supplierData) ? supplierData : [])
    }
    catch (err) { setMessageTone('error'); setMessage(err?.message || 'Could not load purchase suggestions.') } finally { setLoading(false) }
  }
  useEffect(() => { void loadSuggestions() }, [localAuthority, localStockApi])
  const grouped = useMemo(() => suggestions.reduce((acc, suggestion, index) => { const key = suggestion.supplier_name || 'No preferred supplier'; (acc[key] ||= []).push({ ...suggestion, _idx: index }); return acc }, {}), [suggestions])
  const selectedRows = selected.map((index) => {
    const row = suggestions[index]
    if (!row || !localAuthority) return row
    return {
      ...row,
      supplier_id: supplierChoiceByItem[row.inventory_item_id] || '',
      suggested_quantity: quantityByItem[row.inventory_item_id] ?? row.suggested_quantity,
      unit_cost: unitCostByItem[row.inventory_item_id] ?? ''
    }
  }).filter(Boolean)
  const selectedSupplierId = selectedRows[0]?.supplier_id || null
  const total = selectedRows.reduce((sum, row) => sum + Number(row.suggested_quantity || 0) * Number(localAuthority ? row.unit_cost || 0 : row.last_unit_cost || 0), 0)
  const selectedSupplier = suppliers.find(supplier => supplier.id === selectedSupplierId)
  const oneSupplierSelected = selectedRows.every(row => row.supplier_id && row.supplier_id === selectedSupplierId)
  const localSelectionReady = !localAuthority || (oneSupplierSelected && selectedRows.length > 0 && selectedSupplier &&
    selectedRows.every(row => PURCHASE_QUANTITY.test(String(row.suggested_quantity ?? '')) && Number(row.suggested_quantity) > 0 &&
      PURCHASE_UNIT_COST.test(String(row.unit_cost ?? ''))))
  const selectedCostComplete = !localAuthority || (selectedRows.length > 0 && selectedRows.every(row => PURCHASE_UNIT_COST.test(String(row.unit_cost ?? ''))))
  const selectedEstimate = localAuthority
    ? selectedCostComplete ? `${currency}${total.toFixed(2)}` : selectedRows.length ? 'Cost not set' : `${currency}0.00`
    : `${currency}${total.toFixed(2)}`

  const toggle = (index) => {
    if (selected.includes(index)) { setSelected(selected.filter((item) => item !== index)); return }
    const next = suggestions[index]
    const nextSupplierId = localAuthority ? supplierChoiceByItem[next?.inventory_item_id] : next?.supplier_id
    if (localAuthority && !nextSupplierId) { setMessageTone('error'); setMessage('Choose a supplier for this order before selecting the stock item.'); return }
    if (selectedSupplierId && nextSupplierId !== selectedSupplierId) { setSelected([index]); setMessageTone('info'); setMessage('Selection changed to one supplier. Each purchase order must have one supplier.'); return }
    setSelected([...selected, index])
  }
  const chooseLocalSupplier = async (row, index, supplierId) => {
    if (!supplierId || supplierId === row.supplier_id) return
    if (!canManageLocal) { setMessageTone('error'); setMessage('Your local Bar role cannot save supplier preferences. No change was made.'); return }
    if (pendingPurchase) { setMessageTone('error'); setMessage('Retry the saved local purchasing operation before changing supplier preferences.'); return }
    const supplier = suppliers.find(option => option.id === supplierId && option.is_active)
    if (!supplier) { setMessageTone('error'); setMessage('Choose an active supplier and refresh the list before saving.'); return }
    try {
      setSaving(true); setMessage('')
      const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
      await api.setPreferredSupplier(window.localStorage, {
        product_id: row.inventory_item_id,
        supplier_id: supplier.id,
        expected_product_version: row.product_version,
        expected_supplier_version: supplier.version,
        expected_version: row.supplier_item_version,
        // A remembered price belongs to the current supplier. Do not carry it
        // across when the operator assigns a different supplier.
        unit_cost: null
      })
      if (selected.includes(index)) setSelected([])
      setPendingPurchase(null); setMessageTone('success')
      setMessage(`Preferred supplier saved in this local Bar outlet for ${row.inventory_item_name || 'this stock item'}.`)
      await loadSuggestions({ preserveMessage: true })
    } catch (err) {
      try { setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage)) } catch {}
      setMessageTone('error'); setMessage(err?.message || 'Could not save the local preferred supplier.')
    } finally { setSaving(false) }
  }
  const chooseSupplierGroup = (rows) => setSelected(rows.filter((row) => row.supplier_id).map((row) => row._idx))
  const assignSupplier = async (row, supplierId) => {
    if (localAuthority) { setMessageTone('info'); setMessage('Preferred supplier assignment is not connected to local Bar yet. No hosted request was made.'); return }
    if (!supplierId) return
    setSaving(true); setMessage('')
    try {
      const result = await window.api.pos.setPreferredSupplierForInventoryItem(row.inventory_item_id, supplierId, row.last_unit_cost || null)
      if (result?.success === false) throw new Error(result.error || 'Could not set the preferred supplier.')
      setMessageTone('success'); setMessage(`Preferred supplier saved for ${row.inventory_item_name || 'this stock item'}. You can now create its purchase order.`)
      await loadSuggestions({ preserveMessage: true })
    } catch (err) {
      setMessageTone('error'); setMessage(err?.message || 'Could not set the preferred supplier.')
    } finally { setSaving(false) }
  }
  const convertToPo = async () => {
    if (localAuthority) {
      if (pendingPurchase) { setMessageTone('error'); setMessage('Resolve the saved local purchasing operation before creating another purchase order.'); return }
      if (!canManageLocal || !canApproveLocal) { setMessageTone('error'); setMessage('Your local Bar role cannot create and approve a purchase order. No stock or supplier record was changed.'); return }
      if (!localSelectionReady) { setMessageTone('error'); setMessage('Choose one active supplier and enter a non-negative unit cost for every selected item.'); return }
      if (!/^\d{4,12}$/.test(managerPin)) { setMessageTone('error'); setMessage('Enter the manager PIN to approve this purchase order.'); return }
      setSaving(true); setMessage('')
      try {
        const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
        await api.createPurchaseOrder(window.localStorage, {
          supplier_id: selectedSupplier.id,
          supplier_version: selectedSupplier.version,
          expected_delivery: '',
          notes: 'Created from local Stock Pro purchase suggestions',
          items: selectedRows.map(row => ({
            inventory_item_id: row.inventory_item_id,
            quantity: row.suggested_quantity,
            unit_cost: row.unit_cost
          }))
        }, managerPin)
        setPendingPurchase(null); setSelected([]); setManagerPin('')
        setMessageTone('success'); setMessage('Manager-approved purchase order created in the local Bar database. Review it in Purchasing; receive goods only after they arrive.')
        await loadSuggestions({ preserveMessage: true })
      } catch (err) {
        try { setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage)) } catch {}
        setMessageTone('error'); setMessage(err?.message || 'Could not create the local purchase order.')
      } finally { setSaving(false); setManagerPin('') }
      return
    }
    if (!selectedRows.length || !selectedSupplierId) { setMessageTone('error'); setMessage('Select suggestions with one preferred supplier before creating a purchase order.'); return }
    setSaving(true); setMessage('')
    try { const result = await window.api.pos.convertPurchaseSuggestionsToPo(selectedSupplierId, selectedRows, 'Auto-created from low-stock suggestions'); if (result?.success === false) throw new Error(result.error || 'Could not create the purchase order.'); setSelected([]); setMessageTone('success'); setMessage('Draft purchase order created. Review it in Purchasing before approval.'); await loadSuggestions({ preserveMessage: true }) }
    catch (err) { setMessageTone('error'); setMessage(err?.message || 'Could not create the purchase order.') }
    finally { setSaving(false) }
  }
  const retryPendingPurchase = async () => {
    try {
      setSaving(true); setMessage('')
      await createBarLocalPurchasingApi(window.api?.barLocal, localScope).retry(window.localStorage)
      setPendingPurchase(null); setMessageTone('success'); setMessage('The saved local purchasing operation was confirmed. Refreshing stock suggestions.')
      await loadSuggestions({ preserveMessage: true })
    } catch (err) {
      try { setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage)) } catch {}
      setMessageTone('error'); setMessage(err?.message || 'The saved purchasing operation remains unresolved.')
    } finally { setSaving(false) }
  }

  return <div className="mx-auto max-w-7xl py-2">
    <section className="rounded-[22px] border border-[#49303a] bg-[linear-gradient(135deg,#30212a,#56323b)] p-5 text-white shadow-[0_12px_28px_rgba(58,33,44,.18)]"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-[11px] font-extrabold uppercase tracking-[.14em] text-white/60">Inventory control</p><h1 className="mt-1 text-2xl font-black">Purchase Suggestions</h1><p className="mt-1 text-sm text-white/70">{localAuthority ? 'Local items at or below their reorder point. Preferred suppliers are saved to this Bar outlet; purchase orders require manager approval.' : 'Turn real reorder risk into supplier-specific draft purchase orders.'}</p></div><div className="flex flex-wrap gap-2"><button type="button" disabled={loading || saving} onClick={() => loadSuggestions()} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold disabled:opacity-50"><RefreshCw className={loading ? 'animate-spin' : ''} size={14}/> {loading ? 'Refreshing…' : 'Refresh'}</button>{selected.length > 0 && <button type="button" disabled={saving || Boolean(pendingPurchase)} onClick={convertToPo} className="inline-flex items-center gap-1.5 rounded-xl bg-[#e8994e] px-3 py-2.5 text-sm font-extrabold text-[#2a1c23] disabled:opacity-50"><ShoppingCart size={15}/> {saving ? 'Creating order…' : `${localAuthority ? 'Create approved PO' : 'Create PO'} · ${selected.length} item${selected.length === 1 ? '' : 's'}`}</button>}</div></div></section>
    {localAuthority && <div role="status" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">This view reads local stock quantities and outlet-specific supplier preferences. Preference changes are saved through the local purchasing journal; purchase orders require a manager PIN and exact-operation recovery. No hosted request is made.</div>}
    {localAuthority && pendingPurchase && <div role="status" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">A local purchasing operation has an uncertain result. Retry that exact saved operation before starting another change.<button type="button" disabled={saving} onClick={retryPendingPurchase} className="ml-3 rounded bg-amber-800 px-3 py-1 font-semibold text-white disabled:opacity-50">Retry same operation</button></div>}
    {message && <div role={messageTone === 'error' ? 'alert' : 'status'} className={`mt-4 rounded-xl border px-4 py-3 text-sm font-semibold ${messageTone === 'error' ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : messageTone === 'success' ? 'border-[#a7d8bf] bg-[#eaf8f0] text-[#17613f]' : 'border-[#efd09e] bg-[#fff3df] text-[#794017]'}`}>{message}</div>}
    {loading ? <div className="py-20 text-center text-sm font-semibold text-[#806d73]">Reviewing reorder signals…</div> : !suggestions.length ? <div className="mt-5 rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-12 text-center shadow-[0_12px_28px_rgba(65,38,48,.08)]"><Package className="mx-auto mb-3 text-[#c8784c]" size={38}/><p className="text-lg font-black text-[#35242c]">No purchase suggestions</p><p className="mt-2 text-sm text-[#806d73]">All tracked items are currently above their reorder points.</p></div> : <>
      <div className="mt-5 grid gap-3 sm:grid-cols-3">{[['Items to consider', suggestions.length], ['Supplier groups', Object.keys(grouped).length], ['Selected estimate', selectedEstimate]].map(([label, value]) => <div key={label} className="rounded-2xl border border-[#decfd0] bg-[#fffaf7] p-4 shadow-[0_8px_18px_rgba(65,38,48,.06)]"><p className="text-[11px] font-extrabold uppercase tracking-[.1em] text-[#88727a]">{label}</p><strong className="mt-2 block text-2xl text-[#35242c]">{value}</strong></div>)}</div>
      {localAuthority && selected.length > 0 && <div className="mt-4 grid gap-3 rounded-xl border border-[#decfd0] bg-[#fffaf7] p-4 sm:grid-cols-2">{selectedRows.map(row => <label key={row.inventory_item_id} className="block text-xs font-bold text-[#713f35]">Order quantity · {row.inventory_item_name}<input aria-label={`Order quantity for ${row.inventory_item_name || 'inventory item'}`} type="number" min="0" step="0.000001" value={row.suggested_quantity} disabled={saving || Boolean(pendingPurchase)} onChange={event => setQuantityByItem(current => ({ ...current, [row.inventory_item_id]: event.target.value }))} className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-sm font-semibold text-[#35242c] disabled:opacity-50" /></label>)}</div>}
      {localAuthority && selected.length > 0 && <div className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-[#decfd0] bg-[#fffaf7] p-4"><div className="min-w-[220px] flex-1"><strong className="block text-sm text-[#35242c]">Manager approval required</strong><small className="mt-1 block text-xs text-[#806d73]">One purchase order will be created for the selected supplier and items. Your PIN is used for approval and is not saved with the recovery request.</small></div>{canManageLocal && canApproveLocal ? <label className="block text-xs font-bold text-[#713f35]">Manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={managerPin} onChange={event => setManagerPin(event.target.value)} maxLength={12} className="mt-1 block w-48 rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-sm font-semibold text-[#35242c]" aria-label="Manager PIN for purchase order approval" /></label> : <small className="font-semibold text-[#8b3027]">Your local role cannot manage and approve purchase orders. Ask an authorized manager to use Purchasing.</small>}</div>}
      {!localAuthority && <p className="mt-5 flex items-center gap-2 text-sm font-semibold text-[#765f67]"><AlertTriangle size={16} className="text-[#c8784c]"/> Select one supplier at a time; the app creates one auditable purchase order per supplier.</p>}
      <div className="mt-4 space-y-4">{Object.entries(grouped).map(([supplier, rows]) => <section key={supplier} className="overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_10px_22px_rgba(65,38,48,.07)]"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eadedb] bg-[#f6eee9] px-5 py-4"><div><h2 className="font-black text-[#35242c]">{supplier}</h2><p className="text-xs text-[#806d73]">{rows.length} suggested item{rows.length === 1 ? '' : 's'}</p></div>{!localAuthority && rows[0]?.supplier_id && <button type="button" onClick={() => chooseSupplierGroup(rows)} className="rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35]">Select this supplier</button>}</div>{!rows[0]?.supplier_id && <div className="flex gap-2 border-b border-[#f0d6b6] bg-[#fff3df] px-5 py-3 text-sm text-[#794017]"><Truck size={17} className="mt-0.5 shrink-0"/><span><strong>{localAuthority ? 'Choose a preferred supplier.' : 'Supplier setup needed.'}</strong> {localAuthority ? (suppliers.length ? 'This supplier will be saved for this outlet and reused in future suggestions.' : 'Add a supplier on the Purchasing screen before creating an order.') : 'Choose the supplier for each item below. Receiving future purchase orders will remember that choice automatically.'}</span></div>}<div className="divide-y divide-[#ecdfdc]">{rows.map((row) => { const checked = selected.includes(row._idx); const localSupplierId = supplierChoiceByItem[row.inventory_item_id] || ''; const localUnitCost = unitCostByItem[row.inventory_item_id] ?? ''; return <div key={row._idx} className={`grid items-center gap-3 px-5 py-4 text-left transition sm:grid-cols-[auto_1fr_auto] ${checked ? 'bg-[#fff0df]' : 'hover:bg-[#fff8f3]'}`}><button type="button" aria-label={`Select ${row.inventory_item_name || 'inventory item'}`} onClick={() => toggle(row._idx)} disabled={saving || (localAuthority ? !localSupplierId : !row.supplier_id)} className={`grid h-5 w-5 place-items-center rounded border disabled:cursor-not-allowed disabled:opacity-40 ${checked ? 'border-[#c8784c] bg-[#d87945]' : 'border-[#cdbfc0] bg-white'}`}>{checked && <span className="h-2 w-2 rounded-full bg-[#2a1c23]"/>}</button><button type="button" onClick={() => toggle(row._idx)} disabled={saving || (localAuthority ? !localSupplierId : !row.supplier_id)} className="min-w-0 text-left disabled:cursor-default"><strong className="block text-sm text-[#35242c]">{row.inventory_item_name || 'Inventory item'}</strong><small className="mt-1 block text-xs text-[#806d73]">On hand {Number(row.current_stock || 0).toFixed(1)} · reorder at {Number(row.reorder_level || 0).toFixed(1)}</small></button><div className="min-w-[210px] text-right"><strong className="block text-sm text-[#35242c]">Order {Number(row.suggested_quantity || 0).toFixed(1)}</strong>{localAuthority ? <div className="mt-2 space-y-2 text-left"><label className="block text-xs font-bold text-[#713f35]">Preferred supplier<select aria-label={`Supplier for ${row.inventory_item_name || 'inventory item'}`} value={localSupplierId} disabled={saving || Boolean(pendingPurchase)} onChange={event => chooseLocalSupplier(row, row._idx, event.target.value)} className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-2 py-1.5 text-sm font-semibold text-[#35242c] disabled:opacity-50"><option value="">Choose supplier…</option>{suppliers.map(supplierOption => <option key={supplierOption.id} value={supplierOption.id}>{supplierOption.name}</option>)}</select></label><label className="block text-xs font-bold text-[#713f35]">Unit cost for this order<input aria-label={`Unit cost for ${row.inventory_item_name || 'inventory item'}`} type="number" min="0" step="0.0001" value={localUnitCost} disabled={saving || Boolean(pendingPurchase)} onChange={event => setUnitCostByItem(current => ({ ...current, [row.inventory_item_id]: event.target.value }))} className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-2 py-1.5 text-sm font-semibold text-[#35242c] disabled:opacity-50" /></label><small className="block text-right text-xs text-[#806d73]">{PURCHASE_UNIT_COST.test(String(localUnitCost)) ? `${currency}${(Number(row.suggested_quantity) * Number(localUnitCost)).toFixed(2)} estimate` : 'Enter a valid unit cost'}</small></div> : row.supplier_id ? <small className="mt-1 block text-xs text-[#806d73]">{row.last_unit_cost ? `${currency}${(Number(row.suggested_quantity) * Number(row.last_unit_cost)).toFixed(2)}` : 'Cost not set'}</small> : suppliers.length ? <label className="mt-2 block text-left text-xs font-bold text-[#713f35]">Preferred supplier<select aria-label={`Preferred supplier for ${row.inventory_item_name || 'inventory item'}`} defaultValue="" disabled={saving} onChange={(event) => assignSupplier(row, event.target.value)} className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-2 py-1.5 text-sm font-semibold text-[#35242c] disabled:opacity-50"><option value="" disabled>Choose supplier…</option>{suppliers.map((supplierOption) => <option key={supplierOption.id} value={supplierOption.id}>{supplierOption.name}</option>)}</select></label> : <small className="mt-1 block text-xs font-semibold text-[#8b3027]">Add a supplier in Purchasing first.</small>}</div></div>})}</div></section>)}</div>
    </>}
  </div>
}
