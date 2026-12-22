// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { ArrowLeft, Check, Clock, Maximize, Minimize2, Monitor, RefreshCw, Utensils, X } from 'lucide-react'
import { useAuth, useSettings } from '../app-context'
import { isRestaurantOnly } from '../../../shared/propertyTypes'
import { createLocalHposDisplaysApi } from './hospitality-pos/bar-local/hposDisplaysApi'

const DISPLAY_REFRESH_MS = 5000
const LOCAL_DISPLAY_STALE_MS = 45000
const currencyFallback = 'P'

/** @typedef {import('react').ReactNode} POSDisplayReactNode */
/** @typedef {{item_name?: string|null, quantity?: number|string|null, unit_price?: number|string|null, modifiers?: Array<{name?: string|null}>, item_notes?: string|null}} POSDisplayItemExpectedView */
/**
 * `pos:getTickets` forwards `getPosTickets` rows selected by `POS_TICKET_SELECT`
 * or rows from the local ticket cache. The array check below validates only
 * the outer container; ticket JSON and nested `items` remain expected data.
 * @typedef {{id: string, status: string, station: string, created_at: string, table_name?: POSDisplayReactNode, tab_name?: POSDisplayReactNode, waiter_name?: POSDisplayReactNode, notes?: POSDisplayReactNode, version?: number|null, items: POSDisplayItemExpectedView[]}} POSDisplayPrepTicketExpectedView
 */
/**
 * `pos:getCustomerDisplay` returns the cached snapshot after a top-level object
 * check only. These field views follow the `POS.jsx` snapshot producer and the
 * local display adapter; nested values are not validated by this declaration.
 * The local adapter checks Date.parse(String(created_at)); its SQLite timestamp
 * is expected string data, not a runtime-validated Date value.
 * @typedef {Record<string, unknown> & {table_name: POSDisplayReactNode, staff_name: POSDisplayReactNode, items: unknown, created_at: unknown, source: unknown, estimated: unknown, subtotal: unknown, discount_total: unknown, tax_total: unknown, tip_total: unknown, total: unknown, change_due: unknown, message: POSDisplayReactNode}} POSDisplayCustomerExpectedView
 */
/** This IPC result is an expected view of local/cloud producer envelopes; the renderer does not validate the result. */
/** @typedef {{success?: unknown, error?: string|null|undefined}} POSDisplayTicketStatusExpectedView */
/** @typedef {{message?: string|null|undefined}} POSDisplayRejectedErrorExpectedView */
/** @typedef {'preparing'|'ready'|'served'} POSDisplayNextTicketStatus */
/** @typedef {'new'|'preparing'|'ready'} POSDisplayTicketLane */

/** @param {unknown} value */
const fmt = (value) => Number(value || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** @param {string|number|null|undefined} value @param {number} [now] */
function formatElapsed(value, now = Date.now()) {
  const started = new Date(value || now).getTime()
  if (!Number.isFinite(started)) return '0m'
  const minutes = Math.max(0, Math.floor((now - started) / 60000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

/** @param {string} status */
function statusTone(status) {
  if (status === 'ready') return 'border-emerald-400 bg-emerald-500 text-white'
  if (status === 'preparing') return 'border-blue-400 bg-blue-500 text-white'
  return 'border-amber-400 bg-amber-400 text-slate-950'
}

/** @param {POSDisplayPrepTicketExpectedView[]} [tickets] @returns {POSDisplayPrepTicketExpectedView[]} */
function filterActiveTickets(tickets = []) {
  return tickets.filter((ticket) => !['served', 'cancelled'].includes(String(ticket.status || '').toLowerCase()))
}

/** Full-screen display routes sit outside the HPOS dock — always provide an exit. */
function useDisplayExitPath() {
  const { settings } = useSettings()
  const propertyType = settings?.property_type || settings?.business_type || 'lodge'
  return isRestaurantOnly(propertyType) ? '/hpos/pos' : '/pos'
}

/** @param {{title: string, subtitle?: POSDisplayReactNode, children: POSDisplayReactNode, right?: POSDisplayReactNode, exitLabel?: string, onExit?: (() => void)|undefined}} props */
function DisplayShell({ title, subtitle, children, right, exitLabel = 'Exit display', onExit }) {
  const { settings } = useSettings()
  const navigate = useNavigate()
  const [displayFullScreen, setDisplayFullScreen] = useState(false)
  const toggleDisplayFullScreen = async () => {
    try {
      const result = await window.api?.barLocal?.toggleFullScreen?.()
      if (result?.success === true && typeof result.fullScreen === 'boolean') setDisplayFullScreen(result.fullScreen)
    } catch { /* icon state stays as last confirmed */ }
  }

  useEffect(() => {
    let active = true
    window.api?.barLocal?.toggleFullScreen?.({ stateOnly: true })
      .then((result) => { if (active && result?.success === true && typeof result.fullScreen === 'boolean') setDisplayFullScreen(result.fullScreen) })
      .catch(() => {})
    return () => { active = false }
  }, [])
  const defaultExit = useDisplayExitPath()

  const handleExit = useCallback(() => {
    if (typeof onExit === 'function') {
      onExit()
      return
    }
    // Always leave display routes explicitly — history.back can leave the
    // operator stuck on a full-screen board with no HPOS dock.
    navigate(defaultExit, { replace: true })
  }, [defaultExit, navigate, onExit])

  useEffect(() => {
    /** @param {KeyboardEvent} event */
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleExit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleExit])

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="flex min-h-screen flex-col">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 bg-slate-900 px-6 py-4 sm:px-8 sm:py-5">
          <div className="flex min-w-0 items-start gap-3 sm:gap-4">
            <button
              type="button"
              onClick={handleExit}
              className="mt-1 inline-flex shrink-0 items-center gap-2 rounded-2xl border border-white/15 bg-white/10 px-3 py-2.5 text-sm font-bold text-white transition hover:bg-white/20 active:scale-[0.98] sm:px-4"
              title={`${exitLabel} (Esc)`}
              aria-label={exitLabel}
            >
              <ArrowLeft size={18} />
              <span className="hidden sm:inline">{exitLabel}</span>
            </button>
            <div className="min-w-0">
              <p className="text-sm font-bold uppercase tracking-[0.22em] text-orange-300">{settings?.lodge_name || settings?.company_name || 'Tsa Bonno Restaurant & Bar POS'}</p>
              <h1 className="mt-1 truncate text-3xl font-bold sm:text-4xl">{title}</h1>
              {subtitle ? <p className="mt-1 text-sm text-slate-300 sm:text-base">{subtitle}</p> : null}
              <p className="mt-1 text-xs text-slate-500">Press Esc to leave this board</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {right}
            {settings?.authority_mode === 'bar_local' && typeof window.api?.barLocal?.toggleFullScreen === 'function' && (
              <button
                type="button"
                onClick={() => void toggleDisplayFullScreen()}
                aria-label={displayFullScreen ? 'Exit full screen' : 'Full screen'}
                title={displayFullScreen ? 'Exit full screen (F11)' : 'Full screen (F11)'}
                className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-white/10 text-white transition hover:bg-white/20 active:scale-[0.98]"
              >
                {displayFullScreen ? <Minimize2 size={16} /> : <Maximize size={16} />}
              </button>
            )}
            <button
              type="button"
              onClick={handleExit}
              className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-sm font-black text-slate-950 transition hover:bg-slate-100 active:scale-[0.98] sm:px-5"
            >
              <X size={16} />
              Exit
            </button>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-auto p-6 pb-28">{children}</main>
        {/* Touch-friendly sticky exit — display routes have no app dock. */}
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4">
          <button
            type="button"
            onClick={handleExit}
            className="pointer-events-auto inline-flex min-h-[52px] min-w-[220px] items-center justify-center gap-2 rounded-2xl bg-white px-6 py-3 text-base font-black text-slate-950 shadow-[0_16px_40px_rgba(0,0,0,0.45)] transition hover:bg-slate-100 active:scale-[0.98]"
          >
            <ArrowLeft size={18} />
            {exitLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function CustomerDisplay() {
  const navigate = useNavigate()
  const exitPath = useDisplayExitPath()
  const { settings } = useSettings()
  const { user } = useAuth()
  const currency = settings?.currency || currencyFallback
  // A local Bar presents its own customer display feed; the desktop POS cache
  // belongs to the cloud workspace.
  const localAuthority = settings?.authority_mode === 'bar_local'
  const localDisplaysApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createLocalHposDisplaysApi(window.api?.barLocal, { outletId: settings?.outlet_id, deviceId: settings?.device_id })
    } catch {
      return null
    }
  }, [localAuthority, settings?.outlet_id, settings?.device_id])
  const [display, setDisplay] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshFailures, setRefreshFailures] = useState(0)
  const [lastConfirmedAt, setLastConfirmedAt] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [welcomeMessage, setWelcomeMessage] = useState('')
  const displayReadSequence = useRef(0)

  const displayScopeKey = JSON.stringify([localAuthority ? 'bar_local' : 'cloud', settings?.outlet_id || '', settings?.device_id || ''])

  const load = useCallback(async () => {
    const requestId = ++displayReadSequence.current
    try {
      const row = localDisplaysApi
        ? await localDisplaysApi.readCustomerDisplay()
        : await window.api?.pos?.getCustomerDisplay?.()
      // A slow earlier poll must never overwrite a newer customer's
      // display: only the latest read started for this scope may publish.
      if (requestId !== displayReadSequence.current) return
      setDisplay(row || null)
      setRefreshFailures(0)
      setLastConfirmedAt(Date.now())
    } catch {
      if (requestId !== displayReadSequence.current) return
      // Keep the last confirmed display, but never present it as live.
      setRefreshFailures((count) => count + 1)
    } finally {
      if (requestId === displayReadSequence.current) setLoading(false)
    }
  }, [localDisplaysApi])

  useEffect(() => {
    let active = true
    if (localDisplaysApi) {
      // The welcome line is this POS computer's own saved device preference.
      Promise.resolve(window.api?.barLocal?.query?.('device.till_profile', { outlet_id: settings?.outlet_id }))
        .then((result) => {
          const message = result?.data?.preferences?.display_welcome_message
          if (active && message) setWelcomeMessage(String(message))
        }).catch(() => {})
      return () => { active = false }
    }
    Promise.resolve(window.api?.pos?.getHardwareSettings?.()).then((hardware) => {
      if (active && hardware && typeof hardware === 'object' && hardware.display_welcome_message) {
        setWelcomeMessage(String(hardware.display_welcome_message))
      }
    }).catch(() => {})
    return () => { active = false }
  }, [localDisplaysApi, settings?.outlet_id])

  useEffect(() => {
    // Scope change (new outlet/device/authority): clear the previous
    // customer's display immediately and invalidate in-flight reads, so a
    // denied or slow read for the new scope can never keep showing the
    // previous customer's totals as if they were the current customer's.
    displayReadSequence.current += 1
    setDisplay(null)
    setLoading(true)
    setRefreshFailures(0)
    setLastConfirmedAt(null)
    setWelcomeMessage('')
  }, [displayScopeKey])

  useEffect(() => {
    load()
    const interval = window.setInterval(load, DISPLAY_REFRESH_MS)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      displayReadSequence.current += 1
      window.clearInterval(interval)
      window.clearInterval(clock)
    }
  }, [load])

  /** The cache/local array guard checks the container only; nested item values remain expected POS snapshot data. */
  const items = /** @type {POSDisplayItemExpectedView[]} */ (Array.isArray(display?.items) ? display.items : [])
  const displayAgeMs = display?.created_at ? now - Date.parse(String(display.created_at)) : 0
  const localDisplayStale = localAuthority && Boolean(display) && (!Number.isFinite(displayAgeMs) || displayAgeMs > LOCAL_DISPLAY_STALE_MS)
  const hasOrder = items.length > 0 && !localDisplayStale

  return (
    <DisplayShell
      title="Customer Display"
      subtitle={localDisplayStale ? 'Standby — waiting for a current Till update' : hasOrder ? (display?.table_name ? `Table ${display.table_name}` : 'Current order') : 'Ready for the next customer'}
      exitLabel="Back to POS"
      onExit={() => navigate(exitPath, { replace: true })}
      right={<div className="text-right text-sm text-slate-300">{new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>}
    >
      {refreshFailures >= 2 && (
        <p role="status" className="mb-4 rounded-2xl border border-amber-300/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          Showing the last confirmed display{lastConfirmedAt ? ` from ${new Date(lastConfirmedAt).toLocaleTimeString()}` : ''} — refreshing is struggling, trying again automatically.
        </p>
      )}
      {loading ? (
        <div className="flex min-h-[70vh] items-center justify-center text-slate-300">
          <RefreshCw className="mr-3 animate-spin" /> Loading display
        </div>
      ) : localDisplayStale ? (
        <div className="flex min-h-[70vh] flex-col items-center justify-center rounded-3xl border border-amber-300/30 bg-amber-500/10 text-center">
          <Monitor size={58} className="text-amber-200" />
          <h2 className="mt-5 text-4xl font-bold">Standby</h2>
          <p className="mt-3 max-w-xl text-xl text-slate-200">This display has not received a current update from the Till. It is hiding the old order until the Till sends fresh information.</p>
          <p className="mt-2 text-base text-slate-300">Last update: {/** `localDisplayStale` requires a truthy display; the SQL timestamp remains expected, unvalidated data. */ new Date(/** @type {string|number|undefined} */ (display?.created_at)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
          <button type="button" onClick={load} className="mt-5 rounded-xl bg-white px-5 py-3 font-bold text-slate-950">Refresh display</button>
        </div>
      ) : hasOrder ? (
        <div className="grid min-h-[70vh] gap-6 lg:grid-cols-[1fr_26rem]">
          <section className="rounded-3xl border border-white/10 bg-white/[0.04] p-6">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-2xl font-bold">Your Order</h2>
              {display?.staff_name ? <span className="rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-slate-200">Served by {display.staff_name}</span> : null}
            </div>
            <div className="space-y-3">
              {items.map((item, index) => (
                <div key={`${item.item_name}-${index}`} className="rounded-2xl border border-white/10 bg-slate-900/80 p-5">
                  <div className="flex items-start justify-between gap-6">
                    <div className="min-w-0">
                      <p className="truncate text-2xl font-bold">{item.item_name}</p>
              {(item.modifiers && item.modifiers.length > 0 || item.item_notes) ? (
                        <p className="mt-2 text-base font-semibold text-amber-200">
                          {[...(item.modifiers || []).map((mod) => mod.name), item.item_notes].filter(Boolean).join(' - ')}
                        </p>
                      ) : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-xl font-bold">x{Number(item.quantity || 0)}</p>
                      <p className="mt-1 text-lg text-slate-300">{currency} {fmt(Number(item.quantity || 0) * Number(item.unit_price || 0))}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <aside className="flex flex-col justify-end rounded-3xl border border-emerald-400/30 bg-emerald-500/10 p-6">
            <div className="space-y-4 text-xl">
              <div className="flex justify-between text-slate-200"><span>Subtotal</span><strong>{currency} {fmt(display?.subtotal)}</strong></div>
              {Number(display?.discount_total || 0) > 0 ? <div className="flex justify-between text-amber-200"><span>Discount</span><strong>-{currency} {fmt(display?.discount_total)}</strong></div> : null}
              {Number(display?.tax_total || 0) > 0 ? <div className="flex justify-between text-slate-200"><span>Tax</span><strong>{currency} {fmt(display?.tax_total)}</strong></div> : null}
              {Number(display?.tip_total || 0) > 0 ? <div className="flex justify-between text-slate-200"><span>Tip</span><strong>{currency} {fmt(display?.tip_total)}</strong></div> : null}
            </div>
            <div className="mt-8 border-t border-white/10 pt-6">
              {display?.estimated ? (
                <p className="mb-2 text-base font-bold text-amber-200">Order preview — confirmed total appears after payment</p>
              ) : null}
              <p className="text-lg font-bold uppercase tracking-[0.18em] text-emerald-200">{display?.estimated ? 'Estimated total' : 'Total Due'}</p>
              <p className="mt-2 text-6xl font-black">{display?.estimated ? '—' : `${currency} ${fmt(display?.total)}`}</p>
            </div>
            {display?.change_due != null && Number.isFinite(Number(display.change_due)) ? (
              <div className="mt-6 rounded-2xl border border-amber-300/40 bg-amber-400/10 p-5 text-center">
                {display?.message ? <p className="text-xl font-bold text-amber-100">{display.message}</p> : null}
                <p className="mt-2 text-lg font-bold uppercase tracking-[0.18em] text-amber-200">Change due</p>
                <p className="mt-1 text-5xl font-black">{currency} {fmt(display.change_due)}</p>
              </div>
            ) : null}
          </aside>
        </div>
      ) : (
        <div className="flex min-h-[70vh] flex-col items-center justify-center rounded-3xl border border-white/10 bg-white/[0.03] text-center">
          <Monitor size={58} className="text-emerald-300" />
          <h2 className="mt-5 text-4xl font-bold">Welcome</h2>
          {welcomeMessage ? (
            <p className="mt-3 max-w-xl text-2xl font-semibold text-amber-100">{welcomeMessage}</p>
          ) : null}
          <p className="mt-3 max-w-xl text-xl text-slate-300">Your order will appear here as items are added at the POS.</p>
        </div>
      )}
    </DisplayShell>
  )
}

/** @param {{ticket: POSDisplayPrepTicketExpectedView, now: number, onStatus: (ticket: POSDisplayPrepTicketExpectedView, status: POSDisplayNextTicketStatus) => void|Promise<void>}} props */
function TicketCard({ ticket, now, onStatus }) {
  const status = String(ticket.status || 'new').toLowerCase()
  return (
    <article className={`flex min-h-[22rem] flex-col rounded-3xl border-2 p-5 shadow-2xl ${statusTone(status)}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-3xl font-black">{ticket.table_name || ticket.tab_name || 'POS order'}</p>
          <p className="mt-2 flex items-center gap-2 text-base font-bold opacity-80">
            <Clock size={18} /> {formatElapsed(ticket.created_at, now)}
          </p>
        </div>
        <span className="rounded-full bg-black/20 px-4 py-2 text-sm font-black uppercase tracking-[0.16em]">{status}</span>
      </div>
      {ticket.waiter_name ? <p className="mt-3 text-base font-bold opacity-80">Served by {ticket.waiter_name}</p> : null}
      <div className="mt-5 flex-1 space-y-3">
        {(ticket.items || []).map((item, index) => (
          <div key={`${item.item_name}-${index}`} className="rounded-2xl bg-black/18 px-4 py-3">
            <div className="flex justify-between gap-4">
              <span className="text-2xl font-black">{item.item_name}</span>
              <span className="text-2xl font-black">x{item.quantity}</span>
            </div>
            {(item.modifiers && item.modifiers.length > 0 || item.item_notes) ? (
              <p className="mt-2 text-lg font-black text-white">
                {[...(item.modifiers || []).map((mod) => mod.name), item.item_notes].filter(Boolean).join(' - ')}
              </p>
            ) : null}
          </div>
        ))}
      </div>
      {ticket.notes ? <p className="mt-4 rounded-2xl bg-black/18 px-4 py-3 text-lg font-bold">{ticket.notes}</p> : null}
      <div className="mt-5 grid grid-cols-2 gap-3">
        {status !== 'preparing' ? (
          <button type="button" onClick={() => onStatus(ticket, 'preparing')} className="rounded-2xl bg-white px-5 py-4 text-lg font-black text-slate-950 shadow-lg active:scale-[0.99]">
            Preparing
          </button>
        ) : null}
        {status !== 'ready' ? (
          <button type="button" onClick={() => onStatus(ticket, 'ready')} className="rounded-2xl bg-white px-5 py-4 text-lg font-black text-emerald-700 shadow-lg active:scale-[0.99]">
            Ready
          </button>
        ) : null}
        <button type="button" onClick={() => onStatus(ticket, 'served')} className="rounded-2xl bg-slate-950 px-5 py-4 text-lg font-black text-white shadow-lg active:scale-[0.99]">
          <Check className="mr-2 inline" size={20} /> Close
        </button>
      </div>
    </article>
  )
}

/** @param {{station?: string}} props */
export function PrepDisplay({ station = 'kitchen' }) {
  const navigate = useNavigate()
  const exitPath = useDisplayExitPath()
  const { settings } = useSettings()
  // The local Bar board reads and updates its own prep tickets.
  const localDisplaysApi = useMemo(() => {
    if (settings?.authority_mode !== 'bar_local') return null
    try {
      return createLocalHposDisplaysApi(window.api?.barLocal, { outletId: settings?.outlet_id, deviceId: settings?.device_id })
    } catch {
      return null
    }
  }, [settings?.authority_mode, settings?.outlet_id, settings?.device_id])
  const [tickets, setTickets] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshFailures, setRefreshFailures] = useState(0)
  const [lastConfirmedAt, setLastConfirmedAt] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [busyId, setBusyId] = useState('')
  const [boardError, setBoardError] = useState('')
  const ticketReadSequence = useRef(0)
  const isBar = station === 'bar'
  const title = isBar ? 'Bar board' : 'Kitchen board'
  const exitLabel = isBar ? 'Back to sell' : 'Back to POS'

  const load = useCallback(async () => {
    const requestId = ++ticketReadSequence.current
    try {
      const rows = localDisplaysApi
        ? await localDisplaysApi.listTickets({ station, status: 'active' })
        : await window.api?.pos?.getTickets?.({ station, status: 'active' })
      // A slow earlier read must never overwrite a newer station/scope view.
      if (requestId !== ticketReadSequence.current) return
      setTickets(filterActiveTickets(rows || []))
      setRefreshFailures(0)
      setLastConfirmedAt(Date.now())
      setBoardError('')
    } catch (error) {
      if (requestId !== ticketReadSequence.current) return
      setRefreshFailures((count) => count + 1)
      setBoardError((/** @type {{message?: string}|null|undefined} */ (error))?.message || 'The prep board could not be refreshed.')
    } finally {
      if (requestId === ticketReadSequence.current) setLoading(false)
    }
  }, [station, localDisplaysApi])

  useEffect(() => {
    // Station/scope change: clear the previous board immediately and
    // invalidate in-flight reads so the other station's tickets can never
    // flash (or stick) on this board from a delayed earlier read.
    ticketReadSequence.current += 1
    setTickets([])
    setLoading(true)
    setBoardError('')
    setRefreshFailures(0)
    setLastConfirmedAt(null)
  }, [station, localDisplaysApi])

  useEffect(() => {
    load()
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, DISPLAY_REFRESH_MS)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    const handleVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', handleVisible)
    return () => {
      ticketReadSequence.current += 1
      window.clearInterval(interval)
      window.clearInterval(clock)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [load])

  const grouped = useMemo(() => {
    /** @type {Record<POSDisplayTicketLane, POSDisplayPrepTicketExpectedView[]>} */
    const buckets = { new: [], preparing: [], ready: [] }
    tickets.forEach((ticket) => {
      const status = String(ticket.status || 'new').toLowerCase()
      if (status === 'ready') buckets.ready.push(ticket)
      else if (status === 'preparing') buckets.preparing.push(ticket)
      else buckets.new.push(ticket)
    })
    return buckets
  }, [tickets])

  /** @param {POSDisplayPrepTicketExpectedView} ticket @param {POSDisplayNextTicketStatus} status */
  const updateStatus = async (ticket, status) => {
    if (busyId) return
    setBusyId(ticket.id)
    setBoardError('')
    try {
      const result = localDisplaysApi
        // Version-checked local command: the board must not blind-write.
        ? await localDisplaysApi.setTicketStatus({ ticketId: ticket.id, status, version: ticket.version })
        : await window.api?.pos?.updateTicketStatus?.(ticket.id, status)
      if (result?.success !== false) await load()
    } catch (error) {
      setBoardError((/** @type {{message?: string}|null|undefined} */ (error))?.message || 'The ticket change could not be confirmed. Refresh and retry the same action.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <DisplayShell
      title={title}
      subtitle={isBar ? 'Live drink tickets — exit anytime to keep selling' : 'Live prep board — exit anytime to return to POS'}
      exitLabel={exitLabel}
      onExit={() => navigate(exitPath, { replace: true })}
      right={<button type="button" onClick={load} className="inline-flex items-center gap-2 rounded-2xl border border-white/20 bg-white/10 px-4 py-3 text-sm font-black text-white hover:bg-white/20 sm:px-5"><RefreshCw size={16} /> Refresh</button>}
    >
      {boardError ? (
        <p role="alert" className="mb-4 rounded-2xl border border-red-300/40 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          {boardError}
        </p>
      ) : null}
      {refreshFailures >= 2 && (
        <p role="status" className="mb-4 rounded-2xl border border-amber-300/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-200">
          Showing the last confirmed tickets{lastConfirmedAt ? ` from ${new Date(lastConfirmedAt).toLocaleTimeString()}` : ''} — refreshing is struggling, trying again automatically.
        </p>
      )}
      {loading ? (
        <div className="flex min-h-[70vh] items-center justify-center text-slate-300">
          <RefreshCw className="mr-3 animate-spin" /> Loading tickets
        </div>
      ) : tickets.length === 0 ? (
        <div className="flex min-h-[70vh] flex-col items-center justify-center rounded-3xl border border-white/10 bg-white/[0.03] text-center">
          <Utensils size={58} className="text-emerald-300" />
          <h2 className="mt-5 text-4xl font-bold">No open tickets</h2>
          <p className="mt-3 max-w-xl text-xl text-slate-300">New POS orders for this station will appear here automatically.</p>
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-3">
          {/** @type {Array<[POSDisplayTicketLane, string]>} */ ([
            ['new', 'New'],
            ['preparing', 'Preparing'],
            ['ready', 'Ready']
          ]).map(([key, label]) => (
            <section key={key} className="min-h-[70vh] rounded-3xl border border-white/10 bg-white/[0.03] p-4">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-2xl font-black">{label}</h2>
                <span className="rounded-full bg-white/10 px-3 py-1 text-sm font-bold text-slate-200">{grouped[key].length}</span>
              </div>
              <div className="space-y-4">
                {grouped[key].map((ticket) => (
                  <div key={ticket.id} className={busyId === ticket.id ? 'pointer-events-none opacity-60' : ''}>
                    <TicketCard ticket={ticket} now={now} onStatus={updateStatus} />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </DisplayShell>
  )
}
