import { createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, BarChart3, Check, ChevronDown, Clock3, Copy, Link2, LogOut, RefreshCw, ShoppingBag, TrendingUp } from 'lucide-react'
import {
  approveBarOwnerLink,
  classifyRestoredProjection,
  clearBarOwnerProjectionsForLink,
  clearBarOwnerSession,
  createBarOwnerEnrollment,
  getBarOwnerBars,
  getBarOwnerBriefing,
  getBarOwnerOperations,
  getBarOwnerSales,
  getBarOwnerSession,
  loadBarOwnerProjection,
  loadLatestBarOwnerProjections,
  loginBarOwner,
  projectionVerifiedAt,
  registerBarOwner,
  revokeBarOwnerLink,
  saveBarOwnerProjection,
  sameProjectionScope
} from '../lib/barOwner'
import { OWNER_VAULT_KEY, createOwnerVault, createProjectionMemory, projectionMemoryEntries, purgeLegacyOwnerProjections, scopedOwnerVaultEntries, sealOwnerVault, unlockOwnerVault, writeOwnerVault } from '../lib/barOwnerVault'
import { initialOwnerDate as businessDate, formatOwnerAmount as formatMoney } from '../lib/ownerReportFormat'
import { activateInstalledShell, hasCompleteOfflineShell } from '../lib/offlineShellClient'
import { serviceWorkerUrl } from '../lib/buildInfo'
import { selectPublishedBriefing } from '../lib/publishedBriefing'
import PublishedBriefingSummary from './PublishedBriefingSummary'

/** @param {import('../lib/barOwner').BarOwnerTransaction['event_type']} type */
function eventLabel(type) {
  return ({
    'sale.committed': 'Sale committed',
    'sale.returned': 'Return',
    'sale.voided': 'Void',
    'sale.corrected_after_close': 'Post-close correction'
  })[type] || 'Bar update'
}

/** @param {{label: string, value: string, detail: string, tone: string, icon: import('lucide-react').LucideIcon}} props */
function Metric({ label, value, detail, tone, icon: Icon }) {
  return (
    <div className={`rounded-2xl border ${tone} p-4 shadow-sm`}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide opacity-80">{label}</p>
        {createElement(Icon, { size: 18, 'aria-hidden': true })}
      </div>
      <p className="mt-3 break-words text-xl font-bold tabular-nums sm:text-2xl">{value}</p>
      <p className="mt-1 text-xs opacity-75">{detail}</p>
    </div>
  )
}

/** @param {{days: import('../lib/barOwner').BarOwnerDay[]}} props */
function SalesChart({ days }) {
  const points = useMemo(() => days.map((day) => ({
    date: day.business_date,
    gross: Number(day.gross_sales),
    net: Number(day.net_sales)
  })), [days])
  const max = Math.max(1, ...points.flatMap((point) => [point.gross, point.net]))
  const width = Math.max(360, points.length * 30)
  const height = 188
  const pad = { top: 14, right: 12, bottom: 28, left: 12 }
  const plotWidth = width - pad.left - pad.right
  const plotHeight = height - pad.top - pad.bottom
  /** @param {number} index */
  const x = (index) => pad.left + (points.length <= 1 ? plotWidth / 2 : index * plotWidth / (points.length - 1))
  /** @param {number} value */
  const y = (value) => pad.top + plotHeight - Math.max(0, value / max) * plotHeight
  const netPath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${x(index)} ${y(point.net)}`).join(' ')
  const grossPath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${x(index)} ${y(point.gross)}`).join(' ')
  const labelIndexes = points.length <= 7 ? points.map((_, index) => index) : [0, Math.round((points.length - 1) / 2), points.length - 1]

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" aria-labelledby="bar-sales-chart-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="bar-sales-chart-title" className="font-bold text-slate-900">Sales and adjustments</h2>
          <p className="mt-1 text-xs text-slate-500">Gross receipts and net receipts by local business date</p>
        </div>
        <div className="flex gap-4 text-xs font-medium text-slate-600" aria-label="Chart legend">
          <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-full bg-emerald-500" />Gross receipts</span>
          <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-full bg-blue-600" />Net receipts</span>
        </div>
      </div>
      {points.length === 0 ? (
        <div className="mt-4 rounded-xl bg-slate-50 p-6 text-center text-sm text-slate-500">No received sale or correction events in this date range.</div>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto" role="img" aria-label={`Daily gross and net receipts across ${points.length} business dates. The exact values are available in the table below.`}>
            <svg viewBox={`0 0 ${width} ${height}`} className="bar-projection-chart min-w-full" style={{ minWidth: `${Math.min(width, 900)}px` }} aria-hidden="true" focusable="false">
              {[0.25, 0.5, 0.75, 1].map((ratio) => <line key={ratio} x1={pad.left} x2={width - pad.right} y1={y(max * ratio)} y2={y(max * ratio)} stroke="#e2e8f0" strokeDasharray="3 5" />)}
              <path d={grossPath} fill="none" stroke="#10b981" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="bar-projection-chart-gross" />
              <path d={netPath} fill="none" stroke="#2563eb" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="bar-projection-chart-net" />
              {labelIndexes.map((index) => <text key={points[index].date} x={x(index)} y={height - 7} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} fill="#64748b" fontSize="10">{points[index].date.slice(5)}</text>)}
            </svg>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[460px] border-collapse text-left text-xs">
              <caption className="sr-only">Exact daily Bar receipts, returns and other signed adjustments</caption>
              <thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 pr-3 font-semibold">Business date</th><th className="px-3 py-2 text-right font-semibold">Gross receipts</th><th className="px-3 py-2 text-right font-semibold">Signed adjustments</th><th className="py-2 pl-3 text-right font-semibold">Net receipts</th></tr></thead>
              <tbody>{days.map((day) => <tr key={day.business_date} className="border-b border-slate-100 last:border-0"><th scope="row" className="py-2 pr-3 font-medium text-slate-700">{day.business_date}</th><td className="px-3 py-2 text-right tabular-nums text-slate-700">{formatMoney(day.gross_sales)}</td><td className="px-3 py-2 text-right tabular-nums text-slate-700">{formatMoney(day.signed_adjustments)}</td><td className="py-2 pl-3 text-right font-semibold tabular-nums text-slate-900">{formatMoney(day.net_sales)}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

export default function BarOwnerProjection() {
  const reportRequest = useRef(/** @type {AbortController|null} */ (null))
  const briefingRequest = useRef(/** @type {AbortController|null} */ (null))
  const [briefingRefresh, setBriefingRefresh] = useState(0)
  const [briefingLoading, setBriefingLoading] = useState(false)
  const [briefingNotice, setBriefingNotice] = useState('')
  // Opening the page never authenticates against a public service. An owner
  // explicitly signs in online or unlocks the protected device snapshot.
  const [session, setSession] = useState(/** @type {{token:string,email:unknown}|null} */ (null))
  const projectionStore = useRef(createProjectionMemory())
  const vaultRef = useRef(/** @type {import('../lib/barOwnerVault').OwnerVault|null} */ (null))
  const vaultGeneration = useRef(0)
  const ownerEpoch = useRef(0)
  const [unlockPhrase, setUnlockPhrase] = useState('')
  const [vaultBusy, setVaultBusy] = useState(false)
  const [vaultExpiresAt, setVaultExpiresAt] = useState(0)
  const [bars, setBars] = useState(/** @type {import('../lib/barOwner').BarOwnerLink[]} */ ([]))
  const [barsLoaded, setBarsLoaded] = useState(false)
  const [selectedKey, setSelectedKey] = useState('')
  const [sales, setSales] = useState(/** @type {import('../lib/barOwner').BarOwnerSales|null} */ (null))
  const [operations, setOperations] = useState(/** @type {import('../lib/barOwner').BarOwnerOperations|null} */ (null))
  const [operationsError, setOperationsError] = useState('')
  const [briefingView, setBriefingView] = useState(/** @type {{scope:string, projection:NonNullable<ReturnType<typeof import('../lib/publishedBriefing').parsePublishedBriefing>>, stale:boolean}|null} */ (null))
  const [from, setFrom] = useState(() => businessDate(-29))
  const [to, setTo] = useState(() => businessDate())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [registerMode, setRegisterMode] = useState(false)
  const [enrollment, setEnrollment] = useState(/** @type {{code: string, expiresIn: number}|null} */ (null))
  const [copied, setCopied] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busyLink, setBusyLink] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    clearBarOwnerSession()
    try {
      if (purgeLegacyOwnerProjections(localStorage)) setNotice('An older unprotected owner cache was removed. Sign in online to enable protected offline access.')
    } catch { setError('Device storage is unavailable. Offline access cannot be enabled safely.') }
  }, [])
  // Last VERIFIED projection per kind, retained only for the exact scope it
  // was verified under. A failed refresh for the same scope keeps showing it
  // (labelled stale); any scope/session/revocation change clears it.
  const retainedProjection = useRef(/** @type {{scopeKey: string, sales: import('../lib/barOwner').BarOwnerSales|null, operations: import('../lib/barOwner').BarOwnerOperations|null}|null} */ (null))
  const [staleKinds, setStaleKinds] = useState({ sales: false, operations: false })
  // Projection records remain in memory until explicitly sealed into the
  // encrypted device vault. Restored records are always labelled stale.
  const projectionAccountRef = useRef(session?.email || '')
  const retainedMeta = useRef(/** @type {{sales: import('../lib/barOwner').BarOwnerStoredProjection|null, operations: import('../lib/barOwner').BarOwnerStoredProjection|null}} */ ({ sales: null, operations: null }))
  const [retainedView, setRetainedView] = useState(/** @type {typeof retainedMeta.current} */ ({ sales: null, operations: null }))
  const updateRetainedMeta = useCallback((/** @type {typeof retainedMeta.current} */ value) => {
    retainedMeta.current = value
    setRetainedView(value)
  }, [])
  // Synthetic link restored from storage only when the Bar list itself
  // cannot be fetched (offline cold start). Cleared as soon as a real Bar
  // list is authoritative; a revoked/inactive entry there purges storage.
  const [restoredBar, setRestoredBar] = useState(/** @type {import('../lib/barOwner').BarOwnerLink|null} */ (null))
  const clearProjection = useCallback(() => {
    retainedProjection.current = null
    updateRetainedMeta({ sales: null, operations: null })
    setSales(null)
    setOperations(null)
    setBriefingView(null)
    setOperationsError('')
    setStaleKinds({ sales: false, operations: false })
  }, [updateRetainedMeta])

  const persistVault = useCallback(async () => {
    const vault = vaultRef.current
    if (!vault) return
    const generation = ++vaultGeneration.current
    try {
      const entries = scopedOwnerVaultEntries(projectionMemoryEntries(projectionStore.current), vault.links, vault.accountEmail)
      const envelope = await sealOwnerVault({ ...vault, entries })
      if (generation === vaultGeneration.current && vaultRef.current === vault) writeOwnerVault(localStorage, envelope)
    } catch {
      if (generation === vaultGeneration.current) setNotice('The protected snapshot could not be saved. The previous copy was retained.')
    }
  }, [])

  const lockOwner = useCallback((erase = false) => {
    ownerEpoch.current++
    vaultGeneration.current++
    vaultRef.current = null
    setVaultExpiresAt(0)
    projectionStore.current.clear()
    projectionAccountRef.current = ''
    reportRequest.current?.abort()
    briefingRequest.current?.abort()
    clearBarOwnerSession()
    if (erase) { try { localStorage.removeItem(OWNER_VAULT_KEY) } catch { /* storage unavailable */ } }
    setSession(null); setBars([]); setBarsLoaded(false); setSelectedKey(''); setRestoredBar(null)
    setEnrollment(null); setUnlockPhrase(''); clearProjection()
  }, [clearProjection])
  // F17: a long-open screen must age into "stale" on a timer, not only when
  // the last fetch happened to say so.
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!vaultExpiresAt) return
    const timer = window.setTimeout(() => lockOwner(false), Math.max(0, vaultExpiresAt - Date.now()))
    const check = () => { if (Date.now() >= vaultExpiresAt) lockOwner(false) }
    window.addEventListener('focus', check)
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', check) }
  }, [vaultExpiresAt, lockOwner])

  /** @type {(token: string, signal?: AbortSignal) => Promise<void>} */
  const refreshBars = useCallback(async (token, signal) => {
    const epoch = ownerEpoch.current
    let next
    try { next = await getBarOwnerBars(token, signal) }
    catch (reason) {
      if (epoch === ownerEpoch.current && [401, 403].includes(/** @type {{status?:number}} */ (reason)?.status || 0)) lockOwner(true)
      throw reason
    }
    if (signal?.aborted || epoch !== ownerEpoch.current) throw new DOMException('Owner session changed.', 'AbortError')
    const vault = vaultRef.current
    if (vault) {
      const active = next.filter(bar => bar.active && !bar.revoked)
      const removed = vault.links.filter(old => !active.some(bar => bar.key_id === old.key_id
        && bar.business_id === old.business_id && bar.authority_id === old.authority_id))
      if (removed.length) {
        // The old encrypted envelope contains now-unauthorized data. Remove it
        // before attempting to seal the reduced snapshot.
        vaultGeneration.current++
        try { localStorage.removeItem(OWNER_VAULT_KEY) } catch { /* storage unavailable */ }
        for (const bar of removed) clearBarOwnerProjectionsForLink(projectionStore.current, { accountEmail: vault.accountEmail, keyId: bar.key_id })
      }
      vault.links = active
      void persistVault()
    }
    setBars(next)
    setBarsLoaded(true)
    setSelectedKey((current) => next.some((bar) => bar.key_id === current && bar.active && !bar.revoked)
      ? current
      : next.find((bar) => bar.active && !bar.revoked)?.key_id || '')
  }, [persistVault, lockOwner])

  useEffect(() => {
    if (!session?.token) return
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    getBarOwnerBars(session.token, controller.signal).then((next) => {
      if (cancelled) return
      setBars(next)
      setBarsLoaded(true)
      setSelectedKey(next.find((bar) => bar.active && !bar.revoked)?.key_id || '')
      setError('')
    }).catch((/** @type {unknown} */ reason) => {
      // The internal owner API rejects with Error or DOMException; retain its original message/name handling.
      const failure = /** @type {{name?: string, message?: string}} */ (reason)
      if (failure?.name === 'AbortError') return
      if (!cancelled) {
        setError(failure.message || 'Could not load Bar owner data.')
        if (/** @type {{status?:number}} */ (reason)?.status === 401 || /** @type {{status?:number}} */ (reason)?.status === 403) lockOwner(true)
      }
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; controller.abort() }
  }, [session?.token, lockOwner])

  const selectedBar = bars.find((bar) => bar.key_id === selectedKey && bar.active && !bar.revoked) || (!barsLoaded ? restoredBar : null)
  const briefingScope = JSON.stringify([session?.email, selectedBar?.key_id, selectedBar?.authority_id, selectedBar?.business_id, to])
  useEffect(() => {
    briefingRequest.current?.abort()
    setBriefingLoading(false)
    setBriefingNotice('')
    setBriefingView(null)
    if (!selectedBar || !session || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return
    const controller = new AbortController()
    briefingRequest.current = controller
    const epoch = ownerEpoch.current
    const scope = { key_id: selectedBar.key_id, authority_id: selectedBar.authority_id, business_id: selectedBar.business_id,
      outlet_id: null, business_name: selectedBar.business_name, from: to, to }
    const accountEmail = projectionAccountRef.current
    const saved = loadBarOwnerProjection(projectionStore.current, { accountEmail, purpose: 'briefing', scope })
    if (saved && 'snapshot' in saved.projection) setBriefingView({ scope: briefingScope, projection: saved.projection, stale: true })
    if (session.token && navigator.onLine) {
      setBriefingLoading(true)
      void getBarOwnerBriefing(session.token, scope.key_id, to, controller.signal).then(projection => {
        if (controller.signal.aborted || epoch !== ownerEpoch.current) return
        if (!projection) {
          // An empty response cannot supersede a previously verified publication.
          setBriefingNotice('No newer briefing was available. Any saved copy remains visible.')
          return
        }
        if (projection.bar.business_id !== scope.business_id || projection.snapshot.authority_id !== scope.authority_id) {
          setBriefingNotice('The received briefing could not be verified for this Bar. Any saved copy remains visible.'); return
        }
        const chosen = selectPublishedBriefing(saved && 'snapshot' in saved.projection ? saved.projection : null, projection)
        if (chosen !== projection) {
          setBriefingNotice('An older or conflicting briefing was ignored. Any saved copy remains visible.'); return
        }
        saveBarOwnerProjection(projectionStore.current, { accountEmail, purpose: 'briefing', scope, projection: chosen })
        setBriefingView({ scope: briefingScope, projection: chosen, stale: false }); void persistVault()
      }).catch((/** @type {{status?:number}} */ failure) => {
        if (controller.signal.aborted || epoch !== ownerEpoch.current) return
        if ([401, 403].includes(failure?.status || 0)) { lockOwner(true); setError('Owner access was denied. Sign in online again.') }
        else setBriefingNotice('The briefing could not be refreshed. Any saved copy remains visible.')
      }).finally(() => {
        if (!controller.signal.aborted && epoch === ownerEpoch.current) setBriefingLoading(false)
      })
    } else if (session.token) {
      setBriefingNotice('Offline. Any saved copy remains visible.')
    }
    return () => controller.abort()
  }, [selectedBar, session, to, briefingScope, persistVault, lockOwner, briefingRefresh])

  // A fetched Bar list is authoritative: the synthetic restored link is
  // dropped, and if the saved link is now revoked/inactive its stored
  // projections are purged immediately (revocation evidence).
  useEffect(() => {
    // Only an authoritative (successfully fetched) Bar list can revoke the
    // restored link — including an authoritative EMPTY list. Before the
    // first successful fetch, bars=[] means not loaded yet, not revoked.
    if (!barsLoaded || !restoredBar) return
    if (!bars.some((bar) => bar.key_id === restoredBar.key_id && bar.active && !bar.revoked)) {
      clearBarOwnerProjectionsForLink(projectionStore.current, { accountEmail: projectionAccountRef.current, keyId: restoredBar.key_id })
    }
    setRestoredBar(null)
  }, [bars, barsLoaded, restoredBar])

  const loadSales = useCallback(async () => {
    if (!selectedBar || !session) return
    reportRequest.current?.abort()
    const controller = new AbortController()
    reportRequest.current = controller
    const requestToken = session.token
    const requestKey = selectedBar.key_id
    const requestFrom = from
    const requestTo = to
    // A reused link key must never carry figures from a previous authority,
    // business or account, even when the date range remains unchanged.
    const requestScopeKey = JSON.stringify([session.email, requestKey, selectedBar.business_id,
      selectedBar.authority_id, requestFrom, requestTo])
    // Retain the last verified projection only for this exact scope. A scope
    // change makes the previously verified figures inaccessible at once.
    let retained = retainedProjection.current && sameProjectionScope(retainedProjection.current.scopeKey, requestScopeKey)
      ? retainedProjection.current : null
    if (retainedProjection.current && !retained) clearProjection()
    if (!retained) {
      // Cold start (§3): seed retention from the durable store for this
      // exact scope/account. Storage validates scope ids and re-parses the
      // projection; anything mismatched or tampered is discarded there.
      const accountEmail = projectionAccountRef.current
      const seedScope = { key_id: requestKey, authority_id: selectedBar.authority_id || null, business_id: selectedBar.business_id, outlet_id: null, from: requestFrom, to: requestTo }
      const savedSales = loadBarOwnerProjection(projectionStore.current, { accountEmail, purpose: 'sales', scope: seedScope })
      const savedOperations = loadBarOwnerProjection(projectionStore.current, { accountEmail, purpose: 'operations', scope: seedScope })
      if (savedSales || savedOperations) {
        retained = { scopeKey: requestScopeKey, sales: savedSales?.projection ?? null, operations: savedOperations?.projection ?? null }
        retainedProjection.current = retained
        updateRetainedMeta({ sales: savedSales, operations: savedOperations })
      }
    }
    setLoading(true)
    setError('')
    if (!retained) { setSales(null); setOperations(null) }
    else if (retainedMeta.current.sales || retainedMeta.current.operations) {
      // Restored-from-storage figures are shown immediately, labelled stale
      // (never fresh) until this session re-verifies them.
      if (retained.sales) setSales(retained.sales)
      if (retained.operations) setOperations(retained.operations)
      setStaleKinds({ sales: Boolean(retained.sales), operations: Boolean(retained.operations) })
    }
    if (retained) setStaleKinds({ sales: Boolean(retained.sales), operations: Boolean(retained.operations) })
    setOperationsError('')
    // Offline unlock uses only the authenticated, encrypted device copy.
    if (!session.token || !navigator.onLine) {
      reportRequest.current = null
      setLoading(false)
      setOperationsError(retained?.operations ? 'Offline snapshot, last received from the owner service.' : 'No verified stock or cash-up snapshot is saved for this period.')
      if (!retained?.sales) setError('No verified sales snapshot is saved for this period.')
      return
    }
    // Expected identity comes from the verified selection, never from the
    // response itself: a projection for another Bar/period is refused
    // before display or persistence, independently per purpose.
    const matchesSelection = (/** @type {{bar?: {key_id?: string, business_id?: string}, period?: {from?: string, to?: string}}|null} */ value) =>
      !!value && value.bar?.key_id === requestKey && value.bar?.business_id === selectedBar.business_id && value.period?.from === requestFrom && value.period?.to === requestTo
    /** @param {{status?: unknown}} failure */
    const isAccessDenied = (failure) => failure?.status === 403
    const purgeDeniedAccess = () => {
      clearBarOwnerProjectionsForLink(projectionStore.current, { accountEmail: projectionAccountRef.current, keyId: requestKey })
      vaultGeneration.current++
      try { localStorage.removeItem(OWNER_VAULT_KEY) } catch { /* storage unavailable */ }
      if (vaultRef.current) { vaultRef.current.links = vaultRef.current.links.filter(bar => bar.key_id !== requestKey); void persistVault() }
      clearProjection()
    }
    try {
      const [salesResult, operationsResult] = await Promise.allSettled([
        getBarOwnerSales(requestToken, requestKey, requestFrom, requestTo, controller.signal),
        getBarOwnerOperations(requestToken, requestKey, requestFrom, requestTo, controller.signal)
      ])
      if (controller.signal.aborted || reportRequest.current !== controller) return
      const denied = [salesResult, operationsResult].find(result => result.status === 'rejected' && [401, 403].includes(result.reason?.status))
      if (denied?.status === 'rejected') {
        if (denied.reason?.status === 401) { lockOwner(true); setError('Owner authorization expired. Sign in online again.'); return }
        purgeDeniedAccess()
        setBars(current => current.filter(bar => bar.key_id !== requestKey))
        setSelectedKey(''); setError('Access to this Bar was denied or revoked. Its saved figures were removed.')
        return
      }
      if (salesResult.status === 'fulfilled' && matchesSelection(salesResult.value)) {
        setSales(salesResult.value)
        // Persist the newly verified sales projection durably (§3). The
        // operations purpose is untouched: purposes stay isolated.
        saveBarOwnerProjection(projectionStore.current, {
          accountEmail: projectionAccountRef.current,
          purpose: 'sales',
          scope: { key_id: requestKey, authority_id: selectedBar.authority_id || null, business_id: selectedBar.business_id, outlet_id: null, business_name: selectedBar.business_name, from: requestFrom, to: requestTo },
          projection: salesResult.value
        })
        void persistVault()
        updateRetainedMeta({ ...retainedMeta.current, sales: null })
        retainedProjection.current = { scopeKey: requestScopeKey, sales: salesResult.value, operations: retainedProjection.current?.operations ?? null }
        setStaleKinds((current) => ({ ...current, sales: false }))
      } else {
        // The sales helper rejects with the owner API's preserved Error/DOMException values.
        const failure = /** @type {{message?: string, status?: unknown}} */ (salesResult.status === 'fulfilled' ? { message: 'The owner service returned sales for a different Bar or period. It was not displayed or saved.' } : salesResult.reason)
        if (isAccessDenied(failure)) {
          // Proven denial/revocation: purge retained scope immediately —
          // retained figures must not survive an authoritative 403.
          purgeDeniedAccess()
          setSales(null)
          setError('Access to this Bar was denied or revoked. Retained owner figures were cleared.')
        } else if (retained?.sales) {
          // Purpose isolation: a failed sales refresh keeps the last verified
          // sales for this scope, labelled stale; operations is untouched.
          setSales(retained.sales)
          setStaleKinds((current) => ({ ...current, sales: true }))
          setError(failure.message || 'Bar sales could not be loaded.')
        } else {
          setSales(null); setError(failure.message || 'Bar sales could not be loaded.')
        }
      }
      if (operationsResult.status === 'fulfilled' && matchesSelection(operationsResult.value)) {
        setOperations(operationsResult.value); setOperationsError('')
        saveBarOwnerProjection(projectionStore.current, {
          accountEmail: projectionAccountRef.current,
          purpose: 'operations',
          scope: { key_id: requestKey, authority_id: selectedBar.authority_id || null, business_id: selectedBar.business_id, outlet_id: null, business_name: selectedBar.business_name, from: requestFrom, to: requestTo },
          projection: operationsResult.value
        })
        void persistVault()
        updateRetainedMeta({ ...retainedMeta.current, operations: null })
        retainedProjection.current = { scopeKey: requestScopeKey, sales: retainedProjection.current?.sales ?? null, operations: operationsResult.value }
        setStaleKinds((current) => ({ ...current, operations: false }))
      } else {
        // The operations helper rejects with the owner API's preserved Error/DOMException values.
        const failure = /** @type {{message?: string, status?: unknown}} */ (operationsResult.status === 'fulfilled' ? { message: 'The owner service returned operations for a different Bar or period. It was not displayed or saved.' } : operationsResult.reason)
        if (isAccessDenied(failure)) {
          purgeDeniedAccess()
          setOperations(null)
          setOperationsError('Access to this Bar was denied or revoked. Retained owner figures were cleared.')
        } else if (retained?.operations) {
          setOperations(retained.operations)
          setStaleKinds((current) => ({ ...current, operations: true }))
          setOperationsError(failure.message || 'Bar stock and cash-up records could not be loaded.')
        } else {
          setOperations(null); setOperationsError(failure.message || 'Bar stock and cash-up records could not be loaded.')
        }
      }
    } catch (reason) {
      // All work in this block is the internal owner API, whose rejection values are Error/DOMException instances.
      const failure = /** @type {{name?: string, message?: string, status?: unknown}} */ (reason)
      if (controller.signal.aborted || reportRequest.current !== controller || failure?.name === 'AbortError') return
      if (isAccessDenied(failure)) {
        purgeDeniedAccess()
        setSales(null)
        setOperations(null)
        setError('Access to this Bar was denied or revoked. Retained owner figures were cleared.')
        return
      }
      if (!retained?.sales) setSales(null)
      if (!retained?.operations) setOperations(null)
      setError(failure.message || 'Bar sales could not be loaded.')
    } finally { if (reportRequest.current === controller) { reportRequest.current = null; setLoading(false) } }
  }, [clearProjection, from, selectedBar, session, to, persistVault, lockOwner, updateRetainedMeta])

  // Any session change (sign-in as another owner, expiry, sign-out) makes the
  // previously verified projection inaccessible; it is never carried across.
  useLayoutEffect(() => { clearProjection() }, [session?.token, clearProjection])

  // Clear or replace the previous scope before the browser paints it under
  // a newly selected Bar or date.
  useLayoutEffect(() => {
    if (selectedBar) void loadSales()
    else { reportRequest.current?.abort(); reportRequest.current = null; clearProjection(); setLoading(false) }
    return () => { reportRequest.current?.abort() }
  }, [clearProjection, loadSales, selectedBar])

  useEffect(() => () => { reportRequest.current?.abort() }, [])

  useEffect(() => {
    if (!session?.token) return
    let reconnect = /** @type {AbortController|null} */ (null)
    const offline = () => {
      reconnect?.abort()
      reportRequest.current?.abort(); reportRequest.current = null
      briefingRequest.current?.abort()
      setLoading(false); setBriefingLoading(false)
      setStaleKinds({ sales: Boolean(retainedProjection.current?.sales), operations: Boolean(retainedProjection.current?.operations) })
      if (retainedProjection.current?.operations) setOperationsError('Connection lost. Refresh when online.')
      setBriefingView(current => current ? { ...current, stale: true } : null)
      setBriefingNotice('Offline. Any saved copy remains visible.')
    }
    const online = () => {
      // Re-read the authorized link list first. Its replacement triggers the
      // scoped report reads and removes links that were revoked while offline.
      reconnect?.abort()
      const controller = new AbortController()
      reconnect = controller
      void refreshBars(session.token, controller.signal).catch(() => {
        if (!controller.signal.aborted) setBriefingNotice('The connection could not be verified. Any saved copy remains visible.')
      })
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    return () => { reconnect?.abort(); window.removeEventListener('offline', offline); window.removeEventListener('online', online) }
  }, [session?.token, refreshBars])

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitOwnerAccess = async (event) => {
    event.preventDefault()
    if (vaultBusy || loading) return
    const epoch = ++ownerEpoch.current
    vaultGeneration.current++
    setError(''); setNotice(''); setLoading(true)
    try {
      if (registerMode) {
        const result = await registerBarOwner(email.trim(), password)
        if (epoch !== ownerEpoch.current) return
        // The register endpoint's expected message remains unvalidated response data.
        setNotice(/** @type {string} */ (result.message) || 'Check your email to verify this owner account, then sign in here.')
        setRegisterMode(false)
      } else {
        const next = await loginBarOwner(email.trim(), password)
        if (epoch !== ownerEpoch.current) {
          if (next?.token && getBarOwnerSession()?.token === next.token) clearBarOwnerSession()
          return
        }
        // A new online identity must not inherit a previous owner's device copy.
        ownerEpoch.current++; vaultGeneration.current++; vaultRef.current = null; projectionStore.current.clear()
        try { localStorage.removeItem(OWNER_VAULT_KEY) } catch { /* storage unavailable */ }
        projectionAccountRef.current = String(next?.email || '')
        setBarsLoaded(false); setBars([]); setSelectedKey('')
        setSession(next)
        setPassword('')
      }
    } catch (reason) {
      if (epoch !== ownerEpoch.current) return
      // Registration/login helpers preserve their service and fetch errors.
      const failure = /** @type {{message?: string}} */ (reason)
      setError(failure.message || 'Owner sign-in could not be completed.')
    }
    finally { if (epoch === ownerEpoch.current) setLoading(false) }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const unlockOffline = async (event) => {
    event.preventDefault()
    if (vaultBusy || loading) return
    ownerEpoch.current++
    const generation = ++vaultGeneration.current
    setVaultBusy(true); setError(''); setNotice('')
    try {
      const vault = await unlockOwnerVault(localStorage.getItem(OWNER_VAULT_KEY) || '', unlockPhrase)
      if (generation !== vaultGeneration.current) return
      const entries = scopedOwnerVaultEntries(vault.entries, vault.links, vault.accountEmail)
      ownerEpoch.current++; vaultGeneration.current++; vaultRef.current = vault
      setVaultExpiresAt(vault.authorizedUntil)
      projectionStore.current = createProjectionMemory(entries)
      projectionAccountRef.current = vault.accountEmail
      const latest = loadLatestBarOwnerProjections(projectionStore.current, vault.accountEmail)
      const saved = [latest.sales, latest.operations, latest.briefing].filter(Boolean).sort((a, b) => String(b?.saved_at).localeCompare(String(a?.saved_at)))[0]
      setBars(vault.links); setBarsLoaded(false)
      setSelectedKey(saved?.scope.key_id || vault.links[0]?.key_id || '')
      if (saved) { setFrom(saved.scope.from); setTo(saved.scope.to) }
      setSession({ token: '', email: vault.accountEmail }); setUnlockPhrase('')
      setNotice('Offline snapshot unlocked. Figures show the last received data and may be stale.')
    } catch (reason) { setError(/** @type {Error} */ (reason).message || 'Offline access is locked.') }
    finally { setVaultBusy(false) }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const enableOffline = async (event) => {
    event.preventDefault()
    if (!session?.token || !barsLoaded || vaultBusy) return
    const generation = ++vaultGeneration.current
    setVaultBusy(true); setError(''); setNotice('')
    try {
      const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null
      const worker = registration ? await activateInstalledShell(registration) : null
      if (!await hasCompleteOfflineShell(worker)) throw new Error('Install the complete offline shell in the standalone owner view first.')
      const accountEmail = String(session.email || '')
      const links = bars.filter(bar => bar.active && !bar.revoked)
      const entries = scopedOwnerVaultEntries(projectionMemoryEntries(projectionStore.current), links, accountEmail)
      const vault = await createOwnerVault(unlockPhrase, { accountEmail, links, entries })
      const envelope = await sealOwnerVault(vault)
      if (generation !== vaultGeneration.current) return
      writeOwnerVault(localStorage, envelope)
      vaultGeneration.current++; vaultRef.current = vault
      setVaultExpiresAt(vault.authorizedUntil)
      setUnlockPhrase(''); setNotice('Protected offline access is enabled on this device for up to eight hours.')
    } catch (reason) { setError(/** @type {Error} */ (reason).message || 'Offline access could not be enabled. The previous copy was retained.') }
    finally { setVaultBusy(false) }
  }

  const installOfflineShell = async () => {
    if (!('serviceWorker' in navigator)) { setError('Offline shell installation is unavailable on this device.'); return }
    setError(''); setNotice(''); setVaultBusy(true)
    try {
      const registration = await navigator.serviceWorker.register(serviceWorkerUrl(), { updateViaCache: 'none' })
      const worker = await activateInstalledShell(registration)
      if (!await hasCompleteOfflineShell(worker)) throw new Error('The complete offline shell could not be verified. Retry while connected.')
      setNotice('The complete offline shell is installed on this device.')
    } catch (reason) { setError(/** @type {Error} */ (reason).message || 'Offline shell installation failed.') }
    finally { setVaultBusy(false) }
  }

  const createCode = async () => {
    if (!session?.token) return
    const epoch = ownerEpoch.current
    setError(''); setNotice(''); setLoading(true)
    try {
      const enrollment = await createBarOwnerEnrollment(session.token)
      if (epoch !== ownerEpoch.current) return
      setEnrollment(enrollment)
      await refreshBars(session.token)
      setNotice('Enter this one-time code in the local Bar Administration screen. The computer will ask you to approve the connection here before it sends data.')
    } catch (reason) {
      // Enrollment and refresh use the internal owner API error contract.
      const failure = /** @type {{message?: string}} */ (reason)
      setError(failure.message || 'A connection code could not be created.')
    }
    finally { setLoading(false) }
  }

  /** @param {string} keyId */
  const approve = async (keyId) => {
    if (!session?.token) return
    const epoch = ownerEpoch.current
    setBusyLink(keyId); setError('')
    try { await approveBarOwnerLink(session.token, keyId); if (epoch !== ownerEpoch.current) return; await refreshBars(session.token); setNotice('The Bar connection is approved. Only committed local data can now upload.') }
    catch (reason) {
      // Approval helper preserves its service/fetch error value.
      const failure = /** @type {{message?: string}} */ (reason)
      setError(failure.message || 'The Bar connection could not be approved.')
    }
    finally { setBusyLink('') }
  }

  /** @param {string} keyId */
  const revoke = async (keyId) => {
    if (!session?.token || !window.confirm('Stop future uploads from this Bar and hide its remote data in this owner view? Local Bar trading will continue.')) return
    const epoch = ownerEpoch.current
    setBusyLink(keyId); setError('')
    let revocationConfirmed = false
    try {
      await revokeBarOwnerLink(session.token, keyId)
      if (epoch !== ownerEpoch.current) return
      revocationConfirmed = true
      // Pin revocation to the confirmed server response: hide the retained
      // projection immediately, even if the following Bar-list refresh fails.
      clearProjection()
      clearBarOwnerProjectionsForLink(projectionStore.current, { accountEmail: projectionAccountRef.current, keyId })
      setBars(current => current.filter(bar => bar.key_id !== keyId))
      setSelectedKey(current => current === keyId ? '' : current)
      vaultGeneration.current++
      try { localStorage.removeItem(OWNER_VAULT_KEY) } catch { /* storage unavailable */ }
      if (vaultRef.current) { vaultRef.current.links = vaultRef.current.links.filter(bar => bar.key_id !== keyId); void persistVault() }
      if (restoredBar?.key_id === keyId) setRestoredBar(null)
      await refreshBars(session.token)
      setNotice('The link is revoked. New uploads are refused; the local Bar is unchanged.')
    }
    catch (reason) {
      // Revocation helper preserves its service/fetch error value.
      const failure = /** @type {{message?: string}} */ (reason)
      setError(revocationConfirmed
        ? 'The Bar link is revoked and its retained report has been hidden, but the updated Bar list could not be loaded. Refresh to confirm.'
        : failure.message || 'The Bar link could not be revoked.')
    }
    finally { setBusyLink('') }
  }

  const copyCode = async () => {
    if (!enrollment) return
    try { await navigator.clipboard.writeText(enrollment.code); setCopied(true); window.setTimeout(() => setCopied(false), 1500) }
    catch { setError('Copy is unavailable in this browser. Select and copy the code manually.') }
  }

  const lastReceived = sales?.last_ingested_at || selectedBar?.last_ingested_at || null
  const lastReceivedMs = lastReceived ? Date.parse(lastReceived) : Number.NaN
  const isStale = !lastReceived || !Number.isFinite(lastReceivedMs) || nowTick - lastReceivedMs > 20 * 60_000 || sales?.stale === true || (!sales && selectedBar?.stale === true)
  const chartTotals = sales?.totals

  if (!session) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-4 sm:p-6">
        <header className="rounded-3xl bg-gradient-to-br from-emerald-700 via-teal-700 to-blue-800 p-6 text-white shadow-lg">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-100">Tsa Bonno Manager · Bar</p>
          <h1 className="mt-2 text-2xl font-bold">Bar Owner View</h1>
          <p className="mt-2 text-sm leading-6 text-white/80">Sign in to your verified online owner-view account to see committed sales received from your local Bar computer.</p>
        </header>
        <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-950">This online view account is separate from the Bar's local owner/staff sign-in. It will not replace or reset the password or PIN used on the Bar computer.</div>
        <form onSubmit={submitOwnerAccess} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-bold text-slate-900">{registerMode ? 'Create online owner-view account' : 'Owner sign-in'}</h2>
          <label className="block text-xs font-semibold text-slate-600">Email<input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-sm" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label className="block text-xs font-semibold text-slate-600">Password<input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-sm" type="password" autoComplete={registerMode ? 'new-password' : 'current-password'} minLength={12} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
          {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
          <button disabled={loading} className="w-full rounded-xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-60">{loading ? 'Please wait…' : registerMode ? 'Create account and send verification email' : 'Sign in'}</button>
          <button type="button" className="w-full py-2 text-sm font-semibold text-blue-700" onClick={() => { setRegisterMode(!registerMode); setError(''); setNotice('') }}>{registerMode ? 'I already have an owner-view account' : 'Create an owner-view account'}</button>
        </form>
        <form onSubmit={unlockOffline} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-bold text-slate-900">Unlock saved offline view</h2>
          <p className="text-xs text-slate-600">Use the local passphrase set up on this device. Authorization expires after eight hours and requires a new online sign-in.</p>
          <label className="block text-xs font-semibold text-slate-600">Local passphrase<input type="password" autoComplete="off" minLength={12} maxLength={128} required value={unlockPhrase} onChange={event => setUnlockPhrase(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-sm" /></label>
          {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
          <button disabled={vaultBusy} className="w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white disabled:opacity-60">{vaultBusy ? 'Unlocking…' : 'Unlock locally'}</button>
        </form>
      </div>
    )
  }

  return (
    <main className="mx-auto max-w-7xl space-y-4 p-3 pb-8 sm:p-5 lg:p-7">
      <header className="overflow-hidden rounded-3xl bg-gradient-to-br from-emerald-700 via-teal-700 to-blue-800 p-5 text-white shadow-lg sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-100">Tsa Bonno Manager · Bar</p><h1 className="mt-2 text-2xl font-bold sm:text-3xl">Bar Owner View</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-white/80">Read-only view of locally committed Bar records that the approved connection has received.</p></div>
          <div className="flex items-center gap-2 rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs"><span className="h-2 w-2 rounded-full bg-emerald-300" /><span>{String(session.email || '')}</span>{vaultExpiresAt > 0 && <button type="button" onClick={() => lockOwner(false)} className="rounded-lg p-1.5 hover:bg-white/15">Lock</button>}<button type="button" className="ml-1 rounded-lg p-1.5 hover:bg-white/15" title="Sign out and remove saved owner view" aria-label="Sign out and remove saved owner view" onClick={() => lockOwner(true)}><LogOut size={15} /></button></div>
        </div>
      </header>

      {error && <div role="alert" className="flex gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><AlertTriangle className="mt-0.5 shrink-0" size={16} /><p>{error}</p></div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</div>}
      {!session.token && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">Offline view · Last received figures only. Connection changes require an online owner sign-in.</p>}
      {session.token && barsLoaded && !vaultExpiresAt && <form onSubmit={enableOffline} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-bold text-slate-900">Enable protected offline view</h2>
        <p className="text-xs text-slate-600">Choose a local passphrase of at least 12 characters. The encrypted view expires after eight hours. Enabling replaces any saved owner view on this device.</p>
        <button type="button" disabled={vaultBusy} onClick={installOfflineShell} className="text-xs text-blue-700 underline">Install offline shell</button>
        <label className="block text-xs font-semibold text-slate-600">Local passphrase<input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={unlockPhrase} onChange={event => setUnlockPhrase(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></label>
        <button disabled={vaultBusy} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-60">{vaultBusy ? 'Saving…' : 'Enable offline access'}</button>
      </form>}

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,0.65fr)]">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-bold text-slate-900">Your Bar connections</h2><p className="mt-1 text-xs text-slate-500">Each connection requires local setup and your approval here. Each connection covers one outlet; multi-outlet reporting is not available yet.</p></div><button type="button" disabled={loading || !session.token} onClick={createCode} className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-3 py-2.5 text-xs font-bold text-white disabled:opacity-60"><Link2 size={15} />Create connection code</button></div>
          {enrollment && <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50 p-3"><p className="text-xs font-semibold text-blue-900">One-time code · expires in {Math.ceil(enrollment.expiresIn / 60)} min</p><div className="mt-2 flex flex-wrap items-center gap-2"><code className="min-w-0 flex-1 break-all rounded-lg bg-white px-3 py-2 font-mono text-sm text-blue-950">{enrollment.code}</code><button type="button" onClick={copyCode} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white">{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}</button></div><p className="mt-2 text-xs leading-5 text-blue-900">Enter this code on the local Bar computer. The code only starts a request; no data uploads until you approve the connection below.</p></div>}
          <div className="mt-4 space-y-2">
            {bars.length === 0 ? <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">{restoredBar ? `Saved Bar connection (${restoredBar.business_name}) from this device. The server could not be checked, so its connection state is unknown; last verified figures saved on this device are shown below as stale, not live.` : 'No Bar computers are linked yet. Create a code, then enter it in the local Bar Administration screen.'}</p> : bars.map((bar) => <div key={bar.key_id} className="rounded-xl border border-slate-200 p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-semibold text-slate-900">{bar.business_name}</p><p className="mt-1 text-xs text-slate-500">{bar.revoked ? 'Revoked' : bar.active ? 'Approved' : 'Waiting for owner approval'} · last accepted batch {bar.last_ingested_at ? new Date(bar.last_ingested_at).toLocaleString() : 'none yet'}</p></div><div className="flex gap-2">{!bar.active && !bar.revoked && <button type="button" disabled={!session.token || busyLink === bar.key_id} onClick={() => approve(bar.key_id)} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-60">Approve</button>}{bar.active && !bar.revoked && <button type="button" disabled={!session.token || busyLink === bar.key_id} onClick={() => revoke(bar.key_id)} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-60">Revoke</button>}</div></div></div>)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"><label className="block text-xs font-semibold text-slate-600">Selected Bar<select className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm text-slate-900" value={selectedKey} onChange={(event) => setSelectedKey(event.target.value)}><option value="">Choose an approved Bar</option>{bars.filter((bar) => bar.active && !bar.revoked).map((bar) => <option key={bar.key_id} value={bar.key_id}>{bar.business_name}</option>)}</select></label><div className={`mt-4 rounded-xl p-3 text-xs leading-5 ${isStale ? 'bg-amber-50 text-amber-950' : 'bg-emerald-50 text-emerald-950'}`}><p className="flex items-center gap-2 font-bold"><Clock3 size={15} />Last accepted batch</p><p className="mt-1">{lastReceived ? new Date(lastReceived).toLocaleString() : 'No committed batch has been received yet.'}</p>{isStale && <p className="mt-1">No newer committed update has arrived in over 20 minutes. The Bar may be quiet or disconnected; this timestamp cannot tell which.</p>}</div></div>
      </section>

      {selectedBar ? <>
        <p className="text-xs text-slate-600">Date defaults use UTC. The receiver does not yet provide the business timezone or currency. Received business dates and amounts are shown as supplied.</p>
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" aria-labelledby="published-briefing-title">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="published-briefing-title" className="font-bold text-slate-900">Published sales briefing · {to}</h2>
            {session.token && <button type="button" disabled={briefingLoading} onClick={() => setBriefingRefresh(value => value + 1)} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800 disabled:opacity-60"><RefreshCw size={14} className={briefingLoading ? 'animate-spin' : ''} />Refresh briefing</button>}
          </div>
          {briefingNotice && <p role="status" className="mt-2 text-xs text-amber-900">{briefingNotice}</p>}
          {briefingView?.scope === briefingScope
            ? <PublishedBriefingSummary projection={briefingView.projection} stale={briefingView.stale} />
            : <p className="mt-2 text-sm text-slate-500">No verified published briefing is available for this date on this device.</p>}
          <p className="mt-2 text-xs text-slate-500">Change the To date below to select a briefing date.</p>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="font-bold text-slate-900">Sales dashboard</h2><p className="mt-1 text-xs text-slate-500">Values are from batches acknowledged as ingested by the receiver.</p></div><form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void loadSales() }}><label className="text-[11px] font-semibold text-slate-500">From<input type="date" className="mt-1 block rounded-lg border border-slate-300 px-2 py-2 text-xs text-slate-900" value={from} onChange={(event) => setFrom(event.target.value)} /></label><label className="text-[11px] font-semibold text-slate-500">To<input type="date" className="mt-1 block rounded-lg border border-slate-300 px-2 py-2 text-xs text-slate-900" value={to} onChange={(event) => setTo(event.target.value)} /></label><button disabled={loading} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2.5 text-xs font-bold text-white disabled:opacity-60"><RefreshCw size={14} className={loading ? 'animate-spin' : ''} />Refresh</button></form></div>
        </section>
        {sales && chartTotals && <>
          {staleKinds.sales && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{retainedView.sales && classifyRestoredProjection(retainedView.sales).label === 'unknown' ? <>Showing the last verified sales report saved on this device{retainedView.sales.saved_at ? ` on ${new Date(retainedView.sales.saved_at).toLocaleString()}` : ''}. Its receiver update time is unknown, and the latest refresh could not be completed, so these figures are not a live update.</> : <>Showing the last verified sales report{projectionVerifiedAt(sales) ? ` received at ${new Date(projectionVerifiedAt(sales)).toLocaleString()}` : ''}. The latest refresh failed, so these figures are not a live update.</>}</p>}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Gross receipts" value={formatMoney(chartTotals.gross_sales)} detail="Committed sale receipts before signed adjustments" tone="border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 text-emerald-950" icon={ArrowUpRight} />
            <Metric label="Returns" value={formatMoney(chartTotals.returns)} detail="Returned receipt value, shown as a positive amount" tone="border-amber-200 bg-gradient-to-br from-amber-50 to-orange-50 text-amber-950" icon={ArrowDownRight} />
            <Metric label="Voids" value={formatMoney(chartTotals.voids)} detail="Voided receipt value, shown as a positive amount" tone="border-rose-200 bg-gradient-to-br from-rose-50 to-pink-50 text-rose-950" icon={AlertTriangle} />
            <Metric label="Net receipts" value={formatMoney(chartTotals.net_sales)} detail="Gross receipts plus signed returns, voids and post-close corrections" tone="border-blue-200 bg-gradient-to-br from-blue-50 to-indigo-50 text-blue-950" icon={TrendingUp} />
          </section>
          <div className="grid gap-3 sm:grid-cols-3"><Metric label="Sale commits" value={String(chartTotals.committed_sales)} detail="Original committed sale events; voids are shown separately" tone="border-violet-200 bg-violet-50 text-violet-950" icon={ShoppingBag} /><Metric label="Tax recorded" value={formatMoney(chartTotals.tax)} detail="Tax recorded on original committed receipts" tone="border-cyan-200 bg-cyan-50 text-cyan-950" icon={Activity} /><Metric label="Tips recorded" value={formatMoney(chartTotals.tips)} detail="Tips recorded on original committed receipts" tone="border-fuchsia-200 bg-fuchsia-50 text-fuchsia-950" icon={BarChart3} /></div>
          {Number(chartTotals.other_corrections_signed) !== 0 && <div className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-950">Post-close corrections (signed): <strong>{formatMoney(chartTotals.other_corrections_signed)}</strong>. These events are included in net receipts and listed in transaction history.</div>}
          <SalesChart days={sales.by_day} />
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" aria-labelledby="bar-transaction-history-title"><div className="flex items-center justify-between gap-2"><div><h2 id="bar-transaction-history-title" className="font-bold text-slate-900">Recent transaction history</h2><p className="mt-1 text-xs text-slate-500">Up to 50 received sale and correction events in the selected period</p></div><ChevronDown size={17} className="text-slate-400" /></div>{sales.transactions.length === 0 ? <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No received transactions in this period.</p> : <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[700px] border-collapse text-left text-xs"><caption className="sr-only">Recent committed Bar sales and their return, void or correction events</caption><thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 pr-3 font-semibold">Business date</th><th className="px-3 py-2 font-semibold">Event</th><th className="px-3 py-2 font-semibold">Receipt</th><th className="px-3 py-2 text-right font-semibold">Items</th><th className="py-2 pl-3 text-right font-semibold">Signed total</th></tr></thead><tbody>{sales.transactions.map((row) => <tr key={`${row.operation_id}:${row.event_type}`} className="border-b border-slate-100 last:border-0"><td className="py-2 pr-3 text-slate-600">{row.business_date}</td><td className="px-3 py-2 font-semibold text-slate-800">{eventLabel(row.event_type)}</td><td className="px-3 py-2 text-slate-600">{row.receipt_series && row.receipt_number ? `${row.receipt_series}-${row.receipt_number}` : row.sale_id?.slice(0, 8) || '—'}</td><td className="px-3 py-2 text-right tabular-nums text-slate-600">{row.items_count}</td><td className="py-2 pl-3 text-right font-semibold tabular-nums text-slate-900">{formatMoney(row.total)}</td></tr>)}</tbody></table></div>}</section>
          <p className="text-[11px] leading-5 text-slate-500">Receipt totals include tax and tips as recorded by the local Bar service. Net receipts equal the sum of received signed sale and adjustment receipts for this business-date range. No profit, cash balance, stock, or unsynced local estimate is included.</p>
        </>}
        {operationsError && (staleKinds.operations && operations
          ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{retainedView.operations && classifyRestoredProjection(retainedView.operations).label === 'unknown' ? <>Showing the last verified stock and cash-up report saved on this device{retainedView.operations.saved_at ? ` on ${new Date(retainedView.operations.saved_at).toLocaleString()}` : ''}. Its receiver update time is unknown, and the latest refresh could not be completed ({operationsError}), so these figures are not a live update.</> : <>Showing the last verified stock and cash-up report{projectionVerifiedAt(operations) ? ` received at ${new Date(projectionVerifiedAt(operations)).toLocaleString()}` : ''}. The latest refresh failed ({operationsError}), so these figures are not a live update.</>}</p>
          : <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Stock and cash-up report unavailable: {operationsError}</p>)}
        {operations && <section className="space-y-3" aria-labelledby="bar-operations-report-title">
          <div><h2 id="bar-operations-report-title" className="text-lg font-bold text-slate-900">Stock and cash-up reports</h2><p className="mt-1 text-xs text-slate-500">Committed records received for {from} to {to}.</p></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Stock movements" value={String(operations.summary.stock_movement_count)} detail="Received committed movement events" tone="border-teal-200 bg-teal-50 text-teal-950" icon={Activity} />
            <Metric label="Cash-ups submitted" value={String(operations.summary.cashup_count)} detail="Submitted closeout records in this period" tone="border-indigo-200 bg-indigo-50 text-indigo-950" icon={Check} />
            <Metric label="Cash-up variance" value={formatMoney(operations.summary.submitted_variance_total)} detail="Sum of submitted counted-cash minus expected-cash variance" tone="border-amber-200 bg-amber-50 text-amber-950" icon={Clock3} />
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" aria-labelledby="bar-stock-movement-title"><h3 id="bar-stock-movement-title" className="font-bold text-slate-900">Stock movement history</h3><p className="mt-1 text-xs text-slate-500">Movement records only; this is not a current stock-on-hand balance.</p>{operations.stock_movements.length === 0 ? <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-500">No stock movements were received in this period.</p> : <div className="mt-3 max-h-96 overflow-auto"><table className="w-full min-w-[500px] border-collapse text-left text-xs"><thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 pr-2">Date</th><th className="px-2 py-2">Movement</th><th className="px-2 py-2">SKU / product</th><th className="px-2 py-2 text-right">Change</th><th className="py-2 pl-2 text-right">Quantity after movement</th></tr></thead><tbody>{operations.stock_movements.map((row) => <tr key={`${row.operation_id}:${row.event_type}`} className="border-b border-slate-100"><td className="py-2 pr-2 text-slate-600">{row.business_date}</td><td className="px-2 py-2 text-slate-700">{row.event_type.replace('stock.', '').replaceAll('.', ' ')}</td><td className="px-2 py-2 font-mono text-slate-600">{row.sku || row.product_id.slice(0, 8)}</td><td className="px-2 py-2 text-right tabular-nums">{row.delta}</td><td className="py-2 pl-2 text-right tabular-nums">{row.quantity ?? (row.remaining_quantity === null ? '—' : `Remaining ${row.remaining_quantity}`)}</td></tr>)}</tbody></table></div>}</section>
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" aria-labelledby="bar-lot-history-title"><h3 id="bar-lot-history-title" className="font-bold text-slate-900">Stock lot inspection history</h3><p className="mt-1 text-xs text-slate-500">Lot releases change sale eligibility; they are not stock movements.</p>{operations.stock_lot_events.length === 0 ? <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-500">No stock lot releases were received in this period.</p> : <ul className="mt-3 space-y-2">{operations.stock_lot_events.map((row) => <li key={row.operation_id} className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{row.business_date} · Lot {(row.lot_id || "").slice(0, 8) || "record"} released for product {row.product_id.slice(0, 8)}</li>)}</ul>}</section><section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm" aria-labelledby="bar-cashup-history-title"><h3 id="bar-cashup-history-title" className="font-bold text-slate-900">Cash-up history</h3><p className="mt-1 text-xs text-slate-500">Local cash counts and expected cash; external card settlement is not included.</p>{operations.cashups.length === 0 ? <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-500">No cash-up events were received in this period.</p> : <div className="mt-3 max-h-96 overflow-auto"><table className="w-full min-w-[500px] border-collapse text-left text-xs"><thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 pr-2">Date</th><th className="px-2 py-2">Event</th><th className="px-2 py-2 text-right">Counted cash</th><th className="px-2 py-2 text-right">Expected cash</th><th className="py-2 pl-2 text-right">Variance</th></tr></thead><tbody>{operations.cashups.map((row) => <tr key={`${row.operation_id}:${row.event_type}`} className="border-b border-slate-100"><td className="py-2 pr-2 text-slate-600">{row.business_date}</td><td className="px-2 py-2 text-slate-700">{row.event_type.replace('cashup.', '')}{row.status ? ` · ${row.status}` : ''}{row.reviewed_by ? ` · reviewed by ${row.reviewed_by.slice(0, 8)}` : ''}</td><td className="px-2 py-2 text-right tabular-nums">{formatMoney(row.counted_cash)}</td><td className="px-2 py-2 text-right tabular-nums">{formatMoney(row.expected_cash)}</td><td className="py-2 pl-2 text-right font-semibold tabular-nums">{formatMoney(row.variance)}</td></tr>)}</tbody></table></div>}</section>
          </div>
          <p className="text-[11px] leading-5 text-slate-500">Only committed events received by the owner receiver are shown. The stock table is an event history, not live inventory; the report does not infer profit or external card settlement.</p>
        </section>}
      </> : <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center"><Link2 className="mx-auto text-slate-400" /><h2 className="mt-3 font-bold text-slate-800">No approved Bar is selected</h2><p className="mt-1 text-sm text-slate-500">Create a connection code or approve a pending local Bar request above.</p></div>}
      {loading && <p className="sr-only" role="status">Loading verified Bar projection</p>}
    </main>
  )
}
