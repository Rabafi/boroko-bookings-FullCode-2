// @ts-check
import crypto from 'crypto';
import { meshState, registerPeer, removePeer } from './meshState.js';
import { generateMeshSignature } from './meshSecurity.js';

/**
 * Sends an authenticated, signed HTTP request to a peer node in the local mesh.
 * Automatically injects required legacy mesh protocol headers and computes HMAC.
 * @param {string} peerAddress
 * @param {number} peerPort
 * @param {string} method
 * @param {string} pathname
 * @param {Record<string, string> | null} [queryObj]
 * @param {unknown} [body]
 * @returns {Promise<unknown>}
 */
export async function sendSignedMeshRequest(peerAddress, peerPort, method, pathname, queryObj = null, body = null) {
  if (!meshState.lodgeMeshSecret) {
    throw new Error('[MeshClient] Local lodge mesh secret is not loaded.');
  }

  const queryStr = queryObj ? '?' + new URLSearchParams(queryObj).toString() : '';
  const fullPathAndQuery = `${pathname}${queryStr}`;
  const url = `http://${peerAddress}:${peerPort}${fullPathAndQuery}`;

  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodyString = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : '';

  // Generate signature using exactly the required format
  const signature = generateMeshSignature(
    method,
    fullPathAndQuery,
    timestamp,
    nonce,
    bodyString,
    meshState.lodgeMeshSecret
  );

  const headers = {
    // String() performs runtime coercion matching Fetch's Headers conversion for JSON-persistable cache values.
    // It does not validate persisted mesh identity fields.
    'x-boroko-mesh-node-id': String(meshState.nodeId),
    'x-boroko-mesh-lodge-id': String(meshState.lodgeId),
    'x-boroko-mesh-timestamp': timestamp,
    'x-boroko-mesh-nonce': nonce,
    'x-boroko-mesh-signature': signature,
    'Content-Type': 'application/json'
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000); // 4s network timeout

  try {
    // Keep the original explicit `body: undefined` for GET/DELETE requests.
    // Fetch treats it as no body; this type-only view accommodates the DOM
    // declaration's exact-optional shape without changing the request object.
    const requestInit = /** @type {RequestInit} */ ({
      method: method.toUpperCase(),
      headers,
      body: method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'DELETE' ? bodyString : undefined,
      signal: controller.signal
    });
    const response = await fetch(url, requestInit);

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errText}`);
    }

    return await response.json();
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
}

/**
 * Performs a P2P security handshake with a newly discovered peer.
 * Sends a signed GET /mesh/hello request, validates response, and measures clock drift.
 * @param {unknown} nodeId
 * @param {string} address
 * @param {number} httpPort
 * @param {Record<string, unknown>} [metadata]
 * @returns {Promise<{success: true, nodeId: unknown, address: string, httpPort: number, clockOffsetMs: number}>}
 */
export async function performPeerHandshake(nodeId, address, httpPort, metadata = {}) {
  try {
    const result = await sendSignedMeshRequest(address, httpPort, 'GET', '/mesh/hello');
    if (!result) {
      throw new Error('Handshake details mismatch or unauthorized');
    }
    // Read-only property view: the remote JSON remains unvalidated, and ordinary
    // inherited/primitive property-read behavior is unchanged.
    const resultFields = /** @type {Record<string, unknown>} */ (result);
    if (resultFields.nodeId === meshState.nodeId || (nodeId && resultFields.nodeId !== nodeId) || resultFields.lodgeId !== meshState.lodgeId) {
      throw new Error('Handshake details mismatch or unauthorized');
    }
    const resolvedNodeId = resultFields.nodeId;

    // Calculate clock offset to coordinate lock durations and timestamps accurately
    // The /mesh/hello producer sends ISO strings. This expected-data view does
    // not validate peer JSON; malformed values retain Date's existing behavior.
    const remoteTime = new Date(/** @type {string} */ (resultFields.serverTime)).getTime();
    const clockOffsetMs = remoteTime - Date.now();

    console.log(`[MeshClient] Handshake completed successfully with Peer ${resolvedNodeId}. Clock Offset: ${clockOffsetMs}ms`);

    // Register active peer with computed clock drift
    registerPeer(resolvedNodeId, address, httpPort, clockOffsetMs, metadata);

    // Trigger immediate P2P sync queue reconciliation
    import('./meshQueueMerge.js')
      .then((m) => m.syncMeshQueues())
      .catch((err) => console.error('[MeshClient] Failed to trigger syncMeshQueues:', err));

    return { success: true, nodeId: resolvedNodeId, address, httpPort, clockOffsetMs };
  } catch (err) {
    if (metadata.silent !== true) {
      const errorFields = /** @type {{message: unknown}} */ (err);
      console.warn(`[MeshClient] Handshake failed for peer candidate ${nodeId || 'unknown'} at ${address}:${httpPort}:`, errorFields.message);
    }
    if (nodeId) removePeer(nodeId);
    throw err;
  }
}

/**
 * Broadcasts a request to all currently connected peers in the mesh.
 * @param {string} method
 * @param {string} pathname
 * @param {Record<string, string> | null} [queryObj]
 * @param {unknown} [body]
 */
export async function broadcastToMesh(method, pathname, queryObj = null, body = null) {
  const promises = [];
  for (const [peerId, peer] of meshState.peers.entries()) {
    promises.push(
      sendSignedMeshRequest(peer.address, peer.httpPort, method, pathname, queryObj, body)
        .then((result) => ({ success: true, peerId, result }))
        .catch((err) => {
          console.warn(`[MeshClient] Broadcast to peer ${peerId} failed:`, err.message);
          return { success: false, peerId, error: err.message };
        })
    );
  }
  return Promise.all(promises);
}
