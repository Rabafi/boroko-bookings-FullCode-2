// @ts-check
/**
 * The current commercial invoice RPC has no reviewed term or price revision.
 * Commissioned Bar must prepare locally until a Sync transaction contract can
 * validate those facts. Existing cloud workspaces retain their current path.
 * @param {{productId:string, localBarActive:boolean|null}} profile
 */
export function commercialInvoiceExecutionPolicy({ productId, localBarActive }) {
  if (localBarActive === true) return { allowed: false, reason: 'Commercial invoice posting is unavailable on commissioned local Bar until Sync can verify the reviewed term, price version and subscription revision. Prepare a local renewal draft for review.' }
  if (localBarActive === null && productId === 'hospitality-pos') return { allowed: false, reason: 'The Bar workspace authority could not be verified. Check the workspace before posting an invoice.' }
  return { allowed: true, reason: null }
}
