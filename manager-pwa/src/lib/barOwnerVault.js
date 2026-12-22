// @ts-check
// Device-local encrypted owner projection. The unlock key exists only in memory.
export const OWNER_VAULT_KEY = 'tsa_bonno_bar_owner_vault_v1'
export const OWNER_VAULT_TTL_MS = 8 * 60 * 60 * 1000
const MAX_BYTES = 8_000_000
const encoder = new TextEncoder()
const aad = encoder.encode('tsa-bonno-owner-vault:v1')
const encode = (/** @type {Uint8Array} */ bytes) => {
  let result = ''
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(result)
}
const decode = (/** @type {string} */ value) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
const emailKey = (/** @type {unknown} */ value) => typeof value === 'string' ? value.trim().toLowerCase() : ''
const uuid = (/** @type {unknown} */ value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)

/** Only records belonging to the verified owner and active links may be sealed or restored.
 * @param {Array<[string,string]>} entries @param {any[]} links @param {string} accountEmail */
export function scopedOwnerVaultEntries(entries, links, accountEmail) {
  const prefix = `tsa_bonno_bar_owner_projection_v1:${encodeURIComponent(emailKey(accountEmail))}:`
  return entries.filter(([key, raw]) => {
    if (!key.startsWith(prefix)) return false
    try {
      const row = JSON.parse(raw), scope = row.scope
      return ['sales', 'operations', 'briefing'].includes(row.purpose) && emailKey(scope?.account_email) === emailKey(accountEmail)
        && key === `${prefix}${row.purpose}:${scope.key_id}|${scope.from}|${scope.to}`
        && links.some(link => link.active === true && link.revoked === false && link.key_id === scope.key_id
          && link.business_id === scope.business_id && link.authority_id === scope.authority_id)
        && row.projection?.bar?.key_id === scope.key_id && row.projection?.bar?.business_id === scope.business_id
        && row.projection?.bar?.outlet_id === scope.outlet_id && row.projection?.period?.from === scope.from
        && row.projection?.period?.to === scope.to
        && (row.purpose !== 'briefing' || row.projection?.snapshot?.authority_id === scope.authority_id)
    } catch { return false }
  })
}

/** @param {string} password @param {Uint8Array} salt */
async function deriveKey(password, salt) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) throw new Error('Use a local unlock passphrase of 12 to 128 characters.')
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: new Uint8Array(salt), iterations: 310000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

/** @param {unknown} value @param {number} nowMs */
function validPayload(value, nowMs) {
  if (!value || typeof value !== 'object') return false
  const p = /** @type {any} */ (value)
  return p.version === 1 && !!emailKey(p.accountEmail) && Number.isSafeInteger(p.authorizedUntil)
    && p.authorizedUntil > nowMs && p.authorizedUntil <= nowMs + OWNER_VAULT_TTL_MS
    && Array.isArray(p.links) && p.links.length <= 500 && p.links.every((/** @type {any} */ link) =>
      link && typeof link.key_id === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(link.key_id)
      && uuid(link.business_id) && uuid(link.authority_id)
      && typeof link.business_name === 'string' && link.active === true && link.revoked === false)
    && Array.isArray(p.entries) && p.entries.length <= 5000 && p.entries.every((/** @type {unknown} */ entry) =>
      Array.isArray(entry) && entry.length === 2 && entry.every(part => typeof part === 'string'))
    && scopedOwnerVaultEntries(p.entries, p.links, p.accountEmail).length === p.entries.length
}

/** @typedef {{key:CryptoKey,salt:Uint8Array,accountEmail:string,authorizedUntil:number,links:any[],entries:Array<[string,string]>}} OwnerVault */
/** Create only after an explicit online owner sign-in and successful link-list verification.
 * @param {string} password @param {{accountEmail:string,links:any[],entries:Array<[string,string]>}} input @param {number} [nowMs]
 */
export async function createOwnerVault(password, input, nowMs = Date.now()) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await deriveKey(password, salt)
  const payload = { version: 1, accountEmail: emailKey(input.accountEmail), links: input.links, entries: input.entries, authorizedUntil: nowMs + OWNER_VAULT_TTL_MS }
  if (!validPayload(payload, nowMs)) throw new Error('Verified owner authorization is required to enable offline access.')
  return /** @type {OwnerVault} */ ({ key, salt, ...payload })
}

/** Produce a complete authenticated envelope before replacing the last good copy.
 * @param {OwnerVault} vault @param {number} [nowMs] */
export async function sealOwnerVault(vault, nowMs = Date.now()) {
  const payload = { version: 1, accountEmail: vault.accountEmail, authorizedUntil: vault.authorizedUntil, links: vault.links, entries: vault.entries }
  if (!validPayload(payload, nowMs)) throw new Error('Offline owner authorization has expired or is invalid. Sign in online again.')
  const bytes = encoder.encode(JSON.stringify(payload))
  if (bytes.byteLength > MAX_BYTES) throw new Error('The offline snapshot exceeds the device limit. The previous copy was retained.')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, vault.key, bytes)
  return JSON.stringify({ version: 1, salt: encode(vault.salt), iv: encode(iv), ciphertext: encode(new Uint8Array(encrypted)) })
}

/** @param {string} envelope @param {string} password @param {number} [nowMs] @returns {Promise<OwnerVault>} */
export async function unlockOwnerVault(envelope, password, nowMs = Date.now()) {
  try {
    if (typeof envelope !== 'string' || envelope.length > MAX_BYTES * 2) throw new Error('invalid')
    const raw = JSON.parse(envelope)
    if (raw.version !== 1 || typeof raw.salt !== 'string' || typeof raw.iv !== 'string' || typeof raw.ciphertext !== 'string') throw new Error('invalid')
    const salt = decode(raw.salt), iv = decode(raw.iv), ciphertext = decode(raw.ciphertext)
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length > MAX_BYTES + 16) throw new Error('invalid')
    const key = await deriveKey(password, salt)
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ciphertext)
    const payload = JSON.parse(new TextDecoder().decode(bytes))
    if (!validPayload(payload, nowMs)) throw new Error('invalid')
    return { key, salt, accountEmail: payload.accountEmail, authorizedUntil: payload.authorizedUntil, links: payload.links, entries: payload.entries }
  } catch { throw new Error('Offline access is locked. Check the passphrase or sign in online to renew authorization.') }
}

/** Atomic single-key write. Storage errors preserve the previous envelope.
 * @param {Pick<Storage,'setItem'>} storage @param {string} envelope */
export function writeOwnerVault(storage, envelope) { storage.setItem(OWNER_VAULT_KEY, envelope) }

/** Remove pre-vault plaintext projections. They cannot establish offline authorization.
 * @param {Storage} storage */
export function purgeLegacyOwnerProjections(storage) {
  const keys = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith('tsa_bonno_bar_owner_projection_v1:')) keys.push(key)
  }
  for (const key of keys) storage.removeItem(key)
  return keys.length
}

/** In-memory Storage adapter used by the existing scoped projection validators.
 * @param {Array<[string,string]>} [entries] @returns {Storage} */
export function createProjectionMemory(entries = []) {
  const data = new Map(entries)
  return { get length() { return data.size }, key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) },
    removeItem: key => { data.delete(key) }, clear: () => data.clear() }
}

/** @param {Storage} storage @returns {Array<[string,string]>} */
export function projectionMemoryEntries(storage) {
  const result = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i), value = key === null ? null : storage.getItem(key)
    if (key !== null && value !== null) result.push(/** @type {[string,string]} */ ([key, value]))
  }
  return result
}
