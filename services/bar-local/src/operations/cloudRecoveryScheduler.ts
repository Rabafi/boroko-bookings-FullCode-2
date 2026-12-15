import { randomUUID } from 'node:crypto'
import type { CloudRecoveryAcknowledgementV1, CloudRecoveryCutoffV1, CloudRecoveryScopeV1 } from './cloudRecovery.js'

const MIN_INTERVAL_MS = 15 * 60_000
const MAX_INTERVAL_MS = 24 * 60 * 60_000
const RETRY_DELAY_MS = 60_000

export interface CloudRecoveryReadinessV1 {
  readonly private_receiver_configured: boolean
  readonly issuer_root_verified: boolean
  readonly protected_authority_signer_available: boolean
  readonly complete_artifact_collector_available: boolean
  readonly protected_owner_session_refresh_available: boolean
  readonly recovery_encryption_key_available: boolean
  readonly owner_link_verified: boolean
  readonly verified_owner_auth_user_id: string | null
  readonly verified_local_owner_staff_id: string | null
  readonly every_till_watermark_and_pending_operation_covered: boolean
  /** Owner-approved basis for the coverage above; never inferred from a seed. */
  readonly till_coverage_basis: 'live_till_watermark' | 'fresh_signed_checkpoint' | 'none'
  readonly receiver_acknowledgement_readback_available: boolean
  readonly exclusive_primary_lease_available: boolean
}

export interface CloudRecoveryScheduleAttemptV1 {
  readonly request_id: string
  readonly state: 'selected' | 'prepared' | 'started' | 'unknown'
  readonly selected_at: string
  readonly started_at: string | null
  readonly attempt_count: number
  readonly manifest_sha256: string | null
  readonly last_error: string | null
}

export interface CloudRecoveryScheduleAcknowledgementV1 {
  readonly acknowledgement_id: string
  readonly request_id: string
  readonly manifest_sha256: string
  readonly recoverable_at: string
  readonly confirmed_at: string
}

/** Contains no credentials, key material, or bearer tokens. */
export interface CloudRecoveryScheduleCheckpointV1 {
  readonly schema: 1
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly revision: number
  readonly next_due_at: string
  readonly attempt: CloudRecoveryScheduleAttemptV1 | null
  readonly last_acknowledgement: CloudRecoveryScheduleAcknowledgementV1 | null
  readonly last_error: string | null
}

/**
 * The implementation must durably fsync/commit the exact scope-bound record
 * before returning true. The scheduler intentionally does not choose a file,
 * encryption key, ACL, or database table for this store.
 */
export interface DurableCloudRecoveryScheduleStoreV1 {
  readonly durability: 'durable_atomic_scope_cas'
  read(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryScheduleCheckpointV1 | null>
  compareAndSwap(
    scope: CloudRecoveryScopeV1,
    expectedRevision: number | null,
    next: CloudRecoveryScheduleCheckpointV1
  ): Promise<boolean>
  readNextCutoff(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryCutoffV1 | null>
  readCutoff(scope: CloudRecoveryScopeV1, triggerId: string): Promise<CloudRecoveryCutoffV1 | null>
  markCutoff(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
    state: 'prepared' | 'started' | 'unknown', manifestSha256: string | null, walFlushLsn: string | null, error: string | null): Promise<CloudRecoveryCutoffV1 | null>
  acknowledgeCutoff(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
    acknowledgement: CloudRecoveryScheduleAcknowledgementV1,
    coverage: { readonly cutoff_id: string; readonly covered_commit_sequence: number; readonly covered_wal_flush_lsn: string }): Promise<boolean>
  /** Owner-triggered exact ack that may reconcile a cutoff the scheduler is also processing. */
  acknowledgeCutoffDirect(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
    acknowledgement: CloudRecoveryScheduleAcknowledgementV1,
    coverage: { readonly cutoff_id: string; readonly covered_commit_sequence: number; readonly covered_wal_flush_lsn: string }): Promise<boolean>
  enqueueShutdownCutoff(): Promise<{ scope: CloudRecoveryScopeV1; trigger_id: string; request_id: string; commit_sequence: number; wal_flush_lsn: string | null; state: string; revision: number }>
  enqueueDesktopQuit(): Promise<{ scope: CloudRecoveryScopeV1; trigger_id: string; request_id: string; commit_sequence: number; wal_flush_lsn: string; committed_at: string; state: string; revision: number }>
  pendingCutoffCount(scope: CloudRecoveryScopeV1): Promise<number>
}

export interface CloudRecoveryOwnerSessionV1 {
  readonly jwt: string
  readonly auth_user_id: string
  readonly auth_email_verified: true
  readonly owner_link_verified: true
  readonly local_owner_staff_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
}

export interface CloudRecoveryVerifiedUploadV1 {
  readonly acknowledgement: CloudRecoveryAcknowledgementV1
  readonly manifest_sha256: string
}

export interface CloudRecoveryPreparedPackageV1 {
  readonly package_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly manifest_sha256: string
  /** Exact signed manifest object set, used to bind the receiver acknowledgement. */
  readonly object_ids: readonly string[]
  readonly coverage_verified: true
  readonly chain_integrity_verified: true
  readonly key_material_included: false
  readonly cutoff?: {
    readonly trigger_id: string
    readonly operation_id: string | null
    readonly commit_sequence: number
    readonly wal_flush_lsn: string
    readonly committed_at: string
    readonly recoverable_at: string
  }
}

export interface CloudRecoveryPrimaryLeaseV1 {
  /** Must fail if the service lost single-writer authority or the lease. */
  assertCurrent(): Promise<void>
  release(): Promise<void>
}

export interface CloudRecoverySchedulerDependenciesV1 {
  readonly store: DurableCloudRecoveryScheduleStoreV1
  readonly interval_ms: number
  readonly getScope: () => Promise<CloudRecoveryScopeV1>
  readonly getReadiness: (scope: CloudRecoveryScopeV1) => Promise<CloudRecoveryReadinessV1>
  readonly tryAcquirePrimaryLease: (scope: CloudRecoveryScopeV1) => Promise<CloudRecoveryPrimaryLeaseV1 | null>
  /** Returns a short-lived token in memory only, bound to a verified owner link for this exact scope. */
  readonly getVerifiedOwnerSession: (scope: CloudRecoveryScopeV1) => Promise<CloudRecoveryOwnerSessionV1 | null>
  /** Must return an immutable, fully encrypted package and verify all coverage before any network upload. */
  readonly prepareExactPackage: (input: {
    scope: CloudRecoveryScopeV1
    requestId: string
    cutoff?: CloudRecoveryCutoffV1
  }) => Promise<CloudRecoveryPreparedPackageV1>
  /**
   * Must resume/reconcile the same request_id and manifest digest, validate
   * the exact signed manifest, upload encrypted objects, and return only after
   * authenticated receiver acknowledgement and read-back status agree.
   */
  readonly uploadExactPackage: (input: {
    scope: CloudRecoveryScopeV1
    requestId: string
    expectedManifestSha256: string
    authJwt: string
  }) => Promise<CloudRecoveryVerifiedUploadV1>
  readonly now?: () => number
}

export interface CloudRecoverySchedulerStatusV1 {
  readonly status: 'not_configured' | 'unprotected' | 'uploading' | 'protected' | 'stale' | 'failed'
  readonly automatic_backup: 'not_configured' | 'enabled'
  readonly scheduler_started: boolean
  readonly missing_primitives: readonly string[]
  readonly next_due_at: string | null
  readonly last_recoverable_at: string | null
  readonly last_error: string | null
  readonly reason: string
}

export interface CloudRecoverySchedulerV1 {
  getStatus(): CloudRecoverySchedulerStatusV1
  start(): Promise<CloudRecoverySchedulerStatusV1>
  stop(options?: { readonly waitForCurrentRun?: boolean }): Promise<void>
  runDueNow(): Promise<CloudRecoverySchedulerStatusV1>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const DIGEST_RE = /^[a-f0-9]{64}$/
const LSN_RE = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i

function lsnValue(value: unknown): bigint | null {
  if (typeof value !== 'string' || !LSN_RE.test(value)) return null
  const [high, low] = value.split('/')
  try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
}

const REQUIRED_READINESS: ReadonlyArray<readonly [keyof CloudRecoveryReadinessV1, string]> = Object.freeze([
  ['private_receiver_configured', 'private recovery receiver configuration'],
  ['issuer_root_verified', 'independently provisioned receiver issuer root'],
  ['protected_authority_signer_available', 'machine-protected per-Bar authority signer'],
  ['complete_artifact_collector_available', 'complete serialized database/WAL/assets/till/pending-operation collector'],
  ['protected_owner_session_refresh_available', 'protected owner recovery session with refresh'],
  ['recovery_encryption_key_available', 'separately held recovery encryption key'],
  ['owner_link_verified', 'verified owner link for this Bar'],
  ['receiver_acknowledgement_readback_available', 'authenticated acknowledgement and exact receiver read-back'],
  ['exclusive_primary_lease_available', 'exclusive current-primary lease']
])

function isScope(value: unknown): value is CloudRecoveryScopeV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.business_id === 'string' && UUID_RE.test(row.business_id)
    && typeof row.authority_id === 'string' && UUID_RE.test(row.authority_id)
    && Number.isSafeInteger(row.authority_epoch) && Number(row.authority_epoch) >= 0
}

function sameScope(left: CloudRecoveryScopeV1, right: CloudRecoveryScopeV1): boolean {
  return left.business_id === right.business_id && left.authority_id === right.authority_id
    && left.authority_epoch === right.authority_epoch
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value))
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'The recovery package outcome is unknown.'
  return String(message)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted token]')
    .replace(/(authorization|access[_-]?token|refresh[_-]?token|password|secret|recovery[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 500)
}

function missingReadiness(value: CloudRecoveryReadinessV1): string[] {
  const missing = REQUIRED_READINESS.filter(([key]) => value[key] !== true).map(([, label]) => label)
  // The owner-approved basis (2026-12-07) accepts a fresh signed checkpoint per
  // till as coverage; a live watermark proof is stronger and also accepted.
  const tillCovered = value.every_till_watermark_and_pending_operation_covered === true
    || value.till_coverage_basis === 'fresh_signed_checkpoint'
  if (!tillCovered) missing.push('complete latest till watermarks or fresh signed checkpoints and exact pending-operation reconciliation')
  if (value.owner_link_verified === true
    && (!value.verified_owner_auth_user_id || !UUID_RE.test(value.verified_owner_auth_user_id)
      || !value.verified_local_owner_staff_id || !UUID_RE.test(value.verified_local_owner_staff_id))) {
    missing.push('verified Auth subject and local owner identity bound to this Bar')
  }
  return missing
}

function assertCheckpoint(value: unknown, scope: CloudRecoveryScopeV1): CloudRecoveryScheduleCheckpointV1 | null {
  if (value === null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The durable cloud recovery schedule record is malformed; preserve it for owner review.')
  const row = value as Record<string, unknown>
  if (row.schema !== 1 || row.business_id !== scope.business_id || row.authority_id !== scope.authority_id
    || row.authority_epoch !== scope.authority_epoch || !Number.isSafeInteger(row.revision) || Number(row.revision) < 0
    || !isTimestamp(row.next_due_at) || !(row.last_error === null || typeof row.last_error === 'string' && row.last_error.length <= 500)) {
    throw new Error('The durable cloud recovery schedule belongs to a different Bar or authority epoch, or is invalid. It was not replaced.')
  }
  if (!(row.attempt === null || (row.attempt && typeof row.attempt === 'object' && !Array.isArray(row.attempt)))) {
    throw new Error('The durable cloud recovery attempt record is invalid. It was not replaced.')
  }
  if (row.attempt !== null) {
    const attempt = row.attempt as Record<string, unknown>
    if (typeof attempt.request_id !== 'string' || !UUID_RE.test(attempt.request_id)
      || !['selected', 'prepared', 'started', 'unknown'].includes(String(attempt.state))
      || !isTimestamp(attempt.selected_at) || !(attempt.started_at === null || isTimestamp(attempt.started_at))
      || !Number.isSafeInteger(attempt.attempt_count) || Number(attempt.attempt_count) < 0
      || !(attempt.manifest_sha256 === null || DIGEST_RE.test(String(attempt.manifest_sha256)))
      || (['prepared', 'started', 'unknown'].includes(String(attempt.state)) && !DIGEST_RE.test(String(attempt.manifest_sha256)))
      || !(attempt.last_error === null || typeof attempt.last_error === 'string' && attempt.last_error.length <= 500)) {
      throw new Error('The durable cloud recovery attempt identity or outcome is invalid. It was not replaced.')
    }
  }
  if (!(row.last_acknowledgement === null || (row.last_acknowledgement && typeof row.last_acknowledgement === 'object' && !Array.isArray(row.last_acknowledgement)))) {
    throw new Error('The saved cloud recovery acknowledgement is invalid. It was not replaced.')
  }
  if (row.last_acknowledgement !== null) {
    const ack = row.last_acknowledgement as Record<string, unknown>
    if (typeof ack.acknowledgement_id !== 'string' || !UUID_RE.test(ack.acknowledgement_id)
      || typeof ack.request_id !== 'string' || !UUID_RE.test(ack.request_id)
      || !DIGEST_RE.test(String(ack.manifest_sha256)) || !isTimestamp(ack.recoverable_at) || !isTimestamp(ack.confirmed_at)) {
      throw new Error('The saved cloud recovery acknowledgement is incomplete. It was not replaced.')
    }
  }
  return row as unknown as CloudRecoveryScheduleCheckpointV1
}

function validateVerifiedUpload(
  value: CloudRecoveryVerifiedUploadV1,
  scope: CloudRecoveryScopeV1,
  requestId: string,
  expectedObjectIds: readonly string[],
  nowMs: number,
  expectedCutoff: { readonly cutoff_id: string; readonly commit_sequence: number; readonly wal_flush_lsn: string }
): CloudRecoveryScheduleAcknowledgementV1 | null {
  const ack = value?.acknowledgement as CloudRecoveryAcknowledgementV1 | undefined
  const expectedIds = [...expectedObjectIds].map(id => id.toLowerCase()).sort()
  const actualIds = Array.isArray(ack?.acknowledged_object_ids)
    ? ack.acknowledged_object_ids.map(id => typeof id === 'string' ? id.toLowerCase() : '').sort()
    : []
  if (!ack || ack.contract_version !== 1 || ack.status !== 'acknowledged'
    || ack.business_id !== scope.business_id || ack.authority_id !== scope.authority_id
    || ack.authority_epoch !== scope.authority_epoch || ack.package_id !== requestId
    || !UUID_RE.test(ack.acknowledgement_id) || !DIGEST_RE.test(value.manifest_sha256)
    || ack.manifest_sha256 !== value.manifest_sha256 || !isTimestamp(ack.recoverable_at)
    || !isTimestamp(ack.confirmed_at) || Date.parse(ack.recoverable_at) > Date.parse(ack.confirmed_at)
    || Date.parse(ack.confirmed_at) > nowMs + 5 * 60_000
    || ack.chain_integrity_verified !== true || ack.coverage_verified !== true
    || ack.key_material_included !== false || !Array.isArray(ack.acknowledged_object_ids)
    || ack.cutoff_id !== expectedCutoff.cutoff_id
    || ack.covered_commit_sequence !== expectedCutoff.commit_sequence
    || ack.covered_wal_flush_lsn !== expectedCutoff.wal_flush_lsn
    || !UUID_RE.test(expectedCutoff.cutoff_id)
    || !Number.isSafeInteger(expectedCutoff.commit_sequence) || expectedCutoff.commit_sequence < 0
    || lsnValue(expectedCutoff.wal_flush_lsn) === null
    || expectedIds.length === 0
    || expectedIds.some((id, index) => !UUID_RE.test(id) || index > 0 && id === expectedIds[index - 1])
    || actualIds.length !== expectedIds.length
    || actualIds.some((id, index) => !UUID_RE.test(id) || index > 0 && id === actualIds[index - 1])
    || actualIds.some((id, index) => id !== expectedIds[index])) return null
  return Object.freeze({
    acknowledgement_id: ack.acknowledgement_id,
    request_id: requestId,
    manifest_sha256: value.manifest_sha256,
    recoverable_at: ack.recoverable_at,
    confirmed_at: ack.confirmed_at
  })
}

function initialCheckpoint(scope: CloudRecoveryScopeV1, dueAt: string): CloudRecoveryScheduleCheckpointV1 {
  return Object.freeze({ schema: 1, business_id: scope.business_id, authority_id: scope.authority_id,
    authority_epoch: scope.authority_epoch, revision: 0, next_due_at: dueAt, attempt: null,
    last_acknowledgement: null, last_error: null })
}

/**
 * Automatic encrypted recovery scheduler. It is deliberately dependency
 * injected: this module does not create a signer, auth credential, storage
 * path, secret key, or database lease. The service must provide all of them
 * from independently trusted, protected sources before start() will schedule.
 */
export function createCloudRecoveryScheduler(deps: CloudRecoverySchedulerDependenciesV1): CloudRecoverySchedulerV1 {
  const now = deps.now ?? Date.now
  const missingConfiguration: string[] = []
  if (deps.store?.durability !== 'durable_atomic_scope_cas') missingConfiguration.push('trusted durable scope-bound schedule store')
  if (typeof deps.store?.read !== 'function' || typeof deps.store?.compareAndSwap !== 'function') {
    missingConfiguration.push('durable schedule read and atomic compare-and-swap operations')
  }
  if (typeof deps.store?.readNextCutoff !== 'function' || typeof deps.store?.markCutoff !== 'function'
    || typeof deps.store?.acknowledgeCutoff !== 'function' || typeof deps.store?.pendingCutoffCount !== 'function') {
    missingConfiguration.push('durable close/shutdown cutoff outbox and exact acknowledgement contract')
  }
  if (typeof deps.getScope !== 'function' || typeof deps.getReadiness !== 'function'
    || typeof deps.tryAcquirePrimaryLease !== 'function' || typeof deps.getVerifiedOwnerSession !== 'function'
    || typeof deps.prepareExactPackage !== 'function' || typeof deps.uploadExactPackage !== 'function') {
    missingConfiguration.push('trusted scope, lease, auth, package, and receiver providers')
  }
  if (deps.now !== undefined && typeof deps.now !== 'function') missingConfiguration.push('trusted clock provider')
  if (!Number.isSafeInteger(deps.interval_ms) || deps.interval_ms < MIN_INTERVAL_MS || deps.interval_ms > MAX_INTERVAL_MS) {
    missingConfiguration.push('approved backup interval between 15 minutes and 24 hours')
  }
  let status: CloudRecoverySchedulerStatusV1 = Object.freeze({
    status: 'not_configured', automatic_backup: 'not_configured', scheduler_started: false,
    missing_primitives: Object.freeze(missingConfiguration), next_due_at: null, last_recoverable_at: null,
    last_error: null, reason: 'Automatic encrypted cloud recovery is disabled until every protected dependency is supplied.'
  })
  let started = false
  let timer: NodeJS.Timeout | null = null
  let running: Promise<CloudRecoverySchedulerStatusV1> | null = null

  const updateStatus = (next: Omit<CloudRecoverySchedulerStatusV1, 'scheduler_started'>) => {
    status = Object.freeze({ ...next, scheduler_started: started })
    return status
  }

  const readSnapshot = async (scope: CloudRecoveryScopeV1) => {
    const snapshot = await deps.getReadiness(scope)
    return missingReadiness(snapshot)
  }

  const save = async (
    scope: CloudRecoveryScopeV1,
    previous: CloudRecoveryScheduleCheckpointV1 | null,
    next: CloudRecoveryScheduleCheckpointV1
  ) => {
    const saved = await deps.store.compareAndSwap(scope, previous?.revision ?? null, next)
    if (!saved) throw new Error('Another recovery scheduler changed this exact Bar schedule. Preserve its selected package ID and reconcile before retrying.')
    return next
  }

  const statusFromCheckpoint = (checkpoint: CloudRecoveryScheduleCheckpointV1, error: string | null = checkpoint.last_error) => {
    const ack = checkpoint.last_acknowledgement
    const age = ack ? now() - Date.parse(ack.confirmed_at) : Number.POSITIVE_INFINITY
    const fresh = Boolean(ack && age >= 0 && age <= deps.interval_ms * 2)
    return updateStatus({
      status: ack ? (fresh ? 'protected' : 'stale') : error ? 'failed' : checkpoint.attempt ? 'uploading' : 'unprotected',
      automatic_backup: started ? 'enabled' : 'not_configured',
      missing_primitives: Object.freeze([]),
      next_due_at: checkpoint.next_due_at,
      last_recoverable_at: ack?.recoverable_at ?? null,
      last_error: error,
      reason: error
        ? `${error} The exact saved request ID remains reserved for safe reconciliation.`
        : fresh
          ? 'The latest exact encrypted recovery package was acknowledged and remains within the configured freshness interval.'
          : 'No sufficiently recent acknowledged encrypted recovery point is available.'
    })
  }

  const isCutoff = (value: unknown, scope: CloudRecoveryScopeV1): value is CloudRecoveryCutoffV1 => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const row = value as Record<string, unknown>
    return row.business_id === scope.business_id && row.authority_id === scope.authority_id
      && row.authority_epoch === scope.authority_epoch
      && typeof row.trigger_id === 'string' && UUID_RE.test(row.trigger_id)
      && typeof row.request_id === 'string' && UUID_RE.test(row.request_id)
      && (row.outlet_id === null || typeof row.outlet_id === 'string' && UUID_RE.test(row.outlet_id))
      && typeof row.trigger_kind === 'string'
      && ['shift_close', 'cashup_submit', 'cashup_handover', 'cashup_review', 'drawer_review', 'day_close_approval', 'service_shutdown', 'desktop_quit'].includes(String(row.trigger_kind))
      && (row.operation_id === null || typeof row.operation_id === 'string' && UUID_RE.test(row.operation_id))
      && Number.isSafeInteger(row.commit_sequence) && Number(row.commit_sequence) >= 0
      && (row.wal_flush_lsn === null || typeof row.wal_flush_lsn === 'string' && lsnValue(row.wal_flush_lsn) !== null)
      && isTimestamp(row.committed_at)
      && ['pending', 'prepared', 'started', 'unknown'].includes(String(row.state))
      && Number.isSafeInteger(row.revision) && Number(row.revision) >= 0
      && Number.isSafeInteger(row.attempt_count) && Number(row.attempt_count) >= 0
      && (row.manifest_sha256 === null || DIGEST_RE.test(String(row.manifest_sha256)))
      && (row.last_error === null || typeof row.last_error === 'string' && row.last_error.length <= 500)
  }

  const processCutoff = async (scope: CloudRecoveryScopeV1, readiness: CloudRecoveryReadinessV1,
    lease: CloudRecoveryPrimaryLeaseV1, cutoffInput: CloudRecoveryCutoffV1): Promise<CloudRecoverySchedulerStatusV1> => {
    let cutoff = cutoffInput
    let uploadInvoked = false
    try {
      const nullOperationKind = cutoff.trigger_kind === 'service_shutdown' || cutoff.trigger_kind === 'desktop_quit'
      if (!isCutoff(cutoff, scope)
        || (!nullOperationKind && (!cutoff.outlet_id || !cutoff.operation_id))
        || (nullOperationKind && (cutoff.outlet_id !== null || cutoff.operation_id !== null))) {
        throw new Error('The durable cutoff row does not prove one valid committed Bar operation or shutdown/desktop-close watermark.')
      }
      const session = await deps.getVerifiedOwnerSession(scope)
      if (!session || !UUID_RE.test(session.auth_user_id)
        || session.auth_user_id !== readiness.verified_owner_auth_user_id
        || !UUID_RE.test(session.local_owner_staff_id)
        || session.local_owner_staff_id !== readiness.verified_local_owner_staff_id
        || session.auth_email_verified !== true || session.owner_link_verified !== true
        || session.business_id !== scope.business_id || session.authority_id !== scope.authority_id
        || session.authority_epoch !== scope.authority_epoch
        || typeof session.jwt !== 'string' || session.jwt.length > 16_384 || !JWT_RE.test(session.jwt)) {
        throw new Error('A refreshable, email-verified recovery owner session linked to this exact Bar is unavailable.')
      }
      await lease.assertCurrent()
      const before = await deps.getScope()
      if (!isScope(before) || !sameScope(before, scope)) throw new Error('The Bar authority changed before this exact close cutoff was collected.')
      const prepared = await deps.prepareExactPackage({ scope, requestId: cutoff.request_id, cutoff })
      if (!prepared || prepared.package_id !== cutoff.request_id || prepared.business_id !== scope.business_id
        || prepared.authority_id !== scope.authority_id || prepared.authority_epoch !== scope.authority_epoch
        || !DIGEST_RE.test(prepared.manifest_sha256) || prepared.coverage_verified !== true
        || prepared.chain_integrity_verified !== true || prepared.key_material_included !== false
        || !Array.isArray(prepared.object_ids) || prepared.object_ids.length === 0
        || prepared.object_ids.some((id, index) => typeof id !== 'string' || !UUID_RE.test(id)
          || prepared.object_ids.indexOf(id) !== index)
        || !prepared.cutoff || prepared.cutoff.trigger_id !== cutoff.trigger_id
        || prepared.cutoff.operation_id !== cutoff.operation_id
        || prepared.cutoff.commit_sequence < cutoff.commit_sequence
        || (cutoff.wal_flush_lsn !== null && (lsnValue(prepared.cutoff.wal_flush_lsn) === null
          || lsnValue(cutoff.wal_flush_lsn) === null
          || lsnValue(prepared.cutoff.wal_flush_lsn)! < lsnValue(cutoff.wal_flush_lsn)!))
        || prepared.cutoff.committed_at !== cutoff.committed_at
        || !isTimestamp(prepared.cutoff.recoverable_at)
        || Date.parse(prepared.cutoff.recoverable_at) < Date.parse(cutoff.committed_at)) {
        throw new Error('The package collector did not prove that the exact saved package cutoff reaches this committed operation sequence and WAL position.')
      }
      if (cutoff.manifest_sha256 && cutoff.manifest_sha256 !== prepared.manifest_sha256) {
        throw new Error('The durable cutoff request now resolves to a different manifest digest; no replacement package was uploaded.')
      }
      const markedPrepared = await deps.store.markCutoff(scope, cutoff, 'prepared', prepared.manifest_sha256, prepared.cutoff.wal_flush_lsn, null)
      if (!markedPrepared) throw new Error('The durable cutoff changed while its exact package was being prepared.')
      cutoff = markedPrepared
      await lease.assertCurrent()
      const beforeNetwork = await deps.getScope()
      if (!isScope(beforeNetwork) || !sameScope(beforeNetwork, scope)) throw new Error('The Bar authority changed before the exact cutoff upload.')
      const markedStarted = await deps.store.markCutoff(scope, cutoff, 'started', prepared.manifest_sha256, prepared.cutoff.wal_flush_lsn, null)
      if (!markedStarted) throw new Error('The durable cutoff changed before its upload could be recorded.')
      cutoff = markedStarted
      uploadInvoked = true
      const upload = await deps.uploadExactPackage({ scope, requestId: cutoff.request_id,
        expectedManifestSha256: prepared.manifest_sha256, authJwt: session.jwt })
      const acknowledgement = validateVerifiedUpload(upload, scope, cutoff.request_id, prepared.object_ids, now(), {
        cutoff_id: prepared.cutoff.trigger_id,
        commit_sequence: prepared.cutoff.commit_sequence,
        wal_flush_lsn: prepared.cutoff.wal_flush_lsn
      })
      if (!acknowledgement || acknowledgement.manifest_sha256 !== prepared.manifest_sha256
        || Date.parse(acknowledgement.recoverable_at) < Date.parse(cutoff.committed_at)) {
        throw new Error('The authenticated receiver acknowledgement/read-back does not prove this exact cutoff package.')
      }
      await lease.assertCurrent()
      const after = await deps.getScope()
      if (!isScope(after) || !sameScope(after, scope)) throw new Error('The Bar authority changed while the cutoff upload was in flight.')
      const savedAck = await deps.store.acknowledgeCutoff(scope, cutoff, acknowledgement, {
        cutoff_id: upload.acknowledgement.cutoff_id,
        covered_commit_sequence: upload.acknowledgement.covered_commit_sequence,
        covered_wal_flush_lsn: upload.acknowledgement.covered_wal_flush_lsn
      })
      if (!savedAck) throw new Error('The exact receiver acknowledgement could not be saved against the durable cutoff.')

      const prior = assertCheckpoint(await deps.store.read(scope), scope)
      const time = now()
      const pending = await deps.store.pendingCutoffCount(scope)
      const base = prior ?? initialCheckpoint(scope, new Date(time).toISOString())
      const next: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...base,
        revision: prior ? prior.revision + 1 : 0,
        next_due_at: new Date(pending > 0 ? time + 1_000 : time + deps.interval_ms).toISOString(),
        last_acknowledgement: acknowledgement, last_error: null })
      await save(scope, prior, next)
      if (pending > 0) return updateStatus({ status: 'stale', automatic_backup: 'enabled',
        missing_primitives: Object.freeze([]), next_due_at: next.next_due_at,
        last_recoverable_at: acknowledgement.recoverable_at, last_error: null,
        reason: `${pending} committed close or shutdown cutoff(s) remain pending; the latest acknowledgement does not cover them yet.` })
      return statusFromCheckpoint(next, null)
    } catch (error) {
      const message = boundedError(error)
      await deps.store.markCutoff(scope, cutoff, uploadInvoked ? 'unknown' : (cutoff.manifest_sha256 ? 'prepared' : 'unknown'),
        cutoff.manifest_sha256, cutoff.wal_flush_lsn, message).catch(() => null)
      const checkpoint = await deps.store.read(scope).then(value => assertCheckpoint(value, scope)).catch(() => null)
      return updateStatus({ status: checkpoint?.last_acknowledgement ? 'stale' : uploadInvoked ? 'failed' : 'uploading',
        automatic_backup: 'enabled', missing_primitives: Object.freeze([]),
        next_due_at: new Date(now() + RETRY_DELAY_MS).toISOString(),
        last_recoverable_at: checkpoint?.last_acknowledgement?.recoverable_at ?? null, last_error: message,
        reason: uploadInvoked
          ? 'The receiver outcome is unknown for this exact saved cutoff request. It remains queued for same-request reconciliation; no newer recovery point is claimed.'
          : 'This committed cutoff remains pending because no exact receiver acknowledgement was confirmed.' })
    }
  }

  const halt = () => {
    started = false
    if (timer) clearTimeout(timer)
    timer = null
  }

  const run = async (): Promise<CloudRecoverySchedulerStatusV1> => {
    if (missingConfiguration.length) return updateStatus({
      status: 'not_configured', automatic_backup: 'not_configured',
      missing_primitives: Object.freeze([...missingConfiguration]), next_due_at: null,
      last_recoverable_at: null, last_error: null,
      reason: `Automatic cloud recovery is disabled: ${missingConfiguration.join('; ')}.`
    })
    let scope: CloudRecoveryScopeV1
    let readiness: CloudRecoveryReadinessV1
    try {
      const current = await deps.getScope()
      if (!isScope(current)) throw new Error('The current Bar authority scope is invalid.')
      scope = Object.freeze({ business_id: current.business_id, authority_id: current.authority_id, authority_epoch: current.authority_epoch })
      readiness = await deps.getReadiness(scope)
      const missing = missingReadiness(readiness)
      if (missing.length) {
        halt()
        return updateStatus({
        status: 'not_configured', automatic_backup: 'not_configured', missing_primitives: Object.freeze(missing),
        next_due_at: null, last_recoverable_at: null, last_error: null,
        reason: `Automatic cloud recovery is disabled: ${missing.join('; ')}.`
        })
      }
    } catch (error) {
      halt()
      return updateStatus({ status: 'not_configured', automatic_backup: 'not_configured',
        missing_primitives: Object.freeze(['verified current Bar authority scope and recovery readiness']),
        next_due_at: null, last_recoverable_at: null, last_error: boundedError(error),
        reason: 'Automatic cloud recovery is disabled because its current scope or trusted prerequisites could not be verified.' })
    }

    let lease: CloudRecoveryPrimaryLeaseV1 | null = null
    try {
      lease = await deps.tryAcquirePrimaryLease(scope)
      if (!lease) {
        const leaseMessage = 'The exclusive current-primary recovery lease could not be acquired or verified.'
        let checkpoint: CloudRecoveryScheduleCheckpointV1 | null = null
        let checkpointReadError: string | null = null
        try { checkpoint = assertCheckpoint(await deps.store.read(scope), scope) }
        catch (error) { checkpointReadError = boundedError(error) }
        const message = checkpointReadError
          ? `${leaseMessage} Saved recovery status could not be read: ${checkpointReadError}`
          : leaseMessage
        return updateStatus({ status: 'failed', automatic_backup: 'enabled',
          missing_primitives: Object.freeze(['exclusive current-primary recovery lease']),
          next_due_at: new Date(now() + RETRY_DELAY_MS).toISOString(),
          last_recoverable_at: checkpoint?.last_acknowledgement?.recoverable_at ?? null,
          last_error: message,
          reason: checkpointReadError
            ? 'No recovery package was prepared or uploaded because the primary lease could not be proven. The scoped schedule record was also unreadable, so no previous recoverable point is claimed; the scheduler will retry in 60 seconds.'
            : 'No recovery package was prepared or uploaded because this service could not prove it is the exclusive current Bar primary. The scheduler will retry lease acquisition in 60 seconds without selecting a new package request.' })
      }
      await lease.assertCurrent()
      const cutoff = await deps.store.readNextCutoff(scope)
      if (cutoff) return await processCutoff(scope, readiness, lease, cutoff)
      const stored = assertCheckpoint(await deps.store.read(scope), scope)
      const time = now()
      const nowIso = new Date(time).toISOString()
      let checkpoint = stored
      if (!checkpoint) {
        checkpoint = initialCheckpoint(scope, nowIso)
        checkpoint = await save(scope, null, checkpoint)
      }
      if (Date.parse(checkpoint.next_due_at) > time) return statusFromCheckpoint(checkpoint)

      // The request/package identity is durably selected before credentials,
      // filesystem capture, or network activity. Any restart or uncertain
      // response reuses this ID; no new ID is chosen until exact acknowledgement.
      if (!checkpoint.attempt) {
        const selected: CloudRecoveryScheduleCheckpointV1 = Object.freeze({
          ...checkpoint,
          revision: checkpoint.revision + 1,
          attempt: Object.freeze({ request_id: randomUUID(), state: 'selected', selected_at: nowIso,
            started_at: null, attempt_count: 0, manifest_sha256: null, last_error: null }),
          last_error: null
        })
        checkpoint = await save(scope, checkpoint, selected)
      }
      const requestId = checkpoint.attempt!.request_id
      const session = await deps.getVerifiedOwnerSession(scope)
      if (!session || !UUID_RE.test(session.auth_user_id)
        || session.auth_user_id !== readiness.verified_owner_auth_user_id
        || !UUID_RE.test(session.local_owner_staff_id)
        || session.local_owner_staff_id !== readiness.verified_local_owner_staff_id
        || session.auth_email_verified !== true
        || session.owner_link_verified !== true || session.business_id !== scope.business_id
        || session.authority_id !== scope.authority_id || session.authority_epoch !== scope.authority_epoch
        || typeof session.jwt !== 'string' || session.jwt.length > 16_384 || !JWT_RE.test(session.jwt)) {
        const message = 'A refreshable, email-verified recovery owner session linked to this exact Bar is unavailable.'
        const next: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...checkpoint,
          revision: checkpoint.revision + 1, next_due_at: new Date(time + RETRY_DELAY_MS).toISOString(), last_error: message,
          attempt: Object.freeze({ ...checkpoint.attempt!, last_error: message }) })
        await save(scope, checkpoint, next)
        return statusFromCheckpoint(next, message)
      }
      await lease.assertCurrent()
      const currentBeforeUpload = await deps.getScope()
      if (!isScope(currentBeforeUpload) || !sameScope(currentBeforeUpload, scope)) {
        throw new Error('The Bar authority changed before upload. The exact selected request remains saved under the prior authority epoch.')
      }
      let uploadInvoked = false
      try {
        const prepared = await deps.prepareExactPackage({ scope, requestId })
        if (!prepared || prepared.package_id !== requestId || prepared.business_id !== scope.business_id
          || prepared.authority_id !== scope.authority_id || prepared.authority_epoch !== scope.authority_epoch
          || !DIGEST_RE.test(prepared.manifest_sha256) || prepared.coverage_verified !== true
          || !Array.isArray(prepared.object_ids)
          || prepared.object_ids.length === 0
          || prepared.object_ids.some((id, index) => typeof id !== 'string' || !UUID_RE.test(id)
            || prepared.object_ids.indexOf(id) !== index)
          || prepared.chain_integrity_verified !== true || prepared.key_material_included !== false
          || !prepared.cutoff) {
          throw new Error('The protected collector did not return a complete encrypted package with its exact cutoff for this exact request and Bar scope.')
        }
        if (checkpoint.attempt!.manifest_sha256 && checkpoint.attempt!.manifest_sha256 !== prepared.manifest_sha256) {
          throw new Error('The saved request ID now resolves to a different manifest digest. No replacement package was uploaded.')
        }
        if (checkpoint.attempt!.state === 'selected' || checkpoint.attempt!.manifest_sha256 === null) {
          const preparedAttempt = Object.freeze({ ...checkpoint.attempt!, state: 'prepared' as const,
            manifest_sha256: prepared.manifest_sha256, last_error: null })
          const preparedCheckpoint: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...checkpoint,
            revision: checkpoint.revision + 1, attempt: preparedAttempt, last_error: null })
          checkpoint = await save(scope, checkpoint, preparedCheckpoint)
        }
        await lease.assertCurrent()
        const scopeBeforeNetwork = await deps.getScope()
        if (!isScope(scopeBeforeNetwork) || !sameScope(scopeBeforeNetwork, scope)) {
          throw new Error('The Bar authority changed before upload. The exact prepared package remains saved under the prior authority epoch.')
        }
        const startedAttempt = Object.freeze({ ...checkpoint.attempt!, state: 'started' as const,
          started_at: checkpoint.attempt!.started_at ?? nowIso,
          attempt_count: checkpoint.attempt!.attempt_count + 1, last_error: null })
        const startedCheckpoint: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...checkpoint,
          revision: checkpoint.revision + 1, attempt: startedAttempt, last_error: null })
        checkpoint = await save(scope, checkpoint, startedCheckpoint)
        uploadInvoked = true
        const result = await deps.uploadExactPackage({ scope, requestId,
          expectedManifestSha256: prepared.manifest_sha256, authJwt: session.jwt })
        const acknowledgement = validateVerifiedUpload(result, scope, requestId, prepared.object_ids, now(), {
          cutoff_id: prepared.cutoff.trigger_id,
          commit_sequence: prepared.cutoff.commit_sequence,
          wal_flush_lsn: prepared.cutoff.wal_flush_lsn
        })
        if (!acknowledgement || acknowledgement.manifest_sha256 !== prepared.manifest_sha256) {
          throw new Error('The exact package acknowledgement or receiver read-back was incomplete or mismatched.')
        }
        await lease.assertCurrent()
        const currentAfterUpload = await deps.getScope()
        if (!isScope(currentAfterUpload) || !sameScope(currentAfterUpload, scope)) {
          throw new Error('The Bar authority changed during upload. Its acknowledged package is retained as an uncertain outcome for the previous authority epoch.')
        }
        const confirmedAt = Date.parse(acknowledgement.confirmed_at)
        const next: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...checkpoint,
          revision: checkpoint.revision + 1,
          next_due_at: new Date(Math.max(time, confirmedAt) + deps.interval_ms).toISOString(),
          attempt: null, last_acknowledgement: acknowledgement, last_error: null })
        await save(scope, checkpoint, next)
        return statusFromCheckpoint(next, null)
      } catch (error) {
        const message = boundedError(error)
        // A started request means the remote outcome can be ambiguous. Keep
        // both the exact package ID and any prepared manifest digest so retry
        // can only reconcile the same immutable package.
        const failedAttempt = Object.freeze({ ...checkpoint.attempt!,
          state: uploadInvoked ? 'unknown' as const : checkpoint.attempt!.state,
          last_error: message })
        const next: CloudRecoveryScheduleCheckpointV1 = Object.freeze({ ...checkpoint,
          revision: checkpoint.revision + 1,
          next_due_at: new Date(now() + RETRY_DELAY_MS).toISOString(),
          attempt: failedAttempt, last_error: message })
        await save(scope, checkpoint, next)
        return statusFromCheckpoint(next, message)
      }
    } catch (error) {
      const message = boundedError(error)
      return updateStatus({ status: 'failed', automatic_backup: 'not_configured',
        missing_primitives: Object.freeze([]), next_due_at: null, last_recoverable_at: null,
        last_error: message,
        reason: 'Automatic cloud recovery stopped before a verified acknowledgement; no protection is claimed.' })
    } finally {
      if (lease) await lease.release().catch(() => undefined)
    }
  }

  const schedule = () => {
    if (!started || timer) return
    const due = status.next_due_at ? Date.parse(status.next_due_at) : now() + deps.interval_ms
    const delay = Math.max(1_000, Math.min(2_147_000_000, due - now()))
    timer = setTimeout(() => {
      timer = null
      if (!started) return
      void runDueNow().catch(() => undefined)
    }, delay)
    timer.unref?.()
  }

  const runDueNow = async (): Promise<CloudRecoverySchedulerStatusV1> => {
    if (!started) return status
    if (running) return running
    const current = run()
    running = current
    try { return await current } finally {
      if (running === current) running = null
      schedule()
    }
  }

  return Object.freeze({
    getStatus: () => status,
    start: async () => {
      if (started) return status
      if (missingConfiguration.length) return updateStatus({ status: 'not_configured', automatic_backup: 'not_configured',
        missing_primitives: Object.freeze([...missingConfiguration]), next_due_at: null, last_recoverable_at: null,
        last_error: null, reason: `Automatic cloud recovery is disabled: ${missingConfiguration.join('; ')}.` })
      try {
        const scope = await deps.getScope()
        if (!isScope(scope)) throw new Error('The current Bar authority scope is invalid.')
        const missing = await readSnapshot(scope)
        if (missing.length) return updateStatus({ status: 'not_configured', automatic_backup: 'not_configured',
          missing_primitives: Object.freeze(missing), next_due_at: null, last_recoverable_at: null,
          last_error: null, reason: `Automatic cloud recovery is disabled: ${missing.join('; ')}.` })
      } catch (error) {
        return updateStatus({ status: 'not_configured', automatic_backup: 'not_configured',
          missing_primitives: Object.freeze(['verified current Bar authority scope and recovery readiness']),
          next_due_at: null, last_recoverable_at: null, last_error: boundedError(error),
          reason: 'Automatic cloud recovery is disabled because its current scope or trusted prerequisites could not be verified.' })
      }
      started = true
      status = Object.freeze({ ...status, scheduler_started: true })
      const result = await runDueNow()
      schedule()
      return result
    },
    stop: async (options: { readonly waitForCurrentRun?: boolean } = {}) => {
      started = false
      if (timer) clearTimeout(timer)
      timer = null
      // Service shutdown may durably leave a started/unknown exact package for
      // same-request reconciliation on next boot. Do not wait forever on a
      // network/collector promise after the outer shutdown budget expires.
      if (options.waitForCurrentRun !== false && running) await running.catch(() => undefined)
      status = Object.freeze({ ...status, scheduler_started: false,
        automatic_backup: status.status === 'protected' || status.status === 'stale' ? 'not_configured' : status.automatic_backup })
    },
    runDueNow
  })
}
