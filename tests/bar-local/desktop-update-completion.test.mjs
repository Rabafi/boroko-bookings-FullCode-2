import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDesktopUpdateState } from '../../src/main/bar-local/desktopAppUpdate.js'

test('completion retains the pending update and staged evidence until the audit can be saved', async t => {
  const root = await mkdtemp(join(tmpdir(), 'bar-update-completion-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pending = { version: 1, target_version: '1.2.0', previous_version: '1.1.0',
    manifest_sha256: 'a'.repeat(64), installer_sha256: 'b'.repeat(64), package_identity: 'c'.repeat(64),
    backup_file: 'verified.backup', authorized_by: 'Fixture manager', reason: 'Fixture update' }
  await writeFile(join(root, 'pending.json'), JSON.stringify(pending))
  await writeFile(join(root, 'staged.json'), '{}')
  await mkdir(join(root, 'completed.json')) // Simulate a completion-record write failure.
  const options = { stagingDir: root, currentVersion: '1.2.0', productId: 'hospitality-pos', trust: null }
  const failed = await readDesktopUpdateState(options)
  assert.equal(failed.availability, 'failed')
  assert.equal(failed.pendingTarget, '1.2.0')
  await access(join(root, 'pending.json'))
  await access(join(root, 'staged.json'))
  await rm(join(root, 'completed.json'), { recursive: true })
  const checks = await Promise.all(Array.from({ length: 5 }, () => readDesktopUpdateState(options)))
  assert.equal(checks.some(result => result.availability === 'failed'), false)
  const completed = JSON.parse(await readFile(join(root, 'completed.json'), 'utf8'))
  assert.equal(completed.package_identity, pending.package_identity)
  assert.equal(completed.backup_file, pending.backup_file)
  await assert.rejects(access(join(root, 'pending.json')), { code: 'ENOENT' })
  await assert.rejects(access(join(root, 'staged.json')), { code: 'ENOENT' })
})
