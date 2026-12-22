import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { createCommandCentralSupportDraftStore, resolveAuthorizedSupportDraftScope } from '../src/main/commandCentralSupportDraftStore.js'

const scope = { businessId: 'business-a', operatorId: 'operator-a', authorityId: 'authority-a', authorityGeneration: 2 }
// Test-only reversible encryption. Production uses Electron OS protected storage.
const storage = { isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value).map(byte => byte ^ 0x5a),
  decryptString: bytes => bytes.map(byte => byte ^ 0x5a).toString() }

test('protected support drafts survive restart, isolate scopes and reject stale writes', t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-support-drafts-'))
  t.after(() => {
    const actual = realpathSync(root)
    assert.ok(actual.startsWith(realpathSync(tmpdir()) + sep) && basename(actual).startsWith('cc-support-drafts-'))
    rmSync(actual, { recursive: true, force: true })
  })
  const store = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage })
  assert.equal(store.read(scope), null)
  const first = store.save(scope, 'Private draft', 0)
  assert.equal(first.revision, 1)
  const reopened = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage })
  assert.equal(reopened.read(scope).text, 'Private draft')
  for (const other of [{ ...scope, businessId: 'business-b' }, { ...scope, operatorId: 'operator-b' },
    { ...scope, authorityId: 'authority-b' }, { ...scope, authorityGeneration: 3 }]) assert.equal(reopened.read(other), null)
  assert.throws(() => reopened.save(scope, 'Stale', 0), /another window/)
  assert.equal(reopened.save(scope, 'Updated', 1).revision, 2)
  const directory = join(root, 'command-central', 'support-drafts')
  const file = join(directory, readdirSync(directory)[0])
  assert.equal(readFileSync(file).includes(Buffer.from('Updated')), false)
  writeFileSync(file, 'corrupt')
  assert.throws(() => reopened.read(scope), /could not be verified/)
  assert.throws(() => reopened.save(scope, 'Overwrite', 2), /could not be verified/)
  assert.throws(() => createCommandCentralSupportDraftStore({ userDataPath: root,
    safeStorage: { ...storage, isEncryptionAvailable: () => false } }).read(scope), /unavailable/)
  assert.throws(() => reopened.read({ ...scope, businessId: '../other' }), /scope/)
})

test('draft authorization rejects changed operator, session, revoked capability and missing evidence', async () => {
  let actor = 'operator-a', generation = 1, evidence = { businessId: 'business-a', authorityId: 'authority-a', generation: 2 }, allowed = true
  const authority = { getActor: () => ({ id: actor }), getGeneration: () => generation,
    readEvidence: async () => evidence, requireCapability: async () => { if (!allowed) throw Error('denied') } }
  assert.deepEqual(await resolveAuthorizedSupportDraftScope(authority, 'business-a'), scope)
  authority.readEvidence = async () => { actor = 'operator-b'; return evidence }
  await assert.rejects(resolveAuthorizedSupportDraftScope(authority, 'business-a'), /scope changed/)
  actor = 'operator-a'
  authority.readEvidence = async () => { generation++; return evidence }
  await assert.rejects(resolveAuthorizedSupportDraftScope(authority, 'business-a'), /scope changed/)
  authority.readEvidence = async () => evidence
  allowed = false
  await assert.rejects(resolveAuthorizedSupportDraftScope(authority, 'business-a'), /denied/)
  allowed = true; evidence = null
  await assert.rejects(resolveAuthorizedSupportDraftScope(authority, 'business-a'), /unavailable/)
  evidence = { businessId: 'business-a', generation: 2 }
  await assert.rejects(resolveAuthorizedSupportDraftScope(authority, 'business-a'), /unavailable/)
})
