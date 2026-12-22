// The existing banner store broadcasts globally. It has no product or
// selected-company targeting contract, and cannot schedule future starts.
/** @param {unknown} input */
export function assertGlobalBroadcastScope(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A reviewed global announcement is required.')
  const row = /** @type {Record<string, unknown>} */ (input)
  const allowed = new Set(['title', 'message', 'expires_at', 'productScope', 'audience'])
  if (row.productScope !== 'all' || row.audience !== 'all_companies' || Object.keys(row).some(key => !allowed.has(key))) {
    throw new Error('This banner supports all products and all lodge users only. Save targeted announcements as local drafts.')
  }
  return row
}
