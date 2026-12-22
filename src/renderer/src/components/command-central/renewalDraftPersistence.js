// Protected local collection. Nothing in this module finalizes or sends a renewal.
/** @param {unknown} value @returns {number} */
export function parseRenewalLeadDays(value) {
  const text = String(value ?? '').trim()
  if (!/^\d+$/.test(text)) return -1
  const days = Number(text)
  return Number.isSafeInteger(days) && days <= 365 ? days : -1
}
/** @typedef {Record<string, any>} RenewalDraft */
/** @param {unknown} value @param {string} operator */
function valid(value, operator) {
  if (!value || typeof value !== 'object') return false
  const d = /** @type {RenewalDraft} */ (value)
  return d.operatorId === operator && ['subscriptionId','lodgeId','productId','revision','termEnd','preparedOn'].every(k => typeof d[k] === 'string' && d[k].length > 0 && d[k].length <= 200)
    && /^\d{4}-\d{2}-\d{2}$/.test(d.termEnd) && /^\d{4}-\d{2}-\d{2}$/.test(d.preparedOn)
    && d.occurrenceKey === JSON.stringify([d.subscriptionId, d.termEnd, d.revision])
    && ['review-required','blocked-pricing'].includes(d.state) && Array.isArray(d.lines)
    && Number.isInteger(d.leadDays) && d.leadDays >= 0 && d.leadDays <= 365 && Number.isFinite(d.daysRemaining)
    && (d.state === 'blocked-pricing' ? d.recurringMinor === null && d.currency === null && d.scale === null
      : typeof d.recurringMinor === 'string' && /^\d+$/.test(d.recurringMinor) && /^[A-Z]{3}$/.test(d.currency) && Number.isInteger(d.scale) && d.scale >= 0 && d.scale <= 3)
    && d.pendingChange === 'unknown' && d.discounts === 'unknown' && d.credits === 'unknown' && d.outstanding === 'unknown'
}
/** @param {string} text @param {string} operator @returns {RenewalDraft[]} */
export function decodeRenewalDrafts(text, operator) {
  if (!text) return []
  const data = JSON.parse(text)
  if (data?.version !== 1 || data.operator !== operator || !Array.isArray(data.drafts) || data.drafts.length > 20
    || data.drafts.some(d => !valid(d, operator))
    || new Set(data.drafts.map(d => JSON.stringify([d.subscriptionId,d.termEnd]))).size !== data.drafts.length) {
    throw new Error('The protected renewal drafts could not be verified. They were not changed.')
  }
  return data.drafts
}
/** @param {RenewalDraft[]} drafts @param {string} operator */
export function encodeRenewalDrafts(drafts, operator) {
  const text = JSON.stringify({ version: 1, operator, drafts })
  if (text.length > 12000) throw new Error('Protected renewal storage is full. Review and remove an older local draft.')
  decodeRenewalDrafts(text, operator)
  return text
}
/** @param {RenewalDraft[]} drafts @param {RenewalDraft} draft @param {string} operator */
export function addRenewalDraft(drafts, draft, operator) {
  if (!valid(draft, operator)) throw new Error('The renewal draft is invalid.')
  const existing = drafts.find(d => d.subscriptionId === draft.subscriptionId && d.termEnd === draft.termEnd)
  if (existing) {
    if (existing.occurrenceKey !== draft.occurrenceKey) throw new Error('The subscription changed. Review and remove the older local draft before preparing another.')
    return { drafts, draft: existing, reused: true }
  }
  const next = [draft, ...drafts]
  encodeRenewalDrafts(next, operator)
  return { drafts: next, draft, reused: false }
}
