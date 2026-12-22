import crypto from 'crypto'
import bcrypt from 'bcryptjs'
import { state } from '../state.js'
import { createInvoice } from './finance.js'
import { removeLocalCompanyProfile } from './profiles.js'
import { normalizeLodgeId } from './shared.js'
import {
  DEFAULT_OFFLINE_LEASE_DAYS,
  DEFAULT_SUBSCRIPTION_GRACE_DAYS,
  computeSubscriptionState,
  normalizePlanName
} from './subscriptionState.js'
import {
  requireAdmin,
  clearCache,
  refreshCache
} from './infrastructure.js'
import { buildUsageSummary, buildUsageWarning, getMonthWindowIso } from './usageSupport.js'
import { checkOnline } from './connectivity.js'
import { resolvePwaAccessUpdate } from './users.js'
import { ensureSupabaseAuthStaffUserReady } from './authUsers.js'
import { isMissingEntitlementRpcError } from './subscriptions.js'
import {
  normalizeSubscriptionPlan,
  getPlanUsageLimits,
  getNextSubscriptionPlan,
  MONTHLY_USAGE_RESET_COPY
} from '../../shared/subscriptionPlans.js'
import { normalizeSupportTickets } from '../../shared/supportThreads.js'
import {
  createResetPreviewBinding,
  GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE,
  isGovernedTestResetContractAbsentError
} from '../../shared/testResetGuard.js'
import { createTestResetRunner } from './testResetExecution.js'
import { createLoginFailureLimiter, createSerialisedTaskRunner, masterAdminBootstrapStatusFromCount } from '../commandCentralAuthorization.js'
import { inferLicenseProductId } from './licenseAssignmentCompatibility.js'
import { buildCompanyEvidencePack, loadCompaniesPage, loadCompanyEvidencePack } from './companyDirectory.js'

// ─── ADMIN: MASTER ADMIN ──────────────────────────────────────────────────────

const masterAdminLoginLimiter = createLoginFailureLimiter()

/** @typedef {Record<string, unknown>} AdminExpectedRecordView */
/** @typedef {{code?: string, message?: string, details?: unknown}|null|undefined} AdminDatabaseErrorExpectedView */
/** @typedef {{data?: AdminExpectedRecordView[]|null, count?: number|null, error?: {message: string}|null}} AdminCompanyStatsQueryExpectedView */
/** Expected caught-error projection only; arbitrary thrown values are not validated. @typedef {Error & {code?: string}} AdminThrownErrorExpectedView */

/** @param {string} email @param {string} password */
export async function checkMasterAdmin(email, password) {
  await checkOnline();
  if (!state.isOnline) {
    console.log('[MASTER] Connectivity ping reported offline — still attempting master_admins lookup (if service key is set)');
  }
  if (!state.adminDb) {
    return null;
  }
  let data, error;
  try {
    const queryPromise = requireAdmin().
      from('master_admins').
      select('*').
      eq('email', email.toLowerCase().trim()).
      limit(1);
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('master admin query timed out')), 5000)
    );
    const result = await Promise.race([queryPromise, timeoutPromise]);
    data = result.data;
    error = result.error;
  } catch (e) {
    console.warn('[MASTER] Admin lookup timed out:', (/** @type {AdminThrownErrorExpectedView} */ (e)).message);
    return null;
  }
  if (error) console.error('[MASTER] DB error during admin lookup:', error.message);
  const admin = data?.[0];
  if (admin) {
    const limit = masterAdminLoginLimiter.get(admin.email)
    if (limit.blocked) {
      const locked = new Error(`Master administrator sign-in is temporarily locked. Try again in ${Math.max(1, Math.ceil(limit.retryAfterMs / 60000))} minute(s).`)
      (/** @type {AdminThrownErrorExpectedView} */ (locked)).code = 'MASTER_ADMIN_LOCKED'
      throw locked
    }
  }
  const passwordMatch = admin ? bcrypt.compareSync(password, admin.password_hash) : false;
  if (error) return null;
  if (!admin) return null;
  if (!passwordMatch) {
    masterAdminLoginLimiter.recordFailure(admin.email)
    return null
  }
  masterAdminLoginLimiter.clear(admin.email)
  return {
    id: admin.id,
    name: admin.name || 'Master Admin',
    email: admin.email,
    role: 'super_admin',
    isMasterAdmin: true
  };
}

const masterBootstrapRunner = createSerialisedTaskRunner()

/**
 * Versioned bootstrap existence. Offline, a failed count query, or a
 * malformed count is `unknown` — never an invitation to initialise.
 * @returns {Promise<{version: number, status: 'present' | 'available' | 'unknown'}>}
 */
export async function getMasterAdminBootstrapStatus() {
  if (!state.isOnline) return masterAdminBootstrapStatusFromCount(null, { isOnline: false });
  try {
    const result = await requireAdmin().from('master_admins').select('id', { count: 'exact', head: true });
    return masterAdminBootstrapStatusFromCount(result, { isOnline: true });
  } catch {
    return masterAdminBootstrapStatusFromCount(null, { isOnline: true });
  }
}

/**
 * Compatibility boolean for legacy callers: true only on a verified
 * `present`. New code must use getMasterAdminBootstrapStatus() so that
 * `available` and `unknown` are never conflated as `false`.
 */
export async function masterAdminExists() {
  return (await getMasterAdminBootstrapStatus()).status === 'present';
}

/** @param {string} name @param {string} email @param {string} password */
export async function createMasterAdmin(name, email, password) {
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanName) throw new Error('Master admin name is required');
  if (!cleanEmail) throw new Error('Master admin email is required');
  if (!String(password || '')) throw new Error('Master admin password is required');
  if (String(password).length < 8) throw new Error('Master admin password must be at least 8 characters');
  // Existence, authorisation-to-initialise, insert, and audit run together
  // under one main-process lock (the app holds a single-instance lock), so
  // two setup attempts in this process cannot both pass the count check.
  // The cross-process singleton guarantee lives at the authority in the
  // bootstrap_master_admin RPC (advisory lock + empty-table check); when
  // that RPC is not deployed yet, setup fails closed below instead of
  // falling back to a racy direct insert.
  return masterBootstrapRunner.run(async () => {
    const status = await getMasterAdminBootstrapStatus();
    if (status.status === 'present') throw new Error('Master admin already exists');
    if (status.status !== 'available') {
      throw new Error('Master admin setup cannot be verified right now. Check the connection and try again; setup stays closed until the status is known.');
    }
    const password_hash = bcrypt.hashSync(password, 12);
    // CC02: serialised at the authority — the RPC advisory-locks and inserts
    // only when no master admin exists, so two processes racing setup
    // cannot both succeed (with the same or different emails).
    const { data, error } = await requireAdmin().rpc('bootstrap_master_admin', {
      p_email: cleanEmail,
      p_password_hash: password_hash,
      p_name: cleanName
    });
    if (error) {
      const message = String(error.message || '');
      if (error.code === '23505' || /master admin already exists|duplicate key|already exists/i.test(message)) {
        throw new Error('Master admin already exists');
      }
      if (error.code === 'PGRST202' || /bootstrap_master_admin|Could not find the function/i.test(message)) {
        throw new Error('Master admin setup is unavailable until the database bootstrap update is applied. Setup stays closed.');
      }
      throw new Error(message || 'Could not create the master admin');
    }
    if (!data) throw new Error('Master admin setup did not return an identity. Setup stays closed until the status is checked again.');
    let audit = { recorded: false, reason: 'audit_service_unavailable' };
    try {
      audit = await logAdminActivity(null, null, 'master_admin_bootstrapped', {
        entity_type: 'master_admin',
        entity_id: data,
        email: cleanEmail
      });
    } catch (auditError) {
      audit = { recorded: false, reason: 'audit_write_failed', error: (/** @type {AdminThrownErrorExpectedView} */ (auditError))?.message || 'audit write failed' };
    }
    return { success: true, id: data, audit };
  });
}

// ─── ADMIN: All Companies ──────────────────────────────────────────────────────

const COMPANY_SETTINGS_SELECT = 'lodge_id, lodge_name, company_name, business_type, property_type, operating_profile, city, country, email, phone, updated_at, setup_complete, trial_started_at, deleted';
const COMPANY_SETTINGS_LEGACY_SELECT = 'lodge_id, lodge_name, company_name, business_type, updated_at, trial_started_at';
const COMPANY_SETTINGS_MINIMAL_SELECT = 'lodge_id, lodge_name, company_name';

/** @param {AdminDatabaseErrorExpectedView} error */
function isSettingsColumnError(error) {
  const message = String(error?.message || error?.details || '').toLowerCase();
  return (message.includes('column') || message.includes('schema cache')) && message.includes('settings') && (
    message.includes('lodge_name') ||
    message.includes('company_name') ||
    message.includes('city') ||
    message.includes('country') ||
    message.includes('email') ||
    message.includes('phone') ||
    message.includes('business_type') ||
    message.includes('property_type') ||
    message.includes('operating_profile') ||
    message.includes('updated_at') ||
    message.includes('setup_complete') ||
    message.includes('trial_started_at') ||
    message.includes('deleted')
  );
}

/**
 * Expected projection from the company settings SELECT variants below. The
 * minimal and legacy SELECTs omit some fields, so properties stay optional;
 * database results are not runtime-validated here.
 * @typedef {{lodge_id?: unknown, lodge_name?: unknown, company_name?: unknown, business_type?: unknown, property_type?: unknown, city?: unknown, country?: unknown, email?: unknown, phone?: unknown, operating_profile?: unknown, updated_at?: string|null, trial_started_at?: string|null, setup_complete?: unknown, deleted?: unknown}} AdminCompanySettingsReadView
 */

/** @param {AdminCompanySettingsReadView} [row] */
function normalizeCompanySettingsRow(row = {}) {
  return {
    lodge_id: normalizeLodgeId(row.lodge_id),
    lodge_name: row.lodge_name || row.company_name || 'Unnamed company',
    company_name: row.company_name || row.lodge_name || 'Unnamed company',
    business_type: row.business_type || 'lodge',
    property_type: row.property_type || row.business_type || 'lodge',
    city: row.city || '',
    country: row.country || '',
    email: row.email || '',
    phone: row.phone || '',
    // Command Central needs this to present only the package and add-ons that
    // the authoritative catalogue will accept for a Bar versus restaurant.
    operating_profile: row.operating_profile && typeof row.operating_profile === 'object' ? row.operating_profile : {},
    updated_at: row.updated_at || row.trial_started_at || null,
    setup_complete: row.setup_complete !== false,
    trial_started_at: row.trial_started_at || null,
    deleted: row.deleted === true
  };
}

/** @param {ReturnType<typeof normalizeCompanySettingsRow>[]} [companies] */
function sortCompaniesByUpdatedAt(companies = []) {
  return [...companies].sort((a, b) => {
    const bTime = b.updated_at ? new Date(b.updated_at).getTime() : 0;
    const aTime = a.updated_at ? new Date(a.updated_at).getTime() : 0;
    return bTime - aTime;
  });
}

/** @param {ReturnType<typeof requireAdmin>} db @param {string} selectClause @param {boolean} [orderByUpdatedAt] */
async function queryCompanySettings(db, selectClause, orderByUpdatedAt = true) {
  let query = db.from('settings').select(selectClause).limit(1000);
  if (orderByUpdatedAt) {
    query = query.order('updated_at', { ascending: false });
  }
  return query;
}

/** @param {ReturnType<typeof requireAdmin>} db @returns {Promise<AdminCompanySettingsReadView[]>} */
async function loadCompanySettingsRows(db) {
  const attempts = [
    () => queryCompanySettings(db, COMPANY_SETTINGS_SELECT),
    () => queryCompanySettings(db, COMPANY_SETTINGS_LEGACY_SELECT),
    () => queryCompanySettings(db, COMPANY_SETTINGS_MINIMAL_SELECT, false),
    () => db.from('settings').select('*').limit(1000)
  ];
  let lastError = null;
  for (const attempt of attempts) {
    const { data, error } = await attempt();
    if (!error) return data || [];
    lastError = error;
    if (!isSettingsColumnError(error)) break;
  }
  throw new Error(lastError?.message || 'Could not load Command Central companies.');
}

export async function getAllCompanies() {
  if (!state.isOnline) throw new Error('Command Central companies require an online connection');
  const db = requireAdmin();
  const data = await loadCompanySettingsRows(db);
  return sortCompaniesByUpdatedAt((data || [])
    .map(normalizeCompanySettingsRow)
    .filter((/** @type {NormalizedCompanySettingsExpectedData} */ company) => company.lodge_id));
}

// CC07/CC08 wrappers: paging + evidence core lives in companyDirectory.js
// (electron-free, unit-testable); this domain injects the concrete
// settings selects/normalizer and the existing scoped stats/activity/audit
// readers.
/** @returns {import('./companyDirectory.js').CompanyDirectoryDeps} */
function companyDirectoryDeps() {
  return {
    fullSelect: COMPANY_SETTINGS_SELECT,
    legacySelect: COMPANY_SETTINGS_LEGACY_SELECT,
    minimalSelect: COMPANY_SETTINGS_MINIMAL_SELECT,
    normalizeRow: normalizeCompanySettingsRow,
    isSettingsColumnError
  };
}

/**
 * @param {{page?: unknown, pageSize?: unknown, page_size?: unknown, search?: unknown, deleted?: unknown, sort?: unknown, direction?: unknown}} [params]
 */
export async function getCompaniesPage(params = {}) {
  if (!state.isOnline) throw new Error('Command Central companies require an online connection');
  return loadCompaniesPage(requireAdmin(), params, companyDirectoryDeps());
}

export { buildCompanyEvidencePack };

/** @param {string} targetLodgeId */
export async function getCompanyEvidencePack(targetLodgeId) {
  if (!state.isOnline) throw new Error('Command Central evidence packs require an online connection');
  if (!targetLodgeId) throw new Error('Company lodge_id is required');
  return loadCompanyEvidencePack(requireAdmin(), targetLodgeId, {
    ...companyDirectoryDeps(),
    loadStats: (lodgeId) => getCompanyStats(lodgeId),
    loadActivity: (filters) => getActivityLogs(filters),
    recordAudit: (lodgeId, lodgeName, action, details) => logAdminActivity(lodgeId, lodgeName, action, details),
    generatedBy: state.currentUser?.email || null
  });
}

/** @param {string} lodgeId @param {AdminExpectedRecordView} updates */
async function updateCompanyRow(lodgeId, updates) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { error } = await requireAdmin().from('settings').update(updates).eq('lodge_id', lodgeId);
  if (error) throw error;
}

/** @param {string} lodgeId @param {AdminExpectedRecordView} [updates] */
export async function updateCompany(lodgeId, updates = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  if (String(updates?.reason || '').trim().length < 8) {
    throw new Error('A reason of at least 8 characters is required for company settings changes');
  }
  const payload = {
    ...(updates || {}),
    updates: updates?.updates || Object.fromEntries(Object.entries(updates || {}).filter(([key]) => !['lodge_id', 'actor_id', 'actor_email', 'operation_id', 'reason', 'expected_updated_at', 'updates'].includes(key))),
    lodge_id: lodgeId,
    actor_id: state.currentUser?.id || null,
    actor_email: state.currentUser?.email || null
  };
  const { data, error } = await requireAdmin().rpc('admin_update_company_settings', { p_payload: payload });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error(data?.error || 'Company settings update failed');
  return data;
}

/** @param {string} targetLodgeId */
export async function archiveCompany(targetLodgeId) {
  if (!targetLodgeId) throw new Error('Company lodge_id is required');
  await updateCompanyRow(targetLodgeId, { deleted: true, updated_at: new Date().toISOString() });
  const audit = await logAdminActivity(targetLodgeId, null, 'company_archived', {
    entity_type: 'company',
    entity_id: targetLodgeId
  });
  return { success: true };
}

/** @param {string} targetLodgeId */
export async function restoreCompany(targetLodgeId) {
  if (!targetLodgeId) throw new Error('Company lodge_id is required');
  await updateCompanyRow(targetLodgeId, { deleted: false, updated_at: new Date().toISOString() });
  const audit = await logAdminActivity(targetLodgeId, null, 'company_restored', {
    entity_type: 'company',
    entity_id: targetLodgeId
  });
  return { success: true, audit };
}

/** @param {AdminExpectedRecordView} [payload] */
export async function recordCommandCentralHealthRun(payload = {}) {
  const { data, error } = await requireAdmin().rpc('admin_record_command_central_health_run', {
    p_actor_id: payload.actor_id,
    p_actor_email: payload.actor_email || null,
    p_started_at: payload.started_at,
    p_completed_at: payload.completed_at,
    p_status: payload.status,
    p_results: Array.isArray(payload.results) ? payload.results : []
  })
  if (error) throw new Error(error.message)
  if (data?.ok === false) throw new Error(data.error || 'Could not record diagnostic run')
  return data
}

/** @param {number} [limit] */
export async function listCommandCentralHealthRuns(limit = 20) {
  const { data, error } = await requireAdmin().rpc('admin_list_command_central_health_runs', { p_limit: limit })
  if (error) throw new Error(error.message)
  return Array.isArray(data) ? data : []
}

/** @param {AdminExpectedRecordView} [payload] */
export async function applyCompanyLifecycle(payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  if (!payload || typeof payload !== 'object' || !String(payload.operation_id || '').trim()) {
    throw new Error('A stable operation ID is required for company lifecycle changes');
  }
  if (String(payload.reason || '').trim().length < 8) {
    throw new Error('Provide a lifecycle reason of at least 8 characters');
  }
  const { data, error } = await requireAdmin().rpc('admin_apply_company_lifecycle', { p_payload: payload });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error(data?.error || 'Company lifecycle operation failed');
  return data;
}

const COMPANY_PURGE_TABLES = [
'pos_order_items',
'inventory_stocktake_lines',
'supply_stocktake_lines',
'room_supply_stocktake_lines',
'refund_approval_log',
'invoice_delivery_log',
'financial_validation_runs',
'booking_charges',
'payments',
'invoices',
'room_supply_allocations',
'room_supply_room_stock',
'room_supply_movements',
'inventory_purchases',
'supply_purchases',
'pos_override_log',
'pos_orders',
'conference_bookings',
'pool_day_use',
'maintenance_tickets',
'room_rate_overrides',
'expenses',
'quotations',
'bookings',
'inventory_stocktakes',
'supply_stocktakes',
'room_supply_stocktakes',
'pos_menu_items',
'inventory_items',
'supply_items',
'outlets',
'rooms',
'customers',
'users',
'lodge_features',
'licenses',
'support_tickets',
'broadcasts',
'activity_logs'];

/** @param {AdminDatabaseErrorExpectedView} error */
function shouldIgnorePurgeDeleteError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  return code === '42P01' ||
  code === '42703' ||
  /relation .* does not exist/i.test(message) ||
  /column .* does not exist/i.test(message);
}

/** @param {ReturnType<typeof requireAdmin>} adminClient @param {string} tableName @param {string} targetLodgeId */
async function deleteLodgeScopedRows(adminClient, tableName, targetLodgeId) {
  const { count, error } = await adminClient.
  from(tableName).
  delete({ count: 'exact' }).
  eq('lodge_id', targetLodgeId);

  if (error) {
    if (shouldIgnorePurgeDeleteError(error)) return { table: tableName, deleted: 0, skipped: true };
    throw new Error(`Could not delete ${tableName}: ${error.message}`);
  }
  return { table: tableName, deleted: count || 0, skipped: false };
}

/** @param {string} targetLodgeId */
export async function permanentlyDeleteCompany(targetLodgeId) {
  const normalizedId = normalizeLodgeId(targetLodgeId);
  if (!normalizedId) throw new Error('Company lodge_id is required');
  await checkOnline();
  if (!state.isOnline) throw new Error('Requires internet connection');

  const adminClient = requireAdmin();
  const { data: company, error: lookupError } = await adminClient.
  from('settings').
  select('lodge_id, lodge_name, company_name').
  eq('lodge_id', normalizedId).
  maybeSingle();
  if (lookupError) throw new Error(lookupError.message);

  const deleted = [];
  for (const tableName of COMPANY_PURGE_TABLES) {
    deleted.push(await deleteLodgeScopedRows(adminClient, tableName, normalizedId));
  }

  const { count: settingsDeleted, error: settingsError } = await adminClient.
  from('settings').
  delete({ count: 'exact' }).
  eq('lodge_id', normalizedId);
  if (settingsError) throw new Error(`Could not delete settings: ${settingsError.message}`);
  deleted.push({ table: 'settings', deleted: settingsDeleted || 0, skipped: false });

  const local = removeLocalCompanyProfile(normalizedId);

  return {
    success: true,
    company: company || null,
    deleted,
    local,
    deleted_count: deleted.reduce((sum, entry) => sum + Number(entry.deleted || 0), 0)
  };
}

/** @param {string|null} [targetLodgeId] */
export async function repairDuplicateEventBookings(targetLodgeId = null) {
  await checkOnline();
  if (!state.isOnline) throw new Error('Requires internet connection');
  const normalizedId = targetLodgeId ? normalizeLodgeId(targetLodgeId) : null;
  const { data, error } = await requireAdmin().rpc('repair_duplicate_event_bookings', {
    p_lodge_id: normalizedId || null
  });
  if (error) throw new Error(error.message);
  return {
    success: true,
    repaired: Array.isArray(data) ? data : []
  };
}

/** @param {string} lodgeId */
export async function getCompanyUsers(lodgeId) {
  if (!state.isOnline) return [];
  const { data } = await requireAdmin().
  from('users').
  select('id, auth_user_id, name, email, role, status, lodge_id, created_at, pwa_enabled, pwa_password_set_at, pwa_disabled_reason, pwa_password_reset_by').
  eq('lodge_id', lodgeId).
  order('name');
  return data || [];
}

/** @param {string} targetLodgeId @param {string} userId @param {string} password */
export async function resetCompanyUserPassword(targetLodgeId, userId, password) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  if (!password || password.length < 6) throw new Error('Password must be at least 6 characters.');

  // CC09: re-resolve the immutable target inside the target lodge at
  // execution time; a stale or foreign-lodge user fails closed before any
  // hash or RPC dispatch (mirrors resetCompanyUserPin).
  const user = (await getCompanyUsers(targetLodgeId)).find((entry) => entry.id === userId);
  if (!user) throw new Error('Staff account not found.');

  const password_hash = bcrypt.hashSync(password, 10);
  const { data: result, error } = await requireAdmin().rpc('set_user_password', {
    p_id: userId,
    p_lodge_id: targetLodgeId,
    p_password_hash: password_hash
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not reset password');

  await ensureSupabaseAuthStaffUserReady(user, password, {
    adminClient: requireAdmin(),
    lodgeId: targetLodgeId
  });
  const audit = await logAdminActivity(targetLodgeId, null, 'company_user_password_reset', {
    entity_type: 'user',
    entity_id: userId,
    user_email: user?.email || null,
    user_role: user?.role || null
  });
  return { success: true, audit };
}

/** @param {string} targetLodgeId @param {string} userId @param {string} pin */
export async function resetCompanyUserPin(targetLodgeId, userId, pin) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const digits = String(pin || '').trim();
  if (!/^\d{4,6}$/.test(digits)) throw new Error('Staff PIN must be 4–6 digits.');

  const user = (await getCompanyUsers(targetLodgeId)).find((entry) => entry.id === userId);
  if (!user) throw new Error('Staff account not found.');
  if (String(user.status || 'active').toLowerCase() !== 'active') {
    throw new Error('PINs can only be reset on active staff accounts.');
  }

  // Hash lodge-side exactly like the lodge Staff screen does; the plaintext
  // PIN never leaves this call frame and is never logged or audited.
  const pin_hash = bcrypt.hashSync(digits, 10);
  const { data: result, error } = await requireAdmin().rpc('update_user_profile', {
    p_id: userId,
    p_lodge_id: targetLodgeId,
    payload: { pin_hash }
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not reset staff PIN');

  // The pin_hash change also fires the server staff_approval_pin_changed
  // audit trigger; this records the Command Central actor alongside it.
  const audit = await logAdminActivity(targetLodgeId, null, 'company_user_pin_reset', {
    entity_type: 'user',
    entity_id: userId,
    user_email: user?.email || null,
    user_role: user?.role || null
  });
  return { success: true, audit };
}

/** @param {string} targetLodgeId @param {string} userId @param {AdminExpectedRecordView} [payload] */
export async function updateCompanyUserPwaAccess(targetLodgeId, userId, payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');

  const user = (await getCompanyUsers(targetLodgeId)).find((entry) => entry.id === userId);
  if (!user) throw new Error('Staff account not found.');

  const pwaAccess = resolvePwaAccessUpdate(user, payload);
  if (!pwaAccess.requested) {
    return { success: true };
  }

  const { data: result, error } = await requireAdmin().rpc('set_user_pwa_access', {
    p_id: userId,
    p_lodge_id: targetLodgeId,
    p_enabled: pwaAccess.enabled,
    p_password_hash: pwaAccess.password_hash,
    p_disabled_reason: pwaAccess.disabled_reason,
    p_reset_by: state.currentUser?.id || null
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not update manager mobile app access');

  const audit = await logAdminActivity(targetLodgeId, null, 'company_user_pwa_access_updated', {
    entity_type: 'user',
    entity_id: userId,
    user_email: user.email || null,
    user_role: user.role || null,
    pwa_enabled: pwaAccess.enabled,
    pwa_disabled_reason: pwaAccess.disabled_reason,
    password_reset: Boolean(pwaAccess.password_hash)
  });
  return { success: true, audit };
}

// ─── ADMIN: ACTIVITY LOGS ──────────────────────────────────────────────────────

/** @param {string|null} targetLodgeId @param {string|null} targetLodgeName @param {string} action @param {AdminExpectedRecordView} [details] */
export async function logAdminActivity(targetLodgeId, targetLodgeName, action, details = {}) {
  if (!state.isOnline || !state.adminDb) return { recorded: false, reason: 'audit_service_unavailable' };
  const { entity_type, entity_id, ...rest } = details;
  const { error } = await state.adminDb.rpc('log_admin_audit', {
    p_lodge_id: targetLodgeId,
    p_lodge_name: targetLodgeName || null,
    p_action: action,
    p_actor_id: state.currentUser?.id || null,
    p_actor_email: state.currentUser?.email || null,
    p_entity_type: entity_type || null,
    p_entity_id: entity_id || null,
    p_details: rest
  });
  if (error) return { recorded: false, reason: 'audit_write_failed', error: error.message };
  return { recorded: true };
}

/** @param {AdminExpectedRecordView} [filters] */
export async function getActivityLogs(filters = {}) {
  if (!state.isOnline) throw new Error('Command Central audit history requires an online connection');
  const db = requireAdmin();
  const { data, error } = await db.rpc('get_command_central_audit_log', {
    p_lodge_id: filters.lodge_id || null,
    p_actor_id: filters.actor_id || null,
    p_action: filters.action || null,
    p_start: filters.start || null,
    p_end: filters.end || null,
    p_limit: filters.limit || 200,
    p_offset: filters.offset || 0
  });
  if (error) throw new Error(error.message);
  return data || [];
}

/** @param {AdminExpectedRecordView} [filters] */
export async function getAuditSummary(filters = {}) {
  if (!state.isOnline) throw new Error('Command Central audit summary requires an online connection');
  const db = requireAdmin();
  const { data, error } = await db.rpc('get_command_central_audit_summary', {
    p_start: filters.start || null,
    p_end: filters.end || null
  });
  if (error) throw new Error(error.message);
  return data || [];
}

// ─── ADMIN: COMPANY STATS ──────────────────────────────────────────────────────

/** @param {string} targetLodgeId */
export async function getCompanyStats(targetLodgeId) {
  if (!state.isOnline) throw new Error('Company statistics require an online connection');
  const db = requireAdmin();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
  const currentMonthWindow = getMonthWindowIso();
  const entitlement = await getAdminEntitlement(db, targetLodgeId).catch(async () =>
    (await import('./' + 'subscriptions.js')).getTrialStatus(targetLodgeId).catch(() => null)
  );
  const plan = normalizeSubscriptionPlan(entitlement?.plan || 'Starter');
  const limits = getPlanUsageLimits(plan);
  // CC06 open predicate shared by both ticket kinds: open/acknowledged/
  // in_progress are live work; resolved/closed are not. Maintenance was
  // previously counted with eq('status','open') only, which missed
  // acknowledged/in-progress maintenance work.
  const OPEN_TICKET_STATUSES = ['open', 'acknowledged', 'in_progress'];
  const [rooms, users, bookings, monthlyConfirmedBookings, monthlyCreatedBookings, latestCreatedBooking, latestCheckInBooking, expenses, maintenance, supportTickets] = await Promise.all([
  db.from('rooms').select('id', { count: 'exact', head: true }).eq('lodge_id', targetLodgeId),
  db.from('users').select('id', { count: 'exact', head: true }).eq('lodge_id', targetLodgeId),
  db.from('bookings').select('id', { count: 'exact', head: true }).eq('lodge_id', targetLodgeId).gte('created_at', thirtyDaysAgo),
  db.from('bookings').
  select('id', { count: 'exact', head: true }).
  eq('lodge_id', targetLodgeId).
  in('status', ['confirmed', 'checked_in', 'checked_out']).
  neq('is_exclusive_event', true).
  gte('check_in', currentMonthWindow.dateStart).
  lt('check_in', currentMonthWindow.dateEnd),
  db.from('bookings').
  select('id', { count: 'exact', head: true }).
  eq('lodge_id', targetLodgeId).
  in('status', ['confirmed', 'checked_in', 'checked_out']).
  neq('is_exclusive_event', true).
  gte('created_at', currentMonthWindow.start).
  lt('created_at', currentMonthWindow.end),
  db.from('bookings').
  select('created_at, check_in').
  eq('lodge_id', targetLodgeId).
  order('created_at', { ascending: false }).
  limit(1),
  db.from('bookings').
  select('created_at, check_in').
  eq('lodge_id', targetLodgeId).
  order('check_in', { ascending: false }).
  limit(1),
  db.from('expenses').select('amount').eq('lodge_id', targetLodgeId).gte('date', thirtyDaysAgo),
  db.from('maintenance_tickets').select('id', { count: 'exact', head: true }).eq('lodge_id', targetLodgeId).in('status', OPEN_TICKET_STATUSES),
  db.from('support_tickets').select('id', { count: 'exact', head: true }).eq('lodge_id', targetLodgeId).in('status', OPEN_TICKET_STATUSES)]
  );
  // Supabase returns PostgREST response objects for all nine independent
  // queries; this view types the fields consumed below without validating data.
  const statsQueries = /** @type {Array<[string, AdminCompanyStatsQueryExpectedView]>} */ ([
    ['rooms', rooms], ['users', users], ['bookings', bookings],
    ['monthly confirmed bookings', monthlyConfirmedBookings],
    ['monthly created bookings', monthlyCreatedBookings],
    ['latest booking activity', latestCreatedBooking],
    ['latest stay activity', latestCheckInBooking],
    ['expenses', expenses], ['maintenance', maintenance], ['support tickets', supportTickets]
  ])
  const queryFailures = statsQueries.filter(([, result]) => result?.error)
  if (queryFailures.length > 0) {
    throw new Error(`Company statistics are unavailable: ${queryFailures.map(([label, result]) => {
      // The preceding filter selects results with a truthy error; this view does not alter that existing path.
      // Supabase's query result is the concrete producer of this expected error shape.
      const failedResult = /** @type {{error: {message: string}}} */ (result);
      const queryError = failedResult.error;
      return `${label}: ${queryError.message}`;
    }).join('; ')}`);
  }
  const expenseTotal = (expenses.data || []).reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const latestBookingCreatedAt = latestCreatedBooking?.data?.[0]?.created_at || null;
  const latestBookingCheckIn = latestCheckInBooking?.data?.[0]?.check_in || null;
  const lastBookingDate = [latestBookingCreatedAt, latestBookingCheckIn].filter(Boolean).sort().reverse()[0] || null;
  const usage = {
    monthlyBookings: Number(monthlyConfirmedBookings.count || 0),
    targetMonthBookings: Number(monthlyConfirmedBookings.count || 0),
    creationMonthBookings: Number(monthlyCreatedBookings.count || 0),
    rooms: Number(rooms.count || 0),
    users: Number(users.count || 0)
  };
  const usageSummary = buildUsageSummary(plan, limits, usage, 'remote');
  return {
    rooms: rooms.count || 0,
    users: users.count || 0,
    bookings_30d: bookings.count || 0,
    monthly_confirmed_bookings: monthlyConfirmedBookings.count || 0,
    monthly_created_bookings: monthlyCreatedBookings.count || 0,
    plan,
    usage,
    usage_limits: limits,
    usage_status: {
      bookings: usageSummary.statuses.bookings,
      booking_target_month: usageSummary.statuses.bookingTargetMonth,
      booking_creation_month: usageSummary.statuses.bookingCreationMonth,
      rooms: usageSummary.statuses.rooms,
      users: usageSummary.statuses.users
    },
    warning: buildUsageWarning(usageSummary),
    recommendation: usageSummary.recommendation,
    // buildUsageSummary delegates recommendation construction to getPlanRecommendation.
    next_recommended_plan: (/** @type {{recommendedPlan?: string}|null} */ (usageSummary.recommendation))?.recommendedPlan || getNextSubscriptionPlan(plan),
    monthly_reset_copy: MONTHLY_USAGE_RESET_COPY,
    expenses_30d: expenseTotal,
    open_maintenance: maintenance.count || 0,
    open_support: supportTickets.count || 0,
    last_booking_date: lastBookingDate
  };
}

// ─── ADMIN: Licenses ───────────────────────────────────────────────────────────

/**
 * These views describe the fields selected by the license readers and returned
 * by the entitlement RPC. They are expected-data views, not runtime validation
 * of PostgREST JSON or compatibility-schema rows.
 * @typedef {{id: unknown, lodge_id: unknown, lodge_name: unknown, business_type: unknown, subscription_plan: unknown, payment_status: unknown, monthly_fee: unknown, currency: unknown, issued_at: unknown, expires_at: unknown, next_due_date: unknown, last_payment_date: unknown, notes: unknown, is_active: unknown, subscription_state?: unknown, license_key?: unknown, created_at?: unknown, updated_at?: unknown, product_id?: unknown, commercial_package_key?: unknown, commercial_catalog_version?: unknown, commercial_pricing_snapshot?: unknown, grace_period_days?: unknown, offline_lease_days?: unknown, _product_inferred?: unknown, _source?: unknown}} AdminLicenseExpectedData
 * @typedef {{status: unknown, payment_status: unknown, subscription_state?: unknown, access_allowed?: unknown, allowed?: unknown, lodge_id?: unknown, source_license_id?: unknown, license_id?: unknown, id?: unknown, lodge_name?: unknown, plan?: unknown, subscription_plan?: unknown, license_key?: unknown, source_license_key?: unknown, monthly_fee?: unknown, currency?: unknown, issued_at?: unknown, expires_at?: unknown, next_due_date?: unknown, last_payment_date?: unknown, notes?: unknown, created_at?: unknown, updated_at?: unknown, product_id?: unknown, commercial_package_key?: unknown, commercial_catalog_version?: unknown, commercial_pricing_snapshot?: unknown}} AdminEntitlementExpectedData
 * @typedef {{entitlement?: unknown}} AdminEntitlementEnvelopeExpectedData
 * @typedef {{lodge_id?: unknown, lodge_name?: unknown, company_name?: unknown, business_type?: unknown, property_type?: unknown}} AdminCompanyLicenseExpectedData
 * @typedef {{lodge_id?: unknown, lodge_name?: unknown, business_type?: unknown, expires_at?: unknown, notes?: unknown, subscription_plan?: unknown, payment_status?: unknown, monthly_fee?: unknown, currency?: unknown, next_due_date?: unknown, last_payment_date?: unknown, product_id?: unknown, commercial_package_key?: unknown, commercial_catalog_version?: unknown, commercial_pricing_snapshot?: unknown, grace_period_days?: unknown, offline_lease_days?: unknown}} AdminCreateLicenseExpectedData
 * @typedef {{operation_id: unknown, lodge_id: unknown, product_id: unknown, activation_reason: unknown, actor_id: unknown, actor_email: unknown, activated_by: unknown, license_id?: unknown, lodge_name?: unknown, business_type?: unknown, commercial_package_key?: unknown, subscription_plan?: unknown, payment_status?: unknown, monthly_fee?: unknown, currency?: unknown, selected_addon_keys?: unknown, expires_at?: unknown, next_due_date?: unknown, notes?: unknown}} AdminCommercialSubscriptionAssignmentExpectedData
 * @typedef {{license?: AdminCreateLicenseExpectedData, invoice?: unknown}} AdminSubscriptionContractExpectedData
 */

const LICENSE_SELECT = 'id, lodge_id, lodge_name, business_type, subscription_plan, subscription_state, payment_status, license_key, monthly_fee, currency, issued_at, expires_at, next_due_date, last_payment_date, notes, is_active, created_at, updated_at, product_id, commercial_package_key, commercial_catalog_version, commercial_pricing_snapshot';
const LICENSE_PRODUCT_COMPAT_SELECT = 'id, lodge_id, lodge_name, business_type, subscription_plan, subscription_state, payment_status, license_key, monthly_fee, currency, issued_at, expires_at, next_due_date, last_payment_date, notes, is_active, created_at, product_id, commercial_package_key, commercial_catalog_version, commercial_pricing_snapshot';
const LICENSE_LEGACY_SELECT = 'id, lodge_id, lodge_name, business_type, subscription_plan, payment_status, monthly_fee, currency, issued_at, expires_at, next_due_date, last_payment_date, notes, is_active';

/** @param {{message?: unknown}|null|undefined} error */
function isLicenseSchemaCompatibilityError(error) {
  return /column licenses\.(subscription_state|license_key|created_at|updated_at) does not exist/i.test(String(error?.message || ''));
}

function generateLicenseKey() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  /** @param {number} offset */
  const seg = (offset) => Array.from(bytes.slice(offset, offset + 4), (value) => chars[value % chars.length]).join('');
  return `BB-${seg(0)}-${seg(4)}-${seg(8)}`;
}

/** @param {unknown} data @returns {AdminEntitlementExpectedData|null} */
function coerceEntitlementPayload(data) {
  const row = /** @type {AdminEntitlementEnvelopeExpectedData|null|undefined} */ (Array.isArray(data) ? data[0] : data);
  if (!row || typeof row !== 'object') return null;
  return row.entitlement && typeof row.entitlement === 'object' ?
    /** @type {AdminEntitlementExpectedData} */ (row.entitlement) :
    /** @type {AdminEntitlementExpectedData} */ (row);
}

/** @param {unknown} value @returns {string|null} */
function normalizeLicenseLodgeId(value) {
  return normalizeLodgeId(value) || null;
}

/** @param {ReturnType<typeof requireAdmin>} db @param {string|null} targetLodgeId @returns {Promise<AdminEntitlementExpectedData|null>} */
async function getAdminEntitlement(db, targetLodgeId) {
  if (!targetLodgeId) return null;
  const { data, error } = await db.rpc('get_lodge_entitlement', { p_lodge_id: targetLodgeId });
  if (error) throw new Error(error.message);
  return coerceEntitlementPayload(data);
}

/** @param {AdminLicenseExpectedData} license @returns {AdminLicenseExpectedData} */
function normalizeLicenseRow(license) {
  const paymentStatus = license.payment_status || 'active';
  const computedState = computeSubscriptionState({
    payment_status: paymentStatus,
    next_due_date: license.next_due_date || null,
    expires_at: license.expires_at || null,
    is_active: license.is_active !== false,
    grace_period_days: license.grace_period_days || DEFAULT_SUBSCRIPTION_GRACE_DAYS
  });
  const storedState = String(license.subscription_state || '').toLowerCase();
  const subscriptionState = storedState && storedState !== 'expired' ? storedState : computedState;
  return {
    ...license,
    lodge_id: normalizeLicenseLodgeId(license.lodge_id),
    subscription_state: subscriptionState,
    payment_status: paymentStatus,
    subscription_plan: normalizePlanName(license.subscription_plan)
  };
}

/** @param {AdminEntitlementExpectedData|null} entitlement @param {AdminCompanyLicenseExpectedData|null|undefined} company @returns {AdminLicenseExpectedData|null} */
function licenseFromEntitlement(entitlement, company) {
  if (!entitlement) return null;
  const status = String(entitlement.status || '').toLowerCase();
  const subscriptionState = String(entitlement.subscription_state || '').toLowerCase();
  const paymentStatus = String(entitlement.payment_status || '').toLowerCase();
  const accessAllowed = entitlement.access_allowed === true || entitlement.allowed === true;
  const looksLicensed =
    ['licensed', 'active'].includes(status) ||
    ['licensed', 'active', 'trial', 'free', 'grace_period', 'overdue'].includes(subscriptionState) ||
    ['active', 'paid', 'trial', 'free', 'overdue'].includes(paymentStatus) ||
    accessAllowed;
  if (!looksLicensed) return null;
  const lodgeId = normalizeLicenseLodgeId(entitlement.lodge_id || company?.lodge_id);
  if (!lodgeId) return null;
  const licenseId = entitlement.source_license_id || entitlement.license_id || entitlement.id || `entitlement:${lodgeId}`;
  return normalizeLicenseRow({
    id: licenseId,
    lodge_id: lodgeId,
    lodge_name: entitlement.lodge_name || company?.lodge_name || company?.company_name || '',
    business_type: company?.business_type || 'lodge',
    subscription_plan: entitlement.plan || entitlement.subscription_plan || 'Starter',
    subscription_state: entitlement.subscription_state || 'active',
    payment_status: entitlement.payment_status || 'active',
    license_key: entitlement.license_key || entitlement.source_license_key || null,
    monthly_fee: Number(entitlement.monthly_fee || 0),
    currency: entitlement.currency || 'BWP',
    issued_at: entitlement.issued_at || null,
    expires_at: entitlement.expires_at || null,
    next_due_date: entitlement.next_due_date || null,
    last_payment_date: entitlement.last_payment_date || null,
    notes: entitlement.notes || null,
    is_active: true,
    created_at: entitlement.created_at || null,
    updated_at: entitlement.updated_at || null,
    product_id: inferLicenseProductId(company, entitlement),
    commercial_package_key: entitlement.commercial_package_key || null,
    commercial_catalog_version: entitlement.commercial_catalog_version || null,
    commercial_pricing_snapshot: entitlement.commercial_pricing_snapshot || null,
    _product_inferred: !entitlement.product_id,
    _source: 'entitlement'
  });
}

/** @param {ReturnType<typeof requireAdmin>} db @param {AdminLicenseExpectedData[]} licenses @returns {Promise<AdminLicenseExpectedData[]>} */
async function fillMissingLicensesFromEntitlements(db, licenses) {
  const companies = await getAllCompanies().catch(async () => {
    const { data, error } = await db.
      from('settings').
      select(COMPANY_SETTINGS_MINIMAL_SELECT).
      limit(500);
    if (error) throw new Error(error.message);
    return (data || []).map(normalizeCompanySettingsRow).filter((company) => company.lodge_id);
  });

  const companyByLodge = new Map((companies || []).map((company) => [normalizeLicenseLodgeId(company.lodge_id), company]));
  const merged = (licenses || []).map((license) => {
    if (!license?.lodge_id || license?.product_id || license.is_active === false) return license;
    const company = companyByLodge.get(normalizeLicenseLodgeId(license.lodge_id));
    if (!company) return license;
    return {
      ...license,
      product_id: inferLicenseProductId(company, license),
      _product_inferred: true,
      _source: 'legacy-license'
    };
  });
  const activeByAssignment = new Set(merged.
    filter((license) => license?.lodge_id && license?.product_id && license.is_active !== false).
    map((license) => `${normalizeLicenseLodgeId(license.lodge_id)}::${String(license.product_id).toLowerCase()}`));

  const targets = (companies || []).filter((company) => {
    const lodgeId = normalizeLicenseLodgeId(company?.lodge_id);
    const productId = inferLicenseProductId(company);
    return lodgeId && !activeByAssignment.has(`${lodgeId}::${productId}`);
  });
  if (targets.length === 0) return merged;

  const entitlementRows = await Promise.allSettled(targets.map(async (company) => {
    const entitlement = await getAdminEntitlement(db, normalizeLicenseLodgeId(company.lodge_id));
    return licenseFromEntitlement(entitlement, company);
  }));
  const synthesized = entitlementRows.
    filter((result) => result.status === 'fulfilled' && result.value).
    map((result) => /** @type {AdminLicenseExpectedData} */ (
      /** @type {PromiseFulfilledResult<AdminLicenseExpectedData|null>} */ (result).value
    ));
  synthesized.forEach((license) => {
    const lodgeId = normalizeLicenseLodgeId(license.lodge_id);
    const company = companyByLodge.get(lodgeId);
    const productId = inferLicenseProductId(company, license);
    const key = `${lodgeId}::${productId}`;
    if (lodgeId && !activeByAssignment.has(key)) {
      activeByAssignment.add(key);
      merged.push(license);
    }
  });
  return merged;
}

export async function getLicenses() {
  if (!state.isOnline) throw new Error('Command Central licenses require an online connection');
  const db = requireAdmin();
  let { data, error } = /** @type {{data: AdminLicenseExpectedData[]|null, error: {message: string}|null}} */ (await db.
    from('licenses').
    select(LICENSE_SELECT).
    order('issued_at', { ascending: false }).
    limit(500));
  if (error && isLicenseSchemaCompatibilityError(error)) {
    const productCompat = await db.
      from('licenses').
      select(LICENSE_PRODUCT_COMPAT_SELECT).
      order('issued_at', { ascending: false }).
      limit(500);
    data = (productCompat.data || []).map((row) => ({ ...row, updated_at: null }));
    error = productCompat.error;
  }
  if (error && isLicenseSchemaCompatibilityError(error)) {
    const fallback = await db.
      from('licenses').
      select(LICENSE_LEGACY_SELECT).
      order('issued_at', { ascending: false }).
      limit(500);
    data = (fallback.data || []).map((row) => ({
      ...row,
      subscription_state: row.payment_status || 'active',
      license_key: /** @type {{license_key?: unknown}} */ (row).license_key || null,
      created_at: null,
      updated_at: null
    }));
    error = fallback.error;
  }
  if (error) throw new Error(error.message);
  const normalized = (data || []).map(normalizeLicenseRow);
  return fillMissingLicensesFromEntitlements(db, normalized);
}

/** @param {AdminCreateLicenseExpectedData} input */
export async function createLicense({ lodge_id, lodge_name, business_type, expires_at, notes, subscription_plan, payment_status, monthly_fee, currency, next_due_date, last_payment_date, product_id, commercial_package_key, commercial_catalog_version, commercial_pricing_snapshot }) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  if (!lodge_id) throw new Error('createLicense requires a valid lodge_id');
  const normalizedPlan = normalizePlanName(subscription_plan);

  for (let attempt = 0; attempt < 5; attempt++) {
    const license_key = generateLicenseKey();
    const { data, error } = await requireAdmin().from('licenses').insert({
      lodge_id,
      license_key,
      lodge_name: lodge_name || '',
      business_type: business_type || 'lodge',
      expires_at: expires_at || null,
      notes: notes || null,
      subscription_plan: normalizedPlan,
      payment_status: payment_status || 'active',
      monthly_fee: Number(monthly_fee || 0),
      currency: currency || 'BWP',
      next_due_date: next_due_date || null,
      last_payment_date: last_payment_date || null,
      is_active: true,
      product_id: product_id || null,
      commercial_package_key: commercial_package_key || null,
      commercial_catalog_version: commercial_catalog_version || null,
      commercial_pricing_snapshot: commercial_pricing_snapshot || null
    }).select().single();
    if (!error) return data;
    if (String(error.message || '').toLowerCase().includes('license_key')) continue;
    throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error)).message);
  }

  throw new Error('Could not generate a unique license key. Please try again.');
}

/** @param {ReturnType<typeof requireAdmin>} db @param {unknown} licenseId @param {{product_id?: unknown, commercial_package_key?: unknown}} [source] */
async function persistCommercialIdentity(db, licenseId, source = {}) {
  if (!licenseId || !source.product_id || !source.commercial_package_key) return;
  const { error } = await db.from('licenses').update({
    product_id: source.product_id,
    commercial_package_key: source.commercial_package_key
  }).eq('id', licenseId);
  if (error) throw new Error(error.message);
}

/** @param {AdminExpectedRecordView} [payload] */
export async function assignCommercialSubscription(payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection')
  if (!String(payload.operation_id || '').trim()) throw new Error('A stable operation ID is required for subscription assignment')
  const { data, error } = await requireAdmin().rpc('admin_governed_assign_commercial_subscription', {
    p_payload: payload
  })
  if (error) throw new Error(error.message)
  if (data?.success === false) throw new Error(data.error || 'Could not save commercial subscription assignment')
  if (data?.status === 'pending_remediation' || data?.pending_remediation === true) return data
  if (!data?.license_id) throw new Error('Commercial subscription assignment returned no license identifier')
  return data
}

/** @param {AdminSubscriptionContractExpectedData} [input] */
export async function issueSubscriptionContract({ license = {}, invoice = null } = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const normalizedPlan = normalizePlanName(license.subscription_plan);
  const payload = {
    lodge_id: license.lodge_id || null,
    lodge_name: license.lodge_name || '',
    business_type: license.business_type || 'lodge',
    expires_at: license.expires_at || null,
    notes: license.notes || null,
    subscription_plan: normalizedPlan,
    payment_status: license.payment_status || 'active',
    monthly_fee: Number(license.monthly_fee || 0),
    currency: license.currency || 'BWP',
    next_due_date: license.next_due_date || null,
    last_payment_date: license.last_payment_date || null,
    grace_period_days: license.grace_period_days || DEFAULT_SUBSCRIPTION_GRACE_DAYS,
    offline_lease_days: license.offline_lease_days || DEFAULT_OFFLINE_LEASE_DAYS,
    product_id: license.product_id || null,
    commercial_package_key: license.commercial_package_key || null,
    create_invoice: !!invoice,
    invoice: invoice ?
    {
      ...invoice,
      package_name: normalizedPlan
    } :
    null
  };

  try {
    const { data, error } = await requireAdmin().rpc('issue_subscription_contract', {
      p_payload: payload
    });
    if (error) throw error;
    if (data?.success === false) throw new Error(data.error || 'Could not create subscription');
    await persistCommercialIdentity(requireAdmin(), data?.license_id || data?.license?.id, license);
    return data;
  } catch (error) {
    if (!isMissingEntitlementRpcError(error)) throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error)).message);
    console.warn('[License] issue_subscription_contract RPC not available, falling back to direct insert:', (/** @type {AdminThrownErrorExpectedView} */ (error)).message);
  }

  const createdLicense = await createLicense({
    ...license,
    subscription_plan: normalizedPlan
  });
  let createdInvoice = null;
  if (invoice) {
    createdInvoice = await createInvoice({
      ...invoice,
      license_id: createdLicense?.id || null,
      package_name: normalizedPlan
    });
  }
  return {
    success: true,
    license: createdLicense,
    invoice: createdInvoice
  };
}

/** @param {string} id @param {AdminExpectedRecordView} updates */
export async function updateLicense(id, updates) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const db = requireAdmin();
  const update = { ...(updates || {}) };
  if (Object.prototype.hasOwnProperty.call(update, 'subscription_plan')) {
    update.subscription_plan = normalizePlanName(update.subscription_plan);
  }
  const contractFields = new Set([
    'lodge_id',
    'lodge_name',
    'business_type',
    'subscription_plan',
    'payment_status',
    'monthly_fee',
    'currency',
    'expires_at',
    'next_due_date',
    'last_payment_date',
    'notes',
    'product_id',
    'commercial_package_key'
  ]);
  const shouldUseSubscriptionRpc = Object.keys(update).some((key) => contractFields.has(key));
  if (shouldUseSubscriptionRpc) {
    try {
      const { data, error } = await db.rpc('update_subscription_contract', {
        p_license_id: id,
        p_payload: update
      });
      if (error) throw error;
      if (data?.success === false) throw new Error(data.error || 'Could not update subscription');
      await persistCommercialIdentity(db, id, update);
      return { success: true };
    } catch (error) {
      if (!isMissingEntitlementRpcError(error)) throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error)).message);
      console.warn('[License] update_subscription_contract RPC not available, falling back to direct update:', (/** @type {AdminThrownErrorExpectedView} */ (error)).message);
    }
  }
  const { error } = await db.from('licenses').update(update).eq('id', id);
  if (error) throw new Error(error.message);
  return { success: true };
}

/** @param {string} id */
export async function deleteLicense(id) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { error } = await requireAdmin().from('licenses').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return { success: true };
}

// ─── ADMIN: BILLING ────────────────────────────────────────────────────────────

/** @param {string} id @param {AdminExpectedRecordView} data */
export async function updateLicenseBilling(id, data) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const update = { ...data };
  if (Object.prototype.hasOwnProperty.call(update, 'subscription_plan')) {
    update.subscription_plan = normalizePlanName(update.subscription_plan);
  }
  try {
    const { data: result, error } = await requireAdmin().rpc('update_subscription_contract', {
      p_license_id: id,
      p_payload: update
    });
    if (error) throw error;
    if (result?.success === false) throw new Error(result.error || 'Could not update subscription');
    return { success: true };
  } catch (error) {
    if (!isMissingEntitlementRpcError(error)) throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error)).message);
    console.warn('[License] update_subscription_contract RPC not available, falling back to direct update:', (/** @type {AdminThrownErrorExpectedView} */ (error)).message);
  }
  const { error } = await requireAdmin().from('licenses').update(update).eq('id', id);
  if (error) throw new Error(error.message);
  return { success: true };
}

export async function getOverdueLicenses() {
  if (!state.isOnline) throw new Error('Overdue license data requires an online connection');
  const today = new Date().toISOString().split('T')[0];
  const { data, error } = await requireAdmin().
  from('licenses').
  select('id, lodge_id, lodge_name, subscription_plan, payment_status, next_due_date, is_active, monthly_fee, currency').
  lt('next_due_date', today).
  neq('payment_status', 'free').
  eq('is_active', true).
  limit(200);
  if (error) throw new Error(error.message);
  return data || [];
}

// ─── ADMIN: SUPPORT TICKETS ────────────────────────────────────────────────────

/** @param {string} [surface] */
function getSupportAuthor(surface = 'desktop') {
  // The account snapshot is read as an expected display view, not validated.
  const user = /** @type {AdminExpectedRecordView} */ (state.currentUser || {});
  const isCommandCentral = user?.isMasterAdmin || String(user?.role || '').toLowerCase() === 'super_admin';
  return {
    sender_type: isCommandCentral ? 'command_central' : surface,
    sender_name: user?.name || user?.email || (isCommandCentral ? 'Command Central' : 'Front desk'),
    sender_role: user?.role || (isCommandCentral ? 'super_admin' : 'front desk'),
    sender_user_id: user?.id || '',
    sender_surface: isCommandCentral ? 'command_central' : surface
  };
}

/** @param {AdminExpectedRecordView[]} [tickets] */
async function attachSupportMessages(tickets = []) {
  if (!tickets.length) return [];
  try {
    const ids = tickets.map((ticket) => ticket.id).filter(Boolean);
    if (!ids.length) return normalizeSupportTickets(tickets);
    const { data, error } = await requireAdmin().
    from('support_ticket_messages').
    select('*').
    in('ticket_id', ids).
    order('created_at', { ascending: true });
    if (error) throw error;
    /** @type {Map<unknown, AdminExpectedRecordView[]>} */
    const byTicket = new Map();
    (data || []).forEach((message) => {
      const list = byTicket.get(message.ticket_id) || [];
      list.push(message);
      byTicket.set(message.ticket_id, list);
    });
    return normalizeSupportTickets(tickets.map((ticket) => ({
      ...ticket,
      messages: byTicket.get(ticket.id) || ticket.messages || []
    })));
  } catch (error) {
    throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error))?.message || 'Support ticket messages are unavailable');
  }
}

/** @param {AdminExpectedRecordView} [filters] */
export async function getSupportTickets(filters = {}) {
  if (!state.isOnline) throw new Error('Support tickets require an online connection');
  let q = requireAdmin().from('support_tickets').select('id, lodge_id, lodge_name, title, description, status, priority, category, created_at, updated_at');
  if (filters.status) q = q.eq('status', filters.status);
  if (filters.priority) q = q.eq('priority', filters.priority);
  if (filters.lodge_id) q = q.eq('lodge_id', filters.lodge_id);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return attachSupportMessages(data || []);
}

/** @param {AdminExpectedRecordView} input */
export async function createSupportTicket({ lodge_id, lodge_name, title, description, category, priority }) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const targetLodgeId = lodge_id || state.lodgeId;
  const author = getSupportAuthor('desktop');
  if (!state.adminDb) {
    // initDatabase creates the client before its online probe; resetState clears both client and online state.
    const { data, error } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('create_support_ticket', {
      payload: {
        lodge_id: targetLodgeId,
        lodge_name: lodge_name || null,
        title,
        description,
        category: category || 'General',
        priority: priority || 'Normal',
        source: 'desktop_support_modal',
        ...author,
        requester_name: author.sender_name,
        requester_role: author.sender_role,
        requester_user_id: author.sender_user_id,
        requester_surface: author.sender_surface
      }
    });
    if (error) throw new Error(error.message);
    if (data?.success === false) throw new Error(data.error || 'Could not create support request');
    return { success: true, id: data?.id || null };
  }
  // Use the admin client when available (Command Central machine) to bypass RLS.
  const { data, error } = await state.adminDb.
  from('support_tickets').
  insert({
    lodge_id: targetLodgeId,
    lodge_name: lodge_name || null,
    title,
    description,
    category: category || 'General',
    priority: priority || 'Normal',
    status: 'open'
  }).
  select('id').
  single();
  if (error) throw new Error(error.message);
  if (data?.id) {
    // PostgREST query builders are thenable via await but do not implement
    // .catch — chain it and every ticket creation on an adminDb machine throws
    // "catch is not a function" AFTER the ticket already exists. try/catch
    // around await is the safe fire-and-forget shape here.
    try {
      await state.adminDb.from('support_ticket_messages').insert({
        ticket_id: data.id,
        lodge_id: targetLodgeId,
        body: description,
        ...author,
        metadata: { source: 'desktop_support_modal' }
      });
    } catch {}
  }
  return { success: true, id: data?.id || null };
}

/** @param {number} [limit] */
export async function getLodgeSupportTickets(limit = 20) {
  if (!state.isOnline) return [];
  const { data, error } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('get_lodge_support_tickets', {
    p_lodge_id: state.lodgeId,
    p_limit: Math.min(Math.max(Number(limit) || 20, 1), 100)
  });
  if (error) throw new Error(error.message);
  return normalizeSupportTickets(data);
}

/** @param {string} id */
export async function getLodgeSupportTicketById(id) {
  if (!id || !state.isOnline) return null;
  const tickets = await getLodgeSupportTickets(100);
  return tickets.find((ticket) => ticket.id === id) || null;
}

/** @param {string} id @param {string} [audience] @param {string|null} [messageId] */
export async function markLodgeSupportTicketRead(id, audience = 'front_desk', messageId = null) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data, error } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('mark_lodge_support_ticket_read', {
    p_ticket_id: id,
    p_lodge_id: state.lodgeId,
    p_audience: audience,
    p_message_id: messageId || null
  });
  if (error) throw new Error(error.message);
  if (data?.success === false) throw new Error(data.error || 'Could not update inbox read state');
  return data || { success: true };
}

/** @param {string} id @param {AdminExpectedRecordView} [updates] */
export async function updateLodgeSupportTicket(id, updates = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data, error } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('update_lodge_support_ticket', {
    p_ticket_id: id,
    p_lodge_id: state.lodgeId,
    p_status: updates.status || null,
    p_admin_notes: Object.prototype.hasOwnProperty.call(updates, 'admin_notes') ?
    updates.admin_notes :
    null
  });
  if ((error?.message || data?.error || '').toLowerCase().includes('invalid request status') && String(updates.status || '').toLowerCase() === 'closed') {
    const retry = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('update_lodge_support_ticket', {
      p_ticket_id: id,
      p_lodge_id: state.lodgeId,
      p_status: 'resolved',
      p_admin_notes: Object.prototype.hasOwnProperty.call(updates, 'admin_notes') ?
      updates.admin_notes :
      null
    });
    if (retry.error) throw new Error(retry.error.message);
    if (retry.data?.success === false) throw new Error(retry.data.error || 'Could not update request');
    return { success: true, status: 'resolved' };
  }
  if (error) throw new Error(error.message);
  if (data?.success === false) throw new Error(data.error || 'Could not update request');
  return { success: true };
}

/** @param {string} id @param {AdminExpectedRecordView} [payload] */
export async function addLodgeSupportTicketMessage(id, payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const author = getSupportAuthor('desktop');
  const { data, error } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('add_lodge_support_ticket_message', {
    p_ticket_id: id,
    p_lodge_id: state.lodgeId,
    p_body: payload.body || payload.message || '',
    p_sender_type: payload.sender_type || author.sender_type,
    p_sender_name: payload.sender_name || author.sender_name,
    p_sender_role: payload.sender_role || author.sender_role,
    p_sender_user_id: payload.sender_user_id || author.sender_user_id,
    p_sender_surface: payload.sender_surface || author.sender_surface,
    p_metadata: payload.metadata || {},
    p_status: payload.status || null
  });
  if ((error?.message || data?.error || '').toLowerCase().includes('invalid request status') && String(payload.status || '').toLowerCase() === 'closed') {
    const retry = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).rpc('add_lodge_support_ticket_message', {
      p_ticket_id: id,
      p_lodge_id: state.lodgeId,
      p_body: payload.body || payload.message || '',
      p_sender_type: payload.sender_type || author.sender_type,
      p_sender_name: payload.sender_name || author.sender_name,
      p_sender_role: payload.sender_role || author.sender_role,
      p_sender_user_id: payload.sender_user_id || author.sender_user_id,
      p_sender_surface: payload.sender_surface || author.sender_surface,
      p_metadata: payload.metadata || {},
      p_status: 'resolved'
    });
    if (retry.error) throw new Error(retry.error.message);
    if (retry.data?.success === false) throw new Error(retry.data.error || 'Could not send reply');
    return { success: true, status: 'resolved' };
  }
  if (error) throw new Error(error.message);
  if (data?.success === false) throw new Error(data.error || 'Could not send reply');
  return { success: true };
}

/** @param {string} id @param {AdminExpectedRecordView} updates */
export async function updateSupportTicket(id, updates) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const payload = { ...updates, updated_at: new Date().toISOString() };
  if (updates.status === 'resolved' && !updates.resolved_at) {
    payload.resolved_at = new Date().toISOString();
  }
  const { error } = await requireAdmin().from('support_tickets').update(payload).eq('id', id);
  if (error) throw new Error(error.message);
  const note = Object.prototype.hasOwnProperty.call(updates || {}, 'admin_notes') ?
  String(updates.admin_notes || '').trim() :
  '';
  if (note) {
    const { data: ticket } = await requireAdmin().
    from('support_tickets').
    select('id,lodge_id').
    eq('id', id).
    maybeSingle();
    const author = getSupportAuthor('command_central');
    if (ticket?.lodge_id) {
      // Same builder rule as createSupportTicket above: await in try/catch,
      // never .catch() on the builder itself.
      try {
        await requireAdmin().from('support_ticket_messages').insert({
          ticket_id: id,
          lodge_id: ticket.lodge_id,
          body: note,
          ...author,
          // CC10: admin notes are internal-only and must never surface in
          // lodge/customer views (column exists after 20261215123000; the
          // fire-and-forget catch above keeps pre-deploy behaviour).
          visibility: 'internal',
          metadata: { source: 'command_central_update' }
        });
      } catch {}
    }
  }
  return { success: true };
}

/** @param {string} id @param {AdminExpectedRecordView} [payload] */
export async function addSupportTicketMessage(id, payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const ticketLodgeId = payload.lodge_id || (await requireAdmin().
  from('support_tickets').
  select('lodge_id').
  eq('id', id).
  maybeSingle()).data?.lodge_id;
  if (!ticketLodgeId) throw new Error('Request not found');
  const author = getSupportAuthor('command_central');
  // CC10: internal notes use the isolated note RPC only. There is no
  // fallback to the customer reply path — if the note contract is not
  // deployed yet the call refuses and the draft stays retained, so a
  // private note can never leak into the customer-visible thread.
  if (payload.visibility === 'internal') {
    const noteOperationId = String(payload.operation_id || '').trim() || null;
    const { data: noteData, error: noteError } = await requireAdmin().rpc('add_support_ticket_internal_note', {
      p_ticket_id: id,
      p_lodge_id: ticketLodgeId,
      p_body: payload.body || payload.message || '',
      p_sender_name: author.sender_name,
      p_sender_role: author.sender_role,
      p_sender_user_id: author.sender_user_id,
      p_sender_surface: author.sender_surface,
      ...(noteOperationId ? { p_operation_id: noteOperationId } : {})
    });
    if (noteError) {
      if (/add_support_ticket_internal_note|PGRST202|Could not find the function/i.test(String(noteError.message || '')) || noteError.code === 'PGRST202') {
        throw new Error('Internal notes are unavailable until the database support update is applied. Your draft is kept — nothing was sent to the customer.');
      }
      throw new Error(noteError.message);
    }
    if (noteData?.success === false) throw new Error(noteData.error || 'Could not save internal note');
    return { success: true, internal: true, ...(noteData?.replayed ? { replayed: true } : {}), ...(noteData?.message_id ? { message_id: noteData.message_id } : {}) };
  }
  // CC10: forward the renderer's stable operation ID to the deployed
  // 11-argument contract (20260805100000_support_inbox_operation_id_
  // idempotency.sql). A replay with the same ID and payload resolves to the
  // original message instead of duplicating it. A missing contract must
  // fail closed because a retry without the ID would lose replay protection.
  // A requested 'closed' status is
  // never silently downgraded to 'resolved' on this surface.
  const operationId = String(payload.operation_id || '').trim() || null;
  const messageParams = {
    p_ticket_id: id,
    p_lodge_id: ticketLodgeId,
    p_body: payload.body || payload.message || '',
    p_sender_type: payload.sender_type || author.sender_type,
    p_sender_name: payload.sender_name || author.sender_name,
    p_sender_role: payload.sender_role || author.sender_role,
    p_sender_user_id: payload.sender_user_id || author.sender_user_id,
    p_sender_surface: payload.sender_surface || author.sender_surface,
    p_metadata: payload.metadata || {},
    p_status: payload.status || null
  };
  const { data, error } = await requireAdmin().rpc('add_lodge_support_ticket_message', operationId
    ? { ...messageParams, p_operation_id: operationId }
    : messageParams);
  if (operationId && error && /p_operation_id|PGRST202|does not exist/i.test(String(error.message || ''))) {
    throw new Error('Safe support replies require the database support update. Your draft is kept; ask an administrator to verify the update before retrying.');
  }
  if (error) throw new Error(error.message);
  if (data?.success === false) throw new Error(data.error || 'Could not send reply');
  return { success: true, ...(data?.replayed ? { replayed: true } : {}), ...(data?.message_id ? { message_id: data.message_id } : {}) };
}

/**
 * CC10: archive/restore are audited status transitions, never deletes.
 * Archive: any non-archived case -> 'archived' (leaves live queues).
 * Restore: 'archived' -> 'open' only. Both require an explicit reason
 * (>= 8 chars, audit-logged without message bodies/secrets).
 * @param {string} id @param {string} reason @param {'archive'|'restore'} mode
 */
async function transitionSupportTicketArchive(id, reason, mode) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 8) throw new Error(`Give an ${mode === 'archive' ? 'archive' : 'restore'} reason of at least 8 characters.`);
  if (!LEAD_OWNER_UUID_PATTERN.test(String(id || '').trim())) throw new Error('A valid support case is required.');
  const db = requireAdmin();
  const { data: ticket, error: readError } = await db.from('support_tickets').select('id, lodge_id, lodge_name, title, status').eq('id', id).maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!ticket) throw new Error('Request not found');
  const current = String(ticket.status || '').toLowerCase();
  if (mode === 'archive' && current === 'archived') throw new Error('This case is already archived.');
  if (mode === 'restore' && current !== 'archived') throw new Error('Only an archived case can be restored.');
  const nextStatus = mode === 'archive' ? 'archived' : 'open';
  const { data: updated, error } = await db.from('support_tickets')
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', ticket.status)
    .select('id,status')
    .single();
  if (error || !updated) {
    throw new Error(error ? error.message : 'This case changed since it was loaded. Refresh Support and try again.');
  }
  const audit = await logAdminActivity(ticket.lodge_id, ticket.lodge_name, mode === 'archive' ? 'support_ticket_archived' : 'support_ticket_restored', {
    entity_type: 'support_ticket',
    entity_id: id,
    from_status: ticket.status,
    to_status: nextStatus,
    reason: cleanReason
  });
  return { success: true, id, status: nextStatus, audit };
}

/** @param {string} id @param {string} reason */
export async function archiveSupportTicket(id, reason) {
  return transitionSupportTicketArchive(id, reason, 'archive');
}

/** @param {string} id @param {string} reason */
export async function restoreSupportTicket(id, reason) {
  return transitionSupportTicketArchive(id, reason, 'restore');
}

/** @param {string} id */
export async function deleteSupportTicket(id) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { error } = await requireAdmin().from('support_tickets').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return { success: true };
}

// ─── ADMIN: BROADCASTS ────────────────────────────────────────────────────────

export async function getBroadcasts() {
  if (!state.isOnline) throw new Error('Command Central broadcasts require an online connection');
  const { data, error } = await requireAdmin().from('broadcasts').select('id, title, message, is_active, expires_at, created_at, updated_at').order('created_at', { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getActiveBroadcasts() {
  if (!state.isOnline) return [];
  const now = new Date().toISOString();
  const { data } = await (/** @type {NonNullable<typeof state.supabase>} */ (state.supabase)).
  from('broadcasts').
  select('id, title, message, is_active, expires_at, created_at, updated_at').
  eq('is_active', true).
  or(`expires_at.is.null,expires_at.gt.${now}`).
  order('created_at', { ascending: false }).
  limit(100);
  return data || [];
}

/** @param {AdminExpectedRecordView} input */
export async function createBroadcast({ title, message, expires_at }) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data: result, error } = await requireAdmin().rpc('create_broadcast', {
    payload: {
      title,
      message,
      expires_at: expires_at || null,
      is_active: true
    }
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not create broadcast');
  return result;
}

/** @param {string} id @param {AdminExpectedRecordView} updates */
export async function updateBroadcast(id, updates) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data: result, error } = await requireAdmin().rpc('update_broadcast', {
    p_id: id,
    payload: updates || {}
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not update broadcast');
  return { success: true };
}

/** @param {string} id */
export async function deleteBroadcast(id) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data: result, error } = await requireAdmin().rpc('delete_broadcast', {
    p_id: id
  });
  if (error) throw new Error(error.message);
  if (!result?.success) throw new Error(result?.error || 'Could not delete broadcast');
  return { success: true };
}

// ─── ADMIN: FEATURE FLAGS ──────────────────────────────────────────────────────

/** @param {unknown} reason @param {string} [action] */
function requireCommercialOverrideReason(reason, action = 'override') {
  const normalized = String(reason || '').trim()
  if (normalized.length < 8) throw new Error(`A ${action} reason of at least 8 characters is required`)
  return normalized
}

/** @param {string} targetLodgeId @param {string|null} [productId] */
export async function getCommercialEntitlementOverrides(targetLodgeId, productId) {
  if (!state.isOnline) throw new Error('Commercial entitlement overrides require an online connection')
  const { data, error } = await requireAdmin().rpc('get_commercial_entitlement_overrides', {
    p_lodge_id: targetLodgeId,
    p_product_id: productId || null
  })
  if (error) throw new Error(error.message)
  return Array.isArray(data) ? data : []
}

/** @param {string} targetLodgeId @param {string} productId @param {string} targetPackageKey @param {string|null} [referenceDate] */
export async function getCommercialTransitionPreview(targetLodgeId, productId, targetPackageKey, referenceDate = null) {
  if (!state.isOnline) throw new Error('Commercial transition preview requires an online connection')
  const { data, error } = await requireAdmin().rpc('get_commercial_transition_preview', {
    p_lodge_id: targetLodgeId,
    p_product_id: productId,
    p_target_package_key: targetPackageKey,
    p_reference_date: referenceDate || new Date().toISOString().slice(0, 10)
  })
  if (error) throw new Error(error.message)
  if (data?.success === false) throw new Error(data.error || 'Could not preview the package transition')
  return data
}

/** @param {AdminExpectedRecordView} [payload] */
export async function setCommercialEntitlementOverride(payload = {}) {
  if (!state.isOnline) throw new Error('Commercial entitlement overrides require an online connection')
  const reason = requireCommercialOverrideReason(payload.reason)
  const { data, error } = await requireAdmin().rpc('admin_set_commercial_entitlement_override', {
    p_payload: {
      ...payload,
      operation_id: String(payload.operation_id || '').trim() || crypto.randomUUID(),
      reason
    }
  })
  if (error) throw new Error(error.message)
  if (data?.success === false) throw new Error(data.error || 'Could not save the commercial entitlement override')
  return data
}

/** @param {AdminExpectedRecordView} [payload] */
export async function revokeCommercialEntitlementOverride(payload = {}) {
  if (!state.isOnline) throw new Error('Commercial entitlement overrides require an online connection')
  const reason = requireCommercialOverrideReason(payload.reason, 'revoke')
  const { data, error } = await requireAdmin().rpc('admin_revoke_commercial_entitlement_override', {
    p_payload: {
      ...payload,
      operation_id: String(payload.operation_id || '').trim() || crypto.randomUUID(),
      reason
    }
  })
  if (error) throw new Error(error.message)
  if (data?.success === false) throw new Error(data.error || 'Could not revoke the commercial entitlement override')
  return data
}

/** @param {AdminExpectedRecordView} [payload] */
export async function applyCommercialUserRemediation(payload = {}) {
  if (!state.isOnline) throw new Error('Commercial user remediation requires an online connection')
  const reason = requireCommercialOverrideReason(payload.reason, 'remediation')
  const { data, error } = await requireAdmin().rpc('admin_apply_commercial_user_remediation', {
    p_payload: {
      ...payload,
      operation_id: String(payload.operation_id || '').trim() || crypto.randomUUID(),
      reason,
      keep_user_ids: Array.isArray(payload.keep_user_ids) ? payload.keep_user_ids : []
    }
  })
  if (error) throw new Error(error.message)
  if (data?.success === false) throw new Error(data.error || 'Could not apply the commercial user remediation')
  return data
}

/** @param {string} targetLodgeId */
export async function getLodgeFeatures(targetLodgeId) {
  if (!state.isOnline) throw new Error('Lodge feature overrides require an online connection');
  const { data, error } = await requireAdmin().
  from('lodge_features').
  select('feature_name, enabled, reason, expires_at, review_at, granted_at, granted_by, updated_at').
  eq('lodge_id', targetLodgeId);
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getScheduledReleases() {
  if (!state.isOnline) throw new Error('Requires internet connection')
  const db = requireAdmin()
  const { data, error } = await db.rpc('get_scheduled_releases')
  if (error) throw new Error(error.message)
  return data || []
}

export async function expireOverdueFeatures() {
  if (!state.isOnline) throw new Error('Feature expiry requires a verified connection. No expiry check was run.')
  const db = requireAdmin()
  const { data, error } = await db.rpc('expire_overdue_features')
  if (error) throw new Error(error.message || 'Feature expiry outcome could not be verified. Review feature status before retrying.')
  if (!Number.isSafeInteger(data) || data < 0) throw new Error('Feature expiry outcome is unknown. Review feature status before retrying.')
  return data
}

/** @param {string} targetLodgeId @param {string} featureName @param {boolean} enabled @param {AdminExpectedRecordView} [metadata] */
export async function setLodgeFeature(targetLodgeId, featureName, enabled, metadata = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  try {
    const { data, error } = await requireAdmin().rpc('set_subscription_feature_override', {
      p_lodge_id: targetLodgeId,
      p_feature_name: featureName,
      p_enabled: enabled !== false,
      p_reason: metadata?.reason || null,
      p_expires_at: metadata?.expires_at || null,
      p_review_at: metadata?.review_at || null,
      p_granted_by: state.currentUser?.id || null
    });
    if (error) throw error;
    if (data?.success === false) throw new Error(data.error || 'Could not save feature override');
  } catch (error) {
    if (isMissingEntitlementRpcError(error)) {
      throw new Error('The authoritative feature-override contract is unavailable. No feature change was made. Deploy the required migration before retrying.');
    }
    throw new Error((/** @type {AdminThrownErrorExpectedView} */ (error)).message);
  }
  const audit = await logAdminActivity(targetLodgeId, null, 'feature_override_set', {
    entity_type: 'feature',
    entity_id: featureName,
    feature_name: featureName,
    enabled: enabled !== false,
    reason: metadata?.reason || null,
    expires_at: metadata?.expires_at || null,
    review_at: metadata?.review_at || null
  });
  return { success: true, audit };
}

/** @param {string} targetLodgeId @param {string} featureName */
export async function clearLodgeFeature(targetLodgeId, featureName) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  try {
    const { data, error } = await requireAdmin().rpc('clear_subscription_feature_override', {
      p_lodge_id: targetLodgeId,
      p_feature_name: featureName
    });
    if (error) throw error;
    if (data?.success === false) throw new Error(data.error || 'Could not clear feature override');
  } catch (error) {
    if (isMissingEntitlementRpcError(error)) {
      throw new Error('The authoritative feature-override contract is unavailable. No feature change was made. Deploy the required migration before retrying.');
    }
    throw new Error((/** @type {{message?: string}} */ (error)).message);
  }
  const audit = await logAdminActivity(targetLodgeId, null, 'feature_override_cleared', {
    entity_type: 'feature',
    entity_id: featureName,
    feature_name: featureName
  });
  return { success: true, audit };
}

export async function getAllLodgeFeatures() {
  if (!state.isOnline) throw new Error('Lodge feature overrides require an online connection');
  const { data, error } = await requireAdmin().from('lodge_features').
  select('id, lodge_id, feature_key, enabled, created_at, updated_at').
  order('lodge_id').
  limit(500);
  if (error) throw new Error(error.message);
  return data || [];
}

// ─── ADMIN: TEST RESET ────────────────────────────────────────────────────────
// CC24: previews are bound in this trusted service to actor, disposable
// target, mode, days, affected counts, revision, audit identity and expiry.
// Governed previews additionally carry a server preview id/digest for the
// exact target set; pre-deployment diagnostics bindings carry neither and
// can never execute. Execution consumes the binding synchronously in
// testResetExecution.js before any await, re-derives counts/audit identity
// and refuses (zero mutations) when anything changed. Bindings are
// single-use and live only in main-process memory; the renderer can never
// mint or resurrect one.

const resetPreviewBindings = new Map();
const RESET_PREVIEW_BINDING_LIMIT = 50;

/** @param {number} nowMs */
function pruneResetPreviewBindings(nowMs) {
  for (const [id, binding] of resetPreviewBindings) {
    if (Date.parse(binding.expiresAt) <= nowMs) resetPreviewBindings.delete(id);
  }
  while (resetPreviewBindings.size > RESET_PREVIEW_BINDING_LIMIT) {
    const oldest = resetPreviewBindings.keys().next().value;
    if (oldest === undefined) break;
    resetPreviewBindings.delete(oldest);
  }
}

/** @param {AdminExpectedRecordView} data @returns {string} */
function resetPreviewRevision(data) {
  return `${data?.mode || ''}|${data?.cutoff || ''}`;
}

/** @param {string} targetLodgeId @param {AdminExpectedRecordView} [payload] */
async function callTestDataResetPreviewRpc(targetLodgeId, payload = {}) {
  const { data, error } = await requireAdmin().rpc('get_test_data_reset_preview', {
    p_lodge_id: targetLodgeId,
    p_mode: payload?.mode || 'full_demo_reset',
    p_days: Number(payload?.days || 30)
  });
  if (error) throw new Error(error.message);
  if (data?.success === false) throw new Error(data.error || 'Could not preview test reset');
  return data;
}

/** Latest audit identity for a target; a failed read fails the preview closed. @param {string} targetLodgeId */
async function latestTestResetAuditIdentity(targetLodgeId) {
  const rows = await getTestDataResetAudit(targetLodgeId, 1);
  const latest = Array.isArray(rows) ? rows[0] : null;
  return latest ? `${latest.id || ''}|${latest.created_at || ''}` : 'audit:none';
}

/**
 * Governed preview creation (server-side preview record binding the exact
 * target set). Only a contract-absence error is recoverable by the caller
 * as diagnostics mode; every other refusal is precise and final.
 * @param {string} targetLodgeId @param {AdminExpectedRecordView} payload @param {string|null} actorId @param {string} actorEmail
 */
async function callGovernedTestResetPreviewRpc(targetLodgeId, payload, actorId, actorEmail) {
  const { data, error } = await requireAdmin().rpc('cc_create_test_reset_preview', {
    p_payload: {
      lodge_id: targetLodgeId,
      actor_id: actorId,
      actor_email: actorEmail,
      mode: payload?.mode || 'full_demo_reset',
      days: Number(payload?.days || 30),
      reason: String(payload?.reason || '').trim()
    }
  });
  if (error) {
    const wrapped = /** @type {Error & {code?: string}} */ (new Error(error.message));
    wrapped.code = error.code;
    throw wrapped;
  }
  if (data?.success === false) throw new Error(data.error || 'Could not preview test reset');
  return data;
}

/** @param {string} targetLodgeId @param {AdminExpectedRecordView} [payload] */
export async function getTestDataResetPreview(targetLodgeId, payload = {}) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const actorId = state.currentUser?.id || null;
  const actorEmail = state.currentUser?.email || payload?.actor_email || '';
  const mode = payload?.mode || 'full_demo_reset';
  const days = Number(payload?.days || 30);

  /** @type {AdminExpectedRecordView|null} */
  let governed = null;
  try {
    governed = await callGovernedTestResetPreviewRpc(targetLodgeId, payload, actorId, actorEmail);
  } catch (error) {
    // Contract absent (migration not deployed yet): retain masked legacy
    // diagnostics only. The issued binding carries no server preview
    // identity, so execution stays unavailable (see runner guard).
    if (!isGovernedTestResetContractAbsentError(/** @type {{code?: unknown, message?: unknown}} */ (error))) throw error;
  }

  if (governed) {
    // A failed audit read blocks issuance: no binding, no execution path.
    const auditIdentity = await latestTestResetAuditIdentity(targetLodgeId);
    const binding = createResetPreviewBinding({
      id: crypto.randomUUID(),
      actorId,
      targetId: targetLodgeId,
      mode: governed?.mode || mode,
      days,
      counts: governed?.counts || {},
      revision: `${governed?.mode || mode}|${governed?.cutoff || ''}`,
      auditIdentity,
      previewId: governed?.preview_id || null,
      previewDigest: governed?.preview_digest || null,
      governedContractAvailable: true
    });
    pruneResetPreviewBindings(Date.now());
    resetPreviewBindings.set(binding.id, binding);
    return { ...governed, reset_preview_binding: binding, governed_contract_available: true };
  }

  const data = await callTestDataResetPreviewRpc(targetLodgeId, payload);
  const auditIdentity = await latestTestResetAuditIdentity(targetLodgeId);
  const binding = createResetPreviewBinding({
    id: crypto.randomUUID(),
    actorId,
    targetId: targetLodgeId,
    mode: data?.mode || mode,
    days,
    counts: data?.counts || data?.deleted_counts || {},
    revision: resetPreviewRevision(data),
    auditIdentity,
    previewId: null,
    previewDigest: null,
    governedContractAvailable: false
  });
  pruneResetPreviewBindings(Date.now());
  resetPreviewBindings.set(binding.id, binding);
  return {
    ...data,
    reset_preview_binding: binding,
    governed_contract_available: false,
    governed_contract_absent: true,
    governed_contract_error: GOVERNED_TEST_RESET_CONTRACT_ABSENT_MESSAGE
  };
}

/**
 * Wrap a Supabase RPC error preserving its code for contract-absence checks.
 * @param {{message: string, code?: string}} error
 * @returns {Error & {code?: string}}
 */
function wrapRpcError(error) {
  const wrapped = /** @type {Error & {code?: string}} */ (new Error(error.message));
  wrapped.code = error.code;
  return wrapped;
}

// Single governed execution path (see domains/testResetExecution.js).
// The binding is consumed synchronously inside the runner before any
// await; the legacy reset_test_data RPC is never dispatched from here,
// and audit/receipt writes happen inside the governed server transaction
// (no separate non-atomic activity log after dispatch).
const runGovernedTestReset = createTestResetRunner({
  bindings: resetPreviewBindings,
  isOnline: () => Boolean(state.isOnline),
  getActorId: () => state.currentUser?.id || null,
  recheckPreview: async (targetLodgeId, payload) => {
    // Main-layer drift recheck (counts/revision/audit identity). The
    // governed server transaction additionally locks and rechecks the
    // exact previewed target set authoritatively.
    const freshPreview = await callTestDataResetPreviewRpc(targetLodgeId, payload);
    const auditIdentity = await latestTestResetAuditIdentity(targetLodgeId);
    return {
      counts: freshPreview?.counts || freshPreview?.deleted_counts || {},
      revision: resetPreviewRevision(freshPreview),
      auditIdentity
    };
  },
  verifyElevation: ({ binding, payload, actorId }) => {
    // The IPC handler verifies the elevation gate and injects actor
    // identity + fresh_auth_at; direct domain callers without that
    // trusted injection fail closed here.
    const bindingView = /** @type {AdminExpectedRecordView} */ (binding);
    const injectedActor = String(payload?.actor_id || '');
    const freshMs = Date.parse(String(payload?.fresh_auth_at || ''));
    const now = Date.now();
    if (!injectedActor || injectedActor !== String(actorId || '') || injectedActor !== String(bindingView.actorId || '')
      || !Number.isFinite(freshMs) || freshMs < now - 15 * 60 * 1000 || freshMs > now + 60 * 1000) {
      throw new Error('Fresh Command Central elevation is required for a test reset. Re-authenticate and preview again. No reset was performed.');
    }
  },
  dispatchGovernedReset: async ({ targetLodgeId, payload, binding, operationId }) => {
    const bindingView = /** @type {AdminExpectedRecordView} */ (binding);
    const { data, error } = await requireAdmin().rpc('cc_run_governed_test_reset', {
      p_payload: {
        operation_id: operationId,
        preview_id: bindingView.previewId || null,
        preview_digest: bindingView.previewDigest || null,
        lodge_id: targetLodgeId,
        mode: payload?.mode || bindingView.mode || 'full_demo_reset',
        days: Number(payload?.days || bindingView.days || 30),
        reason: String(payload?.reason || '').trim(),
        confirmation: payload?.confirmation || '',
        actor_id: payload?.actor_id || state.currentUser?.id || null,
        actor_email: payload?.actor_email || state.currentUser?.email || '',
        fresh_auth_at: payload?.fresh_auth_at || null
      }
    });
    if (error) throw wrapRpcError(error);
    return data || {};
  },
  lookupReceipt: async ({ operationId, previewId, targetLodgeId, payload }) => {
    const { data, error } = await requireAdmin().rpc('cc_get_test_reset_receipt', {
      p_payload: {
        operation_id: operationId,
        preview_id: previewId,
        lodge_id: targetLodgeId,
        actor_id: payload?.actor_id || state.currentUser?.id || null,
        actor_email: payload?.actor_email || state.currentUser?.email || '',
        fresh_auth_at: payload?.fresh_auth_at || null
      }
    });
    if (error) throw wrapRpcError(error);
    if (!data || data?.success === false || data?.found !== true) return null;
    return data;
  },
  refreshAfterCommit: async (targetLodgeId) => {
    // Post-commit cache refresh is reported, never swallowed: the reset is
    // already committed remotely, so a refresh failure means "committed plus
    // refresh pending", not a retryable reset.
    if (!targetLodgeId || targetLodgeId !== state.lodgeId) return 'skipped';
    clearCache('bookings');
    clearCache('customers');
    clearCache('quotations');
    clearCache('expenses');
    clearCache('posOrders');
    clearCache('maintenance');
    const settled = await Promise.allSettled([
      refreshCache('bookings'),
      refreshCache('customers'),
      refreshCache('quotations'),
      refreshCache('expenses'),
      refreshCache('posOrders'),
      refreshCache('maintenance')]
    );
    return settled.every((entry) => entry.status === 'fulfilled') ? 'ok' : 'pending';
  },
  operationIdFactory: () => crypto.randomUUID()
});

/** @param {string} targetLodgeId @param {AdminExpectedRecordView} [payload] */
export async function runTestDataReset(targetLodgeId, payload = {}) {
  return runGovernedTestReset(targetLodgeId, payload);
}

/** @param {string} targetLodgeId @param {number} [limit] */
export async function getTestDataResetAudit(targetLodgeId, limit = 20) {
  if (!state.isOnline) return [];
  const { data, error } = await requireAdmin().rpc('get_test_data_reset_audit', {
    p_lodge_id: targetLodgeId,
    p_limit: Number(limit || 20)
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data : [];
}

// ─── ADMIN: MARKETING LEADS ──────────────────────────────────────────────────

/** @param {{status?: unknown, stage?: unknown, interest?: unknown, follow_up_before?: unknown, limit?: unknown}} [filters] */
export async function getMarketingLeads(filters = {}) {
  if (!state.isOnline) return [];
  const db = requireAdmin();
  let query = db.from('marketing_leads').select('*').order('created_at', { ascending: false });
  if (filters.status) {
    query = query.eq('status', filters.status);
  }
  if (filters.stage) {
    query = query.eq('stage', filters.stage);
  }
  if (filters.interest) {
    query = query.eq('interest', filters.interest);
  }
  if (filters.follow_up_before) {
    query = query.lte('follow_up_at', filters.follow_up_before);
  }
  if (filters.limit) {
    query = query.limit(Number(filters.limit));
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data : [];
}

/** @param {string} id @param {string} status */
export async function updateMarketingLeadStatus(id, status) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const { data, error } = await requireAdmin()
    .from('marketing_leads')
    .update({ status, stage: status })
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}

const LEAD_OWNER_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * CC11: lead CRM update. Owner/currency/expected_version edits route
 * through the versioned update_lead_crm overload (optimistic lock at the
 * authority) and fail closed while that RPC is undeployed; plain
 * stage/notes/value edits keep the legacy direct-update path so existing
 * deployments keep working until the CC11 migration is applied.
 * @param {string} id @param {AdminExpectedRecordView} fields
 */
export async function updateLeadCrm(id, fields) {
  if (!state.isOnline) throw new Error('Requires internet connection');
  const has = (/** @type {string} */ key) => Object.prototype.hasOwnProperty.call(fields || {}, key)
  if (has('owner_id') || has('currency') || has('expected_version')) {
    let currency = null
    if (has('currency') && fields.currency !== undefined) {
      const rawCurrency = fields.currency === null ? '' : String(fields.currency).trim().toUpperCase()
      if (rawCurrency && !/^[A-Z]{3}$/.test(rawCurrency)) throw new Error('Currency must be a 3-letter code (for example BWP).')
      currency = rawCurrency || null
    }
    let ownerId = null
    let clearOwner = false
    if (has('owner_id')) {
      if (fields.owner_id === null || fields.owner_id === '') clearOwner = true
      else {
        const candidate = String(fields.owner_id).trim()
        if (!LEAD_OWNER_UUID_PATTERN.test(candidate)) throw new Error('Choose a valid lead owner from the list.')
        ownerId = candidate
      }
    }
    let expectedVersion = null
    if (has('expected_version') && fields.expected_version !== undefined && fields.expected_version !== null) {
      const parsed = Number(fields.expected_version)
      if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('Refresh the lead before saving your edits.')
      expectedVersion = parsed
    }
    const db = requireAdmin()
    if (expectedVersion === null) {
      const { data: current, error: currentError } = await db.from('marketing_leads').select('crm_version').eq('id', id).single()
      if (currentError) {
        if (/crm_version|column/i.test(String(currentError.message || ''))) {
          throw new Error('Lead owner/currency storage is unavailable until the database lead update is applied. Your draft is kept; stage and notes can still be saved by reopening without owner/currency changes.')
        }
        throw new Error('That lead no longer exists. Refresh Leads before saving.')
      }
      if (!current) throw new Error('That lead no longer exists. Refresh Leads before saving.')
      expectedVersion = Number.isSafeInteger(current.crm_version) ? current.crm_version : null
    }
    const { data: newVersion, error } = await db.rpc('update_lead_crm', {
      p_lead_id: id,
      p_stage: fields.stage ?? null,
      p_follow_up_at: fields.follow_up_at ?? null,
      p_sales_notes: fields.sales_notes ?? null,
      p_estimated_value: fields.estimated_value ?? null,
      p_probability: fields.probability ?? null,
      p_lost_reason: fields.lost_reason ?? null,
      p_converted_lodge_id: fields.converted_lodge_id ?? null,
      p_owner_id: ownerId,
      p_clear_owner: clearOwner,
      p_currency: currency,
      p_expected_version: expectedVersion
    })
    if (error) {
      const message = String(error.message || '')
      if (/LEAD_VERSION_CONFLICT/i.test(message) || error.code === '40001') {
        throw new Error('This lead changed since you opened it. Refresh the lead and re-apply your edits — nothing was overwritten.')
      }
      if (error.code === 'PGRST202' || /Could not find the function|p_expected_version|p_owner_id|p_currency|PGRST204/i.test(message)) {
        throw new Error('Lead owner/currency storage is unavailable until the database lead update is applied. Your draft is kept; stage and notes can still be saved by reopening without owner/currency changes.')
      }
      throw new Error(message || 'Could not save the lead')
    }
    void newVersion
    const { data: row, error: rowError } = await db.from('marketing_leads').select('*').eq('id', id).single()
    if (rowError) throw new Error(rowError.message)
    return row
  }
  const update = {}
  if (fields.stage !== undefined) { update.stage = fields.stage; update.status = fields.stage }
  if (fields.follow_up_at !== undefined) update.follow_up_at = fields.follow_up_at
  if (fields.sales_notes !== undefined) update.sales_notes = fields.sales_notes
  if (fields.estimated_value !== undefined) update.estimated_value = fields.estimated_value
  if (fields.probability !== undefined) update.probability = fields.probability
  if (fields.lost_reason !== undefined) update.lost_reason = fields.lost_reason
  if (fields.converted_lodge_id !== undefined) update.converted_lodge_id = fields.converted_lodge_id
  const { data, error } = await requireAdmin()
    .from('marketing_leads')
    .update(update)
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data
}

export async function getSalesPipelineSummary() {
  if (!state.isOnline) return []
  const { data, error } = await requireAdmin().rpc('get_sales_pipeline_summary')
  if (error) throw new Error(error.message)
  return Array.isArray(data) ? data : []
}
