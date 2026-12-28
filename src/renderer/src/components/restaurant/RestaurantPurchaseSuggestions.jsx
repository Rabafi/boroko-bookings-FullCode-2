// @ts-check
import { useMemo, useEffect, useState, useRef } from 'react'
import { AlertTriangle, Package, RefreshCw, ShoppingCart, Truck } from 'lucide-react'
import { useNavigate } from 'react-router'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { createBarLocalRestaurantStockApi } from './barLocalRestaurantStockApi'
import { createBarLocalPurchasingApi } from './barLocalPurchasingApi'
import { formatCents, lineEstimateCents, stockMicros, stockQuantityFromMicros } from './purchaseSuggestionClassifier.js'
import { computeReplenishmentPlan } from './replenishmentPlan.js'
import { recordedDemandEvidence } from './stockPlanningReview.js'
import SupplierLeadTimeEvidence from './SupplierLeadTimeEvidence.jsx'
import LocalPreferredSupplierReview from './LocalPreferredSupplierReview.jsx'
import { preferredSupplierReviewPayload } from './preferredSupplierReview.js'
import { buildReviewedReplenishmentDraft } from './reviewedReplenishmentDraft.js'
import LocalReplenishmentReview from './LocalReplenishmentReview.jsx'

/**
 * Purchase suggestions (W04). Selection is by scoped product ID (never
 * result-array index), kept per supplier across group switches and
 * remapped on refresh: rows that moved, were removed, changed revision or
 * became unselectable drop out with a visible count. At-threshold watch
 * rows and supplier/cost/version problem rows are shown with remedies but
 * can never enter an order; totals are exact integer cents.
 */
export default function RestaurantPurchaseSuggestions() {
  const navigate = useNavigate()
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const canManageLocal = canAccessCapability(access, 'inventory.manage')
  const localAuthority = settings?.authority_mode === 'bar_local'
  const localScopeKey = localAuthority ? [settings?.authority_id || '', settings?.authority_epoch || '', settings?.id || settings?.lodge_id || '', settings?.outlet_id || '', settings?.device_id || '', user?.id || '', user?.role || '', canManageLocal, access?.entitlement?.local_entitlement_version ?? '', access?.entitlement?.enterprise_addons?.includes?.('bar_stock_purchasing_pro') === true].join(':') : 'cloud'
  const currentScopeKey = useRef(localScopeKey)
  currentScopeKey.current = localScopeKey
  const loadSequence = useRef(0)
  const planningSequence = useRef(0)
  const submitting = useRef(false)
  const localScope = useMemo(() => ({ businessId: String(settings?.id || settings?.lodge_id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(user?.id || '') }), [settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id])
  const localStockApi = useMemo(() => { if (!localAuthority) return null; try { return createBarLocalRestaurantStockApi(window.api?.barLocal, localScope).inventory } catch (error) { return { error } } }, [localAuthority, localScope])
  const localPurchasingApi = useMemo(() => { if (!localAuthority) return null; try { return createBarLocalPurchasingApi(window.api?.barLocal, localScope) } catch (error) { return { error } } }, [localAuthority, localScope])
  const currency = settings?.currency || 'P'
  const [suggestions, setSuggestions] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [loading, setLoading] = useState(true)
  // Product-ID selection (never array index). Kept across supplier-group
  // switches; creating an order still requires exactly one supplier.
  const [selectedIds, setSelectedIds] = useState(/** @type {string[]} */ ([]))
  const selectionMetaRef = useRef(new Map())
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState('info')
  const [saving, setSaving] = useState(false)
  const [readState, setReadState] = useState(localAuthority ? 'loading' : 'not_applicable')
  const [managerPin, setManagerPin] = useState('')
  const [pendingOperation, setPendingOperation] = useState(null)
  const [supplierReview, setSupplierReview] = useState(null)
  const [suggestionWatermark, setSuggestionWatermark] = useState(null)
  // Replenishment planner (W11): verified quantities snapshot + deliberate
  // per-product target/pack inputs. A planner inclusion feeds the W04
  // order with the planned quantity through the same bound contract.
  const [replenishment, setReplenishment] = useState(null)
  const [replenishmentError, setReplenishmentError] = useState('')
  const [planningBalances, setPlanningBalances] = useState(null)
  const [horizonDays, setHorizonDays] = useState('14')
  const [planTargets, setPlanTargets] = useState({})
  const [planPacks, setPlanPacks] = useState({})
  const [plannerQty, setPlannerQty] = useState({})
  const [draftReview, setDraftReview] = useState(null)

  /** @param {any} row */
  const rowKind = (row) => row?.kind || 'orderable'
  /** @param {any} row */
  const rowProblems = (row) => (Array.isArray(row?.problems) ? row.problems : [])
  /** @param {any} row */
  const rowSelectable = (row) => {
    if (typeof row?.selectable === 'boolean') return row.selectable
    // Cloud rows predate the classifier: apply the same safety defaults.
    return Boolean(row?.supplier_id) && Number(row?.suggested_quantity) > 0 && row?.last_unit_cost != null
  }
  /** @param {any} row */
  const revisionKey = (row) => [row?.last_unit_cost ?? '', row?.suggested_quantity ?? '', row?.supplier_id ?? '', row?.product_version ?? '', row?.supplier_item_version ?? ''].join('|')

  const loadSuggestions = async ({ preserveMessage = false, resetSelection = false } = {}) => {
    const sequence = ++loadSequence.current
    const requestedScope = localScopeKey
    const isCurrent = () => sequence === loadSequence.current && requestedScope === currentScopeKey.current
    setLoading(true); if (!preserveMessage) setMessage('')
    try {
      let nextSuggestions
      let nextSuppliers
      let nextWatermark = null
      if (localAuthority) {
        setReadState('loading')
        if (!localStockApi || localStockApi.error) throw localStockApi?.error || new Error('The authenticated local stock scope is unavailable.')
        if (!localPurchasingApi || localPurchasingApi.error) throw localPurchasingApi?.error || new Error('The local purchasing recovery route is unavailable.')
        const snapshot = await localStockApi.getPurchaseSuggestionsSnapshot()
        if (!isCurrent()) return
        if (snapshot?.complete !== true || !Array.isArray(snapshot.suggestions) || !Array.isArray(snapshot.suppliers)) throw new Error('The local suggestion snapshot is incomplete. Refresh before relying on the reorder list.')
        nextSuggestions = snapshot.suggestions; nextSuppliers = snapshot.suppliers
        nextWatermark = snapshot.snapshot_watermark
        setPendingOperation(localPurchasingApi.pending(window.localStorage))
        setReadState('verified')
      } else {
        setReadState('not_applicable')
        const [suggestionData, supplierData] = await Promise.all([
          window.api.pos.getLowStockPurchaseSuggestions(),
          window.api.pos.getSuppliers()
        ])
        if (!isCurrent()) return
        nextSuggestions = Array.isArray(suggestionData) ? suggestionData : []
        nextSuppliers = Array.isArray(supplierData) ? supplierData : []
      }
      // Remap ID selection onto the fresh snapshot: drop rows that were
      // removed, moved supplier, changed revision, or became unselectable.
      const freshById = new Map(nextSuggestions.map((row) => [String(row.inventory_item_id), row]))
      const kept = []
      let dropped = 0
      for (const id of resetSelection ? [] : selectedIds) {
        // Planned quantities depend on more than the reorder row revision.
        if (Object.hasOwn(plannerQty, id)) { dropped += 1; continue }
        const fresh = freshById.get(id)
        const meta = selectionMetaRef.current.get(id)
        if (!fresh || !rowSelectable(fresh) || (meta !== undefined && meta !== revisionKey(fresh))) { dropped += 1; continue }
        kept.push(id)
      }
      setSuggestions(nextSuggestions); setSuppliers(nextSuppliers); setSelectedIds(kept)
      setSuggestionWatermark(nextWatermark); setPlannerQty({})
      if (dropped > 0 && !preserveMessage) {
        setMessageTone('info')
        setMessage(`${dropped} previous selection${dropped === 1 ? '' : 's'} changed or disappeared after refresh and ${dropped === 1 ? 'was' : 'were'} removed. Review the list before ordering.`)
      }
    }
    catch (err) { if (!isCurrent()) return; if (localAuthority) { setReadState('unavailable'); setSuggestions([]); setSuppliers([]); setSelectedIds([]); setPlannerQty({}); setSuggestionWatermark(null); try { setPendingOperation(localPurchasingApi?.pending(window.localStorage) || null) } catch {} }; setMessageTone('error'); setMessage(err?.message || 'Could not load purchase suggestions.') } finally { if (isCurrent()) setLoading(false) }
  }
  useEffect(() => {
    setSelectedIds([]); setPlannerQty({}); setPlanTargets({}); setPlanPacks({}); setManagerPin('')
    setSupplierReview(null)
    setSuggestionWatermark(null); selectionMetaRef.current.clear()
    void loadSuggestions({ resetSelection: true })
    return () => { loadSequence.current += 1 }
  }, [localScopeKey])

  const loadReplenishment = async (horizon) => {
    if (!localAuthority || !localStockApi || localStockApi.error) return
    const requestedScope = localScopeKey
    const sequence = ++planningSequence.current
    const isCurrent = () => requestedScope === currentScopeKey.current && sequence === planningSequence.current
    const plannedIds = Object.keys(plannerQty)
    if (plannedIds.length) {
      setSelectedIds((ids) => ids.filter((id) => !plannedIds.includes(id)))
      setPlannerQty({}); setMessageTone('info'); setMessage('Planned selections were cleared. Review the refreshed quantities before ordering.')
    }
    setReplenishment(null); setPlanningBalances(null); setReplenishmentError('')
    try {
      const snapshot = await localStockApi.getReplenishmentSnapshot(horizon)
      const balances = await localStockApi.getPlanningBalances(snapshot)
      if (!isCurrent()) return
      setReplenishment(snapshot)
      setPlanningBalances(balances)
      setReplenishmentError('')
    } catch (err) {
      if (!isCurrent()) return
      setReplenishment(null)
      setReplenishmentError(err?.message || 'The replenishment snapshot could not be verified.')
    }
  }
  useEffect(() => {
    void loadReplenishment(14)
    return () => { planningSequence.current += 1 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localScopeKey])

  const refreshAll = () => {
    void loadSuggestions()
    if (localAuthority) void loadReplenishment(Number(horizonDays) || 14)
  }

  const watchRows = useMemo(() => suggestions.filter((row) => rowKind(row) === 'watch'), [suggestions])
  const actionableRows = useMemo(() => suggestions.filter((row) => rowKind(row) !== 'watch'), [suggestions])
  const grouped = useMemo(() => actionableRows.reduce((acc, suggestion) => { const key = suggestion.supplier_name || 'No preferred supplier'; (acc[key] ||= []).push(suggestion); return acc }, {}), [actionableRows])
  const byId = useMemo(() => new Map(suggestions.map((row) => [String(row.inventory_item_id), row])), [suggestions])
  const selectedRows = selectedIds.map((id) => byId.get(id)).filter((row) => row && rowSelectable(row))
  const selectedSupplierIds = [...new Set(selectedRows.map((row) => row.supplier_id).filter(Boolean))]
  const selectedSupplierId = selectedSupplierIds.length === 1 ? selectedSupplierIds[0] : null
  const hasPlannedSelections = localAuthority && selectedRows.some(row => Object.hasOwn(plannerQty, String(row.inventory_item_id)))
  const reviewSelection = JSON.stringify([localScopeKey, selectedIds, plannerQty, planTargets, planPacks,
    suggestionWatermark, replenishment?.snapshot_watermark, replenishment?.businessDate])
  const reviewSelectionRef = useRef(reviewSelection)
  reviewSelectionRef.current = reviewSelection
  useEffect(() => { setDraftReview(null) }, [reviewSelection])
  const estimate = useMemo(() => {
    let cents = 0
    let missingCosts = 0
    for (const row of selectedRows) {
      const qtyMicros = stockMicros(plannerQty[String(row.inventory_item_id)] ?? String(row.suggested_quantity ?? ''))
      const lineCents = qtyMicros === null ? null : lineEstimateCents(qtyMicros, row.last_unit_cost ?? null)
      if (lineCents === null) missingCosts += 1
      else cents += lineCents
    }
    return { cents, missingCosts }
  }, [selectedRows, plannerQty])

  /** @param {any} row */
  const toggle = (row) => {
    if (!rowSelectable(row)) return
    const id = String(row.inventory_item_id)
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((item) => item !== id))
      selectionMetaRef.current.delete(id)
      setPlannerQty((current) => { const next = { ...current }; delete next[id]; return next })
      return
    }
    selectionMetaRef.current.set(id, revisionKey(row))
    setSelectedIds([...selectedIds, id])
  }
  /** @param {any[]} rows */
  const selectGroup = (rows) => {
    const additions = rows.filter((row) => rowSelectable(row) && !selectedIds.includes(String(row.inventory_item_id)))
    for (const row of additions) selectionMetaRef.current.set(String(row.inventory_item_id), revisionKey(row))
    setSelectedIds([...selectedIds, ...additions.map((row) => String(row.inventory_item_id))])
  }
  const assignSupplier = async (row, supplierId) => {
    if (!supplierId) return
    if (localAuthority) {
      const supplier = suppliers.find(item => item.id === supplierId)
      if (!canManageLocal || readState !== 'verified' || pendingOperation || saving || !supplier?.is_active
        || !Number.isSafeInteger(supplier.version) || !Number.isSafeInteger(row.product_version)
        || !Number.isSafeInteger(suggestionWatermark)) {
        setMessageTone('error'); setMessage('Verified stock management access and an active supplier are required. Refresh before assigning a supplier.'); return
      }
      setSupplierReview({ scopeKey: localScopeKey, watermark: suggestionWatermark, productId: String(row.inventory_item_id),
        productVersion: row.product_version, preferenceVersion: row.supplier_item_version ?? null,
        supplierId, supplierVersion: supplier.version })
      return
    }
    const scopeAtStart = localScopeKey
    setSaving(true); setMessage('')
    try {
      const result = localAuthority
        ? await localPurchasingApi.setPreferredSupplier(window.localStorage, {
          product_id: row.inventory_item_id, supplier_id: supplierId, expected_product_version: row.product_version,
          expected_supplier_version: suppliers.find((supplier) => supplier.id === supplierId)?.version,
          expected_version: row.supplier_item_version ?? null, unit_cost: row.last_unit_cost
        })
        : await window.api.pos.setPreferredSupplierForInventoryItem(row.inventory_item_id, supplierId, row.last_unit_cost || null)
      if (localAuthority && result?.outcome !== 'committed_local') throw new Error('The local Bar did not confirm the preferred-supplier change.')
      if (result?.success === false) throw new Error(result.error || 'Could not set the preferred supplier.')
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return
      setMessageTone('success'); setMessage(`Preferred supplier saved for ${row.inventory_item_name || 'this stock item'}. You can now create its purchase order.`)
      await loadSuggestions({ preserveMessage: true })
    } catch (err) {
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return
      if (localAuthority) { try { setPendingOperation(localPurchasingApi?.pending(window.localStorage) || null) } catch {} }
      setMessageTone('error'); setMessage(err?.message || 'Could not set the preferred supplier.')
    } finally { setSaving(false) }
  }
  const confirmPreferredSupplier = async (cost) => {
    if (submitting.current || !supplierReview || !localPurchasingApi || localPurchasingApi.error) return
    const scopeAtStart = localScopeKey
    try {
      const row = suggestions.find(item => String(item.inventory_item_id) === supplierReview.productId)
      const supplier = suppliers.find(item => item.id === supplierReview.supplierId)
      const payload = preferredSupplierReviewPayload({ draft: supplierReview, row, supplier, scopeKey: localScopeKey,
        watermark: suggestionWatermark, cost, canManage: canManageLocal && readState === 'verified' && !pendingOperation })
      submitting.current = true; setSaving(true); setMessage('')
      const result = await localPurchasingApi.setPreferredSupplier(window.localStorage, payload)
      if (result?.outcome !== 'committed_local') throw new Error('The preferred supplier change was not confirmed locally.')
      if (scopeAtStart !== currentScopeKey.current) return
      setSupplierReview(null); setMessageTone('success'); setMessage('Preferred supplier and confirmed unit cost saved.')
      await loadSuggestions({ preserveMessage: true })
    } catch (err) {
      if (scopeAtStart !== currentScopeKey.current) return
      try { setPendingOperation(localPurchasingApi.pending(window.localStorage)) } catch { /* Keep the error visible. */ }
      setSupplierReview(null); setMessageTone('error'); setMessage(err?.message || 'The preferred supplier change could not be confirmed.')
    } finally { submitting.current = false; setSaving(false) }
  }
  const convertToPo = async () => {
    if (submitting.current) return
    if (hasPlannedSelections) {
      setMessageTone('error'); setMessage('Planned quantities require draft review. They cannot create an approved purchase order here.'); return
    }
    if (!selectedRows.length) { setMessageTone('error'); setMessage('Select suggestions with one preferred supplier before creating a purchase order.'); return }
    if (selectedSupplierIds.length !== 1) { setMessageTone('error'); setMessage('Selections span more than one supplier. Keep one supplier selected (the others stay saved) and create that order first.'); return }
    const scopeAtStart = localScopeKey
    submitting.current = true
    setSaving(true); setMessage('')
    try {
      if (localAuthority) {
        if (selectedRows.some((row) => Object.hasOwn(plannerQty, String(row.inventory_item_id)))) {
          if (!replenishment || !planningBalances || suggestionWatermark !== replenishment.snapshot_watermark) {
            throw new Error('The planned quantities are no longer verified. Refresh and review the selections.')
          }
          const freshPlan = await localStockApi.getReplenishmentSnapshot(replenishment.horizonDays)
          if (scopeAtStart !== currentScopeKey.current || freshPlan.snapshot_watermark !== replenishment.snapshot_watermark
            || freshPlan.businessDate !== replenishment.businessDate) {
            throw new Error('Stock changed after planning. Refresh and review the quantities before ordering.')
          }
          await localStockApi.getPlanningBalances(freshPlan)
          if (scopeAtStart !== currentScopeKey.current) throw new Error('The active Bar changed. Review the order in the current outlet.')
        }
        if (selectedRows.some((row) => row.last_unit_cost == null)) throw new Error('A selected item has no verified unit cost. Record its current cost in Stock before creating an order.')
        if (selectedRows.some((row) => { const q = stockMicros(plannerQty[String(row.inventory_item_id)] ?? String(row.suggested_quantity ?? '')); return q === null || q <= 0n })) throw new Error('A selected quantity is invalid. Refresh the suggestion list before creating an order.')
        const supplier = suppliers.find((row) => row.id === selectedSupplierId)
        if (!supplier?.is_active || !Number.isSafeInteger(supplier.version)) throw new Error('Refresh the active supplier version before creating this order.')
        const result = await localPurchasingApi.createPurchaseOrder(window.localStorage, {
          supplier_id: supplier.id, supplier_version: supplier.version, notes: 'Created from local purchase suggestions',
          items: selectedRows.map((row) => ({
            inventory_item_id: row.inventory_item_id, quantity: plannerQty[String(row.inventory_item_id)] ?? String(row.suggested_quantity), unit_cost: String(row.last_unit_cost),
            expected_product_version: row.product_version,
            ...(row.supplier_item_version != null ? { expected_supplier_item_version: row.supplier_item_version } : {}),
            expected_unit_cost: String(row.last_unit_cost)
          }))
        }, managerPin)
        if (result?.outcome !== 'committed_local') throw new Error('The local Bar did not confirm the exact approved purchase order.')
        setSelectedIds([]); selectionMetaRef.current.clear(); setManagerPin(''); setMessageTone('success'); setMessage('Manager-approved purchase order saved locally. Open Purchasing to review it and record goods when they arrive.')
      } else {
        const result = await window.api.pos.convertPurchaseSuggestionsToPo(selectedSupplierId, selectedRows, 'Auto-created from low-stock suggestions')
        if (result?.success === false) throw new Error(result.error || 'Could not create the purchase order.')
        setSelectedIds([]); selectionMetaRef.current.clear(); setMessageTone('success'); setMessage('Draft purchase order created. Review it in Purchasing before approval.')
      }
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return
      await loadSuggestions({ preserveMessage: true })
    }
    catch (err) { if (localAuthority && scopeAtStart !== currentScopeKey.current) return; if (localAuthority) { try { setPendingOperation(localPurchasingApi?.pending(window.localStorage) || null) } catch {} }; setMessageTone('error'); setMessage(err?.message || 'Could not create the purchase order.') }
    finally { submitting.current = false; setSaving(false) }
  }
  const reviewPlannedDraft = async () => {
    if (submitting.current || !localAuthority || !canManageLocal || readState !== 'verified'
      || pendingOperation || !localStockApi || localStockApi.error || !replenishment || !planningBalances) return
    if (!selectedRows.length || !selectedSupplierId || selectedRows.some(row => !Object.hasOwn(plannerQty, String(row.inventory_item_id)))) {
      setMessageTone('error'); setMessage('Select planned lines for one supplier. Review manual reorder lines separately.'); return
    }
    const scopeAtStart = localScopeKey
    const selectionAtStart = reviewSelectionRef.current
    const makeReview = (snapshot, balances, rows, supplierRows, watermark) => {
      const supplier = supplierRows.find(row => row.id === selectedSupplierId)
      const entries = selectedIds.map(id => ({
        planRow: snapshot.rows.find(row => String(row.product_id) === id),
        suggestionRow: rows.find(row => String(row.inventory_item_id) === id),
        balance: balances.get(id), targetText: planTargets[id], packText: planPacks[id],
        selectedQuantity: plannerQty[id]
      }))
      return buildReviewedReplenishmentDraft({ scopeKey: scopeAtStart, authorityId: settings?.authority_id,
        authorityEpoch: settings?.authority_epoch, snapshot, suggestionWatermark: watermark, supplier, entries })
    }
    submitting.current = true; setSaving(true); setMessage(''); setDraftReview(null)
    try {
      const original = makeReview(replenishment, planningBalances, suggestions, suppliers, suggestionWatermark)
      const [freshPlan, freshSuggestions] = await Promise.all([
        localStockApi.getReplenishmentSnapshot(replenishment.horizonDays),
        localStockApi.getPurchaseSuggestionsSnapshot()
      ])
      const freshBalances = await localStockApi.getPlanningBalances(freshPlan)
      if (scopeAtStart !== currentScopeKey.current || selectionAtStart !== reviewSelectionRef.current) return
      const fresh = makeReview(freshPlan, freshBalances, freshSuggestions.suggestions, freshSuggestions.suppliers, freshSuggestions.snapshot_watermark)
      if (JSON.stringify(original) !== JSON.stringify(fresh)) {
        throw new Error('Stock, supplier or planned quantities changed. Refresh and review the updated lines.')
      }
      setDraftReview(fresh)
    } catch (err) {
      if (scopeAtStart !== currentScopeKey.current) return
      setMessageTone('error'); setMessage(err?.message || 'The planned draft could not be verified. Refresh before reviewing.')
    } finally { submitting.current = false; setSaving(false) }
  }
  const retryPending = async () => {
    if (!pendingOperation || !localPurchasingApi) return
    const scopeAtStart = localScopeKey
    setSaving(true)
    try {
      const result = await localPurchasingApi.retry(window.localStorage)
      if (result?.outcome !== 'committed_local') throw new Error('The local Bar has not confirmed this saved operation. Keep it pending and retry again.')
      if (scopeAtStart !== currentScopeKey.current) return
      setPendingOperation(null); setMessageTone('success'); setMessage('The exact saved purchasing operation was confirmed locally.')
      await loadSuggestions({ preserveMessage: true })
    } catch (err) { if (scopeAtStart !== currentScopeKey.current) return; setMessageTone('error'); setMessage(err?.message || 'The saved operation remains unresolved.') }
    finally { setSaving(false) }
  }

  /** @param {any} row */
  const problemText = (row) => rowProblems(row).map((problem) => ({
    'missing-supplier': 'No preferred supplier — choose one below.',
    'inactive-supplier': 'Preferred supplier is inactive — choose an active supplier.',
    'version-conflict': 'Product changed since the supplier was linked — refresh, then re-check before ordering.',
    'missing-cost': 'Cost needed — record the unit cost in Stock, then refresh.',
    'missing-unit': 'Counted unit missing — fix this product in Stock.'
  }[problem] || problem)).join(' ')

  /** @param {any} planRow @param {any} suggestionRow */
  const planFor = (planRow, suggestionRow) => {
    const pid = String(planRow.product_id)
    const targetText = String(planTargets[pid] ?? '').trim()
    const packText = String(planPacks[pid] ?? '').trim()
    const balance = planningBalances?.get(pid)
    const targetMicros = targetText === '' ? null : stockMicros(targetText)
    const packMicros = packText === '' ? null : stockMicros(packText)
    const validInputs = targetMicros !== null && targetMicros >= 0n && packMicros !== null && packMicros > 0n
    const plan = computeReplenishmentPlan({
      onHandMicros: balance?.usable ?? 0n,
      targetMicros: balance && validInputs ? targetMicros : null,
      inboundConfirmedMicros: balance?.inbound ?? null,
      // The aggregate has no verified open-day calendar or stockout coverage.
      netDemandMicros: 0n, tradingDays: 0, positiveDemandDays: 0,
      packMicros
    })
    return { plan, pid, targetText, packText, balance }
  }

  const changePlanInput = (id, value, setter) => {
    setter((current) => ({ ...current, [id]: value }))
    if (Object.hasOwn(plannerQty, id)) {
      setSelectedIds((ids) => ids.filter((item) => item !== id))
      setPlannerQty((current) => { const next = { ...current }; delete next[id]; return next })
      selectionMetaRef.current.delete(id)
      setMessageTone('info'); setMessage('The planned quantity changed. Review and include the line again.')
    }
  }

  /** @param {any} planRow @param {any} suggestionRow @param {bigint} orderedMicros */
  const togglePlannerInclusion = (planRow, suggestionRow, orderedMicros) => {
    const id = String(planRow.product_id)
    if (Object.hasOwn(plannerQty, id)) {
      setSelectedIds(selectedIds.filter((item) => item !== id))
      selectionMetaRef.current.delete(id)
      setPlannerQty((current) => { const next = { ...current }; delete next[id]; return next })
      return
    }
    if (!suggestionRow || !rowSelectable(suggestionRow)) return
    selectionMetaRef.current.set(id, revisionKey(suggestionRow))
    setSelectedIds((ids) => ids.includes(id) ? ids : [...ids, id])
    setPlannerQty((current) => ({ ...current, [id]: stockQuantityFromMicros(orderedMicros) }))
  }

  const selectedCount = selectedRows.length
  return <div className="mx-auto max-w-7xl py-2">
    {localAuthority && supplierReview && <LocalPreferredSupplierReview key={`${supplierReview.productId}:${supplierReview.supplierId}`}
      productName={suggestions.find(item => String(item.inventory_item_id) === supplierReview.productId)?.inventory_item_name || 'Stock item'}
      supplierName={suppliers.find(item => item.id === supplierReview.supplierId)?.name || 'Supplier'}
      unit={suggestions.find(item => String(item.inventory_item_id) === supplierReview.productId)?.unit || ''}
      currency={currency} saving={saving} onCancel={() => setSupplierReview(null)} onConfirm={confirmPreferredSupplier} />}
    <section className="rounded-[22px] border border-[#49303a] bg-[linear-gradient(135deg,#30212a,#56323b)] p-5 text-white shadow-[0_12px_28px_rgba(58,33,44,.18)]"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-[11px] font-extrabold uppercase tracking-[.14em] text-white/60">Inventory control</p><h1 className="mt-1 text-2xl font-black">Purchase Suggestions</h1><p className="mt-1 text-sm text-white/70">Turn verified reorder risk into supplier-specific purchase orders.</p></div><div className="flex flex-wrap items-center gap-2">{localAuthority && selectedCount > 0 && !hasPlannedSelections && <label className="text-xs font-bold">Different manager’s PIN<input aria-label="Different manager approval PIN" autoComplete="off" type="password" inputMode="numeric" value={managerPin} onChange={(event)=>setManagerPin(event.target.value)} className="ml-2 rounded-lg border border-white/30 bg-white px-2 py-2 text-sm text-[#35242c]" /></label>}<button type="button" disabled={loading || saving} onClick={refreshAll} className="inline-flex items-center gap-1.5 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold disabled:opacity-50"><RefreshCw className={loading ? 'animate-spin' : ''} size={14}/> {loading ? 'Refreshing…' : 'Refresh'}</button>{selectedCount > 0 && !hasPlannedSelections && <button type="button" disabled={saving || (localAuthority && !managerPin) || (localAuthority && Boolean(pendingOperation))} onClick={convertToPo} className="inline-flex items-center gap-1.5 rounded-xl bg-[#e8994e] px-3 py-2.5 text-sm font-extrabold text-[#2a1c23] disabled:opacity-50"><ShoppingCart size={15}/> {saving ? 'Creating…' : localAuthority ? `Create approved PO · ${selectedCount}` : `Create PO · ${selectedCount} item${selectedCount === 1 ? '' : 's'}`}</button>}</div></div></section>
    {hasPlannedSelections && <div className="mt-4">
      <button type="button" disabled={saving || !canManageLocal || !!pendingOperation || readState !== 'verified'}
        onClick={() => void reviewPlannedDraft()} className="rounded-lg bg-[#e8994e] px-4 py-2 font-bold text-[#2a1c23] disabled:opacity-50">
        {saving ? 'Checking current evidence…' : 'Review planned quantities'}
      </button>
      <p className="mt-1 text-sm">Planned quantities open a review preview. Separate them from ordinary reorder selections.</p>
    </div>}
    {draftReview && <LocalReplenishmentReview review={draftReview} onClose={() => setDraftReview(null)} />}
    {message && <div role={messageTone === 'error' ? 'alert' : 'status'} className={`mt-4 rounded-xl border px-4 py-3 text-sm font-semibold ${messageTone === 'error' ? 'border-[#efb7aa] bg-[#fff0ed] text-[#8b3027]' : messageTone === 'success' ? 'border-[#a7d8bf] bg-[#eaf8f0] text-[#17613f]' : 'border-[#efd09e] bg-[#fff3df] text-[#794017]'}`}>{message}</div>}
    {pendingOperation && <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#efc58d] bg-[#fff5e5] px-4 py-3 text-sm text-[#754313]">A saved purchasing operation has an uncertain result ({pendingOperation.operation_id}). Retry that exact operation before creating another.<button type="button" disabled={saving} onClick={retryPending} className="rounded-lg bg-[#e8994e] px-3 py-2 font-extrabold text-[#2a1c23]">{saving ? 'Checking…' : 'Retry saved operation'}</button></div>}
    {loading ? <div className="py-20 text-center text-sm font-semibold text-[#806d73]">Reviewing reorder signals…</div> : localAuthority && readState !== 'verified' ? <div role="alert" className="mt-5 rounded-[22px] border border-[#efb7aa] bg-[#fff0ed] p-8 text-center text-sm font-semibold text-[#8b3027]">Local stock and supplier records are unavailable or unverified. Refresh before relying on totals or creating orders.</div> : !suggestions.length && !localAuthority ? <div className="mt-5 rounded-[22px] border border-[#decfd0] bg-[#fffaf7] p-12 text-center shadow-[0_12px_28px_rgba(65,38,48,.08)]"><Package className="mx-auto mb-3 text-[#c8784c]" size={38}/><p className="text-lg font-black text-[#35242c]">No purchase suggestions</p><p className="mt-2 text-sm text-[#806d73]">All tracked items are currently above their reorder points.</p></div> : <>
      {!suggestions.length && <p className="mt-5 rounded-xl bg-[#fffaf7] p-4 text-sm text-[#806d73]">No active tracked items are at or below their reorder points.</p>}
      <div className="mt-5 grid gap-3 sm:grid-cols-3">{[['Items to consider', actionableRows.length], ['Supplier groups', Object.keys(grouped).length], ['Selected estimate', `${formatCents(estimate.cents, currency)}${estimate.missingCosts ? ` (+${estimate.missingCosts} without cost)` : ''}`]].map(([label, value]) => <div key={label} className="rounded-2xl border border-[#decfd0] bg-[#fffaf7] p-4 shadow-[0_8px_18px_rgba(65,38,48,.06)]"><p className="text-[11px] font-extrabold uppercase tracking-[.1em] text-[#88727a]">{label}</p><strong className="mt-2 block text-2xl text-[#35242c]">{value}</strong></div>)}</div>
      <p className="mt-5 flex items-center gap-2 text-sm font-semibold text-[#765f67]"><AlertTriangle size={16} className="text-[#c8784c]"/> Select one supplier at a time. Ordinary reorder selections can create an approved purchase order. Planned selections open a read-only draft preview.</p>
      <div className="mt-4 space-y-4">{Object.entries(grouped).map(([supplier, rows]) => <section key={supplier} className="overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_10px_22px_rgba(65,38,48,.07)]"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eadedb] bg-[#f6eee9] px-5 py-4"><div><h2 className="font-black text-[#35242c]">{supplier}</h2><p className="text-xs text-[#806d73]">{rows.length} suggested item{rows.length === 1 ? '' : 's'}</p></div>{rows[0]?.supplier_id && <button type="button" onClick={() => selectGroup(rows)} className="rounded-lg border border-[#d9b59e] bg-white px-3 py-2 text-xs font-extrabold text-[#713f35]">Select this supplier</button>}</div>{!rows[0]?.supplier_id && <div className="flex gap-2 border-b border-[#f0d6b6] bg-[#fff3df] px-5 py-3 text-sm text-[#794017]"><Truck size={17} className="mt-0.5 shrink-0"/><span><strong>Supplier setup needed.</strong> Choose the supplier for each item below. Receiving future purchase orders will remember that choice automatically.</span></div>}<div className="divide-y divide-[#ecdfdc]">{rows.map((row) => { const checked = selectedIds.includes(String(row.inventory_item_id)); const selectable = rowSelectable(row); const problems = rowProblems(row); const qtyMicros = stockMicros(String(row.suggested_quantity ?? '')); const lineCents = qtyMicros === null ? null : lineEstimateCents(qtyMicros, row.last_unit_cost ?? null); return <div key={String(row.inventory_item_id)} className={`grid items-center gap-3 px-5 py-4 text-left transition sm:grid-cols-[auto_1fr_auto] ${checked ? 'bg-[#fff0df]' : 'hover:bg-[#fff8f3]'}`}><button type="button" aria-label={`Select ${row.inventory_item_name || 'inventory item'}`} onClick={() => toggle(row)} disabled={!selectable} className={`grid h-5 w-5 place-items-center rounded border disabled:cursor-not-allowed disabled:opacity-40 ${checked ? 'border-[#c8784c] bg-[#d87945]' : 'border-[#cdbfc0] bg-white'}`}>{checked && <span className="h-2 w-2 rounded-full bg-[#2a1c23]"/>}</button><button type="button" onClick={() => toggle(row)} disabled={!selectable} className="min-w-0 text-left disabled:cursor-default"><strong className="block text-sm text-[#35242c]">{row.inventory_item_name || 'Inventory item'}</strong><small className="mt-1 block text-xs text-[#806d73]">On hand {String(row.current_stock ?? '—')} {row.unit || ''} · reorder at {String(row.reorder_level ?? '—')} {row.unit || ''}</small>{problems.length > 0 && <small className="mt-1 block text-xs font-semibold text-[#8b3027]">{problemText(row)}</small>}</button><div className="min-w-[180px] text-right"><strong className="block text-sm text-[#35242c]">Order {String(row.suggested_quantity ?? '—')} {row.unit || ''}</strong>{row.supplier_id ? <small className="mt-1 block text-xs text-[#806d73]">{lineCents !== null ? formatCents(lineCents, currency) : 'Cost needed'}</small> : suppliers.length ? <label className="mt-2 block text-left text-xs font-bold text-[#713f35]">Preferred supplier<select aria-label={`Preferred supplier for ${row.inventory_item_name || 'inventory item'}`} defaultValue="" disabled={saving || (localAuthority && (!canManageLocal || !!pendingOperation || readState !== 'verified'))} onChange={(event) => { const value = event.target.value; if (localAuthority) event.target.value = ''; void assignSupplier(row, value) }} className="mt-1 block w-full rounded-lg border border-[#d9b59e] bg-white px-2 py-1.5 text-sm font-semibold text-[#35242c] disabled:opacity-50"><option value="" disabled>Choose supplier…</option>{suppliers.map((supplierOption) => <option key={supplierOption.id} value={supplierOption.id}>{supplierOption.name}</option>)}</select></label> : <small className="mt-1 block text-xs font-semibold text-[#8b3027]">Add a supplier in Purchasing first.</small>}{problems.includes('missing-cost') && <button type="button" onClick={() => navigate('/hpos/stock')} className="mt-1 block text-xs font-extrabold text-[#713f35] underline">Record cost in Stock</button>}</div></div>})}</div></section>)}</div>
      {localAuthority && <SupplierLeadTimeEvidence key={localScopeKey} scope={{
        businessId: localScope.businessId, outletId: localScope.outletId, actorStaffId: localScope.staffId
      }} />}
      {localAuthority && (
        <section className="mt-4 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_10px_22px_rgba(65,38,48,.07)]">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#eadedb] bg-[#f6eee9] px-5 py-4">
            <div>
              <h2 className="font-black text-[#35242c]">Plan replenishment</h2>
              <p className="text-xs text-[#806d73]">Review reconciled usable stock and dated inbound. Enter a target and pack size to prepare a quantity for an existing reorder line. Forecasts need verified trading-day and stockout history.</p>
            </div>
            <label className="text-xs font-bold text-[#713f35]">Inbound horizon (days)
              <input aria-label="Inbound horizon days" inputMode="numeric" value={horizonDays} onChange={(event) => setHorizonDays(event.target.value.replace(/[^\d]/g, '').slice(0, 2))} className="ml-2 w-16 rounded-lg border border-[#d9b59e] bg-white px-2 py-1.5 text-sm text-[#35242c]" />
            </label>
            <button type="button" disabled={saving} onClick={() => void loadReplenishment(Number(horizonDays) || 14)} className="rounded-lg border border-[#d9b59e] bg-white px-3 py-1.5 text-xs font-extrabold text-[#713f35] disabled:opacity-50">Apply horizon</button>
          </div>
          {replenishmentError && <p role="alert" className="px-5 py-3 text-sm font-semibold text-[#8b3027]">{replenishmentError}</p>}
          {!replenishment && !replenishmentError && <p className="px-5 py-3 text-sm text-[#806d73]">Loading verified planning snapshot…</p>}
          {replenishment && (
            <>
              <p className="px-5 py-3 text-xs text-[#806d73]">
                Movement window {replenishment.windowStart} to {replenishment.windowEnd} · inbound horizon {replenishment.horizonDays} days.
                {' · Open orders without a current delivery date require review.'}
              </p>
              <div className="divide-y divide-[#ecdfdc]">
                {replenishment.rows.map((planRow) => {
                  const pid = String(planRow.product_id)
                  const suggestionRow = byId.get(pid)
                  const { plan, targetText, packText, balance } = planFor(planRow, suggestionRow)
                  const demand = localAuthority ? recordedDemandEvidence(planRow, replenishment) : null
                  const included = Object.hasOwn(plannerQty, pid)
                  const includable = Boolean(suggestionWatermark === replenishment.snapshot_watermark && suggestionRow && rowSelectable(suggestionRow) && plan.orderedMicros !== null && plan.orderedMicros > 0n)
                  const lots = balance?.expiring || []
                  const costCents = plan.orderedMicros !== null && suggestionRow ? lineEstimateCents(plan.orderedMicros, suggestionRow.last_unit_cost ?? null) : null
                  return <div key={pid} className={`grid items-start gap-3 px-5 py-4 sm:grid-cols-[auto_1fr_auto] ${included ? 'bg-[#fff0df]' : ''}`}>
                    <input type="checkbox" aria-label={`Include ${planRow.name || 'item'} at planned quantity`} checked={included} disabled={!includable && !included}
                      onChange={() => { if (plan.orderedMicros !== null) togglePlannerInclusion(planRow, suggestionRow, plan.orderedMicros) }} className="mt-1 h-5 w-5" />
                    <div className="min-w-0">
                      <strong className="block text-sm text-[#35242c]">{planRow.name || 'Inventory item'} <small className="font-semibold text-[#806d73]">· on hand {stockQuantityFromMicros(stockMicros(String(planRow.on_hand ?? '')) ?? 0n)} {planRow.unit || ''}</small></strong>
                      <small className="mt-1 block text-xs text-[#806d73]">
                        {balance ? `Usable ${stockQuantityFromMicros(balance.usable)} ${planRow.unit || ''} · excluded ${stockQuantityFromMicros(balance.unusable)}` : 'Balance or lot coverage unverified. Planning is unavailable.'}
                        {demand ? ` · Recorded net sale depletion ${stockQuantityFromMicros(demand.netMicros)} ${demand.unit} · ${demand.saleDays} day(s) with sale depletion.` : ' · Recorded demand evidence unavailable.'}
                        {balance?.inbound != null ? ` · dated inbound ${stockQuantityFromMicros(balance.inbound)}` : ' · inbound date requires review'}
                      </small>
                      {demand && <small className="mt-1 block text-xs text-[#806d73]">Forecast unavailable · {demand.reason} Returns restocked in this window reduce net depletion.</small>}
                      {lots.length > 0 && <small className="mt-1 block text-xs font-semibold text-[#8b3027]">Dated usable lots (FEFO): {lots.map((lot) => `${lot.expires_on}: ${stockQuantityFromMicros(lot.amount)}`).join(' · ')}</small>}
                      {suggestionWatermark !== replenishment.snapshot_watermark && <small className="mt-1 block text-xs font-semibold text-[#8b3027]">Stock changed. Refresh suggestions and planning before including a line.</small>}
                      {suggestionRow && rowProblems(suggestionRow).length > 0 && <small className="mt-1 block text-xs font-semibold text-[#8b3027]">{problemText(suggestionRow)}</small>}
                      {!suggestionRow && plan.gapMicros !== null && plan.gapMicros > 0n && <small className="mt-1 block text-xs text-[#806d73]">Above its reorder point — planning only; order it from the reorder suggestions when it falls below.</small>}
                      <div className="mt-2 flex flex-wrap gap-3">
                        <label className="text-xs font-bold text-[#713f35]">Target {planRow.unit || ''}
                          <input aria-label={`Target quantity for ${planRow.name || 'item'}`} inputMode="decimal" placeholder="Enter target" value={targetText} onChange={(event) => changePlanInput(pid, event.target.value, setPlanTargets)} className="ml-1 w-24 rounded-lg border border-[#d9b59e] bg-white px-2 py-1 text-sm text-[#35242c]" />
                        </label>
                        <label className="text-xs font-bold text-[#713f35]">Confirmed pack size {planRow.unit || ''}
                          <input aria-label={`Pack size for ${planRow.name || 'item'}`} inputMode="decimal" value={packText} onChange={(event) => changePlanInput(pid, event.target.value, setPlanPacks)} className="ml-1 w-24 rounded-lg border border-[#d9b59e] bg-white px-2 py-1 text-sm text-[#35242c]" />
                        </label>
                      </div>
                    </div>
                    <div className="min-w-[180px] text-right">
                      {plan.orderedMicros !== null ? (
                        <>
                          <strong className="block text-sm text-[#35242c]">Planned {stockQuantityFromMicros(plan.orderedMicros)} {planRow.unit || ''}{plan.packs !== null ? ` (${plan.packs} packs)` : ''}</strong>
                          <small className="mt-1 block text-xs text-[#806d73]">
                            need {stockQuantityFromMicros(plan.gapMicros)}{plan.surplusMicros !== null && plan.surplusMicros > 0n ? ` · surplus ${stockQuantityFromMicros(plan.surplusMicros)}` : ''}
                            {costCents !== null ? ` · est. ${formatCents(costCents, currency)}` : suggestionRow?.last_unit_cost == null ? ' · cost needed' : ''}
                          </small>
                        </>
                      ) : <small className="text-xs font-semibold text-[#8b3027]">Verified balance, inbound, target and pack size required.</small>}
                    </div>
                  </div>
                })}
                {!replenishment.rows.length && <p className="px-5 py-4 text-sm text-[#806d73]">No active tracked products to plan.</p>}
              </div>
            </>
          )}
        </section>
      )}
      {watchRows.length > 0 && <section className="mt-4 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffaf7] shadow-[0_10px_22px_rgba(65,38,48,.07)]"><div className="border-b border-[#eadedb] bg-[#f6eee9] px-5 py-4"><h2 className="font-black text-[#35242c]">At reorder point — watch</h2><p className="text-xs text-[#806d73]">Exactly at their reorder level. Nothing is ordered for these until stock falls below the threshold.</p></div><div className="divide-y divide-[#ecdfdc]">{watchRows.map((row) => <div key={String(row.inventory_item_id)} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><strong className="text-sm text-[#35242c]">{row.inventory_item_name || 'Inventory item'}</strong><small className="text-xs text-[#806d73]">On hand {String(row.current_stock ?? '—')} {row.unit || ''} · reorder at {String(row.reorder_level ?? '—')} {row.unit || ''}</small></div>)}</div></section>}
    </>}
  </div>
}
