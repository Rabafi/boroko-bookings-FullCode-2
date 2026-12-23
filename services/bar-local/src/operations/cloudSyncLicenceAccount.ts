import type { ServiceConfig } from '../config.js'
import { requestRecoveryAction, validateCloudRecoveryOwnerBinding } from './cloudRecovery.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import { CloudSyncLicenceError } from './cloudSyncLicenceWorker.js'
import type { CloudSyncLicenceTransportV1 } from './cloudSyncLicenceWorker.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
type RecordValue = Record<string, unknown>
const record = (v: unknown): RecordValue | null => v && typeof v === 'object' && !Array.isArray(v) ? v as RecordValue : null

/** Only the configured HTTPS project and public key are accepted. No URL or
 * key can be provided by the renderer or an enrollment request. */
export function cloudSyncLicenceProject(config: ServiceConfig): { origin: string; key: string; timeout: number } | null {
  const { projectOrigin, publishableKey, requestTimeoutMs } = config.cloudRecovery
  if (!projectOrigin || !publishableKey || publishableKey.length < 20 || publishableKey.length > 512 || /\s/.test(publishableKey)) return null
  let origin: URL
  try { origin = new URL(projectOrigin) } catch { return null }
  if (origin.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(origin.hostname)
    || origin.username || origin.password || origin.port || origin.pathname !== '/' || origin.search || origin.hash) return null
  let publicKey = publishableKey.startsWith('sb_publishable_')
  if (!publicKey && JWT.test(publishableKey)) {
    try { publicKey = JSON.parse(Buffer.from(publishableKey.split('.')[1], 'base64url').toString('utf8')).role === 'anon' } catch { /* invalid key */ }
  }
  return publicKey ? { origin: origin.origin, key: publishableKey, timeout: requestTimeoutMs } : null
}

async function boundedJson(response: Response): Promise<RecordValue> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The licence account service returned no response.')
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 64 * 1024) { await reader.cancel(); throw new Error('The licence account response exceeded its limit.') }
      chunks.push(Buffer.from(part.value))
    }
  } finally { reader.releaseLock() }
  let value: unknown
  try { value = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch { throw new Error('The licence account response was invalid.') }
  const row = record(value)
  if (!row) throw new Error('The licence account response was invalid.')
  return row
}

/** Fixed-purpose auth operations. Credentials are held only for this request;
 * tokens are handed directly to the protected service store. */
export function createCloudSyncLicenceAccount(config: ServiceConfig, fetcher: typeof fetch = fetch) {
  const project = cloudSyncLicenceProject(config)
  return async (input: unknown): Promise<{ status: 'verification_pending' | 'verification_sent' } |
    { status: 'signed_in'; accessToken: string; refreshToken: string; email: string; userId: string }> => {
    if (!project) throw new CloudSyncLicenceError('SERVICE_UNAVAILABLE', 'The approved licence project is not configured.')
    if (!['full', 'licence_only'].includes(config.networkPolicy)) throw new CloudSyncLicenceError('NETWORK_POLICY', 'Licence account access is disabled.')
    const row = record(input)
    const action = row?.action
    const keys = action === 'sign_in' || action === 'sign_up' ? ['action', 'email', 'password']
      : action === 'verify' ? ['action', 'email', 'token'] : action === 'resend' ? ['action', 'email'] : null
    if (!row || !keys || Object.keys(row).sort().join('|') !== keys.sort().join('|')
      || typeof row.email !== 'string' || row.email.length > 254 || !EMAIL.test(row.email.trim())) {
      throw new Error('Enter a valid licence account request.')
    }
    const email = row.email.trim().toLowerCase()
    if ((action === 'sign_in' || action === 'sign_up') && (typeof row.password !== 'string'
      || row.password.length < (action === 'sign_up' ? 12 : 1) || row.password.length > 4096)) throw new Error('Enter a valid licence account password.')
    if (action === 'verify' && (typeof row.token !== 'string' || !/^\d{6,10}$/.test(row.token))) throw new Error('Enter the licence account verification code.')
    const endpoint = new URL(action === 'sign_in' ? '/auth/v1/token?grant_type=password'
      : action === 'sign_up' ? '/auth/v1/signup' : action === 'verify' ? '/auth/v1/verify' : '/auth/v1/resend', project.origin)
    const body = action === 'sign_in' || action === 'sign_up' ? { email, password: row.password }
      : action === 'verify' ? { email, token: row.token, type: 'signup' } : { email, type: 'signup' }
    const response = await fetcher(endpoint, { method: 'POST', headers: { apikey: project.key, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(project.timeout) })
    if (!response.ok || (response.url && response.url !== endpoint.toString())) throw new Error('The licence account service refused this request.')
    const result = await boundedJson(response)
    if (action === 'resend') return { status: 'verification_sent' }
    if (action === 'sign_up' && !result.access_token) return { status: 'verification_pending' }
    const user = record(result.user)
    if (!user || typeof user.id !== 'string' || !UUID.test(user.id) || typeof user.email !== 'string' || user.email.trim().toLowerCase() !== email
      || typeof user.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(user.email_confirmed_at))
      || typeof result.access_token !== 'string' || !JWT.test(result.access_token)
      || typeof result.refresh_token !== 'string' || result.refresh_token.length < 16 || result.refresh_token.length > 8192) {
      throw new Error('Verify the licence account email and sign in again.')
    }
    return { status: 'signed_in', accessToken: result.access_token, refreshToken: result.refresh_token, email, userId: user.id }
  }
}

/** Verify an existing owner link with the licence identity action. A revoked
 * link may return a challenge; it is never signed by this read-only check. */
export async function verifyCloudSyncLicenceLink(config: ServiceConfig, scope: CloudRecoveryScopeV1, jwt: string,
  localOwnerStaffId: string, requestAction: typeof requestRecoveryAction = requestRecoveryAction) {
  const project = cloudSyncLicenceProject(config)
  if (!project || !['full', 'licence_only'].includes(config.networkPolicy)) throw new CloudSyncLicenceError('NETWORK_POLICY', 'Licence link verification is disabled.')
  const reply = await requestAction({ projectOrigin: project.origin, publishableKey: project.key, timeoutMs: project.timeout,
    jwt, action: { action: 'begin_owner_link', ...scope, local_owner_staff_id: localOwnerStaffId } })
  const data = record(reply.data) ?? reply
  const binding = validateCloudRecoveryOwnerBinding(data.owner_link, scope)
  return binding?.local_owner_staff_id === localOwnerStaffId ? binding : null
}

/** The only transport operation is the existing versioned licence action. */
export function createCloudSyncLicenceTransport(config: ServiceConfig): CloudSyncLicenceTransportV1 | null {
  const project = cloudSyncLicenceProject(config)
  if (!project) return null
  return Object.freeze({
    async deliver(input: Parameters<CloudSyncLicenceTransportV1['deliver']>[0]) {
      if (!['full', 'licence_only'].includes(config.networkPolicy)) throw new CloudSyncLicenceError('NETWORK_POLICY', 'Licence delivery is disabled.')
      try {
        return await requestRecoveryAction({ projectOrigin: project.origin, publishableKey: project.key, timeoutMs: project.timeout,
          jwt: input.owner.jwt, action: { action: 'sync_entitlement_grant_v2', ...input.scope, delivery_id: input.delivery_id,
            request_digest: input.request_digest, supported_features: [...input.supported_features] } })
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        if (/terms changed since this delivery was reserved|authority generation has changed or the owner link was revoked/.test(message)) {
          throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_STALE', 'The licence terms or owner link changed. Retry after verifying the owner link.')
        }
        if (/already bound to a different request/.test(message)) throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_CONFLICT', 'This licence delivery identity belongs to a different request.')
        throw error
      }
    }
  })
}
