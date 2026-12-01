// Investigation probe, not acceptance coverage. Executes the current validator
// with synthetic state/dependencies. No Electron, customer files, or network.
import fs from 'node:fs'
import assert from 'node:assert/strict'

const source = fs.readFileSync('src/main/domains/authSession.js', 'utf8')
const start = source.indexOf('export async function validateCurrentSession()')
assert.ok(start > 0)
const validatorSource = source.slice(start).replace('export async function', 'async function')
const state = {}
let nonceRemovals = 0
const deps = {
  state,
  getBackendSession: () => state.backendSession,
  assertCachedSettingsMatchCurrentProduct: () => true,
  clearSessionForProductMismatch: () => {},
  authTrace: () => {},
  clearBackendSession: () => { state.backendSession = null },
  clearSessionNonce: () => { nonceRemovals += 1 },
  checkOnline: async () => true,
  normalizeLodgeId: (x) => x,
  setCurrentUser: (x) => { state.currentUser = x },
  normalizeSessionUser: (x) => x,
  upsertCachedUser: () => {},
  touchUserPresence: async () => {},
  readSessionNonce: () => null,
  writeSessionNonce: () => true,
  setTimeout: () => 0,
  console: { warn() {}, log() {} }
}
const validate = new Function('deps', `const {${Object.keys(deps).join(',')}} = deps;\n${validatorSource}\nreturn validateCurrentSession;`)(deps)
const user = { id: 'synthetic-actor', role: 'admin', lodge_id: 'synthetic-lodge' }
function arrange(token, rpc) {
  Object.assign(state, {
    currentUser: { ...user }, lodgeId: user.lodge_id, isOnline: true,
    replayAuthReady: true,
    backendSession: token ? { token: 'synthetic-token', session_type: 'desktop', expires_at: '2099-01-01T00:00:00Z' } : null,
    supabase: { rpc }
  })
}
const outcomes = []
arrange(false, async () => { throw Error('No RPC expected') })
let result = await validate()
assert.ok(result && state.currentUser && state.replayAuthReady)
outcomes.push({ case: 'online_without_backend_token', returnedUser: !!result, replayAuthReady: state.replayAuthReady })

arrange(true, async () => ({ data: null, error: { code: '42501', message: 'Access denied for this lodge.' } }))
result = await validate()
assert.ok(result && state.currentUser && state.replayAuthReady)
outcomes.push({ case: 'authoritative_access_error', returnedUser: !!result, replayAuthReady: state.replayAuthReady })

arrange(true, async () => ({ data: [], error: null }))
const restored = { ...user }
result = await validate()
assert.equal(result, null)
assert.equal(state.currentUser, null)
assert.equal(state.replayAuthReady, false)
assert.equal(nonceRemovals, 1)
const app = fs.readFileSync('src/renderer/src/App.jsx', 'utf8')
assert.match(app, /return validated \|\| restored/)
outcomes.push({ case: 'server_rejects_saved_session', mainUserPresent: !!state.currentUser, rendererFallbackKeepsUser: !!(result || restored), nonceRemovals })
console.log(JSON.stringify({ observedCurrentDefects: outcomes }, null, 2))
