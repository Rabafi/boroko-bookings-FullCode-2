import assert from 'node:assert/strict';
import test from 'node:test';
import { printVerifiedLocalBarReceipt } from '../src/main/bar-local/receiptPrinter.js';

const saleId = '6c104989-47cf-4e4e-b52e-9b40441bb9f2';
const businessId = '11111111-1111-4111-8111-111111111111';
const outletId = '22222222-2222-4222-8222-222222222222';
const deviceId = '33333333-3333-4333-8333-333333333333';
const staffId = '44444444-4444-4444-8444-444444444444';

function verifiedStatus(overrides = {}) {
  return {
    authority_mode: 'bar_local',
    configured: true,
    session_active: true,
    business_id: businessId,
    outlet_id: outletId,
    device_id: deviceId,
    staff: { staff_id: staffId, role: 'cashier' },
    ...overrides
  };
}

function verifiedEnvelope(data, overrides = {}) {
  return {
    ok: true,
    complete: true,
    data,
    scope: { business_id: businessId, outlet_id: outletId, device_id: deviceId, actor_staff_id: staffId, role: 'cashier' },
    pagination: { has_more: false, next_cursor: null },
    snapshot_watermark: 7,
    unavailable: [],
    ...overrides
  };
}

test('local receipt printer queries the authority and passes only its verified receipt to hardware', async () => {
  const calls = [];
  const receipt = {
    sale_id: saleId,
    receipt_number: 42,
    receipt_series: 'BAR',
    created_at: '2026-10-21T08:00:00Z',
    subtotal: '21.40',
    total: '21.40',
    discount: '0.00',
    tax: '2.80',
    tip: '0.00',
    tax_mode: 'exclusive',
    receipt_footer_snapshot: null,
    receipt_footer_version: null,
    lines: [{ name: 'Metsi', quantity: '2', unit_price: '10.70', line_total: '21.40', modifiers: [{ option_name: 'Large', price_delta: '2.50' }] }],
    tenders: [{ method: 'cash', amount: '21.40' }]
  };
  const profileData = {
    id: businessId,
    name: 'Fixture Bar',
    currency: 'BWP',
    profile: { company_name: 'Fixture Bar (Pty) Ltd', address: '1 Main Rd', logo_data_url: '' }
  };
  const deviceData = { version: 3, preferences: { receipt_print_mode: 'escpos' } };
  const runtime = {
    status: () => verifiedStatus(),
    async query(name, filters) {
      calls.push(['query', name, filters]);
      if (name === 'sale.get') return verifiedEnvelope(receipt);
      if (name === 'business.profile') return verifiedEnvelope(profileData);
      if (name === 'device.receipt_profile') return verifiedEnvelope(deviceData);
      throw new Error(`unexpected query ${name}`);
    }
  };
  const result = await printVerifiedLocalBarReceipt({
    runtime,
    saleId,
    async printer(request) { calls.push(['printer', request]); return { success: true }; }
  });

  assert.deepEqual(calls[0], ['query', 'sale.get', { sale_id: saleId }]);
  assert.deepEqual(calls[1], ['query', 'business.profile', {}]);
  assert.deepEqual(calls[2], ['query', 'device.receipt_profile', { outlet_id: outletId }]);
  assert.equal(calls[3][0], 'printer');
  assert.equal(calls[3][1].order.receipt_number, 'BAR-42');
  assert.equal(calls[3][1].order.pos_order_items[0].item_name, 'Metsi');
  assert.equal(calls[3][1].order.pos_order_items[0].line_total, '21.40');
  assert.deepEqual(calls[3][1].order.pos_order_items[0].modifiers, [{ name: 'Large' }]);
  assert.equal(calls[3][1].openDrawer, false);
  assert.equal(result.success, true);
  assert.equal(result.receipt.display_receipt_number, 'BAR-42');
});

test('local receipt printer refuses invalid or incomplete authority data before touching hardware', async () => {
  let printerCalls = 0;
  await assert.rejects(() => printVerifiedLocalBarReceipt({
    runtime: { status: () => verifiedStatus(), async query() { throw new Error('must not query'); } },
    saleId: 'not-a-uuid', async printer() { printerCalls += 1; }
  }), /valid local sale ID/);

  await assert.rejects(() => printVerifiedLocalBarReceipt({
    runtime: {
      status: () => verifiedStatus(),
      async query() { return { ok: true, complete: false, data: { sale_id: saleId } }; }
    },
    saleId, async printer() { printerCalls += 1; }
  }), /could not verify the saved receipt/);

  // Signed-out runtime refuses before any authority query or hardware use.
  await assert.rejects(() => printVerifiedLocalBarReceipt({
    runtime: {
      status: () => verifiedStatus({ session_active: false }),
      async query() { throw new Error('must not query'); }
    },
    saleId, async printer() { printerCalls += 1; }
  }), /Sign in to the local Bar before printing/);

  // Wrong-scope envelope (foreign outlet) refuses at the verified-read gate.
  await assert.rejects(() => printVerifiedLocalBarReceipt({
    runtime: {
      status: () => verifiedStatus(),
      async query() {
        return verifiedEnvelope({ sale_id: saleId }, {
          scope: { business_id: businessId, outlet_id: '99999999-9999-4999-8999-999999999999', device_id: deviceId, actor_staff_id: staffId, role: 'cashier' }
        });
      }
    },
    saleId, async printer() { printerCalls += 1; }
  }), /could not verify the saved receipt/);
  assert.equal(printerCalls, 0);
});

function receiptFixtureRuntime({ printMode = 'escpos', logoDataUrl = '' } = {}) {
  const receipt = {
    sale_id: saleId, receipt_number: 42, receipt_series: 'BAR', created_at: '2026-10-21T08:00:00Z',
    subtotal: '21.40', total: '21.40', discount: '0.00', tax: '2.80', tip: '0.00', tax_mode: 'exclusive',
    receipt_footer_snapshot: null, receipt_footer_version: null,
    lines: [{ name: 'Metsi', quantity: '2', unit_price: '10.70', line_total: '21.40', modifiers: [] }],
    tenders: [{ method: 'cash', amount: '21.40' }]
  };
  const profileData = {
    id: businessId, name: 'Fixture Bar', currency: 'BWP',
    profile: { company_name: 'Fixture Bar (Pty) Ltd', logo_data_url: logoDataUrl }
  };
  const deviceData = { version: 3, preferences: { receipt_print_mode: printMode } };
  return {
    status: () => verifiedStatus(),
    async query(name) {
      if (name === 'sale.get') return verifiedEnvelope(receipt);
      if (name === 'business.profile') return verifiedEnvelope(profileData);
      if (name === 'device.receipt_profile') return verifiedEnvelope(deviceData);
      throw new Error(`unexpected query ${name}`);
    }
  };
}

test('local receipt printer never kicks the drawer, including on reprint, and passes a verified logo under plain Node', async () => {
  // 1x1 PNG: exercises the lazy nativeImage path. Under plain Node there is
  // no Electron nativeImage, so the structural PNG checks must carry it and
  // the module must not crash on import/use (the earlier static-import bug).
  const logoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const runtime = receiptFixtureRuntime({ logoDataUrl });
  const printerRequests = [];
  const printer = async (request) => { printerRequests.push(request); return { success: true }; };
  await printVerifiedLocalBarReceipt({ runtime, saleId, printer });
  await printVerifiedLocalBarReceipt({ runtime, saleId, printer }); // reprint of the same verified sale
  assert.equal(printerRequests.length, 2);
  for (const request of printerRequests) {
    assert.equal(request.openDrawer, false, 'verified receipt printing must never pulse the cash drawer');
    assert.equal(request.business.logo_data_url, logoDataUrl);
    assert.equal(request.order.receipt_number, 'BAR-42');
  }
});

test('local receipt printer in Windows mode returns the verified receipt without touching hardware', async () => {
  let printerCalls = 0;
  const result = await printVerifiedLocalBarReceipt({
    runtime: receiptFixtureRuntime({ printMode: 'windows' }),
    saleId,
    async printer() { printerCalls += 1; return { success: true }; }
  });
  assert.equal(printerCalls, 0, 'Windows mode must not reach ESC/POS hardware (and cannot kick a drawer)');
  assert.equal(result.success, true);
  assert.match(result.message, /Windows printer mode/);
  assert.equal(result.receipt.display_receipt_number, 'BAR-42');
});
