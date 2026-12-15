import { Link } from 'react-router'
import { useEffect, useState } from 'react'
import {
  Activity,
  Bell,
  Briefcase,
  Building2,
  ChevronRight,
  ClipboardCheck,
  FileText,
  LogOut,
  MessageCircle,
  Moon,
  Package,
  ReceiptText,
  RefreshCw,
  Shield,
  ShoppingCart,
  Sun,
  Users,
  Volume2,
  Vibrate,
  WalletCards,
  Wrench
} from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useFeatures } from '../contexts/FeaturesContext'
import { getPwaShellConfig, isBarHospitalityMode } from '../lib/productShell'
import { getNotificationSettings, setNotificationSettings } from '../lib/runtime'
import { playTestSound, vibratePulse } from '../lib/notificationSound'
import { APP_BUILD_ID, APP_VERSION, shortBuildId } from '../lib/buildInfo'
import {
  applyAppUpdate,
  checkForAppUpdate,
  getAppUpdateSnapshot,
  subscribeToAppUpdate
} from '../lib/appUpdate'

/** @typedef {{sound: boolean, vibration: boolean, urgentOnly: boolean, frontDeskReplies: boolean}} NotificationSettingsExpectedView */
/** @typedef {{lodge_id: string, lodge_display_name?: string | null, product_family_label?: string | null, product_family?: string | null, package_label?: string | null, pwa_enabled?: boolean, pwa_feature_enabled?: boolean}} ManagerMembershipExpectedView */

/** @param {{to: string, title: string, sub: string, icon: import('lucide-react').LucideIcon}} props */
function SectionCard({ to, title, sub, icon: Icon }) {
  return (
    <Link to={to} className="bg-gray-800 rounded-2xl p-3 flex items-center gap-3 active:scale-[0.98] transition-transform">
      <div className="w-10 h-10 rounded-xl bg-gray-900 text-green-300 flex items-center justify-center shrink-0">
        <Icon size={18} />
      </div>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white">{title}</p>
        <p className="text-[11px] text-gray-400 mt-0.5">{sub}</p>
      </div>
    </Link>
  )
}

/** @param {{label: string, children: import('react').ReactNode}} props */
function SectionGroup({ label, children }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-gray-500 mb-2 px-1">{label}</p>
      <div className="space-y-2">{children}</div>
    </div>
  )
}

/** @param {{label: string, description: string, icon: import('lucide-react').LucideIcon, enabled: boolean, onChange: () => void}} props */
function NotifToggle({ label, description, icon: Icon, enabled, onChange }) {
  return (
    <div className="bg-gray-800 rounded-2xl p-3 flex items-center gap-3">
      <div className="w-10 h-10 rounded-xl bg-gray-900 text-green-300 flex items-center justify-center shrink-0">
        <Icon size={18} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-white">{label}</p>
        <p className="text-[11px] text-gray-400 mt-0.5">{description}</p>
      </div>
      <button
        type="button"
        onClick={onChange}
        className={`shrink-0 w-11 h-6 rounded-full transition-colors ${enabled ? 'bg-green-600' : 'bg-gray-700'}`}
        aria-label={label}
      >
        <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
      </button>
    </div>
  )
}

export default function More() {
  // AppShell renders this route only after its authenticated-user guard.
  const { logout, user, availableMemberships, switchMembership } = /** @type {Omit<ReturnType<typeof useAuth>, 'user'> & {user: NonNullable<ReturnType<typeof useAuth>['user']>}} */ (useAuth())
  const { can, features, isEnabled } = useFeatures()
  const shell = getPwaShellConfig(user?.product_family)
  const isRestaurant = shell.restaurantModules === true
  const barOnly = isRestaurant && isBarHospitalityMode(/** @type {string | null | undefined} */ (user?.hospitality_mode))
  const isAccommodation = shell.accommodationModules === true
  const isHotel = shell.productFamily === 'hotel'
  const isLodge = shell.productFamily === 'lodge-camp'
  const isDark = document.documentElement.classList.contains('dark-mode')
  // Persisted notification settings are not validated by the getter; retain
  // this page's existing expected property view at that boundary.
  const [notifPrefs, setNotifPrefs] = useState(() => /** @type {NotificationSettingsExpectedView} */ (getNotificationSettings()))
  const [switchLoadingId, setSwitchLoadingId] = useState(/** @type {string | null} */ (null))
  const [switchError, setSwitchError] = useState('')
  const [updateState, setUpdateState] = useState(() => getAppUpdateSnapshot())

  // Keep the original cleanup function; React ignores its existing boolean
  // return value when it is invoked during effect cleanup.
  useEffect(() => /** @type {() => void} */ (subscribeToAppUpdate(setUpdateState)), [])

  /** @param {keyof NotificationSettingsExpectedView} key */
  const updateNotifPref = (key) => {
    const next = { ...notifPrefs, [key]: !notifPrefs[key] }
    setNotifPrefs(next)
    setNotificationSettings(next)
    if (key === 'sound' && next.sound) playTestSound({ sound: true })
    if (key === 'vibration' && next.vibration) vibratePulse('reply', { vibration: true })
  }

  /** @param {ManagerMembershipExpectedView} membership */
  const chooseBusiness = async (membership) => {
    setSwitchError('')
    setSwitchLoadingId(membership?.lodge_id || null)
    try {
      await switchMembership(membership)
    } catch (error) {
      setSwitchError((/** @type {{message?: string}} */ (error)).message || 'Could not switch businesses.')
    } finally {
      setSwitchLoadingId(null)
    }
  }

  const hasMultipleBusinesses = Array.isArray(availableMemberships) && availableMemberships.length > 1

  return (
    <div className="min-h-screen bg-gray-950 pb-24">
      <div className="bg-gray-900 px-4 pt-2 pb-3">
        <h1 className="text-lg font-bold text-white">Menu</h1>
        <p className="text-xs text-gray-400">
          {/** @type {string} */ (shell.productFamilyLabel)}
          {user?.package_label ? ` · ${/** @type {string} */ (user.package_label)}` : ''}
          {' · '}all manager pages in one place
        </p>
      </div>

      <div className="px-4 py-3 space-y-5">
        {hasMultipleBusinesses && (
          <SectionGroup label="Businesses">
            <div className="space-y-2">
              {/** @type {ManagerMembershipExpectedView[]} */ (availableMemberships).map((membership) => {
                const lodgeId = String(membership?.lodge_id || '').trim().toLowerCase()
                const current = lodgeId === String(user?.lodge_id || '').trim().toLowerCase()
                const selectable = membership?.pwa_enabled === true && membership?.pwa_feature_enabled === true
                const status = current
                  ? 'Current business'
                  : membership?.pwa_feature_enabled !== true
                    ? 'Manager app not entitled for this plan'
                    : membership?.pwa_enabled !== true
                      ? 'Mobile access off'
                      : 'Switch business'
                return (
                  <button
                    key={lodgeId}
                    type="button"
                    disabled={current || !selectable || Boolean(switchLoadingId)}
                    onClick={() => chooseBusiness(membership)}
                    className="w-full rounded-2xl border border-gray-800 bg-gray-800 p-3 text-left transition-colors hover:bg-gray-750 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gray-900 text-green-300">
                        <Building2 size={18} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-white">{membership.lodge_display_name || 'Unnamed business'}</p>
                        <p className="mt-0.5 truncate text-[11px] text-gray-400">
                          {membership.product_family_label || membership.product_family || 'Business'}
                          {membership.package_label ? ` · ${membership.package_label}` : ''}
                        </p>
                        <p className={`mt-1 text-[11px] ${current ? 'text-emerald-300' : selectable ? 'text-blue-300' : 'text-amber-300'}`}>
                          {switchLoadingId === lodgeId ? 'Opening…' : status}
                        </p>
                      </div>
                      <ChevronRight size={17} className="shrink-0 text-gray-500" />
                    </div>
                  </button>
                )
              })}
            </div>
            {switchError ? (
              <p className="mt-2 rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-200">{switchError}</p>
            ) : null}
            <p className="mt-2 px-1 text-[11px] text-gray-500">Business access and entitlement are checked again by the server when you switch.</p>
          </SectionGroup>
        )}

        <SectionGroup label="Operations">
          <SectionCard to="/alerts" title="Alerts" sub="Urgent issues and follow-up" icon={Bell} />
          {isHotel && <SectionCard to="/hotel-dashboard" title="Front Desk" sub="Arrivals, departures, in-house stays, and rooms" icon={Building2} />}
          {isHotel && can('checkin.manage') && <SectionCard to="/checkin-workflow" title="Check-in / Out" sub="Guided hotel arrival and departure workflow" icon={ClipboardCheck} />}
          {isHotel && can('night_audit.checks') && <SectionCard to="/night-audit-enterprise" title="Night Audit" sub="Live close checks and hotel exceptions" icon={Shield} />}
          {isHotel && can('folios.view') && <SectionCard to="/folios" title="Folios" sub="Guest and company balances" icon={WalletCards} />}
          {isHotel && (can('rate_plans.view') || can('corporate_accounts.view')) && <SectionCard to="/hotel-revenue" title="Rates & Corporate" sub="Rate-plan and company-account visibility" icon={Briefcase} />}
          {isLodge && <SectionCard to="/calendar" title="Upcoming stays" sub="Scheduled arrivals and in-house stays" icon={ClipboardCheck} />}
          {isLodge && <SectionCard to="/roomgrid" title="Room Board" sub="Live room availability and occupancy" icon={Building2} />}
          {isAccommodation && can('prepayments.view') && <SectionCard to="/prepayments" title="Guest Deposits" sub="Read-only, server-confirmed customer-credit balances" icon={WalletCards} />}
          {isAccommodation && <SectionCard to="/housekeeping" title="Housekeeping" sub="Room readiness and cleaning watch" icon={Wrench} />}
          {isAccommodation && can('maintenance.view') && <SectionCard to="/maintenance" title="Maintenance" sub="Tickets and new requests" icon={Wrench} />}
          {can('pos.reports') && isEnabled('pos') && <SectionCard to="/pos" title={isRestaurant ? 'Sales' : 'POS Sales'} sub={barOnly ? 'Available after verified local sync is connected' : 'Live sales and transaction history'} icon={ShoppingCart} />}
          {isRestaurant && (!barOnly || features?.owner_mobile_view === true) && <SectionCard to="/restaurant-owner" title={barOnly ? 'Bar Owner View' : 'Owner View'} sub={barOnly ? 'Waiting for verified local sync' : "Today's restaurant overview"} icon={Briefcase} />}
          {isRestaurant && !barOnly && <SectionCard to="/restaurant/service" title="Service Watch" sub="Open tables, tabs, and live service flow" icon={ShoppingCart} />}
          {isRestaurant && !barOnly && <SectionCard to="/restaurant/floor" title="Floor & Service" sub="Live table readiness and service status" icon={Building2} />}
          {isRestaurant && !barOnly && <SectionCard to="/restaurant/kitchen-workspace" title="Kitchen" sub="Live prep tickets and ticket status" icon={Package} />}
          {isRestaurant && !barOnly && <SectionCard to="/restaurant/menu-production" title="Menu & Products" sub="Live POS catalogue and availability" icon={Package} />}
          {isRestaurant && !barOnly && <SectionCard to="/restaurant/cash-close" title="Cash & Close" sub="Sales, returns, cash, and close readiness" icon={WalletCards} />}
          {isAccommodation && can('conference.view') && isEnabled('conference') && <SectionCard to="/conference" title="Events & Venues" sub="Event and venue bookings" icon={Building2} />}
          {isAccommodation && can('pool.view') && isEnabled('pool') && <SectionCard to="/day-use" title="Day Use" sub="Walk-in activity visibility" icon={Briefcase} />}
          {can('inventory.view') && isEnabled('inventory') && <SectionCard to="/inventory" title={barOnly ? 'Bar Stock' : isRestaurant ? 'Stock' : 'Inventory'} sub={barOnly ? 'Available after verified local sync is connected' : 'Low stock and replenishment watch'} icon={Package} />}
          {isAccommodation && can('supplies.view') && isEnabled('supplies') && <SectionCard to="/supplies" title="Room Supplies" sub="Store and in-room consumables" icon={Package} />}
        </SectionGroup>

        <SectionGroup label="Finance and reporting">
          {can('dashboard.view') && <SectionCard to="/performance" title="Activity & performance" sub={barOnly ? 'Available after verified local sync is connected' : 'Cross-property operations, trends, and recent activity'} icon={Activity} />}
          {can('reports.view') && isEnabled('reports') && (
            <SectionCard
              to="/reports"
              title="Reports"
              sub={barOnly ? 'Available after verified local sync is connected' : isRestaurant ? 'Sales, expenses, and operating snapshot' : 'Cash, occupancy, usage, and operating snapshot'}
              icon={FileText}
            />
          )}
          {isAccommodation && can('quotations.view') && <SectionCard to="/quotations" title="Quotations" sub="Review quotes and conversion status" icon={ClipboardCheck} />}
          {isAccommodation && can('invoices.view') && <SectionCard to="/invoices" title="Invoices" sub="Guest invoices, paid amounts, and balances" icon={ReceiptText} />}
          {can('expenses.view') && <SectionCard to="/expenses" title="Expenses" sub={barOnly ? 'Available after verified local sync is connected' : 'Operating spend and maintenance costs'} icon={WalletCards} />}
          {can('audit.view') && !barOnly && <SectionCard to="/audit" title="Financial Audit" sub="Payment activity and validation signals" icon={Shield} />}
        </SectionGroup>

        <SectionGroup label={isRestaurant ? 'People' : 'People and property'}>
          {isAccommodation && can('guests.view') && <SectionCard to="/guests" title="Guests" sub="Guest history and stay profile" icon={Users} />}
          {can('staff.view') && isEnabled('staff') && <SectionCard to="/staff" title="Staff" sub="Team visibility and roles" icon={Shield} />}
          {isAccommodation && can('maintenance.view') && <SectionCard to="/rooms" title="Rooms & Maintenance" sub="Room status and ticket watch" icon={Wrench} />}
          {isAccommodation && can('bookings.view') && <SectionCard to="/bookings" title={shell.productFamily === 'hotel' ? 'Stays' : 'Bookings'} sub="Stay and booking visibility" icon={ClipboardCheck} />}
        </SectionGroup>

        <SectionGroup label="Preferences">
          <div className="bg-gray-800 rounded-2xl p-3 flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gray-900 text-green-300 flex items-center justify-center shrink-0">
              {isDark ? <Sun size={18} /> : <Moon size={18} />}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-white">Appearance</p>
              <p className="text-[11px] text-gray-400 mt-0.5">{isDark ? 'Dark mode' : 'Light mode'}</p>
            </div>
            <button
              onClick={() => {
                const next = !isDark
                document.documentElement.classList.toggle('light-mode', !next)
                document.documentElement.classList.toggle('dark-mode', next)
                document.documentElement.style.colorScheme = next ? 'dark' : 'light'
                try { localStorage.setItem('boroko_pwa_theme', next ? 'dark' : 'light') } catch (_e) { /* ignore */ }
                window.location.reload()
              }}
              className="shrink-0 p-2 rounded-lg bg-gray-900 text-gray-400 hover:text-white"
              aria-label="Toggle theme"
            >
              {isDark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
          <NotifToggle
            label="Sound"
            description="Play a short beep on new alerts"
            icon={Volume2}
            enabled={notifPrefs.sound}
            onChange={() => updateNotifPref('sound')}
          />
          <NotifToggle
            label="Vibration"
            description="Pulse on new alerts and replies"
            icon={Vibrate}
            enabled={notifPrefs.vibration}
            onChange={() => updateNotifPref('vibration')}
          />
          <NotifToggle
            label="Urgent alerts only"
            description="Only sound/vibrate on critical items"
            icon={Bell}
            enabled={notifPrefs.urgentOnly}
            onChange={() => updateNotifPref('urgentOnly')}
          />
          <NotifToggle
            label={barOnly ? 'Bar support replies' : 'Front-desk replies'}
            description={barOnly ? 'Get notified when Bar Support responds' : 'Get notified when front desk responds'}
            icon={MessageCircle}
            enabled={notifPrefs.frontDeskReplies}
            onChange={() => updateNotifPref('frontDeskReplies')}
          />
          <div className="bg-gray-800 rounded-2xl p-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-gray-900 text-green-300 flex items-center justify-center shrink-0">
                <RefreshCw size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white">App version and updates</p>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  Installed v{APP_VERSION} · build {shortBuildId(APP_BUILD_ID)}
                </p>
                {updateState.phase === 'available' && (
                  <p className="text-[11px] text-emerald-300 mt-1">
                    New build ready: v{updateState.version} · {shortBuildId(updateState.buildId)}
                  </p>
                )}
                {updateState.phase === 'unavailable' && (
                  <p className="text-[11px] text-amber-300 mt-1">Update checks are unavailable until the app shell finishes loading.</p>
                )}
                {updateState.phase === 'error' && (
                  <p className="text-[11px] text-amber-300 mt-1">Could not check right now. Try again when online.</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (updateState.phase === 'available') applyAppUpdate()
                  else void checkForAppUpdate()
                }}
                disabled={updateState.phase === 'checking' || updateState.phase === 'applying'}
                className="shrink-0 rounded-xl bg-gray-900 px-3 py-2 text-[11px] font-semibold text-green-300 disabled:opacity-50"
              >
                {updateState.phase === 'available'
                  ? 'Update'
                  : updateState.phase === 'checking'
                    ? 'Checking'
                    : updateState.phase === 'applying'
                      ? 'Updating'
                      : 'Check'}
              </button>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full bg-gray-800 rounded-2xl p-3 flex items-center gap-3 active:scale-[0.98] transition-transform"
          >
            <div className="w-10 h-10 rounded-xl bg-red-900/50 text-red-400 flex items-center justify-center shrink-0">
              <LogOut size={18} />
            </div>
            <div className="min-w-0 text-left">
              <p className="text-sm font-semibold text-white">Sign out</p>
              <p className="text-[11px] text-gray-400 mt-0.5">End this session</p>
            </div>
          </button>
        </SectionGroup>
      </div>
    </div>
  )
}
