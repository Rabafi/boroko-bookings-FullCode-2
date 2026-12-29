import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdtemp, open, readFile, readdir, rm, stat, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BAR_LOCAL_ERROR_CODES, BarLocalError, CONTRACT_VERSION, canonicalJson, enumeration, string, uuid } from '@tsa-bonno/bar-contracts'
import type { BarLocalErrorCode } from '@tsa-bonno/bar-contracts'
import type { Pool } from './pg.js'
import type { BackupSettings, ServiceConfig } from './config.js'
import { approvedCloudSyncReceiverUrl, matchesApprovedCloudSyncReceiver } from './cloudSyncReceiver.js'
import { callFunction } from './db.js'
import { readJson as readHttpJson, sendJson, isLoopbackRequest } from './http.js'
import {
  BackupToolError,
  createEncryptedBackup,
  createPgDumpSpec,
  decryptFile,
  hashFile,
  loadEncryptionKey,
  readBackupManifest,
  verifyBackupPackage
} from './operations/backup.js'
import type { BackupManifest, BackupReport } from './operations/backup.js'
import { checkDiskVolumes } from './operations/diskSpace.js'
import { runRestoreDrill } from './operations/restoreDrill.js'
import { checkRecoveryKeys, exportRecoveryKeys, recoveryStatus } from './operations/recovery.js'
import { RecoveryKeyCheckError } from './operations/recoveryKeyCheck.js'
import { recoveryJobStatus, startRecoveryJob } from './operations/recoveryJobs.js'
import { setRecoveryCopyDestination } from './operations/recoveryDestination.js'
import { createSupportSnapshot, getLatestSupportSnapshot } from './operations/supportSnapshot.js'
import {
  applyUpdatePackage,
  describeUpdateTrust,
  listUpdateInbox,
  readLastUpdateFailure,
  readLastUpdateReport,
  readStagedUpdate,
  stageUpdatePackage
} from './operations/updateService.js'
import { UpdateValidationError } from './operations/updates.js'
import { buildNetworkStatus } from './operations/network.js'
import type { FailoverController } from './operations/failover.js'
import type { CloudRecoveryRuntimeProvider } from './operations/cloudRecoveryRuntime.js'
import type { DurableCloudRecoveryScheduleStoreV1 } from './operations/cloudRecoveryScheduler.js'
import {
  forcePromote,
  inspectReplication,
  ReplicationError,
  setDurability,
  switchover
} from './operations/replication.js'
import { verifyOwnerPassword } from './password.js'
import type {
  ReplicationDependencies,
  SqlQuery,
  SwitchoverReport
} from './operations/replication.js'
import type { CloudSyncController, CloudSyncStatus } from './operations/cloudSync.js'
import {
  readCloudRecoveryStatus,
  requestRecoveryAction,
  requestCloudRecoveryOwnerBinding,
  requestCloudRecoveryStatus,
  validateCloudRecoveryRestorePackage,
  validateCloudRecoveryRestorePointList
} from './operations/cloudRecovery.js'
import type { CloudRecoveryCutoffV1, CloudRecoveryOwnerChallengeV1, CloudRecoveryScopeV1 } from './operations/cloudRecovery.js'
import type { CloudRecoveryServiceSessionProviderV1 } from './operations/cloudRecoveryServiceSession.js'
import { CloudSyncLicenceError, cloudSyncLicenceRequestDigest, createCloudSyncLicenceWorker } from './operations/cloudSyncLicenceWorker.js'
import type { CloudSyncLicenceService } from './operations/cloudSyncLicenceService.js'
import type { CheckpointSessionProvider } from './operations/cloudRecoveryCheckpointSession.js'
import { downloadCloudRecoveryPackage, uploadCloudRecoveryPackage } from './operations/cloudRecoveryTransfer.js'
import type { CloudRecoveryPackageBuildResultV1 } from './operations/cloudRecoveryTransfer.js'
import {
  activateEntitlementGrant,
  describeEntitlementTrust,
  ENTITLEMENT_FEATURES,
  readEntitlementState
} from './operations/entitlementGrants.js'

export interface AdminLogger {
  info?(context: Record<string, unknown>): void
  error?(context: Record<string, unknown>): void
}

export interface AdminRequestContext {
  config: ServiceConfig
  pool: Pool
  logger?: AdminLogger | null
}

export interface AdminSession {
  /** SHA-256 of the caller's session token, used by session-scoped SQL functions. */
  tokenHash: string
  deviceId: string
  context: {
    business_id: string
    outlet_id: string
    staff_id: string
    role: string
    capabilities: readonly string[]
  }
}

export interface CloudRecoveryAuthoritySignerProvider {
  forScope(scope: CloudRecoveryScopeV1): Promise<{
    readonly certificate: unknown
    signChallenge(challenge: CloudRecoveryOwnerChallengeV1): Promise<string>
    signManifest(manifest: CloudRecoveryPackageBuildResultV1['manifest']): Promise<string>
  } | null>
}

/**
 * Protected local artifact collector. It must serialize capture with backup
 * and WAL rotation, return the same immutable package for a repeated
 * request_id, and fail closed if any recovery domain is missing, stale or
 * unknown. This dependency is not created from renderer input, environment
 * secrets, or a hosted service role.
 */
export interface CloudRecoveryPackageProvider {
  prepare(input: {
    scope: CloudRecoveryScopeV1
    requestId: string
    /** A close-triggered package must prove this exact committed cutoff. */
    cutoff?: CloudRecoveryCutoffV1
    packageRoot: string
    signManifest: (manifest: CloudRecoveryPackageBuildResultV1['manifest']) => Promise<string>
  }): Promise<CloudRecoveryPackageBuildResultV1 | null>
}

export type AdminAuthenticate = (ctx: AdminRequestContext, req: IncomingMessage) => Promise<AdminSession>

export interface AdminHandlerOptions {
  query?: SqlQuery
  replicationDependencies?: ReplicationDependencies
  now?: () => Date
  cloudSync?: CloudSyncController | null
  cloudRecoveryAuthority?: CloudRecoveryAuthoritySignerProvider | null
  cloudRecoveryPackages?: CloudRecoveryPackageProvider | null
  cloudRecoverySessions?: CloudRecoveryServiceSessionProviderV1 | null
  /** Trusted composition only. Absent by default and never supplied by HTTP. */
  cloudSyncLicence?: CloudSyncLicenceService | null
  /** Owner-enabled checkpoint session for unattended collection; never renderer-supplied. */
  cloudRecoveryCheckpointSessions?: CheckpointSessionProvider | null
  /** Read-only status from the local scheduler; no renderer can construct or replace it. */
  cloudRecoveryRuntime?: CloudRecoveryRuntimeProvider | null
  cloudRecoveryCutoffs?: DurableCloudRecoveryScheduleStoreV1 | null
  failover?: FailoverController | null
  assertWriteAuthority?: (() => void) | null
  /** Restart the service after a successful update apply, once the HTTP response has flushed. */
  requestRestart?: (() => void) | null
}

export interface AdminHandler {
  (ctx: AdminRequestContext, req: IncomingMessage, res: ServerResponse, correlationId: string, url: URL): Promise<boolean>
}

interface BackupPackageSummary {
  file_name: string
  manifest_name: string
  created_at: string
  label: string | null
  bytes: number
  sha256: string
  plaintext_sha256: string
  source: BackupManifest['source']
  encryption: BackupManifest['encryption']
}

const ADMIN_STARTED_AT = Date.now()
const ADMIN_CAPABILITY = 'settings.manage'
const BACKUP_CAPABILITY = 'backup.manage'
const LSN_PATTERN = /^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i

function lsnAtLeast(value: string, minimum: string): boolean {
  if (!LSN_PATTERN.test(value) || !LSN_PATTERN.test(minimum)) return false
  const parse = (lsn: string): bigint => {
    const [high, low] = lsn.split('/')
    return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`)
  }
  return parse(value) >= parse(minimum)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function allowOnlyKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) {
      throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `The request body field "${key}" is not accepted.`, { httpStatus: 400 })
    }
  }
}

function stringField(body: Record<string, unknown>, name: string, options: { min?: number; max?: number; optional?: boolean } = {}): string | null {
  const value = body[name]
  if (value === undefined || value === null) {
    if (options.optional) return null
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `${name} is required.`)
  }
  if (typeof value !== 'string') {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `${name} must be a string.`)
  }
  const trimmed = value.trim()
  const min = options.min ?? 1
  const max = options.max ?? 200
  if (trimmed.length < min || trimmed.length > max) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `${name} must be between ${min} and ${max} characters.`)
  }
  return trimmed
}

function requireCapability(auth: AdminSession, capability: string): void {
  if (!auth.context.capabilities.includes(capability)) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, `The ${capability} capability is required for this administration action.`, {
      httpStatus: 403,
      details: { required_capability: capability }
    })
  }
}

function requireLoopback(req: IncomingMessage): void {
  if (!isLoopbackRequest(req)) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'This administration action is only available from the local machine.', {
      httpStatus: 403
    })
  }
}

function backupErrorStatus(code: string): number {
  if (code === 'BACKUP_FILE_MISSING' || code === 'BACKUP_MANIFEST_MISSING') return 404
  if (code === 'RESTORE_DRILL_IN_PROGRESS') return 409
  if (code === 'UPDATE_CHECKPOINT_AUTHORITY_UNAVAILABLE') return 503
  if (code.startsWith('UPDATE_CHECKPOINT_')) return 409
  if (code === 'RESTORE_AUTHORIZATION_REQUIRED' || code === 'RESTORE_AUTHORIZATION_MISMATCH') return 400
  if (code.includes('VERIFY') || code.includes('TAMPER') || code.includes('SHA') || code.includes('DECRYPT')) return 409
  if (code.includes('INVALID') || code.includes('UNSAFE')) return 400
  if (code.includes('UNAVAILABLE') || code.includes('DISK')) return 503
  return 500
}

function backupKeyAvailable(config: ServiceConfig): boolean {
  try {
    const key = loadEncryptionKey({ keyFile: config.backup.keyFile, env: process.env })
    key.material.fill(0)
    return true
  } catch { return false }
}

function updateErrorStatus(code: string): number {
  if (code === 'UPDATE_PACKAGE_MISSING') return 404
  if (code === 'UPDATE_BUSY' || code === 'UPDATE_NOT_STAGED' || code === 'UPDATE_CHECKPOINT_REQUIRED'
    || code === 'UPDATE_CHECKPOINT_MISSING' || code === 'UPDATE_CHECKPOINT_RESTORE_REQUIRED' || code === 'UPDATE_APPLY_FAILED'
    || code === 'UPDATE_ROLLBACK_FAILED' || code === 'UPDATE_UNRESOLVED_WORK') return 409
  if (code === 'UPDATE_APPLY_DISABLED' || code === 'UPDATE_SIGNING_UNAVAILABLE'
    || code === 'UPDATE_PREFLIGHT_UNAVAILABLE' || code === 'UPDATE_SCHEMA_UNKNOWN') return 503
  if (code === 'UPDATE_DISK_SPACE_INSUFFICIENT') return 507
  if (code.includes('INCOMPATIBLE') || code.includes('DOWNGRADE') || code.includes('NOT_NEWER')) return 409
  if (code.includes('SIGNATURE') || code.includes('MANIFEST') || code.includes('ARTIFACT')
    || code.includes('PACKAGE') || code.includes('TARGET') || code.includes('VERSION')
    || code.includes('STAGING') || code.includes('INSTALL') || code.includes('CHECKPOINT')) return 400
  return 500
}

function replicationErrorStatus(code: string): number {
  if (code === 'COORDINATOR_UNVERIFIED') return 409
  if (code === 'REPLICATION_CONFIRMATION_REQUIRED' || code === 'REPLICATION_DATA_DIR_NOT_EMPTY') return 400
  if (code === 'REPLICATION_PRIMARY_HOST_REFUSED' || code === 'REPLICATION_IDENTIFIER_INVALID') return 400
  if (code === 'REPLICATION_CONFIG_MISSING' || code === 'REPLICATION_CONNECT_FAILED') return 503
  if (code === 'REPLICATION_CATCHUP_TIMEOUT' || code === 'REPLICATION_STREAMING_TIMEOUT') return 504
  if (code === 'REPLICATION_FENCE_FAILED' || code === 'REPLICATION_PROMOTION_FAILED') return 500
  return 409
}

function asBarLocalError(error: unknown): BarLocalError {
  if (error instanceof BarLocalError) return error
  if (error instanceof ReplicationError) {
    return new BarLocalError(error.code as unknown as BarLocalErrorCode, error.message, {
      httpStatus: replicationErrorStatus(error.code),
      details: error.details,
      cause: error
    })
  }
  if (error instanceof BackupToolError) {
    return new BarLocalError(error.code as unknown as BarLocalErrorCode, error.message, {
      httpStatus: backupErrorStatus(error.code),
      cause: error
    })
  }
  if (error instanceof UpdateValidationError) {
    return new BarLocalError(error.code as unknown as BarLocalErrorCode, error.message, {
      httpStatus: updateErrorStatus(error.code),
      details: { update_error_code: error.code },
      cause: error
    })
  }
  return new BarLocalError(BAR_LOCAL_ERROR_CODES.INTERNAL_ERROR, 'The local Bar administration action could not be completed.', { cause: error })
}

function sendAdminError(res: ServerResponse, error: unknown, correlationId: string): void {
  const normalized = asBarLocalError(error)
  sendJson(res, normalized.httpStatus, normalized.toResponse(correlationId) as unknown as Record<string, unknown>, correlationId)
}

function postgresTargetFromUrl(value: string): { host: string; port: number; database: string; user: string; password: string | null } {
  const parsed = new URL(value)
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: parsed.port === '' ? 5432 : Number(parsed.port),
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
    user: decodeURIComponent(parsed.username),
    password: parsed.password ? decodeURIComponent(parsed.password) : null
  }
}

function numericSchemaVersion(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d+)/.exec(value)
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : null
}

async function queryOne(query: SqlQuery | null, sql: string, params?: readonly unknown[]): Promise<Record<string, unknown> | null> {
  if (!query) {
    throw new BarLocalError('ADMIN_DATABASE_UNAVAILABLE' as BarLocalErrorCode, 'The local Bar database status could not be checked.', { httpStatus: 503 })
  }
  try {
    return (await query(sql, params)).rows[0] ?? null
  } catch (error) {
    throw new BarLocalError('ADMIN_DATABASE_UNAVAILABLE' as BarLocalErrorCode, 'The local Bar database status could not be checked. Retry after the service is healthy.', {
      httpStatus: 503,
      cause: error
    })
  }
}

interface UpdateSchemaState {
  readonly schemaMigration: string | null
  readonly schemaVersion: number | null
}

async function readUpdateSchemaState(ctx: AdminRequestContext): Promise<UpdateSchemaState> {
  const metadataRow = await queryOne(
    (sql, params) => ctx.pool.query(sql, params ? [...params] : undefined).then((result) => ({ rows: result.rows as Record<string, unknown>[] })),
    'SELECT bar_local.service_admin_status() AS result'
  )
  const metadata = isRecord(metadataRow?.result) ? metadataRow.result : null
  const schemaMigration = typeof metadata?.schema_migration === 'string' ? metadata.schema_migration : null
  return { schemaMigration, schemaVersion: numericSchemaVersion(schemaMigration) }
}

/**
 * An update may only replace service files while the live authority has no
 * half-finished financial command. A crashed `executing` row can hide a receipt
 * that never committed, so the update fails closed and points the operator at
 * reconciliation instead of promoting code over uncertain work.
 */
async function assertNoUnresolvedUpdateWork(ctx: AdminRequestContext): Promise<void> {
  if (ctx.config.failover.role === 'standby') {
    throw new BarLocalError(
      'UPDATE_AUTHORITY_REQUIRED' as BarLocalErrorCode,
      'This host is configured as a standby. Apply the update on the active authority host instead.',
      { httpStatus: 409, details: { failover_role: ctx.config.failover.role } }
    )
  }
  let unresolved: number
  try {
    const result = await ctx.pool.query(
      `SELECT count(*)::int AS unresolved
         FROM bar_local.operations
        WHERE status = 'executing'`
    )
    unresolved = Number(isRecord(result.rows[0]) ? result.rows[0].unresolved : NaN)
  } catch (error) {
    throw new BarLocalError(
      'UPDATE_PREFLIGHT_UNAVAILABLE' as BarLocalErrorCode,
      'Unresolved local financial work could not be checked, so the update was refused. Confirm the local database is reachable and retry.',
      { httpStatus: 503, cause: error }
    )
  }
  if (!Number.isFinite(unresolved)) {
    throw new BarLocalError(
      'UPDATE_PREFLIGHT_UNAVAILABLE' as BarLocalErrorCode,
      'The local authority returned an unreadable unresolved-work count, so the update was refused.',
      { httpStatus: 503 }
    )
  }
  if (unresolved > 0) {
    throw new BarLocalError(
      'UPDATE_UNRESOLVED_WORK' as BarLocalErrorCode,
      `${unresolved} local financial operation(s) are still marked as executing. Reconcile or retry them in the till, confirm their final state, then stage and apply the update again.`,
      { httpStatus: 409, details: { unresolved_operations: unresolved } }
    )
  }
}

async function listBackupPackages(settings: BackupSettings): Promise<BackupPackageSummary[]> {
  let names: string[]
  try {
    names = await readdir(settings.dir)
  } catch (error) {
    throw new BackupToolError('BACKUP_DIRECTORY_UNAVAILABLE', `The backup destination could not be read: ${error instanceof Error ? error.message : 'unknown filesystem error'}`)
  }
  const packages: BackupPackageSummary[] = []
  for (const manifestName of names.filter((name) => name.endsWith('.manifest.json'))) {
    const manifestPath = path.join(settings.dir, manifestName)
    try {
      const manifest = await readBackupManifest(manifestPath)
      const backupPath = path.join(settings.dir, manifest.file.name)
      const info = await stat(backupPath)
      if (!info.isFile()) continue
      packages.push({
        file_name: manifest.file.name,
        manifest_name: manifestName,
        created_at: manifest.created_at,
        label: manifest.label,
        bytes: manifest.file.bytes,
        sha256: manifest.file.sha256,
        plaintext_sha256: manifest.file.plaintext_sha256,
        source: manifest.source,
        encryption: manifest.encryption
      })
    } catch (error) {
      throw new BackupToolError('BACKUP_MANIFEST_INVALID', `A backup manifest could not be checked (${manifestName}): ${error instanceof Error ? error.message : 'unknown error'}`)
    }
  }
  return packages.sort((left, right) => right.created_at.localeCompare(left.created_at))
}

const BACKUP_TASK_STATE_FORMAT = 'bar-local-backup-task-v1'
const BACKUP_HEALTH_LOG_TAIL_BYTES = 256 * 1024

interface BackupScheduleHealth {
  readonly schedule_installed: boolean
  readonly schedule_state: 'ready' | 'not_installed' | 'unreadable' | 'disabled' | 'unknown'
  readonly schedule_message: string
  readonly task_name: string | null
  readonly registered_at: string | null
  readonly hourly_every_hours: number | null
  readonly daily_at: string | null
  readonly log_path: string | null
  readonly last_run_at: string | null
  readonly last_run_result: 'ok' | 'failed' | 'interrupted' | 'unknown'
  readonly last_run_message: string | null
  readonly last_successful_run_at: string | null
  readonly run_log_status: 'available' | 'unavailable' | 'not_configured'
  readonly latest_backup_at: string | null
  readonly latest_backup_age_hours: number | null
  readonly stale_after_hours: number | null
  readonly health: 'healthy' | 'stale' | 'never' | 'failed' | 'schedule_missing' | 'destination_unavailable'
  readonly pitr_available: false
  readonly warning: string
}

async function readSmallJsonFile(filePath: string, maxBytes = 64 * 1024): Promise<unknown> {
  const handle = await open(filePath, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) throw new Error('Unexpected file size or type')
    const buffer = Buffer.alloc(info.size)
    await handle.read(buffer, 0, info.size, 0)
    return JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
  } finally {
    await handle.close().catch(() => {})
  }
}

async function readLogTail(filePath: string, maxBytes: number): Promise<string> {
  const handle = await open(filePath, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) return ''
    const length = Math.min(info.size, maxBytes)
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, info.size - length)
    return buffer.toString('utf8')
  } finally {
    await handle.close().catch(() => {})
  }
}

function backupLogHealth(text: string): { last_run_at: string | null; last_run_result: BackupScheduleHealth['last_run_result']; last_run_message: string | null; last_successful_run_at: string | null } {
  const lines = text.split(/\r?\n/).filter(Boolean)
  let lastRun: { last_run_at: string; last_run_result: BackupScheduleHealth['last_run_result']; last_run_message: string } | null = null
  let lastSuccessfulRunAt: string | null = null
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\s+(.*)$/.exec(lines[index])
    if (!match || !Number.isFinite(Date.parse(match[1]))) continue
    const message = match[2].trim()
    if (!lastSuccessfulRunAt && /^backup complete$/i.test(message)) lastSuccessfulRunAt = match[1]
    if (!lastRun && /^backup complete$/i.test(message)) lastRun = { last_run_at: match[1], last_run_result: 'ok', last_run_message: 'The most recent scheduled run completed.' }
    else if (!lastRun && /^backup failed:/i.test(message)) lastRun = { last_run_at: match[1], last_run_result: 'failed', last_run_message: message.slice(0, 500) }
    else if (!lastRun && /^backup starting$/i.test(message)) lastRun = { last_run_at: match[1], last_run_result: 'interrupted', last_run_message: 'The most recent scheduled run started but did not log an outcome. Check the backup log and destination before relying on it.' }
    if (lastRun && lastSuccessfulRunAt) break
  }
  return { ...(lastRun ?? { last_run_at: null, last_run_result: 'unknown' as const, last_run_message: null }), last_successful_run_at: lastSuccessfulRunAt }
}

async function buildBackupScheduleHealth(settings: BackupSettings, latest: BackupPackageSummary | null, now: Date): Promise<BackupScheduleHealth> {
  const base = {
    pitr_available: false as const,
    warning: 'Scheduled backups are encrypted full local snapshots. They are not WAL archiving or point-in-time recovery, and a backup on this PC is not an off-site copy. Keep a verified copy on independent media.'
  }
  let marker: Record<string, unknown> | null = null
  let markerError: string | null = null
  if (!settings.taskStateFile) {
    markerError = 'The backup task state marker is not configured, so this service cannot confirm that scheduled backups are installed.'
  } else {
    try {
      const parsed = await readSmallJsonFile(settings.taskStateFile)
      if (isRecord(parsed) && parsed.format === BACKUP_TASK_STATE_FORMAT) marker = parsed
      else markerError = 'The backup task state marker is present but does not use the supported format.'
    } catch (error) {
      markerError = error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
        ? 'No scheduled backup task is registered on this PC.'
        : 'The backup task state marker could not be read; treat scheduled backups as unconfirmed.'
    }
  }

  const taskName = marker && typeof marker.task_name === 'string' ? marker.task_name.slice(0, 120) : null
  const registeredAt = marker && typeof marker.registered_at === 'string' && !Number.isNaN(Date.parse(marker.registered_at))
    ? new Date(marker.registered_at).toISOString()
    : null
  const hourly = marker && Number.isInteger(marker.hourly_every_hours) && Number(marker.hourly_every_hours) > 0 && Number(marker.hourly_every_hours) <= 24
    ? Number(marker.hourly_every_hours)
    : null
  const dailyAt = marker && typeof marker.daily_at === 'string' && /^([01]\d|2[0-3]):[0-5][0-9]$/.test(marker.daily_at) ? marker.daily_at : null
  const logDir = marker && typeof marker.log_dir === 'string' ? marker.log_dir : (settings.logDir ?? null)
  const logPath = logDir ? path.join(logDir, 'backup.log') : null
  let log = { last_run_at: null as string | null, last_run_result: 'unknown' as BackupScheduleHealth['last_run_result'], last_run_message: null as string | null, last_successful_run_at: null as string | null }
  let runLogStatus: BackupScheduleHealth['run_log_status'] = logPath ? 'unavailable' : 'not_configured'
  if (logPath) {
    try {
      log = backupLogHealth(await readLogTail(logPath, BACKUP_HEALTH_LOG_TAIL_BYTES))
      runLogStatus = 'available'
    } catch {
      // A missing log is normal before the first run and must be shown as unknown.
    }
  }

  const installed = marker !== null
  const scheduleState: BackupScheduleHealth['schedule_state'] = installed
    ? (typeof marker?.task_state === 'string' && /disabled/i.test(marker.task_state) ? 'disabled' : 'ready')
    : (markerError && /not configured|No scheduled/.test(markerError) ? 'not_installed' : 'unknown')
  const scheduleMessage = installed
    ? `Scheduled task ${taskName ?? 'BarLocalBackup'} is registered. Last run: ${log.last_run_result}.`
    : markerError ?? 'Scheduled backups are not installed.'

  const latestAt = latest ? new Date(latest.created_at) : null
  const latestValid = latestAt && !Number.isNaN(latestAt.getTime()) ? latestAt : null
  const ageHours = latestValid ? Math.max(0, (now.getTime() - latestValid.getTime()) / 3_600_000) : null
  const staleAfterHours = hourly ? Math.max(6, hourly * 3) : 26

  let health: BackupScheduleHealth['health']
  if (!installed) health = 'schedule_missing'
  else if (scheduleState === 'disabled') health = 'failed'
  else if (log.last_run_result === 'failed') health = latestValid && log.last_run_at && latestValid.getTime() > Date.parse(log.last_run_at) ? 'healthy' : 'failed'
  else if (!latestValid) health = 'never'
  else if (ageHours !== null && ageHours > staleAfterHours) health = 'stale'
  else health = 'healthy'

  return {
    ...base,
    schedule_installed: installed,
    schedule_state: scheduleState,
    schedule_message: scheduleMessage,
    task_name: taskName,
    registered_at: registeredAt,
    hourly_every_hours: hourly,
    daily_at: dailyAt,
    log_path: logPath,
    last_run_at: log.last_run_at,
    last_run_result: log.last_run_result,
    last_run_message: log.last_run_message,
    last_successful_run_at: log.last_successful_run_at,
    run_log_status: runLogStatus,
    latest_backup_at: latest?.created_at ?? null,
    latest_backup_age_hours: ageHours === null ? null : Number(ageHours.toFixed(2)),
    stale_after_hours: staleAfterHours,
    health,
    pitr_available: false,
    warning: base.warning
  }
}


export async function buildAdminStatus(
  config: ServiceConfig,
  options: { query?: SqlQuery | null; now?: Date; uptimeSeconds?: number; failover?: Record<string, unknown> | null } = {}
): Promise<Record<string, unknown>> {
  const now = options.now ?? new Date()
  const query = options.query ?? null
  const databaseRow = await queryOne(query, 'SELECT 1 AS reachable')
  const reachable = databaseRow !== null
  const replication = await inspectReplication(query ? { query } : null, config.replication, { query: query ?? undefined, now: () => now })
  const failover = options.failover ?? null
  const failoverAutomatic = isRecord(failover) && isRecord(failover.automatic_failover) ? failover.automatic_failover : null
  const failoverLease = isRecord(failover) && isRecord(failover.lease) ? failover.lease : null
  const failoverEvidence = failoverAutomatic?.verified === true
    ? {
        verified: true,
        evidenceRef: `witness:${typeof failover?.cluster_id === 'string' ? failover.cluster_id : 'unknown'}@epoch:${typeof failoverLease?.epoch === 'number' ? failoverLease.epoch : 'unknown'}`
      }
    : null
  const network = await buildNetworkStatus({
    role: config.networkRole,
    bindHost: config.http.host,
    port: config.http.port,
    tlsCertFile: config.http.tls?.certFile ?? null,
    database: { reachable, name: config.db.database },
    evidence: failoverEvidence ? { automaticFailover: failoverEvidence } : null,
    now
  })
  const metadataRow = await queryOne(query, 'SELECT bar_local.service_admin_status() AS result')
  const metadata = isRecord(metadataRow?.result) ? metadataRow.result : null
  const metadataDevices = isRecord(metadata?.devices) ? metadata.devices : null
  const schemaMigration = typeof metadata?.schema_migration === 'string' ? metadata.schema_migration : null
  let packages: BackupPackageSummary[] = []
  let backupDestinationStatus: 'available' | 'unavailable' = 'available'
  let backupDestinationError: string | null = null
  try {
    packages = await listBackupPackages(config.backup)
  } catch (error) {
    backupDestinationStatus = 'unavailable'
    backupDestinationError = error instanceof BackupToolError ? error.code : 'BACKUP_DIRECTORY_UNAVAILABLE'
  }
  const latest = packages[0] ?? null
  let copyDestinationStatus: 'not_configured' | 'available' | 'unavailable' = config.backup.copyToDir ? 'available' : 'not_configured'
  let copyDestinationError: string | null = null
  let copyPackages: BackupPackageSummary[] = []
  if (config.backup.copyToDir) {
    try {
      copyPackages = await listBackupPackages({ ...config.backup, dir: config.backup.copyToDir })
    } catch (error) {
      copyDestinationStatus = 'unavailable'
      copyDestinationError = error instanceof BackupToolError ? error.code : 'BACKUP_COPY_DESTINATION_UNAVAILABLE'
    }
  }
  const backupSchedule = await buildBackupScheduleHealth(config.backup, latest, now)

  return {
    ok: true,
    status: {
      service: {
        version: config.service.version,
        uptime_seconds: options.uptimeSeconds ?? Math.max(0, Math.floor((Date.now() - ADMIN_STARTED_AT) / 1000))
      },
      network,
      replication: withFailoverEvidence(replication, failover),
      failover,
      backup: {
        configured: Boolean(config.backup.databaseUrl && config.backup.keyConfigured),
        destination: config.backup.dir,
        destination_status: backupDestinationStatus,
        destination_error: backupDestinationError,
        copy_destination: config.backup.copyToDir,
        copy_destination_status: copyDestinationStatus,
        copy_destination_error: copyDestinationError,
        copy_latest: copyPackages[0] ?? null,
        key_configured: config.backup.keyConfigured,
        latest,
        retention: config.backup.retention,
        schedule_installed: backupSchedule.schedule_installed,
        schedule: backupSchedule
      },
      update: {
        service_version: config.service.version,
        schema_version: numericSchemaVersion(schemaMigration),
        schema_migration: schemaMigration,
        contract_version: CONTRACT_VERSION
      },
      devices: {
        count: typeof metadataDevices?.count === 'number' ? metadataDevices.count : 0,
        active: typeof metadataDevices?.active === 'number' ? metadataDevices.active : 0
      },
      database: {
        reachable,
        database: config.db.database,
        port: config.db.port
      }
    }
  }
}

function isBackupFileName(value: string): boolean {
  return /\.(blbkup|blb)$/i.test(value) && path.basename(value) === value
}

function manifestPathForBackupName(directory: string, fileName: string): string {
  return path.join(directory, `${fileName.replace(/\.(blbkup|blb)$/i, '')}.manifest.json`)
}

async function backupSummaryFromName(settings: BackupSettings, fileName: string): Promise<BackupPackageSummary | null> {
  const packages = await listBackupPackages(settings)
  return packages.find((entry) => entry.file_name === fileName) ?? null
}

async function createBackupReport(ctx: AdminRequestContext, label: string | null): Promise<BackupReport> {
  if (!ctx.config.backup.databaseUrl) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'BAR_LOCAL_ADMIN_DATABASE_URL is not configured for backup creation.', { httpStatus: 503 })
  }
  if (!ctx.config.backup.keyConfigured) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'A backup encryption key is not configured.', { httpStatus: 503 })
  }
  const key = loadEncryptionKey({
    keyFile: ctx.config.backup.keyFile,
    env: process.env
  })
  const target = postgresTargetFromUrl(ctx.config.backup.databaseUrl)
  const dumpSpec = createPgDumpSpec(target, { command: ctx.config.backup.pgDump })
  const dumpEnv: NodeJS.ProcessEnv = { ...(dumpSpec.env ?? process.env) }
  delete dumpEnv.BAR_LOCAL_ADMIN_DATABASE_URL
  delete dumpEnv.BAR_LOCAL_STANDBY_ADMIN_DATABASE_URL
  delete dumpEnv.BAR_LOCAL_REPLICATION_PASSWORD
  delete dumpEnv.BAR_LOCAL_SETUP_SECRET
  return createEncryptedBackup({
    target,
    destinationDir: ctx.config.backup.dir,
    copyToDir: ctx.config.backup.copyToDir,
    encryptionKey: key,
    label,
    command: { ...dumpSpec, env: dumpEnv },
    allowTestDatabase: false,
    retention: ctx.config.backup.retention,
    now: new Date()
  })
}

interface UpdateAuthorityIdentity {
  readonly authority_id: string
  readonly authority_epoch: string
  readonly business_id: string
}

const UPDATE_AUTHORITY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function readUpdateAuthorityIdentity(ctx: AdminRequestContext): Promise<UpdateAuthorityIdentity> {
  let rows: Record<string, unknown>[]
  try {
    const result = await ctx.pool.query(
      `SELECT authority_id::text AS authority_id,
              authority_epoch::text AS authority_epoch,
              business_id::text AS business_id
         FROM bar_local.authority
        WHERE singleton`
    )
    rows = result.rows as Record<string, unknown>[]
  } catch {
    throw new BackupToolError('UPDATE_CHECKPOINT_AUTHORITY_UNAVAILABLE', 'The current local authority identity could not be read, so the update checkpoint cannot be safely bound to this Bar database.')
  }
  const row = rows.length === 1 ? rows[0] : null
  const authorityId = typeof row?.authority_id === 'string' ? row.authority_id : ''
  const authorityEpoch = typeof row?.authority_epoch === 'string' ? row.authority_epoch : ''
  const businessId = typeof row?.business_id === 'string' ? row.business_id : ''
  if (!UPDATE_AUTHORITY_UUID.test(authorityId) || !UPDATE_AUTHORITY_UUID.test(businessId)
      || !/^[1-9][0-9]*$/.test(authorityEpoch)) {
    throw new BackupToolError('UPDATE_CHECKPOINT_AUTHORITY_INVALID', 'The local authority identity is missing or invalid, so the update was stopped before changing installed files.')
  }
  return { authority_id: authorityId.toLowerCase(), authority_epoch: authorityEpoch, business_id: businessId.toLowerCase() }
}

function assertSameUpdateAuthority(expected: UpdateAuthorityIdentity, actual: UpdateAuthorityIdentity): void {
  if (expected.authority_id !== actual.authority_id || expected.authority_epoch !== actual.authority_epoch
      || expected.business_id !== actual.business_id) {
    throw new BackupToolError('UPDATE_CHECKPOINT_AUTHORITY_CHANGED', 'The local Bar authority changed while the checkpoint was being verified. The update was stopped before changing installed files.')
  }
}

async function createBackup(ctx: AdminRequestContext, body: Record<string, unknown>, correlationId: string, auth: AdminSession): Promise<Record<string, unknown>> {
  allowOnlyKeys(body, ['label'])
  const label = body.label === undefined || body.label === null ? null : stringField(body, 'label', { max: 120 })
  await audit(ctx, correlationId, 'admin.backup.create_started', { label }, auth)
  const report = await createBackupReport(ctx, label)
  const summary = await backupSummaryFromName(ctx.config.backup, report.backup.file_name)
  await audit(ctx, correlationId, 'admin.backup.created', {
    file_name: report.backup.file_name,
    manifest_path: report.backup.manifest_path,
    bytes: report.backup.bytes
  }, auth)
  return {
    ok: true,
    command: 'backup',
    generated_at: report.generated_at,
    backup: report.backup,
    copy: report.copy,
    package: summary,
    source: report.source,
    encryption: report.encryption,
    retention: report.retention
  }
}

async function verifyBackup(
  ctx: AdminRequestContext,
  body: Record<string, unknown>,
  correlationId: string,
  auth: AdminSession
): Promise<Record<string, unknown>> {
  allowOnlyKeys(body, ['file_name'])
  const fileName = stringField(body, 'file_name', { max: 255 })
  if (!fileName || !isBackupFileName(fileName)) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'file_name must be a backup package basename ending in .blbkup or .blb.', {
      httpStatus: 400
    })
  }
  const filePath = path.join(ctx.config.backup.dir, fileName)
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) {
    throw new BarLocalError('BACKUP_FILE_MISSING' as BarLocalErrorCode, 'The requested backup package does not exist.', { httpStatus: 404 })
  }
  const summary = await backupSummaryFromName(ctx.config.backup, fileName)
  const manifestPath = summary
    ? path.join(ctx.config.backup.dir, summary.manifest_name)
    : manifestPathForBackupName(ctx.config.backup.dir, fileName)
  const verified = await verifyBackupPackage(manifestPath)
  if (verified.manifest.file.name !== fileName) {
    throw new BarLocalError('BACKUP_MANIFEST_INVALID' as BarLocalErrorCode, 'The backup manifest describes a different package.', { httpStatus: 409 })
  }
  const key = loadEncryptionKey({ keyFile: ctx.config.backup.keyFile, env: process.env })
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'bar-local-backup-verify-'))
  const plaintextPath = path.join(tempDirectory, 'authenticated.pgcustom')
  try {
    const available = await statfs(tempDirectory)
    const availableBytes = BigInt(available.bavail) * BigInt(available.bsize)
    if (availableBytes < BigInt(verified.manifest.file.plaintext_bytes)) {
      throw new BackupToolError('BACKUP_VERIFY_DISK_SPACE', 'There is not enough temporary disk space to authenticate this backup package.')
    }
    await decryptFile({
      encryptedPath: verified.backupPath,
      outputPath: plaintextPath,
      key,
      expectedSha256: verified.manifest.file.sha256,
      expectedPlaintextSha256: verified.manifest.file.plaintext_sha256
    })
  } finally {
    await rm(tempDirectory, { recursive: true, force: true })
  }
  await audit(ctx, correlationId, 'admin.backup.verified', {
    file_name: fileName,
    manifest_name: path.basename(manifestPath),
    bytes: verified.bytes
  }, auth)
  return {
    ok: true,
    command: 'backup-verify',
    file_name: fileName,
    manifest_name: path.basename(manifestPath),
    bytes: verified.bytes,
    sha256: verified.manifest.file.sha256,
    plaintext_sha256: verified.manifest.file.plaintext_sha256,
    created_at: verified.manifest.created_at,
    source: verified.manifest.source,
    encryption: verified.manifest.encryption,
    integrity_verified: true,
    checksum_verified: true,
    authenticated: true,
    restore_verified: false,
    message: 'Package integrity is verified. A restore test on an isolated target is still required.',
    package: summary
  }
}

async function audit(
  ctx: AdminRequestContext,
  correlationId: string,
  action: string,
  after: Record<string, unknown>,
  auth?: AdminSession
): Promise<void> {
  const event = {
    event: 'bar_local.admin.audit',
    action,
    correlation_id: correlationId,
    device_id: auth?.deviceId ?? null,
    staff_id: auth?.context.staff_id ?? null,
    business_id: auth?.context.business_id ?? null,
    outlet_id: auth?.context.outlet_id ?? null,
    after
  }
  ctx.logger?.info?.(event)
  try {
    await ctx.pool.query(
      `SELECT bar_local.service_admin_audit($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::jsonb)`,
      [auth?.context.business_id ?? null, auth?.context.outlet_id ?? null, auth?.context.staff_id ?? null, auth?.deviceId ?? null, action, JSON.stringify(after)]
    )
  } catch (error) {
    ctx.logger?.error?.({
      event: 'bar_local.admin.audit_failed',
      action,
      correlation_id: correlationId,
      message: error instanceof Error ? error.message : 'Unknown audit failure.'
    })
    throw new BarLocalError('ADMIN_AUDIT_WRITE_FAILED' as BarLocalErrorCode, 'The operation result could not be written to the local audit log. Review the service log before retrying; the requested action may already have completed.', {
      httpStatus: 503,
      details: { action, correlation_id: correlationId, action_may_have_completed: true },
      cause: error
    })
  }
}

function replicationConfigView(config: ServiceConfig): Record<string, unknown> {
  return {
    role: config.replication.role,
    coordinator: config.replication.coordinator,
    admin_database_configured: Boolean(config.replication.adminDatabaseUrl),
    standby_admin_database_configured: Boolean(config.replication.standbyAdminDatabaseUrl),
    pg_data_dir: config.replication.pgDataDir,
    pg_bin: config.replication.pgBin
  }
}

function withFailoverEvidence<T extends { automatic_failover: { verified: boolean; detail: string } }>(
  report: T,
  failover: Record<string, unknown> | null
): T {
  const automatic = isRecord(failover) && isRecord(failover.automatic_failover) ? failover.automatic_failover : null
  if (automatic?.verified !== true || typeof automatic.detail !== 'string') return report
  return { ...report, automatic_failover: { verified: true, detail: automatic.detail } }
}

function failoverConfigView(config: ServiceConfig): Record<string, unknown> {
  const witnessUrl = config.failover.witnessUrl
  let witnessOrigin: string | null = null
  if (witnessUrl) {
    try {
      witnessOrigin = new URL(witnessUrl).origin
    } catch {
      witnessOrigin = null
    }
  }
  return {
    mode: config.failover.mode,
    role: config.failover.role,
    cluster_id: config.failover.clusterId,
    instance_id: config.failover.instanceId,
    witness_origin: witnessOrigin,
    authority_url: config.failover.authorityUrl,
    lease_ttl_ms: config.failover.leaseTtlMs,
    renew_interval_ms: config.failover.renewIntervalMs,
    poll_interval_ms: config.failover.pollIntervalMs,
    catchup_timeout_ms: config.failover.catchupTimeoutMs,
    promote_timeout_seconds: config.failover.promoteTimeoutSeconds,
    manual_switchover_available: true
  }
}

function switchoverRecovery(report: SwitchoverReport): Record<string, unknown> {
  return {
    ok: false,
    command: 'replication-switchover',
    coordinator: report.coordinator,
    authority_state: report.authority_state,
    client_repoint_required: report.client_repoint_required,
    fenced: report.fenced,
    promoted: report.promoted,
    operations: report.operations,
    error: report.error,
    checked_at: report.checked_at,
    recovery: {
      message: report.authority_state === 'fenced_no_promotion'
        ? 'The previous primary has been fenced but the standby was not promoted. Keep all clients stopped, inspect the postgres logs, and complete promotion manually under the documented recovery procedure.'
        : 'Fencing could not be verified. Keep all clients stopped and complete manual recovery before resuming trade.',
      do_not_rollback: true,
      do_not_restart_clients: true
    }
  }
}

function redactReceiverUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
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

function cloudSyncStatusView(status: CloudSyncStatus | null, transport: string, secretConfigured: boolean, receiverProvisioned: boolean): Record<string, unknown> {
  if (!status) {
    return { available: false, transport, signing_secret_configured: secretConfigured }
  }
  return {
    available: transport !== 'approved' || (secretConfigured && receiverProvisioned),
    transport,
    signing_secret_configured: secretConfigured,
    ...status,
    // Active reporting requires a receiver acknowledgement watermark. A
    // local run that uploaded nothing (or was never acknowledged) must
    // never be presented as active, however successful the local pass was.
    receiver_acknowledged: status.acknowledged_watermark !== null && status.acknowledged_watermark !== undefined,
    receiver_url: redactReceiverUrl(status.receiver_url)
  }
}

/**
 * RS12 purpose gate: every internet transport in this handler checks the
 * effective network policy BEFORE any session call that could refresh a
 * token over the network (getVerifiedOwnerSession POSTs to /auth/v1/token)
 * or any other external request. Licence delivery and encrypted recovery
 * are Cloud Sync purposes that require 'full'; reporting requires at
 * least 'reporting_only'. 'offline' denies all three purposes. A legacy
 * 'full' value is the pre-existing installer default and grants no
 * purpose beyond these explicit checks.
 */
/**
 * §5 item 1 closed purpose allowlists. Each purpose permits exactly the
 * listed receiver actions and exactly the policies shown; every route that
 * can egress names its action explicitly. An unlisted action under a known
 * purpose is refused identically to a policy denial (fail closed), so a
 * new route cannot inherit egress by accident. Origins are never taken
 * from the renderer: recovery actions always target the service-configured
 * project origin, and reporting always targets the configured receiver.
 */
// Exported for the zero-attempt matrix tests (cloud-sync-policy): the
// closed purpose table itself is the contract under test.
export const NETWORK_PURPOSE_TRANSPORTS = {
  // Direct hosted licence and recovery routes are closed for commissioned
  // Bar. Their public exchange requires an approved Cloud Sync worker.
  licence: { policies: [] as readonly string[], actions: ['sync_entitlement_grant'] },
  encrypted_recovery: {
    policies: [] as readonly string[],
    actions: ['status', 'list_restore_points', 'download', 'link', 'load_recovery_key', 'upload']
  },
  reporting: { policies: ['reporting_only', 'full'], actions: ['cloud_sync_upload'] }
} as const

export function assertNetworkPurpose(
  ctx: AdminRequestContext,
  purpose: 'licence' | 'encrypted_recovery' | 'reporting',
  action: string
): void {
  const policy = ctx.config.networkPolicy
  const transport = NETWORK_PURPOSE_TRANSPORTS[purpose]
  const allowed = transport.policies.includes(policy as never)
    && transport.actions.includes(action as never)
  if (allowed) return
  const purposeLabel = purpose === 'licence'
    ? 'Licence refresh over the internet'
    : purpose === 'encrypted_recovery'
      ? 'Cloud recovery over the internet'
      : 'Cloud reporting over the internet'
  const localAlternative = purpose === 'licence'
    ? 'Import the signed grant file instead (Subscription & Access → Import signed grant).'
    : purpose === 'encrypted_recovery'
      ? 'Local backups and the offline recovery kit remain available.'
      : 'Approved reporting batches stay queued locally for an authorised policy decision.'
  throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE,
    `${purposeLabel} is unavailable on this Bar. ${localAlternative} Public exchanges require the approved Cloud Sync worker.`,
    { httpStatus: 403, details: { reason_code: 'NETWORK_POLICY', purpose } })
}

/**
 * §2 licence delivery identity. The Main coordinator mints a stable
 * delivery_id per scoped attempt plus a canonical request_digest over
 * {business, authority, epoch, device, supported_features, purpose, action,
 * contract}. The
 * service RECOMPUTES that digest from its authoritative scope + the
 * session device and refuses any mismatch before any owner-session or
 * Edge traffic — the delivered intent can never drift from the Bar that
 * asked for it. The delivery_id itself is only shape-checked here (its
 * binding to the digest, including superseded attempts the service cannot
 * re-derive, is enforced by the hosted reservation in SQL).
 */
const ENTITLEMENT_DELIVERY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ENTITLEMENT_DELIVERY_DIGEST_RE = /^[0-9a-f]{64}$/

export function expectedEntitlementRequestDigest(
  scope: CloudRecoveryScopeV1 & { device_id: string },
  supportedFeatures: readonly string[] = ENTITLEMENT_FEATURES
): string {
  return cloudSyncLicenceRequestDigest(scope, supportedFeatures)
}

function entitlementDeliveryStale(message: string): BarLocalError {
  return new BarLocalError(
    'ENTITLEMENT_DELIVERY_STALE' as BarLocalErrorCode,
    message,
    { httpStatus: 409, details: { reason_code: 'ENTITLEMENT_DELIVERY_STALE' } }
  )
}

function licenceWorkerError(error: unknown): never {
  if (!(error instanceof CloudSyncLicenceError)) throw error
  if (error.code === 'ENTITLEMENT_DELIVERY_STALE') throw entitlementDeliveryStale(error.message)
  if (error.code === 'CAPABILITY_DENIED') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, error.message, { httpStatus: 403 })
  if (error.code === 'ENTITLEMENT_DELIVERY_CONFLICT') {
    throw new BarLocalError('ENTITLEMENT_DELIVERY_CONFLICT' as BarLocalErrorCode, error.message, { httpStatus: 409, details: { reason_code: error.code } })
  }
  throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, error.message, { httpStatus: 403, details: { reason_code: error.code } })
}

async function licenceAuthority(ctx: AdminRequestContext, auth: AdminSession): Promise<CloudRecoveryScopeV1 | null> {
  const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
  if (!authority || authority.business_id !== auth.context.business_id || typeof authority.authority_id !== 'string'
    || !Number.isSafeInteger(Number(authority.authority_epoch))) return null
  return { business_id: auth.context.business_id, authority_id: authority.authority_id, authority_epoch: Number(authority.authority_epoch) }
}

async function boundedFetchJson(url: URL, body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    })
    const contentLength = response.headers.get('content-length')
    if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > 16 * 1024) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('The owner receiver returned an oversized response.')
    }
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > 16 * 1024) { await reader.cancel().catch(() => undefined); throw new Error('The owner receiver returned an oversized response.') }
          chunks.push(value)
        }
      } finally { reader.releaseLock() }
    }
    let payload: unknown
    try { payload = JSON.parse(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8')) } catch { payload = null }
    if (!response.ok || !isRecord(payload) || payload.ok !== true) {
      throw Object.assign(new Error(isRecord(payload) && typeof payload.message === 'string' ? payload.message : 'The owner receiver refused the Bar connection.'), { httpStatus: response.status || 502 })
    }
    return payload
  } finally { clearTimeout(timeout) }
}

export function createAdminHandler(authenticate: AdminAuthenticate, options: AdminHandlerOptions = {}) {
  return async function handleAdmin(
    ctx: AdminRequestContext,
    req: IncomingMessage,
    res: ServerResponse,
    correlationId: string,
    url: URL
  ): Promise<boolean> {
    const pathname = url.pathname
    const isAdminPath = pathname === '/v1/admin' || pathname.startsWith('/v1/admin/')
    if (!isAdminPath) return false

    const method = req.method ?? 'GET'
    const known =
      (method === 'GET' && pathname === '/v1/admin/status') ||
      (method === 'GET' && pathname === '/v1/admin/replacement') ||
      (method === 'GET' && pathname === '/v1/admin/cloud-recovery') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/status') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/restore-points') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/download') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/link') ||
      (method === 'GET' && pathname === '/v1/admin/cloud-recovery/escrowed-key') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/session/enroll') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/session/revoke') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/upload') ||
      (method === 'GET' && pathname === '/v1/admin/cloud-recovery/checkpoint-session') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/checkpoint-session/enable') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/checkpoint-session/disable') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-recovery/cutoff/desktop-quit') ||
      (method === 'GET' && pathname === '/v1/admin/backup') ||
      (method === 'POST' && pathname === '/v1/admin/backup') ||
      (method === 'POST' && pathname === '/v1/admin/backup/verify') ||
      (method === 'POST' && pathname === '/v1/admin/backup/restore-drill') ||
      (method === 'GET' && pathname === '/v1/admin/support-snapshot') ||
      (method === 'POST' && pathname === '/v1/admin/support-snapshot') ||
      (method === 'GET' && pathname === '/v1/admin/recovery') ||
      (method === 'GET' && pathname === '/v1/admin/recovery/job') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/base') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/copy') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/destination') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/drill') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/keys') ||
      (method === 'POST' && pathname === '/v1/admin/recovery/keys/check') ||
      (method === 'GET' && pathname === '/v1/admin/replication') ||
      (method === 'POST' && pathname === '/v1/admin/replication/durability') ||
      (method === 'POST' && pathname === '/v1/admin/replication/switchover') ||
      (method === 'POST' && pathname === '/v1/admin/replication/force-promote') ||
      (method === 'GET' && pathname === '/v1/admin/failover') ||
      (method === 'POST' && pathname === '/v1/admin/failover/fence') ||
      (method === 'GET' && pathname === '/v1/admin/cloud-sync') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-sync/config') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-sync/link') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-sync/run') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-sync/licence/enroll') ||
      (method === 'POST' && pathname === '/v1/admin/cloud-sync/licence/revoke') ||
      (method === 'GET' && pathname === '/v1/admin/entitlement') ||
      (method === 'POST' && pathname === '/v1/admin/entitlement/refresh') ||
      (method === 'GET' && pathname === '/v1/admin/license') ||
      (method === 'POST' && pathname === '/v1/admin/entitlement') ||
      (method === 'GET' && pathname === '/v1/admin/update') ||
      (method === 'POST' && pathname === '/v1/admin/update/stage') ||
      (method === 'POST' && pathname === '/v1/admin/update/apply')
    if (!known) return false

    const query: SqlQuery = options.query ?? ((sql, params) => ctx.pool.query(sql, params ? [...params] : undefined).then((result) => ({ rows: result.rows as Record<string, unknown>[] })))
    const now = options.now ?? (() => new Date())
    const readJson = async (request: IncomingMessage, readOptions: { limitBytes: number }): Promise<Record<string, unknown>> => {
      const body = await readHttpJson(request, readOptions)
      if (pathname !== '/v1/admin/failover/fence') options.assertWriteAuthority?.()
      return body
    }

    try {
      if (pathname === '/v1/admin/replication/durability' || pathname === '/v1/admin/replication/switchover' || pathname === '/v1/admin/failover/fence') {
        requireLoopback(req)
      }
      const auth = await authenticate(ctx, req)

      if (pathname === '/v1/admin/cloud-recovery' && method === 'GET') {
        requireCapability(auth, BACKUP_CAPABILITY)
        // The public origin/key are returned only to an authenticated local
        // backup-capable session. They are public client configuration, not
        // credentials. Recovery Auth remains independent of Restaurant cloud
        // sessions, local Bar credentials and reporting transport.
        const configured = Boolean(ctx.config.cloudRecovery.projectOrigin && ctx.config.cloudRecovery.publishableKey)
        const recoveryKeyReady = backupKeyAvailable(ctx.config)
        const activeAuthority = options.cloudRecoverySessions
          ? await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
          : null
        const sessionScope = activeAuthority && activeAuthority.business_id === auth.context.business_id
          && typeof activeAuthority.authority_id === 'string'
          && Number.isSafeInteger(Number(activeAuthority.authority_epoch))
          ? { business_id: auth.context.business_id, authority_id: activeAuthority.authority_id,
            authority_epoch: Number(activeAuthority.authority_epoch) } satisfies CloudRecoveryScopeV1
          : null
        const serviceSession = sessionScope && options.cloudRecoverySessions
          ? await options.cloudRecoverySessions.getStatus(sessionScope).catch(() => ({ signed_in: false }))
          : { signed_in: false }
        const checkpointSession = sessionScope && options.cloudRecoveryCheckpointSessions
          ? await options.cloudRecoveryCheckpointSessions.status(sessionScope).catch(() => ({ enabled: false, expires_at: null, outlet_id: null }))
          : { enabled: false, expires_at: null, outlet_id: null }
        const uploadAvailable = Boolean(options.cloudRecoveryAuthority && options.cloudRecoveryPackages && recoveryKeyReady && checkpointSession.enabled)
        sendJson(res, 200, {
          ok: true,
          cloud_recovery: ctx.config.cloudRecovery.projectOrigin ? null : readCloudRecoveryStatus(auth.context.business_id),
          cloud_recovery_automatic_upload: options.cloudRecoveryRuntime?.getStatus() ?? null,
          recovery_auth: configured ? {
            configured: true,
            project_origin: ctx.config.cloudRecovery.projectOrigin,
            publishable_key: ctx.config.cloudRecovery.publishableKey,
            automatic_upload_status: options.cloudRecoveryRuntime?.getStatus() ?? null,
            owner_link_available: Boolean(options.cloudRecoveryAuthority),
            service_session: serviceSession,
            checkpoint_session: checkpointSession,
            upload_available: uploadAvailable,
            upload_reason: uploadAvailable
              ? null
              : !recoveryKeyReady
                ? 'Cloud recovery upload needs the separately held local backup key. The service cannot read a valid key, so it cannot create or retry an encrypted package.'
              : !checkpointSession.enabled
                ? 'Offsite protection is off. Turn it on in Local Recovery before uploading a recovery point.'
              : !options.cloudRecoveryAuthority && !options.cloudRecoveryPackages
                ? 'Cloud recovery upload needs a protected authority signer and a complete local artifact collector. Neither dependency is provisioned in this service build.'
                : !options.cloudRecoveryAuthority
                  ? 'Cloud recovery upload needs a protected authority signer for this Bar. That dependency is not provisioned in this service build.'
                  : 'Cloud recovery upload needs a complete local artifact collector. That dependency is not provisioned in this service build.',
            owner_link_reason: options.cloudRecoveryAuthority
              ? null
              : 'This local Bar service has no protected authority-signing provider. A recovery account cannot be linked by email alone.'
          } : {
            configured: false,
            owner_link_available: false,
            automatic_upload_status: options.cloudRecoveryRuntime?.getStatus() ?? null,
            reason: ctx.config.cloudRecovery.projectOrigin
              ? 'The dedicated recovery Auth project key is not configured.'
              : 'Cloud recovery is not configured for this local Bar.'
          }
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/status' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        assertNetworkPurpose(ctx, 'encrypted_recovery', 'status')
        const body = await readHttpJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, ['auth_jwt'])
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority scope could not be verified for cloud recovery status.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = { business_id: auth.context.business_id, authority_id: authority.authority_id, authority_epoch: Number(authority.authority_epoch) }
        const jwtInput = stringField(body, 'auth_jwt', { min: 40, max: 16_384 })
        const savedOwner = jwtInput === null ? await options.cloudRecoverySessions?.getVerifiedOwnerSession(scope) ?? null : null
        if (!jwtInput && (!savedOwner || savedOwner.local_owner_staff_id !== auth.context.staff_id)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in to the verified recovery account linked to this active local Bar owner before checking cloud protection.', { httpStatus: 401 })
        }
        const cloudRecovery = await requestCloudRecoveryStatus({
          projectOrigin: ctx.config.cloudRecovery.projectOrigin,
          publishableKey: ctx.config.cloudRecovery.publishableKey,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          jwt: jwtInput ?? savedOwner!.jwt,
          scope
        })
        sendJson(res, 200, { ok: true, cloud_recovery: cloudRecovery }, correlationId)
        return true
      }

      if ((pathname === '/v1/admin/cloud-recovery/restore-points' || pathname === '/v1/admin/cloud-recovery/download')
        && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        if (auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can access private cloud recovery points.', { httpStatus: 403 })
        }
        assertNetworkPurpose(ctx, 'encrypted_recovery', pathname.endsWith('/download') ? 'download' : 'list_restore_points')
        const projectOrigin = ctx.config.cloudRecovery.projectOrigin
        const publishableKey = ctx.config.cloudRecovery.publishableKey
        if (typeof projectOrigin !== 'string' || !projectOrigin.trim()
          || typeof publishableKey !== 'string' || !publishableKey.trim()) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Cloud restore points are unavailable because the dedicated recovery project origin or public key is not configured. No local or cloud data was changed.', { httpStatus: 503 })
        }
        const body = await readHttpJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, pathname.endsWith('/download') ? ['auth_jwt', 'package_id'] : ['auth_jwt'])
        const jwt = stringField(body, 'auth_jwt', { min: 40, max: 16_384 })
        if (!jwt) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in to the separately verified recovery account before reading private restore points.', { httpStatus: 401 })
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        const businessId = uuid(auth.context.business_id, 'business_id').toLowerCase()
        if (!authority || authority.business_id !== businessId || typeof authority.authority_id !== 'string'
          || !Number.isSafeInteger(authority.authority_epoch) || Number(authority.authority_epoch) < 0) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar business and authority epoch could not be verified for cloud recovery.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = {
          business_id: businessId,
          authority_id: uuid(authority.authority_id, 'authority_id').toLowerCase(),
          authority_epoch: authority.authority_epoch as number
        }
        if (pathname.endsWith('/restore-points')) {
          const response = await requestRecoveryAction({
            projectOrigin, publishableKey, jwt,
            timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
            maxResponseBytes: 16 * 1024 * 1024,
            action: { action: 'list_restore_points', ...scope }
          })
          if (!Array.isArray(response.restore_points) || response.restore_points.length > 1000) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The recovery receiver returned an unavailable or oversized restore-point list. Refresh the authenticated recovery status and try again.', { httpStatus: 503 })
          }
          const restorePoints = validateCloudRecoveryRestorePointList(response, scope)
          if (!restorePoints) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The recovery receiver returned a malformed, incomplete, or differently scoped restore point. No point was shown as verified.', { httpStatus: 503 })
          }
          await audit(ctx, correlationId, 'admin.cloud_recovery.restore_points_listed', {
            authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
            restore_point_count: restorePoints.length
          }, auth)
          sendJson(res, 200, { ok: true, scope, restore_points: restorePoints }, correlationId)
          return true
        }

        const packageId = uuid(body.package_id, 'package_id').toLowerCase()
        const downloaded = await downloadCloudRecoveryPackage({
          projectOrigin, publishableKey, jwt,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          packageRoot: path.join(ctx.config.backup.dir, 'cloud-recovery', 'downloads'),
          scope, packageId
        })
        const totalBytes = downloaded.manifest.objects.reduce((sum, object) => sum + object.bytes, 0)
        await audit(ctx, correlationId, 'admin.cloud_recovery.package_downloaded', {
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch,
          package_id: downloaded.manifest.package_id,
          acknowledgement_id: downloaded.acknowledgement.acknowledgement_id,
          recoverable_at: downloaded.acknowledgement.recoverable_at,
          object_count: downloaded.files.length, encrypted_bytes: totalBytes,
          decrypted_or_activated: false
        }, auth)
        sendJson(res, 200, {
          ok: true,
          scope,
          download: {
            package_id: downloaded.manifest.package_id,
            package_directory: downloaded.package_directory,
            manifest: downloaded.manifest,
            manifest_signature_b64: downloaded.manifest_signature_b64,
            authority_public_key_b64: downloaded.authority_public_key_b64,
            authority_key_fingerprint: downloaded.authority_key_fingerprint,
            acknowledgement: downloaded.acknowledgement,
            files: downloaded.files,
            encrypted_bytes: totalBytes,
            state: 'ciphertext_verified',
            decryption: 'not_attempted',
            replacement_activation: 'not_attempted'
          }
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/link' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        if (auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can link a separate recovery account.', { httpStatus: 403 })
        }
        if (!options.cloudRecoveryAuthority) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'This Bar has no protected authority-signing provider. No email match or recovery-account sign-in can link it.', { httpStatus: 503 })
        }
        options.assertWriteAuthority?.()
        assertNetworkPurpose(ctx, 'encrypted_recovery', 'link')
        const body = await readHttpJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, ['auth_jwt'])
        const jwt = stringField(body, 'auth_jwt', { min: 40, max: 16_384 })
        if (!jwt) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The verified recovery account session is required.', { httpStatus: 401 })
        }
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority scope could not be verified for owner linking.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = {
          business_id: auth.context.business_id,
          authority_id: authority.authority_id,
          authority_epoch: Number(authority.authority_epoch)
        }
        const signer = await options.cloudRecoveryAuthority.forScope(scope)
        if (!signer) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The protected local authority key is unavailable for this exact Bar and authority epoch.', { httpStatus: 503 })
        }
        await audit(ctx, correlationId, 'admin.cloud_recovery.owner_link_started', {
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        }, auth)
        const ownerLink = await requestCloudRecoveryOwnerBinding({
          projectOrigin: ctx.config.cloudRecovery.projectOrigin,
          publishableKey: ctx.config.cloudRecovery.publishableKey,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          jwt,
          scope,
          localOwnerStaffId: auth.context.staff_id,
          authorityCertificate: signer.certificate,
          signChallenge: challenge => signer.signChallenge(challenge)
        })
        await audit(ctx, correlationId, 'admin.cloud_recovery.owner_linked', {
          binding_id: ownerLink.binding_id,
          auth_user_id: ownerLink.auth_user_id,
          authority_id: ownerLink.authority_id,
          authority_epoch: ownerLink.authority_epoch
        }, auth)
        // Custodial recovery: the verified owner account escrows this Bar's
        // recovery keys so a lost Bar PC does not mean lost backups. The vendor
        // service role can read the escrow by design; the client never handles it.
        let keyEscrow: 'saved' | 'unavailable' = 'unavailable'
        const projectOrigin = ctx.config.cloudRecovery.projectOrigin
        const publishableKey = ctx.config.cloudRecovery.publishableKey
        if (projectOrigin && publishableKey && ctx.config.backup.keyConfigured) {
          const backupKey = loadEncryptionKey({ keyFile: ctx.config.backup.keyFile, env: process.env })
          try {
            const walFile = ctx.config.recovery?.walKeyFile
            const walKey = walFile ? (await readFile(walFile, 'utf8')).trim().toLowerCase() : ''
            if (/^[a-f0-9]{64}$/.test(walKey)) {
              const escrowed = await requestRecoveryAction({
                projectOrigin, publishableKey, jwt,
                timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
                action: {
                  action: 'save_recovery_key', ...scope,
                  key_material: JSON.stringify({
                    version: 1, backup_key: backupKey.material.toString('hex'),
                    backup_key_kdf: backupKey.kdf, wal_key: walKey, created_at: new Date().toISOString()
                  })
                }
              })
              if (isRecord(escrowed.escrow) && escrowed.escrow.saved === true) keyEscrow = 'saved'
            }
          } finally { backupKey.material.fill(0) }
        }
        await audit(ctx, correlationId, 'admin.cloud_recovery.recovery_key_escrow', {
          status: keyEscrow, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        }, auth)
        sendJson(res, 200, { ok: true, owner_link: ownerLink, key_escrow: keyEscrow }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/escrowed-key' && method === 'GET') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        if (auth.context.role !== 'owner' || !options.cloudRecoverySessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can read the escrowed recovery key.', { httpStatus: 403 })
        }
        assertNetworkPurpose(ctx, 'encrypted_recovery', 'load_recovery_key')
        if (!ctx.config.cloudRecovery.projectOrigin || !ctx.config.cloudRecovery.publishableKey) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The recovery project is not configured for this Bar.', { httpStatus: 503 })
        }
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority could not be verified for the escrowed recovery key.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = { business_id: auth.context.business_id,
          authority_id: authority.authority_id, authority_epoch: Number(authority.authority_epoch) }
        const owner = await options.cloudRecoverySessions.getVerifiedOwnerSession(scope)
        if (!owner) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in to the verified recovery account linked to this Bar first.', { httpStatus: 401 })
        }
        const loaded = await requestRecoveryAction({
          projectOrigin: ctx.config.cloudRecovery.projectOrigin,
          publishableKey: ctx.config.cloudRecovery.publishableKey,
          jwt: owner.jwt,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          action: { action: 'load_recovery_key', ...scope }
        })
        const keyMaterial = typeof loaded.key_material === 'string' ? loaded.key_material : ''
        if (keyMaterial.length < 16 || keyMaterial.length > 4096) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'No escrowed recovery key is available for this Bar. Use the off-computer recovery kit.', { httpStatus: 404 })
        }
        sendJson(res, 200, { ok: true, key_material: keyMaterial }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/session/enroll' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        if (auth.context.role !== 'owner' || !options.cloudRecoverySessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the authenticated local Bar owner can protect a recovery-account session on this service.', { httpStatus: 403 })
        }
        const body = await readHttpJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, ['auth_jwt', 'refresh_token', 'owner_binding', 'email'])
        const accessToken = stringField(body, 'auth_jwt', { min: 40, max: 16_384 })
        const refreshToken = stringField(body, 'refresh_token', { min: 16, max: 8192 })
        const email = stringField(body, 'email', { min: 3, max: 254 })
        if (!accessToken || !refreshToken || !email) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The signed recovery session and owner email are required before service-side protection.', { httpStatus: 400 })
        }
        const binding = body.owner_binding as Record<string, unknown> | null
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The current Bar authority could not be verified for protected recovery sign-in.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = { business_id: auth.context.business_id,
          authority_id: authority.authority_id, authority_epoch: Number(authority.authority_epoch) }
        if (!binding || typeof binding !== 'object' || Array.isArray(binding)
          || binding.local_owner_staff_id !== auth.context.staff_id || binding.business_id !== scope.business_id
          || binding.authority_id !== scope.authority_id || binding.authority_epoch !== scope.authority_epoch) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The signed owner-link receipt does not match the active local owner and exact Bar authority.', { httpStatus: 403 })
        }
        await options.cloudRecoverySessions.store.enroll({ scope, accessToken, refreshToken,
          ownerBinding: binding as unknown as import('./operations/cloudRecovery.js').CloudRecoveryOwnerBindingV1, email })
        await audit(ctx, correlationId, 'admin.cloud_recovery.service_session_enrolled', {
          auth_user_id: binding.auth_user_id, binding_id: binding.binding_id,
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        }, auth)
        sendJson(res, 200, { ok: true, service_session: await options.cloudRecoverySessions.getStatus(scope) }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/session/revoke' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        if (auth.context.role !== 'owner' || !options.cloudRecoverySessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the authenticated local Bar owner can clear the protected recovery-account session.', { httpStatus: 403 })
        }
        const body = await readHttpJson(req, { limitBytes: 1024 })
        allowOnlyKeys(body, [])
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The current Bar authority could not be verified to clear its protected recovery session.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = { business_id: auth.context.business_id,
          authority_id: authority.authority_id, authority_epoch: Number(authority.authority_epoch) }
        const current = await options.cloudRecoverySessions.getStatus(scope)
        await options.cloudRecoverySessions.store.clear(scope, current.user_id)
        await audit(ctx, correlationId, 'admin.cloud_recovery.service_session_revoked', {
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        }, auth)
        sendJson(res, 200, { ok: true, service_session: { signed_in: false } }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/checkpoint-session' && method === 'GET') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        if (auth.context.role !== 'owner' || !options.cloudRecoveryCheckpointSessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can read automatic protection status.', { httpStatus: 403 })
        }
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority could not be verified for automatic protection.', { httpStatus: 409 })
        }
        sendJson(res, 200, { ok: true, checkpoint_session: await options.cloudRecoveryCheckpointSessions.status({
          business_id: auth.context.business_id, authority_id: authority.authority_id,
          authority_epoch: Number(authority.authority_epoch)
        }) }, correlationId)
        return true
      }

      if ((pathname === '/v1/admin/cloud-recovery/checkpoint-session/enable' && method === 'POST')
        || (pathname === '/v1/admin/cloud-recovery/checkpoint-session/disable' && method === 'POST')) {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        if (auth.context.role !== 'owner' || !options.cloudRecoveryCheckpointSessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can change automatic protection.', { httpStatus: 403 })
        }
        const body = await readHttpJson(req, { limitBytes: 1024 })
        allowOnlyKeys(body, [])
        const enabling = pathname.endsWith('/enable')
        const checkpointSession = enabling
          ? await options.cloudRecoveryCheckpointSessions.enable({
              staffId: auth.context.staff_id, deviceId: auth.deviceId, outletId: auth.context.outlet_id
            })
          : await options.cloudRecoveryCheckpointSessions.disable()
        await audit(ctx, correlationId,
          enabling ? 'admin.cloud_recovery.checkpoint_session_enabled' : 'admin.cloud_recovery.checkpoint_session_disabled',
          { enabled: checkpointSession.enabled, expires_at: checkpointSession.expires_at }, auth)
        sendJson(res, 200, { ok: true, checkpoint_session: checkpointSession }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/cutoff/desktop-quit' && method === 'POST') {
        requireLoopback(req)
        options.assertWriteAuthority?.()
        // Saving the local cutoff is housekeeping for the closing till, not a
        // recovery capability: it stores no cloud credential and uploads
        // nothing. The upload route below remains owner/capability gated.
        if (!options.cloudRecoveryCutoffs) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The durable recovery queue is unavailable, so this close could not be saved for recovery.', { httpStatus: 503 })
        }
        const body = await readHttpJson(req, { limitBytes: 1024 })
        allowOnlyKeys(body, [])
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority scope could not be verified for this close.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = {
          business_id: auth.context.business_id,
          authority_id: authority.authority_id,
          authority_epoch: Number(authority.authority_epoch)
        }
        let enqueued: Awaited<ReturnType<DurableCloudRecoveryScheduleStoreV1['enqueueDesktopQuit']>>
        try {
          enqueued = await options.cloudRecoveryCutoffs.enqueueDesktopQuit()
        } catch (error) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The durable recovery queue could not save this close, so it will not be protected automatically. Keep this application open and retry the close so the request can be saved.', { httpStatus: 503, cause: error })
        }
        if (enqueued.scope.business_id !== scope.business_id || enqueued.scope.authority_id !== scope.authority_id
          || enqueued.scope.authority_epoch !== scope.authority_epoch) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The durable close cutoff was recorded for a different Bar authority and cannot be used for this close.', { httpStatus: 409 })
        }
        await audit(ctx, correlationId, 'admin.cloud_recovery.desktop_quit_cutoff_enqueued', {
          trigger_id: enqueued.trigger_id, request_id: enqueued.request_id,
          commit_sequence: enqueued.commit_sequence, wal_flush_lsn: enqueued.wal_flush_lsn
        }, auth)
        sendJson(res, 200, { ok: true, cutoff: {
          trigger_id: enqueued.trigger_id, request_id: enqueued.request_id,
          commit_sequence: enqueued.commit_sequence, wal_flush_lsn: enqueued.wal_flush_lsn,
          committed_at: enqueued.committed_at, state: enqueued.state, revision: enqueued.revision,
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        } }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-recovery/upload' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        if (auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in local Bar owner can request a cloud recovery upload.', { httpStatus: 403 })
        }
        options.assertWriteAuthority?.()
        assertNetworkPurpose(ctx, 'encrypted_recovery', 'upload')
        const body = await readHttpJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, ['auth_jwt', 'request_id', 'cutoff_id'])
        const jwtValue = stringField(body, 'auth_jwt', { min: 40, max: 16_384 })
        const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
        if (!authority || authority.business_id !== auth.context.business_id
          || typeof authority.authority_id !== 'string' || !Number.isSafeInteger(Number(authority.authority_epoch))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'The active Bar authority scope could not be verified for cloud recovery upload.', { httpStatus: 409 })
        }
        const scope: CloudRecoveryScopeV1 = {
          business_id: auth.context.business_id,
          authority_id: authority.authority_id,
          authority_epoch: Number(authority.authority_epoch)
        }
        const cutoffView = (row: CloudRecoveryCutoffV1) => ({
          trigger_id: row.trigger_id, request_id: row.request_id, commit_sequence: row.commit_sequence,
          wal_flush_lsn: row.wal_flush_lsn, committed_at: row.committed_at, state: row.state,
          revision: row.revision, acknowledgement_id: row.acknowledgement_id ?? null,
          covered_commit_sequence: row.covered_commit_sequence ?? null,
          covered_wal_flush_lsn: row.covered_wal_flush_lsn ?? null,
          recoverable_at: row.recoverable_at ?? null, confirmed_at: row.confirmed_at ?? null,
          authority_id: scope.authority_id, authority_epoch: scope.authority_epoch
        })
        let requestId: string
        let cutoff: CloudRecoveryCutoffV1 | null = null
        if (body.request_id !== undefined && body.cutoff_id !== undefined) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Send either a saved close cutoff ID or a request ID, not both.', { httpStatus: 400 })
        }
        const cutoffId = body.cutoff_id === undefined ? null : uuid(body.cutoff_id, 'cutoff_id')
        if (cutoffId !== null) {
          if (!options.cloudRecoveryCutoffs) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The durable recovery queue is unavailable, so this saved close cutoff could not be read for recovery.', { httpStatus: 503 })
          }
          cutoff = await options.cloudRecoveryCutoffs.readCutoff(scope, cutoffId)
          if (!cutoff || cutoff.business_id !== scope.business_id || cutoff.authority_id !== scope.authority_id
            || cutoff.authority_epoch !== scope.authority_epoch || cutoff.trigger_kind !== 'desktop_quit'
            || !Number.isSafeInteger(cutoff.commit_sequence) || cutoff.commit_sequence < 0
            || typeof cutoff.wal_flush_lsn !== 'string' || !LSN_PATTERN.test(cutoff.wal_flush_lsn)) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'This close cutoff is not saved for the active Bar authority, so it cannot prove recovery for this close.', { httpStatus: 409 })
          }
          requestId = cutoff.request_id
          // Another path (the background scheduler) may already have proven
          // this exact cutoff. Report its durable state without uploading again.
          if (cutoff.state === 'acknowledged') {
            sendJson(res, 200, { ok: true, cutoff: cutoffView(cutoff), acknowledgement: null }, correlationId)
            return true
          }
        } else {
          requestId = uuid(body.request_id, 'request_id')
        }
        const projectOrigin = ctx.config.cloudRecovery.projectOrigin
        const publishableKey = ctx.config.cloudRecovery.publishableKey
        const configuredProjectOrigin = typeof projectOrigin === 'string' && projectOrigin.trim() ? projectOrigin : null
        const configuredPublishableKey = typeof publishableKey === 'string' && publishableKey.trim() ? publishableKey : null
        const authorityProvider = options.cloudRecoveryAuthority
        const packageProvider = options.cloudRecoveryPackages
        if (!configuredProjectOrigin || !configuredPublishableKey || !authorityProvider || !packageProvider) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Cloud recovery upload is unavailable until its public receiver, protected Bar signer, and complete local artifact collector are configured. Local trading and offline recovery continue independently.', { httpStatus: 503 })
        }
        const trustedProjectOrigin = configuredProjectOrigin as string
        const trustedPublishableKey = configuredPublishableKey as string
        const savedOwner = jwtValue === null ? await options.cloudRecoverySessions?.getVerifiedOwnerSession(scope) ?? null : null
        if (jwtValue === null && (!savedOwner || savedOwner.local_owner_staff_id !== auth.context.staff_id)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in to the verified recovery account linked to this active local Bar owner before uploading.', { httpStatus: 401 })
        }
        const jwt = jwtValue ?? savedOwner!.jwt
        const remoteStatus = await requestCloudRecoveryStatus({
          projectOrigin: trustedProjectOrigin,
          publishableKey: trustedPublishableKey,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          jwt,
          scope
        })
        if (remoteStatus.owner_link !== 'verified') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_REQUIRED, 'Sign in to the verified recovery account linked to this exact Bar before uploading a recovery point.', { httpStatus: 403 })
        }
        const signer = await authorityProvider.forScope(scope)
        if (!signer) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The protected authority signer is unavailable for this exact Bar and authority epoch.', { httpStatus: 503 })
        const packageRoot = path.join(ctx.config.backup.dir, 'cloud-recovery', 'packages')
        const built = await packageProvider.prepare({
          scope,
          requestId,
          ...(cutoff ? { cutoff } : {}),
          packageRoot,
          signManifest: manifest => signer.signManifest(manifest)
        })
        if (!built || built.manifest.package_id !== requestId
          || built.manifest.business_id !== scope.business_id || built.manifest.authority_id !== scope.authority_id
          || built.manifest.authority_epoch !== scope.authority_epoch
          || path.resolve(built.package_directory).toLowerCase() !== path.resolve(packageRoot, requestId).toLowerCase()
          || (cutoff && (!built.cutoff || built.manifest.cutoff.cutoff_id !== cutoff.trigger_id
            || built.cutoff.trigger_id !== cutoff.trigger_id
            || built.cutoff.commit_sequence < cutoff.commit_sequence
            || built.manifest.cutoff.commit_sequence < cutoff.commit_sequence
            || built.manifest.cutoff.wal_flush_lsn !== built.cutoff.wal_flush_lsn
            || (cutoff.wal_flush_lsn !== null && !lsnAtLeast(built.manifest.cutoff.wal_flush_lsn, cutoff.wal_flush_lsn))))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The local artifact collector did not produce the exact immutable package covering this durable cutoff for this Bar and request. No upload was attempted.', { httpStatus: 503 })
        }
        const recoveryKey = loadEncryptionKey({ keyFile: ctx.config.backup.keyFile, env: process.env })
        let uploaded: Awaited<ReturnType<typeof uploadCloudRecoveryPackage>>
        try {
          uploaded = await uploadCloudRecoveryPackage({
            projectOrigin: trustedProjectOrigin,
            publishableKey: trustedPublishableKey,
            jwt,
            timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
            packageDirectory: built.package_directory,
            stateDirectory: path.join(ctx.config.backup.dir, 'cloud-recovery', 'upload-state'),
            stateKey: recoveryKey.material,
            scope,
            manifest: built.manifest,
            manifestSignature: built.manifest_signature,
            authorityCertificate: signer.certificate,
            files: built.files
          })
        } finally { recoveryKey.material.fill(0) }
        const manifestSha256 = createHash('sha256').update(canonicalJson(built.manifest)).digest('hex')
        const exactPointResponse = await requestRecoveryAction({
          projectOrigin: trustedProjectOrigin,
          publishableKey: trustedPublishableKey,
          jwt,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          maxResponseBytes: 16 * 1024 * 1024,
          action: { action: 'begin_download', ...scope, package_id: requestId }
        })
        const exactPoint = validateCloudRecoveryRestorePackage(exactPointResponse, scope, trustedProjectOrigin)
        if (!exactPoint || exactPoint.manifest.package_id !== requestId
          || canonicalJson(exactPoint.manifest) !== canonicalJson(built.manifest)
          || exactPoint.manifest_signature_b64 !== built.manifest_signature
          || exactPoint.acknowledgement.manifest_sha256 !== manifestSha256
          || exactPoint.acknowledgement.acknowledgement_id !== uploaded.acknowledgement.acknowledgement_id) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The receiver did not read back the exact signed package and acknowledgement. Keep this request ID; do not create a second package.', { httpStatus: 503 })
        }
        const confirmedStatus = await requestCloudRecoveryStatus({
          projectOrigin: trustedProjectOrigin,
          publishableKey: trustedPublishableKey,
          timeoutMs: ctx.config.cloudRecovery.requestTimeoutMs,
          jwt,
          scope
        })
        if (confirmedStatus.last_recoverable_at !== uploaded.acknowledgement.recoverable_at
          || confirmedStatus.last_acknowledged_at === null
          || confirmedStatus.restore_available !== true
          || confirmedStatus.owner_link !== 'verified') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The receiver acknowledged this package, but the read-back status did not confirm the same recoverable point. Keep the package and retry status for this exact request ID.', { httpStatus: 503 })
        }
        let savedCutoff: ReturnType<typeof cutoffView> | null = null
        if (cutoff) {
          const cutoffStore = options.cloudRecoveryCutoffs
          if (!cutoffStore) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The durable recovery queue is unavailable, so this close cutoff cannot be marked verified.', { httpStatus: 503 })
          }
          const acknowledgement = uploaded.acknowledgement
          if (acknowledgement.cutoff_id !== cutoff.trigger_id
            || acknowledgement.covered_commit_sequence < cutoff.commit_sequence
            || (cutoff.wal_flush_lsn !== null && !lsnAtLeast(acknowledgement.covered_wal_flush_lsn, cutoff.wal_flush_lsn))) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The receiver acknowledgement does not cover this exact saved close cutoff (identity, commit sequence and WAL position). Keep the request and retry; do not create a second package.', { httpStatus: 503 })
          }
          await cutoffStore.acknowledgeCutoffDirect(scope, cutoff, {
            acknowledgement_id: acknowledgement.acknowledgement_id,
            request_id: acknowledgement.package_id,
            manifest_sha256: acknowledgement.manifest_sha256,
            recoverable_at: acknowledgement.recoverable_at,
            confirmed_at: acknowledgement.confirmed_at
          }, {
            cutoff_id: acknowledgement.cutoff_id,
            covered_commit_sequence: acknowledgement.covered_commit_sequence,
            covered_wal_flush_lsn: acknowledgement.covered_wal_flush_lsn
          })
          const current = await cutoffStore.readCutoff(scope, cutoff.trigger_id)
          if (!current || current.state !== 'acknowledged'
            || (current.covered_commit_sequence ?? -1) < cutoff.commit_sequence
            || typeof current.covered_wal_flush_lsn !== 'string'
            || (cutoff.wal_flush_lsn !== null && !lsnAtLeast(current.covered_wal_flush_lsn, cutoff.wal_flush_lsn))) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The receiver acknowledged this package, but the exact cutoff coverage could not be saved locally. Keep the request and retry so it is not mistaken for verified protection.', { httpStatus: 503 })
          }
          savedCutoff = cutoffView(current)
        }
        await audit(ctx, correlationId, 'admin.cloud_recovery.package_acknowledged', {
          package_id: built.manifest.package_id,
          acknowledgement_id: uploaded.acknowledgement.acknowledgement_id,
          manifest_sha256: uploaded.acknowledgement.manifest_sha256,
          recoverable_at: uploaded.acknowledgement.recoverable_at,
          cutoff_id: uploaded.acknowledgement.cutoff_id,
          covered_commit_sequence: uploaded.acknowledgement.covered_commit_sequence,
          covered_wal_flush_lsn: uploaded.acknowledgement.covered_wal_flush_lsn,
          replayed: uploaded.replayed
        }, auth)
        sendJson(res, 200, { ok: true, ...(savedCutoff ? { cutoff: savedCutoff } : {}), acknowledgement: uploaded.acknowledgement, cloud_recovery: confirmedStatus }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/replacement') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const replacement = await queryOne(query, 'SELECT bar_local.service_failover_status() AS result')
        sendJson(res, 200, { ok: true, replacement: replacement?.result ?? null }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/support-snapshot') {
        requireCapability(auth, ADMIN_CAPABILITY)
        if (method === 'GET') {
          const snapshot = await getLatestSupportSnapshot(ctx.pool)
          sendJson(res, 200, { ok: true, snapshot }, correlationId)
          return true
        }
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, [])
        const created = await createSupportSnapshot(ctx.config, ctx.pool)
        await audit(ctx, correlationId, 'admin.support_snapshot_created', { revision: created.revision, payload_hash: created.payload_hash }, auth)
        sendJson(res, 201, { ok: true, snapshot: { revision: created.revision, payload_hash: created.payload_hash, payload: created.snapshot } }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/recovery' || pathname.startsWith('/v1/admin/recovery/')) {
        requireCapability(auth, BACKUP_CAPABILITY)
        if (method === 'GET') {
          let response: { job: Awaited<ReturnType<typeof recoveryJobStatus>> } | { recovery: Awaited<ReturnType<typeof recoveryStatus>> }
          try {
            response = pathname.endsWith('/job') ? { job: await recoveryJobStatus(ctx.config, url.searchParams.get('id') ?? '') } : { recovery: await recoveryStatus(ctx.config) }
          } catch (error) {
            throw new BarLocalError('SERVICE_UNAVAILABLE' as BarLocalErrorCode,
              'Local recovery status could not be verified. Check that backup and recovery are configured on this Bar, then refresh. Existing backups are unchanged.',
              { httpStatus: 503, details: { reason_code: error instanceof BackupToolError ? error.code : 'RECOVERY_STATUS_UNAVAILABLE' } })
          }
          sendJson(res, 200, { ok: true, ...response }, correlationId)
          return true
        }
        if (pathname.endsWith('/journal-export')) {
          const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
          allowOnlyKeys(body, ['confirm', 'reason'])
          if (body.confirm !== 'EXPORT_SIGNED_DEVICE_JOURNAL') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Confirm EXPORT_SIGNED_DEVICE_JOURNAL before exporting a till journal header bundle.')
          const reason = stringField(body, 'reason', { min: 8, max: 500 })
          await audit(ctx, correlationId, 'admin.recovery.device_journal_export_requested', { reason }, auth)
          sendJson(res, 200, { ok: true, result: { authorized: true } }, correlationId)
          return true
        }
        requireLoopback(req)
        if (pathname.endsWith('/keys/check')) {
          // RS07 trusted check: the reopened encrypted bundle (≤64 KiB,
          // enforced again in the checker) plus the owner's passphrase over
          // the same authenticated channel as key export. Unlocking and the
          // comparison against THIS Bar's configured keys happen only in
          // this trusted service; audit/response carry nonsecret proof
          // status only — never passphrase, bundle or key material.
          const checkBody = await readJson(req, { limitBytes: 96 * 1024 })
          allowOnlyKeys(checkBody, ['key_bundle', 'passphrase'])
          // RS07 proof binding: the proof binds to THIS Bar's configured
          // business/authority identity, verified here through the runtime
          // pool (service_authority) and matched to the signed-in session
          // business — never renderer- or bundle-supplied. An unverifiable
          // identity fails the check closed as unavailable (audited below)
          // before any proof is written.
          const loadCheckAuthority = async (): Promise<{ business_id: string; authority_id: string }> => {
            const authority = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_authority', [])
            if (!authority || authority.business_id !== auth.context.business_id
              || typeof authority.authority_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(authority.authority_id)) {
              throw new Error('The active Bar authority could not be verified for the recovery-key check.')
            }
            return { business_id: auth.context.business_id.toLowerCase(), authority_id: authority.authority_id.toLowerCase() }
          }
          let proof: Awaited<ReturnType<typeof checkRecoveryKeys>>
          try {
            proof = await checkRecoveryKeys(ctx.config, checkBody.key_bundle, checkBody.passphrase, loadCheckAuthority)
          } catch (error) {
            if (error instanceof RecoveryKeyCheckError) {
              const status = error.reasonCode === 'KEY_MISMATCH' ? 'mismatch' : 'failed'
              await audit(ctx, correlationId, 'admin.recovery.keys_checked', { status, reason_code: error.reasonCode }, auth).catch((auditError) => {
                ctx.logger?.error?.({ event: 'bar_local.admin.audit_failed', action: 'admin.recovery.keys_checked', correlation_id: correlationId, message: auditError instanceof Error ? auditError.message : 'Unknown audit failure.' })
              })
              if (error.reasonCode === 'KEY_MISMATCH') {
                throw new BarLocalError('RECOVERY_KEY_MISMATCH' as BarLocalErrorCode, error.message, { httpStatus: 409, details: { status, reason_code: error.reasonCode } })
              }
              if (error.reasonCode === 'KEY_CHECK_UNAVAILABLE') {
                throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, error.message, { httpStatus: 503, details: { status, reason_code: error.reasonCode } })
              }
              throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, error.message, { httpStatus: 400, details: { status, reason_code: error.reasonCode } })
            }
            throw error
          }
          await audit(ctx, correlationId, 'admin.recovery.keys_checked', { status: 'verified', bundle_sha256: proof.bundle_sha256, key_generation: proof.key_generation, wal_key_generation: proof.wal_key_generation, business_id: proof.business_id, authority_id: proof.authority_id, checked_at: proof.checked_at }, auth)
          sendJson(res, 200, { ok: true, result: { status: 'verified', ...proof } }, correlationId)
          return true
        }
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        if (pathname.endsWith('/destination')) {
          allowOnlyKeys(body, ['folder', 'confirm'])
          if (body.confirm !== 'SET_RECOVERY_DESTINATION') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Confirm SET_RECOVERY_DESTINATION before choosing a recovery folder.')
          const identity = await queryOne(query, 'SELECT bar_local.service_failover_status() AS result')
          const authority = isRecord(identity?.result) ? identity.result.authority_id : null
          if (typeof authority !== 'string') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The commissioned authority is unavailable.')
          const result = await setRecoveryCopyDestination(ctx.config, string(body.folder, 'folder', { min: 1, max: 4096 }), authority)
          await audit(ctx, correlationId, 'admin.recovery.destination_changed', { destination: result.destination }, auth)
          sendJson(res, 200, { ok: true, result }, correlationId)
          return true
        }
        allowOnlyKeys(body, ['confirm', 'reason', 'base_id', 'target_time', 'passphrase', 'request_id'])
        const reason = stringField(body, 'reason', { min: 8, max: 500 })
        const confirm = stringField(body, 'confirm', { max: 50 })
        const expected = pathname.endsWith('/base') ? 'CREATE_RECOVERY_BASE' : pathname.endsWith('/copy') ? 'COPY_RECOVERY_SET' : pathname.endsWith('/keys') ? 'EXPORT_RECOVERY_KEYS' : 'VERIFY_RECOVERY_POINT'
        if (confirm !== expected) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `Type ${expected} to confirm this recovery action.`)
        await audit(ctx, correlationId, 'admin.recovery.requested', { action: expected, reason }, auth)
        try {
          const result = pathname.endsWith('/keys') ? await exportRecoveryKeys(ctx.config, string(body.passphrase, 'passphrase', { min: 12, max: 1024 }))
            : await startRecoveryJob(ctx.config, { id: string(body.request_id, 'request_id', { min: 36, max: 36 }), kind: pathname.endsWith('/base') ? 'base' : pathname.endsWith('/copy') ? 'copy' : 'drill', reason: reason!, ...(pathname.endsWith('/drill') ? { base_id: string(body.base_id, 'base_id', { min: 36, max: 36 }), target_time: string(body.target_time, 'target_time', { min: 20, max: 40 }) } : {}) })
          // Never audit passphrases, key bundles or database connection details.
          await audit(ctx, correlationId, pathname.endsWith('/keys') ? 'admin.recovery.keys_exported' : 'admin.recovery.job_started', { action: expected, reason }, auth)
          sendJson(res, 200, { ok: true, result }, correlationId)
          return true
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Recovery could not be verified. Keep the original files and retry after resolving the cause.'
          const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code ?? '') : ''
          if (code === 'VALIDATION_FAILED') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, message)
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, message, { httpStatus: 503 })
        }
      }

      if (pathname === '/v1/admin/status') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const failoverStatus = options.failover
          ? await options.failover.status().catch(() => null)
          : null
        sendJson(res, 200, await buildAdminStatus(ctx.config, { query, now: now(), failover: failoverStatus }), correlationId)
        return true
      }

      if (pathname === '/v1/admin/backup' && method === 'GET') {
        requireCapability(auth, BACKUP_CAPABILITY)
        let packages: BackupPackageSummary[]
        try {
          packages = await listBackupPackages(ctx.config.backup)
        } catch (error) {
          const reasonCode = error instanceof BackupToolError ? error.code : 'BACKUP_LIST_UNAVAILABLE'
          throw new BarLocalError('SERVICE_UNAVAILABLE' as BarLocalErrorCode,
            reasonCode === 'BACKUP_MANIFEST_INVALID'
              ? 'A backup manifest could not be checked. Existing backup files are unchanged; ask support if backups still cannot be listed.'
              : 'The backup destination could not be read. Check that the backup folder exists and this service can access it, then refresh.',
            { httpStatus: 503, details: { reason_code: reasonCode } })
        }
        let copyPackages: BackupPackageSummary[] | null = []
        let copyDestinationStatus: 'not_configured' | 'available' | 'unavailable' = ctx.config.backup.copyToDir ? 'available' : 'not_configured'
        let copyDestinationError: string | null = null
        if (ctx.config.backup.copyToDir) {
          try {
            copyPackages = await listBackupPackages({ ...ctx.config.backup, dir: ctx.config.backup.copyToDir })
          } catch (error) {
            copyPackages = null
            copyDestinationStatus = 'unavailable'
            copyDestinationError = error instanceof BackupToolError ? error.code : 'BACKUP_COPY_DESTINATION_UNAVAILABLE'
          }
        }
        const schedule = await buildBackupScheduleHealth(ctx.config.backup, packages[0] ?? null, now())
        const backupDisk = await checkDiskVolumes([{ kind: 'backup', dir: ctx.config.backup.dir }]).catch(() => null)
        sendJson(res, 200, {
          ok: true,
          command: 'backup-list',
          disk: backupDisk ? { backup_state: backupDisk.backup_state, backup_free_bytes: backupDisk.backup_free_bytes } : null,
          configured: Boolean(ctx.config.backup.databaseUrl && ctx.config.backup.keyConfigured),
          destination: ctx.config.backup.dir,
          copy_destination: ctx.config.backup.copyToDir,
          copy_destination_status: copyDestinationStatus,
          copy_destination_error: copyDestinationError,
          key_configured: ctx.config.backup.keyConfigured,
          retention: ctx.config.backup.retention,
          schedule_installed: schedule.schedule_installed,
          schedule,
          latest: packages[0] ?? null,
          packages,
          copy_packages: copyPackages
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/backup' && method === 'POST') {
        requireCapability(auth, BACKUP_CAPABILITY)
        req.setTimeout(0)
        res.setTimeout(0)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        sendJson(res, 200, await createBackup(ctx, body, correlationId, auth), correlationId)
        return true
      }

      if (pathname === '/v1/admin/backup/verify') {
        requireCapability(auth, BACKUP_CAPABILITY)
        req.setTimeout(0)
        res.setTimeout(0)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        sendJson(res, 200, await verifyBackup(ctx, body, correlationId, auth), correlationId)
        return true
      }

      if (pathname === '/v1/admin/backup/restore-drill') {
        requireCapability(auth, BACKUP_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['file_name', 'authorized_by', 'reason', 'confirm'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'RESTORE_DRILL') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value RESTORE_DRILL.', { httpStatus: 400 })
        }
        const fileName = stringField(body, 'file_name', { max: 255 })
        if (!fileName || !/\.(blbkup|blb)$/i.test(fileName)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'file_name must be a backup package basename ending in .blbkup or .blb.', { httpStatus: 400 })
        }
        const authorizedBy = stringField(body, 'authorized_by', { min: 3, max: 120 }) ?? ''
        const reason = stringField(body, 'reason', { min: 8, max: 500 }) ?? ''
        req.setTimeout(0)
        res.setTimeout(0)
        // Record intent before creating any temporary cluster. If this audit
        // cannot be written, nothing has been restored yet and the operator can
        // retry safely.
        await audit(ctx, correlationId, 'admin.backup.restore_drill_started', { file_name: fileName, authorized_by: authorizedBy, reason }, auth)
        let report: Awaited<ReturnType<typeof runRestoreDrill>>
        try {
          report = await runRestoreDrill({
            config: ctx.config,
            fileName,
            authorizedBy,
            reason,
            now
          })
        } catch (error) {
          const code = error instanceof BackupToolError ? error.code : 'RESTORE_DRILL_FAILED'
          try {
            await audit(ctx, correlationId, 'admin.backup.restore_drill_failed', {
              file_name: fileName,
              authorized_by: authorizedBy,
              reason,
              error_code: code,
              message: error instanceof Error ? error.message.slice(0, 500) : 'unknown restore drill failure'
            }, auth)
          } catch (auditError) {
            ctx.logger?.error?.({
              event: 'bar_local.admin.audit_failed',
              action: 'admin.backup.restore_drill_failed',
              correlation_id: correlationId,
              message: auditError instanceof Error ? auditError.message : 'Unknown audit failure.'
            })
          }
          throw error
        }
        await audit(ctx, correlationId, 'admin.backup.restore_drill_verified', {
          file_name: fileName,
          checks: report.checks,
          evidence_path: report.evidence_path,
          package_sha256: report.package.sha256,
          authorized_by: authorizedBy,
          reason
        }, auth)
        sendJson(res, 200, report as unknown as Record<string, unknown>, correlationId)
        return true
      }

      if (pathname === '/v1/admin/replication' && method === 'GET') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const inspected = await inspectReplication({ query }, ctx.config.replication, {
          ...options.replicationDependencies,
          query,
          now
        })
        const failoverStatus = options.failover ? await options.failover.status().catch(() => null) : null
        const replication = withFailoverEvidence(inspected, failoverStatus)
        sendJson(res, 200, {
          ok: true,
          command: 'replication-status',
          replication,
          config: replicationConfigView(ctx.config)
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/replication/durability') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['profile', 'candidate_instance_id'])
        const profile = stringField(body, 'profile', { max: 40 })
        if (profile !== 'single_host' && profile !== 'synchronous_one_standby' && profile !== 'candidate_remote_apply') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'profile must be single_host, synchronous_one_standby or candidate_remote_apply.')
        }
        const candidateId = profile === 'candidate_remote_apply' ? stringField(body, 'candidate_instance_id', { min: 1, max: 63 }) : null
        if (profile === 'candidate_remote_apply' && (!candidateId || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$/.test(candidateId))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'candidate_remote_apply requires candidate_instance_id with 1 to 63 safe characters.')
        }
        req.setTimeout(0)
        res.setTimeout(0)
        await audit(ctx, correlationId, 'admin.replication.durability_started', { profile }, auth)
        const report = await setDurability(ctx.config.replication, profile, options.replicationDependencies, candidateId)
        await audit(ctx, correlationId, 'admin.replication.durability_set', { ...report }, auth)
        sendJson(res, 200, { command: 'replication-durability', ...report }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/replication/switchover') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['confirm', 'reason'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'SWITCHOVER') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value SWITCHOVER.')
        }
        const reason = stringField(body, 'reason', { min: 3, max: 500 })
        req.setTimeout(0)
        res.setTimeout(0)
        await audit(ctx, correlationId, 'admin.replication.switchover_started', { reason }, auth)
        const report = await switchover(ctx.config.replication, options.replicationDependencies)
        await audit(ctx, correlationId, 'admin.replication.switchover', {
          authority_state: report.authority_state,
          client_repoint_required: report.client_repoint_required,
          fenced: report.fenced,
          promoted: report.promoted,
          error: report.error,
          reason
        }, auth)
        if (!report.ok) {
          sendJson(res, 409, switchoverRecovery(report), correlationId)
          return true
        }
        sendJson(res, 200, {
          ok: true,
          command: 'replication-switchover',
          coordinator: report.coordinator,
          authority_state: report.authority_state,
          client_repoint_required: report.client_repoint_required,
          fenced: report.fenced,
          promoted: report.promoted,
          operations: report.operations,
          checked_at: report.checked_at
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/replication/force-promote' && method === 'POST') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        if (auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the signed-in Bar owner can promote a standby after acknowledging the risk.', { httpStatus: 403 })
        }
        const body = await readJson(req, { limitBytes: 32 * 1024 })
        allowOnlyKeys(body, ['confirm', 'reason', 'password'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'PROMOTE') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value PROMOTE.', { httpStatus: 400 })
        }
        const reason = stringField(body, 'reason', { min: 10, max: 500 })
        if (!reason) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'A reason of 10-500 characters is required.', { httpStatus: 400 })
        }
        const password = stringField(body, 'password', { min: 1, max: 128 })
        const credential = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_owner_credential_by_staff', [
          { value: auth.context.staff_id, cast: 'uuid' }
        ])
        if (!credential || !await verifyOwnerPassword(password, credential)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.AUTH_INVALID, 'The owner password was not accepted. No promotion was attempted.', { httpStatus: 401 })
        }
        req.setTimeout(0)
        res.setTimeout(0)
        await audit(ctx, correlationId, 'admin.replication.force_promote_started', { reason }, auth)
        let forceReport: SwitchoverReport
        try {
          // No fence proof is ever accepted from the request body: the proof
          // and its verifier come only from trusted service bootstrap. The
          // packaged entrypoint provisions neither, so this stays unavailable
          // (fail-closed) until a qualified fencing provider is configured.
          forceReport = await forcePromote(ctx.config.replication, options.replicationDependencies, {
            reason,
            ownerStaffId: String(auth.context.staff_id || ''),
            acknowledgedAt: new Date().toISOString(),
            fenceProof: null
          })
        } catch (error) {
          await audit(ctx, correlationId, 'admin.replication.force_promote_failed', {
            code: error instanceof ReplicationError ? error.code : 'REPLICATION_PROMOTION_FAILED',
            message: error instanceof Error ? error.message.slice(0, 500) : 'Promotion failed.'
          }, auth)
          throw error
        }
        await audit(ctx, correlationId, 'admin.replication.force_promote', {
          authority_state: forceReport.authority_state,
          promoted: forceReport.promoted,
          client_repoint_required: forceReport.client_repoint_required,
          reason
        }, auth)
        sendJson(res, forceReport.ok ? 200 : 409, {
          ok: forceReport.ok,
          command: 'replication-force-promote',
          authority_state: forceReport.authority_state,
          client_repoint_required: forceReport.client_repoint_required,
          promoted: forceReport.promoted,
          error: forceReport.error,
          checked_at: forceReport.checked_at
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/failover' && method === 'GET') {
        requireCapability(auth, ADMIN_CAPABILITY)
        if (!options.failover) {
          // The automatic controller is not running (the default). Report the
          // committed database state so a returning PC can see it was fenced.
          const state = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_failover_status', [])
          sendJson(res, 200, {
            ok: true,
            command: 'failover-status',
            failover: { ...(state ?? {}), controller: 'not_running' },
            config: failoverConfigView(ctx.config)
          }, correlationId)
          return true
        }
        sendJson(res, 200, {
          ok: true,
          command: 'failover-status',
          failover: await options.failover.status(),
          config: failoverConfigView(ctx.config)
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/failover/fence') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['confirm', 'reason'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'FENCE') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value FENCE.')
        }
        const reasonField = stringField(body, 'reason', { min: 3, max: 80 })
        if (reasonField === null || !/^[A-Z][A-Z0-9_]{2,80}$/.test(reasonField)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'reason must be an upper-case code such as OPERATOR_FENCE, 3 to 80 characters.')
        }
        const reason = reasonField
        if (!options.failover) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Automatic failover is not running in this process.', { httpStatus: 503 })
        }
        // Record intent before fencing. If the audit cannot be written, nothing
        // has been fenced yet and the operator can retry safely.
        await audit(ctx, correlationId, 'admin.failover.fence_requested', { reason }, auth)
        const status = await options.failover.fence(reason)
        let auditRecorded = true
        try {
          await audit(ctx, correlationId, 'admin.failover.fence', {
            reason,
            gate: status.gate,
            local: status.local,
            lease: status.lease
          }, auth)
        } catch (error) {
          auditRecorded = false
          ctx.logger?.error?.({
            event: 'bar_local.admin.audit_failed',
            action: 'admin.failover.fence',
            correlation_id: correlationId,
            message: error instanceof Error ? error.message : 'Unknown audit failure.'
          })
        }
        sendJson(res, 200, {
          ok: true,
          command: 'failover-fence',
          audit_recorded: auditRecorded,
          failover: status,
          // The fence stops this copy only; tills must be repointed after the
          // standby is promoted, otherwise they will keep retrying a dead host.
          client_repoint_required: true,
          recovery: 'Do not unfence this host. Enrol it again as a standby from the promoted primary, then repoint tills to the stable authority address.'
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-sync' && method === 'GET') {
        requireCapability(auth, ADMIN_CAPABILITY)
        if (!options.cloudSync) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The cloud synchronisation worker is not available in this process.', { httpStatus: 503 })
        }
        const status = await options.cloudSync.status()
        sendJson(res, 200, {
          ok: true,
          command: 'cloud-sync-status',
          status: cloudSyncStatusView(status, options.cloudSync.transport, Boolean(ctx.config.cloudSync.secret && ctx.config.cloudSync.secret.length >= 32), Boolean(ctx.config.cloudSync.receiverOrigin && ctx.config.cloudSync.keyId))
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-sync/link' && method === 'POST') {
        requireCapability(auth, ADMIN_CAPABILITY)
        if (ctx.config.cloudSync.transport === 'approved' && auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the local Bar owner can connect reporting.', { httpStatus: 403 })
        }
        if (ctx.config.cloudSync.transport !== 'local_test' && ctx.config.cloudSync.transport !== 'approved') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Cloud Sync transport is disabled on this server.', { httpStatus: 503 })
        }
        assertNetworkPurpose(ctx, 'reporting', 'cloud_sync_upload')
        const secret = ctx.config.cloudSync.secret
        if (!secret || secret.length < 32) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The Bar server has no protected cloud signing secret. Ask the server administrator to provision it; no owner code was sent.', { httpStatus: 503 })
        }
        const body = await readJson(req, { limitBytes: 4096 })
        allowOnlyKeys(body, ['receiver_base_url', 'enrollment_code'])
        const receiverBase = ctx.config.cloudSync.transport === 'approved'
          ? ctx.config.cloudSync.receiverOrigin
          : stringField(body, 'receiver_base_url', { max: 500 })
        if (ctx.config.cloudSync.transport === 'approved' && body.receiver_base_url !== undefined) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The receiver address is provisioned by the server and cannot be supplied by the client.')
        }
        if (ctx.config.cloudSync.transport === 'approved' && !receiverBase) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The server has no approved Cloud Sync receiver origin.', { httpStatus: 503 })
        }
        const enrollmentCode = stringField(body, 'enrollment_code', { min: 44, max: 100 })
        if (!receiverBase || !/^bol_[A-Za-z0-9_-]{40,96}$/.test(enrollmentCode ?? '')) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Enter a valid owner receiver address and one-time connection code.')
        }
        let base: URL
        try { base = new URL(receiverBase) } catch { throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Enter a valid owner receiver address.') }
        if (base.protocol !== 'https:' && base.protocol !== 'http:') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The owner receiver address must use HTTPS.')
        }
        if (base.username || base.password || base.search || base.hash) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The owner receiver address cannot include credentials, a query or a fragment.')
        }
        const host = base.hostname.replace(/^\[|\]$/g, '').toLowerCase()
        const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1'
        if (!loopback && base.protocol !== 'https:') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'A remote owner receiver must use HTTPS.')
        }
        if (ctx.config.cloudSync.transport === 'local_test' && !loopback) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Remote owner receivers are not enabled in this release. Use only a loopback disposable receiver for local verification.', { httpStatus: 503 })
        }
        const current = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.cloud_sync_status', [])
        if (!current) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The local Bar upload status could not be read.', { httpStatus: 503 })
        if (current.enabled === true) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'An active cloud receiver is already configured. Resolve that link before requesting another owner connection.', { httpStatus: 409 })
        }
        const worker = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.cloud_sync_worker_config', [])
        if (!worker || worker.configured !== true || typeof worker.authority_id !== 'string' || typeof worker.business_id !== 'string') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Commission this local Bar before linking an owner view.')
        }
        const keyId = (typeof current.signing_key_id === 'string' ? current.signing_key_id.trim() : '') || ctx.config.cloudSync.keyId || randomUUID()
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(keyId)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The configured cloud signing key identifier is not supported by the owner receiver.')
        }
        if (ctx.config.cloudSync.keyId && ctx.config.cloudSync.keyId !== keyId) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The service signing key identifier differs from the local Bar configuration. Reconcile the server configuration before linking.', { httpStatus: 409 })
        }
        const uploadUrl = ctx.config.cloudSync.transport === 'approved'
          ? approvedCloudSyncReceiverUrl(ctx.config.cloudSync.receiverOrigin)
          : new URL('/v1/cloud/batches', base).toString()
        // Persist a stable key ID and disabled receiver before the network call.
        // A lost claim response can then be retried with the same exact identity.
        await callFunction(ctx.pool, 'bar_local.cloud_sync_config_set', [
          { value: auth.tokenHash, cast: 'text' },
          { value: auth.deviceId, cast: 'uuid' },
          { value: JSON.stringify({ enabled: false, receiver_url: uploadUrl, signing_key_id: keyId }), cast: 'jsonb' }
        ])
        let businessName = 'Local Bar'
        try {
          const bootstrap = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.query_dispatch', [
            { value: auth.tokenHash, cast: 'text' }, { value: auth.deviceId, cast: 'uuid' },
            { value: worker.authority_id, cast: 'uuid' }, { value: worker.authority_epoch, cast: 'bigint' },
            { value: 'bootstrap', cast: 'text' }, { value: '{}', cast: 'jsonb' }
          ])
          const data = bootstrap && isRecord(bootstrap.data) ? bootstrap.data : null
          const business = data && isRecord(data.business) ? data.business : null
          if (business && typeof business.name === 'string' && business.name.trim()) businessName = business.name.trim().slice(0, 120)
        } catch { /* The generic label is safer than broadening the caller's capability to read the whole Bar bootstrap. */ }
        const claimUrl = new URL('/v1/links/claim', base)
        let claim: Record<string, unknown>
        try {
          claim = await boundedFetchJson(claimUrl, {
            enrollment_code: enrollmentCode,
            key_id: keyId,
            authority_id: worker.authority_id,
            business_id: worker.business_id,
            outlet_id: auth.context.outlet_id,
            secret,
            business_name: businessName
          }, Math.min(ctx.config.cloudSync.requestTimeoutMs, 15000))
        } catch {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The owner receiver did not confirm this connection request. The local Bar remains unchanged and upload stays disabled; retry with the same code if it is still valid.', { httpStatus: 502 })
        }
        sendJson(res, 200, {
          ok: true,
          command: 'cloud-sync-owner-link',
          key_id: keyId,
          pending_approval: claim.pending_approval === true,
          enabled: false,
          message: 'The owner connection request was sent. Approve this Bar in Manager before enabling upload.'
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-sync/config') {
        requireCapability(auth, ADMIN_CAPABILITY)
        if (ctx.config.cloudSync.transport === 'approved' && auth.context.role !== 'owner') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the local Bar owner can change reporting settings.', { httpStatus: 403 })
        }
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['enabled', 'receiver_url', 'schedule_mode', 'daily_at', 'batch_limit', 'signing_key_id'])
        if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'enabled must be true or false.')
        }
        // Save only the fields the operator actually changed. Omitted keys keep
        // their committed value, so a partial form cannot silently clear the
        // receiver address, schedule, batch limit or signing key identifier.
        const config: Record<string, unknown> = {}
        if (body.enabled !== undefined) {
          config.enabled = body.enabled
        }
        if (body.receiver_url !== undefined) {
          const receiverUrl = body.receiver_url === null ? null : stringField(body, 'receiver_url', { max: 500 })
          if (receiverUrl !== null) {
            if (ctx.config.cloudSync.transport === 'approved' && !matchesApprovedCloudSyncReceiver(receiverUrl, ctx.config.cloudSync.receiverOrigin)) {
              throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The receiver must match the server-provisioned HTTPS endpoint.')
            }
            let parsed: URL
            try {
              parsed = new URL(receiverUrl)
            } catch {
              throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'receiver_url must be a valid http or https URL.')
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'receiver_url must use http or https.')
            }
            if (ctx.config.cloudSync.transport === 'local_test') {
              const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
              if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
                throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'The local_test transport only permits a loopback receiver URL.')
              }
            }
          }
          config.receiver_url = receiverUrl
        }
        if (body.schedule_mode !== undefined) {
          config.schedule_mode = enumeration(body.schedule_mode, 'schedule_mode', ['fifteen_minutes', 'daily'])
        }
        if (body.daily_at !== undefined) {
          config.daily_at = body.daily_at === null
            ? null
            : string(body.daily_at, 'daily_at', { min: 5, max: 5, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ })
        }
        if (body.batch_limit !== undefined) {
          const parsed = Number(body.batch_limit)
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
            throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'batch_limit must be a whole number between 1 and 1000.')
          }
          config.batch_limit = parsed
        }
        if (body.signing_key_id !== undefined) {
          config.signing_key_id = body.signing_key_id === null ? null : stringField(body, 'signing_key_id', { max: 120 })
        }
        const status = await callFunction<CloudSyncStatus>(ctx.pool, 'bar_local.cloud_sync_config_set', [
          { value: auth.tokenHash, cast: 'text' },
          { value: auth.deviceId, cast: 'uuid' },
          {
            value: JSON.stringify(config),
            cast: 'jsonb'
          }
        ])
        sendJson(res, 200, {
          ok: true,
          command: 'cloud-sync-config',
          status: cloudSyncStatusView(status, ctx.config.cloudSync.transport, Boolean(ctx.config.cloudSync.secret && ctx.config.cloudSync.secret.length >= 32), Boolean(ctx.config.cloudSync.receiverOrigin && ctx.config.cloudSync.keyId))
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/cloud-sync/run') {
        requireCapability(auth, ADMIN_CAPABILITY)
        assertNetworkPurpose(ctx, 'reporting', 'cloud_sync_upload')
        if (!options.cloudSync) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The cloud synchronisation worker is not available in this process.', { httpStatus: 503 })
        }
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['final'])
        if (body.final !== undefined && typeof body.final !== 'boolean') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'final must be true or false.')
        }
        req.setTimeout(0)
        res.setTimeout(0)
        const result = await options.cloudSync.runNow({ final: body.final === true, reason: 'admin_sync_now' })
        const detail = result.status_detail ?? null
        const { status_detail: _statusDetail, ...publicResult } = result
        sendJson(res, 200, {
          ok: result.status !== 'failed',
          command: 'cloud-sync-run',
          ...publicResult,
          status_detail: cloudSyncStatusView(detail, ctx.config.cloudSync.transport, Boolean(ctx.config.cloudSync.secret && ctx.config.cloudSync.secret.length >= 32), Boolean(ctx.config.cloudSync.receiverOrigin && ctx.config.cloudSync.keyId))
        }, correlationId)
        return true
      }

      if ((pathname === '/v1/admin/cloud-sync/licence/enroll' || pathname === '/v1/admin/cloud-sync/licence/revoke') && method === 'POST') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        if (auth.context.role !== 'owner') throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'Only the local Bar owner can manage licence enrollment.', { httpStatus: 403 })
        const licence = options.cloudSyncLicence
        const body = await readHttpJson(req, { limitBytes: 16384 })
        const enroll = pathname.endsWith('/enroll')
        if (!licence || (enroll && !licence.available)) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'Cloud Sync licence enrollment is unavailable under this configuration or policy.', { httpStatus: 503 })
        allowOnlyKeys(body, enroll ? ['consent', 'business_id', 'authority_id', 'authority_epoch', 'device_id', 'account']
          : ['consent', 'business_id', 'authority_id', 'authority_epoch', 'device_id'])
        const scope = await licenceAuthority(ctx, auth)
        if (!scope || body.consent !== true || body.business_id !== scope.business_id || body.authority_id !== scope.authority_id
          || body.authority_epoch !== scope.authority_epoch || body.device_id !== auth.deviceId) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Confirm the current Bar authority and paired device before managing licence enrollment.', { httpStatus: 409 })
        }
        const scopedDevice = { ...scope, device_id: auth.deviceId }
        try {
          if (!enroll) {
            const sessions = licence.sessionsForDevice(auth.deviceId)
            await licence.runForDevice(auth.deviceId, async () => {
              const status = await sessions.getStatus(scope)
              if (status.signed_in && status.local_owner_staff_id !== auth.context.staff_id) {
                throw new BarLocalError(BAR_LOCAL_ERROR_CODES.CAPABILITY_DENIED, 'This licence session belongs to another local owner.', { httpStatus: 403 })
              }
              if (status.signed_in && status.user_id) await sessions.clear(scope, status.user_id)
            })
            await audit(ctx, correlationId, 'admin.cloud_sync.licence_revoked_locally', scopedDevice, auth)
            sendJson(res, 200, { ok: true, licence_enrollment: { status: 'revoked', ...scopedDevice } }, correlationId)
            return true
          }
          const result = await licence.enroll({ consent: body.consent, scope: scopedDevice, account: body.account,
            actor: { role: auth.context.role, staff_id: auth.context.staff_id, device_id: auth.deviceId, capabilities: auth.context.capabilities },
            getAuthority: () => licenceAuthority(ctx, auth) })
          if (result.status === 'verified') await audit(ctx, correlationId, 'admin.cloud_sync.licence_enrolled', {
            ...scopedDevice, binding_id: result.binding_id
          }, auth)
          sendJson(res, 200, { ok: true, licence_enrollment: { ...result, ...scopedDevice } }, correlationId)
          return true
        } catch (error) { licenceWorkerError(error) }
      }

      if (pathname === '/v1/admin/entitlement/refresh' && method === 'POST') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        options.assertWriteAuthority?.()
        // The direct hosted route remains closed. Only a trusted, internally
        // composed Cloud Sync licence transport can service this operation.
        const transport = options.cloudSyncLicence?.transport
        if (!transport) assertNetworkPurpose(ctx, 'licence', 'sync_entitlement_grant')
        const sessions = options.cloudSyncLicence?.sessionsForDevice(auth.deviceId)
        if (!transport || !sessions) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The approved Cloud Sync licence transport and verified owner session are required.', { httpStatus: 503 })
        }
        if (!await options.cloudSyncLicence?.isAvailableFor(await licenceAuthority(ctx, auth))) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.SERVICE_UNAVAILABLE, 'The protected entitlement trust or licence authority is unavailable.', { httpStatus: 503 })
        }
        const body = await readHttpJson(req, { limitBytes: 1024 })
        allowOnlyKeys(body, ['delivery_id', 'request_digest'])
        const deliveryId = typeof body.delivery_id === 'string' ? body.delivery_id.toLowerCase() : ''
        const requestDigest = typeof body.request_digest === 'string' ? body.request_digest.toLowerCase() : ''
        if (!ENTITLEMENT_DELIVERY_UUID_RE.test(deliveryId) || !ENTITLEMENT_DELIVERY_DIGEST_RE.test(requestDigest)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Licence delivery needs its stable delivery_id and canonical request_digest.', { httpStatus: 400 })
        }
        const worker = createCloudSyncLicenceWorker({
          transport, supportedFeatures: ENTITLEMENT_FEATURES, sessions,
          getPolicy: () => ctx.config.networkPolicy,
          getAuthority: () => licenceAuthority(ctx, auth),
          installVerifiedGrant: async (_actor, grant) => {
            options.assertWriteAuthority?.()
            return activateEntitlementGrant(ctx.config, ctx.pool, { tokenHash: auth.tokenHash, deviceId: auth.deviceId }, grant)
          }
        })
        let outcome: Awaited<ReturnType<typeof worker.deliver>>
        try {
          outcome = await options.cloudSyncLicence!.runForDevice(auth.deviceId, () => worker.deliver({ actor: { role: auth.context.role, staff_id: auth.context.staff_id,
            device_id: auth.deviceId, capabilities: auth.context.capabilities }, delivery_id: deliveryId, request_digest: requestDigest }))
        } catch (error) { licenceWorkerError(error) }
        const result = outcome.entitlement
        await audit(ctx, correlationId, 'admin.entitlement.refreshed', {
          version: result.version, key_id: result.key_id, delivery_id: deliveryId, request_digest: requestDigest
        }, auth)
        sendJson(res, 200, {
          ok: true, delivery_id: deliveryId, request_digest: requestDigest, terms_digest: outcome.terms_digest,
          entitlement: { version: result.version, features: result.features, business_id: result.business_id, digest: result.digest },
          message: 'The signed licence grant was verified and installed.'
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/license' && method === 'GET') {
        const license = await callFunction<Record<string, unknown>>(ctx.pool, 'bar_local.service_license_status', [])
        sendJson(res, 200, { ok: true, license }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/entitlement' && method === 'GET') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const trust = await describeEntitlementTrust(ctx.config)
        const entitlement = await readEntitlementState(ctx.pool)
        const licenceSyncAvailable = await options.cloudSyncLicence?.isAvailableFor(await licenceAuthority(ctx, auth)) ?? false
        sendJson(res, 200, {
          ok: true,
          command: 'entitlement-status',
          licence_sync_available: licenceSyncAvailable,
          trust,
          entitlement,
          activation_available: trust.configured,
          message: trust.configured
            ? 'Offline owner add-on activation is available on this Bar service.'
            : 'Offline owner add-on activation is not available: the entitlement signing key has not been provisioned on this Bar service. Contact the vendor for the signed grant and pinned key.'
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/entitlement' && method === 'POST') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const body = await readJson(req, { limitBytes: 16384 })
        allowOnlyKeys(body, ['grant'])
        if (!isRecord(body.grant)) {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'Select a signed add-on grant file to activate.')
        }
        const result = await activateEntitlementGrant(ctx.config, ctx.pool, {
          tokenHash: auth.tokenHash,
          deviceId: auth.deviceId
        }, body.grant)
        sendJson(res, 200, {
          ok: true,
          command: 'entitlement-activate',
          activated: true,
          entitlement: { version: result.version, features: result.features, business_id: result.business_id },
          key_id: result.key_id,
          message: 'The signed add-on grant was verified and the local entitlement was updated.'
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/update') {
        requireCapability(auth, ADMIN_CAPABILITY)
        const schemaState = await readUpdateSchemaState(ctx)
        const trust = await describeUpdateTrust(ctx.config)
        const staged = await readStagedUpdate(ctx.config)
        const inbox = await listUpdateInbox(ctx.config).catch(() => null)
        const lastApply = await readLastUpdateReport(ctx.config)
        const lastFailure = await readLastUpdateFailure(ctx.config)
        const restartRequired = typeof lastApply?.version === 'string' && lastApply.version !== ctx.config.service.version
        const stagedPresent = staged.state === 'staged' && staged.staged !== null
        sendJson(res, 200, {
          ok: true,
          command: 'update-status',
          service_version: ctx.config.service.version,
          schema_version: schemaState.schemaVersion,
          schema_migration: schemaState.schemaMigration,
          contract_version: CONTRACT_VERSION,
          staging_dir: ctx.config.updates.stagingDir,
          inbox_dir: ctx.config.updates.inboxDir,
          install_dir: ctx.config.updates.installDir,
          apply_enabled: ctx.config.updates.applyEnabled,
          trust,
          inbox: inbox ? inbox.packages : [],
          inbox_truncated: inbox ? inbox.truncated : false,
          inbox_error: inbox ? null : 'The update inbox could not be read.',
          staged_state: staged.state,
          staged: staged.staged,
          staged_message: staged.message,
          staged_error_code: staged.error_code,
          lock_present: staged.lock_present,
          last_apply: lastApply,
          last_failure: lastFailure,
          restart_required: restartRequired,
          restart_scheduled: restartRequired && Boolean(options.requestRestart),
          status: staged.state === 'staged' ? 'staged' : staged.state === 'invalid' ? 'invalid' : 'idle',
          availability_checked: false,
          update_available: stagedPresent,
          automatic_install_supported: false,
          message: restartRequired
            ? (options.requestRestart ? 'The last update applied and the Bar service restart is scheduled.' : 'The last update applied, but the Bar service version has not changed yet. Restart the service from Windows Services before trading.')
            : staged.message
        }, correlationId)
        return true
      }

      if (pathname === '/v1/admin/update/stage') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['package', 'confirm'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'STAGE_UPDATE') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value STAGE_UPDATE.', { httpStatus: 400 })
        }
        const packageName = stringField(body, 'package', { max: 160 }) ?? ''
        const schemaState = await readUpdateSchemaState(ctx)
        if (schemaState.schemaVersion === null) {
          throw new BarLocalError(
            'UPDATE_SCHEMA_UNKNOWN' as BarLocalErrorCode,
            'The current local schema version could not be read, so update compatibility cannot be proven.',
            { httpStatus: 503 }
          )
        }
        await audit(ctx, correlationId, 'admin.update.stage_started', { package: packageName }, auth)
        try {
          const result = await stageUpdatePackage(ctx.config, {
            packageName,
            currentSchemaVersion: schemaState.schemaVersion,
            currentContractVersion: CONTRACT_VERSION
          }, { now })
          await audit(ctx, correlationId, 'admin.update.staged', {
            package: result.staged.package,
            version: result.staged.version,
            manifest_sha256: result.staged.manifest_sha256,
            signature_key_id: result.staged.signature_key_id,
            schema_version: schemaState.schemaVersion,
            contract_version: CONTRACT_VERSION
          }, auth)
          sendJson(res, 200, { ...result }, correlationId)
        } catch (error) {
          await audit(ctx, correlationId, 'admin.update.stage_failed', {
            package: packageName,
            error_code: error instanceof UpdateValidationError ? error.code : 'UPDATE_STAGE_FAILED',
            message: error instanceof Error ? error.message.slice(0, 500) : 'unknown staging failure'
          }, auth).catch(() => {})
          throw error
        }
        return true
      }

      if (pathname === '/v1/admin/update/apply') {
        requireCapability(auth, ADMIN_CAPABILITY)
        requireLoopback(req)
        const body = await readJson(req, { limitBytes: ctx.config.http.bodyLimitBytes })
        allowOnlyKeys(body, ['confirm', 'authorized_by', 'reason'])
        const confirm = stringField(body, 'confirm', { max: 40 })
        if (confirm !== 'APPLY_UPDATE') {
          throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'confirm must be the exact value APPLY_UPDATE.', { httpStatus: 400 })
        }
        const authorizedBy = stringField(body, 'authorized_by', { min: 3, max: 120 }) ?? ''
        const reason = stringField(body, 'reason', { min: 8, max: 500 }) ?? ''
        const schemaState = await readUpdateSchemaState(ctx)
        if (schemaState.schemaVersion === null) {
          throw new BarLocalError(
            'UPDATE_SCHEMA_UNKNOWN' as BarLocalErrorCode,
            'The current local schema version could not be read, so update compatibility cannot be proven.',
            { httpStatus: 503 }
          )
        }
        req.setTimeout(0)
        res.setTimeout(0)
        await audit(ctx, correlationId, 'admin.update.apply_started', {
          authorized_by: authorizedBy,
          reason,
          schema_version: schemaState.schemaVersion,
          contract_version: CONTRACT_VERSION
        }, auth)
        let checkpointPath: string | null = null
        try {
          const result = await applyUpdatePackage(ctx.config, {
            currentSchemaVersion: schemaState.schemaVersion,
            currentContractVersion: CONTRACT_VERSION,
            authorizedBy,
            reason
          }, {
            now,
            assertNoUnresolvedWork: () => assertNoUnresolvedUpdateWork(ctx),
            createCheckpoint: async (context, onCheckpointCreated) => {
              const authorityBefore = await readUpdateAuthorityIdentity(ctx)
              const report = await createBackupReport(ctx, `pre-update-${context.version}`)
              const verifiedCheckpoint = await verifyBackupPackage(report.backup.manifest_path)
              checkpointPath = report.backup.file_path
              const manifestInfo = await lstat(report.backup.manifest_path).catch(() => null)
              const packageInfo = await lstat(report.backup.file_path).catch(() => null)
              const manifestSha256 = await hashFile(report.backup.manifest_path)
              if (!manifestInfo?.isFile() || manifestInfo.isSymbolicLink()
                || !packageInfo?.isFile() || packageInfo.isSymbolicLink() || packageInfo.size <= 0
                || path.resolve(verifiedCheckpoint.backupPath) !== path.resolve(report.backup.file_path)
                || path.resolve(path.dirname(report.backup.file_path)) !== path.resolve(ctx.config.backup.dir)
                || path.resolve(path.dirname(report.backup.manifest_path)) !== path.resolve(ctx.config.backup.dir)
                || verifiedCheckpoint.manifest.file.name !== report.backup.file_name
                || verifiedCheckpoint.sha256.toLowerCase() !== report.backup.sha256.toLowerCase()
                || manifestSha256.toLowerCase() !== report.backup.manifest_sha256.toLowerCase()
                || verifiedCheckpoint.manifest.source.database !== ctx.config.db.database
                || report.source.database !== ctx.config.db.database) {
                throw new BackupToolError('BACKUP_TAMPERED', 'The encrypted pre-update checkpoint changed after creation. The update was stopped before changing installed files.')
              }
              onCheckpointCreated({ path: verifiedCheckpoint.backupPath, sha256: verifiedCheckpoint.sha256 })
              const authorityAfterBackup = await readUpdateAuthorityIdentity(ctx)
              assertSameUpdateAuthority(authorityBefore, authorityAfterBackup)
              await audit(ctx, correlationId, 'admin.update.checkpoint_created', {
                version: context.version,
                file_name: report.backup.file_name,
                sha256: verifiedCheckpoint.sha256,
                manifest_sha256: manifestSha256,
                source_database: verifiedCheckpoint.manifest.source.database,
                authority_id: authorityBefore.authority_id,
                authority_epoch: authorityBefore.authority_epoch,
                business_id: authorityBefore.business_id
              }, auth)
              const drill = await runRestoreDrill({
                config: ctx.config,
                fileName: verifiedCheckpoint.manifest.file.name,
                authorizedBy,
                reason: `Pre-update recovery verification: ${reason}`,
                now
              })
              const restoredAuthority = drill.verification.authority
              const drillChecksPass = drill.checks.total > 0 && drill.checks.failed === 0
                && drill.checks.passed === drill.checks.total
                && drill.verification.ok && drill.verification.status === 'verified'
                && drill.verification.failures.length === 0
                && drill.verification.checks.length > 0
                && drill.verification.checks.every((check) => check.status === 'pass')
              if (!drill.ok || drill.status !== 'verified'
                || drill.file_name !== verifiedCheckpoint.manifest.file.name
                || drill.manifest_name !== path.basename(report.backup.manifest_path)
                || drill.package.created_at !== verifiedCheckpoint.manifest.created_at
                || drill.package.bytes !== verifiedCheckpoint.manifest.file.bytes
                || drill.package.sha256.toLowerCase() !== verifiedCheckpoint.sha256.toLowerCase()
                || drill.package.plaintext_sha256.toLowerCase() !== verifiedCheckpoint.manifest.file.plaintext_sha256.toLowerCase()
                || drill.package.source_database !== ctx.config.db.database
                || drill.target.host !== '127.0.0.1' || drill.target.database !== 'bar_local_test_restore_drill'
                || !Number.isSafeInteger(drill.target.port) || drill.target.port < 1024
                || drill.target.port === ctx.config.db.port || drill.target.port === 5432
                || drill.cleanup.cluster_stopped !== true || drill.cleanup.data_removed !== true
                || !restoredAuthority
                || restoredAuthority.authority_id.toLowerCase() !== authorityBefore.authority_id
                || restoredAuthority.authority_epoch !== authorityBefore.authority_epoch
                || restoredAuthority.business_id.toLowerCase() !== authorityBefore.business_id
                || !drillChecksPass) {
                throw new BackupToolError('UPDATE_CHECKPOINT_RESTORE_REQUIRED', 'The exact encrypted pre-update checkpoint did not pass an isolated restore and authority check. No service update was applied.')
              }
              const authorityAfterDrill = await readUpdateAuthorityIdentity(ctx)
              assertSameUpdateAuthority(authorityBefore, authorityAfterDrill)
              const restoreProof = {
                status: 'verified' as const,
                file_name: drill.file_name,
                manifest_name: drill.manifest_name,
                checkpoint_sha256: drill.package.sha256,
                checkpoint_manifest_sha256: manifestSha256,
                source_database: drill.package.source_database,
                package_created_at: drill.package.created_at,
                started_at: drill.started_at,
                completed_at: drill.completed_at,
                evidence_path: drill.evidence_path,
                target_host: drill.target.host,
                target_port: drill.target.port,
                target_database: drill.target.database,
                cluster_stopped: drill.cleanup.cluster_stopped,
                data_removed: drill.cleanup.data_removed,
                authority_id: restoredAuthority.authority_id,
                authority_epoch: restoredAuthority.authority_epoch,
                business_id: restoredAuthority.business_id,
                checks: drill.checks
              }
              await audit(ctx, correlationId, 'admin.update.checkpoint_restore_verified', {
                version: context.version,
                file_name: drill.file_name,
                manifest_name: drill.manifest_name,
                checkpoint_sha256: drill.package.sha256,
                checkpoint_manifest_sha256: manifestSha256,
                evidence_path: drill.evidence_path,
                authority_id: restoreProof.authority_id,
                authority_epoch: restoreProof.authority_epoch,
                business_id: restoreProof.business_id,
                target: drill.target,
                checks: drill.checks,
                cluster_stopped: drill.cleanup.cluster_stopped,
                data_removed: drill.cleanup.data_removed
              }, auth)
              return {
                path: verifiedCheckpoint.backupPath,
                sha256: verifiedCheckpoint.sha256,
                manifestPath: report.backup.manifest_path,
                manifestSha256,
                restoreProof
              }
            }
          })
          await audit(ctx, correlationId, 'admin.update.applied', {
            authorized_by: authorizedBy,
            reason,
            version: result.version,
            installed_version: result.installed_version,
            applied_files: result.applied_files,
            checkpoint_path: result.checkpoint_path,
            checkpoint_sha256: result.checkpoint_sha256,
            checkpoint_restore: {
              status: result.checkpoint_restore.status,
              manifest_name: result.checkpoint_restore.manifest_name,
              manifest_sha256: result.checkpoint_restore.checkpoint_manifest_sha256,
              evidence_path: result.checkpoint_restore.evidence_path,
              authority_id: result.checkpoint_restore.authority_id,
              authority_epoch: result.checkpoint_restore.authority_epoch,
              business_id: result.checkpoint_restore.business_id,
              checks: result.checkpoint_restore.checks,
              cluster_stopped: result.checkpoint_restore.cluster_stopped,
              data_removed: result.checkpoint_restore.data_removed
            },
            signature_key_id: result.signature_key_id,
            staged_package_removed: result.staged_package_removed
          }, auth)
          if (options.requestRestart) {
            res.once('finish', () => {
              const timer = setTimeout(options.requestRestart!, 1000)
              timer.unref?.()
            })
          }
          sendJson(res, 200, { ...result }, correlationId)
        } catch (error) {
          await audit(ctx, correlationId, 'admin.update.apply_failed', {
            authorized_by: authorizedBy,
            reason,
            error_code: error instanceof UpdateValidationError ? error.code : 'UPDATE_APPLY_FAILED',
            message: error instanceof Error ? error.message.slice(0, 500) : 'unknown update failure',
            checkpoint_path: checkpointPath
          }, auth).catch(() => {})
          throw error
        }
        return true
      }

      return false
    } catch (error) {
      sendAdminError(res, error, correlationId)
      return true
    }
  }
}
