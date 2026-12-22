// @ts-check
/**
 * Persist a message intent before sending. An uncertain result can only be
 * retried with the same operation ID and payload, including after restart.
 * @typedef {{mode:string,kind:string,status:string|null,body:string,internal:boolean}} SupportMessagePlan
 * @typedef {{operationId:string,fingerprint:string,plan:SupportMessagePlan,draft:{notes:string,status:string|null,internalNote:boolean}}} PendingSupportIntent
 * @typedef {Pick<Storage,'getItem'|'setItem'|'removeItem'>} IntentStorage
 */

/** @param {IntentStorage} storage @param {string} key @returns {PendingSupportIntent|null} */
export function readPendingSupportIntent(storage, key) {
  const raw = storage.getItem(key)
  if (!raw) return null
  const value = JSON.parse(raw)
  if (!value || typeof value.operationId !== 'string' || !value.operationId || typeof value.fingerprint !== 'string' ||
      value.plan?.mode !== 'message' || typeof value.plan.body !== 'string' || typeof value.plan.internal !== 'boolean' ||
      typeof value.draft?.notes !== 'string' || typeof value.draft.internalNote !== 'boolean') {
    throw new Error('The saved support reply needs recovery. Check the case before sending another reply.')
  }
  return value
}

/**
 * @param {IntentStorage} storage @param {string} key
 * @param {PendingSupportIntent} intent
 * @returns {PendingSupportIntent}
 */
export function savePendingSupportIntent(storage, key, intent) {
  const existing = readPendingSupportIntent(storage, key)
  if (existing) {
    if (existing.fingerprint !== intent.fingerprint) throw new Error('A previous reply has an unknown outcome. Reopen this case and retry the original reply first.')
    return existing
  }
  const encoded = JSON.stringify(intent)
  storage.setItem(key, encoded)
  if (storage.getItem(key) !== encoded) throw new Error('Could not save the reply identity locally. Nothing was sent.')
  return intent
}
