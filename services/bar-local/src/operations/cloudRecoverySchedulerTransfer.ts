import { createHash } from 'node:crypto'
import path from 'node:path'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { ServiceConfig } from '../config.js'
import type { CloudRecoveryAuthoritySignerProvider, CloudRecoveryPackageProvider } from '../admin.js'
import type { CloudRecoveryCutoffV1, CloudRecoveryScopeV1 } from './cloudRecovery.js'
import { requestCloudRecoveryStatus } from './cloudRecovery.js'
import { loadEncryptionKey } from './backup.js'
import { readCloudRecoveryPackage, uploadCloudRecoveryPackage } from './cloudRecoveryTransfer.js'
import type { CloudRecoverySchedulerDependenciesV1 } from './cloudRecoveryScheduler.js'
import type { CloudRecoveryServiceSessionProviderV1 } from './cloudRecoveryServiceSession.js'

export type CloudRecoverySchedulerInfrastructureV1 = Pick<CloudRecoverySchedulerDependenciesV1,
  'interval_ms' | 'now'>

/** Trusted local proofs the service supplies; a bootstrap cannot replace them. */
export type CloudRecoverySchedulerLocalAuthorityV1 = Pick<CloudRecoverySchedulerDependenciesV1,
  'getScope' | 'getReadiness' | 'tryAcquirePrimaryLease'>

/**
 * Connect the reviewed package, protected owner-session and receiver protocols
 * to the scheduler. Trusted scope/readiness/lease and package collection still
 * come from the service bootstrap; this adapter never invents those proofs.
 */
export function createCloudRecoverySchedulerTransferDependencies(options: {
  readonly config: ServiceConfig
  readonly packages: CloudRecoveryPackageProvider
  readonly authority: CloudRecoveryAuthoritySignerProvider
  readonly sessions: CloudRecoveryServiceSessionProviderV1
  readonly infrastructure: CloudRecoverySchedulerInfrastructureV1
  readonly localAuthority: CloudRecoverySchedulerLocalAuthorityV1
}): Omit<CloudRecoverySchedulerDependenciesV1, 'store'> {
  const { config } = options
  const projectOrigin = config.cloudRecovery.projectOrigin
  const publishableKey = config.cloudRecovery.publishableKey
  if (!projectOrigin || !publishableKey || !config.backup.keyFile) {
    throw new Error('A configured private recovery project and protected local retry-state key are required for the scheduler transfer adapter.')
  }
  const packageRoot = path.join(config.backup.dir, 'cloud-recovery', 'packages')
  const stateDirectory = path.join(config.backup.dir, 'cloud-recovery', 'upload-state')
  const expectedDirectory = (requestId: string) => path.join(packageRoot, requestId)
  const manifestDigest = (manifest: unknown) => createHash('sha256').update(canonicalJson(manifest)).digest('hex')
  const lsnValue = (value: unknown): bigint | null => {
    if (typeof value !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(value)) return null
    const [high, low] = value.split('/')
    try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
  }
  const sameScope = (left: CloudRecoveryScopeV1, right: CloudRecoveryScopeV1) =>
    left.business_id === right.business_id && left.authority_id === right.authority_id
      && left.authority_epoch === right.authority_epoch

  return Object.freeze({
    ...options.infrastructure,
    ...options.localAuthority,
    getVerifiedOwnerSession: (scope: CloudRecoveryScopeV1) => options.sessions.getVerifiedOwnerSession(scope),
    prepareExactPackage: async ({ scope, requestId, cutoff }: { scope: CloudRecoveryScopeV1; requestId: string; cutoff?: CloudRecoveryCutoffV1 }) => {
      const signer = await options.authority.forScope(scope)
      if (!signer) throw new Error('The protected authority signer is unavailable for this exact Bar scope.')
      const prepared = await options.packages.prepare({
        scope,
        requestId,
        cutoff,
        packageRoot,
        signManifest: manifest => signer.signManifest(manifest)
      })
      if (!prepared || prepared.manifest.package_id !== requestId
        || !sameScope(prepared.manifest, scope)
        || path.resolve(prepared.package_directory).toLowerCase() !== path.resolve(expectedDirectory(requestId)).toLowerCase()) {
        throw new Error('The local recovery collector did not produce this exact immutable package and Bar scope.')
      }
      const saved = await readCloudRecoveryPackage(prepared.package_directory, scope)
      const digest = manifestDigest(prepared.manifest)
      if (canonicalJson(saved.manifest) !== canonicalJson(prepared.manifest)
        || saved.manifest_signature !== prepared.manifest_signature
        || saved.manifest.package_id !== requestId) {
        throw new Error('The persisted recovery package differs from the exact signed package returned by the collector.')
      }
      if (cutoff && (!prepared.cutoff || prepared.cutoff.trigger_id !== cutoff.trigger_id
        || prepared.cutoff.operation_id !== cutoff.operation_id
        || prepared.cutoff.commit_sequence < cutoff.commit_sequence
        || (cutoff.wal_flush_lsn !== null
          && (lsnValue(prepared.cutoff.wal_flush_lsn) === null || lsnValue(cutoff.wal_flush_lsn) === null
            || lsnValue(prepared.cutoff.wal_flush_lsn)! < lsnValue(cutoff.wal_flush_lsn)!))
        || prepared.cutoff.recoverable_at !== saved.manifest.recoverable_at
        || Date.parse(prepared.cutoff.recoverable_at) < Date.parse(cutoff.committed_at))) {
        throw new Error('The collector did not prove that this exact package cutoff covers the committed trigger sequence and WAL position.')
      }
      if (!saved.manifest.cutoff || (cutoff && saved.manifest.cutoff.cutoff_id !== cutoff.trigger_id)
        || !prepared.cutoff
        || prepared.cutoff.commit_sequence !== saved.manifest.cutoff.commit_sequence
        || prepared.cutoff.wal_flush_lsn !== saved.manifest.cutoff.wal_flush_lsn) {
        throw new Error('The signed package cutoff identity does not match the collector proof for this exact Bar request.')
      }
      return Object.freeze({
        package_id: requestId,
        business_id: scope.business_id,
        authority_id: scope.authority_id,
        authority_epoch: scope.authority_epoch,
        manifest_sha256: digest,
        object_ids: Object.freeze(saved.manifest.objects.map(object => object.object_id)),
        coverage_verified: true as const,
        chain_integrity_verified: true as const,
        key_material_included: false as const,
        cutoff: Object.freeze({
          trigger_id: prepared.cutoff.trigger_id,
          operation_id: prepared.cutoff.operation_id,
          commit_sequence: prepared.cutoff.commit_sequence,
          wal_flush_lsn: prepared.cutoff.wal_flush_lsn,
          committed_at: cutoff?.committed_at ?? prepared.cutoff.committed_at,
          recoverable_at: prepared.cutoff.recoverable_at
        })
      })
    },
    uploadExactPackage: async ({ scope, requestId, expectedManifestSha256, authJwt }: { scope: CloudRecoveryScopeV1; requestId: string; expectedManifestSha256: string; authJwt: string }) => {
      const signer = await options.authority.forScope(scope)
      if (!signer) throw new Error('The protected authority signer is unavailable while reconciling this exact recovery request.')
      const saved = await readCloudRecoveryPackage(expectedDirectory(requestId), scope)
      if (saved.manifest.package_id !== requestId || manifestDigest(saved.manifest) !== expectedManifestSha256) {
        throw new Error('The saved recovery package does not match the scheduler’s exact request ID and manifest digest.')
      }
      const retryKey = loadEncryptionKey({ keyFile: config.backup.keyFile, env: process.env })
      let upload: Awaited<ReturnType<typeof uploadCloudRecoveryPackage>>
      try {
        upload = await uploadCloudRecoveryPackage({
          projectOrigin,
          publishableKey,
          jwt: authJwt,
          timeoutMs: config.cloudRecovery.requestTimeoutMs,
          packageDirectory: saved.package_directory,
          stateDirectory,
          stateKey: retryKey.material,
          scope,
          manifest: saved.manifest,
          manifestSignature: saved.manifest_signature,
          authorityCertificate: signer.certificate,
          files: saved.files
        })
      } finally { retryKey.material.fill(0) }
      if (upload.acknowledgement.package_id !== requestId
        || !sameScope(upload.acknowledgement, scope)
        || upload.acknowledgement.manifest_sha256 !== expectedManifestSha256) {
        throw new Error('The receiver acknowledgement did not match the scheduled Bar package.')
      }
      const confirmed = await requestCloudRecoveryStatus({
        projectOrigin,
        publishableKey,
        timeoutMs: config.cloudRecovery.requestTimeoutMs,
        jwt: authJwt,
        scope
      })
      if (confirmed.owner_link !== 'verified'
        || confirmed.business_id !== scope.business_id
        || confirmed.authority_id !== scope.authority_id
        || confirmed.authority_epoch !== scope.authority_epoch
        || confirmed.last_recoverable_at !== upload.acknowledgement.recoverable_at
        || !confirmed.last_acknowledged_at
        || confirmed.restore_available !== true) {
        throw new Error('The receiver acknowledgement was not confirmed by current owner-authorized recoverable status.')
      }
      return Object.freeze({ acknowledgement: upload.acknowledgement, manifest_sha256: expectedManifestSha256 })
    }
  })
}
