import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  verify as verifyBytes
} from 'node:crypto'
import type { Pool } from '../pg.js'
import type { ServiceConfig } from '../config.js'
import { callFunction } from '../db.js'
import type { JsonRecord } from '../db.js'
import { BarLocalError, keys, object, string, uuid } from '@tsa-bonno/bar-contracts'
import type { BarLocalErrorCode } from '@tsa-bonno/bar-contracts'
import { loadEncryptionKey } from './backup.js'

const FORMAT = 'bar-local-recovery-checkpoint-v1'
const RECIPIENT_INFO = 'bar-local-recovery-journal-recipient-x25519-v1'
const CONTENT_INFO = 'bar-local-recovery-checkpoint-aes-256-gcm-v1'
const MAX_CIPHERTEXT_BYTES = 20 * 1024 * 1024
const MAX_ROWS = 20_000
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

export interface CheckpointSession {
  tokenHash: string
  deviceId: string
  context: {
    business_id: string
    outlet_id: string
    device_id: string
  }
}

interface CheckpointContext {
  config: ServiceConfig
  pool: Pool
}

interface CurrentAuthority {
  authority_id: string
  authority_epoch: number | string
  business_id: string
}

interface CheckpointScope {
  business_id: string
  authority_id: string
  authority_epoch: number
  outlet_id: string
  device_id: string
}

interface CheckpointEnvelope {
  format: typeof FORMAT
  version: 1
  scope: CheckpointScope
  package_id: string
  sequence: { first: number; last: number; row_count: number; log_sha256: string }
  exported_at: string
  key_fingerprint: string
  encryption: {
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM'
    ephemeral_public_key_b64: string
    nonce_b64: string
    tag_b64: string
  }
  ciphertext_b64: string
  ciphertext_sha256: string
  signature_b64: string
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function fail(code: BarLocalErrorCode, message: string, httpStatus = 409): never {
  throw new BarLocalError(code, message, { httpStatus })
}

function positiveEpoch(value: unknown): number {
  const epoch = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(epoch) || epoch < 1) fail('RECOVERY_CHECKPOINT_SCOPE_INVALID', 'The current local authority epoch is unavailable.')
  return epoch
}

async function currentScope(ctx: CheckpointContext, auth: CheckpointSession): Promise<Omit<CheckpointScope, 'outlet_id' | 'device_id'>> {
  if (auth.deviceId !== auth.context.device_id) fail('AUTH_INVALID', 'The paired device identity does not match this authenticated session.', 401)
  const authority = await callFunction<CurrentAuthority>(ctx.pool, 'bar_local.service_authority', [])
  if (!authority || typeof authority.authority_id !== 'string' || typeof authority.business_id !== 'string') {
    fail('RECOVERY_CHECKPOINT_SCOPE_UNAVAILABLE', 'The current Bar authority scope is unavailable.', 503)
  }
  const authorityId = uuid(authority.authority_id, 'authority_id')
  const businessId = uuid(authority.business_id, 'business_id')
  const epoch = positiveEpoch(authority.authority_epoch)
  if (auth.context.business_id !== businessId) fail('TENANT_SCOPE_MISMATCH', 'The authenticated till belongs to a different Bar.', 403)
  return { business_id: businessId, authority_id: authorityId, authority_epoch: epoch }
}

function scopeSalt(scope: Pick<CheckpointScope, 'business_id' | 'authority_id' | 'authority_epoch'>): Buffer {
  const canonical = canonicalJson({
    format: 'bar-local-recovery-checkpoint-scope-v1',
    business_id: scope.business_id,
    authority_id: scope.authority_id,
    authority_epoch: scope.authority_epoch
  })
  return createHash('sha256').update(canonical, 'utf8').digest()
}

function backupKey(ctx: CheckpointContext): Buffer {
  if (!ctx.config.backup.keyConfigured) {
    fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'This Bar service has no configured protected backup key, so till checkpoints cannot be accepted.', 503)
  }
  try {
    return Buffer.from(loadEncryptionKey({ keyFile: ctx.config.backup.keyFile }).material)
  } catch {
    fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The protected Bar backup key is unavailable. No checkpoint was accepted.', 503)
  }
}

function recipient(scope: Omit<CheckpointScope, 'outlet_id' | 'device_id'>, backupMaterial: Buffer): {
  public_key_b64: string
  fingerprint: string
} {
  const salt = scopeSalt(scope)
  const seed = Buffer.from(hkdfSync('sha256', backupMaterial, salt, Buffer.from(RECIPIENT_INFO, 'utf8'), 32))
  try {
    const privateKey = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
    const publicDer = Buffer.from(createPublicKey(privateKey).export({ format: 'der', type: 'spki' }))
    if (publicDer.length !== X25519_SPKI_PREFIX.length + 32 || !publicDer.subarray(0, X25519_SPKI_PREFIX.length).equals(X25519_SPKI_PREFIX)) {
      fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The protected checkpoint recipient key could not be derived.', 503)
    }
    const raw = publicDer.subarray(X25519_SPKI_PREFIX.length)
    return { public_key_b64: raw.toString('base64'), fingerprint: createHash('sha256').update(raw).digest('hex') }
  } catch (error) {
    if (error instanceof BarLocalError) throw error
    fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The protected checkpoint recipient key could not be derived.', 503)
  } finally {
    seed.fill(0)
  }
}

export async function getCheckpointRecipient(ctx: CheckpointContext, auth: CheckpointSession): Promise<JsonRecord> {
  const scope = await currentScope(ctx, auth)
  const key = recipient(scope, backupKey(ctx))
  return {
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM',
    business_id: scope.business_id,
    authority_id: scope.authority_id,
    authority_epoch: scope.authority_epoch,
    public_key_b64: key.public_key_b64,
    fingerprint: key.fingerprint
  }
}

function strictBase64(value: unknown, field: string, min: number, max: number): Buffer {
  // `min`/`max` describe DECODED bytes; base64 expands by 4/3, so the string
  // bound must be the encoded size (a 64-byte signature is 88 characters).
  const maxEncoded = Math.ceil(max / 3) * 4
  const encoded = string(value, field, { min: 1, max: maxEncoded, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.length < min || decoded.length > max || decoded.toString('base64') !== encoded) {
    fail('RECOVERY_CHECKPOINT_INVALID', `${field} has an invalid or unsupported encoding.`, 400)
  }
  return decoded
}

function validateEnvelope(value: unknown, scope: CheckpointScope): CheckpointEnvelope {
  const envelope = object(value, 'checkpoint')
  keys(envelope, 'checkpoint', ['format', 'version', 'scope', 'package_id', 'sequence', 'exported_at', 'key_fingerprint', 'encryption', 'ciphertext_b64', 'ciphertext_sha256', 'signature_b64'])
  if (envelope.format !== FORMAT || envelope.version !== 1) fail('RECOVERY_CHECKPOINT_INVALID', 'The till checkpoint format or version is unsupported.', 400)
  const rawScope = object(envelope.scope, 'checkpoint.scope')
  keys(rawScope, 'checkpoint.scope', ['business_id', 'authority_id', 'authority_epoch', 'outlet_id', 'device_id'])
  const parsedScope: CheckpointScope = {
    business_id: uuid(rawScope.business_id, 'scope.business_id'),
    authority_id: uuid(rawScope.authority_id, 'scope.authority_id'),
    authority_epoch: positiveEpoch(rawScope.authority_epoch),
    outlet_id: uuid(rawScope.outlet_id, 'scope.outlet_id'),
    device_id: uuid(rawScope.device_id, 'scope.device_id')
  }
  if (canonicalJson(parsedScope) !== canonicalJson(scope)) fail('RECOVERY_CHECKPOINT_SCOPE_MISMATCH', 'The checkpoint belongs to a different Bar, authority epoch, outlet or paired device.', 409)

  const packageId = uuid(envelope.package_id, 'package_id')
  const sequence = object(envelope.sequence, 'checkpoint.sequence')
  keys(sequence, 'checkpoint.sequence', ['first', 'last', 'row_count', 'log_sha256'])
  const first = sequence.first
  const last = sequence.last
  const rowCount = sequence.row_count
  if (![first, last, rowCount].every(value => typeof value === 'number' && Number.isSafeInteger(value)) || Number(rowCount) < 0 || Number(rowCount) > MAX_ROWS
      || Number(first) !== (Number(rowCount) === 0 ? 0 : 1) || Number(last) !== Number(rowCount)) {
    fail('RECOVERY_CHECKPOINT_INVALID', 'The till checkpoint has an invalid or incomplete journal sequence.', 400)
  }
  const logSha = string(sequence.log_sha256, 'sequence.log_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const exportedAt = string(envelope.exported_at, 'exported_at', { min: 20, max: 40 })
  const exportedDate = new Date(exportedAt)
  if (Number.isNaN(exportedDate.getTime()) || exportedDate.toISOString() !== exportedAt) fail('RECOVERY_CHECKPOINT_INVALID', 'The checkpoint export timestamp must be a valid UTC ISO timestamp.', 400)
  const keyFingerprint = string(envelope.key_fingerprint, 'key_fingerprint', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const cipherHash = string(envelope.ciphertext_sha256, 'ciphertext_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const ciphertext = strictBase64(envelope.ciphertext_b64, 'ciphertext_b64', 1, MAX_CIPHERTEXT_BYTES)
  if (createHash('sha256').update(ciphertext).digest('hex') !== cipherHash) fail('RECOVERY_CHECKPOINT_INVALID', 'The encrypted checkpoint digest does not match its ciphertext.', 400)
  const signature = strictBase64(envelope.signature_b64, 'signature_b64', 64, 64)
  const encryption = object(envelope.encryption, 'checkpoint.encryption')
  keys(encryption, 'checkpoint.encryption', ['algorithm', 'ephemeral_public_key_b64', 'nonce_b64', 'tag_b64'])
  if (encryption.algorithm !== 'X25519-HKDF-SHA256-AES-256-GCM') fail('RECOVERY_CHECKPOINT_INVALID', 'The checkpoint encryption algorithm is unsupported.', 400)
  strictBase64(encryption.ephemeral_public_key_b64, 'encryption.ephemeral_public_key_b64', 32, 32)
  strictBase64(encryption.nonce_b64, 'encryption.nonce_b64', 12, 12)
  strictBase64(encryption.tag_b64, 'encryption.tag_b64', 16, 16)

  return {
    format: FORMAT,
    version: 1,
    scope: parsedScope,
    package_id: packageId,
    sequence: { first: Number(first), last: Number(last), row_count: Number(rowCount), log_sha256: logSha },
    exported_at: exportedAt,
    key_fingerprint: keyFingerprint,
    encryption: {
      algorithm: 'X25519-HKDF-SHA256-AES-256-GCM',
      ephemeral_public_key_b64: String(encryption.ephemeral_public_key_b64),
      nonce_b64: String(encryption.nonce_b64),
      tag_b64: String(encryption.tag_b64)
    },
    ciphertext_b64: String(envelope.ciphertext_b64),
    ciphertext_sha256: cipherHash,
    signature_b64: String(envelope.signature_b64)
  }
}

async function registeredDevice(ctx: CheckpointContext, auth: CheckpointSession, scope: CheckpointScope): Promise<{ publicKey: ReturnType<typeof createPublicKey>; fingerprint: string }> {
  const result = await ctx.pool.query(`SELECT d.journal_public_key, d.journal_public_key_fingerprint
    FROM bar_local.devices d
    WHERE d.id=$1::uuid AND d.business_id=$2::uuid AND d.outlet_id=$3::uuid AND d.status='active'
      AND d.token_hash IS NOT NULL`, [scope.device_id, scope.business_id, scope.outlet_id])
  const row = result.rows[0] as Record<string, unknown> | undefined
  if (!row || typeof row.journal_public_key !== 'string' || typeof row.journal_public_key_fingerprint !== 'string') {
    fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'This paired till has no registered signing key. Pair and register its protected journal identity before checkpointing.', 409)
  }
  let publicKey: ReturnType<typeof createPublicKey>
  try { publicKey = createPublicKey(row.journal_public_key) }
  catch { fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The registered till signing key is invalid; no checkpoint was accepted.', 409) }
  if (publicKey.asymmetricKeyType !== 'ed25519') fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The registered till key is not Ed25519; no checkpoint was accepted.', 409)
  const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  if (fingerprint !== row.journal_public_key_fingerprint || fingerprint !== authDeviceFingerprint(row.journal_public_key_fingerprint)) {
    fail('RECOVERY_CHECKPOINT_KEY_UNAVAILABLE', 'The registered till signing key fingerprint is inconsistent.', 409)
  }
  return { publicKey, fingerprint }
}

function authDeviceFingerprint(value: unknown): string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : ''
}

export async function storeDeviceCheckpoint(ctx: CheckpointContext, auth: CheckpointSession, value: unknown): Promise<JsonRecord> {
  const authority = await currentScope(ctx, auth)
  const body = object(value, 'body')
  keys(body, 'body', ['checkpoint'])
  const rawEnvelope = object(body.checkpoint, 'checkpoint')
  const rawScope = object(rawEnvelope.scope, 'checkpoint.scope')
  const scope: CheckpointScope = {
    business_id: uuid(rawScope.business_id, 'scope.business_id'),
    authority_id: uuid(rawScope.authority_id, 'scope.authority_id'),
    authority_epoch: positiveEpoch(rawScope.authority_epoch),
    outlet_id: uuid(rawScope.outlet_id, 'scope.outlet_id'),
    device_id: uuid(rawScope.device_id, 'scope.device_id')
  }
  if (scope.business_id !== authority.business_id || scope.authority_id !== authority.authority_id || scope.authority_epoch !== authority.authority_epoch
      || scope.device_id !== auth.deviceId || scope.outlet_id !== auth.context.outlet_id) {
    fail('RECOVERY_CHECKPOINT_SCOPE_MISMATCH', 'The checkpoint does not match this authenticated till and current Bar authority.', 409)
  }
  const envelope = validateEnvelope(value && typeof value === 'object' && 'checkpoint' in value ? (value as Record<string, unknown>).checkpoint : value, scope)
  const device = await registeredDevice(ctx, auth, scope)
  if (envelope.key_fingerprint !== device.fingerprint) fail('RECOVERY_CHECKPOINT_KEY_MISMATCH', 'The checkpoint signer does not match this paired till’s registered journal key.', 409)
  const { signature_b64: _signature, ...unsigned } = envelope
  if (!verifyBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), device.publicKey, strictBase64(envelope.signature_b64, 'signature_b64', 64, 64))) {
    fail('RECOVERY_CHECKPOINT_SIGNATURE_INVALID', 'The till checkpoint signature is invalid. No snapshot was accepted.', 400)
  }

  return await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_store_device_recovery_checkpoint', [
    { value: auth.tokenHash, cast: 'text' },
    { value: auth.deviceId, cast: 'uuid' },
    { value: scope.authority_id, cast: 'uuid' },
    { value: scope.authority_epoch, cast: 'bigint' },
    { value: scope.business_id, cast: 'uuid' },
    { value: scope.outlet_id, cast: 'uuid' },
    { value: envelope.package_id, cast: 'uuid' },
    { value: envelope.sequence.first, cast: 'bigint' },
    { value: envelope.sequence.last, cast: 'bigint' },
    { value: envelope.sequence.row_count, cast: 'integer' },
    { value: envelope.sequence.log_sha256, cast: 'text' },
    { value: envelope.ciphertext_sha256, cast: 'text' },
    { value: envelope.exported_at, cast: 'timestamptz' },
    { value: envelope.key_fingerprint, cast: 'text' },
    { value: envelope as unknown as JsonRecord, cast: 'jsonb' }
  ]) ?? { ok: false, code: 'RECOVERY_CHECKPOINT_UNAVAILABLE' }
}

export async function listDeviceCheckpoints(ctx: CheckpointContext, auth: CheckpointSession): Promise<JsonRecord> {
  const scope = await currentScope(ctx, auth)
  const result = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_list_device_recovery_checkpoints', [
    { value: auth.tokenHash, cast: 'text' },
    { value: auth.deviceId, cast: 'uuid' },
    { value: scope.authority_id, cast: 'uuid' },
    { value: scope.authority_epoch, cast: 'bigint' }
  ])
  if (!result || !Array.isArray(result.devices) || typeof result.expected_device_count !== 'number' || !Number.isSafeInteger(result.expected_device_count)
      || result.expected_device_count !== result.devices.length || result.expected_device_count < 0 || result.expected_device_count > 10000
      || !result.scope || typeof result.scope !== 'object' || Array.isArray(result.scope)
      || typeof result.generated_at !== 'string' || !Number.isFinite(Date.parse(result.generated_at))) {
    fail('RECOVERY_CHECKPOINT_LIST_INVALID', 'The local service returned an incomplete checkpoint inventory; device coverage remains unknown.', 503)
  }
  const returnedScope = object(result.scope, 'checkpoint_inventory.scope')
  keys(returnedScope, 'checkpoint_inventory.scope', ['business_id', 'authority_id', 'authority_epoch'])
  if (uuid(returnedScope.business_id, 'scope.business_id') !== scope.business_id
      || uuid(returnedScope.authority_id, 'scope.authority_id') !== scope.authority_id
      || positiveEpoch(returnedScope.authority_epoch) !== scope.authority_epoch) {
    fail('RECOVERY_CHECKPOINT_SCOPE_MISMATCH', 'The checkpoint inventory belongs to a different Bar authority or epoch.', 409)
  }

  const seenDevices = new Set<string>()
  for (const [index, value] of result.devices.entries()) {
    const device = object(value, `checkpoint_inventory.devices[${index}]`)
    keys(device, `checkpoint_inventory.devices[${index}]`, ['device_id', 'outlet_id', 'status', 'journal_key_fingerprint', 'checkpoint'])
    const deviceId = uuid(device.device_id, `devices[${index}].device_id`)
    uuid(device.outlet_id, `devices[${index}].outlet_id`)
    if (seenDevices.has(deviceId) || !['active', 'revoked'].includes(String(device.status))) {
      fail('RECOVERY_CHECKPOINT_LIST_INVALID', 'The registered till inventory contains a duplicate or unsupported device identity; coverage remains unknown.', 503)
    }
    seenDevices.add(deviceId)
    const fingerprint = device.journal_key_fingerprint
    if (fingerprint !== null && (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint))) {
      fail('RECOVERY_CHECKPOINT_LIST_INVALID', 'A registered till has a malformed journal signing-key fingerprint; coverage remains unknown.', 503)
    }
    if (device.checkpoint === null) continue
    const checkpoint = object(device.checkpoint, `devices[${index}].checkpoint`)
    keys(checkpoint, `devices[${index}].checkpoint`, ['package_id', 'sequence', 'exported_at', 'ciphertext_sha256', 'acknowledged_at', 'envelope'])
    if (fingerprint === null) fail('RECOVERY_CHECKPOINT_LIST_INVALID', 'A till checkpoint has no registered signing-key fingerprint; coverage remains unknown.', 503)
    const checkpointScope: CheckpointScope = {
      ...scope,
      outlet_id: uuid(device.outlet_id, `devices[${index}].outlet_id`),
      device_id: deviceId
    }
    const envelope = validateEnvelope(checkpoint.envelope, checkpointScope)
    const sequence = object(checkpoint.sequence, `devices[${index}].checkpoint.sequence`)
    keys(sequence, `devices[${index}].checkpoint.sequence`, ['first', 'last', 'row_count', 'log_sha256'])
    const exportedAt = Date.parse(String(checkpoint.exported_at ?? ''))
    const envelopeExportedAt = Date.parse(envelope.exported_at)
    if (checkpoint.package_id !== envelope.package_id || envelope.key_fingerprint !== fingerprint
        || Number(sequence.first) !== envelope.sequence.first || Number(sequence.last) !== envelope.sequence.last
        || Number(sequence.row_count) !== envelope.sequence.row_count || sequence.log_sha256 !== envelope.sequence.log_sha256
        || checkpoint.ciphertext_sha256 !== envelope.ciphertext_sha256
        || !Number.isFinite(exportedAt) || exportedAt !== envelopeExportedAt
        || typeof checkpoint.acknowledged_at !== 'string' || !Number.isFinite(Date.parse(checkpoint.acknowledged_at))) {
      fail('RECOVERY_CHECKPOINT_LIST_INVALID', 'A stored till checkpoint does not match its signed scope, package, exact watermark or ciphertext digest; coverage remains unknown.', 503)
    }
  }
  return result
}
