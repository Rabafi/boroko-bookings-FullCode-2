// @ts-check
import { Component, cloneElement, isValidElement, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router'
import { APP_FEATURES, buildCapabilitySnapshot } from '../../../../shared/accessControl.js'
import { classifyLocalBarStart } from '../../../../shared/barLocalAuthorityView.js'
import { HPOS_LOCAL_RECOVERY_ROUTE } from './bar-local/hposRecoveryRoutes.js'
import { localBarServingSessionView } from './bar-local/servingSessionView.js'
import { isTrialAddonEnabled, TrialAddonContext } from '../../utils/barTrialAddons'
import { deriveLocalBarAddonLists, LOCAL_BAR_ADDON_CATALOG, OWNER_ADDON_KEYS, ownerAddonDisplayEnabled, readOwnerAddonPreferences } from '../../utils/barOwnerAddonPreferences'
import { BAR_POS_ADDON_CATALOG, resolveBarAddonState } from '../../../../shared/commercialEntitlements.js'
import { AccessContext, AuthContext, FeaturesContext, OnlineRequestsContext, ProfilesContext, SettingsContext, UnsavedChangesContext } from '../../app-context.jsx'
import Login from '../Login.jsx'
import SettingsPage from '../Settings.jsx'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'

const HposLayout = lazy(() => import('./HposLayout.jsx'))
const HposFloorPlan = lazy(() => import('./HposFloorPlan.jsx'))
const HposServiceReservations = lazy(() => import('./HposServiceReservations.jsx'))
const HposKitchen = lazy(() => import('./HposKitchen.jsx'))
const RestaurantTables = lazy(() => import('../restaurant/RestaurantTables.jsx'))
const RestaurantKitchen = lazy(() => import('../restaurant/RestaurantKitchen.jsx'))
const RestaurantStations = lazy(() => import('../restaurant/RestaurantStations.jsx'))
const CustomerDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({ default: module.CustomerDisplay })))
const BarPrepDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({
  default: function BarPrepDisplay() { return <module.PrepDisplay station="bar" /> }
})))
const PrepKitchenDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({
  default: function PrepKitchenDisplay() { return <module.PrepDisplay station="kitchen" /> }
})))
const HposManageHub = lazy(() => import('./HposManageHub.jsx'))
const BarMainServerSetupWizard = lazy(() => import('./BarMainServerSetupWizard.jsx'))
const HposMenu = lazy(() => import('./HposMenu.jsx'))
const HposStock = lazy(() => import('./HposStock.jsx'))
const HposTerminal = lazy(() => import('./HposTerminal.jsx'))
const HposOpenChecks = lazy(() => import('./HposOpenChecks.jsx'))
const HposCashClose = lazy(() => import('./HposCashClose.jsx'))
const HposMyCashup = lazy(() => import('./HposMyCashup.jsx'))
const HposSharedShiftClose = lazy(() => import('./HposSharedShiftClose.jsx'))
const HposTeam = lazy(() => import('./HposTeam.jsx'))
const HposMyShift = lazy(() => import('./HposMyShift.jsx'))
const HposMySales = lazy(() => import('./HposMySales.jsx'))
const HposReports = lazy(() => import('./HposReports.jsx'))
const HposExpenses = lazy(() => import('./HposExpenses.jsx'))
const HposCustomers = lazy(() => import('./HposCustomers.jsx'))
const HposControl = lazy(() => import('./HposControl.jsx'))
const HposSystemHealth = lazy(() => import('./HposSystemHealth.jsx'))
const HposSetupReadiness = lazy(() => import('./HposSetupReadiness.jsx'))
const Staff = lazy(() => import('../Staff.jsx'))
const RestaurantChartOfAccounts = lazy(() => import('../restaurant-accounting/RestaurantChartOfAccounts.jsx'))
const RestaurantGeneralLedger = lazy(() => import('../restaurant-accounting/RestaurantGeneralLedger.jsx'))
const RestaurantAccountsPayable = lazy(() => import('../restaurant-accounting/RestaurantAccountsPayable.jsx'))
const RestaurantBankReconciliation = lazy(() => import('../restaurant-accounting/RestaurantBankReconciliation.jsx'))
const RestaurantTaxReturns = lazy(() => import('../restaurant-accounting/RestaurantTaxReturns.jsx'))
const RestaurantBudgets = lazy(() => import('../restaurant-accounting/RestaurantBudgets.jsx'))
const RestaurantBalanceSheet = lazy(() => import('../restaurant-accounting/RestaurantBalanceSheet.jsx'))
const RestaurantPayroll = lazy(() => import('../restaurant-accounting/RestaurantPayroll.jsx'))
const RestaurantWorkspace = lazy(() => import('../restaurant/RestaurantWorkspace.jsx'))
const RestaurantPurchasing = lazy(() => import('../restaurant/RestaurantPurchasing.jsx'))
const RestaurantPurchaseSuggestions = lazy(() => import('../restaurant/RestaurantPurchaseSuggestions.jsx'))
const RestaurantGrowthControls = lazy(() => import('../restaurant/RestaurantGrowthControls.jsx'))
const MultiOutletPos = lazy(() => import('../MultiOutletPos.jsx'))

/** @param {{addonKey: string, children: import('react').ReactNode}} props */
function LocalBarAddonGate({ addonKey, children }) {
  const access = useContext(AccessContext)
  const authContext = useContext(AuthContext)
  const trialContext = useContext(TrialAddonContext)
  const [refreshing, setRefreshing] = useState(false)
  const [readMessage, setReadMessage] = useState('')
  if (!OWNER_ADDON_KEYS.includes(addonKey)) return <section
    className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">This add-on is deferred for local Bar</h1>
    <p className="mt-2 text-sm">This workspace is unavailable in the current local Bar release. Existing records are unchanged.</p>
    <a className="mt-4 inline-flex rounded border border-amber-700 px-4 py-2 font-semibold" href="#/hpos/manage">Open Manage</a>
  </section>
  const entitlement = access?.entitlement && typeof access.entitlement === 'object' ? access.entitlement : {}
  const verified = entitlement.local_entitlement_status === 'verified'
  const absent = entitlement.local_entitlement_status === 'absent' && entitlement.local_entitlement_version === 0
  const enabled = Array.isArray(access?.entitlement?.enterprise_addons)
    && access.entitlement.enterprise_addons.includes(addonKey)
  // G1: resolve the add-on state ONCE here. The same outcome is handed to
  // the mounted child (RestaurantWorkspace reads it as `addonState` and
  // passes it to workspaceTabAccess), so the inner tab decision cannot
  // disagree with this gate: denial denies inside too, and an allowed
  // (trial/active) add-on is not re-denied on base-feature absence.
  const addonState = resolveBarAddonState({
    addonKey,
    trialActive: trialContext?.trialActive === true,
    licenseState: entitlement.local_entitlement_status === 'expired' || trialContext?.license?.locked === true
      ? 'expired' : trialContext?.trialActive ? 'trial' : 'active',
    scopeVerified: verified,
    isOwner: authContext?.user?.role === 'owner',
    ownedKeys: new Set(Array.isArray(entitlement.owned_addons) ? entitlement.owned_addons : []),
    enabledKeys: new Set(Array.isArray(entitlement.enterprise_addons) ? entitlement.enterprise_addons : []),
    preferenceEnabled: (key) => Array.isArray(entitlement.enterprise_addons) && entitlement.enterprise_addons.includes(key)
  })
  const gatedChild = (state) => isValidElement(children) ? cloneElement(children, { addonState: state }) : children
  if (entitlement.local_entitlement_status === 'expired') return <section className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">This Bar’s trial or licence has expired</h1>
    <p className="mt-2 text-sm">Add-on access is locked until a valid licence is installed. As the owner, refresh the licence from your account or import a signed grant in Settings → Subscription &amp; Access. Existing Bar records stay available; no cloud lookup was made by this screen.</p>
    <button type="button" className="mt-4 inline-flex rounded bg-amber-700 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={refreshing} onClick={async () => {
      setRefreshing(true); setReadMessage('')
      try { await access?.refreshEntitlement?.({ forceFresh: true }) }
      catch (cause) { setReadMessage(cause?.message || 'Licence status is still expired or unavailable. Install a licence in Settings → Subscription & Access.') }
      finally { setRefreshing(false) }
    }}>{refreshing ? 'Checking licence…' : 'Refresh licence status'}</button>
    {readMessage && <p className="mt-3 text-sm" role="alert">{readMessage}</p>}
    <a className="mt-4 inline-flex rounded border border-amber-700 px-4 py-2 font-semibold" href="#/hpos/manage">Open Manage</a>
  </section>
  if (absent) return <section className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">No local add-on entitlement is installed</h1>
    <p className="mt-2 text-sm">This Bar reports version 0 and an empty local grant list. This workspace stays locked until the product owner provides an authorized signed entitlement and the local service can verify and install it. No cloud lookup or grant change was made.</p>
    <a className="mt-4 inline-flex rounded border border-amber-700 px-4 py-2 font-semibold" href="#/hpos/manage">Open Manage</a>
  </section>
  if (!verified) return <section className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">Add-on access could not be verified</h1>
    <p className="mt-2 text-sm">The local Bar business details or signature-verified add-on feature list are unavailable. This screen stays locked until the local authority confirms access. No cloud data or entitlement change was requested.</p>
    <button type="button" className="mt-4 inline-flex rounded bg-amber-700 px-4 py-2 font-semibold text-white disabled:opacity-50" disabled={refreshing} onClick={async () => {
      setRefreshing(true); setReadMessage('')
      try { await access?.refreshEntitlement?.({ forceFresh: true }) }
      catch (cause) { setReadMessage(cause?.message || 'The local feature list is still unavailable. Refresh the workspace after local service health is restored.') }
      finally { setRefreshing(false) }
    }}>{refreshing ? 'Checking local access…' : 'Refresh local access'}</button>
    {readMessage && <p className="mt-3 text-sm" role="alert">{readMessage}</p>}
    <a className="mt-4 inline-flex rounded border border-amber-700 px-4 py-2 font-semibold" href="#/hpos/manage">Open Manage</a>
  </section>
  if (verified && enabled && addonState.canOpen) return gatedChild(addonState)
  const blockedByName = addonState.blockedBy
    ? (BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === addonState.blockedBy)?.displayName || addonState.blockedBy)
    : null
  const heading = addonState.reason === 'hidden-here' ? 'Hidden on this till'
    : addonState.reason === 'prerequisite-missing' ? `Needs ${blockedByName} first`
    : addonState.reason === 'prerequisite-hidden' ? `Needs ${blockedByName} switched on`
    : addonState.reason === 'not-owned' ? 'Not included in your licence'
    : 'This add-on is not available here'
  const detail = addonState.reason === 'hidden-here'
    ? 'This add-on is switched off on this till. Your licence is unchanged and no data is deleted.'
    : addonState.reason === 'prerequisite-missing'
      ? `${blockedByName} is not included in your licence, and this add-on needs it.`
      : addonState.reason === 'prerequisite-hidden'
        ? `${blockedByName} is switched off on this till, so this add-on stays hidden too.`
        : addonState.reason === 'not-owned'
          ? 'This add-on is not part of the licence installed on this Bar.'
          : 'This screen stays locked until the local authority confirms access. No cloud data or entitlement change was requested.'
  return <section className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">{heading}</h1>
    <p className="mt-2 text-sm">{detail}</p>
    <div className="mt-4 flex flex-wrap gap-2">
      {addonState.action !== 'none' && addonState.actionLabel && <a className="inline-flex rounded bg-amber-700 px-4 py-2 font-semibold text-white" href="#/settings?tab=license">{addonState.actionLabel}</a>}
      <a className="mt-4 inline-flex rounded border border-amber-700 px-4 py-2 font-semibold" href="#/hpos/manage">Open Manage</a>
    </div>
  </section>
}

function LocalBarLoading() {
  return <div className="p-8 text-sm text-slate-600" role="status">Loading Bar workspace…</div>
}

function LocalBarBusinessSelectionRequired({ status }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const returnToChooser = async () => {
    if (busy) return
    setBusy('chooser'); setError('')
    try {
      const result = await window.api?.barLocal?.showWorkspaceChooser?.()
      if (result?.workspace !== 'chooser' || (result?.switched !== true && result?.restart_required !== true)) {
        throw new Error('The Bar setup chooser did not confirm this change. Existing records are preserved.')
      }
    } catch (cause) {
      setError(cause?.message || 'Could not open Bar setup choices. Existing records are preserved.')
      setBusy('')
    }
  }
  const openRestaurant = async () => {
    if (busy) return
    setBusy('cloud'); setError('')
    try {
      const result = await window.api?.barLocal?.selectCloudWorkspace?.()
      if (result?.workspace !== 'cloud' || (result?.switched !== true && result?.restart_required !== true)) {
        throw new Error('Restaurant did not confirm the workspace change. Local Bar data is preserved.')
      }
    } catch (cause) {
      setError(cause?.message || 'Could not open Restaurant. Local Bar data is preserved.')
      setBusy('')
    }
  }
  // No local Bar is selected. Offer a clear route to the existing shared plain
  // sign-in form. No admin wording; ordinary Bar credentials are never sent to
  // the cloud — local Bar sign-in requires a selected local Bar. Reuse the same
  // workspace transition and only open Login once the switch is confirmed.
  const openSignIn = async () => {
    if (busy) return
    setBusy('signin'); setError('')
    try {
      const result = await window.api?.barLocal?.selectCloudWorkspace?.()
      if (result?.workspace !== 'cloud' || (result?.switched !== true && result?.restart_required !== true)) {
        throw new Error('The workspace change was not confirmed. Local Bar data is preserved.')
      }
      window.location.hash = '#/login'
    } catch (cause) {
      setError(cause?.message || 'Could not open sign-in. Local Bar data is preserved.')
      setBusy('')
    }
  }
  const setupPrefill = status?.setup_prefill && typeof status.setup_prefill === 'object' ? status.setup_prefill : null
  if (setupPrefill?.entry_mode === 'commission') {
    return <Suspense fallback={<LocalBarLoading />}><BarMainServerSetupWizard status={status} onBack={() => void returnToChooser()} /></Suspense>
  }
  return <main className="min-h-screen grid place-items-center bg-[#f6efe7] px-5 py-8 text-[#36463a]">
    <section className="w-full max-w-lg rounded-2xl border border-[#decbb8] bg-white p-7 shadow-lg" aria-labelledby="bar-selection-title">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#a83c26]">Restaurant &amp; Bar POS</p>
      <h1 id="bar-selection-title" className="mt-2 text-2xl font-bold text-slate-900">Choose how to continue</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">No local Bar business is selected on this computer. Choose a Bar setup or recovery option first, or explicitly open Restaurant. Bar staff credentials are entered only after the local Bar is selected.</p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="mt-6 grid gap-3">
        <button type="button" disabled={Boolean(busy)} onClick={() => void openSignIn()} className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
          {busy === 'signin' ? 'Opening sign-in…' : 'Sign in'}
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void returnToChooser()} className="rounded-lg bg-[linear-gradient(135deg,#c95635,#a83c26)] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {busy === 'chooser' ? 'Opening Bar choices…' : 'Choose, set up, connect or restore a Bar'}
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void openRestaurant()} className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
          {busy === 'cloud' ? 'Opening Restaurant…' : 'Open Restaurant / Welcome'}
        </button>
      </div>
    </section>
  </main>
}

function LocalBarSavedProfileUnavailable() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const returnToChooser = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const result = await window.api?.barLocal?.showWorkspaceChooser?.()
      if (result?.workspace !== 'chooser' || (result?.switched !== true && result?.restart_required !== true)) {
        throw new Error('The Bar setup chooser did not confirm this change. Existing records are preserved.')
      }
    } catch (cause) {
      setError(cause?.message || 'Could not open Bar setup choices. Existing records are preserved.')
      setBusy(false)
    }
  }
  return <main className="min-h-screen grid place-items-center bg-[#f6efe7] px-5 py-8 text-[#36463a]">
    <section className="w-full max-w-lg rounded-2xl border border-red-200 bg-white p-7 shadow-lg" aria-labelledby="bar-profile-unavailable-title" role="alert">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#a83c26]">Saved Bar</p>
      <h1 id="bar-profile-unavailable-title" className="mt-2 text-2xl font-bold text-slate-900">The saved Bar could not be opened</h1>
      <p className="mt-2 text-sm leading-6 text-slate-600">This computer has a completed Bar setup, but its protected authority profile could not be loaded. Bar commissioning, cloud sign-in and trading were not started. Your saved setup, records and operating data are preserved.</p>
      <p className="mt-3 text-sm leading-6 text-slate-600">Open Bar setup choices and use the saved Bar recovery path. If the same message appears, contact support with this message and keep the saved Bar profile on this computer.</p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="mt-6 grid gap-3">
        <button type="button" disabled={busy} onClick={() => void returnToChooser()} className="rounded-lg bg-[linear-gradient(135deg,#c95635,#a83c26)] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? 'Opening Bar setup choices…' : 'Back to Bar setup choices'}
        </button>
        <button type="button" disabled={busy} onClick={() => window.location.reload()} className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">
          Check again
        </button>
      </div>
    </section>
  </main>
}

function LocalBarLicenseBanner({ license }) {
  const [backup, setBackup] = useState({ busy: false, message: '', error: '' })
  const locked = license?.locked === true
  const days = typeof license?.days_remaining === 'number' ? license.days_remaining : null
  const runBackup = async () => {
    if (backup.busy) return
    setBackup({ busy: true, message: '', error: '' })
    try {
      const createBase = window.api?.barLocal?.adminCreateRecoveryBase
      if (typeof createBase !== 'function') throw new Error('This app build cannot create a verified backup. Update the Bar app and service together, then retry.')
      const requestId = window.crypto?.randomUUID?.()
      if (!requestId) throw new Error('A stable backup request reference could not be created. No backup was started.')
      const result = await createBase({ request_id: requestId, reason: 'Licence-lock backup from the trading banner', confirm: 'CREATE_RECOVERY_BASE' })
      const job = result?.result
      if (result?.ok !== true || !job || typeof job !== 'object' || Array.isArray(job)
        || job.id !== requestId || job.kind !== 'base' || !['running', 'complete'].includes(String(job.state))) {
        throw new Error('The encrypted backup was not confirmed (no verified job result). Keep trading locked, change nothing, and retry or open Local Recovery.')
      }
      setBackup({ busy: false, message: `Encrypted backup ${job.state === 'complete' ? 'created' : 'started'} in the Bar backup folder. Open Local Recovery to verify it, then copy it off this computer.`, error: '' })
    } catch (error) {
      setBackup({ busy: false, message: '', error: error?.message || 'The encrypted backup could not be created.' })
    }
  }
  return <section role={locked ? 'alert' : 'status'} style={{ margin: '12px 16px 0', padding: '12px 14px', borderRadius: 12, border: `1px solid ${locked ? '#e3a08f' : '#e6cf9a'}`, background: locked ? '#fff1ef' : '#fff8e8', color: '#5b3a2e', fontSize: 13, lineHeight: 1.5 }}>
    <strong style={{ display: 'block', fontSize: 14 }}>{locked ? 'Trading is locked' : days === null ? 'Licence active' : `Trial: ${days} day${days === 1 ? '' : 's'} left`}</strong>
    <span>{locked
      ? 'Your trial or licence has expired. Your data is safe on this computer - back it up, then install a licence to keep trading.'
      : 'Keep this Bar connected to your account so trading continues after the trial.'}</span>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
      <button type="button" onClick={() => void runBackup()} disabled={backup.busy} style={{ border: 0, borderRadius: 8, background: '#3d2b34', color: '#fff', padding: '7px 10px', fontSize: 12, fontWeight: 700 }}>{backup.busy ? 'Backing up…' : 'Back up my data now'}</button>
      <small>Install or renew a licence in Settings → Subscription &amp; access as the owner.</small>
    </div>
    {backup.message && <span style={{ display: 'block', marginTop: 6, color: '#28624d' }}>{backup.message}</span>}
    {backup.error && <span style={{ display: 'block', marginTop: 6, color: '#9a3027' }}>{backup.error}</span>}
  </section>
}

function LocalBarRouteUnavailable({ area = 'This screen', restaurantOnly = false }) {
  return <section className="m-6 rounded-2xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">{restaurantOnly ? `${area} is not part of the Bar workspace` : `${area} is not available in local Bar mode yet`}</h1>
    <p className="mt-2 text-sm">{restaurantOnly
      ? 'This page belongs to the Restaurant cloud workspace. A Bar keeps its records on this computer, so it is not offered here.'
      : 'This screen has no verified local database workflow yet. Its hosted data/actions are disabled here, and no request was sent. The original cloud Restaurant screen remains unchanged.'}</p>
    <a className="mt-4 inline-flex rounded bg-amber-700 px-4 py-2 font-semibold text-white" href="#/hpos/pos">Go to Sell</a>
  </section>
}

/** @param {any} result @param {{businessId: string, outletId: string, actorId: string, deviceId: string, role: string}} scope */
function isVerifiedLocalBootstrap(result, scope) {
  const data = result?.data
  return result?.complete === true && result?.pagination?.has_more === false
    && Number.isSafeInteger(result?.snapshot_watermark) && result.snapshot_watermark >= 0
    && Array.isArray(result?.unavailable) && result.unavailable.length === 0
    && result?.scope?.business_id === scope.businessId && result?.scope?.outlet_id === scope.outletId
    && result?.scope?.actor_staff_id === scope.actorId && result?.scope?.device_id === scope.deviceId
    && result?.scope?.role === scope.role
    && data && typeof data === 'object' && !Array.isArray(data)
    && data?.business?.id === scope.businessId && data?.outlet?.id === scope.outletId
    && typeof data?.business?.name === 'string' && data.business.name.trim().length > 0
    && typeof data?.business?.currency === 'string' && /^[A-Z]{3}$/.test(data.business.currency)
    && typeof data?.business?.timezone === 'string' && data.business.timezone.trim().length > 0
    && typeof data?.outlet?.name === 'string' && data.outlet.name.trim().length > 0
    && data?.operator?.staff_id === scope.actorId
    && data?.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
}

/**
 * Effective local entitlement, projected only from verified service results:
 * the bootstrap authority identity (business/authority/epoch) must match the
 * signed-in scope, and a fresh in-session licence read must agree with it
 * (same feature list, consistent locked/reason/expiry shape). An active trial
 * includes every add-on; an active signed licence contributes exactly its
 * installed features. Anything else — absent, expired, mismatched, stale or
 * unread — stays locked. The SQL service remains the enforcement boundary.
 * @param {unknown} authorityValue
 * @param {string} businessId
 * @param {string} expectedAuthorityId
 * @param {unknown} licenseValue fresh in-session licence read (never a cache)
 * @param {string[]} trialFeatureKeys every add-on key included during trial
 */
function readLocalEntitlementState(authorityValue, businessId, expectedAuthorityId, licenseValue, trialFeatureKeys) {
  const unverified = { status: 'unverified', version: null, features: [] }
  if (!authorityValue || typeof authorityValue !== 'object' || Array.isArray(authorityValue)) return unverified
  const authority = /** @type {Record<string, unknown>} */ (authorityValue)
  const version = authority.entitlement_version
  const features = authority.entitlement_features
  const authorityId = typeof authority.authority_id === 'string' ? authority.authority_id.toLowerCase() : ''
  const authorityBusinessId = typeof authority.business_id === 'string' ? authority.business_id.toLowerCase() : ''
  const expectedId = expectedAuthorityId.toLowerCase()
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const identityVerified = uuidPattern.test(authorityId)
    && (!expectedId || authorityId === expectedId)
    && uuidPattern.test(authorityBusinessId)
    && authorityBusinessId === businessId.toLowerCase()
    && Number.isSafeInteger(authority.authority_epoch) && Number(authority.authority_epoch) > 0
  if (!identityVerified || !Number.isSafeInteger(version) || Number(version) < 0
    || !Array.isArray(features) || !features.every((feature) => typeof feature === 'string')) {
    return unverified
  }
  if (!licenseValue || typeof licenseValue !== 'object' || Array.isArray(licenseValue)) return unverified
  const license = /** @type {Record<string, unknown>} */ (licenseValue)
  const reasons = ['trial_active', 'license_active', 'trial_expired', 'license_expired']
  const licenseFeatures = license.features
  const featuresMatch = Array.isArray(licenseFeatures)
    && licenseFeatures.every((feature) => typeof feature === 'string')
    && [...licenseFeatures].sort().join('|') === [...features].sort().join('|')
  const lockedConsistent = license.locked === (license.reason === 'trial_expired' || license.reason === 'license_expired')
  const daysValid = license.days_remaining === null
    ? license.reason === 'license_active' && license.license_perpetual === true
    : Number.isSafeInteger(license.days_remaining) && Number(license.days_remaining) >= 0
  if (!reasons.includes(String(license.reason)) || typeof license.locked !== 'boolean'
    || !lockedConsistent || !featuresMatch || !daysValid) {
    return unverified
  }
  if (license.locked === true) {
    if (version === 0 && features.length === 0) return { status: 'absent', version, features: [] }
    return { status: 'expired', version, features: [] }
  }
  if (license.reason === 'trial_active') {
    return { status: 'verified', version, features: [...trialFeatureKeys], trial: true }
  }
  if (license.reason === 'license_active') {
    // Base-only paid licence: verified with zero premium add-on features.
    // The SQL reason already encodes has-licence (version/expiry), and the
    // feature cross-check above binds this read to the same authority row.
    // Policy (one decision, UI = SQL assert_feature/source posting): if the
    // trial remainder is still live after purchase, trial features stay
    // available until trial expiry; after that, only installed add-ons.
    const trialExpires = typeof license.trial_expires_at === 'string' ? Date.parse(license.trial_expires_at) : NaN
    const serverTime = typeof license.server_time === 'string' ? Date.parse(license.server_time) : NaN
    if (Number.isFinite(trialExpires) && Number.isFinite(serverTime) && trialExpires > serverTime) {
      return { status: 'verified', version, features: [...new Set([...trialFeatureKeys, ...features])], trial: true }
    }
    return { status: 'verified', version, features: [...features] }
  }
  return unverified
}

/** @param {{status: Record<string, unknown>, onLogout: () => void, initialLoginNotice?: string}} props */
class LocalBarErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) { console.error('[LocalBar] screen render failed', error) }
  render() {
    if (this.state.error) {
      const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
      return <main className="min-h-screen grid place-items-center bg-[#f6efe7] px-5 py-8 text-[#36463a]">
        <section role="alert" className="w-full max-w-lg rounded-2xl border border-amber-200 bg-white p-7 shadow-lg">
          <h1 className="text-2xl font-bold text-slate-900">This screen could not be shown</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">Your saved Bar data is unchanged. Go back to the Bar setup choices and reopen the Bar, or reload this window.</p>
          <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">{message}</p>
          <div className="mt-5 grid gap-3">
            <button type="button" onClick={() => { void window.api?.barLocal?.showWorkspaceChooser?.() }} className="rounded-lg bg-[linear-gradient(135deg,#c95635,#a83c26)] px-4 py-3 text-sm font-semibold text-white">Back to Bar setup choices</button>
            <button type="button" onClick={() => window.location.reload()} className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800">Reload this screen</button>
          </div>
        </section>
      </main>
    }
    return this.props.children
  }
}

export default function LocalBarHposShell({ status, onLogout, initialLoginNotice = '' }) {
  const [baseSession, setSession] = useState(status.session ?? null)
  const [serving, setServing] = useState(/** @type {any} */ (null))
  const servingGeneration = useRef(0)
  // The signed-in workspace remains open while a shared till is locked. Its
  // base owner's capabilities must never leak into the active operator UI.
  const session = useMemo(() => localBarServingSessionView(baseSession, serving), [baseSession, serving])
  useEffect(() => {
    if (!baseSession) { setServing(null); return undefined }
    let active = true
    const refresh = async () => {
      const generation = ++servingGeneration.current
      try {
        const value = await window.api?.barLocal?.getServingSession?.()
        if (active && generation === servingGeneration.current) setServing(value || null)
      } catch {
        if (active && generation === servingGeneration.current) setServing(null)
      }
    }
    const lock = () => { ++servingGeneration.current; setServing(null) }
    const unlock = () => { void refresh() }
    window.addEventListener('bar-till-operator-cleared', lock)
    window.addEventListener('bar-till-operator-activated', unlock)
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 5000)
    return () => {
      active = false; ++servingGeneration.current; window.clearInterval(timer)
      window.removeEventListener('bar-till-operator-cleared', lock)
      window.removeEventListener('bar-till-operator-activated', unlock)
    }
  }, [baseSession])
  // The pre-login decision may only use the protected adapter scope. Labels,
  // prefill and setup-completion metadata are display/routing hints only.
  const localStart = classifyLocalBarStart(status)
  const savedLocalScope = localStart.kind === 'saved_authority' ? localStart.scope : null
  const trialBusinessId = String(session?.business_id || savedLocalScope?.business_id || '')
  const sessionScope = {
    businessId: String(session?.business_id || ''), outletId: String(session?.outlet_id || ''),
    actorId: String(session?.staff?.staff_id || ''), deviceId: String(session?.device_id || ''),
    role: String(session?.staff?.role || '')
  }
  const sessionScopeKey = Object.values(sessionScope).join('|')
  const currentSessionScopeRef = useRef(sessionScopeKey)
  currentSessionScopeRef.current = sessionScopeKey
  const bootstrapReadGenerationRef = useRef(0)
  const [postSetupNoticePending, setPostSetupNoticePending] = useState(status.post_setup_notice_pending === true)
  const [trialAddonPrefsVersion, setTrialAddonPrefsVersion] = useState(0)
  const [ownerAddonPrefs, setOwnerAddonPrefs] = useState(null)
  const toggleFullScreen = useCallback(async () => {
    try { await window.api?.barLocal?.toggleFullScreen?.() } catch { /* toggle is best-effort from the keyboard path */ }
  }, [])
  // Full screen is offered only on Sell and the customer/bar displays
  // (their own small top-right controls own the toggle there); F11 is scoped
  // to those routes only and never hijacks other Bar pages.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'F11') return
      const path = window.location.hash.replace(/^#/, '')
      if (!['/hpos/pos', '/hpos/', '/pos/customer-display', '/pos/bar-display'].includes(path)) return
      event.preventDefault()
      void toggleFullScreen()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleFullScreen])
  useEffect(() => {
    const bump = () => setTrialAddonPrefsVersion((value) => value + 1)
    window.addEventListener('bar-trial-addon-preference-changed', bump)
    return () => window.removeEventListener('bar-trial-addon-preference-changed', bump)
  }, [])
  useEffect(() => {
    let active = true
    let generation = 0
    const scope = { ...sessionScope }
    const refresh = async () => {
      const request = ++generation
      if (!scope.businessId || !scope.outletId || !scope.actorId || !scope.deviceId) return
      let values = null
      try {
        values = readOwnerAddonPreferences(await window.api.barLocal.query('owner.addon_preferences', {}), scope)
      } catch { /* An unavailable preference read keeps add-ons closed. */ }
      if (active && request === generation && currentSessionScopeRef.current === sessionScopeKey) {
        setOwnerAddonPrefs({ scopeKey: sessionScopeKey, values })
      }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 30000)
    window.addEventListener('focus', refresh)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
    // The key binds the read to the complete signed-in scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionScopeKey, trialAddonPrefsVersion])
  const currentOwnerAddonPrefs = ownerAddonPrefs?.scopeKey === sessionScopeKey ? ownerAddonPrefs.values : null
  const localAddonEnabled = useCallback((key) => {
    return ownerAddonDisplayEnabled(currentOwnerAddonPrefs, key, isTrialAddonEnabled(trialBusinessId, key))
  }, [currentOwnerAddonPrefs, trialBusinessId])
  // Licence state used for authorization must come from a fresh in-session
  // service read bound to the current sign-in scope — never a localStorage
  // cache from a previous session. The last verified read in THIS session is
  // kept while re-reading; a scope change discards it immediately.
  const [license, setLicense] = useState(null)
  const licenseReadGenerationRef = useRef(0)
  const licenseVerifiedAtRef = useRef(0)
  const trialActive = license?.reason === 'trial_active'
  const readLicense = useCallback(async () => {
    const generation = ++licenseReadGenerationRef.current
    const expectedScope = sessionScopeKey
    // A transient IPC blip must not instantly lock every add-on: keep the
    // last verified read in THIS session for up to 5 minutes, then drop to
    // unverified (the SQL service remains the enforcer either way).
    const keepLastVerified = () => {
      const fresh = licenseVerifiedAtRef.current > 0 && Date.now() - licenseVerifiedAtRef.current < 300000
      if (!fresh) setLicense(null)
    }
    try {
      const response = await window.api?.barLocal?.licenseStatus?.()
      if (generation !== licenseReadGenerationRef.current || currentSessionScopeRef.current !== expectedScope) return null
      const data = response?.license && typeof response.license === 'object' && !Array.isArray(response.license) ? response.license : null
      if (data) {
        licenseVerifiedAtRef.current = Date.now()
        setLicense(data)
      } else {
        keepLastVerified()
      }
      return data
    } catch {
      if (generation !== licenseReadGenerationRef.current || currentSessionScopeRef.current !== expectedScope) return null
      keepLastVerified()
      return null
    }
  }, [sessionScopeKey])
  useEffect(() => {
    setLicense(null)
    licenseVerifiedAtRef.current = 0
    void readLicense()
    const timer = setInterval(() => { void readLicense() }, 60_000)
    const onFocus = () => { void readLicense() }
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [readLicense, sessionScopeKey])
  // Trading-time visibility for database/disk trouble: staff see recovery
  // progress (and disk warnings) right in the POS, without a terminal.
  // Windows SCM owns the actual restart; this banner only reports state.
  const [dbRecovery, setDbRecovery] = useState(null)
  const [diskWarningCollapsed, setDiskWarningCollapsed] = useState(() => {
    try { return window.sessionStorage?.getItem('hpos-disk-warning-collapsed') === '1' } catch { return false }
  })
  useEffect(() => {
    // Keep the staff's collapse choice for this session; clear it when the
    // warning clears so the next low-space episode starts expanded.
    if (dbRecovery?.disk?.state !== 'warning') {
      try { window.sessionStorage?.removeItem('hpos-disk-warning-collapsed') } catch { /* best-effort */ }
      if (diskWarningCollapsed) setDiskWarningCollapsed(false)
    }
  }, [dbRecovery?.disk?.state]) // eslint-disable-line react-hooks/exhaustive-deps
  const collapseDiskWarning = (collapsed) => {
    setDiskWarningCollapsed(collapsed)
    try {
      if (collapsed) window.sessionStorage?.setItem('hpos-disk-warning-collapsed', '1')
      else window.sessionStorage?.removeItem('hpos-disk-warning-collapsed')
    } catch { /* best-effort */ }
  }
  useEffect(() => {
    if (!session?.staff?.staff_id) return undefined
    let active = true
    let timer = null
    const poll = async () => {
      let next = null
      try {
        next = await window.api?.barLocal?.databaseRecoveryStatus?.() ?? null
      } catch {
        next = { phase: 'service_down' }
      }
      if (!active) return
      if (next) setDbRecovery(next)
      const down = Boolean(next?.phase && next.phase !== 'ready')
      timer = setTimeout(poll, down ? 2000 : 30000)
    }
    void poll()
    return () => { active = false; if (timer) clearTimeout(timer) }
  }, [session?.staff?.staff_id])
  // §5 item 2: daily licence delivery is scheduled by the trusted
  // Main-process coordinator (entitlementDelivery.js) on sign-in — never by
  // a renderer timer. The renderer only re-reads local projections after an
  // operator-triggered refresh (buttons below); a coordinator-installed
  // grant is picked up by the normal licence/bootstrap reads.
  const [bootstrap, setBootstrap] = useState(null)
  const [bootstrapError, setBootstrapError] = useState('')
  const [businessProfileSnapshot, setBusinessProfileSnapshot] = useState(null)
  const handleLocalLogout = useCallback(() => { setSession(null); onLogout() }, [onLogout])
  const refreshLocalBootstrap = useCallback(async () => {
    const requestGeneration = ++bootstrapReadGenerationRef.current
    const expectedScope = {
      businessId: String(session?.business_id || ''), outletId: String(session?.outlet_id || ''),
      actorId: String(session?.staff?.staff_id || ''), deviceId: String(session?.device_id || ''),
      role: String(session?.staff?.role || '')
    }
    const expectedKey = Object.values(expectedScope).join('|')
    if (Object.values(expectedScope).some((value) => !value)) throw new Error('The signed-in Bar scope is incomplete. Sign in again before refreshing local authority details.')
    const result = await window.api.barLocal.query('bootstrap', {})
    if (requestGeneration !== bootstrapReadGenerationRef.current) return null
    if (!isVerifiedLocalBootstrap(result, expectedScope) || currentSessionScopeRef.current !== expectedKey) {
      throw new Error('The local Bar service returned incomplete business details or a result for a changed sign-in scope.')
    }
    setBootstrap(result.data)
    setBootstrapError('')
    return result.data
  }, [sessionScopeKey])
  useEffect(() => {
    let active = true
    setBootstrap(null)
    setBootstrapError('')
    if (!session?.staff?.staff_id || !Array.isArray(session.staff.capabilities) || !session.staff.capabilities.includes('pos.view')) return () => { active = false }
    refreshLocalBootstrap().catch((error) => {
      if (active) setBootstrapError(error?.message || 'Local Bar business details are unavailable.')
    })
    return () => { active = false }
  }, [refreshLocalBootstrap, session?.staff?.staff_id, session?.staff?.capabilities])

  // Self-heal a failed bootstrap read (e.g. service was still restarting at
  // sign-in) instead of leaving add-ons locked behind the degraded identity.
  useSelfHealingRetry({
    active: Boolean(bootstrapError) && Boolean(session?.staff?.staff_id)
      && Array.isArray(session?.staff?.capabilities) && session.staff.capabilities.includes('pos.view'),
    retry: async () => {
      try { await refreshLocalBootstrap() } catch (error) {
        setBootstrapError(error?.message || 'Local Bar business details are unavailable.')
      }
    },
  })
  useEffect(() => {
    const eventName = 'bar-local-business-profile-updated'
    const expectedSessionKey = sessionScopeKey
    const handleProfileUpdate = async (event) => {
      const detail = event?.detail
      if (!detail || detail.business_id !== sessionScope.businessId || detail.outlet_id !== sessionScope.outletId
        || detail.actor_staff_id !== sessionScope.actorId || detail.device_id !== sessionScope.deviceId
        || detail.role !== sessionScope.role || !/^[0-9a-f-]{36}$/i.test(String(detail.authority_id || ''))
        || !Number.isSafeInteger(detail.authority_epoch) || detail.authority_epoch < 0) return
      if (currentSessionScopeRef.current !== expectedSessionKey) return

      // Invalidate an older in-flight bootstrap read before asking the local
      // authority for the committed profile and receipt identity again.
      ++bootstrapReadGenerationRef.current
      setBootstrap(null)
      setBusinessProfileSnapshot(null)
      setBootstrapError('')
      const matchesCurrentScope = (current) => {
        const activeSession = current?.session
        const staff = activeSession?.staff
        const authority = current?.adapter?.authority
        return current?.authority_mode === 'bar_local' && current?.session_active === true
          && activeSession?.business_id === detail.business_id && activeSession?.outlet_id === detail.outlet_id
          && activeSession?.device_id === detail.device_id && staff?.staff_id === detail.actor_staff_id
          && staff?.role === detail.role && authority?.authority_mode === 'bar_local'
          && authority?.business_id === detail.business_id && authority?.active_outlet_id === detail.outlet_id
          && authority?.authority_id === detail.authority_id && authority?.authority_epoch === detail.authority_epoch
      }
      try {
        const before = await window.api.barLocal.getStatus()
        if (currentSessionScopeRef.current !== expectedSessionKey) return
        if (!matchesCurrentScope(before)) throw new Error('The local Bar, outlet, operator or authority changed. Sign in again before refreshing business identity.')
        const refreshed = await refreshLocalBootstrap()
        if (!refreshed || currentSessionScopeRef.current !== expectedSessionKey) return
        const after = await window.api.barLocal.getStatus()
        if (currentSessionScopeRef.current !== expectedSessionKey) return
        if (!matchesCurrentScope(after)) throw new Error('The authority changed while business identity refreshed. No unverified details are shown.')
      } catch (error) {
        if (currentSessionScopeRef.current !== expectedSessionKey) return
        setBootstrap(null)
        setBusinessProfileSnapshot(null)
        setBootstrapError(error?.message || 'The saved local business identity could not be reverified. Refresh local details before continuing.')
      }
    }
    window.addEventListener(eventName, handleProfileUpdate)
    return () => window.removeEventListener(eventName, handleProfileUpdate)
  }, [refreshLocalBootstrap, sessionScopeKey])
  const staff = session?.staff && typeof session.staff === 'object' ? session.staff : null
  const capabilityNames = Array.isArray(staff?.capabilities)
    ? staff.capabilities.filter((name) => typeof name === 'string') : []
  const localUser = useMemo(() => staff ? ({
    id: String(staff.staff_id || ''),
    email: typeof staff.email === 'string' ? staff.email : null,
    name: String(staff.display_name || 'Bar staff'),
    role: String(staff.role || 'cashier'),
    lodge_id: String(session?.business_id || bootstrap?.scope?.business_id || ''),
    capability_overrides: {},
    allowed_outlet_ids: [String(session?.outlet_id || bootstrap?.scope?.outlet_id || '')].filter(Boolean),
    localAuthority: true
  }) : null, [staff, session?.business_id, session?.outlet_id, bootstrap?.scope?.business_id, bootstrap?.scope?.outlet_id])
  const entitlementBusinessId = String(bootstrap?.business?.id || bootstrap?.scope?.business_id || '')
  // Bind the entitlement to the protected adapter authority, not to the same
  // bootstrap object it is read from, so a mismatched or absent committed
  // authority stays fail-closed (unverified, no features).
  const trialFeatureKeys = useMemo(() => LOCAL_BAR_ADDON_CATALOG.map((addon) => addon.addonKey), [])
  const localEntitlement = useMemo(() => readLocalEntitlementState(
    bootstrap?.authority,
    entitlementBusinessId,
    String(savedLocalScope?.authority_id || ''),
    license,
    trialFeatureKeys
  ), [bootstrap?.authority, entitlementBusinessId, savedLocalScope?.authority_id, license, trialFeatureKeys])
  const localAccess = useMemo(() => {
    const base = buildCapabilitySnapshot({ role: localUser?.role || 'cashier', productId: 'hospitality-pos' })
    const capabilityKeys = new Set([...Object.keys(base.capabilities), ...capabilityNames])
    const capabilities = Object.fromEntries([...capabilityKeys].map((name) => [name, capabilityNames.includes(name)]))
    // The local authority names a few gates differently from the original cloud
    // screens. Derive those original names from the server-issued capability
    // list only — never from a visible control. Scoped PostgreSQL commands
    // remain the enforcement boundary for the underlying actions.
    capabilities['pos.service'] = capabilityNames.includes('pos.service')
      || capabilityNames.includes('pos.view') || capabilityNames.includes('pos.manage')
    capabilities['reports.view'] = capabilityNames.includes('reports.view') || capabilityNames.includes('pos.reports')
    // Reports export gates on the hosted reports.export name in the original
    // screen; the local service issues/enforces export.manage (Main also
    // re-checks pos.reports + export.manage before writing any file).
    capabilities['reports.export'] = capabilityNames.includes('reports.export') || capabilityNames.includes('export.manage')
    capabilities['settings.manage_general'] = capabilityNames.includes('settings.manage')
    // Payroll navigation is catalogued under accounting.payroll_view (the
    // hosted name); the local service only ever issues accounting.manage,
    // which the local screen and SQL enforce. Derive visibility from the
    // server-issued capability (F37) — never widen access to fix navigation.
    capabilities['accounting.payroll_view'] = capabilityNames.includes('accounting.payroll_view')
      || capabilityNames.includes('accounting.manage')
    // Same rule for the other hosted names the hub/palette still catalogues
    // (R02): derive each from the local registry capability that the server
    // actually enforces for that screen's reads — staff.list/roster and
    // workforce.attendance.* require staff.manage; expenses.list requires
    // accounting.read; settings.update/business.profile.update and
    // audit.search require settings.manage; control.incidents.* require
    // pos.manage. Without these derivations the hub/palette hid Team,
    // Expenses, Settings, Audit/System Health and Incident search from
    // every local role, including the owner.
    capabilities['staff.view'] = capabilityNames.includes('staff.view')
      || capabilityNames.includes('staff.manage')
    capabilities['expenses.view'] = capabilityNames.includes('expenses.view')
      || capabilityNames.includes('accounting.read')
    capabilities['settings.view'] = capabilityNames.includes('settings.view')
      || capabilityNames.includes('settings.manage')
    capabilities['audit.view'] = capabilityNames.includes('audit.view')
      || capabilityNames.includes('settings.manage')
    capabilities['system.health'] = capabilityNames.includes('system.health')
      || capabilityNames.includes('settings.manage')
    capabilities['incident_log.view'] = capabilityNames.includes('incident_log.view')
      || capabilityNames.includes('pos.manage')
    const entitlementsVerified = localEntitlement.status === 'verified'
    const enabled = new Set(entitlementsVerified ? localEntitlement.features : [])
    // Every add-on is included during the 30-day trial. After it, a signed
    // grant decides ownership. In both cases the owner may turn one off.
    // Ownership and the device-local display preference are separate lists
    // (F13): enterprise_addons gates features (owned ∩ enabled), while
    // owned_addons keeps every owned switch reachable in Settings even when
    // it is currently turned off on this till.
    const { enterpriseAddons, ownedAddons } = deriveLocalBarAddonLists({
      trialActive: trialActive && entitlementsVerified,
      enabledKeys: enabled,
      preferenceEnabled: localAddonEnabled
    })
    return {
      ...base,
      capabilities,
      effectiveCapabilities: capabilities,
      capabilityOverrides: {},
      entitlement: { product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: enterpriseAddons, owned_addons: ownedAddons,
        addon_preferences: currentOwnerAddonPrefs,
        // The commercial context validator requires an accessible status.
        // During the trial every add-on is included; an expired trial with no
        // licence reports expired. The local SQL service remains the enforcer.
        status: license?.locked === true ? 'expired' : trialActive ? 'trial' : 'licensed',
        subscription_state: license?.locked === true ? 'expired' : trialActive ? 'trial' : 'active',
        expired: license?.locked === true,
        // The header trial pill reads this. The local licence read is the only
        // source of the remaining days; never invent them.
        daysLeft: typeof license?.days_remaining === 'number' ? license.days_remaining : undefined,
        local_entitlement_status: localEntitlement.status, local_entitlement_version: localEntitlement.version },
      allowedOutletIds: localUser?.allowed_outlet_ids || [],
      refreshEntitlement: async () => { await readLicense(); return refreshLocalBootstrap() }
    }
  }, [localUser, capabilityNames.join('|'), localEntitlement, refreshLocalBootstrap, readLicense, license, localAddonEnabled, currentOwnerAddonPrefs])
  // G1 subscription: a grant installed by sync (or signed-file import ping)
  // re-resolves access immediately — gates/tabs repaint from the same
  // resolver, restricted data drops with the re-render, no poll wait.
  useEffect(() => {
    const unsubscribe = window.api?.barLocal?.onEntitlementChanged?.(() => {
      void readLicense()
      void refreshLocalBootstrap()
    })
    return () => { try { unsubscribe?.() } catch { /* noop */ } }
  }, [readLicense, refreshLocalBootstrap])
  const business = bootstrap?.business || {}
  const outlet = bootstrap?.outlet || {}
  const businessId = String(
    business.id || bootstrap?.scope?.business_id || session?.business_id
      || savedLocalScope?.business_id || ''
  )
  const verifiedBusinessName = typeof business.name === 'string' && business.name.trim() ? business.name.trim() : ''
  // Credential-free display identity from the saved Bar's own protected
  // profile. It names the pre-login form only and never establishes authority.
  const savedBusinessName = typeof status.business_name === 'string' && status.business_name.trim()
    ? status.business_name.trim().slice(0, 200) : ''
  const businessIdentityLabel = verifiedBusinessName || savedBusinessName || (bootstrapError ? 'Business details unavailable' : 'Loading local business…')
  useEffect(() => {
    let active = true
    setBusinessProfileSnapshot(null)
    const outletId = String(session?.outlet_id || '')
    const actorId = String(session?.staff?.staff_id || '')
    const deviceId = String(session?.device_id || '')
    if (!bootstrap || !businessId || !outletId || !actorId || !deviceId) return () => { active = false }
    window.api?.barLocal?.query?.('business.profile', {}).then((response) => {
      const data = response?.data
      const profile = data?.profile
      const profileFields = ['company_name', 'address', 'city', 'country', 'phone', 'email', 'website', 'vat_number', 'logo_data_url']
      if (response?.complete !== true || response?.pagination?.has_more !== false
        || !Array.isArray(response?.unavailable) || response.unavailable.length !== 0
        || !Number.isSafeInteger(response?.snapshot_watermark) || response.snapshot_watermark < 0
        || response?.scope?.business_id !== businessId || response?.scope?.outlet_id !== outletId
        || response?.scope?.actor_staff_id !== actorId || response?.scope?.device_id !== deviceId
        || response?.scope?.role !== String(session?.staff?.role || '')
        || !data || data.id !== businessId || typeof data.name !== 'string'
        || typeof data.currency !== 'string' || typeof data.timezone !== 'string'
        || data.name !== bootstrap?.business?.name || data.currency !== bootstrap?.business?.currency
        || data.timezone !== bootstrap?.business?.timezone
        || !profile || typeof profile !== 'object' || Array.isArray(profile)
        || profileFields.some((key) => Object.hasOwn(profile, key) && typeof profile[key] !== 'string')
        || (Object.hasOwn(profile, 'logo_data_url') && (typeof profile.logo_data_url !== 'string' || profile.logo_data_url.length > 174786
          || (profile.logo_data_url !== '' && !/^data:image\/png;base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(profile.logo_data_url))))
        || !Number.isSafeInteger(data.version) || data.version < 1) {
        throw new Error('The local business profile did not return a complete result for this signed-in Bar scope.')
      }
      if (active) setBusinessProfileSnapshot({ businessId, outletId, actorId, deviceId, profile, bootstrapSnapshot: bootstrap })
    }).catch(() => {
      // Profile details are optional receipt context. An unavailable profile
      // must never block Till bootstrap or fall back to a cloud record.
      if (active) setBusinessProfileSnapshot(null)
    })
    return () => { active = false }
  }, [bootstrap, businessId, session?.outlet_id, session?.staff?.staff_id, session?.device_id])
  const verifiedReceiptProfile = businessProfileSnapshot?.businessId === businessId
    && businessProfileSnapshot?.outletId === String(session?.outlet_id || '')
    && businessProfileSnapshot?.actorId === String(session?.staff?.staff_id || '')
    && businessProfileSnapshot?.deviceId === String(session?.device_id || '')
    && businessProfileSnapshot?.bootstrapSnapshot === bootstrap
    ? businessProfileSnapshot.profile : {}
  const bootstrapSetting = (key) => {
    const row = bootstrap?.settings?.[key]
    return row && typeof row === 'object' && Object.hasOwn(row, 'value') ? row.value : undefined
  }
  const receiptFooterRow = bootstrap?.settings?.receipt_footer
  const receiptFooter = receiptFooterRow && typeof receiptFooterRow === 'object'
    && Number.isSafeInteger(receiptFooterRow.version) && receiptFooterRow.version > 0
    && typeof receiptFooterRow.value === 'string' && receiptFooterRow.value.length <= 500
    ? receiptFooterRow.value : undefined
  const localSettings = useMemo(() => ({
    product_id: 'hospitality-pos',
    authority_mode: 'bar_local',
    authority_id: String(bootstrap?.authority?.authority_id || ''),
    authority_epoch: Number(bootstrap?.authority?.authority_epoch || 0),
    can_switch_business: status.workspace_isolation === 'dedicated_bar' || status.can_switch_workspace === true,
    id: businessId,
    lodge_id: businessId,
    business_name: businessIdentityLabel,
    lodge_name: businessIdentityLabel,
    company_name: typeof verifiedReceiptProfile.company_name === 'string' && verifiedReceiptProfile.company_name.trim()
      ? verifiedReceiptProfile.company_name.trim() : businessIdentityLabel,
    address: typeof verifiedReceiptProfile.address === 'string' ? verifiedReceiptProfile.address : '',
    city: typeof verifiedReceiptProfile.city === 'string' ? verifiedReceiptProfile.city : '',
    country: typeof verifiedReceiptProfile.country === 'string' ? verifiedReceiptProfile.country : '',
    phone: typeof verifiedReceiptProfile.phone === 'string' ? verifiedReceiptProfile.phone : '',
    email: typeof verifiedReceiptProfile.email === 'string' ? verifiedReceiptProfile.email : '',
    website: typeof verifiedReceiptProfile.website === 'string' ? verifiedReceiptProfile.website : '',
    vat_number: typeof verifiedReceiptProfile.vat_number === 'string' ? verifiedReceiptProfile.vat_number : '',
    logo: typeof verifiedReceiptProfile.logo_data_url === 'string' ? verifiedReceiptProfile.logo_data_url : '',
    receipt_footer: receiptFooter,
    property_type: 'bar',
    hospitality_mode: 'bar_only',
    outlet_id: String(outlet.id || session?.outlet_id || bootstrap?.scope?.outlet_id || ''),
    outlet_name: String(outlet.name || 'Bar'),
    device_id: String(session?.device_id || ''),
    // Cash handling is outlet-scoped. The legacy business-wide setting key is
    // retained for old clients but must not drive the active drawer workflow.
    cash_model: outlet.cash_model === 'shared_drawer' ? 'shared_drawer' : outlet.cash_model === 'personal_bank' ? 'personal_bank' : '',
    currency: String(business.currency || ''),
    timezone: String(business.timezone || '')
  }), [businessId, businessIdentityLabel, verifiedReceiptProfile, receiptFooter, business.currency, business.timezone, outlet.id, outlet.name, outlet.cash_model, outlet.version, session?.outlet_id, session?.device_id, bootstrap?.scope?.outlet_id, bootstrap?.authority?.authority_id, bootstrap?.authority?.authority_epoch])
  const authValue = useMemo(() => ({
    user: localUser,
    login: async (result) => {
      const nextSession = result?.session
      if (!nextSession?.staff || !nextSession?.outlet_id) {
        throw new Error('The local Bar service returned an incomplete staff session. Sign-in was not completed.')
      }
      setSession(nextSession)
      return nextSession.staff
    },
    logout: async () => {
      await window.api.barLocal.logout()
      handleLocalLogout()
      return null
    }
  }), [localUser, handleLocalLogout])
  const localProfile = useMemo(() => businessId ? ({
    lodge_id: businessId,
    label: businessIdentityLabel,
    lodge_name: businessIdentityLabel,
    business_name: businessIdentityLabel,
    property_type: 'bar',
    product_id: 'hospitality-pos',
    authority_mode: 'bar_local',
    status: 'ready'
  }) : null, [businessId, businessIdentityLabel])
  const localProfiles = useMemo(() => ({
    profiles: localProfile ? [localProfile] : [],
    activeProfile: localProfile,
    loading: Boolean(session && !bootstrap && !bootstrapError),
    profilesLoading: Boolean(session && !bootstrap && !bootstrapError),
    reloadProfiles: async () => localProfile ? [localProfile] : [],
    selectProfile: async (profileId) => String(profileId) === businessId ? localProfile : null,
    createDraftProfile: async () => { throw new Error('Create or switch businesses from the Hospitality POS business chooser.') },
    removeDraftProfile: async () => null
  }), [localProfile, session, bootstrap, bootstrapError, businessId])
  const localFeatures = useMemo(() => {
    const enabled = new Set(localEntitlement.status === 'verified' ? localEntitlement.features : [])
    const featureMap = Object.fromEntries(APP_FEATURES.map((feature) => [feature, enabled.has(feature)]))
    // G1: add-on-owned APP_FEATURES follow the SAME resolver outcome the
    // outer LocalBarAddonGate applies (owned vs subscribed/trial state),
    // not raw grant-feature presence — the verified trial projection lists
    // add-on keys, so the base map alone read every add-on feature as off
    // while the gate opened, and a switched-off add-on could still read
    // on. Base features keep the verified entitlement value above.
    const addonEntitlement = localAccess?.entitlement && typeof localAccess.entitlement === 'object' ? localAccess.entitlement : {}
    for (const addon of BAR_POS_ADDON_CATALOG) {
      const addonState = resolveBarAddonState({
        addonKey: addon.addonKey,
        trialActive: trialActive === true,
        licenseState: localEntitlement.status === 'expired' || license?.locked === true ? 'expired' : trialActive ? 'trial' : 'active',
        scopeVerified: localEntitlement.status === 'verified',
        isOwner: localUser?.role === 'owner',
        ownedKeys: new Set(Array.isArray(addonEntitlement.owned_addons) ? addonEntitlement.owned_addons : []),
        enabledKeys: new Set(Array.isArray(addonEntitlement.enterprise_addons) ? addonEntitlement.enterprise_addons : []),
        preferenceEnabled: localAddonEnabled
      })
      for (const feature of addon.includedFeatures || []) {
        if (Object.hasOwn(featureMap, feature)) featureMap[feature] = addonState.canOpen === true
      }
    }
    return featureMap
  }, [localEntitlement, localAccess, localUser, trialActive, license, localAddonEnabled])
  const emptyUnsaved = useMemo(
    /** @returns {import('../../app-context.jsx').UnsavedChangesGuardView} */
    () => ({ isDirty: false, confirmLeave: null }),
    []
  )
  const ownerSignInNotice = initialLoginNotice || (postSetupNoticePending
    ? 'Your Bar is ready. Sign in with the owner email and password you chose during setup.'
    : '')

  return <AuthContext.Provider value={authValue}>
    <ProfilesContext.Provider value={localProfiles}>
      <AccessContext.Provider value={localAccess}>
        <FeaturesContext.Provider value={localFeatures}>
          <OnlineRequestsContext.Provider value={{ count: 0, requests: [], refresh: () => {} }}>
            <SettingsContext.Provider value={{ settings: localSettings, setSettings: () => {} }}>
              <UnsavedChangesContext.Provider value={emptyUnsaved}>
                <HashRouter>
                  <LocalBarErrorBoundary>
                  <TrialAddonContext.Provider value={{ trialActive, businessId: trialBusinessId, license }}>
                  {!session && localStart.kind === 'unreadable_saved_profile'
                    ? <LocalBarSavedProfileUnavailable />
                    : !session && !businessId ? <LocalBarBusinessSelectionRequired status={status} /> : !session ? <div className="min-h-screen bg-slate-50">
                    <Login
                      localAuthority={true}
                      initialLoginNotice={ownerSignInNotice}
                      consumeLocalSetupNotice={postSetupNoticePending}
                      onLocalSetupNoticeConsumed={() => setPostSetupNoticePending(false)}
                    />
                  </div> : <Suspense fallback={<LocalBarLoading />}>
                    {license && (license.locked === true
                      || (typeof license.days_remaining === 'number' && license.days_remaining <= 7))
                      && <LocalBarLicenseBanner license={license} />}
                    {dbRecovery?.phase && dbRecovery.phase !== 'ready' && dbRecovery.phase !== 'unknown' && (
                      <div role="alert" style={{ margin: '10px 16px 0', padding: '10px 14px', borderRadius: '10px', background: 'rgba(191,72,45,.10)', border: '1px solid rgba(191,72,45,.35)', color: '#8d2f24', fontSize: '13px', fontWeight: 700 }}>
                        {dbRecovery.phase === 'restarting'
                          ? 'Local database is recovering saved data — selling resumes in a moment; saved sales are preserved.'
                          : 'Reconnecting to the local database — retrying automatically. If this does not clear within a few minutes, ask the owner or manager for help.'}
                      </div>
                    )}
                    {(dbRecovery?.disk?.state === 'warning' || dbRecovery?.disk?.state === 'critical') && (
                      dbRecovery.disk.state === 'warning' && diskWarningCollapsed ? (
                        <div role="alert" style={{ margin: '10px 16px 0', padding: '8px 14px', borderRadius: '10px', background: 'rgba(166,118,42,.12)', border: '1px solid rgba(166,118,42,.45)', color: '#6b4a0b', fontSize: '13px', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                          <span>Low disk space</span>
                          <button type="button" onClick={() => collapseDiskWarning(false)} style={{ fontWeight: 800, textDecoration: 'underline', cursor: 'pointer', background: 'none', border: 'none', color: 'inherit' }}>Show details</button>
                        </div>
                      ) : (
                        <div role="alert" style={{ margin: '10px 16px 0', padding: '10px 14px', borderRadius: '10px', background: dbRecovery.disk.state === 'critical' ? 'rgba(191,72,45,.12)' : 'rgba(166,118,42,.12)', border: `1px solid ${dbRecovery.disk.state === 'critical' ? 'rgba(191,72,45,.4)' : 'rgba(166,118,42,.45)'}`, color: dbRecovery.disk.state === 'critical' ? '#8d2f24' : '#6b4a0b', fontSize: '13px', fontWeight: 700 }}>
                          {dbRecovery.disk.state === 'critical'
                            ? 'Critically low disk space — trading commands are paused to protect saved data. Free space or copy backups to another drive (System Health → Local Recovery), then continue.'
                            : 'Low disk space on this PC — free space soon or copy recovery backups to another drive (System Health → Local Recovery) so the database cannot run out of space.'}
                          {dbRecovery.disk.state === 'warning' && (
                            <button type="button" onClick={() => collapseDiskWarning(true)} style={{ marginLeft: 10, fontWeight: 800, textDecoration: 'underline', cursor: 'pointer', background: 'none', border: 'none', color: 'inherit' }}>Hide details</button>
                          )}
                        </div>
                      )
                    )}
                    <Routes>
                      <Route element={<HposLayout />}>
                        <Route index element={<Navigate to="/hpos/pos" replace />} />
                        <Route path="hpos" element={<Navigate to="/hpos/pos" replace />} />
                        <Route path="hpos/pos" element={<HposTerminal />} />
                        <Route path="hpos/" element={<HposTerminal />} />
                        <Route path="hpos/floor" element={<HposFloorPlan />} />
                        <Route path="hpos/service" element={<LocalBarRouteUnavailable area="Reservations and waitlist" restaurantOnly />} />
                        <Route path="hpos/kitchen" element={<LocalBarRouteUnavailable area="Kitchen display" restaurantOnly />} />
                        <Route path="hpos/menu" element={<HposMenu />} />
                        <Route path="hpos/stock" element={<HposStock />} />
                        <Route path="hpos/checks" element={<HposOpenChecks />} />
                        <Route path="hpos/cash" element={<HposCashClose />} />
                        <Route path="hpos/shared-cashup" element={<HposSharedShiftClose />} />
                        <Route path="hpos/my-cashup" element={<HposMyCashup />} />
                        <Route path="hpos/shift-close" element={<HposSharedShiftClose />} />
                        <Route path="hpos/my-shift" element={<HposMyShift localAuthority />} />
                        <Route path="hpos/attendance" element={<Navigate to="/hpos/shift-close" replace />} />
                        <Route path="hpos/team" element={<HposTeam />} />
                        <Route path="hpos/my-sales" element={<HposMySales />} />
                        <Route path="pos/customer-display" element={<CustomerDisplay />} />
                        <Route path="pos/bar-display" element={<BarPrepDisplay />} />
                        <Route path="pos/kitchen-display" element={<LocalBarRouteUnavailable area="Kitchen display" restaurantOnly />} />
                        <Route path="hpos/sale-correction" element={<HposReports correctionMode />} />
                        <Route path="hpos/reports" element={<HposReports />} />
                        <Route path="hpos/expenses" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><HposExpenses /></LocalBarAddonGate>} />
                        <Route path="hpos/customers" element={<LocalBarAddonGate addonKey="bar_growth_multi_outlet"><HposCustomers /></LocalBarAddonGate>} />
                        <Route path="hpos/growth-tools" element={<LocalBarAddonGate addonKey="bar_growth_multi_outlet"><RestaurantGrowthControls tabKey="customer-funds" localAuthority /></LocalBarAddonGate>} />
                        <Route path="hpos/control" element={<HposControl />} />
                        <Route path="hpos/business-control" element={<Navigate to="/hpos/control" replace />} />
                        <Route path="hpos/manage" element={<HposManageHub />} />
                        <Route path="hpos/system-health" element={<HposSystemHealth />} />
                        <Route path="hpos/setup-readiness" element={<HposSetupReadiness />} />
                        <Route path="staff" element={<Staff />} />
                        <Route path="restaurant/inventory" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="stock" defaultTab="stock" enabledTabs={['stock', 'purchasing', 'suggestions', 'lots']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/lots-expiry" element={<Navigate to="/restaurant/inventory?tab=lots" replace />} />
                        <Route path="restaurant/stock-purchasing" element={<Navigate to="/restaurant/inventory" replace />} />
                        <Route path="restaurant/stock" element={<Navigate to="/hpos/stock" replace />} />
                        <Route path="restaurant/floor" element={<Navigate to="/hpos/floor" replace />} />
                        <Route path="restaurant/floor-workspace" element={<RestaurantTables />} />
                        <Route path="restaurant/kitchen-workspace" element={<RestaurantKitchen />} />
                        <Route path="restaurant/kitchen" element={<Navigate to="/hpos/kitchen" replace />} />
                        <Route path="restaurant/menu" element={<Navigate to="/hpos/menu" replace />} />
                        <Route path="restaurant/menu-production" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="menu" enabledTabs={['menu', 'recipes']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/recipes" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="recipes" enabledTabs={['recipes']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/combos" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="combos" enabledTabs={['combos']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/recipe-variance" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="variance" enabledTabs={['variance']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/prep-batches" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantWorkspace workspace="menu" defaultTab="prep" enabledTabs={['prep']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/purchasing" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantPurchasing /></LocalBarAddonGate>} />
                        <Route path="restaurant/purchase-suggestions" element={<LocalBarAddonGate addonKey="bar_stock_purchasing_pro"><RestaurantPurchaseSuggestions /></LocalBarAddonGate>} />
                        <Route path="restaurant/team" element={<Navigate to="/restaurant/team-workspace" replace />} />
                        <Route path="restaurant/team-workspace" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="roster" enabledTabs={['roster', 'performance', 'tips']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/shifts" element={<Navigate to="/hpos/team" replace />} />
                        <Route path="restaurant/cash-drawer" element={<Navigate to="/hpos/cash" replace />} />
                        <Route path="restaurant/daily-close" element={<Navigate to="/restaurant/finance-close?tab=daily-close" replace />} />
                        <Route path="restaurant/staff-performance" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="performance" enabledTabs={['roster', 'performance', 'tips']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/control" element={<Navigate to="/restaurant/control-workspace" replace />} />
                        <Route path="restaurant/control-workspace" element={<Navigate to="/hpos/control" replace />} />
                        <Route path="restaurant/tables" element={<Navigate to="/hpos/floor" replace />} />
                        <Route path="restaurant/reservations" element={<Navigate to="/hpos/pos" replace />} />
                        <Route path="restaurant/stations" element={<RestaurantStations />} />
                        <Route path="restaurant/kitchen-analytics" element={<LocalBarRouteUnavailable area="Kitchen analytics" restaurantOnly />} />
                        <Route path="restaurant/checklists" element={<Navigate to="/hpos/control" replace />} />
                        <Route path="restaurant/alerts" element={<Navigate to="/hpos/control" replace />} />
                        <Route path="restaurant/customers" element={<Navigate to="/hpos/customers" replace />} />
                        <Route path="restaurant/owner-digest" element={<Navigate to="/restaurant/finance-close?tab=owner-review" replace />} />
                        <Route path="restaurant/chart-of-accounts" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantChartOfAccounts /></LocalBarAddonGate>} />
                        <Route path="restaurant/general-ledger" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantGeneralLedger /></LocalBarAddonGate>} />
                        <Route path="restaurant/accounts-payable" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantAccountsPayable /></LocalBarAddonGate>} />
                        <Route path="restaurant/bank-reconciliation" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantBankReconciliation /></LocalBarAddonGate>} />
                        <Route path="restaurant/tax-returns" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantTaxReturns /></LocalBarAddonGate>} />
                        <Route path="restaurant/budgets" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantBudgets /></LocalBarAddonGate>} />
                        <Route path="restaurant/balance-sheet" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantBalanceSheet /></LocalBarAddonGate>} />
                        <Route path="restaurant/payroll" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantPayroll /></LocalBarAddonGate>} />
                        <Route path="restaurant/tips" element={<Navigate to="/restaurant/finance-close?tab=tips" replace />} />
                        <Route path="restaurant/settlements" element={<Navigate to="/restaurant/finance-close?tab=settlements" replace />} />
                        <Route path="restaurant/feedback-deposits" element={<Navigate to="/restaurant/finance-close?tab=customer-funds" replace />} />
                        <Route path="restaurant/gift-cards-policies" element={<Navigate to="/restaurant/finance-close?tab=customer-funds" replace />} />
                        <Route path="restaurant/outlet-control" element={<LocalBarAddonGate addonKey="bar_growth_multi_outlet"><MultiOutletPos /></LocalBarAddonGate>} />
                        <Route path="multi-outlet-pos" element={<Navigate to="/restaurant/outlet-control" replace />} />
                        <Route path="restaurant/finance-close" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="finance" defaultTab="cashups" enabledTabs={['cashups', 'sales', 'expenses', 'tips']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/cash-close" element={<Navigate to="/restaurant/finance-close?tab=cashups" replace />} />
                        <Route path="restaurant/accounting-setup" element={<LocalBarRouteUnavailable area="Hosted accounting activation" />} />
                        <Route path="data-management" element={<Navigate to={HPOS_LOCAL_RECOVERY_ROUTE} replace />} />
                        <Route path="settings" element={<SettingsPage />} />
                        <Route path="*" element={<LocalBarRouteUnavailable />} />
                      </Route>
                    </Routes>
                  </Suspense>}
                  </TrialAddonContext.Provider>
                  </LocalBarErrorBoundary>
                </HashRouter>
              </UnsavedChangesContext.Provider>
            </SettingsContext.Provider>
          </OnlineRequestsContext.Provider>
        </FeaturesContext.Provider>
      </AccessContext.Provider>
    </ProfilesContext.Provider>
  </AuthContext.Provider>
}
