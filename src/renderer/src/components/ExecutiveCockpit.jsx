// @ts-check
import { useState, useEffect, useCallback } from 'react'
import { BarChart3, TrendingUp, TrendingDown, AlertTriangle, Clock, DollarSign, Users, Server, LifeBuoy, Bell, Building2, Rocket, CheckCircle, XCircle, ArrowUpRight } from 'lucide-react'
import { safeLoadAll, hasPartialFailures, getFailureSummary } from '../utils/safeLoad'
import { buildScopedComparison, currencyMinorScale, groupAmountsByCurrency, minorToDecimalString, parseMoneyAmount, recurringLinesText, summarizeLicenseRecurring } from '../utils/adminMetrics'
import { summarizeLeads } from '../utils/commandCentralCards'

/** @param {string|number|null|undefined} dt */
function fmt(dt) {
  if (!dt) return '—'
  return new Date(dt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

// CC14: money is presented only as validated per-currency lines from
// utils/adminMetrics.js — no bare numbers, no $ prefixes, no default
// currency, and no combined cross-currency totals.
function moneyLinesText(grouped) {
  if (!grouped || grouped.lines.length === 0) return 'Unavailable — currency not declared by source'
  return grouped.lines.map((line) => line.text).join(' · ')
}

/** @typedef {{label: string, value: import('react').ReactNode, color?: string, icon?: import('react').ElementType, sub?: import('react').ReactNode, trend?: number|null}} StatCardProps */
/** @param {StatCardProps} props */
function StatCard({ label, value, color = 'text-white', icon: Icon, sub, trend }) {
  return (
    <div className="bg-gray-800 rounded-xl p-4">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          {Icon && <Icon size={14} className="text-gray-400" />}
          <p className="text-xs text-gray-400 uppercase tracking-wider">{label}</p>
        </div>
        {trend != null && (
          <span className={`flex items-center gap-0.5 text-[10px] font-medium ${trend >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            {trend >= 0 ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
            {trend >= 0 ? '+' : ''}{trend}
          </span>
        )}
      </div>
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
      {sub && <p className="text-[11px] text-gray-500 mt-1">{sub}</p>}
    </div>
  )
}

/** @typedef {{label: string, current: number, max: number, color?: string}} MiniBarProps */
/** @param {MiniBarProps} props */
function MiniBar({ label, current, max, color = 'bg-purple-500' }) {
  const pct = max > 0 ? Math.min(100, (current / max) * 100) : 0
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="w-24 text-gray-400 shrink-0 truncate">{label}</span>
      <div className="flex-1 h-2 bg-gray-700 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="w-16 text-right text-gray-300 font-mono">{current}/{max}</span>
    </div>
  )
}

/**
 * These views match the values passed by AdminCentral and the existing finance,
 * marketing, and fleet IPC producers. They are expected-data assertions only;
 * IPC rows remain unvalidated.
 * @typedef {{status?: string|null, trial_started_at?: string|null}} ExecutiveCompanyExpectedView
 * @typedef {{lodge_id: string|null, subscription_plan: string, is_active: boolean|null}} ExecutiveLicenseExpectedView
 * @typedef {{status: string|null, priority: string|null}} ExecutiveTicketExpectedView
 * @typedef {{lodge_id: string|null, created_at: string}} ExecutiveActivityExpectedView
 * @typedef {{status: string, amount: unknown, currency?: string|null, paid_date?: string|null, updated_at?: string|null}} ExecutiveInvoiceExpectedView
 * @typedef {{date?: string|null, created_at?: string|null, amount: unknown}} ExecutiveExpenseExpectedView
 * @typedef {{status: string}} ExecutiveLeadExpectedView
 * @typedef {{leads?: ExecutiveLeadExpectedView[]}} ExecutiveLeadEnvelopeExpectedView
 * @typedef {{stale_devices?: number|string|null, failed_devices?: number|string|null, total_devices?: number|string|null, healthy_devices?: number|string|null}} ExecutiveFleetSummaryExpectedView
 * @typedef {{companies: ExecutiveCompanyExpectedView[], licenses: ExecutiveLicenseExpectedView[], tickets: ExecutiveTicketExpectedView[], activityLogs: ExecutiveActivityExpectedView[]}} ExecutiveCockpitProps
 */
/** @param {ExecutiveCockpitProps} props */
export default function ExecutiveCockpit({ companies, licenses, tickets, activityLogs }) {
  // These IPC views are expected data, not runtime validation.
  const [invoices, setInvoices] = useState(/** @type {ExecutiveInvoiceExpectedView[]} */ ([]))
  const [expenses, setExpenses] = useState(/** @type {ExecutiveExpenseExpectedView[]} */ ([]))
  const [leads, setLeads] = useState(/** @type {ExecutiveLeadExpectedView[]} */ ([]))
  const [fleetSummary, setFleetSummary] = useState(/** @type {ExecutiveFleetSummaryExpectedView|null} */ (null))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(/** @type {string|null} */ (null))
  const [loadWarnings, setLoadWarnings] = useState(/** @type {string|null} */ (null))

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setLoadWarnings(null)
    try {
      const { data, errors } = await safeLoadAll(
        window.api.admin.getInvoices?.({}) || Promise.resolve([]),
        window.api.admin.getExpenses?.() || Promise.resolve([]),
        window.api.admin.getMarketingLeads?.({}) || Promise.resolve([]),
        window.api.admin.getFleetHealthSummary?.() || Promise.resolve(null)
      )
      const [invData, expData, leadData, fleet] = data
      setInvoices(Array.isArray(invData) ? /** @type {ExecutiveInvoiceExpectedView[]} */ (invData) : [])
      setExpenses(Array.isArray(expData) ? /** @type {ExecutiveExpenseExpectedView[]} */ (expData) : [])
      // Preserve the existing truthy `.leads` fallback without validating it.
      setLeads(Array.isArray(leadData)
        ? /** @type {ExecutiveLeadExpectedView[]} */ (leadData)
        : (/** @type {ExecutiveLeadEnvelopeExpectedView|null|undefined} */ (leadData))?.leads || [])
      setFleetSummary(/** @type {ExecutiveFleetSummaryExpectedView|null} */ (fleet))
      if (hasPartialFailures(errors)) {
        setLoadWarnings(getFailureSummary(errors, ['Invoices', 'Expenses', 'Leads', 'Fleet Health']))
      }
    } catch (err) {
      setError((/** @type {{message?: string}|null|undefined} */ (err))?.message || 'Failed to load cockpit data')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const today = new Date()
  const thirtyDaysAgo = new Date(today); thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
  const thirtyDaysAhead = new Date(today); thirtyDaysAhead.setDate(thirtyDaysAhead.getDate() + 30)

  // ── Company metrics ──────────────────────────────────────────────────────
  const totalCompanies = companies.length
  const activeCompanies = companies.filter(c => c.status !== 'disabled').length
  const proLodges = licenses.filter(l => {
    const plan = (l.subscription_plan || '').toLowerCase()
    return l.is_active !== false && plan === 'pro'
  })
  const activeProCount = new Set(proLodges.map(l => l.lodge_id)).size

  // ── Trial metrics ────────────────────────────────────────────────────────
  const companiesWithTrials = companies.filter(c => c.trial_started_at && !licenses.some(l => l.lodge_id === c.lodge_id && l.is_active !== false))
  const trialsEndingSoon = companiesWithTrials.filter(c => {
    const end = new Date(c.trial_started_at); end.setDate(end.getDate() + 30)
    const daysLeft = Math.ceil((end - today) / 864e5)
    return daysLeft > 0 && daysLeft <= 7
  })
  const trialsExpired = companiesWithTrials.filter(c => {
    const end = new Date(c.trial_started_at); end.setDate(end.getDate() + 30)
    return end < today
  })

  // ── Invoice / recurring metrics (CC14) ───────────────────────────────────
  // MRR/ARR come only from authoritative subscription records (licenses),
  // grouped per currency. Paid invoices are a separate dated receipts flow
  // and are never annualised into a run-rate.
  const overdueInvoices = invoices.filter(i => i.status === 'overdue' || i.status === 'unpaid')
  const overdueCount = overdueInvoices.length
  const overdueGrouped = groupAmountsByCurrency(overdueInvoices, { amountOf: (r) => r.amount, currencyOf: (r) => r.currency })
  const paidThisMonth = invoices.filter(i => i.status === 'paid' && new Date(i.paid_date || i.updated_at) >= thirtyDaysAgo)
  const paidReceiptsGrouped = groupAmountsByCurrency(paidThisMonth, { amountOf: (r) => r.amount, currencyOf: (r) => r.currency })
  const recurring = summarizeLicenseRecurring(licenses)
  const invoicedGrouped = groupAmountsByCurrency(invoices, { amountOf: (r) => r.amount, currencyOf: (r) => r.currency })
  const expensesGrouped = groupAmountsByCurrency(expenses, { amountOf: (r) => r.amount, currencyOf: (r) => r.currency })

  // W14c scoped comparison: last COMPLETE month of paid-invoice receipts vs
  // the median of earlier complete months, per declared currency. Months
  // with no paid invoices are absent coverage (never zero), amounts parse
  // exactly, and buildScopedComparison suppresses (renders nothing) until
  // at least four comparable prior months exist — no fabricated delta.
  const paidComparisonMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  const paidComparisonMonthKey = `${paidComparisonMonth.getFullYear()}-${String(paidComparisonMonth.getMonth() + 1).padStart(2, '0')}`
  const paidComparisons = (() => {
    /** @type {Map<string, Map<string, bigint>>} */
    const byCurrency = new Map()
    for (const inv of invoices) {
      if (inv.status !== 'paid') continue
      const code = typeof inv.currency === 'string' ? inv.currency.trim().toUpperCase() : ''
      if (!/^[A-Z]{3}$/.test(code)) continue
      const parsed = parseMoneyAmount(inv.amount, code)
      if (!parsed.ok) continue
      const when = new Date(inv.paid_date || inv.updated_at || '')
      if (!Number.isFinite(when.getTime())) continue
      const key = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}`
      if (!byCurrency.has(code)) byCurrency.set(code, new Map())
      const months = byCurrency.get(code)
      months.set(key, (months.get(key) ?? 0n) + parsed.minor)
    }
    /** @type {ReturnType<typeof buildScopedComparison>[]} */
    const compared = []
    for (const [code, months] of byCurrency) {
      const scale = currencyMinorScale(code)
      if (scale === null) continue
      const currentMinor = months.get(paidComparisonMonthKey)
      if (currentMinor === undefined) continue
      const baselineKeys = [...months.keys()].filter((k) => k < paidComparisonMonthKey).sort()
      const comparison = buildScopedComparison({
        current: minorToDecimalString(currentMinor, scale),
        baselineValues: baselineKeys.map((k) => minorToDecimalString(months.get(k) ?? 0n, scale)),
        currency: code,
        baselineCurrencies: baselineKeys.map(() => code)
      })
      if (comparison.status === 'compared') compared.push(comparison)
    }
    return compared
  })()
  const paidComparisonMonthLabel = paidComparisonMonth.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })

  // ── Support metrics ──────────────────────────────────────────────────────
  const openTickets = tickets.filter(t => t.status === 'open' || t.status === 'in_progress')
  const urgentTickets = openTickets.filter(t => t.priority === 'urgent' || t.priority === 'high')

  // ── Fleet metrics ────────────────────────────────────────────────────────
  const staleDevices = fleetSummary?.stale_devices || 0
  const failedDevices = fleetSummary?.failed_devices || 0
  const totalDevices = fleetSummary?.total_devices || 0

  // ── Sales pipeline (CC11 shared normaliser: converted→won, dropped→archived,
  // unknown stages in a review bucket — the same counts as Leads/Bulk/Today) ──
  const leadSummary = summarizeLeads(Array.isArray(leads) ? leads : [])
  const newLeads = { length: leadSummary.counts.new }
  const contactedLeads = { length: leadSummary.counts.contacted }
  const convertedLeads = { length: leadSummary.counts.won }
  const conversionRate = leadSummary.conversionRate

  // ── Activity ─────────────────────────────────────────────────────────────
  const recentLogs = activityLogs.filter(l => new Date(l.created_at) >= thirtyDaysAgo)

  // ── Attention needed ─────────────────────────────────────────────────────
  /** @type {Array<{icon: import('react').ElementType, color: string, label: string, sub: string}>} */
  const attention = []
  if (overdueCount > 0) attention.push({ icon: DollarSign, color: 'text-red-400', label: `${overdueCount} overdue invoice${overdueCount !== 1 ? 's' : ''}`, sub: `Total: ${moneyLinesText(overdueGrouped)}` })
  if (trialsEndingSoon.length > 0) attention.push({ icon: Clock, color: 'text-amber-400', label: `${trialsEndingSoon.length} trial${trialsEndingSoon.length !== 1 ? 's' : ''} ending soon`, sub: 'Within 7 days' })
  if (trialsExpired.length > 0) attention.push({ icon: XCircle, color: 'text-red-400', label: `${trialsExpired.length} expired trial${trialsExpired.length !== 1 ? 's' : ''}`, sub: 'Conversion opportunity' })
  if (urgentTickets.length > 0) attention.push({ icon: LifeBuoy, color: 'text-orange-400', label: `${urgentTickets.length} urgent ticket${urgentTickets.length !== 1 ? 's' : ''}`, sub: 'Needs immediate attention' })
  if (failedDevices > 0) attention.push({ icon: Server, color: 'text-red-400', label: `${failedDevices} device${failedDevices !== 1 ? 's' : ''} with failures`, sub: 'Sync issues detected' })
  if (staleDevices > 0) attention.push({ icon: Bell, color: 'text-amber-400', label: `${staleDevices} stale device${staleDevices !== 1 ? 's' : ''}`, sub: 'Haven\'t reported in >10 minutes' })
  if (newLeads.length > 0) attention.push({ icon: ArrowUpRight, color: 'text-blue-400', label: `${newLeads.length} new lead${newLeads.length !== 1 ? 's' : ''}`, sub: 'Awaiting first contact' })

  if (error) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <BarChart3 className="text-purple-400" size={20} />
          <h2 className="text-white font-semibold text-lg">Executive Cockpit</h2>
        </div>
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center">
          <AlertTriangle size={32} className="mx-auto mb-3 text-red-400 opacity-60" />
          <p className="text-red-300 text-sm">{error}</p>
          <button onClick={load} className="mt-3 text-xs text-gray-400 hover:text-white underline">Retry</button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BarChart3 className="text-purple-400" size={20} />
          <h2 className="text-white font-semibold text-lg">Executive Cockpit</h2>
        </div>
        <button onClick={load} className="text-xs text-gray-400 hover:text-white transition-colors">
          {loading ? 'Loading...' : 'Refresh'}
        </button>
      </div>

      {loadWarnings && (
        <div className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          <p className="text-amber-300 text-xs flex-1">{loadWarnings}</p>
          <button onClick={load} className="text-xs text-amber-400 hover:text-white underline">Retry</button>
        </div>
      )}

      {/* Attention needed */}
      {attention.length > 0 && (
        <div className="bg-red-950/30 border border-red-900/40 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-red-400 mb-3">Attention Needed</p>
          <div className="space-y-2">
            {attention.map((a, i) => (
              <div key={i} className="flex items-center gap-3">
                <a.icon size={14} className={a.color} />
                <div>
                  <span className="text-sm text-white">{a.label}</span>
                  {a.sub && <span className="text-xs text-gray-500 ml-2">{a.sub}</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Key metrics */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="Total Lodges" value={totalCompanies} icon={Building2} sub={`${activeCompanies} active`} />
        <StatCard label="Pro Lodges" value={activeProCount} icon={CheckCircle} color="text-green-400" />
        <StatCard label="Recurring subscriptions (MRR)" value={recurringLinesText(recurring) || 'Unavailable'} icon={DollarSign} color="text-emerald-400" sub={recurring.lines.length ? `ARR: ${recurring.lines.map((l) => l.arrText).join(' · ')}` : 'No declared-currency subscriptions'} />
        <StatCard label="Open Tickets" value={openTickets.length} icon={LifeBuoy} color={urgentTickets.length > 0 ? 'text-orange-400' : 'text-white'} sub={`${urgentTickets.length} urgent`} />
      </div>

      {/* Secondary metrics */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="Overdue Invoices" value={overdueCount} icon={AlertTriangle} color={overdueCount > 0 ? 'text-red-400' : 'text-green-400'} sub={overdueCount > 0 ? `${moneyLinesText(overdueGrouped)} outstanding` : 'All clear'} />
        <StatCard label="Trials (7d)" value={trialsEndingSoon.length} icon={Clock} color={trialsEndingSoon.length > 0 ? 'text-amber-400' : 'text-white'} sub={`${trialsExpired.length} expired`} />
        <StatCard label="Fleet Health" value={totalDevices} icon={Server} color={failedDevices > 0 ? 'text-red-400' : 'text-green-400'} sub={`${failedDevices} failed, ${staleDevices} stale`} />
        <StatCard label="Sales Pipeline" value={leadSummary.totalActive} icon={TrendingUp} color="text-blue-400" sub={`${convertedLeads.length} won (${conversionRate}%)${leadSummary.reviewCount ? ` · ${leadSummary.reviewCount} needs stage review` : ''}`} />
      </div>

      {/* Two-column layout: Revenue trend + Support burden */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Revenue breakdown */}
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-3">Revenue Overview</p>
          <div className="space-y-3">
            <MiniBar label="Paid (30d)" current={paidThisMonth.length} max={invoices.length || 1} color="bg-green-500" />
            <MiniBar label="Overdue" current={overdueCount} max={invoices.length || 1} color="bg-red-500" />
            <MiniBar label="Expenses (30d)" current={expenses.filter(e => new Date(e.date || e.created_at) >= thirtyDaysAgo).length} max={expenses.length || 1} color="bg-amber-500" />
          </div>
          <div className="mt-4 pt-3 border-t border-gray-700 grid grid-cols-2 gap-3 text-xs">
            <div>
              <p className="text-gray-500">Total Invoiced</p>
              <p className="text-white font-semibold">{moneyLinesText(invoicedGrouped)}</p>
            </div>
            <div>
              <p className="text-gray-500">Total Expenses</p>
              <p className="text-white font-semibold">{moneyLinesText(expensesGrouped)}</p>
            </div>
          </div>
          <p className="text-[10px] text-gray-500 mt-2">Paid receipts (30d, dated flow — not MRR): {moneyLinesText(paidReceiptsGrouped)}</p>
          {paidComparisons.map((c) => (
            <p key={c.currency} className="text-[10px] text-gray-400 mt-1">Paid invoices {c.currency} {paidComparisonMonthLabel}: {c.direction} {c.delta} ({c.deltaPct}%) vs prior-month median {c.median}</p>
          ))}
        </div>

        {/* Support & Activity */}
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-3">Support & Activity</p>
          <div className="space-y-3">
            <MiniBar label="Open" current={tickets.filter(t => t.status === 'open').length} max={tickets.length || 1} color="bg-yellow-500" />
            <MiniBar label="In Progress" current={tickets.filter(t => t.status === 'in_progress').length} max={tickets.length || 1} color="bg-blue-500" />
            <MiniBar label="Resolved" current={tickets.filter(t => t.status === 'resolved').length} max={tickets.length || 1} color="bg-green-500" />
          </div>
          <div className="mt-4 pt-3 border-t border-gray-700 text-xs">
            <p className="text-gray-500 mb-2">Recent Activity (30d)</p>
            <div className="grid grid-cols-2 gap-2">
              <div><span className="text-white font-semibold">{recentLogs.length}</span> <span className="text-gray-500">actions</span></div>
              <div><span className="text-white font-semibold">{new Set(recentLogs.map(l => l.lodge_id)).size}</span> <span className="text-gray-500">lodges active</span></div>
            </div>
          </div>
        </div>
      </div>

      {/* Sales pipeline */}
      <div className="bg-gray-800 rounded-xl p-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-3">Sales Pipeline</p>
        <div className="flex items-center gap-6">
          {[
            { label: 'New', count: newLeads.length, color: 'text-blue-400' },
            { label: 'Contacted', count: contactedLeads.length, color: 'text-amber-400' },
            { label: 'Won', count: convertedLeads.length, color: 'text-green-400' },
            { label: 'Dropped (archived)', count: leadSummary.archivedCount, color: 'text-red-400' }
          ].map(s => (
            <div key={s.label} className="text-center">
              <p className={`text-xl font-bold ${s.color}`}>{s.count}</p>
              <p className="text-[10px] text-gray-500 uppercase">{s.label}</p>
            </div>
          ))}
          <div className="ml-auto text-right">
            <p className="text-xs text-gray-500">Conversion Rate</p>
            <p className="text-lg font-bold text-white">{conversionRate}%</p>
          </div>
        </div>
      </div>

      {/* Fleet summary */}
      {fleetSummary && (
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400 mb-3">Fleet Status</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
            <div>
              <p className="text-lg font-bold text-white">{fleetSummary.total_devices}</p>
              <p className="text-[10px] text-gray-500">Total Devices</p>
            </div>
            <div>
              <p className="text-lg font-bold text-green-400">{fleetSummary.healthy_devices}</p>
              <p className="text-[10px] text-gray-500">Healthy</p>
            </div>
            <div>
              <p className="text-lg font-bold text-amber-400">{fleetSummary.stale_devices}</p>
              <p className="text-[10px] text-gray-500">Stale</p>
            </div>
            <div>
              <p className="text-lg font-bold text-red-400">{fleetSummary.failed_devices}</p>
              <p className="text-[10px] text-gray-500">Failed</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
