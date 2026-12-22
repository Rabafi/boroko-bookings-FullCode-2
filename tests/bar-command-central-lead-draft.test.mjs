import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { resolveAuthorizedLeadDraftScope } from '../src/main/commandCentralLeadDraftScope.js'
import { createCommandCentralSupportDraftStore } from '../src/main/commandCentralSupportDraftStore.js'
import { createLeadDraftWriter, decodeLeadDraft, encodeLeadDraft, rebaseLeadDraft } from '../src/renderer/src/components/command-central/leadDraftPersistence.js'
import { createLeadEditState, reduceLeadEdit } from '../src/renderer/src/utils/commandCentralCards.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = { id: id(2), stage: 'contacted', crm_version: 3, updated_at: '2026-12-22T10:00:00Z', sales_notes: 'Original' }
const storage = { isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value).map(byte => byte ^ 0x5a),
  decryptString: bytes => bytes.map(byte => byte ^ 0x5a).toString() }

test('lead draft scope binds operator and cloud project and fences revoked sessions', async () => {
  let actor = id(1), generation = 1, url = 'https://example.supabase.co', allowed = true
  const authority = { getActor: () => ({ id: actor }), getGeneration: () => generation, getAuthorityUrl: () => url,
    requireCapability: async () => { if (!allowed) throw Error('denied') } }
  const scope = await resolveAuthorizedLeadDraftScope(authority, id(2))
  url = 'https://other.supabase.co'
  assert.notEqual((await resolveAuthorizedLeadDraftScope(authority, id(2))).authorityId, scope.authorityId)
  authority.requireCapability = async () => { generation++ }
  await assert.rejects(resolveAuthorizedLeadDraftScope(authority, id(2)), /scope changed/)
  authority.requireCapability = async () => { if (!allowed) throw Error('denied') }
  allowed = false
  await assert.rejects(resolveAuthorizedLeadDraftScope(authority, id(2)), /denied/)
  allowed = true; url = 'http://other.supabase.co'
  await assert.rejects(resolveAuthorizedLeadDraftScope(authority, id(2)), /unavailable/)
  await assert.rejects(resolveAuthorizedLeadDraftScope(authority, '../other'), /verified/)
})

test('protected lead drafts survive restart and isolate operators, leads and projects', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-lead-drafts-'))
  t.after(() => {
    const actual = realpathSync(root)
    assert.ok(actual.startsWith(realpathSync(tmpdir()) + sep) && basename(actual).startsWith('cc-lead-drafts-'))
    rmSync(actual, { recursive: true, force: true })
  })
  const scope = { businessId: id(2), operatorId: id(1), authorityId: 'project-a', authorityGeneration: 1 }
  const store = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'lead' })
  const draft = { ...createLeadEditState(row), sales_notes: 'Private draft' }
  const text = encodeLeadDraft(draft)
  store.save(scope, text, 0)
  const reopened = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'lead' })
  assert.deepEqual(decodeLeadDraft(reopened.read(scope).text, id(2)), draft)
  for (const other of [{ ...scope, operatorId: id(3) }, { ...scope, businessId: id(3) }, { ...scope, authorityId: 'project-b' }]) assert.equal(reopened.read(other), null)
  assert.equal(createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage }).read(scope), null)
  assert.throws(() => reopened.save(scope, 'stale', 0), /another window/)
  const directory = join(root, 'command-central', 'lead-drafts')
  assert.equal(readFileSync(join(directory, readdirSync(directory)[0])).includes(Buffer.from('Private draft')), false)
  assert.throws(() => decodeLeadDraft(text, id(3)), /verified/)
})

test('rapid edits serialize and a reviewed rebase retains the new authoritative revision', async () => {
  let revision = 0
  const writes = []
  const writer = createLeadDraftWriter(id(2), 0, '', async (_id, text, expected) => {
    assert.equal(expected, revision); writes.push(text)
    return { text, revision: ++revision }
  })
  await Promise.all([writer.write('a'), writer.write('b'), writer.write('c')])
  assert.deepEqual(writes, ['a', 'b', 'c'])
  await writer.write('')
  const draft = reduceLeadEdit(createLeadEditState(row), { type: 'field', field: 'sales_notes', value: 'Edited' })
  const current = createLeadEditState({ ...row, crm_version: 4, stage: 'proposal_sent' })
  const rebased = rebaseLeadDraft(draft, current)
  assert.equal(rebased.crm_version, 4); assert.equal(rebased.baseStage, 'proposal_sent'); assert.equal(rebased.sales_notes, 'Edited')
  assert.throws(() => rebaseLeadDraft(draft, { ...current, leadId: id(3) }), /matching/)
  const failed = createLeadDraftWriter(id(2), 0, '', async () => ({ text: 'wrong', revision: 1 }))
  await assert.rejects(failed.write('draft'), /receipt/)
})
