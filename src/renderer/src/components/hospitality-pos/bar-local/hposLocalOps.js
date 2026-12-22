// @ts-check
// Common durable-operation pattern for the original Bar screens that now run
// against the local authority. One stable operation ID is saved before dispatch,
// getOpenIntents is single-flight, and an uncertain outcome replays the SAME key.
// A refusal is terminal and is never retried automatically.
import { loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** @param {any} value */
const canonical = (value) => JSON.stringify(Object.fromEntries(
  Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {})
    .sort(([a], [b]) => a.localeCompare(b))
))

/**
 * @param {any} bridge
 * @param {{scopeKey?: string, storage?: Storage|null|undefined, outletId?: string|null, deviceId?: string|null}} [options]
 */
export function createHposLocalOps(bridge, options = {}) {
  for (const name of ['query', 'command', 'getOpenIntents', 'retryOperation']) {
    if (!bridge || typeof bridge[name] !== 'function') throw new TypeError('The local Bar operation bridge is incomplete. Refresh before continuing.')
  }
  /** @type {Storage|null|undefined} */
  let storage = options.storage
  if (storage === undefined) {
    // Accessing localStorage itself can throw where storage is denied;
    // that is the no-storage case below, which refuses before dispatch.
    try { storage = globalThis.localStorage ?? null } catch { storage = null }
  }
  const scopeKey = String(options.scopeKey || 'hpos:bar-local')
  /** @type {Promise<any[]>|null} */
  let intentsFlight = null

  const getOpenIntents = () => {
    if (intentsFlight) return intentsFlight
    intentsFlight = Promise.resolve()
      .then(() => bridge.getOpenIntents())
      .then((rows) => {
        if (!Array.isArray(rows)) throw new Error('The saved local operations could not be checked. Resolve them before continuing.')
        return rows
      })
      .finally(() => { intentsFlight = null })
    return intentsFlight
  }

  /** Complete, scope-matched, watermark-stable list. */
  const list = (name, filters = {}) => loadCompleteBarList((queryName, queryFilters) => bridge.query(queryName, queryFilters), name, filters)

  /** One complete, scope-matched object query (not a paginated list). */
  const readOne = async (name, filters = {}, expectArray = true) => {
    const result = await bridge.query(name, filters)
    // Object reads accept the documented null (e.g. customer-display idle)
    // or a plain object only — an array is malformed data, never idle.
    const dataOk = expectArray ? Array.isArray(result?.data) : (result?.data === null || (typeof result?.data === 'object' && !Array.isArray(result.data)))
    if (result?.complete !== true || !dataOk
      || result.pagination?.has_more !== false
      || !result.scope?.business_id || !result.scope?.outlet_id
      || !Number.isSafeInteger(result.snapshot_watermark)
      || (Array.isArray(result.unavailable) && result.unavailable.length)) {
      throw new Error('The local Bar read is incomplete or belongs to another session. Refresh before continuing.')
    }
    return result
  }

  const keyFor = (/** @type {string} */ key) => `${scopeKey}:${key}`
  const removeIntent = (/** @type {string} */ key) => {
    // Only called after an authoritative committed/refused outcome. A
    // denied cleanup must not mask that outcome; the stale record can only
    // replay the same operation id, never mint a new one.
    try { storage?.removeItem(keyFor(key)) } catch {}
  }
  const readIntent = (/** @type {string} */ key) => {
    let raw
    try {
      raw = storage?.getItem(keyFor(key))
    } catch {
      throw new Error('A saved local operation record could not be read and was left untouched. Do not start another operation or clear it; have the local authority record reconciled first.')
    }
    if (raw === null || raw === undefined) return null
    let value
    try {
      value = JSON.parse(raw)
    } catch {
      throw new Error('A saved local operation record is damaged and was left untouched. Do not start another operation or clear it; have the local authority record reconciled first.')
    }
    if (!value || typeof value.command !== 'string' || !uuidPattern.test(String(value.operation_id || ''))
      || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) {
      throw new Error('A saved local operation record is incomplete and was left untouched. Do not start another operation or clear it; have the local authority record reconciled first.')
    }
    return { command: String(value.command), operation_id: String(value.operation_id), payload: value.payload }
  }

  /**
   * Dispatch exactly one durable local operation. Returns a result object for
   * committed/refused outcomes and throws only for an uncertain outcome or a
   * conflicting saved intent; neither case clears the saved operation.
   * @param {{key: string, command: string, payload: Record<string, any>, operationId?: string|null}} request
   */
  const submit = async ({ key, command, payload, operationId = null }) => {
    if (typeof command !== 'string' || !command.includes('.')) throw new Error('The local operation name is invalid.')
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('The local operation payload is invalid.')
    const body = canonical(payload)
    let intent = readIntent(key)
    if (intent) {
      if (intent.command !== command || canonical(intent.payload) !== body) {
        throw new Error('A different saved local operation is waiting on this till. Recover it before starting another action.')
      }
    } else {
      const id = operationId || globalThis.crypto?.randomUUID?.()
      if (!uuidPattern.test(String(id || ''))) throw new Error('A stable local operation ID could not be created. Nothing was saved.')
      intent = { command, operation_id: String(id), payload }
      try {
        storage?.setItem(keyFor(key), JSON.stringify(intent))
      } catch {
        throw new Error('The local operation could not be saved safely. Nothing was sent.')
      }
      if (!readIntent(key)) throw new Error('The local operation could not be saved safely. Nothing was sent.')
    }

    const open = await getOpenIntents()
    const own = open.find((entry) => entry && entry.operation_id === intent.operation_id)
    if (own && own.command !== command) throw new Error('The saved operation does not match its local journal. Keep the saved record and contact the owner.')
    if (!own && open.length) throw new Error(`Resolve the saved ${open[0].command || 'local'} operation before starting another action.`)

    const result = own
      ? await bridge.retryOperation(intent.operation_id)
      : await bridge.command({ command, operation_id: intent.operation_id, payload })

    if (result?.outcome === 'committed_local') {
      removeIntent(key)
      const receipt = result.result || result.receipt || null
      return { success: true, ok: true, outcome: 'committed_local', replayed: result.replayed === true, result: receipt, receipt: result.receipt || receipt }
    }
    if (result?.outcome === 'refused') {
      removeIntent(key)
      return { success: false, ok: false, outcome: 'refused', code: result.error?.code || 'LOCAL_COMMAND_REFUSED',
        error: result.error?.message || 'The local Bar refused this action.', error_object: result.error || null }
    }
    throw new Error('The local Bar did not confirm this action. Keep the saved operation and retry it; do not start a new one.')
  }

  return {
    bridge,
    getOpenIntents,
    list,
    readOne,
    readIntent,
    submit,
    scope: { outletId: options.outletId || null, deviceId: options.deviceId || null }
  }
}
