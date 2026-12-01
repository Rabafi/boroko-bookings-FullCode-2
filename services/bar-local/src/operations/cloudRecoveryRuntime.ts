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
  readonly status: 'not_configured'
  readonly automatic_backup: 'not_configured'
  readonly scheduler_started: false
  readonly missing_primitives: readonly string[]
  readonly reason: string
}

export interface CloudRecoveryRuntimeProvider {
  getStatus(): CloudRecoveryAutomaticUploadStatus
}

const automaticUploadStatus: CloudRecoveryAutomaticUploadStatus = Object.freeze({
  status: 'not_configured',
  automatic_backup: 'not_configured',
  scheduler_started: false,
  missing_primitives: Object.freeze([
    'machine_protected_per_bar_authority_signer',
    'serialized_physical_base_wal_and_complete_external_artifact_collector',
    'signed_per_device_till_journal_and_pending_operation_inventory',
    'protected_server_recovery_auth_session_and_refresh',
    'durable_cloud_recovery_schedule_and_due_state'
  ]),
  reason: 'Automatic cloud recovery is disabled until the local service has a machine-protected per-Bar signer, complete recovery artifact inventories, a protected recovery Auth session, and durable recovery-specific schedule state.'
} as CloudRecoveryAutomaticUploadStatus)

/** A status-only provider: it cannot start background work or access secrets. */
export function createCloudRecoveryRuntimeProvider(): CloudRecoveryRuntimeProvider {
  return Object.freeze({
    getStatus: () => automaticUploadStatus
  })
}
