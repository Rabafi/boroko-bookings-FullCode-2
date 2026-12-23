import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync, unlinkSync } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { createServer } from 'node:net'
import type { ServiceConfig } from '../config.js'
import { decryptFile, encryptFile, loadEncryptionKey, verifyRestoredDatabase } from './backup.js'
import type { EncryptionKey } from './backup.js'
import { recoveryCopyDestination } from './recoveryDestination.js'
import { suggestDrillTarget, validateDrillTarget } from './recoveryDrillTarget.js'
import { checkRecoveryKeyBundle, readKeyCheckProof, walKeyFingerprint, writeKeyCheckProof } from './recoveryKeyCheck.js'
import type { ProofIdentityExpectation, RecoveryKeyCheckProof } from './recoveryKeyCheck.js'
export { RecoveryKeyCheckError } from './recoveryKeyCheck.js'
export type { RecoveryKeyCheckProof }
import { RECOVERY_PACKAGE_ID_PATTERN as ID, safeRecoveryPath, signRecoveryManifest, verifyRecoveryManifest } from './recoveryManifest.js'
import type { RecoveryManifest } from './recoveryManifest.js'

export { safeRecoveryPath, verifyRecoveryManifest }
export type { RecoveryManifest }

export function recoveryRoot(config: ServiceConfig) { return path.join(config.backup.dir, 'physical-recovery') }
function requireLiveRecovery(config: ServiceConfig, action: string) {
  if (config.training) throw new Error(`Practice mode cannot ${action} live recovery material.`)
}

async function latestVerifiedRestore(root: string, key: EncryptionKey) {
  const reports = path.join(root, 'reports')
  let names: string[]
  try {
    const info = await lstat(reports)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(reports)).toLowerCase() !== path.resolve(reports).toLowerCase()) {
      return { status: 'unavailable' as const, report: null }
    }
    names = await readdir(reports)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'none' as const, report: null }
    return { status: 'unavailable' as const, report: null }
  }
  const reportNames = names.filter(value => value.endsWith('.json'))
  if (reportNames.some(value => !value.startsWith('drill-') || !ID.test(value.slice(6, -5)))) return { status: 'unavailable' as const, report: null }
  const candidates: Array<Record<string, unknown>> = []
  for (const name of reportNames) {
    const file = path.join(reports, name)
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink() || (await realpath(file)).toLowerCase() !== path.resolve(file).toLowerCase()) {
        return { status: 'unavailable' as const, report: null }
      }
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
      const completed = typeof parsed.completed_at === 'string' ? Date.parse(parsed.completed_at) : NaN
      const requested = typeof parsed.requested_time === 'string' ? Date.parse(parsed.requested_time) : NaN
      if (parsed.verified !== true || !Number.isFinite(completed) || !Number.isFinite(requested)
        || typeof parsed.base_id !== 'string' || !ID.test(parsed.base_id) || !Array.isArray(parsed.checks)
        || typeof parsed.system_identifier !== 'string' || !/^\d{1,30}$/.test(parsed.system_identifier)
        || !parsed.cleanup || typeof parsed.cleanup !== 'object' || Array.isArray(parsed.cleanup)) {
        return { status: 'unavailable' as const, report: null }
      }
      const checks = parsed.checks as unknown[]
      if (!checks.length || checks.some(value => !value || typeof value !== 'object' || Array.isArray(value)
        || (value as Record<string, unknown>).status !== 'pass'
        || (value as Record<string, unknown>).violations !== 0)) return { status: 'unavailable' as const, report: null }
      const expectedSignature = signRestoreReport(parsed, key)
      if (typeof parsed.signature !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.signature)
        || !timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(parsed.signature))) return { status: 'unavailable' as const, report: null }
      candidates.push(parsed)
    } catch {
      // A report-shaped file that cannot be checked means the latest verified
      // point cannot be established safely; never quietly skip it as no data.
      return { status: 'unavailable' as const, report: null }
    }
  }
  const latest = candidates.sort((a, b) => Date.parse(String(b.completed_at)) - Date.parse(String(a.completed_at)))[0]
  if (!latest) return { status: 'none' as const, report: null }
  const cleanup = latest.cleanup as Record<string, unknown>
  const cleanupComplete = cleanup.cluster_stopped === true && cleanup.data_removed === true
  // V13/RS08: a report whose teardown did not prove BOTH a stopped clone
  // and disposed plaintext is interim stage evidence, never a tested
  // point. It stays visible in its own state (with retry/remediation
  // guidance from the drill finally block) instead of counting verified.
  if (!cleanupComplete) {
    return {
      status: 'incomplete_cleanup' as const,
      report: {
        verified: false,
        base_id: latest.base_id,
        system_identifier: latest.system_identifier,
        requested_time: latest.requested_time,
        completed_at: latest.completed_at,
        last_transaction: latest.last_transaction ?? null,
        cleanup_complete: false,
        cleanup: { cluster_stopped: cleanup.cluster_stopped === true, data_removed: cleanup.data_removed === true },
        checks: latest.checks
      }
    }
  }
  return {
    status: 'verified' as const,
    report: {
      verified: true,
      base_id: latest.base_id,
      system_identifier: latest.system_identifier,
      requested_time: latest.requested_time,
      completed_at: latest.completed_at,
      last_transaction: latest.last_transaction ?? null,
      cleanup_complete: true,
      checks: latest.checks
    }
  }
}

/**
 * Report the most recent locally published second-destination recovery set without
 * claiming that its contents have been rehashed or restored on this refresh.
 * The signed inventory is checked and every listed file must still exist at
 * its recorded size. A disconnected drive or malformed inventory stays
 * unavailable; it is never treated as an empty destination.
 */
async function recoveryCopyEvidence(config: ServiceConfig, key: EncryptionKey) {
  let destination: string | null
  try { destination = await recoveryCopyDestination(config) }
  catch { return { state: 'unavailable', message: 'The saved second recovery destination could not be verified.' } }
  if (!destination) return { state: 'not_configured', message: 'No second recovery destination is configured.' }

  try {
    const root = path.resolve(destination)
    const rootInfo = await lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(root)).toLowerCase() !== root.toLowerCase()) {
      return { state: 'unavailable', message: 'The second recovery destination is not an attached, unlinked local folder.' }
    }
    const names = await readdir(root)
    const setNames = names.filter(name => /^recovery-set-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(name))
    const interrupted = names.some(name => /^\.preparing-recovery-[a-f0-9-]{36}$/i.test(name))
    if (!setNames.length) {
      return { state: interrupted ? 'incomplete' : 'none', destination_configured: true, incomplete_copy_present: interrupted, message: interrupted ? 'An interrupted copy is present; no completed recovery set was found.' : 'No completed recovery set is recorded on this destination.' }
    }

    let latestInventory: { setRoot: string; created_at: string; bases: string[]; files: Record<string, unknown>[] } | null = null
    for (const name of setNames) {
      const setRoot = path.join(root, name)
      const setInfo = await lstat(setRoot)
      if (!setInfo.isDirectory() || setInfo.isSymbolicLink() || (await realpath(setRoot)).toLowerCase() !== setRoot.toLowerCase()) {
        return { state: 'unavailable', destination_configured: true, message: 'A recovery-set folder is linked or unreadable; the latest separate copy cannot be confirmed.' }
      }
      const inventoryPath = path.join(setRoot, 'recovery-set.json')
      const inventoryInfo = await lstat(inventoryPath)
      if (!inventoryInfo.isFile() || inventoryInfo.isSymbolicLink() || inventoryInfo.size > 32 * 1024 * 1024
        || (await realpath(inventoryPath)).toLowerCase() !== inventoryPath.toLowerCase()) {
        return { state: 'unavailable', destination_configured: true, message: 'A recovery-set inventory is missing, linked or too large to verify.' }
      }
      const parsed = JSON.parse(await readFile(inventoryPath, 'utf8')) as Record<string, unknown>
      const signature = parsed.signature
      const inventoryId = parsed.id
      const createdAt = typeof parsed.created_at === 'string' ? parsed.created_at : ''
      const bases = parsed.bases
      const files = parsed.files
      if (parsed.version !== 1 || typeof inventoryId !== 'string' || name !== `recovery-set-${inventoryId}`
        || parsed.database !== config.db.database || !Number.isFinite(Date.parse(createdAt))
        || !Array.isArray(bases) || bases.length === 0 || bases.length > 10000
        || bases.some(base => typeof base !== 'string' || !ID.test(base))
        || !Array.isArray(files) || files.length === 0 || files.length > 500000
        || parsed.encrypted_keys_required_separately !== true || parsed.restore_verified !== false
        || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) {
        return { state: 'unavailable', destination_configured: true, message: 'A recovery-set inventory does not match this Bar or its supported format.' }
      }
      const expected = createHmac('sha256', key.material).update(JSON.stringify({ ...parsed, signature: '' })).digest('hex')
      if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
        return { state: 'unavailable', destination_configured: true, message: 'Recovery-set inventory authentication failed.' }
      }
      const filesAsRecords = files as Record<string, unknown>[]
      if (!latestInventory || Date.parse(createdAt) > Date.parse(latestInventory.created_at)
        || (createdAt === latestInventory.created_at && inventoryId.localeCompare(path.basename(latestInventory.setRoot).slice('recovery-set-'.length)) > 0)) {
        latestInventory = { setRoot, created_at: createdAt, bases: bases as string[], files: filesAsRecords }
      }
    }
    if (!latestInventory) return { state: 'unavailable', destination_configured: true, message: 'The second recovery destination has no verifiable recovery-set inventory.' }
    let filesPresent = 0
    let fileSizesMatch = true
    let walFiles = 0
    const listedPaths = new Set<string>()
    const baseManifestPaths = new Set(latestInventory.bases.map(base => `physical-recovery/${base}/manifest.json`))
    for (const file of latestInventory.files) {
      if (typeof file.path !== 'string' || !/^[a-f0-9]{64}$/.test(String(file.sha256))
        || !Number.isSafeInteger(file.bytes) || Number(file.bytes) < 1 || listedPaths.has(file.path)) return { state: 'unavailable', destination_configured: true, message: 'The authenticated recovery-set file inventory is malformed.' }
      listedPaths.add(file.path)
      baseManifestPaths.delete(file.path)
      if (file.path.startsWith('wal/')) walFiles += 1
      const filePath = safeRecoveryPath(latestInventory.setRoot, file.path)
      try {
        const info = await lstat(filePath)
        if (!info.isFile() || info.isSymbolicLink() || (await realpath(filePath)).toLowerCase() !== filePath.toLowerCase()) {
          fileSizesMatch = false
          continue
        }
        filesPresent += 1
        if (info.size !== Number(file.bytes)) fileSizesMatch = false
      } catch { fileSizesMatch = false }
    }
    const complete = filesPresent === latestInventory.files.length && fileSizesMatch && walFiles > 0 && baseManifestPaths.size === 0
    return {
      state: complete ? 'available' : 'incomplete',
      destination_configured: true,
      incomplete_copy_present: interrupted,
      created_at: latestInventory.created_at,
      bases: latestInventory.bases.length,
      wal_files: walFiles,
      files_expected: latestInventory.files.length,
      files_present: filesPresent,
      file_sizes_match: fileSizesMatch,
      base_manifests_present: baseManifestPaths.size === 0,
      inventory_authenticated: true,
      content_hashes_rechecked: false,
      keys_included: false,
      restore_verified: false,
      independent_device_verified: false,
      message: complete
        ? 'The latest signed recovery-set inventory is authentic and its listed files are present at the recorded sizes. File hashes and isolated restore were not rechecked during this status read.'
        : 'The latest signed recovery-set inventory is authentic, but one or more listed files are missing or have a different size.'
    }
  } catch {
    return { state: 'unavailable', destination_configured: true, message: 'The second recovery destination could not be read or its recovery-set evidence could not be verified.' }
  }
}
const MIB = 1024n ** 2n
const GIB = 1024n ** 3n

/** A physical base exists in plaintext and encrypted form together until publication. */
export function recoveryBaseRequiredBytes(sourceBytes: bigint) {
  const copyPeak = sourceBytes * 2n
  const workingMargin = sourceBytes / 4n > 512n * MIB ? sourceBytes / 4n : 512n * MIB
  return copyPeak + workingMargin
}

/** The isolated PITR database needs the uncompressed base plus replay/bootstrap room. */
export function recoveryDrillRequiredBytes(baseBytes: bigint) {
  const replayMargin = baseBytes / 4n > GIB ? baseBytes / 4n : GIB
  return baseBytes + replayMargin
}

async function directoryBytes(root: string): Promise<bigint> {
  let total = 0n
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name)
    const info = await lstat(target)
    if (info.isSymbolicLink()) throw new Error('Storage sizing stopped at a linked database path; no backup was started.')
    if (info.isDirectory()) total += await directoryBytes(target)
    else if (info.isFile()) total += BigInt(info.size)
  }
  return total
}

function gibibytes(bytes: bigint, roundUp = false) {
  const value = Number(bytes) / Number(GIB) * 10
  return (roundUp ? Math.max(0.1, Math.ceil(value)) : Math.floor(value)) / 10
}

function signRestoreReport(report: Record<string, unknown>, key: EncryptionKey) {
  return createHmac('sha256', key.material).update(JSON.stringify({ ...report, signature: '' })).digest('hex')
}

async function walk(root: string, relative = '', directories: string[] = []): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) throw new Error('Recovery packages with linked tablespaces or files require a separately supported recovery procedure.')
    if (entry.isDirectory()) { directories.push(name); result.push(...await walk(root, name, directories)) }
    else if (entry.isFile()) result.push(name)
    else throw new Error('Recovery contains an unsupported special file.')
  }
  return result.sort()
}

async function tool(binary: string, args: string[], env: NodeJS.ProcessEnv, timeout = 900000) {
  // V13: stderr goes to a temp FILE, never a pipe. pg_ctl daemonizes the
  // postmaster, which inherits stdio fds; with a pipe, Node's 'close' waits
  // for the daemon to release it and the drill hangs until the outer test
  // timeout (leaving a running orphan clone). A file fd lets 'close' fire
  // when pg_ctl itself exits.
  const diagFile = path.join(tmpdir(), `bar-tool-${process.pid}-${randomUUID()}.log`)
  let diagFd: number
  try { diagFd = openSync(diagFile, 'w') } catch { diagFd = -1 }
  const readDiagnostic = () => {
    if (diagFd < 0) return ''
    try { closeSync(diagFd) } catch { /* already closed */ }
    try {
      const text = readFileSync(diagFile, 'utf8')
      return text.slice(-3000)
    } catch { return '' }
    finally { try { unlinkSync(diagFile) } catch { /* best-effort */ } }
  }
  return new Promise<void>((resolve, reject) => {
    const child = spawn(binary, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', diagFd] })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeout)
    child.once('error', error => {
      if (child.pid === undefined) { clearTimeout(timer); readDiagnostic(); reject(error) }
    })
    // Wait for close after timeout so the caller never deletes a staging
    // directory while pg_basebackup or another recovery tool can still write.
    child.once('close', code => {
      clearTimeout(timer)
      const diagnostic = readDiagnostic()
      if (timedOut) {
        reject(new Error(`${path.basename(binary)} timed out; the incomplete package is not usable.`))
        return
      }
      code === 0 ? resolve() : reject(new Error(`${path.basename(binary)} failed (${code}). ${diagnostic.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[protected connection]').replace(/[a-f0-9]{64,}/gi, '[redacted]')} The recovery point is not verified.`))
    })
  })
}
function binary(config: ServiceConfig, name: string) {
  if (!config.replication.pgBin) throw new Error('Packaged PostgreSQL tools are not configured.')
  return path.join(config.replication.pgBin, name + (process.platform === 'win32' ? '.exe' : ''))
}
/** Fsync + rename a drill cleanup record (owner-only evidence of one run). */
async function writeDrillCleanupRecord(drillRoot: string, record: Record<string, unknown>) {
  const file = path.join(drillRoot, 'cleanup-record.json')
  const tmp = `${file}.tmp-${process.pid}`
  const handle = await open(tmp, 'w', 0o600)
  try { await handle.writeFile(JSON.stringify(record)); await handle.sync() } finally { await handle.close() }
  await rename(tmp, file)
}

export interface PostmasterPidIdentity {
  pid: number
  dataDir: string
  startEpoch: number
  port: number
}

/** Parse postmaster.pid (pid / data dir / start epoch / port lines). */
export function parsePostmasterPid(text: string): PostmasterPidIdentity | null {
  const lines = text.split(/\r?\n/)
  const pid = Number(lines[0])
  const startEpoch = Number(lines[2])
  const port = Number(lines[3])
  if (!Number.isSafeInteger(pid) || pid < 1 || !lines[1]
    || !Number.isSafeInteger(startEpoch) || startEpoch < 1
    || !Number.isSafeInteger(port) || port < 1) return null
  return { pid, dataDir: lines[1], startEpoch, port }
}

/**
 * Cleanup-record identity (V13 + 2026-12-18): run id, canonical paths, port
 * and start time must agree with this exact drill directory; the optional
 * system_identifier / postmaster fields, when present, must be sane.
 */
export function drillCleanupRecordValid(record: unknown, name: string, drillRoot: string, data: string): boolean {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const r = record as Record<string, unknown>
  const sysOk = r.system_identifier === undefined
    || (typeof r.system_identifier === 'string' && /^\d{1,30}$/.test(r.system_identifier))
  const pmOk = (r.postmaster_pid === undefined
      || (Number.isSafeInteger(Number(r.postmaster_pid)) && Number(r.postmaster_pid) >= 1))
    && (r.postmaster_start_epoch === undefined
      || (Number.isSafeInteger(Number(r.postmaster_start_epoch)) && Number(r.postmaster_start_epoch) > 0))
  return r.run_id === name
    && typeof r.drill_root === 'string'
    && path.resolve(r.drill_root).toLowerCase() === path.resolve(drillRoot).toLowerCase()
    && typeof r.data === 'string'
    && path.resolve(r.data).toLowerCase() === path.resolve(data).toLowerCase()
    && Number.isSafeInteger(Number(r.port))
    && Number(r.port) > 0
    && typeof r.started_at === 'string'
    && Number.isFinite(Date.parse(r.started_at))
    && sysOk && pmOk
}

/**
 * A parsed postmaster.pid matches the cleanup record when data dir and
 * port agree and either the recorded postmaster pid + start epoch match
 * exactly (records written after this hardening) or, for legacy records,
 * the postmaster started no earlier than five minutes before the drill
 * start. Anything else is an unproven identity: never stop or delete.
 */
export function postmasterIdentityMatches(record: Record<string, unknown>, parsed: PostmasterPidIdentity, data: string): boolean {
  if (path.resolve(parsed.dataDir).toLowerCase() !== path.resolve(data).toLowerCase()) return false
  if (parsed.port !== Number(record.port)) return false
  if (record.postmaster_pid !== undefined) {
    return parsed.pid === Number(record.postmaster_pid)
      && record.postmaster_start_epoch !== undefined
      && parsed.startEpoch === Number(record.postmaster_start_epoch)
  }
  const startedMs = Date.parse(String(record.started_at))
  return Number.isFinite(startedMs) && parsed.startEpoch * 1000 >= startedMs - 300_000
}

async function captureToolOutput(binaryPath: string, args: string[], timeout = 30000): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${path.basename(binaryPath)} timed out`)) }, timeout)
    child.stdout?.on('data', (chunk: Buffer) => {
      out += String(chunk)
      if (out.length > 65536) child.kill('SIGKILL')
    })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(`${path.basename(binaryPath)} failed (${code})`))
    })
  })
}

/** Cluster system identifier of a data directory, via pg_controldata. */
async function drillSystemIdentifier(config: ServiceConfig, data: string): Promise<string> {
  const text = await captureToolOutput(binary(config, 'pg_controldata'), ['-D', data])
  const match = /Database system identifier:\s*(\d+)/.exec(text)
  if (!match) throw new Error('pg_controldata output did not contain a system identifier.')
  return match[1]
}

/** The recorded pid must still be a PostgreSQL postmaster image (PID-reuse guard). */
async function assertProcessIsPostgres(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    const out = await captureToolOutput('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 15000).catch(() => '')
    const first = out.split(/\r?\n/).find(line => line.trim().length > 0) ?? ''
    const name = (first.split(',')[0] ?? '').replace(/^"|"$/g, '')
    if (!/^postgres(\.exe)?$/i.test(name)) {
      throw new Error(`Refusing to stop an abandoned recovery drill process ${pid}: it is not a PostgreSQL postmaster (image "${name || 'unknown'}"). Inspect it manually before retrying.`)
    }
    return
  }
  if (process.platform === 'linux') {
    const comm = (await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')).trim()
    if (!/^postgres$/i.test(comm)) {
      throw new Error(`Refusing to stop an abandoned recovery drill process ${pid}: it is not a PostgreSQL postmaster (comm "${comm || 'unknown'}"). Inspect it manually before retrying.`)
    }
    return
  }
  throw new Error('Refusing to stop an abandoned recovery drill on this platform: process identity cannot be proven. Inspect it manually before retrying.')
}

/**
 * V13 containment: reclaim abandoned drill clones left by a dead worker.
 * Only identity-proven drills are touched: canonical drill root, data dir
 * exactly as recorded, and postmaster.pid data-dir/port agreeing with the
 * pre-clone cleanup record. Ambiguous identity refuses (visible throw) —
 * never stop or delete by name/PID/port alone. Runs under the recovery
 * lock, so no live drill can be swept by a concurrent caller.
 */
async function reconcileAbandonedDrills(config: ServiceConfig, root: string) {
  const names = await readdir(root).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })
  let liveSystemIdentifier: string | null = null
  const expectedSystemIdentifier = async (candidate: Record<string, unknown> | null): Promise<string> => {
    if (typeof candidate?.system_identifier === 'string' && /^\d{1,30}$/.test(candidate.system_identifier)) return candidate.system_identifier
    if (liveSystemIdentifier === null) {
      const live = await admin(config)
      try { liveSystemIdentifier = String((await live.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0]?.id ?? '') }
      finally { await live.end() }
    }
    return liveSystemIdentifier
  }
  for (const name of names) {
    if (!/^drill-[a-f0-9-]{36}$/i.test(name)) continue
    const drillRoot = path.join(root, name)
    const data = path.join(drillRoot, 'data')
    let record: Record<string, unknown> | null = null
    try { record = JSON.parse(await readFile(path.join(drillRoot, 'cleanup-record.json'), 'utf8')) as Record<string, unknown> } catch { record = null }
    const dataInfo = await lstat(data).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    // Identity is validated BEFORE any stop/delete branch (including the
    // completed-record shortcut): the cleanup record must bind this exact
    // drill dir (run_id), canonical root/data paths, a port and a sane
    // start time. Missing or inconsistent evidence refuses visibly and
    // leaves the data untouched for an administrator.
    const recordValid = drillCleanupRecordValid(record, name, drillRoot, data)
    if (record?.state === 'completed') {
      if (!recordValid) throw new Error(`An abandoned recovery drill at ${drillRoot} has an unproven cleanup record. Keep it private and have an administrator inspect it before retrying.`)
      if (dataInfo) {
        const owned = (await realpath(drillRoot)).toLowerCase() === path.resolve(drillRoot).toLowerCase()
        if (!owned || dataInfo.isSymbolicLink() || !dataInfo.isDirectory()
          || (await realpath(data)).toLowerCase() !== path.resolve(data).toLowerCase()) {
          throw new Error(`An abandoned recovery drill at ${drillRoot} has an unproven path identity. Keep it private and have an administrator inspect it before retrying.`)
        }
        const expectedCompletedId = await expectedSystemIdentifier(record)
        const actualCompletedId = await drillSystemIdentifier(config, data).catch(() => '')
        if (!expectedCompletedId || actualCompletedId !== expectedCompletedId) {
          throw new Error(`Refusing to delete an abandoned recovery drill at ${drillRoot} whose database identity does not match its cleanup record. Inspect it manually before retrying; nothing was deleted.`)
        }
        await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
      }
      continue
    }
    if (!dataInfo) continue
    if (!recordValid) {
      throw new Error(`An abandoned recovery drill at ${drillRoot} has no proven cleanup record. Keep it private and have an administrator inspect it before retrying; nothing was stopped or deleted.`)
    }
    const drillPathIsOwned = (await realpath(drillRoot)).toLowerCase() === path.resolve(drillRoot).toLowerCase()
    if (!drillPathIsOwned || dataInfo.isSymbolicLink() || !dataInfo.isDirectory()
      || (await realpath(data)).toLowerCase() !== path.resolve(data).toLowerCase()) {
      throw new Error(`An abandoned recovery drill at ${drillRoot} has an unproven path identity. Keep it private and have an administrator inspect it before retrying.`)
    }
    // Database identity first: never stop or delete a clone whose cluster
    // system identifier does not match the cleanup record (or the live
    // cluster for legacy records written before this binding existed).
    const expectedId = await expectedSystemIdentifier(record)
    const actualId = await drillSystemIdentifier(config, data).catch(() => '')
    if (!expectedId || actualId !== expectedId) {
      throw new Error(`Refusing to touch an abandoned recovery drill at ${drillRoot} whose database identity does not match its cleanup record. Inspect it manually before retrying; nothing was stopped or deleted.`)
    }
    const pidFile = path.join(data, 'postmaster.pid')
    if (await lstat(pidFile).then(() => true, () => false)) {
      const parsed = parsePostmasterPid(await readFile(pidFile, 'utf8'))
      if (!parsed || !record || !postmasterIdentityMatches(record, parsed, data)) {
        throw new Error(`Refusing to stop an abandoned recovery drill at ${drillRoot} whose process identity does not match its cleanup record. Inspect it manually before retrying.`)
      }
      let alive = false
      try { process.kill(parsed.pid, 0); alive = true } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
      if (alive) {
        // PID-reuse guard: the recorded pid must still be a postmaster.
        await assertProcessIsPostgres(parsed.pid)
        await tool(binary(config, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], process.env, 60000)
        // Confirm exit before any deletion: poll the recorded pid until ESRCH.
        const deadline = Date.now() + 10000
        let exited = false
        while (Date.now() < deadline) {
          try { process.kill(parsed.pid, 0) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') { exited = true; break }
            throw error
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        if (!exited) throw new Error(`Refusing to delete an abandoned recovery drill at ${drillRoot} whose PostgreSQL process (pid ${parsed.pid}) is still present after stop. Inspect it manually before retrying.`)
      }
    }
    await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
    await writeDrillCleanupRecord(drillRoot, {
      ...(record ?? {}), state: 'reconciled', reconciled_at: new Date().toISOString()
    }).catch(() => {})
  }
}

async function assertNoAbandonedRecoveryData(root: string) {
  for (const name of await readdir(root).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })) {
    if (/^\.preparing-[a-f0-9-]{36}$/i.test(name)) {
      throw new Error(`An interrupted recovery staging folder remains at ${path.join(root, name)}. It may contain unencrypted database files; keep it private and have an administrator inspect and secure it before retrying.`)
    }
    if (!/^drill-[a-f0-9-]{36}$/i.test(name)) continue
    const data = path.join(root, name, 'data')
    const dataInfo = await lstat(data).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (dataInfo) {
      throw new Error(`A prior recovery drill left a plaintext database copy at ${data}. Verify that its PostgreSQL process is stopped, then have an administrator secure or remove the isolated copy before starting another recovery action.`)
    }
  }
}
async function lock(root: string, config?: ServiceConfig) {
  await mkdir(root, { recursive: true })
  const file = path.join(root, 'recovery.lock')
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(file, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    // A process can die before recording a recovery result. On the next
    // explicit action, retire only its dead lock after checking that no
    // plaintext staging or drill database remains. Keep the retired record.
    try {
      await repairRecoveryLockAt(root, config)
    } catch (repairError) {
      if ((repairError as NodeJS.ErrnoException).code !== 'ENOENT') throw repairError
    }
    try {
      handle = await open(file, 'wx', 0o600)
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('A recovery operation is still active or its prior outcome needs inspection. Check its saved job and recovery evidence before retrying.')
      }
      throw retryError
    }
  }
  const lockState = JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() })
  try {
    await handle.writeFile(lockState)
    // V13: reclaim identity-proven abandoned drills (dead worker) before
    // the backstop assert; ambiguous leftovers still refuse visibly.
    if (config) await reconcileAbandonedDrills(config, root)
    await assertNoAbandonedRecoveryData(root)
  } catch (error) {
    try { await handle.close() } finally { await rm(file, { force: true }) }
    throw error
  }
  return async () => { await handle.close(); await rm(file, { force: true }) }
}
export function acquireRecoveryLock(config: ServiceConfig) {
  requireLiveRecovery(config, 'lock')
  return lock(recoveryRoot(config), config)
}

/** Retire a dead worker lock only when no interrupted plaintext data remains. */
async function repairRecoveryLockAt(root: string, config?: ServiceConfig) {
  const file = path.join(root, 'recovery.lock')
  const saved = JSON.parse(await readFile(file, 'utf8')) as { pid?: number; started_at?: string }
  if (!Number.isSafeInteger(saved.pid) || saved.pid! < 1 || !saved.started_at) throw new Error('Recovery lock identity is invalid; preserve it for support.')
  try { process.kill(saved.pid!, 0); throw new Error('The recovery worker is still present. Do not clear its lock.') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  if (config) await reconcileAbandonedDrills(config, root)
  await assertNoAbandonedRecoveryData(root)
  const current = JSON.parse(await readFile(file, 'utf8')) as { pid?: number; started_at?: string }
  if (current.pid !== saved.pid || current.started_at !== saved.started_at) throw new Error('The recovery lock changed while it was being checked. Keep the current lock and inspect the active job.')
  await rename(file, path.join(root, `retired-lock-${randomUUID()}.json`))
  return { repaired: true, data_removed: false }
}
export async function repairRecoveryLock(config: ServiceConfig) {
  requireLiveRecovery(config, 'inspect')
  return repairRecoveryLockAt(recoveryRoot(config), config)
}
async function admin(config: ServiceConfig) {
  if (!config.replication.adminDatabaseUrl || !config.replication.pgDataDir) throw new Error('The protected local recovery connection is not configured.')
  const client = new pg.Client({ connectionString: config.replication.adminDatabaseUrl, connectionTimeoutMillis: 30000, application_name: 'bar-local-recovery' })
  await client.connect()
  try {
    const row = (await client.query("SELECT current_setting('data_directory') AS directory, current_setting('port')::int AS port, current_setting('server_version_num')::int AS version")).rows[0]
    if (path.resolve(row.directory).toLowerCase() !== path.resolve(config.replication.pgDataDir).toLowerCase() || Number(row.port) !== config.db.port || row.version < 170000 || row.version >= 180000) throw new Error('Recovery connection does not match the configured dedicated PostgreSQL17 cluster.')
    return client
  } catch (error) { await client.end(); throw error }
}

export async function recoveryStatus(config: ServiceConfig) {
  requireLiveRecovery(config, 'inspect')
  const root = recoveryRoot(config)
  let entries: string[]
  try { entries = await readdir(root) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') entries = []
    else throw new Error('The local recovery directory could not be read; its package count and restore evidence are unknown.')
  }
  // A missing/unreadable backup key or an unavailable protected admin
  // connection must degrade this status read, not fail it wholesale: the
  // filesystem evidence below stays truthful (unauthenticated/unknown)
  // instead of collapsing every card to a generic failure.
  let key: EncryptionKey | null = null
  try { key = loadEncryptionKey({ keyFile: config.backup.keyFile }) } catch { key = null }
  const restoreEvidence = key ? await latestVerifiedRestore(root, key) : { status: 'unavailable' as const, report: null }
  let copyDestination: string | null = null
  try { copyDestination = await recoveryCopyDestination(config) } catch { /* surfaced as unavailable by recoveryCopyEvidence */ }
  const recoveryCopy = key
    ? await recoveryCopyEvidence(config, key).catch(() => ({ state: 'unavailable', message: 'Recovery-set copy status could not be verified.' }))
    : { state: 'unavailable', message: 'Recovery-set copy status could not be verified because the backup key is unavailable.' }
  const packages: Array<{ id: string; created_at: string; bytes: number; authenticated: boolean; database_matches_current: boolean; postgres_major: string | null; system_identifier: string | null; timeline: number | null; start_lsn: string | null; end_lsn: string | null }> = []
  for (const id of entries.filter(name => ID.test(name))) {
    try {
      if (!key) throw new Error('backup key unavailable')
      const manifest = JSON.parse(await readFile(path.join(root, id, 'manifest.json'), 'utf8')) as RecoveryManifest
      verifyRecoveryManifest(manifest, key)
      packages.push({ id, created_at: manifest.created_at, bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0), authenticated: true, database_matches_current: manifest.database === config.db.database,
        postgres_major: manifest.postgres_major, system_identifier: manifest.system_identifier,
        timeline: manifest.timeline, start_lsn: manifest.start_lsn, end_lsn: manifest.end_lsn })
    } catch { packages.push({ id, created_at: '', bytes: 0, authenticated: false, database_matches_current: false, postgres_major: null, system_identifier: null, timeline: null, start_lsn: null, end_lsn: null }) }
  }
  let archiveRow: Record<string, unknown> | null = null
  // RS07: this Bar's configured authority identity, read on the same
  // protected admin connection as the archive evidence. A failure here
  // only makes the key-check proof read pending; archive evidence above
  // is preserved (partial degradation, never wholesale collapse).
  let configuredAuthority: RecoveryAuthorityIdentity | null = replacementCandidateAuthority(config)
  let authorityEpoch: number | null = null
  try {
    const client = await admin(config)
    try {
    // Preserve PostgreSQL's microseconds for recovery suggestions. The pg
    // driver's default Date conversion truncates them to milliseconds.
    archiveRow = (await client.query(`SELECT current_setting('archive_mode') AS mode, current_setting('archive_command') AS command,
      current_setting('server_version_num')::int AS server_version_num, archived_count, failed_count, last_archived_wal,
      to_char(last_archived_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS last_archived_time,
      to_char(last_failed_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS last_failed_time,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier FROM pg_stat_archiver`)).rows[0] as Record<string, unknown>
      try {
        const row = (await client.query("SELECT business_id::text AS business_id, authority_id::text AS authority_id, authority_epoch FROM bar_local.authority WHERE singleton")).rows[0] as Record<string, unknown> | undefined
        const epochValue = row ? Number(row.authority_epoch) : Number.NaN
        if (row && Number.isSafeInteger(epochValue)) authorityEpoch = epochValue
        if (!configuredAuthority && typeof row?.business_id === 'string' && typeof row?.authority_id === 'string'
          && /^[0-9a-f-]{36}$/i.test(row.business_id) && /^[0-9a-f-]{36}$/i.test(row.authority_id)) {
          configuredAuthority = { business_id: row.business_id.toLowerCase(), authority_id: row.authority_id.toLowerCase() }
        }
      } catch { /* proof stays pending below */ }
    } finally { await client.end() }
  } catch { archiveRow = null }
  const currentPostgresMajor = archiveRow ? Math.floor(Number(archiveRow.server_version_num) / 10000) : NaN
  // RS07: nonsecret proof of the last trusted recovery-key check, bound
  // to BOTH current key generations (backup + WAL) and THIS Bar's
  // configured authority identity. Rotated key, changed authority,
  // legacy version-1 proof, or unreadable configured identity all read
  // as no verified check (check pending / recheck required), never
  // verified. Failure here never erases the stored proof file itself.
  let recoveryKeyCheck: RecoveryKeyCheckProof | null = null
  try {
    const expected = key ? await currentProofExpectation(config, key.fingerprint, configuredAuthority) : null
    recoveryKeyCheck = expected ? await readKeyCheckProof(root, expected) : null
  } catch { recoveryKeyCheck = null }
  // RS03: one consolidated, truthful protection read over the evidence
  // already gathered above (plus read-only WAL/job/volume scans). Every
  // fact keeps its own availability: unknown stays unknown, and a newly
  // created backup never inherits a test result from another base.
  const generatedAt = new Date().toISOString()
  const sortedPackages = [...packages].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const lastSuccessfulBase = sortedPackages.find((item) => item.authenticated) || null
  let walCoverage: { available: boolean; segments_present: number | null; contiguous: boolean | null; first_segment: string | null; last_segment: string | null } = { available: false, segments_present: null, contiguous: null, first_segment: null, last_segment: null }
  try {
    const walDir = config.recovery?.walDir
    if (walDir) {
      const names = (await readdir(walDir))
        .filter((name) => /^[0-9A-F]{24}(\.history|\.[0-9A-F]{8}\.backup)?\.wal\.gcm$/i.test(name))
        .map((name) => name.replace(/\.wal\.gcm$/i, ''))
        .sort()
      if (names.length) {
        let contiguous = true
        for (let i = 1; i < names.length; i += 1) {
          if (names[i].slice(0, 8) !== names[i - 1].slice(0, 8)) { contiguous = false; break }
          if (BigInt('0x' + names[i].slice(8, 24)) !== BigInt('0x' + names[i - 1].slice(8, 24)) + 1n) { contiguous = false; break }
        }
        walCoverage = { available: true, segments_present: names.length, contiguous, first_segment: names[0], last_segment: names[names.length - 1] }
      } else {
        walCoverage = { available: true, segments_present: 0, contiguous: null, first_segment: null, last_segment: null }
      }
    }
  } catch { /* coverage stays unavailable, never fabricated */ }
  let lastJobAttempt: { id: unknown; kind: unknown; state: unknown; started_at: unknown; completed_at: unknown } | null = null
  const activeJobs: Array<{ id: unknown; kind: unknown; started_at: unknown }> = []
  try {
    const jobNames = (await readdir(path.join(root, 'jobs'))).filter((name) => /^[0-9a-f-]{36}\.json$/i.test(name))
    const jobs: Array<Record<string, unknown>> = []
    for (const name of jobNames) {
      try {
        const parsed = JSON.parse(await readFile(path.join(root, 'jobs', name), 'utf8')) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') jobs.push(parsed)
      } catch { /* malformed job files are skipped, never guessed */ }
    }
    jobs.sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')))
    if (jobs.length) {
      const latestJob = jobs[0]
      lastJobAttempt = { id: latestJob.id ?? null, kind: latestJob.kind ?? null, state: latestJob.state ?? null, started_at: latestJob.started_at ?? null, completed_at: latestJob.completed_at ?? null }
    }
    for (const job of jobs) {
      if (job.state === 'running') activeJobs.push({ id: job.id ?? null, kind: job.kind ?? null, started_at: job.started_at ?? null })
    }
  } catch { /* no jobs directory is an empty job history, not an error */ }
  const volumeOf = async (target: string) => {
    try {
      const volume = await statfs(target, { bigint: true })
      return { path: target, free_bytes: (volume.bavail * volume.bsize).toString() }
    } catch {
      return { path: target, free_bytes: null as string | null }
    }
  }
  const protection = {
    generated_at: generatedAt,
    authority: configuredAuthority
      ? { business_id: configuredAuthority.business_id, authority_id: configuredAuthority.authority_id, generation: authorityEpoch }
      : null,
    service: { status: 'responding', observed_at: generatedAt },
    schedule: { daily_base_enabled: config.recovery?.enabled === true },
    last_successful_base: lastSuccessfulBase ? { id: lastSuccessfulBase.id, created_at: lastSuccessfulBase.created_at } : null,
    archive_coverage: walCoverage,
    copy_destination: copyDestination,
    recovery_copy: recoveryCopy,
    key_check: recoveryKeyCheck,
    last_verified_restore: restoreEvidence.report,
    tested_source_id: restoreEvidence.status === 'verified' && restoreEvidence.report ? String((restoreEvidence.report as Record<string, unknown>).base_id ?? '') || null : null,
    last_job_attempt: lastJobAttempt,
    active_jobs: activeJobs,
    volumes: [await volumeOf(config.replication.pgDataDir), await volumeOf(config.backup.dir)]
  }
  return { packages: sortedPackages, generated_at: generatedAt, protection, database_name: config.db.database, current_system_identifier: archiveRow ? String(archiveRow.system_identifier || '') : '', current_postgres_major: Number.isSafeInteger(currentPostgresMajor) ? String(currentPostgresMajor) : '', copy_destination: copyDestination, recovery_copy: recoveryCopy, daily_base_schedule: config.recovery?.enabled === true, archive: archiveRow ? { enabled: archiveRow.mode === 'on' && String(archiveRow.command).includes('wal-archive.mjs'), available: true, archived_count: archiveRow.archived_count, failed_count: archiveRow.failed_count, last_archived_wal: archiveRow.last_archived_wal, last_archived_time: archiveRow.last_archived_time, last_failed_time: archiveRow.last_failed_time } : { enabled: false, available: false, archived_count: null, failed_count: null, last_archived_wal: null, last_archived_time: null, last_failed_time: null }, suggested_drill: suggestDrillTarget({ packages, archive: archiveRow ? { enabled: archiveRow.mode === 'on' && String(archiveRow.command).includes('wal-archive.mjs'), available: true, last_archived_time: archiveRow.last_archived_time, last_failed_time: archiveRow.last_failed_time, failed_count: archiveRow.failed_count } : null }, Date.now()), restore_evidence_status: restoreEvidence.status, last_verified_restore: restoreEvidence.report, key_configured: key ? true : null, recovery_key_check: recoveryKeyCheck, automatic_pruning: false, message: 'Recovery packages and WAL are retained together. No archive is automatically deleted. An authenticated package is not a verified recovery point until a restore drill succeeds.' }
}

export async function createRecoveryBase(config: ServiceConfig) {
  if (config.training) throw new Error('Practice mode cannot create a live recovery chain.')
  const root = recoveryRoot(config)
  const release = await lock(root, config)
  const id = randomUUID()
  const stage = path.join(root, `.preparing-${id}`)
  const plain = path.join(stage, 'plain')
  let published = false
  try {
    const sourceBytes = await directoryBytes(config.replication.pgDataDir!)
    const requiredBytes = recoveryBaseRequiredBytes(sourceBytes)
    const volume = await statfs(root, { bigint: true })
    const freeBytes = volume.bavail * volume.bsize
    if (freeBytes < requiredBytes) {
      const shortfall = requiredBytes - freeBytes
      throw new Error(`Storage space is low for this backup. It needs about ${gibibytes(requiredBytes, true).toFixed(1)} GiB for a temporary base copy and encrypted copy; ${gibibytes(freeBytes).toFixed(1)} GiB is free. Free another ${gibibytes(shortfall, true).toFixed(1)} GiB on this backup drive and try again. No database files were changed.`)
    }
    const key = loadEncryptionKey({ keyFile: config.backup.keyFile })
    const client = await admin(config)
    let systemId: string
    try {
      const archive = (await client.query("SELECT current_setting('archive_mode') AS mode, current_setting('archive_command') AS command")).rows[0]
      if (archive.mode !== 'on' || !String(archive.command).includes('wal-archive.mjs')) throw new Error('Encrypted WAL archiving must be active before creating a recovery chain. Repair the managed server installation and restart PostgreSQL.')
      if ((await client.query("SELECT count(*)::int AS count FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global')")).rows[0].count !== 0) throw new Error('Custom tablespaces are not supported by this recovery workflow.')
      systemId = String((await client.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id)
    } finally { await client.end() }
    await mkdir(stage)
    const url = new URL(config.replication.adminDatabaseUrl!)
    const env = { ...process.env, PGHOST: config.db.host, PGPORT: String(config.db.port), PGUSER: config.recovery?.replicationUser || decodeURIComponent(url.username), PGPASSWORD: config.recovery?.replicationPassword || decodeURIComponent(url.password) }
    await tool(binary(config, 'pg_basebackup'), ['-D', plain, '-Fp', '-X', 'stream', '-c', 'fast', '--no-password'], env)
    await tool(binary(config, 'pg_verifybackup'), [plain], env)
    const pgManifest = JSON.parse(await readFile(path.join(plain, 'backup_manifest'), 'utf8')) as { 'WAL-Ranges': Array<{ Timeline: number; 'Start-LSN': string; 'End-LSN': string }> }
    const range = pgManifest['WAL-Ranges'][0]
    if (!range) throw new Error('Physical backup has no WAL consistency range.')
    const manifest: RecoveryManifest = { version: 1, id, created_at: new Date().toISOString(), database: config.db.database, postgres_major: '17', system_identifier: systemId!, timeline: range.Timeline, start_lsn: range['Start-LSN'], end_lsn: range['End-LSN'], directories: [], files: [], signature: '' }
    for (const file of await walk(plain, '', manifest.directories)) {
      const encrypted = `encrypted/${file}.gcm`
      const proof = await encryptFile({ inputPath: safeRecoveryPath(plain, file), outputPath: safeRecoveryPath(stage, encrypted), key })
      manifest.files.push({ path: file, encrypted, ...proof })
    }
    manifest.signature = signRecoveryManifest(manifest, key)
    await writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest), { flag: 'wx', mode: 0o600 })
    await rm(plain, { recursive: true }) // Only this nonce-named plaintext staging directory.
    await rename(stage, path.join(root, id))
    published = true
    return { id, created_at: manifest.created_at, start_lsn: manifest.start_lsn, end_lsn: manifest.end_lsn, files: manifest.files.length, encrypted: true, restore_verified: false }
  } finally {
    let cleanupFailed = false
    if (!published) {
      try { await rm(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) }
      catch { cleanupFailed = true }
    }
    await release()
    if (cleanupFailed) {
      throw new Error(`Recovery backup was not published, and plaintext staging could not be removed from ${stage}. It may contain unencrypted database files; keep the folder private and have an administrator secure it before retrying.`)
    }
  }
}

/** Materialise only in a newly-created, caller-owned drill directory. No live target accepted. */
export async function materializeRecoveryBase(config: ServiceConfig, id: string, drillRoot: string) {
  requireLiveRecovery(config, 'restore')
  if (!ID.test(id)) throw new Error('Choose a valid recovery package identifier.')
  const root = recoveryRoot(config)
  const packageRoot = path.join(root, id)
  if ((await lstat(packageRoot)).isSymbolicLink()) throw new Error('Linked recovery packages are refused.')
  const key = loadEncryptionKey({ keyFile: config.backup.keyFile })
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'manifest.json'), 'utf8')) as RecoveryManifest
  verifyRecoveryManifest(manifest, key)
  if (manifest.id !== id || manifest.database !== config.db.database) throw new Error('Recovery package belongs to a different database.')
  const destination = path.join(drillRoot, 'data')
  await mkdir(destination, { recursive: false }) // Existing targets are never overwritten.
  for (const directory of manifest.directories) await mkdir(safeRecoveryPath(destination, directory), { recursive: true, mode: 0o700 })
  const canonicalPackage = await realpath(packageRoot)
  for (const file of manifest.files) {
    const source = safeRecoveryPath(packageRoot, file.encrypted)
    if ((await lstat(source)).isSymbolicLink() || !(await realpath(source)).toLowerCase().startsWith(canonicalPackage.toLowerCase() + path.sep)) throw new Error('Linked encrypted files are refused.')
    await decryptFile({ encryptedPath: source, outputPath: safeRecoveryPath(destination, file.path), key, expectedSha256: file.sha256, expectedPlaintextSha256: file.plaintextSha256 })
  }
  await tool(binary(config, 'pg_verifybackup'), [destination], process.env)
  return { manifest, destination }
}

function quoteCommand(value: string): string {
  if (!value || /[%!"&|<>^\r\n]/.test(value)) throw new Error('Recovery tool paths contain unsupported command characters.')
  return `"${value.replaceAll('\\', '/')}"`
}
function literal(value: string) { return `'${value.replaceAll("'", "''")}'` }
async function unusedPort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { const address = server.address(); server.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No isolated recovery port available.'))) })
  })
}

/** Prove a point in time in a NEW, loopback-only, never-promoted copy. */
export async function runPointInTimeDrill(config: ServiceConfig, id: string, targetTime: string, inspect?: (client: InstanceType<typeof pg.Client>) => Promise<void>) {
  requireLiveRecovery(config, 'verify')
  // V13 phase diagnostics (opt-in): separate monotonic markers per phase so
  // a hang names its stage instead of surfacing as one bare timeout.
  const drillPhase = (name: string) => {
    if (process.env.BAR_LOCAL_DRILL_DEBUG === '1') console.log(`physical-drill phase ${name} at ${new Date().toISOString()}`)
  }
  drillPhase('start')
  const targetCheck = validateDrillTarget(targetTime, null, Date.now())
  if (!targetCheck.ok) throw new Error(targetCheck.reason)
  if (!config.recovery?.walKeyFile) throw new Error('The protected WAL recovery key is not configured.')
  const root = recoveryRoot(config)
  const backupKey = loadEncryptionKey({ keyFile: config.backup.keyFile })
  const release = await lock(root, config)
  const drillRoot = path.join(root, `drill-${randomUUID()}`)
  let reportToSave: (Record<string, unknown> & { cleanup: { cluster_stopped: boolean; data_removed: boolean; message?: string }; signature: string }) | null = null
  let cleanupRecord: Record<string, unknown> | null = null
  let port: number
  let recoveryManifest: RecoveryManifest
  const data = path.join(drillRoot, 'data')
  let directDrill: ReturnType<typeof spawn> | undefined
  try {
    if (!ID.test(id)) throw new Error('Choose a valid recovery package identifier.')
    const packageRoot = path.join(recoveryRoot(config), id)
    recoveryManifest = JSON.parse(await readFile(path.join(packageRoot, 'manifest.json'), 'utf8')) as RecoveryManifest
    verifyRecoveryManifest(recoveryManifest, backupKey)
    const live = await admin(config)
    let currentSystemIdentifier = ''
    try {
      currentSystemIdentifier = String((await live.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0]?.id ?? '')
    } finally { await live.end() }
    if (!/^\d+$/.test(currentSystemIdentifier) || recoveryManifest.system_identifier !== currentSystemIdentifier) {
      throw new Error('The selected recovery base belongs to a different PostgreSQL cluster identity. It was not restored; ask the owner to verify this Bar and its recovery chain before continuing.')
    }
    // Refuse an earlier-than-base target before any decrypt/materialize work:
    // an unsupported target must never reach the verifier (RS08).
    const beforeBaseCheck = validateDrillTarget(targetTime, recoveryManifest.created_at, Date.now())
    if (!beforeBaseCheck.ok) throw new Error(beforeBaseCheck.reason)
    const baseBytes = recoveryManifest.files.reduce((sum, file) => sum + BigInt(file.plaintextBytes), 0n)
    const requiredBytes = recoveryDrillRequiredBytes(baseBytes)
    const volume = await statfs(root, { bigint: true })
    const freeBytes = volume.bavail * volume.bsize
    if (freeBytes < requiredBytes) {
      throw new Error(`Storage space is low for recovery verification. It needs about ${gibibytes(requiredBytes, true).toFixed(1)} GiB for the isolated database copy and WAL replay; ${gibibytes(freeBytes).toFixed(1)} GiB is free. Free another ${gibibytes(requiredBytes - freeBytes, true).toFixed(1)} GiB on this backup drive and try again.`)
    }
    await mkdir(drillRoot, { mode: 0o700 })
    port = await unusedPort()
    // V13: persist the cleanup record BEFORE materializing the clone, so a
    // crash at any later point leaves identity-proven reclaim evidence.
    cleanupRecord = {
      run_id: path.basename(drillRoot),
      drill_root: path.resolve(drillRoot),
      data: path.resolve(data),
      port,
      system_identifier: currentSystemIdentifier,
      started_at: new Date().toISOString(),
      state: 'started'
    }
    await writeDrillCleanupRecord(drillRoot, cleanupRecord)
  } catch (error) {
    try { await release() } catch { /* preserve the original setup error */ }
    throw error
  }
  try {
    drillPhase('materialize:start')
    const restored = await materializeRecoveryBase(config, id, drillRoot)
    drillPhase('materialize:done')
    const restore = `${quoteCommand(process.execPath)} ${quoteCommand(path.join(config.service.root, 'scripts', 'wal-archive.mjs'))} restore --wal-name "%f" --archive-dir ${quoteCommand(config.recovery.walDir)} --key-file ${quoteCommand(config.recovery.walKeyFile)} --target "%p"`
    // Explicitly override every copied live bind/SSL/archive setting. Only the
    // nonce-named drill target is changed. Never promote or serve till traffic.
    const postgresTime = targetTime.replace('T', ' ').replace(/Z$/, '+00:00')
    await writeFile(path.join(data, 'postgresql.auto.conf'), `listen_addresses='127.0.0.1'\nport=${port}\nssl=off\narchive_mode=off\nhot_standby=on\nrestore_command=${literal(restore)}\nrecovery_target_time=${literal(postgresTime)}\nrecovery_target_action='pause'\nrecovery_target_timeline='latest'\n`, { mode: 0o600 })
    await writeFile(path.join(data, 'pg_hba.conf'), 'host all all 127.0.0.1/32 trust\nhost all all ::1/128 reject\n', { mode: 0o600 })
    await writeFile(path.join(data, 'recovery.signal'), '', { flag: 'wx', mode: 0o600 })
    drillPhase('pgctl-start:start')
    try {
      await tool(binary(config, 'pg_ctl'), ['-D', data, '-l', path.join(drillRoot, 'postgres.log'), '-w', 'start'], process.env, 180000)
    } catch (error) {
      // Some managed Windows tokens cannot be restricted again by pg_ctl.
      // Start only the newly materialised, nonce-owned drill. The existing
      // readiness check still verifies its exact data path and recovery state.
      if (process.platform !== 'win32' || !(error instanceof Error) || !/could not create restricted token: error code 87/i.test(error.message)) throw error
      if (path.resolve(await realpath(data)).toLowerCase() !== path.resolve(data).toLowerCase()
        || await lstat(path.join(data, 'postmaster.pid')).then(() => true, () => false)) throw error
      const fd = openSync(path.join(drillRoot, 'postgres.log'), 'a')
      try {
        directDrill = spawn(binary(config, 'postgres'), ['-D', data], { env: process.env, windowsHide: true, stdio: ['ignore', fd, fd] })
        directDrill.once('error', () => {})
      } finally { closeSync(fd) }
    }
    drillPhase('pgctl-start:done')
    let client: InstanceType<typeof pg.Client> | null = null
    let paused = false
    for (let attempt = 0; attempt < 120; attempt++) {
      client = new pg.Client({ host: '127.0.0.1', port, database: config.db.database, user: 'postgres', connectionTimeoutMillis: 2000, application_name: 'bar-local-pitr-drill' })
      try {
        await client.connect()
        const row = (await client.query("SELECT current_setting('data_directory') AS directory, pg_is_in_recovery() AS recovering, pg_get_wal_replay_pause_state() AS state")).rows[0]
        if (path.resolve(row.directory).toLowerCase() !== path.resolve(data).toLowerCase()) throw new Error('Recovery drill identity mismatch.')
        paused = row.recovering === true && row.state === 'paused'
        if (paused) break
      } catch (error) { if (error instanceof Error && error.message.includes('identity mismatch')) throw error }
      await client.end().catch(() => {}); client = null
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    drillPhase(paused ? 'pause:reached' : 'pause:timeout')
    if (!paused || !client) throw new Error('The requested recovery point was not reached. Missing WAL or a recovery target without a later archived commit must not be treated as a successful restore.')
    // Bind the live postmaster identity into the cleanup record so an
    // abandoned-clone reclaim can prove pid + start epoch exactly.
    try {
      const parsed = parsePostmasterPid(await readFile(path.join(data, 'postmaster.pid'), 'utf8'))
      if (parsed && cleanupRecord) {
        cleanupRecord = { ...cleanupRecord, postmaster_pid: parsed.pid, postmaster_start_epoch: parsed.startEpoch }
        await writeDrillCleanupRecord(drillRoot, cleanupRecord)
      }
    } catch { /* enrichment is best-effort; the legacy start-window check still applies */ }
    try {
      const verification = await verifyRestoredDatabase({ query: async (sql, params) => client!.query(sql, params ? [...params] : undefined) }, { readOnlySnapshot: true, migrationsDir: config.backup.migrationsDir, expectedMigrationOwner: 'bar_local_migrator', runtimeRole: config.db.user, runtimeHost: '127.0.0.1', runtimePort: port, runtimeDatabase: config.db.database, runtimeUser: config.db.user, runtimePassword: config.db.password })
      drillPhase('verify:start')
      if (!verification.ok) throw new Error(`Recovered financial/security invariants did not pass: ${verification.checks.filter(check => check.status === 'fail').map(check => `${check.name} (${check.detail})`).join('; ')}. The copy remains unqualified.`)
      drillPhase('verify:done')
      await inspect?.(client)
      drillPhase('inspect:done')
      const replay = (await client.query('SELECT pg_last_wal_replay_lsn()::text AS lsn, pg_last_xact_replay_timestamp() AS last_transaction')).rows[0]
      const report = { verified: true, promoted: false, activation_verified: false, live_data_changed: false, base_id: id, base_created_at: restored.manifest.created_at, source_digest: restored.manifest.signature, requested_time: targetTime, actual_reached_at: replay.last_transaction, system_identifier: restored.manifest.system_identifier, replay_lsn: replay.lsn, last_transaction: replay.last_transaction, checks: verification.checks, completed_at: new Date().toISOString(), cleanup: { cluster_stopped: false, data_removed: false } }
      reportToSave = { ...report, signature: signRestoreReport(report, backupKey) }
      await mkdir(path.join(root, 'reports'), { recursive: true })
      await writeFile(path.join(root, 'reports', `${path.basename(drillRoot)}.json`), JSON.stringify(reportToSave), { flag: 'wx', mode: 0o600 })
      return report
    } finally { await client.end() }
    drillPhase('cleanup:start')
  } finally {
    try {
      if (await lstat(path.join(data, 'postmaster.pid')).then(() => true, () => false)) {
        const identity = (await readFile(path.join(data, 'postmaster.pid'), 'utf8')).split(/\r?\n/)
        if (path.resolve(identity[1] ?? '').toLowerCase() !== path.resolve(data).toLowerCase() || Number(identity[3]) !== port) throw new Error('Refusing to stop a recovery process whose identity changed.')
        await tool(binary(config, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], process.env, 60000)
      }
      if (directDrill && directDrill.exitCode === null && !await lstat(path.join(data, 'postmaster.pid')).then(() => true, () => false)) directDrill.kill()
      if (reportToSave) reportToSave.cleanup.cluster_stopped = true
      let cleanupError: string | null = null
      const drillPathIsOwned = (await realpath(drillRoot)).toLowerCase() === path.resolve(drillRoot).toLowerCase()
      const dataInfo = await lstat(data).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      })
      if (dataInfo) {
        if (!drillPathIsOwned || dataInfo.isSymbolicLink() || !dataInfo.isDirectory()
          || (await realpath(data)).toLowerCase() !== path.resolve(data).toLowerCase()) {
          throw new Error('Refusing to remove a recovery drill data path whose identity changed.')
        }
        try {
          // Drill data is a plaintext restored database. Remove it after every
          // completed or failed drill; retain only logs and the authenticated
          // encrypted source package as evidence.
          await rm(data, { recursive: true, maxRetries: 10, retryDelay: 500 })
          if (reportToSave) reportToSave.cleanup.data_removed = true
        } catch {
          cleanupError = `Temporary plaintext recovery data remains at ${data}; keep it private and have an administrator secure or remove it before another recovery drill.`
          if (reportToSave) reportToSave.cleanup.message = cleanupError
        }
      }
      const priorRecord = await readFile(path.join(drillRoot, 'cleanup-record.json'), 'utf8')
        .then((raw) => JSON.parse(raw) as Record<string, unknown>)
        .catch(() => null)
      await writeDrillCleanupRecord(drillRoot, {
        run_id: path.basename(drillRoot),
        drill_root: path.resolve(drillRoot),
        data: path.resolve(data),
        port,
        // Preserve the identity proven at drill start; the completed
        // record must not rewrite when the drill began.
        started_at: typeof priorRecord?.started_at === 'string' ? priorRecord.started_at : new Date().toISOString(),
        state: 'completed',
        completed_at: new Date().toISOString(),
        cluster_stopped: reportToSave ? reportToSave.cleanup.cluster_stopped : true,
        data_removed: !dataInfo || reportToSave?.cleanup.data_removed === true
      }).catch(() => {})
      if (reportToSave) {
        reportToSave.signature = signRestoreReport(reportToSave, backupKey)
        // Atomic publish: a crash mid-write must never leave a torn report;
        // the prior wx-written report (cleanup incomplete) remains visible.
        const reportFile = path.join(root, 'reports', `${path.basename(drillRoot)}.json`)
        const reportTmp = `${reportFile}.tmp-${process.pid}`
        await writeFile(reportTmp, JSON.stringify(reportToSave), { mode: 0o600 })
        await rename(reportTmp, reportFile)
      }
      if (cleanupError) throw new Error(cleanupError)
    } finally { await release() }
  }
}

/** Portable owner-held recovery material; no plaintext key leaves this function. */
export async function exportRecoveryKeys(config: ServiceConfig, passphrase: string) {
  requireLiveRecovery(config, 'export')
  if (passphrase.length < 12 || passphrase.length > 1024) throw new Error('Use a recovery passphrase of12–1024 characters.')
  if (!config.recovery?.walKeyFile) throw new Error('A WAL recovery key has not been provisioned.')
  const backup = loadEncryptionKey({ keyFile: config.backup.keyFile })
  const wal = await readFile(config.recovery.walKeyFile, 'utf8')
  if (!/^[a-f0-9]{64}\s*$/i.test(wal)) throw new Error('The WAL recovery key has an unsupported format.')
  const salt = randomBytes(16), nonce = randomBytes(12)
  const derived = scryptSync(passphrase, salt, 32)
  const cipher = createCipheriv('aes-256-gcm', derived, nonce)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ version: 2, backup_key: backup.material.toString('hex'), backup_key_kdf: backup.kdf, wal_key: wal.trim(), created_at: new Date().toISOString() })), cipher.final()])
  return { version: 1, algorithm: 'scrypt-aes-256-gcm', salt: salt.toString('hex'), nonce: nonce.toString('hex'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('hex') }
}
export function unlockRecoveryKeys(bundle: { version: number; algorithm: string; salt: string; nonce: string; ciphertext: string; tag: string }, passphrase: string): { version: 2; backup_key: string; backup_key_kdf: 'raw' | 'scrypt'; wal_key: string; created_at: string } {
  if (bundle.version !== 1 || bundle.algorithm !== 'scrypt-aes-256-gcm' || !/^[a-f0-9]{32}$/.test(bundle.salt) || !/^[a-f0-9]{24}$/.test(bundle.nonce) || !/^[a-f0-9]{32}$/.test(bundle.tag) || bundle.ciphertext.length > 8192) throw new Error('Recovery key bundle is invalid.')
  try {
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, Buffer.from(bundle.salt, 'hex'), 32), Buffer.from(bundle.nonce, 'hex'))
    decipher.setAuthTag(Buffer.from(bundle.tag, 'hex'))
    const decoded = JSON.parse(Buffer.concat([decipher.update(Buffer.from(bundle.ciphertext, 'base64')), decipher.final()]).toString('utf8'))
    const legacyRawKey = decoded.version === 1 && /^[a-f0-9]{64}$/.test(decoded.backup_key)
    const backupKdf = decoded.version === 2 ? decoded.backup_key_kdf : 'raw'
    // RS07: a bundle whose decrypted payload lacks a required key segment
    // is INCOMPLETE (specific refusal), distinct from a wrong passphrase.
    // Present-but-malformed material stays an altered-bundle failure.
    if (typeof decoded.backup_key !== 'string' || decoded.backup_key.length === 0
      || typeof decoded.wal_key !== 'string' || decoded.wal_key.length === 0) {
      throw new Error('Recovery key bundle is incomplete: a required key segment is missing.')
    }
    const validBackupKey = typeof decoded.backup_key === 'string'
      && /^[a-f0-9]+$/.test(decoded.backup_key)
      && decoded.backup_key.length >= 32
      && decoded.backup_key.length <= 8192
      && decoded.backup_key.length % 2 === 0
      && (backupKdf === 'scrypt' || (backupKdf === 'raw' && decoded.backup_key.length === 64))
    if ((!legacyRawKey && decoded.version !== 2) || !validBackupKey
      || (backupKdf !== 'raw' && backupKdf !== 'scrypt')
      || !/^[a-f0-9]{64}$/.test(decoded.wal_key)
      || typeof decoded.created_at !== 'string' || !Number.isFinite(Date.parse(decoded.created_at))) throw new Error('Invalid recovery key material.')
    return { version: 2, backup_key: decoded.backup_key, backup_key_kdf: backupKdf, wal_key: decoded.wal_key, created_at: decoded.created_at }
  } catch (error) {
    // Preserve the specific incomplete-bundle refusal; every other failure
    // (wrong passphrase, tampered ciphertext, malformed material) keeps
    // the existing safe message and never reveals which check failed.
    if (error instanceof Error && error.message.startsWith('Recovery key bundle is incomplete')) throw error
    throw new Error('Recovery passphrase is incorrect or the key bundle was altered.')
  }
}

export interface RecoveryAuthorityIdentity {
  readonly business_id: string
  readonly authority_id: string
}

export type LoadRecoveryAuthorityFn = () => Promise<RecoveryAuthorityIdentity> | RecoveryAuthorityIdentity

function replacementCandidateAuthority(config: ServiceConfig): RecoveryAuthorityIdentity | null {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate) return null
  return { business_id: candidate.business_id, authority_id: candidate.authority_id }
}

/**
 * THIS Bar's configured authority identity, from trusted service state
 * only — never from the renderer or the bundle. In replacement-candidate
 * mode the signed candidate manifest is the configured identity; otherwise
 * the commissioned authority row of THIS Bar's database is read through
 * the protected admin connection. Throws when neither is available, so
 * callers fail closed (check unavailable / proof reads pending).
 */
export async function loadConfiguredAuthority(config: ServiceConfig): Promise<RecoveryAuthorityIdentity> {
  const candidate = replacementCandidateAuthority(config)
  if (candidate) return candidate
  const client = await admin(config)
  try {
    const row = (await client.query("SELECT business_id::text AS business_id, authority_id::text AS authority_id FROM bar_local.authority WHERE singleton")).rows[0] as Record<string, unknown> | undefined
    const businessId = typeof row?.business_id === 'string' ? row.business_id : ''
    const authorityId = typeof row?.authority_id === 'string' ? row.authority_id : ''
    if (!/^[0-9a-f-]{36}$/i.test(businessId) || !/^[0-9a-f-]{36}$/i.test(authorityId)) {
      throw new Error('The commissioned authority identity is missing or invalid.')
    }
    return { business_id: businessId.toLowerCase(), authority_id: authorityId.toLowerCase() }
  } finally { await client.end() }
}

/**
 * RS07 trusted check: unlock the owner-reopened bundle in this process and
 * prove it belongs to THIS Bar by comparing the unlocked backup + WAL keys
 * against this Bar's configured keys and binding the proof to this Bar's
 * configured business/authority identity. Only the nonsecret version-2
 * proof { bundle_sha256, key_generation, wal_key_generation, business_id,
 * authority_id, checked_at } is persisted (next to the other recovery
 * state); passphrase/key material are never stored or returned.
 * Mismatch/failure throws before any write, leaving prior proof.
 * `loadAuthority` lets the admin route supply the identity it verified
 * through the runtime pool (service_authority); when omitted the
 * configured identity is resolved here.
 */
export async function checkRecoveryKeys(
  config: ServiceConfig,
  bundleInput: unknown,
  passphrase: unknown,
  loadAuthority?: LoadRecoveryAuthorityFn
): Promise<RecoveryKeyCheckProof> {
  requireLiveRecovery(config, 'check')
  const proof = await checkRecoveryKeyBundle({
    bundleInput,
    passphrase,
    unlock: (bundle, pass) => unlockRecoveryKeys(bundle, pass),
    loadConfigured: async () => {
      if (!config.recovery?.walKeyFile) throw new Error('A WAL recovery key has not been provisioned.')
      const backup = loadEncryptionKey({ keyFile: config.backup.keyFile })
      const wal = await readFile(config.recovery.walKeyFile, 'utf8')
      if (!/^[a-f0-9]{64}\s*$/i.test(wal)) throw new Error('The WAL recovery key has an unsupported format.')
      const authority = loadAuthority ? await loadAuthority() : await loadConfiguredAuthority(config)
      return {
        backupMaterial: backup.material,
        backupKdf: backup.kdf,
        backupFingerprint: backup.fingerprint,
        walKeyHex: wal.trim().toLowerCase(),
        businessId: authority.business_id,
        authorityId: authority.authority_id
      }
    }
  })
  return writeKeyCheckProof(recoveryRoot(config), proof)
}

/**
 * Current bound identity for reading stored proof: both key generations
 * plus this Bar's configured authority. Any element that cannot be read
 * makes the whole expectation unavailable (null), so stored proof reads
 * as pending/recheck rather than verified.
 */
async function currentProofExpectation(
  config: ServiceConfig,
  backupFingerprint: string,
  authority: RecoveryAuthorityIdentity | null,
  loadAuthority?: LoadRecoveryAuthorityFn
): Promise<ProofIdentityExpectation | null> {
  try {
    if (!config.recovery?.walKeyFile) return null
    const wal = await readFile(config.recovery.walKeyFile, 'utf8')
    if (!/^[a-f0-9]{64}\s*$/i.test(wal)) return null
    const resolved = authority ?? (loadAuthority ? await loadAuthority() : await loadConfiguredAuthority(config))
    return {
      key_generation: backupFingerprint,
      wal_key_generation: walKeyFingerprint(wal.trim().toLowerCase()),
      business_id: resolved.business_id.toLowerCase(),
      authority_id: resolved.authority_id.toLowerCase()
    }
  } catch {
    return null
  }
}

export async function readRecoveryKeyCheckProof(
  config: ServiceConfig,
  loadAuthority?: LoadRecoveryAuthorityFn
): Promise<RecoveryKeyCheckProof | null> {
  requireLiveRecovery(config, 'inspect')
  let generation: string
  try {
    generation = loadEncryptionKey({ keyFile: config.backup.keyFile }).fingerprint
  } catch {
    return null
  }
  const expected = await currentProofExpectation(config, generation, replacementCandidateAuthority(config), loadAuthority)
  if (!expected) return null
  return readKeyCheckProof(recoveryRoot(config), expected)
}
