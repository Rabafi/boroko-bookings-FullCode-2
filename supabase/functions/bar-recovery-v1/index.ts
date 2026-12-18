import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createHash } from 'node:crypto'

/**
 * Authenticated control plane for client-side-encrypted local-Bar recovery.
 * Reporting exports are never accepted as recovery packages. The function
 * fails closed until a root-issued authority certificate exists for a Bar.
 * No project URL, root key, user credential, or hosted activation is added by
 * this source file.
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const BUCKET = 'bar-private-recovery'
const MAX_REQUEST_BYTES = 16 * 1024 * 1024
const MAX_OBJECT_BYTES = 68_719_476_736

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, tus-resumable, upload-length, upload-metadata',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
}

type JsonRecord = Record<string, unknown>
type AuthContext = { userId: string; token: string; userClient: SupabaseClient; admin: SupabaseClient }

class ApiFault extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

function respond(body: JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

function fail(status: number, code: string, message: string): never {
  throw new ApiFault(status, code, message)
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function hasExactKeys(value: JsonRecord, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value))
}

function base64Bytes(value: unknown, expectedLength?: number): Uint8Array {
  if (typeof value !== 'string' || value.length > 4096 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    fail(400, 'invalid_signature_encoding', 'Recovery signature or key is malformed.')
  }
  let bytes: Uint8Array
  try { bytes = Uint8Array.from(atob(value), character => character.charCodeAt(0)) }
  catch { fail(400, 'invalid_signature_encoding', 'Recovery signature or key is malformed.') }
  if (expectedLength !== undefined && bytes.length !== expectedLength) fail(400, 'invalid_key_length', 'Recovery signing key has an unsupported length.')
  return bytes
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const record = value as JsonRecord
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function verifyEd25519(publicKeyB64: string, message: string, signatureB64: string): Promise<boolean> {
  try {
    const keyBytes = base64Bytes(publicKeyB64, 32)
    const signature = base64Bytes(signatureB64, 64)
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, new TextEncoder().encode(message))
  } catch { return false }
}

function validateAcknowledgement(value: unknown, manifest: JsonRecord, scope: { business_id: string; authority_id: string; authority_epoch: number }): value is JsonRecord {
  const keys = ['contract_version','status','acknowledgement_id','package_id','business_id','authority_id','authority_epoch','manifest_sha256','acknowledged_object_ids','cutoff_id','covered_commit_sequence','covered_wal_flush_lsn','recoverable_at','chain_integrity_verified','coverage_verified','key_material_included','confirmed_at']
  const cutoff = manifestCutoff(manifest)
  if (!isRecord(value) || !cutoff || !hasExactKeys(value, keys) || value.contract_version !== 1 || value.status !== 'acknowledged'
    || !uuid(value.acknowledgement_id) || value.package_id !== manifest.package_id
    || value.business_id !== scope.business_id || value.authority_id !== scope.authority_id || value.authority_epoch !== scope.authority_epoch
    || value.manifest_sha256 !== sha256Hex(stableJson(manifest)) || !digest(value.manifest_sha256)
    || value.cutoff_id !== cutoff.cutoff_id || value.covered_commit_sequence !== cutoff.commit_sequence
    || value.covered_wal_flush_lsn !== cutoff.wal_flush_lsn
    || value.recoverable_at !== manifest.recoverable_at || value.chain_integrity_verified !== true
    || value.coverage_verified !== true || value.key_material_included !== false || !timestamp(value.confirmed_at)
    || !Array.isArray(value.acknowledged_object_ids)) return false
  const expected = (manifest.objects as JsonRecord[]).map(item => String(item.object_id).toLowerCase()).sort()
  const actual = value.acknowledged_object_ids
  if (actual.some(item => !uuid(item))) return false
  const ids = actual.map(item => String(item).toLowerCase()).sort()
  return ids.length === expected.length && new Set(ids).size === expected.length
    && ids.every((item, index) => item === expected[index])
}

async function trustedOwnerSigningKey(ctx: AuthContext, scope: { business_id: string; authority_id: string; authority_epoch: number }): Promise<{ publicKeyB64: string; fingerprint: string }> {
  const link = await getOwnerLink(ctx, scope)
  if (!link || link.auth_user_id !== ctx.userId || link.business_id !== scope.business_id
    || link.authority_id !== scope.authority_id || !Number.isSafeInteger(link.authority_epoch)
    || Number(link.authority_epoch) > scope.authority_epoch || link.auth_email_verified !== true) {
    fail(403, 'recovery_owner_link_required', 'This verified recovery account is not linked to the selected Bar authority.')
  }
  const publicKeyB64 = typeof link.authority_public_key_b64 === 'string' ? link.authority_public_key_b64 : ''
  const fingerprint = typeof link.authority_key_fingerprint === 'string' ? link.authority_key_fingerprint : ''
  const publicKeyBytes = base64Bytes(publicKeyB64, 32)
  if (!digest(fingerprint) || sha256Hex(publicKeyBytes) !== fingerprint) {
    fail(503, 'recovery_signing_key_unavailable', 'The Bar’s linked recovery signing key could not be verified.')
  }
  const { data: root, error } = await ctx.admin.from('bar_recovery_authority_roots')
    .select('root_id,active,algorithm').eq('root_id', link.root_id).maybeSingle()
  if (error) fail(503, 'recovery_trust_unavailable', 'The private recovery trust directory is unavailable.')
  if (!root || root.active !== true || root.algorithm !== 'Ed25519') {
    fail(503, 'recovery_trust_not_configured', 'The Bar’s recovery signing authority is revoked or unavailable. No restore point was marked verified.')
  }
  return { publicKeyB64, fingerprint }
}

function serviceClients(token: string): { userClient: SupabaseClient; admin: SupabaseClient } {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
    fail(503, 'recovery_receiver_unconfigured', 'The private recovery receiver is not configured.')
  }
  return {
    userClient: createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
    admin: createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
  }
}

async function authenticate(req: Request): Promise<AuthContext> {
  const authorization = req.headers.get('authorization') ?? ''
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(authorization)
  if (!match) fail(401, 'authentication_required', 'Sign in to the verified recovery account and try again.')
  const token = match[1]
  const clients = serviceClients(token)
  const { data, error } = await clients.userClient.auth.getUser(token)
  if (error || !data.user?.id || !uuid(data.user.id)) fail(401, 'authentication_required', 'Sign in to the verified recovery account and try again.')
  if (!data.user.email_confirmed_at) fail(403, 'verified_email_required', 'Verify the recovery account email before linking this Bar.')
  return { userId: data.user.id, token, ...clients }
}

async function rpc<T>(client: SupabaseClient, name: string, args: JsonRecord): Promise<T> {
  const { data, error } = await client.rpc(name, args)
  if (error) {
    const message = String(error.message ?? '')
    if (/verified Supabase email/i.test(message)) fail(403, 'verified_email_required', 'Verify the recovery account email before continuing.')
    if (/unavailable|authorization proof|owner or authority scope|stale|already has an immutable/i.test(message)) fail(403, 'recovery_scope_denied', 'This recovery action is not authorized for this Bar or account.')
    if (/already used with different data|duplicate key/i.test(message)) fail(409, 'recovery_identity_conflict', 'This recovery package identity is already attached to different data. Keep the original package for recovery.')
    if (/expired|cannot be completed/i.test(message)) fail(409, 'recovery_session_expired', 'This recovery session expired. Keep the package and start a new session with a new package ID.')
    if (/not every encrypted/i.test(message)) fail(409, 'recovery_objects_unverified', 'The complete encrypted recovery package is not uploaded and verified yet.')
    console.error(`[bar-recovery-v1] ${name} rejected: ${message.slice(0, 240)}`)
    fail(400, 'recovery_request_rejected', 'The recovery request could not be accepted. Refresh the recovery status and try again.')
  }
  return data as T
}

function validAuthorityCertificateShape(value: unknown): value is JsonRecord {
  return isRecord(value) && hasExactKeys(value, ['version','certificate_id','root_id','business_id','authority_id','authority_epoch','public_key','public_key_fingerprint','issued_at','expires_at','signature'])
    && value.version === 1 && uuid(value.certificate_id) && uuid(value.root_id) && uuid(value.business_id) && uuid(value.authority_id)
    && Number.isSafeInteger(value.authority_epoch) && Number(value.authority_epoch) >= 0
    && typeof value.public_key === 'string' && digest(value.public_key_fingerprint)
    && timestamp(value.issued_at) && timestamp(value.expires_at) && typeof value.signature === 'string'
}

async function verifyCertificate(admin: SupabaseClient, raw: unknown, expected: { business_id: string; authority_id: string; authority_epoch: number }): Promise<{ certificate: JsonRecord; publicKeyB64: string; fingerprint: string }> {
  if (!validAuthorityCertificateShape(raw)) fail(400, 'authority_certificate_invalid', 'The local Bar authority certificate is missing or malformed.')
  const certificate = raw
  if (certificate.business_id !== expected.business_id || certificate.authority_id !== expected.authority_id
    || Number(certificate.authority_epoch) !== expected.authority_epoch) {
    fail(403, 'authority_certificate_scope_mismatch', 'The local Bar authority certificate does not match this recovery request.')
  }
  const issued = Date.parse(String(certificate.issued_at))
  const expires = Date.parse(String(certificate.expires_at))
  const now = Date.now()
  if (issued > now + 300_000 || expires <= now || expires <= issued) fail(403, 'authority_certificate_expired', 'The local Bar authority certificate is expired or not yet valid.')
  const keyBytes = base64Bytes(certificate.public_key, 32)
  const fingerprint = sha256Hex(keyBytes)
  if (fingerprint !== certificate.public_key_fingerprint) fail(403, 'authority_certificate_fingerprint_mismatch', 'The local Bar authority certificate key fingerprint does not match.')
  const { data: root, error } = await admin.from('bar_recovery_authority_roots')
    .select('root_id,algorithm,public_key_b64,active').eq('root_id', certificate.root_id).maybeSingle()
  if (error) fail(503, 'recovery_trust_unavailable', 'The private recovery trust directory is unavailable.')
  if (!root || root.active !== true || root.algorithm !== 'Ed25519') {
    fail(503, 'recovery_trust_not_configured', 'Cloud recovery enrollment is unavailable until a trusted Bar authority issuer is configured.')
  }
  const unsigned = { ...certificate }
  delete unsigned.signature
  // The root may sign directly, or an active issuer registered under it may
  // sign. An issuer can never vouch for a different root's certificate.
  let trustedSignature = await verifyEd25519(root.public_key_b64, stableJson(unsigned), String(certificate.signature))
  if (!trustedSignature) {
    const { data: issuers, error: issuerError } = await admin.from('bar_recovery_authority_issuers')
      .select('issuer_id,public_key_b64,active')
      .eq('root_id', certificate.root_id).eq('active', true)
    if (issuerError) fail(503, 'recovery_trust_unavailable', 'The private recovery trust directory is unavailable.')
    for (const issuer of Array.isArray(issuers) ? issuers : []) {
      if (!isRecord(issuer) || typeof issuer.public_key_b64 !== 'string') continue
      if (await verifyEd25519(issuer.public_key_b64, stableJson(unsigned), String(certificate.signature))) {
        trustedSignature = true
        break
      }
    }
  }
  if (!trustedSignature) fail(403, 'authority_certificate_untrusted', 'The local Bar authority certificate is not signed by a trusted recovery issuer.')
  return { certificate, publicKeyB64: String(certificate.public_key), fingerprint }
}

function lsn(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^[0-9A-F]{1,8}\/[0-9A-F]{1,8}$/i.test(value)) return null
  const [high, low] = value.split('/')
  try { return (BigInt(`0x${high}`) << 32n) | BigInt(`0x${low}`) } catch { return null }
}

/** The exact durable cutoff a signed package proves; every acknowledgement must echo it. */
function manifestCutoff(manifest: JsonRecord): { cutoff_id: string; commit_sequence: number; wal_flush_lsn: string } | null {
  const cutoff = manifest.cutoff
  if (!isRecord(cutoff) || !hasExactKeys(cutoff, ['cutoff_id','commit_sequence','wal_flush_lsn'])
    || !uuid(cutoff.cutoff_id) || !Number.isSafeInteger(cutoff.commit_sequence) || Number(cutoff.commit_sequence) < 0
    || lsn(cutoff.wal_flush_lsn) === null) return null
  return { cutoff_id: String(cutoff.cutoff_id), commit_sequence: Number(cutoff.commit_sequence), wal_flush_lsn: String(cutoff.wal_flush_lsn) }
}

function validateManifest(value: unknown, scope: { business_id: string; authority_id: string; authority_epoch: number }): JsonRecord {
  const keys = ['contract_version','format','package_id','business_id','authority_id','authority_epoch','created_at','recoverable_at','postgres_major','database_name','system_identifier','cutoff','encryption','objects','wal_chain','external_assets','device_journals','pending_operations']
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.contract_version !== 1 || value.format !== 'bar-local-cloud-recovery'
    || !uuid(value.package_id) || value.business_id !== scope.business_id || value.authority_id !== scope.authority_id
    || value.authority_epoch !== scope.authority_epoch || !timestamp(value.created_at) || !timestamp(value.recoverable_at)
    || Date.parse(String(value.recoverable_at)) > Date.parse(String(value.created_at))
    || !Number.isSafeInteger(value.postgres_major) || Number(value.postgres_major) < 1
    || typeof value.database_name !== 'string' || !value.database_name.length || value.database_name.length > 63 || value.database_name.includes('\0')
    || typeof value.system_identifier !== 'string' || !/^\d{1,30}$/.test(value.system_identifier)
    || manifestCutoff(value) === null
    || !['complete','verified_empty'].includes(String(value.external_assets))
    || !['complete','verified_empty'].includes(String(value.device_journals))
    || !['complete','verified_empty'].includes(String(value.pending_operations))) {
    fail(400, 'recovery_manifest_invalid', 'The recovery package is incomplete or does not match this Bar authority.')
  }
  const encryption = value.encryption
  if (!isRecord(encryption) || !hasExactKeys(encryption, ['algorithm','key_fingerprint','key_material_included'])
    || encryption.algorithm !== 'aes-256-gcm' || !digest(encryption.key_fingerprint) || encryption.key_material_included !== false) {
    fail(400, 'recovery_manifest_encryption_invalid', 'The recovery package must be encrypted without including the recovery key.')
  }
  if (!Array.isArray(value.objects) || value.objects.length < 2 || value.objects.length > 20_000) fail(400, 'recovery_manifest_objects_invalid', 'The recovery package has an unsupported object count.')
  const objectIds = new Set<string>()
  const objects = new Map<string, JsonRecord>()
  let baseCount = 0
  let totalObjectBytes = 0
  const kindCounts = new Map<string, number>()
  for (const item of value.objects) {
    const allowedKinds = ['database_base','wal_segment','external_asset','device_journal','pending_operations']
    if (!isRecord(item) || !hasExactKeys(item,['object_id','kind','sha256','bytes','encrypted']) || !uuid(item.object_id)
      || !allowedKinds.includes(String(item.kind)) || !digest(item.sha256)
      || !Number.isSafeInteger(item.bytes) || Number(item.bytes) < 1 || Number(item.bytes) > MAX_OBJECT_BYTES || item.encrypted !== true
      || objectIds.has(String(item.object_id).toLowerCase())) fail(400, 'recovery_manifest_object_invalid', 'A recovery object is malformed, duplicated or outside its allowed size.')
    totalObjectBytes += Number(item.bytes)
    if (!Number.isSafeInteger(totalObjectBytes) || totalObjectBytes > MAX_OBJECT_BYTES) {
      fail(413,'recovery_package_too_large','The encrypted recovery package exceeds the 64 GiB receiver limit.')
    }
    const id = String(item.object_id).toLowerCase()
    objectIds.add(id); objects.set(id,item); kindCounts.set(String(item.kind),(kindCounts.get(String(item.kind)) ?? 0)+1)
    if (item.kind === 'database_base') baseCount += 1
  }
  if (baseCount !== 1) fail(400, 'recovery_manifest_base_missing', 'The recovery package must contain exactly one encrypted database base.')
  const coveragePairs = [
    ['external_assets','external_asset'], ['device_journals','device_journal'], ['pending_operations','pending_operations'],
  ] as const
  for (const [coverage, kind] of coveragePairs) {
    const count = kindCounts.get(kind) ?? 0
    if ((value[coverage] === 'complete' && count === 0) || (value[coverage] === 'verified_empty' && count !== 0)) {
      fail(400, 'recovery_manifest_coverage_invalid', `The ${coverage} coverage claim does not match its encrypted objects.`)
    }
  }
  const walChain = value.wal_chain
  if (!isRecord(walChain) || !hasExactKeys(walChain,['first_lsn','last_lsn','segments']) || !Array.isArray(walChain.segments) || walChain.segments.length < 1) {
    fail(400, 'recovery_manifest_wal_invalid', 'The recovery package has no continuous WAL chain.')
  }
  const first = lsn(walChain.first_lsn); const last = lsn(walChain.last_lsn)
  if (first === null || last === null || last <= first) fail(400, 'recovery_manifest_wal_invalid', 'The recovery package WAL range is malformed.')
  let previous = first
  const walIds = new Set<string>(); const segmentNames = new Set<string>()
  for (const item of walChain.segments) {
    if (!isRecord(item) || !hasExactKeys(item,['object_id','segment_name','start_lsn','end_lsn']) || !uuid(item.object_id)
      || typeof item.segment_name !== 'string' || !/^[0-9A-F]{24}$/i.test(item.segment_name)) fail(400, 'recovery_manifest_wal_invalid', 'A recovery WAL segment is malformed.')
    const id = item.object_id.toLowerCase(); const object = objects.get(id); const start = lsn(item.start_lsn); const end = lsn(item.end_lsn)
    if (!object || object.kind !== 'wal_segment' || walIds.has(id) || segmentNames.has(item.segment_name.toUpperCase())
      || start === null || end === null || start !== previous || end <= start) fail(400, 'recovery_manifest_wal_discontinuous', 'The recovery package WAL chain has a gap or duplicate segment.')
    walIds.add(id); segmentNames.add(item.segment_name.toUpperCase()); previous = end
  }
  const walObjects = [...objects.values()].filter(object => object.kind === 'wal_segment')
  if (previous !== last || walObjects.length !== walIds.size) fail(400, 'recovery_manifest_wal_discontinuous', 'The recovery package WAL chain does not cover every WAL object.')
  return value
}

function scopeFields(body: JsonRecord): { business_id: string; authority_id: string; authority_epoch: number } {
  if (!uuid(body.business_id) || !uuid(body.authority_id) || !Number.isSafeInteger(body.authority_epoch) || Number(body.authority_epoch) < 0) {
    fail(400, 'recovery_scope_invalid', 'The Bar recovery scope is incomplete.')
  }
  return { business_id: body.business_id, authority_id: body.authority_id, authority_epoch: Number(body.authority_epoch) }
}

async function getOwnerLink(ctx: AuthContext, scope: { business_id: string; authority_id: string; authority_epoch: number }): Promise<JsonRecord | null> {
  return await rpc<JsonRecord | null>(ctx.userClient, 'bar_recovery_get_owner_link_v1', {
    p_business_id: scope.business_id, p_authority_id: scope.authority_id, p_authority_epoch: scope.authority_epoch,
  })
}

function validatePinnedCertificate(certificate: { certificate: JsonRecord; publicKeyB64: string; fingerprint: string }, link: JsonRecord,
  scope: { business_id: string; authority_id: string; authority_epoch: number }) {
  if (certificate.certificate.business_id !== scope.business_id || certificate.certificate.authority_id !== scope.authority_id
    || Number(certificate.certificate.authority_epoch) !== scope.authority_epoch
    || certificate.certificate.certificate_id !== link.certificate_id || certificate.certificate.root_id !== link.root_id
    || certificate.fingerprint !== link.authority_key_fingerprint || certificate.publicKeyB64 !== link.authority_public_key_b64) {
    fail(403, 'authority_certificate_not_pinned', 'The recovery signing certificate does not match the Bar’s verified owner link.')
  }
}

async function insertPermit(ctx: AuthContext, action: string, businessId: string, packageId: string | null, payload: JsonRecord): Promise<string> {
  const permitId = crypto.randomUUID()
  const { error } = await ctx.admin.from('bar_recovery_edge_permits').insert({
    permit_id: permitId, auth_user_id: ctx.userId, action, business_id: businessId, package_id: packageId,
    payload, expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
  })
  if (error) fail(503, 'recovery_authorization_unavailable', 'The recovery authorization could not be recorded. Try again.')
  return permitId
}

function publicTUSUrl(): string {
  const parsed = new URL(SUPABASE_URL)
  const projectRef = parsed.hostname.split('.')[0]
  if (!/^[a-z0-9-]+$/i.test(projectRef)) fail(503, 'recovery_receiver_unconfigured', 'The private recovery receiver is not configured.')
  return `https://${projectRef}.storage.supabase.co/storage/v1/upload/resumable`
}

async function beginOwnerLink(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  if (!uuid(body.local_owner_staff_id)) fail(400, 'local_owner_required', 'Sign in as a local Bar owner before linking recovery.')
  const result = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_begin_owner_link_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
    p_local_owner_staff_id:body.local_owner_staff_id,
  })
  if (result.already_linked === true) return respond({ owner_link: normalizeOwnerLink(result.owner_link) })
  if (!isRecord(result.challenge)) fail(500,'recovery_challenge_invalid','The recovery owner challenge could not be created.')
  return respond({ challenge: result.challenge })
}

function normalizeOwnerLink(value: unknown): JsonRecord {
  if (!isRecord(value) || typeof value.verified_at !== 'string' || !Number.isFinite(Date.parse(value.verified_at))) {
    fail(500,'recovery_owner_link_invalid','The verified owner-link record is malformed.')
  }
  return { ...value, verified_at:new Date(value.verified_at).toISOString() }
}

async function completeOwnerLink(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  if (!uuid(body.challenge_id) || typeof body.owner_signature !== 'string') fail(400,'recovery_challenge_invalid','The owner-link challenge or signature is malformed.')
  const challenge = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_get_owner_challenge_v1',{p_challenge_id:body.challenge_id})
  const scope = { business_id:String(challenge.business_id), authority_id:String(challenge.authority_id), authority_epoch:Number(challenge.authority_epoch) }
  const authority = await verifyCertificate(ctx.admin,body.authority_certificate,scope)
  const cert = authority.certificate
  const issued = Date.parse(String(cert.issued_at)); const expires = Date.parse(String(cert.expires_at))
  if (issued > Date.parse(String(challenge.issued_at)) || expires < Date.parse(String(challenge.expires_at))) {
    fail(403,'authority_certificate_window_invalid','The local Bar authority certificate does not cover this owner challenge.')
  }
  if (challenge.auth_user_id !== ctx.userId) fail(403,'owner_challenge_subject_mismatch','The owner challenge belongs to a different signed-in account.')
  const signed = stableJson(challenge)
  if (!await verifyEd25519(authority.publicKeyB64,signed,String(body.owner_signature))) {
    fail(403,'local_owner_consent_invalid','The local Bar owner authorization could not be verified. Confirm the owner session and retry.')
  }
  const payload = {
    challenge_id:challenge.challenge_id,business_id:scope.business_id,authority_id:scope.authority_id,
    authority_epoch:String(scope.authority_epoch),local_owner_staff_id:challenge.local_owner_staff_id,
    certificate_id:cert.certificate_id,root_id:cert.root_id,public_key_b64:authority.publicKeyB64,
    public_key_fingerprint:authority.fingerprint,
  }
  const permitId = await insertPermit(ctx,'complete_owner_link',scope.business_id,null,payload)
  const ownerLink = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_complete_owner_link_v1',{p_permit_id:permitId})
  return respond({ owner_link: normalizeOwnerLink(ownerLink) })
}

async function beginUpload(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const manifestRaw = body.manifest
  if (!isRecord(manifestRaw) || !uuid(manifestRaw.business_id) || !uuid(manifestRaw.authority_id)
    || !Number.isSafeInteger(manifestRaw.authority_epoch)) fail(400,'recovery_manifest_invalid','The recovery package manifest is malformed.')
  const scope = { business_id:String(manifestRaw.business_id), authority_id:String(manifestRaw.authority_id), authority_epoch:Number(manifestRaw.authority_epoch) }
  const manifest = validateManifest(manifestRaw,scope)
  if (typeof body.manifest_signature !== 'string') fail(400,'recovery_signature_missing','The local Bar authority signature is missing.')
  const link = await getOwnerLink(ctx,scope)
  if (!link) fail(403,'recovery_owner_link_required','Link the verified owner account to this Bar before creating a cloud recovery package.')
  if (link.auth_user_id !== ctx.userId) fail(403,'recovery_owner_link_required','This recovery account is not linked to this Bar.')
  const verifiedCertificate = await verifyCertificate(ctx.admin,body.authority_certificate,scope)
  validatePinnedCertificate(verifiedCertificate,link,scope)
  if (!await verifyEd25519(verifiedCertificate.publicKeyB64,stableJson(manifest),body.manifest_signature)) {
    fail(403,'recovery_manifest_signature_invalid','The recovery package was not signed by this Bar authority.')
  }
  const manifestHash = sha256Hex(stableJson(manifest))
  const permitId = await insertPermit(ctx,'begin_upload',scope.business_id,String(manifest.package_id),{
    manifest,manifest_sha256:manifestHash,manifest_signature_b64:body.manifest_signature,certificate_id:verifiedCertificate.certificate.certificate_id,
  })
  const session = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_reserve_upload_v1',{p_permit_id:permitId})
  if (!Array.isArray(session.objects) || !uuid(session.upload_session_id) || typeof session.expires_at !== 'string') {
    fail(500,'recovery_session_invalid','The recovery upload session could not be verified.')
  }
  if (session.status === 'verified') {
    const restored = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_list_restore_points_v1',{
      p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
    })
    const existing = Array.isArray(restored.restore_points) ? restored.restore_points.find((item: unknown)=>isRecord(item)&&isRecord(item.receipt)&&item.receipt.package_id===manifest.package_id) : null
    if (!isRecord(existing) || !isRecord(existing.receipt)) fail(503,'recovery_receipt_unavailable','The completed recovery receipt could not be read back.')
    return respond({acknowledgement:existing.receipt})
  }
  if (session.status !== 'uploading' || Date.parse(session.expires_at) <= Date.now()) {
    fail(409,'recovery_session_expired','This recovery upload session expired. Keep the package and start a new session with a new package ID.')
  }
  const objects = session.objects.map((item: unknown) => {
    if (!isRecord(item) || !uuid(item.object_id) || typeof item.object_name !== 'string' || !Number.isSafeInteger(item.bytes) || !digest(item.sha256)) {
      fail(500,'recovery_object_reservation_invalid','The recovery receiver returned an invalid object reservation.')
    }
    return {
      object_id:item.object_id,object_name:item.object_name,bytes:item.bytes,sha256:item.sha256,
      metadata:{bucketName:BUCKET,objectName:item.object_name,contentType:'application/octet-stream',cacheControl:'3600'},
    }
  })
  return respond({upload_session_id:session.upload_session_id,expires_at:session.expires_at,status:session.status,
    upload:{endpoint:publicTUSUrl(),headers:{'Tus-Resumable':'1.0.0'},objects}})
}

function objectStoragePath(name: string): string {
  const pieces = name.split('/')
  if (pieces.length !== 3 || pieces.some(piece => !/^[0-9a-f-]{36}$/i.test(piece))) fail(500,'recovery_object_path_invalid','A reserved recovery object path is malformed.')
  return pieces.map(encodeURIComponent).join('/')
}

async function verifyStoredObject(ctx: AuthContext, object: JsonRecord): Promise<void> {
  if (typeof object.object_name !== 'string' || !Number.isSafeInteger(object.bytes) || !digest(object.sha256)) fail(500,'recovery_object_reservation_invalid','A reserved recovery object is malformed.')
  const url = `${SUPABASE_URL.replace(/\/$/,'')}/storage/v1/object/authenticated/${BUCKET}/${objectStoragePath(object.object_name)}`
  const response = await fetch(url,{headers:{Authorization:`Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,apikey:SUPABASE_SERVICE_ROLE_KEY},cache:'no-store'})
  if (response.status === 404) fail(409,'recovery_object_not_uploaded',`Encrypted recovery object ${object.object_id} is not available yet. Resume the upload and try verification again.`)
  if (!response.ok || !response.body) fail(503,'recovery_storage_unavailable','The private recovery object could not be checked. No recovery point was acknowledged; retry later.')
  const reader = response.body.getReader()
  const hasher = createHash('sha256')
  let bytes = 0
  try {
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > Number(object.bytes)) { await reader.cancel(); fail(409,'recovery_object_size_mismatch','An uploaded recovery object is larger than its signed manifest.') }
      hasher.update(value)
    }
  } catch (error) {
    if (error instanceof ApiFault) throw error
    fail(503,'recovery_object_verification_incomplete','The receiver could not finish verifying this recovery object. No recoverable point was acknowledged; retry later.')
  }
  if (bytes !== Number(object.bytes) || hasher.digest('hex') !== object.sha256) {
    fail(409,'recovery_object_digest_mismatch','An uploaded recovery object does not match its signed manifest. No recoverable point was acknowledged.')
  }
}

function expectedAck(manifest: JsonRecord, scope: {business_id:string;authority_id:string;authority_epoch:number}, manifestHash: string) {
  const cutoff = manifestCutoff(manifest)
  if (!cutoff) fail(500, 'recovery_manifest_cutoff_invalid', 'The recovery package cutoff could not be verified.')
  return {
    contract_version:1,status:'acknowledged',acknowledgement_id:crypto.randomUUID(),
    business_id:scope.business_id,authority_id:scope.authority_id,authority_epoch:scope.authority_epoch,
    package_id:manifest.package_id,manifest_sha256:manifestHash,
    acknowledged_object_ids:(manifest.objects as JsonRecord[]).map(item=>item.object_id),
    cutoff_id:cutoff.cutoff_id,covered_commit_sequence:cutoff.commit_sequence,covered_wal_flush_lsn:cutoff.wal_flush_lsn,
    recoverable_at:manifest.recoverable_at,chain_integrity_verified:true,coverage_verified:true,
    key_material_included:false,confirmed_at:new Date().toISOString(),
  }
}

async function completeUpload(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  if (!uuid(body.upload_session_id)) fail(400,'recovery_session_invalid','The recovery upload session ID is invalid.')
  const session = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_get_upload_v1',{p_upload_session_id:body.upload_session_id})
  if (session.status === 'verified') {
    const restored = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_list_restore_points_v1',{
      p_business_id:session.business_id,p_authority_id:session.authority_id,p_authority_epoch:session.authority_epoch,
    })
    const existing = Array.isArray(restored.restore_points) ? restored.restore_points.find((item: unknown)=>isRecord(item)&&isRecord(item.receipt)&&item.receipt.package_id===session.package_id) : null
    if (!existing || !isRecord(existing) || !isRecord(existing.receipt)) fail(503,'recovery_receipt_unavailable','The verified recovery receipt could not be read back.')
    return respond({acknowledgement:existing.receipt})
  }
  if (session.status !== 'uploading' || !Array.isArray(session.objects) || !isRecord(session.manifest)) fail(409,'recovery_session_unavailable','This recovery upload session is no longer available.')
  const scope = {business_id:String(session.business_id),authority_id:String(session.authority_id),authority_epoch:Number(session.authority_epoch)}
  const manifest = validateManifest(session.manifest,scope)
  if (sha256Hex(stableJson(manifest)) !== session.manifest_sha256) fail(409,'recovery_manifest_digest_mismatch','The reserved recovery manifest no longer matches its recorded digest.')
  const link = await getOwnerLink(ctx,scope)
  if (!link || link.auth_user_id !== ctx.userId) fail(403,'recovery_owner_link_required','This recovery account is no longer authorized for this Bar.')
  const {data:activeRoot,error:rootError} = await ctx.admin.from('bar_recovery_authority_roots')
    .select('root_id,active,algorithm').eq('root_id',link.root_id).maybeSingle()
  if (rootError) fail(503,'recovery_trust_unavailable','The private recovery trust directory is unavailable. No recovery point was acknowledged.')
  if (!activeRoot || activeRoot.active !== true || activeRoot.algorithm !== 'Ed25519') {
    fail(503,'recovery_trust_not_configured','The Bar authority trust certificate is unavailable or revoked. No recovery point was acknowledged.')
  }
  const publicKey = String(link.authority_public_key_b64 ?? '')
  if (!await verifyEd25519(publicKey,stableJson(manifest),String(session.manifest_signature_b64))) fail(403,'recovery_manifest_signature_invalid','The recovery package signature does not match the verified Bar authority.')
  for (const object of session.objects as JsonRecord[]) await verifyStoredObject(ctx,object)
  const acknowledgement = expectedAck(manifest,scope,String(session.manifest_sha256))
  const permitId = await insertPermit(ctx,'complete_upload',scope.business_id,String(session.package_id),{
    upload_session_id:session.upload_session_id,manifest_sha256:session.manifest_sha256,acknowledgement,
    verified_object_ids:(session.objects as JsonRecord[]).map(item=>item.object_id),
  })
  const saved = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_complete_upload_v1',{p_permit_id:permitId})
  return respond({acknowledgement:saved})
}

async function status(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const result = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_status_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
  })
  const normalized = { ...result }
  for (const field of ['last_recoverable_at','last_acknowledged_at']) {
    const value = normalized[field]
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) normalized[field] = new Date(value).toISOString()
  }
  return respond({status:normalized})
}

async function listRestorePoints(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const signingKey = await trustedOwnerSigningKey(ctx, scope)
  const result = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_list_restore_points_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
  })
  if (!Array.isArray(result.restore_points) || result.restore_points.length > 1000) fail(503,'recovery_restore_points_invalid','The restore-point list is unavailable or exceeds the supported bound.')
  const restorePoints: JsonRecord[] = []
  const packageIds = new Set<string>()
  for (const item of result.restore_points) {
    if (!isRecord(item) || !hasExactKeys(item,['receipt','manifest','manifest_signature_b64'])) fail(503,'recovery_restore_point_invalid','A restore point is missing its signed manifest provenance.')
    const manifest = validateManifest(item.manifest,scope)
    if (!validateAcknowledgement(item.receipt,manifest,scope) || typeof item.manifest_signature_b64 !== 'string'
      || !await verifyEd25519(signingKey.publicKeyB64,stableJson(manifest),item.manifest_signature_b64)) {
      fail(503,'recovery_manifest_signature_invalid','A stored restore point failed its linked Bar signature or receipt check. It was not shown as verified.')
    }
    const packageKey = String(manifest.package_id).toLowerCase()
    if (packageIds.has(packageKey)) fail(503,'recovery_restore_point_duplicate','The receiver returned a duplicate restore point identity.')
    packageIds.add(packageKey)
    restorePoints.push({
      receipt:item.receipt,manifest,manifest_signature_b64:item.manifest_signature_b64,
      authority_public_key_b64:signingKey.publicKeyB64,authority_key_fingerprint:signingKey.fingerprint,
    })
  }
  return respond({restore_points:restorePoints})
}

async function beginDownload(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  if (!uuid(body.package_id)) fail(400,'recovery_package_invalid','Select a verified recovery package to download.')
  const signingKey = await trustedOwnerSigningKey(ctx, scope)
  const point = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_get_restore_point_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,p_package_id:body.package_id,
  })
  if (!Array.isArray(point.objects) || !isRecord(point.receipt) || !isRecord(point.manifest)
    || typeof point.manifest_signature_b64 !== 'string') fail(500,'recovery_point_invalid','The verified recovery point is missing its signed manifest provenance.')
  const manifest = validateManifest(point.manifest,scope)
  if (manifest.package_id !== body.package_id || !validateAcknowledgement(point.receipt,manifest,scope)
    || !await verifyEd25519(signingKey.publicKeyB64,stableJson(manifest),point.manifest_signature_b64)) {
    fail(503,'recovery_manifest_signature_invalid','The selected restore point failed its linked Bar signature or receipt check. No objects were made available.')
  }
  const expectedObjects = new Map((manifest.objects as JsonRecord[]).map(object => [String(object.object_id).toLowerCase(),object]))
  const seenObjects = new Set<string>()
  if (point.objects.length !== expectedObjects.size) fail(503,'recovery_objects_incomplete','The selected recovery point does not contain the exact signed object set.')
  const objects = []
  for (const object of point.objects as JsonRecord[]) {
    if (!isRecord(object) || !hasExactKeys(object,['object_id','object_name','bytes','sha256'])
      || !uuid(object.object_id) || typeof object.object_name !== 'string' || !digest(object.sha256)
      || !Number.isSafeInteger(object.bytes) || Number(object.bytes) < 1 || Number(object.bytes) > MAX_OBJECT_BYTES) {
      fail(500,'recovery_object_reservation_invalid','A recovery download object is malformed.')
    }
    const objectId = object.object_id.toLowerCase()
    const expected = expectedObjects.get(objectId)
    const expectedName = `${scope.business_id}/${manifest.package_id}/${object.object_id}`
    if (!expected || seenObjects.has(objectId) || object.object_name !== expectedName
      || object.bytes !== expected.bytes || object.sha256 !== expected.sha256) {
      fail(503,'recovery_objects_mismatch','A recovery object no longer matches its signed manifest. No objects were made available.')
    }
    seenObjects.add(objectId)
    const {data,error} = await ctx.admin.storage.from(BUCKET).createSignedUrl(object.object_name,300,{download:true})
    if (error || !data?.signedUrl) fail(503,'recovery_download_unavailable','The private recovery object could not be made available. Retry later.')
    objects.push({object_id:object.object_id,bytes:object.bytes,sha256:object.sha256,download_url:data.signedUrl,expires_at:new Date(Date.now()+300_000).toISOString()})
  }
  return respond({download:{receipt:point.receipt,manifest,manifest_signature_b64:point.manifest_signature_b64,
    authority_public_key_b64:signingKey.publicKeyB64,authority_key_fingerprint:signingKey.fingerprint,objects}})
}

async function listOwnedBars(ctx: AuthContext): Promise<Response> {
  const result = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_list_owned_bars_v1',{})
  if (!Array.isArray(result.bars) || result.bars.length > 1000) fail(503,'recovery_owned_bars_invalid','The verified recovery account’s Bar list is unavailable or exceeds the supported bound.')
  const bars: JsonRecord[] = []
  const scopes = new Set<string>()
  for (const value of result.bars) {
    const keys = ['business_id','authority_id','authority_epoch','last_recoverable_at','restore_point_count','authority_public_key_b64','authority_key_fingerprint']
    if (!isRecord(value) || !hasExactKeys(value,keys) || !uuid(value.business_id) || !uuid(value.authority_id)
      || !Number.isSafeInteger(value.authority_epoch) || Number(value.authority_epoch) < 0
      || !(value.last_recoverable_at === null || typeof value.last_recoverable_at === 'string' && Number.isFinite(Date.parse(value.last_recoverable_at)))
      || !Number.isSafeInteger(value.restore_point_count) || Number(value.restore_point_count) < 0
      || typeof value.authority_public_key_b64 !== 'string' || !digest(value.authority_key_fingerprint)) {
      fail(503,'recovery_owned_bar_invalid','A returned recovery Bar identity or verified receipt summary is incomplete.')
    }
    const keyBytes = base64Bytes(value.authority_public_key_b64,32)
    if (sha256Hex(keyBytes) !== value.authority_key_fingerprint
      || (Number(value.restore_point_count) === 0) !== (value.last_recoverable_at === null)) {
      fail(503,'recovery_owned_bar_invalid','A returned recovery Bar key or latest verified point summary is inconsistent.')
    }
    const key = `${value.business_id}:${value.authority_id}:${value.authority_epoch}`
    if (scopes.has(key)) fail(503,'recovery_owned_bar_duplicate','The recovery receiver returned a duplicate Bar authority scope.')
    scopes.add(key)
    bars.push({
      ...value,
      last_recoverable_at: typeof value.last_recoverable_at === 'string'
        ? new Date(value.last_recoverable_at).toISOString()
        : null
    })
  }
  return respond({bars})
}

async function signAuthorityCertificate(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const link = await getOwnerLink(ctx, scope)
  if (!link || link.auth_user_id !== ctx.userId) {
    fail(403,'recovery_owner_link_required','Link the verified owner account to this Bar before requesting a signing certificate.')
  }
  const rawKey = base64Bytes(body.public_key, 32)
  const fingerprint = sha256Hex(rawKey)
  if (body.public_key_fingerprint !== fingerprint) {
    fail(400,'authority_key_invalid','The authority public key does not match its fingerprint.')
  }
  const keyB64 = Deno.env.get('BAR_RECOVERY_ISSUER_KEY_B64') ?? ''
  const issuerId = Deno.env.get('BAR_RECOVERY_ISSUER_ID') ?? ''
  const rootId = Deno.env.get('BAR_RECOVERY_ISSUER_ROOT_ID') ?? ''
  if (!keyB64 || !uuid(issuerId) || !uuid(rootId)) {
    fail(503,'recovery_issuer_unavailable','Automatic certificate signing is not configured. Prepare the request for offline signing instead.')
  }
  const { data: issuer, error } = await ctx.admin.from('bar_recovery_authority_issuers')
    .select('issuer_id,public_key_b64,active').eq('issuer_id',issuerId).eq('root_id',rootId).maybeSingle()
  if (error) fail(503,'recovery_trust_unavailable','The private recovery trust directory is unavailable.')
  if (!issuer || issuer.active !== true) fail(503,'recovery_issuer_unavailable','The recovery issuer is not active.')
  let privateKey: CryptoKey
  try {
    privateKey = await crypto.subtle.importKey('pkcs8',
      Uint8Array.from(atob(keyB64), character => character.charCodeAt(0)),
      { name: 'Ed25519' }, false, ['sign'])
  } catch { fail(503,'recovery_issuer_unavailable','The recovery issuer key is unavailable.') }
  const now = new Date()
  const requestedDays = Number(Deno.env.get('BAR_RECOVERY_ISSUER_VALID_DAYS') ?? 365)
  const validDays = Number.isSafeInteger(requestedDays) && requestedDays >= 1 && requestedDays <= 3650 ? requestedDays : 365
  const unsigned = {
    version: 1,
    certificate_id: crypto.randomUUID(),
    root_id: rootId,
    business_id: scope.business_id,
    authority_id: scope.authority_id,
    authority_epoch: scope.authority_epoch,
    public_key: body.public_key,
    public_key_fingerprint: fingerprint,
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + validDays * 86_400_000).toISOString()
  }
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey,
    new TextEncoder().encode(stableJson(unsigned)))
  return respond({ certificate: { ...unsigned,
    signature: btoa(String.fromCharCode(...new Uint8Array(signature))) } })
}

async function saveRecoveryKey(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const keyMaterial = typeof body.key_material === 'string' ? body.key_material : ''
  if (keyMaterial.length < 16 || keyMaterial.length > 4096) {
    fail(400,'recovery_key_invalid','A valid recovery key is required.')
  }
  const saved = await rpc<JsonRecord>(ctx.userClient,'bar_recovery_save_key_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,
    p_authority_epoch:scope.authority_epoch,p_key_material:keyMaterial,
  })
  return respond({ escrow: saved })
}

async function loadRecoveryKey(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const keyMaterial = await rpc<string|null>(ctx.userClient,'bar_recovery_load_key_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
  })
  if (typeof keyMaterial !== 'string' || keyMaterial.length < 16) {
    fail(404,'recovery_key_unavailable','No escrowed recovery key is available for this Bar. Use the off-computer recovery kit.')
  }
  return respond({ key_material: keyMaterial })
}

async function loadEntitlementGrant(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const grant = await rpc<JsonRecord | null>(ctx.userClient,'bar_recovery_load_entitlement_v1',{
    p_business_id:scope.business_id,p_authority_id:scope.authority_id,p_authority_epoch:scope.authority_epoch,
  })
  if (!isRecord(grant)) {
    fail(404,'entitlement_grant_unavailable','No licence grant has been published for this Bar yet.')
  }
  return respond({ grant })
}

function validateActionBody(body: unknown): JsonRecord {
  if (!isRecord(body) || typeof body.action !== 'string') fail(400,'recovery_action_required','A recovery action is required.')
  const fields: Record<string, string[]> = {
    list_owned_bars:['action'],
    begin_owner_link:['action','business_id','authority_id','authority_epoch','local_owner_staff_id'],
    complete_owner_link:['action','challenge_id','authority_certificate','owner_signature'],
    status:['action','business_id','authority_id','authority_epoch'],
    begin_upload:['action','manifest','manifest_signature','authority_certificate'],
    complete_upload:['action','upload_session_id'],
    list_restore_points:['action','business_id','authority_id','authority_epoch'],
    begin_download:['action','business_id','authority_id','authority_epoch','package_id'],
    sign_authority_certificate:['action','business_id','authority_id','authority_epoch','public_key','public_key_fingerprint'],
    save_recovery_key:['action','business_id','authority_id','authority_epoch','key_material'],
    load_recovery_key:['action','business_id','authority_id','authority_epoch'],
    load_entitlement_grant:['action','business_id','authority_id','authority_epoch'],
    sync_entitlement_grant:['action','business_id','authority_id','authority_epoch','supported_features'],
    sync_entitlement_grant_v2:['action','business_id','authority_id','authority_epoch','supported_features','delivery_id','request_digest','device_id'],
  }
  const expected = fields[body.action]
  if (!expected || !hasExactKeys(body,expected)) fail(400,'recovery_action_invalid','The recovery request has unknown or missing fields.')
  return body
}

async function readRequestJson(req: Request): Promise<unknown> {
  if (!req.body) fail(400,'invalid_json','The recovery request could not be read.')
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  while (true) {
    const {done,value} = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_REQUEST_BYTES) {
      await reader.cancel()
      fail(413,'recovery_request_too_large','The recovery manifest exceeds the receiver limit.')
    }
    chunks.push(value)
  }
  const input = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { input.set(chunk,offset); offset += chunk.byteLength }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input)) }
  catch { fail(400,'invalid_json','The recovery request could not be read.') }
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left)
  const b = new TextEncoder().encode(right)
  if (a.length !== b.length || a.length === 0) return false
  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index]
  return difference === 0
}

function isVendorServiceRequest(req: Request): boolean {
  const bearer = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? ''
  return Boolean(SUPABASE_SERVICE_ROLE_KEY) && constantTimeEqual(bearer, SUPABASE_SERVICE_ROLE_KEY)
}

/**
 * Sign one entitlement grant with the Supabase-held key and publish it for
 * the Bar to fetch (§5/RS15 SQL-linked publication). Commercial terms are
 * resolved and frozen by bar_entitlement_publish_reserve_v1 in ONE locked
 * SQL transaction (per-business advisory lock; version reserved from the
 * shared grants+reservations high-water mark across every issuer); this
 * function signs ONLY the frozen terms — including the frozen issued_at —
 * and bar_entitlement_publish_finalize_v1 inserts once, returning the
 * stored winner. An explicit vendor version keeps exact-version semantics
 * (replay identical content, conflict otherwise). No clock-derived or
 * client-chosen automatic version exists anywhere in this path.
 */
async function signAndPublishGrant(
  admin: SupabaseClient,
  request: {
    businessId: string
    supportedFeatures: string[] | null
    requestedFeatures: string[] | null
    requestedVersion: number | null
    requestedExpiresAt: string | null
    // §2/V02 delivery identity (sync v2 only): binds this exact attempt to
    // one hosted reservation via bar_entitlement_delivery_reserve_v2.
    delivery?: { deliveryId: string; requestDigest: string; deviceId: string; authorityId: string; authorityEpoch: number } | null
  }
): Promise<{ grant: JsonRecord; termsDigest: string | null }> {
  const keyId = Deno.env.get('BAR_ENTITLEMENT_GRANT_KEY_ID') ?? ''
  const keyB64 = Deno.env.get('BAR_ENTITLEMENT_GRANT_KEY_B64') ?? ''
  if (!keyId || keyId.length > 64 || !keyB64) {
    fail(503, 'entitlement_signing_unavailable', 'Licence signing is not configured on this receiver.')
  }
  let signingKey: CryptoKey
  try {
    signingKey = await crypto.subtle.importKey('pkcs8',
      Uint8Array.from(atob(keyB64), character => character.charCodeAt(0)),
      { name: 'Ed25519' }, false, ['sign'])
  } catch { fail(503, 'entitlement_signing_unavailable', 'The licence signing key is unavailable.') }
  const businessId = request.businessId
  // Reserve first: the SQL function resolves every commercial input in one
  // locked snapshot and freezes version/issued_at/terms/signer/revision.
  // An unreadable reservation is unknown state — fail closed.
  const delivery = request.delivery ?? null
  const reservation = await (delivery
    ? rpc<JsonRecord | null>(admin, 'bar_entitlement_delivery_reserve_v2', {
        p_delivery_id: delivery.deliveryId,
        p_request_digest: delivery.requestDigest,
        p_device_id: delivery.deviceId,
        p_business_id: businessId,
        p_authority_id: delivery.authorityId,
        p_authority_epoch: delivery.authorityEpoch,
        p_supported_features: request.supportedFeatures,
        p_key_id: keyId
      })
    : rpc<JsonRecord | null>(admin, 'bar_entitlement_publish_reserve_v1', {
        p_business_id: businessId,
        p_supported_features: request.supportedFeatures,
        p_requested_features: request.requestedFeatures,
        p_requested_version: request.requestedVersion,
        p_requested_expires_at: request.requestedExpiresAt,
        p_key_id: keyId
      })).catch(() => null)
  if (!isRecord(reservation) || typeof reservation.outcome !== 'string') {
    fail(503, 'entitlement_source_unavailable', 'The licence publish reservation is unavailable. No licence was issued.')
  }
  if (reservation.outcome === 'delivery_conflict') {
    fail(409, 'entitlement_delivery_conflict', 'This licence delivery identity is already bound to a different request. No licence was issued; retry to start a new delivery attempt.')
  }
  if (reservation.outcome === 'owner_link_mismatch') {
    fail(409, 'entitlement_delivery_stale', 'The linked Bar authority generation has changed or the owner link was revoked. No licence was issued; start a new delivery attempt.')
  }
  if (reservation.outcome === 'replay') {
    if (!isRecord(reservation.grant_document)) {
      fail(503, 'entitlement_source_unavailable', 'The stored licence could not be read back. No licence was issued.')
    }
    return { grant: reservation.grant_document, termsDigest: typeof reservation.terms_digest === 'string' ? reservation.terms_digest : null }
  }
  if (reservation.outcome === 'unavailable') {
    fail(404, 'entitlement_unavailable', 'No active licence is assigned to this Bar yet.')
  }
  if (reservation.outcome === 'incompatible') {
    const unsupported = Array.isArray(reservation.unsupported_purchased_addons)
      ? reservation.unsupported_purchased_addons.filter((item): item is string => typeof item === 'string')
      : []
    fail(422, 'entitlement_terms_incompatible', `This Bar licence includes add-on(s) this app version cannot issue (${unsupported.join(', ') || 'unknown'}). Update the app or contact support; no licence was issued.`)
  }
  if (reservation.outcome === 'conflict') {
    fail(409, 'entitlement_version_conflict', 'A different grant already exists at this version. Publish the change with a new version.')
  }
  if (reservation.outcome !== 'reserved') {
    fail(503, 'entitlement_source_unavailable', 'The licence terms could not be verified. No licence was issued.')
  }
  const version = Number(reservation.version)
  const features = Array.isArray(reservation.features)
    ? reservation.features.filter((item): item is string => typeof item === 'string')
    : []
  const expiresAt = (reservation.expires_at ?? null) as string | null
  if (!Number.isSafeInteger(version) || version < 1
    || reservation.key_id !== keyId
    || !timestamp(reservation.issued_at)
    || !digest(reservation.terms_digest)
    || (expiresAt !== null && !timestamp(expiresAt))
    || features.length !== (Array.isArray(reservation.features) ? reservation.features.length : -1)) {
    fail(503, 'entitlement_source_unavailable', 'The licence publish reservation returned malformed frozen terms. No licence was issued.')
  }
  const unsigned = {
    version, features, business_id: businessId,
    issued_at: reservation.issued_at, expires_at: expiresAt, key_id: keyId
  }
  // The Bar verifies Ed25519 over the raw SHA-256 digest of canonical JSON.
  const signedDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableJson(unsigned))))
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, signingKey, signedDigest))
  const grant = { ...unsigned, signature: btoa(String.fromCharCode(...signature)) }
  // Finalize: revision-checked insert-once. A concurrent publisher that
  // wins the race keeps its exact signed document; this call returns that
  // stored winner (or conflicts) instead of overwriting it.
  const finalized = await (delivery
    ? rpc<JsonRecord | null>(admin, 'bar_entitlement_delivery_finalize_v2', {
        p_delivery_id: delivery.deliveryId,
        p_request_digest: delivery.requestDigest,
        p_device_id: delivery.deviceId,
        p_authority_id: delivery.authorityId,
        p_authority_epoch: delivery.authorityEpoch,
        p_business_id: businessId, p_version: version,
        p_terms_digest: reservation.terms_digest, p_key_id: keyId, p_grant_document: grant
      })
    : rpc<JsonRecord | null>(admin, 'bar_entitlement_publish_finalize_v1', {
        p_business_id: businessId, p_version: version,
        p_terms_digest: reservation.terms_digest, p_key_id: keyId, p_grant_document: grant
      })).catch(() => null)
  if (!isRecord(finalized)) {
    fail(503, 'entitlement_publish_failed', 'The signed licence could not be saved. Try again.')
  }
  if (finalized.outcome === 'published' || finalized.outcome === 'replayed') {
    if (!isRecord(finalized.grant_document)) {
      fail(503, 'entitlement_publish_failed', 'The signed licence could not be read back after saving. Try again.')
    }
    // Return the COMPLETE signed document: the local verifier can only
    // accept the full grant (signature over contents), never a summary.
    return { grant: finalized.grant_document, termsDigest: typeof reservation.terms_digest === 'string' ? reservation.terms_digest : null }
  }
  if (finalized.outcome === 'delivery_conflict' || finalized.outcome === 'delivery_missing') {
    fail(409, 'entitlement_delivery_conflict', 'This licence delivery identity is already bound to a different request. No licence was issued; retry to start a new delivery attempt.')
  }
  if (finalized.outcome === 'owner_link_mismatch') {
    fail(409, 'entitlement_delivery_stale', 'The linked Bar authority generation has changed or the owner link was revoked. No licence was issued; start a new delivery attempt.')
  }
  if (finalized.outcome === 'conflict') {
    fail(409, 'entitlement_version_conflict', 'A different grant already exists at this version. Publish the change with a new version.')
  }
  if (finalized.outcome === 'revision_stale') {
    fail(503, 'entitlement_source_unavailable', 'The licence terms changed while the licence was being issued. No licence was published; retry the refresh.')
  }
  fail(503, 'entitlement_publish_failed', 'The signed licence could not be saved. Try again.')
}

/**
 * Vendor-only: sign one explicit entitlement grant. The owner-authorized path
 * below derives features from the hosted assignment instead.
 */
async function issueEntitlementGrant(body: JsonRecord): Promise<Response> {
  if (!hasExactKeys(body, ['action', 'business_id', 'version', 'features', 'expires_at'])) {
    fail(400, 'entitlement_request_invalid', 'The licence request has unknown or missing fields.')
  }
  if (!uuid(body.business_id)) fail(400, 'entitlement_request_invalid', 'The licence request needs a valid business ID.')
  const version = Number(body.version)
  if (!Number.isSafeInteger(version) || version < 1) fail(400, 'entitlement_request_invalid', 'The licence version must be a positive whole number.')
  const features = Array.isArray(body.features) ? [...new Set(body.features.filter((item): item is string => typeof item === 'string'))].sort() : []
  // Zero features is a valid base-only paid licence (see syncEntitlementGrant).
  if (!Array.isArray(body.features) || features.length > 200) fail(400, 'entitlement_request_invalid', 'The licence feature list is invalid.')
  const expiresAt = body.expires_at === null ? null : String(body.expires_at)
  if (expiresAt !== null && !timestamp(expiresAt)) fail(400, 'entitlement_request_invalid', 'The licence expiry must be an ISO time or null.')
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  return respond({
    grant: (await signAndPublishGrant(admin, {
      businessId: body.business_id, supportedFeatures: null,
      requestedFeatures: features, requestedVersion: version, requestedExpiresAt: expiresAt
    })).grant
  })
}

/**
 * Owner-authorized sync: the Bar sends the features its contract supports, and
 * the receiver signs only the intersection with the hosted assignment. A Bar
 * cannot grant itself a feature that Command Central did not assign.
 */
async function syncEntitlementGrant(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  const supportedRaw = body.supported_features
  if (!Array.isArray(supportedRaw) || supportedRaw.length === 0 || supportedRaw.length > 500
    || supportedRaw.some((item) => typeof item !== 'string' || item.length > 80)) {
    fail(400, 'entitlement_request_invalid', 'The Bar must send its supported feature list.')
  }
  const supported = new Set(supportedRaw as string[])
  const link = await ctx.admin.from('bar_recovery_owner_links')
    .select('business_id,auth_user_id').eq('business_id', scope.business_id).eq('auth_user_id', ctx.userId).maybeSingle()
  if (link.error) fail(503, 'recovery_trust_unavailable', 'The owner link could not be checked.')
  if (!link.data) fail(403, 'recovery_owner_link_required', 'Link the verified owner account to this Bar before syncing its licence.')
  // §5/RS15: commercial resolution (assignment, product overrides, expiry,
  // lease, catalogue revision, bundles and prerequisite closure) happens in
  // ONE locked SQL reservation — bar_entitlement_publish_reserve_v1 — so the
  // terms are frozen before signing and a retry replays or resumes the same
  // reservation. A missing/invalid effective-features object, an incomplete
  // catalogue or a missing lease refuses there as source_invalid, and a
  // purchased bundle this Bar cannot support refuses as incompatible;
  // neither ever publishes a reduced subset (the old empty-set default at
  // the former line ~954 is gone).
  const { grant } = await signAndPublishGrant(ctx.admin, {
    businessId: scope.business_id,
    supportedFeatures: [...supported],
    requestedFeatures: null,
    requestedVersion: null,
    requestedExpiresAt: null
  })
  return respond({ grant })
}

/**
 * §2/V02 versioned delivery sync: the Bar sends its stable delivery_id,
 * canonical request_digest and authenticated device_id alongside the
 * scope + supported features. The hosted reserve binds that exact
 * identity to one frozen reservation (delivery_conflict on any reuse
 * with changed scope/digest/device); finalize stamps the delivery and
 * echoes identity + terms_digest so the service can re-verify the exact
 * document it asked for before installing. The legacy five-field
 * sync_entitlement_grant contract above is preserved for genuinely
 * legacy clients only.
 */
async function syncEntitlementGrantV2(ctx: AuthContext, body: JsonRecord): Promise<Response> {
  const scope = scopeFields(body)
  if (!uuid(body.delivery_id) || !digest(body.request_digest) || !uuid(body.device_id)) {
    fail(400, 'entitlement_request_invalid', 'The Bar must send its delivery identity, request digest and device binding.')
  }
  const supportedRaw = body.supported_features
  if (!Array.isArray(supportedRaw) || supportedRaw.length === 0 || supportedRaw.length > 500
    || supportedRaw.some((item) => typeof item !== 'string' || item.length > 80)) {
    fail(400, 'entitlement_request_invalid', 'The Bar must send its supported feature list.')
  }
  const supported = new Set(supportedRaw as string[])
  const link = await ctx.admin.from('bar_recovery_owner_links')
    .select('business_id,auth_user_id,authority_id,authority_epoch').eq('business_id', scope.business_id).eq('auth_user_id', ctx.userId).maybeSingle()
  if (link.error) fail(503, 'recovery_trust_unavailable', 'The owner link could not be checked.')
  if (!link.data) fail(403, 'recovery_owner_link_required', 'Link the verified owner account to this Bar before syncing its licence.')
  // §4/V02: bind the submitted scope to the CURRENT linked authority
  // generation, and recompute the canonical request digest from trusted
  // inputs — a caller-asserted tuple alone is not trusted identity.
  if (String(link.data.authority_id).toLowerCase() !== scope.authority_id.toLowerCase()
    || Number(link.data.authority_epoch) !== scope.authority_epoch) {
    fail(409, 'entitlement_delivery_stale', 'The linked Bar authority generation has changed. Start a new licence delivery.')
  }
  const expectedDigest = sha256Hex(stableJson({
    business_id: scope.business_id.toLowerCase(),
    authority_id: scope.authority_id.toLowerCase(),
    authority_epoch: scope.authority_epoch,
    device_id: (body.device_id as string).toLowerCase(),
    supported_features: [...supported].sort(),
    purpose: 'licence_delivery',
    action: 'sync_entitlement_grant',
    contract: 2
  }))
  if (expectedDigest !== (body.request_digest as string).toLowerCase()) {
    fail(400, 'entitlement_request_invalid', 'The licence delivery digest does not match this Bar, authority and device.')
  }
  const delivery = {
    deliveryId: body.delivery_id as string,
    requestDigest: (body.request_digest as string).toLowerCase(),
    deviceId: body.device_id as string,
    authorityId: scope.authority_id,
    authorityEpoch: scope.authority_epoch
  }
  const { grant, termsDigest } = await signAndPublishGrant(ctx.admin, {
    businessId: scope.business_id,
    supportedFeatures: [...supported],
    requestedFeatures: null,
    requestedVersion: null,
    requestedExpiresAt: null,
    delivery
  })
  return respond({
    grant,
    delivery_id: delivery.deliveryId,
    request_digest: delivery.requestDigest,
    terms_digest: termsDigest
  })
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null,{headers:corsHeaders})
  if (req.method !== 'POST') return respond({error:{code:'method_not_allowed',message:'Use POST for Bar recovery actions.'}},405)
  try {
    const raw = await readRequestJson(req)
    // The vendor's service credential (never shipped to a Bar) may only issue
    // signed licence grants. Customers authenticate as users below.
    if (isVendorServiceRequest(req)) {
      if (!isRecord(raw) || raw.action !== 'issue_entitlement_grant') {
        fail(403, 'recovery_action_forbidden', 'The service credential can only issue licence grants.')
      }
      return await issueEntitlementGrant(raw)
    }
    const ctx = await authenticate(req)
    const body = validateActionBody(raw)
    let response: Response
    switch (body.action) {
      case 'begin_owner_link': response = await beginOwnerLink(ctx,body); break
      case 'complete_owner_link': response = await completeOwnerLink(ctx,body); break
      case 'status': response = await status(ctx,body); break
      case 'begin_upload': response = await beginUpload(ctx,body); break
      case 'complete_upload': response = await completeUpload(ctx,body); break
      case 'list_owned_bars': response = await listOwnedBars(ctx); break
      case 'list_restore_points': response = await listRestorePoints(ctx,body); break
      case 'begin_download': response = await beginDownload(ctx,body); break
      case 'sign_authority_certificate': response = await signAuthorityCertificate(ctx,body); break
      case 'save_recovery_key': response = await saveRecoveryKey(ctx,body); break
      case 'load_recovery_key': response = await loadRecoveryKey(ctx,body); break
      case 'load_entitlement_grant': response = await loadEntitlementGrant(ctx,body); break
      case 'sync_entitlement_grant': response = await syncEntitlementGrant(ctx,body); break
      case 'sync_entitlement_grant_v2': response = await syncEntitlementGrantV2(ctx,body); break
      default: fail(400,'recovery_action_invalid','The recovery action is not supported.')
    }
    return response
  } catch (error) {
    if (error instanceof ApiFault) return respond({error:{code:error.code,message:error.message}},error.status)
    console.error('[bar-recovery-v1] request failed:',error instanceof Error ? error.message.slice(0,240) : 'unknown failure')
    return respond({error:{code:'recovery_unavailable',message:'The private recovery request could not be completed. No recovery point was acknowledged.'}},503)
  }
})
