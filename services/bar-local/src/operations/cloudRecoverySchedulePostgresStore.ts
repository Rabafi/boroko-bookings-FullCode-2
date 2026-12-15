import type { Pool } from '../pg.js'
import { query } from '../db.js'
import type {
  CloudRecoveryScheduleAcknowledgementV1,
  CloudRecoveryScheduleCheckpointV1,
  DurableCloudRecoveryScheduleStoreV1
} from './cloudRecoveryScheduler.js'
import type { CloudRecoveryCutoffV1, CloudRecoveryScopeV1 } from './cloudRecovery.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function assertScope(scope: CloudRecoveryScopeV1): void {
  if (!scope || !UUID_RE.test(scope.business_id) || !UUID_RE.test(scope.authority_id)
    || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) {
    throw new Error('The cloud recovery schedule requires an exact business, authority and epoch scope.')
  }
}

/**
 * PostgreSQL-backed CAS storage for scheduler checkpoints. The migration keeps
 * direct table access revoked and exposes only SECURITY DEFINER functions that
 * bind every read/write to the current local service authority. Checkpoints
 * contain retry IDs and acknowledgements only; bearer tokens and key material
 * are deliberately excluded by the SQL field allowlists.
 */
export function createPostgresCloudRecoveryScheduleStore(pool: Pool): DurableCloudRecoveryScheduleStoreV1 {
  return Object.freeze({
    durability: 'durable_atomic_scope_cas' as const,
    async read(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryScheduleCheckpointV1 | null> {
      assertScope(scope)
      const result = await query<{ checkpoint: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_schedule_read($1::uuid,$2::uuid,$3::bigint) AS checkpoint',
        [scope.business_id, scope.authority_id, scope.authority_epoch])
      const checkpoint = result.rows[0]?.checkpoint
      if (checkpoint === null || checkpoint === undefined) return null
      if (typeof checkpoint !== 'object' || Array.isArray(checkpoint)) {
        throw new Error('The local cloud recovery schedule returned an invalid checkpoint; it was preserved.')
      }
      return checkpoint as CloudRecoveryScheduleCheckpointV1
    },
    async compareAndSwap(
      scope: CloudRecoveryScopeV1,
      expectedRevision: number | null,
      next: CloudRecoveryScheduleCheckpointV1
    ): Promise<boolean> {
      assertScope(scope)
      if (!(expectedRevision === null || Number.isSafeInteger(expectedRevision) && expectedRevision >= 0)
        || !next || next.business_id !== scope.business_id || next.authority_id !== scope.authority_id
        || next.authority_epoch !== scope.authority_epoch || !Number.isSafeInteger(next.revision)
        || next.revision !== (expectedRevision === null ? 0 : expectedRevision + 1)) {
        throw new Error('The next cloud recovery checkpoint does not advance the exact Bar scope and revision.')
      }
      const result = await query<{ saved: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_schedule_cas($1::uuid,$2::uuid,$3::bigint,$4::bigint,$5::jsonb) AS saved',
        [scope.business_id, scope.authority_id, scope.authority_epoch, expectedRevision, JSON.stringify(next)])
      const saved = result.rows[0]?.saved
      if (typeof saved !== 'boolean') throw new Error('The local cloud recovery schedule did not return an atomic save result.')
      return saved
    },
    async readNextCutoff(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryCutoffV1 | null> {
      assertScope(scope)
      const result = await query<{ cutoff: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_next($1::uuid,$2::uuid,$3::bigint) AS cutoff',
        [scope.business_id, scope.authority_id, scope.authority_epoch])
      const cutoff = result.rows[0]?.cutoff
      if (cutoff === null || cutoff === undefined) return null
      if (typeof cutoff !== 'object' || Array.isArray(cutoff)) {
        throw new Error('The durable recovery cutoff queue returned an invalid record; it was preserved.')
      }
      return cutoff as CloudRecoveryCutoffV1
    },
    async readCutoff(scope: CloudRecoveryScopeV1, triggerId: string): Promise<CloudRecoveryCutoffV1 | null> {
      assertScope(scope)
      if (!UUID_RE.test(triggerId)) throw new Error('The requested durable close cutoff identity is not a valid UUID.')
      const result = await query<{ cutoff: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_read($1::uuid,$2::uuid,$3::bigint,$4::uuid) AS cutoff',
        [scope.business_id, scope.authority_id, scope.authority_epoch, triggerId])
      const cutoff = result.rows[0]?.cutoff
      if (cutoff === null || cutoff === undefined) return null
      if (typeof cutoff !== 'object' || Array.isArray(cutoff)) {
        throw new Error('The durable recovery cutoff record is invalid; it was preserved.')
      }
      return cutoff as CloudRecoveryCutoffV1
    },
    async markCutoff(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
      state: 'prepared' | 'started' | 'unknown', manifestSha256: string | null, walFlushLsn: string | null,
      error: string | null): Promise<CloudRecoveryCutoffV1 | null> {
      assertScope(scope)
      if (cutoff.business_id !== scope.business_id || cutoff.authority_id !== scope.authority_id
        || cutoff.authority_epoch !== scope.authority_epoch || !UUID_RE.test(cutoff.trigger_id)
        || !UUID_RE.test(cutoff.request_id) || !Number.isSafeInteger(cutoff.revision)
        || !(manifestSha256 === null || /^[a-f0-9]{64}$/.test(manifestSha256))
        || !(walFlushLsn === null || /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(walFlushLsn))) {
        throw new Error('The recovery cutoff attempt does not match its exact Bar trigger and package identity.')
      }
      const result = await query<{ cutoff: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_mark($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7::text,$8::text,$9::text,$10::text) AS cutoff',
        [scope.business_id, scope.authority_id, scope.authority_epoch, cutoff.trigger_id, cutoff.revision,
          cutoff.request_id, state, manifestSha256, walFlushLsn, error])
      const saved = result.rows[0]?.cutoff
      if (saved === null || saved === undefined) return null
      if (typeof saved !== 'object' || Array.isArray(saved)) throw new Error('The cutoff attempt save result is invalid.')
      return { ...cutoff, ...(saved as Record<string, unknown>) } as CloudRecoveryCutoffV1
    },
    async acknowledgeCutoff(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
      acknowledgement: CloudRecoveryScheduleAcknowledgementV1,
      coverage: { readonly cutoff_id: string; readonly covered_commit_sequence: number; readonly covered_wal_flush_lsn: string }): Promise<boolean> {
      assertScope(scope)
      if (cutoff.business_id !== scope.business_id || cutoff.authority_id !== scope.authority_id
        || cutoff.authority_epoch !== scope.authority_epoch || acknowledgement.request_id !== cutoff.request_id
        || acknowledgement.manifest_sha256 !== cutoff.manifest_sha256 || !UUID_RE.test(cutoff.trigger_id)
        || coverage.cutoff_id !== cutoff.trigger_id
        || !Number.isSafeInteger(coverage.covered_commit_sequence) || coverage.covered_commit_sequence < 0
        || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(coverage.covered_wal_flush_lsn)) {
        throw new Error('The cloud acknowledgement does not match the exact durable cutoff and manifest.')
      }
      const result = await query<{ saved: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_ack($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::bigint,$6::uuid,$7::text,$8::uuid,$9::timestamptz,$10::timestamptz,$11::uuid,$12::bigint,$13::text) AS saved',
        [scope.business_id, scope.authority_id, scope.authority_epoch, cutoff.trigger_id, cutoff.revision,
          cutoff.request_id, cutoff.manifest_sha256, acknowledgement.acknowledgement_id,
          acknowledgement.recoverable_at, acknowledgement.confirmed_at,
          coverage.cutoff_id, coverage.covered_commit_sequence, coverage.covered_wal_flush_lsn])
      if (typeof result.rows[0]?.saved !== 'boolean') throw new Error('The recovery cutoff acknowledgement was not atomically saved.')
      return result.rows[0].saved as boolean
    },
    async acknowledgeCutoffDirect(scope: CloudRecoveryScopeV1, cutoff: CloudRecoveryCutoffV1,
      acknowledgement: CloudRecoveryScheduleAcknowledgementV1,
      coverage: { readonly cutoff_id: string; readonly covered_commit_sequence: number; readonly covered_wal_flush_lsn: string }): Promise<boolean> {
      assertScope(scope)
      if (cutoff.business_id !== scope.business_id || cutoff.authority_id !== scope.authority_id
        || cutoff.authority_epoch !== scope.authority_epoch || acknowledgement.request_id !== cutoff.request_id
        || !UUID_RE.test(cutoff.trigger_id)
        || coverage.cutoff_id !== cutoff.trigger_id
        || !Number.isSafeInteger(coverage.covered_commit_sequence) || coverage.covered_commit_sequence < 0
        || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(coverage.covered_wal_flush_lsn)) {
        throw new Error('The direct cloud acknowledgement does not match the exact durable cutoff and manifest.')
      }
      const result = await query<{ saved: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_ack_direct($1::uuid,$2::uuid,$3::bigint,$4::uuid,$5::uuid,$6::text,$7::uuid,$8::timestamptz,$9::timestamptz,$10::uuid,$11::bigint,$12::text) AS saved',
        [scope.business_id, scope.authority_id, scope.authority_epoch, cutoff.trigger_id,
          cutoff.request_id, acknowledgement.manifest_sha256, acknowledgement.acknowledgement_id,
          acknowledgement.recoverable_at, acknowledgement.confirmed_at,
          coverage.cutoff_id, coverage.covered_commit_sequence, coverage.covered_wal_flush_lsn])
      if (typeof result.rows[0]?.saved !== 'boolean') throw new Error('The direct recovery cutoff acknowledgement was not atomically saved.')
      return result.rows[0].saved as boolean
    },
    async enqueueShutdownCutoff(): Promise<{ scope: CloudRecoveryScopeV1; trigger_id: string; request_id: string; commit_sequence: number; wal_flush_lsn: string | null; state: string; revision: number }> {
      const result = await query<{ cutoff: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_enqueue_shutdown() AS cutoff')
      const cutoff = result.rows[0]?.cutoff
      if (!cutoff || typeof cutoff !== 'object' || Array.isArray(cutoff)) {
        throw new Error('The local service did not return a durable shutdown cutoff record.')
      }
      const row = cutoff as Record<string, unknown>
      if (typeof row.business_id !== 'string' || !UUID_RE.test(row.business_id)
        || typeof row.authority_id !== 'string' || !UUID_RE.test(row.authority_id)
        || typeof row.authority_epoch !== 'number' || !Number.isSafeInteger(row.authority_epoch) || row.authority_epoch < 0
        || typeof row.trigger_id !== 'string' || !UUID_RE.test(row.trigger_id)
        || typeof row.request_id !== 'string' || !UUID_RE.test(row.request_id)
        || typeof row.commit_sequence !== 'number' || !Number.isSafeInteger(row.commit_sequence) || row.commit_sequence < 0
        || !(row.wal_flush_lsn === null || typeof row.wal_flush_lsn === 'string' && /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(row.wal_flush_lsn))
        || typeof row.state !== 'string' || !['pending', 'prepared', 'started', 'unknown', 'acknowledged'].includes(row.state)
        || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) {
        throw new Error('The shutdown cutoff record is malformed.')
      }
      return {
        scope: { business_id: row.business_id, authority_id: row.authority_id, authority_epoch: row.authority_epoch },
        trigger_id: row.trigger_id,
        request_id: row.request_id,
        commit_sequence: row.commit_sequence,
        wal_flush_lsn: row.wal_flush_lsn as string | null,
        state: row.state,
        revision: row.revision
      }
    },
    async enqueueDesktopQuit(): Promise<{ scope: CloudRecoveryScopeV1; trigger_id: string; request_id: string; commit_sequence: number; wal_flush_lsn: string; committed_at: string; state: string; revision: number }> {
      const result = await query<{ cutoff: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_enqueue_desktop_quit() AS cutoff')
      const cutoff = result.rows[0]?.cutoff
      if (!cutoff || typeof cutoff !== 'object' || Array.isArray(cutoff)) {
        throw new Error('The local service did not return a durable desktop-close cutoff record.')
      }
      const row = cutoff as Record<string, unknown>
      if (typeof row.business_id !== 'string' || !UUID_RE.test(row.business_id)
        || typeof row.authority_id !== 'string' || !UUID_RE.test(row.authority_id)
        || typeof row.authority_epoch !== 'number' || !Number.isSafeInteger(row.authority_epoch) || row.authority_epoch < 0
        || typeof row.trigger_id !== 'string' || !UUID_RE.test(row.trigger_id)
        || typeof row.request_id !== 'string' || !UUID_RE.test(row.request_id)
        || typeof row.commit_sequence !== 'number' || !Number.isSafeInteger(row.commit_sequence) || row.commit_sequence < 0
        || typeof row.wal_flush_lsn !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(row.wal_flush_lsn)
        || typeof row.committed_at !== 'string' || !Number.isFinite(Date.parse(row.committed_at))
        || typeof row.state !== 'string' || !['pending', 'prepared', 'started', 'unknown', 'acknowledged'].includes(row.state)
        || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) {
        throw new Error('The desktop-close cutoff record is malformed.')
      }
      return {
        scope: { business_id: row.business_id, authority_id: row.authority_id, authority_epoch: row.authority_epoch },
        trigger_id: row.trigger_id,
        request_id: row.request_id,
        commit_sequence: row.commit_sequence,
        wal_flush_lsn: row.wal_flush_lsn,
        committed_at: new Date(row.committed_at).toISOString(),
        state: row.state,
        revision: row.revision
      }
    },
    async pendingCutoffCount(scope: CloudRecoveryScopeV1): Promise<number> {
      assertScope(scope)
      const result = await query<{ count: unknown }>(pool,
        'SELECT bar_local.service_cloud_recovery_cutoff_count($1::uuid,$2::uuid,$3::bigint) AS count',
        [scope.business_id, scope.authority_id, scope.authority_epoch])
      const count = Number(result.rows[0]?.count)
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('The local cutoff queue returned an invalid pending count.')
      return count
    }
  })
}
