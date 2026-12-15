import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createApiHarness } from './api-harness.mjs'
import { TEST_SETUP_SECRET } from './harness.mjs'

test('terminal intent record is authority-bound, idempotent per request, and refuses tender reuse', async (t) => {
  const h = await createApiHarness(t)
  const setup = await h.request('/v1/setup/owner', { body: {
    setup_secret: TEST_SETUP_SECRET, business_name: 'Terminal Intent Bar', outlet_name: 'Main Bar',
    owner_name: 'Local Owner', pin: '1234', device_name: 'Test Till'
  } })
  assert.equal(setup.status, 201, JSON.stringify(setup.body))
  const login = await h.request('/v1/sessions', { deviceToken: setup.stagedDeviceToken,
    body: { email: 'owner@example.test', password: 'test owner password 123' } })
  assert.equal(login.status, 201, JSON.stringify(login.body))
  const auth = { token: login.body.session_token, deviceId: setup.body.device_id }
  const envelope = (command, payload, operationId = randomUUID()) => ({
    contract_version: 1, operation_id: operationId, command,
    authority_id: setup.body.authority_id, authority_epoch: setup.body.authority_epoch,
    business_id: setup.body.business_id, outlet_id: setup.body.outlet_id,
    device_id: setup.body.device_id, payload
  })
  const requestId = randomUUID()
  const payload = {
    request_id: requestId, fingerprint: 'BWP|business|outlet|device|owner|tab-1|cart|card|20.00',
    amount: '20.00', currency: 'BWP', approval_ref: 'AUTH-42', tender_target: 'card',
    binding_kind: 'sale', quote_hash: 'a'.repeat(64)
  }

  const first = await h.request('/v1/commands', { ...auth, body: envelope('terminal.intent_record', payload) })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.outcome, 'committed_local')

  // Exact replay of the same operation still succeeds.
  const replayOp = randomUUID()
  const opEnv = envelope('terminal.intent_record', payload, replayOp)
  const firstWithOp = await h.request('/v1/commands', { ...auth, body: opEnv })
  assert.equal(firstWithOp.status, 200, JSON.stringify(firstWithOp.body))
  const replay = await h.request('/v1/commands', { ...auth, body: opEnv })
  assert.equal(replay.status, 200, JSON.stringify(replay.body))
  assert.equal(replay.body.outcome, 'committed_local')

  // New operation, same request + tender: idempotent existing record.
  const again = await h.request('/v1/commands', { ...auth, body: envelope('terminal.intent_record', payload) })
  assert.equal(again.status, 200, JSON.stringify(again.body))
  assert.equal(again.body.outcome, 'committed_local')

  // Same request id, different amount: refused, still exactly one row.
  const conflict = await h.request('/v1/commands', { ...auth, body: envelope('terminal.intent_record', { ...payload, amount: '25.00' }) })
  assert.equal(conflict.body.outcome, 'refused', JSON.stringify(conflict.body))
  assert.equal(conflict.body.error?.code, 'VALIDATION_FAILED')
  const rows = await h.migrator.query('SELECT count(*)::int AS n FROM bar_local.terminal_intents WHERE request_id = $1', [requestId])
  assert.equal(rows.rows[0].n, 1)

  // Let harness handles settle before Windows teardown (UV_HANDLE_CLOSING race).
  await new Promise((resolve) => setTimeout(resolve, 500))
})
