/**
 * Regression coverage for the 2026-11-11 Day Use audit.
 *
 * Each test here corresponds to an audit finding and exercises the production
 * code, not a copy of it:
 *
 * - F03 an offline queued charge is not a posted charge;
 * - F08 the persisted intent envelope (including the booking revision) is
 *   reused verbatim on a retry;
 * - F05 a deposit cannot be combined with a booking charge, and a
 *   booking-owned entry cannot be collected at the desk;
 * - F06 reopening a cancelled entry rechecks the slot capacity;
 * - F08 a save attempt keeps one entry identity, so a retry cannot create a
 *   second entry and a second charge.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

import {
  buildDayUseChargeIntent,
  postDayUseCharge,
  resolveDayUseChargeState
} from '../src/shared/dayUseCharge.js'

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
export const BrowserWindow = class { static getAllWindows() { return [] } }
export const clipboard = { writeText: noop }
export default { app, ipcMain, ipcRenderer, shell, dialog, safeStorage, BrowserWindow, clipboard }
`

const STATE_STUB = `
export const state = globalThis.__dayUseAuditState
export function setState(next) { Object.assign(globalThis.__dayUseAuditState, next) }
`

async function loadPool() {
  const dir = mkdtempSync(join(tmpdir(), 'day-use-audit-'))
  const electronFile = join(dir, 'electron.mjs')
  const stateFile = join(dir, 'state.mjs')
  writeFileSync(electronFile, ELECTRON_STUB)
  writeFileSync(stateFile, STATE_STUB)

  globalThis.__dayUseAuditState = {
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
    name: 'day-use-audit-stubs',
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
  return { pool: mod, state: globalThis.__dayUseAuditState, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

async function loadBookingsMain() {
  const dir = mkdtempSync(join(tmpdir(), 'day-use-bookings-main-'))
  const electronFile = join(dir, 'electron.mjs')
  const stateFile = join(dir, 'state.mjs')
  writeFileSync(electronFile, ELECTRON_STUB)
  writeFileSync(stateFile, STATE_STUB)
  globalThis.__dayUseAuditState = {
    supabase: null, isOnline: false, lodgeId: '11111111-1111-1111-1111-111111111111',
    currentUser: { id: 'u1', lodge_id: '11111111-1111-1111-1111-111111111111', isMasterAdmin: true },
    adminDb: null, cacheDir: dir, cacheRootDir: dir, profilesCacheDir: dir
  }
  const plugin = {
    name: 'day-use-booking-main-stubs',
    setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: electronFile }))
      build.onResolve({ filter: /state\.js$/ }, () => ({ path: stateFile }))
    }
  }
  const result = await esbuild.build({
    entryPoints: [repoRoot + '/src/main/domains/bookings.js', repoRoot + '/src/main/domains/infrastructure.js', repoRoot + '/src/main/domains/sync.js'], bundle: true, format: 'esm', platform: 'node',
    target: 'node20', outdir: dir, entryNames: '[name].bundle', write: false, logLevel: 'error', plugins: [plugin],
    define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://stub.invalid', VITE_SUPABASE_ANON_KEY: 'k', VITE_ENV: 'test' }) },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
  })
  const bookingsOutput = result.outputFiles.find((file) => file.path.endsWith('bookings.bundle.js'))
  const infrastructureOutput = result.outputFiles.find((file) => file.path.endsWith('infrastructure.bundle.js'))
  const syncOutput = result.outputFiles.find((file) => file.path.endsWith('sync.bundle.js'))
  const bookingsPath = join(dir, 'bookings.bundle.mjs')
  const infrastructurePath = join(dir, 'infrastructure.bundle.mjs')
  const syncPath = join(dir, 'sync.bundle.mjs')
  writeFileSync(bookingsPath, bookingsOutput.text)
  writeFileSync(infrastructurePath, infrastructureOutput.text)
  writeFileSync(syncPath, syncOutput.text)
  const [bookings, infrastructure, sync] = await Promise.all([
    import(pathToFileURL(bookingsPath).href), import(pathToFileURL(infrastructurePath).href), import(pathToFileURL(syncPath).href)
  ])
  return { bookings, infrastructure, sync, bookingsPath, infrastructurePath, syncPath, state: globalThis.__dayUseAuditState, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** A Supabase stub that can answer each table separately. */
function makeSupabase({ rpcResult, rowsByTable = {} } = {}) {
  const rpcCalls = []
  const builder = (table) => {
    const api = {
      select: () => api,
      eq: () => api,
      neq: () => api,
      lt: () => api,
      lte: () => api,
      gt: () => api,
      gte: () => api,
      in: () => api,
      order: () => api,
      range: () => api,
      limit: () => api,
      single: async () => ({ data: (rowsByTable[table] || [])[0] || null, error: null }),
      maybeSingle: async () => ({ data: (rowsByTable[table] || [])[0] || null, error: null }),
      then: (resolve) => resolve({ data: rowsByTable[table] || [], error: null })
    }
    return api
  }
  return {
    rpcCalls,
    client: {
      async rpc(name, payload) {
        rpcCalls.push([name, payload])
        const result = typeof rpcResult === 'function' ? rpcResult(name, payload) : rpcResult
        return { data: result ?? { success: true }, error: null }
      },
      from(table) { return builder(table) }
    }
  }
}

// ------------------------------------------------------------------ F03 / F08

function makeDeps(overrides = {}) {
  const calls = { addCharge: [], updatePaymentMethod: [], markOutcome: [] }
  const deps = {
    addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return { success: true, id: 'charge-1' } },
    updatePaymentMethod: async (entryId, method) => { calls.updatePaymentMethod.push([entryId, method]); return { success: true } },
    markOutcome: async (entryId, options) => { calls.markOutcome.push([entryId, options]); return { success: true } },
    ...overrides
  }
  return { calls, deps }
}

const baseRequest = {
  entryId: 'entry-1',
  bookingId: 'booking-1',
  bookingNumber: 'INV-0001',
  total: 300,
  activityName: 'Kayaking',
  date: '2026-11-10',
  guestName: 'Kagiso',
  previousPaymentMethod: 'Cash',
  bookingUpdatedAt: '2026-11-10T08:00:00.000Z'
}

test('F03 an offline queued charge is queued, never posted', async () => {
  const { calls, deps } = makeDeps({
    addCharge: async () => ({ success: true, id: 'charge-1', offline: true, queued: true })
  })
  const outcome = await postDayUseCharge(baseRequest, deps)
  assert.equal(outcome.status, 'queued')
  assert.equal(outcome.chargePosted, false, 'a queued charge has no server receipt')
  assert.equal(outcome.queued, true)
  assert.equal(calls.updatePaymentMethod.length, 0, 'a queued charge must not flip the entry tender')
  const marker = calls.markOutcome.find(([, options]) => options.state === 'queued')
  assert.ok(marker, 'the queued state must be recorded')
  assert.equal(marker[1].queuedChargeId, 'charge-1')
})

test('F03 a queued charge is still an unresolved charge for the operator', () => {
  assert.equal(resolveDayUseChargeState('queued', 'Charge to booking (pending)'), 'unresolved-queued')
  assert.equal(resolveDayUseChargeState('queued', 'Charge to booking'), 'resolved')
})

test('F08 the intent envelope carries the booking revision and is reused verbatim', async () => {
  const { calls, deps } = makeDeps()
  await postDayUseCharge(baseRequest, deps)
  const intent = calls.addCharge[0][1]
  assert.equal(intent.expected_updated_at, '2026-11-10T08:00:00.000Z', 'the booking revision must be pinned')
  assert.equal(intent.idempotency_key, 'dayuse-charge:entry-1')
  assert.equal(intent.depends_on, 'dayuse-entry-1')

  // A retry reuses the persisted envelope: same amount, same reference, same
  // revision, even when the surrounding request changed.
  const retryCalls = []
  const retryDeps = {
    addCharge: async (bookingId, data) => { retryCalls.push(data); return { success: true, id: 'charge-1' } },
    updatePaymentMethod: async () => ({ success: true }),
    markOutcome: async () => ({ success: true })
  }
  await postDayUseCharge({
    ...baseRequest,
    total: 999,
    bookingUpdatedAt: '2026-11-11T09:00:00.000Z',
    intent
  }, retryDeps)
  assert.deepEqual(retryCalls[0], intent, 'a retry must send the original envelope unchanged')
})

test('F08 the intent envelope is derived deterministically', () => {
  const intent = buildDayUseChargeIntent(baseRequest)
  assert.equal(intent.description, 'Day Use — Kayaking — 2026-11-10')
  assert.equal(intent.category, 'Activities')
  assert.equal(intent.quantity, 1)
  assert.equal(intent.unit_price, 300)
  assert.equal(intent.outlet_id, null)
  assert.deepEqual(buildDayUseChargeIntent(baseRequest), intent)
})

// ------------------------------------------------------------------ F05 / F06 / F08

test('F05 a deposit cannot be combined with a booking charge', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({ rpcResult: { success: true, id: 'entry-1', total: 300 } })
    state.supabase = supabase.client
    state.isOnline = true

    await assert.rejects(() => pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 2,
      fee_per_adult: 150,
      pricing_mode: 'per_person',
      payment_method: 'Charge to booking',
      deposit_amount: 100
    }), /deposit/i)
  } finally {
    cleanup()
  }
})

test('F05 a zero-value entry cannot be charged to a booking', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({ rpcResult: { success: true, id: 'entry-1', total: 0 } })
    state.supabase = supabase.client
    state.isOnline = true

    await assert.rejects(() => pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 1,
      fee_per_adult: 0,
      pricing_mode: 'per_person',
      payment_method: 'Charge to booking'
    }), /positive total/i)
  } finally {
    cleanup()
  }
})

test('F05 a booking-owned entry cannot be settled at the desk', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({ rpcResult: { success: true, id: 'entry-1', total: 300 } })
    state.supabase = supabase.client
    state.isOnline = false

    // Create the entry offline so it lands in the local cache.
    const created = await pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 2,
      fee_per_adult: 150,
      pricing_mode: 'per_person',
      payment_method: 'Charge to booking (pending)'
    })

    await assert.rejects(
      () => pool.settlePoolDayUseBalance(created.id, 'Cash', true),
      /booking/i,
      'the booking ledger owns the balance'
    )
  } finally {
    cleanup()
  }
})

test('R04 offline retry with one operation ID reserves linked stock once and rejects changed reuse', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    state.isOnline = false
    writeFileSync(join(state.cacheDir, 'inventory-items.json'), JSON.stringify([{ id: 'stock-1', name: 'Configured extra', current_stock: 10, unit: 'unit' }]))
    const request = {
      intent_id: '4e6b1c2a-9d84-4f0e-8a2b-5c7d9e1f2a3b', date: '2026-11-10', guest_name: 'Guest',
      adults: 1, pricing_mode: 'flat', flat_fee: 100, extras: [{ inventory_item_id: 'stock-1', name: 'Configured extra', quantity: 1, unit_price: 5 }]
    }
    const first = await pool.addPoolDayUse(request)
    const retry = await pool.addPoolDayUse(request)
    assert.equal(retry.idempotent, true)
    assert.equal(retry.id, first.id)
    const stock = JSON.parse((await import('node:fs')).readFileSync(join(state.cacheDir, 'inventory-items.json'), 'utf8'))
    assert.equal(stock[0].current_stock, 9)
    await assert.rejects(() => pool.addPoolDayUse({ ...request, guest_name: 'Changed guest' }), /already used with different details/i)
  } finally {
    cleanup()
  }
})

test('R04 an idempotent online receipt does not decrement local stock again', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    state.isOnline = true
    writeFileSync(join(state.cacheDir, 'inventory-items.json'), JSON.stringify([{ id: 'stock-online', name: 'Extra', current_stock: 10, unit: 'unit' }]))
    const serverRows = []
    const request = {
      intent_id: '5e6b1c2a-9d84-4f0e-8a2b-5c7d9e1f2a3b', date: '2026-11-10', guest_name: 'Guest',
      adults: 1, pricing_mode: 'flat', flat_fee: 100,
      extras: [{ inventory_item_id: 'stock-online', name: 'Extra', quantity: 1, unit_price: 5 }]
    }
    const supabase = makeSupabase({
      rpcResult: (name, args) => {
        if (name === 'add_pool_day_use') serverRows.push({ ...args.payload, lodge_id: state.lodgeId })
        return { success: true, id: request.intent_id, total: 105, balance_due: 105, idempotent: true }
      },
      rowsByTable: { pool_day_use: serverRows }
    })
    state.supabase = supabase.client
    const result = await pool.addPoolDayUse(request)
    assert.equal(result.idempotent, true)
    const stock = JSON.parse((await import('node:fs')).readFileSync(join(state.cacheDir, 'inventory-items.json'), 'utf8'))
    assert.equal(stock[0].current_stock, 10)
  } finally {
    cleanup()
  }
})

test('R02 a queued marker prevents tender reassignment at the main writer boundary', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    state.isOnline = false
    const created = await pool.addPoolDayUse({ date: '2026-11-10', guest_name: 'Guest', adults: 1, pricing_mode: 'flat', flat_fee: 100, payment_method: 'Charge to booking (pending)' })
    await pool.markDayUseBookingCharge(created.id, { state: 'queued', bookingId: 'booking-1', queuedChargeId: 'charge-1' })
    await assert.rejects(() => pool.updatePoolDayUsePaymentMethod(created.id, 'Cash'), /pending or queued/i)
    await assert.rejects(() => pool.settlePoolDayUseBalance(created.id, 'Cash', true), /pending or queued|charged to a booking/i)
  } finally {
    cleanup()
  }
})

test('R06 the main writer binds its queued charge marker and dependent tender update before real replay', async () => {
  const { bookings, infrastructure, state, dir, cleanup } = await loadBookingsMain()
  try {
    const entryId = 'day-use-entry-8'
    const bookingId = 'booking-8'
    writeFileSync(join(dir, 'bookings.json'), JSON.stringify([{ id: bookingId, booking_number: 'B-8', updated_at: '2026-11-10T08:00:00Z', charges_total: 0 }]))
    writeFileSync(join(dir, 'pool-day-use.json'), JSON.stringify([{ id: entryId, guest_name: 'Guest', date: '2026-11-10', template_name: 'Activity', total: 75, payment_method: 'Charge to booking (pending)' }]))
    writeFileSync(join(dir, 'outlets.json'), JSON.stringify([]))
    writeFileSync(join(dir, 'day-use-charge-markers.json'), JSON.stringify([{
      entryId, state: 'pending', bookingId, bookingNumber: 'B-8', total: 75,
      guestName: 'Guest', date: '2026-11-10', activityName: 'Activity',
      previousPaymentMethod: 'Cash', tenderUpdated: false, queuedChargeId: '',
      intent: { description: 'Day Use — Activity — 2026-11-10', category: 'Activities', quantity: 1, unit_price: 75, outlet_id: null, idempotency_key: 'dayuse-charge:day-use-entry-8', depends_on: 'dayuse-day-use-entry-8', expected_updated_at: null }
    }]))
    const result = await bookings.addBookingCharge(bookingId, {
      id: 'local-charge-8', description: 'Day Use — Activity — 2026-11-10', category: 'Activities',
      quantity: 1, unit_price: 75, outlet_id: null, idempotency_key: 'dayuse-charge:day-use-entry-8',
      depends_on: `dayuse-${entryId}`, expected_updated_at: null
    })
    assert.equal(result.queued, true)
    const markers = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))
    assert.equal(markers[0].state, 'queued')
    assert.equal(markers[0].queuedChargeId, 'local-charge-8')
    assert.equal(markers[0].intent.idempotency_key, 'dayuse-charge:day-use-entry-8')
    const queue = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'sync-queue.json'), 'utf8'))
    const charge = queue.find((item) => item._queue_id === 'booking-charge-local-charge-8')
    const tender = queue.find((item) => item._queue_id === `dayuse-charge-apply-${entryId}`)
    assert.equal(charge._depends_on, `dayuse-${entryId}`)
    assert.equal(tender._depends_on, 'booking-charge-local-charge-8')

    queue.unshift({ type: 'rpc', table: 'add_pool_day_use', data: { payload: { id: entryId, lodge_id: state.lodgeId } }, lodge_id: state.lodgeId, _queue_id: `dayuse-${entryId}`, _state: 'pending' })
    writeFileSync(join(dir, 'sync-queue.json'), JSON.stringify(queue))
    const from = () => {
      const builder = {
        select: () => builder, eq: () => builder, neq: () => builder, in: () => builder,
        order: () => builder, range: () => builder, limit: () => builder,
        maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }),
        then: (resolve) => resolve({ data: [], error: null })
      }
      return builder
    }
    state.isOnline = true
    state.replayAuthReady = true
    state.syncRefreshState = { stale: false, names: [], attempts: 0, lastError: '', lastFailedAt: null }
    state.syncQueuePromise = null
    state.syncInProgress = false
    state.supabase = {
      rpc: async (name) => ({ data: name === 'add_booking_charge'
        ? { success: true, id: 'server-charge-8' }
        : { success: true, id: entryId, status: 'checked_in', payment_method: 'Charge to booking', updated_at: '2026-11-10T09:00:00Z' }, error: null }),
      from
    }
    const replay = await infrastructure.processSyncQueue()
    assert.equal(replay.success, true)
    const replayMarkers = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))
    assert.equal(replayMarkers[0].state, 'posted')
    assert.equal(replayMarkers[0].tenderUpdated, true)
    assert.deepEqual(JSON.parse((await import('node:fs')).readFileSync(join(dir, 'sync-queue.json'), 'utf8')), [])
  } finally {
    cleanup()
  }
})

test('F06 reopening a cancelled entry rechecks the slot capacity', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const supabase = makeSupabase({
      rpcResult: (name) => (name === 'update_pool_day_use'
        ? { success: true, id: 'entry-cancelled', status: 'checked_in', payment_method: 'Cash', deposit_amount: 0, balance_due: 200, updated_at: '2026-11-10T00:00:00Z' }
        : { success: true }),
      rowsByTable: {
        pool_day_use: [{
          id: 'entry-busy',
          date: '2026-11-10',
          template_key: 'kayaking',
          template_name: 'Kayaking',
          start_time: '09:00',
          status: 'checked_in',
          adults: 2,
          children: 0,
          resource_key: null,
          resource_name: null
        }]
      }
    })
    state.supabase = supabase.client
    state.isOnline = false

    const created = await pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Thandi',
      adults: 2,
      fee_per_adult: 100,
      pricing_mode: 'per_person',
      status: 'cancelled',
      start_time: '09:00',
      template_key: 'kayaking',
      template_name: 'Kayaking',
      activity_rules: {
        key: 'kayaking',
        name: 'Kayaking',
        capacity_per_slot: 2,
        min_participants: 0,
        max_participants: 0,
        operating_days: [0, 1, 2, 3, 4, 5, 6]
      }
    })

    state.isOnline = true
    await assert.rejects(
      () => pool.updatePoolDayUseStatus(created.id, 'checked_in'),
      /time slot/i,
      'the reopened entry must not exceed the slot capacity'
    )
    assert.equal(
      supabase.rpcCalls.some(([name]) => name === 'update_pool_day_use'),
      false,
      'a rejected reactivation must not write the entry'
    )
  } finally {
    cleanup()
  }
})

test('F08 one save attempt keeps one entry identity', async () => {
  const { pool, state, cleanup } = await loadPool()
  try {
    const intentId = '3f6b1c2a-9d84-4f0e-8a2b-5c7d9e1f2a3b'
    const serverRows = []
    let addCount = 0
    const supabase = makeSupabase({
      rpcResult: (name, args) => {
        if (name !== 'add_pool_day_use') return { success: true }
        addCount += 1
        serverRows.push({ ...args.payload, id: intentId, lodge_id: 'lodge-1', total: 200, balance_due: 200, payment_method: 'Cash' })
        if (addCount === 1) serverRows.push({ ...args.payload, id: 'other-full-party', adults: 2, children: 0, lodge_id: 'lodge-1' })
        return { success: true, id: intentId, total: 200, balance_due: 200, ...(addCount > 1 ? { idempotent: true } : {}) }
      },
      rowsByTable: { pool_day_use: serverRows }
    })
    state.supabase = supabase.client
    state.isOnline = true

    const first = await pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 2,
      fee_per_adult: 100,
      pricing_mode: 'per_person',
      template_name: 'Activity',
      start_time: '09:00',
      activity_rules: { name: 'Activity', capacity_per_slot: 2 },
      intent_id: intentId
    })
    assert.equal(first.id, intentId, 'the caller intent must become the entry id')
    const addCall = supabase.rpcCalls.find(([name]) => name === 'add_pool_day_use')
    assert.equal(addCall[1].payload.id, intentId)

    // The same attempt replayed must not create a second entry.
    const second = await pool.addPoolDayUse({
      date: '2026-11-10',
      guest_name: 'Kagiso',
      adults: 2,
      fee_per_adult: 100,
      pricing_mode: 'per_person',
      template_name: 'Activity',
      start_time: '09:00',
      activity_rules: { name: 'Activity', capacity_per_slot: 2 },
      intent_id: intentId
    })
    assert.equal(second.id, intentId)
    assert.equal(second.idempotent, true)
    assert.equal(
      supabase.rpcCalls.filter(([name]) => name === 'add_pool_day_use').length,
      2,
      'an online replay must be validated by the authoritative idempotency contract'
    )
    for (const changed of [
      { deposit_amount: 10 },
      { status: 'cancelled' },
      { hourly_rate: 120 },
      { duration_hours: 2 }
    ]) {
      await assert.rejects(() => pool.addPoolDayUse({
        date: '2026-11-10', guest_name: 'Kagiso', adults: 2, fee_per_adult: 100,
        pricing_mode: 'per_person', template_name: 'Activity', start_time: '09:00',
        activity_rules: { name: 'Activity', capacity_per_slot: 2 }, intent_id: intentId, ...changed
      }), /already used with different details/i)
    }
  } finally {
    cleanup()
  }
})

test('N05 an exact online create replay survives the activity becoming archived', async () => {
  const { pool, state, dir, cleanup } = await loadPool()
  try {
    const intentId = '60606060-6060-4060-8060-606060606060'
    const savedRows = []
    writeFileSync(join(dir, 'day_use_config.json'), JSON.stringify([{ lodge_id: 'lodge-1', templates: [{ key: 'activity', name: 'Activity', archived: false }], resources: [] }]))
    const supabase = makeSupabase({
      rpcResult: (name) => name === 'add_pool_day_use' ? { success: true, id: intentId, total: 200, balance_due: 200, idempotent: true } : { success: true },
      rowsByTable: { pool_day_use: savedRows }
    })
    state.supabase = supabase.client
    state.isOnline = true
    const request = {
      date: '2026-11-22', guest_name: 'Kagiso', adults: 2, fee_per_adult: 100,
      pricing_mode: 'per_person', template_key: 'activity', template_name: 'Activity',
      start_time: '09:00', activity_rules: { name: 'Activity', capacity_per_slot: 2 }, intent_id: intentId
    }
    const first = await pool.addPoolDayUse(request)
    const createPayload = supabase.rpcCalls.find(([name]) => name === 'add_pool_day_use')[1].payload
    savedRows.push({ ...createPayload, id: intentId, lodge_id: 'lodge-1', total: 200, balance_due: 200 })
    writeFileSync(join(dir, 'day_use_config.json'), JSON.stringify([{ lodge_id: 'lodge-1', templates: [{ key: 'activity', name: 'Activity', archived: true }], resources: [] }]))
    const replay = await pool.addPoolDayUse(request)
    assert.equal(first.id, intentId)
    assert.equal(replay.idempotent, true)
    assert.equal(supabase.rpcCalls.filter(([name]) => name === 'add_pool_day_use').length, 2)
    await assert.rejects(() => pool.addPoolDayUse({ ...request, deposit_amount: 10 }), /already used with different details/i)
  } finally {
    cleanup()
  }
})

test('N06 an exact online deleted-create receipt clears cached state and has no active visit side effects', async () => {
  const { pool, state, dir, cleanup } = await loadPool()
  try {
    const entryId = '61616161-6161-4161-8161-616161616161'
    writeFileSync(join(dir, 'pool-day-use.json'), JSON.stringify([{ id: entryId, date: '2026-11-22', guest_name: 'Stale pending entry', status: 'checked_in', _pending_sync: true, extras: [] }]))
    const supabase = makeSupabase({
      rpcResult: (name) => name === 'add_pool_day_use'
        ? { success: true, id: entryId, total: 100, balance_due: 100, idempotent: true, deleted: true }
        : { success: true },
      rowsByTable: { pool_day_use: [] }
    })
    state.supabase = supabase.client
    state.isOnline = true

    const result = await pool.addPoolDayUse({
      intent_id: entryId, date: '2026-11-22', guest_name: 'Stale pending entry', adults: 1,
      pricing_mode: 'flat', flat_fee: 100, payment_method: 'Charge to booking', extras: []
    })
    const cached = JSON.parse(readFileSync(join(dir, 'pool-day-use.json'), 'utf8'))
    assert.deepEqual(result, { id: entryId, deleted: true, idempotent: true })
    assert.deepEqual(cached, [], 'a tombstone must remove the stale cached active/pending row')
    assert.equal(existsSync(join(dir, 'activity-log.json')), false, 'a tombstone must not log an active visit')
  } finally {
    cleanup()
  }
})

test('N06 sync review keeps a deleted Day Use create parked until the ledger is checked', () => {
  const panel = readFileSync(join(repoRoot, 'src/renderer/src/components/SystemHealthPanel.jsx'), 'utf8')
  assert.match(panel, /item\._last_failure_code === 'DAY_USE_CREATE_DELETED'/)
  assert.match(panel, /The original Day Use entry was deleted\. Check the booking ledger before creating a replacement\./)
  assert.match(panel, /!requiresDayUseDeleteReview && \([\s\S]*?Try Again/)
})

test('N06 a deleted create tombstone after restart parks the create and blocks queued charge and tender dependents', async () => {
  const { state, infrastructurePath, dir, cleanup } = await loadBookingsMain()
  try {
    const entryId = '62626262-6262-4262-8262-626262626262'
    const parentId = `dayuse-${entryId}`
    const chargeQueueId = `booking-charge-charge-${entryId}`
    const tenderQueueId = `dayuse-charge-apply-${entryId}`
    writeFileSync(join(dir, 'pool-day-use.json'), JSON.stringify([{ id: entryId, lodge_id: state.lodgeId, date: '2026-11-23', guest_name: 'Offline guest', status: 'checked_in', total: 80, payment_method: 'Charge to booking (pending)', _pending_sync: true, extras: [{ inventory_item_id: 'extra-1', quantity: 1 }] }]))
    writeFileSync(join(dir, 'inventory-items.json'), JSON.stringify([{ id: 'extra-1', current_stock: 9 }]))
    writeFileSync(join(dir, 'day-use-charge-markers.json'), JSON.stringify([{ entryId, state: 'queued', bookingId: 'booking-1', queuedChargeId: `charge-${entryId}`, total: 80, tenderUpdated: false }]))
    writeFileSync(join(dir, 'sync-queue.json'), JSON.stringify([
      { type: 'rpc', table: 'add_pool_day_use', data: { payload: { id: entryId, lodge_id: state.lodgeId, extras: [{ inventory_item_id: 'extra-1', quantity: 1 }] } }, lodge_id: state.lodgeId, _queue_id: parentId, _state: 'pending' },
      { type: 'rpc', table: 'add_booking_charge', data: { payload: { description: 'Day Use — Activity', category: 'Activities', quantity: 1, unit_price: 80, idempotency_key: `dayuse-charge:${entryId}` } }, lodge_id: state.lodgeId, _queue_id: chargeQueueId, _depends_on: parentId, _local_charge_id: `charge-${entryId}`, _state: 'pending' },
      { type: 'rpc', table: 'update_pool_day_use', data: { payload: { id: entryId, lodge_id: state.lodgeId, payment_method: 'Charge to booking', status: 'checked_in' } }, lodge_id: state.lodgeId, _queue_id: tenderQueueId, _depends_on: chargeQueueId, _state: 'pending' }
    ]))
    const restartState = {
      ...state, isOnline: true, replayAuthReady: true, syncInProgress: false, syncQueuePromise: null,
      syncRefreshState: { stale: false, names: [], attempts: 0, lastError: '', lastFailedAt: null }
    }
    const callsPath = join(dir, 'restart-rpc-calls.json')
    const resultPath = join(dir, 'restart-result.json')
    const prelude = `
      globalThis.__dayUseAuditState = ${JSON.stringify(restartState)};
      const calls = [];
      const builderFor = () => {
        const builder = { select: () => builder, eq: () => builder, neq: () => builder, in: () => builder, order: () => builder, range: () => builder, limit: () => builder, single: async () => ({ data: null, error: null }), maybeSingle: async () => ({ data: null, error: null }), then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject) };
        return builder;
      };
      globalThis.__dayUseAuditState.supabase = {
        rpc: async (name, payload) => { calls.push(name); return { data: name === 'add_pool_day_use' ? { success: true, id: ${JSON.stringify(entryId)}, total: 80, balance_due: 80, idempotent: true, deleted: true } : { success: true }, error: null }; },
        from: () => builderFor()
      };
      const mod = await import(${JSON.stringify(pathToFileURL(infrastructurePath).href)});
      const result = await mod.processSyncQueue();
      const fs = await import('node:fs');
      fs.writeFileSync(${JSON.stringify(callsPath)}, JSON.stringify(calls));
      fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(result));
    `
    const restarted = spawnSync(process.execPath, ['--input-type=module', '-e', prelude], { encoding: 'utf8', timeout: 45000, windowsHide: true })
    assert.equal(restarted.status, 0, restarted.stderr || restarted.stdout)
    const calls = JSON.parse(readFileSync(callsPath, 'utf8'))
    assert.deepEqual(calls, ['add_pool_day_use'], 'charge and tender RPCs must never be dispatched')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'pool-day-use.json'), 'utf8')), [], 'the deleted row must not return to the active cache')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')), [], 'no tombstoned create or dependent action may remain silently retryable')
    const failed = JSON.parse(readFileSync(join(dir, 'sync-failed.json'), 'utf8'))
    assert.equal(failed.length, 3, 'the create and both dependents must remain in durable manual review')
    assert.deepEqual(new Set(failed.map((item) => item._queue_id)), new Set([parentId, chargeQueueId, tenderQueueId]))
    assert.ok(failed.every((item) => item.manualRetryOnly === true))
    const deletedCreateFailure = failed.find((item) => item._queue_id === parentId)
    assert.ok(deletedCreateFailure.lastError.includes('entry was deleted'))
    assert.equal(deletedCreateFailure._last_failure_code, 'DAY_USE_CREATE_DELETED')
    assert.equal(JSON.parse(readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))[0].state, 'queued')
  } finally {
    cleanup()
  }
})

test('N06 bulk and targeted retry leave a deleted Day Use create parked for ledger review', async () => {
  const { sync, dir, cleanup } = await loadBookingsMain()
  try {
    const tombstoneId = 'dayuse-deleted-create'
    const retryableId = 'dayuse-retryable-update'
    writeFileSync(join(dir, 'sync-failed.json'), JSON.stringify([
      {
        type: 'rpc', table: 'add_pool_day_use',
        data: { payload: { id: 'deleted-entry' } },
        _queue_id: tombstoneId, retryCount: 5, manualRetryOnly: true,
        _last_failure_code: 'DAY_USE_CREATE_DELETED',
        lastError: 'The original Day Use entry was deleted; check the booking ledger.'
      },
      {
        type: 'rpc', table: 'update_pool_day_use',
        data: { payload: { id: 'retryable-entry' } },
        _queue_id: retryableId, retryCount: 2, lastError: 'Temporary network error.'
      }
    ]))

    const bulkResult = await sync.retrySyncItems()
    assert.equal(bulkResult.retried, 1, 'bulk retry should requeue eligible work while leaving the tombstone parked')
    assert.equal(bulkResult.remaining, 1)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')).map((item) => item._queue_id), [retryableId])

    const targetedResult = await sync.retrySyncItems([tombstoneId])
    assert.equal(targetedResult.retried, 0, 'targeting the deleted create must not requeue it')
    assert.equal(targetedResult.remaining, 1)
    const failed = JSON.parse(readFileSync(join(dir, 'sync-failed.json'), 'utf8'))
    assert.equal(failed.length, 1)
    assert.equal(failed[0]._queue_id, tombstoneId)
    assert.equal(failed[0]._last_failure_code, 'DAY_USE_CREATE_DELETED')
    assert.equal(failed[0].manualRetryOnly, true)
  } finally {
    cleanup()
  }
})


test('R06 interrupted queue graph writes recover in a new process with one original charge and tender dependency', async () => {
  for (const crashPoint of ['before-graph', 'after-graph']) {
    const { bookings, bookingsPath, state, dir, cleanup } = await loadBookingsMain()
    try {
      const entryId = 'restart-entry'
      const bookingId = 'restart-booking'
      const request = { description: 'Day Use — Activity — 2026-11-12', category: 'Activities', quantity: 1, unit_price: 75, outlet_id: null, idempotency_key: 'dayuse-charge:restart-entry', depends_on: 'dayuse-restart-entry', expected_updated_at: null }
      writeFileSync(join(dir, 'bookings.json'), JSON.stringify([{ id: bookingId, booking_number: 'R1', charges_total: 0 }]))
      writeFileSync(join(dir, 'pool-day-use.json'), JSON.stringify([{ id: entryId, date: '2026-11-12', total: 75, payment_method: 'Charge to booking (pending)' }]))
      const prelude = 'import fs from "node:fs"; globalThis.__dayUseAuditState = ' + JSON.stringify(state) + '; const mod = await import(' + JSON.stringify(pathToFileURL(bookingsPath).href) + ');'
      const fault = crashPoint === 'before-graph'
        ? 'const open = fs.openSync; fs.openSync = function(path,...args) { if (String(path).endsWith("sync-queue.json.tmp")) process.exit(73); return open.call(this,path,...args) };'
        : 'const rename = fs.renameSync; let markers=0; fs.renameSync = function(from,to) { if (String(to).endsWith("day-use-charge-markers.json") && ++markers === 2) process.exit(74); return rename.call(this,from,to) };'
      const invoke = 'await mod.addBookingCharge(' + JSON.stringify(bookingId) + ',' + JSON.stringify(request) + ');'
      const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', prelude + fault + invoke], { encoding: 'utf8', timeout: 45000, windowsHide: true })
      assert.equal(crashed.status, crashPoint === 'before-graph' ? 73 : 74, crashed.stderr)
      const marker = JSON.parse(readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))[0]
      assert.equal(marker.state, 'pending')
      assert.ok(marker.queuedChargeId)
      if (crashPoint === 'before-graph') assert.equal(existsSync(join(dir, 'sync-queue.json')), false)
      else assert.equal(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')).length, 2)
      const restarted = spawnSync(process.execPath, ['--input-type=module', '-e', prelude + invoke + invoke], { encoding: 'utf8', timeout: 45000, windowsHide: true })
      assert.equal(restarted.status, 0, restarted.stderr)
      const queue = JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8'))
      assert.equal(queue.length, 2)
      assert.equal(queue[0]._queue_id, 'booking-charge-' + marker.queuedChargeId)
      assert.equal(queue[1]._depends_on, queue[0]._queue_id)
      assert.equal(JSON.parse(readFileSync(join(dir, 'bookings.json'), 'utf8'))[0].charges_total, 75)
      assert.equal(JSON.parse(readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))[0].state, 'queued')
      // Older versions could leave only the parent with no marker queue ID.
      // Recover that existing identity and append its missing child once.
      const legacyMarker = JSON.parse(readFileSync(join(dir, 'day-use-charge-markers.json'), 'utf8'))[0]
      writeFileSync(join(dir, 'day-use-charge-markers.json'), JSON.stringify([{ ...legacyMarker, queuedChargeId: '' }]))
      writeFileSync(join(dir, 'sync-queue.json'), JSON.stringify([queue[0]]))
      const legacyRecovery = await bookings.addBookingCharge(bookingId, request)
      assert.equal(legacyRecovery.id, marker.queuedChargeId)
      assert.equal(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')).length, 2)
      assert.equal(JSON.parse(readFileSync(join(dir, 'bookings.json'), 'utf8'))[0].charges_total, 75)
      await assert.rejects(() => bookings.addBookingCharge(bookingId, { ...request, unit_price: 76 }), /different saved details/)
      assert.equal(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')).length, 2)
      writeFileSync(join(dir, 'sync-failed.json'), JSON.stringify([queue[0]]))
      writeFileSync(join(dir, 'sync-queue.json'), JSON.stringify([queue[1]]))
      await assert.rejects(() => bookings.addBookingCharge(bookingId, request), /needs recovery in Sync/)
      assert.equal(JSON.parse(readFileSync(join(dir, 'sync-queue.json'), 'utf8')).length, 1)
    } finally { cleanup() }
  }
})


test('R01 a marker flush failure prevents creating either queue operation', async () => {
  const { bookings, dir, cleanup } = await loadBookingsMain()
  const fs = (await import('node:fs')).default
  const originalFlush = fs.fsyncSync
  try {
    writeFileSync(join(dir, 'bookings.json'), JSON.stringify([{ id: 'flush-booking', charges_total: 0 }]))
    fs.fsyncSync = () => { throw new Error('Injected marker flush failure') }
    await assert.rejects(() => bookings.addBookingCharge('flush-booking', {
      description: 'Day Use — Activity', quantity: 1, unit_price: 75,
      idempotency_key: 'dayuse-charge:flush-entry', depends_on: 'dayuse-flush-entry', expected_updated_at: null
    }), /Injected marker flush failure/)
    assert.equal(existsSync(join(dir, 'sync-queue.json')), false)
    assert.equal(existsSync(join(dir, 'booking-charges.json')), false)
  } finally { fs.fsyncSync = originalFlush; cleanup() }
})
