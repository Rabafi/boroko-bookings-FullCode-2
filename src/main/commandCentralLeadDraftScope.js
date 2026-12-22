import { createHash } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Resolve a global sales lead draft for the current authorized administrator.
 * The authority is the configured cloud project, never a renderer-supplied URL.
 * No hosted read or write is performed here.
 * @param {{getActor:()=>Record<string,unknown>,getGeneration:()=>number,requireCapability:()=>Promise<unknown>,getAuthorityUrl:()=>unknown}} authority
 * @param {unknown} leadId
 */
export async function resolveAuthorizedLeadDraftScope(authority, leadId) {
  const operatorId = String(authority.getActor().id || '')
  const generation = authority.getGeneration()
  if (!UUID.test(operatorId) || typeof leadId !== 'string' || !UUID.test(leadId)) throw new Error('A verified operator and lead are required.')
  let url
  try { url = new URL(String(authority.getAuthorityUrl() || '')) } catch { throw new Error('The lead draft authority is unavailable.') }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('The lead draft authority is unavailable.')
  await authority.requireCapability()
  if (String(authority.getActor().id || '') !== operatorId || authority.getGeneration() !== generation) {
    throw new Error('The authorized lead draft scope changed. Reopen the lead.')
  }
  const authorityId = createHash('sha256').update(url.origin).digest('hex')
  // This namespace version identifies the cloud-project draft format. The
  // session generation is checked above and does not prevent restart recovery.
  return { businessId: leadId, operatorId, authorityId, authorityGeneration: 1 }
}
