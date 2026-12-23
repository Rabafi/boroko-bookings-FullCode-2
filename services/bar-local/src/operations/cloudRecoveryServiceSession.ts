import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import type { ServiceConfig } from '../config.js'
import type { CloudRecoveryOwnerSessionV1 } from './cloudRecoveryScheduler.js'
import { loadEncryptionKey } from './backup.js'
import { requestCloudRecoveryStatus } from './cloudRecovery.js'
import { cloudSyncLicenceProject, verifyCloudSyncLicenceLink } from './cloudSyncLicenceAccount.js'
import type { CloudRecoveryOwnerBindingV1, CloudRecoveryScopeV1 } from './cloudRecovery.js'

const SESSION_SCHEMA = 1
const SESSION_MAGIC = Buffer.from('TBBARSVCRECOVERYAUTH', 'ascii')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_SESSION_BYTES = 16 * 1024

interface StoredSession {
  readonly schema: 1
  readonly project_origin: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly auth_user_id: string
  readonly email: string
  readonly local_owner_staff_id: string
  readonly binding_id: string
  readonly verified_at: string
  readonly refresh_token: string
  readonly updated_at: string
  readonly purpose?: 'licence'
  readonly device_id?: string
}

export type LicenceSessionPurpose = { readonly purpose: 'licence'; readonly deviceId: string }

function assertPurpose(purpose?: LicenceSessionPurpose): void {
  if (purpose && (purpose.purpose !== 'licence' || !UUID.test(purpose.deviceId))) throw new Error('A paired device is required for licence storage.')
}

function sameScope(left: CloudRecoveryScopeV1, right: CloudRecoveryScopeV1): boolean {
  return left.business_id === right.business_id && left.authority_id === right.authority_id
    && left.authority_epoch === right.authority_epoch
}

function scopeValid(scope: CloudRecoveryScopeV1): boolean {
  return UUID.test(scope.business_id) && UUID.test(scope.authority_id)
    && Number.isSafeInteger(scope.authority_epoch) && scope.authority_epoch >= 0
}

function fileName(scope: CloudRecoveryScopeV1): string {
  const digest = createHash('sha256').update(`${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}`).digest('hex')
  return `${digest}.session.enc`
}

function deriveKey(config: ServiceConfig, scope: CloudRecoveryScopeV1, authUserId: string, salt: Buffer, purpose?: LicenceSessionPurpose): Buffer {
  if (!config.backup.keyConfigured || !config.backup.keyFile) throw new Error('The service-owned backup key is unavailable for the protected recovery-account store.')
  const key = loadEncryptionKey({ keyFile: config.backup.keyFile })
  try {
    return Buffer.from(hkdfSync('sha256', key.material, salt,
      Buffer.from(purpose
        ? `bar-local-cloud-sync-licence-session-v1:${purpose.deviceId}:${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}:${authUserId}`
        : `bar-local-cloud-recovery-owner-session-v1:${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}:${authUserId}`, 'utf8'), 32))
  } finally { key.material.fill(0) }
}

function validateStored(value: unknown, scope: CloudRecoveryScopeV1, projectOrigin: string, purpose?: LicenceSessionPurpose): StoredSession {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The protected recovery-account record is malformed.')
  const row = value as Record<string, unknown>
  const keys = ['schema', 'project_origin', 'business_id', 'authority_id', 'authority_epoch', 'auth_user_id', 'email', 'local_owner_staff_id', 'binding_id', 'verified_at', 'refresh_token', 'updated_at'].sort()
  if (purpose) keys.push('purpose', 'device_id')
  keys.sort()
  if (Object.keys(row).sort().join('|') !== keys.join('|') || row.schema !== SESSION_SCHEMA
    || (purpose && (row.purpose !== 'licence' || row.device_id !== purpose.deviceId))
    || row.project_origin !== projectOrigin || row.business_id !== scope.business_id
    || row.authority_id !== scope.authority_id || row.authority_epoch !== scope.authority_epoch
    || typeof row.auth_user_id !== 'string' || !UUID.test(row.auth_user_id)
    || typeof row.local_owner_staff_id !== 'string' || !UUID.test(row.local_owner_staff_id)
    || typeof row.binding_id !== 'string' || !UUID.test(row.binding_id)
    || typeof row.email !== 'string' || row.email.length > 254 || !EMAIL.test(row.email)
    || typeof row.refresh_token !== 'string' || row.refresh_token.length < 16 || row.refresh_token.length > 8192
    || typeof row.verified_at !== 'string' || !Number.isFinite(Date.parse(row.verified_at))
    || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new Error('The protected recovery-account record does not match its exact Bar owner or recovery project.')
  }
  return row as unknown as StoredSession
}

async function ensureProtectedDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)).toLowerCase() !== path.resolve(directory).toLowerCase()) {
    throw new Error('The service-owned cloud recovery credential directory is linked or unavailable.')
  }
}

/** Service-identity key-file ACL plus per-scope AES-GCM. No token is written to env, argv, logs or database. */
export interface CloudRecoveryServiceSessionStoreV1 {
  read(scope: CloudRecoveryScopeV1): Promise<StoredSession | null>
  enroll(input: {
    scope: CloudRecoveryScopeV1
    accessToken: string
    refreshToken: string
    ownerBinding: CloudRecoveryOwnerBindingV1
    email: string
  }): Promise<void>
  rotate(scope: CloudRecoveryScopeV1, authUserId: string, refreshToken: string): Promise<void>
  clear(scope: CloudRecoveryScopeV1, authUserId?: string): Promise<void>
}

export function createCloudRecoveryServiceSessionStore(config: ServiceConfig, purpose?: LicenceSessionPurpose): CloudRecoveryServiceSessionStoreV1 {
  assertPurpose(purpose)
  const directory = purpose ? path.join(config.backup.dir, 'cloud-sync', 'licence-sessions', purpose.deviceId)
    : path.join(config.backup.dir, 'cloud-recovery', 'owner-sessions')
  const projectOrigin = config.cloudRecovery.projectOrigin
  const publishableKey = config.cloudRecovery.publishableKey
  const fileFor = (scope: CloudRecoveryScopeV1) => path.join(directory, fileName(scope))

  const read = async (scope: CloudRecoveryScopeV1): Promise<StoredSession | null> => {
    if (!scopeValid(scope) || !projectOrigin) return null
    const root = await lstat(directory).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error))
    if (!root) return null
    if (!root.isDirectory() || root.isSymbolicLink() || (await realpath(directory)).toLowerCase() !== path.resolve(directory).toLowerCase()) {
      throw new Error('The service-owned cloud recovery credential directory is linked or unavailable.')
    }
    const file = fileFor(scope)
    const info = await lstat(file).catch(error => (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(error))
    if (!info) return null
    if (!info.isFile() || info.isSymbolicLink() || info.size < SESSION_MAGIC.length + 16 + 16 + 12 + 16 + 1 || info.size > MAX_SESSION_BYTES + 128) {
      throw new Error('The protected recovery-account record is linked or malformed; no session was loaded.')
    }
    const handle = await open(file, 'r')
    let bytes: Buffer
    try {
      const openedInfo = await handle.stat()
      if (!openedInfo.isFile() || openedInfo.size !== info.size || openedInfo.size > MAX_SESSION_BYTES + 128) {
        throw new Error('The protected recovery-account record changed while it was being read.')
      }
      bytes = await handle.readFile()
    } finally { await handle.close() }
    if (!bytes.subarray(0, SESSION_MAGIC.length).equals(SESSION_MAGIC)) throw new Error('The protected recovery-account record has an unsupported format.')
    const rawUserId = bytes.subarray(SESSION_MAGIC.length, SESSION_MAGIC.length + 16).toString('hex')
    const userId = `${rawUserId.slice(0,8)}-${rawUserId.slice(8,12)}-${rawUserId.slice(12,16)}-${rawUserId.slice(16,20)}-${rawUserId.slice(20)}`
    const headerLength = SESSION_MAGIC.length + 16 + 16 + 12
    const salt = bytes.subarray(SESSION_MAGIC.length + 16, SESSION_MAGIC.length + 32)
    const nonce = bytes.subarray(SESSION_MAGIC.length + 32, headerLength)
    const tag = bytes.subarray(bytes.length - 16)
    const ciphertext = bytes.subarray(headerLength, bytes.length - 16)
    const key = deriveKey(config, scope, userId, salt, purpose)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce)
      decipher.setAAD(Buffer.from(`${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}:${userId}`, 'utf8'))
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      try { return validateStored(JSON.parse(plaintext.toString('utf8')), scope, projectOrigin, purpose) }
      finally { plaintext.fill(0) }
    } catch { throw new Error('The protected recovery-account record failed authentication. Preserve it and sign in again.') }
    finally { key.fill(0) }
  }

  const write = async (record: StoredSession): Promise<void> => {
    await ensureProtectedDirectory(directory)
    const scope = { business_id: record.business_id, authority_id: record.authority_id, authority_epoch: record.authority_epoch }
    const userIdBytes = Buffer.from(record.auth_user_id.replaceAll('-', ''), 'hex')
    const salt = randomBytes(16)
    const nonce = randomBytes(12)
    const key = deriveKey(config, scope, record.auth_user_id, salt, purpose)
    const plaintext = Buffer.from(JSON.stringify(record), 'utf8')
    if (plaintext.length > MAX_SESSION_BYTES) throw new Error('The protected recovery-account record exceeds its size limit.')
    try {
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(`${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}:${record.auth_user_id}`, 'utf8'))
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const bytes = Buffer.concat([SESSION_MAGIC, userIdBytes, salt, nonce, encrypted, cipher.getAuthTag()])
      const target = fileFor(scope)
      const temporary = `${target}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`
      const handle = await open(temporary, 'wx', 0o600)
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      try { await rename(temporary, target) } catch (error) { await rm(temporary, { force: true }); throw error }
    } finally { key.fill(0); plaintext.fill(0) }
  }

  return Object.freeze({
    read,
    async enroll(input: {
      scope: CloudRecoveryScopeV1
      accessToken: string
      refreshToken: string
      ownerBinding: CloudRecoveryOwnerBindingV1
      email: string
    }) {
      if (purpose && (!cloudSyncLicenceProject(config) || !['full', 'licence_only'].includes(config.networkPolicy))) {
        throw new Error('Licence enrollment is disabled or unconfigured.')
      }
      if (!scopeValid(input.scope) || !projectOrigin || !publishableKey || !JWT.test(input.accessToken)
        || typeof input.refreshToken !== 'string' || input.refreshToken.length < 16 || input.refreshToken.length > 8192
        || !EMAIL.test(input.email) || input.email.length > 254) throw new Error('The verified local owner, recovery account and exact Bar scope are required.')
      const binding = input.ownerBinding
      if (!binding || binding.status !== 'verified' || binding.contract_version !== 1
        || !sameScope(binding, input.scope) || binding.auth_email_verified !== true
        || !UUID.test(binding.auth_user_id) || !UUID.test(binding.local_owner_staff_id)
        || !UUID.test(binding.binding_id) || !Number.isFinite(Date.parse(binding.verified_at))) {
        throw new Error('A verified owner-link receipt for this recovery account and exact Bar is required.')
      }
      if (binding.local_owner_staff_id !== input.ownerBinding.local_owner_staff_id
        || !await assertCurrentOwner(config, input.scope, binding.local_owner_staff_id)) {
        throw new Error('The linked local owner is no longer active for this exact Bar authority.')
      }
      const authResponse = await fetch(new URL('/auth/v1/user', projectOrigin), {
        headers: { authorization: `Bearer ${input.accessToken}`, apikey: publishableKey },
        redirect: 'manual', signal: AbortSignal.timeout(config.cloudRecovery.requestTimeoutMs)
      })
      if (!authResponse.ok || authResponse.url && authResponse.url !== new URL('/auth/v1/user', projectOrigin).toString()) throw new Error('The recovery account identity could not be verified against the configured project.')
      const authUser = await boundedJson(authResponse, 64 * 1024)
      if (authUser.id !== binding.auth_user_id || typeof authUser.email !== 'string'
        || authUser.email.trim().toLowerCase() !== input.email.trim().toLowerCase()
        || typeof authUser.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(authUser.email_confirmed_at))) {
        throw new Error('The recovery session is not the verified account linked to this local Bar owner.')
      }
      if (purpose) {
        const verified = await verifyCloudSyncLicenceLink(config, input.scope, input.accessToken, binding.local_owner_staff_id)
        if (!verified || verified.binding_id !== binding.binding_id || verified.auth_user_id !== binding.auth_user_id) {
          throw new Error('The licence receiver did not confirm this exact owner link.')
        }
      } else {
        const status = await requestCloudRecoveryStatus({ projectOrigin, publishableKey,
          timeoutMs: config.cloudRecovery.requestTimeoutMs, jwt: input.accessToken, scope: input.scope })
        if (status.owner_link !== 'verified' || status.business_id !== input.scope.business_id
          || status.authority_id !== input.scope.authority_id || status.authority_epoch !== input.scope.authority_epoch) {
          throw new Error('The recovery receiver did not confirm the owner link for this exact Bar scope.')
        }
      }
      await write(validateStored({ schema: SESSION_SCHEMA, project_origin: projectOrigin,
        business_id: input.scope.business_id, authority_id: input.scope.authority_id,
        authority_epoch: input.scope.authority_epoch, auth_user_id: binding.auth_user_id,
        email: input.email.trim().toLowerCase(), local_owner_staff_id: binding.local_owner_staff_id,
        binding_id: binding.binding_id, verified_at: binding.verified_at,
        refresh_token: input.refreshToken, updated_at: new Date().toISOString(),
        ...(purpose ? { purpose: 'licence', device_id: purpose.deviceId } : {})
      }, input.scope, projectOrigin, purpose))
    },
    async rotate(scope: CloudRecoveryScopeV1, authUserId: string, refreshToken: string) {
      const current = await read(scope)
      if (!current || current.auth_user_id !== authUserId || typeof refreshToken !== 'string'
        || refreshToken.length < 16 || refreshToken.length > 8192) throw new Error('The protected recovery session changed; sign in and verify the owner link again.')
      await write(Object.freeze({ ...current, refresh_token: refreshToken, updated_at: new Date().toISOString() }))
    },
    async clear(scope: CloudRecoveryScopeV1, authUserId?: string) {
      if (!scopeValid(scope)) throw new Error('The exact Bar authority scope is required to clear a recovery session.')
      const file = fileFor(scope)
      const current = await read(scope)
      if (!current || authUserId && current.auth_user_id !== authUserId) return
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('A protected recovery-account record is linked; it was not removed.')
      await rm(file)
    }
  })
}

async function boundedJson(response: Response, maxBytes: number): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error('The recovery account response is empty.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytesRead = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytesRead += value.byteLength
      if (bytesRead > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('The recovery account response exceeded its size limit.')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), bytesRead)
  const value: unknown = JSON.parse(bytes.toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The recovery account response is malformed.')
  return value as Record<string, unknown>
}

/** Refresh tokens remain in the service identity's protected, scope-bound file and memory only. */
export interface CloudRecoveryServiceSessionProviderV1 {
  readonly store: CloudRecoveryServiceSessionStoreV1
  getVerifiedOwnerSession(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryOwnerSessionV1 | null>
  getStatus(scope: CloudRecoveryScopeV1): Promise<{ signed_in: boolean; email?: string; user_id?: string; binding_id?: string; local_owner_staff_id?: string }>
}

export function createCloudRecoveryServiceSessionProvider(config: ServiceConfig, purpose?: LicenceSessionPurpose): CloudRecoveryServiceSessionProviderV1 {
  const store = createCloudRecoveryServiceSessionStore(config, purpose)
  return Object.freeze({
    store,
    async getStatus(scope: CloudRecoveryScopeV1) {
      if (!config.cloudRecovery.projectOrigin || !config.cloudRecovery.publishableKey) return { signed_in: false }
      const stored = await store.read(scope)
      return stored ? { signed_in: true, email: stored.email, user_id: stored.auth_user_id, binding_id: stored.binding_id, local_owner_staff_id: stored.local_owner_staff_id } : { signed_in: false }
    },
    async getVerifiedOwnerSession(scope: CloudRecoveryScopeV1) {
      if (purpose && (!cloudSyncLicenceProject(config) || !['full', 'licence_only'].includes(config.networkPolicy))) return null
      const origin = config.cloudRecovery.projectOrigin
      const key = config.cloudRecovery.publishableKey
      if (!origin || !key || !scopeValid(scope)) return null
      const stored = await store.read(scope)
      if (!stored || stored.project_origin !== origin) return null
      if (!await assertCurrentOwner(config, scope, stored.local_owner_staff_id)) return null
      const endpoint = new URL('/auth/v1/token?grant_type=refresh_token', origin)
      const response = await fetch(endpoint, {
        method: 'POST', headers: { apikey: key, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: stored.refresh_token }),
        redirect: 'manual', signal: AbortSignal.timeout(config.cloudRecovery.requestTimeoutMs)
      })
      if (!response.ok || response.url && response.url !== endpoint.toString()) throw new Error('The protected recovery account could not refresh against its configured project.')
      const value = await boundedJson(response, 64 * 1024)
      const user = value.user && typeof value.user === 'object' && !Array.isArray(value.user) ? value.user as Record<string, unknown> : null
      const accessToken = typeof value.access_token === 'string' ? value.access_token : ''
      const nextRefreshToken = typeof value.refresh_token === 'string' ? value.refresh_token : ''
      const expiresIn = Number(value.expires_in)
      if (!user || user.id !== stored.auth_user_id || typeof user.email !== 'string'
        || user.email.trim().toLowerCase() !== stored.email || typeof user.email_confirmed_at !== 'string'
        || !Number.isFinite(Date.parse(user.email_confirmed_at)) || !JWT.test(accessToken)
        || nextRefreshToken.length < 16 || nextRefreshToken.length > 8192
        || !Number.isSafeInteger(expiresIn) || expiresIn < 60 || expiresIn > 86400) {
        await store.clear(scope, stored.auth_user_id)
        throw new Error('The recovery account no longer matches the verified owner link. Sign in and link the correct account again.')
      }
      // The auth server may invalidate the previous refresh token immediately.
      // Persist its replacement only after the returned identity is verified,
      // so a transient link-check failure can be retried without losing it.
      await store.rotate(scope, stored.auth_user_id, nextRefreshToken)
      const linked = purpose
        ? await verifyCloudSyncLicenceLink(config, scope, accessToken, stored.local_owner_staff_id)
        : await requestCloudRecoveryStatus({ projectOrigin: origin, publishableKey: key,
          timeoutMs: config.cloudRecovery.requestTimeoutMs, jwt: accessToken, scope })
      const verified = purpose ? !!linked && 'binding_id' in linked && linked.binding_id === stored.binding_id && linked.auth_user_id === stored.auth_user_id
        : !!linked && 'owner_link' in linked && linked.owner_link === 'verified' && linked.business_id === scope.business_id
          && linked.authority_id === scope.authority_id && linked.authority_epoch === scope.authority_epoch
      if (!verified) {
        await store.clear(scope, stored.auth_user_id)
        throw new Error('The recovery receiver no longer verifies this owner link for the active Bar scope.')
      }
      return Object.freeze({ jwt: accessToken, auth_user_id: stored.auth_user_id,
        auth_email_verified: true, owner_link_verified: true,
        local_owner_staff_id: stored.local_owner_staff_id, business_id: scope.business_id,
        authority_id: scope.authority_id, authority_epoch: scope.authority_epoch })
    }
  })
}

export async function assertCurrentOwner(config: ServiceConfig, scope: CloudRecoveryScopeV1, staffId: string): Promise<boolean> {
  if (!config.replication.adminDatabaseUrl || !config.replication.pgDataDir) return false
  const client = new pg.Client({ connectionString: config.replication.adminDatabaseUrl,
    connectionTimeoutMillis: 10000, application_name: 'bar-local-cloud-recovery-session' })
  try {
    await client.connect()
    const identity = (await client.query(`SELECT current_setting('data_directory') AS directory,
      current_setting('port')::int AS port, current_setting('server_version_num')::int AS version,
      a.business_id::text, a.authority_id::text, a.authority_epoch::bigint
      FROM bar_local.authority a WHERE a.singleton`)).rows[0] as Record<string, unknown> | undefined
    if (!identity || path.resolve(String(identity.directory)).toLowerCase() !== path.resolve(config.replication.pgDataDir).toLowerCase()
      || Number(identity.port) !== config.db.port || Number(identity.version) < 170000 || Number(identity.version) >= 180000
      || identity.business_id !== scope.business_id || identity.authority_id !== scope.authority_id
      || Number(identity.authority_epoch) !== scope.authority_epoch) return false
    const owner = (await client.query(`SELECT id::text FROM bar_local.staff
      WHERE id=$1::uuid AND business_id=$2::uuid AND role='owner' AND status='active'`,
    [staffId, scope.business_id])).rows[0] as Record<string, unknown> | undefined
    return owner?.id === staffId
  } finally { await client.end().catch(() => undefined) }
}
