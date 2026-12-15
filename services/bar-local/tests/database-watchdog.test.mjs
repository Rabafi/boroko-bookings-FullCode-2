import test from 'node:test'
import assert from 'node:assert/strict'
import { createDatabaseWatchdog, DISK_CRITICAL_BYTES, DISK_WARNING_BYTES, classifyDiskVolumes } from '../dist/server.js'

const okDisk = { state: 'ok', free_bytes: 10 * 1024 ** 3, volumes: [] }

test('watchdog monitors a down database without ever restarting it, then recovers', async () => {
  let pingOk = false
  const events = []
  const watchdog = createDatabaseWatchdog({
    enabled: true,
    ping: async () => { if (!pingOk) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
    diskCheck: async () => okDisk,
    logger: { info: (r) => events.push(r.event), error: (r) => events.push(r.event) },
    intervalMs: 60000,
  })
  try {
    // Let the constructor's initial tick settle (database down, monitored).
    while (watchdog.snapshot().last_check_at === null) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(watchdog.snapshot().state, 'down')
    assert.equal(watchdog.snapshot().attempts, 0, 'monitor-only: never attempts a restart')
    assert.equal(watchdog.snapshot().last_error_code, 'ECONNREFUSED')
    await watchdog.tick()
    assert.equal(watchdog.snapshot().state, 'down')
    pingOk = true
    await watchdog.tick()
    assert.equal(watchdog.snapshot().state, 'up')
    assert.equal(watchdog.snapshot().last_error_code, null)
    assert.ok(events.includes('database.watchdog_down'))
    assert.ok(events.includes('database.watchdog_recovered'))
    assert.ok(!events.some((event) => event.includes('restart')))
  } finally {
    watchdog.stop()
  }
})

test('watchdog stays disabled (never down/recovering) when monitoring is off; disk thresholds classify pressure', async () => {
  const watchdog = createDatabaseWatchdog({
    enabled: false,
    ping: async () => { throw new Error('down') },
    diskCheck: async () => ({ state: 'critical', free_bytes: 1024, volumes: [] }),
    intervalMs: 60000,
  })
  try {
    await watchdog.tick()
    await watchdog.tick()
    assert.equal(watchdog.snapshot().state, 'disabled')
    assert.equal(watchdog.snapshot().disk.state, 'critical')
  } finally {
    watchdog.stop()
  }
  assert.ok(DISK_WARNING_BYTES > DISK_CRITICAL_BYTES)
  assert.ok(DISK_CRITICAL_BYTES >= 64 * 1024 * 1024)
})

test('disk classification: a healthy volume never masks an unknown required volume (F29)', () => {
  const healthy = { kind: 'database', dir: 'C:\\data', drive: 'C:\\', free_bytes: 20 * 1024 ** 3, state: 'ok' }
  const failedProbe = { kind: 'database', dir: 'D:\\wal', drive: 'D:\\', free_bytes: null, state: 'unknown' }
  const low = { kind: 'database', dir: 'D:\\wal', drive: 'D:\\', free_bytes: 1024, state: 'critical' }
  // Unknown required volume dominates a healthy one (degraded, not ok).
  assert.equal(classifyDiskVolumes([healthy, failedProbe]).state, 'unknown')
  // Critical still wins over unknown.
  assert.equal(classifyDiskVolumes([healthy, failedProbe, low]).state, 'critical')
  // Warning-only set stays warning; backup volumes never affect trading state.
  const warning = { ...healthy, free_bytes: DISK_WARNING_BYTES - 1, state: 'warning' }
  assert.equal(classifyDiskVolumes([healthy, warning]).state, 'warning')
  assert.equal(classifyDiskVolumes([healthy, { kind: 'backup', dir: 'E:\\backup', drive: 'E:\\', free_bytes: null, state: 'unknown' }]).state, 'ok')
  assert.equal(classifyDiskVolumes([healthy, { kind: 'backup', dir: 'E:\\backup', drive: 'E:\\', free_bytes: null, state: 'unknown' }]).backup_state, 'unknown')
  // No database volumes at all is unknown (never silently ok).
  assert.equal(classifyDiskVolumes([]).state, 'unknown')
})
