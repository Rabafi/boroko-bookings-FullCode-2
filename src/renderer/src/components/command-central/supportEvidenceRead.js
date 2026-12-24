// @ts-check
/** Read one authorized company's retained evidence. A late response cannot
 * publish after a newer request, company change or unmount.
 * @param {ReturnType<typeof import('./readFence.js').createCcReadFence>} fence
 * @param {((businessId:string)=>Promise<any>)|undefined} read
 * @param {string} businessId
 * @param {string} [scope] The operator, session and company scope captured by the caller.
 */
export async function readSupportEvidence(fence, read, businessId, scope = businessId) {
  // A callback retained from a previous scope must not supersede a current read.
  if (!scope || !fence.hasScope(scope)) return { status: /** @type {const} */ ('superseded') }
  const ticket = fence.begin()
  try {
    if (!businessId || typeof read !== 'function') throw new Error('Support evidence is unavailable.')
    const value = await read(businessId)
    if (!fence.isCurrent(ticket)) return { status: /** @type {const} */ ('superseded') }
    if (value === null) return { status: /** @type {const} */ ('empty') }
    if (!value || value.businessId !== businessId || !Number.isSafeInteger(value.revision)
      || value.revision < 1 || typeof value.observedAt !== 'string') throw new Error('Invalid support evidence.')
    return { status: /** @type {const} */ ('ready'), value }
  } catch {
    return fence.isCurrent(ticket) ? { status: /** @type {const} */ ('failed') }
      : { status: /** @type {const} */ ('superseded') }
  }
}
