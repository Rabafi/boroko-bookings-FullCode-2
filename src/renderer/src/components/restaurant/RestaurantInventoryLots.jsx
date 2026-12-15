// @ts-check
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CalendarClock, CheckCircle2, PackageCheck, Pencil, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { ErrorNotice } from '../shared/ErrorNotice'
import { createBarLocalRestaurantStockApi } from './barLocalRestaurantStockApi.js'
import { normalizeBarcode } from '../../../../shared/barcodeScanner.js'

/**
 * Expected UI fields from the existing inventory readers. The cloud IPC and
 * RPC paths still resolve unknown; the existing array guards remain the only
 * runtime checks and these views do not validate parsed data.
 * The cloud mutation handlers in src/main/index.js forward DB-facade results;
 * src/main/domains/pos.js sends the record/update/write-off inventory-lot RPCs
 * to Supabase. The preload and renderer API type these results as unknown, so
 * InventoryLotMutationExpectedView below is an unvalidated expected shape only;
 * it establishes neither runtime validation nor stock or financial finality.
 * @typedef {{id: string, name: string, unit?: string|null}} InventoryRegistrationItemExpectedView
 * @typedef {{base_unit: string, base_per_bottle: string, bottles_per_case: number, base_per_pour: string, conversion_version: number}} InventoryLotConversionExpectedView
 * @typedef {{id: string, lot_id: string, inventory_item_id: string, inventory_item_name?: string|null, item_name?: string|null, barcode?: string|null, unit?: string|null, lot_code?: string|null, expires_on?: string|null, received_quantity?: number|string|null, allocated_quantity?: number|string|null, remaining_quantity?: number|string|null, stock_quantity?: string, stock_version?: number, product_version?: number, unit_cost?: string|null, source_kind?: string|null, sale_eligible?: boolean, countable?: boolean, version?: number, provenance?: string|null, conversion_version?: number|null, conversion_base_unit?: string|null, base_per_bottle?: string|null, bottles_per_case?: number|null, base_per_pour?: string|null, conversion?: InventoryLotConversionExpectedView|null, supplier_reference?: string|null, received_at?: string|null, expiry_status?: string|null, case_receipt_id?: string|null, receipt_case_quantity?: string|null, receipt_bottle_quantity?: string|null, receipt_base_quantity?: string|null, receipt_equivalent_pours?: string|null, receipt_case_unit_cost?: string|null, receipt_total_cost?: string|null, receipt_base_unit_cost?: string|null, receipt_supplier_reference?: string|null}} InventoryExpiryLotExpectedView
 * @typedef {{success: true, unchanged?: boolean, duplicate?: boolean, quantity_written_off?: number|string|null}|{success: false, error?: string}} InventoryLotMutationExpectedView
 * @typedef {{message?: string}} InventoryLotErrorExpectedView
 *
 * These report shapes follow the SQL projections in migrations 0150/0166,
 * 0188 and 0160. They are expected renderer views, not extra runtime
 * validation of the IPC/query payload. The local API retains its existing
 * field checks; cloud paths retain only their existing array guards.
 * @typedef {{operation_id: string, commit_sequence: string|number, movement_class: string, event_kind: string, reason: string, quantity: string|number, frozen_cost: string|number|null, reference: string|null, sale_id: string|null, receipt_number: string|null, linked_lot_id: string|null, event_lot_id?: string, event_lot_code?: string|null, comp: {comp_id: string, sale_line_id: string, product_id: string, reason: string, menu_value_discount: string|number, approved_by_staff_id: string, approved_by_name: string, tax_removed: true}|null, sale_lines: Array<{sale_line_id: string, product_id: string, name: string, quantity: string|number, gross_discount: string|number|null}>}} InventoryMovementBreakdownExpectedView
 * @typedef {{id: string, business_date: string, created_at: string|null, item_name: string, product_id: string, lot_id: string, lot_code: string|null, unit: string, expected_quantity: string, counted_quantity: string, variance_quantity: string, conversion_version: number|null, counted_bottles: string|null, counted_pours: string|null, cost_complete: boolean, variance_value: string|null, disposition_code: string, counted_by_name: string, approved_by_name: string, reason: string, origin_reason: string|null, origin_reference: string|null, source_kind: string, commit_sequence: string|number, movement_breakdown: InventoryMovementBreakdownExpectedView[]}} InventoryCountHistoryExpectedView
 * @typedef {{stock_lot_event_id: string, business_date: string, menu_item_name: string, source_kind: 'sale'|'comp', comp_reason: string|null, approved_by_name: string|null, lot_code_snapshot: string|null, lot_id: string, allocated_quantity: string, allocated_frozen_cost: string, sale_line_id: string, recipe_component_id: string, stock_movement_id: string, operation_id: string}} InventoryRecipeLotAllocationExpectedView
 * @typedef {{status: 'complete'|'historical_unavailable'|'not_applicable', allocation_count: number, historical_unavailable_components: number, allocations: InventoryRecipeLotAllocationExpectedView[]}} InventoryRecipeLotAttributionExpectedView
 * @typedef {{product_id: string, inventory_item_name: string, unit: string, recipe_basis: string, cost_complete: boolean, severity: string, theoretical_quantity: string|null, actual_quantity: string, variance_quantity: string, variance_value: string|null, linked_recipes: Array<{recipe_name: string}>, lot_attribution: InventoryRecipeLotAttributionExpectedView}} InventoryRecipeVarianceExpectedView
 * @typedef {{business_date: string, receipt_number: string|null, item_names: string, reason: string, operator_name: string|null, cost_complete: boolean, preparation_loss_cost: string|null}} InventoryPreparationLossExpectedView
 * @typedef {{product_id: string, product_name: string, base_unit: string, product_version: number, conversion_version: number, base_per_bottle: string|null, bottles_per_case: number|null, base_per_pour: string|null, stock_version: number, stock_quantity: string, active: boolean, track_stock: boolean}} InventoryUnitConversionExpectedView
 * @typedef {{command: string, operation_id: string, base_payload: Record<string, unknown>, payload: Record<string, unknown>, business_id: string, outlet_id: string, actor_staff_id: string}} InventoryPendingLotIntentExpectedView
 * @typedef {{operation_id: string, command: string, payload: Record<string, unknown>}} InventoryPendingProtectedIntentExpectedView
 * @typedef {{variance_quantity: string|number, cost_complete: boolean, variance_value: string|number|null, disposition_code: 'waste'|'comp'|'unexplained', lot_id: string}} InventoryBlindCountCommittedExpectedView
 */

const INPUT = 'mt-1 w-full rounded-xl border border-[#d7c9c8] bg-white px-3 py-2.5 text-sm text-[#35242c] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]'
const localDateKey = () => { const date = new Date(); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }

export default function RestaurantInventoryLots() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const localAuthority = user?.localAuthority === true || settings?.authority_mode === 'bar_local'
  const localStockApi = localAuthority ? (() => { try { return createBarLocalRestaurantStockApi(window.api?.barLocal, { businessId: settings?.lodge_id || user?.lodge_id, outletId: settings?.outlet_id, staffId: user?.id }) } catch { return null } })() : null
  const currency = settings?.currency || 'P'
  const loadRevision = useRef(0)
  const recipeRevision = useRef(0)
  const [items, setItems] = useState(/** @type {InventoryRegistrationItemExpectedView[]} */ ([]))
  const [expiring, setExpiring] = useState(/** @type {InventoryExpiryLotExpectedView[]} */ ([]))
  const [countLots, setCountLots] = useState(/** @type {InventoryExpiryLotExpectedView[]} */ ([]))
  const [countHistory, setCountHistory] = useState(/** @type {InventoryCountHistoryExpectedView[]} */ ([]))
  const [countHistoryError, setCountHistoryError] = useState('')
  const [countHistoryComplete, setCountHistoryComplete] = useState(false)
  const [recipeVarianceRows, setRecipeVarianceRows] = useState(/** @type {InventoryRecipeVarianceExpectedView[]} */ ([]))
  const [preparationLossRows, setPreparationLossRows] = useState(/** @type {InventoryPreparationLossExpectedView[]} */ ([]))
  const [recipeVarianceLoaded, setRecipeVarianceLoaded] = useState(false)
  const [recipeVarianceLoading, setRecipeVarianceLoading] = useState(false)
  const [recipeVarianceError, setRecipeVarianceError] = useState('')
  const [lot, setLot] = useState({ inventory_item_id: '', lot_code: '', received_quantity: '', unit_cost: '', expires_on: '', sale_eligible: true, manager_pin: '' })
  const [editingLot, setEditingLot] = useState(/** @type {InventoryExpiryLotExpectedView|null} */ (null))
  const [writingOffLot, setWritingOffLot] = useState(/** @type {InventoryExpiryLotExpectedView|null} */ (null))
  const [expiryForm, setExpiryForm] = useState({ expires_on: '', reason: '', manager_pin: '' })
  const [writeOffForm, setWriteOffForm] = useState({ quantity: '', reason: '', idempotency_key: '', manager_pin: '' })
  const [writeOffError, setWriteOffError] = useState('')
  const [pendingLotWaste, setPendingLotWaste] = useState(/** @type {InventoryPendingLotIntentExpectedView|null} */ (null))
  const [pendingLotRegistration, setPendingLotRegistration] = useState(/** @type {InventoryPendingLotIntentExpectedView|null} */ (null))
  const [pendingExpiryCorrection, setPendingExpiryCorrection] = useState(/** @type {InventoryPendingLotIntentExpectedView|null} */ (null))
  const [pendingLiquorCount, setPendingLiquorCount] = useState(/** @type {InventoryPendingLotIntentExpectedView|null} */ (null))
  const [unitConversions, setUnitConversions] = useState(/** @type {InventoryUnitConversionExpectedView[]} */ ([]))
  const [pendingUnitConversion, setPendingUnitConversion] = useState(/** @type {InventoryPendingProtectedIntentExpectedView|null} */ (null))
  const [pendingCaseReceipt, setPendingCaseReceipt] = useState(/** @type {InventoryPendingProtectedIntentExpectedView|null} */ (null))
  const [conversionForm, setConversionForm] = useState({ product_id: '', base_per_bottle: '', bottles_per_case: '', base_per_pour: '', apply_to_existing_lots: false, reason: '', manager_pin: '' })
  const [caseForm, setCaseForm] = useState({ product_id: '', case_quantity: '', case_unit_cost: '', supplier_reference: '', lot_code: '', expires_on: '', reason: '' })
  const [countingLot, setCountingLot] = useState(/** @type {InventoryExpiryLotExpectedView|null} */ (null))
  const [countLotSearch, setCountLotSearch] = useState('')
  const countPickerDetailsRef = useRef(/** @type {HTMLDetailsElement|null} */ (null))
  const [countForm, setCountForm] = useState(/** @type {{counted_quantity: string, counted_bottles?: string, counted_pours?: string, disposition_code: string, reason: string, manager_pin: string}} */ ({ counted_quantity: '', disposition_code: 'unexplained', reason: '', manager_pin: '' }))
  const [countError, setCountError] = useState('')
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState('info')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [horizon, setHorizon] = useState(14)
  const [showExpiryBalances, setShowExpiryBalances] = useState(false)
  const [localBusinessDate, setLocalBusinessDate] = useState('')
  const [stockSnapshotWatermark, setStockSnapshotWatermark] = useState(/** @type {number|null} */ (null))
  const [unallocatedStock, setUnallocatedStock] = useState(/** @type {number|null} */ (null))

  const load = async ({ preserveMessage = false } = {}) => {
    const revision = ++loadRevision.current
    recipeRevision.current += 1
    setLoading(true); setExpiring([]); if (!preserveMessage) setMessage('')
    setRecipeVarianceLoading(false)
    setShowExpiryBalances(false)
    if (localAuthority) {
      setItems([]); setCountLots([]); setCountHistory([]); setCountHistoryComplete(false); setCountHistoryError('')
      setPendingLotWaste(null); setPendingLotRegistration(null); setPendingExpiryCorrection(null); setPendingLiquorCount(null)
      setUnitConversions([]); setPendingUnitConversion(null); setPendingCaseReceipt(null)
      setLocalBusinessDate(''); setStockSnapshotWatermark(null); setUnallocatedStock(null)
      setRecipeVarianceRows([]); setPreparationLossRows([]); setRecipeVarianceLoaded(false); setRecipeVarianceError('')
    }
    try {
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')
        setPendingLotWaste(localStockApi.inventory.pendingLotWaste(window.localStorage))
        setPendingLotRegistration(localStockApi.inventory.pendingLotRegistration(window.localStorage))
        setPendingExpiryCorrection(localStockApi.inventory.pendingExpiryCorrection(window.localStorage))
        setPendingLiquorCount(localStockApi.inventory.pendingLiquorCount(window.localStorage))
        const [conversionIntent, caseIntent] = await Promise.all([
          localStockApi.inventory.pendingUnitConversion(), localStockApi.inventory.pendingCaseReceipt()
        ])
        if (revision !== loadRevision.current) return
        setPendingUnitConversion(conversionIntent)
        setPendingCaseReceipt(caseIntent)
        const [snapshot, registrationItems] = await Promise.all([
          localStockApi.inventory.getLotExpirySnapshot(horizon),
          localStockApi.inventory.getLotRegistrationItems()
        ])
        if (revision !== loadRevision.current) return
        if (snapshot?.complete !== true) throw new Error('Local lot history is incomplete. Refresh before relying on it.')
        setItems(registrationItems)
        setUnitConversions(snapshot.conversions)
        setExpiring(snapshot.rows)
        // Include verified zero-balance lots. They are necessary for blind
        // recounts when physical stock is found after the ledger was counted
        // down to zero. The count form still hides the stored quantity until
        // submission and the server rechecks the exact lot/stock versions.
        setCountLots(snapshot.all_rows.filter((row) => row.countable === true && row.source_kind !== 'manual_registration'))
        setLocalBusinessDate(snapshot.business_date)
        setStockSnapshotWatermark(snapshot.snapshot_watermark)
        setUnallocatedStock(snapshot.unallocated_stock_lot_count)
        try {
          const history = await localStockApi.inventory.getLiquorCountHistory()
          if (revision !== loadRevision.current) return
          if (history.snapshot_watermark !== snapshot.snapshot_watermark) {
            throw new Error('Stock changed while the count and lot snapshots were loading. Refresh before comparing them.')
          }
          setCountHistory(history.rows)
          setCountHistoryComplete(history.complete === true)
          setCountHistoryError('')
        } catch (historyError) {
          if (revision !== loadRevision.current) return
          setCountHistory([])
          setCountHistoryComplete(false)
          setCountHistoryError((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (historyError))?.message || 'Blind count history is unavailable. Refresh before relying on it.')
        }
        return
      }
      const [stock, expiry] = await Promise.all([window.api.inventory.getItems(), window.api.pos.getExpiryLots(horizon)])
      if (revision !== loadRevision.current) return
      // Keep the existing array fallbacks; these expected views do not validate row data.
      const stockItems = Array.isArray(stock) ? /** @type {InventoryRegistrationItemExpectedView[]} */ (stock) : []
      const itemNames = new Map(stockItems.map((item) => [item.id, item.name]))
      setItems(stockItems)
      setExpiring((Array.isArray(expiry) ? /** @type {InventoryExpiryLotExpectedView[]} */ (expiry) : []).map((row) => ({
        ...row,
        inventory_item_name: row.inventory_item_name || row.item_name || itemNames.get(row.inventory_item_id) || 'Inventory item'
      })))
      setLocalBusinessDate('')
      setStockSnapshotWatermark(null)
      setPendingLotWaste(null)
      setPendingLiquorCount(null)
      setCountLots([])
      setCountHistory([])
      setCountHistoryComplete(false)
      setCountHistoryError('')
      setRecipeVarianceRows([])
      setPreparationLossRows([])
      setRecipeVarianceLoaded(false)
      setRecipeVarianceError('')
      setUnallocatedStock(null)
    } catch (error) {
      if (revision === loadRevision.current) {
        setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'Lots and expiry could not be loaded.')
      }
    }
    finally { if (revision === loadRevision.current) setLoading(false) }
  }
  useEffect(() => {
    load()
    return () => { loadRevision.current += 1; recipeRevision.current += 1 }
  }, [horizon, localAuthority, settings?.lodge_id, settings?.outlet_id, user?.id])

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const save = async (event) => {
    event.preventDefault(); setSaving(true); setMessage('')
    try {
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')
        await localStockApi.inventory.registerLot(window.localStorage, {
          product_id: lot.inventory_item_id, lot_code: lot.lot_code,
          quantity: lot.received_quantity, unit_cost: lot.unit_cost,
          expires_on: lot.expires_on, sale_eligible: lot.sale_eligible === true,
          reason: 'Manual lot registration for traceability'
        }, lot.manager_pin)
        setLot({ inventory_item_id: '', lot_code: '', received_quantity: '', unit_cost: '', expires_on: '', sale_eligible: true, manager_pin: '' })
        setPendingLotRegistration(null)
        setMessageTone('success'); setMessage('Lot registered in the local Bar database for traceability only. On-hand stock and FEFO allocation are unchanged.')
        await load({ preserveMessage: true })
        return
      }
      const result = /** @type {InventoryLotMutationExpectedView|null|undefined} */ (await window.api.pos.recordInventoryLot(lot))
      if (!result?.success) throw new Error(result?.error || 'Could not register lot.')
      setLot({ inventory_item_id: '', lot_code: '', received_quantity: '', unit_cost: '', expires_on: '', sale_eligible: true, manager_pin: '' })
      setMessageTone('success'); setMessage('Lot registered. Stock is unchanged; this records its batch and expiry traceability.')
      await load({ preserveMessage: true })
    } catch (error) {
      if (localAuthority && localStockApi) {
        try { setPendingLotRegistration(localStockApi.inventory.pendingLotRegistration(window.localStorage)) } catch {}
      }
      setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView} */ (error)).message || 'Could not register lot.')
    }
    finally { setSaving(false); setLot((form) => ({ ...form, manager_pin: '' })) }
  }

  /** @param {InventoryExpiryLotExpectedView} row */
  const openExpiryEdit = (row) => {
    setEditingLot(row); setExpiryForm({ expires_on: row.expires_on || '', reason: '', manager_pin: '' }); setMessage('')
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const saveExpiryEdit = async (event) => {
    event.preventDefault(); setSaving(true); setMessage('')
    try {
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')
        const result = await localStockApi.inventory.correctLotExpiry(window.localStorage, {
          lot_id: /** @type {InventoryExpiryLotExpectedView} */ (editingLot).lot_id, expected_version: /** @type {InventoryExpiryLotExpectedView} */ (editingLot).version,
          expires_on: expiryForm.expires_on, reason: expiryForm.reason
        }, expiryForm.manager_pin)
        // update_restaurant_inventory_lot_expiry in migration 20260715009000
        // returns the optional unchanged flag; this expected field stays unvalidated.
        const expiryReply = /** @type {{unchanged?: unknown}|null|undefined} */ (result?.result)
        setEditingLot(null); setPendingExpiryCorrection(null)
        setMessageTone('success'); setMessage(expiryReply?.unchanged ? 'Expiry date was already correct.' : 'Expiry date corrected in the local Bar database. The old/new dates and reason are in the audit trail; on-hand stock is unchanged.')
        await load({ preserveMessage: true })
        return
      }
      const result = /** @type {InventoryLotMutationExpectedView|null|undefined} */ (await window.api.pos.updateInventoryLotExpiry(/** @type {InventoryExpiryLotExpectedView} */ (editingLot).id, expiryForm))
      if (!result?.success) throw new Error(result?.error || 'Could not correct the expiry date.')
      setEditingLot(null); setMessageTone('success'); setMessage(result?.unchanged ? 'Expiry date was already correct.' : 'Expiry date corrected and the reason was recorded for audit.')
      await load({ preserveMessage: true })
    } catch (error) {
      if (localAuthority && localStockApi) {
        try { setPendingExpiryCorrection(localStockApi.inventory.pendingExpiryCorrection(window.localStorage)) } catch {}
      }
      setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView} */ (error)).message || 'Could not correct the expiry date.')
    }
    finally { setSaving(false); setExpiryForm((form) => ({ ...form, manager_pin: '' })) }
  }
  /** @param {InventoryExpiryLotExpectedView} row */
  const openWriteOff = (row) => {
    setWritingOffLot(row); setWriteOffForm({ quantity: String(row.remaining_quantity ?? 0), reason: '', idempotency_key: globalThis.crypto?.randomUUID?.() || '', manager_pin: '' }); setWriteOffError(''); setMessage('')
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const saveWriteOff = async (event) => {
    event.preventDefault()
    const quantity = Number(writeOffForm.quantity)
    if (!Number.isFinite(quantity) || quantity <= 0) { setWriteOffError('Enter a physical expired quantity greater than zero.'); return }
    if (!writeOffForm.reason.trim()) { setWriteOffError('Enter the reason for this write-off before confirming it.'); return }
    setSaving(true); setWriteOffError(''); setMessage('')
    try {
      if (localAuthority) {
        if (!localStockApi) throw new Error('The local Stock Pro scope could not be verified. Sign in again before continuing.')
        await localStockApi.inventory.writeOffLot(window.localStorage, {
          lot_id: /** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).lot_id, product_id: /** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).inventory_item_id,
          expected_version: /** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).version, quantity: writeOffForm.quantity,
          reason: writeOffForm.reason, remaining_quantity: /** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).remaining_quantity,
          expires_on: /** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).expires_on, business_date: localBusinessDate
        }, writeOffForm.manager_pin)
        setWritingOffLot(null); setPendingLotWaste(null); setMessageTone('success'); setMessage(`Expired lot written off. ${writeOffForm.quantity} was removed from stock and recorded in the local movement ledger.`)
        await load({ preserveMessage: true })
        return
      }
      const result = /** @type {InventoryLotMutationExpectedView|null|undefined} */ (await window.api.pos.writeOffExpiredInventoryLot(/** @type {InventoryExpiryLotExpectedView} */ (writingOffLot).id, writeOffForm))
      if (!result?.success) throw new Error(result?.error || 'Could not write off the expired lot.')
      setWritingOffLot(null); setMessageTone('success'); setMessage(result?.duplicate ? 'This expiry write-off was already recorded; stock was not changed again.' : `Expired lot written off. ${Number(result?.quantity_written_off || 0).toFixed(2)} was removed from stock and recorded in the movement ledger.`)
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView} */ (error)).message || 'Could not write off the expired lot.'
      if (localAuthority && localStockApi) {
        try { setPendingLotWaste(localStockApi.inventory.pendingLotWaste(window.localStorage)) } catch {}
      }
      setWriteOffError(detail); setMessageTone('error'); setMessage(detail)
    }
    finally { setSaving(false); setWriteOffForm((form) => ({ ...form, manager_pin: '' })) }
  }
  /** @param {InventoryExpiryLotExpectedView} row */
  const openBlindCount = (row) => {
    if (!localAuthority || pendingLiquorCount) return
    if (!Number.isSafeInteger(row.version) || !Number.isSafeInteger(row.stock_version) || row.stock_version < 0 ||
        !Number.isSafeInteger(row.product_version) || row.product_version < 1) {
      setMessageTone('error'); setMessage('The lot, product or outlet stock version is unavailable. Refresh before starting a blind count.'); return
    }
    setShowExpiryBalances(false)
    setCountingLot(row)
    setCountForm({ counted_quantity: '', counted_bottles: '', counted_pours: '', disposition_code: 'unexplained', reason: '', manager_pin: '' })
    setCountError(''); setMessage('')
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const saveBlindCount = async (event) => {
    event.preventDefault()
    if (!countingLot || !localStockApi) return
    const conversion = countingLot.conversion && Number(countingLot.conversion_version) > 0 ? countingLot.conversion : null
    const quantityText = String(countForm.counted_quantity || '').trim()
    const bottleCount = String(countForm.counted_bottles || '').trim()
    const pourCount = String(countForm.counted_pours || '').trim()
    if (conversion
      ? (!/^(?:0|[1-9]\d{0,11})$/.test(bottleCount) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(pourCount))
      : !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(quantityText)) {
      setCountError(conversion
        ? 'Enter a whole number of full bottles and a non-negative measured-pour count. The service converts these with the lot’s saved factor.'
        : 'Enter a non-negative quantity in the stock item’s configured base unit.'); return
    }
    if (!countForm.reason.trim() || countForm.reason.trim().length > 500) { setCountError('Enter a manager disposition reason of 1 to 500 characters.'); return }
    if (!/^\d{4,12}$/.test(countForm.manager_pin)) { setCountError('A different authorised manager’s 4–12 digit PIN is required.'); return }
    setSaving(true); setCountError(''); setMessage('')
    try {
      const result = await localStockApi.inventory.recordLiquorBlindCount(window.localStorage, {
        product_id: countingLot.inventory_item_id, lot_id: countingLot.lot_id,
        expected_product_version: countingLot.product_version,
        expected_lot_version: countingLot.version, expected_stock_version: countingLot.stock_version,
        ...(conversion ? {
          expected_conversion_version: countingLot.conversion_version,
          counted_bottles: bottleCount, counted_pours: pourCount
        } : { counted_quantity: quantityText }),
        disposition_code: countForm.disposition_code, reason: countForm.reason.trim()
      }, countForm.manager_pin)
      const saved = /** @type {InventoryBlindCountCommittedExpectedView} */ (result?.result || {})
      if (result?.outcome !== 'committed_local') throw new Error('The blind count has no confirmed local result. Keep the exact saved operation and retry it before recounting.')
      const variance = Number(saved.variance_quantity)
      const quantityNote = Number.isFinite(variance) ? `Difference: ${variance.toFixed(3)} ${countingLot.unit || 'unit'}.` : 'The service recorded the count; refresh the count history for the variance.'
      const costNote = saved.cost_complete === true && Number.isFinite(Number(saved.variance_value))
        ? ` Frozen lot cost difference: ${currency} ${Number(saved.variance_value).toFixed(2)}.`
        : ' Frozen lot cost is unavailable for this batch; no cost was estimated.'
      setCountingLot(null); setPendingLiquorCount(null); setMessageTone('success')
      setMessage(`Blind count saved and approved. ${quantityNote}${costNote} Manager disposition: ${dispositionLabel(saved.disposition_code || countForm.disposition_code)}.`)
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'Could not record the blind count.'
      setCountError(detail); setMessageTone('error'); setMessage(detail)
      try { setPendingLiquorCount(localStockApi.inventory.pendingLiquorCount(window.localStorage)) } catch {}
    } finally { setSaving(false); setCountForm((form) => ({ ...form, manager_pin: '' })) }
  }
  const retryPendingLiquorCount = async () => {
    if (!localStockApi || saving) return
    setSaving(true); setCountError(''); setMessage('')
    try {
      const result = await localStockApi.inventory.retryLiquorCount(window.localStorage)
      if (result?.outcome !== 'committed_local') throw new Error('The saved count is not confirmed. Keep it pending and retry the same operation.')
      // recordLiquorBlindCount validates these committed fields before resolving a retry.
      const saved = /** @type {InventoryBlindCountCommittedExpectedView} */ (result?.result || {})
      setPendingLiquorCount(null); setMessageTone('success')
      setMessage(`The exact blind count is confirmed. Difference ${saved.variance_quantity ?? 'unavailable'} ${countLots.find((row) => row.lot_id === saved.lot_id)?.unit || 'unit'}; frozen-cost value ${saved.cost_complete === true ? `${currency} ${Number(saved.variance_value).toFixed(2)}` : 'unavailable'}.`)
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved blind count remains unresolved.'
      setCountError(detail); setMessageTone('error'); setMessage(detail)
      try { setPendingLiquorCount(localStockApi.inventory.pendingLiquorCount(window.localStorage)) } catch {}
    } finally { setSaving(false) }
  }
  const retryPendingUnitConversion = async () => {
    if (!localStockApi || saving) return
    setSaving(true); setMessage('')
    try {
      const result = await localStockApi.inventory.retryUnitConversion()
      if (result?.outcome !== 'committed_local') throw new Error('The saved conversion is not confirmed. Keep it pending and retry that same operation.')
      setPendingUnitConversion(null); setMessageTone('success'); setMessage('The exact approved bottle/case/pour conversion was confirmed.')
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved conversion remains unresolved.'
      setMessageTone('error'); setMessage(detail)
      try { setPendingUnitConversion(await localStockApi.inventory.pendingUnitConversion()) } catch {}
    } finally { setSaving(false); setConversionForm(form => ({ ...form, manager_pin: '' })) }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const saveUnitConversion = async (event) => {
    event.preventDefault()
    if (!localAuthority || !localStockApi) return
    const selected = unitConversions.find(row => row.product_id === conversionForm.product_id)
    if (!selected) { setMessageTone('error'); setMessage('Refresh and select a verified active stock item before saving its conversion.'); return }
    const hasOnHand = Number(selected.stock_quantity) > 0
    if (Number(selected.conversion_version) > 0 && hasOnHand) {
      setMessageTone('error'); setMessage('This product still has stock on hand. Finish counts and clear the active lots before changing a saved conversion; existing lot measurements cannot be rewritten.'); return
    }
    setSaving(true); setMessage('')
    try {
      const result = await localStockApi.inventory.updateUnitConversion({
        product_id: selected.product_id, expected_product_version: selected.product_version,
        expected_conversion_version: selected.conversion_version,
        base_per_bottle: conversionForm.base_per_bottle, bottles_per_case: conversionForm.bottles_per_case,
        base_per_pour: conversionForm.base_per_pour,
        apply_to_existing_lots: conversionForm.apply_to_existing_lots,
        reason: conversionForm.reason
      }, conversionForm.manager_pin)
      if (result?.outcome !== 'committed_local') throw new Error('The conversion has no confirmed local result. Keep the exact approved operation and retry before submitting another conversion.')
      const saved = result.result || {}
      setPendingUnitConversion(null); setMessageTone('success')
      setMessage(`Conversion version ${saved.conversion_version} saved and independently approved for ${selected.product_name}. Existing stock assigned: ${saved.assigned_existing_lots ?? 0} lots.`)
      setConversionForm({ product_id: '', base_per_bottle: '', bottles_per_case: '', base_per_pour: '', apply_to_existing_lots: false, reason: '', manager_pin: '' })
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'Could not save the bottle conversion.'
      setMessageTone('error'); setMessage(detail)
      try { setPendingUnitConversion(await localStockApi.inventory.pendingUnitConversion()) } catch {}
    } finally { setSaving(false); setConversionForm(form => ({ ...form, manager_pin: '' })) }
  }
  const retryPendingCaseReceipt = async () => {
    if (!localStockApi || saving) return
    setSaving(true); setMessage('')
    try {
      const result = await localStockApi.inventory.retryCaseReceipt()
      if (result?.outcome !== 'committed_local') throw new Error('The saved case receipt is not confirmed. Keep it pending and retry that same operation.')
      const saved = result.result || {}
      setPendingCaseReceipt(null); setMessageTone('success')
      setMessage(`The exact case receipt was confirmed: ${saved.case_quantity} case(s), ${saved.base_quantity} ${saved.base_unit} recorded to the lot ledger.`)
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved case receipt remains unresolved.'
      setMessageTone('error'); setMessage(detail)
      try { setPendingCaseReceipt(await localStockApi.inventory.pendingCaseReceipt()) } catch {}
    } finally { setSaving(false) }
  }
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const receiveCase = async (event) => {
    event.preventDefault()
    if (!localAuthority || !localStockApi) return
    const selected = unitConversions.find(row => row.product_id === caseForm.product_id)
    if (!selected || Number(selected.conversion_version) < 1 || !['ml', 'l'].includes(selected.base_unit)) {
      setMessageTone('error'); setMessage('Select a product with a saved, verified bottle/case/pour conversion.'); return
    }
    setSaving(true); setMessage('')
    try {
      const result = await localStockApi.inventory.receiveCase({
        product_id: selected.product_id, expected_product_version: selected.product_version,
        expected_stock_version: selected.stock_version, expected_conversion_version: selected.conversion_version,
        ...caseForm
      })
      if (result?.outcome !== 'committed_local') throw new Error('The case receipt has no confirmed local result. Keep the exact saved operation and retry before receiving another delivery.')
      const saved = result.result || {}
      setPendingCaseReceipt(null); setMessageTone('success')
      setMessage(`${saved.case_quantity} case(s) received as ${saved.base_quantity} ${saved.base_unit} across ${saved.bottle_quantity} bottles (${saved.equivalent_pours} measured pours). Frozen total cost ${currency} ${saved.total_cost}.`)
      setCaseForm({ product_id: '', case_quantity: '', case_unit_cost: '', supplier_reference: '', lot_code: '', expires_on: '', reason: '' })
      await load({ preserveMessage: true })
    } catch (error) {
      const detail = (/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'Could not receive the converted case.'
      setMessageTone('error'); setMessage(detail)
      try { setPendingCaseReceipt(await localStockApi.inventory.pendingCaseReceipt()) } catch {}
    } finally { setSaving(false) }
  }
  const loadRecipeVariance = async () => {
    if (!localAuthority || recipeVarianceLoading) return
    if (!localStockApi) { setRecipeVarianceError('Local outlet scope is unavailable. Sign in again before loading recipe evidence.'); return }
    const revision = ++recipeRevision.current
    const to = localBusinessDate || localDateKey()
    const fromDate = new Date(`${to}T00:00:00.000Z`)
    if (Number.isNaN(fromDate.getTime())) { setRecipeVarianceError('The local business date is unavailable. Refresh before loading recipe evidence.'); return }
    fromDate.setUTCDate(fromDate.getUTCDate() - 29)
    setRecipeVarianceLoading(true); setRecipeVarianceError('')
    try {
      const result = await localStockApi.inventory.getLiquorSalesLossReconciliation(fromDate.toISOString().slice(0, 10), to)
      if (revision !== recipeRevision.current) return
      if (!Array.isArray(result.rows) || !Array.isArray(result.preparation_losses) || result.complete !== true || result.snapshot_watermark !== stockSnapshotWatermark) {
        throw new Error('The recipe and sales evidence is incomplete or does not match the displayed lot and count snapshot. Refresh before relying on it.')
      }
      setRecipeVarianceRows(result.rows)
      setPreparationLossRows(result.preparation_losses)
      setRecipeVarianceLoaded(true)
    } catch (error) {
      if (revision !== recipeRevision.current) return
      setRecipeVarianceRows([]); setPreparationLossRows([]); setRecipeVarianceLoaded(false)
      setRecipeVarianceError((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'Recipe and sales evidence is unavailable. Refresh and retry.')
    } finally { if (revision === recipeRevision.current) setRecipeVarianceLoading(false) }
  }
  const today = localAuthority ? localBusinessDate || localDateKey() : localDateKey()
  const expiredCount = expiring.filter((row) => row.expires_on && row.expires_on < today).length
  const todayCount = expiring.filter((row) => row.expires_on === today).length
  const rankedCountHistory = [...countHistory].sort((left, right) => {
    const leftUnexplained = left.disposition_code === 'unexplained' ? 1 : 0
    const rightUnexplained = right.disposition_code === 'unexplained' ? 1 : 0
    if (leftUnexplained !== rightUnexplained) return rightUnexplained - leftUnexplained
    const leftValue = left.cost_complete === true ? Number(left.variance_value) : NaN
    const rightValue = right.cost_complete === true ? Number(right.variance_value) : NaN
    if (Number.isFinite(leftValue) && Number.isFinite(rightValue) && Math.abs(leftValue) !== Math.abs(rightValue)) {
      return Math.abs(rightValue) - Math.abs(leftValue)
    }
    return Math.abs(Number(right.variance_quantity)) - Math.abs(Number(left.variance_quantity))
  })
  const normalizedCountSearch = normalizeBarcode(countLotSearch)
  const countSearchTerm = (normalizedCountSearch || countLotSearch.trim()).toLocaleLowerCase()
  const visibleCountLots = countLots.filter((row) => {
    // Keep the routine list compact, but allow a scanned/searched zero-balance
    // lot to be reconciled instead of making it appear not to exist.
    if (!countSearchTerm && Number(row.remaining_quantity) <= 0) return false
    if (!countSearchTerm) return true
    return [row.inventory_item_name, row.lot_code, row.barcode]
      .some((value) => String(value || '').toLocaleLowerCase().includes(countSearchTerm))
  })
  const exactBarcodeCountLots = normalizedCountSearch
    ? countLots.filter((row) => normalizeBarcode(row.barcode)?.toLocaleLowerCase() === normalizedCountSearch.toLocaleLowerCase())
    : []
  const submitQuickBlindCountSearch = () => {
    if (loading || saving || pendingLiquorCount || pendingCaseReceipt || pendingUnitConversion || !countSearchTerm) return
    if (exactBarcodeCountLots.length === 1) {
      openBlindCount(exactBarcodeCountLots[0])
      return
    }
    if (countPickerDetailsRef.current) countPickerDetailsRef.current.open = true
  }
  const recentMovementHistory = [...countHistory]
    .filter((row) => Array.isArray(row.movement_breakdown) && row.movement_breakdown.length > 0)
    .sort((left, right) => {
      const leftSequence = BigInt(String(left.commit_sequence))
      const rightSequence = BigInt(String(right.commit_sequence))
      return leftSequence === rightSequence ? 0 : leftSequence > rightSequence ? -1 : 1
    })
    .slice(0, 10)
  const countingConversion = countingLot?.conversion && Number(countingLot.conversion_version) > 0 ? countingLot.conversion : null
  const enteredBasePreview = countingConversion
    ? Number(countForm.counted_bottles || 0) * Number(countingConversion.base_per_bottle) + Number(countForm.counted_pours || 0) * Number(countingConversion.base_per_pour)
    : null
  /** @param {unknown} code */
  const dispositionLabel = (code) => code === 'comp' ? 'Comp-related shortage (not linked to a sale)' : code === 'waste' ? 'Waste / breakage' : code === 'unexplained' ? 'Unexplained variance' : 'Unavailable'
  /** @param {InventoryMovementBreakdownExpectedView} movement @param {string} countedLotId */
  const movementSummary = (movement, countedLotId) => {
    const comp = movement?.comp && typeof movement.comp === 'object' && !Array.isArray(movement.comp) ? movement.comp : null
    const saleLines = Array.isArray(movement?.sale_lines) ? movement.sale_lines : []
    const compLine = comp ? saleLines.find((line) => String(line?.sale_line_id || '') === String(comp.sale_line_id || '')) : null
    const compText = comp
      ? ` · approved sale comp: ${String(compLine?.name || 'menu line unavailable')} (${currency} ${Number(comp.menu_value_discount).toFixed(2)} menu value), reason: ${String(comp.reason)}; approved by ${String(comp.approved_by_name || 'manager identity unavailable')}`
      : ''
    const saleText = movement?.receipt_number
      ? ` · receipt ${String(movement.receipt_number)}${saleLines.length ? ` · ${saleLines.map((line) => String(line?.name || 'item')).join(', ')}` : ''}`
      : ''
    return `${String(movement?.movement_class || 'other')} · ${String(movement?.event_kind || 'movement')} · ${String(movement?.reason || 'movement')} ${String(movement?.quantity || '0')} ${movement?.frozen_cost == null ? '(cost unavailable)' : `(${currency} ${Number(movement.frozen_cost).toFixed(2)})`}${saleText}${compText}${movement?.event_lot_id && String(movement.event_lot_id) !== countedLotId ? ` · linked event lot ${String(movement.event_lot_code || movement.event_lot_id)}` : ''}${movement?.linked_lot_id ? ` · linked lot ${String(movement.linked_lot_id)}` : ''}${movement?.reference ? ` — ${String(movement.reference)}` : ''}`
  }

  return <div className="mx-auto max-w-7xl py-2">
    <section className="rounded-[22px] border border-[#49303a] bg-[linear-gradient(135deg,#30212a,#56323b)] p-5 text-white shadow-[0_12px_28px_rgba(58,33,44,.18)]"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-[11px] font-extrabold uppercase tracking-[.14em] text-white/60">Inventory control</p><h1 className="mt-1 text-2xl font-black">Lots & expiry</h1><p className="mt-1 text-sm text-white/70">Track supplier batches and act on stock approaching expiry before it becomes waste.</p></div><button type="button" disabled={loading || saving} onClick={() => load()} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold disabled:opacity-50"><RefreshCw className={loading ? 'animate-spin' : ''} size={14}/> {loading ? 'Refreshing…' : 'Refresh'}</button></div></section>
    {message && <div role={messageTone === 'error' ? 'alert' : 'status'} className={`mt-4 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${messageTone === 'error' ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : 'border-[#a7d8bf] bg-[#eaf8f0] text-[#17613f]'}`}>{messageTone === 'error' ? <AlertTriangle className="mt-0.5 shrink-0" size={17}/> : <CheckCircle2 className="mt-0.5 shrink-0" size={17}/>}<span>{message}</span></div>}
    {localAuthority && <div role="status" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">Local lot balances use the stock ledger’s FEFO allocation. Supplier receipts add identified lots; stock that existed before lot tracking began remains labelled as unknown provenance and is not assigned to a receipt lot{unallocatedStock === null ? '.' : ` (${unallocatedStock} pre-lot balance${unallocatedStock === 1 ? '' : 's'} with unknown expiry).`} You can register a batch for traceability without changing on-hand stock; such batches never enter FEFO allocation. Expiry dates can be corrected with a different manager’s PIN and a recorded reason.</div>}
    {localAuthority && pendingLotWaste !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-4 py-3 text-sm font-semibold text-[#8b3027]">A local lot write-off has an uncertain result. Retry the exact saved operation before starting another stock change.<button type="button" disabled={saving} onClick={async () => { try { await localStockApi.inventory.retryLotWaste(window.localStorage); setPendingLotWaste(null); setWritingOffLot(null); setMessageTone('success'); setMessage('The saved lot write-off was confirmed.'); await load({ preserveMessage: true }) } catch (error) { setWriteOffError((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved lot write-off remains unresolved.'); setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved lot write-off remains unresolved.'); try { setPendingLotWaste(localStockApi.inventory.pendingLotWaste(window.localStorage)) } catch {} } }} className="ml-3 rounded-lg bg-[#8b3027] px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same write-off</button></div>}
    {localAuthority && pendingLotRegistration !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">A local lot registration has an uncertain result. Retry the exact saved registration before registering another lot.<button type="button" disabled={saving} onClick={async () => { try { await localStockApi.inventory.retryLotRegistration(window.localStorage); setPendingLotRegistration(null); setMessageTone('success'); setMessage('The saved lot registration was confirmed.'); await load({ preserveMessage: true }) } catch (error) { setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved lot registration remains unresolved.'); try { setPendingLotRegistration(localStockApi.inventory.pendingLotRegistration(window.localStorage)) } catch {} } }} className="ml-3 rounded-lg bg-amber-800 px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same registration</button></div>}
    {localAuthority && pendingExpiryCorrection !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">A local expiry correction has an uncertain result. Retry the exact saved correction before changing another expiry.<button type="button" disabled={saving} onClick={async () => { try { await localStockApi.inventory.retryExpiryCorrection(window.localStorage); setPendingExpiryCorrection(null); setMessageTone('success'); setMessage('The saved expiry correction was confirmed.'); await load({ preserveMessage: true }) } catch (error) { setMessageTone('error'); setMessage((/** @type {InventoryLotErrorExpectedView|null|undefined} */ (error))?.message || 'The saved expiry correction remains unresolved.'); try { setPendingExpiryCorrection(localStockApi.inventory.pendingExpiryCorrection(window.localStorage)) } catch {} } }} className="ml-3 rounded-lg bg-amber-800 px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same correction</button></div>}
    {localAuthority && pendingLiquorCount !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-4 py-3 text-sm font-semibold text-[#8b3027]">A blind count result is uncertain. Keep its original quantity and disposition; retry the same saved operation before counting this lot again.<button type="button" disabled={saving} onClick={retryPendingLiquorCount} className="ml-3 rounded-lg bg-[#8b3027] px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same count</button></div>}
    {localAuthority && pendingUnitConversion !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] px-4 py-3 text-sm font-semibold text-[#794017]">An approved bottle/case/pour conversion has an uncertain result. Do not submit another conversion until the exact saved operation is resolved.<button type="button" disabled={saving} onClick={retryPendingUnitConversion} className="ml-3 rounded-lg bg-amber-800 px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same conversion</button></div>}
    {localAuthority && pendingCaseReceipt !== null && <div role="alert" className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-4 py-3 text-sm font-semibold text-[#8b3027]">A case receipt may have committed, but its reply was not confirmed. Keep the delivery paperwork and retry the exact saved receipt before recording another stock receipt.<button type="button" disabled={saving} onClick={retryPendingCaseReceipt} className="ml-3 rounded-lg bg-[#8b3027] px-3 py-1.5 font-extrabold text-white disabled:opacity-50">Retry same case receipt</button></div>}
    {localAuthority && <section className="mt-5 grid gap-4 xl:grid-cols-2">
      <div className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-5 shadow-[0_12px_28px_rgba(65,38,48,.08)]">
        <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Stock & Purchasing Pro</p><h2 className="mt-1 text-lg font-black text-[#35242c]">Bottle, case & measured-pour sizes</h2>
        <p className="mt-1 text-sm text-[#806d73]">Enter the sizes printed or measured for this product; the app assumes no bottle, case or pour size. This is available only when the product already uses ml or l as its stock and recipe base unit. A different manager approves every version. Changing a saved factor is blocked while any stock remains.</p>
        <form onSubmit={saveUnitConversion} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Stock item<select required className={INPUT} value={conversionForm.product_id} onChange={(event) => {
            const selected = unitConversions.find(row => row.product_id === event.target.value)
            setConversionForm(form => ({ ...form, product_id: event.target.value,
              base_per_bottle: selected && Number(selected.conversion_version) > 0 ? String(selected.base_per_bottle) : '',
              bottles_per_case: selected && Number(selected.conversion_version) > 0 ? String(selected.bottles_per_case) : '',
              base_per_pour: selected && Number(selected.conversion_version) > 0 ? String(selected.base_per_pour) : '',
              apply_to_existing_lots: false }))
          }}><option value="">Choose an ml/l stock item</option>{unitConversions.filter(row => ['ml', 'l'].includes(row.base_unit)).map(row => <option key={row.product_id} value={row.product_id}>{row.product_name} · {row.base_unit}{Number(row.conversion_version) > 0 ? ` · version ${row.conversion_version}` : ' · not configured'}</option>)}</select></label>
          <label className="text-sm font-bold text-[#5d464e]">Base units per bottle<input required min="0.000001" step="0.000001" type="number" className={INPUT} value={conversionForm.base_per_bottle} onChange={event => setConversionForm({ ...conversionForm, base_per_bottle: event.target.value })}/><small className="mt-1 block font-normal text-[#806d73]">For example, enter the verified ml or l amount for one full bottle.</small></label>
          <label className="text-sm font-bold text-[#5d464e]">Bottles per case<input required min="1" step="1" type="number" className={INPUT} value={conversionForm.bottles_per_case} onChange={event => setConversionForm({ ...conversionForm, bottles_per_case: event.target.value })}/><small className="mt-1 block font-normal text-[#806d73]">Use the count on the supplier case; whole bottles only.</small></label>
          <label className="text-sm font-bold text-[#5d464e]">Base units per measured pour<input required min="0.000001" step="0.000001" type="number" className={INPUT} value={conversionForm.base_per_pour} onChange={event => setConversionForm({ ...conversionForm, base_per_pour: event.target.value })}/><small className="mt-1 block font-normal text-[#806d73]">Use your measured recipe pour, in the same ml or l unit.</small></label>
          <label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Reason for setting this conversion<textarea required minLength={8} maxLength={500} className={`${INPUT} min-h-16 resize-y`} value={conversionForm.reason} onChange={event => setConversionForm({ ...conversionForm, reason: event.target.value })} placeholder="Record the label, supplier specification or measurement source"/></label>
          {(() => { const selected = unitConversions.find(row => row.product_id === conversionForm.product_id); return selected && Number(selected.conversion_version) === 0 && Number(selected.stock_quantity) > 0 ? <label className="flex items-start gap-2 text-sm text-[#794017] sm:col-span-2"><input required type="checkbox" checked={conversionForm.apply_to_existing_lots} onChange={event => setConversionForm({ ...conversionForm, apply_to_existing_lots: event.target.checked })} className="mt-1"/><span>I verified these factors apply to every active lot already in this outlet. The service will attach the new version to those lots without changing their base-unit quantities.</span></label> : null })()}
          <label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Approving manager PIN<input required minLength={4} maxLength={12} inputMode="numeric" autoComplete="off" type="password" className={INPUT} value={conversionForm.manager_pin} onChange={event => setConversionForm({ ...conversionForm, manager_pin: event.target.value.replace(/\D/g, '').slice(0, 12) })}/><small className="mt-1 block font-normal text-[#806d73]">A different active manager must approve these exact factors.</small></label>
          <button disabled={saving || loading || Boolean(pendingUnitConversion) || Boolean(pendingCaseReceipt) || unitConversions.length === 0} className="sm:col-span-2 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#2a1c23] disabled:opacity-50">{saving ? 'Saving…' : 'Save approved conversion'}</button>
        </form>
        {!unitConversions.some(row => ['ml', 'l'].includes(row.base_unit)) && <p className="mt-3 rounded-lg bg-[#fff3df] p-3 text-sm text-[#794017]">No active tracked ml/l stock item is available. Existing bottle, each or portion products are not converted automatically because their stock, recipe and sale history already use their saved base unit.</p>}
      </div>
      <div className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-5 shadow-[0_12px_28px_rgba(65,38,48,.08)]">
        <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Trace supplier delivery</p><h2 className="mt-1 text-lg font-black text-[#35242c]">Receive a case</h2>
        <p className="mt-1 text-sm text-[#806d73]">Records the case cost and quantity into stock, movement and a traceable lot using the saved conversion version. The case cost must divide exactly into the stock ledger’s supported base-unit cost.</p>
        <form onSubmit={receiveCase} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Converted stock item<select required className={INPUT} value={caseForm.product_id} onChange={event => setCaseForm({ ...caseForm, product_id: event.target.value })}><option value="">Choose a configured item</option>{unitConversions.filter(row => Number(row.conversion_version) > 0 && ['ml', 'l'].includes(row.base_unit)).map(row => <option key={row.product_id} value={row.product_id}>{row.product_name} · {row.base_unit} · conversion v{row.conversion_version}</option>)}</select></label>
          <label className="text-sm font-bold text-[#5d464e]">Whole cases received<input required min="1" step="1" type="number" className={INPUT} value={caseForm.case_quantity} onChange={event => setCaseForm({ ...caseForm, case_quantity: event.target.value })}/></label>
          <label className="text-sm font-bold text-[#5d464e]">Total cost per case ({currency})<input required min="0" step="0.01" type="number" className={INPUT} value={caseForm.case_unit_cost} onChange={event => setCaseForm({ ...caseForm, case_unit_cost: event.target.value })}/><small className="mt-1 block font-normal text-[#806d73]">Enter the supplier's price for one complete case.</small></label>
          <label className="text-sm font-bold text-[#5d464e]">Supplier / invoice reference<input maxLength={160} className={INPUT} value={caseForm.supplier_reference} onChange={event => setCaseForm({ ...caseForm, supplier_reference: event.target.value })}/></label>
          <label className="text-sm font-bold text-[#5d464e]">Lot / batch code<input maxLength={80} className={INPUT} value={caseForm.lot_code} onChange={event => setCaseForm({ ...caseForm, lot_code: event.target.value })}/></label>
          <label className="text-sm font-bold text-[#5d464e]">Expiry date<input type="date" className={INPUT} value={caseForm.expires_on} onChange={event => setCaseForm({ ...caseForm, expires_on: event.target.value })}/></label>
          <label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Receipt note / reason<textarea required minLength={3} maxLength={500} className={`${INPUT} min-h-16 resize-y`} value={caseForm.reason} onChange={event => setCaseForm({ ...caseForm, reason: event.target.value })}/></label>
          <button disabled={saving || loading || Boolean(pendingCaseReceipt) || Boolean(pendingUnitConversion) || !unitConversions.some(row => Number(row.conversion_version) > 0)} className="sm:col-span-2 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#2a1c23] disabled:opacity-50">{saving ? 'Receiving…' : 'Receive converted case'}</button>
        </form>
        {!unitConversions.some(row => Number(row.conversion_version) > 0) && <p className="mt-3 rounded-lg bg-[#fff3df] p-3 text-sm text-[#794017]">No product conversion is set up yet. Enter and independently approve actual supplier/product measurements above first.</p>}
      </div>
    </section>}
    {localAuthority && <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
      <div className="border-b border-[#eadedb] bg-[#f6eee9] p-5"><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Stock & Purchasing Pro</p><h2 className="mt-1 text-xl font-black text-[#35242c]">Blind liquor counts & variance</h2><p className="mt-1 max-w-3xl text-sm text-[#806d73]">Count the physical quantity for a known batch before the form reveals the ledger balance. The local service compares the exact product, lot and stock versions, posts the count atomically, and asks a different manager to approve its disposition. Where a versioned conversion is set, count whole bottles plus measured pours; the service converts that input into the existing stock and recipe base unit.</p><div className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"><label className="text-xs font-bold text-[#5d464e]">Quick count by barcode, item or lot<input type="search" value={countLotSearch} onChange={(event) => setCountLotSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); submitQuickBlindCountSearch() } }} placeholder="Scan bottle barcode or type item / lot code" className={INPUT} autoComplete="off" aria-describedby="blind-count-quick-help"/><small id="blind-count-quick-help" className="mt-1 block font-normal text-[#806d73]">A unique barcode opens the blind count immediately. If several batches match, choose the correct lot below. Balances stay hidden.</small></label><button type="button" disabled={loading || saving || Boolean(pendingLiquorCount) || Boolean(pendingCaseReceipt) || Boolean(pendingUnitConversion) || !countSearchTerm} onClick={submitQuickBlindCountSearch} className="self-start rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{exactBarcodeCountLots.length === 1 ? 'Count scanned lot' : 'Find matching lot'}</button></div></div>
      {countHistoryError && <div role="alert" className="border-b border-[#efb7aa] bg-[#fff0ed] px-5 py-3 text-sm font-semibold text-[#8b3027]">Count history is unavailable, so no recent variance totals are shown. {countHistoryError}</div>}
      {countHistoryComplete && countHistory.length === 0 && <p className="px-5 py-4 text-sm text-[#806d73]">No blind counts have been recorded for this period.</p>}
      {countHistoryComplete && countHistory.length > 0 && <><p className="px-5 pt-3 text-xs text-[#806d73]">Showing the 30 largest recent variances from {countHistory.length} verified counts.</p><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="bg-white text-left text-xs text-[#806d73]"><tr><th className="px-4 py-3">Counted</th><th className="px-4 py-3">Item / lot</th><th className="px-4 py-3 text-right">Recorded → physical</th><th className="px-4 py-3 text-right">Difference</th><th className="px-4 py-3 text-right">Frozen cost</th><th className="px-4 py-3">Disposition / sign-off</th></tr></thead><tbody className="divide-y divide-[#ecdfdc]">{rankedCountHistory.slice(0, 30).map((row) => <tr key={String(row.id)}><td className="px-4 py-3">{row.business_date}<small className="mt-1 block text-xs text-[#806d73]">{row.created_at ? new Date(String(row.created_at)).toLocaleTimeString() : ''}</small></td><td className="px-4 py-3"><strong>{String(row.item_name || 'Inventory item')}</strong><small className="mt-1 block text-xs text-[#806d73]">Lot {String(row.lot_code || '—')} · {String(row.unit || 'unit')}</small></td><td className="px-4 py-3 text-right">{String(row.expected_quantity)} → {String(row.counted_quantity)}{Number(row.conversion_version) > 0 && <small className="mt-1 block text-xs text-[#806d73]">Entered as {String(row.counted_bottles)} bottles + {String(row.counted_pours)} pours · conversion v{String(row.conversion_version)} snapshot</small>}</td><td className="px-4 py-3 text-right font-bold">{String(row.variance_quantity)} {String(row.unit || 'unit')}</td><td className="px-4 py-3 text-right">{row.cost_complete === true ? `${currency} ${Number(row.variance_value).toFixed(2)}` : 'Unavailable'}</td><td className="px-4 py-3"><strong>{dispositionLabel(row.disposition_code)}</strong><small className="mt-1 block text-xs text-[#806d73]">{String(row.counted_by_name || 'Unknown counter')} · approved by {String(row.approved_by_name || 'Unknown manager')}</small><small className="mt-1 block text-xs text-[#806d73]">{String(row.reason || '')}</small><small className="mt-1 block text-xs text-[#806d73]">Lot origin: {String(row.origin_reason || row.source_kind || 'unknown')} {row.origin_reference ? `· ${String(row.origin_reference)}` : ''}</small></td></tr>)}</tbody></table></div></>}
      {localAuthority && <div className="border-t border-[#ecdfdc] p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-extrabold text-[#604a52]">Sales and recipe reconciliation</h3><p className="mt-1 text-xs text-[#806d73]">Uses each completed sale’s saved recipe quantities and frozen costs, compared with posted recipe stock depletion for the last 30 business dates. Product totals retain historical coverage; new ordinary sales also show their exact sale-line, component, movement and lot-event allocation.</p><p className="mt-1 max-w-3xl text-xs text-[#794017]">Historical ordinary sales without a provable sale-line-to-lot link are marked unavailable per lot; they are not assigned to a guessed lot. Approved comp sales keep their separate exact-line, reason, manager, stock-lot quantity and frozen-cost evidence in “Movement reconciliation between counts”. The “Comp-related shortage” count disposition remains a manager’s classification of an observed shortage, not a sale record.</p></div><button type="button" disabled={recipeVarianceLoading || loading} onClick={loadRecipeVariance} className="rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35] disabled:opacity-50"><RefreshCw size={13} className={`mr-1 inline ${recipeVarianceLoading ? 'animate-spin' : ''}`}/>{recipeVarianceLoading ? 'Loading…' : recipeVarianceLoaded ? 'Refresh sales evidence' : 'Load sales evidence'}</button></div>
        {recipeVarianceError && <p role="alert" className="mt-3 rounded-lg border border-[#efb7aa] bg-[#fff0ed] px-3 py-2 text-xs font-semibold text-[#8b3027]">{recipeVarianceError}</p>}
        {recipeVarianceLoaded && recipeVarianceRows.length === 0 && <p className="mt-3 text-xs text-[#806d73]">No verified recipe-based sale usage was returned for this period.</p>}
        {recipeVarianceLoaded && recipeVarianceRows.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full text-xs"><thead className="bg-white text-left text-[#806d73]"><tr><th className="px-3 py-2">Stock item / recipe</th><th className="px-3 py-2 text-right">Expected recipe use</th><th className="px-3 py-2 text-right">Posted depletion</th><th className="px-3 py-2 text-right">Quantity difference</th><th className="px-3 py-2 text-right">Frozen cost difference</th><th className="px-3 py-2">Evidence</th></tr></thead><tbody className="divide-y divide-[#ecdfdc]">{recipeVarianceRows.map((row) => { const lotEvidence = row.lot_attribution; const lotAllocations = row.cost_complete === true && lotEvidence?.status === 'complete' && Array.isArray(lotEvidence.allocations) ? lotEvidence.allocations : []; return <tr key={String(row.product_id)}><td className="px-3 py-2"><strong>{String(row.inventory_item_name || 'Inventory item')}</strong><small className="block text-[#806d73]">{String(row.unit || 'unit')}</small><small className="block text-[#806d73]">{Array.isArray(row.linked_recipes) ? row.linked_recipes.map((recipe) => String(recipe.recipe_name || '')).filter(Boolean).join(', ') || 'Recipe name unavailable' : 'Recipe name unavailable'}</small></td><td className="px-3 py-2 text-right">{String(row.theoretical_quantity ?? 'Unavailable')}</td><td className="px-3 py-2 text-right">{String(row.actual_quantity ?? 'Unavailable')}</td><td className="px-3 py-2 text-right font-bold">{String(row.variance_quantity ?? 'Unavailable')}</td><td className="px-3 py-2 text-right">{row.cost_complete === true && row.variance_value != null ? `${currency} ${Number(row.variance_value).toFixed(2)}` : 'Unavailable'}</td><td className="px-3 py-2"><span>{row.cost_complete === true ? 'Frozen sale-time cost complete' : 'Incomplete; do not treat as zero'}</span><small className="mt-1 block text-[#806d73]">{lotEvidence?.status === 'complete' ? row.cost_complete === true ? `${String(lotEvidence.allocation_count)} verified lot-event allocation(s)` : 'Lot link verified; cost summary incomplete' : lotEvidence?.status === 'historical_unavailable' ? `Per-lot attribution unavailable for ${String(lotEvidence.historical_unavailable_components)} historical component(s)` : 'No tracked recipe-lot allocation in this period'}</small>{lotAllocations.length > 0 && <details className="mt-1"><summary className="cursor-pointer font-bold text-[#713f35]">View exact sale / comp lot links</summary><div className="mt-2 space-y-1">{lotAllocations.map((allocation, index) => <p key={`${String(allocation.stock_lot_event_id)}-${index}`} className="rounded bg-white px-2 py-1 text-[#604a52]"><strong>{String(allocation.business_date)} · {String(allocation.menu_item_name)}</strong>{allocation.source_kind === 'comp' && <span className="block text-[10px] font-bold text-[#8b4c38]">Approved comp · {String(allocation.comp_reason)} · approved by {String(allocation.approved_by_name)}</span>}<span className="block">Lot {String(allocation.lot_code_snapshot || allocation.lot_id)} · {String(allocation.allocated_quantity)} {String(row.unit || 'unit')} · {currency} {Number(allocation.allocated_frozen_cost).toFixed(2)}</span><span className="block text-[10px] text-[#806d73]">Sale line {String(allocation.sale_line_id)} · component {String(allocation.recipe_component_id)} · movement {String(allocation.stock_movement_id)} · operation {String(allocation.operation_id)}</span></p>)}</div></details>}</td></tr>})}</tbody></table></div>}
        {recipeVarianceLoaded && preparationLossRows.length > 0 && <div className="mt-4 overflow-x-auto"><h4 className="mb-2 text-xs font-extrabold text-[#604a52]">Returned or voided sale preparation without a linked restock</h4><table className="w-full text-xs"><thead className="bg-white text-left text-[#806d73]"><tr><th className="px-3 py-2">Date / receipt</th><th className="px-3 py-2">Items / reason</th><th className="px-3 py-2">Operator</th><th className="px-3 py-2 text-right">Frozen preparation loss</th></tr></thead><tbody className="divide-y divide-[#ecdfdc]">{preparationLossRows.map((row, index) => <tr key={`${String(row.business_date)}-${String(row.receipt_number)}-${index}`}><td className="px-3 py-2">{String(row.business_date)} · {String(row.receipt_number || 'receipt unavailable')}</td><td className="px-3 py-2">{String(row.item_names)}<small className="block text-[#806d73]">{String(row.reason)}</small></td><td className="px-3 py-2">{String(row.operator_name || 'Unknown operator')}</td><td className="px-3 py-2 text-right">{row.cost_complete === true ? `${currency} ${Number(row.preparation_loss_cost).toFixed(2)}` : 'Unavailable'}</td></tr>)}</tbody></table></div>}
      </div>}
      {countHistoryComplete && countHistory.some((row) => Array.isArray(row.movement_breakdown) && row.movement_breakdown.length > 0) && <details className="border-t border-[#ecdfdc] px-5 py-3"><summary className="cursor-pointer text-xs font-extrabold text-[#604a52]">Movement reconciliation between counts</summary><p className="mt-2 text-xs text-[#806d73]">The 10 most recent count intervals follow committed operation sequence. Sale comps show the exact line, reason, approving manager, menu-value discount and frozen stock-cost evidence. Linked returns stay on their child lot and do not change the original lot balance.</p><div className="mt-3 space-y-2">{recentMovementHistory.map((row) => <p key={`movement-${String(row.id)}`} className="text-xs text-[#806d73]"><strong>{String(row.item_name || 'Item')} · lot {String(row.lot_code || '—')}:</strong> {Array.isArray(row.movement_breakdown) ? row.movement_breakdown.map((movement) => movementSummary(movement, String(row.lot_id))).join(' · ') : 'Movement evidence is unavailable.'}</p>)}</div></details>}
      <details ref={countPickerDetailsRef} className="border-t border-[#ecdfdc]"><summary className="cursor-pointer px-5 py-4 text-sm font-extrabold text-[#604a52]">Choose a lot for a blind count</summary><p className="px-5 pb-3 text-xs text-[#806d73]">The search above filters this list and hides remaining quantities. Unknown-provenance lots stay identified; frozen-cost amounts remain unavailable when receipt evidence is missing. Configured lots show their saved conversion version so the measured count is tied to the same factor used for stock and recipes. Depleted lots appear when searched for a recount.</p>{countSearchTerm && exactBarcodeCountLots.length > 1 && <p className="px-5 pb-3 text-xs font-semibold text-[#794017]">This barcode belongs to multiple batches. Choose the correct one.</p>}<div className="divide-y divide-[#ecdfdc]">{visibleCountLots.map((row) => <div key={row.lot_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><div><strong className="text-sm text-[#35242c]">{row.inventory_item_name}</strong><small className="mt-1 block text-xs text-[#806d73]">Lot {row.lot_code || 'unknown code'} · {row.unit || 'unit'} · {row.provenance || row.source_kind || 'provenance unavailable'}{Number(row.conversion_version) > 0 ? ` · bottle conversion v${row.conversion_version}` : ''}</small>{row.case_receipt_id && <small className="mt-1 block text-xs text-[#806d73]">Received {row.receipt_case_quantity} case(s) → {row.receipt_bottle_quantity} bottles → {row.receipt_base_quantity} {row.conversion_base_unit || row.unit} → {row.receipt_equivalent_pours} pours · frozen total {currency} {row.receipt_total_cost}{row.receipt_supplier_reference ? ` · ${row.receipt_supplier_reference}` : ''}</small>}</div><button type="button" disabled={loading || saving || Boolean(pendingLiquorCount) || Boolean(pendingCaseReceipt) || Boolean(pendingUnitConversion)} onClick={() => openBlindCount(row)} className="rounded-lg bg-[#e8994e] px-3 py-2 text-xs font-extrabold text-[#291b21] disabled:opacity-50">Count this lot</button></div>)}{!loading && countLots.length === 0 && <p className="px-5 py-4 text-sm text-[#806d73]">No traceable stock lots are available to count. Receive or register a lot through the existing workflow first.</p>}{!loading && countLots.length > 0 && visibleCountLots.length === 0 && !countSearchTerm && <p className="px-5 py-4 text-sm text-[#806d73]">Search or scan a lot to include depleted batches in a blind recount.</p>}{!loading && countLots.length > 0 && visibleCountLots.length === 0 && countSearchTerm && <p className="px-5 py-4 text-sm text-[#806d73]">No lot matches this barcode, item or lot code.</p>}</div></details>
    </section>}
    {(expiredCount || todayCount) > 0 && <div className={`mt-4 flex items-start gap-3 rounded-2xl border p-4 ${expiredCount ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : 'border-[#efd09e] bg-[#fff3df] text-[#794017]'}`}><ShieldAlert className="mt-0.5 shrink-0" size={20}/><div><strong>{expiredCount ? `${expiredCount} expired lot${expiredCount === 1 ? '' : 's'} need action.` : `${todayCount} lot${todayCount === 1 ? '' : 's'} expire today.`}</strong><p className="mt-1 text-sm">{expiredCount ? localAuthority ? 'Review the recorded balance and physical product. Any local write-off requires approval from a different manager.' : 'Confirm the physical spoiled quantity and write off each expired lot. This records the loss and reduces stock.' : 'Review and use or quarantine these batches today. They become eligible for an expired-lot write-off tomorrow.'}</p></div></div>}
    <div className="mt-5 grid gap-5 xl:grid-cols-[1.05fr_.95fr]">
      <section className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-5 shadow-[0_12px_28px_rgba(65,38,48,.08)]"><div className="flex items-center gap-3"><PackageCheck className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Register a received lot</h2><p className="text-sm text-[#806d73]">Use the actual supplier batch code and expiry printed on the delivered product.</p></div></div><form onSubmit={save} className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Inventory item<select required className={INPUT} value={lot.inventory_item_id} onChange={(event) => setLot({ ...lot, inventory_item_id: event.target.value })}><option value="">Choose stock item</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.unit || 'each'}</option>)}</select></label><label className="text-sm font-bold text-[#5d464e]">Supplier lot / batch code<input required className={INPUT} value={lot.lot_code} onChange={(event) => setLot({ ...lot, lot_code: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Received quantity<input required min="0.01" step="0.01" type="number" className={INPUT} value={lot.received_quantity} onChange={(event) => setLot({ ...lot, received_quantity: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Unit cost ({currency})<input min="0" step="0.01" type="number" className={INPUT} value={lot.unit_cost} onChange={(event) => setLot({ ...lot, unit_cost: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Expiry date<input type="date" className={INPUT} value={lot.expires_on} onChange={(event) => setLot({ ...lot, expires_on: event.target.value })}/></label>{localAuthority && <><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Eligible for sale<select className={INPUT} value={lot.sale_eligible ? 'yes' : 'no'} onChange={(event) => setLot({ ...lot, sale_eligible: event.target.value === 'yes' })}><option value="yes">Yes — in-date stock</option><option value="no">No — hold for inspection</option></select></label><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Approving manager PIN<input required type="password" inputMode="numeric" autoComplete="current-password" value={lot.manager_pin} onChange={(event) => setLot({ ...lot, manager_pin: event.target.value.replace(/\D/g, '').slice(0, 12) })} className={INPUT} placeholder="4–12 digits"/></label><p className="sm:col-span-2 text-xs font-semibold text-[#806d73]">Registration is traceability only: it does not change on-hand stock and the batch is excluded from FEFO allocation. A different manager’s PIN is required.</p></>}<button disabled={saving || loading || Boolean(pendingLotRegistration)} className="sm:col-span-2 rounded-xl bg-[#e8994e] px-4 py-3 text-sm font-extrabold text-[#2a1c23] disabled:opacity-60">{saving ? 'Registering…' : 'Register lot'}</button></form></section>
      <section className="overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eadedb] bg-[#f6eee9] p-5"><div className="flex items-center gap-3"><CalendarClock className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Expiry watch</h2><p className="text-sm text-[#806d73]">{localAuthority ? `FEFO and expiry status for the next ${horizon} days, including expired lots.` : `Lots expiring in the next ${horizon} days.`}</p></div></div><div className="flex flex-wrap items-center gap-2">{localAuthority && <button type="button" onClick={() => setShowExpiryBalances((visible) => !visible)} className="rounded-xl border border-[#d7c9c8] bg-white px-3 py-2 text-xs font-extrabold text-[#5d464e]">{showExpiryBalances ? 'Hide balances' : 'Reveal balances'}</button>}<select aria-label="Expiry horizon" value={horizon} onChange={(event) => setHorizon(Number(event.target.value))} className="rounded-xl border border-[#d7c9c8] bg-white px-3 py-2 text-sm font-extrabold text-[#5d464e]">{[7, 14, 30, 60].map((days) => <option key={days} value={days}>{days} days</option>)}</select></div></div><div className="divide-y divide-[#ecdfdc]">{loading ? <div className="p-12 text-center text-sm font-semibold text-[#806d73]">Checking expiry dates…</div> : expiring.map((row) => { const expired = row.expires_on && row.expires_on < today; const expiresToday = row.expires_on === today; const canWriteOffLocal = localAuthority && expired && Number(row.remaining_quantity) > 0 && row.source_kind !== 'manual_registration'; return <div key={row.id} className={`flex items-center justify-between gap-3 p-4 ${expired ? 'bg-[#fff4f1]' : expiresToday ? 'bg-[#fff9eb]' : ''}`}><div><div className="flex flex-wrap items-center gap-2"><strong className="block text-sm text-[#35242c]">{row.inventory_item_name || row.item_name || 'Inventory item'}</strong>{expired && <span className="rounded-full bg-[#f8ddd7] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#9b352a]">Expired</span>}{expiresToday && <span className="rounded-full bg-[#fff0c9] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#8d5a09]">Expires today</span>}{localAuthority && row.sale_eligible === false && <span className="rounded-full bg-[#e9e3ee] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#5d436d]">Quarantined</span>}</div><small className="mt-1 block text-xs text-[#806d73]">Lot {row.lot_code || '—'} · expires {row.expires_on ? new Date(`${row.expires_on}T00:00:00`).toLocaleDateString() : 'date not set'} · {localAuthority ? (showExpiryBalances ? `${row.remaining_quantity ?? 0} ${row.unit || 'unit'} remaining of ${row.received_quantity ?? 0} received` : 'recorded balance hidden for blind counts') : `${row.remaining_quantity ?? row.received_quantity ?? 0} remaining`}</small>{localAuthority && row.provenance && <small className="mt-1 block max-w-2xl text-xs text-[#806d73]">{row.provenance}</small>}</div>{(!localAuthority || canWriteOffLocal) && <div className="flex shrink-0 flex-wrap justify-end gap-2">{!localAuthority && <><button type="button" onClick={() => openExpiryEdit(row)} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#713f35]"><Pencil size={13}/> Correct expiry</button>{expired && <button type="button" onClick={() => openWriteOff(row)} className="inline-flex items-center gap-1 rounded-lg bg-[#b94d3d] px-2.5 py-1.5 text-xs font-extrabold text-white"><Trash2 size={13}/> Write off</button>}</>}{localAuthority && <button type="button" disabled={Boolean(pendingExpiryCorrection)} onClick={() => openExpiryEdit(row)} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#713f35] disabled:opacity-50"><Pencil size={13}/> Correct expiry</button>}{canWriteOffLocal && <button type="button" disabled={Boolean(pendingLotWaste)} onClick={() => openWriteOff(row)} className="inline-flex items-center gap-1 rounded-lg bg-[#b94d3d] px-2.5 py-1.5 text-xs font-extrabold text-white disabled:opacity-50"><Trash2 size={13}/> Manager write-off</button>}</div>}</div>})}{!loading && !expiring.length && <div className="p-12 text-center text-sm text-[#806d73]">No lots are due to expire in the next {horizon} days.</div>}</div></section>
    </div>
    {countingLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setCountingLot(null) }}><form onSubmit={saveBlindCount} role="dialog" aria-modal="true" aria-labelledby="liquor-blind-count-title" className="w-full max-w-lg rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Blind physical count</p><h2 id="liquor-blind-count-title" className="mt-1 text-xl font-black text-[#35242c]">Count the bottle or lot</h2><p className="mt-1 text-sm text-[#806d73]">{countingLot.inventory_item_name} · lot {countingLot.lot_code || 'unknown code'} · unit {countingLot.unit || 'unit'}</p></div><button type="button" disabled={saving} aria-label="Close blind liquor count" onClick={() => setCountingLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div><p className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] p-3 text-sm text-[#794017]">The recorded on-hand amount stays hidden until after submission. {countingConversion ? `Count full bottles plus measured pours using the lot’s saved conversion v${countingLot.conversion_version}; do not estimate partial bottles as decimals.` : `Enter the count in the existing ${countingLot.unit || ''} base unit.`} The service recalculates the base quantity and variance.</p>{countError && <ErrorNotice className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2.5 text-sm font-semibold text-[#8b3027]">{countError}</ErrorNotice>}{countingConversion ? <div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e]">Full bottles<input required min="0" step="1" type="number" value={countForm.counted_bottles} onChange={(event) => setCountForm({ ...countForm, counted_bottles: event.target.value })} className={INPUT} autoFocus/></label><label className="text-sm font-bold text-[#5d464e]">Measured pours<input required min="0" step="0.000001" type="number" value={countForm.counted_pours} onChange={(event) => setCountForm({ ...countForm, counted_pours: event.target.value })} className={INPUT}/><small className="mt-1 block font-normal text-[#806d73]">Each pour equals {countingConversion.base_per_pour} {countingConversion.base_unit}.</small></label><p className="sm:col-span-2 rounded-lg bg-[#f6eee9] p-3 text-sm text-[#604a52]">Entered count converts to {enteredBasePreview !== null && Number.isFinite(enteredBasePreview) ? `approximately ${enteredBasePreview.toFixed(6)} ${countingConversion.base_unit}` : 'an unavailable preview'}. Preview only; the Bar service computes the exact ledger quantity.</p></div> : <label className="mt-4 block text-sm font-bold text-[#5d464e]">Physical quantity ({countingLot.unit || 'stock unit'})<input required min="0" step="0.000001" type="number" value={countForm.counted_quantity} onChange={(event) => setCountForm({ ...countForm, counted_quantity: event.target.value })} className={INPUT} autoFocus/></label>}<label className="mt-4 block text-sm font-bold text-[#5d464e]">Manager disposition<select required value={countForm.disposition_code} onChange={(event) => setCountForm({ ...countForm, disposition_code: event.target.value })} className={INPUT}><option value="waste">Waste / breakage</option><option value="comp">Comp-related shortage (not linked to a sale)</option><option value="unexplained">Unexplained variance</option></select></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Reason / evidence<textarea required maxLength={500} value={countForm.reason} onChange={(event) => setCountForm({ ...countForm, reason: event.target.value })} className={`${INPUT} min-h-20 resize-y`} placeholder="Add the observed reason or record that the difference remains unexplained"/></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Different manager PIN<input required minLength={4} maxLength={12} inputMode="numeric" autoComplete="off" type="password" value={countForm.manager_pin} onChange={(event) => setCountForm({ ...countForm, manager_pin: event.target.value.replace(/\D/g, '') })} className={INPUT}/></label><p className="mt-2 text-xs text-[#806d73]">The server compares the submitted quantity with the current lot and outlet-stock versions, derives the variance and Pula cost from the lot’s receipt cost, and writes the count, movement and audit atomically. A different manager must approve the exact saved operation.</p><div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setCountingLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving || Boolean(pendingLiquorCount)} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Submitting…' : 'Submit blind count'}</button></div></form></div>}
    {editingLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setEditingLot(null) }}><form onSubmit={saveExpiryEdit} role="dialog" aria-modal="true" aria-labelledby="expiry-correction-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Audited correction</p><h2 id="expiry-correction-title" className="mt-1 text-xl font-black text-[#35242c]">Correct expiry date</h2><p className="mt-1 text-sm text-[#806d73]">{editingLot.inventory_item_name || editingLot.item_name || 'Inventory item'} · lot {editingLot.lot_code}</p></div><button type="button" disabled={saving} aria-label="Close expiry correction" onClick={() => setEditingLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div><label className="mt-5 block text-sm font-bold text-[#5d464e]">Correct expiry date<input required type="date" value={expiryForm.expires_on} onChange={(event) => setExpiryForm({ ...expiryForm, expires_on: event.target.value })} className={INPUT}/></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Reason for correction<textarea required value={expiryForm.reason} onChange={(event) => setExpiryForm({ ...expiryForm, reason: event.target.value })} className={`${INPUT} min-h-24 resize-y`} placeholder="For example: supplier label was read incorrectly on receipt"/></label>{localAuthority && <label className="mt-4 block text-sm font-bold text-[#5d464e]">Approving manager PIN<input required type="password" inputMode="numeric" autoComplete="current-password" value={expiryForm.manager_pin} onChange={(event) => setExpiryForm({ ...expiryForm, manager_pin: event.target.value.replace(/\D/g, '').slice(0, 12) })} className={INPUT} placeholder="4–12 digits"/><span className="mt-1 block text-xs font-normal text-[#806d73]">A different manager’s PIN records this correction in the local Bar database.</span></label>}<p className="mt-3 text-xs font-semibold text-[#806d73]">This changes only the expiry record. It never changes on-hand stock, and the old/new dates plus reason are kept in the audit trail.</p><div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setEditingLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Saving…' : 'Save correction'}</button></div></form></div>}
    {writingOffLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setWritingOffLot(null) }}><form onSubmit={saveWriteOff} role="dialog" aria-modal="true" aria-labelledby="expired-writeoff-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a34d3c]">Irreversible stock action</p><h2 id="expired-writeoff-title" className="mt-1 text-xl font-black text-[#35242c]">Write off expired lot</h2><p className="mt-1 text-sm text-[#806d73]">{writingOffLot.inventory_item_name || writingOffLot.item_name || 'Inventory item'} · lot {writingOffLot.lot_code}</p></div><button type="button" disabled={saving} aria-label="Close expired lot write-off" onClick={() => setWritingOffLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div><div className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] p-3 text-sm text-[#8b3027]"><strong>Recorded lot remaining: {writingOffLot.remaining_quantity ?? 0} {writingOffLot.unit || 'unit'}</strong><p className="mt-1">Confirm the physical expired quantity. This reduces on-hand stock and creates a movement ledger entry.</p></div>{writeOffError && <ErrorNotice className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2.5 text-sm font-semibold text-[#8b3027]">{writeOffError}</ErrorNotice>}<label className="mt-4 block text-sm font-bold text-[#5d464e]">Physical expired quantity<input min="0.000001" max={writingOffLot.remaining_quantity ?? undefined} step="0.000001" type="number" value={writeOffForm.quantity} onChange={(event) => { setWriteOffForm({ ...writeOffForm, quantity: event.target.value }); setWriteOffError('') }} className={INPUT}/></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Write-off reason<textarea maxLength={500} value={writeOffForm.reason} onChange={(event) => { setWriteOffForm({ ...writeOffForm, reason: event.target.value }); setWriteOffError('') }} className={`${INPUT} min-h-24 resize-y`} placeholder="For example: expired during morning stock check"/></label>{localAuthority && <><label className="mt-4 block text-sm font-bold text-[#5d464e]">Different manager PIN<input required minLength={4} maxLength={12} inputMode="numeric" autoComplete="off" type="password" value={writeOffForm.manager_pin} onChange={(event) => { setWriteOffForm({ ...writeOffForm, manager_pin: event.target.value.replace(/\D/g, '') }); setWriteOffError('') }} className={INPUT}/></label><p className="mt-2 text-xs text-[#806d73]">The signed-in operator cannot approve their own write-off. The local Bar database checks the approving manager and records the stock movement and audit entry atomically.</p></>}<div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setWritingOffLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving || (localAuthority && Boolean(pendingLotWaste))} className="flex-1 rounded-xl bg-[#b94d3d] px-4 py-2.5 text-sm font-extrabold text-white disabled:opacity-50">{saving ? 'Writing off…' : 'Confirm write-off'}</button></div></form></div>}
  </div>
}
