import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { broadcastDraftScopeKey, resolveAuthorizedBroadcastDraftScope } from '../src/main/commandCentralLeadDraftScope.js'
import { createCommandCentralSupportDraftStore } from '../src/main/commandCentralSupportDraftStore.js'
import { decodeBroadcastDrafts, encodeBroadcastDrafts, upsertBroadcastDraft } from '../src/renderer/src/components/command-central/broadcastDraftPersistence.js'
import { freezeBroadcastReview } from '../src/renderer/src/utils/commandCentralCards.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const form = { title: 'Synthetic notice', message: 'Review later', productScope: 'hospitality-pos', audience: 'all_companies', zone: 'UTC', startAt: '', expiresAt: '' }
const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(x => x ^ 0x5a), decryptString: b => b.map(x => x ^ 0x5a).toString() }

test('broadcast draft authorization fences operator and project changes', async () => {
  let operator = id(1), url = 'https://example.supabase.co', generation = 1
  const authority = { getActor: () => ({ id: operator }), getGeneration: () => generation, getAuthorityUrl: () => url, requireCapability: async () => {} }
  const scope = await resolveAuthorizedBroadcastDraftScope(authority)
  assert.notEqual(broadcastDraftScopeKey(scope, 1), broadcastDraftScopeKey(scope, 2))
  url = 'https://other.supabase.co'
  const other = await resolveAuthorizedBroadcastDraftScope(authority)
  assert.notEqual(other.authorityId, scope.authorityId)
  assert.notEqual(broadcastDraftScopeKey(scope, 1), broadcastDraftScopeKey(other, 1))
  authority.requireCapability = async () => { url = 'https://changed.supabase.co' }
  await assert.rejects(resolveAuthorizedBroadcastDraftScope(authority), /scope changed/)
  authority.requireCapability = async () => { operator = id(2); generation++ }
  await assert.rejects(resolveAuthorizedBroadcastDraftScope(authority), /scope changed/)
})

test('targeted and future drafts survive protected restart without becoming posts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-broadcast-drafts-'))
  t.after(() => {
    const actual = realpathSync(root)
    assert.ok(actual.startsWith(realpathSync(tmpdir()) + sep) && basename(actual).startsWith('cc-broadcast-drafts-'))
    rmSync(actual, { recursive: true, force: true })
  })
  const scope = { businessId: 'broadcasts', operatorId: id(1), authorityId: 'project', authorityGeneration: 1 }
  const store = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'broadcast' })
  const at = '2026-12-22T10:00:00Z'
  const drafts = upsertBroadcastDraft([], form, null, id(2), at)
  store.save(scope, encodeBroadcastDrafts(drafts), 0)
  const reopened = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'broadcast' })
  assert.deepEqual(decodeBroadcastDrafts(reopened.read(scope).text)[0].form, form)
  assert.equal(reopened.read({ ...scope, operatorId: id(3) }), null)
  assert.equal(reopened.read({ ...scope, authorityId: 'other' }), null)
  assert.throws(() => reopened.save(scope, 'stale', 0), /another window/)
  assert.equal(freezeBroadcastReview(form).snapshot.scheduleMode, 'local_draft')
  assert.equal(freezeBroadcastReview({ ...form, productScope: 'all', startAt: '2099-01-01T12:00' }).snapshot.scheduleMode, 'local_draft')
  assert.throws(() => decodeBroadcastDrafts('{"version":1,"drafts":[{}]}'), /verified/)
  assert.equal(upsertBroadcastDraft(drafts, { ...form, title: 'Edited' }, id(2), id(4), at).length, 1)
})
