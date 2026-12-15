// @ts-check

// Runtime state is shared by the main-process domain modules. Keep this
// declaration aligned with the fields initialized here and the existing
// infrastructure/session producers; values from cache and session boundaries
// stay unknown until their consumers validate them.
/**
 * @typedef {Record<string, unknown> & {
 *   id: unknown,
 *   email: unknown,
 *   name: unknown,
 *   role: unknown,
 *   lodge_id: unknown,
 *   status: unknown,
 *   capability_overrides: Record<string, unknown>,
 *   isMasterAdmin?: unknown,
 *   allowed_outlet_ids?: unknown
 * }} MainStateUser
 */
/**
 * @typedef {object} MainState
 * @property {import('@supabase/supabase-js').SupabaseClient | undefined} supabase
 * @property {import('@supabase/supabase-js').SupabaseClient | null | undefined} adminDb
 * @property {boolean} isOnline
 * @property {string | undefined} cacheRootDir
 * @property {string | undefined} profilesCacheDir
 * @property {string | undefined} cacheDir
 * @property {MainStateUser | null} currentUser
 * @property {boolean} backupIntervalStarted
 * @property {boolean} backgroundWorkSuspended
 * @property {string | null} lodgeId
 * @property {boolean} syncInProgress
 * @property {Promise<unknown> | null} syncQueuePromise
 * @property {boolean} replayAuthReady
 * @property {number} authSessionGeneration
 * @property {string | null} authSessionGenerationToken
 * @property {DesktopAuthRuntimeStatus} authRuntimeStatus
 * @property {((status: DesktopAuthRuntimeStatus) => void) | undefined} [emitAuthRuntimeStatus]
 * @property {{ token?: unknown, expires_at?: unknown, session_type?: unknown } | null} backendSession
 * @property {number} consecutiveConnectivityFailures
 * @property {boolean} connectivityCheckInProgress
 * @property {boolean} [historicalReplayContractAvailable]
 * @property {number} [historicalReplayContractCheckedAt]
 * @property {{ stale: boolean, names: string[], attempts: number, lastError: string, lastFailedAt: string | number | null }} syncRefreshState
 * @property {string | null} lastSuccessfulSyncAt
 * @property {ReturnType<typeof setTimeout> | null} syncRefreshRetryTimer
 * @property {string | null} lastUsageSyncAt
 * @property {boolean} _initialized
 * @property {string} [deviceId]
 * @property {{ id?: unknown, name?: unknown, email?: unknown } | null} [user]
 * @property {(type: string, table: string, data: unknown, id?: unknown, meta?: Record<string, unknown>) => unknown} [queueOperation]
 * @property {string} [reviewBookingId]
 * @property {string} [collectPaymentBookingId]
 * @property {number} [posSubmitDeadlineMs] Optional test-only POS network deadline override; production falls back to the module's fixed deadline.
 * @typedef {{status: 'checking'|'authenticated'|'offline_trusted'|'validation_unavailable'|'sign_in_required'|'access_denied', generation: number, actorId: string|null, lodgeId: string|null, reason: string, at: string, tokenPresent: boolean, clientBound: boolean}} DesktopAuthRuntimeStatus
 */
/** @type {MainState} */
export const state = {
  supabase: undefined,
  adminDb: undefined,
  isOnline: false,
  cacheRootDir: undefined,
  profilesCacheDir: undefined,
  cacheDir: undefined,
  currentUser: null,
  backupIntervalStarted: false,
  backgroundWorkSuspended: false,
  lodgeId: null,
  syncInProgress: false,
  syncQueuePromise: null,
  replayAuthReady: false,
  authSessionGeneration: 0,
  authSessionGenerationToken: null,
  authRuntimeStatus: {
    status: 'checking', generation: 0, actorId: null, lodgeId: null,
    reason: 'startup', at: new Date().toISOString(), tokenPresent: false, clientBound: false
  },
  backendSession: null,
  consecutiveConnectivityFailures: 0,
  connectivityCheckInProgress: false,
  syncRefreshState: {
    stale: false,
    names: [],
    attempts: 0,
    lastError: '',
    lastFailedAt: null
  },
  lastSuccessfulSyncAt: null,
  syncRefreshRetryTimer: null,
  lastUsageSyncAt: null,
  _initialized: false
}

export function resetState() {
  if (state.syncRefreshRetryTimer) {
    clearTimeout(state.syncRefreshRetryTimer)
  }

  state.supabase = undefined
  state.adminDb = undefined
  state.isOnline = false
  state.cacheRootDir = undefined
  state.profilesCacheDir = undefined
  state.cacheDir = undefined
  state.currentUser = null
  state.backupIntervalStarted = false
  state.backgroundWorkSuspended = false
  state.lodgeId = null
  state.syncInProgress = false
  state.syncQueuePromise = null
  state.replayAuthReady = false
  state.authSessionGeneration += 1
  state.authSessionGenerationToken = null
  state.authRuntimeStatus = {
    status: 'checking', generation: state.authSessionGeneration, actorId: null, lodgeId: null,
    reason: 'reset', at: new Date().toISOString(), tokenPresent: false, clientBound: false
  }
  state.backendSession = null
  state.consecutiveConnectivityFailures = 0
  state.connectivityCheckInProgress = false
  state.syncRefreshState = {
    stale: false,
    names: [],
    attempts: 0,
    lastError: '',
    lastFailedAt: null
  }
  state.lastSuccessfulSyncAt = null
  state.syncRefreshRetryTimer = null
  state.lastUsageSyncAt = null
  state._initialized = false
}
