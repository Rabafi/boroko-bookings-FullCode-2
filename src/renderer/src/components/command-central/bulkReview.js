// @ts-check
/**
 * Freeze exact loaded target identities and revisions for local review.
 * Execution requires an authority with durable per-target receipts.
 * @param {{rows:Record<string,any>[],ids:string[],entityType:string,action:string,value:string,operatorId:string}} input
 */
export function buildBulkReview({ rows, ids, entityType, action, value, operatorId }) {
  if (!operatorId || !['lead', 'ticket'].includes(entityType) || !['status', 'delete', 'notify'].includes(action) || !ids.length) {
    return { ok: false, error: 'Choose an operator, action and explicit targets before review.' }
  }
  if (new Set(ids).size !== ids.length) return { ok: false, error: 'Duplicate targets must be removed before review.' }
  const byId = new Map(rows.map(row => [String(row?.id || ''), row]))
  const targets = []
  for (const id of [...ids].sort()) {
    const row = byId.get(id)
    const revision = String(row?.updated_at || '').trim()
    if (!row || !id || !revision) return { ok: false, error: `Target ${id || '(unknown)'} has no current revision. Refresh before reviewing.` }
    targets.push(Object.freeze({ id, revision, lodgeId: String(row.lodge_id || '') || null }))
  }
  if ((action === 'status' || action === 'notify') && !value.trim()) return { ok: false, error: 'Provide the action details before review.' }
  return { ok: true, review: Object.freeze({ operatorId, entityType, action, value: value.trim(), targets: Object.freeze(targets) }) }
}
