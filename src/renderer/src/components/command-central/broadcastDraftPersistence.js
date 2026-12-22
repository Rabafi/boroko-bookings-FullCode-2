// Local drafts contain only composer fields. Posting always requires a fresh review.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FIELDS = ['title', 'message', 'productScope', 'audience', 'zone', 'startAt', 'expiresAt']
/** @typedef {{title:string,message:string,productScope:string,audience:string,zone:string,startAt:string,expiresAt:string}} BroadcastForm */
/** @typedef {{id:string,updatedAt:string,form:BroadcastForm}} BroadcastDraft */
/** @param {unknown} value @returns {value is BroadcastForm} */
function validForm(value) {
  if (!value || typeof value !== 'object') return false
  const form = /** @type {Record<string,unknown>} */ (value)
  return FIELDS.every(key => typeof form[key] === 'string' && String(form[key]).length <= (key === 'message' ? 4000 : 300))
    && ['all','hospitality-pos','lodge-camp','hotel'].includes(String(form.productScope))
    && ['all_companies','selected_companies'].includes(String(form.audience))
}
/** @param {string} text @returns {BroadcastDraft[]} */
export function decodeBroadcastDrafts(text) {
  if (!text) return []
  const data = JSON.parse(text)
  if (data?.version !== 1 || !Array.isArray(data.drafts) || data.drafts.length > 20
    || data.drafts.some(d => !d || !UUID.test(d.id) || !Number.isFinite(Date.parse(d.updatedAt)) || !validForm(d.form))
    || new Set(data.drafts.map(d => d.id)).size !== data.drafts.length) {
    throw new Error('The protected broadcast drafts could not be verified. They were not changed.')
  }
  return data.drafts
}
/** @param {BroadcastDraft[]} drafts */
export function encodeBroadcastDrafts(drafts) {
  const text = JSON.stringify({ version: 1, drafts })
  if (text.length > 12000) throw new Error('Protected draft storage is full. Remove an older draft before saving.')
  decodeBroadcastDrafts(text)
  return text
}
/** @param {BroadcastDraft[]} drafts @param {BroadcastForm} form @param {string|null} existingId @param {string} newId @param {string} now */
export function upsertBroadcastDraft(drafts, form, existingId, newId, now) {
  if (existingId && !drafts.some(d => d.id === existingId)) throw new Error('The selected draft changed. Reopen the draft list.')
  const draft = { id: existingId || newId, updatedAt: now, form: { ...form } }
  const next = [draft, ...drafts.filter(d => d.id !== draft.id)]
  encodeBroadcastDrafts(next)
  return next
}
