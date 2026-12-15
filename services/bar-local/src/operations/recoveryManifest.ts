import { createHmac, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import type { EncryptionKey } from './backup.js'

type FileProof = { path: string; encrypted: string; sha256: string; plaintextSha256: string; bytes: number; plaintextBytes: number }
export type RecoveryManifest = { version: 1; id: string; created_at: string; database: string; postgres_major: '17'; system_identifier: string; timeline: number; start_lsn: string; end_lsn: string; directories: string[]; files: FileProof[]; signature: string }

export const RECOVERY_PACKAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function safeRecoveryPath(root: string, name: string): string {
  if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(part => !part || part === '.' || part === '..') || name.includes(':') || /[\x00-\x1f]/.test(name)) throw new Error('Unsafe recovery file path.')
  const target = path.resolve(root, ...name.split('/'))
  if (!target.startsWith(path.resolve(root) + path.sep)) throw new Error('Recovery path escapes its package.')
  return target
}

export function signRecoveryManifest(manifest: RecoveryManifest, key: EncryptionKey) {
  return createHmac('sha256', key.material).update(JSON.stringify({ ...manifest, signature: '' })).digest('hex')
}

export function verifyRecoveryManifest(manifest: RecoveryManifest, key: EncryptionKey): void {
  if (manifest.version !== 1 || !RECOVERY_PACKAGE_ID_PATTERN.test(manifest.id) || manifest.postgres_major !== '17' || !/^\d+$/.test(manifest.system_identifier) || !Number.isInteger(manifest.timeline) || manifest.timeline < 1 || !/^[0-9A-F]+\/[0-9A-F]+$/i.test(manifest.start_lsn) || !/^[0-9A-F]+\/[0-9A-F]+$/i.test(manifest.end_lsn) || !Number.isFinite(Date.parse(manifest.created_at)) || !Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > 500000) throw new Error('Recovery manifest is invalid.')
  const expected = signRecoveryManifest(manifest, key)
  if (!/^[a-f0-9]{64}$/.test(manifest.signature) || !timingSafeEqual(Buffer.from(expected), Buffer.from(manifest.signature))) throw new Error('Recovery manifest authentication failed. Do not restore this package.')
  const files = new Set<string>()
  if (!Array.isArray(manifest.directories) || manifest.directories.length > 500000) throw new Error('Recovery directory inventory is invalid.')
  for (const directory of manifest.directories) safeRecoveryPath('/bounded', directory)
  for (const file of manifest.files) {
    safeRecoveryPath('/bounded', file.path); safeRecoveryPath('/bounded', file.encrypted)
    if (files.has(file.path) || !file.encrypted.endsWith('.gcm') || !/^[a-f0-9]{64}$/.test(file.sha256) || !/^[a-f0-9]{64}$/.test(file.plaintextSha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !Number.isSafeInteger(file.plaintextBytes) || file.plaintextBytes < 0) throw new Error('Recovery file inventory is invalid.')
    files.add(file.path)
  }
  for (const required of ['PG_VERSION', 'global/pg_control', 'backup_manifest']) if (!files.has(required)) throw new Error(`Recovery package is missing ${required}.`)
}
