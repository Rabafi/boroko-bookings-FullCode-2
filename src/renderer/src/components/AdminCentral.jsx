// @ts-check
import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, useReducer, lazy, Suspense } from 'react'
import { createInitialRouteState, legacySectionForRoute, reduceCcRoute } from './command-central/routeReducer.js'
import { createCcReadFence } from './command-central/readFence.js'
import { commandCentralOperatorScope } from './command-central/operatorScope.js'
import { readPendingSupportIntent, savePendingSupportIntent } from './command-central/supportPendingIntent.js'
import { readSupportLifecycleIntent, saveSupportLifecycleIntent, clearSupportLifecycleIntent } from './command-central/supportLifecycleIntent.js'
import { readCompanyLifecycleIntent, saveCompanyLifecycleIntent, completeCompanyLifecycleIntent, listCompanyLifecycleIntents } from './command-central/companyLifecycleIntent.js'
import { createLeadDraftWriter, decodeLeadDraft, encodeLeadDraft, rebaseLeadDraft } from './command-central/leadDraftPersistence.js'
import { decodeBroadcastDrafts, encodeBroadcastDrafts, upsertBroadcastDraft } from './command-central/broadcastDraftPersistence.js'
import { CC_ADVANCED_DESTINATIONS, CC_EVERYDAY_DESTINATIONS, CC_SECONDARY_DESTINATIONS, destinationForSection } from './command-central/destinations.js'
import { routeActionForResult } from './command-central/searchAdapter.js'
import SearchOverlay from './command-central/SearchOverlay.jsx'
import { useAuth } from '../app-context'
import { safeLoadAll } from '../utils/safeLoad'
import { timeAgo as sharedTimeAgo, formatMoney, fmtDate } from '../utils/timeAgo'
import { useToast } from './shared/Toast'
import { DarkConfirmDialog } from './shared/DarkConfirmDialog'
import { useTableSort, SortableHeader } from '../hooks/useTableSort'
import { BarChart, DonutChart, Sparkline, HorizontalBar } from './shared/Charts'
import { ErrorNotice } from './shared/ErrorNotice'
const LicensingWorkbench = lazy(() => import('./LicensingWorkbench'))
const ExecutiveCockpit = lazy(() => import('./ExecutiveCockpit'))
const Client360 = lazy(() => import('./Client360'))
const AccountingDashboard = lazy(() => import('./AccountingDashboard'))
const AdminToday = lazy(() => import('./AdminToday'))
const GlobalSearch = lazy(() => import('./GlobalSearch'))
const BulkActions = lazy(() => import('./BulkActions'))
const SystemHealth = lazy(() => import('./SystemHealth'))
const Notifications = lazy(() => import('./Notifications'))
const Fleet = lazy(() => import('./Fleet'))
const Releases = lazy(() => import('./Releases'))
const SurfaceIntelligence = lazy(() => import('./SurfaceIntelligence'))
const SubscriptionRequests = lazy(() => import('./SubscriptionRequests'))
const EnterpriseWorkflowWorkspace = lazy(() => import('./EnterpriseWorkflowWorkspace'))
const PaymentGatewayConfig = lazy(() => import('./PaymentGatewayConfig'))
const StarterRecoveryWorkspace = lazy(() => import('./StarterRecoveryWorkspace'))
import Pagination, { usePagination } from './shared/Pagination'
import {
  MONTHLY_USAGE_RESET_COPY,
  SUBSCRIPTION_PLAN_ORDER,
  buildUpgradeRequestMessage,
  getPlanRecommendation,
  getPlanUsageLimits,
  getSubscriptionPlan,
  formatPlanLimits,
  getUsageLimitStatusWithGrace,
  getUsagePriorityScore,
  getUsageStateKey,
  getUsageStatePresentation,
  normalizeSubscriptionPlan,
  trackUpgradeIntent
} from '../../../shared/subscriptionPlans'
import { normalizeSupportMessages, supportMessageSide, supportSenderMeta, supportSenderName } from '../../../shared/supportThreads'
import {
  LayoutDashboard, Building2, CreditCard, ToggleRight, Megaphone,
  LifeBuoy, Activity, LogOut, Shield, RefreshCw, Plus, Trash2,
  Copy, CheckCircle, XCircle, Key, ChevronRight, X, AlertTriangle, AlertCircle,
  Clock, TrendingUp, Users, Home, Wrench, DollarSign, Edit3,
  Mail, Send, CheckCircle2, Eye, EyeOff, Receipt, FileText,
  BarChart3, Filter, Wallet, Printer, Bell, Server, Rocket,
  Zap, Search, CheckSquare
} from 'lucide-react'
import { formatLocalDate, localToday } from '../utils/localDate'
import { TRIAL_LENGTH_DAYS, DEFAULT_TAX_RATE, ACTION_ICON } from '../constants/adminConstants'
import ErrorBoundary from './shared/ErrorBoundary'
import { ADMIN_READ_SPECS, callDecodedAdminApi, createScopedReadGuard } from '../utils/adminApi'
import { useScopedRead } from '../utils/useScopedRead'
import { groupAmountsByCurrency, minorToDecimalString, parseMoneyAmount, presentMoneyAmount, recurringLinesText, summarizeLicenseRecurring } from '../utils/adminMetrics'
import { clearCommercialIntent, createSubmitGuard, getOrCreateCommercialIntent } from '../utils/commercialBillingIntent'
import { buildCanonicalActivityFilters, escapeSpreadsheetCell, filterAndPageActivityLogs, previewActivityExport } from '../utils/adminAuditScope'
import { BIZ_EMOJI, BIZ_LABEL, ALL_FEATURES, FEAT_LABEL, INVOICE_CURRENCIES } from '../constants/adminConstants'
import { resolveProductFamily, getProductFamilyLabel, getRuntimeProductId } from '../../../shared/productIdentity'
import { commercialInvoiceExecutionPolicy } from '../../../shared/commercialInvoicePolicy'
import { buildSupportMailto } from '../../../shared/publicEndpoints'
import { broadcastRowState, buildCredentialChooserOptions, buildEmailConfigPayload, buildLeadUpdatePayload, createLeadEditState, dedupeOverdueFollowUps, filterLeadHistory, freezeBroadcastReview, isBroadcastReviewCurrent, isLeadSaveConfirmed, isLeadWorkStage, isOpenTicketStatus, leadEditConflict, normalizeLeadStage, reduceLeadEdit, resolveChosenCredentialUser, resolveEmailSecretStateOnLoad, resolveSupportSavePlan, sortRowsWithIdTieBreak, summarizeLeads, supportIntentFingerprint, validateLeadEdit } from '../utils/commandCentralCards'
import { availableManagedSetupWorkflows, managedSetupFormKey, managedSetupUnavailableNotice } from '../utils/managedSetup'
import { evaluateTestResetEligibility, isResetPreviewExpired, maskDiagnosticId, validateResetPreviewBinding } from '../../../shared/testResetGuard'

// ── Subscription Tiers ────────────────────────────────────────────────────────
const TIERS = SUBSCRIPTION_PLAN_ORDER
const TIER_DESC = Object.fromEntries(TIERS.map((planName) => [planName, getSubscriptionPlan(planName).pitch]))
const TIER_FLAGS = {
  Starter: {
    reports: false, expenses: false, staff: false, pwa: false, audit: false,
    conference: false, pool: false, pos: false, inventory: false,
    supplies: false, import: false
  },
  Standard: {
    reports: true, expenses: true, staff: true, pwa: false, audit: true,
    conference: true, pool: true, pos: false, inventory: false,
    supplies: false, import: true
  },
  Pro: {
    reports: true, expenses: true, staff: true, pwa: true, audit: true,
    conference: true, pool: true, pos: true, inventory: true,
    supplies: true, import: true
  }
}
const PRIORITY_COLOR = { Low: 'text-gray-400', Normal: 'text-blue-400', High: 'text-orange-400', Urgent: 'text-red-400' }
const STATUS_COLOR = { open: 'bg-yellow-500/20 text-yellow-300', acknowledged: 'bg-amber-500/20 text-amber-300', in_progress: 'bg-blue-500/20 text-blue-300', resolved: 'bg-green-500/20 text-green-300', closed: 'bg-gray-500/20 text-gray-400' }
const DEFAULT_PLAN = 'Starter'

/**
 * Expected projection from admin.getCompanyUsers (users query in
 * main/domains/admin.js). IPC rows are not runtime-validated by this view.
 * Company records follow normalizeCompanySettingsRow in the same main domain.
 * Company usage records mirror getCompanyStats and license rows mirror
 * normalizeLicenseRow/getLicenses in that domain. IPC values are not validated
 * by these expected-data views.
 * Bookkeeping rows mirror the commercial billing RPC projection and the
 * expenses read/cache producer. Renderer IPC/cache values remain unvalidated.
 * Dashboard rows mirror the fields consumed from normalized admin queries and
 * the get_command_central_audit_log RPC. These are expected IPC views only.
 * @typedef {{bookings: number, rooms: number, users: number}} CompanyUsageMetrics
 * @typedef {{label: string, recommendedPlan: string|null, reason: string, tone?: string, strong?: boolean, details?: string, currentUsage?: CompanyUsageMetrics, currentUsagePct?: CompanyUsageMetrics, metrics?: unknown[]}} CompanyUsageRecommendation
 * @typedef {{ id: string, auth_user_id: string|null, name: string|null, email: string|null, role: string, status: string|null, lodge_id: string, created_at: string|null, pwa_enabled: boolean|null, pwa_password_set_at: string|null, pwa_disabled_reason: string|null, pwa_password_reset_by: string|null }} CompanySecurityUser
 * @typedef {{ lodge_id: string, lodge_name: string }} AdminCompanyIdentity
 * @typedef {{ lodge_id: string, lodge_name: string, company_name: string, business_type: string, property_type: string, city: string, country: string, email: string, phone: string, operating_profile: Record<string, unknown>, updated_at: string|null, setup_complete: boolean, trial_started_at: string|null, deleted: boolean }} AdminCompanyRecord
 * @typedef {{success: true}|{success: false, error: string}} CompanyLifecycleResultExpected
 * @typedef {{lodge_id: string, event_group: string, kept_booking_id: string, removed_booking_count: number}} DuplicateEventRepairRowExpected
 * @typedef {{success: true, repaired: DuplicateEventRepairRowExpected[]}|{success: false, error: string}} DuplicateEventRepairResultExpected
 * @typedef {Record<string, unknown> & {percentUsed?: number}} CompanyUsageStatus
 * @typedef {{ rooms: number, users: number, bookings_30d: number, monthly_confirmed_bookings: number, monthly_created_bookings: number, plan: string, usage: {monthlyBookings: number, targetMonthBookings: number, creationMonthBookings: number, rooms: number, users: number}, usage_limits: Record<string, number|null>, usage_status: {bookings: CompanyUsageStatus, booking_target_month: CompanyUsageStatus, booking_creation_month: CompanyUsageStatus, rooms: CompanyUsageStatus, users: CompanyUsageStatus}, warning: string, recommendation: Record<string, unknown>, next_recommended_plan: string, monthly_reset_copy: string, expenses_30d: number, open_maintenance: number, open_support?: number, last_booking_date: string|null}} CompanyUsageStats
 * @typedef {{ id: string, lodge_id: string|null, lodge_name: string, business_type: string, subscription_plan: string, subscription_state: string, payment_status: string, is_active: boolean, monthly_fee: number|string|null, currency: string|null, issued_at: string|null, expires_at: string|null, next_due_date: string|null, last_payment_date: string|null, created_at?: string|null, updated_at?: string|null }} CompanyLicenseUsageView
 * @typedef {{ id: string, invoice_number: string, lodge_id: string, lodge_name: string, product_id: string, status: string, currency: string, issued_date: string|null, due_date: string|null, amount: number|string, balance_due: number|string|null, package_name: string|null, description: string|null, paid_date?: unknown, notes?: unknown }} CommercialInvoiceRow
 * @typedef {{ rows?: unknown }} CommercialInvoiceListExpected
 * @typedef {{ month: string, amount: number|string }} CommercialBillingMonth
 * @typedef {{ success: true, source: string, currency: string, total: number|string, outstanding: number|string, paid_count: number, pending_count: number, byMonth: CommercialBillingMonth[] }} CommercialBillingSummary
 * @typedef {{ id: string, date: string, category: string|null, amount: number|string, description: string, currency?: unknown, vendor?: unknown }} AdminExpenseRow
 * @typedef {{ type: 'invoice'|'expense', id: string }} BookkeepingConfirmState
 * @typedef {CompanyLicenseUsageView & {billing_cycle?: unknown}} AdminDashboardLicense
 * @typedef {{id: string, status: string, priority: string, category?: string|null}} AdminDashboardSupportTicket
 * @typedef {{id: string, lodge_id: string|null, lodge_name: string|null, action: string, created_at: string}} AdminDashboardActivityLog
 * @typedef {DateConstructor & {new(value: string|null): Date}} CompanyDateConstructor
 */

// ── Helpers ───────────────────────────────────────────────────────────────────
/** @param {unknown} plan */
function normalizePlanName(plan) {
  return normalizeSubscriptionPlan(plan)
}

/** @param {unknown} value */
function lodgeKey(value) {
  return String(value || '').trim().toLowerCase()
}

const UNASSIGNED_LICENSE_STATES = new Set(['cancelled', 'expired', 'superseded', 'deleted', 'inactive'])

/** @param {CompanyLicenseUsageView|null|undefined} license */
function isAssignedLicense(license) {
  if (!license || !lodgeKey(license.lodge_id) || license.is_active === false) return false
  const state = String(license.subscription_state || license.payment_status || 'active').toLowerCase()
  return !UNASSIGNED_LICENSE_STATES.has(state)
}

/** @param {CompanyLicenseUsageView} license */
function licenseSortTime(license) {
  const value = license?.updated_at || license?.issued_at || license?.created_at || license?.expires_at || license?.next_due_date
  const time = value ? new Date(value).getTime() : 0
  return Number.isFinite(time) ? time : 0
}

/** @param {CompanyLicenseUsageView|null} current @param {CompanyLicenseUsageView} candidate */
function pickPreferredLicense(current, candidate) {
  if (!current) return candidate
  const currentPlanRank = SUBSCRIPTION_PLAN_ORDER.indexOf(normalizePlanName(current.subscription_plan))
  const candidatePlanRank = SUBSCRIPTION_PLAN_ORDER.indexOf(normalizePlanName(candidate.subscription_plan))
  if (candidatePlanRank !== currentPlanRank) return candidatePlanRank > currentPlanRank ? candidate : current
  return licenseSortTime(candidate) >= licenseSortTime(current) ? candidate : current
}

/** @param {CompanyLicenseUsageView[]} licenses @param {string|null|undefined} lodgeId */
function getAssignedLicenseForLodge(licenses, lodgeId) {
  const target = lodgeKey(lodgeId)
  return (licenses || []).reduce((best, license) => {
    if (!isAssignedLicense(license) || lodgeKey(license.lodge_id) !== target) return best
    return pickPreferredLicense(best, license)
  }, /** @type {CompanyLicenseUsageView|null} */ (null))
}

/** @param {CompanyLicenseUsageView[]} licenses @param {string|null|undefined} lodgeId */
function getAssignedPlanForLodge(licenses, lodgeId) {
  const activeLicense = getAssignedLicenseForLodge(licenses, lodgeId)
  return activeLicense ? normalizePlanName(activeLicense.subscription_plan) : null
}

/** @param {unknown} plan */
function getPlanFlags(plan) {
  // Partial plan lookup preserves the existing direct property read and fallback.
  return { ...((/** @type {Partial<Record<ReturnType<typeof normalizePlanName>, typeof TIER_FLAGS.Starter>>} */ (TIER_FLAGS))[normalizePlanName(plan)] || TIER_FLAGS[DEFAULT_PLAN]) }
}

/** @param {CompanyLicenseUsageView[]} licenses @param {string|null|undefined} lodgeId */
function getLicensePlanForLodge(licenses, lodgeId) {
  const activeLicense = getAssignedLicenseForLodge(licenses, lodgeId)
  return activeLicense ? normalizePlanName(activeLicense.subscription_plan) : null
}

/** @param {CompanyLicenseUsageView|null|undefined} license */
function getSubscriptionStatusLabel(license) {
  return String(license?.subscription_state || license?.payment_status || 'active').replace(/_/g, ' ')
}

/** @param {CompanyLicenseUsageView|null|undefined} license */
function subscriptionStatusTone(license) {
  const raw = String(license?.subscription_state || license?.payment_status || 'active').toLowerCase()
  if (raw === 'active' || raw === 'licensed') return 'bg-green-500/20 text-green-300'
  if (raw === 'trial' || raw === 'free') return 'bg-blue-500/20 text-blue-300'
  if (raw === 'grace_period' || raw === 'overdue') return 'bg-amber-500/20 text-amber-300'
  if (raw === 'suspended' || raw === 'cancelled' || raw === 'expired') return 'bg-red-500/20 text-red-300'
  return 'bg-gray-500/20 text-gray-400'
}

/** @param {string|null|undefined} dt */
function fmt(dt) {
  if (!dt) return '—'
  return new Date(dt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * The company normalizer returns a string timestamp or null. JavaScript Date
 * accepts null (as epoch zero), although the TypeScript lib overload omits it.
 * @param {string|null} value
 * @returns {number}
 */
function companyTimestamp(value) {
  return new (/** @type {CompanyDateConstructor} */ (Date))(value).getTime()
}

/** @param {CompanyUsageStatus} [status] */
function usageBadgeMeta(status = {}) {
  const presentation = getUsageStatePresentation(status)
  return presentation
}

/** @param {CompanyUsageStats|null} [stats] @param {CompanyLicenseUsageView[]} [licenses] @param {AdminCompanyRecord|null} [company] */
function getCompanyUsageRollup(stats = null, licenses = [], company = null) {
  if (!stats?.usage_status) {
    return {
      label: 'Unknown',
      cls: 'bg-gray-700 text-gray-300',
      key: 'unknown',
      plan: normalizePlanName(stats?.plan || getLicensePlanForLodge(licenses, company?.lodge_id)),
      recommendation: /** @type {CompanyUsageRecommendation} */ ({
        label: 'Unknown',
        recommendedPlan: normalizePlanName(stats?.plan || getLicensePlanForLodge(licenses, company?.lodge_id)),
        reason: 'No usage data'
      })
    }
  }
  const plan = normalizePlanName(stats?.plan || getLicensePlanForLodge(licenses, company?.lodge_id))
  const allStatuses = [
    stats.usage_status.bookings,
    stats.usage_status.rooms,
    stats.usage_status.users
  ]
  const priority = [...allStatuses].sort((a, b) => getUsagePriorityScore(b) - getUsagePriorityScore(a))[0] || allStatuses[0]
  const badge = usageBadgeMeta(priority)
  const usage = stats.usage || {}
  /** @type {CompanyUsageRecommendation} */
  const recommendation = getPlanRecommendation({
    plan,
    bookingsUsage: usage.monthlyBookings ?? stats.monthly_confirmed_bookings ?? 0,
    roomsUsage: usage.rooms ?? stats.rooms ?? 0,
    usersUsage: usage.users ?? stats.users ?? 0,
    limits: stats.usage_limits || getPlanUsageLimits(plan)
  })
  return {
    ...badge,
    key: badge.key || badge.label.toLowerCase().replace(/\s+/g, '_'),
    plan,
    recommendation,
    usage: {
      bookings: Number(usage.monthlyBookings ?? stats.monthly_confirmed_bookings ?? 0),
      rooms: Number(usage.rooms ?? stats.rooms ?? 0),
      users: Number(usage.users ?? stats.users ?? 0)
    },
    usageLimits: stats.usage_limits || getPlanUsageLimits(plan),
    bookingStatus: stats.usage_status.bookings,
    bookingStateKey: getUsageStateKey(stats.usage_status.bookings),
    roomStatus: stats.usage_status.rooms,
    roomStateKey: getUsageStateKey(stats.usage_status.rooms),
    userStatus: stats.usage_status.users,
    userStateKey: getUsageStateKey(stats.usage_status.users),
    statusKey: getUsageStateKey(priority),
    lastBookingDate: stats.last_booking_date || null
  }
}

function usagePriorityScore(key = '') {
  return getUsagePriorityScore(key)
}
const timeAgo = sharedTimeAgo

/** @param {{text: string}} props */
function CopyBtn({ text }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000) }}
      className="p-1 text-gray-500 hover:text-gray-300 transition-colors"
      title="Copy"
    >
      {copied ? <CheckCircle size={13} className="text-green-400" /> : <Copy size={13} />}
    </button>
  )
}

/** @param {{onClose: () => void}} props */
function ShortcutsModal({ onClose }) {
  const shortcuts = [
    { keys: ['Ctrl', 'K'], desc: 'Search without leaving the current record' },
    { keys: ['?'], desc: 'Show keyboard shortcuts' },
    { keys: ['1'], desc: 'Go to Today' },
    { keys: ['2'], desc: 'Go to Customers' },
    { keys: ['3'], desc: 'Go to Access & billing' },
    { keys: ['4'], desc: 'Go to Finance Office' },
    { keys: ['5'], desc: 'Go to Support' },
    { keys: ['6'], desc: 'Go to Advanced → Communications' },
    { keys: ['7'], desc: 'Go to Devices' },
    { keys: ['8'], desc: 'Go to History' },
    { keys: ['9'], desc: 'Go to Advanced → Admin Tools' },
    { keys: ['Esc'], desc: 'Close modal / drawer' },
  ]
  return (
    <Modal title="Keyboard Shortcuts" onClose={onClose}>
      <div className="space-y-2">
        {shortcuts.map(({ keys, desc }) => (
          <div key={desc} className="flex items-center justify-between py-1.5">
            <span className="text-sm text-gray-300">{desc}</span>
            <div className="flex items-center gap-1">
              {keys.map(k => (
                <kbd key={k} className="px-2 py-0.5 text-[11px] font-mono text-gray-400 bg-gray-700 border border-gray-600 rounded">{k}</kbd>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  )
}

/** @param {{label: string, value: string | number, color?: string, sub?: import('react').ReactNode}} props */
function StatCard({ label, value, color = 'text-white', sub }) {
  return (
    <div className="bg-gray-800 rounded-xl p-4">
      <p className={`text-2xl font-bold ${color}`}>{value}</p>
      <p className="text-xs text-gray-400 mt-0.5">{label}</p>
      {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
    </div>
  )
}

/** @param {{title: string, onClose: () => void, children: import('react').ReactNode, wide?: boolean}} props */
function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    /** @param {KeyboardEvent} e */
    const handleKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose?.() } }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className={`bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl p-6 ${wide ? 'max-w-2xl' : 'max-w-lg'} w-full max-h-[85vh] overflow-y-auto`}
        onClick={/** @param {import('react').MouseEvent<HTMLDivElement>} e */ (e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

/** @param {{label: string, children: import('react').ReactNode}} props */
function Field({ label, children }) {
  return (
    <div>
      <label className="block text-xs text-gray-400 mb-1">{label}</label>
      {children}
    </div>
  )
}

const inp = "w-full bg-gray-800 border border-gray-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
const btn = (variant = 'primary') => ({
  primary: 'bg-purple-600 hover:bg-purple-700 text-white',
  danger: 'bg-red-600/20 hover:bg-red-600/40 text-red-400',
  ghost: 'bg-gray-700 hover:bg-gray-600 text-gray-200'
}[variant])

// ── Trial status helper ───────────────────────────────────────────────────────
/** @param {AdminCompanyRecord} company @param {CompanyLicenseUsageView[]} licenses */
function getTrialInfo(company, licenses) {
  const assignedPlan = normalizePlanName(getAssignedPlanForLodge(licenses, company?.lodge_id))
  if (assignedPlan) return { label: `${assignedPlan} Licensed`, color: 'bg-green-500/20 text-green-300', plan: assignedPlan }
  if (!company?.trial_started_at) return { label: 'In Trial', color: 'bg-blue-500/20 text-blue-300', plan: null }
  const trialEnd = new Date(company.trial_started_at)
  trialEnd.setDate(trialEnd.getDate() + TRIAL_LENGTH_DAYS)
  const daysLeft = Math.ceil((trialEnd.getTime() - new Date().getTime()) / 864e5)
  if (daysLeft > 0) return { label: `Trial: ${daysLeft}d left`, color: daysLeft === 1 ? 'bg-red-500/20 text-red-300' : 'bg-amber-500/20 text-amber-300', plan: null }
  return { label: 'Trial Expired', color: 'bg-red-500/20 text-red-400', plan: null }
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Dashboard
// ════════════════════════════════════════════════════════════════════
/** @param {{companies: AdminCompanyRecord[], licenses: AdminDashboardLicense[], tickets: AdminDashboardSupportTicket[], activityLogs: AdminDashboardActivityLog[], onOpenCompany?: (company: AdminCompanyRecord) => void, chartsOnly?: boolean, onNavigate?: (section: string) => void}} props */
function Dashboard({ companies, licenses, tickets, activityLogs, onOpenCompany, chartsOnly = false, onNavigate }) {
  const today = localToday()
  const active = licenses.filter(l => l.is_active).length
  const expiring = licenses.filter(l => l.expires_at && l.is_active && new Date(l.expires_at) > new Date() && (new Date(l.expires_at).getTime() - new Date().getTime()) < 30 * 864e5).length
  const overdue = licenses.filter(l => l.next_due_date && l.next_due_date < today && l.payment_status !== 'free' && l.is_active).length
  const activeFinancial = licenses.filter(l => l.is_active && l.payment_status !== 'free')
  // CC14: MRR is the authoritative monthly recurring subscription amount,
  // presented per currency from licence records (utils/adminMetrics.js).
  // No fee-sum labelled revenue, no mixed-currency total, no BWP default:
  // rows without a declared currency are excluded and counted.
  const recurring = summarizeLicenseRecurring(licenses)
  const openTickets = tickets.filter(t => isOpenTicketStatus(t.status)).length
  const urgentTickets = tickets.filter(t => isOpenTicketStatus(t.status) && ['urgent', 'critical'].includes(String(t.priority || '').toLowerCase())).length
  const trialsExpired = companies.filter(c => getTrialInfo(c, licenses).label === 'Trial Expired').length
  const trialsActive = companies.filter(c => getTrialInfo(c, licenses).label.startsWith('Trial:')).length
  const byType = companies.reduce((a, c) => { const t = c.business_type || 'lodge'; a[t] = (a[t] || 0) + 1; return a }, {})
  const recent5 = [...companies].sort((a, b) => companyTimestamp(b.updated_at) - companyTimestamp(a.updated_at)).slice(0, 5)
  const recentLogs = activityLogs.slice(0, 8)

  const ticketByStatus = tickets.reduce((a, t) => { a[t.status] = (a[t.status] || 0) + 1; return a }, {})
  const ticketChartData = [
    { label: 'Open', value: ticketByStatus.open || 0, color: '#f59e0b' },
    { label: 'In Progress', value: ticketByStatus.in_progress || 0, color: '#3b82f6' },
    { label: 'Resolved', value: ticketByStatus.resolved || 0, color: '#10b981' },
    { label: 'Closed', value: ticketByStatus.closed || 0, color: '#6b7280' }
  ].filter(d => d.value > 0)

  const ACTION_LABELS = {
    booking_created: 'Booking Created', booking_cancelled: 'Booking Cancelled',
    payment_received: 'Payment Received', company_archived: 'Company Archived',
    company_restored: 'Company Restored', company_deleted: 'Company Deleted',
    license_created: 'License Created', license_updated: 'License Updated',
    broadcast_created: 'Broadcast Created', ticket_created: 'Ticket Created',
    ticket_updated: 'Ticket Updated', feature_flag_updated: 'Feature Flag Updated',
    release_created: 'Release Created', release_status_changed: 'Release Status Changed',
    admin_audit: 'Admin Audit', default: 'Activity'
  }

  // Charts are rendered only on the Summary tab (CC06); Today leads with work.
  const chartsSection = (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {Object.keys(byType).length > 0 && (
          <div className="bg-gray-800 rounded-xl p-4">
            <DonutChart
              label="Business Types"
              data={Object.entries(byType).map(([type, count]) => ({
                label: BIZ_LABEL[type] || type,
                value: count,
                color: type === 'lodge' ? '#a855f7' : type === 'hotel' ? '#3b82f6' : '#10b981'
              }))}
              size={110}
            />
          </div>
        )}
        <div className="bg-gray-800 rounded-xl p-4">
          <BarChart
            label="License Status"
            height={140}
            data={[
              { label: 'Active', value: active, color: '#10b981' },
              { label: 'Trial', value: trialsActive, color: '#3b82f6' },
              { label: 'Expired', value: trialsExpired, color: '#ef4444' },
              { label: 'Expiring', value: expiring, color: '#f59e0b' },
              { label: 'Overdue', value: overdue, color: '#f97316' }
            ]}
          />
        </div>
        <div className="bg-gray-800 rounded-xl p-4">
          {ticketChartData.length > 0 ? (
            <BarChart label="Tickets by Status" height={140} data={ticketChartData} />
          ) : (
            <div className="flex flex-col items-center justify-center h-[140px] text-gray-500">
              <LifeBuoy size={24} className="mb-2 opacity-40" />
              <p className="text-xs">No tickets</p>
            </div>
          )}
        </div>
      </div>
      <p className="text-xs text-gray-500">{urgentTickets} urgent live ticket(s) · charts are also counted in Summary definitions.</p>
    </div>
  )
  if (chartsOnly) return chartsSection

  return (
    <div className="space-y-6">
      {/* Quick actions */}
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-[10px] text-gray-500 uppercase tracking-wider font-semibold mr-1">Quick Actions</p>
        {[
          { label: 'Companies', section: 'companies', icon: Building2 },
          { label: 'Tickets', section: 'tickets', icon: LifeBuoy },
          { label: 'Finance', section: 'finance', icon: DollarSign },
          { label: 'Broadcasts', section: 'broadcasts', icon: Megaphone },
        ].map(({ label, section, icon: Icon }) => (
          <button key={section} onClick={() => window.__adminNavigate?.(section)}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700 transition-colors border border-gray-700">
            <Icon size={12} /> {label}
          </button>
        ))}
      </div>

      {/* Ranked work first (CC06) */}
      <AdminToday onNavigate={onNavigate} onOpenCompanyById={(id) => {
        const company = companies.find((row) => String(row.lodge_id || row.id) === id)
        if (company) onOpenCompany(company)
        else onNavigate?.('companies')
      }} />

      {/* Financial KPIs */}
      <div>
        <p className="text-[10px] text-gray-500 uppercase tracking-wider mb-2 font-semibold">Financial Health</p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard label="Recurring subscriptions (MRR)" value={recurringLinesText(recurring) || 'Unavailable'} color="text-green-400" sub={recurring.lines.length ? `ARR: ${recurring.lines.map((l) => l.arrText).join(' · ')}${recurring.excludedCount ? ` · ${recurring.excludedCount} without declared currency excluded` : ''}` : 'No declared-currency subscriptions'} />
          <StatCard label="Paying Customers" value={activeFinancial.length} color="text-green-400" />
          <StatCard label="Overdue Payments" value={overdue} color={overdue > 0 ? 'text-red-400' : 'text-gray-500'} />
          <StatCard label="Active Licenses" value={active} color="text-green-400" />
        </div>
      </div>

      {/* Operational KPIs */}
      <div>
        <p className="text-[10px] text-gray-500 uppercase tracking-wider mb-2 font-semibold">Operations</p>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <StatCard label="Registered Companies" value={companies.length} color="text-white" />
          <StatCard label="In Trial" value={trialsActive} color={trialsActive > 0 ? 'text-blue-400' : 'text-gray-500'} />
          <StatCard label="Trial Expired" value={trialsExpired} color={trialsExpired > 0 ? 'text-red-400' : 'text-gray-500'} />
          <StatCard label="Expiring (30d)" value={expiring} color={expiring > 0 ? 'text-yellow-400' : 'text-gray-500'} />
          <StatCard label="Open Tickets" value={openTickets} color={openTickets > 0 ? 'text-orange-400' : 'text-gray-500'} />
        </div>
      </div>

      {/* Charts live behind the Summary tab on the Today surface (CC06). */}

      <div className="grid grid-cols-2 gap-5">
        {/* Recently registered */}
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs text-gray-400 uppercase tracking-wider mb-3 font-semibold">Recently Registered</p>
          {recent5.length === 0 ? (
            <p className="text-gray-500 text-sm">No companies yet</p>
          ) : (
            <div className="space-y-3">
              {recent5.map(c => (
                <div key={c.lodge_id} className="flex items-center justify-between group">
                  <button onClick={() => onOpenCompany?.(c)} className="text-left">
                    <p className="text-sm font-medium text-purple-400 group-hover:text-purple-300 transition-colors">{c.lodge_name || '—'}</p>
                    <p className="text-xs text-gray-500">{BIZ_EMOJI[c.business_type] || '🏢'} {BIZ_LABEL[c.business_type] || c.business_type}</p>
                  </button>
                  <p className="text-xs text-gray-500">{fmt(c.updated_at)}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent activity */}
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs text-gray-400 uppercase tracking-wider mb-3 font-semibold">Recent Activity</p>
          {recentLogs.length === 0 ? (
            <p className="text-gray-500 text-sm">No activity logged yet</p>
          ) : (
            <div className="space-y-2.5">
              {recentLogs.map(log => (
                <div key={log.id} className="flex items-start gap-2">
                  <span className="text-base leading-none mt-0.5">{ACTION_ICON[log.action] || ACTION_ICON.default}</span>
                  <div className="min-w-0">
                    <p className="text-xs text-gray-200 truncate">{ACTION_LABELS[log.action] || log.action.replace(/_/g, ' ')}</p>
                    <p className="text-[10px] text-gray-500">{log.lodge_name || log.lodge_id?.slice(0, 8)} · {timeAgo(log.created_at)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Companies
// ════════════════════════════════════════════════════════════════════
/** @param {{companies: AdminCompanyRecord[], licenses: CompanyLicenseUsageView[], loading: boolean, onReload: () => Promise<void>, onOpenFullProfile: (company: AdminCompanyRecord) => void}} props */
function Companies({ companies, licenses, loading, onReload, onOpenFullProfile }) {
  const toast = useToast()
  const { user } = useAuth()
  const lifecycleOperator = String(user?.id || '')
  const lifecycleOperatorRef = useRef(lifecycleOperator)
  lifecycleOperatorRef.current = lifecycleOperator
  // CC07: one selected target, held by immutable company ID and re-derived
  // from the directory on every render, so a reload can never leave a stale
  // snapshot (or another company's detail) on screen.
  const [selectedId, setSelectedId] = useState(/** @type {string|null} */ (null))
  // CC07: a row clicked on a server-paged page may sit beyond the parent
  // prop window (legacy <=1000 cap), so the clicked row is kept as a
  // fallback derivation source keyed by the same immutable lodge_id. The
  // prop row always wins when present; the snapshot only matches while its
  // lodge_id is the selected one.
  const [selectedSnapshot, setSelectedSnapshot] = useState(/** @type {AdminCompanyRecord|null} */ (null))
  const selected = useMemo(
    () => companies.find((c) => String(c.lodge_id) === String(selectedId || ''))
      || (selectedSnapshot && String(selectedSnapshot.lodge_id) === String(selectedId || '') ? selectedSnapshot : null),
    [companies, selectedId, selectedSnapshot]
  )
  const [detailTab, setDetailTab] = useState('overview')
  const [usageStatsByLodge, setUsageStatsByLodge] = useState(/** @type {Record<string, CompanyUsageStats>} */ ({}))
  const [peakBookingUsageByLodge, setPeakBookingUsageByLodge] = useState({})
  const [usageFilter, setUsageFilter] = useState('all')
  const [companySearch, setCompanySearch] = useState('')

  const [showDisabled, setShowDisabled] = useState(false)
  const visibleCompaniesBase = useMemo(
    () => showDisabled ? companies.filter(c => c.deleted) : companies.filter(c => !c.deleted),
    [companies, showDisabled]
  )

  // ─── Lifecycle (Archive/Restore/Delete) ─────────────────────────────────────
  const [lifecycleMode, setLifecycleMode] = useState('archive') // 'archive' | 'restore' | 'delete'
  const [companyTarget, setCompanyTarget] = useState(/** @type {{lodge_id:string,lodge_name:string,property_type?:string|null,business_type?:string|null,deleted?:boolean}|null} */ (null))
  const [confirmName, setConfirmName] = useState('')
  const [lifecycleReason, setLifecycleReason] = useState('')
  const [frozenLifecycle, setFrozenLifecycle] = useState(/** @type {import('./command-central/companyLifecycleIntent').CompanyLifecycleIntent|null} */ (null))
  const [pendingLifecycles, setPendingLifecycles] = useState(/** @type {import('./command-central/companyLifecycleIntent').CompanyLifecycleIntent[]} */ ([]))
  const [lifecycleLoading, setLifecycleLoading] = useState(false)
  const refreshPendingLifecycles = useCallback(() => {
    try { setPendingLifecycles(listCompanyLifecycleIntents(window.localStorage, lifecycleOperator)) }
    catch { setPendingLifecycles([]) }
  }, [lifecycleOperator])
  useEffect(() => {
    refreshPendingLifecycles()
    setCompanyTarget(null); setFrozenLifecycle(null); setLifecycleLoading(false)
    window.addEventListener('storage', refreshPendingLifecycles)
    return () => window.removeEventListener('storage', refreshPendingLifecycles)
  }, [refreshPendingLifecycles])
  const openLifecycle = (/** @type {{lodge_id:string,lodge_name:string,property_type?:string|null,business_type?:string|null,deleted?:boolean}} */ target,
    /** @type {'archive'|'restore'} */ action) => {
    try {
      const prior = readCompanyLifecycleIntent(window.localStorage, lifecycleOperator, target.lodge_id)
      setFrozenLifecycle(prior); setLifecycleMode(prior?.action || action)
      setCompanyTarget(prior ? { lodge_id: prior.lodgeId, lodge_name: prior.companyName, deleted: prior.action === 'restore', business_type: prior.product } : target)
      setConfirmName(''); setLifecycleReason(prior?.reason || '')
    } catch (error) { toast.error((/** @type {Error} */ (error)).message || 'Company operation storage is unavailable.') }
  }
  const [repairLoading, setRepairLoading] = useState(false)

  // CC09: the hosted password and manager-app (PWA) credential editors that
  // used to live here had no opener anywhere in this view and chose their
  // target implicitly, so they are removed. Only the target-bound staff PIN
  // opener below remains wired; hosted password/PWA recovery belongs to the
  // account holder's sign-in recovery route, never a local Bar PIN change.
  // ─── staff PIN reset state ────────────────────────────────────────────────
  const [pinResetTarget, setPinResetTarget] = useState(/** @type {AdminCompanyIdentity|null} */ (null))
  const [pinResetUsers, setPinResetUsers] = useState(/** @type {CompanySecurityUser[]} */ ([]))
  const [pinResetUsersLoading, setPinResetUsersLoading] = useState(false)
  const [pinResetUsersError, setPinResetUsersError] = useState('')
  const [pinResetUserId, setPinResetUserId] = useState('')
  const [newPin, setNewPin] = useState('')
  const [showNewPin, setShowNewPin] = useState(false)
  const [pinResetSaving, setPinResetSaving] = useState(false)
  const [pinResetError, setPinResetError] = useState('')

  // Company Activity is a scoped audit read for the selected company only
  // (CC01/CC04): never derived from the fleet-wide latest-200 list held by
  // the parent. The scoped-read guard cancels on close/scope change.
  const companyActivityKey = selected && detailTab === 'activity' ? `company-activity:${selected.lodge_id}` : null
  const { data: companyActivity, error: companyActivityError, loading: companyActivityLoading, reload: reloadCompanyActivity } = useScopedRead(
    companyActivityKey,
    async (key) => {
      const lodgeId = key.slice('company-activity:'.length)
      return callDecodedAdminApi('getActivityLogs', [{ lodge_id: lodgeId, limit: 10 }], { ...ADMIN_READ_SPECS.getActivityLogs, scopeId: lodgeId })
    },
    { enabled: companyActivityKey !== null }
  )

  // CC07 scoped detail loader (CC04 guard): stats apply only while this
  // exact company key+sequence is current, so switching companies or closing
  // the panel can never surface another company's numbers.
  const companyStatsKey = selected ? `company-stats:${selected.lodge_id}` : null
  const { data: stats, error: statsErrorRaw, loading: statsLoading, reload: reloadStats } = useScopedRead(
    companyStatsKey,
    async (key) => {
      const lodgeId = key.slice('company-stats:'.length)
      return callDecodedAdminApi('getCompanyStats', [lodgeId], { container: 'object', requiredFields: ['rooms', 'users'] })
    },
    { enabled: companyStatsKey !== null }
  )
  const statsError = statsErrorRaw || ''

  useEffect(() => {
    if (!selected || !stats) return
    setUsageStatsByLodge((current) => current[selected.lodge_id] === stats
      ? current
      : { ...current, [selected.lodge_id]: stats })
  }, [selected, stats])

  /** @param {AdminCompanyRecord} company */
  const openDetail = (company) => {
    setSelectedSnapshot(company)
    setSelectedId(company.lodge_id)
    setDetailTab('overview')
  }

  useEffect(() => {
    setPeakBookingUsageByLodge((current) => {
      const next = { ...current }
      let changed = false
      visibleCompaniesBase.forEach((company) => {
        const currentUsage = Number(usageStatsByLodge[company.lodge_id]?.usage_status?.bookings?.percentUsed ?? 0)
        const previous = Number(current[company.lodge_id] ?? 0)
        const peak = Math.max(previous, currentUsage)
        if (peak !== previous || current[company.lodge_id] === undefined) {
          next[company.lodge_id] = peak
          changed = true
        }
      })
      return changed ? next : current
    })
  }, [usageStatsByLodge, visibleCompaniesBase])

  const companyUsageRows = useMemo(() => visibleCompaniesBase.map((company) => {
    const statsForCompany = usageStatsByLodge[company.lodge_id] || null
    const rollup = getCompanyUsageRollup(statsForCompany, licenses, company)
    const currentBookingsUsagePercent = Number(rollup.recommendation?.currentUsagePct?.bookings ?? 0)
    const peakBookingsUsagePercent = Number(peakBookingUsageByLodge[company.lodge_id] ?? currentBookingsUsagePercent)
    return {
      company,
      stats: statsForCompany,
      rollup,
      currentBookingsUsagePercent,
      peakBookingsUsagePercent
    }
  }), [visibleCompaniesBase, usageStatsByLodge, licenses, peakBookingUsageByLodge])

  const visibleCompanies = useMemo(() => companyUsageRows.filter((row) => {
    if (usageFilter === 'all') return true
    if (usageFilter === 'pro') return row.rollup.plan === 'Pro'
    if (usageFilter === 'near_limit') return row.rollup.key === 'near_limit' || row.rollup.key === 'critical'
    return row.rollup.key === usageFilter
  }).map((row) => row.company).filter(c => {
    if (companySearch && !c.lodge_name?.toLowerCase().includes(companySearch.toLowerCase()) && !c.company_name?.toLowerCase().includes(companySearch.toLowerCase()) && !c.lodge_id?.toLowerCase().includes(companySearch.toLowerCase())) return false
    return true
  }), [companyUsageRows, usageFilter, companySearch])

  // CC07: stable sort with lodge_id tie-break over the fetched directory.
  // Server paging now exists (getCompaniesPage via admin:getCompanies with
  // paging params: search/deleted/sort/range + exact total in Main); the
  // directory table below pages through it and falls back to this prop
  // window only when the bridge returns the legacy bare array or fails.
  // The prop list still feeds usage counts, attention rows and exports,
  // which remain bounded by its <=1000-row window (documented residual).
  const [companySortKey, setCompanySortKey] = useState('lodge_name')
  const [companySortDir, setCompanySortDir] = useState(/** @type {'asc'|'desc'} */ ('asc'))
  const toggleCompanySort = (/** @type {string} */ key) => {
    if (key === companySortKey) setCompanySortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setCompanySortKey(key); setCompanySortDir('asc') }
  }
  const sortedCompanies = useMemo(
    () => sortRowsWithIdTieBreak(visibleCompanies, companySortKey, companySortDir, 'lodge_id'),
    [visibleCompanies, companySortKey, companySortDir]
  )

  const { page: companyPage, setPage: setCompanyPage, totalPages: companyTotalPages, paginated: paginatedCompanies, total: companyTotal } = usePagination(sortedCompanies)

  // CC07 server-paged directory: page/search/deleted/sort live in Main
  // (getCompaniesPage) instead of filtering the prop window. The scoped-read
  // guard drops stale pages when filters change mid-flight. A bare-array
  // reply (legacy bridge) or any failure falls back to paginatedCompanies.
  const COMPANY_DIRECTORY_PAGE_SIZE = 25
  const [directoryPage, setDirectoryPage] = useState(1)
  const [debouncedCompanySearch, setDebouncedCompanySearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedCompanySearch(companySearch), 300)
    return () => clearTimeout(timer)
  }, [companySearch])
  useEffect(() => { setDirectoryPage(1) }, [debouncedCompanySearch, showDisabled, companySortKey, companySortDir])
  const directoryKey = `companies-directory:${showDisabled ? 'archived' : 'active'}:${companySortKey}:${companySortDir}:${directoryPage}:${debouncedCompanySearch}`
  const { data: directoryResult, error: directoryError } = useScopedRead(
    directoryKey,
    async () => {
      try {
        const result = await window.api.admin.getCompanies({
          page: directoryPage,
          pageSize: COMPANY_DIRECTORY_PAGE_SIZE,
          search: debouncedCompanySearch,
          deleted: showDisabled,
          sort: companySortKey,
          direction: companySortDir
        })
        if (Array.isArray(result)) return { ok: true, value: { companies: null, total: null, totalPages: null } }
        if (!result || !Array.isArray(result.companies)) return { ok: false, error: 'Company directory paging returned an unexpected shape.' }
        return { ok: true, value: result }
      } catch (error) {
        return { ok: false, error: (/** @type {{message?: string}} */ (error))?.message || 'Company directory paging failed' }
      }
    },
    { enabled: true }
  )
  const directoryEnvelope = directoryResult && Array.isArray(directoryResult.companies) ? directoryResult : null
  const directoryRowsAll = directoryEnvelope ? directoryEnvelope.companies : null
  // The usage filter is rollup-derived (licenses + inspected stats), so it
  // can only filter the fetched page here; page/total stay server totals
  // for the unfiltered directory (labelled in the UI).
  const pagedTableRows = useMemo(() => {
    if (!directoryRowsAll) return null
    return directoryRowsAll.filter((c) => {
      if (usageFilter === 'all') return true
      const rollup = getCompanyUsageRollup(usageStatsByLodge[c.lodge_id] || null, licenses, c)
      if (usageFilter === 'pro') return rollup.plan === 'Pro'
      if (usageFilter === 'near_limit') return rollup.key === 'near_limit' || rollup.key === 'critical'
      return rollup.key === usageFilter
    })
  }, [directoryRowsAll, usageFilter, usageStatsByLodge, licenses])
  const usingDirectoryPaging = pagedTableRows !== null
  const tableRows = pagedTableRows || paginatedCompanies

  const usageFilterCounts = useMemo(() => companyUsageRows.reduce((acc, row) => {
    acc.total += 1
    acc[row.rollup.key] = (acc[row.rollup.key] || 0) + 1
    if (row.rollup.key === 'critical') {
      acc.critical += 1
      acc.near_limit += 1
    }
    if (row.rollup.plan === 'Pro') acc.pro += 1
    if (row.rollup.recommendation?.recommendedPlan && row.rollup.recommendation.recommendedPlan !== row.rollup.plan) acc.upgradeOpportunities += 1
    return acc
  }, { total: 0, near_limit: 0, critical: 0, in_grace: 0, blocked: 0, above_plan: 0, pro: 0, upgradeOpportunities: 0 }), [companyUsageRows])

  const attentionRows = useMemo(() => [...companyUsageRows]
    .sort((a, b) => usagePriorityScore(b.rollup.key) - usagePriorityScore(a.rollup.key) || (b.rollup.recommendation?.currentUsagePct?.bookings || 0) - (a.rollup.recommendation?.currentUsagePct?.bookings || 0))
    .filter((row) => row.rollup.key !== 'normal' && row.rollup.key !== 'pro' && row.rollup.key !== 'unknown')
    .slice(0, 5), [companyUsageRows])
  const selectedPeakBookingPercent = selected
    ? Number(peakBookingUsageByLodge[selected.lodge_id] ?? stats?.usage_status?.bookings?.percentUsed ?? 0)
    : 0
  const currentBookingsUsagePercent = Number(stats?.usage_status?.bookings?.percentUsed ?? 0)
  const selectedPeakBookingDisplay = selected && stats?.usage_status?.bookings?.state === 'unlimited'
    ? 'Unlimited'
    : `${selectedPeakBookingPercent}%`

  const handleLifecycleAction = async () => {
    if (lifecycleLoading || !companyTarget || !['archive', 'restore'].includes(lifecycleMode)) return
    setLifecycleLoading(true)
    try {
      const prior = readCompanyLifecycleIntent(window.localStorage, lifecycleOperator, companyTarget.lodge_id)
      if ((prior?.operationId || null) !== (frozenLifecycle?.operationId || null)) {
        throw new Error('The saved company operation changed. Close and reopen it before continuing.')
      }
      const intent = saveCompanyLifecycleIntent(window.localStorage, prior || {
        operationId: crypto.randomUUID(), operatorId: lifecycleOperator, lodgeId: companyTarget.lodge_id,
        companyName: companyTarget.lodge_name, action: lifecycleMode === 'archive' ? 'archive' : 'restore',
        reason: lifecycleReason.trim(), product: companyTarget.property_type || companyTarget.business_type || null,
        loadedActiveSubscriptions: licenses.filter(l => String(l.lodge_id) === companyTarget.lodge_id && l.is_active !== false).length
      })
      setFrozenLifecycle(intent); refreshPendingLifecycles()
      const res = /** @type {{success?:boolean,lodge_id?:string,action?:string,deleted?:boolean,error?:string}} */ (await window.api.admin.applyCompanyLifecycle({
        operation_id: intent.operationId, lodge_id: intent.lodgeId, action: intent.action, reason: intent.reason
      }))
      if (lifecycleOperatorRef.current !== intent.operatorId) return
      if (res?.success === false) throw new Error(`${res.error || 'Company operation was not confirmed.'} Retry the original operation or review its audit.`)
      completeCompanyLifecycleIntent(window.localStorage, intent, res)
      refreshPendingLifecycles()
      toast.success(intent.action === 'archive' ? 'Company archived successfully' : 'Company restored successfully')
      setCompanyTarget(null)
      setConfirmName('')
      setLifecycleReason('')
      setFrozenLifecycle(null)
      setSelectedId(null)
      onReload?.()
    } catch (err) {
      if (lifecycleOperatorRef.current !== lifecycleOperator) return
      // Local rejections are Errors; the IPC handler either returns its result
      // union or rejects this promise with the same Electron error message.
      toast.error((/** @type {{message?: string}} */ (err)).message || 'Action failed')
    } finally {
      if (lifecycleOperatorRef.current === lifecycleOperator) setLifecycleLoading(false)
    }
  }

  /** @param {AdminCompanyRecord|null} company */
  const handleRepairDuplicateEvents = async (company) => {
    if (!company || repairLoading) return
    setRepairLoading(true)
    try {
      const repairDuplicateEventBookings = window.api?.admin?.repairDuplicateEventBookings
      if (typeof repairDuplicateEventBookings !== 'function') {
        throw new Error('This Tsa Bonno window is still using the old desktop bridge. Fully quit and reopen the app, then try Repair Duplicate Events again.')
      }

      const res = /** @type {DuplicateEventRepairResultExpected} */ (await repairDuplicateEventBookings(company.lodge_id))
      if (res?.success === false) throw new Error(res.error)
      // Main guarantees an array container; SQL supplies the row projection.
      // This view does not validate individual RPC rows.
      const repaired = /** @type {DuplicateEventRepairRowExpected[]} */ (Array.isArray(res?.repaired) ? res.repaired : [])
      const removed = repaired.reduce((sum, row) => sum + Number(row.removed_booking_count || 0), 0)
      toast(removed > 0
        ? `Repaired ${repaired.length} event group(s). Removed ${removed} duplicate booking row(s).`
        : 'No duplicate event booking groups found.'
      )
      onReload?.()
      if (selected?.lodge_id === company.lodge_id) reloadStats()
    } catch (err) {
      console.error(err)
      toast.error((/** @type {{message?: string}} */ (err)).message || 'Repair failed')
    } finally {
      setRepairLoading(false)
    }
  }

  const handleRequestUpgrade = async (company = selected) => {
    if (!company) return
    const rollup = getCompanyUsageRollup(usageStatsByLodge[company.lodge_id], licenses, company)
    const lodgeName = company.lodge_name || company.company_name || 'Unknown lodge'
    const message = buildUpgradeRequestMessage(
      {
        lodgeName,
        currentPlan: rollup.plan
      },
      {
        bookings: rollup.recommendation?.currentUsage?.bookings ?? rollup.recommendation?.currentUsagePct?.bookings ?? 0,
        rooms: rollup.recommendation?.currentUsage?.rooms ?? rollup.recommendation?.currentUsagePct?.rooms ?? 0,
        users: rollup.recommendation?.currentUsage?.users ?? rollup.recommendation?.currentUsagePct?.users ?? 0,
        recommendedPlan: rollup.recommendation?.recommendedPlan
      },
      rollup.recommendation,
      { channel: 'whatsapp' }
    )
    trackUpgradeIntent({
      lodgeId: company.lodge_id,
      lodgeName,
      plan: rollup.plan,
      usage: {
        bookings: rollup.recommendation?.currentUsage?.bookings ?? rollup.recommendation?.currentUsagePct?.bookings ?? 0,
        rooms: rollup.recommendation?.currentUsage?.rooms ?? rollup.recommendation?.currentUsagePct?.rooms ?? 0,
        users: rollup.recommendation?.currentUsage?.users ?? rollup.recommendation?.currentUsagePct?.users ?? 0
      },
      recommendation: rollup.recommendation,
      trigger: 'blocked'
    })
    const externalOpen = window.api?.shell?.openExternal
    if (typeof externalOpen === 'function') {
      await externalOpen(buildSupportMailto(message.emailSubject, message.emailBody)).catch(() => {})
    }
  }

  const handleRequestWhatsApp = async (company = selected) => {
    if (!company) return
    const rollup = getCompanyUsageRollup(usageStatsByLodge[company.lodge_id], licenses, company)
    const lodgeName = company.lodge_name || company.company_name || 'Unknown lodge'
    const message = buildUpgradeRequestMessage(
      {
        lodgeName,
        currentPlan: rollup.plan
      },
      {
        bookings: rollup.recommendation?.currentUsage?.bookings ?? rollup.recommendation?.currentUsagePct?.bookings ?? 0,
        rooms: rollup.recommendation?.currentUsage?.rooms ?? rollup.recommendation?.currentUsagePct?.rooms ?? 0,
        users: rollup.recommendation?.currentUsage?.users ?? rollup.recommendation?.currentUsagePct?.users ?? 0,
        recommendedPlan: rollup.recommendation?.recommendedPlan
      },
      rollup.recommendation
    )
    trackUpgradeIntent({
      lodgeId: company.lodge_id,
      lodgeName,
      plan: rollup.plan,
      usage: {
        bookings: rollup.recommendation?.currentUsage?.bookings ?? rollup.recommendation?.currentUsagePct?.bookings ?? 0,
        rooms: rollup.recommendation?.currentUsage?.rooms ?? rollup.recommendation?.currentUsagePct?.rooms ?? 0,
        users: rollup.recommendation?.currentUsage?.users ?? rollup.recommendation?.currentUsagePct?.users ?? 0
      },
      recommendation: rollup.recommendation,
      trigger: 'blocked'
    })
    const externalOpen = window.api?.shell?.openExternal
    if (typeof externalOpen === 'function') {
      await externalOpen(`https://wa.me/?text=${encodeURIComponent(message.whatsappText)}`).catch(() => {})
    }
  }

  /** @param {AdminCompanyIdentity} company */
  const openPinReset = async (company) => {
    setPinResetTarget(company)
    setPinResetUsers([])
    setPinResetUserId('')
    setNewPin('')
    setShowNewPin(false)
    setPinResetError('')
    setPinResetUsersError('')
    setPinResetUsersLoading(true)
    try {
      const rows = await window.api.admin.getCompanyUsers(company.lodge_id)
      if (!Array.isArray(rows)) throw new Error('Company user response was not authoritative')
      // CC09: keep every account in the chooser (inactive ones flagged, never
      // filtered away) and select none — the operator must choose explicitly,
      // and changing company leaves no option selected.
      const allUsers = /** @type {CompanySecurityUser[]} */ (rows)
      setPinResetUsers(allUsers)
      setPinResetUserId('')
      if (allUsers.length === 0) setPinResetUsersError('This company has no staff accounts.')
    } catch (error) {
      setPinResetUsersError(error?.message || 'Company users are unavailable.')
    } finally {
      setPinResetUsersLoading(false)
    }
  }

  const closePinReset = () => {
    setPinResetTarget(null)
    setPinResetUsers([])
    setPinResetUserId('')
    setNewPin('')
    setShowNewPin(false)
    setPinResetSaving(false)
    setPinResetError('')
    setPinResetUsersError('')
  }

  const confirmPinReset = async () => {
    const pin = newPin.trim()
    if (!/^\d{4,6}$/.test(pin)) {
      setPinResetError('Staff PIN must be 4–6 digits.')
      return
    }
    if (!pinResetTarget || !pinResetUserId) {
      setPinResetError('Choose the staff account first.')
      return
    }
    setPinResetSaving(true)
    setPinResetError('')
    try {
      // CC09: re-resolve the chosen immutable ID against a fresh user list at
      // execution time. If the account disappeared, changed company or was
      // disabled mid-edit the reset is refused — never substituted.
      const freshRows = await window.api.admin.getCompanyUsers(pinResetTarget.lodge_id)
      if (!Array.isArray(freshRows)) throw new Error('Company user response was not authoritative')
      const resolved = resolveChosenCredentialUser(/** @type {CompanySecurityUser[]} */ (freshRows), pinResetUserId, pinResetTarget.lodge_id)
      if (!resolved.ok) {
        setPinResetError(resolved.message)
        return
      }
      const result = await window.api.admin.resetCompanyUserPin(pinResetTarget.lodge_id, String(resolved.user.id), pin)
      if (result?.success === false) throw new Error(result.error || 'Could not reset staff PIN')
      toast.success(`Staff PIN reset for ${resolved.user.name || 'staff member'}. Share it with the verified manager only, then reply on their support ticket.`)
      closePinReset()
    } catch (err) {
      setPinResetError(err?.message || 'Could not reset staff PIN')
    } finally {
      setPinResetSaving(false)
    }
  }

  return (
    <div className="flex gap-5 h-full">
      {/* Table */}
      <div className={`flex-1 min-w-0 bg-gray-800 rounded-xl overflow-hidden ${selected ? 'hidden md:block' : ''}`}>
        {pendingLifecycles.length > 0 && <div className="m-3 rounded-lg border border-amber-700 bg-amber-950/30 p-3 text-xs text-amber-200 space-y-2">
          <p>Company operations awaiting confirmation. Open the original operation to retry safely.</p>
          {pendingLifecycles.map(intent => <button key={intent.operationId} type="button" className="block underline" onClick={() =>
            openLifecycle({ lodge_id: intent.lodgeId, lodge_name: intent.companyName, business_type: intent.product }, intent.action)}>
            Review {intent.action} · {intent.companyName} · {intent.lodgeId}
          </button>)}
        </div>}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
          <div className="flex gap-1 bg-gray-900 rounded-lg p-1">
            <button
              onClick={() => setShowDisabled(false)}
              className={`text-xs px-3 py-1.5 rounded-md transition-colors ${!showDisabled ? 'bg-gray-700 text-white font-medium' : 'text-gray-400 hover:text-white'}`}
            >
              Active ({companies.filter(c => !c.deleted).length})
            </button>
            <button
              onClick={() => setShowDisabled(true)}
              className={`text-xs px-3 py-1.5 rounded-md transition-colors ${showDisabled ? 'bg-red-900/40 text-red-400 font-medium' : 'text-gray-400 hover:text-white'}`}
            >
              Archived ({companies.filter(c => c.deleted).length})
            </button>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={async () => {
                const { exportAdminExcel } = await import('../utils/adminExport.js')
                const cols = [
                  { key: 'lodge_name', header: 'Lodge' },
                  { key: 'company_email', header: 'Email' },
                  { key: 'business_type', header: 'Type' },
                  { key: 'status_label', header: 'Status' },
                  { key: 'room_count', header: 'Rooms' },
                  { key: 'user_count', header: 'Users' },
                  { key: 'booking_count', header: 'Bookings' },
                  { key: 'created_at', header: 'Created' }
                ]
                const rows = visibleCompanies.map(c => {
                  const trial = getTrialInfo(c, licenses)
                  const rollup = getCompanyUsageRollup(usageStatsByLodge[c.lodge_id], licenses, c)
                  return {
                    ...c,
                    status_label: trial.label,
                    room_count: rollup.stats?.room_count ?? 0,
                    user_count: rollup.stats?.user_count ?? 0,
                    booking_count: rollup.stats?.booking_count ?? 0
                  }
                })
                await exportAdminExcel('Companies', rows, { columns: cols })
              }}
              className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
            >
              Excel
            </button>
            <button
              onClick={async () => {
                const { exportAdminPdf } = await import('../utils/adminExport.js')
                const cols = [
                  { key: 'lodge_name', header: 'Lodge' },
                  { key: 'company_email', header: 'Email' },
                  { key: 'business_type', header: 'Type' },
                  { key: 'status_label', header: 'Status' },
                  { key: 'room_count', header: 'Rooms' },
                  { key: 'user_count', header: 'Users' },
                  { key: 'booking_count', header: 'Bookings' }
                ]
                const rows = visibleCompanies.map(c => {
                  const trial = getTrialInfo(c, licenses)
                  const rollup = getCompanyUsageRollup(usageStatsByLodge[c.lodge_id], licenses, c)
                  return {
                    ...c,
                    status_label: trial.label,
                    room_count: rollup.stats?.room_count ?? 0,
                    user_count: rollup.stats?.user_count ?? 0,
                    booking_count: rollup.stats?.booking_count ?? 0
                  }
                })
                await exportAdminPdf('Companies', rows, { columns: cols })
              }}
              className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
            >
              PDF
            </button>
            <p className="text-[10px] text-gray-500 uppercase tracking-wider">{showDisabled ? 'Archived Companies' : 'Operational Lodges'}</p>
          </div>
        </div>
        <div className="border-b border-gray-700 bg-gray-900/40 px-4 py-3">
          <div className="flex items-center gap-3 mb-3">
            <div className="relative flex-1 max-w-xs">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
              <input
                type="text"
                value={companySearch}
                onChange={e => setCompanySearch(e.target.value)}
                placeholder="Search companies..."
                className="w-full bg-gray-800 border border-gray-700 rounded-lg pl-8 pr-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>
          </div>
          {directoryError && !usingDirectoryPaging && (
            <p className="mt-2 text-[11px] text-amber-300">Directory paging unavailable ({directoryError}); showing the loaded company list.</p>
          )}
          {usingDirectoryPaging && (
            <p className="mt-2 text-[11px] text-gray-500">Directory pages load from Command Central ({directoryEnvelope?.total ?? '—'} total). The usage filter above applies to this page only; clear it to page the full directory.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'all', label: 'All' },
              { id: 'near_limit', label: 'Near limit' },
              { id: 'in_grace', label: 'In grace' },
              { id: 'blocked', label: 'Blocked' },
              { id: 'above_plan', label: 'Above plan' },
              { id: 'pro', label: 'Pro' }
            ].map((filter) => (
              <button
                key={filter.id}
                type="button"
                onClick={() => setUsageFilter(filter.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                  usageFilter === filter.id
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-gray-800 text-gray-300 border border-gray-700 hover:bg-gray-700'
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Near limit {usageFilterCounts.near_limit}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Critical {usageFilterCounts.critical}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">In grace {usageFilterCounts.in_grace}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Blocked {usageFilterCounts.blocked}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Above plan {usageFilterCounts.above_plan}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Pro {usageFilterCounts.pro}</span>
            <span className="rounded-full bg-gray-800 px-2.5 py-1 text-gray-300">Upgrade opportunities {usageFilterCounts.upgradeOpportunities}</span>
          </div>
          <p className="mt-2 text-[11px] text-gray-500">Usage signals load when a company is opened. Counts reflect companies already inspected in this session; unknown companies are never treated as clear.</p>
        </div>
        {attentionRows.length > 0 && (
          <div className="border-b border-gray-700 bg-gray-950/60 px-4 py-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Needs Attention</p>
                <p className="text-sm text-gray-500">Lodges closest to their current limits or above plan.</p>
              </div>
              <p className="text-xs text-gray-500">Current plan · usage · recommendation</p>
            </div>
            <div className="space-y-2">
              {attentionRows.map(({ company, rollup, currentBookingsUsagePercent, peakBookingsUsagePercent }) => {
                const assignedPlan = getAssignedPlanForLodge(licenses, company?.lodge_id)
                const displayPlan = normalizePlanName(assignedPlan || rollup.plan || DEFAULT_PLAN)
                return (
                <button
                  key={company.lodge_id}
                  type="button"
                  onClick={() => openDetail(company)}
                  className="flex w-full items-start justify-between gap-4 rounded-xl border border-gray-700 bg-gray-800/70 px-3 py-3 text-left transition-colors hover:border-gray-600 hover:bg-gray-800"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{company.lodge_name || '—'}</p>
                    <p className="mt-1 text-xs text-gray-400">
                      {displayPlan} · Bookings {currentBookingsUsagePercent}% · Peak {peakBookingsUsagePercent}% · Rooms {rollup.recommendation?.currentUsagePct?.rooms ?? 0}% · Users {rollup.recommendation?.currentUsagePct?.users ?? 0}%
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${rollup.cls}`}>{rollup.label}</span>
                    <p className="mt-1 text-xs font-semibold text-emerald-300">{rollup.recommendation?.recommendedPlan || displayPlan}</p>
                    <p className="text-[11px] text-gray-500">{rollup.recommendation?.reason || '—'}</p>
                  </div>
                </button>
                )
              })}
            </div>
          </div>
        )}
        {tableRows.length === 0 && !loading ? (
          <div className="px-6 py-16 text-center text-gray-500">
            <Building2 size={32} className="mx-auto mb-3 opacity-40" />
            <p>{showDisabled ? 'No companies found.' : 'No active companies found.'}</p>
            <p className="text-xs text-gray-500 mt-1">Companies appear here once they register or are imported.</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-900 text-gray-400 text-xs uppercase">
              <tr>
                <SortableHeader label="Business" sortKey="lodge_name" currentSortKey={companySortKey} currentSortDir={companySortDir} onToggle={toggleCompanySort} />
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Recommendation</th>
                <SortableHeader label="Location" sortKey="city" currentSortKey={companySortKey} currentSortDir={companySortDir} onToggle={toggleCompanySort} />
                <SortableHeader label="Contact" sortKey="email" currentSortKey={companySortKey} currentSortDir={companySortDir} onToggle={toggleCompanySort} />
                <SortableHeader label="Lodge ID" sortKey="lodge_id" currentSortKey={companySortKey} currentSortDir={companySortDir} onToggle={toggleCompanySort} />
                <th className="px-4 py-3 text-left">Last Activity</th>
                <SortableHeader label="Updated" sortKey="updated_at" currentSortKey={companySortKey} currentSortDir={companySortDir} onToggle={toggleCompanySort} />
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {tableRows.map((c) => (
                (() => {
                  const rollup = getCompanyUsageRollup(usageStatsByLodge[c.lodge_id], licenses, c)
                  const assignedPlan = getAssignedPlanForLodge(licenses, c?.lodge_id)
                  const displayPlan = normalizePlanName(assignedPlan || rollup.plan || DEFAULT_PLAN)
                  const bookingPct = rollup.recommendation?.currentUsagePct?.bookings ?? 0
                  const roomPct = rollup.recommendation?.currentUsagePct?.rooms ?? 0
                  const userPct = rollup.recommendation?.currentUsagePct?.users ?? 0
                  const bookingUsageText = `${bookingPct}%`
                  const roomUsageText = `${roomPct}%`
                  const userUsageText = `${userPct}%`
                  const lastBookingDisplay = rollup.lastBookingDate ? fmt(rollup.lastBookingDate) : 'No bookings yet'
                  return (
                <tr
                  key={c.lodge_id}
                  className={`hover:bg-gray-700 transition-colors cursor-pointer ${selected?.lodge_id === c.lodge_id ? 'bg-gray-700' : ''} ${!rollup.lastBookingDate ? 'opacity-85' : ''}`}
                  onClick={() => openDetail(c)}
                >
                  <td className="px-4 py-3">
                    <p className="font-semibold text-white">{c.lodge_name || '—'}</p>
                    {c.company_name && <p className="text-xs text-gray-400">{c.company_name}</p>}
                    {/* Product beside the name so duplicate names stay distinct. */}
                    <p className="text-[11px] text-purple-300">{getProductFamilyLabel(resolveProductFamily(c.property_type || c.business_type))}</p>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {(() => { const t = getTrialInfo(c, licenses); return <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${t.color}`}>{t.label}</span> })()}
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${rollup.cls}`}>{rollup.label}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-700 text-gray-200 font-semibold">{displayPlan}</span>
                      {c.deleted && <span className="text-[10px] px-2 py-0.5 rounded bg-red-900/40 text-red-400 font-bold uppercase tracking-tight">Archived</span>}
                    </div>
                    <p className="mt-1 text-[11px] text-gray-400">
                      Bookings {bookingUsageText} · Rooms {roomUsageText} · Users {userUsageText}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <p className="text-sm font-semibold text-white">{rollup.recommendation?.recommendedPlan || displayPlan}</p>
                    <p className="mt-1 text-xs text-gray-400">{rollup.recommendation?.reason || rollup.recommendation?.details || '—'}</p>
                  </td>
                  <td className="px-4 py-3 text-gray-400 text-xs">{[c.city, c.country].filter(Boolean).join(', ') || '—'}</td>
                  <td className="px-4 py-3 text-gray-400 text-xs">
                    {c.phone && <p>{c.phone}</p>}
                    {c.email && <p>{c.email}</p>}
                    {!c.phone && !c.email && '—'}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-mono text-gray-500">{c.lodge_id?.slice(0, 8)}…</span>
                      <CopyBtn text={c.lodge_id} />
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-400 text-xs">{lastBookingDisplay}</td>
                  <td className="px-4 py-3 text-gray-400 text-xs">{fmt(c.updated_at)}</td>
                  <td className="px-4 py-3 text-gray-500"><ChevronRight size={14} /></td>
                </tr>
                  )
                })()
              ))}
            </tbody>
          </table>
        )}
        <Pagination
          page={usingDirectoryPaging ? directoryPage : companyPage}
          totalPages={usingDirectoryPaging ? (directoryEnvelope?.totalPages || 1) : companyTotalPages}
          onPageChange={usingDirectoryPaging ? setDirectoryPage : setCompanyPage}
        />
      </div>

      {/* Detail panel */}
      {selected && (
        <div className="w-72 shrink-0 bg-gray-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-white text-sm">Company Detail</h3>
            <button onClick={() => setSelectedId(null)} className="text-gray-500 hover:text-gray-300"><X size={16} /></button>
          </div>
          <div>
            <p className="text-lg font-bold text-white">{selected.lodge_name}</p>
            {selected.company_name && <p className="text-xs text-gray-400">{selected.company_name}</p>}
            <p className="text-xs text-gray-500 mt-1">{BIZ_EMOJI[selected.business_type]} {BIZ_LABEL[selected.business_type] || selected.business_type}</p>
          </div>
          <div className="text-xs text-gray-400 space-y-1 border-t border-gray-700 pt-3">
            {selected.city || selected.country ? <p>📍 {[selected.city, selected.country].filter(Boolean).join(', ')}</p> : null}
            {selected.phone && <p>📞 {selected.phone}</p>}
            {selected.email && <p>✉️ {selected.email}</p>}
          </div>
          <div className="border-t border-gray-700 pt-3">
            <p className="text-xs text-gray-400 mb-1">Lodge ID</p>
            <div className="flex items-center gap-1">
              <span className="text-xs font-mono text-gray-500 break-all">{selected.lodge_id}</span>
              <CopyBtn text={selected.lodge_id} />
            </div>
          </div>
          <div className="border-t border-gray-700 pt-3">
            <p className="text-xs text-gray-400 mb-1">Last activity</p>
            <p className={`text-sm font-semibold ${statsError ? 'text-red-300' : 'text-white'}`}>{statsError ? 'Unavailable' : stats?.last_booking_date ? fmt(stats.last_booking_date) : 'No bookings yet'}</p>
          </div>
          {/* Live stats */}
          <div className="border-t border-gray-700 pt-3">
            <p className="text-xs text-gray-400 uppercase tracking-wider mb-3">Live Stats</p>
            {statsLoading ? (
              <p className="text-xs text-gray-500 animate-pulse">Loading stats…</p>
            ) : statsError ? (
              <div className="rounded-lg border border-red-900/50 bg-red-950/30 p-3">
                <p className="text-xs font-semibold text-red-300">Live statistics unavailable</p>
                <p className="mt-1 text-[11px] text-red-200/80">{statsError}</p>
                <button type="button" onClick={() => reloadStats()} className="mt-2 text-[11px] text-red-300 underline hover:text-white">Retry</button>
              </div>
            ) : stats ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    // Lodging-specific tiles stay off Bar (hospitality-pos):
                    // rooms and booking volumes say nothing about a till.
                    ...(resolveProductFamily(selected.property_type || selected.business_type) === 'hospitality-pos' ? [] : [
                      { icon: Home, label: 'Rooms', value: stats.rooms },
                      { icon: TrendingUp, label: 'Monthly bookings used', value: stats.monthly_confirmed_bookings },
                      { icon: TrendingUp, label: 'Bookings (30d)', value: stats.bookings_30d }
                    ]),
                    { icon: Users, label: 'Staff', value: stats.users },
                    { icon: DollarSign, label: 'Expenses (30d)', value: stats.expenses_30d?.toFixed(0) },
                    { icon: Wrench, label: 'Open maintenance tickets', value: stats.open_maintenance },
                    { icon: LifeBuoy, label: 'Open support tickets', value: stats.open_support }
                  ].map(({ icon: Icon, label, value }) => (
                    <div key={label} className="bg-gray-700 rounded-lg p-2">
                      <div className="flex items-center gap-1.5 mb-1">
                        <Icon size={11} className="text-gray-400" />
                        <p className="text-xs text-gray-400">{label}</p>
                      </div>
                      <p className="text-sm font-bold text-white">{value ?? '—'}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-2 rounded-lg border border-gray-700 bg-gray-800/60 p-2 text-[11px] text-gray-300">
                  Plan: <span className="font-semibold text-white">{stats.plan || 'Starter'}</span>
                  {stats.usage_limits && (
                    <span>
                      {' · Limits: '}
                      {formatPlanLimits(stats.plan || 'Starter').bookings}, {formatPlanLimits(stats.plan || 'Starter').grace}, {formatPlanLimits(stats.plan || 'Starter').rooms}, {formatPlanLimits(stats.plan || 'Starter').users}
                    </span>
                  )}
                </div>
                <div className="mt-2 rounded-lg border border-gray-700 bg-gray-900/50 p-3 text-[11px] text-gray-300">
                  <p className="font-semibold text-white">
                    Current bookings usage: {stats.usage_status?.bookings?.state === 'unlimited' ? 'Unlimited' : `${currentBookingsUsagePercent}%`} · Rooms {stats.usage_status?.rooms?.state === 'unlimited' ? 'Unlimited' : `${stats.usage_status?.rooms?.percentUsed ?? 0}%`} · Users {stats.usage_status?.users?.state === 'unlimited' ? 'Unlimited' : `${stats.usage_status?.users?.percentUsed ?? 0}%`}
                  </p>
                  <p className="mt-1 text-gray-400">
                    Peak usage this session: {selectedPeakBookingDisplay} · {stats.monthly_reset_copy || MONTHLY_USAGE_RESET_COPY}
                  </p>
                  {stats.recommendation?.label && (
                    <p className="mt-1 text-emerald-300">
                      {stats.recommendation.label} · {stats.recommendation.reason || 'Capacity review'}
                    </p>
                  )}
                </div>
                {stats.usage_status && (
                  <div className="mt-2 flex flex-wrap gap-1 text-[10px]">
                    <span className="rounded-full bg-gray-700 px-2 py-1 text-gray-300">Bookings: {getUsageStateKey(stats.usage_status.bookings)}</span>
                    <span className="rounded-full bg-gray-700 px-2 py-1 text-gray-300">Rooms: {getUsageStateKey(stats.usage_status.rooms)}</span>
                    <span className="rounded-full bg-gray-700 px-2 py-1 text-gray-300">Users: {getUsageStateKey(stats.usage_status.users)}</span>
                  </div>
                )}
              </>
            ) : <p className="text-xs text-gray-500">Stats unavailable</p>}
          </div>
          {/* Admin actions */}
          <div className="border-t border-gray-700 pt-3 space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                onClick={() => handleRequestUpgrade(selected)}
                className="w-full rounded-lg bg-purple-600/20 px-3 py-2 text-xs text-purple-200 transition-all hover:bg-purple-600 hover:text-white"
              >
                Request Upgrade
              </button>
              <button
                onClick={() => handleRequestWhatsApp(selected)}
                className="w-full rounded-lg bg-green-600/20 px-3 py-2 text-xs text-green-200 transition-all hover:bg-green-600 hover:text-white"
              >
                Request via WhatsApp
              </button>
            </div>
            <div className="flex gap-1 bg-gray-700 rounded-lg p-0.5">
              {['overview', 'activity'].map(tab => (
                <button key={tab} onClick={() => setDetailTab(tab)}
                  className={`flex-1 text-[10px] py-1.5 rounded-md transition-colors capitalize ${detailTab === tab ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}>
                  {tab}
                </button>
              ))}
              <button onClick={() => onOpenFullProfile(selected)}
                className="flex-1 text-[10px] py-1.5 rounded-md transition-colors text-purple-400 hover:text-purple-300">
                Full Profile
              </button>
            </div>
            {detailTab === 'overview' ? (
              <>
            <div className="flex gap-2">
            {!selected.deleted ? (
              <button
                onClick={() => openLifecycle(selected, 'archive')}
                className="flex-1 text-xs py-2 px-3 rounded-lg bg-gray-700 hover:bg-red-600/30 text-gray-300 hover:text-red-300 transition-all"
              >
                Archive
              </button>
            ) : (
              <button
                onClick={() => openLifecycle(selected, 'restore')}
                className="flex-1 text-xs py-2 px-3 rounded-lg bg-green-600/20 hover:bg-green-600 text-green-300 hover:text-white transition-all"
              >
                Restore
              </button>
            )}
            <p className="flex-1 text-center text-[11px] text-gray-500 py-2 px-3 rounded-lg bg-gray-800/70">
              Permanent deletion is temporarily unavailable.
            </p>
          </div>
          <button
            onClick={() => handleRepairDuplicateEvents(selected)}
            disabled={repairLoading}
            className="w-full text-xs py-2 px-3 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white transition-all disabled:opacity-50"
          >
            {repairLoading ? 'Repairing Events...' : 'Repair Duplicate Events'}
          </button>
          <button
            onClick={() => openPinReset(selected)}
            className="w-full text-xs py-2 px-3 rounded-lg bg-amber-600/20 hover:bg-amber-600 text-amber-200 hover:text-white transition-all"
          >
            Reset staff PIN
          </button>
              </>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto">
                <p className="text-[10px] text-gray-400 uppercase tracking-wider">Recent Activity</p>
                {companyActivityLoading ? (
                  <p className="text-xs text-gray-500">Loading activity…</p>
                ) : companyActivityError ? (
                  <div className="space-y-1">
                    <p className="text-xs text-red-300">{companyActivityError}</p>
                    <button onClick={() => reloadCompanyActivity()} className="text-xs text-red-400 hover:text-white underline">Retry</button>
                  </div>
                ) : !companyActivity || companyActivity.length === 0 ? (
                  <p className="text-xs text-gray-500">No activity for this company</p>
                ) : (
                  companyActivity.slice(0, 10).map(log => (
                    <div key={log.id} className="flex items-start gap-2 py-1">
                      <span className="text-xs mt-0.5">{ACTION_ICON[log.action] || '📌'}</span>
                      <div className="min-w-0">
                        <p className="text-[11px] text-gray-300 truncate">{String(log.action || 'activity').replace(/_/g, ' ')}</p>
                        <p className="text-[10px] text-gray-500">{timeAgo(log.created_at)}{log.actor_email ? ` · ${log.actor_email}` : ''}</p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Lifecycle (Archive/Restore/Delete) Modal */}
      {companyTarget && (
        <Modal
          title={
            lifecycleMode === 'archive' ? 'Archive Company' :
              lifecycleMode === 'restore' ? 'Restore Company' :
                'Permanently Delete Company'
          }
          onClose={() => { if (!lifecycleLoading) { setCompanyTarget(null); setConfirmName(''); setLifecycleReason(''); setFrozenLifecycle(null) } }}
        >
          <div className="space-y-4">
            {lifecycleMode === 'archive' && (
              <div className="bg-amber-900/40 text-amber-300 p-3 rounded-lg text-sm">
                <b>Archiving</b> will disable system access for this company. It will move to the Archived folder and can be restored later.
              </div>
            )}
            {lifecycleMode === 'restore' && (
              <div className="bg-green-900/40 text-green-300 p-3 rounded-lg text-sm">
                <b>Restoring</b> will re-enable all system access for this company immediately.
              </div>
            )}
            {lifecycleMode === 'delete' && (
              <div className="bg-red-950/70 border border-red-800 text-red-200 p-3 rounded-lg text-sm space-y-2">
                <p><b>Permanent deletion cannot be undone.</b></p>
                <p>This deletes this company from Supabase and removes the matching local profile/cache from this computer.</p>
              </div>
            )}
            {/* A submitted operation retains its reviewed target and reason until confirmed. */}
            <div className="rounded-lg border border-gray-700 bg-gray-900/60 p-3 text-xs text-gray-300 space-y-1">
              <p><span className="text-gray-500">Company:</span> <span className="text-white font-semibold">{companyTarget.lodge_name}</span> <span className="font-mono text-gray-500">({String(companyTarget.lodge_id || '').slice(0, 8)}…)</span></p>
              <p><span className="text-gray-500">Product:</span> {companyTarget.property_type || companyTarget.business_type || 'Unknown'}</p>
              <p><span className="text-gray-500">{frozenLifecycle ? 'State at review' : 'Current state'}:</span> {frozenLifecycle ? (frozenLifecycle.action === 'archive' ? 'Active' : 'Archived') : companyTarget.deleted ? 'Archived' : 'Active'} · <span className="text-gray-500">Loaded active subscriptions:</span> {frozenLifecycle?.loadedActiveSubscriptions ?? licenses.filter((l) => String(l.lodge_id) === String(companyTarget.lodge_id) && l.is_active !== false).length}</p>
              <p>Unresolved balances and offline till state are unknown. Review them before confirming.</p>
              <p><span className="text-gray-500">Operation:</span> {frozenLifecycle ? <span className="font-mono">{frozenLifecycle.operationId}</span> : 'Assigned on confirmation'}</p>
              {frozenLifecycle && <p className="text-amber-300">The original operation is retained until its outcome is confirmed. Retry it with the same details.</p>}
              {lifecycleMode === 'archive' && <p className="text-amber-200/90">Archiving a hosted company does not disable an offline till that is already on site.</p>}
            </div>
            <p className="text-sm text-gray-300">
              Type <b className="text-white">{companyTarget.lodge_name}</b> to confirm
            </p>
            <input
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
              placeholder="Type company name"
              autoFocus
            />
            <textarea
              value={lifecycleReason}
              disabled={!!frozenLifecycle || lifecycleLoading}
              onChange={(e) => setLifecycleReason(e.target.value)}
              className="w-full min-h-20 bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
              placeholder="Reason for this lifecycle action (minimum 8 characters)"
              minLength={8}
              maxLength={500}
              required
            />
            <div className="flex gap-3">
              <button
                onClick={() => { setCompanyTarget(null); setConfirmName(''); setLifecycleReason(''); setFrozenLifecycle(null) }}
                disabled={lifecycleLoading}
                className="flex-1 py-2 px-4 rounded-lg text-sm text-gray-300 bg-gray-700 hover:bg-gray-600"
              >
                Cancel
              </button>
              <button
                onClick={handleLifecycleAction}
                disabled={confirmName.trim() !== companyTarget.lodge_name || lifecycleReason.trim().length < 8 || lifecycleLoading}
                className={`flex-1 py-2 px-4 rounded-lg text-sm font-medium text-white transition-colors disabled:opacity-50 ${lifecycleMode === 'archive' ? 'bg-amber-600 hover:bg-amber-700' :
                    lifecycleMode === 'restore' ? 'bg-green-600 hover:bg-green-700' :
                      'bg-red-700 hover:bg-red-800'
                  }`}
              >
                {lifecycleLoading ? 'Processing...' : frozenLifecycle ? 'Retry original operation' :
                  lifecycleMode === 'archive' ? 'Archive Company' :
                    lifecycleMode === 'restore' ? 'Restore Company' :
                      'Delete Permanently'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Reset staff PIN modal */}
      {pinResetTarget && (
        <Modal
          title={`Reset Staff PIN — ${pinResetTarget.lodge_name}`}
          onClose={closePinReset}
        >
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-700/60 bg-amber-900/30 p-3 text-xs text-amber-200">
              Verify the manager by phone before resetting. Share the new PIN with them only, ask them to change it in Staff accounts afterwards, and reply on their support ticket.
            </div>
            {pinResetUsersLoading ? (
              <p className="text-sm text-gray-400">Loading company users…</p>
            ) : pinResetUsersError && pinResetUsers.length === 0 ? (
              <div className="rounded-lg border border-amber-700 bg-amber-900/30 p-3 text-sm text-amber-200">
                <p>Company users could not be verified.</p>
                <p className="text-xs mt-1">{pinResetUsersError}</p>
                <button onClick={() => openPinReset(pinResetTarget)} className="text-xs underline mt-3">Retry</button>
              </div>
            ) : (
              <>
                <div>
                  <p className="text-xs text-gray-400 mb-1">Staff account — choose explicitly</p>
                  <select
                    value={pinResetUserId}
                    onChange={(event) => setPinResetUserId(event.target.value)}
                    className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                  >
                    <option value="" disabled>Choose the staff account…</option>
                    {buildCredentialChooserOptions(pinResetUsers).map((option) => (
                      <option key={option.id} value={option.id} disabled={!option.active}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-gray-500 mt-1">Each option shows name, masked identifier, role, status and company scope. This changes the hosted staff PIN only — it never changes a local Bar PIN or a hosted sign-in password.</p>
                </div>
                <div className="relative">
                  <input
                    type={showNewPin ? 'text' : 'password'}
                    inputMode="numeric"
                    value={newPin}
                    onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-2 pr-10 text-white text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                    placeholder="New PIN (4–6 digits)"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPin((value) => !value)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200"
                  >
                    {showNewPin ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </>
            )}
            {pinResetError && (
              <ErrorNotice className="rounded-lg border border-red-800 bg-red-950/50 p-3 text-xs text-red-200">{pinResetError}</ErrorNotice>
            )}
            <div className="flex gap-3">
              <button
                onClick={closePinReset}
                className="flex-1 py-2 px-4 rounded-lg text-sm text-gray-300 bg-gray-700 hover:bg-gray-600"
              >
                Cancel
              </button>
              <button
                onClick={confirmPinReset}
                disabled={pinResetSaving || pinResetUsersLoading || !pinResetUserId}
                className="flex-1 py-2 px-4 rounded-lg text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50 transition-colors"
              >
                {pinResetSaving ? 'Resetting...' : 'Reset PIN'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function parseUpgradeRequest(description = '') {
  const text = String(description || '')
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const read = (prefix) => lines.find((line) => line.startsWith(prefix))?.slice(prefix.length).trim() || ''
  return {
    currentPlan: read('Current plan:'),
    requestedPlan: read('Requested plan:'),
    blockedFeature: read('Blocked feature:'),
    businessNeed: read('Business need:'),
    requestedOutcome: read('Requested package outcome:'),
    commercialValue: read('Commercial value:')
  }
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Feature Flags
// ════════════════════════════════════════════════════════════════════
/** @typedef {{ feature_name: string, enabled: boolean|null }} FeatureOverrideExpectedRow */
/** @typedef {AdminCompanyRecord & {business_type: string}} FeatureFlagCompany */
/** @typedef {'reports'|'expenses'|'staff'|'pwa'|'audit'|'conference'|'pool'|'import'|'pos'|'inventory'|'supplies'} AdminFeatureName */
/** String-key reads may hit missing or inherited properties; values remain unknown.
 * @typedef {Record<string, unknown>} FeatureFlagMap
 */
/** @typedef {((message: string, options?: {duration?: number}) => number) & {error: (message: string, options?: {duration?: number}) => number, success: (message: string, options?: {duration?: number}) => number}} AdminFeatureToastApi */

/** @param {{companies: FeatureFlagCompany[], selectedLodge: FeatureFlagCompany|null, onSelect: (company: FeatureFlagCompany) => void}} props */
function FeatureFlagSearch({ companies, selectedLodge, onSelect }) {
  const [search, setSearch] = useState('')
  const filtered = search
    ? companies.filter(c => c.lodge_name?.toLowerCase().includes(search.toLowerCase()) || c.lodge_id?.toLowerCase().includes(search.toLowerCase()))
    : companies
  return (
    <>
      <div className="px-3 py-2 border-b border-gray-700">
        <input type="text" value={search} onChange={(/** @type {import('react').ChangeEvent<HTMLInputElement>} */ e) => setSearch(e.target.value)} placeholder="Search companies..."
          className="w-full bg-gray-700 border border-gray-600 rounded-lg px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500" />
      </div>
      <div className="divide-y divide-gray-700 max-h-[420px] overflow-y-auto">
        {filtered.map(c => (
          <button key={c.lodge_id} onClick={() => onSelect(c)}
            className={`w-full px-4 py-3 text-left text-sm transition-colors ${selectedLodge?.lodge_id === c.lodge_id ? 'bg-purple-600/20 text-purple-300' : 'text-gray-300 hover:bg-gray-700'}`}>
            <p className="font-medium truncate">{c.lodge_name || '—'}</p>
            <p className="text-xs text-gray-500">{BIZ_EMOJI[c.business_type]} {BIZ_LABEL[c.business_type]}</p>
          </button>
        ))}
        {filtered.length === 0 && <p className="px-4 py-6 text-sm text-gray-500 text-center">No companies match</p>}
      </div>
    </>
  )
}

/** @param {{companies: FeatureFlagCompany[], licenses: CompanyLicenseUsageView[]}} props */
function FeatureFlags({ companies, licenses }) {
  // AdminCentral is rendered under the app's ToastProvider, whose producer
  // attaches these methods to the callable toast function.
  const toast = /** @type {AdminFeatureToastApi} */ (useToast())
  const [selectedLodge, setSelectedLodge] = useState(/** @type {FeatureFlagCompany|null} */ (null))
  const [selectedPlan, setSelectedPlan] = useState(/** @type {string|null} */ (DEFAULT_PLAN))
  const [baseFlags, setBaseFlags] = useState(/** @type {FeatureFlagMap} */ (getPlanFlags(DEFAULT_PLAN)))
  const [flags, setFlags] = useState(/** @type {FeatureFlagMap} */ ({}))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')

  /** @param {string} lodgeId @param {string|null} [planName] */
  const loadFlags = async (lodgeId, planName = DEFAULT_PLAN) => {
    setLoading(true)
    setLoadError('')
    try {
      const data = await window.api.admin.getLodgeFeatures(lodgeId)
      if (!Array.isArray(data)) throw new Error('Feature override response was not authoritative')
      /** @type {FeatureFlagMap} */
      const map = getPlanFlags(planName)
      data.forEach((/** @type {FeatureOverrideExpectedRow} */ r) => { map[r.feature_name] = r.enabled })
      setSelectedPlan(normalizePlanName(planName))
      setBaseFlags(getPlanFlags(planName))
      setFlags(map)
    } catch (error) {
      setFlags({})
      // The main feature loader and the existing array guard throw Error values;
      // this is an expected IPC error view, not runtime validation of rejection data.
      setLoadError((/** @type {{message?: string}|null|undefined} */ (error))?.message || 'Feature overrides are unavailable.')
    } finally {
      setLoading(false)
    }
  }

  /** @param {FeatureFlagCompany} c */
  const selectLodge = (c) => {
    const planName = getLicensePlanForLodge(licenses, c.lodge_id)
    setSelectedLodge(c)
    loadFlags(c.lodge_id, planName)
    setSaved(false)
  }

  /** @param {string} f */
  const toggle = (f) => setFlags(prev => ({ ...prev, [f]: !prev[f] }))

  const saveFlags = async () => {
    if (!selectedLodge) return
    if (loadError) { toast.error('Reload authoritative feature overrides before saving'); return }
    setSaving(true)
    /** @type {string[]} */
    const errors = []
    await Promise.all((/** @type {AdminFeatureName[]} */ (ALL_FEATURES)).map(async (featureName) => {
      try {
        const isBaseValue = flags[featureName] === baseFlags[featureName]
        if (isBaseValue) {
          await window.api.admin.clearLodgeFeature(selectedLodge.lodge_id, featureName)
        } else {
          await window.api.admin.setLodgeFeature(selectedLodge.lodge_id, featureName, flags[featureName] !== false)
        }
      } catch (e) { errors.push(featureName) }
    }))
    setSaving(false)
    if (errors.length) { console.error('Feature flags save failed:', errors); toast.error('Some feature flags failed to save') }
    else { setSaved(true); toast.success('Feature flags saved'); setTimeout(() => setSaved(false), 2000) }
  }

  return (
    <div className="flex gap-5">
      {/* Company list */}
      <div className="w-56 shrink-0 bg-gray-800 rounded-xl overflow-hidden">
        <p className="px-4 py-3 text-xs text-gray-400 uppercase tracking-wider border-b border-gray-700">Select Company</p>
        <FeatureFlagSearch companies={companies} selectedLodge={selectedLodge} onSelect={selectLodge} />
      </div>

      {/* Toggles */}
      <div className="flex-1">
        {!selectedLodge ? (
          <div className="bg-gray-800 rounded-xl p-12 text-center text-gray-500">
            <ToggleRight size={32} className="mx-auto mb-3 opacity-40" />
            <p>Select a company to manage its feature flags</p>
          </div>
        ) : (
          <div className="bg-gray-800 rounded-xl p-5 space-y-4">
            {loading ? (
              <div className="py-12 text-center text-gray-500 animate-pulse">Loading feature flags...</div>
            ) : loadError ? (
              <div className="py-12 text-center text-amber-400">
                <p>Feature overrides could not be verified.</p>
                <p className="text-xs text-amber-200/80 mt-2">{loadError}</p>
                <button onClick={() => loadFlags(selectedLodge.lodge_id, getLicensePlanForLodge(licenses, selectedLodge.lodge_id))} className="mt-3 text-xs underline">Retry</button>
              </div>
            ) : (
              <>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-white">{selectedLodge.lodge_name}</h3>
                <p className="text-xs text-gray-400">Override modules on top of the assigned plan instead of replacing the plan itself</p>
              </div>
              <button
                onClick={saveFlags}
                disabled={saving}
                className={`flex items-center gap-2 ${saved ? 'bg-green-600' : btn()} px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-60`}
              >
                {saved ? '✓ Saved' : saving ? 'Saving…' : 'Save Flags'}
              </button>
            </div>
            {/* Quick tier preset buttons */}
            <div className="space-y-2 pb-1">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-gray-500">Base plan:</span>
                <span className="px-2 py-0.5 rounded-full bg-gray-700 text-gray-200 font-medium">{selectedPlan}</span>
                <span className="text-gray-600">Changes below are saved as overrides only.</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500">Preview preset:</span>
                {TIERS.map(tier => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => {
                      setSelectedPlan(tier)
                      setBaseFlags(getPlanFlags(tier))
                      setFlags(getPlanFlags(tier))
                    }}
                    className={`text-xs px-3 py-1 rounded-full border transition-colors ${tier === 'Pro' ? 'border-purple-600 text-purple-300 hover:bg-purple-600/20' :
                        tier === 'Standard' ? 'border-blue-600 text-blue-300 hover:bg-blue-600/20' :
                          'border-gray-600 text-gray-400 hover:bg-gray-600/20'
                      }`}
                  >
                    {tier}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    const planName = getLicensePlanForLodge(licenses, selectedLodge.lodge_id)
                    setSelectedPlan(planName)
                    setBaseFlags(getPlanFlags(planName))
                    loadFlags(selectedLodge.lodge_id, planName)
                  }}
                  className="text-xs px-3 py-1 rounded-full border border-gray-600 text-gray-400 hover:bg-gray-600/20"
                >
                  Reset to assigned plan
                </button>
              </div>
            </div>
            <div className="space-y-3 pt-2">
              {ALL_FEATURES.map((/** @type {AdminFeatureName} */ f) => (
                <div key={f} className="flex items-center justify-between py-3 border-b border-gray-700">
                  <div>
                    <p className="text-sm font-medium text-white">{FEAT_LABEL[f]}</p>
                    <p className="text-xs text-gray-500">
                      {flags[f] === baseFlags[f]
                        ? `Inherits ${baseFlags[f] ? 'enabled' : 'disabled'} from the ${selectedPlan} plan`
                        : `Override applied: ${flags[f] ? 'enabled' : 'disabled'} for this lodge`}
                    </p>
                  </div>
                  <button
                    onClick={() => toggle(f)}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${flags[f] !== false ? 'bg-purple-600' : 'bg-gray-600'}`}
                  >
                    <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${flags[f] !== false ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              ))}
            </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Broadcasts
// ════════════════════════════════════════════════════════════════════
/**
 * CC17 composer split: compose → audience/schedule review (frozen) → post
 * or local draft. The stored banner has no audience/product/zone/start
 * columns, so anything the store cannot honour stays a local draft with
 * copy-only output — never a speculative enqueue. Cancel makes zero calls.
 * @param {{companies?: AdminCompanyRecord[]}} props
 */
function Broadcasts({ companies = [] } = {}) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  return scope ? <ScopedBroadcasts key={scope} companies={companies} operatorId={String(user?.id)} />
    : <p className="text-xs text-amber-300">Sign in to review announcements and local drafts.</p>
}

/** @param {{companies?:AdminCompanyRecord[],operatorId:string}} props */
function ScopedBroadcasts({ companies = [], operatorId }) {
  const toast = useToast()
  const [broadcasts, setBroadcasts] = useState([])
  const [showForm, setShowForm] = useState(false)
  const defaultZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  const emptyForm = { title: '', message: '', productScope: 'all', audience: 'all_companies', zone: defaultZone, startAt: '', expiresAt: '' }
  const [form, setForm] = useState(emptyForm)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [reviewSnapshot, setReviewSnapshot] = useState(/** @type {Record<string, unknown>|null} */ (null))
  const [reviewError, setReviewError] = useState('')
  const [localDrafts, setLocalDrafts] = useState(/** @type {import('./command-central/broadcastDraftPersistence.js').BroadcastDraft[]} */ ([]))
  const [draftRevision, setDraftRevision] = useState(0)
  const [draftScopeKey, setDraftScopeKey] = useState('')
  const [draftReady, setDraftReady] = useState(false)
  const [draftError, setDraftError] = useState('')
  const [draftBusy, setDraftBusy] = useState(false)
  const draftBusyRef = useRef(false)
  const draftGeneration = useRef(0)
  const [editingDraftId, setEditingDraftId] = useState(/** @type {string|null} */ (null))
  const [archiveTarget, setArchiveTarget] = useState(/** @type {Record<string, unknown>|null} */ (null))
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const data = await window.api.admin.getBroadcasts()
      if (!Array.isArray(data)) throw new Error('Broadcast response was not authoritative')
      setBroadcasts(/** @type {AdminBroadcastExpectedView[]} */ (data))
    } catch (error) {
      setLoadError(/** @type {string} */ ((/** @type {AdminCaughtErrorMessageReadView} */ (error))?.message || 'Announcements are unavailable.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const loadDrafts = useCallback(async () => {
    const generation = ++draftGeneration.current
    setDraftReady(false); setDraftError('')
    try {
      const result = await window.api.admin.getBroadcastDrafts(operatorId)
      if (!result.scopeKey) throw new Error('The protected draft scope is unavailable.')
      const stored = result.draft
      const drafts = decodeBroadcastDrafts(stored?.text || '')
      if (generation !== draftGeneration.current) return
      setLocalDrafts(drafts); setDraftRevision(stored?.revision || 0); setDraftScopeKey(result.scopeKey); setDraftReady(true)
    } catch (error) {
      if (generation === draftGeneration.current) setDraftError(error?.message || 'Protected broadcast drafts are unavailable.')
    }
  }, [operatorId])
  useEffect(() => {
    void loadDrafts()
    return () => { draftGeneration.current++ }
  }, [loadDrafts])

  /** @param {import('./command-central/broadcastDraftPersistence.js').BroadcastDraft[]} drafts */
  const persistDrafts = async (drafts) => {
    if (!draftReady || draftBusyRef.current) return false
    const generation = draftGeneration.current
    draftBusyRef.current = true; setDraftBusy(true); setDraftError('')
    try {
      const text = encodeBroadcastDrafts(drafts)
      const stored = await window.api.admin.saveBroadcastDrafts(operatorId, draftScopeKey, text, draftRevision)
      if (generation !== draftGeneration.current) return false
      if (stored.text !== text || stored.revision !== draftRevision + 1) throw new Error('The draft receipt could not be verified. Reload the protected drafts.')
      setLocalDrafts(drafts); setDraftRevision(stored.revision)
      return true
    } catch (error) {
      if (generation === draftGeneration.current) setDraftError(error?.message || 'The protected draft could not be saved.')
      return false
    } finally {
      if (generation === draftGeneration.current) { draftBusyRef.current = false; setDraftBusy(false) }
    }
  }

  // Frozen audience basis: enabled companies in scope; disabled companies
  // are the exclusions. An empty/unloaded directory freezes as unknown.
  const audienceCounts = () => {
    if (!Array.isArray(companies) || companies.length === 0) return { recipientCount: null, excludedCount: null }
    /** @param {AdminCompanyRecord} c */
    const isDisabled = (c) => String(/** @type {Record<string, unknown>} */ (c).status || '').trim().toLowerCase() === 'disabled'
    const disabled = companies.filter(isDisabled)
    const recipients = companies.filter(c => !isDisabled(c)
      && (form.productScope === 'all' || resolveProductFamily(c.property_type || c.business_type) === form.productScope))
    return { recipientCount: recipients.length, excludedCount: disabled.length }
  }

  /** @param {string} key @param {string} value */
  const setField = (key, value) => setForm(prev => ({ ...prev, [key]: value }))

  const reviewNow = () => {
    setReviewError('')
    const frozen = freezeBroadcastReview(form, { ...audienceCounts(), nowMs: Date.now() })
    if (!frozen.ok || !frozen.snapshot) {
      setReviewError(Object.values(frozen.errors).join(' '))
      setReviewSnapshot(null)
      return
    }
    setReviewSnapshot(frozen.snapshot)
  }

  // Cancel = zero calls: it only closes the composer and drops the review.
  const cancelComposer = () => {
    setShowForm(false)
    setReviewSnapshot(null)
    setReviewError('')
    setEditingDraftId(null); setForm(emptyForm)
  }

  /** @param {string} text */
  const copyDraftText = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Announcement text copied — nothing was sent.')
    } catch {
      toast.error('Copy is unavailable here — select the preview text manually. Nothing was sent.')
    }
  }

  const postReviewed = async () => {
    if (!reviewSnapshot) return
    // Re-review guard: any audience/schedule/content change since the
    // freeze (including recipient-count drift) stale-blocks posting.
    const current = isBroadcastReviewCurrent(reviewSnapshot, form, { ...audienceCounts(), nowMs: Date.now() })
    if (!current.current) {
      setReviewError(current.reason)
      setReviewSnapshot(null)
      return
    }
    if (reviewSnapshot.scheduleMode !== 'post_now') {
      try {
        const drafts = upsertBroadcastDraft(localDrafts, form, editingDraftId, crypto.randomUUID(), new Date().toISOString())
        if (!await persistDrafts(drafts)) return
      } catch (error) { setDraftError(error?.message || 'The protected draft could not be saved.'); return }
      setReviewSnapshot(null)
      setShowForm(false); setEditingDraftId(null); setForm(emptyForm)
      toast.success('Saved as a local draft — nothing was posted or sent.')
      return
    }
    setSaving(true)
    try {
      const r = await window.api.admin.createBroadcast({
        title: String(reviewSnapshot.title || ''),
        message: String(reviewSnapshot.message || ''),
        expires_at: reviewSnapshot.expiresIso || null,
        productScope: reviewSnapshot.productScope,
        audience: reviewSnapshot.audience
      })
      if (r?.error || r?.success === false || r?.ok === false) {
        toast.error('Failed to create broadcast: ' + (r.error || 'refused'))
        return
      }
      setForm(emptyForm); setReviewSnapshot(null); setShowForm(false); load(); toast.success('Announcement posted successfully')
    } catch (e) { toast.error('Failed to create broadcast: ' + (e?.message || 'unknown error')) }
    finally { setSaving(false) }
  }

  const toggle = async (b) => {
    try {
      const r = await window.api.admin.updateBroadcast(b.id, { is_active: !b.is_active })
      if (r?.error || r?.success === false || r?.ok === false) { toast.error('Failed to toggle broadcast: ' + (r.error || 'refused')); return }
      load()
    } catch (e) { toast.error('Failed to toggle broadcast: ' + (e?.message || 'unknown error')) }
  }

  // Governed archive review replaces the old trash/delete button (which had
  // no rendered confirmation): archiving deactivates the banner and keeps
  // the row in history. Permanent deletion is not offered from here.
  const confirmArchive = async () => {
    if (!archiveTarget) return
    const target = archiveTarget
    setArchiveTarget(null)
    try {
      const r = await window.api.admin.updateBroadcast(target.id, { is_active: false })
      if (r?.error || r?.success === false || r?.ok === false) { toast.error('Archive failed: ' + (r.error || 'refused')); return }
      toast.success('Announcement archived (deactivated) — kept in history below.')
      load()
    } catch (e) { toast.error('Archive failed: ' + (e?.message || 'unknown error')) }
  }

  const reviewStaleReason = reviewSnapshot
    ? isBroadcastReviewCurrent(reviewSnapshot, form, { ...audienceCounts(), nowMs: Date.now() })
    : null

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-gray-400 text-sm">Announcements shown as banners to all lodge users</p>
        <button onClick={() => setShowForm(true)} className={`flex items-center gap-2 ${btn()} px-4 py-2 rounded-lg text-sm font-medium`}>
          <Plus size={15} /> New Announcement
        </button>
      </div>

      {loadError && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs text-amber-200">Announcements unavailable · {loadError}</p>
          <button onClick={load} className="text-xs text-amber-100 underline">Retry</button>
        </div>
      )}

      {draftError && <div role="alert" className="rounded-xl border border-amber-500/30 p-3 text-xs text-amber-200">
        {draftError} <button type="button" disabled={draftBusy} onClick={() => void loadDrafts()} className="underline">Reload protected drafts</button>
      </div>}

      {showForm && (
        <div className="bg-gray-800 border border-gray-700 rounded-xl p-5 space-y-4">
          <form onSubmit={e => { e.preventDefault(); reviewNow() }} className="space-y-4">
            <div>
              <p className="text-xs font-semibold text-white mb-2">1 · Compose</p>
              <div className="space-y-3">
                <Field label="Title *">
                  <input className={inp} placeholder="System maintenance tonight…" value={form.title} onChange={e => setField('title', e.target.value)} required />
                </Field>
                <Field label="Message *">
                  <textarea className={`${inp} h-20 resize-none`} placeholder="Details of the announcement…" value={form.message} onChange={e => setField('message', e.target.value)} required />
                </Field>
                <div>
                  <p className="text-xs text-gray-400 block mb-1">Preview (as wrapped on a lodge banner)</p>
                  <div className="rounded-lg bg-gray-900 border border-gray-700 px-3 py-2">
                    <p className="text-sm font-semibold text-white break-words">{form.title || 'Announcement title'}</p>
                    <p className="text-xs text-gray-300 whitespace-pre-wrap break-words">{form.message || 'Announcement message…'}</p>
                  </div>
                </div>
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-white mb-2">2 · Audience &amp; schedule</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Product Scope *">
                  <select className={inp} value={form.productScope} onChange={e => setField('productScope', e.target.value)}>
                    <option value="all">All products (every lodge user)</option>
                    <option value="hospitality-pos">{getProductFamilyLabel('hospitality-pos')}</option>
                    <option value="lodge-camp">{getProductFamilyLabel('lodge-camp')}</option>
                    <option value="hotel">{getProductFamilyLabel('hotel')}</option>
                  </select>
                </Field>
                <Field label="Audience *">
                  <select className={inp} value={form.audience} onChange={e => setField('audience', e.target.value)}>
                    <option value="all_companies">All companies</option>
                    <option value="selected_companies">Selected companies (local draft only)</option>
                  </select>
                </Field>
                <Field label="Business Time Zone *">
                  <input className={inp} value={form.zone} onChange={e => setField('zone', e.target.value)} placeholder="Africa/Gaborone" />
                </Field>
                <Field label="Start (blank = immediate)">
                  <input type="datetime-local" className={inp} value={form.startAt} onChange={e => setField('startAt', e.target.value)} />
                </Field>
                <Field label="Expires At (blank = no expiry)">
                  <input type="datetime-local" className={inp} value={form.expiresAt} onChange={e => setField('expiresAt', e.target.value)} />
                </Field>
              </div>
              <p className="text-[11px] text-gray-500 mt-2">
                Product targeting, selected audiences and future starts cannot be honoured by the banner store yet — those reviews save a local draft only and post nothing.
              </p>
            </div>
            {reviewError && <p className="text-xs text-red-300" role="alert">{reviewError}</p>}
            <div className="flex gap-3">
              <button type="button" onClick={cancelComposer} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
              <button type="submit" className={`flex-1 ${btn()} py-2 rounded-lg text-sm font-medium`}>Review Audience &amp; Schedule</button>
            </div>
          </form>

          {reviewSnapshot && (
            <div className="border-t border-gray-700 pt-4 space-y-3" role="group" aria-label="Broadcast review">
              <p className="text-xs font-semibold text-white">3 · Review — frozen at {new Date(String(reviewSnapshot.frozenAtIso || '')).toLocaleString()}</p>
              {reviewStaleReason && !reviewStaleReason.current && (
                <p className="text-[11px] text-amber-300" role="alert">{reviewStaleReason.reason}</p>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-gray-400">
                <div>Mode: <span className="text-gray-200">{reviewSnapshot.scheduleMode === 'post_now' ? 'Post now to every lodge user' : 'Local draft only (nothing will be posted)'}</span></div>
                <div>Loaded enabled companies: <span className="text-gray-200">{typeof reviewSnapshot.recipientCount === 'number' ? reviewSnapshot.recipientCount : 'unavailable'}</span></div>
                <div>Loaded disabled companies: <span className="text-gray-200">{typeof reviewSnapshot.excludedCount === 'number' ? reviewSnapshot.excludedCount : 'unavailable'}</span></div>
                <div>Product: <span className="text-gray-200">{String(reviewSnapshot.productScope || '')}</span></div>
                <div>Audience: <span className="text-gray-200">{String(reviewSnapshot.audience || '')}</span></div>
                <div>Zone: <span className="text-gray-200">{String(reviewSnapshot.zone || '')}</span></div>
                <div>Start: <span className="text-gray-200">{reviewSnapshot.startIso ? new Date(String(reviewSnapshot.startIso)).toLocaleString() : 'Immediate'}</span></div>
                <div>Expiry: <span className="text-gray-200">{reviewSnapshot.expiresIso ? new Date(String(reviewSnapshot.expiresIso)).toLocaleString() : 'No expiry'}</span></div>
              </dl>
              {reviewSnapshot.scheduleMode === 'post_now' && <p className="text-xs text-amber-300">This banner is global across products. Company counts describe the loaded directory and do not establish delivery or exclusions.</p>}
              {Array.isArray(reviewSnapshot.modeReasons) && reviewSnapshot.modeReasons.map(reason => (
                <p key={String(reason)} className="text-[11px] text-amber-300">{String(reason)}</p>
              ))}
              <div className="flex flex-wrap gap-3">
                <button onClick={postReviewed} disabled={saving || draftBusy || (reviewSnapshot.scheduleMode !== 'post_now' && !draftReady) || !reviewStaleReason?.current}
                  className={`flex-1 ${btn()} py-2 rounded-lg text-sm font-medium disabled:opacity-60`}>
                  {saving ? 'Posting…' : reviewSnapshot.scheduleMode === 'post_now' ? 'Post Announcement' : 'Save Local Draft'}
                </button>
                <button onClick={() => copyDraftText(`${String(reviewSnapshot.title || '')}\n${String(reviewSnapshot.message || '')}`)}
                  className={`px-4 ${btn('ghost')} py-2 rounded-lg text-sm`}>
                  Copy Text
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {localDrafts.length > 0 && (
        <div className="bg-gray-800 border border-gray-700 rounded-xl p-4 space-y-2" role="group" aria-label="Local broadcast drafts">
          <p className="text-xs font-semibold text-white">Local drafts (not posted or sent)</p>
          {localDrafts.map((d) => (
            <div key={d.id} className="flex items-center gap-3">
              <p className="flex-1 min-w-0 text-xs text-gray-300 truncate">{d.form.title || 'Untitled'} — {d.form.message}</p>
              <button type="button" disabled={draftBusy} onClick={() => {
                setForm({ ...d.form }); setEditingDraftId(d.id); setReviewSnapshot(null); setReviewError(''); setShowForm(true)
              }} className="text-xs text-purple-400 underline">Review</button>
              <button onClick={() => copyDraftText(`${d.form.title}\n${d.form.message}`)} className="text-xs text-purple-400 hover:text-purple-300 shrink-0">Copy</button>
              <button type="button" disabled={draftBusy || !draftReady} onClick={() => {
                if (window.confirm('Remove this protected local draft?')) void persistDrafts(localDrafts.filter(item => item.id !== d.id))
              }} className="text-xs text-gray-300 underline">Remove</button>
            </div>
          ))}
        </div>
      )}

      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="px-6 py-16 text-center text-gray-500 animate-pulse">Loading announcements...</div>
        ) : loadError ? (
          <div className="px-6 py-16 text-center text-amber-400"><Megaphone size={32} className="mx-auto mb-3 opacity-40" /><p>Announcements could not be verified.</p></div>
        ) : broadcasts.length === 0 ? (
          <div className="px-6 py-16 text-center text-gray-500"><Megaphone size={32} className="mx-auto mb-3 opacity-40" /><p>No announcements yet.</p><p className="text-xs text-gray-600 mt-1">Click "New Announcement" to create your first broadcast.</p></div>
        ) : (
          <div className="divide-y divide-gray-700">
            {broadcasts.map(b => {
              const rowState = broadcastRowState(b)
              const active = rowState === 'active'
              return (
                <div key={b.id} className={`px-5 py-4 flex items-start gap-4 ${!active ? 'opacity-50' : ''}`}>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <p className="font-semibold text-white text-sm">{b.title}</p>
                      <span className={`text-xs px-2 py-0.5 rounded-full ${active ? 'bg-green-500/20 text-green-300' : 'bg-gray-500/20 text-gray-500'}`}>
                        {rowState === 'active' ? 'Active' : rowState === 'expired' ? 'Expired' : 'Inactive'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-400 line-clamp-2">{b.message}</p>
                    <p className="text-xs text-gray-600 mt-1">
                      Posted {fmt(b.created_at)}{b.expires_at ? ` · Expires ${fmt(b.expires_at)}` : ' · No expiry'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button onClick={() => toggle(b)} className="p-1.5 text-gray-400 hover:text-white" title={active ? 'Deactivate' : 'Activate'} aria-label={active ? 'Deactivate announcement' : 'Activate announcement'}>
                      {active ? <XCircle size={16} /> : <CheckCircle size={16} />}
                    </button>
                    <button onClick={() => setArchiveTarget(b)} className="text-xs text-gray-400 hover:text-white px-1.5 py-1" title="Archive review — deactivate and keep in history">
                      Archive review
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
      <DarkConfirmDialog
        open={!!archiveTarget}
        title="Archive this announcement?"
        message={archiveTarget ? `Archive “${String(archiveTarget.title || 'this announcement')}”? It will be deactivated and kept in the history above. Permanent deletion is not offered from here.` : ''}
        confirmLabel="Archive (deactivate)"
        onConfirm={confirmArchive}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  )
}


// ════════════════════════════════════════════════════════════════════
// SECTION: Support Tickets
// ════════════════════════════════════════════════════════════════════
/**
 * Expected support ticket projection from admin.js:getSupportTickets and
 * normalizeSupportTickets. The Array.isArray IPC guard below checks only the
 * container; ticket rows remain unvalidated expected data.
 * @typedef {{id: string, lodge_id: string, lodge_name: string|null, title: string, description: string, status: string|null, priority: string|null, category: string|null, created_at: string|null, updated_at?:string|null, messages: SupportTicketMessageExpectedView[]}} SupportTicketExpectedView
 * @typedef {{id: unknown, body: string, sender_type: string, sender_name: string, sender_role: string, sender_user_id: string, sender_surface: string, metadata: unknown, created_at: unknown}} SupportTicketMessageExpectedView
 * @typedef {{status: string, priority: string, q: string}} SupportTicketFilter
 * @typedef {{type: 'ticket', item: SupportTicketExpectedView}|null} SupportTicketConfirmState
 * @typedef {{success: true}|{success: false, error: string}} SupportTicketMutationExpectedResult
 * @typedef {Record<string, unknown>} SupportTicketLookupView
 * Nullable status/priority keys are asserted only at their direct object
 * reads; JavaScript keeps the original null-to-"null" property-key coercion.
 */
/** @param {{companies: AdminCompanyRecord[], onOpenCompany?: (company: AdminCompanyRecord) => void}} props */
function SupportTickets({ companies, onOpenCompany, initialOpenTicketId = null }) {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  if (!scope) return <p className="text-sm text-amber-300">Sign in to view the support inbox.</p>
  return <ScopedSupportTickets key={scope} scope={scope} companies={companies} onOpenCompany={onOpenCompany} initialOpenTicketId={initialOpenTicketId} />
}

/** @param {{scope:string,companies:AdminCompanyRecord[],onOpenCompany?:(company:AdminCompanyRecord)=>void,initialOpenTicketId?:string|null}} props */
function ScopedSupportTickets({ scope, companies, onOpenCompany, initialOpenTicketId = null }) {
  const toast = useToast()
  const { user } = useAuth()
  const readFence = useRef(createCcReadFence())
  const mutationFence = useRef(createCcReadFence())
  readFence.current.setScope(scope)
  mutationFence.current.setScope(scope)
  useLayoutEffect(() => {
    const reads = readFence.current
    const mutations = mutationFence.current
    return () => { reads.invalidate(); mutations.invalidate() }
  }, [])
  const [tickets, setTickets] = useState(/** @type {SupportTicketExpectedView[]} */ ([]))
  const [filter, setFilter] = useState(/** @type {SupportTicketFilter} */ ({ status: '', priority: '', q: '' }))
  const [detail, setDetail] = useState(/** @type {SupportTicketExpectedView|null} */ (null))
  const [notes, setNotes] = useState('')
  const [internalNote, setInternalNote] = useState(false)
  const [archiveReason, setArchiveReason] = useState('')
  const [newStatus, setNewStatus] = useState(/** @type {string|null} */ (''))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [loadError, setLoadError] = useState('')
  // CC10: scoped drafts keyed by actor+company+ticket. A draft survives
  // case switches, failure and restart (localStorage, nonsecret text only),
  // is restored only for its own ticket/operator, and is cleared on
  // confirmed save. Nothing is written to a URL.
  const draftsRef = useRef(/** @type {Map<string, {notes: string, status: string|null, internalNote: boolean}>} */ (new Map()))
  const draftStorageKey = (/** @type {SupportTicketExpectedView} */ t) => `cc10-support-draft:${String(user?.id || 'master')}:${t.lodge_id}:${t.id}`
  const [pendingIntent, setPendingIntent] = useState(/** @type {import('./command-central/supportPendingIntent').PendingSupportIntent|null} */ (null))
  const [pendingLifecycle, setPendingLifecycle] = useState(/** @type {import('./command-central/supportLifecycleIntent').SupportLifecycleIntent|null} */ (null))
  const [lifecycleBlocked, setLifecycleBlocked] = useState(false)
  const pendingKey = (/** @type {SupportTicketExpectedView} */ t) => `${draftStorageKey(t)}:pending`
  const lifecycleKey = (/** @type {SupportTicketExpectedView} */ t) => `cc-support-lifecycle:${String(user?.id || '')}:${t.lodge_id}:${t.id}`
  /** @param {SupportTicketExpectedView} t @returns {string} */
  const draftKey = (t) => `${t.lodge_id}:${t.id}`

  const load = useCallback(async () => {
    const request = readFence.current.begin()
    setLoadError('')
    try {
      const data = await window.api.admin.getSupportTickets({})
      if (!readFence.current.isCurrent(request)) return
      if (!Array.isArray(data)) throw new Error('Support ticket response was not authoritative')
      setTickets(data)
    } catch (error) {
      if (!readFence.current.isCurrent(request)) return
      // Main/preload propagate Error rejections; this is an expected IPC error
      // view and does not inspect or validate the rejected value.
      setLoadError((/** @type {Error|null|undefined} */ (error))?.message || 'Support ticket data is unavailable.')
    }
  }, [])

  useEffect(() => { load() }, [load])

  /** @param {SupportTicketExpectedView} t */
  const openDetail = (t) => {
    if (saving) return
    let draft = draftsRef.current.get(draftKey(t))
    let pending = null
    let pendingError = ''
    try { pending = readPendingSupportIntent(window.localStorage, pendingKey(t)) }
    catch { pendingError = 'The saved reply needs recovery. Check this case before sending another reply.' }
    try {
      const lifecycle = readSupportLifecycleIntent(window.localStorage, lifecycleKey(t), t.lodge_id, t.id)
      setPendingLifecycle(lifecycle); setLifecycleBlocked(false)
      if (lifecycle) pendingError = 'A case transition has an unknown outcome. Retry the original transition first.'
    } catch {
      setPendingLifecycle(null); setLifecycleBlocked(true)
      pendingError = 'The saved case transition needs recovery. Check the original operation before making changes.'
    }
    if (!draft) {
      try {
        const saved = JSON.parse(window.localStorage.getItem(draftStorageKey(t)) || 'null')
        if (saved && typeof saved === 'object') {
          draft = { notes: String(saved.notes || ''), status: saved.status ?? null, internalNote: saved.internalNote === true }
        }
      } catch { draft = undefined }
    }
    if (pending) draft = pending.draft
    setPendingIntent(pending)
    setDetail(t)
    setNotes(draft?.notes ?? '')
    setInternalNote(draft?.internalNote === true)
    setArchiveReason(() => {
      try { return readSupportLifecycleIntent(window.localStorage, lifecycleKey(t), t.lodge_id, t.id)?.reason || '' } catch { return '' }
    })
    setNewStatus(draft?.status ?? t.status)
    setSaveError(pendingError)
  }

  // CC05: a search-opened ticket ID opens its exact thread once loaded.
  const openedFromSearchRef = useRef(/** @type {string|null} */ (null))
  useEffect(() => {
    if (!initialOpenTicketId || openedFromSearchRef.current === String(initialOpenTicketId)) return
    const match = tickets.find((t) => String(t.id) === String(initialOpenTicketId))
    if (match) { openedFromSearchRef.current = String(initialOpenTicketId); openDetail(match) }
  }, [initialOpenTicketId, tickets])

  /** @param {string} nextNotes @param {string|null} nextStatus @param {boolean} [nextInternal] */
  const rememberDraft = (nextNotes, nextStatus, nextInternal) => {
    if (!detail) return
    const draft = { notes: nextNotes, status: nextStatus, internalNote: nextInternal === true }
    draftsRef.current.set(draftKey(detail), draft)
    try { window.localStorage.setItem(draftStorageKey(detail), JSON.stringify(draft)) } catch { /* in-memory draft still retained */ }
  }
  /** @param {SupportTicketExpectedView} t */
  const clearDraft = (t) => {
    draftsRef.current.delete(draftKey(t))
    try { window.localStorage.removeItem(draftStorageKey(t)) } catch { /* noop */ }
  }

  const savePlan = pendingIntent?.plan || (detail
    ? resolveSupportSavePlan({ body: notes, status: newStatus, currentStatus: detail.status, internal: internalNote })
    : null)

  const updateTicket = async () => {
    const current = /** @type {SupportTicketExpectedView|null} */ (detail)
    if (!current || saving || pendingLifecycle || lifecycleBlocked) return
    const plan = pendingIntent?.plan || resolveSupportSavePlan({ body: notes, status: newStatus, currentStatus: current.status, internal: internalNote })
    if (plan.mode === 'noop') {
      setSaveError('Write a reply or change the status before saving.')
      return
    }
    setSaving(true)
    setSaveError('')
    const request = mutationFence.current.begin()
    try {
      const stored = readPendingSupportIntent(window.localStorage, pendingKey(current))
      if (stored?.operationId !== pendingIntent?.operationId) {
        throw new Error('The saved reply changed in another window. Close and reopen this case before continuing.')
      }
      /** @type {SupportTicketMutationExpectedResult} */
      let result
      let sentOperationId = null
      if (plan.mode === 'message') {
        // CC10: a nonempty body must never degrade to a status-only update.
        // If the message adapter is unavailable this is a refusal, and the
        // scoped draft stays exactly as typed.
        if (typeof window.api.admin.addSupportTicketMessage !== 'function') {
          throw new Error('Reply sending is unavailable in this window. Your draft is kept — restart the desktop app and retry.')
        }
        const fingerprint = supportIntentFingerprint(current.id, plan)
        const intent = savePendingSupportIntent(window.localStorage, pendingKey(current), stored || {
          fingerprint, operationId: crypto.randomUUID(),
          plan: { ...plan, internal: plan.internal === true },
          draft: { notes, status: newStatus, internalNote }
        })
        setPendingIntent(intent)
        sentOperationId = intent.operationId
        result = await window.api.admin.addSupportTicketMessage(current.id, {
          lodge_id: current.lodge_id,
          body: plan.body,
          status: plan.internal ? null : (plan.status || null),
          visibility: plan.internal ? 'internal' : 'customer',
          operation_id: intent.operationId,
          metadata: { source: 'command_central_support_tickets', intent: plan.kind }
        })
      } else {
        result = await window.api.admin.updateSupportTicket(current.id, { status: plan.status })
      }
      if (!mutationFence.current.isCurrent(request)) return
      if (result?.success === false) throw new Error(result.error || 'Could not save ticket update')
      if (plan.mode === 'message') {
        const saved = readPendingSupportIntent(window.localStorage, pendingKey(current))
        if (saved?.operationId === sentOperationId) {
          window.localStorage.removeItem(pendingKey(current))
        }
      }
      setPendingIntent(null)
      clearDraft(current)
      setDetail(null); load()
    } catch (error) {
      if (!mutationFence.current.isCurrent(request)) return
      // Draft, status choice and operation ID all stay retained for a safe
      // retry of the identical intent; nothing was silently downgraded.
      setSaveError((/** @type {Error|null|undefined} */ (error))?.message || 'Could not save ticket update')
    } finally {
      if (mutationFence.current.isCurrent(request)) setSaving(false)
    }
  }

  // CC10: archive/restore are audited status transitions with an explicit
  // reason — never deletes, and never via the status dropdown.
  const transitionArchive = async (/** @type {'archive'|'restore'} */ mode) => {
    const current = /** @type {SupportTicketExpectedView|null} */ (detail)
    if (!current || saving || pendingIntent || lifecycleBlocked) return
    const reason = pendingLifecycle?.reason || archiveReason.trim()
    if (reason.length < 8 || reason.length > 500 || (!pendingLifecycle && !current.updated_at)) {
      setSaveError('A current case revision and a reason of 8 to 500 characters are required. Refresh the case before reviewing.')
      return
    }
    if (typeof window.api.admin.applyCommandCentralSupportCase !== 'function') {
      setSaveError('Archive/restore is unavailable in this window. Restart the desktop app and retry — nothing was changed.')
      return
    }
    setSaving(true)
    setSaveError('')
    const request = mutationFence.current.begin()
    try {
      if (readPendingSupportIntent(window.localStorage, pendingKey(current))) {
        throw new Error('Resolve the unconfirmed reply before changing this case.')
      }
      const stored = readSupportLifecycleIntent(window.localStorage, lifecycleKey(current), current.lodge_id, current.id)
      if (stored?.operationId !== pendingLifecycle?.operationId) throw new Error('The saved case transition changed. Close and reopen this case before continuing.')
      if (stored && stored.action !== mode) throw new Error('Retry the original case transition first.')
      const intent = saveSupportLifecycleIntent(window.localStorage, lifecycleKey(current), stored || {
        operationId: crypto.randomUUID(), lodgeId: current.lodge_id, ticketId: current.id,
        expectedUpdatedAt: String(current.updated_at), action: mode, reason
      })
      setPendingLifecycle(intent)
      const result = /** @type {{success?:boolean,code?:string,error?:string,operation_id?:string,id?:string,lodge_id?:string,status?:string}} */ (await window.api.admin.applyCommandCentralSupportCase(intent))
      if (!mutationFence.current.isCurrent(request)) return
      if (result?.success === false && result.code === 'CASE_CHANGED') {
        clearSupportLifecycleIntent(window.localStorage, lifecycleKey(current), intent)
        setPendingLifecycle(null); setDetail(null); load()
        toast.error('This case changed. Review the refreshed case before trying again.')
        return
      }
      if (result?.success !== true || result.operation_id !== intent.operationId || result.id !== current.id
        || result.lodge_id !== current.lodge_id || result.status !== (mode === 'archive' ? 'archived' : 'open')) {
        throw new Error(result?.error || 'The case transition outcome is unknown. Retry the original operation.')
      }
      clearSupportLifecycleIntent(window.localStorage, lifecycleKey(current), intent)
      setPendingLifecycle(null)
      // Unsubmitted replies remain available when the case is reopened.
      setDetail(null); load()
    } catch (error) {
      if (!mutationFence.current.isCurrent(request)) return
      setSaveError((/** @type {Error|null|undefined} */ (error))?.message || `Could not ${mode} this case`)
    } finally {
      if (mutationFence.current.isCurrent(request)) setSaving(false)
    }
  }

  const filtered = tickets.filter((/** @type {SupportTicketExpectedView} */ t) => {
    if (filter.status && t.status !== filter.status) return false
    if (filter.priority && t.priority !== filter.priority) return false
    if (filter.q && !t.title.toLowerCase().includes(filter.q.toLowerCase()) && !(t.lodge_name || '').toLowerCase().includes(filter.q.toLowerCase())) return false
    return true
  })

  const openCount = tickets.filter(t => isOpenTicketStatus(t.status)).length

  const { sorted: sortedTickets, sortKey: ticketSortKey, sortDir: ticketSortDir, toggleSort: toggleTicketSort } = useTableSort(filtered, 'created_at', 'desc')

  const { page: ticketPage, setPage: setTicketPage, totalPages: ticketTotalPages, paginated: paginatedTickets } = usePagination(sortedTickets)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <p className="text-gray-400 text-sm">Support tickets from lodges</p>
          {openCount > 0 && <span className="bg-orange-500 text-white text-xs font-bold px-2 py-0.5 rounded-full">{openCount} open</span>}
        </div>
        <div className="flex items-center gap-2">
          <input className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500 w-48" placeholder="Search…" value={filter.q} onChange={e => setFilter({ ...filter, q: e.target.value })} />
          <select className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none" value={filter.status} onChange={e => setFilter({ ...filter, status: e.target.value })}>
            <option value="">All Status</option>
            {['open', 'acknowledged', 'in_progress', 'resolved', 'closed', 'archived'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <select className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none" value={filter.priority} onChange={e => setFilter({ ...filter, priority: e.target.value })}>
            <option value="">All Priority</option>
            {['Low', 'Normal', 'High', 'Urgent'].map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <button
            onClick={async () => {
              const { exportAdminExcel } = await import('../utils/adminExport.js')
              const cols = [
                { key: 'lodge_name', header: 'Lodge' },
                { key: 'title', header: 'Title' },
                { key: 'category', header: 'Category' },
                { key: 'priority', header: 'Priority' },
                { key: 'status', header: 'Status' },
                { key: 'created_at', header: 'Created' }
              ]
              await exportAdminExcel('Support Tickets', filtered, { columns: cols })
            }}
            className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
          >
            Excel
          </button>
          <button
            onClick={async () => {
              const { exportAdminPdf } = await import('../utils/adminExport.js')
              const cols = [
                { key: 'lodge_name', header: 'Lodge' },
                { key: 'title', header: 'Title' },
                { key: 'category', header: 'Category' },
                { key: 'priority', header: 'Priority' },
                { key: 'status', header: 'Status' },
                { key: 'created_at', header: 'Created' }
              ]
              await exportAdminPdf('Support Tickets', filtered, { columns: cols })
            }}
            className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
          >
            PDF
          </button>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs text-amber-200">Support inbox unavailable · {loadError}</p>
          <button onClick={load} className="text-xs text-amber-100 underline">Retry</button>
        </div>
      )}

      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loadError ? (
          <div className="px-6 py-16 text-center text-amber-400"><LifeBuoy size={32} className="mx-auto mb-3 opacity-40" /><p>Support tickets could not be verified.</p></div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-gray-500"><LifeBuoy size={32} className="mx-auto mb-3 opacity-40" /><p>No tickets found.</p></div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-gray-900 text-gray-400 text-xs uppercase">
              <tr>
                <SortableHeader label="Lodge" sortKey="lodge_name" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <SortableHeader label="Title" sortKey="title" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <SortableHeader label="Category" sortKey="category" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <SortableHeader label="Priority" sortKey="priority" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <SortableHeader label="Status" sortKey="status" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <SortableHeader label="Created" sortKey="created_at" currentSortKey={ticketSortKey} currentSortDir={ticketSortDir} onToggle={toggleTicketSort} />
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {paginatedTickets.map(t => (
                <tr key={t.id} className="hover:bg-gray-700 transition-colors cursor-pointer" onClick={() => openDetail(t)}>
                  <td className="px-4 py-3 text-xs">
                    <button onClick={(e) => { e.stopPropagation(); const c = companies.find(co => co.lodge_id === t.lodge_id); if (c && onOpenCompany) onOpenCompany(c) }} className="text-purple-400 hover:text-purple-300 hover:underline truncate max-w-[120px] block">{t.lodge_name || t.lodge_id?.slice(0, 8)}</button>
                  </td>
                  <td className="px-4 py-3">
                    <p className="font-medium text-white">{t.title}</p>
                    {t.category === 'Upgrade Request' && (() => {
                      const parsed = parseUpgradeRequest(t.description)
                      return parsed.requestedPlan ? (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          <span className="rounded-full bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-300">
                            {parsed.requestedPlan}
                          </span>
                          {parsed.blockedFeature && (
                            <span className="rounded-full bg-gray-700 px-2 py-0.5 text-[10px] font-semibold text-gray-300">
                              {parsed.blockedFeature}
                            </span>
                          )}
                        </div>
                      ) : null
                    })()}
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-400">{t.category}</td>
                  <td className={`px-4 py-3 text-xs font-semibold ${/** @type {SupportTicketLookupView} */ (PRIORITY_COLOR)[/** @type {string} */ (t.priority)] || 'text-gray-400'}`}>{t.priority}</td>
                  <td className="px-4 py-3">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${/** @type {SupportTicketLookupView} */ (STATUS_COLOR)[/** @type {string} */ (t.status)] || 'bg-gray-500/20 text-gray-400'}`}>{t.status}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-500">{timeAgo(t.created_at)}</td>
                  {/* CC10: no archive action exists for tickets (only permanent
                      deletion, whose policy is marked for explicit review), so
                      the old trash button is removed rather than wired to delete. */}
                  <td className="px-4 py-3 text-center">
                    <button onClick={() => openDetail(t)} className="text-xs text-purple-300 hover:text-purple-200 hover:underline">Open</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pagination page={ticketPage} totalPages={ticketTotalPages} onPageChange={setTicketPage} />
      </div>

      {detail && (
        <Modal title={detail.title} onClose={() => { if (!saving) setDetail(null) }} wide>
          {(() => {
            const upgrade = detail.category === 'Upgrade Request' ? parseUpgradeRequest(detail.description) : null
            return (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="bg-gray-700 text-gray-300 px-2 py-1 rounded">{detail.category}</span>
                  <span className={`px-2 py-1 rounded font-semibold ${/** @type {SupportTicketLookupView} */ (PRIORITY_COLOR)[/** @type {string} */ (detail.priority)]}`}>{detail.priority} priority</span>
                  <span className={`px-2 py-1 rounded ${/** @type {SupportTicketLookupView} */ (STATUS_COLOR)[/** @type {string} */ (detail.status)]}`}>{detail.status}</span>
                </div>
                {upgrade && (upgrade.requestedPlan || upgrade.businessNeed || upgrade.blockedFeature) && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    {upgrade.requestedPlan && (
                      <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-3">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-purple-300">Requested Plan</p>
                        <p className="mt-2 text-sm font-semibold text-white">{upgrade.requestedPlan}</p>
                        {upgrade.currentPlan && <p className="mt-1 text-xs text-purple-200/75">Current: {upgrade.currentPlan}</p>}
                      </div>
                    )}
                    {upgrade.blockedFeature && (
                      <div className="rounded-xl border border-gray-700 bg-gray-800 p-3">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-400">Blocked Feature</p>
                        <p className="mt-2 text-sm font-semibold text-white">{upgrade.blockedFeature}</p>
                      </div>
                    )}
                    {upgrade.businessNeed && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 sm:col-span-1">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-300">Business Need</p>
                        <p className="mt-2 text-sm text-emerald-100">{upgrade.businessNeed}</p>
                      </div>
                    )}
                  </div>
                )}
                <div className="rounded-xl border border-gray-700 bg-gray-900 p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-500">Inbox Conversation</p>
                      <p className="mt-1 text-xs text-gray-400">Lodge: {detail.lodge_name || detail.lodge_id}</p>
                    </div>
                    <span className="rounded-full bg-gray-800 px-2.5 py-1 text-[11px] font-semibold text-gray-300">
                      {normalizeSupportMessages(detail).length} message{normalizeSupportMessages(detail).length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                    {/** @type {SupportTicketMessageExpectedView[]} */ (normalizeSupportMessages(detail)).map((message) => {
                      const isManager = supportMessageSide(message) === 'manager'
                      return (
                        <div key={message.id} className={`flex ${isManager ? 'justify-start' : 'justify-end'}`}>
                          <div className={`max-w-[84%] rounded-2xl px-4 py-3 ${
                            isManager
                              ? 'rounded-bl-md border border-gray-700 bg-gray-800 text-gray-100'
                              : 'rounded-br-md bg-emerald-700 text-white'
                          }`}>
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${isManager ? 'text-gray-400' : 'text-emerald-100'}`}>
                                  {supportSenderName(message)}
                                </p>
                                {supportSenderMeta(message) && (
                                  <p className={`mt-0.5 text-[11px] ${isManager ? 'text-gray-500' : 'text-emerald-100/75'}`}>
                                    {supportSenderMeta(message)}
                                  </p>
                                )}
                              </div>
                              <span className={`shrink-0 text-[11px] ${isManager ? 'text-gray-500' : 'text-emerald-100/75'}`}>
                                {timeAgo(message.created_at)}
                              </span>
                            </div>
                            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{message.body}</p>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
                {upgrade && (upgrade.requestedOutcome || upgrade.commercialValue) && (
                  <div className="rounded-xl border border-gray-700 bg-gray-900 p-4 space-y-3">
                    {upgrade.requestedOutcome && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-500">Requested Outcome</p>
                        <p className="mt-1 text-sm text-gray-200">{upgrade.requestedOutcome}</p>
                      </div>
                    )}
                    {upgrade.commercialValue && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-500">Commercial Value</p>
                        <p className="mt-1 text-sm text-gray-200">{upgrade.commercialValue}</p>
                      </div>
                    )}
                  </div>
                )}
                <Field label="Update Status">
                  <select className={inp} disabled={!!pendingIntent || !!pendingLifecycle || lifecycleBlocked} value={newStatus} onChange={e => { setNewStatus(e.target.value); rememberDraft(notes, e.target.value, internalNote) }}>
                    {['open', 'acknowledged', 'in_progress', 'resolved', 'closed'].map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input type="checkbox" disabled={!!pendingIntent || !!pendingLifecycle || lifecycleBlocked} checked={internalNote} onChange={e => { setInternalNote(e.target.checked); rememberDraft(notes, newStatus, e.target.checked) }} />
                  Internal note only — never shown to the customer
                </label>
                <Field label="Reply">
                  <textarea className={`${inp} h-24 resize-none`} disabled={!!pendingIntent || !!pendingLifecycle || lifecycleBlocked} value={notes} onChange={e => { setNotes(e.target.value); rememberDraft(e.target.value, newStatus, internalNote) }} placeholder="Write the next reply in this inbox conversation…" />
                </Field>
                {pendingIntent && <p className="text-xs text-amber-300">This reply has an unconfirmed outcome. Retry the original reply to resolve it safely.</p>}
                <p className="text-[11px] text-gray-500">
                  {savePlan?.kind === 'internal_note' ? 'This saves an internal note only — the customer thread and status are unchanged.' : savePlan?.kind === 'reopen' ? 'This reply reopens the case and returns it to live work.' : savePlan?.kind === 'reply' ? 'This sends one reply together with the status above.' : savePlan?.kind === 'status' ? 'Status change only — no reply will be sent.' : 'Write a reply or change the status to save. Your draft is kept if saving fails.'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input className={`${inp} flex-1 min-w-[220px]`} maxLength={500} disabled={!!pendingLifecycle || lifecycleBlocked} value={archiveReason} onChange={e => setArchiveReason(e.target.value)} placeholder={detail.status === 'archived' ? 'Restore reason (8+ characters)' : 'Archive reason (8+ characters)'} />
                  {(pendingLifecycle?.action || (detail.status === 'archived' ? 'restore' : 'archive')) === 'restore'
                    ? <button type="button" onClick={() => void transitionArchive('restore')} disabled={saving || !!pendingIntent || lifecycleBlocked} className={`${btn('ghost')} px-3 py-2 rounded-lg text-sm disabled:opacity-60`}>{pendingLifecycle ? 'Retry original restore' : 'Restore case'}</button>
                    : <button type="button" onClick={() => void transitionArchive('archive')} disabled={saving || !!pendingIntent || lifecycleBlocked} className={`${btn('ghost')} px-3 py-2 rounded-lg text-sm disabled:opacity-60`}>{pendingLifecycle ? 'Retry original archive' : 'Archive case'}</button>}
                </div>
                {saveError && (
                  <ErrorNotice className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                    {saveError}
                  </ErrorNotice>
                )}
                <div className="flex gap-3">
                  <button onClick={() => setDetail(null)} disabled={saving} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
                  <button onClick={updateTicket} disabled={saving || !!pendingLifecycle || lifecycleBlocked} className={`flex-1 ${btn()} py-2 rounded-lg text-sm font-medium disabled:opacity-60`}>{saving ? 'Saving...' : savePlan?.kind === 'reopen' ? 'Reopen & Send Reply' : savePlan?.kind === 'internal_note' ? 'Save Internal Note' : savePlan?.kind === 'status' ? 'Save Status' : 'Send Reply'}</button>
                </div>
              </div>
            )
          })()}
        </Modal>
      )}
      {/* CC10: the ticket delete dialog is removed with the trash action.
        Its open condition compared a boolean to the string 'ticket'. */}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Activity Log
// ════════════════════════════════════════════════════════════════════
function ActivityLog({ companies, onOpenCompany }) {
  const [logs, setLogs] = useState(/** @type {AdminAuditLogExpectedView[]} */ ([]))
  const [summary, setSummary] = useState(/** @type {AdminAuditSummaryExpectedView[]} */ ([]))
  const [filter, setFilter] = useState({ lodge_id: '', start: '', end: '' })
  const [limit, setLimit] = useState(200)
  const [logSearch, setLogSearch] = useState('')
  const [logPage, setLogPage] = useState(1)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(false)
  // CC23 export scope: explicit Current selection vs All matching (fetched
  // with the same canonical filters), previewed with exact counts below.
  const [exportScope, setExportScope] = useState('current')
  const [allMatching, setAllMatching] = useState(null)
  const [allMatchingLoading, setAllMatchingLoading] = useState(false)

  // One canonical filter set drives list, summary decision and export.
  // Backend gaps (documented, bounded): get_command_central_audit_log has no
  // search/product parameter and orders by created_at only; the summary RPC
  // accepts only start/end. Search therefore runs over the fetched set
  // BEFORE paging, ordering is stabilised client-side by (created_at, id),
  // and the summary is hidden for views it cannot represent.
  const canonical = useMemo(
    () => buildCanonicalActivityFilters({ lodgeId: filter.lodge_id, start: filter.start, end: filter.end, search: logSearch }),
    [filter, logSearch]
  )

  useEffect(() => { setLogPage(1); setAllMatching(null) }, [filter, logSearch])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    const calls = [window.api.admin.getActivityLogs({ lodge_id: canonical.lodge_id, start: canonical.start, end: canonical.end, limit, offset: 0 })]
    if (canonical.summarySupported) calls.push(window.api.admin.getAuditSummary({ start: canonical.start, end: canonical.end }))
    const results = await Promise.allSettled(calls)
    const errors = []
    if (results[0].status === 'fulfilled') setLogs(Array.isArray(results[0].value) ? results[0].value : [])
    else { errors.push(`entries: ${results[0].reason?.message || 'unavailable'}`); setLogs([]) }
    if (canonical.summarySupported) {
      if (results[1]?.status === 'fulfilled') setSummary(Array.isArray(results[1].value) ? results[1].value : [])
      else { errors.push(`summary: ${results[1]?.reason?.message || 'unavailable'}`); setSummary([]) }
    } else setSummary([])
    setLoadError(errors.length > 0 ? `Authoritative audit data is unavailable (${errors.join('; ')}).` : '')
    setLoading(false)
  }, [canonical, limit])

  useEffect(() => { load() }, [load])

  // Fetch every row matching the canonical filters (offset pages, same
  // server filters; search applied afterwards) for the All-matching export.
  const fetchAllMatching = useCallback(async () => {
    setAllMatchingLoading(true)
    try {
      const collected = []
      const pageSize = 200
      for (let offset = 0; offset < 5000; offset += pageSize) {
        const pageRows = await window.api.admin.getActivityLogs({ lodge_id: canonical.lodge_id, start: canonical.start, end: canonical.end, limit: pageSize, offset })
        if (!Array.isArray(pageRows)) throw new Error('audit export read returned an unexpected shape')
        collected.push(...pageRows)
        if (pageRows.length < pageSize) break
      }
      const { filtered } = filterAndPageActivityLogs(collected, { search: canonical.search, page: 1, pageSize: 1 })
      setAllMatching(filtered)
    } catch (e) {
      setLoadError(`All-matching export rows could not be verified (${e?.message || 'unavailable'}).`)
      setAllMatching(null)
    }
    setAllMatchingLoading(false)
  }, [canonical])

  useEffect(() => { if (exportScope === 'all' && !allMatching && !allMatchingLoading) fetchAllMatching() }, [exportScope, allMatching, allMatchingLoading, fetchAllMatching])

  // Search BEFORE paging over the full fetched set, stable (time,id) order.
  const { rows: paginatedLogs, filtered: filteredLogsAll, page: safeLogPage, totalPages: logTotalPages, total: filteredLogTotal } =
    filterAndPageActivityLogs(logs, { search: canonical.search, page: logPage, pageSize: 25 })
  const filteredLogs = paginatedLogs

  const exportPreview = previewActivityExport({
    mode: exportScope,
    currentCount: filteredLogsAll.length,
    matchingCount: allMatching ? allMatching.length : null,
    filters: canonical
  })
  const exportRowsFor = (cols) => {
    const source = exportScope === 'all' ? (allMatching || []) : filteredLogsAll
    return source.map((row) => {
      const out = {}
      for (const col of cols) {
        out[col.key] = col.key === 'details'
          ? escapeSpreadsheetCell(typeof row.details === 'string' ? row.details : JSON.stringify(row.details ?? ''))
          : escapeSpreadsheetCell(row[col.key] ?? '')
      }
      return out
    })
  }

  return (
    <div className="space-y-4">
      {/* Audit summary cards — hidden for filtered views the summary RPC
          cannot represent (company/search/product); see canonical note. */}
      {!canonical.summarySupported && (
        <p className="text-[11px] text-gray-500">Audit summary hidden for this filtered view: the summary source accepts dates only, so it cannot represent the company/search filter. Clear the filters to see it.</p>
      )}
      {summary.length > 0 && (
        <div className="bg-gray-800 rounded-xl p-4">
          <p className="text-xs text-gray-400 uppercase tracking-wider mb-3 font-semibold">Audit Summary</p>
          <div className="flex flex-wrap gap-2">
            {summary.map(s => (
              <div key={s.action} className="flex items-center gap-2 bg-gray-700 rounded-lg px-3 py-2">
                <span className="text-base">{ACTION_ICON[s.action] || '📌'}</span>
                <div>
                  <p className="text-sm text-gray-200">{s.action.replace(/_/g, ' ')}</p>
                  <p className="text-[10px] text-gray-500">{s.count}× &middot; last {timeAgo(s.last_at)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <select
          className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none"
          value={filter.lodge_id}
          onChange={e => setFilter({ ...filter, lodge_id: e.target.value })}
        >
          <option value="">All Lodges</option>
          {companies.map(c => <option key={c.lodge_id} value={c.lodge_id}>{c.lodge_name || c.lodge_id?.slice(0, 8)}</option>)}
        </select>
        <input type="date" className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none" value={filter.start} onChange={e => setFilter({ ...filter, start: e.target.value })} />
        <span className="text-gray-600 text-sm">to</span>
        <input type="date" className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none" value={filter.end} onChange={e => setFilter({ ...filter, end: e.target.value })} />
        <button onClick={() => { setFilter({ lodge_id: '', start: '', end: '' }); setLogSearch('') }} className="text-xs text-gray-500 hover:text-gray-300">Reset</button>
        <select
          aria-label="Export scope"
          className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-gray-300 focus:outline-none"
          value={exportScope}
          onChange={e => setExportScope(e.target.value)}
        >
          <option value="current">Current selection</option>
          <option value="all">All matching</option>
        </select>
        <span className="text-[11px] text-gray-500">
          {exportPreview.label}: {exportScope === 'all' && allMatchingLoading ? 'loading…' : (exportPreview.count ?? '—')} rows · {exportPreview.description}
        </span>
        <button
          onClick={async () => {
            const { exportAdminExcel } = await import('../utils/adminExport.js')
            const cols = [
              { key: 'created_at', header: 'Time' },
              { key: 'action', header: 'Action' },
              { key: 'actor_email', header: 'Actor' },
              { key: 'entity_type', header: 'Entity Type' },
              { key: 'entity_id', header: 'Entity ID' },
              { key: 'lodge_name', header: 'Lodge' },
              { key: 'lodge_id', header: 'Lodge ID' },
              { key: 'details', header: 'Details' }
            ]
            await exportAdminExcel('Admin Audit Log', exportRowsFor(cols), { columns: cols })
          }}
          disabled={exportScope === 'all' && (!allMatching || allMatchingLoading)}
          className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-50"
        >
          Excel
        </button>
        <button
          onClick={async () => {
            const { exportAdminPdf } = await import('../utils/adminExport.js')
            const cols = [
              { key: 'created_at', header: 'Time' },
              { key: 'action', header: 'Action' },
              { key: 'actor_email', header: 'Actor' },
              { key: 'entity_type', header: 'Entity Type' },
              { key: 'lodge_name', header: 'Lodge' },
              { key: 'details', header: 'Details' }
            ]
            await exportAdminPdf('Admin Audit Log', exportRowsFor(cols), { columns: cols })
          }}
          disabled={exportScope === 'all' && (!allMatching || allMatchingLoading)}
          className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-50"
        >
          PDF
        </button>
      </div>

      <div className="relative max-w-xs">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
        <input
          type="text"
          value={logSearch}
          onChange={e => setLogSearch(e.target.value)}
          placeholder="Search actions, actors..."
          className="w-full bg-gray-800 border border-gray-700 rounded-lg pl-8 pr-3 py-1.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
        />
      </div>

      {loadError && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs text-amber-200">{loadError}</p>
          <button onClick={load} disabled={loading} className="text-xs text-amber-100 underline disabled:opacity-50">Retry</button>
        </div>
      )}

      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="px-6 py-16 text-center text-gray-500">Loading authoritative audit data…</div>
        ) : loadError ? (
          <div className="px-6 py-16 text-center text-amber-400"><Activity size={32} className="mx-auto mb-3 opacity-40" /><p>Audit history could not be verified.</p></div>
        ) : logs.length === 0 ? (
          <div className="px-6 py-16 text-center text-gray-500"><Activity size={32} className="mx-auto mb-3 opacity-40" /><p>No audit entries yet.</p></div>
        ) : (
          <div className="divide-y divide-gray-700">
            {filteredLogs.map(log => (
              <div key={log.id} className="flex items-start gap-3 px-5 py-3">
                <span className="text-base mt-0.5">{ACTION_ICON[log.action] || '📌'}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-gray-200">{log.action.replace(/_/g, ' ')}</p>
                    <p className="text-xs text-gray-500 shrink-0 ml-3">{timeAgo(log.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <button onClick={() => { const c = companies.find(co => co.lodge_id === log.lodge_id); if (c && onOpenCompany) onOpenCompany(c) }} className="text-xs text-purple-400 hover:text-purple-300 hover:underline">{log.lodge_name || log.lodge_id?.slice(0, 16)}</button>
                    {log.actor_email && (
                      <span className="text-[10px] text-purple-400 bg-purple-500/10 px-1.5 py-0.5 rounded">by {log.actor_email}</span>
                    )}
                    {log.entity_type && (
                      <span className="text-[10px] text-blue-400 bg-blue-500/10 px-1.5 py-0.5 rounded">{log.entity_type}{log.entity_id ? `#${log.entity_id?.slice(0, 8)}` : ''}</span>
                    )}
                  </div>
                  {log.details && Object.keys(log.details).length > 0 && (
                    <p className="text-xs text-gray-600 font-mono mt-0.5">{JSON.stringify(log.details).slice(0, 120)}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {logs.length > 0 && filteredLogs.length === 0 && !loading && (
          <div className="px-6 py-10 text-center text-gray-500 text-sm">No entries match the current search in the loaded set. Clear the search or load more rows.</div>
        )}
      </div>

      {!loading && logs.length > 0 && (
        <div className="flex items-center justify-between flex-wrap gap-2">
          <p className="text-[11px] text-gray-500">
            Showing {filteredLogs.length ? (safeLogPage - 1) * 25 + 1 : 0}–{(safeLogPage - 1) * 25 + filteredLogs.length} of {filteredLogTotal} matching (loaded {logs.length})
          </p>
          {logs.length >= limit && limit < 1000 && (
            <button onClick={() => setLimit((n) => Math.min(1000, n + 200))} disabled={loading} className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors disabled:opacity-50">
              Load more rows
            </button>
          )}
        </div>
      )}
      <Pagination page={safeLogPage} totalPages={logTotalPages} onPageChange={setLogPage} />
    </div>
  )
}


// ════════════════════════════════════════════════════════════════════
// SECTION: Email / Notification Settings
// ════════════════════════════════════════════════════════════════════
const EMPTY_CONFIG = { host: '', port: '587', user: '', pass: '', from: '', to: '', allow_insecure_tls: false }

function EmailSettings() {
  const [config, setConfig] = useState(EMPTY_CONFIG)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [status, setStatus] = useState(null) // { ok: bool, msg: string }
  // CC17 explicit secret states. The read path never returns a credential
  // ('' or the unchanged sentinel only); save/test carry the chosen state.
  const [secretState, setSecretState] = useState(/** @type {'unchanged'|'unset'|'replace'|'clear'} */ ('unset'))
  const [hadSavedPassword, setHadSavedPassword] = useState(false)

  const loadConfig = useCallback(async () => {
    setLoadError('')
    try {
      const c = await window.api.email.getConfig('central')
      if (c) {
        const loadedState = resolveEmailSecretStateOnLoad(c.pass)
        setHadSavedPassword(loadedState === 'unchanged')
        setSecretState(loadedState)
        setConfig({ ...EMPTY_CONFIG, ...c, pass: c.pass || '' })
      } else {
        setHadSavedPassword(false)
        setSecretState('unset')
      }
    } catch (e) {
      // A failed read is explicit — never a silent empty form that looks saved.
      setLoadError(e?.message || 'Email configuration could not be loaded.')
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => { loadConfig() }, [loadConfig])

  const inp = 'w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-purple-500'
  const set = (k, v) => setConfig(prev => ({ ...prev, [k]: v }))

  /** Effective state for the payload: a first password typed from unset is a replace. */
  const effectiveSecretState = () => secretState === 'unset' ? (config.pass ? 'replace' : 'clear') : secretState

  const save = async () => {
    setSaving(true); setStatus(null)
    const built = buildEmailConfigPayload(config, /** @type {'unchanged'|'replace'|'clear'} */ (effectiveSecretState()))
    if (!built.ok) {
      setStatus({ ok: false, msg: built.errors.join(' ') })
      setSaving(false)
      return
    }
    try {
      const r = await window.api.email.saveConfig(built.payload, 'central')
      if (r?.success) {
        if (built.secretState === 'replace') { setSecretState('unchanged'); setHadSavedPassword(true); set('pass', '********') }
        if (built.secretState === 'clear') { setSecretState('unset'); setHadSavedPassword(false); set('pass', '') }
        setStatus({ ok: true, msg: 'Settings saved!' })
      } else {
        setStatus({ ok: false, msg: r?.error || 'Save failed.' })
      }
    } catch (e) {
      setStatus({ ok: false, msg: e?.message || 'Save failed.' })
    }
    setSaving(false)
  }

  const test = async () => {
    setTesting(true); setStatus(null)
    const built = buildEmailConfigPayload(config, /** @type {'unchanged'|'replace'|'clear'} */ (effectiveSecretState()))
    if (!built.ok) {
      setStatus({ ok: false, msg: built.errors.join(' ') })
      setTesting(false)
      return
    }
    try {
      const r = await window.api.email.test(built.payload, 'central')
      setStatus(r?.success
        ? { ok: true, msg: `Test email sent to ${config.to || 'the configured recipient'}! Check that inbox.` }
        : { ok: false, msg: r?.error || 'Test failed. Check your SMTP settings.' })
    } catch (e) {
      setStatus({ ok: false, msg: e?.message || 'Test failed. Check your SMTP settings.' })
    }
    setTesting(false)
  }

  if (!loaded) return <div className="text-gray-400 text-sm p-4">Loading…</div>

  return (
    <div className="max-w-lg">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-9 h-9 rounded-xl bg-purple-700 flex items-center justify-center">
          <Mail size={18} />
        </div>
        <div>
          <h2 className="text-lg font-bold text-white">Email Notifications</h2>
          <p className="text-xs text-gray-400">Receive alerts for support tickets & upgrade requests</p>
        </div>
      </div>

      <div className="mb-4 rounded-xl border border-blue-700/30 bg-blue-900/20 px-4 py-3">
        <p className="text-xs text-blue-200 font-semibold mb-1">Scope for this screen</p>
        <p className="text-xs text-gray-400">
          These are Command Central&apos;s own email settings, stored separately from this installation&apos;s lodge email
          settings: host or credential changes here affect central license/invoice sending only, never lodge sending
          from this PC. Until the first central save, an as-yet-unconfigured central store reads the legacy shared
          settings. Saved passwords are never returned to this screen.
        </p>
      </div>

      {loadError && (
        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3" role="alert">
          <p className="text-xs text-amber-200">Configuration could not be loaded · {loadError}</p>
          <button onClick={loadConfig} className="text-xs text-amber-100 underline shrink-0">Retry</button>
        </div>
      )}

      <div className="bg-gray-800/60 border border-gray-700 rounded-2xl p-5 space-y-4">
        {/* SMTP Server */}
        <div>
          <p className="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3">SMTP Server</p>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="text-xs text-gray-400 block mb-1">Host</label>
              <input className={inp} placeholder="smtp.gmail.com" value={config.host} onChange={e => set('host', e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1">Port</label>
              <input className={inp} placeholder="587" value={config.port} onChange={e => set('port', e.target.value)} />
            </div>
          </div>
          <label className="mt-3 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-3 text-sm text-amber-100">
            <input
              type="checkbox"
              className="mt-1"
              checked={config.allow_insecure_tls === true}
              onChange={e => set('allow_insecure_tls', e.target.checked)}
            />
            <span>
              <span className="block font-semibold text-amber-200">Allow insecure TLS certificate</span>
              <span className="block text-xs text-amber-100/80">
                Leave this off unless your mail server uses a self-signed or otherwise invalid certificate.
              </span>
            </span>
          </label>
        </div>

        {/* Auth */}
        <div>
          <p className="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3">Authentication</p>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-gray-400 block mb-1">Email / Username</label>
              <input className={inp} placeholder="you@gmail.com" value={config.user} onChange={e => set('user', e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1">Password / App Password</label>
              <div className="relative">
                <input
                  className={`${inp} pr-9`}
                  type={showPass ? 'text' : 'password'}
                  placeholder="App password or SMTP password"
                  value={secretState === 'clear' ? '' : config.pass}
                  disabled={secretState === 'unchanged' || secretState === 'clear'}
                  readOnly={secretState === 'unchanged' || secretState === 'clear'}
                  onChange={e => set('pass', e.target.value)}
                />
                {secretState !== 'unchanged' && secretState !== 'clear' && (
                  <button
                    type="button"
                    onClick={() => setShowPass(p => !p)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                    aria-label={showPass ? 'Hide password' : 'Show password'}
                  >
                    {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                )}
              </div>
              {secretState === 'unchanged' && (
                <div className="mt-2 space-y-2">
                  <p className="text-xs text-gray-400">A password is saved on this computer. Its value is never shown here, and saving keeps it unchanged.</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => { setSecretState('replace'); set('pass', '') }}
                      className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors">Replace password</button>
                    <button type="button" onClick={() => setSecretState('clear')}
                      className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-red-300 hover:bg-gray-600 transition-colors">Clear saved password</button>
                  </div>
                </div>
              )}
              {secretState === 'replace' && (
                <div className="mt-2 space-y-2">
                  <p className="text-xs text-gray-400">Type the new password. It replaces the saved one only when you save.</p>
                  {hadSavedPassword && (
                    <button type="button" onClick={() => { setSecretState('unchanged'); set('pass', '********') }}
                      className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors">Keep saved password instead</button>
                  )}
                </div>
              )}
              {secretState === 'clear' && (
                <div className="mt-2 space-y-2">
                  <p className="text-xs text-amber-300">The saved password will be cleared when you save. Until then nothing has changed.</p>
                  <button type="button" onClick={() => { setSecretState(hadSavedPassword ? 'unchanged' : 'unset'); set('pass', hadSavedPassword ? '********' : '') }}
                    className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600 transition-colors">Undo clear</button>
                </div>
              )}
              {secretState === 'unset' && (
                <p className="text-xs text-gray-500 mt-1">No password is saved yet. Enter one to save it, or leave blank.</p>
              )}
              <p className="text-xs text-gray-500 mt-1">For Gmail, use a 16-character App Password (not your account password).</p>
            </div>
          </div>
        </div>

        {/* From / To */}
        <div>
          <p className="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3">Routing</p>
          <div className="space-y-3">
            <div>
              <label className="text-xs text-gray-400 block mb-1">From Name / Address</label>
              <input className={inp} placeholder='"Tsa Bonno Command Central" <you@gmail.com>' value={config.from} onChange={e => set('from', e.target.value)} />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1">Send Notifications To</label>
              <input className={inp} placeholder="admin@youremail.com" value={config.to} onChange={e => set('to', e.target.value)} />
            </div>
          </div>
        </div>

        {/* Status */}
        {status && (
          <div className={`flex items-center gap-2 text-sm px-3 py-2 rounded-lg ${status.ok ? 'bg-green-900/40 text-green-300' : 'bg-red-900/40 text-red-300'
            }`}>
            {status.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
            {status.msg}
          </div>
        )}

        {/* Actions */}
        <div className="flex gap-3 pt-1">
          <button
            onClick={save}
            disabled={saving}
            className="flex-1 bg-purple-600 hover:bg-purple-500 text-white py-2 rounded-lg text-sm font-medium disabled:opacity-60 transition-colors"
          >
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
          <button
            onClick={test}
            disabled={testing}
            className="flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-60 transition-colors"
          >
            <Send size={14} />
            {testing ? 'Sending…' : 'Send Test Email'}
          </button>
        </div>
      </div>

      {/* Info card */}
      <div className="mt-4 bg-blue-900/20 border border-blue-700/30 rounded-xl p-4">
        <p className="text-xs text-blue-300 font-semibold mb-2">When will emails be sent?</p>
        <ul className="text-xs text-gray-400 space-y-1">
          <li>📩 Whenever a lodge submits a <strong className="text-gray-300">Help / Support ticket</strong></li>
          <li>🆙 Whenever a lodge requests an <strong className="text-gray-300">subscription upgrade</strong></li>
        </ul>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// SECTION: Bookkeeping
// ════════════════════════════════════════════════════════════════════
function InvoicePreview({ invoice, onClose, taxRate = DEFAULT_TAX_RATE }) {
  if (!invoice) return null

  const subtotal = Number(invoice.amount) || 0
  const taxAmount = subtotal * (taxRate / 100)
  const total = subtotal + taxAmount

  return (
    <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white text-gray-900 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden print:shadow-none print:rounded-none print:w-full print:max-w-none">
        {/* Header Controls */}
        <div className="bg-gray-100 px-6 py-3 flex justify-between items-center print:hidden">
          <div className="flex items-center gap-3">
            <button onClick={() => window.print()} className="flex items-center gap-2 bg-purple-600 text-white px-4 py-1.5 rounded-lg text-sm font-semibold hover:bg-purple-700 transition-colors">
              <Printer size={16} /> Print / Save PDF
            </button>
            <p className="text-xs text-gray-500">Press Esc or click X to close</p>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-gray-200 rounded-full transition-colors text-gray-600">
            <X size={20} />
          </button>
        </div>

        {/* Invoice Body */}
        <div className="p-8 md:p-12 space-y-8 print:p-0 print:space-y-6">
          <div className="flex justify-between items-start">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 bg-purple-600 rounded-xl flex items-center justify-center text-white font-black text-xl">B</div>
                <h1 className="text-2xl font-black tracking-tighter text-purple-900">TSA BONNO HOSPITALITYOS</h1>
              </div>
              <p className="text-xs text-gray-500 font-medium">Software License & Support Services</p>
            </div>
            <div className="text-right">
              <h2 className="text-3xl font-light text-gray-400 uppercase tracking-widest mb-1">INVOICE</h2>
              <p className="text-sm font-mono font-bold text-gray-800">#{invoice.invoice_number}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 text-sm">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-2">Billed To</p>
              <p className="font-bold text-gray-900 text-base">{invoice.lodge_name || invoice.lodge_id}</p>
              <p className="text-gray-600 mt-1 whitespace-pre-wrap">{invoice.description?.split('\n')[0]}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-2">Invoice Details</p>
              <div className="space-y-1">
                <div className="flex justify-between text-xs"><span className="text-gray-400">Date Issued:</span> <span className="font-semibold">{new Date(invoice.issued_date).toLocaleDateString('en-GB')}</span></div>
                <div className="flex justify-between text-xs"><span className="text-gray-400">Due Date:</span> <span className="font-semibold">{invoice.due_date ? new Date(invoice.due_date).toLocaleDateString('en-GB') : 'Upon Receipt'}</span></div>
                <div className="flex justify-between text-xs"><span className="text-gray-400">Status:</span> <span className={`font-bold uppercase tracking-tighter ${invoice.status === 'paid' ? 'text-green-600' : 'text-amber-600'}`}>{invoice.status}</span></div>
              </div>
            </div>
          </div>

          <div className="mt-10">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b-2 border-gray-900 text-left text-[10px] uppercase tracking-widest text-gray-500">
                  <th className="py-3 font-bold">Item Description</th>
                  <th className="py-3 text-right font-bold">Qty</th>
                  <th className="py-3 text-right font-bold">Price</th>
                  <th className="py-3 text-right font-bold">Total</th>
                </tr>
              </thead>
              <tbody className="text-sm">
                <tr className="border-b border-gray-100">
                  <td className="py-5">
                    <p className="font-bold text-gray-900">{normalizePlanName(invoice.package_name)} Subscription</p>
                    <p className="text-xs text-gray-500 mt-1">Tsa Bonno HospitalityOS Cloud License Fee</p>
                  </td>
                  <td className="py-5 text-right">1</td>
                  <td className="py-5 text-right">{invoice.currency} {subtotal.toFixed(2)}</td>
                  <td className="py-5 text-right font-bold">{invoice.currency} {subtotal.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="flex justify-end pt-6">
            <div className="w-64 space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Subtotal:</span>
                <span className="font-semibold text-gray-900">{invoice.currency} {subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Tax ({taxRate}%):</span>
                <span className="font-semibold text-gray-900">{invoice.currency} {taxAmount.toFixed(2)}</span>
              </div>
              <div className="flex justify-between pt-3 border-t-2 border-gray-900">
                <span className="font-black uppercase tracking-tighter text-gray-900">Total Amount:</span>
                <span className="font-black text-xl text-purple-900">{invoice.currency} {total.toFixed(2)}</span>
              </div>
            </div>
          </div>

          <div className="pt-12 border-t border-gray-100">
            <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold mb-2">Notes & Instructions</p>
            <p className="text-xs text-gray-600 leading-relaxed italic">
              {invoice.notes || "Thank you for your business. Please include the invoice number in your bank transfer reference. Access to software features is maintained subject to active subscription status."}
            </p>
          </div>

          <div className="pt-8 text-center text-[10px] text-gray-300 print:text-gray-400">
            &copy; {new Date().getFullYear()} Tsa Bonno HospitalityOS. All rights reserved.
          </div>
        </div>
      </div>
    </div>
  )
}

const STATUS_COLORS = {
  paid: 'bg-green-800 text-green-200',
  posted: 'bg-blue-800 text-blue-200',
  draft: 'bg-gray-700 text-gray-300',
  sent: 'bg-blue-800 text-blue-200',
  overdue: 'bg-red-800 text-red-200',
  cancelled: 'bg-gray-700 text-gray-400'
}

/** @param {{companies: AdminCompanyRecord[]}} props */
function Bookkeeping({ companies }) {
  const toast = /** @type {AdminToastApi} */ (useToast())
  const productId = getRuntimeProductId()
  const [localBarActive, setLocalBarActive] = useState(/** @type {boolean|null} */ (null))
  useEffect(() => {
    if (productId !== 'hospitality-pos') return undefined
    let active = true
    const readStatus = window.api?.barLocal?.getStatus
    if (typeof readStatus !== 'function') return undefined
    readStatus().then(status => {
      if (!active) return
      if (status?.authority_mode === 'bar_local' || status?.active_workspace === 'local_bar' || status?.workspace_isolation === 'dedicated_bar') setLocalBarActive(true)
      else if (status?.active_workspace === 'cloud' && status?.workspace_switching !== true) setLocalBarActive(false)
      else setLocalBarActive(null)
    }).catch(() => { if (active) setLocalBarActive(null) })
    return () => { active = false }
  }, [productId])
  const invoicePolicy = commercialInvoiceExecutionPolicy({ productId, localBarActive })
  const [subTab, setSubTab] = useState('invoices')
  const [invoices, setInvoices] = useState(/** @type {CommercialInvoiceRow[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [summary, setSummary] = useState(/** @type {CommercialBillingSummary|null} */ (null))
  const [filterLodge, setFilterLodge] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [editInvoice, setEditInvoice] = useState(/** @type {CommercialInvoiceRow|null} */ (null))
  const [paymentInvoice, setPaymentInvoice] = useState(/** @type {CommercialInvoiceRow|null} */ (null))
  const [paymentForm, setPaymentForm] = useState({ amount: '', method: 'bank_transfer', reference: '', reason: '' })
  const [paymentSaving, setPaymentSaving] = useState(false)
  const [paymentError, setPaymentError] = useState('')
  const [sendingEmail, setSendingEmail] = useState({})
  const [emailSent, setEmailSent] = useState({})
  // CC15: the create form carries only what the server contract consumes
  // (company, product, due date, reason). Amount/currency/status/paid_date
  // remnants were misleading editable state the authoritative generation
  // RPC never read — removed so operators cannot author invoice truth here.
  const [createForm, setCreateForm] = useState({ lodge_id: '', due_date: '', notes: '' })
  const createInvoiceGuardRef = useRef(null)
  if (!createInvoiceGuardRef.current) createInvoiceGuardRef.current = createSubmitGuard()
  const recordPaymentGuardRef = useRef(null)
  if (!recordPaymentGuardRef.current) recordPaymentGuardRef.current = createSubmitGuard()
  const [createSaving, setCreateSaving] = useState(false)
  const [createError, setCreateError] = useState('')

  // Expenses state
  const [expenses, setExpenses] = useState(/** @type {AdminExpenseRow[]} */ ([]))
  const [showCreateExpense, setShowCreateExpense] = useState(false)
  const [editExpense, setEditExpense] = useState(/** @type {AdminExpenseRow|null} */ (null))
  const [expenseForm, setExpenseForm] = useState({
    date: localToday(),
    category: 'Infrastructure',
    amount: '',
    currency: 'BWP',
    description: '',
    vendor: ''
  })
  const [viewingInvoice, setViewingInvoice] = useState(null)
  const [confirmState, setConfirmState] = useState(/** @type {BookkeepingConfirmState|null} */ (null))
  const [loadError, setLoadError] = useState('')

  const loadData = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    const [invoicesResult, summaryResult, expensesResult] = await Promise.allSettled([
      window.api.admin.getCommercialInvoices({}),
      window.api.admin.getCommercialBillingSummary(),
      window.api.admin.getExpenses()
    ])
    const errors = []
    // Expected view of admin_list_commercial_invoices rows after its existing
    // container guard; neither IPC nor individual rows are runtime-validated.
    if (invoicesResult.status === 'fulfilled' && Array.isArray((/** @type {CommercialInvoiceListExpected} */ (invoicesResult.value))?.rows)) setInvoices(/** @type {CommercialInvoiceRow[]} */ ((/** @type {CommercialInvoiceListExpected} */ (invoicesResult.value)).rows))
    else errors.push(`invoices: ${(/** @type {AdminRejectedErrorMessageExpectedView} */ ('reason' in invoicesResult ? invoicesResult.reason : undefined))?.message || 'unavailable'}`)
    // Expected view of the SQL-backed summary; the IPC value is not validated.
    if (summaryResult.status === 'fulfilled') setSummary(/** @type {CommercialBillingSummary} */ (summaryResult.value))
    else errors.push(`summary: ${(/** @type {AdminRejectedErrorMessageExpectedView} */ ('reason' in summaryResult ? summaryResult.reason : undefined))?.message || 'unavailable'}`)
    // The existing array guard is retained; cache rows are not normalized or validated.
    if (expensesResult.status === 'fulfilled' && Array.isArray(expensesResult.value)) setExpenses(/** @type {AdminExpenseRow[]} */ (expensesResult.value))
    else errors.push(`expenses: ${(/** @type {AdminRejectedErrorMessageExpectedView} */ (/** @type {PromiseSettledResult<unknown>&{reason?: unknown}} */ (expensesResult).reason))?.message || 'unavailable'}`)
    setLoadError(errors.length > 0 ? `Authoritative bookkeeping data is unavailable (${errors.join('; ')}).` : '')
    setLoading(false)
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const filtered = invoices.filter(inv => {
    if (filterLodge && inv.lodge_id !== filterLodge) return false
    if (filterStatus && inv.status !== filterStatus) return false
    return true
  })

  const { sorted: sortedInvoices, sortKey: invSortKey, sortDir: invSortDir, toggleSort: toggleInvSort } = useTableSort(filtered, 'issued_date', 'desc')

  const { page: invPage, setPage: setInvPage, totalPages: invTotalPages, paginated: paginatedInvoices } = usePagination(sortedInvoices)
  const { sorted: sortedExpenses, sortKey: expSortKey, sortDir: expSortDir, toggleSort: toggleExpSort } = useTableSort(expenses, 'date', 'desc')

  const { page: expPage, setPage: setExpPage, totalPages: expTotalPages, paginated: paginatedExpenses } = usePagination(sortedExpenses)

  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const handleCreateInvoice = async (e) => {
    e.preventDefault()
    if (!invoicePolicy.allowed) { setCreateError(invoicePolicy.reason || 'Commercial invoice posting is unavailable.'); return }
    // CC15: synchronous duplicate-submit guard (state alone is not sync).
    if (!createInvoiceGuardRef.current?.tryStart()) return
    setCreateError(''); setCreateSaving(true)
    try {
      if (!createForm.lodge_id) { setCreateError('Select a company with an active commercial subscription.'); return }
      if (String(createForm.notes || '').trim().length < 8) { setCreateError('Provide a billing reason of at least 8 characters.'); return }
      const company = companies.find((entry) => entry.lodge_id === createForm.lodge_id)
      const productId = resolveProductFamily(company?.property_type || company?.business_type)
      const frozenPayload = {
        lodge_id: createForm.lodge_id,
        product_id: productId,
        due_date: createForm.due_date || null,
        reason: String(createForm.notes).trim()
      }
      // Durable intent: one stable operation ID per frozen payload, kept
      // across ambiguous outcomes for reconciliation ( never per-submit UUID).
      const intent = getOrCreateCommercialIntent({
        kind: 'commercial_invoice_generate',
        targetKey: `${frozenPayload.lodge_id}:${frozenPayload.product_id}`,
        payload: frozenPayload
      })
      if (!intent.ok) { setCreateError(intent.error); return }
      let r
      try {
        r = await window.api.admin.generateCommercialInvoice({ ...frozenPayload, operation_id: intent.operationId })
      } catch (sendError) {
        // Ambiguous: the invoice may have posted. Keep the intent and ID.
        setCreateError(`Outcome unknown — the request may have posted (operation ${intent.operationId}). Retry with the same details to reconcile by operation ID; do not change the details or submit as new. (${sendError?.message || 'transport failed'})`)
        return
      }
      if (r?.error || r?.success === false) {
        // Known refusal resolves the ambiguity: clear so a corrected
        // submission can use a fresh reviewed intent.
        clearCommercialIntent({ kind: 'commercial_invoice_generate', targetKey: `${frozenPayload.lodge_id}:${frozenPayload.product_id}` })
        setCreateError(/** @type {{error?: string}} */ (r)?.error || 'Could not post commercial invoice.')
        return
      }
      clearCommercialIntent({ kind: 'commercial_invoice_generate', targetKey: `${frozenPayload.lodge_id}:${frozenPayload.product_id}` })
      setShowCreate(false)
      setCreateForm({ lodge_id: '', due_date: '', notes: '' })
      loadData()
    } finally {
      setCreateSaving(false)
      createInvoiceGuardRef.current?.finish()
    }
  }

  const handleSaveEdit = async () => {
    if (!editInvoice) return
    toast.warning('Commercial invoices are immutable. Record a payment or issue a governed credit adjustment instead.')
    setEditInvoice(null)
  }

  /** @param {CommercialInvoiceRow} invoice */
  const openPayment = (invoice) => {
    setPaymentInvoice(invoice)
    setPaymentError('')
    setPaymentForm({
      amount: String(invoice?.balance_due ?? ''),
      method: 'bank_transfer',
      reference: '',
      reason: `Payment received for ${invoice?.invoice_number || 'commercial invoice'}`
    })
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const handleRecordPayment = async (event) => {
    event.preventDefault()
    if (!paymentInvoice) return
    // CC15: synchronous duplicate-submit guard before any await.
    if (!recordPaymentGuardRef.current?.tryStart()) return
    setPaymentSaving(true); setPaymentError('')
    try {
      // Money parsing via the validated scale-aware parser (rejects
      // malformed, excess precision, unsupported currency, <= 0).
      const parsed = parseMoneyAmount(paymentForm.amount, paymentInvoice.currency)
      if (!parsed.ok) { setPaymentError(parsed.error); return }
      const balanceText = String(paymentInvoice.balance_due ?? '')
      const balanceParsed = parseMoneyAmount(balanceText, paymentInvoice.currency)
      if (!balanceParsed.ok) { setPaymentError('The outstanding balance from the server cannot be validated. Refresh before paying.'); return }
      if (parsed.minor > balanceParsed.minor) { setPaymentError('Payment cannot exceed the outstanding commercial invoice balance.'); return }
      if (String(paymentForm.method || '').trim().length < 2) { setPaymentError('Select a payment method.'); return }
      if (String(paymentForm.reason || '').trim().length < 8) { setPaymentError('Provide a payment reason of at least 8 characters.'); return }
      const frozenPayload = {
        invoice_id: paymentInvoice.id,
        amount: minorToDecimalString(parsed.minor, parsed.scale),
        currency: parsed.currency,
        method: paymentForm.method,
        reference: paymentForm.reference.trim() || null,
        reason: paymentForm.reason.trim()
      }
      const intent = getOrCreateCommercialIntent({
        kind: 'commercial_payment_record',
        targetKey: String(paymentInvoice.id),
        payload: frozenPayload
      })
      if (!intent.ok) { setPaymentError(intent.error); return }
      let result
      try {
        result = await window.api.admin.recordCommercialPayment({ ...frozenPayload, operation_id: intent.operationId })
      } catch (sendError) {
        // Ambiguous outcome: keep the durable intent + operation ID so a
        // retry reconciles instead of duplicating the payment.
        setPaymentError(`Outcome unknown — the payment may have been recorded (operation ${intent.operationId}). Retry with the same amount and details to reconcile; do not change them. (${sendError?.message || 'transport failed'})`)
        return
      }
      if (!result?.success) {
        // Known refusal: ambiguity resolved, allow a corrected fresh intent.
        // Payment status is never authored in React — server text only.
        clearCommercialIntent({ kind: 'commercial_payment_record', targetKey: String(paymentInvoice.id) })
        setPaymentError(result?.error || 'Could not record the commercial payment.')
        return
      }
      clearCommercialIntent({ kind: 'commercial_payment_record', targetKey: String(paymentInvoice.id) })
      // Partial/remaining/settled values come from the response (then a
      // re-read via loadData), never from React-computed status.
      const remainingText = presentMoneyAmount({ amount: result.remaining_balance, currency: result.currency })
      toast.success(remainingText
        ? `Commercial payment recorded. Remaining balance: ${remainingText}${result.status ? ` (${result.status})` : ''}.`
        : 'Commercial payment recorded.')
      setPaymentInvoice(null)
      await loadData()
    } finally {
      setPaymentSaving(false)
      recordPaymentGuardRef.current?.finish()
    }
  }

  /** @param {string} id */
  const handleDelete = (id) => setConfirmState({ type: 'invoice', id })
  const confirmDeleteInvoice = async () => {
    if (!confirmState?.id) return
    toast.warning('Commercial invoices cannot be deleted. Void or credit workflows must be governed by the commercial ledger.')
    setConfirmState(null)
  }

  /** @param {CommercialInvoiceRow} inv */
  const handleSendEmail = async (inv) => {
    const company = companies.find(c => c.lodge_id === inv.lodge_id)
    const to = company?.email
    if (!to) { toast.warning('No email address found for this company.'); return }
    setSendingEmail(s => ({ ...s, [inv.id]: true }))
    const r = await window.api.admin.sendInvoiceEmail({ to, invoice: inv, lodgeName: inv.lodge_name }).catch(e => ({ success: false, error: e.message }))
    setSendingEmail(s => ({ ...s, [inv.id]: false }))
    if (r.success) {
      setEmailSent(s => ({ ...s, [inv.id]: true }))
      setTimeout(() => setEmailSent(s => { const n = { ...s }; delete n[inv.id]; return n }), 4000)
      if (inv.status === 'draft') {
        toast.info('This commercial invoice remains immutable after email delivery.')
      }
    } else toast.error('Email failed: ' + r.error)
  }

  const thisMonth = new Date().toISOString().slice(0, 7)
  const thisMonthTotal = summary?.byMonth?.find(m => m.month === thisMonth)?.amount || 0
  const pendingCount = invoices.filter(i => ['draft', 'posted'].includes(i.status) || Number(i.balance_due || 0) > 0).length

  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const handleCreateExpense = async (e) => {
    e.preventDefault()
    if (!expenseForm.amount || Number(expenseForm.amount) <= 0) return
    try {
      await window.api.admin.createExpense(expenseForm)
      setExpenseForm({ date: localToday(), category: 'Infrastructure', amount: '', currency: 'BWP', description: '', vendor: '' })
      setShowCreateExpense(false)
      loadData()
    } catch (e) { console.error('Expense create error:', e); toast.error('Failed to create expense') }
  }

  /** @param {string} id */
  const handleDeleteExpense = (id) => setConfirmState({ type: 'expense', id })
  const confirmDeleteExpense = async () => {
    if (!confirmState?.id) return
    try {
      await window.api.admin.deleteExpense(confirmState.id)
      loadData()
    } catch (e) { toast.error('Failed to delete expense') }
    setConfirmState(null)
  }

  const handleSaveEditExpense = async () => {
    if (!editExpense) return
    try {
      await window.api.admin.updateExpense(editExpense.id, {
        date: editExpense.date, category: editExpense.category,
        amount: Number(editExpense.amount), currency: editExpense.currency,
        description: editExpense.description, vendor: editExpense.vendor
      })
      setEditExpense(null); loadData()
    } catch (e) { console.error('Expense update error:', e); toast.error('Failed to update expense') }
  }

  return (
    <div className="space-y-4">
      {/* Sub-tab bar */}
      <div className="flex gap-1 bg-gray-800 rounded-xl p-1 print:hidden">
        {[
          { id: 'invoices', label: 'Invoices', icon: FileText },
          { id: 'expenses', label: 'Expenses', icon: Wallet },
          { id: 'reports', label: 'Reports', icon: BarChart3 }
        ].map(t => (
          <button key={t.id} type="button" onClick={() => setSubTab(t.id)}
            className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-lg text-sm font-medium transition-all ${subTab === t.id ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}>
            <t.icon size={14} /> {t.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs text-amber-200">{loadError}</p>
          <button onClick={loadData} disabled={loading} className="text-xs text-amber-100 underline disabled:opacity-50">Retry</button>
        </div>
      )}

      {/* ── INVOICES SUB-TAB ── */}
      {subTab === 'invoices' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <select className={`${inp} text-xs flex-1 min-w-32`} value={filterLodge} onChange={e => setFilterLodge(e.target.value)}>
              <option value="">All Companies</option>
              {[...(companies || [])].sort((a, b) => (a.lodge_name || '').localeCompare(b.lodge_name || '')).map(c => (
                <option key={c.lodge_id} value={c.lodge_id}>{c.lodge_name || c.company_name || c.lodge_id}</option>
              ))}
            </select>
            <select className={`${inp} text-xs flex-1 min-w-28`} value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
              <option value="">All Statuses</option>
              {['posted', 'paid', 'void', 'written_off'].map(s => <option key={s} value={s} className="capitalize">{s.replace('_', ' ').replace(/^./, (letter) => letter.toUpperCase())}</option>)}
            </select>
            <button
              onClick={async () => {
                const { exportAdminExcel } = await import('../utils/adminExport.js')
                const cols = [
                  { key: 'invoice_number', header: 'Invoice #' },
                  { key: 'lodge_name', header: 'Company' },
                  { key: 'package_name', header: 'Plan' },
                  { key: 'amount', header: 'Amount' },
                  { key: 'currency', header: 'Currency' },
                  { key: 'status', header: 'Status' },
                  { key: 'issued_date', header: 'Issued' },
                  { key: 'due_date', header: 'Due' }
                ]
                const rows = filtered
                await exportAdminExcel('Invoices', rows, { columns: cols })
              }}
              className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
            >
              Excel
            </button>
            <button
              onClick={async () => {
                const { exportAdminPdf } = await import('../utils/adminExport.js')
                const cols = [
                  { key: 'invoice_number', header: 'Invoice #' },
                  { key: 'lodge_name', header: 'Company' },
                  { key: 'package_name', header: 'Plan' },
                  { key: 'amount', header: 'Amount' },
                  { key: 'currency', header: 'Currency' },
                  { key: 'status', header: 'Status' },
                  { key: 'issued_date', header: 'Issued' }
                ]
                const rows = filtered
                await exportAdminPdf('Invoices', rows, { columns: cols })
              }}
              className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
            >
              PDF
            </button>
            <button onClick={() => setShowCreate(v => !v)} className={`flex items-center gap-1.5 ${btn()} px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap`}>
              <Plus size={13} /> New Invoice
            </button>
          </div>

          {/* Create form */}
          {showCreate && (
            <div className="bg-gray-800 border border-gray-700 rounded-xl p-4">
              <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2"><FileText size={14} className="text-purple-400" /> New Invoice</h3>
              {!invoicePolicy.allowed && <p role="status" className="mb-3 text-sm text-amber-300">{invoicePolicy.reason}</p>}
              <form onSubmit={handleCreateInvoice} className="space-y-3">
                {createError && <ErrorNotice className="bg-red-900/50 border border-red-700 text-red-300 rounded-lg px-3 py-2 text-xs">{createError}</ErrorNotice>}
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Company *">
                    <select className={inp} value={createForm.lodge_id} onChange={e => setCreateForm(f => ({ ...f, lodge_id: e.target.value }))} required>
                      <option value="">— Select —</option>
                      {[...(companies || [])].sort((a, b) => (a.lodge_name || '').localeCompare(b.lodge_name || '')).map(c => (
                        <option key={c.lodge_id} value={c.lodge_id}>{c.lodge_name || c.company_name || c.lodge_id}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Due Date">
                    <input type="date" className={inp} value={createForm.due_date} onChange={e => setCreateForm(f => ({ ...f, due_date: e.target.value }))} />
                  </Field>
                </div>
                <Field label="Billing reason *">
                  <input className={inp} minLength="8" required placeholder="e.g. July 2026 subscription billing" value={createForm.notes} onChange={e => setCreateForm(f => ({ ...f, notes: e.target.value }))} />
                </Field>
                <div className="flex gap-2 pt-1">
                  <button type="button" onClick={() => setShowCreate(false)} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
                  <button type="submit" disabled={createSaving || !invoicePolicy.allowed} className={`flex-1 ${btn()} py-2 rounded-lg text-sm disabled:opacity-60`}>{createSaving ? 'Posting…' : 'Post commercial invoice'}</button>
                </div>
              </form>
            </div>
          )}

          {/* Invoice table */}
          <div className="bg-gray-800 rounded-xl overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-gray-500 text-sm">Loading invoices…</div>
            ) : filtered.length === 0 ? (
              <div className="p-8 text-center text-gray-500"><Receipt size={28} className="mx-auto mb-2 opacity-40" /><p className="text-sm">No invoices found.</p><p className="text-xs text-gray-500 mt-1">Create an invoice using the button above.</p></div>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b border-gray-700">
                    <SortableHeader label="Invoice #" sortKey="invoice_number" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <SortableHeader label="Company" sortKey="lodge_name" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <SortableHeader label="Package" sortKey="package_name" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <SortableHeader label="Amount" sortKey="amount" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <SortableHeader label="Status" sortKey="status" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <SortableHeader label="Date" sortKey="issued_date" currentSortKey={invSortKey} currentSortDir={invSortDir} onToggle={toggleInvSort} />
                    <th className="px-4 py-3 text-center font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedInvoices.map((inv, i) => (
                    <tr key={inv.id} className={`border-t border-gray-700 hover:bg-gray-750 transition-colors ${i % 2 === 1 ? 'bg-gray-800/60' : ''}`}>
                      <td className="px-4 py-3 font-mono text-xs text-purple-300">{inv.invoice_number}</td>
                      <td className="px-4 py-3 text-gray-200 text-xs max-w-32 truncate">{inv.lodge_name || inv.lodge_id}</td>
                      <td className="px-4 py-3 text-gray-300 text-xs">{normalizePlanName(inv.package_name)}</td>
                      <td className="px-4 py-3 text-right font-semibold text-white text-xs">{inv.currency} {Number(inv.amount).toFixed(2)}</td>
                      <td className="px-4 py-3">
                        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full capitalize ${STATUS_COLORS[inv.status] || 'bg-gray-700 text-gray-300'}`}>{inv.status}</span>
                      </td>
                      <td className="px-4 py-3 text-gray-400 text-xs">{fmt(inv.issued_date)}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-center gap-1">
                          <button title="View / Print" onClick={() => setViewingInvoice(inv)}
                            className="p-1.5 rounded hover:bg-gray-700 text-gray-400 hover:text-white transition-colors">
                            <Eye size={14} />
                          </button>
                          <button title="Send email" onClick={() => handleSendEmail(inv)} disabled={sendingEmail[inv.id]}
                            className="p-1.5 rounded hover:bg-gray-700 text-gray-400 hover:text-blue-400 transition-colors disabled:opacity-50">
                            {emailSent[inv.id] ? <CheckCircle2 size={14} className="text-green-400" /> : sendingEmail[inv.id] ? <RefreshCw size={14} className="animate-spin" /> : <Mail size={14} />}
                          </button>
                          <button title={Number(inv.balance_due || 0) > 0 ? 'Record payment' : 'Invoice is fully paid'} disabled={Number(inv.balance_due || 0) <= 0 || ['void', 'written_off'].includes(inv.status)} onClick={() => openPayment(inv)}
                            className="p-1.5 rounded hover:bg-gray-700 text-gray-400 hover:text-green-400 transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                            <CreditCard size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <Pagination page={invPage} totalPages={invTotalPages} onPageChange={setInvPage} />
          </div>
        </div>
      )}

      {/* ── EXPENSES SUB-TAB ── */}
      {subTab === 'expenses' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Wallet className="text-purple-400" size={18} />
              <h2 className="text-white font-semibold">Operational Expenses</h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  const { exportAdminExcel } = await import('../utils/adminExport.js')
                  const cols = [
                    { key: 'date', header: 'Date' },
                    { key: 'category', header: 'Category' },
                    { key: 'vendor', header: 'Vendor' },
                    { key: 'description', header: 'Description' },
                    { key: 'amount', header: 'Amount' },
                    { key: 'currency', header: 'Currency' }
                  ]
                  await exportAdminExcel('Expenses', expenses, { columns: cols })
                }}
                className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
              >
                Excel
              </button>
              <button
                onClick={async () => {
                  const { exportAdminPdf } = await import('../utils/adminExport.js')
                  const cols = [
                    { key: 'date', header: 'Date' },
                    { key: 'category', header: 'Category' },
                    { key: 'vendor', header: 'Vendor' },
                    { key: 'description', header: 'Description' },
                    { key: 'amount', header: 'Amount' },
                    { key: 'currency', header: 'Currency' }
                  ]
                  await exportAdminPdf('Expenses', expenses, { columns: cols })
                }}
                className="text-xs px-2 py-1 rounded bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors"
              >
                PDF
              </button>
              <button onClick={() => setShowCreateExpense(v => !v)} className={`flex items-center gap-1.5 ${btn()} px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap`}>
                <Plus size={13} /> Add Expense
              </button>
            </div>
          </div>

          {showCreateExpense && (
            <div className="bg-gray-800 border border-gray-700 rounded-xl p-4">
              <h3 className="text-sm font-semibold text-white mb-3 flex items-center gap-2">New Operational Expense</h3>
              <form onSubmit={handleCreateExpense} className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <Field label="Date">
                    <input type="date" className={inp} value={expenseForm.date} onChange={e => setExpenseForm({ ...expenseForm, date: e.target.value })} required />
                  </Field>
                  <Field label="Category">
                    <select className={inp} value={expenseForm.category} onChange={e => setExpenseForm({ ...expenseForm, category: e.target.value })}>
                      {['Infrastructure', 'Development', 'Marketing', 'Legal', 'Payroll', 'Other'].map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </Field>
                  <Field label="Amount">
                    <input type="number" step="0.01" className={inp} value={expenseForm.amount} onChange={e => setExpenseForm({ ...expenseForm, amount: e.target.value })} required placeholder="0.00" />
                  </Field>
                  <Field label="Vendor">
                    <input className={inp} value={expenseForm.vendor} onChange={e => setExpenseForm({ ...expenseForm, vendor: e.target.value })} placeholder="e.g. AWS, GitHub" />
                  </Field>
                </div>
                <Field label="Description">
                  <input className={inp} value={expenseForm.description} onChange={e => setExpenseForm({ ...expenseForm, description: e.target.value })} placeholder="Purpose of expense" required />
                </Field>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setShowCreateExpense(false)} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
                  <button type="submit" className={`flex-1 ${btn()} py-2 rounded-lg text-sm`}>Save Expense</button>
                </div>
              </form>
            </div>
          )}

          <div className="bg-gray-800 rounded-xl overflow-hidden">
            {expenses.length === 0 ? (
              <div className="p-8 text-center text-gray-500 text-sm">No expenses recorded yet.</div>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b border-gray-700">
                    <SortableHeader label="Date" sortKey="date" currentSortKey={expSortKey} currentSortDir={expSortDir} onToggle={toggleExpSort} />
                    <SortableHeader label="Category" sortKey="category" currentSortKey={expSortKey} currentSortDir={expSortDir} onToggle={toggleExpSort} />
                    <SortableHeader label="Vendor" sortKey="vendor" currentSortKey={expSortKey} currentSortDir={expSortDir} onToggle={toggleExpSort} />
                    <SortableHeader label="Description" sortKey="description" currentSortKey={expSortKey} currentSortDir={expSortDir} onToggle={toggleExpSort} />
                    <SortableHeader label="Amount" sortKey="amount" currentSortKey={expSortKey} currentSortDir={expSortDir} onToggle={toggleExpSort} />
                    <th className="px-4 py-3 text-center font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedExpenses.map(exp => (
                    <tr key={exp.id} className="border-t border-gray-700 hover:bg-gray-750">
                      <td className="px-4 py-3 text-gray-400 text-xs">{fmt(exp.date)}</td>
                      <td className="px-4 py-3 text-purple-300 text-xs">{exp.category}</td>
                      <td className="px-4 py-3 text-gray-200 text-xs">{exp.vendor}</td>
                      <td className="px-4 py-3 text-gray-300 text-xs">{exp.description}</td>
                      <td className="px-4 py-3 text-right font-semibold text-white text-xs">{exp.currency} {Number(exp.amount).toFixed(2)}</td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button title="Edit" onClick={() => setEditExpense({ ...exp })} className="p-1.5 rounded hover:bg-gray-700 text-gray-400 hover:text-purple-400 transition-colors">
                            <Edit3 size={14} />
                          </button>
                          <button onClick={() => handleDeleteExpense(exp.id)} className="p-1.5 rounded hover:bg-gray-700 text-gray-400 hover:text-red-400 transition-colors">
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <Pagination page={expPage} totalPages={expTotalPages} onPageChange={setExpPage} />
          </div>
        </div>
      )}

      {/* ── REPORTS SUB-TAB ── */}
      {subTab === 'reports' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center">
            <p className="text-gray-400 text-sm">Paid receipts from commercial invoices (separate book — not MRR, not booking revenue)</p>
            <button onClick={() => window.print()} className={`flex items-center gap-2 ${btn()} px-4 py-2 rounded-lg text-sm font-medium transition-colors print:hidden`}>
              <FileText size={14} /> Export as PDF
            </button>
          </div>

          {/* KPI cards */}
          <div className="grid grid-cols-2 gap-3 print:grid-cols-4">
            {[
              { label: 'Paid receipts (total)', value: summary ? (presentMoneyAmount({ amount: summary.total, currency: summary.currency }) || 'Unavailable') : '—', color: 'text-green-400' },
              { label: 'Paid receipts (this month)', value: summary ? (presentMoneyAmount({ amount: thisMonthTotal, currency: summary.currency }) || 'Unavailable') : '—', color: 'text-blue-400' },
              { label: 'Paid Invoices', value: invoices.filter(i => i.status === 'paid').length, color: 'text-green-400' },
              { label: 'Pending', value: pendingCount, color: pendingCount > 0 ? 'text-yellow-400' : 'text-gray-400' }
            ].map(({ label, value, color }) => (
              <div key={label} className="bg-gray-800 rounded-xl p-4 print:border print:border-gray-300 print:bg-white">
                <p className="text-xs text-gray-400 mb-1">{label}</p>
                <p className={`text-xl font-bold ${color}`}>{value}</p>
              </div>
            ))}
          </div>

          {/* Paid receipts by Plan (CC14: per-currency lines, no float sums) */}
          <div className="bg-gray-800 rounded-xl overflow-hidden print:border print:border-gray-300">
            <div className="px-4 py-3 border-b border-gray-700 print:border-gray-300">
              <p className="text-sm font-semibold text-white print:text-black">Paid receipts by Plan</p>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 border-b border-gray-700 print:border-gray-300">
                  <th className="px-4 py-2 text-left font-medium">Plan</th>
                  <th className="px-4 py-2 text-right font-medium">Paid receipts</th>
                  <th className="px-4 py-2 text-right font-medium">Invoices</th>
                </tr>
              </thead>
              <tbody>
                {TIERS.map(plan => {
                  const planInvoices = invoices.filter(i => normalizePlanName(i.package_name) === plan && i.status === 'paid')
                  const planGrouped = groupAmountsByCurrency(planInvoices, { amountOf: (r) => r.amount, currencyOf: (r) => r.currency })
                  const planCount = planInvoices.length
                  return (
                    <tr key={plan} className="border-t border-gray-700 print:border-gray-300">
                      <td className="px-4 py-3 text-gray-200 font-medium print:text-black">{plan}</td>
                      <td className="px-4 py-3 text-right text-white font-semibold print:text-black">{planGrouped.lines.length ? planGrouped.lines.map((l) => l.text).join(' · ') : 'Unavailable'}</td>
                      <td className="px-4 py-3 text-right text-gray-400 print:text-gray-600">{planCount}</td>
                    </tr>
                  )
                })}
                <tr className="border-t-2 border-gray-600 print:border-gray-400 bg-gray-700/50 print:bg-gray-50">
                  <td className="px-4 py-3 text-white font-bold print:text-black">Total</td>
                  <td className="px-4 py-3 text-right text-green-400 font-bold print:text-green-700">{presentMoneyAmount({ amount: summary?.total, currency: summary?.currency }) || 'Unavailable'}</td>
                  <td className="px-4 py-3 text-right text-gray-400 font-semibold print:text-gray-700">{invoices.filter(i => i.status === 'paid').length}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Monthly paid receipts (dated flow) */}
          {summary?.byMonth?.length > 0 && (
            <div className="bg-gray-800 rounded-xl overflow-hidden print:border print:border-gray-300">
              <div className="px-4 py-3 border-b border-gray-700 print:border-gray-300">
                <p className="text-sm font-semibold text-white print:text-black">Monthly paid receipts</p>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-gray-500 border-b border-gray-700 print:border-gray-300">
                    <th className="px-4 py-2 text-left font-medium">Month</th>
                    <th className="px-4 py-2 text-right font-medium">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {[...summary.byMonth].reverse().map(({ month, amount }) => (
                    <tr key={month} className="border-t border-gray-700 print:border-gray-300">
                      <td className="px-4 py-3 text-gray-200 print:text-black">{new Date(month + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</td>
                      <td className="px-4 py-3 text-right text-white font-semibold print:text-black">{presentMoneyAmount({ amount, currency: summary.currency }) || 'Unavailable'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {paymentInvoice && (
        <Modal title={`Record payment · ${paymentInvoice.invoice_number}`} onClose={() => !paymentSaving && setPaymentInvoice(null)}>
          <form onSubmit={handleRecordPayment} className="space-y-3">
            <div className="rounded-lg border border-gray-700 bg-gray-800/60 px-3 py-2 text-xs text-gray-300">
              Outstanding balance: <span className="font-semibold text-white">{presentMoneyAmount({ amount: paymentInvoice.balance_due ?? paymentInvoice.amount, currency: paymentInvoice.currency }) || 'Unavailable — balance currency not declared'}</span>
            </div>
            {paymentError && <ErrorNotice className="bg-red-900/50 border border-red-700 text-red-300 rounded-lg px-3 py-2 text-xs">{paymentError}</ErrorNotice>}
            <Field label={`Amount (${paymentInvoice.currency || 'declare currency'}) *`}>
              <input type="text" inputMode="decimal" autoComplete="off" className={inp} value={paymentForm.amount} onChange={e => setPaymentForm(v => ({ ...v, amount: e.target.value }))} required placeholder="0.00" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Payment method *">
                <select className={inp} value={paymentForm.method} onChange={e => setPaymentForm(v => ({ ...v, method: e.target.value }))} required>
                  {['bank_transfer', 'card', 'cash', 'mobile_money', 'other'].map(method => <option key={method} value={method}>{method.replace('_', ' ').replace(/^./, letter => letter.toUpperCase())}</option>)}
                </select>
              </Field>
              <Field label="Reference">
                <input className={inp} value={paymentForm.reference} onChange={e => setPaymentForm(v => ({ ...v, reference: e.target.value }))} placeholder="Bank or receipt reference" />
              </Field>
            </div>
            <Field label="Reason *">
              <input className={inp} minLength="8" value={paymentForm.reason} onChange={e => setPaymentForm(v => ({ ...v, reason: e.target.value }))} required />
            </Field>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setPaymentInvoice(null)} disabled={paymentSaving} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm disabled:opacity-50`}>Cancel</button>
              <button type="submit" disabled={paymentSaving} className={`flex-1 ${btn()} py-2 rounded-lg text-sm disabled:opacity-60`}>{paymentSaving ? 'Recording…' : 'Record governed payment'}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Edit invoice modal */}
      {editInvoice && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onKeyDown={(e) => { if (e.key === 'Escape') setEditInvoice(null) }} tabIndex={-1} autoFocus>
          <div className="bg-gray-900 rounded-2xl p-6 w-full max-w-md space-y-3 border border-gray-700">
            <div className="flex justify-between items-center">
              <h3 className="text-white font-semibold">Edit Invoice {editInvoice.invoice_number}</h3>
              <button onClick={() => setEditInvoice(null)} className="text-gray-400 hover:text-white"><X size={18} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Package">
                <select className={inp} value={editInvoice.package_name} onChange={e => setEditInvoice(v => ({ ...v, package_name: e.target.value }))}>
                  {TIERS.map((planName) => (
                    <option key={planName} value={planName}>
                      {planName} - {getSubscriptionPlan(planName).headline}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Status">
                <select className={inp} value={editInvoice.status} onChange={e => setEditInvoice(v => ({ ...v, status: e.target.value }))}>
                  {['draft', 'sent', 'paid', 'overdue', 'cancelled'].map(s => <option key={s} value={s} className="capitalize">{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
                </select>
              </Field>
              <Field label="Amount">
                <input type="number" step="0.01" className={inp} value={editInvoice.amount} onChange={e => setEditInvoice(v => ({ ...v, amount: e.target.value }))} />
              </Field>
              <Field label="Currency">
                <select className={inp} value={editInvoice.currency} onChange={e => setEditInvoice(v => ({ ...v, currency: e.target.value }))}>
                  {INVOICE_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="Due Date">
                <input type="date" className={inp} value={editInvoice.due_date || ''} onChange={e => setEditInvoice(v => ({ ...v, due_date: e.target.value }))} />
              </Field>
              <Field label="Paid Date">
                <input type="date" className={inp} value={editInvoice.paid_date || ''} onChange={e => setEditInvoice(v => ({ ...v, paid_date: e.target.value }))} />
              </Field>
            </div>
            <Field label="Description">
              <input className={inp} value={editInvoice.description || ''} onChange={e => setEditInvoice(v => ({ ...v, description: e.target.value }))} />
            </Field>
            <Field label="Notes">
              <input className={inp} value={editInvoice.notes || ''} onChange={e => setEditInvoice(v => ({ ...v, notes: e.target.value }))} />
            </Field>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setEditInvoice(null)} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
              <button onClick={handleSaveEdit} className={`flex-1 ${btn()} py-2 rounded-lg text-sm`}>Save Changes</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit expense modal */}
      {editExpense && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onKeyDown={(e) => { if (e.key === 'Escape') setEditExpense(null) }} tabIndex={-1} autoFocus>
          <div className="bg-gray-900 rounded-2xl p-6 w-full max-w-md space-y-3 border border-gray-700">
            <div className="flex justify-between items-center">
              <h3 className="text-white font-semibold">Edit Expense</h3>
              <button onClick={() => setEditExpense(null)} className="text-gray-400 hover:text-white"><X size={18} /></button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Date">
                <input type="date" className={inp} value={editExpense.date} onChange={e => setEditExpense(v => ({ ...v, date: e.target.value }))} />
              </Field>
              <Field label="Category">
                <select className={inp} value={editExpense.category} onChange={e => setEditExpense(v => ({ ...v, category: e.target.value }))}>
                  {['Infrastructure', 'Development', 'Marketing', 'Legal', 'Payroll', 'Other'].map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="Amount">
                <input type="number" step="0.01" className={inp} value={editExpense.amount} onChange={e => setEditExpense(v => ({ ...v, amount: e.target.value }))} />
              </Field>
              <Field label="Currency">
                <select className={inp} value={editExpense.currency} onChange={e => setEditExpense(v => ({ ...v, currency: e.target.value }))}>
                  {INVOICE_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="Vendor">
                <input className={inp} value={editExpense.vendor} onChange={e => setEditExpense(v => ({ ...v, vendor: e.target.value }))} />
              </Field>
            </div>
            <Field label="Description">
              <input className={inp} value={editExpense.description} onChange={e => setEditExpense(v => ({ ...v, description: e.target.value }))} />
            </Field>
            <div className="flex gap-2 pt-1">
              <button onClick={() => setEditExpense(null)} className={`flex-1 ${btn('ghost')} py-2 rounded-lg text-sm`}>Cancel</button>
              <button onClick={handleSaveEditExpense} className={`flex-1 ${btn()} py-2 rounded-lg text-sm`}>Save Changes</button>
            </div>
          </div>
        </div>
      )}

      <DarkConfirmDialog open={confirmState?.type === 'invoice'} title="Delete invoice?" message="This action cannot be undone." confirmLabel="Delete" onConfirm={confirmDeleteInvoice} onCancel={() => setConfirmState(null)} />
      <DarkConfirmDialog open={confirmState?.type === 'expense'} title="Delete expense?" message="This action cannot be undone." confirmLabel="Delete" onConfirm={confirmDeleteExpense} onCancel={() => setConfirmState(null)} />

      <InvoicePreview invoice={viewingInvoice} onClose={() => setViewingInvoice(null)} />
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// MAIN: AdminCentral
// ════════════════════════════════════════════════════════════════════
// Six everyday destinations + Advanced footer (destinations.js). Icons are
// mapped here; labels/sections/aliases live in the pure destination module.
const DESTINATION_ICONS = {
  today: LayoutDashboard,
  customers: Building2,
  prospects: Users,
  'managed-setup': Rocket,
  support: LifeBuoy,
  'access-billing': CreditCard,
  'subscription-requests': FileText,
  finance: DollarSign,
  devices: Server,
  history: Activity,
  communications: Bell,
  'releases-notices': Rocket,
  'starter-recovery': Shield,
  'admin-tools': Search,
  'test-reset': Trash2
}

/** @param {{tabs: Array<{id: string, label: string, icon?: import('lucide-react').LucideIcon}>, active: string, onChange: (id: string) => void}} props */
function SectionTabs({ tabs, active, onChange }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1 rounded-xl bg-gray-900/80 p-1">
      {tabs.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
            active === id ? 'bg-purple-600 text-white' : 'text-gray-400 hover:bg-gray-800 hover:text-white'
          }`}
        >
          {Icon && <Icon size={14} />}
          {label}
        </button>
      ))}
    </div>
  )
}

/** @param {{companies: AdminCompanyRecord[], licenses: AdminDashboardLicense[], tickets: AdminDashboardSupportTicket[], activityLogs: AdminDashboardActivityLog[], onOpenCompany?: (company: AdminCompanyRecord) => void, initialTab?: string, onNavigate?: (section: string) => void}} props */
function DashboardHub({ companies, licenses, tickets, activityLogs, onOpenCompany, initialTab = 'overview', onNavigate }) {
  const [tab, setTab] = useState(initialTab)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  const tabs = [
    { id: 'overview', label: 'Today', icon: LayoutDashboard },
    { id: 'executive', label: 'Summary', icon: BarChart3 }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'overview'
        ? <Dashboard companies={companies} licenses={licenses} tickets={tickets} activityLogs={activityLogs} onOpenCompany={onOpenCompany} onNavigate={onNavigate} />
        : (
          <div className="space-y-5">
            <Dashboard companies={companies} licenses={licenses} tickets={tickets} activityLogs={activityLogs} onOpenCompany={onOpenCompany} chartsOnly />
            <ExecutiveCockpit companies={companies} licenses={licenses} tickets={tickets} activityLogs={activityLogs} />
          </div>
        )}
    </div>
  )
}

/** @param {{companies:AdminCompanyRecord[],licenses:AdminDashboardLicense[],tickets:AdminDashboardSupportTicket[],onRefresh:()=>void,initialTab?:string}} props */
function LicensingHub({ companies, licenses, tickets, onRefresh, initialTab = 'workbench' }) {
  const [tab, setTab] = useState(initialTab)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  const tabs = [
    { id: 'workbench', label: 'Licensing Workbench', icon: CreditCard },
    { id: 'requests', label: 'Subscription Requests', icon: FileText }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'workbench'
        ? <LicensingWorkbench companies={companies} licenses={licenses} tickets={tickets} onRefresh={onRefresh} />
        : <SubscriptionRequests companies={companies} licenses={licenses} />}
    </div>
  )
}

function ClientDesk({ companies, onOpenCompany, initialTab = 'support', openRecordId = null, openRecordType = null }) {
  const [tab, setTab] = useState(initialTab)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  const tabs = [
    { id: 'support', label: 'Support Tickets', icon: LifeBuoy },
    { id: 'leads', label: 'Marketing Leads', icon: Users }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'support'
        ? <SupportTickets companies={companies} onOpenCompany={onOpenCompany} initialOpenTicketId={openRecordType === 'ticket' ? openRecordId : null} />
        : <Leads companies={companies} initialOpenLeadId={openRecordType === 'lead' ? openRecordId : null} />}
    </div>
  )
}

function CommunicationsHub({ companies, onOpenCompany, initialTab = 'notifications' }) {
  const [tab, setTab] = useState(initialTab)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  const tabs = [
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'broadcasts', label: 'Broadcasts', icon: Megaphone },
    { id: 'email', label: 'Email Config', icon: Mail }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'notifications' && <Notifications onOpenCompany={onOpenCompany} companies={companies} />}
      {tab === 'broadcasts' && <Broadcasts companies={companies} />}
      {tab === 'email' && <EmailSettings />}
    </div>
  )
}

function PlatformOperations({ companies, onOpenCompany, initialTab = 'health' }) {
  const [tab, setTab] = useState(initialTab)
  useEffect(() => { setTab(initialTab) }, [initialTab])
  const tabs = [
    { id: 'health', label: 'System Health', icon: Shield },
    { id: 'surfaces', label: 'Surface Intelligence', icon: Activity },
    { id: 'fleet', label: 'Fleet', icon: Server },
    { id: 'releases', label: 'Releases', icon: Rocket }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'health' && <SystemHealth />}
      {tab === 'surfaces' && <SurfaceIntelligence />}
      {tab === 'fleet' && <Fleet onOpenCompany={onOpenCompany} companies={companies} />}
      {tab === 'releases' && <Releases />}
    </div>
  )
}

// CC22: "Managed setup" — only the implementation workflows available for
// the selected company's product. Website Build and Payment Links
// Readiness are Lodge/Hotel checklists, never a Bar add-on catalogue, and
// local Bar selling carries no hosted-payment dependency. Every form is
// keyed by operator+tenant+product+workflow and remounted on any change,
// which cancels reads and clears provider/verification/modal state.
function ManagedSetup({ companies = [] }) {
  const { user } = useAuth()
  const [tab, setTab] = useState('website')
  const [selectedLodgeId, setSelectedLodgeId] = useState('')
  const selectedCompany = companies.find((company) => company.lodge_id === selectedLodgeId) || null
  const rawProduct = selectedCompany?.property_type || selectedCompany?.business_type || selectedCompany?.product_id
  // Fail closed: an unknown product gets no workflows rather than a default family.
  const productId = selectedCompany && rawProduct ? resolveProductFamily(rawProduct) : ''
  const workflows = availableManagedSetupWorkflows(productId)
  const activeWorkflow = workflows.find((workflow) => workflow.id === tab) || workflows[0] || null

  useEffect(() => {
    if (activeWorkflow && activeWorkflow.id !== tab) setTab(activeWorkflow.id)
  }, [activeWorkflow, tab])

  const formKeyFor = (/** @type {string} */ workflowId) => managedSetupFormKey({
    operatorId: user?.id,
    tenantId: selectedLodgeId,
    productId,
    workflowId
  })

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-purple-300">Managed setup</p>
        <h2 className="mt-2 text-xl font-bold text-white">Implementation checklists for the selected company</h2>
        <p className="mt-2 max-w-3xl text-sm text-gray-300">
          Only workflows available for the selected company&apos;s product are shown. Website Build and Payment Links
          Readiness are implementation checklists — not a catalogue of Bar add-ons — and add-on activation stays under
          Access &amp; billing.
        </p>
        <label className="mt-4 block max-w-xl text-xs font-semibold uppercase tracking-wide text-purple-200">
          Target company
          <select value={selectedLodgeId} onChange={(event) => setSelectedLodgeId(event.target.value)} className="mt-2 w-full rounded-lg border border-purple-400/30 bg-gray-950 px-3 py-2 text-sm font-normal normal-case text-white">
            <option value="">Select a company before loading or changing implementation data</option>
            {companies.map((company) => <option key={company.lodge_id} value={company.lodge_id}>{company.name || company.lodge_name || company.lodge_id}</option>)}
          </select>
        </label>
        {selectedCompany && (
          <p className="mt-2 text-xs text-purple-200">
            Product: {getProductFamilyLabel(productId)} · Workflows available: {workflows.length ? workflows.map((workflow) => workflow.label).join(', ') : 'none'}
          </p>
        )}
      </div>
      {selectedLodgeId && workflows.length > 0 && (
        <SectionTabs
          tabs={workflows.map((workflow) => ({
            id: workflow.id,
            label: workflow.label,
            icon: workflow.id === 'gateway' ? CreditCard : workflow.id === 'website' ? Rocket : CheckSquare
          }))}
          active={activeWorkflow?.id || tab}
          onChange={setTab}
        />
      )}
      <div className="rounded-xl border border-gray-800 bg-gray-950/40">
        {!selectedLodgeId && <div className="p-8 text-center text-sm text-amber-300">Select the target company. Command Central will not infer a tenant from the desktop's active lodge.</div>}
        {selectedLodgeId && workflows.length === 0 && (
          <div className="p-8 text-center text-sm text-gray-300">{managedSetupUnavailableNotice(productId ? getProductFamilyLabel(productId) : 'this company')}</div>
        )}
        {selectedLodgeId && activeWorkflow && !formKeyFor(activeWorkflow.id) && (
          <div className="p-8 text-center text-sm text-amber-300">Operator identity is unavailable, so this form cannot be keyed safely. Sign in again before using Managed setup — no form was loaded under a fallback identity.</div>
        )}
        {selectedLodgeId && activeWorkflow && formKeyFor(activeWorkflow.id) && activeWorkflow.kind === 'checklist' && (
          <EnterpriseWorkflowWorkspace
            key={formKeyFor(activeWorkflow.id)}
            workflowKey={activeWorkflow.workflowKey}
            lodgeId={selectedLodgeId}
            formKey={formKeyFor(activeWorkflow.id)}
            prerequisites={[...activeWorkflow.prerequisites]}
          />
        )}
        {selectedLodgeId && activeWorkflow && formKeyFor(activeWorkflow.id) && activeWorkflow.kind === 'provider-config' && (
          <PaymentGatewayConfig key={formKeyFor(activeWorkflow.id)} lodgeId={selectedLodgeId} commandCentral />
        )}
      </div>
    </div>
  )
}

// CC24: Admin Tools holds ordinary search/bulk support only. Test Reset is
// a separate, off-by-default destination (see the section render below) —
// never a tab inside the search/bulk group.
function AdminTools({ companies, onNavigate, onOpenCompany, initialTab = 'search', onOpenResult }) {
  const safeTab = initialTab === 'bulk' ? 'bulk' : 'search'
  const [tab, setTab] = useState(safeTab)
  useEffect(() => { setTab(safeTab) }, [safeTab])
  const tabs = [
    { id: 'search', label: 'Global Search', icon: Search },
    { id: 'bulk', label: 'Bulk Actions', icon: CheckSquare }
  ]
  return (
    <div>
      <SectionTabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'search' && <GlobalSearch onNavigate={onNavigate} onOpenCompany={onOpenCompany} companies={companies} onOpenResult={onOpenResult} />}
      {tab === 'bulk' && <BulkActions />}
    </div>
  )
}

function FinanceOffice({ companies }) {
  const [tab, setTab] = useState('accounting')
  return (
    <div className="space-y-4">
      <div className="flex gap-1 rounded-lg bg-gray-800 p-1">
        <button
          onClick={() => setTab('accounting')}
          className={`flex-1 rounded-md py-2 text-xs font-medium transition-colors ${tab === 'accounting' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          Accounting
        </button>
        <button
          onClick={() => setTab('bookkeeping')}
          className={`flex-1 rounded-md py-2 text-xs font-medium transition-colors ${tab === 'bookkeeping' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          Bookkeeping
        </button>
      </div>
      {tab === 'accounting' ? <AccountingDashboard /> : <Bookkeeping companies={companies} />}
    </div>
  )
}

// CC24: isolated, off-by-default disposable-fixture reset surface. Feature
// and audit reads carry explicit state (unknown is never silently read as
// disabled/empty); execution requires a preview bound by the trusted main
// service — enabling test mode alone never approves a reset.
function TestResetMaintenance({ companies }) {
  const { user } = useAuth()
  const [selectedLodge, setSelectedLodge] = useState(null)
  const [featureState, setFeatureState] = useState('unknown')
  const [featureError, setFeatureError] = useState('')
  const [auditState, setAuditState] = useState('unknown')
  const [auditError, setAuditError] = useState('')
  const [loading, setLoading] = useState(false)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [flash, setFlash] = useState(null)
  const [preview, setPreview] = useState(null)
  const [outcome, setOutcome] = useState(null)
  const [auditRows, setAuditRows] = useState([])
  const [form, setForm] = useState({
    mode: 'full_demo_reset',
    days: 30,
    reason: '',
    confirmation: ''
  })
  const loadSeqRef = useRef(0)
  // Synchronous submit latches: React state (running) only disables the
  // button after a re-render, so a fast double-click could otherwise pass
  // every guard twice before the first dispatch settles. Refs flip in the
  // same synchronous step as the handler entry, before any await.
  const runResetLatchRef = useRef(false)
  const runPreviewLatchRef = useRef(false)
  const confirmationValid = String(form.confirmation || '').trim().toUpperCase() === 'RESET TEST DATA'
  const testModeEnabled = featureState === 'enabled'
  const binding = preview?.reset_preview_binding || null
  const governedContractAvailable = preview?.governed_contract_available === true || binding?.governedContractAvailable === true
  const previewCounts = preview?.counts || preview?.deleted_counts || {}
  const latestAuditIdentity = auditRows[0] ? `${auditRows[0].id || ''}|${auditRows[0].created_at || ''}` : 'audit:none'
  const eligibility = evaluateTestResetEligibility({
    featureState,
    auditState,
    binding,
    // Reset approval is distinct from enable authorisation: only a binding
    // issued by the trusted service (after capability checks) approves.
    resetApproved: Boolean(binding),
    confirmationValid,
    authorisedToEnable: user?.isMasterAdmin === true,
    governedContractAvailable
  })
  const previewExpired = Boolean(binding) && isResetPreviewExpired(binding)

  const pushFlash = (type, text) => {
    setFlash({ type, text })
    setTimeout(() => setFlash(null), 4000)
  }

  // Any plan edit (mode/days/reason) or scope change invalidates the bound
  // preview and clears confirmation; the confirmation phrase itself is the
  // only field that may be typed after previewing.
  const editForm = (/** @type {Record<string, unknown>} */ patch) => {
    setPreview(null)
    setOutcome(null)
    setForm((current) => ({ ...current, ...patch, confirmation: '' }))
  }

  const loadLodgeState = useCallback(async (company) => {
    if (!company?.lodge_id) return
    const sequence = ++loadSeqRef.current
    const targetId = company.lodge_id
    setLoading(true)
    setFeatureState('unknown')
    setFeatureError('')
    setAuditState('unknown')
    setAuditError('')
    const [featuresResult, auditResult] = await Promise.allSettled([
      window.api.admin.getLodgeFeatures(targetId),
      window.api.admin.getTestDataResetAudit(targetId, 10)
    ])
    if (loadSeqRef.current !== sequence) return
    if (featuresResult.status === 'rejected') {
      setFeatureState('error')
      setFeatureError(featuresResult.reason?.message || 'Test-mode state could not be read.')
    } else if (Array.isArray(featuresResult.value)) {
      const enabled = featuresResult.value.some((row) => row.feature_name === 'test_mode_enabled' && row.enabled === true)
      setFeatureState(enabled ? 'enabled' : 'disabled')
    } else {
      setFeatureState('error')
      setFeatureError('Test-mode state returned an unexpected response.')
    }
    if (auditResult.status === 'rejected') {
      setAuditState('error')
      setAuditError(auditResult.reason?.message || 'Reset audit history could not be read.')
      setAuditRows([])
    } else if (Array.isArray(auditResult.value)) {
      setAuditState('ok')
      setAuditRows(auditResult.value)
    } else {
      setAuditState('error')
      setAuditError('Reset audit history returned an unexpected response.')
      setAuditRows([])
    }
    setLoading(false)
  }, [])

  const selectLodge = (company) => {
    setSelectedLodge(company)
    setPreview(null)
    setOutcome(null)
    setFeatureState('unknown')
    setAuditState('unknown')
    setForm({ mode: 'full_demo_reset', days: 30, reason: '', confirmation: '' })
    loadLodgeState(company)
  }

  const toggleTestMode = async (enabled) => {
    if (!selectedLodge?.lodge_id) return
    setLoading(true)
    try {
      if (enabled) {
        const result = await window.api.admin.setLodgeFeature(
          selectedLodge.lodge_id,
          'test_mode_enabled',
          true,
          { reason: 'Tsa Bonno internal test reset mode enabled' }
        )
        if (result?.success === false) throw new Error(result.error || 'Could not enable test mode')
        pushFlash('success', 'Test mode enabled for this lodge. Enabling test mode does not approve a reset — a bound preview is still required.')
      } else {
        const result = await window.api.admin.clearLodgeFeature(selectedLodge.lodge_id, 'test_mode_enabled')
        if (result?.success === false) throw new Error(result.error || 'Could not disable test mode')
        setPreview(null)
        pushFlash('success', 'Test mode disabled for this lodge.')
      }
      // Re-read explicit state; never trust the toggle response as proof.
      await loadLodgeState(selectedLodge)
    } catch (error) {
      pushFlash('error', error?.message || 'Could not update test mode.')
      setFeatureState('error')
      setFeatureError(error?.message || 'Test-mode state could not be confirmed after the update.')
    } finally {
      setLoading(false)
    }
  }

  const runPreview = async () => {
    if (runPreviewLatchRef.current) return
    if (!selectedLodge?.lodge_id) return
    if (!eligibility.canPreview) {
      pushFlash('error', `Preview is blocked (${eligibility.blockedReasons.join(', ')}). No preview was requested.`)
      return
    }
    if (String(form.reason || '').trim().length < 8) {
      pushFlash('error', 'A reset reason of at least 8 characters is required before previewing; the preview binds this exact reason. No preview was requested.')
      return
    }
    runPreviewLatchRef.current = true
    setPreviewLoading(true)
    setPreview(null)
    setOutcome(null)
    try {
      const result = await window.api.admin.getTestDataResetPreview(selectedLodge.lodge_id, {
        mode: form.mode,
        days: Number(form.days || 30),
        reason: form.reason
      })
      if (result?.success === false || result?.error) throw new Error(result.error || 'Could not load preview')
      setPreview(result)
      setForm((current) => ({ ...current, confirmation: '' }))
      if (result?.reset_preview_binding) {
        pushFlash('success', 'Reset preview loaded and bound. Any edit, scope change or new data invalidates it.')
      } else {
        pushFlash('error', 'Preview loaded without a bound preview from the trusted service. Execution stays blocked — restart or update the desktop app, then preview again.')
      }
    } catch (error) {
      pushFlash('error', error?.message || 'Could not load preview.')
    } finally {
      runPreviewLatchRef.current = false
      setPreviewLoading(false)
    }
  }

  const runReset = async () => {
    // Synchronous latch before any await or state update: a second click
    // in the same tick is ignored here, and the trusted service consumes
    // the binding synchronously as the second line of defence.
    if (runResetLatchRef.current) return
    runResetLatchRef.current = true
    try {
    if (!selectedLodge?.lodge_id) return
    if (!binding) {
      pushFlash('error', 'Run Reset is blocked: no bound preview. Preview the impact first.')
      return
    }
    if (!governedContractAvailable) {
      pushFlash('error', 'Run Reset is unavailable: the governed transactional contract is not deployed for this preview. Diagnostics remain available; deploy the governed migration, then preview again. No reset was performed.')
      return
    }
    const validation = validateResetPreviewBinding({
      binding,
      actorId: user?.id || binding.actorId,
      targetId: selectedLodge.lodge_id,
      mode: form.mode,
      days: Number(form.days || 30),
      counts: previewCounts,
      revision: `${preview?.mode || form.mode}|${preview?.cutoff || ''}`,
      auditIdentity: latestAuditIdentity
    })
    if (!validation.ok) {
      setPreview(null)
      setForm((current) => ({ ...current, confirmation: '' }))
      pushFlash('error', `Reset preview is no longer valid (${validation.reasons.join(', ')}). No reset was performed. Preview the impact again.`)
      return
    }
    setRunning(true)
    setOutcome(null)
    try {
      const result = await window.api.admin.runTestDataReset(selectedLodge.lodge_id, {
        lodge_name: selectedLodge.lodge_name,
        mode: form.mode,
        days: Number(form.days || 30),
        reason: form.reason,
        confirmation: form.confirmation,
        preview_binding_id: binding.id
      })
      if (result?.success === false || result?.error) throw new Error(result.error || 'Could not run test reset')
      setPreview(null)
      setForm((current) => ({ ...current, confirmation: '' }))
      setOutcome(result?.refresh_pending
        ? { kind: 'committed_refresh_pending', message: 'Test data reset committed, but local cache refresh is pending. Do not run the reset again; the audit history below is the evidence.' }
        : result?.recovered_from_lost_response
          ? { kind: 'committed', message: 'Test data reset committed and the exact receipt was recovered after a lost response — no second reset was sent. The bound preview was consumed and cannot be replayed.' }
          : { kind: 'committed', message: 'Test data reset committed and audited. The bound preview was consumed and cannot be replayed.' })
      pushFlash('success', 'Test data reset completed.')
      await loadLodgeState(selectedLodge)
    } catch (error) {
      const message = error?.message || 'Could not run test reset.'
      setPreview(null)
      setForm((current) => ({ ...current, confirmation: '' }))
      // A refusal from the trusted service performed no mutations; anything
      // else after dispatch is unknown until the audit history reconciles it.
      setOutcome(message.includes('No reset was performed')
        ? { kind: 'refused', message }
        : { kind: 'unknown', message: `Outcome unknown: ${message} The request may have committed. Do not retry this reset — reload the audit evidence to reconcile.` })
      pushFlash('error', message)
      await loadLodgeState(selectedLodge)
    } finally {
      setRunning(false)
    }
    } finally {
      runResetLatchRef.current = false
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-red-500/30 bg-red-950/40 p-5">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-red-300">Test Reset — isolated surface</p>
        <h3 className="mt-2 text-lg font-bold text-white">Disposable test-data reset</h3>
        <p className="mt-1 max-w-3xl text-sm text-red-100/80">
          Off by default and separate from ordinary search and bulk support. Synthetic disposable fixtures only: eligibility is
          verified by the trusted service, and enabling test mode never by itself approves a reset.
        </p>
      </div>
      <div className="flex gap-5">
      <div className="w-64 shrink-0 bg-gray-800 rounded-xl overflow-hidden">
        <p className="px-4 py-3 text-xs text-gray-400 uppercase tracking-wider border-b border-gray-700">Select Company</p>
        <div className="divide-y divide-gray-700 max-h-[620px] overflow-y-auto">
          {companies.map((company) => (
            <button
              key={company.lodge_id}
              onClick={() => selectLodge(company)}
              className={`w-full px-4 py-3 text-left text-sm transition-colors ${selectedLodge?.lodge_id === company.lodge_id ? 'bg-red-600/20 text-red-200' : 'text-gray-300 hover:bg-gray-700'
                }`}
            >
              <p className="font-medium truncate">{company.lodge_name || '—'}</p>
              <p className="text-xs text-gray-500">{company.lodge_id}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 space-y-5">
        {!selectedLodge ? (
          <div className="bg-gray-800 rounded-xl p-12 text-center text-gray-500">
            <Trash2 size={32} className="mx-auto mb-3 opacity-40" />
            <p>Select a company to manage Tsa Bonno-only test reset controls.</p>
          </div>
        ) : (
          <>
            <div className="rounded-2xl border border-red-500/30 bg-gradient-to-br from-red-950/70 to-gray-900 p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-red-300">Tsa Bonno Internal Tool</p>
                  <h3 className="mt-2 text-xl font-bold text-white">{selectedLodge.lodge_name}</h3>
                  <p className="mt-1 text-sm text-red-100/80">
                    This tool is for demos, QA, and sandbox cleanup only — synthetic disposable fixtures only. It must never be used for live client finance records.
                  </p>
                </div>
                <div className={`rounded-xl px-3 py-2 text-xs font-semibold ${testModeEnabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                  {featureState === 'enabled' ? 'Test mode enabled' : featureState === 'disabled' ? 'Test mode disabled' : featureState === 'error' ? 'Test mode state unknown' : 'Loading test mode state…'}
                </div>
              </div>
              {featureError && <p className="mt-3 text-xs text-red-300">Test-mode state could not be read: {featureError}. Preview and reset stay blocked.</p>}
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => toggleTestMode(true)}
                  disabled={loading || !eligibility.canEnable}
                  className={`px-4 py-2 rounded-lg text-sm font-medium ${btn()} disabled:opacity-50`}
                >
                  Enable Test Mode
                </button>
                <button
                  type="button"
                  onClick={() => toggleTestMode(false)}
                  disabled={loading || !testModeEnabled}
                  className={`px-4 py-2 rounded-lg text-sm font-medium ${btn('ghost')} disabled:opacity-50`}
                >
                  Disable Test Mode
                </button>
                {(featureState === 'error' || featureState === 'unknown' || auditState === 'error') && (
                  <button
                    type="button"
                    onClick={() => loadLodgeState(selectedLodge)}
                    disabled={loading}
                    className={`px-4 py-2 rounded-lg text-sm font-medium ${btn('ghost')} disabled:opacity-50`}
                  >
                    Retry Reading State
                  </button>
                )}
              </div>
              <p className={`mt-3 text-xs ${testModeEnabled ? 'text-emerald-300' : 'text-amber-300'}`}>
                {testModeEnabled
                  ? 'Test mode is currently active for this lodge. Enabling test mode does not approve a reset — execution still requires a bound preview, the confirmation phrase, and a fresh trusted-service check.'
                  : 'Off by default. Enable test mode first; the reset stays locked, and enabling test mode alone never approves a reset.'}
              </p>
            </div>

            {flash && (
              <div className={`rounded-xl px-4 py-3 text-sm font-medium ${flash.type === 'success' ? 'bg-green-500/15 text-green-300 border border-green-500/30' : 'bg-red-500/15 text-red-300 border border-red-500/30'}`}>
                {flash.text}
              </div>
            )}

            {outcome && (
              <div className={`rounded-xl px-4 py-3 text-sm font-medium border ${outcome.kind === 'committed' ? 'bg-green-500/15 text-green-300 border-green-500/30' : outcome.kind === 'committed_refresh_pending' ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-red-500/15 text-red-300 border-red-500/30'}`}>
                <p>{outcome.message}</p>
                {outcome.kind === 'unknown' && (
                  <button type="button" onClick={() => loadLodgeState(selectedLodge)} className="mt-2 rounded-lg border border-red-400/40 bg-gray-900 px-3 py-1 text-xs font-semibold text-red-200 hover:bg-gray-800">
                    Reload Audit Evidence
                  </button>
                )}
              </div>
            )}

            <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
              <div className="bg-gray-800 rounded-xl p-5 space-y-4">
                <div>
                  <h4 className="text-white font-semibold">Reset Plan</h4>
                  <p className="text-sm text-gray-400 mt-1">Preview first, then type the confirmation phrase to execute.</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Field label="Reset Mode">
                    <select className={inp} value={form.mode} onChange={(e) => editForm({ mode: e.target.value })}>
                      <option value="recent_activity">Reset Recent Activity</option>
                      <option value="tagged_test_data">Reset Tagged Test Data</option>
                      <option value="full_demo_reset">Full Demo Lodge Reset</option>
                    </select>
                  </Field>
                  <Field label="Days Window">
                    <input
                      type="number"
                      min="1"
                      className={inp}
                      disabled={form.mode === 'full_demo_reset'}
                      value={form.days}
                      onChange={(e) => editForm({ days: e.target.value })}
                    />
                  </Field>
                </div>

                <Field label="Reason (at least 8 characters; bound by the preview)">
                  <textarea
                    className={inp}
                    rows="3"
                    value={form.reason}
                    onChange={(e) => editForm({ reason: e.target.value })}
                    placeholder="Why this reset is needed"
                  />
                </Field>

                <Field label='Type "RESET TEST DATA" to confirm'>
                  <input
                    className={inp}
                    value={form.confirmation}
                    onChange={(e) => setForm((current) => ({ ...current, confirmation: e.target.value }))}
                    placeholder="RESET TEST DATA"
                  />
                </Field>
                <p className={`text-xs ${confirmationValid ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {confirmationValid
                    ? 'Confirmation accepted. You can now run the reset.'
                    : 'The reset button unlocks only after you type RESET TEST DATA exactly.'}
                </p>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={runPreview}
                    disabled={!eligibility.canPreview || previewLoading || running}
                    className={`px-4 py-2 rounded-lg text-sm font-medium ${btn('ghost')} disabled:opacity-50`}
                  >
                    {previewLoading ? 'Loading Preview…' : 'Preview Impact'}
                  </button>
                  <button
                    type="button"
                    onClick={runReset}
                    disabled={!eligibility.canExecute || running}
                    className="px-4 py-2 rounded-lg text-sm font-medium bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
                  >
                    {running ? 'Running Reset…' : 'Run Reset'}
                  </button>
                </div>
                {!eligibility.canExecute && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                    {previewExpired
                      ? 'The bound preview has expired. Preview the impact again before running the reset.'
                      : preview && !governedContractAvailable
                        ? 'Run Reset is unavailable: preview diagnostics are shown, but the governed transactional contract is not deployed for this preview. Deploy it (and classify this lodge disposable), then preview again.'
                        : `Run Reset is locked (${eligibility.blockedReasons.join(', ')}). Preview first, then type the confirmation phrase exactly.`}
                  </div>
                )}

                {preview && (
                  <div className="rounded-xl border border-gray-700 bg-gray-900/70 p-4">
                    <div className="flex items-center gap-2 text-red-300">
                      <AlertTriangle size={15} />
                      <p className="text-sm font-semibold">Reset impact preview</p>
                    </div>
                    <p className="mt-2 text-xs text-gray-400">
                      Target: {selectedLodge.lodge_name} · Mode: {String(preview.mode || form.mode).replace(/_/g, ' ')} · Days: {Number(form.days || 30)}
                      {binding && <> · Bound preview {maskDiagnosticId(binding.id)} · Expires {fmt(binding.expiresAt)}{previewExpired ? ' (expired — preview again)' : ''}</>}
                      {!binding && ' · No bound preview was issued, so execution stays blocked.'}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">Original financial audit evidence is preserved by the reset; protected exclusions are not deleted. Any edit, scope change or new data invalidates this preview.</p>
                    {!governedContractAvailable && <p className="mt-1 text-xs text-amber-300">Governed transactional contract unavailable for this preview — Run Reset stays locked; these diagnostics are retained only.</p>}
                    <div className="mt-4 grid grid-cols-2 md:grid-cols-3 gap-3">
                      {Object.entries(preview.counts || preview.deleted_counts || {}).map(([key, value]) => (
                        <div key={key} className="rounded-lg bg-gray-800 px-3 py-2">
                          <p className="text-xs uppercase tracking-wide text-gray-500">{key.replace(/_/g, ' ')}</p>
                          <p className="mt-1 text-lg font-semibold text-white">{Number(value || 0)}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-gray-800 rounded-xl p-5 space-y-4">
                <div>
                  <h4 className="text-white font-semibold">Reset Audit</h4>
                  <p className="text-sm text-gray-400 mt-1">Every reset stays logged even after test data is removed.</p>
                </div>
                {auditState === 'error' ? (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-6 text-center text-sm text-red-300">
                    <p>Reset audit history could not be read{auditError ? `: ${auditError}` : ''}. Preview and reset stay blocked until this read succeeds.</p>
                    <button type="button" onClick={() => loadLodgeState(selectedLodge)} disabled={loading} className="mt-3 rounded-lg border border-red-400/40 bg-gray-900 px-3 py-1 text-xs font-semibold text-red-200 hover:bg-gray-800 disabled:opacity-50">
                      Retry Audit Read
                    </button>
                  </div>
                ) : auditState !== 'ok' ? (
                  <div className="rounded-xl border border-dashed border-gray-700 px-4 py-8 text-center text-sm text-gray-500">
                    Loading reset audit history…
                  </div>
                ) : auditRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-gray-700 px-4 py-8 text-center text-sm text-gray-500">
                    No reset runs logged for this lodge yet.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {auditRows.map((row) => (
                      <div key={row.id} className="rounded-xl border border-gray-700 bg-gray-900/60 px-4 py-3">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-semibold text-white">{String(row.reset_mode || '').replace(/_/g, ' ')}</p>
                          <span className="text-xs text-gray-500">{fmt(row.created_at)}</span>
                        </div>
                        <p className="mt-1 text-xs text-gray-400">By {row.triggered_by ? maskDiagnosticId(row.triggered_by) : (row.triggered_by_name || 'System')}</p>
                        {row.reason && <p className="mt-2 text-sm text-gray-300">{row.reason}</p>}
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          {Object.entries(row.deleted_counts || {}).slice(0, 6).map(([key, value]) => (
                            <div key={`${row.id}-${key}`} className="rounded-lg bg-gray-800 px-2.5 py-2">
                              <p className="text-[11px] uppercase tracking-wide text-gray-500">{key.replace(/_/g, ' ')}</p>
                              <p className="mt-1 text-sm font-semibold text-white">{Number(value || 0)}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// Sales CRM — pipeline view
// ════════════════════════════════════════════════════════════════════
/**
 * Expected IPC row view from admin.getMarketingLeads: the main handler calls
 * db.getMarketingLeads, whose query selects `marketing_leads.*`. Fields are
 * based on the table and CRM migrations; the IPC result is not runtime-validated.
 * `country` is retained as unknown because the checked-in table migrations do
 * not establish that column.
 * @typedef {{id: string, lodge_name: string, contact_name: string, email: string, phone?: string|null|undefined, interest?: string|null|undefined, notes?: string|null|undefined, source: string, status: string, stage: string, created_at: string, updated_at?: string|null|undefined, follow_up_at?: string|null|undefined, sales_notes?: string|null|undefined, estimated_value?: number|string|null|undefined, probability?: number|null|undefined, lost_reason?: string|null|undefined, converted_lodge_id?: string|null|undefined, owner_id?: string|null|undefined, currency?: string|null|undefined, crm_version?: number|null|undefined, country?: unknown}} MarketingLeadExpectedData
 * @typedef {{leads?: MarketingLeadExpectedData[]|null|undefined}} MarketingLeadListExpectedData
 * @typedef {{stage?: string, interest?: string}} MarketingLeadFilters
 * @typedef {{stage?: string, follow_up_at?: string, sales_notes?: string, estimated_value?: number|string, probability?: number, lost_reason?: string, owner_id?: string, currency?: string}} MarketingLeadEditForm
 * @typedef {{time: string, action: string, detail: string}} MarketingLeadActivityEntry
 * @typedef {{lead: MarketingLeadExpectedData|null, onClose: () => void, onUpdate: (id: string, stage: string) => Promise<void>}} LeadDrawerProps
 */
const STAGES = [
  { id: 'new', label: 'New', color: 'bg-blue-500/20 text-blue-300', dot: 'bg-blue-400' },
  { id: 'contacted', label: 'Contacted', color: 'bg-amber-500/20 text-amber-300', dot: 'bg-amber-400' },
  { id: 'demo_scheduled', label: 'Demo Scheduled', color: 'bg-purple-500/20 text-purple-300', dot: 'bg-purple-400' },
  { id: 'proposal_sent', label: 'Proposal Sent', color: 'bg-cyan-500/20 text-cyan-300', dot: 'bg-cyan-400' },
  { id: 'won', label: 'Won', color: 'bg-green-500/20 text-green-300', dot: 'bg-green-400' },
  { id: 'lost', label: 'Lost', color: 'bg-red-500/20 text-red-300', dot: 'bg-red-400' }
]

/** @param {LeadDrawerProps} props */
function LeadDrawer({ lead, onClose, onUpdate }) {
  if (!lead) return null
  // CC11: one shared stage normaliser (converted→won, dropped→lost archived).
  const stage = normalizeLeadStage(lead).stage || lead.stage || lead.status || 'new'
  const stageObj = STAGES.find(s => s.id === stage)
  const isOverdue = lead.follow_up_at && new Date(lead.follow_up_at) < new Date() && isLeadWorkStage(lead)

  const activityTimeline = /** @type {MarketingLeadActivityEntry[]} */ ([
    lead.created_at && { time: lead.created_at, action: 'Lead created', detail: `from ${lead.source || 'website'}` },
    lead.updated_at && lead.updated_at !== lead.created_at && { time: lead.updated_at, action: 'Last updated', detail: lead.sales_notes ? 'notes added' : 'details changed' },
    lead.follow_up_at && { time: lead.follow_up_at, action: isOverdue ? 'Follow-up overdue' : 'Follow-up scheduled', detail: new Date(lead.follow_up_at).toLocaleDateString() },
  ].filter(Boolean)).sort((a, b) => new Date(b.time) - new Date(a.time))

  // CC11: these buttons only update the stage. They do not contact the lead
  // or create a calendar appointment, and the labels say so.
  const quickActions = [
    { label: 'Mark Contacted', stage: 'contacted', hidden: stage !== 'new' },
    { label: 'Mark Demo Scheduled', stage: 'demo_scheduled', hidden: !['new', 'contacted'].includes(stage) },
    { label: 'Mark Proposal Prepared', stage: 'proposal_sent', hidden: !['demo_scheduled'].includes(stage) },
    { label: 'Mark Won', stage: 'won', hidden: ['won', 'lost'].includes(stage) },
    { label: 'Mark Lost', stage: 'lost', hidden: ['won', 'lost'].includes(stage) },
  ].filter(a => !a.hidden)

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }} tabIndex={-1} autoFocus>
      <div className="bg-gray-800 rounded-xl w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
          <div>
            <h3 className="text-white font-semibold text-sm">{lead.contact_name}</h3>
            <p className="text-[11px] text-gray-400">{lead.lodge_name} | {lead.email || 'No email'}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white"><X size={16} /></button>
        </div>
        <div className="p-4 space-y-4">
          {/* Stage + Value */}
          <div className="grid grid-cols-3 gap-2">
            <div className={`rounded-lg p-2 text-center border ${stageObj?.color?.split(' ')[0] || 'bg-gray-750'} border-gray-700`}>
              <p className="text-[10px] text-gray-400 uppercase">Stage</p>
              <p className={`text-xs font-semibold ${stageObj?.color?.split(' ')[1] || 'text-white'}`}>{stageObj?.label || stage}</p>
            </div>
            <div className="bg-gray-750 border border-gray-700 rounded-lg p-2 text-center">
              <p className="text-[10px] text-gray-400 uppercase">Value</p>
              <p className="text-xs font-bold text-white">{lead.estimated_value ? `${Number(lead.estimated_value).toLocaleString()}${lead.currency ? ` ${lead.currency}` : ''}` : '—'}</p>
            </div>
            <div className="bg-gray-750 border border-gray-700 rounded-lg p-2 text-center">
              <p className="text-[10px] text-gray-400 uppercase">Probability</p>
              <p className="text-xs font-bold text-white">{lead.probability || 0}%</p>
            </div>
          </div>

          {/* Quick Actions */}
          {quickActions.length > 0 && (
            <div>
              <p className="text-[10px] text-gray-500 uppercase mb-2">Quick Actions</p>
              <p className="text-[11px] text-gray-500 mb-2">Stage-only updates — no message is sent and no calendar invite is created. Won and Lost go through the same validation as the editor.</p>
              <div className="flex flex-wrap gap-2">
                {quickActions.map(a => (
                  <button key={a.stage} onClick={() => onUpdate(lead.id, a.stage)}
                    className="text-[11px] px-3 py-1.5 rounded-lg bg-purple-600/20 text-purple-300 hover:bg-purple-600/40 transition-colors border border-purple-500/30">
                    {a.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Contact info */}
          <div className="border-t border-gray-700 pt-3">
            <p className="text-[10px] text-gray-500 uppercase mb-2">Contact Details</p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div><span className="text-gray-500">Phone:</span> <span className="text-white">{lead.phone || '—'}</span></div>
              <div><span className="text-gray-500">Source:</span> <span className="text-white">{lead.source || 'website'}</span></div>
              <div><span className="text-gray-500">Interest:</span> <span className="text-white">{lead.interest || '—'}</span></div>
              <div><span className="text-gray-500">Country:</span> <span className="text-white">{lead.country || '—'}</span></div>
            </div>
          </div>

          {/* Sales notes */}
          {lead.sales_notes && (
            <div className="border-t border-gray-700 pt-3">
              <p className="text-[10px] text-gray-500 uppercase mb-1">Sales Notes</p>
              <p className="text-xs text-gray-300 bg-gray-750 rounded-lg p-2 whitespace-pre-wrap">{lead.sales_notes}</p>
            </div>
          )}

          {/* Lost reason */}
          {lead.lost_reason && (
            <div className="bg-red-950/30 border border-red-900/40 rounded-lg p-3">
              <p className="text-[10px] text-red-400 uppercase mb-1">Lost Reason</p>
              <p className="text-xs text-red-300">{lead.lost_reason}</p>
            </div>
          )}

          {/* Activity Timeline */}
          <div className="border-t border-gray-700 pt-3">
            <p className="text-[10px] text-gray-500 uppercase mb-2">Activity Timeline</p>
            <div className="space-y-2">
              {activityTimeline.map((item, i) => (
                <div key={i} className="flex items-start gap-2 text-xs">
                  <div className="w-1.5 h-1.5 rounded-full bg-purple-400 mt-1.5 shrink-0" />
                  <div>
                    <p className="text-white font-medium">{item.action}</p>
                    <p className="text-[10px] text-gray-500">{item.detail} | {new Date(item.time).toLocaleDateString()}</p>
                  </div>
                </div>
              ))}
              {activityTimeline.length === 0 && (
                <p className="text-[11px] text-gray-500">No activity recorded yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Leads({ companies = [], initialOpenLeadId = null } = {}) {
  const { user } = useAuth()
  const [leads, setLeads] = useState(/** @type {MarketingLeadExpectedData[]} */ ([]))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(/** @type {string|null} */ (null))
  const [filterStage, setFilterStage] = useState('')
  const [filterInterest, setFilterInterest] = useState('')
  const [updating, setUpdating] = useState(/** @type {string|null} */ (null))
  const [viewMode, setViewMode] = useState('table') // table | pipeline
  const [editingLead, setEditingLead] = useState(/** @type {MarketingLeadExpectedData|null} */ (null))
  // CC11: one reducer owns the whole edit draft (stage, follow-up + zone,
  // owner, probability, value/currency, notes, lost reason, customer link).
  const [editDraft, dispatchEditRaw] = useReducer(reduceLeadEdit, undefined, () => createLeadEditState(null))
  const leadDraftRef = useRef(editDraft)
  const leadWriterRef = useRef(/** @type {ReturnType<typeof createLeadDraftWriter>|null} */ (null))
  const leadDraftGeneration = useRef(0)
  const [leadDraftReady, setLeadDraftReady] = useState(false)
  const [leadDraftBusy, setLeadDraftBusy] = useState(false)
  const [leadDraftError, setLeadDraftError] = useState('')
  const leadOperator = String(user?.id || '')
  useEffect(() => {
    leadDraftGeneration.current++
    leadWriterRef.current = null
    setEditingLead(null); setLeadDraftReady(false); setLeadDraftBusy(false); setLeadDraftError('')
    return () => { leadDraftGeneration.current++ }
  }, [leadOperator])
  /** @param {Parameters<typeof reduceLeadEdit>[1]} action */
  const dispatchEdit = (action) => {
    const next = reduceLeadEdit(leadDraftRef.current, action)
    leadDraftRef.current = next; dispatchEditRaw(action)
    const writer = leadWriterRef.current, generation = leadDraftGeneration.current
    if (writer && next.leadId) void writer.write(encodeLeadDraft(next)).then(() => {
      if (generation === leadDraftGeneration.current) setLeadDraftError('')
    }).catch(error => {
      if (generation === leadDraftGeneration.current) setLeadDraftError(error?.message || 'The protected draft could not be saved.')
    })
  }
  const [saveError, setSaveError] = useState('')
  const [saveNotice, setSaveNotice] = useState('')
  const [selectedLead, setSelectedLead] = useState(/** @type {MarketingLeadExpectedData|null} */ (null))
  const [showHistory, setShowHistory] = useState(false)
  const [historySearch, setHistorySearch] = useState('')
  const [dismissedOverdueKeys, setDismissedOverdueKeys] = useState(/** @type {string[]} */ ([]))

  const leadsReadGuardRef = useRef(null)
  if (!leadsReadGuardRef.current) leadsReadGuardRef.current = createScopedReadGuard()

  const load = useCallback(async () => {
    const filters = /** @type {MarketingLeadFilters} */ ({})
    if (filterStage) filters.stage = filterStage
    if (filterInterest) filters.interest = filterInterest
    const request = leadsReadGuardRef.current.begin(`leads:${filters.stage || ''}|${filters.interest || ''}`)
    setLoading(true)
    setError(null)
    const decoded = await callDecodedAdminApi('getMarketingLeads', [filters], ADMIN_READ_SPECS.getMarketingLeads)
    // A stale response (scope changed or component closed) applies nothing,
    // including its loading transition.
    if (!leadsReadGuardRef.current.isCurrent(request)) return
    if (!decoded.ok) {
      setError(decoded.error.message || 'Failed to load leads')
    } else {
      // CC11: keep dropped leads in state for the searchable archive;
      // active views derive from activeLeads below instead of losing them.
      setLeads(/** @type {MarketingLeadExpectedData[]} */ (decoded.value))
    }
    setLoading(false)
  }, [filterStage, filterInterest])

  useEffect(() => { load() }, [load])
  useEffect(() => () => { leadsReadGuardRef.current.invalidate() }, [])

  // CC05: a search-opened lead ID opens its drawer once loaded.
  const openedLeadFromSearchRef = useRef(/** @type {string|null} */ (null))
  useEffect(() => {
    if (!initialOpenLeadId || openedLeadFromSearchRef.current === String(initialOpenLeadId)) return
    const match = leads.find((l) => String(l.id) === String(initialOpenLeadId))
    if (match) { openedLeadFromSearchRef.current = String(initialOpenLeadId); setSelectedLead(match) }
  }, [initialOpenLeadId, leads])

  // CC11 derived views: active pipeline excludes archived (dropped) rows;
  // counts come from the shared summary so every surface agrees.
  const activeLeads = leads.filter(l => !normalizeLeadStage(l).archived)
  const leadSummary = summarizeLeads(leads)
  const archivedHistory = filterLeadHistory(leads, historySearch)
  const interestOptions = [...new Set(activeLeads.map(l => String(l.interest || '').trim()).filter(Boolean))].sort()
  const knownCustomerIds = companies.map(c => String(c.lodge_id || c.id || '')).filter(Boolean)

  const { sorted: sortedLeads, sortKey: leadSortKey, sortDir: leadSortDir, toggleSort: toggleLeadSort } = useTableSort(activeLeads, 'created_at', 'desc')

  const { page: leadPage, setPage: setLeadPage, totalPages: leadTotalPages, paginated: paginatedLeads } = usePagination(sortedLeads)

  /**
   * One save path for the table select, drawer quick actions and the editor.
   * The returned envelope is checked before anything is claimed saved; on
   * failure the editor and draft stay exactly as typed for a safe retry.
   * @param {string} id @param {Record<string, unknown>} payload @param {{closeDrawer?: boolean}} [opts]
   * @returns {Promise<boolean>}
   */
  const saveLeadPayload = async (id, payload, opts = {}) => {
    if (!Number.isSafeInteger(payload.expected_version) || Number(payload.expected_version) < 1) {
      setSaveError('A verified lead revision is unavailable. Refresh the lead before saving.')
      if (opts.closeDrawer) setSelectedLead(null)
      return false
    }
    setUpdating(id)
    setSaveError('')
    try {
      const result = await window.api.admin.updateLeadCrm(id, payload)
      const confirmed = isLeadSaveConfirmed(result, id)
      if (!confirmed.ok) {
        setSaveError(confirmed.message)
        // Refresh the list so the prior authoritative stage stays visible;
        // the open draft is untouched by load(). A drawer quick action has
        // no draft to keep, so close it rather than hide the refusal.
        if (opts.closeDrawer) setSelectedLead(null)
        await load()
        return false
      }
      setSaveNotice(`Lead saved — confirmed by the server row${confirmed.row.updated_at ? ` updated ${new Date(/** @type {string} */ (confirmed.row.updated_at)).toLocaleString()}` : ''}.`)
      if (opts.closeDrawer) setSelectedLead(null)
      await load()
      return true
    } catch (e) {
      setSaveError(`${(/** @type {Error|null|undefined} */ (e))?.message || 'Lead save failed.'} Your draft is kept — retry when ready.`)
      if (opts.closeDrawer) setSelectedLead(null)
      await load()
      return false
    } finally { setUpdating(null) }
  }

  /** @param {string} id @param {string} stage @param {{closeDrawer?: boolean}} [opts] */
  const updateStage = async (id, stage, opts = {}) => {
    const lead = leads.find(l => String(l.id) === String(id))
    if (!lead) return
    // Quick stage changes run the same validation as the editor: Won needs
    // a verified customer link and Lost needs a reason, so those two are
    // refused here with directions to the editor instead of saving anyway.
    const draft = reduceLeadEdit(createLeadEditState(/** @type {Record<string, unknown>} */ (lead)), { type: 'stage', stage })
    const validation = validateLeadEdit(draft, { knownCustomerIds })
    if (!validation.ok) {
      const first = Object.values(validation.errors)[0] || 'That stage change is not allowed.'
      setSaveError(stage === 'won' || stage === 'lost' ? `${first} Open Edit to complete it.` : first)
      // Close the drawer so the refusal is visible, not hidden behind it.
      if (opts.closeDrawer) setSelectedLead(null)
      return
    }
    await saveLeadPayload(id, buildLeadUpdatePayload(draft), opts)
  }

  const saveCrm = async () => {
    if (!editingLead || !leadDraftReady || leadDraftBusy || !leadWriterRef.current || editConflict.conflict) return
    const validation = validateLeadEdit(editDraft, { knownCustomerIds })
    if (!validation.ok) {
      setSaveError(Object.values(validation.errors).join(' '))
      return
    }
    const writer = leadWriterRef.current, generation = leadDraftGeneration.current
    setLeadDraftBusy(true)
    try {
      await writer.write(encodeLeadDraft(leadDraftRef.current))
      if (generation !== leadDraftGeneration.current) return
      if (await saveLeadPayload(editingLead.id, buildLeadUpdatePayload(leadDraftRef.current))) {
        try { await writer.write('') } catch {
          setSaveNotice('Lead saved. The protected draft could not be cleared. Reopen and review its revision before further changes.')
        }
        if (generation !== leadDraftGeneration.current) return
        setEditingLead(null); leadWriterRef.current = null; setLeadDraftReady(false)
      }
    } catch (error) {
      if (generation === leadDraftGeneration.current) setLeadDraftError(error?.message || 'The protected draft could not be saved.')
    } finally { if (generation === leadDraftGeneration.current) setLeadDraftBusy(false) }
    // On failure: editor + draft stay open and editable for retry (CC11-A).
  }

  /** @param {MarketingLeadExpectedData} lead */
  const startEdit = async (lead) => {
    const generation = ++leadDraftGeneration.current
    setEditingLead(lead)
    setSaveError(''); setLeadDraftError(''); setLeadDraftReady(false); setLeadDraftBusy(true); leadWriterRef.current = null
    try {
      const stored = await window.api.admin.getLeadDraft(lead.id)
      if (generation !== leadDraftGeneration.current) return
      const draft = decodeLeadDraft(stored?.text || '', lead.id) || createLeadEditState(/** @type {Record<string, unknown>} */ (lead))
      leadDraftRef.current = draft
      dispatchEditRaw({ type: 'init', lead: /** @type {Record<string, unknown>} */ (lead) })
      // Restore the exact saved base revision along with the edited fields.
      dispatchEditRaw({ type: 'restore', draft })
      leadWriterRef.current = createLeadDraftWriter(lead.id, stored?.revision || 0, stored?.text || '', window.api.admin.saveLeadDraft)
      setLeadDraftReady(true)
    } catch (error) {
      if (generation === leadDraftGeneration.current) setLeadDraftError(error?.message || 'The protected lead draft could not be opened.')
    } finally { if (generation === leadDraftGeneration.current) setLeadDraftBusy(false) }
  }
  const closeLeadEdit = async () => {
    if (leadDraftBusy) return
    if (!leadDraftReady || !leadWriterRef.current) { ++leadDraftGeneration.current; setEditingLead(null); return }
    const generation = leadDraftGeneration.current
    setLeadDraftBusy(true)
    try {
      await leadWriterRef.current.write(encodeLeadDraft(leadDraftRef.current))
      if (generation !== leadDraftGeneration.current) return
      ++leadDraftGeneration.current; leadWriterRef.current = null; setEditingLead(null); setLeadDraftReady(false)
    } catch (error) {
      if (generation === leadDraftGeneration.current) setLeadDraftError(error?.message || 'The protected draft could not be saved.')
    } finally { if (generation === leadDraftGeneration.current || !leadWriterRef.current) setLeadDraftBusy(false) }
  }

  /** @param {string} s */
  const stageColor = (s) => STAGES.find(st => st.id === s)?.color || 'bg-gray-500/20 text-gray-300'

  // Past-due follow-ups surface once per lead+instant until dismissed here.
  const allOverdueFollowUps = dedupeOverdueFollowUps(activeLeads)
  const overdueFollowUps = allOverdueFollowUps.filter(l => !dismissedOverdueKeys.includes(`${l.id}|${l.follow_up_at}`))
  const freshEditRow = editingLead ? leads.find(l => String(l.id) === String(editingLead.id)) : null
  const editConflict = editingLead && freshEditRow ? leadEditConflict(editDraft, freshEditRow) : { conflict: false, message: '' }
  const reviewCurrentLead = () => {
    if (!freshEditRow || !editConflict.conflict || !leadDraftReady) return
    try {
      const current = createLeadEditState(/** @type {Record<string, unknown>} */ (freshEditRow))
      const next = rebaseLeadDraft(leadDraftRef.current, current)
      leadDraftRef.current = next; dispatchEditRaw({ type: 'restore', draft: next })
      const writer = leadWriterRef.current, generation = leadDraftGeneration.current
      if (writer) void writer.write(encodeLeadDraft(next)).then(() => {
        if (generation === leadDraftGeneration.current) setLeadDraftError('')
      }).catch(error => { if (generation === leadDraftGeneration.current) setLeadDraftError(error?.message || 'The protected draft could not be saved.') })
    } catch (error) { setLeadDraftError(error?.message || 'The current lead could not be verified.') }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <TrendingUp className="text-purple-400" size={20} />
          <h2 className="text-white font-semibold text-lg">Sales Pipeline</h2>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setViewMode(v => v === 'table' ? 'pipeline' : 'table')}
            className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors">
            {viewMode === 'table' ? 'Pipeline View' : 'Table View'}
          </button>
          <button onClick={load} className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors">
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertCircle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{error}</p>
          <button onClick={load} className="text-xs text-red-400 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}

      {saveNotice && (
        <div className="bg-green-950/30 border border-green-900/40 rounded-xl p-3 flex items-center gap-3" role="status">
          <CheckCircle size={14} className="text-green-400 shrink-0" />
          <p className="text-green-300 text-xs flex-1">{saveNotice}</p>
          <button onClick={() => setSaveNotice('')} className="text-xs text-green-400 hover:text-white underline">Dismiss</button>
        </div>
      )}
      {saveError && !editingLead && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertCircle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{saveError}</p>
          <button onClick={() => setSaveError('')} className="text-xs text-red-400 hover:text-white underline">Dismiss</button>
        </ErrorNotice>
      )}

      {/* Overdue follow-ups — surfaced once per lead+instant until dismissed */}
      {overdueFollowUps.length > 0 && (
        <div className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold text-amber-400">{overdueFollowUps.length} overdue follow-up(s)</p>
            <button onClick={() => setDismissedOverdueKeys(prev => [...prev, ...overdueFollowUps.map(l => `${l.id}|${l.follow_up_at}`)])}
              className="text-[11px] text-amber-300 hover:text-white underline shrink-0">Dismiss for this session</button>
          </div>
          <p className="text-[11px] text-amber-300/70">{overdueFollowUps.map(l => l.contact_name || l.lodge_name).join(', ')}</p>
        </div>
      )}
      {leadSummary.reviewCount > 0 && (
        <p className="text-[11px] text-amber-300" role="status">{leadSummary.reviewCount} lead(s) have an unrecognised stage and need review — they are excluded from pipeline counts until reconciled.</p>
      )}

      {/* Pipeline summary cards */}
      {viewMode === 'pipeline' && (
        <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
          {STAGES.map(s => {
            const stageLeads = activeLeads.filter(l => normalizeLeadStage(l).stage === s.id)
            const totalVal = stageLeads.reduce((sum, l) => sum + (Number(l.estimated_value) || 0), 0)
            return (
              <div key={s.id} className={`rounded-xl p-3 ${s.color.split(' ')[0]} border border-transparent`}>
                <p className="text-[10px] uppercase font-semibold">{s.label}</p>
                <p className="text-xl font-bold">{stageLeads.length}</p>
                {totalVal > 0 && <p className="text-[10px] opacity-70">{totalVal.toLocaleString()}</p>}
              </div>
            )
          })}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setFilterStage('')}
          className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${!filterStage ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
          All ({activeLeads.length})
        </button>
        {STAGES.map(s => (
          <button key={s.id} onClick={() => setFilterStage(s.id)}
            className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${filterStage === s.id ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
            {s.label} ({leadSummary.counts[s.id] || 0})
          </button>
        ))}
        <div className="w-px h-5 bg-gray-700" />
        <label htmlFor="lead-interest-filter" className="text-xs text-gray-400">Interest</label>
        <select id="lead-interest-filter" value={filterInterest} onChange={e => setFilterInterest(e.target.value)}
          className="text-xs bg-gray-800 border border-gray-700 text-gray-300 rounded-lg px-2 py-1.5 focus:outline-none">
          <option value="">All interests</option>
          {interestOptions.map(interest => <option key={interest} value={interest}>{interest}</option>)}
        </select>
        <button onClick={() => setShowHistory(v => !v)}
          className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${showHistory ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
          Archived history ({leadSummary.archivedCount})
        </button>
      </div>

      {showHistory && (
        <div className="bg-gray-800 border border-gray-700 rounded-xl p-4 space-y-3" role="group" aria-label="Archived dropped leads">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold text-white">Archived dropped leads</p>
            <label htmlFor="lead-history-search" className="text-xs text-gray-400">Search archive</label>
            <input id="lead-history-search" type="search" value={historySearch} onChange={e => setHistorySearch(e.target.value)} placeholder="Name, company or email…"
              className="text-xs bg-gray-900 border border-gray-700 text-white rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-purple-500" />
          </div>
          {archivedHistory.length === 0 ? (
            <p className="text-[11px] text-gray-500">No archived dropped leads match this search.</p>
          ) : (
            <div className="divide-y divide-gray-700">
              {archivedHistory.map(l => (
                <div key={l.id} className="py-2 flex flex-wrap items-baseline gap-x-3 text-xs">
                  <span className="text-white font-medium">{l.contact_name}</span>
                  <span className="text-gray-400">{l.lodge_name}</span>
                  <span className="text-gray-500">{l.email}</span>
                  <span className="text-red-300">Lost (archived)</span>
                  {l.lost_reason && <span className="text-gray-500">{l.lost_reason}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Table view */}
      {viewMode === 'table' && (
        <div className="bg-gray-800 rounded-xl overflow-hidden">
          {loading ? (
            <div className="px-6 py-16 text-center text-gray-500 animate-pulse">Loading pipeline...</div>
          ) : paginatedLeads.length === 0 ? (
            <div className="px-6 py-16 text-center text-gray-500">
              <TrendingUp size={32} className="mx-auto mb-3 opacity-40" />
              <p>No leads found.</p>
              <p className="text-xs text-gray-500 mt-1">Leads are created from upgrade requests or imported manually.</p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-900 text-gray-400 text-xs uppercase">
                <tr>
                  <SortableHeader label="Contact" sortKey="contact_name" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Lodge" sortKey="lodge_name" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Stage" sortKey="stage" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Value" sortKey="estimated_value" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Follow-up" sortKey="follow_up_at" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Interest" sortKey="interest" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <SortableHeader label="Source" sortKey="source" currentSortKey={leadSortKey} currentSortDir={leadSortDir} onToggle={toggleLeadSort} />
                  <th className="px-4 py-3 text-left">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-700">
                {paginatedLeads.map(lead => {
                  const stage = normalizeLeadStage(lead).stage || 'new'
                  return (
                    <tr key={lead.id} className="hover:bg-gray-750 cursor-pointer" onClick={() => setSelectedLead(lead)}>
                      <td className="px-4 py-3">
                        <p className="text-white font-medium">{lead.contact_name}</p>
                        <p className="text-[10px] text-gray-500">{lead.email}</p>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-300">{lead.lodge_name}</td>
                      <td className="px-4 py-3">
                        <select className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border-0 cursor-pointer ${stageColor(stage)} ${updating === lead.id ? 'opacity-50' : ''}`}
                          value={stage} disabled={updating === lead.id}
                          onChange={(e) => updateStage(lead.id, e.target.value)}>
                          {STAGES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                        </select>
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-300">{lead.estimated_value ? `${Number(lead.estimated_value).toLocaleString()}${lead.currency ? ` ${lead.currency}` : ''}` : '—'}</td>
                      <td className="px-4 py-3 text-xs">
                        {lead.follow_up_at ? (
                          <span className={new Date(lead.follow_up_at) < new Date() ? 'text-red-400' : 'text-gray-300'}>
                            {new Date(lead.follow_up_at).toLocaleDateString()}
                          </span>
                        ) : <span className="text-gray-600">—</span>}
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-400">{lead.interest || '—'}</td>
                      <td className="px-4 py-3 text-[10px] text-gray-500">{lead.source || 'website'}</td>
                      <td className="px-4 py-3">
                        <button onClick={(e) => { e.stopPropagation(); startEdit(lead) }} className="text-xs text-purple-400 hover:text-purple-300">Edit</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Pipeline (kanban) view */}
      {viewMode === 'pipeline' && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {STAGES.map(s => {
            const stageLeads = activeLeads.filter(l => normalizeLeadStage(l).stage === s.id)
            return (
              <div key={s.id} className="bg-gray-800 rounded-xl p-3">
                <p className={`text-xs font-semibold uppercase mb-2 ${s.color.split(' ')[1]}`}>{s.label} ({stageLeads.length})</p>
                <div className="space-y-2 max-h-96 overflow-y-auto">
                  {stageLeads.map(lead => (
                    <div key={lead.id} className="bg-gray-750 border border-gray-700 rounded-lg p-2 cursor-pointer hover:border-gray-600" onClick={() => startEdit(lead)}>
                      <p className="text-xs text-white font-medium truncate">{lead.contact_name}</p>
                      <p className="text-[10px] text-gray-500 truncate">{lead.lodge_name}</p>
                      {lead.estimated_value > 0 && <p className="text-[10px] text-green-400 mt-1">{Number(lead.estimated_value).toLocaleString()}{lead.currency ? ` ${lead.currency}` : ''}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Pagination page={leadPage} totalPages={leadTotalPages} onPageChange={setLeadPage} />

      {/* Edit modal */}
      {editingLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => void closeLeadEdit()}>
          <div className="bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl p-6 w-[480px] max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-base font-semibold text-white">Edit Lead: {editingLead.contact_name}</h3>
              <button onClick={() => void closeLeadEdit()} disabled={leadDraftBusy} aria-label="Close and keep draft" className="text-gray-500 hover:text-gray-300"><X size={16} /></button>
            </div>
            <div className="space-y-4">
              {!leadDraftReady && <p role="status" className="text-xs text-gray-300">{leadDraftBusy ? 'Opening protected local draft…' : 'Protected draft unavailable. Close and reopen to retry.'}</p>}
              {leadDraftError && <p role="alert" className="text-xs text-red-300">{leadDraftError}</p>}
              {editConflict.conflict && (
                <div className="bg-amber-950/30 border border-amber-900/40 rounded-lg p-3" role="alert">
                  <p className="text-amber-300 text-xs">{editConflict.message}</p>
                  {freshEditRow && <>
                    <p className="text-xs text-gray-300 whitespace-pre-wrap">Current revision {freshEditRow.crm_version ?? 'unknown'} · Stage {freshEditRow.stage || freshEditRow.status} · Owner {freshEditRow.owner_id || 'unassigned'} · Follow-up {freshEditRow.follow_up_at || 'none'} · Value {freshEditRow.estimated_value ?? 'unknown'} {freshEditRow.currency || ''} · Probability {freshEditRow.probability ?? 'unknown'} · Customer {freshEditRow.converted_lodge_id || 'none'} · Lost reason {freshEditRow.lost_reason || 'none'} · Notes {freshEditRow.sales_notes || 'none'}</p>
                    <button type="button" className="text-xs text-purple-300 underline" disabled={!leadDraftReady || leadDraftBusy || !freshEditRow.crm_version} onClick={reviewCurrentLead}>Use reviewed current revision with these edits</button>
                  </>}
                </div>
              )}
              {saveError && (
                <div className="bg-red-950/30 border border-red-900/40 rounded-lg p-3" role="alert">
                  <p className="text-red-300 text-xs">{saveError} Your draft is kept — correct it and retry, or cancel.</p>
                </div>
              )}
              <fieldset disabled={!leadDraftReady || leadDraftBusy} className="space-y-4">
              <p className="text-xs text-gray-400">Edits are saved in protected local storage until the lead save is confirmed.</p>
              <div>
                <label htmlFor="lead-edit-stage" className="text-xs text-gray-400 block mb-1">Stage</label>
                <select id="lead-edit-stage" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                  value={editDraft.stage} onChange={e => dispatchEdit({ type: 'stage', stage: e.target.value })}>
                  {STAGES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
                <p className="text-[11px] text-gray-500 mt-1">Stage-only changes do not send messages or create calendar appointments.</p>
              </div>
              <div>
                <label htmlFor="lead-edit-owner" className="text-xs text-gray-400 block mb-1">Owner</label>
                <select id="lead-edit-owner" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                  value={editDraft.owner_id} onChange={e => dispatchEdit({ type: 'field', field: 'owner_id', value: e.target.value })}>
                  <option value="">Unassigned</option>
                  {editDraft.owner_id && String(user?.id || '') !== editDraft.owner_id && (
                    <option value={editDraft.owner_id}>Current owner ({editDraft.owner || editDraft.owner_id})</option>
                  )}
                  {user?.id && <option value={String(user.id)}>Assign to me ({String(user.email || 'signed-in master admin')})</option>}
                </select>
                <p className="text-[11px] text-gray-500 mt-1">The owner is saved on the lead once the database lead update is applied; until then owner changes are refused with your draft kept.</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="lead-edit-follow-up" className="text-xs text-gray-400 block mb-1">Follow-up Date &amp; Time</label>
                  <input id="lead-edit-follow-up" type="datetime-local" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.follow_up_at} onChange={e => dispatchEdit({ type: 'field', field: 'follow_up_at', value: e.target.value })} />
                </div>
                <div>
                  <label htmlFor="lead-edit-timezone" className="text-xs text-gray-400 block mb-1">Follow-up Time Zone (required)</label>
                  <input id="lead-edit-timezone" type="text" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.follow_up_timezone} onChange={e => dispatchEdit({ type: 'field', field: 'follow_up_timezone', value: e.target.value })} placeholder="Africa/Gaborone" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="lead-edit-value" className="text-xs text-gray-400 block mb-1">Estimated Value</label>
                  <input id="lead-edit-value" type="number" min="0" step="any" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.estimated_value} onChange={e => dispatchEdit({ type: 'field', field: 'estimated_value', value: Number(e.target.value) })} />
                </div>
                <div>
                  <label htmlFor="lead-edit-currency" className="text-xs text-gray-400 block mb-1">Currency</label>
                  <input id="lead-edit-currency" type="text" maxLength={3} className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2 uppercase"
                    value={editDraft.currency} onChange={e => dispatchEdit({ type: 'field', field: 'currency', value: e.target.value.toUpperCase() })} placeholder="BWP" />
                </div>
                <div>
                  <label htmlFor="lead-edit-probability" className="text-xs text-gray-400 block mb-1">Probability (%)</label>
                  <input id="lead-edit-probability" type="number" min="0" max="100" step="1" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.probability} onChange={e => dispatchEdit({ type: 'field', field: 'probability', value: Number(e.target.value) })} />
                </div>
              </div>
              <p className="text-[11px] text-gray-500">Currency is stored on the lead with the amount once the database lead update is applied; until then currency changes refuse the save with your draft kept.</p>
              <div>
                <label htmlFor="lead-edit-notes" className="text-xs text-gray-400 block mb-1">Sales Notes</label>
                <textarea id="lead-edit-notes" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2 h-20"
                  value={editDraft.sales_notes} onChange={e => dispatchEdit({ type: 'field', field: 'sales_notes', value: e.target.value })} />
              </div>
              {editDraft.stage === 'won' && (
                <div>
                  <label htmlFor="lead-edit-customer" className="text-xs text-gray-400 block mb-1">Linked Customer Company (required to mark Won)</label>
                  <select id="lead-edit-customer" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.converted_lodge_id} onChange={e => dispatchEdit({ type: 'field', field: 'converted_lodge_id', value: e.target.value })}>
                    <option value="">Choose the verified customer company…</option>
                    {companies.map(c => (
                      <option key={c.lodge_id || c.id} value={c.lodge_id || c.id}>{c.lodge_name || c.lodge_id || c.id}</option>
                    ))}
                  </select>
                </div>
              )}
              {editDraft.stage === 'lost' && (
                <div>
                  <label htmlFor="lead-edit-lost-reason" className="text-xs text-gray-400 block mb-1">Lost Reason (required)</label>
                  <input id="lead-edit-lost-reason" type="text" className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg px-3 py-2"
                    value={editDraft.lost_reason} onChange={e => dispatchEdit({ type: 'field', field: 'lost_reason', value: e.target.value })} />
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button onClick={saveCrm} disabled={!!updating || !leadDraftReady || leadDraftBusy || editConflict.conflict}
                  className="flex-1 bg-purple-600 hover:bg-purple-500 text-white text-sm font-medium py-2 rounded-lg transition-colors disabled:opacity-50">
                  {updating ? 'Saving...' : 'Save'}
                </button>
                <button onClick={() => void closeLeadEdit()}
                  className="px-4 bg-gray-700 hover:bg-gray-600 text-gray-300 text-sm py-2 rounded-lg transition-colors">
                  Close, keep draft
                </button>
              </div>
              </fieldset>
            </div>
          </div>
        </div>
      )}

      {selectedLead && (
        <LeadDrawer lead={selectedLead} onClose={() => setSelectedLead(null)}
          onUpdate={(id, stage) => updateStage(id, stage, { closeDrawer: true })} />
      )}
    </div>
  )
}

export default function AdminCentral() {
  const { logout, user, authRuntimeStatus } = useAuth()
  const authorized = Boolean(user?.id) && (!authRuntimeStatus || ['authenticated', 'offline_trusted'].includes(authRuntimeStatus.status))
  const scopeKey = JSON.stringify([user?.id || null, user?.lodge_id || null, user?.role || null,
    authRuntimeStatus?.generation ?? null, authRuntimeStatus?.status ?? null])
  const readFence = useRef(createCcReadFence())
  readFence.current.setScope(scopeKey)
  const [publishedScope, setPublishedScope] = useState(null)
  // section/setSection derive from the CC03 route reducer above.
  const [companies, setCompanies] = useState(/** @type {AdminCompanyRecord[]} */ ([]))
  const [licenses, setLicenses] = useState(/** @type {AdminDashboardLicense[]} */ ([]))
  const [tickets, setTickets] = useState(/** @type {AdminDashboardSupportTicket[]} */ ([]))
  const [activityLogs, setActivityLogs] = useState(/** @type {AdminDashboardActivityLog[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [loadWarnings, setLoadWarnings] = useState(null)
  const [routeState, dispatchRoute] = useReducer(reduceCcRoute, undefined, () => createInitialRouteState('dashboard'))
  const section = legacySectionForRoute(routeState.route)
  const setSection = useCallback((s) => dispatchRoute({ type: 'NAVIGATE', section: s }), [])
  const viewClient360 = routeState.route.recordType === 'company'
    ? (companies.find((c) => String(c.lodge_id || c.id || '') === String(routeState.route.recordId)) || null)
    : null
  const openCompanyRecord = useCallback((company) => {
    const id = company?.lodge_id || company?.id
    if (id) dispatchRoute({ type: 'OPEN_RECORD', recordType: 'company', recordId: String(id) })
  }, [])
  const [searchOpen, setSearchOpen] = useState(false)
  const openSearchResult = useCallback((result) => {
    const action = routeActionForResult(result)
    setSearchOpen(false)
    if (action) dispatchRoute(action)
  }, [])
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [connected, setConnected] = useState(true)
  const [reauthVerified, setReauthVerified] = useState(false)
  const [reauthExpiresAt, setReauthExpiresAt] = useState(null)
  const [reauthNowMs, setReauthNowMs] = useState(() => Date.now())
  const [showReauth, setShowReauth] = useState(false)
  const [reauthPassword, setReauthPassword] = useState('')
  const [reauthLoading, setReauthLoading] = useState(false)
  const [reauthError, setReauthError] = useState('')
  // Expose navigate for Dashboard quick actions
  useEffect(() => { window.__adminNavigate = (s) => dispatchRoute({ type: 'NAVIGATE', section: s }); return () => { delete window.__adminNavigate } }, [])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKey = (e) => {
      // CC05: Ctrl+K opens search as an overlay over the current record;
      // it must not navigate away. The /search section stays in the sidebar.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault()
        setSearchOpen(true)
        return
      }
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); dispatchRoute({ type: 'BACK' }); return }
      if (e.key === '?') { e.preventDefault(); setShowShortcuts(true); return }
      const sectionMap = { '1': 'dashboard', '2': 'companies', '3': 'licensing', '4': 'finance', '5': 'client-desk', '6': 'communications', '7': 'platform', '8': 'activity', '9': 'tools' }
      if (sectionMap[e.key]) { e.preventDefault(); setSection(sectionMap[e.key]) }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [])

  const loadAll = useCallback(async () => {
    // A later refresh, sign-out or workspace switch invalidates this response.
    if (!authorized || !readFence.current.hasScope(scopeKey)) return
    const ticket = readFence.current.begin()
    setLoading(true)
    setLoadError(null)
    setLoadWarnings(null)
    try {
      const { data, errors } = await safeLoadAll(
        window.api.admin.getCompanies(),
        window.api.admin.getLicenses(),
        window.api.admin.getSupportTickets({}),
        window.api.admin.getActivityLogs({ limit: 200 })
      )
      if (!readFence.current.isCurrent(ticket)) return
      const [c, l, t, a] = data
      // CC04 residuals: a rejected or malformed slot is a failure, never a
      // valid empty list. Only an actual array replaces state (valid empty
      // included); failures keep the last-good rows and surface by name.
      const failedLabels = []
      if (errors[0] || !Array.isArray(c)) failedLabels.push('Companies')
      else setCompanies(/** @type {AdminCompanyRecord[]} */ (c))
      if (errors[1] || !Array.isArray(l)) failedLabels.push('Licenses')
      else setLicenses(/** @type {AdminDashboardLicense[]} */ (l))
      if (errors[2] || !Array.isArray(t)) failedLabels.push('Tickets')
      else setTickets(/** @type {AdminDashboardSupportTicket[]} */ (t))
      if (errors[3] || !Array.isArray(a)) failedLabels.push('Activity Logs')
      else setActivityLogs(/** @type {AdminDashboardActivityLog[]} */ (a))
      if (failedLabels.length > 0) {
        setLoadWarnings(`Failed to load: ${failedLabels.join(', ')}. Showing last known results where available — use Retry to refresh.`)
      }
    } catch (err) {
      if (!readFence.current.isCurrent(ticket)) return
      console.error('Command Central load failed:', err)
      setLoadError('Command Central data could not be fully loaded.')
    } finally {
      if (readFence.current.isCurrent(ticket)) {
        setPublishedScope(scopeKey)
        setLoading(false)
      }
    }
  }, [scopeKey, authorized])

  useEffect(() => {
    // Last-good data is valid only within the same authorized scope.
    setCompanies([]); setLicenses([]); setTickets([]); setActivityLogs([])
    setPublishedScope(null)
    setReauthVerified(false); setReauthExpiresAt(null); setReauthPassword(''); setShowReauth(false)
    setSearchOpen(false); dispatchRoute({ type: 'RESET' })
    void loadAll()
    return () => { readFence.current.invalidate() }
  }, [loadAll])

  const refreshReauthStatus = useCallback(async () => {
    if (!authorized || !readFence.current.hasScope(scopeKey)) return
    setReauthNowMs(Date.now())
    try {
      const status = /** @type {AdminCommandCentralReauthStatusExpected} */ (await window.api.admin.getCommandCentralReauthStatus())
      if (!readFence.current.hasScope(scopeKey)) return
      setReauthVerified(status?.verified === true)
      setReauthExpiresAt(status?.expires_at || null)
    } catch {
      if (!readFence.current.hasScope(scopeKey)) return
      setReauthVerified(false)
      setReauthExpiresAt(null)
    }
  }, [scopeKey, authorized])

  useEffect(() => {
    refreshReauthStatus()
    const interval = setInterval(refreshReauthStatus, 30000)
    return () => clearInterval(interval)
  }, [refreshReauthStatus])

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const submitReauth = async (event) => {
    event.preventDefault()
    if (!authorized || !readFence.current.hasScope(scopeKey)) return
    setReauthLoading(true)
    setReauthError('')
    try {
      const result = /** @type {AdminCommandCentralReauthResultExpected} */ (await window.api.admin.reauthenticateCommandCentral(reauthPassword))
      if (!readFence.current.hasScope(scopeKey)) return
      if (!result?.ok) throw new Error(result?.error || 'Master password was not accepted')
      setReauthVerified(true)
      setReauthExpiresAt(result.expires_at || null)
      setReauthNowMs(Date.now())
      setReauthPassword('')
      setShowReauth(false)
    } catch (error) {
      if (!readFence.current.hasScope(scopeKey)) return
      setReauthError(/** @type {string} */ ((/** @type {AdminCaughtErrorMessageReadView} */ (error))?.message || 'Could not unlock sensitive changes'))
    } finally {
      if (readFence.current.hasScope(scopeKey)) setReauthLoading(false)
    }
  }

  // Connection status ping (CC04 residual, bounded): the result is discarded
  // — this only drives the Live/Offline indicator, never data state (loadAll
  // is the refresh path). The old fixed 120s interval blindly re-fetched the
  // full company list forever, including after repeated failures. Now: skip
  // while hidden, exponential backoff on consecutive failures (capped), and
  // an immediate re-check when the window becomes visible again.
  useEffect(() => {
    if (!authorized) return
    const PING_INTERVAL_MS = 120000
    const PING_MAX_BACKOFF_MS = 900000
    let active = true
    let inFlight = false
    let consecutiveFailures = 0
    /** @type {ReturnType<typeof setTimeout>|null} */
    let timer = null
    async function ping() {
      if (!active || inFlight) return
      if (document.visibilityState === 'hidden') {
        schedulePing(PING_INTERVAL_MS)
        return
      }
      inFlight = true
      try {
        const result = await window.api.admin.getCompanies()
        if (!active) return
        if (Array.isArray(result)) {
          consecutiveFailures = 0
          setConnected(true)
          schedulePing(PING_INTERVAL_MS)
        } else {
          consecutiveFailures += 1
          setConnected(false)
          schedulePing(Math.min(PING_INTERVAL_MS * 2 ** consecutiveFailures, PING_MAX_BACKOFF_MS))
        }
      } catch {
        if (!active) return
        consecutiveFailures += 1
        setConnected(false)
        schedulePing(Math.min(PING_INTERVAL_MS * 2 ** consecutiveFailures, PING_MAX_BACKOFF_MS))
      } finally {
        inFlight = false
      }
    }
    /** @param {number} delay */
    function schedulePing(delay) {
      if (!active) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void ping() }, delay)
    }
    void ping()
    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        if (timer) clearTimeout(timer)
        void ping()
      }
    }
    document.addEventListener('visibilitychange', handleVisible)
    return () => {
      active = false
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [authorized, scopeKey])

  const reauthExpiresMs = typeof reauthExpiresAt === 'number' ? reauthExpiresAt : Date.parse(reauthExpiresAt || '')
  const reauthMinutesLeft = Number.isFinite(reauthExpiresMs) ? Math.max(0, Math.ceil((reauthExpiresMs - reauthNowMs) / 60000)) : null
  const openTickets = tickets.filter(t => isOpenTicketStatus(t.status)).length
  const upgradeCount = tickets.filter(t => t.category === 'Upgrade Request' && isOpenTicketStatus(t.status)).length
  const today = localToday()
  const overdueCount = licenses.filter(l => l.next_due_date && l.next_due_date < today && l.payment_status !== 'free' && l.is_active).length
  const expiringCount = licenses.filter(l => l.expires_at && l.is_active && new Date(l.expires_at) > new Date() && (new Date(l.expires_at) - new Date()) < 7 * 864e5).length

  // Destination sidebar (CC03 alignment): six everyday destinations with
  // indented secondaries, plus Advanced in the footer. Badges use the shared
  // live-status predicate above; unknown/failed sources are not shown as 0.
  const activeItemId = destinationForSection(section).itemId
  /** @param {string} itemId */
  const badgeForItem = (itemId) => {
    if (itemId === 'support' && openTickets > 0) return { count: openTickets, title: `${openTickets} live support ticket(s)`, className: 'bg-orange-500' }
    if (itemId === 'access-billing' && expiringCount > 0) return { count: expiringCount, title: `${expiringCount} licence(s) expiring within 7 days`, className: 'bg-yellow-500' }
    if ((itemId === 'access-billing' || itemId === 'subscription-requests') && upgradeCount > 0) return { count: upgradeCount, title: `${upgradeCount} upgrade request(s)`, className: 'bg-purple-500' }
    if (itemId === 'finance' && overdueCount > 0) return { count: overdueCount, title: `${overdueCount} overdue payment(s)`, className: 'bg-red-500' }
    return null
  }
  /**
   * @param {{id: string, label: string, section: string, tip?: string}} item
   * @param {boolean} [secondary]
   */
  const renderNavItem = (item, secondary = false) => {
    const Icon = DESTINATION_ICONS[item.id] || LayoutDashboard
    const badge = badgeForItem(item.id)
    const active = activeItemId === item.id
    return (
      <button
        key={item.id}
        type="button"
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        title={item.tip || item.label}
        onClick={() => setSection(item.section)}
        className={`flex items-center gap-3 rounded-lg transition-colors w-full text-left ${secondary ? 'ml-5 px-3 py-2 text-[13px]' : 'px-3 py-2.5 text-sm'} ${active ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
      >
        <Icon size={16} className="shrink-0" aria-hidden="true" />
        <span className="flex-1 truncate">{item.label}</span>
        {badge && (
          <span className={`${badge.className} text-white text-xs font-bold px-1.5 py-0.5 rounded-full`} title={badge.title} aria-label={badge.title}>
            {badge.count}
          </span>
        )}
      </button>
    )
  }

  if (!authorized || publishedScope !== scopeKey) return (
    <div className="min-h-screen bg-gray-950 text-white p-6" role="status">
      <p>{authorized ? 'Loading authorized Command Central workspace…' : 'Command Central authorization is unavailable. Sign in again to continue.'}</p>
      <button type="button" onClick={logout} className="mt-3 underline">Switch workspace</button>
    </div>
  )
  return (
    <div className="min-h-screen bg-gray-950 text-white flex flex-col print:bg-white print:text-black print:min-h-0">
      {/* Top bar */}
      <div className="bg-gray-900 border-b border-gray-800 px-6 py-3 flex items-center justify-between shrink-0 print:hidden">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-purple-600 flex items-center justify-center">
            <Shield size={16} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-white leading-tight">Command Central</h1>
            <p className="text-xs text-gray-400">Master Admin Console</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 text-[10px] text-gray-500" title={connected ? 'Supabase connected' : 'Supabase unreachable'}>
            <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-green-500' : 'bg-red-500 animate-pulse'}`} />
            {connected ? 'Live' : 'Offline'}
          </span>
          <button
            onClick={() => setSearchOpen(true)}
            aria-label="Search Command Central (Control K)"
            title="Search customers, cases, invoices and devices without leaving the current record (Ctrl+K)"
            className="flex items-center gap-2 text-gray-400 hover:text-white text-xs px-3 py-1.5 rounded-lg border border-gray-700 bg-gray-800/60 hover:bg-gray-800 transition-colors max-w-56"
          >
            <Search size={13} aria-hidden="true" />
            <span className="truncate">Find customer, case, invoice or device</span>
            <kbd className="font-mono text-[10px] text-gray-500 shrink-0">Ctrl K</kbd>
          </button>
          <button onClick={() => setShowShortcuts(true)} className="text-gray-600 hover:text-gray-400 text-xs px-2 py-1 rounded hover:bg-gray-800 transition-colors" title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
            <kbd className="font-mono text-[10px]">?</kbd>
          </button>
          <button onClick={loadAll} className="flex items-center gap-2 text-gray-400 hover:text-white text-xs px-3 py-1.5 rounded-lg hover:bg-gray-800 transition-colors">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          <button onClick={() => { setShowReauth(true); setReauthError('') }} className={`flex items-center gap-2 text-xs px-3 py-1.5 rounded-lg transition-colors ${reauthVerified ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25' : 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'}`} title={reauthVerified && reauthExpiresAt ? `Sensitive changes unlocked until ${new Date(reauthExpiresAt).toLocaleTimeString()}` : 'Confirm the master password to unlock sensitive changes'}>
            <Key size={13} /> {reauthVerified ? (reauthMinutesLeft === null ? 'Changes unlocked' : `Changes unlocked · ${reauthMinutesLeft} min left`) : 'Unlock changes'}
          </button>
          <button onClick={logout} className="text-gray-300 hover:text-white text-xs px-3 py-1.5 rounded-lg hover:bg-gray-800 transition-colors" title="Return to sign-in to choose another authorized workspace">
            Switch workspace
          </button>
          <button onClick={logout} className="flex items-center gap-2 text-red-400 hover:text-red-300 text-xs px-3 py-1.5 rounded-lg hover:bg-gray-800 transition-colors">
            <LogOut size={13} /> Sign out
          </button>
        </div>
      </div>

      {showReauth && (
        <Modal title="Unlock sensitive Command Central changes" onClose={() => { setShowReauth(false); setReauthPassword(''); setReauthError('') }}>
          <form onSubmit={submitReauth} className="space-y-4">
            <p className="text-sm text-gray-300">Confirm the current master password. High-risk changes remain unlocked for 10 minutes; read-only control-tower views stay available.</p>
            <input type="password" value={reauthPassword} onChange={(event) => setReauthPassword(event.target.value)} autoFocus autoComplete="current-password" className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white focus:outline-none focus:ring-2 focus:ring-purple-500" placeholder="Master password" />
            {reauthError && <ErrorNotice className="text-xs text-red-300">{reauthError}</ErrorNotice>}
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowReauth(false); setReauthPassword(''); setReauthError('') }} className="flex-1 rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300 hover:bg-gray-600">Cancel</button>
              <button type="submit" disabled={reauthLoading || !reauthPassword} className="flex-1 rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50">{reauthLoading ? 'Confirming…' : 'Unlock changes'}</button>
            </div>
          </form>
        </Modal>
      )}

      {loadError && (
        <ErrorNotice className="bg-red-900/40 border-b border-red-700 px-6 py-3 flex items-center gap-3 print:hidden">
          <AlertTriangle size={16} className="text-red-400 shrink-0" />
          <p className="text-sm text-red-300 flex-1">{loadError}</p>
          <button onClick={loadAll} className="text-xs text-red-400 hover:text-red-300 underline">Retry</button>
        </ErrorNotice>
      )}

      {loadWarnings && !loadError && (
        <div className="bg-amber-900/40 border-b border-amber-700 px-6 py-3 flex items-center gap-3 print:hidden">
          <AlertTriangle size={16} className="text-amber-400 shrink-0" />
          <p className="text-sm text-amber-300 flex-1">{loadWarnings}</p>
          <button onClick={loadAll} className="text-xs text-amber-400 hover:text-amber-300 underline">Retry</button>
        </div>
      )}

      <div className="flex flex-1 min-h-0 print:block">
        {/* Sidebar */}
        <nav aria-label="Command Central destinations" className="w-60 shrink-0 bg-gray-900 border-r border-gray-800 flex flex-col py-4 gap-4 px-2 print:hidden overflow-y-auto">
          <div className="space-y-1">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wide text-gray-600">Everyday</p>
            {CC_EVERYDAY_DESTINATIONS.map((destination) => (
              <div key={destination.id} className="space-y-1">
                {renderNavItem(destination)}
                {(CC_SECONDARY_DESTINATIONS[destination.id] || []).map((item) => renderNavItem(item, true))}
              </div>
            ))}
          </div>
          <div className="mt-auto pt-4 border-t border-gray-800 space-y-1">
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wide text-gray-600">Advanced</p>
            {CC_ADVANCED_DESTINATIONS.map((item) => renderNavItem(item))}
          </div>
        </nav>

        {/* Main content */}
        <div className="flex-1 min-w-0 p-6 overflow-y-auto print:p-0 print:overflow-visible print:block">
          {routeState.stack.length > 0 && (
            <button type="button" className="mb-3 rounded border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700" onClick={() => dispatchRoute({ type: 'BACK' })}>
              ← Back
            </button>
          )}
          {loading && companies.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-gray-500 animate-pulse space-y-3">
              <RefreshCw size={28} className="animate-spin text-purple-400" />
              <p className="text-sm">Loading Command Central…</p>
            </div>
          ) : routeState.route.recordType === 'company' ? (
            viewClient360 ? (
            <Suspense fallback={<div className="flex items-center justify-center h-full text-sm text-gray-500">Loading company workspace…</div>}>
              <ErrorBoundary><Client360 company={viewClient360} licenses={licenses} onBack={() => dispatchRoute({ type: 'BACK' })} /></ErrorBoundary>
            </Suspense>
            ) : (
              <div className="flex flex-col items-center justify-center h-full gap-3 text-sm text-gray-600">
                <p>This company record is not available in the current list.</p>
                <button type="button" className="rounded border border-gray-300 px-3 py-1.5 font-semibold" onClick={() => dispatchRoute({ type: 'BACK' })}>Back</button>
              </div>
            )
          ) : (
          <Suspense fallback={<div className="flex items-center justify-center h-full text-sm text-gray-500">Loading Command Central workspace…</div>}>
          <>
            {(section === 'dashboard' || section === 'cockpit') && <ErrorBoundary><DashboardHub companies={companies} licenses={licenses} tickets={tickets} activityLogs={activityLogs} onOpenCompany={openCompanyRecord} onNavigate={setSection} initialTab={section === 'cockpit' ? 'executive' : 'overview'} /></ErrorBoundary>}
            {section === 'companies' && <ErrorBoundary><Companies companies={companies} licenses={licenses} loading={loading} onReload={loadAll} onOpenFullProfile={openCompanyRecord} /></ErrorBoundary>}
            {(section === 'licensing' || section === 'subscription-requests') && <ErrorBoundary><LicensingHub companies={companies} licenses={licenses} tickets={tickets} onRefresh={loadAll} initialTab={section === 'subscription-requests' ? 'requests' : 'workbench'} /></ErrorBoundary>}
            {(section === 'finance' || section === 'bookkeeping' || section === 'accounting') && <ErrorBoundary><FinanceOffice companies={companies} /></ErrorBoundary>}
            {(section === 'tickets' || section === 'leads' || section === 'client-desk') && <ErrorBoundary><ClientDesk companies={companies} onOpenCompany={openCompanyRecord} initialTab={section === 'leads' ? 'leads' : 'support'} openRecordId={routeState.route.recordId} openRecordType={routeState.route.recordType} /></ErrorBoundary>}
            {(section === 'notifications' || section === 'broadcasts' || section === 'email-alerts' || section === 'communications') && <ErrorBoundary><CommunicationsHub companies={companies} onOpenCompany={openCompanyRecord} initialTab={section === 'broadcasts' ? 'broadcasts' : section === 'email-alerts' ? 'email' : 'notifications'} /></ErrorBoundary>}
            {section === 'activity' && <ErrorBoundary><ActivityLog companies={companies} onOpenCompany={openCompanyRecord} /></ErrorBoundary>}
            {(section === 'health' || section === 'surfaces' || section === 'fleet' || section === 'releases' || section === 'platform') && <ErrorBoundary><PlatformOperations onOpenCompany={openCompanyRecord} companies={companies} initialTab={['health', 'surfaces', 'fleet', 'releases'].includes(section) ? section : 'health'} /></ErrorBoundary>}
            {section === 'recovery' && <ErrorBoundary><StarterRecoveryWorkspace companies={companies} unlocked={reauthVerified} /></ErrorBoundary>}
            {section === 'implementation' && <ErrorBoundary><ManagedSetup companies={companies} /></ErrorBoundary>}
            {(section === 'search' || section === 'bulk' || section === 'tools') && <ErrorBoundary><AdminTools onNavigate={(s) => setSection(s)} onOpenCompany={openCompanyRecord} onOpenResult={openSearchResult} companies={companies} initialTab={section === 'bulk' ? 'bulk' : 'search'} /></ErrorBoundary>}
            {section === 'test-reset' && <ErrorBoundary><TestResetMaintenance companies={companies} /></ErrorBoundary>}
          </>
          </Suspense>
          )}
        </div>
      </div>
      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
      {searchOpen && <SearchOverlay onClose={() => setSearchOpen(false)} onOpenResult={openSearchResult} />}
    </div>
  )
}
