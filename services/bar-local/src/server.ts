import http from 'node:http'
import https from 'node:https'
import type { RequestListener } from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { lstat, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { drainRecoveryJobs, startRecoverySchedule } from './operations/recoveryJobs.js'
import { loadConfig } from './config.js'
import type { ServiceConfig } from './config.js'
import { createPool, closePool } from './db.js'
import type { JsonRecord } from './db.js'
import { createApp } from './app.js'
import type { CloudRecoveryAuthoritySignerProvider, CloudRecoveryPackageProvider } from './admin.js'
import { createCloudSyncController } from './operations/cloudSync.js'
import { createCloudRecoveryRuntimeProvider } from './operations/cloudRecoveryRuntime.js'
import type { CloudRecoverySchedulerInfrastructureV1 } from './operations/cloudRecoverySchedulerTransfer.js'
import { createCloudRecoverySchedulerTransferDependencies } from './operations/cloudRecoverySchedulerTransfer.js'
import { createCloudRecoveryServiceSessionProvider } from './operations/cloudRecoveryServiceSession.js'
import type { CloudRecoveryServiceSessionProviderV1 } from './operations/cloudRecoveryServiceSession.js'
import { createPostgresCloudRecoveryScheduleStore } from './operations/cloudRecoverySchedulePostgresStore.js'
import { createCloudRecoveryPackageCollectorV1 } from './operations/cloudRecoveryCollector.js'
import { createCloudRecoveryReadinessProvider, createCloudRecoveryScopeProvider, createExclusivePrimaryLeaseProvider, createFreshCheckpointTillCoverageVerifier } from './operations/cloudRecoveryLocalProviders.js'
import { createFileAuthoritySignerProvider } from './operations/cloudRecoveryAuthoritySigner.js'
import { createCheckpointSessionProvider, createCheckpointSessionStore } from './operations/cloudRecoveryCheckpointSession.js'
import type { CloudRecoveryCollectorOptionsV1 } from './operations/cloudRecoveryCollector.js'
import type { CloudRecoveryScopeV1 } from './operations/cloudRecovery.js'
import { createFailoverController } from './operations/failover.js'
import { checkDiskVolumes } from './operations/diskSpace.js'
export { DISK_CRITICAL_BYTES, DISK_WARNING_BYTES, classifyDiskVolumes } from './operations/diskSpace.js'
import type { OldPrimaryFencer } from './operations/failover.js'
import { connectPostgres } from './operations/replication.js'
import { demoteLegacyOwnerPackageCoverage, ensureOfflineCandidatePostgresStarted, readOfflineTillFreshnessCompletion, verifyOfflineFenceProof } from './operations/recoveryReplacement.js'

function stableServerJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableServerJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableServerJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export interface ServiceLogger {
  info?(record: JsonRecord): void
  error?(record: JsonRecord): void
}

export function createHttpServer(config: ServiceConfig, app: RequestListener): http.Server | https.Server {
  const server = config.http.tls
    ? https.createServer({
        key: readFileSync(config.http.tls.keyFile),
        cert: readFileSync(config.http.tls.certFile),
        minVersion: 'TLSv1.2'
      }, app)
    : http.createServer(app)
  server.requestTimeout = config.http.requestTimeoutMs
  server.headersTimeout = Math.min(config.http.requestTimeoutMs, 15000)
  server.keepAliveTimeout = 5000
  server.maxHeadersCount = 50
  return server
}

async function verifyPendingCandidateProof(config: ServiceConfig): Promise<void> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['fenced_reconciliation', 'activation_pending', 'activated'].includes(candidate.state) || !candidate.activation_proof_sha256) {
    throw new Error('A persisted activation proof and authenticated candidate marker are required before PostgreSQL startup.')
  }
  const proofPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const info = await lstat(proofPath)
  if (!info.isFile() || info.isSymbolicLink() || (await realpath(proofPath)).toLowerCase() !== proofPath.toLowerCase()) {
    throw new Error('The persisted provider proof is linked or is not a regular file. Candidate PostgreSQL was not started.')
  }
  const bytes = await readFile(proofPath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const proof: unknown = JSON.parse(bytes.toString('utf8'))
  const verified = await verifyOfflineFenceProof(config, candidate, proof)
  if (digest !== candidate.activation_proof_sha256 || verified.sha256 !== candidate.activation_proof_sha256) {
    throw new Error('The pending provider proof does not match the authenticated candidate marker. Candidate PostgreSQL was not started.')
  }
}

/** Verify the connected staged database itself before exposing the isolated
 * recovery-status listener. The SQL fence on the copied authority is not a
 * substitute for an external old-host/storage fence proof. */
async function verifyReplacementCandidate(config: ServiceConfig): Promise<void> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['staged', 'fenced_reconciliation', 'activation_pending'].includes(candidate.state) || !config.recovery?.replacementCandidateMode) {
    throw new Error('A valid staged or activation-pending replacement manifest is required before this process may open a database connection.')
  }
  await demoteLegacyOwnerPackageCoverage(config)
  const dataDir = path.resolve(candidate.candidate_data_dir)
  let restoreReport: Record<string, unknown>
  try {
    const reportBytes = await readFile(path.join(dataDir, '.bar-recovery', 'restore-report.json'))
    if (createHash('sha256').update(reportBytes).digest('hex') !== candidate.restore_report_sha256) throw new Error('Restore-report digest differs from the authenticated candidate marker.')
    const parsed: unknown = JSON.parse(reportBytes.toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Restore report is not an object.')
    restoreReport = parsed as Record<string, unknown>
  } catch (error) {
    throw new Error(`The staged candidate restore report is unavailable or invalid: ${error instanceof Error ? error.message : 'unknown report error'}. No HTTP listener was opened.`)
  }
  if (restoreReport.verified !== true
    || restoreReport.candidate_id !== candidate.candidate_id
    || restoreReport.isolation_mode !== 'loopback_readonly_pause'
    || restoreReport.live_data_changed !== false
    || restoreReport.system_identifier !== candidate.candidate_system_identifier
    || restoreReport.business_id !== candidate.business_id
    || restoreReport.authority_id !== candidate.authority_id
    || Number(restoreReport.authority_epoch) !== candidate.authority_epoch
    || restoreReport.external_assets !== candidate.external_assets) {
    throw new Error('The staged candidate restore report does not attest the manifest identity and recovery coverage. No HTTP listener was opened.')
  }
  const reportCoverageMatches = restoreReport.device_journals === candidate.device_journals
    && restoreReport.pending_operations === candidate.pending_operations
  const postRestoreCompletionRequired = restoreReport.device_journals === 'unknown' && restoreReport.pending_operations === 'unknown'
    && candidate.device_journals === 'reconciled' && candidate.pending_operations === 'reconciled'
  if (!reportCoverageMatches && !(postRestoreCompletionRequired && await readOfflineTillFreshnessCompletion(config, candidate))) {
    throw new Error('Candidate till coverage is not backed by the unchanged restore report or a valid append-only device-freshness completion. No HTTP listener was opened.')
  }
  const client = await connectPostgres(config.replication.adminDatabaseUrl!, 'bar-local-recovery-candidate-identity')
  try {
    const row = (await client.query(`
      SELECT current_setting('data_directory') AS data_directory,
             current_setting('port')::int AS port,
             current_database() AS database_name,
             current_setting('transaction_read_only') AS transaction_read_only,
             pg_is_in_recovery() AS in_recovery,
             (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
             bar_local.service_authority() AS authority
    `)).rows[0]
    if (!row || typeof row.data_directory !== 'string'
      || path.resolve(row.data_directory).toLowerCase() !== dataDir.toLowerCase()
      || Number(row.port) !== candidate.candidate_port
      || row.database_name !== candidate.candidate_database
      || String(row.system_identifier) !== candidate.candidate_system_identifier
      || !row.authority || typeof row.authority !== 'object') {
      throw new Error('The connected PostgreSQL instance does not match the authenticated isolated candidate identity. No HTTP listener was opened.')
    }
    const authority = row.authority as Record<string, unknown>
    if (authority.authority_id !== candidate.authority_id || authority.business_id !== candidate.business_id) {
      throw new Error('The restored database authority identity does not match the authenticated candidate manifest. No HTTP listener was opened.')
    }
    const epoch = Number(authority.authority_epoch)
    const isolatedReadOnly = row.in_recovery === true && row.transaction_read_only === 'on' && epoch === candidate.authority_epoch
    const promotedButPending = ['fenced_reconciliation', 'activation_pending'].includes(candidate.state)
      && row.in_recovery === false && row.transaction_read_only === 'off'
      && (candidate.state === 'fenced_reconciliation' ? epoch === candidate.authority_epoch
        : (epoch === candidate.authority_epoch || epoch === candidate.authority_epoch + 1))
    if (!isolatedReadOnly && !promotedButPending) {
      throw new Error('The candidate is not in the exact paused state or proof-bound activation-pending state. No HTTP listener was opened.')
    }
    if (candidate.state === 'activation_pending' || candidate.state === 'fenced_reconciliation') {
      await verifyPendingCandidateProof(config)
    }
  } finally {
    await client.end()
  }
}

/** Activated markers are operational only when both the local provider proof
 * and the database's one-time authority-epoch receipt agree exactly. */
async function verifyActivatedReplacementCandidate(config: ServiceConfig): Promise<void> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || candidate.state !== 'activated' || config.recovery?.replacementCandidateMode) {
    throw new Error('An authenticated activated replacement candidate is required before opening its operational listener.')
  }
  const proofPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const reportBytes = await readFile(path.join(candidate.candidate_data_dir, '.bar-recovery', 'restore-report.json'))
  if (createHash('sha256').update(reportBytes).digest('hex') !== candidate.restore_report_sha256) throw new Error('The activated candidate restore report no longer matches its authenticated marker. Operational routes remain closed.')
  const report: unknown = JSON.parse(reportBytes.toString('utf8'))
  if (!report || typeof report !== 'object' || Array.isArray(report)
    || (report as Record<string, unknown>).verified !== true
    || (report as Record<string, unknown>).candidate_id !== candidate.candidate_id
    || (report as Record<string, unknown>).system_identifier !== candidate.candidate_system_identifier
    || (report as Record<string, unknown>).business_id !== candidate.business_id
    || (report as Record<string, unknown>).authority_id !== candidate.authority_id
    || Number((report as Record<string, unknown>).authority_epoch) !== candidate.authority_epoch
    || JSON.stringify((report as Record<string, unknown>).outlet_ids ?? []) !== JSON.stringify([...candidate.outlet_ids].sort())
    || (report as Record<string, unknown>).external_assets !== candidate.external_assets) {
    throw new Error('The activated candidate has no matching verified restore report. Operational routes remain closed.')
  }
  if (candidate.device_journals !== 'reconciled' || candidate.pending_operations !== 'reconciled') {
    throw new Error('The activated candidate marker lacks complete till and pending-operation coverage. Operational routes remain closed.')
  }
  const freshnessCompletion = await readOfflineTillFreshnessCompletion(config, candidate)
  const proofBytes = await readFile(proofPath)
  const proofInput: unknown = JSON.parse(proofBytes.toString('utf8'))
  const digest = createHash('sha256').update(proofBytes).digest('hex')
  const verified = await verifyOfflineFenceProof(config, candidate, proofInput)
  if (!candidate.activation_proof_sha256 || digest !== candidate.activation_proof_sha256 || verified.sha256 !== candidate.activation_proof_sha256) {
    throw new Error('The activated candidate marker and provider proof do not match. Operational routes remain closed.')
  }
  const client = await connectPostgres(config.replication.adminDatabaseUrl!, 'bar-local-recovery-activated-identity')
  try {
    const row = (await client.query(`SELECT current_setting('data_directory') AS data_directory,
        current_setting('port')::int AS port, current_database() AS database_name,
        current_setting('transaction_read_only') AS read_only, pg_is_in_recovery() AS in_recovery,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
        bar_local.service_authority() AS authority,
        (SELECT array_agg(id::text ORDER BY id::text) FROM bar_local.outlets WHERE business_id = (bar_local.service_authority()->>'business_id')::uuid) AS outlet_ids`)).rows[0]
    const authority = row?.authority && typeof row.authority === 'object' ? row.authority as Record<string, unknown> : null
    if (!row || path.resolve(String(row.data_directory)).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(row.port) !== candidate.candidate_port || row.database_name !== candidate.candidate_database
      || row.read_only !== 'off' || row.in_recovery !== false
      || String(row.system_identifier) !== candidate.candidate_system_identifier
      || !authority || authority.authority_id !== candidate.authority_id || authority.business_id !== candidate.business_id
      || Number(authority.authority_epoch) !== candidate.authority_epoch + 1
      || JSON.stringify(row.outlet_ids ?? []) !== JSON.stringify([...candidate.outlet_ids].sort())) {
      throw new Error('The activated PostgreSQL identity or exact promoted authority epoch does not match. Operational routes remain closed.')
    }
    const receipt = (await client.query(`SELECT proof_id::text, proof_sha256, promoted_authority_epoch, evidence
      FROM bar_local.recovery_replacement_proofs
      WHERE candidate_id = $1::uuid AND authority_id = $2::uuid`, [candidate.candidate_id, candidate.authority_id])).rows
    if (receipt.length !== 1 || receipt[0].proof_id !== verified.proof.proof_id
      || receipt[0].proof_sha256 !== candidate.activation_proof_sha256
      || Number(receipt[0].promoted_authority_epoch) !== candidate.authority_epoch + 1
      || !receipt[0].evidence || typeof receipt[0].evidence !== 'object'
      || (receipt[0].evidence as Record<string, unknown>).device_freshness_completion_sha256 !== freshnessCompletion.sha256
      || stableServerJson((receipt[0].evidence as Record<string, unknown>).device_freshness_proofs) !== stableServerJson(freshnessCompletion.record.device_freshness_proofs)
      || (receipt[0].evidence as Record<string, unknown>).device_freshness_final_primary_lsn !== freshnessCompletion.record.final_primary_lsn) {
      throw new Error('The database has no matching one-time provider-proof promotion receipt. Operational routes remain closed.')
    }
  } finally {
    await client.end()
  }
}

export interface DatabaseWatchdogSnapshot {
  state: 'up' | 'down' | 'restarting' | 'disabled'
  attempts: number
  last_check_at: string | null
  last_started_at: string | null
  last_error_code: string | null
  disk: {
    state: 'ok' | 'warning' | 'critical' | 'unknown'
    free_bytes: number | null
    backup_state: 'ok' | 'warning' | 'critical' | 'unknown'
    backup_free_bytes: number | null
    volumes: Array<{ kind: 'database' | 'backup'; dir: string; drive: string | null; free_bytes: number | null; state: 'ok' | 'warning' | 'critical' | 'unknown' }>
    checked_at?: string
  }
}

export interface DatabaseWatchdogOptions {
  enabled: boolean
  ping: () => Promise<void>
  diskCheck: () => Promise<DatabaseWatchdogSnapshot['disk']>
  logger?: ServiceLogger | null
  intervalMs?: number
}

/**
 * Monitors the local PostgreSQL cluster and disk pressure. It deliberately
 * never starts/stops PostgreSQL itself: Windows SCM owns service restart
 * (failure recovery configured by the installer), so an intentional
 * maintenance stop or a failover fence is never overridden from inside the
 * Bar service. The watchdog only observes, reports state through
 * /v1/health/live, and samples disk space on the same tick so low space
 * warns long before writes fail.
 */
export function createDatabaseWatchdog(options: DatabaseWatchdogOptions) {
  const logger = options.logger ?? null
  const intervalMs = options.intervalMs ?? 5000
  let state: DatabaseWatchdogSnapshot['state'] = options.enabled ? 'down' : 'disabled'
  let attempts = 0
  let lastCheckAt: string | null = null
  let lastStartedAt: string | null = null
  let lastErrorCode: string | null = null
  let disk: DatabaseWatchdogSnapshot['disk'] = { state: 'unknown', free_bytes: null, backup_state: 'unknown', backup_free_bytes: null, volumes: [] }
  let checking = false
  let stopped = false
  let downLogged = false

  const snapshot = (): DatabaseWatchdogSnapshot => ({
    state,
    attempts,
    last_check_at: lastCheckAt,
    last_started_at: lastStartedAt,
    last_error_code: lastErrorCode,
    disk,
  })

  const tick = async (): Promise<void> => {
    if (checking || stopped) return
    checking = true
    try {
      disk = await options.diskCheck().catch(() => disk)
      await options.ping()
      lastCheckAt = new Date().toISOString()
      if (state !== 'up') {
        if (state === 'down') logger?.info?.({ event: 'database.watchdog_recovered' })
        state = 'up'
        downLogged = false
        lastErrorCode = null
      }
    } catch (error) {
      lastCheckAt = new Date().toISOString()
      const code = (error as { code?: unknown } | null)?.code
      lastErrorCode = typeof code === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(code) ? code : 'DATABASE_UNREACHABLE'
      if (options.enabled) {
        if (!downLogged) {
          logger?.error?.({ event: 'database.watchdog_down', error_code: lastErrorCode })
          downLogged = true
        }
        state = 'down'
      }
    } finally {
      checking = false
    }
  }

  const timer = setInterval(() => { void tick() }, intervalMs)
  timer.unref?.()
  void tick()
  return {
    snapshot,
    tick,
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}


export interface StartServerOptions {
  config?: ServiceConfig
  logger?: ServiceLogger
  port?: number
  requestRestart?: (() => void) | null
  /** Optional protected key-store dependency; no default signer or key is created. */
  cloudRecoveryAuthority?: CloudRecoveryAuthoritySignerProvider | null
  /** Optional service-side collector; absent until all recovery domains can be proven complete. */
  cloudRecoveryPackages?: CloudRecoveryPackageProvider | null
  /**
   * Optional protected collection providers used to construct the built-in
   * package collector. Every callback is trusted service-bootstrap code; no
   * token, watermark attestor, lease or filesystem path is accepted over IPC.
   * The normal service entrypoint supplies none, so automatic backup remains
   * unavailable until the complete recovery trust chain is provisioned.
   */
  cloudRecoveryCollection?: Omit<CloudRecoveryCollectorOptionsV1, 'config' | 'pool' | 'readScope'> | null
  /** Service-identity protected owner session store; no renderer credential reaches this provider. */
  cloudRecoverySessions?: CloudRecoveryServiceSessionProviderV1 | null
  /**
   * Optional host/storage fencing infrastructure supplied only by trusted
   * service bootstrap. Renderer, environment and HTTP input cannot replace it.
   */
  failoverFencer?: OldPrimaryFencer | null
  /**
   * Optional machine-protected dependencies supplied only by trusted service
   * bootstrap. The durable PostgreSQL store is attached here; renderer/HTTP
   * inputs never participate. No default hosted or recovery credentials exist.
   */
  cloudRecoveryScheduler?: CloudRecoverySchedulerInfrastructureV1 | null
}

export async function startServer(options: StartServerOptions = {}) {
  const config = options.config ?? loadConfig()
  // Never enable witness failover from configuration alone. The trusted
  // provider must fence both the former host and its storage and verify the
  // signed proof. The ordinary service entrypoint does not inject this
  // provider, so witness mode remains closed by default.
  if (config.failover.mode === 'witness') {
    const fencer = options.failoverFencer
    if (!fencer || typeof fencer.fence !== 'function' || typeof fencer.verify !== 'function') {
      throw new Error('Witness automatic failover is unavailable: trusted service bootstrap must provide an independently verifiable host, power and storage fencer. Use the separately controlled recovery procedure.')
    }
  }
  const logger = options.logger ?? console
  const port = options.port ?? config.http.port
  const replacementCandidate = config.recovery?.replacementCandidate
  if (replacementCandidate) {
    // Start only the data directory authenticated by the durable candidate
    // marker. The helper rejects links, unsupported clusters and missing markers.
    if (replacementCandidate.state !== 'staged') await verifyPendingCandidateProof(config)
    if (replacementCandidate.state === 'activated') {
      const reportBytes = await readFile(path.join(replacementCandidate.candidate_data_dir, '.bar-recovery', 'restore-report.json'))
      if (createHash('sha256').update(reportBytes).digest('hex') !== replacementCandidate.restore_report_sha256) {
        throw new Error('The activated candidate report changed; PostgreSQL was not started and operational routes remain closed.')
      }
      const report: unknown = JSON.parse(reportBytes.toString('utf8'))
      if (!report || typeof report !== 'object' || Array.isArray(report)
        || (report as Record<string, unknown>).candidate_id !== replacementCandidate.candidate_id
        || replacementCandidate.device_journals !== 'reconciled'
        || replacementCandidate.pending_operations !== 'reconciled') {
        throw new Error('The activated candidate has no authenticated complete till-coverage marker; PostgreSQL was not started and operational routes remain closed.')
      }
      await readOfflineTillFreshnessCompletion(config, replacementCandidate)
    }
    await ensureOfflineCandidatePostgresStarted(config)
    if (replacementCandidate.state === 'activated') await verifyActivatedReplacementCandidate(config)
    else await verifyReplacementCandidate(config)
  }
  const pool = createPool(config)
  const databaseWatchdog = createDatabaseWatchdog({
    // Monitor-only: Windows SCM owns PostgreSQL restart (installer failure
    // recovery), so a maintenance stop or failover fence is never overridden.
    enabled: !config.training
      && !config.recovery?.replacementCandidateMode
      && config.failover.role === 'primary',
    ping: async () => {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('database ping timed out')), 3000)),
      ])
    },
    diskCheck: () => checkDiskVolumes([
      { kind: 'database', dir: config.replication.pgDataDir },
      // WAL usually lives inside pgDataDir; sampling pg_wal too catches a
      // relocated/junctioned WAL volume on its own filesystem.
      { kind: 'database', dir: path.join(config.replication.pgDataDir, 'pg_wal') },
      { kind: 'backup', dir: config.backup.dir },
    ]),
    logger,
  })
  const cloudRecoveryScope = createCloudRecoveryScopeProvider(pool)
  const cloudRecoveryLease = createExclusivePrimaryLeaseProvider(pool)
  // A separately provisioned Ed25519 signer and root-issued certificate. It is
  // never generated or exported here; missing or invalid files stay unavailable.
  const cloudRecoveryAuthority = options.cloudRecoveryAuthority
    ?? (config.cloudRecovery.signerKeyFile && config.cloudRecovery.signerCertificateFile
      ? createFileAuthoritySignerProvider({
          keyFile: config.cloudRecovery.signerKeyFile,
          certificateFile: config.cloudRecovery.signerCertificateFile,
          issuerRootPublicKeyFile: config.cloudRecovery.issuerRootPublicKeyFile
        })
      : null)
  // Owner-enabled, scoped, expiring and revocable service session used only to
  // list this Bar's registered till checkpoints. It is sealed with the backup key.
  const cloudRecoveryCheckpointSessions = createCheckpointSessionProvider({
    config,
    pool,
    store: createCheckpointSessionStore(config)
  })
  const maxTillCheckpointAgeMs = 30 * 60_000
  const cloudRecoveryCollection = options.cloudRecoveryCollection === undefined
    ? {
        getCheckpointSession: (scope: CloudRecoveryScopeV1) => cloudRecoveryCheckpointSessions.get(scope),
        verifyCurrentTillWatermarks: createFreshCheckpointTillCoverageVerifier(),
        assertPrimaryLease: (scope: CloudRecoveryScopeV1) => cloudRecoveryLease.assertHeld(scope),
        maxTillCheckpointAgeMs
      }
    : options.cloudRecoveryCollection
  const cloudRecoveryPackages = options.cloudRecoveryPackages ?? (cloudRecoveryCollection
    ? createCloudRecoveryPackageCollectorV1({
      ...cloudRecoveryCollection,
      config,
      pool,
      readScope: cloudRecoveryScope,
      assertPrimaryLease: cloudRecoveryCollection.assertPrimaryLease
        ?? ((scope: CloudRecoveryScopeV1) => cloudRecoveryLease.assertHeld(scope))
    })
    : null)
  const failover = createFailoverController({
    config,
    pool,
    logger,
    dependencies: options.failoverFencer ? { oldPrimaryFencer: options.failoverFencer } : undefined
  })
  const cloudSync = createCloudSyncController({ config, pool, logger, writeGate: failover.gate })
  const cloudRecoverySessions = options.cloudRecoverySessions ?? (config.cloudRecovery.projectOrigin
    && config.cloudRecovery.publishableKey && config.backup.keyConfigured
    ? createCloudRecoveryServiceSessionProvider(config)
    : null)
  // Use only the owner session protected for this service identity. Even a
  // trusted scheduler dependency cannot substitute an Electron/renderer JWT.
  const cloudRecoveryReadiness = createCloudRecoveryReadinessProvider({
    config,
    sessions: cloudRecoverySessions,
    packages: cloudRecoveryPackages,
    authority: cloudRecoveryAuthority,
    leaseAvailable: true,
    freshCheckpointCoverage: true
  })
  // F42: the cloud-recovery scheduler performs background internet egress;
  // it runs only under the 'full' network policy.
  const cloudRecoveryScheduler = options.cloudRecoveryScheduler && cloudRecoverySessions
    && cloudRecoveryPackages && cloudRecoveryAuthority && config.networkPolicy === 'full'
    ? createCloudRecoverySchedulerTransferDependencies({
      config,
      packages: cloudRecoveryPackages,
      authority: cloudRecoveryAuthority,
      sessions: cloudRecoverySessions,
      infrastructure: {
        interval_ms: options.cloudRecoveryScheduler.interval_ms,
        ...(options.cloudRecoveryScheduler.now ? { now: options.cloudRecoveryScheduler.now } : {})
      },
      localAuthority: {
        getScope: cloudRecoveryScope,
        getReadiness: cloudRecoveryReadiness,
        tryAcquirePrimaryLease: (scope: CloudRecoveryScopeV1) => cloudRecoveryLease.tryAcquire(scope)
      }
    })
    : null
  const cloudRecoveryScheduleStore = createPostgresCloudRecoveryScheduleStore(pool)
  const cloudRecoveryRuntime = createCloudRecoveryRuntimeProvider(cloudRecoveryScheduler
    ? { ...cloudRecoveryScheduler, store: cloudRecoveryScheduleStore }
    : undefined)
  const cloudRecoveryAutomaticUpload = cloudRecoveryRuntime.getStatus()
  const app = createApp({ config, pool, logger, cloudSync, failover,
    cloudRecoveryAuthority,
    cloudRecoveryPackages,
    cloudRecoverySessions,
    cloudRecoveryCheckpointSessions,
    cloudRecoveryRuntime,
    cloudRecoveryCutoffs: cloudRecoveryScheduleStore,
    databaseWatchdog,
    requestRestart: options.requestRestart })
  const server = createHttpServer(config, app)
  const listenHost = config.recovery?.replacementCandidateMode ? '127.0.0.1' : config.http.host
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, listenHost, () => {
      server.off('error', reject)
      resolve()
    })
  })
  // §5 item 5: licence-only/offline Bars must not schedule reporting work.
  // The worker also re-gates run()/start() itself (cloudSync.ts); this keeps
  // the scheduler unarmed at the composition root too.
  if (!config.recovery?.replacementCandidateMode && config.networkPolicy !== 'offline') cloudSync.start()
  if (!config.recovery?.replacementCandidateMode) failover.start()
  let cloudRecoveryStart: ReturnType<typeof cloudRecoveryRuntime.start> | null = null
  if (!config.recovery?.replacementCandidateMode && cloudRecoveryScheduler) {
    cloudRecoveryStart = cloudRecoveryRuntime.start()
    void cloudRecoveryStart.then((status) => logger.info?.({
      event: 'cloud_recovery.scheduler_status',
      status: status.status,
      scheduler_started: status.scheduler_started,
      automatic_backup: status.automatic_backup,
      missing_primitives: status.missing_primitives,
      next_due_at: status.next_due_at ?? null,
      last_recoverable_at: status.last_recoverable_at ?? null,
      last_error: status.last_error ?? null
    })).catch((error: unknown) => logger.error?.({
      event: 'cloud_recovery.scheduler_start_failed',
      error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown startup error'
    }))
  }
  const stopRecoverySchedule = config.recovery?.replacementCandidateMode ? () => {} : startRecoverySchedule(config, logger)
  const address = server.address()
  logger.info?.({
    event: 'service.started',
    host: listenHost,
    port: typeof address === 'object' && address ? address.port : port,
    tls: Boolean(config.http.tls),
    version: config.service.version,
    failover_mode: config.failover.mode,
    failover_role: config.failover.role,
    write_gate_open: failover.gate.allowWrites(),
    cloud_recovery_automatic_upload: cloudRecoveryAutomaticUpload
  })
  return {
    server,
    pool,
    config,
    address,
    failover,
    cloudRecoveryAutomaticUpload,
    async close(): Promise<void> {
      databaseWatchdog.stop()
      stopRecoverySchedule()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeIdleConnections?.()
      await closed
      if (cloudRecoveryStart) await cloudRecoveryStart.catch(() => undefined)
      if (!config.recovery?.replacementCandidateMode) {
        try {
          const cutoff = await cloudRecoveryScheduleStore.enqueueShutdownCutoff()
          const shutdownDeadline = Date.now() + 5_000
          let pendingCount = await cloudRecoveryScheduleStore.pendingCutoffCount(cutoff.scope)
          let lastStatus: Awaited<ReturnType<typeof cloudRecoveryRuntime.runDueNow>> | null = null
          let timedOut = false
          logger.info?.({ event: 'cloud_recovery.shutdown_cutoff_enqueued', trigger_id: cutoff.trigger_id,
            request_id: cutoff.request_id, commit_sequence: cutoff.commit_sequence, state: cutoff.state,
            protection_claimed: false })
          while (pendingCount > 0 && cloudRecoveryRuntime.getStatus().scheduler_started && Date.now() < shutdownDeadline) {
            let timeout: NodeJS.Timeout | undefined
            const remainingMs = Math.max(1, shutdownDeadline - Date.now())
            const bounded = await Promise.race([
              cloudRecoveryRuntime.runDueNow().then(status => ({ completed: true as const, status })),
              new Promise<{ completed: false }>(resolve => { timeout = setTimeout(() => resolve({ completed: false }), remainingMs) })
            ])
            if (timeout) clearTimeout(timeout)
            if (!bounded.completed) { timedOut = true; break }
            lastStatus = bounded.status
            pendingCount = await cloudRecoveryScheduleStore.pendingCutoffCount(cutoff.scope)
            if (lastStatus.last_error) break
          }
          const shutdownCutoffAcked = pendingCount === 0
          logger.info?.({ event: shutdownCutoffAcked ? 'cloud_recovery.shutdown_cutoff_acknowledged' : 'cloud_recovery.shutdown_cutoff_pending',
            trigger_id: cutoff.trigger_id, request_id: cutoff.request_id, pending_cutoff_count: pendingCount,
            attempt_timed_out: timedOut, scheduler_status: lastStatus?.status ?? cloudRecoveryRuntime.getStatus().status,
            last_recoverable_at: lastStatus?.last_recoverable_at ?? cloudRecoveryRuntime.getStatus().last_recoverable_at ?? null,
            protection_claimed: false })
        } catch (error) {
          logger.error?.({ event: 'cloud_recovery.shutdown_cutoff_pending',
            error: error instanceof Error ? error.message.slice(0, 500) : 'The durable shutdown cutoff could not be confirmed.',
            protection_claimed: false })
        }
      }
      await cloudRecoveryRuntime.stop({ waitForCurrentRun: false })
      if (!config.recovery?.replacementCandidateMode) await cloudSync.stop()
      await drainRecoveryJobs()
      await failover.stop()
      await closePool(pool)
    }
  }
}

const entry = process.argv[1]
const isEntryPoint = Boolean(entry) && import.meta.url === pathToFileURL(entry as string).href

if (isEntryPoint) {
  let running: Awaited<ReturnType<typeof startServer>> | undefined
  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    console.info(JSON.stringify({ event: 'service.stopping', signal }))
    try {
      await running?.close()
      process.exitCode = 0
    } catch (error) {
      console.error(JSON.stringify({ event: 'service.stop_failed', message: error instanceof Error ? error.message : String(error) }))
      process.exitCode = 1
    }
  }
  process.on('SIGINT', () => { void shutdown('SIGINT') })
  process.on('SIGTERM', () => { void shutdown('SIGTERM') })
  try {
    running = await startServer({
      requestRestart: () => { void shutdown('UPDATE_APPLY') },
      // Cadence only. Scope, lease, readiness and collector proofs are built by
      // the service; the scheduler stays disabled until readiness is complete.
      cloudRecoveryScheduler: { interval_ms: 15 * 60_000 }
    })
  } catch (error) {
    console.error(JSON.stringify({ event: 'service.start_failed', message: error instanceof Error ? error.message : String(error) }))
    process.exitCode = 1
  }
}
