// @ts-check
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CalendarClock, CheckCircle2, PackageCheck, Pencil, RefreshCw, ShieldAlert, Trash2, X, ClipboardCheck, TrendingDown } from 'lucide-react'
import { useAuth, useSettings } from '../../app-context'
import { ErrorNotice } from '../shared/ErrorNotice'
import { createBarLocalStockProApi } from './barLocalStockProApi'
import { createBarLocalRestaurantStockApi } from './barLocalRestaurantStockApi'

const INPUT = 'mt-1 w-full rounded-xl border border-[#d7c9c8] bg-white px-3 py-2.5 text-sm text-[#35242c] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]'
const localDateKey = (offset = 0) => { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
const scaledDecimal = (value, precision) => {
  const text = String(value ?? '')
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(text)
  if (!match || (match[3] || '').length > precision) return null
  const factor = 10n ** BigInt(precision)
  const whole = BigInt(match[2]) * factor
  const fraction = BigInt((match[3] || '').padEnd(precision, '0') || '0')
  return (match[1] ? -1n : 1n) * (whole + fraction)
}

export default function RestaurantInventoryLots() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const localAuthority = settings?.authority_mode === 'bar_local'
  const localScopeKey = localAuthority ? [settings?.id || settings?.lodge_id || '', settings?.outlet_id || '', user?.id || ''].join(':') : 'cloud'
  const currentScopeKey = useRef(localScopeKey)
  currentScopeKey.current = localScopeKey
  const loadSequence = useRef(0)
  const localApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createBarLocalStockProApi(window.api?.barLocal, {
        businessId: String(settings?.id || settings?.lodge_id || ''),
        outletId: String(settings?.outlet_id || ''),
        staffId: String(user?.id || '')
      })
    } catch (error) { return { error } }
  }, [localAuthority, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id])
  const localReportApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createBarLocalRestaurantStockApi(window.api?.barLocal, {
        businessId: String(settings?.id || settings?.lodge_id || ''),
        outletId: String(settings?.outlet_id || ''),
        staffId: String(user?.id || '')
      })
    } catch (error) { return { error } }
  }, [localAuthority, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id])
  const currency = settings?.currency || 'P'
  const [items, setItems] = useState([])
  const [expiring, setExpiring] = useState([])
  const [localLots, setLocalLots] = useState([])
  const [localConversions, setLocalConversions] = useState([])
  const [localReadState, setLocalReadState] = useState('loading')
  const [pendingCounts, setPendingCounts] = useState([])
  const [lossPeriod, setLossPeriod] = useState({ from: localDateKey(-13), to: localDateKey() })
  const [lossEvidence, setLossEvidence] = useState({ state: 'loading', countRows: [], recipeRows: [], preparationLosses: [], watermark: null, error: '' })
  const evidenceSequence = useRef(0)
  const [editingConversion, setEditingConversion] = useState(null)
  const [conversionForm, setConversionForm] = useState({ base_per_bottle: '', bottles_per_case: '', base_per_pour: '', reason: '', manager_pin: '' })
  const [conversionError, setConversionError] = useState('')
  const [receivingCase, setReceivingCase] = useState(null)
  const [caseForm, setCaseForm] = useState({ case_quantity: '', case_unit_cost: '', supplier_reference: '', lot_code: '', expires_on: '', reason: '' })
  const [caseError, setCaseError] = useState('')
  const [pendingConversion, setPendingConversion] = useState(null)
  const [pendingCaseReceipt, setPendingCaseReceipt] = useState(null)
  const [protectedRecoveryState, setProtectedRecoveryState] = useState('loading')
  const [protectedRecoveryError, setProtectedRecoveryError] = useState('')
  const [countingLot, setCountingLot] = useState(null)
  const [countForm, setCountForm] = useState({ quantity: '', bottles: '', pours: '', disposition_code: 'unexplained', reason: '', manager_pin: '' })
  const [countError, setCountError] = useState('')
  const [lot, setLot] = useState({ inventory_item_id: '', lot_code: '', received_quantity: '', unit_cost: '', expires_on: '' })
  const [editingLot, setEditingLot] = useState(null)
  const [writingOffLot, setWritingOffLot] = useState(null)
  const [expiryForm, setExpiryForm] = useState({ expires_on: '', reason: '' })
  const [writeOffForm, setWriteOffForm] = useState({ quantity: '', reason: '', idempotency_key: '' })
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

  const loadLossEvidence = async () => {
    const sequence = ++evidenceSequence.current
    const requestedScope = localScopeKey
    const isCurrent = () => sequence === evidenceSequence.current && requestedScope === currentScopeKey.current
    if (!localAuthority) { setLossEvidence({ state: 'unavailable', countRows: [], recipeRows: [], preparationLosses: [], watermark: null, error: '' }); return }
    setLossEvidence((current) => ({ ...current, state: 'loading', error: '' }))
    try {
      if (!localReportApi || localReportApi.error) throw localReportApi?.error || new Error('The signed-in Stock Pro report scope is unavailable.')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(lossPeriod.from) || !/^\d{4}-\d{2}-\d{2}$/.test(lossPeriod.to) || lossPeriod.from > lossPeriod.to) {
        throw new Error('Choose a valid business-date range for liquor-loss review.')
      }
      const [counts, salesLoss] = await Promise.all([
        localReportApi.getLiquorCountHistory(lossPeriod.from, lossPeriod.to),
        localReportApi.getLiquorSalesLossReconciliation(lossPeriod.from, lossPeriod.to)
      ])
      if (!isCurrent()) return
      if (counts?.complete !== true || salesLoss?.complete !== true || !Array.isArray(counts.rows)
        || !Array.isArray(salesLoss.rows) || !Array.isArray(salesLoss.preparation_losses)
        || !Number.isSafeInteger(counts.snapshot_watermark) || counts.snapshot_watermark < 0
        || counts.snapshot_watermark !== salesLoss.snapshot_watermark) {
        throw new Error('Count, frozen-recipe and waste evidence did not share one verified local snapshot. Refresh before relying on the comparison.')
      }
      setLossEvidence({ state: 'verified', countRows: counts.rows, recipeRows: salesLoss.rows,
        preparationLosses: salesLoss.preparation_losses, watermark: counts.snapshot_watermark, error: '' })
    } catch (error) {
      if (isCurrent()) setLossEvidence({ state: 'unavailable', countRows: [], recipeRows: [], preparationLosses: [], watermark: null,
        error: error?.message || 'Liquor-loss evidence could not be verified.' })
    }
  }

  const refreshProtectedRecovery = async () => {
    const requestedScope = localScopeKey
    if (!localAuthority || !localReportApi || localReportApi.error) {
      setProtectedRecoveryState('unavailable')
      setProtectedRecoveryError(localReportApi?.error?.message || 'Local stock-operation recovery is unavailable.')
      return
    }
    setProtectedRecoveryState('loading')
    try {
      const [conversion, receipt] = await Promise.all([
        localReportApi.inventory.pendingUnitConversion(), localReportApi.inventory.pendingCaseReceipt()
      ])
      if (requestedScope !== currentScopeKey.current) return
      setPendingConversion(conversion)
      setPendingCaseReceipt(receipt)
      setProtectedRecoveryState('verified')
      setProtectedRecoveryError('')
    } catch (error) {
      if (requestedScope !== currentScopeKey.current) return
      setPendingConversion(null)
      setPendingCaseReceipt(null)
      setProtectedRecoveryState('unavailable')
      setProtectedRecoveryError(error?.message || 'Saved local stock operations could not be checked.')
    }
  }

  const load = async ({ preserveMessage = false } = {}) => {
    const sequence = ++loadSequence.current
    const requestedScope = localScopeKey
    const isCurrent = () => sequence === loadSequence.current && requestedScope === currentScopeKey.current
    setLoading(true); if (!preserveMessage) setMessage('')
    try {
      if (localAuthority) {
        setLocalReadState('loading')
        if (!localApi || localApi.error) throw localApi?.error || new Error('The signed-in local Stock Pro scope is unavailable.')
        if (!localReportApi || localReportApi.error) throw localReportApi?.error || new Error('The signed-in local Stock Pro scope is unavailable.')
        const [snapshot, expirySnapshot] = await Promise.all([
          localApi.loadBlindCountLots(), localReportApi.inventory.getLotExpirySnapshot(horizon)
        ])
        if (!isCurrent()) return
        if (expirySnapshot?.complete !== true || !Array.isArray(expirySnapshot.all_rows) || !Array.isArray(expirySnapshot.conversions) ||
            !Number.isSafeInteger(expirySnapshot.snapshot_watermark) || expirySnapshot.snapshot_watermark !== snapshot.watermark) {
          throw new Error('Lot, stock and bottle-conversion records did not share one verified snapshot. Refresh before receiving or counting.')
        }
        const nextLots = snapshot.rows
        const productRows = expirySnapshot.conversions.map((row) => ({ id: row.product_id, name: row.product_name, unit: row.base_unit }))
        setItems(productRows)
        setLocalConversions(expirySnapshot.conversions)
        setLocalLots(nextLots)
        setLocalReadState('verified')
        void refreshProtectedRecovery()
        const countIntents = localApi.pending(window.localStorage).filter((row) => row.command === 'stock.liquor_count')
        setPendingCounts(countIntents)
        setExpiring(expirySnapshot.rows.map((row) => ({
          ...row, id: row.lot_id, inventory_item_id: row.product_id, remaining_quantity: row.remaining_quantity
        })))
        return
      }
      const [stock, expiry] = await Promise.all([window.api.inventory.getItems(), window.api.pos.getExpiryLots(horizon)])
      if (!isCurrent()) return
      const stockItems = Array.isArray(stock) ? stock : []
      const itemNames = new Map(stockItems.map((item) => [item.id, item.name]))
      setItems(stockItems)
      setExpiring((Array.isArray(expiry) ? /** @type {InventoryExpiryLotExpectedView[]} */ (expiry) : []).map((row) => ({
        ...row,
        inventory_item_name: row.inventory_item_name || row.item_name || itemNames.get(row.inventory_item_id) || 'Inventory item'
      })))
    } catch (error) {
      if (!isCurrent()) return
      if (localAuthority) { setLocalLots([]); setLocalConversions([]); setItems([]); setExpiring([]); setLocalReadState('unavailable') }
      setMessageTone('error'); setMessage(error?.message || 'Lots and expiry could not be loaded.')
    }
    finally { if (isCurrent()) setLoading(false) }
  }
  useEffect(() => {
    void load()
    return () => { loadSequence.current += 1 }
  }, [horizon, localAuthority, localApi])
  useEffect(() => {
    void loadLossEvidence()
    return () => { evidenceSequence.current += 1 }
  }, [localAuthority, localReportApi, lossPeriod.from, lossPeriod.to])

  const openBlindCount = (row) => {
    setCountingLot(row)
    setCountForm({ quantity: '', bottles: '', pours: '', disposition_code: 'unexplained', reason: '', manager_pin: '' })
    setCountError(''); setMessage('')
  }
  const openSavedBlindCount = (intent) => {
    const payload = intent?.payload || {}
    const row = localLots.find((candidate) => candidate.lot_id === payload.lot_id) || {
      id: payload.lot_id, lot_id: payload.lot_id, product_id: payload.product_id,
      inventory_item_name: 'Saved stock lot', unit: 'saved stock unit',
      expected_product_version: payload.expected_product_version,
      expected_lot_version: payload.expected_lot_version,
      expected_stock_version: payload.expected_stock_version,
      expected_conversion_version: payload.expected_conversion_version,
      count_uses_bottles: Object.hasOwn(payload, 'counted_bottles'), countable: true
    }
    setCountingLot({ ...row, savedIntent: intent })
    setCountForm({ quantity: String(payload.counted_quantity || ''), bottles: String(payload.counted_bottles || ''), pours: String(payload.counted_pours || ''), disposition_code: String(payload.disposition_code || 'unexplained'), reason: String(payload.reason || ''), manager_pin: '' })
    setCountError(''); setMessage('')
  }
  const saveBlindCount = async (event) => {
    event.preventDefault(); setSaving(true); setCountError(''); setMessage('')
    try {
      if (!localApi || localApi.error) throw localApi?.error || new Error('The local Stock Pro authority is unavailable.')
      const storage = window.localStorage
      const result = countingLot.savedIntent
        ? await localApi.retryLiquorCount(storage, countingLot.savedIntent.key, countForm.manager_pin)
        : await localApi.countLiquor(storage, {
          product_id: countingLot.product_id, lot_id: countingLot.lot_id,
          expected_product_version: countingLot.expected_product_version,
          expected_lot_version: countingLot.expected_lot_version,
          expected_stock_version: countingLot.expected_stock_version,
          expected_conversion_version: countingLot.expected_conversion_version,
          count_uses_bottles: countingLot.count_uses_bottles,
          counted_quantity: countForm.quantity, counted_bottles: countForm.bottles, counted_pours: countForm.pours,
          unit: countingLot.unit, disposition_code: countForm.disposition_code, reason: countForm.reason
        }, countForm.manager_pin)
      setCountingLot(null)
      const variance = result?.variance_quantity == null ? '' : ` Quantity variance: ${result.variance_quantity} ${countingLot.unit || ''}.`
      const cost = result?.cost_complete === true && result?.variance_value != null ? ` Cost variance: ${currency} ${result.variance_value}.` : ' Cost variance is unavailable because the lot has no confirmed frozen unit cost.'
      setMessageTone('success'); setMessage(`Blind count posted by the local authority.${variance}${cost}`)
      await load({ preserveMessage: true })
    } catch (error) {
      setCountError(error?.message || 'The blind count could not be completed.')
      try { if (localApi && !localApi.error) setPendingCounts(localApi.pending(window.localStorage).filter((row) => row.command === 'stock.liquor_count')) } catch {}
    } finally { setCountForm((current) => ({ ...current, manager_pin: '' })); setSaving(false) }
  }

  const openConversion = (row) => {
    setEditingConversion(row)
    setConversionForm({ base_per_bottle: String(row.base_per_bottle || ''), bottles_per_case: String(row.bottles_per_case || ''), base_per_pour: String(row.base_per_pour || ''), reason: '', manager_pin: '' })
    setConversionError('')
  }
  const openCaseReceipt = (row) => {
    setReceivingCase(row)
    setCaseForm({ case_quantity: '', case_unit_cost: '', supplier_reference: '', lot_code: '', expires_on: '', reason: '' })
    setCaseError('')
  }
  const saveConversion = async (event) => {
    event.preventDefault(); setSaving(true); setConversionError(''); setMessage('')
    try {
      if (!localReportApi || localReportApi.error || protectedRecoveryState !== 'verified' || pendingConversion || pendingCaseReceipt) {
        throw new Error('Resolve the saved local stock operation first. If its status is unavailable, refresh and contact the local Bar administrator before changing conversion factors.')
      }
      const result = await localReportApi.inventory.updateUnitConversion({
        product_id: editingConversion.product_id,
        expected_product_version: editingConversion.product_version,
        expected_conversion_version: editingConversion.conversion_version,
        base_per_bottle: conversionForm.base_per_bottle,
        bottles_per_case: conversionForm.bottles_per_case,
        base_per_pour: conversionForm.base_per_pour,
        apply_to_existing_lots: false,
        reason: conversionForm.reason
      }, conversionForm.manager_pin)
      if (result?.outcome !== 'committed_local') throw new Error('Conversion result is not confirmed. Resolve the exact saved operation before changing these factors again.')
      setEditingConversion(null); setMessageTone('success'); setMessage('The versioned bottle and pour conversion was saved by the local authority. Existing lots keep their recorded conversion snapshot.')
      await load({ preserveMessage: true })
    } catch (error) {
      setConversionError(error?.message || 'The local bottle and pour conversion could not be saved.')
      void refreshProtectedRecovery()
    } finally { setConversionForm((current) => ({ ...current, manager_pin: '' })); setSaving(false) }
  }
  const saveCaseReceipt = async (event) => {
    event.preventDefault(); setSaving(true); setCaseError(''); setMessage('')
    try {
      if (!localReportApi || localReportApi.error || protectedRecoveryState !== 'verified' || pendingConversion || pendingCaseReceipt) {
        throw new Error('Resolve the saved local stock operation first. If its status is unavailable, refresh and contact the local Bar administrator before receiving a case.')
      }
      const result = await localReportApi.inventory.receiveCase({
        product_id: receivingCase.product_id,
        expected_product_version: receivingCase.product_version,
        expected_stock_version: receivingCase.stock_version,
        expected_conversion_version: receivingCase.conversion_version,
        case_quantity: caseForm.case_quantity,
        case_unit_cost: caseForm.case_unit_cost,
        supplier_reference: caseForm.supplier_reference,
        lot_code: caseForm.lot_code,
        expires_on: caseForm.expires_on,
        reason: caseForm.reason
      })
      if (result?.outcome !== 'committed_local') throw new Error('Case receipt result is not confirmed. Resolve the exact saved operation before receiving another case.')
      setReceivingCase(null); setMessageTone('success'); setMessage(`The local authority recorded ${result.result.case_quantity} case(s): ${result.result.bottle_quantity} bottles, ${result.result.base_quantity} ${result.result.base_unit}, equivalent to ${result.result.equivalent_pours} measured pours using the saved factors. Lot and frozen case cost are linked.`)
      await load({ preserveMessage: true })
    } catch (error) {
      setCaseError(error?.message || 'The case receipt could not be confirmed.')
      void refreshProtectedRecovery()
    } finally { setSaving(false) }
  }
  const retryProtectedOperation = async (kind) => {
    setSaving(true); setMessage('')
    try {
      if (!localReportApi || localReportApi.error) throw localReportApi?.error || new Error('Local stock-operation recovery is unavailable.')
      const result = kind === 'conversion'
        ? await localReportApi.inventory.retryUnitConversion()
        : await localReportApi.inventory.retryCaseReceipt()
      if (result?.outcome !== 'committed_local') throw new Error('The exact stock operation is still unresolved. Keep it saved and retry after checking the local authority.')
      setMessageTone('success'); setMessage(kind === 'conversion' ? 'The saved conversion operation was confirmed by the local authority.' : 'The saved case receipt was confirmed by the local authority.')
      await load({ preserveMessage: true })
    } catch (error) { setMessageTone('error'); setMessage(error?.message || 'The saved stock operation is still unresolved.'); void refreshProtectedRecovery() }
    finally { setSaving(false) }
  }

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
  const unexplainedShortages = lossEvidence.countRows.filter((row) => row.disposition_code === 'unexplained' && (scaledDecimal(row.variance_quantity, 6) ?? 0n) < 0n)
    .sort((left, right) => {
      const leftCost = left.cost_complete ? scaledDecimal(left.variance_value, 2) : null
      const rightCost = right.cost_complete ? scaledDecimal(right.variance_value, 2) : null
      if (leftCost !== null && rightCost !== null && leftCost !== rightCost) return leftCost > rightCost ? -1 : 1
      if (leftCost !== null && rightCost === null) return -1
      if (leftCost === null && rightCost !== null) return 1
      const leftQuantity = scaledDecimal(left.variance_quantity, 6) ?? 0n
      const rightQuantity = scaledDecimal(right.variance_quantity, 6) ?? 0n
      return leftQuantity < rightQuantity ? -1 : leftQuantity > rightQuantity ? 1 : 0
    })
  const recipeSeverityRank = { critical: 0, high: 1, watch: 2, unverified: 3, ok: 4 }
  const recipeLossRows = [...lossEvidence.recipeRows].sort((left, right) => (recipeSeverityRank[left.severity] ?? 5) - (recipeSeverityRank[right.severity] ?? 5))

  return <div className="mx-auto max-w-7xl py-2">
    <section className="rounded-[22px] border border-[#49303a] bg-[linear-gradient(135deg,#30212a,#56323b)] p-5 text-white shadow-[0_12px_28px_rgba(58,33,44,.18)]"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-[11px] font-extrabold uppercase tracking-[.14em] text-white/60">Inventory control</p><h1 className="mt-1 text-2xl font-black">Lots & expiry</h1><p className="mt-1 text-sm text-white/70">Track supplier batches and act on stock approaching expiry before it becomes waste.</p></div><button type="button" disabled={loading || saving} onClick={() => load()} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold disabled:opacity-50"><RefreshCw className={loading ? 'animate-spin' : ''} size={14}/> {loading ? 'Refreshing…' : 'Refresh'}</button></div></section>
    {message && <div role={messageTone === 'error' ? 'alert' : 'status'} className={`mt-4 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm font-semibold ${messageTone === 'error' ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : 'border-[#a7d8bf] bg-[#eaf8f0] text-[#17613f]'}`}>{messageTone === 'error' ? <AlertTriangle className="mt-0.5 shrink-0" size={17}/> : <CheckCircle2 className="mt-0.5 shrink-0" size={17}/>}<span>{message}</span></div>}
    {!localAuthority && (expiredCount || todayCount) > 0 && <div className={`mt-4 flex items-start gap-3 rounded-2xl border p-4 ${expiredCount ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : 'border-[#efd09e] bg-[#fff3df] text-[#794017]'}`}><ShieldAlert className="mt-0.5 shrink-0" size={20}/><div><strong>{expiredCount ? `${expiredCount} expired lot${expiredCount === 1 ? '' : 's'} need action.` : `${todayCount} lot${todayCount === 1 ? '' : 's'} expire today.`}</strong><p className="mt-1 text-sm">{expiredCount ? 'Confirm the physical spoiled quantity and write off each expired lot. This records the loss and reduces stock.' : 'Review and use or quarantine these batches today. They become eligible for an expired-lot write-off tomorrow.'}</p></div></div>}
    {localAuthority ? <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
      <div className="flex items-center gap-3 border-b border-[#eadedb] bg-[#f6eee9] p-5"><ClipboardCheck className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Blind lot counts</h2><p className="text-sm text-[#806d73]">Count each physical bottle/pour or saved stock unit without showing the ledger quantity. A different authorised manager must approve the count.</p></div></div>
      {pendingCounts.length > 0 && <div className="m-4 rounded-xl border border-[#efd09e] bg-[#fff3df] p-4 text-sm text-[#794017]"><strong>Saved count needs resolution</strong><p className="mt-1">Resolve the exact saved operation before starting another count. Its manager PIN is never stored.</p><div className="mt-3 flex flex-wrap gap-2">{pendingCounts.map((intent) => <button key={intent.operationId} type="button" onClick={() => openSavedBlindCount(intent)} className="rounded-lg border border-[#c89650] bg-white px-3 py-2 text-xs font-bold text-[#794017]">Resume lot {String(intent.payload?.lot_id || '').slice(0, 8)}…</button>)}</div></div>}
      <div className="border-b border-[#ecdfdc] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-extrabold text-[#35242c]">Bottle and measured-pour factors</h3><p className="mt-1 max-w-3xl text-xs leading-5 text-[#806d73]">Enter the supplier’s real bottle size, whole bottles per case and measured pour size. The local authority versions every change; old lots keep their saved factors so past counts and costs are not relabelled.</p></div>
          {protectedRecoveryState === 'verified' && !pendingConversion && !pendingCaseReceipt ? <span className="rounded-full bg-[#eaf8f0] px-2.5 py-1 text-xs font-bold text-[#17613f]">Saved operations checked</span> : <span className="rounded-full bg-[#fff3df] px-2.5 py-1 text-xs font-bold text-[#794017]">{protectedRecoveryState === 'loading' ? 'Checking saved operations…' : 'Resolve saved operation'}</span>}
        </div>
        {protectedRecoveryState === 'unavailable' && <p role="alert" className="mt-3 rounded-lg border border-[#efb7aa] bg-[#fff0ed] p-3 text-sm text-[#8b3027]">Saved conversion and case receipts could not be checked: {protectedRecoveryError} Refresh before starting another stock operation.</p>}
        {(pendingConversion || pendingCaseReceipt) && <div className="mt-3 space-y-2">{pendingConversion && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efd09e] bg-[#fff3df] p-3 text-sm text-[#794017]"><span><strong>Conversion result needs resolution.</strong> Saved operation {pendingConversion.operation_id}</span><button type="button" disabled={saving || protectedRecoveryState !== 'verified'} onClick={() => retryProtectedOperation('conversion')} className="rounded-lg bg-white px-3 py-2 text-xs font-extrabold text-[#794017] disabled:opacity-50">Retry exact conversion</button></div>}{pendingCaseReceipt && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efd09e] bg-[#fff3df] p-3 text-sm text-[#794017]"><span><strong>Case receipt result needs resolution.</strong> Saved operation {pendingCaseReceipt.operation_id}</span><button type="button" disabled={saving || protectedRecoveryState !== 'verified'} onClick={() => retryProtectedOperation('case')} className="rounded-lg bg-white px-3 py-2 text-xs font-extrabold text-[#794017] disabled:opacity-50">Retry exact case receipt</button></div>}</div>}
        {protectedRecoveryState === 'verified' && !localConversions.length ? <p className="mt-3 text-sm text-[#806d73]">No active tracked stock products are available to configure. A confirmed empty product list is shown only after the complete local read.</p> : <div className="mt-3 divide-y divide-[#ecdfdc]">{localConversions.map((row) => {
          const configured = Number(row.conversion_version) > 0
          const factorText = configured ? `1 bottle = ${row.base_per_bottle} ${row.base_unit} · ${row.bottles_per_case} bottles per case · 1 measured pour = ${row.base_per_pour} ${row.base_unit}` : 'Bottle, case and measured-pour factors not configured'
          const eligible = row.base_unit === 'ml' || row.base_unit === 'l'
          return <div key={row.product_id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><strong className="text-sm text-[#35242c]">{row.product_name}</strong><p className="mt-1 text-xs text-[#806d73]">{factorText}{!eligible && ' · Configure only for stock recorded in ml or l.'}</p></div><div className="flex flex-wrap gap-2"><button type="button" disabled={saving || protectedRecoveryState !== 'verified' || !!pendingConversion || !!pendingCaseReceipt || !eligible} onClick={() => openConversion(row)} className="rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35] disabled:opacity-50">{configured ? 'Review factors' : 'Set factors'}</button><button type="button" disabled={saving || protectedRecoveryState !== 'verified' || !!pendingConversion || !!pendingCaseReceipt || !configured} onClick={() => openCaseReceipt(row)} className="rounded-lg bg-[#e8994e] px-3 py-2 text-xs font-extrabold text-[#2a1c23] disabled:opacity-50">Receive cases</button></div></div>
        })}</div>}
      </div>
      {loading || localReadState === 'loading' ? <div className="p-10 text-center text-sm font-semibold text-[#806d73]">Checking complete local stock and lot records…</div> : localReadState === 'unavailable' ? <div className="p-6 text-sm font-semibold text-[#8b3027]" role="alert">The local stock snapshot is unavailable. No zero-stock or empty-lot state is confirmed.</div> : <div className="divide-y divide-[#ecdfdc]">{localLots.map((row) => <div key={row.lot_id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><div className="flex flex-wrap items-center gap-2"><strong className="text-sm text-[#35242c]">{row.inventory_item_name}</strong>{row.expires_on && row.expires_on < today && <span className="rounded-full bg-[#f8ddd7] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#9b352a]">Expired</span>}</div><small className="mt-1 block text-xs text-[#806d73]">Lot {row.lot_code || '—'} · {row.expires_on ? `expires ${new Date(`${row.expires_on}T00:00:00`).toLocaleDateString()}` : 'no expiry date'} · physical count in {row.count_uses_bottles ? 'whole bottles and measured pours' : row.unit}</small></div>{row.countable ? <button type="button" disabled={saving} onClick={() => openBlindCount(row)} className="inline-flex items-center gap-1 rounded-lg bg-[#e8994e] px-3 py-2 text-xs font-extrabold text-[#2a1c23] disabled:opacity-50"><ClipboardCheck size={14}/> Blind count</button> : <span className="text-xs font-semibold text-[#806d73]">Counting unavailable for this stock item</span>}</div>)}{!localLots.length && <div className="p-10 text-center text-sm text-[#806d73]">No local stock lots have been created yet.</div>}</div>}
    </section> : <div className="mt-5 grid gap-5 xl:grid-cols-[1.05fr_.95fr]">
      <section className="rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-5 shadow-[0_12px_28px_rgba(65,38,48,.08)]"><div className="flex items-center gap-3"><PackageCheck className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Register a received lot</h2><p className="text-sm text-[#806d73]">Use the actual supplier batch code and expiry printed on the delivered product.</p></div></div><form onSubmit={save} className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Inventory item<select required className={INPUT} value={lot.inventory_item_id} onChange={(event) => setLot({ ...lot, inventory_item_id: event.target.value })}><option value="">Choose stock item</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.unit || 'each'}</option>)}</select></label><label className="text-sm font-bold text-[#5d464e]">Supplier lot / batch code<input required className={INPUT} value={lot.lot_code} onChange={(event) => setLot({ ...lot, lot_code: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Received quantity<input required min="0.01" step="0.01" type="number" className={INPUT} value={lot.received_quantity} onChange={(event) => setLot({ ...lot, received_quantity: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Unit cost ({currency})<input min="0" step="0.01" type="number" className={INPUT} value={lot.unit_cost} onChange={(event) => setLot({ ...lot, unit_cost: event.target.value })}/></label><label className="text-sm font-bold text-[#5d464e]">Expiry date<input type="date" className={INPUT} value={lot.expires_on} onChange={(event) => setLot({ ...lot, expires_on: event.target.value })}/></label><button disabled={saving || loading} className="sm:col-span-2 rounded-xl bg-[#e8994e] px-4 py-3 text-sm font-extrabold text-[#2a1c23] disabled:opacity-60">{saving ? 'Registering…' : 'Register lot'}</button></form></section>
      <section className="overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eadedb] bg-[#f6eee9] p-5"><div className="flex items-center gap-3"><CalendarClock className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Expiry watch</h2><p className="text-sm text-[#806d73]">Lots expiring in the next {horizon} days.</p></div></div><select aria-label="Expiry horizon" value={horizon} onChange={(event) => setHorizon(Number(event.target.value))} className="rounded-xl border border-[#d7c9c8] bg-white px-3 py-2 text-sm font-extrabold text-[#5d464e]">{[7, 14, 30, 60].map((days) => <option key={days} value={days}>{days} days</option>)}</select></div><div className="divide-y divide-[#ecdfdc]">{loading ? <div className="p-12 text-center text-sm font-semibold text-[#806d73]">Checking expiry dates…</div> : expiring.map((row) => { const expired = row.expires_on && row.expires_on < today; const expiresToday = row.expires_on === today; return <div key={row.id} className={`flex items-center justify-between gap-3 p-4 ${expired ? 'bg-[#fff4f1]' : expiresToday ? 'bg-[#fff9eb]' : ''}`}><div><div className="flex flex-wrap items-center gap-2"><strong className="block text-sm text-[#35242c]">{row.inventory_item_name || row.item_name || 'Inventory item'}</strong>{expired && <span className="rounded-full bg-[#f8ddd7] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#9b352a]">Expired</span>}{expiresToday && <span className="rounded-full bg-[#fff0c9] px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#8d5a09]">Expires today</span>}</div><small className="mt-1 block text-xs text-[#806d73]">Lot {row.lot_code || '—'} · expires {row.expires_on ? new Date(`${row.expires_on}T00:00:00`).toLocaleDateString() : 'date not set'} · {row.remaining_quantity ?? row.received_quantity ?? 0} remaining</small></div><div className="flex shrink-0 flex-wrap justify-end gap-2"><button type="button" onClick={() => openExpiryEdit(row)} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#713f35]"><Pencil size={13}/> Correct expiry</button>{expired && <button type="button" onClick={() => openWriteOff(row)} className="inline-flex items-center gap-1 rounded-lg bg-[#b94d3d] px-2.5 py-1.5 text-xs font-extrabold text-white"><Trash2 size={13}/> Write off</button>}</div></div>})}{!loading && !expiring.length && <div className="p-12 text-center text-sm text-[#806d73]">No lots are due to expire in the next {horizon} days.</div>}</div></section>
    </div>}
    {localAuthority && <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_12px_28px_rgba(65,38,48,.08)]"><div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#eadedb] bg-[#f6eee9] p-5"><div className="flex items-center gap-3"><TrendingDown className="text-[#c8784c]"/><div><h2 className="font-black text-[#35242c]">Liquor loss review</h2><p className="text-sm text-[#806d73]">Compare verified physical lot counts with committed sales, comps, returns, transfers, waste and frozen recipe expectations.</p></div></div><div className="flex flex-wrap items-end gap-2"><label className="text-xs font-bold text-[#5d464e]">From<input aria-label="Liquor review start business date" type="date" value={lossPeriod.from} onChange={(event) => setLossPeriod((current) => ({ ...current, from: event.target.value }))} className="mt-1 block rounded-lg border border-[#d7c9c8] bg-white px-2.5 py-2 text-sm text-[#35242c]"/></label><label className="text-xs font-bold text-[#5d464e]">To<input aria-label="Liquor review end business date" type="date" value={lossPeriod.to} onChange={(event) => setLossPeriod((current) => ({ ...current, to: event.target.value }))} className="mt-1 block rounded-lg border border-[#d7c9c8] bg-white px-2.5 py-2 text-sm text-[#35242c]"/></label><button type="button" disabled={lossEvidence.state === 'loading'} onClick={() => void loadLossEvidence()} className="inline-flex items-center gap-1 rounded-lg border border-[#d9b59e] bg-white px-3 py-2.5 text-xs font-extrabold text-[#713f35] disabled:opacity-50"><RefreshCw size={13} className={lossEvidence.state === 'loading' ? 'animate-spin' : ''}/>Refresh evidence</button></div></div>
      {lossEvidence.state === 'loading' ? <p className="p-5 text-sm text-[#806d73]">Verifying count, recipe and waste evidence for this outlet…</p> : lossEvidence.state !== 'verified' ? <div role="alert" className="p-5 text-sm text-[#8b3027]"><strong>Liquor loss evidence is unavailable.</strong><p className="mt-1">{lossEvidence.error || 'The local report could not be verified.'} No empty or zero-loss result is confirmed.</p></div> : <div className="space-y-5 p-5"><p className="text-xs text-[#806d73]">Verified local snapshot · watermark {lossEvidence.watermark} · business dates {lossPeriod.from} to {lossPeriod.to}. Frozen costs are shown only where the local authority confirmed a complete cost basis. The date range selects count records; each attached movement interval starts at that lot’s previous count or opening and may begin earlier.</p>
        <div><h3 className="font-extrabold text-[#35242c]">Unexplained physical shortages</h3><p className="mt-1 text-xs text-[#806d73]">Ranked by confirmed frozen Pula cost, then absolute quantity. These are manager-disposition records, not proof of theft or a cause.</p>{unexplainedShortages.length ? <div className="mt-2 divide-y divide-[#ecdfdc]">{unexplainedShortages.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><strong className="text-sm text-[#35242c]">{row.item_name} · lot {row.lot_code || '—'}</strong><p className="mt-1 text-xs text-[#806d73]">{row.business_date} · recorded {row.expected_quantity} {row.unit}, counted {row.counted_quantity} {row.unit}, variance {row.variance_quantity} {row.unit} · {row.reason}</p></div><strong className="text-sm text-[#8b3027]">{row.cost_complete ? `${currency} ${row.variance_value} frozen cost` : 'Frozen cost unavailable'}</strong></div>)}</div> : <p className="mt-2 text-sm text-[#806d73]">No verified unexplained negative count variances in this date range.</p>}</div>
        <div><h3 className="font-extrabold text-[#35242c]">Count and movement history</h3>{lossEvidence.countRows.length ? <div className="mt-2 space-y-2">{lossEvidence.countRows.map((row) => <details key={row.id} className="rounded-xl border border-[#eadedb] bg-white p-3"><summary className="cursor-pointer list-none"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-extrabold text-[#35242c]">{row.item_name} · lot {row.lot_code || '—'} · {row.business_date}</span><span className="text-xs font-bold text-[#5d464e]">{row.variance_quantity} {row.unit}{row.cost_complete ? ` · ${currency} ${row.variance_value}` : ' · cost unavailable'} · {row.disposition_code}</span></div></summary><div className="mt-3 border-t border-[#ecdfdc] pt-3 text-xs text-[#5d464e]"><p>Expected {row.expected_quantity} {row.unit}; counted {row.counted_quantity} {row.unit}. Reason: {row.reason}</p><p className="mt-1">Counted by {row.counted_by_name || row.counted_by}; different manager approval: {row.approved_by_name || row.approved_by}. Frozen unit cost: {row.cost_complete ? `${currency} ${row.unit_cost}/${row.unit}` : 'unavailable'}.</p>{row.counted_bottles !== null && <p className="mt-1">Physical entry: {row.counted_bottles} whole bottles + {row.counted_pours} measured pours; conversion snapshot v{row.conversion_version} ({row.base_per_bottle_snapshot} {row.unit} per bottle, {row.base_per_pour_snapshot} {row.unit} per pour).</p>}<h4 className="mt-3 font-extrabold">Committed movements since the previous count or lot opening</h4>{row.movement_breakdown.length ? <ul className="mt-1 space-y-2">{row.movement_breakdown.map((movement, index) => <li key={`${movement.operation_id}:${movement.event_kind}:${movement.event_lot_id || index}`} className="rounded-lg bg-[#fbf6f2] p-2"><p><strong>{movement.movement_class}</strong> · {movement.quantity} {row.unit} · {movement.frozen_cost === null ? 'frozen cost unavailable' : `${currency} ${movement.frozen_cost} frozen cost`} · {movement.event_kind}{movement.event_lot_code ? ` · lot ${movement.event_lot_code}` : ''}</p>{movement.receipt_number && <p>Receipt {movement.receipt_number}</p>}{movement.sale_lines.length > 0 && <p>Sale lines: {movement.sale_lines.map((line) => `${line.name} × ${line.quantity}${line.gross_discount ? ` (discount ${currency} ${line.gross_discount})` : ''}`).join('; ')}</p>}{movement.comp && <p>Comp: {movement.comp.reason} · menu value discount {currency} {movement.comp.menu_value_discount} · approved by {movement.comp.approved_by_name} · tax removed to zero due.</p>}{movement.reason && <p>Recorded reason: {movement.reason}</p>}</li>)}</ul> : <p className="mt-1 text-[#806d73]">No committed lot movements in the verified interval.</p>}</div></details>)}</div> : <p className="mt-2 text-sm text-[#806d73]">No liquor count records in this verified date range.</p>}</div>
        <div><h3 className="font-extrabold text-[#35242c]">Sales versus frozen recipe expectation</h3>{recipeLossRows.length ? <div className="mt-2 divide-y divide-[#ecdfdc]">{recipeLossRows.map((row) => <div key={row.product_id} className="py-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><strong className="text-sm text-[#35242c]">{row.inventory_item_name}</strong><p className="mt-1 text-xs text-[#806d73]">Recipes: {row.linked_recipes.length ? row.linked_recipes.map((recipe) => recipe.recipe_name).join(', ') : 'no linked frozen recipe'} · severity: {row.severity}</p></div><strong className="text-xs text-[#5d464e]">{row.cost_complete ? `${currency} ${row.variance_value} frozen variance` : 'Frozen cost unavailable'}</strong></div><p className="mt-1 text-xs text-[#5d464e]">{row.theoretical_quantity === null ? 'No verified theoretical amount' : `Theoretical ${row.theoretical_quantity}`} · actual sold {row.actual_quantity} {row.unit} · quantity variance {row.variance_quantity} {row.unit} · basis: sale-time recipe snapshot.</p></div>)}</div> : <p className="mt-2 text-sm text-[#806d73]">No frozen recipe sales rows in this verified date range.</p>}</div>
        <div><h3 className="font-extrabold text-[#35242c]">Recorded preparation waste</h3>{lossEvidence.preparationLosses.length ? <div className="mt-2 divide-y divide-[#ecdfdc]">{lossEvidence.preparationLosses.map((row, index) => <div key={`${row.business_date}:${row.item_names}:${index}`} className="py-2 text-sm text-[#5d464e]"><strong>{row.business_date} · {row.item_names}</strong><p className="mt-1 text-xs text-[#806d73]">{row.reason} · {row.cost_complete ? `${currency} ${row.preparation_loss_cost} frozen cost` : 'Frozen cost unavailable'}</p></div>)}</div> : <p className="mt-2 text-sm text-[#806d73]">No recorded preparation waste in this verified date range.</p>}</div>
      </div>}
    </section>}
    {editingConversion && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4"><form onSubmit={saveConversion} role="dialog" aria-modal="true" aria-labelledby="liquor-conversion-title" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><h2 id="liquor-conversion-title" className="text-xl font-black text-[#35242c]">Bottle and measured-pour factors</h2><p className="mt-1 text-sm text-[#806d73]">{editingConversion.product_name} · stock unit {editingConversion.base_unit}. Enter measurements confirmed from this product’s packaging and your measured service pour.</p>{conversionError && <ErrorNotice className="mt-3 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2 text-sm font-semibold text-[#8b3027]">{conversionError}</ErrorNotice>}<div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e]">Base units per bottle<input required min="0.000001" step="0.000001" type="number" value={conversionForm.base_per_bottle} onChange={(event) => setConversionForm({ ...conversionForm, base_per_bottle: event.target.value })} className={INPUT}/></label><label className="text-sm font-bold text-[#5d464e]">Whole bottles per case<input required min="1" step="1" type="number" value={conversionForm.bottles_per_case} onChange={(event) => setConversionForm({ ...conversionForm, bottles_per_case: event.target.value })} className={INPUT}/></label><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Base units per measured pour<input required min="0.000001" step="0.000001" type="number" value={conversionForm.base_per_pour} onChange={(event) => setConversionForm({ ...conversionForm, base_per_pour: event.target.value })} className={INPUT}/><small className="mt-1 block font-normal text-[#806d73]">The pour must divide into the bottle size using the saved six-decimal stock precision.</small></label></div><label className="mt-3 block text-sm font-bold text-[#5d464e]">Reason for setting or changing the factors<textarea required minLength={8} maxLength={500} value={conversionForm.reason} onChange={(event) => setConversionForm({ ...conversionForm, reason: event.target.value })} className={`${INPUT} min-h-20 resize-y`}/></label><label className="mt-3 block text-sm font-bold text-[#5d464e]">Different manager’s PIN<input required inputMode="numeric" type="password" autoComplete="off" value={conversionForm.manager_pin} onChange={(event) => setConversionForm({ ...conversionForm, manager_pin: event.target.value })} className={INPUT}/><small className="mt-1 block font-normal text-[#806d73]">Sent only to the local authority for independent approval; never saved with the conversion.</small></label><p className="mt-3 rounded-lg bg-[#fff3df] p-3 text-xs text-[#794017]">This applies to future case receipts. Existing lots keep their exact saved conversion until their stock is reconciled; this form does not relabel history.</p><div className="mt-5 flex gap-2"><button type="button" disabled={saving} onClick={() => setEditingConversion(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving || protectedRecoveryState !== 'verified'} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Saving…' : 'Request manager approval'}</button></div></form></div>}
    {receivingCase && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4"><form onSubmit={saveCaseReceipt} role="dialog" aria-modal="true" aria-labelledby="case-receipt-title" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><h2 id="case-receipt-title" className="text-xl font-black text-[#35242c]">Receive whole cases</h2><p className="mt-1 text-sm text-[#806d73]">{receivingCase.product_name} · {receivingCase.bottles_per_case} bottles per case · {receivingCase.base_per_bottle} {receivingCase.base_unit} per bottle · {receivingCase.base_per_pour} {receivingCase.base_unit} per measured pour.</p>{caseError && <ErrorNotice className="mt-3 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2 text-sm font-semibold text-[#8b3027]">{caseError}</ErrorNotice>}<label className="mt-4 block text-sm font-bold text-[#5d464e]">Whole cases received<input required min="1" step="1" type="number" value={caseForm.case_quantity} onChange={(event) => setCaseForm({ ...caseForm, case_quantity: event.target.value })} className={INPUT}/></label><label className="mt-3 block text-sm font-bold text-[#5d464e]">Total cost per case ({currency})<input required min="0" step="0.01" type="number" value={caseForm.case_unit_cost} onChange={(event) => setCaseForm({ ...caseForm, case_unit_cost: event.target.value })} className={INPUT}/></label><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e]">Supplier reference<input maxLength={160} value={caseForm.supplier_reference} onChange={(event) => setCaseForm({ ...caseForm, supplier_reference: event.target.value })} className={INPUT}/></label><label className="text-sm font-bold text-[#5d464e]">Lot / batch code<input maxLength={80} value={caseForm.lot_code} onChange={(event) => setCaseForm({ ...caseForm, lot_code: event.target.value })} className={INPUT}/></label><label className="text-sm font-bold text-[#5d464e] sm:col-span-2">Expiry date<input type="date" value={caseForm.expires_on} onChange={(event) => setCaseForm({ ...caseForm, expires_on: event.target.value })} className={INPUT}/></label></div><label className="mt-3 block text-sm font-bold text-[#5d464e]">Receipt reason<textarea required minLength={3} maxLength={500} value={caseForm.reason} onChange={(event) => setCaseForm({ ...caseForm, reason: event.target.value })} className={`${INPUT} min-h-20 resize-y`} placeholder="Supplier delivery, invoice or receiving note"/></label><p className="mt-3 rounded-lg bg-[#fff3df] p-3 text-xs text-[#794017]">The local authority adds exact bottles, base stock and equivalent pours to a new lot, freezes the case cost and preserves the selected conversion version.</p><div className="mt-5 flex gap-2"><button type="button" disabled={saving} onClick={() => setReceivingCase(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving || protectedRecoveryState !== 'verified'} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Recording…' : 'Record case receipt'}</button></div></form></div>}
    {countingLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setCountingLot(null) }}><form onSubmit={saveBlindCount} role="dialog" aria-modal="true" aria-labelledby="blind-count-title" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Blind stock count</p><h2 id="blind-count-title" className="mt-1 text-xl font-black text-[#35242c]">Count {countingLot.inventory_item_name || 'stock lot'}</h2><p className="mt-1 text-sm text-[#806d73]">Lot {countingLot.lot_code || String(countingLot.lot_id || '').slice(0, 8)}. The expected quantity is intentionally hidden.</p></div><button type="button" disabled={saving} aria-label="Close blind count" onClick={() => setCountingLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div>
      {countError && <ErrorNotice className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2.5 text-sm font-semibold text-[#8b3027]">{countError}</ErrorNotice>}
      {countingLot.count_uses_bottles ? <div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="text-sm font-bold text-[#5d464e]">Whole bottles<input required min="0" step="1" type="number" value={countForm.bottles} onChange={(event) => setCountForm({ ...countForm, bottles: event.target.value })} className={INPUT}/></label><label className="text-sm font-bold text-[#5d464e]">Measured pours<input required min="0" step="0.000001" type="number" value={countForm.pours} onChange={(event) => setCountForm({ ...countForm, pours: event.target.value })} className={INPUT}/><small className="mt-1 block font-normal text-[#806d73]">Uses this lot’s saved bottle/pour conversion.</small></label></div> : <label className="mt-5 block text-sm font-bold text-[#5d464e]">Physical quantity ({countingLot.unit || 'saved stock unit'})<input required min="0" step="0.000001" type="number" value={countForm.quantity} onChange={(event) => setCountForm({ ...countForm, quantity: event.target.value })} className={INPUT}/></label>}
 <label className="mt-4 block text-sm font-bold text-[#5d464e]">Manager disposition<select value={countForm.disposition_code} onChange={(event) => setCountForm({ ...countForm, disposition_code: event.target.value })} className={INPUT}><option value="unexplained">Unexplained variance</option><option value="waste">Waste</option><option value="comp">{localAuthority ? 'Comp-related shortage (not linked to a sale)' : 'Comp'}</option></select></label>
 {localAuthority && <p className="mt-2 text-xs font-normal text-[#806d73]">A comp sale recorded in Sell already has its own stock movement. Use this only to explain an unmatched physical shortage; it does not create or prove a sale.</p>}
      <label className="mt-4 block text-sm font-bold text-[#5d464e]">Reason<textarea required maxLength={500} value={countForm.reason} onChange={(event) => setCountForm({ ...countForm, reason: event.target.value })} className={`${INPUT} min-h-20 resize-y`} placeholder="Describe the count evidence or disposition"/></label>
      <label className="mt-4 block text-sm font-bold text-[#5d464e]">Different manager’s PIN<input required={!countingLot.savedIntent?.payload?.approval_id} inputMode="numeric" type="password" autoComplete="off" value={countForm.manager_pin} onChange={(event) => setCountForm({ ...countForm, manager_pin: event.target.value })} className={INPUT}/><small className="mt-1 block font-normal text-[#806d73]">{countingLot.savedIntent?.payload?.approval_id ? 'The exact saved count already has an approval; the PIN is not needed for this retry.' : 'The PIN is sent only to the local authority for approval and is never saved with the count.'}</small></label>
      <p className="mt-4 rounded-xl border border-[#efd09e] bg-[#fff3df] p-3 text-xs text-[#794017]">The local authority checks the product, stock, lot and conversion versions, applies the variance to the stock and lot ledgers, and records the manager’s disposition. If the reply is lost, retry the saved count before creating another one.</p>
      <div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setCountingLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Posting count…' : countingLot.savedIntent ? 'Resolve saved count' : 'Request approval & post'}</button></div></form></div>}
    {editingLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setEditingLot(null) }}><form onSubmit={saveExpiryEdit} role="dialog" aria-modal="true" aria-labelledby="expiry-correction-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a06f5c]">Audited correction</p><h2 id="expiry-correction-title" className="mt-1 text-xl font-black text-[#35242c]">Correct expiry date</h2><p className="mt-1 text-sm text-[#806d73]">{editingLot.inventory_item_name || editingLot.item_name || 'Inventory item'} · lot {editingLot.lot_code}</p></div><button type="button" disabled={saving} aria-label="Close expiry correction" onClick={() => setEditingLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div><label className="mt-5 block text-sm font-bold text-[#5d464e]">Correct expiry date<input required type="date" value={expiryForm.expires_on} onChange={(event) => setExpiryForm({ ...expiryForm, expires_on: event.target.value })} className={INPUT}/></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Reason for correction<textarea required value={expiryForm.reason} onChange={(event) => setExpiryForm({ ...expiryForm, reason: event.target.value })} className={`${INPUT} min-h-24 resize-y`} placeholder="For example: supplier label was read incorrectly on receipt"/></label><p className="mt-3 text-xs font-semibold text-[#806d73]">This changes only the expiry record. It never changes on-hand stock, and the old/new dates plus reason are kept in the audit trail.</p><div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setEditingLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving} className="flex-1 rounded-xl bg-[#e8994e] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-50">{saving ? 'Saving…' : 'Save correction'}</button></div></form></div>}
    {writingOffLot && <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#241920]/65 p-4" onMouseDown={(event) => { if (!saving && event.target === event.currentTarget) setWritingOffLot(null) }}><form onSubmit={saveWriteOff} role="dialog" aria-modal="true" aria-labelledby="expired-writeoff-title" className="w-full max-w-md rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#a34d3c]">Irreversible stock action</p><h2 id="expired-writeoff-title" className="mt-1 text-xl font-black text-[#35242c]">Write off expired lot</h2><p className="mt-1 text-sm text-[#806d73]">{writingOffLot.inventory_item_name || writingOffLot.item_name || 'Inventory item'} · lot {writingOffLot.lot_code}</p></div><button type="button" disabled={saving} aria-label="Close expired lot write-off" onClick={() => setWritingOffLot(null)} className="grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] disabled:opacity-50"><X size={18}/></button></div><div className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] p-3 text-sm text-[#8b3027]"><strong>Recorded lot remaining: {writingOffLot.remaining_quantity ?? 0}</strong><p className="mt-1">Confirm the physical expired quantity. This reduces on-hand stock and creates a movement ledger entry.</p></div>{writeOffError && <ErrorNotice className="mt-4 rounded-xl border border-[#efb7aa] bg-[#fff0ed] px-3 py-2.5 text-sm font-semibold text-[#8b3027]">{writeOffError}</ErrorNotice>}<label className="mt-4 block text-sm font-bold text-[#5d464e]">Physical expired quantity<input min="0.01" max={writingOffLot.remaining_quantity ?? undefined} step="0.01" type="number" value={writeOffForm.quantity} onChange={(event) => { setWriteOffForm({ ...writeOffForm, quantity: event.target.value }); setWriteOffError('') }} className={INPUT}/></label><label className="mt-4 block text-sm font-bold text-[#5d464e]">Write-off reason<textarea value={writeOffForm.reason} onChange={(event) => { setWriteOffForm({ ...writeOffForm, reason: event.target.value }); setWriteOffError('') }} className={`${INPUT} min-h-24 resize-y`} placeholder="For example: expired during morning stock check"/></label><div className="mt-6 flex gap-3"><button type="button" disabled={saving} onClick={() => setWritingOffLot(null)} className="flex-1 rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50">Cancel</button><button disabled={saving} className="flex-1 rounded-xl bg-[#b94d3d] px-4 py-2.5 text-sm font-extrabold text-white disabled:opacity-50">{saving ? 'Writing off…' : 'Confirm write-off'}</button></div></form></div>}
  </div>
}
