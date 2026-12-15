import { createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { ServiceConfig } from '../config.js'
import type { Pool, PoolClient } from '../pg.js'
import type { CloudRecoveryPackageProvider } from '../admin.js'
import { listDeviceCheckpoints } from './deviceRecoveryCheckpoint.js'
import type { CheckpointSession } from './deviceRecoveryCheckpoint.js'
import { buildCloudRecoveryPackageFromLocalArtifacts, readCloudRecoveryPackage } from './cloudRecoveryTransfer.js'
import type { CloudRecoveryPackageBuildResultV1 } from './cloudRecoveryTransfer.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import { inspectCloudRecoveryDatabaseFileInventoryV1, validateCloudRecoveryDatabaseFileInventoryV1 } from './cloudRecoveryAssetInventory.js'
import type { CloudRecoveryDatabaseFileInventoryV1 } from './cloudRecoveryAssetInventory.js'
import { loadEncryptionKey } from './backup.js'
import { createRecoveryBase, recoveryRoot } from './recovery.js'
import type { RecoveryManifest } from './recoveryManifest.js'
import { verifyRecoveryManifest } from './recoveryManifest.js'
import { readWalArchiveKey, verifyWalArchiveFile } from './walArchive.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/
const CHECKPOINT_RECIPIENT_INFO = 'bar-local-recovery-journal-recipient-x25519-v1'
const CHECKPOINT_CONTENT_INFO = 'bar-local-recovery-checkpoint-aes-256-gcm-v1'
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const MAX_REGISTERED_TILLS = 10_000
const MAX_TOTAL_JOURNAL_FRAMES = 100_000
const MAX_PENDING_OPERATIONS = 50_000
const MAX_PENDING_ARTIFACT_BYTES = 64 * 1024 * 1024
const MAX_DEVICE_ARTIFACT_BYTES = 64 * 1024 * 1024
const MAX_ARCHIVE_SEGMENTS = 65_536
const MIN_WAL_SEGMENT_BYTES = 1024 * 1024
const MAX_WAL_SEGMENT_BYTES = 1024 * 1024 * 1024
const ARCHIVE_WAIT_MS = 120_000
const ARCHIVE_POLL_MS = 500
const { Client } = pg

export type CloudRecoveryCollectionGroupV1 = 'scope' | 'base' | 'wal' | 'asset_inventory' | 'device_journals' | 'pending_operations' | 'primary_lease'

export interface CloudRecoveryCollectionBlockerV1 {
  readonly code: string
  readonly group: CloudRecoveryCollectionGroupV1
  readonly message: string
}

export class CloudRecoveryCollectionErrorV1 extends Error {
  readonly code = 'CLOUD_RECOVERY_COLLECTION_BLOCKED'
  readonly blockers: readonly CloudRecoveryCollectionBlockerV1[]

  constructor(blockers: readonly CloudRecoveryCollectionBlockerV1[]) {
    super(blockers.map(blocker => `${blocker.code}: ${blocker.message}`).join('; '))
    this.name = 'CloudRecoveryCollectionErrorV1'
    this.blockers = Object.freeze([...blockers])
  }
}

export interface CloudRecoveryTillWatermarkV1 {
  readonly challenge_id: string
  readonly device_id: string
  readonly outlet_id: string
  readonly package_id: string
  readonly last_sequence: number
  readonly row_count: number
  readonly journal_sha256: string
  readonly device_signature_verified: true
  readonly proof_sha256: string
}

interface CloudRecoveryTillFreshnessBaseV1 {
  readonly status: 'verified'
  readonly scope: CloudRecoveryScopeV1
  readonly verified_at: string
}

/**
 * Till coverage evidence. `live_till_watermark` proves the current journal tail
 * equals the stored checkpoint; `fresh_signed_checkpoint` (owner-approved
 * 2026-12-07) only proves every till's last signed checkpoint is fresh and
 * server-acknowledged, and must state that limitation.
 */
export type CloudRecoveryTillFreshnessEvidenceV1 =
  | (CloudRecoveryTillFreshnessBaseV1 & {
      readonly basis: 'live_till_watermark'
      readonly watermarks: readonly CloudRecoveryTillWatermarkV1[]
    })
  | (CloudRecoveryTillFreshnessBaseV1 & {
      readonly basis: 'fresh_signed_checkpoint'
      readonly limitation: string
    })

export interface CloudRecoveryCollectorOptionsV1 {
  readonly config: ServiceConfig
  readonly pool: Pool
  /** This must read the authoritative local Bar identity, not renderer/bootstrap input. */
  readonly readScope: () => Promise<CloudRecoveryScopeV1>
  /** A live owner-authorized local checkpoint-list session; cloud credentials are not accepted here. */
  readonly getCheckpointSession?: (scope: CloudRecoveryScopeV1) => Promise<CheckpointSession | null>
  /** Must verify that every till's current signed journal watermark still equals its latest stored checkpoint. */
  readonly verifyCurrentTillWatermarks?: (scope: CloudRecoveryScopeV1, inventory: unknown) => Promise<CloudRecoveryTillFreshnessEvidenceV1>
  /** Must assert the exclusive current-primary lease without changing authority. */
  readonly assertPrimaryLease?: (scope: CloudRecoveryScopeV1) => Promise<void>
  /** Maximum age accepted for both the durable acknowledgement and live till proof. */
  readonly maxTillCheckpointAgeMs?: number
  readonly archiveWaitMs?: number
  readonly now?: () => Date
}

interface CheckpointDeviceV1 {
  readonly device_id: string
  readonly outlet_id: string
  readonly status: 'active' | 'revoked'
  readonly journal_key_fingerprint: string | null
  readonly checkpoint: {
    readonly package_id: string
    readonly sequence: { readonly first: number; readonly last: number; readonly row_count: number; readonly log_sha256: string }
    readonly exported_at: string
    readonly ciphertext_sha256: string
    readonly acknowledged_at: string
    readonly envelope: Record<string, unknown>
  } | null
}

interface JournalFrameV1 {
  readonly sequence: number
  readonly operation_id: string
  readonly revision: number
  readonly record: Record<string, unknown>
}

interface OperationEvidenceV1 {
  readonly operation_id: string
  readonly source_device_id: string
  readonly source_sequence: number
  readonly revision: number
  readonly state: string
  readonly actor_staff_id: string
  readonly command: string
  readonly payload_hash: string
  readonly envelope: Record<string, unknown>
  readonly ledger: Record<string, unknown> | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function blocker(code: string, group: CloudRecoveryCollectionGroupV1, message: string): CloudRecoveryCollectionErrorV1 {
  return new CloudRecoveryCollectionErrorV1([{ code, group, message }])
}

function sameScope(left: CloudRecoveryScopeV1, right: CloudRecoveryScopeV1): boolean {
  return left.business_id === right.business_id && left.authority_id === right.authority_id
    && left.authority_epoch === right.authority_epoch
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return NaN
  return Date.parse(value)
}

async function ensurePrivateDirectory(directory: string): Promise<string> {
  const resolved = path.resolve(directory)
  await mkdir(resolved, { recursive: true, mode: 0o700 })
  const info = await lstat(resolved)
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(resolved)).toLowerCase() !== resolved.toLowerCase()) {
    throw blocker('collector_directory_not_private', 'base', 'The recovery collector directory is linked or does not resolve to its own protected folder.')
  }
  return resolved
}

async function acquireCollectorLock(root: string, scope: CloudRecoveryScopeV1): Promise<() => Promise<void>> {
  const file = path.join(root, `collector-${scope.business_id}-${scope.authority_id}-${scope.authority_epoch}.lock`)
  let handle
  const identity = canonicalJson({ version: 1, pid: process.pid, created_at: new Date().toISOString(), token: randomUUID(), scope })
  try {
    handle = await open(file, 'wx', 0o600)
    await handle.writeFile(`${identity}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle?.close().catch(() => undefined)
    const code = isRecord(error) ? error.code : null
    if (code === 'EEXIST') throw blocker('collector_already_running', 'base', 'Another package capture is active or left an unverified collector lock. Preserve the lock and resolve the active capture before retrying.')
    throw blocker('collector_lock_unavailable', 'base', 'The local package-capture lock could not be created durably.')
  }
  return async () => {
    await handle?.close()
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink() || (await realpath(file)).toLowerCase() !== file.toLowerCase()) return
      const saved = await readFile(file, 'utf8')
      if (saved !== `${identity}\n`) return
      await rm(file)
    } catch { /* Preserve an uncertain lock; never remove a replacement lock. */ }
  }
}

async function assertCurrentScope(pool: Pool, expected: CloudRecoveryScopeV1): Promise<void> {
  const result = await pool.query<Record<string, unknown>>(`SELECT business_id::text AS business_id,
      authority_id::text AS authority_id, authority_epoch::bigint::text AS authority_epoch
    FROM bar_local.authority WHERE singleton`)
  const row = result.rows[0]
  if (result.rows.length !== 1 || row?.business_id !== expected.business_id
    || row.authority_id !== expected.authority_id || Number(row.authority_epoch) !== expected.authority_epoch) {
    throw blocker('active_bar_scope_changed', 'scope', 'The local Bar or authority epoch changed during package capture.')
  }
}

function canonicalBase64(value: unknown, bytes?: number): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('The signed till checkpoint has an invalid base64 field.')
  const decoded = Buffer.from(value, 'base64')
  if (!decoded.length || decoded.toString('base64') !== value || (bytes !== undefined && decoded.length !== bytes)) {
    throw new Error('The signed till checkpoint has an invalid base64 length or encoding.')
  }
  return decoded
}

function decryptCheckpointFrames(envelope: Record<string, unknown>, scope: CloudRecoveryScopeV1, backupMaterial: Buffer): JournalFrameV1[] {
  const rawScope = envelope.scope
  const sequence = envelope.sequence
  const encryption = envelope.encryption
  if (envelope.format !== 'bar-local-recovery-checkpoint-v1' || envelope.version !== 1
    || !isRecord(rawScope) || rawScope.business_id !== scope.business_id || rawScope.authority_id !== scope.authority_id
    || Number(rawScope.authority_epoch) !== scope.authority_epoch || !isRecord(sequence) || !isRecord(encryption)
    || encryption.algorithm !== 'X25519-HKDF-SHA256-AES-256-GCM'
    || !Number.isSafeInteger(sequence.row_count) || Number(sequence.row_count) < 0 || Number(sequence.row_count) > 20_000
    || !SHA256.test(String(sequence.log_sha256 ?? '')) || !UUID.test(String(envelope.package_id ?? ''))
    || typeof envelope.exported_at !== 'string' || typeof envelope.key_fingerprint !== 'string') {
    throw new Error('The latest till checkpoint has an unsupported or differently scoped envelope.')
  }
  const ciphertext = canonicalBase64(envelope.ciphertext_b64)
  const claimedCipherHash = String(envelope.ciphertext_sha256 ?? '')
  if (!SHA256.test(claimedCipherHash) || createHash('sha256').update(ciphertext).digest('hex') !== claimedCipherHash) {
    throw new Error('The till checkpoint ciphertext digest does not match its signed envelope.')
  }
  const exportedAt = timestamp(envelope.exported_at)
  if (!Number.isFinite(exportedAt) || new Date(exportedAt).toISOString() !== envelope.exported_at) {
    throw new Error('The till checkpoint timestamp is malformed.')
  }
  const unsignedAad: Record<string, unknown> = { ...envelope }
  delete unsignedAad.signature_b64
  delete unsignedAad.ciphertext_b64
  delete unsignedAad.ciphertext_sha256
  const aadEncryption = { ...encryption }
  delete (aadEncryption as Record<string, unknown>).tag_b64
  unsignedAad.encryption = aadEncryption
  const scopeSalt = createHash('sha256').update(canonicalJson({
    format: 'bar-local-recovery-checkpoint-scope-v1', business_id: scope.business_id,
    authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
  }), 'utf8').digest()
  const seed = Buffer.from(hkdfSync('sha256', backupMaterial, scopeSalt, Buffer.from(CHECKPOINT_RECIPIENT_INFO, 'utf8'), 32))
  let shared: Buffer | null = null
  let contentKey: Buffer | null = null
  let plaintext: Buffer | null = null
  try {
    const privateKey = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
    const ephemeralRaw = canonicalBase64(encryption.ephemeral_public_key_b64, 32)
    const ephemeralPublic = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, ephemeralRaw]), format: 'der', type: 'spki' })
    shared = diffieHellman({ privateKey, publicKey: ephemeralPublic })
    contentKey = Buffer.from(hkdfSync('sha256', shared, scopeSalt, Buffer.from(CHECKPOINT_CONTENT_INFO, 'utf8'), 32))
    const nonce = canonicalBase64(encryption.nonce_b64, 12)
    const tag = canonicalBase64(encryption.tag_b64, 16)
    const decipher = createDecipheriv('aes-256-gcm', contentKey, nonce)
    decipher.setAAD(Buffer.from(canonicalJson(unsignedAad), 'utf8'))
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    if (createHash('sha256').update(plaintext).digest('hex') !== sequence.log_sha256) {
      throw new Error('The decrypted till journal does not match its signed sequence digest.')
    }
    const decoded: unknown = JSON.parse(plaintext.toString('utf8'))
    if (!isRecord(decoded) || !Array.isArray(decoded.frames) || decoded.frames.length !== Number(sequence.row_count)
      || Number(sequence.first) !== (decoded.frames.length ? 1 : 0) || Number(sequence.last) !== decoded.frames.length) {
      throw new Error('The decrypted till journal is incomplete or its sequence does not match the signed checkpoint.')
    }
    const revisions = new Map<string, number>()
    const frames: JournalFrameV1[] = []
    for (let index = 0; index < decoded.frames.length; index += 1) {
      const raw = decoded.frames[index]
      if (!isRecord(raw) || !isRecord(raw.record) || !UUID.test(String(raw.operation_id ?? ''))
        || raw.sequence !== index + 1 || !Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1
        || raw.record.operation_id !== raw.operation_id || raw.record.revision !== raw.revision
        || !['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal', 'cancelled'].includes(String(raw.record.state))) {
        throw new Error('A till journal frame has an invalid operation identity, revision or terminal state.')
      }
      const operationId = String(raw.operation_id)
      const expectedRevision = (revisions.get(operationId) ?? 0) + 1
      if (Number(raw.revision) !== expectedRevision) throw new Error('A till journal operation revision sequence is incomplete.')
      revisions.set(operationId, expectedRevision)
      const record = raw.record
      const payloadHash = record.payload_hash
      const actorStaffId = record.actor_staff_id
      const command = record.command
      const operationEnvelope = record.envelope
      if (!SHA256.test(String(payloadHash ?? '')) || !UUID.test(String(actorStaffId ?? ''))
        || typeof command !== 'string' || command.length < 1 || !isRecord(operationEnvelope)
        || record.authority_id !== scope.authority_id || Number(record.authority_epoch) !== scope.authority_epoch
        || record.business_id !== scope.business_id || record.outlet_id !== operationEnvelope.outlet_id
        || record.device_id !== operationEnvelope.device_id || record.command !== operationEnvelope.command
        || operationEnvelope.operation_id !== operationId || operationEnvelope.command !== command
        || operationEnvelope.business_id !== scope.business_id || operationEnvelope.authority_id !== scope.authority_id
        || Number(operationEnvelope.authority_epoch) !== scope.authority_epoch
        || !UUID.test(String(operationEnvelope.outlet_id ?? '')) || !UUID.test(String(operationEnvelope.device_id ?? ''))
        || !isRecord(operationEnvelope.payload) || !isRecord(operationEnvelope.expected_versions)
        || !Array.isArray(operationEnvelope.dependencies)) {
        throw new Error('A till operation frame is missing its original signed scope, actor or command envelope.')
      }
      frames.push({ sequence: Number(raw.sequence), operation_id: operationId, revision: expectedRevision, record })
    }
    return frames
  } catch (error) {
    throw blocker('till_checkpoint_decryption_or_frame_validation_failed', 'device_journals', error instanceof Error ? error.message : 'The signed till checkpoint could not be decrypted and verified.')
  } finally {
    ciphertext.fill(0)
    scopeSalt.fill(0)
    seed.fill(0)
    shared?.fill(0)
    contentKey?.fill(0)
    plaintext?.fill(0)
  }
}

function validateCheckpointInventory(value: unknown, scope: CloudRecoveryScopeV1): CheckpointDeviceV1[] {
  if (!isRecord(value) || !Array.isArray(value.devices) || value.expected_device_count !== value.devices.length
    || !Number.isSafeInteger(value.expected_device_count) || Number(value.expected_device_count) < 0
    || Number(value.expected_device_count) > MAX_REGISTERED_TILLS || !isRecord(value.scope)
    || value.scope.business_id !== scope.business_id || value.scope.authority_id !== scope.authority_id
    || Number(value.scope.authority_epoch) !== scope.authority_epoch) {
    throw blocker('till_checkpoint_inventory_incomplete', 'device_journals', 'The authenticated checkpoint inventory is missing, incomplete, over its supported limit or belongs to another Bar authority.')
  }
  const seen = new Set<string>()
  const devices: CheckpointDeviceV1[] = []
  for (const raw of value.devices) {
    if (!isRecord(raw) || !UUID.test(String(raw.device_id ?? '')) || !UUID.test(String(raw.outlet_id ?? ''))
      || !['active', 'revoked'].includes(String(raw.status)) || seen.has(String(raw.device_id))) {
      throw blocker('till_checkpoint_registry_invalid', 'device_journals', 'The registered till inventory contains an invalid or duplicate device record.')
    }
    seen.add(String(raw.device_id))
    if (raw.journal_key_fingerprint !== null && !SHA256.test(String(raw.journal_key_fingerprint))) {
      throw blocker('till_checkpoint_key_fingerprint_invalid', 'device_journals', 'A registered till has a malformed signing-key fingerprint.')
    }
    let checkpoint: CheckpointDeviceV1['checkpoint'] = null
    if (raw.checkpoint !== null) {
      if (!isRecord(raw.checkpoint) || !isRecord(raw.checkpoint.sequence) || !isRecord(raw.checkpoint.envelope)
        || !UUID.test(String(raw.checkpoint.package_id ?? '')) || !SHA256.test(String(raw.checkpoint.ciphertext_sha256 ?? ''))
        || typeof raw.checkpoint.exported_at !== 'string' || typeof raw.checkpoint.acknowledged_at !== 'string') {
        throw blocker('till_checkpoint_record_invalid', 'device_journals', 'A stored till checkpoint has a malformed package, watermark or timestamp.')
      }
      checkpoint = raw.checkpoint as unknown as NonNullable<CheckpointDeviceV1['checkpoint']>
    }
    devices.push({ device_id: String(raw.device_id), outlet_id: String(raw.outlet_id), status: raw.status as 'active' | 'revoked',
      journal_key_fingerprint: raw.journal_key_fingerprint as string | null, checkpoint })
  }
  return devices
}

function verifyTillFreshnessEvidence(
  value: CloudRecoveryTillFreshnessEvidenceV1,
  scope: CloudRecoveryScopeV1,
  devices: readonly CheckpointDeviceV1[],
  maxAgeMs: number,
  nowMs: number
): void {
  if (!value || value.status !== 'verified' || !sameScope(value.scope, scope)
    || !Number.isFinite(timestamp(value.verified_at)) || timestamp(value.verified_at) > nowMs
    || nowMs - timestamp(value.verified_at) > maxAgeMs) {
    throw blocker('till_current_watermark_unverified', 'device_journals', 'Current till coverage evidence is unavailable or stale.')
  }
  if (value.basis === 'fresh_signed_checkpoint') {
    if (typeof value.limitation !== 'string' || value.limitation.length < 1 || value.limitation.length > 500) {
      throw blocker('till_checkpoint_limitation_missing', 'device_journals', 'Checkpoint-based till coverage must state its limitation.')
    }
    for (const device of devices) {
      const checkpoint = device.checkpoint
      const ackAt = timestamp(checkpoint?.acknowledged_at)
      const exportedAt = timestamp(checkpoint?.exported_at)
      if (!checkpoint || !Number.isFinite(ackAt) || ackAt > nowMs || nowMs - ackAt > maxAgeMs
        || !Number.isFinite(exportedAt) || exportedAt > nowMs || nowMs - exportedAt > maxAgeMs) {
        throw blocker('till_checkpoint_not_current', 'device_journals', `Till ${device.device_id} has no fresh signed checkpoint; coverage is limited to the last checkpoint.`)
      }
    }
    return
  }
  if (value.basis !== 'live_till_watermark' || !Array.isArray(value.watermarks)
    || value.watermarks.length !== devices.length) {
    throw blocker('till_current_watermark_unverified', 'device_journals', 'A current signed watermark proof for every registered till is unavailable or stale.')
  }
  const proofs = new Map<string, CloudRecoveryTillWatermarkV1>()
  for (const proof of value.watermarks) {
    if (!isRecord(proof) || !UUID.test(String(proof.device_id ?? '')) || !UUID.test(String(proof.outlet_id ?? ''))
      || !UUID.test(String(proof.package_id ?? '')) || !UUID.test(String(proof.challenge_id ?? ''))
      || proof.device_signature_verified !== true || !SHA256.test(String(proof.proof_sha256 ?? ''))
      || !Number.isSafeInteger(proof.last_sequence)
      || !Number.isSafeInteger(proof.row_count) || !SHA256.test(String(proof.journal_sha256 ?? ''))
      || proofs.has(String(proof.device_id))) {
      throw blocker('till_current_watermark_proof_invalid', 'device_journals', 'A live till watermark proof is malformed or duplicated.')
    }
    proofs.set(String(proof.device_id), proof as unknown as CloudRecoveryTillWatermarkV1)
  }
  for (const device of devices) {
    const checkpoint = device.checkpoint
    const proof = proofs.get(device.device_id)
    const ackAt = timestamp(checkpoint?.acknowledged_at)
    if (!checkpoint || !proof || proof.outlet_id !== device.outlet_id
      || proof.package_id !== checkpoint.package_id || proof.last_sequence !== checkpoint.sequence.last
      || proof.row_count !== checkpoint.sequence.row_count || proof.journal_sha256 !== checkpoint.sequence.log_sha256
      || !Number.isFinite(ackAt) || ackAt > nowMs || nowMs - ackAt > maxAgeMs) {
      throw blocker('till_checkpoint_not_current', 'device_journals', `Till ${device.device_id} has no fresh server-acknowledged checkpoint matching its current signed journal watermark.`)
    }
  }
}

function parseLsn(value: string): bigint | null {
  const match = /^([0-9A-F]+)\/([0-9A-F]+)$/i.exec(value)
  if (!match) return null
  const high = BigInt(`0x${match[1]}`)
  const low = BigInt(`0x${match[2]}`)
  if (high > 0xffffffffn || low > 0xffffffffn) return null
  return (high << 32n) | low
}

function formatLsn(value: bigint): string {
  return `${(value >> 32n).toString(16).toUpperCase()}/${(value & 0xffffffffn).toString(16).toUpperCase()}`
}

function walNameForLsn(lsn: bigint, timeline: number, segmentBytes: number): string {
  const segment = lsn / BigInt(segmentBytes)
  const segmentsPerLog = 0x1_0000_0000n / BigInt(segmentBytes)
  const log = segment / segmentsPerLog
  const segmentInLog = segment % segmentsPerLog
  if (timeline < 1 || timeline > 0xffffffff || log > 0xffffffffn) throw blocker('wal_segment_name_out_of_range', 'wal', 'The captured WAL position is outside the supported PostgreSQL segment-name range.')
  return timeline.toString(16).toUpperCase().padStart(8, '0')
    + log.toString(16).toUpperCase().padStart(8, '0')
    + segmentInLog.toString(16).toUpperCase().padStart(8, '0')
}

function walSegmentsForRange(startLsn: string, endLsn: string, timeline: number, segmentBytes: number): Array<{ segment_name: string; start_lsn: string; end_lsn: string }> {
  const start = parseLsn(startLsn)
  const end = parseLsn(endLsn)
  if (start === null || end === null || end < start || !Number.isSafeInteger(segmentBytes)
    || segmentBytes < MIN_WAL_SEGMENT_BYTES || segmentBytes > MAX_WAL_SEGMENT_BYTES
    || (segmentBytes & (segmentBytes - 1)) !== 0) {
    throw blocker('wal_range_or_segment_size_invalid', 'wal', 'The physical-base or observed WAL range is invalid or uses an unsupported segment size.')
  }
  const firstSegment = start / BigInt(segmentBytes)
  const segmentEndExclusive = (end + BigInt(segmentBytes) - 1n) / BigInt(segmentBytes)
  const segmentCount = segmentEndExclusive - firstSegment
  if (segmentCount < 1n || segmentCount > BigInt(MAX_ARCHIVE_SEGMENTS)) {
    throw blocker('wal_chain_exceeds_supported_limit', 'wal', 'The required encrypted WAL chain is empty or exceeds the supported segment limit; create a newer verified physical base first.')
  }
  const output: Array<{ segment_name: string; start_lsn: string; end_lsn: string }> = []
  for (let index = firstSegment; index < segmentEndExclusive; index += 1n) {
    const start = index * BigInt(segmentBytes)
    const end = start + BigInt(segmentBytes)
    output.push({ segment_name: walNameForLsn(start, timeline, segmentBytes), start_lsn: formatLsn(start), end_lsn: formatLsn(end) })
  }
  return output
}

async function snapshotWalCutoff(config: ServiceConfig, base: RecoveryManifest): Promise<{
  readonly databaseWalFlushLsn: string
  readonly observedAt: string
  readonly walSegmentSizeBytes: number
  readonly timeline: number
}> {
  const recovery = config.recovery
  const adminDatabaseUrl = config.replication.adminDatabaseUrl
  if (!recovery?.enabled || !recovery.walDir || !recovery.walKeyFile || !adminDatabaseUrl || !config.replication.pgDataDir) {
    throw blocker('protected_wal_capture_not_configured', 'wal', 'The protected PostgreSQL recovery connection, encrypted WAL directory and WAL key are not all configured.')
  }
  const client = new Client({ connectionString: adminDatabaseUrl, connectionTimeoutMillis: 30_000,
    statement_timeout: 60_000, application_name: 'bar-local-cloud-recovery-collector' })
  try {
    await client.connect()
    const status = (await client.query(`SELECT current_setting('data_directory') AS data_directory,
        current_setting('port')::int AS port, current_setting('server_version_num')::int AS version_num,
        current_setting('archive_mode') AS archive_mode, current_setting('archive_command') AS archive_command,
        pg_is_in_recovery() AS in_recovery, (pg_control_system()).system_identifier::text AS system_identifier,
        (pg_control_checkpoint()).timeline_id::int AS timeline_id,
        pg_size_bytes(current_setting('wal_segment_size'))::bigint::text AS wal_segment_bytes`)).rows[0] as Record<string, unknown> | undefined
    if (!status || path.resolve(String(status.data_directory)).toLowerCase() !== path.resolve(config.replication.pgDataDir).toLowerCase()
      || Number(status.port) !== config.db.port || Math.floor(Number(status.version_num) / 10_000) !== 17
      || status.archive_mode !== 'on' || !String(status.archive_command).includes('wal-archive.mjs')
      || status.in_recovery !== false || String(status.system_identifier) !== base.system_identifier
      || Number(status.timeline_id) !== base.timeline) {
      throw blocker('wal_primary_or_cluster_identity_mismatch', 'wal', 'The protected recovery connection does not match the active PostgreSQL 17 primary, physical base cluster and timeline.')
    }
    const segmentBytes = Number(status.wal_segment_bytes)
    if (!Number.isSafeInteger(segmentBytes) || segmentBytes < MIN_WAL_SEGMENT_BYTES || segmentBytes > MAX_WAL_SEGMENT_BYTES
      || (segmentBytes & (segmentBytes - 1)) !== 0) {
      throw blocker('wal_segment_size_unavailable', 'wal', 'PostgreSQL returned an invalid WAL segment size.')
    }
    // The caller holds authority_counter FOR UPDATE across this cutoff, so
    // business mutations are serialized before the returned flushed LSN.
    const point = (await client.query(`SELECT pg_current_wal_flush_lsn()::text AS flush_lsn,
        clock_timestamp() AS captured_at`)).rows[0] as Record<string, unknown> | undefined
    const flushLsn = String(point?.flush_lsn ?? '')
    const flushValue = parseLsn(flushLsn)
    const capturedAt = point?.captured_at instanceof Date ? point.captured_at.toISOString() : String(point?.captured_at ?? '')
    if (flushValue === null || !Number.isFinite(timestamp(capturedAt))) {
      throw blocker('wal_safe_flush_position_unavailable', 'wal', 'PostgreSQL did not return a valid durable flush LSN and UTC observation time.')
    }
    const switched = (await client.query('SELECT pg_switch_wal()::text AS switched_at')).rows[0] as Record<string, unknown> | undefined
    const switchLsn = switched?.switched_at == null ? null : parseLsn(String(switched.switched_at))
    if (switchLsn !== null && switchLsn < flushValue) {
      throw blocker('wal_switch_precedes_flush_position', 'wal', 'The WAL segment rotation did not reach the captured durable flush position.')
    }
    const offset = flushValue % BigInt(segmentBytes)
    if (switchLsn === null && offset !== 0n) {
      throw blocker('wal_segment_rotation_unconfirmed', 'wal', 'PostgreSQL did not confirm rotation of the WAL segment containing the captured flush position.')
    }
    return Object.freeze({ databaseWalFlushLsn: flushLsn, observedAt: capturedAt,
      walSegmentSizeBytes: segmentBytes, timeline: Number(status.timeline_id) })
  } catch (error) {
    if (error instanceof CloudRecoveryCollectionErrorV1) throw error
    throw blocker('wal_capture_failed', 'wal', 'The protected PostgreSQL WAL cutoff could not be captured safely.')
  } finally { await client.end().catch(() => undefined) }
}

async function waitForVerifiedWalChain(options: {
  config: ServiceConfig
  base: RecoveryManifest
  cutoff: string
  timeline: number
  segmentBytes: number
  key: Buffer
  timeoutMs: number
}): Promise<readonly { segment_name: string; start_lsn: string; end_lsn: string }[]> {
  const expected = walSegmentsForRange(options.base.start_lsn, options.cutoff, options.timeline, options.segmentBytes)
  if (parseLsn(options.cutoff)! < parseLsn(options.base.end_lsn)!) {
    throw blocker('wal_cutoff_precedes_physical_base', 'wal', 'The safe WAL cutoff precedes the physical base backup’s required WAL end position.')
  }
  const deadline = Date.now() + options.timeoutMs
  while (true) {
    const missing: string[] = []
    for (const segment of expected) {
      const archivePath = path.resolve(options.config.recovery!.walDir, `${segment.segment_name}.wal.gcm`)
      const info = await lstat(archivePath).catch(() => null)
      if (!info || !info.isFile() || info.isSymbolicLink()
        || (await realpath(archivePath).catch(() => '')).toLowerCase() !== archivePath.toLowerCase()) {
        missing.push(segment.segment_name)
      }
    }
    if (!missing.length) break
    if (Date.now() >= deadline) {
      throw blocker('wal_archive_chain_incomplete', 'wal', `Encrypted WAL archive is missing ${missing.length} required segment(s), including ${missing.slice(0, 3).join(', ')}. Preserve the current recovery point and retry after archiving catches up.`)
    }
    await new Promise(resolve => setTimeout(resolve, ARCHIVE_POLL_MS))
  }
  for (const segment of expected) {
    try { await verifyWalArchiveFile(segment.segment_name, options.config.recovery!.walDir, options.key) }
    catch {
      throw blocker('wal_archive_integrity_failed', 'wal', `Encrypted WAL segment ${segment.segment_name} failed authentication. No recovery package was created.`)
    }
  }
  return Object.freeze(expected)
}

async function readBase(config: ServiceConfig, id: string, backupKey: ReturnType<typeof loadEncryptionKey>): Promise<{ root: string; manifest: RecoveryManifest }> {
  const root = path.resolve(recoveryRoot(config))
  const baseRoot = path.join(root, id)
  const rootInfo = await lstat(root).catch(() => null)
  const baseInfo = await lstat(baseRoot).catch(() => null)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink() || !baseInfo?.isDirectory() || baseInfo.isSymbolicLink()
    || (await realpath(baseRoot)).toLowerCase() !== baseRoot.toLowerCase()) {
    throw blocker('physical_base_not_regular', 'base', 'The physical base package is missing, linked or outside the protected recovery directory.')
  }
  let manifest: RecoveryManifest
  try { manifest = JSON.parse(await readFile(path.join(baseRoot, 'manifest.json'), 'utf8')) as RecoveryManifest; verifyRecoveryManifest(manifest, backupKey) }
  catch { throw blocker('physical_base_manifest_invalid', 'base', 'The physical base manifest failed its protected authentication check.') }
  if (manifest.id !== id || manifest.database !== config.db.database || manifest.postgres_major !== '17') {
    throw blocker('physical_base_identity_mismatch', 'base', 'The physical base does not belong to this Bar PostgreSQL 17 database.')
  }
  return { root: baseRoot, manifest }
}

async function queryPendingOperationEvidence(client: PoolClient, scope: CloudRecoveryScopeV1, devices: readonly CheckpointDeviceV1[], backupKey: Buffer, artifactRoot: string): Promise<{
  readonly deviceJournals: { coverage: 'complete' | 'verified_empty'; root: string; files: readonly { relative_path: string }[] }
  readonly pendingOperations: { coverage: 'complete' | 'verified_empty'; root: string; files: readonly { relative_path: string }[] }
}> {
  let totalFrames = 0
  let totalDeviceBytes = 0
  const journalFiles: Array<{ relative_path: string }> = []
  const latestByOperation = new Map<string, { device: CheckpointDeviceV1; frame: JournalFrameV1 }>()
  for (const device of devices) {
    const checkpoint = device.checkpoint
    if (!checkpoint) throw blocker('till_checkpoint_missing', 'device_journals', `Registered till ${device.device_id} has no server-acknowledged encrypted journal checkpoint.`)
    const frames = decryptCheckpointFrames(checkpoint.envelope, scope, backupKey)
    if (frames.some(frame => frame.record.outlet_id !== device.outlet_id || frame.record.device_id !== device.device_id)) {
      throw blocker('till_checkpoint_device_scope_mismatch', 'device_journals', `Till ${device.device_id} has journal frames for a different outlet or paired device.`)
    }
    if (frames.length !== checkpoint.sequence.row_count || frames.length > 20_000) {
      throw blocker('till_checkpoint_frame_count_mismatch', 'device_journals', `Till ${device.device_id} checkpoint frame count differs from its signed watermark.`)
    }
    totalFrames += frames.length
    if (totalFrames > MAX_TOTAL_JOURNAL_FRAMES) throw blocker('till_journal_inventory_limit', 'device_journals', 'The combined till journal inventory exceeds the supported collection limit.')
    const relative = `devices/${device.device_id}/checkpoint-${checkpoint.package_id}.json`
    const checkpointArtifact = {
      format: 'bar-local-cloud-device-checkpoint-v1', version: 1, scope,
      device_id: device.device_id, outlet_id: device.outlet_id, status: device.status,
      journal_key_fingerprint: device.journal_key_fingerprint,
      package_id: checkpoint.package_id, acknowledged_at: checkpoint.acknowledged_at,
      sequence: checkpoint.sequence, envelope: checkpoint.envelope
    }
    totalDeviceBytes += Buffer.byteLength(canonicalJson(checkpointArtifact), 'utf8')
    if (totalDeviceBytes > MAX_DEVICE_ARTIFACT_BYTES) throw blocker('device_checkpoint_artifact_limit', 'device_journals', 'The combined encrypted till checkpoint artifacts exceed the supported package limit.')
    await writePrivateJson(artifactRoot, relative, checkpointArtifact)
    journalFiles.push({ relative_path: relative })
    for (const frame of frames) {
      const previous = latestByOperation.get(frame.operation_id)
      if (previous && previous.device.device_id !== device.device_id) {
        throw blocker('till_operation_id_reused_across_devices', 'pending_operations', `Operation ${frame.operation_id} appears in more than one registered till journal.`)
      }
      if (!previous || previous.frame.revision < frame.revision) latestByOperation.set(frame.operation_id, { device, frame })
      else if (previous.frame.revision === frame.revision) throw blocker('till_operation_revision_duplicate', 'pending_operations', `Operation ${frame.operation_id} appears twice at the same till revision.`)
    }
  }

  const operationIds = [...latestByOperation.keys()]
  if (operationIds.length > MAX_PENDING_OPERATIONS) throw blocker('pending_operation_inventory_limit', 'pending_operations', 'The till operation inventory exceeds the supported exact reconciliation limit.')
  const unresolved = await client.query<Record<string, unknown>>(`SELECT operation_id::text AS operation_id
    FROM bar_local.operations WHERE business_id=$1::uuid AND authority_id=$2::uuid
      AND authority_epoch=$3::bigint AND status='executing' LIMIT 1`,
  [scope.business_id, scope.authority_id, scope.authority_epoch])
  if (unresolved.rows.length) throw blocker('local_operation_in_flight', 'pending_operations', 'A local operation is still executing at the recovery cutoff; preserve it and retry after its exact outcome is known.')
  const ledgerResult = operationIds.length ? await client.query<Record<string, unknown>>(`SELECT operation_id::text AS operation_id,
      authority_id::text AS authority_id, authority_epoch::bigint::text AS authority_epoch,
      business_id::text AS business_id, outlet_id::text AS outlet_id, device_id::text AS device_id,
      actor_staff_id::text AS actor_staff_id, command, payload_hash, payload, status, outcome, result,
      receipt, error, commit_sequence::bigint::text AS commit_sequence, created_at, committed_at, refused_at
    FROM bar_local.operations WHERE business_id=$1::uuid AND authority_id=$2::uuid
      AND authority_epoch=$3::bigint AND operation_id=ANY($4::uuid[])
    ORDER BY operation_id`, [scope.business_id, scope.authority_id, scope.authority_epoch, operationIds]) : { rows: [] }
  const ledger = new Map<string, Record<string, unknown>>()
  for (const row of ledgerResult.rows) {
    const id = String(row.operation_id ?? '')
    if (!UUID.test(id) || ledger.has(id)) throw blocker('operation_ledger_duplicate', 'pending_operations', 'The local operation ledger contains a duplicate operation identity.')
    ledger.set(id, row)
  }
  const records: OperationEvidenceV1[] = []
  const pending: OperationEvidenceV1[] = []
  for (const [operationId, current] of latestByOperation) {
    const rawRecord = current.frame.record.record
    if (!isRecord(rawRecord) || !isRecord(rawRecord.envelope)) {
      throw blocker('till_operation_record_invalid', 'pending_operations', `Operation ${operationId} has a malformed signed record or envelope.`)
    }
    const record = rawRecord
    const envelope = rawRecord.envelope
    const state = String(record.state)
    const ledgerRow = ledger.get(operationId) ?? null
    if (ledgerRow && (ledgerRow.authority_id !== scope.authority_id
      || Number(ledgerRow.authority_epoch) !== scope.authority_epoch || ledgerRow.business_id !== scope.business_id
      || ledgerRow.outlet_id !== envelope.outlet_id || ledgerRow.device_id !== current.device.device_id
      || ledgerRow.actor_staff_id !== record.actor_staff_id || ledgerRow.command !== record.command
      || ledgerRow.payload_hash !== record.payload_hash || !['committed', 'refused', 'executing'].includes(String(ledgerRow.status)))) {
      throw blocker('pending_operation_ledger_conflict', 'pending_operations', `Operation ${operationId} differs between the signed till journal and authoritative Bar ledger.`)
    }
    if (ledgerRow?.status === 'executing') throw blocker('pending_operation_in_flight', 'pending_operations', `Operation ${operationId} is unresolved at the recovery cutoff.`)
    if ((state === 'committed_local' || state === 'terminal_refusal') && !ledgerRow) {
      throw blocker('till_terminal_operation_missing_from_ledger', 'pending_operations', `Till operation ${operationId} claims a terminal result that is absent from the Bar ledger.`)
    }
    const normalizedLedger = ledgerRow ? Object.freeze({ ...ledgerRow,
      created_at: ledgerRow.created_at instanceof Date ? ledgerRow.created_at.toISOString() : ledgerRow.created_at,
      committed_at: ledgerRow.committed_at instanceof Date ? ledgerRow.committed_at.toISOString() : ledgerRow.committed_at,
      refused_at: ledgerRow.refused_at instanceof Date ? ledgerRow.refused_at.toISOString() : ledgerRow.refused_at
    }) : null
    const evidence: OperationEvidenceV1 = Object.freeze({
      operation_id: operationId, source_device_id: current.device.device_id,
      source_sequence: current.frame.sequence, revision: current.frame.revision, state,
      actor_staff_id: String(record.actor_staff_id), command: String(record.command),
      payload_hash: String(record.payload_hash), envelope, ledger: normalizedLedger
    })
    records.push(evidence)
    if (['durable_intent', 'sending', 'outcome_unknown'].includes(state)
      && (!ledgerRow || ledgerRow.status === 'executing')) pending.push(evidence)
  }

  let pendingFiles: Array<{ relative_path: string }> = []
  if (pending.length) {
    const relative = 'pending/operations.json'
    const serialized = {
      format: 'bar-local-cloud-pending-operations-v1', version: 1, scope,
      generated_at: new Date().toISOString(), operations: records
    }
    if (Buffer.byteLength(canonicalJson(serialized), 'utf8') > MAX_PENDING_ARTIFACT_BYTES) {
      throw blocker('pending_operation_artifact_limit', 'pending_operations', 'The exact pending-operation artifact exceeds the supported encrypted package limit.')
    }
    await writePrivateJson(artifactRoot, relative, serialized)
    pendingFiles = [{ relative_path: relative }]
  }
  return Object.freeze({
    deviceJournals: { coverage: devices.length ? 'complete' : 'verified_empty', root: artifactRoot, files: Object.freeze(journalFiles) },
    pendingOperations: { coverage: pending.length ? 'complete' : 'verified_empty', root: artifactRoot, files: Object.freeze(pendingFiles) }
  })
}

async function writePrivateJson(root: string, relative: string, value: unknown): Promise<void> {
  const segments = relative.split('/')
  if (segments.some(part => !part || part === '.' || part === '..' || part.includes('\\') || /[\x00-\x1f]/.test(part))) {
    throw blocker('artifact_path_invalid', 'pending_operations', 'A recovery artifact has an unsafe deterministic path.')
  }
  const directory = path.join(root, ...segments.slice(0, -1))
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const filePath = path.join(directory, segments[segments.length - 1]!)
  const handle = await open(filePath, 'wx', 0o600)
  try { await handle.writeFile(`${canonicalJson(value)}\n`, 'utf8'); await handle.sync() }
  finally { await handle.close() }
}

/**
 * Construct a fail-closed scheduler package provider. It is intentionally not
 * wired by service bootstrap: live-till watermark attestation, an owner local
 * session, primary lease, recovery keys, and private receiver activation
 * remain trusted bootstrap inputs.
 */
export function createCloudRecoveryPackageCollectorV1(options: CloudRecoveryCollectorOptionsV1): CloudRecoveryPackageProvider {
  return Object.freeze({
    prepare: async (input: Parameters<CloudRecoveryPackageProvider['prepare']>[0]): Promise<CloudRecoveryPackageBuildResultV1 | null> => {
      const { scope, requestId, packageRoot, signManifest, cutoff: requestedCutoff } = input
      if (!UUID.test(requestId) || !UUID.test(scope.business_id) || !UUID.test(scope.authority_id)
        || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 1) {
        throw blocker('bar_scope_invalid', 'scope', 'A valid active Bar business, authority and positive epoch are required for recovery collection.')
      }
      const expectedRoot = path.resolve(options.config.backup.dir, 'cloud-recovery', 'packages')
      if (requestedCutoff && (requestedCutoff.business_id !== scope.business_id
        || requestedCutoff.authority_id !== scope.authority_id
        || requestedCutoff.authority_epoch !== scope.authority_epoch
        || requestedCutoff.request_id !== requestId || !UUID.test(requestedCutoff.trigger_id)
        || !Number.isSafeInteger(requestedCutoff.commit_sequence) || requestedCutoff.commit_sequence < 0
        || (requestedCutoff.wal_flush_lsn !== null && parseLsn(requestedCutoff.wal_flush_lsn) === null)
        || !Number.isFinite(Date.parse(requestedCutoff.committed_at)))) {
        throw blocker('cutoff_identity_invalid', 'scope', 'The requested recovery cutoff does not match this exact Bar package request.')
      }
      if (path.resolve(packageRoot).toLowerCase() !== expectedRoot.toLowerCase()) {
        throw blocker('package_root_not_authorized', 'base', 'The package destination is outside the configured local cloud-recovery directory.')
      }
      if (!options.config.recovery?.enabled || options.config.training) {
        throw blocker('live_recovery_not_enabled', 'base', 'The physical recovery chain is not enabled for this local Bar service.')
      }
      if (!options.getCheckpointSession) throw blocker('local_owner_checkpoint_session_unavailable', 'device_journals', 'No live owner-authorized local session is available to inspect the registered till checkpoints.')
      if (!options.assertPrimaryLease) throw blocker('exclusive_primary_lease_unavailable', 'primary_lease', 'A trusted exclusive-primary lease provider is not installed.')
      if (!Number.isSafeInteger(options.maxTillCheckpointAgeMs) || Number(options.maxTillCheckpointAgeMs) < 1) {
        throw blocker('till_freshness_policy_unavailable', 'device_journals', 'A configured maximum till-checkpoint age is required; an arbitrary age cannot prove current till state.')
      }
      const now = options.now ?? (() => new Date())
      const root = await ensurePrivateDirectory(path.dirname(expectedRoot))
      const releaseLock = await acquireCollectorLock(root, scope)
      let artifactRoot: string | null = null
      let backupKey: ReturnType<typeof loadEncryptionKey> | null = null
      let walKey: Buffer | null = null
      try {
        const finalPackage = path.join(expectedRoot, requestId)
        if (await lstat(finalPackage).catch(() => null)) {
          const saved = await readCloudRecoveryPackage(finalPackage, scope)
          if (!requestedCutoff) return saved
          const committedAt = Date.parse(requestedCutoff.committed_at)
          if (Date.parse(saved.manifest.recoverable_at) < committedAt) {
            throw blocker('saved_package_precedes_cutoff', 'wal', 'The exact saved package predates this committed recovery cutoff and cannot be acknowledged for it.')
          }
          const proof = await options.pool.query<Record<string, unknown>>(`SELECT c.commit_sequence::text AS commit_sequence
            FROM bar_local.authority_counter c
            JOIN bar_local.authority a ON a.singleton
            WHERE c.singleton AND a.business_id=$1::uuid AND a.authority_id=$2::uuid AND a.authority_epoch=$3::bigint`,
          [scope.business_id, scope.authority_id, scope.authority_epoch])
          const capturedSequence = Number(proof.rows[0]?.commit_sequence)
          if (!Number.isSafeInteger(capturedSequence) || capturedSequence < requestedCutoff.commit_sequence) {
            throw blocker('saved_package_cutoff_not_proven', 'scope', 'The saved package has no current authority-watermark evidence covering the committed cutoff.')
          }
          if (requestedCutoff.operation_id) {
            const operation = await options.pool.query<Record<string, unknown>>(`SELECT business_id::text AS business_id,
                authority_id::text AS authority_id, authority_epoch::text AS authority_epoch, outlet_id::text AS outlet_id,
                status, commit_sequence::text AS commit_sequence, committed_at::text AS committed_at
              FROM bar_local.operations WHERE operation_id=$1::uuid`, [requestedCutoff.operation_id])
            const row = operation.rows[0]
            if (!row || row.business_id !== scope.business_id || row.authority_id !== scope.authority_id
              || Number(row.authority_epoch) !== scope.authority_epoch || row.outlet_id !== requestedCutoff.outlet_id
              || row.status !== 'committed' || Number(row.commit_sequence) !== requestedCutoff.commit_sequence
              || !Number.isFinite(Date.parse(String(row.committed_at)))
              || Date.parse(String(row.committed_at)) > committedAt + 1_000) {
              throw blocker('saved_package_operation_mismatch', 'pending_operations', 'The exact committed operation no longer matches the recovery cutoff scope and sequence.')
            }
          }
          if (saved.manifest.cutoff.cutoff_id !== requestedCutoff.trigger_id
            || saved.manifest.cutoff.commit_sequence < requestedCutoff.commit_sequence
            || (requestedCutoff.wal_flush_lsn !== null
              && parseLsn(saved.manifest.cutoff.wal_flush_lsn)! < parseLsn(requestedCutoff.wal_flush_lsn)!)) {
            throw blocker('saved_package_cutoff_identity_mismatch', 'wal', 'The saved package does not prove coverage through this exact durable cutoff identity, commit sequence and WAL position.')
          }
          return { ...saved, cutoff: Object.freeze({ trigger_id: requestedCutoff.trigger_id,
            operation_id: requestedCutoff.operation_id, commit_sequence: saved.manifest.cutoff.commit_sequence,
            wal_flush_lsn: saved.manifest.cutoff.wal_flush_lsn, committed_at: requestedCutoff.committed_at,
            recoverable_at: saved.manifest.recoverable_at }) }
        }
        const current = await options.readScope()
        if (!sameScope(scope, current)) throw blocker('bar_scope_changed_before_capture', 'scope', 'The requested package scope is no longer the local Bar authority.')
        await assertCurrentScope(options.pool, scope)
        await options.assertPrimaryLease(scope)
        const session = await options.getCheckpointSession(scope)
        if (!session) throw blocker('local_owner_checkpoint_session_unavailable', 'device_journals', 'No currently authenticated local owner session is available for checkpoint inspection.')
        const checkpointInventory = await listDeviceCheckpoints({ config: options.config, pool: options.pool }, session)
        const devices = validateCheckpointInventory(checkpointInventory, scope)
        if (devices.some(device => !device.checkpoint)) {
          throw blocker('till_checkpoint_missing', 'device_journals', 'At least one registered till has no acknowledged encrypted checkpoint.')
        }
        if (devices.length && !options.verifyCurrentTillWatermarks) {
          throw blocker('live_till_watermark_attestor_unavailable', 'device_journals', 'Stored checkpoints do not prove the current local journal tail; no authenticated live-till watermark provider is installed.')
        }

        backupKey = loadEncryptionKey({ keyFile: options.config.backup.keyFile, env: process.env })
        const baseCreated = await createRecoveryBase(options.config)
        const base = await readBase(options.config, baseCreated.id, backupKey)
        if (!options.config.recovery?.walKeyFile) throw blocker('wal_recovery_key_unavailable', 'wal', 'A separately protected WAL archive key is required to capture the continuous recovery chain.')
        walKey = await readWalArchiveKey(options.config.recovery.walKeyFile)

        artifactRoot = await ensurePrivateDirectory(path.join(root, `.collector-artifacts-${requestId}-${randomUUID()}`))
        const client = await options.pool.connect()
        let transactionStarted = false
        let inventory: CloudRecoveryDatabaseFileInventoryV1 | null = null
        let operationArtifacts: Awaited<ReturnType<typeof queryPendingOperationEvidence>> | null = null
        let cutoff: Awaited<ReturnType<typeof snapshotWalCutoff>> | null = null
        let snapshotSequence: number | null = null
        try {
          await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
          transactionStarted = true
          const authority = await client.query<Record<string, unknown>>(`SELECT business_id::text AS business_id,
              authority_id::text AS authority_id, authority_epoch::bigint::text AS authority_epoch
            FROM bar_local.authority WHERE singleton FOR SHARE`)
          if (authority.rows.length !== 1 || authority.rows[0]?.business_id !== scope.business_id
            || authority.rows[0]?.authority_id !== scope.authority_id
            || Number(authority.rows[0]?.authority_epoch) !== scope.authority_epoch) {
            throw blocker('bar_scope_changed_before_snapshot', 'scope', 'The Bar authority changed before the recovery snapshot began.')
          }
          const counter = await client.query(`SELECT commit_sequence FROM bar_local.authority_counter WHERE singleton FOR UPDATE`)
          if (counter.rows.length !== 1) throw blocker('authority_sequence_lock_unavailable', 'scope', 'The local authority sequence row could not be locked to align file inventory and database cutoff.')
          const snapshotSequenceValue = Number(counter.rows[0]?.commit_sequence)
          if (!Number.isSafeInteger(snapshotSequenceValue) || (requestedCutoff && snapshotSequenceValue < requestedCutoff.commit_sequence)) {
            throw blocker('authority_sequence_before_recovery_cutoff', 'scope', 'The aligned database snapshot does not reach the exact committed recovery cutoff.')
          }
          snapshotSequence = snapshotSequenceValue
          if (requestedCutoff?.operation_id) {
            const operation = await client.query<Record<string, unknown>>(`SELECT business_id::text AS business_id,
                authority_id::text AS authority_id, authority_epoch::text AS authority_epoch, outlet_id::text AS outlet_id,
                status, commit_sequence::text AS commit_sequence, committed_at::text AS committed_at
              FROM bar_local.operations WHERE operation_id=$1::uuid FOR SHARE`, [requestedCutoff.operation_id])
            const row = operation.rows[0]
            if (!row || row.business_id !== scope.business_id || row.authority_id !== scope.authority_id
              || Number(row.authority_epoch) !== scope.authority_epoch || row.outlet_id !== requestedCutoff.outlet_id
              || row.status !== 'committed' || Number(row.commit_sequence) !== requestedCutoff.commit_sequence
              || !Number.isFinite(Date.parse(String(row.committed_at)))
              || Date.parse(String(row.committed_at)) > Date.parse(requestedCutoff.committed_at) + 1_000) {
              throw blocker('cutoff_operation_not_in_snapshot', 'pending_operations', 'The exact committed operation does not match the requested Bar, outlet and sequence cutoff.')
            }
          }
          await client.query(`SELECT id FROM bar_local.devices WHERE business_id=$1::uuid ORDER BY id FOR SHARE`, [scope.business_id])
          const lockedCheckpointInventory = await listDeviceCheckpoints({ config: options.config, pool: options.pool }, session)
          const lockedDevices = validateCheckpointInventory(lockedCheckpointInventory, scope)
          if (!options.verifyCurrentTillWatermarks && lockedDevices.length) {
            throw blocker('live_till_watermark_attestor_unavailable', 'device_journals', 'Stored checkpoints do not prove the current local journal tail; no authenticated live-till watermark provider is installed.')
          }
          if (lockedDevices.length) {
            const freshness = await options.verifyCurrentTillWatermarks!(scope, lockedCheckpointInventory)
            const verificationNow = now().getTime()
            if (!Number.isFinite(verificationNow)) throw blocker('collector_clock_invalid', 'scope', 'The local clock did not return a valid time for recovery evidence.')
            verifyTillFreshnessEvidence(freshness, scope, lockedDevices, Number(options.maxTillCheckpointAgeMs), verificationNow)
          }
          const inventoryCandidate: unknown = await inspectCloudRecoveryDatabaseFileInventoryV1(options.pool, scope)
          if (!validateCloudRecoveryDatabaseFileInventoryV1(inventoryCandidate, scope)) {
            const inventoryBlockers = isRecord(inventoryCandidate) && Array.isArray(inventoryCandidate.blockers)
              ? inventoryCandidate.blockers.filter((value): value is string => typeof value === 'string').join('; ')
              : ''
            throw blocker('asset_inventory_unknown', 'asset_inventory', inventoryBlockers || 'The Bar file inventory is unknown.')
          }
          inventory = inventoryCandidate
          operationArtifacts = await queryPendingOperationEvidence(client, scope, lockedDevices, backupKey.material, artifactRoot)
          await options.assertPrimaryLease(scope)
          cutoff = await snapshotWalCutoff(options.config, base.manifest)
          if (Date.parse(inventory.observed_at) > Date.parse(cutoff.observedAt)) {
            throw blocker('asset_inventory_after_recovery_cutoff', 'asset_inventory', 'The signed Bar file inventory was observed after the WAL recovery cutoff.')
          }
          const finalAuthority = await client.query<Record<string, unknown>>(`SELECT business_id::text AS business_id,
              authority_id::text AS authority_id, authority_epoch::bigint::text AS authority_epoch
            FROM bar_local.authority WHERE singleton`)
          if (finalAuthority.rows.length !== 1 || finalAuthority.rows[0]?.business_id !== scope.business_id
            || finalAuthority.rows[0]?.authority_id !== scope.authority_id
            || Number(finalAuthority.rows[0]?.authority_epoch) !== scope.authority_epoch) {
            throw blocker('bar_scope_changed_during_snapshot', 'scope', 'The Bar authority changed while the recovery snapshot was being assembled.')
          }
          await client.query('COMMIT')
          transactionStarted = false
        } catch (error) {
          if (error instanceof CloudRecoveryCollectionErrorV1) throw error
          throw blocker('recovery_snapshot_transaction_failed', 'scope', 'The aligned read-only evidence snapshot or authority-sequence lock could not be completed.')
        } finally {
          if (transactionStarted) await client.query('ROLLBACK').catch(() => undefined)
          client.release()
        }
        if (!inventory || !operationArtifacts || !cutoff || !Number.isSafeInteger(snapshotSequence)) throw blocker('recovery_snapshot_evidence_missing', 'scope', 'The collector did not retain every required evidence group from its snapshot.')
        const currentAfter = await options.readScope()
        if (!sameScope(scope, currentAfter)) throw blocker('bar_scope_changed_after_capture', 'scope', 'The local Bar authority changed after the database snapshot.')
        await assertCurrentScope(options.pool, scope)
        await options.assertPrimaryLease(scope)
        const walSegments = await waitForVerifiedWalChain({ config: options.config, base: base.manifest,
          cutoff: cutoff.databaseWalFlushLsn, timeline: cutoff.timeline, segmentBytes: cutoff.walSegmentSizeBytes,
          key: walKey, timeoutMs: options.archiveWaitMs ?? ARCHIVE_WAIT_MS })
        const createdAt = now().toISOString()
        const observedAt = now().toISOString()
        const recoverableAt = cutoff.observedAt
        if (!Number.isFinite(Date.parse(createdAt)) || Date.parse(inventory.observed_at) > Date.parse(recoverableAt)
          || Date.parse(recoverableAt) > Date.parse(observedAt)
          || requestedCutoff && Date.parse(recoverableAt) < Date.parse(requestedCutoff.committed_at)) {
          throw blocker('recovery_cutoff_temporal_binding_invalid', 'asset_inventory', 'The Bar asset inventory, final flush cutoff and collection observation are not in chronological order.')
        }
        const manifestCutoff = Object.freeze({
          cutoff_id: requestedCutoff?.trigger_id ?? requestId,
          commit_sequence: snapshotSequence,
          wal_flush_lsn: cutoff.databaseWalFlushLsn
        })
        const packageResult = await buildCloudRecoveryPackageFromLocalArtifacts({
          packageRoot: expectedRoot,
          scope,
          packageId: requestId,
          createdAt,
          recoverableAt,
          observedAt,
          databaseWalFlushLsn: cutoff.databaseWalFlushLsn,
          databaseName: options.config.db.database,
          postgresMajor: 17,
          systemIdentifier: base.manifest.system_identifier,
          cutoff: manifestCutoff,
          walSegmentSizeBytes: cutoff.walSegmentSizeBytes,
          baseRoot: base.root,
          baseManifest: base.manifest,
          backupKey,
          walRoot: options.config.recovery!.walDir,
          walKey,
          walSegments,
          externalAssets: { coverage: 'verified_empty', root: artifactRoot, files: [] },
          inventoryClient: options.pool,
          assetInventorySnapshot: inventory,
          deviceJournals: operationArtifacts.deviceJournals,
          pendingOperations: operationArtifacts.pendingOperations,
          signManifest
        })
        return { ...packageResult, cutoff: Object.freeze({ trigger_id: manifestCutoff.cutoff_id,
          operation_id: requestedCutoff?.operation_id ?? null, commit_sequence: manifestCutoff.commit_sequence,
          wal_flush_lsn: manifestCutoff.wal_flush_lsn,
          committed_at: requestedCutoff?.committed_at ?? packageResult.manifest.recoverable_at,
          recoverable_at: packageResult.manifest.recoverable_at }) }
      } finally {
        backupKey?.material.fill(0)
        walKey?.fill(0)
        if (artifactRoot) await rm(artifactRoot, { recursive: true, force: true }).catch(() => undefined)
        await releaseLock()
      }
    }
  })
}
