// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, CalendarDays, ChevronRight, CircleDollarSign, Printer, ReceiptText, RefreshCw, Search } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { createLocalHposMySalesApi } from './bar-local/hposMySalesApi.js'
import { createHposSaleCorrectionApi } from './bar-local/hposSaleCorrectionApi.js'
import { HposButton, HposEmptyState, HposNotice, HposPageHero, HposStatusBadge } from './HposUi'
import { POSReceipt } from '../shared/POSReceipt'
import { classifyPosTransaction, hasRecordedPosTenderEnvelope } from '../../../../shared/posFinancialTruth'


import { canAccessCapability } from '../../../../shared/accessControl'

/**
 * Settings rows come from the existing main loader or the local Bar profile;
 * this screen's expected view does not validate either payload.
 * @typedef {import('../../app-context.jsx').SettingsRowView & {business_id?: string|null, businessId?: string|null, device_id?: string|null}} HposMySalesSettingsExpectedView
 */
/** Expected order rows from the existing main cache/query and local receipt reader; cache/IPC values are not validated here. */
/** @typedef {{id: string, status: string|null, total: unknown, payment_breakdown?: unknown, tip_total?: unknown, transaction_type?: unknown, receipt_number?: string|null, receipt_series?: string|null, order_number?: string|null, business_date?: unknown, created_at?: unknown, table_name?: string|null, service_mode?: string|null, payment_method?: string|null, outlet_id?: string|null, original_sale_id?: unknown, pos_order_items?: HposMySalesOrderItemExpectedView[]|null}} HposMySalesOrderExpectedView */
/** @typedef {{id?: string|null, item_name?: string|null, quantity?: string|number|null, inventory_item_id?: unknown, net_subtotal?: unknown, subtotal?: unknown, gross_subtotal?: unknown}} HposMySalesOrderItemExpectedView */
/** @typedef {{method?: unknown, type?: unknown}|null|undefined} HposMySalesTenderExpectedView */
/** The main producer returns cache/server source plus completeness; local rows come from the existing guarded reader. No new validation is added here. @typedef {{orders: HposMySalesOrderExpectedView[], source: 'local_cache'|'server', refreshed: boolean, complete: boolean}} HposSharedTillHistoryExpectedView */
/** Existing correction API validates line identity and quantities; display names are expected query fields but are not validated here. @typedef {{sale_line_id: string, name?: string|null, sku?: string|null, quantity: string, returned_quantity: string, post_close_corrected_quantity: string, remaining_quantity: string}} HposVerifiedCorrectionLineExpectedView */
/** @typedef {{sale_id: string, status: string, lines: HposVerifiedCorrectionLineExpectedView[]}} HposVerifiedCorrectionSaleExpectedView */
/** Existing catch branches only read `.message`; this view adds no error validation or coercion. @typedef {{message?: string}|null|undefined} HposThrownMessageReadView */
/** Existing main IPC returns a success/error envelope; this view does not validate its response. @typedef {{success?: unknown, error?: string, offline?: unknown}|null|undefined} HposCloudCorrectionResultExpectedView */

/** @param {Date} date @param {string|null|undefined} timeZone */
const dateKeyInTimeZone = (date, timeZone) => {
  const parts = new Intl.DateTimeFormat('en', { timeZone: timeZone || 'Africa/Gaborone', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), /** @type {Record<string, string>} */ ({}))
  return `${parts.year}-${parts.month}-${parts.day}`
}
/** @param {unknown} value @param {string} currency */
const money = (value, currency) => `${currency} ${Number(value || 0).toLocaleString('en-BW', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** @param {HposMySalesOrderExpectedView} order */
const orderDate = (order) => String(order.business_date || order.created_at || '').slice(0, 10)
/** @param {HposMySalesOrderExpectedView} order @param {boolean} [localAuthority] */
const orderLabel = (order, localAuthority = false) => {
  const number = order.receipt_number
  const series = localAuthority && typeof order.receipt_series === 'string' && /^[A-Za-z0-9_-]{1,8}$/.test(order.receipt_series)
    ? order.receipt_series : ''
  return number ? `${series ? `${series}-` : ''}${number}` : order.order_number ? `R-${order.order_number}` : `Order ${String(order.id || '').slice(0, 8)}`
}
/** @param {unknown} value */
const quantityMicros = (value) => {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0') || '0')
}
/** @param {unknown} value */
const formatQuantity = (value) => {
  const micros = quantityMicros(value)
  if (micros === null) return 'Unavailable'
  const whole = (micros / 1000000n).toString()
  const fraction = (micros % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}
/** @param {HposMySalesOrderExpectedView} order */
const transactionState = (order) => classifyPosTransaction(order)
/** @param {HposMySalesOrderExpectedView} order */
const isCompleted = (order) => transactionState(order) === 'sale'
/** @param {HposMySalesOrderExpectedView} order */
const stateLabel = (order) => {
  const state = transactionState(order)
  if (state === 'sale') return 'Completed sale'
  if (state === 'return') return 'Return'
  if (state === 'void') return 'Voided'
  if (state === 'cancelled') return 'Cancelled'
  if (state === 'pending') return 'Pending sync'
  if (state === 'failed/manual review') return 'Needs review'
  return 'Unclassified'
}
/** @param {Partial<Pick<HposMySalesOrderExpectedView, 'payment_breakdown'|'total'>>} [order] */
const paymentLabel = (order = {}) => {
  if (!hasRecordedPosTenderEnvelope(order)) return 'Tender unavailable'
  const rows = Array.isArray(order.payment_breakdown)
    ? /** @type {HposMySalesTenderExpectedView[]} */ (order.payment_breakdown)
    : []
  const methods = [...new Set(rows.map((row) => String(row?.method || row?.type || '').trim()).filter(Boolean))]
  return methods.length > 1 ? 'Split tender' : methods[0] || 'Tender unavailable'
}

export default function HposMySales() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const localSalesApi = useMemo(() => {
    if (!localAuthority || !settings?.outlet_id || !user?.id) return null
    try {
      return createLocalHposMySalesApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id,
        outletId: settings?.outlet_id, staffId: user?.id, deviceId: settings?.device_id
      })
    } catch { return null }
  }, [localAuthority, settings?.lodge_id, settings?.id, settings?.outlet_id, settings?.device_id, user?.id])
  const localCorrectionApi = useMemo(() => {
    if (!localAuthority || !settings?.outlet_id || !user?.id) return null
    try {
      return createHposSaleCorrectionApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id,
        outletId: settings?.outlet_id, actorStaffId: user?.id, deviceId: settings?.device_id
      })
    } catch { return null }
  }, [localAuthority, settings?.lodge_id, settings?.id, settings?.outlet_id, user?.id])
  const currency = settings?.currency || ''
  const timeZone = settings?.timezone || 'Africa/Gaborone'
  const today = dateKeyInTimeZone(new Date(), timeZone)
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState(today)
  const readScopeKey = JSON.stringify([localAuthority ? 'bar_local' : 'cloud', settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || user?.lodge_id || '', settings?.outlet_id || '', user?.id || '', settings?.device_id || '', start, end])
  const readScopeRef = useRef(readScopeKey)
  readScopeRef.current = readScopeKey
  const readRequestRef = useRef(0)
  const [orders, setOrders] = useState(/** @type {HposMySalesOrderExpectedView[]} */ ([]))
  const [ordersScopeKey, setOrdersScopeKey] = useState('')
  const [readCompleteness, setReadCompleteness] = useState(/** @type {{source: unknown, complete: boolean}} */ ({ source: 'unknown', complete: false }))
  const [selected, setSelected] = useState(/** @type {HposMySalesOrderExpectedView|null} */ (null))
  const [selectedScopeKey, setSelectedScopeKey] = useState('')
  const [printOrder, setPrintOrder] = useState(/** @type {HposMySalesOrderExpectedView|null} */ (null))
  const [printScopeKey, setPrintScopeKey] = useState('')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [approvalPin, setApprovalPin] = useState('')
  const [voidReason, setVoidReason] = useState('')
  const [stockDisposition, setStockDisposition] = useState('return_to_stock')
  const [localStockDisposition, setLocalStockDisposition] = useState('')
  const [correctionAfterClose, setCorrectionAfterClose] = useState(/** @type {boolean|null} */ (null))
  const [correctionKind, setCorrectionKind] = useState('void')
  const [returnQuantities, setReturnQuantities] = useState(/** @type {Record<string, string>} */ ({}))
  const [pendingCorrection, setPendingCorrection] = useState(/** @type {unknown|null} */ (null))
  const [verifiedCorrectionSale, setVerifiedCorrectionSale] = useState(/** @type {HposVerifiedCorrectionSaleExpectedView|null} */ (null))
  const [checkingCorrection, setCheckingCorrection] = useState(false)
  const [voiding, setVoiding] = useState(false)
  const [voidError, setVoidError] = useState('')
  const canManageLocalCorrection = canAccessCapability(access, 'pos.manage')
  const canReprintReceipt = canAccessCapability(access, 'pos.view') || canAccessCapability(access, 'pos.manage')

  const loadSeqRef = useRef(0)
  const loadScopeRef = useRef('')
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    // Bind every branch's rows to the exact readScopeKey visibleOrders /
    // financialReady compare against. Any other key format (or none, as the
    // local branch previously had) hides every receipt and uncertifies the
    // totals, so the correction gate could never open.
    const scopeKey = readScopeKey
    const scopeChanged = loadScopeRef.current !== scopeKey
    loadScopeRef.current = scopeKey
    setLoading(true); setError('')
    try {
      // Authority first (R14): local mode never falls through to the
      // generic shared-history bridge, even when scope/adapters are absent.
      if (localAuthority) {
        if (!localSalesApi) {
          setOrders([]); setOrdersScopeKey(scopeKey); setSelected(null)
          setReadCompleteness({ source: 'unavailable', complete: false })
          setError('Your local Bar session is incomplete. Sign in again on this Bar, then refresh. No cloud history was used.')
          return
        }
        if (scopeChanged) { setOrders([]); setSelected(null) }
        const rows = await localSalesApi.list({ from: start, to: end })
        if (seq !== loadSeqRef.current) return
        setOrders(rows)
        setOrdersScopeKey(scopeKey)
        try {
          const wantedReceipt = window.sessionStorage.getItem('hpos:my-sales:receipt')
          if (wantedReceipt) {
            window.sessionStorage.removeItem('hpos:my-sales:receipt')
            const match = rows.find((row) => String(row.id) === wantedReceipt || String(row.sale_id || '') === wantedReceipt)
            if (match) selectOrder(match)
          }
        } catch { /* deep link is best-effort; the list still shows */ }
        setReadCompleteness({ source: 'local_authority', complete: true })
        setMessage('Showing this Bar’s saved sales.')
        return
      }
      const cached = await window.api?.pos?.getSharedTillHistory?.(start, end, { refresh: false })
      if (seq !== loadSeqRef.current) return
      setOrders(cached?.orders || [])
      setOrdersScopeKey(scopeKey)
      setReadCompleteness({ source: cached?.source || 'local_cache', complete: cached?.complete === true })
      setMessage('Showing this terminal’s saved sales. Checking for updates…')
      setLoading(false)
      try {
        const refreshed = /** @type {HposSharedTillHistoryExpectedView|null|undefined} */ (await window.api?.pos?.getSharedTillHistory?.(start, end, { refresh: true }))
        if (seq !== loadSeqRef.current) return
        setOrders(refreshed?.orders || cached?.orders || [])
        setOrdersScopeKey(scopeKey)
        setReadCompleteness({ source: refreshed?.source || 'server', complete: refreshed?.complete === true })
        setMessage(refreshed?.refreshed ? 'Up to date with the server.' : 'Offline: showing this terminal’s saved sales.')
      } catch (refreshError) {
        if (seq !== loadSeqRef.current) return
        // A failed server refresh must never wipe the saved sales already on
        // screen: stay on this device's data with an offline note.
        setMessage('Offline: showing this terminal’s saved sales.')
      }
    } catch (loadError) {
      if (seq !== loadSeqRef.current) return
      setOrders([])
      setOrdersScopeKey(scopeKey)
      setReadCompleteness({ source: 'error', complete: false })
      setError(loadError?.message || 'Unlock Till with your Staff PIN to view your sales.')
    } finally { if (seq === loadSeqRef.current) setLoading(false) }
  }, [start, end, localAuthority, localSalesApi, user?.id, settings?.outlet_id, readScopeKey])

  useEffect(() => {
    setOrders([])
    setOrdersScopeKey('')
    setReadCompleteness({ source: 'unknown', complete: false })
    setSelected(null)
    setSelectedScopeKey('')
    setPrintOrder(null)
    setPrintScopeKey('')
    setPendingCorrection(null)
    setVerifiedCorrectionSale(null)
  }, [readScopeKey])
  useEffect(() => { load() }, [load])
  const visibleOrders = useMemo(() => {
    if (ordersScopeKey !== readScopeKey) return []
    const term = query.trim().toLowerCase()
    return orders.filter((order) => !term || `${orderLabel(order, localAuthority)} ${order.table_name || ''} ${order.service_mode || ''} ${order.payment_method || ''}`.toLowerCase().includes(term))
  }, [orders, ordersScopeKey, readScopeKey, query, localAuthority])
  const completed = useMemo(() => visibleOrders.filter(isCompleted), [visibleOrders])
  const tips = useMemo(() => completed.reduce((sum, order) => sum + Number(order.tip_total || 0), 0), [completed])
  const salesExcludingTips = useMemo(() => completed.reduce((sum, order) => sum + Number(order.total || 0) - Number(order.tip_total || 0), 0), [completed])
  const financialReady = ordersScopeKey === readScopeKey && readCompleteness.complete === true
  // Online-first visibility: cached figures always show, but until the
  // server certifies them they carry a * estimate mark plus a footnote.
  // Certified figures replace estimates on refresh. Corrections still need
  // certified truth (see the void gate below), and cash-up never reads here.
  /** @param {string} text */
  const est = (text) => (financialReady ? text : `${text} *`)
  /** @param {HposMySalesOrderExpectedView} order */
  const selectOrder = (order) => { setSelected(order); setSelectedScopeKey(readScopeKey); setPrintOrder(null); setPrintScopeKey(''); setApprovalPin(''); setVoidReason(''); setStockDisposition('return_to_stock'); setLocalStockDisposition(''); setCorrectionAfterClose(null); setCorrectionKind('void'); setReturnQuantities({}); setPendingCorrection(null); setVerifiedCorrectionSale(null); setVoidError('') }
  const closeReceipt = () => { if (!voiding) { setSelected(null); setSelectedScopeKey(''); setPrintOrder(null); setPrintScopeKey(''); setApprovalPin(''); setVoidReason(''); setVoidError(''); setPendingCorrection(null) } }
  useEffect(() => {
    if (!localAuthority || selectedScopeKey !== readScopeKey || !selected?.id || selected.original_sale_id != null || !canManageLocalCorrection) return undefined
    let active = true
    setCheckingCorrection(true)
    setPendingCorrection(null)
    setVerifiedCorrectionSale(null)
    try {
      const api = localCorrectionApi
      const pendingRead = api.pending(String(selected.id)).then((pending) => {
        if (active) setPendingCorrection(pending)
      }).catch((pendingError) => {
          if (active) setVoidError((/** @type {HposThrownMessageReadView} */ (pendingError))?.message || 'The protected correction status could not be checked.')
      })
      const saleRead = ['completed', 'returned'].includes(String(selected.status))
        ? api.inspect(String(selected.id)).then((sale) => {
          if (active) setVerifiedCorrectionSale(/** @type {HposVerifiedCorrectionSaleExpectedView} */ (sale))
        }).catch((saleError) => {
          if (active) {
            setVerifiedCorrectionSale(null)
            setVoidError((/** @type {HposThrownMessageReadView} */ (saleError))?.message || 'The current sale lines and remaining quantities could not be verified.')
          }
        })
        : Promise.resolve()
      void Promise.allSettled([pendingRead, saleRead]).then(() => { if (active) setCheckingCorrection(false) })
    } catch (pendingError) {
      setVoidError((/** @type {HposThrownMessageReadView} */ (pendingError))?.message || 'The protected correction service is unavailable.')
      setCheckingCorrection(false)
    }
    return () => { active = false }
  }, [localAuthority, readScopeKey, selectedScopeKey, selected?.id, canManageLocalCorrection, settings?.business_id, settings?.businessId, settings?.device_id, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id])
  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitVoid = async (event) => {
    event.preventDefault()
    if (localAuthority) {
      if (!canManageLocalCorrection) { setVoidError('Your local account cannot request a sale correction. Ask an authorised manager. No request was sent.'); return }
      if (!selected?.id || selected.original_sale_id != null || !['completed', 'returned'].includes(String(selected.status))
        || !verifiedCorrectionSale || !financialReady) { setVoidError('Refresh this complete original local receipt and its current remaining quantities before requesting a correction. No correction was sent.'); return }
      setVoiding(true); setVoidError('')
      try {
        const disposition = localStockDisposition === 'return_to_stock' ? 'restock'
          : localStockDisposition === 'consumed_or_damaged' ? 'waste' : null
        if (!disposition || typeof correctionAfterClose !== 'boolean') {
          setVoidError('Choose the original shift state and the stock outcome before approving this correction. No request was sent.')
          return
        }
        const api = localCorrectionApi
        if (correctionKind === 'return') {
          const lines = Object.entries(returnQuantities)
            .filter(([, quantity]) => quantity !== '')
            .map(([sale_line_id, quantity]) => ({ sale_line_id, quantity }))
          await api.returnItems({ sale: selected, lines, reason: voidReason, pin: approvalPin, disposition, afterClose: correctionAfterClose })
        } else {
          await api.cancel({ sale: selected, reason: voidReason, pin: approvalPin,
            disposition, afterClose: correctionAfterClose })
        }
        setApprovalPin('')
        setVoidReason('')
        setPendingCorrection(null)
        setVerifiedCorrectionSale(null)
        setVoidError('')
        setMessage('The authorised local correction is recorded in the local Bar database. Refresh the receipt list to confirm its final status.')
        setSelected(null)
        await load()
      } catch (correctionError) {
        setApprovalPin('')
        setVoidError((/** @type {HposThrownMessageReadView} */ (correctionError))?.message || 'The local correction is not confirmed. Keep this receipt open and recover its saved operation before trying another correction.')
        try {
          const api = localCorrectionApi
          const pending = await api.pending(String(selected.id))
          setPendingCorrection(pending)
          if (!pending) setVerifiedCorrectionSale(await api.inspect(String(selected.id)))
        } catch { /* preserve the error and any unresolved marker */ }
      } finally { setVoiding(false) }
      return
    }
    if (!selected?.id || !approvalPin || !voidReason.trim()) { setVoidError('A manager, supervisor or admin PIN and a reason are required.'); return }
    setVoiding(true); setVoidError('')
    try {
      // Authority first (R14): in local mode the generic PIN void is never
      // invoked, and a missing local adapter fails before any PIN use.
      if (localAuthority) {
        if (!localCorrectionApi) throw new Error('The local correction service is unavailable. Sign in again on this Bar; no cloud correction was used.')
        const localResult = await localCorrectionApi.cancel({
          sale: selected, reason: voidReason.trim(), disposition: stockDisposition,
          afterClose: false, pin: approvalPin
        })
        if (localResult?.success === false) throw new Error(localResult?.error || 'The correction could not be approved.')
        setMessage('Sale corrected on this Bar.')
        closeReceipt(); await load(); return
      }
      const result = await window.api?.pos?.approveVoidWithPin?.({ order_id: selected.id, pin: approvalPin, reason: voidReason.trim(), direct_stock_disposition: stockDisposition, outlet_id: selected.outlet_id || null })
      if (!result?.success) throw new Error(result?.error || 'The correction could not be approved.')
      setMessage(result?.offline ? 'Correction is pending server confirmation.' : 'Sale corrected. Receipt, stock outcome and audit trail are updated.')
      closeReceipt(); await load()
    } catch (submitError) { setVoidError((/** @type {HposThrownMessageReadView} */ (submitError))?.message || 'The correction could not be approved.') }
    finally { setVoiding(false) }
  }
  const recoverLocalCorrection = async () => {
    if (!selected?.id || !pendingCorrection || !canManageLocalCorrection) return
    setVoiding(true); setVoidError('')
    try {
      await localCorrectionApi.recover({ saleId: String(selected.id), pin: approvalPin })
      setApprovalPin(''); setPendingCorrection(null); setVoidReason('')
      setSelected(null)
      setMessage('The saved local correction is now confirmed. Refreshing the receipt list.')
      await load()
    } catch (correctionError) {
      setApprovalPin('')
      setVoidError((/** @type {HposThrownMessageReadView} */ (correctionError))?.message || 'The saved correction is still unresolved. Keep its operation record and retry again.')
      try { setPendingCorrection(await localCorrectionApi.pending(String(selected.id))) } catch { /* preserve marker */ }
    } finally { setVoiding(false) }
  }
  const selectedHasDirectStock = (selected?.pos_order_items || []).some((item) => item.inventory_item_id)
  const selectedIsOriginalLocalSale = selected && selected.original_sale_id == null
    && ['completed', 'returned'].includes(String(selected.status))
  const selectedReturnLines = Array.isArray(verifiedCorrectionSale?.lines)
    ? /** @type {HposVerifiedCorrectionLineExpectedView[]} */ (verifiedCorrectionSale.lines)
    : []
  const returnSelections = Object.entries(returnQuantities)
    .filter(([, quantity]) => quantity !== '')
    .map(([sale_line_id, quantity]) => ({ sale_line_id, quantity }))
  const returnSelectionValid = returnSelections.length > 0 && returnSelections.every((selection) => {
    const line = selectedReturnLines.find((candidate) => candidate.sale_line_id === selection.sale_line_id)
    const requested = quantityMicros(selection.quantity)
    const remaining = quantityMicros(line?.remaining_quantity)
    return Boolean(line && requested !== null && requested > 0n && remaining !== null && requested <= remaining)
  })
  const localCorrectionSection = !selected ? null : pendingCorrection
    ? <form className="hpos-my-sales-void" onSubmit={(event) => { event.preventDefault(); void recoverLocalCorrection() }}>
      <h3>Saved correction needs recovery</h3>
      <p>The original request and operation ID are protected on this computer. Retry only this saved correction; do not start another correction for this receipt.</p>
      {voidError && <HposNotice tone="error">{voidError}</HposNotice>}
      <label>Independent manager PIN<input type="password" inputMode="numeric" value={approvalPin} onChange={(event) => setApprovalPin(event.target.value.replace(/\D/g, '').slice(0, 12))} maxLength={12} disabled={voiding} /></label>
      <footer><HposButton onClick={closeReceipt} disabled={voiding}>Close</HposButton><HposButton tone="primary" type="submit" disabled={voiding || checkingCorrection}>{voiding ? 'Recovering…' : 'Recover saved correction'}</HposButton></footer>
    </form>
    : selectedIsOriginalLocalSale
    ? !canManageLocalCorrection
      ? <p className="hpos-my-sales-detail-help">Your local account can review this receipt but cannot request a correction. Ask an authorised manager to use My Sales.</p>
      : <form className="hpos-my-sales-void" onSubmit={submitVoid}>
          <h3>Correct this local sale</h3>
          <p>The local authority records a separate, manager-approved correction and preserves the original receipt. Choose a full remaining-sale cancellation or return specific quantities; the service calculates the refund and verifies current remaining quantities.</p>
          {checkingCorrection && <p role="status">Checking for a previously saved correction…</p>}
          {voidError && <HposNotice tone="error">{voidError}</HposNotice>}
          <label>Correction type<select value={correctionKind} onChange={(event) => { setCorrectionKind(event.target.value); setReturnQuantities({}) }} disabled={voiding || checkingCorrection}>
            <option value="void">Cancel the remaining sale</option>
            <option value="return">Return selected quantities</option>
          </select><small>A cancellation processes all remaining sale lines. A return lets you choose exact quantities from the verified lines below.</small></label>
          <label>Original shift state<select required value={correctionAfterClose === true ? 'closed' : correctionAfterClose === false ? 'open' : ''} onChange={(event) => setCorrectionAfterClose(event.target.value === 'closed' ? true : event.target.value === 'open' ? false : null)} disabled={voiding || checkingCorrection}>
            <option value="">Choose the original shift state</option>
            <option value="open">Original till shift is still open</option>
            <option value="closed">Original till shift has closed</option>
          </select><small>The local service confirms the shift state. If the original shift has closed, open your current shift first; the correction is posted to the current business date. If this choice is wrong, the service refuses without changing the receipt.</small></label>
          <label>Stock outcome for affected items<select required value={localStockDisposition} onChange={(event) => setLocalStockDisposition(event.target.value)} disabled={voiding || checkingCorrection}>
            <option value="">Choose the stock outcome</option>
            <option value="return_to_stock">Restock tracked sale items or recipe ingredients</option>
            <option value="consumed_or_damaged">Consumed, used or damaged — do not restore stock</option>
          </select>{correctionKind === 'void' && correctionAfterClose === false && localStockDisposition === 'consumed_or_damaged' && <small>This same-shift cancellation command cannot apply a write-off. Use a selected-quantity return with the write-off outcome, or wait until the original shift has closed.</small>}</label>
          {correctionKind === 'return' && <fieldset className="hpos-my-sales-return-lines" disabled={voiding || checkingCorrection || !verifiedCorrectionSale}>
            <legend>Return quantities</legend>
            {!verifiedCorrectionSale && <p role="status">Current sale lines are unavailable until the local authority confirms them.</p>}
            {verifiedCorrectionSale && selectedReturnLines.map((line) => {
              const remaining = formatQuantity(line.remaining_quantity)
              return <label key={line.sale_line_id}>
                <span>{line.name || line.sku || 'Sale item'} · sold {formatQuantity(line.quantity)} · already returned {formatQuantity(line.returned_quantity)} · previously corrected {formatQuantity(line.post_close_corrected_quantity)} · remaining {remaining}</span>
                <input type="number" inputMode="decimal" min="0" max={line.remaining_quantity} step="0.000001"
                  value={returnQuantities[line.sale_line_id] ?? ''}
                  onChange={(event) => setReturnQuantities((current) => ({ ...current, [line.sale_line_id]: event.target.value }))}
                  aria-label={`Quantity to return for ${line.name || line.sku || 'sale item'}; ${remaining} remaining`} />
              </label>
            })}
            <small>Enter only the quantity being returned. The local service calculates the refund; the amount cannot exceed the verified remaining quantity.</small>
          </fieldset>}
          <label>Reason<input value={voidReason} onChange={(event) => setVoidReason(event.target.value)} maxLength={500} placeholder="Explain why the sale is being corrected" disabled={voiding || checkingCorrection} required /></label>
          <label>Independent manager PIN<input type="password" inputMode="numeric" value={approvalPin} onChange={(event) => setApprovalPin(event.target.value.replace(/\D/g, '').slice(0, 12))} maxLength={12} disabled={voiding || checkingCorrection} required /></label>
          <footer><HposButton onClick={closeReceipt} disabled={voiding}>Cancel</HposButton><HposButton tone="primary" type="submit" disabled={voiding || checkingCorrection || !canManageLocalCorrection || !verifiedCorrectionSale || !localStockDisposition || typeof correctionAfterClose !== 'boolean' || (correctionKind === 'void' && correctionAfterClose === false && localStockDisposition === 'consumed_or_damaged') || (correctionKind === 'return' && !returnSelectionValid)}>{voiding ? 'Authorising…' : 'Approve local correction'}</HposButton></footer>
        </form>
    : <><p className="hpos-my-sales-detail-help">Only a verified original local sale can be corrected from this screen. This transaction is {stateLabel(selected).toLowerCase()} and remains visible for audit.</p>{voidError && <HposNotice tone="error">{voidError}</HposNotice>}</>

  return <div className="hpos-my-sales">
    <HposPageHero eyebrow="Shared Till" title="My sales" description={localAuthority ? 'Receipts assigned to your staff account in the local Bar database. Open a receipt to review its recorded items and tenders.' : 'These are the sales assigned to the Staff PIN that unlocked this Till. Open a receipt to request a manager-approved correction.'} actions={<div className="hpos-my-sales-actions"><HposButton icon={ArrowLeft} onClick={() => { window.location.hash = '/hpos/pos' }}>Back to Till</HposButton><HposButton icon={RefreshCw} onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton></div>} />
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {!error && <HposNotice tone={financialReady ? 'info' : 'warning'}>{financialReady ? (message || 'Loading your PIN-verified sales…') : 'Server confirmation is pending: figures marked * are last saved on this device, not confirmed totals.'}</HposNotice>}
    <section className="hpos-my-sales-summary">
      <div><span><CircleDollarSign size={19}/></span><small>Sales excluding tips</small><strong>{est(money(salesExcludingTips, currency))}</strong><p>Completed sale value before gratuities.</p></div>
      <div><span><CircleDollarSign size={19}/></span><small>Tips recorded</small><strong>{est(money(tips, currency))}</strong><p>Tips retained or payable under the tip policy.</p></div>
      <div><span><ReceiptText size={19}/></span><small>Receipts</small><strong>{est(String(completed.length))}</strong><p>Voided receipts remain visible below.</p></div>
      <div><span><CalendarDays size={19}/></span><small>Period</small><strong>{start === end ? start : `${start} – ${end}`}</strong><p>Business-day dates, not UTC dates.</p></div>
    </section>
    {localAuthority && !error && <HposNotice tone="info">These are local database receipts for your signed-in staff account. Local corrections require an authorised manager and use this Bar outlet's exact saved operation.</HposNotice>}
    {!localAuthority && !financialReady && !error && <HposNotice tone="warning">* Last saved on this device — not yet confirmed by the server. Confirmed figures replace these estimates on refresh.</HposNotice>}
    <section className="hpos-my-sales-list">
      <header><div><p className="hpos-eyebrow">{localAuthority ? 'Local staff history' : 'PIN-verified history'}</p><h2>Transactions</h2><small>Tap a receipt to view the items and payment recorded.</small></div><div className="hpos-my-sales-filters"><label>From<input type="date" value={start} onChange={(event) => setStart(event.target.value)} /></label><label>To<input type="date" value={end} onChange={(event) => setEnd(event.target.value)} /></label></div></header>
      <label className="hpos-my-sales-search"><Search size={17}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search receipt, table or payment" /></label>
      <div className="hpos-my-sales-rows">
        {visibleOrders.map((order) => { const state = transactionState(order); return <div key={order.id} className="hpos-my-sales-row"><button type="button" className="hpos-my-sales-row-open" onClick={() => selectOrder(order)} aria-label={`Open receipt ${orderLabel(order, localAuthority)}`}><div><strong>{orderLabel(order, localAuthority)}</strong><span>{order.table_name || order.service_mode || 'Counter'} · {paymentLabel(order)}{Number(order.tip_total || 0) > 0 ? ` · Tip ${est(money(order.tip_total, currency))}` : ''}</span></div><div><HposStatusBadge tone={state === 'sale' ? 'success' : state === 'pending' ? 'warning' : 'danger'}>{stateLabel(order)}</HposStatusBadge><strong>{est(money(order.total, currency))}</strong><ChevronRight size={18}/></div></button>{canReprintReceipt && <button type="button" className="hpos-my-sales-row-print" onClick={() => { setPrintOrder(order); setPrintScopeKey(readScopeKey) }} aria-label={`Print receipt ${orderLabel(order, localAuthority)}`}><Printer size={18}/></button>}</div> })}
        {!loading && !visibleOrders.length && <HposEmptyState icon={ReceiptText} title="No sales in this period" description={localAuthority ? 'Try another business day. Only sales assigned to your signed-in local staff account appear here.' : 'Try another business day, or unlock Till with the Staff PIN used to take the sale.'} />}
      </div>
    </section>
    {selected && selectedScopeKey === readScopeKey && <div className="hpos-modal-backdrop" role="presentation"><section className="hpos-service-dialog hpos-my-sales-detail" role="dialog" aria-modal="true" aria-label="My sale receipt details"><header><div><p className="hpos-eyebrow">Receipt detail</p><h2>{orderLabel(selected, localAuthority)}</h2><p>{orderDate(selected)} · {selected.table_name || selected.service_mode || 'Counter'}</p></div>{canReprintReceipt && <HposButton icon={Printer} onClick={() => { setSelected(null); setSelectedScopeKey(""); setPrintOrder(selected); setPrintScopeKey(readScopeKey); }} disabled={voiding}>Print receipt</HposButton>}<HposButton onClick={closeReceipt} disabled={voiding}>Close</HposButton></header><div className="hpos-my-sales-detail-total"><span>{paymentLabel(selected)} · {stateLabel(selected)}</span><strong>{est(money(selected.total, currency))}</strong></div>{Number(selected.tip_total || 0) > 0 && <div className="hpos-my-sales-tip"><span>Tip recorded</span><strong>{est(money(selected.tip_total, currency))}</strong><small>This is shown separately from sales so tip handling remains clear.</small></div>}<div className="hpos-my-sales-detail-items">{(selected.pos_order_items || []).map((item, index) => { const itemTotal = item.net_subtotal ?? item.subtotal ?? item.gross_subtotal; return <p key={item.id || index}><span>{item.quantity} × {item.item_name}</span><strong>{itemTotal === null || itemTotal === undefined ? 'Unavailable' : est(money(itemTotal, currency))}</strong></p> })}{!(selected.pos_order_items || []).length && <p>Item detail is unavailable for this saved receipt.</p>}</div>{localAuthority ? localCorrectionSection : (isCompleted(selected) || transactionState(selected) === 'pending') ? <form className="hpos-my-sales-void" onSubmit={submitVoid}><h3>{selectedHasDirectStock ? 'Void sale / packaged return' : 'Record prepared-item cancellation'}</h3><p>{selectedHasDirectStock ? 'Choose what happened to the unopened packaged item, give the reason, then ask a supervisor, manager or admin to enter their PIN here.' : 'The food or cocktail was prepared, so its ingredients stay consumed. Give the reason, then ask a supervisor, manager or admin to enter their PIN to record the financial correction.'}{!financialReady ? ' Offline or unconfirmed: the correction queues and the server approves it on sync.' : ''}</p>{voidError && <HposNotice tone="error">{voidError}</HposNotice>}<label>Reason<input value={voidReason} onChange={(event) => setVoidReason(event.target.value)} maxLength="200" placeholder="Explain why this sale must be corrected" disabled={voiding} required /></label>{selectedHasDirectStock && <label>Packaged stock outcome<select value={stockDisposition} onChange={(event) => setStockDisposition(event.target.value)} disabled={voiding}><option value="return_to_stock">Returned unopened — restore stock</option><option value="consumed_or_damaged">Opened, broken or damaged — keep stock depleted</option></select><small>Food, cocktails and recipe items always remain consumed.</small></label>}<label>Authorised approver PIN<input type="password" inputMode="numeric" value={approvalPin} onChange={(event) => setApprovalPin(event.target.value.replace(/\D/g, '').slice(0, 6))} maxLength="6" disabled={voiding} required /></label><footer><HposButton onClick={closeReceipt} disabled={voiding}>Cancel</HposButton><HposButton tone="primary" type="submit" disabled={voiding}>{voiding ? 'Authorising…' : selectedHasDirectStock ? 'Approve void / return' : 'Approve cancellation'}</HposButton></footer></form> : <p className="hpos-my-sales-detail-help">Only a server-confirmed completed sale can be corrected here. This transaction is {stateLabel(selected).toLowerCase()} and remains visible for audit.</p>}</section></div>}
    {canReprintReceipt && printOrder && printScopeKey === readScopeKey && <POSReceipt order={printOrder} onClose={() => { setPrintOrder(null); setPrintScopeKey("") }} />}
  </div>
}
