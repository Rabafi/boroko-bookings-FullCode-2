import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import path from 'node:path'
import type { ServiceConfig } from '../config.js'
import { createRecoveryBase, recoveryRoot, recoveryStatus, runPointInTimeDrill } from './recovery.js'
import { copyRecoverySet } from './recoveryCopy.js'
import { recoveryCopyDestination } from './recoveryDestination.js'
import { validateDrillTarget } from './recoveryDrillTarget.js'
import { dailyBaseDue, dailyBaseJobId } from './recoveryScheduleLogic.js'

const instance = randomUUID()
const active = new Map<string, Promise<void>>()
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export type RecoveryJobRequest = { id: string; kind: 'base' | 'drill' | 'copy'; base_id?: string; target_time?: string; reason: string }
/**
 * RS02 crash-resume proof seam: production callers pass nothing and get
 * the real operations; tests inject counting fakes to prove a restart
 * rehydrates the persisted record and NEVER re-dispatches the work.
 */
export interface RecoveryJobWork {
  readonly createBase?: (config: ServiceConfig) => Promise<unknown>
  readonly copySet?: (config: ServiceConfig) => Promise<unknown>
  readonly drill?: (config: ServiceConfig, baseId: string, targetTime: string) => Promise<unknown>
}
type Job = { id: string; kind: string; request_hash: string; instance: string; state: 'running' | 'complete' | 'failed' | 'interrupted'; started_at: string; completed_at?: string; result?: unknown; error?: string }

function codedValidation(message: string) {
  return Object.assign(new Error(message), { code: 'VALIDATION_FAILED' })
}

function location(config: ServiceConfig, id: string) {
  if (!UUID.test(id)) throw new Error('A stable recovery request UUID is required.')
  return path.join(recoveryRoot(config), 'jobs', `${id}.json`)
}
async function replace(file: string, job: Job) {
  const staging = `${file}.${randomUUID()}.tmp`
  const handle = await open(staging, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(job)); await handle.sync() }
  finally { await handle.close() }
  await rename(staging, file)
}
export async function recoveryJobStatus(config: ServiceConfig, id: string): Promise<Job | null> {
  if (config.training) throw new Error('Practice mode cannot inspect live recovery jobs.')
  const file = location(config, id)
  let encoded: string
  try { encoded = await readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  const record = JSON.parse(encoded) as Job
  if (record.id !== id || !['running', 'complete', 'failed', 'interrupted'].includes(record.state)) throw new Error('Saved recovery job is invalid; keep its evidence for repair.')
  if (record.state === 'running' && record.instance !== instance) return { ...record, state: 'interrupted', error: 'The service restarted before this recovery result was recorded. Inspect retained recovery evidence and repair any orphaned recovery lock before starting a new request.' }
  return record
}
/** A lost HTTP reply never creates a second backup/drill. Same ID + changed payload is refused. */
export async function startRecoveryJob(config: ServiceConfig, request: RecoveryJobRequest, jobWork: RecoveryJobWork = {}) {
  if (config.training) throw new Error('Practice mode cannot start a live recovery job.')
  if (!['base', 'drill', 'copy'].includes(request.kind) || request.reason.trim().length < 8 || request.reason.length > 500) throw new Error('Choose a recovery action and a reason of8–500 characters.')
  if (request.kind === 'drill' && (!request.base_id || !UUID.test(request.base_id) || !request.target_time)) throw new Error('Choose a recovery package and an explicit target time.')
  // RS08: unsupported targets are refused synchronously, before any job is
  // created or dispatched. The drill itself still re-validates against the
  // authenticated manifest; this pre-check only reads its created_at instant
  // so invalid, future or earlier-than-base choices fail with the reason now.
  if (request.kind === 'drill') {
    const targetCheck = validateDrillTarget(request.target_time, null, Date.now())
    if (!targetCheck.ok) throw codedValidation(targetCheck.reason)
    let baseCreatedAt: string
    try {
      const manifest = JSON.parse(await readFile(path.join(recoveryRoot(config), request.base_id!, 'manifest.json'), 'utf8')) as { created_at?: unknown }
      if (typeof manifest.created_at !== 'string' || !Number.isFinite(Date.parse(manifest.created_at))) throw new Error('missing base instant')
      baseCreatedAt = manifest.created_at
    } catch {
      throw codedValidation('That recovery base is not stored on this Bar. Choose a base from the authenticated list, then try again. Nothing was started.')
    }
    const beforeBase = validateDrillTarget(request.target_time, baseCreatedAt, Date.now())
    if (!beforeBase.ok) throw codedValidation(beforeBase.reason)
  }
  const file = location(config, request.id)
  const requestHash = createHash('sha256').update(JSON.stringify([request.kind, request.base_id ?? null, request.target_time ?? null, request.reason])).digest('hex')
  await mkdir(path.dirname(file), { recursive: true })
  let handle
  try { handle = await open(file, 'wx', 0o600) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    // RS02 cross-tab/process claim: the winning caller creates the file
    // with 'wx' and writes the record immediately after, so a concurrent
    // second caller can briefly observe an empty file. Retry the read
    // briefly instead of failing — the loser must return the winner's
    // existing job WITHOUT dispatching any work a second time. A file
    // that stays unreadable still fails closed with its original error
    // and is preserved for inspection.
    let existing: Job | null = null
    let lastReadError: unknown = null
    for (let attempt = 0; attempt < 20 && !existing; attempt++) {
      try { existing = await recoveryJobStatus(config, request.id) }
      catch (readError) {
        lastReadError = readError
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    if (!existing) {
      if (lastReadError) throw lastReadError
      throw new Error('The saved recovery job disappeared. Preserve recovery evidence before retrying.')
    }
    if (existing.request_hash !== requestHash) throw new Error('This recovery request ID belongs to a different action. Keep the original request.')
    return existing
  }
  const job: Job = { id: request.id, kind: request.kind, request_hash: requestHash, instance, state: 'running', started_at: new Date().toISOString() }
  try { await handle.writeFile(JSON.stringify(job)); await handle.sync() }
  finally { await handle.close() }
  const work = (async () => {
    try {
      if (request.kind === 'base') {
        const baseResult = await (jobWork.createBase ?? createRecoveryBase)(config)
        // RS06: durably record local completion BEFORE the second copy, so a
        // failed/missing copy never erases the saved base from the evidence.
        job.result = baseResult
        await replace(file, job)
        try {
          if (await recoveryCopyDestination(config)) {
            job.result = { ...(baseResult as Record<string, unknown>), secondary_copy: await (jobWork.copySet ?? copyRecoverySet)(config) }
          }
        } catch (copyError) {
          // Partial success stays explicit: the base is saved on this PC and
          // retrying the copy reuses it (no second base is created).
          job.result = { ...(baseResult as Record<string, unknown>), secondary_copy_error: copyError instanceof Error ? copyError.message : 'The separate-drive copy did not finish.' }
          job.state = 'failed'
          job.error = 'The recovery base was saved on this PC, but the separate-drive copy did not finish. Retry the copy from Local Recovery; the saved base will be reused and no new base will be created.'
          job.completed_at = new Date().toISOString()
          await replace(file, job)
          return
        }
      } else if (request.kind === 'copy') {
        job.result = await (jobWork.copySet ?? copyRecoverySet)(config)
      } else {
        job.result = await (jobWork.drill ?? runPointInTimeDrill)(config, request.base_id!, request.target_time!)
      }
      job.state = 'complete'
    } catch (error) {
      job.state = 'failed'; job.error = error instanceof Error ? error.message : 'Recovery could not be verified.'
    }
    job.completed_at = new Date().toISOString()
    await replace(file, job)
  })().finally(() => active.delete(file))
  active.set(file, work)
  // Retain failure in the job record; do not turn a disconnected response into
  // a second operation or an unhandled worker rejection.
  void work.catch(() => {})
  return { ...job }
}
export async function drainRecoveryJobs() { await Promise.allSettled([...active.values()]) }

/** Daily encrypted base; WAL continues independently through PostgreSQL archiving. */
export function startRecoverySchedule(config: ServiceConfig, logger: { error?: (value: { event: string; message: string }) => void }) {
  if (!config.recovery?.enabled || config.training || config.replication.role === 'standby') return () => {}
  let checking = false
  let stopped = false
  const tick = async () => {
    if (checking || stopped || active.size) return
    checking = true
    try {
      const status = await recoveryStatus(config)
      if (!status.archive.enabled) return
      // RS05: only an authenticated base for THIS database/cluster/major
      // satisfies the daily check; another Bar/cluster's fresh base cannot
      // suppress this host's base, and an unverifiable identity fails closed.
      if (!dailyBaseDue(status.packages, status.current_system_identifier, status.current_postgres_major, Date.now())) return
      const today = new Date().toISOString().slice(0, 10)
      // Stable across service restarts; a failed daily job is visible rather than
      // endlessly generating new backup attempts and filling the disk.
      const id = dailyBaseJobId(today)
      if (!stopped) await startRecoveryJob(config, { id, kind: 'base', reason: 'Scheduled daily encrypted physical recovery base' })
    } catch (error) { logger.error?.({ event: 'recovery.schedule.failed', message: error instanceof Error ? error.message : 'Recovery schedule unavailable' }) }
    finally { checking = false }
  }
  const timer = setInterval(() => void tick(), 60000)
  timer.unref()
  return () => { stopped = true; clearInterval(timer) }
}
