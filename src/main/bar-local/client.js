// @ts-check

import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { createHash, createPublicKey, randomUUID, verify as verifyRecoverySignature } from 'node:crypto'
import {
  AUTHORITY_MODES,
  BarLocalAdapterError,
  createAuthorityRouter,
  isLoopbackHostname,
  normalizeFingerprint,
  requireInteger,
  requireString,
  requireUuid,
  validateServiceEndpoint
} from './authority.js'
import {
  INTENT_STATES,
  approvalHashForEnvelope,
  assertCommandEnvelope,
  openIntentJournal,
  payloadHashForEnvelope
} from './intents.js'
import { checkCartAgainstSnapshot, loadCatalogueSnapshot } from './catalogue.js'
import { resolveLocalBarStaffId } from './sessionStaffIdentity.js'

const PUBLIC_RECOVERY_URL = import.meta.env?.VITE_SUPABASE_URL
const PUBLIC_RECOVERY_KEY = import.meta.env?.VITE_SUPABASE_KEY
const PUBLIC_RECOVERY_TIMEOUT_MS = 15000
const PUBLIC_RECOVERY_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const PUBLIC_RECOVERY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** @typedef {{access_token:string,refresh_token:string,expires_at:number,user_id:string,email:string}} PublicRecoveryAuthSession */

/** @returns {{origin: string, key: string}} */
function publicRecoveryProject() {
  if (typeof PUBLIC_RECOVERY_URL !== 'string' || typeof PUBLIC_RECOVERY_KEY !== 'string' || !PUBLIC_RECOVERY_KEY.trim()) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_UNAVAILABLE', 'This application build has no trusted Supabase recovery project configured.')
  }
  let project
  try { project = new URL(PUBLIC_RECOVERY_URL) } catch {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_UNAVAILABLE', 'The application recovery project configuration is invalid.')
  }
  if (project.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(project.hostname)
    || (project.pathname !== '/' && project.pathname !== '') || project.search || project.hash || project.username || project.password) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_UNAVAILABLE', 'The configured application project cannot be used as a trusted cloud-recovery receiver.')
  }
  return { origin: project.origin, key: PUBLIC_RECOVERY_KEY.trim() }
}

/** @param {unknown} value @returns {Record<string, unknown>|null} */
function recoveryRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

/** @param {unknown} value */
function recoveryTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value))
}

/** @param {Record<string, unknown>} value @param {readonly string[]} expected */
function recoveryExactKeys(value, expected) {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index])
}

/** @param {unknown} value @returns {string} */
function recoveryCanonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(recoveryCanonicalJson).join(',')}]`
  const record = /** @type {Record<string, unknown>} */ (value)
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${recoveryCanonicalJson(record[key])}`).join(',')}}`
}

/** @param {unknown} value @returns {bigint|null} */
function recoveryLsn(value) {
  if (typeof value !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(value)) return null
  const [high, low] = value.split('/')
  try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
}

/** @param {unknown} value @param {unknown} fingerprint @returns {import('node:crypto').KeyObject} */
function recoveryAuthorityKey(value, fingerprint) {
  if (typeof value !== 'string' || value.length > 256 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
    || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'The recovery service did not return a valid Bar authority signing identity.')
  }
  const raw = Buffer.from(value, 'base64')
  if (raw.length !== 32 || raw.toString('base64') !== value) throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'The Bar authority signing key has an unsupported format.')
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw])
  if (createHash('sha256').update(spki).digest('hex') !== fingerprint) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'The Bar authority key fingerprint does not match its public key.')
  }
  try { return createPublicKey({ key: spki, format: 'der', type: 'spki' }) } catch {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'The Bar authority public key could not be read.')
  }
}

/** Read a bounded response without trusting Content-Length or renderer inputs. */
/** @param {Response} response @param {string} requestUrl @returns {Promise<unknown>} */
async function readPublicRecoveryJson(response, requestUrl) {
  if (response.url && response.url !== requestUrl) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_REDIRECT', 'The recovery service redirected an authenticated request. Sign-in details were not forwarded.')
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > PUBLIC_RECOVERY_MAX_RESPONSE_BYTES) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_TOO_LARGE', 'The recovery service response exceeds its safe size limit.')
  }
  if (!response.body) throw new BarLocalAdapterError('CLOUD_RECOVERY_INVALID_RESPONSE', 'The recovery service returned no response body.')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > PUBLIC_RECOVERY_MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_TOO_LARGE', 'The recovery service response exceeds its safe size limit.')
      }
      chunks.push(Buffer.from(value))
    }
  } finally { reader.releaseLock() }
  let payload
  try { payload = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_INVALID_RESPONSE', 'The recovery service returned unreadable data.')
  }
  if (!response.ok) {
    const body = recoveryRecord(payload)
    const error = recoveryRecord(body?.error) ?? body
    const description = typeof error?.message === 'string' ? error.message : (typeof error?.error_description === 'string' ? error.error_description : '')
    const message = description.slice(0, 500)
    const code = typeof error?.code === 'string' ? error.code.slice(0, 80) : (typeof error?.error === 'string' ? error.error.slice(0, 80) : 'CLOUD_RECOVERY_REQUEST_FAILED')
    throw new BarLocalAdapterError(code, message || `The recovery service request failed (HTTP ${response.status}).`)
  }
  return payload
}

function assertPublicRecoveryTransportAvailable() {
  // This client is retained for local session compatibility. Public requests
  // from commissioned Bar must be implemented in the Cloud Sync worker.
  throw new BarLocalAdapterError('NETWORK_POLICY', 'Direct public recovery exchange is unavailable. Use signed licence import or local recovery until Cloud Sync supports this action.')
}

/** @param {string} pathname @param {{token?: string, body?: unknown, query?: Record<string,string>}} [options] @returns {Promise<unknown>} */
async function publicRecoveryFetch(pathname, { token, body, query } = {}) {
  assertPublicRecoveryTransportAvailable()
  const project = publicRecoveryProject()
  const target = new URL(pathname, `${project.origin}/`)
  if (query) for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value)
  const headers = { apikey: project.key, 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PUBLIC_RECOVERY_TIMEOUT_MS)
  try {
    const response = await fetch(target, {
      method: 'POST', headers, body: JSON.stringify(body ?? {}), redirect: 'manual', signal: controller.signal
    })
    return await readPublicRecoveryJson(response, target.toString())
  } catch (error) {
    if (error instanceof BarLocalAdapterError) throw error
    const message = error?.name === 'AbortError'
      ? 'The cloud-recovery request timed out. Check the internet connection and retry.'
      : 'The configured cloud-recovery service could not be reached. Local Bar trading and the saved offline recovery kit are unchanged.'
    throw new BarLocalAdapterError('CLOUD_RECOVERY_UNAVAILABLE', message, { cause: error })
  } finally { clearTimeout(timer) }
}

/**
 * Validate a GoTrue token response into the in-main-only session shape.
 * Used by sign-up/verify so those flows never need a renderer Supabase
 * client (§5 follow-up 1): JWTs are minted and kept in Main only.
 * @param {unknown} result @param {string} email
 * @returns {PublicRecoveryAuthSession}
 */
function publicRecoverySessionFromTokens(result, email) {
  const row = recoveryRecord(result)
  const user = recoveryRecord(row?.user)
  if (!row || !user || typeof row.access_token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(row.access_token)
    || typeof row.refresh_token !== 'string' || row.refresh_token.length < 16 || row.refresh_token.length > 8192
    || !PUBLIC_RECOVERY_UUID.test(String(user.id || '')) || !Number.isSafeInteger(row.expires_in) || Number(row.expires_in) < 60 || Number(row.expires_in) > 86400) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_AUTH_INVALID', 'The recovery account response was incomplete. No recovery access was granted.')
  }
  if (typeof user.email_confirmed_at !== 'string' || !recoveryTimestamp(user.email_confirmed_at)) {
    throw new BarLocalAdapterError('CLOUD_RECOVERY_EMAIL_UNVERIFIED', 'Verify this recovery account email, then sign in again. Matching an email address alone does not grant access to a Bar backup.')
  }
  return {
    access_token: row.access_token,
    refresh_token: row.refresh_token,
    expires_at: Date.now() + Number(row.expires_in) * 1000,
    user_id: user.id,
    email: typeof user.email === 'string' ? user.email.slice(0, 320) : email.trim()
  }
}

/** Fixed-project Supabase Recovery Auth and receiver client; callers keep JWTs in main only. */
export function createPublicBarRecoveryClient() {
  const auth = {
    /** Public receiver configuration is read in main only; JWTs never leave this process. */
    getProjectConfig() {
      return publicRecoveryProject()
    },
    /** @param {unknown} email @param {unknown} password */
    async signIn(email, password) {
      if (typeof email !== 'string' || email.trim().length < 3 || email.trim().length > 320
        || typeof password !== 'string' || password.length < 1 || password.length > 4096) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter the recovery account email and password.')
      }
      const result = await publicRecoveryFetch('/auth/v1/token', {
        body: { email: email.trim(), password }, query: { grant_type: 'password' }
      })
      const row = recoveryRecord(result)
      const user = recoveryRecord(row?.user)
      if (!row || !user || typeof row.access_token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(row.access_token)
        || typeof row.refresh_token !== 'string' || row.refresh_token.length < 16 || row.refresh_token.length > 8192
        || !PUBLIC_RECOVERY_UUID.test(String(user.id || '')) || !Number.isSafeInteger(row.expires_in) || Number(row.expires_in) < 60 || Number(row.expires_in) > 86400) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_AUTH_INVALID', 'The recovery account sign-in response was incomplete. No recovery access was granted.')
      }
      if (typeof user.email_confirmed_at !== 'string' || !recoveryTimestamp(user.email_confirmed_at)) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_EMAIL_UNVERIFIED', 'Verify this recovery account email, then sign in again. Matching an email address alone does not grant access to a Bar backup.')
      }
      const session = {
        access_token: row.access_token,
        refresh_token: row.refresh_token,
        expires_at: Date.now() + Number(row.expires_in) * 1000,
        user_id: user.id,
        email: typeof user.email === 'string' ? user.email.slice(0, 320) : email.trim()
      }
      return session
    },
    /**
     * Create a recovery account in Main (no renderer Supabase client).
     * Returns a validated session when the project issues tokens
     * immediately, otherwise verification-pending state.
     * @param {unknown} email @param {unknown} password
     */
    async signUp(email, password) {
      if (typeof email !== 'string' || email.trim().length < 3 || email.trim().length > 320
        || typeof password !== 'string' || password.length < 12 || password.length > 4096) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter the recovery account email and a password of at least 12 characters.')
      }
      const result = await publicRecoveryFetch('/auth/v1/signup', {
        body: { email: email.trim(), password }
      })
      const row = recoveryRecord(result)
      if (row && typeof row.access_token === 'string') {
        return { state: 'signed_in', session: publicRecoverySessionFromTokens(result, email) }
      }
      const user = recoveryRecord(row?.user) ?? (row && PUBLIC_RECOVERY_UUID.test(String(row.id || '')) ? row : null)
      if (!user || !PUBLIC_RECOVERY_UUID.test(String(user.id || ''))) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_AUTH_INVALID', 'The recovery account sign-up response was incomplete. No recovery access was granted.')
      }
      return { state: 'verification_pending', user_id: user.id }
    },
    /**
     * Verify a signup OTP code in Main; the returned session is persisted
     * by the caller in Main only.
     * @param {unknown} email @param {unknown} code
     */
    async verifyOtp(email, code) {
      if (typeof email !== 'string' || email.trim().length < 3 || email.trim().length > 320
        || typeof code !== 'string' || !/^\d{6,10}$/.test(code.trim())) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter the recovery account email and the verification code from the email.')
      }
      const result = await publicRecoveryFetch('/auth/v1/verify', {
        body: { email: email.trim(), token: code.trim(), type: 'signup' }
      })
      return publicRecoverySessionFromTokens(result, email)
    },
    /** @param {unknown} email */
    async resendVerification(email) {
      if (typeof email !== 'string' || email.trim().length < 3 || email.trim().length > 320) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter the recovery account email.')
      }
      await publicRecoveryFetch('/auth/v1/resend', {
        body: { email: email.trim(), type: 'signup' }
      })
      return { sent: true }
    },
    /** @param {PublicRecoveryAuthSession} session */
    async refresh(session) {
      if (!session || typeof session.refresh_token !== 'string') throw new BarLocalAdapterError('CLOUD_RECOVERY_SIGN_IN_REQUIRED', 'Sign in to the verified recovery account again.')
      const result = await publicRecoveryFetch('/auth/v1/token', {
        body: { refresh_token: session.refresh_token }, query: { grant_type: 'refresh_token' }
      })
      const row = recoveryRecord(result)
      const user = recoveryRecord(row?.user)
      if (!row || !user || user.id !== session.user_id || typeof user.email_confirmed_at !== 'string'
        || !recoveryTimestamp(user.email_confirmed_at) || typeof row.access_token !== 'string'
        || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(row.access_token)
        || typeof row.refresh_token !== 'string' || !Number.isSafeInteger(row.expires_in) || Number(row.expires_in) < 60 || Number(row.expires_in) > 86400) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_EXPIRED', 'The verified recovery sign-in expired. Sign in again before listing backups.')
      }
      return { ...session, access_token: row.access_token, refresh_token: row.refresh_token, expires_at: Date.now() + Number(row.expires_in) * 1000 }
    },
    /** @param {string} token */
    async listOwnedBars(token) {
      const result = await publicRecoveryFetch('/functions/v1/bar-recovery-v1', { token, body: { action: 'list_owned_bars' } })
      const envelope = recoveryRecord(result)
      if (!envelope || !recoveryExactKeys(envelope, ['bars']) || !Array.isArray(envelope.bars) || envelope.bars.length > 100) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_INVALID', 'The recovery service did not return a valid owned-Bar list.')
      }
      const seen = new Set()
      const bars = envelope.bars.map((value, index) => {
        const bar = recoveryRecord(value)
        const keys = ['business_id', 'authority_id', 'authority_epoch', 'last_recoverable_at', 'restore_point_count', 'authority_public_key_b64', 'authority_key_fingerprint']
        if (!bar || !recoveryExactKeys(bar, keys) || !PUBLIC_RECOVERY_UUID.test(String(bar.business_id || ''))
          || !PUBLIC_RECOVERY_UUID.test(String(bar.authority_id || '')) || !Number.isSafeInteger(bar.authority_epoch) || Number(bar.authority_epoch) < 0
          || !(bar.last_recoverable_at === null || recoveryTimestamp(bar.last_recoverable_at))
          || !Number.isSafeInteger(bar.restore_point_count) || Number(bar.restore_point_count) < 0 || Number(bar.restore_point_count) > 1_000_000) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_INVALID', `The recovery service returned an invalid Bar scope at row ${index + 1}.`)
        }
        recoveryAuthorityKey(bar.authority_public_key_b64, bar.authority_key_fingerprint)
        const identity = `${bar.business_id}:${bar.authority_id}:${bar.authority_epoch}`
        if (seen.has(identity)) throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_INVALID', 'The recovery service repeated a Bar authority scope.')
        seen.add(identity)
        return Object.freeze({
          business_id: bar.business_id,
          authority_id: bar.authority_id,
          authority_epoch: bar.authority_epoch,
          last_recoverable_at: bar.last_recoverable_at,
          restore_point_count: bar.restore_point_count,
          authority_public_key_b64: bar.authority_public_key_b64,
          authority_key_fingerprint: bar.authority_key_fingerprint
        })
      })
      return Object.freeze(bars)
    },
    /** @param {string} token @param {Record<string, unknown>} scope */
    async listRestorePoints(token, scope) {
      if (!scope || !PUBLIC_RECOVERY_UUID.test(String(scope.business_id || '')) || !PUBLIC_RECOVERY_UUID.test(String(scope.authority_id || ''))
        || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Select a Bar returned for this verified recovery account.')
      }
      const authorityPublicKey = recoveryAuthorityKey(scope.authority_public_key_b64, scope.authority_key_fingerprint)
      const result = await publicRecoveryFetch('/functions/v1/bar-recovery-v1', {
        token,
        body: { action: 'list_restore_points', business_id: scope.business_id, authority_id: scope.authority_id, authority_epoch: scope.authority_epoch }
      })
      const envelope = recoveryRecord(result)
      if (!envelope || !recoveryExactKeys(envelope, ['restore_points']) || !Array.isArray(envelope.restore_points) || envelope.restore_points.length > 10000) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_RESPONSE_INVALID', 'The recovery service did not return a valid restore-point list.')
      }
      const points = envelope.restore_points.map((value, index) => {
        const item = recoveryRecord(value)
        const receipt = recoveryRecord(item?.receipt)
        const manifest = recoveryRecord(item?.manifest)
        const manifestKeys = ['contract_version', 'format', 'package_id', 'business_id', 'authority_id', 'authority_epoch', 'created_at', 'recoverable_at', 'postgres_major', 'database_name', 'system_identifier', 'encryption', 'objects', 'wal_chain', 'external_assets', 'device_journals', 'pending_operations']
        if (!item || !recoveryExactKeys(item, ['receipt', 'manifest', 'manifest_signature_b64', 'authority_public_key_b64', 'authority_key_fingerprint'])
          || item.authority_public_key_b64 !== scope.authority_public_key_b64 || item.authority_key_fingerprint !== scope.authority_key_fingerprint
          || !receipt || !manifest || !recoveryExactKeys(manifest, manifestKeys)
          || manifest.contract_version !== 1 || manifest.format !== 'bar-local-cloud-recovery'
          || !PUBLIC_RECOVERY_UUID.test(String(manifest.package_id || '')) || manifest.business_id !== scope.business_id
          || manifest.authority_id !== scope.authority_id || manifest.authority_epoch !== scope.authority_epoch
          || !recoveryTimestamp(manifest.created_at) || !recoveryTimestamp(manifest.recoverable_at) || Date.parse(manifest.recoverable_at) > Date.parse(manifest.created_at)
          || !Number.isSafeInteger(manifest.postgres_major) || Number(manifest.postgres_major) < 1
          || typeof manifest.database_name !== 'string' || !manifest.database_name || manifest.database_name.length > 63
          || typeof manifest.system_identifier !== 'string' || !/^\d{1,30}$/.test(manifest.system_identifier)) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has incomplete or mismatched Bar identity evidence.`)
        }
        const encryption = recoveryRecord(manifest.encryption)
        if (!encryption || !recoveryExactKeys(encryption, ['algorithm', 'key_fingerprint', 'key_material_included'])
          || encryption.algorithm !== 'aes-256-gcm' || !/^[a-f0-9]{64}$/.test(String(encryption.key_fingerprint || '')) || encryption.key_material_included !== false
          || !Array.isArray(manifest.objects) || manifest.objects.length < 2 || manifest.objects.length > 500000) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has invalid encryption or object evidence.`)
        }
        const objectIds = new Set()
        const objects = manifest.objects.map((rawObject) => {
          const object = recoveryRecord(rawObject)
          if (!object || !recoveryExactKeys(object, ['object_id', 'kind', 'sha256', 'bytes', 'encrypted'])
            || !PUBLIC_RECOVERY_UUID.test(String(object.object_id || ''))
            || !['database_base', 'wal_segment', 'external_asset', 'device_journal', 'pending_operations'].includes(String(object.kind))
            || !/^[a-f0-9]{64}$/.test(String(object.sha256 || '')) || !Number.isSafeInteger(object.bytes) || Number(object.bytes) < 1 || object.encrypted !== true
            || objectIds.has(String(object.object_id).toLowerCase())) {
            throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} contains invalid encrypted-object evidence.`)
          }
          objectIds.add(String(object.object_id).toLowerCase())
          return object
        })
        if (objects.filter(object => object.kind === 'database_base').length !== 1) throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} does not contain exactly one database base.`)
        for (const [field, kind] of [['external_assets', 'external_asset'], ['device_journals', 'device_journal'], ['pending_operations', 'pending_operations']]) {
          const count = objects.filter(object => object.kind === kind).length
          if (!((manifest[field] === 'complete' && count > 0) || (manifest[field] === 'verified_empty' && count === 0))) {
            throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has incomplete ${field} coverage evidence.`)
          }
        }
        const walChain = recoveryRecord(manifest.wal_chain)
        if (!walChain || !recoveryExactKeys(walChain, ['first_lsn', 'last_lsn', 'segments']) || !Array.isArray(walChain.segments) || walChain.segments.length < 1) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has no complete WAL chain.`)
        }
        let previousEnd = recoveryLsn(walChain.first_lsn)
        const walIds = new Set()
        const walNames = new Set()
        if (previousEnd === null) throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has an invalid WAL start position.`)
        for (const rawSegment of walChain.segments) {
          const segment = recoveryRecord(rawSegment)
          const start = recoveryLsn(segment?.start_lsn)
          const end = recoveryLsn(segment?.end_lsn)
          const objectId = String(segment?.object_id || '').toLowerCase()
          const name = String(segment?.segment_name || '').toUpperCase()
          if (!segment || !recoveryExactKeys(segment, ['object_id', 'segment_name', 'start_lsn', 'end_lsn'])
            || !PUBLIC_RECOVERY_UUID.test(objectId) || !/^[0-9A-F]{24}$/.test(name) || walIds.has(objectId) || walNames.has(name)
            || start === null || end === null || start !== previousEnd || end <= start
            || !objects.some(object => String(object.object_id).toLowerCase() === objectId && object.kind === 'wal_segment')) {
            throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has a discontinuous WAL chain.`)
          }
          previousEnd = end
          walIds.add(objectId)
          walNames.add(name)
        }
        if (previousEnd !== recoveryLsn(walChain.last_lsn) || objects.filter(object => object.kind === 'wal_segment').length !== walIds.size) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has mismatched WAL object coverage.`)
        }
        const ackKeys = ['contract_version', 'status', 'acknowledgement_id', 'package_id', 'business_id', 'authority_id', 'authority_epoch', 'manifest_sha256', 'acknowledged_object_ids', 'recoverable_at', 'chain_integrity_verified', 'coverage_verified', 'key_material_included', 'confirmed_at']
        if (!recoveryExactKeys(receipt, ackKeys) || receipt.contract_version !== 1 || receipt.status !== 'acknowledged'
          || !PUBLIC_RECOVERY_UUID.test(String(receipt.acknowledgement_id || '')) || receipt.package_id !== manifest.package_id
          || receipt.business_id !== scope.business_id || receipt.authority_id !== scope.authority_id || receipt.authority_epoch !== scope.authority_epoch
          || !/^[a-f0-9]{64}$/.test(String(receipt.manifest_sha256 || ''))
          || receipt.manifest_sha256 !== createHash('sha256').update(recoveryCanonicalJson(manifest), 'utf8').digest('hex')
          || receipt.recoverable_at !== manifest.recoverable_at || receipt.chain_integrity_verified !== true || receipt.coverage_verified !== true
          || receipt.key_material_included !== false || !recoveryTimestamp(receipt.confirmed_at) || !Array.isArray(receipt.acknowledged_object_ids)) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} has no matching receiver acknowledgement.`)
        }
        const expectedIds = objects.map(object => String(object.object_id).toLowerCase()).sort()
        const actualIds = receipt.acknowledged_object_ids.map((id) => String(id).toLowerCase())
        if (actualIds.length !== expectedIds.length || actualIds.some(id => !PUBLIC_RECOVERY_UUID.test(id))
          || new Set(actualIds).size !== expectedIds.length || actualIds.sort().some((id, idIndex) => id !== expectedIds[idIndex])) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', `Restore point ${index + 1} acknowledgement does not cover its exact encrypted objects.`)
        }
        const signatureText = item.manifest_signature_b64
        const signature = typeof signatureText === 'string' && signatureText.length <= 128
          ? Buffer.from(signatureText, 'base64')
          : Buffer.alloc(0)
        if (signature.length !== 64 || signature.toString('base64') !== signatureText
          || !verifyRecoverySignature(null, Buffer.from(recoveryCanonicalJson(manifest), 'utf8'), authorityPublicKey, signature)) {
          throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_SIGNATURE_INVALID', `Restore point ${index + 1} is not signed by the selected Bar authority.`)
        }
        return Object.freeze({
          package_id: manifest.package_id,
          recoverable_at: manifest.recoverable_at,
          created_at: manifest.created_at,
          postgres_major: manifest.postgres_major,
          external_assets: manifest.external_assets,
          device_journals: manifest.device_journals,
          pending_operations: manifest.pending_operations,
          object_count: objects.length,
          acknowledgement_id: receipt.acknowledgement_id,
          confirmed_at: receipt.confirmed_at,
          manifest_signature_b64: signatureText
        })
      }).sort((left, right) => Date.parse(right.recoverable_at) - Date.parse(left.recoverable_at))
      return Object.freeze(points)
    }
  }
  return Object.freeze(auth)
}

export const ALLOWED_COMMANDS = Object.freeze(new Set([
  'settings.trading_calendar.set',
  'sale.commit', 'sale.comp', 'terminal.reconcile_no_charge', 'terminal.intent_record', 'sale.return', 'sale.void', 'sale.correct_after_close', 'tab.open', 'tab.add', 'tab.settle', 'tab.transfer',
  'tab.split', 'tab.merge', 'shift.open', 'shift.close', 'drawer.movement', 'cashup.submit', 'cashup.proof.attach',
  'cashup.handover', 'cashup.delegated_handover', 'cashup.review', 'cashup.reopen', 'reports.close.approve', 'staff.pin.change_own', 'stock.receive', 'stock.adjust', 'stock.stocktake', 'stock.waste', 'stock.lot.waste', 'stock.liquor_count', 'stock.unit_conversion.update', 'stock.case.receive', 'stock.lot.release',
  'stock.transfer', 'supplier.upsert', 'supplier_item.set', 'purchase_order.create', 'purchase_order.cancel',
  'purchase_order.receive', 'customer.create', 'customer.profile.update', 'customer.credit.payment', 'voucher.issue',
  'catalogue.upsert', 'catalogue.bar_product.save', 'catalogue.price.batch', 'catalogue.price.reverse', 'catalogue.stock_item.save', 'stock.batch.record', 'stock.count.apply', 'catalogue.availability.set', 'expense.create', 'expense.void', 'accounting.expense.recurring',
  'accounting.account.upsert', 'control.checklist.start', 'control.checklist.item.set',
  'control.incident.log', 'control.incident.resolve', 'workforce.shift.schedule',
  'workforce.shift.cancel', 'workforce.clock.in', 'workforce.clock.out',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out', 'workforce.attendance.repair_clock_out', 'staff.create',
  'staff.status', 'staff.update', 'settings.update', 'outlet.cash_model.update', 'business.profile.update', 'accounting.manual.submit', 'accounting.manual.approve', 'accounting.manual.post', 'accounting.journal.post',
  'accounting.period_close.prepare', 'accounting.period_close.close', 'accounting.period_close.reopen',
  'catalogue.modifier_group.upsert', 'catalogue.modifier_option.upsert',
  'catalogue.product_modifier.set', 'catalogue.recipe.set', 'promotion.upsert',
  'loyalty.program.upsert', 'loyalty.account.enrol', 'loyalty.points.earn',
  'loyalty.points.redeem', 'loyalty.points.adjust', 'workforce.tip.allocate',
  'workforce.tip.payout', 'workforce.tip.payout.reverse', 'support.report.create',
  'export.bundle.create', 'accounting.ap.invoice.upsert', 'accounting.ap.invoice.approve',
  'accounting.ap.payment.post', 'accounting.ap.payment.reverse', 'accounting.bank_account.upsert',
  'accounting.bank_statement.import', 'accounting.bank.reconcile', 'accounting.tax_code.upsert',
  'accounting.tax_return.prepare', 'accounting.tax_return.record_filing', 'accounting.payroll_run.create',
  'accounting.payroll_run.prepare', 'accounting.payroll_run.finalise', 'accounting.budget.upsert',
  'accounting.payroll.terms.upsert', 'accounting.payroll.terms.approve',
  'accounting.payroll.config.upsert', 'accounting.payroll.config.approve',
  'accounting.payroll.time.upsert', 'accounting.payroll.time.approve',
  'accounting.payroll.roster.upsert', 'accounting.payroll.roster.approve',
  'accounting.payroll.run.calculate', 'accounting.payroll.run.supersede', 'accounting.payroll.export',
  'catalogue.combo.save', 'catalogue.combo.delete', 'catalogue.prep_item.save',
  'stock.prep_batch.create', 'stock.prep_batch.post',
  'drawer.period.open', 'drawer.period.movement', 'drawer.period.count',
  'drawer.period.submit', 'drawer.period.review', 'drawer.period.handover',
  // Additional authoritative local Bar workflows (Areas 2, 3, 4 and 6).
  'accounting.journal.reverse', 'accounting.gl_duplicate.resolve', 'accounting.pos_mapping.upsert', 'accounting.pos_order.post',
  'accounting.ap.credit_note.upsert', 'accounting.ap.credit_note.submit', 'accounting.ap.credit_note.approve',
  'accounting.bank.reconciliation.create', 'accounting.bank.reconciliation.complete',
  'accounting.bank.transaction.except', 'accounting.bank.allocation.propose', 'accounting.bank.allocation.review',
  'outlet.upsert', 'table.save', 'reservation.create', 'reservation.update', 'reservation.action',
  'waitlist.create', 'waitlist.update', 'waitlist.seat', 'waitlist.remove', 'ticket.status',
  'station.save', 'station.delete', 'customer_display.write', 'device.preferences.update', 'owner.addon.set', 'lot.register', 'lot.expiry.correct', 'briefing.publish'
]))

export const ALLOWED_QUERIES = Object.freeze(new Set([
  'settings.trading_calendar', 'stock.trading_calendar_day',
  'accounting.records', 'accounting.manual_journal', 'accounting.manual_journal_drafts', 'accounting.journal_entries', 'accounting.period_close.checklist',
  'accounting.payroll.workspace', 'accounting.payroll.detail', 'accounting.payroll.roster', 'accounting.payroll.roster.snapshot',
  'drawer.open_shifts',
  'workforce.tip_payouts',
  'bootstrap', 'menu.list', 'menu.availability', 'menu.promotions', 'menu.modifiers', 'expenses.list', 'expense.get',
  'accounting.accounts.list', 'tabs.list', 'tab.get', 'tab.provenance', 'sales.list', 'reports.sales_controls', 'sales.mine', 'sales.quote', 'tabs.settlement_quote', 'reports.sales_summary',
  'control.templates.list', 'control.checklists.list', 'control.checklist.get',
  'control.incidents.list', 'workforce.roster', 'workforce.performance', 'workforce.attendance.list', 'workforce.attendance.stranded', 'cashup.delegated_candidates',
  'workforce.attendance.current', 'workforce.attendance.self', 'sale.get', 'shift.current', 'cashup.summary', 'cashup.proof_attachments', 'cashup.proof_content', 'cashup.pending', 'cashup.mine', 'cashup.returned_mine', 'stock.list', 'stock.history', 'stock.aging', 'stock.lot_expiry', 'stock.lot_balances', 'stock.replenishment',
  'suppliers.list', 'supplier_items.list', 'purchase_orders.list', 'purchase_order.get', 'customers.list', 'vouchers.list',
  'staff.list', 'audit.search', 'outbox.status', 'outbox.bundle.get', 'loyalty.programs.list', 'loyalty.account.get', 'accounting.trial_balance',
  'reports.stock', 'reports.slow_movers', 'reports.cashup', 'reports.post_close_corrections', 'reports.ledger_reconciliation', 'support.reports.list',
  'menu.combos', 'menu.prep_items', 'menu.prep_batches',
  'reports.recipe_variance', 'reports.liquor_count_variance', 'reports.prep_yield_variance', 'reports.preparation_loss', 'reports.preparation_loss_by_ingredient', 'stock.unit_conversions', 'outlets.overview',
  'drawer.period',
  // Additional authoritative local Bar reads (Areas 4 and 6).
  'accounting.pos_mappings', 'accounting.ap_supplier_statement', 'outlets.admin_list',
  'pos.tables', 'pos.reservations', 'pos.waitlist', 'pos.tickets', 'pos.stations',
  'reports.kitchen_timing', 'pos.customer_display', 'device.preferences', 'owner.addon_preferences', 'sales.suggestions', 'stock.blind_count_sheet', 'stock.counts', 'stock.daily_count_shortlist', 'stock.daily_count_sheet', 'device.receipt_profile', 'device.till_profile', 'business.profile', 'accounting.expense.recurring', 'catalogue.price_preview', 'catalogue.price_reversal_preview', 'briefing.snapshot'
]))

// Setup and authenticated maintenance must remain available for a newly
// commissioned Bar with no products. Each command still goes through its
// registered capability, scope, transaction and operation-recovery checks in
// the local service. Financial/trading commands retain the readiness fence.
const TRADING_READINESS_EXEMPT_COMMANDS = new Set([
  'staff.create', 'staff.status', 'staff.update', 'staff.pin.change_own',
  'settings.update', 'outlet.cash_model.update', 'business.profile.update', 'outlet.upsert', 'briefing.publish',
  'station.save', 'station.delete', 'table.save', 'customer_display.write', 'device.preferences.update', 'owner.addon.set',
  'cashup.proof.attach', 'reports.close.approve', 'stock.unit_conversion.update', 'stock.case.receive',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out'
])

/** @param {string} command */
function commandRequiresTradingReadiness(command) {
  return !command.startsWith('catalogue.') && !TRADING_READINESS_EXEMPT_COMMANDS.has(command)
}

const APPROVAL_CAPABILITY_BY_COMMAND = Object.freeze({
  'drawer.movement': 'pos.cashup',
  'drawer.period.movement': 'pos.view',
  'drawer.period.count': 'pos.view',
  'drawer.period.handover': 'pos.view',
  'drawer.period.review': 'pos.cashup',
  'cashup.delegated_handover': 'pos.cashup',
  'sale.commit': 'pos.discount',
  'catalogue.price.batch': 'pos.discount',
  'catalogue.price.reverse': 'pos.discount',
  'sale.comp': 'pos.discount',
  'terminal.reconcile_no_charge': 'pos.cashup',
  'sale.return': 'pos.void',
  'sale.void': 'pos.void',
  'sale.correct_after_close': 'pos.void',
  'tab.settle': 'pos.discount',
  'tab.transfer': 'pos.manage',
  'tab.split': 'pos.manage',
  'tab.merge': 'pos.manage',
  'cashup.review': 'pos.cashup',
  'cashup.reopen': 'pos.cashup',
  'reports.close.approve': 'pos.cashup',
  'stock.adjust': 'inventory.approve',
  'stock.waste': 'inventory.approve',
  'stock.count.apply': 'inventory.approve',
  'stock.lot.waste': 'inventory.approve',
  'stock.liquor_count': 'inventory.approve',
  'stock.unit_conversion.update': 'inventory.approve',
  'stock.lot.release': 'inventory.approve',
  'purchase_order.create': 'inventory.approve',
  'purchase_order.cancel': 'inventory.approve',
  'voucher.issue': 'vouchers.manage',
  'expense.void': 'accounting.approve',
  'staff.status': 'staff.manage',
  'staff.update': 'staff.manage',
  'accounting.period_close.close': 'accounting.approve',
  'accounting.period_close.reopen': 'accounting.approve',
  'loyalty.points.adjust': 'accounting.approve',
  'workforce.tip.payout': 'pos.cashup',
  'workforce.tip.payout.reverse': 'pos.cashup',
  'accounting.ap.invoice.approve': 'accounting.approve',
  'accounting.ap.payment.post': 'accounting.approve',
  'accounting.ap.payment.reverse': 'accounting.approve',
  'accounting.payroll_run.finalise': 'accounting.approve',
  'accounting.payroll.run.supersede': 'accounting.approve',
  'accounting.payroll.terms.approve': 'accounting.approve',
  'accounting.payroll.config.approve': 'accounting.approve',
  'accounting.payroll.time.approve': 'accounting.approve',
  'accounting.payroll.roster.approve': 'accounting.approve',
  // Staff-entered attendance PIN proof and additional authorisation-gated work.
  'workforce.clock.in': 'staff.manage',
  'workforce.clock.out': 'staff.manage',
  'workforce.attendance.self.clock.in': 'pos.view',
  'workforce.attendance.self.clock.out': 'pos.view',
  'workforce.attendance.repair_clock_out': 'staff.manage',
  'accounting.journal.reverse': 'accounting.approve',
  'accounting.gl_duplicate.resolve': 'accounting.approve',
  'accounting.pos_order.post': 'accounting.approve',
  'accounting.ap.credit_note.approve': 'accounting.approve',
  'accounting.bank.reconciliation.complete': 'accounting.approve',
  'accounting.bank.allocation.review': 'accounting.approve',
  'lot.register': 'inventory.approve',
  'lot.expiry.correct': 'inventory.approve'
})

export const CATALOGUE_QUERY = 'menu.availability'

export const CATALOGUE_EVENT_PREFIXES = Object.freeze(['catalogue.', 'promotion.', 'menu.'])

export const MAX_CATALOGUE_REFRESH_PAGES = 200

/**
 * @param {unknown} eventType
 * @returns {boolean}
 */
export function isCatalogueEventType(eventType) {
  return typeof eventType === 'string'
    && CATALOGUE_EVENT_PREFIXES.some((prefix) => eventType.startsWith(prefix))
}

const HASH_RE = /^[0-9a-f]{64}$/

/**
 * @typedef {import('./authority.js').LocalRoute} LocalRoute
 * @typedef {import('./authority.js').IdentityMapping} IdentityMapping
 * @typedef {import('./intents.js').IntentJournal} IntentJournal
 * @typedef {import('./intents.js').IntentRecord} IntentRecord
 * @typedef {import('./intents.js').CommandEnvelope} CommandEnvelope
 * @typedef {import('./intents.js').Payload} Payload
 * @typedef {import('./catalogue.js').CatalogueSnapshot} CatalogueSnapshot
 * @typedef {{event_type: string, commit_sequence: number, event_index: number, operation_id?: unknown}} LocalEventExpectedData
 * @typedef {{events: LocalEventExpectedData[], event_count: unknown, next_cursor: number, latest_commit_sequence: number, latest_event_sequence: number, complete: boolean, scope: {business_id: string, outlet_id: string, device_id: string}} & ({gap_detected: true, retention_floor_sequence: number}|{gap_detected: false, retention_floor_sequence: unknown})} LocalEventFeedExpectedData
 * @typedef {{email: string, password: string, outlet_id?: string}|{staff_id: string, pin: string, outlet_id?: string}} LocalLoginRequestBody
 * @typedef {{snapshot: CatalogueSnapshot, reused: boolean, resync_required: boolean, retention_floor_sequence: number|null, event_cursor: number, catalogue_invalidated: boolean}} CatalogueRefreshResult
 */

/**
 * @typedef {Object} DeviceCredential
 * @property {string} device_id
 * @property {string} device_token
 * @property {string|null} [label]
 */

/**
 * The encrypted store performs its existing device_id/device_token string
 * checks before returning; label is passed to validateCredential unchanged.
 * @typedef {{device_id: string, device_token: string, label?: unknown}} DeviceCredentialReadExpectedView
 */

/**
 * @typedef {Object} DeviceCredentialStore
 * @property {() => (DeviceCredentialReadExpectedView|null|Promise<DeviceCredentialReadExpectedView|null>)} load
 * @property {(credential: DeviceCredential|null) => (void|Promise<void>)} save
 * @property {() => (void|Promise<void>)} clear
 */

/**
 * @typedef {Object} SessionState
 * @property {string} token
 * @property {string} session_id
 * @property {string} expires_at
 * @property {string} device_id
 * @property {string} business_id
 * @property {string} outlet_id
 * @property {number} authority_epoch
 * @property {Record<string, unknown>} staff
 */

/**
 * @typedef {Object} ClientLogger
 * @property {((record: Record<string, unknown>) => void)|undefined} [info]
 * @property {((record: Record<string, unknown>) => void)|undefined} [warn]
 * @property {((record: Record<string, unknown>) => void)|undefined} [error]
 */

/**
 * @typedef {Object} TransportResponse
 * @property {number} status
 * @property {Record<string, string|string[]|undefined>} headers
 * @property {unknown} body
 * @property {boolean} parse_error
 * @property {boolean} too_large
 */

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {Payload}
 */
function requirePayload(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BarLocalAdapterError('VALIDATION_FAILED', `${field} must be a plain object.`)
  }
  return /** @type {Payload} */ (value)
}

/** @param {unknown} value @param {string} field @returns {number} */
function requireEventSequence(value, field) {
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    const parsed = BigInt(value)
    if (parsed <= BigInt(Number.MAX_SAFE_INTEGER)) return requireInteger(Number(parsed), field, { min: 0 })
  }
  return requireInteger(value, field, { min: 0 })
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {{ min?: number, max?: number }} [options]
 * @returns {string}
 */
function optionalStringField(value, field, options = {}) {
  if (value === undefined || value === null) return ''
  return requireString(value, field, options)
}

/**
 * Normalizes a local Bar service error envelope. Returns null when the payload
 * does not carry a machine-readable code.
 * @param {unknown} payload
 * @param {{ status?: number, operationId?: string|null }} [options]
 * @returns {BarLocalAdapterError|null}
 */
export function normalizeErrorEnvelope(payload, options = {}) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = /** @type {Record<string, unknown>} */ (payload)
  const nested = record.error !== undefined && record.error !== null && typeof record.error === 'object' && !Array.isArray(record.error)
    ? /** @type {Record<string, unknown>} */ (record.error)
    : record
  const code = typeof nested.code === 'string' && nested.code.length > 0 ? nested.code : null
  if (code === null) return null
  const status = options.status ?? 0
  const retryField = nested.retry_same_operation
  const retrySameOperation = typeof retryField === 'boolean'
    ? retryField
    : status === 408 || status === 425 || status === 429 || status >= 500
  const requiresManager = nested.requires_manager === true
  const message = typeof nested.message === 'string' && nested.message.length > 0
    ? nested.message
    : 'The local Bar service refused the request.'
  return new BarLocalAdapterError(code, message, {
    status,
    retrySameOperation,
    requiresManager,
    correlationId: typeof record.correlation_id === 'string' ? record.correlation_id : null,
    operationId: options.operationId ?? null,
    details: nested.details ?? null
  })
}

/**
 * Builds a self-contained HTTP transport. Plain HTTP is loopback-only; LAN
 * traffic must use HTTPS with a pinned SHA-256 certificate fingerprint.
 * @param {{
 *   base_url?: string,
 *   baseUrl?: string,
 *   certificate_fingerprint?: string|null|undefined,
 *   certificateFingerprint?: string|null|undefined,
 *   request_timeout_ms?: number|undefined,
 *   timeoutMs?: number,
 *   connect_timeout_ms?: number|undefined,
 *   max_response_bytes?: number
 * }} options
 */
export function createHttpTransport(options) {
  const endpoint = validateServiceEndpoint(options.base_url ?? options.baseUrl)
  const rawFingerprint = options.certificate_fingerprint ?? options.certificateFingerprint ?? null
  const fingerprint = rawFingerprint === null || rawFingerprint === undefined ? null : normalizeFingerprint(rawFingerprint)
  if (endpoint.protocol === 'https:' && fingerprint === null) {
    throw new BarLocalAdapterError('VALIDATION_FAILED', 'Pinned TLS requires a SHA-256 certificate fingerprint.')
  }
  const timeoutMs = requireInteger(options.request_timeout_ms ?? options.timeoutMs ?? 15000, 'request_timeout_ms', { min: 100, max: 120000 })
  const connectTimeoutMs = requireInteger(options.connect_timeout_ms ?? 5000, 'connect_timeout_ms', { min: 100, max: 120000 })
  const maxResponseBytes = requireInteger(options.max_response_bytes ?? 8 * 1024 * 1024, 'max_response_bytes', { min: 1024, max: 64 * 1024 * 1024 })
  const agent = endpoint.protocol === 'https:'
    ? new https.Agent({
        keepAlive: true,
        rejectUnauthorized: false,
        // HTTPS without a fingerprint has already failed above. Preserve the
        // original verifier call and pinning behaviour inside this branch.
        checkServerIdentity: (_hostname, certificate) => verifyCertificateFingerprint(certificate, /** @type {string} */ (fingerprint))
      })
    : new http.Agent({ keepAlive: true })

  /**
   * @param {import('node:tls').PeerCertificate} certificate
   * @param {string} expected
   * @returns {Error|undefined}
   */
  function verifyCertificateFingerprint(certificate, expected) {
    const reported = certificate && typeof certificate.fingerprint256 === 'string' ? certificate.fingerprint256 : ''
    if (reported === '') {
      return new Error('TLS_FINGERPRINT_MISMATCH')
    }
    const normalized = normalizeFingerprint(reported)
    if (normalized !== expected) return new Error('TLS_FINGERPRINT_MISMATCH')
    return undefined
  }

  /**
   * @param {Error} error
   * @returns {BarLocalAdapterError}
   */
  function mapTransportError(error) {
    if (error instanceof BarLocalAdapterError) return error
    const nodeCode = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : ''
    const message = error.message || 'The local Bar service transport failed.'
    if (nodeCode === 'TLS_FINGERPRINT_MISMATCH' || message === 'TLS_FINGERPRINT_MISMATCH') {
      return new BarLocalAdapterError('TLS_FINGERPRINT_MISMATCH', 'The local Bar service certificate does not match the pinned fingerprint.', { outcomeUnknown: true })
    }
    if (nodeCode === 'CONNECT_TIMEOUT' || message === 'CONNECT_TIMEOUT') {
      return new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The local Bar service did not answer in time.', { retrySameOperation: true, cause: error })
    }
    if (nodeCode === 'REQUEST_TIMEOUT' || message === 'REQUEST_TIMEOUT') {
      return new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar service did not answer before the timeout; the outcome is unknown.', { retrySameOperation: true, outcomeUnknown: true, cause: error })
    }
    if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ERR_SOCKET_BAD_PORT'].includes(nodeCode)) {
      return new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The local Bar service is unreachable.', { retrySameOperation: true, cause: error })
    }
    if (['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_SOCKET'].includes(nodeCode)) {
      return new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar service connection dropped with an unknown outcome.', { retrySameOperation: true, outcomeUnknown: true, cause: error })
    }
    return new BarLocalAdapterError('SERVICE_UNAVAILABLE', message, { retrySameOperation: true, cause: error })
  }

  /**
   * @param {'GET'|'POST'} method
   * @param {string} path
   * @param {{
   *   body?: unknown,
   *   token?: string|null,
   *   deviceId?: string|null,
   *   deviceToken?: string|null,
   *   correlationId?: string|null,
   *   query?: Record<string, string>
   * }} [requestOptions]
   * @returns {Promise<TransportResponse>}
   */
  async function request(method, path, requestOptions = {}) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Local Bar client paths must be relative API paths.')
    }
    const url = new URL(`${endpoint.base_url}${path}`)
    if (requestOptions.query) {
      for (const [key, value] of Object.entries(requestOptions.query)) {
        url.searchParams.set(key, value)
      }
    }
    /** @type {Record<string, string>} */
    const headers = { accept: 'application/json' }
    if (requestOptions.token) headers.authorization = `Bearer ${requestOptions.token}`
    if (requestOptions.deviceId) headers['x-bar-device-id'] = requestOptions.deviceId
    if (requestOptions.deviceToken) headers['x-bar-device-token'] = requestOptions.deviceToken
    if (requestOptions.correlationId) headers['x-correlation-id'] = requestOptions.correlationId
    /** @type {string|undefined} */
    let serializedBody
    if (requestOptions.body !== undefined) {
      try {
        serializedBody = JSON.stringify(requestOptions.body)
      } catch (error) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'The request body is not JSON serializable.', { cause: error })
      }
      headers['content-type'] = 'application/json'
      // JSON.stringify can return undefined for non-JSON root values; the
      // existing Buffer.byteLength failure in that case remains observable.
      headers['content-length'] = String(Buffer.byteLength(/** @type {string} */ (serializedBody)))
    }

    return new Promise((resolve, reject) => {
      let settled = false
      /** @type {ReturnType<typeof setTimeout>|undefined} */
      let connectTimer
      /** @param {BarLocalAdapterError} error */
      const fail = (error) => {
        if (settled) return
        settled = true
        if (connectTimer) clearTimeout(connectTimer)
        reject(error)
      }
      /** @type {import('node:http').RequestOptions & import('node:https').RequestOptions} */
      const baseOptions = {
        protocol: endpoint.protocol,
        hostname: endpoint.hostname,
        port: endpoint.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent
      }
      const onResponse = (/** @type {import('node:http').IncomingMessage} */ res) => {
        /** @type {Buffer[]} */
        const chunks = []
        let size = 0
        let tooLarge = false
        res.on('data', (/** @type {Buffer|string} */ chunk) => {
          const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
          size += buffer.length
          if (size > maxResponseBytes) {
            tooLarge = true
            res.destroy(new Error('RESPONSE_TOO_LARGE'))
            return
          }
          chunks.push(buffer)
        })
        res.on('error', (error) => {
          if (tooLarge) {
            fail(new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar service response exceeded the client limit.', { outcomeUnknown: true, retrySameOperation: true, cause: error }))
            return
          }
          fail(mapTransportError(error))
        })
        res.on('end', () => {
          if (settled) return
          settled = true
          if (connectTimer) clearTimeout(connectTimer)
          const text = Buffer.concat(chunks).toString('utf8')
          let body = null
          let parseError = false
          if (text.trim() !== '') {
            try {
              body = JSON.parse(text)
            } catch {
              parseError = true
            }
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            parse_error: parseError,
            too_large: tooLarge
          })
        })
      }
      const req = endpoint.protocol === 'https:'
        ? https.request(/** @type {import('node:https').RequestOptions} */ (baseOptions), onResponse)
        : http.request(/** @type {import('node:http').RequestOptions} */ (baseOptions), onResponse)
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error('REQUEST_TIMEOUT'))
      })
      connectTimer = setTimeout(() => {
        req.destroy(new Error('CONNECT_TIMEOUT'))
      }, connectTimeoutMs)
      req.on('socket', (socket) => {
        if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true)
        const clearConnectTimer = () => {
          if (connectTimer) clearTimeout(connectTimer)
        }
        if (socket.connecting) {
          socket.once('connect', clearConnectTimer)
        } else {
          clearConnectTimer()
        }
        if (socket instanceof tls.TLSSocket) {
          const verifyPeer = () => {
            if (fingerprint === null) return
            const check = verifyCertificateFingerprint(socket.getPeerCertificate(), fingerprint)
            if (check) req.destroy(new Error('TLS_FINGERPRINT_MISMATCH'))
          }
          if (socket.connecting) {
            socket.once('secureConnect', verifyPeer)
          } else {
            verifyPeer()
          }
        }
      })
      req.on('error', (error) => fail(mapTransportError(error)))
      req.end(serializedBody)
    })
  }

  return {
    endpoint: Object.freeze({ ...endpoint, certificate_fingerprint: fingerprint }),
    get baseUrl() {
      return endpoint.base_url
    },
    get fingerprint() {
      return fingerprint
    },
    /**
     * @param {string} path
     * @param {{ token?: string|null, deviceId?: string|null, query?: Record<string, string>, correlationId?: string|null }} [options]
     * @returns {Promise<TransportResponse>}
     */
    get(path, options = {}) {
      return request('GET', path, options)
    },
    /**
     * @param {string} path
     * @param {unknown} body
     * @param {{ token?: string|null, deviceId?: string|null, deviceToken?: string|null, correlationId?: string|null }} [options]
     * @returns {Promise<TransportResponse>}
     */
    post(path, body, options = {}) {
      return request('POST', path, { ...options, body })
    },
    close() {
      agent.destroy()
    }
  }
}

/**
 * @param {unknown} value
 * @returns {DeviceCredential}
 */
function validateCredential(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BarLocalAdapterError('VALIDATION_FAILED', 'The stored device credential is invalid.')
  }
  const record = /** @type {Record<string, unknown>} */ (value)
  const token = requireString(record.device_token, 'device_token', { min: 20, max: 200 })
  return {
    device_id: requireUuid(record.device_id, 'device_id'),
    device_token: token,
    label: record.label === undefined || record.label === null ? null : requireString(record.label, 'label', { max: 120 })
  }
}

/**
 * In-memory default; the main process supplies a durable implementation.
 * @param {DeviceCredential|null} [initial]
 * @returns {DeviceCredentialStore}
 */
export function createMemoryDeviceCredentialStore(initial = null) {
  /** @type {DeviceCredential|null} */
  let credential = initial === null ? null : validateCredential(initial)
  return {
    load() {
      return credential
    },
    save(value) {
      credential = value === null ? null : validateCredential(value)
    },
    clear() {
      credential = null
    }
  }
}

/**
 * @param {unknown} response
 * @returns {boolean}
 */
function isSessionExpiryError(response) {
  return response instanceof BarLocalAdapterError && (response.code === 'SESSION_EXPIRED' || response.code === 'AUTH_REQUIRED' || response.code === 'SESSION_REVOKED')
}

export class BarLocalClient {
  /**
   * @param {{
   *   router: ReturnType<typeof createAuthorityRouter>,
   *   transport?: ReturnType<typeof createHttpTransport>|undefined,
   *   journal?: IntentJournal,
   *   device_store?: DeviceCredentialStore,
   *   deviceStore?: DeviceCredentialStore,
   *   logger?: ClientLogger|null,
   *   clock?: () => Date,
   *   identity?: IdentityMapping|null,
   *   request_timeout_ms?: number|undefined,
   *   connect_timeout_ms?: number|undefined
   * }} options
   */
  constructor(options) {
    this.router = options.router
    this.clock = options.clock ?? (() => new Date())
    this.logger = options.logger ?? null
    this.identity = options.identity ?? null
    this.credentialStore = options.device_store ?? options.deviceStore ?? createMemoryDeviceCredentialStore()
    this.transport = options.transport ?? null
    if (this.transport === null) {
      const service = this.router.config.local_service
      if (this.router.mode !== AUTHORITY_MODES.BAR_LOCAL || service === null) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY', 'A local Bar client requires committed bar_local configuration with a service endpoint.')
      }
      this.transport = createHttpTransport({
        base_url: service.base_url,
        certificate_fingerprint: service.certificate_fingerprint,
        request_timeout_ms: options.request_timeout_ms,
        connect_timeout_ms: options.connect_timeout_ms
      })
    }
    this.journal = options.journal ?? openIntentJournal()
    /** @type {SessionState|null} */
    this.session = null
    /** @type {SessionState|null} Activated till operator; admin stays on `session`. */
    this.operatorSession = null
    /** Monotonic serving-principal generation (R04): bumped on every
     * activation, deactivation and base login so stale catalogue reads and
     * renderer continuations can be rejected after a switch. */
    this.operatorGeneration = 0
    // A shared till must never fall back to its base owner after a failed
    // operator PIN or an explicit lock. Only a fresh login or successful
    // operator PIN can clear this latch.
    this.operatorLocked = false
    /** @type {Promise<unknown>|null} Serialises operator transitions. */
    this.operatorTransition = null
    /** Generation the cached catalogue snapshot was loaded under. */
    this.catalogueSnapshotGeneration = -1
    /** Authoritative service network policy, cached from the capabilities
     * handshake (R17/R18). Defaults closed until the handshake proves it. */
    this.networkPolicy = 'offline'
    this.eventCursor = 0
    this.resyncRequired = false
    /** @type {CatalogueSnapshot|null} */
    this.catalogueSnapshot = null
    this.catalogueInvalidated = true
    this.catalogueInvalidatedThrough = 0
    /** @type {Record<string, unknown>|null} */
    this.catalogueInvalidation = null
    /** @type {{
     *   reason: string,
     *   requested_after?: number,
     *   retention_floor_sequence?: number|null,
     *   latest_commit_sequence?: number,
     *   latest_event_sequence?: number,
     *   commit_sequence?: number
     * }|null} */
    this.catalogueGap = null
    /** @type {Promise<CatalogueRefreshResult>|null} */
    this.catalogueRefreshInFlight = null
  }

  /**
   * @param {'info'|'warn'|'error'} level
   * @param {Record<string, unknown>} record
   */
  #log(level, record) {
    const logger = this.logger
    if (!logger) return
    const sink = logger[level]
    if (typeof sink === 'function') sink({ ...record, at: this.clock().toISOString() })
  }

  /**
   * @param {string} operationId
   * @param {string} code
   */
  #logOperation(operationId, code) {
    this.#log('info', { event: 'bar_local.operation', operation_id: operationId, code })
  }

  #newCorrelationId() {
    return randomUUID()
  }

  /** @returns {Promise<DeviceCredential>} */
  async #credential() {
    const stored = await this.credentialStore.load()
    if (stored === null) {
      throw new BarLocalAdapterError('AUTH_REQUIRED', 'This till has no commissioned device credential. Pair the device first.')
    }
    return validateCredential(stored)
  }

  /** @returns {SessionState} */
  #requireSession() {
    if (this.session === null) {
      throw new BarLocalAdapterError('AUTH_REQUIRED', 'No local Bar session is active. Log in first.')
    }
    return this.session
  }

  /** @returns {Promise<{session: SessionState, credential: DeviceCredential}>} */
  async #requireAuth() {
    return this.#requireTillAuth()
  }

  /** Base credentials are limited to session maintenance and the explicitly
   * permitted unlock/readiness and backup recovery paths.
   * @returns {Promise<{session: SessionState, credential: DeviceCredential}>} */
  async #requireBaseAuth() {
    if (this.operatorTransition !== null) throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.')
    const generation = this.operatorGeneration
    const session = this.#requireSession()
    const credential = await this.#credential()
    if (generation !== this.operatorGeneration || this.operatorTransition !== null) {
      throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.')
    }
    return { session, credential }
  }

  /** @returns {Promise<{session: SessionState, credential: DeviceCredential}>} */
  async #requireUnlockReadAuth() {
    return this.operatorLocked ? this.#requireBaseAuth() : this.#requireTillAuth()
  }

  /**
   * The one verified serving principal for till actions (R04): the
   * activated operator when present, otherwise the signed-in base user on
   * a personal terminal. During an activation/deactivation transition
   * there is NO serving principal — callers fail closed instead of
   * observing a temporary base-session assignment.
   * @returns {SessionState}
   */
  #servingSession() {
    if (this.operatorTransition !== null) {
      throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.')
    }
    if (this.operatorLocked) {
      throw new BarLocalAdapterError('OPERATOR_LOCKED', 'Unlock this till with an operator PIN or sign in again.')
    }
    return this.operatorSession ?? this.#requireSession()
  }

  /** Drops any cached catalogue so a new principal can never reuse the
   * previous operator's snapshot. */
  #invalidateCatalogueForPrincipal() {
    this.catalogueSnapshot = null
    this.catalogueInvalidated = true
    this.catalogueSnapshotGeneration = -1
  }

  /**
   * Serialises activation, deactivation and base login so no competing
   * async call can observe a half-switched principal.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async #serializeOperatorTransition(fn) {
    const previous = this.operatorTransition ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(fn)
    this.operatorTransition = run
    try {
      return await run
    } finally {
      if (this.operatorTransition === run) this.operatorTransition = null
    }
  }

  /** @param {SessionState} session */
  async #revokeSessionBestEffort(session) {
    try {
      const credential = await this.#credential()
      await this.transport.post('/v1/sessions/revoke', { session_id: session.session_id }, {
        token: session.token,
        deviceId: credential.device_id,
        correlationId: this.#newCorrelationId()
      })
    } catch {
      // An expired or unreachable session still ends the overlay locally.
    }
  }

  /**
   * Till actions run under the verified serving principal, while
   * administrative routes keep the signed-in owner session.
   * @returns {Promise<{session: SessionState, credential: DeviceCredential}>}
   */
  async #requireTillAuth() {
    const generation = this.operatorGeneration
    const session = this.#servingSession()
    const credential = await this.#credential()
    if (generation !== this.operatorGeneration || this.operatorTransition !== null) {
      throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.')
    }
    return { session, credential }
  }

  /**
   * Re-checks the authenticated session against a freshly asserted local
   * route. A session issued for another authority epoch, business or outlet is
   * unusable even when the transport would still answer.
   * @param {SessionState} session
   * @param {LocalRoute} route
   */
  #assertSessionScope(session, route) {
    if (session.authority_epoch !== route.authority_epoch) {
      this.session = null
      throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The local session belongs to a different authority epoch.', {
        details: { session_epoch: session.authority_epoch, route_epoch: route.authority_epoch }
      })
    }
    if (session.business_id !== route.business_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local session business does not match the committed scope.')
    }
    if (session.outlet_id !== route.outlet_id) {
      throw new BarLocalAdapterError('OUTLET_SCOPE_MISMATCH', 'The local session outlet does not match the active committed outlet.')
    }
  }

  /**
   * @param {string} feature
   * @param {boolean} requireReady
   * @returns {LocalRoute}
   */
  #localRoute(feature, requireReady) {
    return this.router.assertLocal(feature, { requireReady })
  }

  /**
   * @param {string} command
   */
  #assertAllowedCommand(command) {
    if (!ALLOWED_COMMANDS.has(command)) {
      throw new BarLocalAdapterError('COMMAND_NOT_REGISTERED', `Command ${command} is not registered for local Bar authority.`)
    }
  }

  /**
   * @param {string} queryName
   */
  #assertAllowedQuery(queryName) {
    if (!ALLOWED_QUERIES.has(queryName)) {
      throw new BarLocalAdapterError('QUERY_NOT_REGISTERED', `Query ${queryName} is not registered for local Bar authority.`)
    }
  }

  /**
   * @param {unknown} body
   * @param {string} field
   * @returns {Payload}
   */
  #expectObject(body, field) {
    return requirePayload(body, field)
  }

  /**
   * Commissions the first owner over loopback. The server permanently fences
   * this route after first use, so the client only calls it when instructed.
   * @param {Payload} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async setupOwner(request) {
    const payload = requirePayload(request, 'setup request')
    if (!isLoopbackHostname(this.transport.endpoint.hostname)) {
      throw new BarLocalAdapterError('SETUP_LOCAL_ONLY', 'First-owner commissioning must run on the local machine over loopback.')
    }
    if (typeof payload.provisioning_id !== 'string' || typeof payload.device_token !== 'string') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'A stable protected setup attempt is required before contacting the local Bar service.')
    }
    const response = await this.transport.post('/v1/setup/owner', payload, { correlationId: this.#newCorrelationId() })
    const body = this.#expectObject(response.body, 'commissioning response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    if (response.status !== 201 && response.status !== 200) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar service did not commission the business.')
    }
    const committedCredential = validateCredential({ device_id: body.device_id, device_token: payload.device_token })
    await this.credentialStore.save(committedCredential)
    if (this.router.mode === AUTHORITY_MODES.BAR_LOCAL) {
      const configuredEpoch = this.router.config.authority_epoch
      const commissionedEpoch = requireInteger(body.authority_epoch, 'authority_epoch', { min: 1 })
      if (configuredEpoch !== null && configuredEpoch !== commissionedEpoch) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The commissioned authority epoch does not match the committed configuration.')
      }
    }
    this.#log('info', { event: 'bar_local.setup_owner', outcome: body.outcome })
    return { ...body, device_token: undefined }
  }

  /**
   * @param {Payload} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async startPairing(request = {}) {
    const { session, credential } = await this.#requireAuth()
    this.#localRoute('pairing.start', true)
    const response = await this.transport.post('/v1/pairing/start', request, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'pairing response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    return body
  }

  /**
   * @param {Payload} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async completePairing(request) {
    const payload = requirePayload(request, 'pairing request')
    if (typeof payload.provisioning_id !== 'string' || typeof payload.device_token !== 'string') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'A stable protected pairing attempt is required before contacting the local Bar service.')
    }
    this.#localRoute('pairing.complete', true)
    const response = await this.transport.post('/v1/pairing/complete', {
      ...payload,
      certificate_fingerprint: this.transport.fingerprint
    }, { correlationId: this.#newCorrelationId() })
    const body = this.#expectObject(response.body, 'pairing response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    const serverFingerprint = body.server_certificate_fingerprint
    if (this.transport.fingerprint !== null && typeof serverFingerprint === 'string') {
      if (normalizeFingerprint(serverFingerprint) !== this.transport.fingerprint) {
        throw new BarLocalAdapterError('TLS_FINGERPRINT_MISMATCH', 'The paired server certificate does not match the pinned fingerprint.')
      }
    }
    const credential = validateCredential({ device_id: body.device_id, device_token: payload.device_token })
    await this.credentialStore.save(credential)
    this.#log('info', { event: 'bar_local.device_paired', device_id: credential.device_id })
    return { ...body, device_token: undefined }
  }

  /**
   * @param {{ staff_id?: string, staffId?: string, pin?: string, email?: string, password?: string, outlet_id?: string, outletId?: string }} request
   * @returns {Promise<SessionState>}
   */
  async login(request) {
    return this.#serializeOperatorTransition(async () => {
      const session = await this.#loginInternal(request)
      const previousOperator = this.operatorSession
      this.operatorSession = null
      this.operatorGeneration += 1
      this.operatorLocked = false
      this.#invalidateCatalogueForPrincipal()
      this.session = session
      this.#log('info', { event: 'bar_local.login', staff_id: session.staff.staff_id ?? session.staff.id })
      if (previousOperator) void this.#revokeSessionBestEffort(previousOperator)
      return session
    })
  }

  /** Authenticates WITHOUT installing the result as the base session, so
   * operator activation never exposes the operator as `this.session`. */
  async #loginInternal(request) {
    const credential = await this.#credential()
    /** @type {LocalLoginRequestBody} */
    let body
    if (request.email !== undefined || request.password !== undefined) {
      if (request.staff_id !== undefined || request.staffId !== undefined || request.pin !== undefined) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Use either owner email and password or staff ID and PIN.')
      }
      body = {
        email: requireString(request.email, 'email', { min: 3, max: 254 }).trim().toLowerCase(),
        password: requireString(request.password, 'password', { min: 12, max: 128 })
      }
    } else if (request.display_name !== undefined) {
      if (request.staff_id !== undefined || request.staffId !== undefined) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Use either staff ID and PIN or staff name and PIN.')
      }
      const pin = requireString(request.pin, 'pin', { min: 4, max: 12 })
      if (!/^\d+$/.test(pin)) throw new BarLocalAdapterError('VALIDATION_FAILED', 'pin must be numeric.')
      const displayName = requireString(request.display_name, 'display_name', { min: 1, max: 120 }).trim()
      if (!displayName) throw new BarLocalAdapterError('VALIDATION_FAILED', 'display_name must not be blank.')
      body = { display_name: displayName, pin }
    } else {
      const staffId = requireUuid(request.staff_id ?? request.staffId, 'staff_id')
      const pin = requireString(request.pin, 'pin', { min: 4, max: 12 })
      if (!/^\d+$/.test(pin)) throw new BarLocalAdapterError('VALIDATION_FAILED', 'pin must be numeric.')
      body = { staff_id: staffId, pin }
    }
    // Readiness is authenticated: requiring it here makes first login (and
    // login after restart) impossible. The server authenticates this device
    // and staff; final trading still has its separate readiness/DB guards.
    const route = this.#localRoute('session.create', false)
    const outletId = request.outlet_id ?? request.outletId
    if (outletId !== undefined && outletId !== null) body.outlet_id = requireUuid(outletId, 'outlet_id')
    const response = await this.transport.post('/v1/sessions', body, {
      deviceToken: credential.device_token,
      correlationId: this.#newCorrelationId()
    })
    const responseBody = this.#expectObject(response.body, 'session response')
    const error = normalizeErrorEnvelope(responseBody, { status: response.status })
    if (error) throw error
    const epoch = requireInteger(responseBody.authority_epoch, 'authority_epoch', { min: 1 })
    if (route.authority_epoch !== epoch) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The local session belongs to a different authority epoch.')
    }
    /** @type {SessionState} */
    const session = {
      token: requireString(responseBody.session_token, 'session_token', { min: 20, max: 200 }),
      session_id: requireUuid(responseBody.session_id, 'session_id'),
      expires_at: requireString(responseBody.expires_at, 'expires_at', { max: 40 }),
      device_id: credential.device_id,
      business_id: requireUuid(responseBody.business_id, 'business_id'),
      outlet_id: requireUuid(responseBody.outlet_id, 'outlet_id'),
      authority_epoch: epoch,
      staff: requirePayload(responseBody.staff, 'staff')
    }
    if (session.business_id !== route.business_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local session business does not match the committed scope.')
    }
    return session
  }

  /**
   * Activate a bartender/cashier for till actions with their own PIN. Their
   * real local session is used for sells, tabs, voids and cash-ups, so every
   * record is attributed to them; the signed-in owner session is preserved for
   * administration.
   * @param {{ staff_id?: string, staffId?: string, pin?: string, outlet_id?: string, outletId?: string }} request
   * @returns {Promise<SessionState>}
   */
  async activateOperator(request = {}) {
    if (this.session === null) {
      throw new BarLocalAdapterError('AUTH_REQUIRED', 'Sign in to this Bar before activating a till operator.')
    }
    const owner = this.session
    return this.#serializeOperatorTransition(async () => {
      this.operatorGeneration += 1
      this.operatorLocked = true
      const previousOperator = this.operatorSession
      this.operatorSession = null
      this.#invalidateCatalogueForPrincipal()
      if (previousOperator) await this.#revokeSessionBestEffort(previousOperator)
      const requestedStaffId = request.staff_id ?? request.staffId
      const operator = await this.#loginInternal({
        staff_id: requestedStaffId,
        pin: request.pin,
        outlet_id: request.outlet_id ?? request.outletId
      })
      const operatorStaffId = operator.staff?.staff_id ?? operator.staff?.id
      const route = this.#localRoute('session.create', false)
      if (!operatorStaffId
        || (requestedStaffId !== undefined && String(operatorStaffId) !== String(requestedStaffId))
        || operator.business_id !== route.business_id
        || operator.outlet_id !== route.outlet_id
        || operator.authority_epoch !== route.authority_epoch
        || this.session !== owner) {
        throw new BarLocalAdapterError('OPERATOR_SCOPE_MISMATCH', 'The activated operator does not match this Bar, outlet or requested staff member. Unlock again.')
      }
      this.operatorSession = operator
      this.operatorGeneration += 1
      this.operatorLocked = false
      this.#log('info', { event: 'bar_local.operator_activated', staff_id: operatorStaffId })
      return operator
    })
  }

  /** @returns {Promise<{deactivated: boolean}>} */
  async deactivateOperator() {
    return this.#serializeOperatorTransition(async () => {
      const operator = this.operatorSession
      this.operatorSession = null
      this.operatorGeneration += 1
      this.operatorLocked = true
      this.#invalidateCatalogueForPrincipal()
      if (operator === null) return { deactivated: false }
      await this.#revokeSessionBestEffort(operator)
      this.#log('info', { event: 'bar_local.operator_deactivated', session_id: operator.session_id })
      return { deactivated: true }
    })
  }

  /** @param {Record<string, unknown>} request */
  async changeOwnerEmail(request) {
    const payload = requirePayload(request, 'owner email change request')
    const body = {
      new_email: requireString(payload.new_email, 'new_email', { min: 3, max: 254 }).trim().toLowerCase(),
      current_password: requireString(payload.current_password, 'current_password', { min: 1, max: 128 })
    }
    const { session, credential } = await this.#requireAuth()
    const response = await this.transport.post('/v1/owner/email/change', body, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const responseBody = this.#expectObject(response.body, 'owner email change response')
    const error = normalizeErrorEnvelope(responseBody, { status: response.status })
    if (error) throw error
    return responseBody
  }

  /** @param {Record<string, unknown>} request */
  async recoverOwnerPassword(request) {
    if (!isLoopbackHostname(this.transport.endpoint.hostname)) {
      throw new BarLocalAdapterError('OWNER_RECOVERY_LOCAL_ONLY', 'Owner password recovery must be started on the main Bar computer.')
    }
    const payload = requirePayload(request, 'owner password recovery request')
    const body = {
      owner_email: requireString(payload.owner_email, 'owner_email', { min: 3, max: 254 }).trim().toLowerCase(),
      new_password: requireString(payload.new_password, 'new_password', { min: 12, max: 128 }),
      recovery_secret: requireString(payload.recovery_secret, 'recovery_secret', { min: 16, max: 200 })
    }
    const response = await this.transport.post('/v1/owner/password/recover', body, { correlationId: this.#newCorrelationId() })
    const responseBody = this.#expectObject(response.body, 'owner recovery response')
    const error = normalizeErrorEnvelope(responseBody, { status: response.status })
    if (error) throw error
    return responseBody
  }

  /**
   * @returns {Promise<SessionState>}
   */
  async refreshSession() {
    const { session, credential } = await this.#requireBaseAuth()
    const response = await this.transport.post('/v1/sessions/refresh', {}, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'session response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) {
      if (isSessionExpiryError(error)) this.session = null
      throw error
    }
    const epoch = body.authority_epoch === undefined
      ? session.authority_epoch
      : requireInteger(body.authority_epoch, 'authority_epoch', { min: 1 })
    if (epoch !== session.authority_epoch) {
      this.session = null
      throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The refreshed session belongs to a different authority epoch.')
    }
    this.session = {
      ...session,
      token: requireString(body.session_token, 'session_token', { min: 20, max: 200 }),
      expires_at: requireString(body.expires_at, 'expires_at', { max: 40 }),
      authority_epoch: epoch
    }
    return this.session
  }

  /**
   * @returns {Promise<{ session_id: string }>}
   */
  async revokeSession() {
    const session = this.#requireSession()
    const credential = await this.#credential()
    const response = await this.transport.post('/v1/sessions/revoke', { session_id: session.session_id }, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'session revocation response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error && error.code !== 'SESSION_EXPIRED' && error.code !== 'SESSION_REVOKED') throw error
    this.session = null
    return { session_id: session.session_id }
  }

  /**
   * Clears local credentials even when the service cannot be reached.
   * @returns {Promise<{ revoked: boolean }>}
   */
  async logout() {
    await this.deactivateOperator().catch(() => undefined)
    let revoked = false
    try {
      await this.revokeSession()
      revoked = true
    } catch {
      revoked = false
    }
    this.session = null
    return { revoked }
  }

  /**
   * @param {Payload} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async requestApproval(request) {
    const payload = requirePayload(request, 'approval request')
    const operation = assertCommandEnvelope(payload.operation)
    // Approval actor must match command dispatch actor (till operator when an
    // overlay is active), otherwise consume_approval rejects the binding.
    const { session, credential } = await this.#requireTillAuth()
    if (operation.device_id !== credential.device_id) {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The approval operation belongs to a different device.')
    }
    this.#localRoute(`approval:${operation.command}`, commandRequiresTradingReadiness(operation.command))
    const response = await this.transport.post('/v1/approvals', {
      operation,
      capability: requireString(payload.capability, 'capability', { max: 60 }),
      pin: requireString(payload.pin, 'pin', { min: 4, max: 12 }),
      target_type: payload.target_type === undefined ? 'operation' : requireString(payload.target_type, 'target_type', { max: 60 }),
      target_id: payload.target_id ?? null,
      ...(payload.approver_staff_id ? { approver_staff_id: requireUuid(payload.approver_staff_id, 'approver_staff_id') } : {})
    }, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'approval response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    const expectedHash = approvalHashForEnvelope(operation)
    if (body.operation_hash !== undefined && body.operation_hash !== expectedHash) {
      throw new BarLocalAdapterError('APPROVAL_SCOPE_MISMATCH', 'The approval does not bind to this exact operation.')
    }
    return body
  }

  /** Verify the signed-in staff member's manager PIN without creating a
   * transferable command approval or changing the active session.
   * @param {unknown} request Renderer-originated IPC data is narrowed by requirePayload below.
   */
  async verifyManagerPin(request) {
    const payload = requirePayload(request, 'manager PIN verification request')
    const staffId = requireUuid(payload.staff_id, 'staff_id')
    const pin = requireString(payload.pin, 'pin', { min: 4, max: 12 })
    if (!/^\d+$/.test(pin)) throw new BarLocalAdapterError('VALIDATION_FAILED', 'pin must be numeric.')
    const { session, credential } = await this.#requireAuth()
    if (session.staff.staff_id !== staffId && session.staff.id !== staffId) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Manage access must be verified for the signed-in staff member.')
    }
    const response = await this.transport.post('/v1/manager-pin/verify', { staff_id: staffId, pin }, {
      token: session.token, deviceId: credential.device_id, correlationId: this.#newCorrelationId()
    })
    if (response.status === 404 || response.status === 405) {
      throw new BarLocalAdapterError('LOCAL_SERVICE_UPDATE_REQUIRED', 'The saved Main Server does not support Manage PIN verification. Ask an authorized Windows administrator to upgrade the existing Bar service after reconciling every till and closing shifts and tabs. Your PIN has not been verified.')
    }
    const body = this.#expectObject(response.body, 'manager PIN verification response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    if (body.verified !== true || body.staff_id !== staffId) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar service did not verify this manager PIN.')
    }
    return { success: true, verified: true }
  }

  /**
   * Request an approval for a fixed command using trusted authority scope.
   * The renderer supplies only command data and a PIN; it cannot choose the
   * authority, business, outlet, device, or operation envelope scope.
   * @param {{command: string, payload: Payload, pin: string, operation_id?: string, approver_staff_id?: string}} request
   */
  async requestApprovalForCommand(request) {
    const command = requireString(request.command, 'command', { max: 80 })
    const payload = requirePayload(request.payload, 'payload')
    const route = this.#localRoute(`approval:${command}`, commandRequiresTradingReadiness(command))
    const { credential } = await this.#requireTillAuth()
    const capability = /** @type {Readonly<Record<string, string>>} */ (APPROVAL_CAPABILITY_BY_COMMAND)[command]
    if (!capability) throw new BarLocalAdapterError('VALIDATION_FAILED', 'This local workflow has no registered approval capability.')
    const operation = assertCommandEnvelope({
      contract_version: 1,
      authority_id: route.authority_id,
      authority_epoch: route.authority_epoch,
      business_id: route.business_id,
      outlet_id: route.outlet_id,
      device_id: credential.device_id,
      operation_id: request.operation_id ?? randomUUID(),
      command,
      payload_version: 1,
      payload,
      expected_versions: {},
      dependencies: [],
      client_occurred_at: this.clock().toISOString()
    })
    const saleDiscountApproval = command === 'sale.commit'
      && Number(operation.payload.discount_percent || 0) > 0
      && Number(operation.payload.discount_amount || 0) > 0
    const approvalTarget = command === 'sale.comp'
      ? { target_type: 'sale_comp', target_id: operation.operation_id }
      : saleDiscountApproval
        ? { target_type: 'sale_discount', target_id: operation.operation_id }
        : { target_type: command }
    return this.requestApproval({ operation, capability, pin: request.pin, ...approvalTarget,
      ...(request.approver_staff_id ? { approver_staff_id: requireUuid(request.approver_staff_id, 'approver_staff_id') } : {}) })
  }

  /**
   * @param {{
   *   command: string,
   *   payload: Payload,
   *   operation_id?: string,
   *   expected_versions?: Payload,
   *   dependencies?: string[],
   *   client_occurred_at?: string
   * }} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async command(request) {
    const command = requireString(request.command, 'command', { max: 80 })
    this.#assertAllowedCommand(command)
    const payload = requirePayload(request.payload, 'payload')
    const route = this.#localRoute(`command:${command}`, commandRequiresTradingReadiness(command))
    const { session, credential } = await this.#requireTillAuth()
    if (command === 'customer_display.write' && ['live_basket', 'committed_sale'].includes(String(payload.source || ''))) {
      // Guest-facing previews and committed receipt projections are replaceable
      // presentation state. The service validates a committed sale ID and
      // sources every displayed amount and line from that sale; neither path
      // enters the financial intent journal or its unresolved-operation fence.
      const envelope = assertCommandEnvelope({
        contract_version: 1,
        authority_id: route.authority_id,
        authority_epoch: route.authority_epoch,
        business_id: route.business_id,
        outlet_id: route.outlet_id,
        device_id: credential.device_id,
        operation_id: request.operation_id === undefined ? randomUUID() : requireUuid(request.operation_id, 'operation_id'),
        command,
        payload_version: 1,
        payload,
        expected_versions: request.expected_versions ?? {},
        dependencies: request.dependencies ?? [],
        client_occurred_at: request.client_occurred_at ?? this.clock().toISOString()
      })
      const correlationId = this.#newCorrelationId()
      const response = await this.transport.post('/v1/commands', envelope, {
        token: session.token,
        deviceId: credential.device_id,
        correlationId
      })
      if (response.too_large || response.parse_error || response.body === null) {
        throw new BarLocalAdapterError('DISPLAY_UPDATE_UNAVAILABLE', 'The guest display update could not be confirmed. The live preview will refresh with the next basket change.')
      }
      const body = this.#expectObject(response.body, 'customer display response')
      if (response.status < 200 || response.status >= 300 || body.ok !== true
        || body.outcome !== 'presentation_updated') {
        // The remote error payload is not validated here; this view only types
        // the same property reads after the existing object check.
        const error = body.error && typeof body.error === 'object' ? /** @type {Record<string, unknown>} */ (body.error) : {}
        throw new BarLocalAdapterError(
          typeof error.code === 'string' ? error.code : 'DISPLAY_UPDATE_UNAVAILABLE',
          typeof error.message === 'string' ? error.message : 'The guest display update was refused. Refresh the Till and try again.'
        )
      }
      const result = this.#expectObject(body.result, 'customer display result')
      if (result.authority_id !== route.authority_id || result.authority_epoch !== route.authority_epoch
        || result.business_id !== route.business_id || result.outlet_id !== route.outlet_id
        || result.device_id !== credential.device_id) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The guest display update belongs to another local authority or device.')
      }
      return { ok: true, outcome: 'presentation_updated', result }
    }
    const record = this.journal
    if (record.filePath === null) {
      throw new BarLocalAdapterError('RECOVERY_REQUIRED', 'A durable intent journal file is required before dispatching financial commands.')
    }
    const operationId = request.operation_id === undefined
      ? randomUUID()
      : requireUuid(request.operation_id, 'operation_id')
    const envelope = assertCommandEnvelope({
      contract_version: 1,
      authority_id: route.authority_id,
      authority_epoch: route.authority_epoch,
      business_id: route.business_id,
      outlet_id: route.outlet_id,
      device_id: credential.device_id,
      operation_id: operationId,
      command,
      payload_version: 1,
      payload,
      expected_versions: request.expected_versions ?? {},
      dependencies: request.dependencies ?? [],
      client_occurred_at: request.client_occurred_at ?? this.clock().toISOString()
    })
    const incomingHash = payloadHashForEnvelope(envelope)
    const existing = record.get(operationId)
    if (existing) {
      if (existing.payload_hash !== incomingHash) {
        throw new BarLocalAdapterError('IDEMPOTENCY_PAYLOAD_CONFLICT', 'This operation id was already used with a different payload; resolve the original operation instead.', {
          operationId,
          retrySameOperation: false
        })
      }
      const terminal = this.#terminalOutcome(existing)
      if (terminal) return terminal
    } else {
      const unresolved = record.list().find((intent) => intent.operation_id !== operationId
        && !/** @type {string[]} */ ([INTENT_STATES.COMMITTED_LOCAL, INTENT_STATES.TERMINAL_REFUSAL, INTENT_STATES.CANCELLED]).includes(intent.state))
      if (unresolved) {
        throw new BarLocalAdapterError('UNRESOLVED_OPERATION', 'Resolve the earlier local operation with its original ID before starting another operation.', {
          operationId: unresolved.operation_id, retrySameOperation: true
        })
      }
      const actorStaffId = requireUuid(session.staff.staff_id ?? session.staff.id, 'actor_staff_id')
      record.createIntent(envelope, actorStaffId)
    }
    return this.#dispatch(operationId, route, session, credential)
  }

  /**
   * Retries the exact original envelope with the original operation id. A
   * timeout never produces a new key.
   * @param {string} operationId
   * @returns {Promise<Record<string, unknown>>}
   */
  async retryOperation(operationId) {
    this.#servingSession()
    const id = requireUuid(operationId, 'operation_id')
    const record = this.journal.get(id)
    if (!record) {
      throw new BarLocalAdapterError('OPERATION_NOT_FOUND', 'No durable intent exists for this operation id.', { operationId: id })
    }
    if (['stock.batch.record','stock.waste','stock.stocktake','stock.count.apply','stock.liquor_count','catalogue.price.batch','catalogue.price.reverse','accounting.expense.recurring','briefing.publish'].includes(record.command)) {
      const route = this.#localRoute(`command:${record.command}`, false)
      const { session, credential } = await this.#requireTillAuth()
      const actor = session.staff.staff_id ?? session.staff.id
      if (!record.actor_staff_id || record.actor_staff_id !== actor || record.device_id !== credential.device_id
        || record.business_id !== route.business_id || record.outlet_id !== route.outlet_id
        || record.authority_id !== route.authority_id || record.authority_epoch !== route.authority_epoch) {
        throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'Sign in as the original operator on the original Bar till to recover this operation.', { operationId: id })
      }
      const terminal = this.#terminalOutcome(record)
      if (terminal) return terminal
      return this.#dispatch(id, route, session, credential)
    }
    const terminal = this.#terminalOutcome(record)
    if (terminal) return terminal
    // Recovery must remain available when a mutable readiness condition (for
    // example an empty catalogue) changed after the original commit. The DB
    // resolves an existing receipt first and guards any genuinely new effect.
    const route = this.#localRoute(`command:${record.command}`, false)
    const { session, credential } = await this.#requireTillAuth()
    if (record.device_id !== credential.device_id) {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The durable intent belongs to a different device.', { operationId: id })
    }
    return this.#dispatch(id, route, session, credential)
  }

  /**
   * @param {IntentRecord} record
   * @returns {Record<string, unknown>|null}
   */
  #terminalOutcome(record) {
    if (record.state === INTENT_STATES.COMMITTED_LOCAL) {
      return {
        ok: true,
        outcome: 'committed_local',
        replayed: true,
        from_journal: true,
        receipt: record.receipt,
        result: record.result
      }
    }
    if (record.state === INTENT_STATES.TERMINAL_REFUSAL) {
      return { ok: false, outcome: 'refused', from_journal: true, error: record.refusal }
    }
    if (record.state === INTENT_STATES.CANCELLED) {
      throw new BarLocalAdapterError('OPERATION_REFUSED', 'This operation was cancelled locally and will not be dispatched.', { operationId: record.operation_id })
    }
    return null
  }

  /**
   * @param {string} operationId
   * @param {LocalRoute} route
   * @param {SessionState} session
   * @param {DeviceCredential} credential
   * @returns {Promise<Record<string, unknown>>}
   */
  async #dispatch(operationId, route, session, credential) {
    if (this.#servingSession() !== session) {
      throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.', { operationId })
    }
    const record = this.journal.get(operationId)
    if (!record) {
      throw new BarLocalAdapterError('OPERATION_NOT_FOUND', 'The durable intent disappeared before dispatch.', { operationId })
    }
    this.journal.markSending(operationId)
    const correlationId = this.#newCorrelationId()
    let response
    try {
      response = await this.transport.post('/v1/commands', record.envelope, {
        token: session.token,
        deviceId: credential.device_id,
        correlationId
      })
    } catch (error) {
      const mapped = error instanceof BarLocalAdapterError
        ? error
        : new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar service transport failed with an unknown outcome.', { retrySameOperation: true, outcomeUnknown: true, cause: error })
      // The sending frame is already durable. If storage also failed, preserve
      // its identity and still report uncertainty rather than masking it.
      try { this.journal.markOutcomeUnknown(operationId, mapped.code) } catch {}
      this.#logOperation(operationId, mapped.code)
      throw new BarLocalAdapterError(mapped.code, mapped.message, {
        status: mapped.status,
        retrySameOperation: true,
        outcomeUnknown: true,
        correlationId: mapped.correlationId ?? correlationId,
        operationId,
        details: mapped.details,
        cause: mapped
      })
    }
    try {
      return this.#handleCommandResponse(operationId, route, response, correlationId)
    } catch (cause) {
      if (cause instanceof BarLocalAdapterError && cause.outcomeUnknown) throw cause
      throw new BarLocalAdapterError(cause instanceof BarLocalAdapterError ? cause.code : 'UNKNOWN_OUTCOME',
        'The command was sent but its outcome could not be saved safely. Keep this operation ID, restore saved-operation storage and recover it before starting another transaction.', {
          operationId, retrySameOperation: true, outcomeUnknown: true, correlationId, cause
        })
    }
  }

  /**
   * @param {string} operationId
   * @param {LocalRoute} route
   * @param {TransportResponse} response
   * @param {string} correlationId
   * @returns {Record<string, unknown>}
   */
  #handleCommandResponse(operationId, route, response, correlationId) {
    if (response.too_large || response.parse_error || response.body === null) {
      this.journal.markOutcomeUnknown(operationId, 'UNKNOWN_OUTCOME')
      throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar service reply could not be trusted; check the operation before retrying.', {
        status: response.status,
        retrySameOperation: true,
        outcomeUnknown: true,
        correlationId,
        operationId
      })
    }
    const body = this.#expectObject(response.body, 'command response')
    if (body.ok === true && body.outcome === 'committed_local') {
      const receipt = requirePayload(body.receipt, 'command.receipt')
      if (receipt.operation_id !== operationId) {
        this.journal.markOutcomeUnknown(operationId, 'UNKNOWN_OUTCOME')
        throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar receipt does not match the submitted operation.', {
          status: response.status,
          retrySameOperation: true,
          outcomeUnknown: true,
          correlationId,
          operationId
        })
      }
      if (receipt.authority_id !== route.authority_id || receipt.authority_epoch !== route.authority_epoch) {
        this.journal.markOutcomeUnknown(operationId, 'WRONG_AUTHORITY_EPOCH')
        throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The local Bar receipt belongs to a different authority or epoch.', {
          retrySameOperation: true,
          outcomeUnknown: true,
          operationId
        })
      }
      if (receipt.commit_sequence === undefined || !Number.isSafeInteger(receipt.commit_sequence)) {
        this.journal.markOutcomeUnknown(operationId, 'UNKNOWN_OUTCOME')
        throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar receipt is missing its commit sequence.', {
          retrySameOperation: true,
          outcomeUnknown: true,
          operationId
        })
      }
      const result = body.result === undefined || body.result === null ? null : requirePayload(body.result, 'command.result')
      this.journal.markCommitted(operationId, receipt, result)
      this.#logOperation(operationId, 'committed_local')
      return {
        ok: true,
        outcome: 'committed_local',
        replayed: body.replayed === true,
        receipt,
        result
      }
    }
    const normalized = normalizeErrorEnvelope(body, { status: response.status, operationId }) ?? new BarLocalAdapterError(
      response.status >= 500 ? 'UNKNOWN_OUTCOME' : 'INTERNAL_ERROR',
      'The local Bar service returned an unexpected error envelope.',
      { status: response.status }
    )
    const sessionError = isSessionExpiryError(normalized)
    const ambiguous = normalized.code === 'UNKNOWN_OUTCOME'
      || normalized.code === 'OPERATION_EXECUTING'
      || sessionError
      || normalized.retrySameOperation
      || response.status === 408
      || response.status === 425
      || response.status === 429
      || response.status >= 500
    if (ambiguous) {
      if (sessionError) this.session = null
      this.journal.markOutcomeUnknown(operationId, normalized.code)
      this.#logOperation(operationId, normalized.code)
      throw new BarLocalAdapterError(normalized.code, normalized.message, {
        status: normalized.status,
        retrySameOperation: true,
        requiresManager: normalized.requiresManager,
        correlationId: normalized.correlationId ?? correlationId,
        operationId,
        outcomeUnknown: true,
        details: normalized.details,
        cause: normalized
      })
    }
    const refusal = {
      code: normalized.code,
      message: normalized.message,
      retry_same_operation: false,
      requires_manager: normalized.requiresManager
    }
    this.journal.markRefused(operationId, refusal)
    this.#logOperation(operationId, normalized.code)
    return { ok: false, outcome: 'refused', replayed: false, error: refusal }
  }

  /**
   * @param {string} operationId
   * @returns {Promise<Record<string, unknown>>}
   */
  async getOperation(operationId) {
    const id = requireUuid(operationId, 'operation_id')
    const route = this.#localRoute('operation.status', false)
    const { session, credential } = await this.#requireTillAuth()
    const response = await this.transport.get(`/v1/operations/${encodeURIComponent(id)}`, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = response.body
    if (response.too_large || response.parse_error || body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar operation status could not be read safely.', {
        status: response.status,
        retrySameOperation: true,
        outcomeUnknown: true,
        operationId: id
      })
    }
    const error = normalizeErrorEnvelope(body, { status: response.status, operationId: id })
    if (error) throw error
    const record = /** @type {Record<string, unknown>} */ (body)
    const status = requireString(record.status, 'operation.status', { max: 20 })
    if (status !== 'executing' && status !== 'committed' && status !== 'refused') {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar service reported an unknown operation status.', { operationId: id })
    }
    if (route.authority_id !== null && record.authority_id !== undefined && record.authority_id !== route.authority_id) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'The operation status belongs to a different authority.', { operationId: id })
    }
    const journalRecord = this.journal.get(id)
    if (journalRecord) {
      this.#reconcileJournal(journalRecord, record, status)
    }
    this.#logOperation(id, status)
    return {
      operation_id: id,
      status,
      outcome: record.outcome ?? null,
      receipt: record.receipt ?? null,
      result: record.result ?? null,
      error: record.error ?? null,
      commit_sequence: record.commit_sequence ?? null,
      business_date: record.business_date ?? null
    }
  }

  /**
   * Minimal active-staff roster for till operator selection. Session-bound;
   * carries no PIN material or capabilities beyond id/name/role/locked.
   * @returns {Promise<Array<{id: string, display_name: string, role: string, locked: boolean}>>}
   */
  async staffRoster() {
    const route = this.#localRoute('staff.roster', false)
    const { session, credential } = await this.#requireUnlockReadAuth()
    this.#assertSessionScope(session, route)
    const response = await this.transport.get('/v1/roster', {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = response.body
    if (response.too_large || response.parse_error || body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The staff roster could not be read safely.', {
        status: response.status, retrySameOperation: true, outcomeUnknown: true
      })
    }
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    if (body.ok !== true || !Array.isArray(body.staff)) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The staff roster response is incomplete.')
    }
    return body.staff.filter((row) => row && typeof row === 'object' && !Array.isArray(row)
      && typeof row.id === 'string' && typeof row.display_name === 'string')
      .map((row) => ({
        id: String(row.id),
        display_name: String(row.display_name),
        role: typeof row.role === 'string' ? row.role : 'cashier',
        locked: row.locked === true,
      }))
  }

  /**
   * @param {IntentRecord} journalRecord
   * @param {Record<string, unknown>} status
   * @param {string} state
   */
  #reconcileJournal(journalRecord, status, state) {
    try {
      if (state === 'committed') {
        if (journalRecord.state !== INTENT_STATES.COMMITTED_LOCAL) {
          const receipt = requirePayload(status.receipt, 'operation.receipt')
          const result = status.result === undefined || status.result === null ? null : requirePayload(status.result, 'operation.result')
          if (journalRecord.state === INTENT_STATES.SENDING || journalRecord.state === INTENT_STATES.OUTCOME_UNKNOWN) {
            this.journal.markCommitted(journalRecord.operation_id, receipt, result)
          }
        }
      } else if (state === 'refused') {
        if (journalRecord.state === INTENT_STATES.SENDING || journalRecord.state === INTENT_STATES.OUTCOME_UNKNOWN) {
          const refusal = requirePayload(status.error, 'operation.error')
          this.journal.markRefused(journalRecord.operation_id, refusal)
        }
      } else if (state === 'executing' && journalRecord.state === INTENT_STATES.SENDING) {
        this.journal.markOutcomeUnknown(journalRecord.operation_id, 'OPERATION_EXECUTING')
      }
    } catch (error) {
      if (error instanceof BarLocalAdapterError && error.code === 'VALIDATION_FAILED') {
        this.#log('warn', { event: 'bar_local.journal_reconcile_skipped', operation_id: journalRecord.operation_id, code: error.code })
        return
      }
      throw error
    }
  }

  /**
   * Sends one authenticated administration request to the local service. The
   * renderer cannot choose the authority, endpoint or headers.
   * @param {'GET'|'POST'} method
   * @param {string} path
   * @param {Payload|null} [body]
   * @returns {Promise<Record<string, unknown>>}
   */
  async #adminRequest(method, path, body = null, requireTradingReady = method !== 'GET') {
    // Authenticated status reads, the signed till-journal export audit, and
    // backup/recovery maintenance (callers pass requireTradingReady=false)
    // remain available during first-run setup and while a verified-empty
    // catalogue blocks trading. Other mutations stay behind trading
    // readiness; the service still enforces capability, loopback and the
    // action-specific authority fences for every path.
    const route = this.#localRoute(`admin:${method}:${path}`, requireTradingReady)
    // A locked till may read backup/recovery status and create or verify a
    // local backup. Key export, destination changes, restore and all other
    // administration still require a freshly authenticated serving principal.
    const lockedMaintenanceAllowed = (method === 'GET' && (
      path === '/v1/admin/backup' || path === '/v1/admin/recovery'
      || path.startsWith('/v1/admin/recovery/job?id=')
    )) || (method === 'POST' && ['/v1/admin/backup', '/v1/admin/backup/verify'].includes(path))
    const { session, credential } = this.operatorLocked && lockedMaintenanceAllowed
      ? await this.#requireBaseAuth() : await this.#requireAuth()
    this.#assertSessionScope(session, route)
    const correlationId = this.#newCorrelationId()
    const response = method === 'GET'
      ? await this.transport.get(path, {
        token: session.token,
        deviceId: credential.device_id,
        correlationId
      })
      : await this.transport.post(path, body === null ? {} : body, {
        token: session.token,
        deviceId: credential.device_id,
        correlationId
      })
    if (response.too_large || response.parse_error || response.body === null) {
      throw new BarLocalAdapterError('UNKNOWN_OUTCOME', 'The local Bar administration reply could not be read safely. Check current administration status before retrying.', {
        status: response.status,
        correlationId
      })
    }
    const record = this.#expectObject(response.body, 'administration response')
    const error = normalizeErrorEnvelope(record, { status: response.status })
    if (error) throw error
    if (response.status < 200 || response.status >= 300) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar service refused the administration request.', {
        status: response.status,
        correlationId
      })
    }
    this.#assertAdministrationScope(record, route, credential)
    return record
  }

  /**
   * @param {Record<string, unknown>} record
   * @param {LocalRoute} route
   * @param {DeviceCredential} credential
   */
  #assertAdministrationScope(record, route, credential) {
    const envelopes = [record]
    for (const key of ['data', 'result']) {
      const nested = record[key]
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) envelopes.push(/** @type {Record<string, unknown>} */ (nested))
    }
    for (const envelope of envelopes) {
      if (envelope.authority_id !== undefined && envelope.authority_id !== route.authority_id) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY', 'The administration response belongs to a different authority.')
      }
      if (envelope.authority_epoch !== undefined && envelope.authority_epoch !== route.authority_epoch) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The administration response belongs to a different authority epoch.')
      }
      const scope = envelope.scope
      if (scope === undefined || scope === null) continue
      const scoped = requirePayload(scope, 'administration.scope')
      if (scoped.business_id !== undefined && scoped.business_id !== route.business_id) {
        throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The administration response belongs to a different business.')
      }
      if (scoped.outlet_id !== undefined && scoped.outlet_id !== route.outlet_id) {
        throw new BarLocalAdapterError('OUTLET_SCOPE_MISMATCH', 'The administration response belongs to a different outlet.')
      }
      if (scoped.device_id !== undefined && scoped.device_id !== credential.device_id) {
        throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The administration response belongs to a different device.')
      }
    }
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminStatus() {
    return this.#adminRequest('GET', '/v1/admin/status')
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminBackups() {
    return this.#adminRequest('GET', '/v1/admin/backup')
  }

  /**
   * @param {{ label?: string }|string} [request]
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminRunBackup(request = {}) {
    const label = typeof request === 'string' ? request : request?.label
    const body = label === undefined || label === null || String(label).trim() === ''
      ? {}
      : { label: requireString(label, 'label', { max: 120 }) }
    return this.#adminRequest('POST', '/v1/admin/backup', body, false)
  }

  /**
   * @param {{ file_name?: string }|string} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminVerifyBackup(request) {
    const fileName = typeof request === 'string' ? request : request?.file_name
    return this.#adminRequest('POST', '/v1/admin/backup/verify', {
      file_name: requireString(fileName, 'file_name', { max: 255 })
    }, false)
  }

  /**
   * @param {{ file_name?: string, authorized_by?: string, reason?: string, confirm?: string }} request
   * @returns {Promise<Record<string, unknown>>}
   */
  /** @returns {Promise<Record<string, unknown>>} */
  async adminCreateSupportSnapshot() {
    return this.#adminRequest('POST', '/v1/admin/support-snapshot', {}, false)
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminGetSupportSnapshot() {
    return this.#adminRequest('GET', '/v1/admin/support-snapshot')
  }

  async adminRestoreDrill(request) {
    const payload = requirePayload(request, 'restore drill request')
    if (payload.confirm !== 'RESTORE_DRILL') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Type RESTORE_DRILL to confirm a restore drill.')
    }
    return this.#adminRequest('POST', '/v1/admin/backup/restore-drill', {
      confirm: 'RESTORE_DRILL',
      file_name: requireString(payload.file_name, 'file_name', { min: 1, max: 255 }),
      authorized_by: requireString(payload.authorized_by, 'authorized_by', { min: 3, max: 120 }),
      reason: requireString(payload.reason, 'reason', { min: 8, max: 500 })
    }, false)
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminReplicationStatus() {
    return this.#adminRequest('GET', '/v1/admin/replication')
  }

  /**
   * @param {{ profile?: string }|string} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminSetDurability(request) {
    const profile = typeof request === 'string' ? request : request?.profile
    return this.#adminRequest('POST', '/v1/admin/replication/durability', {
      profile: requireString(profile, 'profile', { max: 40 })
    })
  }

  /**
   * @param {{ confirm?: string, reason?: string }} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminSwitchover(request) {
    const payload = requirePayload(request, 'switchover request')
    if (payload.confirm !== 'SWITCHOVER') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Type SWITCHOVER to confirm a replication switchover.')
    }
    return this.#adminRequest('POST', '/v1/admin/replication/switchover', {
      confirm: 'SWITCHOVER',
      reason: requireString(payload.reason, 'reason', { min: 3, max: 500 })
    })
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminUpdateStatus() {
    return this.#adminRequest('GET', '/v1/admin/update')
  }

  async adminRecoveryStatus() {
    return this.#adminRequest('GET', '/v1/admin/recovery')
  }

  /** @returns {Promise<Record<string, unknown>>} */
  async adminRecoveryCheckpointRecipient() {
    return this.#adminRequest('GET', '/v1/recovery/checkpoints/recipient')
  }

  /** @param {Record<string, unknown>} checkpoint */
  async adminStoreRecoveryCheckpoint(checkpoint) {
    return this.#adminRequest('POST', '/v1/recovery/checkpoints', { checkpoint }, false)
  }

  /** @param {string} reason */
  async adminAuthorizeJournalExport(reason) {
    return this.#adminRequest('POST', '/v1/admin/recovery/journal-export', {
      confirm: 'EXPORT_SIGNED_DEVICE_JOURNAL', reason
    }, false)
  }
  // Backup, restore-drill and recovery maintenance must remain available when
  // trading is not ready (for example a verified-empty first-day catalogue).
  // They are not sales/stock mutations: the service still enforces
  // backup.manage, loopback, write authority and fencing, and only the
  // client-side trading-readiness gate is skipped.
  /** @param {Record<string, unknown>} request */
  async adminCopyRecoverySet(request) {
    return this.#adminRequest('POST', '/v1/admin/recovery/copy', request, false)
  }
  /** @param {Record<string, unknown>} request */
  async adminSetRecoveryDestination(request) {
    return this.#adminRequest('POST', '/v1/admin/recovery/destination', request, false)
  }
  /** @param {string} id */
  async adminRecoveryJob(id) {
    return this.#adminRequest('GET', `/v1/admin/recovery/job?id=${encodeURIComponent(requireString(id, 'id', { max: 36 }))}`)
  }
  /** @param {Record<string, unknown>} request */
  async adminCreateRecoveryBase(request) {
    return this.#adminRequest('POST', '/v1/admin/recovery/base', request, false)
  }
  /** @param {Record<string, unknown>} request */
  async adminVerifyRecoveryPoint(request) {
    // RS08: refuse malformed or future targets before dispatch. The service
    // re-validates against the authenticated base instant; this guard only
    // stops clearly unsupported instants from creating a doomed job.
    requireString(request?.base_id, 'base_id', { min: 36, max: 36 })
    const targetTime = requireString(request?.target_time, 'target_time', { min: 20, max: 40 })
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(targetTime) || !Number.isFinite(Date.parse(targetTime)) || Date.parse(targetTime) > Date.now()) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose a past recovery time with its timezone offset. Nothing was started.')
    }
    return this.#adminRequest('POST', '/v1/admin/recovery/drill', request, false)
  }
  /** @param {Record<string, unknown>} request */
  async adminExportRecoveryKeys(request) {
    return this.#adminRequest('POST', '/v1/admin/recovery/keys', request, false)
  }
  /**
   * RS07 trusted recovery-key check. The renderer reopens the saved bundle
   * by owner action; main forwards ONLY the encrypted bundle + passphrase
   * to the local service over the authenticated admin channel. Neither is
   * logged here, and validation failures never echo either value. The
   * service unlocks and compares against this Bar's configured keys.
   * @param {Record<string, unknown>} request
   */
  async adminCheckRecoveryKeys(request) {
    const payload = request && typeof request === 'object' && !Array.isArray(request) ? request : null
    const bundle = payload?.key_bundle && typeof payload.key_bundle === 'object' && !Array.isArray(payload.key_bundle) ? payload.key_bundle : null
    if (!bundle) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose the saved encrypted recovery-key file before checking it.')
    }
    if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > 64 * 1024) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'That file is too large to be the saved recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved.')
    }
    if (typeof payload?.passphrase !== 'string' || payload.passphrase.length < 12 || payload.passphrase.length > 1024) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Use a recovery passphrase of 12–1024 characters. Check still pending — nothing was changed.')
    }
    return this.#adminRequest('POST', '/v1/admin/recovery/keys/check', {
      key_bundle: bundle,
      passphrase: payload.passphrase
    }, false)
  }

  /** @param {{ package: string, confirm: 'STAGE_UPDATE' }} request */
  async adminStageUpdate(request) {
    const packageName = requireString(request.package, 'package', { max: 160 })
    if (packageName === '.' || packageName === '..' || packageName.startsWith('.') || /[\\/]/.test(packageName) || packageName.includes('\0')) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'package must be a visible update inbox directory name without path separators.')
    }
    if (request.confirm !== 'STAGE_UPDATE') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'confirm must be STAGE_UPDATE.')
    }
    return this.#adminRequest('POST', '/v1/admin/update/stage', {
      package: packageName,
      confirm: 'STAGE_UPDATE'
    })
  }

  /** @param {{ confirm: 'APPLY_UPDATE', authorized_by: string, reason: string }} request */
  async adminApplyUpdate(request) {
    if (request.confirm !== 'APPLY_UPDATE') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'confirm must be APPLY_UPDATE.')
    }
    return this.#adminRequest('POST', '/v1/admin/update/apply', {
      confirm: 'APPLY_UPDATE',
      authorized_by: requireString(request.authorized_by, 'authorized_by', { min: 3, max: 120 }),
      reason: requireString(request.reason, 'reason', { min: 8, max: 500 })
    })
  }

  /**
   * Durable cloud-sync status as reported by the local authority. A local
   * export is not an upload; only the receiver's ingested state advances the
   * acknowledged watermark.
   * @returns {Promise<Record<string, unknown>>}
   */
  /** @param {Record<string, unknown>} request */
  async adminEnrollLicence(request) {
    return this.#adminRequest('POST', '/v1/admin/cloud-sync/licence/enroll', request, false)
  }

  async adminCloudSyncStatus() {
    return this.#adminRequest('GET', '/v1/admin/cloud-sync')
  }

  /**
   * Status for disaster-recovery backups. This is a distinct contract from
   * event/reporting upload status and never enables hosted recovery writes.
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminCloudRecoveryStatus(jwt = null) {
    if (jwt === null) return this.#adminRequest('GET', '/v1/admin/cloud-recovery')
    const authJwt = requireString(jwt, 'recovery_auth_jwt', { min: 40, max: 16_384 })
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/status', { auth_jwt: authJwt })
  }

  async adminCloudRecoveryLink(jwt) {
    const authJwt = requireString(jwt, 'recovery_auth_jwt', { min: 40, max: 16_384 })
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/link', { auth_jwt: authJwt })
  }

  /** @param {string} accessToken @param {string} refreshToken @param {Record<string, unknown>} ownerBinding @param {string} email */
  async adminCloudRecoveryEnrollSession(accessToken, refreshToken, ownerBinding, email) {
    const authJwt = requireString(accessToken, 'recovery_auth_jwt', { min: 40, max: 16_384 })
    const refresh = requireString(refreshToken, 'recovery_refresh_token', { min: 16, max: 8192 })
    const address = requireString(email, 'recovery_email', { min: 3, max: 254 })
    if (!ownerBinding || typeof ownerBinding !== 'object' || Array.isArray(ownerBinding)) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'A verified owner-link receipt is required to protect this recovery session.')
    }
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/session/enroll', {
      auth_jwt: authJwt, refresh_token: refresh, owner_binding: ownerBinding, email: address
    })
  }

  async adminCloudRecoveryRevokeSession() {
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/session/revoke', {})
  }

  async adminCloudRecoveryCheckpointSessionStatus() {
    return this.#adminRequest('GET', '/v1/admin/cloud-recovery/checkpoint-session')
  }

  async adminCloudRecoveryEnableCheckpointSession() {
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/checkpoint-session/enable', {})
  }

  async adminCloudRecoveryDisableCheckpointSession() {
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/checkpoint-session/disable', {})
  }

  async adminLoadEscrowedRecoveryKey() {
    return this.#adminRequest('GET', '/v1/admin/cloud-recovery/escrowed-key')
  }

  /**
   * §2 delivery identity from the Main coordinator: the stable delivery ID
   * and canonical request digest for this attempt. Both are required — the
   * service refuses an identity-less licence sync so a retry can never be
   * rebound to different terms under a fresh identity.
   * @param {{ delivery_id: unknown, request_digest: unknown }} identity
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminRefreshEntitlement(identity) {
    const deliveryId = requireUuid(identity?.delivery_id, 'delivery_id')
    const requestDigest = requireString(identity?.request_digest, 'request_digest', { min: 64, max: 64 })
    if (!/^[a-f0-9]{64}$/i.test(requestDigest)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'request_digest must be a 64-character hex digest.')
    }
    // Licence refresh is explicit owner maintenance, not trading: it must work
    // on a first-day/empty-catalogue or licence-locked Bar (the same reason
    // signed-grant import passes false below). The service still enforces
    // owner session, loopback, capability, signed-trust verification,
    // business binding and monotonic grant version.
    return this.#adminRequest('POST', '/v1/admin/entitlement/refresh', { delivery_id: deliveryId, request_digest: requestDigest.toLowerCase() }, false)
  }

  async adminFailoverStatus() {
    return this.#adminRequest('GET', '/v1/admin/failover')
  }

  async adminLicenseStatus() {
    return this.#adminRequest('GET', '/v1/admin/license')
  }

  async adminForcePromoteStandby(request) {
    return this.#adminRequest('POST', '/v1/admin/replication/force-promote', request)
  }

  async adminCloudRecoveryUpload(jwt, requestId, cutoffId = null) {
    const authJwt = requireString(jwt, 'recovery_auth_jwt', { min: 40, max: 16_384 })
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (cutoffId !== null) {
      const durableCutoffId = requireString(cutoffId, 'cutoff_id', { min: 36, max: 36, pattern: uuidPattern })
      // Close recovery must work while trading readiness is blocked; the
      // service still enforces authority, capability and cutoff ownership.
      return this.#adminRequest('POST', '/v1/admin/cloud-recovery/upload', { auth_jwt: authJwt, cutoff_id: durableCutoffId }, false)
    }
    const stableRequestId = requireString(requestId, 'request_id', { min: 36, max: 36, pattern: uuidPattern })
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/upload', { auth_jwt: authJwt, request_id: stableRequestId })
  }

  async adminCloudRecoveryEnqueueDesktopQuit() {
    return this.#adminRequest('POST', '/v1/admin/cloud-recovery/cutoff/desktop-quit', {}, false)
  }

  /**
   * Read the pinned add-on grant trust and the installed entitlement. The
   * service decides availability; this method never widens it.
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminEntitlement() {
    return this.#adminRequest('GET', '/v1/admin/entitlement')
  }

  /**
   * Send one already-parsed signed grant to the local service for verification
   * and scoped activation. Signature, tenant binding and staleness are all
   * checked by the service, not here.
   * @param {unknown} grant
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminActivateEntitlement(grant) {
    const payload = requirePayload(grant, 'add-on grant')
    // Installing an owner-signed offline grant is authenticated maintenance,
    // so a new Bar with no products can still unlock its licensed workspace.
    // The local service still enforces manager capability, grant signature,
    // business scope, expiry and durable activation.
    return this.#adminRequest('POST', '/v1/admin/entitlement', { grant: payload }, false)
  }

  /**
   * @param {{
   *   enabled?: boolean,
   *   receiver_url?: string|null,
   *   schedule_mode?: 'fifteen_minutes'|'daily',
   *   daily_at?: string|null,
   *   batch_limit?: number,
   *   signing_key_id?: string|null
   * }} request
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminCloudSyncConfig(request) {
    const payload = requirePayload(request, 'cloud sync configuration')
    /** @type {Record<string, unknown>} */
    const body = {}
    if (payload.enabled !== undefined) {
      if (typeof payload.enabled !== 'boolean') {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'enabled must be true or false.')
      }
      body.enabled = payload.enabled
    }
    if (payload.receiver_url === null) {
      body.receiver_url = null
    } else if (payload.receiver_url !== undefined) {
      body.receiver_url = requireString(payload.receiver_url, 'receiver_url', { max: 500 })
    }
    if (payload.schedule_mode !== undefined) {
      const mode = requireString(payload.schedule_mode, 'schedule_mode', { max: 40 })
      if (mode !== 'fifteen_minutes' && mode !== 'daily') {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'schedule_mode must be fifteen_minutes or daily.')
      }
      body.schedule_mode = mode
    }
    if (payload.daily_at !== undefined && payload.daily_at !== null) {
      const dailyAt = requireString(payload.daily_at, 'daily_at', { min: 5, max: 5 })
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyAt)) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'daily_at must be a 24-hour time such as 23:30.')
      }
      body.daily_at = dailyAt
    }
    if (payload.batch_limit !== undefined) {
      body.batch_limit = requireInteger(payload.batch_limit, 'batch_limit', { min: 1, max: 1000 })
    }
    if (payload.signing_key_id === null) {
      body.signing_key_id = null
    } else if (payload.signing_key_id !== undefined) {
      body.signing_key_id = requireString(payload.signing_key_id, 'signing_key_id', { max: 120 })
    }
    return this.#adminRequest('POST', '/v1/admin/cloud-sync/config', body)
  }

  /** @param {{receiver_base_url?: string, enrollment_code: string}} request */
  async adminCloudSyncClaimOwnerLink(request) {
    const payload = requirePayload(request, 'owner connection request')
    const receiverBaseUrl = payload.receiver_base_url === undefined ? undefined : requireString(payload.receiver_base_url, 'receiver_base_url', { max: 500 })
    const enrollmentCode = requireString(payload.enrollment_code, 'enrollment_code', { min: 44, max: 100 })
    if (!/^bol_[A-Za-z0-9_-]{40,96}$/.test(enrollmentCode)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'The one-time owner connection code is invalid.')
    }
    return this.#adminRequest('POST', '/v1/admin/cloud-sync/link', {
      ...(receiverBaseUrl === undefined ? {} : { receiver_base_url: receiverBaseUrl }),
      enrollment_code: enrollmentCode
    })
  }

  /**
   * Requests one bounded upload pass. It never blocks local trade and never
   * converts a timeout into a new identity.
   * @param {{ final?: boolean }} [request]
   * @returns {Promise<Record<string, unknown>>}
   */
  async adminCloudSyncRun(request = {}) {
    const payload = requirePayload(request, 'cloud sync run request')
    if (payload.final !== undefined && typeof payload.final !== 'boolean') {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'final must be true or false.')
    }
    return this.#adminRequest('POST', '/v1/admin/cloud-sync/run', payload.final === true ? { final: true } : {})
  }

  /**
   * @param {string} queryName
   * @param {Payload} [filters]
   * @returns {Promise<Record<string, unknown>>}
   */
  async query(queryName, filters = {}) {
    const name = requireString(queryName, 'query', { max: 80 })
    this.#assertAllowedQuery(name)
    const route = this.#localRoute(`query:${name}`, false)
    const { session, credential } = await this.#requireTillAuth()
    this.#assertSessionScope(session, route)
    const response = await this.transport.post(`/v1/queries/${encodeURIComponent(name)}`, {
      contract_version: 1,
      authority_id: route.authority_id,
      authority_epoch: route.authority_epoch,
      query: name,
      query_version: 1,
      filters: requirePayload(filters, 'filters')
    }, {
      token: session.token,
      deviceId: credential.device_id,
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'query response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    const validated = this.#validateQueryResult(body, route, credential, session, name)
    return validated
  }

  /**
   * @param {Record<string, unknown>} body
   * @param {LocalRoute} route
   * @param {DeviceCredential} credential
   * @param {SessionState} session
   * @param {string} queryName
   * @returns {Record<string, unknown>}
   */
  #validateQueryResult(body, route, credential, session, queryName) {
    // Null data is a defined empty state for these queries only (idle
    // customer display, no open shift) — mirror the service allowlist.
    const nullDataAllowed = queryName === 'shift.current' || queryName === 'pos.customer_display'
    if (!(nullDataAllowed && body.data === null)
      && !Array.isArray(body.data) && (body.data === null || typeof body.data !== 'object')) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned an invalid data section.')
    }
    const pagination = requirePayload(body.pagination, 'query.pagination')
    if (typeof pagination.next_cursor !== 'string' && pagination.next_cursor !== null && pagination.next_cursor !== undefined) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned an invalid pagination cursor.')
    }
    if (typeof pagination.has_more !== 'boolean') {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned invalid pagination metadata.')
    }
    if (pagination.has_more && (typeof pagination.next_cursor !== 'string' || pagination.next_cursor.length === 0)) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query said another page exists but did not return its cursor.')
    }
    if (!Number.isSafeInteger(body.snapshot_watermark) || /** @type {number} */ (body.snapshot_watermark) < 0) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned an invalid snapshot watermark.')
    }
    if (typeof body.as_of !== 'string' || typeof body.complete !== 'boolean' || !Array.isArray(body.unavailable)) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned incomplete metadata.')
    }
    const scope = requirePayload(body.scope, 'query.scope')
    if (scope.business_id !== route.business_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar query was answered for a different business.')
    }
    if (scope.outlet_id !== route.outlet_id) {
      throw new BarLocalAdapterError('OUTLET_SCOPE_MISMATCH', 'The local Bar query was answered for a different outlet.')
    }
    if (scope.device_id !== credential.device_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar query was answered for a different device.')
    }
    if (typeof scope.actor_staff_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope.actor_staff_id)) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned an invalid authenticated staff scope.')
    }
    if (typeof scope.role !== 'string' || scope.role.trim() !== scope.role || scope.role.length < 1 || scope.role.length > 40) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar query returned an invalid authenticated role scope.')
    }
    const sessionStaffId = session.staff.staff_id ?? session.staff.id
    if (typeof sessionStaffId !== 'string' || scope.actor_staff_id !== sessionStaffId) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar query was answered for a different staff session.')
    }
    if (typeof session.staff.role !== 'string' || scope.role !== session.staff.role) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar query role does not match the authenticated staff session.')
    }
    return body
  }

  /**
   * @param {{ after?: number, limit?: number }} [options]
   * @returns {Promise<LocalEventFeedExpectedData>}
   */
  async events(options = {}) {
    // Menu discovery remains available during first-run setup. The database
    // readiness contract still blocks all trading/financial commands until
    // the first active catalogue item exists.
    const route = this.#localRoute('events', false)
    const { session, credential } = await this.#requireAuth()
    this.#assertSessionScope(session, route)
    const after = requireInteger(options.after ?? 0, 'after', { min: 0 })
    const limit = requireInteger(options.limit ?? 200, 'limit', { min: 1, max: 1000 })
    const response = await this.transport.get('/v1/events', {
      token: session.token,
      deviceId: credential.device_id,
      query: { after: String(after), limit: String(limit) },
      correlationId: this.#newCorrelationId()
    })
    const body = this.#expectObject(response.body, 'event feed response')
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) throw error
    if (!Array.isArray(body.events)) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar event feed is missing its events.')
    }
    const events = body.events.map((rawEvent, index) => {
      const event = this.#expectObject(rawEvent, `events[${index}]`)
      const commitSequence = requireEventSequence(event.commit_sequence, `events[${index}].commit_sequence`)
      const eventIndex = requireEventSequence(event.event_index, `events[${index}].event_index`)
      requireString(event.event_type, `events[${index}].event_type`, { max: 120 })
      return { ...event, commit_sequence: commitSequence, event_index: eventIndex }
    })
    const eventCount = requireEventSequence(body.event_count, 'events.event_count')
    const nextCursor = requireEventSequence(body.next_cursor, 'events.next_cursor')
    const latestCommit = requireEventSequence(body.latest_commit_sequence, 'events.latest_commit_sequence')
    // Older installed local authorities may return PostgreSQL's NULL max()
    // for an empty outbox. This is the one safe normalization: a non-empty
    // page or non-zero count with a NULL latest event remains invalid.
    const latestEventRaw = body.latest_event_sequence
    const emptyOutboxNullWatermark = (latestEventRaw === null || latestEventRaw === undefined)
      && body.events.length === 0
      && eventCount === 0
    const latestEvent = requireEventSequence(emptyOutboxNullWatermark ? 0 : latestEventRaw, 'events.latest_event_sequence')
    const gapDetected = body.gap_detected === true
    const retentionFloorRaw = body.retention_floor_sequence
    const retentionFloor = retentionFloorRaw === undefined || retentionFloorRaw === null
      ? null
      : requireEventSequence(retentionFloorRaw, 'events.retention_floor_sequence')
    if (gapDetected && retentionFloor === null) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'A gapped local Bar event feed must report its retention floor.')
    }
    const scope = requirePayload(body.scope, 'events.scope')
    if (scope.business_id !== route.business_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar event feed was answered for a different business.')
    }
    if (scope.outlet_id !== route.outlet_id) {
      throw new BarLocalAdapterError('OUTLET_SCOPE_MISMATCH', 'The local Bar event feed was answered for a different outlet.')
    }
    if (scope.device_id !== credential.device_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The local Bar event feed was answered for a different device.')
    }
    if (body.authority_id !== undefined && body.authority_id !== route.authority_id) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'The local Bar event feed belongs to a different authority.')
    }
    if (body.authority_epoch !== undefined && body.authority_epoch !== route.authority_epoch) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The local Bar event feed belongs to a different authority epoch.')
    }
    if (!gapDetected && nextCursor < after) {
      throw new BarLocalAdapterError('INTERNAL_ERROR', 'The local Bar event feed cursor moved backwards.')
    }
    return /** @type {LocalEventFeedExpectedData} */ ({
      events,
      event_count: eventCount,
      next_cursor: nextCursor,
      latest_commit_sequence: latestCommit,
      latest_event_sequence: latestEvent,
      retention_floor_sequence: retentionFloor,
      gap_detected: gapDetected,
      complete: body.complete === true,
      scope
    })
  }

  /**
   * Advances the local event cursor only when the feed has no gap. A gap
   * leaves the cursor in place and requires an explicit resync.
   * @returns {Promise<Record<string, unknown>>}
   */
  async pollEvents() {
    const before = this.eventCursor
    const feed = await this.events({ after: before, limit: 200 })
    if (feed.gap_detected === true) {
      this.resyncRequired = true
      this.catalogueInvalidated = true
      this.catalogueGap = {
        reason: 'event_feed_gap',
        requested_after: before,
        retention_floor_sequence: feed.retention_floor_sequence,
        latest_commit_sequence: feed.latest_commit_sequence,
        latest_event_sequence: feed.latest_event_sequence
      }
      this.catalogueInvalidation = this.catalogueGap
      this.#log('warn', {
        event: 'bar_local.event_gap',
        cursor: this.eventCursor,
        retention_floor_sequence: feed.retention_floor_sequence
      })
      return {
        ...feed,
        cursor: this.eventCursor,
        resync_required: true,
        catalogue_invalidated: this.catalogueInvalidated
      }
    }
    const catalogueEvents = feed.events.filter((event) => isCatalogueEventType(event.event_type))
    if (catalogueEvents.length > 0) {
      const latest = catalogueEvents[catalogueEvents.length - 1]
      const commitSequence = /** @type {number} */ (latest.commit_sequence)
      this.catalogueInvalidatedThrough = Math.max(this.catalogueInvalidatedThrough, commitSequence)
      this.catalogueInvalidated = true
      this.catalogueInvalidation = {
        reason: 'catalogue_event',
        event_type: latest.event_type,
        commit_sequence: commitSequence,
        operation_id: latest.operation_id ?? null,
        event_count: catalogueEvents.length
      }
      this.#log('info', {
        event: 'bar_local.catalogue_invalidated',
        event_type: latest.event_type,
        commit_sequence: commitSequence
      })
    }
    this.eventCursor = /** @type {number} */ (feed.next_cursor)
    return {
      ...feed,
      cursor: this.eventCursor,
      resync_required: this.resyncRequired,
      catalogue_invalidated: this.catalogueInvalidated
    }
  }

  /**
   * @param {number} cursor
   */
  resetEventCursor(cursor = 0) {
    const hadGap = this.resyncRequired
    this.eventCursor = requireInteger(cursor, 'cursor', { min: 0 })
    this.resyncRequired = false
    this.catalogueGap = null
    if (hadGap) {
      this.catalogueInvalidated = true
      this.catalogueInvalidation = { reason: 'resync_cursor_reset', commit_sequence: this.eventCursor }
    }
    return this.eventCursor
  }

  /**
   * Reports the catalogue invalidation state without contacting the service.
   * @returns {Record<string, unknown>}
   */
  /**
   * Redacted verified serving principal for the renderer (R04): who till
   * actions currently run as, with the generation to detect stale scope.
   * Null while a transition is in flight or no session is verified.
   * @returns {{staff_id: string|null, kind: string, generation: number, outlet_id: string, business_id: string}|null}
   */
  /** @returns {Promise<string>} the service-reported network policy */
  async currentNetworkPolicy() {
    try { await this.#assertServiceCapabilities() } catch { /* cached value stays fail-closed */ }
    return this.networkPolicy
  }

  servingPrincipal() {
    if (this.operatorTransition !== null || this.operatorLocked) return null
    const session = this.operatorSession ?? this.session
    if (session === null) return null
    return {
      staff_id: session.staff?.staff_id ?? session.staff?.id ?? null,
      kind: this.operatorSession !== null ? 'operator' : 'base',
      generation: this.operatorGeneration,
      outlet_id: session.outlet_id,
      business_id: session.business_id
    }
  }

  /**
   * Credential-free projection of the currently serving, authenticated session
   * for Main-only privilege checks. Never fall back to the base owner while
   * an operator transition is in flight.
   */
  servingSession() {
    if (this.operatorTransition !== null || this.operatorLocked) return null
    const session = this.operatorSession ?? this.session
    const staffId = resolveLocalBarStaffId(session?.staff)
    const role = session?.staff?.role
    const capabilities = session?.staff?.capabilities
    const displayName = session?.staff?.display_name
    const expiresAt = Date.parse(session?.expires_at || '')
    if (!session || !staffId || typeof role !== 'string' || !role
      || !Array.isArray(capabilities) || !capabilities.every((cap) => typeof cap === 'string')
      || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null
    return {
      business_id: session.business_id, outlet_id: session.outlet_id,
      device_id: session.device_id, authority_epoch: session.authority_epoch,
      kind: this.operatorSession !== null ? 'operator' : 'base',
      generation: this.operatorGeneration,
      staff: { staff_id: staffId, role, capabilities: [...capabilities],
        ...(typeof displayName === 'string' && displayName.trim() && displayName.length <= 200
          && !/[\x00-\x1f\x7f]/.test(displayName) ? { display_name: displayName } : {}) }
    }
  }

  /**
   * Verified serving tuple for the 0267 terminal reservation provider:
   * scope comes from the live session + local route + device credential,
   * never from renderer claims. Null during operator transitions or
   * without a session (fail-closed: the adapter refuses dispatch).
   * @returns {Promise<{business_id: string, outlet_id: string|null, device_id: string, operator_id: string|null, authority_id: string, authority_epoch: number}|null>}
   */
  async terminalReservationContext() {
    if (this.operatorTransition !== null || this.operatorLocked) return null
    const session = this.operatorSession ?? this.session
    if (session === null) return null
    let route
    try { route = this.#localRoute('command:terminal.intent_record', false) } catch { return null }
    const credential = await this.#credential()
    return {
      business_id: route.business_id,
      outlet_id: session.outlet_id ?? route.outlet_id ?? null,
      device_id: credential.device_id,
      operator_id: session.staff?.staff_id ?? session.staff?.id ?? null,
      authority_id: route.authority_id,
      authority_epoch: session.authority_epoch ?? route.authority_epoch
    }
  }

  catalogueStatus() {
    return {
      invalidated: this.catalogueInvalidated,
      resync_required: this.resyncRequired,
      retention_floor_sequence: this.catalogueGap === null
        ? null
        : this.catalogueGap.retention_floor_sequence ?? null,
      event_cursor: this.eventCursor,
      invalidated_through: this.catalogueInvalidatedThrough,
      snapshot_watermark: this.catalogueSnapshot === null ? null : this.catalogueSnapshot.snapshot_watermark,
      has_snapshot: this.catalogueSnapshot !== null,
      refresh_in_flight: this.catalogueRefreshInFlight !== null,
      invalidation: this.catalogueInvalidation
    }
  }

  /**
   * Reloads the complete catalogue through the bounded local query contract.
   * The event cursor drives invalidation: an unchanged snapshot is reused, a
   * feed gap fails closed until the caller explicitly resets the cursor, and
   * concurrent callers share one in-flight load. There is no cloud fallback.
   * @param {{
   *   filters?: Record<string, unknown>,
   *   page_size?: number,
   *   max_pages?: number,
   *   previous_snapshot?: CatalogueSnapshot|null,
   *   catalogue_version?: number|null,
   *   query_name?: string,
   *   force?: boolean
   * }} [options]
   * @returns {Promise<CatalogueRefreshResult>}
   */
  async refreshCatalogueSnapshot(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Catalogue refresh options must be an object.')
    }
    const queryName = options.query_name ?? CATALOGUE_QUERY
    this.#assertAllowedQuery(queryName)
    const pageSize = requireInteger(options.page_size ?? 200, 'page_size', { min: 1, max: 1000 })
    const maxPages = requireInteger(
      options.max_pages ?? MAX_CATALOGUE_REFRESH_PAGES,
      'max_pages',
      { min: 1, max: MAX_CATALOGUE_REFRESH_PAGES }
    )
    const route = this.#localRoute('catalogue.refresh', false)
    // The catalogue is loaded under the verified serving principal (R04),
    // never the base owner session while an operator is serving.
    const { session, credential } = await this.#requireTillAuth()
    const generation = this.operatorGeneration
    this.#assertSessionScope(session, route)
    if (this.resyncRequired) {
      throw new BarLocalAdapterError('CATALOGUE_RESYNC_REQUIRED', 'The local event feed lost history; reset the event cursor and reload the complete catalogue before selling.', {
        retrySameOperation: false,
        details: {
          resync_required: true,
          event_cursor: this.eventCursor,
          retention_floor_sequence: this.catalogueGap === null
            ? null
            : this.catalogueGap.retention_floor_sequence ?? null
        }
      })
    }
    if (options.force !== true && !this.catalogueInvalidated && this.catalogueSnapshot !== null
      && this.catalogueSnapshotGeneration === generation
      && String(this.catalogueSnapshot.scope?.actor_staff_id ?? '') === String(session.staff?.staff_id ?? session.staff?.id ?? '')) {
      return {
        snapshot: /** @type {CatalogueSnapshot} */ (this.catalogueSnapshot),
        reused: true,
        resync_required: false,
        retention_floor_sequence: null,
        event_cursor: this.eventCursor,
        catalogue_invalidated: this.catalogueInvalidated
      }
    }
    if (this.catalogueRefreshInFlight !== null) {
      return this.catalogueRefreshInFlight
    }
    const refresh = this.#refreshCatalogue(route, session, credential, {
      query_name: queryName,
      filters: options.filters ?? {},
      page_size: pageSize,
      max_pages: maxPages,
      previous_snapshot: options.previous_snapshot ?? this.catalogueSnapshot,
      catalogue_version: options.catalogue_version ?? null,
      generation
    })
    this.catalogueRefreshInFlight = refresh
    try {
      return await refresh
    } finally {
      if (this.catalogueRefreshInFlight === refresh) this.catalogueRefreshInFlight = null
    }
  }

  /**
   * @param {LocalRoute} route
   * @param {SessionState} session
   * @param {DeviceCredential} credential
   * @param {{
   *   query_name: string,
   *   filters: Record<string, unknown>,
   *   page_size: number,
   *   max_pages: number,
   *   previous_snapshot: CatalogueSnapshot|null,
   *   catalogue_version: number|null
   * }} options
   * @returns {Promise<CatalogueRefreshResult>}
   */
  async #refreshCatalogue(route, session, credential, options) {
    const snapshot = await loadCatalogueSnapshot(
      (name, filters) => this.query(name, filters),
      {
        filters: options.filters,
        query_name: options.query_name,
        page_size: options.page_size,
        max_pages: options.max_pages,
        previous_snapshot: options.previous_snapshot,
        catalogue_version: options.catalogue_version
      }
    )
    const confirmed = this.#localRoute('catalogue.refresh', false)
    this.#assertSessionScope(session, confirmed)
    if (
      confirmed.authority_id !== route.authority_id
      || confirmed.authority_epoch !== route.authority_epoch
      || confirmed.business_id !== route.business_id
      || confirmed.outlet_id !== route.outlet_id
    ) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY_EPOCH', 'The local authority changed while the catalogue was loading; reload the catalogue.')
    }
    const scope = requirePayload(snapshot.scope, 'catalogue.scope')
    if (scope.business_id !== route.business_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The catalogue snapshot belongs to a different business.')
    }
    if (scope.outlet_id !== route.outlet_id) {
      throw new BarLocalAdapterError('OUTLET_SCOPE_MISMATCH', 'The catalogue snapshot belongs to a different outlet.')
    }
    if (scope.device_id !== credential.device_id) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The catalogue snapshot belongs to a different device.')
    }
    if (
      scope.actor_staff_id !== undefined
      && session.staff.staff_id !== undefined
      && scope.actor_staff_id !== session.staff.staff_id
    ) {
      throw new BarLocalAdapterError('TENANT_SCOPE_MISMATCH', 'The catalogue snapshot belongs to a different staff member.')
    }
    if (snapshot.complete !== true) {
      throw new BarLocalAdapterError('CATALOGUE_INCOMPLETE', 'The catalogue snapshot is not complete.')
    }
    if (snapshot.page_count < 1 || snapshot.page_count > options.max_pages) {
      throw new BarLocalAdapterError('CATALOGUE_LIMIT_EXCEEDED', 'The catalogue snapshot exceeded the bounded refresh limit.')
    }
    if (options.generation !== undefined && options.generation !== this.operatorGeneration) {
      throw new BarLocalAdapterError('OPERATOR_TRANSITIONING', 'Your till session changed. Unlock again.')
    }
    if (this.resyncRequired) {
      this.catalogueInvalidated = true
    } else if (snapshot.snapshot_watermark >= this.catalogueInvalidatedThrough) {
      this.catalogueInvalidated = false
    }
    this.catalogueSnapshot = snapshot
    this.catalogueSnapshotGeneration = options.generation ?? this.operatorGeneration
    this.#log('info', {
      event: 'bar_local.catalogue_refreshed',
      snapshot_watermark: snapshot.snapshot_watermark,
      page_count: snapshot.page_count,
      catalogue_invalidated: this.catalogueInvalidated
    })
    return {
      snapshot,
      reused: false,
      resync_required: this.resyncRequired,
      retention_floor_sequence: this.catalogueGap === null
        ? null
        : this.catalogueGap.retention_floor_sequence ?? null,
      event_cursor: this.eventCursor,
      catalogue_invalidated: this.catalogueInvalidated
    }
  }

  /**
   * @returns {Promise<Record<string, unknown>>}
   */
  async healthLive() {
    const response = await this.transport.get('/v1/health/live', { correlationId: this.#newCorrelationId() })
    const body = this.#expectObject(response.body, 'liveness response')
    return body
  }

  /**
   * @returns {Promise<Record<string, unknown>>}
   */
  /**
   * Unauthenticated liveness probe (service up + database watchdog snapshot).
   * Only transport-level failures throw; an HTTP error envelope (e.g. an
   * older service without this route) is returned as the body so callers can
   * distinguish "service replied" from "service unreachable" and never raise
   * a false database-down alarm while trading works.
   */
  async healthLive() {
    const response = await this.transport.get('/v1/health/live', { correlationId: this.#newCorrelationId() })
    if (response.body && typeof response.body === 'object' && !Array.isArray(response.body)) {
      return /** @type {Record<string, unknown>} */ (response.body)
    }
    return { reachable: true, status: response.status }
  }

  // F28 capabilities handshake (cached per client instance): the paired
  // Main Server must report this build's minimum migration version and the
  // exact registry command/query counts. An older service (no endpoint,
  // older schema, different registry) refuses readiness with one repair
  // instruction instead of failing mid-sale. Keep the constants in sync
  // with packages/bar-contracts (161 commands / 109 queries at migration
  // 0298) and the latest migration shipped in the staged service package.
  async #assertServiceCapabilities() {
    if (this._capabilitiesPromise) return this._capabilitiesPromise
    this._capabilitiesPromise = (async () => {
      const updateRequired = () => new BarLocalAdapterError(
        'LOCAL_SERVICE_UPDATE_REQUIRED',
        'The Main Server is incompatible with this app. Ask an authorized Windows administrator to upgrade the existing Bar service after reconciling every till and closing shifts and tabs. Preserve the database and verified backup. No sale was taken.'
      )
      let body
      try {
        const response = await this.transport.get('/v1/capabilities', { correlationId: this.#newCorrelationId() })
        body = response.body
      } catch { throw updateRequired() }
      if (!body || typeof body !== 'object' || body.ok !== true || body.service !== 'bar-local'
        || typeof body.migration_version !== 'string' || !/^\d{4}_/.test(body.migration_version) || body.migration_version < '0298'
        || body.command_count !== 161 || body.query_count !== 109) {
        throw updateRequired()
      }
      // R17/R18: cache the authoritative service network policy for Main
      // egress gates. Unknown/missing fails closed to 'offline'.
      this.networkPolicy = ['offline', 'licence_only', 'reporting_only', 'full'].includes(body.network_policy)
        ? body.network_policy
        : 'offline'
      return body
    })()
    try { return await this._capabilitiesPromise } catch (error) { this._capabilitiesPromise = null; throw error }
  }

  async healthReady() {
    const route = this.#localRoute('health.ready', false)
    const { session, credential } = await this.#requireUnlockReadAuth()
    this.#assertSessionScope(session, route)
    let response
    try {
      response = await this.transport.get('/v1/health/ready', {
        token: session.token,
        deviceId: credential.device_id,
        correlationId: this.#newCorrelationId()
      })
    } catch (error) {
      if (error instanceof BarLocalAdapterError) {
        this.router.markUnavailable(error.code)
      }
      throw error
    }
    const body = this.#expectObject(response.body, 'readiness response')
    // A valid not-ready reply is HTTP 503 with a readiness body (no error
    // envelope) and returns below. An error envelope is a failed read:
    // surface its sanitized code/message instead of letting callers treat
    // it as an incomplete readiness shape.
    const error = normalizeErrorEnvelope(body, { status: response.status })
    if (error) {
      this.router.markUnavailable(error.code)
      throw error
    }
    await this.#assertServiceCapabilities()
    if (typeof body.ready === 'boolean' && Array.isArray(body.blockers)) {
      this.router.markReadiness(body)
    }
    return body
  }

  /**
   * @param {{
   *   filters?: Record<string, unknown>,
   *   page_size?: number,
   *   max_pages?: number,
   *   previous_snapshot?: CatalogueSnapshot|null,
   *   catalogue_version?: number|null,
   *   query_name?: string
   * }} [options]
   * @returns {Promise<CatalogueSnapshot>}
   */
  fetchCatalogueSnapshot(options = {}) {
    const queryName = options.query_name ?? CATALOGUE_QUERY
    this.#assertAllowedQuery(queryName)
    return loadCatalogueSnapshot((name, filters) => this.query(name, filters), options)
  }

  /**
   * @param {unknown} cart
   * @param {CatalogueSnapshot} snapshot
   */
  checkCart(cart, snapshot) {
    return checkCartAgainstSnapshot(cart, snapshot)
  }

  close() {
    this.transport.close()
    this.journal.close()
  }
}

/**
 * @param {ConstructorParameters<typeof BarLocalClient>[0]} options
 * @returns {BarLocalClient}
 */
export function createBarLocalClient(options) {
  return new BarLocalClient(options)
}
