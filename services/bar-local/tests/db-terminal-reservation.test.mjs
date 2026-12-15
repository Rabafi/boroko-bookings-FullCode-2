import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'
import { createModernBarLocalAdapter, createHttpTransport } from '../../../src/main/bar-local/index.js'
import { openSqliteIntentJournal } from '../../../src/main/bar-local/sqliteIntents.js'

// §1.2-1.4 trusted reservation (0267): prepared -> sent -> consumed /
// resolved_no_charge, bound to planned operation, tip, shift and the
// authority snapshot; 0233/0257 binding enforcement preserved.
test('terminal intent reservation lifecycle binds consumption to the planned operation', async (t) => {
  const h = await createApiHarness(t)
  const temp = mkdtempSync(path.join(os.tmpdir(), 'bar-terminal-reservation-'))
  let modern
  t.after(() => {
    modern?.close()
    const actual = realpathSync(temp)
    assert.ok(actual.startsWith(`${realpathSync(os.tmpdir())}${path.sep}`) && path.basename(actual).startsWith('bar-terminal-reservation-'))
    rmSync(actual, { recursive: true, force: true })
  })

  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Reservation Bar', outlet_name: 'Main',
    owner_name: 'Synthetic Owner', owner_email: 'owner@example.test',
    owner_password: 'test owner password 123', pin: '1234', device_name: 'Synthetic till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const s = { ...setup.body, device_token: setup.stagedDeviceToken }
  modern = createModernBarLocalAdapter({
    authority_config: {
      authority_mode: 'bar_local', product: 'hospitality-pos', business_id: s.business_id,
      outlet_ids: [s.outlet_id], active_outlet_id: s.outlet_id, authority_id: s.authority_id,
      authority_epoch: s.authority_epoch, commissioning_id: 'isolated-terminal-reservation', base_url: h.baseUrl
    },
    journal: openSqliteIntentJournal({ filePath: path.join(temp, 'bar.sqlite'), legacyFilePath: path.join(temp, 'bar.jsonl') }),
    device_credential: { device_id: s.device_id, device_token: s.device_token },
    transport: createHttpTransport({ base_url: h.baseUrl })
  })
  const client = modern.requireClient()
  await client.login({ email: 'owner@example.test', password: 'test owner password 123' })
  const productResult = await client.command({ command: 'catalogue.upsert', payload: {
    sku: 'RES-ITEM', name: 'Reservation test drink', category: 'Drinks', price: '25.00', tax_rate: '0.0000', track_stock: true, active: true
  } })
  assert.equal(productResult.outcome, 'committed_local')
  const productId = productResult.result.product_id
  assert.equal((await client.healthReady()).ready, true)
  assert.equal((await client.command({ command: 'stock.receive', payload: {
    product_id: productId, quantity: '20', lot_code: 'RES-LOT', expires_on: '2030-01-01', unit_cost: '8.00'
  } })).outcome, 'committed_local')
  const shiftResult = await client.command({ command: 'shift.open', payload: { opening_float: '100.00' } })
  assert.equal(shiftResult.outcome, 'committed_local')
  const shiftId = shiftResult.result.shift_id
  await h.migrator.query(
    `INSERT INTO bar_local.accounting_accounts (code, name, type) VALUES
       ('1000','Cash','asset'), ('1010','Card clearing','asset'), ('1020','Bank','asset'),
       ('1030','Mobile money clearing','asset'), ('1040','External clearing','asset'),
       ('1100','Accounts receivable','asset'), ('2100','Tax payable','liability'),
       ('2200','Voucher liability','liability'), ('2300','Tips payable','liability'),
       ('4000','Sales revenue','revenue')
     ON CONFLICT (code) DO NOTHING`
  )

  const fetchQuoteHash = async () => {
    await client.refreshCatalogueSnapshot({ force: true })
    const quote = await client.query('sales.quote', {
      shift_id: shiftId,
      items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
      tip_amount: '0.00'
    })
    const hash = quote?.data?.quote_hash
    assert.match(String(hash || ''), /^[0-9a-f]{64}$/)
    return hash
  }
  const intentState = async (requestId) => {
    const rows = await h.migrator.query(
      'SELECT state, state_version, reservation_version, approval_ref, planned_operation_id FROM bar_local.terminal_intents WHERE request_id = $1',
      [requestId])
    return rows.rows[0]
  }
  const intentCommand = async (payload, operationId = randomUUID()) => {
    try {
      const result = await client.command({ command: 'terminal.intent_record', operation_id: operationId, payload })
      return { outcome: result.outcome, message: result.error?.message || '', result: result.result }
    } catch (error) {
      return { outcome: 'refused', message: error.message || '' }
    }
  }
  const attemptSale = async ({ operationId, requestId, approvalRef = 'AUTH-RES', quoteHash, tipAmount = '0.00' }) => {
    try {
      const result = await client.command({
        command: 'sale.commit',
        operation_id: operationId,
        payload: {
          shift_id: shiftId,
          items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
          tenders: [{ method: 'card', amount: '25.00', provider_status: 'locally_asserted', reference: approvalRef }],
          tip_amount: tipAmount,
          quote_hash: quoteHash,
          terminal_request_id: requestId,
          terminal_approval_ref: approvalRef,
          terminal_currency: 'BWP',
          terminal_binding_kind: 'sale'
        }
      })
      return { outcome: result.outcome, message: result.error?.message || '', result: result.result }
    } catch (error) {
      return { outcome: 'refused', message: error.message || '' }
    }
  }

  // Reserve BEFORE dispatch: prepared with the full trusted tuple.
  const plannedOp = randomUUID()
  const checkoutId = randomUUID()
  const requestId = randomUUID()
  const quoteHash = await fetchQuoteHash()
  const base = {
    request_id: requestId, fingerprint: 'v3:reservation-test', amount: '25.00', currency: 'BWP',
    tender_target: 'card', binding_kind: 'sale', quote_hash: quoteHash,
    checkout_id: checkoutId, planned_operation_id: plannedOp, shift_id: shiftId, tip_amount: '0.00'
  }
  const reserved = await intentCommand({ ...base, phase: 'reserve' })
  assert.equal(reserved.outcome, 'committed_local', reserved.message)
  assert.equal(reserved.result?.state, 'prepared')
  let row = await intentState(requestId)
  assert.equal(row.state, 'prepared')
  assert.equal(row.reservation_version, 2)
  assert.equal(row.approval_ref, null)
  assert.equal(row.planned_operation_id, plannedOp)

  // One active attempt per checkout: a competing request is refused.
  const competing = await intentCommand({
    ...base, phase: 'reserve', request_id: randomUUID(), fingerprint: 'v3:reservation-other'
  })
  assert.equal(competing.outcome, 'refused')
  assert.match(competing.message, /already active for this checkout/)

  // CAS prepared -> sent; repeating mark_sent is idempotent.
  const sent = await intentCommand({ ...base, phase: 'mark_sent' })
  assert.equal(sent.outcome, 'committed_local', sent.message)
  assert.equal(sent.result?.state, 'sent')
  const sentAgain = await intentCommand({ ...base, phase: 'mark_sent' })
  assert.equal(sentAgain.outcome, 'committed_local')
  row = await intentState(requestId)
  assert.equal(row.state, 'sent')
  assert.equal(row.state_version, 2)

  // Record the provider approval under the reservation.
  const recorded = await intentCommand({ ...base, phase: 'record', approval_ref: 'AUTH-RES' })
  assert.equal(recorded.outcome, 'committed_local', recorded.message)
  row = await intentState(requestId)
  assert.equal(row.state, 'sent')
  assert.equal(row.approval_ref, 'AUTH-RES')

  // Helper: a second fully-sent reservation (own planned operation, so
  // each refusal payload is the first use of its operation id).
  const makeSentIntent = async (label, approvalRef, extra = {}) => {
    const reqId = randomUUID()
    const planned = randomUUID()
    const intentBase = {
      ...base, request_id: reqId, fingerprint: `v3:reservation-${label}`,
      phase: 'reserve', checkout_id: randomUUID(), planned_operation_id: planned, ...extra
    }
    assert.equal((await intentCommand(intentBase)).outcome, 'committed_local')
    assert.equal((await intentCommand({ ...intentBase, phase: 'mark_sent' })).outcome, 'committed_local')
    assert.equal((await intentCommand({ ...intentBase, phase: 'record', approval_ref: approvalRef })).outcome, 'committed_local')
    return { reqId, planned }
  }

  // Wrong provider reference: refused without consuming (0233 layer).
  const wrongRefIntent = await makeSentIntent('wrongref', 'AUTH-RES')
  const wrongRef = await attemptSale({ operationId: wrongRefIntent.planned, requestId: wrongRefIntent.reqId, approvalRef: 'WRONG', quoteHash })
  assert.equal(wrongRef.outcome, 'refused')
  assert.match(wrongRef.message, /recorded terminal approval/)
  assert.equal((await intentState(wrongRefIntent.reqId)).state, 'sent')

  // A different checkout/planned operation cannot consume the approval.
  const wrongPlanned = await attemptSale({ operationId: randomUUID(), requestId, quoteHash })
  assert.equal(wrongPlanned.outcome, 'refused')
  assert.match(wrongPlanned.message, /reserved terminal attempt/)

  // Changed tip cannot consume the approval. The attempt's quote is the
  // tip-5 quote (also stored on the intent) so the quote-stale and 0233
  // quote checks pass and only the reserved-tip binding can refuse.
  await client.refreshCatalogueSnapshot({ force: true })
  const tip5Quote = await client.query('sales.quote', {
    shift_id: shiftId,
    items: [{ product_id: productId, quantity: '1', modifiers: [], notes: null }],
    tip_amount: '5.00'
  })
  const tip5Hash = tip5Quote?.data?.quote_hash
  assert.match(String(tip5Hash || ''), /^[0-9a-f]{64}$/)
  const tipIntent = await makeSentIntent('tip', 'AUTH-TIP', { quote_hash: tip5Hash })
  const changedTip = await attemptSale({ operationId: tipIntent.planned, requestId: tipIntent.reqId, approvalRef: 'AUTH-TIP', quoteHash: tip5Hash, tipAmount: '5.00' })
  assert.equal(changedTip.outcome, 'refused')
  assert.match(changedTip.message, /reserved terminal attempt/)
  assert.equal((await intentState(tipIntent.reqId)).state, 'sent')

  // Stale quote cannot consume the approval.
  const staleIntent = await makeSentIntent('stale', 'AUTH-STALE')
  const staleQuote = await attemptSale({ operationId: staleIntent.planned, requestId: staleIntent.reqId, approvalRef: 'AUTH-STALE', quoteHash: 'b'.repeat(64) })
  assert.equal(staleQuote.outcome, 'refused')
  // The 0259 quote-stale guard refuses before the intent binding; either
  // layer refusing is the safe stale-quote outcome.
  assert.match(staleQuote.message, /recorded terminal approval|changed after the quote/)
  assert.equal((await intentState(staleIntent.reqId)).state, 'sent')

  // None of the refusals burned the main approval.
  row = await intentState(requestId)
  assert.equal(row.state, 'sent')
  assert.equal(row.approval_ref, 'AUTH-RES')

  // Correct planned operation commits exactly once and consumes.
  const committed = await attemptSale({ operationId: plannedOp, requestId, quoteHash })
  assert.equal(committed.outcome, 'committed_local', committed.message)
  const saleId = committed.result?.sale_id
  assert.ok(saleId)
  row = await intentState(requestId)
  assert.equal(row.state, 'consumed')

  // Lost sale response: replaying the same operation returns the committed
  // receipt; no second sale is created.
  const replayed = await attemptSale({ operationId: plannedOp, requestId, quoteHash })
  assert.equal(replayed.outcome, 'committed_local', replayed.message)
  assert.equal(replayed.result?.sale_id, saleId)
  const salesAfterReplay = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')
  assert.equal(salesAfterReplay.rows[0].n, 1)

  // Wrong drawer/shift: an intent reserved for another shift cannot be
  // consumed by this shift's sale.
  const wrongShiftRequest = randomUUID()
  const freshQuoteHash = await fetchQuoteHash()
  const wrongShiftBase = {
    ...base, request_id: wrongShiftRequest, fingerprint: 'v3:reservation-shift', quote_hash: freshQuoteHash,
    phase: 'reserve', checkout_id: randomUUID(), planned_operation_id: randomUUID(), shift_id: randomUUID()
  }
  assert.equal((await intentCommand(wrongShiftBase)).outcome, 'committed_local')
  assert.equal((await intentCommand({ ...wrongShiftBase, phase: 'mark_sent' })).outcome, 'committed_local')
  assert.equal((await intentCommand({ ...wrongShiftBase, phase: 'record', approval_ref: 'AUTH-SHIFT' })).outcome, 'committed_local')
  const wrongShiftAttempt = await attemptSale({
    operationId: wrongShiftBase.planned_operation_id, requestId: wrongShiftRequest,
    approvalRef: 'AUTH-SHIFT', quoteHash: freshQuoteHash
  })
  assert.equal(wrongShiftAttempt.outcome, 'refused')
  assert.match(wrongShiftAttempt.message, /reserved terminal attempt/)

  // Manager no-charge reconciliation resolves an unapproved intent, then an
  // explicit next attempt under a new request is permitted; reconciling an
  // approved intent refuses. Staff creation + approvals go through the raw
  // API envelope (the modern client's OS-protected journal is unavailable
  // in this harness for staff.create).
  const ownerLogin = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(ownerLogin.status, 201, JSON.stringify(ownerLogin.body))
  const auth = { token: ownerLogin.body.session_token, deviceId: setup.body.device_id }
  const envelope = (command, payload, operationId = randomUUID()) => ({
    contract_version: 1, operation_id: operationId, command,
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id,
    device_id: setup.body.device_id, payload
  })
  const staffCreated = await h.request('/v1/commands', { ...auth, body: envelope('staff.create', {
    display_name: 'Reservation Manager', role: 'manager', pin: '9876'
  }) })
  assert.equal(staffCreated.body?.outcome, 'committed_local', JSON.stringify(staffCreated.body))
  const reconcileAttempt = async (reqId, fingerprint) => {
    const operationId = randomUUID()
    const payload = { request_id: reqId, fingerprint }
    const approvalRes = await h.request('/v1/approvals', { ...auth, body: {
      operation: envelope('terminal.reconcile_no_charge', payload, operationId),
      capability: 'pos.cashup', pin: '9876'
    } })
    assert.equal(approvalRes.status, 201, JSON.stringify(approvalRes.body))
    const approvalId = approvalRes.body?.approval_id
    assert.ok(approvalId, JSON.stringify(approvalRes.body))
    const result = await h.request('/v1/commands', { ...auth, body: envelope(
      'terminal.reconcile_no_charge', { ...payload, approval_id: approvalId }, operationId) })
    return {
      outcome: result.body?.outcome || 'refused',
      message: result.body?.error?.message || ''
    }
  }
  const noChargeRequest = randomUUID()
  const noChargeBase = {
    ...base, request_id: noChargeRequest, fingerprint: 'v3:reservation-nocharge',
    phase: 'reserve', checkout_id: checkoutId, planned_operation_id: randomUUID()
  }
  // The consumed main intent no longer blocks this checkout.
  assert.equal((await intentCommand(noChargeBase)).outcome, 'committed_local')
  assert.equal((await intentCommand({ ...noChargeBase, phase: 'mark_sent' })).outcome, 'committed_local')
  const reconciled = await reconcileAttempt(noChargeRequest, 'v3:reservation-nocharge')
  assert.equal(reconciled.outcome, 'committed_local', reconciled.message)
  row = await intentState(noChargeRequest)
  assert.equal(row.state, 'resolved_no_charge')
  // Explicit next attempt for the same checkout is now permitted.
  const nextRequest = randomUUID()
  const nextReserved = await intentCommand({
    ...noChargeBase, phase: 'reserve', request_id: nextRequest, fingerprint: 'v3:reservation-next'
  })
  assert.equal(nextReserved.outcome, 'committed_local', nextReserved.message)
  // Reconciling the approved (wrong-shift) intent as no-charge refuses.
  const approvedReconcile = await reconcileAttempt(wrongShiftRequest, 'v3:reservation-shift')
  assert.equal(approvedReconcile.outcome, 'refused')
  assert.match(approvedReconcile.message, /already has provider approval/)

  const sales = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.sales')
  assert.equal(sales.rows[0].n, 1, 'only the correctly planned sale committed')

  await new Promise((resolve) => setTimeout(resolve, 500))
})
