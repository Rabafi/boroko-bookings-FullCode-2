import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProtectionSnapshot } from '../../src/renderer/src/components/hospitality-pos/barRecoveryProtection.js'

// Synthetic fixtures only, shaped like the verified adminRecoveryStatus /
// adminBackups reads (services/bar-local operations/recovery.ts + admin.ts).
const SYS = '7418529630'
const base = (id, created_at, extra = {}) => ({
  id, created_at, bytes: 1000, authenticated: true, database_matches_current: true,
  postgres_major: '17', system_identifier: SYS, timeline: 1, start_lsn: '0/1', end_lsn: '0/2',
  ...extra
})
const pkg = (created_at, extra = {}) => ({
  file_name: `bar-${created_at}.blbkup`, created_at, label: null, bytes: 10, sha256: 'ab', source: 'manual', ...extra
})
const healthyStatus = (extra = {}) => ({
  packages: [base('base-b', '2026-12-13T08:00:00.000Z')],
  current_system_identifier: SYS,
  current_postgres_major: '17',
  copy_destination: 'D:\\RecoveryCopy',
  recovery_copy: { state: 'available', created_at: '2026-12-13T09:00:00.000Z', message: 'present' },
  restore_evidence_status: 'none',
  last_verified_restore: null,
  key_configured: true,
  archive: { enabled: true, available: true, archived_count: 5, failed_count: 0, last_archived_time: '2026-12-13T07:00:00.000Z', last_failed_time: null },
  ...extra
})
const healthyBackup = (extra = {}) => ({
  ok: true,
  packages: [pkg('2026-12-13T08:05:00.000Z')],
  key_configured: true,
  disk: { backup_state: 'ok', backup_free_bytes: 10 ** 10 },
  schedule: {
    health: 'healthy', run_log_status: 'available',
    last_successful_run_at: '2026-12-13T08:05:00.000Z',
    last_run_at: '2026-12-13T08:05:00.000Z', last_run_result: 'ok'
  },
  ...extra
})
const cloudProtected = { state: 'verified', status: 'protected', lastRecoverableAt: '2026-12-13T10:00:00.000Z' }
const input = (overrides = {}) => ({
  statusState: 'verified', status: healthyStatus(),
  backupState: 'verified', backup: healthyBackup(),
  pendingUnresolved: false, cloud: cloudProtected,
  ...overrides
})

test('RS03-A manual base today, Windows package yesterday: rows stay separate, base stays untested', () => {
  const snap = buildProtectionSnapshot(input({
    status: healthyStatus({ packages: [base('base-today', '2026-12-14T07:00:00.000Z'), base('base-yday', '2026-12-13T08:00:00.000Z')] }),
    backup: healthyBackup({ packages: [pkg('2026-12-13T08:05:00.000Z')] })
  }))
  assert.equal(snap.pcSave.value.createdAt, '2026-12-13T08:05:00.000Z', 'scheduled row stays yesterday')
  assert.equal(snap.physicalBase.value.base.id, 'base-today', 'manual base shows today')
  assert.equal(snap.lastTest.read, 'available')
  assert.equal(snap.lastTest.value, null, 'no restore evidence: never tested, newer base not relabelled')
  assert.equal(snap.nextAction.kind, 'test_backup')
})

test('RS03-B wrong-scope and unauthenticated bases never establish current coverage', () => {
  const snap = buildProtectionSnapshot(input({
    status: healthyStatus({
      packages: [
        base('base-other-db', '2026-12-14T07:00:00.000Z', { database_matches_current: false }),
        base('base-other-cluster', '2026-12-14T06:00:00.000Z', { system_identifier: '9999999999' }),
        base('base-old-major', '2026-12-14T05:00:00.000Z', { postgres_major: '16' }),
        base('base-unauth', '2026-12-14T04:00:00.000Z', { authenticated: false })
      ]
    })
  }))
  assert.equal(snap.physicalBase.read, 'available')
  assert.equal(snap.physicalBase.value.base, null, 'no package matches this Bar identity')
  assert.equal(snap.physicalBase.value.present, true, 'inventory presence is still reported honestly')
})

test('RS03 tested source date comes only from the matching signed report base', () => {
  const snap = buildProtectionSnapshot(input({
    status: healthyStatus({
      packages: [base('base-new', '2026-12-14T07:00:00.000Z'), base('base-old', '2026-12-10T07:00:00.000Z')],
      restore_evidence_status: 'verified',
      last_verified_restore: { verified: true, cleanup_complete: true, base_id: 'base-old', completed_at: '2026-12-11T07:00:00.000Z', system_identifier: SYS }
    })
  }))
  assert.equal(snap.lastTest.value.sourceCreatedAt, '2026-12-10T07:00:00.000Z')
  assert.equal(snap.lastTest.value.sourceIsLatestBase, false, 'newer untested base is not the tested source')
  assert.equal(snap.nextAction.kind, 'test_backup', 'the newer untested base is the next safe test')
})

test('RS03 verified-empty is distinct from read failure', () => {
  const empty = buildProtectionSnapshot(input({
    status: healthyStatus({ packages: [], recovery_copy: { state: 'none', message: 'none' } }),
    backup: healthyBackup({ packages: [], schedule: { health: 'never', run_log_status: 'available', last_successful_run_at: null, last_run_at: null, last_run_result: 'unknown' } })
  }))
  assert.deepEqual(empty.pcSave, { read: 'available', value: null }, 'verified empty, not a failure')
  assert.equal(empty.physicalBase.value.present, false)

  const failed = buildProtectionSnapshot(input({ backupState: 'unavailable', backup: {} }))
  assert.equal(failed.pcSave.read, 'unavailable', 'read failure is not "no backup yet"')
  assert.equal(failed.physicalBase.read, 'available', 'one failed read does not erase a verified sibling')
  assert.equal(failed.nextAction.kind, 'retry_check')
})

test('RS03 latest attempt stays separate from last good success', () => {
  const snap = buildProtectionSnapshot(input({
    backup: healthyBackup({
      schedule: {
        health: 'healthy', run_log_status: 'available',
        last_successful_run_at: '2026-12-12T08:05:00.000Z',
        last_run_at: '2026-12-13T08:05:00.000Z', last_run_result: 'failed'
      }
    })
  }))
  assert.deepEqual(snap.mostRecentAttempt, { at: '2026-12-13T08:05:00.000Z', result: 'failed' })
  assert.equal(snap.schedule.value.lastSuccessfulRunAt, '2026-12-12T08:05:00.000Z', 'older success kept alongside the failed attempt')
})

test('RS03-C a degraded archive source degrades only its own fact', () => {
  const snap = buildProtectionSnapshot(input({
    status: healthyStatus({ archive: { enabled: false, available: false } })
  }))
  assert.equal(snap.archive.read, 'unavailable')
  assert.equal(snap.pcSave.read, 'available')
  assert.equal(snap.physicalBase.read, 'available')
  assert.equal(snap.nextAction.kind, 'test_backup', 'archive degradation does not mask the actionable row')
})

test('RS03 restore-evidence unavailable is unknown, not "never tested"', () => {
  const snap = buildProtectionSnapshot(input({
    status: healthyStatus({ restore_evidence_status: 'unavailable', last_verified_restore: null })
  }))
  assert.equal(snap.lastTest.read, 'unavailable')
  assert.equal(snap.nextAction.kind, 'retry_check')
})

test('RS04 priority: pending work outranks everything; then copy; then untested; cloud last', () => {
  const pending = buildProtectionSnapshot(input({ pendingUnresolved: true, backupState: 'unavailable', backup: {} }))
  assert.equal(pending.nextAction.kind, 'check_progress')

  const noCopyDrive = buildProtectionSnapshot(input({
    status: healthyStatus({ recovery_copy: { state: 'not_configured', message: 'none' } })
  }))
  assert.equal(noCopyDrive.nextAction.kind, 'setup_copy', 'copy row outranks the untested row')

  const copyUnreadable = buildProtectionSnapshot(input({
    status: healthyStatus({ recovery_copy: { state: 'unavailable', message: 'unreadable' } })
  }))
  assert.equal(copyUnreadable.nextAction.kind, 'reconnect_drive')

  const untested = buildProtectionSnapshot(input())
  assert.equal(untested.nextAction.kind, 'test_backup', 'healthy local + never tested (cloud protected already)')

  const cloudPending = buildProtectionSnapshot(input({
    status: healthyStatus({ restore_evidence_status: 'verified', last_verified_restore: { verified: true, cleanup_complete: true, base_id: 'base-b', completed_at: '2026-12-13T11:00:00.000Z', system_identifier: SYS } }),
    cloud: { state: 'signed_out' }
  }))
  assert.equal(cloudPending.nextAction.kind, 'connect_cloud')
  assert.equal(cloudPending.cloud.value, null, 'signed-out is known-empty, never a claimed point')

  const healthy = buildProtectionSnapshot(input({
    status: healthyStatus({ restore_evidence_status: 'verified', last_verified_restore: { verified: true, cleanup_complete: true, base_id: 'base-b', completed_at: '2026-12-13T11:00:00.000Z', system_identifier: SYS } })
  }))
  assert.equal(healthy.nextAction.kind, 'view_history')
  assert.equal(healthy.lastTest.value.sourceIsLatestBase, true)
})

test('RS04 no usable save wins over copy/test rows; key missing is its own row', () => {
  const nothing = buildProtectionSnapshot(input({
    status: healthyStatus({ packages: [], recovery_copy: { state: 'not_configured' } }),
    backup: healthyBackup({ packages: [], schedule: { health: 'never', run_log_status: 'available' } })
  }))
  assert.equal(nothing.nextAction.kind, 'save_now')

  const noKey = buildProtectionSnapshot(input({
    backup: healthyBackup({ key_configured: false })
  }))
  assert.equal(noKey.keyReadiness.value, false)
  assert.equal(noKey.nextAction.kind, 'check_key')

  const loading = buildProtectionSnapshot(input({ backupState: 'loading', backup: {}, statusState: 'loading', status: {} }))
  assert.equal(loading.nextAction.kind, 'checking')
  assert.equal(loading.pcSave.read, 'loading')
})

test('RS04 distinguishes a current backup failure from retained saves and missing scheduling', () => {
  const failed = buildProtectionSnapshot(input({ backup: healthyBackup({ schedule: { health: 'failed', run_log_status: 'available', last_run_at: '2026-12-14T08:00:00Z', last_run_result: 'failed' } }) }))
  assert.equal(failed.nextAction.kind, 'save_now')
  assert.match(failed.nextAction.hint, /Existing saves remain/)
  const missing = buildProtectionSnapshot(input({ backup: healthyBackup({ schedule: { health: 'schedule_missing' } }) }))
  assert.equal(missing.nextAction.kind, 'review_schedule')
  const noBase = buildProtectionSnapshot(input({ status: healthyStatus({ packages: [] }) }))
  assert.equal(noBase.nextAction.kind, 'save_now', 'a Windows package does not prove a current physical recovery base')
  const full = buildProtectionSnapshot(input({ status: healthyStatus({ packages: [] }), backup: healthyBackup({ disk: { backup_state: 'critical' } }) }))
  assert.equal(full.nextAction.kind, 'review_space', 'critical space is reviewed before starting another save')
})

test('V13 incomplete cleanup never publishes a tested point', () => {
  const incomplete = buildProtectionSnapshot(input({
    status: healthyStatus({
      restore_evidence_status: 'incomplete_cleanup',
      last_verified_restore: { verified: false, cleanup_complete: false, base_id: 'base-b', completed_at: '2026-12-13T11:00:00.000Z', system_identifier: SYS }
    })
  }))
  assert.equal(incomplete.lastTest.read, 'unavailable', 'unfinished cleanup is unknown test evidence, never a dated last test')

  const labelledButUncleaned = buildProtectionSnapshot(input({
    status: healthyStatus({
      restore_evidence_status: 'verified',
      last_verified_restore: { verified: true, cleanup_complete: false, base_id: 'base-b', completed_at: '2026-12-13T11:00:00.000Z', system_identifier: SYS }
    })
  }))
  assert.equal(labelledButUncleaned.lastTest.read, 'unavailable', 'cleanup_complete must be proven even when the label says verified')
})
