// §5/RS08 (2026-12-18): abandoned-drill reclaim identity predicates.
// Pure unit coverage — no database, no processes touched.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { drillCleanupRecordValid, parsePostmasterPid, postmasterIdentityMatches } from '../dist/operations/recovery.js'

const root = mkdtempSync(path.join(tmpdir(), 'drill-identity-'))
const name = 'drill-11111111-2222-4333-8444-555555555555'
const drillRoot = path.join(root, name)
const data = path.join(drillRoot, 'data')

function validRecord(overrides = {}) {
  return {
    run_id: name,
    drill_root: path.resolve(drillRoot),
    data: path.resolve(data),
    port: 55499,
    system_identifier: '7654321098765432109',
    started_at: '2026-12-18T10:00:00.000Z',
    state: 'started',
    ...overrides
  }
}

test('parsePostmasterPid accepts a well-formed pid file and refuses torn ones', () => {
  const text = ['4242', data, '1797000000', '55499', 'ready', ''].join('\n')
  assert.deepEqual(parsePostmasterPid(text), { pid: 4242, dataDir: data, startEpoch: 1797000000, port: 55499 })
  assert.equal(parsePostmasterPid('4242\n'), null)
  assert.equal(parsePostmasterPid(''), null)
  assert.equal(parsePostmasterPid(['x', data, '1', '55499'].join('\n')), null)
  assert.equal(parsePostmasterPid(['4242', data, 'soon', '55499'].join('\n')), null)
  assert.equal(parsePostmasterPid(['4242', data, '1797000000', 'nope'].join('\n')), null)
})

test('drillCleanupRecordValid binds run id, canonical paths, port and sane optional identity', (t) => {
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(drillCleanupRecordValid(validRecord(), name, drillRoot, data), true)
  assert.equal(drillCleanupRecordValid(null, name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid('torn', name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ run_id: 'drill-other' }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ data: path.resolve(drillRoot, 'elsewhere') }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ port: 0 }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ started_at: 'not-a-date' }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ system_identifier: 'abc' }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ postmaster_pid: 0 }), name, drillRoot, data), false)
  assert.equal(drillCleanupRecordValid(validRecord({ postmaster_start_epoch: -5 }), name, drillRoot, data), false)
  // Legacy records without the new optional fields stay structurally valid;
  // the stronger postmaster binding is enforced at match time instead.
  const legacy = validRecord()
  delete legacy.system_identifier
  assert.equal(drillCleanupRecordValid(legacy, name, drillRoot, data), true)
})

test('postmasterIdentityMatches requires exact pid+epoch for enriched records', () => {
  const record = validRecord({ postmaster_pid: 4242, postmaster_start_epoch: 1797000000 })
  const parsed = { pid: 4242, dataDir: data, startEpoch: 1797000000, port: 55499 }
  assert.equal(postmasterIdentityMatches(record, parsed, data), true)
  assert.equal(postmasterIdentityMatches(record, { ...parsed, pid: 4243 }, data), false, 'recycled pid refuses')
  assert.equal(postmasterIdentityMatches(record, { ...parsed, startEpoch: 1797003600 }, data), false, 'different postmaster start refuses')
  assert.equal(postmasterIdentityMatches(record, { ...parsed, port: 55500 }, data), false)
  assert.equal(postmasterIdentityMatches(record, { ...parsed, dataDir: path.join(root, 'other') }, data), false)
})

test('postmasterIdentityMatches legacy window: start no earlier than 5 min before drill start', () => {
  const record = validRecord() // started_at 2026-12-18T10:00:00Z, no postmaster fields
  const startedEpoch = Math.floor(Date.parse(record.started_at) / 1000)
  const at = (epoch) => ({ pid: 4242, dataDir: data, startEpoch: epoch, port: 55499 })
  assert.equal(postmasterIdentityMatches(record, at(startedEpoch + 600), data), true)
  assert.equal(postmasterIdentityMatches(record, at(startedEpoch - 299), data), true)
  assert.equal(postmasterIdentityMatches(record, at(startedEpoch - 3600), data), false)
})
