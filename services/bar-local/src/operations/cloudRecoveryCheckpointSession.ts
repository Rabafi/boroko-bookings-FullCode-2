import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Pool } from '../pg.js'
import type { ServiceConfig } from '../config.js'
import { loadEncryptionKey } from './backup.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import { seal, unseal } from '../ownerCrypto.js'
import type { CheckpointSession } from './deviceRecoveryCheckpoint.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TOKEN = /^[0-9a-f]{64}$/
const MAX_TTL_SECONDS = 604800
const REFRESH_BEFORE_MS = 24 * 60 * 60_000

interface SavedCheckpointSession {
  readonly version: 1
  readonly token: string
  readonly session_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly outlet_id: string
  readonly device_id: string
  readonly expires_at: string
}

export interface CheckpointSessionStatus {
  readonly enabled: boolean
  readonly expires_at: string | null
  readonly outlet_id: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')
const validSaved = (value: unknown): value is SavedCheckpointSession => {
  if (!isRecord(value) || value.version !== 1 || !TOKEN.test(String(value.token))
    || !UUID.test(String(value.session_id)) || !UUID.test(String(value.business_id))
    || !UUID.test(String(value.authority_id)) || !UUID.test(String(value.outlet_id))
    || !UUID.test(String(value.device_id)) || !Number.isSafeInteger(value.authority_epoch)
    || Number(value.authority_epoch) < 1 || typeof value.expires_at !== 'string'
    || !Number.isFinite(Date.parse(value.expires_at))) return false
  return true
}

/**
 * Protected local record for the owner-enabled automatic recovery session.
 * The bearer token is sealed with the separately held backup key; only its
 * SHA-256 hash is sent to PostgreSQL. The record is Bar/authority scoped.
 */
export function createCheckpointSessionStore(config: ServiceConfig): {
  read: () => Promise<SavedCheckpointSession | null>
  write: (value: SavedCheckpointSession) => Promise<void>
  clear: () => Promise<void>
} {
  const directory = path.join(config.backup.dir, 'cloud-recovery')
  const file = path.join(directory, 'checkpoint-session.bin')
  const master = (): string => {
    const key = loadEncryptionKey({ keyFile: config.backup.keyFile, env: process.env })
    try {
      // Domain-separate from recovery-package sealing that uses the same key.
      return createHash('sha256').update('bar-local-checkpoint-session-v1').update(key.material).digest('hex')
    } finally { key.material.fill(0) }
  }
  const assertDirectory = async (): Promise<void> => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const info = await lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()
      || (await realpath(directory)).toLowerCase() !== path.resolve(directory).toLowerCase()) {
      throw new Error('The private recovery session folder is linked or does not resolve to its own protected folder.')
    }
  }
  return {
    async read() {
      let info
      try { info = await lstat(file) } catch (error) {
        if ((error as { code?: string })?.code === 'ENOENT') return null
        throw error
      }
      if (!info.isFile() || info.isSymbolicLink() || info.size < 29 || info.size > 16384) return null
      try {
        const value: unknown = unseal(await readFile(file, 'utf8'), master())
        return validSaved(value) ? value : null
      } catch { return null }
    },
    async write(value) {
      if (!validSaved(value)) throw new Error('The recovery session record is incomplete.')
      await assertDirectory()
      const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`
      await writeFile(temporary, seal(value, master()), { mode: 0o600, flag: 'wx' })
      await rename(temporary, file)
    },
    async clear() {
      try { await unlink(file) } catch (error) { if ((error as { code?: string })?.code !== 'ENOENT') throw error }
    }
  }
}

export interface CheckpointSessionProvider {
  get(scope: CloudRecoveryScopeV1): Promise<CheckpointSession | null>
  enable(input: { staffId: string; deviceId: string; outletId: string; ttlSeconds?: number }): Promise<CheckpointSessionStatus>
  disable(): Promise<CheckpointSessionStatus>
  status(scope: CloudRecoveryScopeV1): Promise<CheckpointSessionStatus>
}

/**
 * Owner-enabled, scoped, expiring and revocable checkpoint session for the
 * unattended recovery scheduler. It reuses the service's existing session SQL;
 * it creates no new authorization path and never reads another operator's
 * session credential.
 */
export function createCheckpointSessionProvider(options: {
  readonly config: ServiceConfig
  readonly pool: Pool
  readonly store: ReturnType<typeof createCheckpointSessionStore>
  readonly now?: () => Date
}): CheckpointSessionProvider {
  const now = options.now ?? (() => new Date())
  const readAuthority = async (): Promise<{ business_id: string; authority_id: string; authority_epoch: number } | null> => {
    const result = await options.pool.query<Record<string, unknown>>(
      'SELECT business_id::text AS business_id, authority_id::text AS authority_id, authority_epoch::bigint::text AS authority_epoch FROM bar_local.authority WHERE singleton')
    const row = result.rows[0]
    const businessId = typeof row?.business_id === 'string' ? row.business_id : ''
    const authorityId = typeof row?.authority_id === 'string' ? row.authority_id : ''
    const epoch = Number(row?.authority_epoch)
    return UUID.test(businessId) && UUID.test(authorityId) && Number.isSafeInteger(epoch) && epoch > 0
      ? { business_id: businessId, authority_id: authorityId, authority_epoch: epoch } : null
  }
  const activeFor = async (scope: CloudRecoveryScopeV1): Promise<SavedCheckpointSession | null> => {
    const saved = await options.store.read()
    if (!saved || saved.business_id !== scope.business_id || saved.authority_id !== scope.authority_id
      || saved.authority_epoch !== scope.authority_epoch || Date.parse(saved.expires_at) <= now().getTime()) return null
    return saved
  }
  const statusOf = (saved: SavedCheckpointSession | null): CheckpointSessionStatus => ({
    enabled: saved !== null,
    expires_at: saved?.expires_at ?? null,
    outlet_id: saved?.outlet_id ?? null
  })
  return {
    async get(scope) {
      const saved = await activeFor(scope)
      if (!saved) return null
      // Extend with the same token hash: no rotation window in which the saved
      // credential and the database would disagree.
      if (Date.parse(saved.expires_at) - now().getTime() < REFRESH_BEFORE_MS) {
        try {
          const hash = tokenHash(saved.token)
          const result = await options.pool.query<{ result: unknown }>(
            'SELECT bar_local.service_refresh_session($1::text,$2::uuid,$3::text,$4::integer) AS result',
            [hash, saved.device_id, hash, MAX_TTL_SECONDS])
          const refreshed = isRecord(result.rows[0]?.result) ? result.rows[0].result : null
          const expiresAt = typeof refreshed?.expires_at === 'string' ? refreshed.expires_at : ''
          if (Number.isFinite(Date.parse(expiresAt))) await options.store.write({ ...saved, expires_at: expiresAt })
        } catch { /* keep the still-valid saved session; it will be renewed or expire */ }
      }
      return {
        tokenHash: tokenHash(saved.token),
        deviceId: saved.device_id,
        context: { business_id: saved.business_id, outlet_id: saved.outlet_id, device_id: saved.device_id }
      }
    },
    async enable(input) {
      if (!UUID.test(input.staffId) || !UUID.test(input.deviceId) || !UUID.test(input.outletId)) {
        throw new Error('A verified owner, device and outlet are required for automatic protection.')
      }
      const authority = await readAuthority()
      if (!authority) throw new Error('The current Bar authority could not be verified for automatic protection.')
      const existing = await options.store.read()
      if (existing) {
        const stillActive = Date.parse(existing.expires_at) > now().getTime()
        if (stillActive && existing.business_id === authority.business_id
          && existing.authority_id === authority.authority_id && existing.authority_epoch === authority.authority_epoch) {
          return statusOf(existing)
        }
        // Expired or from another authority epoch: the old row is left for
        // expiry/revocation; never reuse its token.
        await options.store.clear()
      }
      const token = randomBytes(32).toString('hex')
      const ttl = Math.min(MAX_TTL_SECONDS, Math.max(60, Number(input.ttlSeconds) || MAX_TTL_SECONDS))
      const result = await options.pool.query<{ result: unknown }>(
        'SELECT bar_local.service_create_session($1::uuid,$2::uuid,$3::uuid,$4::text,$5::integer) AS result',
        [input.staffId, input.deviceId, input.outletId, tokenHash(token), ttl])
      const created = isRecord(result.rows[0]?.result) ? result.rows[0].result : null
      const sessionId = typeof created?.session_id === 'string' ? created.session_id : ''
      const expiresAt = typeof created?.expires_at === 'string' ? created.expires_at : ''
      if (!UUID.test(sessionId) || !Number.isFinite(Date.parse(expiresAt))) {
        throw new Error('The local service did not confirm the automatic recovery session.')
      }
      const saved: SavedCheckpointSession = { version: 1, token, session_id: sessionId, business_id: authority.business_id,
        authority_id: authority.authority_id, authority_epoch: authority.authority_epoch,
        outlet_id: input.outletId, device_id: input.deviceId, expires_at: expiresAt }
      await options.store.write(saved)
      return statusOf(saved)
    },
    async disable() {
      const saved = await options.store.read()
      if (!saved) return statusOf(null)
      try {
        await options.pool.query('SELECT bar_local.service_revoke_session($1::text,$2::uuid,$3::uuid)',
          [tokenHash(saved.token), saved.device_id, saved.session_id])
      } catch (error) {
        // Keep the record when revocation is not confirmed; the operator can
        // retry, and the session expires on its own.
        throw error
      }
      await options.store.clear()
      return statusOf(null)
    },
    async status(scope) {
      const saved = await options.store.read()
      if (!saved || saved.business_id !== scope.business_id || saved.authority_id !== scope.authority_id
        || saved.authority_epoch !== scope.authority_epoch) return statusOf(null)
      return statusOf(Date.parse(saved.expires_at) > now().getTime() ? saved : null)
    }
  }
}
