// @ts-check
// The scoped case page does not establish a verified resolution or product
// version. Project only observed terminal status and time for local review.
/** @param {string} businessId @param {any} page @param {number} [now] */
export function projectRecentCaseStatuses(businessId, page, now = Date.now()) {
  const asOf = typeof page?.as_of === 'string' ? Date.parse(page.as_of) : NaN
  if (!businessId || !Number.isFinite(now) || !Number.isFinite(asOf) || asOf > now
    || !Array.isArray(page?.rows) || page.rows.length > 25 || typeof page.has_more !== 'boolean') return null
  const seen = new Set()
  const rows = []
  let unavailable = 0
  for (const row of page.rows) {
    if (!row || row.lodge_id !== businessId || typeof row.id !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id)
      || seen.has(row.id)) return null
    seen.add(row.id)
    const status = typeof row.status === 'string' ? row.status.toLowerCase() : ''
    if (!['open', 'acknowledged', 'in_progress', 'resolved', 'closed', 'archived'].includes(status)) { unavailable++; continue }
    if (!['resolved', 'closed'].includes(status)) continue
    const updated = typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : NaN
    const created = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN
    // The cursor bounds creation time. Status can change after that cutoff.
    if (!Number.isFinite(updated) || !Number.isFinite(created) || created > updated || created > asOf || updated > now) { unavailable++; continue }
    rows.push({ status, updatedAt: new Date(updated).toISOString() })
  }
  // No title, description, message, actor or case identifier enters the draft.
  return { asOf: new Date(asOf).toISOString(), limited: page.has_more, rows, unavailable }
}
