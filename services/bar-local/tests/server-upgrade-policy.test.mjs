import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assertUpgradeDrill, assertUpgradeProofIdentity } from '../scripts/lib/server-upgrade-policy.mjs'
import { assertRuntimeUpdateMigrationSafe } from '../dist/operations/updates.js'

test('server upgrade requires the exact clean restored authority and a fresh unchanged proof', () => {
  const current = { authority_id: 'authority', authority_epoch: '2', business_id: 'business', database: 'bar_local' }
  const verified = { sha256: 'digest' }
  const drill = { ok: true, status: 'verified', checks: { total: 3, passed: 3, failed: 0 },
    package: { sha256: 'digest', source_database: 'bar_local' },
    verification: { ok: true, authority: { authority_id: 'authority', authority_epoch: 2, business_id: 'business' } },
    cleanup: { cluster_stopped: true, data_removed: true } }
  assert.doesNotThrow(() => assertUpgradeDrill(current, verified, drill))
  for (const bad of [
    { ...drill, package: { ...drill.package, sha256: 'other' } },
    { ...drill, verification: { ...drill.verification, authority: { ...drill.verification.authority, business_id: 'other' } } },
    { ...drill, cleanup: { ...drill.cleanup, data_removed: false } },
    { ...drill, checks: { total: 3, passed: 2, failed: 1 } }
  ]) assert.throws(() => assertUpgradeDrill(current, verified, bad), /exact checkpoint/)
  const now = Date.parse('2026-12-22T12:00:00Z')
  const proof = { identity: current, completed_at: '2026-12-22T11:59:00Z' }
  assert.doesNotThrow(() => assertUpgradeProofIdentity(proof, current, now))
  assert.throws(() => assertUpgradeProofIdentity(proof, { ...current, authority_epoch: '3' }, now))
  assert.throws(() => assertUpgradeProofIdentity(proof, current, now + 31 * 60 * 1000))
})

test('runtime apply refuses changed and missing migrations but permits identical installed files', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-upgrade-policy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = 'db/migrations/0288_example.sql', data = 'SELECT 1;'
  const sha256 = createHash('sha256').update(data).digest('hex')
  const manifest = { files: [{ target, sha256 }] }
  await assert.rejects(assertRuntimeUpdateMigrationSafe(manifest, root), error => error.code === 'UPDATE_REPROVISION_REQUIRED')
  await mkdir(path.join(root, 'db/migrations'), { recursive: true })
  await writeFile(path.join(root, target), data)
  await assertRuntimeUpdateMigrationSafe(manifest, root)
  await writeFile(path.join(root, target), 'SELECT 2;')
  await assert.rejects(assertRuntimeUpdateMigrationSafe(manifest, root), error => error.code === 'UPDATE_REPROVISION_REQUIRED')
})
