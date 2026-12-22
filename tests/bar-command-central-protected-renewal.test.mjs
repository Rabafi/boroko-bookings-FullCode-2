import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { broadcastDraftScopeKey, resolveAuthorizedRenewalDraftScope } from '../src/main/commandCentralLeadDraftScope.js'
import { createCommandCentralSupportDraftStore } from '../src/main/commandCentralSupportDraftStore.js'
import { prepareCommercialRenewalDraft } from '../src/renderer/src/utils/commercialRenewalDraft.js'
import { addRenewalDraft, decodeRenewalDrafts, encodeRenewalDrafts, parseRenewalLeadDays } from '../src/renderer/src/components/command-central/renewalDraftPersistence.js'

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const license = { id: id(2), lodge_id: id(3), product_id: 'hospitality-pos', updated_at: 'r1', expires_at: '2027-01-15' }
const prepare = (row = license, operatorId = id(1)) => prepareCommercialRenewalDraft({ license: row, today: '2026-12-22', leadDays: 30, operatorId }).draft
const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(x => x ^ 90), decryptString: b => b.map(x => x ^ 90).toString() }
test('renewal lead time accepts whole days and rejects invalid or out-of-range values', () => {
  for (const [value, expected] of [['0', 0], ['30', 30], ['365', 365], ['', -1], ['1.5', -1], ['1e2', -1], ['366', -1], ['-1', -1]]) {
    assert.equal(parseRenewalLeadDays(value), expected)
  }
})
test('mounted renewal UI uses scoped protected reads and revision-checked writes', () => {
  const ui = readFileSync(new URL('../src/renderer/src/components/command-central/RenewalPreparation.jsx', import.meta.url), 'utf8')
  const parent = readFileSync(new URL('../src/renderer/src/components/LicensingWorkbench.jsx', import.meta.url), 'utf8')
  assert.match(parent, /<RenewalPreparation licenses=\{activeLicenses\}/)
  assert.match(ui, /getRenewalDrafts\(operatorId\)/)
  assert.match(ui, /saveRenewalDrafts\(operatorId, scopeKey, text, revision\)/)
  assert.match(ui, /key=\{scope\}/)
  assert.doesNotMatch(ui, /localStorage|storeCommercialRenewalDraft/)
})
test('renewal scope fences operator, project and session changes', async () => {
  let operator = id(1), url = 'https://a.supabase.co', generation = 1
  const auth = { getActor: () => ({ id: operator }), getAuthorityUrl: () => url, getGeneration: () => generation, requireCapability: async () => {} }
  const scope = await resolveAuthorizedRenewalDraftScope(auth)
  const key = broadcastDraftScopeKey(scope, generation)
  assert.notEqual(key, broadcastDraftScopeKey(scope, 2))
  url = 'https://b.supabase.co'
  assert.notEqual(key, broadcastDraftScopeKey(await resolveAuthorizedRenewalDraftScope(auth), generation))
  auth.requireCapability = async () => { operator = id(4); generation++ }
  await assert.rejects(resolveAuthorizedRenewalDraftScope(auth), /scope changed/)
})
test('protected drafts persist across restart and isolate scope and revision', t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-renewal-test-'))
  t.after(() => { const p = realpathSync(root); assert.ok(p.startsWith(realpathSync(tmpdir()) + sep) && basename(p).startsWith('cc-renewal-test-')); rmSync(p, { recursive: true, force: true }) })
  const scope = { businessId: 'renewals', operatorId: id(1), authorityId: 'project-a', authorityGeneration: 1 }
  const store = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'renewal' })
  const first = addRenewalDraft([], prepare(), id(1))
  assert.equal(first.draft.state, 'blocked-pricing')
  const text = encodeRenewalDrafts(first.drafts, id(1))
  store.save(scope, text, 0)
  const reopened = createCommandCentralSupportDraftStore({ userDataPath: root, safeStorage: storage, kind: 'renewal' })
  const drafts = decodeRenewalDrafts(reopened.read(scope).text, id(1))
  assert.equal(addRenewalDraft(drafts, prepare(), id(1)).reused, true)
  assert.throws(() => addRenewalDraft(drafts, prepare({ ...license, updated_at: 'r2' }), id(1)), /changed/)
  assert.throws(() => decodeRenewalDrafts(text, id(4)), /verified/)
  assert.equal(reopened.read({ ...scope, operatorId: id(4) }), null)
  assert.equal(reopened.read({ ...scope, authorityId: 'project-b' }), null)
  assert.throws(() => reopened.save(scope, text, 0), /another window/)
})
