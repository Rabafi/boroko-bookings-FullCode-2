import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLocalHposDisplaysApi } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposDisplaysApi.js'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel) => readFileSync(resolve(repo, rel), 'utf8')

// Phase 1 verification findings V05-V09 (three-phase plan §1.03): mount-time
// ReferenceErrors and missing guards that made essential Bar routes crash.
// Rendered Chromium proof remains the F38 external gate; these pin the
// source-level causes and the V07 adapter behaviour with a fake bridge.

test('V05: HposMySales imports useRef for its generation guards', () => {
  const src = read('src/renderer/src/components/hospitality-pos/HposMySales.jsx')
  assert.match(src, /import \{[^}]*\buseRef\b[^}]*\} from 'react'/)
  assert.match(src, /const loadSeqRef = useRef\(0\)/)
  assert.match(src, /const loadScopeRef = useRef\(''\)/)
})

test('V06: RestaurantTaxReturns imports useMemo used by the local branch', () => {
  const src = read('src/renderer/src/components/restaurant-accounting/RestaurantTaxReturns.jsx')
  assert.match(src, /import \{[^}]*\buseMemo\b[^}]*\} from 'react'/)
  assert.match(src, /const localApi=useMemo\(/)
})

test('V07: customer-display reads return idle for verified-empty and reject malformed rows', async () => {
  const displayApiFor = (data) => createLocalHposDisplaysApi({
    query: async () => ({
      complete: true,
      data,
      scope: { business_id: 'b', outlet_id: 'o1', device_id: 'd1', actor_staff_id: 's1' },
      snapshot_watermark: 7,
      pagination: { has_more: false, next_cursor: null },
      unavailable: []
    }),
    command: async () => { throw new Error('reads must not dispatch') },
    getOpenIntents: async () => [],
    retryOperation: async () => { throw new Error('reads must not retry') }
  }, { outletId: 'o1', deviceId: 'd1' })
  // Verified-empty allowed response -> idle (null), never a throw.
  assert.equal(await displayApiFor(null).readCustomerDisplay(), null)
  // Malformed populated response (missing items/source) -> refusal surfaces.
  await assert.rejects(displayApiFor({ source: 'live_basket' }).readCustomerDisplay(), /incomplete presentation/)
  // Committed sale without verified totals -> refusal, never a stale total.
  await assert.rejects(displayApiFor({
    source: 'committed_sale', estimated: true, sale_id: '11111111-1111-4111-8111-111111111111',
    items: [], created_at: new Date().toISOString(), subtotal: 1, discount_total: 0, tax_total: 0, tip_total: 0, total: 1
  }).readCustomerDisplay(), /could not be verified/)
})

test('V08: OpenChecks imports and invokes quarantineRecoveryRecord for damaged split/transfer records', () => {
  const src = read('src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx')
  assert.match(src, /import \{[^}]*quarantineRecoveryRecord[^}]*\} from ".*posTabRecovery"/s)
  assert.match(src, /quarantineRecoveryRecord\("split", \{ sourceTabId: tab\.id, raw \}\)/)
  assert.match(src, /quarantineRecoveryRecord\("transfer", \{ sourceTabId: tab\.id, raw \}\)/)
  assert.match(src, /outcome: TAB_RECOVERY_OUTCOMES\.NEEDS_REVIEW, corrupt: true/)
})

test('training mode is mounted and reachable from the installed UI', () => {
  const app = read('src/renderer/src/App.jsx')
  assert.match(app, /TrainingSetup/)
  assert.match(app, /TrainingFrame/)
  assert.match(app, /trainingStatus && !trainingStatus\.configured/)
  const preload = read('src/preload/index.js')
  assert.match(preload, /trainingLaunch: \(\) => invoke\('barLocal:trainingLaunch'\)/)
  const hub = read('src/renderer/src/components/hospitality-pos/HposManageHub.jsx')
  assert.match(hub, /Open practice Bar/)
  assert.match(hub, /trainingLaunch/)
  const frame = read('src/renderer/src/components/hospitality-pos/BarTraining.jsx')
  assert.equal(frame.includes('window.prompt'), false, 'reset confirmation must be a typed in-app control, not window.prompt')
  assert.match(frame, /RESET_TRAINING/)
})

test('trainingLaunch handler fences already-training and open live intent launches', () => {
  const runtime = read('src/main/bar-local/electronRuntime.js')
  assert.match(runtime, /ipcMain\.handle\('barLocal:trainingLaunch'/)
  assert.match(runtime, /You are already in practice mode/)
  assert.match(runtime, /Resolve pending live operations before opening practice mode/)
  assert.match(runtime, /for \(const key of Object\.keys\(env\)\)[^\n]*BAR_LOCAL_/)
  assert.match(runtime, /setTerminalReservationServiceProvider\(null\)/)
})

test('V09: hosted GL draft button no longer references the retired submitLegacyDraft', () => {
  const src = read('src/renderer/src/components/restaurant-accounting/RestaurantGeneralLedger.jsx')
  assert.equal(src.includes('submitLegacyDraft'), false)
  assert.match(src, /Legacy hosted draft submission was retired/)
  // Local branch still reviews via the local adapter only.
  assert.match(src, /onClick=\{\(\)=>reviewDraft\(\)\}>Review draft/)
})
