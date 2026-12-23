import { createDecipheriv, createHash, createHmac, createPublicKey, randomBytes, randomInt, randomUUID, verify as verifyBytes, X509Certificate } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isIP } from 'node:net'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from './pg.js'
import {
  approvalPayloadHash,
  BAR_LOCAL_ERROR_CODES,
  BarLocalError,
  COMMANDS,
  QUERIES,
  enumeration,
  getCommand,
  keys,
  object,
  optionalString,
  optionalUuid,
  operationPayloadHash,
  pin as validatePin,
  safeEqualHex,
  sha256Hex,
  string,
  uuid,
  validateEnvelope,
  validateEventFeed,
  validateOperationStatus,
  validateQueryEnvelope,
  validateQueryResult,
  validateReadiness
} from '@tsa-bonno/bar-contracts'
import type { Payload } from '@tsa-bonno/bar-contracts'
import { approvalHashFor, executeCommand } from './commands.js'
import { callFunction, query } from './db.js'
import type { JsonRecord } from './db.js'
import { dummyPinVerify, hashPin, verifyPin, verifyPinAsync } from './pin.js'
import { lanEndpoints } from './network.js'
import { assertOwnerPassword, dummyOwnerPasswordVerify, hashOwnerPassword, normalizeOwnerEmail, verifyOwnerPassword } from './password.js'
import {
  applyCors, bearerToken, correlationId, deviceIdHeader, deviceTokenHeader,
  isLoopbackRequest, readJson, sendError, sendJson
} from './http.js'
import type { JsonObject } from './http.js'
import { createRateLimiter } from './rate-limit.js'
import type { RateLimiter } from './rate-limit.js'
import type { RecoveryReplacementCandidate, ServiceConfig } from './config.js'
import { createAdminHandler } from './admin.js'
import type { CloudRecoveryAuthoritySignerProvider, CloudRecoveryPackageProvider } from './admin.js'
import { activateOfflineRecoveryCandidate, consumeOfflineReplacementTillFreshnessChallenge, issueOfflineReplacementTillFreshnessChallenge, persistOfflineTillFreshnessCompletion, prepareOfflineRecoveryCandidateReconciliation, readOfflineTillFreshnessCompletion, stageOfflineRecoveryCandidate, updateOfflineRecoveryJournalCoverage, verifyOfflineFenceProof } from './operations/recoveryReplacement.js'
import type { RecoveryKeyBundle } from './operations/recoveryReplacement.js'
import { promotionFenceReplayBarrierReached } from './operations/witness.js'
import { getCheckpointRecipient, listDeviceCheckpoints, storeDeviceCheckpoint } from './operations/deviceRecoveryCheckpoint.js'
import type { CloudSyncController } from './operations/cloudSync.js'
import type { FailoverController } from './operations/failover.js'
import type { CloudRecoveryRuntimeProvider } from './operations/cloudRecoveryRuntime.js'
import type { DurableCloudRecoveryScheduleStoreV1 } from './operations/cloudRecoveryScheduler.js'
import type { CloudRecoveryServiceSessionProviderV1 } from './operations/cloudRecoveryServiceSession.js'
import type { CloudSyncLicenceService } from './operations/cloudSyncLicenceService.js'
import type { CheckpointSessionProvider } from './operations/cloudRecoveryCheckpointSession.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TIMEZONE_RE = /^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)*$/
const CURRENCY_RE = /^[A-Z]{3}$/
// R20: commissioning accepts only currencies with a prepared versioned
// market profile (mirrors src/shared/marketProfiles.js SUPPORTED_MARKET_CURRENCIES).
const SUPPORTED_COMMISSIONING_CURRENCIES: ReadonlySet<string> = new Set(['BWP', 'ZAR', 'USD'])

function stableRecoveryJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableRecoveryJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableRecoveryJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

interface ReplacementJournalCandidate {
  candidate_data_dir: string
  candidate_id: string
  business_id: string
  authority_id: string
  authority_epoch: number
  outlet_ids: readonly string[]
  owner_recovery_public_key: string | null
  owner_recovery_key_fingerprint: string | null
}

interface VerifiedOwnerRecoveryAuthorization {
  readonly package_id: string
  readonly journal_last_sequence: number
  readonly journal_row_count: number
  readonly journal_sha256: string
  readonly bundle_sha256: string
  readonly issued_at: string
  readonly owner_key_fingerprint: string
}

function verifyOwnerRecoveryAuthorization(candidate: ReplacementJournalCandidate, bundle: Record<string, unknown>, expected: {
  authority_id: string; authority_epoch: number; business_id: string; outlet_id: string; device_id: string
}): VerifiedOwnerRecoveryAuthorization {
  const auth = object(bundle.owner_authorization, 'owner_authorization')
  keys(auth, 'owner_authorization', ['version', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch', 'device_id', 'outlet_id',
    'package_id', 'journal_last_sequence', 'journal_row_count', 'journal_sha256', 'bundle_sha256', 'issued_at', 'signature'])
  if (auth.version !== 1 || candidate.owner_recovery_public_key === null || candidate.owner_recovery_key_fingerprint === null) {
    throw new BarLocalError('RECOVERY_OWNER_AUTH_REQUIRED', 'This replacement candidate has no authenticated owner recovery key. Recreate the candidate with the owner-held recovery key before importing sensitive till operations.', { httpStatus: 409 })
  }
  const candidateId = uuid(auth.candidate_id, 'owner_authorization.candidate_id')
  const packageId = uuid(auth.package_id, 'owner_authorization.package_id')
  const businessId = uuid(auth.business_id, 'owner_authorization.business_id')
  const authorityId = uuid(auth.authority_id, 'owner_authorization.authority_id')
  const deviceId = uuid(auth.device_id, 'owner_authorization.device_id')
  const outletId = uuid(auth.outlet_id, 'owner_authorization.outlet_id')
  const epoch = typeof auth.authority_epoch === 'number' ? auth.authority_epoch : Number.NaN
  const lastSequence = typeof auth.journal_last_sequence === 'number' ? auth.journal_last_sequence : Number.NaN
  const rowCount = typeof auth.journal_row_count === 'number' ? auth.journal_row_count : Number.NaN
  const journalHash = string(auth.journal_sha256, 'owner_authorization.journal_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const bundleHash = string(auth.bundle_sha256, 'owner_authorization.bundle_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const issuedAt = string(auth.issued_at, 'owner_authorization.issued_at', { min: 20, max: 40 })
  const signature = string(auth.signature, 'owner_authorization.signature', { min: 88, max: 88, pattern: /^[A-Za-z0-9+/]{86}==$/ })
  const actualContent = { ...bundle }
  delete actualContent.owner_authorization
  const actualBundleHash = createHash('sha256').update(stableRecoveryJson(actualContent), 'utf8').digest('hex')
  if (candidateId !== candidate.candidate_id || businessId !== candidate.business_id || authorityId !== expected.authority_id
      || epoch !== expected.authority_epoch || deviceId !== expected.device_id || outletId !== expected.outlet_id
      || !Number.isSafeInteger(lastSequence) || lastSequence < 0
      || !Number.isSafeInteger(rowCount) || rowCount < 0 || rowCount > 10_000_000
      || bundleHash !== actualBundleHash
      || !Number.isFinite(Date.parse(issuedAt))) {
    throw new BarLocalError('RECOVERY_OWNER_AUTH_INVALID', 'The owner recovery authorization does not match this candidate, Bar, outlet, till journal, package or current time.', { httpStatus: 409 })
  }
  let publicKey
  try { publicKey = createPublicKey(candidate.owner_recovery_public_key) }
  catch { throw new BarLocalError('RECOVERY_OWNER_AUTH_INVALID', 'The candidate owner recovery public key is invalid.', { httpStatus: 409 }) }
  const actualFingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  const signatureBytes = Buffer.from(signature, 'base64')
  const { signature: _signature, ...unsigned } = auth
  if (publicKey.asymmetricKeyType !== 'ed25519' || actualFingerprint !== candidate.owner_recovery_key_fingerprint
      || signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature
      || !verifyBytes(null, Buffer.from(stableRecoveryJson(unsigned), 'utf8'), publicKey, signatureBytes)) {
    throw new BarLocalError('RECOVERY_OWNER_AUTH_INVALID', 'The owner recovery signature does not match the key pinned to this restored Bar.', { httpStatus: 409 })
  }
  return { package_id: packageId, journal_last_sequence: lastSequence, journal_row_count: rowCount,
    journal_sha256: journalHash, bundle_sha256: bundleHash, issued_at: issuedAt, owner_key_fingerprint: actualFingerprint }
}

async function reconcileReplacementJournal(pool: Pool, candidate: ReplacementJournalCandidate, input: unknown): Promise<JsonRecord> {
  const bundle = object(input, 'device_journal_bundle')
  keys(bundle, 'device_journal_bundle', ['format', 'version', 'algorithm', 'content', 'payloads_included', 'scope', 'key_fingerprint', 'sequence', 'exported_at', 'frames', 'signature'])
  if (bundle.format !== 'bar-local-device-journal' || bundle.version !== 1 || bundle.algorithm !== 'Ed25519'
      || bundle.content !== 'redacted_reconciliation_headers_v1' || bundle.payloads_included !== false) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'This file is not a supported privacy-safe signed local Bar journal header bundle.', { httpStatus: 400 })
  }
  const scope = object(bundle.scope, 'device_journal_bundle.scope')
  keys(scope, 'device_journal_bundle.scope', ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id'])
  const authorityId = uuid(scope.authority_id, 'scope.authority_id')
  const businessId = uuid(scope.business_id, 'scope.business_id')
  const outletId = uuid(scope.outlet_id, 'scope.outlet_id')
  const deviceId = uuid(scope.device_id, 'scope.device_id')
  const epoch = Number(scope.authority_epoch)
  if (!Number.isSafeInteger(epoch) || epoch !== candidate.authority_epoch || authorityId !== candidate.authority_id
      || businessId !== candidate.business_id || !candidate.outlet_ids.includes(outletId)) {
    throw new BarLocalError('RECOVERY_JOURNAL_SCOPE_MISMATCH', 'The signed device journal belongs to a different Bar, outlet or authority epoch.', { httpStatus: 409 })
  }
  const sequence = object(bundle.sequence, 'device_journal_bundle.sequence')
  keys(sequence, 'device_journal_bundle.sequence', ['first', 'last', 'row_count'])
  const rows = bundle.frames
  if (!Array.isArray(rows) || rows.length > 20000 || !Number.isSafeInteger(sequence.first)
      || !Number.isSafeInteger(sequence.last) || !Number.isSafeInteger(sequence.row_count)
      || sequence.row_count !== rows.length || sequence.first !== (rows.length ? 1 : 0)
      || sequence.last !== rows.length) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed device journal sequence is incomplete or exceeds the supported recovery limit.', { httpStatus: 400 })
  }
  const exportedAt = string(bundle.exported_at, 'exported_at', { min: 20, max: 40 })
  if (!Number.isFinite(Date.parse(exportedAt))) throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed device journal export time is invalid.', { httpStatus: 400 })
  const signature = string(bundle.signature, 'signature', { min: 80, max: 256, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const claimedFingerprint = string(bundle.key_fingerprint, 'key_fingerprint', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })

  let device: Record<string, unknown> | undefined
  try {
    device = (await pool.query(`SELECT id::text AS device_id, business_id::text AS business_id,
        outlet_id::text AS outlet_id, status, journal_public_key, journal_public_key_fingerprint
      FROM bar_local.devices WHERE id=$1::uuid AND business_id=$2::uuid`, [deviceId, businessId])).rows[0]
  } catch {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The restored database has no registered till-journal key contract yet. Upgrade the isolated replacement service and database before importing journals.', { httpStatus: 409 })
  }
  // Revocation disables that till's future commands, but does not invalidate
  // already signed historical evidence. This path is read-only and never
  // grants the imported device authority to write or re-pair.
  if (!device || !['active', 'revoked'].includes(String(device.status)) || String(device.outlet_id) !== outletId
      || typeof device.journal_public_key !== 'string' || typeof device.journal_public_key_fingerprint !== 'string') {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'This till has no registered signing identity in the restored Bar. Its journal remains unverified.', { httpStatus: 409 })
  }
  let publicKey
  try { publicKey = createPublicKey(device.journal_public_key) }
  catch { throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The restored Bar till signing key is invalid; this journal remains unverified.', { httpStatus: 409 }) }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The registered till signing key is not Ed25519; this journal remains unverified.', { httpStatus: 409 })
  const actualFingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  if (actualFingerprint !== device.journal_public_key_fingerprint || claimedFingerprint !== actualFingerprint) {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_MISMATCH', 'The journal signature key does not match the key registered for this till.', { httpStatus: 409 })
  }
  const { signature: _signature, ...unsigned } = bundle
  const signatureBytes = Buffer.from(signature, 'base64')
  if (signatureBytes.length !== 64 || !verifyBytes(null, Buffer.from(stableRecoveryJson(unsigned), 'utf8'), publicKey, signatureBytes)) {
    throw new BarLocalError('RECOVERY_JOURNAL_SIGNATURE_INVALID', 'The till journal signature could not be verified against its registered device identity.', { httpStatus: 400 })
  }

  const latest = new Map<string, Record<string, unknown>>()
  const revisions = new Map<string, number>()
  const normalizedFrames: Array<Record<string, unknown>> = []
  for (let index = 0; index < rows.length; index++) {
    const row = object(rows[index], `frames[${index}]`)
    keys(row, `frames[${index}]`, ['sequence', 'operation_id', 'revision', 'authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id', 'command', 'payload_hash', 'state'])
    const frameSequence = Number(row.sequence)
    const operationId = uuid(row.operation_id, `frames[${index}].operation_id`)
    const revision = Number(row.revision)
    const header = row
    if (frameSequence !== index + 1 || !Number.isSafeInteger(revision) || revision !== (revisions.get(operationId) ?? 0) + 1
        || header.authority_id !== authorityId || Number(header.authority_epoch) !== epoch
        || header.business_id !== businessId || header.outlet_id !== outletId || header.device_id !== deviceId
        || typeof header.command !== 'string' || typeof header.payload_hash !== 'string' || !/^[0-9a-f]{64}$/.test(header.payload_hash)
        || !['draft', 'durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal', 'cancelled'].includes(String(header.state))) {
      throw new BarLocalError('RECOVERY_JOURNAL_SCOPE_MISMATCH', 'A signed journal frame has incomplete or mismatched device, authority, outlet or operation evidence.', { httpStatus: 409 })
    }
    const prior = latest.get(operationId)
    if (prior && ['committed_local', 'terminal_refusal', 'cancelled'].includes(String(prior.state))) {
      throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed journal advances an operation after its terminal state.', { httpStatus: 400 })
    }
    revisions.set(operationId, revision)
    latest.set(operationId, { operation_id: operationId, revision, state: header.state, command: header.command,
      payload_hash: header.payload_hash, authority_id: header.authority_id, authority_epoch: epoch,
      business_id: header.business_id, outlet_id: header.outlet_id, device_id: header.device_id })
    normalizedFrames.push({ sequence: frameSequence, operation_id: operationId, revision, authority_id: authorityId,
      authority_epoch: epoch, business_id: businessId, outlet_id: outletId, device_id: deviceId,
      command: header.command, payload_hash: header.payload_hash, state: header.state })
  }
  const operationIds = [...latest.keys()]
  const ledgerRows = operationIds.length ? (await pool.query(`SELECT operation_id::text AS operation_id,
      authority_id::text AS authority_id, authority_epoch, business_id::text AS business_id,
      outlet_id::text AS outlet_id, device_id::text AS device_id, command, payload_hash, status
    FROM bar_local.operations WHERE operation_id = ANY($1::uuid[])`, [operationIds])).rows : []
  const ledger = new Map(ledgerRows.map((row: Record<string, unknown>) => [String(row.operation_id), row]))
  const results = [...latest.values()].map(entry => {
    if (entry.state === 'cancelled') return { operation_id: entry.operation_id, state: 'cancelled_before_dispatch' }
    const found = ledger.get(String(entry.operation_id))
    if (!found) return { operation_id: entry.operation_id, state: 'unknown_not_in_candidate_ledger' }
    const exact = found.authority_id === entry.authority_id && Number(found.authority_epoch) === entry.authority_epoch
      && found.business_id === entry.business_id && found.outlet_id === entry.outlet_id
      && found.device_id === entry.device_id && found.command === entry.command && found.payload_hash === entry.payload_hash
    if (!exact) return { operation_id: entry.operation_id, state: 'conflict_candidate_identity_or_payload' }
    if (found.status === 'executing') return { operation_id: entry.operation_id, state: 'unknown_candidate_operation_executing' }
    if (entry.state === 'committed_local' && found.status !== 'committed') return { operation_id: entry.operation_id, state: 'conflict_terminal_outcome' }
    if (entry.state === 'terminal_refusal' && found.status !== 'refused') return { operation_id: entry.operation_id, state: 'conflict_terminal_outcome' }
    return { operation_id: entry.operation_id, state: 'exact_candidate_ledger_match', candidate_status: found.status }
  })
  const unresolved = results.filter(result => result.state !== 'cancelled_before_dispatch' && result.state !== 'exact_candidate_ledger_match')
  return {
    bundle_sha256: createHash('sha256').update(stableRecoveryJson(bundle), 'utf8').digest('hex'),
    device_id: deviceId, outlet_id: outletId, key_fingerprint: actualFingerprint,
    sequence: { first: rows.length ? 1 : 0, last: rows.length, row_count: rows.length },
    exported_at: exportedAt, signature_verified: true,
    payloads_available_for_replay: false,
    ledger_reconciliation: unresolved.length === 0 ? 'all_included_operations_match' : 'unknown_or_conflicting_operations',
    newest_export_freshness: 'not_verifiable_from_restored_candidate',
    operation_count: results.length, matched_count: results.filter(result => result.state === 'exact_candidate_ledger_match').length,
    unresolved_count: unresolved.length, operations: results,
    limitation: 'A signed export proves these exact rows were signed by the registered till. This restored database has no authoritative expected latest journal watermark, so an older signed export cannot prove that no later till frames exist.'
  }
}

/** Verify and reconcile the encrypted v2 till journal without writing decrypted
 * payloads to disk. A separate post-fence challenge response is required before
 * its raw journal watermark can establish complete till coverage. */
async function reconcileEncryptedReplacementJournal(pool: Pool, candidate: ReplacementJournalCandidate, input: unknown, recoveryKeyInput: unknown): Promise<{ evidence: JsonRecord; frames: Array<Record<string, unknown>> }> {
  const bundle = object(input, 'device_journal_bundle')
  const allowedBundleKeys = ['format', 'version', 'algorithm', 'content', 'payloads_included', 'scope', 'key_fingerprint', 'sequence', 'exported_at', 'encryption', 'ciphertext_sha256', 'ciphertext', 'signature', 'owner_authorization']
  const hasFreshness = Object.prototype.hasOwnProperty.call(bundle, 'freshness')
  keys(bundle, 'device_journal_bundle', hasFreshness ? [...allowedBundleKeys, 'freshness'] : allowedBundleKeys)
  if (bundle.format !== 'bar-local-device-journal' || bundle.version !== 2 || bundle.algorithm !== 'Ed25519'
      || bundle.content !== 'recovery_exact_operations_v2' || bundle.payloads_included !== true) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'This is not a supported encrypted v2 local Bar recovery journal.', { httpStatus: 400 })
  }
  const scope = object(bundle.scope, 'device_journal_bundle.scope')
  keys(scope, 'device_journal_bundle.scope', ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id'])
  const authorityId = uuid(scope.authority_id, 'scope.authority_id')
  const businessId = uuid(scope.business_id, 'scope.business_id')
  const outletId = uuid(scope.outlet_id, 'scope.outlet_id')
  const deviceId = uuid(scope.device_id, 'scope.device_id')
  const epoch = Number(scope.authority_epoch)
  if (!Number.isSafeInteger(epoch) || epoch !== candidate.authority_epoch || authorityId !== candidate.authority_id
      || businessId !== candidate.business_id || !candidate.outlet_ids.includes(outletId)) {
    throw new BarLocalError('RECOVERY_JOURNAL_SCOPE_MISMATCH', 'The signed till journal belongs to a different Bar, outlet or authority epoch.', { httpStatus: 409 })
  }
  const sequence = object(bundle.sequence, 'device_journal_bundle.sequence')
  keys(sequence, 'device_journal_bundle.sequence', ['first', 'last', 'row_count', 'log_sha256'])
  const first = Number(sequence.first)
  const last = Number(sequence.last)
  const rowCount = Number(sequence.row_count)
  if (![first, last, rowCount].every(Number.isSafeInteger) || rowCount < 0 || rowCount > 20000
      || first !== (rowCount ? 1 : 0) || last !== rowCount
      || typeof sequence.log_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sequence.log_sha256)) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed journal projection sequence is malformed or exceeds the supported recovery limit.', { httpStatus: 400 })
  }
  const ownerAuthorization = verifyOwnerRecoveryAuthorization(candidate, bundle, {
    authority_id: authorityId, authority_epoch: epoch, business_id: businessId, outlet_id: outletId, device_id: deviceId
  })
  if (hasFreshness) {
    const freshness = object(bundle.freshness, 'device_journal_bundle.freshness')
    keys(freshness, 'device_journal_bundle.freshness', ['challenge', 'raw_journal_watermark', 'hold'])
    const challenge = object(freshness.challenge, 'device_journal_bundle.freshness.challenge')
    keys(challenge, 'device_journal_bundle.freshness.challenge', ['format', 'version', 'challenge_id', 'candidate_id', 'business_id', 'authority_id',
      'authority_epoch', 'device_id', 'outlet_id', 'journal_key_fingerprint', 'provider_proof_sha256', 'final_primary_lsn', 'nonce', 'issued_at', 'expires_at', 'owner_signature'])
    const watermark = object(freshness.raw_journal_watermark, 'device_journal_bundle.freshness.raw_journal_watermark')
    keys(watermark, 'device_journal_bundle.freshness.raw_journal_watermark', ['last_sequence', 'row_count', 'journal_sha256'])
    const hold = object(freshness.hold, 'device_journal_bundle.freshness.hold')
    keys(hold, 'device_journal_bundle.freshness.hold', ['format', 'version', 'hold_id', 'device_id', 'outlet_id', 'challenge_id', 'last_sequence', 'row_count', 'journal_sha256', 'committed_at', 'committed'])
  }
  const exportedAt = string(bundle.exported_at, 'exported_at', { min: 20, max: 40 })
  if (!Number.isFinite(Date.parse(exportedAt))) throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed journal export time is invalid.', { httpStatus: 400 })
  const encryption = object(bundle.encryption, 'device_journal_bundle.encryption')
  keys(encryption, 'device_journal_bundle.encryption', ['algorithm', 'nonce', 'tag'])
  if (encryption.algorithm !== 'AES-256-GCM') throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The journal encryption algorithm is unsupported.', { httpStatus: 400 })
  const nonceText = string(encryption.nonce, 'encryption.nonce', { min: 16, max: 32, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const tagText = string(encryption.tag, 'encryption.tag', { min: 20, max: 24, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const nonce = Buffer.from(nonceText, 'base64')
  const tag = Buffer.from(tagText, 'base64')
  if (nonce.length !== 12 || nonce.toString('base64') !== nonceText || tag.length !== 16 || tag.toString('base64') !== tagText) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The journal encryption nonce or authentication tag is invalid.', { httpStatus: 400 })
  }
  const ciphertextText = string(bundle.ciphertext, 'ciphertext', { min: 1, max: 28 * 1024 * 1024, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const ciphertext = Buffer.from(ciphertextText, 'base64')
  if (ciphertext.length < 1 || ciphertext.length > 20 * 1024 * 1024 || ciphertext.toString('base64') !== ciphertextText) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The encrypted journal size or encoding is invalid.', { httpStatus: 400 })
  }
  const claimedCiphertextHash = string(bundle.ciphertext_sha256, 'ciphertext_sha256', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
  const signature = string(bundle.signature, 'signature', { min: 80, max: 256, pattern: /^[A-Za-z0-9+/]+={0,2}$/ })
  const claimedFingerprint = string(bundle.key_fingerprint, 'key_fingerprint', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })

  let device: Record<string, unknown> | undefined
  try {
    device = (await pool.query(`SELECT id::text AS device_id, business_id::text AS business_id,
        outlet_id::text AS outlet_id, status, journal_public_key, journal_public_key_fingerprint
      FROM bar_local.devices WHERE id=$1::uuid AND business_id=$2::uuid`, [deviceId, businessId])).rows[0]
  } catch {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The restored Bar has no registered till-journal key contract yet. Upgrade the isolated candidate service and database before importing this journal.', { httpStatus: 409 })
  }
  if (!device || !['active', 'revoked'].includes(String(device.status)) || String(device.outlet_id) !== outletId
      || typeof device.journal_public_key !== 'string' || typeof device.journal_public_key_fingerprint !== 'string') {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'This till has no registered signing identity in the restored Bar. Its journal remains unverified.', { httpStatus: 409 })
  }
  let publicKey
  try { publicKey = createPublicKey(device.journal_public_key) }
  catch { throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The registered till signing key is invalid; this journal remains unverified.', { httpStatus: 409 }) }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new BarLocalError('RECOVERY_JOURNAL_KEY_UNAVAILABLE', 'The registered till signing key is not Ed25519; this journal remains unverified.', { httpStatus: 409 })
  const actualFingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  if (actualFingerprint !== device.journal_public_key_fingerprint || claimedFingerprint !== actualFingerprint) {
    throw new BarLocalError('RECOVERY_JOURNAL_KEY_MISMATCH', 'The journal signer does not match the key registered for this till.', { httpStatus: 409 })
  }
  const { signature: _signature, owner_authorization: _ownerAuthorization, ...unsigned } = bundle
  const signatureBytes = Buffer.from(signature, 'base64')
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature
      || !verifyBytes(null, Buffer.from(stableRecoveryJson(unsigned), 'utf8'), publicKey, signatureBytes)) {
    throw new BarLocalError('RECOVERY_JOURNAL_SIGNATURE_INVALID', 'The encrypted till journal signature is invalid.', { httpStatus: 400 })
  }
  if (createHash('sha256').update(ciphertext).digest('hex') !== claimedCiphertextHash) {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The encrypted journal digest does not match its signed contents.', { httpStatus: 400 })
  }

  const recoveryKeyText = string(recoveryKeyInput, 'recovery_key', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/i })
  const recoveryKey = Buffer.from(recoveryKeyText, 'hex')
  let plaintext: Buffer | null = null
  let parsedFrames: Array<Record<string, unknown>> = []
  try {
    const aad = {
      format: bundle.format, version: bundle.version, algorithm: bundle.algorithm, content: bundle.content,
      payloads_included: bundle.payloads_included, scope: bundle.scope, key_fingerprint: bundle.key_fingerprint,
      sequence: bundle.sequence, exported_at: bundle.exported_at,
      encryption: { algorithm: encryption.algorithm, nonce: encryption.nonce }
    }
    const decipher = createDecipheriv('aes-256-gcm', recoveryKey, nonce)
    decipher.setAAD(Buffer.from(stableRecoveryJson(aad), 'utf8'))
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    const decoded = plaintext.toString('utf8')
    if (Buffer.from(decoded, 'utf8').compare(plaintext) !== 0) throw new Error('Invalid UTF-8.')
    const inner: unknown = JSON.parse(decoded)
    const innerRecord = object(inner, 'decrypted_journal')
    keys(innerRecord, 'decrypted_journal', ['frames'])
    if (stableRecoveryJson(innerRecord) !== decoded) throw new Error('Non-canonical encrypted journal.')
    if (!Array.isArray(innerRecord.frames) || innerRecord.frames.length !== rowCount) throw new Error('Frame count mismatch.')
    if (createHash('sha256').update(plaintext).digest('hex') !== sequence.log_sha256) throw new Error('Frame log digest mismatch.')
    const seenOperations = new Set<string>()
    let previousSourceSequence = 0
    parsedFrames = innerRecord.frames.map((value, index) => {
      const frame = object(value, `frames[${index}]`)
      keys(frame, `frames[${index}]`, ['sequence', 'source_sequence', 'operation_id', 'revision', 'scope', 'command', 'payload_hash', 'state', 'payload', 'expected_versions', 'dependencies', 'client_occurred_at', 'contract_version', 'payload_version', 'actor_staff_id', 'approval_hash'])
      const frameScope = object(frame.scope, `frames[${index}].scope`)
      keys(frameScope, `frames[${index}].scope`, ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id'])
      const frameOperationId = uuid(frame.operation_id, `frames[${index}].operation_id`)
      const frameSequence = Number(frame.sequence)
      const sourceSequence = Number(frame.source_sequence)
      const revision = Number(frame.revision)
      const command = string(frame.command, `frames[${index}].command`, { min: 1, max: 80 })
      const payloadHash = string(frame.payload_hash, `frames[${index}].payload_hash`, { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
      const state = enumeration(frame.state, `frames[${index}].state`, ['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal'] as const)
      const payload = object(frame.payload, `frames[${index}].payload`)
      const expectedVersions = object(frame.expected_versions, `frames[${index}].expected_versions`)
      const dependencies = Array.isArray(frame.dependencies) ? frame.dependencies.map((value, dependencyIndex) => uuid(value, `frames[${index}].dependencies[${dependencyIndex}]`)) : []
      if (!Array.isArray(frame.dependencies) || dependencies.length > 50 || new Set(dependencies).size !== dependencies.length) throw new Error('Invalid saved-operation dependencies.')
      const clientOccurredAt = frame.client_occurred_at === null ? null : string(frame.client_occurred_at, `frames[${index}].client_occurred_at`, { min: 20, max: 40 })
      if (clientOccurredAt && (!Number.isFinite(Date.parse(clientOccurredAt)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(clientOccurredAt))) throw new Error('Invalid original operation time.')
      const contractVersion = Number(frame.contract_version)
      const payloadVersion = Number(frame.payload_version)
      const actorStaffId = frame.actor_staff_id === null ? null : uuid(frame.actor_staff_id, `frames[${index}].actor_staff_id`)
      const approvalHash = frame.approval_hash === null ? null : string(frame.approval_hash, `frames[${index}].approval_hash`, { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
       if (frameSequence !== index + 1 || !Number.isSafeInteger(sourceSequence) || sourceSequence <= previousSourceSequence
           || sourceSequence > ownerAuthorization.journal_last_sequence
          || !Number.isSafeInteger(revision) || revision < 1
          || !Number.isSafeInteger(contractVersion) || !Number.isSafeInteger(payloadVersion) || payloadVersion < 1
          || frameScope.authority_id !== authorityId || Number(frameScope.authority_epoch) !== epoch
          || frameScope.business_id !== businessId || frameScope.outlet_id !== outletId || frameScope.device_id !== deviceId
          || seenOperations.has(frameOperationId)) throw new Error('A journal frame has invalid sequence, revision, scope or duplicate operation identity.')
      const operationHash = operationPayloadHash({ contract_version: contractVersion, command, payload_version: payloadVersion,
        authority_id: authorityId, authority_epoch: epoch, business_id: businessId, outlet_id: outletId, device_id: deviceId, payload })
      const originalEnvelope = { contract_version: contractVersion, command, payload_version: payloadVersion,
        authority_id: authorityId, authority_epoch: epoch, business_id: businessId, outlet_id: outletId, device_id: deviceId, payload }
      if (operationHash !== payloadHash || (approvalHash !== null && approvalPayloadHash(originalEnvelope) !== approvalHash)) {
        throw new Error('A saved operation or approval hash does not match its signed contents.')
      }
      previousSourceSequence = sourceSequence
      seenOperations.add(frameOperationId)
      return { sequence: frameSequence, source_sequence: sourceSequence, operation_id: frameOperationId, revision, authority_id: authorityId,
        authority_epoch: epoch, business_id: businessId, outlet_id: outletId, device_id: deviceId, command,
        payload_hash: payloadHash, state, payload, expected_versions: expectedVersions, dependencies,
        client_occurred_at: clientOccurredAt, contract_version: contractVersion, payload_version: payloadVersion,
        actor_staff_id: actorStaffId, approval_hash: approvalHash }
    })
  } catch {
    throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The recovery key is incorrect or the encrypted journal failed authentication, canonical-content, scope, sequence or payload checks. Decrypted intents were discarded.', { httpStatus: 400 })
  } finally {
    recoveryKey.fill(0)
    plaintext?.fill(0)
  }

  const operationIds = parsedFrames.map(frame => String(frame.operation_id))
  const ledgerRows = operationIds.length ? (await pool.query(`SELECT operation_id::text AS operation_id,
      authority_id::text AS authority_id, authority_epoch, business_id::text AS business_id,
      outlet_id::text AS outlet_id, device_id::text AS device_id, actor_staff_id::text AS actor_staff_id,
      command, payload_hash, payload, status, outcome, commit_sequence, receipt, error
    FROM bar_local.operations WHERE operation_id = ANY($1::uuid[])`, [operationIds])).rows : []
  const ledger = new Map(ledgerRows.map((row: Record<string, unknown>) => [String(row.operation_id), row]))
  const operations = parsedFrames.map(frame => {
    const found = ledger.get(String(frame.operation_id))
    if (!found) return { operation_id: frame.operation_id, source_sequence: frame.source_sequence, state: 'missing_from_candidate', intent_state: frame.state,
      actor_staff_id: frame.actor_staff_id, command: frame.command,
      replay: ['durable_intent', 'sending', 'outcome_unknown'].includes(String(frame.state))
        && typeof frame.actor_staff_id === 'string' && typeof frame.approval_hash === 'string'
        ? String(device.status) === 'active' ? 'eligible_after_fence_and_authenticated_actor' : 'source_device_revoked'
        : 'unknown_actor_approval_or_terminal_missing' }
    const exact = found.authority_id === frame.authority_id && Number(found.authority_epoch) === frame.authority_epoch
      && found.business_id === frame.business_id && found.outlet_id === frame.outlet_id && found.device_id === frame.device_id
      && found.command === frame.command && found.payload_hash === frame.payload_hash
      && stableRecoveryJson(found.payload) === stableRecoveryJson(frame.payload)
      && typeof frame.actor_staff_id === 'string' && found.actor_staff_id === frame.actor_staff_id
    if (!exact || found.status === 'executing') return { operation_id: frame.operation_id, source_sequence: frame.source_sequence, state: exact ? 'unknown_candidate_operation_executing' : 'conflict_candidate_identity_payload_or_actor' }
    if (frame.state === 'committed_local' && found.status !== 'committed') return { operation_id: frame.operation_id, source_sequence: frame.source_sequence, state: 'conflict_terminal_outcome' }
    if (frame.state === 'terminal_refusal' && found.status !== 'refused') return { operation_id: frame.operation_id, source_sequence: frame.source_sequence, state: 'conflict_terminal_outcome' }
    return { operation_id: frame.operation_id, source_sequence: frame.source_sequence, state: 'exact_candidate_ledger_match', candidate_status: found.status,
      outcome: found.outcome, commit_sequence: found.commit_sequence, actor_staff_id: found.actor_staff_id,
      receipt_sha256: found.receipt ? createHash('sha256').update(stableRecoveryJson(found.receipt)).digest('hex') : null,
      error_sha256: found.error ? createHash('sha256').update(stableRecoveryJson(found.error)).digest('hex') : null }
  })
  const unresolved = operations.filter(result => result.state !== 'exact_candidate_ledger_match')
  const bundleSha256 = createHash('sha256').update(stableRecoveryJson(bundle), 'utf8').digest('hex')
  return {
    frames: parsedFrames,
    evidence: {
      bundle_sha256: bundleSha256, device_id: deviceId, outlet_id: outletId, key_fingerprint: actualFingerprint,
      owner_authorization: ownerAuthorization,
      sequence: { first, last, row_count: rowCount, log_sha256: sequence.log_sha256 }, exported_at: exportedAt,
      signature_verified: true, payloads_decrypted_and_hash_verified_in_memory: true,
      ledger_reconciliation: unresolved.length === 0 ? 'all_included_operations_match' : 'unknown_or_conflicting_operations',
      newest_export_freshness: 'owner_recovery_key_attested_raw_journal_watermark',
      operation_count: operations.length, matched_count: operations.length - unresolved.length,
      unresolved_count: unresolved.length, operations,
      replay_policy: 'Only one exact saved pending operation may be replayed after the independently verified fence and final WAL barrier. The original actor must re-authenticate on the isolated candidate; the service creates a 60-second internal session bound to the signed original device/outlet, submits the unchanged operation ID and payload, then revokes it. The session token is never returned, no source device credential is transferred, and no normal candidate route accepts it.',
      promotion_ready: false,
      limitation: 'The separately held recovery key attests the raw journal watermark and digest. It cannot prove a device omitted unexported frames, so promotion also requires a package for every registered device and exact terminal outcomes for every included operation.'
    } as JsonRecord
  }
}

function assertOwnerRecoveryWatermarkMonotonic(config: ServiceConfig, candidate: ReplacementJournalCandidate, evidence: JsonRecord): void {
  const current = object(evidence.owner_authorization, 'journal evidence owner_authorization')
  if (!config.setupSecret) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'Protected recovery evidence signing is unavailable; the encrypted journal was not imported.', { httpStatus: 503 })
  const currentDevice = uuid(evidence.device_id, 'journal evidence device_id')
  const currentSequence = Number(current.journal_last_sequence)
  const currentRows = Number(current.journal_row_count)
  const currentPackage = uuid(current.package_id, 'owner authorization package_id')
  const currentJournalHash = string(current.journal_sha256, 'owner authorization journal_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const currentBundleHash = string(current.bundle_sha256, 'owner authorization bundle_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const currentSignedPackageHash = string(evidence.bundle_sha256, 'journal evidence signed bundle_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'device-journals')
  if (!existsSync(directory)) return
  const dirInfo = lstatSync(directory)
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The signed journal evidence folder is not a regular directory.', { httpStatus: 409 })
  for (const name of readdirSync(directory).filter(file => /^journal-[0-9a-f-]{36}-\d+-[0-9a-f]{64}\.json$/i.test(file)).slice(0, 1000)) {
    const bundlePath = path.join(directory, name)
    const info = lstatSync(bundlePath)
    if (info.isSymbolicLink() || !info.isFile() || info.size > 32 * 1024 * 1024) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'A prior journal package is not a bounded regular file.', { httpStatus: 409 })
    const priorBundle = object(JSON.parse(readFileSync(bundlePath, 'utf8')) as unknown, 'prior journal package')
    const scope = priorBundle.scope && typeof priorBundle.scope === 'object' ? priorBundle.scope as Record<string, unknown> : null
    if (priorBundle.version !== 2 || !scope || scope.device_id !== currentDevice) continue
    const resultPath = `${bundlePath}.result.json`
    if (!existsSync(resultPath)) continue
    const resultInfo = lstatSync(resultPath)
    if (resultInfo.isSymbolicLink() || !resultInfo.isFile() || resultInfo.size > 8 * 1024 * 1024) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'A prior journal receipt is not a bounded regular file.', { httpStatus: 409 })
    const receipt = object(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, 'prior journal receipt')
    keys(receipt, 'prior journal receipt', ['version', 'candidate_id', 'bundle_sha256', 'evidence', 'signature'])
    const payload = { version: receipt.version, candidate_id: receipt.candidate_id, bundle_sha256: receipt.bundle_sha256, evidence: receipt.evidence }
    const signature = string(receipt.signature, 'prior journal receipt.signature', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
    const expected = createHmac('sha256', config.setupSecret).update(stableRecoveryJson(payload), 'utf8').digest('hex')
    const actualBundleHash = createHash('sha256').update(stableRecoveryJson(priorBundle), 'utf8').digest('hex')
    if (!safeEqualHex(signature, expected) || payload.candidate_id !== candidate.candidate_id || payload.bundle_sha256 !== actualBundleHash) {
      throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'A prior till-journal receipt failed authentication; monotonic coverage cannot be established.', { httpStatus: 409 })
    }
    const priorEvidence = object(receipt.evidence, 'prior journal evidence')
    const priorAuthValue = priorEvidence.owner_authorization
    if (!priorAuthValue || typeof priorAuthValue !== 'object' || Array.isArray(priorAuthValue)) continue
    const priorAuth = priorAuthValue as Record<string, unknown>
    const priorSequence = Number(priorAuth.journal_last_sequence)
    const priorRows = Number(priorAuth.journal_row_count)
    if (!Number.isSafeInteger(priorSequence) || !Number.isSafeInteger(priorRows)) {
      throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'A prior owner-authorized till watermark is malformed; preserve it and resolve the conflict before importing another package.', { httpStatus: 409 })
    }
    if (currentSequence < priorSequence || currentRows < priorRows) {
      throw new BarLocalError('RECOVERY_JOURNAL_STALE', 'This package is older than the latest owner-authorized journal watermark already received for this till.', { httpStatus: 409 })
    }
    if (currentPackage === priorAuth.package_id && currentSignedPackageHash !== priorEvidence.bundle_sha256) {
      throw new BarLocalError('RECOVERY_JOURNAL_PACKAGE_REUSED', 'A till recovery package ID was reused with different signed bytes. Preserve the packages and request a fresh export.', { httpStatus: 409 })
    }
    if (currentSequence === priorSequence) {
      if (currentRows !== priorRows || currentJournalHash !== priorAuth.journal_sha256) {
        throw new BarLocalError('RECOVERY_JOURNAL_WATERMARK_CONFLICT', 'This package reuses a till journal sequence with different signed contents. Preserve both packages and reconcile the conflict.', { httpStatus: 409 })
      }
      if (currentPackage === priorAuth.package_id
          && (currentBundleHash !== priorAuth.bundle_sha256 || currentSignedPackageHash !== priorEvidence.bundle_sha256)) {
        throw new BarLocalError('RECOVERY_JOURNAL_PACKAGE_REUSED', 'A till recovery package ID was reused with different signed bytes. Preserve both packages and request a fresh export.', { httpStatus: 409 })
      }
    }
  }
}

async function refreshOwnerJournalCoverage(config: ServiceConfig, pool: Pool, candidate: RecoveryReplacementCandidate): Promise<JsonRecord> {
  const devices = (await pool.query(`SELECT id::text AS device_id, outlet_id::text AS outlet_id, status, journal_public_key_fingerprint
    FROM bar_local.devices WHERE business_id=$1::uuid ORDER BY id LIMIT 10001`, [candidate.business_id])).rows
  // Owner authorization alone proves only the included export. Current till
  // coverage additionally requires a post-fence nonce response, registered-key
  // signature and a durable local journal hold bound to those exact bytes.
  let includedEvidenceComplete = devices.length > 0 && devices.length <= 10000
  let importedPackageOperationsExact = true
  const latestByDevice = new Map<string, { sequence: number; row_count: number; journal_sha256: string; package_id: string; outlet_id: string; freshness_proof: Record<string, unknown> | null }>()
  const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'device-journals')
  let importedPackageCount = 0
  if (existsSync(directory)) {
    const dirInfo = lstatSync(directory)
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) includedEvidenceComplete = false
    else {
      const names = readdirSync(directory)
      const packagePattern = /^journal-[0-9a-f-]{36}-\d+-[0-9a-f]{64}\.json$/i
      const resultPattern = /^journal-[0-9a-f-]{36}-\d+-[0-9a-f]{64}\.json\.result\.json$/i
      if (names.some(file => !packagePattern.test(file) && !resultPattern.test(file))) includedEvidenceComplete = false
      const packages = names.filter(file => packagePattern.test(file))
      const packageSet = new Set(packages.map(file => `${file}.result.json`.toLowerCase()))
      if (names.some(file => resultPattern.test(file) && !packageSet.has(file.toLowerCase()))) includedEvidenceComplete = false
      const files = packages.slice(0, 1001)
      if (files.length > 1000) {
        includedEvidenceComplete = false
        importedPackageOperationsExact = false
      }
      for (const name of files.slice(0, 1000)) {
        try {
          const bundlePath = path.join(directory, name)
          const bundleInfo = lstatSync(bundlePath)
          if (bundleInfo.isSymbolicLink() || !bundleInfo.isFile() || bundleInfo.size > 32 * 1024 * 1024) throw new Error('Invalid package file.')
          const bundle = object(JSON.parse(readFileSync(bundlePath, 'utf8')) as unknown, 'stored till journal')
          const scope = object(bundle.scope, 'stored till journal.scope')
          const deviceId = uuid(scope.device_id, 'stored till journal.scope.device_id')
          if (bundle.version !== 2 || !bundle.owner_authorization) {
            includedEvidenceComplete = false
            importedPackageOperationsExact = false
            continue
          }
          const resultPath = `${bundlePath}.result.json`
          const receiptInfo = lstatSync(resultPath)
          if (receiptInfo.isSymbolicLink() || !receiptInfo.isFile() || receiptInfo.size > 8 * 1024 * 1024) throw new Error('Invalid receipt file.')
          const receipt = object(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, 'stored till journal receipt')
          keys(receipt, 'stored till journal receipt', ['version', 'candidate_id', 'bundle_sha256', 'evidence', 'signature'])
          const payload = { version: receipt.version, candidate_id: receipt.candidate_id, bundle_sha256: receipt.bundle_sha256, evidence: receipt.evidence }
          const signature = string(receipt.signature, 'stored till journal receipt.signature', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
          const expected = config.setupSecret ? createHmac('sha256', config.setupSecret).update(stableRecoveryJson(payload), 'utf8').digest('hex') : ''
          const bundleDigest = createHash('sha256').update(stableRecoveryJson(bundle), 'utf8').digest('hex')
          if (!config.setupSecret || !safeEqualHex(signature, expected) || receipt.candidate_id !== candidate.candidate_id
              || receipt.bundle_sha256 !== bundleDigest) throw new Error('The stored journal receipt is not authenticated.')
          const evidence = object(receipt.evidence, 'stored till journal evidence')
          const authorization = object(evidence.owner_authorization, 'stored owner authorization evidence')
          if (evidence.device_id !== deviceId || evidence.outlet_id !== scope.outlet_id
              || evidence.ledger_reconciliation !== 'all_included_operations_match'
              || !Array.isArray(evidence.operations) || evidence.operations.some((operation) => {
                if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return true
                const row = operation as Record<string, unknown>
                return row.state !== 'exact_candidate_ledger_match' || !['committed', 'refused'].includes(String(row.candidate_status))
              })) throw new Error('The imported operations are not all exact terminal ledger outcomes.')
          const sequence = Number(authorization.journal_last_sequence)
          const rowCount = Number(authorization.journal_row_count)
          const journalHash = string(authorization.journal_sha256, 'stored owner authorization journal_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
          const packageId = uuid(authorization.package_id, 'stored owner authorization package_id')
          if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(rowCount) || rowCount < 0
              || authorization.bundle_sha256 !== (bundle.owner_authorization as Record<string, unknown>).bundle_sha256) throw new Error('The owner-authorized journal watermark is malformed or does not match this package.')
          importedPackageCount += 1
          const freshnessProof = evidence.freshness_proof && typeof evidence.freshness_proof === 'object' && !Array.isArray(evidence.freshness_proof)
            ? evidence.freshness_proof as Record<string, unknown> : null
          const challenge = bundle.freshness && typeof bundle.freshness === 'object' && !Array.isArray(bundle.freshness)
            ? (bundle.freshness as Record<string, unknown>).challenge : null
          const rawWatermark = bundle.freshness && typeof bundle.freshness === 'object' && !Array.isArray(bundle.freshness)
            ? (bundle.freshness as Record<string, unknown>).raw_journal_watermark : null
          const holdValue = bundle.freshness && typeof bundle.freshness === 'object' && !Array.isArray(bundle.freshness)
            ? (bundle.freshness as Record<string, unknown>).hold : null
          const challengeRecord = challenge && typeof challenge === 'object' && !Array.isArray(challenge) ? challenge as Record<string, unknown> : null
          const rawRecord = rawWatermark && typeof rawWatermark === 'object' && !Array.isArray(rawWatermark) ? rawWatermark as Record<string, unknown> : null
          const holdRecord = holdValue && typeof holdValue === 'object' && !Array.isArray(holdValue) ? holdValue as Record<string, unknown> : null
          if (freshnessProof && (evidence.signature_verified !== true
              || freshnessProof.bundle_sha256 !== bundleDigest || freshnessProof.device_id !== deviceId
              || freshnessProof.outlet_id !== scope.outlet_id || freshnessProof.package_id !== packageId
              || freshnessProof.journal_last_sequence !== sequence || freshnessProof.journal_row_count !== rowCount
              || freshnessProof.journal_sha256 !== journalHash
              || freshnessProof.challenge_id !== challengeRecord?.challenge_id
              || freshnessProof.nonce_sha256 !== createHash('sha256').update(String(challengeRecord?.nonce ?? '')).digest('hex')
              || freshnessProof.journal_key_fingerprint !== evidence.key_fingerprint
              || freshnessProof.challenge_issued_at !== challengeRecord?.issued_at
              || freshnessProof.challenge_expires_at !== challengeRecord?.expires_at
              || freshnessProof.response_signed_at !== bundle.exported_at
              || freshnessProof.hold_id !== holdRecord?.hold_id
              || freshnessProof.hold_committed_at !== holdRecord?.committed_at
              || freshnessProof.hold_committed !== true
              || holdRecord?.format !== 'bar-local-device-recovery-hold' || holdRecord?.version !== 1
              || holdRecord?.device_id !== deviceId || holdRecord?.outlet_id !== scope.outlet_id
              || holdRecord?.challenge_id !== challengeRecord?.challenge_id
              || Number(holdRecord?.last_sequence) !== sequence || Number(holdRecord?.row_count) !== rowCount
              || holdRecord?.journal_sha256 !== journalHash || holdRecord?.committed !== true
              || freshnessProof.provider_proof_sha256 !== challengeRecord?.provider_proof_sha256
              || freshnessProof.final_primary_lsn !== challengeRecord?.final_primary_lsn
              || challengeRecord?.candidate_id !== candidate.candidate_id
              || challengeRecord?.business_id !== candidate.business_id
              || challengeRecord?.authority_id !== candidate.authority_id
              || Number(challengeRecord?.authority_epoch) !== candidate.authority_epoch
              || challengeRecord?.device_id !== deviceId || challengeRecord?.outlet_id !== scope.outlet_id
              || challengeRecord?.journal_key_fingerprint !== evidence.key_fingerprint
              || Number(rawRecord?.last_sequence) !== sequence || Number(rawRecord?.row_count) !== rowCount
              || rawRecord?.journal_sha256 !== journalHash)) throw new Error('The device-signed freshness receipt does not match its exact imported package and watermark.')
          const prior = latestByDevice.get(deviceId)
          if (prior && prior.sequence === sequence && (prior.row_count !== rowCount || prior.journal_sha256 !== journalHash)) {
            throw new Error('Conflicting packages reused a till journal sequence with different signed contents.')
          }
          const priorFreshnessAt = Date.parse(String(prior?.freshness_proof?.response_signed_at ?? ''))
          const currentFreshnessAt = Date.parse(String(freshnessProof?.response_signed_at ?? ''))
          const currentProofIsNewer = Number.isFinite(currentFreshnessAt) && (!Number.isFinite(priorFreshnessAt) || currentFreshnessAt > priorFreshnessAt)
          if (!prior || sequence > prior.sequence || (sequence === prior.sequence && currentProofIsNewer)) latestByDevice.set(deviceId, {
            sequence, row_count: rowCount, journal_sha256: journalHash, package_id: packageId, outlet_id: String(scope.outlet_id), freshness_proof: freshnessProof
          })
        } catch {
          includedEvidenceComplete = false
          importedPackageOperationsExact = false
        }
      }
    }
  } else includedEvidenceComplete = false
  const coverage = devices.map((device: Record<string, unknown>) => {
    const id = String(device.device_id)
    const latest = latestByDevice.get(id)
    const identityValid = latest && latest.outlet_id === String(device.outlet_id) && ['active', 'revoked'].includes(String(device.status))
    if (!identityValid) includedEvidenceComplete = false
    const freshness = latest?.freshness_proof
    const freshnessValid = Boolean(identityValid && freshness && freshness.device_id === id
      && freshness.outlet_id === String(device.outlet_id)
      && freshness.journal_key_fingerprint === device.journal_public_key_fingerprint
      && Number(freshness.journal_last_sequence) === latest?.sequence
      && Number(freshness.journal_row_count) === latest?.row_count
      && freshness.journal_sha256 === latest?.journal_sha256)
    if (!freshnessValid) includedEvidenceComplete = false
    return { device_id: id, outlet_id: String(device.outlet_id), registered_status: String(device.status),
      owner_authorized_watermark: latest ? { last_sequence: latest.sequence, row_count: latest.row_count, journal_sha256: latest.journal_sha256, package_id: latest.package_id } : null,
      latest_device_watermark_proof: freshnessValid ? freshness : null,
      state: freshnessValid ? 'device_signed_current_watermark_and_exact_terminal_outcomes' : identityValid ? 'freshness_proof_missing_or_invalid' : 'missing_or_unverified_device_journal' }
  })
  const unresolved = (await pool.query(`SELECT operation_id FROM bar_local.operations
    WHERE authority_id=$1::uuid AND business_id=$2::uuid AND status='executing' LIMIT 1`,
  [candidate.authority_id, candidate.business_id])).rows.length > 0
  if (unresolved) includedEvidenceComplete = false
  const freshnessCoverageComplete = includedEvidenceComplete && importedPackageCount > 0 && importedPackageOperationsExact && !unresolved
      && devices.length > 0 && devices.length <= 10000 && coverage.every(item => item.state === 'device_signed_current_watermark_and_exact_terminal_outcomes')
  let freshnessCompletionSha256: string | null = null
  if (freshnessCoverageComplete && candidate.state === 'fenced_reconciliation') {
    try {
      const completion = await persistOfflineTillFreshnessCompletion({ config, candidate,
        registeredDevices: devices.map((device: Record<string, unknown>) => ({ device_id: String(device.device_id), outlet_id: String(device.outlet_id), journal_key_fingerprint: String(device.journal_public_key_fingerprint ?? '') })),
        proofs: coverage.map(item => item.latest_device_watermark_proof as Record<string, unknown>) })
      freshnessCompletionSha256 = completion.sha256
      await updateOfflineRecoveryJournalCoverage({ config, candidate, deviceJournals: 'reconciled', pendingOperations: 'reconciled', freshnessCompletionSha256 })
    } catch {
      includedEvidenceComplete = false
      await updateOfflineRecoveryJournalCoverage({ config, candidate, deviceJournals: 'unknown', pendingOperations: 'unknown' })
    }
  } else if (freshnessCoverageComplete && candidate.state === 'activation_pending') {
    try {
      const completion = await readOfflineTillFreshnessCompletion(config, candidate)
      const savedProofs = completion.record.device_freshness_proofs
      const currentProofs = coverage.map(item => item.latest_device_watermark_proof).sort((left, right) => String((left as Record<string, unknown>).device_id).localeCompare(String((right as Record<string, unknown>).device_id)))
      if (stableRecoveryJson(savedProofs) !== stableRecoveryJson(currentProofs)) throw new Error('The activation-pending completion no longer matches the current signed till set.')
      freshnessCompletionSha256 = completion.sha256
      await updateOfflineRecoveryJournalCoverage({ config, candidate, deviceJournals: 'reconciled', pendingOperations: 'reconciled', freshnessCompletionSha256 })
    } catch {
      includedEvidenceComplete = false
      await updateOfflineRecoveryJournalCoverage({ config, candidate, deviceJournals: 'unknown', pendingOperations: 'unknown' })
    }
  } else await updateOfflineRecoveryJournalCoverage({ config, candidate, deviceJournals: 'unknown', pendingOperations: 'unknown' })
  const proven = Boolean(freshnessCompletionSha256)
  return { expected_registered_device_count: devices.length, imported_owner_authorized_package_count: importedPackageCount,
    devices: coverage,
    included_package_evidence_complete: includedEvidenceComplete,
    all_imported_package_operations_match_candidate_ledger: importedPackageCount > 0 && importedPackageOperationsExact,
    latest_device_watermarks_proven: proven,
    freshness_completion_sha256: freshnessCompletionSha256,
    device_journals: proven ? 'reconciled' : 'unknown',
    pending_operations: proven ? 'reconciled' : 'unknown',
    unresolved_executing_operations: unresolved,
    complete: false,
    promotion_ready: false,
    limitation: proven
      ? 'Every registered till supplied a device-signed post-fence watermark and durable journal hold, and all included operations match the candidate ledger. External-file coverage and final PostgreSQL WAL promotion checks remain separate gates.'
      : 'Included owner-authorized packages and operation matches are not enough. At least one registered till lacks a valid current device-signed watermark after the external old-host fence; preserve the candidate and keep promotion blocked.' }
}

function hasAuthenticatedPersistedOwnerPackage(config: ServiceConfig, candidate: ReplacementJournalCandidate, bundle: Record<string, unknown>): JsonRecord | null {
  const scope = object(bundle.scope, 'device journal scope')
  const sequence = object(bundle.sequence, 'device journal sequence')
  const deviceId = uuid(scope.device_id, 'device journal scope.device_id')
  const compactLast = Number(sequence.last)
  if (!Number.isSafeInteger(compactLast) || compactLast < 0 || !config.setupSecret) return null
  const bundleHash = createHash('sha256').update(stableRecoveryJson(bundle), 'utf8').digest('hex')
  const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'device-journals')
  const file = path.join(directory, `journal-${deviceId}-${compactLast}-${bundleHash}.json`)
  if (!existsSync(file)) return null
  const info = lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile() || info.size > 32 * 1024 * 1024
      || createHash('sha256').update(stableRecoveryJson(JSON.parse(readFileSync(file, 'utf8'))), 'utf8').digest('hex') !== bundleHash) {
    throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The exact previously imported encrypted package changed; no saved operation was replayed.', { httpStatus: 409 })
  }
  const resultPath = `${file}.result.json`
  const resultInfo = lstatSync(resultPath)
  if (resultInfo.isSymbolicLink() || !resultInfo.isFile() || resultInfo.size > 8 * 1024 * 1024) {
    throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The exact package has no authenticated reconciliation receipt; no saved operation was replayed.', { httpStatus: 409 })
  }
  const receipt = object(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, 'persisted journal receipt')
  keys(receipt, 'persisted journal receipt', ['version', 'candidate_id', 'bundle_sha256', 'evidence', 'signature'])
  const payload = { version: receipt.version, candidate_id: receipt.candidate_id, bundle_sha256: receipt.bundle_sha256, evidence: receipt.evidence }
  const signature = string(receipt.signature, 'persisted journal receipt.signature', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const expected = createHmac('sha256', config.setupSecret).update(stableRecoveryJson(payload), 'utf8').digest('hex')
  if (!safeEqualHex(signature, expected) || receipt.candidate_id !== candidate.candidate_id || receipt.bundle_sha256 !== bundleHash) {
    throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The saved owner authorization receipt is invalid; no saved operation was replayed.', { httpStatus: 409 })
  }
  const evidence = object(receipt.evidence, 'persisted journal evidence')
  const authorization = object(evidence.owner_authorization, 'persisted owner authorization')
  const incomingAuthorization = object(bundle.owner_authorization, 'owner authorization')
  if (evidence.device_id !== deviceId || authorization.package_id !== incomingAuthorization.package_id
      || authorization.bundle_sha256 !== incomingAuthorization.bundle_sha256
      || authorization.journal_sha256 !== incomingAuthorization.journal_sha256
      || Number(authorization.journal_last_sequence) !== Number(incomingAuthorization.journal_last_sequence)
      || Number(authorization.journal_row_count) !== Number(incomingAuthorization.journal_row_count)) {
    throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The owner authorization does not match the previously accepted package; no saved operation was replayed.', { httpStatus: 409 })
  }
  return evidence
}

function persistReplacementJournalEvidence(config: ServiceConfig, candidate: ReplacementJournalCandidate,
  bundle: Record<string, unknown>, evidence: JsonRecord): string {
  if (bundle.version === 2 && !config.setupSecret) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'Protected recovery evidence signing is unavailable; the encrypted journal was not imported.', { httpStatus: 503 })
  if (bundle.version === 2) assertOwnerRecoveryWatermarkMonotonic(config, candidate, evidence)
  const root = path.join(candidate.candidate_data_dir, '.bar-recovery')
  const rootStat = lstatSync(root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The protected candidate recovery folder is not a regular directory.', { httpStatus: 409 })
  const journalDirectory = path.join(root, 'device-journals')
  mkdirSync(journalDirectory, { recursive: true, mode: 0o700 })
  const directoryStat = lstatSync(journalDirectory)
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The signed journal evidence folder is not a regular directory.', { httpStatus: 409 })
  const sequence = object(evidence.sequence, 'journal evidence sequence')
  const lastSequence = Number(sequence.last)
  if (!Number.isSafeInteger(lastSequence) || lastSequence < 0) throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The signed journal returned an invalid sequence watermark.', { httpStatus: 409 })
  const deviceId = uuid(evidence.device_id, 'journal evidence device_id')
  const bundleHash = string(evidence.bundle_sha256, 'journal evidence bundle_sha256', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
  const file = path.join(journalDirectory, `journal-${deviceId}-${lastSequence}-${bundleHash}.json`)
  const body = Buffer.from(JSON.stringify(bundle), 'utf8')
  const writeAtomic = (target: string, content: Buffer, authenticatedReplacement = false): void => {
    if (existsSync(target)) {
      const info = lstatSync(target)
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'This signed journal evidence path is not a regular file.', { httpStatus: 409 })
      }
      if (info.size === content.length && readFileSync(target).equals(content)) return
      if (!authenticatedReplacement) {
        throw new BarLocalError('IDEMPOTENCY_CONFLICT', 'This signed journal evidence identity already exists with different bytes.', { httpStatus: 409 })
      }
    }
    const temporary = `${target}.${randomUUID()}.tmp`
    let fd: number | undefined
    try {
      fd = openSync(temporary, 'wx', 0o600)
      writeFileSync(fd, content)
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      renameSync(temporary, target)
      if (process.platform !== 'win32') {
        const directoryFd = openSync(journalDirectory, 'r')
        try { fsyncSync(directoryFd) } finally { closeSync(directoryFd) }
      }
    } catch (error) {
      if (fd !== undefined) { try { closeSync(fd) } catch {} }
      try { unlinkSync(temporary) } catch {}
      throw error
    }
  }
  writeAtomic(file, body)
  if (bundle.version === 2) {
    const payload = { version: 1, candidate_id: candidate.candidate_id, bundle_sha256: bundleHash, evidence }
    const signature = createHmac('sha256', config.setupSecret as string).update(stableRecoveryJson(payload), 'utf8').digest('hex')
    const resultFile = `${file}.result.json`
    if (existsSync(resultFile)) {
      const oldInfo = lstatSync(resultFile)
      if (oldInfo.isSymbolicLink() || !oldInfo.isFile() || oldInfo.size > 8 * 1024 * 1024) {
        throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The prior signed journal receipt is not a bounded regular file.', { httpStatus: 409 })
      }
      const old = object(JSON.parse(readFileSync(resultFile, 'utf8')) as unknown, 'prior journal receipt')
      keys(old, 'prior journal receipt', ['version', 'candidate_id', 'bundle_sha256', 'evidence', 'signature'])
      const oldPayload = { version: old.version, candidate_id: old.candidate_id, bundle_sha256: old.bundle_sha256, evidence: old.evidence }
      const oldSignature = string(old.signature, 'prior journal receipt.signature', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
      const oldExpected = createHmac('sha256', config.setupSecret as string).update(stableRecoveryJson(oldPayload), 'utf8').digest('hex')
      if (!safeEqualHex(oldSignature, oldExpected) || oldPayload.candidate_id !== candidate.candidate_id || oldPayload.bundle_sha256 !== bundleHash) {
        throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The prior journal receipt is not authenticated for this candidate and encrypted bundle.', { httpStatus: 409 })
      }
      const oldEvidence = object(oldPayload.evidence, 'prior journal evidence')
      const oldOperations = Array.isArray(oldEvidence.operations) ? oldEvidence.operations as Array<Record<string, unknown>> : []
      const nextOperations = Array.isArray(evidence.operations) ? evidence.operations as Array<Record<string, unknown>> : []
      const nextById = new Map(nextOperations.map(item => [String(item.operation_id), item]))
      if (oldOperations.length !== nextOperations.length || oldOperations.some(item => {
        const updated = nextById.get(String(item.operation_id))
        if (!updated) return true
        if (item.state === 'exact_candidate_ledger_match') return updated.state !== item.state
          || updated.candidate_status !== item.candidate_status || updated.outcome !== item.outcome
        if (updated.state === 'exact_candidate_ledger_match') return !['missing_from_candidate', 'unknown_candidate_operation_executing'].includes(String(item.state))
        return updated.state !== item.state || stableRecoveryJson(updated) !== stableRecoveryJson(item)
      })) {
        throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'The new reconciliation receipt would change or regress previously authenticated operation outcomes.', { httpStatus: 409 })
      }
    }
    writeAtomic(resultFile, Buffer.from(JSON.stringify({ ...payload, signature }), 'utf8'), true)
  }
  return file
}

function readProtectedCandidateFenceProof(candidate: ReplacementJournalCandidate): { bytes: Buffer; value: unknown } {
  const proofPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const info = lstatSync(proofPath)
  if (info.isSymbolicLink() || !info.isFile() || info.size > 64 * 1024) {
    throw new BarLocalError('RECOVERY_FENCE_PROOF_INVALID', 'The persisted external fence proof is not a bounded regular file.', { httpStatus: 409 })
  }
  const bytes = readFileSync(proofPath)
  let value: unknown
  try { value = JSON.parse(bytes.toString('utf8')) } catch {
    throw new BarLocalError('RECOVERY_FENCE_PROOF_INVALID', 'The persisted external fence proof is not valid JSON.', { httpStatus: 409 })
  }
  return { bytes, value }
}

export interface AppLogger {
  info?(record: JsonRecord): void
  error?(record: JsonRecord): void
}

export interface AppOptions {
  config: ServiceConfig
  pool: Pool
  logger?: AppLogger | null
  cloudSync?: CloudSyncController | null
  failover?: FailoverController | null
  cloudRecoveryAuthority?: CloudRecoveryAuthoritySignerProvider | null
  cloudRecoveryPackages?: CloudRecoveryPackageProvider | null
  cloudRecoverySessions?: CloudRecoveryServiceSessionProviderV1 | null
  cloudSyncLicence?: CloudSyncLicenceService | null
  cloudRecoveryCheckpointSessions?: CheckpointSessionProvider | null
  cloudRecoveryRuntime?: CloudRecoveryRuntimeProvider | null
  cloudRecoveryCutoffs?: DurableCloudRecoveryScheduleStoreV1 | null
  databaseWatchdog?: {
    snapshot(): {
      state: string
      attempts: number
      last_check_at: string | null
      last_started_at: string | null
      last_error_code: string | null
      disk: { state: string; free_bytes: number | null; volumes: unknown[] }
    }
  } | null
  requestRestart?: (() => void) | null
}

type AppContext = AppOptions

const RECOVERY_KIT_DIRECTORY = /^kit-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Accept only a direct, real directory copied by Electron into the
 * installer-protected import inbox. The service must never read an arbitrary
 * local path supplied by a renderer or another loopback process. */
async function resolveRecoveryImportDirectory(config: ServiceConfig, requestedPath: string): Promise<string> {
  const configuredRoot = config.recovery?.importStagingDir
  if (!configuredRoot) throw new BarLocalError('RECOVERY_IMPORT_UNAVAILABLE', 'The protected recovery import folder is not configured. Ask an administrator to repair this Bar service installation.', { httpStatus: 503 })
  if (!path.isAbsolute(requestedPath) || requestedPath.split(/[\\/]/).includes('..')) {
    throw new BarLocalError('RECOVERY_IMPORT_PATH_INVALID', 'Select a recovery kit from the protected recovery import folder. Relative paths and path traversal are refused.', { httpStatus: 400 })
  }
  const root = path.resolve(configuredRoot)
  const rootInfo = await lstat(root).catch(() => null)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) throw new BarLocalError('RECOVERY_IMPORT_UNAVAILABLE', 'The protected recovery import folder is missing or linked. No files were read.', { httpStatus: 503 })
  const rootReal = await realpath(root)
  if (rootReal.toLowerCase() !== root.toLowerCase()) throw new BarLocalError('RECOVERY_IMPORT_UNAVAILABLE', 'The protected recovery import folder resolves through a link. No files were read.', { httpStatus: 503 })
  const selected = path.resolve(requestedPath)
  const name = path.basename(selected)
  if (!RECOVERY_KIT_DIRECTORY.test(name) || path.dirname(selected).toLowerCase() !== rootReal.toLowerCase()) {
    throw new BarLocalError('RECOVERY_IMPORT_PATH_INVALID', 'The selected recovery kit must be one direct `kit-<UUID>` directory inside the protected recovery import folder.', { httpStatus: 400 })
  }
  const expectedPath = path.join(rootReal, name)
  const selectedInfo = await lstat(selected).catch(() => null)
  if (!selectedInfo?.isDirectory() || selectedInfo.isSymbolicLink()) throw new BarLocalError('RECOVERY_IMPORT_PATH_INVALID', 'The selected recovery kit is missing, not a directory, or linked.', { httpStatus: 400 })
  const selectedReal = await realpath(selected)
  if (selectedReal.toLowerCase() !== expectedPath.toLowerCase()) throw new BarLocalError('RECOVERY_IMPORT_PATH_INVALID', 'The selected recovery kit resolves outside its protected folder. No files were read.', { httpStatus: 400 })
  return selectedReal
}

interface SessionContext {
  device_id: string
  business_id: string
  outlet_id: string
  staff_id: string
  role: string
  capabilities: string[]
  display_name: string
}

interface AuthContext {
  token: string
  tokenHash: string
  deviceId: string
  context: SessionContext
}

interface StaffRecord {
  id: string
  display_name: string
  role: string
  capabilities: string[]
  pin_hash: string
  pin_salt: string
  pin_iterations: number
  status: string
  locked_until: string | null
}

interface DeviceRecord {
  device_id: string
  business_id: string
  outlet_id: string
  name: string
  platform: string
  status: string
}

interface SessionRecord {
  session_id: string
  expires_at: string
  authority_epoch: number
}

interface PairingRecord {
  device_id: string
  expires_in?: number
}

interface ApprovalRecord {
  approval_id: string
  expires_in: number
}

function signatureValue(error: unknown, key: 'code' | 'message' | 'cause'): unknown {
  return typeof error === 'object' && error !== null && key in error
    ? (error as Record<string, unknown>)[key]
    : undefined
}

function setupFingerprint(config: ServiceConfig): string | null {
  if (!config.http.tls) return null
  try {
    const certificate = new X509Certificate(readFileSync(config.http.tls.certFile))
    return certificate.fingerprint256.replaceAll(':', '').toLowerCase()
  } catch {
    return null
  }
}

function tokenHash(token: string): string {
  return sha256Hex(token)
}

function validatedJournalPublicKey(value: unknown): { pem: string; fingerprint: string } | null {
  if (value === undefined || value === null) return null
  const pem = string(value, 'journal_public_key', { min: 80, max: 4096, trim: true })
  try {
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Unsupported public-key algorithm.')
    const der = key.export({ format: 'der', type: 'spki' })
    return { pem: key.export({ format: 'pem', type: 'spki' }).toString(), fingerprint: createHash('sha256').update(der).digest('hex') }
  } catch {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The device journal key must be a valid Ed25519 public key.', { httpStatus: 400 })
  }
}

function newSessionToken(): string {
  return `bls_${randomBytes(32).toString('base64url')}`
}

function newDeviceToken(): string {
  return `bld_${randomBytes(32).toString('base64url')}`
}

function pairingCode(): string {
  return String(randomInt(0, 100000000)).padStart(8, '0')
}

function normalizeStaff(staff: StaffRecord): JsonRecord {
  return {
    staff_id: staff.id,
    display_name: staff.display_name,
    role: staff.role,
    capabilities: staff.capabilities
  }
}

async function authenticate(ctx: AppContext, req: IncomingMessage): Promise<AuthContext> {
  const token = bearerToken(req)
  const deviceId = deviceIdHeader(req)
  if (!token || !deviceId) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'A bearer session token and X-Bar-Device-Id header are required.', { httpStatus: 401 })
  }
  if (!UUID_RE.test(deviceId)) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The device header is not a valid identity.', { httpStatus: 401 })
  }
  const result = await query(ctx.pool, 'SELECT to_jsonb(bar_local.service_session($1,$2)) AS result', [tokenHash(token), deviceId])
  const context = result.rows[0]?.result as SessionContext | undefined
  if (!context) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The local session is invalid.', { httpStatus: 401 })
  }
  return {
    token,
    tokenHash: tokenHash(token),
    deviceId,
    context
  }
}

async function loadStaff(pool: Pool, businessId: string, staffId: string): Promise<StaffRecord | null> {
  return callFunction<StaffRecord>(pool, 'bar_local.service_staff', [
    { value: businessId, cast: 'uuid' },
    { value: staffId, cast: 'uuid' }
  ])
}

function lockDetails(staff: StaffRecord | null): { locked_until: string; retry_after_seconds: number } | null {
  const lockedUntil = staff?.locked_until ? new Date(staff.locked_until) : null
  if (!lockedUntil || Number.isNaN(lockedUntil.getTime()) || lockedUntil.getTime() <= Date.now()) return null
  return {
    locked_until: lockedUntil.toISOString(),
    retry_after_seconds: Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000))
  }
}

function assertNotLocked(staff: StaffRecord | null): void {
  const details = lockDetails(staff)
  if (details) {
    throw new BarLocalError('ACCOUNT_LOCKED', 'This operator is temporarily locked after repeated credential failures.', {
      httpStatus: 429,
      details
    })
  }
}

async function recordLoginOutcome(pool: Pool, staffId: string, success: boolean): Promise<void> {
  await callFunction(pool, 'bar_local.service_login_outcome', [
    { value: staffId, cast: 'uuid' },
    { value: success }
  ])
}

async function resolveApprover(ctx: AppContext,auth: AuthContext,pin: string,capability: string,staffId: string|null,assertWriteAuthority:()=>void): Promise<StaffRecord> {
  const candidates=await callFunction<StaffRecord[]>(ctx.pool,'bar_local.service_approval_candidates',[
    {value:auth.tokenHash},{value:auth.deviceId,cast:'uuid'},{value:capability},{value:staffId,cast:'uuid'}
  ])??[]
  if(candidates.length>128)throw new BarLocalError('APPROVAL_INVALID','This business requires a named approver selection; PIN-only lookup is limited to 128 eligible identities.',{httpStatus:409})
  const matches: StaffRecord[]=[]
  for(let offset=0;offset<candidates.length;offset+=4){
    const group=await Promise.all(candidates.slice(offset,offset+4).map(async staff=>({staff,valid:await verifyPinAsync(pin,staff)})))
    for(const item of group)if(item.valid)matches.push(item.staff)
  }
  if(candidates.length===0)await verifyPinAsync(pin,{pin_hash:'00'.repeat(32),pin_salt:'5a'.repeat(16),pin_iterations:ctx.config.security.pinIterations})
  if(matches.length!==1){
    if(staffId&&candidates.length===1){assertWriteAuthority();await recordLoginOutcome(ctx.pool,candidates[0]!.id,false)}
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID,
      matches.length>1?'More than one operator uses this PIN. Authorised approvers need distinct PINs or an explicit named approval.':'No active authorised approver matched that PIN.',{httpStatus:401})
  }
  const staff=matches[0]!
  assertNotLocked(staff)
  if(!staff.capabilities.includes(capability))throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED,'This operator cannot approve this action.',{httpStatus:403})
  assertWriteAuthority()
  await recordLoginOutcome(ctx.pool,staff.id,true)
  return staff
}

function clientKey(req: IncomingMessage): string {
  return `${req.socket.remoteAddress || 'unknown'}`
}

export function createApp(options: AppOptions) {
  const { config, pool, logger = null, cloudSync = null, failover = null } = options
  const fingerprint = setupFingerprint(config)
  const setupLimiter: RateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 })
  const handleAdmin = createAdminHandler(authenticate, {
    cloudSync,
    failover,
    cloudRecoveryAuthority: options.cloudRecoveryAuthority,
    cloudRecoveryPackages: options.cloudRecoveryPackages,
    cloudRecoverySessions: options.cloudRecoverySessions,
    cloudSyncLicence: options.cloudSyncLicence,
    cloudRecoveryCheckpointSessions: options.cloudRecoveryCheckpointSessions,
    cloudRecoveryRuntime: options.cloudRecoveryRuntime,
    cloudRecoveryCutoffs: options.cloudRecoveryCutoffs,
    assertWriteAuthority: requireWriteAuthority,
    requestRestart: options.requestRestart
  })
  const sessionLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const recoveryReplayLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const ownerRecoveryLimiter: RateLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 5 })
  const replacementChallengeLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const pairingLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const approvalLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const managePinLimiter: RateLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 })
  const selfPinChangeLimiter: RateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 })
  let offlineImportInProgress = false
  let offlineImportCommitted = false
  /** The recovery bundle passphrase is retained only by the in-flight task's
   * closure; status responses contain no key material. */
  let offlineImportJob: { id: string; request_id: string; request_sha256: string; status: 'running' | 'succeeded' | 'failed'; result?: Record<string, unknown>; error?: string } | null = null

  async function setupOwner(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if (!isLoopbackRequest(req)) {
      throw new BarLocalError('SETUP_LOCAL_ONLY', 'First-owner commissioning is only available from the local machine.', { httpStatus: 403 })
    }
    if (!config.setupSecret) {
      throw new BarLocalError('SETUP_UNAVAILABLE', 'No local setup secret is provisioned on this service.', { httpStatus: 503 })
    }
    setupLimiter.check(clientKey(req))
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', [
      'setup_secret', 'provisioning_id', 'device_token', 'business_name', 'outlet_name', 'owner_name', 'pin',
      'currency', 'timezone', 'device_name', 'device_platform', 'business_profile', 'owner_email', 'owner_password', 'journal_public_key'
    ])
    const setupSecret = string(body.setup_secret, 'setup_secret', { min: 16, max: 200 })
    const provisioningId = uuid(body.provisioning_id, 'provisioning_id')
    const deviceToken = string(body.device_token, 'device_token', { min: 40, max: 100, pattern: /^bld_[A-Za-z0-9_-]+$/ })
    const businessName = string(body.business_name, 'business_name', { min: 1, max: 200, trim: true })
    const outletName = string(body.outlet_name, 'outlet_name', { min: 1, max: 120, trim: true })
    const ownerName = string(body.owner_name, 'owner_name', { min: 1, max: 120, trim: true })
    let ownerEmail: string
    let ownerPassword: string
    try {
      ownerEmail = normalizeOwnerEmail(body.owner_email)
      ownerPassword = assertOwnerPassword(body.owner_password, 'owner_password')
    } catch (error) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, error instanceof Error ? error.message : 'The owner email or password is invalid.', { httpStatus: 400 })
    }
    const ownerPin = validatePin(body.pin)
    const currency = body.currency === undefined ? 'BWP' : string(body.currency, 'currency', { min: 3, max: 3, pattern: CURRENCY_RE })
    if (!SUPPORTED_COMMISSIONING_CURRENCIES.has(currency)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `Unsupported currency ${currency}. Supported market currencies: BWP, ZAR, USD.`, { httpStatus: 400 })
    }
    const timezone = body.timezone === undefined ? 'Africa/Gaborone' : string(body.timezone, 'timezone', { min: 1, max: 80, pattern: TIMEZONE_RE })
    const deviceName = string(body.device_name, 'device_name', { min: 1, max: 120, trim: true })
    const devicePlatform = body.device_platform === undefined
      ? 'modern'
      : enumeration(body.device_platform, 'device_platform', ['modern', 'legacy'])
    const journalKey = validatedJournalPublicKey(body.journal_public_key)
    const rawBusinessProfile = body.business_profile === undefined ? {} : object(body.business_profile, 'business_profile')
    keys(rawBusinessProfile, 'business_profile', ['company_name', 'address', 'city', 'country', 'phone', 'email', 'website', 'vat_number'])
    const businessProfile: Record<string, string> = {}
    for (const [field, max] of Object.entries({ company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80 })) {
      if (rawBusinessProfile[field] !== undefined) businessProfile[field] = string(rawBusinessProfile[field], `business_profile.${field}`, { min: 0, max, trim: true })
    }
    if (!safeEqualHex(sha256Hex(setupSecret), sha256Hex(config.setupSecret))) {
      throw new BarLocalError('SETUP_SECRET_INVALID', 'The local setup secret is invalid.', { httpStatus: 401 })
    }
    const authorityId = randomUUID()
    const businessId = randomUUID()
    const outletId = randomUUID()
    const verifier = hashPin(ownerPin, config.security.pinIterations)
    const passwordVerifier = await hashOwnerPassword(ownerPassword)
    const setupRequestIdentity: unknown[] = [
      setupSecret, businessName, outletName, ownerName,
      sha256Hex(`${deviceToken}:${ownerPin}`), currency, timezone, deviceName,
      devicePlatform, config.http.tls ? fingerprint : null, businessProfile, ownerEmail, ownerPassword,
    ]
    if (journalKey) setupRequestIdentity.push(journalKey.fingerprint)
    const requestHash = createHmac('sha256', setupSecret).update(JSON.stringify(setupRequestIdentity)).digest('hex')
    requireWriteAuthority()
    const result = await callFunction<JsonRecord>(pool, 'bar_local.commission_owner_credentials_profile_recoverable', [
      { value: provisioningId, cast: 'uuid' },
      { value: requestHash },
      { value: tokenHash(deviceToken) },
      { value: authorityId, cast: 'uuid' },
      { value: businessId, cast: 'uuid' },
      { value: outletId, cast: 'uuid' },
      { value: businessName },
      { value: outletName },
      { value: ownerName },
      { value: verifier.pin_hash },
      { value: verifier.pin_salt },
      { value: verifier.pin_iterations },
      { value: sha256Hex(setupSecret) },
      { value: currency },
      { value: timezone },
      { value: deviceName },
      { value: devicePlatform },
      { value: fingerprint },
      { value: JSON.stringify(businessProfile), cast: 'jsonb' },
      { value: ownerEmail },
      { value: passwordVerifier.password_hash },
      { value: passwordVerifier.password_salt },
      { value: passwordVerifier.password_iterations }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no commissioning result.', { httpStatus: 500 })
    }
    if (journalKey && typeof result.device_id === 'string') {
      await callFunction<JsonRecord>(pool, 'bar_local.service_register_device_journal_key', [
        { value: result.device_id, cast: 'uuid' }, { value: tokenHash(deviceToken) },
        { value: journalKey.pem }, { value: journalKey.fingerprint }
      ])
    }
    setupLimiter.reset()
    sendJson(res, 201, {
      ok: true,
      outcome: 'commissioned_local',
      ...result,
      // The raw device credential is supplied and durably staged by the
      // client before dispatch; never return it from the service.
      cloud_status: 'integration_disabled'
    }, id)
  }

  async function replacementChallenge(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    replacementChallengeLimiter.check(clientKey(req))
    const body = await readJson(req, { limitBytes: 4096 })
    keys(body, 'body', ['device_id', 'client_nonce'])
    const deviceId = uuid(body.device_id, 'device_id')
    const clientNonce = string(body.client_nonce, 'client_nonce', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/i })
    requireWriteAuthority()
    const record = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_replacement_challenge', [
      { value: deviceId, cast: 'uuid' }
    ])
    const tokenHash = typeof record?.token_hash === 'string' ? record.token_hash : ''
    if (!record || !/^[a-f0-9]{64}$/.test(tokenHash) || record.device_status !== 'active') {
      throw new BarLocalError('REPLACEMENT_NOT_VERIFIED', 'This till is not an active device on this Bar.', { httpStatus: 404 })
    }
    const authorityEpoch = record.authority_epoch
    if (record.fenced !== false || record.in_recovery !== false || typeof authorityEpoch !== 'number'
        || !Number.isSafeInteger(authorityEpoch) || authorityEpoch < 1 || record.promoted_epoch !== authorityEpoch) {
      throw new BarLocalError('REPLACEMENT_NOT_VERIFIED', 'This Bar copy is not the promoted, unfenced active authority.', { httpStatus: 409 })
    }
    const socketAddress = String(req.socket.localAddress || '').toLowerCase().replace(/^::ffff:/, '')
    const socketPort = Number(req.socket.localPort)
    if (isIP(socketAddress) === 0 || !Number.isInteger(socketPort) || socketPort < 1 || socketPort > 65535) {
      throw new BarLocalError('REPLACEMENT_NOT_VERIFIED', 'The service could not bind this challenge to its listening endpoint.', { httpStatus: 503 })
    }
    const proof = {
      client_nonce: clientNonce,
      device_id: record.device_id,
      authority_id: record.authority_id,
      business_id: record.business_id,
      outlet_id: record.outlet_id,
      server_address: socketAddress,
      server_port: socketPort,
      server_fingerprint: fingerprint
    }
    const signature = createHmac('sha256', Buffer.from(tokenHash, 'hex')).update(JSON.stringify(proof), 'utf8').digest('hex')
    sendJson(res, 200, { ok: true, proof, signature }, id)
  }

  async function createSession(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    sessionLimiter.check(clientKey(req))
    const rawDeviceToken = deviceTokenHeader(req)
    if (!rawDeviceToken || rawDeviceToken.length < 20 || rawDeviceToken.length > 200) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'A paired device token is required to start a session.', { httpStatus: 401 })
    }
    const device = await callFunction<DeviceRecord>(pool, 'bar_local.service_device', [{ value: tokenHash(rawDeviceToken) }])
    if (!device) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'This device is not paired with the local authority.', { httpStatus: 401 })
    }
    if (device.status !== 'active') {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.DEVICE_REVOKED, 'This device has been revoked.', { httpStatus: 401 })
    }
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['staff_id', 'pin', 'outlet_id', 'email', 'password', 'display_name'])
    const outletId = body.outlet_id === undefined ? device.outlet_id : uuid(body.outlet_id, 'outlet_id')
    let staff: StaffRecord | null = null
    let ownerPasswordHash: string | null = null
    if (body.email !== undefined || body.password !== undefined) {
      if (body.staff_id !== undefined || body.pin !== undefined || typeof body.email !== 'string' || typeof body.password !== 'string') {
        await dummyOwnerPasswordVerify(body.password)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The owner email or password is invalid.', { httpStatus: 401 })
      }
      let email = ''
      try { email = normalizeOwnerEmail(body.email) } catch { await dummyOwnerPasswordVerify(body.password) }
      const credential = email ? await callFunction<JsonRecord>(pool, 'bar_local.service_owner_credential', [
        { value: device.business_id, cast: 'uuid' }, { value: email }
      ]) : null
      if (!credential || credential.role !== 'owner' || typeof credential.staff_id !== 'string') {
        await dummyOwnerPasswordVerify(body.password)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The owner email or password is invalid.', { httpStatus: 401 })
      }
      staff = {
        id: credential.staff_id,
        display_name: String(credential.display_name ?? ''),
        role: String(credential.role),
        capabilities: Array.isArray(credential.capabilities) ? credential.capabilities.map(String) : [],
        pin_hash: '', pin_salt: '', pin_iterations: config.security.pinIterations,
        status: String(credential.status ?? ''),
        locked_until: typeof credential.locked_until === 'string' ? credential.locked_until : null
      }
      assertNotLocked(staff)
      if (staff.status !== 'active' || !await verifyOwnerPassword(body.password, credential)) {
        requireWriteAuthority()
        await recordLoginOutcome(pool, staff.id, false)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The owner email or password is invalid.', { httpStatus: 401 })
      }
      requireWriteAuthority()
      await recordLoginOutcome(pool, staff.id, true)
      ownerPasswordHash = String(credential.password_hash)
    } else {
      const suppliedPin = validatePin(body.pin)
      let staffId: string
      if (body.display_name !== undefined && body.staff_id !== undefined) {
        dummyPinVerify(suppliedPin, config.security.pinIterations)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The operator credential is invalid.', { httpStatus: 401 })
      }
      if (body.display_name !== undefined) {
        // Front-door staff sign-in by name: resolve exactly one active staff
        // record in this device's business, then run the identical PIN flow.
        const displayName = typeof body.display_name === 'string' ? body.display_name.trim() : ''
        if (!displayName || displayName.length > 120) {
          dummyPinVerify(suppliedPin, config.security.pinIterations)
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The operator credential is invalid.', { httpStatus: 401 })
        }
        const resolved = await callFunction<string | null>(pool, 'bar_local.service_staff_id_by_name', [
          { value: device.business_id, cast: 'uuid' }, { value: displayName }
        ])
        if (!resolved) {
          dummyPinVerify(suppliedPin, config.security.pinIterations)
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The operator credential is invalid.', { httpStatus: 401 })
        }
        staffId = resolved
      } else {
        staffId = uuid(body.staff_id, 'staff_id')
      }
      staff = await loadStaff(pool, device.business_id, staffId)
      if (!staff || staff.status !== 'active') {
        dummyPinVerify(suppliedPin, config.security.pinIterations)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The operator credential is invalid.', { httpStatus: 401 })
      }
      assertNotLocked(staff)
      const ownerUsesPassword = staff.role === 'owner' && !config.training && !!await callFunction<JsonRecord>(pool, 'bar_local.service_owner_credential_by_staff', [
        { value: device.business_id, cast: 'uuid' }, { value: staff.id, cast: 'uuid' }
      ])
      if (ownerUsesPassword || !verifyPin(suppliedPin, staff)) {
        requireWriteAuthority()
        await recordLoginOutcome(pool, staff.id, false)
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The operator credential is invalid.', { httpStatus: 401 })
      }
      requireWriteAuthority()
      await recordLoginOutcome(pool, staff.id, true)
    }
    const sessionToken = newSessionToken()
    const sessionArgs = [
      { value: staff.id, cast: 'uuid' },
      { value: device.device_id, cast: 'uuid' },
      { value: outletId, cast: 'uuid' },
      { value: tokenHash(sessionToken) },
      { value: config.security.sessionTtlSeconds }
    ]
    if (ownerPasswordHash !== null) sessionArgs.push({ value: ownerPasswordHash })
    requireWriteAuthority()
    const session = await callFunction<SessionRecord>(pool, ownerPasswordHash !== null ? 'bar_local.service_create_owner_session' : 'bar_local.service_create_session', sessionArgs)
    if (!session) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no session.', { httpStatus: 500 })
    }
    sendJson(res, 201, {
      ok: true,
      session_token: sessionToken,
      session_id: session.session_id,
      expires_at: session.expires_at,
      authority_epoch: session.authority_epoch,
      business_id: device.business_id,
      outlet_id: outletId,
      device: { device_id: device.device_id, name: device.name, platform: device.platform },
      staff: normalizeStaff(staff)
    }, id)
  }

  async function staffRoster(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    if (!auth.context.capabilities.includes('pos.view')) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'The signed-in staff member cannot view the operator roster.', { httpStatus: 403 })
    }
    const rows = await callFunction<unknown>(ctx.pool, 'bar_local.service_staff_roster', [
      { value: auth.tokenHash }, { value: auth.deviceId, cast: 'uuid' }
    ])
    if (!Array.isArray(rows)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The staff roster could not be verified.', { httpStatus: 500 })
    }
    sendJson(res, 200, { ok: true, staff: rows }, id)
  }

  async function ownerPasswordChange(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['current_password', 'new_password'])
    let currentPassword: string
    let newPassword: string
    try {
      currentPassword = assertOwnerPassword(body.current_password, 'current_password')
      newPassword = assertOwnerPassword(body.new_password, 'new_password')
    } catch (error) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, error instanceof Error ? error.message : 'The owner password is invalid.', { httpStatus: 400 })
    }
    const credential = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_owner_credential_by_staff', [
      { value: auth.context.business_id, cast: 'uuid' }, { value: auth.context.staff_id, cast: 'uuid' }
    ])
    if (auth.context.role !== 'owner' || !credential) {
      await dummyOwnerPasswordVerify(currentPassword)
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in owner can change the owner password.', { httpStatus: 403 })
    }
    const lockStaff: StaffRecord = {
      id: auth.context.staff_id, display_name: auth.context.display_name, role: auth.context.role,
      capabilities: auth.context.capabilities, pin_hash: '', pin_salt: '', pin_iterations: 0,
      status: String(credential.status ?? ''),
      locked_until: typeof credential.locked_until === 'string' ? credential.locked_until : null
    }
    assertNotLocked(lockStaff)
    if (!await verifyOwnerPassword(currentPassword, credential)) {
      requireWriteAuthority()
      await recordLoginOutcome(ctx.pool, auth.context.staff_id, false)
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The current owner password is incorrect.', { httpStatus: 401 })
    }
    const verifier = await hashOwnerPassword(newPassword)
    requireWriteAuthority()
    const result = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_owner_password_change', [
      { value: auth.tokenHash }, { value: auth.deviceId, cast: 'uuid' },
      { value: verifier.password_hash }, { value: verifier.password_salt }, { value: verifier.password_iterations },
      { value: credential.password_hash }
    ])
    sendJson(res, 200, { ok: true, ...result }, id)
  }

  async function ownerEmailChange(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['new_email', 'current_password'])
    let newEmail: string
    let currentPassword: string
    try {
      newEmail = normalizeOwnerEmail(body.new_email)
      currentPassword = assertOwnerPassword(body.current_password, 'current_password')
    } catch (error) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, error instanceof Error ? error.message : 'The owner email or password is invalid.', { httpStatus: 400 })
    }
    const credential = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_owner_credential_by_staff', [
      { value: auth.context.business_id, cast: 'uuid' }, { value: auth.context.staff_id, cast: 'uuid' }
    ])
    if (auth.context.role !== 'owner' || !credential) {
      await dummyOwnerPasswordVerify(currentPassword)
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in owner can change the owner sign-in email.', { httpStatus: 403 })
    }
    const lockStaff: StaffRecord = {
      id: auth.context.staff_id, display_name: auth.context.display_name, role: auth.context.role,
      capabilities: auth.context.capabilities, pin_hash: '', pin_salt: '', pin_iterations: 0,
      status: String(credential.status ?? ''),
      locked_until: typeof credential.locked_until === 'string' ? credential.locked_until : null
    }
    assertNotLocked(lockStaff)
    if (!await verifyOwnerPassword(currentPassword, credential)) {
      requireWriteAuthority()
      await recordLoginOutcome(ctx.pool, auth.context.staff_id, false)
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The current owner password is incorrect.', { httpStatus: 401 })
    }
    requireWriteAuthority()
    const result = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_owner_email_change', [
      { value: auth.tokenHash }, { value: auth.deviceId, cast: 'uuid' },
      { value: newEmail }, { value: credential.password_hash }
    ])
    sendJson(res, 200, { ok: true, ...result }, id)
  }

  async function ownerPasswordRecover(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if (!isLoopbackRequest(req)) throw new BarLocalError('SETUP_LOCAL_ONLY', 'Password recovery is available only on the main Bar computer.', { httpStatus: 403 })
    ownerRecoveryLimiter.check(clientKey(req))
    if (!config.setupSecret) throw new BarLocalError('SETUP_UNAVAILABLE', 'The main Bar computer has no protected owner recovery credential.', { httpStatus: 503 })
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['owner_email', 'new_password', 'recovery_secret'])
    const recoverySecret = string(body.recovery_secret, 'recovery_secret', { min: 16, max: 200 })
    if (!safeEqualHex(sha256Hex(recoverySecret), sha256Hex(config.setupSecret))) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The protected main-computer recovery credential is invalid.', { httpStatus: 401 })
    }
    let ownerEmail: string
    let newPassword: string
    try {
      ownerEmail = normalizeOwnerEmail(body.owner_email)
      newPassword = assertOwnerPassword(body.new_password, 'new_password')
    } catch (error) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, error instanceof Error ? error.message : 'The owner email or password is invalid.', { httpStatus: 400 })
    }
    const verifier = await hashOwnerPassword(newPassword)
    requireWriteAuthority()
    const result = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_owner_password_recover', [
      { value: sha256Hex(recoverySecret) }, { value: ownerEmail },
      { value: verifier.password_hash }, { value: verifier.password_salt }, { value: verifier.password_iterations }
    ])
    sendJson(res, 200, { ok: true, ...result }, id)
  }

  async function refreshSession(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const sessionToken = newSessionToken()
    requireWriteAuthority()
    const result = await callFunction<SessionRecord>(pool, 'bar_local.service_refresh_session', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: tokenHash(sessionToken) },
      { value: config.security.sessionTtlSeconds }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no refreshed session.', { httpStatus: 500 })
    }
    sendJson(res, 200, {
      ok: true,
      session_token: sessionToken,
      expires_at: result.expires_at,
      authority_epoch: result.authority_epoch
    }, id)
  }

  async function revokeSession(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['session_id'])
    const sessionId = uuid(body.session_id, 'session_id')
    requireWriteAuthority()
    await callFunction(pool, 'bar_local.service_revoke_session', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: sessionId, cast: 'uuid' }
    ])
    sendJson(res, 200, { ok: true, outcome: 'session_revoked', session_id: sessionId }, id)
  }

  async function listDevices(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const devices = await callFunction<JsonRecord[]>(pool, 'bar_local.service_devices', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' }
    ])
    sendJson(res, 200, { ok: true, devices: devices ?? [] }, id)
  }

  async function revokeDevice(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['device_id'])
    const targetDeviceId = uuid(body.device_id, 'device_id')
    if (targetDeviceId === auth.deviceId) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'A device cannot revoke itself. Sign out instead.')
    }
    requireWriteAuthority()
    await callFunction(pool, 'bar_local.service_revoke_device', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: targetDeviceId, cast: 'uuid' }
    ])
    sendJson(res, 200, { ok: true, outcome: 'device_revoked', device_id: targetDeviceId }, id)
  }

  async function startPairing(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['ttl_seconds'])
    const ttl = body.ttl_seconds === undefined
      ? config.security.pairingTtlSeconds
      : Number(body.ttl_seconds)
    if (!Number.isInteger(ttl) || ttl < 60 || ttl > 900) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'ttl_seconds must be an integer between 60 and 900.')
    }
    requireWriteAuthority()
    const code = pairingCode()
    const result = await callFunction<{ expires_in: number }>(pool, 'bar_local.service_create_pairing_code', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: tokenHash(code) },
      { value: ttl }
    ])
    sendJson(res, 201, {
      ok: true,
      pairing_code: code,
      expires_in: result?.expires_in ?? ttl,
      server_certificate_fingerprint: fingerprint,
      server_addresses: lanEndpoints(config.http.host, config.http.port, !!config.http.tls)
    }, id)
  }

  async function completePairing(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    pairingLimiter.check(clientKey(req))
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['provisioning_id', 'device_token', 'pairing_code', 'name', 'platform', 'certificate_fingerprint', 'journal_public_key'])
    const provisioningId = uuid(body.provisioning_id, 'provisioning_id')
    const deviceToken = string(body.device_token, 'device_token', { min: 40, max: 100, pattern: /^bld_[A-Za-z0-9_-]+$/ })
    const code = string(body.pairing_code, 'pairing_code', { min: 6, max: 12, pattern: /^\d+$/ })
    const name = string(body.name, 'name', { min: 1, max: 120, trim: true })
    const platform = body.platform === undefined ? 'modern' : enumeration(body.platform, 'platform', ['modern', 'legacy'])
    const journalKey = validatedJournalPublicKey(body.journal_public_key)
    const certificateFingerprint = optionalString(body.certificate_fingerprint, 'certificate_fingerprint', { max: 200, trim: true })
    const pairingIdentity: unknown[] = [code, name, platform, certificateFingerprint ?? null]
    if (journalKey) pairingIdentity.push(journalKey.fingerprint)
    const requestHash = sha256Hex(JSON.stringify(pairingIdentity))
    requireWriteAuthority()
    const result = await callFunction<PairingRecord>(pool, 'bar_local.service_complete_pairing_recoverable', [
      { value: provisioningId, cast: 'uuid' },
      { value: requestHash },
      { value: tokenHash(deviceToken) },
      { value: tokenHash(code) },
      { value: name },
      { value: platform },
      { value: certificateFingerprint }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no paired device.', { httpStatus: 500 })
    }
    if (journalKey && typeof result.device_id === 'string') {
      await callFunction<JsonRecord>(pool, 'bar_local.service_register_device_journal_key', [
        { value: result.device_id, cast: 'uuid' }, { value: tokenHash(deviceToken) },
        { value: journalKey.pem }, { value: journalKey.fingerprint }
      ])
    }
    sendJson(res, 201, {
      ok: true,
      outcome: 'device_paired',
      ...result,
      server_certificate_fingerprint: fingerprint
    }, id)
  }

  function requireWriteAuthority(): void {
    // The in-process gate is the fast half of the fencing contract: it stops new
    // commands the instant the witness lease is lost, before the database fence
    // is even attempted. The database fence remains authoritative for anything
    // already in flight.
    if (!failover || failover.gate.allowWrites()) return
    throw new BarLocalError(
      BAR_LOCAL_ERROR_CODES.AUTHORITY_FENCED,
      'This Bar authority is not allowed to write right now. Trading stays stopped until failover verification completes; do not start a new sale on another till and expect it to commit here.',
      {
        httpStatus: 503,
        details: { gate_reason: failover.gate.reason() }
      }
    )
  }

  async function createApproval(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    requireWriteAuthority()
    const auth = await authenticate(ctx, req)
    approvalLimiter.check(`${auth.context.business_id}:${auth.deviceId}`)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['operation', 'capability', 'pin', 'target_type', 'target_id','approver_staff_id'])
    const operation = validateEnvelope(object(body.operation, 'operation'))
    if (operation.device_id !== auth.deviceId) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The authenticated device does not match the approval operation.', { httpStatus: 401 })
    }
    const command = getCommand(operation.command)
    if (!command?.approval) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'This command does not accept a manager approval.')
    }
    const capability = string(body.capability, 'capability', { min: 1, max: 60 })
    if (capability !== command.approval) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `This command requires the ${command.approval} approval capability.`)
    }
    const suppliedPin = validatePin(body.pin)
    requireWriteAuthority()
    const approver=await resolveApprover(ctx,auth,suppliedPin,capability,optionalUuid(body.approver_staff_id,'approver_staff_id'),requireWriteAuthority)
    const targetType = body.target_type === undefined ? 'operation' : string(body.target_type, 'target_type', { min: 1, max: 60 })
    const targetId = optionalUuid(body.target_id, 'target_id')
    const operationHash = approvalHashFor(operation)
    requireWriteAuthority()
    let approvalTokenHash=auth.tokenHash
    let temporarySession: SessionRecord|null=null
    let result: ApprovalRecord|null=null
    try{
      if(approver.id!==auth.context.staff_id){
        approvalTokenHash=tokenHash(newSessionToken())
        temporarySession=await callFunction<SessionRecord>(pool,'bar_local.service_create_session',[
          {value:approver.id,cast:'uuid'},{value:auth.deviceId,cast:'uuid'},
          {value:auth.context.outlet_id,cast:'uuid'},{value:approvalTokenHash},{value:60}
        ])
        if(!temporarySession)throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID,'The approving operator could not be authenticated.',{httpStatus:401})
      }
      result = await callFunction<ApprovalRecord>(pool, 'bar_local.service_create_approval', [
      { value: approvalTokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: approver.id, cast: 'uuid' },
      { value: capability },
      { value: operationHash },
      { value: targetType },
      { value: targetId, cast: 'uuid' },
      { value: 300 }
    ])
    }finally{
      if(temporarySession){
        try{await callFunction(pool,'bar_local.service_revoke_session',[
          {value:approvalTokenHash},{value:auth.deviceId,cast:'uuid'},{value:temporarySession.session_id,cast:'uuid'}
        ])}catch{logger?.error?.({event:'approval_session_cleanup_failed',device_id:auth.deviceId,staff_id:approver.id})}
      }
    }
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no approval.', { httpStatus: 500 })
    }
    sendJson(res, 201, {
      ok: true,
      approval_id: result.approval_id,
      expires_in: result.expires_in,
      operation_hash: operationHash
    }, id)
  }

  async function verifyManagerPin(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    managePinLimiter.check(`${auth.context.business_id}:${auth.deviceId}:${auth.context.staff_id}`)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['staff_id', 'pin'])
    const staffId = uuid(body.staff_id, 'staff_id')
    if (staffId !== auth.context.staff_id) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in manager can unlock this Manage session.', { httpStatus: 403 })
    }
    // Capability before PIN: a selling-only account is denied outright
    // (403) and never gets a PIN-validity oracle from this route.
    if (!auth.context.capabilities.includes('staff.manage')) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in manager can unlock this Manage session.', { httpStatus: 403 })
    }
    const pin = validatePin(body.pin)
    requireWriteAuthority()
    const approver = await resolveApprover(ctx, auth, pin, 'staff.manage', staffId, requireWriteAuthority)
    if (approver.id !== staffId) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in manager can unlock this Manage session.', { httpStatus: 403 })
    }
    sendJson(res, 200, { ok: true, verified: true, staff_id: approver.id }, id)
  }

  async function submitCommand(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    requireWriteAuthority()
    const auth = await authenticate(ctx, req)
    const envelope = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    requireWriteAuthority()
    const validatedEnvelope = validateEnvelope(envelope)
    let staffPinVerifier: StaffRecord | null = null
    if (validatedEnvelope.command === 'staff.pin.change_own') {
      if (!auth.context.capabilities.includes('pos.view')) {
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'This signed-in staff account cannot change a Till PIN.', { httpStatus: 403 })
      }
      if (validatedEnvelope.device_id !== auth.deviceId
        || validatedEnvelope.business_id !== auth.context.business_id
        || validatedEnvelope.outlet_id !== auth.context.outlet_id) {
        throw new BarLocalError(BAR_LOCAL_ERROR_CODES.OUTLET_SCOPE_MISMATCH, 'The PIN change does not match the signed-in staff member’s business, outlet and device.', { httpStatus: 403 })
      }
      selfPinChangeLimiter.check(`${auth.context.business_id}:${auth.deviceId}:${auth.context.staff_id}`)
      let existingOperation: JsonRecord | null = null
      try {
        existingOperation = await callFunction<JsonRecord>(pool, 'bar_local.service_operation_status', [
          { value: auth.tokenHash },
          { value: auth.deviceId, cast: 'uuid' },
          { value: validatedEnvelope.operation_id, cast: 'uuid' }
        ])
      } catch (error) {
        if (!(error instanceof BarLocalError) || error.code !== BAR_LOCAL_ERROR_CODES.OPERATION_NOT_FOUND) throw error
      }
      // A saved operation may already have committed before its response was
      // lost. Let SQL's operation hash resolve that exact replay before asking
      // for the old PIN again; a changed payload still fails its hash check.
      if (!existingOperation) {
        const current = await loadStaff(pool, auth.context.business_id, auth.context.staff_id)
        if (!current || current.status !== 'active') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The signed-in staff identity is unavailable for a PIN change.', { httpStatus: 401 })
        }
        assertNotLocked(current)
        const payload = validatedEnvelope.payload as Record<string, unknown>
        const currentPin = payload.current_pin
        const newPin = payload.pin
        if (typeof currentPin !== 'string' || typeof newPin !== 'string' || currentPin === newPin) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Enter your current PIN and a different new PIN.')
        }
        const verified = await verifyPinAsync(currentPin, current)
        requireWriteAuthority()
        if (!verified) {
          await recordLoginOutcome(pool, current.id, false)
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'Your current Staff PIN was not accepted. No change was made.', { httpStatus: 401 })
        }
        await recordLoginOutcome(pool, current.id, true)
        staffPinVerifier = current
      }
    }
    // Fail closed before any write when the disk is critically full: a sale
    // or stock write that runs out of space mid-transaction risks the whole
    // database (this is what took Taung down). Reads, readiness and the
    // admin backup/recovery routes stay available so space can be freed.
    const diskSnapshot = ctx.databaseWatchdog?.snapshot()
    if (diskSnapshot?.disk.state === 'critical') {
      throw new BarLocalError('SERVICE_UNAVAILABLE', 'Trading is paused because this PC is critically low on disk space. Free space or copy backups to another drive (System Health → Local Recovery), then retry. No change was recorded.', { httpStatus: 503, details: { reason_code: 'LOW_DISK_SPACE' } })
    }
    // F29: an unverifiable REQUIRED volume (probe failed after monitoring
    // has actually checked) also pauses writes — a healthy second drive
    // must never mask it. Before the first check, or when monitoring is
    // disabled (training), unknown does not block.
    if (diskSnapshot?.disk.state === 'unknown' && diskSnapshot.last_check_at !== null && diskSnapshot.state !== 'disabled') {
      throw new BarLocalError('SERVICE_UNAVAILABLE', 'Trading is paused because the disk space for the database could not be verified. Check System Health → Local Recovery for the affected drive, then retry. No change was recorded.', { httpStatus: 503, details: { reason_code: 'DISK_UNVERIFIED' } })
    }
    const result = await executeCommand({
      pool,
      config,
      tokenHash: auth.tokenHash,
      deviceId: auth.deviceId,
      // executeCommand validates again. Passing its own normalized output
      // would reject contracts whose output shape differs from their input
      // (for example catalogue.bar_product.save returns `packs`).
      envelope: /** @type {Parameters<typeof executeCommand>[0]['envelope']} */ (envelope),
      staffPinVerifier
    })
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no command receipt.', { httpStatus: 500 })
    }
    // Keep the top-level correlation identical to the persisted receipt.
    // Legacy verifies both; returning only receipt.operation_id made genuine
    // committed trades appear uncertain to the production Legacy client.
    const outcome = typeof result === 'object' && result !== null && 'outcome' in result
      ? (result as { outcome?: unknown }).outcome
      : undefined
    if (cloudSync && (envelope.command === 'cashup.submit' || envelope.command === 'cashup.handover' || envelope.command === 'cashup.delegated_handover') && outcome === 'committed_local') {
      // Cash-up has already committed locally. The final upload is a hint that
      // must never delay or fail the cashier's committed result.
      cloudSync.requestFinalSync('cashup.submit')
    }
    sendJson(res, 200, { ...result, operation_id: envelope.operation_id }, id)
    const recoveryCutoffCommands: ReadonlySet<string> = new Set(['shift.close', 'cashup.submit', 'cashup.handover',
      'cashup.delegated_handover', 'cashup.review', 'drawer.period.review', 'reports.close.approve'])
    if (ctx.cloudRecoveryRuntime && outcome === 'committed_local' && typeof envelope.command === 'string'
      && recoveryCutoffCommands.has(envelope.command)) {
      // The SQL operation trigger has already durably enqueued the exact close
      // identity. Wake recovery only after returning the committed local result;
      // network status can never change or delay the financial command outcome.
      setImmediate(() => { void ctx.cloudRecoveryRuntime?.runDueNow().catch(() => undefined) })
    }
  }

  async function submitQuery(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string, queryName: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
    keys(body, 'body', ['contract_version', 'authority_id', 'authority_epoch', 'query', 'query_version', 'filters'])
    if (body.query !== undefined && body.query !== queryName) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The query name in the body does not match the request path.')
    }
    const envelope = validateQueryEnvelope({
      contract_version: body.contract_version,
      authority_id: body.authority_id,
      authority_epoch: body.authority_epoch,
      query: queryName,
      query_version: body.query_version ?? 1,
      filters: body.filters ?? {}
    })
    const result = queryName === 'business.profile'
      ? await callFunction<JsonRecord>(pool, 'bar_local.query_business_profile', [
        { value: auth.tokenHash },
        { value: auth.deviceId, cast: 'uuid' },
        { value: envelope.authority_id, cast: 'uuid' },
        { value: envelope.authority_epoch }
      ])
      : await callFunction<JsonRecord>(pool, 'bar_local.query_dispatch', [
        { value: auth.tokenHash },
        { value: auth.deviceId, cast: 'uuid' },
        { value: envelope.authority_id, cast: 'uuid' },
        { value: envelope.authority_epoch },
        { value: envelope.query },
        { value: JSON.stringify(envelope.filters), cast: 'jsonb' }
      ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no query result.', { httpStatus: 500 })
    }
    // `menu.modifiers` and `menu.promotions` are complete, non-paginated
    // configuration snapshots. Older applied query producers omit pagination
    // (0035 and 0038); add only the known-complete empty-page envelope.
    // Explicit null/malformed pagination still hard-fails.
    const completeNonPagedQueries = new Set(['menu.modifiers', 'menu.promotions'])
    const queryResult = completeNonPagedQueries.has(queryName) && result.pagination === undefined
      ? { ...result, pagination: { has_more: false, next_cursor: null } }
      : result
    // No customer display row is a legitimate first-run idle state. The SQL
    // handler still supplies the complete scope, watermark and pagination
    // envelope; only this named query may use null as its empty value.
    const validated = validateQueryResult(queryResult, { allowNullData: queryName === 'shift.current' || queryName === 'pos.customer_display' })
    sendJson(res, 200, { ...validated, ok: true, query: envelope.query }, id)
  }

  async function eventFeed(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string, url: URL): Promise<void> {
    const auth = await authenticate(ctx, req)
    const afterRaw = url.searchParams.get('after') ?? '0'
    if (!/^\d{1,19}$/.test(afterRaw)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'after must be a non-negative commit sequence.')
    }
    const limitRaw = url.searchParams.get('limit') ?? '200'
    if (!/^\d{1,4}$/.test(limitRaw)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'limit must be an integer between 1 and 1000.')
    }
    const limit = Number.parseInt(limitRaw, 10)
    if (limit < 1 || limit > 1000) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'limit must be an integer between 1 and 1000.')
    }
    const result = await callFunction<JsonRecord>(pool, 'bar_local.service_events', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: afterRaw, cast: 'bigint' },
      { value: limit }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no event feed.', { httpStatus: 500 })
    }
    const validated = validateEventFeed(result)
    sendJson(res, 200, { ...validated, ok: true }, id)
  }

  async function operationStatus(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string, operationId: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    if (!UUID_RE.test(operationId)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.OPERATION_NOT_FOUND, 'No local operation receipt exists for this identifier.', { httpStatus: 404 })
    }
    const result = await callFunction<JsonRecord>(pool, 'bar_local.service_operation_status', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' },
      { value: operationId, cast: 'uuid' }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no operation status.', { httpStatus: 500 })
    }
    const validated = validateOperationStatus(result)
    sendJson(res, 200, { ...validated, ok: true }, id)
  }

  async function readiness(ctx: AppContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const auth = await authenticate(ctx, req)
    const result = await callFunction<JsonRecord>(pool, 'bar_local.service_readiness', [
      { value: auth.tokenHash },
      { value: auth.deviceId, cast: 'uuid' }
    ])
    if (!result) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local authority returned no readiness result.', { httpStatus: 500 })
    }
    const validated = validateReadiness(result)
    // Disk pressure is a trading blocker at critical level, where
    // continuing to write risks database corruption, and when a required
    // volume could not be verified at all (F29). Warnings surface in
    // health/live and the app UI without blocking trade.
    const diskWatchdog = ctx.databaseWatchdog?.snapshot()
    const diskState = diskWatchdog?.disk.state
    const diskUnverified = diskState === 'unknown' && diskWatchdog?.last_check_at != null && diskWatchdog.state !== 'disabled'
    const blockers = diskState === 'critical' && !validated.blockers.includes('low_disk_space')
      ? [...validated.blockers, 'low_disk_space']
      : diskUnverified && !validated.blockers.includes('disk_unverified')
        ? [...validated.blockers, 'disk_unverified']
        : validated.blockers
    const ready = blockers.length === 0
    sendJson(res, ready ? 200 : 503, { ...validated, blockers, ready, ok: ready }, id)
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = correlationId(req)
    const started = Date.now()
    res.on('finish', () => {
      logger?.info?.({
        method: req.method,
        path: (req.url || '').split('?')[0],
        status: res.statusCode,
        duration_ms: Date.now() - started,
        correlation_id: id
      })
    })
    if (!applyCors(req, res, config.http.allowedOrigins)) {
      sendJson(res, 403, { ok: false, code: 'ORIGIN_DENIED', message: 'This origin is not allowed.', correlation_id: id }, id)
      return
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    const ctx: AppContext = { config, pool, logger }
    let releaseWriteAdmission: (() => void) | null = null
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = url.pathname
      if (req.method === 'GET' && pathname === '/v1/setup/recovery/replacement/import') {
        if (!isLoopbackRequest(req)) throw new BarLocalError('SETUP_LOCAL_ONLY', 'Offline Bar recovery status is available only from this computer.', { httpStatus: 403 })
        const requestId = url.searchParams.get('request_id')
        if (!requestId) throw new BarLocalError('RECOVERY_JOB_NOT_FOUND', 'Provide the recovery import request ID to check its status.', { httpStatus: 400 })
        uuid(requestId, 'request_id')
        const candidate = config.recovery?.replacementCandidate
        if (candidate?.import_request_id === requestId) {
          sendJson(res, 200, { ok: true, request_id: requestId, status: candidate.state === 'activated' ? 'activated' : 'succeeded',
            candidate: { candidate_id: candidate.candidate_id, state: candidate.state, business_id: candidate.business_id,
              authority_id: candidate.authority_id, authority_epoch: candidate.authority_epoch,
              external_assets: candidate.external_assets, device_journals: candidate.device_journals,
              pending_operations: candidate.pending_operations }, restart_required: candidate.state !== 'activated' }, id)
          return
        }
        if (!offlineImportJob || requestId !== offlineImportJob.request_id) {
          throw new BarLocalError('RECOVERY_JOB_NOT_FOUND', 'This offline recovery import status is no longer available. Check the candidate recovery status before retrying.', { httpStatus: 404 })
        }
        sendJson(res, 200, { ok: true, request_id: requestId, job_id: offlineImportJob.id, status: offlineImportJob.status,
          ...(offlineImportJob.result ? { result: offlineImportJob.result } : {}),
          ...(offlineImportJob.error ? { error: offlineImportJob.error } : {}),
          restart_required: offlineImportJob.status === 'succeeded' }, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/setup/recovery/replacement/import') {
        if (!isLoopbackRequest(req)) throw new BarLocalError('SETUP_LOCAL_ONLY', 'Offline Bar recovery can only be staged from this computer.', { httpStatus: 403 })
        const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
        keys(body, 'body', ['request_id', 'set_directory', 'key_bundle', 'passphrase', 'target_time'])
        const requestId = uuid(body.request_id, 'request_id')
        const keyBundle = object(body.key_bundle, 'key_bundle') as unknown as RecoveryKeyBundle
        const selectedDirectory = await resolveRecoveryImportDirectory(config, string(body.set_directory, 'set_directory', { min: 1, max: 4096 }))
        const request = {
          request_id: requestId,
          set_directory: selectedDirectory,
          key_bundle: keyBundle,
          passphrase: string(body.passphrase, 'passphrase', { min: 12, max: 1024 }),
          target_time: string(body.target_time, 'target_time', { min: 20, max: 40 })
        }
        const requestSha256 = sha256Hex(JSON.stringify([request.request_id, request.set_directory, request.key_bundle, request.passphrase, request.target_time]))
        const existingCandidate = config.recovery?.replacementCandidate
        if (existingCandidate) {
          if (existingCandidate.import_request_id !== requestId) throw new BarLocalError('RECOVERY_CANDIDATE_EXISTS', 'A replacement candidate already exists. Inspect its authenticated recovery status before starting another import.', { httpStatus: 409 })
          if (existingCandidate.import_request_sha256 !== requestSha256) throw new BarLocalError('IDEMPOTENCY_CONFLICT', 'This recovery import request ID was already used with a different payload.', { httpStatus: 409 })
          sendJson(res, 200, { ok: true, request_id: requestId, status: existingCandidate.state === 'activated' ? 'activated' : 'succeeded',
            candidate_id: existingCandidate.candidate_id, restart_required: existingCandidate.state !== 'activated' }, id)
          return
        }
        if (offlineImportInProgress) {
          if (offlineImportJob?.request_id !== requestId) throw new BarLocalError('SERVICE_UNAVAILABLE', 'An offline recovery import is already running under a different request ID.', { httpStatus: 409 })
          if (offlineImportJob.request_sha256 !== requestSha256) throw new BarLocalError('IDEMPOTENCY_CONFLICT', 'This recovery import request ID was reused with a different payload.', { httpStatus: 409 })
          sendJson(res, 202, { ok: true, request_id: requestId, job_id: offlineImportJob.id, status: 'running' }, id)
          return
        }
        if (offlineImportCommitted) {
          if (offlineImportJob?.request_id === requestId && offlineImportJob.request_sha256 !== requestSha256) throw new BarLocalError('IDEMPOTENCY_CONFLICT', 'This recovery import request ID was reused with a different payload.', { httpStatus: 409 })
          if (offlineImportJob?.request_id === requestId) {
            sendJson(res, 202, { ok: true, request_id: requestId, job_id: offlineImportJob.id, status: 'succeeded', restart_required: true }, id)
            return
          }
          throw new BarLocalError('RECOVERY_RESTART_PENDING', 'A recovery candidate is already staged. Check its status before continuing.', { httpStatus: 409 })
        }
        if (offlineImportJob?.request_id === requestId && offlineImportJob.request_sha256 !== requestSha256) {
          throw new BarLocalError('IDEMPOTENCY_CONFLICT', 'This recovery import request ID was reused with a different payload.', { httpStatus: 409 })
        }
        const job = { id: offlineImportJob?.request_id === requestId ? offlineImportJob.id : randomUUID(), request_id: requestId, request_sha256: requestSha256, status: 'running' as const }
        offlineImportJob = job
        offlineImportInProgress = true
        sendJson(res, 202, { ok: true, request_id: job.request_id, job_id: job.id, status: job.status }, id)
        setImmediate(() => {
          void stageOfflineRecoveryCandidate(config, { ...request, request_sha256: requestSha256 }).then((result) => {
            offlineImportJob = { id: job.id, request_id: requestId, request_sha256: requestSha256, status: 'succeeded', result: result as unknown as Record<string, unknown> }
            offlineImportCommitted = true
            if (options.requestRestart) setTimeout(options.requestRestart, 1500).unref?.()
          }).catch((error: unknown) => {
            offlineImportJob = { id: job.id, request_id: requestId, request_sha256: requestSha256, status: 'failed', error: error instanceof Error ? error.message : 'Offline recovery candidate import failed.' }
          }).finally(() => {
            offlineImportInProgress = false
          })
        })
        return
      }
      if (offlineImportCommitted) {
        if (req.method === 'GET' && pathname === '/v1/health/live') {
          sendJson(res, 200, { ok: true, status: 'recovery_restart_pending', service: 'bar-local', version: config.service.version }, id)
          return
        }
        sendJson(res, 503, { ok: false, code: 'RECOVERY_RESTART_PENDING', message: 'An offline recovery candidate has been staged. The previous blank-service routes are closed while the service restarts into isolated recovery mode.', correlation_id: id }, id)
        return
      }
      if (config.recovery?.replacementCandidateMode) {
        if (req.method === 'GET' && pathname === '/v1/health/live') {
          sendJson(res, 200, { ok: true, status: 'recovery_candidate_fenced', service: 'bar-local', version: config.service.version }, id)
          return
        }
        if (req.method === 'POST' && pathname === '/v1/setup/recovery/replacement/journals/freshness-challenge' && isLoopbackRequest(req)) {
          replacementChallengeLimiter.check(clientKey(req))
          const candidate = config.recovery.replacementCandidate
          if (!candidate) throw new BarLocalError('RECOVERY_CANDIDATE_MISSING', 'The isolated replacement candidate is unavailable.', { httpStatus: 409 })
          const request = await readJson(req, { limitBytes: 16 * 1024 })
          keys(request, 'body', ['device_id', 'key_bundle', 'passphrase'])
          const challenge = await issueOfflineReplacementTillFreshnessChallenge({
            config,
            pool,
            deviceId: uuid(request.device_id, 'device_id'),
            keyBundle: object(request.key_bundle, 'key_bundle') as unknown as RecoveryKeyBundle,
            passphrase: string(request.passphrase, 'passphrase', { min: 12, max: 1024 })
          })
          sendJson(res, 200, { ok: true, candidate_id: candidate.candidate_id, challenge }, id)
          return
        }
        if (req.method === 'POST' && pathname === '/v1/setup/recovery/replacement/journals/import' && isLoopbackRequest(req)) {
          const candidate = config.recovery.replacementCandidate
          if (!candidate) throw new BarLocalError('RECOVERY_CANDIDATE_MISSING', 'The isolated replacement candidate is unavailable.', { httpStatus: 409 })
          if (candidate.state === 'activation_pending' || candidate.state === 'activated') {
            throw new BarLocalError('RECOVERY_REPLACEMENT_ISOLATED', 'The candidate has entered its exact activation retry boundary. Preserve the saved signed till evidence; no new package can replace the promotion proof.', { httpStatus: 409 })
          }
          const request = await readJson(req, { limitBytes: 33 * 1024 * 1024 })
          let bundle: Record<string, unknown>
          let evidence: JsonRecord
          if ('bundle' in request || 'recovery_key' in request) {
            keys(request, 'body', ['bundle', 'recovery_key'])
            bundle = object(request.bundle, 'bundle')
            const reconciled = await reconcileEncryptedReplacementJournal(pool, candidate, bundle, request.recovery_key)
            evidence = reconciled.evidence
            if (bundle.freshness !== undefined) {
              const consumed = await consumeOfflineReplacementTillFreshnessChallenge({
                config,
                candidate,
                bundle,
                evidence,
                bundleSha256: String(evidence.bundle_sha256)
              })
              evidence = { ...evidence, freshness_proof: consumed.receipt,
                newest_export_freshness: 'registered_device_signature_over_nonce_bound_raw_journal_watermark_after_external_fence',
                limitation: 'The registered till signed this exact raw journal watermark after the independently verified old-host fence. Candidate activation still requires every registered till, exact terminal operation reconciliation, the final WAL barrier, and all other recovery gates.' }
            }
          } else {
            throw new BarLocalError('RECOVERY_OWNER_AUTH_REQUIRED', 'Candidate recovery accepts only encrypted v2 till packages with a recovery-key owner authorization. Legacy packages remain preserved but cannot authorize candidate import.', { httpStatus: 409 })
          }
          persistReplacementJournalEvidence(config, candidate, bundle, evidence)
          const journalCoverage = await refreshOwnerJournalCoverage(config, pool, candidate)
          sendJson(res, 200, { ok: true, candidate_id: candidate.candidate_id,
            evidence, candidate_state: candidate.state, journal_coverage: journalCoverage, promotion_ready: false }, id)
          return
        }
        if (req.method === 'POST' && pathname === '/v1/setup/recovery/replacement/journals/replay' && isLoopbackRequest(req)) {
          recoveryReplayLimiter.check(clientKey(req))
          const candidate = config.recovery.replacementCandidate
          if (!candidate || candidate.state !== 'fenced_reconciliation' || !candidate.activation_proof_sha256) {
            throw new BarLocalError('RECOVERY_REPLACEMENT_ISOLATED', 'An operation can only be reconciled after the external host-and-storage fence is verified and the candidate enters its fenced reconciliation state.', { httpStatus: 409 })
          }
          const request = await readJson(req, { limitBytes: 33 * 1024 * 1024 })
          keys(request, 'body', ['bundle', 'recovery_key', 'operation_id', 'pin', 'email', 'password'])
          const bundle = object(request.bundle, 'bundle')
          const priorEvidence = hasAuthenticatedPersistedOwnerPackage(config, candidate, bundle)
          if (!priorEvidence) {
            throw new BarLocalError('RECOVERY_OWNER_AUTH_REQUIRED', 'Replay requires the exact encrypted package and recovery-key authorization already imported for this candidate.', { httpStatus: 409 })
          }
          const recoveryKey = string(request.recovery_key, 'recovery_key', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/i })
          const suppliedPin = request.pin
          const suppliedEmail = request.email
          const suppliedPassword = request.password
          delete request.pin
          delete request.email
          delete request.password
          delete request.recovery_key
          const reconciled = await reconcileEncryptedReplacementJournal(pool, candidate, bundle, recoveryKey)
          const requestedOperationId = uuid(request.operation_id, 'operation_id')
          const frame = reconciled.frames.find(value => value.operation_id === requestedOperationId)
          if (!frame) throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The requested operation ID is not present in the signed encrypted journal. No operation was submitted.', { httpStatus: 409 })
          if (!['durable_intent', 'sending', 'outcome_unknown'].includes(String(frame.state))
              || typeof frame.actor_staff_id !== 'string' || typeof frame.approval_hash !== 'string') {
            throw new BarLocalError('RECOVERY_OPERATION_UNKNOWN', 'This operation lacks a replayable pending state, original operator identity or original approval hash. Preserve it as unknown; no operation was submitted.', { httpStatus: 409 })
          }
          const sourceBusinessId = uuid(frame.business_id, 'frame.business_id')
          const sourceOutletId = uuid(frame.outlet_id, 'frame.outlet_id')
          const sourceDeviceId = uuid(frame.device_id, 'frame.device_id')
          const sourceActorId = uuid(frame.actor_staff_id, 'frame.actor_staff_id')
          if (frame.command === 'staff.pin.change_own') {
            throw new BarLocalError('RECOVERY_OPERATION_UNKNOWN', 'A saved Till PIN change requires its original interactive current-PIN verification and cannot be replayed from a recovery journal.', { httpStatus: 409 })
          }
          const fenceEvidence = readProtectedCandidateFenceProof(candidate)
          const verifiedFence = await verifyOfflineFenceProof(config, candidate, fenceEvidence.value)
          if (verifiedFence.sha256 !== candidate.activation_proof_sha256 || createHash('sha256').update(fenceEvidence.bytes).digest('hex') !== candidate.activation_proof_sha256) {
            throw new BarLocalError('RECOVERY_FENCE_PROOF_INVALID', 'The persisted external fence proof does not match this candidate; no operation was submitted.', { httpStatus: 409 })
          }
          const candidateState = (await pool.query(`SELECT pg_is_in_recovery() AS in_recovery,
              current_setting('transaction_read_only') AS read_only,
              (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
              pg_current_wal_lsn()::text AS current_lsn`)).rows[0]
          if (!candidateState || candidateState.in_recovery !== false || candidateState.read_only !== 'off'
              || Number(candidateState.authority_epoch) !== candidate.authority_epoch
              || !promotionFenceReplayBarrierReached(verifiedFence.proof, candidateState.current_lsn)) {
            throw new BarLocalError('RECOVERY_REPLAY_BARRIER_NOT_REACHED', 'The writable candidate has not independently reached the signed old-primary final WAL position. No operation was submitted.', { httpStatus: 409 })
          }
          const rawEnvelope = {
            contract_version: frame.contract_version, authority_id: frame.authority_id, authority_epoch: frame.authority_epoch,
            business_id: frame.business_id, outlet_id: frame.outlet_id, device_id: frame.device_id,
            operation_id: frame.operation_id, command: frame.command, payload_version: frame.payload_version,
            payload: frame.payload, expected_versions: frame.expected_versions, dependencies: frame.dependencies,
            client_occurred_at: frame.client_occurred_at
          }
          const envelope = validateEnvelope(rawEnvelope)
          if (operationPayloadHash(envelope) !== frame.payload_hash || approvalPayloadHash(envelope) !== frame.approval_hash) {
            throw new BarLocalError('RECOVERY_JOURNAL_INVALID', 'The original command or approval hash changed after verification. No operation was submitted.', { httpStatus: 409 })
          }
          if (envelope.dependencies.length) {
            const dependencies = (await pool.query(`SELECT operation_id::text AS operation_id, status
              FROM bar_local.operations WHERE operation_id = ANY($1::uuid[])`, [envelope.dependencies])).rows
            const completed = new Set(dependencies.filter((row: Record<string, unknown>) => row.status === 'committed').map((row: Record<string, unknown>) => String(row.operation_id)))
            if (envelope.dependencies.some(dependency => !completed.has(dependency))) {
              throw new BarLocalError('RECOVERY_OPERATION_UNKNOWN', 'One or more original saved-operation dependencies are not committed in the candidate. Reconcile those exact operations first; no operation was submitted.', { httpStatus: 409 })
            }
          }
          // The source device secret is intentionally absent from a replacement kit.
          // Re-authenticate the exact original operator locally, then create a
          // service-held, 60-second session bound to the signed frame's original
          // device/outlet. No normal candidate route accepts this session.
          const actor = await loadStaff(pool, sourceBusinessId, sourceActorId)
          if (!actor || actor.status !== 'active') {
            throw new BarLocalError('RECOVERY_ACTOR_UNAVAILABLE', 'The original operator is no longer active in this Bar. Preserve the operation as unknown; no replay was submitted.', { httpStatus: 409 })
          }
          assertNotLocked(actor)
          const ownerLogin = suppliedEmail !== undefined || suppliedPassword !== undefined
          let ownerPasswordHash: string | null = null
          let authenticated = false
          if (ownerLogin) {
            if (suppliedPin === undefined && actor.role === 'owner'
                && typeof suppliedEmail === 'string' && typeof suppliedPassword === 'string') {
              let email = ''
              try { email = normalizeOwnerEmail(suppliedEmail) } catch { await dummyOwnerPasswordVerify(suppliedPassword) }
              const credential = email ? await callFunction<JsonRecord>(pool, 'bar_local.service_owner_credential', [
                { value: sourceBusinessId, cast: 'uuid' }, { value: email }
              ]) : null
              authenticated = Boolean(credential && credential.staff_id === sourceActorId
                && actor.status === 'active' && await verifyOwnerPassword(suppliedPassword, credential))
              if (authenticated && credential) ownerPasswordHash = String(credential.password_hash)
            } else if (typeof suppliedPassword === 'string') {
              await dummyOwnerPasswordVerify(suppliedPassword)
            }
          } else if (typeof suppliedPin === 'string') {
            try {
              const pin = validatePin(suppliedPin)
              const ownerRequiresPassword = actor.role === 'owner' && !config.training
                && Boolean(await callFunction<JsonRecord>(pool, 'bar_local.service_owner_credential_by_staff', [
                  { value: sourceBusinessId, cast: 'uuid' }, { value: sourceActorId, cast: 'uuid' }
                ]))
              if (!ownerRequiresPassword) authenticated = await verifyPinAsync(pin, actor)
            } catch { dummyPinVerify('0000', config.security.pinIterations) }
          } else {
            dummyPinVerify('0000', config.security.pinIterations)
          }
          if (!authenticated) {
            await recordLoginOutcome(pool, actor.id, false)
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The original operator could not be authenticated. No operation was submitted.', { httpStatus: 401 })
          }
          await recordLoginOutcome(pool, actor.id, true)
          const temporarySessionToken = newSessionToken()
          const temporarySessionHash = tokenHash(temporarySessionToken)
          const sessionArgs = [
            { value: sourceActorId, cast: 'uuid' },
            { value: sourceDeviceId, cast: 'uuid' },
            { value: sourceOutletId, cast: 'uuid' },
            { value: temporarySessionHash },
            { value: 60 }
          ]
          if (ownerPasswordHash !== null) sessionArgs.push({ value: ownerPasswordHash })
          const temporarySession = await callFunction<SessionRecord>(pool,
            ownerPasswordHash !== null ? 'bar_local.service_create_owner_session' : 'bar_local.service_create_session', sessionArgs)
          if (!temporarySession?.session_id) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The candidate could not create a short-lived, source-scoped recovery session. No operation was submitted.', { httpStatus: 500 })
          }
          let result: Awaited<ReturnType<typeof executeCommand>> = null
          let commandError: unknown = null
          let temporarySessionRevoked = false
          try {
            const lastFenceEvidence = readProtectedCandidateFenceProof(candidate)
            const lastVerifiedFence = await verifyOfflineFenceProof(config, candidate, lastFenceEvidence.value)
            const lastCandidateState = (await pool.query(`SELECT pg_is_in_recovery() AS in_recovery,
                current_setting('transaction_read_only') AS read_only,
                (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
                pg_current_wal_lsn()::text AS current_lsn`)).rows[0]
            if (lastVerifiedFence.sha256 !== candidate.activation_proof_sha256
                || createHash('sha256').update(lastFenceEvidence.bytes).digest('hex') !== candidate.activation_proof_sha256
                || !lastCandidateState || lastCandidateState.in_recovery !== false || lastCandidateState.read_only !== 'off'
                || Number(lastCandidateState.authority_epoch) !== candidate.authority_epoch
                || !promotionFenceReplayBarrierReached(lastVerifiedFence.proof, lastCandidateState.current_lsn)) {
              throw new BarLocalError('RECOVERY_REPLAY_BARRIER_NOT_REACHED', 'The candidate no longer proves the same old-host fence and final WAL barrier. No operation was submitted.', { httpStatus: 409 })
            }
            result = await executeCommand({ pool, config, tokenHash: temporarySessionHash, deviceId: sourceDeviceId, envelope: rawEnvelope })
          } catch (error) {
            commandError = error
          } finally {
            // Expiration is a second boundary; attempt immediate revocation
            // even when a command reply is uncertain.
            await callFunction(pool, 'bar_local.service_revoke_session', [
              { value: temporarySessionHash }, { value: sourceDeviceId, cast: 'uuid' },
              { value: temporarySession.session_id, cast: 'uuid' }
            ]).then(() => { temporarySessionRevoked = true }).catch(() => {})
          }
          if (!temporarySessionRevoked) throw new BarLocalError('RECOVERY_SESSION_REVOKE_UNCONFIRMED', 'The exact operation may have committed, but the temporary recovery session could not be confirmed revoked. It expires within 60 seconds. Check this same operation ID in candidate status before retrying.', { httpStatus: 503 })
          if (commandError) throw commandError
          if (!result) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The candidate returned no exact-operation receipt.', { httpStatus: 500 })
          const updatedEvidence = (await reconcileEncryptedReplacementJournal(pool, candidate, bundle, recoveryKey)).evidence
          if (priorEvidence.freshness_proof) {
            updatedEvidence.freshness_proof = priorEvidence.freshness_proof
            updatedEvidence.newest_export_freshness = priorEvidence.newest_export_freshness
            updatedEvidence.limitation = priorEvidence.limitation
          }
          persistReplacementJournalEvidence(config, candidate, bundle, updatedEvidence)
          const journalCoverage = await refreshOwnerJournalCoverage(config, pool, candidate)
          if (envelope.payload && typeof envelope.payload === 'object' && !Array.isArray(envelope.payload)) {
            const replayPayload = envelope.payload as Record<string, unknown>
            for (const field of Object.keys(replayPayload)) delete replayPayload[field]
          }
          for (const savedFrame of reconciled.frames) {
            const savedPayload = savedFrame.payload
            if (savedPayload && typeof savedPayload === 'object' && !Array.isArray(savedPayload)) {
              for (const field of Object.keys(savedPayload)) delete (savedPayload as Record<string, unknown>)[field]
            }
          }
          delete request.recovery_key
          sendJson(res, 200, { ok: true, candidate_id: candidate.candidate_id, operation_id: requestedOperationId,
            actor_staff_id: actor.id, result, journal_coverage: journalCoverage, promotion_ready: false,
            limitation: journalCoverage.latest_device_watermarks_proven === true
              ? 'This exact replay updated the saved evidence and all registered device watermarks remain proven. External-file coverage and final WAL promotion checks still apply.'
              : 'This exact replay updates the saved evidence. Promotion remains blocked until every registered till returns its post-fence signed watermark and every included operation has an exact terminal outcome.' }, id)
          return
        }
        if (req.method === 'GET' && pathname === '/v1/admin/recovery/replacement/status' && isLoopbackRequest(req)) {
          const candidate = config.recovery.replacementCandidate
          // Revalidate persisted packages and append-only current-till proof;
          // legacy owner-only markers are demoted by the recovery helper.
          const journalCoverage = candidate ? await refreshOwnerJournalCoverage(config, pool, candidate) : null
          const blockers: string[] = []
          let restoreReport: Record<string, unknown> | null = null
          if (candidate) {
            const reportBytes = readFileSync(path.join(candidate.candidate_data_dir, '.bar-recovery', 'restore-report.json'))
            if (createHash('sha256').update(reportBytes).digest('hex') !== candidate.restore_report_sha256) {
              throw new Error('The authenticated recovery report changed. Candidate evidence is unavailable and activation remains blocked.')
            }
            const parsedReport: unknown = JSON.parse(reportBytes.toString('utf8'))
            if (!parsedReport || typeof parsedReport !== 'object' || Array.isArray(parsedReport)
              || (parsedReport as Record<string, unknown>).candidate_id !== candidate.candidate_id
              || (parsedReport as Record<string, unknown>).business_id !== candidate.business_id
              || (parsedReport as Record<string, unknown>).authority_id !== candidate.authority_id
              || Number((parsedReport as Record<string, unknown>).authority_epoch) !== candidate.authority_epoch) {
              throw new Error('The recovery report identity does not match the authenticated candidate. Candidate evidence is unavailable.')
            }
            restoreReport = parsedReport as Record<string, unknown>
          }
          const unresolvedOperationRows = candidate ? (await pool.query(`SELECT operation_id::text AS operation_id, device_id::text AS device_id,
              outlet_id::text AS outlet_id, command, created_at
            FROM bar_local.operations
            WHERE authority_id=$1::uuid AND business_id=$2::uuid AND status='executing'
            ORDER BY created_at, operation_id LIMIT 501`, [candidate.authority_id, candidate.business_id])).rows : []
          const knownDevices = candidate ? (await pool.query(`SELECT id::text AS device_id, outlet_id::text AS outlet_id, status, paired_at
            FROM bar_local.devices WHERE business_id=$1::uuid ORDER BY outlet_id, id LIMIT 1001`, [candidate.business_id])).rows : []
          let candidateWritable = false
          let replayFenceState = 'not_verified_by_local_candidate_state'
          if (candidate?.state === 'fenced_reconciliation' && candidate.activation_proof_sha256) {
            try {
              const proofEvidence = readProtectedCandidateFenceProof(candidate)
              const verified = await verifyOfflineFenceProof(config, candidate, proofEvidence.value)
              const dbState = (await pool.query(`SELECT pg_is_in_recovery() AS in_recovery,
                  current_setting('transaction_read_only') AS read_only,
                  (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
                  pg_current_wal_lsn()::text AS current_lsn`)).rows[0]
              candidateWritable = verified.sha256 === candidate.activation_proof_sha256
                && createHash('sha256').update(proofEvidence.bytes).digest('hex') === candidate.activation_proof_sha256
                && dbState?.in_recovery === false && dbState.read_only === 'off'
                && Number(dbState.authority_epoch) === candidate.authority_epoch
                && promotionFenceReplayBarrierReached(verified.proof, dbState.current_lsn)
              replayFenceState = candidateWritable
                ? 'provider_proof_and_final_wal_replay_barrier_verified_authority_epoch_not_advanced'
                : 'provider_proof_verified_candidate_write_barrier_not_currently_usable'
            } catch {
              candidateWritable = false
              replayFenceState = 'provider_proof_or_final_wal_barrier_unavailable'
            }
          }
          const signedJournalImports: JsonRecord[] = []
          if (candidate) {
            const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'device-journals')
            try {
              const dirInfo = lstatSync(directory)
              if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) throw new Error('The journal evidence directory is not a regular directory.')
              for (const name of readdirSync(directory).filter(file => /^journal-[0-9a-f-]{36}-\d+-[0-9a-f]{64}\.json$/i.test(file)).slice(0, 1000)) {
                try {
                  const file = path.join(directory, name)
                  const info = lstatSync(file)
                  if (info.isSymbolicLink() || !info.isFile() || info.size > 32 * 1024 * 1024) throw new Error('The evidence file is not a bounded regular file.')
                  const storedBundle = object(JSON.parse(readFileSync(file, 'utf8')) as unknown, 'stored journal bundle')
                  if (storedBundle.version === 2) {
                    const resultPath = `${file}.result.json`
                    const resultInfo = lstatSync(resultPath)
                    if (resultInfo.isSymbolicLink() || !resultInfo.isFile() || resultInfo.size > 8 * 1024 * 1024) throw new Error('The encrypted journal reconciliation receipt is not a bounded regular file.')
                    const storedResult = object(JSON.parse(readFileSync(resultPath, 'utf8')) as unknown, 'stored journal receipt')
                    keys(storedResult, 'stored journal receipt', ['version', 'candidate_id', 'bundle_sha256', 'evidence', 'signature'])
                    const payload = { version: storedResult.version, candidate_id: storedResult.candidate_id,
                      bundle_sha256: storedResult.bundle_sha256, evidence: storedResult.evidence }
                    const signature = string(storedResult.signature, 'stored journal receipt.signature', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ })
                    const expected = config.setupSecret ? createHmac('sha256', config.setupSecret).update(stableRecoveryJson(payload), 'utf8').digest('hex') : ''
                    const bundleDigest = createHash('sha256').update(stableRecoveryJson(storedBundle), 'utf8').digest('hex')
                    if (!config.setupSecret || !safeEqualHex(signature, expected) || payload.candidate_id !== candidate.candidate_id
                        || payload.bundle_sha256 !== bundleDigest || !payload.evidence || typeof payload.evidence !== 'object') {
                      throw new Error('The encrypted journal reconciliation receipt is not authenticated for this candidate file.')
                    }
                    signedJournalImports.push(payload.evidence as JsonRecord)
                  } else {
                    signedJournalImports.push(await reconcileReplacementJournal(pool, candidate, storedBundle))
                  }
                } catch (error) {
                  signedJournalImports.push({ state: 'unverified_import', file: name,
                    message: error instanceof Error ? error.message : 'The signed journal evidence could not be verified.' })
                }
              }
            } catch (error) {
              if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
                signedJournalImports.push({ state: 'unverified_import', message: error instanceof Error ? error.message : 'The signed journal evidence directory is unavailable.' })
              }
            }
          }
          const operationRowsTruncated = unresolvedOperationRows.length > 500
          const devicesTruncated = knownDevices.length > 1000
          if (!candidate) blockers.push('authenticated_candidate_manifest_missing')
          if (!config.recovery.fenceProviderId || !config.recovery.fenceProviderPublicKeyFile) blockers.push('fence_provider_public_key_not_configured')
          if (candidate && !['complete', 'database_embedded_only'].includes(candidate.external_assets)) blockers.push('external_asset_coverage_incomplete_or_unknown')
          if (candidate && candidate.device_journals !== 'reconciled') blockers.push('device_journals_not_reconciled')
          if (candidate && candidate.pending_operations !== 'reconciled') blockers.push('pending_operations_not_reconciled')
          if (operationRowsTruncated || unresolvedOperationRows.length > 0) blockers.push('unresolved_database_operations')
          if (devicesTruncated || (candidate && journalCoverage?.expected_registered_device_count !== knownDevices.length)) blockers.push('registered_device_inventory_incomplete')
          if (candidate?.state === 'staged') blockers.push('external_old_host_and_storage_fence_proof_not_verified')
          if (candidate?.state === 'fenced_reconciliation' && !candidateWritable) blockers.push('candidate_final_wal_replay_barrier_or_writable_state_not_verified')
          if (candidate?.state === 'fenced_reconciliation'
              && (candidate.device_journals !== 'reconciled' || candidate.pending_operations !== 'reconciled')) {
            blockers.push('owner_authorized_device_coverage_or_exact_terminal_operation_outcomes_incomplete')
          }
          if (candidate?.state === 'activation_pending') blockers.push('authority_epoch_transition_pending_restart_or_exact_retry')
          const promotionReady = Boolean(candidate
            && candidate.state === 'fenced_reconciliation'
            && candidateWritable
            && ['complete', 'database_embedded_only'].includes(candidate.external_assets)
            && candidate.device_journals === 'reconciled'
            && candidate.pending_operations === 'reconciled'
            && journalCoverage?.latest_device_watermarks_proven === true
            && typeof journalCoverage.freshness_completion_sha256 === 'string'
            && unresolvedOperationRows.length === 0
            && !operationRowsTruncated
            && !devicesTruncated
            && blockers.length === 0)
          sendJson(res, 200, {
            ok: true,
            candidate_mode: true,
            operational_routes: 'blocked',
            journal_coverage: journalCoverage,
            local_candidate_isolation: candidate?.state === 'fenced_reconciliation'
              ? candidateWritable
                ? 'writable_candidate_only_for_authenticated_exact_reconciliation_operational_routes_blocked'
                : 'fenced_candidate_read_only_or_final_wal_barrier_pending_operational_routes_blocked'
              : candidate?.state === 'activation_pending'
              ? 'connected_candidate_identity_verified_operational_routes_fenced_pending_epoch_transition'
              : 'connected_candidate_identity_verified_read_only_recovery',
            external_old_host_fence: candidate?.state === 'fenced_reconciliation'
              ? replayFenceState
              : candidate?.state === 'activation_pending'
                ? 'provider_proof_verified_but_authority_epoch_transition_pending'
              : 'not_verified_by_local_candidate_state',
            candidate_writable: candidateWritable,
            // UI guidance only: activation reruns the signed fence, exact
            // watermark, key, ledger and final-WAL checks before promotion.
            promotion_ready: promotionReady,
            candidate: candidate ? {
              candidate_id: candidate.candidate_id,
              candidate_instance_id: candidate.candidate_instance_id,
              state: candidate.state,
              business_id: candidate.business_id,
              authority_id: candidate.authority_id,
              authority_epoch: candidate.authority_epoch,
              candidate_system_identifier: candidate.candidate_system_identifier,
              inventory_sha256: candidate.inventory_sha256,
              restore_report_sha256: candidate.restore_report_sha256,
              owner_recovery_key_fingerprint: candidate.owner_recovery_key_fingerprint,
              owner_authorization_required: true,
              external_assets: candidate.external_assets,
              external_asset_evidence: restoreReport?.external_asset_evidence ?? null,
              device_journals: candidate.device_journals,
              pending_operations: candidate.pending_operations,
              activation_proof_sha256: candidate.activation_proof_sha256,
              activated_at: candidate.activated_at
            } : null,
            recovery_key_status: candidate?.owner_recovery_key_fingerprint
              ? 'owner_recovery_public_key_pinned_to_authenticated_candidate'
              : 'owner_recovery_key_unavailable_legacy_candidate_fail_closed',
            signed_journal_imports: signedJournalImports,
            reconciliation: {
              database_operation_rows: {
                source: 'restored local PostgreSQL operations ledger',
                status_checked: true,
                unresolved_execution_count: operationRowsTruncated ? 'at_least_501' : unresolvedOperationRows.length,
                unresolved_execution_rows: unresolvedOperationRows.slice(0, 500).map((row) => ({
                  operation_id: String(row.operation_id),
                  device_id: String(row.device_id),
                  outlet_id: String(row.outlet_id),
                  command: String(row.command),
                  created_at: row.created_at
                })),
                truncated: operationRowsTruncated,
                limitation: 'This list covers only operations already present in the restored database. It does not prove that every offline till journal or unsent operation was included.'
              },
              known_devices: {
                source: 'restored local PostgreSQL device registry',
                status_checked: true,
                devices: knownDevices.slice(0, 1000).map((row) => ({
                  device_id: String(row.device_id),
                  outlet_id: String(row.outlet_id),
                  status: String(row.status),
                  paired_at: row.paired_at,
              journal_status: candidate?.device_journals === 'reconciled' && journalCoverage?.latest_device_watermarks_proven === true
                ? 'device_signed_current_watermark_and_exact_operations_reconciled'
                : candidate?.device_journals === 'reconciled'
                  ? 'candidate_marker_reconciled_but_freshness_record_unavailable'
                    : signedJournalImports.some((item) => item.device_id === String(row.device_id) && Boolean(item.owner_authorization))
                      ? 'owner_authorized_package_received_overall_coverage_incomplete'
                      : 'not_received_or_unverified'
                })),
                truncated: devicesTruncated,
                limitation: 'Registry presence alone does not prove a till journal watermark; the post-fence signed receipt and exact terminal ledger outcomes must be verified.'
              },
              signed_journal_imports: {
                source: 'signed per-device files stored in the isolated candidate recovery folder and re-verified against the restored device registry and operation ledger',
                status_checked: true,
                imports: signedJournalImports,
                limitation: journalCoverage?.latest_device_watermarks_proven === true
                  ? 'Every registered till has a device-signed post-fence watermark, and each included operation has an exact terminal candidate-ledger outcome. The immutable restore report remains unchanged; a separate append-only completion record carries the later proof.'
                  : 'Owner recovery-key authorization covers the imported package only. Coverage stays unknown until every registered till returns a device-signed post-fence watermark and every included operation has an exact terminal ledger outcome.'
              },
              required_evidence: {
                external_assets: 'Provide a complete source asset manifest with relative paths, byte counts, and SHA-256 values; verify every required file against the restored candidate.',
                device_journals: 'Issue one nonce challenge to every registered till only after the external old-host fence and final WAL are verified. Each till durably holds further journal writes, signs the exact raw watermark and hold receipt with its registered key, and the service matches every frame and saved operation before recording append-only completion. Legacy v1 imports cannot authorize completeness.',
              pending_operations: 'After the signed old-host/storage fence and final WAL barrier pass, the isolated recovery route can re-authenticate the exact saved actor on this replacement, create a service-held 60-second session bound to the original active device/outlet, execute one unchanged saved operation ID, and revoke that session. No ordinary candidate login or pairing is enabled and no source device token is transferred. The operation still requires its original signed journal, active actor, exact approval and committed dependencies; missing till watermark or uncertain evidence remains a promotion blocker.',
                old_host_fence: 'A configured pinned provider must sign proof for this authority and the exact next epoch that the former host is powered off and old storage writes are revoked.'
              },
              device_journal_import: {
                available: true,
                format: 'encrypted_signed_device_journal_v2',
                requires_registered_device_key: true,
                requires_separate_recovery_key_owner_authorization: true,
                signed_export_watermark: journalCoverage?.latest_device_watermarks_proven === true
                  ? 'registered_device_signature_over_nonce_and_raw_journal_watermark'
                  : 'owner_recovery_key_attested_until_device_challenge_is_returned',
                freshness_challenge_endpoint: '/v1/setup/recovery/replacement/journals/freshness-challenge',
                freshness_challenge_requires: 'fenced_reconciliation_after_verified_old_host_fence_and_final_wal',
                independent_latest_watermark: journalCoverage?.latest_device_watermarks_proven === true
                  ? 'every_registered_device_signed_current_watermark_after_fence'
                  : 'missing_until_each_registered_device_returns_a_valid_challenge_response',
                promotion_effect: 'none',
                legacy_v1: 'preserved_but_not_accepted_for_candidate_import_or_completeness',
                statement: 'Encrypted v2 packages remain evidence-only until each registered till receives a post-fence nonce and returns a device-signed exact raw journal watermark. The service matches the complete signed journal and every operation to the candidate ledger, records append-only completion evidence, and promotion separately checks the old-host fence and final WAL barrier.'
              }
            },
            fence_provider: config.recovery.fenceProviderId && config.recovery.fenceProviderPublicKeyFile
              ? { provider_id: config.recovery.fenceProviderId, public_key_file_configured: true }
              : { provider_id: null, public_key_file_configured: false },
            activation_ready: false,
            blockers
          }, id)
          return
        }
        if (req.method === 'POST' && pathname === '/v1/admin/recovery/replacement/prepare-reconciliation' && isLoopbackRequest(req)) {
          const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
          keys(body, 'body', ['proof', 'key_bundle', 'passphrase'])
          const result = await prepareOfflineRecoveryCandidateReconciliation({
            config,
            proofInput: body.proof,
            keyBundle: object(body.key_bundle, 'key_bundle') as unknown as RecoveryKeyBundle,
            passphrase: string(body.passphrase, 'passphrase', { min: 12, max: 1024 })
          })
          sendJson(res, 200, { ok: true, result, operational_routes: 'blocked', authority_epoch_advanced: false }, id)
          if (options.requestRestart) setTimeout(options.requestRestart, 750).unref?.()
          return
        }
        if (req.method === 'POST' && pathname === '/v1/admin/recovery/replacement/activate' && isLoopbackRequest(req)) {
          const body = await readJson(req, { limitBytes: config.http.bodyLimitBytes })
          keys(body, 'body', ['proof', 'key_bundle', 'passphrase'])
          const candidate = config.recovery.replacementCandidate
          if (!candidate) throw new BarLocalError('RECOVERY_CANDIDATE_MISSING', 'The isolated replacement candidate is unavailable.', { httpStatus: 409 })
          // Activation must not consume a legacy marker that was signed before
          // latest-till completeness became a separate required proof.
          const journalCoverage = await refreshOwnerJournalCoverage(config, pool, candidate)
          if (typeof journalCoverage.freshness_completion_sha256 !== 'string') {
            throw new BarLocalError('RECOVERY_EVIDENCE_UNAVAILABLE', 'Every registered till must provide a current signed watermark after the old-host fence; replacement activation remains blocked.', { httpStatus: 409 })
          }
          const result = await activateOfflineRecoveryCandidate({
            config,
            pool,
            proofInput: body.proof,
            freshnessCompletionSha256: journalCoverage.freshness_completion_sha256,
            keyBundle: object(body.key_bundle, 'key_bundle') as unknown as RecoveryKeyBundle,
            passphrase: string(body.passphrase, 'passphrase', { min: 12, max: 1024 })
          })
          sendJson(res, 200, { ok: true, result }, id)
          if (options.requestRestart) setTimeout(options.requestRestart, 750).unref?.()
          return
        }
        sendJson(res, 503, {
          ok: false,
          code: 'RECOVERY_REPLACEMENT_ISOLATED',
          message: 'This Bar is in offline recovery-candidate mode. Trading, staff login, pairing and normal data routes remain blocked until a verified replacement transition is completed.',
          correlation_id: id
        }, id)
        return
      }
      const queryRead = req.method === 'POST' && /^\/v1\/queries\/[a-z][a-z0-9._]*$/.test(pathname)
      const internalFence = req.method === 'POST' && pathname === '/v1/admin/failover/fence'
      const mutating = !queryRead && !internalFence && !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '')
      if (mutating && failover) {
        releaseWriteAdmission = failover.gate.beginWrite()
        if (!releaseWriteAdmission) {
          requireWriteAuthority()
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTHORITY_FENCED, 'This Bar authority is not allowed to write right now.', { httpStatus: 503 })
        }
      }
      if (config.training) {
        res.setHeader('X-Bar-Training', 'practice-only')
        if (pathname.startsWith('/v1/admin/recovery') || pathname.startsWith('/v1/admin/cloud-sync') || pathname.startsWith('/v1/admin/update')
            || pathname.startsWith('/v1/admin/replication') || pathname.startsWith('/v1/admin/failover')
            || pathname.startsWith('/v1/pairing') || pathname.startsWith('/v1/replacement')
            || pathname.startsWith('/v1/recovery/checkpoints')) {
          sendJson(res, 403, { ok: false, code: 'TRAINING_ISOLATION', message: 'Practice mode cannot upload, update live software, pair other tills or change live server membership.' }, id)
          return
        }
      }
      if (req.method === 'GET' && pathname === '/v1/health/live') {
        sendJson(res, 200, { ok: true, status: 'live', service: 'bar-local', version: config.service.version, training_instance_id: config.training?.instanceId ?? null, database: ctx.databaseWatchdog?.snapshot() ?? null }, id)
        return
      }
      // F28 capabilities handshake: versioned identity a paired client can
      // verify before selling, instead of trusting a readiness string from
      // a mismatched build. Recovery/backup routes stay reachable when the
      // handshake refuses trading.
      if (req.method === 'GET' && pathname === '/v1/capabilities') {
        let migrationVersion: string | null = null
        let migrationCount = 0
        let migrationDigest: string | null = null
        try {
          const info = await callFunction<JsonRecord>(ctx.pool, 'bar_local.service_migration_info', [])
          migrationVersion = typeof info?.migration_version === 'string' ? info.migration_version : null
          migrationCount = typeof info?.migration_count === 'number' ? info.migration_count : 0
          migrationDigest = typeof info?.migration_digest === 'string' ? info.migration_digest : null
        } catch { /* unmigrated database: nulls make the handshake refuse */ }
        sendJson(res, 200, {
          ok: true, service: 'bar-local', version: config.service.version,
          migration_version: migrationVersion, migration_count: migrationCount, migration_digest: migrationDigest,
          command_count: Object.keys(COMMANDS).length, query_count: Object.keys(QUERIES).length,
          network_policy: config.networkPolicy
        }, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/health/ready') {
        await readiness(ctx, req, res, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/recovery/checkpoints/recipient') {
        const auth = await authenticate(ctx, req)
        const recipient = await getCheckpointRecipient(ctx, auth)
        sendJson(res, 200, { ok: true, recipient }, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/recovery/checkpoints') {
        const auth = await authenticate(ctx, req)
        const inventory = await listDeviceCheckpoints(ctx, auth)
        sendJson(res, 200, { ok: true, ...inventory }, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/recovery/checkpoints') {
        const auth = await authenticate(ctx, req)
        requireWriteAuthority()
        const body = await readJson(req, { limitBytes: Math.max(config.http.bodyLimitBytes, 28 * 1024 * 1024) })
        const result = await storeDeviceCheckpoint(ctx, auth, body)
        sendJson(res, 200, result, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/events') {
        await eventFeed(ctx, req, res, id, url)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/setup/owner') {
        await setupOwner(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/replacement/challenge') {
        await replacementChallenge(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/sessions') {
        await createSession(ctx, req, res, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/roster') {
        await staffRoster(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/owner/password/change') {
        await ownerPasswordChange(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/owner/email/change') {
        await ownerEmailChange(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/owner/password/recover') {
        await ownerPasswordRecover(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/sessions/refresh') {
        await refreshSession(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/sessions/revoke') {
        await revokeSession(ctx, req, res, id)
        return
      }
      if (req.method === 'GET' && pathname === '/v1/devices') {
        await listDevices(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/devices/revoke') {
        await revokeDevice(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/pairing/start') {
        await startPairing(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/pairing/complete') {
        await completePairing(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/approvals') {
        await createApproval(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/manager-pin/verify') {
        await verifyManagerPin(ctx, req, res, id)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/commands') {
        await submitCommand(ctx, req, res, id)
        return
      }
      const queryMatch = /^\/v1\/queries\/([a-z][a-z0-9._]*)$/.exec(pathname)
      if (req.method === 'POST' && queryMatch) {
        await submitQuery(ctx, req, res, id, queryMatch[1])
        return
      }
      const operationMatch = /^\/v1\/operations\/([0-9a-fA-F-]+)$/.exec(pathname)
      if (req.method === 'GET' && operationMatch) {
        await operationStatus(ctx, req, res, id, operationMatch[1])
        return
      }
      if (await handleAdmin(ctx, req, res, id, url)) return
      sendJson(res, 404, { ok: false, code: 'ROUTE_NOT_FOUND', message: 'No such local Bar service route.', correlation_id: id }, id)
    } catch (error) {
      const code = signatureValue(error, 'code')
      const message = signatureValue(error, 'message')
      const cause = signatureValue(error, 'cause')
      logger?.error?.({
        correlation_id: id,
        code: typeof code === 'string' ? code : 'INTERNAL_ERROR',
        message: typeof message === 'string' ? message : 'Unknown local Bar service error.',
        cause: typeof cause === 'object' && cause !== null
          ? signatureValue(cause, 'message') ?? signatureValue(cause, 'code')
          : undefined
      })
      sendError(res, error, id)
    } finally {
      // Keep the admission outstanding until the asynchronous route handler
      // itself has returned. An HTTP response can close while its PostgreSQL
      // transaction is still running; releasing on `close` would let a
      // failover fence/promotion race that in-flight command.
      releaseWriteAdmission?.()
    }
  }

  return handler
}
