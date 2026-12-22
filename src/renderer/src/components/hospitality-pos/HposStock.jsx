// @ts-check
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { AlertTriangle, Boxes, ClipboardCheck, History, PackageCheck, Plus, Printer, RefreshCw, ScanLine, Search, X } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { ErrorNotice } from '../shared/ErrorNotice'
import { canAccessCapability } from '../../../../shared/accessControl'
import { isCommercialFeatureIncluded } from '../../../../shared/commercialAccess'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { BAR_PRODUCT_CATEGORIES, BAR_COUNTED_UNITS } from '../../../../shared/barModeProfile'
import HposProductWizard from './HposProductWizard'
import { unpackTransport } from '../../transportUnpack'
import { buildOptionalUnitCostPatch } from '../../../../shared/inventoryStockForm'
import { createBarcodeScannerDecoder } from '../../../../shared/barcodeScanner'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'
import { formatStockMutationNotice, validateSingleStockQuantity } from './hposStockState'
import { WASTE_MOVEMENT_PREFIX } from '../../../../shared/wasteSummary'
import { transportErrorMessage } from '../../../../shared/transportErrors'
import { isArchivedOnlyStockItem } from '../../../../shared/archivedStock'
import { createLocalHposStockApi } from './bar-local/nativeStockApi.js'
import DailyCountShortlist from './bar-local/DailyCountShortlist.jsx'
import DailyCountSheet from './bar-local/DailyCountSheet.jsx'
import StockExpiryExposure from './bar-local/StockExpiryExposure.jsx'
import StockMovementReview from './bar-local/StockMovementReview.jsx'

/** @typedef {{rows: unknown[], source: unknown, complete: boolean, loading: boolean, error: string}} StockHistoryReadState */

/**
 * Expected inventory-item projection from inventory.js INVENTORY_ITEM_SELECT
 * plus its legacy-column defaults. Persisted/cache rows are not validated by
 * the main read path; this view does not assert that they were validated.
 * @typedef {{id:string,name:string,category?:string|null,unit?:string|null,current_stock?:number|string|null,reorder_level?:number|string|null,selling_price?:number|string|null,outlet_id?:string|null,latest_unit_cost?:number|string|null,created_at?:string|null,updated_at?:string|null,sku?:string|null,barcode?:string|null,is_active?:boolean,lodge_id?:string|null,_pending_sync?:boolean,_sync_state?:string,_deleted_offline?:boolean}} StockItemExpectedReadView
 * The main handler also returns this caught-error envelope on lookup failure.
 * @typedef {(StockItemExpectedReadView & {success?:true})|{success:false,error:unknown}} StockBarcodeLookupExpectedResult
 * @typedef {{item_id:string,item_name:string,unit:string,expected_qty:number,expected_updated_at:string|null,actual_qty:string|number,reason_code:string,reason:string}} StockCountLineDraft
 * @typedef {{item_id:string,item_name:string,unit:string,quantity:string|number,reason_code:string,reason:string}} StockDeliveryLineDraft
 * @typedef {{mode:'count'|'receive'|'waste',item:StockItemExpectedReadView,operationId:string}} StockActionDraft
 * Native Error applies ECMAScript ToString to its message argument; this view
 * describes the constructor only and does not narrow or coerce the error leaf.
 * @typedef {new (message?:unknown) => Error} ErrorConstructorWithRuntimeMessage
 */

/** Attach the typed adapter outcome for ambiguous-result recovery. @param {Error} error @param {{outcome?: string, operation_id?: string}|null|undefined} result @param {string} fallbackOperationId */
const withStockOutcome = (error, result, fallbackOperationId) => {
  const typed = /** @type {Error & {outcome?: string, operationId?: string}} */ (error)
  typed.outcome = result?.outcome
  typed.operationId = result?.operation_id || fallbackOperationId
  return typed
}

/** @param {StockItemExpectedReadView} item */
const stockNumber = (item) => Number(item.current_stock || 0)
/** @param {StockItemExpectedReadView} item */
const reorderNumber = (item) => Number(item.reorder_level || 0)
/** @param {StockItemExpectedReadView} item */
const isLow = (item) => reorderNumber(item) > 0 && stockNumber(item) <= reorderNumber(item)
/** @param {unknown} value */
const isOutletId = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''))

const BAR_CATEGORY_SUGGESTIONS = BAR_PRODUCT_CATEGORIES

const STOCK_ACTION_REASONS = {
  receive: [
    { value: 'delivery_received', label: 'Delivery received' },
    { value: 'opening_balance', label: 'Opening balance correction' },
    { value: 'return_to_stock', label: 'Returned to stock' },
    { value: 'other', label: 'Other' }
  ],
  count: [
    { value: 'routine_count', label: 'Routine physical count' },
    { value: 'after_service_count', label: 'After-service count' },
    { value: 'variance_follow_up', label: 'Variance follow-up' },
    { value: 'other', label: 'Other' }
  ],
  waste: [
    { value: 'burnt_spoilt', label: 'Burnt / spoilt food' },
    { value: 'breakage', label: 'Breakage' },
    { value: 'spillage', label: 'Spillage' },
    { value: 'expired', label: 'Expired' },
    { value: 'prep_error', label: 'Prep error' },
    { value: 'other', label: 'Other' }
  ]
}

const actionReasonLabel = (mode, code) => STOCK_ACTION_REASONS[mode]?.find((entry) => entry.value === code)?.label || code

/** @param {string | null | undefined} value */
const formatAgeDate = (value) => {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString()
}

/** @param {import('../../types/desktop-api').BarStockAgingRow | null | undefined} row */
const ageDescription = (row) => {
  if (!row) return 'Aging unavailable'
  if (row.days_since_receipt == null) return 'No receipt history'
  return `${row.days_since_receipt} day${Number(row.days_since_receipt) === 1 ? '' : 's'} since receipt`
}

export default function HposStock() {
  const access = useAccess()
  const { settings } = useSettings()
  const { user } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const barOnly = isBarOnlyMode(settings)
  // Match the same committed-authority signal as the shell, Manage hub and
  // Products screen so stock reads/writes never fall through to cloud IPC.
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const currency = settings?.currency || ''
  const hasStockCapability = canAccessCapability(access, 'inventory.manage')
  const stockScopeKey = `${String(user?.id || '')}|${String(settings?.outlet_id || '')}`
  const [stockJournal, setStockJournal] = useState(/** @type {{scope:string, checked:boolean, error:string, other:boolean}|null} */ (null))
  const [stockJournalRefresh, setStockJournalRefresh] = useState(0)
  const [pendingStockAction, setPendingStockAction] = useState(/** @type {{operationId:string, mode:string, itemName:string, at:number, canRetry?:boolean}|null} */ (null))
  const [countReviewOpen, setCountReviewOpen] = useState(false)
  const [shortlistOpen, setShortlistOpen] = useState(false)
  const [dailySheetOpen, setDailySheetOpen] = useState(false)
  const [shortlistPending, setShortlistPending] = useState(false)
  const [dailySheetPending, setDailySheetPending] = useState(false)
  const [countReviews, setCountReviews] = useState(/** @type {any[]} */ ([]))
  const [countPatterns, setCountPatterns] = useState(/** @type {any[]|null} */ (null))
  const [countReviewRead, setCountReviewRead] = useState(/** @type {'idle'|'loading'|'ready'|'error'} */ ('idle'))
  const [countReviewForm, setCountReviewForm] = useState(/** @type {{countId:string, operationId:string, reason:string, pin:string, lot:boolean, disposition:string}|null} */ (null))
  const countReviewSequence = useRef(0)
  const canManage = hasStockCapability && (!localAuthority || (stockJournal?.scope === stockScopeKey
    && stockJournal.checked && !stockJournal.error && !stockJournal.other && !pendingStockAction))
  const stockApi = useMemo(() => localAuthority
    ? createLocalHposStockApi(window.api?.barLocal, { canManageMenu: hasStockCapability })
    : window.api, [localAuthority, hasStockCapability])
  const inventoryApi = stockApi.inventory
  const outletsApi = stockApi.outlets
  const posApi = stockApi.pos
  const localOutletId = localAuthority ? String(settings?.outlet_id || '') : ''
  const canReviewCounts = localAuthority && canAccessCapability(access, 'inventory.approve')
  // `null` is the canonical unrestricted value (manager/admin); an array is
  // an assigned-outlet scope (cashier/supervisor). Never turn an empty scoped
  // array into a lodge-wide request.
  const allowedOutletIds = Array.isArray(access?.allowedOutletIds)
    ? access.allowedOutletIds.map((id) => String(id))
    : null
  const outletScoped = Array.isArray(allowedOutletIds)
  const [items, setItems] = useState(/** @type {StockItemExpectedReadView[]} */ ([]))
  const [itemsRead, setItemsRead] = useState({ source: 'unknown', complete: false })
  const [menuItems, setMenuItems] = useState([])
  const [showArchived, setShowArchived] = useState(false)
  const [aging, setAging] = useState(/** @type {unknown[]} */ ([]))
  const [outlets, setOutlets] = useState([])
  const [outletId, setOutletId] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [agingError, setAgingError] = useState('')
  const [saving, setSaving] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  // Unified wizard (Bar): same product+stock flow as Products.
  const [showWizard, setShowWizard] = useState(false)
  const [wizardModifiers, setWizardModifiers] = useState([])
  const [editingItem, setEditingItem] = useState(null)
  const [stockAction, setStockAction] = useState(/** @type {StockActionDraft|null} */ (null))
  const [lowOnly, setLowOnly] = useState(false)
  const [historyItemId, setHistoryItemId] = useState(null)
  const [movementHistory, setMovementHistory] = useState(/** @type {Record<string, StockHistoryReadState>} */ ({}))
  const [allHistoryOpen, setAllHistoryOpen] = useState(false)
  const [allHistory, setAllHistory] = useState(/** @type {StockHistoryReadState} */ ({ rows: [], source: 'unknown', complete: false, loading: false, error: '' }))
  const [printSheet, setPrintSheet] = useState(false)
  const [countAllOpen, setCountAllOpen] = useState(false)
  const [countOperationId, setCountOperationId] = useState(/** @type {string|null} */ (null))
  const [countLines, setCountLines] = useState(/** @type {StockCountLineDraft[]} */ ([]))
  const [countNotes, setCountNotes] = useState('')
  const [deliveryOpen, setDeliveryOpen] = useState(false)
  const [deliveryOperationId, setDeliveryOperationId] = useState(/** @type {string|null} */ (null))
  const [deliveryLines, setDeliveryLines] = useState(/** @type {StockDeliveryLineDraft[]} */ ([]))
  const [deliveryNotes, setDeliveryNotes] = useState('')
  const [deliveryBarcode, setDeliveryBarcode] = useState('')
  const [deliveryLookup, setDeliveryLookup] = useState('')
  const [newItem, setNewItem] = useState({ name: '', category: 'Beer', barcode: '', opening_stock: '', unit: 'bottle', reorder_level: '', unit_cost: '', outlet_id: '' })
  const [barcodeTouched, setBarcodeTouched] = useState(false)
  const [barcodeCaptureActive, setBarcodeCaptureActive] = useState(false)
  const [barcodeScanStatus, setBarcodeScanStatus] = useState('')
  const barcodeInputRef = useRef(null)
  const [stockItemOperation, setStockItemOperation] = useState(/** @type {{ id: string, payload: string }|null} */ (null))
  const [stockItemOutcomeUnknown, setStockItemOutcomeUnknown] = useState(false)
  const [actionForm, setActionForm] = useState({ quantity: '', reasonCode: '', reasonDetail: '', reason: '', approvalPin: '' })
  const stockReadSequence = useRef(0)

  useEffect(() => {
    const onAfterPrint = () => setPrintSheet(false)
    window.addEventListener('afterprint', onAfterPrint)
    return () => window.removeEventListener('afterprint', onAfterPrint)
  }, [])

  // Opt-in keyboard-wedge capture for stock setup. This keeps manual typing
  // possible and prevents scanner characters from leaking into other fields.
  useEffect(() => {
    if (!showCreate || !barcodeCaptureActive) return undefined
    const decoder = createBarcodeScannerDecoder()
    let idleTimer = null
    const completeScan = (result = {}) => {
      setBarcodeCaptureActive(false)
      if (!result.success) {
        setBarcodeScanStatus(`Barcode scan failed: ${result.code || 'invalid_scan'}.`)
        return
      }
      setNewItem((current) => ({ ...current, barcode: result.barcode }))
      setBarcodeTouched(true)
      setBarcodeScanStatus(`Barcode captured: ${result.barcode}`)
    }
    const onKeyDown = (event) => {
      const key = String(event.key || '')
      if (!(key.length === 1 || key === 'Enter' || key === 'NumpadEnter' || key === 'Tab')) return
      const outcome = decoder.consumeKey(event)
      if (outcome.type === 'buffered' || outcome.type === 'completed') event.preventDefault()
      if (outcome.type === 'buffered') {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          const flushed = decoder.flush()
          if (flushed.type === 'completed') completeScan(flushed.result)
        }, decoder.getOptions().idleCompleteMs)
        return
      }
      if (outcome.type === 'completed') completeScan(outcome.result)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { clearTimeout(idleTimer); window.removeEventListener('keydown', onKeyDown, true) }
  }, [showCreate, barcodeCaptureActive])

  /** @param {string} [requestedOutletId] */
  const loadItems = async (requestedOutletId = outletId) => {
    const requestSequence = ++stockReadSequence.current
    setLoading(true)
    setError('')
    setAgingError('')
    if (localAuthority) setItems([])
    // A failed refresh must never leave a prior server-certified envelope
    // authorizing a count against stale last-known rows.
    setItemsRead({ source: 'refreshing', complete: false })
    let outletRows = []
    try {
      outletRows = await outletsApi?.getAll?.() ?? []
    } catch (outletError) {
      if (outletScoped) setError(outletError?.message || 'Assigned stock outlets could not be loaded.')
    }
    if (requestSequence !== stockReadSequence.current) return
    const activeOutlets = (Array.isArray(outletRows) ? outletRows : [])
      .filter((outlet) => outlet?.is_active !== false)
      .filter((outlet) => isOutletId(outlet?.id))
      .filter((outlet) => !localAuthority || String(outlet.id) === localOutletId)
      .filter((outlet) => !outletScoped || allowedOutletIds.includes(String(outlet.id)))
    const requested = isOutletId(requestedOutletId) ? String(requestedOutletId) : ''
    const nextOutletId = localAuthority
      ? (activeOutlets.some((outlet) => String(outlet.id) === localOutletId) ? localOutletId : '')
      : outletScoped
      ? (activeOutlets.some((outlet) => String(outlet.id) === requested) ? requested : String(activeOutlets[0]?.id || ''))
      : requested
    setOutlets(activeOutlets)
    setOutletId(nextOutletId)
    if (localAuthority && (!isOutletId(localOutletId) || !activeOutlets.some((outlet) => String(outlet.id) === localOutletId))) {
      setItems([])
      setMenuItems([])
      setAging([])
      setItemsRead({ source: 'unavailable', complete: false })
      setError('The authenticated Bar outlet could not be verified. Refresh the local outlet list before relying on stock or recording a movement.')
      setLoading(false)
      return
    }
    const agingPromise = (outletScoped || localAuthority) && !nextOutletId
      ? Promise.reject(new Error('No assigned outlet is available for stock aging.'))
      : (inventoryApi?.getBarStockAging?.(nextOutletId || null) ?? [])
    const stockReadPromise = inventoryApi?.getItemsWithReadStatus
      ? inventoryApi.getItemsWithReadStatus()
      : Promise.reject(new Error('This app version cannot verify the stock source. Restart the app and refresh.'))
    // Menu catalogue is fail-soft: it only drives the archived-only clutter
    // filter below. A menu-read failure must never hide stock or block counts.
    const menuPromise = posApi?.getMenuItems?.() ?? Promise.resolve([])
    const [itemsResult, agingResult, menuResult] = await Promise.allSettled([
      stockReadPromise,
      agingPromise,
      menuPromise
    ])
    if (requestSequence !== stockReadSequence.current) return
    setMenuItems(menuResult?.status === 'fulfilled' && Array.isArray(menuResult.value) ? menuResult.value : [])
    if (itemsResult.status === 'fulfilled') {
      const inventoryRead = itemsResult.value || {}
      const rows = /** @type {StockItemExpectedReadView[]} */ (unpackTransport(inventoryRead.items))
        .filter((item) => !localAuthority || String(item.outlet_id || '') === localOutletId)
      setItems(rows)
      setItemsRead({ source: inventoryRead.source || 'unknown', complete: inventoryRead.complete === true })
    }
    else {
      setItemsRead({ source: 'unavailable', complete: false })
      setError(itemsResult.reason?.message || 'Stock could not be refreshed.')
    }
    if (agingResult.status === 'fulfilled') setAging(Array.isArray(agingResult.value) ? agingResult.value : [])
    else setAgingError(agingResult.reason?.message || 'Stock aging could not be refreshed.')
    setLoading(false)
  }

  useEffect(() => { loadItems(localAuthority ? localOutletId : outletId) }, [stockApi, localAuthority, localOutletId])

  // Rehydrate an unresolved stock intent after restart (NEXT-23): the
  // durable journal is the source of truth, so the freeze returns until
  // the operator checks the exact saved operation.
  useEffect(() => {
    countReviewSequence.current += 1
    setCountReviewOpen(false); setCountReviewForm(null); setCountReviews([]); setCountReviewRead('idle')
    setShortlistOpen(false); setDailySheetOpen(false); setShortlistPending(false); setDailySheetPending(false)
    if (!localAuthority) return undefined
    let active = true
    setStockJournal(null)
    setPendingStockAction(null)
    ;(async () => {
      try {
        const open = await window.api?.barLocal?.getOpenIntents?.()
        if (!active) return
        if (!Array.isArray(open)) throw new Error('The saved stock journal could not be checked.')
        const saved = open.find((entry) => ['stock.batch.record', 'stock.waste', 'stock.stocktake', 'stock.count.apply', 'stock.liquor_count'].includes(entry?.command))
        if (saved?.operation_id) {
          const time = Date.parse(String(saved.created_at || ''))
          const sameScope = saved.scope?.actor_staff_id === user?.id && saved.scope?.outlet_id === settings?.outlet_id
            && typeof saved.payload_hash === 'string' && /^[0-9a-f]{64}$/i.test(saved.payload_hash)
          setPendingStockAction({ operationId: String(saved.operation_id), mode: saved.command === 'stock.waste' ? 'waste' : saved.mode || 'count',
            itemName: 'Saved stock operation', at: Number.isFinite(time) ? time : 0, canRetry: sameScope })
        }
        setStockJournal({ scope: stockScopeKey, checked: true, error: '', other: open.some((entry) => entry !== saved) })
      } catch (cause) {
        if (active) setStockJournal({ scope: stockScopeKey, checked: false, error: cause?.message || 'The saved stock journal could not be checked.', other: false })
      }
    })()
    return () => { active = false }
  }, [localAuthority, stockScopeKey, stockJournalRefresh, user?.id, settings?.outlet_id])

  // Self-heal a failed stock load until the operator opens a dialog or saves;
  // loadItems is sequence-guarded and read-only.
  useSelfHealingRetry({
    active: Boolean(error) && !saving && !showCreate && !stockAction && !countAllOpen && !deliveryOpen,
    retry: () => loadItems(localAuthority ? localOutletId : outletId),
  })

  // Modifier groups for the wizard's sizes & extras notice. Fail-soft:
  // the wizard works without them and Products remains the manager.
  useEffect(() => {
    let active = true
    posApi?.getModifierGroups?.()
      .then((groups) => { if (active) setWizardModifiers(Array.isArray(groups) ? groups : []) })
      .catch(() => { if (active) setWizardModifiers([]) })
    return () => { active = false }
  }, [posApi])

  /** @param {StockItemExpectedReadView} item */
  const openReceiveAction = (item) => {
    if (!item?.id) return
    setActionForm({ quantity: '', reasonCode: 'delivery_received', reasonDetail: '', reason: '', approvalPin: '' })
    setStockAction({ mode: 'receive', item, operationId: crypto.randomUUID() })
  }

  /** @param {StockItemExpectedReadView} item */
  const openWasteAction = (item) => {
    if (!item?.id) return
    setActionForm({ quantity: '', reasonCode: 'burnt_spoilt', reasonDetail: '', reason: '', approvalPin: '' })
    setStockAction({ mode: 'waste', item, operationId: crypto.randomUUID() })
  }

  // Deep link from a product card: open Receive for the linked stock item.
  useEffect(() => {
    const receiveId = location.state?.receiveStockId
    if (!receiveId || !canManage || loading || stockAction) return
    const item = items.find((row) => String(row.id) === String(receiveId))
    if (!item) return
    openReceiveAction(item)
    navigate(location.pathname, { replace: true, state: {} })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state?.receiveStockId, items, loading, canManage])

  // Delisted stock (its product was deleted and nothing else sells or
  // consumes it) is hidden from the operational list; history stays in the
  // movement ledger for audit. Archived-only stock (every linked product is
  // archived) is hidden by default with an opt-in toggle — the rows and
  // history stay server-side so an archived product can be restored.
  const isActive = (item) => item?.is_active !== false
  const isHiddenArchived = (item) => !showArchived && isArchivedOnlyStockItem(item, menuItems)
  const archivedCount = useMemo(() => items.filter((item) => isActive(item) && isArchivedOnlyStockItem(item, menuItems)).length, [items, menuItems])
  const filtered = useMemo(() => items.filter((item) =>
    isActive(item) &&
    !isHiddenArchived(item) &&
    (!outletId ? !outletScoped || !item.outlet_id || allowedOutletIds.includes(String(item.outlet_id)) : String(item.outlet_id || '') === String(outletId)) &&
    (!lowOnly || isLow(item)) &&
    [String(item.name || ''), String(item.barcode || '')].some((value) => value.toLowerCase().includes(search.trim().toLowerCase()))), [items, menuItems, search, outletId, outletScoped, lowOnly, showArchived])
  const lowStock = filtered.filter(isLow)
  const healthyStock = filtered.filter((item) => !isLow(item))
  const scopedItems = useMemo(() => items.filter((item) => (
    isActive(item) &&
    !isHiddenArchived(item) &&
    (!outletId
      ? (!outletScoped || !item.outlet_id || allowedOutletIds.includes(String(item.outlet_id)))
      : String(item.outlet_id || '') === String(outletId))
  )), [items, menuItems, outletId, outletScoped, allowedOutletIds, showArchived])
  const stockReadVerified = itemsRead.complete === true && (localAuthority
    ? itemsRead.source === 'bar_local'
    : !['unknown', 'unavailable', 'refreshing'].includes(itemsRead.source))
  const stockCountsReady = stockReadVerified && scopedItems.length > 0 && scopedItems.every((item) => Boolean(item?.updated_at))
  // Offline counts queue against last-known expected quantities (same contract
  // as deliveries/waste). Certified reads stay required for certified labels;
  // this gate only allows queueing when every line carries a known baseline.
  const stockCountsQueueable = scopedItems.length > 0 && scopedItems.every((item) => Boolean(item?.updated_at)) && (!localAuthority || stockCountsReady)
  const agingByItem = useMemo(() => new Map(aging.map((row) => [row.item_id, row])), [aging])

  /** @param {StockItemExpectedReadView} item */
  const loadMovementHistory = async (item) => {
    if (!item?.id) return
    setHistoryItemId(item.id)
    setMovementHistory((current) => ({
      ...current,
      [item.id]: { ...(current[item.id] || {}), loading: true, error: '' }
    }))
    try {
      if (typeof inventoryApi?.getMovementsWithReadStatus !== 'function') {
        throw new Error('This app version cannot certify item movement history. Restart the app and refresh.')
      }
      const result = await inventoryApi.getMovementsWithReadStatus({ item_id: item.id, limit: 50 })
      setMovementHistory((current) => ({
        ...current,
        [item.id]: {
          rows: Array.isArray(result?.rows) ? result.rows : [],
          source: result?.source || 'unknown',
          complete: result?.complete === true,
          loading: false,
          error: ''
        }
      }))
    } catch (historyError) {
      setMovementHistory((current) => ({
        ...current,
        [item.id]: { ...(current[item.id] || {}), loading: false, error: historyError?.message || 'Movement history could not be loaded.' }
      }))
    }
  }

  const printBlankCountSheet = () => {
    if (!filtered.length) {
      setError('Add or select stock items before printing a count sheet.')
      return
    }
    setPrintSheet(true)
    window.setTimeout(() => window.print(), 60)
  }

  const openCreate = () => {
    // Bar-only uses the unified product+stock wizard (same flow as
    // Products); other modes keep the stock-only dialog.
    if (barOnly) {
      setError('')
      setShowWizard(true)
      return
    }
    setError('')
    setBarcodeScanStatus('')
    setEditingItem(null)
    setStockItemOperation(null)
    setStockItemOutcomeUnknown(false)
    setBarcodeTouched(false)
    setBarcodeCaptureActive(false)
    const preferredBarOutletId = String(outlets.find((outlet) => outlet?.is_active !== false && outlet?.type === 'beverage')?.id || '')
    setNewItem({ name: '', category: 'Beer', barcode: '', opening_stock: '', unit: 'bottle', reorder_level: '', unit_cost: '', outlet_id: localAuthority ? localOutletId : outletId || (barOnly ? preferredBarOutletId : '') })
    setShowCreate(true)
  }

  /** @param {StockItemExpectedReadView} item */
  const openEdit = (item) => {
    setError('')
    setBarcodeScanStatus('')
    setEditingItem(item)
    setStockItemOperation(null)
    setStockItemOutcomeUnknown(false)
    setBarcodeTouched(false)
    setBarcodeCaptureActive(false)
    setNewItem({
      name: item.name || '',
      category: item.category || 'Other',
      barcode: item.barcode || '',
      opening_stock: '',
      unit: item.unit || 'each',
      reorder_level: String(item.reorder_level ?? ''),
      unit_cost: item.latest_unit_cost == null ? '' : String(item.latest_unit_cost),
      outlet_id: localAuthority ? localOutletId : item.outlet_id || outletId || (barOnly ? String(outlets.find((outlet) => outlet?.is_active !== false && outlet?.type === 'beverage')?.id || '') : ''),
    })
    setShowCreate(true)
  }

  const saveItem = async () => {
    if (!newItem.name.trim()) { setError('Enter the stock item name.'); return }
    const costPatch = buildOptionalUnitCostPatch(newItem.unit_cost)
    if (!costPatch.ok) {
      setError('Enter a valid non-negative unit cost, or leave it blank to keep the current cost.')
      return
    }
    setSaving(true); setError(''); setNotice('')
    let localCommandSubmitted = false
    try {
      const durableOutletId = localAuthority
        ? (isOutletId(localOutletId) && outlets.some((outlet) => String(outlet.id) === localOutletId) ? localOutletId : null)
        : isOutletId(newItem.outlet_id) && outlets.some((outlet) => String(outlet.id) === String(newItem.outlet_id))
          ? String(newItem.outlet_id)
          : null
      if (localAuthority && !durableOutletId) throw new Error('The authenticated Bar outlet is not verified. Refresh stock before saving.')
      const barcodePatch = editingItem
        ? (localAuthority || barcodeTouched ? { barcode: String(newItem.barcode || '').trim() || null } : {})
        : { barcode: String(newItem.barcode || '').trim() || null }
      const request = editingItem
        ? {
            name: newItem.name.trim(), category: newItem.category.trim() || null,
            unit: newItem.unit.trim() || 'each', reorder_level: Number(newItem.reorder_level || 0),
            ...costPatch.patch, ...barcodePatch, outlet_id: durableOutletId,
            ...(localAuthority ? { expected_version: editingItem.product_version } : {})
          }
        : {
            name: newItem.name.trim(), category: newItem.category.trim() || null,
            current_stock: Number(newItem.opening_stock || 0), unit: newItem.unit.trim() || 'each',
            reorder_level: Number(newItem.reorder_level || 0), ...costPatch.patch,
            ...barcodePatch, outlet_id: durableOutletId
          }
      const payloadKey = JSON.stringify(request)
      const operationId = localAuthority
        ? (stockItemOperation?.payload === payloadKey ? stockItemOperation.id : crypto.randomUUID())
        : undefined
      if (localAuthority) setStockItemOperation({ id: operationId, payload: payloadKey })
      if (localAuthority) localCommandSubmitted = true
      const result = editingItem
        ? await inventoryApi.updateItem(editingItem.id, { ...request, ...(operationId ? { operation_id: operationId } : {}) })
        : await inventoryApi.createItem({ ...request, ...(operationId ? { operation_id: operationId } : {}) })
      if (!result?.success) {
        const mutationError = new Error(result?.error || 'Could not create this stock item.')
        mutationError.outcome = result?.outcome
        throw mutationError
      }
      setNewItem({ name: '', category: 'Beer', barcode: '', opening_stock: '', unit: 'bottle', reorder_level: '', unit_cost: '', outlet_id: '' })
      setBarcodeTouched(false)
      setBarcodeCaptureActive(false)
      setBarcodeScanStatus('')
      setEditingItem(null)
      setShowCreate(false)
      setStockItemOperation(null)
      setStockItemOutcomeUnknown(false)
      setNotice(editingItem ? 'Stock item details updated.' : 'Stock item created. You can now link it to a sellable product.')
      await loadItems()
    } catch (saveError) {
      const message = saveError?.message || (editingItem ? 'Could not update this stock item.' : 'Could not create this stock item.')
      if (localAuthority && localCommandSubmitted && saveError?.outcome !== 'rejected') setStockItemOutcomeUnknown(true)
      setError(message)
    }
    finally { setSaving(false) }
  }

  const recordStockAction = async () => {
    if (!canManage || !stockAction?.item) return
    if (stockAction.mode === 'count' && !stockCountsQueueable) {
      setError('Reconnect and refresh the stock list before recording a physical count. Nothing is saved without a known item baseline.')
      return
    }
    if (stockAction.mode === 'count' && !stockCountsReady) {
      setNotice('Offline count: queued with last-known expected quantities. It will post as an audited adjustment when the device reconnects.')
    }
    const quantity = validateSingleStockQuantity(actionForm.quantity, stockAction.mode)
    if (!quantity.ok) { setError(quantity.message); return }
    const entered = quantity.quantity
    if (!actionForm.reasonCode) { setError('Select a structured reason for this stock action.'); return }
    const reasonDetail = String(actionForm.reasonDetail || actionForm.reason || '').trim()
    if (!reasonDetail) { setError('Add a short delivery reference or count note.'); return }
    if (reasonDetail.length > 300) { setError('Keep the stock note to 300 characters or fewer.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      const result = stockAction.mode === 'count'
        ? await inventoryApi.postBarPhysicalCount({
            outlet_id: localAuthority ? localOutletId : outletId || stockAction.item.outlet_id || null,
            operation_id: stockAction.operationId,
            notes: null,
            lines: [{
              item_id: stockAction.item.id,
              item_name: stockAction.item.name,
              unit: stockAction.item.unit || 'each',
              expected_qty: stockNumber(stockAction.item),
              expected_updated_at: stockAction.item.updated_at || null,
              actual_qty: entered,
              reason_code: actionForm.reasonCode,
              reason: `${actionReasonLabel(stockAction.mode, actionForm.reasonCode)} · ${reasonDetail}`
            }]
          })
        : stockAction.mode === 'waste'
        ? await inventoryApi.adjustStock(
            stockAction.item.id,
            -entered,
            `${WASTE_MOVEMENT_PREFIX} reason_code=${actionForm.reasonCode} · ${actionReasonLabel(stockAction.mode, actionForm.reasonCode)} · ${reasonDetail}`,
            null,
            stockAction.operationId,
            actionForm.approvalPin,
          )
        : await inventoryApi.adjustStock(
            stockAction.item.id,
            entered,
            `Simple delivery · reason_code=${actionForm.reasonCode} · ${actionReasonLabel(stockAction.mode, actionForm.reasonCode)} · ${reasonDetail}`,
            null,
            stockAction.operationId,
          )
      if (!result?.success) {
        throw withStockOutcome(new Error(result?.error || 'Could not record this stock change.'), result, stockAction.operationId)
      }
      setPendingStockAction(null)
      setNotice(localAuthority && stockAction.mode === 'count'
        ? `Count evidence for ${stockAction.item.name} was recorded. A manager must review any variance separately.`
        : formatStockMutationNotice(stockAction.mode, stockAction.item.name, result))
      setStockAction(null); setActionForm({ quantity: '', reasonCode: '', reasonDetail: '', reason: '', approvalPin: '' })
      await loadItems()
    } catch (saveError) {
      const typed = /** @type {Error & {outcome?: string, operationId?: string}} */ (saveError)
      if (localAuthority && typed.outcome === 'unknown') {
        // NEXT-23: freeze the saved attempt; recovery reuses the exact
        // operation ID — a resubmit never mints a new count.
        setPendingStockAction({ operationId: typed.operationId || stockAction.operationId, mode: stockAction.mode, itemName: stockAction.item.name, at: Date.now() }); setStockAction(null)
      }
      setError(saveError?.message || 'Could not record this stock change.')
    }
    finally { setSaving(false) }
  }

  const openCountAll = () => {
    if (!stockCountsQueueable) {
      setError('Reconnect and refresh the stock list before opening Count All. Nothing opens without a known item baseline.')
      return
    }
    if (!stockCountsReady) {
      setNotice('Offline Count All: lines carry last-known expected quantities and queue for audited posting on reconnect.')
    }
    if (!scopedItems.length) { setError('Select an outlet or add stock items before opening Count All.'); return }
    setCountOperationId(crypto.randomUUID())
    setCountLines(scopedItems.map((item) => ({
      item_id: item.id,
      item_name: item.name,
      unit: item.unit || 'each',
      expected_qty: stockNumber(item),
      expected_updated_at: item.updated_at || null,
      actual_qty: '',
      reason_code: 'routine_count',
      reason: ''
    })))
    setCountNotes('')
    setCountAllOpen(true)
    setError('')
  }

  const postCountAll = async () => {
    if (!canManage || !stockCountsQueueable || !countLines.length) return
    const invalid = countLines.find((line) => String(line.actual_qty ?? '').trim() === '' || !Number.isFinite(Number(line.actual_qty)) || Number(line.actual_qty) < 0 || ((line.reason_code === 'other' || Number(line.actual_qty) !== Number(line.expected_qty)) && !String(line.reason || '').trim()))
    if (invalid) { setError('Enter a non-negative quantity for every line; add a detail for an exceptional reason or variance.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await inventoryApi.postBarPhysicalCount({
        outlet_id: outletId || null,
        operation_id: countOperationId,
        notes: countNotes,
        lines: countLines.map((line) => ({ ...line, actual_qty: Number(line.actual_qty) }))
      })
      if (!result?.success) {
        throw withStockOutcome(new Error(result?.error || 'Could not post the physical count.'), result, countOperationId)
      }
      setCountAllOpen(false)
      setNotice(result.offline ? 'Count saved on this computer and queued. It remains pending until the server confirms it.' : localAuthority ? 'Count evidence recorded. A manager must review any variance separately.' : `Count All posted for ${countLines.length} item${countLines.length === 1 ? '' : 's'}.`)
      if (!result.offline) { setCountLines([]); setCountOperationId(null) }
      await loadItems()
    } catch (postError) {
      const typed = /** @type {Error & {outcome?: string, operationId?: string}} */ (postError)
      if (localAuthority && typed.outcome === 'unknown') { setPendingStockAction({ operationId: typed.operationId || countOperationId, mode: 'count-all', itemName: 'Count All', at: Date.now() }); setCountAllOpen(false) }
      setError(postError?.message || 'Could not post the physical count.')
    }
    finally { setSaving(false) }
  }

  const openDelivery = () => {
    setDeliveryOperationId(crypto.randomUUID())
    setDeliveryLines([])
    setDeliveryNotes('')
    setDeliveryBarcode('')
    setDeliveryLookup('')
    setDeliveryOpen(true)
    setError('')
  }

  /** @param {StockItemExpectedReadView} item */
  const addDeliveryItem = (item) => {
    if (!item?.id) return
    if (deliveryLines.some((line) => line.item_id === item.id)) {
      setDeliveryLookup('This item is already in the delivery. Adjust its quantity below.')
      return
    }
    setDeliveryLines((current) => [...current, { item_id: item.id, item_name: item.name, unit: item.unit || 'each', quantity: '1', reason_code: 'delivery_received', reason: '' }])
    setDeliveryLookup(`Selected ${item.name}.`)
  }

  const lookupDeliveryBarcode = async () => {
    const barcode = String(deliveryBarcode || '').trim()
    if (!barcode) { setDeliveryLookup('Scan or enter a barcode first.'); return }
    setDeliveryLookup('Looking up barcode…')
    try {
      const result = /** @type {StockBarcodeLookupExpectedResult|null} */ (await inventoryApi.findByBarcode(barcode, outletId || null))
      if (result?.success === false) throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(result.error)
      if (!result) throw new Error('No stock item matches that barcode in the selected outlet.')
      addDeliveryItem(result)
      setDeliveryBarcode('')
    } catch (lookupError) { setDeliveryLookup(lookupError?.message || 'Barcode lookup failed.') }
  }

  const postDelivery = async () => {
    if (!canManage) return
    const invalid = deliveryLines.find((line) => !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0 || ((line.reason_code === 'other') && !String(line.reason || '').trim()))
    if (!deliveryLines.length || invalid) { setError('Add at least one delivery line with a positive quantity; add detail when using Other.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await inventoryApi.postBarSimpleDelivery({
        outlet_id: outletId || null,
        operation_id: deliveryOperationId,
        notes: deliveryNotes,
        lines: deliveryLines.map((line) => ({ ...line, quantity: Number(line.quantity) }))
      })
      if (!result?.success) {
        throw withStockOutcome(new Error(result?.error || 'Could not receive the delivery.'), result, deliveryOperationId)
      }
      setDeliveryOpen(false)
      setNotice(result.offline ? 'Delivery saved on this computer and queued. It remains pending until the server confirms it.' : `Delivery received for ${deliveryLines.length} item${deliveryLines.length === 1 ? '' : 's'}.`)
      if (!result.offline) { setDeliveryLines([]); setDeliveryOperationId(null) }
      await loadItems()
    } catch (postError) {
      const typed = /** @type {Error & {outcome?: string, operationId?: string}} */ (postError)
      if (localAuthority && typed.outcome === 'unknown') { setPendingStockAction({ operationId: typed.operationId || deliveryOperationId, mode: 'receive', itemName: 'Delivery', at: Date.now() }); setDeliveryOpen(false) }
      setError(postError?.message || 'Could not receive the delivery.')
    }
    finally { setSaving(false) }
  }

  const openCountReviews = async () => {
    if (!canReviewCounts) return
    const sequence = ++countReviewSequence.current
    setCountReviewOpen(true); setCountReviewForm(null); setCountReviews([]); setCountPatterns(null); setCountReviewRead('loading'); setError('')
    try {
      const { rows, patterns } = await inventoryApi.getCountReviewSnapshot(localOutletId)
      if (sequence === countReviewSequence.current) { setCountReviews(rows); setCountPatterns(patterns); setCountReviewRead('ready') }
    } catch (cause) {
      if (sequence === countReviewSequence.current) { setCountReviewRead('error'); setError(cause?.message || 'Count reviews could not be loaded. Refresh before reviewing.') }
    }
  }

  const applyCountReview = async () => {
    if (!canReviewCounts || !canManage || !countReviewForm || saving) return
    const { countId, operationId, reason, pin } = countReviewForm
    if (!reason.trim() || reason.length > 500 || !/^\d{4,12}$/.test(pin)) {
      setError('Enter the adjustment reason and a different authorised manager’s PIN.')
      return
    }
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await inventoryApi.applyCountVariance(countId, reason.trim(), operationId, pin, countReviewForm.lot ? countReviewForm.disposition : null)
      if (!result?.success) throw withStockOutcome(new Error(result?.error || 'The variance was not applied.'), result, operationId)
      setCountReviewForm(null); setCountReviewOpen(false)
      setNotice('The approved variance was applied to the original count.')
      await loadItems()
    } catch (cause) {
      const typed = /** @type {Error & {outcome?: string, operationId?: string}} */ (cause)
      if (typed.outcome === 'unknown') {
        setPendingStockAction({ operationId: typed.operationId || operationId, mode: 'apply', itemName: 'Count variance', at: Date.now() })
        setCountReviewOpen(false); setCountReviewForm(null)
      } else {
        // A definitive refusal can be reviewed again with a new operation.
        setCountReviewForm((form) => form ? { ...form, pin: '', operationId: crypto.randomUUID() } : null)
      }
      setError(typed.message || 'The variance could not be applied.')
    } finally { setSaving(false) }
  }

  // NEXT-23: resolve an ambiguous stock outcome against the durable
  // journal before any further stock change. retryOperation replays the
  // exact original envelope (or returns its terminal outcome); a refused
  // outcome clears the freeze with a definitive explanation.
  const checkSavedStockAction = async () => {
    if (!pendingStockAction || pendingStockAction.canRetry === false || saving) return
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await window.api.barLocal.retryOperation(pendingStockAction.operationId)
      if (result?.outcome === 'committed_local' && result?.receipt?.operation_id === pendingStockAction.operationId) {
        setStockJournal(null)
        setPendingStockAction(null)
        setStockAction(null); setCountAllOpen(false); setDeliveryOpen(false)
        setNotice('The saved stock operation was confirmed by the local Bar. No duplicate count was recorded.')
        await loadItems()
        setStockJournalRefresh((value) => value + 1)
      } else if (result?.outcome === 'refused') {
        setStockJournal(null)
        setPendingStockAction(null)
        setError(result?.error?.message || 'The local Bar refused the saved stock operation. You may correct and submit a new count.')
        setStockJournalRefresh((value) => value + 1)
      } else {
        setError('The saved stock operation is still unresolved. Keep its details and check again; do not start another stock change for this item.')
      }
    } catch (checkError) {
      setError(checkError?.message || 'The saved stock operation could not be checked yet. Keep its details and retry the check.')
    } finally { setSaving(false) }
  }

  const loadAllHistory = async () => {
    setAllHistoryOpen(true)
    setAllHistory((current) => ({ ...current, loading: true, error: '' }))
    try {
      const result = await inventoryApi.getBarStockCountHistory(outletId || null, 200)
      setAllHistory({ rows: Array.isArray(result?.rows) ? result.rows : [], source: result?.source || 'unknown', complete: result?.complete === true, loading: false, error: '' })
    } catch (historyError) { setAllHistory((current) => ({ ...current, loading: false, error: historyError?.message || 'Could not load history.' })) }
  }

  /** @param {StockItemExpectedReadView} item */
  const printBarcodeLabel = async (item) => {
    if (!item?.barcode) { setError('Add a barcode to this stock item before printing a label.'); return }
    setError(''); setNotice('')
    try {
      if (localAuthority || typeof inventoryApi?.printBarcodeLabels !== 'function') {
        throw new Error('Barcode label printing is not configured as a local Bar device. No cloud printer route was used.')
      }
      const result = await inventoryApi.printBarcodeLabels([{ item_id: item.id }])
      if (!result?.success) throw new Error(result?.error || 'Could not print the barcode label.')
      setNotice(`Barcode label sent for ${item.name}.`)
    } catch (printError) { setError(printError?.message || 'Could not print the barcode label.') }
  }

  return (
    <div className={printSheet ? 'hpos-stock-printing' : ''} style={{ maxWidth: 1180, margin: '0 auto', padding: '4px 0 28px' }}>
      <section className="no-print" aria-label="Stock tools" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 10, marginBottom: 12, padding: '12px 14px', border: '1px solid rgba(72,45,56,.12)', borderRadius: 14, background: '#fffdf9' }}>
        <label style={{ minWidth: 260, color: '#695961', fontSize: 10, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase' }}>Read-only movement history
          <select value={historyItemId || ''} onChange={(event) => { const id = event.target.value; const item = filtered.find((row) => String(row.id) === String(id)); if (!item) { setHistoryItemId(null); return } loadMovementHistory(item) }} style={{ display: 'block', width: '100%', marginTop: 4, padding: '9px 10px', borderRadius: 10, border: '1px solid rgba(72,45,56,.18)', background: '#fff', color: '#33232b', fontSize: 12 }}>
            <option value="">Select an item…</option>
            {filtered.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minHeight: 38, padding: '0 10px', border: '1px solid #d7c4ba', borderRadius: 10, color: '#54434f', background: '#fff', fontSize: 12, fontWeight: 800 }}>
          <input type="checkbox" checked={lowOnly} onChange={(event) => setLowOnly(event.target.checked)} /> Low stock only
        </label>
        {archivedCount > 0 && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minHeight: 38, padding: '0 10px', border: '1px solid #d7c4ba', borderRadius: 10, color: '#54434f', background: '#fff', fontSize: 12, fontWeight: 800 }}>
            <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived ({archivedCount})
          </label>
        )}
        <button type="button" onClick={printBlankCountSheet} disabled={loading || !filtered.length} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, border: '1px solid #d7c4ba', color: '#54434f', background: '#fff', fontSize: 12, fontWeight: 800 }}><Printer size={14} /> Print blank count sheet</button>
        <button type="button" onClick={loadAllHistory} disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, border: '1px solid #d7c4ba', color: '#54434f', background: '#fff', fontSize: 12, fontWeight: 800 }}><History size={14} /> View full history</button>
        {canManage && <><button type="button" onClick={openCountAll} disabled={loading || !stockCountsQueueable || !scopedItems.length} title={stockCountsReady ? 'Count All' : 'Count All (queues offline)'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, border: 0, color: '#fff', background: stockCountsReady ? '#3d2b34' : '#b6a8ac', fontSize: 12, fontWeight: 800 }}><ClipboardCheck size={14} /> Count All</button><button type="button" onClick={openDelivery} disabled={loading || !scopedItems.length} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 11px', borderRadius: 10, border: '1px solid #d7c4ba', color: '#54434f', background: '#fff', fontSize: 12, fontWeight: 800 }}><PackageCheck size={14} /> Receive delivery</button></>}
        {canReviewCounts && <button type="button" onClick={() => void openCountReviews()} disabled={loading} className="hpos-secondary-action"><ClipboardCheck size={14} /> Review count variances</button>}
        {canReviewCounts && localOutletId && <button type="button" disabled={shortlistPending} aria-expanded={shortlistOpen} onClick={() => setShortlistOpen(value => !value)} className="hpos-secondary-action"><ClipboardCheck size={14} /> Daily count shortlist</button>}
        {localAuthority && hasStockCapability && localOutletId && <button type="button" disabled={dailySheetPending || (!canManage && !dailySheetOpen)} aria-expanded={dailySheetOpen} onClick={() => setDailySheetOpen(value => !value)} className="hpos-secondary-action"><ClipboardCheck size={14} /> Daily blind count sheet</button>}
        <small style={{ flex: '1 1 100%', color: '#806f76', fontSize: 11 }}>History is read-only and source-labelled. Stock linked only to archived products is hidden by default; tick Show archived to count or receive it. Count All requires a complete server read. Local counts record evidence and require separate approval for any variance; deliveries never ask for supplier, PO, lot, expiry or valuation data.</small>
      </section>
      {localAuthority && canAccessCapability(access, 'inventory.view') && isCommercialFeatureIncluded(
        'hospitality-pos', access?.entitlement?.commercial_package_key, 'lots_expiry', access?.entitlement?.enterprise_addons || [],
        access?.entitlement || null, access?.entitlement?.lodge_id || null
      ) && localOutletId && user?.id && (settings?.business_id || settings?.lodge_id || settings?.id) && <StockExpiryExposure
        key={`${String(settings?.business_id || settings?.lodge_id || settings?.id)}|${stockScopeKey}`} businessId={String(settings?.business_id || settings?.lodge_id || settings?.id)}
        outletId={localOutletId} actorStaffId={String(user.id)} />}
      {canReviewCounts && shortlistOpen && localOutletId && user?.id && <DailyCountShortlist
        key={stockScopeKey} outletId={localOutletId} actorStaffId={String(user.id)}
        canManageSettings={canAccessCapability(access, 'settings.manage')} onPendingChange={setShortlistPending} />}
      {localAuthority && hasStockCapability && dailySheetOpen && localOutletId && user?.id && <DailyCountSheet
        key={stockScopeKey} outletId={localOutletId} actorStaffId={String(user.id)} onPendingChange={setDailySheetPending} />}
      {showCreate && barOnly && <div className="no-print" aria-label="Bar category suggestions" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 10, color: '#806f76', fontSize: 11 }}><span style={{ fontWeight: 800 }}>Suggested categories:</span>{BAR_CATEGORY_SUGGESTIONS.map((category) => <button key={category} type="button" onClick={() => setNewItem((current) => ({ ...current, category }))} style={{ border: '1px solid #d7c4ba', borderRadius: 999, padding: '5px 9px', background: '#fff', color: '#54434f', fontSize: 11, fontWeight: 750 }}>{category}</button>)}</div>}
      <section style={{
        position: 'relative', overflow: 'hidden', borderRadius: 20, padding: '24px', color: '#fff',
        background: 'linear-gradient(135deg, #28202a 0%, #45303a 52%, #753e32 100%)',
        boxShadow: '0 18px 38px rgba(43, 27, 35, .24)'
      }}>
        <div style={{ position: 'absolute', width: 220, height: 220, borderRadius: '50%', background: 'rgba(255,255,255,.07)', right: -68, top: -112 }} />
        <div style={{ position: 'relative', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'start', gap: 18 }}>
          <div>
            <p style={{ margin: 0, color: 'rgba(255,255,255,.66)', fontSize: 11, fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase' }}>Service stock view</p>
            <h2 style={{ margin: '7px 0 5px', fontSize: 25, letterSpacing: '-.03em' }}>Know what is safe to sell</h2>
            <p style={{ margin: 0, maxWidth: 550, color: 'rgba(255,255,255,.78)', fontSize: 13, lineHeight: 1.5 }}>Create the bottles, kegs, mixers, snacks and prepared portions you count. Receive simple deliveries, record physical counts and record waste without opening a restaurant inventory workspace.</p>
          </div>
          <div style={{ display: 'flex', gap: 9 }}>
            <button type="button" onClick={loadItems} disabled={loading} aria-label="Refresh stock" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(255,255,255,.25)', color: '#fff', background: 'rgba(255,255,255,.1)', fontSize: 12, fontWeight: 800, cursor: loading ? 'wait' : 'pointer', opacity: loading ? .7 : 1 }}><RefreshCw className={loading ? 'is-spinning' : ''} size={14} /> {loading ? 'Refreshing…' : 'Refresh'}</button>
            {canManage && <button type="button" onClick={openCreate} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '10px 13px', borderRadius: 10, border: 0, color: '#33232b', background: '#f8d7a5', fontSize: 12, fontWeight: 800, cursor: 'pointer' }}><Plus size={14} /> Add stock item</button>}
          </div>
        </div>
        <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10, marginTop: 22 }}>
          {[
            ['Tracked items', stockReadVerified ? filtered.length : '—', Boxes, localAuthority ? 'Authenticated Bar outlet stock' : outletScoped ? 'Assigned outlet stock' : outletId ? 'Selected outlet stock' : 'All inventory records'],
            ['Need attention', stockReadVerified ? lowStock.length : '—', AlertTriangle, stockReadVerified ? (lowStock.length ? 'Below reorder level' : 'Nothing below reorder level') : 'Server confirmation required'],
            ['Available', stockReadVerified ? healthyStock.length : '—', PackageCheck, stockReadVerified ? 'Not below reorder level' : 'Server confirmation required']
          ].map(([label, value, Icon, description]) => <div key={label} style={{ padding: '13px 14px', borderRadius: 13, border: '1px solid rgba(255,255,255,.13)', background: 'rgba(16,10,16,.22)' }}><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'rgba(255,255,255,.75)', fontSize: 11, fontWeight: 800 }}><span>{label}</span><Icon size={15} /></div><strong style={{ display: 'block', marginTop: 5, fontSize: 24 }}>{value}</strong><small style={{ color: 'rgba(255,255,255,.64)', fontSize: 10 }}>{description}</small></div>)}
        </div>
      </section>

      <section style={{ marginTop: 18, borderRadius: 18, border: '1px solid rgba(72, 45, 56, .13)', background: 'linear-gradient(145deg, #fffdf9, #f8f2ed)', boxShadow: '0 10px 28px rgba(57, 38, 46, .08)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, padding: '18px 18px 14px', borderBottom: '1px solid rgba(72,45,56,.1)' }}>
          <div><h3 style={{ margin: 0, color: '#33232b', fontSize: 16 }}>Service stock list</h3><p style={{ margin: '4px 0 0', color: '#806f76', fontSize: 12 }}>Red rows need a manager decision before they affect service.</p></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', justifyContent: 'flex-end', gap: 8 }}>
            <label style={{ minWidth: 190, color: '#695961', fontSize: 10, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase' }}>
              {localAuthority ? 'Authenticated Bar outlet' : 'Stock outlet'}
              <select aria-label={localAuthority ? 'Authenticated Bar outlet' : 'Stock outlet'} value={localAuthority ? (outletId || localOutletId) : outletScoped ? outletId : outletId || 'all'} onChange={(event) => { const next = event.target.value === 'all' ? '' : event.target.value; setOutletId(next); loadItems(next) }} disabled={loading || localAuthority || (outletScoped && !outlets.length)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '9px 10px', borderRadius: 10, border: '1px solid rgba(72,45,56,.18)', background: '#fff', color: '#33232b', outline: 'none', fontSize: 12 }}>
                {!localAuthority && !outletScoped && <option value="all">All outlets</option>}
                {!localAuthority && outletScoped && !outlets.length && <option value="">No assigned outlet</option>}
                {outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}
              </select>
              <small style={{ display: 'block', marginTop: 3, color: '#917f87', fontSize: 10, fontWeight: 500, letterSpacing: 0, textTransform: 'none' }}>{localAuthority ? 'Stock operations stay within the signed-in Bar outlet.' : outletScoped ? 'Assigned outlet only' : 'Lodge-wide or selected outlet'}</small>
            </label>
            <label style={{ position: 'relative', minWidth: 240 }}><Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: '#8c7b82' }} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find stock…" style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px 9px 34px', borderRadius: 10, border: '1px solid rgba(72,45,56,.18)', background: '#fff', color: '#33232b', outline: 'none', fontSize: 12 }} /></label>
          </div>
        </div>
        {error && <ErrorNotice style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#9a3027', background: '#fff1ef', fontSize: 12 }}>{transportErrorMessage(error)}</ErrorNotice>}
        {pendingStockAction && <div role="alert" style={{ margin: '0 16px 12px', padding: '10px 12px', borderRadius: 10, color: '#6b4e12', background: '#fff6df', border: '1px solid #efd9a7', fontSize: 12 }}>A saved stock operation ({pendingStockAction.mode === 'count-all' ? 'Count All' : pendingStockAction.itemName}) has an unknown local outcome{pendingStockAction.at ? ` from ${new Date(pendingStockAction.at).toLocaleString()}` : ''}. Stock changes are paused until the original operation is resolved. {pendingStockAction.canRetry === false ? 'Sign in as the original operator on the original till to recover it.' : <button type="button" onClick={() => void checkSavedStockAction()} disabled={saving} style={{ marginLeft: 8, border: '1px solid #c9a44a', background: '#fffdf5', borderRadius: 8, padding: '4px 10px', fontWeight: 800, fontSize: 11, cursor: 'pointer' }}>{saving ? 'Checking…' : 'Check saved count'}</button>}</div>}
        {localAuthority && stockJournal?.scope === stockScopeKey && stockJournal.error && <div role="alert">{stockJournal.error} <button type="button" onClick={() => setStockJournalRefresh((value) => value + 1)}>Retry journal check</button></div>}
        {localAuthority && stockJournal?.scope === stockScopeKey && stockJournal.other && <div role="alert">Another saved operation must be resolved before changing stock. Open Manage &gt; System Health to review it.</div>}
        {notice && <div role="status" style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#215e47', background: '#e9f6ef', fontSize: 12 }}>{notice}</div>}
        {localAuthority && !stockReadVerified && <div role="status" style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#79551e', background: '#fff6df', fontSize: 12 }}>Local stock is unavailable or unverified. Refresh the local stock read before relying on counts; this state does not confirm an empty stock list.</div>}
        {localAuthority && stockReadVerified && !scopedItems.length && <div role="status" style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#695961', background: '#fffdf9', fontSize: 12 }}>Verified local stock list is empty for this Bar outlet. Add the first counted item through the existing Products setup flow.</div>}
        {localAuthority && agingError && <div role="status" style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#79551e', background: '#fff6df', fontSize: 12 }}>Stock age details are unavailable; on-hand rows remain a separate read. {transportErrorMessage(agingError)}</div>}
        {!localAuthority && (!stockCountsReady || agingError) && <div role="status" style={{ margin: 16, padding: '10px 12px', borderRadius: 10, color: '#79551e', background: '#fff6df', fontSize: 12 }}>Offline — showing last saved stock. Reconnect and refresh before counting.{agingError ? ` ${transportErrorMessage(agingError)}` : ''}</div>}
        {loading ? <div aria-live="polite" style={{ padding: 52, textAlign: 'center', color: '#806f76', fontSize: 13 }}>Loading stock…</div> : <div style={{ overflowX: 'auto' }}><table aria-label="Service stock list" style={{ width: '100%', minWidth: 980, borderCollapse: 'collapse', fontSize: 13 }}><thead><tr style={{ background: 'rgba(74,44,56,.045)' }}>{['Item', 'Barcode', 'Status', 'On hand', 'Reorder point', 'Unit cost', 'Stock age', 'Actions'].map((heading) => <th key={heading} style={{ padding: '11px 18px', textAlign: 'left', color: '#806f76', fontSize: 10, fontWeight: 800, letterSpacing: '.08em', textTransform: 'uppercase' }}>{heading}</th>)}</tr></thead><tbody>{filtered.map((item) => {
          const attention = isLow(item)
          const age = agingByItem.get(item.id)
          const receiptDate = formatAgeDate(age?.last_received_at)
          const soldDate = formatAgeDate(age?.last_sold_at)
              return <tr key={item.id} style={{ background: attention ? 'rgba(194, 70, 55, .055)' : 'transparent', borderTop: '1px solid rgba(72,45,56,.08)' }}><td style={{ padding: '13px 18px', color: '#33232b', fontWeight: 800 }}>{item.name}<small style={{ display: 'block', marginTop: 2, color: '#917f87', fontWeight: 500 }}>{item.category || 'Uncategorised'}</small></td><td style={{ padding: '13px 18px', color: '#695961', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 11 }}>{item.barcode || '—'}</td><td style={{ padding: '13px 18px' }}><span style={{ display: 'inline-block', padding: '4px 8px', borderRadius: 999, fontSize: 10, fontWeight: 800, color: attention ? '#a53a30' : '#28624d', background: attention ? '#fde5e1' : '#e4f4ea' }}>{attention ? 'Needs attention' : 'Available'}</span></td><td style={{ padding: '13px 18px', color: attention ? '#a53a30' : '#2e6450', fontWeight: 800 }}>{stockNumber(item)} {item.unit || 'each'}</td><td style={{ padding: '13px 18px', color: '#695961' }}>{reorderNumber(item) || '—'}</td><td style={{ padding: '13px 18px', color: '#695961' }}>{item.latest_unit_cost != null ? `${currency}${Number(item.latest_unit_cost).toFixed(2)}` : '—'}</td><td style={{ padding: '13px 18px', color: '#695961' }}><strong style={{ display: 'block', color: age?.age_bucket?.startsWith('Critical') ? '#a53a30' : '#5b4851', fontSize: 11 }}>{age?.age_bucket || 'Unavailable'}</strong><small style={{ display: 'block', marginTop: 2 }}>{ageDescription(age)}{receiptDate ? ` · ${receiptDate}` : ''}</small><small style={{ display: 'block', marginTop: 2, color: '#917f87' }}>{soldDate ? `Last sold ${soldDate}` : 'No recorded sale'}</small></td><td style={{ padding: '13px 18px' }}>{canManage && !pendingStockAction ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}><button type="button" onClick={() => openEdit(item)} style={{ border: '1px solid #d7c4ba', background: '#fff', borderRadius: 8, padding: '6px 8px', fontWeight: 800, fontSize: 11 }}>Edit</button><button type="button" onClick={() => { setActionForm({ quantity: '', reasonCode: 'delivery_received', reasonDetail: '', reason: '' }); setStockAction({ mode: 'receive', item, operationId: crypto.randomUUID() }) }} style={{ border: '1px solid #d7c4ba', background: '#fff', borderRadius: 8, padding: '6px 8px', fontWeight: 800, fontSize: 11 }}>Receive</button><button type="button" onClick={() => { setActionForm({ quantity: String(stockNumber(item)), reasonCode: 'routine_count', reasonDetail: '', reason: '' }); setStockAction({ mode: 'count', item, operationId: crypto.randomUUID() }) }} style={{ border: 0, background: '#3d2b34', color: '#fff', borderRadius: 8, padding: '6px 8px', fontWeight: 800, fontSize: 11 }}><ClipboardCheck size={12} style={{ display: 'inline', marginRight: 4 }}/>Count</button><button type="button" onClick={() => openWasteAction(item)} style={{ border: '1px solid #d7c4ba', background: '#fff', borderRadius: 8, padding: '6px 8px', fontWeight: 800, fontSize: 11 }}>Waste</button>{!localAuthority && <button type="button" onClick={() => printBarcodeLabel(item)} disabled={!item.barcode} style={{ border: '1px solid #d7c4ba', background: '#fff', borderRadius: 8, padding: '6px 8px', fontWeight: 800, fontSize: 11, opacity: item.barcode ? 1 : .55 }}>Print label</button>}</div> : '—'}</td></tr>
        })}{!filtered.length && <tr><td colSpan="8" style={{ padding: 44, textAlign: 'center', color: '#806f76' }}>{!stockReadVerified ? 'Stock could not be verified. Refresh and resolve the local stock-read error before treating this list as empty.' : items.length ? (outletScoped && !outletId ? 'No assigned outlet is available for this operator.' : 'No stock items match this outlet or search.') : localAuthority ? 'No stock items yet. Add the first counted item in Products to start.' : 'No stock items yet. Add the first bottle, keg, snack or prepared portion.'}</td></tr>}</tbody></table></div>}
      </section>

      {showWizard && barOnly && (
        <HposProductWizard
          modifierGroups={wizardModifiers}
          onClose={() => setShowWizard(false)}
          onSaved={() => {
            loadItems()
          }}
        />
      )}

      {showCreate && <div className="hpos-modal-backdrop" role="presentation"><section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-create-title"><button className="hpos-service-dialog__close" type="button" onClick={() => { setShowCreate(false); setEditingItem(null); setStockItemOperation(null); setStockItemOutcomeUnknown(false) }} disabled={saving || stockItemOutcomeUnknown} aria-label="Close"><X size={18}/></button><p className="hpos-eyebrow">Base bar stock</p><h2 id="bar-stock-create-title">{editingItem ? 'Edit stock item' : 'Add a counted stock item'}</h2><p>{editingItem ? 'Update the name, category, counted unit, reorder point or cost basis. Use Receive, Count or Waste to change on-hand stock.' : 'Use one record for the exact unit you count, such as a 330ml bottle, one keg, one snack packet, one prepared food portion, or kilograms of potatoes.'}</p><div className="hpos-service-form hpos-service-form--two"><label className="is-wide">Item name<input autoFocus value={newItem.name} onChange={(e) => setNewItem({ ...newItem, name: e.target.value })} placeholder="Heineken 330ml" disabled={stockItemOutcomeUnknown}/></label><label>Category<input value={newItem.category} onChange={(e) => setNewItem({ ...newItem, category: e.target.value })} disabled={stockItemOutcomeUnknown}/></label><label>Counted unit<select value={newItem.unit} onChange={(e) => setNewItem({ ...newItem, unit: e.target.value })} disabled={stockItemOutcomeUnknown}>{BAR_COUNTED_UNITS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><small>Use kilograms or grams for weighed ingredients such as potatoes.</small></label>{localAuthority ? <label>Stock location<input readOnly value={outlets.find((outlet) => String(outlet.id) === localOutletId)?.name || 'Unavailable'} /><small>Bound to the authenticated Bar outlet.</small></label> : <label>Stock location<select value={newItem.outlet_id || ''} onChange={(e) => setNewItem({ ...newItem, outlet_id: e.target.value })} disabled={stockItemOutcomeUnknown}><option value="">Unassigned</option>{outlets.filter((outlet) => outlet?.is_active !== false).map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}{outlet.type === 'beverage' ? ' (Bar)' : ''}</option>)}</select>{barOnly && <small>Use a Bar location when this item may be sold as a 6-pack, 12-pack or case.</small>}</label>}{!editingItem && <label>Opening quantity<input type="number" min="0" step="0.01" value={newItem.opening_stock} onChange={(e) => setNewItem({ ...newItem, opening_stock: e.target.value })} disabled={stockItemOutcomeUnknown}/></label>}<label>Low-stock level<input type="number" min="0" step="0.01" value={newItem.reorder_level} onChange={(e) => setNewItem({ ...newItem, reorder_level: e.target.value })} disabled={stockItemOutcomeUnknown}/></label><label className="is-wide">Barcode<div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input ref={barcodeInputRef} value={newItem.barcode} onChange={(e) => { setBarcodeTouched(true); setBarcodeScanStatus(''); setNewItem({ ...newItem, barcode: e.target.value }) }} placeholder="Scan or enter barcode" inputMode="text" autoComplete="off" style={{ flex: 1 }} disabled={stockItemOutcomeUnknown}/><button type="button" onClick={() => { setBarcodeCaptureActive(true); setBarcodeScanStatus('Waiting for scanner…'); requestAnimationFrame(() => barcodeInputRef.current?.focus()) }} disabled={saving || stockItemOutcomeUnknown} aria-label="Scan barcode"><ScanLine size={14} /> {barcodeCaptureActive ? 'Scanning…' : 'Scan'}</button>{newItem.barcode && <button type="button" onClick={() => { setNewItem({ ...newItem, barcode: '' }); setBarcodeTouched(true); setBarcodeScanStatus('Barcode cleared') }} disabled={saving || stockItemOutcomeUnknown} aria-label="Clear barcode"><X size={14} /></button>}</div><small>Leading zeroes are preserved. Scan the product label or enter the code manually.</small>{barcodeScanStatus && <span role="status" style={{ display: 'block', marginTop: 4, color: barcodeCaptureActive ? '#79551e' : '#28624d', fontSize: 11 }}>{barcodeScanStatus}</span>}</label><label>Unit cost ({currency})<input type="number" min="0" step="0.01" value={newItem.unit_cost} onChange={(e) => setNewItem({ ...newItem, unit_cost: e.target.value })} disabled={stockItemOutcomeUnknown}/></label></div>{stockItemOutcomeUnknown && <p role="alert">The save outcome is unknown. Retry with these unchanged details to resolve the saved operation; the form is locked.</p>}<footer><button type="button" onClick={() => { setShowCreate(false); setEditingItem(null); setStockItemOperation(null); setStockItemOutcomeUnknown(false) }} disabled={saving || stockItemOutcomeUnknown}>Cancel</button><button type="button" className="hpos-primary-action" onClick={saveItem} disabled={saving}>{saving ? 'Saving…' : stockItemOutcomeUnknown ? 'Retry exact save' : editingItem ? 'Save changes' : 'Add stock item'}</button></footer></section></div>}

      {countReviewOpen && <div className="hpos-modal-backdrop" role="presentation"><section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="count-review-title">
        <h2 id="count-review-title">Review count variances</h2>
        <p>Counts preserve the original observation. A different authorised manager must approve an adjustment. Stock that moved since the count requires a new count.</p>
        {countReviewRead === 'loading' && <p role="status">Loading verified count reviews…</p>}
        {countReviewRead === 'error' && <p role="alert">Count reviews are unavailable. <button type="button" onClick={() => void openCountReviews()}>Retry reviews</button></p>}
        {countReviewRead === 'ready' && countPatterns === null && <p role="status">Repeated-count guidance is unavailable because the trading date or source snapshot could not be verified.</p>}
        {countReviewRead === 'ready' && Boolean(countPatterns?.length) && <details>
          <summary>Repeated count differences for review</summary>
          <p>These signals use the latest count on each of five trading dates within 45 days. At least three differences were at least one base unit and 5% of the recorded quantity. They do not establish a cause.</p>
          {countPatterns?.map((pattern) => <div key={`${pattern.productId}:${pattern.lotId || ''}`}>
            <strong>{pattern.productName || pattern.productId}</strong>{pattern.lotId && <> · Lot {pattern.lotId}</>} · {pattern.materialCount} of 5 dates
            <ul>{pattern.sources.map((source) => <li key={source.id}>{source.date} · Difference {source.difference} {pattern.unit} · Count {source.id}</li>)}</ul>
          </div>)}
        </details>}
        {countReviewRead === 'ready' && countReviews.filter((row) => ['pending', 'conflict'].includes(row.status)).length === 0 && <p>No pending variances are available.</p>}
        {countReviews.filter((row) => ['pending', 'conflict'].includes(row.status)).map((row) => <div key={row.id} style={{ padding: '10px 0', borderBottom: '1px solid #ddd' }}>
          <strong>{row.product_name}</strong> · Recorded {row.baseline_quantity} {row.unit} · Counted {row.counted_quantity} {row.unit}
          <small style={{ display: 'block' }}>{row.reason}</small>
          {row.status === 'conflict' ? <p role="status">Stock changed after this observation. Recount before applying.</p> : canManage && <button type="button" onClick={() => setCountReviewForm({ countId: row.id, operationId: crypto.randomUUID(), reason: '', pin: '', lot: Boolean(row.lot_id), disposition: 'unexplained' })}>Review adjustment</button>}
        </div>)}
        {countReviewForm && <form onSubmit={(event) => { event.preventDefault(); void applyCountReview() }}>
          {countReviewForm.lot && <label>Variance disposition<select value={countReviewForm.disposition} onChange={(event) => setCountReviewForm({ ...countReviewForm, disposition: event.target.value })}><option value="unexplained">Unexplained variance</option><option value="waste">Waste</option><option value="comp">Comp-related shortage</option></select></label>}
          <label>Adjustment reason<input value={countReviewForm.reason} maxLength={500} onChange={(event) => setCountReviewForm({ ...countReviewForm, reason: event.target.value })} required /></label>
          <label>Different manager’s PIN<input type="password" inputMode="numeric" autoComplete="off" value={countReviewForm.pin} onChange={(event) => setCountReviewForm({ ...countReviewForm, pin: event.target.value })} required /></label>
          <button type="submit" disabled={saving || !canManage}>{saving ? 'Applying…' : 'Approve and apply variance'}</button>
        </form>}
        <button type="button" disabled={saving} onClick={() => { countReviewSequence.current += 1; setCountReviewOpen(false); setCountReviewForm(null) }}>Close</button>
      </section></div>}
      {countAllOpen && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-count-all-title" style={{ maxWidth: 900 }}>
            <button className="hpos-service-dialog__close" type="button" onClick={() => { setCountAllOpen(false); setCountOperationId(null) }} disabled={saving} aria-label="Close"><X size={18}/></button>
            <p className="hpos-eyebrow">One atomic stock operation</p>
            <h2 id="bar-stock-count-all-title">Review Count All</h2>
            <p>Scope: {countLines.length} item{countLines.length === 1 ? '' : 's'} in the selected outlet. These expected quantities came from the certified server read. If stock changes before posting, the server rejects the whole operation and no line is partially applied.</p>
            <div style={{ maxHeight: 430, overflowY: 'auto', border: '1px solid #eadfe0', borderRadius: 10 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead><tr><th style={{ textAlign: 'left', padding: 8 }}>Item</th><th style={{ textAlign: 'right', padding: 8 }}>Expected</th><th style={{ textAlign: 'right', padding: 8 }}>Physical</th><th style={{ textAlign: 'left', padding: 8 }}>Reason</th></tr></thead>
                <tbody>{countLines.map((line, index) => <tr key={line.item_id} style={{ borderTop: '1px solid #eee5e9' }}><td style={{ padding: 8 }}><strong>{line.item_name}</strong><small style={{ display: 'block', color: '#917f87' }}>{line.unit}</small></td><td style={{ padding: 8, textAlign: 'right' }}>{line.expected_qty}</td><td style={{ padding: 8, textAlign: 'right' }}><input aria-label={`${line.item_name} physical quantity`} type="number" min="0" step="0.01" value={line.actual_qty} onChange={(event) => setCountLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, actual_qty: event.target.value } : row))} style={{ width: 88, padding: 6 }} /></td><td style={{ padding: 8 }}><input aria-label={`${line.item_name} count reason`} value={line.reason} onChange={(event) => setCountLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, reason: event.target.value } : row))} placeholder="Routine count" style={{ width: '100%', padding: 6 }} /></td></tr>)}</tbody>
              </table>
            </div>
            <label style={{ display: 'block', marginTop: 10 }}>Batch note (optional)<input value={countNotes} onChange={(event) => setCountNotes(event.target.value)} maxLength={300} placeholder="Weekly bar count" /></label>
            <footer><button type="button" onClick={() => { setCountAllOpen(false); setCountOperationId(null) }} disabled={saving}>Cancel</button><button type="button" className="hpos-primary-action" onClick={postCountAll} disabled={saving || !stockCountsQueueable}>{saving ? 'Posting…' : 'Record Count All'}</button></footer>
          </section>
        </div>
      )}

      {deliveryOpen && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-delivery-title" style={{ maxWidth: 820 }}>
            <button className="hpos-service-dialog__close" type="button" onClick={() => { setDeliveryOpen(false); setDeliveryOperationId(null) }} disabled={saving} aria-label="Close"><X size={18}/></button>
            <p className="hpos-eyebrow">Simple delivery · Base stock</p><h2 id="bar-stock-delivery-title">Receive a multi-line delivery</h2>
            <p>Scan or look up each existing stock item, enter quantities and a reason, then post all lines in one atomic operation. Supplier, PO, lot, expiry and valuation fields are intentionally outside Base.</p>
            <div style={{ display: 'flex', gap: 7, alignItems: 'end', marginBottom: 10 }}><label style={{ flex: 1 }}>Barcode lookup<input autoFocus value={deliveryBarcode} onChange={(event) => setDeliveryBarcode(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); lookupDeliveryBarcode() } }} placeholder="Scan barcode and press Enter" /></label><button type="button" onClick={lookupDeliveryBarcode} disabled={saving}><ScanLine size={14} /> Look up</button></div>
            {deliveryLookup && <p role="status" style={{ margin: '0 0 10px', color: '#806f76', fontSize: 11 }}>{deliveryLookup}</p>}
            <label style={{ display: 'block', marginBottom: 10 }}>Select item from current stock list<select value="" onChange={(event) => addDeliveryItem(filtered.find((item) => item.id === event.target.value))}><option value="">Choose an item…</option>{filtered.filter((item) => !deliveryLines.some((line) => line.item_id === item.id)).map((item) => <option key={item.id} value={item.id}>{item.name}{item.barcode ? ` · ${item.barcode}` : ''}</option>)}</select></label>
            <div style={{ maxHeight: 290, overflowY: 'auto', border: '1px solid #eadfe0', borderRadius: 10 }}>{deliveryLines.length ? deliveryLines.map((line, index) => <div key={line.item_id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 90px minmax(150px, 1fr) 30px', gap: 7, alignItems: 'end', padding: 9, borderBottom: '1px solid #eee5e9' }}><strong style={{ fontSize: 12 }}>{line.item_name}<small style={{ display: 'block', color: '#917f87', fontWeight: 500 }}>{line.unit}</small></strong><label>Qty<input type="number" min="0.01" step="0.01" value={line.quantity} onChange={(event) => setDeliveryLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, quantity: event.target.value } : row))} /></label><label>Reason<input value={line.reason} onChange={(event) => setDeliveryLines((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, reason: event.target.value } : row))} placeholder="Delivery received" /></label><button type="button" onClick={() => setDeliveryLines((current) => current.filter((_, rowIndex) => rowIndex !== index))} aria-label={`Remove ${line.item_name}`}><X size={14} /></button></div>) : <p style={{ padding: 18, color: '#806f76', fontSize: 12 }}>No lines selected yet.</p>}</div>
            <label style={{ display: 'block', marginTop: 10 }}>Batch note (optional)<input value={deliveryNotes} onChange={(event) => setDeliveryNotes(event.target.value)} maxLength={300} placeholder="Morning delivery" /></label>
            <footer><button type="button" onClick={() => { setDeliveryOpen(false); setDeliveryOperationId(null) }} disabled={saving}>Cancel</button><button type="button" className="hpos-primary-action" onClick={postDelivery} disabled={saving || !deliveryLines.length}>{saving ? 'Posting…' : 'Receive delivery'}</button></footer>
          </section>
        </div>
      )}

      {stockAction && <div className="hpos-modal-backdrop" role="presentation"><section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-action-title"><button className="hpos-service-dialog__close" type="button" onClick={() => { setStockAction(null); setActionForm({ quantity: '', reasonCode: '', reasonDetail: '', reason: '', approvalPin: '' }) }} disabled={saving} aria-label="Close"><X size={18}/></button><p className="hpos-eyebrow">Audited stock movement</p><h2 id="bar-stock-action-title">{stockAction.mode === 'count' ? `Count ${stockAction.item.name}` : stockAction.mode === 'waste' ? `Record waste — ${stockAction.item.name}` : `Receive ${stockAction.item.name}`}</h2><p>{stockAction.mode === 'count' ? `Enter the physical quantity on hand. The system currently records ${stockNumber(stockAction.item)} ${stockAction.item.unit || 'each'}.` : stockAction.mode === 'waste' ? `Enter only the quantity wasted or lost. The system currently records ${stockNumber(stockAction.item)} ${stockAction.item.unit || 'each'}. This removes stock with an auditable waste movement.` : 'Enter only the quantity physically received in this delivery.'}</p><div className="hpos-service-form"><label>{stockAction.mode === 'count' ? 'Physical quantity on hand' : stockAction.mode === 'waste' ? 'Quantity wasted' : 'Quantity received'}<input autoFocus type="number" min="0" step="0.01" value={actionForm.quantity} onChange={(e) => setActionForm({ ...actionForm, quantity: e.target.value })}/></label><label>Reason category<select value={actionForm.reasonCode} onChange={(e) => setActionForm({ ...actionForm, reasonCode: e.target.value })}>{(STOCK_ACTION_REASONS[stockAction.mode] || []).map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</select></label><label>{stockAction.mode === 'count' ? 'Count note / reference' : stockAction.mode === 'waste' ? 'Waste note / reference' : 'Delivery note / reference'}<input value={actionForm.reasonDetail || actionForm.reason || ''} onChange={(e) => setActionForm({ ...actionForm, reasonDetail: e.target.value, reason: e.target.value })} placeholder={stockAction.mode === 'count' ? 'Weekly bottle count' : stockAction.mode === 'waste' ? 'Burnt fries batch' : 'Delivery note or reference'}/></label>{localAuthority && stockAction.mode === 'waste' && <label>Approving manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={actionForm.approvalPin || ''} onChange={(e) => setActionForm({ ...actionForm, approvalPin: e.target.value })} placeholder="Different manager's PIN"/><small>A different authorised manager must approve this local waste movement.</small></label>}</div><p style={{ fontSize: 12, color: '#806f76' }}>Reason code and custom detail are stored with one idempotent, auditable stock movement. It never edits the displayed balance directly.</p><footer><button type="button" onClick={() => { setStockAction(null); setActionForm({ quantity: '', reasonCode: '', reasonDetail: '', reason: '', approvalPin: '' }) }} disabled={saving}>Cancel</button><button type="button" className="hpos-primary-action" onClick={recordStockAction} disabled={saving}>{saving ? 'Recording…' : stockAction.mode === 'count' ? 'Post count' : stockAction.mode === 'waste' ? 'Record waste' : 'Receive stock'}</button></footer></section></div>}
      {allHistoryOpen && <div className="hpos-modal-backdrop no-print" role="presentation"><section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-all-history-title" style={{ maxWidth: 980 }}><button className="hpos-service-dialog__close" type="button" onClick={() => setAllHistoryOpen(false)} aria-label="Close"><X size={18} /></button><p className="hpos-eyebrow">Immutable stock evidence</p><h2 id="bar-stock-all-history-title">Count and delivery history</h2><p>Read-only history includes the server-recorded actor, expected quantity, physical quantity, delta and reason. It never substitutes a cache for a certified ledger.</p>{allHistory.loading && <p role="status">Loading stock operation history…</p>}{allHistory.error && <ErrorNotice style={{ color: '#a53a30' }}>{allHistory.error}</ErrorNotice>}{!allHistory.loading && !allHistory.error && <><p style={{ fontSize: 11, color: allHistory.complete ? '#28624d' : '#9a621e' }}>{allHistory.complete ? 'Server-confirmed history.' : `Not certified (${allHistory.source || 'unknown'}). Reconnect before relying on this history.`}</p><div style={{ maxHeight: 420, overflowY: 'auto' }}>{allHistory.rows.length ? <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}><thead><tr><th style={{ textAlign: 'left', padding: 7 }}>Date</th><th style={{ textAlign: 'left', padding: 7 }}>Item</th><th style={{ textAlign: 'left', padding: 7 }}>Operation</th><th style={{ textAlign: 'right', padding: 7 }}>Expected</th><th style={{ textAlign: 'right', padding: 7 }}>Actual</th><th style={{ textAlign: 'right', padding: 7 }}>Delta</th><th style={{ textAlign: 'left', padding: 7 }}>Reason / actor</th></tr></thead><tbody>{allHistory.rows.map((row) => <tr key={row.id || `${row.operation_id}-${row.item_id}`} style={{ borderTop: '1px solid #eee5e9' }}><td style={{ padding: 7 }}>{formatAgeDate(row.created_at) || '—'}</td><td style={{ padding: 7 }}>{row.item_name || 'Item'}<small style={{ display: 'block', color: '#917f87' }}>{row.item_unit || 'each'}</small></td><td style={{ padding: 7 }}>{row.reference_type === 'bar_physical_count' ? 'Physical count' : 'Simple delivery'}</td><td style={{ padding: 7, textAlign: 'right' }}>{row.expected_qty == null ? '—' : Number(row.expected_qty)}</td><td style={{ padding: 7, textAlign: 'right' }}>{row.actual_qty == null ? '—' : Number(row.actual_qty)}</td><td style={{ padding: 7, textAlign: 'right' }}>{Number(row.delta || 0)}</td><td style={{ padding: 7 }}>{row.reason_code || '—'}{row.notes ? ` · ${row.notes}` : ''}<small style={{ display: 'block', color: '#917f87' }}>{row.actor_name || row.actor_id || 'Unknown actor'}</small></td></tr>)}</tbody></table> : <p>No Bar Base count or delivery operations recorded.</p>}</div></>}</section></div>}
      {historyItemId && <div className="hpos-modal-backdrop no-print" role="presentation"><section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="bar-stock-history-title"><button className="hpos-service-dialog__close" type="button" onClick={() => setHistoryItemId(null)} aria-label="Close"><X size={18} /></button><p className="hpos-eyebrow">Read-only ledger</p><h2 id="bar-stock-history-title">Movement history</h2><p>Server-scoped history for {filtered.find((item) => item.id === historyItemId)?.name || 'this item'}. It cannot change stock.</p>{localAuthority && localOutletId && user?.id && (settings?.business_id || settings?.lodge_id || settings?.id) && <StockMovementReview key={stockScopeKey + ':' + historyItemId} bridge={window.api?.barLocal} businessId={String(settings.business_id || settings.lodge_id || settings.id)} outletId={localOutletId} actorStaffId={String(user.id)} productId={String(historyItemId)} />}{movementHistory[historyItemId]?.loading && <p role="status">Loading movement history…</p>}{movementHistory[historyItemId]?.error && <ErrorNotice style={{ color: '#a53a30' }}>{movementHistory[historyItemId].error}</ErrorNotice>}{movementHistory[historyItemId] && !movementHistory[historyItemId].loading && !movementHistory[historyItemId].error && <><p style={{ fontSize: 11, color: movementHistory[historyItemId].complete ? '#28624d' : '#9a621e' }}>{movementHistory[historyItemId].complete ? 'Server-confirmed ledger read.' : `Not certified (${movementHistory[historyItemId].source || 'unknown'}). Reconnect before relying on this history.`}</p><div style={{ maxHeight: 360, overflowY: 'auto' }}>{movementHistory[historyItemId].rows?.length ? <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}><thead><tr><th style={{ textAlign: 'left', padding: 7 }}>Date</th><th style={{ textAlign: 'left', padding: 7 }}>Movement</th><th style={{ textAlign: 'right', padding: 7 }}>Quantity</th><th style={{ textAlign: 'left', padding: 7 }}>Reason / reference</th></tr></thead><tbody>{movementHistory[historyItemId].rows.map((row) => <tr key={row.id || `${row.created_at}-${row.quantity}`} style={{ borderTop: '1px solid #eee5e9' }}><td style={{ padding: 7 }}>{formatAgeDate(row.created_at) || '—'}</td><td style={{ padding: 7 }}>{row.movement_type || 'Movement'}</td><td style={{ padding: 7, textAlign: 'right' }}>{Number(row.quantity || 0)}</td><td style={{ padding: 7 }}>{row.notes || row.reference_type || '—'}</td></tr>)}</tbody></table> : <p>No movements recorded for this item.</p>}</div></>}</section></div>}
      {printSheet && <section className="hpos-stock-print-sheet" aria-label="Printable blank stock count sheet"><h1>Blank physical stock count sheet</h1><p>{settings?.business_name || settings?.company_name || 'Bar'} · {outletId ? (outlets.find((outlet) => String(outlet.id) === String(outletId))?.name || 'Selected outlet') : 'All outlets'} · Printed {new Date().toLocaleString()}</p><p className={stockCountsReady ? 'is-certified' : 'is-provisional'}>{stockCountsReady ? 'Prepared from a server-confirmed item list. Quantity fields are intentionally blank for a physical count.' : 'PROVISIONAL ITEM LIST — server confirmation is unavailable. Do not use this sheet as certified stock-on-hand evidence; reconnect and refresh first.'}</p><table><thead><tr><th>Item</th><th>Category</th><th>Unit</th><th>Physical quantity</th><th>Notes / reason</th></tr></thead><tbody>{filtered.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.category || 'Uncategorised'}</td><td>{item.unit || 'each'}</td><td>&nbsp;</td><td>&nbsp;</td></tr>)}</tbody></table><footer>Post completed counts through the audited Count action. This blank sheet does not alter stock and does not include cached on-hand quantities.</footer></section>}
    </div>
  )
}
