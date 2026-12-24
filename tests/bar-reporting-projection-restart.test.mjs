import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// §3 (F10/F16/F17) durable offline projection retention across RESTART:
//  * the last verified projection is persisted per purpose (sales /
//    operations separate keys) and per exact scope
//    (business/authority/outlet/account link + period) in durable storage;
//  * a cold start with the network blocked restores it labelled stale with
//    receiver evidence time - never fresh, unknown when evidence is unusable;
//  * scope mismatch, sign-out/session change, revocation evidence and
//    tampered records discard it (removed, not rendered);
//  * quiet-outlet isolation: outlet A's evidence does not refresh outlet
//    B's (receiver schema allows one link per authority - links.authority_id
//    UNIQUE - so isolation is proven per link/outlet scope at fixture level).
// PWA storage helpers are pure (storage injected), so cold start is a fresh
// module import over the same fake storage; the component wiring itself is
// pinned by source contracts (this repo has no jsdom renderer - same
// precedent as bar-reporting-projection-retention.test.mjs).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const barOwnerUrl = pathToFileURL(path.join(root, 'manager-pwa/src/lib/barOwner.js')).href
const api = await import(barOwnerUrl)

const BUSINESS = '11111111-1111-4111-8111-111111111111'
const OUTLET_A = '22222222-2222-4222-8222-222222222222'
const OUTLET_B = '33333333-3333-4333-8333-333333333333'
const AUTHORITY_A = '44444444-4444-4444-8444-444444444444'
const AUTHORITY_B = '55555555-5555-4555-8555-555555555555'
const STAFF_1 = '66666666-6666-4666-8666-666666666666'
const STAFF_2 = '77777777-7777-4777-8777-777777777777'
const ACCOUNT = 'Owner@Example.com'
const OTHER_ACCOUNT = 'other@example.com'
const PERIOD = { from: '2026-12-01', to: '2026-12-13' }
const NOW = Date.parse('2026-12-13T10:00:00.000Z')

class FakeStorage {
  constructor() { this.map = new Map() }
  get length() { return this.map.size }
  key(index) { return [...this.map.keys()][index] ?? null }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null }
  setItem(key, value) { this.map.set(key, String(value)) }
  removeItem(key) { this.map.delete(key) }
  keys() { return [...this.map.keys()] }
}

function salesProjection({ keyId = 'bar-link-a', outletId = OUTLET_A, businessId = BUSINESS, receivedAt = '2026-12-13T08:00:00.000Z' } = {}) {
  return {
    ok: true, complete: true, stale: false,
    bar: { key_id: keyId, business_id: businessId, outlet_id: outletId },
    period: PERIOD,
    totals: { gross_sales: '100.00', returns: '0.00', voids: '0.00', other_corrections_signed: '0.00', net_sales: '100.00', tax: '0.00', tips: '0.00', committed_sales: 1 },
    by_day: [{ business_date: '2026-12-13', gross_sales: '100.00', signed_adjustments: '0.00', net_sales: '100.00', committed_sales: 1 }], transactions: [],
    last_ingested_at: '2026-12-13T07:00:00.000Z', max_ingested_sequence: '1', received_at: receivedAt
  }
}

function operationsProjection({ keyId = 'bar-link-a', outletId = OUTLET_A, businessId = BUSINESS, receivedAt = '2026-12-13T08:30:00.000Z' } = {}) {
  return {
    ok: true, complete: true, truncated: false, stale: false,
    bar: { key_id: keyId, business_id: businessId, outlet_id: outletId },
    period: PERIOD,
    summary: { stock_movement_count: 1, cashup_count: 1, submitted_variance_total: '0.00' },
    stock_movements: [{
      event_type: 'stock.adjusted', operation_id: '88888888-8888-4888-8888-888888888888', commit_sequence: '5',
      business_date: '2026-12-13', product_id: '99999999-9999-4999-8999-999999999999', sku: 'SKU-1',
      delta: '-1.00', quantity: '9.00', remaining_quantity: null, received_at: '2026-12-13T06:00:00.000Z'
    }],
    stock_lot_events: [],
    cashups: [{
      event_type: 'cashup.submitted', operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', commit_sequence: '6',
      business_date: '2026-12-13', cashup_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', shift_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      counted_cash: '10.00', expected_cash: '10.00', variance: '0.00', status: null, reviewed_by: null, submitted_by: null,
      received_at: '2026-12-13T09:30:00.000Z'
    }],
    last_ingested_at: '2026-12-13T07:30:00.000Z', max_ingested_sequence: '6', received_at: receivedAt
  }
}

const scopeA = { key_id: 'bar-link-a', authority_id: AUTHORITY_A, business_id: BUSINESS, outlet_id: OUTLET_A, business_name: 'Bar A', ...PERIOD }

async function restartedBarOwnerApi() {
  // Fresh module graph over the same storage = a cold restart.
  return import(`${barOwnerUrl}?restart=${Math.random()}`)
}

test('PWA: verified projections persist per purpose with per-category receiver evidence', () => {
  const storage = new FakeStorage()
  const savedSales = api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  const savedOps = api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA, projection: operationsProjection(), nowMs: NOW })
  assert.ok(savedSales && savedOps)
  assert.equal(savedSales.evidence_timestamps.sales, '2026-12-13T08:00:00.000Z')
  assert.equal(savedOps.evidence_timestamps.stock, '2026-12-13T06:00:00.000Z')
  assert.equal(savedOps.evidence_timestamps.cashup, '2026-12-13T09:30:00.000Z')
  assert.equal(savedOps.evidence_timestamps.other, '2026-12-13T08:30:00.000Z')
  assert.equal(savedSales.scope.account_email, 'owner@example.com')
  const keys = storage.keys()
  assert.equal(keys.length, 2, 'one key per purpose')
  assert.ok(keys.some((key) => key.includes(':sales:bar-link-a|2026-12-01|2026-12-13')))
  assert.ok(keys.some((key) => key.includes(':operations:bar-link-a|2026-12-01|2026-12-13')))
  const loadedSales = api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA })
  assert.equal(loadedSales.projection.totals.net_sales, '100.00')
  const loadedOps = api.loadBarOwnerProjection(storage, { accountEmail: 'owner@example.com', purpose: 'operations', scope: scopeA })
  assert.equal(loadedOps.projection.summary.cashup_count, 1)
})

test('PWA: cold start with network blocked restores labelled stale, never fresh', async () => {
  const storage = new FakeStorage()
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA, projection: operationsProjection(), nowMs: NOW })
  // Network blocked: the fetch the component would make fails outright.
  const fetchBlocked = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(fetchBlocked(), TypeError)
  // Cold restart: fresh module, same durable storage.
  const restarted = await restartedBarOwnerApi()
  const latest = restarted.loadLatestBarOwnerProjections(storage, ACCOUNT.toLowerCase())
  assert.equal(latest.sales.scope.key_id, 'bar-link-a')
  assert.equal(latest.sales.scope.business_name, 'Bar A')
  assert.equal(latest.operations.scope.outlet_id, OUTLET_A)
  const salesClass = restarted.classifyRestoredProjection(latest.sales, NOW)
  assert.equal(salesClass.label, 'stale', 'restored data is stale, never fresh')
  assert.equal(salesClass.evidenceAt, '2026-12-13T08:00:00.000Z')
  assert.equal(restarted.classifyRestoredProjection(latest.operations, NOW).label, 'stale')
  // Exact-scope load also works after restart (bars-list-available path).
  const loaded = restarted.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA })
  assert.equal(loaded.projection.bar.business_id, BUSINESS)
})

test('PWA: scope or account mismatch is inaccessible and mismatched records are discarded', () => {
  const storage = new FakeStorage()
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  // Different outlet under the same link key: record exists under this key
  // but its scope disagrees -> null and removed.
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: { ...scopeA, outlet_id: OUTLET_B } }), null)
  assert.equal(storage.keys().length, 0, 'mismatched record discarded, not retained')
  // Re-save, then probe other mismatches without destroying the record
  // stored under their own keys.
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: OTHER_ACCOUNT, purpose: 'sales', scope: scopeA }), null, 'other account cannot access it')
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: { ...scopeA, from: '2026-11-01' } }), null, 'other period cannot access it')
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA })?.projection.bar.key_id, 'bar-link-a', 'original scope still loads')
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: { ...scopeA, business_id: OUTLET_B } }), null, 'other business cannot access it')
  assert.equal(storage.keys().length, 0, 'business-mismatched record discarded')
})

test('PWA: sign-out clears every purpose for the account; other accounts survive', () => {
  const storage = new FakeStorage()
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA, projection: operationsProjection(), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: OTHER_ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  api.clearBarOwnerProjections(storage, { accountEmail: ACCOUNT })
  const latest = api.loadLatestBarOwnerProjections(storage, ACCOUNT)
  assert.equal(latest.sales, null)
  assert.equal(latest.operations, null)
  assert.equal(api.loadLatestBarOwnerProjections(storage, OTHER_ACCOUNT).sales?.scope.account_email, OTHER_ACCOUNT.toLowerCase())
})

test('PWA: revocation clears only the revoked link (all periods), other links survive', () => {
  const storage = new FakeStorage()
  const scopeA2 = { ...scopeA, from: '2026-11-01', to: '2026-11-30' }
  const scopeB = { key_id: 'bar-link-b', authority_id: AUTHORITY_B, business_id: BUSINESS, outlet_id: OUTLET_B, business_name: 'Bar B', ...PERIOD }
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA2, projection: { ...operationsProjection(), period: { from: '2026-11-01', to: '2026-11-30' } }, nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeB, projection: salesProjection({ keyId: 'bar-link-b', outletId: OUTLET_B }), nowMs: NOW })
  assert.equal(api.clearBarOwnerProjectionsForLink(storage, { accountEmail: ACCOUNT, keyId: 'bar-link-a' }), 2)
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA }), null)
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA2 }), null)
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeB })?.projection.bar.key_id, 'bar-link-b')
})

test('PWA: sales retention survives operations failure and vice versa (purpose isolation)', () => {
  const storage = new FakeStorage()
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA, projection: operationsProjection(), nowMs: NOW })
  const opsKey = api.barOwnerProjectionStorageKey({ accountEmail: ACCOUNT, purpose: 'operations', scopeKey: api.projectionScopeKey(scopeA) })
  storage.setItem(opsKey, '{broken json')
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA }), null, 'corrupt operations discarded')
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA })?.projection.totals.net_sales, '100.00', 'sales retention untouched')
  // And the reverse: tampered sales does not clear operations.
  const salesKey = api.barOwnerProjectionStorageKey({ accountEmail: ACCOUNT, purpose: 'sales', scopeKey: api.projectionScopeKey(scopeA) })
  const tampered = JSON.parse(storage.getItem(salesKey))
  tampered.projection.totals.net_sales = 'hacked'
  storage.setItem(salesKey, JSON.stringify(tampered))
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA, projection: operationsProjection(), nowMs: NOW })
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA }), null)
  assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'operations', scope: scopeA })?.projection.summary.stock_movement_count, 1)
})

test('PWA: expired evidence stays stale with age; unusable evidence is unknown', () => {
  const storage = new FakeStorage()
  const old = api.saveBarOwnerProjection(storage, {
    accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA,
    projection: salesProjection({ receivedAt: '2026-12-13T06:00:00.000Z' }), nowMs: NOW
  })
  const classified = api.classifyRestoredProjection(old, NOW)
  assert.equal(classified.label, 'stale')
  assert.ok(classified.ageMs > api.BAR_OWNER_PROJECTION_STALE_AFTER_MS, 'evidence older than the freshness window')
  const key = api.barOwnerProjectionStorageKey({ accountEmail: ACCOUNT, purpose: 'sales', scopeKey: api.projectionScopeKey(scopeA) })
  const noEvidence = JSON.parse(storage.getItem(key))
  noEvidence.evidence_timestamps.sales = null
  storage.setItem(key, JSON.stringify(noEvidence))
  assert.equal(api.classifyRestoredProjection(noEvidence, NOW).label, 'unknown')
  const future = JSON.parse(storage.getItem(key))
  future.evidence_timestamps.sales = '2026-12-14T10:00:00.000Z'
  assert.equal(api.classifyRestoredProjection(future, NOW).label, 'unknown', 'future evidence cannot be trusted as fresh')
  assert.equal(api.classifyRestoredProjection(null, NOW).label, 'unknown')
  assert.equal(api.classifyRestoredProjection('junk', NOW).label, 'unknown')
})

test('PWA: tampered stored records are discarded, never rendered', () => {
  const cases = [
    ['broken json', () => '{not json'],
    ['wrong version', (record) => JSON.stringify({ ...record, version: 99 })],
    ['bad amount', (record) => { const copy = structuredClone(record); copy.projection.totals.net_sales = 'hacked'; return JSON.stringify(copy) }],
    ['scope/projection outlet mismatch', (record) => { const copy = structuredClone(record); copy.scope.outlet_id = OUTLET_B; return JSON.stringify(copy) }],
    ['bad saved_at', (record) => { const copy = structuredClone(record); copy.saved_at = 'junk'; return JSON.stringify(copy) }],
    ['missing scope', (record) => { const copy = structuredClone(record); delete copy.scope; return JSON.stringify(copy) }]
  ]
  for (const [name, mutate] of cases) {
    const storage = new FakeStorage()
    const saved = api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection(), nowMs: NOW })
    assert.ok(saved, name)
    const key = api.barOwnerProjectionStorageKey({ accountEmail: ACCOUNT, purpose: 'sales', scopeKey: api.projectionScopeKey(scopeA) })
    storage.setItem(key, mutate(structuredClone(saved)))
    assert.equal(api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA }), null, `${name}: discarded`)
    assert.equal(storage.getItem(key), null, `${name}: removed`)
  }
  // An unverified/invalid projection is refused at save time too.
  const storage = new FakeStorage()
  assert.equal(api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: { nope: true }, nowMs: NOW }), null)
  assert.equal(storage.keys().length, 0)
})

test('PWA: quiet-outlet isolation across restart - outlet A fresh evidence, outlet B stale', () => {
  // Receiver schema: one link per authority (links.authority_id UNIQUE), so
  // each outlet has its own link/scope here. Evidence is per-scope: A's
  // recent ingest must not refresh B's classification.
  const storage = new FakeStorage()
  const scopeB = { key_id: 'bar-link-b', authority_id: AUTHORITY_B, business_id: BUSINESS, outlet_id: OUTLET_B, business_name: 'Bar B', ...PERIOD }
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA, projection: salesProjection({ receivedAt: '2026-12-13T09:59:00.000Z' }), nowMs: NOW })
  api.saveBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeB, projection: salesProjection({ keyId: 'bar-link-b', outletId: OUTLET_B, receivedAt: '2026-12-13T07:00:00.000Z' }), nowMs: NOW })
  const loadedA = api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeA })
  const loadedB = api.loadBarOwnerProjection(storage, { accountEmail: ACCOUNT, purpose: 'sales', scope: scopeB })
  const classA = api.classifyRestoredProjection(loadedA, NOW)
  const classB = api.classifyRestoredProjection(loadedB, NOW)
  assert.equal(classA.label, 'stale')
  assert.ok(classA.ageMs < api.BAR_OWNER_PROJECTION_STALE_AFTER_MS, 'A evidence is recent')
  assert.equal(classB.label, 'stale')
  assert.ok(classB.ageMs > api.BAR_OWNER_PROJECTION_STALE_AFTER_MS, 'B evidence remains old - A did not refresh it')
  assert.equal(classB.evidenceAt, '2026-12-13T07:00:00.000Z')
})

test('PWA component wiring: persist on verify, seed on load, offline restore, revocation purge', () => {
  const component = readFileSync(path.join(root, 'manager-pwa/src/components/BarOwnerProjection.jsx'), 'utf8')
  assert.match(component, /saveBarOwnerProjection\(projectionStore\.current, \{\s*\n\s*accountEmail: projectionAccountRef\.current,\s*\n\s*purpose: 'sales'/)
  assert.match(component, /saveBarOwnerProjection\(projectionStore\.current, \{\s*\n\s*accountEmail: projectionAccountRef\.current,\s*\n\s*purpose: 'operations'/)
  assert.match(component, /loadBarOwnerProjection\(projectionStore\.current, \{ accountEmail, purpose: 'sales', scope: seedScope \}\)/)
  assert.match(component, /loadLatestBarOwnerProjections\(projectionStore\.current, vault\.accountEmail\)/)
  assert.match(component, /unlockOwnerVault\(localStorage\.getItem\(OWNER_VAULT_KEY\)/)
  // A restored link is usable only before a successful authoritative list.
  // An empty/revoked server list must never fall back to the saved link.
  assert.match(component, /bars\.find\(\(bar\) => bar\.key_id === selectedKey && bar\.active && !bar\.revoked\) \|\| \(!barsLoaded \? restoredBar : null\)/)
  assert.match(component, /if \(!barsLoaded \|\| !restoredBar\) return[\s\S]*?if \(!bars\.some\(\(bar\) => bar\.key_id === restoredBar\.key_id && bar\.active && !bar\.revoked\)\)[\s\S]*?clearBarOwnerProjectionsForLink/)
  // Logout removes the encrypted envelope and invalidates outstanding writes.
  const clearRegion = component.slice(component.indexOf('const lockOwner'), component.indexOf('// F17:'))
  assert.match(clearRegion, /vaultGeneration\.current\+\+/)
  assert.match(clearRegion, /ownerEpoch\.current\+\+/)
  assert.match(clearRegion, /reportRequest\.current\?\.abort\(\)/)
  assert.match(clearRegion, /briefingRequest\.current\?\.abort\(\)/)
  assert.match(clearRegion, /localStorage\.removeItem\(OWNER_VAULT_KEY\)/)
  assert.match(clearRegion, /projectionStore\.current\.clear\(\)/)
  // Revocation: stored records for the link are purged before the Bar-list
  // refresh, on the confirmed server response.
  const revokeRegion = component.slice(component.indexOf('const revoke = async'), component.indexOf('const copyCode'))
  assert.ok(revokeRegion.indexOf('clearBarOwnerProjectionsForLink') > revokeRegion.indexOf('clearProjection()'))
  assert.ok(revokeRegion.indexOf('clearBarOwnerProjectionsForLink') < revokeRegion.indexOf('await refreshBars'))
  // Unknown-evidence restored data gets the unknown label, never fresh wording.
  assert.match(component, /receiver update time is unknown/)
  assert.match(component, /Offline snapshot unlocked/)
})

// --- Desktop (LocalBarReportingSetup) durable layer ---

const desktopHelperUrl = pathToFileURL(path.join(root, 'src/renderer/src/components/hospitality-pos/barReportingStatusPersistence.js')).href
const desk = await import(desktopHelperUrl)

const deskScope = { business_id: BUSINESS, outlet_id: OUTLET_A, account_id: STAFF_1 }
const deskStatus = {
  available: true, transport: 'approved', configured: true, enabled: true,
  signing_secret_configured: true, receiver_acknowledged: true,
  acknowledged_watermark: '7', last_acknowledged_at: '2026-12-13T09:45:00.000Z',
  receiver_url: 'https://receiver.example/reports', pending_events: 0
}

test('desktop: verified status persists scoped and restores after restart labelled stale', async () => {
  const storage = new FakeStorage()
  const saved = desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  assert.ok(saved)
  assert.equal(saved.evidence.last_acknowledged_at, '2026-12-13T09:45:00.000Z')
  assert.ok(storage.keys()[0].startsWith(`${desk.BAR_REPORTING_STATUS_STORAGE_PREFIX}:`))
  const restarted = await import(`${desktopHelperUrl}?restart=desktop`)
  const loaded = restarted.loadReportingStatus(storage, deskScope)
  assert.equal(loaded.status.receiver_acknowledged, true)
  assert.equal(loaded.status.acknowledged_watermark, '7')
  const classified = restarted.classifyReportingStatusRecord(loaded, NOW)
  assert.equal(classified.label, 'stale', 'restored status is never presented fresh')
  assert.equal(classified.verifiedAt, '2026-12-13T09:50:00.000Z')
})

test('desktop: scope mismatch discards; authority binding enforced when both sides have it', () => {
  const storage = new FakeStorage()
  const withAuthority = { ...deskScope, authority_id: AUTHORITY_A }
  desk.saveReportingStatus(storage, { scope: withAuthority, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  assert.equal(desk.loadReportingStatus(storage, { ...deskScope, outlet_id: OUTLET_B }), null, 'other outlet cannot read it (different storage key)')
  assert.ok(desk.loadReportingStatus(storage, { ...deskScope, authority_id: AUTHORITY_A }), 'original outlet scope still loads')
  desk.saveReportingStatus(storage, { scope: withAuthority, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  assert.ok(desk.loadReportingStatus(storage, { ...deskScope, authority_id: AUTHORITY_A }), 'same authority loads')
  assert.equal(desk.loadReportingStatus(storage, { ...deskScope, authority_id: AUTHORITY_B }), null, 'different authority discarded')
  assert.equal(desk.loadReportingStatus(storage, { ...deskScope, account_id: STAFF_2 }), null, 'different account cannot read it')
})

test('desktop: fresh unavailable status clears the saved record (revocation-class evidence)', () => {
  const storage = new FakeStorage()
  desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  const result = desk.saveReportingStatus(storage, { scope: deskScope, status: { available: false, transport: 'approved' }, verifiedAt: '2026-12-13T09:55:00.000Z', nowMs: NOW })
  assert.equal(result, null)
  assert.equal(desk.loadReportingStatus(storage, deskScope), null, 'stale Active evidence must not resurrect')
})

test('desktop: sign-out clears the account across outlets; other accounts survive', () => {
  const storage = new FakeStorage()
  desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  desk.saveReportingStatus(storage, { scope: { ...deskScope, outlet_id: OUTLET_B }, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  desk.saveReportingStatus(storage, { scope: { ...deskScope, account_id: STAFF_2 }, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  desk.clearReportingStatus(storage, { accountId: STAFF_1 })
  assert.equal(desk.loadReportingStatus(storage, deskScope), null)
  assert.equal(desk.loadReportingStatus(storage, { ...deskScope, outlet_id: OUTLET_B }), null)
  assert.ok(desk.loadReportingStatus(storage, { ...deskScope, account_id: STAFF_2 }), 'other account untouched')
})

test('desktop: tampered records and incomplete scope are discarded', () => {
  assert.equal(desk.reportingStatusScopeKey({ business_id: BUSINESS, outlet_id: OUTLET_A }), '', 'incomplete scope persists nothing')
  const storage = new FakeStorage()
  assert.equal(desk.saveReportingStatus(storage, { scope: { business_id: BUSINESS }, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW }), null)
  const saved = desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  const key = desk.reportingStatusStorageKey(deskScope)
  const cases = [
    ['available not boolean', (record) => { const copy = structuredClone(record); copy.status.available = 'yes'; return JSON.stringify(copy) }],
    ['bad verified_at', (record) => { const copy = structuredClone(record); copy.verified_at = 'junk'; return JSON.stringify(copy) }],
    ['wrong version', (record) => JSON.stringify({ ...record, version: 99 })],
    ['inner account mismatch', (record) => { const copy = structuredClone(record); copy.scope.account_id = STAFF_2; return JSON.stringify(copy) }],
    ['broken json', () => '{oops']
  ]
  for (const [name, mutate] of cases) {
    storage.setItem(key, mutate(structuredClone(saved)))
    assert.equal(desk.loadReportingStatus(storage, deskScope), null, `${name}: discarded`)
    assert.equal(storage.getItem(key), null, `${name}: removed`)
    desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T09:50:00.000Z', nowMs: NOW })
  }
})

test('desktop: expired evidence classifies stale; future/missing evidence unknown', () => {
  const storage = new FakeStorage()
  const saved = desk.saveReportingStatus(storage, { scope: deskScope, status: deskStatus, verifiedAt: '2026-12-13T06:00:00.000Z', nowMs: NOW })
  const classified = desk.classifyReportingStatusRecord(saved, NOW)
  assert.equal(classified.label, 'stale')
  assert.ok(classified.ageMs > desk.BAR_REPORTING_STATUS_STALE_AFTER_MS)
  assert.equal(classified.evidenceAt, '2026-12-13T09:45:00.000Z', 'receiver evidence timestamp retained separately')
  assert.equal(desk.classifyReportingStatusRecord({ ...saved, verified_at: '2026-12-14T10:00:00.000Z' }, NOW).label, 'unknown')
  assert.equal(desk.classifyReportingStatusRecord({ ...saved, verified_at: null }, NOW).label, 'unknown')
  assert.equal(desk.classifyReportingStatusRecord(null, NOW).label, 'unknown')
})

test('desktop: authority id is extracted only from a matching signed-in status', () => {
  const status = { adapter: { authority: { authority_id: AUTHORITY_A, business_id: BUSINESS, active_outlet_id: OUTLET_A } } }
  assert.equal(desk.authorityIdFromStatus(status, deskScope), AUTHORITY_A)
  assert.equal(desk.authorityIdFromStatus({ adapter: { authority: { authority_id: AUTHORITY_A, business_id: OUTLET_B, active_outlet_id: OUTLET_A } } }, deskScope), null)
  assert.equal(desk.authorityIdFromStatus({ adapter: { authority: { authority_id: AUTHORITY_A, business_id: BUSINESS, active_outlet_id: OUTLET_B } } }, deskScope), null)
  assert.equal(desk.authorityIdFromStatus({}, deskScope), null)
  assert.equal(desk.authorityIdFromStatus(null, deskScope), null)
})

test('desktop component wiring: seed from storage, persist on verify, clear on scope change', () => {
  const component = readFileSync(path.join(root, 'src/renderer/src/components/hospitality-pos/LocalBarReportingSetup.jsx'), 'utf8')
  assert.match(component, /loadReportingStatus\(defaultReportingStatusStorage\(\), scopeRef\.current\)/)
  assert.match(component, /saveReportingStatus\(defaultReportingStatusStorage\(\), \{ scope: persistScope, status: view, verifiedAt:/)
  assert.match(component, /clearReportingStatus\(storage, \{ accountId:/)
  assert.match(component, /clearReportingStatus\(storage, \{ scope: previousScope \}\)/)
  assert.match(component, /previousScopeKeyRef\.current = scopeKey/)
  const settings = readFileSync(path.join(root, 'src/renderer/src/components/Settings.jsx'), 'utf8')
  assert.match(settings, /<LocalBarReportingSetup isOwner=\{isOwner\} scope=\{\{ business_id: settings\?\.id \|\| settings\?\.lodge_id \|\| '', outlet_id: settings\?\.outlet_id \|\| '', account_id: user\?\.id \|\| '' \}\} \/>/)
})
