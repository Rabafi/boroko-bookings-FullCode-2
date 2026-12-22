// Protected, local-only support drafts. Nothing in this store sends a message.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** @typedef {{businessId:string,operatorId:string,authorityId:string,authorityGeneration:number}} DraftScope */
/** @typedef {{isEncryptionAvailable:()=>boolean,encryptString:(s:string)=>Buffer,decryptString:(b:Buffer)=>string}} Storage */
/** Resolve scope from trusted main-process services and fence asynchronous authorization.
 * @param {{getActor:()=>Record<string,unknown>,getGeneration:()=>number,readEvidence:(id:unknown)=>Promise<any>,requireCapability:()=>Promise<unknown>}} authority
 * @param {unknown} target @returns {Promise<DraftScope>} */
export async function resolveAuthorizedSupportDraftScope(authority, target) {
  const actorId = String(authority.getActor().id || '')
  const generation = authority.getGeneration()
  const evidence = await authority.readEvidence(target)
  await authority.requireCapability()
  if (!evidence || typeof evidence.authorityId !== 'string' || !evidence.authorityId
    || !Number.isSafeInteger(evidence.generation) || evidence.generation < 1
    || String(authority.getActor().id || '') !== actorId || authority.getGeneration() !== generation) {
    throw new Error('The authorized support draft scope changed or is unavailable. Reopen the company.')
  }
  return { businessId: evidence.businessId, operatorId: actorId, authorityId: evidence.authorityId, authorityGeneration: evidence.generation }
}
/** @param {{userDataPath:string,safeStorage:Storage,kind?:'support'|'lead'|'broadcast'|'renewal'}} options */
export function createCommandCentralSupportDraftStore({ userDataPath, safeStorage, kind = 'support' }) {
  if (kind !== 'support' && kind !== 'lead' && kind !== 'broadcast' && kind !== 'renewal') throw new Error('Invalid draft kind.')
  const directory = join(userDataPath, 'command-central', `${kind}-drafts`)
  /** @param {DraftScope} scope */
  function keyFor(scope) {
    if (!scope || ![scope.businessId, scope.operatorId, scope.authorityId].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))
      || !Number.isSafeInteger(scope.authorityGeneration) || scope.authorityGeneration < 1) throw new Error('The support draft scope is unavailable.')
    return createHash('sha256').update(JSON.stringify([2, scope.businessId, scope.operatorId, scope.authorityId, scope.authorityGeneration])).digest('hex')
  }
  /** @param {DraftScope} scope */
  function read(scope) {
    const key = keyFor(scope)
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Protected local draft storage is unavailable.')
    const file = join(directory, key + '.bin')
    if (!existsSync(file)) return null
    try {
      const data = JSON.parse(safeStorage.decryptString(readFileSync(file)))
      if (data.version !== 1 || data.key !== key || !Number.isSafeInteger(data.revision) || data.revision < 1
        || typeof data.text !== 'string' || data.text.length > 12000 || typeof data.updatedAt !== 'string') throw new Error('Invalid draft.')
      return { text: data.text, revision: data.revision, updatedAt: data.updatedAt }
    } catch { throw new Error('The protected support draft could not be verified. It was not changed.') }
  }
  return Object.freeze({
    read,
    /** @param {DraftScope} scope @param {unknown} text @param {unknown} expectedRevision */
    save(scope, text, expectedRevision) {
      const key = keyFor(scope)
      if (typeof text !== 'string' || text.length > 12000 || !Number.isSafeInteger(expectedRevision)
        || Number(expectedRevision) < 0 || Number(expectedRevision) >= Number.MAX_SAFE_INTEGER) {
        throw new Error('The support draft is invalid.')
      }
      const previous = read(scope)
      if ((previous?.revision || 0) !== expectedRevision) throw new Error('This draft changed in another window. Reopen it before saving.')
      const draft = { text, revision: Number(expectedRevision) + 1, updatedAt: new Date().toISOString() }
      const bytes = safeStorage.encryptString(JSON.stringify({ version: 1, key, ...draft }))
      mkdirSync(directory, { recursive: true })
      const target = join(directory, key + '.bin'), temporary = target + '.' + randomUUID() + '.tmp'
      const handle = openSync(temporary, 'wx', 0o600)
      try {
        try { writeFileSync(handle, bytes); fsyncSync(handle) } finally { closeSync(handle) }
        renameSync(temporary, target)
      } catch (error) { try { unlinkSync(temporary) } catch {} throw error }
      return draft
    }
  })
}
