import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { installLegacyBarLocalIpcFence, LegacyBarLocalRuntime } from '../src/main/bar-local/runtime.js';

const identity = {
  authority_id: 'a1000000-0000-4000-8000-000000000001',
  authority_epoch: 1,
  business_id: 'b1000000-0000-4000-8000-000000000001',
  outlet_id: 'c1000000-0000-4000-8000-000000000001',
  device_id: 'd1000000-0000-4000-8000-000000000001',
  owner_staff_id: 'f1000000-0000-4000-8000-000000000001',
  device_token: 'legacy-paired-device-token-value-0123456789'
};

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(Buffer.from(`secret:${value}`, 'utf8').toString('base64'), 'utf8'),
    decryptString: (value) => Buffer.from(value.toString('utf8'), 'base64').toString('utf8').replace(/^secret:/, '')
  };
}

test('Legacy fresh workspace defers cloud, remembers explicit cloud choice, and refuses pairing over saved cloud data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-choice-'));
  try {
    const runtime = new LegacyBarLocalRuntime({ userDataPath: dir, safeStorage: fakeSafeStorage() });
    assert.equal(runtime.status().workspace_choice_required, true);
    assert.equal(runtime.status().has_saved_cloud_business, false);
    assert.equal(runtime.selectCloudWorkspace().restart_required, true);
    assert.equal(runtime.status().workspace_choice_required, true, 'choice applies only to a fresh process');
    runtime.close();
    const next = new LegacyBarLocalRuntime({ userDataPath: dir, safeStorage: fakeSafeStorage() });
    assert.equal(next.status().workspace_choice_required, false);
    await assert.rejects(next.pairDevice({}), { code: 'CLOUD_WORKSPACE_ACTIVE' });
    writeFileSync(join(dir,'pos-config.json'), '{broken');
    assert.equal(next.status().has_saved_cloud_business, true);
    await assert.rejects(next.pairDevice({}), { code: 'CLOUD_TRANSITION_REQUIRED' });
    next.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Legacy local authority fences cloud IPC and direct database channels while cloud mode keeps its existing handler path', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, listener) => handlers.set(channel, listener) };
  const runtimeState = { authority_mode: 'cloud' };
  installLegacyBarLocalIpcFence(ipcMain, { status: () => runtimeState });
  let cloudCalls = 0;
  ipcMain.handle('pos:create-order', async () => { cloudCalls += 1; return { success: true }; });
  ipcMain.handle('db:query', async () => { cloudCalls += 1; return { rows: [] }; });
  ipcMain.handle('supabase:rpc', async () => { cloudCalls += 1; return { data: null }; });
  ipcMain.handle('pos:bar-local:status', async () => ({ authority_mode: runtimeState.authority_mode }));
  assert.deepEqual(await handlers.get('pos:create-order')({}), { success: true });
  runtimeState.authority_mode = 'bar_local';
  await assert.rejects(handlers.get('pos:create-order')({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' });
  await assert.rejects(handlers.get('db:query')({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' });
  await assert.rejects(handlers.get('supabase:rpc')({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' });
  assert.deepEqual(await handlers.get('pos:bar-local:status')({}), { authority_mode: 'bar_local' });
  assert.equal(cloudCalls, 1);
});

test('Legacy runtime pairs, protects profile/credential and uses local login, queries and journaled commands', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-runtime-'));
  const requests = [];
  const service = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/pairing/complete') {
      response.writeHead(201).end(JSON.stringify({
        ok: true, outcome: 'device_paired', ...identity, server_certificate_fingerprint: null
      }));
    } else if (request.url === '/v1/sessions') {
      response.writeHead(201).end(JSON.stringify({
        ok: true, session_token: 'legacy-session-token-value-1234567890', session_id: 'e1000000-0000-4000-8000-000000000001',
        authority_epoch: identity.authority_epoch, business_id: identity.business_id, outlet_id: identity.outlet_id,
        staff: { id: identity.owner_staff_id, display_name: 'Owner', role: 'owner' }
      }));
    } else if (request.url === '/v1/queries/menu.list') {
      response.writeHead(200).end(JSON.stringify({ ok: true, data: [{ id: 'product-1', name: 'Local Stout' }], complete: true }));
    } else if (request.url.startsWith('/v1/events?')) {
      response.writeHead(200).end(JSON.stringify({ ok: true, events: [], next_cursor: 0, gap_detected: false,
        scope: { business_id: identity.business_id, outlet_id: identity.outlet_id, device_id: identity.device_id } }));
    } else if (request.url === '/v1/commands') {
      response.writeHead(200).end(JSON.stringify({
        ok: true, outcome: 'committed_local', replayed: false, operation_id: body.operation_id,
        receipt: {
          operation_id: body.operation_id, outcome: 'committed_local', authority_id: identity.authority_id,
          authority_epoch: identity.authority_epoch, business_id: identity.business_id, outlet_id: identity.outlet_id,
          device_id: identity.device_id, actor_staff_id: identity.owner_staff_id, commit_sequence: 1,
          business_date: '2026-10-20', server_committed_at: '2026-10-20T10:00:00.000Z', cloud_status: 'integration_disabled'
        }, result: { sale_id: 'sale-1' }
      }));
    } else {
      response.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'No test route.' }));
    }
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  const { port } = service.address();
  const runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
  try {
    const paired = await runtime.pairDevice({
      baseUrl: `http://127.0.0.1:${port}`, pairingCode: '12345678', deviceName: 'Legacy Till 1'
    });
    assert.equal(paired.authority_mode, 'bar_local');
    assert.equal(paired.ready_for_local_session, true);
    assert.equal(Object.hasOwn(paired, 'device_token'), false);
    assert.equal(Object.hasOwn(paired, 'transport'), false);
    assert.equal(JSON.stringify(paired).includes(identity.device_token), false);
    const profileBytes = readFileSync(join(userDataPath, 'bar-local', 'authority.bin'));
    const credentialBytes = readFileSync(join(userDataPath, 'bar-local', 'device-credential.bin'));
    assert.equal(profileBytes.toString('utf8').includes(identity.authority_id), false);
    assert.equal(credentialBytes.toString('utf8').includes(identity.device_token), false);

    const login = await runtime.login(identity.owner_staff_id, '482915');
    assert.equal(login.staff.id, identity.owner_staff_id);
    assert.deepEqual(runtime.getOpenIntents(), []);
    assert.equal(Object.hasOwn(login, 'session_token'), false);
    assert.equal(runtime.status().session_active, true);
    const catalogue = await runtime.query('menu.list', { limit: 20 });
    assert.equal(catalogue.data[0].name, 'Local Stout');
    const events = await runtime.events(0, 200);
    assert.equal(events.gap_detected, false);
    assert.equal(requests.find((item) => item.url.startsWith('/v1/events?')).headers.authorization, 'Bearer legacy-session-token-value-1234567890');
    const sale = await runtime.command('sale.commit', { shift_id: '11111111-1111-4111-8111-111111111111', items: [] });
    assert.equal(sale.receipt.commit_sequence, 1);
    assert.equal(runtime.status().pending_intents, 0);
    assert.equal(requests.find((item) => item.url === '/v1/commands').body.authority_id, identity.authority_id);

    await runtime.logout();
    assert.equal(runtime.status().session_active, false);
    runtime.close();
    const recoveryPath = join(userDataPath, 'bar-local', 'provisioning.bin');
    const committedCredential = JSON.parse(fakeSafeStorage().decryptString(readFileSync(join(userDataPath, 'bar-local', 'device-credential.bin'))));
    writeFileSync(recoveryPath, fakeSafeStorage().encryptString(JSON.stringify({
      kind: 'pairing', request: { deviceToken: 'bld_unrelated_staged_credential_012345678901234567890123456789' }
    })));
    let restored = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
    assert.equal(restored.status().authority_mode, 'bar_local');
    assert.equal(restored.status().configured, true);
    assert.equal(restored.status().session_active, false);
    assert.equal(existsSync(recoveryPath), true, 'a different staged credential is preserved for recovery');
    restored.close();
    writeFileSync(recoveryPath, fakeSafeStorage().encryptString(JSON.stringify({
      kind: 'pairing', request: { deviceToken: committedCredential.device_token }
    })));
    restored = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
    assert.equal(existsSync(recoveryPath), false, 'startup clears only a stage matching the protected committed device credential');
    restored.close();
  } finally {
    runtime.close();
    await new Promise((resolve) => service.close(resolve));
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('Legacy saved pairing recovery replays the exact staged request after a lost response', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-recovery-'));
  const requests = [];
  let attempt = 0;
  const service = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    attempt += 1;
    if (attempt === 1) { response.destroy(); return; }
    response.setHeader('content-type', 'application/json');
    response.writeHead(201).end(JSON.stringify({
      ok: true, outcome: 'device_paired', ...identity, server_certificate_fingerprint: null
    }));
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  const { port } = service.address();
  let runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
  try {
    await assert.rejects(runtime.pairDevice({
      baseUrl: `http://127.0.0.1:${port}`, pairingCode: '12345678', deviceName: 'Recovery Till'
    }));
    const pending = runtime.status().provisioning_recovery;
    assert.deepEqual(pending, { pending: true, kind: 'pairing', recoverable: true });
    assert.equal(JSON.stringify(runtime.status()).includes('bld_'), false);
    runtime.close();
    runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
    assert.deepEqual(runtime.status().provisioning_recovery, pending);
    const result = await runtime.resumeProvisioning();
    assert.equal(result.authority_mode, 'bar_local');
    assert.equal(result.provisioning_recovery, null);
    assert.equal(attempt, 2);
    assert.deepEqual(requests[1], requests[0], 'retry must reuse the original provisioning proof and payload');
    assert.equal(JSON.stringify(result).includes('bld_'), false);
  } finally {
    runtime.close();
    await new Promise((resolve) => service.close(resolve));
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('Legacy pairing UI exposes resume for a saved attempt and hides the new-code form', () => {
  const app = readFileSync(new URL('../src/renderer/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /Resume saved pairing/);
  assert.match(app, /recovery\?\.pending/);
  assert.match(app, /canPair && !recovery\?\.pending/);
  assert.match(app, /resumeProvisioning\(\)/);
});

test('Legacy runtime keeps malformed committed profiles in a blocked local state', () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-runtime-'));
  try {
    const localDir = join(userDataPath, 'bar-local');
    mkdirSync(localDir, { recursive: true });
    writeFileSync(join(localDir, 'authority.bin'), fakeSafeStorage().encryptString('{bad json'));
    const runtime = new LegacyBarLocalRuntime({
      userDataPath,
      safeStorage: fakeSafeStorage()
    });
    assert.equal(runtime.status().authority_mode, 'bar_local');
    assert.equal(runtime.status().configured, false);
    assert.equal(runtime.status().blocked_reason.code, 'AUTHORITY_CONFIG_INVALID');
    runtime.close();
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('Legacy runtime fences a paired till when the intent journal cannot be read', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-runtime-'));
  try {
    const localDir = join(userDataPath, 'bar-local');
    mkdirSync(localDir, { recursive: true });
    const storage = fakeSafeStorage();
    writeFileSync(join(localDir, 'authority.bin'), storage.encryptString(JSON.stringify({
      authority_mode: 'bar_local',
      base_url: 'http://127.0.0.1:4317',
      certificate_fingerprint: null,
      authority_id: identity.authority_id,
      authority_epoch: identity.authority_epoch,
      business_id: identity.business_id,
      outlet_id: identity.outlet_id,
      device_id: identity.device_id
    })));
    writeFileSync(join(localDir, 'device-credential.bin'), storage.encryptString(JSON.stringify({
      device_id: identity.device_id,
      device_token: identity.device_token
    })));
    const journalBytes = '{"record_version":1,"record_type":"intent"}\n';
    writeFileSync(join(localDir, 'intents.jsonl'), journalBytes);

    const runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: storage });
    const status = runtime.status();
    assert.equal(status.authority_mode, 'bar_local');
    assert.equal(status.configured, true);
    assert.equal(status.ready_for_local_session, false);
    assert.equal(status.journal_available, false);
    assert.equal(status.journal_error.code, 'JOURNAL_CORRUPT');
    assert.equal(status.blocked_reason.code, 'JOURNAL_CORRUPT');
    assert.equal(status.pending_intents, null);
    assert.throws(() => runtime.getOpenIntents(), { code: 'JOURNAL_CORRUPT' });
    await assert.rejects(runtime.login(identity.owner_staff_id, '482915'), { code: 'JOURNAL_CORRUPT' });
    await assert.rejects(runtime.pairDevice({ baseUrl: 'http://127.0.0.1:4317', pairingCode: '12345678', deviceName: 'Till' }), {
      code: 'SETUP_ALREADY_COMMISSIONED'
    });
    assert.equal(readFileSync(join(localDir, 'intents.jsonl'), 'utf8'), journalBytes);
    runtime.close();
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

function writeCommittedProfile(userDataPath, { authority_epoch = 1, base_url = 'http://127.0.0.1:4317' } = {}) {
  const localDir = join(userDataPath, 'bar-local');
  mkdirSync(localDir, { recursive: true });
  const storage = fakeSafeStorage();
  writeFileSync(join(localDir, 'authority.bin'), storage.encryptString(JSON.stringify({
    authority_mode: 'bar_local',
    base_url,
    certificate_fingerprint: null,
    authority_id: identity.authority_id,
    authority_epoch,
    business_id: identity.business_id,
    outlet_id: identity.outlet_id,
    device_id: identity.device_id
  })));
  writeFileSync(join(localDir, 'device-credential.bin'), storage.encryptString(JSON.stringify({
    device_id: identity.device_id,
    device_token: identity.device_token
  })));
  return storage;
}

const FENCED_CLOUD_CHANNELS = [
  'pos:create-order', 'pos:void-order', 'pos:partial-return', 'pos:create-cashup',
  'pos:open-shift', 'pos:close-shift', 'pos:sync-retry',
  'pos:mesh-sync-now', 'pos:mesh-refresh-discovery', 'pos:mesh-connect-manual',
  'pos:auth-login', 'pos:save-config', 'pos:print-receipt', 'pos:open-cash-drawer',
  'pos:send-payment-terminal-total'
];
const LOCAL_CHANNELS = [
  'pos:bar-local:get-status', 'pos:bar-local:login', 'pos:bar-local:command',
  'pos:bar-local:query', 'pos:bar-local:print-receipt', 'pos:bar-local:refresh-readiness',
  'pos:bar-local:pair-device', 'pos:bar-local:resume-provisioning',
  'pos:bar-local:reconnect-server', 'pos:bar-local:select-cloud-workspace'
];

function installCountingFence(statusRef) {
  const handlers = new Map();
  const calls = [];
  const ipcMain = { handle: (channel, listener) => handlers.set(channel, listener) };
  installLegacyBarLocalIpcFence(ipcMain, { status: () => statusRef.current });
  for (const channel of [...FENCED_CLOUD_CHANNELS, ...LOCAL_CHANNELS]) {
    ipcMain.handle(channel, async () => { calls.push(channel); return { channel }; });
  }
  return { handlers, calls };
}

test('Legacy IPC fence refuses every cloud and mesh mutation channel once committed, while local channels stay routed', async () => {
  const committedStatuses = [
    { authority_mode: 'bar_local' },
    { authority_mode: 'cloud', workspace_choice_required: true },
    { authority_mode: 'cloud', provisioning: true }
  ];
  for (const committed of committedStatuses) {
    const statusRef = { current: committed };
    const { handlers, calls } = installCountingFence(statusRef);
    for (const channel of FENCED_CLOUD_CHANNELS) {
      await assert.rejects(handlers.get(channel)({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' }, `${channel} under ${JSON.stringify(committed)}`);
    }
    assert.deepEqual(calls, [], 'no cloud/mesh handler may run under a committed local authority');
    for (const channel of LOCAL_CHANNELS) {
      assert.deepEqual(await handlers.get(channel)({}), { channel });
    }
    assert.deepEqual(calls, LOCAL_CHANNELS);
  }
});

test('Legacy IPC fence leaves a pure-cloud till on its existing handler path', async () => {
  const statusRef = { current: { authority_mode: 'cloud', workspace_choice_required: false, provisioning: false, restart_required: false } };
  const { handlers, calls } = installCountingFence(statusRef);
  for (const channel of [...FENCED_CLOUD_CHANNELS, ...LOCAL_CHANNELS]) {
    assert.deepEqual(await handlers.get(channel)({}), { channel });
  }
  assert.equal(calls.length, FENCED_CLOUD_CHANNELS.length + LOCAL_CHANNELS.length);
});

test('Legacy IPC fence under restart_required blocks local trade channels except get-status', async () => {
  const statusRef = { current: { authority_mode: 'bar_local', restart_required: true } };
  const { handlers, calls } = installCountingFence(statusRef);
  assert.deepEqual(await handlers.get('pos:bar-local:get-status')({}), { channel: 'pos:bar-local:get-status' });
  for (const channel of LOCAL_CHANNELS.filter((name) => name !== 'pos:bar-local:get-status')) {
    await assert.rejects(handlers.get(channel)({}), { code: 'LOCAL_RESTART_REQUIRED' }, channel);
  }
  for (const channel of FENCED_CLOUD_CHANNELS) {
    await assert.rejects(handlers.get(channel)({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' }, channel);
  }
  assert.deepEqual(calls, ['pos:bar-local:get-status'], 'only the status read may run until the till restarts');
});

test('Legacy startup fence status reads committed markers from the bar-local directory, not userData root', () => {
  // Behavioral extraction: run the real hasLegacyLocalBarProfile +
  // barLocalFenceStatus bodies from index.js against a temp userData tree.
  const mainIndex = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8');
  const profileFnAt = mainIndex.indexOf('function hasLegacyLocalBarProfile() {');
  const profileFnEnd = mainIndex.indexOf("/** @param {string} url @param {string} key */", profileFnAt);
  const fenceFnAt = mainIndex.indexOf('function barLocalFenceStatus() {');
  const fenceFnEnd = mainIndex.indexOf('\nfunction registerLegacyBarLocalIpc()', fenceFnAt);
  assert.ok(profileFnAt > 0 && profileFnEnd > profileFnAt && fenceFnAt > 0 && fenceFnEnd > fenceFnAt);
  const script = [
    'let barLocalRuntime = null;',
    mainIndex.slice(profileFnAt, profileFnEnd),
    mainIndex.slice(fenceFnAt, fenceFnEnd),
    'globalThis.__fenceStatus = barLocalFenceStatus;'
  ].join('\n');

  function loadFence(userDataPath) {
    let constructions = 0;
    const context = {
      app: { getPath: () => userDataPath },
      fs: { existsSync },
      path: { join },
      // The extracted profile section registers the real hardware policy.
      // Capture the registration without touching any device in this test.
      setLegacyLocalHardwarePolicy: policy => { assert.equal(typeof policy, 'function') },
      // Present so a regression to the old userData-root marker check still
      // executes under this harness and fails on the assertions below.
      PROFILE_FILE: 'authority.bin',
      PROVISIONING_FILE: 'provisioning.bin',
      getBarLocalRuntime: () => {
        constructions += 1;
        return { status: () => ({ authority_mode: 'bar_local', configured: true, restart_required: false }) };
      }
    };
    vm.runInNewContext(script, context);
    return { fenceStatus: context.__fenceStatus, constructions: () => constructions };
  }

  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-fence-status-'));
  try {
    const localDir = join(userDataPath, 'bar-local');
    mkdirSync(localDir, { recursive: true });
    // Pure-cloud till: fast path answers cloud without constructing the runtime.
    let loaded = loadFence(userDataPath);
    assert.deepEqual(JSON.parse(JSON.stringify(loaded.fenceStatus())), {
      authority_mode: 'cloud', workspace_choice_required: false, provisioning: false, restart_required: false
    });
    assert.equal(loaded.constructions(), 0);
    // Any committed marker under bar-local/ must defer to the real runtime
    // status (bar_local), never the cloud fast path.
    for (const marker of ['authority.bin', 'authority.json', 'device-credential.bin', 'provisioning.bin']) {
      for (const name of ['authority.bin', 'authority.json', 'device-credential.bin', 'provisioning.bin']) {
        rmSync(join(localDir, name), { force: true });
      }
      writeFileSync(join(localDir, marker), 'marker');
      loaded = loadFence(userDataPath);
      assert.equal(loaded.fenceStatus().authority_mode, 'bar_local', `${marker} commits this till to local authority`);
      assert.equal(loaded.constructions(), 1, `${marker} must construct the runtime instead of the cloud fast path`);
    }
    // A marker at the userData root is NOT a local commitment (regression:
    // the fence previously looked there and missed bar-local/).
    for (const name of ['authority.bin', 'authority.json', 'device-credential.bin', 'provisioning.bin']) {
      rmSync(join(localDir, name), { force: true });
    }
    writeFileSync(join(userDataPath, 'authority.bin'), 'marker');
    loaded = loadFence(userDataPath);
    assert.equal(loaded.fenceStatus().authority_mode, 'cloud');
    assert.equal(loaded.constructions(), 0);
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('Legacy reconnect verifies the replacement, bumps the epoch, clears the session and requires restart', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-reconnect-'));
  let replacementMode = false;
  const service = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/replacement/challenge') {
      const { port } = service.address();
      const payload = {
        client_nonce: body.client_nonce,
        device_id: body.device_id,
        authority_id: identity.authority_id,
        business_id: identity.business_id,
        outlet_id: identity.outlet_id,
        server_address: '127.0.0.1',
        server_port: port,
        server_fingerprint: null
      };
      const signature = createHmac('sha256', createHash('sha256').update(identity.device_token).digest())
        .update(JSON.stringify(payload)).digest('hex');
      response.writeHead(200).end(JSON.stringify({ proof: payload, signature }));
    } else if (request.url === '/v1/sessions') {
      response.writeHead(201).end(JSON.stringify({
        ok: true,
        session_token: 'legacy-session-token-value-1234567890',
        session_id: 'e1000000-0000-4000-8000-000000000001',
        authority_epoch: replacementMode ? 2 : 1,
        business_id: identity.business_id,
        outlet_id: identity.outlet_id,
        staff: { staff_id: identity.owner_staff_id, role: 'owner' },
        device: { device_id: identity.device_id }
      }));
    } else if (request.url === '/v1/admin/replacement') {
      response.writeHead(200).end(JSON.stringify({
        ok: true,
        replacement: {
          authority_id: identity.authority_id,
          business_id: identity.business_id,
          authority_epoch: 2,
          promoted_epoch: 2,
          fenced: false,
          in_recovery: false
        }
      }));
    } else if (request.url === '/v1/sessions/revoke') {
      response.writeHead(200).end(JSON.stringify({ ok: true }));
    } else {
      response.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'No test route.' }));
    }
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  const { port } = service.address();
  const storage = writeCommittedProfile(userDataPath, { base_url: `http://127.0.0.1:${port}` });
  let runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: storage });
  let next = null;
  try {
    assert.equal(runtime.status().configured, true);
    assert.equal(runtime.status().authority_epoch, 1);
    assert.throws(() => runtime.selectCloudWorkspace(), { code: 'WRONG_AUTHORITY' },
      'a committed till cannot switch to the cloud workspace');
    await runtime.login(identity.owner_staff_id, '482915');
    assert.equal(runtime.status().session_active, true);

    replacementMode = true;
    const result = await runtime.reconnectServer({
      base_url: `http://127.0.0.1:${port}`,
      certificate_fingerprint: null,
      confirm: 'RECONNECT_SERVER',
      staff_id: identity.owner_staff_id,
      pin: '482915'
    });
    assert.deepEqual(result, { restart_required: true, saved_operations_preserved: true });
    const fencedStatus = runtime.status();
    assert.equal(fencedStatus.restart_required, true);
    assert.equal(fencedStatus.authority_epoch, 2, 'the protected profile now carries the promoted epoch');
    assert.equal(fencedStatus.session_active, false, 'reconnect closes the pre-replacement session');
    await assert.rejects(runtime.login(identity.owner_staff_id, '482915'), { code: 'WRONG_AUTHORITY' },
      'the closing runtime cannot sign in again until the till restarts');

    // The fence now admits only the status read in this process.
    const statusRef = { current: fencedStatus };
    const { handlers } = installCountingFence(statusRef);
    assert.equal((await handlers.get('pos:bar-local:get-status')({})).channel, 'pos:bar-local:get-status');
    await assert.rejects(handlers.get('pos:bar-local:login')({}), { code: 'LOCAL_RESTART_REQUIRED' });
    await assert.rejects(handlers.get('pos:create-order')({}), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' });
    runtime.close();

    // A fresh process clears restart_required, keeps the new epoch, and
    // starts signed out (a stale in-memory session never survives restart).
    next = new LegacyBarLocalRuntime({ userDataPath, safeStorage: storage });
    const restarted = next.status();
    assert.equal(restarted.authority_epoch, 2);
    assert.equal(restarted.restart_required, false);
    assert.equal(restarted.configured, true);
    assert.equal(restarted.session_active, false);
    assert.equal(restarted.ready_for_local_session, true);
  } finally {
    runtime.close();
    next?.close();
    await new Promise((resolve) => service.close(resolve));
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('Legacy runtime does not default to cloud when a paired credential has no committed profile', () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'legacy-bar-local-runtime-'));
  try {
    const localDir = join(userDataPath, 'bar-local');
    mkdirSync(localDir, { recursive: true });
    writeFileSync(join(localDir, 'device-credential.bin'), fakeSafeStorage().encryptString(JSON.stringify({
      device_id: identity.device_id,
      device_token: identity.device_token
    })));
    const runtime = new LegacyBarLocalRuntime({ userDataPath, safeStorage: fakeSafeStorage() });
    assert.equal(runtime.status().authority_mode, 'bar_local');
    assert.equal(runtime.status().blocked_reason.code, 'PAIRING_RECOVERY_REQUIRED');
    runtime.close();
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});
