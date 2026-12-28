// @ts-check

/** Read-only reconciliation. A Promise or failed read is never evidence of an
 * outstanding device save. The caller supplies a scope/generation fence.
 * @param {{pending: () => Promise<unknown>}} api
 * @param {() => boolean} isCurrent
 */
export async function readDevicePendingState(api, isCurrent) {
  try {
    const intent = await api.pending()
    if (!isCurrent()) return /** @type {const} */ ({ state: 'stale' })
    if (intent === null) return /** @type {const} */ ({ state: 'clear' })
    if (!intent || typeof intent !== 'object') return /** @type {const} */ ({ state: 'unavailable' })
    const item = /** @type {{operationId?: unknown, expectedVersion?: unknown, settings?: unknown}} */ (intent)
    if (typeof item.operationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.operationId)
      || !Number.isSafeInteger(item.expectedVersion) || Number(item.expectedVersion) < 0
      || !item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings)
      || !Object.keys(item.settings).length) return /** @type {const} */ ({ state: 'unavailable' })
    return /** @type {const} */ ({ state: 'pending', intent: item })
  } catch {
    return /** @type {const} */ ({ state: isCurrent() ? 'unavailable' : 'stale' })
  }
}
