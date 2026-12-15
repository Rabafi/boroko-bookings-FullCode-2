// @ts-check
import { useEffect, useRef, useState } from 'react'
import { Printer, X, Download, ShoppingBag, Mail } from 'lucide-react'
import { useSettings } from '../../app-context'
import { hasRecordedPosTenderEnvelope, posTenderRows } from '../../../../shared/posFinancialTruth'

function formatDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function itemLineTotal(item = {}, localAuthority = false) {
  const authoritative = localAuthority
    ? item.line_total ?? item.net_subtotal ?? item.subtotal ?? item.gross_subtotal
    : item.net_subtotal ?? item.subtotal ?? item.gross_subtotal
  if (authoritative !== null && authoritative !== undefined && Number.isFinite(Number(authoritative))) {
    return Number(authoritative)
  }
  // Quantity × unit price is only an estimate. A receipt must never present
  // that estimate as a posted line amount when the server did not persist a
  // subtotal (for example, on an older/incomplete order row).
  return null
}

function recordedMoney(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function POSReceipt({ order, onClose, autoPrint = false, onNewSale = null, onRepeatSale = null, localAuthority = false }) {
  const { settings } = useSettings()
  const [saving, setSaving] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [emailTo, setEmailTo] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailNotice, setEmailNotice] = useState('')
  const [emailStatus, setEmailStatus] = useState({ configured: false, sender_configured: false, from: '', reason: '' })
  const printBusyRef = useRef(false)
  const autoPrintDoneRef = useRef(false)
  // One cash-drawer kick per receipt view, even across auto-print + manual
  // reprint in the same modal. Reprints from history never carry the flag.
  const drawerKickSpentRef = useRef(false)
  // Hooks must stay unconditional: an early return before useEffect changes
  // the hook count when `order` flips null <-> object and React throws
  // "Rendered fewer/more hooks than expected", which lands on the app
  // recovery screen. Derive everything null-safely, run effects, then render
  // the empty state. Do not move this guard back above the hooks.
  const safeOrder = order || null
  const isLocalReceipt = localAuthority
    || safeOrder?._authority_mode === 'bar_local'
    || safeOrder?.authority_mode === 'bar_local'

  const localSaleId = String(safeOrder?.id || safeOrder?.sale_id || '')
  const hasLocalFooterFields = safeOrder !== null
    && Object.hasOwn(safeOrder, 'receipt_footer_snapshot')
    && Object.hasOwn(safeOrder, 'receipt_footer_version')
  const [localFooterRead, setLocalFooterRead] = useState({ saleId: '', status: 'idle', value: null, version: null })
  useEffect(() => {
    if (settings?.authority_mode !== 'bar_local' || !localSaleId || hasLocalFooterFields) return undefined
    let active = true
    setLocalFooterRead({ saleId: localSaleId, status: 'loading', value: null, version: null })
    const businessId = String(settings?.business_id || settings?.businessId || settings?.id || settings?.lodge_id || '')
    const outletId = String(settings?.outlet_id || '')
    const deviceId = String(settings?.device_id || '')
    if (!businessId || !outletId || !deviceId || typeof window.api?.barLocal?.query !== 'function') {
      setLocalFooterRead({ saleId: localSaleId, status: 'error', value: null, version: null })
      return () => { active = false }
    }
    window.api.barLocal.query('sale.get', { sale_id: localSaleId }).then((result) => {
      const receipt = result?.data
      const scope = result?.scope
      const actorMatches = !safeOrder?.actor_staff_id || scope?.actor_staff_id === safeOrder.actor_staff_id
      if (result?.complete !== true || result?.pagination?.has_more !== false
        || scope?.business_id !== businessId || scope?.outlet_id !== outletId
        || scope?.device_id !== deviceId || typeof scope?.role !== 'string' || !actorMatches
        || !Number.isSafeInteger(result?.snapshot_watermark) || result.snapshot_watermark < 0
        || !Array.isArray(result?.unavailable) || result.unavailable.length > 0
        || receipt?.sale_id !== localSaleId
        || !Object.hasOwn(receipt, 'receipt_footer_snapshot') || !Object.hasOwn(receipt, 'receipt_footer_version')) {
        throw new Error('The saved receipt footer could not be verified in the active Bar outlet.')
      }
      const value = receipt.receipt_footer_snapshot
      const version = receipt.receipt_footer_version
      const validSnapshot = typeof value === 'string' && value.length <= 500
        && Number.isSafeInteger(version) && version > 0
      const historicalUnknown = value === null && version === null
      if (!validSnapshot && !historicalUnknown) throw new Error('The saved receipt footer snapshot is malformed.')
      if (active) setLocalFooterRead({ saleId: localSaleId, status: 'verified', value, version })
    }).catch(() => {
      if (active) setLocalFooterRead({ saleId: localSaleId, status: 'error', value: null, version: null })
    })
    return () => { active = false }
  }, [settings?.authority_mode, settings?.business_id, settings?.businessId, settings?.id, settings?.lodge_id, settings?.outlet_id, settings?.device_id, localSaleId, hasLocalFooterFields, safeOrder?.actor_staff_id])

  // Optional receipt email is only offered when the local Bar authority is
  // active and the mail transport plus an explicit sender are configured.
  // A missing configuration shows as absent, never as a working button.
  useEffect(() => {
    if (settings?.authority_mode !== 'bar_local' || typeof window.api?.barLocal?.receiptEmailStatus !== 'function') return undefined
    let active = true
    window.api.barLocal.receiptEmailStatus().then((status) => {
      if (!active || !status) return
      setEmailStatus({
        configured: status.configured === true,
        sender_configured: status.sender_configured === true,
        from: typeof status.from === 'string' ? status.from : '',
        reason: typeof status.reason === 'string' ? status.reason : ''
      })
    }).catch(() => {
      if (active) setEmailStatus({ configured: false, sender_configured: false, from: '', reason: 'Receipt email status could not be read.' })
    })
    return () => { active = false }
  }, [settings?.authority_mode])

  const currency = settings?.currency || 'P'
  localAuthority = localAuthority || settings?.authority_mode === 'bar_local';
  const inclusiveTax = localAuthority && safeOrder?.tax_mode === 'inclusive'
  const taxModeKnown = !localAuthority || safeOrder?.tax_mode === 'inclusive' || safeOrder?.tax_mode === 'exclusive'
  const taxLabel = localAuthority
    ? inclusiveTax ? 'Tax included' : taxModeKnown ? 'Tax/VAT' : 'Recorded tax (mode unavailable)'
    : 'Tax/VAT'
  const displayGrossSubtotal = inclusiveTax
    ? recordedMoney(safeOrder?.gross_subtotal)
    : recordedMoney(safeOrder?.gross_total)
  const displayDiscount = inclusiveTax
    ? recordedMoney(safeOrder?.gross_discount)
    : recordedMoney(safeOrder?.discount_total)
  const displayTax = recordedMoney(safeOrder?.tax_total ?? safeOrder?.tax)
  const logo = settings?.logo || ''
  const lodgeName = settings?.company_name || settings?.lodge_name || settings?.property_name || 'Bar'
  const companyName = settings?.company_name && settings?.lodge_name && settings.company_name !== settings.lodge_name
    ? settings.lodge_name
    : ''
  const address = [settings?.address, settings?.city, settings?.country].filter(Boolean).join(', ')
  const phone = settings?.phone || ''
  const email = settings?.email || ''
  const vatNumber = settings?.vat_number || ''

  const rawItems = safeOrder?.pos_order_items ?? safeOrder?.items ?? []
  const orderItems = Array.isArray(rawItems) ? rawItems : []
  const orderDate = safeOrder?.created_at || new Date().toISOString()
  const payments = Array.isArray(safeOrder?.payment_breakdown)
    ? safeOrder.payment_breakdown
    : typeof safeOrder?.payment_breakdown === 'string'
      ? (() => { try { return JSON.parse(safeOrder.payment_breakdown) } catch { return [] } })()
      : []
  const recordedOrderTotal = recordedMoney(safeOrder?.total)
  const tenderLabel = safeOrder && hasRecordedPosTenderEnvelope(safeOrder)
    ? (() => {
      const methods = [...new Set(posTenderRows(safeOrder).map((row) => row.method).filter(Boolean))]
      return methods.length > 1 ? 'Split tender' : methods[0] || 'Tender unavailable'
    })()
    : 'Tender unavailable'

  const receiptSeriesValid = !localAuthority
    || (typeof safeOrder?.receipt_series === 'string' && /^[A-Za-z0-9_-]{1,8}$/.test(safeOrder.receipt_series))
  const receiptSeries = localAuthority && receiptSeriesValid ? safeOrder?.receipt_series : ''
  const receiptNo = safeOrder?.receipt_number
    ? localAuthority ? receiptSeriesValid ? `${receiptSeries}-${safeOrder.receipt_number}` : 'RECEIPT PREFIX UNAVAILABLE' : safeOrder.receipt_number
    : safeOrder?._pending_sync === true ? 'PROVISIONAL — PENDING SERVER NUMBER' : 'RECEIPT NUMBER UNAVAILABLE'
  const footerEvidence = hasLocalFooterFields
    ? { value: safeOrder?.receipt_footer_snapshot, version: safeOrder?.receipt_footer_version, present: true }
    : localFooterRead.saleId === localSaleId && localFooterRead.status === 'verified'
      ? { value: localFooterRead.value, version: localFooterRead.version, present: true }
      : { value: null, version: null, present: false }
  const footerSnapshotValid = !localAuthority || (typeof footerEvidence.value === 'string'
    && footerEvidence.value.length <= 500
    && Number.isSafeInteger(footerEvidence.version)
    && footerEvidence.version > 0)
  const footerSnapshotUnknown = localAuthority && footerEvidence.present
    && footerEvidence.value === null && footerEvidence.version === null
  const receiptFooter = localAuthority
    ? footerSnapshotValid ? footerEvidence.value.trim() : ''
    : typeof settings?.receipt_footer === 'string' ? settings.receipt_footer.trim() : ''
  const guestLabel = safeOrder?.walk_in_name || (safeOrder?.room_id ? `Room Guest` : 'Walk-in')

  const handlePrint = async () => {
    if (!safeOrder?.receipt_number && safeOrder?._pending_sync !== true) {
      window.alert?.('This sale has no server-issued receipt number. Printing is blocked until the sale is refreshed or resolved.')
      return
    }
    // The automatic post-sale drawer kick is bound to the first print attempt
    // for this receipt view. It is spent even if the print failed (a failed
    // ESC/POS buffer never gated a pulse safely), so a retry or a manual
    // reprint in this modal can never open the drawer twice. The local receipt
    // service re-checks the drawer configuration before pulsing.
    const drawerKick = safeOrder?._open_drawer_on_print === true && !drawerKickSpentRef.current
    drawerKickSpentRef.current = true
    if (isLocalReceipt) {
      if (safeOrder?._authority_mode !== 'bar_local' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(safeOrder?.id || ''))) {
        window.alert?.('This local receipt is missing its saved Bar sale identity. Check Sales; no print request was sent.')
        return
      }
      try {
        const output = window.api?.barLocal?.receiptOutput
        if (typeof output !== 'function') throw new Error('The authenticated local Bar receipt service is unavailable. Refresh this workspace before printing.')
        const result = await output({ mode: 'print', saleId: safeOrder.id, openDrawer: drawerKick })
        if (!result?.success) {
          window.alert?.(`The sale is already recorded${safeOrder?.receipt_number ? ` (receipt ${safeOrder.receipt_number})` : ''}; printing did not complete. ${result?.error || 'The local receipt service did not confirm print output.'}`)
        }
      } catch (error) {
        window.alert?.(`The sale is already recorded${safeOrder?.receipt_number ? ` (receipt ${safeOrder.receipt_number})` : ''}; printing did not complete. ${error?.message || 'The local receipt service is unavailable.'}`)
      }
      return
    }
    let hardware = {}
    try {
      hardware = await window.api?.pos?.getHardwareSettings?.() || {}
    } catch {
      hardware = {}
    }
    const printerName = hardware?.receipt_printer_name || ''
    let result = null
    try {
      result = await window.api?.receipts?.printCurrent?.({
        mode: hardware?.receipt_print_mode || 'windows',
        order: safeOrder,
        business: settings || {},
        deviceName: printerName,
        silent: Boolean(printerName),
        openDrawer: drawerKick
      })
    } catch (error) {
      result = { success: false, error: error?.message || 'Print could not be started.' }
    }
    if (!result?.success) {
      // Distinguish "sale committed; print pending" from "saved locally, still
      // unconfirmed" so a printer fault never reads as financial uncertainty
      // and never invites ringing the sale again.
      const saleState = safeOrder?._pending_sync === true
        ? 'The sale is saved on this till and still awaiting server confirmation; only printing failed.'
        : `The sale is already recorded${safeOrder?.receipt_number ? ` (receipt ${safeOrder.receipt_number})` : ''}; only printing failed.`
      window.alert?.(`${saleState} ${result?.error || 'Print could not be started.'} Fix the printer and press Print receipt again — do not ring this sale again.`)
    }
  }

  const handleSavePDF = async () => {
    if (!safeOrder) {
      window.alert?.('This sale is no longer open on this terminal. Check Sales for the recorded receipt.')
      return
    }
    if (isLocalReceipt && (safeOrder?._authority_mode !== 'bar_local'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(safeOrder?.id || '')))) {
      window.alert?.('This local receipt is missing its saved Bar sale identity. Check Sales; no PDF request was sent.')
      return
    }
    if (!safeOrder?.receipt_number && safeOrder?._pending_sync !== true) {
      window.alert?.('This sale has no server-issued receipt number. Save is blocked until the sale is refreshed or resolved.')
      return
    }
    if (saving || printing || printBusyRef.current) return
    if (settings?.authority_mode === 'bar_local') {
      setSaving(true)
      try {
        const result = await window.api?.barLocal?.receiptOutput?.({ mode: 'pdf', saleId: String(safeOrder?.id || safeOrder?.sale_id || '') })
        if (!result?.success && !result?.cancelled) throw new Error(result?.error || 'The local receipt PDF was not saved.')
      } catch (error) {
        window.alert?.(error?.message || 'The local receipt PDF could not be saved.')
      } finally {
        setSaving(false)
      }
      return
    }
    setSaving(true)
    try {
      const result = isLocalReceipt
        ? await (typeof window.api?.barLocal?.receiptOutput === 'function'
          ? window.api.barLocal.receiptOutput({ mode: 'pdf', saleId: safeOrder.id })
          : Promise.reject(new Error('The authenticated local Bar receipt service is unavailable. Refresh this workspace before saving a PDF.')))
        : await window.api?.receipts?.savePDF?.({ guestName: guestLabel, invoiceNumber: receiptNo })
      // Cancelled save dialog is not a failure: main returns { success: false }
      // with no error. Only surface a message on a real failure.
      if (result?.success === false && result?.error) throw new Error(result.error)
      if (isLocalReceipt && result?.success !== true && result?.cancelled !== true) {
        throw new Error('The local receipt service did not confirm PDF output.')
      }
    } catch (error) {
      window.alert?.(error?.message || 'The receipt PDF could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  const handleEmailReceipt = async () => {
    if (!safeOrder) {
      setEmailNotice('This sale is no longer open on this terminal. Open it from Sales to email the receipt.')
      return
    }
    if (emailBusy || saving || printing) return
    const recipient = emailTo.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      setEmailNotice('Enter a valid customer email address before sending the receipt.')
      return
    }
    if (typeof window.api?.barLocal?.receiptOutput !== 'function') {
      setEmailNotice('Receipt email is not available in this application build. The sale remains recorded.')
      return
    }
    setEmailBusy(true)
    setEmailNotice('')
    try {
      const result = await window.api.barLocal.receiptOutput({ mode: 'email', saleId: String(safeOrder?.id || safeOrder?.sale_id || ''), to: recipient })
      if (!result?.success) {
        // The sale is already committed; nothing here changes its status.
        setEmailNotice(result?.error || 'The mail server did not accept the receipt. The sale remains recorded — retry the same receipt or print a copy.')
        return
      }
      setEmailNotice(`Receipt ${result.receipt_number || ''} emailed to ${result.to || recipient}. The sale remains recorded; email delivery does not change it.`.trim())
      setEmailTo('')
    } catch (error) {
      setEmailNotice(error?.message || 'The receipt could not be emailed. The sale remains recorded — retry or print a copy.')
    } finally {
      setEmailBusy(false)
    }
  }

  useEffect(() => {
    if (!autoPrint || !safeOrder || autoPrintDoneRef.current) return undefined
    autoPrintDoneRef.current = true
    const timer = window.setTimeout(() => {
      handlePrint().catch((error) => window.alert?.(error?.message || 'Print could not be started.'))
    }, 450)
    return () => window.clearTimeout(timer)
  }, [autoPrint, safeOrder?.receipt_number, safeOrder?._pending_sync])

  // A cleared or not-yet-loaded sale must never throw during render (that
  // path lands on the app recovery screen). Show an explicit empty state.
  // NB: this return sits AFTER all hooks by design (see note at the top).
  // NB: z-[1100] sits above app modals (hpos-modal-backdrop is z-1000) so the
  // receipt never opens behind a detail/void card; command palette (2000+)
  // stays on top.
  if (!safeOrder) {
    return (
      <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 print:hidden">
        <div className="relative w-full max-w-md bg-white shadow-2xl rounded-3xl p-8 text-center">
          <h2 className="font-bold text-slate-800">Receipt unavailable</h2>
          <p className="mt-2 text-sm text-slate-500">This sale is no longer open on this terminal. Check Sales for the recorded receipt.</p>
          <button
            onClick={onClose}
            className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white"
          >
            <X size={20} /> Close
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 print:p-0 print:static print:bg-transparent print:backdrop-blur-none" style={{ zIndex: 1101 }}>
      <div className="relative w-full max-w-xl bg-white shadow-2xl rounded-3xl overflow-hidden flex flex-col max-h-full print:shadow-none print:max-h-none print:w-full print:rounded-none">
        
        {/* Header - Hidden on print */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 print:hidden">
          <div className="flex items-center gap-2">
            <ShoppingBag className="text-emerald-600" size={20} />
            <h2 className="font-bold text-slate-800">POS Receipt</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleSavePDF}
              disabled={saving || printing}
              className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-colors"
              title="Save as PDF"
            >
              <Download size={20} />
            </button>
            <button
              onClick={handlePrint}
              disabled={saving || printing}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60"
              title="Print receipt"
            >
              <Printer size={20} /> {printing ? 'Printing…' : 'Print receipt'}
            </button>
            {localAuthority && emailStatus.configured && (
              <button
                type="button"
                onClick={() => { setEmailOpen((open) => !open); setEmailNotice('') }}
                disabled={saving || printing || emailBusy}
                className="p-2 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-xl transition-colors"
                title={`Email receipt from ${emailStatus.from}`}
                aria-expanded={emailOpen}
              >
                <Mail size={20} />
              </button>
            )}
            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-colors ml-2"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {localAuthority && emailOpen && (
          <div className="border-b border-slate-100 bg-slate-50 px-6 py-4 print:hidden">
            <label className="flex flex-col gap-2 text-sm font-semibold text-slate-700">
              <span>Email this saved receipt</span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  placeholder="customer@example.com"
                  value={emailTo}
                  onChange={(event) => setEmailTo(event.target.value)}
                  disabled={emailBusy}
                  aria-label="Customer email address"
                />
                <button
                  type="button"
                  onClick={handleEmailReceipt}
                  disabled={emailBusy}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-slate-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                >
                  <Mail size={18} /> {emailBusy ? 'Sending…' : 'Send receipt'}
                </button>
              </div>
            </label>
            <p className="mt-2 text-xs text-slate-500">Sent from {emailStatus.from}. The sale is already recorded; emailing does not change the payment, stock or receipt number.</p>
            {emailNotice && <p role="status" className="mt-2 text-xs font-semibold text-slate-800">{emailNotice}</p>}
          </div>
        )}

        {/* Receipt Content */}
        <div className="flex-1 overflow-y-auto p-8 print:p-0 print:overflow-visible">
          <div id="receipt-content" className="max-w-md mx-auto space-y-8">
            {safeOrder?._pending_sync === true && (
              <div className="border-2 border-dashed border-amber-500 bg-amber-50 px-4 py-3 text-center text-xs font-black uppercase tracking-widest text-amber-800 print:hidden">
                PROVISIONAL — PENDING SERVER CONFIRMATION
              </div>
            )}
            {localAuthority && safeOrder?.receipt_number && !receiptSeriesValid && (
              <div role="alert" className="border border-amber-300 bg-amber-50 px-4 py-3 text-center text-xs font-semibold text-amber-900 print:hidden">
                This saved sale has no verified receipt prefix. Refresh Sales before printing or saving it.
              </div>
            )}
            
            {/* Bar/business identity */}
            <div className="text-center space-y-2">
              {logo && <img src={logo} alt="Logo" className="h-16 mx-auto mb-4 object-contain" />}
              <h1 className="text-2xl font-black text-slate-900 tracking-tight">{lodgeName}</h1>
              {companyName && <p className="text-sm font-semibold text-slate-500">{companyName}</p>}
              <div className="text-xs text-slate-400 font-medium space-y-1">
                {address && <p>{address}</p>}
                {(phone || email) && <p>{[phone, email].filter(Boolean).join(' • ')}</p>}
                {settings?.website && <p>{settings.website}</p>}
                {vatNumber && <p className="pt-1">VAT No: {vatNumber}</p>}
              </div>
            </div>

            {/* Meta Info */}
            <div className="grid grid-cols-2 gap-4 py-6 border-y border-slate-100 text-sm">
              <div className="space-y-1">
                <p className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Receipt No</p>
                <p className="font-bold text-slate-800">{receiptNo}</p>
              </div>
              <div className="space-y-1 text-right">
                <p className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Date</p>
                <p className="font-bold text-slate-800">{formatDateTime(orderDate)}</p>
              </div>
              <div className="space-y-1">
                <p className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Customer</p>
                <p className="font-bold text-slate-800">{guestLabel}</p>
              </div>
              <div className="space-y-1 text-right">
                <p className="text-slate-400 font-semibold uppercase tracking-wider text-[10px]">Method</p>
                <p className="font-bold text-slate-800 uppercase tracking-tight">{tenderLabel}</p>
              </div>
            </div>

            {/* Items Table */}
            <table className="w-full text-sm">
              <thead className="text-slate-400 border-b border-slate-100">
                <tr>
                  <th className="py-2 text-left font-semibold uppercase tracking-wider text-[10px]">Item</th>
                  <th className="py-2 text-center font-semibold uppercase tracking-wider text-[10px]">Qty</th>
                  <th className="py-2 text-right font-semibold uppercase tracking-wider text-[10px]">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {orderItems.map((item, idx) => {
                  const line = item || {}
                  const modifiers = Array.isArray(line.modifiers) ? line.modifiers : []
                  return (
                  <tr key={idx}>
                    <td className="py-3 pr-4">
                      <p className="font-bold text-slate-800">{line.item_name || 'Item'}</p>
                      <p className="text-xs text-slate-400 font-medium">
                        {recordedMoney(line.unit_price) === null ? 'Unit price unavailable' : `${currency} ${recordedMoney(line.unit_price).toFixed(2)} ea`}
                      </p>
                      {(modifiers.length > 0 || line.item_notes) && (
                        <p className="mt-1 text-xs font-semibold text-slate-500">
                          {[...modifiers.map((mod) => mod?.name), line.item_notes].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </td>
                    <td className="py-3 text-center font-bold text-slate-800">
                      {line.quantity ?? '—'}
                    </td>
                    <td className="py-3 text-right font-black text-slate-900">
                      {itemLineTotal(line, localAuthority) === null ? 'Amount unavailable' : `${currency} ${itemLineTotal(line, localAuthority).toFixed(2)}`}
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>

            {/* Totals */}
            <div className="space-y-3 pt-4 border-t-2 border-slate-900 border-dotted">
              {displayGrossSubtotal !== null && displayGrossSubtotal > 0 && (
                <div className="flex justify-between text-sm font-semibold text-slate-500">
                  <span>Items before discount</span>
                  <span>{currency} {displayGrossSubtotal.toFixed(2)}</span>
                </div>
              )}
              {inclusiveTax && displayGrossSubtotal === null && (
                <div className="flex justify-between text-sm font-semibold text-amber-700">
                  <span>Items before discount</span><span>Amount unavailable</span>
                </div>
              )}
              {displayDiscount !== null && displayDiscount > 0 && (
                <div className="flex justify-between text-sm font-semibold text-emerald-700">
                  <span>Discount</span>
                  <span>-{currency} {displayDiscount.toFixed(2)}</span>
                </div>
              )}
              {inclusiveTax && displayDiscount === null && (
                <div className="flex justify-between text-sm font-semibold text-amber-700">
                  <span>Discount</span><span>Amount unavailable</span>
                </div>
              )}
              {displayTax !== null && displayTax > 0 && (
                <div className="flex justify-between text-sm font-semibold text-slate-500">
                  <span>{taxLabel}</span>
                  <span>{currency} {displayTax.toFixed(2)}</span>
                </div>
              )}
              {Number(safeOrder.tip_total || 0) > 0 && (
                <div className="flex justify-between text-sm font-semibold text-slate-500">
                  <span>Tip</span>
                  <span>{currency} {Number(safeOrder.tip_total || 0).toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-slate-500 font-bold uppercase tracking-widest text-xs">Total Amount</span>
                <span className="text-2xl font-black text-slate-950">
                  {recordedOrderTotal === null ? 'Amount unavailable' : `${currency} ${recordedOrderTotal.toFixed(2)}`}
                </span>
              </div>
              {payments.length > 0 && (
                <div className="border-t border-slate-100 pt-3">
                  <p className="mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-400">Payments</p>
                  {payments.map((payment, idx) => {
                    const row = payment || {}
                    return (
                    <div key={idx} className="flex justify-between text-xs font-semibold text-slate-600">
                      <span>
                        {row.method || 'Payment'}
                        {row.reference && <span className="ml-2 text-[10px] font-medium text-slate-400">Ref {row.reference}</span>}
                      </span>
                      <span>{recordedMoney(row.amount) === null ? 'Amount unavailable' : `${currency} ${recordedMoney(row.amount).toFixed(2)}`}</span>
                    </div>
                    )
                  })}
                </div>
              )}
              {/* Cash tendering aids: display-only, recorded at sale time on
                  this terminal. Absent values render nothing and are never
                  back-filled from the allocation. */}
              {safeOrder?.cash_received != null && Number.isFinite(Number(safeOrder.cash_received)) && (
                <div className="border-t border-slate-100 pt-3">
                  <div className="flex justify-between text-xs font-semibold text-slate-600">
                    <span>Cash received</span>
                    <span>{currency} {Number(safeOrder.cash_received).toFixed(2)}</span>
                  </div>
                  {safeOrder?.change_due != null && Number.isFinite(Number(safeOrder.change_due)) && (
                    <div className="flex justify-between text-xs font-black text-slate-800">
                      <span>Change</span>
                      <span>{currency} {Number(safeOrder.change_due).toFixed(2)}</span>
                    </div>
                  )}
                  {/* Operator nudge: screen only, never printed on the customer copy. */}
                  <p className="pt-2 text-center text-xs font-bold text-amber-700 print:hidden">Please close the cash drawer.</p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="text-center pt-8 space-y-3">
              {localAuthority && !footerSnapshotValid && <div role="status" className="inline-block border border-amber-200 bg-amber-50 px-4 py-2">
                <p className="text-xs font-bold text-amber-900">{footerSnapshotUnknown
                  ? 'This saved receipt has no footer snapshot. Its original footer cannot be reproduced, so reprints omit it.'
                  : localFooterRead.saleId === localSaleId && localFooterRead.status === 'loading'
                    ? 'Checking the saved receipt footer…'
                    : localFooterRead.saleId === localSaleId && localFooterRead.status === 'error'
                      ? 'The footer preview could not be verified. Print and PDF will recheck the saved receipt and show an error if it cannot be confirmed.'
                      : 'Checking the saved receipt footer…'}</p>
              </div>}
              {(settings?.authority_mode !== 'bar_local' || receiptFooter) && <div className="inline-block px-4 py-2 bg-slate-50 rounded-full">
                <p className="text-xs font-bold text-slate-500">{localAuthority ? receiptFooter : 'Thank you for your business!'}</p>
              </div>}
              <p className="text-[10px] text-slate-300 font-medium">Generated by Tsa Bonno HospitalityOS</p>
            </div>

          </div>
        </div>

        {/* Next-sale CTAs — Till only passes these; other receipt callers keep Close alone. */}
        {(onNewSale || onRepeatSale) && (
          <div className="flex flex-col gap-2 border-t border-slate-100 p-4 print:hidden sm:flex-row sm:justify-end">
            {onRepeatSale && (
              <button
                type="button"
                onClick={onRepeatSale}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition-colors hover:bg-slate-50"
              >
                Same again
              </button>
            )}
            {onNewSale && (
              <button
                type="button"
                onClick={onNewSale}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-emerald-700"
              >
                New sale
              </button>
            )}
          </div>
        )}
      </div>

    </div>
  )
}
