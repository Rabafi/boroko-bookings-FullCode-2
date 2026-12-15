import { lstat, mkdir, open, readFile, realpath, rename, statfs } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ServiceConfig } from '../config.js'

const fileFor = (config: ServiceConfig) => path.join(config.backup.dir, 'recovery-copy-destination.json')
/** Pure separation check (RS06): candidate must not overlap any protected tree. */
export function assertDestinationSeparated(protectedDirs: readonly string[], candidate: string) {
  const second = path.resolve(candidate).toLowerCase()
  for (const directory of protectedDirs) {
    if (!directory) continue
    const first = path.resolve(directory).toLowerCase()
    if (first === second || first.startsWith(second + path.sep) || second.startsWith(first + path.sep)) throw new Error('Choose a dedicated recovery folder separate from live data, backups and installed software.')
  }
}
function separated(config: ServiceConfig, candidate: string) {
  assertDestinationSeparated([config.backup.dir, config.replication.pgDataDir, config.updates.installDir, process.env.SystemRoot, process.env.ProgramFiles].filter((value): value is string => Boolean(value)), candidate)
}
function assertLocalAbsoluteDestination(destination: string) {
  if (!path.isAbsolute(destination) || destination.startsWith('\\\\') || destination.startsWith('//')) throw new Error('The recovery copy destination must be on a local attached drive.')
}

/**
 * RS06 volume identity: the registered destination carries a marker file
 * binding a random volume ID to this authority. The absolute path (and its
 * drive letter) is only a hint — after a reconnect the marker must still
 * match, so a different device mounted at the old letter fails closed
 * instead of silently receiving copies. Independence of the physical
 * device is NOT claimed from this marker (still reported unverified).
 */
const VOLUME_MARKER = '.tsa-bonno-recovery-volume.json'
const UUID_RE = /^[a-f0-9-]{36}$/i
type VolumeMarker = { version: 1; volume_id: string; authority_id: string; registered_at: string }
async function readVolumeMarker(destination: string): Promise<VolumeMarker | null> {
  let value: unknown
  try { value = JSON.parse(await readFile(path.join(destination, VOLUME_MARKER), 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('The recovery destination volume identity cannot be verified.')
  }
  const marker = value as Partial<VolumeMarker>
  if (!marker || typeof marker !== 'object' || marker.version !== 1
    || typeof marker.volume_id !== 'string' || !UUID_RE.test(marker.volume_id)
    || typeof marker.authority_id !== 'string' || !UUID_RE.test(marker.authority_id)) {
    throw new Error('The recovery destination volume identity is invalid.')
  }
  return marker as VolumeMarker
}
async function ensureVolumeMarker(destination: string, authorityId: string): Promise<string> {
  const existing = await readVolumeMarker(destination)
  if (existing) {
    if (existing.authority_id.toLowerCase() !== authorityId.toLowerCase()) throw new Error('That drive already holds a recovery destination for a different local Bar authority. Choose another drive folder.')
    return existing.volume_id
  }
  const marker: VolumeMarker = { version: 1, volume_id: randomUUID(), authority_id: authorityId, registered_at: new Date().toISOString() }
  try {
    const handle = await open(path.join(destination, VOLUME_MARKER), 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    return marker.volume_id
  } catch (error) {
    // A concurrent registration won the create; reuse its identity if it
    // belongs to this authority.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const raced = await readVolumeMarker(destination)
      if (raced && raced.authority_id.toLowerCase() === authorityId.toLowerCase()) return raced.volume_id
    }
    throw error
  }
}
export async function recoveryCopyDestination(config: ServiceConfig): Promise<string | null> {
  let value: unknown
  try { value = JSON.parse(await readFile(fileFor(config), 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The saved recovery copy destination cannot be verified.')
    // RS06: the installer-configured fallback gets the same local/absolute
    // and separation validation as an owner-chosen destination. An invalid
    // fallback fails closed instead of silently writing to the wrong place.
    const fallback = config.backup.copyToDir
    if (!fallback) return null
    assertLocalAbsoluteDestination(fallback)
    separated(config, path.resolve(fallback))
    return fallback
  }
  if (!value || typeof value !== 'object' || typeof (value as { destination?: unknown }).destination !== 'string') throw new Error('The saved recovery copy destination is invalid.')
  const destination = (value as { destination: string }).destination
  assertLocalAbsoluteDestination(destination)
  separated(config, path.resolve(destination))
  // RS06: when the registration carries a volume identity, the device now
  // at this path must present the same marker. Legacy registrations without
  // one keep the previous path-only behaviour until re-registered.
  const volumeId = (value as { volume_id?: unknown }).volume_id
  if (typeof volumeId === 'string' && volumeId) {
    if (!UUID_RE.test(volumeId)) throw new Error('The saved recovery copy destination volume identity is invalid.')
    const marker = await readVolumeMarker(path.resolve(destination))
    const recordAuthority = (value as { authority_id?: unknown }).authority_id
    if (!marker || marker.volume_id.toLowerCase() !== volumeId.toLowerCase()
      || (typeof recordAuthority === 'string' && recordAuthority.toLowerCase() !== marker.authority_id.toLowerCase())) {
      throw new Error('The recovery copy destination is not the registered drive. Reconnect the registered recovery drive or choose the destination again; copies stay stopped.')
    }
  }
  return destination
}
export async function setRecoveryCopyDestination(config: ServiceConfig, selectedFolder: string, authorityId: string) {
  if (config.training || !/^[a-f0-9-]{36}$/i.test(authorityId) || selectedFolder.length > 4096 || !path.isAbsolute(selectedFolder) || selectedFolder.startsWith('\\\\') || selectedFolder.startsWith('//')) throw new Error('Choose an attached recovery drive for this local Bar.')
  const selected = path.resolve(selectedFolder)
  const metadata = await lstat(selected)
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || (await realpath(selected)).toLowerCase() !== selected.toLowerCase()) throw new Error('Choose an existing folder on an attached drive; linked folders are refused.')
  const destination = path.join(selected, 'Tsa Bonno Bar Recovery', authorityId)
  separated(config, destination)
  await mkdir(destination, { recursive: true, mode: 0o700 })
  if ((await realpath(destination)).toLowerCase() !== destination.toLowerCase()) throw new Error('The recovery destination resolves through a linked folder.')
  // RS06: stamp (or reuse) the volume marker so later reconnects resolve by
  // identity, not by drive letter alone. The letter is recorded as a hint.
  const volumeId = await ensureVolumeMarker(destination, authorityId)
  // RS06: report the chosen volume's free space so the owner sees room for
  // the copy; independence stays unverified (recorded false) until separate
  // physical-device evidence exists.
  const volume = await statfs(destination, { bigint: true })
  const record = { version: 1, authority_id: authorityId, destination, volume_id: volumeId, drive_letter_hint: path.parse(selected).root, chosen_at: new Date().toISOString(), independent_device_verified: false, free_bytes: (volume.bavail * volume.bsize).toString() }
  await mkdir(config.backup.dir, { recursive: true })
  const temporary = `${fileFor(config)}.${randomUUID()}.tmp`, handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(record)); await handle.sync() } finally { await handle.close() }
  await rename(temporary, fileFor(config))
  return record
}
