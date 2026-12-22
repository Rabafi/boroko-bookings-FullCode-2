// The local authority owns template versions, occurrences and posting.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COMMAND = 'accounting.expense.recurring'

export function createRecurringExpenseApi(bridge, scope, storage) {
  if (!bridge?.query || !bridge?.command || !bridge?.getOpenIntents || !bridge?.retryOperation
    || !UUID.test(scope?.businessId || '') || !UUID.test(scope?.outletId || '') || !UUID.test(scope?.staffId || '') || !storage) {
    throw new Error('A verified local Bar session is required for recurring expenses.')
  }
  const key = `bar-local:recurring-expense:${scope.businessId}:${scope.outletId}:${scope.staffId}`
  const pending = () => {
    const raw = storage.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw)
    if (!UUID.test(saved.operation_id || '') || saved.command !== COMMAND || !saved.payload) throw new Error('Saved recurring expense recovery is unreadable. Contact support before continuing.')
    return saved
  }
  async function read(kind, filters = {}) {
    const rows = [], seen = new Set()
    let cursor = null, watermark = null
    for (let page = 0; page < 100; page++) {
      const result = await bridge.query(COMMAND, { kind, ...filters, limit: 200, ...(cursor ? { cursor } : {}) })
      if (result?.complete !== true || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length
        || result.scope?.business_id !== scope.businessId || result.scope?.outlet_id !== scope.outletId
        || result.scope?.actor_staff_id !== scope.staffId || !Number.isSafeInteger(result.snapshot_watermark)
        || typeof result.pagination?.has_more !== 'boolean' || (watermark !== null && watermark !== result.snapshot_watermark)) {
        throw new Error('The recurring expense snapshot is incomplete or belongs to another session. Refresh before continuing.')
      }
      watermark = result.snapshot_watermark
      for (const row of result.data) {
        if (typeof row?.id !== 'string' || seen.has(row.id)) throw new Error('The recurring expense list contains an invalid or duplicate row.')
        seen.add(row.id); rows.push(row)
      }
      if (!result.pagination.has_more) return { rows, watermark }
      cursor = result.pagination.next_cursor
      if (!UUID.test(cursor || '') || !result.data.length) throw new Error('The recurring expense page cursor is invalid.')
    }
    throw new Error('The recurring expense list exceeds the safe page limit.')
  }
  async function send(saved) {
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal is unavailable.')
    const same = open.find(item => item.operation_id === saved.operation_id)
    if (same && (same.command !== COMMAND || same.scope?.business_id !== scope.businessId || same.scope?.outlet_id !== scope.outletId
      || same.scope?.actor_staff_id !== scope.staffId)) throw new Error('The saved operation belongs to a different command or session. Contact support.')
    if (!same && open.length) throw new Error('Resolve the other local operation before continuing.')
    // command() checks the durable journal and payload hash if this ID already
    // exists. Electron may discard custom error codes for an absent retry ID.
    const result = same ? await bridge.retryOperation(saved.operation_id) : await bridge.command(saved)
    if (!['committed_local', 'refused'].includes(result?.outcome)) throw new Error('The result is uncertain. Retry the saved operation.')
    storage.removeItem(key)
    if (result.outcome === 'refused') throw new Error(result.error?.message || 'The local authority refused this operation.')
    return result
  }
  return {
    read, pending,
    async submit(payload) {
      if (pending()) throw new Error('Retry the saved recurring expense operation before starting another.')
      const operation_id = globalThis.crypto.randomUUID()
      const saved = { command: COMMAND, operation_id, payload }
      storage.setItem(key, JSON.stringify(saved))
      return send(saved)
    },
    async retry() {
      const saved = pending()
      if (!saved) throw new Error('No saved recurring expense operation exists.')
      return send(saved)
    }
  }
}
