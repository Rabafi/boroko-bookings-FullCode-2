// Reuse the original local display adapters from Modern while translating the
// Legacy preload's fixed positional bridge to their explicit operation shape.
import { createLocalHposDisplaysApi } from '../../../../../src/renderer/src/components/hospitality-pos/bar-local/hposDisplaysApi.js'
import { createLocalHposKitchenApi } from '../../../../../src/renderer/src/components/hospitality-pos/bar-local/hposKitchenApi.js'

/** @param {any} legacyBridge */
function modernLocalBridge(legacyBridge) {
  return {
    query: (name, filters) => legacyBridge.query(name, filters),
    getOpenIntents: () => legacyBridge.getOpenIntents(),
    retryOperation: (operationId) => legacyBridge.retry(operationId),
    command: ({ command, operation_id, payload, expected_versions, dependencies }) => legacyBridge.command(command, payload, {
      operationId: operation_id,
      expectedVersions: expected_versions || {},
      dependencies: dependencies || []
    })
  }
}

/** @param {any} legacyBridge @param {{outlet_id?: string|null, device_id?: string|null}} authority */
export function createLegacyLocalDisplayApis(legacyBridge, authority) {
  const bridge = modernLocalBridge(legacyBridge)
  const scope = { outletId: authority?.outlet_id || null, deviceId: authority?.device_id || null }
  return {
    displays: createLocalHposDisplaysApi(bridge, scope),
    kitchen: createLocalHposKitchenApi(bridge, scope)
  }
}
