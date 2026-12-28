import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TrainingSupervisor, trainingWorkspace } from '../../src/main/bar-local/training.ts'

const required = [
  'server/dist/server.js', 'server/package.json', 'server/scripts/provision-local.mjs',
  'server/scripts/bar-operations.mjs', 'server/scripts/write-api-certificate.mjs',
  'server/packaging/windows/create-api-certificate.ps1', 'server/packaging/windows/install-server.ps1',
  'server/packaging/windows/configure-postgres.ps1', 'server/packaging/windows/install-service.ps1',
  'server/packaging/windows/install-backup-task.ps1', 'server/packaging/windows/lib/BarLocalCommon.ps1',
  'node/node.exe', 'postgres/bin/postgres.exe', 'postgres/bin/initdb.exe', 'postgres/bin/pg_ctl.exe',
  'postgres/bin/psql.exe', 'postgres/bin/pg_dump.exe', 'postgres/bin/pg_isready.exe',
  'postgres/bin/pg_basebackup.exe', 'postgres/bin/pg_verifybackup.exe', 'postgres/lib/dict_snowball.dll'
]
const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() }
test('configured Practice startup uses the non-provisioning resume path', () => {
  const source = readFileSync(new URL('../../src/main/index.js', import.meta.url), 'utf8')
  const branch = source.match(/if \(barLocalRuntime\.training && barLocalRuntime\.status\(\)\.configured\) \{([\s\S]*?)\n    \}/)?.[1]
  assert.ok(branch)
  assert.match(branch, /trainingSupervisor\.resumeConfigured\(barLocalRuntime\)/)
  assert.doesNotMatch(branch, /trainingSupervisor\??\.start\(/)
})
function fixture(t, { identity = true, database = true, beforeStart = async () => {}, free = 5n * 1024n ** 3n, orphan = false, restrictedStart = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'bar-training-resume-unit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const payload = path.join(root, 'payload'), workspace = trainingWorkspace(root)
  const practice = path.join(workspace, 'practice-server'), data = path.join(practice, 'pg-data')
  const files = {}
  for (const name of required) {
    const file = path.join(payload, name), bytes = Buffer.from('fixture:' + name)
    mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, bytes)
    files[name] = createHash('sha256').update(bytes).digest('hex')
  }
  writeFileSync(path.join(payload, 'manifest.json'), JSON.stringify({
    schema: 1, service_version: '1', postgres_version: '17.1', node_version: 'v22.1.0', files
  }))
  mkdirSync(practice, { recursive: true })
  const state = { version: 1, id: randomUUID(), dbPort: 55001, httpPort: 55002,
    password: 'a'.repeat(64), runtimePassword: 'b'.repeat(64), setupSecret: 'c'.repeat(64), backupKey: 'd'.repeat(64) }
  if (identity) writeFileSync(path.join(practice, 'identity.bin'), storage.encryptString(JSON.stringify(state)))
  if (database) { mkdirSync(data); writeFileSync(path.join(data, 'PG_VERSION'), '17') }
  const calls = []
  const run = async (binary, args) => {
    calls.push([path.basename(binary), ...args])
    if (args.includes('start')) {
      await beforeStart()
      if (restrictedStart) throw new Error('Practice preparation failed in pg_ctl.exe (exit 1). pg_ctl: could not create restricted token: error code 87')
      writeFileSync(path.join(data, 'postmaster.pid'), ['12345', data, '0', String(state.dbPort)].join('\n'))
    }
    if (args.includes('stop')) rmSync(path.join(data, 'postmaster.pid'))
  }
  const endpoints = []
  const runtime = { training: true, status: () => ({ configured: true }),
    assertTrainingEndpoint: url => { endpoints.push(url); assert.equal(url, 'http://127.0.0.1:55002') },
    setupOwner: async () => assert.fail('Resume must never create an owner') }
  let serviceStarted = false
  const supervisor = new TrainingSupervisor({ userDataPath: workspace, payloadDir: payload, safeStorage: storage, run,
    availableBytes: () => free, spawnService: () => {
      serviceStarted = true
      const child = new EventEmitter()
      child.pid = 12345; child.exitCode = null
      child.kill = () => { child.exitCode = 0; queueMicrotask(() => child.emit('exit', 0)); return true }
      return child
    } })
  t.mock.method(globalThis, 'fetch', async () => ({ ok: orphan || serviceStarted, json: async () => ({ training_instance_id: state.id }) }))
  return { supervisor, runtime, calls, endpoints, data, practice }
}

test('configured Practice resumes once across concurrent status requests and stops only its cluster', async t => {
  const { supervisor, runtime, calls, endpoints, data } = fixture(t)
  const [a, b] = await Promise.all([supervisor.resumeConfigured(runtime), supervisor.resumeConfigured(runtime)])
  assert.equal(a.running, true); assert.equal(b.running, true)
  assert.equal(calls.filter(c => c.includes('start')).length, 1)
  assert.equal(calls.filter(c => c.includes('provision-local.mjs') || c.some(v => v.endsWith('provision-local.mjs'))).length, 1)
  assert.ok(endpoints.length >= 1)
  await Promise.all([supervisor.stop(), supervisor.stop()])
  assert.equal(calls.filter(c => c.includes('stop')).length, 1)
  assert.equal(existsSync(path.join(data, 'postmaster.pid')), false)
  await assert.rejects(supervisor.resumeConfigured(runtime), /stopping/)
})

test('restricted-token failure preserves Practice and never starts an unprotected database', async t => {
  const { supervisor, runtime, calls, data, practice } = fixture(t, { restrictedStart: true })
  await assert.rejects(supervisor.resumeConfigured(runtime), process.platform === 'win32'
    ? /protected Practice database.*Preserve the Practice profile.*authorised support/
    : /Practice preparation failed in pg_ctl\.exe/)
  await supervisor.stop()
  assert.equal(existsSync(path.join(data, 'postmaster.pid')), false)
  assert.equal(existsSync(path.join(data, 'PG_VERSION')), true)
  assert.equal(existsSync(path.join(practice, 'identity.bin')), true)
  assert.equal(calls.length, 1)
  assert.match(calls[0][0], /^pg_ctl(?:\.exe)?$/i)
  assert.ok(calls[0].includes('start'))
})

test('resume rejects live, unconfigured, missing identity and missing database without provisioning', async t => {
  const { supervisor, runtime, calls, practice } = fixture(t, { identity: false, database: false })
  await assert.rejects(supervisor.resumeConfigured({ ...runtime, training: false }), /configured Practice/)
  await assert.rejects(supervisor.resumeConfigured({ ...runtime, status: () => ({ configured: false }) }), /configured Practice/)
  await assert.rejects(supervisor.resumeConfigured(runtime), /identity is missing/)
  assert.deepEqual(calls, [])
  assert.equal(existsSync(path.join(practice, 'identity.bin')), false)
})

test('resume refuses a missing database or mismatched endpoint before starting processes', async t => {
  const { supervisor, runtime, calls } = fixture(t, { database: false })
  await assert.rejects(supervisor.resumeConfigured(runtime), /database is missing/)
  assert.deepEqual(calls, [])
  await assert.rejects(supervisor.resumeConfigured({ ...runtime, assertTrainingEndpoint: () => { throw new Error('Endpoint mismatch') } }), /Endpoint mismatch/)
  assert.deepEqual(calls, [])
})

test('an interrupted new setup rechecks disk before initdb', async t => {
  const { supervisor, runtime, calls } = fixture(t, { database: false, free: 1n })
  await assert.rejects(supervisor.start({ ...runtime, status: () => ({ configured: false }) }, '456789'), /4 GiB/)
  assert.deepEqual(calls, [])
})

test('an unowned Practice process or cluster is preserved for recovery', async t => {
  const a = fixture(t, { orphan: true })
  await assert.rejects(a.supervisor.resumeConfigured(a.runtime), /existing Practice process/)
  await a.supervisor.stop()
  assert.deepEqual(a.calls, [])
  const b = fixture(t)
  const pid = path.join(b.data, 'postmaster.pid')
  writeFileSync(pid, ['12345', b.data, '0', '55001'].join('\n'))
  await assert.rejects(b.supervisor.resumeConfigured(b.runtime), /existing Practice process/)
  await b.supervisor.stop()
  assert.deepEqual(b.calls, [])
  assert.equal(existsSync(pid), true)
})

test('stopping during PostgreSQL start waits for it and prevents provisioning', async t => {
  let release, reached
  const started = new Promise(resolve => { reached = resolve })
  const hold = new Promise(resolve => { release = resolve })
  const { supervisor, runtime, calls, data } = fixture(t, { beforeStart: async () => { reached(); await hold } })
  const resume = supervisor.resumeConfigured(runtime)
  const rejection = assert.rejects(resume, /cancelled/)
  await started
  const stopping = supervisor.stop()
  release()
  await rejection
  await stopping
  assert.equal(calls.filter(c => c.includes('start')).length, 1)
  assert.equal(calls.filter(c => c.includes('stop')).length, 1)
  assert.equal(calls.some(c => c.some(v => v.endsWith('provision-local.mjs'))), false)
  assert.equal(existsSync(path.join(data, 'postmaster.pid')), false)
})
