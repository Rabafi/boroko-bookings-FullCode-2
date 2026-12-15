import { createHash, createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { CloudRecoveryAuthoritySignerProvider } from '../admin.js'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CERTIFICATE_KEYS = ['version', 'certificate_id', 'root_id', 'business_id', 'authority_id', 'authority_epoch',
  'public_key', 'public_key_fingerprint', 'issued_at', 'expires_at', 'signature']

type AuthoritySigner = NonNullable<Awaited<ReturnType<CloudRecoveryAuthoritySignerProvider['forScope']>>>
type JsonRecord = Record<string, unknown>

export interface RecoveryAuthoritySignerFiles {
  /** PKCS#8 PEM Ed25519 private key in a protected local file. */
  readonly keyFile: string
  /** Root-issued authority certificate JSON bound to this Bar and epoch. */
  readonly certificateFile: string
  /** Optional pinned issuer-root Ed25519 public key (PEM) for local chain verification. */
  readonly issuerRootPublicKeyFile?: string | null
  readonly now?: () => Date
  readonly logger?: { warn?: (event: Record<string, unknown>) => void }
}

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value))

/** Read a small protected file and reject links, directories and oversized content. */
async function readProtected(file: string, label: string): Promise<Buffer> {
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label} is not a regular file.`)
  if (info.size < 1 || info.size > 64 * 1024) throw new Error(`${label} has an unsupported size.`)
  // POSIX mode is meaningful there; Windows protection is enforced by ACLs.
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) throw new Error(`${label} is readable by other users.`)
  return readFile(file)
}

function rawPublicKey(privateKey: KeyObject): Buffer {
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  // Ed25519 SubjectPublicKeyInfo is a fixed 12-byte header followed by the raw key.
  if (spki.length !== 44) throw new Error('The recovery signer public key has an unsupported encoding.')
  return spki.subarray(12)
}

function validateCertificate(value: unknown, scope: CloudRecoveryScopeV1, publicKey: Buffer, now: Date): JsonRecord {
  if (!isRecord(value) || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...CERTIFICATE_KEYS].sort())
    || value.version !== 1 || !UUID.test(String(value.certificate_id)) || !UUID.test(String(value.root_id))
    || value.business_id !== scope.business_id || value.authority_id !== scope.authority_id
    || value.authority_epoch !== scope.authority_epoch
    || typeof value.public_key !== 'string' || typeof value.signature !== 'string'
    || typeof value.public_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.public_key_fingerprint)
    || !timestamp(value.issued_at) || !timestamp(value.expires_at)) {
    throw new Error('The recovery authority certificate does not match this Bar, authority epoch or signer key.')
  }
  const certificateKey = Buffer.from(value.public_key, 'base64')
  if (certificateKey.length !== 32 || !certificateKey.equals(publicKey)
    || createHash('sha256').update(publicKey).digest('hex') !== value.public_key_fingerprint) {
    throw new Error('The recovery authority certificate key does not match the protected signer.')
  }
  const issued = Date.parse(value.issued_at)
  const expires = Date.parse(value.expires_at)
  if (issued > now.getTime() + 300_000 || expires <= now.getTime() || expires <= issued) {
    throw new Error('The recovery authority certificate is expired or not yet valid.')
  }
  return value
}

async function verifyCertificateRoot(certificate: JsonRecord, rootPublicKeyFile: string): Promise<void> {
  const rootPem = (await readProtected(rootPublicKeyFile, 'Recovery issuer-root public key')).toString('utf8')
  const rootKey = createPublicKey(rootPem)
  if (rootKey.asymmetricKeyType !== 'ed25519') throw new Error('The pinned recovery issuer-root key is not Ed25519.')
  const unsigned = { ...certificate }
  delete unsigned.signature
  const signature = Buffer.from(String(certificate.signature), 'base64')
  if (signature.length !== 64
    || !verifyBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), rootKey, signature)) {
    throw new Error('The recovery authority certificate is not signed by the pinned issuer root.')
  }
}

const signValue = (privateKey: KeyObject, value: unknown): Promise<string> =>
  Promise.resolve(signBytes(null, Buffer.from(canonicalJson(value), 'utf8'), privateKey).toString('base64'))

/**
 * Authority signer for cloud recovery. It only loads a separately provisioned
 * Ed25519 key and root-issued certificate; it never generates, exports or logs
 * key material. Missing or invalid files make `forScope` return null, so the
 * scheduler reports the signer as unavailable instead of claiming protection.
 */
export function createFileAuthoritySignerProvider(options: RecoveryAuthoritySignerFiles): CloudRecoveryAuthoritySignerProvider {
  const now = options.now ?? (() => new Date())
  const warn = (message: string): void => options.logger?.warn?.({ event: 'cloud_recovery.authority_signer_unavailable', message })
  return Object.freeze({
    async forScope(scope: CloudRecoveryScopeV1): Promise<AuthoritySigner | null> {
      try {
        const privateKey = createPrivateKey((await readProtected(options.keyFile, 'Recovery signer key')).toString('utf8'))
        if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The recovery signer key is not Ed25519.')
        const publicKey = rawPublicKey(privateKey)
        const certificate = validateCertificate(
          JSON.parse((await readProtected(options.certificateFile, 'Recovery authority certificate')).toString('utf8')),
          scope, publicKey, now()
        )
        if (options.issuerRootPublicKeyFile) await verifyCertificateRoot(certificate, options.issuerRootPublicKeyFile)
        return Object.freeze({
          certificate,
          signChallenge: (challenge: Parameters<AuthoritySigner['signChallenge']>[0]) => signValue(privateKey, challenge),
          signManifest: (manifest: Parameters<AuthoritySigner['signManifest']>[0]) => signValue(privateKey, manifest)
        })
      } catch (error) {
        warn(error instanceof Error ? error.message.slice(0, 300) : 'The recovery authority signer could not be loaded.')
        return null
      }
    }
  })
}
