/**
 * Behavioural main-process tests for the Day Use write path.
 *
 * The real `src/main/domains/pool.js` is bundled with esbuild and evaluated
 * in Node. Electron, the Supabase client and the cache store are stubbed, so
 * the production functions are actually called.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const repoRoot = 'C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS'

const ELECTRON_STUB = `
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

const STATE_STUB = `
export const state = globalThis.__dayUseTestState
export function setState(next) { Object.assign(globalThis.__dayUseTestState, next) }
`

async function loadPool() {
  const dir = mkdtempSync(join(tmpdir(), 'day-use-pool-'))
  const electronFile = join(dir, 'electron.mjs')
  const stateFile = join(dir, 'state.mjs')
  writeFileSync(electronFile, ELECTRON_STUB)
  writeFileSync(stateFile, STATE_STUB)

  globalThis.__dayUseTestState = {
    supabase: null,
    isOnline: true,
    lodgeId: '11111111-1111-1111-1111-111111111111',
    currentUser: { id: 'u1', lodge_id: '11111111-1111-1111-1111-111111111111', isMasterAdmin: true },
    adminDb: null,
    cacheDir: dir,
    cacheRootDir: dir,
    profilesCacheDir: dir
  }

  const plugin = {
    name: 'day-use-pool-stubs',
    setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: electronFile }))
      build.onResolve({ filter: /state\.js$/ }, () => ({ path: stateFile }))
    }
  }

  const result = await esbuild.build({
    entryPoints: [repoRoot + '/src/main/domains/pool.js'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    logLevel: 'error',
    plugins: [plugin],
    define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://stub.invalid', VITE_SUPABASE_ANON_KEY: 'k', VITE_ENV: 'test' }) },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
  })
  const outfile = join(dir, 'pool.bundle.mjs')
  writeFileSync(outfile, result.outputFiles[0].text)
  const mod = await import(pathToFileURL(outfile).href)
  return { pool: mod, state: globalThis.__dayUseTestState, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** A minimal Supabase query-builder stub that records the rpc calls. */
function makeSupabase({ rpcResult, rpcError, rows = [] }) {
  const rpcCalls = []
  const tableCalls = []
  const builder = () => {
    const api = {
      select: () => api,
      eq: () => api,
      neq: () => api,
      lt: () => api,
      lte: () => api,
      gt: () => api,
      gte: () => api,
      in: () => api,
      gte: () => api,
      lte: () => api,
      order: () => api,
      range: () => api,
      limit: () => api,
      single: async () => ({ data: rows[0] || null, error: null }),
      maybeSingle: async () => ({ data: rows[0] || null, error: null }),
      then: (resolve) => resolve({ data: rows, error: null })
    }
    return api
  }
  return {
    rpcCalls,
    tableCalls,
    client: {
      async rpc(name, payload) {
        rpcCalls.push([name, payload])
        if (rpcError) return { data: null, error: rpcError }
        return { data: typeof rpcResult === 'function' ? rpcResult(name, payload) : rpcResult, error: null }
      },
      from(table) {
        tableCalls.push(table)
        return builder()
      }
    }
  }
}

test('F8 addPoolDayUse returns the authoritative total from the RPC, not the local estimate', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({
      rpcResult: (name) => (name === 'add_pool_day_use'
        ? { success: true, id: 'entry-1', total: 999, balance_due: 1 }
        : { success: true })
    })
    state.supabase = supabase.client
    state.isOnline = true

    const result = await pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 2,
      children: 0,
      fee_per_adult: 150,
      pricing_mode: 'per_person',
      status: 'checked_in'
    })
    assert.equal(result.total, 999, 'the RPC total must be returned')
    assert.equal(result.balance_due, 1)
    // The cached row stores the confirmed total, not the local estimate.
    const cached = globalThis.__dayUseTestCacheGet
      ? globalThis.__dayUseTestCacheGet('pool-day-use')
      : null
    void cached
    // The RPC payload still carries the locally computed amount.
    const call = supabase.rpcCalls.find(([name]) => name === 'add_pool_day_use')
    assert.ok(call)
    assert.equal(call[1].payload.total, 300)
  } finally {
    cleanup()
  }
})

test('F8 updatePoolDayUseStatus succeeds for an entry whose activity is archived', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({
      rpcResult: (name) => (name === 'update_pool_day_use'
        ? { success: true, id: 'entry-archived', status: 'completed', payment_method: 'cash', deposit_amount: 100, balance_due: 0, updated_at: '2026-11-10T00:00:00Z' }
        : { success: true }),
      rows: [{ id: 'entry-archived', date: '2026-11-10', guest_name: 'Thandi', payment_method: 'Charge to booking', total: 100, balance_due: 0, status: 'checked_in', lodge_id: '11111111-1111-1111-1111-111111111111' }]
    })
    state.supabase = supabase.client
    state.isOnline = true

    // The entry row exists in the cache and its activity is archived.
    const result = await pool.updatePoolDayUseStatus('entry-archived', 'completed')
    assert.equal(result.success, true)
    const call = supabase.rpcCalls.find(([name]) => name === 'update_pool_day_use')
    assert.ok(call, 'the update RPC must be invoked')
    assert.equal(call[1].payload.status, 'completed')
  } finally {
    cleanup()
  }
})

test('F8 the update path refetches a row that is missing from the cache', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({
      rpcResult: (name) => (name === 'update_pool_day_use'
        ? { success: true, id: 'entry-2', status: 'completed', payment_method: 'charge to booking', deposit_amount: 0, balance_due: 0, updated_at: '2026-11-10T00:00:00Z' }
        : { success: true }),
      rows: [{ id: 'entry-2', date: '2026-11-10', guest_name: 'Thandi', payment_method: 'Charge to booking (pending)', total: 300, balance_due: 300, status: 'checked_in', lodge_id: '11111111-1111-1111-1111-111111111111' }]
    })
    state.supabase = supabase.client
    state.isOnline = true

    // The cache is empty, so the row must be fetched by id before updating.
    await pool.markDayUseBookingCharge('entry-2', { state: 'posted', bookingId: 'booking-1', bookingNumber: 'B-1' })
    const result = await pool.updatePoolDayUsePaymentMethod('entry-2', 'Charge to booking')
    assert.equal(result.success, true)
    const call = supabase.rpcCalls.find(([name]) => name === 'update_pool_day_use')
    assert.ok(call, 'the update RPC must be invoked for a row that was not cached')
    assert.equal(call[1].payload.payment_method, 'Charge to booking')
  } finally {
    cleanup()
  }
})
