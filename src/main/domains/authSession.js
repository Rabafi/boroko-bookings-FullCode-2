import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { state } from '../state.js';
import {
  mergeSessionUserScope,
  normalizeSessionUser,
  upsertCachedUser
} from './authCache.js';
import {
  applyBackendSession,
  clearBackendSession,
  getBackendSession
} from './authClients.js';
import { readCache } from './cacheStore.js';
import { checkOnline, NETWORK_READ_TIMEOUT_MS } from './connectivity.js';
import { touchUserPresence } from './users.js';
import {
  normalizeStaffStatus,
  STAFF_STATUS_LABELS
} from '../../shared/accessControl.js';
import {
  normalizeEmail,
  normalizeLodgeId,
  normalizeUserRecord
} from './shared.js';
import {
  readSecureJson,
  removeSecureJson,
  writeSecureJson
} from './secureLocalStore.js';
import { recordCriticalError } from './operationalLog.js';
import {
  getRuntimeProductId,
  isProductCompatiblePropertyType
} from '../../shared/productIdentity.js';
import { isLocalBarSetupRequest } from '../../shared/barLocalCompanySetup.js';
import { getAuthoritativeTrialStatus } from './entitlements.js';
import { MASTER_ADMIN_SESSION_MAX_AGE_MS } from '../commandCentralAuthorization.js';

const HOSPITALITY_POS_PRODUCT_ID = 'hospitality-pos';

function createBarLocalAuthorityRequiredError() {
  const error = new Error('This Bar business uses the local Bar database. Cloud POS sign-in and queue replay are disabled for it. Open the Bar app and connect to its local server.');
  error.code = 'BAR_LOCAL_AUTHORITY_REQUIRED';
  return error;
}

function createBusinessScopeMismatchError() {
  const error = new Error('The active business scope changed during POS sign-in or queue replay. Select the intended business and sign in again.');
  error.code = 'business_scope_mismatch';
  return error;
}

function getBusinessPropertyType(record) {
  return String(record?.property_type || record?.business_type || '').trim().toLowerCase();
}

function isBarAdmissionRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (isLocalBarSetupRequest(record)) return true;
  let profile = record.operating_profile;
  if (typeof profile === 'string') {
    try { profile = JSON.parse(profile); } catch { profile = null; }
  }
  const nested = profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
  return [
    record.product_id, record.product_family, record.product_family_id, record.product_key,
    nested.product_id, nested.product_family, nested.product_family_id, nested.product_key
  ].some((value) => ['bar', 'bar_only', 'bar_pos'].includes(String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_')));
}

export function isBarOnlyCloudBusiness(record) {
  return isBarAdmissionRecord(record);
}

/**
 * Recheck the selected POS business against the active, tenant-scoped settings row.
 * This is used at cloud login/session validation and before replaying old cloud work.
 * @param {string} lodgeId
 * @param {{user?: Record<string, unknown>|null, membership?: Record<string, unknown>|null, allowProfileSwitch?: boolean}} [options]
 */
export async function verifyCloudPosBusinessAdmission(lodgeId, { user = state.currentUser, membership = null, allowProfileSwitch = false } = {}) {
  if (getRuntimeProductId() !== HOSPITALITY_POS_PRODUCT_ID) return null;
  const targetLodgeId = normalizeLodgeId(lodgeId);
  if (!targetLodgeId || (!allowProfileSwitch && normalizeLodgeId(state.lodgeId) !== targetLodgeId)) {
    throw createBusinessScopeMismatchError();
  }
  if (!user?.lodge_id || normalizeLodgeId(user.lodge_id) !== targetLodgeId) {
    throw createBusinessScopeMismatchError();
  }
  if (isBarAdmissionRecord(user.business_classification)) throw createBarLocalAuthorityRequiredError();
  const expectedActorId = String(user.id || '');
  const expectedActiveLodgeId = normalizeLodgeId(state.lodgeId);
  if (membership) {
    if (!membership.lodge_id || normalizeLodgeId(membership.lodge_id) !== targetLodgeId) {
      throw createBusinessScopeMismatchError();
    }
    if (isBarAdmissionRecord(membership)) throw createBarLocalAuthorityRequiredError();
  }
  if (!state.isOnline || !state.supabase) return null;

  let result;
  try {
    result = await state.supabase.from('settings').select('*').eq('lodge_id', targetLodgeId).maybeSingle();
  } catch {
    return null;
  }
  if (result?.error) return null;
  const settings = result?.data;
  if (!settings || normalizeLodgeId(settings.lodge_id) !== targetLodgeId) {
    if (settings) throw createBusinessScopeMismatchError();
    return null;
  }
  if (!allowProfileSwitch && (
    normalizeLodgeId(state.lodgeId) !== expectedActiveLodgeId
    || String(state.currentUser?.id || '') !== expectedActorId
  )) throw createBusinessScopeMismatchError();
  if (isBarAdmissionRecord(settings)) throw createBarLocalAuthorityRequiredError();
  const propertyType = getBusinessPropertyType(settings);
  if (!propertyType) return null;
  if (!isProductCompatiblePropertyType(HOSPITALITY_POS_PRODUCT_ID, propertyType)) {
    const error = new Error(`This business is classified as ${propertyType}, which cannot use the Hospitality POS cloud client.`);
    error.code = 'product_profile_mismatch';
    throw error;
  }
  let entitlement;
  try {
    entitlement = await getAuthoritativeTrialStatus(targetLodgeId);
  } catch { entitlement = null; }
  if (entitlement && normalizeLodgeId(entitlement.lodge_id) === targetLodgeId) {
    if (entitlement.product_id && entitlement.product_id !== HOSPITALITY_POS_PRODUCT_ID) entitlement = null;
    else if (isBarAdmissionRecord(entitlement)) throw createBarLocalAuthorityRequiredError();
  } else entitlement = null;

  return {
    verified: true,
    source: 'tenant_scoped_settings',
    product_id: HOSPITALITY_POS_PRODUCT_ID,
    lodge_id: targetLodgeId,
    property_type: propertyType,
    business_type: settings.business_type || null,
    hospitality_mode: settings.hospitality_mode || settings.operating_mode || null,
    operating_profile: settings.operating_profile || null,
    commercial_package_key: entitlement?.commercial_package_key || settings.commercial_package_key || settings.package_key || null,
    verified_at: new Date().toISOString()
  };
}

function stopMeshAfterSessionChange() {
  // Authentication may change while a signed mesh request or queue sync is
  // awaiting I/O. The lifecycle and route guards also recheck scope, while
  // this eagerly closes any listener that belonged to the old session.
  import('./mesh/meshLifecycle.js').then((module) => module.shutdownMesh()).catch(() => {});
}

/** Cheap same-run fence after the authoritative cloud classification has been fetched. */
export function assertCloudPosReplayContext(admission, actorId, lodgeId) {
  if (getRuntimeProductId() !== HOSPITALITY_POS_PRODUCT_ID) return true;
  const target = normalizeLodgeId(lodgeId);
  if (String(state.currentUser?.id || '') !== String(actorId || '')
    || normalizeLodgeId(state.currentUser?.lodge_id) !== target
    || normalizeLodgeId(state.lodgeId) !== target) {
    throw createBusinessScopeMismatchError();
  }
  if (isBarAdmissionRecord(admission)
    || isBarAdmissionRecord(state.currentUser?.business_classification)) {
    throw createBarLocalAuthorityRequiredError();
  }
  if (!assertCachedSettingsMatchCurrentProduct(state.currentUser?.business_classification)) {
    const error = new Error('The active business profile is not compatible with the Hospitality POS cloud client.');
    error.code = 'product_profile_mismatch';
    throw error;
  }
  return true;
}

function authTrace(label, payload = {}) {
  if (process.env.BOROKO_AUTH_TRACE !== '1') return;
  try {
    console.log(`[AUTH TRACE] ${label}`, payload);
  } catch {
    // Best-effort debug logging only.
  }
}

/** @param {'checking'|'authenticated'|'offline_trusted'|'validation_unavailable'|'sign_in_required'|'access_denied'} status @param {string} reason */
function publishAuthRuntimeStatus(status, reason) {
  const tokenPresent = Boolean(state.backendSession?.token);
  const next = {
    status,
    generation: state.authSessionGeneration,
    actorId: state.currentUser?.id ? String(state.currentUser.id) : null,
    lodgeId: state.lodgeId ? normalizeLodgeId(state.lodgeId) : null,
    reason: String(reason || 'unspecified').slice(0, 80),
    at: new Date().toISOString(),
    tokenPresent,
    clientBound: Boolean(state.supabase && tokenPresent)
  };
  const previous = state.authRuntimeStatus;
  state.authRuntimeStatus = next;
  if (previous?.status !== next.status || previous?.reason !== next.reason || previous?.generation !== next.generation) {
    console.info('[AUTH STATE]', {
      status: next.status,
      reason: next.reason,
      generation: next.generation,
      actorId: next.actorId,
      lodgeId: next.lodgeId,
      tokenPresent: next.tokenPresent,
      clientBound: next.clientBound,
      at: next.at
    });
  }
  try { state.emitAuthRuntimeStatus?.({ ...next }); } catch { /* best-effort renderer notice */ }
  return next;
}


/** Snapshot used only to prevent an old protected request from changing a newer session. */
export function getAuthRequestContext() {
  return {
    generation: state.authSessionGeneration,
    actorId: state.currentUser?.id ? String(state.currentUser.id) : null,
    lodgeId: state.lodgeId ? normalizeLodgeId(state.lodgeId) : null
  };
}

/** Capture the authenticated scope for signed legacy mesh work. */
export function captureLegacyMeshAdmissionScope() {
  const context = getAuthRequestContext()
  const userLodge = normalizeLodgeId(state.currentUser?.lodge_id)
  const status = state.authRuntimeStatus?.status
  if (!context.actorId || !context.lodgeId || userLodge !== context.lodgeId
    || !Number.isSafeInteger(context.generation)
    || !(state.replayAuthReady || status === 'offline_trusted')
    || !assertCachedSettingsMatchCurrentProduct(state.currentUser?.business_classification)) return null
  return { productId: getRuntimeProductId(), actorId: context.actorId, lodgeId: context.lodgeId, authGeneration: context.generation }
}

/** @param {{productId?:string,actorId?:string,lodgeId?:string,authGeneration?:number}|null} scope */
export function isLegacyMeshAdmissionScopeCurrent(scope) {
  const current = captureLegacyMeshAdmissionScope()
  return Boolean(scope && current && scope.productId === current.productId && scope.actorId === current.actorId
    && scope.lodgeId === current.lodgeId && scope.authGeneration === current.authGeneration)
}

/** Recheck cloud POS classification before admitting a signed peer. An offline
 * session needs its previously verified, tenant-bound classification. Local Bar
 * authority never enters this cloud mesh path.
 * @param {{productId?:string,actorId?:string,lodgeId?:string,authGeneration?:number}|null} scope */
export async function isLegacyMeshBusinessAdmitted(scope) {
  if (!scope || !isLegacyMeshAdmissionScopeCurrent(scope)) return false
  if (scope.productId !== HOSPITALITY_POS_PRODUCT_ID) return true
  const cached = state.currentUser?.business_classification
  if (!cached?.verified || cached.product_id !== scope.productId
    || normalizeLodgeId(cached.lodge_id) !== scope.lodgeId || isBarAdmissionRecord(cached)
    || !isProductCompatiblePropertyType(scope.productId, getBusinessPropertyType(cached))) return false
  if (!state.isOnline) return isLegacyMeshAdmissionScopeCurrent(scope)
  try {
    const admission = await verifyCloudPosBusinessAdmission(scope.lodgeId, { user: state.currentUser })
    return Boolean(admission?.verified && isLegacyMeshAdmissionScopeCurrent(scope))
  } catch { return false }
}

/** @param {{generation?: number, actorId?: string|null, lodgeId?: string|null}|null|undefined} context */
function authRequestContextIsCurrent(context) {
  return Boolean(context
    && context.generation === state.authSessionGeneration
    && context.actorId === (state.currentUser?.id ? String(state.currentUser.id) : null)
    && context.lodgeId === (state.lodgeId ? normalizeLodgeId(state.lodgeId) : null));
}

function bumpAuthSessionGeneration() {
  state.authSessionGeneration += 1;
  state.authSessionGenerationToken = null;
}

/**
 * Fail closed when the active profile's cached property type does not match
 * the running product binary (restaurant.exe must not operate hotel data).
 * Missing settings are allowed so first-run / draft setup is not blocked.
 */
function assertCachedSettingsMatchCurrentProduct(businessClassification = null) {
  const settingsRows = readCache('settings');
  const targetLodgeId = normalizeLodgeId(state.lodgeId);
  const settings = Array.isArray(settingsRows)
    ? settingsRows.find((row) => normalizeLodgeId(row?.lodge_id) === targetLodgeId) || null
    : null;
  if (getRuntimeProductId() === HOSPITALITY_POS_PRODUCT_ID && (
    isBarAdmissionRecord(businessClassification) || isBarAdmissionRecord(settings)
  )) return false;
  if (!settings) return true;
  const propertyType = settings.property_type || settings.business_type;
  if (!propertyType) return true;
  const productId = getRuntimeProductId();
  if (isProductCompatiblePropertyType(productId, propertyType)) return true;
  console.warn('[AUTH] product_profile_mismatch on session restore', {
    productId,
    propertyType
  });
  return false;
}

function clearSessionForProductMismatch() {
  state.replayAuthReady = false;
  state.currentUser = null;
  clearBackendSession();
  // Keep the protected identity and queue evidence. A product mismatch blocks
  // this cloud session; it must not erase the user's saved local recovery path.
  bumpAuthSessionGeneration();
}

function isPosFullAccessRole(role) {
  return ['admin', 'manager', 'super_admin'].includes((role || '').toLowerCase());
}

function ensureActiveSessionUser(user) {
  const status = normalizeStaffStatus(user?.status);
  if (status === 'active') return null;
  return status === 'archived'
    ? `This staff account is ${STAFF_STATUS_LABELS[status].toLowerCase()}. Connect to the internet and ask an admin to restore it before signing in again.`
    : `This staff account is ${STAFF_STATUS_LABELS[status].toLowerCase()}. Connect to the internet and ask an admin to reactivate it before signing in again.`;
}

const CURRENT_SESSION_NONCE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const TRUSTED_SESSION_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; // password-unlocked offline sessions
let masterAdminExpiresAt = 0;


export function getAuthRuntimeStatus() {
  getCurrentUser();
  return { ...state.authRuntimeStatus }
}




/** @param {StoredSessionExpectedView | null | undefined} record @param {{trustedUnlock?: boolean}} [options] */
function getStoredSessionMaxAgeMs(record, { trustedUnlock = false } = {}) {
  if (record?.isMasterAdmin) return MASTER_ADMIN_SESSION_MAX_AGE_MS;
  return trustedUnlock ? TRUSTED_SESSION_MAX_AGE_MS : CURRENT_SESSION_NONCE_MAX_AGE_MS;
}

function getSessionNoncePath() {
  return path.join(/** @type {string} */ (state.cacheDir), 'session-nonce.json');
}

function getTrustedSessionsPath() {
  return path.join(/** @type {string} */ (state.cacheDir), 'trusted-sessions.json');
}

export function readSessionNonce() {
  return readSecureJson(getSessionNoncePath(), null);
}

function readTrustedSessions() {
  const parsed = readSecureJson(getTrustedSessionsPath(), []);
  return Array.isArray(parsed) ? /** @type {unknown[]} */ (parsed) : [];
}

/** @param {unknown} sessions */
function writeTrustedSessions(sessions) {
  const written = writeSecureJson(
    getTrustedSessionsPath(),
    Array.isArray(sessions) ? sessions : []
  );
  if (!written) {
    recordCriticalError(
      'auth.secure_storage',
      new Error('Secure storage is unavailable; the trusted offline session was not saved.'),
      { operation: 'trusted_sessions_write' },
      { limit: 120 }
    );
  }
  return written;
}

export function pruneExpiredTrustedSessions(sessions = readTrustedSessions()) {
  const now = Date.now();
  const active = sessions.filter((session) => {
    if (session?.isMasterAdmin) return false;
    const createdAt = new Date(session?.createdAt || 0).getTime();
    return Number.isFinite(createdAt) && now - createdAt <= TRUSTED_SESSION_MAX_AGE_MS;
  });
  if (active.length !== sessions.length) writeTrustedSessions(active);
  return active;
}

export function normalizeTrustedSessionRecord(record) {
  if (!record?.nonce) return null;
  return {
    ...record,
    userId: record.userId || record.id || null,
    id: record.id || record.userId || null,
    email: normalizeEmail(record.email),
    lodge_id: normalizeLodgeId(record.lodge_id || state.lodgeId),
    createdAt: record.createdAt || new Date().toISOString()
  };
}

function buildTrustedSessionRecord(user, nonce, password = '') {
  const session = getBackendSession();
  const normalizedUser = normalizeSessionUser(user);
  const record = normalizedUser && typeof normalizedUser === 'object' ?
  {
    id: normalizedUser.id || null,
    email: normalizedUser.email || null,
    name: normalizedUser.name || null,
    role: normalizedUser.role || null,
    lodge_id: normalizedUser.lodge_id || null,
    business_classification: normalizedUser.business_classification || null,
    ...(Object.prototype.hasOwnProperty.call(normalizedUser, 'allowed_outlet_ids') ?
    { allowed_outlet_ids: normalizedUser.allowed_outlet_ids } :
    {}),
    isMasterAdmin: Boolean(normalizedUser.isMasterAdmin),
    session_token: session?.token || null,
    session_expires_at: session?.expires_at || null,
    session_type: session?.session_type || null
  } :
  {
    id: user || null,
    email: null,
    name: null,
    role: null,
    lodge_id: null,
    isMasterAdmin: false,
    session_token: session?.token || null,
    session_expires_at: session?.expires_at || null,
    session_type: session?.session_type || null
  };

  return {
    userId: record.id,
    ...record,
    nonce,
    createdAt: new Date().toISOString(),
    offline_password_hash: password && !record.isMasterAdmin ? bcrypt.hashSync(password, 10) : null
  };
}

/** Persisted nonce JSON is not validated; this writer stores the received value unchanged.
 * @param {unknown} user @param {unknown} nonce @param {string} [password]
 */
export function writeSessionNonce(user, nonce, password = '') {
  const record = buildTrustedSessionRecord(user, nonce, password);
  const nonceWritten = writeSecureJson(getSessionNoncePath(), record);
  if (!nonceWritten) {
    recordCriticalError(
      'auth.secure_storage',
      new Error('Secure storage is unavailable; the sign-in session was not saved for offline unlock.'),
      { operation: 'session_nonce_write' },
      { limit: 120 }
    );
    return false;
  }

  const sessions = pruneExpiredTrustedSessions();
  const normalizedRecord = normalizeTrustedSessionRecord(record);
  if (!normalizedRecord?.id && !normalizedRecord?.email) return true;
  if (normalizedRecord.isMasterAdmin) return true;
  const existing = sessions.find((session) => {
    const normalized = normalizeTrustedSessionRecord(session);
    return normalized && (
    normalizedRecord.id && normalized.id === normalizedRecord.id ||
    normalizedRecord.email && normalized.email === normalizedRecord.email);

  });
  const existingRecord = /** @type {StoredSessionExpectedView|null|undefined} */ (existing);
  const nextRecord = {
    ...(existingRecord || {}),
    ...record,
    offline_password_hash: record.offline_password_hash || existingRecord?.offline_password_hash || null
  };
  const next = sessions.filter((session) => {
    const normalized = normalizeTrustedSessionRecord(session);
    return !(normalized && (
    normalizedRecord.id && normalized.id === normalizedRecord.id ||
    normalizedRecord.email && normalized.email === normalizedRecord.email));

  });
  next.push(nextRecord);
  return writeTrustedSessions(next);
}

export function clearSessionNonce() {
  removeSecureJson(getSessionNoncePath());
}

/** @param {unknown} user @param {string} [password] */
export function createSessionNonce(user, password = '') {
  const nonce = crypto.randomBytes(32).toString('hex');
  return writeSessionNonce(user, nonce, password) ? nonce : null;
}

export function setCurrentUser(user) {
  const previousUser = state.currentUser;
  const nextUser = normalizeSessionUser(user);
  const backendToken = typeof state.backendSession?.token === 'string' ? state.backendSession.token : null;
  const actorChanged = String(previousUser?.id || '') !== String(nextUser?.id || '');
  const lodgeChanged = normalizeLodgeId(previousUser?.lodge_id || state.lodgeId)
    !== normalizeLodgeId(nextUser?.lodge_id || state.lodgeId);
  if (actorChanged || lodgeChanged || (backendToken && backendToken !== state.authSessionGenerationToken)) {
    state.authSessionGeneration += 1;
    state.authSessionGenerationToken = backendToken || null;
  }
  state.currentUser = nextUser;
  if (state.currentUser?.isMasterAdmin) {
    clearBackendSession();
    state.replayAuthReady = false;
    publishAuthRuntimeStatus('authenticated', 'master_admin_local_session');
  }
  if (state.currentUser) {
    if (!state.currentUser.isMasterAdmin) {
      const barAdmissionDenied = getRuntimeProductId() === HOSPITALITY_POS_PRODUCT_ID
        && (isBarAdmissionRecord(state.currentUser.business_classification)
          || !assertCachedSettingsMatchCurrentProduct(state.currentUser.business_classification));
      state.replayAuthReady = Boolean(backendToken && !barAdmissionDenied);
      const status = backendToken
        ? barAdmissionDenied ? 'sign_in_required' : 'authenticated'
        : state.isOnline ? 'sign_in_required' : 'offline_trusted';
      publishAuthRuntimeStatus(status, backendToken
        ? barAdmissionDenied ? 'bar_local_authority_required' : 'login_or_restore'
        : state.isOnline ? 'missing_backend_token' : 'offline_restore');
    }
    // Trigger local P2P Mesh initialization
    import('./mesh/meshLifecycle.js').then((module) => {
      module.initializeMesh();
    }).catch((err) => console.error('[Mesh] Failed to initialize mesh:', err));
  }
}

export function getCurrentUser() {
  return state.currentUser;
}

export function logoutCurrentUser({ forgetTrustedSession = false } = {}) {
  const wasMasterAdmin = Boolean(state.currentUser?.isMasterAdmin);
  state.currentUser = null;
  bumpAuthSessionGeneration();
  state.replayAuthReady = false;
  clearBackendSession();
  if (forgetTrustedSession || wasMasterAdmin) clearSessionNonce();
  publishAuthRuntimeStatus('sign_in_required', 'user_signed_out');

  // Shut down local P2P Mesh operations
  import('./mesh/meshLifecycle.js').then((module) => {
    module.shutdownMesh();
  }).catch((err) => console.error('[Mesh] Failed to shutdown mesh:', err));
}

export function restoreCurrentTrustedSession() {
  const stored = readSessionNonce();
  const nonce = typeof stored?.nonce === 'string' ? stored.nonce : '';
  if (!nonce) return null;
  return restoreUserSession(nonce);
}

export function restoreUserSession(nonce, options = {}) {
  authTrace('restoreSession start', { hasNonce: !!nonce, nonceLength: typeof nonce === 'string' ? nonce.length : null });
  console.log('[AUTH] restoreSession requested');
  if (!nonce) {
    state.currentUser = null;
    stopMeshAfterSessionChange();
    clearBackendSession();
    clearSessionNonce();
    console.log('[AUTH] restoreSession cleared current user');
    authTrace('restoreSession result', { restored: false, reason: 'no_nonce' });
    return null;
  }

  // The encrypted session record is still untrusted persisted JSON. This view
  // only documents fields read below and retains the existing rejection flow.
  let stored = /** @type {StoredSessionExpectedView | null} */ (readSessionNonce());
  if (!stored || stored.nonce !== nonce) {
    stored = /** @type {StoredSessionExpectedView | null} */ (pruneExpiredTrustedSessions().
    map(normalizeTrustedSessionRecord).
    filter((session) => session !== null).
    find((session) => session.nonce === nonce && (!session.lodge_id || session.lodge_id === normalizeLodgeId(state.lodgeId))));
  }

  const maxAgeMs = getStoredSessionMaxAgeMs(stored, options);
  if (!stored || stored.nonce !== nonce) {
    console.warn('[AUTH] restoreSession REJECTED: invalid or missing session nonce');
    state.currentUser = null;
    clearBackendSession();
    authTrace('restoreSession result', { restored: false, reason: 'invalid_or_missing_nonce' });
    return null;
  }

  const age = Date.now() - new Date(stored.createdAt).getTime();
  if (age > maxAgeMs) {
    console.warn('[AUTH] restoreSession REJECTED: nonce expired', { ageMs: age });
    state.currentUser = null;
    clearBackendSession();
    clearSessionNonce();
    authTrace('restoreSession result', { restored: false, reason: 'nonce_expired' });
    return null;
  }

  const userId = stored.userId;
  if (stored.isMasterAdmin) {
    clearBackendSession();
    const safeUser = normalizeSessionUser({
      id: userId,
      email: stored.email || '',
      name: stored.name || 'Master Admin',
      role: stored.role || 'super_admin',
      isMasterAdmin: true
    });
    setCurrentUser(safeUser);
    console.log('[AUTH] restoreSession restored master admin:', {
      userId: safeUser.id,
      email: safeUser.email
    });
    authTrace('restoreSession result', { restored: true, userId: safeUser.id, role: safeUser.role, isMasterAdmin: true });
    return safeUser;
  }

  if (!assertCachedSettingsMatchCurrentProduct(stored.business_classification)) {
    clearSessionForProductMismatch();
    authTrace('restoreSession result', { restored: false, reason: 'product_profile_mismatch' });
    return null;
  }

  if (stored.email && stored.role) {
    const trustedSessionExpiresAt = options.trustedUnlock
      ? new Date(new Date(/** @type {string|number} */ (stored.createdAt)).getTime() + TRUSTED_SESSION_MAX_AGE_MS).toISOString()
      : null;
    applyBackendSession({
      token: stored.session_token || null,
      // Older desktop tokens were originally issued with a seven-day expiry.
      // The forward migration extends eligible, non-revoked desktop sessions;
      // use the same local trust boundary so a 60-day offline password unlock
      // is not immediately rejected by stale stored expiry metadata.
      expires_at: trustedSessionExpiresAt || stored.session_expires_at || null,
      session_type: stored.session_type || 'desktop'
    });
    const users = readCache('users').
    map(normalizeUserRecord).
    filter(Boolean);
    const cachedById = users.find((u) => u.id === userId && (u.lodge_id ? u.lodge_id === state.lodgeId : true));
    const cachedByEmail = stored.email ?
    users.find((u) => u.email === normalizeEmail(stored.email) && (u.lodge_id ? u.lodge_id === state.lodgeId : true)) :
    null;
    const hasStoredScope = Object.prototype.hasOwnProperty.call(stored, 'allowed_outlet_ids');
    const nonceUser = normalizeSessionUser({
      id: userId,
      email: stored.email,
      name: stored.name || '',
      role: stored.role,
      lodge_id: stored.lodge_id || state.lodgeId,
      ...(stored.business_classification ? { business_classification: stored.business_classification } : {}),
      ...(hasStoredScope ? { allowed_outlet_ids: stored.allowed_outlet_ids } : {})
    });
    const mergedUser = hasStoredScope ?
    nonceUser :
    mergeSessionUserScope(
      nonceUser,
      cachedById || cachedByEmail || {
        allowed_outlet_ids: isPosFullAccessRole(stored.role) ?
        null :
        []
      }
    );
    const safeUser = normalizeSessionUser(mergedUser);
    const inactiveMessage = ensureActiveSessionUser(safeUser);
    if (inactiveMessage) {
      state.currentUser = null;
      clearBackendSession();
      clearSessionNonce();
      authTrace('restoreSession result', { restored: false, reason: 'inactive_staff', userId: safeUser.id, status: safeUser.status });
      return null;
    }
    setCurrentUser(safeUser);
    console.log('[AUTH] restoreSession restored from nonce metadata:', {
      userId: safeUser.id,
      email: safeUser.email,
      lodge_id: safeUser.lodge_id || state.lodgeId
    });
    authTrace('restoreSession result', { restored: true, userId: safeUser.id, lodge_id: safeUser.lodge_id || state.lodgeId, source: 'nonce_metadata' });
    return safeUser;
  }

  const users = readCache('users');
  const user = users.
  map(normalizeUserRecord).
  filter(Boolean).
  find((u) => u.id === userId && (u.lodge_id ? u.lodge_id === state.lodgeId : true));
  if (!user) {
    console.warn('[AUTH] restoreSession cache miss for stored userId:', userId);
    state.currentUser = null;
    clearBackendSession();
    clearSessionNonce();
    authTrace('restoreSession result', { restored: false, reason: 'user_cache_miss', userId });
    return null;
  }
  const { password_hash: _ph, ...safeUser } = user;
  const inactiveMessage = ensureActiveSessionUser(safeUser);
  if (inactiveMessage) {
    state.currentUser = null;
    clearBackendSession();
    clearSessionNonce();
    authTrace('restoreSession result', { restored: false, reason: 'inactive_staff', userId: safeUser.id, status: safeUser.status });
    return null;
  }
  setCurrentUser(safeUser);
  console.log('[AUTH] restoreSession restored:', {
    userId: safeUser.id,
    email: safeUser.email,
    lodge_id: safeUser.lodge_id || state.lodgeId
  });
  authTrace('restoreSession result', { restored: true, userId: safeUser.id, lodge_id: safeUser.lodge_id || state.lodgeId, source: 'cache' });
  return safeUser;
}

/**
 * @param {string} email
 * @param {string} password
 * @param {string|null} [selectedLodgeId] Explicit business chosen for this
 *   sign-in. When provided it overrides the active profile; the saved session
 *   must be a business (non-master-admin) session for that EXACT business id
 *   before anything is restored. Valid scoped sessions are preserved on disk.
 */
export function restoreSavedTrustedSession(email = '', password = '', selectedLodgeId = null) {
  const emailLower = normalizeEmail(email);
  // The exact business the operator selected wins over ambient profile state.
  // A saved session may only be opened for that business; never substitute
  // another business or an unscoped/master-admin session.
  const targetLodgeId = normalizeLodgeId(selectedLodgeId || state.lodgeId);
  // Require an exact matching saved session. No unscoped fallback, no other
  // business, no master-admin session.
  if (!targetLodgeId) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'business_session_required', email: emailLower });
    return { user: null, nonce: '', code: 'business_session_required', error: 'Choose the business for this saved offline session. No exact matching saved session can be opened.' };
  }
  const sessions = pruneExpiredTrustedSessions().
  map(normalizeTrustedSessionRecord).
  filter(Boolean).
  filter((session) => !session.isMasterAdmin).
  filter((session) => normalizeLodgeId(session.lodge_id) === targetLodgeId);

  const legacy = normalizeTrustedSessionRecord(readSessionNonce());
  const candidates = [
  ...sessions,
  ...(legacy && !legacy.isMasterAdmin && normalizeLodgeId(legacy.lodge_id) === targetLodgeId ? [legacy] : [])].
  filter((session, index, all) => {
    const key = session.id || session.email || session.nonce;
    return all.findIndex((entry) => (entry.id || entry.email || entry.nonce) === key) === index;
  });

  const matches = emailLower ?
  candidates.filter((session) => session.email === emailLower) :
  candidates;

  if (matches.length === 0) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'no_saved_session', email: emailLower });
    return { user: null, nonce: '', code: 'no_saved_trusted_session' };
  }
  if (!emailLower && matches.length > 1) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'email_required', count: matches.length });
    return { user: null, nonce: '', code: 'email_required', error: 'Choose the staff account to open its saved offline session.' };
  }
  if (!password) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'password_required', email: emailLower });
    return { user: null, nonce: '', code: 'password_required', error: 'Enter this user password to open the saved offline session.' };
  }

  const session = matches[0];
  // Require an exact selected business and a non-admin saved session BEFORE
  // changing any session state. Session candidates are already filtered, but
  // re-check here so a restored record can never broaden access.
  if (!session || session.isMasterAdmin || normalizeLodgeId(session.lodge_id) !== targetLodgeId) {
    return {
      user: null,
      nonce: '',
      code: session?.isMasterAdmin ? 'business_session_required' : 'business_scope_mismatch',
      error: session?.isMasterAdmin
        ? 'The saved session is not a business session. Sign in again.'
        : 'The saved offline session is not for the selected business. Choose the correct business and sign in again.'
    };
  }
  if (!session.offline_password_hash) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'password_not_prepared', email: emailLower });
    return {
      user: null,
      nonce: '',
      code: 'offline_password_not_prepared',
      error: 'This saved session was created before offline password unlock was enabled. Connect to the internet and sign in once to prepare it.'
    };
  }
  if (!bcrypt.compareSync(password, session.offline_password_hash)) {
    authTrace('restoreSavedTrustedSession result', { restored: false, reason: 'wrong_password', email: emailLower });
    return { user: null, nonce: '', code: 'wrong_password', error: 'Incorrect password for this saved offline session.' };
  }

  const user = restoreUserSession(session.nonce, { trustedUnlock: true });
  // Final exact-business fence: a saved business session may only be set for
  // the business it was issued for, never a different business or master admin.
  if (!user || normalizeLodgeId(user.lodge_id) !== targetLodgeId) {
    return {
      user: null,
      nonce: '',
      code: 'business_scope_mismatch',
      error: 'The saved offline session is not for the selected business. Choose the correct business and sign in again.'
    };
  }
  if (user?.isMasterAdmin) {
    return { user: null, nonce: '', code: 'business_session_required', error: 'The saved session is not a business session. Sign in again.' };
  }
  const inactiveMessage = ensureActiveSessionUser(user);
  if (inactiveMessage) {
    return { user: null, nonce: '', code: 'account_inactive', error: inactiveMessage };
  }
  return user ?
  { user, nonce: '', code: null } :
  { user: null, nonce: '', code: 'saved_session_invalid', error: 'The saved offline session could not be opened. Connect to the internet and sign in again.' };
}

export async function validateCurrentSession() {
  if (state.currentUser?.isMasterAdmin) {
    publishAuthRuntimeStatus('authenticated', 'master_admin_local_session');
    return state.currentUser;
  }

  const session = getBackendSession();
  if (!state.currentUser) {
    console.warn('[AUTH] Session validation failed: missing user');
    publishAuthRuntimeStatus('sign_in_required', 'missing_main_user');
    return null;
  }

  if (!assertCachedSettingsMatchCurrentProduct(state.currentUser?.business_classification)) {
    clearSessionForProductMismatch();
    authTrace('validateCurrentSession result', { valid: false, reason: 'product_profile_mismatch' });
    publishAuthRuntimeStatus('sign_in_required', 'product_profile_mismatch');
    return null;
  }

  if (!session?.token) {
    authTrace('validateCurrentSession skipped', {
      reason: 'missing_backend_token',
      userId: state.currentUser?.id || null,
      lodge_id: state.lodgeId
    });
    publishAuthRuntimeStatus(state.isOnline ? 'sign_in_required' : 'offline_trusted', state.isOnline ? 'missing_backend_token' : 'offline_restore');
    return state.currentUser;
  }

  if (session.expires_at) {
    const expiryTs = new Date(session.expires_at).getTime();
    if (Number.isFinite(expiryTs) && expiryTs <= Date.now()) {
      console.warn('[AUTH] Offline session expired');
      state.replayAuthReady = false;
      state.currentUser = null;
      clearBackendSession();
      clearSessionNonce();
      bumpAuthSessionGeneration();
      publishAuthRuntimeStatus('sign_in_required', 'locally_expired_server_session');
      return null;
    }
  }

  // Don't block loading screen if IO is exhausted
  const onlineCheck = checkOnline();
  const timeout = new Promise((r) => setTimeout(() => r('timeout'), 3000));
  const result = await Promise.race([onlineCheck, timeout]);
  if (result === 'timeout' || !state.isOnline) {
    publishAuthRuntimeStatus(result === 'timeout' && state.isOnline ? 'validation_unavailable' : 'offline_trusted', result === 'timeout' ? 'reachability_check_timeout' : 'offline');
    return state.currentUser;
  }

  try {
    const rpcPromise = state.supabase.rpc('validate_app_session', {
      p_session_token: session.token
    });
    const rpcTimeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('validate_app_session timed out')), 5000)
    );
    const { data, error } = await Promise.race([rpcPromise, rpcTimeout]);
    if (error) throw error;

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      state.replayAuthReady = false;
      state.currentUser = null;
      clearBackendSession();
      clearSessionNonce();
      bumpAuthSessionGeneration();
      publishAuthRuntimeStatus('sign_in_required', 'server_session_missing_or_revoked');
      return null;
    }

    const rowLodgeId = normalizeLodgeId(row.lodge_id);
    if (
    row.session_type !== (session.session_type || 'desktop') ||
    rowLodgeId && rowLodgeId !== normalizeLodgeId(state.lodgeId))
    {
      state.replayAuthReady = false;
      state.currentUser = null;
      clearBackendSession();
      clearSessionNonce();
      bumpAuthSessionGeneration();
      publishAuthRuntimeStatus('sign_in_required', 'server_session_scope_mismatch');
      return null;
    }

    let businessClassification = state.currentUser?.business_classification || null;
    if (getRuntimeProductId() === HOSPITALITY_POS_PRODUCT_ID) {
      try {
        businessClassification = await verifyCloudPosBusinessAdmission(rowLodgeId || state.lodgeId, {
          user: state.currentUser
        });
      } catch (admissionError) {
        state.replayAuthReady = false;
        const code = String(admissionError?.code || '');
        if (code === 'BAR_LOCAL_AUTHORITY_REQUIRED' || code === 'product_profile_mismatch' || code === 'business_scope_mismatch') {
          clearSessionForProductMismatch();
          publishAuthRuntimeStatus('sign_in_required', code.toLowerCase());
          return null;
        }
        publishAuthRuntimeStatus('validation_unavailable', 'business_classification_unavailable');
        return state.currentUser;
      }
    }

    const refreshedUser = normalizeSessionUser({
      ...state.currentUser,
      id: row.id || state.currentUser.id,
      name: row.name || state.currentUser.name,
      email: row.email || state.currentUser.email,
      role: row.role || state.currentUser.role,
      lodge_id: row.lodge_id || state.currentUser.lodge_id || state.lodgeId,
      ...(businessClassification ? { business_classification: businessClassification } : {})
    });

    setCurrentUser(refreshedUser);
    upsertCachedUser(refreshedUser);
    await touchUserPresence({
      userId: refreshedUser.id,
      lodgeId: refreshedUser.lodge_id || state.lodgeId,
      sessionType: row.session_type || session.session_type || 'desktop',
      markSignIn: false
    });

    const stored = readSessionNonce();
    if (stored?.nonce) {
      const persisted = writeSessionNonce(refreshedUser, stored.nonce);
      if (!persisted) {
        authTrace('validateCurrentSession secure persistence unavailable', {
          userId: refreshedUser.id || null,
          lodge_id: state.lodgeId
        });
      }
    }

    // This reason is consumed by narrowly scoped IPC mutations that require
    // affirmative online validation, rather than a cached/offline identity.
    publishAuthRuntimeStatus('authenticated', 'server_validation_succeeded');
    return refreshedUser;
  } catch (error) {
    authTrace('validateCurrentSession failed', {
      message: error?.message || 'unknown_error',
      lodge_id: state.lodgeId
    });
    const errorCode = String(error?.code || '');
    publishAuthRuntimeStatus(state.isOnline ? 'validation_unavailable' : 'offline_trusted', errorCode ? `validation_error:${errorCode.slice(0, 48)}` : 'network_or_validation_error');
    return state.currentUser;
  }
}

/** @param {unknown} error @param {string} source @param {{generation?: number, actorId?: string|null, lodgeId?: string|null}|null|undefined} [requestContext] */
export async function reportAuthRequestFailure(error, source = 'protected_request', requestContext = getAuthRequestContext()) {
  if (!authRequestContextIsCurrent(requestContext)) return;
  const view = /** @type {{message?: unknown, code?: unknown}|null|undefined} */ (error);
  const code = String(view?.code || '');
  const message = String(view?.message || error || '');
  if (code === '42501' || /access denied|not allowed to perform|role does not have access|not authorized to/i.test(message)) {
    await validateCurrentSession();
    if (!authRequestContextIsCurrent(requestContext)) return;
    if (state.authRuntimeStatus.status === 'authenticated') {
      state.replayAuthReady = false;
      publishAuthRuntimeStatus('access_denied', `request_scope_denied:${source}`);
    }
    return;
  }
  if (code === '401' || code === 'PGRST301' || /not authenticated|valid app session|session (has )?(expired|been revoked)|invalid session/i.test(message)) {
    await validateCurrentSession();
  }
}
