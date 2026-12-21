import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertJournalReverseDatesCompatible, createBarLocalGeneralLedgerApi } from '../../src/renderer/src/components/restaurant-accounting/barLocalGeneralLedgerApi.js'
import { createBarLocalAccountingApi } from '../../src/renderer/src/components/restaurant-accounting/barLocalAccountingApi.js'

const scope = { businessId: 'business-a', outletId: 'outlet-a', staffId: 'staff-a', timezone: 'Africa/Gaborone' }
const metadata = (watermark = 7) => ({ complete: true, snapshot_watermark: watermark,
  scope: { business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.staffId } })
const journal = { id: 'entry-a', entry_date: '2026-11-05', description: 'Opening balance',
  source_type: 'opening_balance', source_id: null, posting_key: 'operation-a', reference_number: null,
  lines: [{ id: '1', account_code: '1000', account_name: 'Cash', debit: '10.00', credit: '0.00' }] }

test('original General Ledger adapter loads a scoped, consistent local journal and trial-balance snapshot', async () => {
  const calls = []
  const api = createBarLocalGeneralLedgerApi({ async query(name, filters) {
    calls.push([name, filters])
    if (name === 'accounting.journal_entries') return { ...metadata(), data: [journal], pagination: { next_cursor: null, has_more: false } }
    return { ...metadata(), data: [{ account_code: '1000', name: 'Cash', debit: '10.00', credit: '0.00', balance: '10.00' }] }
  } }, scope)

  const result = await api.loadFirstPage({ from: '2026-11-01', to: '2026-11-30', account_code: '1000' })
  assert.deepEqual(result.entries, [journal])
  assert.equal(result.has_more, false)
  assert.deepEqual(result.trialBalance, [{ account_code: '1000', name: 'Cash', debit: 10, credit: 0,
    balance: 10, account_id: '1000', code: '1000' }])
  assert.deepEqual(calls, [
    ['accounting.journal_entries', { from: '2026-11-01', to: '2026-11-30', account_code: '1000', limit: 100 }],
    ['accounting.trial_balance', { from: '2026-11-01', to: '2026-11-30' }]
  ])
})

test('ledger snapshot retries once when concurrent commits split journal and trial-balance reads', async () => {
  let balanceReads = 0
  const api = createBarLocalGeneralLedgerApi({ async query(name) {
    if (name === 'accounting.journal_entries') return { ...metadata(2), data: [], pagination: { next_cursor: null, has_more: false } }
    balanceReads += 1
    return { ...metadata(balanceReads === 1 ? 1 : 2), data: [] }
  } }, scope)
  assert.equal((await api.loadFirstPage({ from: '2026-11-01', to: '2026-11-30' })).snapshot_watermark, 2)
  assert.equal(balanceReads, 2)
})

test('ledger and trial-balance data fail closed on scope or journal-line corruption', async () => {
  const wrongScopeApi = createBarLocalGeneralLedgerApi({ async query(name) {
    const row = metadata()
    if (name === 'accounting.trial_balance') row.scope.outlet_id = 'outlet-b'
    return name === 'accounting.journal_entries'
      ? { ...row, data: [], pagination: { next_cursor: null, has_more: false } }
      : { ...row, data: [] }
  } }, scope)
  await assert.rejects(wrongScopeApi.loadFirstPage({ from: '2026-11-01', to: '2026-11-30' }), /another Bar session/)

  const corruptApi = createBarLocalGeneralLedgerApi({ async query(name) {
    return name === 'accounting.journal_entries'
      ? { ...metadata(), data: [{ ...journal, lines: [{ id: '1', account_code: '1000', account_name: 'Cash', debit: 'NaN', credit: '0.00' }] }], pagination: { next_cursor: null, has_more: false } }
      : { ...metadata(), data: [] }
  } }, scope)
  await assert.rejects(corruptApi.loadFirstPage({ from: '2026-11-01', to: '2026-11-30' }), /invalid journal line/)
})

test('ledger page rejects snapshot drift and requires the same watermark when paging', async () => {
  const api = createBarLocalGeneralLedgerApi({ async query(name) {
    return name === 'accounting.journal_entries'
      ? { ...metadata(8), data: [], pagination: { next_cursor: null, has_more: false } }
      : { ...metadata(7), data: [] }
  } }, scope)
  await assert.rejects(api.loadFirstPage({ from: '2026-11-01', to: '2026-11-30' }), /changed while its totals were loading/)
})

test('reversal saved intent replays verbatim after a lost reply (F18)', async () => {
  const entryId = '11111111-1111-4111-8111-111111111111'
  const approvalId = '22222222-2222-4222-8222-222222222222'
  const store = new Map()
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  }
  try {
    const commands = []
    let retries = 0
    let savedOperationId = null
    let dispatched = false
    const bridge = {
      async query() { throw new Error('unused') },
      async getOpenIntents() {
        return dispatched && savedOperationId ? [{ operation_id: savedOperationId, command: 'accounting.journal.reverse' }] : []
      },
      async retryOperation(operationId) {
        retries += 1
        assert.equal(operationId, savedOperationId)
        return { outcome: 'committed_local', replayed: true, result: { id: 'reversal-1' } }
      },
      async requestApprovalForCommand(request) {
        savedOperationId = request.operation_id
        return { approval_id: approvalId }
      },
      async command(request) {
        commands.push(request)
        savedOperationId = request.operation_id
        dispatched = true
        throw new Error('reply lost')
      }
    }
    const api = createBarLocalGeneralLedgerApi(bridge, scope)
    const entry = { id: entryId }
    await assert.rejects(api.reverse(entry, 'Correction of manual journal', 'reverse-key-1', '5678'), /reply lost/)
    assert.equal(commands.length, 1)
    const savedPayload = commands[0].payload
    assert.equal(savedPayload.approval_id, approvalId)
    assert.match(savedPayload.entry_date, /^\d{4}-\d{2}-\d{2}$/)
    // Retry (even after midnight): the saved intent wins verbatim — no new
    // approval prompt, no recomputed date, no second dispatch.
    const replayed = await api.reverse(entry, 'Correction of manual journal', 'reverse-key-1', '5678')
    assert.equal(replayed.replayed, true)
    assert.equal(commands.length, 1)
    assert.equal(retries, 1)
  } finally {
    if (originalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalStorage
  }
})

test('F18: new reversal bodies with conflicting entry_date/reversal_date are refused; single or equal dates pass', () => {
  assert.throws(
    () => assertJournalReverseDatesCompatible({ entry_date: '2026-11-05', reversal_date: '2026-11-06' }),
    /Conflicting reversal dates.*No accounting change was submitted/
  )
  // Single field (either spelling), both equal, neither, and empty are fine.
  assertJournalReverseDatesCompatible({ entry_date: '2026-11-05' })
  assertJournalReverseDatesCompatible({ reversal_date: '2026-11-06' })
  assertJournalReverseDatesCompatible({ entry_date: '2026-11-05', reversal_date: '2026-11-05' })
  assertJournalReverseDatesCompatible({})
  assertJournalReverseDatesCompatible({ entry_date: '', reversal_date: '2026-11-06' })
  assertJournalReverseDatesCompatible(undefined)
})

test('F18: a fresh reversal submits one business date field only (no reversal_date alias added)', async () => {
  const entryId = '11111111-1111-4111-8111-111111111111'
  const approvalId = '22222222-2222-4222-8222-222222222222'
  const store = new Map()
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  }
  try {
    const commands = []
    const bridge = {
      async query() { throw new Error('unused') },
      async getOpenIntents() { return [] },
      async retryOperation() { throw new Error('no saved intent to retry') },
      async requestApprovalForCommand() { return { approval_id: approvalId } },
      async command(request) {
        commands.push(request)
        return { outcome: 'committed_local', result: { id: 'reversal-1' } }
      }
    }
    const api = createBarLocalGeneralLedgerApi(bridge, scope)
    const result = await api.reverse({ id: entryId }, 'Correction of manual journal', 'reverse-key-fresh', '5678')
    assert.equal(result.outcome, 'committed_local')
    assert.equal(commands.length, 1)
    assert.match(commands[0].payload.entry_date, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(Object.hasOwn(commands[0].payload, 'reversal_date'), false)
    assert.equal(commands[0].payload.approval_id, approvalId)
  } finally {
    if (originalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalStorage
  }
})

test('F18: saved-intent replay wins verbatim — even a saved payload carrying both dates is retried, never rebuilt', async () => {
  const entryId = '11111111-1111-4111-8111-111111111111'
  const approvalId = '22222222-2222-4222-8222-222222222222'
  const savedOperationId = '33333333-3333-4333-8333-333333333333'
  const operationKey = 'reverse-key-saved-conflict'
  const store = new Map()
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  }
  try {
    // Seed the durable intent exactly as a pre-F18 dispatch would have saved
    // it: both date spellings, disagreeing. The retry must replay this
    // operation id verbatim — no fresh approval, no new command, no refusal.
    const savedPayload = {
      entry_id: entryId, reason: 'Correction of manual journal',
      entry_date: '2026-11-05', reversal_date: '2026-11-06', approval_id: approvalId
    }
    store.set(
      `bar-local:gl:${scope.businessId}:${scope.outletId}:${scope.staffId}:${operationKey}`,
      JSON.stringify({ command: 'accounting.journal.reverse', operation_id: savedOperationId, payload: savedPayload })
    )
    let retries = 0
    let approvals = 0
    let commands = 0
    const bridge = {
      async query() { throw new Error('unused') },
      async getOpenIntents() { return [{ operation_id: savedOperationId, command: 'accounting.journal.reverse' }] },
      async retryOperation(operationId) {
        retries += 1
        assert.equal(operationId, savedOperationId)
        return { outcome: 'committed_local', replayed: true, result: { id: 'reversal-1' } }
      },
      async requestApprovalForCommand() { approvals += 1; throw new Error('must not re-approve a saved intent') },
      async command() { commands += 1; throw new Error('must not dispatch a saved intent again') }
    }
    const api = createBarLocalGeneralLedgerApi(bridge, scope)
    const replayed = await api.reverse({ id: entryId }, 'Correction of manual journal', operationKey, '5678')
    assert.equal(replayed.replayed, true)
    assert.equal(retries, 1)
    assert.equal(approvals, 0)
    assert.equal(commands, 0)
  } finally {
    if (originalStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = originalStorage
  }
})

test('F18: registry refuses conflicting reversal dates on new bodies (source contract; SQL COALESCE prefers entry_date)', () => {
  const registry = readFileSync(new URL('../../packages/bar-contracts/src/registry.ts', import.meta.url), 'utf8')
  const validatorStart = registry.indexOf('function validateJournalReverse(payload: Payload)')
  const validatorEnd = registry.indexOf('/** Validation for newly added local-only query filters.', validatorStart)
  assert.ok(validatorStart > -1 && validatorEnd > validatorStart, 'validateJournalReverse must exist')
  const validator = registry.slice(validatorStart, validatorEnd)
  // Both date fields are validated, a disagreement fails, and the validated
  // body is returned unchanged so legitimate payloads keep their replay hash.
  assert.match(validator, /entry_date.*reversal_date/)
  assert.match(validator, /fail\('payload\.reversal_date', 'must not conflict with payload\.entry_date/)
  assert.match(validator, /return body/)
  // The command keeps its capability/approval contract and uses the validator.
  const definition = registry.split(/\r?\n/).find((line) => line.includes("'accounting.journal.reverse':"))
  assert.ok(definition, 'journal.reverse definition must exist')
  assert.match(definition, /capability: CAPABILITIES\.ACCOUNTING_MANAGE/)
  assert.match(definition, /approval: CAPABILITIES\.ACCOUNTING_APPROVE/)
  assert.match(definition, /validate: validateJournalReverse/)
  assert.doesNotMatch(definition, /validateLocalCommand\(/)
  // Renderer guard placement: the saved-intent return precedes the F18 check,
  // which precedes any new approval request.
  const apiSource = readFileSync(new URL('../../src/renderer/src/components/restaurant-accounting/barLocalGeneralLedgerApi.js', import.meta.url), 'utf8')
  const savedReturn = apiSource.indexOf('return submit(operationKey, command, saved.payload)')
  const guardCall = apiSource.indexOf('assertJournalReverseDatesCompatible(basePayload)')
  const approvalCall = apiSource.indexOf('bridge.requestApprovalForCommand({ command, payload: basePayload')
  assert.ok(savedReturn > -1 && guardCall > savedReturn && approvalCall > guardCall,
    'saved intent must replay before the new-body date guard, which must precede approval')
})

test('ledger pagination carries the stable cursor and refuses a newer snapshot', async () => {
  const calls = []
  let ledgerCalls = 0
  const api = createBarLocalGeneralLedgerApi({ async query(name, filters) {
    calls.push([name, filters])
    if (name === 'accounting.trial_balance') return { ...metadata(), data: [] }
    ledgerCalls += 1
    return { ...metadata(ledgerCalls === 1 ? 7 : 8), data: [],
      pagination: ledgerCalls === 1 ? { next_cursor: '2026-11-05|entry-a', has_more: true } : { next_cursor: null, has_more: false } }
  } }, scope)
  const first = await api.loadFirstPage({ from: '2026-11-01', to: '2026-11-30' })
  assert.equal(first.has_more, true)
  assert.equal(first.next_cursor, '2026-11-05|entry-a')
  const second = await api.readNextPage({ from: '2026-11-01', to: '2026-11-30', cursor: first.next_cursor })
  assert.equal(second.snapshot_watermark, 8)
  assert.deepEqual(calls.at(-1), ['accounting.journal_entries', {
    from: '2026-11-01', to: '2026-11-30', limit: 100, cursor: '2026-11-05|entry-a'
  }])
})

const draftRow = (overrides = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', status: 'submitted', version: 1,
  entry_date: '2026-12-01', description: 'Bar supplies adjustment', reference_number: 'REC-100',
  evidence_ref: 'receipt-evidence-1', created_by: '22222222-2222-4222-8222-222222222222',
  approved_by: null, created_at: '2026-12-01T10:00:00.000Z', ...overrides
})

test('A2: listDrafts sends scoped summary filters and decodes the envelope', async () => {
  const calls = []
  const api = createBarLocalGeneralLedgerApi({ async query(name, filters) {
    calls.push([name, filters])
    return { ...metadata(9), data: [draftRow()], pagination: { next_cursor: '2026-12-01T10:00:00.000Z|11111111-1111-4111-8111-111111111111', has_more: true } }
  } }, scope)
  const result = await api.listDrafts({ status: 'submitted', search: '  REC-1  ' })
  assert.deepEqual(calls, [['accounting.manual_journal_drafts', { status: 'submitted', search: 'REC-1', limit: 50 }]])
  assert.equal(result.drafts.length, 1)
  assert.equal(result.drafts[0].reference_number, 'REC-100')
  assert.equal(result.drafts[0].approved_by, null)
  assert.equal(result.has_more, true)
  assert.equal(result.snapshot_watermark, 9)
})

test('A2: listDrafts refuses invented statuses before dispatch and unknown ranges', async () => {
  const api = createBarLocalGeneralLedgerApi({ async query() { throw new Error('must not dispatch') } }, scope)
  await assert.rejects(api.listDrafts({ status: 'pending' }), /submitted, approved or posted/)
  await assert.rejects(api.listDrafts({ from: '2026-12-31', to: '2026-12-01' }), /cannot be before/)
})

test('A2: listDrafts fails closed on scope drift, invalid rows, duplicates and broken pagination', async () => {
  const wrongScope = createBarLocalGeneralLedgerApi({ async query() {
    const row = metadata(); row.scope.outlet_id = 'outlet-b'
    return { ...row, data: [], pagination: { next_cursor: null, has_more: false } }
  } }, scope)
  await assert.rejects(wrongScope.listDrafts({}), /another Bar session/)

  const badStatus = createBarLocalGeneralLedgerApi({ async query() {
    return { ...metadata(), data: [draftRow({ status: 'pending' })], pagination: { next_cursor: null, has_more: false } }
  } }, scope)
  await assert.rejects(badStatus.listDrafts({}), /invalid manual journal draft/)

  const duplicates = createBarLocalGeneralLedgerApi({ async query() {
    return { ...metadata(), data: [draftRow(), draftRow()], pagination: { next_cursor: null, has_more: false } }
  } }, scope)
  await assert.rejects(duplicates.listDrafts({}), /invalid manual journal draft/)

  const brokenPagination = createBarLocalGeneralLedgerApi({ async query() {
    return { ...metadata(), data: [], pagination: { next_cursor: null, has_more: true } }
  } }, scope)
  await assert.rejects(brokenPagination.listDrafts({}), /draft list is incomplete/)
})

test('A1: local chart save round-trips parent_code/description (0271) and omits absent keys', async () => {
  const commands = []
  const store = new Map()
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) }
  const bridge = {
    async command(request) { commands.push(request); return { outcome: 'committed_local', result: { code: request.payload.code } } },
    async retryOperation() { throw new Error('unexpected retry') }
  }
  const api = createBarLocalAccountingApi(bridge, { businessId: '11111111-1111-4111-8111-111111111111', outletId: '22222222-2222-4222-8222-222222222222', staffId: '33333333-3333-4333-8333-333333333333' })
  // Explicit parent (hosted-style parentId) and description dispatch typed.
  await api.save(storage, { code: '1100', name: 'Child', type: 'asset', parentId: '1000', description: 'some words' })
  assert.equal(commands.length, 1)
  assert.equal(commands[0].payload.parent_code, '1000')
  assert.equal(commands[0].payload.description, 'some words')
  assert.equal('parent_id' in commands[0].payload, false)
  assert.equal('parentId' in commands[0].payload, false)
  // Absent keys preserve stored values server-side: omitted from payload.
  commands.length = 0
  await api.save(storage, { code: '1100', name: 'Child', type: 'asset', active: true })
  assert.deepEqual(Object.keys(commands[0].payload).sort(), ['active', 'code', 'name', 'type'])
  // Explicit null clears; explicit empty description clears to null.
  commands.length = 0
  await api.save(storage, { code: '1100', name: 'Child', type: 'asset', parent_code: null, description: '' })
  assert.equal(commands[0].payload.parent_code, null)
  assert.equal(commands[0].payload.description, null)
  // Client-side shape guard still refuses malformed parent codes pre-dispatch.
  const dispatched = commands.length
  assert.throws(() => api.save(storage, { code: '1100', name: 'Child', type: 'asset', parent_code: 'bad code!' }), /valid account code, name and type/)
  assert.equal(commands.length, dispatched)
})
