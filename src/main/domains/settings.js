import { randomUUID } from 'crypto';
import fs from 'fs';
import {
  mergeOperatingProfileWithLockedHospitalityMode,
  normalizePropertyType,
  propertyTypeToBusinessType,
  resolveLockedPropertyType
} from '../../shared/propertyTypes.js';
import { BAR_LOCAL_SETUP_MESSAGE, BAR_LOCAL_SETUP_REQUIRED, isLocalBarSetupRequest } from '../../shared/barLocalCompanySetup.js';
import { state } from '../state.js';
import { readAuthCache, upsertCachedUser, writeAuthCache } from './authCache.js';
import {
  clearActivityLog
} from './misc.js';
import {
  createAppError,
  isBackendAuthSchemaError,
  isUuid,
  normalizeEmail,
  normalizeLodgeId
} from './shared.js';
import {
  clearBackendSession,
  clearCache,
  clearSessionNonce,
  createUser,
  ensureDir,
  ensureSupabaseAuthStaffUserReady,
  findLodgeUserByEmail,
  readCache,
  readSyncQueue,
  refreshAllCaches,
  runAuthHealthCheck,
  writeCache,
  writeFailedSyncQueue,
  writeSyncQueue
} from './infrastructure.js';
import { checkOnline } from './connectivity.js';
import {
  PROFILE_STATUS,
  ensureProfileCacheFiles,
  getActiveProfile,
  getProfileCacheDir,
  getProfiles,
  persistLegacyLodgeId,
  profileLabelFromSettings,
  readProfilesRegistry,
  sanitizeProfile,
  setRuntimeActiveProfile,
  updateProfileMetadata,
  writeProfilesRegistry
} from './profiles.js';

const DEFAULT_SETTINGS = {
  lodge_name: '',
  company_name: '',
  address: '',
  city: '',
  country: 'Botswana',
  phone: '',
  email: '',
  website: '',
  vat_number: '',
  vat_enabled: false,
  vat_rate: 0,
  currency: 'P',
  logo: '',
  business_type: 'lodge',
  property_type: 'lodge',
  assistant_enabled: false,
  setup_complete: false,
  operating_profile: {}
};
const SETTINGS_QUERY_TIMEOUT_MS = 15000;
const SETTINGS_BACKGROUND_REFRESH_TIMEOUT_MS = 10000;
const SETTINGS_SAVE_TIMEOUT_MS = 15000;
let settingsRefreshInFlight = null;

async function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      error.code = 'settings_save_timeout';
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function getDefaultSettings() {
  return {
    ...DEFAULT_SETTINGS,
    lodge_id: state.lodgeId || null
  };
}

async function getRemoteSettingsRecord(targetLodgeId = state.lodgeId) {
  const queryPromise = state.supabase.from('settings').select('*').eq('lodge_id', targetLodgeId).maybeSingle();
  const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('settings query timeout')), SETTINGS_QUERY_TIMEOUT_MS));
  let result = await Promise.race([queryPromise, timeoutPromise]);
  if (!result.error) {
    return { data: result.data, mode: 'lodge' };
  }
  if (!/column .*lodge_id/i.test(result.error.message || '')) {
    throw new Error(result.error.message);
  }
  const err = new Error('The Supabase settings table is missing the required lodge_id UUID contract. Apply the current settings migration, then try again.');
  err.code = 'backend_auth_schema_outdated';
  throw err;
}

function normalizeSettingsRow(row = {}) {
  return {
    ...row,
    lodge_id: row.lodge_id || state.lodgeId || null
  };
}

function getCachedSettings() {
  const cached = readCache('settings');
  return cached[0] ? normalizeSettingsRow(cached[0]) : null;
}

function refreshSettingsCacheInBackground() {
  if (!state.isOnline || !state.lodgeId || settingsRefreshInFlight) return;
  settingsRefreshInFlight = (async () => {
    try {
      const queryPromise = getRemoteSettingsRecord();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('settings background refresh timeout')), SETTINGS_BACKGROUND_REFRESH_TIMEOUT_MS)
      );
      const { data } = await Promise.race([queryPromise, timeoutPromise]);
      if (!data) return;
      const normalized = normalizeSettingsRow(data);
      writeCache('settings', [normalized]);
      const activeProfile = getActiveProfile();
      if (activeProfile?.status === PROFILE_STATUS.READY) {
        updateProfileMetadata(state.lodgeId, { label: profileLabelFromSettings(normalized, activeProfile.label) });
      }
    } catch (error) {
      console.warn('[SETTINGS] background refresh delayed:', error?.message || error);
    } finally {
      settingsRefreshInFlight = null;
    }
  })();
}

function isRowLevelSecurityError(message = '') {
  return /row-level security|violates row-level security|permission denied for table settings/i.test(String(message || ''));
}

/**
 * First-time company setup cannot use direct settings INSERT under RLS because
 * app_lodge_access requires an existing lodge session/user. Prefer service-role
 * admin client when available, otherwise the security-definer bootstrap RPC.
 */
async function bootstrapRemoteSettingsRecord(settings, { skippedColumns = [], timeoutMs = SETTINGS_SAVE_TIMEOUT_MS } = {}) {
  // Both ordinary and privileged callers go through the SAME server operation.
  // `bootstrap_company_settings` (SECURITY DEFINER) atomically refuses to
  // rewrite a completed company and keeps setup_complete=false; it is never
  // used to finalize. Regular Settings saves are unaffected.
  if (state.adminDb) {
    const privileged = await withTimeout(
      state.adminDb.rpc('bootstrap_company_settings', { p_payload: settings }),
      timeoutMs,
      'Saving settings timed out while contacting the server. Check the internet connection and try again.'
    );
    if (!privileged.error && privileged.data?.success) {
      return { data: { ...settings, ...(privileged.data.settings || {}), lodge_id: settings.lodge_id }, mode: 'service_role_bootstrap', skippedColumns };
    }
    if (!privileged.error && privileged.data?.success === false) {
      const err = new Error(privileged.data?.error || 'Could not bootstrap company settings.');
      err.code = privileged.data?.code || 'settings_bootstrap_failed';
      throw err;
    }
    if (privileged.error) {
      // Fall through to the ordinary caller path; the server still applies the
      // atomic completed-company guard.
      console.warn('[SETUP] privileged bootstrap call failed, trying ordinary RPC:', privileged.error.message);
    }
  }

  const { data, error } = await withTimeout(
    state.supabase.rpc('bootstrap_company_settings', { p_payload: settings }),
    timeoutMs,
    'Saving settings timed out while contacting the server. Check the internet connection and try again.'
  );
  if (error) {
    const message = error.message || 'Could not bootstrap company settings.';
    if (/function .*bootstrap_company_settings|could not find the function/i.test(message)) {
      const err = new Error(
        'This database is missing the company setup bootstrap function. Apply migration 20260712120000_bootstrap_company_settings.sql, then retry setup.'
      );
      err.code = 'backend_auth_schema_outdated';
      throw err;
    }
    throw new Error(message);
  }
  if (!data?.success) {
    const err = new Error(data?.error || 'Could not bootstrap company settings.');
    err.code = data?.code || 'settings_bootstrap_failed';
    throw err;
  }
  return {
    data: { ...settings, ...(data.settings || {}), lodge_id: settings.lodge_id },
    mode: 'rpc_bootstrap',
    skippedColumns
  };
}

async function saveRemoteSettingsRecord(settings, { allowBootstrap = false, deadline = Date.now() + SETTINGS_SAVE_TIMEOUT_MS } = {}) {
  if (allowBootstrap && settings.setup_complete === false) {
    // Company drafts must use the server's atomic completed-company guard.
    return bootstrapRemoteSettingsRecord(settings, { timeoutMs: Math.max(1, deadline - Date.now()) });
  }

  const optionalRemoteColumns = new Set([
    'assistant_enabled',
    'slug',
    'booking_tagline',
    'booking_description',
    'hero_image',
    'whatsapp_number',
    'booking_check_in_from',
    'booking_check_out_until',
    'booking_cancellation_policy',
    'booking_payment_terms',
    'booking_house_rules',
    'booking_faq',
    'public_offer_rooms',
    'public_offer_multi_room',
    'public_offer_full_lodge',
    'public_offer_day_use',
    'public_offer_events',
    'property_type',
    'operating_profile'
  ]);
  const remoteSettings = { ...settings };
  const skippedColumns = [];
  let lastErrorMessage = '';

  for (;;) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      const error = new Error('Saving settings timed out while contacting the server. Check the internet connection and try again.');
      error.code = 'settings_save_timeout';
      throw error;
    }
    const result = await withTimeout(
      state.supabase.from('settings').upsert(remoteSettings, { onConflict: 'lodge_id' }).select().maybeSingle(),
      remainingMs,
      'Saving settings timed out while contacting the server. Check the internet connection and try again.'
    );
    if (!result.error) {
      return { data: { ...settings, ...(result.data || {}) }, mode: 'lodge', skippedColumns };
    }

    const message = result.error.message || '';
    lastErrorMessage = message;
    // Server classification guard (settings_classification_guard trigger):
    // a stale device echoing a superseded type is rejected at the database
    // boundary. Surface it as an actionable reload-and-retry error — never
    // mask it as a generic save failure.
    if (/classification_locked/i.test(message)) {
      const err = new Error(
        'The property type changed on the server (another device committed a property-type transition, or this device used a stale type). Reload settings to get the current type, then save again without changing the property type — use the Property type section for reclassification.'
      );
      err.code = 'classification_locked';
      throw err;
    }
    const missingColumn = [...optionalRemoteColumns].find((column) => new RegExp(`'${column}'|\\b${column}\\b`, 'i').test(message));
    if (missingColumn) {
      delete remoteSettings[missingColumn];
      optionalRemoteColumns.delete(missingColumn);
      skippedColumns.push(missingColumn);
      continue;
    }

    // New company setup has no lodge session yet — RLS blocks direct insert/update.
    if (allowBootstrap && isRowLevelSecurityError(message)) {
      return bootstrapRemoteSettingsRecord(remoteSettings, {
        skippedColumns,
        timeoutMs: Math.max(1, deadline - Date.now())
      });
    }

    if (!/column .*lodge_id|constraint|on conflict/i.test(message)) {
      throw new Error(message);
    }
    const err = new Error('The Supabase settings table is missing the required lodge_id UUID contract. Apply the current settings migration, then try again.');
    err.code = 'backend_auth_schema_outdated';
    throw err;
  }

  if (allowBootstrap && isRowLevelSecurityError(lastErrorMessage)) {
    return bootstrapRemoteSettingsRecord(remoteSettings, {
      skippedColumns,
      timeoutMs: Math.max(1, deadline - Date.now())
    });
  }

  throw new Error('Settings could not be saved because the remote settings table is missing too many expected columns.');
}

export async function getSettings() {
  if (!state.lodgeId) {
    return getDefaultSettings();
  }
  const cachedSettings = getCachedSettings();
  if (cachedSettings) {
    refreshSettingsCacheInBackground();
    return cachedSettings;
  }
  if (state.isOnline) {
    try {
      const { data } = await getRemoteSettingsRecord();
      if (data) {
        const normalized = normalizeSettingsRow(data);
        writeCache('settings', [normalized]);
        return normalized;
      }
    } catch (e) {
      console.warn('[SETTINGS] load delayed; using defaults until cache is available:', e.message);
    }
  }
  return getDefaultSettings();
}

export async function getLodgeDiagnostics(expectedLodgeId = '') {
  await checkOnline();
  const expected = normalizeLodgeId(expectedLodgeId);
  const queue = readSyncQueue();
  const authEntries = readAuthCache().filter((entry) => entry.lodge_id === state.lodgeId);
  const users = readCache('users').filter((entry) => !entry.lodge_id || entry.lodge_id === state.lodgeId);
  let remoteSettings = null;
  let expectedSettings = null;
  const activeProfile = getActiveProfile();

  if (state.isOnline && state.lodgeId) {
    const { data } = await state.supabase.from('settings').select('lodge_id, lodge_name, company_name, setup_complete, updated_at').eq('lodge_id', state.lodgeId).maybeSingle();
    remoteSettings = data || null;
    if (expected) {
      const { data: match } = await state.supabase.from('settings').select('lodge_id, lodge_name, company_name, setup_complete, updated_at').eq('lodge_id', expected).maybeSingle();
      expectedSettings = match || null;
    }
  }

  return {
    online: state.isOnline,
    active_profile: activeProfile,
    profile_count: getProfiles().length,
    current_lodge_id: state.lodgeId,
    expected_lodge_id: expected || null,
    expected_matches_current: expected ? expected === state.lodgeId : null,
    unsynced_operations: queue.length,
    cached_user_count: users.length,
    cached_offline_login_count: authEntries.length,
    current_lodge_exists_remotely: !!remoteSettings,
    expected_lodge_exists_remotely: expected ? !!expectedSettings : null,
    remote_settings: remoteSettings,
    expected_settings: expectedSettings
  };
}

export async function relinkLodge(expectedLodgeId) {
  const nextLodgeId = normalizeLodgeId(expectedLodgeId);
  if (!nextLodgeId) throw new Error('Enter the correct lodge ID first.');
  if (!isUuid(nextLodgeId)) throw new Error('Lodge ID format looks invalid.');

  const activeProfile = getActiveProfile();
  if (!activeProfile) throw new Error('Choose a lodge profile on this computer before repairing it.');

  await checkOnline();
  const queue = readSyncQueue();
  if (queue.length > 0) {
    const err = new Error(`This lodge profile has ${queue.length} unsynced offline change(s). Sync them before relinking it.`);
    err.code = 'draft_profile_blocked_by_unsynced_changes';
    throw err;
  }

  if (state.isOnline) {
    const { data } = await state.supabase.
    from('settings').
    select('lodge_id, lodge_name, company_name, setup_complete').
    eq('lodge_id', nextLodgeId).
    maybeSingle();
    if (!data) throw new Error('That lodge ID was not found in Supabase.');
  }

  const existingTarget = getProfiles().find((profile) => profile.lodge_id === nextLodgeId && profile.lodge_id !== activeProfile.lodge_id);
  if (existingTarget) {
    throw new Error('That lodge is already saved on this computer. Switch to it from the Lodge Chooser instead of relinking this profile.');
  }

  const previousLodgeId = activeProfile.lodge_id;
  const previousDir = getProfileCacheDir(previousLodgeId);
  const nextDir = getProfileCacheDir(nextLodgeId);

  try {
    if (fs.existsSync(previousDir) && previousDir !== nextDir) {
      fs.rmSync(nextDir, { recursive: true, force: true });
      fs.renameSync(previousDir, nextDir);
    }
  } catch {
    ensureDir(nextDir);
  }

  ensureProfileCacheFiles(nextLodgeId);
  persistLegacyLodgeId(nextLodgeId);

  updateProfileMetadata(previousLodgeId, {
    lodge_id: nextLodgeId,
    label: activeProfile.label,
    status: activeProfile.status
  });

  setRuntimeActiveProfile(nextLodgeId, { persistActive: true, touch: true });
  state.currentUser = null;

  clearCache('users');
  clearCache('rooms');
  clearCache('customers');
  clearCache('bookings');
  clearCache('quotations');
  clearCache('settings');
  clearCache('trial_status', null);
  clearActivityLog();
  writeAuthCache([]);
  writeSyncQueue([]);
  writeFailedSyncQueue([]);
  clearBackendSession();
  clearSessionNonce();

  if (state.isOnline) {
    await refreshAllCaches();
  }

  return {
    success: true,
    lodge_id: state.lodgeId,
    settings: await getSettings(),
    diagnostics: await getLodgeDiagnostics(state.lodgeId)
  };
}

export function resetToNewLodge() {
  const draftProfile = sanitizeProfile({
    lodge_id: randomUUID(),
    label: 'New Lodge',
    status: PROFILE_STATUS.DRAFT,
    created_at: new Date().toISOString(),
    last_used_at: new Date().toISOString()
  });

  const registry = readProfilesRegistry();
  const nextProfiles = registry.profiles.filter((profile) => profile.lodge_id !== draftProfile.lodge_id);
  nextProfiles.unshift(draftProfile);
  writeProfilesRegistry({
    active_lodge_id: draftProfile.lodge_id,
    profiles: nextProfiles
  });

  setRuntimeActiveProfile(draftProfile.lodge_id, { persistActive: false, touch: false });
  ensureProfileCacheFiles(draftProfile.lodge_id);
  clearCache('users');
  clearCache('rooms');
  clearCache('customers');
  clearCache('bookings');
  clearCache('quotations');
  clearCache('settings');
  clearCache('trial_status', null);
  clearActivityLog();
  writeAuthCache([]);
  writeSyncQueue([]);
  writeFailedSyncQueue([]);
  clearBackendSession();
  clearSessionNonce();
  return draftProfile.lodge_id;
}

export async function saveSettings(data, options = {}) {
  if (!state.lodgeId) throw new Error('Choose a lodge profile on this computer before saving settings.');
  const allowBootstrap = options?.allowBootstrap === true;
  // Callers can save a business row WITHOUT marking it complete. First-run setup
  // keeps cloud setup incomplete until the owner's identity and membership are
  // verified; only then is setup_complete turned on.
  const setupComplete = options?.setupComplete !== false;
  // hospitality_mode is a commercial product choice (restaurant vs bar pricing).
  // Once set, never let client Settings patches switch it.
  const existingSettings = getCachedSettings() || getDefaultSettings() || {};
  const lockedOperatingProfile = mergeOperatingProfileWithLockedHospitalityMode(
    data.operating_profile || {},
    existingSettings.operating_profile || {}
  );
  // Property type is chosen at setup / by product app. After setup_complete,
  // Settings must not reclassify lodge ↔ hotel ↔ restaurant.
  const lockedPropertyType = resolveLockedPropertyType(data, existingSettings);
  // After setup, an ordinary save that carries a *different* classification
  // must fail closed and direct the operator to the dedicated atomic,
  // audited, idempotent transition contract. Identical values still save.
  if (existingSettings?.setup_complete === true) {
    const existingType = existingSettings?.property_type || existingSettings?.business_type || '';
    const incomingType = data?.property_type || data?.business_type || '';
    if (incomingType && existingType
      && normalizePropertyType(incomingType) !== normalizePropertyType(existingType)) {
      throw createAppError(
        'property_transition_required',
        'The property type cannot be changed with an ordinary settings save. Preview the change in the Property type section and commit it through the dedicated property-type transition.',
        { current_property_type: normalizePropertyType(existingType), requested_property_type: normalizePropertyType(incomingType) }
      );
    }
  }

  const settings = {
    lodge_name: data.lodge_name || '',
    company_name: data.company_name || '',
    address: data.address || '',
    city: data.city || '',
    country: data.country || 'Botswana',
    phone: data.phone || '',
    email: data.email || '',
    website: data.website || '',
    vat_number: data.vat_number || '',
    vat_enabled: data.vat_enabled ?? false,
    vat_rate: Number(data.vat_rate || 0),
    currency: data.currency || 'P',
    logo: data.logo || '',
    business_type: propertyTypeToBusinessType(lockedPropertyType),
    property_type: lockedPropertyType,
    assistant_enabled: data.assistant_enabled === true,
    slug: data.slug ? data.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') : null,
    booking_tagline: data.booking_tagline || '',
    booking_description: data.booking_description || '',
    hero_image: data.hero_image || '',
    whatsapp_number: data.whatsapp_number || '',
    booking_check_in_from: data.booking_check_in_from || '',
    booking_check_out_until: data.booking_check_out_until || '',
    booking_cancellation_policy: data.booking_cancellation_policy || '',
    booking_payment_terms: data.booking_payment_terms || '',
    booking_house_rules: data.booking_house_rules || '',
    booking_faq: Array.isArray(data.booking_faq) ? data.booking_faq : [],
    public_offer_rooms: data.public_offer_rooms !== false,
    public_offer_multi_room: data.public_offer_multi_room !== false,
    public_offer_full_lodge: data.public_offer_full_lodge === true,
    public_offer_day_use: data.public_offer_day_use === true,
    public_offer_events: data.public_offer_events === true,
    operating_profile: lockedOperatingProfile,
    setup_complete: setupComplete,
    updated_at: new Date().toISOString(),
    lodge_id: state.lodgeId
  };

  if (state.isOnline) {
    // Keep the remote upsert and ancillary trial stamp inside one bounded
    // budget so the renderer never times out after the settings already saved.
    const saveDeadline = Date.now() + SETTINGS_SAVE_TIMEOUT_MS;
    // After setup, the ordinary save never authors classification: the remote
    // payload strips property_type/business_type (and nested classification
    // keys inside operating_profile) so a stale device snapshot cannot
    // overwrite the committed type — the server classification guard is the
    // backstop, not the only defense. Setup-incomplete bootstrap still sends
    // classification so first-time setup keeps working.
    const setupLocked = existingSettings?.setup_complete === true;
    const remotePayload = { ...settings };
    if (setupLocked) {
      delete remotePayload.property_type;
      delete remotePayload.business_type;
      if (remotePayload.operating_profile && typeof remotePayload.operating_profile === 'object') {
        const { property_type: _droppedType, business_type: _droppedBusiness, ...safeProfile } = remotePayload.operating_profile;
        remotePayload.operating_profile = safeProfile;
      }
    }
    const saved = await saveRemoteSettingsRecord(remotePayload, { allowBootstrap, deadline: saveDeadline });
    const savedRemote = saved?.data || null;
    const usedBootstrap = saved?.mode === 'rpc_bootstrap' || saved?.mode === 'service_role_bootstrap';
    const skippedColumns = Array.isArray(saved?.skippedColumns) ? saved.skippedColumns : [];
    const warnings = [];

    // Bootstrap path already stamps trial_started_at. Direct updates still need
    // lodge access and will RLS-fail before the first admin user exists.
    if (!usedBootstrap) {
      const remainingMs = saveDeadline - Date.now();
      if (remainingMs <= 0) {
        warnings.push('Settings saved, but the lodge trial record update was not completed before the save timeout. Reload and verify before trying again.');
      } else {
        try {
          const { error } = await withTimeout(
            state.supabase.from('settings').
            update({ trial_started_at: new Date().toISOString() }).
            eq('lodge_id', state.lodgeId).
            is('trial_started_at', null),
            remainingMs,
            'Saving settings timed out while updating the lodge trial record. The settings update may have succeeded; reload and verify before trying again.'
          );
          if (error && !/column .*trial_started_at/i.test(error.message || '') && !isRowLevelSecurityError(error.message || '')) {
            throw new Error(error.message);
          }
        } catch (error) {
          if (error?.code !== 'settings_save_timeout') throw error;
          warnings.push(error.message);
        }
      }
    }

    const normalized = savedRemote ? { ...settings, ...savedRemote, lodge_id: state.lodgeId } : settings;
    writeCache('settings', [normalized]);
    const activeProfile = getActiveProfile();
    if (activeProfile?.status === PROFILE_STATUS.READY) {
      updateProfileMetadata(state.lodgeId, { label: profileLabelFromSettings(normalized, activeProfile.label) });
    }
    if (options?.includeMeta === true) {
      return {
        data: normalized,
        meta: {
          persistence: skippedColumns.length > 0 ? 'remote_partial' : 'remote',
          online: true,
          pending: false,
          skippedColumns,
          warnings
        }
      };
    }
    return normalized;
  }
  writeCache('settings', [settings]);
  const activeProfile = getActiveProfile();
  if (activeProfile?.status === PROFILE_STATUS.READY) {
    updateProfileMetadata(state.lodgeId, { label: profileLabelFromSettings(settings, activeProfile.label) });
  }
  if (options?.includeMeta === true) {
    return {
      data: settings,
      meta: {
        persistence: 'device_only',
        online: false,
        pending: true,
        retryRequired: true,
        skippedColumns: [],
        warnings: ['This computer is offline. The settings were not sent to the lodge server.']
      }
    };
  }
  return settings;
}

export async function updateOperatingProfile(profile) {
  if (!state.lodgeId) throw new Error('Choose a lodge profile on this computer before saving operating profile.');

  const current = getCachedSettings() || getDefaultSettings();
  // A profile patch must never smuggle a reclassification past the ordinary
  // save guard: refuse a differing property_type/business_type after setup.
  if (current?.setup_complete === true && profile && typeof profile === 'object') {
    const patchType = profile.property_type || profile.business_type || '';
    const currentType = current.property_type || current.business_type || '';
    if (patchType && currentType && normalizePropertyType(patchType) !== normalizePropertyType(currentType)) {
      throw createAppError(
        'property_transition_required',
        'The property type cannot be changed with an operating-profile update. Preview the change in the Property type section and commit it through the dedicated property-type transition.',
        { current_property_type: normalizePropertyType(currentType), requested_property_type: normalizePropertyType(patchType) }
      );
    }
  }
  // First-time setup may set hospitality_mode; later patches cannot switch priced products.
  const lockedProfile = mergeOperatingProfileWithLockedHospitalityMode(
    profile || {},
    current.operating_profile || {}
  );
  // A profile patch must never carry classification: drop any nested
  // property_type/business_type keys before sending so a stale snapshot
  // cannot smuggle a reclassification past the column guard.
  const { property_type: _droppedProfileType, business_type: _droppedProfileBusiness, ...sendableProfile } = lockedProfile;
  const updated = { ...current, operating_profile: lockedProfile, updated_at: new Date().toISOString() };

  writeCache('settings', [updated]);

  if (state.isOnline) {
    try {
      const { error } = await state.supabase.from('settings').upsert(
        { lodge_id: state.lodgeId, operating_profile: sendableProfile, updated_at: new Date().toISOString() },
        { onConflict: 'lodge_id' }
      );
      if (error && /classification_locked/i.test(error.message || '')) {
        const err = new Error(
          'The property type changed on the server. Reload settings to get the current type, then save again — use the Property type section for reclassification.'
        );
        err.code = 'classification_locked';
        throw err;
      }
    } catch (e) {
      if (e?.code === 'classification_locked') throw e;
      console.warn('[SETTINGS] Failed to save operating profile to remote:', e.message);
    }
  }
  return updated;
}

export async function finalizeCompanySetup(userId, emailLower, currentSettings = null) {
  const client = state.adminDb || state.supabase;
  if (!client) throw createAppError('setup_finalization_failed', 'No cloud client is available to finalize setup.');
  if (!state.lodgeId || !userId || !emailLower) {
    throw createAppError('owner_verification_failed', 'Owner identity and membership are required before finalizing setup.');
  }
  const { data, error } = await client.rpc('finalize_company_setup', {
    p_lodge_id: state.lodgeId,
    p_owner_user_id: userId,
    p_owner_email: emailLower
  });
  if (error) {
    if (isBackendAuthSchemaError(error.message || '') || /finalize_company_setup|could not find|schema cache/i.test(error.message || '')) {
      throw createAppError('backend_auth_schema_outdated', 'The database is missing the additive cloud-setup finalization contract. Apply migration 20261205120000_bootstrap_company_setup_finalize.sql, then retry.', { cause: error.message });
    }
    throw createAppError('setup_finalization_failed', error.message || 'Could not confirm cloud setup finalization.', { cause: error.message });
  }
  if (!data?.success) {
    throw createAppError(data?.code || 'setup_finalization_failed', data?.error || 'Could not confirm cloud setup finalization.', { response: data || null });
  }

  // Retry after an uncertain finalization: re-verify the exact business + owner
  // (same p_lodge_id/p_owner_user_id/p_owner_email) and READ BACK the completed
  // state before marking the desktop profile Ready. `finalize_company_setup`
  // re-checks membership and authorization even when already complete; this
  // read-back confirms the server persisted setup_complete=true for THIS lodge.
  let readBackRow = null;
  try {
    const { data: readBack, error: readBackError } = await client
      .from('settings')
      .select('lodge_id, setup_complete, lodge_name, company_name')
      .eq('lodge_id', state.lodgeId)
      .maybeSingle();
    if (readBackError) throw new Error(readBackError.message || 'Could not read back finalized setup.');
    readBackRow = readBack || null;
  } catch (readBackFailure) {
    throw createAppError('setup_finalization_unconfirmed', `Finalized state could not be read back: ${readBackFailure?.message || readBackFailure}.`, { lodge_id: state.lodgeId });
  }
  if (!readBackRow || normalizeLodgeId(readBackRow.lodge_id) !== normalizeLodgeId(state.lodgeId)) {
    throw createAppError('setup_finalization_unconfirmed', 'Could not confirm the finalized company for this exact business.', { lodge_id: state.lodgeId });
  }
  if (readBackRow.setup_complete !== true) {
    throw createAppError('setup_finalization_unconfirmed', 'The server has not confirmed setup_complete=true for this company.', { lodge_id: state.lodgeId, read_back: readBackRow });
  }

  // Fall back to `data.settings`, then read-back, never an invented complete
  // row. Server is authoritative.
  const finalized = { ...(data?.settings || {}), ...readBackRow, lodge_id: state.lodgeId, setup_complete: true };
  // Reflect server truth locally only once the server confirms + read-back.
  try {
    const existing = readCache('settings');
    writeCache('settings', [{ ...(existing?.[0] || currentSettings || {}), ...finalized, lodge_id: state.lodgeId, setup_complete: true }]);
  } catch { /* local cache is best-effort; server is authoritative */ }
  return finalized;
}

export async function initializeCompanySetup({ settings, admin }) {
  if (isLocalBarSetupRequest(settings)) {
    throw createAppError(BAR_LOCAL_SETUP_REQUIRED, BAR_LOCAL_SETUP_MESSAGE, { required_flow: 'bar_local_commissioning' });
  }
  const activeProfile = getActiveProfile();
  if (!activeProfile) {
    throw createAppError('no_draft_profile_selected', 'Create a new lodge profile on this computer before running setup.');
  }
  if (activeProfile.status !== PROFILE_STATUS.DRAFT) {
    throw createAppError('profile_already_ready', 'This lodge profile is already set up. Switch profiles or use Settings to change its details.', {
      lodge_id: activeProfile.lodge_id
    });
  }

  await checkOnline();
  if (!state.isOnline) {
    throw new Error('An internet connection is required to complete setup.');
  }

  const queue = readSyncQueue();
  if (queue.length > 0) {
    throw createAppError(
      'draft_profile_blocked_by_unsynced_changes',
      `This draft lodge profile has ${queue.length} unsynced offline change(s). Clear or sync them before completing setup.`,
      { lodge_id: state.lodgeId, pending_operations: queue.length }
    );
  }

  const emailLower = normalizeEmail(admin?.email);
  if (!settings || !admin || !admin.name?.trim() || !emailLower || !admin.password) {
    throw new Error('Incomplete setup payload.');
  }

  const { data: remoteSettings } = await state.supabase.
  from('settings').
  select('setup_complete, lodge_name, company_name').
  eq('lodge_id', state.lodgeId).
  maybeSingle();
  // A repeated setup after a partial failure may find settings already saved and
  // the owner profile already created. Resume that same business instead of
  // refusing it, but never resume an unrelated completed company that has no
  // matching owner profile in this business.
  const existingUser = await findLodgeUserByEmail(emailLower);
  const existingRole = String(existingUser?.role || '').trim().toLowerCase();
  const existingOwner = existingUser && (existingRole === 'admin' || existingRole === 'super_admin')
    ? existingUser
    : null;
  if (remoteSettings?.setup_complete === true && !existingOwner) {
    throw createAppError(
      'remote_lodge_already_exists',
      'This draft lodge profile is already linked to a completed company in Supabase. Switch to that lodge instead of running setup again.',
      { lodge_id: state.lodgeId, remote_settings: remoteSettings }
    );
  }
  if (existingUser && !existingOwner) {
    // Never promote an existing ordinary staff profile into the owner by
    // matching its email. The exact draft owner must be an admin profile.
    throw createAppError(
      'setup_owner_email_in_use',
      'This email already belongs to a staff member in this business. Use the owner email for setup or change that staff email first.',
      { lodge_id: state.lodgeId, email: emailLower, user_id: existingUser.id, role: existingUser.role || null }
    );
  }

  console.log('[SETUP] initializeCompany started:', { lodge_id: state.lodgeId, email: emailLower, profile_status: activeProfile.status, resuming: Boolean(existingOwner) });

  // Prove the existing owner and credentials before writing cloud company
  // settings or marking the profile READY. A wrong password or an unrelated
  // owner must leave the existing remote settings untouched.
  let userId;
  if (existingOwner) {
    userId = existingOwner.id;
    await ensureSupabaseAuthStaffUserReady(existingOwner, admin.password, {
      lodgeId: state.lodgeId,
      requireOwnership: true
    });
  }

  let savedSettings;
  try {
    // Draft company setup has no lodge session yet. Allow security-definer /
    // service-role bootstrap so the first settings row can be created before
    // the first admin user exists (required for multi-product same-email setup).
    // Save the company row WITHOUT marking setup complete: cloud setup stays
    // incomplete until the owner's identity and membership are verified.
    if (remoteSettings?.setup_complete !== true) {
      try {
        savedSettings = await saveSettings(settings, { allowBootstrap: true, setupComplete: false });
      } catch (error) {
        // A verified owner can reconcile a concurrent completion via the
        // idempotent finalizer below. Never retry by overwriting the draft.
        if (error?.code !== 'remote_lodge_already_exists' || !userId) throw error;
      }
    }
  } catch (error) {
    if (error?.code) throw error;
    const message = error?.message || 'Could not save lodge settings.';
    const code = isBackendAuthSchemaError(message)
      ? 'backend_auth_schema_outdated'
      : isRowLevelSecurityError(message)
        ? 'settings_rls_blocked'
        : 'settings_save_failed';
    throw createAppError(code, message, { lodge_id: state.lodgeId, email: emailLower });
  }

  if (!userId) {
    // No existing owner in THIS company. Create the owner + membership. If the
    // email already has a shared cloud sign-in, verify ownership and link this
    // company's membership without changing the shared password/access. This
    // runs while cloud setup is still incomplete.
    userId = await createUser({
      name: admin.name.trim(),
      email: emailLower,
      password: admin.password,
      role: admin.role || 'admin'
    }, { requireAuthIdentity: true });
  }

  const authHealth = await runAuthHealthCheck(emailLower, { expectedUserId: userId });
  if (!authHealth.ok) {
    throw createAppError(authHealth.code || 'setup_failed', authHealth.error || 'Initial auth health check failed.', {
      lodge_id: state.lodgeId,
      user_id: userId,
      auth_health: authHealth
    });
  }

  if (authHealth.user) {
    upsertCachedUser(authHealth.user);
  }

  // Owner identity + membership are now verified. Only now mark cloud setup
  // complete, then mark the local profile READY. Includes the case where an
  // existing email is new to this company. Finalization is server-authorized
  // and safe to retry; if it cannot be confirmed, the profile stays Draft and
  // cloud setup remains incomplete.
  let finalizedSettings;
  try {
    finalizedSettings = await finalizeCompanySetup(userId, emailLower, savedSettings);
  } catch (error) {
    if (error?.code) throw error;
    throw createAppError('setup_finalization_failed', error?.message || 'Could not confirm cloud setup finalization.', { lodge_id: state.lodgeId, email: emailLower, user_id: userId });
  }
  if (finalizedSettings) savedSettings = finalizedSettings;

  updateProfileMetadata(state.lodgeId, {
    label: profileLabelFromSettings(savedSettings, activeProfile.label),
    status: PROFILE_STATUS.READY
  });
  return {
    lodge_id: state.lodgeId,
    settings: savedSettings,
    user_id: userId,
    auth_health: authHealth,
    profile: getActiveProfile()
  };
}
