/**
 * Offline owner add-on activation for the local Bar authority.
 *
 * A grant is a small JSON document signed with Ed25519 by the vendor's
 * entitlement key. The local service — not the renderer and not the main
 * process — verifies the signature against a pinned public key, binds the
 * grant to this exact local business, rejects stale versions, and only then
 * advances the scoped entitlement through `bar_local.service_set_entitlement`.
 *
 * When the pinned key is not provisioned the service answers truthfully:
 * activation is unavailable and no grant is accepted. Nothing here reaches the
 * cloud, and a failed activation leaves the installed entitlement untouched.
 */
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ServiceConfig } from '../config.js'
import type { Pool } from '../pg.js'
import { callFunction } from '../db.js'
import { BAR_LOCAL_ERROR_CODES, BarLocalError } from '@tsa-bonno/bar-contracts'
import type { BarLocalErrorCode } from '@tsa-bonno/bar-contracts'

/** The add-on features this authority understands. Unknown names are refused
 *  rather than stored, so a malformed grant cannot invent a capability gate. */
export const ENTITLEMENT_FEATURES = Object.freeze([
  'bar_stock_purchasing_pro',
  'bar_accounting_workforce',
  'bar_growth_multi_outlet'
] as const)

export interface EntitlementTrustDescription {
  readonly configured: boolean
  readonly key_id: string | null
  readonly public_key_file: string | null
  readonly error: string | null
}

export interface EntitlementState {
  readonly version: number
  readonly features: readonly string[]
  readonly business_id: string | null
}

export interface EntitlementGrant {
  readonly version: number
  readonly features: readonly string[]
  readonly key_id: string
  readonly issued_at: string
  readonly expires_at: string | null
  readonly business_id: string
}

export interface EntitlementActivationResult extends EntitlementState {
  readonly activated: true
  readonly key_id: string
}

const FEATURE_SET = new Set<string>(ENTITLEMENT_FEATURES)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function grantDigest(grant: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(grant), 'utf8').digest('hex')
}

function entitlementError(code: string, message: string, httpStatus = 400): BarLocalError {
  // Keep the existing error taxonomy: a refused grant is a validation error,
  // a missing pinned key is an unavailable capability, and a stale version is
  // surfaced with the database's own business code where one is defined.
  const codes = BAR_LOCAL_ERROR_CODES as unknown as Record<string, string>
  const resolved = codes[code] === code
    ? (code as BarLocalErrorCode)
    : BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED
  return new BarLocalError(resolved, message, { httpStatus })
}

export async function describeEntitlementTrust(config: ServiceConfig): Promise<EntitlementTrustDescription> {
  const { keyId, publicKeyFile } = config.entitlement
  if (!keyId || !publicKeyFile) {
    return {
      configured: false,
      key_id: keyId ?? null,
      public_key_file: publicKeyFile ?? null,
      error: 'No pinned add-on grant public key is configured. Offline owner activation cannot be verified until the entitlement signing key is provisioned on this Bar service.'
    }
  }
  try {
    const pem = await readFile(publicKeyFile, 'utf8')
    const key = createPublicKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') {
      return { configured: false, key_id: keyId, public_key_file: publicKeyFile, error: 'The pinned add-on grant public key is not Ed25519.' }
    }
    return { configured: true, key_id: keyId, public_key_file: publicKeyFile, error: null }
  } catch {
    return { configured: false, key_id: keyId, public_key_file: publicKeyFile, error: 'The pinned add-on grant public key could not be read.' }
  }
}

export async function readEntitlementState(pool: Pool): Promise<EntitlementState> {
  const result = await pool.query('SELECT entitlement_version, entitlement_features, business_id FROM bar_local.authority WHERE singleton')
  const row = result.rows[0] as Record<string, unknown> | undefined
  const rawFeatures = Array.isArray(row?.entitlement_features) ? row?.entitlement_features as unknown[] : []
  return {
    version: Number(row?.entitlement_version ?? 0),
    features: rawFeatures.map((value) => String(value)).filter(Boolean),
    business_id: typeof row?.business_id === 'string' ? row.business_id : null
  }
}

/**
 * Verify a signed grant without writing anything.
 * @param {ServiceConfig} config
 * @param {unknown} rawGrant
 * @param {EntitlementState} current
 */
export async function verifyEntitlementGrant(
  config: ServiceConfig,
  rawGrant: unknown,
  current: EntitlementState
): Promise<EntitlementGrant> {
  const trust = await describeEntitlementTrust(config)
  if (!trust.configured || !trust.key_id || !trust.public_key_file) {
    throw entitlementError('SERVICE_UNAVAILABLE', trust.error || 'Add-on activation is unavailable on this Bar service.', 503)
  }
  if (!rawGrant || typeof rawGrant !== 'object' || Array.isArray(rawGrant)) {
    throw entitlementError('VALIDATION_FAILED', 'The selected file is not an add-on grant.')
  }
  const grant = rawGrant as Record<string, unknown>
  const signature = grant.signature
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/=]{40,120}$/.test(signature)) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant has no readable Ed25519 signature.')
  }
  if (grant.key_id !== trust.key_id) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant was signed with a different key than this Bar service trusts.')
  }
  const version = Number(grant.version)
  if (!Number.isSafeInteger(version) || version < 1) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant version must be a positive whole number.')
  }
  if (version < current.version) {
    throw entitlementError('ENTITLEMENT_VERSION_STALE', 'A newer add-on grant is already installed on this Bar. Use the latest grant file.')
  }
  if (typeof grant.business_id !== 'string' || !UUID_RE.test(grant.business_id)) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant does not name a valid business.')
  }
  if (current.business_id && grant.business_id !== current.business_id) {
    throw entitlementError('TENANT_SCOPE_MISMATCH', 'This add-on grant belongs to a different business. It cannot be activated on this Bar.')
  }
  if (!Array.isArray(grant.features) || grant.features.length === 0) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant lists no features.')
  }
  const features = [...new Set(grant.features.map((value) => String(value)))]
  const unknown = features.filter((feature) => !FEATURE_SET.has(feature))
  if (unknown.length > 0) {
    throw entitlementError('VALIDATION_FAILED', `The add-on grant names unsupported feature(s): ${unknown.join(', ')}.`)
  }
  if (typeof grant.issued_at !== 'string' || !ISO_RE.test(grant.issued_at)) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant has no valid issue time.')
  }
  if (grant.expires_at !== null && grant.expires_at !== undefined) {
    if (typeof grant.expires_at !== 'string' || !ISO_RE.test(grant.expires_at)) {
      throw entitlementError('VALIDATION_FAILED', 'The add-on grant has a malformed expiry time.')
    }
    if (Date.parse(grant.expires_at) <= Date.now()) {
      throw entitlementError('VALIDATION_FAILED', 'This add-on grant has expired. Request a current grant file.')
    }
  }
  const unsigned: Record<string, unknown> = { ...grant }
  delete unsigned.signature
  let key
  try {
    key = createPublicKey(await readFile(trust.public_key_file, 'utf8'))
  } catch {
    throw entitlementError('SERVICE_UNAVAILABLE', 'The pinned add-on grant public key could not be read.', 503)
  }
  let decoded: Buffer
  try {
    decoded = Buffer.from(signature, 'base64')
  } catch {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant signature is not valid base64.')
  }
  if (decoded.length !== 64) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant signature is not a 64-byte Ed25519 signature.')
  }
  const digest = grantDigest(unsigned)
  if (!verifySignature(null, Buffer.from(digest, 'hex'), key, decoded)) {
    throw entitlementError('VALIDATION_FAILED', 'The add-on grant signature does not match its contents. The file may be damaged or edited.')
  }
  return {
    version,
    features,
    key_id: trust.key_id,
    issued_at: grant.issued_at,
    expires_at: typeof grant.expires_at === 'string' ? grant.expires_at : null,
    business_id: grant.business_id
  }
}

/**
 * Verify and apply a signed grant through the scoped service command.
 * @param {ServiceConfig} config
 * @param {Pool} pool
 * @param {{ tokenHash: string, deviceId: string }} session
 * @param {unknown} rawGrant
 */
export async function activateEntitlementGrant(
  config: ServiceConfig,
  pool: Pool,
  session: { tokenHash: string; deviceId: string },
  rawGrant: unknown
): Promise<EntitlementActivationResult> {
  const current = await readEntitlementState(pool)
  const grant = await verifyEntitlementGrant(config, rawGrant, current)
  await callFunction(pool, 'bar_local.service_set_entitlement', [
    { value: session.tokenHash, cast: 'text' },
    { value: session.deviceId, cast: 'uuid' },
    { value: grant.version, cast: 'bigint' },
    { value: grant.features, cast: 'text[]' },
    { value: grant.key_id, cast: 'text' }
  ])
  const updated = await readEntitlementState(pool)
  return { ...updated, activated: true, key_id: grant.key_id }
}
