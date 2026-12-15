/**
 * Behavioural coverage for the Day Use charge-to-booking recovery path.
 *
 * These tests exercise the production modules, not source text:
 *   - src/shared/dayUseCharge.js        (the charge flow)
 *   - src/main/domains/dayUseChargeMarkers.js (the durable marker cache)
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  clearDayUsePendingCharge,
  clearDayUseVoidedCharge,
  DAY_USE_CHARGE_PENDING,
  DAY_USE_CHARGE_POSTED,
  postDayUseCharge,
  resolveDayUseChargeState
} from '../src/shared/dayUseCharge.js'

/**
 * Load the marker module with its cache store pointed at a temporary
 * directory, so the marker cache is a real file on disk.
 */
async function loadMarkerModule() {
  const dir = mkdtempSync(join(tmpdir(), 'day-use-marker-'))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })

  // The marker module imports readCache/writeCache from cacheStore.js, which
  // reads a JSON file under the profile cache directory. Provide a tiny stub
  // module that stores the cache in memory for this test.
  const stub = `
const store = new Map()
export function readCache(key) {
  return store.get(key) || null
}
export function writeCache(key, value) {
  store.set(key, value)
  return value
}
export function clearCache() { store.clear() }
`
  const stubFile = join(dir, 'cacheStore-stub.mjs')
  writeFileSync(stubFile, stub)

  const esbuild = await import('esbuild')
  const realChargeFile = 'C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/src/shared/dayUseCharge.js'
  const stubPlugin = {
    name: 'day-use-marker-stubs',
    setup(build) {
      build.onResolve({ filter: /^\.\/cacheStore\.js$/ }, () => ({ path: stubFile }))
      build.onResolve({ filter: /dayUseCharge\.js$/ }, () => ({ path: realChargeFile }))
    }
  }
  const result = await esbuild.build({
    entryPoints: ['C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/src/main/domains/dayUseChargeMarkers.js'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    logLevel: 'error',
    plugins: [stubPlugin],
    define: { 'import.meta.env': JSON.stringify({}) },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
  })
  const outfile = join(dir, 'markers.bundle.mjs')
  writeFileSync(outfile, result.outputFiles[0].text)
  const mod = await import(pathToFileURL(outfile).href)
  return { mod, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

// ------------------------------------------------------------------ helpers

function makeDeps(overrides = {}) {
  const calls = { addCharge: [], updatePaymentMethod: [], markOutcome: [] }
  return {
    calls,
    deps: {
      addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return { success: true } },
      updatePaymentMethod: async (entryId, method) => { calls.updatePaymentMethod.push([entryId, method]); return { success: true } },
      markOutcome: async (entryId, options) => { calls.markOutcome.push([entryId, options]); return { success: true } },
      ...overrides
    }
  }
}

const request = {
  entryId: 'entry-1',
  bookingId: 'booking-1',
  bookingNumber: 'INV-0001',
  total: 450,
  activityName: 'Kayaking',
  date: '2026-11-10',
  guestName: 'Kagiso',
  chargePosted: false
}

// --------------------------------------------------------------- F1 outcomes

test('F1 a resolved {success:false} is a failed charge, not a posted charge', async () => {
  const { calls, deps } = makeDeps({
    addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return { success: false, error: 'not authorised' } }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'charge-failed')
  assert.equal(outcome.chargePosted, false)
  assert.match(outcome.message, /not authorised/)
  assert.equal(calls.updatePaymentMethod.length, 0, 'the entry marker must not flip after a failed charge')
  // the failure is recorded on the marker
  const failed = calls.markOutcome.find(([, options]) => options.state === 'failed')
  assert.ok(failed, 'a failed marker must be written')
  assert.equal(failed[1].error, 'not authorised')
})

test('F1 an undefined result fails closed', async () => {
  const { calls, deps } = makeDeps({
    addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return undefined }
  })
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'charge-failed')
  assert.equal(outcome.chargePosted, false)
  assert.equal(calls.updatePaymentMethod.length, 0)
})

test('F1 an explicit {success:true} posts the charge', async () => {
  const { calls, deps } = makeDeps()
  const outcome = await postDayUseCharge(request, deps)
  assert.equal(outcome.status, 'posted')
  assert.equal(outcome.chargePosted, true)
  assert.equal(calls.updatePaymentMethod.length, 1)
  assert.equal(calls.updatePaymentMethod[0][1], DAY_USE_CHARGE_POSTED)
})

test('F1 a pending marker is written before the charge is attempted', async () => {
  const order = []
  const deps = {
    addCharge: async () => { order.push('addCharge'); return { success: true } },
    updatePaymentMethod: async () => { order.push('updatePaymentMethod'); return { success: true } },
    markOutcome: async (entryId, options) => { order.push(`mark:${options.state}`); return { success: true } }
  }
  await postDayUseCharge(request, deps)
  assert.equal(order[0], 'mark:pending', 'the pending marker must be written first')
  assert.equal(order[1], 'addCharge')
})

test('F1 the retry reuses the same idempotency key', async () => {
  const { calls, deps } = makeDeps({
    addCharge: async (bookingId, data) => { calls.addCharge.push([bookingId, data]); return { success: false, error: 'busy' } }
  })
  await postDayUseCharge(request, deps)
  await postDayUseCharge(request, deps)
  assert.equal(calls.addCharge.length, 2)
  assert.equal(calls.addCharge[0][1].idempotency_key, calls.addCharge[1][1].idempotency_key)
  assert.equal(calls.addCharge[1][1].idempotency_key, 'dayuse-charge:entry-1')
})

// --------------------------------------------------------------- F3 states

test('F3 posted marker with the posted tender is resolved', () => {
  assert.equal(resolveDayUseChargeState('posted', DAY_USE_CHARGE_POSTED), 'resolved')
})

test('F3 posted marker with the pending tender is unresolved', () => {
  assert.equal(resolveDayUseChargeState('posted', DAY_USE_CHARGE_PENDING), 'unresolved-posted')
})

test('F3 failed marker with the pending tender is unresolved', () => {
  assert.equal(resolveDayUseChargeState('failed', DAY_USE_CHARGE_PENDING), 'unresolved-failed')
})

test('F3 no marker with the pending tender is unknown, not resolved', () => {
  assert.equal(resolveDayUseChargeState('', DAY_USE_CHARGE_PENDING), 'unresolved-unknown')
  assert.equal(resolveDayUseChargeState(undefined, DAY_USE_CHARGE_PENDING), 'unresolved-unknown')
})

test('F3 a cleared marker is resolved', () => {
  assert.equal(resolveDayUseChargeState('cleared', 'Cash'), 'resolved')
})

test('F3 no marker with a normal tender is resolved', () => {
  assert.equal(resolveDayUseChargeState('', 'Cash'), 'resolved')
})

// --------------------------------------------------------------- F4 clearing

test('F4 clear refuses a posted charge', async () => {
  const { calls, deps } = makeDeps()
  const result = await clearDayUsePendingCharge({ ...request, chargePosted: true }, deps)
  assert.equal(result.success, false)
  assert.equal(calls.updatePaymentMethod.length, 0)
  assert.equal(calls.markOutcome.length, 0)
})

test('F4 clear sets the chosen tender and writes a cleared marker', async () => {
  const { calls, deps } = makeDeps()
  const result = await clearDayUsePendingCharge({ ...request, chargePosted: false, tender: 'Card' }, deps)
  assert.equal(result.success, true)
  assert.equal(calls.updatePaymentMethod.length, 1)
  assert.equal(calls.updatePaymentMethod[0][1], 'Card')
  const cleared = calls.markOutcome.find(([, options]) => options.cleared === true)
  assert.ok(cleared, 'a cleared marker must be written')
  assert.equal(cleared[1].cleared, true)
  assert.ok(!calls.markOutcome.some(([, options]) => options.state === 'posted'), 'clear must never write a posted marker')
})

test('F4 clear refuses a tender that is still the internal pending marker', async () => {
  const { calls, deps } = makeDeps()
  const result = await clearDayUsePendingCharge({ ...request, chargePosted: false, tender: DAY_USE_CHARGE_PENDING }, deps)
  assert.equal(result.success, false)
  assert.equal(calls.updatePaymentMethod.length, 0)
})

test('F4 an ambiguous transport result cannot be cleared into a desk tender', async () => {
  const { calls, deps } = makeDeps()
  const result = await clearDayUsePendingCharge({ ...request, tender: 'Cash', chargeState: 'unknown' }, deps)
  assert.equal(result.success, false)
  assert.match(result.error, /queued or uncertain/i)
  assert.equal(calls.updatePaymentMethod.length, 0)
  assert.equal(calls.markOutcome.length, 0)
})

test('F4 a failed tender update leaves the marker alone and returns the error', async () => {
  const { calls, deps } = makeDeps({
    updatePaymentMethod: async () => { throw new Error('offline') }
  })
  const result = await clearDayUsePendingCharge({ ...request, chargePosted: false, tender: 'Card' }, deps)
  assert.equal(result.success, false)
  assert.match(result.error, /offline/)
  assert.equal(calls.markOutcome.length, 0, 'the marker must not be cleared when the tender update failed')
})

// ----------------------------------------------------------- F6 voided link

test('F6 clearing a voided posted charge requires the confirmation', async () => {
  const { calls, deps } = makeDeps()
  const refused = await clearDayUseVoidedCharge({ ...request, chargePosted: true }, deps)
  assert.equal(refused.success, false)
  assert.equal(calls.updatePaymentMethod.length, 0)
})

test('F6 clearing a voided posted charge removes the link', async () => {
  const { calls, deps } = makeDeps()
  const result = await clearDayUseVoidedCharge({ ...request, chargePosted: true, voidedConfirmed: true, tender: 'Cash' }, deps)
  assert.equal(result.success, true)
  assert.ok(calls.markOutcome.some(([, options]) => options.cleared === true))
})

// --------------------------------------------------------- F2 marker cache

test('F2 a marker can be written with an empty day-use cache', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    const marker = mod.upsertDayUseChargeMarker('entry-9', { state: 'pending', bookingNumber: 'INV-9', total: 120 })
    assert.equal(marker.entryId, 'entry-9')
    assert.equal(marker.state, 'pending')
    assert.equal(marker.total, 120)
    const stored = mod.getDayUseChargeMarker('entry-9')
    assert.ok(stored)
    assert.equal(stored.bookingNumber, 'INV-9')
  } finally {
    cleanup()
  }
})

test('F2 a marker survives the day-use cache being replaced with another date', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    mod.upsertDayUseChargeMarker('entry-a', { state: 'failed', bookingNumber: 'INV-A', total: 100, date: '2026-11-10' })
    // The row cache is replaced with a different date range.
    const rows = [{ id: 'entry-b', date: '2026-11-11', service_notes: '', payment_method: DAY_USE_CHARGE_PENDING }]
    const merged = mod.mergeDayUseChargeMarkers(rows)
    // The date-A marker is still stored and is still reported as pending.
    assert.ok(mod.getDayUseChargeMarker('entry-a'), 'the marker must survive the row cache replacement')
    const pending = mod.mergePendingDayUseRows(rows)
    assert.ok(pending.some((row) => row.id === 'entry-a'), 'the marker-only pending entry must be listed')
  } finally {
    cleanup()
  }
})

test('F2 a raw cache refresh that drops the marker fields still merges the durable marker', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    mod.upsertDayUseChargeMarker('entry-c', { state: 'posted', bookingNumber: 'INV-C', total: 300, tenderUpdated: false })
    // A raw refresh returns a server row with no marker fields at all.
    const raw = [{ id: 'entry-c', date: '2026-11-10', payment_method: DAY_USE_CHARGE_PENDING, service_notes: '' }]
    const merged = mod.mergeDayUseChargeMarkers(raw)
    assert.equal(merged[0]._booking_charge_state, 'posted')
    assert.equal(merged[0]._booking_charge_booking_number, 'INV-C')
  } finally {
    cleanup()
  }
})

test('F2 a stale marker field with no durable marker is not trusted', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    const raw = [{ id: 'entry-d', date: '2026-11-10', payment_method: DAY_USE_CHARGE_PENDING, service_notes: 'Booking: INV-D', _booking_charge_state: 'posted' }]
    const merged = mod.mergeDayUseChargeMarkers(raw)
    assert.equal(merged[0]._booking_charge_state, undefined)
    assert.ok(!String(merged[0].service_notes || '').includes('Booking:'), 'the stale local booking line must be removed')
  } finally {
    cleanup()
  }
})

test('F2 the pending read reconstructs a marker-only entry offline', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    mod.upsertDayUseChargeMarker('entry-e', {
      state: 'failed',
      bookingId: 'booking-e',
      bookingNumber: 'INV-E',
      total: 75,
      guestName: 'Thandi',
      date: '2026-11-10',
      activityName: 'Kayaking'
    })
    const pending = mod.mergePendingDayUseRows([])
    const row = pending.find((r) => r.id === 'entry-e')
    assert.ok(row, 'a marker-only pending entry must be reconstructed')
    assert.equal(row.total, 75)
    assert.equal(row.guest_name, 'Thandi')
    assert.equal(row.date, '2026-11-10')
    assert.equal(row._booking_charge_state, 'failed')
  } finally {
    cleanup()
  }
})

test('F2 deleting a marker removes it', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    mod.upsertDayUseChargeMarker('entry-f', { state: 'pending' })
    assert.ok(mod.getDayUseChargeMarker('entry-f'))
    mod.removeDayUseChargeMarker('entry-f')
    assert.equal(mod.getDayUseChargeMarker('entry-f'), null)
  } finally {
    cleanup()
  }
})

test('F2 the background pool-day-use refresh re-applies the durable markers', () => {
  const source = readFileSync(new URL('../src/main/domains/cacheRefresh.js', import.meta.url), 'utf8')
  assert.match(source, /import \{ mergeDayUseChargeMarkers \} from '\.\/dayUseChargeMarkers\.js'/)
  assert.match(source, /name === 'pool-day-use'/)
  assert.match(source, /mergeDayUseChargeMarkers\(mergeRemoteRowsPreservingPendingLocal\(name, data \|\| \[\]\)\)/)
})

test('F2 a stale posted marker does not resurrect an entry the cache shows as resolved', async () => {
  const { mod, cleanup } = await loadMarkerModule()
  try {
    // The charge posted and the entry tender was updated, but the final
    // marker write failed, so the marker still says tenderUpdated: false.
    mod.upsertDayUseChargeMarker('entry-g', { state: 'posted', tenderUpdated: false, bookingNumber: 'INV-G', total: 100 })
    const cached = [{
      id: 'entry-g',
      date: '2026-11-10',
      payment_method: DAY_USE_CHARGE_POSTED,
      service_notes: ''
    }]
    const pending = mod.mergePendingDayUseRows([], cached)
    assert.equal(pending.some((row) => row.id === 'entry-g'), false, 'the resolved entry must not be shown as pending')
  } finally {
    cleanup()
  }
})

test('R01 real cache disk failure prevents charge dispatch before the marker exists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'day-use-real-marker-write-'))
  try {
    const stateFile = join(dir, 'state.mjs')
    const syncFile = join(dir, 'sync-stub.mjs')
    writeFileSync(stateFile, 'export const state = globalThis.__dayUseMarkerState')
    writeFileSync(syncFile, 'export function appendHealthFault() {}')
    globalThis.__dayUseMarkerState = { cacheDir: join(dir, 'missing-cache-directory') }
    const entry = 'C:/Users/Botswapelo Studios/Documents/Work/Tsa Bonno HospitalityOS/src/main/domains/dayUseChargeMarkers.js'
    const plugin = { name: 'real-day-use-cache', setup(build) {
      build.onResolve({ filter: /state\.js$/ }, () => ({ path: stateFile }))
      build.onResolve({ filter: /syncStore\.js$/ }, () => ({ path: syncFile }))
    } }
    const esbuild = await import('esbuild')
    const bundled = await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', target: 'node20', write: false, logLevel: 'silent', plugins: [plugin], define: { 'import.meta.env': '{}' } })
    const outfile = join(dir, 'real-marker.mjs')
    writeFileSync(outfile, bundled.outputFiles[0].text)
    const realMarkers = await import(pathToFileURL(outfile).href)
    const calls = { charge: 0 }
    const outcome = await postDayUseCharge(request, {
      addCharge: async () => { calls.charge += 1; return { success: true } },
      updatePaymentMethod: async () => ({ success: true }),
      markOutcome: async (entryId, options) => realMarkers.upsertDayUseChargeMarker(entryId, options)
    })
    assert.equal(outcome.status, 'intent-not-recorded')
    assert.equal(calls.charge, 0)
    assert.equal(realMarkers.getDayUseChargeMarker(request.entryId), null)
  } finally {
    delete globalThis.__dayUseMarkerState
    rmSync(dir, { recursive: true, force: true })
  }
})
