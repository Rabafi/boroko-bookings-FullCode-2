// Read-only review probe. Executes current function bodies with synthetic state.
// No Electron, customer files, credentials, or network are used.
import assert from 'node:assert/strict'
import fs from 'node:fs'
const source = fs.readFileSync('src/main/domains/authSession.js', 'utf8')
const start = source.indexOf('async function validateCurrentSessionImpl()')
const end = source.indexOf('\nlet authValidationPromise', start)
assert.ok(start >= 0 && end > start)
const state = {
  currentUser: { id: 'actor-old', lodge_id: 'lodge-1', role: 'manager' },
  lodgeId: 'lodge-1', isOnline: true, replayAuthReady: true,
  authSessionGeneration: 4, authSessionGenerationToken: 'token-old',
  backendSession: { token: 'token-old', session_type: 'desktop', expires_at: '2099-01-01T00:00:00Z' },
  supabase: { rpc: async () => ({ data: [], error: null }) }
}
const deps = {
  state,
  publishAuthRuntimeStatus: (status, reason) => { state.authRuntimeStatus = { status, reason } },
  getBackendSession: () => state.backendSession,
  assertCachedSettingsMatchCurrentProduct: () => true,
  clearSessionForProductMismatch: () => {},
  readSessionNonce: () => null,
  normalizeLodgeId: (x) => String(x || '').toLowerCase(),
  applyBackendSession: (session) => { state.backendSession = session },
  clearBackendSession: () => { state.backendSession = null },
  clearSessionNonce: () => {},
  checkOnline: async () => {
    // A successful new login occurs while the old validation awaits reachability.
    state.authSessionGeneration += 1
    state.authSessionGenerationToken = 'token-new'
    state.currentUser = { id: 'actor-new', lodge_id: 'lodge-1', role: 'manager' }
    state.backendSession = { token: 'token-new', session_type: 'desktop', expires_at: '2099-01-01T00:00:00Z' }
    return true
  },
  normalizeSessionUser: (x) => x,
  setCurrentUser: (x) => { state.currentUser = x },
  upsertCachedUser: () => {}, touchUserPresence: async () => {},
  writeSessionNonce: () => true, authTrace: () => {}, setTimeout: () => 0
}
const validate = new Function('deps', `const {${Object.keys(deps).join(',')}}=deps;\n${source.slice(start, end)}\nreturn validateCurrentSessionImpl;`)(deps)
await validate()
assert.equal(state.currentUser.id, 'actor-new')
assert.equal(state.backendSession.token, 'token-old')
const observations = [{ case: 'new_login_during_reachability', currentActor: state.currentUser.id, backendToken: state.backendSession.token, expectedBackendToken: 'token-new' }]

// An old request fails after a new login. Revalidation proves the new session
// valid, but the request-error handler then clears that successfully valid user.
state.currentUser = { id: 'actor-new', lodge_id: 'lodge-1', role: 'manager' }
state.backendSession = { token: 'token-new', session_type: 'desktop' }
state.authRuntimeStatus = { status: 'authenticated' }
const reportStart = source.indexOf('export async function reportAuthRequestFailure(')
assert.ok(reportStart > end)
const reportDeps = {
  state, validateCurrentSession: async () => {
    state.authRuntimeStatus = { status: 'authenticated' }
    return state.currentUser
  },
  publishAuthRuntimeStatus: deps.publishAuthRuntimeStatus,
  clearBackendSession: deps.clearBackendSession,
  clearSessionNonce: () => {}
}
const report = new Function('deps', `const {${Object.keys(reportDeps).join(',')}}=deps;\n${source.slice(reportStart).replace('export async function', 'async function')}\nreturn reportAuthRequestFailure;`)(reportDeps)
await report(new Error('Not authenticated'), 'old-request')
assert.equal(state.currentUser, null)
assert.equal(state.backendSession, null)
observations.push({ case: 'failed_request_after_successful_revalidation', currentActor: state.currentUser, backendToken: state.backendSession, status: state.authRuntimeStatus.status, expected: 'new valid session remains authenticated' })
console.log(JSON.stringify({ observedCurrentDefects: observations }, null, 2))
