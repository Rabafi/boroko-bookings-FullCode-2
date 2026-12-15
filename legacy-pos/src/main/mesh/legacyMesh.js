import crypto from 'crypto';
import dgram from 'dgram';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { URL } from 'url';

const DISCOVERY_PORT = 53535;
const MULTICAST_ADDRESS = '239.255.0.1';
const REQUEST_TOLERANCE_MS = 30_000;
const PEER_STALE_MS = 75_000;
const MESH_HTTP_PORT_START = 53536;
const MESH_HTTP_PORT_END = 53545;
/** @type {Set<unknown>} */
const SHAREABLE_POS_OPERATIONS = new Set([
  'create_pos_order_v3',
  'finalize_pos_shift_cashup_v2',
  'upsert_pos_tab',
  'update_pos_tab_status',
  'transfer_pos_tab_waiter',
  'upsert_pos_table',
  'open_pos_shift_with_id',
  'create_pos_menu_item',
  'update_pos_menu_item',
  'delete_pos_menu_item',
  'set_bar_pos_pack_template',
  'update_pos_prep_ticket_status',
  'upsert_pos_modifier_groups',
  'upsert_pos_promotions',
  'upsert_pos_floor_layout'
]);

/** Queue shape produced by the Legacy offline queue; cached JSON remains expected data, not validated JSON. */
/** @typedef {{id: string, type: 'rpc', functionName: string, payload: unknown, status: 'pending'|'syncing'|'failed'|'synced'|'manual_review_required', createdAt: string, updatedAt: string, attempts: number, lastError: string|null, dependsOn: string|null, entityType: string, entityId: string|number|null|undefined}} LegacyMeshQueueItemExpectedView */
/** Existing canonical mesh envelope; received JSON remains unknown until existing checks run. */
/** @typedef {Record<string, unknown> & {_queue_id?: unknown, type?: unknown, table?: unknown, data?: unknown, id?: unknown, timestamp?: unknown, _depends_on?: unknown, _legacy_entity_type?: unknown, _legacy_entity_id?: unknown, intentId?: unknown, bodyHash?: unknown}} LegacyCanonicalMeshWireExpectedView */
/** Queue payload item fields consumed by main/index.js after mesh import. */
/** @typedef {{inventory_item_id?: unknown, menu_item_id?: unknown, item_name?: unknown, depletion_qty?: unknown, quantity?: unknown, modifiers?: unknown, item_notes?: unknown}} LegacyMeshInventoryOrderItemExpectedView */
/** Mirrors main/index.js's existing mesh import consumer shape; it is not a validation result for peer JSON. */
/** @typedef {{id?: string, _queue_id?: string, _depends_on?: string|null, _legacy_entity_type?: string|null, _legacy_entity_id?: string|null, _mesh_source_node_id?: unknown, _mesh_imported_at?: string, table?: string, timestamp?: string, data?: {payload?: {id?: string, cashup_id?: string, items?: LegacyMeshInventoryOrderItemExpectedView[], client_created_at?: string, total?: unknown, gross_total?: unknown, discount_total?: unknown, tax_rate?: unknown, tax_total?: unknown, tip_total?: unknown, [key: string]: unknown}, p_tab_id?: string, [key: string]: unknown}}} LegacyCanonicalMeshItemExpectedView */
/** Status fields consumed by main/index.js; returned status also contains the existing detail fields. */
/** @typedef {{running: boolean, peerCount: number, lastMergeAt: string|null, lastError: string}} LegacyMeshStatusExpectedView */
/** Controller arguments as supplied by main/index.js. */
/** @typedef {{cacheDir: string, getLodgeId: () => unknown, getMeshSecret: () => unknown, isCloudBusinessAdmitted: () => Promise<boolean>, readQueue: () => LegacyMeshQueueItemExpectedView[], importCanonicalItems: (items: LegacyCanonicalMeshItemExpectedView[]) => number, onStatus?: (status: LegacyMeshStatusExpectedView) => void}} LegacyMeshControllerOptions */
/** Peer identity comes from authenticated mesh JSON and remains unvalidated. */
/** @typedef {{nodeId: unknown, address: string, httpPort: number, lastSeenAt: number, manual?: boolean, discoverySource?: string, sameSubnet?: boolean}} LegacyMeshPeerExpectedView */
/** Persisted peer shape written by rememberPeer; parsed rows are not validated. */
/** @typedef {{nodeId: unknown, address: string, httpPort: number, manual?: boolean}} LegacyRememberedPeerExpectedView */
/** @typedef {{name: string, address: string, netmask: string, network: string, broadcast: string}} LegacyMeshInterface */

/** @param {unknown} body */
function computeBodyHash(body = '') {
  // JSON.stringify can yield undefined; keep the existing hash.update failure in that case.
  return crypto.createHash('sha256').update(typeof body === 'string' ? body : /** @type {string} */ (JSON.stringify(body))).digest('hex');
}

/** @param {string|undefined} method @param {string|undefined} requestPath @param {string} timestamp @param {string} nonce @param {unknown} body @param {string|null} secret */
function signRequest(method, requestPath, timestamp, nonce, body, secret) {
  const input = `${String(method).toUpperCase()}\n${requestPath}\n${timestamp}\n${nonce}\n${computeBodyHash(body)}`;
  // Null is intentionally passed through at the existing pre-start failure path, where createHmac throws.
  return crypto.createHmac('sha256', /** @type {string} */ (secret)).update(input).digest('hex');
}

/** @param {unknown} value @returns {boolean} */
function hasMachineBoundSecret(value) {
  if (Array.isArray(value)) return value.some(hasMachineBoundSecret);
  if (!value || typeof value !== 'object') return false;
  if ((/** @type {Record<string, unknown>} */ (value))._secure_queue_secret === true) return true;
  return Object.values(value).some(hasMachineBoundSecret);
}

/** @param {Partial<LegacyMeshQueueItemExpectedView>} [item] @returns {boolean} */
function isShareableLegacyItem(item = {}) {
  return ['pending', 'failed', 'syncing'].includes(String(item.status || 'pending')) &&
    SHAREABLE_POS_OPERATIONS.has(item.functionName) &&
    !hasMachineBoundSecret(item.payload);
}

/** @param {Partial<LegacyMeshQueueItemExpectedView>} [item] @returns {LegacyCanonicalMeshWireExpectedView} */
function canonicalizeLegacyItem(item = {}) {
  return {
    _queue_id: item.id,
    type: 'rpc',
    table: item.functionName,
    data: item.payload,
    id: item.entityId || null,
    timestamp: item.createdAt,
    _depends_on: item.dependsOn || null,
    _legacy_entity_type: item.entityType || null,
    _legacy_entity_id: item.entityId || null
  };
}

/** @param {Partial<LegacyCanonicalMeshWireExpectedView>} [item] @returns {string} */
function canonicalIntent(item = {}) {
  // Queue producers write RPC argument objects; these views preserve the existing reads without validating them.
  return String(
    (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (item.data))?.p_idempotency_key ||
    (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (item.data))?.payload?.create_idempotency_key ||
    (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (item.data))?.payload?.return_idempotency_key ||
    (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (item.data))?.payload?.cashup_id ||
    (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (item.data))?.payload?.idempotency_key ||
    ''
  ).trim();
}

/** @param {unknown} item @param {string|null} lodgeId @returns {boolean} */
function validateCanonicalPosItem(item, lodgeId) {
  // Keep the existing validation sequence and its permissive truthy queue-id semantics.
  if (!item || /** @type {LegacyCanonicalMeshWireExpectedView} */ (item).type !== 'rpc'
    || !/** @type {LegacyCanonicalMeshWireExpectedView} */ (item)._queue_id
    || !SHAREABLE_POS_OPERATIONS.has(/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).table)) return false;
  if (!/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data
    || typeof /** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data !== 'object'
    || Array.isArray(/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data)) return false;
  if (hasMachineBoundSecret(/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data)) return false;
  const payloadLodgeId = (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data)).payload?.lodge_id
    || (/** @type {Record<string, unknown> & {payload?: Record<string, unknown>}} */ (/** @type {LegacyCanonicalMeshWireExpectedView} */ (item).data)).p_lodge_id || null;
  if (payloadLodgeId && payloadLodgeId !== lodgeId) return false;
  return JSON.stringify(item).length <= 102400;
}

/** @param {string} cacheDir @returns {string} */
function readOrCreateNodeId(cacheDir) {
  const filePath = path.join(cacheDir, 'legacy-mesh-identity.json');
  try {
    const existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (existing?.node_id) return existing.node_id;
  } catch {}
  const nodeId = crypto.randomUUID();
  fs.writeFileSync(filePath, JSON.stringify({ node_id: nodeId, created_at: new Date().toISOString() }, null, 2), 'utf8');
  return nodeId;
}

/** @param {string} address @returns {number} */
function ipv4ToInt(address) {
  return address.split('.').reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

/** @param {number} value @returns {string} */
function intToIpv4(value) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}

/** @param {unknown} address @returns {boolean} */
function isPrivateIpv4(address) {
  const parts = String(address || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    parts[0] === 127;
}

/** @returns {LegacyMeshInterface[]} */
function getLocalInterfaces() {
  const rows = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const entry of addresses || []) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address || !entry.netmask || !isPrivateIpv4(entry.address)) continue;
      const addressInt = ipv4ToInt(entry.address);
      const maskInt = ipv4ToInt(entry.netmask);
      const networkInt = addressInt & maskInt;
      rows.push({
        name,
        address: entry.address,
        netmask: entry.netmask,
        network: intToIpv4(networkInt),
        broadcast: intToIpv4((networkInt | (~maskInt >>> 0)) >>> 0)
      });
    }
  }
  return rows;
}

/** @param {string} cacheDir @returns {LegacyRememberedPeerExpectedView[]} */
function readRememberedPeers(cacheDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cacheDir, 'legacy-mesh-peers.json'), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** @param {string} cacheDir @param {LegacyMeshPeerExpectedView} peer */
function rememberPeer(cacheDir, peer) {
  const existing = readRememberedPeers(cacheDir);
  const next = [
    {
      nodeId: peer.nodeId,
      address: peer.address,
      httpPort: peer.httpPort,
      manual: peer.manual === true,
      lastSeenAt: new Date().toISOString()
    },
    ...existing.filter((entry) =>
      entry.nodeId !== peer.nodeId &&
      `${entry.address}:${entry.httpPort}` !== `${peer.address}:${peer.httpPort}`
    )
  ].slice(0, 12);
  try {
    fs.writeFileSync(path.join(cacheDir, 'legacy-mesh-peers.json'), JSON.stringify(next, null, 2), 'utf8');
  } catch {}
}

/** @param {LegacyMeshControllerOptions} options */
export function createLegacyMeshController({
  cacheDir,
  getLodgeId,
  getMeshSecret,
  isCloudBusinessAdmitted,
  readQueue,
  importCanonicalItems,
  onStatus
}) {
  /** @type {{
   * running: boolean,
   * lodgeId: string|null,
   * secret: string|null,
   * nodeId: string,
   * httpPort: number|null,
   * server: import('node:http').Server|null,
   * socket: import('node:dgram').Socket|null,
   * peers: Map<unknown, LegacyMeshPeerExpectedView>,
   * nonces: Map<string, number>,
   * lastMergeAt: string|null,
   * lastError: string,
   * localInterfaces: LegacyMeshInterface[],
   * discoveryTargets: string[],
   * lastBeaconAt: string|null
   * }} */
  const mesh = {
    running: false,
    lodgeId: null,
    secret: null,
    nodeId: readOrCreateNodeId(cacheDir),
    httpPort: null,
    server: null,
    socket: null,
    peers: new Map(),
    nonces: new Map(),
    lastMergeAt: null,
    lastError: '',
    localInterfaces: [],
    discoveryTargets: [],
    lastBeaconAt: null
  };
  /** @type {ReturnType<typeof setInterval>|null} */
  let beaconTimer = null;
  /** @type {ReturnType<typeof setInterval>|null} */
  let syncTimer = null;
  /** @type {ReturnType<typeof setInterval>|null} */
  let ensureTimer = null;
  /** @type {ReturnType<typeof setInterval>|null} */
  let rememberedTimer = null;
  let ensureStartedInFlight = false;

  async function cloudBusinessAdmitted() {
    if (typeof isCloudBusinessAdmitted !== 'function') return false;
    try { return await isCloudBusinessAdmitted() === true; }
    catch { return false; }
  }

  function stopForAdmissionFailure() {
    if (mesh.running) stopRuntime();
    mesh.lastError = 'Legacy mesh is paused until this business is verified as eligible for cloud POS.';
    publishStatus();
  }

  const status = () => {
    const now = Date.now();
    for (const [id, peer] of mesh.peers.entries()) {
      if (now - peer.lastSeenAt > PEER_STALE_MS) mesh.peers.delete(id);
    }
    return {
      running: mesh.running,
      nodeId: mesh.nodeId,
      peerCount: mesh.peers.size,
      peers: [...mesh.peers.values()],
      lastMergeAt: mesh.lastMergeAt,
      lastError: mesh.lastError,
      httpPort: mesh.httpPort,
      localInterfaces: mesh.localInterfaces,
      discoveryTargets: mesh.discoveryTargets,
      rememberedPeerCount: readRememberedPeers(cacheDir).length,
      lastBeaconAt: mesh.lastBeaconAt,
      warnings: [
        ...(mesh.localInterfaces.length === 0 ? ['No active private lodge network was found.'] : []),
        ...(mesh.running && mesh.peers.size === 0
          ? ['No nearby Tsa Bonno devices found. Check extender client isolation, Windows Firewall, or add the other device IP manually.']
          : []),
        ...[...mesh.peers.values()]
          .filter((peer) => peer.sameSubnet === false)
          .map((peer) => `${peer.address} is on a different subnet.`)
      ]
    };
  };
  const publishStatus = () => onStatus?.(status());

  /** @param {import('node:http').IncomingMessage} req @param {string} body @returns {boolean} */
  function validateRequest(req, body) {
    const timestamp = String(req.headers['x-boroko-mesh-timestamp'] || '');
    const nonce = String(req.headers['x-boroko-mesh-nonce'] || '');
    const signature = String(req.headers['x-boroko-mesh-signature'] || '');
    const lodgeId = String(req.headers['x-boroko-mesh-lodge-id'] || '');
    if (!timestamp || !nonce || !signature || lodgeId !== mesh.lodgeId) return false;
    const requestTime = Date.parse(timestamp);
    if (!Number.isFinite(requestTime) || Math.abs(Date.now() - requestTime) > REQUEST_TOLERANCE_MS) return false;
    if (mesh.nonces.has(nonce)) return false;
    const expected = signRequest(req.method, req.url, timestamp, nonce, body, mesh.secret);
    const actualBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) return false;
    mesh.nonces.set(nonce, requestTime + REQUEST_TOLERANCE_MS);
    return true;
  }

  /** @returns {LegacyCanonicalMeshWireExpectedView[]} */
  function canonicalQueue() {
    return readQueue().filter(isShareableLegacyItem).map(canonicalizeLegacyItem);
  }

  function startServer() {
    mesh.server = http.createServer((req, res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let length = 0;
      req.on('data', (/** @type {Buffer} */ chunk) => {
        length += chunk.length;
        if (length <= 102400) chunks.push(chunk);
      });
      req.on('end', () => {
        void (async () => {
        if (length > 102400) {
          res.writeHead(413).end();
          return;
        }
        const body = Buffer.concat(chunks).toString('utf8');
        if (!validateRequest(req, body)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized mesh request' }));
          return;
        }
        // A signed peer request authenticates the device, not the business's
        // current operating classification. Recheck the authenticated cloud
        // business before exposing any queue data over the legacy mesh.
        if (!await cloudBusinessAdmitted()) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Business is not currently admitted to legacy cloud POS.' }));
          stopForAdmissionFailure();
          return;
        }
        const parsed = new URL(/** @type {string} */ (req.url), 'http://127.0.0.1');
        if (req.method === 'GET' && parsed.pathname === '/mesh/hello') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: 1, nodeId: mesh.nodeId, lodgeId: mesh.lodgeId, serverTime: new Date().toISOString() }));
          return;
        }
        if (req.method === 'GET' && parsed.pathname === '/mesh/queue/summary') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(canonicalQueue().map((item) => ({
            _queue_id: item._queue_id,
            intentId: canonicalIntent(item) || null,
            bodyHash: computeBodyHash(item)
          }))));
          return;
        }
        if (req.method === 'GET' && parsed.pathname === '/mesh/queue/items') {
          /** @type {Set<unknown>} */
          const ids = new Set(String(parsed.searchParams.get('ids') || '').split(',').filter(Boolean));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(canonicalQueue().filter((item) => ids.has(item._queue_id))));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Route not found' }));
        })().catch(() => {
          if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'application/json' });
          if (!res.writableEnded) res.end(JSON.stringify({ error: 'Business admission could not be verified.' }));
          stopForAdmissionFailure();
        });
      });
    });
    /** @param {Error & {code?: string}} error */
    const runtimeError = (error) => {
      mesh.lastError = error.message;
      publishStatus();
    };
    /** @param {number} port */
    const tryPort = (port) => {
      /** @param {Error & {code?: string}} error */
      const onError = (error) => {
        (/** @type {import('node:http').Server} */ (mesh.server)).removeListener('listening', onListening);
        if (error?.code === 'EADDRINUSE' && port < MESH_HTTP_PORT_END) {
          tryPort(port + 1);
          return;
        }
        runtimeError(error);
      };
      const onListening = () => {
        (/** @type {import('node:http').Server} */ (mesh.server)).removeListener('error', onError);
        mesh.httpPort = port;
        mesh.running = true;
        mesh.lastError = '';
        (/** @type {import('node:http').Server} */ (mesh.server)).on('error', runtimeError);
        publishStatus();
        broadcastBeacon();
      };
      (/** @type {import('node:http').Server} */ (mesh.server)).once('error', onError);
      (/** @type {import('node:http').Server} */ (mesh.server)).once('listening', onListening);
      (/** @type {import('node:http').Server} */ (mesh.server)).listen(port, '0.0.0.0');
    };
    tryPort(MESH_HTTP_PORT_START);
  }

  /** @param {Pick<LegacyMeshPeerExpectedView, 'address'|'httpPort'>} peer @param {string} requestPath @returns {Promise<unknown>} */
  async function signedRequest(peer, requestPath) {
    const timestamp = new Date().toISOString();
    const nonce = crypto.randomUUID();
    const signature = signRequest('GET', requestPath, timestamp, nonce, '', mesh.secret);
    // Manual connection can arrive before start; then the null secret makes
    // createHmac throw above. ensureStarted assigns lodgeId and secret together,
    // so any request that reaches fetch has the initialized lodge identity.
    const activeLodgeId = /** @type {string} */ (mesh.lodgeId);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(`http://${peer.address}:${peer.httpPort}${requestPath}`, {
        headers: {
          'x-boroko-mesh-node-id': mesh.nodeId,
          'x-boroko-mesh-lodge-id': activeLodgeId,
          'x-boroko-mesh-timestamp': timestamp,
          'x-boroko-mesh-nonce': nonce,
          'x-boroko-mesh-signature': signature
        },
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Mesh peer returned HTTP ${response.status}`);
      return response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  /** @param {string} address @returns {boolean} */
  function sameSubnet(address) {
    const target = ipv4ToInt(address);
    return mesh.localInterfaces.some((entry) =>
      (target & ipv4ToInt(entry.netmask)) === ipv4ToInt(entry.network)
    );
  }

  /** @param {unknown} nodeId @param {string} address @param {number} httpPort @param {{manual?: boolean, discoverySource?: string}} [metadata] */
  async function handshake(nodeId, address, httpPort, metadata = {}) {
    /** @type {LegacyMeshPeerExpectedView} */
    const peer = { nodeId, address, httpPort, lastSeenAt: Date.now() };
    /** Authenticated /mesh/hello envelope view; fields remain unknown and peer JSON is not validated. */
    const hello = /** @type {{nodeId?: unknown, lodgeId?: unknown}} */ (await signedRequest(peer, '/mesh/hello'));
    if (hello?.nodeId === mesh.nodeId || (nodeId && hello?.nodeId !== nodeId) || hello?.lodgeId !== mesh.lodgeId) {
      throw new Error('Mesh handshake identity mismatch');
    }
    peer.nodeId = hello.nodeId;
    peer.manual = metadata.manual === true;
    peer.discoverySource = metadata.discoverySource || 'broadcast';
    peer.sameSubnet = sameSubnet(address);
    mesh.peers.set(peer.nodeId, peer);
    rememberPeer(cacheDir, peer);
    publishStatus();
    await syncQueues();
    return peer;
  }

  async function broadcastBeacon() {
    if (!mesh.socket || !mesh.running || !mesh.httpPort) return;
    if (!await cloudBusinessAdmitted()) {
      stopForAdmissionFailure();
      return;
    }
    const payload = Buffer.from(JSON.stringify({
      type: 'boroko_mesh_hello',
      nodeId: mesh.nodeId,
      lodgeId: mesh.lodgeId,
      httpPort: mesh.httpPort,
      clientType: 'legacy-pos'
    }));
    for (const target of mesh.discoveryTargets) {
      (/** @type {import('node:dgram').Socket} */ (mesh.socket)).send(payload, DISCOVERY_PORT, target, () => {});
    }
    mesh.lastBeaconAt = new Date().toISOString();
  }

  function startDiscovery() {
    mesh.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    (/** @type {import('node:dgram').Socket} */ (mesh.socket)).on('message', (message, remote) => {
      try {
        const hello = JSON.parse(message.toString('utf8'));
        if (hello.type !== 'boroko_mesh_hello' || hello.nodeId === mesh.nodeId || hello.lodgeId !== mesh.lodgeId || !hello.httpPort) return;
        const existing = mesh.peers.get(hello.nodeId);
        if (existing && existing.address === remote.address && existing.httpPort === hello.httpPort) {
          existing.lastSeenAt = Date.now();
          return;
        }
        handshake(hello.nodeId, remote.address, Number(hello.httpPort), { discoverySource: 'broadcast' }).catch((error) => {
          mesh.lastError = (/** @type {Error} */ (error)).message;
          publishStatus();
        });
      } catch {}
    });
    (/** @type {import('node:dgram').Socket} */ (mesh.socket)).on('error', (error) => {
      mesh.lastError = error.message;
      publishStatus();
    });
    (/** @type {import('node:dgram').Socket} */ (mesh.socket)).bind(DISCOVERY_PORT, '0.0.0.0', () => {
      (/** @type {import('node:dgram').Socket} */ (mesh.socket)).setBroadcast(true);
      (/** @type {import('node:dgram').Socket} */ (mesh.socket)).setMulticastLoopback(true);
      (/** @type {import('node:dgram').Socket} */ (mesh.socket)).setMulticastTTL(4);
      for (const entry of mesh.localInterfaces) {
        try { (/** @type {import('node:dgram').Socket} */ (mesh.socket)).addMembership(MULTICAST_ADDRESS, entry.address); } catch {}
      }
      if (mesh.localInterfaces.length === 0) {
        try { (/** @type {import('node:dgram').Socket} */ (mesh.socket)).addMembership(MULTICAST_ADDRESS); } catch {}
      }
      broadcastBeacon();
    });
    beaconTimer = setInterval(() => { void broadcastBeacon().catch(stopForAdmissionFailure); }, 30_000);
  }

  /** @param {string} address @param {{manual?: boolean, discoverySource?: string}} [metadata] */
  async function scanAddress(address, metadata = {}) {
    if (!isPrivateIpv4(address)) throw new Error('Enter a private lodge-network IP such as 192.168.1.25.');
    const attempts = [];
    for (let port = MESH_HTTP_PORT_START; port <= MESH_HTTP_PORT_END; port += 1) {
      attempts.push(handshake(null, address, port, metadata));
    }
    try {
      return await Promise.any(attempts);
    } catch (error) {
      const messages = Array.isArray((/** @type {{errors?: unknown}} */ (error))?.errors)
        ? (/** @type {{errors: unknown[]}} */ (error)).errors.map((entry) => String((/** @type {{message?: unknown}|null} */ (entry))?.message || entry || ''))
        : [];
      if (messages.some((message) => /timestamp drift|clock/i.test(message))) {
        throw new Error(`The clock on ${address} differs too much. Correct the date and time on both computers, then try again.`);
      }
      throw new Error(`No Tsa Bonno device responded at ${address}. Check Windows Firewall and extender client isolation.`);
    }
  }

  async function probeRememberedPeers() {
    if (!mesh.running) return;
    if (!await cloudBusinessAdmitted()) {
      stopForAdmissionFailure();
      return;
    }
    await Promise.all(readRememberedPeers(cacheDir).map(async (peer) => {
      try {
        await handshake(peer.nodeId || null, peer.address, Number(peer.httpPort), {
          manual: peer.manual === true,
          discoverySource: 'remembered'
        });
      } catch {
        try {
          await scanAddress(peer.address, {
            manual: peer.manual === true,
            discoverySource: 'remembered-port-scan'
          });
        } catch {}
      }
    }));
  }

  async function syncQueues() {
    if (!mesh.running || mesh.peers.size === 0) return;
    if (!await cloudBusinessAdmitted()) {
      stopForAdmissionFailure();
      return;
    }
    const local = canonicalQueue();
    const localIds = new Set(local.map((item) => item._queue_id));
    /** @type {Set<unknown>} */
    const localIntents = new Set(local.map(canonicalIntent).filter(Boolean));
    for (const peer of mesh.peers.values()) {
      try {
        const summary = await signedRequest(peer, '/mesh/queue/summary');
        const missing = (/** @type {Array<{_queue_id?: unknown, intentId?: unknown}>} */ (Array.isArray(summary) ? summary : [])).filter((row) =>
          row?._queue_id && !localIds.has(row._queue_id) && (!row.intentId || !localIntents.has(row.intentId))
        );
        for (let index = 0; index < missing.length; index += 30) {
          const ids = missing.slice(index, index + 30).map((row) => row._queue_id);
          const remoteItems = await signedRequest(peer, `/mesh/queue/items?ids=${encodeURIComponent(ids.join(','))}`);
          const valid = /** @type {unknown[]} */ (Array.isArray(remoteItems) ? remoteItems : [])
            .filter((item) => validateCanonicalPosItem(item, mesh.lodgeId));
          if (valid.length > 0) {
            if (!await cloudBusinessAdmitted()) {
              stopForAdmissionFailure();
              return;
            }
            // Authenticated mesh rows are passed in the existing main consumer's expected shape; the guard above does not validate every leaf.
            const imported = importCanonicalItems(valid.map((item) => ({
              .../** @type {LegacyCanonicalMeshItemExpectedView} */ (item),
              _mesh_imported: true,
              _mesh_source_node_id: peer.nodeId,
              _mesh_imported_at: new Date().toISOString()
            })));
            if (imported > 0) {
              mesh.lastMergeAt = new Date().toISOString();
              for (const item of valid) {
                localIds.add((/** @type {LegacyCanonicalMeshWireExpectedView} */ (item))._queue_id);
                const intent = canonicalIntent(/** @type {LegacyCanonicalMeshWireExpectedView} */ (item));
                if (intent) localIntents.add(intent);
              }
            }
          }
        }
        peer.lastSeenAt = Date.now();
      } catch (error) {
        mesh.lastError = (/** @type {Error} */ (error)).message;
      }
    }
    publishStatus();
  }

  function stopRuntime() {
    if (beaconTimer !== null) clearInterval(beaconTimer);
    if (syncTimer !== null) clearInterval(syncTimer);
    if (rememberedTimer !== null) clearInterval(rememberedTimer);
    beaconTimer = null;
    syncTimer = null;
    rememberedTimer = null;
    try { mesh.socket?.close(); } catch {}
    try { mesh.server?.close(); } catch {}
    mesh.socket = null;
    mesh.server = null;
    mesh.httpPort = null;
    mesh.running = false;
    mesh.peers.clear();
  }

  async function ensureStarted() {
    if (ensureStartedInFlight) return;
    ensureStartedInFlight = true;
    try {
    const lodgeId = String(getLodgeId() || '').trim();
    const secret = String(getMeshSecret() || '').trim();
    if (!lodgeId || !secret) {
      if (mesh.running) stopRuntime();
      mesh.lastError = !lodgeId ? 'Waiting for lodge login' : 'Mesh disabled: missing lodge_mesh_secret';
      publishStatus();
      return;
    }
    if (!await cloudBusinessAdmitted()) {
      stopForAdmissionFailure();
      return;
    }
    if (mesh.running && mesh.lodgeId === lodgeId && mesh.secret === secret) return;
    stopRuntime();
    mesh.lodgeId = lodgeId;
    mesh.secret = secret;
    mesh.lastError = '';
    mesh.localInterfaces = getLocalInterfaces();
    mesh.discoveryTargets = [
      MULTICAST_ADDRESS,
      '255.255.255.255',
      ...new Set(mesh.localInterfaces.map((entry) => entry.broadcast))
    ];
    startServer();
    startDiscovery();
    syncTimer = setInterval(syncQueues, 15_000);
    rememberedTimer = setInterval(probeRememberedPeers, 45_000);
    setTimeout(() => probeRememberedPeers().catch(() => {}), 1000);
    } finally {
      ensureStartedInFlight = false;
    }
  }

  return {
    start() {
      void ensureStarted().catch(stopForAdmissionFailure);
      ensureTimer = setInterval(() => { void ensureStarted().catch(stopForAdmissionFailure); }, 15_000);
    },
    stop() {
      if (ensureTimer !== null) clearInterval(ensureTimer);
      ensureTimer = null;
      stopRuntime();
    },
    syncNow: syncQueues,
    refreshDiscovery: async () => {
      if (!await cloudBusinessAdmitted()) {
        stopForAdmissionFailure();
        return status();
      }
      mesh.localInterfaces = getLocalInterfaces();
      mesh.discoveryTargets = [
        MULTICAST_ADDRESS,
        '255.255.255.255',
        ...new Set(mesh.localInterfaces.map((entry) => entry.broadcast))
      ];
      await broadcastBeacon();
      await probeRememberedPeers();
      publishStatus();
      return status();
    },
    connectManual: async (/** @type {unknown} */ address) => {
      if (!await cloudBusinessAdmitted()) {
        stopForAdmissionFailure();
        return { success: false, error: 'Legacy mesh is paused until this business is verified as eligible for cloud POS.', status: status() };
      }
      const peer = await scanAddress(String(address || '').trim(), {
        manual: true,
        discoverySource: 'manual'
      });
      publishStatus();
      return { success: true, peer, status: status() };
    },
    getStatus: status
  };
}
