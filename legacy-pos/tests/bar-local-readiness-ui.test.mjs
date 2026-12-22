import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { barLocalReadinessMessage } from '../../src/shared/barLocalOperatorMessages.js';

const source = readFileSync(join(import.meta.dirname, '../src/renderer/src/screens/BarLocalWorkspace.jsx'), 'utf8');
const helperSource = source.match(/const READINESS_MAX_AGE_MS = 45000;[\s\S]*?(?=\nfunction getMessage)/)?.[0];
assert.ok(helperSource, 'readiness presentation helpers should remain in the Legacy Bar workspace');
const context = { barLocalReadinessMessage };
vm.runInNewContext(`${helperSource}\nglobalThis.getReadinessState = getReadinessState; globalThis.describeReadiness = describeReadiness;`, context);

test('Legacy Bar readiness distinguishes unknown, unavailable, stale, blocked and ready results', () => {
  const now = 100000;
  assert.equal(context.getReadinessState(null, now), 'unknown');
  assert.equal(context.getReadinessState({ unavailableAt: now }, now), 'unavailable');
  assert.equal(context.getReadinessState({ checkedAt: now - 45000, ready: true }, now), 'stale');
  assert.equal(context.getReadinessState({ checkedAt: now, ready: false, blockers: ['database'] }, now), 'blocked');
  assert.equal(context.getReadinessState({ checkedAt: now, ready: true }, now), 'ready');
  assert.match(context.describeReadiness('blocked', { blockers: ['database'] }), /Trading is paused/);
  assert.match(context.describeReadiness('unavailable'), /Cannot reach the Bar server/);
  assert.match(context.describeReadiness('stale'), /Checking the Bar server/);
  assert.match(context.describeReadiness('unknown'), /Please wait before selling/);
});

test('Legacy Bar mutations are enabled only for a current ready result and connection claims stay scoped', () => {
  assert.match(source, /const localReady = readinessState === 'ready';/);
  assert.match(source, /current\?\.blockers \|\| \[\], unavailableAt: Date\.now\(\)/);
  assert.match(source, /Last successful authenticated check:/);
  assert.doesNotMatch(source, /internet connection|LAN connection|automatic failover|replica is healthy/i);
});

test('Legacy returns and voids refuse stale readiness before approval', () => {
  const returns = source.slice(source.indexOf('const submitReturn ='), source.indexOf('const submitSaleVoid ='));
  const voids = source.slice(source.indexOf('const submitSaleVoid ='), source.indexOf('const closeShift ='));
  for (const handler of [returns, voids]) {
    const readinessAt = handler.indexOf("getReadinessState(readiness) !== 'ready'");
    assert.ok(readinessAt >= 0);
    const approvalAt = ['requestApproval(', 'requestBarLocalApprovalExpected(', 'approveAndRunTabCommand(']
      .map((marker) => handler.indexOf(marker)).filter((index) => index >= 0);
    assert.ok(approvalAt.length > 0 && readinessAt < Math.min(...approvalAt));
  }
  assert.doesNotMatch(source, /selectedSale\.status !== 'completed'[^\n]*!readiness\?\.ready/);
});

test('Legacy return and void handlers executed with stale or unknown readiness never request approval', async () => {
  // Behavioral execution (not source ordering): run the real handler bodies
  // in a VM with recording stubs and prove the approval bridge is untouched
  // until readiness is current, then prove a ready session still approves.
  const returnHandler = source.slice(source.indexOf('const submitReturn ='), source.indexOf('const submitSaleVoid ='));
  const voidHandler = source.slice(source.indexOf('const submitSaleVoid ='), source.indexOf('const submitPostCloseReturn ='));
  assert.ok(returnHandler.length > 0 && voidHandler.length > 0, 'return/void handlers extracted');

  function loadHandlers(readinessValue) {
    const calls = { approval: [], commands: [], errors: [] };
    const lineId = '55555555-5555-4555-8555-555555555555';
    const context = {
      getReadinessState: context_getReadinessState,
      readiness: readinessValue,
      selectedSale: {
        sale_id: '44444444-4444-4444-8444-444444444444', receipt_number: 7, status: 'completed',
        lines: [{ sale_line_id: lineId, name: 'Stout', remaining_quantity: '2' }]
      },
      canReturnBarSaleLines: () => true,
      canVoidRemainingBarSale: () => true,
      barReturnQuantityWithinRemaining: () => true,
      QUANTITY_SIX: /^\d+(?:\.\d{1,6})?$/,
      returnDraft: { lineQuantities: { [lineId]: '1' }, reason: 'Wrong item', disposition: 'restock' },
      returnApprovalPin: '482915',
      busy: false,
      pending: null,
      setError: (message) => calls.errors.push(message),
      setNotice: () => {},
      setBusy: () => {},
      setReturnApprovalPin: () => {},
      setReturnDraft: () => {},
      setPanelVersion: () => {},
      requestBarLocalApprovalExpected: async (command) => {
        calls.approval.push(command);
        return { approval_id: '66666666-6666-4666-8666-666666666666' };
      },
      runCommand: async (command) => { calls.commands.push(command); },
      crypto: { randomUUID: () => '77777777-7777-4777-8777-777777777777' },
      window: { confirm: () => true }
    };
    vm.runInNewContext(
      `${returnHandler}\n${voidHandler}\nglobalThis.submitReturn = submitReturn; globalThis.submitSaleVoid = submitSaleVoid;`,
      context
    );
    return { handlers: context, calls };
  }

  const context_getReadinessState = context.getReadinessState;
  assert.equal(typeof context_getReadinessState, 'function');

  for (const stale of [
    null,
    { checkedAt: Date.now() - 45000, ready: true, blockers: [], unavailableAt: null },
    { checkedAt: Date.now(), ready: false, blockers: ['database'], unavailableAt: null }
  ]) {
    const { handlers, calls } = loadHandlers(stale);
    await handlers.submitReturn({ preventDefault() {} });
    await handlers.submitSaleVoid();
    assert.deepEqual(calls.approval, [], `no approval may be requested when readiness is ${JSON.stringify(stale)}`);
    assert.deepEqual(calls.commands, []);
    assert.ok(calls.errors.some((message) => /Trading is paused/.test(message)), 'operator is told trading is paused');
  }

  const ready = loadHandlers({ checkedAt: Date.now(), ready: true, blockers: [], unavailableAt: null });
  await ready.handlers.submitReturn({ preventDefault() {} });
  await ready.handlers.submitSaleVoid();
  assert.deepEqual(ready.calls.approval, ['sale.return', 'sale.void'], 'a current ready result reaches approval exactly once per workflow');
  assert.deepEqual(ready.calls.commands, ['sale.return', 'sale.void']);
});
