// Runs only against the project's guarded disposable PostgreSQL harness.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHarness } from './harness.mjs'
import { runMigrations } from '../scripts/lib/migrate.mjs'

const dateOffset = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)

test('installed calendar is scoped, versioned and fail-closed', async t => {
  // The project harness checks the loopback target and cluster identity before
  // resetting the schema. The isolated runner creates and stops that cluster.
  const h = await createHarness(t, { entitlementFeatures: ['bar_stock_purchasing_pro'] })
  const db = h.migrator
  const migration = await db.query("SELECT version FROM bar_local.schema_migrations WHERE version='0296_trading_calendar.sql'")
  assert.equal(migration.rowCount, 1)
  assert.deepEqual(await runMigrations(db), [], 'installed chain reruns without changes')

  const date = dateOffset(5), closed = dateOffset(6)
  const spec = { expected_version: 0, effective_from: date, time_zone: 'UTC', boundary_minute: 240,
    weekly: Array.from({ length: 7 }, () => [{ start: 480, end: 900 }]),
    exceptions: [{ date: closed, intervals: [] }], reason: 'Reviewed qualification hours' }
  const settings = (filters = {}, options = {}) => h.query('settings.trading_calendar', filters, options)
  const day = business_date => h.query('stock.trading_calendar_day', { business_date, outlet_id: h.outletId })
  const command = payload => h.envelope('settings.trading_calendar.set', payload)
  assert.equal((await settings()).data.version, 0)
  assert.deepEqual((await day(date)).unavailable, ['calendar_not_configured'])
  await assert.rejects(settings({}, { tokenHash: h.managerTokenHash }))
  await assert.rejects(settings({ outlet_id: randomUUID() }))
  await assert.rejects(h.call('cmd_trading_calendar_set', command(spec), { tokenHash: h.managerTokenHash }))
  await assert.rejects(h.runtime.query('SELECT * FROM bar_local.trading_calendar_versions'))

  const original = command(spec)
  const saved = await h.call('cmd_trading_calendar_set', original)
  assert.equal(saved.outcome, 'committed_local', JSON.stringify(saved.error))
  assert.equal(saved.result.version, 1)
  assert.equal((await h.call('cmd_trading_calendar_set', original)).replayed, true)
  const stale = await h.call('cmd_trading_calendar_set', command(spec))
  assert.equal(stale.error.code, 'VERSION_CONFLICT')
  for (const invalid of [
    { ...spec, expected_version: 1, effective_from: dateOffset(1) },
    { ...spec, expected_version: 1, time_zone: 'Not/AZone' },
    { ...spec, expected_version: 1, weekly: [[{ start: 30, end: 60 }, { start: 40, end: 80 }], ...spec.weekly.slice(1)] },
    { ...spec, expected_version: 1, exceptions: [{ date: closed, intervals: [] }, { date: closed, intervals: [] }] }
  ]) {
    const refused = await h.call('cmd_trading_calendar_set', command(invalid))
    assert.equal(refused.error.code, 'VALIDATION_FAILED', JSON.stringify(refused))
  }
  const result = await day(date)
  assert.equal(result.complete, true)
  assert.equal(result.data.calendar_version, 1)
  assert.equal(result.data.basis, 'planned_schedule_only')
  assert.equal(Date.parse(result.data.scheduled_intervals[0].start), Date.parse(date + 'T12:00:00Z'))
  assert.deepEqual((await day(closed)).data.scheduled_intervals, [])
  await assert.rejects(h.query('stock.trading_calendar_day', { outlet_id: randomUUID(), business_date: date }))
  await assert.rejects(h.query('stock.trading_calendar_day', { business_date: '2026-02-30' }))

  const second = await h.newRuntimeClient()
  const attempts = [command({ ...spec, expected_version: 1, reason: 'Concurrent A' }),
    command({ ...spec, expected_version: 1, reason: 'Concurrent B' })]
  const replies = await Promise.all([
    h.call('cmd_trading_calendar_set', attempts[0]),
    h.callWith(second, 'cmd_trading_calendar_set', attempts[1])
  ])
  assert.equal(replies.filter(r => r.outcome === 'committed_local').length, 1)
  assert.equal(replies.filter(r => r.error?.code === 'VERSION_CONFLICT').length, 1)
  assert.equal((await settings()).data.version, 2)
  assert.equal((await day(date)).data.calendar_version, 2)
  assert.equal((await db.query("SELECT count(*)::int n FROM bar_local.audit_log WHERE action='settings.trading_calendar.set'")).rows[0].n, 2)

  const offsets = await db.query("SELECT bar_local.trading_calendar_offsets('2026-03-08','America/New_York') AS offsets")
  assert.deepEqual(offsets.rows[0].offsets.sort((a, b) => a - b), [-18000, -14400])
  const wall = await db.query(`SELECT
    bar_local.trading_calendar_resolve('2026-03-08 02:30','America/New_York',ARRAY[-18000,-14400]) AS gap,
    bar_local.trading_calendar_resolve('2026-11-01 01:30','America/New_York',ARRAY[-18000,-14400]) AS fold`)
  assert.deepEqual(wall.rows[0], { gap: null, fold: null })
  const off = h.envelope('owner.addon.set', { addon_key: 'bar_stock_purchasing_pro', enabled: false, expected_version: 0 })
  assert.equal((await h.call('cmd_owner_addon_set', off)).outcome, 'committed_local')
  await assert.rejects(settings())
  await assert.rejects(day(date))
  await assert.rejects(h.call('cmd_trading_calendar_set', command({ ...spec, expected_version: 2 })))
})
