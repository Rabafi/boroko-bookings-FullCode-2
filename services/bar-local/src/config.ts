import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { lstatSync } from 'node:fs'
import { createHash, createHmac, createPublicKey, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { NetworkRole } from './operations/network.js'
import type { ReplicationCoordinator, ReplicationSettings } from './operations/replication.js'
import { cloudSyncReceiverOrigin } from './cloudSyncReceiver.js'

export const SERVICE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SERVICE_VERSION = '0.1.0'
const SERVICE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function installedServiceVersion(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(SERVICE_ROOT, 'package.json'), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const version = (parsed as Record<string, unknown>).version
      if (typeof version === 'string' && SERVICE_VERSION_PATTERN.test(version)) return version
    }
  } catch {
    // Development and diagnostics remain runnable when package metadata is absent.
  }
  return DEFAULT_SERVICE_VERSION
}

export const SERVICE_VERSION = installedServiceVersion()

export interface BackupSettings {
  readonly dir: string
  readonly copyToDir: string | null
  readonly keyFile: string | null
  readonly keyConfigured: boolean
  readonly retention: {
    readonly hourly: number
    readonly daily: number
    readonly weekly: number
  }
  readonly pgBin: string | null
  readonly pgDump: string
  readonly pgRestore: string
  readonly pgInitdb: string
  readonly pgCtl: string
  readonly databaseUrl: string | null
  readonly logDir: string
  readonly taskStateFile: string | null
  readonly drillRoot: string
  readonly migrationsDir: string
}

export interface FailoverSettings {
  /** `disabled` keeps the current single-host authority. `witness` requires a
   *  reachable witness lease before this host may write. */
  readonly mode: 'disabled' | 'witness'
  readonly role: 'primary' | 'standby'
  readonly clusterId: string | null
  readonly instanceId: string | null
  /** Exact PostgreSQL replication application_name of the only promotion
   *  candidate. Required on witness primaries. */
  readonly candidateInstanceId: string | null
  readonly witnessUrl: string | null
  /** Stable address tills may be pointed at for the active authority. */
  readonly authorityUrl: string | null
  readonly secret: string | null
  readonly leaseTtlMs: number
  readonly renewIntervalMs: number
  readonly pollIntervalMs: number
  readonly catchupTimeoutMs: number
  readonly promoteTimeoutSeconds: number
  readonly requestTimeoutMs: number
}

export interface WitnessServerSettings {
  readonly clusterId: string | null
  readonly secret: string | null
  readonly stateFile: string
  readonly maxLeaseTtlMs: number
  readonly http: {
    readonly host: string
    readonly port: number
    readonly tls: { readonly keyFile: string; readonly certFile: string } | null
    readonly bodyLimitBytes: number
    readonly requestTimeoutMs: number
  }
}

export interface UpdateSettings {
  /** Where an operator drops signed offline update packages. */
  readonly inboxDir: string
  /** Where a verified package is held until an operator applies it. */
  readonly stagingDir: string
  /** Directory whose files the signed manifest is allowed to replace. */
  readonly installDir: string
  /** Pinned Ed25519 release public key in PEM form. */
  readonly publicKeyFile: string | null
  /** The only signing key identifier accepted for offline updates. */
  readonly keyId: string | null
  /** Applying an update is refused unless this is explicitly enabled. */
  readonly applyEnabled: boolean
  /** Trading, recovery and database directories the updater must never touch. */
  readonly dataDirs: readonly string[]
}

export interface CloudSyncSettings {
  /** `disabled` starts no uploader. `local_test` accepts loopback receivers only.
   *  `approved` is reserved for a separately authorised hosted receiver. */
  readonly transport: 'disabled' | 'local_test' | 'approved'
  /** Exact server-provisioned HTTPS origin. Absent means no approved egress. */
  readonly receiverOrigin: string | null
  readonly keyId: string | null
  readonly secret: string | null
  readonly requestTimeoutMs: number
  readonly maxBatchesPerRun: number
}

export interface CloudRecoverySettings {
  /** Trusted Supabase project origin only. Cloud recovery remains unconfigured when absent. */
  readonly projectOrigin: string | null
  /** Public Supabase publishable/anon key used only for the separate recovery Auth client. */
  readonly publishableKey: string | null
  readonly requestTimeoutMs: number
  /** Protected Ed25519 signer key; the certificate must be root-issued for this Bar. */
  readonly signerKeyFile: string | null
  readonly signerCertificateFile: string | null
  /** Optional pinned issuer-root public key for local certificate verification. */
  readonly issuerRootPublicKeyFile: string | null
}

export interface EntitlementSettings {
  /** Pinned Ed25519 public key (PEM) that signs an offline add-on grant. */
  readonly publicKeyFile: string | null
  /** The only signing key identifier accepted for an offline add-on grant. */
  readonly keyId: string | null
}

export interface ServiceConfig {
  readonly training?: { readonly instanceId: string } | null
  readonly recovery?: { readonly enabled: boolean; readonly replacementCandidateMode: boolean; readonly replacementCandidateStateFile: string; readonly replacementCandidate: RecoveryReplacementCandidate | null; readonly importStagingDir: string | null; readonly fenceProviderId: string | null; readonly fenceProviderPublicKeyFile: string | null; readonly walDir: string; readonly walKeyFile: string | null; readonly replicationUser: string | null; readonly replicationPassword: string | null }
  readonly service: { readonly version: string; readonly root: string }
  readonly http: {
    readonly host: string
    readonly port: number
    readonly tls: { readonly keyFile: string; readonly certFile: string } | null
    readonly bodyLimitBytes: number
    readonly requestTimeoutMs: number
    readonly allowedOrigins: readonly string[]
  }
  readonly db: {
    readonly host: string
    readonly port: number
    readonly database: string
    readonly user: string
    readonly password: string | null
    readonly max: number
    readonly statementTimeoutMs: number
    readonly lockTimeoutMs: number
  }
  readonly setupSecret: string | null
  readonly security: {
    readonly pinIterations: number
    readonly sessionTtlSeconds: number
    readonly pairingTtlSeconds: number
    readonly commandRetries: number
  }
  readonly networkRole: NetworkRole
  /**
   * Internet-egress policy (F42). 'offline' blocks background licence sync
   * and the cloud-recovery scheduler (signed offline grant import still
   * works); 'licence_only' permits only the licence-delivery transport
   * (owner consent scoped to licence sync alone); 'reporting_only'
   * permits only the reporting transport; 'full' permits all configured
   * egress. Unset defaults to 'offline' (NEXT-02: missing or ambiguous
   * consent never widens egress); the Windows installer writes an
   * explicit policy for new installs and preserves recorded choices.
   */
  readonly networkPolicy: NetworkPolicy
  readonly backup: BackupSettings
  readonly replication: ReplicationSettings
  readonly failover: FailoverSettings
  readonly updates: UpdateSettings
  readonly cloudSync: CloudSyncSettings
  readonly cloudRecovery: CloudRecoverySettings
  readonly entitlement: EntitlementSettings
}

export interface RecoveryReplacementCandidate {
  readonly version: 1
  readonly candidate_id: string
  readonly import_request_id: string
  readonly import_request_sha256: string
  readonly state: 'staged' | 'fenced_reconciliation' | 'activation_pending' | 'activated'
  readonly candidate_data_dir: string
  readonly candidate_port: number
  readonly candidate_database: string
  readonly candidate_system_identifier: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly outlet_ids: readonly string[]
  readonly candidate_instance_id: string
  /** Owner recovery key is derived from the separately-held recovery bundle; only its public key is persisted. */
  readonly owner_recovery_public_key: string | null
  readonly owner_recovery_key_fingerprint: string | null
  readonly external_assets: 'complete' | 'database_embedded_only' | 'incomplete' | 'unknown'
  readonly device_journals: 'reconciled' | 'pending' | 'unknown'
  readonly pending_operations: 'reconciled' | 'pending' | 'unknown'
  readonly inventory_sha256: string
  readonly restore_report_sha256: string
  readonly activation_proof_sha256: string | null
  readonly activated_at: string | null
  readonly staged_at: string
  readonly signature: string
}

export type Environment = NodeJS.ProcessEnv | Record<string, string | undefined>

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

function text(value: unknown): string | null
function text(value: unknown, fallback: string): string
function text(value: unknown, fallback: string | null = null): string | null {
  if (value === undefined || value === null) return fallback
  const trimmed = String(value).trim()
  return trimmed === '' ? fallback : trimmed
}

interface IntegerOptions {
  min: number
  max: number
  field: string
}

function integer(value: unknown, fallback: number, options: IntegerOptions): number {
  if (value === undefined || value === null || String(value).trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < options.min || parsed > options.max) {
    throw new Error(`${options.field} must be an integer between ${options.min} and ${options.max}.`)
  }
  return parsed
}

function boolean(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase())
}

function isLoopback(host: string): boolean {
  return LOOPBACK_HOSTS.has(host)
}

function assertSeparatedDirectories(firstName: string, firstPath: string, secondName: string, secondPath: string): void {
  const first = resolveWithRealAncestors(firstPath)
  const second = resolveWithRealAncestors(secondPath)
  const firstRelative = path.relative(first, second)
  const secondRelative = path.relative(second, first)
  const isWithin = (relative: string) => relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  if (isWithin(firstRelative) || isWithin(secondRelative)) {
    throw new Error(`${firstName} and ${secondName} must be separate directories with no nesting.`)
  }
}

/** Resolve existing junction/symlink ancestors as well as lexical path segments.
 *  A configured backup path must not bypass the separation checks by pointing
 *  through a Windows junction into the live PostgreSQL or primary backup tree.
 */
function resolveWithRealAncestors(value: string): string {
  let cursor = path.resolve(value)
  const suffix: string[] = []
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    suffix.unshift(path.basename(cursor))
    cursor = parent
  }
  let canonical: string
  try {
    canonical = realpathSync.native(cursor)
  } catch {
    canonical = cursor
  }
  return path.resolve(canonical, ...suffix)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

type RecoveryCandidatePayload = Omit<RecoveryReplacementCandidate, 'signature'>
export function signRecoveryReplacementCandidate(payload: RecoveryCandidatePayload, setupSecret: string): string {
  if (!setupSecret) throw new Error('The protected local setup secret is required to authenticate a recovery candidate record.')
  return createHmac('sha256', setupSecret).update(stableJson(payload)).digest('hex')
}

function loadRecoveryReplacementCandidate(file: string, setupSecret: string | null): RecoveryReplacementCandidate | null {
  let contents: string
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error('Recovery replacement manifest must be a small regular file, not a link.')
    contents = readFileSync(file, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') return null
    throw new Error(`The offline recovery replacement manifest is unreadable: ${error instanceof Error ? error.message : 'unknown file error'}`)
  }
  let value: unknown
  try { value = JSON.parse(contents) } catch { throw new Error('The offline recovery replacement manifest is not valid JSON.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The offline recovery replacement manifest has an invalid shape.')
  const record = value as Record<string, unknown>
  const legacyKeys = ['version', 'candidate_id', 'import_request_id', 'import_request_sha256', 'state', 'candidate_data_dir', 'candidate_port', 'candidate_database', 'candidate_system_identifier', 'business_id', 'authority_id', 'authority_epoch', 'outlet_ids', 'candidate_instance_id', 'external_assets', 'device_journals', 'pending_operations', 'inventory_sha256', 'restore_report_sha256', 'activation_proof_sha256', 'activated_at', 'staged_at', 'signature'].sort()
  const ownerKeyFields = ['owner_recovery_public_key', 'owner_recovery_key_fingerprint']
  const currentKeys = [...legacyKeys.filter(key => key !== 'signature'), ...ownerKeyFields, 'signature'].sort()
  const actualKeys = Object.keys(record).sort()
  const hasCurrentOwnerFields = actualKeys.join('|') === currentKeys.join('|')
  const isLegacyManifest = actualKeys.join('|') === legacyKeys.join('|')
  if (!hasCurrentOwnerFields && !isLegacyManifest) throw new Error('The offline recovery replacement manifest contains unsupported fields.')
  const payload = {
    version: record.version,
    candidate_id: record.candidate_id,
    import_request_id: record.import_request_id,
    import_request_sha256: record.import_request_sha256,
    state: record.state,
    candidate_data_dir: record.candidate_data_dir,
    candidate_port: record.candidate_port,
    candidate_database: record.candidate_database,
    candidate_system_identifier: record.candidate_system_identifier,
    business_id: record.business_id,
    authority_id: record.authority_id,
    authority_epoch: record.authority_epoch,
    outlet_ids: record.outlet_ids,
    candidate_instance_id: record.candidate_instance_id,
    ...(hasCurrentOwnerFields ? {
      owner_recovery_public_key: record.owner_recovery_public_key,
      owner_recovery_key_fingerprint: record.owner_recovery_key_fingerprint
    } : {}),
    external_assets: record.external_assets,
    device_journals: record.device_journals,
    pending_operations: record.pending_operations,
    inventory_sha256: record.inventory_sha256,
    restore_report_sha256: record.restore_report_sha256,
    activation_proof_sha256: record.activation_proof_sha256,
    activated_at: record.activated_at,
    staged_at: record.staged_at
  }
  if (!setupSecret || record.version !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(record.candidate_id))
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(record.import_request_id))
    || typeof record.import_request_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.import_request_sha256)
    || !['staged', 'fenced_reconciliation', 'activation_pending', 'activated'].includes(String(record.state))
    || typeof record.candidate_data_dir !== 'string' || !path.isAbsolute(record.candidate_data_dir)
    || !Number.isInteger(record.candidate_port) || Number(record.candidate_port) < 1024 || Number(record.candidate_port) > 65_535
    || typeof record.candidate_database !== 'string' || !/^bar_local(?:_|$)/.test(record.candidate_database)
    || typeof record.candidate_system_identifier !== 'string' || !/^\d{1,30}$/.test(record.candidate_system_identifier)
    || typeof record.business_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(record.business_id)
    || typeof record.authority_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(record.authority_id)
    || !Number.isSafeInteger(record.authority_epoch) || Number(record.authority_epoch) < 1
    || !Array.isArray(record.outlet_ids) || record.outlet_ids.length < 1 || record.outlet_ids.length > 10000
    || record.outlet_ids.some(item => typeof item !== 'string' || !/^[0-9a-f-]{36}$/i.test(item))
    || new Set(record.outlet_ids).size !== record.outlet_ids.length
    || typeof record.candidate_instance_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,126}$/.test(record.candidate_instance_id)
    || !['complete', 'database_embedded_only', 'incomplete', 'unknown'].includes(String(record.external_assets))
    || !['reconciled', 'pending', 'unknown'].includes(String(record.device_journals))
    || !['reconciled', 'pending', 'unknown'].includes(String(record.pending_operations))
    || (hasCurrentOwnerFields && ((record.owner_recovery_public_key === null) !== (record.owner_recovery_key_fingerprint === null)
      || (record.owner_recovery_public_key !== null && typeof record.owner_recovery_public_key !== 'string')
      || (record.owner_recovery_key_fingerprint !== null && (typeof record.owner_recovery_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(record.owner_recovery_key_fingerprint)))))
    || typeof record.inventory_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.inventory_sha256)
    || typeof record.restore_report_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.restore_report_sha256)
    || (record.activation_proof_sha256 !== null && (typeof record.activation_proof_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.activation_proof_sha256)))
    || (record.activated_at !== null && (typeof record.activated_at !== 'string' || !Number.isFinite(Date.parse(record.activated_at))))
    || (record.state === 'staged' && (record.activation_proof_sha256 !== null || record.activated_at !== null))
    || (record.state === 'fenced_reconciliation' && (record.activation_proof_sha256 === null || record.activated_at !== null))
    || (record.state === 'activation_pending' && (record.activation_proof_sha256 === null || record.activated_at !== null))
    || (record.state === 'activated' && (record.activation_proof_sha256 === null || record.activated_at === null))
    || typeof record.staged_at !== 'string' || !Number.isFinite(Date.parse(record.staged_at))
    || typeof record.signature !== 'string' || !/^[a-f0-9]{64}$/.test(record.signature)) {
    throw new Error('The offline recovery replacement manifest is incomplete or unauthenticated.')
  }
  const expected = signRecoveryReplacementCandidate(payload as RecoveryCandidatePayload, setupSecret)
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(record.signature, 'hex'))) throw new Error('The offline recovery replacement manifest authentication failed.')
  const ownerPublicKey = hasCurrentOwnerFields ? record.owner_recovery_public_key as string | null : null
  const ownerKeyFingerprint = hasCurrentOwnerFields ? record.owner_recovery_key_fingerprint as string | null : null
  if (ownerPublicKey !== null) {
    try {
      const key = createPublicKey(ownerPublicKey)
      const fingerprint = createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex')
      if (key.asymmetricKeyType !== 'ed25519' || fingerprint !== ownerKeyFingerprint) throw new Error('fingerprint mismatch')
    } catch {
      throw new Error('The offline recovery replacement manifest owner key is invalid or does not match its fingerprint.')
    }
  }
  const canonicalDataDir = path.resolve(record.candidate_data_dir)
  try {
    const info = lstatSync(canonicalDataDir)
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync.native(canonicalDataDir).toLowerCase() !== canonicalDataDir.toLowerCase()) {
      throw new Error('The offline recovery candidate data directory is linked or unreadable.')
    }
  } catch (error) {
    throw new Error(`The offline recovery candidate data directory is unavailable: ${error instanceof Error ? error.message : 'unknown path error'}`)
  }
  const evidenceDir = path.join(canonicalDataDir, '.bar-recovery')
  for (const [name, expectedHash] of [['inventory.json', String(record.inventory_sha256)], ['restore-report.json', String(record.restore_report_sha256)]]) {
    const evidencePath = path.join(evidenceDir, name)
    try {
      const info = lstatSync(evidencePath)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error('Evidence is not a bounded regular file.')
      const digest = createHash('sha256').update(readFileSync(evidencePath)).digest('hex')
      if (digest !== expectedHash) throw new Error('Evidence digest does not match the signed candidate manifest.')
    } catch (error) {
      throw new Error(`The offline recovery candidate evidence is incomplete: ${error instanceof Error ? error.message : 'unknown file error'}`)
    }
  }
  if (record.state !== 'staged') {
    const evidencePath = path.join(evidenceDir, 'fence-proof.json')
    try {
      const info = lstatSync(evidencePath)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error('Provider proof is not a bounded regular file.')
      const digest = createHash('sha256').update(readFileSync(evidencePath)).digest('hex')
      if (digest !== record.activation_proof_sha256) throw new Error('Provider proof digest does not match the authenticated candidate manifest.')
    } catch (error) {
      throw new Error(`The replacement activation proof is unavailable: ${error instanceof Error ? error.message : 'unknown file error'}`)
    }
  }
  return { ...payload, owner_recovery_public_key: ownerPublicKey, owner_recovery_key_fingerprint: ownerKeyFingerprint,
    signature: record.signature } as RecoveryReplacementCandidate
}

export type NetworkPolicy = 'offline' | 'licence_only' | 'reporting_only' | 'full'

const NETWORK_POLICIES: readonly NetworkPolicy[] = ['offline', 'licence_only', 'reporting_only', 'full']

function networkPolicy(value: unknown): NetworkPolicy {
  // NEXT-02: the installer ALWAYS writes an explicit
  // BAR_LOCAL_NETWORK_POLICY (install-server.ps1 — recorded value preserved
  // on upgrade, else 'offline'), so an absent key can only occur in a
  // non-installed dev context or a hand-edited env file. Missing consent
  // defaults to 'offline' (no egress) rather than widening to 'full'. A key
  // that is PRESENT but empty is a malformed env file (the installer never
  // writes one) and must fail closed at load.
  if (value !== undefined && value !== null && String(value).trim() === '') {
    throw new Error(`BAR_LOCAL_NETWORK_POLICY must be one of: ${NETWORK_POLICIES.join(', ')}.`)
  }
  const policy = text(value, 'offline')
  if (!NETWORK_POLICIES.includes(policy as NetworkPolicy)) {
    throw new Error(`BAR_LOCAL_NETWORK_POLICY must be one of: ${NETWORK_POLICIES.join(', ')}.`)
  }
  return policy as NetworkPolicy
}

const NETWORK_ROLES: readonly NetworkRole[] = ['single_host', 'client', 'replica', 'voter']
const COORDINATOR_MODES: readonly Exclude<ReplicationCoordinator, null>[] = ['manual', 'automatic']

function networkRole(value: unknown): NetworkRole {
  const role = text(value, 'single_host')
  if (!NETWORK_ROLES.includes(role as NetworkRole)) {
    throw new Error(`BAR_LOCAL_NETWORK_ROLE must be one of: ${NETWORK_ROLES.join(', ')}.`)
  }
  return role as NetworkRole
}

function replicationCoordinator(value: unknown): ReplicationCoordinator {
  const mode = text(value)
  if (mode === null) return null
  if (!COORDINATOR_MODES.includes(mode as Exclude<ReplicationCoordinator, null>)) {
    throw new Error('BAR_LOCAL_REPLICATION_COORDINATOR must be manual, automatic or unset.')
  }
  return mode as ReplicationCoordinator
}

function failoverMode(value: unknown): FailoverSettings['mode'] {
  const mode = text(value, 'disabled') as FailoverSettings['mode']
  if (mode !== 'disabled' && mode !== 'witness') {
    throw new Error('BAR_LOCAL_FAILOVER_MODE must be disabled or witness.')
  }
  return mode
}

function failoverRole(value: unknown, fallback: FailoverSettings['role']): FailoverSettings['role'] {
  const role = text(value)
  if (role === null) return fallback
  if (role !== 'primary' && role !== 'standby') {
    throw new Error('BAR_LOCAL_FAILOVER_ROLE must be primary or standby.')
  }
  return role
}

function safeToken(value: unknown, field: string, max: number): string | null {
  const raw = text(value)
  if (raw === null) return null
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(raw) || raw.length > max) {
    throw new Error(`${field} must contain only letters, digits, dot, colon, underscore or dash, and be at most ${max} characters.`)
  }
  return raw
}

function witnessUrl(value: unknown): string | null {
  const raw = text(value)
  if (raw === null) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('BAR_LOCAL_FAILOVER_WITNESS_URL must be a valid URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BAR_LOCAL_FAILOVER_WITNESS_URL must use http or https.')
  }
  if (url.username || url.password) {
    throw new Error('BAR_LOCAL_FAILOVER_WITNESS_URL must not embed credentials; use BAR_LOCAL_FAILOVER_KEY.')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (url.protocol === 'http:' && !isLoopback(host) && !isPrivateHostname(host)) {
    throw new Error('BAR_LOCAL_FAILOVER_WITNESS_URL may use plain http only on a loopback or private network address.')
  }
  return url.toString()
}

function isPrivateHostname(host: string): boolean {
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  const match = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host)
  if (match) {
    const second = Number.parseInt(match[1], 10)
    return second >= 16 && second <= 31
  }
  return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')
}

function readSecret(env: Environment, directKey: string, fileKey: string): string | null {
  const direct = text(env[directKey])
  if (direct) return direct
  const file = text(env[fileKey])
  if (!file) return null
  try {
    const value = readFileSync(path.resolve(file), 'utf8').replace(/^\uFEFF/, '').trim()
    return value || null
  } catch {
    return null
  }
}

function loopbackDatabaseUrl(value: unknown, field: string): string | null {
  const raw = text(value)
  if (raw === null) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${field} must be a valid PostgreSQL connection URL.`)
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(`${field} must use the postgres or postgresql protocol.`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!isLoopback(host)) {
    throw new Error(`${field} must point at a loopback PostgreSQL host; remote administrative targets are refused.`)
  }
  const port = url.port === '' ? 5432 : Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${field} must include a valid PostgreSQL port between 1 and 65535.`)
  }
  if (!url.username) {
    throw new Error(`${field} must include a PostgreSQL user.`)
  }
  if (!decodeURIComponent(url.pathname.replace(/^\//, ''))) {
    throw new Error(`${field} must include a database name.`)
  }
  return url.toString()
}

function pgTool(explicit: unknown, pgBin: string | null, name: string): string {
  const supplied = text(explicit)
  if (supplied) return supplied
  if (pgBin) return path.join(pgBin, process.platform === 'win32' ? `${name}.exe` : name)
  return name
}

/**
 * The scheduled-backup marker is written by install-backup-task.ps1 after the
 * Task Scheduler registration succeeds. It is optional: an absent marker is
 * reported honestly as "schedule not installed" rather than assumed healthy.
 */
function taskStateFile(explicit: string | null): string | null {
  if (!explicit) return null
  return path.resolve(explicit)
}

function readSetupSecret(env: Environment, root: string): string | null {
  const direct = text(env.BAR_LOCAL_SETUP_SECRET)
  if (direct) return direct
  const file = path.resolve(text(env.BAR_LOCAL_SETUP_SECRET_FILE, path.join(root, '.local', 'setup-secret.txt')))
  try {
    const value = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
    return value || null
  } catch {
    return null
  }
}

function cloudSyncTransport(value: unknown): CloudSyncSettings['transport'] {
  const mode = text(value, 'disabled') as CloudSyncSettings['transport']
  if (!['disabled', 'local_test', 'approved'].includes(mode)) {
    throw new Error('BAR_LOCAL_CLOUD_SYNC_TRANSPORT must be disabled, local_test or approved.')
  }
  return mode
}

function readCloudSyncSecret(env: Environment, root: string): string | null {
  const direct = text(env.BAR_LOCAL_CLOUD_SYNC_KEY)
  if (direct) return direct
  const file = text(env.BAR_LOCAL_CLOUD_SYNC_KEY_FILE)
  if (!file) return null
  try {
    const value = readFileSync(path.resolve(file), 'utf8').replace(/^\uFEFF/, '').trim()
    return value || null
  } catch {
    return null
  }
}

function cloudRecoveryProjectOrigin(value: unknown): string | null {
  const supplied = text(value)
  if (!supplied) return null
  let parsed: URL
  try { parsed = new URL(supplied) }
  catch { throw new Error('BAR_LOCAL_CLOUD_RECOVERY_URL must be an HTTPS Supabase project origin.') }
  if (parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)
    || parsed.username || parsed.password || parsed.port || (parsed.pathname !== '' && parsed.pathname !== '/')
    || parsed.search || parsed.hash || parsed.origin !== supplied.replace(/\/$/, '')) {
    throw new Error('BAR_LOCAL_CLOUD_RECOVERY_URL must be an HTTPS Supabase project origin with no path, credentials, query or fragment.')
  }
  return parsed.origin
}

function recoverySignerFiles(env: NodeJS.ProcessEnv): { signerKeyFile: string | null; signerCertificateFile: string | null; issuerRootPublicKeyFile: string | null } {
  const signerKeyFile = text(env.BAR_LOCAL_RECOVERY_SIGNER_KEY_FILE) || null
  const signerCertificateFile = text(env.BAR_LOCAL_RECOVERY_SIGNER_CERTIFICATE_FILE) || null
  const issuerRootPublicKeyFile = text(env.BAR_LOCAL_RECOVERY_ISSUER_ROOT_PUBLIC_KEY_FILE) || null
  if (Boolean(signerKeyFile) !== Boolean(signerCertificateFile)) {
    throw new Error('BAR_LOCAL_RECOVERY_SIGNER_KEY_FILE and BAR_LOCAL_RECOVERY_SIGNER_CERTIFICATE_FILE must be provided together.')
  }
  return { signerKeyFile, signerCertificateFile, issuerRootPublicKeyFile }
}

function cloudRecoveryPublishableKey(value: unknown): string | null {
  const supplied = text(value)
  if (!supplied) return null
  const jwtParts = supplied.split('.')
  const isLegacyAnonJwt = jwtParts.length === 3 && jwtParts[0].startsWith('eyJ')
  let legacyRole = ''
  if (isLegacyAnonJwt) {
    try {
      const payload = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8')) as { role?: unknown }
      legacyRole = typeof payload.role === 'string' ? payload.role : ''
    } catch {
      throw new Error('BAR_LOCAL_CLOUD_RECOVERY_ANON_KEY must be a public Supabase anon or publishable key.')
    }
  }
  const isPublishable = supplied.startsWith('sb_publishable_')
  if (supplied.length < 20 || supplied.length > 512 || /\s/.test(supplied)
    || supplied.startsWith('sb_secret_') || (!isPublishable && (!isLegacyAnonJwt || legacyRole !== 'anon'))) {
    throw new Error('BAR_LOCAL_CLOUD_RECOVERY_ANON_KEY must be a public Supabase anon or publishable key.')
  }
  return supplied
}

/**
 * Independent configuration for the witness process. The witness host does not
 * run a Bar database, so this deliberately reads only witness settings and
 * never the Bar database, backup or cloud-sync environment.
 */
export function loadWitnessConfig(env: Environment = process.env, options: { root?: string } = {}): WitnessServerSettings {
  const root = options.root ?? SERVICE_ROOT
  const clusterId = safeToken(env.BAR_LOCAL_WITNESS_CLUSTER_ID, 'BAR_LOCAL_WITNESS_CLUSTER_ID', 63)
  if (!clusterId || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(clusterId)) {
    throw new Error('The witness requires BAR_LOCAL_WITNESS_CLUSTER_ID (3-63 letters, digits, underscores or dashes).')
  }
  const secret = readSecret(env, 'BAR_LOCAL_WITNESS_KEY', 'BAR_LOCAL_WITNESS_KEY_FILE')
  if (!secret || secret.length < 32) {
    throw new Error('The witness requires a shared BAR_LOCAL_WITNESS_KEY (or _KEY_FILE) of at least 32 characters.')
  }
  const host = text(env.BAR_LOCAL_WITNESS_HTTP_HOST, '127.0.0.1')
  const port = integer(env.BAR_LOCAL_WITNESS_HTTP_PORT, 8790, { min: 1, max: 65535, field: 'BAR_LOCAL_WITNESS_HTTP_PORT' })
  const tlsKeyFile = text(env.BAR_LOCAL_WITNESS_TLS_KEY_FILE)
  const tlsCertFile = text(env.BAR_LOCAL_WITNESS_TLS_CERT_FILE)
  if ((tlsKeyFile && !tlsCertFile) || (!tlsKeyFile && tlsCertFile)) {
    throw new Error('BAR_LOCAL_WITNESS_TLS_KEY_FILE and BAR_LOCAL_WITNESS_TLS_CERT_FILE must be supplied together.')
  }
  if (!isLoopback(host) && !tlsCertFile) {
    throw new Error('The witness refuses a non-loopback bind without TLS certificate and key files.')
  }
  return Object.freeze({
    clusterId,
    secret,
    stateFile: path.resolve(text(env.BAR_LOCAL_WITNESS_STATE_FILE, path.join(root, '.local', 'witness', 'state.json'))),
    maxLeaseTtlMs: integer(env.BAR_LOCAL_WITNESS_LEASE_MAX_MS, 120000, { min: 5000, max: 600000, field: 'BAR_LOCAL_WITNESS_LEASE_MAX_MS' }),
    http: Object.freeze({
      host,
      port,
      tls: tlsKeyFile && tlsCertFile ? Object.freeze({ keyFile: path.resolve(tlsKeyFile), certFile: path.resolve(tlsCertFile) }) : null,
      bodyLimitBytes: integer(env.BAR_LOCAL_WITNESS_BODY_LIMIT_BYTES, 8192, { min: 1024, max: 65536, field: 'BAR_LOCAL_WITNESS_BODY_LIMIT_BYTES' }),
      requestTimeoutMs: integer(env.BAR_LOCAL_WITNESS_REQUEST_TIMEOUT_MS, 5000, { min: 500, max: 30000, field: 'BAR_LOCAL_WITNESS_REQUEST_TIMEOUT_MS' })
    })
  })
}

export function loadConfig(env: Environment = process.env, options: { root?: string } = {}): ServiceConfig {
  const root = options.root ?? SERVICE_ROOT
  const trainingId = text(env.BAR_LOCAL_TRAINING_ID)
  const training = env.BAR_LOCAL_TRAINING === '1'
  if (training && (!trainingId || !/^[0-9a-f-]{36}$/.test(trainingId)
      || env.BAR_LOCAL_DB_NAME !== 'bar_local_training'
      || text(env.BAR_LOCAL_HTTP_HOST, '127.0.0.1') !== '127.0.0.1'
      || text(env.BAR_LOCAL_CLOUD_SYNC_TRANSPORT, 'disabled') !== 'disabled'
      || boolean(env.BAR_LOCAL_UPDATE_APPLY_ENABLED)
      || text(env.BAR_LOCAL_FAILOVER_MODE, 'disabled') !== 'disabled')) {
    throw new Error('Training requires its own database, loopback service and disabled cloud, update and failover transports.')
  }
  const httpHost = text(env.BAR_LOCAL_HTTP_HOST, '127.0.0.1')
  const httpPort = integer(env.BAR_LOCAL_HTTP_PORT, 8787, { min: 1, max: 65535, field: 'BAR_LOCAL_HTTP_PORT' })
  const dbHost = text(env.BAR_LOCAL_DB_HOST, '127.0.0.1')
  if (!isLoopback(dbHost)) {
    throw new Error('The local Bar service only connects to a loopback PostgreSQL cluster. Remote database hosts are not allowed.')
  }
  const configuredDatabase = text(env.BAR_LOCAL_DB_NAME, 'bar_local')
  if (!/^bar_local(?:_|$)/.test(configuredDatabase)) {
    throw new Error('BAR_LOCAL_DB_NAME must be a dedicated local Bar database beginning with bar_local.')
  }
  if (/^bar_local_test/.test(configuredDatabase) && !boolean(env.BAR_LOCAL_ALLOW_TEST_DB)) {
    throw new Error('A bar_local_test database requires BAR_LOCAL_ALLOW_TEST_DB=1; the service refuses to trade against disposable test data.')
  }
  const configuredDbPort = integer(env.BAR_LOCAL_DB_PORT, 5432, { min: 1, max: 65535, field: 'BAR_LOCAL_DB_PORT' })
  const tlsKeyFile = text(env.BAR_LOCAL_TLS_KEY_FILE)
  const tlsCertFile = text(env.BAR_LOCAL_TLS_CERT_FILE)
  if ((tlsKeyFile && !tlsCertFile) || (!tlsKeyFile && tlsCertFile)) {
    throw new Error('BAR_LOCAL_TLS_KEY_FILE and BAR_LOCAL_TLS_CERT_FILE must be supplied together.')
  }
  if (!isLoopback(httpHost) && !tlsCertFile) {
    throw new Error('The local Bar service refuses a non-loopback bind without TLS certificate and key files.')
  }
  const allowedOrigins = (env.BAR_LOCAL_ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  let adminDatabaseUrl = loopbackDatabaseUrl(env.BAR_LOCAL_ADMIN_DATABASE_URL, 'BAR_LOCAL_ADMIN_DATABASE_URL')
  const standbyAdminDatabaseUrl = loopbackDatabaseUrl(env.BAR_LOCAL_STANDBY_ADMIN_DATABASE_URL, 'BAR_LOCAL_STANDBY_ADMIN_DATABASE_URL')
  const pgBin = text(env.BAR_LOCAL_PG_BIN)
  const pgBinPath = pgBin ? path.resolve(pgBin) : null
  const backupDir = path.resolve(text(env.BAR_LOCAL_BACKUP_DIR, path.join(root, '.local', 'backups')))
  const backupCopyToDirRaw = text(env.BAR_LOCAL_BACKUP_COPY_TO)
  const backupCopyToDir = backupCopyToDirRaw ? path.resolve(backupCopyToDirRaw) : null
  const configuredPgDataDir = path.resolve(text(env.BAR_LOCAL_PG_DATA_DIR, path.join(root, '.local', 'pgdata')))
  const drillRoot = path.resolve(text(env.BAR_LOCAL_RESTORE_DRILL_DIR, path.join(root, '.local', 'restore-drills')))
  const setupSecret = readSetupSecret(env, root)
  const replacementCandidateStateFile = path.join(backupDir, 'physical-recovery', 'replacement-candidate.json')
  const replacementCandidate = !training ? loadRecoveryReplacementCandidate(replacementCandidateStateFile, setupSecret) : null
  const replacementCandidateRequested = !training && boolean(env.BAR_LOCAL_RECOVERY_REPLACEMENT_CANDIDATE)
  if (replacementCandidateRequested && !replacementCandidate) {
    throw new Error('Replacement-candidate mode requires a valid, locally authenticated replacement-candidate manifest. The configured Bar database was not opened or modified.')
  }
  if (replacementCandidate) {
    assertSeparatedDirectories('CandidateDataDir', replacementCandidate.candidate_data_dir, 'ConfiguredPgDataDir', configuredPgDataDir)
    assertSeparatedDirectories('CandidateDataDir', replacementCandidate.candidate_data_dir, 'BackupDir', backupDir)
    assertSeparatedDirectories('CandidateDataDir', replacementCandidate.candidate_data_dir, 'RestoreDrillDir', drillRoot)
    if (backupCopyToDir) assertSeparatedDirectories('CandidateDataDir', replacementCandidate.candidate_data_dir, 'BackupCopyToDir', backupCopyToDir)
    if (replacementCandidate.candidate_port === configuredDbPort) {
      throw new Error('The staged replacement candidate must use a distinct PostgreSQL port. The existing Bar database was not opened or modified.')
    }
    if (!adminDatabaseUrl) throw new Error('The staged replacement candidate requires a locally configured PostgreSQL administrative connection. The candidate remains unavailable.')
    const candidateAdminUrl = new URL(adminDatabaseUrl)
    candidateAdminUrl.port = String(replacementCandidate.candidate_port)
    candidateAdminUrl.pathname = `/${replacementCandidate.candidate_database}`
    adminDatabaseUrl = loopbackDatabaseUrl(candidateAdminUrl.toString(), 'BAR_LOCAL_ADMIN_DATABASE_URL')
  }
  const replacementCandidateMode = Boolean(replacementCandidate && replacementCandidate.state !== 'activated')
  const database = replacementCandidate?.candidate_database ?? configuredDatabase
  const dbPort = replacementCandidate?.candidate_port ?? configuredDbPort
  const pgDataDir = replacementCandidate?.candidate_data_dir ?? configuredPgDataDir
  if (backupCopyToDir) {
    assertSeparatedDirectories('BackupDir', backupDir, 'BackupCopyToDir', backupCopyToDir)
    assertSeparatedDirectories('PgDataDir', pgDataDir, 'BackupCopyToDir', backupCopyToDir)
  }
  assertSeparatedDirectories('PgDataDir', pgDataDir, 'RestoreDrillDir', drillRoot)
  assertSeparatedDirectories('BackupDir', backupDir, 'RestoreDrillDir', drillRoot)
  const candidateKeyRoot = replacementCandidate ? path.join(backupDir, 'physical-recovery', 'keys') : null
  const backupKeyFile = replacementCandidate && candidateKeyRoot
    ? path.join(candidateKeyRoot, `${replacementCandidate.candidate_id}.backup.key`)
    : text(env.BAR_LOCAL_BACKUP_KEY_FILE)
  const backupKeyFileResolved = backupKeyFile ? path.resolve(backupKeyFile) : null
  const backupKeyConfigured = Boolean(backupKeyFileResolved || text(env.BAR_LOCAL_BACKUP_KEY))
  const statementTimeoutMs = integer(env.BAR_LOCAL_DB_STATEMENT_TIMEOUT_MS, 15000, { min: 1000, max: 120000, field: 'BAR_LOCAL_DB_STATEMENT_TIMEOUT_MS' })
  const updateStagingDir = path.resolve(text(env.BAR_LOCAL_UPDATE_STAGING_DIR, path.join(root, '.local', 'updates')))
  const updateInboxDir = path.resolve(text(env.BAR_LOCAL_UPDATE_INBOX_DIR, path.join(root, '.local', 'update-inbox')))
  const updateInstallDir = path.resolve(text(env.BAR_LOCAL_UPDATE_INSTALL_DIR, root))
  const updatePublicKeyFileRaw = text(env.BAR_LOCAL_UPDATE_PUBLIC_KEY_FILE)
  const updatePublicKeyFile = updatePublicKeyFileRaw ? path.resolve(updatePublicKeyFileRaw) : null
  const updateKeyId = text(env.BAR_LOCAL_UPDATE_KEY_ID)
  const replication = Object.freeze({
    role: networkRole(env.BAR_LOCAL_NETWORK_ROLE),
    coordinator: replicationCoordinator(env.BAR_LOCAL_REPLICATION_COORDINATOR),
    adminDatabaseUrl,
    standbyAdminDatabaseUrl,
    pgDataDir,
    pgBin: pgBinPath,
    pgDump: pgTool(env.BAR_LOCAL_PG_DUMP, pgBinPath, 'pg_dump'),
    pgRestore: pgTool(env.BAR_LOCAL_PG_RESTORE, pgBinPath, 'pg_restore')
  })

  const failoverModeValue = failoverMode(env.BAR_LOCAL_FAILOVER_MODE)
  const failoverRoleValue = failoverRole(
    env.BAR_LOCAL_FAILOVER_ROLE,
    replication.role === 'replica' || replication.role === 'voter' ? 'standby' : 'primary'
  )
  const failoverClusterId = safeToken(env.BAR_LOCAL_FAILOVER_CLUSTER_ID, 'BAR_LOCAL_FAILOVER_CLUSTER_ID', 63)
  const failoverInstanceId = safeToken(env.BAR_LOCAL_FAILOVER_INSTANCE_ID, 'BAR_LOCAL_FAILOVER_INSTANCE_ID', 127)
  const failoverCandidateId = safeToken(env.BAR_LOCAL_FAILOVER_CANDIDATE_ID, 'BAR_LOCAL_FAILOVER_CANDIDATE_ID', 127)
  const failoverWitnessUrl = witnessUrl(env.BAR_LOCAL_FAILOVER_WITNESS_URL)
  const failoverSecret = readSecret(env, 'BAR_LOCAL_FAILOVER_KEY', 'BAR_LOCAL_FAILOVER_KEY_FILE')
  const leaseTtlMs = integer(env.BAR_LOCAL_FAILOVER_LEASE_TTL_MS, 30000, { min: 5000, max: 300000, field: 'BAR_LOCAL_FAILOVER_LEASE_TTL_MS' })
  const renewIntervalMs = integer(env.BAR_LOCAL_FAILOVER_RENEW_INTERVAL_MS, 5000, { min: 500, max: 60000, field: 'BAR_LOCAL_FAILOVER_RENEW_INTERVAL_MS' })
  if (renewIntervalMs * 2 >= leaseTtlMs) {
    throw new Error('BAR_LOCAL_FAILOVER_RENEW_INTERVAL_MS must be less than half of BAR_LOCAL_FAILOVER_LEASE_TTL_MS.')
  }
  if (failoverModeValue === 'witness') {
    if (!failoverClusterId || !failoverInstanceId || !failoverWitnessUrl) {
      throw new Error('Witness failover requires BAR_LOCAL_FAILOVER_CLUSTER_ID, BAR_LOCAL_FAILOVER_INSTANCE_ID and BAR_LOCAL_FAILOVER_WITNESS_URL.')
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/.test(failoverClusterId)) {
      throw new Error('BAR_LOCAL_FAILOVER_CLUSTER_ID must be 3-63 letters, digits, underscores or dashes.')
    }
    if (!failoverSecret || failoverSecret.length < 32) {
      throw new Error('Witness failover requires a shared BAR_LOCAL_FAILOVER_KEY (or _KEY_FILE) of at least 32 characters.')
    }
    if (failoverRoleValue === 'primary' && (!failoverCandidateId || failoverCandidateId === failoverInstanceId)) {
      throw new Error('A witness primary requires BAR_LOCAL_FAILOVER_CANDIDATE_ID naming its distinct synchronous promotion standby.')
    }
    if (failoverRoleValue === 'standby' && !adminDatabaseUrl) {
      throw new Error('A standby in witness failover mode requires BAR_LOCAL_ADMIN_DATABASE_URL to promote the local PostgreSQL cluster.')
    }
    if (leaseTtlMs <= statementTimeoutMs + Math.max(5000, renewIntervalMs * 2)) {
      throw new Error('BAR_LOCAL_FAILOVER_LEASE_TTL_MS must exceed BAR_LOCAL_DB_STATEMENT_TIMEOUT_MS plus the renewal safety margin, so an in-flight command cannot outlive the lease.')
    }
  }
  const failover = Object.freeze({
    mode: failoverModeValue,
    role: failoverRoleValue,
    clusterId: failoverClusterId,
    instanceId: failoverInstanceId,
    candidateInstanceId: failoverCandidateId,
    witnessUrl: failoverWitnessUrl,
    authorityUrl: witnessUrl(env.BAR_LOCAL_FAILOVER_AUTHORITY_URL),
    secret: failoverSecret,
    leaseTtlMs,
    renewIntervalMs,
    pollIntervalMs: integer(env.BAR_LOCAL_FAILOVER_POLL_INTERVAL_MS, 5000, { min: 500, max: 60000, field: 'BAR_LOCAL_FAILOVER_POLL_INTERVAL_MS' }),
    catchupTimeoutMs: integer(env.BAR_LOCAL_FAILOVER_CATCHUP_TIMEOUT_MS, 60000, { min: 5000, max: 600000, field: 'BAR_LOCAL_FAILOVER_CATCHUP_TIMEOUT_MS' }),
    promoteTimeoutSeconds: integer(env.BAR_LOCAL_FAILOVER_PROMOTE_TIMEOUT_SECONDS, 60, { min: 5, max: 600, field: 'BAR_LOCAL_FAILOVER_PROMOTE_TIMEOUT_SECONDS' }),
    requestTimeoutMs: integer(env.BAR_LOCAL_FAILOVER_REQUEST_TIMEOUT_MS, 5000, { min: 500, max: 30000, field: 'BAR_LOCAL_FAILOVER_REQUEST_TIMEOUT_MS' })
  })

  return Object.freeze({
    service: Object.freeze({ version: SERVICE_VERSION, root }),
    training: training ? Object.freeze({ instanceId: trainingId! }) : null,
    recovery: Object.freeze({
      enabled: !training && boolean(env.BAR_LOCAL_PHYSICAL_RECOVERY_ENABLED),
      replacementCandidateMode,
      replacementCandidateStateFile,
      replacementCandidate,
      importStagingDir: text(env.BAR_LOCAL_RECOVERY_IMPORT_DIR) ? path.resolve(String(text(env.BAR_LOCAL_RECOVERY_IMPORT_DIR))) : null,
      fenceProviderId: text(env.BAR_LOCAL_RECOVERY_FENCE_PROVIDER_ID),
      fenceProviderPublicKeyFile: text(env.BAR_LOCAL_RECOVERY_FENCE_PUBLIC_KEY_FILE) ? path.resolve(String(env.BAR_LOCAL_RECOVERY_FENCE_PUBLIC_KEY_FILE)) : null,
      walDir: path.resolve(text(env.BAR_LOCAL_WAL_ARCHIVE_DIR, path.join(backupDir, 'wal-archive'))),
      walKeyFile: replacementCandidate && candidateKeyRoot
        ? path.join(candidateKeyRoot, `${replacementCandidate.candidate_id}.wal.key`)
        : text(env.BAR_LOCAL_WAL_KEY_FILE),
      replicationUser: text(env.BAR_LOCAL_RECOVERY_REPLICATION_USER),
      replicationPassword: readSecret(env, 'BAR_LOCAL_RECOVERY_REPLICATION_PASSWORD', 'BAR_LOCAL_RECOVERY_REPLICATION_PASSWORD_FILE')
    }),
    http: Object.freeze({
      host: httpHost,
      port: httpPort,
      tls: tlsKeyFile && tlsCertFile ? Object.freeze({ keyFile: path.resolve(tlsKeyFile), certFile: path.resolve(tlsCertFile) }) : null,
      bodyLimitBytes: integer(env.BAR_LOCAL_BODY_LIMIT_BYTES, 1024 * 1024, { min: 1024, max: 16 * 1024 * 1024, field: 'BAR_LOCAL_BODY_LIMIT_BYTES' }),
      requestTimeoutMs: integer(env.BAR_LOCAL_REQUEST_TIMEOUT_MS, 20000, { min: 1000, max: 120000, field: 'BAR_LOCAL_REQUEST_TIMEOUT_MS' }),
      allowedOrigins: Object.freeze(allowedOrigins)
    }),
    db: Object.freeze({
      host: dbHost,
      port: dbPort,
      database,
      user: text(env.BAR_LOCAL_RUNTIME_USER, 'bar_local_runtime'),
      password: text(env.BAR_LOCAL_RUNTIME_PASSWORD) ?? text(env.BAR_LOCAL_DB_PASSWORD),
      max: integer(env.BAR_LOCAL_DB_POOL_MAX, 10, { min: 1, max: 50, field: 'BAR_LOCAL_DB_POOL_MAX' }),
      statementTimeoutMs,
      lockTimeoutMs: integer(env.BAR_LOCAL_DB_LOCK_TIMEOUT_MS, 5000, { min: 500, max: 60000, field: 'BAR_LOCAL_DB_LOCK_TIMEOUT_MS' })
    }),
    setupSecret,
    security: Object.freeze({
      pinIterations: integer(env.BAR_LOCAL_PIN_ITERATIONS, 210000, { min: 100000, max: 1000000, field: 'BAR_LOCAL_PIN_ITERATIONS' }),
      sessionTtlSeconds: integer(env.BAR_LOCAL_SESSION_TTL_SECONDS, 43200, { min: 300, max: 604800, field: 'BAR_LOCAL_SESSION_TTL_SECONDS' }),
      pairingTtlSeconds: integer(env.BAR_LOCAL_PAIRING_TTL_SECONDS, 300, { min: 60, max: 900, field: 'BAR_LOCAL_PAIRING_TTL_SECONDS' }),
      commandRetries: integer(env.BAR_LOCAL_COMMAND_RETRIES, 2, { min: 0, max: 5, field: 'BAR_LOCAL_COMMAND_RETRIES' })
    }),
    networkRole: replication.role,
    networkPolicy: networkPolicy(env.BAR_LOCAL_NETWORK_POLICY),
    backup: Object.freeze({
      dir: backupDir,
      copyToDir: backupCopyToDir,
      keyFile: backupKeyFileResolved,
      keyConfigured: backupKeyConfigured,
      retention: Object.freeze({
        hourly: integer(env.BAR_LOCAL_BACKUP_RETENTION_HOURLY, 24, { min: 0, max: 10000, field: 'BAR_LOCAL_BACKUP_RETENTION_HOURLY' }),
        daily: integer(env.BAR_LOCAL_BACKUP_RETENTION_DAILY, 7, { min: 0, max: 10000, field: 'BAR_LOCAL_BACKUP_RETENTION_DAILY' }),
        weekly: integer(env.BAR_LOCAL_BACKUP_RETENTION_WEEKLY, 4, { min: 0, max: 10000, field: 'BAR_LOCAL_BACKUP_RETENTION_WEEKLY' })
      }),
      pgBin: pgBinPath,
      pgDump: pgTool(env.BAR_LOCAL_PG_DUMP, pgBinPath, 'pg_dump'),
      pgRestore: pgTool(env.BAR_LOCAL_PG_RESTORE, pgBinPath, 'pg_restore'),
      pgInitdb: pgTool(env.BAR_LOCAL_PG_INITDB, pgBinPath, 'initdb'),
      pgCtl: pgTool(env.BAR_LOCAL_PG_CTL, pgBinPath, 'pg_ctl'),
      databaseUrl: adminDatabaseUrl,
      logDir: path.resolve(text(env.BAR_LOCAL_LOG_DIR, path.join(root, '.local', 'logs'))),
      taskStateFile: taskStateFile(text(env.BAR_LOCAL_BACKUP_TASK_STATE_FILE)),
      drillRoot,
      migrationsDir: path.resolve(text(env.BAR_LOCAL_MIGRATIONS_DIR, path.join(root, 'db', 'migrations')))
    }),
    replication,
    failover,
    updates: Object.freeze({
      inboxDir: updateInboxDir,
      stagingDir: updateStagingDir,
      installDir: updateInstallDir,
      publicKeyFile: updatePublicKeyFile,
      keyId: updateKeyId,
      applyEnabled: boolean(env.BAR_LOCAL_UPDATE_APPLY_ENABLED),
      dataDirs: Object.freeze([...new Set([backupDir, pgDataDir, drillRoot, updateStagingDir, updateInboxDir])])
    }),
    cloudSync: Object.freeze({
      transport: cloudSyncTransport(env.BAR_LOCAL_CLOUD_SYNC_TRANSPORT),
      receiverOrigin: cloudSyncReceiverOrigin(text(env.BAR_LOCAL_CLOUD_SYNC_RECEIVER_ORIGIN)),
      keyId: text(env.BAR_LOCAL_CLOUD_SYNC_KEY_ID),
      secret: readCloudSyncSecret(env, root),
      requestTimeoutMs: integer(env.BAR_LOCAL_CLOUD_SYNC_TIMEOUT_MS, 20000, { min: 1000, max: 120000, field: 'BAR_LOCAL_CLOUD_SYNC_TIMEOUT_MS' }),
      maxBatchesPerRun: integer(env.BAR_LOCAL_CLOUD_SYNC_MAX_BATCHES, 20, { min: 1, max: 200, field: 'BAR_LOCAL_CLOUD_SYNC_MAX_BATCHES' })
    }),
    cloudRecovery: Object.freeze({
      projectOrigin: cloudRecoveryProjectOrigin(env.BAR_LOCAL_CLOUD_RECOVERY_URL),
      publishableKey: cloudRecoveryPublishableKey(env.BAR_LOCAL_CLOUD_RECOVERY_ANON_KEY),
      ...recoverySignerFiles(env),
      requestTimeoutMs: integer(env.BAR_LOCAL_CLOUD_RECOVERY_TIMEOUT_MS, 30000, { min: 1000, max: 120000, field: 'BAR_LOCAL_CLOUD_RECOVERY_TIMEOUT_MS' })
    }),
    entitlement: Object.freeze({
      publicKeyFile: text(env.BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE)
        ? path.resolve(String(text(env.BAR_LOCAL_ENTITLEMENT_PUBLIC_KEY_FILE)))
        : null,
      keyId: text(env.BAR_LOCAL_ENTITLEMENT_KEY_ID)
    })
  })
}
