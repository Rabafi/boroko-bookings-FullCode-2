import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { recoveryCopyDestination, setRecoveryCopyDestination } from '../dist/operations/recoveryDestination.js'

const MARKER = '.tsa-bonno-recovery-volume.json'
const UUID_RE = /^[a-f0-9-]{36}$/i

test('RS06 destination registration binds a volume marker; wrong-device and tampered markers fail closed', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bar-recovery-destination-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const authorityId = randomUUID()
  const backupDir = path.join(root, 'primary-backup')
  const config = {
    training: false,
    backup: { dir: backupDir, copyToDir: undefined },
    replication: { pgDataDir: path.join(root, 'pgdata') },
    updates: { installDir: path.join(root, 'install') }
  }
  const deviceA = path.join(root, 'device-a')
  await mkdir(deviceA, { recursive: true })
  const destination = path.join(deviceA, 'Tsa Bonno Bar Recovery', authorityId)

  // Legacy record (no volume identity) still resolves by path until the
  // owner re-registers the destination.
  await mkdir(backupDir, { recursive: true })
  await writeFile(path.join(backupDir, 'recovery-copy-destination.json'), JSON.stringify({ version: 1, authority_id: authorityId, destination }))
  assert.equal(await recoveryCopyDestination(config), destination)

  // Registration stamps the volume marker and records it; the drive letter
  // is kept only as a hint and independence is never claimed.
  const record = await setRecoveryCopyDestination(config, deviceA, authorityId)
  assert.equal(record.destination, destination)
  assert.match(record.volume_id, UUID_RE)
  assert.equal(record.drive_letter_hint, path.parse(deviceA).root)
  assert.equal(record.independent_device_verified, false)
  const markerText = await readFile(path.join(destination, MARKER), 'utf8')
  const marker = JSON.parse(markerText)
  assert.equal(marker.volume_id, record.volume_id)
  assert.equal(marker.authority_id, authorityId)

  assert.equal(await recoveryCopyDestination(config), destination)

  // Wrong device at the old letter: marker missing -> copies stay stopped.
  await rm(path.join(destination, MARKER))
  await assert.rejects(recoveryCopyDestination(config), /not the registered drive/)
  // Tampered marker (different volume presented at the same path) -> refused.
  await writeFile(path.join(destination, MARKER), JSON.stringify({ ...marker, volume_id: randomUUID() }))
  await assert.rejects(recoveryCopyDestination(config), /not the registered drive/)
  // Restored marker resolves again.
  await writeFile(path.join(destination, MARKER), markerText)
  assert.equal(await recoveryCopyDestination(config), destination)

  // Re-registering the same physical volume reuses its identity.
  const again = await setRecoveryCopyDestination(config, deviceA, authorityId)
  assert.equal(again.volume_id, record.volume_id)

  // A marker belonging to another authority is refused at registration.
  const deviceB = path.join(root, 'device-b')
  const foreignDestination = path.join(deviceB, 'Tsa Bonno Bar Recovery', authorityId)
  await mkdir(foreignDestination, { recursive: true })
  await writeFile(path.join(foreignDestination, MARKER), JSON.stringify({
    version: 1, volume_id: randomUUID(), authority_id: randomUUID(), registered_at: new Date().toISOString()
  }))
  await assert.rejects(setRecoveryCopyDestination(config, deviceB, authorityId), /different local Bar authority/)
})
