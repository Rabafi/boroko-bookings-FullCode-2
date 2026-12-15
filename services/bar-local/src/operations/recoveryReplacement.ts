import { createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, randomUUID, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { lstat, mkdir, open, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { RecoveryReplacementCandidate, ServiceConfig } from '../config.js'
import { signRecoveryReplacementCandidate } from '../config.js'
import { callFunction } from '../db.js'
import type { Pool } from '../pg.js'
import { decryptFile, verifyRestoredDatabase } from './backup.js'
import type { EncryptionKey } from './backup.js'
import { recoveryRoot, safeRecoveryPath, unlockRecoveryKeys, verifyRecoveryManifest } from './recovery.js'
import type { RecoveryManifest } from './recovery.js'
import { verifyWalArchiveFile } from './walArchive.js'
import type { ReplicationClient } from './replication.js'
import { promotionFenceReplayBarrierReached } from './witness.js'
import { validateCloudRecoveryAcknowledgement, validateCloudRecoveryManifest } from './cloudRecovery.js'

const { Client } = pg
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const WAL = /^(?:[0-9A-F]{24}|[0-9A-F]{8}\.history|[0-9A-F]{24}\.[0-9A-F]{8}\.backup)\.wal\.gcm$/i
const MAX_INVENTORY_BYTES = 32 * 1024 * 1024
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

function deriveOwnerRecoveryPublicKey(backupKeyHex: string, candidateId: string): { publicKeyPem: string; fingerprint: string } {
  if (!/^[0-9a-f]{64}$/i.test(backupKeyHex)) throw new Error('The owner recovery key did not derive a 256-bit backup key.')
  const secret = Buffer.from(backupKeyHex, 'hex')
  let seed: Buffer | null = null
  let privateDer: Buffer | null = null
  try {
    if (secret.length !== 32) throw new Error('The owner recovery key did not derive a 256-bit backup key.')
    seed = Buffer.from(hkdfSync('sha256', secret, Buffer.from(candidateId, 'utf8'), Buffer.from('bar-local-recovery-owner-ed25519-v1', 'utf8'), 32))
    privateDer = Buffer.concat([ED25519_PKCS8_SEED_PREFIX, seed])
    const privateKey = createPrivateKey({ key: privateDer, format: 'der', type: 'pkcs8' })
    const publicKey = createPublicKey(privateKey)
    return {
      publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      fingerprint: createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    }
  } finally { secret.fill(0); seed?.fill(0); privateDer?.fill(0) }
}

export interface RecoveryKeyBundle {
  readonly version: number
  readonly algorithm: string
  readonly salt: string
  readonly nonce: string
  readonly ciphertext: string
  readonly tag: string
}

interface RecoverySetInventory {
  readonly version: 1
  readonly id: string
  readonly created_at: string
  readonly database: string
  readonly bases: readonly string[]
  readonly files: readonly { readonly path: string; readonly sha256: string; readonly bytes: number }[]
  readonly encrypted_keys_required_separately: true
  readonly restore_verified: false
  readonly independent_device_verified: false
  readonly signature: string
}

export interface OfflineCandidateImportRequest {
  readonly request_id: string
  readonly request_sha256: string
  readonly set_directory: string
  readonly key_bundle: RecoveryKeyBundle
  readonly passphrase: string
  readonly target_time: string
}

export interface OfflineCandidateImportResult {
  readonly candidate_id: string
  readonly candidate_instance_id: string
  readonly state: 'staged'
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly outlet_ids: readonly string[]
  readonly candidate_system_identifier: string
  readonly candidate_data_dir: string
  readonly candidate_port: number
  readonly verified_restore_point: string
  readonly external_assets: 'database_embedded_only' | 'unknown'
  readonly device_journals: 'unknown'
  readonly pending_operations: 'unknown'
  readonly activation_ready: false
  readonly blockers: readonly string[]
}

/** A specific missing proof that keeps external-file coverage unknown. */
export type RecoveryExternalAssetUnknownBlocker =
  | 'external_reference_columns_not_supported'
  | 'business_profile_unavailable'
  | 'business_profile_fields_not_supported'
  | 'embedded_logo_not_verified'
  | 'cloud_external_assets_retained_not_imported'

type RecoveryExternalAssetCoverage =
  | {
      status: 'database_embedded_only'
      evidence: {
        readonly verification: 'verified_database_only'
        readonly schema_reference_columns: readonly []
        readonly embedded_profile_asset: { readonly field: 'business.profile.logo_data_url'; readonly verified_data_url: true } | null
        readonly reason: string
      }
    }
  | {
      status: 'unknown'
      evidence: {
        readonly verification: 'unknown'
        readonly blocker: RecoveryExternalAssetUnknownBlocker
        readonly schema_reference_columns?: readonly { readonly table: string; readonly column: string }[]
        readonly unknown_profile_keys?: readonly string[]
        readonly retained_cloud_recovery?: {
          readonly package_id: string
          readonly recoverable_at: string
          readonly manifest_sha256: string
          readonly acknowledgement_id: string
          readonly objects: readonly { readonly object_id: string; readonly sha256: string; readonly bytes: number }[]
        }
        readonly reason: string
      }
    }

function externalAssetBlockers(coverage: RecoveryExternalAssetCoverage): string[] {
  if (coverage.status !== 'unknown') return []
  return [
    'external_asset_coverage_unknown',
    coverage.evidence.blocker === 'cloud_external_assets_retained_not_imported'
      ? 'cloud_external_assets_retained_not_imported'
      : `external_asset_${coverage.evidence.blocker}`
  ]
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function fsyncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try { handle = await open(directory, 'r'); await handle.sync() }
  catch { /* Directory fsync is unavailable on some Windows filesystems. */ }
  finally { await handle?.close().catch(() => {}) }
}

/** Persist an append-only recovery proof before any marker can refer to it. */
async function writeDurableRecoveryProof(filePath: string, bytes: Buffer): Promise<void> {
  const handle = await open(filePath, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fsyncDirectory(path.dirname(filePath))
}

function backupKeyMaterial(keys: ReturnType<typeof unlockRecoveryKeys>): EncryptionKey {
  const material = Buffer.from(keys.backup_key, 'hex')
  return {
    material,
    kdf: keys.backup_key_kdf,
    fingerprint: createHash('sha256').update(Buffer.concat([Buffer.from('bar-local-backup-key-v1\0'), material])).digest('hex').slice(0, 32)
  }
}

async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const body = await readFile(file)
  return { sha256: sha256(body), bytes: body.length }
}

function assertRegularUnlinked(info: Awaited<ReturnType<typeof lstat>>, label: string, directory = false): void {
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) throw new Error(`${label} must be a regular ${directory ? 'directory' : 'file'}, not a link or special file.`)
}

/**
 * Prove the asset model currently represented by this restored Bar schema.
 * Any external-file-like schema field or unrecognized profile key keeps the
 * result unknown. The only supported customer asset is a validated PNG data
 * URL stored inside business.profile by migration 0164.
 */
async function inspectEmbeddedAssetCoverage(client: InstanceType<typeof Client>, businessId: string): Promise<RecoveryExternalAssetCoverage> {
  const refColumns = (await client.query(`SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema='bar_local'
      AND column_name ~* '(file|path|uri|url|asset|attachment|image|media|storage|bucket|object_key)'
      AND NOT (table_name='business' AND column_name='profile')
    ORDER BY table_name, column_name`)).rows
  if (refColumns.length > 0) {
    return {
      status: 'unknown',
      evidence: {
        verification: 'unknown',
        blocker: 'external_reference_columns_not_supported',
        schema_reference_columns: refColumns.map(row => ({ table: String(row.table_name), column: String(row.column_name) })),
        reason: 'The restored schema contains external-file-like fields; no authenticated external-asset manifest was imported.'
      }
    }
  }
  const profileRow = (await client.query('SELECT profile FROM bar_local.business WHERE id=$1::uuid', [businessId])).rows[0]
  if (!profileRow || !profileRow.profile || typeof profileRow.profile !== 'object' || Array.isArray(profileRow.profile)) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'business_profile_unavailable',
      reason: 'The restored business profile could not be checked for embedded asset coverage.'
    } }
  }
  const profile = profileRow.profile as Record<string, unknown>
  const allowedProfileKeys = new Set(['company_name', 'address', 'city', 'country', 'phone', 'email', 'website', 'vat_number', 'logo_data_url'])
  const unknownProfileKeys = Object.keys(profile).filter(key => !allowedProfileKeys.has(key))
  if (unknownProfileKeys.length > 0) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'business_profile_fields_not_supported',
      unknown_profile_keys: unknownProfileKeys,
      reason: 'The restored business profile contains fields outside the verified embedded-profile contract.'
    } }
  }
  const logo = profile.logo_data_url
  let logoBytes: Buffer | null = null
  if (logo !== undefined && logo !== null && logo !== ''
    && (typeof logo !== 'string' || logo.length > 174786
      || !/^data:image\/png;base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(logo))) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'embedded_logo_not_verified',
      reason: 'The restored logo is not a verified embedded PNG data URL.'
    } }
  }
  if (typeof logo === 'string' && logo !== '') {
    const encoded = logo.slice('data:image/png;base64,'.length)
    logoBytes = Buffer.from(encoded, 'base64')
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const headerValid = logoBytes.length >= 33
      && logoBytes.length <= 131072
      && logoBytes.readUInt32BE(8) === 13
      && logoBytes.toString('ascii', 12, 16) === 'IHDR'
      && logoBytes[24] === 8
      && (logoBytes[25] === 2 || logoBytes[25] === 6)
      && logoBytes[26] === 0 && logoBytes[27] === 0 && logoBytes[28] === 0
      && logoBytes.readUInt32BE(16) >= 1 && logoBytes.readUInt32BE(16) <= 1024
      && logoBytes.readUInt32BE(20) >= 1 && logoBytes.readUInt32BE(20) <= 1024
      && logoBytes.readUInt32BE(16) * logoBytes.readUInt32BE(20) <= 1_000_000
    if (!headerValid || logoBytes.toString('base64') !== encoded
      || !logoBytes.subarray(0, pngSignature.length).equals(pngSignature)) {
      return { status: 'unknown', evidence: {
        verification: 'unknown',
        blocker: 'embedded_logo_not_verified',
        reason: 'The restored logo data URL does not contain canonical Base64-encoded PNG bytes.'
      } }
    }
  }
  return {
    status: 'database_embedded_only',
    evidence: {
      verification: 'verified_database_only',
      schema_reference_columns: [],
      embedded_profile_asset: logo ? { field: 'business.profile.logo_data_url', verified_data_url: true as const } : null,
      reason: 'The restored Bar schema has no external-file reference columns and its only supported customer asset is embedded in the database.'
    }
  }
}

function assertDistinctDirectories(candidate: string, protectedPaths: readonly string[]): void {
  const childOf = (parent: string, child: string) => {
    const relative = path.relative(path.resolve(parent), path.resolve(child))
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  }
  for (const protectedPath of protectedPaths) {
    if (childOf(candidate, protectedPath) || childOf(protectedPath, candidate)) {
      throw new Error('The replacement candidate must be separate and non-nested from the current PostgreSQL data, backup, copy and restore-drill directories.')
    }
  }
}

async function chooseLoopbackPort(avoid: readonly number[]): Promise<number> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.unref()
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        const selected = typeof address === 'object' && address ? address.port : 0
        server.close(error => error ? reject(error) : resolve(selected))
      })
    })
    if (Number.isInteger(port) && port >= 1024 && !avoid.includes(port)) return port
  }
  throw new Error('A distinct loopback PostgreSQL port could not be reserved. No recovery files were changed.')
}

function quoteCommand(value: string): string {
  if (!value || /[%!"&|<>^\r\n]/.test(value)) throw new Error('Recovery tool paths contain unsupported command characters.')
  return `"${value.replaceAll('\\', '/')}"`
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

async function runTool(command: string, args: readonly string[], timeoutMs: number, outputFile?: string): Promise<void> {
  const output = outputFile ? await open(outputFile, 'a', 0o600) : null
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, [...args], {
        env: { ...process.env },
        stdio: ['ignore', output?.fd ?? 'ignore', output?.fd ?? 'ignore'],
        windowsHide: true
      })
      let settled = false
      const finish = (error: Error | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => {
        child.kill()
        finish(new Error(`Recovery tool ${path.basename(command)} exceeded its ${Math.ceil(timeoutMs / 1000)} second limit.`))
      }, timeoutMs)
      timer.unref?.()
      child.once('error', error => finish(new Error(`Recovery tool ${path.basename(command)} could not start: ${error.message}`)))
      child.once('close', code => finish(code === 0 ? null : new Error(`Recovery tool ${path.basename(command)} exited with code ${code ?? 'unknown'}.`)))
    })
  } finally {
    await output?.close()
  }
}

async function connectCandidate(port: number, database: string, user: string): Promise<InstanceType<typeof Client>> {
  const client = new Client({ host: '127.0.0.1', port, database, user, connectionTimeoutMillis: 2500, statement_timeout: 60000, application_name: 'bar-local-offline-recovery-candidate' })
  await client.connect()
  return client
}

async function waitForPausedCandidate(port: number, database: string, deadline: number): Promise<InstanceType<typeof Client>> {
  let lastError: unknown = null
  while (Date.now() < deadline) {
    let client: InstanceType<typeof Client> | null = null
    try {
      client = await connectCandidate(port, database, 'bar_local_migrator')
      const row = (await client.query("SELECT current_setting('data_directory') AS data_directory, current_setting('port')::int AS port, current_setting('transaction_read_only') AS read_only, pg_is_in_recovery() AS in_recovery, pg_get_wal_replay_pause_state() AS pause_state")).rows[0]
      if (row?.in_recovery === true && row.pause_state === 'paused' && row.read_only === 'on' && Number(row.port) === port) return client
      await client.end()
      client = null
    } catch (error) {
      lastError = error
      await client?.end().catch(() => {})
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`The isolated replacement database did not reach a paused read-only recovery point: ${lastError instanceof Error ? lastError.message : 'recovery target or WAL chain is unavailable.'}`)
}

async function readAuthenticatedInventory(setDirectory: string, key: EncryptionKey): Promise<{ inventory: RecoverySetInventory; raw: Buffer; entries: Map<string, { path: string; sha256: string; bytes: number }> }> {
  const setRoot = path.resolve(setDirectory)
  const rootInfo = await lstat(setRoot)
  assertRegularUnlinked(rootInfo, 'Offline recovery-set root', true)
  if ((await realpath(setRoot)).toLowerCase() !== setRoot.toLowerCase()) throw new Error('Offline recovery-set root resolves through a link; import is refused.')
  const inventoryPath = path.join(setRoot, 'recovery-set.json')
  const inventoryInfo = await lstat(inventoryPath)
  assertRegularUnlinked(inventoryInfo, 'Offline recovery-set inventory')
  if (inventoryInfo.size > MAX_INVENTORY_BYTES) throw new Error('Offline recovery-set inventory exceeds the supported size.')
  const raw = await readFile(inventoryPath)
  const value: unknown = JSON.parse(raw.toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Offline recovery-set inventory has an invalid shape.')
  const record = value as Record<string, unknown>
  const expectedKeys = ['version', 'id', 'created_at', 'database', 'bases', 'files', 'encrypted_keys_required_separately', 'restore_verified', 'independent_device_verified', 'signature'].sort()
  if (Object.keys(record).sort().join('|') !== expectedKeys.join('|')
    || record.version !== 1 || typeof record.id !== 'string' || !ID.test(record.id)
    || typeof record.created_at !== 'string' || !Number.isFinite(Date.parse(record.created_at))
    || typeof record.database !== 'string' || !/^bar_local(?:_|$)/.test(record.database)
    || !Array.isArray(record.bases) || record.bases.length < 1 || record.bases.length > 1000
    || record.bases.some(id => typeof id !== 'string' || !ID.test(id))
    || new Set(record.bases).size !== record.bases.length
    || !Array.isArray(record.files) || record.files.length < 1 || record.files.length > 500000
    || record.encrypted_keys_required_separately !== true || record.restore_verified !== false
    || record.independent_device_verified !== false || typeof record.signature !== 'string' || !/^[a-f0-9]{64}$/.test(record.signature)) {
    throw new Error('Offline recovery-set inventory is malformed or uses an unsupported format.')
  }
  const expected = createHmac('sha256', key.material).update(JSON.stringify({ ...record, signature: '' })).digest('hex')
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(record.signature))) throw new Error('Offline recovery-set inventory authentication failed. Keep the source unchanged.')
  const entries = new Map<string, { path: string; sha256: string; bytes: number }>()
  for (const rawEntry of record.files) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) throw new Error('Offline recovery-set file entry is malformed.')
    const entry = rawEntry as Record<string, unknown>
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 1 || entries.has(entry.path)) throw new Error('Offline recovery-set file inventory contains an invalid or repeated path.')
    safeRecoveryPath(setRoot, entry.path)
    entries.set(entry.path, { path: entry.path, sha256: entry.sha256, bytes: Number(entry.bytes) })
  }
  for (const [relative, expectedEntry] of entries) {
    const absolute = safeRecoveryPath(setRoot, relative)
    const info = await lstat(absolute)
    assertRegularUnlinked(info, 'Offline recovery-set member')
    if (!(await realpath(absolute)).toLowerCase().startsWith(setRoot.toLowerCase() + path.sep)) throw new Error('Offline recovery-set member escaped its authenticated folder.')
    const actual = await hashFile(absolute)
    if (actual.sha256 !== expectedEntry.sha256 || actual.bytes !== expectedEntry.bytes) throw new Error(`Offline recovery-set member failed its authenticated digest: ${relative}`)
  }
  return { inventory: record as unknown as RecoverySetInventory, raw, entries }
}

function findInventoryPath(entries: Map<string, { path: string; sha256: string; bytes: number }>, expected: string): string {
  const entry = entries.get(expected)
  if (!entry) throw new Error(`The authenticated recovery-set inventory is missing ${expected}.`)
  return entry.path
}

type RetainedCloudArtifactKind = 'external_asset' | 'device_journal' | 'pending_operations'

interface RetainedCloudRecoveryEvidence {
  readonly package_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly database_name: string
  readonly postgres_major: number
  readonly system_identifier: string
  readonly recoverable_at: string
  readonly manifest_sha256: string
  readonly manifest_signature_verified: true
  readonly authority_key_fingerprint: string
  readonly acknowledgement_id: string
  readonly artifact_reconciliation: 'not_started'
  readonly artifact_groups: Readonly<Record<RetainedCloudArtifactKind, {
    readonly coverage: 'complete' | 'verified_empty'
    readonly objects: readonly { readonly object_id: string; readonly relative_path: string; readonly sha256: string; readonly bytes: number }[]
    readonly state: 'retained_encrypted_not_reconciled'
  }>>
}

/**
 * Revalidate cloud provenance carried into a recovery set and retain its
 * signed object identities in the candidate evidence. Retention proves only
 * that the ciphertext arrived intact; it does not import external files or
 * reconcile till/pending-operation state.
 */
async function inspectRetainedCloudRecoveryEvidence(
  setRoot: string,
  inventory: RecoverySetInventory,
  entries: Map<string, { path: string; sha256: string; bytes: number }>
): Promise<RetainedCloudRecoveryEvidence | null> {
  const sourceEntry = entries.get('cloud-source.json')
  const artifactEntries = [...entries.keys()].filter(relative => relative.startsWith('cloud-artifacts/'))
  if (!sourceEntry) {
    if (artifactEntries.length) throw new Error('Encrypted cloud artifact objects are present without their authenticated source manifest. Preserve the recovery set; candidate evidence is incomplete.')
    return null
  }
  const sourcePath = safeRecoveryPath(setRoot, sourceEntry.path)
  const source: unknown = JSON.parse(await readFile(sourcePath, 'utf8'))
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('The retained cloud recovery source manifest is malformed; preserve the recovery set.')
  const record = source as Record<string, unknown>
  const sourceKeys = [
    'version', 'package_id', 'scope', 'manifest', 'manifest_signature_b64',
    'authority_public_key_b64', 'authority_key_fingerprint', 'acknowledgement', 'owner_link_trust'
  ].sort()
  if (Object.keys(record).sort().join('|') !== sourceKeys.join('|') || record.version !== 1
    || typeof record.package_id !== 'string' || !ID.test(record.package_id)) {
    throw new Error('The retained cloud recovery source manifest has an unsupported shape; preserve the recovery set.')
  }
  const scope = record.scope
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('The retained cloud recovery source scope is malformed; preserve the recovery set.')
  const cloudScope = scope as Record<string, unknown>
  if (Object.keys(cloudScope).sort().join('|') !== ['business_id', 'authority_id', 'authority_epoch'].sort().join('|')
    || typeof cloudScope.business_id !== 'string' || !ID.test(cloudScope.business_id)
    || typeof cloudScope.authority_id !== 'string' || !ID.test(cloudScope.authority_id)
    || !Number.isSafeInteger(cloudScope.authority_epoch) || Number(cloudScope.authority_epoch) < 0) {
    throw new Error('The retained cloud recovery source does not contain a valid Bar authority scope; preserve the recovery set.')
  }
  const expectedScope = {
    business_id: cloudScope.business_id,
    authority_id: cloudScope.authority_id,
    authority_epoch: Number(cloudScope.authority_epoch)
  }
  const manifest = validateCloudRecoveryManifest(record.manifest, expectedScope)
  if (!manifest || manifest.package_id !== record.package_id || manifest.package_id !== inventory.id
    || manifest.database_name !== inventory.database) {
    throw new Error('The retained cloud recovery manifest does not match its package, scope or database identity; preserve the recovery set.')
  }
  const trust = record.owner_link_trust
  if (!trust || typeof trust !== 'object' || Array.isArray(trust)) throw new Error('The retained cloud recovery package has no owner-pinned signer evidence; preserve it and keep the candidate blocked.')
  const trustRecord = trust as Record<string, unknown>
  if (Object.keys(trustRecord).sort().join('|') !== ['authority_public_key_b64', 'authority_key_fingerprint'].sort().join('|')
    || trustRecord.authority_public_key_b64 !== record.authority_public_key_b64
    || trustRecord.authority_key_fingerprint !== record.authority_key_fingerprint
    || typeof record.authority_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(record.authority_key_fingerprint)
    || typeof record.authority_public_key_b64 !== 'string' || typeof record.manifest_signature_b64 !== 'string') {
    throw new Error('The retained cloud manifest signer differs from the owner-pinned recovery authority; preserve the set and keep the candidate blocked.')
  }
  const publicBytes = Buffer.from(record.authority_public_key_b64, 'base64')
  const signatureBytes = Buffer.from(record.manifest_signature_b64, 'base64')
  if (publicBytes.length !== 32 || signatureBytes.length !== 64
    || publicBytes.toString('base64') !== record.authority_public_key_b64
    || signatureBytes.toString('base64') !== record.manifest_signature_b64
    || createHash('sha256').update(publicBytes).digest('hex') !== record.authority_key_fingerprint) {
    throw new Error('The retained cloud manifest signer or signature encoding is invalid; preserve the set and keep the candidate blocked.')
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicBytes]),
    format: 'der', type: 'spki'
  })
  const manifestDigest = createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
  if (publicKey.asymmetricKeyType !== 'ed25519'
    || !verifySignature(null, Buffer.from(canonicalJson(manifest), 'utf8'), publicKey, signatureBytes)) {
    throw new Error('The retained cloud manifest signature is invalid; preserve the set and keep the candidate blocked.')
  }
  const acknowledgement = validateCloudRecoveryAcknowledgement(record.acknowledgement, manifest, manifestDigest)
  if (!acknowledgement) throw new Error('The retained receiver acknowledgement does not confirm this exact signed cloud manifest and object set; preserve the candidate as blocked.')

  const kinds: readonly RetainedCloudArtifactKind[] = ['external_asset', 'device_journal', 'pending_operations']
  const groups = {} as Record<RetainedCloudArtifactKind, RetainedCloudRecoveryEvidence['artifact_groups'][RetainedCloudArtifactKind]>
  const expectedArtifactPaths = new Set<string>()
  for (const kind of kinds) {
    const coverage = manifest[kind === 'device_journal' ? 'device_journals' : kind === 'pending_operations' ? 'pending_operations' : 'external_assets']
    const objects = manifest.objects.filter(object => object.kind === kind)
    const retained = objects.map(object => {
      const relativePath = `cloud-artifacts/${kind}/${object.object_id}.enc`
      const entry = entries.get(relativePath)
      if (!entry || entry.sha256 !== object.sha256 || entry.bytes !== object.bytes) {
        throw new Error(`The authenticated recovery set is missing the exact signed ${kind} ciphertext object ${object.object_id}.`)
      }
      expectedArtifactPaths.add(relativePath)
      return { object_id: object.object_id, relative_path: relativePath, sha256: object.sha256, bytes: object.bytes }
    })
    if ((coverage === 'verified_empty' && retained.length !== 0) || (coverage === 'complete' && retained.length === 0)) {
      throw new Error(`The signed cloud ${kind} coverage does not match its retained object set; preserve the recovery set.`)
    }
    groups[kind] = {
      coverage,
      objects: retained,
      state: 'retained_encrypted_not_reconciled'
    }
  }
  if (artifactEntries.length !== expectedArtifactPaths.size || artifactEntries.some(relative => !expectedArtifactPaths.has(relative))) {
    throw new Error('The authenticated recovery set contains an unexpected, duplicate or unmanifested cloud artifact object; preserve it and keep the candidate blocked.')
  }
  return {
    package_id: manifest.package_id,
    business_id: manifest.business_id,
    authority_id: manifest.authority_id,
    authority_epoch: manifest.authority_epoch,
    database_name: manifest.database_name,
    postgres_major: manifest.postgres_major,
    system_identifier: manifest.system_identifier,
    recoverable_at: manifest.recoverable_at,
    manifest_sha256: manifestDigest,
    manifest_signature_verified: true,
    authority_key_fingerprint: String(record.authority_key_fingerprint),
    acknowledgement_id: acknowledgement.acknowledgement_id,
    artifact_reconciliation: 'not_started',
    artifact_groups: groups
  }
}

/** Import and replay an offline recovery set into a new, loopback-only
 * candidate cluster. The result remains paused/read-only; no writer or till
 * routes are enabled here. Device journals and external assets stay unknown
 * unless a separate source contract proves their coverage. */
export async function stageOfflineRecoveryCandidate(config: ServiceConfig, request: OfflineCandidateImportRequest): Promise<OfflineCandidateImportResult> {
  if (!ID.test(request.request_id) || !/^[a-f0-9]{64}$/.test(request.request_sha256)) throw new Error('The offline recovery import request identity is invalid.')
  if (config.training) throw new Error('Practice mode cannot stage a real Bar recovery candidate.')
  if (!config.setupSecret || config.setupSecret.length < 32) throw new Error('A protected local setup secret of at least 32 characters is required to authenticate a candidate manifest.')
  if (!config.backup.pgBin || !config.backup.pgCtl) throw new Error('The bundled PostgreSQL recovery tools are not configured on this replacement computer.')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(request.target_time)
    || !Number.isFinite(Date.parse(request.target_time)) || Date.parse(request.target_time) > Date.now()) {
    throw new Error('Choose a past recovery time with an explicit timezone.')
  }
  const keys = unlockRecoveryKeys(request.key_bundle, request.passphrase)
  const backupKey = backupKeyMaterial(keys)
  const walKey = Buffer.from(keys.wal_key, 'hex')
  const { inventory, raw: inventoryBytes, entries } = await readAuthenticatedInventory(request.set_directory, backupKey)
  const setRoot = path.resolve(request.set_directory)
  const cloudRecoveryEvidence = await inspectRetainedCloudRecoveryEvidence(setRoot, inventory, entries)
  if (cloudRecoveryEvidence && Date.parse(request.target_time) > Date.parse(cloudRecoveryEvidence.recoverable_at)) {
    throw new Error('The requested restore time is later than the exact signed cloud package’s confirmed recoverable point. Choose an earlier time or a later acknowledged package.')
  }
  const packageManifests: RecoveryManifest[] = []
  for (const baseId of inventory.bases) {
    const relative = `physical-recovery/${baseId}/manifest.json`
    const manifestPath = safeRecoveryPath(setRoot, findInventoryPath(entries, relative))
    const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(`Recovery base ${baseId} has an invalid manifest.`)
    verifyRecoveryManifest(manifest as RecoveryManifest, backupKey)
    const typed = manifest as RecoveryManifest
    if (typed.id !== baseId || typed.database !== inventory.database) throw new Error(`Recovery base ${baseId} does not match the authenticated set identity.`)
    for (const file of typed.files) {
      const expectedPath = `physical-recovery/${baseId}/${file.encrypted}`
      const entry = entries.get(expectedPath)
      if (!entry || entry.sha256 !== file.sha256 || entry.bytes !== file.bytes) throw new Error(`Recovery base ${baseId} is missing a matching encrypted member for ${file.path}.`)
    }
    packageManifests.push(typed)
  }
  const selected = [...packageManifests].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
  if (!selected || Date.parse(request.target_time) < Date.parse(selected.created_at)) throw new Error('The requested restore point predates the latest complete base in this recovery set. Select a base that covers the chosen time.')
  const walEntries = [...entries.values()].filter(entry => entry.path.startsWith('wal/') && WAL.test(path.posix.basename(entry.path)))
  if (!walEntries.length) throw new Error('This recovery set has no authenticated WAL chain. It cannot produce a verified replacement restore point.')
  const recoveryRootPath = recoveryRoot(config)
  const markerPath = config.recovery?.replacementCandidateStateFile ?? path.join(recoveryRootPath, 'replacement-candidate.json')
  if (await lstat(markerPath).then(() => true, () => false)) throw new Error('A staged recovery candidate already exists. Preserve it and inspect its status before starting another import.')
  const candidateId = randomUUID()
  const ownerRecoveryKey = deriveOwnerRecoveryPublicKey(keys.backup_key, candidateId)
  const candidateInstanceId = `offline-${randomUUID()}`
  const candidateRoot = path.resolve(path.dirname(config.backup.dir), 'replacement-candidates')
  const candidateDataDir = path.join(candidateRoot, candidateId, 'data')
  const protectedPaths = [config.replication.pgDataDir, config.backup.dir, config.backup.drillRoot,
    ...(config.backup.copyToDir ? [config.backup.copyToDir] : []), setRoot]
  assertDistinctDirectories(candidateDataDir, protectedPaths)
  const candidatePort = await chooseLoopbackPort([config.db.port, config.http.port])
  const keyRoot = path.join(recoveryRootPath, 'keys')
  const backupKeyFile = path.join(keyRoot, `${candidateId}.backup.key`)
  const walKeyFile = path.join(keyRoot, `${candidateId}.wal.key`)
  let clusterStarted = false
  let candidateClient: InstanceType<typeof Client> | null = null
  const startedAt = new Date().toISOString()
  await mkdir(path.dirname(markerPath), { recursive: true, mode: 0o700 })
  if (await lstat(markerPath).then(() => true, () => false)) throw new Error('A recovery candidate was staged concurrently. Preserve both records and have an administrator inspect them.')
  await mkdir(path.dirname(candidateDataDir), { recursive: true, mode: 0o700 })
  await mkdir(candidateDataDir, { recursive: false, mode: 0o700 })
  await mkdir(keyRoot, { recursive: true, mode: 0o700 })
  const backupKeyText = keys.backup_key_kdf === 'raw' ? keys.backup_key : `scrypt:${keys.backup_key}`
  await writeFile(backupKeyFile, `${backupKeyText}\n`, { flag: 'wx', mode: 0o600 })
  await writeFile(walKeyFile, `${keys.wal_key}\n`, { flag: 'wx', mode: 0o600 })
  try {
    for (const directory of selected.directories) await mkdir(safeRecoveryPath(candidateDataDir, directory), { recursive: true, mode: 0o700 })
    const packageRoot = path.join(setRoot, 'physical-recovery', selected.id)
    const canonicalPackage = (await realpath(packageRoot)).toLowerCase()
    for (const file of selected.files) {
      const source = safeRecoveryPath(packageRoot, file.encrypted)
      if (!(await realpath(source)).toLowerCase().startsWith(canonicalPackage + path.sep)) throw new Error('A recovery package member escaped its authenticated directory.')
      await decryptFile({ encryptedPath: source, outputPath: safeRecoveryPath(candidateDataDir, file.path), key: backupKey, expectedSha256: file.sha256, expectedPlaintextSha256: file.plaintextSha256 })
    }
    const verifyBackup = path.join(config.backup.pgBin, process.platform === 'win32' ? 'pg_verifybackup.exe' : 'pg_verifybackup')
    await runTool(verifyBackup, [candidateDataDir], 900000)
    const evidenceDir = path.join(candidateDataDir, '.bar-recovery')
    const walDir = path.join(evidenceDir, 'wal')
    await mkdir(walDir, { recursive: true, mode: 0o700 })
    for (const entry of walEntries) {
      const source = safeRecoveryPath(setRoot, entry.path)
      const walName = path.posix.basename(entry.path).slice(0, -8)
      const digest = await verifyWalArchiveFile(walName, path.dirname(source), walKey)
      if (!digest) throw new Error(`Encrypted WAL archive ${walName} could not be authenticated.`)
      const target = path.join(walDir, `${walName.toUpperCase()}.wal.gcm`)
      await writeFile(target, await readFile(source), { flag: 'wx', mode: 0o600 })
      const copiedDigest = await verifyWalArchiveFile(walName, walDir, walKey)
      if (copiedDigest !== digest) throw new Error(`Encrypted WAL archive ${walName} changed during isolated candidate import.`)
    }
    const walTool = path.join(config.service.root, 'scripts', 'wal-archive.mjs')
    const restoreCommand = `${quoteCommand(process.execPath)} ${quoteCommand(walTool)} restore --wal-name "%f" --archive-dir ${quoteCommand(walDir)} --key-file ${quoteCommand(walKeyFile)} --target "%p"`
    const targetTime = request.target_time.replace('T', ' ').replace(/Z$/, '+00:00')
    await writeFile(path.join(candidateDataDir, 'postgresql.auto.conf'), [
      "listen_addresses='127.0.0.1'", `port=${candidatePort}`, 'ssl=off', 'archive_mode=off', 'hot_standby=on',
      'default_transaction_read_only=on', `restore_command=${sqlLiteral(restoreCommand)}`,
      `recovery_target_time=${sqlLiteral(targetTime)}`, "recovery_target_action='pause'", "recovery_target_timeline='latest'", ''
    ].join('\n'), { mode: 0o600 })
    await writeFile(path.join(candidateDataDir, 'pg_hba.conf'), 'host all all 127.0.0.1/32 trust\nhost all all ::1/128 reject\n', { mode: 0o600 })
    await writeFile(path.join(candidateDataDir, 'recovery.signal'), '', { flag: 'wx', mode: 0o600 })
    await runTool(config.backup.pgCtl, ['-D', candidateDataDir, '-l', path.join(candidateDataDir, '.bar-recovery', 'postgres.log'), '-w', '-t', '60', 'start'], 90000)
    clusterStarted = true
    candidateClient = await waitForPausedCandidate(candidatePort, inventory.database, Date.now() + 300000)
    const identity = (await candidateClient.query(`
      SELECT current_setting('data_directory') AS data_directory, current_setting('port')::int AS port,
             current_setting('transaction_read_only') AS read_only, pg_is_in_recovery() AS in_recovery,
             pg_last_wal_replay_lsn()::text AS replay_lsn,
             (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
             bar_local.service_authority() AS authority
    `)).rows[0]
    const actualDataDir = await realpath(String(identity?.data_directory ?? ''))
    if (path.resolve(actualDataDir).toLowerCase() !== path.resolve(candidateDataDir).toLowerCase()
      || Number(identity.port) !== candidatePort || identity.read_only !== 'on' || identity.in_recovery !== true
      || String(identity.system_identifier) !== selected.system_identifier) throw new Error('The paused recovered PostgreSQL instance does not match this isolated candidate and authenticated base identity.')
    const authority = identity.authority as Record<string, unknown> | null
    if (!authority || typeof authority.authority_id !== 'string' || typeof authority.business_id !== 'string'
      || !Number.isSafeInteger(Number(authority.authority_epoch)) || Number(authority.authority_epoch) < 1) throw new Error('The restored database authority and business identity could not be verified.')
    if (cloudRecoveryEvidence && (cloudRecoveryEvidence.business_id !== authority.business_id
      || cloudRecoveryEvidence.authority_id !== authority.authority_id
      || cloudRecoveryEvidence.authority_epoch !== Number(authority.authority_epoch)
      || cloudRecoveryEvidence.database_name !== inventory.database
      || cloudRecoveryEvidence.postgres_major !== Number(selected.postgres_major)
      || cloudRecoveryEvidence.system_identifier !== String(identity.system_identifier))) {
      throw new Error('The signed cloud recovery package and restored database do not match the same Bar business, authority, epoch and PostgreSQL cluster. No candidate was registered; preserve the recovery set.')
    }
    const outletRows = (await candidateClient.query('SELECT id::text AS id FROM bar_local.outlets WHERE business_id=$1::uuid ORDER BY id', [authority.business_id])).rows
    const outletIds = outletRows.map(row => String(row.id))
    if (!outletIds.length || outletIds.some(id => !ID.test(id))) throw new Error('The restored outlet identity is incomplete; the candidate remains unavailable.')
    const verifyResult = await verifyRestoredDatabase({ query: async (sql, params) => {
      const result = await candidateClient!.query(sql, params ? [...params] : undefined)
      return { rows: result.rows as Record<string, unknown>[], rowCount: result.rowCount }
    } }, {
      readOnlySnapshot: true,
      migrationsDir: config.backup.migrationsDir,
      database: inventory.database,
      expectedAuthorityId: authority.authority_id,
      expectedAuthorityEpoch: String(authority.authority_epoch),
      expectedMigrationOwner: 'bar_local_migrator',
      runtimeRole: config.db.user,
      runtimeHost: '127.0.0.1',
      runtimePort: candidatePort,
      runtimeDatabase: inventory.database,
      runtimeUser: config.db.user,
      runtimePassword: config.db.password,
      runtimeProbe: { connect: async () => {
        const runtime = await connectCandidate(candidatePort, inventory.database, config.db.user)
        return { query: async (sql, params) => {
          const result = await runtime.query(sql, params ? [...params] : undefined)
          return { rows: result.rows as Record<string, unknown>[], rowCount: result.rowCount }
        } }
      }, expectedAuthorityId: authority.authority_id }
    })
    if (!verifyResult.ok) throw new Error(`Restored database integrity checks failed: ${verifyResult.checks.filter(check => check.status === 'fail').map(check => check.name).join(', ')}.`)
    let assetCoverage = await inspectEmbeddedAssetCoverage(candidateClient, authority.business_id)
    const retainedExternalAssets = cloudRecoveryEvidence?.artifact_groups.external_asset
    if (cloudRecoveryEvidence && retainedExternalAssets?.coverage === 'complete') {
      assetCoverage = {
        status: 'unknown',
        evidence: {
          verification: 'unknown',
          blocker: 'cloud_external_assets_retained_not_imported',
          retained_cloud_recovery: {
            package_id: cloudRecoveryEvidence.package_id,
            recoverable_at: cloudRecoveryEvidence.recoverable_at,
            manifest_sha256: cloudRecoveryEvidence.manifest_sha256,
            acknowledgement_id: cloudRecoveryEvidence.acknowledgement_id,
            objects: retainedExternalAssets.objects.map(({ object_id, sha256, bytes }) => ({ object_id, sha256, bytes }))
          },
          reason: 'The signed cloud package contains complete external assets, but the candidate importer has only retained their encrypted objects. They have not been decrypted, mapped to restored references, or attached to the candidate; activation remains blocked.'
        }
      }
    }
    const candidateSystemIdentifier = String(identity.system_identifier)
    const candidate: Omit<RecoveryReplacementCandidate, 'signature'> = {
      version: 1,
      candidate_id: candidateId,
      import_request_id: request.request_id,
      import_request_sha256: request.request_sha256,
      state: 'staged',
      candidate_data_dir: path.resolve(candidateDataDir),
      candidate_port: candidatePort,
      candidate_database: inventory.database,
      candidate_system_identifier: candidateSystemIdentifier,
      business_id: authority.business_id,
      authority_id: authority.authority_id,
      authority_epoch: Number(authority.authority_epoch),
      outlet_ids: outletIds,
      candidate_instance_id: candidateInstanceId,
      owner_recovery_public_key: ownerRecoveryKey.publicKeyPem,
      owner_recovery_key_fingerprint: ownerRecoveryKey.fingerprint,
      external_assets: assetCoverage.status,
      device_journals: 'unknown',
      pending_operations: 'unknown',
      inventory_sha256: sha256(inventoryBytes),
      restore_report_sha256: '',
      activation_proof_sha256: null,
      activated_at: null,
      staged_at: new Date().toISOString()
    }
    await writeFile(path.join(evidenceDir, 'inventory.json'), inventoryBytes, { flag: 'wx', mode: 0o600 })
    const report = {
      version: 1,
      verified: true,
      candidate_id: candidateId,
      isolation_mode: 'loopback_readonly_pause',
      live_data_changed: false,
      requested_time: request.target_time,
      replay_lsn: identity.replay_lsn,
      system_identifier: candidateSystemIdentifier,
      business_id: candidate.business_id,
      authority_id: candidate.authority_id,
      authority_epoch: candidate.authority_epoch,
      outlet_ids: outletIds,
      owner_recovery_authorization: {
        version: 1,
        algorithm: 'Ed25519',
        derivation: 'HKDF-SHA256 from the separately-held owner recovery key, scoped to this candidate ID',
        public_key: ownerRecoveryKey.publicKeyPem,
        fingerprint: ownerRecoveryKey.fingerprint
      },
      schema_checks: verifyResult.checks,
      external_assets: assetCoverage.status,
      external_asset_evidence: assetCoverage.evidence,
      cloud_recovery_artifacts: cloudRecoveryEvidence,
      device_journals: candidate.device_journals,
      pending_operations: candidate.pending_operations,
      source_inventory_id: inventory.id,
      source_database: inventory.database,
      restored_at: new Date().toISOString(),
      reconciliation_requirements: {
        external_assets: 'A verified manifest of every required non-database file and its content hash is required. A partial inventory is not complete evidence.',
        device_journals: 'Encrypted v2 frames are verified against each registered Ed25519 till key, decrypted only in memory with the separate recovery key, and checked for exact original operation and source-sequence hashes. The separately held owner recovery key attests each submitted raw journal watermark (last sequence, row count, and digest); this attests the exported snapshot, not actions omitted from the package. Preserve every source till, require a package for every registered device, and establish exact terminal outcomes before promotion. Legacy packages without this owner attestation remain unknown.',
        pending_operations: 'The candidate compares exact operation IDs, scope, command, payload, approval hash, actor and immutable ledger outcomes. One exact pending envelope may be replayed only after the signed old-host fence and final-WAL replay barrier, with the original actor authenticated and original approval/dependencies still valid. Missing actor, approval, dependencies, conflicts or terminal outcomes remain unknown; never invent an ID or substitute a new approval.',
        old_host_fence: 'A pinned external provider must sign proof that the former host is powered off and its storage writes revoked for this exact next epoch, including the final flushed primary LSN. PostgreSQL must replay through that signed LSN before the candidate enters its write-fenced reconciliation phase.'
      },
      activation_ready: false,
      blockers: [
        ...externalAssetBlockers(assetCoverage),
        'protected_device_journals_unknown',
        'pending_local_operations_unknown',
        'external_old_host_storage_fence_not_verified'
      ]
    }
    const reportBytes = Buffer.from(JSON.stringify(report))
    await writeFile(path.join(evidenceDir, 'restore-report.json'), reportBytes, { flag: 'wx', mode: 0o600 })
    const signedCandidate = { ...candidate, restore_report_sha256: sha256(reportBytes) }
    const marker = { ...signedCandidate, signature: signRecoveryReplacementCandidate(signedCandidate, config.setupSecret) }
    const markerTemp = `${markerPath}.${candidateId}.tmp`
    const markerHandle = await open(markerTemp, 'wx', 0o600)
    try { await markerHandle.writeFile(JSON.stringify(marker)); await markerHandle.sync() } finally { await markerHandle.close() }
    await rename(markerTemp, markerPath)
    await candidateClient.end()
    candidateClient = null
    return {
      candidate_id: candidateId,
      candidate_instance_id: candidateInstanceId,
      state: 'staged',
      business_id: candidate.business_id,
      authority_id: candidate.authority_id,
      authority_epoch: candidate.authority_epoch,
      outlet_ids: outletIds,
      candidate_system_identifier: candidateSystemIdentifier,
      candidate_data_dir: candidateDataDir,
      candidate_port: candidatePort,
      verified_restore_point: request.target_time,
      external_assets: assetCoverage.status,
      device_journals: 'unknown',
      pending_operations: 'unknown',
      activation_ready: false,
      blockers: [
        ...externalAssetBlockers(assetCoverage),
        'protected_device_journals_unknown',
        'pending_local_operations_unknown',
        'external_old_host_storage_fence_not_verified'
      ]
    }
  } catch (error) {
    if (candidateClient) await candidateClient.end().catch(() => {})
    if (clusterStarted) {
      // Do not stop an unidentified process. A later operator must inspect the
      // candidate's postmaster identity before any cleanup or retry.
      throw new Error(`Recovery candidate import stopped with an unresolved isolated PostgreSQL process state at ${candidateDataDir}: ${error instanceof Error ? error.message : 'unknown error'}. Keep this directory private; activation was not enabled.`)
    }
    throw error
  }
}

export interface OfflineFenceProof {
  readonly version: 1
  readonly provider_id: string
  readonly proof_id: string
  readonly proof_type: 'old_host_power_and_storage_fenced'
  readonly authority_id: string
  readonly business_id: string
  readonly previous_authority_epoch: number
  readonly next_authority_epoch: number
  readonly old_instance_id: string
  readonly old_process_id: string
  readonly candidate_id: string
  readonly candidate_instance_id: string
  readonly candidate_system_identifier: string
  readonly old_host_powered_off: true
  readonly old_storage_write_access_revoked: true
  readonly final_primary_lsn: string
  readonly completed_at: string
  readonly signature: string
}

/** Start only the data directory named by the locally authenticated candidate
 * record. It is never derived from an environment flag or the live PG path. */
export async function ensureOfflineCandidatePostgresStarted(config: ServiceConfig): Promise<void> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate) return
  const canonical = await realpath(candidate.candidate_data_dir)
  if (path.resolve(canonical).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()) throw new Error('The authenticated replacement candidate data directory is linked; PostgreSQL was not started.')
  const versionFile = path.join(canonical, 'PG_VERSION')
  const versionInfo = await lstat(versionFile)
  if (!versionInfo.isFile() || versionInfo.isSymbolicLink() || (await readFile(versionFile, 'utf8')).trim() !== '17') throw new Error('The replacement candidate is not a complete supported PostgreSQL cluster.')
  const pidPath = path.join(canonical, 'postmaster.pid')
  if (await lstat(pidPath).then(() => true, () => false)) return
  if (!config.backup.pgCtl) throw new Error('The PostgreSQL control tool is unavailable; no replacement service listener was opened.')
  const logPath = path.join(canonical, '.bar-recovery', 'postgres.log')
  await runTool(config.backup.pgCtl, ['-D', canonical, '-l', logPath, '-w', '-t', '60', 'start'], 90000)
}

/** Verify provider-signed host and storage fencing. This proof is external
 * evidence; neither a local candidate fence nor an owner checkbox satisfies it. */
export async function verifyOfflineFenceProof(config: ServiceConfig, candidate: RecoveryReplacementCandidate, input: unknown, now = new Date()): Promise<{ proof: OfflineFenceProof; sha256: string }> {
  const recovery = config.recovery
  if (!recovery?.fenceProviderId || !recovery.fenceProviderPublicKeyFile) throw new Error('Offline replacement activation is unavailable until an external fencing provider ID and pinned Ed25519 public key are configured.')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A signed external host-and-storage fence proof is required.')
  const raw = input as Record<string, unknown>
  const expectedKeys = ['version', 'provider_id', 'proof_id', 'proof_type', 'authority_id', 'business_id', 'previous_authority_epoch', 'next_authority_epoch', 'old_instance_id', 'old_process_id', 'candidate_id', 'candidate_instance_id', 'candidate_system_identifier', 'old_host_powered_off', 'old_storage_write_access_revoked', 'final_primary_lsn', 'completed_at', 'signature'].sort()
  if (Object.keys(raw).sort().join('|') !== expectedKeys.join('|') || raw.version !== 1
    || raw.provider_id !== recovery.fenceProviderId || raw.proof_type !== 'old_host_power_and_storage_fenced'
    || typeof raw.proof_id !== 'string' || !ID.test(raw.proof_id)
    || raw.authority_id !== candidate.authority_id || raw.business_id !== candidate.business_id
    || raw.previous_authority_epoch !== candidate.authority_epoch || raw.next_authority_epoch !== candidate.authority_epoch + 1
    || typeof raw.old_instance_id !== 'string' || raw.old_instance_id === candidate.candidate_instance_id
    || typeof raw.old_process_id !== 'string' || !raw.old_process_id.trim()
    || raw.candidate_id !== candidate.candidate_id || raw.candidate_instance_id !== candidate.candidate_instance_id
    || raw.candidate_system_identifier !== candidate.candidate_system_identifier
    || raw.old_host_powered_off !== true || raw.old_storage_write_access_revoked !== true
    || typeof raw.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(raw.final_primary_lsn)
    || typeof raw.completed_at !== 'string' || !Number.isFinite(Date.parse(raw.completed_at))
    || Date.parse(raw.completed_at) > now.getTime()
    || typeof raw.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(raw.signature)) {
    throw new Error('The external fence proof is incomplete, stale, or does not bind to this Bar authority, candidate and exact next epoch.')
  }
  const keyPath = path.resolve(recovery.fenceProviderPublicKeyFile)
  const keyInfo = await lstat(keyPath)
  assertRegularUnlinked(keyInfo, 'Pinned fence-provider public key')
  if (keyInfo.size > 16 * 1024 || (await realpath(keyPath)).toLowerCase() !== keyPath.toLowerCase()) throw new Error('The pinned fencing-provider public key is oversized or linked.')
  const publicKey = createPublicKey(await readFile(keyPath))
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('The pinned fencing-provider key must use Ed25519.')
  const proof = raw as unknown as OfflineFenceProof
  const unsigned = { ...proof, signature: undefined }
  delete (unsigned as Record<string, unknown>).signature
  const signature = Buffer.from(proof.signature, 'base64')
  if (signature.length !== 64 || !verifySignature(null, Buffer.from(stableJson(unsigned)), publicKey, signature)) throw new Error('The fencing-provider signature is invalid. The candidate remains isolated.')
  return { proof, sha256: sha256(Buffer.from(stableJson(proof))) }
}

/** A small helper for the explicit activation route. Database epoch advancement
 * must be performed by the proof-consuming atomic SQL function, never by this
 * marker writer alone. */
const candidateMarkerWriteTails = new Map<string, Promise<void>>()

async function withCandidateMarkerWrite<T>(markerPath: string, write: () => Promise<T>): Promise<T> {
  const previous = candidateMarkerWriteTails.get(markerPath) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  const tail = previous.then(() => current)
  candidateMarkerWriteTails.set(markerPath, tail)
  await previous
  try { return await write() }
  finally {
    release()
    if (candidateMarkerWriteTails.get(markerPath) === tail) candidateMarkerWriteTails.delete(markerPath)
  }
}

export async function writeActivatedCandidateMarker(config: ServiceConfig, candidate: RecoveryReplacementCandidate, proofSha256: string, activatedAt = new Date().toISOString()): Promise<void> {
  if (!config.setupSecret || !/^[a-f0-9]{64}$/.test(proofSha256) || !Number.isFinite(Date.parse(activatedAt))) throw new Error('The candidate activation record is incomplete.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = { ...candidate, state: 'activated', activation_proof_sha256: proofSha256, activated_at: activatedAt }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, { ...payload, signature: marker.signature })
  })
}

async function writeCandidateMarker(config: ServiceConfig, candidate: RecoveryReplacementCandidate, state: RecoveryReplacementCandidate['state'], proofSha256: string | null, activatedAt: string | null): Promise<void> {
  if (!config.setupSecret) throw new Error('The protected local setup secret is unavailable.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...candidate,
      state,
      activation_proof_sha256: proofSha256,
      activated_at: activatedAt
    }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, { ...payload, signature: marker.signature })
  })
}

/** Persist candidate journal and pending-operation status. Current source has
 * no independent latest-till-watermark provider, so these fields must remain
 * unknown even when every included package operation matches the candidate. */
export async function updateOfflineRecoveryJournalCoverage(options: {
  config: ServiceConfig
  candidate: RecoveryReplacementCandidate
  deviceJournals: RecoveryReplacementCandidate['device_journals']
  pendingOperations: RecoveryReplacementCandidate['pending_operations']
}): Promise<void> {
  const { config, candidate } = options
  if (options.deviceJournals !== 'unknown' || options.pendingOperations !== 'unknown') {
    throw new Error('Imported owner packages cannot mark full till or pending-operation coverage reconciled without independent latest-device-watermark proof.')
  }
  if (!config.setupSecret) throw new Error('The protected local setup secret is unavailable; journal coverage was not changed.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...candidate,
      device_journals: options.deviceJournals,
      pending_operations: options.pendingOperations
    }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, {
      device_journals: options.deviceJournals,
      pending_operations: options.pendingOperations,
      signature: marker.signature
    })
  })
}

/**
 * The prior package-only refresh could mark both journal fields reconciled
 * even though the immutable restore report correctly retained unknown
 * coverage. Normalize only that exact, authenticated mismatch before
 * the recovery listener starts. The report is not rewritten; a torn marker
 * replacement is retried on the next startup and never opens trading routes.
 */
export async function demoteLegacyOwnerPackageCoverage(config: ServiceConfig): Promise<boolean> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || candidate.state === 'activated') return false
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath || !config.setupSecret) throw new Error('The protected replacement-candidate marker cannot be normalized without its local signing key.')
  const reportPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'restore-report.json')
  const reportBytes = await readFile(reportPath)
  if (sha256(reportBytes) !== candidate.restore_report_sha256) throw new Error('The recovery report changed; legacy candidate coverage was not normalized.')
  const parsed: unknown = JSON.parse(reportBytes.toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The recovery report is invalid; legacy candidate coverage was not normalized.')
  const report = parsed as Record<string, unknown>
  if (report.verified !== true || report.candidate_id !== candidate.candidate_id
    || report.business_id !== candidate.business_id || report.authority_id !== candidate.authority_id
    || Number(report.authority_epoch) !== candidate.authority_epoch
    || report.device_journals !== 'unknown' || report.pending_operations !== 'unknown') return false
  if (candidate.device_journals !== 'reconciled' || candidate.pending_operations !== 'reconciled') return false

  await withCandidateMarkerWrite(markerPath, async () => {
    const stored: unknown = JSON.parse(await readFile(markerPath, 'utf8'))
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('The saved replacement marker changed before legacy coverage could be normalized.')
    const { signature: storedSignature, ...storedPayload } = stored as Record<string, unknown>
    const { signature: currentSignature, ...currentPayload } = candidate
    if (storedSignature !== currentSignature || stableJson(storedPayload) !== stableJson(currentPayload)) {
      throw new Error('The saved replacement marker changed before legacy coverage could be normalized.')
    }
    const nextPayload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...currentPayload,
      device_journals: 'unknown',
      pending_operations: 'unknown'
    }
    const marker = { ...nextPayload, signature: signRecoveryReplacementCandidate(nextPayload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, nextPayload, { signature: marker.signature })
  })
  return true
}

async function ensureCandidatePromotionEnabled(dataDir: string): Promise<void> {
  const configPath = path.join(dataDir, 'postgresql.auto.conf')
  const current = await readFile(configPath, 'utf8')
  const lines = current.split(/\r?\n/)
  const readOnly = lines.filter(line => /^\s*default_transaction_read_only\s*=/.test(line))
  if (readOnly.length !== 1 || !/^\s*default_transaction_read_only\s*=\s*on\s*(?:#.*)?$/i.test(readOnly[0])) {
    throw new Error('The staged candidate is not in its expected read-only configuration. It was not promoted.')
  }
  const updated = lines.map(line => /^\s*default_transaction_read_only\s*=/.test(line) ? 'default_transaction_read_only=off' : line).join('\n')
  const temporary = `${configPath}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(updated); await handle.sync() } finally { await handle.close() }
  await rename(temporary, configPath)
  await fsyncDirectory(path.dirname(configPath))
}

/** Establish the externally fenced, writable-but-nonoperational reconciliation
 * phase. The authority epoch is deliberately unchanged and the HTTP service
 * continues to reject all ordinary trading routes. */
export async function prepareOfflineRecoveryCandidateReconciliation(options: {
  config: ServiceConfig
  proofInput: unknown
  keyBundle: RecoveryKeyBundle
  passphrase: string
  now?: () => Date
}): Promise<{ candidate_id: string; state: 'fenced_reconciliation'; authority_epoch: number; final_primary_lsn: string; restart_required: true }> {
  const { config } = options
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['staged', 'fenced_reconciliation'].includes(candidate.state) || !config.recovery?.replacementCandidateMode) {
    throw new Error('Only an isolated staged candidate can enter fenced exact-operation reconciliation.')
  }
  const keys = unlockRecoveryKeys(options.keyBundle, options.passphrase)
  const importedBackupKey = backupKeyMaterial(keys)
  const localBackupKey = (await import('./backup.js')).loadEncryptionKey({ keyFile: config.backup.keyFile })
  if (importedBackupKey.fingerprint !== localBackupKey.fingerprint) throw new Error('The supplied owner recovery key does not match the staged candidate package.')
  const localWalKey = (await readFile(config.recovery.walKeyFile ?? '', 'utf8')).trim()
  if (localWalKey !== keys.wal_key) throw new Error('The supplied owner recovery key bundle does not match the staged WAL recovery key.')
  const verified = await verifyOfflineFenceProof(config, candidate, options.proofInput, (options.now ?? (() => new Date()))())
  const evidencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const canonicalProof = Buffer.from(stableJson(verified.proof))
  if (candidate.state === 'fenced_reconciliation') {
    if (candidate.activation_proof_sha256 !== verified.sha256 || sha256(await readFile(evidencePath)) !== verified.sha256) {
      throw new Error('A reconciliation retry must use the same externally signed host-and-storage fence proof.')
    }
  } else {
    const priorProof = await lstat(evidencePath).catch(() => null)
    if (priorProof) {
      if (priorProof.isSymbolicLink() || !priorProof.isFile() || priorProof.size > 64 * 1024 || sha256(await readFile(evidencePath)) !== verified.sha256) {
        throw new Error('A prior fence-proof file does not match the verified provider proof; candidate preparation remains blocked.')
      }
    } else {
      // The candidate marker is durable and contains this proof's digest. Make
      // the exact authorization bytes durable first so a power loss cannot
      // leave a signed marker that refers to a fence record never persisted.
      await writeDurableRecoveryProof(evidencePath, canonicalProof)
    }
    await writeCandidateMarker(config, candidate, 'fenced_reconciliation', verified.sha256, null)
  }

  const adminUrl = config.replication.adminDatabaseUrl
  if (!adminUrl) throw new Error('A protected local PostgreSQL administrative connection is required for fenced reconciliation.')
  const deadline = Date.now() + 5 * 60 * 1000
  let admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-fenced-reconciliation')
  let reachedLsn: string | null = null
  let prepared = false
  try {
    const initial = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
      current_setting('transaction_read_only') AS read_only,
      current_setting('data_directory') AS data_directory,
      current_setting('port')::int AS port,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
      (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
      CASE WHEN pg_is_in_recovery() THEN pg_last_wal_replay_lsn()::text ELSE pg_current_wal_lsn()::text END AS replay_lsn`)).rows[0]
    if (!initial || path.resolve(String(initial.data_directory)).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(initial.port) !== candidate.candidate_port || String(initial.system_identifier) !== candidate.candidate_system_identifier
      || Number(initial.authority_epoch) !== candidate.authority_epoch) {
      throw new Error('The connected PostgreSQL process or authority epoch no longer matches the staged candidate.')
    }
    if (initial.in_recovery === true) {
      if (initial.read_only !== 'on') throw new Error('The isolated candidate must remain read-only while WAL is being reconciled.')
      await admin.query('SELECT pg_wal_replay_resume()')
      while (Date.now() < deadline) {
        const row = (await admin.query('SELECT pg_last_wal_replay_lsn()::text AS replay_lsn, pg_is_in_recovery() AS in_recovery')).rows[0]
        reachedLsn = typeof row?.replay_lsn === 'string' ? row.replay_lsn : null
        if (row?.in_recovery === true && reachedLsn && promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) break
        if (row?.in_recovery !== true) throw new Error('PostgreSQL left recovery before the signed old-primary final WAL position was reached.')
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      if (!reachedLsn || !promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) {
        throw new Error('The candidate has not replayed through the signed old-primary final WAL position. Keep trading blocked and restore the missing WAL segments before continuing.')
      }
      await ensureCandidatePromotionEnabled(candidate.candidate_data_dir)
      await admin.query('SELECT pg_reload_conf()')
      const promoted = (await admin.query('SELECT pg_promote(true, 60) AS promoted')).rows[0]
      if (promoted?.promoted !== true) throw new Error('PostgreSQL did not confirm promotion of the fenced candidate.')
    } else if (initial.in_recovery === false && initial.read_only === 'off') {
      reachedLsn = typeof initial.replay_lsn === 'string' ? initial.replay_lsn : verified.proof.final_primary_lsn
      if (!promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) throw new Error('The candidate WAL position does not satisfy the signed final-primary replay barrier.')
    } else {
      throw new Error('The candidate is neither an isolated read-only restore nor an exact fenced-reconciliation retry.')
    }
    while (Date.now() < deadline) {
      const active = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
        current_setting('transaction_read_only') AS read_only,
        (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier`)).rows[0]
      if (active?.in_recovery === false && active.read_only === 'off'
        && Number(active.authority_epoch) === candidate.authority_epoch
        && String(active.system_identifier) === candidate.candidate_system_identifier) {
        prepared = true
        break
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  } finally {
    await admin.end()
  }
  if (!prepared) throw new Error('The candidate did not enter the expected fenced reconciliation state; authority epoch and operational routes remain blocked.')
  return { candidate_id: candidate.candidate_id, state: 'fenced_reconciliation', authority_epoch: candidate.authority_epoch,
    final_primary_lsn: verified.proof.final_primary_lsn, restart_required: true }
}

/** Consume a provider signature and advance the exact authority epoch only
 * after the recovered DB has been promoted from its paused read-only state.
 * The proof and local pending marker are persisted before changing PostgreSQL;
 * retrying after an uncertain response reuses that same proof ID. */
export async function activateOfflineRecoveryCandidate(options: {
  config: ServiceConfig
  pool: Pool
  proofInput: unknown
  keyBundle: RecoveryKeyBundle
  passphrase: string
  now?: () => Date
}): Promise<{ promoted: true; authority_epoch: number; candidate_id: string; replayed: boolean; restart_required: true }> {
  const { config, pool } = options
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['fenced_reconciliation', 'activation_pending'].includes(candidate.state) || !config.recovery?.replacementCandidateMode) throw new Error('Only a fenced-reconciliation or exact activation-retry candidate can be activated.')
  if (candidate.external_assets !== 'complete' && candidate.external_assets !== 'database_embedded_only') throw new Error('External-file coverage is incomplete or unknown. Reconcile every required file before activation.')
  if (candidate.device_journals !== 'reconciled' || candidate.pending_operations !== 'reconciled') throw new Error('Protected till journals and pending local operations are not reconciled. Preserve them and finish reconciliation before activation.')
  const keys = unlockRecoveryKeys(options.keyBundle, options.passphrase)
  const importedBackupKey = backupKeyMaterial(keys)
  const localBackupKey = (await import('./backup.js')).loadEncryptionKey({ keyFile: config.backup.keyFile })
  if (importedBackupKey.fingerprint !== localBackupKey.fingerprint) throw new Error('The supplied owner recovery key does not match the staged candidate package.')
  const localWalKey = (await readFile(config.recovery.walKeyFile ?? '', 'utf8')).trim()
  if (localWalKey !== keys.wal_key) throw new Error('The supplied owner recovery key bundle does not match the staged WAL recovery key.')
  const verified = await verifyOfflineFenceProof(config, candidate, options.proofInput, (options.now ?? (() => new Date()))())
  const evidencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  if (candidate.state === 'activation_pending' || candidate.state === 'fenced_reconciliation') {
    const proofInfo = await lstat(evidencePath)
    if (proofInfo.isSymbolicLink() || !proofInfo.isFile() || proofInfo.size > 64 * 1024
        || candidate.activation_proof_sha256 !== verified.sha256 || sha256(await readFile(evidencePath)) !== verified.sha256) {
      throw new Error('An activation retry must reuse the exact provider proof already recorded for this candidate.')
    }
  }
  if (candidate.state === 'fenced_reconciliation') {
    await writeCandidateMarker(config, candidate, 'activation_pending', verified.sha256, null)
  }

  const adminUrl = config.replication.adminDatabaseUrl
  if (!adminUrl) throw new Error('A protected local PostgreSQL administrative connection is required to promote this candidate.')
  let admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-offline-replacement-activation')
  let promoted = false
  try {
    const state = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
      current_setting('transaction_read_only') AS read_only,
      current_setting('data_directory') AS data_directory,
      current_setting('port')::int AS port,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
      pg_current_wal_lsn()::text AS current_lsn,
      (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch`)).rows[0]
    if (!state || path.resolve(String(state.data_directory)).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(state.port) !== candidate.candidate_port || String(state.system_identifier) !== candidate.candidate_system_identifier
      || ![candidate.authority_epoch, candidate.authority_epoch + 1].includes(Number(state.authority_epoch))
      || state.in_recovery !== false || state.read_only !== 'off'
      || !promotionFenceReplayBarrierReached(verified.proof, state.current_lsn)) {
      throw new Error('The connected PostgreSQL identity, writable state, final-WAL barrier or authority epoch no longer matches this fenced candidate.')
    }
    if (state.in_recovery === false && state.read_only === 'off' && Number(state.authority_epoch) === candidate.authority_epoch) {
      promoted = true
    } else if (state.in_recovery === false && state.read_only === 'off' && Number(state.authority_epoch) === candidate.authority_epoch + 1) {
      promoted = true
    } else {
      throw new Error('Final authority activation requires a candidate already promoted through the signed final-WAL barrier in fenced reconciliation. Use Prepare reconciliation first.')
    }
  } finally {
    await admin.end()
  }
  if (!promoted) throw new Error('The PostgreSQL candidate promotion was not confirmed.')

  const deadline = Date.now() + 60000
  let activeAdmin: ReplicationClient | null = null
  let authorityEpoch = candidate.authority_epoch
  while (Date.now() < deadline) {
    try {
      activeAdmin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-offline-replacement-activation')
      const active = (await activeAdmin.query(`SELECT pg_is_in_recovery() AS in_recovery,
        current_setting('transaction_read_only') AS read_only,
        (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier`)).rows[0]
      if (active?.in_recovery === false && active.read_only === 'off'
        && String(active.system_identifier) === candidate.candidate_system_identifier) {
        authorityEpoch = Number(active.authority_epoch)
        break
      }
      await activeAdmin.end()
      activeAdmin = null
    } catch { await activeAdmin?.end().catch(() => {}); activeAdmin = null }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await activeAdmin?.end()
  if (authorityEpoch !== candidate.authority_epoch && authorityEpoch !== candidate.authority_epoch + 1) throw new Error('Promoted PostgreSQL did not expose the expected candidate authority epoch.')

  const evidence = {
    method: 'offline_candidate_restore',
    provider_signature_verified: 'true',
    candidate_id: candidate.candidate_id,
    candidate_instance_id: candidate.candidate_instance_id,
    candidate_system_identifier: candidate.candidate_system_identifier,
    candidate_readonly_identity_verified: true,
    restore_verified: true,
    external_assets: candidate.external_assets,
    device_journals: candidate.device_journals,
    pending_operations: candidate.pending_operations,
    inventory_sha256: candidate.inventory_sha256,
    restore_report_sha256: candidate.restore_report_sha256,
    provider_proof_sha256: verified.sha256,
    old_primary_fence_proof: verified.proof
  }
  const promotedResult = await callFunction<Record<string, unknown>>(pool, 'bar_local.service_failover_promote_offline_candidate', [
    { value: candidate.candidate_id, cast: 'uuid' },
    { value: candidate.candidate_instance_id },
    { value: candidate.candidate_system_identifier },
    { value: candidate.authority_epoch, cast: 'bigint' },
    { value: evidence, cast: 'jsonb' }
  ])
  if (!promotedResult || promotedResult.promoted !== true || Number(promotedResult.authority_epoch) !== candidate.authority_epoch + 1) {
    throw new Error('The proof-consuming local authority epoch transition did not confirm. The service remains in isolated recovery mode.')
  }
  await writeActivatedCandidateMarker(config, candidate, verified.sha256, new Date().toISOString())
  return { promoted: true, authority_epoch: candidate.authority_epoch + 1, candidate_id: candidate.candidate_id, replayed: promotedResult.replayed === true, restart_required: true }
}
