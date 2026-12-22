import { createHash } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Resolve a global sales lead draft for the current authorized administrator.
 * The authority is the configured cloud project, never a renderer-supplied URL.
 * No hosted read or write is performed here.
 * @param {{getActor:()=>Record<string,unknown>,getGeneration:()=>number,requireCapability:()=>Promise<unknown>,getAuthorityUrl:()=>unknown}} authority
 * @param {unknown} leadId
 */
export async function resolveAuthorizedLeadDraftScope(authority, leadId) {
  if (typeof leadId !== 'string' || !UUID.test(leadId)) throw new Error('A verified operator and lead are required.')
  return resolveAuthorizedCloudDraftScope(authority, leadId)
}

/** @param {Parameters<typeof resolveAuthorizedLeadDraftScope>[0]} authority */
export async function resolveAuthorizedBroadcastDraftScope(authority) {
  return resolveAuthorizedCloudDraftScope(authority, 'broadcasts')
}

/** @param {Parameters<typeof resolveAuthorizedLeadDraftScope>[0]} authority */
export async function resolveAuthorizedRenewalDraftScope(authority) {
  return resolveAuthorizedCloudDraftScope(authority, 'renewals')
}

/** Bind a renderer's draft revision to the verified project, operator and
 * current session. A fresh read obtains a new key after restart or sign-in.
 * @param {Awaited<ReturnType<typeof resolveAuthorizedBroadcastDraftScope>>} scope @param {number} sessionGeneration */
export function broadcastDraftScopeKey(scope, sessionGeneration) {
  if (!Number.isSafeInteger(sessionGeneration) || sessionGeneration < 0) throw new Error('The draft session is unavailable.')
  return createHash('sha256').update(JSON.stringify([scope.businessId, scope.operatorId, scope.authorityId, scope.authorityGeneration, sessionGeneration])).digest('hex')
}

/** @param {Parameters<typeof resolveAuthorizedLeadDraftScope>[0]} authority @param {string} target */
async function resolveAuthorizedCloudDraftScope(authority, target) {
  const operatorId = String(authority.getActor().id || '')
  const generation = authority.getGeneration()
  if (!UUID.test(operatorId)) throw new Error('A verified operator is required.')
  const authorityUrl = String(authority.getAuthorityUrl() || '')
  let url
  try { url = new URL(authorityUrl) } catch { throw new Error('The lead draft authority is unavailable.') }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('The lead draft authority is unavailable.')
  await authority.requireCapability()
  if (String(authority.getActor().id || '') !== operatorId || authority.getGeneration() !== generation
    || String(authority.getAuthorityUrl() || '') !== authorityUrl) {
    throw new Error('The authorized draft scope changed. Reopen the workspace.')
  }
  const authorityId = createHash('sha256').update(url.origin).digest('hex')
  // This namespace version identifies the cloud-project draft format. The
  // session generation is checked above and does not prevent restart recovery.
  return { businessId: target, operatorId, authorityId, authorityGeneration: 1 }
}
