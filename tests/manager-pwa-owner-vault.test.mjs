import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { createOwnerVault, sealOwnerVault, unlockOwnerVault, OWNER_VAULT_KEY, OWNER_VAULT_TTL_MS,
  createProjectionMemory, projectionMemoryEntries, purgeLegacyOwnerProjections, scopedOwnerVaultEntries, writeOwnerVault } from '../manager-pwa/src/lib/barOwnerVault.js'
import { initialOwnerDate, formatOwnerAmount } from '../manager-pwa/src/lib/ownerReportFormat.js'
import { saveBarOwnerProjection } from '../manager-pwa/src/lib/barOwner.js'

const link = { key_id: 'bar-1', business_id: '11111111-1111-4111-8111-111111111111', authority_id: '22222222-2222-4222-8222-222222222222', business_name: 'Fixture', active: true, revoked: false }
const email = 'owner@example.com'
const scope = { ...link, account_email: email, outlet_id: '33333333-3333-4333-8333-333333333333', from: '2026-12-01', to: '2026-12-22' }
const key = `tsa_bonno_bar_owner_projection_v1:${encodeURIComponent(email)}:sales:bar-1|${scope.from}|${scope.to}`
const entry = [key, JSON.stringify({ purpose: 'sales', scope, projection: { bar: { key_id: link.key_id, business_id: link.business_id, outlet_id: scope.outlet_id }, period: { from: scope.from, to: scope.to }, totals: { net_sales: '123.45' } } })]
const now = Date.parse('2026-12-22T12:00:00Z')

test('owner vault encrypts scoped data, rejects wrong passphrase, tampering and expiry', async () => {
  const vault = await createOwnerVault('a sufficiently long passphrase', { accountEmail: email, links: [link], entries: [entry] }, now)
  const envelope = await sealOwnerVault(vault, now)
  assert.doesNotMatch(envelope, /owner@example|123\.45|bar-1/)
  const unlocked = await unlockOwnerVault(envelope, 'a sufficiently long passphrase', now + 100)
  assert.deepEqual(unlocked.entries, [entry])
  assert.equal(unlocked.authorizedUntil, now + OWNER_VAULT_TTL_MS)
  await assert.rejects(unlockOwnerVault(envelope, 'a different long passphrase', now), /locked/)
  await assert.rejects(unlockOwnerVault(envelope, 'a sufficiently long passphrase', now + OWNER_VAULT_TTL_MS), /locked/)
  const tampered = JSON.parse(envelope); tampered.ciphertext = `A${tampered.ciphertext.slice(1)}`
  await assert.rejects(unlockOwnerVault(JSON.stringify(tampered), 'a sufficiently long passphrase', now), /locked/)
})

test('vault refuses foreign accounts, revoked links and mismatched outlet evidence', async () => {
  assert.deepEqual(scopedOwnerVaultEntries([entry], [{ ...link, revoked: true }], email), [])
  assert.deepEqual(scopedOwnerVaultEntries([entry], [link], 'other@example.com'), [])
  const wrong = JSON.parse(entry[1]); wrong.projection.bar.outlet_id = 'other'
  assert.deepEqual(scopedOwnerVaultEntries([[key, JSON.stringify(wrong)]], [link], email), [])
  await assert.rejects(createOwnerVault('a sufficiently long passphrase', { accountEmail: email, links: [], entries: [entry] }, now), /authorization/)
})

test('legacy cleanup is scoped and failed atomic write retains the prior envelope', () => {
  const storage = createProjectionMemory([[key, entry[1]], ['unrelated', 'keep']])
  writeOwnerVault(storage, 'old-ciphertext')
  assert.equal(purgeLegacyOwnerProjections(storage), 1)
  assert.equal(storage.getItem('unrelated'), 'keep')
  assert.equal(storage.getItem(OWNER_VAULT_KEY), 'old-ciphertext')
  assert.throws(() => writeOwnerVault({ setItem() { throw Error('quota') } }, 'new'), /quota/)
  assert.equal(projectionMemoryEntries(storage).length, 2)
})

test('owner amounts preserve received scale without inventing currency or timezone', () => {
  assert.equal(formatOwnerAmount('1234.50'), '1,234.50 (currency unavailable)')
  assert.equal(formatOwnerAmount('-12.0'), '-12.0 (currency unavailable)')
  assert.equal(formatOwnerAmount('7'), '7 (currency unavailable)')
  assert.equal(formatOwnerAmount('NaN'), 'Unavailable')
  assert.equal(initialOwnerDate(-1, Date.parse('2026-12-22T00:01:00Z')), '2026-12-21')
})

test('owner projection drops unapproved fields before local retention', () => {
  const memory = createProjectionMemory()
  const timestamp = '2026-12-22T12:00:00Z'
  const projection = { ok: true, complete: true, stale: false, bar: { key_id: link.key_id, business_id: link.business_id, outlet_id: scope.outlet_id, private_note: 'secret' },
    period: { from: scope.from, to: scope.to }, received_at: timestamp, last_ingested_at: timestamp, max_ingested_sequence: '1',
    totals: { gross_sales: '0', returns: '0', voids: '0', other_corrections_signed: '0', net_sales: '0', committed_sales: 0, tax: '0', tips: '0', private_note: 'secret' },
    by_day: [], transactions: [], private_note: 'secret' }
  assert.ok(saveBarOwnerProjection(memory, { accountEmail: email, purpose: 'sales', scope, projection, nowMs: now }))
  assert.doesNotMatch(JSON.stringify(projectionMemoryEntries(memory)), /private_note|secret/)
  const mismatch = { ...projection, totals: { ...projection.totals, gross_sales: '5', net_sales: '5', committed_sales: 1 } }
  assert.equal(saveBarOwnerProjection(memory, { accountEmail: email, purpose: 'sales', scope, projection: mismatch, nowMs: now }), null)
})

test('service worker precaches all manifest assets and never caches private or foreign requests', async () => {
  const listeners = {}, stored = new Map(), calls = []
  const cache = { addAll: async paths => { for (const path of paths) stored.set(path, `cached:${path}`) }, match: async path => stored.get(path) }
  const self = { location: { origin: 'https://manager.example' }, clients: { claim() {} }, addEventListener: (name, fn) => { listeners[name] = fn }, __MANAGER_OFFLINE_SHELL__: { buildId: 'fixture', assets: ['/index.html', '/assets/main.js', '/assets/lazy.js'] } }
  const context = { self, importScripts() {}, URL, caches: { open: async () => cache, keys: async () => [], delete: async () => true }, fetch: async req => { calls.push(req.url); return 'network' } }
  vm.runInNewContext(readFileSync(new URL('../manager-pwa/public/sw.js', import.meta.url), 'utf8'), context)
  let pending
  listeners.install({ waitUntil: promise => { pending = promise } }); await pending
  assert.equal(stored.get('/assets/lazy.js'), 'cached:/assets/lazy.js')
  const request = async (url, mode = 'cors') => { let response; listeners.fetch({ request: { url, mode, method: 'GET' }, respondWith: p => { response = p } }); return response }
  assert.equal(await request('https://manager.example/#/bar-owner', 'navigate'), 'cached:/index.html')
  assert.equal(await request('https://manager.example/assets/lazy.js'), 'cached:/assets/lazy.js')
  assert.equal(await request('https://manager.example/api/private'), undefined)
  assert.equal(await request('https://other.example/private'), undefined)
  assert.deepEqual(calls, [])
})
