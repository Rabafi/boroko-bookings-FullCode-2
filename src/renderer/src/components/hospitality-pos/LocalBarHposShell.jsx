// @ts-check
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router'
import { APP_FEATURES, buildCapabilitySnapshot } from '../../../../shared/accessControl.js'
import { BAR_POS_ADDON_CATALOG } from '../../../../shared/commercialEntitlements.js'
import { AccessContext, AuthContext, FeaturesContext, OnlineRequestsContext, ProfilesContext, SettingsContext, UnsavedChangesContext } from '../../app-context.jsx'
import Login from '../Login.jsx'
import SettingsPage from '../Settings.jsx'

const HposLayout = lazy(() => import('./HposLayout.jsx'))
const HposFloorPlan = lazy(() => import('./HposFloorPlan.jsx'))
const HposServiceReservations = lazy(() => import('./HposServiceReservations.jsx'))
const HposKitchen = lazy(() => import('./HposKitchen.jsx'))
const RestaurantTables = lazy(() => import('../restaurant/RestaurantTables.jsx'))
const RestaurantReservations = lazy(() => import('../restaurant/RestaurantReservations.jsx'))
const RestaurantKitchen = lazy(() => import('../restaurant/RestaurantKitchen.jsx'))
const RestaurantStations = lazy(() => import('../restaurant/RestaurantStations.jsx'))
const RestaurantKitchenAnalytics = lazy(() => import('../restaurant/RestaurantKitchenAnalytics.jsx'))
const CustomerDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({ default: module.CustomerDisplay })))
const BarPrepDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({
  default: function BarPrepDisplay() { return <module.PrepDisplay station="bar" /> }
})))
const PrepKitchenDisplay = lazy(() => import('../POSDisplays.jsx').then((module) => ({
  default: function PrepKitchenDisplay() { return <module.PrepDisplay station="kitchen" /> }
})))
const HposManageHub = lazy(() => import('./HposManageHub.jsx'))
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
const DataManagement = lazy(() => import('../DataManagement.jsx'))
const Staff = lazy(() => import('../Staff.jsx'))
const RestaurantChartOfAccounts = lazy(() => import('../restaurant-accounting/RestaurantChartOfAccounts.jsx'))
const RestaurantAccountingActivation = lazy(() => import('../restaurant-accounting/RestaurantAccountingActivation.jsx'))
const RestaurantGeneralLedger = lazy(() => import('../restaurant-accounting/RestaurantGeneralLedger.jsx'))
const RestaurantAccountsPayable = lazy(() => import('../restaurant-accounting/RestaurantAccountsPayable.jsx'))
const RestaurantBankReconciliation = lazy(() => import('../restaurant-accounting/RestaurantBankReconciliation.jsx'))
const RestaurantTaxReturns = lazy(() => import('../restaurant-accounting/RestaurantTaxReturns.jsx'))
const RestaurantBudgets = lazy(() => import('../restaurant-accounting/RestaurantBudgets.jsx'))
const RestaurantBalanceSheet = lazy(() => import('../restaurant-accounting/RestaurantBalanceSheet.jsx'))
const RestaurantPayroll = lazy(() => import('../restaurant-accounting/RestaurantPayroll.jsx'))
const RestaurantWorkspace = lazy(() => import('../restaurant/RestaurantWorkspace.jsx'))
const RestaurantShifts = lazy(() => import('../restaurant/RestaurantShifts.jsx'))
const RestaurantPurchasing = lazy(() => import('../restaurant/RestaurantPurchasing.jsx'))
const RestaurantPurchaseSuggestions = lazy(() => import('../restaurant/RestaurantPurchaseSuggestions.jsx'))
const RestaurantGrowthControls = lazy(() => import('../restaurant/RestaurantGrowthControls.jsx'))
const MultiOutletPos = lazy(() => import('../MultiOutletPos.jsx'))

/** @param {{addonKey: string, children: import('react').ReactNode}} props */
function LocalBarAddonGate({ addonKey, children }) {
  const access = useContext(AccessContext)
  const [refreshing, setRefreshing] = useState(false)
  const [readMessage, setReadMessage] = useState('')
  const entitlement = access?.entitlement && typeof access.entitlement === 'object' ? access.entitlement : {}
  const verified = entitlement.local_entitlement_status === 'verified'
  const absent = entitlement.local_entitlement_status === 'absent' && entitlement.local_entitlement_version === 0
  const enabled = Array.isArray(access?.entitlement?.enterprise_addons)
    && access.entitlement.enterprise_addons.includes(addonKey)
  if (verified && enabled) return children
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
  if (enabled) return children
  return <section className="m-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">This add-on is not enabled for this Bar</h1>
    <p className="mt-2 text-sm">This local database does not report a verified grant for the add-on. This screen does not query the cloud. Keep this workflow locked until an authorized entitlement is available locally.</p>
    <a className="mt-4 inline-flex rounded bg-amber-700 px-4 py-2 font-semibold text-white" href="#/hpos/manage">Open Manage</a>
  </section>
}

function LocalBarLoading() {
  return <div className="p-8 text-sm text-slate-600" role="status">Loading Bar workspace…</div>
}

function LocalBarRouteUnavailable({ area = 'This screen' }) {
  return <section className="m-6 rounded-2xl border border-amber-300 bg-amber-50 p-6 text-amber-950" role="status">
    <h1 className="text-lg font-bold">{area} is not available in local Bar mode yet</h1>
    <p className="mt-2 text-sm">This screen has no verified local database workflow yet. Its hosted data/actions are disabled here, and no request was sent. The original cloud Restaurant screen remains unchanged.</p>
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
 * The local schema stores only an entitlement version and feature list. It does
 * not return a signed entitlement or signature-verification receipt, so a
 * populated grant cannot be treated as verified by the renderer. Version zero
 * plus an empty feature list is an authoritative "no local grant installed"
 * state; every other shape stays unavailable and locked.
 * @param {unknown} authorityValue
 * @param {string} businessId
 * @param {string} expectedAuthorityId
 */
function readLocalEntitlementState(authorityValue, businessId, expectedAuthorityId) {
  if (!authorityValue || typeof authorityValue !== 'object' || Array.isArray(authorityValue)) {
    return { status: 'unverified', version: null, features: [] }
  }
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
    return { status: 'unverified', version: null, features: [] }
  }
  if (version === 0 && features.length === 0) return { status: 'absent', version, features: [] }
  return { status: 'unverified', version, features: [] }
}

/** @param {{status: Record<string, unknown>, onLogout: () => void, initialLoginNotice?: string}} props */
export default function LocalBarHposShell({ status, onLogout, initialLoginNotice = '' }) {
  const [session, setSession] = useState(status.session ?? null)
  const sessionScope = {
    businessId: String(session?.business_id || ''), outletId: String(session?.outlet_id || ''),
    actorId: String(session?.staff?.staff_id || ''), deviceId: String(session?.device_id || ''),
    role: String(session?.staff?.role || '')
  }
  const sessionScopeKey = Object.values(sessionScope).join('|')
  const currentSessionScopeRef = useRef(sessionScopeKey)
  currentSessionScopeRef.current = sessionScopeKey
  const [postSetupNoticePending, setPostSetupNoticePending] = useState(status.post_setup_notice_pending === true)
  const [bootstrap, setBootstrap] = useState(null)
  const [bootstrapError, setBootstrapError] = useState('')
  const [businessProfileSnapshot, setBusinessProfileSnapshot] = useState(null)
  const handleLocalLogout = useCallback(() => { setSession(null); onLogout() }, [onLogout])
  const refreshLocalBootstrap = useCallback(async () => {
    const expectedScope = {
      businessId: String(session?.business_id || ''), outletId: String(session?.outlet_id || ''),
      actorId: String(session?.staff?.staff_id || ''), deviceId: String(session?.device_id || ''),
      role: String(session?.staff?.role || '')
    }
    const expectedKey = Object.values(expectedScope).join('|')
    if (Object.values(expectedScope).some((value) => !value)) throw new Error('The signed-in Bar scope is incomplete. Sign in again before refreshing local authority details.')
    const result = await window.api.barLocal.query('bootstrap', {})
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
  const staff = session?.staff && typeof session.staff === 'object' ? session.staff : null
  const capabilityNames = Array.isArray(staff?.capabilities)
    ? staff.capabilities.filter((name) => typeof name === 'string') : []
  const localUser = useMemo(() => staff ? ({
    id: String(staff.staff_id || ''),
    email: typeof staff.email === 'string' ? staff.email : null,
    name: String(staff.display_name || 'Bar staff'),
    role: String(staff.role || 'cashier'),
    lodge_id: String(bootstrap?.scope?.business_id || status.business_id || ''),
    capability_overrides: {},
    allowed_outlet_ids: [String(session?.outlet_id || status.active_outlet_id || '')].filter(Boolean),
    localAuthority: true
  }) : null, [staff, session?.business_id, session?.outlet_id, status.business_id, status.active_outlet_id, bootstrap?.scope?.business_id])
  const entitlementBusinessId = String(bootstrap?.business?.id || bootstrap?.scope?.business_id || status.business_id || '')
  const localEntitlement = useMemo(() => readLocalEntitlementState(
    bootstrap?.authority,
    entitlementBusinessId,
    String(status.authority_id || '')
  ), [bootstrap?.authority, entitlementBusinessId, status.authority_id])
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
    capabilities['settings.manage_general'] = capabilityNames.includes('settings.manage')
    const entitlementsVerified = localEntitlement.status === 'verified'
    const enabled = new Set(entitlementsVerified ? localEntitlement.features : [])
    const addonGranted = (addon) => enabled.has(addon.addonKey)
      || (addon.includedFeatures.length > 0 && addon.includedFeatures.every((feature) => enabled.has(feature)))
    const enterpriseAddons = BAR_POS_ADDON_CATALOG
      .filter(addonGranted)
      .filter((addon) => addon.requiredAddonKeys.every((key) => {
        const dependency = BAR_POS_ADDON_CATALOG.find((candidate) => candidate.addonKey === key)
        return dependency ? addonGranted(dependency) : false
      }))
      .map((addon) => addon.addonKey)
    return {
      ...base,
      capabilities,
      effectiveCapabilities: capabilities,
      capabilityOverrides: {},
      entitlement: { product_id: 'hospitality-pos', commercial_package_key: 'bar_pos', enterprise_addons: enterpriseAddons,
        local_entitlement_status: localEntitlement.status, local_entitlement_version: localEntitlement.version },
      allowedOutletIds: localUser?.allowed_outlet_ids || [],
      refreshEntitlement: refreshLocalBootstrap
    }
  }, [localUser, capabilityNames.join('|'), localEntitlement, refreshLocalBootstrap])
  const business = bootstrap?.business || {}
  const outlet = bootstrap?.outlet || {}
  const businessId = String(business.id || bootstrap?.scope?.business_id || status.business_id || '')
  const verifiedBusinessName = typeof business.name === 'string' && business.name.trim() ? business.name.trim() : ''
  const businessIdentityLabel = verifiedBusinessName || (bootstrapError ? 'Business details unavailable' : 'Loading local business…')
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
    outlet_id: String(outlet.id || session?.outlet_id || status.active_outlet_id || ''),
    outlet_name: String(outlet.name || status.active_outlet_name || 'Bar'),
    device_id: String(session?.device_id || ''),
    // Cash handling is outlet-scoped. The legacy business-wide setting key is
    // retained for old clients but must not drive the active drawer workflow.
    cash_model: outlet.cash_model === 'shared_drawer' ? 'shared_drawer' : outlet.cash_model === 'personal_bank' ? 'personal_bank' : '',
    currency: String(business.currency || status.currency || 'BWP'),
    timezone: String(business.timezone || '')
  }), [businessId, businessIdentityLabel, verifiedReceiptProfile, receiptFooter, business.currency, business.timezone, status.active_outlet_id, status.active_outlet_name, status.currency, outlet.id, outlet.name, outlet.cash_model, outlet.version, session?.outlet_id, session?.device_id])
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
    return featureMap
  }, [localEntitlement])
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
                  {!session ? <div className="min-h-screen bg-slate-50">
                    <Login
                      initialLoginNotice={ownerSignInNotice}
                      consumeLocalSetupNotice={postSetupNoticePending}
                      onLocalSetupNoticeConsumed={() => setPostSetupNoticePending(false)}
                    />
                  </div> : <Suspense fallback={<LocalBarLoading />}>
                    <Routes>
                      <Route element={<HposLayout />}>
                        <Route index element={<Navigate to="/hpos/pos" replace />} />
                        <Route path="hpos" element={<Navigate to="/hpos/pos" replace />} />
                        <Route path="hpos/pos" element={<HposTerminal />} />
                        <Route path="hpos/" element={<HposTerminal />} />
                        <Route path="hpos/floor" element={<HposFloorPlan />} />
                        <Route path="hpos/service" element={<HposServiceReservations />} />
                        <Route path="hpos/kitchen" element={<HposKitchen />} />
                        <Route path="hpos/menu" element={<HposMenu />} />
                        <Route path="hpos/stock" element={<HposStock />} />
                        <Route path="hpos/checks" element={<HposOpenChecks />} />
                        <Route path="hpos/cash" element={<HposCashClose />} />
                        <Route path="hpos/shared-cashup" element={<HposSharedShiftClose />} />
                        <Route path="hpos/my-cashup" element={<HposMyCashup />} />
                        <Route path="hpos/shift-close" element={<HposSharedShiftClose />} />
                        <Route path="hpos/my-shift" element={<HposMyShift localAuthority />} />
                        <Route path="hpos/attendance" element={<RestaurantShifts />} />
                        <Route path="hpos/team" element={<HposTeam />} />
                        <Route path="hpos/my-sales" element={<HposMySales />} />
                        <Route path="pos/customer-display" element={<CustomerDisplay />} />
                        <Route path="pos/bar-display" element={<BarPrepDisplay />} />
                        <Route path="pos/kitchen-display" element={<PrepKitchenDisplay />} />
                        <Route path="hpos/sale-correction" element={<HposReports correctionMode />} />
                        <Route path="hpos/reports" element={<HposReports />} />
                        <Route path="hpos/expenses" element={<HposExpenses />} />
                        <Route path="hpos/customers" element={<HposCustomers />} />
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
                        <Route path="restaurant/team-workspace" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="roster" enabledTabs={['roster', 'performance']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/shifts" element={<RestaurantShifts />} />
                        <Route path="restaurant/cash-drawer" element={<Navigate to="/hpos/cash" replace />} />
                        <Route path="restaurant/daily-close" element={<Navigate to="/restaurant/finance-close?tab=daily-close" replace />} />
                        <Route path="restaurant/staff-performance" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantWorkspace workspace="team" defaultTab="performance" enabledTabs={['roster', 'performance']} /></LocalBarAddonGate>} />
                        <Route path="restaurant/control" element={<Navigate to="/restaurant/control-workspace" replace />} />
                        <Route path="restaurant/control-workspace" element={<Navigate to="/hpos/control" replace />} />
                        <Route path="restaurant/tables" element={<Navigate to="/hpos/floor" replace />} />
                        <Route path="restaurant/reservations" element={<RestaurantReservations />} />
                        <Route path="restaurant/stations" element={<RestaurantStations />} />
                        <Route path="restaurant/kitchen-analytics" element={<RestaurantKitchenAnalytics />} />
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
                        <Route path="restaurant/accounting-setup" element={<LocalBarAddonGate addonKey="bar_accounting_workforce"><RestaurantAccountingActivation /></LocalBarAddonGate>} />
                        <Route path="data-management" element={<DataManagement />} />
                        <Route path="settings" element={<SettingsPage />} />
                        <Route path="*" element={<LocalBarRouteUnavailable />} />
                      </Route>
                    </Routes>
                  </Suspense>}
                </HashRouter>
              </UnsavedChangesContext.Provider>
            </SettingsContext.Provider>
          </OnlineRequestsContext.Provider>
        </FeaturesContext.Provider>
      </AccessContext.Provider>
    </ProfilesContext.Provider>
  </AuthContext.Provider>
}
