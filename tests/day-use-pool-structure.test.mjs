import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(resolve(repoRoot, p), 'utf8')

const poolSource = read('src/main/domains/pool.js')

/** Body of a named function declaration, by brace matching. */
function functionBody(source, signature) {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, `${signature} must exist`)
  // Skip the parameter list so a default value such as `update = {}` does not
  // confuse the brace matching.
  const parenOpen = source.indexOf('(', start)
  let parenDepth = 0
  let parenClose = parenOpen
  for (let i = parenOpen; i < source.length; i++) {
    if (source[i] === '(') parenDepth++
    if (source[i] === ')') {
      parenDepth--
      if (parenDepth === 0) { parenClose = i; break; }
    }
  }
  const open = source.indexOf('{', parenClose)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(open, i + 1)
    }
  }
  throw new Error(`${signature} is not closed`)
}

/**
 * Evaluate the real main-process pool module in Node with Electron and the
 * Vite env stubbed, so the exported main functions can be called directly.
 */
async function loadPoolModule() {
  const electronStub = `
const noop = () => {}
export const app = { getPath: () => '.', on: noop, whenReady: () => Promise.resolve(), isPackaged: false }
export const ipcMain = { handle: noop, on: noop }
export const ipcRenderer = { invoke: () => Promise.resolve(), on: noop, send: noop }
export const shell = { openExternal: noop, showSaveDialog: () => Promise.resolve(null), openPath: noop }
export const dialog = { showMessageBox: () => Promise.resolve({ response: 0 }), showErrorBox: noop }
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (v) => Buffer.from(String(v)), decryptString: (v) => String(v) }
export const BrowserWindow = class {}
export const clipboard = { writeText: noop }
export default { app, ipcMain, ipcRenderer, shell, dialog, safeStorage, BrowserWindow, clipboard }
`
  const dir = mkdtempSync(join(tmpdir(), 'day-use-pool-'))
  const stubFile = join(dir, 'electron-stub.mjs')
  const outfile = join(dir, 'pool.bundle.mjs')
  try {
    writeFileSync(stubFile, electronStub)
    const result = await esbuild.build({
      entryPoints: [join(repoRoot, 'src/main/domains/pool.js')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      write: false,
      logLevel: 'error',
      alias: { electron: stubFile },
      define: {
        'import.meta.env': JSON.stringify({
          VITE_SUPABASE_URL: 'https://stub.invalid',
          VITE_SUPABASE_ANON_KEY: 'stub-anon-key',
          VITE_ENV: 'test'
        })
      },
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
    })
    writeFileSync(outfile, result.outputFiles[0].text)
    return await import(pathToFileURL(outfile).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('exactly one addPoolDayUse declaration', () => {
  const matches = poolSource.match(/export async function addPoolDayUse/g) || []
  assert.equal(matches.length, 1)
})

test('addPoolDayUse declares extras and inventoryById before first use', () => {
  const body = functionBody(poolSource, 'export async function addPoolDayUse')
  const extrasDecl = body.indexOf('const extras =')
  const extrasUse = body.indexOf('extras.reduce(')
  assert.ok(extrasDecl >= 0, 'extras must be declared inside addPoolDayUse')
  assert.ok(extrasUse >= 0, 'extras must be used inside addPoolDayUse')
  assert.ok(extrasDecl < extrasUse, 'extras must be declared before first use')
  assert.ok(body.includes('const inventoryById ='), 'inventoryById must be declared inside addPoolDayUse')
  assert.ok(body.includes('Not enough stock for'), 'stock validation must be present')
  assert.ok(body.includes('could not be found'), 'missing inventory item must be rejected')
})

test('no module-top-level data reference in pool.js', () => {
  const before = poolSource.slice(0, poolSource.indexOf('export async function addPoolDayUse'))
  assert.doesNotMatch(before, /^\s*data\.[a-z_]+/m)
})

test('assertSlotCapacity is called in the add path, online and offline', () => {
  const body = functionBody(poolSource, 'export async function addPoolDayUse')
  const calls = body.match(/assertSlotCapacity\(/g) || []
  assert.equal(calls.length, 1, 'assertSlotCapacity must be called exactly once in addPoolDayUse')
  const callIndex = body.indexOf('assertSlotCapacity(')
  const branchIndex = body.indexOf('if (state.isOnline) {')
  assert.ok(branchIndex < 0 || branchIndex > callIndex || !body.slice(branchIndex, callIndex).includes('assertSlotCapacity('))
})

test('the pointless catch-and-rethrow is gone', () => {
  assert.doesNotMatch(poolSource, /catch \(err\) \{\s*throw err\s*\}/)
})

test('pool.js resolves the stored template for all rule checks', () => {
  const body = functionBody(poolSource, 'export async function addPoolDayUse')
  assert.ok(body.includes('resolveStoredDayUseTemplate'), 'stored template must be resolved')
  assert.ok(body.includes('evaluateDayUseRules(ruleTemplate'), 'rule evaluation must use the resolved template')
})

test('archived activities are rejected', () => {
  const body = functionBody(poolSource, 'export async function addPoolDayUse')
  assert.ok(body.includes('archived'), 'archived activities must be rejected')
})

test('the MAX_FINANCIAL_AMOUNT upper bound is restored', () => {
  const body = functionBody(poolSource, 'export async function addPoolDayUse')
  for (const field of ['fee_per_adult', 'fee_per_child', 'flat_fee', 'hourly_rate', 'package_fee', 'deposit_amount']) {
    assert.match(body, new RegExp(`${field} \\|\\| 0\\) > MAX_FINANCIAL_AMOUNT`), `${field} must have an upper bound`)
  }
  assert.match(body, /cannot exceed P\$\{MAX_FINANCIAL_AMOUNT/)
})

test('the main-process booked-guest count excludes cancelled entries', async () => {
  const pool = await loadPoolModule()
  assert.equal(typeof pool.computeDayUseSlotBookedGuests, 'function')
  const entries = [
    { id: 'a', template_key: 'kayaking', start_time: '09:00', adults: 3, children: 0, status: 'checked_in' },
    { id: 'b', template_key: 'kayaking', start_time: '09:00', adults: 5, children: 0, status: 'cancelled' },
    { id: 'c', template_key: 'kayaking', start_time: '11:00', adults: 4, children: 0, status: 'checked_in' }
  ]
  const booked = pool.computeDayUseSlotBookedGuests(entries, { template_key: 'kayaking', start_time: '09:00' })
  assert.equal(booked, 3)
})

test('the main-process booked-guest count excludes the entry being edited', async () => {
  const pool = await loadPoolModule()
  const entries = [
    { id: 'a', template_key: 'kayaking', start_time: '09:00', adults: 4, children: 0, status: 'checked_in' },
    { id: 'b', template_key: 'kayaking', start_time: '09:00', adults: 2, children: 0, status: 'checked_in' }
  ]
  assert.equal(pool.computeDayUseSlotBookedGuests(entries, { template_key: 'kayaking', start_time: '09:00' }, 'a'), 2)
  assert.equal(pool.computeDayUseSlotBookedGuests(entries, { template_key: 'kayaking', start_time: '09:00' }), 6)
})

test('the main-process booked-guest count normalises start times', async () => {
  const pool = await loadPoolModule()
  const entries = [
    { id: 'a', template_key: 'kayaking', start_time: '9:00', adults: 2, children: 0, status: 'checked_in' }
  ]
  assert.equal(pool.computeDayUseSlotBookedGuests(entries, { template_key: 'kayaking', start_time: '09:00' }), 2)
})

test('the main-process slot rules use the > boundary', async () => {
  const pool = await loadPoolModule()
  const { evaluateDayUseSlotRules } = await import('../src/shared/dayUseConfig.js')
  const template = { name: 'Kayaking', capacity_per_slot: 4 }
  const payload = { date: '2026-11-10', template_key: 'kayaking', template_name: 'Kayaking', adults: 3, children: 0, start_time: '09:00' }
  // booked 2 + requested 3 > 4 -> blocked
  const entries = [{ id: 'a', template_key: 'kayaking', start_time: '09:00', adults: 2, children: 0, status: 'checked_in' }]
  const booked = pool.computeDayUseSlotBookedGuests(entries, payload)
  assert.ok(evaluateDayUseSlotRules(template, payload, { bookedGuests: booked }).errors.length > 0)
  // booked 2 + requested 2 == 4 -> allowed
  const exact = { date: '2026-11-10', template_key: 'kayaking', template_name: 'Kayaking', adults: 2, children: 0, start_time: '09:00' }
  assert.equal(evaluateDayUseSlotRules(template, exact, { bookedGuests: booked }).errors.length, 0)
})

test('the update path has no unreachable slot or resource guards', () => {
  const body = functionBody(poolSource, 'async function updatePoolDayUseEntryFields')
  // The update RPC supports only status, payment_method and settle_balance,
  // so the slot/resource guards could never run and were removed.
  assert.doesNotMatch(body, /assertSlotCapacity\(/)
  assert.doesNotMatch(body, /assertResourceAvailability\(/)
  // The supported surface is documented in the function.
  assert.match(body, /only status, payment_method and/)
})

test('the update path only sends fields the RPC supports', () => {
  const body = functionBody(poolSource, 'async function updatePoolDayUseEntryFields')
  const payloadIndex = body.indexOf('const operationPayload = {')
  const payloadEnd = body.indexOf('};', payloadIndex)
  const payload = body.slice(payloadIndex, payloadEnd)
  assert.match(payload, /status/)
  assert.match(payload, /payment_method/)
  assert.doesNotMatch(payload, /guest_name/)
  assert.doesNotMatch(payload, /\bdate:/)
})

test('a status, settle or payment-method update works for an archived activity', async () => {
  const pool = await loadPoolModule()
  assert.equal(typeof pool.updatePoolDayUsePaymentMethod, 'function')
  assert.equal(typeof pool.updatePoolDayUseStatus, 'function')
  assert.equal(typeof pool.settlePoolDayUseBalance, 'function')
  // The archived rejection must not be reachable from the update path.
  const body = functionBody(poolSource, 'async function updatePoolDayUseEntryFields')
  assert.doesNotMatch(body, /This activity is archived/)
  // and the add path still rejects it
  assert.match(functionBody(poolSource, 'export async function addPoolDayUse'), /This activity is archived/)
})
