// @ts-check
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** @typedef {{operationId:string,operatorId:string,lodgeId:string,companyName:string,action:'archive'|'restore',reason:string,product:string|null,loadedActiveSubscriptions:number}} CompanyLifecycleIntent */
/** @typedef {Pick<Storage,'getItem'|'setItem'|'removeItem'|'key'|'length'>} IntentStorage */
/** @param {string} operatorId @param {string} lodgeId */
function keyFor(operatorId, lodgeId) {
  if (!UUID.test(operatorId) || !UUID.test(lodgeId)) throw new Error('A verified operator and company are required.')
  return `cc-company-lifecycle:v1:${operatorId}:${lodgeId}`
}
/** @param {any} v @param {string} operatorId @param {string} lodgeId */
function valid(v, operatorId, lodgeId) {
  return v && UUID.test(v.operationId || '') && v.operatorId === operatorId && v.lodgeId === lodgeId
    && typeof v.companyName === 'string' && v.companyName.length > 0 && v.companyName.length <= 300
    && ['archive','restore'].includes(v.action) && typeof v.reason === 'string' && v.reason.length >= 8 && v.reason.length <= 500
    && (v.product === null || (typeof v.product === 'string' && v.product.length <= 100))
    && Number.isSafeInteger(v.loadedActiveSubscriptions) && v.loadedActiveSubscriptions >= 0
}
/** @param {IntentStorage} storage @param {string} operatorId @param {string} lodgeId @returns {CompanyLifecycleIntent|null} */
export function readCompanyLifecycleIntent(storage, operatorId, lodgeId) {
  const raw = storage.getItem(keyFor(operatorId, lodgeId))
  if (!raw) return null
  const value = JSON.parse(raw)
  if (!valid(value, operatorId, lodgeId)) throw new Error('The saved company operation needs review before another change.')
  return value
}
/** @param {IntentStorage} storage @param {CompanyLifecycleIntent} intent */
export function saveCompanyLifecycleIntent(storage, intent) {
  const key = keyFor(intent.operatorId, intent.lodgeId)
  if (!valid(intent, intent.operatorId, intent.lodgeId)) throw new Error('Invalid company lifecycle review.')
  const prior = readCompanyLifecycleIntent(storage, intent.operatorId, intent.lodgeId)
  if (prior) {
    if (JSON.stringify(prior) !== JSON.stringify(intent)) throw new Error('An earlier company operation needs its original retry.')
    return prior
  }
  const encoded = JSON.stringify(intent)
  storage.setItem(key, encoded)
  if (storage.getItem(key) !== encoded) throw new Error('Could not save the operation locally. Nothing was sent.')
  return intent
}
/** @param {IntentStorage} storage @param {CompanyLifecycleIntent} intent @param {any} receipt */
export function completeCompanyLifecycleIntent(storage, intent, receipt) {
  if (receipt?.success !== true || receipt.lodge_id !== intent.lodgeId || receipt.action !== intent.action
    || receipt.deleted !== (intent.action === 'archive')) throw new Error('The company operation outcome is unconfirmed. Retry the original operation.')
  const prior = readCompanyLifecycleIntent(storage, intent.operatorId, intent.lodgeId)
  if (prior?.operationId !== intent.operationId) throw new Error('The saved company operation changed. Review its original result.')
  storage.removeItem(keyFor(intent.operatorId, intent.lodgeId))
}
/** @param {IntentStorage} storage @param {string} operatorId @returns {CompanyLifecycleIntent[]} */
export function listCompanyLifecycleIntents(storage, operatorId) {
  if (!UUID.test(operatorId)) return []
  const prefix = `cc-company-lifecycle:v1:${operatorId}:`
  const items = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key?.startsWith(prefix)) continue
    const id = key.slice(prefix.length)
    try { const intent = readCompanyLifecycleIntent(storage, operatorId, id); if (intent) items.push(intent) } catch { /* opening the affected company reports corrupt storage */ }
  }
  return items
}
