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
import { createFailoverController } from './operations/failover.js'
import { connectPostgres } from './operations/replication.js'
import { demoteLegacyOwnerPackageCoverage, ensureOfflineCandidatePostgresStarted, verifyOfflineFenceProof } from './operations/recoveryReplacement.js'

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
    || restoreReport.external_assets !== candidate.external_assets
    || restoreReport.device_journals !== candidate.device_journals
    || restoreReport.pending_operations !== candidate.pending_operations) {
    throw new Error('The staged candidate restore report does not attest the manifest identity and recovery coverage. No HTTP listener was opened.')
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
    || (report as Record<string, unknown>).external_assets !== candidate.external_assets
    || (report as Record<string, unknown>).device_journals !== candidate.device_journals
    || (report as Record<string, unknown>).pending_operations !== candidate.pending_operations) {
    throw new Error('The activated candidate has no matching verified restore report. Operational routes remain closed.')
  }
  if ((report as Record<string, unknown>).latest_device_watermarks_proven !== true) {
    throw new Error('The activated replacement predates independent latest-till watermark proof. No operational listener was opened; preserve the candidate and complete an independently verified replacement recovery.')
  }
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
    const receipt = (await client.query(`SELECT proof_id::text, proof_sha256, promoted_authority_epoch
      FROM bar_local.recovery_replacement_proofs
      WHERE candidate_id = $1::uuid AND authority_id = $2::uuid`, [candidate.candidate_id, candidate.authority_id])).rows
    if (receipt.length !== 1 || receipt[0].proof_id !== verified.proof.proof_id
      || receipt[0].proof_sha256 !== candidate.activation_proof_sha256
      || Number(receipt[0].promoted_authority_epoch) !== candidate.authority_epoch + 1) {
      throw new Error('The database has no matching one-time provider-proof promotion receipt. Operational routes remain closed.')
    }
  } finally {
    await client.end()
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
}

export async function startServer(options: StartServerOptions = {}) {
  const config = options.config ?? loadConfig()
  // The software contracts remain uncommissioned: there is no independently
  // verifiable host/power/storage fencer or physical evidence that an old
  // primary cannot commit. Refuse witness mode before connecting or listening.
  if (config.failover.mode === 'witness') {
    throw new Error('Witness automatic failover is unavailable until an independently verifiable host, power and storage fencer is configured and physically qualified. Use the separately controlled recovery procedure.')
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
        || (report as Record<string, unknown>).latest_device_watermarks_proven !== true) {
        throw new Error('The activated candidate has no independently proven latest till watermark; PostgreSQL was not started and operational routes remain closed.')
      }
    }
    await ensureOfflineCandidatePostgresStarted(config)
    if (replacementCandidate.state === 'activated') await verifyActivatedReplacementCandidate(config)
    else await verifyReplacementCandidate(config)
  }
  const pool = createPool(config)
  const failover = createFailoverController({ config, pool, logger })
  const cloudSync = createCloudSyncController({ config, pool, logger, writeGate: failover.gate })
  const cloudRecoveryRuntime = createCloudRecoveryRuntimeProvider()
  const cloudRecoveryAutomaticUpload = cloudRecoveryRuntime.getStatus()
  const app = createApp({ config, pool, logger, cloudSync, failover,
    cloudRecoveryAuthority: options.cloudRecoveryAuthority,
    cloudRecoveryPackages: options.cloudRecoveryPackages,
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
  if (!config.recovery?.replacementCandidateMode) cloudSync.start()
  if (!config.recovery?.replacementCandidateMode) failover.start()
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
      stopRecoverySchedule()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeIdleConnections?.()
      await closed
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
    running = await startServer({ requestRestart: () => { void shutdown('UPDATE_APPLY') } })
  } catch (error) {
    console.error(JSON.stringify({ event: 'service.start_failed', message: error instanceof Error ? error.message : String(error) }))
    process.exitCode = 1
  }
}
