import { performance } from 'node:perf_hooks'
import { randomUUID } from 'node:crypto'
import type { Pool } from '../pg.js'
import type { ServiceConfig } from '../config.js'
import { callFunction } from '../db.js'
import type { JsonRecord } from '../db.js'
import { connectPostgres, ReplicationError, setDurability } from './replication.js'
import type { ReplicationClient, ReplicationDependencies, ReplicationSettings } from './replication.js'
import { promotionFenceProofMatches, promotionFenceReplayBarrierReached, WitnessClient, WitnessError } from './witness.js'
import type { WitnessLeaseGrant, WitnessSnapshot } from './witness.js'

/**
 * Witness-gated automatic failover.
 *
 * The local PostgreSQL authority remains the only financial writer. This
 * controller never invents totals and never promotes a host that cannot prove
 * it is current. The safety argument is:
 *
 *   1. A primary may write only while it holds a live witness lease whose epoch
 *      equals its local authority epoch.
 *   2. If the lease cannot be renewed, the primary closes its in-process write
 *      gate immediately and fences the database before the lease expires.
 *   3. A standby promotes only after the lease has expired, its replay position
 *      covers the provider-signed final WAL barrier captured after old-primary
 *      storage writes were revoked, synchronous durability was in force, and
 *      the witness grants a strictly newer epoch.
 *   4. Promotion advances the authority epoch by exactly one and revokes every
 *      session. A stale or partitioned host therefore cannot re-join by simply
 *      restarting: its epoch no longer matches and it is fenced.
 *
 * An operation interrupted by host fencing can still have an uncertain reply.
 * The promotion barrier preserves every flushed WAL record the provider can
 * certify; clients must resolve uncertain command IDs against the promoted
 * ledger rather than repeat them under a new ID.
 */

export type FailoverMode = 'disabled' | 'witness'
export type FailoverRole = 'primary' | 'standby'

export type FailoverDecisionCode =
  | 'DISABLED'
  | 'HEALTHY_PRIMARY'
  | 'PROMOTED'
  | 'ALREADY_PRIMARY'
  | 'WAITING_FOR_PRIMARY'
  | 'WAITING_FOR_LEASE'
  | 'WAITING_FOR_CATCHUP'
  | 'AUTHORITY_NOT_COMMISSIONED'
  | 'STANDBY_NOT_IN_RECOVERY'
  | 'ROLE_MISMATCH'
  | 'LEASE_HELD_BY_OTHER'
  | 'LEASE_REVOKED'
  | 'LEASE_LOST'
  | 'WITNESS_UNREACHABLE'
  | 'LOCAL_DATABASE_UNAVAILABLE'
  | 'WITNESS_EPOCH_AHEAD'
  | 'WITNESS_EPOCH_BEHIND'
  | 'FENCED'
  | 'PROMOTION_REFUSED'
  | 'PROMOTION_FAILED'
  | 'PROMOTION_EPOCH_FAILED'
  | 'DURABILITY_NOT_VERIFIED'
  | 'OLD_PRIMARY_FENCE_UNAVAILABLE'
  | 'OLD_PRIMARY_FENCE_REJECTED'

export interface FailoverLogger {
  info?(record: JsonRecord): void
  error?(record: JsonRecord): void
}

export interface AuthorityGate {
  allowWrites(): boolean
  reason(): string | null
  beginWrite(): (() => void) | null
  assertWriteAllowed(): boolean
  drainWrites(): Promise<void>
}

export interface OldPrimaryFenceRequest {
  cluster_id: string
  old_instance_id: string
  old_process_id: string
  candidate_instance_id: string
  candidate_process_id: string
  previous_epoch: number
  promotion_epoch: number
  authority_url: string | null
}

/** A provider must attest that both compute and database storage are fenced. */
export interface OldPrimaryFenceProof {
  provider_id: string
  proof_id: string
  cluster_id: string
  old_instance_id: string
  old_process_id: string
  candidate_instance_id: string
  candidate_process_id: string
  previous_epoch: number
  promotion_epoch: number
  /** Final old-primary flush LSN captured after old storage writes were revoked. */
  final_primary_lsn: string
  old_host_powered_off: true
  old_storage_write_access_revoked: true
  completed_at: string
  signature: string
}

export interface OldPrimaryFencer {
  fence(request: OldPrimaryFenceRequest): Promise<OldPrimaryFenceProof>
  verify(proof: OldPrimaryFenceProof, request: OldPrimaryFenceRequest): Promise<boolean> | boolean
}

export interface FailoverStatus extends JsonRecord {
  mode: FailoverMode
  role: FailoverRole
  instance_id: string | null
  cluster_id: string | null
  witness_url: string | null
  authority_url: string | null
  gate: { open: boolean; reason: string | null }
  automatic_failover: { verified: boolean; detail: string }
  lease: {
    held: boolean
    epoch: number | null
    holder_id: string | null
    holder_matches: boolean
    expires_at: string | null
    remaining_ms: number | null
  }
  witness: WitnessSnapshot | null
  local: {
    fenced: boolean
    fence_epoch: number
    fence_reason: string | null
    authority_epoch: number | null
    promoted_epoch: number | null
    in_recovery: boolean | null
  } | null
  durability: { downgraded: boolean; detail: string | null; reported: 'candidate_remote_apply' | 'single_host' | null; candidate_instance_id: string | null }
  last_success_at: string | null
  last_error_code: string | null
  last_error_message: string | null
  last_decision: FailoverDecisionCode | null
  blockers: string[]
  checked_at: string
}

export interface FailoverDecision {
  decision: FailoverDecisionCode
  blockers: string[]
  retry_after_ms?: number
}

export interface LocalAuthorityState {
  fenced: boolean
  fence_epoch: number
  fence_reason: string | null
  authority_epoch: number | null
  promoted_epoch: number | null
  in_recovery: boolean | null
}

export interface FailoverQueryHost {
  query(sql: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export interface FailoverDependencies {
  witness?: WitnessClient | null
  query?: FailoverQueryHost['query']
  connect?: (url: string, applicationName: string) => Promise<ReplicationClient>
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  monotonicNow?: () => number
  durability?: (settings: ReplicationSettings) => Promise<void>
  /** Test/embedding seam: fence the local database. Defaults to the trusted
   *  `service_failover_fence` function. */
  fence?: (reason: string) => Promise<void>
  /** Test/embedding seam: apply the promotion epoch. Defaults to the trusted
   *  `service_failover_promote` function. */
  promote?: (epoch: number, evidence: Record<string, unknown>) => Promise<void>
  /** Must independently prove the former primary cannot commit before a
   *  standby is allowed to promote. There is deliberately no software-only
   *  default implementation. */
  oldPrimaryFencer?: OldPrimaryFencer | null
  replicationDependencies?: ReplicationDependencies
}

export interface FailoverControllerOptions {
  config: ServiceConfig
  pool: Pool
  logger?: FailoverLogger | null
  dependencies?: FailoverDependencies
}

export interface FailoverController {
  readonly mode: FailoverMode
  readonly role: FailoverRole
  readonly gate: AuthorityGate
  start(): void
  stop(): Promise<void>
  status(): Promise<FailoverStatus>
  checkNow(): Promise<FailoverDecision>
  fence(reason: string): Promise<FailoverStatus>
}

const LSN_RE = /^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/

export function compareLsn(left: string, right: string): number {
  if (!LSN_RE.test(left) || !LSN_RE.test(right)) {
    throw new Error('An LSN must look like 0/1A2B3C.')
  }
  const [leftHigh, leftLow] = left.toUpperCase().split('/')
  const [rightHigh, rightLow] = right.toUpperCase().split('/')
  const lh = BigInt(`0x${leftHigh}`)
  const ll = BigInt(`0x${leftLow}`)
  const rh = BigInt(`0x${rightHigh}`)
  const rl = BigInt(`0x${rightLow}`)
  if (lh !== rh) return lh < rh ? -1 : 1
  if (ll === rl) return 0
  return ll < rl ? -1 : 1
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function booleanValue(value: unknown): boolean {
  return value === true
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function errorCode(error: unknown): string {
  if (error instanceof WitnessError) return error.code
  if (error instanceof ReplicationError) return error.code
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code.trim() !== '') return code
  }
  return 'FAILOVER_FAILED'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return 'The failover operation failed.'
}

function redactUrl(value: string | null): string | null {
  if (value === null) return null
  try {
    const url = new URL(value)
    if (url.username || url.password) {
      url.username = '***'
      url.password = '***'
    }
    return url.toString()
  } catch {
    return null
  }
}

function isoOrNull(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString()
}

export function createFailoverController(options: FailoverControllerOptions): FailoverController {
  const { config, pool, logger = null } = options
  const settings = config.failover
  const deps = options.dependencies ?? {}
  const now = deps.now ?? (() => new Date())
  const monoNow = deps.monotonicNow ?? (() => performance.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  // A host ID survives service restarts; this unique process session does not.
  // The witness binds every lease operation to both values so a restarted or
  // duplicated process cannot silently renew the old writer's lease.
  const processId = randomUUID().replaceAll('-', '')

  const witness = deps.witness ?? (
    settings.mode === 'witness' && settings.witnessUrl && settings.clusterId && settings.secret
      ? new WitnessClient({
          baseUrl: settings.witnessUrl,
          clusterId: settings.clusterId,
          key: settings.secret,
          timeoutMs: settings.requestTimeoutMs
        })
      : null
  )

  const query: FailoverQueryHost['query'] = deps.query ?? ((sql, params) => pool.query(sql, params ? [...params] : undefined).then((result) => ({ rows: result.rows as Record<string, unknown>[] })))

  let started = false
  let stopped = false
  let manuallyFenced = false
  let leaseLost = false
  let leaseLossFenceConfirmed = false
  let leaseLossFencePromise: Promise<boolean> | null = null
  let timer: NodeJS.Timeout | null = null
  let inFlight: Promise<FailoverDecision> | null = null
  let activeWriteAdmissions = 0
  let writeDrainResolvers: Array<() => void> = []
  const disabledStandby = settings.mode === 'disabled' && settings.role === 'standby'
  let gateOpen = settings.mode === 'disabled' && settings.role === 'primary'
  let gateReason: string | null = disabledStandby
    ? 'STANDBY_NO_FAILOVER'
    : settings.mode === 'disabled' ? null : 'FAILOVER_NOT_VERIFIED'
  let leaseEpoch: number | null = null
  let leaseDeadlineMono: number | null = null
  let durabilityDowngraded = false
  let durabilityDetail: string | null = null
  let lastSuccessAt: string | null = null
  let lastErrorCode: string | null = null
  let lastErrorMessage: string | null = null
  let lastDecision: FailoverDecisionCode | null = null
  let lastBlockers: string[] = []
  let witnessSnapshot: WitnessSnapshot | null = null
  let reportedDurability: 'candidate_remote_apply' | 'single_host' | null = null
  let databaseFailureStreak = 0

  const gate: AuthorityGate = {
    allowWrites: () => {
      // A configured standby never becomes a writer just because the lease
      // coordinator is disabled. Keep this check at admission as well as in
      // startup/cycle handling so direct controller use also fails closed.
      if (disabledStandby) {
        setGate(false, 'STANDBY_NO_FAILOVER')
        return false
      }
      if (leaseLost) {
        setGate(false, 'LEASE_EXPIRED')
        return false
      }
      if (settings.mode === 'witness' && (leaseDeadlineMono === null || monoNow() >= leaseDeadlineMono)) {
        if (leaseEpoch !== null) {
          leaseLost = true
          setGate(false, 'LEASE_EXPIRED')
          // A request can observe the conservative local deadline before the
          // next scheduled renewal. Drain and fence promptly so already
          // admitted writes do not outlive this lease.
          void fenceExpiredLease()
        } else {
          setGate(false, 'FAILOVER_NOT_VERIFIED')
        }
      }
      return gateOpen
    },
    reason: () => gateReason,
    assertWriteAllowed: () => gate.allowWrites(),
    beginWrite: () => {
      if (!gate.allowWrites()) return null
      activeWriteAdmissions += 1
      let released = false
      return () => {
        if (released) return
        released = true
        activeWriteAdmissions = Math.max(0, activeWriteAdmissions - 1)
        if (activeWriteAdmissions === 0) {
          const resolvers = writeDrainResolvers
          writeDrainResolvers = []
          for (const resolve of resolvers) resolve()
        }
      }
    },
    drainWrites: async () => {
      if (activeWriteAdmissions === 0) return
      await new Promise<void>((resolve) => writeDrainResolvers.push(resolve))
    }
  }

  const safetyMs = Math.max(
    settings.renewIntervalMs * 2,
    config.db.statementTimeoutMs + config.db.lockTimeoutMs + settings.requestTimeoutMs + 1000
  )

  function setGate(open: boolean, reason: string | null): void {
    if (open && leaseLost) {
      open = false
      reason = 'LEASE_EXPIRED'
    }
    if (gateOpen === open && gateReason === reason) return
    gateOpen = open
    gateReason = open ? null : reason
    logger?.info?.({
      event: 'bar_local.failover.gate',
      open,
      reason,
      role: settings.role,
      instance_id: settings.instanceId
    })
  }

  function recordFailure(code: string, message: string, decision: FailoverDecisionCode): void {
    lastErrorCode = code
    lastErrorMessage = message
    lastDecision = decision
    logger?.error?.({ event: 'bar_local.failover.decision', decision, code, message, role: settings.role })
  }

  function recordSuccess(decision: FailoverDecisionCode): void {
    lastSuccessAt = now().toISOString()
    lastErrorCode = null
    lastErrorMessage = null
    lastDecision = decision
    lastBlockers = []
    logger?.info?.({ event: 'bar_local.failover.decision', decision, role: settings.role })
  }

  async function readLocal(): Promise<LocalAuthorityState | null> {
    const result = await query('SELECT bar_local.service_failover_status() AS result')
    const value = result.rows[0]?.result
    if (!isRecord(value)) return null
    return {
      fenced: booleanValue(value.fenced),
      fence_epoch: numberValue(value.fence_epoch) ?? 0,
      fence_reason: stringValue(value.fence_reason),
      authority_epoch: numberValue(value.authority_epoch),
      promoted_epoch: numberValue(value.promoted_epoch),
      in_recovery: typeof value.in_recovery === 'boolean' ? value.in_recovery : null
    }
  }

  async function readPosition(): Promise<{ in_recovery: boolean | null; lsn: string | null }> {
    const result = await query(
      `SELECT pg_is_in_recovery() AS in_recovery,
              CASE WHEN pg_is_in_recovery() THEN pg_last_wal_replay_lsn()::text
                   ELSE pg_current_wal_flush_lsn()::text END AS lsn`
    )
    const row = result.rows[0] ?? {}
    return {
      in_recovery: typeof row.in_recovery === 'boolean' ? row.in_recovery : null,
      lsn: stringValue(row.lsn)
    }
  }

  async function readLastReplayLsn(): Promise<string | null> {
    const result = await query('SELECT pg_last_wal_replay_lsn()::text AS lsn')
    return stringValue(result.rows[0]?.lsn)
  }

  async function waitForFenceReplayBarrier(
    proof: OldPrimaryFenceProof,
    lastReportedPrimaryLsn: string | null
  ): Promise<string> {
    if (!promotionFenceReplayBarrierReached(proof, proof.final_primary_lsn)
      || (lastReportedPrimaryLsn !== null && compareLsn(proof.final_primary_lsn, lastReportedPrimaryLsn) < 0)) {
      throw new ReplicationError('FAILOVER_FENCE_BARRIER_INVALID', 'The signed final primary WAL barrier is missing, malformed, or behind the witness barrier.')
    }
    const deadline = monoNow() + settings.promoteTimeoutSeconds * 1000
    while (monoNow() <= deadline) {
      const current = await readPosition()
      if (current.in_recovery !== true) {
        throw new ReplicationError('FAILOVER_STANDBY_ROLE_CHANGED', 'The candidate left PostgreSQL recovery before the final primary WAL barrier was confirmed.')
      }
      if (promotionFenceReplayBarrierReached(proof, current.lsn)) return current.lsn as string
      await sleep(250)
    }
    throw new ReplicationError('FAILOVER_FENCE_BARRIER_NOT_REPLAYED', 'The candidate did not replay through the provider-signed final primary WAL barrier. Promotion remains stopped.')
  }

  async function readDurability(): Promise<{
    synchronous_commit: string | null
    synchronous_standby_names: string | null
    candidate_application_name: string | null
    candidate_state: string | null
    candidate_sync_state: string | null
    candidate_replay_lsn: string | null
  }> {
    const result = await query(
      `SELECT current_setting('synchronous_commit') AS synchronous_commit,
              current_setting('synchronous_standby_names') AS synchronous_standby_names,
              r.application_name AS candidate_application_name,
              r.state AS candidate_state,
              r.sync_state AS candidate_sync_state,
              r.replay_lsn::text AS candidate_replay_lsn
         FROM (SELECT 1) AS singleton
         LEFT JOIN pg_stat_replication r
           ON r.application_name = $1 AND r.state = 'streaming'`,
      [settings.candidateInstanceId]
    )
    const row = result.rows[0] ?? {}
    return {
      synchronous_commit: stringValue(row.synchronous_commit),
      synchronous_standby_names: stringValue(row.synchronous_standby_names),
      candidate_application_name: stringValue(row.candidate_application_name),
      candidate_state: stringValue(row.candidate_state),
      candidate_sync_state: stringValue(row.candidate_sync_state),
      candidate_replay_lsn: stringValue(row.candidate_replay_lsn)
    }
  }

  /**
   * After promotion there is no standby until one is re-enrolled. If
   * synchronous_standby_names is still configured with no caught-up standby,
   * every command's `SET LOCAL synchronous_commit = on` would hang, so the gate
   * must stay closed instead of accepting work it can never commit.
   */
  async function promotedDurabilityUsable(): Promise<boolean> {
    try {
      const durability = await readDurability()
      if (durability.synchronous_commit !== 'on') return false
      if (durability.synchronous_standby_names === null || durability.synchronous_standby_names.trim() === '') return true
      const result = await query(
        `SELECT count(*)::int AS streaming FROM pg_stat_replication WHERE state = 'streaming'`
      )
      return numberValue(result.rows[0]?.streaming) !== null && Number(result.rows[0]?.streaming) >= 1
    } catch {
      return false
    }
  }

  function deadlineFrom(grant: WitnessLeaseGrant, requestStartedMono: number): number {
    const remaining = Math.max(0, grant.expires_at - grant.server_time)
    // The witness starts the TTL before its response arrives. Anchoring at
    // request start consumes network delay and prevents a late response from
    // extending the holder's authority window.
    return requestStartedMono + Math.max(0, remaining - safetyMs)
  }

  function classifyDurability(value: {
    synchronous_commit: string | null
    synchronous_standby_names: string | null
    candidate_application_name?: string | null
    candidate_state?: string | null
    candidate_sync_state?: string | null
  }): 'candidate_remote_apply' | 'single_host' {
    const candidateId = settings.candidateInstanceId
    const expectedNames = candidateId ? `FIRST 1 ("${candidateId}")` : null
    return candidateId !== null
      && value.synchronous_commit === 'remote_apply'
      && value.synchronous_standby_names === expectedNames
      && value.candidate_application_name === candidateId
      && value.candidate_state === 'streaming'
      && value.candidate_sync_state === 'sync'
      ? 'candidate_remote_apply'
      : 'single_host'
  }

  async function waitForCandidateWalBarrier(targetLsn: string): Promise<boolean> {
    const deadline = monoNow() + settings.catchupTimeoutMs
    do {
      const durability = await readDurability()
      if (classifyDurability(durability) === 'candidate_remote_apply'
        && durability.candidate_replay_lsn !== null
        && compareLsn(durability.candidate_replay_lsn, targetLsn) >= 0) return true
      await sleep(Math.min(250, Math.max(1, deadline - monoNow())))
    } while (monoNow() < deadline)
    return false
  }

  async function releaseLease(): Promise<void> {
    if (leaseEpoch === null || !witness) {
      leaseEpoch = null
      leaseDeadlineMono = null
      return
    }
    try {
      await witness.release({ holderId: settings.instanceId as string, processId, epoch: leaseEpoch })
    } catch {
      // The lease expires naturally; never wait on a release before fencing.
    }
    leaseEpoch = null
    leaseDeadlineMono = null
  }

  async function primaryDatabaseFailure(error: unknown): Promise<FailoverDecision> {
    databaseFailureStreak += 1
    setGate(false, 'LOCAL_DATABASE_UNAVAILABLE')
    recordFailure(errorCode(error), errorMessage(error), 'LOCAL_DATABASE_UNAVAILABLE')
    // A database connection failure is not proof that every writer session is
    // unable to commit. Keep the lease until it expires naturally.
    return { decision: 'LOCAL_DATABASE_UNAVAILABLE', blockers: ['local_database_unavailable'], retry_after_ms: settings.renewIntervalMs }
  }

  async function fenceDatabase(reason: string): Promise<boolean> {
    setGate(false, reason)
    await gate.drainWrites()
    try {
      if (deps.fence) {
        await deps.fence(reason)
      } else {
        await callFunction(pool, 'bar_local.service_failover_fence', [{ value: reason }])
      }
      return true
    } catch (error) {
      // The in-process gate is already closed. If the database cannot be
      // reached, it cannot accept a financial write either. The epoch check on
      // the next start remains the authoritative guard.
      logger?.error?.({
        event: 'bar_local.failover.fence_failed',
        reason,
        code: errorCode(error),
        message: errorMessage(error)
      })
      return false
    }
  }

  function fenceExpiredLease(): Promise<boolean> {
    leaseLost = true
    setGate(false, 'LEASE_EXPIRED')
    if (leaseLossFenceConfirmed) return Promise.resolve(true)
    if (leaseLossFencePromise) return leaseLossFencePromise
    leaseLossFencePromise = fenceDatabase('WITNESS_LEASE_LOST').then((confirmed) => {
      leaseLossFenceConfirmed = confirmed
      leaseLossFencePromise = null
      return confirmed
    })
    return leaseLossFencePromise
  }

  async function primaryCycle(): Promise<FailoverDecision> {
    let local: LocalAuthorityState | null
    try {
      local = await readLocal()
      databaseFailureStreak = 0
    } catch (error) {
      return primaryDatabaseFailure(error)
    }
    if (!local || local.authority_epoch === null) {
      setGate(false, 'AUTHORITY_NOT_COMMISSIONED')
      return { decision: 'AUTHORITY_NOT_COMMISSIONED', blockers: ['authority_not_commissioned'] }
    }
    if (local.in_recovery === true) {
      setGate(false, 'PRIMARY_CONFIGURED_BUT_DATABASE_IN_RECOVERY')
      recordFailure('FAILOVER_ROLE_MISMATCH', 'This host is configured as primary but its database is in recovery.', 'ROLE_MISMATCH')
      return { decision: 'ROLE_MISMATCH', blockers: ['database_in_recovery'] }
    }
    if (local.fenced) {
      setGate(false, local.fence_reason ?? 'AUTHORITY_FENCED')
      recordFailure('AUTHORITY_FENCED', 'This authority copy is fenced. Re-enrol it as a standby from the current primary before it can serve.', 'FENCED')
      return { decision: 'FENCED', blockers: ['authority_fenced'] }
    }
    if (!witness) {
      setGate(false, 'WITNESS_NOT_CONFIGURED')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['witness_not_configured'] }
    }

    let observed: WitnessSnapshot
    try {
      observed = await witness.state()
      witnessSnapshot = observed
    } catch (error) {
      // No lease has been granted yet: stay closed and retry. If a lease was
      // already held, keep renewing until the deadline, then fence.
      if (leaseDeadlineMono !== null && monoNow() >= leaseDeadlineMono) {
        leaseLossFenceConfirmed = await fenceExpiredLease()
        recordFailure('FAILOVER_LEASE_LOST', 'The witness could not be reached before the lease deadline; this primary fenced itself.', 'LEASE_LOST')
        return { decision: 'LEASE_LOST', blockers: ['witness_unreachable', 'lease_expired'] }
      }
      setGate(false, 'WITNESS_UNREACHABLE')
      recordFailure(errorCode(error), errorMessage(error), 'WITNESS_UNREACHABLE')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['witness_unreachable'], retry_after_ms: settings.renewIntervalMs }
    }

    if (observed.leased && observed.holder_id !== null
      && (observed.holder_id !== settings.instanceId || observed.holder_process_id !== processId)) {
      if (observed.holder_id === settings.instanceId && observed.holder_process_id !== processId) {
        await fenceDatabase('PROCESS_REJOIN_REJECTED')
        recordFailure('FAILOVER_PROCESS_REJOIN_REJECTED', 'A different process session holds this host lease. This process fenced the local database and will not reuse that lease.', 'FENCED')
        return { decision: 'FENCED', blockers: ['process_session_mismatch'] }
      }
      await fenceDatabase('LEASE_HELD_BY_OTHER')
      recordFailure('FAILOVER_LEASE_HELD', 'Another host holds the live witness lease; this primary fenced itself.', 'LEASE_HELD_BY_OTHER')
      return { decision: 'LEASE_HELD_BY_OTHER', blockers: ['lease_held_by_other'] }
    }

    let position: { in_recovery: boolean | null; lsn: string | null }
    let durability: Awaited<ReturnType<typeof readDurability>>
    try {
      position = await readPosition()
      durability = await readDurability()
    } catch (error) {
      return primaryDatabaseFailure(error)
    }
    if (position.in_recovery === true) {
      setGate(false, 'PRIMARY_CONFIGURED_BUT_DATABASE_IN_RECOVERY')
      return { decision: 'ROLE_MISMATCH', blockers: ['database_in_recovery'] }
    }
    reportedDurability = classifyDurability(durability)
    const barrierReached = position.lsn !== null
      && reportedDurability === 'candidate_remote_apply'
      && durability.candidate_replay_lsn !== null
      && compareLsn(durability.candidate_replay_lsn, position.lsn) >= 0
      ? true
      : position.lsn !== null && await waitForCandidateWalBarrier(position.lsn)
    if (reportedDurability !== 'candidate_remote_apply' || !barrierReached) {
      setGate(false, 'DURABILITY_NOT_VERIFIED')
      recordFailure(
        'FAILOVER_DURABILITY_NOT_VERIFIED',
        'The configured promotion candidate is not the verified synchronous remote-apply standby. Trading remains stopped.',
        'DURABILITY_NOT_VERIFIED'
      )
      return { decision: 'DURABILITY_NOT_VERIFIED', blockers: ['candidate_remote_apply_not_verified'], retry_after_ms: settings.renewIntervalMs }
    }

    let grant: WitnessLeaseGrant
    const acquireStartedMono = monoNow()
    try {
      grant = await witness.acquire({
        holderId: settings.instanceId as string,
        processId,
        role: 'primary',
        expectedEpoch: observed.epoch,
        ttlMs: settings.leaseTtlMs,
        lsn: position.lsn,
        durability: reportedDurability,
        syncCandidateId: settings.candidateInstanceId,
        authorityUrl: settings.authorityUrl
      })
    } catch (error) {
      if (error instanceof WitnessError && error.code === 'WITNESS_LEASE_HELD') {
        await fenceDatabase('LEASE_HELD_BY_OTHER')
        recordFailure('FAILOVER_LEASE_HELD', 'Another host acquired the witness lease first; this primary fenced itself.', 'LEASE_HELD_BY_OTHER')
        return { decision: 'LEASE_HELD_BY_OTHER', blockers: ['lease_held_by_other'] }
      }
      if (error instanceof WitnessError && error.code === 'WITNESS_LSN_REGRESSION') {
        const fenced = await fenceDatabase('WITNESS_LSN_REGRESSION')
        if (fenced) await releaseLease()
        recordFailure('FAILOVER_LSN_REGRESSION', 'The witness rejected a WAL position behind its last accepted barrier. This authority copy is fenced pending re-enrolment.', 'FENCED')
        return { decision: 'FENCED', blockers: [fenced ? 'witness_lsn_regression' : 'witness_lsn_regression_local_fence_failed'] }
      }
      if (error instanceof WitnessError && error.code === 'WITNESS_LEASE_LOST') {
        leaseLossFenceConfirmed = await fenceExpiredLease()
        recordFailure('FAILOVER_LEASE_LOST', 'The witness rejected a stale or lost lease. This process is fenced and cannot reacquire the expired epoch.', 'LEASE_LOST')
        return { decision: 'LEASE_LOST', blockers: [leaseLossFenceConfirmed ? 'stale_lease_fenced' : 'stale_lease_local_fence_failed'] }
      }
      if (error instanceof WitnessError && (error.code === 'WITNESS_EPOCH_MISMATCH' || error.code === 'WITNESS_FENCE_PROOF_REQUIRED')) {
        const fenced = await fenceDatabase('STALE_AUTHORITY_EPOCH')
        recordFailure(
          'FAILOVER_OLD_PRIMARY_REJOIN_REJECTED',
          'The witness has advanced beyond this database. This old authority copy was fenced and must be re-enrolled as a standby.',
          'WITNESS_EPOCH_AHEAD'
        )
        return { decision: 'WITNESS_EPOCH_AHEAD', blockers: [fenced ? 'old_primary_rejoin_fenced' : 'old_primary_local_fence_failed'] }
      }
      if (leaseDeadlineMono !== null && monoNow() >= leaseDeadlineMono) {
        leaseLossFenceConfirmed = await fenceExpiredLease()
        recordFailure('FAILOVER_LEASE_LOST', 'The witness lease could not be renewed before the deadline; this primary fenced itself.', 'LEASE_LOST')
        return { decision: 'LEASE_LOST', blockers: ['witness_unreachable', 'lease_expired'] }
      }
      setGate(false, 'WITNESS_UNREACHABLE')
      recordFailure(errorCode(error), errorMessage(error), 'WITNESS_UNREACHABLE')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['witness_unreachable'], retry_after_ms: 1000 }
    }

    leaseEpoch = grant.epoch
    leaseDeadlineMono = deadlineFrom(grant, acquireStartedMono)
    witnessSnapshot = observed

    if (grant.epoch !== local.authority_epoch) {
      // The witness and this database disagree about which epoch may write.
      // Never "fix" this by bumping the database: a stale primary must not be
      // legitimised. Release only after this copy is durably fenced.
      const ahead = grant.epoch > local.authority_epoch
      const fenced = await fenceDatabase(ahead ? 'STALE_AUTHORITY_EPOCH' : 'WITNESS_EPOCH_BEHIND')
      if (fenced) await releaseLease()
      recordFailure(
        ahead ? 'FAILOVER_STALE_EPOCH' : 'FAILOVER_WITNESS_BEHIND',
        ahead
          ? 'This database is behind the witness epoch and cannot be the primary. Re-enrol it as a standby.'
          : 'The witness epoch is behind this database. Refusing to write until the witness and database agree.',
        ahead ? 'WITNESS_EPOCH_AHEAD' : 'WITNESS_EPOCH_BEHIND'
      )
      return { decision: ahead ? 'WITNESS_EPOCH_AHEAD' : 'WITNESS_EPOCH_BEHIND', blockers: [ahead ? 'stale_authority_epoch' : 'witness_epoch_behind'] }
    }

    if (leaseDeadlineMono === null || monoNow() >= leaseDeadlineMono) {
      leaseLossFenceConfirmed = await fenceExpiredLease()
      recordFailure('FAILOVER_LEASE_LOST', 'The witness response arrived too late to leave a safe lease window; this primary remains fenced.', 'LEASE_LOST')
      return { decision: 'LEASE_LOST', blockers: ['lease_response_too_late'] }
    }

    setGate(true, null)
    recordSuccess('HEALTHY_PRIMARY')
    return { decision: 'HEALTHY_PRIMARY', blockers: [] }
  }

  async function standbyBlockers(local: LocalAuthorityState, observed: WitnessSnapshot, position: { in_recovery: boolean | null; lsn: string | null }): Promise<string[]> {
    const blockers: string[] = []
    if (local.authority_epoch === null) blockers.push('authority_not_commissioned')
    if (observed.holder_id === null) blockers.push('previous_primary_identity_unrecorded')
    if (observed.holder_lsn === null) blockers.push('primary_lsn_unrecorded')
    if (position.lsn === null) blockers.push('standby_lsn_unrecorded')
    if (local.authority_epoch !== null && observed.epoch !== local.authority_epoch) {
      blockers.push('authority_epoch_gap')
    }
    if (position.lsn !== null && observed.holder_lsn !== null) {
      try {
        if (compareLsn(position.lsn, observed.holder_lsn) < 0) blockers.push('standby_behind_primary_lsn')
      } catch {
        blockers.push('lsn_unreadable')
      }
    }
    // Durability must be evidenced by the *primary* that gave up the lease. A
    // standby's own settings cannot prove how the primary acknowledged sales,
    // so the witness records the primary's last reported durability.
    if (observed.holder_durability === null) blockers.push('primary_durability_unrecorded')
    else if (observed.holder_durability !== 'candidate_remote_apply') blockers.push('primary_durability_not_candidate_remote_apply')
    if (observed.holder_sync_candidate_id !== settings.instanceId) blockers.push('promotion_candidate_identity_mismatch')
    return blockers
  }

  function fenceRequestForProof(proof: OldPrimaryFenceProof): OldPrimaryFenceRequest {
    return {
      cluster_id: settings.clusterId ?? '',
      old_instance_id: proof.old_instance_id,
      old_process_id: proof.old_process_id,
      candidate_instance_id: settings.instanceId ?? '',
      candidate_process_id: proof.candidate_process_id,
      previous_epoch: proof.previous_epoch,
      promotion_epoch: proof.promotion_epoch,
      authority_url: settings.authorityUrl
    }
  }

  async function verifyOldPrimaryProof(proof: OldPrimaryFenceProof | null, request: OldPrimaryFenceRequest): Promise<boolean> {
    if (!proof || !deps.oldPrimaryFencer) return false
    const shapeValid = promotionFenceProofMatches(proof, {
      clusterId: request.cluster_id,
      oldHolderId: request.old_instance_id,
      oldProcessId: request.old_process_id,
      candidateId: request.candidate_instance_id,
      candidateProcessId: request.candidate_process_id,
      previousEpoch: request.previous_epoch,
      promotionEpoch: request.promotion_epoch
    })
    return shapeValid && await deps.oldPrimaryFencer.verify(proof, request)
  }


  async function promoteLocalCluster(): Promise<{ downgraded: boolean; detail: string | null }> {
    if (!config.replication.adminDatabaseUrl) {
      throw new ReplicationError('REPLICATION_CONFIG_MISSING', 'Promotion requires BAR_LOCAL_ADMIN_DATABASE_URL for this host.')
    }
    const connect = deps.connect ?? connectPostgres
    const client = await connect(config.replication.adminDatabaseUrl, 'bar-local-failover-promote')
    try {
      await client.query("SELECT set_config('synchronous_commit', 'local', true)")
      const promoted = await client.query('SELECT pg_promote(false) AS promoted')
      if (promoted.rows[0]?.promoted === false) {
        throw new ReplicationError('REPLICATION_PROMOTION_FAILED', 'PostgreSQL refused to promote the standby.')
      }
      const deadline = monoNow() + settings.promoteTimeoutSeconds * 1000
      let writable = false
      while (monoNow() <= deadline) {
        const recovery = await client.query('SELECT pg_is_in_recovery() AS in_recovery')
        if (recovery.rows[0]?.in_recovery === false) {
          writable = true
          break
        }
        await sleep(500)
      }
      if (!writable) {
        throw new ReplicationError('REPLICATION_PROMOTION_FAILED', 'The standby did not leave recovery before the promotion deadline.')
      }
      await client.query("SET synchronous_commit = 'local'")
      await client.query('ALTER SYSTEM SET default_transaction_read_only = off')
      await client.query('SELECT pg_reload_conf()')
    } finally {
      await client.end().catch(() => undefined)
    }

    return downgradePromotedDurability()
  }

  /** A promoted host has no standby until re-enrolment. Retry this after an
   * interrupted promotion, but never advance the authority epoch or reopen
   * writes until the single-host commit mode is authoritative and readable. */
  async function downgradePromotedDurability(): Promise<{ downgraded: boolean; detail: string | null }> {
    try {
      if (deps.durability) {
        await deps.durability(config.replication)
      } else {
        await setDurability(config.replication, 'single_host', deps.replicationDependencies)
      }
      durabilityDowngraded = true
      durabilityDetail = 'Automatic promotion downgraded local durability to single_host until a standby is re-enrolled.'
      return { downgraded: true, detail: durabilityDetail }
    } catch (error) {
      durabilityDowngraded = false
      durabilityDetail = errorMessage(error)
      return { downgraded: false, detail: durabilityDetail }
    }
  }

  async function promoteEpoch(epoch: number, evidence: Record<string, unknown>): Promise<void> {
    if (deps.promote) {
      await deps.promote(epoch, evidence)
      return
    }
    const functionName = evidence.method === 'automatic_witness'
      ? 'bar_local.service_failover_promote_witness'
      : 'bar_local.service_failover_promote'
    await callFunction(pool, functionName, [
      { value: epoch, cast: 'bigint' },
      { value: JSON.stringify(evidence), cast: 'jsonb' }
    ])
  }

  async function renewPromotedLease(observed: WitnessSnapshot, position: { lsn: string | null }, proof: OldPrimaryFenceProof): Promise<boolean> {
    if (!witness || !settings.instanceId) return false
    const requestStartedMono = monoNow()
    const grant = await witness.acquire({
      holderId: settings.instanceId,
      processId,
      role: 'primary',
      expectedEpoch: observed.epoch,
      ttlMs: settings.leaseTtlMs,
      lsn: position.lsn,
      durability: 'single_host',
      syncCandidateId: null,
      promotionFenceProof: proof,
      authorityUrl: settings.authorityUrl
    })
    if (grant.epoch !== observed.epoch) return false
    leaseEpoch = grant.epoch
    leaseDeadlineMono = deadlineFrom(grant, requestStartedMono)
    if (leaseDeadlineMono === null || monoNow() >= leaseDeadlineMono) return false
    const latest = await witness.state()
    if (!latest.leased || latest.holder_id !== settings.instanceId || latest.holder_process_id !== processId || latest.epoch !== grant.epoch
      || latest.holder_durability !== 'single_host' || latest.holder_sync_candidate_id !== null
      || latest.holder_fence_proof?.proof_id !== proof.proof_id
      || latest.holder_fence_proof?.signature !== proof.signature) return false
    if (leaseDeadlineMono === null || monoNow() >= leaseDeadlineMono) return false
    witnessSnapshot = latest
    return true
  }

  async function standbyCycle(): Promise<FailoverDecision> {
    let local: LocalAuthorityState | null
    let position: { in_recovery: boolean | null; lsn: string | null }
    try {
      local = await readLocal()
      position = await readPosition()
    } catch (error) {
      setGate(false, 'LOCAL_DATABASE_UNAVAILABLE')
      recordFailure(errorCode(error), errorMessage(error), 'LOCAL_DATABASE_UNAVAILABLE')
      return { decision: 'LOCAL_DATABASE_UNAVAILABLE', blockers: ['local_database_unavailable'], retry_after_ms: settings.pollIntervalMs }
    }
    if (!local || local.authority_epoch === null) {
      setGate(false, 'AUTHORITY_NOT_COMMISSIONED')
      return { decision: 'AUTHORITY_NOT_COMMISSIONED', blockers: ['authority_not_commissioned'] }
    }
    if (!witness) {
      setGate(false, 'WITNESS_NOT_CONFIGURED')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['witness_not_configured'] }
    }

    let observed: WitnessSnapshot
    try {
      observed = await witness.state()
      witnessSnapshot = observed
    } catch (error) {
      setGate(false, 'WITNESS_UNREACHABLE')
      recordFailure(errorCode(error), errorMessage(error), 'WITNESS_UNREACHABLE')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['witness_unreachable'], retry_after_ms: settings.pollIntervalMs }
    }

    // A promoted host trusts only proof persisted by the exclusive witness
    // before pg_promote. The local standby is read-only until PostgreSQL has
    // promoted, so the witness is the durable pre-promotion record.
    if (position.in_recovery === false) {
      if (observed.holder_id === settings.instanceId && observed.holder_process_id !== processId) {
        await fenceDatabase('PROCESS_REJOIN_REJECTED')
        recordFailure('FAILOVER_PROCESS_REJOIN_REJECTED', 'This database epoch belongs to a different process session. It has been fenced and cannot resume as writer.', 'FENCED')
        return { decision: 'FENCED', blockers: ['process_session_mismatch'] }
      }
      let usable = await promotedDurabilityUsable()
      if (!usable && observed.holder_id === settings.instanceId && observed.epoch >= local.authority_epoch) {
        const downgrade = await downgradePromotedDurability()
        usable = downgrade.downgraded && await promotedDurabilityUsable()
      }
      if (observed.holder_id === settings.instanceId && observed.epoch === local.authority_epoch) {
        const proof = isRecord(observed.holder_fence_proof)
          ? observed.holder_fence_proof as unknown as OldPrimaryFenceProof
          : null
        const request = proof ? fenceRequestForProof(proof) : null
        if (!request || proof?.promotion_epoch !== observed.epoch || proof.previous_epoch + 1 !== observed.epoch
          || !(await verifyOldPrimaryProof(proof, request)) || !usable) {
          setGate(false, !usable ? 'DURABILITY_NOT_USABLE' : 'PROMOTION_FENCE_PROOF_UNAVAILABLE')
          recordFailure('OLD_PRIMARY_FENCE_PROOF_UNAVAILABLE', 'The promoted epoch lacks a valid persisted old-primary fence proof or usable commit durability. Trading remains stopped.', 'OLD_PRIMARY_FENCE_REJECTED')
          return { decision: 'OLD_PRIMARY_FENCE_REJECTED', blockers: ['persisted_fence_proof_unavailable'] }
        }
        const replayLsn = await readLastReplayLsn()
        if (!promotionFenceReplayBarrierReached(proof, replayLsn)) {
          setGate(false, 'PROMOTION_FENCE_BARRIER_UNCONFIRMED')
          recordFailure('FAILOVER_FENCE_BARRIER_UNCONFIRMED', 'The promoted database cannot confirm replay through the signed final primary WAL barrier. Trading remains stopped.', 'PROMOTION_REFUSED')
          return { decision: 'PROMOTION_REFUSED', blockers: ['final_primary_wal_barrier_unconfirmed'] }
        }
        try {
          if (!(await renewPromotedLease(observed, position, proof as OldPrimaryFenceProof))) throw new Error('The promoted authority lease or single-host durability could not be verified.')
        } catch (error) {
          setGate(false, 'WITNESS_LEASE_LOST')
          recordFailure(errorCode(error), errorMessage(error), 'LEASE_LOST')
          return { decision: 'LEASE_LOST', blockers: ['promoted_lease_renewal_failed'] }
        }
        setGate(true, null)
        recordSuccess('ALREADY_PRIMARY')
        return { decision: 'ALREADY_PRIMARY', blockers: [] }
      }
      if (observed.holder_id === settings.instanceId && observed.epoch === local.authority_epoch + 1) {
        const proof = isRecord(observed.holder_fence_proof)
          ? observed.holder_fence_proof as unknown as OldPrimaryFenceProof
          : null
        const request = proof ? fenceRequestForProof(proof) : null
        if (!request || proof?.promotion_epoch !== observed.epoch || proof.previous_epoch !== local.authority_epoch
          || !(await verifyOldPrimaryProof(proof, request))) {
          setGate(false, 'PROMOTION_FENCE_PROOF_UNAVAILABLE')
          recordFailure('OLD_PRIMARY_FENCE_PROOF_UNAVAILABLE', 'The interrupted promotion lacks a valid persisted old-primary fence proof.', 'OLD_PRIMARY_FENCE_REJECTED')
          return { decision: 'OLD_PRIMARY_FENCE_REJECTED', blockers: ['persisted_fence_proof_unavailable'] }
        }
        const replayLsn = await readLastReplayLsn()
        if (!promotionFenceReplayBarrierReached(proof, replayLsn)) {
          await fenceDatabase('PROMOTION_FENCE_BARRIER_UNCONFIRMED')
          setGate(false, 'PROMOTION_FENCE_BARRIER_UNCONFIRMED')
          recordFailure('FAILOVER_FENCE_BARRIER_UNCONFIRMED', 'The promoted database cannot confirm replay through the signed final primary WAL barrier. Trading remains stopped.', 'PROMOTION_REFUSED')
          return { decision: 'PROMOTION_REFUSED', blockers: ['final_primary_wal_barrier_unconfirmed'] }
        }
        try {
          if (!(await renewPromotedLease({ ...observed, holder_id: settings.instanceId, holder_process_id: processId, leased: true }, position, proof))) {
            throw new Error('The promoted lease expired or changed before the authority epoch transition.')
          }
        } catch (error) {
          await fenceDatabase('PROMOTION_LEASE_LOST')
          setGate(false, 'PROMOTION_LEASE_LOST')
          recordFailure(errorCode(error), errorMessage(error), 'LEASE_LOST')
          return { decision: 'LEASE_LOST', blockers: ['promoted_lease_expired_before_epoch_commit'] }
        }
        try {
          await promoteEpoch(observed.epoch, {
            method: 'automatic_witness',
            witness_epoch: observed.epoch,
            witness_cluster: settings.clusterId,
            candidate_instance_id: settings.instanceId,
            candidate_process_id: processId,
            previous_authority_epoch: local.authority_epoch,
            replay_lsn: replayLsn,
            primary_lsn: proof.final_primary_lsn,
            old_primary_fence_proof: proof,
            promoted_at: now().toISOString()
          })
        } catch (error) {
          setGate(false, 'PROMOTION_EPOCH_FAILED')
          recordFailure(errorCode(error), errorMessage(error), 'PROMOTION_EPOCH_FAILED')
          return { decision: 'PROMOTION_EPOCH_FAILED', blockers: ['epoch_bump_failed'] }
        }
        if (!usable) {
          await fenceDatabase('DURABILITY_DOWNGRADE_FAILED')
          setGate(false, 'DURABILITY_NOT_USABLE')
          recordFailure('FAILOVER_DURABILITY_BLOCKED', 'The interrupted promotion could not establish usable single-host commit durability. The authority remains fenced.', 'PROMOTED')
          return { decision: 'PROMOTED', blockers: ['durability_not_usable'] }
        }
        try {
          if (!(await renewPromotedLease(observed, position, proof as OldPrimaryFenceProof))) throw new Error('The promoted authority lease or single-host durability could not be verified.')
        } catch (error) {
          setGate(false, 'WITNESS_LEASE_LOST')
          recordFailure(errorCode(error), errorMessage(error), 'LEASE_LOST')
          return { decision: 'LEASE_LOST', blockers: ['promoted_lease_renewal_failed'] }
        }
        setGate(true, null)
        recordSuccess('PROMOTED')
        return { decision: 'PROMOTED', blockers: [] }
      }
      setGate(false, 'STANDBY_DATABASE_WRITABLE')
      return { decision: 'ROLE_MISMATCH', blockers: ['database_not_in_recovery'] }
    }

    const interruptedPromotionFromPriorProcess = observed.holder_id === settings.instanceId
      && observed.holder_process_id !== processId
      && observed.epoch === local.authority_epoch + 1
    if (interruptedPromotionFromPriorProcess) {
      const leaseStillHeld = observed.leased
      const decision = leaseStillHeld ? 'WAITING_FOR_LEASE' : 'PROMOTION_REFUSED'
      const blockers = leaseStillHeld
        ? ['promotion_attempt_owned_by_prior_process', 'wait_for_prior_lease_expiry']
        : ['promotion_attempt_interrupted', 'owner_recovery_required']
      setGate(false, leaseStillHeld ? 'PROMOTION_HELD_BY_PRIOR_PROCESS' : 'PROMOTION_RESUME_REQUIRES_RECOVERY')
      recordFailure(
        'FAILOVER_PROMOTION_PROCESS_REJOIN_REJECTED',
        leaseStillHeld
          ? 'A previous service process still holds this candidate promotion lease. This process will not take over its authority; promotion remains stopped.'
          : 'The candidate promotion belongs to a previous service process and cannot safely resume or reacquire its epoch. Keep this database fenced and use proof-bound owner recovery.',
        decision
      )
      return { decision, blockers, retry_after_ms: settings.pollIntervalMs }
    }

    if (observed.leased && observed.holder_id !== null
      && (observed.holder_id !== settings.instanceId || observed.holder_process_id !== processId)) {
      setGate(false, 'PRIMARY_ACTIVE')
      recordSuccess('WAITING_FOR_PRIMARY')
      return { decision: 'WAITING_FOR_PRIMARY', blockers: [] }
    }

    const resumingPromotion = observed.holder_id === settings.instanceId
      && observed.holder_process_id === processId
      && observed.epoch === local.authority_epoch + 1
    const recoveredProof = resumingPromotion && isRecord(observed.holder_fence_proof)
      ? observed.holder_fence_proof as unknown as OldPrimaryFenceProof
      : null
    const recoveredRequest = recoveredProof ? fenceRequestForProof(recoveredProof) : null
    if (resumingPromotion && (!recoveredRequest || recoveredProof?.previous_epoch !== local.authority_epoch
      || recoveredProof.promotion_epoch !== observed.epoch
      || !(await verifyOldPrimaryProof(recoveredProof, recoveredRequest)))) {
      setGate(false, 'PROMOTION_FENCE_PROOF_UNAVAILABLE')
      recordFailure('OLD_PRIMARY_FENCE_PROOF_UNAVAILABLE', 'The witness lease has no valid persisted old-primary fence proof. Promotion is refused.', 'OLD_PRIMARY_FENCE_REJECTED')
      return { decision: 'OLD_PRIMARY_FENCE_REJECTED', blockers: ['persisted_fence_proof_unavailable'] }
    }

    const blockers = resumingPromotion ? [] : await standbyBlockers(local, observed, position)
    if (blockers.length > 0) {
      lastBlockers = blockers
      setGate(false, 'WAITING_FOR_CATCHUP')
      recordSuccess('WAITING_FOR_CATCHUP')
      return { decision: 'WAITING_FOR_CATCHUP', blockers, retry_after_ms: settings.pollIntervalMs }
    }

    const oldInstanceId = resumingPromotion ? recoveredProof?.old_instance_id : observed.holder_id
    const oldProcessId = resumingPromotion ? recoveredProof?.old_process_id : observed.holder_process_id
    if (!oldInstanceId || !oldProcessId || !settings.clusterId || !settings.instanceId) {
      setGate(false, 'OLD_PRIMARY_FENCE_UNAVAILABLE')
      return { decision: 'OLD_PRIMARY_FENCE_UNAVAILABLE', blockers: ['old_primary_identity_unavailable'] }
    }
    const fenceRequest: OldPrimaryFenceRequest = resumingPromotion && recoveredRequest ? recoveredRequest : {
      cluster_id: settings.clusterId,
      old_instance_id: oldInstanceId,
      old_process_id: oldProcessId,
      candidate_instance_id: settings.instanceId,
      candidate_process_id: processId,
      previous_epoch: observed.epoch,
      promotion_epoch: observed.epoch + 1,
      authority_url: settings.authorityUrl
    }
    if (!resumingPromotion && !deps.oldPrimaryFencer) {
      setGate(false, 'OLD_PRIMARY_FENCE_UNAVAILABLE')
      recordFailure('OLD_PRIMARY_FENCE_UNAVAILABLE', 'No independently verifiable host, power, and storage fencer is configured. Promotion is refused.', 'OLD_PRIMARY_FENCE_UNAVAILABLE')
      return { decision: 'OLD_PRIMARY_FENCE_UNAVAILABLE', blockers: ['external_fencer_not_configured'] }
    }
    let fenceProof: OldPrimaryFenceProof
    try {
      if (resumingPromotion) {
        fenceProof = recoveredProof as OldPrimaryFenceProof
      } else {
        fenceProof = await deps.oldPrimaryFencer!.fence(fenceRequest)
        if (!(await verifyOldPrimaryProof(fenceProof, fenceRequest))) {
          throw new Error('The external fencer returned a missing, mismatched, or unverifiable proof.')
        }
      }
    } catch (error) {
      setGate(false, 'OLD_PRIMARY_FENCE_REJECTED')
      recordFailure(errorCode(error), errorMessage(error), 'OLD_PRIMARY_FENCE_REJECTED')
      return { decision: 'OLD_PRIMARY_FENCE_REJECTED', blockers: ['old_primary_fence_proof_rejected'] }
    }

    try {
      // The earlier catch-up check only covered the primary's last reported
      // barrier. The old host can still commit while the provider fences it.
      // Wait for the signed post-fence final LSN before granting a new epoch.
      position = { in_recovery: true, lsn: await waitForFenceReplayBarrier(fenceProof, observed.holder_lsn) }
    } catch (error) {
      setGate(false, 'WAITING_FOR_CATCHUP')
      recordFailure(errorCode(error), errorMessage(error), 'WAITING_FOR_CATCHUP')
      return { decision: 'WAITING_FOR_CATCHUP', blockers: ['final_primary_wal_barrier_not_replayed'], retry_after_ms: settings.pollIntervalMs }
    }

    let grant: WitnessLeaseGrant
    const acquireStartedMono = monoNow()
    try {
      grant = await witness.acquire({
        holderId: settings.instanceId as string,
        processId,
        role: 'primary',
        expectedEpoch: observed.epoch,
        ttlMs: settings.leaseTtlMs,
        lsn: position.lsn,
        durability: observed.holder_durability ?? 'single_host',
        syncCandidateId: settings.instanceId,
        promotionFenceProof: fenceProof,
        authorityUrl: settings.authorityUrl
      })
    } catch (error) {
      if (error instanceof WitnessError && error.code === 'WITNESS_LEASE_HELD') {
        setGate(false, 'PRIMARY_ACTIVE')
        recordSuccess('WAITING_FOR_PRIMARY')
        return { decision: 'WAITING_FOR_PRIMARY', blockers: [] }
      }
      setGate(false, 'WAITING_FOR_LEASE')
      recordFailure(errorCode(error), errorMessage(error), 'WAITING_FOR_LEASE')
      return { decision: 'WAITING_FOR_LEASE', blockers: ['lease_not_granted'], retry_after_ms: settings.pollIntervalMs }
    }
    leaseEpoch = grant.epoch
    leaseDeadlineMono = deadlineFrom(grant, acquireStartedMono)

    if (grant.epoch !== local.authority_epoch + 1) {
      await fenceDatabase('PROMOTION_EPOCH_GAP')
      recordFailure('FAILOVER_EPOCH_GAP', 'The witness epoch does not advance this standby by exactly one; refusing to promote.', 'PROMOTION_REFUSED')
      return { decision: 'PROMOTION_REFUSED', blockers: ['epoch_gap'] }
    }

    if (leaseDeadlineMono === null || monoNow() >= leaseDeadlineMono) {
      setGate(false, 'WITNESS_LEASE_LOST')
      recordFailure('FAILOVER_LEASE_LOST', 'The witness response arrived too late to begin a safe promotion.', 'LEASE_LOST')
      return { decision: 'LEASE_LOST', blockers: ['lease_response_too_late'] }
    }

    setGate(false, 'PROMOTION_IN_PROGRESS')
    let promotion: { downgraded: boolean; detail: string | null }
    try {
      promotion = await promoteLocalCluster()
    } catch (error) {
      setGate(false, 'PROMOTION_FAILED')
      recordFailure(errorCode(error), errorMessage(error), 'PROMOTION_FAILED')
      return { decision: 'PROMOTION_FAILED', blockers: ['promotion_failed'] }
    }

    let promotedReplayLsn: string | null
    try {
      promotedReplayLsn = await readLastReplayLsn()
    } catch (error) {
      await fenceDatabase('PROMOTION_FENCE_BARRIER_UNCONFIRMED')
      setGate(false, 'PROMOTION_FENCE_BARRIER_UNCONFIRMED')
      recordFailure(errorCode(error), errorMessage(error), 'PROMOTION_REFUSED')
      return { decision: 'PROMOTION_REFUSED', blockers: ['final_primary_wal_barrier_unconfirmed'] }
    }
    if (!promotionFenceReplayBarrierReached(fenceProof, promotedReplayLsn)) {
      await fenceDatabase('PROMOTION_FENCE_BARRIER_UNCONFIRMED')
      setGate(false, 'PROMOTION_FENCE_BARRIER_UNCONFIRMED')
      recordFailure('FAILOVER_FENCE_BARRIER_UNCONFIRMED', 'PostgreSQL promotion did not retain replay evidence through the signed final primary WAL barrier. Trading remains stopped.', 'PROMOTION_REFUSED')
      return { decision: 'PROMOTION_REFUSED', blockers: ['final_primary_wal_barrier_unconfirmed'] }
    }

    if (!promotion.downgraded) {
      setGate(false, 'DURABILITY_DOWNGRADE_FAILED')
      recordFailure('FAILOVER_DURABILITY_DOWNGRADE_FAILED', promotion.detail ?? 'Durability could not be downgraded after promotion.', 'PROMOTED')
      return { decision: 'PROMOTED', blockers: ['durability_downgrade_failed'], retry_after_ms: 1000 }
    }

    // PostgreSQL promotion may take most of a lease window. Renew and confirm
    // the exact witness holder immediately before the authority-epoch commit.
    try {
      if (!(await renewPromotedLease({ ...observed, epoch: grant.epoch, holder_id: settings.instanceId, holder_process_id: processId, leased: true }, position, fenceProof))) {
        throw new Error('The promoted lease expired or changed before the authority epoch transition.')
      }
    } catch (error) {
      await fenceDatabase('PROMOTION_LEASE_LOST')
      setGate(false, 'PROMOTION_LEASE_LOST')
      recordFailure(errorCode(error), errorMessage(error), 'LEASE_LOST')
      return { decision: 'LEASE_LOST', blockers: ['promoted_lease_expired_before_epoch_commit'] }
    }

    try {
      await promoteEpoch(grant.epoch, {
        method: 'automatic_witness',
        witness_epoch: grant.epoch,
        witness_cluster: settings.clusterId,
        candidate_instance_id: settings.instanceId,
        candidate_process_id: processId,
        previous_authority_epoch: local.authority_epoch,
        replay_lsn: promotedReplayLsn,
        primary_lsn: fenceProof.final_primary_lsn,
        durability_downgraded: promotion.downgraded,
        durability_detail: promotion.detail,
        old_primary_fence_proof: fenceProof,
        promoted_at: now().toISOString()
      })
    } catch (error) {
      // PostgreSQL is already promoted. Keep the gate closed and keep the lease
      // so the next cycle can retry the epoch bump without another host
      // stealing the authority.
      setGate(false, 'PROMOTION_EPOCH_FAILED')
      recordFailure(errorCode(error), errorMessage(error), 'PROMOTION_EPOCH_FAILED')
      return { decision: 'PROMOTION_EPOCH_FAILED', blockers: ['epoch_bump_failed'], retry_after_ms: 1000 }
    }

    try {
      if (!(await renewPromotedLease({ ...observed, epoch: grant.epoch, holder_id: settings.instanceId, holder_process_id: processId, leased: true }, position, fenceProof))) {
        throw new Error('The promoted authority lease or single-host durability could not be verified.')
      }
    } catch (error) {
      setGate(false, 'WITNESS_LEASE_LOST')
      recordFailure(errorCode(error), errorMessage(error), 'LEASE_LOST')
      return { decision: 'LEASE_LOST', blockers: ['promoted_lease_renewal_failed'] }
    }

    setGate(true, null)
    recordSuccess('PROMOTED')
    return { decision: 'PROMOTED', blockers: [] }
  }

  async function cycle(): Promise<FailoverDecision> {
    if (leaseLost) {
      leaseLossFenceConfirmed = await fenceExpiredLease()
      recordFailure('FAILOVER_LEASE_LOST', 'This process lost its witness lease and remains fenced. Restart or re-enrol it only through the proof-bound authority recovery procedure.', 'LEASE_LOST')
      return { decision: 'LEASE_LOST', blockers: [leaseLossFenceConfirmed ? 'lease_expired_fenced' : 'lease_expired_local_fence_failed'] }
    }
    if (manuallyFenced) {
      setGate(false, 'OPERATOR_FENCE')
      return { decision: 'FENCED', blockers: ['operator_fence'] }
    }
    if (settings.mode === 'disabled') {
      if (settings.role === 'standby') return disabledStandbyDecision()
      setGate(true, null)
      recordSuccess('DISABLED')
      return { decision: 'DISABLED', blockers: [] }
    }
    try {
      return settings.role === 'standby' ? await standbyCycle() : await primaryCycle()
    } catch (error) {
      // Any unexpected error closes the gate. Never leave writes enabled after
      // a failover decision could not be completed.
      setGate(false, 'FAILOVER_CHECK_FAILED')
      recordFailure(errorCode(error), errorMessage(error), 'WITNESS_UNREACHABLE')
      return { decision: 'WITNESS_UNREACHABLE', blockers: ['failover_check_failed'], retry_after_ms: settings.pollIntervalMs }
    }
  }

  function runCycle(): Promise<FailoverDecision> {
    if (inFlight) return inFlight
    inFlight = cycle().finally(() => { inFlight = null })
    return inFlight
  }

  function disabledStandbyDecision(): FailoverDecision {
    setGate(false, 'STANDBY_NO_FAILOVER')
    recordFailure(
      'STANDBY_NO_FAILOVER',
      'This host is configured as a standby while failover is disabled. It remains read-only until a supported authority process is configured.',
      'DISABLED'
    )
    lastBlockers = ['standby_without_failover']
    return { decision: 'DISABLED', blockers: ['standby_without_failover'] }
  }

  function nextDelayFor(decision: FailoverDecision): number {
    if (decision.retry_after_ms !== undefined) return decision.retry_after_ms
    if (decision.decision === 'HEALTHY_PRIMARY' || decision.decision === 'PROMOTED' || decision.decision === 'ALREADY_PRIMARY') {
      return settings.role === 'standby' ? settings.pollIntervalMs : settings.renewIntervalMs
    }
    return settings.pollIntervalMs
  }

  function scheduleNext(delayMs: number): void {
    if (stopped) return
    if (timer) clearTimeout(timer)
    const delay = Math.max(250, delayMs)
    timer = setTimeout(() => {
      timer = null
      void runCycle()
        .then((decision) => {
          lastDecision = decision.decision
          lastBlockers = decision.blockers
          scheduleNext(nextDelayFor(decision))
        })
        .catch(() => scheduleNext(settings.pollIntervalMs))
    }, delay)
    if (typeof timer.unref === 'function') timer.unref()
  }

  async function status(): Promise<FailoverStatus> {
    let local: LocalAuthorityState | null = null
    try {
      local = await readLocal()
    } catch {
      local = null
    }
    let observed: WitnessSnapshot | null = witnessSnapshot
    if (witness) {
      try {
        observed = await witness.state()
        witnessSnapshot = observed
      } catch {
        // Keep the last observed snapshot; the status is explicit about errors.
      }
    }
    const remaining = leaseDeadlineMono === null ? null : Math.max(0, Math.round(leaseDeadlineMono - monoNow()))
    const leaseHeld = observed !== null && observed.leased && observed.holder_id === settings.instanceId && observed.holder_process_id === processId
    // Software evidence remains unqualified until an external host/storage
    // fencer and physical failover qualification exist.
    const verified = false
    const automaticDetail = settings.mode === 'disabled'
      ? 'Witness failover is disabled; this host is a single authority.'
      : 'Automatic failover remains unavailable until an independently verifiable host, power and storage fencer is configured and physically qualified.'
    return {
      mode: settings.mode,
      role: settings.role,
      instance_id: settings.instanceId,
      cluster_id: settings.clusterId,
      witness_url: redactUrl(settings.witnessUrl),
      authority_url: settings.authorityUrl,
      gate: { open: gateOpen, reason: gateReason },
      automatic_failover: { verified, detail: automaticDetail },
      lease: {
        held: leaseHeld,
        epoch: leaseEpoch ?? observed?.epoch ?? null,
        holder_id: observed?.holder_id ?? null,
        holder_matches: observed?.holder_id === settings.instanceId && observed?.holder_process_id === processId,
        expires_at: isoOrNull(observed?.lease_expires_at ?? null),
        remaining_ms: remaining
      },
      witness: observed,
      local: local ? {
        fenced: local.fenced,
        fence_epoch: local.fence_epoch,
        fence_reason: local.fence_reason,
        authority_epoch: local.authority_epoch,
        promoted_epoch: local.promoted_epoch,
        in_recovery: local.in_recovery
      } : null,
      durability: {
        downgraded: durabilityDowngraded,
        detail: durabilityDetail,
        reported: reportedDurability,
        candidate_instance_id: settings.candidateInstanceId
      },
      last_success_at: lastSuccessAt,
      last_error_code: lastErrorCode,
      last_error_message: lastErrorMessage,
      last_decision: lastDecision,
      blockers: lastBlockers,
      checked_at: now().toISOString()
    }
  }

  return {
    mode: settings.mode,
    role: settings.role,
    gate,
    start(): void {
      if (started || stopped) return
      started = true
      if (config.recovery?.replacementCandidateMode) {
        setGate(false, 'OFFLINE_RECOVERY_CANDIDATE')
        recordFailure('RECOVERY_REPLACEMENT_PENDING', 'This restored candidate remains fenced until an authenticated replacement transition is complete.', 'FENCED')
        return
      }
      if (settings.mode === 'disabled') {
        if (settings.role === 'standby') {
          disabledStandbyDecision()
          return
        }
        setGate(true, null)
        recordSuccess('DISABLED')
        return
      }
      // The gate starts closed. The first successful lease check opens it, so a
      // restart can never serve a stale authority before verification.
      setGate(false, 'FAILOVER_NOT_VERIFIED')
      scheduleNext(0)
    },
    async stop(): Promise<void> {
      stopped = true
      started = false
      if (timer) clearTimeout(timer)
      timer = null
      setGate(false, 'SERVICE_STOPPING')
      // Let any in-flight verification finish before releasing, otherwise a late
      // acquire could hold the lease after this process has stopped trading.
      if (inFlight) {
        try {
          await inFlight
        } catch {
          // Shutdown is best effort; the release below still runs.
        }
      }
      setGate(false, 'SERVICE_STOPPING')
      await gate.drainWrites()
      if (settings.mode === 'witness' && leaseEpoch !== null) {
        // Release only after the local database has durably fenced and every
        // admitted HTTP/background mutation has drained.
        const fenced = await fenceDatabase('SERVICE_STOPPING')
        if (fenced) await releaseLease()
      }
    },
    status,
    async checkNow(): Promise<FailoverDecision> {
      const decision = await runCycle()
      lastDecision = decision.decision
      lastBlockers = decision.blockers
      return decision
    },
    async fence(reason: string): Promise<FailoverStatus> {
      if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(reason)) {
        throw new Error('A stable upper-case fence reason code is required.')
      }
      manuallyFenced = true
      setGate(false, reason)
      if (inFlight) {
        try {
          await inFlight
        } catch {
          // The explicit fence below remains mandatory even if the cycle fails.
        }
      }
      const fenced = await fenceDatabase(reason)
      if (!fenced) {
        recordFailure('FAILOVER_FENCE_FAILED', 'The in-process gate is closed, but the local database did not confirm its durable writer fence.', 'FENCED')
        throw new Error('The in-process write gate is closed, but the local database fence could not be confirmed. Do not promote another host until the old database is independently fenced.')
      }
      recordFailure(reason, 'The authority was fenced by an operator or by lease loss.', 'FENCED')
      return status()
    }
  }
}
