const CREATE_PENDING_KEY = 'hpos:bar-local:customer.create'
const UPDATE_PENDING_KEY = 'hpos:bar-local:customer.profile.update'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CUSTOMER_COMMANDS = new Set(['customer.create', 'customer.profile.update'])

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]))
}

const samePayload = (left, right) => JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right))

/** @param {unknown} value @param {string} command */
function validateIntent(value, command) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A saved customer change could not be verified. Keep it and contact the owner before trying another change.')
  const intent = /** @type {Record<string, any>} */ (value)
  if (intent.command !== command || !UUID.test(String(intent.operation_id || ''))
    || !intent.payload || typeof intent.payload !== 'object' || Array.isArray(intent.payload)
    || Object.keys(intent).some((key) => !['command', 'operation_id', 'payload'].includes(key))) {
    throw new Error('A saved customer change could not be verified. Keep it and contact the owner before trying another change.')
  }
  const payload = intent.payload
  if (command === 'customer.create') {
    if (typeof payload.name !== 'string' || !payload.name.trim()
      || Object.keys(payload).some((key) => !['name', 'phone', 'email', 'notes', 'marketing_opt_in'].includes(key))
      || ['phone', 'email', 'notes'].some((key) => Object.hasOwn(payload, key) && payload[key] != null && typeof payload[key] !== 'string')
      || (Object.hasOwn(payload, 'marketing_opt_in') && typeof payload.marketing_opt_in !== 'boolean')) {
      throw new Error('The saved customer creation details could not be verified. Keep the record and contact the owner.')
    }
  } else if (!UUID.test(String(payload.customer_id || ''))
      || !Number.isSafeInteger(payload.expected_version) || Number(payload.expected_version) < 1
      || typeof payload.name !== 'string' || !payload.name.trim()
      || typeof payload.marketing_opt_in !== 'boolean'
      || Object.keys(payload).some((key) => !['customer_id', 'expected_version', 'name', 'phone', 'email', 'notes', 'marketing_opt_in'].includes(key))
      || ['phone', 'email', 'notes'].some((key) => Object.hasOwn(payload, key) && payload[key] != null && typeof payload[key] !== 'string')) {
    throw new Error('The saved customer update details could not be verified. Keep the record and contact the owner.')
  }
  return { command, operation_id: String(intent.operation_id), payload }
}

/** @param {Storage|null|undefined} storage */
export function readPendingCustomerIntent(storage) {
  let createText = ''
  let updateText = ''
  try {
    createText = storage?.getItem(CREATE_PENDING_KEY) || ''
    updateText = storage?.getItem(UPDATE_PENDING_KEY) || ''
  } catch (cause) {
    throw new Error('Saved customer recovery is unavailable in this browser session. Keep this screen open and contact the owner.', { cause })
  }
  if (createText && updateText) throw new Error('More than one customer change is awaiting recovery. Keep both records and contact the owner before starting another change.')
  const text = updateText || createText
  if (!text) return null
  let value
  try { value = JSON.parse(text) } catch (cause) {
    throw new Error('A saved customer change is damaged and must be preserved. Contact the owner before trying another change.', { cause })
  }
  const command = updateText ? 'customer.profile.update' : 'customer.create'
  return { ...validateIntent(value, command), storage_key: updateText ? UPDATE_PENDING_KEY : CREATE_PENDING_KEY }
}

/** @param {{storage:Storage|null|undefined, command:(request:Record<string,unknown>)=>Promise<any>, operationCommand?:string, payload?:Record<string,unknown>}} input */
export async function submitLocalCustomer(input) {
  const storage = input.storage
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') {
    throw new Error('Durable customer recovery storage is unavailable. The local authority was not called.')
  }
  const pending = readPendingCustomerIntent(storage)
  const command = String(input.operationCommand || pending?.command || 'customer.create')
  if (!CUSTOMER_COMMANDS.has(command)) throw new Error('This customer change is not supported by the local authority.')
  let intent
  let storageKey
  if (pending) {
    if (pending.command !== command) throw new Error('Another customer change is awaiting recovery. Retry its saved operation before starting a different change.')
    if (input.payload && !samePayload(input.payload, pending.payload)) throw new Error('A different customer change is already saved. Retry the saved operation before changing these details.')
    intent = { command: pending.command, operation_id: pending.operation_id, payload: pending.payload }
    storageKey = pending.storage_key
  } else {
    if (!input.payload) throw new Error('There is no saved customer change to retry.')
    intent = { command, operation_id: globalThis.crypto?.randomUUID?.(), payload: input.payload }
    if (!UUID.test(String(intent.operation_id || ''))) throw new Error('A stable operation ID could not be created. No customer change was sent.')
    intent = validateIntent(intent, command)
    storageKey = command === 'customer.profile.update' ? UPDATE_PENDING_KEY : CREATE_PENDING_KEY
    try { storage.setItem(storageKey, JSON.stringify(intent)) } catch (cause) {
      throw new Error('The exact customer change could not be saved for safe retry. The local authority was not called.', { cause })
    }
  }

  const result = await input.command(intent)
  if (result?.outcome !== 'committed_local' && result?.outcome !== 'refused') {
    throw new Error('The customer result is uncertain. Retry the saved change; do not edit the customer again.')
  }
  const stillSaved = readPendingCustomerIntent(storage)
  if (!stillSaved || stillSaved.command !== intent.command || stillSaved.operation_id !== intent.operation_id
      || !samePayload(stillSaved.payload, intent.payload)) {
    throw new Error('The customer operation reached a terminal result, but its saved recovery record changed. Preserve it and contact the owner.')
  }
  try { storage.removeItem(storageKey) } catch (cause) {
    throw new Error('The customer result is terminal, but its saved recovery record could not be cleared. Refresh before trying another change.', { cause })
  }
  if (result.outcome === 'refused') throw new Error(result.error?.message || 'The local authority refused this customer change.')
  return result
}
