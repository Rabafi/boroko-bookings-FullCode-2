import bcrypt from 'bcryptjs';
import { state } from '../state.js';
import { readAuthCache, upsertCachedUser, writeAuthCache } from './authCache.js';
import {
  applyBackendSession,
  buildSupabaseAuthClient,
  buildSupabaseClient,
  clearBackendSession
} from './authClients.js';
import { readCache } from './cacheStore.js';
import { refreshAllCaches } from './cacheRefresh.js';
import { checkOnline } from './connectivity.js';
import { isBarOnlyCloudBusiness, restoreSavedTrustedSession, verifyCloudPosBusinessAdmission } from './authSession.js';
import { touchUserPresence } from './users.js';
import { ensureReadyProfileForLodge } from './profiles.js';
import {
  isBackendAuthSchemaError,
  normalizeEmail,
  normalizeLodgeId,
  normalizeUserRecord
} from './shared.js';
import { normalizeStaffStatus } from '../../shared/accessControl.js';
import {
  createProductMismatchError,
  getProductDefinition,
  getRuntimeProductId,
  isProductCompatiblePropertyType
} from '../../shared/productIdentity.js';

const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_KEY;

function authTrace(label, payload = {}) {
  if (process.env.BOROKO_AUTH_TRACE !== '1') return;
  try {
    console.log(`[AUTH TRACE] ${label}`, payload);
  } catch {
    // Best-effort debug logging only.
  }
}

export function getAuthClientState(clientLabel, sessionToken = null, email = null) {
  return {
    clientLabel,
    lodge_id: state.lodgeId,
    email,
    current_session_token_present: !!state.backendSession?.token,
    current_session_token_length: state.backendSession?.token ? state.backendSession.token.length : null,
    explicit_session_token_present: !!sessionToken,
    explicit_session_token_length: sessionToken ? sessionToken.length : null
  };
}

export function normalizeAuthContractRow(row) {
  if (!row || typeof row !== 'object') {
    return { ok: false, reason: 'authenticate_user returned no result.' };
  }
  const normalized = {
    found: typeof row.found === 'boolean' ? row.found : Boolean(row.id || row.email),
    authenticated: typeof row.authenticated === 'boolean' ? row.authenticated : false,
    id: row.id || null,
    email: normalizeEmail(row.email),
    role: row.role || null,
    status: normalizeStaffStatus(row.status),
    lodge_id: normalizeLodgeId(row.lodge_id),
    name: row.name || '',
    password_hash: row.password_hash || null,
    last_sign_in_at: row.last_sign_in_at || null,
    last_desktop_sign_in_at: row.last_desktop_sign_in_at || null,
    last_pwa_sign_in_at: row.last_pwa_sign_in_at || null,
    last_activity_at: row.last_activity_at || null,
    invite_sent_at: row.invite_sent_at || null,
    password_updated_at: row.password_updated_at || null,
    capability_overrides:
      row.capability_overrides && typeof row.capability_overrides === 'object' && !Array.isArray(row.capability_overrides)
        ? row.capability_overrides
        : {},
    session_token: row.session_token || null,
    session_expires_at: row.session_expires_at || null
  };

  const missingCoreFields =
  !normalized.lodge_id ||
  !Object.prototype.hasOwnProperty.call(row, 'found') ||
  !Object.prototype.hasOwnProperty.call(row, 'authenticated');

  if (missingCoreFields) {
    return {
      ok: false,
      reason: 'authenticate_user returned an outdated contract. Expected found/authenticated/lodge_id fields.'
    };
  }

  if (normalized.found && (!normalized.id || !normalized.email || !normalized.role)) {
    return {
      ok: false,
      reason: 'authenticate_user returned an incomplete user record.'
    };
  }

  return { ok: true, row: normalized };
}

export function removeAuthEntry(email) {
  const emailLower = normalizeEmail(email);
  const filtered = readAuthCache().filter((e) => !(e.email === emailLower && e.lodge_id === state.lodgeId));
  writeAuthCache(filtered);
}

export function upsertAuthEntry(email, passwordHash) {
  const emailLower = normalizeEmail(email);
  const entries = readAuthCache().filter((e) => !(e.email === emailLower && e.lodge_id === state.lodgeId));
  entries.push({ email: emailLower, lodge_id: state.lodgeId, password_hash: passwordHash, deprecated: true });
  writeAuthCache(entries);
}

async function cacheSuccessfulLogin(user, emailLower, password = null) {
  console.log('[AUTH] cache write start:', { email: emailLower, userId: user?.id, lodge_id: state.lodgeId });
  if (typeof password === 'string' && password) {
    const localHash = await bcrypt.hash(password, 10);
    upsertAuthEntry(emailLower, localHash);
  }
  upsertCachedUser(user);
  const authEntries = readAuthCache().filter((entry) => entry.email === emailLower && entry.lodge_id === state.lodgeId);
  const cachedUser = getCachedUser(emailLower);
  console.log('[AUTH] cache write result:', {
    email: emailLower,
    auth_entry_written: authEntries.length > 0,
    cached_user_written: !!cachedUser,
    cached_user_id: cachedUser?.id || null
  });
}

export function getCachedUser(emailLower) {
  const normalizedEmail = normalizeEmail(emailLower);
  return readCache('users').
  map(normalizeUserRecord).
  find((u) => u?.email === normalizedEmail && (u.lodge_id ? u.lodge_id === state.lodgeId : true));
}

function logAuthFailure(reason, details = {}) {
  console.warn('[AUTH] login failed:', {
    reason,
    lodge_id: state.lodgeId,
    email: details.email,
    online: state.isOnline,
    ...details
  });
}

export function toSafeUser(user) {
  const {
    password_hash: _ph,
    session_token: _st,
    session_expires_at: _se,
    ...safeUser
  } = user;
  return safeUser;
}

function isStaffAccountActive(user) {
  return normalizeStaffStatus(user?.status) === 'active';
}

export async function fetchAuthenticateUserContract(emailLower) {
  try {
    const authClient = buildSupabaseClient(SUPABASE_ANON_KEY);
    authTrace('auth client state', getAuthClientState('anon-health-probe', null, emailLower));
    const rpcArgs = {
      p_email: emailLower,
      p_lodge_id: state.lodgeId,
      p_password: null,
      p_session_type: 'desktop'
    };
    authTrace('rpc call start', {
      functionName: 'authenticate_user',
      ...getAuthClientState('anon-health-probe', null, emailLower),
      args: rpcArgs
    });
    const rpcResult = await authClient.rpc('authenticate_user', rpcArgs);
    if (rpcResult.error) {
      authTrace('rpc call error', {
        functionName: 'authenticate_user',
        ...getAuthClientState('anon-health-probe', null, emailLower),
        args: rpcArgs,
        error: rpcResult.error
      });
    }
    const rpcRow = Array.isArray(rpcResult.data) ? rpcResult.data[0] : rpcResult.data;
    return { rpcResult, rpcRow, contract: normalizeAuthContractRow(rpcRow) };
  } catch (error) {
    authTrace('rpc call error', {
      functionName: 'authenticate_user',
      ...getAuthClientState('anon-health-probe', null, emailLower),
      args: {
        p_email: emailLower,
        p_lodge_id: state.lodgeId,
        p_password: null,
        p_session_type: 'desktop'
      },
      error: {
        message: error.message || 'authenticate_user failed.',
        code: error.code || null,
        details: error.details || null,
        hint: error.hint || null,
        stack: error.stack || null
      }
    });
    return {
      rpcResult: { error: { message: error.message || 'authenticate_user failed.' } },
      rpcRow: null,
      contract: { ok: false, reason: error.message || 'authenticate_user failed.' }
    };
  }
}

export async function getLodgeAuthContext(targetLodgeId = state.lodgeId) {
  const authClient = buildSupabaseClient(SUPABASE_ANON_KEY);
  const rpcArgs = {
    p_lodge_id: targetLodgeId
  };
  authTrace('auth client state', getAuthClientState('anon-lodge-context'));
  authTrace('rpc call start', {
    functionName: 'get_lodge_auth_context',
    ...getAuthClientState('anon-lodge-context'),
    args: rpcArgs
  });
  const { data, error } = await authClient.rpc('get_lodge_auth_context', rpcArgs);
  if (error) {
    authTrace('rpc call error', {
      functionName: 'get_lodge_auth_context',
      ...getAuthClientState('anon-lodge-context'),
      args: rpcArgs,
      error
    });
  }
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

async function assertAuthenticatedLodgeMatchesCurrentProduct(lodgeId, user = null, membership = null) {
  if (getRuntimeProductId() === 'hospitality-pos') {
    return verifyCloudPosBusinessAdmission(lodgeId, { user, membership, allowProfileSwitch: true });
  }
  const { data, error } = await state.supabase.
  from('settings').
  select('lodge_id, property_type, business_type').
  eq('lodge_id', lodgeId).
  maybeSingle();

  if (error) throw error;
  if (!data || normalizeLodgeId(data.lodge_id) !== normalizeLodgeId(lodgeId)) {
    const unavailable = new Error('The selected business profile could not be verified for this sign-in.');
    unavailable.code = 'BUSINESS_CLASSIFICATION_UNAVAILABLE';
    throw unavailable;
  }
  const propertyType = data.property_type || data.business_type || '';
  if (!propertyType) {
    const unavailable = new Error('The selected business profile does not contain a verified property type.');
    unavailable.code = 'BUSINESS_CLASSIFICATION_UNAVAILABLE';
    throw unavailable;
  }
  const productId = getRuntimeProductId();
  if (isProductCompatiblePropertyType(productId, propertyType)) return;
  throw createProductMismatchError(productId, propertyType);
}

/**
 * Offline / trusted-session path: reject sessions whose cached property type
 * belongs to a different product binary.
 */
function assertOfflineSessionMatchesCurrentProduct(user) {
  if (!user || user.isMasterAdmin) return;
  const settingsRows = readCache('settings');
  const lodgeId = normalizeLodgeId(user.lodge_id || state.lodgeId);
  const settings = Array.isArray(settingsRows)
    ? settingsRows.find((row) => normalizeLodgeId(row?.lodge_id) === lodgeId) || null
    : null;
  if (getRuntimeProductId() === 'hospitality-pos' && (
    isBarOnlyCloudBusiness(user.business_classification) || isBarOnlyCloudBusiness(settings)
  )) {
    const error = new Error('This Bar business uses the local Bar database. Cloud POS sign-in and queue replay are disabled for it. Open the Bar app and connect to its local server.');
    error.code = 'BAR_LOCAL_AUTHORITY_REQUIRED';
    throw error;
  }
  if (!settings) return;
  const propertyType = settings.property_type || settings.business_type;
  if (!propertyType) return;
  const productId = getRuntimeProductId();
  if (isProductCompatiblePropertyType(productId, propertyType)) return;
  throw createProductMismatchError(productId, propertyType);
}

async function findRemoteUsersByEmailForCurrentLodge(emailLower) {
  try {
    const { data, error } = await state.supabase.
    from('users').
    select('id, email, role, lodge_id, created_at, name').
    eq('email', emailLower).
    eq('lodge_id', state.lodgeId).
    limit(5);
    if (error) return [];
    return (data || []).map(normalizeUserRecord).filter(Boolean);
  } catch {
    return [];
  }
}

async function authenticateOnline(emailLower, password, selectedLodgeId = null) {
  // The chosen business must survive every online path. The legacy RPC below
  // still needs a lodge ID, so it falls back to the active profile only when no
  // business was explicitly selected.
  const requestedLodgeId = normalizeLodgeId(selectedLodgeId) || null;
  const legacyLodgeId = requestedLodgeId || normalizeLodgeId(state.lodgeId) || null;
  if (!state.lodgeId) {
    return authenticateWithSupabaseAuth(emailLower, password, requestedLodgeId);
  }

  const supabaseAuth = await authenticateWithSupabaseAuth(emailLower, password, requestedLodgeId);
  if (
    supabaseAuth.user ||
    !['supabase_auth_unavailable', 'supabase_auth_not_migrated'].includes(supabaseAuth.code)
  ) {
    return supabaseAuth;
  }
  if (!legacyLodgeId) {
    return supabaseAuth;
  }

  let rpcResult;
  let rpcRow;
  let contract;
  try {
    const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Authentication timed out — server did not respond in time.')), 15000)
    );
    const authResult = await Promise.race([
    (async () => {
      try {
        const authClient = buildSupabaseClient(SUPABASE_ANON_KEY);
        const rpcArgs = {
          p_email: emailLower,
          p_lodge_id: legacyLodgeId,
          p_password: password,
          p_session_type: 'desktop'
        };
        authTrace('auth client state', getAuthClientState('anon-login', null, emailLower));
        authTrace('rpc call start', {
          functionName: 'authenticate_user',
          ...getAuthClientState('anon-login', null, emailLower),
          args: {
            ...rpcArgs,
            p_password: typeof password === 'string' ? `[length:${password.length}]` : null
          }
        });
        const rpcResult = await authClient.rpc('authenticate_user', rpcArgs);
        if (rpcResult.error) {
          authTrace('rpc call error', {
            functionName: 'authenticate_user',
            ...getAuthClientState('anon-login', null, emailLower),
            args: {
              ...rpcArgs,
              p_password: typeof password === 'string' ? `[length:${password.length}]` : null
            },
            error: rpcResult.error
          });
        }
        const rpcRow = Array.isArray(rpcResult.data) ? rpcResult.data[0] : rpcResult.data;
        return { rpcResult, rpcRow, contract: normalizeAuthContractRow(rpcRow) };
      } catch (error) {
        authTrace('rpc call error', {
          functionName: 'authenticate_user',
          ...getAuthClientState('anon-login', null, emailLower),
          args: {
            p_email: emailLower,
            p_lodge_id: legacyLodgeId,
            p_password: typeof password === 'string' ? `[length:${password.length}]` : null,
            p_session_type: 'desktop'
          },
          error: {
            message: error.message || 'authenticate_user failed.',
            code: error.code || null,
            details: error.details || null,
            hint: error.hint || null,
            stack: error.stack || null
          }
        });
        return {
          rpcResult: { error: { message: error.message || 'authenticate_user failed.' } },
          rpcRow: null,
          contract: { ok: false, reason: error.message || 'authenticate_user failed.' }
        };
      }
    })(),
    timeoutPromise]
    );
    rpcResult = authResult.rpcResult;
    rpcRow = authResult.rpcRow;
    contract = authResult.contract;
  } catch (e) {
    return { user: null, code: 'server_unreachable', error: e.message };
  }

  console.log('[AUTH] online auth result:', {
    email: emailLower,
    lodge_id: legacyLodgeId,
    rpc_error: rpcResult.error?.message || null,
    contract_ok: contract.ok,
    contract_reason: contract.reason || null,
    found: contract.row?.found ?? null,
    user_id: contract.row?.id || null
  });
  authTrace('db.loginUser online auth result', {
    email: emailLower,
    lodge_id: legacyLodgeId,
    rpc_error: rpcResult.error?.message || null,
    contract_ok: contract.ok,
    contract_reason: contract.reason || null,
    found: contract.row?.found ?? null,
    authenticated: contract.row?.authenticated ?? null,
    user_id: contract.row?.id || null
  });

  if (rpcResult.error) {
    const errorMessage = rpcResult.error.message || 'authenticate_user failed.';
    console.error('[AUTH] online verification error:', {
      email: emailLower,
      lodge_id: legacyLodgeId,
      rpcError: errorMessage
    });
    if (isBackendAuthSchemaError(errorMessage)) {
      console.warn('[AUTH TRACE] schema error wrapper hit', {
        source: 'authenticate_user_rpc_error',
        email: emailLower,
        rpc_error: errorMessage
      });
    }
    return {
      user: null,
      code: 'auth_failed_real',
      error: errorMessage,
      details: {
        source: 'authenticate_user',
        rpc_error: errorMessage
      }
    };
  }

  if (!contract.ok) {
    console.error('[AUTH] online auth invalid RPC response shape:', {
      email: emailLower,
      lodge_id: legacyLodgeId,
      reason: contract.reason,
      payload: rpcRow || null
    });
    console.warn('[AUTH TRACE] schema error wrapper hit', {
      source: 'authenticate_user_contract_invalid',
      email: emailLower,
      reason: contract.reason,
      payload: rpcRow || null
    });
    return {
      user: null,
      code: 'auth_failed_real',
      error: contract.reason || 'Invalid authenticate_user contract response.',
      details: {
        source: 'authenticate_user_contract',
        reason: contract.reason,
        payload: rpcRow || null
      }
    };
  }

  const row = contract.row;
  if (normalizeLodgeId(row.lodge_id) !== normalizeLodgeId(legacyLodgeId)) {
    console.warn('[AUTH TRACE] schema error wrapper hit', {
      source: 'authenticate_user_lodge_mismatch',
      email: emailLower,
      returned_lodge_id: row.lodge_id,
      expected_lodge_id: legacyLodgeId
    });
    return {
      user: null,
      code: 'auth_failed_real',
      error: 'authenticate_user returned a lodge_id that does not match this device.',
      details: {
        source: 'authenticate_user_lodge_mismatch',
        returned_lodge_id: row.lodge_id,
        expected_lodge_id: legacyLodgeId
      }
    };
  }

  if (row.authenticated && row.found) {
    return {
      user: toSafeUser(row),
      source: 'rpc',
      session_token: row.session_token,
      session_expires_at: row.session_expires_at
    };
  }

  if (row.found) {
    return {
      user: null,
      code: 'wrong_password',
      error: 'That password is incorrect. Please try again or ask a manager to reset it.'
    };
  }

  const cachedUser = getCachedUser(emailLower);
  if (cachedUser) {
    return {
      user: null,
      code: 'wrong_lodge',
      error:
      'This account exists in saved data on this computer, but the server did not return it for the current lodge setup. Please ask support to check this device registration.'
    };
  }
  return {
    user: null,
    code: 'account_not_found',
    error: 'No staff account with that email was found for this lodge.'
  };
}

async function authenticateOnlineForDeviceBootstrap(emailLower, password) {
  if (!password) {
    return { user: null, code: 'wrong_password', error: 'Enter your password to sign in.' };
  }

  try {
    const authClient = buildSupabaseClient(SUPABASE_ANON_KEY);
    const { data, error } = await authClient.rpc('authenticate_user_for_device', {
      p_email: emailLower,
      p_password: password,
      p_session_type: 'desktop'
    });
    const row = Array.isArray(data) ? data[0] : data;

    if (error) {
      const message = error.message || 'authenticate_user_for_device failed.';
      if (/could not find the function|schema cache|authenticate_user_for_device/i.test(message)) {
        return {
          user: null,
          code: 'device_bootstrap_unavailable',
          error: 'This database does not support first sign-in on a new computer yet. Run the latest Supabase migrations, then try again.'
        };
      }
      return {
        user: null,
        code: 'auth_failed_real',
        error: message,
        details: { source: 'authenticate_user_for_device' }
      };
    }

    if (row?.reason === 'ambiguous_lodge') {
      return {
        user: null,
        code: 'ambiguous_lodge',
        error: 'This email is linked to more than one business. Go back to the business chooser, choose the business you want, then sign in again.'
      };
    }

    if (row?.reason === 'not_found_or_wrong_password' || row?.reason === 'missing_credentials' || row?.found === false) {
      return {
        user: null,
        code: row?.reason === 'missing_credentials' ? 'wrong_password' : 'account_not_found',
        error: row?.reason === 'missing_credentials'
          ? 'Enter your email and password to sign in.'
          : 'No active staff account matched that email and password.'
      };
    }

    const contract = normalizeAuthContractRow(row);

    if (!contract.ok) {
      return {
        user: null,
        code: 'auth_failed_real',
        error: contract.reason || 'Invalid authenticate_user_for_device contract response.',
        details: { source: 'authenticate_user_for_device', payload: row || null }
      };
    }

    if (!contract.row.authenticated || !contract.row.session_token) {
      return {
        user: null,
        code: 'wrong_password',
        error: 'That password is incorrect. Please try again or ask a manager to reset it.'
      };
    }

    return {
      user: toSafeUser(contract.row),
      source: 'device_bootstrap',
      session_token: contract.row.session_token,
      session_expires_at: contract.row.session_expires_at
    };
  } catch (error) {
    return {
      user: null,
      code: 'server_unreachable',
      error: error?.message || 'The server could not verify this sign-in.'
    };
  }
}

function normalizeDesktopProductMemberships(value) {
  if (!Array.isArray(value)) throw new Error('The server returned an invalid business membership list.');
  const seen = new Set();
  return value.map((membership) => {
    if (!membership || typeof membership !== 'object' || Array.isArray(membership)) {
      throw new Error('The server returned an invalid business membership row.');
    }
    const row = /** @type {Record<string, unknown>} */ (membership);
    const lodgeId = normalizeLodgeId(row.lodge_id);
    if (!lodgeId || (row.role !== undefined && typeof row.role !== 'string') || seen.has(lodgeId)) {
      throw new Error('The server returned an incomplete business membership.');
    }
    seen.add(lodgeId);
    return {
      lodge_id: lodgeId,
      lodge_display_name: typeof row.lodge_display_name === 'string' ? row.lodge_display_name : '',
      property_type: typeof row.property_type === 'string' ? row.property_type : '',
      role: typeof row.role === 'string' ? row.role : ''
    };
  });
}

async function authenticateWithSupabaseAuth(emailLower, password, selectedLodgeId = null, discoveryOnly = false) {
  if (!password) {
    return { user: null, code: 'wrong_password', error: 'Enter your password to sign in.' };
  }

  try {
    const authClient = buildSupabaseAuthClient();
    const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
      email: emailLower,
      password
    });

    if (authError) {
      const message = authError.message || 'Supabase Auth could not verify this sign-in.';
      if (/invalid login credentials|invalid credentials/i.test(message)) {
        return {
          user: null,
          code: 'supabase_auth_not_migrated',
          error: 'This account is not available in Supabase Auth yet.'
        };
      }
      return {
        user: null,
        code: 'auth_failed_real',
        error: message,
        details: { source: 'supabase_auth' }
      };
    }

    const accessToken = authData?.session?.access_token;
    if (!accessToken) {
      return {
        user: null,
        code: 'auth_failed_real',
        error: 'Supabase Auth did not return an access token.',
        details: { source: 'supabase_auth' }
      };
    }

    const { data: membershipRows, error: membershipError } = await authClient.rpc('list_desktop_product_memberships', {
      p_product_id: getRuntimeProductId()
    });
    if (membershipError) {
      return {
        user: null,
        code: 'multi_company_login_unavailable',
        error: 'This database needs the latest multi-company sign-in update before this account can be used.'
      };
    }

    let memberships;
    try {
      memberships = normalizeDesktopProductMemberships(membershipRows);
    } catch (error) {
      return {
        user: null,
        code: 'multi_company_login_unavailable',
        error: error?.message || 'The server returned invalid business memberships.'
      };
    }
    if (discoveryOnly) {
      return { user: null, code: 'authenticated_membership_discovery', memberships };
    }
    // A cached profile is only a local convenience, not the user's company
    // selection. Restaurant and bar companies share this product, so silently
    // preferring the last one would make an email with both memberships open
    // the wrong business and bypass the chooser.
    const requestedLodgeId = normalizeLodgeId(selectedLodgeId);
    if (requestedLodgeId && !memberships.some((membership) => normalizeLodgeId(membership.lodge_id) === requestedLodgeId)) {
      return {
        user: null,
        code: 'invalid_company_selection',
        error: 'That company is not available for this account in this Tsa Bonno app.',
        memberships
      };
    }
    if (!requestedLodgeId && memberships.length > 1) {
      return {
        user: null,
        code: 'company_selection_required',
        error: 'This email belongs to more than one restaurant/bar company. Choose which one to open.',
        memberships
      };
    }
    if (!requestedLodgeId && memberships.length === 0) {
      const product = getProductDefinition(getRuntimeProductId());
      return { user: null, code: 'account_not_found', error: `This account is not assigned to a ${product.name} company.` };
    }

    const targetLodgeId = requestedLodgeId || normalizeLodgeId(memberships[0]?.lodge_id);
    const { data, error } = await authClient.rpc('authenticate_user_from_supabase', {
      p_lodge_id: targetLodgeId,
      p_session_type: 'desktop'
    });
    if (error) {
      if (/could not find the function|schema cache|authenticate_user_from_supabase/i.test(error.message || '')) {
        return {
          user: null,
          code: 'supabase_auth_unavailable',
          error: error.message
        };
      }
      return {
        user: null,
        code: 'auth_failed_real',
        error: error.message || 'Could not link this Supabase Auth user to the current lodge.',
        details: { source: 'authenticate_user_from_supabase' }
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    const contract = normalizeAuthContractRow(row);
    if (!contract.ok) {
      return {
        user: null,
        code: 'auth_failed_real',
        error: contract.reason || 'Invalid Supabase Auth contract response.',
        details: { source: 'authenticate_user_from_supabase', payload: row || null }
      };
    }

    const normalized = contract.row;
    if (!normalized.found) {
      return {
        user: null,
        code: 'account_not_found',
        error: 'This sign-in is not linked to the selected business. Verify the Auth email or ask a business admin to reconcile the existing account link.'
      };
    }
    if (!isStaffAccountActive(normalized)) {
      return {
        user: null,
        code: 'account_inactive',
        error: normalized.status === 'archived'
          ? 'This staff account has been archived. Ask an admin to restore it before signing in.'
          : 'This staff account is suspended. Ask an admin to reactivate it before signing in.'
      };
    }

    if (!normalized.authenticated || !normalized.session_token) {
      return {
        user: null,
        code: 'auth_failed_real',
        error: 'The server did not issue a valid Tsa Bonno session for this Supabase Auth user.',
        details: { source: 'authenticate_user_from_supabase' }
      };
    }

    return {
      user: toSafeUser(normalized),
      source: 'supabase_auth',
      session_token: normalized.session_token,
      session_expires_at: normalized.session_expires_at
    };
  } catch (error) {
    return {
      user: null,
      code: 'supabase_auth_unavailable',
      error: error?.message || 'Supabase Auth could not be reached.'
    };
  }
}

/** Authenticates a business identity only to enumerate its server-authorized product memberships.
 * This does not issue a Tsa Bonno business session or select an operating business. The eventual
 * destination must authenticate again against its exact business ID.
 * @param {string} email @param {string} password
 */
export async function getAuthenticatedProductMemberships(email, password) {
  const result = await authenticateWithSupabaseAuth(normalizeEmail(email), password, null, true);
  if (result?.code === 'authenticated_membership_discovery' && Array.isArray(result.memberships)) {
    return { ok: true, memberships: result.memberships };
  }
  return {
    ok: false,
    code: result?.code || 'membership_verification_unavailable',
    error: result?.error || 'Business access could not be verified.'
  };
}

export async function createSupabaseAuthUserForStaff(emailLower, password) {
  if (!emailLower || !password) return null;
  const metadata = {
    lodge_id: state.lodgeId,
    app: 'boroko-bookings'
  };

  if (state.adminDb) {
    try {
      const { data, error } = await state.adminDb.auth.admin.createUser({
        email: emailLower,
        password,
        email_confirm: true,
        user_metadata: metadata
      });
      if (error) {
        console.warn('[AUTH] Supabase Auth admin staff create skipped:', {
          email: emailLower,
          message: error.message
        });
      } else {
        return data?.user?.id || null;
      }
    } catch (error) {
      console.warn('[AUTH] Supabase Auth admin staff create failed:', {
        email: emailLower,
        message: error?.message || 'unknown_error'
      });
    }
  }

  try {
    const authClient = buildSupabaseAuthClient();
    const { data, error } = await authClient.auth.signUp({
      email: emailLower,
      password,
      options: { data: metadata }
    });
    if (error) {
      console.warn('[AUTH] Supabase Auth staff signup skipped:', {
        email: emailLower,
        message: error.message
      });
      return null;
    }
    return data?.user?.id || null;
  } catch (error) {
    console.warn('[AUTH] Supabase Auth staff signup failed:', {
      email: emailLower,
      message: error?.message || 'unknown_error'
    });
    return null;
  }
}

export async function loginUser(email, password, selectedLodgeId = null) {
  authTrace('db.loginUser start', {
    email,
    normalizedEmail: normalizeEmail(email),
    lodge_id: state.lodgeId,
    passwordLength: typeof password === 'string' ? password.length : null,
    hasPassword: typeof password === 'string' ? password.length > 0 : false
  });
  console.log('\n[DB LOGIN ATTEMPT]');
  console.log('[DB LOGIN] lodgeId:', state.lodgeId);
  console.log('[DB LOGIN] email:', normalizeEmail(email));
  clearBackendSession();
  await checkOnline();
  if (!state.lodgeId && !state.isOnline) {
    const result = {
      user: null,
      code: 'no_profile_selected',
      error: 'Connect to the internet and sign in once so this computer can download your lodge profile.'
    };
    authTrace('db.loginUser final return', result);
    return result;
  }
  const emailLower = normalizeEmail(email);

  // Only the picker may provide a company for an online sign-in. The saved
  // active profile is a local convenience for offline access, never an implicit
  // online company choice for a multi-company Restaurant & Bar account.
  const explicitLodgeId = normalizeLodgeId(selectedLodgeId) || null;
  // The saved offline profile may still scope a trusted-session fallback, but
  // the chosen business always wins when one was selected.
  const effectiveLodgeId = normalizeLodgeId(selectedLodgeId || state.lodgeId) || null;

  if (state.isOnline) {
    const online = await authenticateOnline(emailLower, password, explicitLodgeId);
    authTrace('db.loginUser online auth summary', {
      email: emailLower,
      explicit_lodge_id: explicitLodgeId,
      offline_fallback_lodge_id: effectiveLodgeId,
      code: online?.code || null,
      source: online?.source || null,
      has_user: Boolean(online?.user),
      membership_count: Array.isArray(online?.memberships) ? online.memberships.length : null
    });
    if (online.user) {
      let authContext;
      try {
        applyBackendSession({
          token: online.session_token,
          expires_at: online.session_expires_at,
          session_type: 'desktop'
        });
        const authenticatedLodgeId = normalizeLodgeId(online.user?.lodge_id);
        if (!authenticatedLodgeId) {
          throw new Error('The server authenticated this user but did not return a lodge ID.');
        }
        authContext = await getLodgeAuthContext(authenticatedLodgeId);
        const membership = Array.isArray(online.memberships)
          ? online.memberships.find((row) => normalizeLodgeId(row?.lodge_id) === authenticatedLodgeId) || null
          : null;
        const businessClassification = await assertAuthenticatedLodgeMatchesCurrentProduct(
          authenticatedLodgeId,
          online.user,
          membership
        );
        if (businessClassification) online.user.business_classification = businessClassification;
        if (!state.lodgeId || authenticatedLodgeId !== normalizeLodgeId(state.lodgeId)) {
          ensureReadyProfileForLodge(authenticatedLodgeId, {
            label: authContext?.lodge_display_name || online.user?.name || 'Existing Lodge'
          });
        }
      } catch (e) {
        clearBackendSession();
        console.error('[AUTH REAL ERROR]', {
          message: e?.message,
          code: e?.code,
          details: e?.details,
          hint: e?.hint,
          stack: e?.stack
        });

        return {
          user: null,
          code: e?.code || 'auth_failed_real',
          error: e?.message || 'Unknown authentication error',
          details: {
            code: e?.code,
            hint: e?.hint,
            details: e?.details
          }
        };
      }

      if (!authContext?.lodge_id || normalizeLodgeId(authContext.lodge_id) !== normalizeLodgeId(state.lodgeId)) {
        clearBackendSession();
        console.warn('[AUTH TRACE] schema error wrapper hit', {
          source: 'get_lodge_auth_context_mismatch',
          expected_lodge_id: state.lodgeId,
          returned_lodge_id: authContext?.lodge_id || null
        });
        const result = {
          user: null,
          code: 'auth_failed_real',
          error: 'get_lodge_auth_context returned a lodge_id that does not match this device.',
          details: {
            source: 'get_lodge_auth_context',
            expected_lodge_id: state.lodgeId,
            returned_lodge_id: authContext?.lodge_id || null
          }
        };
        authTrace('db.loginUser final return', result);
        return result;
      }
      if (authContext.deleted) {
        clearBackendSession();
        const result = { user: null, code: 'company_disabled', error: 'This company has been disabled. Contact support.' };
        authTrace('db.loginUser final return', result);
        return result;
      }
      try {
        const { data: outletAccess } = await state.supabase.rpc('get_user_outlet_access', {
          p_user_id: online.user.id,
          p_lodge_id: state.lodgeId
        });
        if (outletAccess) {
          online.user.allowed_outlet_ids = outletAccess.allowed_outlet_ids || [];
        }
      } catch {
        if (!online.user.allowed_outlet_ids) online.user.allowed_outlet_ids = [];
      }
      await touchUserPresence({
        userId: online.user.id,
        lodgeId: state.lodgeId,
        sessionType: 'desktop',
        markSignIn: true
      });
      if (online.source !== 'supabase_auth') {
        await createSupabaseAuthUserForStaff(emailLower, password);
      }
      await cacheSuccessfulLogin(online.user, emailLower, password);
      // Authentication is complete once the trusted session is cached.
      // Refreshing every operational table can be expensive for larger lodges,
      // so do it in the background instead of delaying or timing out login.
      refreshAllCaches().catch((error) => {
        console.warn('[AUTH] background cache refresh delayed:', error?.message || error);
      });
      const result = {
        user: online.user,
        mode: 'online',
        source: online.source,
        session_token: online.session_token,
        session_expires_at: online.session_expires_at
      };
      authTrace('db.loginUser final return', { ...result, session_token: result.session_token ? '[present]' : null });
      return result;
    }

    // These are definitive online answers — never hide them behind offline fallback.
    const definitiveOnlineCodes = new Set([
      'wrong_password',
      'account_not_found',
      'wrong_lodge',
      'backend_auth_schema_outdated',
      'auth_failed_real',
      'company_selection_required',
      'invalid_company_selection',
      'multi_company_login_unavailable',
      'account_inactive',
      'company_disabled',
      'ambiguous_lodge',
      'product_profile_mismatch',
      'BAR_LOCAL_AUTHORITY_REQUIRED',
      'BUSINESS_CLASSIFICATION_UNAVAILABLE'
    ]);
    if (definitiveOnlineCodes.has(online.code)) {
      logAuthFailure(online.code, { email: emailLower });
      authTrace('db.loginUser final return', {
        ...online,
        memberships: Array.isArray(online.memberships) ? `[${online.memberships.length}]` : null
      });
      return online;
    }

    console.warn('[AUTH] offline fallback decision:', {
      email: emailLower,
      reason: online.code || 'server_unreachable',
      using_offline_fallback: true
    });
    const savedSession = restoreSavedTrustedSession(emailLower, password, effectiveLodgeId);
    if (savedSession.user) {
      try {
        assertOfflineSessionMatchesCurrentProduct(savedSession.user);
      } catch (e) {
        const result = {
          user: null,
          code: e?.code || 'product_profile_mismatch',
          error: e?.message || 'This saved session belongs to a different Tsa Bonno product.'
        };
        authTrace('db.loginUser final return', result);
        return result;
      }
      const result = {
        user: savedSession.user,
        mode: 'offline_trusted_session',
        warning: 'Opened the saved trusted session because the server could not verify the account right now.'
      };
      authTrace('db.loginUser final return', result);
      return result;
    }
    logAuthFailure(online.code || 'server_unreachable', { email: emailLower });
    const result = {
      user: null,
      code: savedSession.code || online.code || 'server_unreachable',
      error: savedSession.error
        || online.error
        || 'The server could not verify this sign-in, and this account has no saved offline session on this computer yet.',
      memberships: online.memberships || []
    };
    authTrace('db.loginUser final return', result);
    return result;
  }

  console.warn('[AUTH] offline fallback decision:', {
    email: emailLower,
    reason: 'offline_mode',
    using_offline_fallback: true
  });
  const savedSession = restoreSavedTrustedSession(emailLower, password, effectiveLodgeId);
  if (savedSession.user) {
    try {
      assertOfflineSessionMatchesCurrentProduct(savedSession.user);
    } catch (e) {
      const result = {
        user: null,
        code: e?.code || 'product_profile_mismatch',
        error: e?.message || 'This saved session belongs to a different Tsa Bonno product.'
      };
      authTrace('db.loginUser final return', result);
      return result;
    }
    const result = {
      user: savedSession.user,
      mode: 'offline_trusted_session',
      warning: 'Opened the saved trusted session while offline.'
    };
    authTrace('db.loginUser final return', result);
    return result;
  }
  const result = {
    user: null,
    code: savedSession.code || 'no_saved_trusted_session',
    error: savedSession.error || 'No saved trusted session was found on this computer. Connect to the internet and sign in once, then offline access will work for this device.'
  };
  authTrace('db.loginUser final return', result);
  return result;
}
