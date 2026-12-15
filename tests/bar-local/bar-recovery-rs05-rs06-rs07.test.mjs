import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dailyBaseDue, dailyBaseJobId, latestEligibleBase } from '../../services/bar-local/src/operations/recoveryScheduleLogic.ts'
import { assertDestinationSeparated, recoveryCopyDestination } from '../../services/bar-local/src/operations/recoveryDestination.ts'

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const SYS = '7418529630'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const base = (created_at, extra = {}) => ({
  authenticated: true, database_matches_current: true,
  system_identifier: SYS, postgres_major: '17', created_at, ...extra
})

test('RS05 eligible daily base: only this database/cluster/major suppresses the schedule', () => {
  assert.equal(dailyBaseDue([base('2026-12-14T08:00:00.000Z')], SYS, '17', NOW), false, 'fresh eligible base: not due')
  assert.equal(dailyBaseDue([base('2026-12-13T11:00:00.000Z')], SYS, '17', NOW), true, 'stale eligible base (25h): due')
  assert.equal(dailyBaseDue([base('2026-12-14T08:00:00.000Z', { database_matches_current: false })], SYS, '17', NOW), true, 'fresh base from another database: due')
  assert.equal(dailyBaseDue([base('2026-12-14T08:00:00.000Z', { system_identifier: '999' })], SYS, '17', NOW), true, 'fresh base from another cluster: due')
  assert.equal(dailyBaseDue([base('2026-12-14T08:00:00.000Z', { postgres_major: '16' })], SYS, '17', NOW), true, 'fresh base with wrong major: due')
  assert.equal(dailyBaseDue([base('2026-12-14T08:00:00.000Z', { authenticated: false })], SYS, '17', NOW), true, 'unauthenticated fresh package: due')
  assert.equal(latestEligibleBase([
    base('2026-12-14T08:00:00.000Z', { system_identifier: '999' }),
    base('2026-12-13T08:00:00.000Z')
  ], SYS, '17').created_at, '2026-12-13T08:00:00.000Z', 'newest ELIGIBLE base wins, not newest overall')
})

test('RS05 unverifiable identity fails closed (no spurious base)', () => {
  assert.equal(dailyBaseDue([base('2026-12-10T08:00:00.000Z')], '', '17', NOW), false)
  assert.equal(dailyBaseDue([], '', '', NOW), false)
  assert.equal(latestEligibleBase([base('2026-12-14T08:00:00.000Z')], '', '17'), null)
  // A future-dated eligible base (clock moved backwards) does not suppress work.
  assert.equal(dailyBaseDue([base('2026-12-15T08:00:00.000Z')], SYS, '17', NOW), true)
})

test('RS05 per-day job identity is stable across restarts and changes by day', () => {
  assert.equal(dailyBaseJobId('2026-12-14'), dailyBaseJobId('2026-12-14'))
  assert.notEqual(dailyBaseJobId('2026-12-14'), dailyBaseJobId('2026-12-15'))
  assert.match(dailyBaseJobId('2026-12-14'), /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
})

test('RS06 destination separation and fallback validation fail closed', async (t) => {
  assert.doesNotThrow(() => assertDestinationSeparated(['C:\\backups'], 'D:\\recovery'))
  assert.throws(() => assertDestinationSeparated(['C:\\backups'], 'C:\\backups\\copy'), /separate/)
  assert.throws(() => assertDestinationSeparated(['C:\\backups'], 'C:\\backups'), /separate/)

  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-rs06-dest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const backupDir = path.join(root, 'backups')
  const configFor = (copyToDir) => ({
    training: false,
    backup: { dir: backupDir, copyToDir },
    replication: { pgDataDir: path.join(root, 'pgdata') },
    updates: { installDir: path.join(root, 'install') }
  })
  // No chosen-destination file: a valid separate installer fallback is used.
  assert.equal(await recoveryCopyDestination(configFor(path.join(root, 'copy-drive'))), path.join(root, 'copy-drive'))
  // No fallback configured: not configured, never an invented drive.
  assert.equal(await recoveryCopyDestination(configFor(null)), null)
  // Fallback inside the backup tree: refused instead of silently written.
  await assert.rejects(recoveryCopyDestination(configFor(path.join(backupDir, 'nested'))), /separate/)
  // Network-style fallback: refused as not a local attached drive.
  await assert.rejects(recoveryCopyDestination(configFor('\\\\server\\share\\copy')), /local attached/)
})

test('RS05/RS06 wiring: durable base-before-copy, stage cleanup, installer preservation', () => {
  const jobs = read('services/bar-local/src/operations/recoveryJobs.ts')
  assert.ok(jobs.includes('dailyBaseDue(status.packages, status.current_system_identifier, status.current_postgres_major'), 'tick filters by current identity')
  assert.ok(jobs.includes('secondary_copy_error'), 'copy failure retains the saved base result')
  const baseDone = jobs.indexOf('job.result = baseResult')
  const persist = jobs.indexOf('await replace(file, job)', baseDone)
  // RS02 seam: copy runs via (work.copySet ?? copyRecoverySet); ordering unchanged.
  const copyAt = jobs.indexOf('copyRecoverySet)(config)', persist)
  assert.ok(baseDone > -1 && persist > baseDone && copyAt > persist, 'base completion persisted before the copy attempt')

  const copy = read('services/bar-local/src/operations/recoveryCopy.ts')
  assert.ok(copy.includes('rm(stage') && copy.includes('published'), 'own unpublished stage is cleaned; published sets retained')
  assert.ok(copy.includes('independent_device_verified: false') && copy.includes('restore_verified: false'), 'both verifications start false')

  const installer = read('services/bar-local/packaging/windows/install-server.ps1')
  const registration = installer.slice(installer.indexOf('Registering the encrypted backup task'))
  assert.ok(registration.includes('RetentionHourly = $preservedRetentionHourly'), 'upgrade preserves env retention in the task')
  assert.ok(registration.includes('BAR_LOCAL_BACKUP_RETENTION_HOURLY'), 'retention read from preserved service.env')
  assert.ok(registration.includes('DailyAt = $preservedDailyAt'), 'upgrade preserves the previous daily time')
  assert.equal(/^\s+RetentionHourly = 24\s*$/m.test(registration), false, 'no hardcoded retention reset on upgrade')
})

test('RS06/RS07 panel wiring: independence qualification and key-check pending state', () => {
  const panel = read('src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx')
  assert.ok(panel.includes('separate physical drive not verified'), 'available copy does not claim device independence')
  assert.ok(panel.includes('keys saved — check pending'), 'confirmed key save reads saved/check-pending, not verified')
  assert.ok(panel.includes('Check my recovery key'), 'owner-action reopen control present in keys section')
  assert.ok(panel.includes('handleRecoveryKeyCheckFile'), 'check file handler present')
  assert.ok(panel.includes('setKeyCheckPending(false)') && panel.includes('setKeyCheckNotice(\'\')'), 'cancellation/scope reset leaves no stale verified claim')
  // The bundle and passphrase must never be rendered by the check flow.
  assert.equal(panel.includes('{keyCheckNotice && <span>{JSON.stringify'), false)
})
