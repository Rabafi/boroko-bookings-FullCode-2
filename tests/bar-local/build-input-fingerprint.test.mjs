import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { barLocalInputFingerprint } from '../../scripts/bar-local-build-inputs.mjs'

test('local Bar stage fingerprint changes when service, contracts or migrations change', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bar-build-fingerprint-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, text) => { const file = join(root, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text) }
  put('services/bar-local/src/server.ts', 'server-a')
  put('services/bar-local/db/migrations/0001.sql', 'migration-a')
  put('packages/bar-contracts/src/registry.ts', 'contract-a')
  const first = barLocalInputFingerprint(root)
  assert.equal(first, barLocalInputFingerprint(root))
  put('services/bar-local/db/migrations/0002.sql', 'migration-b')
  const migration = barLocalInputFingerprint(root)
  assert.notEqual(migration, first)
  put('packages/bar-contracts/src/registry.ts', 'contract-b')
  const contract = barLocalInputFingerprint(root)
  assert.notEqual(contract, migration)
  put('services/bar-local/src/server.ts', 'server-b')
  const service = barLocalInputFingerprint(root)
  assert.notEqual(service, contract)
  put('package-lock.json', '{"lockfileVersion":3}')
  assert.notEqual(barLocalInputFingerprint(root), service)
})
