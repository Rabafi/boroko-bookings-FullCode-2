import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'

/**
 * Witness / arbiter for Bar automatic failover.
 *
 * The witness is deliberately small: it owns one durable, monotonically
 * increasing epoch and one time-limited lease. It never sees financial data and
 * never decides what to promote. A host may only write while it holds a live
 * lease, and a promotion always consumes a new epoch, so two hosts cannot both
 * hold the right to write for the same epoch.
 *
 * Failure policy: the witness fails closed. A missing, corrupt or unreadable
 * state file refuses to start instead of resetting the epoch to zero, because
 * a reset epoch could grant the same fencing token twice.
 */

export type WitnessRole = 'primary' | 'standby'

export interface WitnessPromotionFenceProof {
  provider_id: string
  proof_id: string
  cluster_id: string
  old_instance_id: string
  old_process_id: string
  candidate_instance_id: string
  candidate_process_id: string
  previous_epoch: number
  promotion_epoch: number
  /** Final flushed WAL location captured only after the provider revoked the old primary's storage writes. */
  final_primary_lsn: string
  old_host_powered_off: true
  old_storage_write_access_revoked: true
  completed_at: string
  signature: string
}

/** Exact proof scope expected for one authority-epoch transition. */
export interface WitnessPromotionFenceExpectation {
  clusterId: string
  oldHolderId: string | null
  oldProcessId: string | null
  candidateId: string
  candidateProcessId: string
  previousEpoch: number
  promotionEpoch: number
}

/**
 * Provider signature verification is deliberately supplied by the deployment
 * trust integration. A witness without that verifier must reject promotion;
 * a shaped, non-empty signature is never sufficient evidence.
 */
export type WitnessPromotionFenceVerifier = (
  proof: WitnessPromotionFenceProof,
  expected: WitnessPromotionFenceExpectation
) => boolean

/** Durability the leaseholder reported when it last took or renewed the lease.
 *  A standby must not promote on top of a primary that was writing without
 *  synchronous replication, because the last acknowledged sales could be lost. */
export type WitnessDurability = 'candidate_remote_apply' | 'single_host'

export type WitnessErrorCode =
  | 'WITNESS_STATE_MISSING'
  | 'WITNESS_STATE_CORRUPT'
  | 'WITNESS_STATE_CLUSTER_MISMATCH'
  | 'WITNESS_CLUSTER_MISMATCH'
  | 'WITNESS_AUTH_INVALID'
  | 'WITNESS_TIMESTAMP_INVALID'
  | 'WITNESS_REPLAY'
  | 'WITNESS_REPLAY_COOLDOWN'
  | 'WITNESS_BODY_INVALID'
  | 'WITNESS_ROUTE_NOT_FOUND'
  | 'WITNESS_METHOD_INVALID'
  | 'WITNESS_LEASE_HELD'
  | 'WITNESS_LEASE_LOST'
  | 'WITNESS_EPOCH_MISMATCH'
  | 'WITNESS_LSN_REGRESSION'
  | 'WITNESS_CANDIDATE_BEHIND_FENCE_BARRIER'
  | 'WITNESS_FENCE_PROOF_REQUIRED'
  | 'WITNESS_FENCE_PROOF_INVALID'
  | 'WITNESS_UNREACHABLE'
  | 'WITNESS_PROTOCOL_INVALID'
  | 'WITNESS_DURABILITY_UNCERTAIN'
  | 'WITNESS_REFUSED'
  | 'WITNESS_INTERNAL'

export class WitnessError extends Error {
  readonly code: WitnessErrorCode
  readonly status: number
  readonly details: Record<string, unknown>

  constructor(code: WitnessErrorCode, message: string, options: { status?: number; details?: Record<string, unknown> } = {}) {
    super(message)
    this.name = 'WitnessError'
    this.code = code
    this.status = options.status ?? 500
    this.details = options.details ?? {}
  }
}

export interface WitnessState {
  version: 5
  cluster_id: string
  epoch: number
  holder_id: string | null
  holder_process_id: string | null
  holder_role: WitnessRole | null
  lease_expires_at: number | null
  holder_lsn: string | null
  holder_lsn_at: number | null
  holder_durability: WitnessDurability | null
  holder_sync_candidate_id: string | null
  holder_fence_proof: WitnessPromotionFenceProof | null
  authority_url: string | null
  /** Recent authenticated request nonces are durable across witness restarts. */
  request_nonces: Array<{ nonce: string; seen_at: number }>
  /** Authenticated control traffic stays closed after legacy state migration until old signed requests expire. */
  replay_not_before: number
  updated_at: number
  checksum: string
}

export interface WitnessSnapshot {
  cluster_id: string
  epoch: number
  holder_id: string | null
  holder_process_id: string | null
  holder_role: WitnessRole | null
  lease_expires_at: number | null
  leased: boolean
  holder_lsn: string | null
  holder_lsn_at: number | null
  holder_durability: WitnessDurability | null
  holder_sync_candidate_id: string | null
  holder_fence_proof: WitnessPromotionFenceProof | null
  authority_url: string | null
  server_time: number
}

export interface WitnessLeaseGrant {
  epoch: number
  holder_id: string
  expires_at: number
  server_time: number
}

const LEASE_TTL_FLOOR_MS = 5000
const TIMESTAMP_WINDOW_MS = 120_000
const MAX_NONCE_ENTRIES = 20_000
const MAX_BODY_BYTES = 8192
const STATE_VERSION = 5

function validRequestNonceLedger(value: unknown): value is Array<{ nonce: string; seen_at: number }> {
  if (!Array.isArray(value) || value.length > MAX_NONCE_ENTRIES) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const row = item as Record<string, unknown>
    if (Object.keys(row).length !== 2 || !Object.hasOwn(row, 'nonce') || !Object.hasOwn(row, 'seen_at')
      || typeof row.nonce !== 'string' || !/^[0-9a-f]{32}$/i.test(row.nonce)
      || typeof row.seen_at !== 'number' || !Number.isSafeInteger(row.seen_at) || row.seen_at < 1) return false
    const normalized = row.nonce.toLowerCase()
    if (seen.has(normalized)) return false
    seen.add(normalized)
  }
  return true
}

function checksumFor(state: Omit<WitnessState, 'checksum'>): string {
  const canonical = [
    state.version,
    state.cluster_id,
    state.epoch,
    state.holder_id ?? '',
    state.holder_role ?? '',
    state.lease_expires_at ?? '',
    state.holder_lsn ?? '',
    state.holder_lsn_at ?? '',
    state.holder_durability ?? '',
    ...(state.version >= 2 ? [
      state.holder_sync_candidate_id ?? '',
      state.holder_fence_proof === null
        ? ''
        : createHash('sha256').update(JSON.stringify(state.holder_fence_proof), 'utf8').digest('hex')
    ] : []),
    ...(state.version >= 3 ? [state.holder_process_id ?? ''] : []),
    ...(state.version >= 4 ? [JSON.stringify(state.request_nonces.map(({ nonce, seen_at }) => [nonce, seen_at]))] : []),
    ...(state.version >= 5 ? [state.replay_not_before] : []),
    state.authority_url ?? '',
    state.updated_at
  ].join('|')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function assertSafeToken(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value) || value.length > max) {
    throw new WitnessError('WITNESS_BODY_INVALID', `${field} is not a valid witness identifier.`, { status: 400 })
  }
  return value
}

function assertRole(value: unknown): WitnessRole {
  if (value !== 'primary' && value !== 'standby') {
    throw new WitnessError('WITNESS_BODY_INVALID', 'role must be primary or standby.', { status: 400 })
  }
  return value
}

function optionalUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') {
    throw new WitnessError('WITNESS_BODY_INVALID', 'authority_url must be a string.', { status: 400 })
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new WitnessError('WITNESS_BODY_INVALID', 'authority_url is not a valid URL.', { status: 400 })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WitnessError('WITNESS_BODY_INVALID', 'authority_url must use http or https.', { status: 400 })
  }
  if (url.username || url.password) {
    throw new WitnessError('WITNESS_BODY_INVALID', 'authority_url must not embed credentials.', { status: 400 })
  }
  return url.toString()
}

function optionalLsn(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(value)) {
    throw new WitnessError('WITNESS_BODY_INVALID', 'lsn must be a PostgreSQL LSN such as 0/1A2B3C.', { status: 400 })
  }
  return value.toUpperCase()
}

function compareLsn(left: string, right: string): number {
  const [leftHigh, leftLow] = left.split('/')
  const [rightHigh, rightLow] = right.split('/')
  const leftValue = (BigInt(`0x${leftHigh}`) << 32n) | BigInt(`0x${leftLow}`)
  const rightValue = (BigInt(`0x${rightHigh}`) << 32n) | BigInt(`0x${rightLow}`)
  return leftValue === rightValue ? 0 : leftValue < rightValue ? -1 : 1
}

/**
 * Check that a candidate has replayed through the final WAL barrier named by a
 * signed provider fence proof. This checks ordering and shape only; callers
 * must verify the provider signature independently before relying on it.
 */
export function promotionFenceReplayBarrierReached(
  proof: Pick<WitnessPromotionFenceProof, 'final_primary_lsn'> | null | undefined,
  candidateReplayLsn: unknown
): boolean {
  try {
    if (!proof) return false
    const finalLsn = optionalLsn(proof.final_primary_lsn)
    const replayLsn = optionalLsn(candidateReplayLsn)
    return finalLsn !== null && replayLsn !== null && compareLsn(replayLsn, finalLsn) >= 0
  } catch {
    return false
  }
}

function optionalDurability(value: unknown): WitnessDurability | null {
  if (value === undefined || value === null || value === '') return null
  if (value !== 'candidate_remote_apply' && value !== 'single_host') {
    throw new WitnessError('WITNESS_BODY_INVALID', 'durability must be candidate_remote_apply or single_host.', { status: 400 })
  }
  return value
}

function optionalCandidateId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  return assertSafeToken(value, 'sync_candidate_id', 127)
}

export function promotionFenceProofMatches(value: unknown, expected: WitnessPromotionFenceExpectation): value is WitnessPromotionFenceProof {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proof = value as Record<string, unknown>
  return typeof proof.provider_id === 'string' && proof.provider_id.trim() !== ''
    && typeof proof.proof_id === 'string' && proof.proof_id.trim() !== ''
    && typeof proof.signature === 'string' && proof.signature.trim() !== ''
    && proof.cluster_id === expected.clusterId
    && proof.old_instance_id === expected.oldHolderId
    && expected.oldHolderId !== expected.candidateId
    && proof.old_process_id === expected.oldProcessId
    && proof.candidate_instance_id === expected.candidateId
    && proof.candidate_process_id === expected.candidateProcessId
    && expected.oldProcessId !== expected.candidateProcessId
    && proof.previous_epoch === expected.previousEpoch
    && proof.promotion_epoch === expected.promotionEpoch
    && typeof proof.final_primary_lsn === 'string'
    && /^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(proof.final_primary_lsn)
    && proof.old_host_powered_off === true
    && proof.old_storage_write_access_revoked === true
    && typeof proof.completed_at === 'string'
    && Number.isFinite(Date.parse(proof.completed_at))
}

function optionalFenceProof(value: unknown, expected: WitnessPromotionFenceExpectation): WitnessPromotionFenceProof | null {
  if (value === undefined || value === null) return null
  if (!promotionFenceProofMatches(value, expected)) {
    throw new WitnessError('WITNESS_FENCE_PROOF_INVALID', 'The promotion fence proof does not match the witness holder, cluster and epoch.', { status: 409 })
  }
  return value
}

export interface WitnessStoreOptions {
  now?: () => number
  monotonicNow?: () => number
  maxLeaseTtlMs?: number
  verifyPromotionFenceProof?: WitnessPromotionFenceVerifier
}

function ttl(value: unknown, maxMs: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < LEASE_TTL_FLOOR_MS || parsed > maxMs) {
    throw new WitnessError('WITNESS_BODY_INVALID', `ttl_ms must be an integer between ${LEASE_TTL_FLOOR_MS} and ${maxMs}.`, { status: 400 })
  }
  return parsed
}

export class WitnessStore {
  readonly file: string
  readonly clusterId: string
  private state: WitnessState
  private readonly wallNow: () => number
  private readonly monotonicNow: () => number
  private readonly wallAnchor: number
  private readonly monotonicAnchor: number
  private readonly maxLeaseTtlMs: number
  private verifyPromotionFenceProof: WitnessPromotionFenceVerifier | null
  private leaseDeadlineMono: number | null = null
  private durabilityFault: WitnessError | null = null

  private constructor(file: string, clusterId: string, state: WitnessState, options: WitnessStoreOptions) {
    this.file = file
    this.clusterId = clusterId
    this.state = state
    this.wallNow = options.now ?? (() => Date.now())
    this.monotonicNow = options.monotonicNow ?? (() => performance.now())
    this.wallAnchor = this.wallNow()
    this.monotonicAnchor = this.monotonicNow()
    this.maxLeaseTtlMs = options.maxLeaseTtlMs ?? 120_000
    this.verifyPromotionFenceProof = options.verifyPromotionFenceProof ?? null
  }

  /** Install the deployment's provider verifier once, before serving requests. */
  setPromotionFenceVerifier(verifier: WitnessPromotionFenceVerifier): void {
    if (this.verifyPromotionFenceProof && this.verifyPromotionFenceProof !== verifier) {
      throw new WitnessError('WITNESS_REFUSED', 'A promotion proof verifier is already configured for this witness.', { status: 409 })
    }
    this.verifyPromotionFenceProof = verifier
  }

  static open(file: string, clusterId: string, options: WitnessStoreOptions = {}): WitnessStore {
    const resolved = path.resolve(file)
    const backup = `${resolved}.bak`
    if (!existsSync(resolved)) {
      if (existsSync(backup)) {
        throw new WitnessError(
          'WITNESS_STATE_MISSING',
          'The witness state file is missing but a previous copy exists. Refusing to reset the epoch; restore the state file before starting the witness.',
          { details: { state_file: resolved, backup_file: backup } }
        )
      }
      const initial: Omit<WitnessState, 'checksum'> = {
        version: STATE_VERSION,
        cluster_id: clusterId,
        epoch: 0,
        holder_id: null,
        holder_process_id: null,
        holder_role: null,
        lease_expires_at: null,
        holder_lsn: null,
        holder_lsn_at: null,
        holder_durability: null,
        holder_sync_candidate_id: null,
        holder_fence_proof: null,
        authority_url: null,
        request_nonces: [],
        replay_not_before: 0,
        updated_at: (options.now ?? (() => Date.now()))()
      }
      const state: WitnessState = { ...initial, checksum: checksumFor(initial) }
      persist(resolved, state, null)
      return new WitnessStore(resolved, clusterId, state, options)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(resolved, 'utf8'))
    } catch {
      throw new WitnessError('WITNESS_STATE_CORRUPT', 'The witness state file is not valid JSON. Refusing to start; restore a verified copy.', {
        details: { state_file: resolved }
      })
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new WitnessError('WITNESS_STATE_CORRUPT', 'The witness state file is not a state object.', { details: { state_file: resolved } })
    }
    const candidate = parsed as Record<string, unknown>
    if (
      (candidate.version !== 1 && candidate.version !== 2 && candidate.version !== 3 && candidate.version !== 4 && candidate.version !== STATE_VERSION)
      || typeof candidate.cluster_id !== 'string'
      || typeof candidate.epoch !== 'number'
      || !Number.isInteger(candidate.epoch)
      || candidate.epoch < 0
      || typeof candidate.updated_at !== 'number'
      || typeof candidate.checksum !== 'string'
      || (Number(candidate.version) >= 4 && !validRequestNonceLedger(candidate.request_nonces))
      || (candidate.version === STATE_VERSION && (typeof candidate.replay_not_before !== 'number' || !Number.isSafeInteger(candidate.replay_not_before) || candidate.replay_not_before < 0))
    ) {
      throw new WitnessError('WITNESS_STATE_CORRUPT', 'The witness state file is missing required fields. Refusing to start.', {
        details: { state_file: resolved }
      })
    }
    const checksumCandidate = { ...candidate } as Record<string, unknown>
    delete checksumCandidate.checksum
    if (checksumFor(checksumCandidate as unknown as Omit<WitnessState, 'checksum'>) !== candidate.checksum) {
      throw new WitnessError('WITNESS_STATE_CORRUPT', 'The witness state checksum does not match. Refusing to start; restore a verified copy.', {
        details: { state_file: resolved }
      })
    }
    if (candidate.cluster_id !== clusterId) {
      throw new WitnessError('WITNESS_STATE_CLUSTER_MISMATCH', 'The witness state belongs to a different cluster.', {
        details: { expected: clusterId, recorded: candidate.cluster_id }
      })
    }
    const oldVersion = Number(candidate.version) < 2
    const oldProcessVersion = Number(candidate.version) < 3
    const migrationNow = (options.now ?? (() => Date.now()))()
    const stateBase = {
      ...(candidate as unknown as Record<string, unknown>),
      version: STATE_VERSION,
      holder_process_id: oldProcessVersion
        ? (typeof candidate.holder_id === 'string' ? `legacy-epoch-${candidate.epoch}` : null)
        : optionalCandidateId(candidate.holder_process_id),
      holder_sync_candidate_id: oldVersion ? null : optionalCandidateId(candidate.holder_sync_candidate_id),
      holder_fence_proof: oldVersion || typeof candidate.holder_fence_proof !== 'object' || candidate.holder_fence_proof === null || Array.isArray(candidate.holder_fence_proof)
        ? null
        : candidate.holder_fence_proof as WitnessPromotionFenceProof,
      holder_durability: oldVersion || (candidate.holder_durability !== 'candidate_remote_apply' && candidate.holder_durability !== 'single_host')
        ? null
        : candidate.holder_durability,
      request_nonces: Number(candidate.version) >= 4 && validRequestNonceLedger(candidate.request_nonces)
        ? candidate.request_nonces
        : [],
      replay_not_before: candidate.version === STATE_VERSION
        ? candidate.replay_not_before as number
        : Number(candidate.version) < 4
          ? Math.ceil(migrationNow + 2 * TIMESTAMP_WINDOW_MS + 1)
          : 0
    } as Omit<WitnessState, 'checksum'>
    const state: WitnessState = { ...stateBase, checksum: checksumFor(stateBase) }
    const previous = candidate as unknown as WitnessState
    if (oldVersion || state.checksum !== candidate.checksum) {
      persist(resolved, state, previous)
    }
    const store = new WitnessStore(resolved, clusterId, state, options)
    if (state.holder_id !== null) {
      // A process restart cannot safely infer how much of the old monotonic
      // lease elapsed. Hold the prior owner for a full maximum lease TTL.
      store.leaseDeadlineMono = store.monotonicNow() + store.maxLeaseTtlMs
      const held: Omit<WitnessState, 'checksum'> = {
        ...state,
        lease_expires_at: store.logicalNow() + store.maxLeaseTtlMs,
        updated_at: store.logicalNow()
      }
      store.commit(held)
    }
    return store
  }

  private logicalNow(): number {
    // performance.now() is fractional; lease timestamps are integer epoch
    // milliseconds on the wire and the client correctly rejects floats.
    return Math.floor(this.wallAnchor + Math.max(0, this.monotonicNow() - this.monotonicAnchor))
  }

  snapshot(now?: number): WitnessSnapshot {
    this.assertDurabilityHealthy()
    const observed = now ?? this.logicalNow()
    return {
      cluster_id: this.state.cluster_id,
      epoch: this.state.epoch,
      holder_id: this.state.holder_id,
      holder_process_id: this.state.holder_process_id,
      holder_role: this.state.holder_role,
      lease_expires_at: this.state.lease_expires_at,
      leased: now === undefined
        ? this.leaseDeadlineMono !== null && this.leaseDeadlineMono > this.monotonicNow()
        : this.state.lease_expires_at !== null && this.state.lease_expires_at > observed,
      holder_lsn: this.state.holder_lsn,
      holder_lsn_at: this.state.holder_lsn_at,
      holder_durability: this.state.holder_durability,
      holder_sync_candidate_id: this.state.holder_sync_candidate_id,
      holder_fence_proof: this.state.holder_fence_proof,
      authority_url: this.state.authority_url,
      server_time: observed
    }
  }

  hasConsumedRequestNonce(nonce: string): boolean {
    this.assertDurabilityHealthy()
    const normalized = nonce.toLowerCase()
    return this.state.request_nonces.some((entry) => entry.nonce.toLowerCase() === normalized)
  }

  replayCooldownActive(observedAt = this.logicalNow()): boolean {
    return this.state.replay_not_before > observedAt
  }

  replayCooldownUntil(): number {
    return this.state.replay_not_before
  }

  /** Persist a signed request nonce before its lease command can mutate state. */
  consumeAuthenticatedRequestNonce(nonce: string, observedAt: number): boolean {
    if (!/^[0-9a-f]{32}$/i.test(nonce) || !Number.isSafeInteger(observedAt) || observedAt < 1) {
      throw new WitnessError('WITNESS_AUTH_INVALID', 'The witness request replay marker is invalid.', { status: 401 })
    }
    const normalized = nonce.toLowerCase()
    if (this.hasConsumedRequestNonce(normalized)) return false

    const retained = this.state.request_nonces.filter((entry) => observedAt - entry.seen_at <= TIMESTAMP_WINDOW_MS * 2)
    if (retained.length >= MAX_NONCE_ENTRIES) {
      throw new WitnessError('WITNESS_REFUSED', 'The durable replay window is full. The witness is refusing new requests rather than forget a nonce that may still be replayed.', { status: 503 })
    }
    retained.push({ nonce: normalized, seen_at: observedAt })
    const { checksum: _checksum, ...stateWithoutChecksum } = this.state
    this.commit({ ...stateWithoutChecksum, request_nonces: retained })
    return true
  }

  acquire(input: {
    holderId: string
    processId: string
    role: WitnessRole
    expectedEpoch?: number | null
    ttlMs: number
    lsn?: string | null
    durability?: WitnessDurability | null
    syncCandidateId?: string | null
    promotionFenceProof?: WitnessPromotionFenceProof | null
    authorityUrl?: string | null
  }, now?: number, maxLeaseTtlMs = this.maxLeaseTtlMs): WitnessLeaseGrant {
    const eventNow = now ?? this.logicalNow()
    const holderId = assertSafeToken(input.holderId, 'holder_id', 127)
    const processId = assertSafeToken(input.processId, 'holder_process_id', 127)
    const role = assertRole(input.role)
    const ttlMs = ttl(input.ttlMs, maxLeaseTtlMs)
    const lsn = optionalLsn(input.lsn)
    const durability = optionalDurability(input.durability)
    const syncCandidateId = optionalCandidateId(input.syncCandidateId)
    const authorityUrl = optionalUrl(input.authorityUrl)
    const current = this.state
    const leased = this.leaseDeadlineMono !== null && this.leaseDeadlineMono > this.monotonicNow()

    if (current.holder_id !== null && leased
      && (current.holder_id !== holderId || current.holder_process_id !== processId)) {
      throw new WitnessError('WITNESS_LEASE_HELD', 'Another host holds a live witness lease.', {
        status: 409,
        details: {
          epoch: current.epoch,
          holder_id: current.holder_id,
          lease_expires_at: current.lease_expires_at
        }
      })
    }
    if (input.expectedEpoch !== undefined && input.expectedEpoch !== null && input.expectedEpoch !== current.epoch) {
      throw new WitnessError('WITNESS_EPOCH_MISMATCH', 'The expected epoch no longer matches the witness.', {
        status: 409,
        details: { expected: input.expectedEpoch, observed: current.epoch }
      })
    }

    const sameHolder = current.holder_id === holderId && current.holder_process_id === processId
    // A delayed acquire from the same process is still a renewal. Once the
    // lease expired it must not revive that epoch: a candidate may already be
    // proving the old host fence. Re-entry now requires a new process identity
    // and the normal proof-bound epoch transition.
    if (sameHolder && !leased) {
      throw new WitnessError('WITNESS_LEASE_LOST', 'The witness lease has expired. This process cannot reacquire the expired epoch; re-enrol it through the fenced authority recovery path.', {
        status: 409,
        details: { epoch: current.epoch, holder_id: current.holder_id, lease_expires_at: current.lease_expires_at }
      })
    }
    if (sameHolder && lsn !== null && current.holder_lsn !== null && compareLsn(lsn, current.holder_lsn) < 0) {
      throw new WitnessError('WITNESS_LSN_REGRESSION', 'The holder WAL position cannot move behind its last accepted recovery barrier.', {
        status: 409, details: { accepted_lsn: current.holder_lsn, supplied_lsn: lsn, epoch: current.epoch }
      })
    }
    const epoch = sameHolder ? current.epoch : current.epoch + 1
    let promotionFenceProof = sameHolder ? current.holder_fence_proof : null
    if (!sameHolder && current.holder_id !== null) {
      if (input.promotionFenceProof === undefined || input.promotionFenceProof === null) {
        throw new WitnessError('WITNESS_FENCE_PROOF_REQUIRED', 'A different holder cannot acquire a new epoch without a typed old-primary host and storage fence proof.', { status: 409 })
      }
      const expected: WitnessPromotionFenceExpectation = {
        clusterId: this.clusterId,
        oldHolderId: current.holder_id,
        oldProcessId: current.holder_process_id,
        candidateId: holderId,
        candidateProcessId: processId,
        previousEpoch: current.epoch,
        promotionEpoch: epoch
      }
      promotionFenceProof = optionalFenceProof(input.promotionFenceProof, expected)
      if (!promotionFenceProof || !this.verifyPromotionFenceProof) {
        throw new WitnessError('WITNESS_FENCE_PROOF_REQUIRED', 'The witness has no configured trusted provider verifier. Promotion is refused.', { status: 409 })
      }
      let verified = false
      try { verified = this.verifyPromotionFenceProof(promotionFenceProof, expected) === true } catch { verified = false }
      if (!verified) {
        throw new WitnessError('WITNESS_FENCE_PROOF_INVALID', 'The trusted provider rejected the promotion fence signature. Promotion is refused.', { status: 409 })
      }
    } else if (sameHolder && input.promotionFenceProof !== undefined && input.promotionFenceProof !== null) {
      const supplied = input.promotionFenceProof
      if (!current.holder_fence_proof
        || supplied.proof_id !== current.holder_fence_proof.proof_id
        || supplied.signature !== current.holder_fence_proof.signature
        || supplied.promotion_epoch !== current.epoch
        || supplied.candidate_instance_id !== holderId
        || supplied.candidate_process_id !== processId) {
        throw new WitnessError('WITNESS_FENCE_PROOF_INVALID', 'A holder cannot replace or invent the persisted promotion fence proof.', { status: 409 })
      }
    }
    if (!sameHolder && current.holder_id !== null && promotionFenceProof === null) {
      throw new WitnessError('WITNESS_FENCE_PROOF_REQUIRED', 'The witness refused to advance the authority epoch without a valid old-primary fence proof.', { status: 409 })
    }
    if (promotionFenceProof !== null && !promotionFenceReplayBarrierReached(promotionFenceProof, lsn)) {
      throw new WitnessError('WITNESS_CANDIDATE_BEHIND_FENCE_BARRIER', 'The candidate WAL position is behind the final primary position certified by the host and storage fence.', { status: 409 })
    }
    const next: Omit<WitnessState, 'checksum'> = {
      version: STATE_VERSION,
      cluster_id: this.clusterId,
      epoch,
      holder_id: holderId,
      holder_process_id: processId,
      holder_role: role,
      lease_expires_at: eventNow + ttlMs,
      holder_lsn: lsn ?? (sameHolder ? current.holder_lsn : null),
      holder_lsn_at: lsn !== null ? eventNow : (sameHolder ? current.holder_lsn_at : null),
      holder_durability: durability ?? (sameHolder ? current.holder_durability : null),
      holder_sync_candidate_id: input.syncCandidateId === undefined ? (sameHolder ? current.holder_sync_candidate_id : null) : syncCandidateId,
      holder_fence_proof: promotionFenceProof,
      authority_url: authorityUrl ?? (sameHolder ? current.authority_url : null),
      // Keep the durable replay ledger and legacy-state cooldown when changing
      // lease ownership. Dropping either here would reopen captured requests.
      request_nonces: current.request_nonces,
      replay_not_before: current.replay_not_before,
      updated_at: eventNow
    }
    this.commit(next)
    this.leaseDeadlineMono = this.monotonicNow() + ttlMs
    return { epoch, holder_id: holderId, expires_at: eventNow + ttlMs, server_time: eventNow }
  }

  renew(input: {
    holderId: string
    processId: string
    epoch: number
    ttlMs: number
    lsn?: string | null
    durability?: WitnessDurability | null
    syncCandidateId?: string | null
    authorityUrl?: string | null
  }, now?: number, maxLeaseTtlMs = this.maxLeaseTtlMs): WitnessLeaseGrant {
    const eventNow = now ?? this.logicalNow()
    const holderId = assertSafeToken(input.holderId, 'holder_id', 127)
    const processId = assertSafeToken(input.processId, 'holder_process_id', 127)
    const ttlMs = ttl(input.ttlMs, maxLeaseTtlMs)
    if (!Number.isInteger(input.epoch) || input.epoch <= 0) {
      throw new WitnessError('WITNESS_BODY_INVALID', 'epoch must be a positive integer.', { status: 400 })
    }
    if (this.state.holder_id !== holderId || this.state.holder_process_id !== processId || this.state.epoch !== input.epoch) {
      throw new WitnessError('WITNESS_LEASE_LOST', 'This host no longer owns the witness lease.', {
        status: 409,
        details: {
          holder_id: this.state.holder_id,
          epoch: this.state.epoch,
          lease_expires_at: this.state.lease_expires_at
        }
      })
    }
    if (this.leaseDeadlineMono === null || this.leaseDeadlineMono <= this.monotonicNow()) {
      throw new WitnessError('WITNESS_LEASE_LOST', 'The witness lease has expired. A stale renewal cannot extend it; re-enrol through the fenced authority recovery path.', {
        status: 409,
        details: { epoch: this.state.epoch, holder_id: this.state.holder_id, lease_expires_at: this.state.lease_expires_at }
      })
    }
    const lsn = optionalLsn(input.lsn)
    if (lsn !== null && this.state.holder_lsn !== null && compareLsn(lsn, this.state.holder_lsn) < 0) {
      throw new WitnessError('WITNESS_LSN_REGRESSION', 'The holder WAL position cannot move behind its last accepted recovery barrier.', {
        status: 409, details: { accepted_lsn: this.state.holder_lsn, supplied_lsn: lsn, epoch: this.state.epoch }
      })
    }
    const durability = optionalDurability(input.durability)
    const syncCandidateId = optionalCandidateId(input.syncCandidateId)
    const authorityUrl = optionalUrl(input.authorityUrl)
    const reportedLsn = lsn ?? this.state.holder_lsn
    if (this.state.holder_fence_proof !== null && !promotionFenceReplayBarrierReached(this.state.holder_fence_proof, reportedLsn)) {
      throw new WitnessError('WITNESS_CANDIDATE_BEHIND_FENCE_BARRIER', 'The holder WAL position is behind the final primary position certified by the host and storage fence.', { status: 409 })
    }
    const next: Omit<WitnessState, 'checksum'> = {
      ...this.state,
      lease_expires_at: eventNow + ttlMs,
      holder_lsn: lsn ?? this.state.holder_lsn,
      holder_lsn_at: lsn !== null ? eventNow : this.state.holder_lsn_at,
      holder_durability: durability ?? this.state.holder_durability,
      holder_sync_candidate_id: input.syncCandidateId === undefined ? this.state.holder_sync_candidate_id : syncCandidateId,
      authority_url: authorityUrl ?? this.state.authority_url,
      updated_at: eventNow
    }
    this.commit(next)
    this.leaseDeadlineMono = this.monotonicNow() + ttlMs
    return { epoch: this.state.epoch, holder_id: holderId, expires_at: eventNow + ttlMs, server_time: eventNow }
  }

  release(input: { holderId: string; processId: string; epoch: number }, now?: number): WitnessSnapshot {
    const eventNow = now ?? this.logicalNow()
    const holderId = assertSafeToken(input.holderId, 'holder_id', 127)
    const processId = assertSafeToken(input.processId, 'holder_process_id', 127)
    if (this.state.holder_id !== holderId || this.state.holder_process_id !== processId || this.state.epoch !== input.epoch) {
      throw new WitnessError('WITNESS_LEASE_LOST', 'This host no longer owns the witness lease.', {
        status: 409,
        details: { holder_id: this.state.holder_id, epoch: this.state.epoch }
      })
    }
    const next: Omit<WitnessState, 'checksum'> = {
      ...this.state,
      lease_expires_at: eventNow,
      updated_at: eventNow
    }
    this.commit(next)
    this.leaseDeadlineMono = null
    return this.snapshot(eventNow)
  }

  private commit(next: Omit<WitnessState, 'checksum'>): void {
    this.assertDurabilityHealthy()
    const state: WitnessState = { ...next, checksum: checksumFor(next) }
    try {
      persist(this.file, state, this.state)
    } catch (cause) {
      // A write, file flush, atomic replacement or directory flush can fail
      // after the filesystem has accepted some of the new bytes. Do not keep
      // serving the old in-memory epoch or attempt another state transition:
      // after this point the durable lease state is uncertain until restart
      // and operator reconciliation.
      this.durabilityFault = new WitnessError(
        'WITNESS_DURABILITY_UNCERTAIN',
        'Witness lease state could not be durably confirmed. Lease and state requests are disabled; preserve the state files and inspect them before restarting.',
        { status: 503, details: { cause: cause instanceof Error ? cause.message : 'unknown persistence failure' } }
      )
      throw this.durabilityFault
    }
    this.state = state
  }

  private assertDurabilityHealthy(): void {
    if (this.durabilityFault) throw this.durabilityFault
  }
}

function persist(file: string, state: WitnessState | null, previous: WitnessState | null): void {
  const directory = path.dirname(file)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (state === null) return

  const payload = `${JSON.stringify(state, null, 2)}\n`
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`
  writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600 })
  const fd = openSync(temporary, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  if (previous !== null) {
    // A second copy lets a later start distinguish "never initialised" from
    // "the state file was deleted", which must never reset the epoch.
    const bakPath = `${file}.bak`
    writeFileSync(bakPath, `${JSON.stringify(previous, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    const bakFd = openSync(bakPath, 'r+')
    try { fsyncSync(bakFd) } finally { closeSync(bakFd) }
  }
  renameSync(temporary, file)
  let dirFd: number | null = null
  try {
    // Windows/NTFS: directory fsync is unsupported (EPERM) and same-volume
    // rename durability is provided by the NTFS journal; the file fsync
    // above (and .bak fsync) is the meaningful flush there. POSIX keeps
    // the directory-entry fsync.
    if (process.platform !== 'win32') {
      dirFd = openSync(directory, 'r')
      fsyncSync(dirFd)
    }
  } catch (cause) {
    // A durable lease is the single-writer fence. If the filesystem cannot
    // confirm the atomic rename's directory entry, fail closed instead of
    // claiming that the epoch survived a power loss.
    throw new WitnessError(
      'WITNESS_DURABILITY_UNCERTAIN',
      'The witness filesystem cannot confirm durable lease-state replacement. Do not enable witness failover on this storage.',
      { status: 503, details: { cause: cause instanceof Error ? cause.message : 'directory flush failed' } }
    )
  } finally {
    if (dirFd !== null) closeSync(dirFd)
  }
}

export function signWitnessRequest(
  key: string,
  input: { method: string; path: string; timestamp: number; nonce: string; body: string }
): string {
  const bodyHash = createHash('sha256').update(input.body, 'utf8').digest('hex')
  const canonical = ['v1', input.method.toUpperCase(), input.path, String(input.timestamp), input.nonce, bodyHash].join('\n')
  return createHmac('sha256', key).update(canonical, 'utf8').digest('hex')
}

/** Bind every control reply to the exact signed request. Request HMAC alone
 * does not authenticate a response when the witness URL uses plain HTTP. */
export function signWitnessResponse(
  key: string,
  input: { clusterId: string; method: string; path: string; timestamp: number; nonce: string; status: number; body: string }
): string {
  const bodyHash = createHash('sha256').update(input.body, 'utf8').digest('hex')
  const canonical = ['v1-response', input.clusterId, input.method.toUpperCase(), input.path, String(input.timestamp), input.nonce, String(input.status), bodyHash].join('\n')
  return createHmac('sha256', key).update(canonical, 'utf8').digest('hex')
}

function safeEqualHex(left: string, right: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(left) || !/^[0-9a-f]{64}$/i.test(right)) return false
  const a = Buffer.from(left, 'hex')
  const b = Buffer.from(right, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

export interface WitnessServerOptions {
  store: WitnessStore
  key: string
  clusterId: string
  maxLeaseTtlMs?: number
  now?: () => number
  monotonicNow?: () => number
  logger?: { info?(record: Record<string, unknown>): void; error?(record: Record<string, unknown>): void } | null
}

interface HandlerResult {
  status: number
  body: Record<string, unknown>
}

export function createWitnessRequestHandler(options: WitnessServerOptions) {
  const now = options.now ?? (() => Date.now())
  const maxLeaseTtlMs = options.maxLeaseTtlMs ?? 120_000

  function authenticate(req: IncomingMessage, pathname: string, body: string): { timestamp: number; nonce: string } {
    const cluster = req.headers['x-bar-witness-cluster']
    const timestamp = req.headers['x-bar-witness-timestamp']
    const nonce = req.headers['x-bar-witness-nonce']
    const signature = req.headers['x-bar-witness-signature']
    if (typeof cluster !== 'string' || typeof timestamp !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string') {
      throw new WitnessError('WITNESS_AUTH_INVALID', 'The witness request is not signed.', { status: 401 })
    }
    if (cluster !== options.clusterId) {
      throw new WitnessError('WITNESS_CLUSTER_MISMATCH', 'The witness request targets a different cluster.', { status: 403 })
    }
    if (!/^\d{10,16}$/.test(timestamp) || !/^[0-9a-f]{32}$/i.test(nonce)) {
      throw new WitnessError('WITNESS_AUTH_INVALID', 'The witness request signature envelope is malformed.', { status: 401 })
    }
    const observed = now()
    const sent = Number(timestamp)
    if (Math.abs(observed - sent) > TIMESTAMP_WINDOW_MS) {
      throw new WitnessError('WITNESS_TIMESTAMP_INVALID', 'The witness request timestamp is outside the accepted window.', { status: 401 })
    }
    if (options.store.hasConsumedRequestNonce(nonce)) {
      throw new WitnessError('WITNESS_REPLAY', 'The witness request nonce was already used.', { status: 409 })
    }
    const expected = signWitnessRequest(options.key, {
      method: req.method ?? 'GET',
      path: pathname,
      timestamp: sent,
      nonce,
      body
    })
    if (!safeEqualHex(expected, signature)) {
      throw new WitnessError('WITNESS_AUTH_INVALID', 'The witness request signature is not valid.', { status: 401 })
    }
    if (!options.store.consumeAuthenticatedRequestNonce(nonce, observed)) {
      throw new WitnessError('WITNESS_REPLAY', 'The witness request nonce was already used.', { status: 409 })
    }
    return { timestamp: sent, nonce }
  }

  return async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    readBody: () => Promise<string>
  ): Promise<boolean> {
    const pathname = url.pathname
    const known =
      (req.method === 'POST' && pathname === '/v1/witness/lease/acquire')
      || (req.method === 'POST' && pathname === '/v1/witness/lease/renew')
      || (req.method === 'POST' && pathname === '/v1/witness/lease/release')
      || (req.method === 'GET' && pathname === '/v1/witness/state')
      || (req.method === 'GET' && pathname === '/v1/witness/health')
    if (!known) return false

    let result: HandlerResult
    let authenticatedRequest: { timestamp: number; nonce: string } | null = null
    try {
      if (pathname === '/v1/witness/health') {
        result = { status: 200, body: { ok: true, status: 'live', cluster_id: options.clusterId, epoch: options.store.snapshot(options.now?.()).epoch } }
        send(res, result)
        return true
      }
      const body = req.method === 'GET' ? '' : await readBody()
      authenticatedRequest = authenticate(req, pathname, body)
      // A wall-clock jump must not shorten the post-migration replay fence.
      // logicalNow is anchored to the wall clock at store open and advances
      // monotonically for the lifetime of this witness process.
      if (options.store.replayCooldownActive()) {
        result = errorResult(new WitnessError('WITNESS_REPLAY_COOLDOWN', 'The witness was upgraded from a state without durable replay history. Authenticated lease and state requests are refused until all previously signed requests have expired.', { status: 503, details: { retry_at: options.store.replayCooldownUntil() } }))
      } else {
        const parsed = body === '' ? {} : parseBody(body)
        if (pathname === '/v1/witness/state') {
          result = { status: 200, body: { ok: true, state: options.store.snapshot(options.now?.()) } }
        } else if (pathname === '/v1/witness/lease/acquire') {
          const input = {
            holderId: record(parsed).holder_id as string,
            processId: record(parsed).holder_process_id as string,
            role: record(parsed).role as WitnessRole,
            expectedEpoch: parsed.expected_epoch === undefined || parsed.expected_epoch === null ? null : Number(parsed.expected_epoch),
            ttlMs: Number(parsed.ttl_ms),
            lsn: parsed.lsn as string | null | undefined,
            durability: parsed.durability as WitnessDurability | null | undefined,
            syncCandidateId: parsed.sync_candidate_id as string | null | undefined,
            promotionFenceProof: parsed.promotion_fence_proof as WitnessPromotionFenceProof | null | undefined,
            authorityUrl: parsed.authority_url as string | null | undefined
          }
          const grant = options.now ? options.store.acquire(input, now(), maxLeaseTtlMs) : options.store.acquire(input, undefined, maxLeaseTtlMs)
          result = { status: 200, body: { ok: true, grant, state: options.store.snapshot(options.now?.()) } }
        } else if (pathname === '/v1/witness/lease/renew') {
          const input = {
            holderId: record(parsed).holder_id as string,
            processId: record(parsed).holder_process_id as string,
            epoch: Number(parsed.epoch),
            ttlMs: Number(parsed.ttl_ms),
            lsn: parsed.lsn as string | null | undefined,
            durability: parsed.durability as WitnessDurability | null | undefined,
            syncCandidateId: parsed.sync_candidate_id as string | null | undefined,
            authorityUrl: parsed.authority_url as string | null | undefined
          }
          const grant = options.now ? options.store.renew(input, now(), maxLeaseTtlMs) : options.store.renew(input, undefined, maxLeaseTtlMs)
          result = { status: 200, body: { ok: true, grant, state: options.store.snapshot(options.now?.()) } }
        } else {
          const input = {
            holderId: record(parsed).holder_id as string,
            processId: record(parsed).holder_process_id as string,
            epoch: Number(parsed.epoch)
          }
          const state = options.now ? options.store.release(input, now()) : options.store.release(input)
          result = { status: 200, body: { ok: true, state } }
        }
      }
    } catch (error) {
      result = errorResult(error)
    }
    send(res, result, authenticatedRequest ? {
      key: options.key,
      clusterId: options.clusterId,
      method: req.method ?? 'GET',
      pathname,
      ...authenticatedRequest
    } : null)
    return true
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WitnessError('WITNESS_BODY_INVALID', 'The witness request body must be a JSON object.', { status: 400 })
  }
  return value as Record<string, unknown>
}

function parseBody(text: string): Record<string, unknown> {
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    throw new WitnessError('WITNESS_BODY_INVALID', 'The witness request body is too large.', { status: 413 })
  }
  try {
    return record(JSON.parse(text))
  } catch (error) {
    if (error instanceof WitnessError) throw error
    throw new WitnessError('WITNESS_BODY_INVALID', 'The witness request body is not valid JSON.', { status: 400 })
  }
}

function errorResult(error: unknown): HandlerResult {
  if (error instanceof WitnessError) {
    return { status: error.status, body: { ok: false, code: error.code, message: error.message, ...error.details } }
  }
  return { status: 500, body: { ok: false, code: 'WITNESS_INTERNAL', message: 'The witness could not complete the request.' } }
}

function send(res: ServerResponse, result: HandlerResult, auth: ({ key: string; clusterId: string; method: string; pathname: string; timestamp: number; nonce: string }) | null = null): void {
  const payload = JSON.stringify(result.body)
  const headers: Record<string, string | number> = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  }
  if (auth) headers['x-bar-witness-response-signature'] = signWitnessResponse(auth.key, {
    clusterId: auth.clusterId, method: auth.method, path: auth.pathname,
    timestamp: auth.timestamp, nonce: auth.nonce, status: result.status, body: payload
  })
  res.writeHead(result.status, headers)
  res.end(payload)
}

export interface WitnessClientOptions {
  baseUrl: string
  clusterId: string
  key: string
  timeoutMs?: number
  now?: () => number
  nonce?: () => string
  request?: typeof httpRequest
}

export class WitnessClient {
  private readonly baseUrl: URL
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly nonce: () => string

  constructor(private readonly options: WitnessClientOptions) {
    this.baseUrl = new URL(options.baseUrl)
    this.timeoutMs = options.timeoutMs ?? 5000
    this.now = options.now ?? (() => Date.now())
    this.nonce = options.nonce ?? (() => randomUUID().replaceAll('-', ''))
  }

  state(): Promise<WitnessSnapshot> {
    return this.request('GET', '/v1/witness/state', null).then((body) => snapshotObject(body.state, this.options.clusterId))
  }

  acquire(input: {
    holderId: string
    processId: string
    role: WitnessRole
    expectedEpoch?: number | null
    ttlMs: number
    lsn?: string | null
    durability?: WitnessDurability | null
    syncCandidateId?: string | null
    promotionFenceProof?: WitnessPromotionFenceProof | null
    authorityUrl?: string | null
  }): Promise<WitnessLeaseGrant> {
    return this.request('POST', '/v1/witness/lease/acquire', {
      holder_id: input.holderId,
      holder_process_id: input.processId,
      role: input.role,
      expected_epoch: input.expectedEpoch ?? null,
      ttl_ms: input.ttlMs,
      lsn: input.lsn ?? null,
      durability: input.durability ?? null,
      sync_candidate_id: input.syncCandidateId ?? null,
      promotion_fence_proof: input.promotionFenceProof ?? null,
      authority_url: input.authorityUrl ?? null
    }).then((body) => {
      const grant = grantObject(body.grant, input.holderId, input.ttlMs)
      const state = snapshotObject(body.state, this.options.clusterId)
      if (state.epoch !== grant.epoch || state.holder_id !== input.holderId || state.holder_process_id !== input.processId
        || !state.leased || state.lease_expires_at !== grant.expires_at) {
        throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness acquire reply does not describe the exact live lease requested.')
      }
      if (input.expectedEpoch !== undefined && input.expectedEpoch !== null
        && (grant.epoch < input.expectedEpoch || grant.epoch > input.expectedEpoch + 1)) {
        throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness acquire reply advanced by an unexpected authority epoch.')
      }
      return grant
    })
  }

  renew(input: { holderId: string; processId: string; epoch: number; ttlMs: number; lsn?: string | null; durability?: WitnessDurability | null; syncCandidateId?: string | null; authorityUrl?: string | null }): Promise<WitnessLeaseGrant> {
    return this.request('POST', '/v1/witness/lease/renew', {
      holder_id: input.holderId,
      holder_process_id: input.processId,
      epoch: input.epoch,
      ttl_ms: input.ttlMs,
      lsn: input.lsn ?? null,
      durability: input.durability ?? null,
      sync_candidate_id: input.syncCandidateId ?? null,
      authority_url: input.authorityUrl ?? null
    }).then((body) => {
      const grant = grantObject(body.grant, input.holderId, input.ttlMs)
      const state = snapshotObject(body.state, this.options.clusterId)
      if (grant.epoch !== input.epoch || state.epoch !== input.epoch || state.holder_id !== input.holderId
        || state.holder_process_id !== input.processId || !state.leased || state.lease_expires_at !== grant.expires_at) {
        throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness renew reply does not describe the exact live lease renewed.')
      }
      return grant
    })
  }

  release(input: { holderId: string; processId: string; epoch: number }): Promise<WitnessSnapshot> {
    return this.request('POST', '/v1/witness/lease/release', {
      holder_id: input.holderId,
      holder_process_id: input.processId,
      epoch: input.epoch
    }).then((body) => {
      const state = snapshotObject(body.state, this.options.clusterId)
      if (state.epoch !== input.epoch || state.holder_id !== input.holderId || state.holder_process_id !== input.processId || state.leased) {
        throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness release reply does not confirm release of the exact lease requested.')
      }
      return state
    })
  }

  private request(method: 'GET' | 'POST', pathname: string, bodyValue: Record<string, unknown> | null): Promise<Record<string, unknown>> {
    const body = bodyValue === null ? '' : JSON.stringify(bodyValue)
    const timestamp = this.now()
    const nonce = this.nonce()
    const signature = signWitnessRequest(this.options.key, { method, path: pathname, timestamp, nonce, body })
    const url = new URL(pathname, this.baseUrl)
    const requester = url.protocol === 'https:' ? httpsRequest : httpRequest
    return new Promise((resolve, reject) => {
      const request = requester(url, {
        method,
        timeout: this.timeoutMs,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-bar-witness-cluster': this.options.clusterId,
          'x-bar-witness-timestamp': String(timestamp),
          'x-bar-witness-nonce': nonce,
          'x-bar-witness-signature': signature
        }
      }, (response) => {
        const chunks: Buffer[] = []
        let size = 0
        let oversized = false
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size <= 65_536) chunks.push(chunk)
          else oversized = true
        })
        response.on('end', () => {
          const status = response.statusCode ?? 0
          let rawBody: string
          let parsed: Record<string, unknown>
          try {
            if (oversized) throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness response exceeds the supported size.')
            rawBody = Buffer.concat(chunks).toString('utf8')
            const responseSignature = response.headers['x-bar-witness-response-signature']
            const expectedResponseSignature = signWitnessResponse(this.options.key, {
              clusterId: this.options.clusterId, method, path: pathname, timestamp, nonce, status, body: rawBody
            })
            if (typeof responseSignature !== 'string' || !safeEqualHex(expectedResponseSignature, responseSignature)) {
              throw new WitnessError('WITNESS_AUTH_INVALID', 'The witness response signature is missing or invalid.')
            }
            parsed = recordObject(JSON.parse(rawBody))
          } catch (error) {
            reject(error instanceof WitnessError ? error : new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness returned an unauthenticated or invalid response.'))
            return
          }
          if (status >= 200 && status < 300 && parsed.ok === true) {
            resolve(parsed)
            return
          }
          const code = typeof parsed.code === 'string' ? parsed.code : 'WITNESS_REFUSED'
          reject(new WitnessError(code as WitnessErrorCode, typeof parsed.message === 'string' ? parsed.message : 'The witness refused the request.', {
            status,
            details: parsed
          }))
        })
      })
      request.once('timeout', () => request.destroy(new WitnessError('WITNESS_UNREACHABLE', 'The witness request timed out.')))
      request.once('error', (error) => {
        reject(error instanceof WitnessError ? error : new WitnessError('WITNESS_UNREACHABLE', 'The witness is unreachable.'))
      })
      if (body !== '') request.write(body)
      request.end()
    })
  }
}

function recordObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness response shape is not valid.')
  }
  return value as Record<string, unknown>
}

function snapshotObject(value: unknown, expectedClusterId: string): WitnessSnapshot {
  const state = recordObject(value)
  const required = ['cluster_id', 'epoch', 'holder_id', 'holder_process_id', 'holder_role', 'lease_expires_at', 'leased', 'holder_lsn', 'holder_lsn_at', 'holder_durability', 'holder_sync_candidate_id', 'holder_fence_proof', 'authority_url', 'server_time']
  if (required.some((field) => !Object.hasOwn(state, field))
    || typeof state.epoch !== 'number' || !Number.isSafeInteger(state.epoch) || state.epoch < 0
    || typeof state.server_time !== 'number' || !Number.isSafeInteger(state.server_time)
    || state.cluster_id !== expectedClusterId
    || (state.holder_id !== null && (typeof state.holder_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,126}$/.test(state.holder_id)))
    || (state.holder_process_id !== null && (typeof state.holder_process_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,126}$/.test(state.holder_process_id)))
    || (state.holder_role !== null && state.holder_role !== 'primary' && state.holder_role !== 'standby')
    || typeof state.leased !== 'boolean'
    || (state.lease_expires_at !== null && (typeof state.lease_expires_at !== 'number' || !Number.isSafeInteger(state.lease_expires_at)))
    || ((state.holder_id === null) !== (state.holder_process_id === null))
    || (state.holder_id !== null && state.holder_role === null)
    || (state.holder_id === null && (state.holder_role !== null || state.lease_expires_at !== null))) {
    throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness state is missing required fields.')
  }
  if (state.holder_lsn_at !== null && (typeof state.holder_lsn_at !== 'number' || !Number.isSafeInteger(state.holder_lsn_at))) {
    throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness LSN timestamp is malformed.')
  }
  const holderLsn = optionalLsn(state.holder_lsn)
  const holderDurability = optionalDurability(state.holder_durability)
  const holderSyncCandidateId = optionalCandidateId(state.holder_sync_candidate_id)
  let authorityUrl: string | null
  try { authorityUrl = optionalUrl(state.authority_url) }
  catch { throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness authority URL is malformed.') }
  if (state.leased !== (state.lease_expires_at !== null && state.lease_expires_at > state.server_time)) {
    throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness lease flag disagrees with its signed expiry time.')
  }
  const proof = state.holder_fence_proof
  if (proof !== null) {
    const fenceProof = recordObject(proof)
    if (typeof fenceProof.provider_id !== 'string' || fenceProof.provider_id.trim() === ''
      || typeof fenceProof.proof_id !== 'string' || fenceProof.proof_id.trim() === ''
      || typeof fenceProof.signature !== 'string' || fenceProof.signature.trim() === ''
      || fenceProof.cluster_id !== expectedClusterId
      || fenceProof.candidate_instance_id !== state.holder_id
      || fenceProof.candidate_process_id !== state.holder_process_id
      || fenceProof.promotion_epoch !== state.epoch
      || !Number.isSafeInteger(fenceProof.previous_epoch) || Number(fenceProof.previous_epoch) + 1 !== state.epoch
      || typeof fenceProof.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(fenceProof.final_primary_lsn)
      || typeof state.holder_lsn !== 'string' || !promotionFenceReplayBarrierReached(fenceProof as unknown as WitnessPromotionFenceProof, state.holder_lsn)
      || fenceProof.old_instance_id === state.holder_id || fenceProof.old_process_id === state.holder_process_id
      || fenceProof.old_host_powered_off !== true || fenceProof.old_storage_write_access_revoked !== true
      || typeof fenceProof.completed_at !== 'string' || !Number.isFinite(Date.parse(fenceProof.completed_at))) {
      throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The persisted witness promotion proof does not match the leaseholder epoch.')
    }
  }
  return {
    cluster_id: expectedClusterId,
    epoch: state.epoch,
    holder_id: typeof state.holder_id === 'string' ? state.holder_id : null,
    holder_process_id: typeof state.holder_process_id === 'string' ? state.holder_process_id : null,
    holder_role: state.holder_role === 'primary' || state.holder_role === 'standby' ? state.holder_role : null,
    lease_expires_at: typeof state.lease_expires_at === 'number' ? state.lease_expires_at : null,
    leased: state.leased === true,
    holder_lsn: holderLsn,
    holder_lsn_at: typeof state.holder_lsn_at === 'number' ? state.holder_lsn_at : null,
    holder_durability: holderDurability,
    holder_sync_candidate_id: holderSyncCandidateId,
    holder_fence_proof: typeof state.holder_fence_proof === 'object' && state.holder_fence_proof !== null && !Array.isArray(state.holder_fence_proof)
      ? state.holder_fence_proof as WitnessPromotionFenceProof
      : null,
    authority_url: authorityUrl,
    server_time: state.server_time
  }
}

function grantObject(value: unknown, expectedHolder: string, ttlMs: number): WitnessLeaseGrant {
  const grant = recordObject(value)
  if (typeof grant.epoch !== 'number' || !Number.isSafeInteger(grant.epoch) || grant.epoch <= 0
    || grant.holder_id !== expectedHolder
    || typeof grant.expires_at !== 'number' || !Number.isSafeInteger(grant.expires_at)
    || typeof grant.server_time !== 'number' || !Number.isSafeInteger(grant.server_time)
    || grant.expires_at <= grant.server_time || grant.expires_at - grant.server_time > ttlMs) {
    throw new WitnessError('WITNESS_PROTOCOL_INVALID', 'The witness lease grant is missing required fields.')
  }
  return {
    epoch: grant.epoch,
    holder_id: expectedHolder,
    expires_at: grant.expires_at,
    server_time: grant.server_time
  }
}
