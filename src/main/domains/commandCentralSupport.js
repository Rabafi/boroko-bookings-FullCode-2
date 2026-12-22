// Service-role RPC adapters. The IPC caller must enforce master and support capability.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const statuses = new Set(['active', 'open', 'acknowledged', 'in_progress', 'resolved', 'closed', 'archived'])
const validId = value => typeof value === 'string' && UUID.test(value)
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))

/** @param {any} db @param {string} lodgeId @param {any} [options] */
export async function loadCommandCentralSupportPage(db, lodgeId, options = {}) {
  const status = options.status || null
  const limit = options.limit ?? 25
  const cursor = options.cursor || null
  if (!validId(lodgeId) || (status && !statuses.has(status)) || !Number.isInteger(limit) || limit < 1 || limit > 100
    || (cursor && (!validId(cursor.id) || !validTime(cursor.asOf) || (cursor.createdAt !== null && !validTime(cursor.createdAt))))) {
    throw new Error('Invalid scoped support page request.')
  }
  const { data, error } = await db.rpc('command_central_support_page', {
    p_lodge_id: lodgeId, p_status: status, p_limit: limit, p_as_of: cursor?.asOf || null,
    p_after_created_at: cursor?.createdAt || null, p_after_id: cursor?.id || null
  })
  if (error) throw new Error(error.message || 'Support page is unavailable.')
  if (!data || !validTime(data.as_of) || !Array.isArray(data.rows) || data.rows.length > limit
    || !['total', 'open_count', 'high_count', 'filtered_total'].every(k => Number.isSafeInteger(data[k]) && data[k] >= 0)
    || data.open_count > data.total || data.high_count > data.open_count || data.filtered_total > data.total
    || !data.status_counts || Array.isArray(data.status_counts) || typeof data.status_counts !== 'object'
    || Object.values(data.status_counts).some(n => !Number.isSafeInteger(n) || n < 0)
    || Object.values(data.status_counts).reduce((a, b) => a + b, 0) !== data.total
    || typeof data.has_more !== 'boolean' || (data.has_more && !data.rows.length)
    || data.rows.some(row => !validId(row?.id) || row.lodge_id !== lodgeId || (row.created_at !== null && !validTime(row.created_at)))) {
    throw new Error('Support page response could not be verified.')
  }
  const last = data.rows[data.rows.length - 1]
  return { ...data, nextCursor: data.has_more ? { id: last.id, createdAt: last.created_at, asOf: data.as_of } : null }
}

/** @param {any} db @param {any} input @param {{id?:string,email?:string}|null} actor */
export async function transitionCommandCentralSupportCase(db, input, actor) {
  if (!validId(input?.operationId) || !validId(input?.lodgeId) || !validId(input?.ticketId)
    || !validTime(input?.expectedUpdatedAt) || !['archive', 'restore'].includes(input?.action)
    || typeof input.reason !== 'string' || input.reason.trim().length < 8 || input.reason.trim().length > 500 || !validId(actor?.id)) {
    throw new Error('A scoped case, current revision, operation and reason are required.')
  }
  const { data, error } = await db.rpc('command_central_transition_support_case', {
    p_operation_id: input.operationId, p_lodge_id: input.lodgeId, p_ticket_id: input.ticketId,
    p_expected_updated_at: input.expectedUpdatedAt, p_action: input.action, p_reason: input.reason.trim(),
    p_actor_id: actor.id, p_actor_email: actor.email || null
  })
  if (error) throw new Error(error.message || 'Case transition outcome is unknown. Retry the original operation.')
  if (data?.success === false && ['CASE_CHANGED', 'VALIDATION_FAILED', 'DUPLICATE_OPERATION'].includes(data.code)) return data
  if (data?.success !== true || data.operation_id !== input.operationId || data.id !== input.ticketId
    || data.lodge_id !== input.lodgeId || data.status !== (input.action === 'archive' ? 'archived' : 'open')
    || !validTime(data.updated_at)) throw new Error('Case transition outcome is unknown. Retry the original operation.')
  return data
}
