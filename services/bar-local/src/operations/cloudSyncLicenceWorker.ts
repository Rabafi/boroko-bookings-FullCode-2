import { createHash } from 'node:crypto'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import type { CloudRecoveryOwnerSessionV1 } from './cloudRecoveryScheduler.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DIGEST = /^[0-9a-f]{64}$/

type LicenceScope = CloudRecoveryScopeV1 & { readonly device_id: string }
type LicenceActor = { readonly role: string; readonly staff_id: string; readonly device_id: string; readonly capabilities: readonly string[] }
type LinkStatus = { readonly signed_in: boolean; readonly user_id?: string; readonly binding_id?: string; readonly local_owner_staff_id?: string }
type InstalledGrant = { readonly activated: boolean; readonly business_id: string | null; readonly version: number; readonly digest: string | null }

/** Internal composition only. Implementations must use the approved, pinned
 * Cloud Sync transport; no renderer-supplied URL, credentials or action. */
export interface CloudSyncLicenceTransportV1 {
  deliver(input: {
    readonly purpose: 'licence_delivery'
    readonly action: 'sync_entitlement_grant_v2'
    readonly scope: LicenceScope
    readonly delivery_id: string
    readonly request_digest: string
    readonly supported_features: readonly string[]
    readonly owner: CloudRecoveryOwnerSessionV1
  }): Promise<unknown>
}

export class CloudSyncLicenceError extends Error {
  constructor(readonly code: 'NETWORK_POLICY' | 'SERVICE_UNAVAILABLE' | 'CAPABILITY_DENIED' | 'ENTITLEMENT_DELIVERY_STALE' | 'ENTITLEMENT_DELIVERY_CONFLICT', message: string) {
    super(message)
    this.name = 'CloudSyncLicenceError'
  }
}

function sameAuthority(a: CloudRecoveryScopeV1 | null, b: CloudRecoveryScopeV1): boolean {
  return !!a && a.business_id === b.business_id && a.authority_id === b.authority_id && a.authority_epoch === b.authority_epoch
}

function validAuthority(scope: CloudRecoveryScopeV1 | null): scope is CloudRecoveryScopeV1 {
  return !!scope && UUID.test(scope.business_id) && UUID.test(scope.authority_id)
    && Number.isSafeInteger(scope.authority_epoch) && scope.authority_epoch >= 0
}

/** Matches the version 2 Main coordinator request. Feature order is canonical. */
export function cloudSyncLicenceRequestDigest(scope: LicenceScope, features: readonly string[]): string {
  if (!validAuthority(scope) || !UUID.test(scope.device_id) || !Array.isArray(features) || !features.length || features.length > 500
    || features.some(feature => typeof feature !== 'string' || !feature.length || feature.length > 80)) {
    throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_CONFLICT', 'The licence request scope is invalid.')
  }
  const fields = {
    business_id: scope.business_id.toLowerCase(), authority_id: scope.authority_id.toLowerCase(),
    authority_epoch: scope.authority_epoch, device_id: scope.device_id.toLowerCase(),
    supported_features: [...new Set(features)].sort(), purpose: 'licence_delivery',
    action: 'sync_entitlement_grant', contract: 2
  }
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

/** Construct only at the trusted service composition root. A missing transport
 * fails closed before any session refresh. The installer must be the existing
 * signature-verified atomic activation and readback path. */
export function createCloudSyncLicenceWorker<T extends InstalledGrant>(deps: {
  readonly transport: CloudSyncLicenceTransportV1 | null
  readonly supportedFeatures: readonly string[]
  readonly getPolicy: () => Promise<string> | string
  readonly getAuthority: () => Promise<CloudRecoveryScopeV1 | null>
  readonly sessions: {
    getVerifiedOwnerSession(scope: CloudRecoveryScopeV1): Promise<CloudRecoveryOwnerSessionV1 | null>
    getStatus(scope: CloudRecoveryScopeV1): Promise<LinkStatus>
  }
  readonly installVerifiedGrant: (actor: LicenceActor, grant: unknown) => Promise<T>
}) {
  const stale = (message: string): never => { throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_STALE', message) }
  return Object.freeze({
    async deliver(input: { readonly actor: LicenceActor; readonly delivery_id: string; readonly request_digest: string }) {
      const { actor } = input
      if (actor.role !== 'owner' || !actor.capabilities.includes('settings.manage') || !UUID.test(actor.staff_id) || !UUID.test(actor.device_id)) {
        throw new CloudSyncLicenceError('CAPABILITY_DENIED', 'Only the signed-in local Bar owner can receive a licence.')
      }
      const policy = await deps.getPolicy()
      if (policy !== 'full' && policy !== 'licence_only') throw new CloudSyncLicenceError('NETWORK_POLICY', 'Licence delivery is disabled by this Bar network policy.')
      if (!deps.transport) throw new CloudSyncLicenceError('SERVICE_UNAVAILABLE', 'The approved Cloud Sync licence transport is not configured.')
      const authority = await deps.getAuthority()
      if (!validAuthority(authority)) return stale('The active Bar authority could not be verified.')
      const scope: LicenceScope = { ...authority, device_id: actor.device_id }
      if (!UUID.test(input.delivery_id) || !DIGEST.test(input.request_digest)
        || cloudSyncLicenceRequestDigest(scope, deps.supportedFeatures) !== input.request_digest) {
        throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_CONFLICT', 'The licence request does not match this Bar and device.')
      }
      // These providers are service-owned and may refresh credentials only after
      // the purpose and transport checks above.
      const owner = await deps.sessions.getVerifiedOwnerSession(authority)
      const before = await deps.sessions.getStatus(authority)
      if (!owner || owner.auth_email_verified !== true || owner.owner_link_verified !== true || !sameAuthority(owner, authority)
        || owner.local_owner_staff_id !== actor.staff_id || !before.signed_in || before.user_id !== owner.auth_user_id
        || before.local_owner_staff_id !== actor.staff_id || !before.binding_id) return stale('The verified owner link does not match this Bar.')
      const currentPolicy = await deps.getPolicy()
      if (currentPolicy !== 'full' && currentPolicy !== 'licence_only') {
        throw new CloudSyncLicenceError('NETWORK_POLICY', 'Licence delivery was disabled before dispatch.')
      }
      const reply = await deps.transport.deliver({ purpose: 'licence_delivery', action: 'sync_entitlement_grant_v2',
        scope, delivery_id: input.delivery_id, request_digest: input.request_digest,
        supported_features: [...new Set(deps.supportedFeatures)].sort(), owner })
      const current = await deps.getAuthority()
      const after = await deps.sessions.getStatus(authority)
      if (!sameAuthority(current, authority) || !after.signed_in || after.user_id !== owner.auth_user_id
        || after.local_owner_staff_id !== actor.staff_id || after.binding_id !== before.binding_id) {
        return stale('The Bar authority or verified owner link changed during licence delivery.')
      }
      const row = reply && typeof reply === 'object' && !Array.isArray(reply) ? reply as Record<string, unknown> : null
      if (!row || row.delivery_id !== input.delivery_id || row.request_digest !== input.request_digest
        || (row.terms_digest != null && (typeof row.terms_digest !== 'string' || !DIGEST.test(row.terms_digest)))
        || !row.grant || typeof row.grant !== 'object' || Array.isArray(row.grant)
        || (row.grant as Record<string, unknown>).business_id !== authority.business_id
        || !Number.isSafeInteger((row.grant as Record<string, unknown>).version)
        || Number((row.grant as Record<string, unknown>).version) < 1) {
        return stale('The licence reply did not match the exact request and Bar.')
      }
      const installed = await deps.installVerifiedGrant(actor, row.grant)
      if (!installed.activated || installed.business_id !== authority.business_id || !Number.isSafeInteger(installed.version)
        || installed.version < Number((row.grant as Record<string, unknown>).version)
        || typeof installed.digest !== 'string' || !DIGEST.test(installed.digest)) {
        return stale('The verified licence installation could not be read back.')
      }
      return { delivery_id: input.delivery_id, request_digest: input.request_digest,
        terms_digest: typeof row.terms_digest === 'string' ? row.terms_digest : null, entitlement: installed }
    }
  })
}
