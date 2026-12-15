import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, hkdfSync, randomBytes, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { appendFile, lstat, mkdir, open, readFile, realpath, rename, rm, statfs } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { EncryptionKey } from './backup.js'
import { verifyRecoveryManifest } from './recoveryManifest.js'
import type { RecoveryManifest } from './recoveryManifest.js'
import { verifyWalArchiveFile } from './walArchive.js'
import type {
  CloudRecoveryAcknowledgementV1,
  CloudRecoveryManifestV1,
  CloudRecoveryObjectV1,
  CloudRecoveryScopeV1,
  CloudRecoveryUploadReservationV1
} from './cloudRecovery.js'
import type {
  CloudRecoveryDatabaseFileInventoryV1,
  CloudRecoveryInventoryQueryV1
} from './cloudRecoveryAssetInventory.js'
import {
  inspectCloudRecoveryDatabaseFileInventoryV1,
  validateCloudRecoveryDatabaseFileInventoryV1
} from './cloudRecoveryAssetInventory.js'
import {
  buildCloudRecoveryManifestV1,
  requestRecoveryAction,
  validateCloudRecoveryAcknowledgement,
  validateCloudRecoveryManifest,
  validateCloudRecoveryRestorePackage,
  validateCloudRecoveryUploadReservation
} from './cloudRecovery.js'

const STATE_MAGIC = Buffer.from('TBCRST01', 'ascii')
const STATE_NONCE_BYTES = 12
const STATE_TAG_BYTES = 16
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024
const MAX_STATE_BYTES = 2 * 1024 * 1024
// The private receiver caps an individual object at 64 GiB. Apply the same
// finite ceiling to the whole download so a valid manifest cannot exhaust the
// local disk through an unbounded object set.
export const MAX_CLOUD_RECOVERY_PACKAGE_DOWNLOAD_BYTES = 64 * 1024 * 1024 * 1024
const PACKAGE_MAGIC = Buffer.from('TBRCLOUD1', 'ascii')
const BASE_CONTAINER_MAGIC = Buffer.from('TBBBASE1', 'ascii')
const ARTIFACT_CONTAINER_MAGIC = Buffer.from('TBREXTRA1', 'ascii')
const CLOUD_NONCE_BYTES = 12
const activeCloudRecoveryUploads = new Map<string, Promise<{ acknowledgement: CloudRecoveryAcknowledgementV1; replayed: boolean }>>()

export interface CloudRecoveryPackageFileV1 {
  readonly object_id: string
  /** Relative path beneath the sealed, immutable local package directory. */
  readonly relative_path: string
}

export interface CloudRecoveryExtraArtifactsV1 {
  readonly coverage: 'complete' | 'verified_empty' | 'unknown'
  readonly root: string
  /**
   * Paths identify bytes inside an immutable staging root only. The current
   * cloud artifact format does not bind an external asset to a Bar record or
   * candidate restore destination, so external assets may not be packaged
   * until that signed mapping contract is added.
   */
  readonly files: readonly { readonly relative_path: string }[]
}

export interface CloudRecoveryPackageBuildOptionsV1 {
  readonly packageRoot: string
  readonly scope: CloudRecoveryScopeV1
  readonly packageId: string
  readonly createdAt: string
  readonly recoverableAt: string
  readonly observedAt: string
  readonly databaseWalFlushLsn: string
  readonly databaseName: string
  readonly postgresMajor: number
  readonly systemIdentifier: string
  /** Exact durable cutoff identity and covered position this package proves. */
  readonly cutoff: {
    readonly cutoff_id: string
    readonly commit_sequence: number
    readonly wal_flush_lsn: string
  }
  readonly walSegmentSizeBytes: number
  readonly baseRoot: string
  readonly baseManifest: RecoveryManifest
  readonly backupKey: EncryptionKey
  readonly walRoot: string
  readonly walKey: Buffer
  readonly walSegments: readonly { readonly segment_name: string; readonly start_lsn: string; readonly end_lsn: string }[]
  readonly externalAssets: CloudRecoveryExtraArtifactsV1
  /** The trusted active local PostgreSQL client, used to verify this exact Bar's file records. */
  readonly inventoryClient: CloudRecoveryInventoryQueryV1
  /** Collector-sampled read-only inventory, captured before the exact recoverable cutoff. */
  readonly assetInventorySnapshot?: CloudRecoveryDatabaseFileInventoryV1
  readonly deviceJournals: CloudRecoveryExtraArtifactsV1
  readonly pendingOperations: CloudRecoveryExtraArtifactsV1
  readonly signManifest: (manifest: CloudRecoveryManifestV1) => Promise<string>
}

export interface CloudRecoveryPackageBuildResultV1 {
  readonly package_directory: string
  readonly manifest: CloudRecoveryManifestV1
  readonly manifest_signature: string
  readonly key_fingerprint: string
  readonly files: readonly CloudRecoveryPackageFileV1[]
  /** Local signed-package proof tying one durable trigger to its included WAL cutoff. */
  readonly cutoff?: {
    readonly trigger_id: string
    readonly operation_id: string | null
    readonly commit_sequence: number
    readonly wal_flush_lsn: string
    readonly committed_at: string
    readonly recoverable_at: string
  }
}

export interface CloudRecoveryDownloadedPackageV1 {
  readonly package_directory: string
  readonly manifest: CloudRecoveryManifestV1
  readonly acknowledgement: CloudRecoveryAcknowledgementV1
  readonly manifest_signature_b64: string
  readonly authority_public_key_b64: string
  readonly authority_key_fingerprint: string
  readonly files: readonly CloudRecoveryPackageFileV1[]
}

interface ObjectUploadState {
  object_id: string
  state: 'reserved' | 'creating' | 'uploading' | 'uploaded' | 'unknown'
  upload_url: string | null
  confirmed_offset: number
}

interface UploadCheckpoint {
  version: 1
  business_id: string
  authority_id: string
  authority_epoch: number
  package_id: string
  manifest_sha256: string
  upload_session_id: string
  expires_at: string
  state: 'uploading' | 'unknown' | 'acknowledged'
  objects: ObjectUploadState[]
  acknowledgement?: CloudRecoveryAcknowledgementV1
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function lsnValue(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(value)) return null
  const [high, low] = value.split('/')
  try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
}

function safeRelativePath(value: string): boolean {
  return Boolean(value) && !path.isAbsolute(value) && !value.includes('\\')
    && !value.split('/').some(part => !part || part === '.' || part === '..')
    && !value.includes(':') && !/[\x00-\x1f]/.test(value)
}

async function fileDigest(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const info = await lstat(filePath)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('A cloud recovery object is not a regular local file.')
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(filePath)) {
    const value = chunk as Buffer
    bytes += value.length
    hash.update(value)
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function securePackageFilePath(root: string, relativePath: string): Promise<string> {
  if (!safeRelativePath(relativePath)) throw new Error('A cloud recovery object path is unsafe.')
  let current = root
  const parts = relativePath.split('/')
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]!)
    const info = await lstat(current)
    if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
      throw new Error('A cloud recovery object path contains a link or unsupported file.')
    }
  }
  const canonicalRoot = await realpath(root)
  const canonicalFile = await realpath(current)
  if (!canonicalFile.toLowerCase().startsWith(canonicalRoot.toLowerCase() + path.sep)) {
    throw new Error('A cloud recovery object resolves outside its package directory.')
  }
  return canonicalFile
}

function uuidV5(namespace: string, name: string): string {
  const bytes = Buffer.from(namespace.replace(/-/g, ''), 'hex')
  if (bytes.length !== 16) throw new Error('A stable package UUID is required for cloud object identity.')
  const digest = createHash('sha1').update(bytes).update(name, 'utf8').digest().subarray(0, 16)
  digest[6] = (digest[6]! & 0x0f) | 0x50
  digest[8] = (digest[8]! & 0x3f) | 0x80
  const hex = digest.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function formatLsn(value: bigint): string {
  return `${(value >> 32n).toString(16).toUpperCase()}/${(value & 0xffffffffn).toString(16).toUpperCase()}`
}

function walSegmentRange(segmentName: string, segmentSize: number): { timeline: number; start: string; end: string } | null {
  if (!/^[0-9A-F]{24}$/i.test(segmentName) || !Number.isSafeInteger(segmentSize)
    || segmentSize < 1024 * 1024 || segmentSize > 1024 * 1024 * 1024 || (segmentSize & (segmentSize - 1)) !== 0) return null
  const timeline = Number.parseInt(segmentName.slice(0, 8), 16)
  const log = BigInt(`0x${segmentName.slice(8, 16)}`)
  const segment = BigInt(`0x${segmentName.slice(16, 24)}`)
  const segmentsPerLog = 0x1_0000_0000n / BigInt(segmentSize)
  if (segmentsPerLog < 1n || segment >= segmentsPerLog) return null
  const start = (log * segmentsPerLog + segment) * BigInt(segmentSize)
  return { timeline, start: formatLsn(start), end: formatLsn(start + BigInt(segmentSize)) }
}

async function hashReadable(source: Readable): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of source) {
    const value = chunk as Buffer
    hash.update(value)
    bytes += value.length
  }
  return { sha256: hash.digest('hex'), bytes }
}

function cloudObjectNonce(key: Buffer, packageId: string, objectId: string, plaintextSha256: string): Buffer {
  return createHmac('sha256', key).update(`${packageId}:${objectId}:${plaintextSha256}`, 'utf8').digest().subarray(0, CLOUD_NONCE_BYTES)
}

async function encryptCloudObject(options: { source: Readable; output: string; key: Buffer; nonce: Buffer }): Promise<{ sha256: string; bytes: number }> {
  const temp = `${options.output}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(Buffer.concat([PACKAGE_MAGIC, options.nonce]))
    await handle.sync()
  } finally { await handle.close() }
  const cipher = createCipheriv('aes-256-gcm', options.key, options.nonce)
  try {
    await pipeline(options.source, cipher, createWriteStream(temp, { flags: 'a', mode: 0o600 }))
    await appendFile(temp, cipher.getAuthTag())
    const sync = await open(temp, 'r+')
    try { await sync.sync() } finally { await sync.close() }
    await rename(temp, options.output)
    return await fileDigest(options.output)
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => {})
    throw cause
  }
}

function sourceStream(filePath: string): Readable { return createReadStream(filePath) }

async function* baseContainerStream(header: Buffer, files: readonly { path: string }[]): AsyncGenerator<Buffer> {
  const prefix = Buffer.alloc(BASE_CONTAINER_MAGIC.length + 4)
  BASE_CONTAINER_MAGIC.copy(prefix, 0)
  prefix.writeUInt32BE(header.length, BASE_CONTAINER_MAGIC.length)
  yield prefix
  yield header
  for (const file of files) {
    for await (const chunk of createReadStream(file.path)) yield chunk as Buffer
  }
}

async function* artifactContainerStream(header: Buffer, files: readonly { path: string }[]): AsyncGenerator<Buffer> {
  const prefix = Buffer.alloc(ARTIFACT_CONTAINER_MAGIC.length + 4)
  ARTIFACT_CONTAINER_MAGIC.copy(prefix, 0)
  prefix.writeUInt32BE(header.length, ARTIFACT_CONTAINER_MAGIC.length)
  yield prefix
  yield header
  for (const file of files) {
    for await (const chunk of createReadStream(file.path)) yield chunk as Buffer
  }
}

async function durableWriteJson(filePath: string, value: unknown): Promise<void> {
  const handle = await open(filePath, 'wx', 0o600)
  try { await handle.writeFile(`${canonicalJson(value)}\n`, 'utf8'); await handle.sync() }
  finally { await handle.close() }
}

function assertCoverage(input: CloudRecoveryExtraArtifactsV1, name: string): void {
  if (input.coverage === 'unknown') throw new Error(`Cloud recovery cannot claim protection because ${name} coverage is unknown.`)
  if (input.coverage === 'verified_empty' && input.files.length !== 0) throw new Error(`${name} coverage was marked empty but files were supplied.`)
  if (input.coverage === 'complete' && input.files.length === 0) throw new Error(`${name} coverage cannot be complete without its encrypted artifacts.`)
}

/** Build one immutable cloud package from the existing encrypted physical base, WAL and explicitly inventoried recovery artifacts. */
export async function buildCloudRecoveryPackageFromLocalArtifacts(options: CloudRecoveryPackageBuildOptionsV1): Promise<CloudRecoveryPackageBuildResultV1> {
  const { scope, packageId } = options
  if (!isUuid(packageId) || !isUuid(scope.business_id) || !isUuid(scope.authority_id)
    || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) throw new Error('A valid Bar authority scope and stable package ID are required.')
  if (!Number.isFinite(Date.parse(options.createdAt)) || !Number.isFinite(Date.parse(options.recoverableAt))
    || !Number.isFinite(Date.parse(options.observedAt)) || Date.parse(options.recoverableAt) > Date.parse(options.observedAt)
    || Date.parse(options.recoverableAt) > Date.parse(options.createdAt)) {
    throw new Error('The cloud recovery package times are invalid or the recoverable time is later than the verified observation.')
  }
  if (options.backupKey.material.length !== 32 || options.walKey.length !== 32) throw new Error('The separate backup and WAL recovery keys are required to build a cloud package.')
  const assetInventoryCandidate: unknown = options.assetInventorySnapshot
    ?? await inspectCloudRecoveryDatabaseFileInventoryV1(options.inventoryClient, scope)
  assertCoverage(options.externalAssets, 'external asset')
  if (!validateCloudRecoveryDatabaseFileInventoryV1(assetInventoryCandidate, scope)) {
    const blockers = isRecord(assetInventoryCandidate) && Array.isArray(assetInventoryCandidate.blockers)
      ? assetInventoryCandidate.blockers.filter((value): value is string => typeof value === 'string').join('; ')
      : ''
    throw new Error(`Cloud recovery cannot claim a recoverable point because the Bar file inventory is unknown: ${blockers}.`)
  }
  const assetInventory = assetInventoryCandidate
  if (options.externalAssets.files.length > 0 || options.externalAssets.coverage !== 'verified_empty'
    || assetInventory.external_file_count !== 0) {
    throw new Error('Cloud recovery found an external file or incomplete inventory but has no supported Bar record and deterministic restore destination for it. Preserve the original file and do not claim this package as recoverable.')
  }
  const inventoryObservedAt = Date.parse(assetInventory.observed_at)
  if (!Number.isFinite(inventoryObservedAt) || inventoryObservedAt > Date.parse(options.recoverableAt)) {
    throw new Error('The Bar file inventory was not observed by the requested recovery cutoff; no package can claim that earlier point.')
  }
  const packageCreatedAt = new Date(Math.max(Date.parse(options.createdAt), inventoryObservedAt)).toISOString()
  assertCoverage(options.deviceJournals, 'device journal')
  assertCoverage(options.pendingOperations, 'pending operation')
  verifyRecoveryManifest(options.baseManifest, options.backupKey)
  if (options.baseManifest.database !== options.databaseName
    || Number(options.baseManifest.postgres_major) !== options.postgresMajor
    || options.baseManifest.system_identifier !== options.systemIdentifier) {
    throw new Error('The encrypted physical base belongs to a different database, PostgreSQL version or cluster identity.')
  }
  const baseRoot = path.resolve(options.baseRoot)
  const baseInfo = await lstat(baseRoot)
  if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink() || (await realpath(baseRoot)).toLowerCase() !== baseRoot.toLowerCase()) {
    throw new Error('The encrypted physical base directory is linked or unavailable.')
  }
  const baseFiles: Array<{ path: string; relative_path: string; bytes: number; sha256: string }> = []
  for (const entry of options.baseManifest.files) {
    const filePath = await securePackageFilePath(baseRoot, entry.encrypted)
    const proof = await fileDigest(filePath)
    if (proof.bytes !== entry.bytes || proof.sha256 !== entry.sha256) throw new Error('A physical-base encrypted file no longer matches its authenticated local manifest.')
    baseFiles.push({ path: filePath, relative_path: entry.encrypted, bytes: proof.bytes, sha256: proof.sha256 })
  }
  const databaseManifestText = canonicalJson(options.baseManifest)
  const databaseHeader = Buffer.from(canonicalJson({
    format: 'bar-cloud-physical-base-v2',
    source_manifest: JSON.parse(databaseManifestText),
    directories: options.baseManifest.directories,
    files: baseFiles.map(file => ({ path: file.relative_path, bytes: file.bytes, sha256: file.sha256 })),
    asset_inventory: assetInventory
  }), 'utf8')
  if (databaseHeader.length > 16 * 1024 * 1024) throw new Error('The physical-base file inventory exceeds the cloud package limit.')
  const makeBaseStream = () => Readable.from(baseContainerStream(databaseHeader, baseFiles))
  const basePlainProof = await hashReadable(makeBaseStream())

  const segmentSize = options.walSegmentSizeBytes
  const walSegments = [...options.walSegments].map(segment => {
    const actual = walSegmentRange(segment.segment_name, segmentSize)
    const suppliedStart = lsnValue(segment.start_lsn)
    const suppliedEnd = lsnValue(segment.end_lsn)
    if (!actual || actual.timeline !== options.baseManifest.timeline || suppliedStart === null || suppliedEnd === null
      || lsnValue(actual.start) !== suppliedStart || lsnValue(actual.end) !== suppliedEnd) {
      throw new Error('A WAL object name or LSN range does not match the verified physical base timeline and PostgreSQL segment size.')
    }
    return { ...segment, segment_name: segment.segment_name.toUpperCase(), start_lsn: actual.start, end_lsn: actual.end }
  }).sort((left, right) => (lsnValue(left.start_lsn)! < lsnValue(right.start_lsn)! ? -1 : 1))
  if (!walSegments.length) throw new Error('A complete cloud recovery point requires a continuous encrypted WAL chain.')
  for (let index = 1; index < walSegments.length; index += 1) {
    if (lsnValue(walSegments[index - 1]!.end_lsn) !== lsnValue(walSegments[index]!.start_lsn)) {
      throw new Error('The archived WAL chain has a gap; no cloud recovery package was created.')
    }
  }
  const baseStart = lsnValue(options.baseManifest.start_lsn)
  const baseEnd = lsnValue(options.baseManifest.end_lsn)
  const flushLsn = lsnValue(options.databaseWalFlushLsn)
  const chainStart = lsnValue(walSegments[0]!.start_lsn)!
  const chainEnd = lsnValue(walSegments[walSegments.length - 1]!.end_lsn)!
  if (baseStart === null || baseEnd === null || flushLsn === null || chainStart > baseStart || chainEnd < baseEnd || chainEnd < flushLsn) {
    throw new Error('The archived WAL chain does not cover the physical base range and observed database flush position.')
  }
  const cutoffLsn = lsnValue(options.cutoff.wal_flush_lsn)
  if (cutoffLsn === null || cutoffLsn > flushLsn
    || !Number.isSafeInteger(options.cutoff.commit_sequence) || options.cutoff.commit_sequence < 0) {
    throw new Error('The package cutoff is not covered by the archived WAL chain and observed database flush position.')
  }
  const segmentFiles: Array<{ segment: typeof walSegments[number]; path: string; proof: { sha256: string; bytes: number } }> = []
  for (const segment of walSegments) {
    const walPath = await securePackageFilePath(path.resolve(options.walRoot), `${segment.segment_name}.wal.gcm`)
    await verifyWalArchiveFile(segment.segment_name, options.walRoot, options.walKey)
    segmentFiles.push({ segment, path: walPath, proof: await fileDigest(walPath) })
  }

  const extraGroups = [
    { kind: 'external_asset' as const, coverage: options.externalAssets, name: 'external assets' },
    { kind: 'device_journal' as const, coverage: options.deviceJournals, name: 'device journals' },
    { kind: 'pending_operations' as const, coverage: options.pendingOperations, name: 'pending operations' }
  ]
  const extraFiles: Array<{ kind: 'external_asset' | 'device_journal' | 'pending_operations'; root: string; relative_path: string; path: string; proof: { sha256: string; bytes: number } }> = []
  for (const group of extraGroups) {
    if (group.coverage.coverage === 'verified_empty') continue
    const root = path.resolve(group.coverage.root)
    const rootInfo = await lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(root)).toLowerCase() !== root.toLowerCase()) {
      throw new Error(`The ${group.name} artifact root is linked or unavailable.`)
    }
    for (const item of group.coverage.files) {
      const sourcePath = await securePackageFilePath(root, item.relative_path)
      extraFiles.push({ kind: group.kind, root, relative_path: item.relative_path, path: sourcePath, proof: await fileDigest(sourcePath) })
    }
  }

  const cloudKey = Buffer.from(hkdfSync('sha256', options.backupKey.material,
    Buffer.from(`${scope.business_id}:${scope.authority_id}:${scope.authority_epoch}`, 'utf8'),
    Buffer.from('bar-local-cloud-recovery-object-key-v1', 'utf8'), 32))
  const keyFingerprint = createHash('sha256').update(cloudKey).digest('hex')
  const root = path.resolve(options.packageRoot)
  await ensurePrivateDirectory(root)
  const finalDirectory = path.join(root, packageId)
  const stageDirectory = path.join(root, `.preparing-${packageId}`)
  if (await lstat(finalDirectory).catch(() => null)) throw new Error('This exact cloud recovery package already exists. Reuse its saved manifest and encrypted objects; do not rebuild it with the same package ID.')
  if (await lstat(stageDirectory).catch(() => null)) throw new Error('An interrupted cloud package build remains. Preserve it for inspection; do not overwrite the same package ID.')
  await mkdir(stageDirectory, { recursive: false, mode: 0o700 })
  await mkdir(path.join(stageDirectory, 'objects'), { recursive: false, mode: 0o700 })

  const objects: CloudRecoveryObjectV1[] = []
  const files: CloudRecoveryPackageFileV1[] = []
  const encodeObject = async (kind: CloudRecoveryObjectV1['kind'], stableName: string, source: () => Readable, plainSha256: string): Promise<CloudRecoveryObjectV1> => {
    const objectId = uuidV5(packageId, `${kind}:${stableName}`)
    const relativePath = `objects/${objectId}.enc`
    const output = path.join(stageDirectory, ...relativePath.split('/'))
    const nonce = cloudObjectNonce(cloudKey, packageId, objectId, plainSha256)
    const proof = await encryptCloudObject({ source: source(), output, key: cloudKey, nonce })
    const object: CloudRecoveryObjectV1 = { object_id: objectId, kind, sha256: proof.sha256, bytes: proof.bytes, encrypted: true }
    objects.push(object)
    files.push({ object_id: objectId, relative_path: relativePath })
    return object
  }

  try {
    const databaseBase = await encodeObject('database_base', 'physical-base-v1', makeBaseStream, basePlainProof.sha256)
    for (const entry of baseFiles) {
      const proof = await fileDigest(entry.path)
      if (proof.bytes !== entry.bytes || proof.sha256 !== entry.sha256) throw new Error('The physical-base source changed while the cloud package was being built.')
    }
    const walObjects: Array<CloudRecoveryObjectV1 & { segment_name: string; start_lsn: string; end_lsn: string }> = []
    for (const entry of segmentFiles) {
      const proof = await encodeObject('wal_segment', `wal/${entry.segment.segment_name}`, () => sourceStream(entry.path), entry.proof.sha256)
      const currentProof = await fileDigest(entry.path)
      if (currentProof.bytes !== entry.proof.bytes || currentProof.sha256 !== entry.proof.sha256) throw new Error('An encrypted WAL source changed while the cloud package was being built.')
      walObjects.push({ ...proof, segment_name: entry.segment.segment_name, start_lsn: entry.segment.start_lsn, end_lsn: entry.segment.end_lsn })
    }
    const categorizedObjects = new Map<string, CloudRecoveryObjectV1[]>()
    for (const kind of ['external_asset', 'device_journal', 'pending_operations'] as const) {
      const entries = extraFiles.filter(entry => entry.kind === kind)
      if (!entries.length) continue
      const header = Buffer.from(canonicalJson({
        format: 'bar-cloud-recovery-artifacts-v1',
        kind,
        files: entries.map(entry => ({ path: entry.relative_path, bytes: entry.proof.bytes, sha256: entry.proof.sha256 }))
      }), 'utf8')
      if (header.length > 16 * 1024 * 1024) throw new Error(`The ${kind} inventory exceeds the cloud recovery package limit.`)
      const makeStream = () => Readable.from(artifactContainerStream(header, entries))
      const plainProof = await hashReadable(makeStream())
      const proof = await encodeObject(kind, `${kind}-container-v1`, makeStream, plainProof.sha256)
      for (const entry of entries) {
        const currentProof = await fileDigest(entry.path)
        if (currentProof.bytes !== entry.proof.bytes || currentProof.sha256 !== entry.proof.sha256) {
          throw new Error(`A ${kind} source changed while the cloud package was being built.`)
        }
      }
      categorizedObjects.set(kind, [proof])
    }
    if (options.deviceJournals.coverage === 'unknown'
      || options.pendingOperations.coverage === 'unknown') {
      throw new Error('Cloud recovery cannot claim a restore point while external assets, till journals or pending-operation coverage is unknown.')
    }
    const externalAssetCoverage = options.externalAssets.coverage
    const deviceJournalCoverage = options.deviceJournals.coverage
    const pendingOperationCoverage = options.pendingOperations.coverage
    const manifest = buildCloudRecoveryManifestV1({
      scope,
      package_id: packageId,
      created_at: packageCreatedAt,
      recoverable_at: new Date(options.recoverableAt).toISOString(),
      postgres_major: options.postgresMajor,
      database_name: options.databaseName,
      system_identifier: options.systemIdentifier,
      cutoff: {
        cutoff_id: options.cutoff.cutoff_id,
        commit_sequence: options.cutoff.commit_sequence,
        wal_flush_lsn: options.cutoff.wal_flush_lsn
      },
      key_fingerprint: keyFingerprint,
      database_base: databaseBase,
      wal_segments: walObjects,
      external_assets: { coverage: externalAssetCoverage, objects: categorizedObjects.get('external_asset') ?? [] },
      device_journals: { coverage: deviceJournalCoverage, objects: categorizedObjects.get('device_journal') ?? [] },
      pending_operations: { coverage: pendingOperationCoverage, objects: categorizedObjects.get('pending_operations') ?? [] }
    })
    if (!manifest) throw new Error('The resulting cloud recovery manifest is incomplete, mismatched or has an invalid WAL chain.')
    const signature = await options.signManifest(manifest)
    const signatureBytes = Buffer.from(signature, 'base64')
    if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature) throw new Error('The protected authority signer did not return a valid manifest signature.')
    await durableWriteJson(path.join(stageDirectory, 'manifest.json'), { manifest, manifest_signature: signature })
    await rename(stageDirectory, finalDirectory)
    return {
      package_directory: finalDirectory,
      manifest,
      manifest_signature: signature,
      key_fingerprint: keyFingerprint,
      files: Object.freeze(files)
    }
  } catch (cause) {
    await rm(stageDirectory, { recursive: true, force: true }).catch(() => {})
    throw cause
  } finally { cloudKey.fill(0) }
}

/** Re-open only the exact immutable package produced earlier, for restart-safe upload retries. */
export async function readCloudRecoveryPackage(packageDirectory: string, scope: CloudRecoveryScopeV1): Promise<CloudRecoveryPackageBuildResultV1> {
  const root = path.resolve(packageDirectory)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(root)).toLowerCase() !== root.toLowerCase()) {
    throw new Error('The saved cloud recovery package directory is linked or unavailable.')
  }
  const manifestPath = await securePackageFilePath(root, 'manifest.json')
  const manifestInfo = await lstat(manifestPath)
  if (manifestInfo.size < 1 || manifestInfo.size > 16 * 1024 * 1024) throw new Error('The saved cloud recovery manifest has an invalid size.')
  const saved = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown
  if (!isRecord(saved) || Object.keys(saved).length !== 2 || !Object.hasOwn(saved, 'manifest') || !Object.hasOwn(saved, 'manifest_signature')) {
    throw new Error('The saved cloud recovery manifest wrapper is malformed.')
  }
  const manifest = validateCloudRecoveryManifest(saved.manifest, scope)
  const signature = typeof saved.manifest_signature === 'string' ? saved.manifest_signature : ''
  const signatureBytes = Buffer.from(signature, 'base64')
  if (!manifest || signatureBytes.length !== 64 || signatureBytes.toString('base64') !== signature) {
    throw new Error('The saved cloud recovery manifest does not match this Bar scope or its exact authority signature.')
  }
  const files = manifest.objects.map(object => ({ object_id: object.object_id, relative_path: `objects/${object.object_id}.enc` }))
  for (const file of files) await securePackageFilePath(root, file.relative_path)
  return {
    package_directory: root,
    manifest,
    manifest_signature: signature,
    key_fingerprint: manifest.encryption.key_fingerprint,
    files: Object.freeze(files)
  }
}

function statePath(stateDirectory: string, packageId: string): string {
  return path.join(stateDirectory, `${packageId}.upload-state.enc`)
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(directory)).toLowerCase() !== path.resolve(directory).toLowerCase()) {
    throw new Error('The cloud recovery upload state directory is linked or unavailable.')
  }
}

async function saveCheckpoint(directory: string, packageId: string, checkpoint: UploadCheckpoint, stateKey: Buffer): Promise<void> {
  if (stateKey.length !== 32) throw new Error('A protected 256-bit local backup key is required to save the upload retry state.')
  await ensurePrivateDirectory(directory)
  const nonce = randomBytes(STATE_NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', stateKey, nonce)
  const plaintext = Buffer.from(JSON.stringify(checkpoint), 'utf8')
  if (plaintext.length > MAX_STATE_BYTES) throw new Error('The encrypted cloud recovery retry state exceeds its supported size.')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const bytes = Buffer.concat([STATE_MAGIC, nonce, ciphertext, cipher.getAuthTag()])
  const destination = statePath(directory, packageId)
  const temporary = `${destination}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
  try { await rename(temporary, destination) }
  catch (error) { await rm(temporary, { force: true }); throw error }
}

async function readCheckpoint(directory: string, packageId: string, stateKey: Buffer): Promise<UploadCheckpoint | null> {
  const file = statePath(directory, packageId)
  const info = await lstat(file).catch(cause => (cause as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(cause))
  if (!info) return null
  if (!info.isFile() || info.isSymbolicLink() || info.size < STATE_MAGIC.length + STATE_NONCE_BYTES + STATE_TAG_BYTES
    || info.size > MAX_STATE_BYTES + 1024) throw new Error('The saved cloud recovery upload state is linked, oversized or malformed. Preserve it for inspection.')
  const bytes = await readFile(file)
  if (!bytes.subarray(0, STATE_MAGIC.length).equals(STATE_MAGIC)) throw new Error('The saved cloud recovery upload state has an unknown format. Preserve it for inspection.')
  const nonceStart = STATE_MAGIC.length
  const ciphertextStart = nonceStart + STATE_NONCE_BYTES
  const tagStart = bytes.length - STATE_TAG_BYTES
  try {
    const decipher = createDecipheriv('aes-256-gcm', stateKey, bytes.subarray(nonceStart, ciphertextStart))
    decipher.setAuthTag(bytes.subarray(tagStart))
    const plaintext = Buffer.concat([decipher.update(bytes.subarray(ciphertextStart, tagStart)), decipher.final()])
    const value = JSON.parse(plaintext.toString('utf8')) as unknown
    if (!isRecord(value) || value.version !== 1 || value.package_id !== packageId
      || !Array.isArray(value.objects) || !['uploading', 'unknown', 'acknowledged'].includes(String(value.state))) {
      throw new Error('The encrypted cloud recovery upload state does not match its file name.')
    }
    return value as unknown as UploadCheckpoint
  } catch (cause) {
    throw new Error('The cloud recovery upload state could not be authenticated with the local backup key.', { cause })
  }
}

function checkpointMatches(checkpoint: UploadCheckpoint | null, manifest: CloudRecoveryManifestV1, manifestSha256: string): boolean {
  return Boolean(checkpoint && checkpoint.version === 1
    && checkpoint.business_id === manifest.business_id && checkpoint.authority_id === manifest.authority_id
    && checkpoint.authority_epoch === manifest.authority_epoch && checkpoint.package_id === manifest.package_id
    && checkpoint.manifest_sha256 === manifestSha256)
}

function expectedStorageTusOrigin(projectOrigin: string): string {
  const project = new URL(projectOrigin)
  return `https://${project.hostname.split('.')[0]}.storage.supabase.co`
}

function validateUploadUrl(value: string, projectOrigin: string): URL {
  const parsed = new URL(value)
  const expectedOrigin = expectedStorageTusOrigin(projectOrigin)
  if (parsed.origin !== expectedOrigin || parsed.protocol !== 'https:' || parsed.username || parsed.password
    || !parsed.pathname.startsWith('/storage/v1/upload/resumable') || parsed.hash) {
    throw new Error('The recovery receiver returned an upload URL outside the configured private storage project.')
  }
  return parsed
}

function encodeMetadata(value: Record<string, string>): string {
  return Object.entries(value).map(([key, item]) => `${key} ${Buffer.from(item, 'utf8').toString('base64')}`).join(',')
}

async function readChunk(filePath: string, offset: number, bytes: number): Promise<Buffer<ArrayBuffer>> {
  const handle = await open(filePath, 'r')
  try {
    const chunk = Buffer.alloc(bytes)
    const result = await handle.read(chunk, 0, bytes, offset)
    if (result.bytesRead !== bytes) throw new Error('A recovery object changed while its resumable upload was in progress.')
    return chunk
  } finally { await handle.close() }
}

async function createTusUpload(options: {
  endpoint: string
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  reservation: CloudRecoveryUploadReservationV1['objects'][number]
  fetcher: typeof fetch
}): Promise<string> {
  const response = await options.fetcher(options.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${options.jwt}`,
      apikey: options.publishableKey,
      'Tus-Resumable': '1.0.0',
      'Upload-Length': String(options.reservation.bytes),
      'Upload-Metadata': encodeMetadata(options.reservation.metadata)
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(options.timeoutMs)
  })
  if (response.url && response.url !== options.endpoint) throw new Error('The private recovery storage endpoint redirected the authenticated request; credentials were not forwarded.')
  if (response.status !== 201) throw new Error(`The private recovery storage upload could not be started (HTTP ${response.status}).`)
  const location = response.headers.get('Location')
  if (!location) throw new Error('The recovery storage upload did not return a resumable location. Its outcome is unknown; do not start a second upload.')
  return validateUploadUrl(new URL(location, options.endpoint).toString(), options.projectOrigin).toString()
}

async function uploadObject(options: {
  uploadUrl: string
  filePath: string
  expectedBytes: number
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  fetcher: typeof fetch
  onOffset: (offset: number) => Promise<void>
}): Promise<void> {
  const url = validateUploadUrl(options.uploadUrl, options.projectOrigin)
  let head = await options.fetcher(url, { method: 'HEAD', headers: {
    authorization: `Bearer ${options.jwt}`, apikey: options.publishableKey, 'Tus-Resumable': '1.0.0'
  }, redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs) })
  if (head.url && head.url !== url.toString()) throw new Error('The resumable recovery object redirected the authenticated request; credentials were not forwarded.')
  if (head.status !== 200) throw new Error(`The saved recovery upload could not be resumed (HTTP ${head.status}); preserve the exact package and retry the same operation.`)
  const uploadLength = Number(head.headers.get('Upload-Length'))
  let offset = Number(head.headers.get('Upload-Offset'))
  if (!Number.isSafeInteger(uploadLength) || uploadLength !== options.expectedBytes
    || !Number.isSafeInteger(offset) || offset < 0 || offset > uploadLength) {
    throw new Error('The resumable recovery upload offset does not match the exact encrypted object.')
  }
  await options.onOffset(offset)
  while (offset < uploadLength) {
    const chunkLength = Math.min(UPLOAD_CHUNK_BYTES, uploadLength - offset)
    const chunk = await readChunk(options.filePath, offset, chunkLength)
    const patch = await options.fetcher(url, { method: 'PATCH', headers: {
      authorization: `Bearer ${options.jwt}`, apikey: options.publishableKey,
      'Tus-Resumable': '1.0.0', 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream'
    }, body: chunk, redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs) })
    if (patch.url && patch.url !== url.toString()) throw new Error('The resumable recovery object redirected the authenticated request; credentials were not forwarded.')
    if (patch.status !== 204) throw new Error(`The recovery object upload paused at byte ${offset}; refresh and resume the same package (HTTP ${patch.status}).`)
    const nextOffset = Number(patch.headers.get('Upload-Offset'))
    if (!Number.isSafeInteger(nextOffset) || nextOffset !== offset + chunkLength) {
      throw new Error('The recovery storage server returned an unexpected upload offset; the package was not acknowledged.')
    }
    offset = nextOffset
    await options.onOffset(offset)
  }
}

function authorityCertificateForPackage(value: unknown, manifest: CloudRecoveryManifestV1): {
  readonly public_key: string
  readonly public_key_fingerprint: string
} {
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== [
    'version', 'certificate_id', 'root_id', 'business_id', 'authority_id', 'authority_epoch',
    'public_key', 'public_key_fingerprint', 'issued_at', 'expires_at', 'signature'
  ].sort().join('|') || value.version !== 1
    || !isUuid(value.certificate_id) || !isUuid(value.root_id)
    || value.business_id !== manifest.business_id || value.authority_id !== manifest.authority_id
    || value.authority_epoch !== manifest.authority_epoch
    || typeof value.public_key !== 'string' || typeof value.public_key_fingerprint !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.public_key_fingerprint)
    || typeof value.issued_at !== 'string' || !Number.isFinite(Date.parse(value.issued_at))
    || typeof value.expires_at !== 'string' || !Number.isFinite(Date.parse(value.expires_at))
    || new Date(Date.parse(value.issued_at)).toISOString() !== value.issued_at
    || new Date(Date.parse(value.expires_at)).toISOString() !== value.expires_at
    || Date.parse(value.issued_at) > Date.parse(manifest.created_at)
    || Date.parse(value.expires_at) < Date.parse(manifest.created_at)
    || typeof value.signature !== 'string') {
    throw new Error('The root-issued recovery authority certificate does not match this Bar and package.')
  }
  const publicKey = Buffer.from(value.public_key, 'base64')
  const signature = Buffer.from(value.signature, 'base64')
  if (publicKey.length !== 32 || publicKey.toString('base64') !== value.public_key
    || signature.length !== 64 || signature.toString('base64') !== value.signature
    || createHash('sha256').update(publicKey).digest('hex') !== value.public_key_fingerprint) {
    throw new Error('The recovery authority certificate contains an invalid signer key or fingerprint.')
  }
  return { public_key: value.public_key, public_key_fingerprint: value.public_key_fingerprint }
}

/**
 * Read the just-acknowledged package back through the owner-authenticated
 * restore endpoint. A complete-upload receipt alone is not sufficient to
 * claim protection: the receiver must expose the same signed manifest,
 * signer, acknowledgement, and exact object digest inventory for restore.
 */
async function readBackExactRecoveryPackage(options: {
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  scope: CloudRecoveryScopeV1
  manifest: CloudRecoveryManifestV1
  manifestSignature: string
  authorityCertificate: unknown
  acknowledgement: CloudRecoveryAcknowledgementV1
}): Promise<void> {
  const expectedSigner = authorityCertificateForPackage(options.authorityCertificate, options.manifest)
  const response = await requestRecoveryAction({
    projectOrigin: options.projectOrigin,
    publishableKey: options.publishableKey,
    jwt: options.jwt,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: 16 * 1024 * 1024,
    action: { action: 'begin_download', ...options.scope, package_id: options.manifest.package_id }
  })
  const restored = validateCloudRecoveryRestorePackage(response, options.scope, options.projectOrigin)
  if (!restored || restored.manifest.package_id !== options.manifest.package_id
    || createHash('sha256').update(canonicalJson(restored.manifest)).digest('hex')
      !== createHash('sha256').update(canonicalJson(options.manifest)).digest('hex')
    || restored.manifest_signature_b64 !== options.manifestSignature
    || restored.authority_public_key_b64 !== expectedSigner.public_key
    || restored.authority_key_fingerprint !== expectedSigner.public_key_fingerprint
    || canonicalJson(restored.acknowledgement) !== canonicalJson(options.acknowledgement)) {
    throw new Error('The recovery receiver could not read back the exact signed package, owner-pinned authority, acknowledgement, and restore object set.')
  }
}

/**
 * Upload one immutable package using the receiver's stable package ID and its
 * resumable TUS object reservations. JWTs and recovery keys are never saved;
 * the local checkpoint is AES-GCM encrypted with the protected backup key.
 */
async function performCloudRecoveryUpload(options: {
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  packageDirectory: string
  stateDirectory: string
  stateKey: Buffer
  scope: CloudRecoveryScopeV1
  manifest: CloudRecoveryManifestV1
  manifestSignature: string
  authorityCertificate: unknown
  files: readonly CloudRecoveryPackageFileV1[]
  fetcher?: typeof fetch
}): Promise<{ acknowledgement: CloudRecoveryAcknowledgementV1; replayed: boolean }> {
  const fetcher = options.fetcher ?? fetch
  const manifest = validateCloudRecoveryManifest(options.manifest, options.scope)
  const signatureBytes = typeof options.manifestSignature === 'string' ? Buffer.from(options.manifestSignature, 'base64') : Buffer.alloc(0)
  if (!manifest || !isRecord(options.authorityCertificate) || signatureBytes.length !== 64
    || signatureBytes.toString('base64') !== options.manifestSignature) {
    throw new Error('A complete signed cloud recovery package for this exact Bar is required.')
  }
  if (options.stateKey.length !== 32) throw new Error('The protected local backup key is required for exact cloud recovery retries.')
  const packageRoot = path.resolve(options.packageDirectory)
  const rootInfo = await lstat(packageRoot)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(packageRoot)).toLowerCase() !== packageRoot.toLowerCase()) {
    throw new Error('The cloud recovery package directory is linked or unavailable.')
  }
  const files = new Map<string, string>()
  for (const item of options.files) {
    if (!safeRelativePath(item.relative_path) || files.has(item.object_id)) throw new Error('The cloud recovery package file map is unsafe or duplicated.')
    files.set(item.object_id, item.relative_path)
  }
  if (files.size !== manifest.objects.length || manifest.objects.some(object => !files.has(object.object_id))) {
    throw new Error('Every signed recovery manifest object must map to one exact local package file.')
  }
  for (const object of manifest.objects) {
    const filePath = await securePackageFilePath(packageRoot, String(files.get(object.object_id)))
    const proof = await fileDigest(filePath)
    if (proof.bytes !== object.bytes || proof.sha256 !== object.sha256) throw new Error(`Encrypted recovery object ${object.object_id} changed after the manifest was signed.`)
  }

  const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex')
  let checkpoint = await readCheckpoint(options.stateDirectory, manifest.package_id, options.stateKey)
  if (checkpoint && !checkpointMatches(checkpoint, manifest, manifestSha256)) {
    throw new Error('A saved upload retry belongs to different Bar data or a different signed manifest. Preserve both packages; do not reuse the package ID.')
  }
  if (checkpoint?.state === 'acknowledged' && checkpoint.acknowledgement) {
    const saved = validateCloudRecoveryAcknowledgement(checkpoint.acknowledgement, manifest, manifestSha256)
    if (!saved) throw new Error('The saved upload acknowledgement no longer matches its exact signed package.')
    await readBackExactRecoveryPackage({
      projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
      timeoutMs: options.timeoutMs, scope: options.scope, manifest, manifestSignature: options.manifestSignature,
      authorityCertificate: options.authorityCertificate, acknowledgement: saved
    })
    return { acknowledgement: saved, replayed: true }
  }

  let reservedUpload: CloudRecoveryUploadReservationV1 | null = null
  if (!checkpoint) {
    checkpoint = {
      version: 1, business_id: manifest.business_id, authority_id: manifest.authority_id,
      authority_epoch: manifest.authority_epoch, package_id: manifest.package_id, manifest_sha256: manifestSha256,
      upload_session_id: '', expires_at: '', state: 'uploading',
      objects: manifest.objects.map(object => ({ object_id: object.object_id, state: 'reserved', upload_url: null, confirmed_offset: 0 }))
    }
    await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
  }

  // Reissue the exact, manifest-bound reservation request after a lost reply or
  // expired local lease. The receiver's package ID + digest uniqueness either
  // returns the same session, returns the saved acknowledgement, or refuses it;
  // it cannot silently create a second package under this ID.
  if (!reservedUpload) {
    const reserved = await requestRecoveryAction({
      projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: 16 * 1024 * 1024,
      action: { action: 'begin_upload', manifest, manifest_signature: options.manifestSignature, authority_certificate: options.authorityCertificate }
    })
    const completedAck = validateCloudRecoveryAcknowledgement(reserved.acknowledgement, manifest, manifestSha256)
    if (completedAck) {
      await readBackExactRecoveryPackage({
        projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
        timeoutMs: options.timeoutMs, scope: options.scope, manifest, manifestSignature: options.manifestSignature,
        authorityCertificate: options.authorityCertificate, acknowledgement: completedAck
      })
      checkpoint = { ...checkpoint, state: 'acknowledged', acknowledgement: completedAck }
      await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
      return { acknowledgement: completedAck, replayed: true }
    }
    const reservation = validateCloudRecoveryUploadReservation(reserved, manifest, options.projectOrigin)
    if (!reservation) throw new Error('The recovery receiver returned an invalid package reservation. No object upload was started.')
    if (checkpoint.upload_session_id && reservation.upload_session_id !== checkpoint.upload_session_id) {
      throw new Error('The recovery receiver reservation changed. No new upload was started; reconcile this exact package.')
    }
    reservedUpload = reservation
    checkpoint = { ...checkpoint, upload_session_id: reservation.upload_session_id, expires_at: reservation.expires_at }
    await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
  }

  if (!checkpoint.upload_session_id || Date.parse(checkpoint.expires_at) <= Date.now()) {
    throw new Error('The exact recovery reservation is missing or expired. The receiver refused to renew it; preserve this package and its request ID for reconciliation.')
  }
  const reservation = reservedUpload
  if (!reservation || reservation.upload_session_id !== checkpoint.upload_session_id) {
    throw new Error('The recovery receiver reservation changed. No new upload was started; reconcile this exact package.')
  }
  for (const object of reservation.objects) {
    const current = checkpoint.objects.find(item => item.object_id === object.object_id)
    const relativePath = files.get(object.object_id)
    if (!current || !relativePath) throw new Error('The encrypted package retry state is incomplete. Preserve it for reconciliation.')
    if (current.state === 'unknown' || current.state === 'creating') {
      throw new Error(`Upload outcome for object ${object.object_id} is unknown. Do not start a duplicate; ask the receiver to reconcile this exact object.`)
    }
    const filePath = await securePackageFilePath(packageRoot, relativePath)
    let uploadUrl = current.upload_url
    if (!uploadUrl) {
      current.state = 'creating'
      await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
      try {
        uploadUrl = await createTusUpload({ endpoint: reservation.endpoint, projectOrigin: options.projectOrigin,
          publishableKey: options.publishableKey, jwt: options.jwt, timeoutMs: options.timeoutMs,
          reservation: object, fetcher })
      } catch (cause) {
        current.state = 'unknown'
        checkpoint.state = 'unknown'
        await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
        throw cause
      }
      current.upload_url = uploadUrl
      current.state = 'uploading'
      await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
    } else validateUploadUrl(uploadUrl, options.projectOrigin)
    await uploadObject({ uploadUrl, filePath, expectedBytes: object.bytes,
      projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt, fetcher,
      timeoutMs: options.timeoutMs,
      onOffset: async offset => { current.confirmed_offset = offset; current.state = offset === object.bytes ? 'uploaded' : 'uploading'; await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint!, options.stateKey) }
    })
  }

  const completed = await requestRecoveryAction({
    projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
    timeoutMs: options.timeoutMs, action: { action: 'complete_upload', upload_session_id: checkpoint.upload_session_id }
  })
  const ack = validateCloudRecoveryAcknowledgement(completed.acknowledgement, manifest, manifestSha256)
  if (!ack) throw new Error('The receiver did not acknowledge this exact encrypted package, object set, WAL chain and coverage. Keep the saved package and retry the same package ID.')
  await readBackExactRecoveryPackage({
    projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
    timeoutMs: options.timeoutMs, scope: options.scope, manifest, manifestSignature: options.manifestSignature,
    authorityCertificate: options.authorityCertificate, acknowledgement: ack
  })
  checkpoint = { ...checkpoint, state: 'acknowledged', acknowledgement: ack }
  await saveCheckpoint(options.stateDirectory, manifest.package_id, checkpoint, options.stateKey)
  return { acknowledgement: ack, replayed: false }
}

/** Serialize same-process retries; the encrypted checkpoint carries exact identity across service restarts. */
export async function uploadCloudRecoveryPackage(options: Parameters<typeof performCloudRecoveryUpload>[0]): Promise<{ acknowledgement: CloudRecoveryAcknowledgementV1; replayed: boolean }> {
  const key = `${options.scope.business_id}:${options.scope.authority_id}:${options.scope.authority_epoch}:${options.manifest.package_id}:${createHash('sha256').update(options.jwt).digest('hex')}`
  const existing = activeCloudRecoveryUploads.get(key)
  if (existing) return existing
  const work = performCloudRecoveryUpload(options)
  activeCloudRecoveryUploads.set(key, work)
  try { return await work }
  finally { if (activeCloudRecoveryUploads.get(key) === work) activeCloudRecoveryUploads.delete(key) }
}

/** Download a server-authorized recovery point as opaque encrypted objects. */
export async function downloadCloudRecoveryPackage(options: {
  projectOrigin: string
  publishableKey: string
  jwt: string
  timeoutMs: number
  packageRoot: string
  scope: CloudRecoveryScopeV1
  packageId: string
  fetcher?: typeof fetch
}): Promise<CloudRecoveryDownloadedPackageV1> {
  const fetcher = options.fetcher ?? fetch
  if (!isUuid(options.packageId) || !isUuid(options.scope.business_id) || !isUuid(options.scope.authority_id)
    || !Number.isSafeInteger(options.scope.authority_epoch) || options.scope.authority_epoch < 0) {
    throw new Error('A verified Bar scope and exact recovery package ID are required for download.')
  }
  const root = path.resolve(options.packageRoot)
  await ensurePrivateDirectory(root)
  const finalDirectory = path.join(root, options.packageId)
  const stageDirectory = path.join(root, `.download-${options.packageId}`)
  if (await lstat(finalDirectory).catch(() => null)) throw new Error('This exact cloud recovery package is already present; verify and reuse it rather than overwrite it.')
  if (await lstat(stageDirectory).catch(() => null)) throw new Error('An interrupted cloud restore download remains. Preserve it for inspection before retrying.')

  const response = await requestRecoveryAction({
    projectOrigin: options.projectOrigin, publishableKey: options.publishableKey, jwt: options.jwt,
    timeoutMs: options.timeoutMs,
    maxResponseBytes: 16 * 1024 * 1024,
    action: { action: 'begin_download', ...options.scope, package_id: options.packageId }
  })
  const restorePackage = validateCloudRecoveryRestorePackage(response, options.scope, options.projectOrigin)
  if (!restorePackage || restorePackage.manifest.package_id !== options.packageId) {
    throw new Error('The recovery receiver did not authorize this exact Bar and package. No data was downloaded.')
  }
  const totalBytes = restorePackage.objects.reduce((sum, object) => sum + object.bytes, 0)
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0
    || totalBytes > MAX_CLOUD_RECOVERY_PACKAGE_DOWNLOAD_BYTES) {
    throw new Error('The encrypted recovery package is invalid or exceeds the 64 GiB local download limit. No objects were downloaded.')
  }

  await mkdir(stageDirectory, { recursive: false, mode: 0o700 })
  await mkdir(path.join(stageDirectory, 'objects'), { recursive: false, mode: 0o700 })
  const files: CloudRecoveryPackageFileV1[] = []
  try {
    for (const object of restorePackage.objects) {
      if (Date.parse(object.expires_at) <= Date.now()) throw new Error('A recovery download link expired. Refresh the same authorized restore point and retry.')
      const url = new URL(object.download_url)
      const responseObject = await fetcher(url, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs)
      })
      if (responseObject.status !== 200 || !responseObject.body) {
        throw new Error(`Encrypted recovery object ${object.object_id} could not be downloaded (HTTP ${responseObject.status}).`)
      }
      const finalUrl = new URL(responseObject.url || url.toString())
      if (finalUrl.origin !== url.origin || finalUrl.pathname !== url.pathname || finalUrl.search !== url.search) {
        throw new Error('The recovery object download left its signed private-storage URL. No object was accepted.')
      }
      const relativePath = `objects/${object.object_id}.enc`
      const destination = path.join(stageDirectory, ...relativePath.split('/'))
      const temporary = `${destination}.partial`
      const handle = await open(temporary, 'wx', 0o600)
      const hash = createHash('sha256')
      let bytes = 0
      try {
        const reader = responseObject.body.getReader()
        try {
          while (true) {
            const part = await reader.read()
            if (part.done) break
            const chunk = Buffer.from(part.value)
            bytes += chunk.length
            if (bytes > object.bytes) throw new Error('A recovery object exceeded its signed size limit.')
            hash.update(chunk)
            let written = 0
            while (written < chunk.length) {
              const result = await handle.write(chunk, written, chunk.length - written, null)
              if (result.bytesWritten < 1) throw new Error('A recovery object could not be durably written to the isolated download folder.')
              written += result.bytesWritten
            }
          }
        } finally { reader.releaseLock() }
        await handle.sync()
      } catch (cause) {
        await handle.close().catch(() => {})
        await rm(temporary, { force: true }).catch(() => {})
        throw cause
      }
      await handle.close()
      if (bytes !== object.bytes || hash.digest('hex') !== object.sha256) {
        await rm(temporary, { force: true })
        throw new Error(`Encrypted recovery object ${object.object_id} failed its signed size or SHA-256 check.`)
      }
      await rename(temporary, destination)
      files.push({ object_id: object.object_id, relative_path: relativePath })
    }
    await durableWriteJson(path.join(stageDirectory, 'recovery-receipt.json'), {
      acknowledgement: restorePackage.acknowledgement,
      manifest: restorePackage.manifest,
      manifest_signature_b64: restorePackage.manifest_signature_b64,
      authority_public_key_b64: restorePackage.authority_public_key_b64,
      authority_key_fingerprint: restorePackage.authority_key_fingerprint
    })
    await rename(stageDirectory, finalDirectory)
    return {
      package_directory: finalDirectory,
      manifest: restorePackage.manifest,
      acknowledgement: restorePackage.acknowledgement,
      manifest_signature_b64: restorePackage.manifest_signature_b64,
      authority_public_key_b64: restorePackage.authority_public_key_b64,
      authority_key_fingerprint: restorePackage.authority_key_fingerprint,
      files: Object.freeze(files)
    }
  } catch (cause) {
    await rm(stageDirectory, { recursive: true, force: true }).catch(() => {})
    throw cause
  }
}

export interface CloudRecoveryMaterializedSetV1 {
  readonly set_directory: string
  readonly package_id: string
  readonly recoverable_at: string
  /** Signed package coverage, not candidate-side reconciliation or promotion proof. */
  readonly external_assets: 'complete' | 'verified_empty'
  /** Signed, database-embedded file-record inventory carried by the base object. */
  readonly asset_inventory: CloudRecoveryDatabaseFileInventoryV1 | null
  readonly asset_inventory_status: 'verified' | 'unknown'
  readonly device_journals: 'complete' | 'verified_empty'
  readonly pending_operations: 'complete' | 'verified_empty'
  readonly artifact_reconciliation: 'not_started'
}

/** Trust anchor returned by the owner-authenticated list_owned_bars response. */
export interface CloudRecoveryAuthorityTrustV1 {
  readonly authority_public_key_b64: string
  readonly authority_key_fingerprint: string
}

type MaterializedMember = { readonly path: string; readonly sha256: string; readonly bytes: number }

function isVerifiedCloudRecoveryCoverage(value: unknown): value is 'complete' | 'verified_empty' {
  return value === 'complete' || value === 'verified_empty'
}

function cloudArtifactObject(
  manifest: CloudRecoveryManifestV1,
  kind: 'external_asset' | 'device_journal' | 'pending_operations'
): CloudRecoveryObjectV1 | null {
  const coverage = kind === 'external_asset' ? manifest.external_assets
    : kind === 'device_journal' ? manifest.device_journals : manifest.pending_operations
  const objects = manifest.objects.filter(object => object.kind === kind)
  if (coverage === 'verified_empty') {
    if (objects.length !== 0) throw new Error(`The signed cloud manifest marks ${kind} empty but includes objects.`)
    return null
  }
  if (coverage !== 'complete' || objects.length !== 1) {
    throw new Error(`The signed cloud manifest does not provide one complete ${kind} container.`)
  }
  return objects[0]!
}

function validateCloudArtifactContainerHeader(value: unknown, kind: 'external_asset' | 'device_journal' | 'pending_operations'): asserts value is Record<string, unknown> & { files: Array<{ path: string; bytes: number; sha256: string }> } {
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== ['files', 'format', 'kind'].sort().join('|')
    || value.format !== 'bar-cloud-recovery-artifacts-v1' || value.kind !== kind
    || !Array.isArray(value.files) || value.files.length < 1 || value.files.length > 250000) {
    throw new Error(`The encrypted ${kind} container has an unsupported or incomplete inventory.`)
  }
  const seen = new Set<string>()
  for (const entry of value.files) {
    if (!isRecord(entry) || Object.keys(entry).sort().join('|') !== ['bytes', 'path', 'sha256'].sort().join('|')
      || typeof entry.path !== 'string' || !safeRelativePath(entry.path)
      || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 1
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || seen.has(entry.path)) {
      throw new Error(`The encrypted ${kind} container contains an unsafe, repeated, or invalid member.`)
    }
    seen.add(entry.path)
  }
}

async function verifyCloudArtifactContainerMembers(
  source: string,
  offset: number,
  size: number,
  members: readonly { readonly path: string; readonly bytes: number; readonly sha256: string }[]
): Promise<void> {
  let cursor = offset
  const paths = new Set<string>()
  for (const member of members) {
    if (!safeRelativePath(member.path) || paths.has(member.path)
      || !Number.isSafeInteger(member.bytes) || member.bytes < 1 || !/^[a-f0-9]{64}$/.test(member.sha256)) {
      throw new Error('The encrypted recovery artifact member inventory is unsafe or malformed.')
    }
    paths.add(member.path)
    const end = cursor + member.bytes - 1
    if (!Number.isSafeInteger(end) || end >= size) throw new Error('An encrypted recovery artifact member exceeds its authenticated container.')
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(source, { start: cursor, end })) {
      hash.update(chunk as Buffer)
      bytes += (chunk as Buffer).length
    }
    if (bytes !== member.bytes || hash.digest('hex') !== member.sha256) {
      throw new Error('An encrypted recovery artifact member failed its signed size or SHA-256 check.')
    }
    cursor = end + 1
  }
  if (cursor !== size) throw new Error('The encrypted recovery artifact container has trailing or unaccounted bytes.')
}

function recoveryManifestInSignedFieldOrder(value: unknown): RecoveryManifest {
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== [
    'created_at', 'database', 'directories', 'end_lsn', 'files', 'id', 'postgres_major', 'signature', 'start_lsn', 'system_identifier', 'timeline', 'version'
  ].sort().join('|') || !Array.isArray(value.files)) {
    throw new Error('The cloud physical-base recovery manifest has an unsupported shape.')
  }
  if (value.version !== 1 || typeof value.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id)
    || typeof value.created_at !== 'string' || !Number.isFinite(Date.parse(value.created_at))
    || typeof value.database !== 'string' || !/^bar_local(?:_|$)/.test(value.database)
    || value.postgres_major !== '17' || typeof value.system_identifier !== 'string' || !/^\d{1,30}$/.test(value.system_identifier)
    || !Number.isSafeInteger(value.timeline) || Number(value.timeline) < 1
    || typeof value.start_lsn !== 'string' || lsnValue(value.start_lsn) === null
    || typeof value.end_lsn !== 'string' || lsnValue(value.end_lsn) === null
    || typeof value.signature !== 'string' || !/^[a-f0-9]{64}$/.test(value.signature)
    || value.files.length < 1 || value.files.length > 500000
    || !Array.isArray(value.directories)
    || value.directories.length > 500000
    || !value.directories.every((directory: unknown) => typeof directory === 'string' && safeRelativePath(directory))) {
    throw new Error('The cloud physical-base recovery manifest contains invalid identity or file metadata.')
  }
  const files: RecoveryManifest['files'] = value.files.map((raw) => {
    if (!isRecord(raw) || Object.keys(raw).sort().join('|') !== ['bytes', 'encrypted', 'path', 'plaintextBytes', 'plaintextSha256', 'sha256'].sort().join('|')) {
      throw new Error('The cloud physical-base encrypted-file manifest has an unsupported shape.')
    }
    const filePath = raw.path
    const encryptedPath = raw.encrypted
    const sha256 = raw.sha256
    const plaintextSha256 = raw.plaintextSha256
    const bytes = raw.bytes
    const plaintextBytes = raw.plaintextBytes
    if (typeof filePath !== 'string' || !safeRelativePath(filePath)
      || typeof encryptedPath !== 'string' || !safeRelativePath(encryptedPath)
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)
      || typeof plaintextSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(plaintextSha256)
      || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1
      || typeof plaintextBytes !== 'number' || !Number.isSafeInteger(plaintextBytes) || plaintextBytes < 1) {
      throw new Error('The cloud physical-base encrypted-file manifest contains invalid path, digest, or size values.')
    }
    return {
      path: filePath,
      encrypted: encryptedPath,
      sha256,
      plaintextSha256,
      bytes,
      plaintextBytes
    }
  })
  // RecoveryManifest v1 uses JSON.stringify insertion order for its local HMAC.
  // The cloud container itself is canonical JSON, so reconstruct the v1 field
  // order before verifying that separately authenticated local manifest.
  return {
    version: value.version as 1,
    id: value.id as string,
    created_at: value.created_at as string,
    database: value.database as string,
    postgres_major: value.postgres_major as '17',
    system_identifier: value.system_identifier as string,
    timeline: value.timeline as number,
    start_lsn: value.start_lsn as string,
    end_lsn: value.end_lsn as string,
    directories: value.directories as string[],
    files,
    signature: value.signature as string
  }
}

async function durableWriteOrderedJson(filePath: string, value: unknown): Promise<void> {
  const handle = await open(filePath, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(value) + '\n', 'utf8'); await handle.sync() }
  finally { await handle.close() }
}

function assertCloudPackageProvenance(
  downloaded: CloudRecoveryDownloadedPackageV1,
  expected: CloudRecoveryScopeV1,
  trust: CloudRecoveryAuthorityTrustV1
): CloudRecoveryManifestV1 {
  const manifest = validateCloudRecoveryManifest(downloaded.manifest, expected)
  if (!manifest || !isUuid(downloaded.acknowledgement?.acknowledgement_id)
    || downloaded.acknowledgement.package_id !== manifest.package_id
    || downloaded.acknowledgement.recoverable_at !== manifest.recoverable_at) {
    throw new Error('The downloaded cloud recovery point is incomplete or belongs to another Bar authority.')
  }
  const manifestDigest = createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
  const acknowledgement = validateCloudRecoveryAcknowledgement(downloaded.acknowledgement, manifest, manifestDigest)
  if (!acknowledgement) throw new Error('The cloud recovery receipt does not acknowledge this exact signed manifest and object set.')
  const publicBytes = Buffer.from(downloaded.authority_public_key_b64, 'base64')
  const signatureBytes = Buffer.from(downloaded.manifest_signature_b64, 'base64')
  const trustedPublicBytes = Buffer.from(trust.authority_public_key_b64, 'base64')
  if (trustedPublicBytes.length !== 32 || trustedPublicBytes.toString('base64') !== trust.authority_public_key_b64
    || !/^[a-f0-9]{64}$/.test(trust.authority_key_fingerprint)
    || createHash('sha256').update(trustedPublicBytes).digest('hex') !== trust.authority_key_fingerprint
    || trust.authority_public_key_b64 !== downloaded.authority_public_key_b64
    || trust.authority_key_fingerprint !== downloaded.authority_key_fingerprint) {
    throw new Error('The cloud recovery signer does not match the pinned authority key returned for this owner-linked Bar.')
  }
  if (publicBytes.length !== 32 || signatureBytes.length !== 64
    || publicBytes.toString('base64') !== downloaded.authority_public_key_b64
    || signatureBytes.toString('base64') !== downloaded.manifest_signature_b64
    || createHash('sha256').update(publicBytes).digest('hex') !== downloaded.authority_key_fingerprint) {
    throw new Error('The cloud recovery authority signing key or signature fingerprint is invalid.')
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicBytes]),
    format: 'der', type: 'spki'
  })
  if (publicKey.asymmetricKeyType !== 'ed25519'
    || !verifySignature(null, Buffer.from(canonicalJson(manifest), 'utf8'), publicKey, signatureBytes)) {
    throw new Error('The cloud recovery manifest signature is invalid. No recovery set was materialized.')
  }
  if (!Array.isArray(downloaded.files) || downloaded.files.length !== manifest.objects.length) {
    throw new Error('The downloaded cloud recovery object list does not match the signed manifest.')
  }
  const expectedObjects = new Map(manifest.objects.map(object => [object.object_id.toLowerCase(), object]))
  const seen = new Set<string>()
  for (const file of downloaded.files) {
    const object = expectedObjects.get(file.object_id.toLowerCase())
    if (!object || seen.has(file.object_id.toLowerCase()) || file.relative_path !== 'objects/' + object.object_id + '.enc') {
      throw new Error('The downloaded cloud recovery package contains a missing, repeated, or unexpected object path.')
    }
    seen.add(file.object_id.toLowerCase())
  }
  if (seen.size !== expectedObjects.size) throw new Error('The downloaded cloud recovery package is missing signed objects.')
  return manifest
}

/** Re-open the exact immutable ciphertext download after restart, then re-check every signed object digest. */
export async function readDownloadedCloudRecoveryPackage(
  packageDirectory: string,
  expected: CloudRecoveryScopeV1,
  trust: CloudRecoveryAuthorityTrustV1
): Promise<CloudRecoveryDownloadedPackageV1> {
  const root = path.resolve(packageDirectory)
  const rootInfo = await lstat(root)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(root)).toLowerCase() !== root.toLowerCase()) {
    throw new Error('The downloaded cloud recovery package directory is linked or unavailable.')
  }
  const receiptPath = await securePackageFilePath(root, 'recovery-receipt.json')
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as unknown
  if (!isRecord(receipt) || Object.keys(receipt).sort().join('|') !== [
    'acknowledgement', 'authority_key_fingerprint', 'authority_public_key_b64', 'manifest', 'manifest_signature_b64'
  ].sort().join('|')) throw new Error('The saved cloud recovery receipt is malformed.')
  const manifest = validateCloudRecoveryManifest(receipt.manifest, expected)
  if (!manifest) throw new Error('The saved cloud recovery receipt is scoped to another Bar or is incomplete.')
  const digest = createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
  const acknowledgement = validateCloudRecoveryAcknowledgement(receipt.acknowledgement, manifest, digest)
  if (!acknowledgement) throw new Error('The saved recovery acknowledgement does not authenticate the exact manifest and object set.')
  const files: CloudRecoveryPackageFileV1[] = []
  for (const object of manifest.objects) {
    const relativePath = 'objects/' + object.object_id + '.enc'
    const objectPath = await securePackageFilePath(root, relativePath)
    const proof = await fileDigest(objectPath)
    if (proof.bytes !== object.bytes || proof.sha256 !== object.sha256) throw new Error('A saved cloud recovery object failed its signed size or digest check.')
    files.push({ object_id: object.object_id, relative_path: relativePath })
  }
  const downloaded = {
    package_directory: root,
    manifest,
    acknowledgement,
    manifest_signature_b64: String(receipt.manifest_signature_b64 || ''),
    authority_public_key_b64: String(receipt.authority_public_key_b64 || ''),
    authority_key_fingerprint: String(receipt.authority_key_fingerprint || ''),
    files: Object.freeze(files)
  }
  assertCloudPackageProvenance(downloaded, expected, trust)
  return Object.freeze(downloaded)
}

async function decryptCloudObjectToFile(options: {
  readonly source: string
  readonly destination: string
  readonly key: Buffer
  readonly packageId: string
  readonly objectId: string
  readonly expectedSha256: string
  readonly expectedBytes: number
}): Promise<{ readonly sha256: string; readonly bytes: number }> {
  if (options.key.length !== 32) throw new Error('The separately held Bar backup key is required to unlock this cloud package.')
  const input = await lstat(options.source)
  if (!input.isFile() || input.isSymbolicLink() || input.size !== options.expectedBytes || input.size > MAX_CLOUD_RECOVERY_PACKAGE_DOWNLOAD_BYTES) {
    throw new Error('A downloaded cloud recovery object is not a regular file or has an invalid signed size.')
  }
  const cipherProof = await fileDigest(options.source)
  if (cipherProof.sha256 !== options.expectedSha256 || cipherProof.bytes !== options.expectedBytes) {
    throw new Error('A downloaded cloud recovery object failed its signed size or SHA-256 check.')
  }
  const prefixBytes = PACKAGE_MAGIC.length + CLOUD_NONCE_BYTES
  if (input.size < prefixBytes + CLOUD_NONCE_BYTES) throw new Error('A cloud recovery object is truncated.')
  const handle = await open(options.source, 'r')
  let nonce = Buffer.alloc(CLOUD_NONCE_BYTES)
  let tag = Buffer.alloc(CLOUD_NONCE_BYTES + 4)
  try {
    const prefix = Buffer.alloc(prefixBytes)
    const prefixRead = await handle.read(prefix, 0, prefixBytes, 0)
    if (prefixRead.bytesRead !== prefixBytes || !prefix.subarray(0, PACKAGE_MAGIC.length).equals(PACKAGE_MAGIC)) {
      throw new Error('A cloud recovery object has an unsupported encryption format.')
    }
    nonce = Buffer.from(prefix.subarray(PACKAGE_MAGIC.length))
    tag = Buffer.alloc(16)
    const tagRead = await handle.read(tag, 0, 16, input.size - 16)
    if (tagRead.bytesRead !== 16) throw new Error('A cloud recovery object has no complete AES-GCM authentication tag.')
  } finally { await handle.close() }

  const temporary = options.destination + '.decrypting-' + process.pid + '-' + randomBytes(6).toString('hex')
  const decipher = createDecipheriv('aes-256-gcm', options.key, nonce)
  decipher.setAuthTag(tag)
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) { hash.update(chunk); bytes += chunk.length; done(null, chunk) }
  })
  try {
    await pipeline(
      createReadStream(options.source, { start: prefixBytes, end: input.size - 17 }),
      decipher,
      meter,
      createWriteStream(temporary, { flags: 'wx', mode: 0o600 })
    )
    const output = await open(temporary, 'r+')
    try { await output.sync() } finally { await output.close() }
    const plaintextSha256 = hash.digest('hex')
    const expectedNonce = cloudObjectNonce(options.key, options.packageId, options.objectId, plaintextSha256)
    if (!timingSafeEqual(nonce, expectedNonce)) throw new Error('A cloud recovery object nonce does not match its signed package and plaintext digest.')
    await rename(temporary, options.destination)
    return { sha256: plaintextSha256, bytes }
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => {})
    throw cause
  }
}

async function parseContainerHeader(file: string, magic: Buffer): Promise<{ header: Record<string, unknown>; offset: number; size: number }> {
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size < magic.length + 5) throw new Error('A decrypted cloud recovery container is truncated.')
  const handle = await open(file, 'r')
  try {
    const prefix = Buffer.alloc(magic.length + 4)
    const read = await handle.read(prefix, 0, prefix.length, 0)
    if (read.bytesRead !== prefix.length || !prefix.subarray(0, magic.length).equals(magic)) throw new Error('A cloud recovery container has an unsupported format.')
    const headerBytes = prefix.readUInt32BE(magic.length)
    if (headerBytes < 2 || headerBytes > 16 * 1024 * 1024 || magic.length + 4 + headerBytes > info.size) {
      throw new Error('A cloud recovery container header exceeds its supported size.')
    }
    const body = Buffer.alloc(headerBytes)
    const bodyRead = await handle.read(body, 0, headerBytes, magic.length + 4)
    if (bodyRead.bytesRead !== headerBytes) throw new Error('A cloud recovery container header is incomplete.')
    const header: unknown = JSON.parse(body.toString('utf8'))
    if (!isRecord(header)) throw new Error('A cloud recovery container header is malformed.')
    return { header, offset: magic.length + 4 + headerBytes, size: info.size }
  } finally { await handle.close() }
}

async function copyContainerMembers(options: {
  readonly source: string
  readonly offset: number
  readonly size: number
  readonly files: readonly { readonly sourcePath: string; readonly relativePath: string; readonly bytes: number; readonly sha256: string }[]
  readonly stageRoot: string
  readonly appendMember: (relativePath: string, absolutePath: string) => Promise<void>
}): Promise<void> {
  let cursor = options.offset
  const seen = new Set<string>()
  for (const member of options.files) {
    if (!safeRelativePath(member.sourcePath) || !safeRelativePath(member.relativePath)
      || !Number.isSafeInteger(member.bytes) || member.bytes < 1 || !/^[a-f0-9]{64}$/.test(member.sha256)
      || seen.has(member.relativePath)) throw new Error('A cloud recovery container contains an invalid or repeated file entry.')
    seen.add(member.relativePath)
    const end = cursor + member.bytes - 1
    if (end >= options.size) throw new Error('A cloud recovery container file exceeds its authenticated object size.')
    const destination = path.join(options.stageRoot, ...member.relativePath.split('/'))
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
    const hash = createHash('sha256')
    let bytes = 0
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) { hash.update(chunk); bytes += chunk.length; done(null, chunk) }
    })
    await pipeline(createReadStream(options.source, { start: cursor, end }), meter, createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
    const output = await open(destination, 'r+')
    try { await output.sync() } finally { await output.close() }
    if (bytes !== member.bytes || hash.digest('hex') !== member.sha256) {
      await rm(destination, { force: true })
      throw new Error('A cloud recovery container member failed its authenticated size or SHA-256 check.')
    }
    await options.appendMember(member.relativePath, destination)
    cursor = end + 1
  }
  if (cursor !== options.size) throw new Error('A cloud recovery container has trailing or unaccounted bytes.')
}

/**
 * Materialize a previously signature/acknowledgement-verified cloud point into
 * the exact encrypted recovery-set format accepted by the existing isolated
 * replacement importer. Artifact files are preserved; the importer still
 * reports till/pending work unknown until its separate evidence checks pass.
 */
export async function materializeCloudRecoveryPackageForReplacement(options: {
  readonly downloaded: CloudRecoveryDownloadedPackageV1
  readonly scope: CloudRecoveryScopeV1
  readonly authorityTrust: CloudRecoveryAuthorityTrustV1
  readonly outputRoot: string
  readonly backupKey: EncryptionKey
  readonly walKey: Buffer
  readonly targetTime: string
}): Promise<CloudRecoveryMaterializedSetV1> {
  const manifest = assertCloudPackageProvenance(options.downloaded, options.scope, options.authorityTrust)
  if (options.backupKey.material.length !== 32 || options.walKey.length !== 32) throw new Error('The separate backup and WAL recovery keys are both required; no key material is included in a cloud package.')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(options.targetTime)
    || !Number.isFinite(Date.parse(options.targetTime)) || Date.parse(options.targetTime) > Date.parse(manifest.recoverable_at)) {
    throw new Error('Choose a timezone-explicit recovery time at or before this cloud package’s confirmed recoverable point.')
  }
  if (!isVerifiedCloudRecoveryCoverage(manifest.external_assets)
    || !isVerifiedCloudRecoveryCoverage(manifest.device_journals)
    || !isVerifiedCloudRecoveryCoverage(manifest.pending_operations)) {
    throw new Error('The cloud manifest does not prove complete or verified-empty coverage for every recovery artifact group.')
  }
  const artifactObjects = {
    external_asset: cloudArtifactObject(manifest, 'external_asset'),
    device_journal: cloudArtifactObject(manifest, 'device_journal'),
    pending_operations: cloudArtifactObject(manifest, 'pending_operations')
  }
  const packageRoot = path.resolve(options.downloaded.package_directory)
  const rootInfo = await lstat(packageRoot)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (await realpath(packageRoot)).toLowerCase() !== packageRoot.toLowerCase()) {
    throw new Error('The downloaded cloud package directory is linked or unavailable.')
  }
  const outputRoot = path.resolve(options.outputRoot)
  await ensurePrivateDirectory(outputRoot)
  if (outputRoot.toLowerCase() === packageRoot.toLowerCase()
    || outputRoot.toLowerCase().startsWith(packageRoot.toLowerCase() + path.sep)
    || packageRoot.toLowerCase().startsWith(outputRoot.toLowerCase() + path.sep)) {
    throw new Error('The isolated recovery-kit output directory must be separate from the downloaded cloud ciphertext package.')
  }
  const totalCloudBytes = manifest.objects.reduce((sum, object) => sum + BigInt(object.bytes), 0n)
  const largestObjectBytes = manifest.objects.reduce((largest, object) => BigInt(object.bytes) > largest ? BigInt(object.bytes) : largest, 0n)
  const free = await statfs(outputRoot, { bigint: true })
  const required = totalCloudBytes + largestObjectBytes + 256n * 1024n * 1024n
  if (free.bavail * free.bsize < required) throw new Error('There is not enough free space to verify and materialize this cloud recovery point safely.')

  const finalDirectory = path.join(outputRoot, 'recovery-set-' + manifest.package_id)
  const stageDirectory = path.join(outputRoot, '.preparing-recovery-set-' + manifest.package_id)
  const backupKey = options.backupKey
  const cloudKey = Buffer.from(hkdfSync('sha256', backupKey.material,
    Buffer.from(manifest.business_id + ':' + manifest.authority_id + ':' + manifest.authority_epoch, 'utf8'),
    Buffer.from('bar-local-cloud-recovery-object-key-v1', 'utf8'), 32))
  const cloudSource = {
    version: 1,
    package_id: manifest.package_id,
    scope: options.scope,
    manifest,
    manifest_signature_b64: options.downloaded.manifest_signature_b64,
    authority_public_key_b64: options.downloaded.authority_public_key_b64,
    authority_key_fingerprint: options.downloaded.authority_key_fingerprint,
    acknowledgement: options.downloaded.acknowledgement,
    owner_link_trust: options.authorityTrust,
    asset_inventory: null as CloudRecoveryDatabaseFileInventoryV1 | null
  }
  const expectedCloudKeyFingerprint = createHash('sha256').update(cloudKey).digest('hex')
  if (manifest.encryption.key_fingerprint !== expectedCloudKeyFingerprint) {
    cloudKey.fill(0)
    throw new Error('The separate recovery key does not match this cloud package’s authenticated key fingerprint.')
  }

  const verifyExisting = async (): Promise<CloudRecoveryMaterializedSetV1> => {
    const existingInfo = await lstat(finalDirectory)
    if (!existingInfo.isDirectory() || existingInfo.isSymbolicLink() || (await realpath(finalDirectory)).toLowerCase() !== finalDirectory.toLowerCase()) {
      throw new Error('An existing cloud recovery set is linked or unavailable. Preserve it for inspection.')
    }
    const sourcePath = await securePackageFilePath(finalDirectory, 'cloud-source.json')
    const savedSource = JSON.parse(await readFile(sourcePath, 'utf8')) as unknown
    if (!isRecord(savedSource)) {
      throw new Error('A different immutable cloud recovery package already uses this local recovery-set ID. Preserve both records and do not overwrite it.')
    }
    const sourceKeys = Object.keys(savedSource).sort()
    const expectedCore = { ...cloudSource }
    delete (expectedCore as { asset_inventory?: CloudRecoveryDatabaseFileInventoryV1 | null }).asset_inventory
    const savedCore = { ...savedSource }
    delete savedCore.asset_inventory
    const allowedSourceKeys = [...Object.keys(expectedCore), ...(Object.hasOwn(savedSource, 'asset_inventory') ? ['asset_inventory'] : [])].sort()
    const savedAssetInventory = savedSource.asset_inventory === null || savedSource.asset_inventory === undefined
      ? null : validateCloudRecoveryDatabaseFileInventoryV1(savedSource.asset_inventory, options.scope)
        ? savedSource.asset_inventory : undefined
    if (sourceKeys.join('|') !== allowedSourceKeys.join('|') || savedAssetInventory === undefined
      || canonicalJson(savedCore) !== canonicalJson(expectedCore)) {
      throw new Error('A different or malformed immutable cloud recovery source record uses this local recovery-set ID. Preserve it for inspection.')
    }
    const inventoryPath = await securePackageFilePath(finalDirectory, 'recovery-set.json')
    const record = JSON.parse(await readFile(inventoryPath, 'utf8')) as unknown
    if (!isRecord(record) || record.id !== manifest.package_id || record.database !== manifest.database_name
      || Object.keys(record).sort().join('|') !== [
        'bases', 'created_at', 'database', 'encrypted_keys_required_separately', 'files', 'id',
        'independent_device_verified', 'restore_verified', 'signature', 'version'
      ].sort().join('|')
      || !Array.isArray(record.bases) || record.bases.length !== 1 || !Array.isArray(record.files)
      || record.files.length < 1 || record.files.length > 500000
      || record.encrypted_keys_required_separately !== true || record.restore_verified !== false
      || record.independent_device_verified !== false || record.version !== 1
      || typeof record.signature !== 'string' || !/^[a-f0-9]{64}$/.test(record.signature)) {
      throw new Error('The saved cloud recovery set has a malformed inventory. Preserve it for inspection.')
    }
    const expected = createHmac('sha256', backupKey.material).update(JSON.stringify({ ...record, signature: '' })).digest()
    const supplied = Buffer.from(record.signature, 'hex')
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw new Error('The saved cloud recovery set failed its recovery-key authentication check.')
    const seen = new Set<string>()
    const savedFiles = new Map<string, { sha256: string; bytes: number }>()
    for (const rawEntry of record.files) {
      if (!isRecord(rawEntry) || typeof rawEntry.path !== 'string' || !safeRelativePath(rawEntry.path)
        || seen.has(rawEntry.path) || typeof rawEntry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(rawEntry.sha256)
        || !Number.isSafeInteger(rawEntry.bytes) || Number(rawEntry.bytes) < 1) throw new Error('The saved cloud recovery set has an invalid file inventory.')
      seen.add(rawEntry.path)
      const member = await securePackageFilePath(finalDirectory, rawEntry.path)
      const proof = await fileDigest(member)
      if (proof.sha256 !== rawEntry.sha256 || proof.bytes !== rawEntry.bytes) throw new Error('A saved cloud recovery set member changed. Preserve it and restart from the signed package.')
      savedFiles.set(rawEntry.path, { sha256: rawEntry.sha256, bytes: rawEntry.bytes })
    }
    for (const kind of ['external_asset', 'device_journal', 'pending_operations'] as const) {
      const object = artifactObjects[kind]
      if (!object) continue
      const relativePath = `cloud-artifacts/${kind}/${object.object_id}.enc`
      const saved = savedFiles.get(relativePath)
      if (!saved || saved.sha256 !== object.sha256 || saved.bytes !== object.bytes) {
        throw new Error(`The saved recovery set is missing the exact signed ${kind} ciphertext object. Preserve it and restart from the signed package.`)
      }
    }
    return {
      set_directory: finalDirectory,
      package_id: manifest.package_id,
      recoverable_at: manifest.recoverable_at,
      external_assets: manifest.external_assets,
      asset_inventory: savedAssetInventory,
      asset_inventory_status: savedAssetInventory ? 'verified' : 'unknown',
      device_journals: manifest.device_journals,
      pending_operations: manifest.pending_operations,
      artifact_reconciliation: 'not_started'
    }
  }

  try {
    if (await lstat(finalDirectory).catch(() => null)) return await verifyExisting()
    if (await lstat(stageDirectory).catch(() => null)) throw new Error('An interrupted cloud recovery materialization remains. Preserve it for inspection; do not overwrite it.')
    await mkdir(stageDirectory, { recursive: false, mode: 0o700 })
    const members: MaterializedMember[] = []
    const appendMember = async (relativePath: string, absolutePath: string) => {
      if (members.length >= 500000 || !safeRelativePath(relativePath) || members.some(item => item.path === relativePath)) {
        throw new Error('A cloud recovery set exceeds the supported member count or contains a repeated or unsafe path.')
      }
      const proof = await fileDigest(absolutePath)
      members.push({ path: relativePath, sha256: proof.sha256, bytes: proof.bytes })
    }
    const objectFiles = new Map(options.downloaded.files.map(file => [file.object_id.toLowerCase(), file]))
    const decryptObject = async (objectId: string, relativeOutput: string) => {
      const object = manifest.objects.find(item => item.object_id.toLowerCase() === objectId.toLowerCase())
      const file = objectFiles.get(objectId.toLowerCase())
      if (!object || !file) throw new Error('A cloud recovery manifest object is unavailable from the downloaded signed package.')
      const source = await securePackageFilePath(packageRoot, file.relative_path)
      const decryptedPath = path.join(stageDirectory, '.decrypted', objectId + '.plain')
      await mkdir(path.dirname(decryptedPath), { recursive: true, mode: 0o700 })
      const proof = await decryptCloudObjectToFile({
        source, destination: decryptedPath, key: cloudKey, packageId: manifest.package_id, objectId,
        expectedSha256: object.sha256, expectedBytes: object.bytes
      })
      return { object, file, decryptedPath, proof }
    }

    const base = await decryptObject(manifest.objects.find(object => object.kind === 'database_base')!.object_id, 'base')
    const baseContainer = await parseContainerHeader(base.decryptedPath, BASE_CONTAINER_MAGIC)
    const baseHeader = baseContainer.header
    const oldBaseHeader = Object.keys(baseHeader).sort().join('|') === ['directories', 'files', 'format', 'source_manifest'].sort().join('|')
      && baseHeader.format === 'bar-cloud-physical-base-v1'
    const currentBaseHeader = Object.keys(baseHeader).sort().join('|') === ['asset_inventory', 'directories', 'files', 'format', 'source_manifest'].sort().join('|')
      && baseHeader.format === 'bar-cloud-physical-base-v2'
    if ((!oldBaseHeader && !currentBaseHeader) || !Array.isArray(baseHeader.files) || !Array.isArray(baseHeader.directories)) {
      throw new Error('The signed database-base object does not use the supported physical-base container contract.')
    }
    const assetInventory = currentBaseHeader
      && validateCloudRecoveryDatabaseFileInventoryV1(baseHeader.asset_inventory, options.scope)
      ? baseHeader.asset_inventory : null
    if (currentBaseHeader && !assetInventory) {
      throw new Error('The signed v2 database-base file inventory is missing, malformed or belongs to another Bar authority.')
    }
    if (assetInventory && (assetInventory.external_assets !== manifest.external_assets
      || Date.parse(assetInventory.observed_at) > Date.parse(manifest.recoverable_at)
      || Date.parse(assetInventory.observed_at) > Date.parse(manifest.created_at))) {
      throw new Error('The encrypted database-base file inventory disagrees with the signed cloud manifest asset coverage or package cutoff.')
    }
    const baseManifest = recoveryManifestInSignedFieldOrder(baseHeader.source_manifest)
    verifyRecoveryManifest(baseManifest, backupKey)
    if (baseManifest.database !== manifest.database_name || Number(baseManifest.postgres_major) !== manifest.postgres_major
      || baseManifest.system_identifier !== manifest.system_identifier || baseHeader.files.length !== baseManifest.files.length
      || canonicalJson(baseHeader.directories) !== canonicalJson(baseManifest.directories)) {
      throw new Error('The cloud base manifest does not match the signed Bar database, cluster, PostgreSQL version or directory inventory.')
    }
    const baseFiles = baseHeader.files.map((raw, index) => {
      if (!isRecord(raw) || Object.keys(raw).sort().join('|') !== ['bytes', 'path', 'sha256'].sort().join('|')) throw new Error('The cloud physical-base file inventory is malformed.')
      const expected = baseManifest.files[index]!
      if (raw.path !== expected.encrypted || raw.bytes !== expected.bytes || raw.sha256 !== expected.sha256) {
        throw new Error('The cloud physical-base file inventory does not match its recovery-key authenticated source manifest.')
      }
      return {
        sourcePath: String(raw.path),
        relativePath: 'physical-recovery/' + baseManifest.id + '/' + String(raw.path),
        bytes: Number(raw.bytes), sha256: String(raw.sha256)
      }
    })
    await copyContainerMembers({ source: base.decryptedPath, offset: baseContainer.offset, size: baseContainer.size,
      files: baseFiles, stageRoot: stageDirectory, appendMember })
    const baseManifestPath = path.join(stageDirectory, 'physical-recovery', baseManifest.id, 'manifest.json')
    await mkdir(path.dirname(baseManifestPath), { recursive: true, mode: 0o700 })
    await durableWriteOrderedJson(baseManifestPath, baseManifest)
    await appendMember('physical-recovery/' + baseManifest.id + '/manifest.json', baseManifestPath)
    await rm(base.decryptedPath, { force: true })

    for (const segment of manifest.wal_chain.segments) {
      const wal = await decryptObject(segment.object_id, 'wal')
      const walPath = path.join(stageDirectory, 'wal', segment.segment_name.toUpperCase() + '.wal.gcm')
      await mkdir(path.dirname(walPath), { recursive: true, mode: 0o700 })
      await rename(wal.decryptedPath, walPath)
      await verifyWalArchiveFile(segment.segment_name, path.join(stageDirectory, 'wal'), options.walKey)
      await appendMember('wal/' + segment.segment_name.toUpperCase() + '.wal.gcm', walPath)
    }

    for (const kind of ['external_asset', 'device_journal', 'pending_operations'] as const) {
      const object = artifactObjects[kind]
      if (!object) continue
      const decrypted = await decryptObject(object.object_id, `artifact-validation/${object.object_id}`)
      try {
        const container = await parseContainerHeader(decrypted.decryptedPath, ARTIFACT_CONTAINER_MAGIC)
        validateCloudArtifactContainerHeader(container.header, kind)
        await verifyCloudArtifactContainerMembers(decrypted.decryptedPath, container.offset, container.size, container.header.files)
      } finally {
        await rm(decrypted.decryptedPath, { force: true })
      }

      // Keep the original ciphertext object intact. These records are not yet
      // candidate reconciliation evidence; in particular, their presence can
      // never clear device-journal, pending-operation, or promotion blockers.
      const downloadedFile = objectFiles.get(object.object_id.toLowerCase())
      if (!downloadedFile) throw new Error(`The signed ${kind} object is missing from the downloaded package.`)
      const source = await securePackageFilePath(packageRoot, downloadedFile.relative_path)
      const sourceProof = await fileDigest(source)
      if (sourceProof.sha256 !== object.sha256 || sourceProof.bytes !== object.bytes) {
        throw new Error(`The signed ${kind} ciphertext object changed during recovery materialization.`)
      }
      const relativePath = `cloud-artifacts/${kind}/${object.object_id}.enc`
      const destination = path.join(stageDirectory, ...relativePath.split('/'))
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
      await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
      const copied = await open(destination, 'r+')
      try { await copied.sync() } finally { await copied.close() }
      const copiedProof = await fileDigest(destination)
      if (copiedProof.sha256 !== object.sha256 || copiedProof.bytes !== object.bytes) {
        throw new Error(`The retained ${kind} ciphertext object failed its signed size or SHA-256 check.`)
      }
      await appendMember(relativePath, destination)
    }

    const cloudSourceWithInventory = { ...cloudSource, asset_inventory: assetInventory }
    const cloudSourcePath = path.join(stageDirectory, 'cloud-source.json')
    await durableWriteJson(cloudSourcePath, cloudSourceWithInventory)
    await appendMember('cloud-source.json', cloudSourcePath)
    const unsignedInventory = {
      version: 1,
      id: manifest.package_id,
      created_at: manifest.created_at,
      database: manifest.database_name,
      bases: [baseManifest.id],
      files: members,
      encrypted_keys_required_separately: true,
      restore_verified: false,
      independent_device_verified: false,
      signature: ''
    }
    const inventory = {
      ...unsignedInventory,
      signature: createHmac('sha256', backupKey.material).update(JSON.stringify(unsignedInventory)).digest('hex')
    }
    if (Buffer.byteLength(JSON.stringify(inventory), 'utf8') > 32 * 1024 * 1024) {
      throw new Error('The materialized recovery-set inventory exceeds the existing isolated importer limit.')
    }
    // The current offline recovery-set HMAC is deliberately JSON.stringify
    // order-sensitive; preserve the exact v1 insertion order accepted by its
    // reader rather than writing canonical JSON here.
    await durableWriteOrderedJson(path.join(stageDirectory, 'recovery-set.json'), inventory)
    await rename(stageDirectory, finalDirectory)
    return {
      set_directory: finalDirectory,
      package_id: manifest.package_id,
      recoverable_at: manifest.recoverable_at,
      external_assets: manifest.external_assets,
      asset_inventory: assetInventory,
      asset_inventory_status: assetInventory ? 'verified' : 'unknown',
      device_journals: manifest.device_journals,
      pending_operations: manifest.pending_operations,
      artifact_reconciliation: 'not_started'
    }
  } catch (cause) {
    try { await rm(stageDirectory, { recursive: true, force: true }) }
    catch {
      throw new Error('Cloud recovery materialization failed and protected staging could not be removed. Keep the computer isolated and secure this folder before retrying: ' + stageDirectory)
    }
    throw cause
  } finally { cloudKey.fill(0) }
}
