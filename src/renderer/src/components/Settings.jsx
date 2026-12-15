// @ts-check
import { useCallback, useEffect, useLayoutEffect, useState, useRef, useContext, useMemo, lazy, Suspense } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { Building2, Phone, Mail, MapPin, Globe, Hash, Save, Upload, X, Image, Moon, RefreshCw, CheckCircle2, AlertTriangle, Key, ShieldCheck, Clock, CreditCard, Copy, TrendingUp, ArrowUpCircle, Settings as SettingsIcon, MessageCircle, FileText, Info, Send, Sparkles, Download, RotateCcw, Sun, Monitor, Store } from 'lucide-react'
import { useAccess, useAuth, useSettings, UnsavedChangesContext } from '../app-context'
import { Modal } from './shared/Modal'
import { ErrorNotice } from './shared/ErrorNotice'
import { extractReleaseHighlights, formatReleaseDate, normalizeReleaseNotes, toReleaseSections } from '../utils/updatePresentation'
import { applyThemeMode, getStoredThemeMode, resolveThemeMode, saveThemeMode } from '../utils/themeMode'
import {
  buildOperatingProfile,
  normalizePropertyType,
  propertyTypeToBusinessType,
  isRestaurantOnly,
  isBarOnlyMode,
  HOSPITALITY_MODES,
  getExplicitHospitalityMode,
  PROPERTY_TYPE_LABELS
} from '../../../shared/propertyTypes'
import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'
import { PUBLIC_BOOKING_ORIGIN, buildLodgeBookingUrl } from '../../../shared/publicEndpoints'
import {
  getLodgingTypeOptions,
  getPropertyPresentation,
  isSameProductTransition,
  describePresentationDiff,
  mapPropertyTransitionError,
  summarizeAccommodationMix,
  toSupportedLodgingType
} from '../../../shared/propertyPresentation'
import { getUiVocabulary } from '../../../shared/uiVocabulary'
import {
  OPERATION_STORAGE_VERSION,
  TransitionStorageError,
  buildStorageKey,
  canEditDuringPending,
  createTransitionController,
  describeArchivedTerminal,
  isSameOperation,
  listArchivedTransitionOps,
  loadStoredTransitionOp,
  shortOperationKey
} from '../../../shared/propertyTransitionOperation'
import { canAccessCapability } from '../../../shared/accessControl'
import {
  DEFAULT_TILL_OPERATOR_INACTIVITY_MINUTES,
  TILL_OPERATOR_MODES,
  getTillOperatorPolicy,
  normalizeTillOperatorInactivityMinutes
} from '../../../shared/tillOperatorPolicy'

const BUILD_PRODUCT = getProductDefinition(getRuntimeProductId())
const IS_HOTEL_PRODUCT = BUILD_PRODUCT.id === 'hotel'
const IS_LODGE_PRODUCT = BUILD_PRODUCT.id === 'lodge-camp'
const IS_HOSPITALITY_POS_PRODUCT = BUILD_PRODUCT.id === 'hospitality-pos'
const SystemHealthPanel = lazy(() => import('./SystemHealthPanel'))
const SubscriptionAccessPanel = lazy(() => import('./SubscriptionAccessPanel'))

const PUBLIC_OFFER_DEFAULTS = {
  public_offer_rooms: true,
  public_offer_multi_room: true,
  public_offer_full_lodge: false,
  public_offer_day_use: false,
  public_offer_events: false
}
const PUBLIC_OFFER_DEFAULT_TRUE = new Set(['public_offer_rooms', 'public_offer_multi_room'])
/** @typedef {import('../app-context.jsx').SettingsRowView} SettingsRowView */
/** The settings:get/save row includes editor fields beyond the shared context projection.
 * It is passed through from normalized database/cache data and is not runtime-validated.
 * @typedef {SettingsRowView & {updated_at?: string|null, slug?: string|null, booking_faq?: unknown}} SettingsEditorRowExpectedView
 */
/**
 * normalizeSettingsForForm spreads the source row unchanged. Unknown persisted columns
 * remain unknown; this type does not validate IPC or cache values.
 * @typedef {Record<string, unknown> & Omit<SettingsEditorRowExpectedView, 'operating_profile'> & Partial<typeof PUBLIC_OFFER_DEFAULTS> & {
 *   operating_profile?: SettingsOperatingProfileExpectedView | Record<string, unknown> | string | null,
 *   updated_at?: string | null,
 *   slug?: string | null,
 *   booking_faq?: unknown,
 *   logo?: string | null,
 *   hero_image?: string | null,
 *   booking_cancellation_policy?: string | null,
 *   booking_check_in_from?: string | null,
 *   booking_check_out_until?: string | null,
 *   booking_description?: string | null,
 *   booking_house_rules?: string | null,
 *   booking_payment_terms?: string | null,
 *   booking_tagline?: string | null,
 *   whatsapp_number?: string | null,
 *   enterprise_addons?: string[] | null
 * }} SettingsFormView
 */
/** @typedef {{hospitality_mode?: unknown, campsite_profile?: {enabled?: unknown} | null, accommodation_mix?: {rooms_or_units?: unknown, whole_property_exclusive_use?: unknown} | null, till_operator_policy?: {mode?: unknown, inactivity_minutes?: unknown} | null}} SettingsOperatingProfileExpectedView */
/** @typedef {keyof typeof EMAIL_PROVIDER_PRESETS} EmailProvider */
/** @typedef {{provider: EmailProvider, host: string, port: number, user: string, pass: string, from: string, reply_to: string, to: string, allow_insecure_tls: boolean, auto_send_quotations: boolean, auto_send_booking_invoice: boolean, auto_send_booking_confirmation: boolean, auto_send_booking_cancellation: boolean}} SettingsEmailConfigExpectedView */
/** The cloud mail form retains an empty numeric input as an empty string.
 * @typedef {Omit<SettingsEmailConfigExpectedView, 'port'> & {port: number|''}} SettingsEmailConfigDraftView
 */
/** @typedef {{expected_match?: unknown, wording?: {from_label?: string, to_label?: string, unit_label_from?: string, unit_label_to?: string, exclusive_use_from?: string, exclusive_use_to?: string}, accommodation_mix?: {rooms?: number, sites?: number}, blockers?: Array<{code?: string, message?: string, repair?: string} | string> | null, navigation?: {notes?: Array<{code?: string, message?: string} | string> | null}, changed?: unknown, previous_type?: string, previousType?: string, target_type?: string, created_at?: string}} PropertyTransitionDataExpectedView */
/** @typedef {{success?: unknown, error?: unknown, message?: unknown, code?: unknown, data?: PropertyTransitionDataExpectedView | null, replayed?: unknown, target_type?: string, previous_type?: string, previousType?: string, changed?: unknown, created_at?: string}} PropertyTransitionResultExpectedView */
/** @typedef {{advisory: true, targetType: string, expectedPropertyType: string, expectedUpdatedAt: unknown, diff: string[], data?: undefined, at: string} | {advisory: false, targetType: string, expectedPropertyType: string, expectedUpdatedAt: unknown, data: PropertyTransitionDataExpectedView | null, at: string}} PropertyTransitionPreviewExpectedView */
/** @typedef {{found: boolean, code?: string, message?: string, targetType?: string, previousType?: string, changed?: unknown, at?: string}} PropertyTransitionStatusReport */
/** @typedef {{op?: {idempotencyKey?: string, targetType?: string} | null, terminal?: {at?: string, reason?: string} | null}} ArchivedTransitionEntryExpectedView */
/** @typedef {{key?: string, found?: boolean, stale?: boolean, retired?: boolean, mismatched?: boolean, result?: PropertyTransitionResultExpectedView | null, terminal?: {kind?: string, at?: string, reason?: string}|null}} ArchivedTransitionLookupExpectedView */
/** Controller output wraps an unvalidated status result.
 * @typedef {{found?: unknown, retired?: unknown, stale?: unknown, result?: unknown, refresh?: unknown}} PropertyTransitionControllerStatusExpectedView
 */
/** @typedef {{tone: 'info'|'warning'|'success', message: string}} SettingsSaveNotice */
/** @typedef {{ok: boolean, msg: string}} SettingsEmailStatus */
/** @typedef {{type: 'success'|'error', text: string}} SettingsActivationMessage */
/** @typedef {{id?: string, name?: string, cash_model?: string, version?: number}} SettingsOutletExpectedView */
/**
 * Expected trial:getInvoices envelope from loadClientCommercialInvoices and
 * the session-bound commercial ledger RPC. It is not runtime validation of
 * the dynamic IPC/RPC result. Row fields stay unknown because Settings does
 * not consume them.
 * @typedef {{success: true, available: true, source: 'commercial_ledger', lodge_id: string, product_id: string, rows: unknown[], total: number} | {success: false, available: false, _available: false, source: 'unavailable', error: string, rows: [], total: 0}} SettingsCommercialInvoiceEnvelopeExpectedView
 */
/** @typedef {{status?: string, plan?: unknown, subscription_plan?: unknown, effective_features?: {online_booking?: unknown} | null}} SettingsLicenseStatusExpectedView */
/** @typedef {{isDirty: boolean, confirmLeave: ((onProceed: () => void) => void) | null}} SettingsNavigationGuardView */
/** @typedef {{success: false, error: string, draftChangedDuringSave?: undefined, retryablePending?: undefined, noop?: undefined} | {success: true, noop: true, draftChangedDuringSave?: undefined, retryablePending?: undefined} | {success: true, draftChangedDuringSave: boolean, retryablePending: boolean, data?: unknown, meta?: {persistence?: unknown, online?: unknown, pending?: unknown, skippedColumns?: unknown, warnings?: unknown}}} SettingsSaveOutcome */

/** @param {unknown} error @returns {{message?: string, code?: unknown}} */
function expectedThrownErrorView(error) {
  // IPC/helper failures are expected to expose these fields; this does not validate thrown values.
  return /** @type {{message?: string, code?: unknown}} */ (error)
}
// The main process has a 15-second end-to-end budget; keep a small IPC slack
// so the renderer does not report failure just as the main process resolves.
const SETTINGS_SAVE_TIMEOUT_MS = 20000
/** @typedef {Pick<import('../types/desktop-api.js').DesktopUpdateStateReadView, 'version' | 'releaseName' | 'releaseDate' | 'releaseNotes'> & {progress?: import('../types/desktop-api.js').DesktopUpdateProgressReadView | null}} SettingsUpdateMetadataReadView */
/** @typedef {SettingsUpdateMetadataReadView | {version?: undefined, releaseName?: undefined, releaseDate?: undefined, releaseNotes?: undefined, progress: import('../types/desktop-api.js').DesktopUpdateProgressReadView}} SettingsUpdateMetaReadView */
/** @typedef {{tone: 'info'|'warning'|'success', message: string}} PropertyTransitionNotice */
/** @typedef {{kind: string, message: string, retryable: boolean}} PropertyTransitionFailure */
const EMAIL_PROVIDER_PRESETS = {
  gmail: {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    allow_insecure_tls: false,
    hint: 'Use your full Gmail address and a Gmail App Password.'
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    host: 'smtp.office365.com',
    port: 587,
    allow_insecure_tls: false,
    hint: 'Use your full Outlook or Microsoft 365 email and password or app password.'
  },
  zoho: {
    label: 'Zoho Mail',
    host: 'smtp.zoho.com',
    port: 587,
    allow_insecure_tls: false,
    hint: 'Use your full Zoho mailbox and password or app password.'
  },
  cpanel: {
    label: 'cPanel / Business Email',
    host: 'mail.yourdomain.com',
    port: 465,
    allow_insecure_tls: false,
    hint: 'Use the mailbox details from your hosting provider.'
  },
  custom: {
    label: 'Other SMTP',
    host: '',
    port: 587,
    allow_insecure_tls: false,
    hint: 'Use this if your provider gave you custom SMTP details.'
  }
}

/** @param {unknown} host @returns {EmailProvider} */
function inferEmailProvider(host = '') {
  const normalized = String(host || '').trim().toLowerCase()
  if (normalized.includes('smtp.gmail.com')) return 'gmail'
  if (normalized.includes('office365.com') || normalized.includes('outlook.com')) return 'outlook'
  if (normalized.includes('zoho.com')) return 'zoho'
  if (normalized.startsWith('mail.') || normalized.includes('cpanel')) return 'cpanel'
  return 'custom'
}

/** @param {unknown} plan @returns {string} */
function normalizePlanName(plan) {
  const raw = String(plan || '').trim().toLowerCase()
  if (raw === 'premium') return 'Pro'
  if (raw === 'basic') return 'Starter'
  if (raw === 'pro') return 'Pro'
  if (raw === 'standard') return 'Standard'
  if (raw === 'starter') return 'Starter'
  return /** @type {string} */ (plan || '')
}

/** @template T @param {T} value @returns {T} */
function cloneSettings(value) {
  return value == null ? value : JSON.parse(/** @type {string} */ (JSON.stringify(value)))
}

/** @param {unknown} left @param {unknown} right @returns {boolean} */
function settingsEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** @template T @param {Promise<T>} promise @param {number} [timeoutMs] @returns {Promise<T>} */
function withSettingsSaveTimeout(promise, timeoutMs = SETTINGS_SAVE_TIMEOUT_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  // This timer promise only rejects, so racing it preserves the input's fulfillment type.
  const timeout = /** @type {Promise<never>} */ (new Promise((_, reject) => {
    timer = setTimeout(() => {
      // This locally created Error receives the existing timeout code before rejection.
      const error = /** @type {Error & {code: 'settings_save_timeout'}} */ (new Error('Saving settings timed out. Check the internet connection and try Save Settings again.'))
      error.code = 'settings_save_timeout'
      reject(error)
    }, timeoutMs)
  }))
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function newTransitionUuid() {
  try {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID()
  } catch {}
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1)
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-a${hex().slice(1)}-${hex()}${hex()}${hex()}`.toLowerCase()
}

/** @param {unknown} res @returns {{ok: true, result: PropertyTransitionResultExpectedView} | {ok: false, error: Error}} */
function readTransitionResult(res) {
  // This is the expected IPC result shape, not validation of arbitrary JSON.
  const result = /** @type {PropertyTransitionResultExpectedView | null | undefined} */ (res)
  if (result && typeof result === 'object' && result.success === true) return { ok: true, result }
  const error = new Error(/** @type {string} */ (result?.error || result?.message || 'The property-type service rejected this request.'))
  /** @type {Error & {code?: unknown}} */ (error).code = result?.code || 'property_transition_rejected'
  return { ok: false, error }
}

// Scoped local persistence for the pending property-transition operation.
// Only identifiers are stored (lodge, user scope, target, expected state,
// reason, key) — never credentials or tokens.
//
// Durability is fail-closed (R4): the shared storage helpers throw a
// TransitionStorageError when storage is missing, blocked or failing, and no
// mutation is ever submitted unless the operation is verifiably durable
// (write + re-read match). Terminal operations are never permanently deleted:
// they retire into the append-only per-scope archive and stay recoverable by
// key. Another scope's record is read-only here — counted, never opened,
// submitted, modified or deleted.
/** @param {unknown} lodgeId @param {unknown} userId @returns {string|null} */
function scopeKeyForTransition(lodgeId, userId) {
  try {
    return buildStorageKey({ lodgeId, userId })
  } catch {
    return null
  }
}

function readTransitionStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

// Fail-closed scoped load. Returns `{ op, storageError }`: a blocked store
// surfaces an actionable TransitionStorageError instead of silently
// orphaning the operation key.
/** @param {unknown} storageKey @returns {{op: import('../../../shared/propertyTransitionOperation.js').CapturedPropertyTransitionOperation|null, storageError: TransitionStorageError|null}} */
function loadScopedTransitionOp(storageKey) {
  const storage = readTransitionStorage()
  try {
    if (!storageKey || !storage) {
      throw new TransitionStorageError(
        'Local recovery storage is unavailable, so a pending property-type operation cannot be recovered on this device right now. Nothing was submitted — enable local storage, then use “Check outcome” with the original operation key before retrying.',
        { scope: null, key: typeof storageKey === 'string' ? storageKey : null, cause: 'missing-or-blocked-storage' }
      )
    }
    return { op: loadStoredTransitionOp(storage, storageKey), storageError: null }
  } catch (error) {
    if (error instanceof TransitionStorageError) return { op: null, storageError: error }
    return { op: null, storageError: null }
  }
}

// Pending records filed under a different scope key (another lodge/user on
// this device). Presence only: details are never read for display, and
// nothing here is ever submitted, modified or deleted from this scope.
/** @param {unknown} currentKey @returns {string[]} */
function findForeignTransitionKeys(currentKey) {
  try {
    const storage = readTransitionStorage()
    if (!storage) return []
    const prefix = `${OPERATION_STORAGE_VERSION}::`
    const out = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (!key || !key.startsWith(prefix) || key === currentKey) continue
      try {
        if (loadStoredTransitionOp(storage, key)) out.push(key)
      } catch {
        // A blocked store yields no foreign list rather than a crash; the
        // scoped load above already reports the storage failure truthfully.
      }
    }
    return out
  } catch {
    return []
  }
}

// Append-only terminal-operation history for this scope (archived instead of
// deleted). Read-only here: entries are listed for recovery by their ORIGINAL
// keys and are never edited, resubmitted or deleted. Listing is scoped to the
// current lodge/user — switching scope shows only that scope's history.
/** @param {unknown} lodgeId @param {unknown} userId @returns {ArchivedTransitionEntryExpectedView[]} */
function listScopedArchivedOps(lodgeId, userId) {
  try {
    const storage = readTransitionStorage()
    if (!storage || !lodgeId) return []
    const entries = listArchivedTransitionOps(storage, { lodgeId, userId })
    // Stored archive JSON is parsed but not schema validated by the helper.
    return Array.isArray(entries) ? /** @type {ArchivedTransitionEntryExpectedView[]} */ (entries) : []
  } catch {
    return []
  }
}

/** @param {unknown} targetType @returns {string} */
function transitionTargetLabel(targetType) {
  try {
    return getLodgingTypeOptions().find((option) => option.value === targetType)?.label || String(targetType || '')
  } catch {
    return String(targetType || '')
  }
}

/**
 * Controlled same-product property-type change (LodgingOS only).
 * Ordinary settings save never touches classification: this section keeps its
 * own target/preview/confirm state and commits only through the dedicated
 * atomic, audited, idempotent server contract. Enforcement (capability, lodge
 * scope, same-product, expected version, key binding) is server-side; this UI
 * only previews, confirms explicitly, and recovers.
 */
/**
 * @param {{globalSettings: SettingsEditorRowExpectedView | SettingsFormView | null, access?: {refreshEntitlement?: (options?: {forceFresh?: boolean}) => Promise<unknown>} | null, canManage: boolean, onCommitted?: () => Promise<unknown> | unknown}} props
 */
export function PropertyTypeSection({ globalSettings, access, canManage, onCommitted }) {
  const { user } = useAuth() || {}
  const lodgeId = globalSettings?.lodge_id || null
  const userScopeId = user?.id || user?.email || null
  const scopeKey = scopeKeyForTransition(lodgeId, userScopeId)
  const currentType = normalizePropertyType(globalSettings?.property_type || globalSettings?.business_type || 'lodge')
  const currentSupported = toSupportedLodgingType(globalSettings?.property_type || globalSettings?.business_type || '')
  const settingsIdentity = `${globalSettings?.lodge_id || ''}::${currentType}::${globalSettings?.updated_at || ''}`
  const [target, setTarget] = useState('')
  const [preview, setPreview] = useState(/** @type {PropertyTransitionPreviewExpectedView|null} */ (null))
  const [previewBusy, setPreviewBusy] = useState(false)
  const [commitBusy, setCommitBusy] = useState(false)
  const [statusBusy, setStatusBusy] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [ackPreserved, setAckPreserved] = useState(false)
  const [reason, setReason] = useState('')
  // The pending operation is the source of truth; operationKey mirrors it.
  // Both initialize from the scoped stored record (reopen/restart recovery),
  // never from an empty default that would orphan a stored key. The shared
  // transition controller (`createTransitionController`) owns durability,
  // submission, status recovery, fencing and archiving; this React state only
  // mirrors it for rendering.
  const [pendingOp, setPendingOp] = useState(() => loadScopedTransitionOp(scopeKeyForTransition(globalSettings?.lodge_id || null, user?.id || user?.email || null))?.op || null)
  const [operationKey, setOperationKey] = useState(() => loadScopedTransitionOp(scopeKeyForTransition(globalSettings?.lodge_id || null, user?.id || user?.email || null))?.op?.idempotencyKey || '')
  const [foreignKeys, setForeignKeys] = useState(() => /** @type {string[]} */ (findForeignTransitionKeys(scopeKeyForTransition(globalSettings?.lodge_id || null, user?.id || user?.email || null))))
  // Archive JSON has been parsed by the existing storage helper; this view
  // describes expected fields and does not validate persisted bytes.
  const [archiveEntries, setArchiveEntries] = useState(() => /** @type {ArchivedTransitionEntryExpectedView[]} */ (listScopedArchivedOps(globalSettings?.lodge_id || null, user?.id || user?.email || null)))
  // Scoped archive/history recovery selection: which archived entry the
  // operator chose to check, its latest read-only lookup, and in-flight flag.
  const [selectedArchivedKey, setSelectedArchivedKey] = useState(/** @type {string|null} */ (null))
  const [archivedLookups, setArchivedLookups] = useState(/** @type {Record<string, ArchivedTransitionLookupExpectedView>} */ ({}))
  const [archivedBusy, setArchivedBusy] = useState(false)
  const [storageBlocked, setStorageBlocked] = useState(() => loadScopedTransitionOp(scopeKeyForTransition(globalSettings?.lodge_id || null, user?.id || user?.email || null))?.storageError || null)
  const [discardArmed, setDiscardArmed] = useState(false)
  const [refreshWarning, setRefreshWarning] = useState(/** @type {string|null} */ (null))
  const [notice, setNotice] = useState(/** @type {PropertyTransitionNotice|null} */ (null))
  const [failure, setFailure] = useState(/** @type {PropertyTransitionFailure|null} */ (null))
  const [statusReport, setStatusReport] = useState(/** @type {PropertyTransitionStatusReport|null} */ (null))
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  // Live scope mirror for fenced async callbacks: late results for a previous
  // scope or superseded key are ignored and can never clear a newer operation.
  const scopeRef = useRef({ lodgeId, userId: userScopeId, scopeKey })
  scopeRef.current = { lodgeId, userId: userScopeId, scopeKey }
  // A key-only comparison misses A → B → A while an archived status request
  // is in flight. A layout effect increments the epoch before promise
  // callbacks can publish a result for the newly committed scope.
  const scopeEpochRef = useRef(0)
  const previousScopeKeyRef = useRef(scopeKey)
  const archivedLookupTicketRef = useRef(0)
  const controllerRef = useRef(/** @type {ReturnType<typeof createTransitionController> | null} */ (null))
  // Records the latest outcome check per operation key ('NOT_FOUND …',
  // 'stored outcome not yet completed', 'authoritative outcome found') so the
  // archive-and-supersede reason can state what the operator ACTUALLY did.
  const statusCheckRef = useRef(/** @type {Record<string, string>} */ ({}))
  // Set when the server confirmed a mutation but the on-device archive write
  // failed: the outcome stays visible and the op stays checkable by key.
  const archiveFailedRef = useRef(false)

  useLayoutEffect(() => {
    if (previousScopeKeyRef.current !== scopeKey) {
      previousScopeKeyRef.current = scopeKey
      scopeEpochRef.current += 1
    }
  }, [scopeKey])

  useEffect(() => {
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    window.addEventListener?.('online', goOnline)
    window.addEventListener?.('offline', goOffline)
    return () => {
      window.removeEventListener?.('online', goOnline)
      window.removeEventListener?.('offline', goOffline)
    }
  }, [])

  // Mount + scope recovery: whenever the lodge/user scope changes, adopt the
  // operation stored under that scope WITHOUT submitting anything. A stored
  // record restores the exact draft (target/reason) so retries stay
  // byte-identical; records from other scopes are only counted, never opened,
  // submitted, modified or deleted. In-memory key state always clears on scope
  // change; storage is left for a switch-back. A blocked store surfaces an
  // actionable error instead of silently orphaning the key.
  useEffect(() => {
    archivedLookupTicketRef.current += 1
    const controller = controllerRef.current
    if (controller) {
      try {
        controller.setScope({ lodgeId, userId: userScopeId })
      } catch {
        // Scope shape is validated when an operation starts; recovery keeps
        // whatever is already held rather than crashing Settings.
      }
      try {
        controller.recover()
        setStorageBlocked(null)
      } catch (error) {
        setStorageBlocked(error instanceof TransitionStorageError ? error : null)
      }
    }
    const stored = controller?.getStored() || loadScopedTransitionOp(scopeKey)?.op || null
    setPendingOp(stored)
    setOperationKey(stored?.idempotencyKey || '')
    setForeignKeys(findForeignTransitionKeys(scopeKey))
    // Scope isolation: show only this scope's history; drop any previous
    // scope's selection/lookup so it can never render under the new scope.
    setArchiveEntries(listScopedArchivedOps(lodgeId, userScopeId))
    setSelectedArchivedKey(null)
    setArchivedLookups({})
    setArchivedBusy(false)
    setDiscardArmed(false)
    if (stored) {
      setTarget(stored.targetType)
      setReason(stored.reason || '')
      setNotice({
        tone: 'info',
        message: `Resumed pending operation ${shortOperationKey(stored.idempotencyKey)} for ${transitionTargetLabel(stored.targetType)} — check outcome before retrying. Target and reason are locked until it is resolved or archived-and-superseded.`
      })
    }
  }, [scopeKey])

  // A new target, or reloaded settings underneath, invalidates any preview.
  useEffect(() => {
    setPreview(null)
    setConfirmText('')
    setAckPreserved(false)
    setStatusReport(null)
  }, [target, settingsIdentity])

  const api = window.api?.settings || {}
  const previewAvailable = typeof api.previewPropertyTypeChange === 'function'
  const commitAvailable = typeof api.commitPropertyTypeChange === 'function'
  const statusAvailable = typeof api.getPropertyTypeTransitionStatus === 'function'
  const contractAvailable = previewAvailable && commitAvailable && statusAvailable

  const mixSummary = summarizeAccommodationMix(
    globalSettings?.operating_profile?.accommodation_mix,
    globalSettings?.operating_profile
  )
  let currentWording = null
  try {
    currentWording = getPropertyPresentation({ propertyType: currentType, operatingProfile: globalSettings?.operating_profile })
  } catch {
    currentWording = null
  }
  const targetOption = getLodgingTypeOptions().find((option) => option.value === target) || null
  const previewForTarget = preview && preview.targetType === target ? preview : null
  const previewFresh = Boolean(
    previewForTarget
    && previewForTarget.expectedPropertyType === currentType
    && (previewForTarget.expectedUpdatedAt || null) === (globalSettings?.updated_at || null)
  )
  const confirmReady = Boolean(
    previewFresh && targetOption && canManage && online
    && confirmText.trim().toLowerCase() === targetOption.label.toLowerCase()
    && ackPreserved
  )
  const previewBlockers = Array.isArray(previewForTarget?.data?.blockers)
    ? /** @type {NonNullable<PropertyTransitionDataExpectedView['blockers']>} */ (previewForTarget.data.blockers)
    : []
  const previewNotes = Array.isArray(previewForTarget?.data?.navigation?.notes)
    ? /** @type {NonNullable<NonNullable<PropertyTransitionDataExpectedView['navigation']>['notes']>} */ (previewForTarget.data.navigation.notes)
    : []
  // While a same-scope operation is pending, target/reason are immutable
  // (canEditDuringPending() is always false). Changing them requires an
  // explicit discard of the pending operation first.
  const pendingLock = Boolean(pendingOp && !canEditDuringPending())
  const pendingLabel = pendingOp ? transitionTargetLabel(pendingOp.targetType) : null
  const retryReady = Boolean(
    pendingOp && pendingLabel && canManage && online && !commitBusy && !statusBusy
    && confirmText.trim().toLowerCase() === pendingLabel.toLowerCase()
    && ackPreserved
  )

  const runPreview = async () => {
    if (!target || previewBusy || commitBusy) return
    if (!isSameProductTransition(currentType, target)) {
      setFailure({ kind: 'conflict', message: 'Property type changes stay inside LodgingOS (guest house, B&B, lodge, camp, motel).', retryable: false })
      return
    }
    setFailure(null)
    setNotice(null)
    setStatusReport(null)
    if (!online) {
      setFailure(mapPropertyTransitionError({ code: 'property_transition_offline' }))
      return
    }
    if (!previewAvailable) {
      // Advisory local wording diff only; server blockers stay unknown.
      setPreview({
        advisory: true,
        targetType: target,
        expectedPropertyType: currentType,
        expectedUpdatedAt: globalSettings?.updated_at || null,
        diff: describePresentationDiff(currentType, target),
        at: new Date().toISOString()
      })
      setNotice({ tone: 'warning', message: 'Server preview is unavailable in this build, so blockers could not be checked. Update the desktop app before committing a property-type change.' })
      return
    }
    setPreviewBusy(true)
    try {
      const res = await api.previewPropertyTypeChange(target)
      const read = readTransitionResult(res)
      if (!read.ok) throw read.error
      setPreview({
        advisory: false,
        targetType: target,
        expectedPropertyType: currentType,
        expectedUpdatedAt: globalSettings?.updated_at || null,
        data: read.result.data || null,
        at: new Date().toISOString()
      })
      if (read.result.data?.expected_match === false) {
        setNotice({ tone: 'warning', message: 'Settings changed since this preview was requested. Reload settings, then preview again before committing.' })
      }
    } catch (error) {
      setPreview(null)
      setFailure(mapPropertyTransitionError(error))
    } finally {
      setPreviewBusy(false)
    }
  }

  // Mirror the controller (single source of truth for the operation) into
  // React state for rendering.
  const syncFromController = () => {
    const controller = controllerRef.current
    const stored = controller?.getStored() || null
    setPendingOp(stored)
    setOperationKey(stored?.idempotencyKey || '')
    setArchiveEntries(listScopedArchivedOps(scopeRef.current.lodgeId, scopeRef.current.userId))
    return stored
  }

  const clearTransitionForm = () => {
    setTarget('')
    setPreview(null)
    setConfirmText('')
    setAckPreserved(false)
    setReason('')
    setStatusReport(null)
  }

  /** @param {unknown} error */
  const storageFailureOf = (error) => (error instanceof TransitionStorageError
    ? { kind: 'storage', message: error.message, retryable: true }
    : mapPropertyTransitionError(error))

  // Authoritative post-commit reconciliation (R5): the controller already ran
  // the awaited server read (`refreshSettingsFromServer`, never a cache-first
  // get) and reported it truthfully. Only when that read succeeded do we sync
  // the open form from the now-fresh cache; a stale cache must never be
  // reapplied after the server committed. Entitlement/access refresh failure
  // is reported truthfully too. The completed mutation is retained in every
  // path and is NEVER resubmitted to repair a refresh failure.
  /** @param {{ok: boolean, reason?: string, detail?: unknown} | null | undefined} serverRefresh @returns {Promise<boolean>} */
  const settleRefreshPending = async (serverRefresh) => {
    if (!serverRefresh || serverRefresh.ok !== true) {
      const reason = serverRefresh ? (serverRefresh.reason || 'refresh-failed') : 'refresh-unavailable'
      const detail = serverRefresh?.detail ? ` (${serverRefresh.detail})` : ''
      setRefreshWarning(`Change saved on server, but local refresh failed (${reason}${detail}) — use “Retry refresh only” below. No new submission will be made.`)
      return false
    }
    try {
      await onCommitted?.()
    } catch {
      // Form sync is best-effort; the authoritative server read above is the
      // truth and the cache it wrote is already fresh.
    }
    try {
      await access?.refreshEntitlement?.({ forceFresh: true })
    } catch (error) {
      const reason = expectedThrownErrorView(error)?.message || String(error)
      setRefreshWarning(`Change saved on server, but access/entitlement refresh failed (${reason}) — use “Retry refresh only” below. No new submission will be made.`)
      return false
    }
    setRefreshWarning(null)
    return true
  }

  // Refresh-only recovery: re-runs the authoritative settings read without
  // submitting any mutation. The controller asserts by construction that no
  // commit happens on this path.
  const retryRefreshOnly = async () => {
    const controller = controllerRef.current
    if (!controller) return
    setFailure(null)
    try {
      const res = await controller.retryRefreshOnly()
      if (res && res.ok === true) {
        const ok = await settleRefreshPending({ ok: true })
        if (ok) {
          setNotice({ tone: 'success', message: 'Settings and access refreshed from the server — no new submission was made.' })
        }
      } else {
        setRefreshWarning(`Local refresh still failing (${res?.reason || 'refresh-failed'}) — use “Retry refresh only” again later. No new submission will be made.`)
      }
    } catch (error) {
      setFailure(storageFailureOf(error))
    }
    syncFromController()
  }

  // Background controller events (late completions after a timeout UI was
  // already shown, scope-fenced stale callbacks, recovery). User-clicked
  // submit/check flows settle inline after their await; this handler only
  // reconciles completions that arrive outside those flows. late-retired and
  // refresh-pending are idempotent with the inline paths.
  /** @param {string} name @param {unknown} detail */
  const handleControllerEvent = (name, detail) => {
    const controller = controllerRef.current
    if (!controller) return
    if (name === 'late-retired') {
    const op = /** @type {{op?: import('../../../shared/propertyTransitionOperation.js').CapturedPropertyTransitionOperation|null} | null} */ (detail)?.op || null
      syncFromController()
      clearTransitionForm()
      setFailure(null)
      const label = op ? transitionTargetLabel(op.targetType) : 'The property type'
      setNotice({ tone: 'success', message: `The earlier request finished on the server after the timeout — ${label} is now recorded. No duplicate was submitted.` })
      const rs = controller.getRefreshState()
      void settleRefreshPending(rs && rs.ok === true ? { ok: true } : (rs || { ok: false, reason: 'refresh-failed' }))
    } else if (name === 'refresh-pending') {
      syncFromController()
      const rs = controller.getRefreshState()
      const reason = rs ? (rs.reason || 'refresh-failed') : 'refresh-failed'
      setRefreshWarning(`Change saved on server, but local refresh failed (${reason}) — use “Retry refresh only” below. No new submission will be made.`)
    } else if (name === 'archive-failed') {
      // The server outcome is already retired in memory (never resubmitted);
      // only the on-device archive write failed. Flag it so the inline path
      // keeps the outcome visible instead of clearing it.
      archiveFailedRef.current = true
    } else if (name === 'recovered' || name === 'superseded') {
      syncFromController()
    }
    // 'stale-ignored': a late/stale callback for a previous scope or a
    // superseded key — intentionally no UI change, never clears a newer op.
  }

  // The REAL production operation controller for this section: durable
  // write-verify-submit discipline end to end. ensureDurable/beginNew persist
  // + verify by re-read and throw TransitionStorageError BEFORE any submit;
  // submitCurrent builds the payload via buildCommitPayload(storedOp) once per
  // in-flight request and never mints a replacement key after an ambiguous
  // timeout; checkOutcome retires + archives only on an authoritative
  // completed outcome; archiveAndSupersede is the only way to abandon an op.
  if (!controllerRef.current) {
    controllerRef.current = createTransitionController({
      storage: readTransitionStorage(),
      api: {
        commit: (payload) => {
          if (typeof window !== 'undefined' && typeof window.api?.settings?.commitPropertyTypeChange === 'function') {
            return window.api.settings.commitPropertyTypeChange(payload)
          }
          const error = /** @type {Error & {code?: unknown}} */ (new Error('The property-type commit service is unavailable in this build.'))
          error.code = 'unavailable'
          return Promise.reject(error)
        },
        status: (idempotencyKey) => {
          if (typeof window !== 'undefined' && typeof window.api?.settings?.getPropertyTypeTransitionStatus === 'function') {
            return window.api.settings.getPropertyTypeTransitionStatus(idempotencyKey)
          }
          const error = /** @type {Error & {code?: unknown}} */ (new Error('The property-type status service is unavailable in this build.'))
          error.code = 'unavailable'
          return Promise.reject(error)
        },
        refresh: () => {
          if (typeof window !== 'undefined' && typeof window.api?.settings?.refreshSettingsFromServer === 'function') {
            // The IPC producer returns {ok, reason?, detail?}; this expected view
            // preserves the value and does not validate a dynamic IPC response.
            return /** @type {Promise<{ok: boolean, reason?: string, detail?: unknown}>} */ (window.api.settings.refreshSettingsFromServer())
          }
          return Promise.resolve({ ok: false, reason: 'refresh-unavailable' })
        }
      },
      timers: { commitTimeoutMs: SETTINGS_SAVE_TIMEOUT_MS },
      scope: { lodgeId, userId: userScopeId },
      generateKey: () => newTransitionUuid(),
      onEvent: handleControllerEvent
    })
  }

  // Submit the CURRENT stored operation through the shared controller. The
  // payload comes from buildCommitPayload(storedOp), computed once per
  // in-flight request and reused byte-identically on retry. At most one
  // request is in flight; an ambiguous timeout keeps the op
  // (awaiting-outcome) instead of minting a replacement key, and a late
  // completion retires exactly once via the controller event above.
  /** @param {import('../../../shared/propertyTransitionOperation.js').CapturedPropertyTransitionOperation|null} op */
  const submitStoredOp = async (op) => {
    const controller = controllerRef.current
    if (!controller || !op) {
      setFailure({ kind: 'unknown', message: 'No pending property-type operation to submit.', retryable: false })
      return
    }
    // Fence: submit only the operation the controller currently holds. A
    // superseded key or a scope switch between render and click never submits.
    const held = controller.getStored()
    if (!held || !isSameOperation(held, op)) {
      syncFromController()
      setFailure({
        kind: 'conflict',
        message: 'This is no longer the current pending operation (scope changed or it was superseded). The current operation is shown above — use “Check outcome” with its values.',
        retryable: false
      })
      return
    }
    setCommitBusy(true)
    try {
      const res = await controller.submitCurrent()
      if (res?.stale) {
        // A scope switch or supersede landed mid-flight: nothing changed.
        syncFromController()
        return
      }
      if (res?.retired) {
        const label = transitionTargetLabel(op.targetType)
        const changed = res?.result?.data?.changed !== false
        const replayed = res?.result?.replayed === true
        const archived = archiveFailedRef.current
        archiveFailedRef.current = false
        syncFromController()
        clearTransitionForm()
        setDiscardArmed(false)
        setFailure(null)
        setNotice({
          tone: 'success',
          message: replayed
            ? `Recorded already (same operation key). Showing the authoritative stored outcome for ${label}.`
            : (changed
              ? `Property type is now ${label}. Settings and access are refreshing.`
              : `Already ${label} — recorded as a checked no-op.`)
        })
        if (archived) {
          setNotice({ tone: 'warning', message: `Property type is now ${label}, but the on-device archive write failed — the outcome stays visible above and remains checkable by its key. No duplicate was submitted.` })
        }
        await settleRefreshPending((/** @type {{refresh?: {ok: boolean, reason?: string, detail?: unknown}}|null|undefined} */ (res))?.refresh)
        return
      }
      // A non-retiring response keeps the op checkable; never invent success.
      syncFromController()
      setNotice({ tone: 'info', message: 'The server response was not a completed change. The operation is kept — use “Check outcome” before retrying.' })
    } catch (error) {
      syncFromController()
      const mapped = storageFailureOf(error)
      if (mapped.kind === 'stale') {
        // Stale-version rejection: force a fresh preview, keep the stored
        // operation locked so the original values stay checkable.
        setPreview(null)
        setFailure(mapped)
      } else if (mapped.kind === 'conflict') {
        setFailure({ ...mapped, message: `${mapped.message} Showing the original values for “Check outcome” below — no new key was created.` })
      } else {
        setFailure(mapped)
      }
      // Ambiguous timeout (or unknown outcome): the controller preserved the
      // stored op (awaiting-outcome) and reconciles a late success without
      // resubmitting — nothing further to do here.
    } finally {
      setCommitBusy(false)
    }
  }

  const runCommit = async () => {
    if (commitBusy) return
    setFailure(null)
    setNotice(null)
    setStatusReport(null)
    setRefreshWarning(null)
    if (!online) {
      setFailure(mapPropertyTransitionError({ code: 'property_transition_offline' }))
      return
    }
    if (!commitAvailable) {
      setFailure(mapPropertyTransitionError({ code: 'unavailable' }))
      return
    }
    if (pendingOp) {
      // Exact retry of the pending operation: the live draft must still match
      // the captured values, otherwise the submit is blocked and the operator
      // is directed to Check outcome (never a silent new key).
      if (target !== pendingOp.targetType || reason.trim() !== String(pendingOp.reason || '')) {
        setFailure({
          kind: 'conflict',
          message: `This change differs from pending operation ${shortOperationKey(pendingOp.idempotencyKey)} (${pendingLabel}). Use “Check outcome” with the original values, or explicitly discard the pending operation to start a new change.`,
          retryable: false
        })
        return
      }
      if (previewForTarget
        && (previewForTarget.expectedPropertyType !== pendingOp.expectedPropertyType
          || (previewForTarget.expectedUpdatedAt ?? null) !== (pendingOp.expectedUpdatedAt ?? null))) {
        setFailure({
          kind: 'stale',
          message: 'The fresh preview no longer matches the pending operation. Use “Check outcome” with the original values first.',
          retryable: true
        })
        return
      }
      if (!retryReady) return
      await submitStoredOp(pendingOp)
      return
    }
    if (!confirmReady) return
    // beginNew mints a FRESH key and durably persists (write + re-read verify)
    // BEFORE any RPC call. A blocked store throws TransitionStorageError here
    // with zero RPC calls — the change is NOT submitted. A later genuine
    // change mints its own fresh key because retire/archive clears the record.
    /** @type {import('../../../shared/propertyTransitionOperation.js').CapturedPropertyTransitionOperation} */
    let op
    try {
      op = /** @type {NonNullable<typeof controllerRef.current>} */ (controllerRef.current).beginNew({
        targetType: target,
        expectedPropertyType: /** @type {PropertyTransitionPreviewExpectedView} */ (previewForTarget).expectedPropertyType,
        expectedUpdatedAt: /** @type {PropertyTransitionPreviewExpectedView} */ (previewForTarget).expectedUpdatedAt,
        reason: reason.trim()
      })
    } catch (error) {
      setFailure(storageFailureOf(error))
      return
    }
    syncFromController()
    await submitStoredOp(op)
  }

  // Archive-and-supersede is the ONLY way to abandon an operation: the
  // unresolved op is retained in the append-only on-device archive under its
  // ORIGINAL key (recoverable via its own “Check outcome” in the history
  // list below), then cleared so a genuinely new change may mint a fresh key.
  // There is no permanent-delete path, and a blocked archive keeps the op in
  // place instead of losing it. Offered as a two-step action. The archived
  // reason states what the operator ACTUALLY did (recorded outcome check for
  // this key, or explicitly none) — never an unconditional "outcome checked"
  // assertion — and keeps superseded-unresolved distinct from completed.
  const archivePending = () => {
    const controller = controllerRef.current
    const stored = controller?.getStored()
    if (!stored) return
    if (!discardArmed) {
      setDiscardArmed(true)
      return
    }
    const checked = statusCheckRef.current[stored.idempotencyKey]
    const stamp = new Date().toISOString()
    const truthfulReason = checked
      ? `operator archive-and-supersede from Property type section after recorded ${checked} at ${stamp}; unresolved operation retained in on-device history under its original key`
      : `operator archive-and-supersede from Property type section with no recorded outcome check at ${stamp}; unresolved operation retained in on-device history under its original key`
    try {
      controller.archiveAndSupersede(truthfulReason)
    } catch (error) {
      setFailure(storageFailureOf(error))
      return
    }
    syncFromController()
    clearTransitionForm()
    setDiscardArmed(false)
    setStatusReport(null)
    setNotice({ tone: 'info', message: `Operation ${shortOperationKey(stored.idempotencyKey)} archived on this device (kept in the history list below under its original key — select it there to check a late outcome) and superseded. A genuinely new change will mint a fresh operation key.` })
  }

  // Scoped archive/history recovery (F2): check ONE archived operation by its
  // ORIGINAL key through the shared controller. Read-only by construction —
  // the controller never submits on this path and never touches the current
  // stored op — and fenced here too: a scope switch or a different selection
  // mid-flight drops the result instead of showing it under the wrong entry.
  /** @param {string} entryKey */
  const checkArchivedEntry = async (entryKey) => {
    const controller = controllerRef.current
    if (!controller || !entryKey || archivedBusy) return
    const ticketScope = scopeRef.current.scopeKey
    const ticketEpoch = scopeEpochRef.current
    const ticketLookup = ++archivedLookupTicketRef.current
    const lookupIsCurrent = () => archivedLookupTicketRef.current === ticketLookup
      && scopeEpochRef.current === ticketEpoch
      && scopeRef.current.scopeKey === ticketScope
    setSelectedArchivedKey(entryKey)
    setArchivedBusy(true)
    setFailure(null)
    try {
      const res = await controller.checkArchivedOutcome(entryKey)
      if (!lookupIsCurrent()) return
      if (res?.stale) {
        setNotice({ tone: 'info', message: 'That archived lookup returned a mismatched receipt — nothing was displayed as its outcome and nothing was changed. The current operation above is untouched.' })
        return
      }
      setArchivedLookups((prev) => ({ ...prev, [entryKey]: /** @type {ArchivedTransitionLookupExpectedView} */ (res) }))
      if (res && res.found === false) {
        setNotice({ tone: 'info', message: `No recorded server result yet for archived operation ${shortOperationKey(entryKey)} — an earlier request may still finish. The current operation above is untouched (nothing was resubmitted).` })
      }
    } catch (error) {
      if (!lookupIsCurrent()) return
      setFailure(storageFailureOf(error))
    } finally {
      if (lookupIsCurrent()) setArchivedBusy(false)
    }
  }

  // Status recovery through the shared controller: retires + archives only on
  // an authoritative completed outcome whose identity matches the current op
  // (lodge + key); anything else keeps the op for exact retry. A recovered
  // outcome reconciles canonical settings via the authoritative server read;
  // a refresh failure keeps the retired result visible with refresh-only
  // recovery and never resubmits.
  const checkOutcome = async () => {
    const controller = /** @type {NonNullable<typeof controllerRef.current>} */ (controllerRef.current)
    const stored = controller?.getStored() || loadScopedTransitionOp(scopeKey)?.op || null
    if (!stored) {
      setFailure({ kind: 'unknown', message: 'No property-type operation has been started yet, so there is no outcome to check.', retryable: false })
      return
    }
    if (!controller?.getStored()) {
      // Re-adopt a record that exists in storage but not in the controller.
      try {
        controller.recover()
      } catch (error) {
        setFailure(storageFailureOf(error))
        return
      }
      syncFromController()
      setTarget(stored.targetType)
      setReason(stored.reason || '')
    }
    setFailure(null)
    setNotice(null)
    setRefreshWarning(null)
    if (!online) {
      setFailure(mapPropertyTransitionError({ code: 'property_transition_offline' }))
      return
    }
    if (!statusAvailable) {
      setFailure(mapPropertyTransitionError({ code: 'unavailable' }))
      return
    }
    setStatusBusy(true)
    try {
      const res = await controller.checkOutcome()
      if (res?.stale) {
        // A scope switch or supersede landed mid-flight: nothing changed.
        syncFromController()
        setNotice({ tone: 'info', message: 'This check belongs to a previous scope or a superseded operation — nothing was changed. The current operation is shown above.' })
        return
      }
      if (res && res.found === false) {
        // NOT_FOUND is not a green light for a different change: an earlier
        // request may still land. The ORIGINAL operation (same key) remains
        // safe to retry; the key must not be reused for anything else.
        statusCheckRef.current[stored.idempotencyKey] = 'outcome check: no recorded result (NOT_FOUND)'
        setStatusReport({ found: false, code: 'NOT_FOUND', message: '' })
        setNotice({ tone: 'info', message: `No recorded result for that key right now — an earlier request may still finish; retrying the ORIGINAL operation remains safe (same key), but do not start a different change with this key.` })
        return
      }
      const outcome = res?.result?.data || res?.result || {}
      if (!res?.retired) {
        statusCheckRef.current[stored.idempotencyKey] = 'outcome check: stored outcome not yet completed'
        setStatusReport({
          found: true,
          targetType: res?.result?.target_type || outcome.target_type || stored.targetType || '',
          previousType: res?.result?.previous_type || outcome.previous_type || '',
          changed: outcome.changed,
          at: res?.result?.created_at || ''
        })
        setNotice({ tone: 'info', message: 'The stored outcome is not a completed change yet. Keep this operation and check again before retrying.' })
        return
      }
      const archived = archiveFailedRef.current
      archiveFailedRef.current = false
      statusCheckRef.current[stored.idempotencyKey] = 'outcome check: authoritative outcome found'
      setStatusReport({
        found: true,
        targetType: res?.result?.target_type || outcome.target_type || stored.targetType || '',
        previousType: res?.result?.previous_type || outcome.previous_type || '',
        changed: outcome.changed,
        at: res?.result?.created_at || ''
      })
      syncFromController()
      clearTransitionForm()
      setDiscardArmed(false)
      setNotice({ tone: 'success', message: 'Found the authoritative stored outcome below. Refreshing settings and access to match it.' })
      if (archived) {
        setNotice({ tone: 'warning', message: 'Found the authoritative stored outcome below, but the on-device archive write failed — the outcome stays visible above and remains checkable by its key.' })
      }
      await settleRefreshPending(res?.refresh)
    } catch (error) {
      setFailure(storageFailureOf(error))
    } finally {
      setStatusBusy(false)
    }
  }

  return (
    <div className="bg-white rounded-xl shadow-sm p-6 mb-6" data-testid="property-type-section">
      <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-1 flex items-center gap-2">
        <Building2 size={15} className="text-green-600" /> Property type
      </h2>
      <p className="text-xs text-gray-500 mb-4">
        Same-product reclassification inside LodgingOS only. Product identity (LodgingOS vs HotelOS vs POS) cannot be switched here.
      </p>

      <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800">
        <p><span className="font-semibold">Current type:</span> {currentSupported ? getLodgingTypeOptions().find((option) => option.value === currentSupported)?.label : currentType}</p>
        <p className="mt-1 text-xs text-gray-500">
          Accommodation mix: {mixSummary}
          {currentWording ? ` · Inventory shows as “${currentWording.inventoryLabel}” · Exclusive use reads “${currentWording.exclusiveUseLabel}”.` : ''}
        </p>
        <p className="mt-1 text-xs text-gray-500">
          Bookings, ledgers, rates, invoices, stock, IDs and history are preserved — only wording, navigation and presentation defaults change.
        </p>
      </div>

      {!canManage && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          You can view this section, but only a lodge manager with general-settings permission can preview or commit a property-type change.
        </div>
      )}
      {!online && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          You are offline. Property-type changes are online-only and are never queued — reconnect before previewing or committing.
        </div>
      )}
      {!contractAvailable && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          The property-type transition service is unavailable in this build (missing desktop service). Advisory wording preview only — update the app before committing.
        </div>
      )}

      <div className="mt-4">
        <p className="block text-sm font-medium text-gray-700 mb-2">Change to (same LodgingOS product only)</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Target property type">
          {getLodgingTypeOptions().map((option) => {
            const isCurrent = option.value === currentSupported
            const selected = target === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!canManage || commitBusy || pendingLock}
                onClick={() => { if (pendingLock) return; setTarget(option.value); setFailure(null); setNotice(null); }}
                className={`flex items-start gap-3 border-2 p-3 text-left transition-all rounded-xl ${selected ? 'border-green-600 bg-green-50' : 'border-gray-200 hover:border-gray-300'} ${(!canManage || commitBusy) ? 'opacity-60' : ''}`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-800">
                    {option.label}
                    {isCurrent ? <span className="ml-2 text-[11px] font-semibold text-gray-500">(current)</span> : null}
                  </p>
                  <p className="text-[11px] text-gray-500 mt-0.5 leading-tight">{option.description}</p>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {pendingLock && pendingOp ? (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800" data-testid="property-transition-pending">
          <p className="font-semibold">Pending operation {shortOperationKey(pendingOp.idempotencyKey)} for {pendingLabel} — target and reason are locked.</p>
          <p className="mt-1">Use “Check outcome” before retrying. To choose a different target or reason, first check the outcome, then archive the operation below (it stays in on-device history under its key — nothing is ever permanently deleted).</p>
          <button
            type="button"
            onClick={archivePending}
            disabled={!canManage || commitBusy || statusBusy}
            className="btn-secondary mt-2 text-xs"
            title="Checking the outcome first is recommended — a late request may still land on the server. The operation stays recoverable by its original key in the history list below."
          >
            {discardArmed ? 'Confirm archive and supersede (kept in history)' : 'Archive operation and start new'}
          </button>
        </div>
      ) : null}
      {storageBlocked ? (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" data-testid="property-transition-storage-blocked">
          <p className="font-semibold">On-device recovery storage is blocked</p>
          <p className="mt-1">{storageBlocked.message || 'Local recovery storage is unavailable.'} Nothing was submitted.</p>
        </div>
      ) : null}
      {foreignKeys.length > 0 ? (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700" data-testid="property-transition-foreign">
          <p className="font-semibold">Another property or user has a pending property-type check on this device ({foreignKeys.length}).</p>
          <p className="mt-1">Switch back to that property/user to resolve it. Its details are hidden here and it will never be submitted, modified or deleted from this scope.</p>
        </div>
      ) : null}
      {archiveEntries.length > 0 ? (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3" data-testid="property-transition-archive-history">
          <p className="text-sm font-semibold text-gray-800">On-device history ({archiveEntries.length}) — this property and user only</p>
          <p className="mt-1 text-[11px] text-gray-500">Archived operations stay recoverable under their original keys. Checking an archived operation never resubmits it and never touches the current operation above. Switching property or user shows only that scope&apos;s history.</p>
          <ul className="mt-2 space-y-2">
            {archiveEntries.map((entry) => {
              const entryOp = /** @type {{idempotencyKey?: string, targetType?: string}} */ (entry && typeof entry === 'object' && entry.op && typeof entry.op === 'object' ? entry.op : {})
              const entryKey = entryOp.idempotencyKey || ''
              const terminal = describeArchivedTerminal(entry)
              const lookup = archivedLookups[entryKey]
              const selected = selectedArchivedKey === entryKey && lookup
              const lookupOutcome = /** @type {PropertyTransitionResultExpectedView} */ (lookup?.result?.data || lookup?.result || {})
              const badgeTone = terminal.kind === 'completed'
                ? 'bg-green-100 text-green-800'
                : terminal.kind === 'unresolved'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-gray-100 text-gray-600'
              return (
                <li key={entryKey} data-testid="property-transition-archive-item" data-key={entryKey} className="rounded-lg border border-gray-200 bg-white px-3 py-2">
                  <p className="text-sm text-gray-800">
                    <span className="font-semibold">{transitionTargetLabel(entryOp.targetType)} </span>
                    <span className="text-gray-400">({shortOperationKey(entryKey)})</span>{' '}
                    <span className={`ml-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeTone}`}>{terminal.label}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-500 break-all">
                    Archived {entry?.terminal?.at || 'at an unknown time'}{entry?.terminal?.reason ? ` — ${entry.terminal.reason}` : ''}
                  </p>
                  {terminal.kind === 'unresolved' ? (
                    <button
                      type="button"
                      onClick={() => { void checkArchivedEntry(entryKey) }}
                      disabled={archivedBusy || statusBusy || commitBusy}
                      className="btn-secondary mt-2 text-xs"
                      data-testid="property-transition-archive-check"
                      title="Look up the authoritative stored outcome for this archived operation's ORIGINAL key. Never resubmits; never touches the current operation."
                    >
                      {archivedBusy && selectedArchivedKey === entryKey ? 'Checking…' : 'Check outcome (original key)'}
                    </button>
                  ) : null}
                  {selected && lookup ? (
                    <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900" data-testid="property-transition-archive-result">
                      {lookup.found === false ? (
                        <p>No recorded server result yet for {shortOperationKey(entryKey)} — an earlier request may still finish. Nothing was resubmitted.</p>
                      ) : (
                        <p>Server reports a recorded outcome for {shortOperationKey(entryKey)}: previous {lookupOutcome.previous_type || lookupOutcome.previousType || '—'} → target {lookupOutcome.target_type || lookup?.result?.target_type || entryOp.targetType || '—'} · {lookupOutcome.changed === false ? 'recorded no-op' : 'change recorded'}. The current operation above is untouched.</p>
                      )}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={runPreview}
          disabled={!target || previewBusy || commitBusy || !canManage || !online || pendingLock}
          className="btn-secondary text-sm"
        >
          {previewBusy ? 'Previewing…' : 'Preview impact'}
        </button>
        {(operationKey || pendingOp) ? (
          <button
            type="button"
            onClick={checkOutcome}
            disabled={statusBusy || commitBusy}
            className="btn-secondary text-sm"
            title="Look up the authoritative stored outcome for the current operation key before retrying."
          >
            {statusBusy ? 'Checking…' : 'Check outcome'}
          </button>
        ) : null}
        {pendingOp ? (
          <button
            type="button"
            onClick={() => { void submitStoredOp(pendingOp) }}
            disabled={!canManage || !online || commitBusy || statusBusy}
            className="btn-secondary text-sm"
            title="Resubmit the ORIGINAL captured operation with the same key and identical payload."
          >
            {commitBusy ? 'Retrying…' : 'Retry original operation (same key)'}
          </button>
        ) : null}
      </div>
      {pendingOp ? (
        <p className="mt-2 text-[11px] text-gray-400 break-all">Operation key: {pendingOp.idempotencyKey} — reused for every retry and status check of this change. A new change mints a fresh key.</p>
      ) : operationKey ? (
        <p className="mt-2 text-[11px] text-gray-400 break-all">Operation key: {operationKey} — reused for every retry and status check of this change.</p>
      ) : null}

      {previewForTarget ? (
        <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/60 px-4 py-3">
          <p className="text-sm font-semibold text-gray-800">Impact preview — {targetOption?.label}</p>
          {!previewFresh ? (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">
              This preview is stale: settings changed underneath it. Reload settings, then preview again before committing.
            </p>
          ) : null}
          {previewForTarget.advisory ? (
            <ul className="mt-2 list-disc pl-5 text-sm text-gray-700 space-y-1">
              {previewForTarget.diff.map((line) => <li key={line}>{line}</li>)}
            </ul>
          ) : (
            <>
              {previewForTarget.data?.wording ? (
                <p className="mt-2 text-sm text-gray-700">
                  “{previewForTarget.data.wording.from_label}” → “{previewForTarget.data.wording.to_label}” · units “{previewForTarget.data.wording.unit_label_from}” → “{previewForTarget.data.wording.unit_label_to}” · exclusive use “{previewForTarget.data.wording.exclusive_use_from}” → “{previewForTarget.data.wording.exclusive_use_to}”.
                </p>
              ) : null}
              {previewForTarget.data?.accommodation_mix ? (
                <p className="mt-1 text-xs text-gray-500">
                  Live inventory: {previewForTarget.data.accommodation_mix.rooms} room-style + {previewForTarget.data.accommodation_mix.sites} site-style unit(s) — all preserved with IDs, bookings and rates unchanged.
                </p>
              ) : null}
              {previewNotes.length > 0 ? (
                <ul className="mt-2 list-disc pl-5 text-sm text-gray-700 space-y-1">
                  {previewNotes.map((note, index) => <li key={`${note?.code || 'note'}-${index}`}>{note?.message || note}</li>)}
                </ul>
              ) : null}
              {previewForTarget.data?.expected_match === false ? (
                <p className="mt-2 text-sm font-medium text-amber-800">Settings changed since this preview was requested. Reload settings, then preview again before committing.</p>
              ) : null}
            </>
          )}
          {previewBlockers.length > 0 ? (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2">
              <p className="text-sm font-semibold text-red-800">Blocked — resolve before committing:</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-red-700 space-y-1">
                {previewBlockers.map((blocker, index) => (
                  <li key={`${blocker?.code || 'blocker'}-${index}`}>
                    {blocker?.message || blocker}
                    {blocker?.repair ? ` Repair: ${blocker.repair}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="mt-3 space-y-3 border-t border-blue-100 pt-3">
            <label className="block text-sm text-gray-700">
              <span className="font-medium">Reason for change (optional, kept in the audit record)</span>
              <input
                className="input mt-1"
                value={reason}
                onChange={(e) => { if (pendingLock) return; setReason(e.target.value) }}
                placeholder="e.g. Re-registered as a camp"
                maxLength={200}
                disabled={pendingLock}
                title={pendingLock ? 'Locked while a pending operation exists. Discard it explicitly to enter a different reason.' : undefined}
              />
              {pendingLock ? <span className="mt-1 block text-[11px] text-gray-500">Locked while the pending operation is unresolved.</span> : null}
            </label>
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="mt-1"
                checked={ackPreserved}
                onChange={(e) => setAckPreserved(e.target.checked)}
              />
              <span>I understand bookings, ledgers, rates, invoices, stock and history are preserved, and only wording, navigation and presentation defaults change.</span>
            </label>
            <label className="block text-sm text-gray-700">
              <span className="font-medium">Type “{targetOption?.label}” to confirm this exact change</span>
              <input
                className="input mt-1"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={targetOption?.label || ''}
                autoComplete="off"
              />
            </label>
            <button
              type="button"
              onClick={runCommit}
              disabled={pendingOp ? (!retryReady || commitBusy) : (!confirmReady || commitBusy || previewBlockers.length > 0)}
              className="btn-primary text-sm"
              title={pendingOp ? 'Retry the ORIGINAL captured operation with the same key.' : (previewBlockers.length > 0 ? 'Resolve the listed blockers before committing.' : undefined)}
            >
              {commitBusy ? 'Committing…' : `Commit change to ${pendingOp ? pendingLabel : (targetOption?.label || '')}`}
            </button>
            {!online ? <p className="text-xs text-red-600">Online connection required to commit.</p> : null}
          </div>
        </div>
      ) : null}

      {statusReport?.found ? (
        <div className="mt-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          <p className="font-semibold">Stored outcome for this operation key</p>
          <p className="mt-1">Previous: {statusReport.previousType || '—'} → Target: {statusReport.targetType || '—'} · {statusReport.changed === false ? 'recorded no-op' : 'change recorded'}{statusReport.at ? ` · ${statusReport.at}` : ''}.</p>
        </div>
      ) : null}
      {statusReport && !statusReport.found && statusReport.code === 'NOT_FOUND' ? (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700" data-testid="property-transition-not-found">
          <p className="font-semibold">No recorded result for that key right now</p>
          <p className="mt-1">An earlier request may still finish; retrying the ORIGINAL operation remains safe (same key), but do not start a different change with this key.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={checkOutcome} disabled={statusBusy || commitBusy} className="btn-secondary text-xs">
              {statusBusy ? 'Checking…' : 'Check outcome again'}
            </button>
            {pendingOp ? (
              <button type="button" onClick={() => { void submitStoredOp(pendingOp) }} disabled={!canManage || !online || commitBusy || statusBusy} className="btn-secondary text-xs">
                {commitBusy ? 'Retrying…' : 'Retry original operation (same key)'}
              </button>
            ) : null}
          </div>
        </div>
      ) : statusReport && !statusReport.found ? (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
          {statusReport.message}
        </div>
      ) : null}
      {notice ? (
        <div className={`mt-4 rounded-lg border px-4 py-3 text-sm font-medium ${notice.tone === 'success' ? 'border-green-200 bg-green-50 text-green-700' : notice.tone === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
          {notice.message}
        </div>
      ) : null}
      {refreshWarning ? (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800" data-testid="property-transition-refresh-warning">
          <p>{refreshWarning}</p>
          <button
            type="button"
            onClick={() => { void retryRefreshOnly() }}
            className="btn-secondary mt-2 text-xs"
            data-testid="property-transition-refresh-retry"
            title="Re-runs only the authoritative settings read. Never submits a new mutation."
          >
            Retry refresh only (no new submission)
          </button>
        </div>
      ) : null}
      {failure ? (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="font-semibold">Property-type change {failure.kind === 'offline' ? 'needs a connection' : failure.kind === 'denied' ? 'not permitted' : failure.kind === 'stale' ? 'needs a fresh preview' : failure.kind === 'blocker' ? 'blocked' : 'could not complete'}</p>
          <p className="mt-1">{failure.message}</p>
          {(failure.kind === 'timeout' || failure.kind === 'unknown') && (pendingOp || operationKey) ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={checkOutcome} disabled={statusBusy || commitBusy} className="btn-secondary text-xs">
                {statusBusy ? 'Checking…' : 'Check outcome before retrying'}
              </button>
              {pendingOp ? (
                <button type="button" onClick={() => { void submitStoredOp(pendingOp) }} disabled={!canManage || !online || commitBusy || statusBusy} className="btn-secondary text-xs">
                  {commitBusy ? 'Retrying…' : 'Retry original operation (same key)'}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}



/** @typedef {'cash_model'|'tax_inclusive'|'default_tax_rate'|'receipt_series'|'receipt_footer'|'discount_approval_threshold_percent'|'allow_negative_stock'} LocalBarSettingKey */
/** @typedef {{key: LocalBarSettingKey, label: string, help: string, kind: 'boolean'|'decimal'|'percent'|'text'} | {key: LocalBarSettingKey, label: string, help: string, kind: 'select', options: Array<[string, string]>}} LocalBarSettingDefinition */
/** @typedef {{version: number, value: unknown}} LocalBarSettingRowExpectedView */
/** @typedef {{id: string, name?: string, currency?: string}} LocalBarBusinessExpectedView */
/** @typedef {{id: string, name?: string, cash_model?: string, version?: number}} LocalBarOutletExpectedView */
/** @typedef {{business: LocalBarBusinessExpectedView, outlet: LocalBarOutletExpectedView, operator: {staff_id: string, role?: string}, settings: Record<string, LocalBarSettingRowExpectedView>, authority?: {entitlement_features?: unknown}}} LocalBarBootstrapDataExpectedView */
/** @typedef {{id: string, name: string, currency: string, timezone: string, profile: Record<string, unknown>, version: number}} LocalBusinessProfileRowExpectedView */
/**
 * Expected result of the existing scoped `bootstrap` query. This view follows
 * the local query producer; it does not validate IPC data. The load path below
 * still checks completeness, pagination, active business/outlet/operator scope,
 * and every editable setting row before enabling those values.
 * @typedef {{complete: unknown, pagination: {has_more?: unknown}|null, unavailable: unknown[]|null, scope: {business_id?: unknown, outlet_id?: unknown, actor_staff_id?: unknown}|null, data: LocalBarBootstrapDataExpectedView|null}} LocalBarBootstrapExpectedView
 */
/** Expected parsed local-storage shape; its fields are validated before the operation is reused.
 * @typedef {{key?: unknown, command?: unknown, operation_id?: unknown, payload?: unknown}} LocalBarPendingSettingInputExpectedView
 */
/** @typedef {{command: 'settings.update'|'outlet.cash_model.update', key: LocalBarSettingKey, operation_id: string, payload: Record<string, unknown>}} LocalBarPendingSettingExpectedView */
/** @typedef {{outcome?: unknown, error?: {message?: string}|null}} LocalBarSettingCommandResultExpectedView */
/** @typedef {{key: string, kind?: unknown, command: 'business.profile.update', operation_id: string, payload: Record<string, unknown>}} LocalBarProfileRecoveryExpectedView */
/** @typedef {{key: string, kind?: unknown, command?: unknown, operation_id?: unknown, payload?: LocalBarProfileRecoveryPayloadInputExpectedView|null}} LocalBarProfileRecoveryInputExpectedView */
/** @typedef {{business_name?: unknown, currency?: unknown, timezone?: unknown, expected_version?: unknown, reason?: unknown, profile?: unknown}} LocalBarProfileRecoveryPayloadInputExpectedView */
/** Expected business.profile query data; explicit checks below validate the fields used to construct the local row.
 * @typedef {{id?: unknown, name?: unknown, currency?: unknown, timezone?: unknown, profile?: Record<string, unknown>|null, version?: unknown}} LocalBarBusinessProfileDataExpectedView
 */
/** @typedef {{complete?: unknown, pagination?: {has_more?: unknown}|null, unavailable?: unknown[]|null, scope?: {business_id?: unknown, outlet_id?: unknown, actor_staff_id?: unknown}|null, data?: LocalBarBusinessProfileDataExpectedView|null}} LocalBarBusinessProfileQueryExpectedView */
/** @typedef {{ok?: unknown, command?: unknown, activation_available?: unknown, message?: unknown, trust?: {configured?: unknown}|null, entitlement?: {business_id?: unknown, version?: unknown, features?: unknown}|null}} LocalBarEntitlementAdminStatusExpectedView */
/** @typedef {{status?: unknown, configured?: unknown, sender_configured?: unknown, from?: unknown, reason?: unknown}} LocalBarReceiptEmailStatusExpectedView */
/** @typedef {{status?: unknown, configured?: unknown, sender_configured?: unknown, from?: unknown, host?: unknown, port?: unknown, user?: unknown, reply_to?: unknown, allow_insecure_tls?: unknown, reason?: unknown}} LocalBarReceiptEmailConfigStatusExpectedView */
/** The existing receipt screen draft omits allow_insecure_tls and does not edit that field.
 * @typedef {{host: string, port: string, user: string, password: string, from: string, reply_to: string, allow_insecure_tls?: boolean}} LocalBarReceiptEmailDraft
 */
/** @typedef {ReadonlyArray<LocalBarSettingDefinition>} LocalBarSettingDefinitionList */
/** @type {LocalBarSettingDefinitionList} */
const LOCAL_BAR_SETTINGS = Object.freeze([
  { key: 'cash_model', label: 'Cash handling model', help: 'Choose one shared drawer for this outlet or separate staff cash-ups. The local authority blocks a change while shifts are open, a drawer is unfinished or awaiting review, or a cash-up is unreviewed.', kind: 'select', options: [['shared_drawer', 'One shared drawer for this outlet'], ['personal_bank', 'Separate staff cash-ups']] },
  { key: 'tax_inclusive', label: 'Product prices include tax', help: 'When enabled, each saved product price is treated as already including tax. The local database saves the tax allocation with the sale and tab. Check your product prices and approved tax rate before changing this setting; it does not provide tax advice.', kind: 'boolean' },
  { key: 'default_tax_rate', label: 'Default tax rate (0–1)', help: 'Enter a decimal between 0 and 1. For example, 0.14 is an input-format example for 14%; it is not a recommended rate.', kind: 'decimal' },
  { key: 'receipt_series', label: 'Receipt number prefix', help: 'This short prefix appears before the receipt number.', kind: 'text' },
  { key: 'receipt_footer', label: 'Receipt footer', help: 'A short message printed at the bottom of receipts. Leave blank to print no footer message.', kind: 'text' },
  { key: 'discount_approval_threshold_percent', label: 'Manager approval threshold (%)', help: 'A discount above this percentage needs approval from a different authorised manager. There is no separate maximum discount percentage setting; the approved discount can be up to the item’s full menu value.', kind: 'percent' },
  { key: 'allow_negative_stock', label: 'Allow sales below zero stock', help: 'When enabled, a sale may take recorded stock below zero. This does not create stock; record deliveries and counts to restore the balance.', kind: 'boolean' }
])
const LOCAL_SETTING_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOCAL_BUSINESS_PROFILE_FIELDS = Object.freeze([
  { key: 'company_name', label: 'Legal or trading name', help: 'The name used on your business profile and documents.', max: 200 },
  { key: 'address', label: 'Street address', help: 'The business street or postal address.', max: 240 },
  { key: 'city', label: 'Town or city', help: 'The town or city shown with the business address.', max: 120 },
  { key: 'country', label: 'Country', help: 'The country for this business profile.', max: 120 },
  { key: 'phone', label: 'Business phone', help: 'A phone number customers can use to contact the business.', max: 80 },
  { key: 'email', label: 'Business contact email', help: 'A contact address printed for customers. Emailing a receipt is a separate optional mail setting and never uses this field as the sender.', max: 254 },
  { key: 'website', label: 'Website', help: 'The public website for this business, if it has one.', max: 240 },
  { key: 'vat_number', label: 'VAT registration number', help: 'The business registration identifier supplied by the owner. This field does not calculate tax or confirm registration.', max: 80 }
])

/** @param {File} file */
async function normalizeLocalBarLogoFile(file) {
  if (!file || file.type !== 'image/png') throw new Error('Choose a PNG image. Other file types are not accepted for local Bar branding.')
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > 1024 * 1024) throw new Error('The selected PNG must be 1 MiB or smaller.')
  const header = new Uint8Array(await file.slice(0, 29).arrayBuffer())
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (header.length !== 29 || signature.some((value, index) => header[index] !== value)
    || header[8] !== 0 || header[9] !== 0 || header[10] !== 0 || header[11] !== 13
    || String.fromCharCode(...header.slice(12, 16)) !== 'IHDR') throw new Error('The selected file is not a valid PNG image.')
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  if (!width || !height || width > 1024 || height > 1024 || width * height > 1_000_000) throw new Error('Choose a PNG no larger than 1024 × 1024 pixels.')
  /** @type {ImageBitmap} */
  let bitmap
  try { bitmap = await createImageBitmap(file) }
  catch { throw new Error('The selected PNG could not be decoded. Choose another image and try again.') }
  try {
    if (bitmap.width !== width || bitmap.height !== height || bitmap.width > 1024 || bitmap.height > 1024) {
      throw new Error('The selected PNG dimensions could not be verified.')
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { alpha: true })
    if (!context) throw new Error('The PNG could not be prepared for the local business profile.')
    context.drawImage(bitmap, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/png')
    if (!dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 174786) {
      throw new Error('The normalized logo must be no larger than 128 KiB. Choose a smaller or simpler PNG.')
    }
    return dataUrl
  } finally { bitmap.close() }
}

/** The existing Settings destination, backed only by the local Bar authority. */
function LocalBarSettings() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const access = useAccess()
  const { user } = useAuth()
  const { settings } = useSettings()
  const businessId = String(settings?.lodge_id || settings?.id || '')
  const outletId = String(settings?.outlet_id || '')
  const actorId = String(user?.id || '')
  const [snapshot, setSnapshot] = useState(/** @type {LocalBarBootstrapDataExpectedView|null} */ (null))
  const [values, setValues] = useState(/** @type {Record<string, unknown>} */ ({}))
  const [profileSnapshot, setProfileSnapshot] = useState(/** @type {LocalBusinessProfileRowExpectedView|null} */ (null))
  const [profileValues, setProfileValues] = useState(/** @type {Record<string, string>} */ ({}))
  const [profileReason, setProfileReason] = useState('')
  const [profileError, setProfileError] = useState('')
  const [profilePending, setProfilePending] = useState(/** @type {LocalBarProfileRecoveryExpectedView|null} */ (null))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const loadSequence = useRef(0)
  const grantStatusSequence = useRef(0)
  const receiptEmailStatusSequence = useRef(0)
  const activeLocalScopeRef = useRef('')
  activeLocalScopeRef.current = `${businessId}:${outletId}:${actorId}`
  const [grantStatus, setGrantStatus] = useState(/** @type {LocalBarEntitlementAdminStatusExpectedView|null} */ (null))
  const [grantStatusLoading, setGrantStatusLoading] = useState(false)
  const [grantStatusError, setGrantStatusError] = useState('')
  const [grantBusy, setGrantBusy] = useState(false)
  const [grantOutcome, setGrantOutcome] = useState(/** @type {{tone: 'success'|'error'|'info', message: string}|null} */ (null))
  const [receiptEmailStatus, setReceiptEmailStatus] = useState(/** @type {LocalBarReceiptEmailStatusExpectedView|null} */ (null))
  const [receiptEmailConfigStatus, setReceiptEmailConfigStatus] = useState(/** @type {LocalBarReceiptEmailConfigStatusExpectedView|null} */ (null))
  const [receiptEmailLoading, setReceiptEmailLoading] = useState(false)
  const [receiptEmailSaving, setReceiptEmailSaving] = useState(false)
  const [receiptEmailError, setReceiptEmailError] = useState('')
  const [receiptEmailNotice, setReceiptEmailNotice] = useState('')
  const receiptEmailTouchedRef = useRef(false)
  const [receiptEmailChanged, setReceiptEmailChanged] = useState(false)
  const [receiptEmailDraft, setReceiptEmailDraft] = useState(/** @type {LocalBarReceiptEmailDraft} */ ({
    host: '', port: '587', user: '', password: '', from: '', reply_to: ''
  }))
  const canManage = canAccessCapability(access, 'settings.manage')
  const isLocalOwner = snapshot?.operator?.role === 'owner'
  const canManageLocalEmail = canManage && isLocalOwner
  const activeTab = searchParams.get('tab') === 'license'
    || (!searchParams.has('tab') && location.state?.activeTab === 'license')
    ? 'license' : 'general'
  const selectTab = (tab) => {
    const next = new URLSearchParams(searchParams)
    // Keep an explicit query selection so an older navigation state cannot
    // reopen the license tab after the operator chooses general settings.
    next.set('tab', tab)
    setSearchParams(next)
  }
  useEffect(() => {
    if (searchParams.has('tab') || location.state?.activeTab !== 'license') return
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'license')
    setSearchParams(next, { replace: true })
  }, [searchParams, location.state?.activeTab, setSearchParams])

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setLoading(true)
    setError('')
    try {
      if (!LOCAL_SETTING_UUID.test(businessId) || !LOCAL_SETTING_UUID.test(outletId) || !LOCAL_SETTING_UUID.test(actorId)) {
        throw new Error('The signed-in Bar, outlet and operator could not be verified. Sign in again before opening settings.')
      }
      // The IPC result remains dynamic; this is the query's expected envelope,
      // while the checks below retain the existing scope and completeness gates.
      const result = /** @type {LocalBarBootstrapExpectedView} */ (await window.api?.barLocal?.query?.('bootstrap', {}))
      if (result?.complete !== true || result?.pagination?.has_more !== false || result?.unavailable?.length !== 0 ||
          result?.scope?.business_id !== businessId || result?.scope?.outlet_id !== outletId || result?.scope?.actor_staff_id !== actorId ||
          result?.data?.business?.id !== businessId || result?.data?.outlet?.id !== outletId || result?.data?.operator?.staff_id !== actorId ||
          !result?.data?.settings || typeof result.data.settings !== 'object' || Array.isArray(result.data.settings)) {
        throw new Error('The local Bar settings snapshot is incomplete or belongs to another signed-in scope. Refresh before editing.')
      }
      if (sequence !== loadSequence.current) return
      const outletCashModel = result.data.outlet.cash_model
      const outletVersion = result.data.outlet.version
      if (outletCashModel !== undefined && (!['shared_drawer', 'personal_bank'].includes(String(outletCashModel))
        || !Number.isSafeInteger(outletVersion) || outletVersion < 1)) {
        throw new Error('The selected outlet cash model is incomplete. Refresh before changing cash handling.')
      }
      /** @type {Record<string, LocalBarSettingRowExpectedView>} */
      const next = {}
      for (const definition of LOCAL_BAR_SETTINGS) {
        if (definition.key === 'cash_model') continue
        const row = result.data.settings[definition.key]
        if (row === undefined) continue
        if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.version) || row.version < 1 || !Object.hasOwn(row, 'value')) {
          throw new Error(`The local ${definition.label.toLowerCase()} setting is incomplete. Refresh before editing.`)
        }
        next[definition.key] = row
      }
      setSnapshot(result.data)
      setValues({ ...Object.fromEntries(Object.entries(next).map(([key, row]) => [key,
        ['default_tax_rate', 'discount_approval_threshold_percent'].includes(key)
          ? String(row.value ?? '') : row.value
      ])), cash_model: outletCashModel === 'shared_drawer' || outletCashModel === 'personal_bank' ? outletCashModel : '' })
      setProfileError('')
      try {
        const profileResult = await window.api?.barLocal?.query?.('business.profile', {})
        const profileData = profileResult?.data
        if (profileResult?.complete !== true || profileResult?.pagination?.has_more !== false
          || profileResult?.unavailable?.length !== 0 || profileResult?.scope?.business_id !== businessId
          || profileResult?.scope?.outlet_id !== outletId || profileResult?.scope?.actor_staff_id !== actorId
          || !profileData || typeof profileData !== 'object' || Array.isArray(profileData)
          || profileData.id !== businessId || typeof profileData.name !== 'string'
          || typeof profileData.currency !== 'string' || typeof profileData.timezone !== 'string'
          || !profileData.profile || typeof profileData.profile !== 'object' || Array.isArray(profileData.profile)
          || (Object.hasOwn(profileData.profile, 'logo_data_url') && (typeof profileData.profile.logo_data_url !== 'string'
            || profileData.profile.logo_data_url.length > 174786
            || (profileData.profile.logo_data_url !== '' && !/^data:image\/png;base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(profileData.profile.logo_data_url))))
          || !Number.isSafeInteger(profileData.version) || profileData.version < 1) {
          throw new Error('The local business profile is incomplete or belongs to another signed-in scope.')
        }
        if (sequence !== loadSequence.current) return
        const localProfile = /** @type {LocalBusinessProfileRowExpectedView} */ (profileData)
        setProfileSnapshot(localProfile)
        setProfileValues({
          business_name: localProfile.name,
          currency: localProfile.currency,
          timezone: localProfile.timezone,
          ...Object.fromEntries(LOCAL_BUSINESS_PROFILE_FIELDS.map(({ key }) => [key,
            typeof localProfile.profile[key] === 'string' ? localProfile.profile[key] : ''
          ])),
          logo_data_url: typeof localProfile.profile.logo_data_url === 'string' ? localProfile.profile.logo_data_url : ''
        })
        const profileRecoveryKey = `business.profile.update:${businessId}:${actorId}`
        const protectedRecovery = await window.api?.barLocal?.getControlRecovery?.(profileRecoveryKey)
        if (protectedRecovery == null) {
          setProfilePending(null)
        } else {
          const pending = /** @type {LocalBarProfileRecoveryExpectedView} */ ({ ...protectedRecovery, key: profileRecoveryKey })
          const pendingPayload = pending?.payload
          const pendingProfile = pendingPayload?.profile
          if (!pending || pending.kind !== 'operation' || pending.key !== profileRecoveryKey
            || pending.command !== 'business.profile.update' || !LOCAL_SETTING_UUID.test(String(pending.operation_id || ''))
            || !pendingPayload || typeof pendingPayload !== 'object' || Array.isArray(pendingPayload)
            || typeof pendingPayload.business_name !== 'string' || typeof pendingPayload.currency !== 'string'
            || typeof pendingPayload.timezone !== 'string' || !Number.isSafeInteger(pendingPayload.expected_version)
            || typeof pendingPayload.reason !== 'string' || !pendingProfile || typeof pendingProfile !== 'object' || Array.isArray(pendingProfile)
            || LOCAL_BUSINESS_PROFILE_FIELDS.some(({ key }) => typeof pendingProfile[key] !== 'string')) {
            throw new Error('The protected business-profile recovery record is damaged or out of scope. Preserve it and contact support before editing the profile.')
          }
          setProfilePending(pending)
        }
      } catch (profileReadError) {
        if (sequence !== loadSequence.current) return
        setProfileSnapshot(null)
        setProfileError(expectedThrownErrorView(profileReadError)?.message || 'The authenticated local business profile could not be read.')
      }
    } catch (caught) {
      if (sequence !== loadSequence.current) return
      setSnapshot(null)
      setProfileSnapshot(null)
      setProfileError('')
      setError(expectedThrownErrorView(caught)?.message || 'The local Bar settings could not be loaded.')
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }, [businessId, outletId, actorId])

  useEffect(() => { void load() }, [load])

  const loadGrantStatus = useCallback(async () => {
    const sequence = ++grantStatusSequence.current
    const scopeKey = activeLocalScopeRef.current
    setGrantStatusLoading(true)
    setGrantStatusError('')
    try {
      if (!canManage || snapshot?.operator?.role !== 'owner') {
        setGrantStatus(null)
        return
      }
      if (snapshot?.business?.id !== businessId || snapshot?.outlet?.id !== outletId || snapshot?.operator?.staff_id !== actorId) {
        throw new Error('The local Bar scope has changed. Refresh the authenticated settings snapshot before importing a grant.')
      }
      const raw = await window.api?.barLocal?.adminEntitlement?.()
      const status = /** @type {LocalBarEntitlementAdminStatusExpectedView|null} */ (raw)
      const entitlement = status?.entitlement
      if (status?.ok !== true || status.command !== 'entitlement-status'
        || typeof status.activation_available !== 'boolean'
        || typeof status.trust?.configured !== 'boolean'
        || status.activation_available !== status.trust.configured
        || !entitlement || entitlement.business_id !== businessId
        || !Number.isSafeInteger(Number(entitlement.version)) || Number(entitlement.version) < 0
        || !Array.isArray(entitlement.features) || !entitlement.features.every((feature) => typeof feature === 'string')) {
        throw new Error('The local signed-grant status was incomplete or belonged to another Bar. Refresh before importing a grant.')
      }
      if (sequence !== grantStatusSequence.current || scopeKey !== activeLocalScopeRef.current) return
      setGrantStatus(status)
    } catch (caught) {
      if (sequence !== grantStatusSequence.current || scopeKey !== activeLocalScopeRef.current) return
      setGrantStatus(null)
      setGrantStatusError(expectedThrownErrorView(caught)?.message || 'Local signed-grant availability could not be read.')
    } finally {
      if (sequence === grantStatusSequence.current && scopeKey === activeLocalScopeRef.current) setGrantStatusLoading(false)
    }
  }, [actorId, businessId, canManage, outletId, snapshot?.business?.id, snapshot?.operator?.role, snapshot?.operator?.staff_id, snapshot?.outlet?.id])

  const loadReceiptEmailStatus = useCallback(async () => {
    const sequence = ++receiptEmailStatusSequence.current
    const scopeKey = activeLocalScopeRef.current
    setReceiptEmailLoading(true)
    setReceiptEmailError('')
    try {
      if (snapshot?.business?.id !== businessId || snapshot?.outlet?.id !== outletId || snapshot?.operator?.staff_id !== actorId) {
        throw new Error('The local Bar scope has changed. Refresh before reading or changing receipt email settings.')
      }
      const readReceiptStatus = window.api?.barLocal?.receiptEmailStatus
      if (typeof readReceiptStatus !== 'function') throw new Error('Receipt email status is unavailable in this app build.')
      const rawReceiptStatus = await readReceiptStatus()
      const nextReceiptStatus = /** @type {LocalBarReceiptEmailStatusExpectedView|null} */ (rawReceiptStatus)
      if (!nextReceiptStatus || typeof nextReceiptStatus.configured !== 'boolean'
        || typeof nextReceiptStatus.sender_configured !== 'boolean'
        || typeof nextReceiptStatus.from !== 'string'
        || (nextReceiptStatus.reason !== null && typeof nextReceiptStatus.reason !== 'string')
        || (nextReceiptStatus.configured && (!nextReceiptStatus.sender_configured || !nextReceiptStatus.from))) {
        throw new Error('The receipt screen returned incomplete email status. Refresh before changing SMTP settings.')
      }
      if (sequence !== receiptEmailStatusSequence.current || scopeKey !== activeLocalScopeRef.current) return
      setReceiptEmailStatus(nextReceiptStatus)

      if (!canManageLocalEmail) {
        setReceiptEmailConfigStatus(null)
        return
      }
      const readConfigStatus = window.api?.barLocal?.receiptEmailConfigStatus
      if (typeof readConfigStatus !== 'function') throw new Error('Local Bar SMTP configuration is unavailable in this app build.')
      const rawConfigStatus = await readConfigStatus()
      const nextConfigStatus = /** @type {LocalBarReceiptEmailConfigStatusExpectedView|null} */ (rawConfigStatus)
      if (!nextConfigStatus || !['unset', 'configured', 'unavailable'].includes(String(nextConfigStatus.status))
        || typeof nextConfigStatus.configured !== 'boolean'
        || typeof nextConfigStatus.sender_configured !== 'boolean'
        || typeof nextConfigStatus.from !== 'string'
        || (nextConfigStatus.status === 'configured' && (!nextConfigStatus.configured || !nextConfigStatus.sender_configured || !nextConfigStatus.from || typeof nextConfigStatus.host !== 'string' || !nextConfigStatus.host || typeof nextConfigStatus.user !== 'string' || !nextConfigStatus.user))
        || (nextConfigStatus.status === 'unset' && (nextConfigStatus.configured || nextConfigStatus.sender_configured || nextConfigStatus.from !== ''))
        || (nextConfigStatus.reason !== null && typeof nextConfigStatus.reason !== 'string')) {
        throw new Error('The local SMTP status was incomplete. Refresh before changing email setup.')
      }
      if (sequence !== receiptEmailStatusSequence.current || scopeKey !== activeLocalScopeRef.current) return
      if (nextConfigStatus.configured !== nextReceiptStatus.configured
        || nextConfigStatus.sender_configured !== nextReceiptStatus.sender_configured
        || nextConfigStatus.from !== nextReceiptStatus.from) {
        setReceiptEmailConfigStatus({ ...nextConfigStatus, status: 'unavailable', reason: 'Settings and the receipt screen returned different email status. Refresh before making a change.' })
        setReceiptEmailError('Email setup status did not match the receipt screen. Refresh before editing.')
        return
      }
      setReceiptEmailConfigStatus(nextConfigStatus)
      if (!receiptEmailTouchedRef.current) {
        setReceiptEmailDraft({
          host: typeof nextConfigStatus.host === 'string' ? nextConfigStatus.host : '',
          port: Number.isSafeInteger(Number(nextConfigStatus.port)) && Number(nextConfigStatus.port) > 0 ? String(nextConfigStatus.port) : '587',
          user: typeof nextConfigStatus.user === 'string' ? nextConfigStatus.user : '',
          password: '',
          from: typeof nextConfigStatus.from === 'string' ? nextConfigStatus.from : '',
          reply_to: typeof nextConfigStatus.reply_to === 'string' ? nextConfigStatus.reply_to : '',
        })
      }
    } catch (caught) {
      if (sequence !== receiptEmailStatusSequence.current || scopeKey !== activeLocalScopeRef.current) return
      setReceiptEmailConfigStatus((current) => ({
        ...(current || {}), status: 'unavailable', configured: false, sender_configured: false,
        from: '', reason: expectedThrownErrorView(caught)?.message || 'Local receipt email status could not be verified.'
      }))
      setReceiptEmailError(expectedThrownErrorView(caught)?.message || 'Local receipt email status could not be verified.')
    } finally {
      if (sequence === receiptEmailStatusSequence.current && scopeKey === activeLocalScopeRef.current) setReceiptEmailLoading(false)
    }
  }, [actorId, businessId, canManageLocalEmail, outletId, snapshot?.business?.id, snapshot?.operator?.staff_id, snapshot?.outlet?.id])

  useEffect(() => {
    if (activeTab !== 'license' || !snapshot) return undefined
    void loadGrantStatus()
    return () => { grantStatusSequence.current += 1 }
  }, [activeTab, businessId, outletId, actorId, snapshot?.business?.id, snapshot?.operator?.role, loadGrantStatus])

  useEffect(() => {
    if (activeTab !== 'general' || !snapshot) return undefined
    void loadReceiptEmailStatus()
    return () => { receiptEmailStatusSequence.current += 1 }
  }, [activeTab, businessId, outletId, actorId, snapshot?.business?.id, snapshot?.operator?.role, loadReceiptEmailStatus])

  useEffect(() => {
    setGrantStatus(null)
    setGrantStatusLoading(false)
    setGrantStatusError('')
    setGrantOutcome(null)
    setReceiptEmailStatus(null)
    setReceiptEmailConfigStatus(null)
    setReceiptEmailLoading(false)
    setReceiptEmailError('')
    setReceiptEmailNotice('')
    setReceiptEmailDraft({ host: '', port: '587', user: '', password: '', from: '', reply_to: '' })
    receiptEmailTouchedRef.current = false
    setReceiptEmailChanged(false)
    setReceiptEmailSaving(false)
  }, [businessId, outletId, actorId])

  const importSignedLocalGrant = async () => {
    if (!canManage || !isLocalOwner || grantBusy || grantStatus?.activation_available !== true) return
    setGrantBusy(true)
    setGrantOutcome(null)
    try {
      const importGrant = window.api?.barLocal?.adminImportGrant
      if (typeof importGrant !== 'function') throw new Error('Signed grant import is unavailable in this app build.')
      const raw = await importGrant()
      if (raw?.canceled === true) return
      const result = /** @type {{ok?: unknown, command?: unknown, activated?: unknown, message?: unknown, entitlement?: {business_id?: unknown, version?: unknown, features?: unknown}|null}} */ (raw)
      if (result?.ok !== true || result.command !== 'entitlement-activate' || result.activated !== true
        || result.entitlement?.business_id !== businessId
        || !Number.isSafeInteger(Number(result.entitlement?.version)) || Number(result.entitlement?.version) < 1
        || !Array.isArray(result.entitlement?.features) || !result.entitlement.features.every((feature) => typeof feature === 'string')) {
        throw new Error('The local authority did not confirm activation of a valid grant for this Bar. Refresh status before trying again.')
      }
      let refreshWarning = ''
      try { await access?.refreshEntitlement?.({ forceFresh: true }) }
      catch { refreshWarning = ' The grant was installed, but the access display could not refresh yet.' }
      await load()
      await loadGrantStatus()
      setGrantOutcome({ tone: refreshWarning ? 'info' : 'success', message: `${typeof result.message === 'string' ? result.message : 'The signed grant was verified and installed for this Bar.'}${refreshWarning}` })
    } catch (caught) {
      setGrantOutcome({ tone: 'error', message: expectedThrownErrorView(caught)?.message || 'The signed add-on grant could not be imported.' })
      await loadGrantStatus()
    } finally {
      setGrantBusy(false)
    }
  }

  /** @template {keyof LocalBarReceiptEmailDraft} K @param {K} field @param {LocalBarReceiptEmailDraft[K]} value */
  const setReceiptEmailField = (field, value) => {
    receiptEmailTouchedRef.current = true
    setReceiptEmailChanged(true)
    setReceiptEmailNotice('')
    setReceiptEmailError('')
    setReceiptEmailDraft((current) => ({ ...current, [field]: value }))
  }

  const saveLocalReceiptEmail = async () => {
    if (!canManageLocalEmail || receiptEmailSaving || receiptEmailConfigStatus?.status === 'unavailable') return
    const port = Number(receiptEmailDraft.port)
    const host = receiptEmailDraft.host.trim()
    const userName = receiptEmailDraft.user.trim()
    const from = receiptEmailDraft.from.trim()
    if (!host || !Number.isSafeInteger(port) || port < 1 || port > 65535 || !userName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
      setReceiptEmailError('Enter the SMTP host, a port from 1 to 65535, the SMTP user, and an explicit valid From email address.')
      return
    }
    if (receiptEmailConfigStatus?.status !== 'configured' && !receiptEmailDraft.password) {
      setReceiptEmailError('Enter the SMTP password for the first setup. After it is saved, the password stays hidden and is write-only.')
      return
    }
    setReceiptEmailSaving(true)
    setReceiptEmailError('')
    setReceiptEmailNotice('')
    const scopeKey = activeLocalScopeRef.current
    try {
      const saveConfig = window.api?.barLocal?.saveReceiptEmailConfig
      if (typeof saveConfig !== 'function') throw new Error('Local Bar SMTP configuration is unavailable in this app build.')
      const payload = {
        host,
        port,
        user: userName,
        from,
        reply_to: receiptEmailDraft.reply_to.trim(),
        ...(receiptEmailDraft.password ? { password: receiptEmailDraft.password } : {})
      }
      const result = /** @type {{success?: unknown, message?: unknown, error?: unknown}} */ (await saveConfig(payload))
      if (result?.success !== true) throw new Error(typeof result?.error === 'string' ? result.error : 'The local Bar did not confirm saving SMTP settings.')
      if (scopeKey !== activeLocalScopeRef.current) return
      setReceiptEmailDraft((current) => ({ ...current, password: '' }))
      receiptEmailTouchedRef.current = false
      setReceiptEmailChanged(false)
      setReceiptEmailNotice(typeof result.message === 'string' ? result.message : 'SMTP settings saved. Receipt email status is being refreshed.')
      await loadReceiptEmailStatus()
    } catch (caught) {
      if (scopeKey === activeLocalScopeRef.current) setReceiptEmailError(expectedThrownErrorView(caught)?.message || 'SMTP settings could not be saved.')
    } finally {
      if (scopeKey === activeLocalScopeRef.current) {
        setReceiptEmailDraft((current) => ({ ...current, password: '' }))
        setReceiptEmailSaving(false)
      }
    }
  }

  const currentSetting = (key) => {
    if (key === 'cash_model') {
      const outlet = snapshot?.outlet
      return (outlet?.cash_model === 'shared_drawer' || outlet?.cash_model === 'personal_bank')
        && Number.isSafeInteger(outlet.version) && outlet.version > 0
        ? { value: outlet.cash_model, version: outlet.version }
        : null
    }
    return snapshot?.settings?.[key] || null
  }
  const canSeeSetting = (key) => Boolean(currentSetting(key))

  /** @param {LocalBarSettingKey} key */
  const save = async (key) => {
    const definition = LOCAL_BAR_SETTINGS.find((item) => item.key === key)
    const current = currentSetting(key)
    if (!definition || !current || !canManage || busy) return
    setBusy(key); setError(''); setNotice('')
    const storageKey = `bar-local:settings:${businessId}:${outletId}:${actorId}:${key}`
    try {
      const storage = window.localStorage
      /** @type {unknown} */
      let pending = null
      try { pending = JSON.parse(storage.getItem(storageKey) || 'null') } catch { throw new Error('Saved settings recovery data cannot be read. Stop before trying another change.') }
      // The writer stores this expected envelope; the checks below validate its
      // command, scope key, UUID syntax and original compare-and-set version.
      const pendingView = /** @type {LocalBarPendingSettingExpectedView|null} */ (pending)
      const value = values[key]
      let payloadValue = /** @type {unknown} */ (value)
      if (definition.kind === 'decimal' || definition.kind === 'percent') {
        const number = Number(value)
        if (String(value).trim() === '' || !Number.isFinite(number) || number < 0 || number > (definition.kind === 'percent' ? 100 : 1)) {
          throw new Error(`${definition.label} must be between 0 and ${definition.kind === 'percent' ? 100 : 1}.`)
        }
        payloadValue = number
      } else if (definition.kind === 'text') {
        payloadValue = String(value ?? '').trim()
        if ((key !== 'receipt_footer' && !payloadValue) || payloadValue.length > (key === 'receipt_footer' ? 500 : 8) || (key === 'receipt_series' && !/^[A-Za-z0-9_-]+$/.test(payloadValue))) {
          throw new Error(key === 'receipt_series' ? 'Use 1–8 letters, digits, hyphens or underscores for the receipt prefix.' : `${definition.label} must contain ${key === 'receipt_footer' ? 'at most 500' : '1–500'} characters.`)
        }
      } else if (definition.kind === 'select') {
        payloadValue = String(value ?? '')
        if (!definition.options.some(([option]) => option === payloadValue)) {
          throw new Error(`${definition.label} must be one of the available options.`)
        }
      } else if (definition.kind === 'boolean' && typeof value !== 'boolean') {
        throw new Error(`${definition.label} must be selected.`)
      }

      /** @type {string} */
      let operationId
      const newCommand = key === 'cash_model' ? 'outlet.cash_model.update' : 'settings.update'
      /** @type {Record<string, unknown>} */
      let payload = key === 'cash_model'
        ? { cash_model: payloadValue, expected_version: current.version }
        : { key, value: payloadValue, expected_version: current.version }
      let command = newCommand
      if (pendingView !== null) {
        const pendingKey = pendingView?.key || pendingView?.payload?.key
        const pendingCommandValid = pendingView?.command === newCommand
          || (key === 'cash_model' && pendingView?.command === 'settings.update' && pendingView?.payload?.key === 'cash_model')
        const pendingVersion = pendingView?.payload?.expected_version
        if (!pendingView || !pendingCommandValid || pendingKey !== key || !LOCAL_SETTING_UUID.test(String(pendingView.operation_id || '')) ||
            !Number.isSafeInteger(pendingVersion) || pendingVersion < 1) {
          throw new Error('A saved settings recovery record is invalid. Preserve it and contact support before continuing.')
        }
        // Always recover the exact original values after an interrupted save.
        operationId = pendingView.operation_id
        command = pendingView.command
        payload = pendingView.payload
        payloadValue = pendingView.command === 'outlet.cash_model.update' ? pendingView.payload.cash_model : pendingView.payload.value
        setValues((previous) => ({ ...previous, [key]: definition.kind === 'boolean' ? Boolean(payloadValue) : String(payloadValue) }))
      } else {
        operationId = crypto.randomUUID()
      }

      if (key === 'allow_negative_stock' && payloadValue === true && current.value !== true &&
          !window.confirm('Allow sales when recorded stock is zero or below? This does not create stock, and every later delivery or count must still be recorded in the local stock ledger.')) return

      // The server refuses a real cash-model change while cash work is still
      // open; this confirmation is guidance, never the safety boundary. A
      // recovered uncertain operation is retried exactly as saved, without a
      // second confirmation.
      if (pendingView === null && key === 'cash_model' && payloadValue !== current.value &&
          !window.confirm('Change the cash handling model? The local authority will refuse while any shift is open, a drawer period is open or awaiting review, or a cash-up is unreviewed. Close and review those first. If refused, nothing was saved. Continue?')) return

      if (pendingView === null) {
        const record = { key, command, operation_id: operationId, payload }
        try { storage.setItem(storageKey, JSON.stringify(record)) } catch { throw new Error('The settings change could not be saved for safe retry. Nothing was sent to the local authority.') }
      }

      const bridge = window.api?.barLocal
      if (!bridge?.getOpenIntents || !bridge?.retryOperation || !bridge?.command) throw new Error('The local settings command and recovery service is unavailable. No change was sent.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. Keep the saved setting and try again after recovery.')
      const own = open.find((entry) => entry.operation_id === operationId)
      if (own && own.command !== command) throw new Error('The saved settings change does not match its local operation. Preserve it and contact support.')
      if (!own && open.length) throw new Error('Resolve the earlier local operation with its original details before changing settings.')
      const result = /** @type {LocalBarSettingCommandResultExpectedView} */ (own
        ? await bridge.retryOperation(operationId)
        : await bridge.command({ command, operation_id: operationId, payload }))
      if (result?.outcome === 'committed_local') {
        storage.removeItem(storageKey)
        setNotice(`${definition.label} saved to the local Bar database.`)
        try {
          await access?.refreshEntitlement?.({ forceFresh: true })
          await load()
        } catch (refreshError) {
          setError(`${definition.label} was saved, but the refreshed local settings could not be verified. Use Refresh before relying on the displayed value. ${expectedThrownErrorView(refreshError)?.message || ''}`.trim())
        }
      } else if (result?.outcome === 'refused') {
        storage.removeItem(storageKey)
        throw new Error(result?.error?.message || `The local authority refused the ${definition.label.toLowerCase()} change.`)
      } else {
        throw Object.assign(new Error(`The ${definition.label.toLowerCase()} save is unresolved. Use Save again to retry the same local operation.`), { outcome: 'unknown', operationId })
      }
    } catch (caught) {
      setError(expectedThrownErrorView(caught)?.message || 'The local setting could not be saved.')
    } finally {
      setBusy('')
    }
  }

  const dispatchBusinessProfile = async (saved) => {
    const bridge = window.api?.barLocal
    if (!bridge?.getOpenIntents || !bridge?.retryOperation || !bridge?.command || !bridge?.clearControlRecovery) {
      throw new Error('The local profile command and protected recovery service are unavailable. No profile was changed.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. Keep the protected profile change and try again after recovery.')
    const own = open.find((entry) => entry?.operation_id === saved.operation_id)
    if (own && own.command !== saved.command) throw new Error('The saved profile change does not match its local operation. Preserve it and contact support.')
    if (open.some((entry) => entry?.operation_id !== saved.operation_id)) throw new Error('Resolve the earlier local operation with its original details before changing the business profile.')
    const result = /** @type {LocalBarSettingCommandResultExpectedView} */ (own
      ? await bridge.retryOperation(saved.operation_id)
      : await bridge.command({ command: saved.command, operation_id: saved.operation_id, payload: saved.payload }))
    if (result?.outcome === 'committed_local') {
      await bridge.clearControlRecovery({ key: saved.key, operation_id: saved.operation_id, expected_state: 'committed_local' })
      setProfilePending(null); setProfileReason(''); setProfileError('')
      setNotice('Business identity, contact details and logo were saved to the local Bar database.')
      await access?.refreshEntitlement?.({ forceFresh: true })
      await load()
      return
    }
    if (result?.outcome === 'refused') {
      await bridge.clearControlRecovery({ key: saved.key, operation_id: saved.operation_id, expected_state: 'terminal_refusal' })
      setProfilePending(null)
      throw new Error(result?.error?.message || 'The local authority refused the business profile change. No profile was changed.')
    }
    throw new Error(result?.error?.message || 'The business profile result is uncertain. Retry the same protected change; do not submit another profile update.')
  }

  const saveBusinessProfile = async (event) => {
    event.preventDefault()
    if (!canManage || !profileSnapshot || busy || profilePending) return
    const reason = profileReason.trim()
    const businessName = String(profileValues.business_name || '').trim()
    const currency = String(profileValues.currency || '').trim().toUpperCase()
    const timezone = String(profileValues.timezone || '').trim()
    const profile = Object.fromEntries(LOCAL_BUSINESS_PROFILE_FIELDS.map(({ key }) => [key, String(profileValues[key] || '').trim()]))
    if (Object.hasOwn(profileSnapshot.profile, 'logo_data_url') || profileValues.logo_data_url) {
      profile.logo_data_url = String(profileValues.logo_data_url || '')
    }
    if (!businessName || businessName.length > 200) { setProfileError('Business name must contain 1–200 characters.'); return }
    if (!/^[A-Z]{3}$/.test(currency)) { setProfileError('Currency must be a three-letter uppercase code such as BWP.'); return }
    if (!timezone || timezone.length > 80) { setProfileError('Enter a valid IANA time-zone name, for example Africa/Gaborone.'); return }
    const tooLong = LOCAL_BUSINESS_PROFILE_FIELDS.find(({ key, max }) => profile[key].length > max)
    if (tooLong) { setProfileError(`${tooLong.label} must be no more than ${tooLong.max} characters.`); return }
    if (reason.length < 8 || reason.length > 500) { setProfileError('Give a reason of 8–500 characters for this profile change.'); return }
    const key = `business.profile.update:${businessId}:${actorId}`
    setBusy('business.profile'); setProfileError(''); setError('')
    try {
      const bridge = window.api?.barLocal
      if (!bridge?.getControlRecovery || !bridge?.setControlRecovery || !bridge?.getOpenIntents) {
        throw new Error('Protected profile recovery is unavailable. No business profile was changed.')
      }
      const existing = await bridge.getControlRecovery(key)
      if (existing != null) throw new Error('A saved business profile change needs recovery first. Use Retry saved profile change; do not overwrite its exact values.')
      const open = await bridge.getOpenIntents()
      if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No business profile was changed.')
      if (open.length) throw new Error('Resolve the earlier local operation with its original details before changing the business profile.')
      const operationId = crypto.randomUUID()
      const payload = { business_name: businessName, currency, timezone, profile,
        expected_version: profileSnapshot.version, reason }
      const saved = /** @type {LocalBarProfileRecoveryExpectedView} */ ({ key, command: 'business.profile.update', operation_id: operationId, payload })
      await bridge.setControlRecovery({ key, record: { kind: 'operation', operation_id: operationId,
        command: saved.command, payload: saved.payload } })
      setProfilePending(saved)
      await dispatchBusinessProfile(saved)
    } catch (caught) {
      setProfileError(expectedThrownErrorView(caught)?.message || 'The local business profile could not be saved.')
      if (!profilePending) {
        try {
          const saved = await window.api?.barLocal?.getControlRecovery?.(key)
          if (saved?.kind === 'operation' && saved.command === 'business.profile.update' && LOCAL_SETTING_UUID.test(String(saved.operation_id || ''))) {
            setProfilePending(/** @type {LocalBarProfileRecoveryExpectedView} */ ({ ...saved, key }))
          }
        } catch { /* the protected recovery record is left untouched */ }
      }
    } finally { setBusy('') }
  }

  const retryBusinessProfile = async () => {
    if (!profilePending || busy) return
    setBusy('business.profile'); setProfileError('')
    try { await dispatchBusinessProfile(profilePending) }
    catch (caught) { setProfileError(expectedThrownErrorView(caught)?.message || 'The saved local profile change remains unresolved.') }
    finally { setBusy('') }
  }

  const rawLocalFeatures = snapshot?.authority?.entitlement_features
  const localFeaturesVerified = access?.entitlement?.local_entitlement_status === 'verified'
  const localFeaturesAbsent = access?.entitlement?.local_entitlement_status === 'absent'
    && access?.entitlement?.local_entitlement_version === 0
  const localFeatures = Array.isArray(rawLocalFeatures)
    ? rawLocalFeatures.filter((feature) => typeof feature === 'string')
    : rawLocalFeatures && typeof rawLocalFeatures === 'object' && !Array.isArray(rawLocalFeatures)
      ? Object.entries(rawLocalFeatures).filter(([, enabled]) => enabled === true).map(([feature]) => feature)
      : []
  const cashModel = snapshot?.outlet?.cash_model
  const cashModelLabel = cashModel === 'shared_drawer' ? 'one shared drawer' : cashModel === 'personal_bank' ? 'separate staff cash-ups' : 'not verified'
  const profileChanged = Boolean(profileSnapshot && (
    profileValues.business_name !== profileSnapshot.name
    || profileValues.currency !== profileSnapshot.currency
    || profileValues.timezone !== profileSnapshot.timezone
    || LOCAL_BUSINESS_PROFILE_FIELDS.some(({ key }) => String(profileValues[key] || '') !== String(profileSnapshot.profile[key] || ''))
    || String(profileValues.logo_data_url || '') !== String(profileSnapshot.profile.logo_data_url || '')
  ))

  return <div className="p-5 md:p-8 space-y-5 local-bar-settings">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-bold uppercase tracking-widest text-slate-500">Manage · Local database</p><h1 className="mt-1 text-2xl font-bold text-slate-900">{activeTab === 'license' ? 'Subscription & Access' : 'Settings'}</h1><p className="mt-1 text-sm text-slate-600">{activeTab === 'license' ? 'View the package and add-on access reported by this local Bar authority.' : 'Manage operating preferences for this Bar. Changes are scoped to the selected local business and outlet, then audited.'}</p></div>
      <div className="flex gap-2"><button type="button" onClick={() => navigate('/hpos/system-health?tab=devices')} className="rounded-lg border px-3 py-2 text-sm">Devices & system health</button><button type="button" onClick={() => { void load(); if (activeTab === 'license') void loadGrantStatus(); else void loadReceiptEmailStatus() }} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"><RefreshCw size={15} />Refresh</button></div>
    </header>
    <nav className="local-settings-tabs" aria-label="Settings sections">
      <button type="button" aria-current={activeTab === 'general' ? 'page' : undefined} className={activeTab === 'general' ? 'is-active' : ''} onClick={() => selectTab('general')}><SettingsIcon size={15} />Operating settings</button>
      <button type="button" aria-current={activeTab === 'license' ? 'page' : undefined} className={activeTab === 'license' ? 'is-active' : ''} onClick={() => selectTab('license')}><CreditCard size={15} />Subscription & access</button>
    </nav>
    {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"><AlertTriangle className="mr-2 inline" size={16} />{error} <button type="button" className="ml-2 underline" onClick={() => void load()} disabled={loading}>Retry status read</button></div>}
    {notice && <div role="status" aria-live="polite" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"><CheckCircle2 className="mr-2 inline" size={16} />{notice}</div>}
    {loading ? <div className="rounded-xl border bg-white p-8 text-sm text-slate-500" role="status">Loading local Bar settings…</div> : !snapshot ? null : activeTab === 'license' ? <>
      <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950"><ShieldCheck className="mr-2 inline" size={16} />Local authority: {snapshot?.business?.name || settings?.business_name || 'Bar'} · access facts are read from the authenticated local authority. Hosted subscriptions are not queried or changed here.</div>
      <section className="rounded-xl border bg-white p-5" aria-label="Local subscription and access">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-semibold">Subscription & access</h2><p className="mt-1 text-sm text-slate-600">This page shows locally available access facts. It does not renew a subscription, change a plan or create an entitlement.</p></div><span className={`rounded-full px-3 py-1 text-xs font-semibold ${localFeaturesVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{localFeaturesVerified ? 'Signature-verified local access' : localFeaturesAbsent ? 'No local entitlement installed' : 'Access could not be verified'}</span></div>
        <div className="mt-4 grid gap-3 md:grid-cols-2"><div className="rounded-lg border border-slate-200 p-4"><small className="text-slate-500">Product</small><strong className="mt-1 block text-slate-900">Hospitality POS · Bar POS</strong></div><div className="rounded-lg border border-slate-200 p-4"><small className="text-slate-500">Subscription management</small><strong className="mt-1 block text-slate-900">{localFeaturesVerified ? 'Changes require an authorized local entitlement update.' : localFeaturesAbsent ? 'No local entitlement is installed. Add-on workspaces remain locked.' : 'Unavailable while local access status cannot be confirmed.'}</strong></div></div>
        <h3 className="mt-5 text-sm font-semibold text-slate-800">Add-on access</h3>
        {!localFeaturesVerified && !localFeaturesAbsent ? <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">The local grant list is unavailable or lacks a verifiable signature. Refresh after the local authority read succeeds. No add-ons are unlocked or removed by this page.</p>
          : localFeaturesAbsent ? <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">This local authority has entitlement version 0 and no installed add-on grants. Add-on workspaces stay locked until an authorized signed entitlement is verified and installed.</p>
          : localFeatures.length === 0 ? <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">No add-on grants are recorded for this local authority.</p>
            : <div className="mt-2 flex flex-wrap gap-2">{localFeatures.map((key) => <span key={key} className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">{key.replaceAll('_', ' ')} · enabled</span>)}</div>}
        <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-sm font-semibold text-slate-900">Import a signed add-on grant</h3><p className="mt-1 max-w-3xl text-sm text-slate-600">The local Bar verifies the signature, business, version, expiry and allowed features before installing a grant. This does not change the plan or contact a hosted service.</p></div>{grantStatusLoading && <span className="text-xs text-slate-500" role="status">Checking local grant support…</span>}</div>
          {grantStatusError && <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{grantStatusError} <button type="button" className="ml-2 font-semibold underline" onClick={() => void loadGrantStatus()} disabled={grantStatusLoading || grantBusy}>Retry status</button></div>}
          {grantStatus && grantStatus.activation_available === false && <p role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{typeof grantStatus.message === 'string' ? grantStatus.message : 'Signed grant import is unavailable on this local Bar service.'}</p>}
          {grantOutcome && <p role={grantOutcome.tone === 'error' ? 'alert' : 'status'} className={`mt-3 rounded-lg border p-3 text-sm ${grantOutcome.tone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : grantOutcome.tone === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>{grantOutcome.message}</p>}
          {!isLocalOwner ? <p className="mt-3 text-sm text-slate-600">Only the verified, signed-in local Bar owner can import an add-on grant. The current role could not be verified as owner.</p>
            : !canManage ? <p className="mt-3 text-sm text-amber-900">Your local Bar role does not have the required settings permission to import a grant.</p>
              : <button type="button" className="mt-3 inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" onClick={() => void importSignedLocalGrant()} disabled={grantBusy || grantStatusLoading || loading || grantStatus?.activation_available !== true}><Upload size={15} />{grantBusy ? 'Verifying signed grant…' : grantStatus?.activation_available === true ? 'Choose signed grant file' : 'Import signed grant unavailable'}</button>}
        </div>
        <p className="mt-4 text-xs text-slate-500">To request a subscription or add-on change, open Manage. This screen will not send credentials or make a hosted request.</p><button type="button" className="mt-3 rounded-lg border px-3 py-2 text-sm font-semibold" onClick={() => navigate('/hpos/manage')}>Open Manage</button>
      </section>
    </> : <>
    <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950"><ShieldCheck className="mr-2 inline" size={16} />Local authority: {snapshot?.business?.name || settings?.business_name || 'Bar'} · {snapshot?.outlet?.name || settings?.outlet_name || 'Outlet'} · {snapshot?.business?.currency || settings?.currency || 'BWP'} · Cash handling: {cashModelLabel}. Changes stay in this local scope.</div>
      <nav className="flex flex-wrap gap-2" aria-label="Operating settings sections">
        {[
          ['local-business-profile', 'Business identity & contact'],
          ['local-operating-settings', 'Operating settings'],
           ['local-receipt-email', 'Receipt email'],
          ['local-addon-access', 'Add-on access'],
          ['local-settings-notes', 'Other settings & devices']
        ].map(([target, label]) => <button key={target} type="button" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600" onClick={() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{label}</button>)}
      </nav>
      <section id="local-business-profile" className="scroll-mt-4 rounded-xl border bg-white p-5" aria-label="Local business identity and contact details">
        <div><h2 className="text-lg font-semibold">Business identity & contact</h2><p className="mt-1 text-sm text-slate-600">These details are stored in this Bar’s local database. Saving updates the existing business profile and the name shown in the original app. A reason is recorded in the local audit journal.</p></div>
        {profileError && <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{profileError} <button type="button" className="ml-2 underline" onClick={() => void load()} disabled={loading}>Refresh profile</button></div>}
        {profilePending && <div role="alert" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><strong>A business profile change has an unresolved result.</strong><p className="mt-1">Retry the exact saved operation before editing these details. It keeps the original operation ID and values.</p><button type="button" className="mt-2 rounded-lg border border-amber-600 px-3 py-1.5 font-semibold disabled:opacity-50" onClick={() => void retryBusinessProfile()} disabled={busy !== ''}>{busy === 'business.profile' ? 'Checking saved change…' : 'Retry saved profile change'}</button></div>}
        {!profileSnapshot ? <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">The local business profile is unavailable until its authenticated read succeeds. No cloud profile was used.</p> : <form className="mt-4" onSubmit={(event) => void saveBusinessProfile(event)}>
          <div className="grid gap-4 md:grid-cols-2">
            {[
              { key: 'business_name', label: 'Business name', help: 'The verified local name shown in the app header and business chooser.', type: 'text', max: 200 },
              { key: 'currency', label: 'Currency', help: 'A three-letter currency code. The local authority refuses changes after sales, cash-ups, expenses or accounting entries exist.', type: 'text', max: 3 },
              { key: 'timezone', label: 'Business time zone', help: 'Use a valid IANA name such as Africa/Gaborone. Changing it is blocked while a Till shift or drawer period is open.', type: 'text', max: 80 }
            ].map((field) => <label key={field.key} className="block text-sm font-medium text-slate-800">{field.label}<span id={`business-profile-${field.key}-help`} className="mt-1 block text-xs font-normal leading-5 text-slate-600">{field.help}</span><input id={`business-profile-${field.key}`} aria-describedby={`business-profile-${field.key}-help`} className="mt-2 w-full rounded-md border px-3 py-2" type={field.type} maxLength={field.max} value={profileValues[field.key] || ''} disabled={!canManage || busy !== '' || Boolean(profilePending)} onChange={(event) => setProfileValues((current) => ({ ...current, [field.key]: event.target.value }))} /></label>)}
            {LOCAL_BUSINESS_PROFILE_FIELDS.map((field) => <label key={field.key} className="block text-sm font-medium text-slate-800">{field.label}<span id={`business-profile-${field.key}-help`} className="mt-1 block text-xs font-normal leading-5 text-slate-600">{field.help}</span><input id={`business-profile-${field.key}`} aria-describedby={`business-profile-${field.key}-help`} className="mt-2 w-full rounded-md border px-3 py-2" type={field.key === 'email' ? 'email' : 'text'} maxLength={field.max} value={profileValues[field.key] || ''} disabled={!canManage || busy !== '' || Boolean(profilePending)} onChange={(event) => setProfileValues((current) => ({ ...current, [field.key]: event.target.value }))} /></label>)}
          </div>
          <div className="mt-4 rounded-lg border border-slate-200 p-4"><label htmlFor="business-profile-logo" className="block text-sm font-medium text-slate-800">Business logo<span id="business-profile-logo-help" className="mt-1 block text-xs font-normal leading-5 text-slate-600">Choose a PNG up to 1 MiB and 1024 × 1024 pixels. It is normalized and saved in this Bar’s local database; the stored image is limited to 128 KiB. It appears in the existing receipt preview, PDF and Windows receipt output. Direct ESC/POS printing remains text-only.</span></label><div className="mt-3 flex flex-wrap items-center gap-3">{profileValues.logo_data_url ? <img src={profileValues.logo_data_url} alt="Local business logo preview" className="max-h-16 max-w-48 rounded border border-slate-200 object-contain" /> : <span className="text-sm text-slate-500">No local logo selected</span>}<input id="business-profile-logo" aria-describedby="business-profile-logo-help" className="min-w-0 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-2" type="file" accept="image/png" disabled={!canManage || busy !== '' || Boolean(profilePending)} onChange={(event) => { const input = event.currentTarget; const file = input.files?.[0]; input.value = ''; if (!file) return; setBusy('business.profile.logo'); setProfileError(''); void normalizeLocalBarLogoFile(file).then((logo_data_url) => setProfileValues((current) => ({ ...current, logo_data_url }))).catch((cause) => setProfileError(expectedThrownErrorView(cause)?.message || 'The local logo could not be prepared.')).finally(() => setBusy('')) }} />{profileValues.logo_data_url && <button type="button" className="rounded-md border px-3 py-2 text-sm disabled:opacity-50" disabled={!canManage || busy !== '' || Boolean(profilePending)} onClick={() => setProfileValues((current) => ({ ...current, logo_data_url: '' }))}>Remove logo</button>}</div></div>
          <label className="mt-4 block text-sm font-medium text-slate-800">Reason for this change<span id="business-profile-reason-help" className="mt-1 block text-xs font-normal leading-5 text-slate-600">This reason is stored with the local audit event. Enter 8–500 characters.</span><textarea id="business-profile-reason" aria-describedby="business-profile-reason-help" className="mt-2 min-h-20 w-full rounded-md border px-3 py-2" maxLength={500} value={profileReason} disabled={!canManage || busy !== '' || Boolean(profilePending)} onChange={(event) => setProfileReason(event.target.value)} /></label>
          {!canManage && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Your local Bar role can view this profile but cannot change it.</p>}
          <div className="mt-4 flex items-center justify-between gap-3"><small className="text-slate-500">Local profile version {profileSnapshot.version}</small><button type="submit" className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-2 text-white disabled:opacity-40" disabled={!canManage || busy !== '' || Boolean(profilePending) || !profileChanged || profileReason.trim().length < 8}><Save size={14}/>{busy === 'business.profile' ? 'Saving…' : 'Save business profile'}</button></div>
        </form>}
      </section>
      <section id="local-operating-settings" className="scroll-mt-4 rounded-xl border bg-white p-5"><h2 className="text-lg font-semibold">Bar operating settings</h2><p className="mt-1 text-sm text-slate-600">The local authority validates each value and records each change in its audit journal. The cash model can be changed here, but the local authority refuses while any shift is open, a drawer period is unfinished or awaiting review, or a cash-up is unreviewed. Unavailable controls stay disabled; nothing is written to cloud mode.</p>
        {!canManage && <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Your local Bar role can view settings but cannot change them.</p>}
        <div className="mt-4 grid gap-4 md:grid-cols-2">{LOCAL_BAR_SETTINGS.map((item) => {
          if (!canSeeSetting(item.key)) {
            const unavailableReason = item.key === 'cash_model'
              ? 'The authenticated outlet response did not contain a supported cash model and version. Cash handling is stored per outlet; an older business-wide value is not used as a fallback.'
              : item.key === 'receipt_footer'
                ? 'The authenticated settings response did not include this field. A blank footer is valid only when the service returns it explicitly, so no value is assumed.'
                : 'The authenticated local settings response did not include a valid value and version, so no value is assumed.'
            return <div key={item.key} className="rounded-lg border border-dashed border-amber-300 bg-amber-50 p-4 text-sm" role="status"><strong className="text-amber-950">{item.label}: unavailable</strong><p className="mt-1 text-xs leading-5 text-amber-900">{item.help}</p><p className="mt-2 text-amber-900">{unavailableReason} This is unavailable, not disabled. Refresh; if it remains missing, the local service setup or migrations need review. No setting can be changed here until its authenticated value is available.</p></div>
          }
          const value = values[item.key]
          const current = currentSetting(item.key)
          const helpId = `local-setting-${item.key}-help`
          return <div key={item.key} className="rounded-lg border border-slate-200 p-4 text-sm font-medium text-slate-800"><label htmlFor={`local-setting-${item.key}`}>{item.label}</label><p id={helpId} className="mt-1 text-xs font-normal leading-5 text-slate-600">{item.help}</p><div className="mt-2 flex gap-2">
            {item.kind === 'select' ? <select id={`local-setting-${item.key}`} aria-describedby={helpId} className="min-w-0 flex-1 rounded-md border px-3 py-2" value={String(value ?? '')} disabled={!canManage || busy === item.key} onChange={(event) => setValues((previous) => ({ ...previous, [item.key]: event.target.value }))}>{item.options.map(([option, label]) => <option key={option} value={option}>{label}</option>)}</select>
              : item.kind === 'boolean' ? <select id={`local-setting-${item.key}`} aria-describedby={helpId} className="min-w-0 flex-1 rounded-md border px-3 py-2" value={String(value)} disabled={!canManage || busy === item.key} onChange={(event) => setValues((previous) => ({ ...previous, [item.key]: event.target.value === 'true' }))}><option value="true">Enabled</option><option value="false">Disabled</option></select>
                : <input id={`local-setting-${item.key}`} aria-describedby={helpId} className="min-w-0 flex-1 rounded-md border px-3 py-2" type={item.kind === 'text' ? 'text' : 'number'} min="0" max={item.kind === 'percent' ? '100' : item.kind === 'decimal' ? '1' : undefined} step={item.kind === 'decimal' || item.kind === 'percent' ? '0.01' : undefined} maxLength={item.kind === 'text' ? (item.key === 'receipt_footer' ? 500 : 8) : undefined} value={String(value ?? '')} disabled={!canManage || busy === item.key} onChange={(event) => setValues((previous) => ({ ...previous, [item.key]: event.target.value }))} />}
            <button type="button" className="inline-flex shrink-0 items-center gap-2 rounded-md bg-slate-900 px-3 py-2 text-white disabled:opacity-40" disabled={!canManage || !current || busy !== '' || String(value) === String(item.kind === 'boolean' ? Boolean(current?.value) : current?.value)} onClick={() => void save(item.key)}><Save size={14} />{busy === item.key ? 'Saving…' : 'Save'}</button>
          </div><small className="mt-2 block text-slate-500">Local version {current?.version ?? 'unavailable'}</small></div>
        })}</div>
      </section>
      <section id="local-receipt-email" className="scroll-mt-4 rounded-xl border bg-white p-5" aria-label="Local Bar receipt email">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold text-slate-900">Receipt email</h2><p className="mt-1 text-sm text-slate-600">Optional SMTP settings are saved for this local Bar. Saving them sends no email; the original receipt screen uses the same local sender status.</p></div><span className={`rounded-full px-3 py-1 text-xs font-semibold ${receiptEmailStatus?.configured === true && receiptEmailStatus?.sender_configured === true ? 'bg-emerald-100 text-emerald-800' : receiptEmailStatus ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}`}>{receiptEmailLoading ? 'Checking…' : receiptEmailStatus?.configured === true && receiptEmailStatus?.sender_configured === true ? 'Configured; not tested' : receiptEmailStatus ? 'Not configured for receipts' : 'Status unavailable'}</span></div>
        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" role={receiptEmailError ? 'alert' : 'status'}>
          {receiptEmailLoading && !receiptEmailStatus ? 'Reading local SMTP status…' : receiptEmailStatus?.configured === true && receiptEmailStatus?.sender_configured === true
            ? `The receipt screen confirms an explicit sender: ${receiptEmailStatus.from}. SMTP connectivity and delivery have not been tested.`
            : receiptEmailStatus ? String(receiptEmailStatus.reason || 'Receipt email is not configured. Saved sales remain available for printing or another handover method.')
              : receiptEmailError || 'Local receipt email status could not be confirmed. Refresh before relying on email delivery.'}
          {receiptEmailError && receiptEmailStatus && <span className="mt-1 block text-rose-800">{receiptEmailError}</span>}
        </div>
        {receiptEmailNotice && <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{receiptEmailNotice}</p>}
        {canManageLocalEmail ? <>
          {receiptEmailConfigStatus?.status === 'unavailable' && <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{String(receiptEmailConfigStatus.reason || 'Local SMTP configuration cannot be verified. Refresh before editing.')}</p>}
          {receiptEmailConfigStatus?.status && receiptEmailConfigStatus.status !== 'unavailable' && <form className="mt-4" onSubmit={(event) => { event.preventDefault(); void saveLocalReceiptEmail() }}>
            <div className="grid gap-4 md:grid-cols-2">
              <label htmlFor="local-receipt-smtp-host" className="block text-sm font-medium text-slate-800">SMTP host<span id="local-receipt-smtp-host-help" className="mt-1 block text-xs font-normal text-slate-600">The mail server address supplied by your email provider.</span><input id="local-receipt-smtp-host" aria-describedby="local-receipt-smtp-host-help" className="mt-2 w-full rounded-md border px-3 py-2" type="text" autoComplete="off" maxLength={255} value={receiptEmailDraft.host} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('host', event.target.value)} /></label>
              <label htmlFor="local-receipt-smtp-port" className="block text-sm font-medium text-slate-800">SMTP port<span id="local-receipt-smtp-port-help" className="mt-1 block text-xs font-normal text-slate-600">Use the port your mail provider specifies.</span><input id="local-receipt-smtp-port" aria-describedby="local-receipt-smtp-port-help" className="mt-2 w-full rounded-md border px-3 py-2" type="number" min="1" max="65535" step="1" value={receiptEmailDraft.port} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('port', event.target.value)} /></label>
              <label htmlFor="local-receipt-smtp-user" className="block text-sm font-medium text-slate-800">SMTP user<span id="local-receipt-smtp-user-help" className="mt-1 block text-xs font-normal text-slate-600">The account used to authenticate with the mail server.</span><input id="local-receipt-smtp-user" aria-describedby="local-receipt-smtp-user-help" className="mt-2 w-full rounded-md border px-3 py-2" type="text" autoComplete="username" maxLength={254} value={receiptEmailDraft.user} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('user', event.target.value)} /></label>
              <label htmlFor="local-receipt-smtp-password" className="block text-sm font-medium text-slate-800">SMTP password<span id="local-receipt-smtp-password-help" className="mt-1 block text-xs font-normal text-slate-600">Write-only. It is never shown after saving. Leave blank to keep the saved password.</span><input id="local-receipt-smtp-password" aria-describedby="local-receipt-smtp-password-help" className="mt-2 w-full rounded-md border px-3 py-2" type="password" autoComplete="new-password" maxLength={1024} value={receiptEmailDraft.password} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('password', event.target.value)} /></label>
              <label htmlFor="local-receipt-smtp-from" className="block text-sm font-medium text-slate-800">From address<span id="local-receipt-smtp-from-help" className="mt-1 block text-xs font-normal text-slate-600">Receipt email needs an explicit sender address accepted by your provider.</span><input id="local-receipt-smtp-from" aria-describedby="local-receipt-smtp-from-help" className="mt-2 w-full rounded-md border px-3 py-2" type="email" autoComplete="email" maxLength={254} value={receiptEmailDraft.from} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('from', event.target.value)} /></label>
              <label htmlFor="local-receipt-smtp-reply-to" className="block text-sm font-medium text-slate-800">Reply-to address (optional)<span id="local-receipt-smtp-reply-to-help" className="mt-1 block text-xs font-normal text-slate-600">Where replies to emailed receipts should go.</span><input id="local-receipt-smtp-reply-to" aria-describedby="local-receipt-smtp-reply-to-help" className="mt-2 w-full rounded-md border px-3 py-2" type="email" autoComplete="email" maxLength={254} value={receiptEmailDraft.reply_to} disabled={receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'} onChange={(event) => setReceiptEmailField('reply_to', event.target.value)} /></label>
            </div>
            {receiptEmailError && <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{receiptEmailError}</p>}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-slate-500">No test email is sent when you save. The receipt screen reports the saved sender status.</p><button type="submit" className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40" disabled={!receiptEmailChanged || receiptEmailLoading || receiptEmailSaving || receiptEmailConfigStatus.status === 'unavailable'}><Save size={14} />{receiptEmailSaving ? 'Saving SMTP settings…' : 'Save receipt email settings'}</button></div>
          </form>}
          {!receiptEmailConfigStatus && !receiptEmailLoading && <p className="mt-3 text-sm text-slate-600">Local SMTP configuration is being checked. Refresh before editing.</p>}
        </> : <p className="mt-3 text-sm text-slate-600">Only the signed-in local Bar owner with settings permission can change SMTP details. Contact email in Business identity remains contact information only.</p>}
      </section>
      <section id="local-addon-access" className="scroll-mt-4 rounded-xl border bg-white p-5"><h2 className="text-lg font-semibold">Local add-on status</h2><p className="mt-1 text-sm text-slate-600">Add-on access comes from a signature-verified local entitlement. This screen does not create or renew a license.</p>{!localFeaturesVerified && !localFeaturesAbsent ? <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Local add-on access could not be verified. Refresh before treating any grant as present or absent.</p> : localFeaturesAbsent ? <p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">No local entitlement is installed. The add-on workspaces remain locked.</p> : <div className="mt-3 flex flex-wrap gap-2">{['bar_stock_purchasing_pro', 'bar_accounting_workforce', 'bar_growth_multi_outlet'].map((key) => <span key={key} className={`rounded-full px-3 py-1 text-xs font-semibold ${localFeatures.includes(key) ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{key.replaceAll('_', ' ')} · {localFeatures.includes(key) ? 'enabled' : 'not granted locally'}</span>)}</div>}</section>
      <section id="local-settings-notes" className="scroll-mt-4 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"><b>Other Settings groups:</b><ul className="mt-2 list-disc space-y-1 pl-5"><li>Business name, currency, time zone, VAT identifier, address, contact details and a local PNG logo are editable above. VAT is stored as owner-supplied information; this screen does not verify registration or calculate statutory tax. The cloud Settings VAT on/off switch has no equivalent in the current local Bar contract; tax-inclusive pricing and the default rate are separate local controls, so they are not presented as that switch.</li><li>The fixed maximum discount percentage field is intentionally absent: the local policy allows discounts up to the item’s full menu value, with a different authorised manager required above the saved approval threshold. A discount cannot exceed the item value; this control does not determine tax treatment.</li><li>A business contact email is contact information only. Optional local SMTP is for receipt delivery; it does not enable the cloud quotation, booking or statement email workflows. Its sender status matches the original receipt screen, and saving SMTP details does not send a test email. Direct ESC/POS receipts do not print logos; the original receipt preview, PDF and Windows receipt output use the authenticated local profile logo.</li><li>The current outlet cash model is editable under Operating settings. Manage additional outlets and outlet reporting on the existing <button type="button" className="font-semibold underline" onClick={() => navigate('/multi-outlet-pos')}>Outlets page</button>, when that local add-on is authorized.</li><li>Printer, cash drawer, scanner, card machine and customer display preferences are on Devices & system health; physical hardware checks still require on-site qualification. Manage → Data &amp; backup opens local catalogue transfer and backup tools. Manage → System Health → Local Recovery shows recovery status and advanced controls.</li><li>Subscription & access shows verified local grants and owner-only signed grant import; hosted subscription changes are not available from a local Bar.</li></ul></section>
    </>}
  </div>
}

export default function Settings() {
  const { settings } = useSettings()
  if (settings?.authority_mode === 'bar_local') return <LocalBarSettings />
  return <CloudSettings />
}

function CloudSettings() {
  const navigate = useNavigate()
  const UPDATE_SNOOZE_KEY = 'bb_update_snooze_until'
  const access = useAccess()
  const { settings: globalSettings, setSettings: setGlobalSettings } = useSettings()
  const propertyType = globalSettings?.property_type || globalSettings?.business_type || 'lodge'
  const restaurantMode = isRestaurantOnly(propertyType)
  const barOnlyMode = restaurantMode && isBarOnlyMode(globalSettings)
  const hotelMode = IS_HOTEL_PRODUCT
  const vocab = getUiVocabulary({ settings: globalSettings, propertyType, productId: BUILD_PRODUCT.id })
  const businessLabel = vocab.noun
  const businessLabelTitle = vocab.nounTitle
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || location.state?.activeTab || 'general')

  useEffect(() => {
    if (restaurantMode && activeTab === 'system') navigate('/hpos/system-health', { replace: true })
    if (activeTab === 'document-templates') {
      setActiveTab('general')
      setSearchParams({ tab: 'general' }, { replace: true })
    }
  }, [activeTab, navigate, restaurantMode, setSearchParams])

  // Keep System Health / tab deep-links working from HPOS More menu and banners.
  useEffect(() => {
    const nextTab = searchParams.get('tab') || location.state?.activeTab
    if (nextTab && nextTab !== activeTab) setActiveTab(nextTab)
  }, [searchParams, location.state?.activeTab])
  const [form, setForm] = useState(/** @type {SettingsFormView | null} */ (null))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveNotice, setSaveNotice] = useState(/** @type {SettingsSaveNotice|null} */ (null))
  const [logoPreview, setLogoPreview] = useState(/** @type {string|null} */ (null))
  const [heroPreview, setHeroPreview] = useState(/** @type {string|null} */ (null))
  const [bookingFaqText, setBookingFaqText] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const heroInputRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const savedFormSnapshotRef = useRef(/** @type {SettingsFormView | null} */ (null))
  const savedEmailSnapshotRef = useRef(/** @type {SettingsEmailConfigExpectedView|null} */ (null))
  const formRef = useRef(/** @type {SettingsFormView | null} */ (null))
  const [showUnsavedModal, setShowUnsavedModal] = useState(false)
  const [modalSaving, setModalSaving] = useState(false)
  const pendingNavRef = useRef(/** @type {(() => void)|null} */ (null))
  // App.jsx provides a ref with this shape; the context's default value is a placeholder object.
  const navGuard = /** @type {import('react').MutableRefObject<SettingsNavigationGuardView>|null} */ (useContext(UnsavedChangesContext))

  // Theme mode
  const [themeMode, setThemeMode] = useState(() => getStoredThemeMode())
  const [darkModeActive, setDarkModeActive] = useState(() => resolveThemeMode(getStoredThemeMode()))

  // App updates
  const [appVersion, setAppVersion] = useState('')
  const [updateStatus, setUpdateStatus] = useState(/** @type {'idle' | 'checking' | 'uptodate' | 'available' | 'error'} */ ('idle'))
  const [updateMessage, setUpdateMessage] = useState('')
  const [downloadProgress, setDownloadProgress] = useState(/** @type {import('../types/desktop-api.js').DesktopUpdateProgressReadView | null} */ (null))
  const [updateReady, setUpdateReady] = useState(false)
  const [updateMeta, setUpdateMeta] = useState(/** @type {SettingsUpdateMetaReadView | null} */ (null))
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false)
  const [updateSnoozedUntil, setUpdateSnoozedUntil] = useState('')
  const updateListenersAdded = useRef(false)
  const [emailConfig, setEmailConfig] = useState(/** @type {SettingsEmailConfigDraftView} */ ({
    provider: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,
    user: '',
    pass: '',
    from: '',
    reply_to: '',
    to: '',
    allow_insecure_tls: false,
    auto_send_quotations: true,
    auto_send_booking_invoice: true,
    auto_send_booking_confirmation: true,
    auto_send_booking_cancellation: true
  }))
  const [emailSaving, setEmailSaving] = useState(false)
  const [emailTesting, setEmailTesting] = useState(false)
  const [emailStatus, setEmailStatus] = useState(/** @type {SettingsEmailStatus|null} */ (null))
  const [emailTouched, setEmailTouched] = useState(false)

  /** @param {number} [bytes] @returns {string} */
  const formatBytes = (bytes = 0) => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  }

  const isFormDirty = useMemo(() => {
    if (!form || !savedFormSnapshotRef.current) return false
    return JSON.stringify(form) !== JSON.stringify(savedFormSnapshotRef.current)
  }, [form])

  const isEmailDirty = useMemo(() => {
    if (!savedEmailSnapshotRef.current) return false
    return JSON.stringify(emailConfig) !== JSON.stringify(savedEmailSnapshotRef.current)
  }, [emailConfig])

  const isDirty = isFormDirty || (emailTouched && isEmailDirty)
  const canManageGeneralSettings = canAccessCapability(access, 'settings.manage_general')

  useEffect(() => {
    formRef.current = form
  }, [form])

  useEffect(() => {
    if (!isDirty) return
    /** @param {BeforeUnloadEvent} e */
    const handler = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [isDirty])

  useEffect(() => {
    if (!navGuard) return
    navGuard.current = isDirty
      ? {
          isDirty: true,
          confirmLeave: (onProceed) => {
            pendingNavRef.current = onProceed
            setShowUnsavedModal(true)
          }
        }
      : { isDirty: false, confirmLeave: null }
    return () => {
      navGuard.current = { isDirty: false, confirmLeave: null }
    }
  }, [isDirty, navGuard])

  useEffect(() => {
    if (activeTab !== 'general') return
    window.api.updates.getVersion().then(setAppVersion).catch(() => {})
    try {
      const raw = window.localStorage.getItem(UPDATE_SNOOZE_KEY)
      const until = Number(raw)
      if (Number.isFinite(until) && until > Date.now()) {
        setUpdateSnoozedUntil(new Date(until).toLocaleString())
      } else {
        setUpdateSnoozedUntil('')
      }
    } catch {
      setUpdateSnoozedUntil('')
    }
  }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'general') return
    window.api.updates.getState()
      .then((info) => {
        if (!info) return
        if (['available', 'downloading', 'ready', 'error'].includes(info.phase)) {
          setUpdateMeta(info)
        }
        if (info.phase === 'downloading') {
          setUpdateStatus('available')
          setUpdateMessage(info.progress?.bytesPerSecond > 0 ? `Downloading at ${formatBytes(/** @type {import('../types/desktop-api.js').DesktopUpdateProgressReadView} */ (info.progress).bytesPerSecond)}/s` : 'Downloading update…')
          setDownloadProgress(info.progress || null)
        } else if (info.phase === 'ready') {
          setUpdateReady(true)
          setUpdateStatus('available')
          setUpdateMessage('Download complete. Restart to install.')
        } else if (info.phase === 'error') {
          setUpdateStatus('error')
          setUpdateMessage(info.error || 'Update failed.')
        }
      })
      .catch(() => {})
  }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'general') return
    let active = true
    window.api.email.getConfig()
      .then((result) => {
        // Email IPC returns an unvalidated config value; retain its existing display defaults.
        const config = /** @type {Partial<SettingsEmailConfigExpectedView>|null} */ (result)
        if (!active || !config) return
        const provider = inferEmailProvider(config.host)
        const preset = EMAIL_PROVIDER_PRESETS[provider] || EMAIL_PROVIDER_PRESETS.custom
        const initialConfig = {
          provider,
          host: config.host || preset.host,
          port: Number(config.port) || preset.port,
          user: config.user || '',
          pass: config.pass || '',
          from: config.from || '',
          reply_to: config.reply_to || '',
          to: config.to || '',
          allow_insecure_tls: config.allow_insecure_tls === true,
          auto_send_quotations: config.auto_send_quotations === true,
          auto_send_booking_invoice: config.auto_send_booking_invoice === true,
          auto_send_booking_confirmation: config.auto_send_booking_confirmation === true,
          auto_send_booking_cancellation: config.auto_send_booking_cancellation === true
        }
        setEmailConfig(initialConfig)
        if (!savedEmailSnapshotRef.current) {
          savedEmailSnapshotRef.current = JSON.parse(JSON.stringify(initialConfig))
        }
      })
      .catch(() => {})
    return () => { active = false }
  }, [activeTab])

  useEffect(() => {
    if (activeTab !== 'general' || updateListenersAdded.current) return
    updateListenersAdded.current = true
    const cleanupAvailable = window.api.updates.onAvailable((info) => {
      setUpdateMeta(info)
      setUpdateStatus('available')
      setUpdateMessage(`v${info.version} is available to download.`)
      setDownloadProgress(null)
      setUpdateReady(false)
    })
    const cleanupNotAvailable = window.api.updates.onNotAvailable(() => {
      setUpdateMeta(null)
      setUpdateStatus('uptodate')
      setUpdateMessage('You\'re running the latest version.')
      setDownloadProgress(null)
      setUpdateReady(false)
    })
    const cleanupProgress = window.api.updates.onProgress((p) => {
      setUpdateStatus('available')
      setDownloadProgress(p)
      setUpdateMeta((current) => ({ ...(current || {}), progress: p }))
      setUpdateMessage(p.bytesPerSecond > 0 ? `Downloading at ${formatBytes(p.bytesPerSecond)}/s` : 'Preparing download...')
    })
    const cleanupReady = window.api.updates.onReady((info) => {
      setUpdateMeta(info)
      setUpdateReady(true)
      setUpdateStatus('available')
      setUpdateMessage('Download complete. Restart to install.')
    })
    const cleanupError = window.api.updates.onError((info) => {
      setUpdateStatus('error')
      setUpdateMessage(info?.message || 'Update failed.')
      setUpdateReady(false)
    })

    return () => {
      updateListenersAdded.current = false
      cleanupAvailable?.()
      cleanupNotAvailable?.()
      cleanupProgress?.()
      cleanupReady?.()
      cleanupError?.()
    }
  }, [activeTab])

  const checkForUpdates = async () => {
    setUpdateStatus('checking')
    setUpdateMessage('')
    setDownloadProgress(null)
    setUpdateReady(false)
    try {
      const res = await window.api.updates.check()
      if (res.dev) {
        setUpdateStatus('uptodate')
        setUpdateMessage('Running in development mode — update checks disabled.')
      } else if (!res.success) {
        setUpdateStatus('error')
        setUpdateMessage(/** @type {string} */ (res.error || 'Could not reach update server.'))
      } else if (res.updateAvailable) {
        setUpdateMeta({
          version: res.latestVersion,
          releaseName: res.releaseName || '',
          releaseDate: res.releaseDate || '',
          releaseNotes: normalizeReleaseNotes(res.releaseNotes)
        })
        setUpdateStatus('available')
        setUpdateMessage(`v${res.latestVersion} is available to download.`)
      } else {
        setUpdateMeta(null)
        setUpdateStatus('uptodate')
        setUpdateMessage('You\'re running the latest version.')
      }
    } catch (e) {
      setUpdateStatus('error')
      setUpdateMessage(expectedThrownErrorView(e).message || 'Update check failed.')
    }
  }

  const downloadUpdate = async () => {
    setUpdateStatus('available')
    setUpdateMessage('Preparing download...')
    setDownloadProgress({ percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 })
    setUpdateReady(false)
    try {
      const res = await window.api.updates.download()
      if (!res?.success) {
        setUpdateStatus('error')
        setUpdateMessage(/** @type {string} */ (res?.error || 'Could not start the update download.'))
        setDownloadProgress(null)
      }
    } catch (error) {
      setUpdateStatus('error')
      setUpdateMessage(expectedThrownErrorView(error)?.message || 'Could not start the update download.')
      setDownloadProgress(null)
    }
  }

  const snoozeUpdate = () => {
    const until = Date.now() + 24 * 60 * 60 * 1000
    try {
      window.localStorage.setItem(UPDATE_SNOOZE_KEY, String(until))
    } catch {}
    setUpdateSnoozedUntil(new Date(until).toLocaleString())
  }

  useEffect(() => {
    setDarkModeActive(applyThemeMode(themeMode))
    if (themeMode !== 'system') return undefined
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!media) return undefined
    const handleSystemTheme = () => setDarkModeActive(applyThemeMode('system'))
    media.addEventListener?.('change', handleSystemTheme)
    return () => media.removeEventListener?.('change', handleSystemTheme)
  }, [themeMode])

  /** @param {Parameters<typeof saveThemeMode>[0]} mode */
  const setTheme = (mode) => {
    setThemeMode(mode)
    setDarkModeActive(saveThemeMode(mode))
  }

  // License & Billing
  const [licenseStatus, setLicenseStatus] = useState(/** @type {SettingsLicenseStatusExpectedView|null} */ (null))
  const [licenseKey, setLicenseKey] = useState('')
  const [activating, setActivating] = useState(false)
  const [activateMsg, setActivateMsg] = useState(/** @type {SettingsActivationMessage|null} */ (null))
  const [lodgeIdCopied, setLodgeIdCopied] = useState(false)
  const [slugCopied, setSlugCopied] = useState(false)

  // Auto-generate slug from lodge name (only when slug is blank)
  /** @param {string|null|undefined} name @returns {string} */
  const toSlug = (name) =>
    (name || '').toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-')
      .replace(/-+/g, '-').replace(/^-+|-+$/g, '').substring(0, 50)

  /** @param {unknown} items @returns {string} */
  const faqToText = (items) => {
    if (!Array.isArray(items) || items.length === 0) return ''
    return items
      .map((/** @type {{question?: unknown, answer?: unknown}|null} */ item) => `${item?.question || ''} | ${item?.answer || ''}`.trim())
      .filter((line) => line !== '|' && line !== '')
      .join('\n')
  }

  /** @param {unknown} value @returns {Array<{question: string, answer: string}>} */
  const textToFaq = (value) => {
    return String(value || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [question, ...rest] = line.split('|')
        return {
          question: (question || '').trim(),
          answer: rest.join('|').trim()
        }
      })
      .filter((item) => item.question && item.answer)
  }

  const normalizedPlan = normalizePlanName(licenseStatus?.plan || licenseStatus?.subscription_plan)
  const onlinePlanOk = licenseStatus?.effective_features?.online_booking === true || normalizedPlan === 'Pro'
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [upgradeMsg, setUpgradeMsg] = useState('')
  const [upgradeSending, setUpgradeSending] = useState(false)
  const [upgradeSent, setUpgradeSent] = useState(false)
  const [invoices, setInvoices] = useState(/** @type {SettingsCommercialInvoiceEnvelopeExpectedView | []} */ ([]))
  const [generalDataLoaded, setGeneralDataLoaded] = useState(false)
  const [licenseDataLoaded, setLicenseDataLoaded] = useState(false)

  /** @param {string|null|undefined} lodgeId @param {{forceFresh?: boolean}} [options] @returns {Promise<SettingsLicenseStatusExpectedView|null>} */
  const refreshLicenseStatus = (lodgeId, { forceFresh = false } = {}) => {
    if (lodgeId && window.api?.trial) {
      return window.api.trial.getStatus(lodgeId, { forceFresh: forceFresh === true }).then((status) => {
        // Trial IPC returns an unvalidated dynamic value; this is its expected display view.
        const statusView = /** @type {SettingsLicenseStatusExpectedView} */ (status)
        setLicenseStatus(statusView)
        return statusView
      }).catch(() => null)
    }
    return Promise.resolve(null)
  }

  useEffect(() => {
    if (!globalSettings?.lodge_id || licenseDataLoaded) return
    refreshLicenseStatus(globalSettings?.lodge_id)
    setLicenseDataLoaded(true)
  }, [globalSettings?.lodge_id, licenseDataLoaded])

  useEffect(() => {
    if (activeTab !== 'license') return
    if (licenseStatus?.status === 'licensed' && globalSettings?.lodge_id && window.api?.trial?.getInvoices) {
      window.api.trial.getInvoices(globalSettings.lodge_id).then((result) =>
        setInvoices(/** @type {SettingsCommercialInvoiceEnvelopeExpectedView} */ (result))
      ).catch(() => {})
    }
  }, [activeTab, licenseStatus?.status, globalSettings?.lodge_id])

  useEffect(() => {
    if (activeTab !== 'general' || generalDataLoaded) return
    setGeneralDataLoaded(true)
  }, [activeTab, generalDataLoaded])

  const handleActivate = async () => {
    setActivateMsg(null)
    setActivating(true)
    try {
      const lodgeId = globalSettings?.lodge_id
      const res = /** @type {{success?: boolean, plan?: string, error?: string}} */ (await window.api.trial.activateKey(/** @type {string} */ (lodgeId), licenseKey))
      if (res?.success) {
        setActivateMsg({ type: 'success', text: `License activated! Plan: ${res.plan || 'Starter'}` })
        setLicenseKey('')
        const nextStatus = await access?.refreshEntitlement?.({ forceFresh: true })
        if (nextStatus) setLicenseStatus(nextStatus)
        else await refreshLicenseStatus(lodgeId, { forceFresh: true })
      } else {
        setActivateMsg({ type: 'error', text: res?.error || 'Activation failed.' })
      }
    } catch (e) {
      setActivateMsg({ type: 'error', text: expectedThrownErrorView(e).message || 'Activation failed.' })
    }
    setActivating(false)
  }

  const copyLodgeId = () => {
    navigator.clipboard.writeText(globalSettings?.lodge_id || '').then(() => {
      setLodgeIdCopied(true)
      setTimeout(() => setLodgeIdCopied(false), 2000)
    })
  }

  const handleUpgradeRequest = async () => {
    if (!upgradeMsg.trim()) return
    setUpgradeSending(true)
    try {
      await window.api.admin.createSupportTicket({
        lodge_id: globalSettings?.lodge_id || 'unknown',
        lodge_name: globalSettings?.lodge_name || form?.lodge_name || '',
        title: 'Upgrade Request',
        description: upgradeMsg.trim(),
        category: 'Upgrade Request',
        priority: 'High'
      })
      setUpgradeSent(true)
      setUpgradeMsg('')
      setTimeout(() => { setUpgradeSent(false); setUpgradeOpen(false) }, 3000)
    } catch {
      // silently fail — user can try again
    }
    setUpgradeSending(false)
  }

  useEffect(() => {
    if (globalSettings) {
      const s = normalizeSettingsForForm(globalSettings)
      // A global settings refresh can happen while this page is open. Never
      // replace a draft that the operator has already started editing.
      if (formRef.current && savedFormSnapshotRef.current && !settingsEqual(formRef.current, savedFormSnapshotRef.current)) {
        return
      }
      setForm(s)
      savedFormSnapshotRef.current = cloneSettings(s)
      setLogoPreview(s?.logo || null)
      setHeroPreview(s?.hero_image || null)
      setBookingFaqText(faqToText(s?.booking_faq))
      return
    }

    window.api.settings.get().then((sn) => {
      // Settings IPC returns a server/cache row without runtime schema validation.
      const expectedSettings = /** @type {SettingsRowView|null} */ (sn)
      const s = normalizeSettingsForForm(expectedSettings)
      if (formRef.current && savedFormSnapshotRef.current && !settingsEqual(formRef.current, savedFormSnapshotRef.current)) {
        return
      }
      setForm(s)
      savedFormSnapshotRef.current = cloneSettings(s)
      setLogoPreview(s?.logo || null)
      setHeroPreview(s?.hero_image || null)
      setBookingFaqText(faqToText(s?.booking_faq))
    })
  }, [globalSettings])

  /** @param {SettingsRowView|SettingsFormView|null} settings @returns {SettingsFormView|null} */
  const normalizeSettingsForForm = (settings) => {
    if (!settings) return settings
    const normalized = {
      ...PUBLIC_OFFER_DEFAULTS,
      ...settings
    }
    if (!settings.slug && settings.lodge_name) {
      return { ...normalized, slug: settings.lodge_name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }
    }
    return normalized
  }

  /** @param {SettingsFormView|SettingsRowView} settings */
  const applySavedSettings = (settings) => {
    const savedSettings = normalizeSettingsForForm(settings)
    setGlobalSettings(savedSettings)
    setForm(JSON.parse(JSON.stringify(savedSettings)))
    savedFormSnapshotRef.current = JSON.parse(JSON.stringify(savedSettings))
    setLogoPreview(savedSettings?.logo || null)
    setHeroPreview(savedSettings?.hero_image || null)
    setBookingFaqText(faqToText(savedSettings?.booking_faq))
  }

  // After a property-type commit (or a recovered stored outcome), refresh the
  // canonical settings, entitlement/access snapshot and derived profile so no
  // surface keeps a stale classification. A failed refresh never implies the
  // database change failed — the outcome panel stays visible for recovery.
  const refreshAfterPropertyTransition = async () => {
    try {
      const fresh = await window.api.settings.get()
      if (fresh) applySavedSettings(/** @type {SettingsRowView} */ (fresh))
    } catch {
      // Keep the committed outcome visible; the operator can reload Settings.
    }
    try {
      await access?.refreshEntitlement?.({ forceFresh: true })
    } catch {
      // Entitlement refresh is best-effort here; access re-resolves on next load.
    }
  }

  const discardChanges = () => {
    const savedSettings = savedFormSnapshotRef.current
      ? JSON.parse(JSON.stringify(savedFormSnapshotRef.current))
      : null
    if (savedSettings) {
      setForm(savedSettings)
      setGlobalSettings(savedSettings)
      setLogoPreview(savedSettings?.logo || null)
      setHeroPreview(savedSettings?.hero_image || null)
      setBookingFaqText(faqToText(savedSettings?.booking_faq))
    }
    if (savedEmailSnapshotRef.current) {
      setEmailConfig(JSON.parse(JSON.stringify(savedEmailSnapshotRef.current)))
    }
    setEmailTouched(false)
    setSaveError('')
    setSaveNotice(null)
  }

  /** @param {string} field @param {unknown} value */
  const set = (field, value) => {
    setSaveNotice(null)
    setSaveError('')
    setForm((f) => ({ ...f, [field]: value }))
  }

  const tillOperatorPolicy = getTillOperatorPolicy(form || globalSettings || {})
  /** @param {string} field @param {unknown} value */
  const setTillOperatorPolicy = (field, value) => {
    setSaveNotice(null)
    setSaveError('')
    setForm((current) => ({
      ...current,
      operating_profile: {
        ...(current?.operating_profile || {}),
        till_operator_policy: {
          ...(current?.operating_profile?.till_operator_policy || {}),
          [field]: value
        }
      }
    }))
  }

  const toggleAssistant = () => {
    const nextEnabled = form?.assistant_enabled !== true
    set('assistant_enabled', nextEnabled)
  }

  // ── Logo handling ──────────────────────────────────────────────────────────

  /** @param {File|undefined} file @param {(base64: string) => void} onDone @param {{max?: number, minWidth?: number, minHeight?: number, label?: string}} [options] */
  const processImageFile = (file, onDone, { max = 400, minWidth = 1, minHeight = 1, label = 'Image' } = {}) => {
    if (!file || !file.type.startsWith('image/')) return

    const reader = new FileReader()
    reader.onload = (e) => {
      const img = new window.Image()
      img.onload = () => {
        if (img.width < minWidth || img.height < minHeight) {
          window.alert(`${label} is too small. Minimum size is ${minWidth}x${minHeight}px. Your image is ${img.width}x${img.height}px.`)
          return
        }
        const canvas = document.createElement('canvas')
        const ratio = Math.min(max / img.width, max / img.height, 1)
        canvas.width = img.width * ratio
        canvas.height = img.height * ratio
        // Keep the existing null failure behavior if the browser cannot create a 2D context.
        const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'))
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const base64 = canvas.toDataURL('image/png')
        onDone(base64)
      }
        img.src = /** @type {string} */ (e.target.result)
    }
    reader.readAsDataURL(file)
  }

  /** @param {import('react').ChangeEvent<HTMLInputElement>} e */
  const handleFileChange = (e) => {
    processImageFile(e.target.files[0], (base64) => {
      setSaveNotice(null)
      setSaveError('')
      setLogoPreview(base64)
      setForm((f) => ({ ...f, logo: base64 }))
    }, { max: 400, minWidth: 128, minHeight: 128, label: 'Logo' })
  }

  /** @param {import('react').ChangeEvent<HTMLInputElement>} e */
  const handleHeroFileChange = (e) => {
    processImageFile(e.target.files[0], (base64) => {
      setSaveNotice(null)
      setSaveError('')
      setHeroPreview(base64)
      setForm((f) => ({ ...f, hero_image: base64 }))
    }, { max: 1400, minWidth: 800, minHeight: 400, label: 'Hero image' })
  }

  /** @param {import('react').DragEvent<HTMLDivElement>} e */
  const handleDrop = (e) => {
    e.preventDefault()
    setDragOver(false)
    processImageFile(e.dataTransfer.files[0], (base64) => {
      setSaveNotice(null)
      setSaveError('')
      setLogoPreview(base64)
      setForm((f) => ({ ...f, logo: base64 }))
    }, { max: 400, minWidth: 128, minHeight: 128, label: 'Logo' })
  }

  const removeLogo = () => {
    setSaveNotice(null)
    setSaveError('')
    setLogoPreview(null)
    setForm((f) => ({ ...f, logo: '' }))
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const removeHeroImage = () => {
    setSaveNotice(null)
    setSaveError('')
    setHeroPreview(null)
    setForm((f) => ({ ...f, hero_image: '' }))
    if (heroInputRef.current) heroInputRef.current.value = ''
  }

  /** @param {SettingsFormView|null} draft @returns {string} */
  const validateSettingsForm = (draft) => {
    if (!draft?.lodge_name?.trim()) return `Enter your ${businessLabel.toLowerCase()} name before saving.`
    return ''
  }

  /** @param {SettingsFormView} draft @returns {SettingsFormView} */
  const buildSettingsSavePayload = (draft) => {
    const propertyType = normalizePropertyType(draft?.property_type || draft?.business_type || 'lodge')
    // This local editor view matches the settings row supplied by the app context; it does not validate IPC/cache data.
    const globalSettingsView = /** @type {SettingsFormView|null} */ (globalSettings)
    const existingProfile = draft?.operating_profile || globalSettingsView?.operating_profile || {}
    return {
      ...draft,
      property_type: propertyType,
      business_type: propertyTypeToBusinessType(propertyType),
      operating_profile: buildOperatingProfile(
        propertyType,
        draft?.subscription_plan || globalSettings?.subscription_plan || 'Starter',
        draft?.enterprise_addons || globalSettingsView?.enterprise_addons || [],
        {
          hospitalityMode: existingProfile.hospitality_mode || draft?.hospitality_mode || null,
          campsitesEnabled: existingProfile?.campsite_profile?.enabled === true,
          roomsOrUnits: existingProfile?.accommodation_mix?.rooms_or_units !== false,
          wholeProperty: existingProfile?.accommodation_mix?.whole_property_exclusive_use === true,
          tillOperatorPolicy: existingProfile?.till_operator_policy || {
            mode: TILL_OPERATOR_MODES.STRICT,
            inactivity_minutes: DEFAULT_TILL_OPERATOR_INACTIVITY_MINUTES
          }
        }
      )
    }
  }

  /** @param {SettingsFormView} serverSettings @param {SettingsFormView} savedDraft @param {SettingsFormView|null} latestDraft @returns {SettingsFormView} */
  const preserveDraftChanges = (serverSettings, savedDraft, latestDraft) => {
    const merged = { ...serverSettings }
    Object.keys(latestDraft || {}).forEach((field) => {
      // Object.keys is taken from the SettingsFormView object being merged.
      const key = /** @type {keyof SettingsFormView} */ (field)
      if (!settingsEqual(latestDraft?.[key], savedDraft?.[key])) merged[key] = latestDraft?.[key]
    })
    return merged
  }

  /** @param {{meta?: {persistence?: unknown, online?: unknown, pending?: unknown, skippedColumns?: unknown, warnings?: unknown}}} res @param {boolean} draftChangedDuringSave @returns {SettingsSaveNotice} */
  const getSaveNotice = (res, draftChangedDuringSave) => {
    const meta = res?.meta || {}
    const skippedColumns = Array.isArray(meta.skippedColumns) ? meta.skippedColumns : []
    const warnings = Array.isArray(meta.warnings) ? meta.warnings.filter(Boolean) : []
    if (meta.persistence === 'device_only' || meta.online === false) {
      return {
        tone: 'warning',
        message: 'Saved on this computer only. Reconnect to the internet and save again to sync these changes to the lodge.'
      }
    }
    if (skippedColumns.length > 0) {
      return {
        tone: 'warning',
        message: 'Saved online, but some optional settings are not available in the server schema. Ask an administrator to apply the current database migration, then save again.'
      }
    }
    if (warnings.length > 0) {
      return {
        tone: 'warning',
        message: `Settings saved online with a warning: ${warnings[0]}`
      }
    }
    if (draftChangedDuringSave) {
      return {
        tone: 'warning',
        message: 'The first changes were saved. You still have newer edits to save.'
      }
    }
    return { tone: 'success', message: 'Settings saved to this lodge.' }
  }

  /** @returns {Promise<SettingsSaveOutcome>} */
  const saveSettingsDraft = async () => {
    if (saving) return { success: false, error: 'A settings save is already in progress.' }
    if (!canManageGeneralSettings) {
      const error = 'You do not have permission to change general settings. Ask a lodge manager to save these changes.'
      setSaveNotice(null)
      setSaveError(error)
      return { success: false, error }
    }
    const validationError = validateSettingsForm(form)
    if (validationError) {
      setSaveNotice(null)
      setSaveError(validationError)
      return { success: false, error: validationError }
    }
    if (!isFormDirty) {
      const notice = { tone: 'info', message: 'There are no general settings changes to save.' }
      setSaveError('')
      setSaveNotice(notice)
      return { success: true, noop: true }
    }

    const draftAtSave = cloneSettings(/** @type {SettingsFormView} */ (form))
    const savePayload = buildSettingsSavePayload(draftAtSave)
    setSaving(true)
    setSaveNotice(null)
    setSaveError('')
    try {
      const res = await withSettingsSaveTimeout(
        window.api.settings.save(savePayload),
        SETTINGS_SAVE_TIMEOUT_MS
      )
      // The main handler forwards the caught error's message without runtime validation.
      if (!res?.success) throw new Error(/** @type {string} */ (res?.error || 'Settings could not be saved right now.'))

      const latestDraft = formRef.current
      const draftChangedDuringSave = !settingsEqual(latestDraft, draftAtSave)
      // The main settings handler returns the saved settings row; this expected view is not runtime validation.
      const serverSettings = normalizeSettingsForForm(/** @type {SettingsFormView} */ (res.data || savePayload))
      const meta = res?.meta || {}
      const skippedColumns = Array.isArray(meta.skippedColumns) ? meta.skippedColumns : []
      const retryablePending = meta.persistence === 'device_only' || meta.pending === true || skippedColumns.length > 0
      const previousServerSettings = /** @type {SettingsFormView} */ (cloneSettings(savedFormSnapshotRef.current || globalSettings || {}))
      if (retryablePending) {
        // Offline and partial-schema saves must remain retryable. Keep the
        // server snapshot authoritative and leave the draft dirty so Save
        // remains available after reconnecting or applying the migration.
        const retrySnapshot = meta.persistence === 'device_only'
          ? previousServerSettings
          : { ...serverSettings, ...Object.fromEntries(skippedColumns.map((field) => [field, previousServerSettings?.[field]])) }
        const retryDraft = draftChangedDuringSave
          ? preserveDraftChanges(retrySnapshot, draftAtSave, latestDraft)
          : (latestDraft || draftAtSave)
        // Keep the locally saved draft effective for this session, while the
        // separate snapshot below preserves which values still need a server
        // retry.
        setGlobalSettings(retryDraft)
        setForm(retryDraft)
        savedFormSnapshotRef.current = cloneSettings(retrySnapshot)
        setLogoPreview(retryDraft?.logo || null)
        setHeroPreview(retryDraft?.hero_image || null)
        setBookingFaqText(faqToText(retryDraft?.booking_faq))
      } else if (!draftChangedDuringSave) {
        applySavedSettings(serverSettings)
      } else {
        // Reconcile the server result without clobbering edits made while the
        // request was in flight. The saved snapshot remains server-authoritative,
        // so the newer edits stay visibly dirty and must be saved separately.
        const savedSnapshot = cloneSettings(serverSettings)
        const mergedDraft = preserveDraftChanges(savedSnapshot, draftAtSave, latestDraft)
        setGlobalSettings(savedSnapshot)
        setForm(mergedDraft)
        savedFormSnapshotRef.current = savedSnapshot
        setLogoPreview(mergedDraft?.logo || null)
        setHeroPreview(mergedDraft?.hero_image || null)
        setBookingFaqText(faqToText(mergedDraft?.booking_faq))
      }
      setSaveNotice(getSaveNotice(res, draftChangedDuringSave))
      return { ...res, draftChangedDuringSave, retryablePending }
    } catch (err) {
      console.error(err)
      // IPC and timeout failures are expected to carry the existing Error message shape.
      const message = (/** @type {{ message: string }} */ (err))?.message || 'Settings could not be saved right now.'
      setSaveError(message)
      return { success: false, error: message }
    } finally {
      setSaving(false)
    }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>|import('react').MouseEvent<HTMLButtonElement>} [e] */
  const handleSave = async (e) => {
    e?.preventDefault?.()
    return saveSettingsDraft()
  }

  /** @template {keyof SettingsEmailConfigDraftView} K @param {K} field @param {SettingsEmailConfigDraftView[K]} value */
  const setEmailField = (field, value) => {
    setEmailTouched(true)
    setEmailConfig((current) => ({ ...current, [field]: value }))
  }

  /** @param {EmailProvider} provider */
  const applyEmailProvider = (provider) => {
    const preset = EMAIL_PROVIDER_PRESETS[provider] || EMAIL_PROVIDER_PRESETS.custom
    setEmailTouched(true)
    setEmailConfig((current) => ({
      ...current,
      provider,
      host: preset.host,
      port: preset.port,
      allow_insecure_tls: preset.allow_insecure_tls
    }))
    setEmailStatus(null)
  }

  const saveEmailSetup = async () => {
    setEmailSaving(true)
    setEmailStatus(null)
    try {
      const fromValue = emailConfig.from?.trim()
        || (form?.lodge_name?.trim() && emailConfig.user?.trim()
          ? `"${form.lodge_name.trim()}" <${emailConfig.user.trim()}>`
          : '')
      const result = /** @type {{success?: boolean, error?: string, message?: string}} */ (await window.api.email.saveConfig({
        ...emailConfig,
        from: fromValue
      }))
      if (result?.success) {
        setEmailStatus({ ok: true, msg: `Email setup saved. Automatic ${restaurantMode ? 'customer' : 'guest'} emails can now use these details.` })
        const nextConfig = { ...emailConfig, from: fromValue || emailConfig.from }
        setEmailConfig(nextConfig)
        savedEmailSnapshotRef.current = JSON.parse(JSON.stringify(nextConfig))
        setEmailTouched(false)
      } else {
        setEmailStatus({ ok: false, msg: result?.error || 'Could not save email setup right now.' })
      }
    } catch (error) {
      setEmailStatus({ ok: false, msg: expectedThrownErrorView(error)?.message || 'Could not save email setup right now.' })
    }
    setEmailSaving(false)
  }

  const testEmailSetup = async () => {
    setEmailTesting(true)
    setEmailStatus(null)
    try {
      const fromValue = emailConfig.from?.trim()
        || (form?.lodge_name?.trim() && emailConfig.user?.trim()
          ? `"${form.lodge_name.trim()}" <${emailConfig.user.trim()}>`
          : '')
      const result = /** @type {{success?: boolean, error?: string, message?: string}} */ (await window.api.email.test({
        ...emailConfig,
        from: fromValue
      }))
      if (result?.success) {
        setEmailStatus({ ok: true, msg: `Test email sent to ${emailConfig.to || 'your test inbox'}.` })
      } else {
        setEmailStatus({ ok: false, msg: result?.error || 'Test email failed.' })
      }
    } catch (error) {
      setEmailStatus({ ok: false, msg: expectedThrownErrorView(error)?.message || 'Test email failed.' })
    }
    setEmailTesting(false)
  }

  // Outlet setup hooks live ABOVE the `if (!form)` early return by design:
  // hooks must run unconditionally on every render. Declaring useState /
  // useEffect below that return changes the hook count once the form loads
  // and React throws "Rendered more hooks than during the previous render",
  // landing Settings on the recovery screen (crashed opening ?tab=outlets
  // from Cash & close). Do not move these back down.
  const [outletSetupOutlets, setOutletSetupOutlets] = useState(/** @type {SettingsOutletExpectedView[]} */ ([]))
  const [outletSetupOutletId, setOutletSetupOutletId] = useState('')
  const [outletSetupChoice, setOutletSetupChoice] = useState('shared_drawer')
  const [outletSetupBusy, setOutletSetupBusy] = useState(false)
  const [outletSetupError, setOutletSetupError] = useState('')
  const [outletSetupNotice, setOutletSetupNotice] = useState('')
  const loadOutletSetup = async () => {
    try {
      const rows = await window.api?.outlets?.getAll?.()
      // The existing outlet IPC returns outlet records; this view does not validate the response.
      const all = Array.isArray(rows) ? /** @type {SettingsOutletExpectedView[]} */ (rows) : []
      setOutletSetupOutlets(all)
      setOutletSetupOutletId((current) => (current && all.some((row) => row.id === current) ? current : all[0]?.id || ''))
    } catch {
      setOutletSetupOutlets([])
    }
  }
  useEffect(() => { if (activeTab === 'outlets') loadOutletSetup() }, [activeTab])
  useEffect(() => {
    const found = outletSetupOutlets.find((row) => row.id === outletSetupOutletId)
    setOutletSetupChoice(found?.cash_model === 'shared_drawer' ? 'shared_drawer' : 'personal_bank')
  }, [outletSetupOutlets, outletSetupOutletId])

  if (!form) return (
    <div className="p-6 flex items-center justify-center h-64 text-gray-400">
      Loading settings...
    </div>
  )

  // ── Helpers for License tab ────────────────────────────────────────────────

  /** @param {string|number|Date|null|undefined} d @returns {string} */
  const fmtDate = (d) => {
    if (!d) return '—'
    const date = new Date(d)
    if (isNaN(date.getTime())) return '—'
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  }

  /** @param {string|null|undefined} status */
  const paymentBadge = (status) => {
    if (!status) return null
    const map = /** @type {Record<string, {bg: string, label: string}>} */ ({
      active:    { bg: 'bg-green-100 text-green-700',  label: 'Active' },
      overdue:   { bg: 'bg-red-100 text-red-700',      label: 'Overdue' },
      free:      { bg: 'bg-gray-100 text-gray-600',    label: 'Free' },
      cancelled: { bg: 'bg-amber-100 text-amber-700',  label: 'Cancelled' },
    })
    const s = map[status] || { bg: 'bg-gray-100 text-gray-600', label: status }
    return <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${s.bg}`}>{s.label}</span>
  }

  const tabs = [
    { id: 'general', label: 'General', icon: <SettingsIcon size={14} /> },
    { id: 'outlets', label: 'Outlets', icon: <Store size={14} /> },
    { id: 'license', label: 'Subscription & Access', icon: <CreditCard size={14} /> },
    { id: 'system', label: 'System Health', icon: <ShieldCheck size={14} /> },
  ]
  // Outlet setup (moved from Cash & close): outlet picker + cash counting
  // switch. Base feature, no multi-outlet add-on needed. The server still
  // enforces admin-only + zero open activity; this surface only asks the
  // question and reports the authoritative answer. (Hooks live above the
  // `if (!form)` early return; only plain consts remain here.)
  const outletSetupRole = String(access?.role || '').toLowerCase()
  const canSwitchOutletCashModel = ['admin', 'super_admin'].includes(outletSetupRole)
  const switchOutletCashModel = async () => {
    const outlet = outletSetupOutlets.find((row) => row.id === outletSetupOutletId)
    if (!outlet || outletSetupBusy) return
    const current = outlet.cash_model === 'shared_drawer' ? 'shared_drawer' : 'personal_bank'
    const wanted = outletSetupChoice === 'shared_drawer' ? 'one shared drawer' : 'separate pouches'
    if (current === outletSetupChoice) {
      setOutletSetupNotice(`${outlet.name || 'This outlet'} already counts ${wanted}.`)
      return
    }
    if (!window.confirm(`Switch ${outlet.name || 'this outlet'} to ${wanted}? Switching needs zero open Till shifts, drawer periods and reviews in the outlet — close or review them first.`)) return
    setOutletSetupBusy(true)
    setOutletSetupError('')
    setOutletSetupNotice('')
    try {
      const result = await window.api?.pos?.setOutletCashModel?.(outlet.id, outletSetupChoice)
      if (!result?.success) throw new Error(result?.error || 'The cash counting model could not be changed.')
      setOutletSetupNotice(`${outlet.name || 'Outlet'} now counts ${wanted}. Open the drawer in Staff shift close before trading.`)
      await loadOutletSetup()
    } catch (switchError) {
      setOutletSetupError(expectedThrownErrorView(switchError)?.message || 'The cash counting model could not be changed.')
      // Resync the dropdown to the authoritative model: a refused switch must
      // never leave the control displaying the unapplied choice as truth.
      await loadOutletSetup()
    } finally {
      setOutletSetupBusy(false)
    }
  }

  const tabLoader = (
    <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500 shadow-sm">
      Loading panel...
    </div>
  )

  return (
    <div className={restaurantMode ? 'hpos-settings-workspace' : 'p-6 max-w-7xl mx-auto'}>
      <div className={restaurantMode ? 'hpos-settings-hero' : 'mb-5 flex items-center justify-between gap-4'}>
        <div><p className={restaurantMode ? 'hpos-eyebrow' : 'hidden'}>{restaurantMode ? 'Business setup' : ''}</p><h1 className="text-2xl font-bold text-gray-800">{restaurantMode ? `${barOnlyMode ? 'Bar' : 'Restaurant'} settings` : 'Settings'}</h1>{restaurantMode&&<p>Identity, tax, contact details, access and device preferences for this POS.</p>}</div>
        {activeTab === 'general' && (
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !canManageGeneralSettings || !isFormDirty}
            className={restaurantMode ? 'hpos-primary-action' : 'btn-primary flex items-center gap-2'}
            title={!canManageGeneralSettings ? 'You need settings.manage_general permission to save.' : undefined}
          >
            <Save size={15} />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        )}
      </div>
      {activeTab === 'general' && (isDirty || saveNotice || saveError) && (
        <div className={`mb-4 rounded-lg border px-4 py-3 text-sm font-medium ${
          saveError ? 'border-red-200 bg-red-50 text-red-700'
            : saveNotice?.tone === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-800'
              : saveNotice?.tone === 'info' ? 'border-blue-200 bg-blue-50 text-blue-800'
                : 'border-green-200 bg-green-50 text-green-700'
        }`}>
          {saveError || saveNotice?.message || 'You have unsaved changes. Save when you are ready.'}
        </div>
      )}

{/* ── Tab bar ─────────────────────────────────────────────────────── */}
      <div className={restaurantMode ? 'hpos-settings-tabs' : 'flex gap-1 bg-gray-100 rounded-xl p-1 mb-6'}>
        {tabs.filter(tab => !restaurantMode || !['document-templates','system'].includes(tab.id)).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            data-testid={`settings-tab-${tab.id}`}
            className={`flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-lg text-sm font-medium transition-all ${
              activeTab === tab.id
                ? 'bg-white text-gray-800 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* ════════════════════════════════════════════════════════════════════
          GENERAL TAB
          ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'general' && (
        <>
          {!canManageGeneralSettings && (
            <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              You can view these settings, but only a lodge manager with general-settings permission can change or save them.
            </div>
          )}

          {/* ── Assistant Visibility ────────────────────────────────────── */}
          <div className="bg-white rounded-xl shadow-sm p-5 mb-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-emerald-50 rounded-lg flex items-center justify-center">
                <Sparkles size={17} className="text-emerald-600" />
              </div>
              <div>
                <p className="text-sm font-semibold text-gray-800">Tsa Bonno Assistant</p>
                <p className="text-xs text-gray-400">
                  {IS_HOSPITALITY_POS_PRODUCT || restaurantMode
                    ? 'Show Assistant in the top bar and floating guide button (POS dock stays free for selling)'
                    : 'Show Assistant in the sidebar, header, and floating guide button'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleAssistant}
              disabled={saving || !canManageGeneralSettings}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                form?.assistant_enabled === true ? 'bg-green-600' : 'bg-gray-200'
              }`}
              aria-pressed={form?.assistant_enabled === true}
              aria-label="Toggle Tsa Bonno Assistant"
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
                  form?.assistant_enabled === true ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* ── Theme ───────────────────────────────────────────────────── */}
          <div className="bg-white rounded-xl shadow-sm p-5 mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-gray-100 rounded-lg flex items-center justify-center">
                <Moon size={17} className="text-gray-600" />
              </div>
              <div>
                <p className="text-sm font-semibold text-gray-800">Appearance</p>
                <p className="text-xs text-gray-400">
                  {themeMode === 'system'
                    ? `Following this computer: ${darkModeActive ? 'dark' : 'light'}`
                    : 'Saved on this computer'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-3 rounded-xl border border-gray-200 bg-gray-100 p-1 text-xs font-semibold text-gray-500">
              {[
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon },
                { id: 'system', label: 'System', icon: Monitor }
              ].map((option) => {
                const Icon = option.icon
                const active = themeMode === option.id
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setTheme(option.id)}
                    className={`inline-flex min-w-[88px] items-center justify-center gap-2 rounded-lg px-3 py-2 transition ${
                      active ? 'bg-white text-gray-800 shadow-sm' : 'hover:text-gray-700'
                    }`}
                    aria-pressed={active}
                  >
                    <Icon size={14} />
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>

          {restaurantMode && (
            <div className="bg-white rounded-xl shadow-sm p-5 mb-6">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 bg-amber-50 rounded-lg flex items-center justify-center">
                  <ShieldCheck size={17} className="text-amber-700" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-gray-800">Till operator verification</p>
                  <p className="mt-1 text-xs leading-5 text-gray-500">
                    New companies use Strict mode. Shift mode is an explicit shared-terminal exception for a staffed bar Till;
                    the active operator remains recorded on every sale and cash-up.
                  </p>
                </div>
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,1fr)_220px]">
                <label className="text-xs font-semibold text-gray-700">
                  Verification mode
                  <select
                    value={tillOperatorPolicy.mode}
                    onChange={(event) => setTillOperatorPolicy('mode', event.target.value)}
                    className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-800"
                  >
                    <option value={TILL_OPERATOR_MODES.STRICT}>Strict — PIN for every order (default)</option>
                    <option value={TILL_OPERATOR_MODES.SHIFT}>Shift — PIN once, then stay unlocked</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-gray-700">
                  Inactivity lock (minutes)
                  <input
                    type="number"
                    min="5"
                    max="240"
                    step="1"
                    value={tillOperatorPolicy.inactivityMinutes}
                    onChange={(event) => setTillOperatorPolicy('inactivity_minutes', normalizeTillOperatorInactivityMinutes(event.target.value))}
                    disabled={tillOperatorPolicy.mode !== TILL_OPERATOR_MODES.SHIFT}
                    className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-800 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400"
                  />
                </label>
              </div>
              <p className="mt-3 text-xs text-gray-500">
                Shift mode locks after inactivity, app restart, outlet change, shift close, or manual operator switch.
                Sensitive corrections still require manager approval.
              </p>
            </div>
          )}

          {/* ── App Updates ─────────────────────────────────────────────── */}
          <div className="bg-white rounded-xl shadow-sm p-5 mb-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-blue-50 rounded-lg flex items-center justify-center">
                  <RefreshCw size={17} className="text-blue-600" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-gray-800">App Updates</p>
                  <p className="text-xs text-gray-400">
                    Current version: <span className="font-mono font-medium text-gray-600">v{appVersion || '…'}</span>
                  </p>
                  {updateMeta?.version && updateMeta.version !== appVersion && (
                    <p className="mt-1 text-xs text-blue-600">
                      Latest available: <span className="font-mono font-medium">v{updateMeta.version}</span>
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={checkForUpdates}
                  disabled={updateStatus === 'checking'}
                  className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-4 py-2 rounded-lg transition-colors disabled:opacity-60"
                >
                  <RefreshCw size={13} className={updateStatus === 'checking' ? 'animate-spin' : ''} />
                  {updateStatus === 'checking' ? 'Checking…' : 'Check for Updates'}
                </button>
                {updateMeta?.releaseNotes && (
                  <button
                    type="button"
                    onClick={() => setReleaseNotesOpen(true)}
                    className="flex items-center gap-2 border border-slate-200 bg-white text-slate-700 text-xs font-semibold px-4 py-2 rounded-lg transition-colors hover:bg-slate-50"
                  >
                    <FileText size={13} />
                    View Details
                  </button>
                )}
              </div>
            </div>

            {updateMessage && (
              <div className={`flex items-start gap-2 mt-3 px-3 py-2 rounded-lg text-xs ${
                updateStatus === 'uptodate' ? 'bg-green-50 text-green-700' :
                updateStatus === 'available' ? 'bg-blue-50 text-blue-700' :
                'bg-red-50 text-red-700'
              }`}>
                {updateStatus === 'uptodate' && <CheckCircle2 size={13} className="flex-shrink-0 mt-0.5" />}
                {updateStatus === 'available' && <RefreshCw size={13} className="flex-shrink-0 mt-0.5 animate-spin" />}
                {updateStatus === 'error'     && <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />}
                <span>{updateMessage}</span>
              </div>
            )}

            {updateMeta?.version && (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-800">{BUILD_PRODUCT.brandName} v{updateMeta.version}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[updateMeta.releaseName, formatReleaseDate(updateMeta.releaseDate)].filter(Boolean).join(' · ') || 'Latest desktop release'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {!updateReady && updateMeta.version !== appVersion && (
                      <button
                        type="button"
                        onClick={downloadUpdate}
                        className="flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold px-3 py-2 rounded-lg transition-colors"
                      >
                        <Download size={13} />
                        Download Update
                      </button>
                    )}
                    {!updateReady && updateMeta.version !== appVersion && (
                      <button
                        type="button"
                        onClick={snoozeUpdate}
                        className="flex items-center gap-2 border border-slate-200 bg-white text-slate-700 text-xs font-semibold px-3 py-2 rounded-lg transition-colors hover:bg-slate-50"
                      >
                        Remind Tomorrow
                      </button>
                    )}
                    {updateReady && (
                      <button
                        type="button"
                        onClick={() => window.api.updates.install()}
                        className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white text-xs font-semibold px-3 py-2 rounded-lg transition-colors"
                      >
                        <RotateCcw size={13} />
                        Restart to Install
                      </button>
                    )}
                  </div>
                </div>

                {extractReleaseHighlights(updateMeta.releaseNotes).length > 0 && (
                  <div className="mt-4 space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">What this update is about</p>
                    <div className="grid gap-2">
                      {extractReleaseHighlights(updateMeta.releaseNotes).map((item) => (
                        <div key={item} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                          {item}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {updateSnoozedUntil && !updateReady && updateMeta.version !== appVersion && (
                  <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Update reminders are snoozed until {updateSnoozedUntil}.
                  </div>
                )}
              </div>
            )}

            {downloadProgress && (
              <div className="mt-4 rounded-xl border border-sky-100 bg-sky-50 p-4">
                <div className="flex items-center justify-between text-xs text-sky-800 mb-2">
                  <span className="font-semibold">Downloading update…</span>
                  <span className="tabular-nums">{downloadProgress.percent}%</span>
                </div>
                <div className="w-full bg-white rounded-full h-2.5 overflow-hidden shadow-inner">
                  <div
                    className="bg-gradient-to-r from-sky-500 via-cyan-500 to-emerald-500 h-2.5 rounded-full transition-all duration-300"
                    style={{ width: `${downloadProgress.percent}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-sky-700">
                  <span>{formatBytes(downloadProgress.transferred)} of {downloadProgress.total ? formatBytes(downloadProgress.total) : 'calculating...'}</span>
                  <span>{downloadProgress.bytesPerSecond > 0 ? `${formatBytes(downloadProgress.bytesPerSecond)}/s` : 'starting...'}</span>
                </div>
              </div>
            )}

            {updateReady && (
              <button
                type="button"
                onClick={() => window.api.updates.install()}
                className="mt-3 w-full bg-green-600 hover:bg-green-700 text-white text-xs font-semibold py-2 rounded-lg transition-colors"
              >
                Install &amp; Restart
              </button>
            )}
          </div>

          {/* ── About ─────────────────────────────────────────────────────── */}
          <div className="bg-white rounded-xl shadow-sm p-5 mb-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-9 h-9 bg-purple-50 rounded-lg flex items-center justify-center">
                <Info size={17} className="text-purple-600" />
              </div>
              <div>
                <p className="text-sm font-semibold text-gray-800">About</p>
                <p className="text-xs text-gray-400">{BUILD_PRODUCT.brandName}</p>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 space-y-2">
              <p className="text-xs text-slate-600">
                Developed by <span className="font-semibold text-slate-800">Botswapelo Studios Pty Ltd</span>
              </p>
              <p className="text-xs text-slate-500">
                © {new Date().getFullYear()} Botswapelo Studios Pty Ltd. All rights reserved.
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                This software is proprietary and protected by copyright law. Unauthorized reproduction,
                distribution, or modification is strictly prohibited.
              </p>
            </div>
          </div>

          {releaseNotesOpen && (
            <Modal title={`${BUILD_PRODUCT.brandName} v${updateMeta?.version || ''}`} onClose={() => setReleaseNotesOpen(false)} size="lg">
              <div className="space-y-5">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4">
                  <p className="text-sm font-semibold text-slate-900">Release notes</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {[updateMeta?.releaseName, formatReleaseDate(updateMeta?.releaseDate)].filter(Boolean).join(' · ') || 'Latest desktop release'}
                  </p>
                </div>
                {toReleaseSections(updateMeta?.releaseNotes).length > 0 ? (
                  <div className="space-y-4">
                    {toReleaseSections(updateMeta?.releaseNotes).map((section) => (
                      <div key={section.title} className="rounded-2xl border border-slate-200 bg-white px-4 py-4">
                        <p className="text-sm font-semibold text-slate-900">{section.title}</p>
                        <div className="mt-3 space-y-2">
                          {section.items.map((item) => (
                            <p key={item} className="text-sm leading-6 text-slate-700">• {item}</p>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap break-words rounded-2xl border border-slate-200 bg-white px-4 py-4 text-sm leading-6 text-slate-700">
                    {normalizeReleaseNotes(updateMeta?.releaseNotes) || 'No release notes were published for this update.'}
                  </pre>
                )}
              </div>
            </Modal>
          )}

          <form onSubmit={handleSave} className="space-y-6">
            <fieldset disabled={saving || !canManageGeneralSettings} className="contents">

            {/* ── Logo Upload ─────────────────────────────────────────────── */}
            <div className="bg-white rounded-xl shadow-sm p-6">
              <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                <Image size={15} className="text-green-600" /> {businessLabelTitle} Logo
              </h2>

              <div className="flex items-start gap-6">
                <div className="flex-shrink-0">
                  {logoPreview ? (
                    <div className="relative group">
                      <img
                        src={logoPreview}
                        alt={`${vocab.nounTitle} logo`}
                        className="w-28 h-28 object-contain border-2 border-gray-200 rounded-xl bg-gray-50 p-1"
                      />
                      <button
                        type="button"
                        onClick={removeLogo}
                        className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center hover:bg-red-600 transition-colors opacity-0 group-hover:opacity-100"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ) : (
                    <div className="w-28 h-28 border-2 border-dashed border-gray-300 rounded-xl bg-gray-50 flex items-center justify-center text-gray-300">
                      <Image size={32} />
                    </div>
                  )}
                </div>

                <div className="flex-1">
                  <div
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors ${
                      dragOver
                        ? 'border-green-500 bg-green-50'
                        : 'border-gray-200 hover:border-green-400 hover:bg-green-50'
                    }`}
                  >
                    <Upload size={20} className="mx-auto mb-2 text-gray-400" />
                    <p className="text-sm font-medium text-gray-600">Click or drag & drop your logo here</p>
                    <p className="text-xs text-gray-400 mt-1">PNG, JPG, SVG — max 5 MB. Will be resized to fit.</p>
                  </div>
                  <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
                  {logoPreview && (
                    <p className="text-xs text-green-600 mt-2 flex items-center gap-1">✓ Logo uploaded — will appear on all receipts</p>
                  )}
                </div>
              </div>
            </div>

            {/* ── Business Identity ─────────────────────────────────────────── */}
            <div className="bg-white rounded-xl shadow-sm p-6">
              <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                <Building2 size={15} className="text-green-600" /> Business Identity
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    {vocab.nameLabel} *
                  </label>
                  <input
                    className="input"
                    value={/** @type {string} */ (form.lodge_name)}
                    onChange={(e) => set('lodge_name', e.target.value)}
                    placeholder={
                      barOnlyMode ? 'e.g. Town Bar, Corner Pub'
                        : restaurantMode ? 'e.g. River Bistro'
                          : hotelMode ? 'e.g. Cresta Hotel'
                            : propertyType === 'camp' ? 'e.g. River Camp'
                              : propertyType === 'guest_house' ? 'e.g. Garden Guest House'
                                : propertyType === 'bnb' ? 'e.g. Willow B&B'
                                  : propertyType === 'motel' ? 'e.g. Highway Motel'
                                    : 'e.g. Sunset Lodge'
                    }
                    required
                  />
                  <p className="text-xs text-gray-400 mt-1">Shown as the main heading on receipts</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Registered Company Name</label>
                  <input
                    className="input"
                    value={/** @type {string} */ (form.company_name)}
                    onChange={(e) => set('company_name', e.target.value)}
                    placeholder={
                      barOnlyMode ? 'e.g. Town Bar (Pty) Ltd'
                        : restaurantMode ? 'e.g. River Bistro (Pty) Ltd'
                          : hotelMode ? 'e.g. Cresta Hospitality (Pty) Ltd'
                            : `e.g. ${businessLabelTitle} Holdings (Pty) Ltd`
                    }
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Product identity (locked)</label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800">
                    {IS_HOSPITALITY_POS_PRODUCT
                      ? 'Restaurant / Bar POS'
                      : IS_HOTEL_PRODUCT
                        ? 'Hotel'
                        : 'Tsa Bonno LodgingOS'}
                    <p className="mt-1 text-xs text-gray-500">
                      {/** @type {string|undefined} */ (PROPERTY_TYPE_LABELS[normalizePropertyType(form.property_type || form.business_type || propertyType)])
                        || (IS_HOSPITALITY_POS_PRODUCT ? 'Restaurant / POS' : IS_HOTEL_PRODUCT ? 'Hotel' : 'Lodge')}
                      {IS_HOSPITALITY_POS_PRODUCT ? (
                        <>
                          {' · '}
                          {getExplicitHospitalityMode(form?.operating_profile) === HOSPITALITY_MODES.BAR_ONLY
                            || getExplicitHospitalityMode(globalSettings?.operating_profile) === HOSPITALITY_MODES.BAR_ONLY
                            ? 'Bar Only'
                            : 'Restaurant + Bar'}
                        </>
                      ) : null}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                      Product identity is set at setup and cannot be switched in Settings.
                      LodgingOS, HotelOS, and Restaurant &amp; Bar POS are separate apps. Contact Tsa Bonno support if you need a different product.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Currency Symbol</label>
                    <select className="input" value={/** @type {string} */ (form.currency)} onChange={(e) => set('currency', e.target.value)}>
                      <option value="P">P — Botswana Pula</option>
                      <option value="R">R — South African Rand</option>
                      <option value="$">$ — US Dollar</option>
                      <option value="€">€ — Euro</option>
                      <option value="£">£ — British Pound</option>
                      <option value="N$">N$ — Namibian Dollar</option>
                      <option value="ZK">ZK — Zambian Kwacha</option>
                    </select>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-sm font-medium text-gray-700">
                        <Hash size={13} className="inline mr-1" />VAT / Tax
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <span className="text-xs text-gray-500">{form.vat_enabled ? 'Enabled' : 'Disabled'}</span>
                        <div
                          onClick={() => set('vat_enabled', !form.vat_enabled)}
                          className={`relative w-9 h-5 rounded-full transition-colors cursor-pointer ${form.vat_enabled ? 'bg-blue-600' : 'bg-gray-300'}`}
                        >
                          <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${form.vat_enabled ? 'translate-x-4' : 'translate-x-0.5'}`} />
                        </div>
                      </label>
                    </div>
                    {form.vat_enabled && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">VAT Rate (%)</label>
                          <input
                            type="number" min="0" max="100" step="0.1" className="input"
                            value={form.vat_rate || ''}
                            onChange={(e) => set('vat_rate', parseFloat(e.target.value) || 0)}
                            placeholder="e.g. 14"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">VAT Number</label>
                          <input className="input" value={form.vat_number || ''} onChange={(e) => set('vat_number', e.target.value)} placeholder="Optional" />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* ── Property type (LodgingOS same-product reclassification) ── */}
            {IS_LODGE_PRODUCT && !restaurantMode && (
              <PropertyTypeSection
                globalSettings={globalSettings}
                access={access}
                canManage={canManageGeneralSettings}
                onCommitted={refreshAfterPropertyTransition}
              />
            )}

            {/* ── Location ─────────────────────────────────────────────────── */}
            <div className="bg-white rounded-xl shadow-sm p-6">
              <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                <MapPin size={15} className="text-green-600" /> Location
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Physical Address</label>
                  <input className="input" value={/** @type {string} */ (form.address)} onChange={(e) => set('address', e.target.value)} placeholder="Street / Plot number" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">City / Town</label>
                    <input className="input" value={/** @type {string} */ (form.city)} onChange={(e) => set('city', e.target.value)} placeholder="e.g. Maun" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Country</label>
                    <input className="input" value={/** @type {string} */ (form.country)} onChange={(e) => set('country', e.target.value)} />
                  </div>
                </div>
              </div>
            </div>

            {/* ── Contact ──────────────────────────────────────────────────── */}
            <div className="bg-white rounded-xl shadow-sm p-6">
              <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider mb-4 flex items-center gap-2">
                <Phone size={15} className="text-green-600" /> Contact Details
              </h2>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1"><Phone size={13} className="inline mr-1" /> Phone Number</label>
                  <input className="input" value={/** @type {string} */ (form.phone)} onChange={(e) => set('phone', e.target.value)} placeholder="+267 000 0000" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1"><Mail size={13} className="inline mr-1" /> Email Address</label>
                   <input type="email" className="input" value={/** @type {string} */ (form.email)} onChange={(e) => set('email', e.target.value)} placeholder={vocab.emailPlaceholder} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1"><Globe size={13} className="inline mr-1" /> Website</label>
                   <input className="input" value={/** @type {string} */ (form.website)} onChange={(e) => set('website', e.target.value)} placeholder={vocab.websitePlaceholder} />
                </div>
              </div>
            </div>

            {/* ── Email Setup ─────────────────────────────────────────────── */ }
            <div className="bg-white rounded-xl shadow-sm p-6">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wider flex items-center gap-2">
                    <Mail size={15} className="text-green-600" /> Email Setup
                  </h2>
                  <p className="text-sm text-gray-500 mt-2">
                    {restaurantMode
                      ? `Connect your ${businessLabel} email here so the system can send customer-facing emails automatically.`
                      : hotelMode
                        ? 'Connect your hotel email here so the system can send guest-facing emails automatically.'
                        : 'Connect your lodge email here so the system can send guest-facing emails automatically.'}
                  </p>
                </div>
                <div className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                  {restaurantMode ? 'Customer email' : 'Guest email'}
                </div>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 mb-5">
                <p className="text-sm font-medium text-amber-900">
                  {restaurantMode
                    ? `Set this up on the main ${barOnlyMode ? 'bar counter' : 'restaurant'} computer.`
                    : 'Set this up on the main front desk computer.'}
                </p>
                <p className="text-xs text-amber-800 mt-1">
                  {restaurantMode
                    ? 'This computer can send quotations, account statements, and customer emails when those actions happen here.'
                    : 'This computer will send quotations, booking confirmations, cancellations, and booking invoices when those actions happen here.'}
                </p>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Email provider</label>
                    <select
                      className="input"
                      value={emailConfig.provider}
                      onChange={(e) => applyEmailProvider(/** @type {EmailProvider} */ (e.target.value))}
                    >
                      {Object.entries(EMAIL_PROVIDER_PRESETS).map(([key, preset]) => (
                        <option key={key} value={key}>{preset.label}</option>
                      ))}
                    </select>
                    <p className="text-xs text-gray-400 mt-1">{EMAIL_PROVIDER_PRESETS[emailConfig.provider]?.hint}</p>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">SMTP host</label>
                      <input className="input" value={emailConfig.host} onChange={(e) => setEmailField('host', e.target.value)} placeholder="smtp.yourprovider.com" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Port</label>
                      <input className="input" type="number" value={emailConfig.port} onChange={(e) => setEmailField('port', Number(e.target.value) || '')} placeholder="587" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Email / username</label>
                       <input className="input" type="email" value={emailConfig.user} onChange={(e) => setEmailField('user', e.target.value)} placeholder={barOnlyMode || restaurantMode ? vocab.emailPlaceholder.replace(/^info@/, 'orders@') : vocab.emailPlaceholder} />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Password / app password</label>
                      <input className="input" type="password" value={emailConfig.pass} onChange={(e) => setEmailField('pass', e.target.value)} placeholder="Mailbox password or app password" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">From line</label>
                      <input className="input" value={emailConfig.from} onChange={(e) => setEmailField('from', e.target.value)} placeholder={`"${form?.lodge_name || vocab.nameFallback}" <${emailConfig.user || 'you@example.com'}>`} />
                      <p className="text-xs text-gray-400 mt-1">
                        Leave blank to use {vocab.yourNoun} name automatically.
                      </p>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">Reply-to address</label>
                       <input className="input" type="email" value={emailConfig.reply_to} onChange={(e) => setEmailField('reply_to', e.target.value)} placeholder={barOnlyMode || restaurantMode ? vocab.emailPlaceholder.replace(/^info@/, 'orders@') : vocab.emailPlaceholder} />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Test inbox</label>
                     <input className="input" type="email" value={emailConfig.to} onChange={(e) => setEmailField('to', e.target.value)} placeholder={vocab.emailPlaceholder.replace(/^[^@]+@/, 'manager@')} />
                    <p className="text-xs text-gray-400 mt-1">We use this address for the test email and any local email checks from this computer.</p>
                  </div>

                  <label className="flex items-center gap-3 rounded-xl border border-gray-200 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={emailConfig.allow_insecure_tls}
                      onChange={(e) => setEmailField('allow_insecure_tls', e.target.checked)}
                    />
                    <div>
                      <p className="text-sm font-medium text-gray-700">Allow insecure TLS only if your provider asks for it</p>
                      <p className="text-xs text-gray-400">
                        Most {vocab.nounPlural} should leave this off.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="space-y-4">
                  <div className="rounded-xl border border-gray-200 p-4">
                    <div className="flex items-center gap-2 mb-3">
                      <Sparkles size={15} className="text-violet-600" />
                      <p className="text-sm font-semibold text-gray-800">Automatic {restaurantMode ? 'customer' : 'guest'} emails</p>
                    </div>
                    <div className="space-y-3">
                      <label className="flex items-start gap-3">
                        <input type="checkbox" checked={emailConfig.auto_send_quotations} onChange={(e) => setEmailField('auto_send_quotations', e.target.checked)} />
                        <div>
                          <p className="text-sm font-medium text-gray-700">Send quotation email when a quotation is marked as sent</p>
                          <p className="text-xs text-gray-400">Useful when front desk sends a quote after checking dates and rates.</p>
                        </div>
                      </label>
                      {!restaurantMode && (
                        <>
                          <label className="flex items-start gap-3">
                            <input type="checkbox" checked={emailConfig.auto_send_booking_confirmation} onChange={(e) => setEmailField('auto_send_booking_confirmation', e.target.checked)} />
                            <div>
                              <p className="text-sm font-medium text-gray-700">Send booking confirmation when front desk confirms a booking</p>
                              <p className="text-xs text-gray-400">Guests get a clear stay summary and balance information.</p>
                            </div>
                          </label>
                          <label className="flex items-start gap-3">
                            <input type="checkbox" checked={emailConfig.auto_send_booking_invoice} onChange={(e) => setEmailField('auto_send_booking_invoice', e.target.checked)} />
                            <div>
                              <p className="text-sm font-medium text-gray-700">Send booking invoice with the confirmation</p>
                              <p className="text-xs text-gray-400">This sends the guest-facing invoice as soon as the booking is confirmed.</p>
                            </div>
                          </label>
                          <label className="flex items-start gap-3">
                            <input type="checkbox" checked={emailConfig.auto_send_booking_cancellation} onChange={(e) => setEmailField('auto_send_booking_cancellation', e.target.checked)} />
                            <div>
                              <p className="text-sm font-medium text-gray-700">Send cancellation confirmation when front desk cancels a booking</p>
                              <p className="text-xs text-gray-400">Useful when a guest asks for written confirmation that the booking was cancelled.</p>
                            </div>
                          </label>
                        </>
                      )}
                    </div>
                  </div>

                  {!restaurantMode && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                    <p className="text-sm font-semibold text-blue-900 mb-2">What guests will receive</p>
                    <ul className="space-y-2 text-xs text-blue-900/90">
                      <li>Quotation emails show the quoted room, dates, total, and validity date.</li>
                      <li>Booking confirmations show the stay summary, amount paid, and balance due.</li>
                      <li>Cancellation emails confirm the stay was cancelled and tell the guest to contact {vocab.theNoun} if needed.</li>
                      <li>Booking invoices are sent as a separate guest invoice email when enabled.</li>
                    </ul>
                  </div>
                  )}

                  {emailStatus && (
                    <div className={`rounded-xl px-4 py-3 text-sm ${emailStatus.ok ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                      {emailStatus.msg}
                    </div>
                  )}

                  <div className="flex gap-3 pt-1">
                    <button type="button" onClick={saveEmailSetup} disabled={emailSaving} className="btn-primary flex-1 flex items-center justify-center gap-2">
                      <Save size={15} />
                      {emailSaving ? 'Saving...' : 'Save Email Setup'}
                    </button>
                    <button type="button" onClick={testEmailSetup} disabled={emailTesting} className="btn-secondary flex-1 flex items-center justify-center gap-2">
                      <Send size={15} />
                      {emailTesting ? 'Sending...' : 'Send Test Email'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* ── Online Booking Site ──────────────────────────────────────── */}
            {!restaurantMode && (
            <div className="border border-gray-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Globe size={16} className="text-gray-500" />
                <h3 className="font-semibold text-gray-800 text-sm">Online Booking Site</h3>
                <span className="ml-auto text-xs font-semibold px-2 py-0.5 rounded-full bg-violet-100 text-violet-700">Pro</span>
              </div>

              {!onlinePlanOk ? (
                <div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-500">
                  Upgrade to <strong>Pro</strong> to unlock a branded booking page for {vocab.thisNoun}, a unique public URL, direct guest enquiries, WhatsApp contact, policies, room amenities, and a stronger direct-booking sales flow.
                </div>
              ) : (
                <>
                  <p className="text-xs text-gray-500">
                    This Pro feature gives {vocab.yourNoun} its own public booking page. Guests can browse rooms, view amenities and policies, contact you directly, and send booking requests from your unique link.
                    Set a short, memorable URL slug below.
                  </p>

                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Your booking URL slug
                    </label>
                    <div className="flex gap-2">
                      <span className="flex items-center px-3 bg-gray-100 border border-r-0 border-gray-200 rounded-l-lg text-xs text-gray-400 whitespace-nowrap">
                        {PUBLIC_BOOKING_ORIGIN.replace('https://', '')}/
                      </span>
                      <input
                        type="text"
                        value={form?.slug || ''}
                        onChange={e => {
                          const raw = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').substring(0, 50)
                          set('slug', raw)
                        }}
                        onFocus={() => {
                          // Auto-populate from lodge name if still empty
                          if (!form?.slug && form?.lodge_name) {
                            set('slug', toSlug(form.lodge_name))
                          }
                        }}
                        placeholder={form?.lodge_name ? toSlug(form.lodge_name) : `your-${String(vocab.noun).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'property'}-name`}
                        className="input flex-1 rounded-l-none border-l-0"
                        spellCheck={false}
                      />
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                      Lowercase letters, numbers, and hyphens only. Must be unique.
                    </p>
                  </div>

                  {form?.slug && (
                    <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                      <span className="text-xs text-gray-500 flex-1 truncate font-mono">
                        {buildLodgeBookingUrl(form.slug).replace('https://', '')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(buildLodgeBookingUrl(form.slug))
                          setSlugCopied(true)
                          setTimeout(() => setSlugCopied(false), 2000)
                        }}
                        className="text-xs text-gray-500 hover:text-gray-700 flex items-center gap-1 shrink-0"
                      >
                        <Copy size={12} />
                        {slugCopied ? 'Copied!' : 'Copy link'}
                      </button>
                    </div>
                  )}

                  <p className="text-xs text-gray-400">
                    Save your settings to publish the page. Booking requests from this public {vocab.noun} URL will appear as <strong>Pending</strong> in your Bookings screen for you to confirm or reject.
                  </p>

                  <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-gray-500">What guests can request online</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {(/** @type {Array<[keyof typeof PUBLIC_OFFER_DEFAULTS, string, string]>} */ ([
                        ['public_offer_rooms', 'Room stays', 'Guests can request one room.'],
                        ['public_offer_multi_room', 'Multiple rooms', 'Families and companies can request several rooms together.'],
                        ['public_offer_full_lodge', vocab.fullPropertyLabel, `Guests can request exclusive ${vocab.noun} use.`],
                        ['public_offer_day_use', 'Day use', 'Show configured pool, braai, and facility packages.'],
                        ['public_offer_events', 'Events & venues', 'Show venue and event request options.']
                      ])).map(([key, label, hint]) => (
                        <label key={key} className="flex items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-sm">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={PUBLIC_OFFER_DEFAULT_TRUE.has(key) ? form?.[key] !== false : form?.[key] === true}
                            onChange={(e) => set(key, e.target.checked)}
                          />
                          <span>
                            <span className="block font-semibold text-gray-800">{label}</span>
                            <span className="mt-0.5 block text-xs leading-5 text-gray-500">{hint}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-4 border-t border-gray-200 pt-4 lg:grid-cols-2">
                    <div className="space-y-4">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Booking tagline</label>
                        <input
                          className="input"
                          value={form?.booking_tagline || ''}
                          onChange={(e) => set('booking_tagline', e.target.value)}
                          placeholder="e.g. Riverside calm, booked directly"
                        />
                        <p className="text-xs text-gray-400 mt-1">Short headline shown near the top of the booking page.</p>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Property description</label>
                        <textarea
                          className="input resize-none"
                          rows={5}
                          value={form?.booking_description || ''}
                          onChange={(e) => set('booking_description', e.target.value)}
                          placeholder={hotelMode
                            ? 'Describe what makes your hotel special, who it suits best, and what guests can expect on arrival.'
                            : 'Describe what makes your lodge special, who it suits best, and what guests can expect on arrival.'}
                        />
                      </div>

                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <MessageCircle size={14} className="text-green-600" />
                          <label className="block text-xs font-medium text-gray-600">WhatsApp number</label>
                        </div>
                        <input
                          className="input"
                          value={form?.whatsapp_number || ''}
                          onChange={(e) => set('whatsapp_number', e.target.value)}
                          placeholder="e.g. 26771234567"
                        />
                        <p className="text-xs text-gray-400 mt-1">Use country code and digits only if possible, for example 26771234567.</p>
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <label className="block text-xs font-medium text-gray-600">Hero image</label>
                          {heroPreview && (
                            <button type="button" onClick={removeHeroImage} className="text-xs text-red-500 hover:text-red-600 flex items-center gap-1">
                              <X size={12} /> Remove
                            </button>
                          )}
                        </div>
                        {heroPreview ? (
                          <img src={heroPreview} alt="Hero preview" className="h-36 w-full rounded-xl border border-gray-200 object-cover" />
                        ) : (
                          <div className="flex h-36 items-center justify-center rounded-xl border border-dashed border-gray-300 bg-gray-50 text-xs text-gray-400">
                            Upload a wide welcome image for your booking page
                          </div>
                        )}
                        <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 px-4 py-3 text-sm text-gray-600 hover:border-green-400 hover:bg-green-50/50">
                          <Image size={15} />
                          {heroPreview ? 'Replace hero image' : 'Upload hero image'}
                          <input
                            ref={heroInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handleHeroFileChange}
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1">Check-in from</label>
                          <input
                            className="input"
                            value={form?.booking_check_in_from || ''}
                            onChange={(e) => set('booking_check_in_from', e.target.value)}
                            placeholder="e.g. 14:00"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-gray-600 mb-1">Check-out until</label>
                          <input
                            className="input"
                            value={form?.booking_check_out_until || ''}
                            onChange={(e) => set('booking_check_out_until', e.target.value)}
                            placeholder="e.g. 10:00"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-4 border-t border-gray-200 pt-4 lg:grid-cols-3">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <FileText size={14} className="text-green-600" />
                        <label className="block text-xs font-medium text-gray-600">Cancellation policy</label>
                      </div>
                      <textarea
                        className="input resize-none"
                        rows={5}
                        value={form?.booking_cancellation_policy || ''}
                        onChange={(e) => set('booking_cancellation_policy', e.target.value)}
                        placeholder="e.g. Free cancellation up to 48 hours before arrival."
                      />
                    </div>

                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <CreditCard size={14} className="text-green-600" />
                        <label className="block text-xs font-medium text-gray-600">Payment terms</label>
                      </div>
                      <textarea
                        className="input resize-none"
                        rows={5}
                        value={form?.booking_payment_terms || ''}
                        onChange={(e) => set('booking_payment_terms', e.target.value)}
                        placeholder="e.g. Deposit required to confirm. Balance due on arrival."
                      />
                    </div>

                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <Info size={14} className="text-green-600" />
                        <label className="block text-xs font-medium text-gray-600">House rules / guest notes</label>
                      </div>
                      <textarea
                        className="input resize-none"
                        rows={5}
                        value={form?.booking_house_rules || ''}
                        onChange={(e) => set('booking_house_rules', e.target.value)}
                        placeholder="e.g. No smoking indoors. Quiet hours from 22:00."
                      />
                    </div>
                  </div>

                  <div className="border-t border-gray-200 pt-4">
                    <label className="block text-xs font-medium text-gray-600 mb-1">Frequently asked questions</label>
                    <textarea
                      className="input resize-none"
                      rows={5}
                      value={bookingFaqText}
                      onChange={(e) => {
                        setBookingFaqText(e.target.value)
                        set('booking_faq', textToFaq(e.target.value))
                      }}
                      placeholder={'Use one line per FAQ.\nExample: Is breakfast included? | Yes, breakfast is served from 06:30 to 09:30.'}
                    />
                    <p className="text-xs text-gray-400 mt-1">Format each line as: question | answer</p>
                  </div>
                </>
              )}
            </div>
            )}

            {/* ── Save ─────────────────────────────────────────────────────── */}
            <div className="flex items-center gap-4 pb-6">
              <button
                type="submit"
                disabled={saving || !canManageGeneralSettings || !isFormDirty}
                title={!canManageGeneralSettings ? 'You need settings.manage_general permission to save.' : undefined}
                className="btn-primary flex items-center gap-2"
              >
                <Save size={15} />
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
              {isDirty && (
                <button
                  type="button"
                  onClick={discardChanges}
                  className="btn-secondary flex items-center gap-2"
                >
                  <RotateCcw size={15} />
                  Discard Changes
                </button>
              )}
              {saveNotice && (
                <span className={`text-sm font-medium flex items-center gap-1 ${saveNotice.tone === 'warning' ? 'text-amber-700' : saveNotice.tone === 'info' ? 'text-blue-700' : 'text-green-600'}`}>
                  {saveNotice.tone === 'warning' ? <AlertTriangle size={15} /> : '✓'} {saveNotice.message}
                </span>
              )}
              {saveError && (
                <ErrorNotice className="text-sm text-red-600 font-medium flex items-center gap-1">
                  <AlertTriangle size={15} /> {saveError}
                </ErrorNotice>
              )}
            </div>
            </fieldset>
          </form>
        </>
      )}

      {/* ── Unsaved Changes Modal ────────────────────────────────────────── */}
      {showUnsavedModal && (
        <Modal title="Unsaved Changes" onClose={() => setShowUnsavedModal(false)} size="sm">
          <p className="text-sm text-slate-600 mb-5">
            You have unsaved changes. Would you like to save them before leaving?
          </p>
          <div className="flex gap-3 justify-end">
            <button
              onClick={() => setShowUnsavedModal(false)}
              disabled={modalSaving}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                discardChanges()
                setShowUnsavedModal(false)
                pendingNavRef.current?.()
              }}
              disabled={modalSaving}
              className="btn-secondary"
            >
              Discard
            </button>
            <button
              onClick={async () => {
                setModalSaving(true)
                if (!isFormDirty && isEmailDirty) {
                  setSaveNotice({
                    tone: 'warning',
                    message: 'Email setup has unsaved changes. Use Save Email Setup first, then choose Save & Leave.'
                  })
                  setSaveError('')
                  setModalSaving(false)
                  return
                }
                const res = await saveSettingsDraft()
                setModalSaving(false)
                if (res?.success && !res?.draftChangedDuringSave && !res?.retryablePending) {
                  if (isEmailDirty) {
                    setSaveNotice({
                      tone: 'warning',
                      message: 'General settings were saved. Use Save Email Setup before leaving so your email changes are not lost.'
                    })
                    return
                  }
                  setShowUnsavedModal(false)
                  pendingNavRef.current?.()
                }
              }}
              disabled={modalSaving || saving || !canManageGeneralSettings}
              className="btn-primary flex items-center gap-2"
            >
              {modalSaving ? (
                <><RefreshCw size={14} className="animate-spin" /> Saving&hellip;</>
              ) : (
                <><Save size={14} /> Save &amp; Leave</>
              )}
            </button>
          </div>
        </Modal>
      )}

      {/* ════════════════════════════════════════════════════════════════════
          OUTLETS TAB (moved from Cash & close)
          ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'outlets' && (
        <div className="bg-white rounded-xl shadow-sm p-5 mb-6">
          <div className="mb-4"><p className="hpos-eyebrow">Outlet setup</p><h2 className="text-xl font-bold text-gray-800">How this outlet counts cash</h2><p className="text-sm text-gray-500">One shared drawer counts once per period; separate pouches keep a personal cash-up per seller. Switching needs an admin and zero open Till shifts, drawer periods or reviews.</p></div>
          {outletSetupError && <ErrorNotice>{outletSetupError}</ErrorNotice>}
          {outletSetupNotice && <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm font-medium text-green-700">{outletSetupNotice}</div>}
          {outletSetupOutlets.length === 0 ? (
            <p className="text-sm text-gray-500">No outlets found. Create one in Outlet control first.</p>
          ) : (
            <>
              <label className="hpos-outlet-editor__field">Outlet<select value={outletSetupOutletId} onChange={(event) => setOutletSetupOutletId(event.target.value)} disabled={outletSetupBusy}>{outletSetupOutlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}</select></label>
              {canSwitchOutletCashModel ? (
                <>
                  <label className="hpos-outlet-editor__field">Cash counting<select value={outletSetupChoice} onChange={(event) => setOutletSetupChoice(event.target.value)} disabled={outletSetupBusy}><option value="shared_drawer">One shared drawer</option><option value="personal_bank">Separate pouches</option></select></label>
                  <div className="mt-3 flex gap-2">
                    <button type="button" onClick={switchOutletCashModel} disabled={outletSetupBusy} className="hpos-primary-action">{outletSetupBusy ? 'Switching…' : 'Switch cash counting'}</button>
                    <button type="button" onClick={() => { window.location.hash = '/restaurant/outlet-control' }} className="bb-btn-outline">Open full Outlet control</button>
                  </div>
                </>
              ) : (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Currently counting {(() => { const found = outletSetupOutlets.find((row) => row.id === outletSetupOutletId); return found?.cash_model === 'shared_drawer' ? 'one shared drawer' : 'separate pouches'; })()}. Only an admin can switch it — ask an admin to open this page.</div>
              )}
            </>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════════
          LICENSE & BILLING TAB
          ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'license' && (
        <div className="space-y-4">
          <Suspense fallback={tabLoader}>
            <SubscriptionAccessPanel />
          </Suspense>
        </div>
      )}

      {activeTab === 'system' && (
        <Suspense fallback={tabLoader}>
          <SystemHealthPanel />
        </Suspense>
      )}
    </div>
  )
}
