import test from 'node:test'
import assert from 'node:assert/strict'
import { createBarLocalBankReconciliationApi } from '../../src/renderer/src/components/restaurant-accounting/barLocalBankReconciliationApi.js'
import { freezeBankStatementIntent } from '../../src/renderer/src/components/restaurant-accounting/bankStatementParser.js'

const scope = {
  businessId: '11111111-1111-4111-8111-111111111111',
  outletId: '22222222-2222-4222-8222-222222222222',
  staffId: '33333333-3333-4333-8333-333333333333'
}
const ids = {
  account: '44444444-4444-4444-8444-444444444444',
  line: '55555555-5555-4555-8555-555555555555',
  payment: '66666666-6666-4666-8666-666666666666',
  paymentEntry: '77777777-7777-4777-8777-777777777777',
  journalEntry: '88888888-8888-4888-8888-888888888888'
}
const metadata = (watermark = 12) => ({
  complete: true,
  unavailable: [],
  snapshot_watermark: watermark,
  scope: { business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.staffId },
  pagination: { has_more: false, next_cursor: null }
})

function fakeBridge({ wrongScope = false, changingWatermark = false } = {}) {
  const account = { id: ids.account, name: 'Operating bank', institution: 'Example Bank', account_number: '1234', account_code: '1000', active: true, version: 1 }
  const line = { id: ids.line, bank_account_id: ids.account, statement_date: '2026-11-05', external_ref: 'BANK-001', description: 'Supplier payment', amount: '-45.00' }
  const payment = { id: ids.payment, journal_entry_id: ids.paymentEntry, payment_account_code: '1000', payment_date: '2026-11-05', reference: 'SUP-1', amount: '45.00', status: 'posted', reverses_payment_id: null }
  const journals = [
    { id: ids.paymentEntry, entry_date: '2026-11-05', description: 'Supplier payment', source_type: 'ap_payment', lines: [{ id: 'line-a', account_code: '1000', debit: '0.00', credit: '45.00' }] },
    { id: ids.journalEntry, entry_date: '2026-11-04', description: 'Cash withdrawal', source_type: 'manual', lines: [{ id: 'line-b', account_code: '1000', debit: '0.00', credit: '45.00' }] }
  ]
  let calls = 0
  return {
    async query(name, filters) {
      calls += 1
      const watermark = changingWatermark ? calls : 12
      const result = metadata(watermark)
      if (wrongScope) result.scope.outlet_id = '99999999-9999-4999-8999-999999999999'
      if (name === 'accounting.accounts.list') result.data = [{ account_code: '1000', name: 'Bank', type: 'asset', active: true, version: 1, balance: '0.00' }]
      else if (name === 'accounting.journal_entries') result.data = journals
      else if (name === 'accounting.records') {
        result.data = ({ bank_accounts: [account], bank_statement_lines: [line], bank_reconciliations: [], ap_payments: [payment] })[filters.kind] || []
      } else throw new Error(`Unexpected local query: ${name}`)
      return result
    },
    async command() { throw new Error('Not used by this query-only fixture') }
  }
}

test('original Bank Reconciliation loads complete same-scope local evidence and suggests exact matches only', async () => {
  const api = createBarLocalBankReconciliationApi(fakeBridge(), scope)
  const data = await api.load()
  assert.equal(data.snapshot_watermark, 12)
  assert.equal(data.ledgerAccounts[0].code, '1000')
  assert.deepEqual(api.getCandidates(data, ids.line).map(({ type, id }) => ({ type, id })), [
    { type: 'ap_payment', id: ids.payment },
    { type: 'journal', id: ids.journalEntry }
  ])
})

test('local bank adapter rejects wrong outlet scope and inconsistent cross-query snapshots', async () => {
  await assert.rejects(createBarLocalBankReconciliationApi(fakeBridge({ wrongScope: true }), scope).load(), /another Bar session/)
  await assert.rejects(createBarLocalBankReconciliationApi(fakeBridge({ changingWatermark: true }), scope).load(), /changed while the bank workspace was loading/)
})

test('local bank adapter rejects a statement line already reconciled or with no exact posted match', async () => {
  const api = createBarLocalBankReconciliationApi(fakeBridge(), scope)
  const data = await api.load()
  assert.throws(() => api.getCandidates(data, '99999999-9999-4999-8999-999999999999'), /missing or already reconciled/)
  data.journals = []
  data.payments = []
  assert.deepEqual(api.getCandidates(data, ids.line), [])
})

test('bank candidate totals remain exact when intermediate ledger sums exceed safe integers', async () => {
  const api = createBarLocalBankReconciliationApi(fakeBridge(), scope)
  const data = await api.load()
  data.lines[0].amount = '0.01'
  data.payments = []
  const largeDebit = { account_code: '1000', debit: '999999999999.99', credit: '0.00' }
  const largeCredit = { account_code: '1000', debit: '0.00', credit: '999999999999.99' }
  data.journals = [{
    id: ids.journalEntry, entry_date: '2026-11-05', description: 'Synthetic offsetting lines',
    lines: [...Array(100).fill(largeDebit), ...Array(100).fill(largeCredit),
      { account_code: '1000', debit: '0.01', credit: '0.00' }]
  }]
  assert.deepEqual(api.getCandidates(data, ids.line).map(candidate => candidate.id), [ids.journalEntry])
  data.lines[0].amount = '0.02'
  assert.deepEqual(api.getCandidates(data, ids.line), [])
})

test('local bank commands keep the original operation ID and payload after an ambiguous reply', async () => {
  const previousStorage = globalThis.localStorage
  const values = new Map()
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  }
  const calls = []
  let open = []
  const api = createBarLocalBankReconciliationApi({
    async query() { throw new Error('Not used by command recovery fixture') },
    async getOpenIntents() { return open },
    async command(envelope) {
      calls.push(envelope)
      open = [{ operation_id: envelope.operation_id, command: envelope.command }]
      return { outcome: 'unknown' }
    },
    async retryOperation(operationId) {
      calls.push({ operation_id: operationId, retry: true })
      open = []
      return { outcome: 'committed_local' }
    }
  }, scope)
  const payload = { statement_line_id: ids.line, journal_entry_id: ids.journalEntry, reconciled_on: '2026-11-05', note: 'Synthetic match' }
  try {
    await assert.rejects(api.submit('accounting.bank.reconcile', payload, 'statement:retry-fixture'), /unresolved/)
    const operationId = calls[0].operation_id
    assert.match(operationId, /^[0-9a-f-]{36}$/i)
    await assert.rejects(api.submit('accounting.bank.reconcile', { ...payload, journal_entry_id: ids.paymentEntry }, 'statement:retry-fixture'), /different details/)
    const result = await api.submit('accounting.bank.reconcile', payload, 'statement:retry-fixture')
    assert.equal(result.outcome, 'committed_local')
    assert.deepEqual(calls, [
      { command: 'accounting.bank.reconcile', payload, operation_id: operationId },
      { operation_id: operationId, retry: true }
    ])
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

const mapping = { date: 0, description: 1, debit: 2, credit: 3, balance: 4, reference: 5 }
async function makeIntent(fileName = 'statement.csv') {
  return freezeBankStatementIntent({
    businessId: scope.businessId,
    outletId: scope.outletId,
    bankAccountId: ids.account,
    fileName,
    headers: ['Date', 'Description', 'Debit', 'Credit', 'Balance', 'Reference'],
    records: [
      ['2026-12-01', 'Purchase', '10.00', '', '990.00', 'R1'],
      ['2026-12-02', 'Deposit', '', '25.50', '1015.50', 'R2']
    ],
    mapping,
    profile: 'point'
  })
}
function mapStorage() {
  const values = new Map()
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    get length() { return values.size },
    key: (index) => [...values.keys()][index] ?? null
  }
}
function validReceipt(overrides = {}) {
  return {
    outcome: 'committed_local',
    result: {
      bank_account_id: ids.account, imported: 2, skipped: 0, line_count: 2, conflicted: 0,
      imported_amount: '15.50', skipped_amount: '0.00', debit_total: '10.00', credit_total: '25.50', signed_total: '15.50',
      ...overrides
    }
  }
}
function importBridge({ commandImpl, retryImpl, open = [] } = {}) {
  const calls = []
  let currentOpen = open
  return {
    calls,
    setOpen(next) { currentOpen = next },
    async query() { throw new Error('Not used by import fixture') },
    async getOpenIntents() { return currentOpen },
    async command(envelope) { calls.push({ kind: 'command', ...envelope }); return commandImpl(envelope, calls.length) },
    async retryOperation(operationId) { calls.push({ kind: 'retry', operation_id: operationId }); return retryImpl(operationId) }
  }
}
async function withStorage(storage, run) {
  const previous = globalThis.localStorage
  globalThis.localStorage = storage
  try { return await run() } finally {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
}

test('statement import refuses reference-free intent lines at the adapter before dispatch', async () => {
  const storage = mapStorage()
  const bridge = importBridge({ commandImpl: () => validReceipt() })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const intent = structuredClone(await makeIntent())
  intent.lines[0].external_ref = '   '
  await withStorage(storage, async () => {
    await assert.rejects(api.submitBankStatementImport(intent), /reference/i)
  })
  assert.equal(bridge.calls.length, 0)
  assert.equal(storage.values.size, 0)
})

test('generic submit no longer accepts statement imports; only the frozen evidence path does', async () => {
  const storage = mapStorage()
  const bridge = importBridge({ commandImpl: () => validReceipt() })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const payload = { bank_account_id: ids.account, lines: [{ external_ref: 'R1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase' }] }
  await withStorage(storage, async () => {
    await assert.rejects(api.submit('accounting.bank_statement.import', payload, 'statement:generic-refused'), /submitBankStatementImport|frozen/i)
  })
  assert.equal(bridge.calls.length, 0)
  assert.equal(storage.values.size, 0)
})

test('new import intent stores only a pointer; filename does not change retry identity', async () => {
  const storage = mapStorage()
  let attempt = 0
  const bridge = importBridge({
    commandImpl: () => { attempt += 1; return attempt === 1 ? { outcome: 'unknown' } : validReceipt() }
  })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const first = await makeIntent('first-name.csv')
  const renamed = await makeIntent('totally-different-name.csv')
  assert.equal(renamed.digest, first.digest)
  await withStorage(storage, async () => {
    await assert.rejects(api.submitBankStatementImport(first), /unresolved/)
    assert.equal(storage.values.size, 1)
    const [key] = [...storage.values.keys()]
    assert.ok(key.endsWith(`statement-import:${first.digest}`), key)
    const pointer = JSON.parse(storage.values.get(key))
    assert.deepEqual(Object.keys(pointer).sort(), ['bank_account_id', 'command', 'digest', 'operation_id', 'version'])
    assert.ok(!storage.values.get(key).includes('Purchase'), 'pointer must not hold statement payload')
    const result = await api.submitBankStatementImport(renamed)
    assert.equal(result.outcome, 'committed_local')
    assert.equal(result.result.imported, 2)
  })
  assert.equal(bridge.calls.length, 2)
  assert.equal(bridge.calls[0].operation_id, bridge.calls[1].operation_id)
  assert.equal(bridge.calls[0].payload.statement_hash, first.digest)
  assert.equal(bridge.calls[0].payload.opening_balance, '1000.00')
  assert.equal(bridge.calls[0].payload.lines[0].balance_after, '990.00')
  assert.equal(storage.values.size, 0)
})

test('incomplete or mismatched import receipt is unresolved, never a success fallback', async () => {
  const storage = mapStorage()
  let receipt = { outcome: 'committed_local', result: { bank_account_id: ids.account, imported: 2 } }
  const bridge = importBridge({ commandImpl: () => receipt })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const intent = await makeIntent()
  await withStorage(storage, async () => {
    await assert.rejects(api.submitBankStatementImport(intent), /unresolved|receipt/i)
    assert.equal(storage.values.size, 1, 'pointer retained for same-operation retry')
    receipt = validReceipt({ debit_total: '11.00' })
    await assert.rejects(api.submitBankStatementImport(intent), /unresolved|receipt/i)
    assert.equal(storage.values.size, 1)
    receipt = validReceipt()
    const result = await api.submitBankStatementImport(intent)
    assert.equal(result.result.imported, 2)
    assert.equal(result.result.skipped, 0)
  })
  assert.equal(storage.values.size, 0)
  assert.ok(bridge.calls.every((call) => call.operation_id === bridge.calls[0].operation_id))
})

test('legacy filename-keyed payload is recovered verbatim once, then expired', async () => {
  const storage = mapStorage()
  const legacyOperationId = '99999999-9999-4999-8999-999999999999'
  const legacyPayload = {
    bank_account_id: ids.account,
    lines: [{ external_ref: 'R1', statement_date: '2026-12-01', amount: '-10.00', description: 'Purchase' }]
  }
  const legacyKey = `bar-local:bank:${scope.businessId}:${scope.outletId}:${scope.staffId}:bank-import:${ids.account}:statement-csv`
  storage.setItem(legacyKey, JSON.stringify({ command: 'accounting.bank_statement.import', payload: legacyPayload, operation_id: legacyOperationId }))
  const bridge = importBridge({
    open: [{ operation_id: legacyOperationId, command: 'accounting.bank_statement.import' }],
    commandImpl: () => assert.fail('legacy recovery must not dispatch a new command'),
    retryImpl: () => ({ outcome: 'committed_local', result: { bank_account_id: ids.account, imported: 1, skipped: 0, line_count: 1 } })
  })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const intent = await makeIntent('statement.csv')
  const result = await withStorage(storage, () => api.submitBankStatementImport(intent))
  assert.equal(result.result.imported, 1)
  assert.deepEqual(bridge.calls, [{ kind: 'retry', operation_id: legacyOperationId }])
  assert.equal(storage.values.size, 0, 'legacy plaintext payload expired after verbatim recovery')
})

test('stale legacy import payloads for other operations expire on a new import', async () => {
  const storage = mapStorage()
  const staleKey = `bar-local:bank:${scope.businessId}:${scope.outletId}:${scope.staffId}:bank-import:${ids.payment}:old-name.csv`
  storage.setItem(staleKey, JSON.stringify({
    command: 'accounting.bank_statement.import',
    payload: { bank_account_id: ids.payment, lines: [{ external_ref: 'X1', statement_date: '2026-12-01', amount: '1.00', description: 'Stale' }] },
    operation_id: '88888888-8888-4888-8888-888888888888'
  }))
  const bridge = importBridge({ commandImpl: () => validReceipt() })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const intent = await makeIntent()
  const result = await withStorage(storage, () => api.submitBankStatementImport(intent))
  assert.equal(result.outcome, 'committed_local')
  assert.equal(storage.values.size, 0)
})

test('tampered digest refuses before dispatch', async () => {
  const storage = mapStorage()
  const bridge = importBridge({ commandImpl: () => validReceipt() })
  const api = createBarLocalBankReconciliationApi(bridge, scope)
  const intent = structuredClone(await makeIntent())
  intent.digest = '0'.repeat(64)
  await withStorage(storage, async () => {
    await assert.rejects(api.submitBankStatementImport(intent), /digest|changed/i)
  })
  assert.equal(bridge.calls.length, 0)
})

test('A4 allocation review requests independent approval once and replays the saved intent', async () => {
  const previousStorage = globalThis.localStorage
  const values = new Map()
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  }
  const approvalId = '99999999-9999-4999-8999-999999999999'
  const approvalCalls = []
  const commandCalls = []
  let open = []
  const api = createBarLocalBankReconciliationApi({
    async query() { throw new Error('Not used by approval fixture') },
    async getOpenIntents() { return open },
    async requestApprovalForCommand(request) {
      approvalCalls.push(request)
      return { approval_id: approvalId }
    },
    async command(envelope) {
      commandCalls.push(envelope)
      open = [{ operation_id: envelope.operation_id, command: envelope.command }]
      return { outcome: 'unknown' }
    },
    async retryOperation(operationId) {
      commandCalls.push({ operation_id: operationId, retry: true })
      open = []
      return { outcome: 'committed_local' }
    }
  }, scope)
  const proposalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const basePayload = { proposal_id: proposalId, decision: 'approved', expected_version: 1 }
  try {
    await assert.rejects(
      api.submitApproved('accounting.bank.allocation.review', basePayload, 'bank-alloc-review:fixture:approved', '9876'),
      /unresolved/
    )
    assert.equal(approvalCalls.length, 1)
    assert.equal(approvalCalls[0].pin, '9876')
    assert.equal(approvalCalls[0].command, 'accounting.bank.allocation.review')
    assert.equal(commandCalls[0].payload.approval_id, approvalId)
    const operationId = commandCalls[0].operation_id
    // Changed details under the same key refuse instead of re-approving.
    await assert.rejects(
      api.submitApproved('accounting.bank.allocation.review', { ...basePayload, decision: 'rejected' }, 'bank-alloc-review:fixture:approved', '9876'),
      /different details/
    )
    assert.equal(approvalCalls.length, 1, 'no second approval is requested for a changed replay')
    const result = await api.submitApproved('accounting.bank.allocation.review', basePayload, 'bank-alloc-review:fixture:approved', '9876')
    assert.equal(result.outcome, 'committed_local')
    assert.equal(approvalCalls.length, 1, 'saved intent replays without re-asking the approver')
    assert.deepEqual(commandCalls, [
      { command: 'accounting.bank.allocation.review', payload: { ...basePayload, approval_id: approvalId }, operation_id: operationId },
      { operation_id: operationId, retry: true }
    ])
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

test('A4 packet create freezes its payload under a stable key and packet complete uses the approval path', async () => {
  const previousStorage = globalThis.localStorage
  const values = new Map()
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  }
  const approvalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const packetId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const importId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const approvalCalls = []
  const commandCalls = []
  let open = []
  const api = createBarLocalBankReconciliationApi({
    async query() { throw new Error('Not used by packet fixture') },
    async getOpenIntents() { return open },
    async requestApprovalForCommand(request) {
      approvalCalls.push(request)
      return { approval_id: approvalId }
    },
    async command(envelope) {
      commandCalls.push(envelope)
      if (envelope.command === 'accounting.bank.reconciliation.complete') {
        open = [{ operation_id: envelope.operation_id, command: envelope.command }]
        return { outcome: 'unknown' }
      }
      open = []
      return { outcome: 'committed_local', result: { id: packetId, status: 'draft', version: 1, difference: '0.00' } }
    },
    async retryOperation(operationId) {
      commandCalls.push({ operation_id: operationId, retry: true })
      open = []
      return { outcome: 'committed_local', result: { id: packetId, status: 'completed', version: 2 } }
    }
  }, scope)
  const createPayload = {
    bank_account_id: ids.account,
    statement_import_id: importId,
    statement_balance: '1015.50',
    reconciliation_date: '2026-12-05'
  }
  try {
    const created = await api.submit('accounting.bank.reconciliation.create', createPayload, `bank-packet-create:${importId}`)
    assert.equal(created.outcome, 'committed_local')
    assert.deepEqual(commandCalls[0].payload, createPayload)
    assert.equal(commandCalls[0].command, 'accounting.bank.reconciliation.create')
    // A committed create clears its frozen intent: a deliberate second create
    // under the same key is a new operation (the server permits several
    // packets per import; the unresolved window is the frozen-replay case
    // covered by the statement-retry suite above).
    const recreated = await api.submit('accounting.bank.reconciliation.create', { ...createPayload, statement_balance: '0.00' }, `bank-packet-create:${importId}`)
    assert.equal(recreated.outcome, 'committed_local')
    assert.equal(commandCalls.length, 2)
    assert.notEqual(commandCalls[1].operation_id, commandCalls[0].operation_id)

    const completePayload = { packet_id: packetId, expected_version: 1 }
    await assert.rejects(
      api.submitApproved('accounting.bank.reconciliation.complete', completePayload, `bank-packet-complete:${packetId}`, '2468'),
      /unresolved/
    )
    assert.equal(approvalCalls.length, 1)
    assert.equal(approvalCalls[0].command, 'accounting.bank.reconciliation.complete')
    assert.equal(approvalCalls[0].pin, '2468')
    const completed = await api.submitApproved('accounting.bank.reconciliation.complete', completePayload, `bank-packet-complete:${packetId}`, '2468')
    assert.equal(completed.outcome, 'committed_local')
    assert.equal(approvalCalls.length, 1, 'saved completion intent replays without re-asking the approver')
    assert.equal(commandCalls.at(-2).payload.approval_id, approvalId)
    assert.deepEqual(commandCalls.at(-1), { operation_id: commandCalls.at(-2).operation_id, retry: true })
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
})

