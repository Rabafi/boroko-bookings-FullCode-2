// @ts-check
// The opening float is part of the idempotent command payload. Persist it
// with the operation ID before dispatch so a later retry cannot change it.
const amountPattern = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** @param {Storage} storage @param {string} key */
export function readLocalShiftAttempt(storage, key) {
  const raw = storage.getItem(key)
  if (raw === null) return null
  if (uuidPattern.test(raw)) return { operationId: raw, openingFloat: null, legacy: true, raw }
  let value
  try { value = JSON.parse(raw) } catch { throw new Error('The saved shift start cannot be read. Keep it and ask a manager for recovery before starting another shift.') }
  if (!value || value.version !== 1 || !uuidPattern.test(value.operationId || '') || !amountPattern.test(value.openingFloat || '')) {
    throw new Error('The saved shift start is incomplete. Keep it and ask a manager for recovery before starting another shift.')
  }
  return { operationId: value.operationId, openingFloat: value.openingFloat, legacy: false, raw }
}

/** @param {Storage} storage @param {string} key @param {string} openingFloat @param {() => string} newId */
export function prepareLocalShiftAttempt(storage, key, openingFloat, newId) {
  const amount = String(openingFloat).trim()
  if (!amountPattern.test(amount)) throw new Error('Enter a valid non-negative opening float with up to two decimal places.')
  const saved = readLocalShiftAttempt(storage, key)
  if (saved) {
    if (!saved.legacy && saved.openingFloat !== amount) {
      throw new Error(`The saved shift start uses an opening float of ${saved.openingFloat}. Enter that amount to retry the original operation.`)
    }
    return { ...saved, openingFloat: saved.openingFloat ?? amount }
  }
  const operationId = newId()
  if (!uuidPattern.test(operationId)) throw new Error('A valid shift-start operation ID could not be created.')
  const raw = JSON.stringify({ version: 1, operationId, openingFloat: amount })
  storage.setItem(key, raw)
  if (storage.getItem(key) !== raw) throw new Error('The shift start could not be saved safely. Nothing was sent.')
  return { operationId, openingFloat: amount, legacy: false, raw }
}
