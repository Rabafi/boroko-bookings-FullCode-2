import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { canonicalJson } from '@tsa-bonno/bar-contracts'

/**
 * Supabase disaster-recovery contracts, kept separate from cloud reporting.
 *
 * These functions validate owner-link challenges, recovery manifests,
 * resumable upload reservations and acknowledgements. They do not supply the
 * protected local authority signer, the automatic service scheduler, or the
 * replacement-host activation/fencing path. The desktop reporting uploader
 * acknowledges committed event batches only; it is not a backup.
 */
export interface CloudRecoveryStatus {
  readonly status: 'disabled' | 'unprotected' | 'protected' | 'stale'
  readonly enabled: boolean
  readonly owner_link: 'not_configured' | 'verified'
  readonly automatic_backup: 'not_configured' | 'enabled'
  readonly last_recoverable_at: string | null
  readonly last_acknowledged_at: string | null
  readonly pending_packages: number | null
  readonly separate_from_reporting: true
  readonly restore_available: boolean
  readonly reason: string
  readonly business_id?: string
  readonly authority_id?: string
  readonly authority_epoch?: number
  readonly last_error?: string | null
}

export interface CloudRecoveryStatusScopeV1 extends CloudRecoveryScopeV1 {}

/**
 * Versioned source contract for a future authenticated Supabase recovery
 * receiver. Client validators check shape, immutable scope and package
 * completeness. The server still authenticates the Supabase JWT and verifies
 * certificate/signature trust before any owner binding or upload is accepted.
 * The local service must never expose a signing provider until its trust root
 * and protected per-Bar key are provisioned.
 */
export const CLOUD_RECOVERY_CONTRACT_VERSION = 1 as const

export interface CloudRecoveryScopeV1 {
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
}

/** Durable local outbox identity for one committed close or service-shutdown cutoff. */
export interface CloudRecoveryCutoffV1 extends CloudRecoveryScopeV1 {
  readonly trigger_id: string
  readonly outlet_id: string | null
  readonly trigger_kind: 'shift_close' | 'cashup_submit' | 'cashup_handover' | 'cashup_review' | 'drawer_review' | 'day_close_approval' | 'service_shutdown' | 'desktop_quit'
  readonly operation_id: string | null
  readonly commit_sequence: number
  /** Durable minimum WAL position captured with the commit watermark; the package must cover it. */
  readonly wal_flush_lsn: string | null
  readonly committed_at: string
  readonly request_id: string
  readonly state: 'pending' | 'prepared' | 'started' | 'unknown' | 'acknowledged'
  readonly revision: number
  readonly attempt_count: number
  readonly manifest_sha256: string | null
  readonly last_error: string | null
  /** Present once the receiver acknowledged this exact cutoff. */
  readonly acknowledgement_id?: string | null
  readonly covered_commit_sequence?: number | null
  readonly covered_wal_flush_lsn?: string | null
  readonly recoverable_at?: string | null
  readonly confirmed_at?: string | null
}

/** The acknowledgement contains an Auth subject ID, never an email address. */
export interface CloudRecoveryOwnerBindingV1 extends CloudRecoveryScopeV1 {
  readonly contract_version: 1
  readonly status: 'verified'
  readonly binding_id: string
  readonly auth_user_id: string
  readonly local_owner_staff_id: string
  readonly auth_email_verified: true
  readonly verified_at: string
}

export interface CloudRecoveryOwnerChallengeV1 extends CloudRecoveryScopeV1 {
  readonly challenge_id: string
  readonly nonce: string
  readonly auth_user_id: string
  readonly local_owner_staff_id: string
  readonly issued_at: string
  readonly expires_at: string
}

export type CloudRecoveryObjectKindV1 = 'database_base' | 'wal_segment' | 'external_asset' | 'device_journal' | 'pending_operations'

export interface CloudRecoveryObjectV1 {
  readonly object_id: string
  readonly kind: CloudRecoveryObjectKindV1
  readonly sha256: string
  readonly bytes: number
  readonly encrypted: true
}

export interface CloudRecoveryWalSegmentV1 {
  readonly object_id: string
  readonly segment_name: string
  readonly start_lsn: string
  readonly end_lsn: string
}

export type CloudRecoveryCoverageV1 = 'complete' | 'verified_empty' | 'unknown'
export type CloudRecoveryVerifiedCoverageV1 = Exclude<CloudRecoveryCoverageV1, 'unknown'>

export interface CloudRecoveryManifestV1 extends CloudRecoveryScopeV1 {
  readonly contract_version: 1
  readonly format: 'bar-local-cloud-recovery'
  readonly package_id: string
  readonly created_at: string
  readonly recoverable_at: string
  readonly postgres_major: number
  readonly database_name: string
  readonly system_identifier: string
  /** Exact durable cutoff this signed package proves: identity, covered commit and WAL position. */
  readonly cutoff: {
    readonly cutoff_id: string
    readonly commit_sequence: number
    readonly wal_flush_lsn: string
  }
  readonly encryption: {
    readonly algorithm: 'aes-256-gcm'
    readonly key_fingerprint: string
    readonly key_material_included: false
  }
  readonly objects: readonly CloudRecoveryObjectV1[]
  readonly wal_chain: {
    readonly first_lsn: string
    readonly last_lsn: string
    readonly segments: readonly CloudRecoveryWalSegmentV1[]
  }
  readonly external_assets: CloudRecoveryVerifiedCoverageV1
  readonly device_journals: CloudRecoveryVerifiedCoverageV1
  readonly pending_operations: CloudRecoveryVerifiedCoverageV1
}

export interface CloudRecoveryUploadReservationV1 {
  readonly upload_session_id: string
  readonly expires_at: string
  readonly status: 'uploading' | 'verified'
  readonly endpoint: string
  readonly objects: readonly {
    readonly object_id: string
    readonly object_name: string
    readonly bytes: number
    readonly sha256: string
    readonly metadata: Readonly<Record<string, string>>
  }[]
}

export interface CloudRecoveryRestorePackageV1 {
  readonly manifest: CloudRecoveryManifestV1
  readonly acknowledgement: CloudRecoveryAcknowledgementV1
  readonly manifest_signature_b64: string
  readonly authority_public_key_b64: string
  readonly authority_key_fingerprint: string
  readonly objects: readonly {
    readonly object_id: string
    readonly bytes: number
    readonly sha256: string
    readonly download_url: string
    readonly expires_at: string
  }[]
}

export interface CloudRecoveryRestorePointV1 {
  readonly manifest: CloudRecoveryManifestV1
  readonly acknowledgement: CloudRecoveryAcknowledgementV1
  readonly manifest_signature_b64: string
  readonly authority_public_key_b64: string
  readonly authority_key_fingerprint: string
}

export interface CloudRecoveryAcknowledgementV1 extends CloudRecoveryScopeV1 {
  readonly contract_version: 1
  readonly status: 'acknowledged'
  readonly acknowledgement_id: string
  readonly package_id: string
  readonly manifest_sha256: string
  readonly acknowledged_object_ids: readonly string[]
  readonly cutoff_id: string
  readonly covered_commit_sequence: number
  readonly covered_wal_flush_lsn: string
  readonly recoverable_at: string
  readonly chain_integrity_verified: true
  readonly coverage_verified: true
  readonly key_material_included: false
  readonly confirmed_at: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function exactKeys(value: Record<string, unknown>, required: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  return actual.length === required.length && actual.every((key, index) => key === [...required].sort()[index])
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function uuidKey(value: string): string {
  return value.toLowerCase()
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function verifyManifestSignature(manifest: CloudRecoveryManifestV1, signatureB64: unknown, publicKeyB64: unknown, fingerprint: unknown): boolean {
  if (typeof signatureB64 !== 'string' || typeof publicKeyB64 !== 'string' || !isDigest(fingerprint)) return false
  try {
    const publicKeyBytes = Buffer.from(publicKeyB64, 'base64')
    const signatureBytes = Buffer.from(signatureB64, 'base64')
    if (publicKeyBytes.length !== 32 || signatureBytes.length !== 64
      || publicKeyBytes.toString('base64') !== publicKeyB64
      || signatureBytes.toString('base64') !== signatureB64
      || createHash('sha256').update(publicKeyBytes).digest('hex') !== fingerprint) return false
    const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex')
    const publicKey = createPublicKey({ key: Buffer.concat([spkiPrefix, publicKeyBytes]), format: 'der', type: 'spki' })
    return publicKey.asymmetricKeyType === 'ed25519'
      && verifySignature(null, Buffer.from(canonicalJson(manifest), 'utf8'), publicKey, signatureBytes)
  } catch { return false }
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value))
}

function lsnValue(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(value)) return null
  const [high, low] = value.split('/')
  try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
}

function sameScope(value: Record<string, unknown>, expected: CloudRecoveryScopeV1): boolean {
  return isUuid(value.business_id) && isUuid(value.authority_id)
    && Number.isSafeInteger(value.authority_epoch) && Number(value.authority_epoch) >= 0
    && isUuid(expected.business_id) && isUuid(expected.authority_id)
    && Number.isSafeInteger(expected.authority_epoch) && expected.authority_epoch >= 0
    && value.business_id === expected.business_id
    && value.authority_id === expected.authority_id
    && value.authority_epoch === expected.authority_epoch
}

/** Validate the one-use challenge against the already authenticated local and recovery accounts. */
export function validateCloudRecoveryOwnerChallenge(
  value: unknown,
  expected: CloudRecoveryScopeV1,
  authUserId: string,
  localOwnerStaffId: string,
  now = Date.now()
): CloudRecoveryOwnerChallengeV1 | null {
  const row = asRecord(value)
  const keys = ['challenge_id', 'nonce', 'auth_user_id', 'business_id', 'authority_id', 'authority_epoch', 'local_owner_staff_id', 'issued_at', 'expires_at']
  if (!row || !exactKeys(row, keys) || !sameScope(row, expected)
    || !isUuid(row.challenge_id) || !isUuid(row.auth_user_id) || row.auth_user_id !== authUserId
    || !isUuid(row.local_owner_staff_id) || row.local_owner_staff_id !== localOwnerStaffId
    || typeof row.nonce !== 'string' || !/^[a-f0-9]{64}$/i.test(row.nonce)
    || !isTimestamp(row.issued_at) || !isTimestamp(row.expires_at)) return null
  const issued = Date.parse(row.issued_at)
  const expires = Date.parse(row.expires_at)
  if (issued > now + 300_000 || expires <= now || expires <= issued || expires - issued > 10 * 60_000) return null
  return row as unknown as CloudRecoveryOwnerChallengeV1
}

function isPublicRecoveryKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 20 || value.length > 512 || /\s/.test(value) || value.startsWith('sb_secret_')) return false
  if (value.startsWith('sb_publishable_')) return true
  const parts = value.split('.')
  if (parts.length !== 3 || !parts[0].startsWith('eyJ')) return false
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { role?: unknown }
    return payload.role === 'anon'
  } catch { return false }
}

function recoveryEndpoint(projectOrigin: string): URL {
  const origin = new URL(projectOrigin)
  if (origin.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(origin.hostname)
    || origin.username || origin.password || origin.port || origin.pathname !== '/' && origin.pathname !== ''
    || origin.search || origin.hash) throw new Error('The configured recovery endpoint is not a trusted Supabase project origin.')
  return new URL('/functions/v1/bar-recovery-v1', origin.origin)
}

/** Read a response under a hard byte limit without first buffering an untrusted body. */
async function readBoundedResponseText(response: Response, maxBytes: number, label: string): Promise<string> {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`The ${label} response exceeded its size limit.`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error(`The ${label} endpoint returned an empty response.`)
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`The ${label} response exceeded its size limit.`)
      }
      chunks.push(Buffer.from(part.value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, bytes).toString('utf8')
}

export async function requestRecoveryAction(options: {
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  action: Record<string, unknown>
  maxResponseBytes?: number
}): Promise<Record<string, unknown>> {
  if (!isPublicRecoveryKey(options.publishableKey) || !isJwt(options.jwt)) {
    throw new Error('The separate verified recovery account session or public project key is invalid.')
  }
  const maxResponseBytes = options.maxResponseBytes ?? 64 * 1024
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 16 * 1024 * 1024) {
    throw new Error('The configured recovery response limit is invalid.')
  }
  const endpoint = recoveryEndpoint(options.projectOrigin)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.jwt}`, apikey: options.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify(options.action),
      redirect: 'manual',
      signal: controller.signal
    })
    if (response.url && response.url !== endpoint.toString()) throw new Error('The authenticated recovery receiver redirected the request; credentials were not forwarded.')
    if (!response.body) throw new Error('The recovery receiver returned an empty response.')
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let responseBytes = 0
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        responseBytes += part.value.byteLength
        if (responseBytes > maxResponseBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error('The recovery receiver returned an oversized response.')
        }
        chunks.push(Buffer.from(part.value))
      }
    } finally { reader.releaseLock() }
    const text = Buffer.concat(chunks, responseBytes).toString('utf8')
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error('The recovery receiver returned an unreadable response.') }
    const row = asRecord(parsed)
    if (!response.ok) {
      const error = asRecord(row?.error)
      const message = typeof error?.message === 'string' ? error.message.slice(0, 300)
        : 'The authenticated recovery request was not accepted.'
      throw new Error(message)
    }
    if (!row) throw new Error('The recovery receiver returned a malformed response.')
    return row
  } finally { clearTimeout(timer) }
}

/**
 * Complete verified-email owner binding only when a trusted local authority
 * signer has been provisioned. Email or a recovery-account JWT alone never
 * binds a tenant. The callback must sign the exact one-use server challenge.
 */
export async function requestCloudRecoveryOwnerBinding(options: {
  projectOrigin: string | null
  publishableKey: string | null
  jwt: unknown
  timeoutMs: number
  scope: CloudRecoveryScopeV1
  localOwnerStaffId: string
  expectedAuthUserId?: string | null
  authorityCertificate: unknown
  signChallenge?: (challenge: CloudRecoveryOwnerChallengeV1) => Promise<string>
}): Promise<CloudRecoveryOwnerBindingV1> {
  const { projectOrigin, publishableKey, timeoutMs, scope, localOwnerStaffId } = options
  if (!projectOrigin || !publishableKey || !isJwt(options.jwt)) throw new Error('Cloud owner linking requires a configured receiver and verified recovery-account session.')
  if (!isUuid(scope.business_id) || !isUuid(scope.authority_id) || !Number.isSafeInteger(scope.authority_epoch)
    || scope.authority_epoch < 0 || !isUuid(localOwnerStaffId)) throw new Error('The local Bar owner scope could not be verified.')
  if (typeof options.signChallenge !== 'function') throw new Error('A trusted local Bar authority signer is not provisioned. This recovery account cannot be linked by email alone.')
  const certificate = asRecord(options.authorityCertificate)
  const certKeys = ['version', 'certificate_id', 'root_id', 'business_id', 'authority_id', 'authority_epoch', 'public_key', 'public_key_fingerprint', 'issued_at', 'expires_at', 'signature']
  if (!certificate || !exactKeys(certificate, certKeys) || certificate.version !== 1
    || !isUuid(certificate.certificate_id) || !isUuid(certificate.root_id)
    || certificate.business_id !== scope.business_id || certificate.authority_id !== scope.authority_id
    || certificate.authority_epoch !== scope.authority_epoch || typeof certificate.public_key !== 'string'
    || !isDigest(certificate.public_key_fingerprint) || !isTimestamp(certificate.issued_at) || !isTimestamp(certificate.expires_at)
    || typeof certificate.signature !== 'string' || Date.parse(certificate.expires_at) <= Date.now()) {
    throw new Error('A root-issued authority certificate for this exact Bar and authority epoch is required before owner linking.')
  }
  const origin = new URL(projectOrigin)
  if (!isPublicRecoveryKey(publishableKey) || origin.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(origin.hostname)) {
    throw new Error('The recovery receiver or public project key is invalid.')
  }
  const authResponse = await fetch(new URL('/auth/v1/user', origin.origin), {
    method: 'GET',
    headers: { authorization: `Bearer ${options.jwt}`, apikey: publishableKey },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (authResponse.url && authResponse.url !== new URL('/auth/v1/user', origin.origin).toString()) {
    throw new Error('The recovery identity endpoint redirected the authenticated request; credentials were not forwarded.')
  }
  const authText = await readBoundedResponseText(authResponse, 32 * 1024, 'recovery account identity')
  let authValue: unknown
  try { authValue = JSON.parse(authText) } catch { throw new Error('The recovery account identity could not be verified.') }
  const authUser = asRecord(authValue)
  if (!authResponse.ok || !authUser || !isUuid(authUser.id)
    || typeof authUser.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(authUser.email_confirmed_at))
    || (options.expectedAuthUserId && authUser.id !== options.expectedAuthUserId)) {
    throw new Error('Sign in to the verified recovery account before linking this Bar.')
  }
  const begin = await requestRecoveryAction({ projectOrigin: origin.origin, publishableKey, jwt: options.jwt,
    timeoutMs, action: { action: 'begin_owner_link', ...scope, local_owner_staff_id: localOwnerStaffId } })
  const beginData = asRecord(begin.data) ?? begin
  // The current receiver returns owner_link directly for an existing link.
  // Older receivers may also include already_linked. Both paths must verify
  // the complete binding against the authenticated account and local owner.
  if (beginData.already_linked === true || beginData.owner_link != null) {
    const existing = validateCloudRecoveryOwnerBinding(beginData.owner_link, scope)
    if (!existing || existing.auth_user_id !== authUser.id || existing.local_owner_staff_id !== localOwnerStaffId) {
      throw new Error('The existing recovery owner link does not match this signed-in account and local Bar owner.')
    }
    return existing
  }
  const challenge = validateCloudRecoveryOwnerChallenge(beginData.challenge, scope, authUser.id, localOwnerStaffId)
  if (!challenge) throw new Error('The recovery receiver challenge did not match the signed-in account and this local Bar owner.')
  const ownerSignature = await options.signChallenge(challenge)
  const signatureBytes = Buffer.from(ownerSignature, 'base64')
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== ownerSignature) {
    throw new Error('The local Bar authority signer returned an invalid challenge signature.')
  }
  const completed = await requestRecoveryAction({ projectOrigin: origin.origin, publishableKey, jwt: options.jwt,
    timeoutMs, action: { action: 'complete_owner_link', challenge_id: challenge.challenge_id,
      authority_certificate: certificate, owner_signature: ownerSignature } })
  const completedData = asRecord(completed.data) ?? completed
  const binding = validateCloudRecoveryOwnerBinding(completedData.owner_link, scope)
  if (!binding || binding.auth_user_id !== authUser.id || binding.local_owner_staff_id !== localOwnerStaffId) {
    throw new Error('The recovery receiver did not confirm the exact verified owner binding for this Bar.')
  }
  return binding
}

/** Build the signed manifest only from a complete, already encrypted artifact inventory. */
export function buildCloudRecoveryManifestV1(input: {
  scope: CloudRecoveryScopeV1
  package_id: string
  created_at: string
  recoverable_at: string
  postgres_major: number
  database_name: string
  system_identifier: string
  cutoff: {
    cutoff_id: string
    commit_sequence: number
    wal_flush_lsn: string
  }
  key_fingerprint: string
  database_base: CloudRecoveryObjectV1
  wal_segments: readonly (CloudRecoveryObjectV1 & CloudRecoveryWalSegmentV1)[]
  external_assets: { coverage: CloudRecoveryVerifiedCoverageV1; objects: readonly CloudRecoveryObjectV1[] }
  device_journals: { coverage: CloudRecoveryVerifiedCoverageV1; objects: readonly CloudRecoveryObjectV1[] }
  pending_operations: { coverage: CloudRecoveryVerifiedCoverageV1; objects: readonly CloudRecoveryObjectV1[] }
}): CloudRecoveryManifestV1 | null {
  const first = input.wal_segments[0]
  const last = input.wal_segments[input.wal_segments.length - 1]
  if (!first || !last) return null
  const objects: CloudRecoveryObjectV1[] = [
    input.database_base,
    ...input.wal_segments,
    ...input.external_assets.objects,
    ...input.device_journals.objects,
    ...input.pending_operations.objects
  ]
  const manifest: CloudRecoveryManifestV1 = {
    contract_version: CLOUD_RECOVERY_CONTRACT_VERSION,
    format: 'bar-local-cloud-recovery',
    ...input.scope,
    package_id: input.package_id,
    created_at: input.created_at,
    recoverable_at: input.recoverable_at,
    postgres_major: input.postgres_major,
    database_name: input.database_name,
    system_identifier: input.system_identifier,
    cutoff: {
      cutoff_id: input.cutoff.cutoff_id,
      commit_sequence: input.cutoff.commit_sequence,
      wal_flush_lsn: input.cutoff.wal_flush_lsn
    },
    encryption: { algorithm: 'aes-256-gcm', key_fingerprint: input.key_fingerprint, key_material_included: false },
    objects,
    wal_chain: {
      first_lsn: first.start_lsn,
      last_lsn: last.end_lsn,
      segments: input.wal_segments.map(segment => ({
        object_id: segment.object_id,
        segment_name: segment.segment_name,
        start_lsn: segment.start_lsn,
        end_lsn: segment.end_lsn
      }))
    },
    external_assets: input.external_assets.coverage,
    device_journals: input.device_journals.coverage,
    pending_operations: input.pending_operations.coverage
  }
  return validateCloudRecoveryManifest(manifest, input.scope)
}

/** Validate only the owner-link receipt shape and exact local Bar binding. */
export function validateCloudRecoveryOwnerBinding(value: unknown, expected: CloudRecoveryScopeV1): CloudRecoveryOwnerBindingV1 | null {
  const row = asRecord(value)
  const keys = ['contract_version', 'status', 'binding_id', 'business_id', 'authority_id', 'authority_epoch', 'auth_user_id', 'local_owner_staff_id', 'auth_email_verified', 'verified_at']
  if (!row || !exactKeys(row, keys) || row.contract_version !== CLOUD_RECOVERY_CONTRACT_VERSION || row.status !== 'verified'
    || !sameScope(row, expected) || !isUuid(row.binding_id) || !isUuid(row.auth_user_id) || !isUuid(row.local_owner_staff_id)
    || row.auth_email_verified !== true || !isTimestamp(row.verified_at)) return null
  return row as unknown as CloudRecoveryOwnerBindingV1
}

/**
 * Reject manifests that omit any recoverability domain or contain plaintext,
 * keys, mismatched scope, duplicate object identities, or a discontinuous WAL
 * chain. Unknown coverage is never promoted to a complete cloud backup.
 */
export function validateCloudRecoveryManifest(value: unknown, expected: CloudRecoveryScopeV1): CloudRecoveryManifestV1 | null {
  const row = asRecord(value)
  const manifestKeys = ['contract_version', 'format', 'package_id', 'business_id', 'authority_id', 'authority_epoch', 'created_at', 'recoverable_at', 'postgres_major', 'database_name', 'system_identifier', 'cutoff', 'encryption', 'objects', 'wal_chain', 'external_assets', 'device_journals', 'pending_operations']
  if (!row || !exactKeys(row, manifestKeys) || row.contract_version !== CLOUD_RECOVERY_CONTRACT_VERSION
    || row.format !== 'bar-local-cloud-recovery' || !isUuid(row.package_id) || !sameScope(row, expected)
    || !isTimestamp(row.created_at) || !isTimestamp(row.recoverable_at) || Date.parse(row.recoverable_at) > Date.parse(row.created_at)
    || !Number.isSafeInteger(row.postgres_major) || Number(row.postgres_major) < 1
    || typeof row.database_name !== 'string' || row.database_name.length < 1 || row.database_name.length > 63 || row.database_name.includes('\0')
    || typeof row.system_identifier !== 'string' || !/^\d{1,30}$/.test(row.system_identifier)
    || !['complete', 'verified_empty'].includes(String(row.external_assets))
    || !['complete', 'verified_empty'].includes(String(row.device_journals))
    || !['complete', 'verified_empty'].includes(String(row.pending_operations))) return null

  const encryption = asRecord(row.encryption)
  if (!encryption || !exactKeys(encryption, ['algorithm', 'key_fingerprint', 'key_material_included'])
    || encryption.algorithm !== 'aes-256-gcm' || !isDigest(encryption.key_fingerprint) || encryption.key_material_included !== false) return null

  const cutoff = asRecord(row.cutoff)
  if (!cutoff || !exactKeys(cutoff, ['cutoff_id', 'commit_sequence', 'wal_flush_lsn'])
    || !isUuid(cutoff.cutoff_id) || !Number.isSafeInteger(cutoff.commit_sequence) || Number(cutoff.commit_sequence) < 0
    || lsnValue(cutoff.wal_flush_lsn) === null) return null

  if (!Array.isArray(row.objects) || row.objects.length < 2 || row.objects.length > 20_000) return null
  const objectIds = new Set<string>()
  const objectsById = new Map<string, Record<string, unknown>>()
  let totalObjectBytes = 0
  for (const item of row.objects) {
    const object = asRecord(item)
    if (!object || !exactKeys(object, ['object_id', 'kind', 'sha256', 'bytes', 'encrypted'])
      || !isUuid(object.object_id) || !['database_base', 'wal_segment', 'external_asset', 'device_journal', 'pending_operations'].includes(String(object.kind))
      || !isDigest(object.sha256) || !Number.isSafeInteger(object.bytes) || Number(object.bytes) < 1
      || Number(object.bytes) > 64 * 1024 * 1024 * 1024 || object.encrypted !== true
      || objectIds.has(uuidKey(String(object.object_id)))) return null
    totalObjectBytes += Number(object.bytes)
    if (!Number.isSafeInteger(totalObjectBytes) || totalObjectBytes > 64 * 1024 * 1024 * 1024) return null
    const objectIdKey = uuidKey(String(object.object_id))
    objectIds.add(objectIdKey)
    objectsById.set(objectIdKey, object)
  }
  if ([...objectsById.values()].filter(object => object.kind === 'database_base').length !== 1) return null

  // A signed coverage label is evidence only when its object set agrees. A
  // caller may not claim a complete asset/journal/operation domain while
  // omitting every corresponding encrypted object, or claim verified-empty
  // while including one.
  const countKind = (kind: CloudRecoveryObjectKindV1) =>
    [...objectsById.values()].filter(object => object.kind === kind).length
  const coverageMatches = (coverage: unknown, kind: CloudRecoveryObjectKindV1) => {
    const count = countKind(kind)
    return coverage === 'complete' ? count > 0 : coverage === 'verified_empty' && count === 0
  }
  if (!coverageMatches(row.external_assets, 'external_asset')
    || !coverageMatches(row.device_journals, 'device_journal')
    || !coverageMatches(row.pending_operations, 'pending_operations')) return null

  const walChain = asRecord(row.wal_chain)
  if (!walChain || !exactKeys(walChain, ['first_lsn', 'last_lsn', 'segments']) || !Array.isArray(walChain.segments) || walChain.segments.length < 1) return null
  const firstLsn = lsnValue(walChain.first_lsn)
  const lastLsn = lsnValue(walChain.last_lsn)
  if (firstLsn === null || lastLsn === null || lastLsn <= firstLsn) return null
  let previousEnd = firstLsn
  const walObjectIds = new Set<string>()
  const segmentNames = new Set<string>()
  for (const item of walChain.segments) {
    const segment = asRecord(item)
    if (!segment || !exactKeys(segment, ['object_id', 'segment_name', 'start_lsn', 'end_lsn'])
      || !isUuid(segment.object_id) || typeof segment.segment_name !== 'string' || !/^[0-9A-F]{24}$/i.test(segment.segment_name)
      || walObjectIds.has(uuidKey(segment.object_id)) || segmentNames.has(segment.segment_name.toUpperCase())) return null
    const objectIdKey = uuidKey(segment.object_id)
    const object = objectsById.get(objectIdKey)
    const startLsn = lsnValue(segment.start_lsn)
    const endLsn = lsnValue(segment.end_lsn)
    if (!object || object.kind !== 'wal_segment' || startLsn === null || endLsn === null || startLsn !== previousEnd || endLsn <= startLsn) return null
    walObjectIds.add(objectIdKey)
    segmentNames.add(segment.segment_name.toUpperCase())
    previousEnd = endLsn
  }
  const walObjects = [...objectsById.values()].filter(object => object.kind === 'wal_segment')
  if (previousEnd !== lastLsn || walObjects.length !== walObjectIds.size
    || walObjects.some(object => !isUuid(object.object_id) || !walObjectIds.has(uuidKey(object.object_id)))) return null
  return row as unknown as CloudRecoveryManifestV1
}

/** Require an authenticated receiver acknowledgement for the exact encrypted package. */
export function validateCloudRecoveryAcknowledgement(
  value: unknown,
  manifest: CloudRecoveryManifestV1,
  manifestSha256: string
): CloudRecoveryAcknowledgementV1 | null {
  const row = asRecord(value)
  const keys = ['contract_version', 'status', 'acknowledgement_id', 'package_id', 'business_id', 'authority_id', 'authority_epoch', 'manifest_sha256', 'acknowledged_object_ids', 'cutoff_id', 'covered_commit_sequence', 'covered_wal_flush_lsn', 'recoverable_at', 'chain_integrity_verified', 'coverage_verified', 'key_material_included', 'confirmed_at']
  if (!row || !exactKeys(row, keys) || row.contract_version !== CLOUD_RECOVERY_CONTRACT_VERSION || row.status !== 'acknowledged'
    || !sameScope(row, manifest) || row.package_id !== manifest.package_id || row.manifest_sha256 !== manifestSha256
    || !isUuid(row.acknowledgement_id) || !isDigest(row.manifest_sha256) || !isTimestamp(row.confirmed_at)
    || row.cutoff_id !== manifest.cutoff.cutoff_id
    || row.covered_commit_sequence !== manifest.cutoff.commit_sequence
    || row.covered_wal_flush_lsn !== manifest.cutoff.wal_flush_lsn
    || row.recoverable_at !== manifest.recoverable_at || row.chain_integrity_verified !== true
    || row.coverage_verified !== true || row.key_material_included !== false
    || !Array.isArray(row.acknowledged_object_ids)) return null
  const expected = manifest.objects.map(object => uuidKey(object.object_id)).sort()
  const actual = row.acknowledged_object_ids
  if (actual.some(id => !isUuid(id)) || actual.length !== expected.length
    || [...new Set(actual.map(id => uuidKey(String(id))))].length !== expected.length
    || [...actual].map(id => uuidKey(String(id))).sort().some((id, index) => id !== expected[index])) return null
  return row as unknown as CloudRecoveryAcknowledgementV1
}

/** Validate exact reserved storage objects so retries can reuse the same package identity. */
export function validateCloudRecoveryUploadReservation(
  value: unknown,
  manifest: CloudRecoveryManifestV1,
  projectOrigin: string,
  now = Date.now()
): CloudRecoveryUploadReservationV1 | null {
  const row = asRecord(value)
  const keys = ['upload_session_id', 'expires_at', 'status', 'upload']
  const upload = row ? asRecord(row.upload) : null
  if (!row || !exactKeys(row, keys) || !upload || !exactKeys(upload, ['endpoint', 'headers', 'objects'])
    || !isUuid(row.upload_session_id) || !isTimestamp(row.expires_at)
    || Date.parse(row.expires_at) <= now || !['uploading', 'verified'].includes(String(row.status))
    || !Array.isArray(upload.objects) || upload.objects.length !== manifest.objects.length) return null
  const expectedOrigin = (() => { try { return new URL(projectOrigin).origin } catch { return '' } })()
  const endpoint = typeof upload.endpoint === 'string' ? upload.endpoint : ''
  const expectedEndpoint = expectedOrigin ? `https://${new URL(expectedOrigin).hostname.split('.')[0]}.storage.supabase.co/storage/v1/upload/resumable` : ''
  const headers = asRecord(upload.headers)
  if (!expectedEndpoint || endpoint !== expectedEndpoint || !headers || !exactKeys(headers, ['Tus-Resumable'])
    || headers['Tus-Resumable'] !== '1.0.0') return null
  const expectedObjects = new Map(manifest.objects.map(object => [uuidKey(object.object_id), object]))
  const objects: CloudRecoveryUploadReservationV1['objects'][number][] = []
  const seen = new Set<string>()
  for (const item of upload.objects) {
    const object = asRecord(item)
    const metadata = object ? asRecord(object.metadata) : null
    if (!object || !exactKeys(object, ['object_id', 'object_name', 'bytes', 'sha256', 'metadata'])
      || !isUuid(object.object_id) || typeof object.object_name !== 'string'
      || !Number.isSafeInteger(object.bytes) || Number(object.bytes) < 1 || !isDigest(object.sha256)
      || !metadata || !exactKeys(metadata, ['bucketName', 'objectName', 'contentType', 'cacheControl'])) return null
    const id = uuidKey(object.object_id)
    const expected = expectedObjects.get(id)
    const objectName = `${manifest.business_id}/${manifest.package_id}/${object.object_id}`
    if (!expected || seen.has(id) || object.object_name !== objectName || metadata.bucketName !== 'bar-private-recovery'
      || metadata.objectName !== objectName || metadata.contentType !== 'application/octet-stream' || metadata.cacheControl !== '3600'
      || object.bytes !== expected.bytes || object.sha256 !== expected.sha256) return null
    seen.add(id)
    objects.push(object as unknown as CloudRecoveryUploadReservationV1['objects'][number])
  }
  if (seen.size !== expectedObjects.size) return null
  return Object.freeze({
    upload_session_id: row.upload_session_id,
    expires_at: row.expires_at,
    status: row.status as CloudRecoveryUploadReservationV1['status'],
    endpoint,
    objects: Object.freeze(objects)
  })
}

/** Validate the signed restore receipt and short-lived URLs before downloading any encrypted bytes. */
export function validateCloudRecoveryRestorePackage(
  value: unknown,
  expected: CloudRecoveryScopeV1,
  projectOrigin: string,
  now = Date.now()
): CloudRecoveryRestorePackageV1 | null {
  const envelope = asRecord(value)
  const download = envelope ? asRecord(envelope.download) : null
  if (!download || !exactKeys(download, ['receipt', 'manifest', 'manifest_signature_b64', 'authority_public_key_b64', 'authority_key_fingerprint', 'objects'])) return null
  const manifest = validateCloudRecoveryManifest(download.manifest, expected)
  const receiptRow = asRecord(download.receipt)
  const manifestSha256 = receiptRow && typeof receiptRow.manifest_sha256 === 'string' ? receiptRow.manifest_sha256 : ''
  if (!manifest || !isDigest(manifestSha256)) return null
  const acknowledgement = validateCloudRecoveryAcknowledgement(download.receipt, manifest, manifestSha256)
  if (!acknowledgement || !verifyManifestSignature(manifest, download.manifest_signature_b64, download.authority_public_key_b64, download.authority_key_fingerprint)
    || !Array.isArray(download.objects) || download.objects.length !== manifest.objects.length) return null
  const project = (() => { try { return new URL(projectOrigin) } catch { return null } })()
  if (!project || project.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(project.hostname)
    || project.pathname !== '/' && project.pathname !== '' || project.search || project.hash) return null
  const expectedObjectRecords = new Map(manifest.objects.map(object => [uuidKey(object.object_id), object]))
  const seen = new Set<string>()
  const objects: CloudRecoveryRestorePackageV1['objects'][number][] = []
  for (const item of download.objects) {
    const object = asRecord(item)
    if (!object || !exactKeys(object, ['object_id', 'bytes', 'sha256', 'download_url', 'expires_at'])
      || !isUuid(object.object_id) || !Number.isSafeInteger(object.bytes) || Number(object.bytes) < 1
      || !isDigest(object.sha256) || typeof object.download_url !== 'string' || !isTimestamp(object.expires_at)) return null
    const id = uuidKey(object.object_id)
    const expectedObject = expectedObjectRecords.get(id)
    let url: URL
    try { url = new URL(object.download_url) } catch { return null }
    const expectedStoragePath = `/storage/v1/object/sign/bar-private-recovery/${manifest.business_id}/${manifest.package_id}/${object.object_id}`
    if (!expectedObject || seen.has(id) || object.bytes !== expectedObject.bytes || object.sha256 !== expectedObject.sha256
      || url.protocol !== 'https:' || url.hostname.toLowerCase() !== project.hostname.toLowerCase()
      || url.username || url.password || url.pathname !== expectedStoragePath || !url.searchParams.get('token')
      || Date.parse(object.expires_at) <= now || Date.parse(object.expires_at) > now + 5 * 60_000 + 30_000) return null
    seen.add(id)
    objects.push(object as unknown as CloudRecoveryRestorePackageV1['objects'][number])
  }
  if (seen.size !== expectedObjectRecords.size) return null
  return Object.freeze({
    manifest, acknowledgement,
    manifest_signature_b64: download.manifest_signature_b64 as string,
    authority_public_key_b64: download.authority_public_key_b64 as string,
    authority_key_fingerprint: download.authority_key_fingerprint as string,
    objects: Object.freeze(objects)
  })
}

/** Validate every owner-visible restore point; malformed or out-of-scope rows are never silently omitted. */
export function validateCloudRecoveryRestorePointList(
  value: unknown,
  expected: CloudRecoveryScopeV1
): readonly CloudRecoveryRestorePointV1[] | null {
  const envelope = asRecord(value)
  if (!envelope || !exactKeys(envelope, ['restore_points']) || !Array.isArray(envelope.restore_points)
    || envelope.restore_points.length > 1000) return null
  const seenPackages = new Set<string>()
  const seenAcknowledgements = new Set<string>()
  const points: CloudRecoveryRestorePointV1[] = []
  let linkedPublicKey: string | null = null
  let linkedFingerprint: string | null = null
  for (const item of envelope.restore_points) {
    const row = asRecord(item)
    if (!row || !exactKeys(row, ['receipt', 'manifest', 'manifest_signature_b64', 'authority_public_key_b64', 'authority_key_fingerprint'])) return null
    const manifest = validateCloudRecoveryManifest(row.manifest, expected)
    const receipt = asRecord(row.receipt)
    const digest = receipt && typeof receipt.manifest_sha256 === 'string' ? receipt.manifest_sha256 : ''
    if (!manifest || !isDigest(digest)) return null
    const acknowledgement = validateCloudRecoveryAcknowledgement(row.receipt, manifest, digest)
    if (!acknowledgement || !verifyManifestSignature(manifest, row.manifest_signature_b64, row.authority_public_key_b64, row.authority_key_fingerprint)
      || seenPackages.has(uuidKey(manifest.package_id))
      || seenAcknowledgements.has(uuidKey(acknowledgement.acknowledgement_id))) return null
    if (linkedPublicKey !== null && (row.authority_public_key_b64 !== linkedPublicKey
      || row.authority_key_fingerprint !== linkedFingerprint)) return null
    linkedPublicKey = row.authority_public_key_b64 as string
    linkedFingerprint = row.authority_key_fingerprint as string
    seenPackages.add(uuidKey(manifest.package_id))
    seenAcknowledgements.add(uuidKey(acknowledgement.acknowledgement_id))
    points.push(Object.freeze({
      manifest, acknowledgement,
      manifest_signature_b64: row.manifest_signature_b64 as string,
      authority_public_key_b64: row.authority_public_key_b64 as string,
      authority_key_fingerprint: row.authority_key_fingerprint as string
    }))
  }
  return Object.freeze(points)
}

function isJwt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 16_384
    && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
}

function statusTimestamp(value: unknown): value is string | null {
  return value === null || isTimestamp(value)
}

/** Read only an authenticated, receiver-reported recovery status. */
export async function requestCloudRecoveryStatus(options: {
  projectOrigin: string | null
  publishableKey: string | null
  timeoutMs: number
  jwt: unknown
  scope: CloudRecoveryStatusScopeV1
}): Promise<CloudRecoveryStatus> {
  const { projectOrigin, publishableKey, timeoutMs, scope } = options
  if (!projectOrigin) return readCloudRecoveryStatus(scope.business_id)
  if (!isJwt(options.jwt)) throw new Error('Sign in to the verified recovery account to check cloud recovery status.')
  if (!publishableKey || !isPublicRecoveryKey(publishableKey)) throw new Error('The dedicated recovery Auth public project key is not configured or valid.')
  if (!isUuid(scope.business_id) || !isUuid(scope.authority_id)
    || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) {
    throw new Error('The local Bar authority scope could not be verified.')
  }
  const endpoint = recoveryEndpoint(projectOrigin)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.jwt}`, apikey: publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'status', business_id: scope.business_id, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch }),
      redirect: 'manual',
      signal: controller.signal
    })
    if (response.url && response.url !== endpoint.toString()) throw new Error('The authenticated recovery status endpoint redirected the request; credentials were not forwarded.')
    const text = await readBoundedResponseText(response, 64 * 1024, 'recovery status')
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error('The recovery receiver returned an unreadable status response.') }
    const envelope = asRecord(parsed)
    const row = asRecord(envelope?.status) ?? envelope
    if (!response.ok) {
      const error = asRecord(row?.error)
      const message = typeof error?.message === 'string' ? error.message.slice(0, 300)
        : typeof row?.message === 'string' ? row.message.slice(0, 300)
          : 'The authenticated cloud recovery status could not be read.'
      throw new Error(message)
    }
    if (!row || row.contract_version !== CLOUD_RECOVERY_CONTRACT_VERSION
      || row.business_id !== scope.business_id || row.authority_id !== scope.authority_id
      || row.authority_epoch !== scope.authority_epoch
      || !['unprotected', 'protected', 'stale'].includes(String(row.status))
      || !['not_configured', 'verified'].includes(String(row.owner_link))
      || !['not_configured', 'enabled'].includes(String(row.automatic_backup))
      || typeof row.enabled !== 'boolean' || !statusTimestamp(row.last_recoverable_at)
      || !statusTimestamp(row.last_acknowledged_at)
      || !Number.isSafeInteger(row.pending_packages) || Number(row.pending_packages) < 0
      || typeof row.restore_available !== 'boolean'
      || row.separate_from_reporting !== true
      || !(row.last_error === null || typeof row.last_error === 'string' && row.last_error.length <= 500)) {
      throw new Error('The recovery receiver returned incomplete or mismatched business evidence. Protection cannot be confirmed.')
    }
    if (row.status === 'protected' && (row.enabled !== true || row.owner_link !== 'verified'
      || typeof row.last_recoverable_at !== 'string' || typeof row.last_acknowledged_at !== 'string'
      || Date.parse(row.last_recoverable_at) > Date.parse(row.last_acknowledged_at)
      || row.restore_available !== true)) {
      throw new Error('The recovery receiver returned no valid acknowledgement for the reported recoverable point. Protection cannot be confirmed.')
    }
    return Object.freeze({
      status: row.status as CloudRecoveryStatus['status'], enabled: row.enabled,
      owner_link: row.owner_link as CloudRecoveryStatus['owner_link'],
      // Owner-triggered uploads use a separate explicit path. No recurring
      // worker or protected automatic Auth-session source is provisioned, so
      // do not claim that the next package will be uploaded automatically.
      automatic_backup: 'not_configured',
      last_recoverable_at: row.last_recoverable_at as string | null,
      last_acknowledged_at: row.last_acknowledged_at as string | null,
      pending_packages: Number(row.pending_packages), separate_from_reporting: true,
      restore_available: row.restore_available,
      reason: `${typeof row.reason === 'string' ? row.reason.slice(0, 350) : 'Status is reported by the authenticated recovery receiver.'} Automatic encrypted uploads remain unavailable until a protected recovery session source and complete coverage scheduler are provisioned.`,
      business_id: scope.business_id, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
      last_error: row.last_error as string | null
    })
  } finally {
    clearTimeout(timer)
  }
}

export function readCloudRecoveryStatus(businessId?: string): CloudRecoveryStatus {
  return Object.freeze({
    status: 'disabled',
    enabled: false,
    owner_link: 'not_configured',
    automatic_backup: 'not_configured',
    last_recoverable_at: null,
    last_acknowledged_at: null,
    pending_packages: null,
    separate_from_reporting: true,
    restore_available: false,
    reason: 'Cloud recovery is not configured for this local Bar. Owner verification, a trusted authority certificate, private encrypted backup storage and a restore receiver are still required. Local trading and local recovery remain independent.',
    ...(businessId ? { business_id: businessId } : {})
  })
}
