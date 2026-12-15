import assert from 'node:assert/strict';
import { test, mock } from 'node:test';

let fakeAdminDb;
function noOp() {}
function mockFile(relativePath, namedExports) {
  const url = new URL(relativePath, import.meta.url).href;
  return mock.module(url, { namedExports });
}
await mockFile('../src/main/domains/finance.js', { createInvoice: noOp });
await mockFile('../src/main/domains/profiles.js', { removeLocalCompanyProfile: noOp });
await mockFile('../src/main/domains/shared.js', {
  createAppError: noOp,
  isBackendAuthSchemaError: noOp,
  isUuid: noOp,
  normalizeEmail: noOp,
  normalizeLodgeId: (value) => value ?? null
});
await mockFile('../src/main/domains/infrastructure.js', {
  requireAdmin: () => fakeAdminDb,
  clearCache: noOp,
  refreshCache: noOp
});
await mockFile('../src/main/domains/connectivity.js', { checkOnline: noOp });
await mockFile('../src/main/domains/users.js', { resolvePwaAccessUpdate: noOp });
await mockFile('../src/main/domains/authUsers.js', { ensureSupabaseAuthStaffUserReady: noOp });
await mockFile('../src/main/domains/subscriptions.js', { isMissingEntitlementRpcError: () => false });
await mockFile('../src/main/commandCentralAuthorization.js', {
  createLoginFailureLimiter: () => ({ isBlocked: noOp, recordFailure: noOp, reset: noOp })
});
await mockFile('../src/main/domains/licenseAssignmentCompatibility.js', { inferLicenseProductId: noOp });

class FakeQuery {
  constructor(table, calls) { this.table = table; this.calls = calls; }
  select(...args) { this.calls.push([this.table, 'select', ...args]); return this; }
  eq(...args) { this.calls.push([this.table, 'eq', ...args]); return this; }
  gte(...args) { this.calls.push([this.table, 'gte', ...args]); return this; }
  lt(...args) { this.calls.push([this.table, 'lt', ...args]); return this; }
  in(...args) { this.calls.push([this.table, 'in', ...args]); return this; }
  neq(...args) { this.calls.push([this.table, 'neq', ...args]); return this; }
  order(...args) { this.calls.push([this.table, 'order', ...args]); return this; }
  limit(...args) { this.calls.push([this.table, 'limit', ...args]); return this; }
  then(resolve, reject) {
    const result = this.table === 'expenses'
      ? { data: [], error: null, count: null }
      : { data: [], error: null, count: 1 };
    return Promise.resolve(result).then(resolve, reject);
  }
}

function createFakeDb(calls) {
  return {
    from(table) { return new FakeQuery(table, calls); },
    async rpc() { return { data: null, error: null }; }
  };
}

test('getCompanyStats queries the producer ISO month boundaries', async () => {
  const { state } = await import('../src/main/state.js');
  const { getMonthWindowIso } = await import('../src/main/domains/usageSupport.js');
  const { getCompanyStats } = await import('../src/main/domains/admin.js');
  const previousOnline = state.isOnline;
  const previousAdminDb = state.adminDb;
  const RealDate = globalThis.Date;
  const fixedNow = new RealDate(2026, 11, 15, 12, 0, 0);
  class FixedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixedNow.getTime()])); }
    static now() { return fixedNow.getTime(); }
  }
  const calls = [];
  fakeAdminDb = createFakeDb(calls);
  state.isOnline = true;
  state.adminDb = fakeAdminDb;
  globalThis.Date = FixedDate;
  try {
    const monthWindow = getMonthWindowIso();
    const result = await getCompanyStats('synthetic-lodge');
    assert.equal(result.monthly_created_bookings, 1);
    const monthFilters = calls
      .filter(([table, method, column, value]) => table === 'bookings' && column === 'created_at' && (value === monthWindow.start || value === monthWindow.end))
      .map(([, method, , value]) => [method, value]);
    assert.deepEqual(monthFilters, [['gte', monthWindow.start], ['lt', monthWindow.end]]);
  } finally {
    globalThis.Date = RealDate;
    state.isOnline = previousOnline;
    state.adminDb = previousAdminDb;
  }
});