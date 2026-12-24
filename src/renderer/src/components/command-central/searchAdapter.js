// @ts-check
/**
 * Typed adapter for app_global_search rows (CC05).
 *
 * Actual SQL shape (20260614160000): every row is
 * {type, id, title, subtitle, icon} only. Per type: lodge id is the
 * lodge/company id; licence/ticket/lead/device rows carry no structured
 * lodge/company id and no product id. This adapter therefore resolves:
 * - companyId only when the row itself carries it (lodge id, or an explicit
 *   lodge_id/company_id field when a future row shape provides one),
 * - productId only from an explicit product_id/product field,
 * - entityType/entityId from the row type and its immutable id.
 * It never guesses an ID from a display title or subtitle.
 */

const TYPE_MAP = Object.freeze({
  lodge: { entityType: 'company', recordType: 'company', area: 'companies', view: 'list', section: 'companies', label: 'Companies' },
  company: { entityType: 'company', recordType: 'company', area: 'companies', view: 'list', section: 'companies', label: 'Companies' },
  license: { entityType: 'license', recordType: 'license', area: 'licensing', view: 'workbench', section: 'licensing', label: 'Licences' },
  licence: { entityType: 'license', recordType: 'license', area: 'licensing', view: 'workbench', section: 'licensing', label: 'Licences' },
  ticket: { entityType: 'ticket', recordType: 'ticket', area: 'client-desk', view: 'support', section: 'tickets', label: 'Tickets' },
  lead: { entityType: 'lead', recordType: 'lead', area: 'client-desk', view: 'leads', section: 'leads', label: 'Prospects' },
  device: { entityType: 'device', recordType: 'device', area: 'platform', view: 'fleet', section: 'fleet', label: 'Devices' },
  invoice: { entityType: 'invoice', recordType: 'invoice', area: 'finance', view: 'office', section: 'finance', label: 'Invoices' },
  commercial_invoice: { entityType: 'invoice', recordType: 'invoice', area: 'finance', view: 'office', section: 'finance', label: 'Invoices' },
  booking_invoice: { entityType: 'invoice', recordType: 'invoice', area: 'finance', view: 'office', section: 'finance', label: 'Booking invoices' },
  booking: { entityType: 'booking', recordType: 'booking', area: 'finance', view: 'office', section: 'finance', label: 'Bookings' }
})

/** @param {unknown} value */
function nonEmptyString(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text ? text : null
}

/**
 * @param {unknown} rows raw `results` array from app_global_search
 * @param {string} [query] submitted query, used only to rank exact ID matches first
 */
export function adaptSearchResults(rows, query = '') {
  const q = String(query || '').trim()
  if (!Array.isArray(rows)) return { results: [], dropped: 0 }
  let dropped = 0
  const mapped = rows.map((row, index) => {
    if (!row || typeof row !== 'object') { dropped += 1; return null }
    const r = /** @type {Record<string, unknown>} */ (row)
    const rawType = nonEmptyString(r.type || r.entity_type || r.entityType)?.toLowerCase() || ''
    const entityId = nonEmptyString(r.id || r.entity_id || r.entityId)
    if (!entityId || !rawType) { dropped += 1; return null }
    // Unknown and inherited object keys cannot identify a routable record.
    if (!Object.hasOwn(TYPE_MAP, rawType)) { dropped += 1; return null }
    const meta = TYPE_MAP[rawType]
    const entityType = meta.entityType
    // Company identity comes from structured fields only — never title/subtitle.
    const explicitCompanyId = nonEmptyString(r.lodge_id || r.company_id || r.companyId)
    const companyId = entityType === 'company' ? entityId : explicitCompanyId
    const productId = nonEmptyString(r.product_id || r.productId || r.product)
    const title = nonEmptyString(r.title || r.name) || entityId
    const subtitle = nonEmptyString(r.subtitle || r.description) || ''
    const exactMatch = !!q && (entityId.toLowerCase() === q.toLowerCase() || (companyId || '').toLowerCase() === q.toLowerCase())
    const result = {
      key: `${entityType}:${entityId}:${index}`,
      entityType,
      rawType,
      entityId,
      companyId,
      productId,
      title,
      subtitle,
      label: meta.label,
      exactMatch,
      destinationSection: meta.section,
      routeAction: {
        type: 'OPEN_RECORD',
        recordType: meta.recordType,
        recordId: entityId,
        companyId,
        area: meta.area,
        view: meta.view
      }
    }
    return result
  }).filter(Boolean)
  // Exact ID matches first (stable); everything else keeps SQL order.
  const results = mapped
    .map((result, index) => ({ result, index }))
    .sort((a, b) => Number(b.result.exactMatch) - Number(a.result.exactMatch) || a.index - b.index)
    .map((entry) => entry.result)
  return { results, dropped }
}

/**
 * Which row (if any) may be highlighted before the operator moves.
 * A single exact ID match, or a single result overall, may be highlighted;
 * ambiguous matches (several rows, no unique exact ID) require explicit
 * arrow/click selection — Enter must not guess.
 * @param {Array<{entityId: string, companyId: string|null}>} results
 * @param {string} query
 */
export function initialHighlightIndex(results, query = '') {
  if (!Array.isArray(results) || results.length === 0) return -1
  const q = String(query || '').trim().toLowerCase()
  if (q) {
    const exact = results.map((r, i) => ({ r, i })).filter(({ r }) =>
      String(r.entityId || '').toLowerCase() === q || String(r.companyId || '').toLowerCase() === q)
    if (exact.length === 1) return exact[0].i
  }
  return results.length === 1 ? 0 : -1
}

/** @param {number} current @param {number} delta @param {number} count */
export function moveHighlight(current, delta, count) {
  if (!count || count <= 0) return -1
  if (current < 0 || current >= count) return delta < 0 ? count - 1 : 0
  return (current + delta + count) % count
}

/**
 * Preserving-order grouping for display; flat keyboard order stays `results`.
 * @param {Array<{entityType: string, label: string}>} results
 */
export function groupSearchResults(results) {
  const groups = []
  const byType = new Map()
  for (const result of results || []) {
    let group = byType.get(result.entityType)
    if (!group) {
      group = { entityType: result.entityType, label: result.label, items: [] }
      byType.set(result.entityType, group)
      groups.push(group)
    }
    group.items.push(result)
  }
  return groups
}

/** Reducer action for a typed result, or a plain section navigation fallback. @param {ReturnType<typeof adaptSearchResults>['results'][number]|null|undefined} result */
export function routeActionForResult(result) {
  if (!result) return null
  if (result.routeAction) return { ...result.routeAction }
  if (result.destinationSection) return { type: 'NAVIGATE', section: result.destinationSection }
  return null
}
