import type { Pool, PoolClient } from '../pg.js'
import type { ServiceConfig } from '../config.js'
import type { CloudRecoveryAuthoritySignerProvider, CloudRecoveryPackageProvider } from '../admin.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import type { CloudRecoveryTillFreshnessEvidenceV1 } from './cloudRecoveryCollector.js'
import type { CloudRecoveryPrimaryLeaseV1, CloudRecoveryReadinessV1 } from './cloudRecoveryScheduler.js'
import type { CloudRecoveryServiceSessionProviderV1 } from './cloudRecoveryServiceSession.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Stable advisory-lock key for the exclusive cloud-recovery primary lease.
// Positive and below 2^63 so it fits PostgreSQL's bigint advisory lock.
const PRIMARY_LEASE_KEY = 0x6261725f72656330n // "bar_rec0"

interface AuthorityScopeRow {
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
}

const sameScope = (left: CloudRecoveryScopeV1, right: CloudRecoveryScopeV1): boolean =>
  left.business_id === right.business_id && left.authority_id === right.authority_id
  && left.authority_epoch === right.authority_epoch

/** Read the committed authority row. Renderer/bootstrap input is never accepted. */
async function readAuthority(queryable: Pick<Pool, 'query'> | PoolClient): Promise<AuthorityScopeRow | null> {
  const result = await queryable.query<Record<string, unknown>>(
    `SELECT business_id::text AS business_id, authority_id::text AS authority_id,
        authority_epoch::bigint::text AS authority_epoch
      FROM bar_local.authority WHERE singleton`
  )
  if (result.rows.length !== 1) return null
  const row = result.rows[0]
  const businessId = typeof row?.business_id === 'string' ? row.business_id : ''
  const authorityId = typeof row?.authority_id === 'string' ? row.authority_id : ''
  const authorityEpoch = Number(row?.authority_epoch)
  if (!UUID.test(businessId) || !UUID.test(authorityId)
    || !Number.isSafeInteger(authorityEpoch) || authorityEpoch < 1) return null
  return { business_id: businessId, authority_id: authorityId, authority_epoch: authorityEpoch }
}

/** Scope provider for both the collector and the automatic scheduler. */
export function createCloudRecoveryScopeProvider(pool: Pool): () => Promise<CloudRecoveryScopeV1> {
  return async () => {
    const scope = await readAuthority(pool)
    if (!scope) throw new Error('The current local Bar identity and authority epoch could not be verified for recovery collection.')
    return scope
  }
}

/**
 * Exclusive current-primary lease for the automatic recovery scheduler.
 *
 * The lease is a session advisory lock on one dedicated pool connection. It is
 * only granted on a writable primary whose committed authority row matches the
 * requested scope, and `assertCurrent`/`assertHeld` re-prove the authority, the
 * primary role and the lock ownership before every financial capture. It never
 * changes authority and it is released on every exit path.
 */
export function createExclusivePrimaryLeaseProvider(pool: Pool): {
  tryAcquire: (scope: CloudRecoveryScopeV1) => Promise<CloudRecoveryPrimaryLeaseV1 | null>
  assertHeld: (scope: CloudRecoveryScopeV1) => Promise<void>
} {
  let active: { client: PoolClient; pid: number; scope: CloudRecoveryScopeV1; lease: CloudRecoveryPrimaryLeaseV1 } | null = null

  const lockHeldBy = async (client: PoolClient, pid: number): Promise<boolean> => {
    const result = await client.query(
      `SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND pid = $1 AND objsubid = 1
          AND ((classid::text::bigint << 32) | objid::text::bigint) = $2::bigint
        LIMIT 1`,
      [pid, PRIMARY_LEASE_KEY.toString()]
    )
    return result.rows.length === 1
  }
  const assertCurrent = async (client: PoolClient, pid: number, scope: CloudRecoveryScopeV1): Promise<void> => {
    const authority = await readAuthority(client)
    if (!authority || !sameScope(authority, scope)) {
      throw new Error('The Bar authority changed while the exclusive primary recovery lease was held.')
    }
    const role = await client.query<{ standby: boolean }>('SELECT pg_is_in_recovery() AS standby')
    if (role.rows[0]?.standby !== false) {
      throw new Error('This database is no longer the writable Bar primary; the recovery lease is invalid.')
    }
    if (!(await lockHeldBy(client, pid))) {
      throw new Error('The exclusive primary recovery lease is no longer held by this service.')
    }
  }

  return {
    async tryAcquire(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryPrimaryLeaseV1 | null> {
      if (active) {
        if (!sameScope(active.scope, scope)) throw new Error('A recovery lease is already held for a different Bar scope.')
        return active.lease
      }
      const client = await pool.connect()
      try {
        const role = await client.query<{ standby: boolean }>('SELECT pg_is_in_recovery() AS standby')
        if (role.rows[0]?.standby !== false) { client.release(); return null }
        const authority = await readAuthority(client)
        if (!authority || !sameScope(authority, scope)) { client.release(); return null }
        const locked = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS locked', [PRIMARY_LEASE_KEY.toString()])
        if (locked.rows[0]?.locked !== true) { client.release(); return null }
        const pidResult = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        const pid = Number(pidResult.rows[0]?.pid)
        if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('The recovery lease connection identity could not be read.')
        let released = false
        const lease: CloudRecoveryPrimaryLeaseV1 = Object.freeze({
          assertCurrent: () => assertCurrent(client, pid, scope),
          release: async () => {
            if (released) return
            released = true
            if (active?.client === client) active = null
            let unlocked = false
            try {
              await client.query('SELECT pg_advisory_unlock($1::bigint)', [PRIMARY_LEASE_KEY.toString()])
              unlocked = true
            } finally {
              // Never return a connection that may still hold the lease to the
              // pool; destroying it makes PostgreSQL release the advisory lock.
              client.release(!unlocked)
            }
          }
        })
        active = { client, pid, scope, lease }
        return lease
      } catch (error) {
        // Destroy the connection so a lease acquired before the failure cannot
        // leak back into the pool while still held.
        client.release(true)
        throw error
      }
    },
    async assertHeld(scope: CloudRecoveryScopeV1): Promise<void> {
      if (!active || !sameScope(active.scope, scope)) {
        throw new Error('No exclusive primary recovery lease is held by this service.')
      }
      await assertCurrent(active.client, active.pid, active.scope)
    }
  }
}

/**
 * Till coverage under the owner-approved fresh-checkpoint policy
 * (2026-12-07). This declares the basis and its limitation; the collector
 * independently enforces each checkpoint's age and server acknowledgement
 * before including the package.
 */
export function createFreshCheckpointTillCoverageVerifier(options: { now?: () => Date } = {}):
(scope: CloudRecoveryScopeV1, inventory: unknown) => Promise<CloudRecoveryTillFreshnessEvidenceV1> {
  const now = options.now ?? (() => new Date())
  return async (scope) => ({
    basis: 'fresh_signed_checkpoint',
    status: 'verified',
    scope,
    verified_at: now().toISOString(),
    limitation: 'Coverage is limited to each till’s last server-acknowledged signed checkpoint; it does not prove the till’s current journal tail.'
  })
}

/**
 * Truthful readiness snapshot. A field is true only when the exact local
 * primitive is present; hosted trust, live till attestation and an unattended
 * owner checkpoint session are never inferred.
 */
export function createCloudRecoveryReadinessProvider(options: {
  readonly config: ServiceConfig
  readonly sessions: CloudRecoveryServiceSessionProviderV1 | null
  readonly packages: CloudRecoveryPackageProvider | null
  readonly authority: CloudRecoveryAuthoritySignerProvider | null
  readonly leaseAvailable: boolean
  readonly freshCheckpointCoverage: boolean
}): (scope: CloudRecoveryScopeV1) => Promise<CloudRecoveryReadinessV1> {
  return async (scope) => {
    const session: { signed_in: boolean; email?: string; user_id?: string; binding_id?: string; local_owner_staff_id?: string } = options.sessions
      ? await options.sessions.getStatus(scope).catch(() => ({ signed_in: false }))
      : { signed_in: false }
    const signedIn = session.signed_in === true && typeof session.user_id === 'string' && UUID.test(session.user_id)
    const receiverConfigured = Boolean(options.config.cloudRecovery.projectOrigin && options.config.cloudRecovery.publishableKey)
    // Loading the signer also checks its certificate window/scope and, when a
    // root pin is configured, the issuer signature. Null means unavailable.
    const signer = options.authority ? await options.authority.forScope(scope).catch(() => null) : null
    return Object.freeze({
      private_receiver_configured: receiverConfigured,
      // Root trust can only be claimed when the certificate was verified
      // against an explicitly pinned issuer-root key.
      issuer_root_verified: Boolean(options.config.cloudRecovery.issuerRootPublicKeyFile) && signer !== null,
      protected_authority_signer_available: signer !== null,
      complete_artifact_collector_available: options.packages !== null,
      protected_owner_session_refresh_available: options.sessions !== null,
      recovery_encryption_key_available: options.config.backup.keyConfigured === true,
      owner_link_verified: signedIn,
      verified_owner_auth_user_id: signedIn ? String(session.user_id) : null,
      verified_local_owner_staff_id: signedIn && UUID.test(String(session.local_owner_staff_id || ''))
        ? String(session.local_owner_staff_id) : null,
      // Requires fresh signed evidence from every registered till.
      every_till_watermark_and_pending_operation_covered: false,
      till_coverage_basis: options.freshCheckpointCoverage ? 'fresh_signed_checkpoint' : 'none',
      receiver_acknowledgement_readback_available: receiverConfigured && options.authority !== null && options.packages !== null,
      exclusive_primary_lease_available: options.leaseAvailable
    })
  }
}
