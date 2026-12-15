// @ts-check
// RS07 pure helpers for the trusted recovery-key check in BarRecoveryPanel.
// No React, storage or IPC here: the panel owns the file/passphrase state,
// this module owns shape/proof/error classification so they stay testable
// with plain node --test. The local service independently enforces the
// same bounds (64 KiB bundle, 12-1024 passphrase) and performs the unlock.

/** Same bound the panel and the service apply to the reopened bundle file. */
export const KEY_CHECK_MAX_BUNDLE_BYTES = 64 * 1024

/**
 * Format/limit shape of the saved encrypted bundle (mirrors the service
 * pre-decrypt validation). Passing this only means "worth sending to the
 * trusted check" — it never claims the key belongs to this Bar.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidKeyBundleShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const bundle = /** @type {Record<string, unknown>} */ (value)
  return bundle.version === 1
    && bundle.algorithm === 'scrypt-aes-256-gcm'
    && typeof bundle.salt === 'string' && /^[a-f0-9]{32}$/.test(bundle.salt)
    && typeof bundle.nonce === 'string' && /^[a-f0-9]{24}$/.test(bundle.nonce)
    && typeof bundle.tag === 'string' && /^[a-f0-9]{32}$/.test(bundle.tag)
    && typeof bundle.ciphertext === 'string' && bundle.ciphertext.length > 0 && bundle.ciphertext.length <= 8192
}

/**
 * Validate the nonsecret version-2 proof returned by the trusted check (or
 * read back from recovery status): bound to BOTH key generations
 * (key_generation + wal_key_generation) and THIS Bar's business/authority
 * identity. Anything incomplete/malformed is not a claim — including
 * legacy version-1 proofs without the WAL generation/authority binding,
 * which require a recheck and read as pending, never verified (the
 * service likewise only surfaces a proof while every bound field still
 * matches this Bar).
 * @param {unknown} value
 * @returns {{checked_at: string, bundle_sha256: string, key_generation: string, wal_key_generation: string, business_id: string, authority_id: string}|null}
 */
export function parseKeyCheckProof(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const proof = /** @type {Record<string, unknown>} */ (value)
  if ('status' in proof && proof.status !== 'verified') return null
  if (proof.version !== 2) return null
  const checkedAt = proof.checked_at
  const bundleHash = proof.bundle_sha256
  const generation = proof.key_generation
  const walGeneration = proof.wal_key_generation
  const businessId = proof.business_id
  const authorityId = proof.authority_id
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (typeof checkedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(checkedAt) || !Number.isFinite(Date.parse(checkedAt))) return null
  if (typeof bundleHash !== 'string' || !/^[a-f0-9]{64}$/.test(bundleHash)) return null
  if (typeof generation !== 'string' || !/^[a-f0-9]{16,64}$/.test(generation)) return null
  if (typeof walGeneration !== 'string' || !/^[a-f0-9]{16,64}$/.test(walGeneration)) return null
  if (typeof businessId !== 'string' || !uuid.test(businessId)) return null
  if (typeof authorityId !== 'string' || !uuid.test(authorityId)) return null
  return {
    checked_at: checkedAt,
    bundle_sha256: bundleHash,
    key_generation: generation,
    wal_key_generation: walGeneration,
    business_id: businessId.toLowerCase(),
    authority_id: authorityId.toLowerCase()
  }
}

/**
 * Classify a check failure for operator guidance. The refusal code survives
 * IPC as a message prefix (supportCodedError), so match code, message code
 * text, or the service's plain-language mismatch sentence. Everything else
 * (wrong passphrase, invalid file, service unavailable) is failed-retryable.
 * @param {unknown} error
 * @returns {'mismatch'|'failed'}
 */
export function classifyKeyCheckError(error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(/** @type {{code?: unknown}} */ (error).code ?? '') : ''
  const message = error instanceof Error ? error.message : ''
  if (code === 'RECOVERY_KEY_MISMATCH' || message.includes('RECOVERY_KEY_MISMATCH')
    || /does not belong to this Bar|belongs to a different Bar/i.test(message)) {
    return 'mismatch'
  }
  return 'failed'
}
