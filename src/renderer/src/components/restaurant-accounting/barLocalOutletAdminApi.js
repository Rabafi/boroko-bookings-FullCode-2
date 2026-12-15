// @ts-check

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const OUTLET_TYPES = ['restaurant', 'bar', 'beverage', 'pool', 'spa', 'mini_mart', 'gift_shop', 'room_service', 'accommodation', 'food', 'other']

/** IPC keeps bridge payloads unknown; command and query values are not validated by these types.
 * @typedef {{query: (name: string, filters?: unknown) => Promise<unknown>, command: (request: unknown) => Promise<unknown>, getOpenIntents: () => Promise<unknown>, retryOperation: (operationId: string) => Promise<unknown>}} BarLocalOutletAdminBridge
 */
/** @typedef {{businessId: string, outletId: string, staffId: string}} BarLocalOutletAdminScopeInput */
/** Client and adapter guards check the envelope metadata; data and row contents remain untrusted.
 * @typedef {Record<string, unknown> & {complete: true, unavailable: unknown[], snapshot_watermark: number, scope: Record<string, unknown> & {business_id: string, outlet_id: string, actor_staff_id: string}, data: unknown, pagination: {has_more: boolean, next_cursor: string|null|undefined}}} BarLocalOutletAdminQueryExpectedView
 */
/** @typedef {{operation_id?: unknown, command?: unknown}} BarLocalOutletAdminOpenIntentExpectedView */
/** JSON-parsed retry data is not validated; this view only types fields already read.
 * @typedef {{command?: unknown, payload?: unknown, operation_id?: unknown}} BarLocalOutletAdminSavedAttemptExpectedView
 */
/** Expected command envelope returned by the local client; nested payloads remain untrusted.
 * @typedef {{outcome?: string, error?: {message?: unknown}|null, result?: Record<string, unknown>|null, receipt?: Record<string, unknown>|null}} BarLocalOutletAdminCommandExpectedView
 */
/** @typedef {Record<string, unknown> & {name: string, code: string, type: string, cash_model: string, active: boolean, outlet_id?: string, expected_version?: number}} BarLocalOutletUpsertPayloadExpectedView */
/** @typedef {{name: string, code: string, type: string, cash_model: string, active?: boolean, id?: string, version?: number}} BarLocalOutletSaveInput */
/** @typedef {{id: unknown, name: string, code: string, type: unknown, cash_model: unknown, active: boolean, version: number, is_current: boolean}} BarLocalOutletListItemExpectedView */

/**
 * Outlet configuration adapter for the original Outlet Control page in local Bar
 * mode. The authority is business-scoped, version-checked and entitlement-gated;
 * this adapter only preserves one unresolved intent and validates scoped reads.
 * @param {BarLocalOutletAdminBridge|null|undefined} bridge
 * @param {BarLocalOutletAdminScopeInput} expectedScope
 */
export function createBarLocalOutletAdminApi(bridge, expectedScope) {
  const scope = {
    business_id: String(expectedScope?.businessId || '').trim(),
    outlet_id: String(expectedScope?.outletId || '').trim(),
    actor_staff_id: String(expectedScope?.staffId || '').trim()
  }
  if (!bridge || typeof bridge.query !== 'function' || typeof bridge.command !== 'function'
    || typeof bridge.getOpenIntents !== 'function' || typeof bridge.retryOperation !== 'function'
    || Object.values(scope).some((value) => !UUID.test(value))) {
    throw new Error('The local outlet configuration service is unavailable. Sign in again before continuing.')
  }

  /** @param {unknown} result @returns {asserts result is BarLocalOutletAdminQueryExpectedView} */
  const assertEnvelope = (result) => {
    if (!isRecord(result) || result.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
      || !Number.isSafeInteger(result.snapshot_watermark) || /** @type {number} */ (result.snapshot_watermark) < 0
      || !isRecord(result.scope) || result.scope.business_id !== scope.business_id
      || result.scope.outlet_id !== scope.outlet_id || result.scope.actor_staff_id !== scope.actor_staff_id) {
      throw new Error('The local outlet service returned incomplete data or a different session scope. No cloud data was used.')
    }
  }

  /** @param {string} operationId @param {BarLocalOutletUpsertPayloadExpectedView} payload */
  const submit = async (operationId, payload) => {
    if (!UUID.test(String(operationId || '')) || !isRecord(payload)) {
      throw new Error('A stable local operation ID and outlet details are required.')
    }
    const storage = globalThis.localStorage
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
      throw new Error('Durable local retry storage is unavailable. No outlet change was submitted.')
    }
    const key = `bar-local:outlet:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}:${operationId}`
    /** @type {BarLocalOutletAdminSavedAttemptExpectedView|null} */
    let saved = null
    try { saved = /** @type {BarLocalOutletAdminSavedAttemptExpectedView|null} */ (JSON.parse(storage.getItem(key) || 'null')) } catch {
      throw new Error('Saved outlet recovery data could not be read. Stop before retrying this operation.')
    }
    if (saved && (saved.command !== 'outlet.upsert' || JSON.stringify(saved.payload) !== JSON.stringify(payload))) {
      throw new Error('This saved outlet operation has different details. Retry the original details before starting another change.')
    }
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked. No outlet change was submitted.')
    const pending = saved && /** @type {unknown[]} */ (open).find((item) =>
      /** @type {BarLocalOutletAdminOpenIntentExpectedView} */ (item).operation_id === operationId)
    if (pending && /** @type {BarLocalOutletAdminOpenIntentExpectedView} */ (pending).command !== 'outlet.upsert') throw new Error('The saved operation is not an outlet change. Contact support before retrying.')
    if (!pending && open.length) throw new Error('Resolve the saved local operation in Manage before starting another outlet change.')
    if (!saved) {
      saved = { command: 'outlet.upsert', payload, operation_id: operationId }
      try { storage.setItem(key, JSON.stringify(saved)) } catch {
        throw new Error('The outlet change could not be saved for safe retry. Nothing was submitted.')
      }
    }
    // The expected envelope follows BarLocalClient.command/retryOperation; this view does not validate IPC results.
    const result = /** @type {BarLocalOutletAdminCommandExpectedView|null|undefined} */ (pending ? await bridge.retryOperation(operationId)
      : await bridge.command({ command: 'outlet.upsert', payload, operation_id: operationId }))
    if (result?.outcome === 'committed_local' || result?.outcome === 'refused') storage.removeItem(key)
    if (!['committed_local', 'refused'].includes(result?.outcome)) {
      throw Object.assign(new Error('The local outlet result is unresolved. Retry the same saved operation before continuing.'),
        { outcome: 'unknown', operationId })
    }
    return /** @type {BarLocalOutletAdminCommandExpectedView & {outcome: 'committed_local'|'refused'}} */ (result)
  }

  return {
    async loadAdminList() {
      const result = await bridge.query('outlets.admin_list', {})
      assertEnvelope(result)
      if (!Array.isArray(result.data) || result.pagination?.has_more !== false || result.pagination?.next_cursor !== null) {
        throw new Error('The local outlet configuration list is incomplete. Refresh before editing an outlet.')
      }
      const seen = /** @type {Set<unknown>} */ (new Set())
      /** @type {BarLocalOutletListItemExpectedView[]} */
      const outlets = result.data.map((/** @type {unknown} */ row) => {
        if (!isRecord(row) || !UUID.test(String(row.id || '')) || seen.has(row.id)
          || typeof row.name !== 'string' || !row.name.trim() || typeof row.code !== 'string' || !row.code.trim()
          || !OUTLET_TYPES.includes(String(row.type)) || !['personal_bank', 'shared_drawer'].includes(String(row.cash_model))
          || typeof row.active !== 'boolean' || !Number.isSafeInteger(row.version) || /** @type {number} */ (row.version) < 1
          || typeof row.is_current !== 'boolean') {
          throw new Error('The local outlet configuration list contains an invalid record. Refresh before editing an outlet.')
        }
        seen.add(row.id)
        // These expected-output views preserve the existing UUID/enum String coercion; it is not strict primitive-type validation.
        return { id: row.id, name: row.name, code: row.code,
          type: row.type, cash_model: row.cash_model,
          active: row.active, version: /** @type {number} */ (row.version), is_current: row.is_current }
      })
      return { outlets, watermark: result.snapshot_watermark }
    },
    /** @param {BarLocalOutletSaveInput} input @param {string} operationId */
    saveOutlet(input, operationId) {
      const name = String(input?.name || '').trim()
      const code = String(input?.code || '').trim().toLowerCase()
      const type = String(input?.type || '')
      const cashModel = String(input?.cash_model || '')
      if (!name || name.length > 120 || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(code)
        || !OUTLET_TYPES.includes(type) || !['personal_bank', 'shared_drawer'].includes(cashModel)) {
        throw new Error('Enter an outlet name, a short code, a supported type and a cash-counting model.')
      }
      /** @type {BarLocalOutletUpsertPayloadExpectedView} */
      const payload = { name, code, type, cash_model: cashModel, active: input?.active !== false }
      if (input?.id) {
        if (!UUID.test(String(input.id))) throw new Error('Refresh the outlet list before editing an outlet.')
        if (!Number.isSafeInteger(input.version) || /** @type {number} */ (input.version) < 1) throw new Error('Refresh the outlet list before editing an outlet.')
        payload.outlet_id = input.id
        payload.expected_version = /** @type {number} */ (input.version)
      }
      return submit(operationId, payload)
    }
  }
}
