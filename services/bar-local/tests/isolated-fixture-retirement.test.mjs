import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assertHistoricalFixture, fingerprintFixtureTree } from '../scripts/lib/isolated-fixture-retirement.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bar-retirement-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const work = path.join(root, 'run')
  const data = path.join(work, 'pg-data')
  const pgBin = path.join(root, 'pg-bin')
  await mkdir(data, { recursive: true })
  await writeFile(path.join(data, 'PG_VERSION'), '17')
  const files = {
    'target.json': JSON.stringify({ data, port: 12345, database: 'bar_local_test_0123456789abcdef', pgBin }),
    'identity.json': JSON.stringify({ data, port: '12345', version: 'PostgreSQL 17.6 test' }),
    'results.json': JSON.stringify(['service-tests', 'stop'].map((name, i) => ({ name, code: i === 0 ? 1 : 0, log: path.join(work, `${name}.log`) }))),
    'service-tests.log': 'failed synthetic test', 'stop.log': 'server stopped'
  }
  const evidence = {}
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(work, name), content)
    evidence[name] = sha(content)
  }
  const spec = { port: 12345, database: 'bar_local_test_0123456789abcdef', pgBin, evidence,
    treeHash: await fingerprintFixtureTree(data) }
  return { root, work, data, spec, checkStopped: async () => {} }
}

test('accepts only matching stopped synthetic evidence and checks status twice', async t => {
  const f = await fixture(t)
  let calls = 0
  await assertHistoricalFixture({ ...f, checkStopped: async () => { calls++ } })
  assert.equal(calls, 2)
})

test('rejects changed evidence, data, unexpected files and active clusters', async t => {
  for (const kind of ['evidence', 'data', 'extra', 'pid', 'status']) {
    const f = await fixture(t)
    if (kind === 'evidence') await writeFile(path.join(f.work, 'stop.log'), 'changed')
    if (kind === 'data') await writeFile(path.join(f.data, 'PG_VERSION'), '18')
    if (kind === 'extra') await writeFile(path.join(f.work, 'unreviewed.txt'), 'keep')
    if (kind === 'pid') await writeFile(path.join(f.data, 'postmaster.pid'), '123')
    if (kind === 'status') f.checkStopped = async () => { throw new Error('still running') }
    await assert.rejects(assertHistoricalFixture(f))
  }
})

test('rejects a junction in the data tree without traversing it', async t => {
  const f = await fixture(t)
  const outside = path.join(f.root, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'keep.txt'), 'preserve')
  await symlink(outside, path.join(f.data, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(assertHistoricalFixture(f), /link/)
  assert.equal(await readFile(path.join(outside, 'keep.txt'), 'utf8'), 'preserve')
})
