import { createCloudRecoveryScheduler } from './cloudRecoveryScheduler.js'
import type {
  CloudRecoverySchedulerDependenciesV1,
  CloudRecoverySchedulerStatusV1
} from './cloudRecoveryScheduler.js'

/**
 * Automatic cloud recovery is deliberately unavailable until the local
 * service has independently provisioned every server-owned input. The manual
 * owner-triggered path remains separate and continues to require its
 * request-scoped recovery Auth JWT.
 *
 * Do not reuse cloud-sync's 15-minute/daily schedule or signing material here:
 * it protects operational event projection, not encrypted recovery packages.
 */
export interface CloudRecoveryAutomaticUploadStatus {
  readonly status: CloudRecoverySchedulerStatusV1['status']
  readonly automatic_backup: CloudRecoverySchedulerStatusV1['automatic_backup']
  readonly scheduler_started: boolean
  /** Local-service prerequisites that now exist; these are not cloud proof. */
  readonly available_local_primitives: readonly string[]
  readonly missing_primitives: readonly string[]
  readonly reason: string
  readonly next_due_at?: string | null
  readonly last_recoverable_at?: string | null
  readonly last_error?: string | null
}

export interface CloudRecoveryRuntimeProvider {
  getStatus(): CloudRecoveryAutomaticUploadStatus
  start(): Promise<CloudRecoveryAutomaticUploadStatus>
  runDueNow(): Promise<CloudRecoveryAutomaticUploadStatus>
  stop(options?: { readonly waitForCurrentRun?: boolean }): Promise<void>
}

const automaticUploadStatus: CloudRecoveryAutomaticUploadStatus = Object.freeze({
  status: 'not_configured',
  automatic_backup: 'not_configured',
  scheduler_started: false,
  available_local_primitives: Object.freeze([
    'paired_till_signed_encrypted_journal_checkpoint_and_local_acknowledgement',
    'electron_owner_recovery_account_session_protected_at_rest',
    'service_owner_refresh_session_encrypted_and_scope_bound',
    'durable_scope_compare_and_swap_schedule_store_source_contract'
  ]),
  missing_primitives: Object.freeze([
    'trusted_private_recovery_receiver_origin_and_public_client_key',
    'machine_protected_per_bar_authority_signer',
    'production_scheduler_dependencies_not_injected',
    'complete_physical_base_wal_and_external_record_destination_collector',
    'fresh_evidence_from_every_registered_till_and_exact_pending_operation_reconciliation'
  ]),
  reason: 'The local Bar has encrypted scope-bound owner-session storage, signed till-checkpoint intake, a durable schedule store, a committed-close/shutdown cutoff outbox, a deployed private receiver, and service-owned authority scope, exclusive-primary lease and readiness providers. Automatic upload stays disabled until a protected per-Bar authority signer with a root-issued certificate is installed, fresh till coverage is attested, the complete external-record collector is available, and trusted bootstrap requests scheduling. Local trading and offline recovery are independent.'
} as CloudRecoveryAutomaticUploadStatus)

/**
 * The default provider remains inert. A scheduler can only be constructed by
 * trusted service bootstrap with a durable scope-CAS store and protected
 * providers; renderer/HTTP input is not accepted here.
 */
export function createCloudRecoveryRuntimeProvider(
  dependencies?: CloudRecoverySchedulerDependenciesV1
): CloudRecoveryRuntimeProvider {
  const scheduler = dependencies ? createCloudRecoveryScheduler(dependencies) : null
  const projectStatus = (next?: CloudRecoverySchedulerStatusV1): CloudRecoveryAutomaticUploadStatus => {
    if (!next) return automaticUploadStatus
    return Object.freeze({
      status: next.status,
      automatic_backup: next.automatic_backup,
      scheduler_started: next.scheduler_started,
      available_local_primitives: automaticUploadStatus.available_local_primitives,
      missing_primitives: next.missing_primitives,
      reason: next.reason,
      next_due_at: next.next_due_at,
      last_recoverable_at: next.last_recoverable_at,
      last_error: next.last_error
    })
  }
  return Object.freeze({
    getStatus: () => projectStatus(scheduler?.getStatus()),
    start: async () => scheduler ? projectStatus(await scheduler.start()) : automaticUploadStatus,
    runDueNow: async () => scheduler ? projectStatus(await scheduler.runDueNow()) : automaticUploadStatus,
    stop: async (options: { readonly waitForCurrentRun?: boolean } = {}) => { await scheduler?.stop(options) }
  })
}
