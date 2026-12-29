// @ts-check
import { useLayoutEffect, useRef, useState } from 'react'
import { useAuth } from '../app-context'
import { client360Scope } from './command-central/client360Scope'
import { createCcReadFence } from './command-central/readFence'
import SupportEvidencePanel from './command-central/SupportEvidencePanel'
import { projectRecentCaseStatuses } from './command-central/supportCaseStatus'
import { Building2, CreditCard, LifeBuoy, Activity, Server, FileText, Clock, CheckCircle, AlertTriangle, AlertCircle, XCircle, RefreshCw, Mail, Phone, MapPin, Calendar, TrendingUp, Users, ArrowLeft, Banknote, Download } from 'lucide-react'
import { safeLoadAll, hasPartialFailures, getFailureSummary } from '../utils/safeLoad'
import { useScopedRead } from '../utils/useScopedRead'
import { presentMoneyAmount } from '../utils/adminMetrics'
import { ErrorNotice } from './shared/ErrorNotice'

/** Expected read views of existing producers. IPC/RPC values are not validated here. */
/** @typedef {{id: string, invoice_number: string|null, issued_date: string|null, created_at: string|null, amount: number|string|null, currency: string|null, status: string|null}} Client360InvoiceExpectedView */
/** @typedef {{id: string, title: string, status: string|null, priority: string|null, created_at: string|null, lodge_id: string|null}} Client360TicketExpectedView */
/** @typedef {{id:string,createdAt:string|null,asOf:string}} SupportPageCursor */
/** @typedef {{rows:Client360TicketExpectedView[],total:number,open_count:number,high_count:number,filtered_total:number,nextCursor:SupportPageCursor|null,as_of:string,has_more:boolean}} SupportPage */
/** @typedef {{id: string, action: string, actor_email: string|null, details: unknown, created_at: string|null}} Client360ActivityExpectedView */
/** @typedef {{device_id: string, lodge_id: string, client_type: string|null, stale: boolean, failed_queue: number, pending_queue: number, reported_at: string|null}} Client360DeviceExpectedView */
/** @typedef {{lodge_id: string, total_revenue: number|string, total_collected: number|string, total_outstanding: number|string, unpaid_count: number|string, paid_count: number|string, partial_count: number|string}} Client360FinancialLodgeExpectedView */
/** @typedef {{ok: boolean, lodges: Client360FinancialLodgeExpectedView[], error?: string}} Client360FinancialSummaryExpectedView */
/** @typedef {{lodge_id: string, lodge_name: string, company_name?: string|null, status?: string|null, email?: string|null, phone?: string|null, location?: string|null, trial_started_at?: string|null}} Client360CompanyExpectedView */
/** @typedef {{lodge_id: string|null, is_active: boolean|null, subscription_plan: string, subscription_state: string|null, payment_status: string|null, expires_at: string|null, next_due_date: string|null, license_key?: string|null}} Client360LicenseExpectedView */

/** @param {string|null|undefined} dt */
function fmt(dt) {
  if (!dt) return '—'
  return new Date(dt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

// CC14: money renders only with a source-declared currency (validated
// presenter). Unknown money is unavailable — never defaulted to BWP.
function fmtMoney(n, currency) {
  return presentMoneyAmount({ amount: n, currency }) || 'Unavailable — currency not declared by source'
}

/** @param {{title: string, icon: import('lucide-react').LucideIcon, children: import('react').ReactNode, error?: string|null, onRetry?: () => void}} props */
function Section({ title, icon: Icon, children, error, onRetry }) {
  return (
    <div className="bg-gray-800 rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-700">
        {Icon && <Icon size={14} className="text-purple-400" />}
        <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{title}</h3>
      </div>
      <div className="p-4">
        {error ? (
          <div className="text-center py-4">
            <AlertCircle size={20} className="mx-auto mb-2 text-red-400 opacity-60" />
            <ErrorNotice className="text-red-300 text-xs">{error}</ErrorNotice>
            {onRetry && <button onClick={onRetry} className="mt-2 text-xs text-gray-400 hover:text-white underline">Retry</button>}
          </div>
        ) : children}
      </div>
    </div>
  )
}

/** @param {{label: string, color: string}} props */
function Badge({ label, color }) {
  return <span className={`inline-flex items-center text-[10px] font-semibold px-2 py-0.5 rounded-full ${color}`}>{label}</span>
}

/** @param {{label: string, value: import('react').ReactNode}} props */
function Field({ label, value }) {
  return (
    <div>
      <p className="text-[10px] text-gray-500 uppercase">{label}</p>
      <p className="text-sm text-white">{value || '—'}</p>
    </div>
  )
}

/** @param {{company: Client360CompanyExpectedView, licenses: Client360LicenseExpectedView[], onBack: () => void}} props */
export default function Client360({ company, licenses, onBack }) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = client360Scope(company?.lodge_id, user, authRuntimeStatus)
  if (!scope) return <div className="space-y-4"><button onClick={onBack}>Back to Companies</button><p>Sign in to view this company.</p></div>
  // Remount on a scope change so prior detail, tab and export state cannot
  // appear under a different company or operator session.
  return <Client360Scoped key={scope} scope={scope} company={company} licenses={licenses} onBack={onBack} />
}

/** @param {{scope:string,company:Client360CompanyExpectedView,licenses:Client360LicenseExpectedView[],onBack:()=>void}} props */
function Client360Scoped({ scope, company, licenses, onBack }) {
  const [activeTab, setActiveTab] = useState('overview')
  const [supportFilter, setSupportFilter] = useState('')
  const [supportCursors, setSupportCursors] = useState(/** @type {(SupportPageCursor|null)[]} */ ([null]))
  const [evidenceBusy, setEvidenceBusy] = useState(false)
  const [evidenceError, setEvidenceError] = useState('')
  const [evidenceNotice, setEvidenceNotice] = useState('')

  const lodgeId = company?.lodge_id
  const evidenceFence = useRef(createCcReadFence())
  evidenceFence.current.setScope(scope)
  useLayoutEffect(() => {
    const fence = evidenceFence.current
    return () => fence.invalidate()
  }, [])

  // CC07 single selected target: one scoped detail loader keyed by company.
  // The CC04 guard drops every result that is no longer current, so a slow
  // response for company A can never overwrite company B. Backend gap: the
  // fleet rollup and lodge financial summary bridges still return the whole
  // portfolio (no lodge-scoped variant exists), so those two reads are
  // filtered to this company here until scoped authority reads land.
  const detailKey = lodgeId ? `client360:${lodgeId}:${scope}` : null
  const { data: detail, error: detailError, loading, reload } = useScopedRead(
    detailKey,
    async () => {
      const id = lodgeId
      const localStatus = await window.api?.barLocal?.getStatus?.()
      if (localStatus?.authority_mode === 'bar_local') {
        return { ok: true, value: { localOnly: true, invoices: [], tickets: [], activityLogs: [], devices: [], financialSummary: null, warnings: null } }
      }
      const { data, errors } = await safeLoadAll(
        window.api.admin.getInvoicesByLodge?.(id) || Promise.reject(new Error('Booking invoice API is unavailable. Restart or update the desktop app.')),
        Promise.resolve([]), // Support uses its independently scoped, paged authority below.
        window.api.admin.getActivityLogs?.({ lodge_id: id, limit: 50 }) || Promise.resolve([]),
        window.api.admin.getFleetHealthRollup?.() || Promise.resolve([]),
        window.api.admin.getLodgeFinancialSummary?.() || Promise.reject(new Error('Financial summary API is unavailable. Restart or update the desktop app.'))
      )
      const [invData, ticketData, logData, deviceData, financialData] = data
      if (financialData?.ok === false) {
        errors[4] = financialData.error || 'Financial summary query failed'
      }
      return {
        ok: true,
        value: {
          invoices: Array.isArray(invData) ? invData : [],
          tickets: Array.isArray(ticketData) ? ticketData : [],
          activityLogs: Array.isArray(logData) ? logData : [],
          devices: (Array.isArray(deviceData) ? deviceData : []).filter(d => d.lodge_id === id),
          financialSummary: financialData?.lodges?.find(row => String(row.lodge_id) === String(id)) || null,
          warnings: hasPartialFailures(errors) ? getFailureSummary(errors, ['Booking Invoices', 'Tickets', 'Activity Logs', 'Fleet Health', 'Financial Summary']) : null
        }
      }
    },
    { enabled: detailKey !== null }
  )

  const supportCursor = supportCursors[supportCursors.length - 1]
  const supportKey = detail && !detail.localOnly && lodgeId
    ? JSON.stringify(['client-support', scope, lodgeId, supportFilter, supportCursor]) : null
  const { data: supportPage, error: supportError, loading: supportLoading, reload: reloadSupport } = useScopedRead(
    supportKey, async () => {
      if (typeof window.api?.admin?.getCommandCentralSupportPage !== 'function') throw new Error('Scoped support paging is unavailable. Update the desktop app.')
      const value = await window.api.admin.getCommandCentralSupportPage(lodgeId, { status: supportFilter || null, limit: 25, cursor: supportCursor })
      return { ok: true, value: /** @type {SupportPage} */ (value) }
    }, { enabled: !!supportKey }
  )
  const changeSupportFilter = (/** @type {string} */ value) => { setSupportFilter(value); setSupportCursors([null]); setActiveTab('tickets') }

  // CC08 interim: scoped, redacted, audited evidence bundle assembled in
  // Main from existing Command Central reads. The pack carries its own
  // limitations (no Bar snapshot producer / revision store exists yet), so
  // this button never claims a live or versioned support snapshot.
  const downloadEvidencePack = async () => {
    if (!lodgeId || evidenceBusy) return
    const request = evidenceFence.current.begin()
    setEvidenceBusy(true)
    setEvidenceError('')
    setEvidenceNotice('')
    try {
      const pack = await window.api.admin.getCompanyEvidencePack?.(lodgeId)
      if (!evidenceFence.current.isCurrent(request)) return
      if (!pack || pack.kind !== 'command-central-company-evidence-pack') {
        throw new Error('Evidence pack API is unavailable in this desktop build. Restart or update the desktop app.')
      }
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `support-evidence-${String(lodgeId).slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setEvidenceNotice('Evidence pack downloaded. It lists its own limitations — it is an interim bundle assembled from Command Central reads, not a Bar support snapshot.')
    } catch (error) {
      if (!evidenceFence.current.isCurrent(request)) return
      setEvidenceError((/** @type {{message?: string}} */ (error))?.message || 'Evidence pack export failed')
    } finally {
      if (evidenceFence.current.isCurrent(request)) setEvidenceBusy(false)
    }
  }

  const invoices = detail?.invoices || []
  const tickets = supportPage?.rows || []
  const caseStatusReview = !supportLoading && !supportError && supportPage ? projectRecentCaseStatuses(lodgeId, supportPage) : null
  const activityLogs = detail?.activityLogs || []
  const devices = detail?.devices || []
  const financialSummary = detail?.financialSummary || null
  const loadWarnings = detail?.warnings || null
  const error = detailError
  const load = reload

  // ── Derived data ──────────────────────────────────────────────────────────
  const activeLicense = licenses.find(l => l.lodge_id === lodgeId && l.is_active !== false)
  const plan = activeLicense?.subscription_plan || 'Trial'
  const planColor = plan === 'Pro' ? 'bg-green-500/20 text-green-300' : plan === 'Standard' ? 'bg-blue-500/20 text-blue-300' : 'bg-gray-500/20 text-gray-300'

  const overdueInvoices = invoices.filter(i => i.status === 'overdue' || i.status === 'unpaid')
  const totalOwed = Number(financialSummary?.total_outstanding || 0)
  // CC14: the lodge financial summary RPC declares no currency; only a
  // row-declared currency (when the source provides one) may label money.
  const currency = financialSummary?.currency || null

  const urgentCount = supportPage?.high_count ?? null

  const staleDevices = devices.filter(d => d.stale)
  const failedDevices = devices.filter(d => d.failed_queue > 0)
  const healthyDevices = devices.filter(d => !d.stale && !(d.failed_queue > 0))

  // ── Risk assessment ──────────────────────────────────────────────────────
  const risks = []
  if (overdueInvoices.length > 0) risks.push({ label: 'Unpaid invoices', color: 'text-red-400', icon: CreditCard })
  if (!activeLicense || activeLicense.is_active === false) risks.push({ label: 'No active license', color: 'text-amber-400', icon: XCircle })
  if (failedDevices.length > 0) risks.push({ label: 'Sync failures', color: 'text-red-400', icon: Server })
  if (staleDevices.length > 0) risks.push({ label: 'Stale devices', color: 'text-amber-400', icon: Activity })
  if (urgentCount > 0) risks.push({ label: `${urgentCount} high-priority open ticket(s)`, color: 'text-orange-400', icon: LifeBuoy })
  if (company?.status === 'disabled') risks.push({ label: 'Account disabled', color: 'text-red-400', icon: XCircle })

  if (detail?.localOnly) return <div className="space-y-4">
    <button onClick={onBack} className="text-xs text-gray-400 hover:text-white">← Back to Companies</button>
    <h2 className="text-xl font-bold text-white">{company.lodge_name || 'Company'}</h2>
    <SupportEvidencePanel businessId={lodgeId} openCases={null} />
    <p className="text-xs text-gray-400">Other company details and case history are unavailable from the local support snapshot.</p>
  </div>

  if (error && !loading && invoices.length === 0 && tickets.length === 0) {
    return (
      <div className="space-y-4">
        <button onClick={onBack} className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors">
          <ArrowLeft size={14} /> Back to Companies
        </button>
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center">
          <AlertTriangle size={32} className="mx-auto mb-3 text-red-400 opacity-60" />
          <ErrorNotice className="text-red-300 text-sm">{error}</ErrorNotice>
          <button onClick={load} className="mt-3 text-xs text-gray-400 hover:text-white underline">Retry</button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Back button */}
      <button onClick={onBack} className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors">
        <ArrowLeft size={14} /> Back to Companies
      </button>

      {loadWarnings && (
        <div className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          <p className="text-amber-300 text-xs flex-1">{loadWarnings}</p>
          <button onClick={load} className="text-xs text-amber-400 hover:text-white underline">Retry</button>
        </div>
      )}

      {/* Company header */}
      <div className="bg-gray-800 rounded-xl p-5">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <Building2 size={20} className="text-purple-400" />
              <h2 className="text-xl font-bold text-white">{company.lodge_name || '—'}</h2>
              {company.status === 'disabled' && <Badge label="Disabled" color="bg-red-500/20 text-red-300" />}
            </div>
            {company.company_name && <p className="text-sm text-gray-400 ml-8">{company.company_name}</p>}
            <div className="flex items-center gap-4 mt-3 ml-8 text-xs text-gray-500">
              {company.email && <span className="flex items-center gap-1"><Mail size={11} /> {company.email}</span>}
              {company.phone && <span className="flex items-center gap-1"><Phone size={11} /> {company.phone}</span>}
              {company.location && <span className="flex items-center gap-1"><MapPin size={11} /> {company.location}</span>}
            </div>
          </div>
          <div className="text-right">
            <Badge label={plan} color={planColor} />
            <p className="text-[10px] text-gray-500 mt-1">Lodge ID: {lodgeId?.slice(0, 8) || '—'}</p>
            {company.trial_started_at && (
              <p className="text-[10px] text-gray-500 mt-0.5">Trial started: {fmt(company.trial_started_at)}</p>
            )}
          </div>
        </div>
      </div>

      {/* CC08 interim evidence export (scoped + redacted + audited in Main) */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={downloadEvidencePack}
          disabled={!lodgeId || evidenceBusy}
          className="inline-flex items-center gap-2 rounded-lg bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-200 hover:bg-gray-700 disabled:opacity-40"
        >
          <Download size={14} />
          {evidenceBusy ? 'Preparing evidence pack…' : 'Download evidence pack (JSON)'}
        </button>
        <span className="text-[11px] text-gray-500">Interim bundle from scoped Command Central reads — not a Bar support snapshot (see pack limitations).</span>
        {evidenceNotice && <span className="text-[11px] text-emerald-300">{evidenceNotice}</span>}
        {evidenceError && <ErrorNotice className="text-[11px] text-red-300">{evidenceError}</ErrorNotice>}
      </div>

      {/* Risk banner */}
      {risks.length > 0 && (
        <div className="bg-red-950/30 border border-red-900/40 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-red-400 mb-2">Risk Status</p>
          <div className="flex flex-wrap gap-2">
            {risks.map((r, i) => (
              <div key={i} className="flex items-center gap-1.5 text-xs">
                <r.icon size={12} className={r.color} />
                <span className={r.color}>{r.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Stats row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-gray-800 rounded-xl p-3 text-center">
          <p className="text-lg font-bold text-white">{invoices.length}</p>
          <p className="text-[10px] text-gray-500">Booking Invoices</p>
        </div>
        <div className="bg-gray-800 rounded-xl p-3 text-center">
          <p className={`text-lg font-bold ${Number(financialSummary?.unpaid_count || 0) > 0 ? 'text-red-400' : 'text-green-400'}`}>{financialSummary?.unpaid_count || 0}</p>
          <p className="text-[10px] text-gray-500">Unpaid Bookings</p>
        </div>
        <div className="bg-gray-800 rounded-xl p-3 text-center">
          <p className={`text-lg font-bold ${(supportPage?.open_count || 0) > 0 ? 'text-amber-400' : 'text-white'}`}>{supportPage?.open_count ?? 'Unknown'}</p>
          <p className="text-[10px] text-gray-500">Open Tickets</p>
        </div>
        <div className="bg-gray-800 rounded-xl p-3 text-center">
          <p className={`text-lg font-bold ${failedDevices.length > 0 ? 'text-red-400' : 'text-green-400'}`}>{devices.length}</p>
          <p className="text-[10px] text-gray-500">Devices</p>
        </div>
      </div>

      {/* Tab nav */}
      <div className="flex items-center gap-2">
        {['overview', 'invoices', 'tickets', 'devices', 'activity'].map(tab => (
          <button key={tab} onClick={() => setActiveTab(tab)}
            className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${activeTab === tab ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === 'overview' && <SupportEvidencePanel businessId={lodgeId}
        openCases={supportLoading || supportError ? null : supportPage?.open_count ?? null} />}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Section title="License & Subscription" icon={CreditCard}>
            {activeLicense ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-gray-400">Plan</span><span className="text-white">{activeLicense.subscription_plan}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">Status</span><span className="text-white">{activeLicense.subscription_state || activeLicense.payment_status || 'active'}</span></div>
                {activeLicense.expires_at && <div className="flex justify-between"><span className="text-gray-400">Expires</span><span className="text-white">{fmt(activeLicense.expires_at)}</span></div>}
                {activeLicense.next_due_date && <div className="flex justify-between"><span className="text-gray-400">Next Due</span><span className="text-white">{fmt(activeLicense.next_due_date)}</span></div>}
                <div className="flex justify-between"><span className="text-gray-400">License Key</span><span className="text-white font-mono text-[10px]">{activeLicense.license_key?.slice(0, 16) || '—'}</span></div>
              </div>
            ) : (
              <p className="text-xs text-gray-500">No active license. Lodge is on trial.</p>
            )}
          </Section>

          <Section title="Financial Summary" icon={Banknote}>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between"><span className="text-gray-400">Total Revenue</span><span className="text-white font-semibold">{fmtMoney(financialSummary?.total_revenue || 0, currency)}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Total Collected</span><span className="text-green-400 font-semibold">{fmtMoney(financialSummary?.total_collected || 0, currency)}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Total Outstanding</span><span className={`font-semibold ${totalOwed > 0 ? 'text-red-400' : 'text-white'}`}>{fmtMoney(totalOwed, currency)}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Paid Bookings</span><span className="text-white">{financialSummary?.paid_count || 0}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Partially Paid</span><span className="text-amber-400">{financialSummary?.partial_count || 0}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Unpaid</span><span className={Number(financialSummary?.unpaid_count || 0) > 0 ? 'text-red-400' : 'text-white'}>{financialSummary?.unpaid_count || 0}</span></div>
            </div>
          </Section>

          <Section title="Support" icon={LifeBuoy}>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between"><span className="text-gray-400">Open Tickets</span><span className="text-white">{supportPage?.open_count ?? 'Unknown'}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">High priority open</span><span className="text-white">{urgentCount ?? 'Unknown'}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Total Tickets</span><span className="text-white">{supportPage?.total ?? 'Unknown'}</span></div>
              <button type="button" className="text-purple-300 underline" onClick={() => changeSupportFilter('active')}>View open cases</button>{' '}
              <button type="button" className="text-purple-300 underline" onClick={() => changeSupportFilter('')}>View all cases</button>
            </div>
          </Section>

          <Section title="App Health" icon={Server}>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between"><span className="text-gray-400">Devices</span><span className="text-white">{devices.length}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Healthy</span><span className="text-green-400">{healthyDevices.length}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Stale</span><span className={staleDevices.length > 0 ? 'text-amber-400' : 'text-white'}>{staleDevices.length}</span></div>
              <div className="flex justify-between"><span className="text-gray-400">Failed</span><span className={failedDevices.length > 0 ? 'text-red-400' : 'text-white'}>{failedDevices.length}</span></div>
            </div>
          </Section>
        </div>
      )}

      {activeTab === 'invoices' && (
        <Section title="Invoices" icon={FileText} error={error} onRetry={load}>
          {invoices.length === 0 ? (
            <p className="text-xs text-gray-500 text-center py-4">No invoices found.</p>
          ) : (
            <div className="space-y-2">
              {invoices.slice(0, 20).map(inv => (
                <div key={inv.id} className="flex items-center justify-between text-xs py-2 border-b border-gray-700 last:border-0">
                  <div>
                    <span className="text-white">{inv.invoice_number || inv.id?.slice(0, 8)}</span>
                    <span className="text-gray-500 ml-2">{fmt(inv.issued_date || inv.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-white font-semibold">{fmtMoney(inv.amount, inv.currency)}</span>
                    <Badge
                      label={inv.status}
                      color={inv.status === 'paid' ? 'bg-green-500/20 text-green-300' : inv.status === 'overdue' ? 'bg-red-500/20 text-red-300' : 'bg-amber-500/20 text-amber-300'}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {activeTab === 'tickets' && (
        <Section title="Support Tickets" icon={LifeBuoy} error={error} onRetry={load}>
          <div className="flex items-center gap-3 text-xs mb-3">
            <label className="text-gray-300">Status{' '}
              <select className="bg-gray-900 text-white" value={supportFilter} onChange={e => changeSupportFilter(e.target.value)}>
                {['', 'active', 'open', 'acknowledged', 'in_progress', 'resolved', 'closed', 'archived'].map(s => <option key={s} value={s}>{s || 'All'}</option>)}
              </select>
            </label>
            <span className="text-gray-400">{supportPage ? `${supportPage.filtered_total} matching · page ${supportCursors.length}` : ''}</span>
          </div>
          {caseStatusReview && <p className="text-xs text-gray-400 mb-3">
            Current page statuses · resolved {caseStatusReview.rows.filter(row => row.status === 'resolved').length} · closed {caseStatusReview.rows.filter(row => row.status === 'closed').length}
            {caseStatusReview.unavailable ? ` · ${caseStatusReview.unavailable} unavailable` : ''} · creation cutoff {caseStatusReview.asOf}.
            {' '}Counts cover this filtered page only. Verified resolution and version match are unknown.
          </p>}
          {supportLoading ? <p className="text-xs text-gray-400">Loading scoped cases…</p> : supportError ? <div>
            <ErrorNotice className="text-xs text-red-300">{supportError}</ErrorNotice>
            <button type="button" onClick={reloadSupport} className="text-xs underline text-purple-300">Retry support</button>
          </div> : tickets.length === 0 ? (
            <p className="text-xs text-gray-500 text-center py-4">No support tickets found.</p>
          ) : (
            <div className="space-y-2">
              {tickets.map(t => (
                <div key={t.id} className="flex items-center justify-between text-xs py-2 border-b border-gray-700 last:border-0">
                  <div>
                    <span className="text-white">{t.title}</span>
                    <span className="text-gray-500 ml-2">{fmt(t.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge label={t.priority || 'normal'} color={
                      t.priority === 'urgent' ? 'bg-red-500/20 text-red-300' :
                      t.priority === 'high' ? 'bg-orange-500/20 text-orange-300' :
                      'bg-gray-500/20 text-gray-300'
                    } />
                    <Badge label={t.status} color={
                      t.status === 'open' ? 'bg-yellow-500/20 text-yellow-300' :
                      t.status === 'in_progress' ? 'bg-blue-500/20 text-blue-300' :
                      'bg-green-500/20 text-green-300'
                    } />
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="flex gap-3 mt-3 text-xs">
            <button type="button" disabled={supportCursors.length <= 1 || supportLoading} onClick={() => setSupportCursors(c => c.slice(0, -1))} className="text-purple-300 disabled:opacity-40">Previous</button>
            <button type="button" disabled={!supportPage?.nextCursor || supportLoading} onClick={() => {
              if (supportPage?.nextCursor) setSupportCursors(c => [...c, supportPage.nextCursor])
            }} className="text-purple-300 disabled:opacity-40">Next</button>
            <button type="button" onClick={reloadSupport} className="text-purple-300">Refresh</button>
          </div>
        </Section>
      )}

      {activeTab === 'devices' && (
        <Section title="Device Health" icon={Server} error={error} onRetry={load}>
          {devices.length === 0 ? (
            <p className="text-xs text-gray-500 text-center py-4">No devices reporting yet.</p>
          ) : (
            <div className="space-y-2">
              {devices.map(d => (
                <div key={d.device_id} className="flex items-center justify-between text-xs py-2 border-b border-gray-700 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${d.failed_queue > 0 ? 'bg-red-500' : d.stale ? 'bg-amber-500' : 'bg-green-500'}`} />
                    <span className="text-white font-mono">{d.device_id?.slice(0, 12)}</span>
                    <Badge label={d.client_type || 'unknown'} color="bg-gray-700 text-gray-300" />
                  </div>
                  <div className="flex items-center gap-4 text-gray-500">
                    <span>Pending: {d.pending_queue || 0}</span>
                    <span>Failed: {d.failed_queue || 0}</span>
                    <span>Unresolved: {d.unresolved || 0}</span>
                    <span>Heartbeat: {d.reported_at ? new Date(d.reported_at).toLocaleString() : 'never'}</span>
                    <span>Last confirmed sync: {d.last_sync_at ? new Date(d.last_sync_at).toLocaleString() : 'never'}</span>
                    <span>Version: not reported</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {activeTab === 'activity' && (
        <Section title="Audit Timeline" icon={Activity} error={error} onRetry={load}>
          {activityLogs.length === 0 ? (
            <p className="text-xs text-gray-500 text-center py-4">No activity logged yet.</p>
          ) : (
            <div className="space-y-2">
              {activityLogs.slice(0, 30).map(log => (
                <div key={log.id} className="flex items-start gap-3 text-xs py-2 border-b border-gray-700 last:border-0">
                  <div className="w-2 h-2 rounded-full bg-purple-400 mt-1.5 shrink-0" />
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-white">{log.action}</span>
                      {log.actor_email && <span className="text-gray-500">by {log.actor_email}</span>}
                    </div>
                    {log.details && <p className="text-gray-500 mt-0.5 line-clamp-1">{typeof log.details === 'string' ? log.details : JSON.stringify(log.details)}</p>}
                  </div>
                  <span className="text-gray-600 shrink-0">{fmt(log.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
      )}

      {loading && (
        <div className="text-center py-4">
          <RefreshCw size={16} className="mx-auto animate-spin text-gray-500" />
        </div>
      )}
    </div>
  )
}
