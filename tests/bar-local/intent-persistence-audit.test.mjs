// NEXT-06 draft/intent persistence audit: corrupted-shape recovery,
// storage read-vs-write denial, and archive-before-replace ordering across
// the tab recovery store (posTabRecovery + HposOpenChecks callbacks), the
// renderer durable-operation pattern (hposLocalOps), and the Modern/Legacy
// intent journals. Each test names the defect it pins; main sessions should
// keep these green alongside the existing tab-recovery and journal suites.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  TAB_RECOVERY_OUTCOMES,
  archiveRecoveryEnvelope,
  buildSplitPayload,
  listRecoveryEnvelopes,
  newRecoveryEnvelope,
  quarantineRecoveryRecord,
  readRecoveryEnvelope,
  replaySavedTabOperation,
  resolvedRecoveryKey,
  scopedRecoveryKey,
  submitNewTabOperation,
  writeRecoveryEnvelope
} from '../../src/shared/posTabRecovery.js'
import { createHposLocalOps } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposLocalOps.js'
import { IntentJournal as ModernJournal, hashCanonical } from '../../src/main/bar-local/intents.js'
import {
  IntentJournal as LegacyJournal,
  canonicalJson,
  sha256Hex
} from '../../legacy-pos/src/main/bar-local/intents.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')

const TAB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_TAB = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const TENANT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const OTHER_TENANT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const ACTOR = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const committedSplitResult = {
  success: true,
  source_tab: { id: TAB, tab_version: 5 },
  new_tabs: [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]
}

function memoryStorage() {
  const map = new Map()
  return {
    get length() { return map.size },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
    _map: map
  }
}

function withStorage(store, fn) {
  const priorWindow = globalThis.window
  globalThis.window = { localStorage: store }
  try {
    return fn()
  } finally {
    if (priorWindow === undefined) delete globalThis.window
    else globalThis.window = priorWindow
  }
}

async function withStorageAsync(store, fn) {
  const priorWindow = globalThis.window
  globalThis.window = { localStorage: store }
  try {
    return await fn()
  } finally {
    if (priorWindow === undefined) delete globalThis.window
    else globalThis.window = priorWindow
  }
}

function seedSplit(store, overrides = {}) {
  const payload = buildSplitPayload({ splitCount: 3, sourceTabVersion: 4 })
  const envelope = {
    ...newRecoveryEnvelope({
      kind: 'split', tenantId: TENANT, outletId: 'out-1', sourceTabId: TAB,
      actorId: ACTOR, expectedVersion: 4, payload,
      request: { source_tab_id: TAB, split_count: 3, target_table_names: [], source_tab_version: 4 }
    }),
    ...overrides
  }
  withStorage(store, () => writeRecoveryEnvelope('split', envelope, { tenantId: TENANT, sourceTabId: TAB }))
  return envelope
}

// ---------------------------------------------------------------------------
// posTabRecovery read validation: storage absence/scan failure, schema
// version, kind, payload shape/fingerprint, tenant and tab binding.
// ---------------------------------------------------------------------------

test('readRecoveryEnvelope reports storage absence as a storage error, not as empty', () => {
  const priorWindow = globalThis.window
  globalThis.window = {}
  try {
    const read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.envelope, null)
    assert.equal(read.corrupt, false)
    assert.equal(read.storageError, true, 'no storage must not masquerade as "no saved operation"')
  } finally {
    if (priorWindow === undefined) delete globalThis.window
    else globalThis.window = priorWindow
  }
})

test('listRecoveryEnvelopes reports a failing storage scan as a storage error', () => {
  const brokenScan = {
    get length() { throw new Error('SecurityError: storage denied') },
    key: () => null,
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {}
  }
  const { envelopes, storageError } = withStorage(brokenScan, () => listRecoveryEnvelopes({ tenantId: TENANT }))
  assert.equal(storageError, true)
  assert.deepEqual(envelopes, [])
})

test('unsupported schema versions and bogus kinds are corrupt, never replayable', () => {
  const store = memoryStorage()
  withStorage(store, () => {
    const base = newRecoveryEnvelope({
      kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
      payload: buildSplitPayload({ splitCount: 2, sourceTabVersion: 1 })
    })
    const key = scopedRecoveryKey('split', { tenantId: TENANT, sourceTabId: TAB })
    store.setItem(key, JSON.stringify({ ...base, schemaVersion: 999 }))
    let read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.corrupt, true, 'future schemaVersion must quarantine, not dispatch')
    assert.equal(read.envelope, null)

    store.setItem(key, JSON.stringify({ ...base, kind: 'bogus' }))
    read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.corrupt, true, 'an unknown kind must not be coerced to split')
    assert.equal(read.envelope, null)
  })
})

test('non-object payloads and fingerprint mismatches are corrupt shapes', () => {
  const store = memoryStorage()
  withStorage(store, () => {
    const base = newRecoveryEnvelope({
      kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
      payload: buildSplitPayload({ splitCount: 2, sourceTabVersion: 1 })
    })
    const key = scopedRecoveryKey('split', { tenantId: TENANT, sourceTabId: TAB })
    store.setItem(key, JSON.stringify({ ...base, payload: [1, 2, 3] }))
    assert.equal(readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB }).corrupt, true)

    store.setItem(key, JSON.stringify({ ...base, payloadFingerprint: '{"split_count":99}' }))
    const read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.corrupt, true, 'payload no longer bound to its fingerprint is corrupt')
    assert.equal(read.envelope, null)
  })
})

test('derived reads never surface another tenant or another tab envelope', () => {
  const store = memoryStorage()
  withStorage(store, () => {
    const foreignTenant = newRecoveryEnvelope({
      kind: 'split', tenantId: OTHER_TENANT, sourceTabId: TAB, actorId: ACTOR,
      payload: buildSplitPayload({ splitCount: 2, sourceTabVersion: 1 })
    })
    store.setItem(`hpos:pending-split:${TAB}`, JSON.stringify(foreignTenant))
    let read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.envelope, null, 'other-tenant legacy record stays invisible here')
    assert.equal(read.corrupt, false)

    const foreignTab = newRecoveryEnvelope({
      kind: 'split', tenantId: TENANT, sourceTabId: OTHER_TAB, actorId: ACTOR,
      payload: buildSplitPayload({ splitCount: 2, sourceTabVersion: 1 })
    })
    store.setItem(`hpos:pending-split:${TAB}`, JSON.stringify(foreignTab))
    read = readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB })
    assert.equal(read.envelope, null, 'record for a different tab stays invisible here')
    assert.equal(read.corrupt, false)
  })
})

test('replay of an unsupported-version record quarantines a copy and preserves the original', async () => {
  const store = memoryStorage()
  const base = newRecoveryEnvelope({
    kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
    payload: buildSplitPayload({ splitCount: 2, sourceTabVersion: 1 }),
    request: { source_tab_id: TAB, split_count: 2, target_table_names: [], source_tab_version: 1 }
  })
  const raw = JSON.stringify({ ...base, schemaVersion: 999 })
  const key = scopedRecoveryKey('split', { tenantId: TENANT, sourceTabId: TAB })
  store.setItem(key, raw)
  let dispatched = 0
  await assert.rejects(
    withStorageAsync(store, () => replaySavedTabOperation({
      kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
      dispatch: async () => { dispatched += 1; return committedSplitResult }
    })),
    /quarantined/i
  )
  assert.equal(dispatched, 0, 'never dispatch an unrecognized record shape')
  assert.equal(store.getItem(key), raw, 'original record preserved for support')
  const quarantine = [...store._map.entries()].find(([k]) => k.startsWith('hpos:quarantine-tab-op:split:'))
  assert.ok(quarantine, 'quarantine copy persisted')
  assert.equal(quarantine[1], raw)
})

// ---------------------------------------------------------------------------
// Archive-before-replace: the resolved copy must persist before the pending
// original is cleared or replaced.
// ---------------------------------------------------------------------------

function archiveFailingStorage() {
  const store = memoryStorage()
  const realSet = store.setItem
  store.setItem = (k, v) => {
    if (k.startsWith('hpos:resolved-tab-op:')) throw new Error('QuotaExceededError: archive full')
    realSet(k, v)
  }
  return store
}

test('archive keeps the pending original when the archive copy cannot persist', () => {
  const store = archiveFailingStorage()
  const saved = seedSplit(store, { outcome: TAB_RECOVERY_OUTCOMES.REJECTED })
  const result = withStorage(store, () => archiveRecoveryEnvelope('split', saved, { tenantId: TENANT, sourceTabId: TAB }))
  assert.equal(result.persisted, false)
  const { envelope } = withStorage(store, () => readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB }))
  assert.equal(envelope.operationId, saved.operationId, 'original survives a failed archive copy')
})

test('corrected submit refuses to mint or dispatch when archiving the rejected original fails', async () => {
  const store = archiveFailingStorage()
  const saved = seedSplit(store, { outcome: TAB_RECOVERY_OUTCOMES.REJECTED, lastCode: 'tab_version_conflict' })
  let dispatched = 0
  await assert.rejects(
    withStorageAsync(store, () => submitNewTabOperation({
      kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
      expectedVersion: 5,
      payload: buildSplitPayload({ splitCount: 4, sourceTabVersion: 5 }),
      request: { source_tab_id: TAB, split_count: 4, target_table_names: [], source_tab_version: 5 },
      corrected: true,
      dispatch: async () => { dispatched += 1; return committedSplitResult }
    })),
    /could not be archived/i
  )
  assert.equal(dispatched, 0)
  const { envelope } = withStorage(store, () => readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB }))
  assert.equal(envelope.operationId, saved.operationId, 'no new key replaced the rejected original')
  assert.equal(envelope.outcome, TAB_RECOVERY_OUTCOMES.REJECTED)
})

test('committed replay does not delete the pending record when the archive copy fails', async () => {
  const store = archiveFailingStorage()
  const saved = seedSplit(store, { outcome: TAB_RECOVERY_OUTCOMES.UNKNOWN })
  const out = await withStorageAsync(store, () => replaySavedTabOperation({
    kind: 'split', tenantId: TENANT, sourceTabId: TAB, actorId: ACTOR,
    dispatch: async () => committedSplitResult
  }))
  assert.equal(out.classification.outcome, TAB_RECOVERY_OUTCOMES.COMMITTED)
  assert.equal(store.getItem(resolvedRecoveryKey('split', { tenantId: TENANT, sourceTabId: TAB })), null)
  const { envelope } = withStorage(store, () => readRecoveryEnvelope('split', { tenantId: TENANT, sourceTabId: TAB }))
  assert.ok(envelope, 'pending record retained for a later same-key check instead of vanishing')
  assert.equal(envelope.operationId, saved.operationId)
})

// ---------------------------------------------------------------------------
// HposOpenChecks refresh callbacks (probe 04 extraction pattern): read
// denial and quarantine-write denial must still land in a visible in-memory
// Needs review pending state with no operation id and no raw payload.
// ---------------------------------------------------------------------------

function extractCallback(source, name, nextName = null) {
  const start = source.indexOf(`const ${name} =`)
  assert.notEqual(start, -1, `${name} exists`)
  const marker = '}, [tenantId]);'
  const from = nextName ? source.indexOf(`const ${nextName} =`, start) : start
  const end = source.indexOf(marker, from) + marker.length
  assert.ok(end > start, `${name} slice bounded`)
  return source.slice(start, end)
}

function runOpenChecksCallback({ callback, store }) {
  const source = read('src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx')
  const code = callback === 'refreshSplitPending'
    ? extractCallback(source, 'refreshSplitPending', 'refreshTransferPending')
    : extractCallback(source, 'refreshTransferPending')
  const captured = { pending: 'unset', quarantine: 'unset' }
  const ctx = {
    useCallback: (fn) => fn,
    tenantId: TENANT,
    readRecoveryEnvelope,
    quarantineRecoveryRecord,
    TAB_RECOVERY_OUTCOMES,
    setSplitPending: (v) => { captured.pending = v },
    setTransferPending: (v) => { captured.pending = v },
    setSplitQuarantine: (v) => { captured.quarantine = v },
    setTransferQuarantine: (v) => { captured.quarantine = v }
  }
  const priorWindow = globalThis.window
  globalThis.window = store === null ? {} : { localStorage: store }
  try {
    vm.runInNewContext(`${code}\n${callback}({ id: "${TAB}" })`, ctx)
  } finally {
    if (priorWindow === undefined) delete globalThis.window
    else globalThis.window = priorWindow
  }
  return captured
}

test('open-checks refresh lands read-denied storage in visible Needs review (split and transfer)', () => {
  const readDenied = {
    length: 0,
    key: () => null,
    getItem: () => { throw new Error('SecurityError: storage denied') },
    setItem: () => { throw new Error('SecurityError: storage denied') },
    removeItem: () => {}
  }
  for (const callback of ['refreshSplitPending', 'refreshTransferPending']) {
    const { pending, quarantine } = runOpenChecksCallback({ callback, store: readDenied })
    assert.equal(pending?.outcome, TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, `${callback}: read denial is Needs review`)
    assert.equal(pending?.corrupt, true)
    assert.equal(pending?.operationId, undefined, 'no operation id is invented for unreadable storage')
    assert.equal(quarantine, '')
  }
  // No storage at all behaves the same way.
  const { pending } = runOpenChecksCallback({ callback: 'refreshSplitPending', store: null })
  assert.equal(pending?.outcome, TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW)
  assert.equal(pending?.operationId, undefined)
})

test('open-checks refresh keeps Needs review when the quarantine copy cannot be written, and the dialog shows it', () => {
  const writeDenied = {
    length: 1,
    key: () => null,
    getItem: () => '{damaged-payload-never-printed',
    setItem: () => { throw new Error('QuotaExceededError: disk full') },
    removeItem: () => {}
  }
  for (const callback of ['refreshSplitPending', 'refreshTransferPending']) {
    const { pending, quarantine } = runOpenChecksCallback({ callback, store: writeDenied })
    assert.equal(pending?.outcome, TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, `${callback}: full disk still Needs review`)
    assert.equal(pending?.corrupt, true)
    assert.equal(pending?.operationId, undefined)
    assert.equal(quarantine, '', 'quarantine write was denied')
    assert.equal(JSON.stringify(pending).includes('damaged-payload-never-printed'), false)
  }
  // The dialog notices must render from the in-memory corrupt pending state,
  // not only from a successfully persisted quarantine key.
  const source = read('src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx')
  assert.match(source, /splitQuarantine \|\| splitPending\?\.corrupt/)
  assert.match(source, /transferQuarantine \|\| transferPending\?\.corrupt/)
  assert.match(source, /splitPending\?\.storageError/)
  assert.match(source, /transferPending\?\.storageError/)
  const splitNotice = source.slice(source.indexOf('damaged local split record'), source.indexOf('damaged local split record') + 1200)
  assert.doesNotMatch(splitNotice, /\{raw\}|splitPending\.raw|transferPending\.raw/, 'corrupted payload is never printed')
})

test('open-checks inbox scan failure is visible instead of an empty inbox', () => {
  const source = read('src/renderer/src/components/hospitality-pos/HposOpenChecks.jsx')
  assert.match(source, /inboxStorageError/)
  assert.match(source, /const \{ envelopes, storageError \} = listRecoveryEnvelopes/)
})

// ---------------------------------------------------------------------------
// hposLocalOps: storage read denial, write denial (full disk), and a failing
// cleanup after an authoritative outcome must never dispatch unrecorded work
// or mask a committed/refused outcome with a raw storage exception.
// ---------------------------------------------------------------------------

function fakeBridge(overrides = {}) {
  const calls = { command: 0, retry: 0 }
  const bridge = {
    query: async () => { throw new Error('unexpected query') },
    command: async () => { calls.command += 1; return { outcome: 'committed_local', result: { ok: true } } },
    getOpenIntents: async () => [],
    retryOperation: async () => { calls.retry += 1; return { outcome: 'committed_local', result: { ok: true } } },
    ...overrides
  }
  return { bridge, calls }
}

test('hposLocalOps treats a throwing storage read as unreadable saved work and never dispatches', async () => {
  const { bridge, calls } = fakeBridge()
  const storage = {
    getItem: () => { throw new Error('SecurityError: storage denied') },
    setItem: () => {},
    removeItem: () => {}
  }
  const ops = createHposLocalOps(bridge, { scopeKey: 'test:read-denied', storage })
  await assert.rejects(
    () => ops.submit({ key: 'action-a', command: 'tab.split_lines', payload: { tab_id: TAB } }),
    /could not be read|left untouched/i
  )
  assert.equal(calls.command, 0)
  assert.equal(calls.retry, 0)
})

test('hposLocalOps treats a throwing storage write as nothing sent', async () => {
  const { bridge, calls } = fakeBridge()
  const storage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError: disk full') },
    removeItem: () => {}
  }
  const ops = createHposLocalOps(bridge, { scopeKey: 'test:write-denied', storage })
  await assert.rejects(
    () => ops.submit({ key: 'action-a', command: 'tab.split_lines', payload: { tab_id: TAB } }),
    /could not be saved safely\. Nothing was sent/i
  )
  assert.equal(calls.command, 0, 'unrecorded work is never dispatched')
  assert.equal(calls.retry, 0)
})

test('hposLocalOps does not mask a committed outcome when local cleanup throws', async () => {
  const { bridge, calls } = fakeBridge()
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: () => { throw new Error('SecurityError: cleanup denied') }
  }
  const ops = createHposLocalOps(bridge, { scopeKey: 'test:cleanup-denied', storage })
  const out = await ops.submit({ key: 'action-a', command: 'tab.split_lines', payload: { tab_id: TAB } })
  assert.equal(out.outcome, 'committed_local')
  assert.equal(calls.command, 1)
})

test('hposLocalOps survives a throwing default localStorage accessor and refuses before dispatch', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('SecurityError: accessor denied') }
  })
  try {
    const { bridge, calls } = fakeBridge()
    const ops = createHposLocalOps(bridge, { scopeKey: 'test:accessor-denied' })
    await assert.rejects(
      () => ops.submit({ key: 'action-a', command: 'tab.split_lines', payload: { tab_id: TAB } }),
      /could not be saved safely/i
    )
    assert.equal(calls.command, 0)
  } finally {
    delete globalThis.localStorage
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior)
  }
})

// ---------------------------------------------------------------------------
// Modern and Legacy intent journals: hash fields must stay bound to the
// envelope they describe on recovery, even when the record checksum itself
// was recomputed (partial-logic corruption, not cryptographic forgery).
// ---------------------------------------------------------------------------

function auditFixture(t) {
  const parent = path.resolve('.tmp/bar-intent-audit-tests')
  fs.mkdirSync(parent, { recursive: true })
  const dir = fs.mkdtempSync(path.join(parent, 'case-'))
  t.after(() => {
    const actual = fs.realpathSync(dir)
    assert.ok(actual.startsWith(fs.realpathSync(parent) + path.sep))
    fs.rmSync(actual, { recursive: true, force: true })
  })
  return dir
}

function modernEnvelope() {
  return {
    contract_version: 1, payload_version: 1,
    authority_id: randomUUID(), authority_epoch: 1,
    business_id: randomUUID(), outlet_id: randomUUID(), device_id: randomUUID(),
    operation_id: randomUUID(), command: 'tab.split_lines',
    payload: { tab_id: TAB, split_count: 2 }
  }
}

test('modern journal recovery rejects an approval hash unbound from its envelope', (t) => {
  const dir = auditFixture(t)
  const filePath = path.join(dir, 'intents.jsonl')
  const env = modernEnvelope()
  const memory = new ModernJournal()
  const record = memory.createIntent(env)
  const { checksum, ...body } = record
  const tampered = { ...body, approval_hash: '0'.repeat(64) }
  tampered.checksum = hashCanonical(tampered)
  const { checksum: _drop, ...signedBody } = tampered
  tampered.checksum = hashCanonical(signedBody)
  fs.writeFileSync(filePath, `${JSON.stringify(tampered)}\n`)

  let opened = null
  let thrown = null
  try { opened = new ModernJournal({ filePath }) } catch (error) { thrown = error }
  opened?.close()
  assert.equal(thrown?.code, 'INTENT_JOURNAL_CORRUPT')
})

test('modern journal recovery rejects a record whose operation id disagrees with its envelope', (t) => {
  const dir = auditFixture(t)
  const filePath = path.join(dir, 'intents.jsonl')
  const env = modernEnvelope()
  const memory = new ModernJournal()
  const record = memory.createIntent(env)
  const { checksum, ...body } = record
  const tampered = { ...body, operation_id: randomUUID() }
  tampered.checksum = hashCanonical(tampered)
  fs.writeFileSync(filePath, `${JSON.stringify(tampered)}\n`)

  let opened = null
  let thrown = null
  try { opened = new ModernJournal({ filePath }) } catch (error) { thrown = error }
  opened?.close()
  assert.equal(thrown?.code, 'INTENT_JOURNAL_CORRUPT')
})

function legacyEnvelope(operationId) {
  return {
    contract_version: 1,
    authority_id: randomUUID(), authority_epoch: 1,
    business_id: randomUUID(), outlet_id: randomUUID(), device_id: randomUUID(),
    operation_id: operationId, command: 'tab.split_lines', payload_version: 1,
    payload: { display_name: 'Synthetic tab' },
    expected_versions: {}, dependencies: [], client_occurred_at: null
  }
}

function rewriteLegacyIntentLine(filePath, mutate) {
  const lines = fs.readFileSync(filePath, 'utf8').trim().split('\n')
  const index = lines.findIndex((line) => JSON.parse(line).record_type === 'intent')
  assert.notEqual(index, -1)
  const parsed = JSON.parse(lines[index])
  mutate(parsed)
  const { checksum, ...body } = parsed
  parsed.checksum = sha256Hex(canonicalJson(body))
  lines[index] = JSON.stringify(parsed)
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`)
}

test('legacy journal recovery rejects a payload hash unbound from its envelope', (t) => {
  const dir = auditFixture(t)
  const filePath = path.join(dir, 'legacy-intents.jsonl')
  const operationId = randomUUID()
  const journal = new LegacyJournal({ filePath })
  journal.createIntent({ operationId, envelope: legacyEnvelope(operationId) })
  rewriteLegacyIntentLine(filePath, (parsed) => {
    parsed.envelope.payload.display_name = 'Tampered tab'
  })

  assert.throws(
    () => new LegacyJournal({ filePath }),
    (error) => error.code === 'JOURNAL_CORRUPT'
  )
})

test('legacy journal recovery rejects an envelope operation id that disagrees with its record', (t) => {
  const dir = auditFixture(t)
  const filePath = path.join(dir, 'legacy-intents.jsonl')
  const operationId = randomUUID()
  const journal = new LegacyJournal({ filePath })
  journal.createIntent({ operationId, envelope: legacyEnvelope(operationId) })
  rewriteLegacyIntentLine(filePath, (parsed) => {
    parsed.envelope.operation_id = randomUUID()
  })

  assert.throws(
    () => new LegacyJournal({ filePath }),
    (error) => error.code === 'JOURNAL_CORRUPT'
  )
})
