import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startRecoveryJob, recoveryJobStatus, drainRecoveryJobs } from '../dist/operations/recoveryJobs.js'
import { repairRecoveryLock } from '../dist/operations/recovery.js'

test('recovery jobs persist failure and matching replay while refusing changed request reuse', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-recovery-jobs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const request = { id: randomUUID(), kind: 'base', reason: 'A synthetic isolated request' }

  // Practice mode fails closed at the job boundary: nothing is started,
  // nothing is persisted, and live job evidence cannot be inspected.
  const practiceConfig = { training: { instanceId: randomUUID() }, backup: { dir: root } }
  await assert.rejects(recoveryJobStatus(practiceConfig, request.id), /Practice mode/)
  await assert.rejects(startRecoveryJob(practiceConfig, request), /Practice mode/)
  await assert.rejects(access(path.join(root, 'physical-recovery', 'jobs', `${request.id}.json`)))

  // A disposable non-training config exercises persistence: the base attempt
  // fails (no live database behind this stub config) and that failure is
  // durably recorded under the stable request ID.
  const config = { backup: { dir: root } }
  assert.equal(await recoveryJobStatus(config, request.id), null)
  await startRecoveryJob(config, request)
  await drainRecoveryJobs()
  const first = await recoveryJobStatus(config, request.id)
  assert.equal(first.state, 'failed')
  assert.equal(typeof first.error, 'string')
  assert.ok(first.error.length > 0)
  const second = await startRecoveryJob(config, request)
  assert.deepEqual(second, first)
  await assert.rejects(startRecoveryJob(config, { ...request, reason: 'A different recovery request' }), /different action/)
  const rootPath = path.join(root, 'physical-recovery')
  await writeFile(path.join(rootPath, 'recovery.lock'), JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }))
  await assert.rejects(repairRecoveryLock(config), /still present/)
  const interrupted = { ...first, id: randomUUID(), instance: 'a previous service process', state: 'running' }
  await mkdir(path.join(rootPath, 'jobs'), { recursive: true })
  await writeFile(path.join(rootPath, 'jobs', `${interrupted.id}.json`), JSON.stringify(interrupted))
  assert.equal((await recoveryJobStatus(config, interrupted.id)).state, 'interrupted')
})

test('RS02 crash-resume at the persisted-job level: restart rehydrates, polls the same ID, never re-dispatches', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-recovery-crash-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = { backup: { dir: root } }
  const request = { id: randomUUID(), kind: 'base', reason: 'A synthetic crash-resume request' }

  // Counting fake work: dispatch is observable, and the deferred promise
  // holds the job in 'running' so the process can "die" mid-poll.
  let dispatches = 0
  let releaseWork
  const work = {
    createBase: async () => {
      dispatches += 1
      return await new Promise(resolve => { releaseWork = () => resolve({ id: 'synthetic-base', files: 1 }) })
    }
  }

  const started = await startRecoveryJob(config, request, work)
  assert.equal(started.state, 'running')
  assert.equal(dispatches, 1)
  const jobFile = path.join(root, 'physical-recovery', 'jobs', `${request.id}.json`)
  const persistedBefore = JSON.parse(await readFile(jobFile, 'utf8'))
  assert.equal(persistedBefore.instance, started.instance)

  // Simulated process death mid-poll: the persisted record now belongs to
  // a previous service instance (a restarted service reads its own new
  // instance id against the dead writer's record).
  await writeFile(jobFile, JSON.stringify({ ...persistedBefore, instance: 'a-dead-service-process' }))

  // Restart rehydrates: status polls the SAME request ID and reads the
  // dead writer's running job as interrupted (terminal, reviewable).
  const rehydrated = await recoveryJobStatus(config, request.id)
  assert.equal(rehydrated.id, request.id)
  assert.equal(rehydrated.kind, 'base')
  assert.equal(rehydrated.state, 'interrupted')
  assert.match(rehydrated.error, /restarted/)
  const repolled = await recoveryJobStatus(config, request.id)
  assert.deepEqual(repolled, rehydrated, 'repeated polls of the same ID are stable')

  // Re-entering with the same ID + payload returns the persisted terminal
  // record WITHOUT dispatching the work again; a changed payload with the
  // same ID is refused. Dispatch count stays exactly one throughout.
  const resumed = await startRecoveryJob(config, request, work)
  assert.deepEqual(resumed, rehydrated)
  assert.equal(resumed.started_at, persistedBefore.started_at, 'no new job was started after restart')
  assert.equal(dispatches, 1, 'restart never re-dispatches the recovered operation')
  await assert.rejects(
    startRecoveryJob(config, { ...request, reason: 'A different recovery request' }, work),
    /different action/
  )
  assert.equal(dispatches, 1)

  // Let the original (pre-death) work settle so no worker leaks past the
  // test; its single persisted completion overwrites the simulated death.
  releaseWork()
  await drainRecoveryJobs()
  assert.equal(dispatches, 1)
})

test('RS02 cross-instance claim: two concurrent starts for one request dispatch exactly once', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bar-recovery-claim-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = { backup: { dir: root } }
  const request = { id: randomUUID(), kind: 'base', reason: 'A synthetic cross-tab claim request' }
  let dispatches = 0
  const work = {
    createBase: async () => {
      dispatches += 1
      await new Promise(resolve => setTimeout(resolve, 25))
      return { id: 'synthetic-base', files: 2 }
    }
  }
  // Two panel instances, same scope, same request ID + payload, racing:
  // the service file claim admits exactly one dispatch; the loser returns
  // the winner's persisted job instead of starting a second backup.
  const [firstStart, secondStart] = await Promise.all([
    startRecoveryJob(config, request, work),
    startRecoveryJob(config, request, work)
  ])
  assert.deepEqual(secondStart, firstStart)
  await drainRecoveryJobs()
  assert.equal(dispatches, 1, 'exactly one dispatch for two concurrent panel instances')
  const finished = await recoveryJobStatus(config, request.id)
  assert.equal(finished.state, 'complete')
  assert.equal(finished.started_at, firstStart.started_at)
})
