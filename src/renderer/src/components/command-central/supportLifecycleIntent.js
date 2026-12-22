// @ts-check
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** @typedef {{operationId:string,lodgeId:string,ticketId:string,expectedUpdatedAt:string,action:'archive'|'restore',reason:string}} SupportLifecycleIntent */
/** @typedef {Pick<Storage,'getItem'|'setItem'|'removeItem'>} IntentStorage */

/** @param {IntentStorage} storage @param {string} key @param {string} lodgeId @param {string} ticketId @returns {SupportLifecycleIntent|null} */
export function readSupportLifecycleIntent(storage, key, lodgeId, ticketId) {
  const raw = storage.getItem(key)
  if (!raw) return null
  const value = JSON.parse(raw)
  if (!value || !UUID.test(value.operationId || '') || value.lodgeId !== lodgeId || value.ticketId !== ticketId
    || !['archive', 'restore'].includes(value.action) || !Number.isFinite(Date.parse(value.expectedUpdatedAt))
    || typeof value.reason !== 'string' || value.reason.length < 8 || value.reason.length > 500) {
    throw new Error('The saved case transition needs recovery. Check the original operation before making changes.')
  }
  return value
}

/** @param {IntentStorage} storage @param {string} key @param {SupportLifecycleIntent} intent */
export function saveSupportLifecycleIntent(storage, key, intent) {
  const existing = readSupportLifecycleIntent(storage, key, intent.lodgeId, intent.ticketId)
  if (existing) {
    if (existing.operationId !== intent.operationId) throw new Error('A previous case transition has an unknown outcome. Retry it first.')
    return existing
  }
  const encoded = JSON.stringify(intent)
  storage.setItem(key, encoded)
  if (storage.getItem(key) !== encoded) throw new Error('Could not save the case operation locally. Nothing was sent.')
  return intent
}

/** @param {IntentStorage} storage @param {string} key @param {SupportLifecycleIntent} intent */
export function clearSupportLifecycleIntent(storage, key, intent) {
  const current = readSupportLifecycleIntent(storage, key, intent.lodgeId, intent.ticketId)
  if (current?.operationId === intent.operationId) storage.removeItem(key)
}
