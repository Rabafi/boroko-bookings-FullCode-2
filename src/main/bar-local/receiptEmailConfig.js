import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** @typedef {Record<string, unknown> & {host:string,port:number,user:string,from:string,reply_to:string,pass:string}} ReceiptSmtpConfig */
/** @typedef {ReceiptSmtpConfig & {updated_at:unknown,updated_by:unknown}} SavedReceiptSmtpConfig */

/** @param {unknown} value @returns {string} */
function assertBusinessId(value) {
  if (!UUID.test(String(value || ''))) throw new Error('The authenticated local Bar business could not be verified.')
  return String(value).toLowerCase()
}

/** @param {string} value @returns {string} */
function protect(value) {
  const digest = createHash('sha256').update(value.toLowerCase()).digest('hex')
  return digest.slice(0, 32)
}

/** @param {Record<string, unknown>|null|undefined} input @param {string} [existingPassword] @returns {ReceiptSmtpConfig} */
function assertConfig(input, existingPassword = '') {
  const host = String(input?.host ?? '').trim()
  const port = Number(input?.port)
  const user = String(input?.user ?? '').trim()
  const from = String(input?.from ?? '').trim()
  const replyTo = String(input?.reply_to ?? '').trim()
  const suppliedPassword = typeof input?.password === 'string' ? input.password : ''
  const password = suppliedPassword.length > 0 ? suppliedPassword : existingPassword
  if (!host || host.length > 253 || !/^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$|^[A-Za-z0-9]$/.test(host) || host.includes('..')) {
    throw new Error('Enter a valid SMTP host name, such as the one supplied by your email provider.')
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Enter an SMTP port from 1 to 65535.')
  if (!user || user.length > 320 || /[\r\n]/.test(user)) throw new Error('Enter the SMTP sign-in name supplied by your email provider.')
  if (!EMAIL.test(from) || from.length > 254 || /[\r\n]/.test(from)) throw new Error('Enter a valid From email address for receipts.')
  if (replyTo && (!EMAIL.test(replyTo) || replyTo.length > 254 || /[\r\n]/.test(replyTo))) throw new Error('Enter a valid reply-to email address or leave it blank.')
  if (!password || password.length > 1024 || /[\r\n]/.test(password)) throw new Error('Enter the SMTP password. It is stored encrypted on this Bar computer.')
  return { host, port, user, from, reply_to: replyTo, pass: password }
}

/**
 * Protected, per-Bar SMTP receipt configuration. The password remains in the
 * main process and is encrypted with Electron safeStorage at rest.
 * @param {{userDataPath:string,safeStorage:{isEncryptionAvailable():boolean,encryptString(value:string):Buffer,decryptString(value:Buffer):string}}} options
 */
export function createLocalBarReceiptEmailConfigStore({ userDataPath, safeStorage }) {
  const directory = join(userDataPath, 'bar-local', 'receipt-email')
  /** @param {string} businessId */
  const fileFor = (businessId) => join(directory, `${protect(assertBusinessId(businessId))}.bin`)
  const ensureEncryption = () => {
    if (!safeStorage?.isEncryptionAvailable?.()) throw new Error('Protected local Bar email settings are unavailable on this computer.')
    mkdirSync(directory, { recursive: true })
  }
  /** @param {unknown} businessId @returns {SavedReceiptSmtpConfig|null} */
  const read = (businessId) => {
    const id = assertBusinessId(businessId)
    ensureEncryption()
    const file = fileFor(id)
    if (!existsSync(file)) return null
    try {
      // This view matches the locally written envelope; existing version,
      // business-scope and SMTP checks below remain authoritative. JSON.parse
      // alone does not validate the saved values.
      const decoded = /** @type {Record<string, unknown> & {config:Record<string, unknown>}} */ (JSON.parse(safeStorage.decryptString(readFileSync(file))))
      if (decoded?.version !== 1 || String(decoded.business_id).toLowerCase() !== id) throw new Error('Scope mismatch.')
      const config = assertConfig({ ...decoded.config, password: decoded.config?.pass })
      return { ...config, updated_at: decoded.updated_at, updated_by: decoded.updated_by }
    } catch (cause) {
      throw new Error('Saved local Bar receipt email settings could not be verified. They were not loaded or changed.', { cause })
    }
  }
  /** @param {unknown} businessId @param {unknown} actorId @param {ReceiptSmtpConfig} config */
  const write = (businessId, actorId, config) => {
    const id = assertBusinessId(businessId)
    if (!UUID.test(String(actorId || ''))) throw new Error('The local Bar operator identity could not be verified.')
    ensureEncryption()
    const record = { version: 1, business_id: id, updated_by: String(actorId).toLowerCase(), updated_at: new Date().toISOString(), config }
    const plaintext = JSON.stringify(record)
    const target = fileFor(id)
    const temporary = `${target}.${randomUUID()}.tmp`
    const handle = openSync(temporary, 'wx', 0o600)
    try { writeFileSync(handle, safeStorage.encryptString(plaintext)); fsyncSync(handle) } finally { closeSync(handle) }
    try {
      renameSync(temporary, target)
      try { const dir = openSync(directory, 'r'); try { fsyncSync(dir) } finally { closeSync(dir) } } catch {}
    } catch (cause) { try { unlinkSync(temporary) } catch {}; throw cause }
    return record
  }
  return Object.freeze({
    /** @param {unknown} businessId */
    get(businessId) { return read(businessId) },
    /** @param {Record<string, unknown>} settings */
    save({ businessId, actorId, host, port, user, password, from, reply_to }) {
      const current = read(businessId)
      const config = assertConfig({ host, port, user, password, from, reply_to }, current?.pass || '')
      write(businessId, actorId, config)
      return { status: 'configured', host: config.host, port: config.port, user: config.user, from: config.from, reply_to: config.reply_to }
    }
  })
}
