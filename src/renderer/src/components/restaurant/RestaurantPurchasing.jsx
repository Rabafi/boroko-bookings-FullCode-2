// @ts-check
import { useState, useEffect, useMemo } from 'react'
import { AlertTriangle, CheckCircle2, ClipboardList, Download, Mail, Pencil, Plus, RefreshCw, Trash2, Truck, X } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl.js'
import { createBarLocalRestaurantStockApi } from './barLocalRestaurantStockApi.js'
import { createBarLocalPurchasingApi } from './barLocalPurchasingApi.js'

/**
 * Purchasing rows come from the current POS/database producers or the JSON IPC
 * snapshot. The assertions below describe fields the existing UI consumes;
 * neither Array.isArray nor these views validate external/cache/RPC row data.
 * @typedef {{id: string; name: string | null | undefined; contact_person: string | null | undefined; phone: string | null | undefined; email: string | null | undefined; address: string | null | undefined; payment_terms: string | null | undefined}} PurchasingSupplierExpectedView
 * @typedef {{id: string; name: string | null | undefined; unit: string | null | undefined; latest_unit_cost: string | number | null | undefined; unit_cost: string | number | null | undefined}} PurchasingInventoryItemExpectedView
 * @typedef {{product_id: string; conversion_version: number; base_unit: string; base_per_bottle: string | number | null; bottles_per_case: number | null; base_per_pour: string | number | null}} PurchaseReceiptConversionExpectedView
 * @typedef {{id: string; name: string | null | undefined; is_default: unknown; is_active: unknown}} PurchasingStockLocationExpectedView
 * @typedef {{id: string; inventory_item_id: string | null | undefined; description: string | null | undefined; quantity: string | number | null | undefined; unit_cost: string | number | null | undefined; total: string | number | null | undefined; unit: string | null | undefined}} PurchasingOrderItemExpectedView
 * @typedef {{receipt_line_id:string; purchase_order_line_id:string; product_id:string; stock_movement_id:string; quantity:string; unit_cost:string; lot_code:string|null; expires_on:string|null; line_subtotal:string; line_tax:string; line_total:string; case_conversion:Record<string, unknown>|null}} PurchasingReceiptLineExpectedView
 * @typedef {{receipt_id:string; received_on:string; supplier_reference:string|null; subtotal:string; tax_total:string; total:string; lines:PurchasingReceiptLineExpectedView[]}} PurchasingReceiptExpectedView
 * @typedef {{name: string | null | undefined; contact_person: string | null | undefined; phone: string | null | undefined; email: string | null | undefined}} PurchasingOrderSupplierExpectedView
 * The Main producer maps nested purchase-order items with `Array.isArray(...) ? ... : []`; this expected-data view reflects that output and does not validate IPC rows.
 * @typedef {{id: string; supplier_id: string | null | undefined; stock_location_id: string | null | undefined; status: string; order_date: string | null | undefined; expected_delivery: string | null | undefined; notes: string | null | undefined; total: string | number | null | undefined; created_at: string | null | undefined; updated_at: string | null | undefined; stock_location_name: string | null | undefined; supplier_name: string | null | undefined; supplier: PurchasingOrderSupplierExpectedView | null | undefined; items: PurchasingOrderItemExpectedView[]; receipts?:PurchasingReceiptExpectedView[]}} PurchasingOrderExpectedView
 * @typedef {{inventory_item_id: string; description: string; quantity: string | number; unit_cost: string | number}} PurchasingDraftItemExpectedView
 * @typedef {{supplier_id: string; stock_location_id: string; expected_delivery: string; notes: string; items: PurchasingDraftItemExpectedView[]}} PurchasingDraftExpectedView
 * @typedef {{name: string; contact_person: string; phone: string; email: string; address: string; payment_terms: string}} PurchasingSupplierFormExpectedView
 * @typedef {{suppliers: PurchasingSupplierExpectedView[]; orders: PurchasingOrderExpectedView[]; inventoryItems: PurchasingInventoryItemExpectedView[]; error?: unknown}} PurchasingSnapshotExpectedView
 * Mutation RPC and SQL failure producers use string error messages. The returned IPC payload is not validated; each local assertion below only reflects that producer contract for the Error constructor's message type.
 * @typedef {{success: boolean | undefined; error: unknown; reconciled: boolean | undefined; duplicate: boolean | undefined; canceled: boolean | undefined}} PurchasingMutationExpectedView
 */

const FIELD = 'mt-1 w-full rounded-xl border border-[#d7c9c8] bg-[#fffdfb] px-3 py-2.5 text-sm text-[#35242c] outline-none transition focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]'

export default function RestaurantPurchasing() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const canManageLocal = canAccessCapability(access, 'inventory.manage')
  const canApproveLocal = canAccessCapability(access, 'inventory.approve')
  const localScope = { businessId: String(settings?.lodge_id || user?.lodge_id || settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(user?.id || '') }
  const localStockApi = useMemo(() => {
    if (!localAuthority) return null
    try { return createBarLocalRestaurantStockApi(window.api?.barLocal, { businessId: settings?.lodge_id || user?.lodge_id || settings?.id, outletId: settings?.outlet_id, staffId: user?.id }) }
    catch { return null }
  }, [localAuthority, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id, user?.lodge_id])
  const currency = settings?.currency || 'P'
  const [suppliers, setSuppliers] = useState(/** @type {PurchasingSupplierExpectedView[]} */ ([]))
  const [inventoryItems, setInventoryItems] = useState(/** @type {PurchasingInventoryItemExpectedView[]} */ ([]))
  const [stockLocations, setStockLocations] = useState(/** @type {PurchasingStockLocationExpectedView[]} */ ([]))
  const [orders, setOrders] = useState(/** @type {PurchasingOrderExpectedView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('orders')
  const [showSupplierForm, setShowSupplierForm] = useState(false)
  const [showPOForm, setShowPOForm] = useState(false)
  const [detailOrder, setDetailOrder] = useState(/** @type {PurchasingOrderExpectedView | null} */ (null))
  const [editingOrder, setEditingOrder] = useState(/** @type {PurchasingOrderExpectedView | null} */ (null))
  const [editingSupplier, setEditingSupplier] = useState(/** @type {PurchasingSupplierExpectedView | null} */ (null))
  const [receivingOrder, setReceivingOrder] = useState(/** @type {PurchasingOrderExpectedView | null} */ (null))
  const [cancellingOrder, setCancellingOrder] = useState(/** @type {PurchasingOrderExpectedView | null} */ (null))
  const [cancelReason, setCancelReason] = useState('')
  const [receiptLocationId, setReceiptLocationId] = useState('')
  const [receiptLines, setReceiptLines] = useState(/** @type {{id:string; quantity:string; receipt_unit:'base'|'case'; expected_conversion_version:number|null; lot_code:string; expires_on:string}[]} */ ([]))
  const [receiptConversions, setReceiptConversions] = useState(/** @type {Record<string, PurchaseReceiptConversionExpectedView>} */ ({}))
  const [receiptConversionError, setReceiptConversionError] = useState('')
  const [receiptSnapshotVerified, setReceiptSnapshotVerified] = useState(false)
  const [loadingReceiptConversions, setLoadingReceiptConversions] = useState(false)
  const [supplierReference, setSupplierReference] = useState('')
  const [managerPin, setManagerPin] = useState('')
  const [pendingPurchase, setPendingPurchase] = useState(null)
  const [supplierForm, setSupplierForm] = useState(/** @type {PurchasingSupplierFormExpectedView} */ ({ name: '', contact_person: '', phone: '', email: '', address: '', payment_terms: '' }))
  const [poForm, setPoForm] = useState(/** @type {PurchasingDraftExpectedView} */ ({ supplier_id: '', stock_location_id: '', expected_delivery: '', notes: '', items: [{ inventory_item_id: '', description: '', quantity: '', unit_cost: '' }] }))
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionOrderId, setActionOrderId] = useState('')

  useEffect(() => { void loadData() }, [localAuthority, localStockApi])
  useEffect(() => {
    if ((!showSupplierForm && !showPOForm && !detailOrder) || saving) return undefined
    /** @param {KeyboardEvent} event */
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return
      setShowSupplierForm(false)
      setShowPOForm(false)
      setDetailOrder(null)
      setManagerPin('')
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [saving, showPOForm, showSupplierForm])

  async function loadData() {
    try {
      setLoading(true)
      setError('')
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local purchasing scope could not be verified. Sign in again before continuing.')
        setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
        const snapshot = await localStockApi.inventory.getPurchasingSnapshot()
        if (snapshot?.complete !== true) throw new Error('Local purchasing data is incomplete. Refresh before relying on it.')
        setSuppliers(snapshot.suppliers)
        setOrders(snapshot.orders)
        setInventoryItems(snapshot.inventoryItems)
        setStockLocations([{ id: settings?.outlet_id || '', name: 'This Bar outlet', is_default: true, is_active: true }])
        return
      }
      const [snapshot, locations] = await Promise.all([window.api.pos.getPurchasingSnapshot
        ? await window.api.pos.getPurchasingSnapshot()
        : await Promise.all([
          window.api.pos.getSuppliers(),
          window.api.pos.getPurchaseOrders ? window.api.pos.getPurchaseOrders() : Promise.resolve([]),
          window.api.inventory.getItems()
        ]).then(([suppliers, orders, inventoryItems]) => ({ suppliers, orders, inventoryItems })), window.api.pos.getRestaurantStockLocations()])
      // Main JSON-normalizes these containers; their row properties remain unvalidated.
      if ((/** @type {PurchasingSnapshotExpectedView} */ (snapshot))?.error) throw new Error(/** @type {string} */ ((/** @type {PurchasingSnapshotExpectedView} */ (snapshot)).error))
      setSuppliers(Array.isArray((/** @type {PurchasingSnapshotExpectedView} */ (snapshot))?.suppliers) ? /** @type {PurchasingSupplierExpectedView[]} */ ((/** @type {PurchasingSnapshotExpectedView} */ (snapshot)).suppliers) : [])
      setOrders(Array.isArray((/** @type {PurchasingSnapshotExpectedView} */ (snapshot))?.orders) ? /** @type {PurchasingOrderExpectedView[]} */ ((/** @type {PurchasingSnapshotExpectedView} */ (snapshot)).orders) : [])
      setInventoryItems(Array.isArray((/** @type {PurchasingSnapshotExpectedView} */ (snapshot))?.inventoryItems) ? /** @type {PurchasingInventoryItemExpectedView[]} */ ((/** @type {PurchasingSnapshotExpectedView} */ (snapshot)).inventoryItems) : [])
      setStockLocations(Array.isArray(locations) ? /** @type {PurchasingStockLocationExpectedView[]} */ (locations).filter((location) => location.is_active !== false) : [])
    } catch (err) {
      setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Purchasing data could not be loaded.')
    } finally {
      setLoading(false)
    }
  }

  /** @param {PurchasingOrderExpectedView} order */
  async function openOrderDetails(order) {
    if (!localAuthority) { setDetailOrder(order); return }
    try {
      setActionOrderId(`details:${order.id}`); setError('')
      const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
      const receipts = await api.getPurchaseOrderReceiptHistory(order)
      setDetailOrder({ ...order, receipts })
    } catch (err) {
      setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'Purchase-order receipt history could not be verified.')
    } finally { setActionOrderId('') }
  }

  async function saveSupplier() {
    if (localAuthority) {
      if (!canManageLocal) { setError('Your local Bar role cannot manage supplier records.'); return }
      try {
        setSaving(true); setError(''); setNotice('')
        const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
        await api.saveSupplier(window.localStorage, { ...supplierForm, id: editingSupplier?.id, version: editingSupplier?.version })
        setShowSupplierForm(false); setEditingSupplier(null)
        setSupplierForm({ name: '', contact_person: '', phone: '', email: '', address: '', payment_terms: '' })
        setNotice(`${supplierForm.name.trim()} was saved in the local Bar supplier list.`)
        await loadData()
      } catch (err) {
        setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
        setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'Supplier could not be saved locally.')
      } finally { setSaving(false) }
      return
    }
    if (!supplierForm.name.trim()) { setError('Enter the supplier name.'); return }
    try {
      setSaving(true); setError(''); setNotice('')
      const supplierData = {
        name: supplierForm.name.trim(),
        contact_person: supplierForm.contact_person.trim() || null,
        phone: supplierForm.phone.trim() || null,
        email: supplierForm.email.trim() || null,
        address: supplierForm.address.trim() || null,
        payment_terms: supplierForm.payment_terms.trim() || null
      }
      const result = /** @type {PurchasingMutationExpectedView} */ (editingSupplier
        ? await window.api.pos.updateSupplier(editingSupplier.id, supplierData)
        : await window.api.pos.createSupplier(supplierData))
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || `Supplier could not be ${editingSupplier ? 'updated' : 'created'}.`))
      setShowSupplierForm(false)
      setEditingSupplier(null)
      setSupplierForm({ name: '', contact_person: '', phone: '', email: '', address: '', payment_terms: '' })
      setNotice(`${supplierData.name} was ${editingSupplier ? 'updated' : 'added to Purchasing'}.`)
      await loadData()
    } catch (err) {
      setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Supplier could not be saved.')
    } finally { setSaving(false) }
  }

  async function savePO() {
    if (localAuthority) {
      if (!canManageLocal || !canApproveLocal) { setError('Your local Bar role needs purchasing and purchase-approval access to create a purchase order.'); return }
      if (!poForm.supplier_id) { setError('Choose a supplier for this purchase order.'); return }
      if (poForm.items.some(i => !i.inventory_item_id || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(String(i.quantity)) || Number(i.quantity) <= 0 || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/.test(String(i.unit_cost)) || Number(i.unit_cost) < 0)) { setError('Choose a stock item and enter a positive quantity and non-negative unit cost on every line.'); return }
      try {
        setSaving(true); setError(''); setNotice('')
        const supplier = suppliers.find((row) => row.id === poForm.supplier_id)
        if (!supplier) throw new Error('The selected supplier changed. Refresh purchasing records and try again.')
        const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
        await api.createPurchaseOrder(window.localStorage, {
          supplier_id: supplier.id, supplier_version: supplier.version, expected_delivery: poForm.expected_delivery || null,
          notes: poForm.notes, items: poForm.items
        }, managerPin)
        setManagerPin(''); setShowPOForm(false); setEditingOrder(null)
        setPoForm({ supplier_id: '', stock_location_id: '', expected_delivery: '', notes: '', items: [{ inventory_item_id: '', description: '', quantity: '', unit_cost: '' }] })
        setNotice('The manager-approved purchase order was created in the local Bar database. Receive the goods only after they arrive.')
        await loadData()
      } catch (err) {
        setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
        setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'Purchase order could not be created locally.')
      } finally { setSaving(false); setManagerPin('') }
      return
    }
    if (!poForm.supplier_id) { setError('Choose a supplier for this purchase order.'); return }
    if (!poForm.stock_location_id) { setError('Choose where the goods will physically be received.'); return }
    if (!poForm.items.some(i => i.inventory_item_id)) { setError('Add at least one inventory item to the purchase order.'); return }
    if (poForm.items.some(i => !i.inventory_item_id || Number(i.quantity) <= 0)) { setError('Choose a stock item and enter a positive quantity on every line.'); return }
    try {
      setSaving(true); setError(''); setNotice('')
      const payload = {
        supplier_id: poForm.supplier_id,
        stock_location_id: poForm.stock_location_id,
        expected_delivery: poForm.expected_delivery || null,
        notes: poForm.notes.trim() || null,
        items: poForm.items.filter(i => i.inventory_item_id).map(i => ({
          inventory_item_id: i.inventory_item_id,
          description: i.description.trim(),
          quantity: Number(i.quantity) || 1,
          unit_cost: Number(i.unit_cost) || 0
        }))
      }
      const result = /** @type {PurchasingMutationExpectedView} */ (editingOrder
        ? await window.api.pos.updatePurchaseOrderDraft(editingOrder.id, payload)
        : await window.api.pos.createPurchaseOrder(payload))
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || `Purchase order could not be ${editingOrder ? 'updated' : 'created'}.`))
      setShowPOForm(false)
      setEditingOrder(null)
      setPoForm({ supplier_id: '', stock_location_id: '', expected_delivery: '', notes: '', items: [{ inventory_item_id: '', description: '', quantity: '', unit_cost: '' }] })
      setNotice(editingOrder ? 'Draft purchase order updated. Review it before approval.' : 'Draft purchase order created. Review it before approval.')
      await loadData()
    } catch (err) {
      setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Purchase order could not be created.')
    } finally { setSaving(false) }
  }

  /** @param {string} orderId */
  async function approveOrder(orderId) {
    if (localAuthority) { setError('Purchase order approval is not connected to this local screen yet. No hosted request was made.'); return }
    try {
      setActionOrderId(orderId); setError(''); setNotice('')
      const result = /** @type {PurchasingMutationExpectedView} */ (await window.api.pos.approvePurchaseOrder(orderId))
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Purchase order could not be approved.'))
      setNotice('Purchase order approved. Receive it only after the goods arrive.')
      await loadData()
    } catch (err) {
      setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Purchase order could not be approved.')
    } finally { setActionOrderId('') }
  }

  /** @param {string} orderId @param {string} stockLocationId */
  async function receiveOrder(orderId, stockLocationId) {
    if (localAuthority) {
      if (!canManageLocal) { setError('Your local Bar role cannot receive stock against purchase orders.'); return }
      try {
        setSaving(true); setError(''); setNotice('')
        const order = orders.find((row) => row.id === orderId)
        if (!order) throw new Error('This purchase order changed. Refresh before recording a receipt.')
        const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
        const result = await api.receivePurchaseOrder(window.localStorage, order, { supplier_reference: supplierReference, lines: receiptLines })
        const convertedCases = Array.isArray(result?.result?.lines) ? result.result.lines.filter((line) => line?.receipt_unit === 'case') : []
        setNotice(`${result?.result?.status === 'received' ? 'All outstanding goods were received into this local Bar.' : 'The partial delivery was recorded.'} Stock and purchase records were updated atomically.${convertedCases.length ? ` ${convertedCases.length} case line(s) were converted with their saved versions into ${convertedCases.map((line) => `${line.base_quantity} ${line.base_unit}`).join(', ')}.` : ''}`)
        setReceivingOrder(null); setSupplierReference(''); setReceiptLines([]); setReceiptConversions({}); setReceiptConversionError(''); setReceiptSnapshotVerified(false); await loadData()
      } catch (err) {
        setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
        setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'Goods could not be received locally.')
      } finally { setSaving(false) }
      return
    }
    try {
      setActionOrderId(orderId); setError(''); setNotice('')
      const result = /** @type {PurchasingMutationExpectedView} */ (await window.api.pos.receivePurchaseOrder(orderId, stockLocationId))
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Goods could not be received.'))
      setNotice(result?.reconciled
        ? 'Receipt reconciled: missing stock and movement entries were restored.'
        : result?.duplicate
          ? 'This receipt is already fully recorded; stock was not changed again.'
          : 'Goods received and the authoritative stock movement was recorded.')
      setReceivingOrder(null); await loadData()
    } catch (err) {
      setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Goods could not be received.')
    } finally { setActionOrderId('') }
  }

  async function cancelOrder() {
    if (!localAuthority || !cancellingOrder) return
    if (!canManageLocal) { setError('Your local Bar role cannot cancel purchase orders.'); return }
    if (!cancelReason.trim()) { setError('Enter the reason this purchase order is being cancelled.'); return }
    try {
      setSaving(true); setError(''); setNotice('')
      const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
      await api.cancelPurchaseOrder(window.localStorage, cancellingOrder, cancelReason, managerPin)
      setNotice(`Purchase order ${cancellingOrder.id.slice(0, 8)} was cancelled in the local Bar database with the reason recorded for audit.`)
      setCancellingOrder(null); setCancelReason(''); setManagerPin('')
      await loadData()
    } catch (err) {
      setPendingPurchase(createBarLocalPurchasingApi(window.api?.barLocal, localScope).pending(window.localStorage))
      setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'The purchase order could not be cancelled locally.')
    } finally { setSaving(false); setManagerPin('') }
  }

  /** @param {string} orderId */
  async function savePurchaseOrderPdf(orderId) {
    if (localAuthority) { setError('Purchase order PDF export is not connected to the local Bar database.'); return }
    try {
      setActionOrderId(`pdf:${orderId}`); setError(''); setNotice('')
      const result = /** @type {PurchasingMutationExpectedView} */ (await window.api.pos.savePurchaseOrderPdf(orderId))
      if (result?.success === false && !result?.canceled) throw new Error(/** @type {string} */ (result.error || 'Purchase order PDF could not be saved.'))
      if (result?.success) setNotice('Purchase order PDF saved. It is ready to send to the supplier.')
    } catch (err) { setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Purchase order PDF could not be saved.') }
    finally { setActionOrderId('') }
  }

  /** @param {string} orderId */
  async function emailPurchaseOrder(orderId) {
    if (localAuthority) { setError('Supplier email is unavailable in local Bar mode. No hosted request was made.'); return }
    try {
      setActionOrderId(`email:${orderId}`); setError(''); setNotice('')
      const result = /** @type {PurchasingMutationExpectedView} */ (await window.api.pos.sendPurchaseOrderEmail(orderId))
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Purchase order email could not be sent.'))
      setNotice('Purchase order emailed to the supplier with the PDF attached.')
    } catch (err) { setError(/** @type {string} */ ((/** @type {{message?: unknown} | null | undefined} */ (err))?.message) || 'Purchase order email could not be sent.') }
    finally { setActionOrderId('') }
  }

  /** @param {string} s */
  const statusBadge = (s) => {
    /** @type {Record<string, string>} */
    const colors = {
      draft: 'bg-gray-100 text-gray-600',
      pending: 'bg-amber-100 text-amber-700',
      approved: 'bg-blue-100 text-blue-700',
      partially_received: 'bg-amber-100 text-amber-700',
      received: 'bg-emerald-100 text-emerald-700',
      cancelled: 'bg-red-100 text-red-700'
    }
    return colors[s] || 'bg-gray-100 text-gray-600'
  }

  /** @param {PurchasingSupplierExpectedView | null} [supplier] */
  const startSupplierForm = (supplier = null) => {
    setError('')
    setEditingSupplier(supplier)
    setSupplierForm(supplier ? {
      name: supplier.name || '', contact_person: supplier.contact_person || '', phone: supplier.phone || '',
      email: supplier.email || '', address: supplier.address || '', payment_terms: supplier.payment_terms || ''
    } : { name: '', contact_person: '', phone: '', email: '', address: '', payment_terms: '' })
    setShowSupplierForm(true)
  }

  /** @param {PurchasingOrderExpectedView | null} [order] */
  const startPurchaseOrderForm = (order = null) => {
    setError(''); setEditingOrder(order)
    setManagerPin('')
    setPoForm(order ? {
      supplier_id: order.supplier_id || '', stock_location_id: order.stock_location_id || '', expected_delivery: order.expected_delivery ? String(order.expected_delivery).slice(0, 10) : '', notes: order.notes || '',
      items: order.items?.length ? order.items.map((item) => ({ inventory_item_id: item.inventory_item_id || '', description: item.description || '', quantity: item.quantity ?? '', unit_cost: item.unit_cost ?? '' })) : [{ inventory_item_id: '', description: '', quantity: '', unit_cost: '' }]
    } : { supplier_id: '', stock_location_id: stockLocations.find((location) => location.is_default)?.id || '', expected_delivery: '', notes: '', items: [{ inventory_item_id: '', description: '', quantity: '', unit_cost: '' }] })
    setShowPOForm(true)
  }

  /** @param {PurchasingOrderExpectedView} order */
  const startReceipt = async (order) => {
    setError(''); setReceivingOrder(order)
    setReceiptLocationId(order.stock_location_id || stockLocations.find((location) => location.is_default)?.id || '')
    setSupplierReference('')
    setReceiptLines((order.items || []).filter((item) => Number(item.quantity_remaining ?? item.quantity) > 0).map((item) => ({ id: item.id, quantity: String(item.quantity_remaining ?? item.quantity), receipt_unit: 'base', expected_conversion_version: null, lot_code: '', expires_on: '' })))
    setReceiptConversions({}); setReceiptConversionError(''); setReceiptSnapshotVerified(!localAuthority)
    if (localAuthority) {
      setLoadingReceiptConversions(true)
      try {
        const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope)
        const snapshot = await api.getPurchaseReceiptConversions(order)
        setReceiptSnapshotVerified(true)
        const verified = /** @type {Record<string, PurchaseReceiptConversionExpectedView>} */ ({})
        for (const [productId, conversion] of snapshot.conversions) {
          if (conversion.conversion_version > 0) verified[productId] = conversion
        }
        setReceiptConversions(verified)
        if (snapshot.conversion_error) setReceiptConversionError(snapshot.conversion_error)
        const detailsByLine = new Map(snapshot.order_lines.map(line => [line.id, line]))
        setReceivingOrder(current => current?.id === order.id ? {
          ...current,
          items: current.items.map(item => {
            const currentLine = detailsByLine.get(item.id)
            return currentLine ? { ...item, unit: currentLine.base_unit, quantity_remaining: currentLine.quantity_remaining } : item
          })
        } : current)
      } catch (err) {
        setReceiptConversionError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'Saved case conversions could not be verified. You can still receive in the purchase order base unit.')
      } finally { setLoadingReceiptConversions(false) }
    }
  }

  return (
    <div className="mx-auto max-w-7xl py-2">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4 rounded-[22px] border border-[#49303a] bg-[linear-gradient(135deg,#30212a,#56323b)] p-5 text-white shadow-[0_12px_28px_rgba(58,33,44,.18)]">
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-[.14em] text-white/60">Inventory control</p><h1 className="mt-1 text-2xl font-black">Purchasing desk</h1>
          <p className="mt-1 text-sm text-white/70">Suppliers, purchase orders and receiving—kept separate from live service stock.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tab === 'suppliers' && (!localAuthority || canManageLocal) ? (
            <button type="button" onClick={() => startSupplierForm()} className="flex items-center gap-1.5 rounded-xl bg-[#e8994e] px-3 py-2.5 text-sm font-extrabold text-[#2a1c23] shadow-md">
              <Plus size={14} /> Add supplier
            </button>
          ) : (
            (!localAuthority || (canManageLocal && canApproveLocal)) && <button type="button" disabled={!inventoryItems.length || !suppliers.length} title={!inventoryItems.length ? 'Add an inventory item in Stock Control first' : !suppliers.length ? 'Add a supplier before creating a purchase order' : undefined} onClick={() => startPurchaseOrderForm()} className="flex items-center gap-1.5 rounded-xl bg-[#e8994e] px-3 py-2.5 text-sm font-extrabold text-[#2a1c23] shadow-md disabled:cursor-not-allowed disabled:opacity-50">
              <Plus size={14} /> {localAuthority ? 'Create approved purchase order' : 'New purchase order'}
            </button>
          )}
          <button type="button" onClick={() => { void loadData() }} disabled={loading} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold text-white disabled:opacity-50"><RefreshCw className={loading ? 'animate-spin' : ''} size={14}/> {loading ? 'Refreshing…' : 'Reload purchasing data'}</button>
        </div>
      </div>

      {(notice || error) && <div role={error ? 'alert' : 'status'} className={`mb-5 flex items-start gap-2 rounded-2xl border px-4 py-3 text-sm font-semibold ${error ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : 'border-[#a7d8bf] bg-[#eaf8f0] text-[#17613f]'}`}>{error ? <AlertTriangle className="mt-0.5 shrink-0" size={17}/> : <CheckCircle2 className="mt-0.5 shrink-0" size={17}/>}<span>{error || notice}</span></div>}
      {localAuthority && <div role="status" className="mb-5 rounded-xl border border-[#d6e8db] bg-[#edf8f0] px-4 py-3 text-sm font-semibold text-[#27543a]">Purchasing uses the local Bar database. Supplier changes, manager-approved orders and partial or full receipts are recorded locally. PDF export and supplier email remain unavailable here.</div>}
      {localAuthority && pendingPurchase && <div role="status" className="mb-5 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">A purchasing operation has an uncertain result. Retry this exact operation before starting another change.<button type="button" onClick={async () => { try { const api = createBarLocalPurchasingApi(window.api?.barLocal, localScope); const pending = api.pending(window.localStorage); await api.retry(window.localStorage); setPendingPurchase(null); if (pending?.command === 'supplier.upsert') { setShowSupplierForm(false); setEditingSupplier(null) } if (pending?.command === 'purchase_order.create') { setShowPOForm(false); setEditingOrder(null); setManagerPin('') } if (pending?.command === 'purchase_order.receive') { setReceivingOrder(null); setReceiptLines([]); setReceiptConversions({}); setReceiptConversionError(''); setReceiptSnapshotVerified(false); setSupplierReference('') } if (pending?.command === 'purchase_order.cancel') { setCancellingOrder(null); setCancelReason(''); setManagerPin('') } setNotice('The saved local purchasing operation was confirmed.'); await loadData() } catch (err) { setError(/** @type {string} */ (/** @type {{message?: unknown}} */ (err)?.message) || 'The saved purchasing operation remains unresolved.') } }} className="ml-3 rounded bg-amber-800 px-3 py-1 font-semibold text-white">Retry same operation</button></div>}
      {!loading && !inventoryItems.length && <div className="mb-5 flex items-start gap-2 rounded-2xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]"><AlertTriangle className="mt-0.5 shrink-0" size={17}/><span>Add the ingredients and supplies you buy in Stock Control before creating a purchase order. This keeps receiving linked to the stock ledger.</span></div>}

      {/* Tab bar */}
      <div className="mb-5 flex w-fit gap-1 rounded-2xl border border-[#decfd0] bg-[#f5ece8] p-1.5">
        {['orders', 'suppliers'].map(t => (
          <button type="button" key={t} onClick={() => setTab(t)} className={`rounded-xl px-4 py-2.5 text-sm font-extrabold transition ${tab === t ? 'bg-[#35242c] text-white shadow-md' : 'text-[#7a626b] hover:bg-white'}`}>
            {t === 'orders' ? `Purchase Orders (${orders.length})` : `Suppliers (${suppliers.length})`}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
        </div>
      ) : tab === 'orders' ? (
        orders.length === 0 ? (
          <div className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-12 text-center shadow-[0_12px_28px_rgba(65,38,48,.08)]">
            <Truck size={40} className="mx-auto mb-3 text-[#c8784c]" /><p className="mb-2 text-lg font-black text-[#35242c]">No purchase orders</p><p className="text-sm text-[#806d73]">{localAuthority ? 'Create a manager-approved order, then record each delivery only after the goods physically arrive.' : 'Create a draft, approve it, then receive only when goods physically arrive.'}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {orders.map(o => (
              <div key={o.id} className="rounded-2xl border border-[#decfd0] bg-[#fffaf7] p-5 shadow-[0_8px_18px_rgba(65,38,48,.06)]">
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm">Purchase order</span>
                      <span className={`text-xs px-2 py-0.5 rounded ${statusBadge(o.status)}`}>{o.status}</span>
                    </div>
                    <div className="text-xs text-gray-500 mt-1">
                      {o.supplier?.name || o.supplier_name || 'No supplier'} {o.created_at ? `· ${new Date(o.created_at).toLocaleDateString()}` : ''}
                      {o.total ? ` · ${currency}${Number(o.total).toFixed(2)}` : ''}
                    </div>
                    <p className="mt-1 text-xs font-semibold text-[#6d565e]">Receive into: {o.stock_location_name || 'Shared business stock'}</p>
                    {o.items?.length > 0 && <p className="mt-2 text-xs font-semibold text-[#6d565e]">{o.items.slice(0, 2).map((item) => `${item.description} × ${item.quantity}`).join(' · ')}{o.items.length > 2 ? ` · +${o.items.length - 2} more` : ''}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={actionOrderId === `details:${o.id}`} onClick={() => void openOrderDetails(o)} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35] disabled:opacity-50"><ClipboardList size={13} /> {actionOrderId === `details:${o.id}` ? 'Loading details…' : 'View details'}</button>
                    {!localAuthority && o.status === 'draft' && (
                      <><button type="button" disabled={actionOrderId === o.id} onClick={() => startPurchaseOrderForm(o)} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35] disabled:opacity-55"><Pencil size={13} /> Edit draft</button><button type="button" disabled={actionOrderId === o.id} onClick={() => approveOrder(o.id)} className="rounded-lg bg-[#e8994e] px-3 py-2 text-xs font-extrabold text-[#2a1c23] disabled:opacity-55">{actionOrderId === o.id ? 'Approving…' : 'Approve'}</button></>
                    )}
                    {(!localAuthority || canManageLocal) && ['approved', 'partially_received'].includes(o.status) && (
                      <button type="button" disabled={actionOrderId === o.id} onClick={() => startReceipt(o)} className="rounded-lg bg-[#285f4b] px-3 py-2 text-xs font-extrabold text-white disabled:opacity-55">{actionOrderId === o.id ? 'Receiving…' : 'Receive goods'}</button>
                    )}
                    {localAuthority && canManageLocal && o.status === 'approved' && (
                      <button type="button" disabled={saving || Boolean(pendingPurchase)} onClick={() => { setCancellingOrder(o); setCancelReason(''); setManagerPin(''); setError('') }} className="rounded-lg border border-[#e3b8ad] bg-white px-3 py-2 text-xs font-extrabold text-[#8b3027] disabled:opacity-55">Cancel order</button>
                    )}
                    {!localAuthority && o.status === 'received' && (
                      <button type="button" disabled={actionOrderId === o.id} onClick={() => startReceipt(o)} className="rounded-lg border border-[#9ccbb3] bg-[#eef8f2] px-3 py-2 text-xs font-extrabold text-[#17613f] disabled:opacity-55">{actionOrderId === o.id ? 'Checking…' : 'Verify receipt'}</button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : (
        suppliers.length === 0 ? (
          <div className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-12 text-center shadow-[0_12px_28px_rgba(65,38,48,.08)]"><p className="mb-2 text-lg font-black text-[#35242c]">No suppliers configured</p><p className="text-sm text-[#806d73]">Add suppliers before creating purchasing relationships or suggestions.</p>
          </div>
        ) : (
          <div className="divide-y overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
            {suppliers.map(s => (
              <div key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div>
                  <div className="font-medium text-sm">{s.name}</div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {[s.contact_person, s.phone, s.email, s.payment_terms].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {(!localAuthority || canManageLocal) && <button type="button" onClick={() => startSupplierForm(s)} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#713f35]"><Pencil size={13} /> Edit</button>}
              </div>
            ))}
          </div>
        )
      )}

      {/* Supplier form modal */}
      {detailOrder && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailOrder(null) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="purchase-order-details-title" className="w-full max-w-xl rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Purchase order details</p><h2 id="purchase-order-details-title" className="mt-1 text-xl font-black text-[#35242c]">{detailOrder.supplier?.name || 'Supplier not recorded'}</h2><p className="mt-1 text-sm text-[#806d73]">{detailOrder.created_at ? new Date(detailOrder.created_at).toLocaleDateString() : 'Date unavailable'} · {detailOrder.status}</p><p className="mt-1 text-sm font-bold text-[#604a52]">Receiving location: {detailOrder.stock_location_name || 'Shared business stock'}</p></div>
              <button type="button" aria-label="Close purchase order details" onClick={() => setDetailOrder(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] hover:border-[#d87945]"><X size={18} /></button>
            </div>
            <div className="mt-5 overflow-hidden rounded-xl border border-[#eadedb] bg-white">
              {detailOrder.items?.length ? detailOrder.items.map((item) => { const recordedTotal = item.total === null || item.total === undefined || item.total === '' ? null : Number(item.total); return <div key={item.id} className="flex items-center justify-between gap-4 border-b border-[#f0e6e2] px-4 py-3 last:border-0"><div><p className="text-sm font-bold text-[#35242c]">{item.description}</p><p className="mt-0.5 text-xs text-[#806d73]">{item.quantity} {item.unit || 'units'} × {item.unit_cost === null || item.unit_cost === undefined || item.unit_cost === '' || !Number.isFinite(Number(item.unit_cost)) ? 'Unit cost unavailable' : `${currency}${Number(item.unit_cost).toFixed(2)}`}</p></div><span className="text-sm font-extrabold text-[#35242c]">{Number.isFinite(/** @type {number} */ (recordedTotal)) ? `${currency}${/** @type {number} */ (recordedTotal).toFixed(2)}` : 'Amount unavailable'}</span></div> }) : <p className="px-4 py-5 text-sm text-[#806d73]">No stock lines were saved on this purchase order.</p>}
            </div>
            {localAuthority && <section className="mt-5 rounded-xl border border-[#eadedb] bg-white p-4"><h3 className="text-sm font-extrabold text-[#35242c]">Receipt history</h3>{detailOrder.receipts?.length ? <div className="mt-3 space-y-3">{detailOrder.receipts.map(receipt => <article key={receipt.receipt_id} className="rounded-lg bg-[#fffaf7] p-3"><div className="flex flex-wrap justify-between gap-2 text-xs"><strong className="text-[#35242c]">Received {receipt.received_on}</strong><span className="text-[#604a52]">Total {currency} {receipt.total}{receipt.supplier_reference ? ` · Reference ${receipt.supplier_reference}` : ''}</span></div><div className="mt-2 space-y-2">{receipt.lines.map(line => { const item = detailOrder.items.find(row => row.id === line.purchase_order_line_id); const conversion = line.case_conversion; return <div key={line.receipt_line_id} className="border-t border-[#eadedb] pt-2"><p className="text-xs font-bold text-[#35242c]">{item?.description || 'Stock item'}</p>{conversion ? <><p className="mt-1 text-xs text-[#604a52]">{String(conversion.case_quantity)} case(s) → {String(conversion.bottle_quantity)} bottles → {String(conversion.base_quantity)} {String(conversion.base_unit)} · measured pours {String(conversion.equivalent_pours)} · conversion v{String(conversion.conversion_version)}</p><p className="mt-1 text-[11px] text-[#806d73]">Frozen base-unit cost {currency} {line.unit_cost} / {String(conversion.base_unit)} · derived case cost {currency} {String(conversion.case_unit_cost)} · stock-cost subtotal before tax {currency} {String(conversion.total_cost)}</p><p className="mt-1 break-all text-[11px] text-[#806d73]">Lot {line.lot_code || 'code not supplied'} · stock lot {String(conversion.stock_lot_id)} · movement {line.stock_movement_id}</p></> : <p className="mt-1 text-xs text-[#604a52]">Received {line.quantity} {item?.unit || 'base units'} · frozen unit cost {currency} {line.unit_cost} · lot {line.lot_code || 'code not supplied'} · movement {line.stock_movement_id}</p>}</div> })}</div></article>)}</div> : <p className="mt-2 text-xs text-[#806d73]">No receipts have been recorded for this order.</p>}</section>}
            {detailOrder.notes && <p className="mt-4 rounded-xl bg-[#f5ece8] px-3 py-2 text-sm text-[#604a52]"><span className="font-extrabold">Notes: </span>{detailOrder.notes}</p>}
            <div className="mt-5 flex justify-between border-t border-[#eadedb] pt-4 text-base font-black text-[#35242c]"><span>Order total</span><span>{detailOrder.total === null || detailOrder.total === undefined || detailOrder.total === '' || !Number.isFinite(Number(detailOrder.total)) ? 'Amount unavailable' : `${currency}${Number(detailOrder.total).toFixed(2)}`}</span></div>
            {!localAuthority && <div className="mt-5 flex flex-wrap gap-2 border-t border-[#eadedb] pt-4">
              <button type="button" disabled={actionOrderId === `pdf:${detailOrder.id}`} onClick={() => savePurchaseOrderPdf(detailOrder.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-[#d9b59e] bg-white px-3 py-2.5 text-sm font-extrabold text-[#713f35] disabled:opacity-50"><Download size={15}/>{actionOrderId === `pdf:${detailOrder.id}` ? 'Saving PDF…' : 'Download PDF'}</button>
              <button type="button" disabled={detailOrder.status !== 'approved' || !detailOrder.supplier?.email || actionOrderId === `email:${detailOrder.id}`} onClick={() => emailPurchaseOrder(detailOrder.id)} title={detailOrder.status !== 'approved' ? 'Approve the PO before sending it.' : !detailOrder.supplier?.email ? 'Add the supplier email in Purchasing first.' : undefined} className="inline-flex items-center gap-1.5 rounded-xl bg-[#e8994e] px-3 py-2.5 text-sm font-extrabold text-[#2a1c23] disabled:cursor-not-allowed disabled:opacity-50"><Mail size={15}/>{actionOrderId === `email:${detailOrder.id}` ? 'Sending…' : 'Email supplier'}</button>
              {(detailOrder.status !== 'approved' || !detailOrder.supplier?.email) && <p className="basis-full text-xs font-semibold text-[#806d73]">{detailOrder.status !== 'approved' ? 'Approve the PO before it can be emailed.' : 'Add the supplier email in Purchasing to send directly.'}</p>}
            </div>}
          </div>
        </div>
      )}

      {receivingOrder && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) { setReceivingOrder(null); setSupplierReference(''); setReceiptLines([]); setReceiptConversions({}); setReceiptConversionError(''); setReceiptSnapshotVerified(false) } }}>
          <div role="dialog" aria-modal="true" aria-labelledby="receipt-location-title" className="w-full max-w-xl rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl">
            <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Confirm physical receipt</p><h2 id="receipt-location-title" className="mt-1 text-xl font-black text-[#35242c]">Where did these goods arrive?</h2>
            <p className="mt-2 text-sm text-[#806d73]">{localAuthority ? 'Enter the quantities physically delivered. You can record a partial delivery; local stock changes atomically with the receipt.' : 'This records the actual physical stock location for this approved purchase order. It is separate from the Till that will sell the goods.'}</p>
            {!localAuthority && <label className="mt-5 block text-sm font-bold text-[#5d464e]">Receiving stock location<select value={receiptLocationId} onChange={(event) => setReceiptLocationId(event.target.value)} className={FIELD}><option value="">Choose receiving location</option>{stockLocations.filter((location) => location.is_active !== false).map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
            {localAuthority && <div className="mt-4 space-y-3"><label className="block text-sm font-bold text-[#5d464e]">Supplier invoice / delivery reference<input value={supplierReference} onChange={event => setSupplierReference(event.target.value)} className={FIELD} maxLength={120} placeholder="Optional reference"/></label>{loadingReceiptConversions && <p role="status" className="rounded-lg bg-[#f6eee9] p-3 text-xs text-[#604a52]">Checking saved case conversions for this Bar outlet…</p>}{receiptConversionError && <p role="status" className="rounded-lg border border-[#efd09e] bg-[#fff3df] p-3 text-xs text-[#794017]">{receiptSnapshotVerified ? <>Case receiving is unavailable because the saved conversion snapshot could not be verified: {receiptConversionError} Base-unit receipt remains available.</> : <>The current purchase-order snapshot could not be verified: {receiptConversionError} No receipt was sent. Refresh purchasing before continuing.</>}</p>}{receiptLines.map((line, index) => {
              const item = receivingOrder.items.find(row => row.id === line.id)
              const conversion = item ? receiptConversions[item.inventory_item_id] : null
              const caseSelected = line.receipt_unit === 'case'
              const basePerCase = conversion ? Number(conversion.base_per_bottle) * Number(conversion.bottles_per_case) : 0
              const basePreview = Number(line.quantity) * basePerCase
              const caseCostPreview = Number(item?.unit_cost) * basePerCase
              return <div key={line.id} className="rounded-xl border border-[#eadedb] bg-white/60 p-3"><strong className="text-sm text-[#35242c]">{item?.description || 'Stock item'}</strong><p className="text-xs text-[#806d73]">Outstanding: {item?.quantity_remaining ?? '—'} {item?.unit || 'base units'}</p>{conversion && <label className="mt-2 block text-xs font-bold text-[#806d73]">Receive this line as<select value={line.receipt_unit} onChange={event => setReceiptLines(receiptLines.map((row, i) => i === index ? { ...row, receipt_unit: event.target.value === 'case' ? 'case' : 'base', expected_conversion_version: event.target.value === 'case' ? conversion.conversion_version : null, quantity: '' } : row))} className={FIELD}><option value="base">Base quantity ({conversion.base_unit})</option><option value="case">Whole cases · saved conversion v{conversion.conversion_version}</option></select></label>}<p className="mt-1 text-[11px] text-[#806d73]">Purchase order quantities and unit cost remain in {item?.unit || 'the product base unit'}.</p><div className="mt-2 grid grid-cols-2 gap-2"><label className="text-xs font-bold text-[#806d73]">{caseSelected ? 'Whole cases delivered' : `Delivered quantity (${item?.unit || 'base units'})`}<input type="number" min="0" step={caseSelected ? '1' : '0.000001'} value={line.quantity} onChange={event => setReceiptLines(receiptLines.map((row, i) => row.id === line.id ? { ...row, quantity: event.target.value } : row))} className={FIELD}/></label><label className="text-xs font-bold text-[#806d73]">Lot / batch code (optional)<input value={line.lot_code} onChange={event => setReceiptLines(receiptLines.map((row, i) => row.id === line.id ? { ...row, lot_code: event.target.value } : row))} maxLength={80} className={FIELD}/></label><label className="col-span-2 text-xs font-bold text-[#806d73]">Expiry date (optional)<input type="date" value={line.expires_on} onChange={event => setReceiptLines(receiptLines.map((row, i) => row.id === line.id ? { ...row, expires_on: event.target.value } : row))} className={FIELD}/></label></div>{caseSelected && conversion && <p className="mt-2 rounded-lg bg-[#f6eee9] p-2 text-xs text-[#604a52]">Preview only: {line.quantity || '0'} case(s) × {conversion.bottles_per_case} bottles × {conversion.base_per_bottle} {conversion.base_unit} = {Number.isFinite(basePreview) ? basePreview.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '—'} {conversion.base_unit}. At the saved base-unit cost, the derived case cost is about {currency} {Number.isFinite(caseCostPreview) ? caseCostPreview.toFixed(2) : '—'}. Version {conversion.conversion_version} will be checked again by the local service.</p>}</div>
            })}</div>}
            <div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => { setReceivingOrder(null); setReceiptConversions({}); setReceiptConversionError(''); setReceiptSnapshotVerified(false) }} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52]">Cancel</button><button type="button" disabled={saving || loadingReceiptConversions || (localAuthority ? (!receiptSnapshotVerified || !receiptLines.some(line => Number(line.quantity) > 0)) : !receiptLocationId)} onClick={() => receiveOrder(receivingOrder.id, receiptLocationId)} className="flex-1 rounded-xl bg-[#285f4b] px-4 py-2.5 text-sm font-extrabold text-white disabled:opacity-50">{saving ? 'Receiving…' : 'Confirm receipt'}</button></div>
          </div>
        </div>
      )}

      {cancellingOrder && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) { setCancellingOrder(null); setCancelReason(''); setManagerPin('') } }}>
          <div role="dialog" aria-modal="true" aria-labelledby="cancel-po-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a34d3c]">Irreversible purchasing action</p>
                <h2 id="cancel-po-title" className="mt-1 text-xl font-black text-[#35242c]">Cancel purchase order</h2>
                <p className="mt-1 text-sm text-[#806d73]">{cancellingOrder.supplier?.name || cancellingOrder.supplier_name || 'Supplier'} · {currency}{Number(cancellingOrder.total || 0).toFixed(2)}</p>
              </div>
              <button type="button" disabled={saving} aria-label="Close cancellation" onClick={() => { setCancellingOrder(null); setCancelReason(''); setManagerPin('') }} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18} /></button>
            </div>
            <p className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] p-3 text-sm text-[#8b3027]">This cancels the approved order in the local Bar database. It cannot be received afterwards, and the reason is kept for audit. No supplier email is sent — email is unavailable in local Bar mode.</p>
            <label className="mt-4 block text-sm font-bold text-[#5d464e]">Reason for cancellation<textarea required value={cancelReason} onChange={(event) => { setCancelReason(event.target.value); setError('') }} className={`${FIELD} min-h-24 resize-y`} maxLength={500} placeholder="For example: supplier discontinued the item" /></label>
            <label className="mt-4 block text-sm font-bold text-[#5d464e]">Approving manager PIN<input required type="password" inputMode="numeric" autoComplete="current-password" value={managerPin} onChange={(event) => { setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 12)); setError('') }} className={FIELD} placeholder="4–12 digits" /><span className="mt-1 block text-xs font-normal text-[#806d73]">A different manager’s PIN is required. It is used once to approve this exact cancellation.</span></label>
            <div className="mt-6 flex gap-3">
              <button type="button" disabled={saving} onClick={() => { setCancellingOrder(null); setCancelReason(''); setManagerPin('') }} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Keep order</button>
              <button type="button" disabled={saving || !cancelReason.trim() || Boolean(pendingPurchase)} onClick={cancelOrder} className="flex-1 rounded-xl bg-[#8b3027] px-4 py-2.5 text-sm font-extrabold text-white disabled:opacity-50">{saving ? 'Cancelling…' : 'Confirm cancellation'}</button>
            </div>
          </div>
        </div>
      )}

      {showSupplierForm && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setShowSupplierForm(false) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="supplier-dialog-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Purchasing partner</p><h2 id="supplier-dialog-title" className="mt-1 text-xl font-black text-[#35242c]">{editingSupplier ? 'Edit supplier' : 'Add supplier'}</h2></div>
              <button type="button" disabled={saving} aria-label="Close supplier dialog" onClick={() => { setShowSupplierForm(false); setEditingSupplier(null) }} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] hover:border-[#d87945] disabled:opacity-50"><X size={18} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-sm font-bold text-[#5d464e]">Supplier name *</label>
                <input autoFocus value={supplierForm.name} onChange={e => setSupplierForm({ ...supplierForm, name: e.target.value })} className={FIELD} placeholder="Supplier name" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-bold text-[#5d464e]">Contact person</label>
                  <input value={supplierForm.contact_person} onChange={e => setSupplierForm({ ...supplierForm, contact_person: e.target.value })} className={FIELD} />
                </div>
                <div>
                  <label className="text-sm font-bold text-[#5d464e]">Phone</label>
                  <input type="tel" value={supplierForm.phone} onChange={e => setSupplierForm({ ...supplierForm, phone: e.target.value })} className={FIELD} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-bold text-[#5d464e]">Email</label>
                  <input type="email" value={supplierForm.email} onChange={e => setSupplierForm({ ...supplierForm, email: e.target.value })} className={FIELD} />
                </div>
                {!localAuthority && <div>
                  <label className="text-sm font-bold text-[#5d464e]">Payment terms</label>
                  <input value={supplierForm.payment_terms} onChange={e => setSupplierForm({ ...supplierForm, payment_terms: e.target.value })} className={FIELD} placeholder="Cash on delivery, 30 days…" />
                </div>}
              </div>
              <div><label className="text-sm font-bold text-[#5d464e]">Address</label><input value={supplierForm.address} onChange={e => setSupplierForm({ ...supplierForm, address: e.target.value })} className={FIELD} placeholder="Delivery or trading address" /></div>
            </div>
            <div className="flex gap-3 mt-6">
              <button type="button" disabled={saving} onClick={() => { setShowSupplierForm(false); setEditingSupplier(null) }} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button>
              <button type="button" onClick={saveSupplier} disabled={saving || !supplierForm.name.trim()} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Saving…' : editingSupplier ? 'Save changes' : 'Save supplier'}</button>
            </div>
          </div>
        </div>
      )}

      {/* PO form modal */}
      {showPOForm && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) { setShowPOForm(false); setEditingOrder(null) } }}>
          <div role="dialog" aria-modal="true" aria-labelledby="purchase-order-dialog-title" className="max-h-[86vh] w-full max-w-2xl overflow-y-auto rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Controlled purchasing</p><h2 id="purchase-order-dialog-title" className="mt-1 text-xl font-black text-[#35242c]">{editingOrder ? 'Edit draft purchase order' : 'New purchase order'}</h2></div>
              <button type="button" disabled={saving} aria-label="Close purchase order dialog" onClick={() => { setShowPOForm(false); setEditingOrder(null); setManagerPin('') }} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] hover:border-[#d87945] disabled:opacity-50"><X size={18} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-sm font-bold text-[#5d464e]">Supplier *</label>
                <select autoFocus value={poForm.supplier_id} onChange={e => setPoForm({ ...poForm, supplier_id: e.target.value })} className={FIELD}>
                  <option value="">Choose supplier</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              {!localAuthority ? <div>
                <label className="text-sm font-bold text-[#5d464e]">Receive goods into *</label>
                <select value={poForm.stock_location_id} onChange={e => setPoForm({ ...poForm, stock_location_id: e.target.value })} className={FIELD}>
                  <option value="">Choose physical stock location</option>
                  {stockLocations.map(location => <option key={location.id} value={location.id}>{location.name}{location.is_default ? ' (default shared stock)' : ''}</option>)}
                </select>
                <p className="mt-1 text-xs font-semibold text-[#806d73]">This is where the goods physically arrive. It is not the Till that will sell them.</p>
              </div> : <div role="status" className="rounded-xl border border-[#d6e8db] bg-[#edf8f0] p-3 text-sm font-semibold text-[#27543a]">This purchase order is scoped to this Bar outlet. Manager approval is required before it is recorded.</div>}
              <div>
                <label className="text-sm font-bold text-[#5d464e]">Notes</label>
                <input value={poForm.notes} onChange={e => setPoForm({ ...poForm, notes: e.target.value })} className={FIELD} placeholder="Delivery instructions or internal reference" />
              </div>
              <div><label className="text-sm font-bold text-[#5d464e]">Expected delivery</label><input type="date" value={poForm.expected_delivery} onChange={e => setPoForm({ ...poForm, expected_delivery: e.target.value })} className={FIELD} /></div>
              {localAuthority && <label className="block text-sm font-bold text-[#5d464e]">Approving manager PIN *<input type="password" inputMode="numeric" autoComplete="current-password" value={managerPin} onChange={event => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 12))} className={FIELD} placeholder="4–12 digits"/><span className="mt-1 block text-xs font-normal text-[#806d73]">Used once to approve this exact order. The local service will record it as an approved purchase order.</span></label>}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-bold text-[#5d464e]">Line items</label>
                  <button type="button" onClick={() => setPoForm({ ...poForm, items: [...poForm.items, { inventory_item_id: '', description: '', quantity: '', unit_cost: '' }] })} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#713f35]"><Plus size={12} /> Add line</button>
                </div>
                <div className="space-y-2">
                  {poForm.items.map((item, i) => (
                    <div key={i} className="grid grid-cols-[minmax(12rem,1fr)_5.5rem_7rem_auto] items-end gap-2 rounded-xl border border-[#eadedb] bg-white/60 p-2">
                      <label className="text-[11px] font-bold text-[#806d73]">Inventory item<select value={item.inventory_item_id} onChange={e => { const stockItem = inventoryItems.find((row) => row.id === e.target.value); const updated = [...poForm.items]; updated[i] = { ...updated[i], inventory_item_id: e.target.value, description: stockItem?.name || '', unit_cost: updated[i].unit_cost || stockItem?.latest_unit_cost || stockItem?.unit_cost || '' }; setPoForm({ ...poForm, items: updated }) }} className={FIELD}><option value="">Choose stock item</option>{inventoryItems.map((stockItem) => <option key={stockItem.id} value={stockItem.id}>{stockItem.name} · {stockItem.unit || 'each'}</option>)}</select></label>
                      <label className="text-[11px] font-bold text-[#806d73]">Quantity<input min="0.01" step="0.01" value={item.quantity} onChange={e => { const updated = [...poForm.items]; updated[i] = { ...updated[i], quantity: e.target.value }; setPoForm({ ...poForm, items: updated }) }} type="number" className={FIELD} placeholder="Qty" /></label>
                      <label className="text-[11px] font-bold text-[#806d73]">Unit cost<input min="0" value={item.unit_cost} onChange={e => { const updated = [...poForm.items]; updated[i] = { ...updated[i], unit_cost: e.target.value }; setPoForm({ ...poForm, items: updated }) }} type="number" step="0.01" className={FIELD} placeholder={`${currency}0.00`} /></label>
                      <button type="button" disabled={poForm.items.length === 1} aria-label={`Remove line ${i + 1}`} onClick={() => setPoForm({ ...poForm, items: poForm.items.filter((_, index) => index !== i) })} className="grid h-10 w-10 place-items-center rounded-xl border border-[#e2c8c1] bg-white text-[#a34d3c] disabled:opacity-25"><Trash2 size={15}/></button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button type="button" disabled={saving} onClick={() => { setShowPOForm(false); setEditingOrder(null); setManagerPin('') }} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button>
              <button type="button" onClick={savePO} disabled={saving || !poForm.supplier_id || !poForm.items.some(i => i.inventory_item_id && Number(i.quantity) > 0) || (localAuthority && !managerPin)} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? (editingOrder ? 'Saving…' : 'Creating…') : (localAuthority ? 'Approve & create purchase order' : (editingOrder ? 'Save draft changes' : 'Create draft PO'))}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
