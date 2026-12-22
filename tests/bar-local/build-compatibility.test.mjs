import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyBarLocalCompatibility, verifyBarStageFileList } from '../../scripts/bar-local-compatibility.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bar-build-compatibility-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (name, contents) => {
    const file = join(root, name)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, contents)
  }
  const client = (migration = '0002', commands = 2, queries = 1) =>
    `body.migration_version < '${migration}'; body.command_count !== ${commands}; body.query_count !== ${queries}`
  put('package.json', '{"type":"module"}')
  put('services/bar-local/db/migrations/0001_base.sql', '')
  put('services/bar-local/db/migrations/0002_next.sql', '')
  put('stage/server/node_modules/@tsa-bonno/bar-contracts/dist/index.js', 'export const COMMANDS = {a: 1, b: 1}; export const QUERIES = {a: 1};')
  put('src/main/bar-local/client.js', client())
  put('legacy-pos/src/main/bar-local/client.js', client())
  return { root, stage: join(root, 'stage'), put, client }
}

test('packaging checks both client pins against the staged registry and latest migration', async t => {
  const f = fixture(t)
  assert.deepEqual(await verifyBarLocalCompatibility(f.root, f.stage), { migration: '0002', commands: 2, queries: 1 })
  f.put('legacy-pos/src/main/bar-local/client.js', f.client('0001'))
  await assert.rejects(verifyBarLocalCompatibility(f.root, f.stage), /mismatch.*legacy-pos/)
  f.put('legacy-pos/src/main/bar-local/client.js', f.client())
  f.put('src/main/bar-local/client.js', f.client('0002', 3))
  await assert.rejects(verifyBarLocalCompatibility(f.root, f.stage), /mismatch.*src\/main/)
  f.put('src/main/bar-local/client.js', 'missing guards')
  await assert.rejects(verifyBarLocalCompatibility(f.root, f.stage), /Cannot identify/)
})

test('packaging rejects duplicate migration versions', async t => {
  const f = fixture(t)
  f.put('services/bar-local/db/migrations/0002_duplicate.sql', '')
  await assert.rejects(verifyBarLocalCompatibility(f.root, f.stage), /Duplicate/)
})

test('packaging rejects unlisted and missing stage files', () => {
  assert.doesNotThrow(() => verifyBarStageFileList(['manifest.json', 'server/a'], { 'server/a': 'hash' }))
  assert.throws(() => verifyBarStageFileList(['manifest.json', 'server/a', 'server/extra'], { 'server/a': 'hash' }), /Unexpected/)
  assert.throws(() => verifyBarStageFileList(['manifest.json'], { 'server/a': 'hash' }), /Missing/)
})
