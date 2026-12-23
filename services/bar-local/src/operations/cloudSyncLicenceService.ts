import type { ServiceConfig } from '../config.js'
import type { CloudRecoveryAuthoritySignerProvider } from '../admin.js'
import { requestCloudRecoveryOwnerBinding } from './cloudRecovery.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import { assertCurrentOwner, createCloudRecoveryServiceSessionProvider } from './cloudRecoveryServiceSession.js'
import { cloudSyncLicenceProject, createCloudSyncLicenceAccount, createCloudSyncLicenceTransport } from './cloudSyncLicenceAccount.js'
import { CloudSyncLicenceError } from './cloudSyncLicenceWorker.js'
import { describeEntitlementTrust } from './entitlementGrants.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type Actor = { readonly role: string; readonly staff_id: string; readonly device_id: string; readonly capabilities: readonly string[] }
type Scope = CloudRecoveryScopeV1 & { readonly device_id: string }
const same = (a: CloudRecoveryScopeV1 | null, b: CloudRecoveryScopeV1) => !!a && a.business_id === b.business_id
  && a.authority_id === b.authority_id && a.authority_epoch === b.authority_epoch

/** Trusted service composition. The dedicated credential store cannot be
 * used by the recovery scheduler or reporting worker. */
export function createCloudSyncLicenceService(config: ServiceConfig, signer: CloudRecoveryAuthoritySignerProvider | null) {
  const project = cloudSyncLicenceProject(config)
  const transport = createCloudSyncLicenceTransport(config)
  const configured = !!(project && transport && signer && config.backup.keyConfigured && config.backup.keyFile
    && config.replication.adminDatabaseUrl && config.replication.pgDataDir
    && config.entitlement.publicKeyFile && config.entitlement.keyId)
  const available = configured && ['full', 'licence_only'].includes(config.networkPolicy)
  const account = createCloudSyncLicenceAccount(config)
  const locks = new Map<string, Promise<unknown>>()
  const attempts = new Map<string, { at: number; count: number }>()
  function locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(run)
    locks.set(key, next)
    void next.finally(() => { if (locks.get(key) === next) locks.delete(key) }).catch(() => undefined)
    return next
  }
  function sessionsForDevice(deviceId: string) {
    if (!UUID.test(deviceId)) throw new CloudSyncLicenceError('CAPABILITY_DENIED', 'A paired Bar device is required.')
    const provider = createCloudRecoveryServiceSessionProvider(config, { purpose: 'licence', deviceId })
    return {
      getStatus: provider.getStatus,
      getVerifiedOwnerSession: provider.getVerifiedOwnerSession,
      clear: provider.store.clear
    }
  }
  function runForDevice<T>(deviceId: string, run: () => Promise<T>): Promise<T> {
    if (!UUID.test(deviceId)) throw new CloudSyncLicenceError('CAPABILITY_DENIED', 'A paired Bar device is required.')
    return locked(`licence:${deviceId.toLowerCase()}`, run)
  }
  return Object.freeze({
    available, transport, sessionsForDevice, runForDevice,
    async isAvailableFor(scope: CloudRecoveryScopeV1 | null): Promise<boolean> {
      if (!available || !signer || !scope) return false
      try { return (await describeEntitlementTrust(config)).configured && !!await signer.forScope(scope) } catch { return false }
    },
    async enroll(input: { readonly consent: unknown; readonly scope: Scope; readonly actor: Actor; readonly account: unknown;
      readonly getAuthority: () => Promise<CloudRecoveryScopeV1 | null> }) {
      const { actor } = input
      const requested = input.scope
      const scope: CloudRecoveryScopeV1 = { business_id: requested.business_id, authority_id: requested.authority_id, authority_epoch: requested.authority_epoch }
      if (!available || !project || !signer) throw new CloudSyncLicenceError('SERVICE_UNAVAILABLE', 'The approved licence service is not configured or enabled.')
      if (input.consent !== true || actor.role !== 'owner' || !actor.capabilities.includes('settings.manage')
        || !UUID.test(actor.staff_id) || !UUID.test(actor.device_id) || actor.device_id !== requested.device_id
        || !UUID.test(scope.business_id) || !UUID.test(scope.authority_id) || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) {
        throw new CloudSyncLicenceError('CAPABILITY_DENIED', 'Explicit consent from the local Bar owner and exact paired device are required.')
      }
      const key = `licence:${actor.device_id.toLowerCase()}`
      return runForDevice(actor.device_id, async () => {
        const now = Date.now()
        for (const [k, value] of attempts) if (now - value.at > 15 * 60_000) attempts.delete(k)
        const limitKey = `${key}:${actor.staff_id}`
        const limit = attempts.get(limitKey) ?? { at: now, count: 0 }
        if (limit.count >= 10) throw new CloudSyncLicenceError('CAPABILITY_DENIED', 'Too many licence account attempts. Try again later.')
        limit.count++; attempts.set(limitKey, limit)
        const assertCurrent = async () => {
          if (!same(await input.getAuthority(), scope) || !await assertCurrentOwner(config, scope, actor.staff_id)) {
            throw new CloudSyncLicenceError('ENTITLEMENT_DELIVERY_STALE', 'The local owner or Bar authority changed. Sign in again.')
          }
        }
        await assertCurrent()
        if (!(await describeEntitlementTrust(config)).configured) throw new CloudSyncLicenceError('SERVICE_UNAVAILABLE', 'The protected entitlement verification key is unavailable.')
        const authority = await signer.forScope(scope)
        if (!authority) throw new CloudSyncLicenceError('SERVICE_UNAVAILABLE', 'The protected Bar authority signer is unavailable.')
        const result = await account(input.account)
        if (result.status !== 'signed_in') return { status: result.status }
        await assertCurrent()
        const binding = await requestCloudRecoveryOwnerBinding({ projectOrigin: project.origin, publishableKey: project.key,
          timeoutMs: project.timeout, jwt: result.accessToken, scope, localOwnerStaffId: actor.staff_id,
          expectedAuthUserId: result.userId, authorityCertificate: authority.certificate,
          signChallenge: async challenge => { await assertCurrent(); return authority.signChallenge(challenge) } })
        await assertCurrent()
        const provider = createCloudRecoveryServiceSessionProvider(config, { purpose: 'licence', deviceId: actor.device_id })
        await provider.store.enroll({ scope, accessToken: result.accessToken, refreshToken: result.refreshToken,
          ownerBinding: binding, email: result.email })
        return { status: 'verified' as const, binding_id: binding.binding_id }
      })
    }
  })
}

export type CloudSyncLicenceService = ReturnType<typeof createCloudSyncLicenceService>
