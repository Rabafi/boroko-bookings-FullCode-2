import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import path from 'node:path'

/**
 * RS07 trusted recovery-key check (pure core).
 *
 * The owner reopens the saved encrypted key bundle and the trusted local
 * service proves it belongs to THIS Bar: unlock it with the supplied
 * passphrase (in this process only) and timing-safe-compare the unlocked
 * backup + WAL keys against this Bar's configured keys. Only nonsecret
 * proof is persisted (version 2): { checked_at, bundle_sha256,
 * key_generation, wal_key_generation, business_id, authority_id } — the
 * backup-key fingerprint, the WAL-key fingerprint, and THIS Bar's
 * configured business/authority identity. A stored proof reads as
 * verified only while BOTH key generations and the authority still
 * match; rotation of either key, or an authority change, makes it stale
 * (reads as check-pending/recheck, never verified).
 *
 * Backward compatibility: version-1 proofs (written before the WAL
 * generation and authority binding existed) are treated as requiring a
 * recheck — parseStoredProof returns null for them, so they read as
 * pending, never verified. They are not deleted; a fresh successful
 * check overwrites them with a version-2 proof.
 *
 * The passphrase, bundle ciphertext and any key material are never stored,
 * never audited and never returned. A mismatch is refused before any
 * proof is written, so prior evidence stays intact.
 */

export interface RecoveryKeyBundle {
  readonly version: 1
  readonly algorithm: 'scrypt-aes-256-gcm'
  readonly salt: string
  readonly nonce: string
  readonly ciphertext: string
  readonly tag: string
}

export interface UnlockedRecoveryKeys {
  readonly version: 2
  readonly backup_key: string
  readonly backup_key_kdf: 'raw' | 'scrypt'
  readonly wal_key: string
  readonly created_at: string
}

export interface RecoveryKeyCheckProof {
  readonly version: 2
  readonly checked_at: string
  readonly bundle_sha256: string
  /** Nonsecret fingerprint of this Bar's configured backup key (the same
   *  fingerprint manifests carry); a rotated key makes stored proof stale. */
  readonly key_generation: string
  /** Nonsecret fingerprint of this Bar's configured WAL key; a WAL-only
   *  rotation also makes stored proof stale (recheck required). */
  readonly wal_key_generation: string
  /** THIS Bar's configured business identity at check time. */
  readonly business_id: string
  /** THIS Bar's configured authority identity at check time. */
  readonly authority_id: string
}

/** Expected identity a stored proof must still match to read as verified. */
export interface ProofIdentityExpectation {
  readonly key_generation?: string
  readonly wal_key_generation?: string
  readonly business_id?: string
  readonly authority_id?: string
}

export interface ConfiguredRecoveryKeys {
  readonly backupMaterial: Buffer
  readonly backupKdf: 'raw' | 'scrypt'
  readonly backupFingerprint: string
  readonly walKeyHex: string
  /** THIS Bar's configured business identity (never renderer-supplied). */
  readonly businessId: string
  /** THIS Bar's configured authority identity (never renderer-supplied). */
  readonly authorityId: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Nonsecret fingerprint of a WAL key: domain-separated SHA-256 over the raw
 * key bytes, truncated like the backup-key fingerprint. Reveals no key
 * material; equal keys produce equal fingerprints.
 */
export function walKeyFingerprint(walKeyHex: string): string {
  if (!/^[a-f0-9]{64}$/i.test(walKeyHex)) throw new Error('The WAL recovery key has an unsupported format.')
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from('bar-local-wal-key-v1\0', 'utf8'), Buffer.from(walKeyHex, 'hex')]))
    .digest('hex')
    .slice(0, 32)
}

export type UnlockRecoveryKeysFn = (bundle: RecoveryKeyBundle, passphrase: string) => UnlockedRecoveryKeys
export type LoadConfiguredRecoveryKeysFn = () => ConfiguredRecoveryKeys | Promise<ConfiguredRecoveryKeys>

export type RecoveryKeyCheckReasonCode =
  | 'KEY_BUNDLE_INVALID'
  | 'KEY_BUNDLE_TOO_LARGE'
  | 'KEY_BUNDLE_INCOMPLETE'
  | 'KEY_PASSPHRASE_INCORRECT'
  | 'KEY_MISMATCH'
  | 'KEY_CHECK_UNAVAILABLE'

export class RecoveryKeyCheckError extends Error {
  readonly reasonCode: RecoveryKeyCheckReasonCode
  constructor(reasonCode: RecoveryKeyCheckReasonCode, message: string) {
    super(message)
    this.name = 'RecoveryKeyCheckError'
    this.reasonCode = reasonCode
  }
}

const BUNDLE_KEYS = ['version', 'algorithm', 'salt', 'nonce', 'ciphertext', 'tag'] as const
/** Same bound the panel applies to the reopened file (64 KiB). */
export const MAX_KEY_BUNDLE_BYTES = 64 * 1024
const MAX_CIPHERTEXT_CHARS = 8192

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Strict shape/size validation before any decrypt attempt. Extra fields are refused. */
export function parseKeyBundle(input: unknown): RecoveryKeyBundle {
  if (!isRecord(input)) {
    throw new RecoveryKeyCheckError('KEY_BUNDLE_INVALID', 'That file is not a valid encrypted recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved. Earlier saved keys remain valid; nothing was changed.')
  }
  for (const key of Object.keys(input)) {
    if (!(BUNDLE_KEYS as readonly string[]).includes(key)) {
      throw new RecoveryKeyCheckError('KEY_BUNDLE_INVALID', 'That file is not a valid encrypted recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved. Earlier saved keys remain valid; nothing was changed.')
    }
  }
  const { version, algorithm, salt, nonce, ciphertext, tag } = input
  if (version !== 1 || algorithm !== 'scrypt-aes-256-gcm'
    || typeof salt !== 'string' || !/^[a-f0-9]{32}$/.test(salt)
    || typeof nonce !== 'string' || !/^[a-f0-9]{24}$/.test(nonce)
    || typeof tag !== 'string' || !/^[a-f0-9]{32}$/.test(tag)
    || typeof ciphertext !== 'string' || ciphertext.length === 0 || ciphertext.length > MAX_CIPHERTEXT_CHARS) {
    throw new RecoveryKeyCheckError('KEY_BUNDLE_INVALID', 'That file is not a valid encrypted recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved. Earlier saved keys remain valid; nothing was changed.')
  }
  const bundle: RecoveryKeyBundle = { version: 1, algorithm: 'scrypt-aes-256-gcm', salt, nonce, ciphertext, tag }
  if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > MAX_KEY_BUNDLE_BYTES) {
    throw new RecoveryKeyCheckError('KEY_BUNDLE_TOO_LARGE', 'That file is too large to be the saved recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved.')
  }
  return bundle
}

/** Hash of the encrypted bundle only; reveals no key material. */
export function bundleSha256(bundle: RecoveryKeyBundle): string {
  return createHash('sha256').update(JSON.stringify({
    version: bundle.version,
    algorithm: bundle.algorithm,
    salt: bundle.salt,
    nonce: bundle.nonce,
    ciphertext: bundle.ciphertext,
    tag: bundle.tag
  }), 'utf8').digest('hex')
}

/** Timing-safe equality over hex-decoded bytes; malformed input never matches. */
export function timingSafeHexEqual(leftHex: string, rightHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(leftHex) || !/^[a-f0-9]+$/i.test(rightHex)
    || leftHex.length !== rightHex.length || leftHex.length % 2 !== 0) return false
  const left = Buffer.from(leftHex, 'hex')
  const right = Buffer.from(rightHex, 'hex')
  if (left.length !== right.length || left.length === 0) return false
  return timingSafeEqual(left, right)
}

/**
 * Parse a version-2 stored proof. Version-1 proofs (no WAL generation or
 * authority binding) deliberately return null: they require a recheck and
 * must never read as verified under the bound identity.
 */
export function parseStoredProof(input: unknown): RecoveryKeyCheckProof | null {
  if (!isRecord(input) || input.version !== 2) return null
  const {
    checked_at: checkedAt,
    bundle_sha256: bundleHash,
    key_generation: generation,
    wal_key_generation: walGeneration,
    business_id: businessId,
    authority_id: authorityId
  } = input
  if (typeof checkedAt !== 'string' || !Number.isFinite(Date.parse(checkedAt))) return null
  if (typeof bundleHash !== 'string' || !/^[a-f0-9]{64}$/.test(bundleHash)) return null
  if (typeof generation !== 'string' || !/^[a-f0-9]{16,64}$/.test(generation)) return null
  if (typeof walGeneration !== 'string' || !/^[a-f0-9]{16,64}$/.test(walGeneration)) return null
  if (typeof businessId !== 'string' || !UUID_PATTERN.test(businessId)) return null
  if (typeof authorityId !== 'string' || !UUID_PATTERN.test(authorityId)) return null
  return {
    version: 2,
    checked_at: checkedAt,
    bundle_sha256: bundleHash,
    key_generation: generation,
    wal_key_generation: walGeneration,
    business_id: businessId.toLowerCase(),
    authority_id: authorityId.toLowerCase()
  }
}

export interface CheckRecoveryKeyBundleInput {
  readonly bundleInput: unknown
  readonly passphrase: unknown
  readonly unlock: UnlockRecoveryKeysFn
  readonly loadConfigured: LoadConfiguredRecoveryKeysFn
  readonly now?: () => Date
}

/**
 * Unlock + compare only. No persistence here: callers write proof solely
 * after this resolves, so mismatch/failure can never overwrite prior proof.
 */
export async function checkRecoveryKeyBundle(input: CheckRecoveryKeyBundleInput): Promise<RecoveryKeyCheckProof> {
  const bundle = parseKeyBundle(input.bundleInput)
  if (typeof input.passphrase !== 'string' || input.passphrase.length < 12 || input.passphrase.length > 1024) {
    throw new RecoveryKeyCheckError('KEY_PASSPHRASE_INCORRECT', 'Use a recovery passphrase of 12–1024 characters. Check still pending — nothing was changed.')
  }
  let unlocked: UnlockedRecoveryKeys
  try {
    unlocked = input.unlock(bundle, input.passphrase)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.startsWith('Recovery key bundle is invalid')) {
      throw new RecoveryKeyCheckError('KEY_BUNDLE_INVALID', 'That file is not a valid encrypted recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved. Earlier saved keys remain valid; nothing was changed.')
    }
    if (message.startsWith('Recovery key bundle is incomplete')) {
      throw new RecoveryKeyCheckError('KEY_BUNDLE_INCOMPLETE', 'That recovery-key file is incomplete — a required key segment is missing, so it cannot unlock both your backups and the WAL archive. Check still pending — choose the complete original bar-recovery-keys.json you saved, or save a fresh key file and check that instead. Earlier saved keys remain valid; nothing was changed.')
    }
    throw new RecoveryKeyCheckError('KEY_PASSPHRASE_INCORRECT', 'Recovery passphrase is incorrect or the key bundle was altered. Check still pending — re-enter the passphrase used when this file was saved, or choose the original file. Earlier saved keys remain valid; nothing was changed.')
  }
  // Missing segments are a distinct, specific refusal — never a mismatch
  // and never a passphrase guess. (The real unlock also refuses these;
  // this guards every UnlockRecoveryKeysFn implementation.)
  const missingSegments: string[] = []
  if (typeof unlocked?.backup_key !== 'string' || unlocked.backup_key.length === 0) missingSegments.push('backup-key')
  if (typeof unlocked?.wal_key !== 'string' || unlocked.wal_key.length === 0) missingSegments.push('WAL-key')
  if (missingSegments.length > 0) {
    throw new RecoveryKeyCheckError('KEY_BUNDLE_INCOMPLETE', `That recovery-key file is incomplete — its ${missingSegments.join(' and ')} segment is missing, so it cannot unlock both your backups and the WAL archive. Check still pending — choose the complete original bar-recovery-keys.json you saved, or save a fresh key file and check that instead. Earlier saved keys remain valid; nothing was changed.`)
  }
  let configured: ConfiguredRecoveryKeys
  try {
    configured = await input.loadConfigured()
  } catch {
    throw new RecoveryKeyCheckError('KEY_CHECK_UNAVAILABLE', 'This Bar’s configured recovery keys could not be read on this computer, so the saved key file could not be verified here. Check still pending — keep the file separate from your backup drive and retry after the local service is repaired.')
  }
  // The configured identity must itself be well-formed before it can bind
  // a proof; an unreadable/malformed configured identity is unavailable,
  // never a mismatch against the owner's file.
  let walGeneration: string
  try {
    if (!UUID_PATTERN.test(configured.businessId ?? '') || !UUID_PATTERN.test(configured.authorityId ?? '')
      || !/^[a-f0-9]{16,64}$/.test(configured.backupFingerprint ?? '')) {
      throw new Error('configured identity is malformed')
    }
    walGeneration = walKeyFingerprint(configured.walKeyHex)
  } catch {
    configured.backupMaterial.fill(0)
    throw new RecoveryKeyCheckError('KEY_CHECK_UNAVAILABLE', 'This Bar’s configured recovery identity could not be read on this computer, so the saved key file could not be verified here. Check still pending — keep the file separate from your backup drive and retry after the local service is repaired.')
  }
  try {
    const backupMatches = unlocked.backup_key_kdf === configured.backupKdf
      && timingSafeHexEqual(unlocked.backup_key, configured.backupMaterial.toString('hex'))
    const walMatches = timingSafeHexEqual(unlocked.wal_key, configured.walKeyHex)
    if (!backupMatches || !walMatches) {
      throw new RecoveryKeyCheckError('KEY_MISMATCH', 'That recovery key does not belong to this Bar or is from an older key generation. Check refused — choose your own saved bar-recovery-keys.json for this Bar. Nothing was changed and any earlier verified check stays as it was.')
    }
  } finally {
    configured.backupMaterial.fill(0)
  }
  const now = input.now ?? (() => new Date())
  return {
    version: 2,
    checked_at: now().toISOString(),
    bundle_sha256: bundleSha256(bundle),
    key_generation: configured.backupFingerprint,
    wal_key_generation: walGeneration,
    business_id: configured.businessId.toLowerCase(),
    authority_id: configured.authorityId.toLowerCase()
  }
}

/** Proof file lives beside the other recovery state under the recovery root. */
export function keyCheckProofPath(recoveryRootDir: string): string {
  return path.join(recoveryRootDir, 'key-check.json')
}

export async function writeKeyCheckProof(recoveryRootDir: string, proof: RecoveryKeyCheckProof): Promise<RecoveryKeyCheckProof> {
  const stored = parseStoredProof(proof)
  if (!stored) throw new RecoveryKeyCheckError('KEY_CHECK_UNAVAILABLE', 'The recovery-key check proof could not be saved safely. Check still pending — retry the check.')
  await mkdir(recoveryRootDir, { recursive: true, mode: 0o700 })
  const file = keyCheckProofPath(recoveryRootDir)
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(stored))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, file)
  return stored
}

/**
 * Read stored proof. Returns null when absent, malformed, a legacy
 * version-1 proof, or stale against the expected identity — never a
 * claim. `expected` may be the full bound identity (both key generations
 * + business/authority) or, for older callers, just the backup key
 * generation string. Any provided expectation that differs (rotated WAL
 * key, rotated backup key, different authority) makes the proof stale:
 * callers surface that as check-pending/recheck, never verified.
 */
export async function readKeyCheckProof(
  recoveryRootDir: string,
  expected?: string | ProofIdentityExpectation
): Promise<RecoveryKeyCheckProof | null> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(keyCheckProofPath(recoveryRootDir), 'utf8')) as unknown
  } catch {
    return null
  }
  const proof = parseStoredProof(parsed)
  if (!proof) return null
  const expectation: ProofIdentityExpectation = typeof expected === 'string' ? { key_generation: expected } : (expected ?? {})
  if (expectation.key_generation !== undefined && proof.key_generation !== expectation.key_generation) return null
  if (expectation.wal_key_generation !== undefined && proof.wal_key_generation !== expectation.wal_key_generation) return null
  if (expectation.business_id !== undefined && proof.business_id !== expectation.business_id.toLowerCase()) return null
  if (expectation.authority_id !== undefined && proof.authority_id !== expectation.authority_id.toLowerCase()) return null
  return proof
}
