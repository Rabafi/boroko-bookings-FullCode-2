import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  classifyLocalBarStart,
  readProtectedLocalBarScope
} from '../../src/shared/barLocalAuthorityView.js'

const shell = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/LocalBarHposShell.jsx', import.meta.url), 'utf8')
const login = readFileSync(new URL('../../src/renderer/src/components/Login.jsx', import.meta.url), 'utf8')
const runtime = readFileSync(new URL('../../src/main/bar-local/electronRuntime.js', import.meta.url), 'utf8')

const BUSINESS_ID = 'e513f287-3c0d-4a8a-9e30-3c498de85b99'
const OUTLET_ID = '1fa934c2-981b-4d4e-8c02-1851cd96c4ea'
const AUTHORITY_ID = 'a7cf64e8-bf07-4bb6-ac6e-7129c6b26fc7'

const commissioned = {
  authority_mode: 'bar_local',
  configured: true,
  workspace_isolation: 'dedicated_bar',
  saved_bar_completion: 'complete',
  business_name: 'Rabafi Pub',
  adapter: {
    has_local_client: true,
    authority: {
      authority_mode: 'bar_local',
      business_id: BUSINESS_ID,
      outlet_ids: [OUTLET_ID],
      active_outlet_id: OUTLET_ID,
      authority_id: AUTHORITY_ID,
      authority_epoch: 3
    }
  }
}

const draft = {
  authority_mode: 'cloud',
  configured: false,
  workspace_isolation: 'dedicated_bar',
  saved_bar_completion: 'draft',
  setup_prefill: { entry_mode: 'commission', business_name: 'New Bar' },
  adapter: null
}

const unreadable = {
  authority_mode: 'cloud',
  configured: false,
  workspace_isolation: 'dedicated_bar',
  saved_bar_completion: 'complete',
  setup_prefill: { entry_mode: 'commission', business_name: 'Rabafi Pub' },
  adapter: null
}

test('commissioned Bar with stale commissioning prefill is still a saved authority', () => {
  const state = classifyLocalBarStart({ ...commissioned, setup_prefill: { entry_mode: 'commission', business_name: 'Rabafi Pub' } })
  assert.equal(state.kind, 'saved_authority')
  assert.equal(state.scope.business_id, BUSINESS_ID)
  assert.equal(state.scope.active_outlet_id, OUTLET_ID)
  assert.equal(state.scope.authority_epoch, 3)
})

test('commissioned Bar without prefill is a saved authority', () => {
  assert.equal(classifyLocalBarStart({ ...commissioned, setup_prefill: null }).kind, 'saved_authority')
})

test('a chooser label or commissioning prefill grants no authority', () => {
  const metadataOnly = {
    authority_mode: 'cloud',
    configured: false,
    workspace_isolation: 'dedicated_bar',
    saved_bar_completion: 'draft',
    business_name: 'Rabafi Pub',
    setup_prefill: { entry_mode: 'commission', business_name: 'Rabafi Pub' },
    adapter: null
  }
  assert.equal(readProtectedLocalBarScope(metadataOnly), null)
  assert.equal(classifyLocalBarStart(metadataOnly).kind, 'setup')
})

test('an adapter without a local client or a complete scope grants no authority', () => {
  const noClient = { ...commissioned, adapter: { ...commissioned.adapter, has_local_client: false } }
  assert.equal(readProtectedLocalBarScope(noClient), null)
  const missingOutlet = {
    ...commissioned,
    adapter: { ...commissioned.adapter, authority: { ...commissioned.adapter.authority, active_outlet_id: '00000000-0000-4000-8000-000000000000' } }
  }
  assert.equal(readProtectedLocalBarScope(missingOutlet), null)
  const missingEpoch = {
    ...commissioned,
    adapter: { ...commissioned.adapter, authority: { ...commissioned.adapter.authority, authority_epoch: null } }
  }
  assert.equal(readProtectedLocalBarScope(missingEpoch), null)
})

test('an actual draft resumes setup and is never treated as a saved authority', () => {
  assert.equal(readProtectedLocalBarScope(draft), null)
  assert.equal(classifyLocalBarStart(draft).kind, 'setup')
})

test('a completed Bar whose protected profile cannot be loaded is a local error state, not commissioning', () => {
  assert.equal(readProtectedLocalBarScope(unreadable), null)
  assert.equal(classifyLocalBarStart(unreadable).kind, 'unreadable_saved_profile')
  // A stale `commission` hint must not reopen commissioning over the error.
  assert.equal(classifyLocalBarStart({
    ...unreadable,
    setup_prefill: { entry_mode: 'commission', business_name: 'Rabafi Pub' }
  }).kind, 'unreadable_saved_profile')
})

test('an explicit join or restore is preserved even when a completed profile is unreadable', () => {
  assert.equal(classifyLocalBarStart({
    ...unreadable,
    setup_prefill: { entry_mode: 'join', business_name: 'Rabafi Pub' }
  }).kind, 'setup')
  assert.equal(classifyLocalBarStart({
    ...unreadable,
    setup_prefill: { entry_mode: 'restore', business_name: 'Rabafi Pub' }
  }).kind, 'setup')
})

test('an explicit Restaurant workspace is not a local Bar state', () => {
  assert.equal(classifyLocalBarStart({
    authority_mode: 'cloud',
    configured: false,
    workspace_isolation: 'standard',
    saved_bar_completion: null,
    adapter: null
  }).kind, 'none')
})

test('the shell reads the pre-login business scope from the protected adapter only', () => {
  assert.match(shell, /import \{ classifyLocalBarStart \} from '\.\.\/\.\.\/\.\.\/\.\.\/shared\/barLocalAuthorityView\.js'/)
  assert.match(shell, /const localStart = classifyLocalBarStart\(status\)/)
  assert.match(shell, /const savedLocalScope = localStart\.kind === 'saved_authority' \? localStart\.scope : null/)
  assert.match(shell, /business\.id \|\| bootstrap\?\.scope\?\.business_id \|\| session\?\.business_id\s*\|\| savedLocalScope\?\.business_id/)
  assert.doesNotMatch(shell, /status\.business_id|status\.adapter\?\.business_id|status\.active_outlet_id|status\.active_outlet_name|status\.authority_id|status\.currency/)
})

test('a valid signed-out saved Bar goes to the existing local Login first', () => {
  const unreadableAt = shell.indexOf("localStart.kind === 'unreadable_saved_profile'")
  const selectionAt = shell.indexOf('!session && !businessId')
  const loginAt = shell.indexOf('<Login', selectionAt)
  const wizardAt = shell.indexOf('<BarMainServerSetupWizard')
  assert.ok(unreadableAt > 0 && unreadableAt < selectionAt, 'the unreadable-profile error must precede the setup/draft branch')
  assert.ok(selectionAt < loginAt, 'the saved authority must skip the selection/wizard branch and reach Login')
  assert.ok(wizardAt > 0, 'the genuine commissioning wizard must remain available for a real draft')
  assert.match(shell, /<Login\s+localAuthority=\{true\}/)
})

test('the unreadable-profile screen keeps commissioning and cloud sign-in out of the failure path', () => {
  const start = shell.indexOf('function LocalBarSavedProfileUnavailable')
  const end = shell.indexOf('function LocalBarRouteUnavailable')
  assert.ok(start > 0 && end > start)
  const errorScreen = shell.slice(start, end)
  assert.match(errorScreen, /showWorkspaceChooser/)
  assert.match(errorScreen, /Back to Bar setup choices/)
  assert.doesNotMatch(errorScreen, /selectCloudWorkspace|BarMainServerSetupWizard|barLocal\.login|#\/login/)
})

test('local sign-in still submits only through barLocal.login', () => {
  const start = login.indexOf('const res = localAuthority')
  const end = login.indexOf('else if (!localAuthority && res?.code', start)
  const localSubmit = login.slice(start, end)
  assert.match(localSubmit, /const res = localAuthority[\s\S]*?await window\.api\.barLocal\.login\(\{ email, password \}\)/)
  assert.match(localSubmit, /await window\.api\.barLocal\.login\(\{ display_name: staffName\.trim\(\), pin: password \}\)/)
  assert.match(localSubmit, /if \(localAuthority \? Boolean\(res\?\.session\?\.staff && res\?\.session\?\.outlet_id\)/)
})

test('the main process publishes only credential-free saved setup completion for this route', () => {
  assert.match(runtime, /#readSavedBarCompletion\(\)/)
  assert.match(runtime, /saved_bar_completion: this\.dedicatedLocalWorkspace \? this\.#readSavedBarCompletion\(\) : null/)
})
