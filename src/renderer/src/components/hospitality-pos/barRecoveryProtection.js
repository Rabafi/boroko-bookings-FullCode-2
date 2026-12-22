// @ts-check
// RS03 truthful protection read model: a pure selector over the EXISTING
// verified reads (adminRecoveryStatus + adminBackups shapes from
// services/bar-local admin.ts / operations/recovery.ts). No new endpoint,
// no second ledger. Each source is a Fact so one failed read never erases
// a good sibling, and a verified-empty inventory stays distinct from a
// failed read. The parent reads are already scope-validated before these
// snapshots reach the panel; this selector only joins and labels them.

/**
 * @typedef {'loading'|'available'|'denied'|'unsupported'|'unavailable'} FactRead
 * @template T
 * @typedef {{read: FactRead, value?: T}} Fact
 * @typedef {{createdAt: string, fileName: string|null}|null} PcSaveValue
 * @typedef {{health: string, lastSuccessfulRunAt: string|null, latestAttemptAt: string|null, latestAttemptResult: string|null}} ScheduleValue
 * @typedef {{base: {id: string, createdAt: string}|null, present: boolean}} PhysicalBaseValue
 * @typedef {{state: string, createdAt: string|null, message: string|null}} IndependentCopyValue
 * @typedef {{completedAt: string, sourceBaseId: string, sourceCreatedAt: string|null, sourceIsLatestBase: boolean}} LastTestValue
 * @typedef {{enabled: boolean|null, lastArchivedAt: string|null, lastFailedAt: string|null, failedCount: number|null}} ArchiveValue
 * @typedef {{status: string|null, lastRecoverableAt: string|null}|null} CloudValue
 * @typedef {{kind: string, label: string, hint: string, target: string}} NextAction
 */

/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : {}
}

/** @param {unknown} value @returns {string|null} */
function isoTimeOrNull(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}

/**
 * Map a parent read state onto a Fact. The current bridge collapses
 * denied/unsupported into 'unavailable'; those states remain reserved for
 * when the service exposes them distinctly (deferred, see RS03 notes).
 * @template T
 * @param {string} state 'loading' | 'verified' | anything else
 * @param {T} value verified-read value (may itself be null for empty)
 * @returns {Fact<T>}
 */
export function factFromReadState(state, value) {
  if (state === 'loading') return { read: 'loading' }
  if (state === 'verified') return { read: 'available', value }
  return { read: 'unavailable' }
}

/** @param {string} a @param {string} b @returns {number} newest first; unparseable dates sort last */
function byCreatedAtDesc(a, b) {
  const at = Date.parse(a)
  const bt = Date.parse(b)
  const aTime = Number.isFinite(at) ? at : -Infinity
  const bTime = Number.isFinite(bt) ? bt : -Infinity
  return bTime - aTime
}

/**
 * Build the protection snapshot + single next action.
 * @param {{
 *   statusState: string, status: unknown,
 *   backupState: string, backup: unknown,
 *   pendingUnresolved?: boolean,
 *   cloud?: {state: string, status?: string|null, lastRecoverableAt?: string|null} | null
 * }} input
 */
export function buildProtectionSnapshot(input) {
  const status = record(input.status)
  const backup = record(input.backup)

  // Windows backup packages (backup-list). Service sorts newest first;
  // the selector still picks by created_at rather than trusting order.
  /** @type {Fact<PcSaveValue>} */
  let pcSave
  if (input.backupState === 'verified' && Array.isArray(backup.packages)) {
    const dated = backup.packages.map((item) => {
      const row = record(item)
      return { createdAt: isoTimeOrNull(row.created_at), fileName: typeof row.file_name === 'string' ? row.file_name : null }
    }).filter((item) => item.createdAt)
      .sort((a, b) => byCreatedAtDesc(/** @type {string} */ (a.createdAt), /** @type {string} */ (b.createdAt)))
    pcSave = { read: 'available', value: dated.length ? dated[0] : null }
  } else {
    pcSave = factFromReadState(input.backupState, null)
  }

  // Schedule + attempt/outcome separation (same verified backup read).
  /** @type {Fact<ScheduleValue>} */
  let schedule
  if (input.backupState === 'verified') {
    const row = record(backup.schedule)
    const logAvailable = row.run_log_status === 'available'
    schedule = {
      read: 'available',
      value: {
        health: typeof row.health === 'string' && row.health ? row.health : 'unknown',
        // A success time is only claimed from an available run log.
        lastSuccessfulRunAt: logAvailable ? isoTimeOrNull(row.last_successful_run_at) : null,
        latestAttemptAt: isoTimeOrNull(row.last_run_at),
        latestAttemptResult: typeof row.last_run_result === 'string' && row.last_run_result ? row.last_run_result : null
      }
    }
  } else {
    schedule = factFromReadState(input.backupState, /** @type {ScheduleValue} */ (null))
  }

  // Physical recovery bases (recovery status). Only bases authenticated for
  // THIS database/cluster/major count as this Bar's latest base; other
  // packages are inventory presence, never coverage for this Bar.
  const currentSystemIdentifier = typeof status.current_system_identifier === 'string' ? status.current_system_identifier : ''
  const currentPostgresMajor = typeof status.current_postgres_major === 'string' ? status.current_postgres_major : ''
  const identityReady = /^\d{1,30}$/.test(currentSystemIdentifier) && currentPostgresMajor.length > 0
  const rawPackages = Array.isArray(status.packages) ? status.packages.map(record) : []
  const matchingBases = identityReady
    ? rawPackages
      .filter((item) => item.authenticated === true
        && item.database_matches_current === true
        && String(item.system_identifier ?? '') === currentSystemIdentifier
        && String(item.postgres_major ?? '') === currentPostgresMajor
        && typeof item.id === 'string' && isoTimeOrNull(item.created_at))
      .sort((a, b) => byCreatedAtDesc(String(a.created_at), String(b.created_at)))
    : []
  const latestBase = matchingBases.length
    ? { id: String(matchingBases[0].id), createdAt: String(matchingBases[0].created_at) }
    : null
  /** @type {Fact<PhysicalBaseValue>} */
  const physicalBase = input.statusState === 'verified'
    ? { read: 'available', value: { base: latestBase, present: rawPackages.length > 0 } }
    : factFromReadState(input.statusState, /** @type {PhysicalBaseValue} */ (null))

  // Isolated restore evidence. The tested source date comes only from the
  // package whose id matches the signed report's base_id; a newer base is
  // never relabelled as the tested one.
  /** @type {Fact<LastTestValue|null>} */
  let lastTest
  if (input.statusState === 'verified') {
    const evidenceStatus = status.restore_evidence_status
    const report = record(status.last_verified_restore)
    const completedAt = isoTimeOrNull(report.completed_at)
    if (evidenceStatus === 'verified' && report.cleanup_complete === true && report.verified === true && typeof report.base_id === 'string' && report.base_id && completedAt) {
      const source = rawPackages.find((item) => item.id === report.base_id && item.authenticated === true)
      const sourceCreatedAt = source ? isoTimeOrNull(source.created_at) : null
      lastTest = {
        read: 'available',
        value: {
          completedAt,
          sourceBaseId: report.base_id,
          sourceCreatedAt,
          sourceIsLatestBase: latestBase !== null && latestBase.id === report.base_id
        }
      }
    } else if (evidenceStatus === 'none') {
      lastTest = { read: 'available', value: null }
    } else {
      // 'unavailable' or a malformed report: test evidence is unknown,
      // which is not the same as "never tested".
      lastTest = { read: 'unavailable' }
    }
  } else {
    lastTest = factFromReadState(input.statusState, null)
  }

  // Signed second-destination copy evidence (own source, own failure).
  /** @type {Fact<IndependentCopyValue>} */
  let independentCopy
  if (input.statusState === 'verified') {
    const row = record(status.recovery_copy)
    const knownStates = ['available', 'incomplete', 'none', 'not_configured', 'unavailable']
    if (typeof row.state === 'string' && knownStates.includes(row.state)) {
      independentCopy = {
        read: 'available',
        value: {
          state: row.state,
          createdAt: isoTimeOrNull(row.created_at),
          message: typeof row.message === 'string' && row.message ? row.message : null
        }
      }
    } else {
      independentCopy = { read: 'unavailable' }
    }
  } else {
    independentCopy = factFromReadState(input.statusState, /** @type {IndependentCopyValue} */ (null))
  }

  // Key readiness: a boolean from the backup read, or a confirmed-present
  // key from the recovery read. null (key unloadable) is unavailable,
  // never silently "configured" or "missing".
  /** @type {Fact<boolean>} */
  let keyReadiness
  if (input.backupState === 'verified' && typeof backup.key_configured === 'boolean') {
    keyReadiness = { read: 'available', value: backup.key_configured }
  } else if (input.statusState === 'verified' && status.key_configured === true) {
    keyReadiness = { read: 'available', value: true }
  } else if (input.backupState === 'loading' || input.statusState === 'loading') {
    keyReadiness = { read: 'loading' }
  } else {
    keyReadiness = { read: 'unavailable' }
  }

  // WAL archive continuity. available:false inside an otherwise verified
  // recovery read degrades only this fact (attempt vs success stay apart).
  /** @type {Fact<ArchiveValue>} */
  let archive
  if (input.statusState === 'verified' && record(status.archive).available === true) {
    const row = record(status.archive)
    archive = {
      read: 'available',
      value: {
        enabled: typeof row.enabled === 'boolean' ? row.enabled : null,
        lastArchivedAt: isoTimeOrNull(row.last_archived_time),
        lastFailedAt: isoTimeOrNull(row.last_failed_time),
        failedCount: Number.isSafeInteger(row.failed_count) ? Number(row.failed_count) : null
      }
    }
  } else if (input.statusState === 'verified') {
    archive = { read: 'unavailable' }
  } else {
    archive = factFromReadState(input.statusState, /** @type {ArchiveValue} */ (null))
  }

  // Cloud Sync row source (panel-owned read; kept separate from local facts).
  /** @type {Fact<CloudValue>} */
  let cloud
  const cloudInput = input.cloud ?? null
  if (!cloudInput) {
    cloud = { read: 'unavailable' }
  } else if (cloudInput.state === 'loading') {
    cloud = { read: 'loading' }
  } else if (cloudInput.state === 'verified') {
    cloud = {
      read: 'available',
      value: {
        status: typeof cloudInput.status === 'string' && cloudInput.status ? cloudInput.status : null,
        lastRecoverableAt: isoTimeOrNull(cloudInput.lastRecoverableAt)
      }
    }
  } else if (cloudInput.state === 'signed_out' || cloudInput.state === 'unconfigured') {
    // Known-empty from verified panel reads: no cloud point is claimed.
    cloud = { read: 'available', value: null }
  } else {
    cloud = { read: 'unavailable' }
  }

  const diskBackupState = input.backupState === 'verified' && record(backup.disk).backup_state === 'critical'
    ? 'critical'
    : null
  const pending = input.pendingUnresolved === true

  const mostRecentAttempt = schedule.read === 'available' && schedule.value && schedule.value.latestAttemptAt
    ? { at: schedule.value.latestAttemptAt, result: schedule.value.latestAttemptResult }
    : null
  const lastGoodSuccessAt = (pcSave.read === 'available' && pcSave.value?.createdAt)
    || (schedule.read === 'available' ? schedule.value?.lastSuccessfulRunAt : null)
    || null

  const snapshot = {
    pcSave,
    schedule,
    physicalBase,
    independentCopy,
    lastTest,
    keyReadiness,
    archive,
    cloud,
    diskBackupState,
    pending,
    mostRecentAttempt,
    lastGoodSuccessAt,
    nextAction: /** @type {NextAction} */ (null)
  }
  snapshot.nextAction = chooseNextAction(snapshot)
  return snapshot
}

/**
 * RS04 primary-action priority (chapter decision table, bounded to the
 * facts the current verified reads can actually prove). Only a genuine
 * unresolved operation or unavailable evidence outranks acting.
 * @param {ReturnType<typeof buildProtectionSnapshot>} facts
 * @returns {NextAction}
 */
function chooseNextAction(facts) {
  if (facts.pending) {
    return {
      kind: 'check_progress',
      label: 'Check recovery progress',
      hint: 'A recovery operation is saved and unresolved. Check its status before starting another; it will not be repeated automatically.',
      target: 'progress'
    }
  }
  const core = [facts.pcSave, facts.physicalBase, facts.lastTest, facts.independentCopy]
  if (core.some((fact) => fact.read === 'loading')) {
    return { kind: 'checking', label: 'Checking your protection…', hint: '', target: 'none' }
  }
  if (core.some((fact) => fact.read !== 'available')) {
    return {
      kind: 'retry_check',
      label: 'Retry local check',
      hint: 'Part of your protection evidence could not be checked. The times that are shown come from reads that did succeed.',
      target: 'refresh'
    }
  }
  const hasBase = facts.physicalBase.value?.base != null
  const scheduleHealth = facts.schedule.read === 'available' && facts.schedule.value ? facts.schedule.value.health : 'unknown'
  if (facts.diskBackupState === 'critical') {
    return {
      kind: 'review_space', label: 'Review backup drive space', target: 'copy',
      hint: 'The backup drive is critically full. Review available space and preserve existing backups on another drive before starting a new save.'
    }
  }
  if (!hasBase || scheduleHealth === 'failed') {
    return {
      kind: 'save_now',
      label: 'Save a backup now',
      hint: !hasBase ? 'No authenticated recovery base for this Bar is confirmed. Save a recovery base on this PC.'
        : 'The latest scheduled backup needs attention. Existing saves remain available while you review a new backup.',
      target: 'save'
    }
  }
  if (scheduleHealth === 'schedule_missing') {
    return {
      kind: 'review_schedule', label: 'Review backup schedule', target: 'history',
      hint: 'A recovery base exists, but the scheduled backup is not configured. Review the recorded attempts and setup before relying on automatic backups.'
    }
  }
  const copyState = facts.independentCopy.value?.state
  if (copyState === 'not_configured') {
    return {
      kind: 'setup_copy',
      label: 'Set up a separate drive',
      hint: 'Saved on this PC. A separate drive is what survives losing this PC.',
      target: 'copy'
    }
  }
  if (copyState === 'unavailable') {
    return {
      kind: 'reconnect_drive',
      label: 'Reconnect the registered drive',
      hint: 'Saved on this PC. The separate copy could not be checked — reconnect the registered drive, then retry.',
      target: 'copy'
    }
  }
  if (copyState === 'incomplete' || copyState === 'none') {
    return {
      kind: 'retry_copy',
      label: 'Retry copy to another drive',
      hint: 'Saved on this PC. Finish the separate copy so a copy survives losing this PC.',
      target: 'copy'
    }
  }
  if (facts.keyReadiness.read === 'available' && facts.keyReadiness.value === false) {
    return {
      kind: 'check_key',
      label: 'Check recovery key',
      hint: 'Local saves exist, but no backup key is configured on this host. An owner-held key copy must be confirmed before relying on these backups.',
      target: 'keys'
    }
  }
  if (hasBase && (facts.lastTest.value == null || !facts.lastTest.value.sourceIsLatestBase)) {
    return {
      kind: 'test_backup',
      label: 'Test the latest recovery base',
      hint: facts.lastTest.value == null
        ? 'No isolated restore test is confirmed yet. Testing uses a temporary database and leaves live trading data unchanged.'
        : 'An older base was tested. Test the latest base in isolation before relying on its recovery coverage.',
      target: 'test'
    }
  }
  if (scheduleHealth === 'stale') {
    return {
      kind: 'review_result',
      label: 'Review last result',
      hint: 'Your protection is in place, but the scheduled check is out of date. Review the last result before relying on it.',
      target: 'history'
    }
  }
  if (facts.cloud.read === 'unavailable') {
    return {
      kind: 'check_cloud',
      label: 'Check Cloud Sync',
      hint: 'Local protection looks complete, but Cloud Sync status could not be checked. Open Cloud Sync to retry.',
      target: 'cloud'
    }
  }
  if (facts.cloud.read === 'available' && (facts.cloud.value == null || facts.cloud.value.status !== 'protected')) {
    return {
      kind: 'connect_cloud',
      label: 'Connect Cloud Sync',
      hint: 'Local protection is complete. Cloud Sync delivers your licence and purchased add-ons to this Bar.',
      target: 'cloud'
    }
  }
  return {
    kind: 'view_history',
    label: 'View history',
    hint: '',
    target: 'history'
  }
}
