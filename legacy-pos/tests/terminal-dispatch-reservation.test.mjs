// §1.2-1.4 Legacy mirror: qualified Legacy dispatches claim their request
// in the Main journal (fsync) before the bridge call, so concurrent sends
// reach the provider exactly once and failed storage never charges.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendPaymentTerminalTotal } from '../src/main/hardware/posHardwareAdapter.js';
import { setTerminalDispatchJournalPath } from '../src/main/hardware/terminalDispatchJournal.js';

const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
};

function qualifiedData(overrides = {}) {
  const id = randomUUID();
  return {
    amount: 20,
    currency: 'BWP',
    request_id: id,
    checkout_id: id,
    planned_operation_id: id,
    operator_id: randomUUID(),
    outlet_id: randomUUID(),
    metadata: { cashier_id: randomUUID(), outlet_id: randomUUID(), service_mode: 'counter' },
    ...overrides
  };
}

test('Legacy qualified concurrent sends dispatch the provider exactly once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-legacy-terminal-reservation-'));
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    setTerminalDispatchJournalPath(null);
    rmSync(dir, { recursive: true, force: true });
  });
  setTerminalDispatchJournalPath(join(dir, 'journal.jsonl'));
  let dispatches = 0;
  globalThis.fetch = async (url, init) => {
    dispatches += 1;
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      approved: true, auth_code: 'L-1', amount: 20, currency: 'BWP', request_id: body.request_id
    }));
  };
  const data = qualifiedData();
  const results = await Promise.all([
    sendPaymentTerminalTotal(settings, data),
    sendPaymentTerminalTotal(settings, { ...data })
  ]);
  assert.equal(dispatches, 1);
  assert.ok(results.some((r) => r.success === true && r.approval_code === 'L-1'));
  assert.ok(results.some((r) => r.duplicate_suppressed === true));
});

test('Legacy failed journal storage refuses dispatch (terminal NOT charged)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tsa-legacy-terminal-blocked-'));
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x');
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    setTerminalDispatchJournalPath(null);
    rmSync(dir, { recursive: true, force: true });
  });
  setTerminalDispatchJournalPath(join(blocker, 'journal.jsonl'));
  let dispatches = 0;
  globalThis.fetch = async () => {
    dispatches += 1;
    return new Response(JSON.stringify({ approved: true }));
  };
  const result = await sendPaymentTerminalTotal(settings, qualifiedData());
  assert.equal(dispatches, 0);
  assert.equal(result.not_charged_journal, true);
  assert.match(result.error, /NOT charged/);
});
