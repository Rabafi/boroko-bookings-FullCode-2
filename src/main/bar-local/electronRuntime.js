// @ts-check

import { closeSync, constants as fsConstants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, promises as fsPromises, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, scryptSync, sign as signBytes, timingSafeEqual, verify as verifyBytes } from 'node:crypto'
import { createModernBarLocalAdapter, openIntentJournal } from './index.js'
import { canonicalJson, hashCanonical, payloadHashForEnvelope } from './intents.js'
import { createHttpTransport, createPublicBarRecoveryClient } from './client.js'
import { createEntitlementDeliveryCoordinator } from './entitlementDelivery.js'
// Pure feature list only: entitlementGrants.js imports the service db/pg
// pool, which must never be bundled into the Electron Main process.
import { ENTITLEMENT_FEATURES } from '../../../services/bar-local/dist/operations/entitlementFeatures.js'
import { registerLocalBarModeDetector } from '../barNetworkPolicy.js'
import {
  downloadCloudRecoveryPackage,
  materializeCloudRecoveryPackageForReplacement,
  readDownloadedCloudRecoveryPackage
} from '../../../services/bar-local/dist/operations/cloudRecoveryTransfer.js'
import { AUTHORITY_MODES, BarLocalAdapterError, normalizeFingerprint, requireUuid, validateAuthorityConfig } from './authority.js'
import { decodeJournalRecord, journalProtection } from '../../shared/barLocalJournalProtection.js'
import { openSqliteIntentJournal } from './sqliteIntents.js'
import { ServerSetupOrchestrator } from './serverSetup.js'
import { describeReplacementEscrowSession } from './escrowGuidance.js'
import { importUpdatePackageDirectory } from './updates.js'
import { installStagedDesktopUpdate, readDesktopUpdateState, readDesktopUpdateTrust, stageDesktopUpdatePackage, verifyStagedDesktopUpdate } from './desktopAppUpdate.js'
import { authorizeLocalDesktopRelease, createLocalDesktopReleaseController } from './desktopReleaseTransport.js'
import { buildLicenceEnrollmentRequest, finishLicenceEnrollment, licenceEnrollmentScope, verifyLicenceEnrollment } from './licenceEnrollment.js'
import { TrainingSupervisor } from './training.ts'
import { trainingRelaunchArgs } from './trainingRelaunch.js'
import { readNativeHposMenu, retryNativeHposBarProduct, saveNativeHposBarProduct } from './nativeHposMenu.js'
import { isLocalProfileId, linkLocalBarChooserDraft, readChooserProfiles, readLocalBarChooserEntry, writeLocalBarChooserSummary } from './chooserEntry.js'
import { createControlRecoveryStore } from './controlRecovery.js'
import { createCatalogueImportRecoveryStore } from './catalogueImportRecovery.js'
import { createLocalBarReceiptEmailConfigStore } from './receiptEmailConfig.js'
import { createLocalBarDeviceDiagnostics } from './deviceDiagnostics.js'
import { projectLocalBarServingStatus, resolveLocalBarStaffId } from './sessionStaffIdentity.js'
import { createDailyBriefingStore } from './dailyBriefingStore.js'
import { WorkspaceHost } from '../workspaceHost.js'
import { spawn } from 'node:child_process'
// Default import keeps this module loadable under plain Node unit suites
// (where 'electron' resolves to a binary path string); the APIs below are
// only dereferenced inside functions that run under Electron.
import electron from 'electron'

const { BrowserWindow, nativeImage, screen } = electron
import { validateLocalLogoPngDataUrl } from '@tsa-bonno/bar-contracts'
import { verifyBarReplacement } from '../../shared/barLocalReplacement.js'
import { printEscPosReceipt, setTerminalReservationServiceProvider } from '../hardware/posHardwareAdapter.js'
import { BAR_WORKSPACE_SELECTION_FILE, makeBarWorkspaceSelection, parseBarWorkspaceSelection } from '../../shared/barWorkspaceSelection.js'
import {
  LEGACY_LOCAL_BAR_SETUP_REQUEST_VERSION,
  LOCAL_BAR_SETUP_REQUEST_FILE,
  LOCAL_BAR_SETUP_REQUEST_VERSION,
  LOCAL_BAR_WORKSPACE_DIR,
  isDedicatedLocalBarWorkspaceArgv
} from '../../shared/barLocalWorkspace.js'
import {
  buildWorkspaceLaunchArguments,
  buildWorkspacePrefill,
  dedicatedWorkspacePrefillPath,
  normalizeLocalBarSetupRequest
} from './localBarWorkspace.ts'
import { describeReceiptEmailStatus, sendReceiptEmail } from '../emailNotifications.js'
import {
  CATALOGUE_IMPORT_LIMIT,
  buildCatalogueWorkbook,
  buildProductSaveRequest,
  createCatalogueImportPlan,
  normalizeCatalogueRow,
  parseCatalogueWorkbook
} from './catalogueTransfer.js'

/** @typedef {ReturnType<ReturnType<typeof createModernBarLocalAdapter>['requireClient']>} BarLocalClient */
/** @typedef {import('./intents.js').Payload} BarLocalPayload */
/**
 * BarLocalClient.query validates this envelope's pagination, watermark,
 * availability, and authenticated scope before returning. The query data
 * remains an expected consumer view; the caller below performs its existing
 * business-profile checks rather than treating JSON as validated here.
 * @typedef {{complete: boolean, pagination: {has_more: boolean}, scope: {business_id: string, outlet_id: string, actor_staff_id: string, device_id: string, role: string}, snapshot_watermark: number, unavailable: unknown[], data: unknown}} BarLocalBusinessProfileQueryExpectedView
 */
/** Renderer BarReplacementConnection supplies the replacement endpoint plus these proof fields; IPC values remain unvalidated here and verifyBarReplacement checks the proof inputs. @typedef {Parameters<typeof verifyBarReplacement>[2] & {base_url: string, certificate_fingerprint: string}} BarLocalReconnectServerExpectedRequest */
/** @typedef {import('./authority.js').AuthorityConfig} AuthorityConfig */
/** @typedef {import('./authority.js').NormalizedAuthorityConfig} NormalizedAuthorityConfig */
/** A bar_local result from validateAuthorityConfig has these required values. The view records that validator's existing contract; it adds no runtime validation. @typedef {NormalizedAuthorityConfig & {authority_mode: 'bar_local', authority_id: string, authority_epoch: number, business_id: string, active_outlet_id: string, outlet_ids: readonly [string, ...string[]], local_service: NonNullable<NormalizedAuthorityConfig['local_service']>}} ValidatedBarLocalAuthorityExpectedView */
/** @typedef {{version:1,candidate_id:string,business_id:string,authority_id:string,authority_epoch:number,device_id:string,outlet_id:string,package_id:string,journal_last_sequence:number,journal_row_count:number,journal_sha256:string,bundle_sha256:string,created_at:string,device_hold?:unknown}} BarLocalRecoveryExportHoldExpectedView */
/** @typedef {{device_id: string, device_token: string, label?: unknown, journal_private_key?:string, journal_public_key?:string, journal_key_fingerprint?:string, recovery_export_hold?:BarLocalRecoveryExportHoldExpectedView}} BarLocalDeviceCredentialReadExpectedView */
/** Constructor initialization and every workspace switch call #applyUserDataPath before these consumers run. This view records that internal state invariant; it does not validate external data. */
/** @typedef {{userDataPath:string,root:string,configPath:string,credentialPath:string,provisioningPath:string,journalPath:string,legacyJournalPath:string,dedicatedLocalWorkspace:boolean,controlRecoveryStore:ReturnType<typeof createControlRecoveryStore>}} InitializedBarLocalProfileStateReadView */
/** @typedef {Record<string, unknown> & {authority_mode: 'cloud'|'bar_local', product: string}} BarLocalAuthorityPersistExpectedData */
/**
 * These records are written only by this module into the protected provisioning
 * file. The read path keeps its existing shallow corruption check; this view
 * describes the locally produced encrypted record and does not validate JSON.
 * @typedef {{kind:'owner',request:{base_url:string,certificate_fingerprint?:string|undefined,setup_secret:string,business_name?:string,outlet_name?:string,owner_name?:string,pin?:string,device_platform?:string,business_profile?:Record<string,string>,provisioning_id:string,device_token:string,journal_public_key?:string,journal_private_key?:string,journal_key_fingerprint?:string}}|{kind:'pairing',request:{base_url:string,certificate_fingerprint?:string|undefined,pairing_code:string,device_name:string,provisioning_id:string,device_token:string,journal_public_key?:string,journal_private_key?:string,journal_key_fingerprint?:string}}} PendingProvisioning
 */

const CONFIG_NAME = 'authority.bin'

/** Parse PostgreSQL `%X/%X` LSN as an unsigned 64-bit numeric value. @param {unknown} value @returns {bigint|null} */
function parsePostgresLsn(value) {
  if (typeof value !== 'string') return null
  const match = value.trim().match(/^([0-9A-Fa-f]+)\/([0-9A-Fa-f]+)$/)
  if (!match) return null
  try {
    return (BigInt(`0x${match[1]}`) << 32n) + BigInt(`0x${match[2]}`)
  } catch {
    return null
  }
}

const OWNER_RECOVERY_ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/**
 * Encode the sanitized error code + correlation (support code) into the
 * message so it survives Electron IPC, which serializes only Error.message
 * to the renderer. The structured fields stay intact for main-process callers.
 * @param {unknown} error
 * @returns {unknown}
 */
function supportCodedError(error) {
  if (error instanceof BarLocalAdapterError) {
    const support = typeof error.correlationId === 'string' && error.correlationId
      ? ` [support ${error.correlationId}]`
      : ''
    const prefix = `${error.code}${support}: `
    if (error.message.startsWith(prefix)) return error
    return new BarLocalAdapterError(error.code, `${prefix}${error.message}`, {
      status: error.status, correlationId: error.correlationId, details: error.details,
      retrySameOperation: error.retrySameOperation, requiresManager: error.requiresManager,
    })
  }
  return error
}

/** @param {unknown} error */
function isDefinitelyUnavailableRecoveryTransport(error) {
  if (!error || typeof error !== 'object' || error.code !== 'SERVICE_UNAVAILABLE') return false
  const cause = error.cause
  const code = cause && typeof cause === 'object' && typeof cause.code === 'string' ? cause.code : ''
  return ['CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ERR_SOCKET_BAD_PORT'].includes(code)
}

/**
 * Unlock only the existing protected RecoveryKeyBundle contract. The secret
 * bytes returned here are short-lived and must be cleared by the caller.
 * @param {unknown} input
 * @param {string} passphrase
 * @returns {{backupKey: Buffer, backupKeyKdf: 'raw'|'scrypt', walKey: Buffer}}
 */
function unlockOwnerRecoveryKeys(input, passphrase) {
  const bundle = input && typeof input === 'object' && !Array.isArray(input) ? /** @type {Record<string,unknown>} */ (input) : null
  if (!bundle || bundle.version !== 1 || bundle.algorithm !== 'scrypt-aes-256-gcm'
    || typeof bundle.salt !== 'string' || !/^[a-f0-9]{32}$/.test(bundle.salt)
    || typeof bundle.nonce !== 'string' || !/^[a-f0-9]{24}$/.test(bundle.nonce)
    || typeof bundle.tag !== 'string' || !/^[a-f0-9]{32}$/.test(bundle.tag)
    || typeof bundle.ciphertext !== 'string' || bundle.ciphertext.length > 8192
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(bundle.ciphertext)
    || typeof passphrase !== 'string' || passphrase.length < 1 || passphrase.length > 4096) {
    throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose a valid owner recovery-key bundle and enter its passphrase.')
  }
  let derived
  let plaintext
  try {
    derived = scryptSync(passphrase, Buffer.from(bundle.salt, 'hex'), 32)
    const decipher = createDecipheriv('aes-256-gcm', derived, Buffer.from(bundle.nonce, 'hex'))
    decipher.setAuthTag(Buffer.from(bundle.tag, 'hex'))
    plaintext = Buffer.concat([decipher.update(Buffer.from(bundle.ciphertext, 'base64')), decipher.final()])
    const decoded = JSON.parse(plaintext.toString('utf8'))
    const validLegacy = decoded?.version === 1 && /^[a-f0-9]{64}$/.test(String(decoded?.backup_key || ''))
    const backupKdf = decoded?.version === 2 ? decoded.backup_key_kdf : 'raw'
    const backupHex = decoded?.backup_key
    const validBackup = typeof backupHex === 'string' && /^[a-f0-9]{64}$/.test(backupHex)
      && (backupKdf === 'scrypt' || (backupKdf === 'raw' && backupHex.length === 64))
    if ((!validLegacy && decoded?.version !== 2) || !validBackup
      || (backupKdf !== 'raw' && backupKdf !== 'scrypt')
      || typeof decoded?.wal_key !== 'string' || !/^[a-f0-9]{64}$/.test(decoded.wal_key)
      || typeof decoded?.created_at !== 'string' || !Number.isFinite(Date.parse(decoded.created_at))) {
      throw new Error('Invalid recovery key material.')
    }
    return {
      backupKey: Buffer.from(backupHex, 'hex'),
      backupKeyKdf: backupKdf,
      walKey: Buffer.from(decoded.wal_key, 'hex')
    }
  } catch (cause) {
    if (cause instanceof BarLocalAdapterError) throw cause
    throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The recovery passphrase is incorrect or the key bundle was altered.')
  } finally {
    derived?.fill(0)
    plaintext?.fill(0)
  }
}

/** @param {unknown} input @param {string} passphrase @returns {Buffer} */
function unlockOwnerRecoveryBackupKey(input, passphrase) {
  const keys = unlockOwnerRecoveryKeys(input, passphrase)
  keys.walKey.fill(0)
  return keys.backupKey
}

/**
 * Turn owner-authorized escrowed key material into the existing RecoveryKeyBundle
 * contract entirely in memory. The generated passphrase never leaves this process.
 * @param {string} materialJson
 * @returns {{passphrase: string, bundle: Record<string, unknown>}}
 */
function synthesizeRecoveryKeyBundle(materialJson) {
  let material = null
  try { material = JSON.parse(materialJson) } catch { material = null }
  if (!material || material.version !== 1
    || typeof material.backup_key !== 'string' || !/^[a-f0-9]{64,8192}$/.test(material.backup_key)
    || !['raw', 'scrypt'].includes(material.backup_key_kdf)
    || typeof material.wal_key !== 'string' || !/^[a-f0-9]{64}$/.test(material.wal_key)
    || (material.backup_key_kdf === 'raw' && material.backup_key.length !== 64)) {
    throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The escrowed recovery key is invalid. Use the off-computer recovery kit.')
  }
  const passphrase = randomBytes(24).toString('hex')
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32), nonce)
  const plaintext = JSON.stringify({
    version: 2,
    backup_key: material.backup_key,
    backup_key_kdf: material.backup_key_kdf,
    wal_key: material.wal_key,
    created_at: typeof material.created_at === 'string' && Number.isFinite(Date.parse(material.created_at))
      ? material.created_at : new Date().toISOString()
  })
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return {
    passphrase,
    bundle: {
      version: 1, algorithm: 'scrypt-aes-256-gcm',
      salt: salt.toString('hex'), nonce: nonce.toString('hex'),
      ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('hex')
    }
  }
}

/** @param {unknown} input @param {Buffer} backupKey @param {{candidateId:string,authority:ValidatedBarLocalAuthorityExpectedView,deviceId:string,outletId:string,keyFingerprint:string,sourceFrames:Array<{sequence:number}> ,journalSha256:string}} expected */
function verifyOfflineTillFreshnessChallenge(input, backupKey, expected) {
  const challenge = input && typeof input === 'object' && !Array.isArray(input) ? /** @type {Record<string, unknown>} */ (input) : null
  const fields = ['format', 'version', 'challenge_id', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch', 'device_id', 'outlet_id', 'journal_key_fingerprint', 'provider_proof_sha256', 'final_primary_lsn', 'nonce', 'issued_at', 'expires_at', 'owner_signature']
  if (!challenge || Object.keys(challenge).sort().join('|') !== fields.slice().sort().join('|')
    || challenge.format !== 'bar-local-replacement-till-watermark-challenge' || challenge.version !== 1
    || typeof challenge.challenge_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challenge.challenge_id)
    || challenge.candidate_id !== expected.candidateId || challenge.business_id !== expected.authority.business_id
    || challenge.authority_id !== expected.authority.authority_id || challenge.authority_epoch !== expected.authority.authority_epoch
    || challenge.device_id !== expected.deviceId || challenge.outlet_id !== expected.outletId
    || challenge.journal_key_fingerprint !== expected.keyFingerprint
    || typeof challenge.provider_proof_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.provider_proof_sha256)
    || typeof challenge.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(challenge.final_primary_lsn)
    || typeof challenge.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.nonce)
    || typeof challenge.issued_at !== 'string' || typeof challenge.expires_at !== 'string'
    || typeof challenge.owner_signature !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.owner_signature)) {
    throw new BarLocalAdapterError('RECOVERY_FRESHNESS_CHALLENGE_INVALID', 'The selected till-freshness challenge is incomplete or belongs to a different Bar, candidate, outlet or till. No package was created.')
  }
  const issuedAt = Date.parse(challenge.issued_at)
  const expiresAt = Date.parse(challenge.expires_at)
  const now = Date.now()
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || issuedAt > now + 60_000
    || now >= expiresAt || expiresAt <= issuedAt || expiresAt - issuedAt > 2 * 60 * 60_000) {
    throw new BarLocalAdapterError('RECOVERY_FRESHNESS_CHALLENGE_EXPIRED', 'The selected till-freshness challenge is expired or outside its valid two-hour window. Request a fresh challenge from the isolated replacement.')
  }
  const { owner_signature: _signature, ...unsignedChallenge } = challenge
  const expectedSignature = createHmac('sha256', backupKey).update(canonicalJson(unsignedChallenge), 'utf8').digest()
  const suppliedSignature = Buffer.from(challenge.owner_signature, 'hex')
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) {
    throw new BarLocalAdapterError('RECOVERY_FRESHNESS_CHALLENGE_INVALID', 'The recovery-key authentication on this till-freshness challenge is invalid. Select the correct challenge and recovery-key bundle.')
  }
  if (expiresAt - issuedAt !== 2 * 60 * 60_000) {
    throw new BarLocalAdapterError('RECOVERY_FRESHNESS_CHALLENGE_INVALID', 'The selected till-freshness challenge has an unexpected validity period. Request a new challenge from the isolated replacement.')
  }
  const lastSequence = expected.sourceFrames.length
  return {
    challenge,
    raw_journal_watermark: {
      last_sequence: lastSequence,
      row_count: expected.sourceFrames.length,
      journal_sha256: expected.journalSha256
    }
  }
}

function newDeviceJournalIdentity() {
  const pair = generateKeyPairSync('ed25519')
  const privateKey = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  const publicKey = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString()
  const fingerprint = createHash('sha256').update(pair.publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  return { privateKey, publicKey, fingerprint }
}

function escapeLocalReceiptHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character])
}

function parseLocalReceiptCents(value) {
  if (value === null || value === undefined || value === '') return null
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(String(value))
  if (!match) return null
  const magnitude = BigInt(match[2]) * 100n + BigInt(String(match[3] || '').padEnd(2, '0') || '0')
  return match[1] === '-' ? -magnitude : magnitude
}

function formatLocalReceiptCents(cents, currency) {
  const magnitude = cents < 0n ? -cents : cents
  return `${cents < 0n ? '−' : ''}${currency} ${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`
}

function localReceiptMoney(value, currency) {
  const cents = parseLocalReceiptCents(value)
  if (cents === null) return 'Amount unavailable'
  return formatLocalReceiptCents(cents, currency)
}

/** @param {string} dataUrl */
function requireDecodedLocalLogo(dataUrl) {
  if (dataUrl === '') return
  try { validateLocalLogoPngDataUrl(dataUrl) }
  catch { throw new BarLocalAdapterError('LOCAL_BUSINESS_PROFILE_UNVERIFIED', 'The saved local logo is invalid. Replace or remove it in Manage > Settings before printing.') }
  const decoded = nativeImage.createFromDataURL(dataUrl)
  const size = decoded.getSize()
  if (decoded.isEmpty() || !size.width || !size.height || size.width > 1024 || size.height > 1024 || size.width * size.height > 1_000_000) {
    throw new BarLocalAdapterError('LOCAL_BUSINESS_PROFILE_UNVERIFIED', 'The saved local logo cannot be decoded safely. Replace or remove it in Manage > Settings before printing.')
  }
}

function buildVerifiedLocalReceiptHtml(receipt, profile, verifiedBusinessName, currency, receiptFooter) {
  const companyName = String(profile.company_name || '').trim()
  const businessName = String(verifiedBusinessName || 'Bar').trim()
  const receiptHeading = companyName || businessName
  const secondaryBusinessName = companyName && businessName !== companyName ? businessName : ''
  const receiptNumber = `${receipt.receipt_series ? `${receipt.receipt_series}-` : ''}${receipt.receipt_number}`
  const address = [profile.address, profile.city, profile.country].filter(Boolean).map(escapeLocalReceiptHtml).join(', ')
  const contact = [profile.phone, profile.email].filter(Boolean).map(escapeLocalReceiptHtml).join(' · ')
  const website = typeof profile.website === 'string' ? profile.website.trim() : ''
  const logo = typeof profile.logo_data_url === 'string' ? profile.logo_data_url : ''
  const footer = typeof receiptFooter === 'string' ? receiptFooter.trim() : ''
  const inclusiveTax = receipt.tax_mode === 'inclusive'
  const taxModeKnown = receipt.tax_mode === 'inclusive' || receipt.tax_mode === 'exclusive'
  const taxLabel = inclusiveTax ? 'Tax included' : taxModeKnown ? 'Tax/VAT' : 'Recorded tax (mode unavailable)'
  const subtotalLabel = inclusiveTax ? 'Subtotal after discount (before included tax)' : 'Subtotal after discount'
  const discountAmount = inclusiveTax ? receipt.gross_discount : receipt.discount
  const lines = receipt.lines.map((line) => {
    const modifiers = Array.isArray(line.modifier_snapshot)
      ? line.modifier_snapshot.map((modifier) => modifier?.option_name || modifier?.name).filter(Boolean).join(' · ')
      : ''
    return `<tr><td><strong>${escapeLocalReceiptHtml(line.name || 'Item')}</strong>${modifiers ? `<small>${escapeLocalReceiptHtml(modifiers)}</small>` : ''}${line.notes ? `<small>${escapeLocalReceiptHtml(line.notes)}</small>` : ''}<small>${localReceiptMoney(line.unit_price, currency)} each</small></td><td>${escapeLocalReceiptHtml(line.quantity ?? '—')}</td><td>${localReceiptMoney(line.line_total, currency)}</td></tr>`
  }).join('')
  const tenders = receipt.tenders.map((tender) => `<div class="row"><span>${escapeLocalReceiptHtml(tender.method || 'Payment')}${tender.reference ? ` · Ref ${escapeLocalReceiptHtml(tender.reference)}` : ''}</span><span>${localReceiptMoney(tender.amount, currency)}</span></div>`).join('')
  const dateText = receipt.created_at ? new Date(receipt.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'Date unavailable'
  const optionalTotal = (label, value, negative = false) => {
    const cents = parseLocalReceiptCents(value)
    if (cents === null || cents === 0n) return ''
    const magnitude = cents < 0n ? -cents : cents
    return `<div class="row muted"><span>${label}</span><span>${negative ? '−' : ''}${formatLocalReceiptCents(magnitude, currency)}</span></div>`
  }
  const grossSubtotal = receipt.gross_subtotal
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>
    @page{margin:3mm}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;color:#111;font:12px/1.35 Arial,sans-serif}.receipt{width:100%;margin:0 auto}.center{text-align:center}.identity{padding:2mm 0 4mm;border-bottom:1px solid #bbb}.identity h1{font-size:17px;margin:0 0 2mm}.identity p{margin:1mm 0;color:#444}.logo{display:block;max-width:52mm;max-height:22mm;object-fit:contain;margin:0 auto 2mm}.meta{display:flex;justify-content:space-between;gap:4mm;padding:3mm 0;border-bottom:1px solid #bbb}.meta div{max-width:50%}.meta strong{display:block;margin-top:1mm}.table{width:100%;border-collapse:collapse;margin-top:3mm}.table th{font-size:9px;color:#555;text-transform:uppercase;border-bottom:1px solid #777}.table th,.table td{padding:2mm 0;vertical-align:top}.table td:first-child{padding-right:2mm}.table td:nth-child(2){text-align:center;white-space:nowrap}.table td:last-child,.table th:last-child{text-align:right;white-space:nowrap}.table small{display:block;color:#555}.totals{border-top:1px dashed #444;margin-top:3mm;padding-top:2mm}.row{display:flex;justify-content:space-between;gap:3mm;padding:1mm 0}.row span:last-child{text-align:right;white-space:nowrap}.muted{color:#555}.grand{border-top:1px solid #111;margin-top:2mm;padding-top:2mm;font-weight:bold;font-size:15px}.tenders{border-top:1px solid #bbb;margin-top:3mm;padding-top:2mm}.footer{border-top:1px solid #bbb;margin-top:4mm;padding-top:3mm;text-align:center;color:#444;white-space:pre-wrap}.brand{font-size:9px;color:#777;text-align:center;margin-top:3mm}
    </style></head><body><main class="receipt"><header class="identity center">${logo ? `<img class="logo" src="${escapeLocalReceiptHtml(logo)}" alt="Business logo">` : ''}<h1>${escapeLocalReceiptHtml(receiptHeading)}</h1>${secondaryBusinessName ? `<p>${escapeLocalReceiptHtml(secondaryBusinessName)}</p>` : ''}${address ? `<p>${address}</p>` : ''}${contact ? `<p>${contact}</p>` : ''}${website ? `<p>${escapeLocalReceiptHtml(website)}</p>` : ''}${profile.vat_number ? `<p>VAT No: ${escapeLocalReceiptHtml(profile.vat_number)}</p>` : ''}</header><section class="meta"><div>Receipt<strong>${escapeLocalReceiptHtml(receiptNumber)}</strong></div><div style="text-align:right">Date<strong>${escapeLocalReceiptHtml(dateText)}</strong></div></section><table class="table"><thead><tr><th style="text-align:left">Item</th><th>Qty</th><th>Amount</th></tr></thead><tbody>${lines}</tbody></table><section class="totals">${optionalTotal('Items before discount', grossSubtotal)}${optionalTotal('Discount', discountAmount, true)}${optionalTotal(subtotalLabel, receipt.subtotal)}${optionalTotal(taxLabel, receipt.tax)}${optionalTotal('Tip', receipt.tip)}<div class="row grand"><span>Total</span><span>${localReceiptMoney(receipt.total, currency)}</span></div></section>${tenders ? `<section class="tenders"><strong>Payments</strong>${tenders}</section>` : ''}${footer ? `<footer class="footer">${escapeLocalReceiptHtml(footer)}</footer>` : ''}<div class="brand">Tsa Bonno HospitalityOS</div></main></body></html>`
}
const CREDENTIAL_NAME = 'device-credential.bin'
const PROVISIONING_NAME = 'provisioning.bin'
const JOURNAL_NAME = 'intents.sqlite'
const CLOUD_JOURNAL_CHECKPOINT_INTERVAL_MS = 60_000
const CLOUD_JOURNAL_CHECKPOINT_REFRESH_INTERVAL_MS = 15 * 60_000
const X25519_PUBLIC_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

/** Persist a complete replacement before publishing its filename. */
/**
 * @param {string} file
 * @param {string | Buffer} data
 */
function writeDurableAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true })
  const staging = `${file}.tmp-${process.pid}-${randomUUID()}`
  let fd
  try {
    fd = openSync(staging, 'wx', 0o600)
    writeFileSync(fd, data)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(staging, file)
    // Directory fsync is supported on POSIX. Windows does not expose a
    // portable directory handle through Node, while the file itself is synced.
    if (process.platform !== 'win32') {
      const dirFd = openSync(dirname(file), 'r')
      try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
    }
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
    try { unlinkSync(staging) } catch {}
    throw error
  }
}

/** Create a new user-selected evidence file without replacing an earlier copy. */
function writeDurableNewFile(file, data) {
  let fd
  let created = false
  try {
    fd = openSync(file, 'wx', 0o600)
    created = true
    writeFileSync(fd, data)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    if (process.platform !== 'win32') {
      const dirFd = openSync(dirname(file), 'r')
      try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
    }
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    if (created) {
      try { unlinkSync(file) } catch {}
    }
    throw error
  }
}

/**
 * Main-process owner for the Bar local client. Authority configuration and
 * credentials are never accepted from renderer state except during the
 * dedicated loopback owner-commissioning call. The renderer cannot switch an
 * existing authority or supply a new endpoint to a transaction.
 */
/**
 * Launch the signed Windows installer while a restrictive Windows file handle
 * prevents another process from replacing or writing the staged executable.
 * The helper re-checks the immutable digest and size under that handle, then
 * creates the installer process before releasing the handle.
 * @param {string} installerPath
 * @param {string[]} args
 * @param {{installerSha256:string,installerBytes:number}} expected
 * @returns {Promise<void|{ok:false,code:string,message:string,uncertain?:boolean,not_launched?:boolean}>}
 */
function launchDesktopInstallerWithLockedDigest(installerPath, args, expected) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, code: 'UPDATE_PLATFORM_UNSUPPORTED', message: 'The signed desktop installer can only be launched through the supported Windows installer path.', not_launched: true })
  }
  const fixedArgs = ['/S', '--updated', '--force-run']
  if (JSON.stringify(args) !== JSON.stringify(fixedArgs)
      || !/^[a-f0-9]{64}$/.test(expected.installerSha256)
      || !Number.isSafeInteger(expected.installerBytes) || expected.installerBytes <= 0) {
    return Promise.resolve({ ok: false, code: 'UPDATE_LAUNCH_INVALID', message: 'The verified desktop installer launch details are invalid. Nothing was started.', not_launched: true })
  }
  const encodedPath = Buffer.from(installerPath, 'utf8').toString('base64')
  const script = [
    '$ErrorActionPreference = "Stop"',
    `$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))`,
    `$expectedHash = '${expected.installerSha256}'`,
    `$expectedBytes = ${expected.installerBytes}`,
    '$stream = $null',
    '$launchAttempted = $false',
    'try {',
    '  $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)',
    '  if ($stream.Length -ne $expectedBytes) { [Console]::Out.WriteLine("NOT_LAUNCHED:SIZE"); exit 20 }',
    '  $sha = [Security.Cryptography.SHA256]::Create()',
    '  try { $actualHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace("-", "").ToLowerInvariant() } finally { $sha.Dispose() }',
    '  if ($actualHash -ne $expectedHash) { [Console]::Out.WriteLine("NOT_LAUNCHED:HASH"); exit 21 }',
    '  $launchAttempted = $true',
    '  $started = Start-Process -FilePath $path -ArgumentList @("/S", "--updated", "--force-run") -PassThru',
    '  if (-not $started) { [Console]::Out.WriteLine("UNCERTAIN"); exit 22 }',
    '  [Console]::Out.WriteLine("LAUNCHED:" + $started.Id)',
    '  exit 0',
    '} catch {',
    '  if ($launchAttempted) { [Console]::Out.WriteLine("UNCERTAIN") } else { [Console]::Out.WriteLine("NOT_LAUNCHED:LOCK_OR_READ") }',
    '  exit 23',
    '} finally { if ($stream) { $stream.Dispose() } }'
  ].join('\n')
  const encodedCommand = Buffer.from(script, 'utf16le').toString('base64')
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand], {
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      })
    } catch (error) {
      resolve({ ok: false, code: 'UPDATE_LAUNCH_FAILED', message: 'Windows could not start the verified installer launcher. Nothing was started. ' + (error instanceof Error ? error.message : ''), not_launched: true })
      return
    }
    let spawned = false
    let settled = false
    let output = ''
    const finish = (value) => { if (!settled) { settled = true; resolve(value) } }
    child.stdout?.on('data', (chunk) => {
      if (output.length < 2048) output += String(chunk).slice(0, 2048 - output.length)
    })
    child.once('spawn', () => { spawned = true })
    child.once('error', (error) => {
      if (!spawned) {
        finish({ ok: false, code: 'UPDATE_LAUNCH_FAILED', message: 'Windows could not start the verified installer launcher. Nothing was started. ' + (error instanceof Error ? error.message : ''), not_launched: true })
        return
      }
      finish({ ok: false, code: 'UPDATE_LAUNCH_UNCERTAIN', message: 'Windows did not return a definite installer launch result. The pending marker was kept; do not retry until the installer state is checked.', uncertain: true })
    })
    child.once('close', (code) => {
      const result = output.trim()
      if (code === 0 && /^LAUNCHED:\d+$/.test(result)) {
        finish()
      } else if (result.startsWith('NOT_LAUNCHED:')) {
        finish({ ok: false, code: 'UPDATE_PACKAGE_CHANGED', message: 'The staged installer changed or could not be protected at launch time. Nothing was started; select and verify the approved package again.', not_launched: true })
      } else {
        finish({ ok: false, code: 'UPDATE_LAUNCH_UNCERTAIN', message: 'Windows did not return a definite installer launch result. The pending marker was kept; do not retry until the installer state is checked.', uncertain: true })
      }
    })
  })
}

export class BarLocalElectronRuntime {
  /**
   * @param {{ userDataPath: string, baseUserDataPath?: string, localWorkspaceUserDataPath?: string, deferCloudStartup?: boolean, storageForPath?: ((path:string) => import('./profileStorage.js').Storage)|undefined, safeStorage: { isEncryptionAvailable(): boolean, encryptString(value: string): Buffer, decryptString(value: Buffer): string }, buildProductId: string, logger?: Console }} options
   */
  constructor(options) {
    this.safeStorage = options.safeStorage
    this.storageForPath = options.storageForPath ?? (() => options.safeStorage)
    this.buildProductId = options.buildProductId
    this.logger = options.logger ?? console
    this.baseUserDataPath = options.baseUserDataPath ?? options.userDataPath
    this.localWorkspaceUserDataPath = options.localWorkspaceUserDataPath
      ?? join(this.baseUserDataPath, LOCAL_BAR_WORKSPACE_DIR)
    this.training = process.argv.includes('--bar-training')
    // The owning window can switch workspaces without restarting the process.
    // When it does, this runtime points at one explicit profile root at a time:
    // the ordinary cloud/chooser root or the isolated local Bar child root.
    // The two roots never share credentials, journals, caches or sessions.
    this.#applyUserDataPath(
      options.userDataPath,
      isDedicatedLocalBarWorkspaceArgv(process.argv) || basename(options.userDataPath) === LOCAL_BAR_WORKSPACE_DIR
    )
    /** @type {ReturnType<typeof createModernBarLocalAdapter> | null} */
    this.adapter = null
    /** @type {typeof AUTHORITY_MODES[keyof typeof AUTHORITY_MODES]} */
    this.committedMode = AUTHORITY_MODES.CLOUD
    /** @type {Awaited<ReturnType<BarLocalClient['login']>> | null} */
    this.session = null
    /** @type {ReturnType<typeof setInterval>|null} */
    this.cloudJournalCheckpointTimer = null
    /** @type {ReturnType<typeof createEntitlementDeliveryCoordinator>|null} */
    this.entitlementDeliveryCoordinator = null
    /** @type {ReturnType<typeof setInterval>|null} */
    this.entitlementDeliveryTimer = null
    /** @type {Promise<void>|null} */
    this.cloudJournalCheckpointInFlight = null
    this.lastReadiness = null
    this.provisioning = false
    // Setup may have committed a new profile. The workspace host switches the
    // live runtime in place; this flag only fences IPC until that switch is done.
    this.restartRequired = false
    /** Synchronous admission fence used while snapshotting an offline recovery export. */
    this.offlineRecoveryExportGate = null
    /** @type {Set<Promise<unknown>>} */
    this.inFlightLocalMutations = new Set()
    this.switchingWorkspace = false
    this.desktopUpdateInProgress = false
    /** @type {{path:string, previous:Buffer|null}|null} */
    this.workspaceSelectionRollback = null
    this.setupOwnerStaffId = null
    this.postSetupNoticePending = false
    this.deferCloudStartup = options.deferCloudStartup === true
    /** @type {TrainingSupervisor|null} */
    this.trainingSupervisor = null
    this.#loadAdapter()
    // §2/RS12 purpose gate: Main non-sync egress (SMTP) asks this runtime
    // whether a local Bar authority is active. The closure reads the live
    // mode, so workspace switches take effect immediately; before this
    // runtime exists the policy module fails closed (unknown).
    registerLocalBarModeDetector(() => this.mode === AUTHORITY_MODES.BAR_LOCAL)
    // A host-managed window starts at the neutral chooser, so the cloud
    // database, replay queue and timers must not start until Restaurant is
    // explicitly selected. A dedicated legacy process keeps its prior rule.
    this.cloudStartupDeferred = this.deferCloudStartup
      ? this.buildProductId === 'hospitality-pos' && this.mode === AUTHORITY_MODES.CLOUD
      : this.buildProductId === 'hospitality-pos'
        && this.mode === AUTHORITY_MODES.CLOUD && this.#selectedWorkspace() !== 'cloud'
  }

  /**
   * Point every profile-owned path at one workspace root. This moves no file,
   * merges no profile and grants no authority; it only selects which protected
   * root subsequent reads and writes may use.
   * @param {string} path
   * @param {boolean} dedicated
   */
  #applyUserDataPath(path, dedicated) {
    this.safeStorage = this.storageForPath(path)
    /** @type {string} */ this.userDataPath = path
    /** @type {string} */ this.root = join(path, 'bar-local')
    /** @type {ReturnType<typeof createControlRecoveryStore>} */ this.controlRecoveryStore = createControlRecoveryStore({ userDataPath: path, safeStorage: this.safeStorage })
    /** @type {string} */ this.configPath = join(this.root, CONFIG_NAME)
    /** @type {string} */ this.credentialPath = join(this.root, CREDENTIAL_NAME)
    /** @type {string} */ this.provisioningPath = join(this.root, PROVISIONING_NAME)
    /** @type {string} */ this.journalPath = join(this.root, JOURNAL_NAME)
    /** @type {string} */ this.legacyJournalPath = join(this.root, 'intents.jsonl')
    /** @type {boolean} */ this.dedicatedLocalWorkspace = dedicated
  }

  #selectedWorkspace() {
    try { return parseBarWorkspaceSelection(readFileSync(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath, BAR_WORKSPACE_SELECTION_FILE), 'utf8')) }
    catch { return null }
  }

  /** @param {string} path @param {'cloud'|'local_bar'} workspace */
  #stageWorkspaceSelection(path, workspace) {
    this.workspaceSelectionRollback = { path, previous: existsSync(path) ? readFileSync(path) : null }
    writeDurableAtomic(path, makeBarWorkspaceSelection(workspace))
    this.switchingWorkspace = true
  }

  /** Restore the prior chooser state if Electron cannot schedule the handoff. */
  cancelWorkspaceSelection() {
    const previous = this.workspaceSelectionRollback
    if (!previous) return false
    if (previous.previous === null) {
      try { unlinkSync(previous.path) } catch (error) {
        if (!error || typeof error !== 'object' || /** @type {{code?:unknown}} */ (error).code !== 'ENOENT') throw error
      }
    } else {
      writeDurableAtomic(previous.path, previous.previous)
    }
    this.workspaceSelectionRollback = null
    this.switchingWorkspace = false
    return true
  }

  /**
   * Switch this live runtime to the isolated local Bar profile in the same
   * window. The previous profile is closed first and no cloud session, cache or
   * queue is copied into the local root. A missing local profile is a valid
   * setup state; a corrupt profile fails closed and restores the previous root.
   *
   * `recovery` deliberately skips loading the protected authority profile. It is
   * used only to open the saved setup/recovery screen when that profile cannot
   * be read; it grants no session, capability or financial authority.
   * @param {{mode?: 'open'|'setup'|'recovery'}} [options]
   */
  enterLocalBarWorkspace(options = {}) {
    if (this.training) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Practice mode cannot open a live local Bar workspace.')
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Wait for the current local setup operation to finish before switching business.')
    const previousRoot = (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath
    const previousDedicated = (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).dedicatedLocalWorkspace
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      const open = this.getOpenIntents()
      if (open.length > 0) throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'Resolve the saved Bar operation before switching business. The original operation is preserved.', { operationId: open[0].operation_id, retrySameOperation: true })
    }
    this.#closeAdapter()
    this.adapter = null
    this.session = null
    this.lastReadiness = null
    this.committedMode = AUTHORITY_MODES.CLOUD
    this.#applyUserDataPath(this.localWorkspaceUserDataPath, true)
    try {
      if (options.mode !== 'recovery') this.#loadAdapter()
    } catch (error) {
      this.#closeAdapter()
      this.adapter = null
      this.session = null
      this.lastReadiness = null
      this.#applyUserDataPath(previousRoot, previousDedicated)
      this.committedMode = AUTHORITY_MODES.CLOUD
      try { this.#loadAdapter() } catch {}
      throw error
    }
    // No cloud database or replay worker is active for this host-managed
    // workspace, so local commissioning remains available until Restaurant is
    // explicitly selected.
    this.cloudStartupDeferred = true
    this.restartRequired = false
    this.switchingWorkspace = false
    this.workspaceSelectionRollback = null
    if (options.mode === 'setup') this.provisioning = false
    return this.status()
  }

  /**
   * Close the local Bar profile and return the same runtime to the neutral
   * chooser/cloud root. The local profile and its journal stay on disk.
   */
  enterChooserWorkspace() {
    if (this.training) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Practice mode cannot change business workspace.')
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Wait for the current local setup operation to finish before leaving this business.')
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      const open = this.getOpenIntents()
      if (open.length > 0) throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'Resolve the saved Bar operation before switching business. The original operation is preserved.', { operationId: open[0].operation_id, retrySameOperation: true })
    }
    this.adapter?.close()
    this.adapter = null
    this.session = null
    this.lastReadiness = null
    this.committedMode = AUTHORITY_MODES.CLOUD
    this.#applyUserDataPath(this.baseUserDataPath, false)
    this.#loadAdapter()
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      this.#closeAdapter()
      this.adapter = null
      this.committedMode = AUTHORITY_MODES.CLOUD
      throw new BarLocalAdapterError('AUTHORITY_MIGRATION_REQUIRED', 'A local Bar profile is stored in the old shared folder. Preserve this computer and contact support before switching business.')
    }
    this.cloudStartupDeferred = true
    this.restartRequired = false
    this.switchingWorkspace = false
    this.workspaceSelectionRollback = null
    return this.status()
  }

  /**
   * Return to the ordinary Restaurant root after the local session was safely
   * ended. Cloud initialization belongs to the workspace host, not this class.
   */
  enterCloudWorkspace() {
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Wait for the current local setup operation to finish before switching business.')
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      throw new BarLocalAdapterError('LOCAL_SESSION_ACTIVE', 'Sign out of the local Bar before opening Restaurant.')
    }
    this.adapter?.close()
    this.adapter = null
    this.session = null
    this.lastReadiness = null
    this.committedMode = AUTHORITY_MODES.CLOUD
    this.#applyUserDataPath(this.baseUserDataPath, false)
    this.#loadAdapter()
    this.cloudStartupDeferred = false
    this.restartRequired = false
    this.switchingWorkspace = false
    this.workspaceSelectionRollback = null
    return this.status()
  }

  async selectLocalBarWorkspace() {
    if (!this.deferCloudStartup) {
      if (this.dedicatedLocalWorkspace || this.mode !== AUTHORITY_MODES.CLOUD || this.provisioning || this.restartRequired) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Select a saved Bar from the ordinary business chooser before signing in.')
      }
      const entry = this.localBarChooserEntry()
      // Parent and child Electron profiles may have distinct OS-storage keys.
      // A parent-side decryption failure proves neither corruption nor readiness.
      // Explicitly switch to the saved child; #readConfig validates its protected
      // authority in that child's own secure-storage context before any login.
      // This selection marker grants no session, financial capability or fallback.
      if (!['ready', 'draft', 'recovery'].includes(entry.status)) {
        throw new BarLocalAdapterError('SETUP_NOT_FOUND', 'No saved local Bar setup was found. No new Bar was created.')
      }
      this.#stageWorkspaceSelection(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, 'workspace-choice.json'), 'local_bar')
      return { restart_required: true, workspace: 'local_bar' }
    }
    if (this.mode !== AUTHORITY_MODES.CLOUD || this.provisioning || this.restartRequired) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Select a saved Bar from the ordinary business chooser before signing in.')
    }
    const entry = this.localBarChooserEntry()
    if (!['ready', 'draft', 'recovery'].includes(entry.status)) {
      throw new BarLocalAdapterError('SETUP_NOT_FOUND', 'No saved local Bar setup was found. No new Bar was created.')
    }
    // Parent-side display metadata cannot establish whether the protected
    // child profile is readable. Always validate the actual child before
    // selecting it; an unreadable profile fails closed and remains saved.
    this.enterLocalBarWorkspace({ mode: 'open' })
    return { switched: true, restart_required: false, workspace: 'local_bar' }
  }

  async selectCloudWorkspace() {
    if (this.provisioning || this.restartRequired || this.switchingWorkspace) {
      throw new BarLocalAdapterError('WORKSPACE_SWITCH_BLOCKED', 'Workspace switching is unavailable while Bar setup or recovery is running.')
    }
    if (this.deferCloudStartup) {
      if (this.mode !== AUTHORITY_MODES.CLOUD) {
        throw new BarLocalAdapterError('LOCAL_SESSION_ACTIVE', 'Return to the business chooser and end the local Bar session before opening Restaurant.')
      }
      this.enterCloudWorkspace()
      return { switched: true, restart_required: false, workspace: 'cloud' }
    }
    if (this.dedicatedLocalWorkspace) {
      if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
        const open = this.getOpenIntents()
        if (open.length > 0) throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'Resolve the saved Bar operation before switching businesses. The original operation is preserved.', { operationId: open[0].operation_id, retrySameOperation: true })
        // Stage the parent chooser marker before ending the authenticated
        // session. If logout is refused (for example, because the journal
        // changed between checks), roll the marker and switch fence back so
        // the operator can recover the saved Bar without restarting.
        this.#stageWorkspaceSelection(join(dirname((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath), BAR_WORKSPACE_SELECTION_FILE), 'cloud')
        try { await this.logout() }
        catch (error) { this.cancelWorkspaceSelection(); throw error }
      } else if (this.mode !== AUTHORITY_MODES.CLOUD) {
        throw new BarLocalAdapterError('WRONG_AUTHORITY', 'This Bar authority cannot be converted into a cloud business.')
      }
      // Return to the parent Restaurant profile. Never write the Restaurant
      // selection into the isolated Bar user-data tree.
      if (this.mode !== AUTHORITY_MODES.BAR_LOCAL) {
        this.#stageWorkspaceSelection(join(dirname((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath), BAR_WORKSPACE_SELECTION_FILE), 'cloud')
      }
      return { restart_required: true, workspace: 'cloud' }
    }
    if (this.mode !== AUTHORITY_MODES.CLOUD) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'This Bar authority cannot be converted into a cloud business.')
    // The regular cloud profile is already open; do not fence it and leave it
    // unusable when a stale renderer repeats the current selection.
    if (!this.cloudStartupDeferred) return { restart_required: false, workspace: 'cloud' }
    this.#stageWorkspaceSelection(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, 'workspace-choice.json'), 'cloud')
    return { restart_required: this.cloudStartupDeferred, workspace: 'cloud' }
  }

  /**
   * Return the single visible window to the neutral business chooser. The local
   * session is ended server-side when reachable, and the isolated local profile
   * stays on disk. The cloud session/cache/queue is not modified: the workspace
   * host only suspends its timers and IPC until Restaurant is selected again.
   */
  async showWorkspaceChooser() {
    if (this.training) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Practice mode cannot change business workspace.')
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Wait for the current local setup operation to finish before leaving this business.')
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      const open = this.getOpenIntents()
      if (open.length > 0) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'Resolve the saved Bar operation before switching business. The original operation is preserved.', { operationId: open[0].operation_id, retrySameOperation: true })
      }
      if (this.session) {
        try { await this.logout() }
        catch (error) {
          // A saved-operation refusal must block departure. A transport failure
          // only means the server did not observe the sign-out; discard the
          // in-memory token and let it expire rather than trapping the operator.
          if (error && typeof error === 'object' && /** @type {{code?: unknown}} */ (error).code === 'LOCAL_INTENT_RECOVERY_REQUIRED') throw error
          this.logger.warn?.('[BarLocal] Local sign-out could not be confirmed before returning to the chooser.', error)
          this.session = null
        }
      }
    }
    this.enterChooserWorkspace()
    return { switched: true, restart_required: false, workspace: 'chooser' }
  }

  /**
   * Prefill the local Bar commissioning form from the cloud-workspace handoff.
   * Only Bar-specific name/contact details and currency are carried over. No
   * other workspace identity, credential or customer data crosses over.
   */
  #readSetupPrefill() {
    try {
      /** @type {Record<string, unknown>} */
      const prefill = JSON.parse(readFileSync(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath, LOCAL_BAR_SETUP_REQUEST_FILE), 'utf8'))
      if (!prefill || !/** @type {unknown[]} */ ([LEGACY_LOCAL_BAR_SETUP_REQUEST_VERSION, LOCAL_BAR_SETUP_REQUEST_VERSION]).includes(prefill.version)) return null
      const businessName = typeof prefill.business_name === 'string' ? prefill.business_name.trim().slice(0, 200) : ''
      const currency = typeof prefill.currency === 'string' && /^[A-Za-z]{2,4}$/.test(prefill.currency.trim())
        ? prefill.currency.trim().toUpperCase()
        : null
      const rawProfile = prefill.business_profile && typeof prefill.business_profile === 'object' && !Array.isArray(prefill.business_profile)
        ? /** @type {Record<string, unknown>} */ (prefill.business_profile)
        : {}
      /** @type {Record<string, string>} */
      const business_profile = {}
      for (const [key, max] of Object.entries({ company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80 })) {
        const value = rawProfile[key]
        if (typeof value === 'string' && value.trim()) business_profile[key] = value.trim().slice(0, max)
      }
      if (!businessName && !currency && !Object.keys(business_profile).length) return null
      return { business_name: businessName || null, currency, business_profile, entry_mode: prefill.entry_mode === 'join' ? 'join' : prefill.entry_mode === 'restore' ? 'restore' : 'commission' }
    } catch { return null }
  }

  /**
   * Credential-free setup completion for the saved Bar in this protected
   * profile. This is routing/display metadata only. A `complete` value never
   * grants authority and never substitutes for the validated adapter scope; it
   * only lets the renderer distinguish a genuine draft from a completed Bar
   * whose protected profile could not be loaded.
   * @returns {'complete'|'draft'|null}
   */
  #readSavedBarCompletion() {
    if (this.training) return null
    try {
      const summary = JSON.parse(readFileSync(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, 'chooser-summary.json'), 'utf8'))
      if (!summary || summary.version !== 1 || !['complete', 'draft'].includes(summary.completion)) return null
      if (typeof summary.label !== 'string' || !summary.label.trim()) return null
      if (typeof summary.updated_at !== 'string' || !Number.isFinite(Date.parse(summary.updated_at))) return null
      return summary.completion
    } catch { return null }
  }

  hasSavedCloudBusiness() {
    try { this.assertNoSavedCloudBusiness(); return false }
    catch { return true }
  }

  // Opening the dedicated local Bar workspace is a commissioning entry point.
  // Practice mode, an already-local window and a committed local authority must
  // not create a second Bar.
  assertCanOpenLocalBarWorkspace() {
    if (this.training) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Practice mode cannot open a live local Bar workspace.')
    }
    if (this.dedicatedLocalWorkspace && this.baseUserDataPath === this.userDataPath) {
      throw new BarLocalAdapterError('WORKSPACE_ALREADY_LOCAL', 'This window is already the dedicated local Bar workspace. Continue setup here.')
    }
    if (this.mode === AUTHORITY_MODES.BAR_LOCAL) {
      throw new BarLocalAdapterError('ALREADY_COMMISSIONED', 'This installation already owns a local Bar. Use its setup, recovery or administration screens instead of creating another.')
    }
  }

  #readConfig() {
    try {
      const encrypted = readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath)
      if (!this.safeStorage.isEncryptionAvailable()) {
        throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the committed local authority profile cannot be opened.')
      }
      const raw = JSON.parse(this.safeStorage.decryptString(encrypted))
      this.setupOwnerStaffId = raw?.setup_owner_staff_id == null ? null : requireUuid(raw.setup_owner_staff_id, 'setup_owner_staff_id')
      if (raw?.post_setup_notice_pending !== undefined && typeof raw.post_setup_notice_pending !== 'boolean') {
        throw new BarLocalAdapterError('AUTHORITY_PROFILE_INVALID', 'The saved Bar sign-in notice state is invalid. Preserve this profile and contact support.')
      }
      this.postSetupNoticePending = raw?.post_setup_notice_pending === true
      if(raw?.authority_mode===AUTHORITY_MODES.BAR_LOCAL&&raw.journal_storage!==undefined){
        if(raw.journal_storage!=='local_sqlite_v1')throw new BarLocalAdapterError('INTENT_JOURNAL_CORRUPT','This authority profile requires an unsupported saved-operation storage version. Preserve this till for recovery.')
        if(!existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).journalPath))throw new BarLocalAdapterError('INTENT_JOURNAL_CORRUPT','The initialized SQLite operation journal is missing. Preserve the authority profile and recover the original SQLite storage; an older JSONL file must not be used as fallback.')
      }
      const config = validateAuthorityConfig(raw)
      if (config.product !== 'hospitality-pos' || this.buildProductId !== 'hospitality-pos') {
        throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Local Bar authority is only supported by the hospitality-pos application.')
      }
      return config
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        if (existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).credentialPath)) {
          // An interrupted first-owner response can leave the credential on disk
          // before the authority profile. Only the matching protected setup may
          // continue; any other orphan remains a repair case.
          const pending = this.#readProvisioning()
          const credential = this.#credentialStore().load()
          if (!pending || pending.kind !== 'owner' || !credential ||
            typeof pending.request.device_token !== 'string' || credential.device_token !== pending.request.device_token ||
            !pending.request.journal_private_key || !pending.request.journal_public_key || !pending.request.journal_key_fingerprint) {
            throw new BarLocalAdapterError('AUTHORITY_PROFILE_MISSING', 'A protected Bar device credential exists without its committed authority profile. Repair or re-pair this till before trading; cloud fallback is disabled.')
          }
        }
        if(existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).legacyJournalPath)&&readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).legacyJournalPath).length>0){
          throw new BarLocalAdapterError('AUTHORITY_PROFILE_MISSING','Saved Bar operations exist without their committed authority profile. Preserve the original journal and repair this till; cloud fallback is disabled.')
        }
        if(existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).journalPath)||existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).journalPath+'.initialized')){
          const probe=this.#openJournal()
          try{if(probe.size>0)throw new BarLocalAdapterError('AUTHORITY_PROFILE_MISSING','Saved Bar operations exist without their committed authority profile. Preserve the original SQLite journal and repair this till; cloud fallback is disabled.')}
          finally{probe.close()}
        }
        const legacyPath = join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, 'authority.json')
        if (!existsSync(legacyPath)) return null
        try {
          const legacy = JSON.parse(readFileSync(legacyPath, 'utf8'))
          if (legacy?.authority_mode === AUTHORITY_MODES.BAR_LOCAL) {
            throw new BarLocalAdapterError('AUTHORITY_PROFILE_UPGRADE_REQUIRED', 'A previous local authority profile is not protected by OS secure storage. Repair or re-pair this till before trading; cloud fallback is disabled.')
          }
          return null
        } catch (legacyError) {
          if (legacyError instanceof BarLocalAdapterError) throw legacyError
          throw new BarLocalAdapterError('AUTHORITY_CONFIG_INVALID', 'A previous authority profile exists but cannot be safely read. Repair is required before continuing.', { cause: legacyError })
        }
      }
      if (error instanceof BarLocalAdapterError && ['SECURE_STORAGE_UNAVAILABLE','INTENT_JOURNAL_CORRUPT'].includes(error.code)) throw error
      throw new BarLocalAdapterError('AUTHORITY_CONFIG_INVALID', 'The saved Bar authority profile is invalid. Repair is required before continuing.', { cause: error })
    }
  }

  #credentialStore() {
    const storage = this.safeStorage
    const file = (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).credentialPath
    return {
      load() {
        try {
          if (!storage.isEncryptionAvailable()) throw new Error('OS secure storage is unavailable.')
          const encrypted = readFileSync(file)
          // Expected-data view of the record written by this protected store;
          // the guard below remains the runtime validation actually performed.
          const parsed = JSON.parse(storage.decryptString(encrypted))
          if (!parsed || typeof parsed !== 'object') {
            throw new Error('Saved device credential is malformed.')
          }
          // The existing guard below is the validation performed here. This
          // view only lets TypeScript read the fields after the object check.
          const record = /** @type {Record<string, unknown>} */ (parsed)
          const deviceId = record.device_id
          const deviceToken = record.device_token
          if (typeof deviceId !== 'string' || typeof deviceToken !== 'string') {
            throw new Error('Saved device credential is malformed.')
          }
          // Return the parsed object itself so absent fields stay absent.
          return /** @type {BarLocalDeviceCredentialReadExpectedView} */ (parsed)
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
          throw new BarLocalAdapterError('DEVICE_CREDENTIAL_UNAVAILABLE', 'The protected Bar device credential cannot be opened. Use the approved repair or re-pair workflow.', { cause: error })
        }
      },
      /** @param {({device_id:string,device_token:string,label?:string|null,journal_private_key?:string,journal_public_key?:string,journal_key_fingerprint?:string,recovery_export_hold?:BarLocalRecoveryExportHoldExpectedView}|null)} value */
      save(value) {
        if (value === null) {
          try {
            unlinkSync(file)
          } catch (error) {
            if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
          }
          return
        }
        if (!storage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; device credentials were not saved.')
        const encrypted = storage.encryptString(JSON.stringify(value))
        writeDurableAtomic(file, encrypted)
      },
      clear() { this.save(null) }
    }
  }

  #readProvisioning() {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is required to resume local setup.')
      /** @type {PendingProvisioning} This is an expected-data view of this module's encrypted record, not validation of parsed JSON. */
      const pending = JSON.parse(this.safeStorage.decryptString(readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).provisioningPath)))
      if (!pending || !['owner', 'pairing'].includes(pending.kind) || !pending.request || typeof pending.request !== 'object') {
        throw new BarLocalAdapterError('PROVISIONING_STATE_CORRUPT', 'The protected setup recovery record is invalid. Preserve this till for recovery.')
      }
      return pending
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  }

  /** @param {PendingProvisioning} pending */
  #saveProvisioning(pending) {
    if (!this.safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is required before local setup can begin.')
    mkdirSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, { recursive: true })
    writeDurableAtomic((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).provisioningPath, this.safeStorage.encryptString(JSON.stringify(pending)))
  }

  #clearProvisioning() {
    try { unlinkSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).provisioningPath) }
    catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error }
  }

  /** @param {AuthorityConfig|NormalizedAuthorityConfig|BarLocalAuthorityPersistExpectedData} config */
  #persistConfig(config) {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the local authority profile was not saved.')
    }
    const protectedConfig=config.authority_mode===AUTHORITY_MODES.BAR_LOCAL?{...config,journal_storage:'local_sqlite_v1',setup_owner_staff_id:this.setupOwnerStaffId,post_setup_notice_pending:this.postSetupNoticePending}:config
    const encrypted = this.safeStorage.encryptString(`${JSON.stringify(protectedConfig, null, 2)}\n`)
    writeDurableAtomic((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath, encrypted)
  }

  #openJournal(){
    return openSqliteIntentJournal({filePath:(/** @type {InitializedBarLocalProfileStateReadView} */ (this)).journalPath,legacyFilePath:(/** @type {InitializedBarLocalProfileStateReadView} */ (this)).legacyJournalPath,protection:journalProtection(this.safeStorage)})
  }

  /** @param {AuthorityConfig} config */
  #createAdapter(config) {
    return createModernBarLocalAdapter({
      authority_config: config,
      journal: config.authority_mode===AUTHORITY_MODES.BAR_LOCAL?this.#openJournal():openIntentJournal(),
      device_store: this.#credentialStore(),
      logger: {
        info: (record) => this.logger.info?.('[BarLocal]', record),
        warn: (record) => this.logger.warn?.('[BarLocal]', record),
        error: (record) => this.logger.error?.('[BarLocal]', record)
      }
    })
  }

  #loadAdapter() {
    const config = this.#readConfig()
    if (config === null) {
      this.committedMode = AUTHORITY_MODES.CLOUD
      this.adapter = null
      return
    }
    this.committedMode = config.authority_mode
    // If the protected profile and device credential were committed but the
    // final staging-file unlink was interrupted, remove only that matching
    // recovery record. A different staged credential is left untouched for
    // explicit recovery; it is never used to replace this authority.
    try {
      const pending = this.#readProvisioning()
      const credential = pending ? this.#credentialStore().load() : null
      if (pending && credential?.device_token === pending.request.device_token) {
        if (pending.request.journal_private_key && pending.request.journal_public_key && pending.request.journal_key_fingerprint
          && (!credential.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint)) {
          this.#credentialStore().save({ ...credential,
            journal_private_key: pending.request.journal_private_key,
            journal_public_key: pending.request.journal_public_key,
            journal_key_fingerprint: pending.request.journal_key_fingerprint })
        }
        this.#clearProvisioning()
      }
    } catch (error) {
      this.logger.warn?.('[BarLocal] Could not reconcile a completed provisioning recovery record.', error)
    }
    const credential = this.#credentialStore().load()
    const hold = credential?.recovery_export_hold
    // reconnectServer verifies promotion before persisting a strictly newer
    // authority epoch. If a crash interrupted only the subsequent credential
    // rewrite, this exact protected identity/scope match completes that clear.
    if (hold && credential && config.authority_mode === AUTHORITY_MODES.BAR_LOCAL
      && config.authority_id === hold.authority_id && config.business_id === hold.business_id
      && config.active_outlet_id === hold.outlet_id && credential.device_id === hold.device_id
      && Number.isSafeInteger(config.authority_epoch) && config.authority_epoch > hold.authority_epoch) {
      const { recovery_export_hold: _clearedHold, ...rejoinedCredential } = credential
      this.#credentialStore().save(rejoinedCredential)
    }
    const adapter=this.#createAdapter(config)
    try{
      // Publish the backend pin before any migrated till can dispatch work.
      if(config.authority_mode===AUTHORITY_MODES.BAR_LOCAL)this.#persistConfig(config)
      this.adapter=adapter
      this.#registerTerminalReservationProvider()
      this.#publishChooserSummary(config)
    }catch(error){adapter.close();throw error}
  }

  /** Publish only the Bar's safe name and completion hint for the parent chooser. */
  /** @param {NormalizedAuthorityConfig} config */
  #publishChooserSummary(config) {
    if (!this.dedicatedLocalWorkspace || this.training) return
    try {
      const setupFile = join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, 'server-setup', 'server-setup.bin')
      let setup = null
      if (existsSync(setupFile) && this.safeStorage.isEncryptionAvailable()) {
        try { setup = JSON.parse(this.safeStorage.decryptString(readFileSync(setupFile))) } catch {}
      }
      const owner = setup?.owner && typeof setup.owner === 'object' && !Array.isArray(setup.owner) ? setup.owner : null
      const rawConfig = JSON.parse(this.safeStorage.decryptString(readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath)))
      const rawName = typeof owner?.business_name === 'string' ? owner.business_name
        : typeof rawConfig?.business_name === 'string' ? rawConfig.business_name : null
      if (typeof rawName !== 'string' || !rawName.trim()) return
      const complete = config.authority_mode === AUTHORITY_MODES.BAR_LOCAL || setup?.phase === 'complete'
      this.publishLocalBarChooserSummary({ label: rawName, completion: complete ? 'complete' : 'draft' })
    } catch (error) {
      this.logger.warn?.('[BarLocal] Could not refresh the credential-free chooser name.', error)
    }
  }

  /** @param {{label:unknown,completion:unknown}} summary */
  publishLocalBarChooserSummary(summary) {
    if (!this.dedicatedLocalWorkspace || this.training) return
    writeLocalBarChooserSummary({ barRoot: (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, label: summary.label, completion: summary.completion })
  }

  get mode() {
    return this.adapter?.authority_mode ?? this.committedMode
  }

  #provisioningRecoveryStatus() {
    if (this.adapter !== null) return null
    try {
      const pending = this.#readProvisioning()
      return pending ? { pending: true, kind: pending.kind, recoverable: true } : null
    } catch (error) {
      return {
        pending: true,
        kind: null,
        recoverable: false,
        error_code: typeof (/** @type {{code?: unknown}|null|undefined} */ (error))?.code === 'string' ? (/** @type {{code: string}|null|undefined} */ (error))?.code : 'PROVISIONING_STATE_CORRUPT'
      }
    }
  }

  status() {
    const displayIdentity = this.#readBarDisplayIdentity()
    return Object.freeze({
      authority_mode: this.mode,
      training: this.training,
      configured: this.adapter !== null,
      workspace_choice_required: this.cloudStartupDeferred,
      workspace_isolation: this.dedicatedLocalWorkspace ? 'dedicated_bar' : 'standard',
      selected_workspace: this.#selectedWorkspace(),
      can_switch_workspace: this.dedicatedLocalWorkspace && this.mode === AUTHORITY_MODES.BAR_LOCAL,
      setup_prefill: this.dedicatedLocalWorkspace ? this.#readSetupPrefill() : null,
      // Display/routing metadata for the saved Bar only. Authority still has to
      // come from the validated adapter scope below.
      saved_bar_completion: this.dedicatedLocalWorkspace ? this.#readSavedBarCompletion() : null,
      // Credential-free display identity so the original sign-in panel can name
      // the saved Bar before a session (and bootstrap) exists. Read through the
      // Bar profile's own protected storage context; never a credential grant.
      business_name: displayIdentity.business_name,
      outlet_name: displayIdentity.outlet_name,
      has_saved_cloud_business: this.hasSavedCloudBusiness(),
      restart_required: this.restartRequired,
      post_setup_notice_pending: this.postSetupNoticePending,
      provisioning_recovery: this.#provisioningRecoveryStatus(),
      setup_owner_staff_id: this.setupOwnerStaffId,
      session_active: this.session !== null,
      session: this.session === null ? null : {
        staff: this.session.staff,
        business_id: this.session.business_id,
        outlet_id: this.session.outlet_id,
        device_id: this.session.device_id,
        authority_epoch: this.session.authority_epoch,
        expires_at: this.session.expires_at
      },
      readiness: this.lastReadiness,
      adapter: this.adapter?.describe() ?? null,
      cloud_status: this.mode === AUTHORITY_MODES.BAR_LOCAL ? 'integration_disabled' : 'cloud'
    })
  }

  /**
   * The protected storage provider that owns the isolated local Bar profile.
   * The parent Chromium context cannot decrypt the Bar's records, so every read
   * of a Bar-owned protected file must use this provider. It grants no
   * authority: it only unlocks the Bar's own already-written records.
   */
  #barProfileStorage() {
    try {
      const storage = this.storageForPath(this.localWorkspaceUserDataPath)
      if (!storage || typeof storage.decryptString !== 'function') return null
      if (!storage.isEncryptionAvailable()) return null
      return storage
    } catch (error) {
      this.logger.warn?.('[BarLocal] The saved Bar profile storage could not be opened.', error)
      return null
    }
  }

  /**
   * Credential-free display identity for the saved Bar. It is display metadata
   * only: it grants no session, capability or fallback, and it never contains a
   * credential, a token or a business record.
   * @returns {{business_name: string|null, outlet_name: string|null}}
   */
  #readBarDisplayIdentity() {
    /** @type {{business_name: string|null, outlet_name: string|null}} */
    const identity = { business_name: null, outlet_name: null }
    if (this.training) return identity
    const storage = this.#barProfileStorage()
    if (!storage) return identity
    const barRoot = join(this.localWorkspaceUserDataPath, 'bar-local')
    /** @param {string} file */
    const readProtectedJson = (file) => {
      try {
        if (!existsSync(file)) return null
        const value = JSON.parse(storage.decryptString(readFileSync(file)))
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null
      } catch { return null }
    }
    const setup = readProtectedJson(join(barRoot, 'server-setup', 'server-setup.bin'))
    const authority = readProtectedJson(join(barRoot, 'authority.bin'))
    const owner = setup?.owner && typeof setup.owner === 'object' && !Array.isArray(setup.owner) ? setup.owner : null
    const businessName = typeof owner?.business_name === 'string' && owner.business_name.trim()
      ? owner.business_name.trim().slice(0, 200)
      : typeof authority?.business_name === 'string' && authority.business_name.trim()
        ? authority.business_name.trim().slice(0, 200)
        : null
    const outletName = typeof owner?.outlet_name === 'string' && owner.outlet_name.trim()
      ? owner.outlet_name.trim().slice(0, 200)
      : typeof authority?.outlet_name === 'string' && authority.outlet_name.trim()
        ? authority.outlet_name.trim().slice(0, 200)
        : null
    identity.business_name = businessName
    identity.outlet_name = outletName
    return identity
  }

  /** Public, read-only view for the shared business chooser. */
  localBarChooserEntry() {
    if (this.training) return { status: 'none', label: null, origin_profile_id: null }
    // The Bar's own records are encrypted in the isolated Bar profile. Reading
    // them with the parent context would silently downgrade a committed Bar to
    // an unnamed "saved setup" entry.
    const barStorage = this.#barProfileStorage()
    if (!barStorage) return readLocalBarChooserEntry({ userDataPath: this.baseUserDataPath, safeStorage: this.safeStorage })
    return readLocalBarChooserEntry({ userDataPath: this.baseUserDataPath, safeStorage: barStorage })
  }

  /** @param {unknown} profileId */
  linkLocalBarChooserDraft(profileId) {
    if (this.training || this.dedicatedLocalWorkspace) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Choose this saved Bar from the shared business chooser.')
    try {
      // The chooser link lives inside the Bar's own protected profile and must
      // be written with the same provider that can read it again.
      const barStorage = this.#barProfileStorage() ?? this.safeStorage
      return linkLocalBarChooserDraft({ userDataPath: this.baseUserDataPath, safeStorage: barStorage, profileId })
    } catch (error) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', error instanceof Error ? error.message : 'That profile could not be linked to the saved Bar.')
    }
  }

  /** Bind the practice client's protected authority to its own verified service. */
  /** @param {string} baseUrl */
  assertTrainingEndpoint(baseUrl) {
    if (!this.training) throw new Error('This is not a practice workspace.')
    const profile = JSON.parse(this.safeStorage.decryptString(readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath)))
    const configured = validateAuthorityConfig(profile)
    // The validator returns `local_service: null` for cloud mode and a service
    // endpoint for bar_local mode. The short-circuit preserves that distinction.
    const localService = /** @type {NonNullable<NormalizedAuthorityConfig['local_service']>} */ (configured.local_service)
    if (configured.authority_mode !== 'bar_local' || localService.base_url !== new URL(baseUrl).origin) throw new Error('The practice profile does not belong to this practice database. Live authority access is blocked.')
  }

  // The cloud profile reader intentionally tolerates malformed files. Setup
  // must not interpret that tolerance as proof that this is a new business.
  // A saved cloud profile requires a separately qualified transition, never
  // commissioning a disconnected local authority on top of it.
  assertNoSavedCloudBusiness() {
    for (const name of ['profiles.json', 'lodge-id.json']) {
      let data
      try { data = JSON.parse(readFileSync(join((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).userDataPath, name), 'utf8')) }
      catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue
        throw new BarLocalAdapterError('CLOUD_PROFILE_UNVERIFIED', 'The saved workspace state cannot be verified. Preserve this computer and contact support before local Bar setup.', { cause: error })
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new BarLocalAdapterError('CLOUD_PROFILE_UNVERIFIED', 'The saved workspace state is invalid. Contact support before local Bar setup.')
      }
      if (name === 'profiles.json') {
        if (!Array.isArray(data.profiles)) throw new BarLocalAdapterError('CLOUD_PROFILE_UNVERIFIED', 'The saved workspace list is invalid. Contact support before local Bar setup.')
        if (data.profiles.length || data.active_lodge_id) throw new BarLocalAdapterError('CLOUD_TRANSITION_REQUIRED', 'A saved workspace is already on this computer. Local Bar setup cannot safely use it yet; use a separate, unused computer or contact support.')
      } else if (data.lodge_id) {
        throw new BarLocalAdapterError('CLOUD_TRANSITION_REQUIRED', 'A saved workspace is already on this computer. Local Bar setup cannot safely use it yet; use a separate, unused computer or contact support.')
      }
    }
  }

  // A process that has already opened the cloud workspace has started the
  // cloud database, replay queue and timers. Local commissioning in that same
  // process would leave two authorities alive at once, so it is refused even
  // when called directly over IPC rather than through the visible UI.
  #assertCloudWorkspaceAvailable() {
    if (!this.cloudStartupDeferred) {
      throw new BarLocalAdapterError(
        'CLOUD_WORKSPACE_ACTIVE',
        'This workspace has already started. Open Bar setup from the application chooser on a fresh launch; a local Bar cannot start inside another workspace.'
      )
    }
  }

  /** @param {{base_url:string,certificate_fingerprint?:string|undefined,setup_secret:string,business_name?:string,outlet_name?:string,owner_name?:string,owner_email?:string,owner_password?:string,pin?:string,currency?:string,timezone?:string,device_name?:string,device_platform?:string,business_profile?:Record<string,string>}} request */
  async setupOwner({ base_url, certificate_fingerprint, setup_secret, ...request }) {
    if (this.buildProductId !== 'hospitality-pos') throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Owner setup is only available in Restaurant & Bar POS.')
    if (this.adapter !== null || existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath)) throw new BarLocalAdapterError('SETUP_ALREADY_COMMISSIONED', 'This installation already has a committed authority profile.')
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Another local authority provisioning operation is already running.')
    this.assertNoSavedCloudBusiness()
    this.#assertCloudWorkspaceAvailable()
    if (!this.safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is required before commissioning this till.')
    let pending = this.#readProvisioning()
    if (pending && pending.kind !== 'owner') throw new BarLocalAdapterError('PROVISIONING_IN_PROGRESS', 'A saved pairing must be resumed before owner setup can begin.')
    // The setup response saves the device credential before the authority file.
    // A crash between those writes may resume only the exact protected owner attempt.
    const savedCredential = this.#credentialStore().load()
    if (savedCredential && (!pending || pending.kind !== 'owner' ||
      typeof pending.request.device_token !== 'string' ||
      savedCredential.device_token !== pending.request.device_token)) {
      throw new BarLocalAdapterError('PROVISIONING_RECOVERY_REQUIRED', 'A protected device credential exists without a matching owner setup attempt. Preserve this till and use the approved repair path.')
    }
    if (pending) {
      const savedOwnerAttempt = pending
      if (!savedOwnerAttempt.request.journal_private_key || !savedOwnerAttempt.request.journal_public_key || !savedOwnerAttempt.request.journal_key_fingerprint) {
        throw new BarLocalAdapterError('PROVISIONING_RECOVERY_REQUIRED', 'This saved owner setup predates signed till journals. Preserve its setup record and contact the approved repair path; do not start a second Bar or consume another setup attempt.')
      }
      // A retried commissioning request must retain the original PIN. Do not
      // silently accept a different PIN entered in the owner setup wizard.
      if (typeof request.pin === 'string' && request.pin !== savedOwnerAttempt.request.pin) {
        throw new BarLocalAdapterError('OWNER_SETUP_PIN_MISMATCH', 'Enter the original owner PIN used for this saved setup. If it is unavailable, preserve the setup and use authorized recovery.')
      }
      const ownerPassword = request.owner_password
      base_url = savedOwnerAttempt.request.base_url
      certificate_fingerprint = savedOwnerAttempt.request.certificate_fingerprint
      request = { ...savedOwnerAttempt.request, ...(typeof ownerPassword === 'string' ? { owner_password: ownerPassword } : {}) }
      setup_secret = savedOwnerAttempt.request.setup_secret
    } else {
      const tokenBytes = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
      const journalIdentity = newDeviceJournalIdentity()
      const { owner_password: _transientPassword, ...protectedRequest } = request
      const newOwnerAttempt = /** @type {Extract<PendingProvisioning, {kind:'owner'}>} */ ({ kind: 'owner', request: { ...protectedRequest, base_url, certificate_fingerprint, setup_secret, provisioning_id: randomUUID(), device_token: `bld_${tokenBytes}`, journal_private_key: journalIdentity.privateKey, journal_public_key: journalIdentity.publicKey, journal_key_fingerprint: journalIdentity.fingerprint } })
      pending = newOwnerAttempt
      this.#saveProvisioning(newOwnerAttempt)
    }
    // The preceding branch either retains the saved owner attempt or creates one.
    const ownerAttempt = /** @type {Extract<PendingProvisioning, {kind:'owner'}>} */ (pending)
    const transport = createHttpTransport({ base_url, certificate_fingerprint, request_timeout_ms: 15000, connect_timeout_ms: 5000 })
    this.provisioning = true
    let bootstrap
    try {
      bootstrap = createModernBarLocalAdapter({
        authority: { authority_mode: 'cloud', product: 'hospitality-pos' },
        transport,
        device_store: this.#credentialStore(),
        journal: this.#openJournal(),
        logger: null
      })
      if (typeof request.owner_password !== 'string') throw new BarLocalAdapterError('OWNER_PASSWORD_REQUIRED', 'Enter the owner password again to safely resume this setup attempt.')
      const { base_url: _baseUrl, certificate_fingerprint: _serverPin, setup_secret: stagedSetupSecret,
        journal_private_key: _journalPrivateKey, journal_key_fingerprint: _journalKeyFingerprint, ...stagedPayload } = ownerAttempt.request
      const result = await bootstrap.requireClient().setupOwner({ setup_secret: stagedSetupSecret, ...stagedPayload, owner_password: request.owner_password })
      /** @type {BarLocalAuthorityPersistExpectedData} */
      const authority = {
        authority_mode: 'bar_local',
        product: 'hospitality-pos',
        business_id: result.business_id,
        outlet_ids: [result.outlet_id],
        active_outlet_id: result.outlet_id,
        authority_id: result.authority_id,
        authority_epoch: result.authority_epoch,
        commissioning_id: result.commissioning_id ?? null,
        contract_version: 1,
        base_url,
        certificate_fingerprint
      }
      const validated = validateAuthorityConfig(authority)
      this.setupOwnerStaffId = result.owner_staff_id == null ? null : requireUuid(result.owner_staff_id, 'owner_staff_id')
      this.postSetupNoticePending = true
      mkdirSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, { recursive: true })
      this.#persistConfig(authority)
      this.#credentialStore().save({
        device_id: result.device_id,
        device_token: ownerAttempt.request.device_token,
        journal_private_key: ownerAttempt.request.journal_private_key,
        journal_public_key: ownerAttempt.request.journal_public_key,
        journal_key_fingerprint: ownerAttempt.request.journal_key_fingerprint
      })
      this.#clearProvisioning()
      this.restartRequired = true
      bootstrap.close()
      this.#loadAdapter()
      this.lastReadiness = null
      return { ...result, device_token: undefined, authority_mode: validated.authority_mode }
    } catch (error) {
      bootstrap?.close()
      throw error
    } finally {
      this.provisioning = false
    }
  }

  consumePostSetupNotice() {
    if (!this.postSetupNoticePending) return { consumed: false }
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the Bar sign-in notice was not changed.')
    }
    const raw = JSON.parse(this.safeStorage.decryptString(readFileSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath)))
    if (raw?.post_setup_notice_pending !== true) {
      this.postSetupNoticePending = false
      return { consumed: false }
    }
    raw.post_setup_notice_pending = false
    writeDurableAtomic((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath, this.safeStorage.encryptString(`${JSON.stringify(raw, null, 2)}\n`))
    this.postSetupNoticePending = false
    return { consumed: true }
  }

  /** @param {{base_url:string,certificate_fingerprint?:string,pairing_code:string,device_name:string}} request */
  async pairDevice({ base_url, certificate_fingerprint, pairing_code, device_name }) {
    if (this.buildProductId !== 'hospitality-pos') throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Local device pairing is only supported by Restaurant & Bar POS.')
    if (this.adapter !== null || existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).configPath) || existsSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).credentialPath)) throw new BarLocalAdapterError('SETUP_ALREADY_COMMISSIONED', 'This till already has a committed authority profile.')
    if (this.provisioning) throw new BarLocalAdapterError('SETUP_IN_PROGRESS', 'Another local authority provisioning operation is already running.')
    this.assertNoSavedCloudBusiness()
    this.#assertCloudWorkspaceAvailable()
    if (!this.safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is required before pairing this till.')
    let pending = this.#readProvisioning()
    if (pending && pending.kind !== 'pairing') throw new BarLocalAdapterError('PROVISIONING_IN_PROGRESS', 'A saved owner setup must be resumed before pairing another device.')
    if (pending) {
      if (!pending.request.journal_private_key || !pending.request.journal_public_key || !pending.request.journal_key_fingerprint) {
        throw new BarLocalAdapterError('PROVISIONING_RECOVERY_REQUIRED', 'This saved pairing predates signed till journals. Preserve its setup record and contact the approved repair path; do not consume a new pairing code.')
      }
      ;({ base_url, certificate_fingerprint, pairing_code, device_name } = pending.request)
    }
    else {
      const tokenBytes = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '')
      const journalIdentity = newDeviceJournalIdentity()
      const staged = /** @type {PendingProvisioning} */ ({ kind: 'pairing', request: {
        base_url, certificate_fingerprint, pairing_code, device_name,
        provisioning_id: randomUUID(), device_token: `bld_${tokenBytes}`,
        journal_private_key: journalIdentity.privateKey, journal_public_key: journalIdentity.publicKey,
        journal_key_fingerprint: journalIdentity.fingerprint
      } })
      pending = staged
      this.#saveProvisioning(staged)
    }
    if (typeof pairing_code !== 'string' || !/^\d{6,12}$/.test(pairing_code)) throw new BarLocalAdapterError('VALIDATION_FAILED', 'The pairing code must contain 6–12 digits.')
    if (typeof device_name !== 'string' || device_name.trim().length < 1 || device_name.trim().length > 120) throw new BarLocalAdapterError('VALIDATION_FAILED', 'The device name must contain 1–120 characters.')
    const transport = createHttpTransport({
      base_url,
      certificate_fingerprint,
      request_timeout_ms: 15000,
      connect_timeout_ms: 5000
    })
    this.provisioning = true
    try {
      // Validate and durably initialise the journal before consuming the
      // single-use pairing code. A corrupt/full journal must stop at setup.
      const journalProbe = this.#openJournal()
      journalProbe.close()
      const response = await transport.post('/v1/pairing/complete', {
        pairing_code,
        name: device_name.trim(),
        platform: 'modern',
        provisioning_id: pending.request.provisioning_id,
        device_token: pending.request.device_token,
        journal_public_key: pending.request.journal_public_key,
        certificate_fingerprint: transport.fingerprint
      }, { correlationId: randomUUID() })
      const result = response.body
      const resultFields = result && typeof result === 'object'
        ? /** @type {Record<string, unknown>} */ (result)
        : null
      // The non-2xx server response uses string code/message fields; this is
      // an expected-data view only. The body remains unvalidated at runtime.
      const errorFields = resultFields
        ? /** @type {Record<string, unknown> & {code?: string, message?: string}} */ (resultFields)
        : null
      const error = errorFields
        ? new BarLocalAdapterError(errorFields.code || 'PAIRING_FAILED', errorFields.message || 'The local Bar authority refused device pairing.', { status: response.status })
        : null
      if (response.status < 200 || response.status >= 300) {
        throw error || new BarLocalAdapterError('PAIRING_FAILED', 'The local Bar authority refused device pairing.', { status: response.status })
      }
      if (!result || !resultFields || resultFields.ok !== true || resultFields.outcome !== 'device_paired') {
        throw new BarLocalAdapterError('PAIRING_RESPONSE_INVALID', 'The local Bar authority returned an invalid pairing response.')
      }
      if (transport.fingerprint && resultFields.server_certificate_fingerprint) {
        if (normalizeFingerprint(resultFields.server_certificate_fingerprint) !== transport.fingerprint) {
          throw new BarLocalAdapterError('TLS_FINGERPRINT_MISMATCH', 'The pairing response certificate does not match the entered fingerprint.')
        }
      }
      /** @type {BarLocalAuthorityPersistExpectedData} */
      const authority = {
        authority_mode: 'bar_local',
        product: 'hospitality-pos',
        business_id: resultFields.business_id,
        outlet_ids: [resultFields.outlet_id],
        active_outlet_id: resultFields.outlet_id,
        authority_id: resultFields.authority_id,
        authority_epoch: resultFields.authority_epoch,
        contract_version: 1,
        local_service: { base_url, certificate_fingerprint: transport.fingerprint }
      }
      const validated = validateAuthorityConfig(authority)
      if (typeof resultFields.device_id !== 'string') {
        throw new BarLocalAdapterError('PAIRING_RESPONSE_INVALID', 'The pairing response did not include a valid device credential.')
      }
      mkdirSync((/** @type {InitializedBarLocalProfileStateReadView} */ (this)).root, { recursive: true })
      this.#credentialStore().save({
        device_id: resultFields.device_id,
        device_token: pending.request.device_token,
        journal_private_key: pending.request.journal_private_key,
        journal_public_key: pending.request.journal_public_key,
        journal_key_fingerprint: pending.request.journal_key_fingerprint
      })
      try {
        this.#persistConfig(authority)
      } catch (error) {
        this.#credentialStore().clear()
        throw error
      }
      this.#clearProvisioning()
      this.restartRequired = true
      this.#loadAdapter()
      this.lastReadiness = null
      return { authority_mode: validated.authority_mode, authority_id: validated.authority_id, authority_epoch: validated.authority_epoch, business_id: validated.business_id, outlet_id: validated.active_outlet_id, device_id: resultFields.device_id }
    } finally {
      transport.close()
      this.provisioning = false
    }
  }

  /** @param {{owner_password?: string,pin?:string}} [request] */
  async resumeProvisioning(request = {}) {
    const pending = this.#readProvisioning()
    if (!pending) {
      throw new BarLocalAdapterError('PROVISIONING_NOT_FOUND', 'There is no saved local setup or pairing attempt to resume.')
    }
    // Both methods reload the protected pending request and replace these
    // values before using them. Keep the original empty runtime arguments.
    if (pending.kind === 'owner') return this.setupOwner(/** @type {Parameters<BarLocalElectronRuntime['setupOwner']>[0]} */ ({ owner_password: request.owner_password, pin: request.pin }))
    if (pending.kind === 'pairing') return this.pairDevice(/** @type {Parameters<BarLocalElectronRuntime['pairDevice']>[0]} */ ({}))
    throw new BarLocalAdapterError('PROVISIONING_STATE_CORRUPT', 'The saved local setup type is invalid. Preserve this till for recovery.')
  }

  #requireClient() {
    if (!this.adapter) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'This installation has no local Bar authority profile.')
    return this.adapter.requireClient()
  }

  /** @param {Parameters<BarLocalClient['login']>[0]} request */
  async login(request) {
    const client = this.#requireClient()
    const session = await client.login(request)
    this.session = session
    this.#startCloudJournalCheckpoints()
    this.#startEntitlementDelivery()
    if (this.trainingSupervisor) await this.trainingSupervisor.seed(this)
    try {
      this.lastReadiness = await client.healthReady()
    } catch (error) {
      this.lastReadiness = this.adapter?.router.markUnavailable((/** @type {{code?: string}|null|undefined} */ (error))?.code || 'SERVICE_UNAVAILABLE') ?? null
      throw error
    }
    return this.status()
  }

  /** @param {{staff_id?: string, staffId?: string, pin?: string, outlet_id?: string, outletId?: string}} request */
  async activateTillOperator(request) {
    const operator = await this.#requireClient().activateOperator(request)
    this.operatorSession = operator
    return { staff: operator.staff, outlet_id: operator.outlet_id,
      expires_at: operator.expires_at, session_id: operator.session_id }
  }

  async deactivateTillOperator() {
    const result = await this.#requireClient().deactivateOperator()
    this.operatorSession = null
    return result
  }

  servingPrincipal() {
    return this.#requireClient().servingPrincipal()
  }

  /** Privileged local IPC follows the active operator, including transitions. */
  servingStatus() {
    const status = this.status()
    let serving = null
    try { serving = this.#requireClient().servingSession() } catch { /* no verified serving session */ }
    return projectLocalBarServingStatus(status, serving)
  }

  /** Credential-free projection for the renderer's shared-till lock. */
  getServingSession() {
    let serving = null
    try { serving = this.#requireClient().servingSession() } catch { return null }
    const status = projectLocalBarServingStatus(this.status(), serving)
    if (!status.session_active || !serving) return null
    const { kind, business_id, outlet_id, device_id, authority_epoch, generation, staff } = serving
    return { kind, business_id, outlet_id, device_id, authority_epoch, generation,
      staff: { staff_id: staff.staff_id, role: staff.role, capabilities: [...staff.capabilities],
        ...(typeof staff.display_name === 'string' ? { display_name: staff.display_name } : {}) } }
  }

  async networkPolicy() {
    return this.#requireClient().currentNetworkPolicy()
  }

  /** @param {{staff_id:string,pin:string}} request */
  async verifyManagerPin(request) {
    const client = this.#requireClient()
    return client.verifyManagerPin(request)
  }

  /** @param {BarLocalPayload} request */
  async recoverOwnerPassword(request) {
    const client = this.#requireClient()
    return client.recoverOwnerPassword(request)
  }

  /** @param {BarLocalPayload} request */
  async changeOwnerEmail(request) {
    const client = this.#requireClient()
    return client.changeOwnerEmail(request)
  }

  async logout() {
    const open = this.getOpenIntents()
    if (open.length > 0) {
      const first = open[0]
      throw new BarLocalAdapterError(
        'LOCAL_INTENT_RECOVERY_REQUIRED',
        `Sign-out is blocked because local operation ${first.operation_id} (${first.state}) is still unresolved. Recover or retry that saved operation with its original operation ID before signing out. Do not start a new sale.`,
        { operationId: first.operation_id, retrySameOperation: true, details: { open_intents: open } }
      )
    }
    const client = this.#requireClient()
    const result = await client.logout()
    this.session = null
    this.#stopCloudJournalCheckpoints()
    this.#stopEntitlementDelivery()
    this.lastReadiness = null
    return result
  }

  /** @param {Parameters<BarLocalClient['startPairing']>[0]} [request] */
  async startPairing(request = {}) {
    return this.#requireClient().startPairing(request)
  }

  /** @param {Parameters<BarLocalClient['query']>[0]} name @param {Parameters<BarLocalClient['query']>[1]} [filters] */
  async query(name, filters = {}) {
    return this.#requireClient().query(name, filters)
  }

  #controlRecoveryScope() {
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Protected Control recovery is only available to the live local Bar authority.')
    if (!this.session) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before accessing Control recovery.')
    const config = this.#readConfig()
    if (!config || config.authority_mode !== AUTHORITY_MODES.BAR_LOCAL || !config.business_id) throw new BarLocalAdapterError('AUTHORITY_PROFILE_MISSING', 'The protected local Bar profile is required to access Control recovery.')
    const session = /** @type {{business_id?: string, outlet_id?: string}} */ (this.session)
    const configuredOutlets = [config.active_outlet_id, ...(Array.isArray(config.outlet_ids) ? config.outlet_ids : [])]
      .filter((value) => typeof value === 'string')
    const outletId = session.outlet_id
    if (typeof session.business_id !== 'string' || session.business_id.toLowerCase() !== config.business_id.toLowerCase() || !outletId
        || !configuredOutlets.some((configured) => configured.toLowerCase() === outletId.toLowerCase())) {
      throw new BarLocalAdapterError('AUTHORITY_PROFILE_INVALID', 'The signed-in business or outlet does not match the protected local Bar profile.')
    }
    return { business_id: config.business_id, outlet_id: outletId }
  }

  /** @param {string} key @param {{business_id:string,outlet_id:string}} scope */
  #checkRecoveryKey(key, scope) {
    if (typeof key === 'string' && /^drawer:/i.test(key)) {
      const match = /^drawer:(open|movement|count|submit|review|handover):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(period|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key)
      const staff = /** @type {{capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
      const capability = match?.[1]?.toLowerCase() === 'open' ? 'pos.manage' : 'pos.cashup'
      if (!match || match[2].toLowerCase() !== scope.outlet_id.toLowerCase()
          || !staff?.capabilities?.includes(capability)) {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only an authorised signed-in Bar operator for this outlet can access the saved shared-drawer action.')
      }
      return
    }
    if (typeof key === 'string' && /^sale:correction:/i.test(key)) {
      const match = /^sale:correction:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key)
      const staff = /** @type {{staff_id?: unknown, capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
      if (!match || match[1].toLowerCase() !== scope.business_id.toLowerCase()
          || match[2].toLowerCase() !== scope.outlet_id.toLowerCase()
          || match[3].toLowerCase() !== String(staff?.staff_id || '').toLowerCase()
          || !staff?.capabilities?.includes('pos.manage')) {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in authorised operator for this Bar and outlet can access the saved sale correction.')
      }
      return
    }
    if (typeof key === 'string' && /^business\.profile\.update:/i.test(key)) {
      const match = /^business\.profile\.update:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key)
      const staff = /** @type {{staff_id?: unknown, capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
      if (!match || match[1].toLowerCase() !== scope.business_id.toLowerCase()
          || match[2].toLowerCase() !== String(staff?.staff_id || '').toLowerCase()
          || !staff?.capabilities?.includes('settings.manage')) {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in authorised Settings manager can access this Bar profile recovery record.')
      }
      return
    }
    if (typeof key === 'string' && /^stock:(?:conversion|case):/i.test(key)) {
      const match = /^stock:(conversion|case):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(key)
      const staff = /** @type {{staff_id?: unknown, capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
      if (!match || match[2].toLowerCase() !== scope.business_id.toLowerCase()
          || match[3].toLowerCase() !== scope.outlet_id.toLowerCase()
          || match[4].toLowerCase() !== String(staff?.staff_id || '').toLowerCase()
          || !staff?.capabilities?.includes('inventory.manage')) {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in authorised inventory operator for this Bar and outlet can access this saved stock operation.')
      }
      return
    }
    if (typeof key === 'string' && /^(attendance|staff:create|staff:status|staff:update|lot:)/i.test(key)) {
      const staff = /** @type {{staff_id?: unknown, capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
      const parts = key.split(':')
      const scoped = /^attendance:/i.test(key)
        ? parts.length === 4 && parts[1].toLowerCase() === scope.business_id.toLowerCase() && parts[2].toLowerCase() === scope.outlet_id.toLowerCase()
        : /^staff:create:/i.test(key)
          ? parts.length === 4 && parts[2].toLowerCase() === scope.business_id.toLowerCase()
        : /^staff:(?:status|update):/i.test(key)
            ? parts.length === 5 && parts[2].toLowerCase() === scope.business_id.toLowerCase()
              && parts[3].toLowerCase() === String(staff?.staff_id || '').toLowerCase()
              && parts[4].toLowerCase() !== String(staff?.staff_id || '').toLowerCase()
            : parts.length === 3
      const capability = /^lot:/i.test(key) ? 'inventory.manage'
        : /^staff:(?:create|status):/i.test(key) ? 'staff.manage' : null
      const selfAttendance = /^attendance:/i.test(key) && parts[3]?.toLowerCase() === String(staff?.staff_id || '').toLowerCase()
      if (!scoped || (capability && !staff?.capabilities?.includes(capability))
          || (/^attendance:/i.test(key) && !selfAttendance && !staff?.capabilities?.includes('staff.manage'))) {
        throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only an authorised signed-in Bar operator can access this protected recovery record.')
      }
      return
    }
    if (!key?.startsWith('cashup:delegated:')) return
    // The authenticated session producer checks the response envelope but keeps
    // staff fields as expected data. This view enables the pre-existing reads;
    // it does not validate the local service response.
    const staff = /** @type {{staff_id?: unknown, capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
    if (!staff || key !== `cashup:delegated:${staff.staff_id}` || !staff.capabilities?.includes('staff.manage') || !staff.capabilities?.includes('pos.cashup')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in authorised manager can access their saved staff handover.')
    }
  }

  /** @param {string} key */
  getControlRecovery(key) {
    const scope = this.#controlRecoveryScope()
    this.#checkRecoveryKey(key, scope)
    return (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).controlRecoveryStore.get(scope.business_id, scope.outlet_id, key)
  }

  listDrawerHandoverRecovery() {
    const scope = this.#controlRecoveryScope()
    const staff = /** @type {{capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
    if (!staff?.capabilities?.includes('pos.cashup')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only an authorised signed-in cash-up manager can review saved shared-drawer handovers for this outlet.')
    }
    return (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).controlRecoveryStore.listDrawerHandovers(scope.business_id, scope.outlet_id)
  }

  listDrawerRecovery() {
    const scope = this.#controlRecoveryScope()
    const staff = /** @type {{capabilities?: {includes(value: string): boolean}|null}} */ (this.session?.staff)
    if (!staff?.capabilities?.includes('pos.cashup')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only an authorised signed-in cash-up operator can review saved drawer actions for this outlet.')
    }
    return (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).controlRecoveryStore.listDrawerOperations(scope.business_id, scope.outlet_id)
  }

  /** @param {{key:string,record:{kind:'operation',operation_id:string,command:string,payload:Record<string,unknown>}|{kind:'draft',payload:Record<string,unknown>}}} request */
  setControlRecovery(request) {
    const scope = this.#controlRecoveryScope()
    this.#checkRecoveryKey(request?.key, scope)
    return (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).controlRecoveryStore.set(scope.business_id, scope.outlet_id, request?.key, request?.record)
  }

  /** @param {{key:string,operation_id?:string|null,expected_state?:'committed_local'|'terminal_refusal'}} request */
  clearControlRecovery(request) {
    const scope = this.#controlRecoveryScope()
    this.#checkRecoveryKey(request?.key, scope)
    // Every protected recovery marker that supplies an expected terminal state
    // (shared drawer, attendance, staff creation, lots) must be cleared only for
    // its exact operation and only after the journal confirms that terminal
    // acknowledgement. Uncertain outcomes keep their marker for same-key retry.
    if (typeof request?.key === 'string'
        && (/^drawer:/i.test(request.key) || request?.expected_state != null)) {
      const operationId = request?.operation_id
      if (typeof operationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operationId)) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'A protected recovery marker can only be cleared for its exact operation ID.')
      }
      const expectedState = request?.expected_state
      if (expectedState !== 'committed_local' && expectedState !== 'terminal_refusal') {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'A protected recovery marker can only be cleared with the exact terminal acknowledgement state.')
      }
      const store = /** @type {InitializedBarLocalProfileStateReadView} */ (this).controlRecoveryStore
      const saved = store.get(scope.business_id, scope.outlet_id, request.key)
      if (saved?.kind !== 'operation' || saved.operation_id !== operationId) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The protected recovery record changed; preserve it and recover its original operation.')
      }
      const journal = this.adapter?.journal
      if (!journal || typeof journal.get !== 'function' || journal.closed === true) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The local operation journal is unavailable; the recovery marker was preserved.')
      }
      const intent = journal.get(operationId)
      if (!intent || intent.command !== saved.command || intent.state !== expectedState) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The local service has not recorded a terminal acknowledgement for this exact operation; its recovery marker was preserved.')
      }
    }
    return (/** @type {InitializedBarLocalProfileStateReadView} */ (this)).controlRecoveryStore.clear(scope.business_id, scope.outlet_id, request?.key, request?.operation_id ?? null)
  }

  /** @param {Parameters<BarLocalClient['requestApprovalForCommand']>[0]} request */
  async requestApprovalForCommand(request) {
    return this.#trackLocalMutation(() => this.#requireClient().requestApprovalForCommand(request))
  }

  /** @param {Parameters<BarLocalClient['command']>[0]} request */
  async command(request) {
    return this.#trackLocalMutation(() => this.#requireClient().command(request))
  }

  /** @param {Parameters<BarLocalClient['retryOperation']>[0]} operationId */
  async retryOperation(operationId) {
    return this.#trackLocalMutation(() => this.#requireClient().retryOperation(operationId))
  }

  #assertRecoveryExportHold() {
    if (this.offlineRecoveryExportGate) {
      throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_IN_PROGRESS', 'This till is preparing an offline recovery package. Wait for the export to finish before creating or retrying operations.')
    }
    this.#assertNoPersistedRecoveryExportHold()
  }

  #assertNoPersistedRecoveryExportHold() {
    const hold = this.#credentialStore().load()?.recovery_export_hold
    if (hold) {
      throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_FROZEN', 'This till was frozen after an offline recovery package was prepared. Do not create or retry operations here. Connect it to the verified replacement Bar server to safely rejoin before trading.')
    }
  }

  /** @param {() => Promise<unknown>} operation */
  async #trackLocalMutation(operation) {
    this.#assertRecoveryExportHold()
    const pending = Promise.resolve().then(operation)
    this.inFlightLocalMutations.add(pending)
    try { return await pending }
    finally { this.inFlightLocalMutations.delete(pending) }
  }

  async beginOfflineRecoveryExport() {
    if (this.mode !== AUTHORITY_MODES.BAR_LOCAL || this.training) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Offline recovery export requires this local Bar till.')
    // A committed hold permits exact-watermark re-export for the same
    // candidate. It continues to reject every local mutation.
    if (this.offlineRecoveryExportGate) throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_IN_PROGRESS', 'An offline recovery export is already being prepared on this till.')
    const gate = randomUUID()
    // Set synchronously before the first await so IPC commands arriving now
    // cannot start another mutation while the active ones drain.
    this.offlineRecoveryExportGate = gate
    const pending = [...this.inFlightLocalMutations]
    await Promise.allSettled(pending)
    return gate
  }

  /** @param {string} gate */
  finishOfflineRecoveryExport(gate) {
    if (this.offlineRecoveryExportGate !== gate) return false
    // This clears only the in-process admission gate. A committed protected
    // hold remains in safeStorage and independently blocks operations until
    // reconnectServer proves a promoted replacement.
    this.offlineRecoveryExportGate = null
    return true
  }

  #openIntents() {
    if (this.mode !== AUTHORITY_MODES.BAR_LOCAL) return []
    const journal = this.adapter?.journal
    if (!journal || typeof journal.list !== 'function' || journal.closed === true) {
      throw new BarLocalAdapterError(
        'LOCAL_INTENT_RECOVERY_REQUIRED',
        'The local operation journal is unavailable, so unresolved Bar operations cannot be checked. Keep this till open, restore the configured local Bar service and journal, then recover or retry every saved operation before signing out or quitting. Cloud fallback is disabled.'
      )
    }
    let records
    try {
      records = journal.list()
    } catch (error) {
      throw new BarLocalAdapterError(
        'LOCAL_INTENT_RECOVERY_REQUIRED',
        'The local operation journal could not be read, so unresolved Bar operations cannot be checked. Keep this till open, restore the configured local Bar service and journal, then recover or retry every saved operation before signing out or quitting. Cloud fallback is disabled.',
        { cause: error }
      )
    }
    if (!Array.isArray(records)) {
      throw new BarLocalAdapterError(
        'LOCAL_INTENT_RECOVERY_REQUIRED',
        'The local operation journal returned an invalid state, so unresolved Bar operations cannot be checked. Keep this till open and restore the journal before signing out or quitting. Cloud fallback is disabled.'
      )
    }
    return records.filter((intent) => !['committed_local', 'terminal_refusal', 'cancelled'].includes(intent.state))
  }

  getOpenIntents() {
    return this.#openIntents()
      .map((intent) => {
        const summary = { operation_id: intent.operation_id, command: intent.command, state: intent.state, created_at: intent.created_at }
        if (['stock.batch.record','stock.waste','stock.stocktake','stock.count.apply','stock.liquor_count','catalogue.price.batch','catalogue.price.reverse','accounting.expense.recurring','briefing.publish'].includes(intent.command)) {
          const scope = Object.fromEntries(['business_id','authority_id','authority_epoch','outlet_id','device_id','actor_staff_id']
            .map((key) => [key, intent[key]]))
          return { ...summary, scope, payload_hash: intent.payload_hash, mode: intent.payload?.mode ?? null }
        }
        // Close-report recovery needs only the immutable snapshot identity and
        // original authority scope. Never expose arbitrary saved financial
        // command payloads, approval hashes, PIN material or statement details.
        if (intent.command !== 'reports.close.approve') return summary
        const payloadSource = intent.payload && typeof intent.payload === 'object' && !Array.isArray(intent.payload)
          ? intent.payload : {}
        const payload = Object.fromEntries(['outlet_id', 'business_date', 'report_id', 'snapshot_watermark', 'content_sha256']
          .filter((key) => Object.prototype.hasOwnProperty.call(payloadSource, key))
          .map((key) => [key, payloadSource[key]]))
        const scope = Object.fromEntries(['business_id', 'authority_id', 'authority_epoch', 'outlet_id', 'device_id', 'actor_staff_id']
          .map((key) => [key, intent[key]]))
        return { ...summary, scope, payload }
      })
  }

  /**
   * Fail-closed close/quit fence for the main entry point. Throws when the
   * journal is unavailable or any operation is still unresolved.
   */
  assertSafeToQuit() {
    const open = this.#openIntents()
    if (open.length === 0) return true
    const first = open[0]
    throw new BarLocalAdapterError(
      'LOCAL_INTENT_RECOVERY_REQUIRED',
      `Quitting is blocked because ${open.length} local operation${open.length === 1 ? ' is' : 's are'} still unresolved, starting with ${first.operation_id} (${first.state}). Recover or retry the saved operation${open.length === 1 ? '' : 's'} with the original operation ID before closing this till.`,
      {
        operationId: first.operation_id,
        retrySameOperation: true,
        details: {
          open_intents: open.map((intent) => ({
            operation_id: intent.operation_id,
            command: intent.command,
            state: intent.state,
            created_at: intent.created_at
          }))
        }
      }
    )
  }

  /** @param {string} operationId */
  async getOperation(operationId) {
    return this.#requireClient().getOperation(operationId)
  }

  async staffRoster() {
    return this.#requireClient().staffRoster()
  }

  async createSignedDeviceJournalBundle(reason) {
    const config = this.#readConfig()
    if (!config || config.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'A local Bar device identity is required to export its operation journal.')
    const authority = /** @type {ValidatedBarLocalAuthorityExpectedView} */ (config)
    const credential = this.#credentialStore().load()
    if (!credential?.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'This till has no protected, server-registered journal signing key. Keep its original journal and device profile; do not use an unsigned export for recovery.')
    }
    let privateKey
    let derivedPublicKey
    try {
      privateKey = createPrivateKey(credential.journal_private_key)
      derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString()
    } catch (cause) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till journal signing key cannot be opened. Preserve this Windows profile and the original journal.', { cause })
    }
    const publicKey = createPublicKey(credential.journal_public_key)
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till signing key does not match its registered public identity. Preserve this device for repair.')
    }
    const journal = this.adapter?.journal
    if (!journal || typeof journal.exportFrames !== 'function') throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The original append-only operation journal is unavailable; no journal bundle was created.')
    const sourceFrames = journal.exportFrames()
    if (sourceFrames.length > 20000) throw new BarLocalAdapterError('DEVICE_JOURNAL_EXPORT_LIMIT', 'This till journal exceeds the supported export size. Preserve it and use the approved recovery process.')
    const frames = sourceFrames.map((frame, index) => {
      if (frame.sequence !== index + 1 || !Number.isSafeInteger(frame.revision) || frame.revision < 1
        || typeof frame.operation_id !== 'string' || typeof frame.frame !== 'string') {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The journal sequence or exact operation identity is incomplete; no bundle was created.')
      }
      let record
      try { record = decodeJournalRecord(JSON.parse(frame.frame), journalProtection(this.safeStorage)) }
      catch (cause) { throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The original journal frame could not be verified with this Windows profile; no export was created.', { cause }) }
      if (record.operation_id !== frame.operation_id || record.revision !== frame.revision
        || record.authority_id !== authority.authority_id || record.authority_epoch !== authority.authority_epoch
        || record.business_id !== authority.business_id || record.device_id !== credential.device_id
        || record.outlet_id !== authority.active_outlet_id || typeof record.payload_hash !== 'string'
        || typeof record.command !== 'string' || typeof record.state !== 'string') {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A journal frame does not match this till’s verified Bar scope; no export was created.')
      }
      // Sale, staff and customer payloads never leave this till. The signed
      // header permits exact ledger comparison but cannot replay a missing op.
      return { sequence: frame.sequence, operation_id: frame.operation_id, revision: frame.revision,
        authority_id: record.authority_id, authority_epoch: record.authority_epoch,
        business_id: record.business_id, outlet_id: record.outlet_id, device_id: record.device_id,
        command: record.command, payload_hash: record.payload_hash, state: record.state }
    })
    const unsigned = {
      format: 'bar-local-device-journal',
      version: 1,
      algorithm: 'Ed25519',
      content: 'redacted_reconciliation_headers_v1',
      payloads_included: false,
      scope: { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch,
        business_id: authority.business_id, outlet_id: authority.active_outlet_id, device_id: credential.device_id },
      key_fingerprint: fingerprint,
      sequence: { first: frames.length ? 1 : 0, last: frames.length, row_count: frames.length },
      exported_at: new Date().toISOString(),
      frames
    }
    const signature = signBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), privateKey).toString('base64')
    await this.#requireClient().adminAuthorizeJournalExport(reason)
    return { ...unsigned, signature }
  }

  /**
   * Build a replay-capable recovery package without ever writing operation
   * payloads in plaintext. The one-time AES key is returned separately from
   * the package and is cleared by the save method after its hex copy is made.
   * @param {string} reason
   * @param {{offline_mode?:boolean,candidate_id?:string,recovery_key_bundle?:unknown,passphrase?:string,freshness_challenge?:unknown}|null} offlineAuthorization
   */
  async createEncryptedRecoveryOperationsBundle(reason, offlineAuthorization = null) {
    const clearOfflineAuthorization = () => {
      if (!offlineAuthorization) return
      offlineAuthorization.passphrase = ''
      offlineAuthorization.recovery_key_bundle = null
      offlineAuthorization.freshness_challenge = null
    }
    const config = this.#readConfig()
    if (!config || config.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'A local Bar device identity is required to export recovery operations.')
    const authority = /** @type {ValidatedBarLocalAuthorityExpectedView} */ (config)
    if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_PROTECTION_UNAVAILABLE', 'Windows protected storage is unavailable. The exact operation journal cannot be verified safely; preserve this till and its original profile.')
    }
    if (offlineAuthorization?.offline_mode !== true) this.#assertNoPersistedRecoveryExportHold()
    if (offlineAuthorization?.offline_mode === true && !this.offlineRecoveryExportGate) {
      throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_IN_PROGRESS', 'The till must pause and drain local operations before an offline recovery package can be prepared.')
    }
    // The local service independently checks owner/backup.manage authority.
    // Offline authorization is available only after an explicitly selected
    // mode and a known connect/refusal failure, never a permission denial,
    // certificate error, request timeout or ambiguous outcome.
    let offline = false
    try {
      const authorization = await this.#requireClient().adminAuthorizeJournalExport(reason)
      // An available authority means this must stay an ordinary authorized
      // export; a persisted offline hold is released only by verified rejoin.
      this.#assertNoPersistedRecoveryExportHold()
      const authorizationResult = authorization?.result && typeof authorization.result === 'object' && !Array.isArray(authorization.result)
        ? authorization.result : null
      if (authorizationResult?.authorized !== true) {
        throw new BarLocalAdapterError('BACKUP_CAPABILITY_REQUIRED', 'The local authority did not confirm owner or backup.manage permission for this recovery export.')
      }
      clearOfflineAuthorization()
    } catch (error) {
      if (offlineAuthorization?.offline_mode !== true || !isDefinitelyUnavailableRecoveryTransport(error)) {
        clearOfflineAuthorization()
        throw error
      }
      offline = true
      if (typeof reason !== 'string' || reason.trim().length < 8 || reason.length > 500) {
        clearOfflineAuthorization()
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter a recovery reason of at least eight characters before creating the offline package.')
      }
      requireUuid(offlineAuthorization.candidate_id, 'candidate_id')
      if (typeof offlineAuthorization.passphrase !== 'string' || !offlineAuthorization.recovery_key_bundle) {
        clearOfflineAuthorization()
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Select the owner recovery-key bundle and enter its passphrase for offline export.')
      }
    }
    const credential = this.#credentialStore().load()
    if (!credential?.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'This till has no protected, server-registered journal signing key. Keep its original journal and device profile; do not use an unsigned export for recovery.')
    }
    let privateKey
    let derivedPublicKey
    try {
      privateKey = createPrivateKey(credential.journal_private_key)
      derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString()
    } catch (cause) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till journal signing key cannot be opened. Preserve this Windows profile and the original journal.', { cause })
    }
    const publicKey = createPublicKey(credential.journal_public_key)
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till signing key does not match its registered public identity. Preserve this device for repair.')
    }
    const journal = this.adapter?.journal
    if (!journal || typeof journal.exportFrames !== 'function') throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The original append-only operation journal is unavailable; no recovery package was created.')
    if (journal.recovery?.torn_tail_bytes > 0 || journal.recovery?.repaired === true) {
      throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The local journal has repaired or incomplete tail evidence. Keep the original till for reconciliation; no package was created.')
    }
    const sourceFrames = journal.exportFrames()
    if (sourceFrames.length > 20000) throw new BarLocalAdapterError('DEVICE_JOURNAL_EXPORT_LIMIT', 'This till journal exceeds the supported export size. Preserve it and use the approved recovery process.')
    const journalSha256 = createHash('sha256').update(canonicalJson(sourceFrames), 'utf8').digest('hex')
    /** @type {Map<string, {sequence:number,record:Record<string,unknown>,envelope:Record<string,unknown>}>} */
    const latest = new Map()
    /** @type {Map<string, number>} */
    const revisions = new Map()
    for (let index = 0; index < sourceFrames.length; index += 1) {
      const frame = sourceFrames[index]
      if (frame.sequence !== index + 1 || !Number.isSafeInteger(frame.revision) || frame.revision < 1
        || typeof frame.operation_id !== 'string' || typeof frame.frame !== 'string') {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The journal sequence or exact operation identity is incomplete; no package was created.')
      }
      let record
      try { record = decodeJournalRecord(JSON.parse(frame.frame), journalProtection(this.safeStorage)) }
      catch (cause) { throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The original journal frame could not be verified with this Windows profile; no package was created.', { cause }) }
      const envelopeValue = record.envelope
      if (!envelopeValue || typeof envelopeValue !== 'object' || Array.isArray(envelopeValue)) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'An original command envelope is missing; no package was created.')
      }
      const envelope = /** @type {Record<string,unknown>} */ (envelopeValue)
      const revision = (revisions.get(frame.operation_id) || 0) + 1
      if (record.operation_id !== frame.operation_id || record.revision !== frame.revision || frame.revision !== revision
        || record.authority_id !== authority.authority_id || record.authority_epoch !== authority.authority_epoch
        || record.business_id !== authority.business_id || record.device_id !== credential.device_id
        || record.outlet_id !== authority.active_outlet_id || typeof record.payload_hash !== 'string'
        || typeof record.command !== 'string' || typeof record.state !== 'string'
        || envelope.operation_id !== frame.operation_id || envelope.command !== record.command
        || envelope.authority_id !== authority.authority_id || envelope.authority_epoch !== authority.authority_epoch
        || envelope.business_id !== authority.business_id || envelope.device_id !== credential.device_id
        || envelope.outlet_id !== authority.active_outlet_id || !Number.isSafeInteger(envelope.contract_version)
        || !Number.isSafeInteger(envelope.payload_version) || !envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)
        || !envelope.expected_versions || typeof envelope.expected_versions !== 'object' || Array.isArray(envelope.expected_versions)
        || !Array.isArray(envelope.dependencies)
        || !(envelope.client_occurred_at === null || typeof envelope.client_occurred_at === 'string')) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A journal frame does not match this till’s exact verified Bar scope or command envelope; no package was created.')
      }
      let calculatedHash
      try { calculatedHash = payloadHashForEnvelope(envelope) }
      catch (cause) { throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'An original command payload could not be validated; no package was created.', { cause }) }
      if (calculatedHash !== record.payload_hash) throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'An original command payload hash does not match its journal; no package was created.')
      revisions.set(frame.operation_id, revision)
      latest.set(frame.operation_id, { sequence: frame.sequence, record, envelope })
    }
    const includedStates = new Set(['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal'])
    const snapshots = [...latest.values()].filter(item => includedStates.has(String(item.record.state))).sort((a, b) => a.sequence - b.sequence)
    const scope = { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch,
      business_id: authority.business_id, outlet_id: authority.active_outlet_id, device_id: credential.device_id }
    const frames = snapshots.map(({ sequence: sourceSequence, record, envelope }, index) => ({
      sequence: index + 1,
      source_sequence: sourceSequence,
      operation_id: String(record.operation_id),
      revision: Number(record.revision),
      scope,
      actor_staff_id: typeof record.actor_staff_id === 'string' ? record.actor_staff_id : null,
      command: String(record.command),
      payload_hash: String(record.payload_hash),
      approval_hash: typeof record.approval_hash === 'string' ? record.approval_hash : null,
      state: String(record.state),
      payload_version: Number(envelope.payload_version),
      contract_version: Number(envelope.contract_version),
      payload: envelope.payload,
      expected_versions: envelope.expected_versions,
      dependencies: envelope.dependencies,
      client_occurred_at: envelope.client_occurred_at
    }))
    const inner = { frames }
    const innerText = canonicalJson(inner)
    if (Buffer.byteLength(innerText, 'utf8') > 20 * 1024 * 1024) throw new BarLocalAdapterError('DEVICE_JOURNAL_EXPORT_LIMIT', 'The exact operation package is too large for the supported recovery import. Preserve the till and use an approved recovery process.')
    const sequence = {
      first: frames.length ? 1 : 0,
      last: frames.length,
      row_count: frames.length,
      // This digest validates the exported rows only. It is not an independent
      // watermark and does not prove that this file contains the journal tail.
      log_sha256: createHash('sha256').update(innerText, 'utf8').digest('hex')
    }
    const recoveryKey = randomBytes(32)
    let backupKey = null
    let seed = null
    let privateDer = null
    let offlineHoldCommitted = false
    let offlineTillFrozen = false
    let offlineHold = null
    try {
      let candidateId = null
      if (offline) {
        offlineTillFrozen = Boolean(this.#credentialStore().load()?.recovery_export_hold)
        try {
          backupKey = unlockOwnerRecoveryBackupKey(offlineAuthorization?.recovery_key_bundle, String(offlineAuthorization?.passphrase || ''))
        } finally {
          if (offlineAuthorization) {
            offlineAuthorization.passphrase = ''
            offlineAuthorization.recovery_key_bundle = null
          }
        }
        candidateId = requireUuid(offlineAuthorization?.candidate_id, 'candidate_id')
      }
      const freshnessChallenge = offline && offlineAuthorization?.freshness_challenge !== undefined
        ? verifyOfflineTillFreshnessChallenge(offlineAuthorization.freshness_challenge, /** @type {Buffer} */ (backupKey), {
          candidateId: /** @type {string} */ (candidateId), authority,
          deviceId: credential.device_id, outletId: authority.active_outlet_id,
          keyFingerprint: fingerprint, sourceFrames, journalSha256
        })
        : null
      const packageId = offline ? randomUUID() : null
      if (offline) {
        const currentCredential = this.#credentialStore().load()
        const previousHold = currentCredential?.recovery_export_hold
        offlineTillFrozen = Boolean(previousHold)
        if (!currentCredential || currentCredential.device_id !== credential.device_id) {
          throw new BarLocalAdapterError('DEVICE_CREDENTIAL_UNAVAILABLE', 'The protected till identity changed while preparing recovery. Preserve this Windows profile and journal.')
        }
        if (previousHold && (previousHold.candidate_id !== candidateId
          || previousHold.business_id !== authority.business_id || previousHold.authority_id !== authority.authority_id
          || previousHold.authority_epoch !== authority.authority_epoch || previousHold.device_id !== credential.device_id
          || previousHold.outlet_id !== authority.active_outlet_id
          || previousHold.journal_last_sequence !== sourceFrames.length || previousHold.journal_row_count !== sourceFrames.length
          || previousHold.journal_sha256 !== journalSha256)) {
          throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_FROZEN', 'This till is frozen for a different candidate or journal watermark. Preserve it and do not create new work.')
        }
      }
      if (freshnessChallenge) {
        const currentCredential = this.#credentialStore().load()
        if (!currentCredential || currentCredential.device_id !== credential.device_id) throw new BarLocalAdapterError('DEVICE_CREDENTIAL_UNAVAILABLE', 'The protected till identity changed while preparing recovery. Preserve this Windows profile and journal.')
        const deviceHold = {
          format: 'bar-local-device-recovery-hold',
          version: 1,
          hold_id: randomUUID(),
          device_id: credential.device_id,
          outlet_id: authority.active_outlet_id,
          challenge_id: freshnessChallenge.challenge.challenge_id,
          last_sequence: sourceFrames.length,
          row_count: sourceFrames.length,
          journal_sha256: journalSha256,
          committed_at: new Date().toISOString(),
          committed: true
        }
        offlineHold = {
          version: 1,
          candidate_id: candidateId,
          business_id: authority.business_id,
          authority_id: authority.authority_id,
          authority_epoch: authority.authority_epoch,
          device_id: credential.device_id,
          outlet_id: authority.active_outlet_id,
          package_id: packageId,
          journal_last_sequence: sourceFrames.length,
          journal_row_count: sourceFrames.length,
          journal_sha256: journalSha256,
          bundle_sha256: '',
          created_at: deviceHold.committed_at,
          device_hold: deviceHold
        }
        // The encrypted device credential is atomically flushed before the
        // signed bundle claims this hold. A crash leaves the till fail-closed.
        this.#credentialStore().save({ ...currentCredential, recovery_export_hold: offlineHold })
        offlineHoldCommitted = true
        offlineTillFrozen = true
      }
      const freshness = freshnessChallenge ? { ...freshnessChallenge, hold: offlineHold.device_hold } : null
      const nonce = randomBytes(12)
      const exportedAt = new Date().toISOString()
      const encryption = { algorithm: 'AES-256-GCM', nonce: nonce.toString('base64') }
      const metadata = {
        format: 'bar-local-device-journal', version: 2, algorithm: 'Ed25519',
        content: 'recovery_exact_operations_v2', payloads_included: true,
        scope, key_fingerprint: fingerprint, sequence, exported_at: exportedAt, encryption
      }
      const cipher = createCipheriv('aes-256-gcm', recoveryKey, nonce)
      cipher.setAAD(Buffer.from(canonicalJson(metadata), 'utf8'))
      const ciphertext = Buffer.concat([cipher.update(innerText, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      const unsigned = {
        ...metadata,
        encryption: { ...encryption, tag: tag.toString('base64') },
        ciphertext_sha256: createHash('sha256').update(ciphertext).digest('hex'),
        ciphertext: ciphertext.toString('base64'),
        ...(freshness ? { freshness } : {})
      }
      const signature = signBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), privateKey).toString('base64')
      let bundle = { ...unsigned, signature }
      if (offline) {
        seed = Buffer.from(hkdfSync('sha256', /** @type {Buffer} */ (backupKey), Buffer.from(/** @type {string} */ (candidateId), 'utf8'), Buffer.from('bar-local-recovery-owner-ed25519-v1', 'utf8'), 32))
        privateDer = Buffer.concat([OWNER_RECOVERY_ED25519_PKCS8_PREFIX, seed])
        const ownerPrivateKey = createPrivateKey({ key: privateDer, format: 'der', type: 'pkcs8' })
        const issuedAt = new Date()
        const ownerAuthorizationUnsigned = {
          version: 1,
          candidate_id: candidateId,
          business_id: authority.business_id,
          authority_id: authority.authority_id,
          authority_epoch: authority.authority_epoch,
          device_id: credential.device_id,
          outlet_id: authority.active_outlet_id,
          package_id: /** @type {string} */ (packageId),
          journal_last_sequence: sourceFrames.length,
          journal_row_count: sourceFrames.length,
          journal_sha256: journalSha256,
          bundle_sha256: createHash('sha256').update(canonicalJson(bundle), 'utf8').digest('hex'),
          issued_at: issuedAt.toISOString()
        }
        const ownerSignature = signBytes(null, Buffer.from(canonicalJson(ownerAuthorizationUnsigned), 'utf8'), ownerPrivateKey).toString('base64')
        bundle = { ...bundle, owner_authorization: { ...ownerAuthorizationUnsigned, signature: ownerSignature } }
        if (offlineHoldCommitted && offlineHold) {
          const currentCredential = this.#credentialStore().load()
          if (!currentCredential?.recovery_export_hold || currentCredential.device_id !== credential.device_id) {
            throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_FROZEN', 'The till write fence changed while its package was being signed. Preserve the till and do not trade.')
          }
          offlineHold = { ...offlineHold, bundle_sha256: ownerAuthorizationUnsigned.bundle_sha256 }
          this.#credentialStore().save({ ...currentCredential, recovery_export_hold: offlineHold })
        }
      }
      if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > 32 * 1024 * 1024) throw new Error('Encrypted package exceeds the supported import size.')
      return { bundle, recoveryKey, ...(offline ? { offline: true, offline_hold_committed: offlineHoldCommitted } : {}) }
    } catch (cause) {
      recoveryKey.fill(0)
      if (offlineTillFrozen) throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_FROZEN', 'The till remains safely frozen at its saved journal watermark. The export did not complete; request a fresh challenge for the same candidate and re-export this unchanged watermark, or reconnect only through verified recovery.', { cause })
      if (cause instanceof BarLocalAdapterError) throw cause
      throw new BarLocalAdapterError('RECOVERY_JOURNAL_ENCRYPTION_FAILED', 'The exact operation package could not be encrypted and signed. The original till journal is unchanged.', { cause })
    } finally {
      backupKey?.fill(0)
      seed?.fill(0)
      privateDer?.fill(0)
    }
  }

  async saveEncryptedRecoveryOperationsBundle(reason, filePath, offlineAuthorization = null, providedGate = null) {
    const offlineRequested = offlineAuthorization?.offline_mode === true
    let gate = providedGate
    if (offlineRequested) {
      if (gate === null) gate = await this.beginOfflineRecoveryExport()
      else if (this.offlineRecoveryExportGate !== gate) throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_IN_PROGRESS', 'The offline recovery export gate is no longer active. Start the export again.')
    }
    let recoveryKey = null
    let destination = null
    let offline = false
    let fd
    let offlineHoldCommitted = false
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose a destination for the encrypted recovery package.')
      destination = resolve(filePath)
      if (offlineRequested) {
        // Reserve the destination before any durable till hold is written.
        fd = openSync(destination, 'wx', 0o600)
      }
      const created = await this.createEncryptedRecoveryOperationsBundle(reason, offlineAuthorization)
      const { bundle } = created
      offline = created.offline === true
      offlineHoldCommitted = created.offline_hold_committed === true
      recoveryKey = created.recoveryKey
      if (offline === true && !offlineHoldCommitted) {
        const ownerAuthorization = bundle.owner_authorization
        if (!ownerAuthorization || typeof ownerAuthorization !== 'object') throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'Offline owner authorization was not created; no recovery file was saved.')
        const credential = this.#credentialStore().load()
        const previousHold = credential?.recovery_export_hold
        const matchesFrozenWatermark = previousHold && previousHold.candidate_id === ownerAuthorization.candidate_id
          && previousHold.business_id === ownerAuthorization.business_id && previousHold.authority_id === ownerAuthorization.authority_id
          && previousHold.authority_epoch === ownerAuthorization.authority_epoch && previousHold.device_id === ownerAuthorization.device_id
          && previousHold.outlet_id === ownerAuthorization.outlet_id
          && previousHold.journal_last_sequence === ownerAuthorization.journal_last_sequence
          && previousHold.journal_row_count === ownerAuthorization.journal_row_count
          && previousHold.journal_sha256 === ownerAuthorization.journal_sha256
        if (!credential || credential.device_id !== ownerAuthorization.device_id || (previousHold && !matchesFrozenWatermark)) throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_FROZEN', 'This till is frozen for a different candidate or journal watermark. Preserve it and do not create new work.')
        const hold = {
          version: 1,
          candidate_id: ownerAuthorization.candidate_id,
          business_id: ownerAuthorization.business_id,
          authority_id: ownerAuthorization.authority_id,
          authority_epoch: ownerAuthorization.authority_epoch,
          device_id: ownerAuthorization.device_id,
          outlet_id: ownerAuthorization.outlet_id,
          package_id: ownerAuthorization.package_id,
          journal_last_sequence: ownerAuthorization.journal_last_sequence,
          journal_row_count: ownerAuthorization.journal_row_count,
          journal_sha256: ownerAuthorization.journal_sha256,
          bundle_sha256: ownerAuthorization.bundle_sha256,
          created_at: ownerAuthorization.issued_at
        }
        // A new owner-only evidence export freezes the till before the package
        // is revealed. A previously frozen exact watermark remains unchanged.
        if (!previousHold) this.#credentialStore().save({ ...credential, recovery_export_hold: hold })
        offlineHoldCommitted = true
      }
      if (fd === undefined) fd = openSync(destination, 'wx', 0o600)
      writeFileSync(fd, `${JSON.stringify(bundle)}\n`)
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      if (process.platform !== 'win32') {
        const dirFd = openSync(dirname(destination), 'r')
        try { fsyncSync(dirFd) } catch {} finally { closeSync(dirFd) }
      }
      return { saved: true, file_name: basename(destination), device_id: bundle.scope.device_id,
        sequence: bundle.sequence, recovery_key: recoveryKey.toString('hex'), offline: offline === true,
        freshness_challenge_id: typeof bundle.freshness?.challenge?.challenge_id === 'string' ? bundle.freshness.challenge.challenge_id : null }
    } catch (cause) {
      if (fd !== undefined) {
        try { closeSync(fd) } catch {}
        fd = undefined
        if (destination) try { unlinkSync(destination) } catch {}
      }
      if (cause?.code === 'EEXIST') throw new BarLocalAdapterError('VALIDATION_FAILED', 'That file already exists. Choose a new file name so an earlier recovery package is preserved.', { cause })
      if (cause instanceof BarLocalAdapterError && !offlineHoldCommitted) throw cause
      throw new BarLocalAdapterError(offline && offlineHoldCommitted ? 'OFFLINE_RECOVERY_EXPORT_FROZEN' : 'SERVICE_UNAVAILABLE', offline && offlineHoldCommitted
        ? 'The till remains safely frozen at this journal watermark, but the package was not saved. Request a fresh challenge for the same candidate and re-export the unchanged watermark, or reconnect only through verified recovery.'
        : 'The encrypted recovery package could not be saved durably. The original till journal is unchanged; choose another destination and retry.', { cause })
    } finally {
      recoveryKey?.fill(0)
      if (gate) this.finishOfflineRecoveryExport(gate)
    }
  }

  async adminStatus() {
    return this.#requireClient().adminStatus()
  }

  /** @param {BarLocalReconnectServerExpectedRequest} request */
  async reconnectServer(request) {
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL || this.provisioning) throw new Error('Only an existing live local Bar till can connect to its replacement server.')
    if (this.offlineRecoveryExportGate) throw new BarLocalAdapterError('OFFLINE_RECOVERY_EXPORT_IN_PROGRESS', 'Wait for the current recovery export to finish before reconnecting this till.')
    const current = this.#readConfig()
    if (!current || current.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) throw new Error('The original protected Bar profile is required.')
    // #readConfig has already run validateAuthorityConfig; its bar_local branch
    // requires the identity, epoch and outlet scope used by replacement proof.
    const currentLocal = /** @type {ValidatedBarLocalAuthorityExpectedView} */ (current)
    const credential = this.#credentialStore().load()
    if (!credential) throw new Error('The original paired device credential is required. Do not delete this till profile.')
    const transport = createHttpTransport({ base_url: request.base_url, certificate_fingerprint: request.certificate_fingerprint, request_timeout_ms: 15000, connect_timeout_ms: 5000 })
    try {
      const proof = await verifyBarReplacement(
        { authority_id: currentLocal.authority_id, authority_epoch: currentLocal.authority_epoch, business_id: currentLocal.business_id, outlet_id: currentLocal.active_outlet_id ?? currentLocal.outlet_ids[0] },
        credential,
        request,
        (method, pathname, options) => method === 'GET'
          ? transport.get(pathname, { token: options.sessionToken, deviceId: options.deviceId })
          : transport.post(pathname, options.body, { token: options.sessionToken, deviceId: options.deviceId, deviceToken: options.deviceToken }),
        { base_url: transport.baseUrl, fingerprint: transport.fingerprint }
      )
      this.#persistConfig({ ...currentLocal, authority_epoch: proof.authority_epoch, local_service: { ...currentLocal.local_service, base_url: transport.baseUrl, certificate_fingerprint: transport.fingerprint } })
      if (credential.recovery_export_hold) {
        const { recovery_export_hold: _clearedHold, ...rejoinedCredential } = credential
        this.#credentialStore().save(rejoinedCredential)
        this.offlineRecoveryExportGate = null
      }
      this.restartRequired = true
      this.close() // Journal files and original device credential are retained.
      return { restart_required: true, saved_operations_preserved: true }
    } finally { transport.close() }
  }

  async adminBackups() {
    try {
      return await this.#requireClient().adminBackups()
    } catch (error) { throw supportCodedError(error) }
  }

  async adminRecoveryStatus() {
    try {
      return await this.#requireClient().adminRecoveryStatus()
    } catch (error) { throw supportCodedError(error) }
  }
  /** @param {BarLocalPayload} request */
  async adminCopyRecoverySet(request) {
    return this.#requireClient().adminCopyRecoverySet(request)
  }
  /** @param {BarLocalPayload} request */
  async adminSetRecoveryDestination(request) {
    return this.#requireClient().adminSetRecoveryDestination(request)
  }

  /** @param {string} id */
  async adminRecoveryJob(id) {
    return this.#requireClient().adminRecoveryJob(id)
  }

  /** @param {BarLocalPayload} request */
  async adminCreateRecoveryBase(request) {
    return this.#requireClient().adminCreateRecoveryBase(request)
  }

  /** @param {BarLocalPayload} request */
  async adminVerifyRecoveryPoint(request) {
    return this.#requireClient().adminVerifyRecoveryPoint(request)
  }

  /** @param {BarLocalPayload} request */
  async adminExportRecoveryKeys(request) {
    return this.#requireClient().adminExportRecoveryKeys(request)
  }

  /**
   * RS07: passthrough only. The encrypted bundle + passphrase travel
   * renderer → main → local service without logging or echoing; the
   * trusted service performs the unlock/compare. supportCodedError keeps
   * the refusal code (e.g. RECOVERY_KEY_MISMATCH) legible after IPC.
   * @param {BarLocalPayload} request
   */
  async adminCheckRecoveryKeys(request) {
    try {
      return await this.#requireClient().adminCheckRecoveryKeys(request)
    } catch (error) { throw supportCodedError(error) }
  }

  /** @param {Parameters<BarLocalClient['adminRunBackup']>[0]} request */
  async adminRunBackup(request) {
    return this.#requireClient().adminRunBackup(request)
  }

  /** @param {Parameters<BarLocalClient['adminVerifyBackup']>[0]} request */
  async adminVerifyBackup(request) {
    return this.#requireClient().adminVerifyBackup(request)
  }

  /** @param {Parameters<BarLocalClient['adminRestoreDrill']>[0]} request */
  async adminRestoreDrill(request) {
    return this.#requireClient().adminRestoreDrill(request)
  }
  async adminCreateSupportSnapshot() {
    return this.#requireClient().adminCreateSupportSnapshot()
  }
  async adminGetSupportSnapshot() {
    return this.#requireClient().adminGetSupportSnapshot()
  }

  async adminReplicationStatus() {
    return this.#requireClient().adminReplicationStatus()
  }

  /**
   * Area 4A — narrow owner-facing standby enrollment. Reuses the supported
   * `services/bar-local/packaging/windows/enroll-standby.ps1` which in turn runs
   * `services/bar-local/scripts/bar-replication.mjs enroll` → `enrollStandby`.
   *
   * Server-side identity, pg_basebackup, pg_verifybackup, Bar identity +
   * authority epoch + replay watermark checks are NOT reimplemented here.
   *
   * Renderer sends ONLY non-secret fields + confirm. All passwords, admin URLs,
   * replication secrets, CA/private key/certificate material, pgpass, TLS files
   * and service env are read ONLY by the elevated main-process enrollment tool
   * from protected files/env; never from renderer. Ordinary tills are not
   * replicas. No promotion/fencing/replacement/till reconnection here.
   *
   * @param {{primary_host?: string, primary_port?: number, standby_data_dir?: string, confirm?: boolean}} request
   */
  async standbyEnroll(request) {
    const payload = request && typeof request === 'object' ? request : {}
    if (payload.confirm !== true) {
      return { ok: false, code: 'REPLICATION_CONFIRMATION_REQUIRED', error: 'Standby enrollment requires explicit confirmation.', blocker: 'Confirmation required' }
    }

    const session = /** @type {any} */ (this.session)
    if (!session?.staff || !session?.business_id) {
      return { ok: false, code: 'AUTHENTICATION_REQUIRED', error: 'A verified Bar owner/operator session is required.', blocker: 'Authenticated session required' }
    }
    const staff = session.staff
    if (!staff.capabilities || typeof staff.capabilities.includes !== 'function' || !staff.capabilities.includes('settings.manage')) {
      return { ok: false, code: 'FORBIDDEN', error: 'Verified settings.manage capability is required for standby enrollment.', blocker: 'Verified settings.manage capability required' }
    }

    const primaryHost = typeof payload.primary_host === 'string' ? payload.primary_host.trim() : ''
    const primaryPort = typeof payload.primary_port === 'number' ? payload.primary_port : Number(payload.primary_port)
    const standbyDataDir = typeof payload.standby_data_dir === 'string' ? payload.standby_data_dir.trim() : ''
    if (!primaryHost) return { ok: false, code: 'VALIDATION_FAILED', error: 'primary_host is required.', blocker: 'Primary host required' }
    if (!Number.isInteger(primaryPort) || primaryPort < 1 || primaryPort > 65535) return { ok: false, code: 'VALIDATION_FAILED', error: 'A valid primary_port is required.', blocker: 'Primary port invalid' }
    if (!standbyDataDir) return { ok: false, code: 'VALIDATION_FAILED', error: 'standby_data_dir is required.', blocker: 'Standby directory required' }

    // Hard refusal: never enroll into an active primary or its live database
    // directory. Existing `enroll-standby.ps1` rechecks these; Electron fails
    // closed before launching anything. No directory is created/deleted/cleared.
    const standbyPath = resolve(standbyDataDir)
    const normalizedStandbyPath = standbyPath.toLowerCase()
    const liveDataDirs = [
      process.env.BAR_LOCAL_PG_DATA_DIR,
      process.env.PGDATA,
      process.env.BAR_LOCAL_DATA_DIR ? join(process.env.BAR_LOCAL_DATA_DIR, 'pgdata') : '',
      process.env.BAR_LOCAL_DATA_DIR ? join(process.env.BAR_LOCAL_DATA_DIR, 'pgdata-primary') : ''
    ].filter(Boolean).map((candidate) => resolve(String(candidate)).toLowerCase())
    if (liveDataDirs.includes(normalizedStandbyPath)) {
      return { ok: false, code: 'ACTIVE_PRIMARY_REFUSED', error: 'Standby data directory is this computer’s active PostgreSQL/Bar primary data directory. Use an empty standby directory on a separate standby PC.', blocker: 'Active primary or live data directory refused' }
    }
    if (existsSync(join(standbyPath, 'postmaster.pid')) || existsSync(join(standbyPath, 'PG_VERSION')) || existsSync(join(standbyPath, 'postmaster.opts'))) {
      return { ok: false, code: 'ACTIVE_PRIMARY_REFUSED', error: 'Standby data directory contains a live/used PostgreSQL cluster (`postmaster.pid`, `postmaster.opts`, `PG_VERSION`). A real standby requires an empty directory; existing data is never rewritten.', blocker: 'Active primary / non-empty live data directory refused' }
    }

    if (process.platform !== 'win32') {
      return { ok: false, code: 'WINDOWS_ENROLLMENT_REQUIRED', error: 'The supported standby enrollment tooling is Windows elevated PowerShell (enroll-standby.ps1).', blocker: 'Windows + elevated PowerShell' }
    }

    const installDir = process.env.BAR_LOCAL_INSTALL_DIR || process.env.BAR_LOCAL_STANDBY_ENROLL_INSTALL_DIR || ''
    if (!installDir) {
      return { ok: false, code: 'ENROLLMENT_TOOLING_MISSING', error: 'BAR_LOCAL_INSTALL_DIR must point at the trusted installed Bar package (containing enroll-standby.ps1 or packaging\\windows\\enroll-standby.ps1, scripts\\bar-replication.mjs, dist\\operations\\replication.js).', blocker: 'Trusted installed helper missing' }
    }
    const script = join(installDir, 'services', 'bar-local', 'packaging', 'windows', 'enroll-standby.ps1')
    const packagedScript = join(installDir, 'packaging', 'windows', 'enroll-standby.ps1')
    const installedScript = join(installDir, 'scripts', 'enroll-standby.ps1') === join(installDir, 'services', 'bar-local', 'packaging', 'windows', 'enroll-standby.ps1') ? '' : join(installDir, 'scripts', 'enroll-standby.ps1')
    const scriptPath = [script, packagedScript, installedScript].filter(Boolean).find((candidate) => existsSync(candidate)) || (existsSync(join(installDir, 'enroll-standby.ps1')) ? join(installDir, 'enroll-standby.ps1') : '')
    if (!scriptPath) {
      return { ok: false, code: 'ENROLLMENT_TOOLING_MISSING', error: 'enroll-standby.ps1 / scripts\\bar-replication.mjs / dist\\operations\\replication.js were not found. Provide BAR_LOCAL_INSTALL_DIR pointing at the installed Bar package or staged service.', blocker: 'Enrollment tooling missing' }
    }

    // Certificate + protected credential provisioning remains an explicit
    // external prerequisite; renderer cannot supply secret material.
    const primaryTlsRootCertFile = process.env.BAR_LOCAL_PRIMARY_TLS_ROOT_CERT_FILE || process.env.PGSSLROOTCERT || ''
    const primaryHostIsLoopback = /^(127\.0\.0\.1|::1|localhost)$/i.test(primaryHost.replace(/^\[|\]$/g, ''))
    if (!primaryHostIsLoopback && !primaryTlsRootCertFile) {
      return { ok: false, code: 'CERTIFICATE_PROVISIONING_REQUIRED', error: 'A LAN standby seed requires trusted PostgreSQL CA provisioning. Set BAR_LOCAL_PRIMARY_TLS_ROOT_CERT_FILE to a protected CA file readable only by administrators; no certificate contents are accepted from renderer.', blocker: 'Trusted PostgreSQL CA file required' }
    }
    if (!primaryHostIsLoopback && primaryTlsRootCertFile && !existsSync(primaryTlsRootCertFile)) {
      return { ok: false, code: 'CERTIFICATE_PROVISIONING_REQUIRED', error: 'The trusted PostgreSQL CA file was not found. Provision CA material outside the app, then retry.', blocker: `CA file not found: ${primaryTlsRootCertFile}` }
    }

    const shell = process.env.BAR_LOCAL_POWERSHELL || 'powershell.exe'
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-PrimaryHost', primaryHost,
      '-PrimaryPort', String(primaryPort),
      '-StandbyDataDir', standbyDataDir,
      '-Confirm'
    ]
    if (process.env.BAR_LOCAL_INSTALL_DIR) args.push('-InstallDir', process.env.BAR_LOCAL_INSTALL_DIR)
    if (process.env.BAR_LOCAL_PG_BIN) args.push('-PgBin', process.env.BAR_LOCAL_PG_BIN)
    if (process.env.BAR_LOCAL_NODE_PATH) args.push('-NodePath', process.env.BAR_LOCAL_NODE_PATH)
    if (process.env.BAR_LOCAL_REPLICATION_USER) args.push('-ReplicationUser', process.env.BAR_LOCAL_REPLICATION_USER)
    if (process.env.BAR_LOCAL_REPLICATION_PASSWORD_FILE) args.push('-ReplicationPasswordFile', process.env.BAR_LOCAL_REPLICATION_PASSWORD_FILE)
    if (process.env.BAR_LOCAL_STANDBY_ADMIN_PASSWORD_FILE) args.push('-StandbyAdminPasswordFile', process.env.BAR_LOCAL_STANDBY_ADMIN_PASSWORD_FILE)
    if (process.env.BAR_LOCAL_ADMIN_USER) args.push('-AdminUser', process.env.BAR_LOCAL_ADMIN_USER)
    if (process.env.BAR_LOCAL_DB_NAME) args.push('-DbName', process.env.BAR_LOCAL_DB_NAME)
    if (primaryTlsRootCertFile) args.push('-PrimaryTlsRootCertFile', primaryTlsRootCertFile)
    if (process.env.BAR_LOCAL_ALLOW_PRIVATE_PRIMARY === '1') args.push('-AllowPrivatePrimary')
    // Supported Windows service-registration path in enroll-standby.ps1. Service
    // account/password secrets remain process-protected, never renderer input.
    if (process.env.BAR_LOCAL_STANDBY_REGISTER_PG_SERVICE === '1' || process.env.BAR_LOCAL_REGISTER_PG_SERVICE === '1') {
      args.push('-RegisterPgService')
      if (process.env.BAR_LOCAL_PG_SERVICE_NAME || process.env.BAR_LOCAL_STANDBY_PG_SERVICE_NAME) {
        args.push('-PgServiceName', process.env.BAR_LOCAL_PG_SERVICE_NAME || process.env.BAR_LOCAL_STANDBY_PG_SERVICE_NAME || 'BarLocalPostgreSQLStandby')
      }
      if (process.env.BAR_LOCAL_PG_SERVICE_ACCOUNT) args.push('-PgServiceAccount', process.env.BAR_LOCAL_PG_SERVICE_ACCOUNT)
      // -PgServiceAccountPassword requires SecureString; supported PowerShell
      // invocation/protected service provisioning must supply it outside renderer.
      // We never read/forward a plaintext password or certificate from Electron.
    }

    const childEnv = { ...process.env }
    // Never forward renderer-supplied secrets; only process-protected env/files.
    const output = await new Promise((resolveRun) => {
      const child = spawn(shell, args, { windowsHide: true, shell: false, env: childEnv })
      let text = ''
      const max = 64 * 1024
      child.stdout?.on('data', (chunk) => { text = `${text}${String(chunk)}`.slice(-max) })
      child.stderr?.on('data', (chunk) => { text = `${text}${String(chunk)}`.slice(-max) })
      child.on('error', (error) => resolveRun({ code: -1, text: `${text}\n${error.message}`.slice(-max) }))
      child.on('close', (code) => resolveRun({ code: code ?? -1, text: text.slice(-max) }))
    })

    // Redact secrets defensively before returning any diagnostic to renderer.
    const safeText = output.text
      .replace(/(postgres(?:ql)?:\/\/)\S+@/gi, '$1***@')
      .replace(/(password\s*=\s*)[^\s;]+/gi, '$1***')
      .slice(-4000)
    if (output.code !== 0) {
      const failure = safeText || 'Standby enrollment failed.'
      let code = 'STANDBY_ENROLLMENT_FAILED'
      let blocker = failure || 'Enrollment tooling failed'
      if (/elevated PowerShell|Run as administrator|Assert-Elevated/i.test(failure)) {
        code = 'MISSING_ELEVATION'; blocker = 'Windows administrator elevation required (Run as administrator).'
      } else if (/ReplicationPasswordFile|StandbyAdminPasswordFile|Replication password.*not found|Replication password.*empty|Standby administrative password.*not found|Standby administrative password.*empty|protected copy|credential/i.test(failure)) {
        code = 'MISSING_CREDENTIALS'; blocker = 'Protected replication/admin credentials or secret files are missing. Provision them outside renderer; no secrets are accepted in UI.'
      } else if (/PrimaryTlsRootCertFile|PGSSLROOTCERT|trusted PostgreSQL CA|CA file|certificate.*not found|Certificate.*not found/i.test(failure)) {
        code = 'CERTIFICATE_PROVISIONING_REQUIRED'; blocker = 'Trusted CA provisioning / verified TLS required. Provide a protected CA root + server TLS outside renderer.'
      }
      return { ok: false, code, error: failure, blocker }
    }

    // Parse the trusted helper's structured, secret-free result. Writes/log
    // lines before/after JSON are ignored, but an unparseable result is not
    // treated as verified enrollment.
    let enrollmentResult = null
    const lines = output.text.split(/\r?\n/).reverse()
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue
      try {
        const parsed = JSON.parse(line)
        if (parsed && typeof parsed === 'object' && parsed.ok === true) { enrollmentResult = parsed; break }
      } catch { /* keep looking; never infer verification from prose */ }
    }
    if (!enrollmentResult) {
      return { ok: false, code: 'STANDBY_ENROLLMENT_UNVERIFIED', error: safeText || 'The trusted helper did not return verified enrollment evidence.', blocker: 'Structured verified result missing' }
    }

    const identity = /** @type {Record<string, unknown>} */ (enrollmentResult.identity || enrollmentResult.registered_identity || {})
    const serviceRegistration = /** @type {Record<string, unknown>} */ (enrollmentResult.service_registration || {})
    const replayWatermark = /** @type {Record<string, unknown>} */ (enrollmentResult.replay_watermark || enrollmentResult.catchup || {})
    const serviceRegistered = enrollmentResult.service_registered === true || serviceRegistration.registered === true
    const serviceRunning = enrollmentResult.service_running === true || serviceRegistration.running === true
    const serviceModeWindows = enrollmentResult.service_registration_mode === 'windows_service' || serviceRegistration.mode === 'windows_service'
    const serviceName = String(enrollmentResult.service_name || enrollmentResult.windows_service_name || serviceRegistration.name || serviceRegistration.service_name || identity.application_name || '')
    const dataDirectory = String(enrollmentResult.standby_data_dir || enrollmentResult.data_directory || serviceRegistration.data_directory || serviceRegistration.data_dir || '')
    const applicationName = String(enrollmentResult.application_name || identity.application_name || serviceName || '')
    const seedVerified = enrollmentResult.seed_verified === true || enrollmentResult.verified_catchup === true || enrollmentResult.streaming_verified === true || replayWatermark.verified === true
    const requiredIdentityPresent = Boolean(identity.system_identifier && identity.database_name && identity.business_id && identity.authority_id
      && Number.isSafeInteger(identity.authority_epoch) && Number(identity.authority_epoch) > 0
      && serviceName && dataDirectory && applicationName && replayWatermark.primary_lsn && (replayWatermark.standby_replay_lsn || replayWatermark.replayed_watermark))

    if (!seedVerified || !requiredIdentityPresent) {
      return { ok: false, code: 'STANDBY_ENROLLMENT_UNVERIFIED', error: 'Seed was not verified, or identity + Windows service + data directory + replay watermark evidence is incomplete.', blocker: 'Verified enrollment evidence incomplete', enrollment_result: enrollmentResult }
    }

    // Fetch the live primary report FIRST. Only then compare database + Bar +
    // primary identity. Require a UNIQUE match by `application_name`; aggregate
    // `caught_up_standbys` or another standby being current is not enough.
    // Bind verification to THIS requested directory, session, primary + replica.
    let matchingStandbys = []
    let primaryReport = {}
    let primaryMatchError = ''
    const requestedStandbyDirectory = resolve(standbyDataDir).toLowerCase()
    const normalizePath = (value) => resolve(String(value || '')).toLowerCase()
    const resultDirectoryMatches = Boolean(dataDirectory
      && normalizePath(dataDirectory) === requestedStandbyDirectory
      && (!serviceRegistration.data_directory || normalizePath(serviceRegistration.data_directory) === requestedStandbyDirectory)
      && (!serviceRegistration.data_dir || normalizePath(serviceRegistration.data_dir) === requestedStandbyDirectory))
    if (!resultDirectoryMatches) primaryMatchError = 'The enrollment result data directory does not match the requested standby directory.'
    try {
      const rawStatus = await this.#requireClient().adminReplicationStatus()
      const statusRecord = rawStatus && typeof rawStatus === 'object' ? rawStatus : {}
      const statusPayload = /** @type {Record<string, unknown>} */ (statusRecord)
      const statusData = /** @type {Record<string, unknown>} */ (statusPayload.data || {})
      primaryReport = /** @type {Record<string, unknown>} */ (
        statusPayload.replication || statusData.replication || statusPayload.data || statusPayload
      )
      const standbys = Array.isArray(primaryReport.streaming_standbys) ? primaryReport.streaming_standbys : []
      matchingStandbys = standbys.filter((standby) => standby && typeof standby === 'object'
        && String(standby.application_name || '') === applicationName)
      if (matchingStandbys.length !== 1 && !primaryMatchError) primaryMatchError = matchingStandbys.length === 0 ? 'No matching standby.' : 'Duplicate matching standbys.'
    } catch (cause) {
      primaryMatchError = cause instanceof Error ? cause.message : 'Primary replication status unavailable.'
    }

    // Identity checks run only after a live primary report has been fetched.
    const sessionBusinessId = typeof session.business_id === 'string' ? session.business_id.toLowerCase() : ''
    const identityBusinessId = typeof identity.business_id === 'string' ? identity.business_id.toLowerCase() : ''
    const verifiedBarIdentity = Boolean(
      identityBusinessId && sessionBusinessId && identityBusinessId === sessionBusinessId
      && identity.system_identifier && identity.authority_id
      && Number.isSafeInteger(identity.authority_epoch) && Number(identity.authority_epoch) > 0
    )
    if (!verifiedBarIdentity && !primaryMatchError) primaryMatchError = 'The verified Bar business/authority identity does not match this session.'
    const matchStandby = matchingStandbys.length === 1 ? matchingStandbys[0] : null

    // Full identity matching AFTER re-reading primary: PostgreSQL cluster +
    // Bar business/authority identity + epoch + database name + configured
    // session scope. Missing, mismatched or stale evidence fails closed.
    const primaryDatabaseName = typeof primaryReport.database_name === 'string' ? primaryReport.database_name : ''
    const enrolledDatabaseName = typeof identity.database_name === 'string' ? identity.database_name : ''
    const verifiedFullDatabaseAndBarIdentity = Boolean(
      verifiedBarIdentity
      && typeof primaryReport.system_identifier === 'string' && primaryReport.system_identifier.length > 0
      && primaryReport.system_identifier === String(identity.system_identifier || '')
      && typeof primaryReport.business_id === 'string' && primaryReport.business_id.length > 0
      && primaryReport.business_id === String(identity.business_id || '')
      && typeof primaryReport.authority_id === 'string' && primaryReport.authority_id.length > 0
      && primaryReport.authority_id === String(identity.authority_id || '')
      && Number.isSafeInteger(primaryReport.authority_epoch)
      && Number(primaryReport.authority_epoch) === Number(identity.authority_epoch)
      // A present matching database name is required; missing never passes.
      && typeof primaryReport.database_name === 'string' && primaryReport.database_name.length > 0
      && typeof identity.database_name === 'string' && identity.database_name.length > 0
      && primaryDatabaseName === enrolledDatabaseName
    )
    if (!verifiedFullDatabaseAndBarIdentity && !primaryMatchError) primaryMatchError = 'The verified database + Bar + primary identity does not match the enrolled replica.'

    const primarySampledLsn = typeof primaryReport.sampled_lsn === 'string'
      ? primaryReport.sampled_lsn
      : typeof primaryReport.current_lsn === 'string' ? primaryReport.current_lsn : null
    const matchReplayNumeric = matchStandby ? parsePostgresLsn(matchStandby.replay_lsn) : null
    const primarySampledLsnNumeric = parsePostgresLsn(primarySampledLsn)
    const matchReplayCurrent = Boolean(matchStandby
      && String(matchStandby.state || '') === 'streaming'
      && matchReplayNumeric !== null && primarySampledLsnNumeric !== null
      && matchReplayNumeric >= primarySampledLsnNumeric)
    const matchReplayedThroughCurrentPrimaryWatermark = Boolean(matchReplayCurrent
      && matchReplayNumeric !== null && primarySampledLsnNumeric !== null)
    // `Current` only from FRESH evidence sampled at this replay check for THIS
    // exact standby; historical aggregate status or stale replay is insufficient.
    const sampledAtMs = typeof primaryReport.sampled_at === 'string' ? Date.parse(primaryReport.sampled_at) : Number.NaN
    const sampledEvidenceFresh = Number.isFinite(sampledAtMs)
      && sampledAtMs <= Date.now() + 1000
      && Date.now() - sampledAtMs <= 30_000
    const uniqueMatch = matchingStandbys.length === 1
    const verifiedPrimaryIdentity = Boolean(primaryReport.role === 'primary')
    const exactStandbyVerified = Boolean(
      resultDirectoryMatches && verifiedFullDatabaseAndBarIdentity && verifiedPrimaryIdentity && uniqueMatch
      && matchStandby && matchReplayCurrent && matchReplayedThroughCurrentPrimaryWatermark
      && sampledEvidenceFresh
    )
    const serviceRegistrationPending = !serviceRegistered
    const serviceConfirmed = serviceRegistered && serviceRunning && serviceModeWindows && Boolean(serviceName && dataDirectory)
    const standbyState = exactStandbyVerified && serviceConfirmed
      ? 'Current'
      : seedVerified && !serviceRegistered
        ? 'Seed verified · Windows service registration pending'
        : seedVerified && !serviceConfirmed
          ? 'Seed verified'
          : seedVerified
            ? 'Catching up'
            : 'Unavailable'

    return {
      ok: true,
      verified: seedVerified,
      seed_verified: seedVerified,
      current: standbyState === 'Current',
      standby_state: standbyState,
      exact_standby_verified: exactStandbyVerified,
      matching_standby: matchStandby,
      primary_match_error: primaryMatchError,
      service_registered: serviceRegistered,
      service_running: serviceRunning,
      service_registration_mode: serviceModeWindows ? 'windows_service' : (serviceRegistration.mode || null),
      service_confirmed: serviceConfirmed,
      service_registration_pending: serviceRegistrationPending,
      service_name: serviceName,
      windows_service_name: serviceName,
      data_directory: dataDirectory,
      standby_data_dir: dataDirectory,
      application_name: applicationName,
      identity,
      registered_identity: identity,
      replay_watermark: replayWatermark,
      service_registration: serviceRegistration,
      output: safeText
    }
  }

  /** @param {Parameters<BarLocalClient['adminSetDurability']>[0]} request */
  async adminSetDurability(request) {
    return this.#requireClient().adminSetDurability(request)
  }

  /** @param {Parameters<BarLocalClient['adminSwitchover']>[0]} request */
  async adminSwitchover(request) {
    return this.#requireClient().adminSwitchover(request)
  }

  async adminUpdateStatus() {
    return this.#requireClient().adminUpdateStatus()
  }

  /** @param {Parameters<BarLocalClient['adminStageUpdate']>[0]} request */
  async adminStageUpdate(request) {
    return this.#requireClient().adminStageUpdate(request)
  }

  /** @param {Parameters<BarLocalClient['adminApplyUpdate']>[0]} request */
  async adminApplyUpdate(request) {
    return this.#requireClient().adminApplyUpdate(request)
  }

  async adminCloudSyncStatus() {
    return this.#requireClient().adminCloudSyncStatus()
  }

  async adminCloudRecoveryStatus(jwt = null) {
    return this.#requireClient().adminCloudRecoveryStatus(jwt)
  }

  async adminCloudRecoveryLink(jwt) {
    return this.#requireClient().adminCloudRecoveryLink(jwt)
  }

  async adminCloudRecoveryEnrollSession(accessToken, refreshToken, ownerBinding, email) {
    return this.#requireClient().adminCloudRecoveryEnrollSession(accessToken, refreshToken, ownerBinding, email)
  }

  async adminCloudRecoveryRevokeSession() {
    return this.#requireClient().adminCloudRecoveryRevokeSession()
  }

  async adminCloudRecoveryCheckpointSessionStatus() {
    return this.#requireClient().adminCloudRecoveryCheckpointSessionStatus()
  }

  async adminCloudRecoveryEnableCheckpointSession() {
    return this.#requireClient().adminCloudRecoveryEnableCheckpointSession()
  }

  async adminCloudRecoveryDisableCheckpointSession() {
    return this.#requireClient().adminCloudRecoveryDisableCheckpointSession()
  }

  async adminLoadEscrowedRecoveryKey() {
    return this.#requireClient().adminLoadEscrowedRecoveryKey()
  }

  async adminLicenseStatus() {
    return this.#requireClient().adminLicenseStatus()
  }

  async adminForcePromoteStandby(request) {
    return this.#requireClient().adminForcePromoteStandby(request)
  }

  async adminRefreshEntitlement() {
    // §5 item 2: every licence refresh — scheduled or operator-triggered —
    // goes through the trusted Main coordinator (stable delivery ID,
    // single-flight, owner-eligible + policy checked in Main before the
    // service route re-checks them). No renderer timer remains.
    return this.#ensureEntitlementDeliveryCoordinator().runManual()
  }

  async adminLicenceEnrollmentStatus() {
    const scope = licenceEnrollmentScope(this.status())
    if (!scope) return { available: false, policy: 'offline' }
    const policy = await this.networkPolicy()
    const entitlement = await this.#requireClient().adminEntitlement()
    if (JSON.stringify(scope) !== JSON.stringify(licenceEnrollmentScope(this.status()))) return { available: false, policy: 'offline' }
    return { available: ['full', 'licence_only'].includes(policy) && entitlement?.licence_sync_available === true, policy }
  }

  /** @param {unknown} input */
  async adminEnrollLicence(input) {
    const before = this.status()
    const request = buildLicenceEnrollmentRequest(before, input)
    const scope = licenceEnrollmentScope(before)
    const ownerId = resolveLocalBarStaffId(before.session?.staff)
    const sameOwner = () => {
      const current = this.status()
      return !!ownerId && resolveLocalBarStaffId(current.session?.staff) === ownerId
        && JSON.stringify(scope) === JSON.stringify(licenceEnrollmentScope(current))
    }
    if (!(await this.adminLicenceEnrollmentStatus()).available) throw new BarLocalAdapterError('NETWORK_POLICY', 'Licence account connection is unavailable. Continue offline or import a signed licence file.')
    if (!sameOwner()) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'The local owner or Bar changed. Review the connection again.')
    const response = await this.#requireClient().adminEnrollLicence(request)
    const enrollment = verifyLicenceEnrollment(response, scope)
    if (!sameOwner()) throw new BarLocalAdapterError('WRONG_AUTHORITY', 'The Bar changed while linking. The original link may have been saved; check that Bar before retrying.')
    // A verified link survives a failed or interrupted licence delivery.
    return finishLicenceEnrollment(enrollment, () => this.adminRefreshEntitlement())
  }

  async adminFailoverStatus() {
    return this.#requireClient().adminFailoverStatus()
  }

  async adminCloudRecoveryUpload(jwt, requestId, cutoffId = null) {
    return this.#requireClient().adminCloudRecoveryUpload(jwt, requestId, cutoffId)
  }

  async adminCloudRecoveryEnqueueDesktopQuit() {
    return this.#requireClient().adminCloudRecoveryEnqueueDesktopQuit()
  }

  async adminEntitlement() {
    return this.#requireClient().adminEntitlement()
  }

  /** @param {unknown} grant */
  async adminActivateEntitlement(grant) {
    return this.#requireClient().adminActivateEntitlement(grant)
  }

  /** @param {Parameters<BarLocalClient['adminCloudSyncConfig']>[0]} request */
  async adminCloudSyncConfig(request) {
    return this.#requireClient().adminCloudSyncConfig(request)
  }

  /** @param {Parameters<BarLocalClient['adminCloudSyncClaimOwnerLink']>[0]} request */
  async adminCloudSyncClaimOwnerLink(request) {
    return this.#requireClient().adminCloudSyncClaimOwnerLink(request)
  }

  /** @param {Parameters<BarLocalClient['adminCloudSyncRun']>[0]} [request] */
  async adminCloudSyncRun(request) {
    return this.#requireClient().adminCloudSyncRun(request)
  }

  /**
   * One recovery probe for the sign-in screen: is the Bar service reachable,
   * what is its database watchdog doing, and how much disk is left?
   * Never throws for service/database outages — those are reported as phases.
   */
  async databaseRecoveryStatus() {
    let live = null
    let serviceReachable = false
    try {
      live = await this.#requireClient().healthLive()
      serviceReachable = true
    } catch { /* reported as service_down below */ }
    const database = live && typeof live === 'object' && !Array.isArray(live)
      ? (/** @type {Record<string, unknown>} */ (live)).database ?? null
      : null
    const databaseState = database && typeof database === 'object' && !Array.isArray(database)
      ? String((/** @type {Record<string, unknown>} */ (database)).state || '')
      : ''
    // Reachable-but-unknown (older service without watchdog data) is NOT an
    // alarm: trading probes prove the service works, so stay silent.
    const phase = !serviceReachable ? 'service_down'
      : databaseState === 'restarting' ? 'restarting'
      : databaseState === 'down' ? 'database_down'
      : databaseState === 'disabled' ? 'database_disabled'
      : 'ready'
    return {
      phase,
      service_reachable: serviceReachable,
      database,
      disk: database && typeof database === 'object' && !Array.isArray(database)
        ? (/** @type {Record<string, unknown>} */ (database)).disk ?? null
        : null,
      checked_at: new Date().toISOString(),
    }
  }


  async refreshReadiness() {
    try {
      this.lastReadiness = await this.#requireClient().healthReady()
      return this.lastReadiness
    } catch (error) {
      this.lastReadiness = this.adapter?.router.markUnavailable((/** @type {{code?: string}|null|undefined} */ (error))?.code || 'SERVICE_UNAVAILABLE') ?? null
      throw supportCodedError(error)
    }
  }

  /** @param {Parameters<BarLocalClient['refreshCatalogueSnapshot']>[0]} [options] */
  async catalogue(options = {}) {
    const client = this.#requireClient()
    const feed = await client.pollEvents()
    if (feed.gap_detected === true) {
      const floor = Number(feed.retention_floor_sequence)
      if (!Number.isSafeInteger(floor) || floor < 0) {
        throw new BarLocalAdapterError('CATALOGUE_RESYNC_REQUIRED', 'The local event feed is incomplete and did not provide a safe resynchronisation point. Refresh the local catalogue before trading.')
      }
      client.resetEventCursor(floor)
    }
    const result = await client.refreshCatalogueSnapshot(options)
    return {
      ...result.snapshot,
      catalogue_refreshed: result.reused !== true,
      catalogue_status: client.catalogueStatus()
    }
  }

  close() {
    this.#closeAdapter()
    this.adapter = null
  }

  /** Close the adapter currently installed by #loadAdapter, if there is one. */
  /** G1 subscription push (public for the IPC ping handler below). */
  broadcastEntitlementChanged(detail) { this.#broadcastEntitlementChanged(detail) }

  /** G1 subscription push: tell every window the installed licence changed. */
  #broadcastEntitlementChanged(detail) {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('barLocal:entitlementChanged', detail ?? {})
    }
  }

  #closeAdapter() {
    this.#stopCloudJournalCheckpoints()
    this.#stopEntitlementDelivery()
    setTerminalReservationServiceProvider(null)
    /** @type {ReturnType<typeof createModernBarLocalAdapter> | null} */
    const adapter = this.adapter
    adapter?.close()
  }

  #stopCloudJournalCheckpoints() {
    if (this.cloudJournalCheckpointTimer !== null) clearInterval(this.cloudJournalCheckpointTimer)
    this.cloudJournalCheckpointTimer = null
  }

  /**
   * §1 completion: register the 0267 reservation provider with the hardware
   * adapter. Context comes ONLY from the verified serving session (never
   * renderer claims); reserve/mark_sent/record ride terminal.intent_record
   * phases through the local client, and no-charge release rides
   * terminal.reconcile_no_charge with the exact request+fingerprint.
   * Cleared in #closeAdapter so hosted/plain-node paths stay journal-only.
   */
  #registerTerminalReservationProvider() {
    setTerminalReservationServiceProvider({
      context: async () => {
        try { return await this.#requireClient().terminalReservationContext() } catch { return null }
      },
      reserve: async (payload) => this.#requireClient().command({ command: 'terminal.intent_record', payload }),
      markSent: async (payload) => this.#requireClient().command({ command: 'terminal.intent_record', payload }),
      record: async (payload) => this.#requireClient().command({ command: 'terminal.intent_record', payload }),
      releaseNoCharge: async (payload) => this.#requireClient().command({
        command: 'terminal.reconcile_no_charge',
        payload: { request_id: payload.request_id, fingerprint: payload.fingerprint }
      })
    })
  }

  /**
   * §5 item 2 trusted licence delivery coordinator (Main only). Scope is
   * derived from the validated local authority config + live session;
   * owner eligibility mirrors the service licence route capability
   * ('settings.manage', admin.ts) and is re-enforced server-side.
   */
  #entitlementDeliveryScope() {
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL || !this.session) return null
    const config = this.#readConfig()
    if (!config || config.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) return null
    const staff = this.session.staff && typeof this.session.staff === 'object' ? this.session.staff : {}
    const capabilities = Array.isArray(staff.capabilities) ? staff.capabilities : []
    return {
      business_id: this.session.business_id,
      authority_id: config.authority_id,
      authority_epoch: this.session.authority_epoch,
      device_id: this.session.device_id,
      owner_eligible: staff.role === 'owner' && capabilities.includes('settings.manage')
    }
  }

  #buildEntitlementDeliveryCoordinator() {
    const file = join(this.root, 'entitlement-delivery.json')
    return createEntitlementDeliveryCoordinator({
      getScope: () => this.#entitlementDeliveryScope(),
      supportedFeatures: [...ENTITLEMENT_FEATURES],
      publicTransportAvailable: true,
      getPolicy: () => this.networkPolicy(),
      // §2 completion: the coordinator's stable delivery identity is passed
      // through verbatim — client validates shape, service re-derives the
      // digest from its authoritative scope, Edge binds it in SQL.
      refresh: async (identity) => {
        const client = this.#requireClient()
        const status = await client.adminEntitlement()
        if (status?.licence_sync_available !== true) throw new BarLocalAdapterError('NETWORK_POLICY', 'The local licence delivery worker is unavailable. Import a signed licence file instead.')
        return client.adminRefreshEntitlement(identity)
      },
      onInstalled: (outcome) => this.#broadcastEntitlementChanged({ source: 'sync', ...outcome }),
      store: {
        load: () => {
          try {
            if (!existsSync(file)) return null
            const parsed = JSON.parse(readFileSync(file, 'utf8'))
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
          } catch { return null }
        },
        save: (state) => { writeDurableAtomic(file, `${JSON.stringify(state)}\n`) }
      },
      logger: this.logger ?? null
    })
  }

  #ensureEntitlementDeliveryCoordinator() {
    this.entitlementDeliveryCoordinator ??= this.#buildEntitlementDeliveryCoordinator()
    return this.entitlementDeliveryCoordinator
  }

  #stopEntitlementDelivery() {
    if (this.entitlementDeliveryTimer !== null) clearInterval(this.entitlementDeliveryTimer)
    this.entitlementDeliveryTimer = null
  }

  #startEntitlementDelivery() {
    this.#stopEntitlementDelivery()
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL || !this.session) return
    const coordinator = this.#ensureEntitlementDeliveryCoordinator()
    void coordinator.runScheduled().catch(() => {})
    this.entitlementDeliveryTimer = setInterval(() => {
      void coordinator.runScheduled().catch(() => {})
    }, 15 * 60_000)
    this.entitlementDeliveryTimer.unref?.()
  }

  /** Nonsecret persisted licence-delivery outcome for the current scope. */
  entitlementDeliveryStatus() {
    if (this.#entitlementDeliveryScope()?.owner_eligible !== true) return null
    return this.entitlementDeliveryCoordinator?.status() ?? null
  }

  #startCloudJournalCheckpoints() {
    this.#stopCloudJournalCheckpoints()
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL || !this.session) return
    const run = () => {
      if (this.cloudJournalCheckpointInFlight !== null) return
      const pending = this.#checkpointCloudJournal()
      this.cloudJournalCheckpointInFlight = pending
      void pending.catch((error) => {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'CHECKPOINT_UNAVAILABLE'
        this.logger.warn?.('[BarLocal] Encrypted recovery checkpoint was not acknowledged; trading continues locally.', { event: 'bar_local.recovery_checkpoint_unavailable', code })
      }).finally(() => {
        if (this.cloudJournalCheckpointInFlight === pending) this.cloudJournalCheckpointInFlight = null
      })
    }
    run()
    this.cloudJournalCheckpointTimer = setInterval(run, CLOUD_JOURNAL_CHECKPOINT_INTERVAL_MS)
    this.cloudJournalCheckpointTimer.unref?.()
  }

  #cloudJournalCheckpointPaths(root, scope) {
    const key = createHash('sha256').update(canonicalJson(scope), 'utf8').digest('hex').slice(0, 32)
    return {
      pending: join(root, `cloud-journal-checkpoint-${key}.pending.json`),
      status: join(root, `cloud-journal-checkpoint-${key}.status.bin`)
    }
  }

  #loadJournalCheckpointSigningIdentity(credential) {
    if (!credential?.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'This till has no protected, server-registered journal signing key. Cloud recovery checkpoints were not sent.')
    }
    let privateKey
    let publicKey
    let derivedPublicKey
    try {
      privateKey = createPrivateKey(credential.journal_private_key)
      derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString()
      publicKey = createPublicKey(credential.journal_public_key)
    } catch (cause) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till journal signing key cannot be opened. Cloud recovery checkpoints were not sent.', { cause })
    }
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'The protected till signing key does not match its registered public identity. Cloud recovery checkpoints were not sent.')
    }
    return { privateKey, publicKey, fingerprint }
  }

  #validatePendingJournalCheckpoint(value, scope, signingIdentity) {
    const envelope = value && typeof value === 'object' && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : null
    const keys = ['format', 'version', 'scope', 'package_id', 'sequence', 'exported_at', 'key_fingerprint', 'encryption', 'ciphertext_b64', 'ciphertext_sha256', 'signature_b64']
    if (!envelope || Object.keys(envelope).sort().join('|') !== [...keys].sort().join('|')
      || envelope.format !== 'bar-local-recovery-checkpoint-v1' || envelope.version !== 1
      || canonicalJson(envelope.scope) !== canonicalJson(scope)
      || typeof envelope.package_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.package_id)
      || typeof envelope.exported_at !== 'string' || !Number.isFinite(Date.parse(envelope.exported_at))
      || typeof envelope.key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.key_fingerprint)
      || typeof envelope.ciphertext_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.ciphertext_sha256)
      || typeof envelope.ciphertext_b64 !== 'string' || envelope.ciphertext_b64.length > 28 * 1024 * 1024
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.ciphertext_b64)
      || typeof envelope.signature_b64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(envelope.signature_b64)) {
      throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_PENDING_INVALID', 'The saved encrypted cloud recovery checkpoint is invalid. It was preserved and not replaced.')
    }
    const sequence = envelope.sequence && typeof envelope.sequence === 'object' && !Array.isArray(envelope.sequence) ? /** @type {Record<string, unknown>} */ (envelope.sequence) : null
    const encryption = envelope.encryption && typeof envelope.encryption === 'object' && !Array.isArray(envelope.encryption) ? /** @type {Record<string, unknown>} */ (envelope.encryption) : null
    if (!sequence || !Number.isSafeInteger(sequence.first) || !Number.isSafeInteger(sequence.last)
      || !Number.isSafeInteger(sequence.row_count) || sequence.first !== (sequence.row_count ? 1 : 0)
      || sequence.last !== sequence.row_count || typeof sequence.log_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sequence.log_sha256)
      || !encryption || Object.keys(encryption).sort().join('|') !== ['algorithm', 'ephemeral_public_key_b64', 'nonce_b64', 'tag_b64'].sort().join('|')
      || encryption.algorithm !== 'X25519-HKDF-SHA256-AES-256-GCM'
      || typeof encryption.ephemeral_public_key_b64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(encryption.ephemeral_public_key_b64)
      || Buffer.from(encryption.ephemeral_public_key_b64, 'base64').toString('base64') !== encryption.ephemeral_public_key_b64 || Buffer.from(encryption.ephemeral_public_key_b64, 'base64').length !== 32
      || typeof encryption.nonce_b64 !== 'string'
      || Buffer.from(encryption.nonce_b64, 'base64').toString('base64') !== encryption.nonce_b64 || Buffer.from(encryption.nonce_b64, 'base64').length !== 12
      || typeof encryption.tag_b64 !== 'string'
      || Buffer.from(encryption.tag_b64, 'base64').toString('base64') !== encryption.tag_b64 || Buffer.from(encryption.tag_b64, 'base64').length !== 16) {
      throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_PENDING_INVALID', 'The saved encrypted cloud recovery checkpoint is invalid. It was preserved and not replaced.')
    }
    const ciphertext = Buffer.from(envelope.ciphertext_b64, 'base64')
    if (ciphertext.toString('base64') !== envelope.ciphertext_b64
      || createHash('sha256').update(ciphertext).digest('hex') !== envelope.ciphertext_sha256) {
      throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_PENDING_INVALID', 'The saved encrypted cloud recovery checkpoint failed its integrity check. It was preserved and not sent.')
    }
    const { signature_b64: _signature, ...unsigned } = envelope
    const signature = Buffer.from(envelope.signature_b64, 'base64')
    if (signature.toString('base64') !== envelope.signature_b64
      || !verifyBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), signingIdentity.publicKey, signature)) {
      throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_PENDING_INVALID', 'The saved encrypted cloud recovery checkpoint is not signed by this registered till. It was preserved and not sent.')
    }
    return /** @type {Record<string, unknown>} */ (envelope)
  }

  #assertJournalCheckpointAcknowledgement(response, envelope) {
    const checkpointResponse = response && typeof response === 'object' && !Array.isArray(response) ? /** @type {Record<string, unknown>} */ (response) : null
    const checkpoint = checkpointResponse?.checkpoint && typeof checkpointResponse.checkpoint === 'object' && !Array.isArray(checkpointResponse.checkpoint)
      ? /** @type {Record<string, unknown>} */ (checkpointResponse.checkpoint) : null
    const scope = envelope.scope && typeof envelope.scope === 'object' && !Array.isArray(envelope.scope) ? /** @type {Record<string, unknown>} */ (envelope.scope) : null
    const expectedSequence = envelope.sequence
    if (!checkpointResponse || checkpointResponse.ok !== true || !['stored', 'replayed'].includes(String(checkpointResponse.outcome))
      || !scope || !expectedSequence || typeof expectedSequence !== 'object'
      || !checkpoint || checkpoint.package_id !== envelope.package_id
      || checkpoint.business_id !== scope.business_id || checkpoint.authority_id !== scope.authority_id
      || checkpoint.authority_epoch !== scope.authority_epoch || checkpoint.outlet_id !== scope.outlet_id
      || checkpoint.device_id !== scope.device_id || checkpoint.ciphertext_sha256 !== envelope.ciphertext_sha256
      || canonicalJson(checkpoint.sequence) !== canonicalJson(expectedSequence)
      || typeof checkpoint.acknowledged_at !== 'string' || !Number.isFinite(Date.parse(checkpoint.acknowledged_at))) {
      throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_ACK_INVALID', 'The local authority did not confirm the exact encrypted recovery checkpoint and journal watermark. The saved package is retained for the same retry.')
    }
    return checkpoint
  }

  async #checkpointCloudJournal() {
    if (this.training || this.mode !== AUTHORITY_MODES.BAR_LOCAL || !this.session || !this.adapter) return
    if (!this.safeStorage?.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS-protected storage is unavailable; the local recovery checkpoint was not created.')
    const config = this.#readConfig()
    if (!config || config.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) return
    const authority = /** @type {ValidatedBarLocalAuthorityExpectedView} */ (config)
    const adapter = this.adapter
    const journal = adapter.journal
    const client = adapter.requireClient()
    const safeStorage = this.safeStorage
    const root = this.root
    const credential = this.#credentialStore().load()
    const scope = {
      business_id: authority.business_id,
      authority_id: authority.authority_id,
      authority_epoch: authority.authority_epoch,
      outlet_id: authority.active_outlet_id,
      device_id: credential?.device_id
    }
    if (typeof scope.device_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope.device_id)) {
      throw new BarLocalAdapterError('DEVICE_JOURNAL_SIGNING_UNAVAILABLE', 'This till has no verified device identity; the recovery checkpoint was not sent.')
    }
    const signingIdentity = this.#loadJournalCheckpointSigningIdentity(credential)
    const paths = this.#cloudJournalCheckpointPaths(root, scope)
    if (existsSync(paths.pending)) {
      let saved
      try { saved = JSON.parse(readFileSync(paths.pending, 'utf8')) }
      catch (cause) { throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_PENDING_INVALID', 'The saved encrypted cloud recovery checkpoint could not be read. It was preserved and not replaced.', { cause }) }
      const envelope = this.#validatePendingJournalCheckpoint(saved, scope, signingIdentity)
      const response = await client.adminStoreRecoveryCheckpoint(envelope)
      const acknowledgement = this.#assertJournalCheckpointAcknowledgement(response, envelope)
      const status = {
        version: 1,
        scope,
        sequence: envelope.sequence,
        log_sha256: envelope.sequence.log_sha256,
        package_id: envelope.package_id,
        acknowledged_at: acknowledgement.acknowledged_at
      }
      writeDurableAtomic(paths.status, safeStorage.encryptString(JSON.stringify(status)))
      unlinkSync(paths.pending)
      return
    }

    if (!journal || typeof journal.exportFrames !== 'function' || journal.closed === true) {
      throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The durable local operation journal is unavailable; the cloud recovery checkpoint was not created.')
    }
    if (journal.recovery?.torn_tail_bytes > 0 || journal.recovery?.repaired === true) {
      throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The durable local operation journal has incomplete tail evidence; the cloud recovery checkpoint was not created.')
    }
    const sourceFrames = journal.exportFrames()
    if (sourceFrames.length > 20000) throw new BarLocalAdapterError('DEVICE_JOURNAL_EXPORT_LIMIT', 'The local journal exceeds the supported encrypted checkpoint size. Preserve it and use the approved recovery process.')
    /** @type {Map<string, number>} */
    const revisions = new Map()
    const frames = sourceFrames.map((frame, index) => {
      if (frame.sequence !== index + 1 || !Number.isSafeInteger(frame.revision) || frame.revision < 1
        || typeof frame.operation_id !== 'string' || typeof frame.frame !== 'string') {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'The local journal sequence or operation identity is incomplete; the cloud checkpoint was not created.')
      }
      let record
      try { record = decodeJournalRecord(JSON.parse(frame.frame), journalProtection(safeStorage)) }
      catch (cause) { throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A local journal frame could not be verified with this Windows profile; the cloud checkpoint was not created.', { cause }) }
      const expectedRevision = (revisions.get(frame.operation_id) || 0) + 1
      const envelope = record.envelope && typeof record.envelope === 'object' && !Array.isArray(record.envelope)
        ? /** @type {Record<string, unknown>} */ (record.envelope) : null
      if (record.operation_id !== frame.operation_id || record.revision !== frame.revision || frame.revision !== expectedRevision
        || record.authority_id !== authority.authority_id || record.authority_epoch !== authority.authority_epoch
        || record.business_id !== authority.business_id || record.device_id !== scope.device_id
        || record.outlet_id !== authority.active_outlet_id || typeof record.payload_hash !== 'string'
        || typeof record.command !== 'string' || typeof record.state !== 'string' || !envelope
        || envelope.operation_id !== frame.operation_id || envelope.command !== record.command
        || envelope.authority_id !== authority.authority_id || envelope.authority_epoch !== authority.authority_epoch
        || envelope.business_id !== authority.business_id || envelope.device_id !== scope.device_id
        || envelope.outlet_id !== authority.active_outlet_id || !Number.isSafeInteger(envelope.contract_version)
        || !Number.isSafeInteger(envelope.payload_version) || !envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)
        || !envelope.expected_versions || typeof envelope.expected_versions !== 'object' || Array.isArray(envelope.expected_versions)
        || !Array.isArray(envelope.dependencies)
        || !(envelope.client_occurred_at === null || typeof envelope.client_occurred_at === 'string')) {
        throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A local journal frame does not match this till’s exact verified Bar scope and operation envelope; the cloud checkpoint was not created.')
      }
      let payloadHash
      try { payloadHash = payloadHashForEnvelope(envelope) }
      catch (cause) { throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A local journal operation payload could not be verified; the cloud checkpoint was not created.', { cause }) }
      if (payloadHash !== record.payload_hash) throw new BarLocalAdapterError('LOCAL_INTENT_RECOVERY_REQUIRED', 'A local journal operation payload hash does not match its saved record; the cloud checkpoint was not created.')
      revisions.set(frame.operation_id, expectedRevision)
      return { sequence: frame.sequence, operation_id: frame.operation_id, revision: frame.revision, record }
    })
    const plaintext = Buffer.from(canonicalJson({ frames }), 'utf8')
    if (plaintext.byteLength > 20 * 1024 * 1024) {
      plaintext.fill(0)
      throw new BarLocalAdapterError('DEVICE_JOURNAL_EXPORT_LIMIT', 'The exact local journal snapshot exceeds the supported encrypted checkpoint size. Preserve the till and use the approved recovery process.')
    }
    const sequence = {
      first: frames.length ? 1 : 0,
      last: frames.length,
      row_count: frames.length,
      log_sha256: createHash('sha256').update(plaintext).digest('hex')
    }
    let previousStatus = null
    if (existsSync(paths.status)) {
      try { previousStatus = JSON.parse(safeStorage.decryptString(readFileSync(paths.status))) }
      catch (cause) {
        plaintext.fill(0)
        throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_STATE_UNREADABLE', 'The protected cloud checkpoint receipt could not be verified. It was preserved; no replacement checkpoint was uploaded.', { cause })
      }
      if (!previousStatus || previousStatus.version !== 1 || canonicalJson(previousStatus.scope) !== canonicalJson(scope)
        || typeof previousStatus.log_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(previousStatus.log_sha256)
        || typeof previousStatus.package_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(previousStatus.package_id)
        || typeof previousStatus.acknowledged_at !== 'string' || !Number.isFinite(Date.parse(previousStatus.acknowledged_at))) {
        plaintext.fill(0)
        throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_STATE_UNREADABLE', 'The protected cloud checkpoint receipt does not match this Bar and till. It was preserved; no replacement checkpoint was uploaded.')
      }
      if (previousStatus.log_sha256 === sequence.log_sha256) {
        const age = Date.now() - Date.parse(previousStatus.acknowledged_at)
        if (age >= 0 && age < CLOUD_JOURNAL_CHECKPOINT_REFRESH_INTERVAL_MS) {
          plaintext.fill(0)
          return
        }
      }
    }
    let recipientRaw
    let scopeSalt
    let sharedSecret
    let contentKey
    let ephemeral
    let ciphertext
    try {
      const recipientResponse = await client.adminRecoveryCheckpointRecipient()
      const recipient = recipientResponse?.recipient && typeof recipientResponse.recipient === 'object' && !Array.isArray(recipientResponse.recipient)
        ? /** @type {Record<string, unknown>} */ (recipientResponse.recipient) : null
      if (!recipient || recipient.algorithm !== 'X25519-HKDF-SHA256-AES-256-GCM'
        || recipient.business_id !== scope.business_id || recipient.authority_id !== scope.authority_id
        || recipient.authority_epoch !== scope.authority_epoch
        || typeof recipient.public_key_b64 !== 'string' || typeof recipient.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(recipient.fingerprint)) {
        throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_RECIPIENT_INVALID', 'The local authority returned an invalid or differently scoped recovery encryption key. No journal data was uploaded.')
      }
      recipientRaw = Buffer.from(recipient.public_key_b64, 'base64')
      if (recipientRaw.length !== 32 || recipientRaw.toString('base64') !== recipient.public_key_b64
        || createHash('sha256').update(recipientRaw).digest('hex') !== recipient.fingerprint) {
        throw new BarLocalAdapterError('RECOVERY_CHECKPOINT_RECIPIENT_INVALID', 'The local authority recovery encryption key fingerprint does not match its public key. No journal data was uploaded.')
      }
      const recipientPublicKey = createPublicKey({ key: Buffer.concat([X25519_PUBLIC_SPKI_PREFIX, recipientRaw]), format: 'der', type: 'spki' })
      const packageId = randomUUID()
      const exportedAt = new Date().toISOString()
      const format = 'bar-local-recovery-checkpoint-v1'
      const version = 1
      scopeSalt = createHash('sha256').update(canonicalJson({
        format: 'bar-local-recovery-checkpoint-scope-v1',
        business_id: scope.business_id,
        authority_id: scope.authority_id,
        authority_epoch: scope.authority_epoch
      }), 'utf8').digest()
      ephemeral = generateKeyPairSync('x25519')
      sharedSecret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientPublicKey })
      contentKey = Buffer.from(hkdfSync('sha256', sharedSecret, scopeSalt, Buffer.from('bar-local-recovery-checkpoint-aes-256-gcm-v1', 'utf8'), 32))
      const nonce = randomBytes(12)
      const ephemeralDer = ephemeral.publicKey.export({ format: 'der', type: 'spki' })
      const ephemeralPublicKey = ephemeralDer.subarray(ephemeralDer.length - 32)
      const encryption = {
        algorithm: 'X25519-HKDF-SHA256-AES-256-GCM',
        ephemeral_public_key_b64: ephemeralPublicKey.toString('base64'),
        nonce_b64: nonce.toString('base64')
      }
      const unsignedAad = { format, version, scope, package_id: packageId, sequence, exported_at: exportedAt,
        key_fingerprint: recipient.fingerprint, encryption }
      const cipher = createCipheriv('aes-256-gcm', contentKey, nonce)
      cipher.setAAD(Buffer.from(canonicalJson(unsignedAad), 'utf8'))
      ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const tag = cipher.getAuthTag()
      const unsigned = {
        ...unsignedAad,
        encryption: { ...encryption, tag_b64: tag.toString('base64') },
        ciphertext_b64: ciphertext.toString('base64'),
        ciphertext_sha256: createHash('sha256').update(ciphertext).digest('hex')
      }
      const signature = signBytes(null, Buffer.from(canonicalJson(unsigned), 'utf8'), signingIdentity.privateKey).toString('base64')
      const checkpoint = { ...unsigned, signature_b64: signature }
      writeDurableAtomic(paths.pending, JSON.stringify(checkpoint))
      const response = await client.adminStoreRecoveryCheckpoint(checkpoint)
      const acknowledgement = this.#assertJournalCheckpointAcknowledgement(response, checkpoint)
      const status = {
        version: 1,
        scope,
        sequence,
        log_sha256: sequence.log_sha256,
        package_id: packageId,
        acknowledged_at: acknowledgement.acknowledged_at
      }
      writeDurableAtomic(paths.status, safeStorage.encryptString(JSON.stringify(status)))
      unlinkSync(paths.pending)
    } finally {
      plaintext.fill(0)
      scopeSalt?.fill(0)
      sharedSecret?.fill(0)
      contentKey?.fill(0)
      recipientRaw?.fill(0)
      ciphertext?.fill(0)
    }
  }
}

/**
 * Registers a fixed IPC surface for the local adapter. It does not expose SQL,
 * arbitrary HTTP, authority-file writes, or Supabase. The local service still
 * enforces actor, outlet, entitlement and capabilities for every operation.
 */
/**
 * @param {{ ipcMain: import('electron').IpcMain, app: import('electron').App, safeStorage: import('electron').SafeStorage, storageForPath?: ((path:string) => import('./profileStorage.js').Storage)|undefined, dialog?: import('electron').Dialog, buildProductId: string, workspaceHost?: import('../workspaceHost.js').WorkspaceHost | null, openDisplayWindow?: ((kind:string, options?: {displayId?:unknown, fullScreen?:unknown}) => unknown)|undefined, baseUserDataPath?: string, localWorkspaceUserDataPath?: string, onWorkspacePrepare?: ((request: {target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined}) => void|Promise<void>) | null, onWorkspaceStart?: ((request: {target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined}) => Promise<unknown>) | null, onWorkspaceSelected?: ((request: {target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined, generation?: number}) => Promise<unknown>) | null }} options
 */
export function registerBarLocalIpc({ ipcMain, app, safeStorage, storageForPath, dialog, buildProductId, workspaceHost = null, openDisplayWindow, baseUserDataPath, localWorkspaceUserDataPath, onWorkspacePrepare = null, onWorkspaceStart = null, onWorkspaceSelected = null }) {
  const basePathUserData = baseUserDataPath ?? app.getPath('userData')
  const localPathUserData = localWorkspaceUserDataPath ?? join(basePathUserData, LOCAL_BAR_WORKSPACE_DIR)
  const runtime = new BarLocalElectronRuntime({
    userDataPath: basePathUserData,
    baseUserDataPath: basePathUserData,
    localWorkspaceUserDataPath: localPathUserData,
    deferCloudStartup: workspaceHost !== null,
    storageForPath,
    safeStorage,
    buildProductId
  })
  const serverSetup = new ServerSetupOrchestrator({
    // ServerSetupOrchestrator's only setupOwner call is assembled from its
    // verified staged endpoint and secret fields; retain that producer/consumer
    // contract at this dependency seam without wrapping or changing the method.
    runtime: /** @type {ConstructorParameters<typeof ServerSetupOrchestrator>[0]['runtime']} */ (runtime),
    // The installer and owner record always belong to the isolated local Bar
    // child root, even while the visible chooser runs from the parent root.
    userDataPath: localPathUserData,
    basePath: typeof app.getAppPath === 'function' ? app.getAppPath() : process.cwd(),
    isPackaged: app.isPackaged === true,
    buildProductId,
    safeStorage: storageForPath?.(localPathUserData) ?? safeStorage,
    publishChooserSummary: (summary) => runtime.publishLocalBarChooserSummary(summary)
  })
  /**
   * Apply one workspace to the live runtime, wait for in-flight work, start any
   * application-level services the target needs, publish the new generation and
   * then ask the main process to re-enter the renderer. A failed preparation or
   * startup restores the neutral chooser root and leaves the previous workspace
   * fence in place; no profile file is copied or merged.
   * @param {{target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined, drain?: boolean, prepare: () => Promise<unknown>|unknown, start?: boolean}} options
   */
  const switchWorkspace = async ({ target, mode, drain = true, prepare, start = false }) => {
    if (!workspaceHost) {
      const result = await prepare()
      if (start && onWorkspaceStart) await onWorkspaceStart({ target, mode })
      if (onWorkspaceSelected) await onWorkspaceSelected({ target, mode })
      return result
    }
    const transition = workspaceHost.beginSwitch(target)
    if (onWorkspacePrepare) {
      try { await onWorkspacePrepare({ target, mode }) }
      catch (error) {
        if (!transition.unchanged) workspaceHost.cancelSwitch()
        throw error
      }
    }
    if (transition.unchanged) {
      const result = await prepare()
      if (start && onWorkspaceStart) await onWorkspaceStart({ target, mode })
      if (onWorkspaceSelected) await onWorkspaceSelected({ target, mode })
      return { ...(result && typeof result === 'object' ? result : {}), switched: true, restart_required: false, workspace: target }
    }
    if (drain) {
      const idle = await workspaceHost.waitForIdle()
      if (!idle) {
        workspaceHost.cancelSwitch()
        throw new BarLocalAdapterError(
          'WORKSPACE_BUSY',
          'A saved operation is still finishing. Wait for it to complete, then choose the business again. No workspace was changed.'
        )
      }
    }
    let result
    try {
      result = await prepare()
      if (start && onWorkspaceStart) await onWorkspaceStart({ target, mode })
    } catch (error) {
      workspaceHost.cancelSwitch()
      try { runtime.enterChooserWorkspace() }
      catch (rollbackError) { runtime.logger.warn?.('[BarLocal] Could not restore the chooser root after a failed workspace switch.', rollbackError) }
      if (target === 'cloud') {
        // A failed Restaurant boot may have registered some cloud handlers. Keep
        // the host on the neutral chooser so those partial handlers stay fenced
        // and the renderer can show the recorded startup failure.
        try {
          if (workspaceHost.previousState !== 'chooser') {
            workspaceHost.beginSwitch('chooser')
            const completed = workspaceHost.completeSwitch()
            if (onWorkspaceSelected) await onWorkspaceSelected({ target: 'chooser', generation: completed.generation })
          } else if (onWorkspaceSelected) {
            await onWorkspaceSelected({ target: 'chooser', generation: workspaceHost.generation })
          }
        } catch (fenceError) {
          runtime.logger.error?.('[BarLocal] Could not fence the failed Restaurant workspace.', fenceError)
        }
      }
      throw error
    }
    const completed = workspaceHost.completeSwitch()
    if (onWorkspaceSelected) await onWorkspaceSelected({ target, mode, generation: completed.generation })
    return { ...(result && typeof result === 'object' ? result : {}), switched: true, restart_required: false, workspace: target, generation: completed.generation }
  }
  if (runtime.training) {
    runtime.trainingSupervisor = new TrainingSupervisor({
      userDataPath: app.getPath('userData'), safeStorage,
      payloadDir: app.isPackaged ? join(process.resourcesPath, 'bar-local-server') : join(app.getAppPath(), 'build', 'bar-local-server')
    })
    let closing = false
    app.on('before-quit', (event) => {
      if (closing) return
      event.preventDefault()
      closing = true
      runtime.close()
      void runtime.trainingSupervisor?.stop().then(() => app.exit(0), () => app.exit(1))
    })
  }
  // Fence every subsequently registered cloud IPC handler when this device
  // is showing the chooser or the local Bar workspace. The same wrapper also
  // tracks in-flight work so a business switch can drain before it changes
  // authority. This is defense in depth behind the renderer startup gate: an
  // old screen, direct renderer call, or stale cached session cannot reach the
  // other workspace's handlers.
  const registerHandler = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => registerHandler(channel, async (event, ...args) => {
    const channelName = String(channel)
    const isLocalAuthorityOperation = channelName.startsWith('barLocal:')
    if (workspaceHost) workspaceHost.assertChannelAllowed(channelName)
    if (runtime.training && (channelName.startsWith('barLocal:serverSetup') || ['barLocal:selectCloudWorkspace', 'barLocal:selectLocalBarWorkspace', 'barLocal:showWorkspaceChooser', 'barLocal:openLocalBarWorkspace', 'barLocal:pairDevice', 'barLocal:startPairing', 'barLocal:setupOwner', 'barLocal:resumeProvisioning'].includes(channelName))) {
      throw new BarLocalAdapterError('WRONG_AUTHORITY', 'Practice mode cannot install a live server, join another Bar or switch to cloud.')
    }
    // Local setup always reads and writes the isolated child profile. Entering
    // that root on the first setup call keeps the parent chooser/cloud profile
    // untouched; read-only status checks use recovery mode so a corrupt
    // protected profile can still open its repair screen.
    if (workspaceHost && WorkspaceHost.isLocalSetupChannel(channelName) && workspaceHost.isChooser() && runtime.userDataPath !== runtime.localWorkspaceUserDataPath) {
      const readOnlySetupCheck = ['barLocal:serverSetupPreflight', 'barLocal:serverSetupStatus', 'barLocal:serverSetupCancel'].includes(channelName)
      runtime.enterLocalBarWorkspace({ mode: readOnlySetupCheck ? 'recovery' : 'open' })
    }
    if (runtime.restartRequired && isLocalAuthorityOperation && !['barLocal:getStatus', 'barLocal:getChooserEntry', 'barLocal:showWorkspaceChooser'].includes(channelName)) {
      throw new BarLocalAdapterError('LOCAL_SETUP_COMMITTED', 'Local setup was committed. Finish opening the local Bar workspace before signing in or trading; do not repeat setup or pairing.')
    }
    if (!workspaceHost && (runtime.mode === AUTHORITY_MODES.BAR_LOCAL || runtime.provisioning || runtime.restartRequired || runtime.cloudStartupDeferred || runtime.switchingWorkspace) && !isLocalAuthorityOperation && !channelName.startsWith('barGuides:') && !channelName.startsWith('update:')) {
      throw new BarLocalAdapterError('LOCAL_WORKSPACE_NOT_ROUTED', 'This Bar installation is committed to its local authority. This cloud-backed action is blocked until its local workflow is connected.')
    }
    if (runtime.switchingWorkspace && isLocalAuthorityOperation && !['barLocal:getStatus', 'barLocal:desktopUpdateStatus', 'barLocal:selectCloudWorkspace', 'barLocal:selectLocalBarWorkspace', 'barLocal:showWorkspaceChooser'].includes(channelName)) {
      throw new BarLocalAdapterError('WORKSPACE_SWITCHING', 'The selected business is changing. Wait for the normal app to reopen before continuing.')
    }
    if (runtime.desktopUpdateInProgress && isLocalAuthorityOperation
      && !['barLocal:getStatus', 'barLocal:desktopUpdateStatus'].includes(channelName)) {
      throw new BarLocalAdapterError('UPDATE_IN_PROGRESS', 'A signed desktop update is being prepared. Wait for the application to close before continuing local Bar work.')
    }
    // The updater owns the workspace fence while it drains in-flight work.
    // Tracking its own IPC request as an operation would keep waitForIdle()
    // waiting on itself until timeout, so let the updater perform its explicit
    // drain after setting the fence.
    const release = channelName === 'barLocal:desktopUpdateInstall'
      ? () => {}
      : workspaceHost?.beginOperation(channelName)
    try {
      return await listener(event, ...args)
    } finally {
      release?.()
    }
  })
  // Welcome's blank-PC restore source uses a separately verified Supabase
  // Recovery account. Credentials and bearer tokens remain in this main-process
  // closure; renderer requests can select only an owner-linked scope returned
  // by the authenticated receiver. No local Bar admin session is assumed.
  const publicBarRecovery = createPublicBarRecoveryClient()
  /** @type {Awaited<ReturnType<typeof publicBarRecovery.signIn>>|null} */
  let publicRecoverySession = null
  let publicRecoverySessionLoaded = false
  let publicRecoverySessionRevision = 0
  /** @type {Promise<Awaited<ReturnType<typeof publicBarRecovery.signIn>>>|null} */
  let publicRecoverySessionRefresh = null
  /** @type {Awaited<ReturnType<typeof publicBarRecovery.listOwnedBars>>} */
  let publicRecoveryOwnedBars = []
  /** Prepared cloud set metadata stays OS-protected until the replacement importer stages it. */
  /** @type {{set_directory:string,key_bundle_sha256:string,key_source:'owner_bundle'|'vendor_escrow',package_id:string,business_id:string,authority_id:string,authority_epoch:number,recoverable_at:string,target_time:string,external_assets:'complete'|'verified_empty',device_journals:'complete'|'verified_empty',pending_operations:'complete'|'verified_empty'}|null} */
  let preparedCloudRecoverySelection = null
  const cloudRecoveryStorageRoot = join(basePathUserData, 'bar-local', 'cloud-recovery')
  const preparedCloudRecoverySelectionPath = join(cloudRecoveryStorageRoot, 'prepared-selection.bin')
  const publicRecoverySessionPath = join(cloudRecoveryStorageRoot, 'auth-session.bin')
  const assertCloudRecoveryStorageRoot = async (create = false) => {
    if (create) await fsPromises.mkdir(cloudRecoveryStorageRoot, { recursive: true, mode: 0o700 })
    const info = await fsPromises.lstat(cloudRecoveryStorageRoot)
    if (!info.isDirectory() || info.isSymbolicLink()
      || (await fsPromises.realpath(cloudRecoveryStorageRoot)).toLowerCase() !== resolve(cloudRecoveryStorageRoot).toLowerCase()) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_STORAGE_UNAVAILABLE', 'The private local cloud-recovery folder is linked or unavailable. No replacement data was accepted.')
    }
  }
  const persistPreparedCloudRecoverySelection = async (selection) => {
    if (!safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the prepared recovery selection cannot be saved safely.')
    await assertCloudRecoveryStorageRoot(true)
    const record = { version: 1, ...selection }
    writeDurableAtomic(preparedCloudRecoverySelectionPath, safeStorage.encryptString(JSON.stringify(record)))
  }
  const readPreparedCloudRecoverySelection = async () => {
    let rootInfo
    try { rootInfo = await fsPromises.lstat(cloudRecoveryStorageRoot) }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
      || (await fsPromises.realpath(cloudRecoveryStorageRoot)).toLowerCase() !== resolve(cloudRecoveryStorageRoot).toLowerCase()) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_STORAGE_UNAVAILABLE', 'The private local cloud-recovery folder is linked or unavailable. Preserve it and check recovery status.')
    }
    let info
    try { info = await fsPromises.lstat(preparedCloudRecoverySelectionPath) }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 1024 * 1024) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SELECTION_INVALID', 'The saved prepared cloud-recovery selection is linked or malformed. Preserve it for inspection.')
    }
    if (!safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the prepared recovery selection cannot be opened safely.')
    let record
    try { record = JSON.parse(safeStorage.decryptString(readFileSync(preparedCloudRecoverySelectionPath))) }
    catch (error) { throw new BarLocalAdapterError('CLOUD_RECOVERY_SELECTION_INVALID', 'The saved prepared cloud-recovery selection cannot be authenticated. Preserve it for inspection.', { cause: error }) }
    const legacyKeys = ['version', 'set_directory', 'key_bundle_sha256', 'package_id', 'business_id', 'authority_id', 'authority_epoch', 'recoverable_at', 'target_time']
    const withoutSource = [...legacyKeys, 'external_assets', 'device_journals', 'pending_operations']
    const expectedKeys = [...withoutSource, 'key_source']
    const recordKeys = record && typeof record === 'object' && !Array.isArray(record) ? Object.keys(record).sort().join('|') : ''
    const isLegacyEmptyOnly = recordKeys === legacyKeys.slice().sort().join('|')
    const isCurrentWithoutSource = recordKeys === withoutSource.slice().sort().join('|')
    const hasKeySource = recordKeys === expectedKeys.slice().sort().join('|')
    const isExplicitTime = value => typeof value === 'string'
      && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      && Number.isFinite(Date.parse(value))
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || (!isLegacyEmptyOnly && !isCurrentWithoutSource && !hasKeySource)
      || record.version !== 1 || typeof record.set_directory !== 'string'
      || !/^[a-f0-9]{64}$/.test(String(record.key_bundle_sha256 || ''))
      || (hasKeySource && !['owner_bundle', 'vendor_escrow'].includes(String(record.key_source)))
      || !replacementUuid.test(String(record.package_id || ''))
      || !replacementUuid.test(String(record.business_id || '')) || !replacementUuid.test(String(record.authority_id || ''))
      || !Number.isSafeInteger(record.authority_epoch) || record.authority_epoch < 0
      || !isExplicitTime(record.recoverable_at) || !isExplicitTime(record.target_time)
      || Date.parse(record.target_time) > Date.parse(record.recoverable_at)
      || (!isLegacyEmptyOnly && !['complete', 'verified_empty'].includes(record.external_assets))
      || (!isLegacyEmptyOnly && !['complete', 'verified_empty'].includes(record.device_journals))
      || (!isLegacyEmptyOnly && !['complete', 'verified_empty'].includes(record.pending_operations))) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SELECTION_INVALID', 'The saved prepared cloud-recovery selection has invalid Bar identity or time evidence. Preserve it for inspection.')
    }
    const scopeRoot = join(cloudRecoveryStorageRoot, record.business_id, record.authority_id, String(record.authority_epoch))
    const expectedDirectory = join(scopeRoot, 'replacement-sets', `recovery-set-${record.package_id}`)
    if (resolve(record.set_directory).toLowerCase() !== resolve(expectedDirectory).toLowerCase()) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SELECTION_INVALID', 'The prepared recovery folder does not match its saved Bar and package identity.')
    }
    const setInfo = await fsPromises.lstat(expectedDirectory)
    if (!setInfo.isDirectory() || setInfo.isSymbolicLink()
      || (await fsPromises.realpath(expectedDirectory)).toLowerCase() !== resolve(expectedDirectory).toLowerCase()) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SELECTION_INVALID', 'The prepared encrypted recovery set is linked or unavailable. Preserve it for inspection.')
    }
    return Object.freeze({
      set_directory: expectedDirectory,
      key_bundle_sha256: record.key_bundle_sha256,
      key_source: hasKeySource ? record.key_source : 'owner_bundle',
      package_id: record.package_id,
      business_id: record.business_id,
      authority_id: record.authority_id,
      authority_epoch: record.authority_epoch,
      recoverable_at: record.recoverable_at,
      target_time: record.target_time,
      external_assets: isLegacyEmptyOnly ? 'verified_empty' : record.external_assets,
      device_journals: isLegacyEmptyOnly ? 'verified_empty' : record.device_journals,
      pending_operations: isLegacyEmptyOnly ? 'verified_empty' : record.pending_operations
    })
  }
  const clearPreparedCloudRecoverySelection = async () => {
    await assertCloudRecoveryStorageRoot(false).catch(error => { if (error?.code !== 'ENOENT') throw error })
    await fsPromises.rm(preparedCloudRecoverySelectionPath, { force: true }).catch(error => { if (error?.code !== 'ENOENT') throw error })
    preparedCloudRecoverySelection = null
  }
  const validatePersistedPublicRecoverySession = (value) => {
    const exactKeys = (record, keys) => record && typeof record === 'object' && !Array.isArray(record)
      && Object.keys(record).sort().join('|') === [...keys].sort().join('|')
    const projectOrigin = typeof value?.project_origin === 'string' ? value.project_origin : ''
    const parsedProjectOrigin = (() => { try { return new URL(projectOrigin) } catch { return null } })()
    if (!exactKeys(value, ['version', 'project_origin', 'session']) || value.version !== 2
        || !parsedProjectOrigin || parsedProjectOrigin.protocol !== 'https:'
        || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsedProjectOrigin.hostname)
        || parsedProjectOrigin.origin !== projectOrigin
        || !exactKeys(value.session, ['access_token', 'refresh_token', 'expires_at', 'user_id', 'email'])) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_INVALID', 'The saved recovery sign-in is malformed. Preserve the protected file and sign in again.')
    }
    const session = value.session
    if (typeof session.access_token !== 'string' || session.access_token.length > 8192
        || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(session.access_token)
        || typeof session.refresh_token !== 'string' || session.refresh_token.length < 16 || session.refresh_token.length > 8192
        || !replacementUuid.test(String(session.user_id || ''))
        || typeof session.email !== 'string' || session.email.length < 3 || session.email.length > 320
        || !Number.isSafeInteger(session.expires_at) || session.expires_at < 0) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_INVALID', 'The saved recovery sign-in is incomplete. Preserve the protected file and sign in again.')
    }
    return Object.freeze({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at,
      user_id: session.user_id,
      email: session.email,
      project_origin: projectOrigin
    })
  }
  const readPersistedPublicRecoverySession = async () => {
    let rootInfo
    try { rootInfo = await fsPromises.lstat(cloudRecoveryStorageRoot) }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()
        || (await fsPromises.realpath(cloudRecoveryStorageRoot)).toLowerCase() !== resolve(cloudRecoveryStorageRoot).toLowerCase()) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_STORAGE_UNAVAILABLE', 'The private local cloud-recovery folder is linked or unavailable. No saved recovery sign-in was loaded.')
    }
    let info
    try { info = await fsPromises.lstat(publicRecoverySessionPath) }
    catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 64 * 1024) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_INVALID', 'The protected recovery sign-in file is linked or malformed. Preserve it for inspection.')
    }
    if (!safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the saved recovery sign-in cannot be opened safely.')
    try {
      const decoded = JSON.parse(safeStorage.decryptString(readFileSync(publicRecoverySessionPath)))
      const restored = validatePersistedPublicRecoverySession(decoded)
      if (restored.project_origin !== publicBarRecovery.getProjectConfig().origin) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_PROJECT_MISMATCH', 'The saved recovery sign-in belongs to a different recovery project. Sign in again using this Bar’s configured recovery account.')
      }
      return restored
    } catch (error) {
      if (error instanceof BarLocalAdapterError) throw error
      throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_INVALID', 'The protected recovery sign-in could not be decrypted. Preserve it for inspection and sign in again.', { cause: error })
    }
  }
  const persistPublicRecoverySession = async (session) => {
    if (!safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; the recovery sign-in was not saved.')
    await assertCloudRecoveryStorageRoot(true)
    const projectOrigin = typeof session?.project_origin === 'string' ? session.project_origin : ''
    const validated = validatePersistedPublicRecoverySession({
      version: 2,
      project_origin: projectOrigin,
      session: {
        access_token: session?.access_token,
        refresh_token: session?.refresh_token,
        expires_at: session?.expires_at,
        user_id: session?.user_id,
        email: session?.email
      }
    })
    const persisted = {
      version: 2,
      project_origin: validated.project_origin,
      session: {
        access_token: validated.access_token,
        refresh_token: validated.refresh_token,
        expires_at: validated.expires_at,
        user_id: validated.user_id,
        email: validated.email
      }
    }
    writeDurableAtomic(publicRecoverySessionPath, safeStorage.encryptString(JSON.stringify(persisted)))
  }
  const clearPersistedPublicRecoverySession = async () => {
    await assertCloudRecoveryStorageRoot(false).catch(error => { if (error?.code !== 'ENOENT') throw error })
    let info
    try { info = await fsPromises.lstat(publicRecoverySessionPath) }
    catch (error) { if (error?.code === 'ENOENT') return; throw error }
    if (!info.isFile() || info.isSymbolicLink()) throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_INVALID', 'The protected recovery sign-in path is not a regular file. Preserve it for inspection.')
    await fsPromises.unlink(publicRecoverySessionPath)
    if (process.platform !== 'win32') {
      const directory = openSync(cloudRecoveryStorageRoot, 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  }
  const ensurePublicRecoverySessionLoaded = async () => {
    if (publicRecoverySessionLoaded) return
    const revision = publicRecoverySessionRevision
    const restored = await readPersistedPublicRecoverySession()
    if (revision !== publicRecoverySessionRevision) return
    publicRecoverySession = restored
    publicRecoverySessionLoaded = true
  }
  const assertCloudSyncPublicExchange = () => {
    throw new BarLocalAdapterError('NETWORK_POLICY', 'Public recovery and licence exchanges require an approved Cloud Sync worker integration. Local backups, recovery kits and signed grant import remain available.')
  }
  const requirePublicRecoverySession = async () => {
    await ensurePublicRecoverySessionLoaded()
    if (!publicRecoverySession) throw new BarLocalAdapterError('CLOUD_RECOVERY_SIGN_IN_REQUIRED', 'Sign in to the verified recovery account before listing saved Bars.')
    if (publicRecoverySession.project_origin !== publicBarRecovery.getProjectConfig().origin) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_PROJECT_MISMATCH', 'The saved recovery sign-in belongs to a different recovery project. Sign in again using this Bar’s configured recovery account.')
    }
    // §5 item 1/NEXT-13: refreshing the saved session POSTs to /auth/v1/token.
    // Token refresh is part of the licence enrolment purpose, so it is
    // allowed under 'full' and 'licence_only'; encrypted-recovery package
    // operations remain 'full'-only and are gated at their handlers. A
    // still-valid session needs no network and stays usable read-only via
    // the service routes, which enforce their own purpose gates.
    if (publicRecoverySession.expires_at <= Date.now() + 30_000 && !['full', 'licence_only'].includes(await runtime.networkPolicy())) {
      throw new BarLocalAdapterError('NETWORK_POLICY', 'Refreshing the recovery-account session over the internet is disabled by this Bar network policy. Local recovery paths remain available.')
    }
    if (publicRecoverySession.expires_at <= Date.now() + 30_000) {
      assertCloudSyncPublicExchange()
      if (!publicRecoverySessionRefresh) {
        const revision = publicRecoverySessionRevision
        const previousSession = publicRecoverySession
        let refreshPromise
        refreshPromise = (async () => {
          try {
            const refreshed = await publicBarRecovery.refresh(previousSession)
            if (revision !== publicRecoverySessionRevision || publicRecoverySession !== previousSession) {
              throw new BarLocalAdapterError('CLOUD_RECOVERY_SESSION_CHANGED', 'The recovery account changed while its sign-in was refreshing. Retry from the current account.')
            }
            await persistPublicRecoverySession(refreshed)
            publicRecoverySession = refreshed
            return refreshed
          } catch (error) {
            publicRecoveryOwnedBars = []
            throw error
          } finally {
            if (publicRecoverySessionRefresh === refreshPromise) publicRecoverySessionRefresh = null
          }
        })()
        publicRecoverySessionRefresh = refreshPromise
      }
      publicRecoverySession = await publicRecoverySessionRefresh
    }
    return publicRecoverySession
  }
  /**
   * Persist a Main-minted recovery session atomically (revision-fenced so
   * an in-flight refresh of the previous account cannot overwrite it).
   * §5 follow-up 1: sign-in/sign-up/verify all mint tokens in Main through
   * this one path; the renderer never constructs a Supabase auth client.
   */
  const persistPublicRecoveryAuthSession = async (signedIn) => {
    if (!safeStorage.isEncryptionAvailable()) throw new BarLocalAdapterError('SECURE_STORAGE_UNAVAILABLE', 'OS secure storage is unavailable; a recovery account cannot be kept signed in safely.')
    const recoveryProject = publicBarRecovery.getProjectConfig()
    const scopedSession = Object.freeze({ ...signedIn, project_origin: recoveryProject.origin })
    const previousSession = publicRecoverySession
    publicRecoverySessionRevision += 1
    publicRecoverySessionRefresh = null
    publicRecoverySession = null
    try { await persistPublicRecoverySession(scopedSession) }
    catch (error) {
      publicRecoverySession = previousSession
      throw error
    }
    publicRecoveryOwnedBars = []
    publicRecoverySession = scopedSession
    publicRecoverySessionLoaded = true
    return { signed_in: true, email: signedIn.email, user_id: signedIn.user_id, project_origin: recoveryProject.origin }
  }
  const assertRecoveryAuthRequest = async (request) => {
    assertCloudSyncPublicExchange()
    // NEXT-13 licence enrolment purpose: recovery-account auth (sign-up /
    // sign-in / verify / resend) is the account-to-business link step for
    // licence delivery, so it is allowed under 'full' and 'licence_only'.
    // Encrypted-recovery package operations stay 'full'-only (gated at the
    // download handler); reporting remains service-purpose-gated. No other
    // purpose is widened by the session existing.
    const policy = await runtime.networkPolicy()
    if (policy !== 'full' && policy !== 'licence_only') {
      throw new BarLocalAdapterError('NETWORK_POLICY', 'Recovery-account sign-in over the internet is disabled by this Bar network policy. Only Cloud Sync may use the internet; use the local recovery paths instead.')
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Enter the recovery account email and password.')
    }
    const recoveryProject = publicBarRecovery.getProjectConfig()
    if (request.expected_project_origin !== undefined
      && (typeof request.expected_project_origin !== 'string' || request.expected_project_origin !== recoveryProject.origin)) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_PROJECT_MISMATCH', 'The configured local Bar recovery project does not match this recovery account session. No sign-in was saved.')
    }
    return recoveryProject
  }
  ipcMain.handle('barLocal:cloudRecoverySignIn', async (_event, request = {}) => {
    await assertRecoveryAuthRequest(request)
    const signedIn = await publicBarRecovery.signIn(request?.email, request?.password)
    return persistPublicRecoveryAuthSession(signedIn)
  })
  ipcMain.handle('barLocal:cloudRecoverySignUp', async (_event, request = {}) => {
    const recoveryProject = await assertRecoveryAuthRequest(request)
    const result = await publicBarRecovery.signUp(request?.email, request?.password)
    if (result.state === 'signed_in') return persistPublicRecoveryAuthSession(result.session)
    return { signed_in: false, verification_pending: true, project_origin: recoveryProject.origin }
  })
  ipcMain.handle('barLocal:cloudRecoveryVerifyOtp', async (_event, request = {}) => {
    await assertRecoveryAuthRequest(request)
    const signedIn = await publicBarRecovery.verifyOtp(request?.email, request?.token)
    return persistPublicRecoveryAuthSession(signedIn)
  })
  ipcMain.handle('barLocal:cloudRecoveryResendVerification', async (_event, request = {}) => {
    const recoveryProject = await assertRecoveryAuthRequest(request)
    await publicBarRecovery.resendVerification(request?.email)
    return { sent: true, project_origin: recoveryProject.origin }
  })
  ipcMain.handle('barLocal:cloudRecoverySessionStatus', async () => {
    let projectOrigin = ''
    try { projectOrigin = publicBarRecovery.getProjectConfig().origin }
    catch (error) {
      const message = error instanceof Error ? error.message.replace(/[\r\n\t]+/g, ' ').slice(0, 250) : 'The recovery project is not configured.'
      return { signed_in: false, project_origin: '', session_error: message }
    }
    try {
      await ensurePublicRecoverySessionLoaded()
      if (!publicRecoverySession) return { signed_in: false, project_origin: projectOrigin }
      if (publicRecoverySession.project_origin !== projectOrigin) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_PROJECT_MISMATCH', 'The saved recovery sign-in belongs to a different recovery project. Sign in again using this Bar’s configured recovery account.')
      }
      return { signed_in: true, email: publicRecoverySession.email, user_id: publicRecoverySession.user_id, project_origin: publicRecoverySession.project_origin }
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/[\r\n\t]+/g, ' ').slice(0, 250) : 'The protected recovery sign-in could not be read.'
      // Preserve invalid or older encrypted records and let the owner re-sign
      // in. Sign-in replaces the record atomically only after Auth succeeds.
      return { signed_in: false, project_origin: projectOrigin, session_error: message }
    }
  })
  ipcMain.handle('barLocal:cloudRecoveryListOwnedBars', async () => {
    assertCloudSyncPublicExchange()
    const session = await requirePublicRecoverySession()
    publicRecoveryOwnedBars = await publicBarRecovery.listOwnedBars(session.access_token)
    return publicRecoveryOwnedBars.map(({ authority_public_key_b64: _publicKey, authority_key_fingerprint: _fingerprint, ...bar }) => bar)
  })
  ipcMain.handle('barLocal:cloudRecoveryListRestorePoints', async (_event, requestedScope) => {
    assertCloudSyncPublicExchange()
    const session = await requirePublicRecoverySession()
    const businessId = typeof requestedScope?.business_id === 'string' ? requestedScope.business_id : ''
    const authorityId = typeof requestedScope?.authority_id === 'string' ? requestedScope.authority_id : ''
    const authorityEpoch = requestedScope?.authority_epoch
    const exactOwnedScope = publicRecoveryOwnedBars.find(bar => bar.business_id === businessId
      && bar.authority_id === authorityId && bar.authority_epoch === authorityEpoch)
    if (!exactOwnedScope) throw new BarLocalAdapterError('CLOUD_RECOVERY_SCOPE_UNAVAILABLE', 'Refresh the verified recovery account’s Bar list and select one of its exact saved authority scopes.')
    return publicBarRecovery.listRestorePoints(session.access_token, exactOwnedScope)
  })
  ipcMain.handle('barLocal:cloudRecoveryPrepareReplacement', async (event, request = {}) => {
    let recoveryKeys = null
    let passphrase = ''
    try {
      const session = await requirePublicRecoverySession()
      const keys = ['business_id', 'authority_id', 'authority_epoch', 'package_id', 'target_time', 'key_passphrase']
      if (!request || typeof request !== 'object' || Array.isArray(request)
        || Object.keys(request).sort().join('|') !== keys.slice().sort().join('|')) {
        throw new BarLocalAdapterError('VALIDATION_FAILED', 'Select one verified Bar and recovery point, choose a timezone-aware restore time, and enter the separate recovery-key passphrase.')
      }
      passphrase = typeof request.key_passphrase === 'string' ? request.key_passphrase : ''
      request.key_passphrase = ''
    const exactOwnedScope = publicRecoveryOwnedBars.find(bar => bar.business_id === request.business_id
      && bar.authority_id === request.authority_id && bar.authority_epoch === request.authority_epoch)
    if (!exactOwnedScope) throw new BarLocalAdapterError('CLOUD_RECOVERY_SCOPE_UNAVAILABLE', 'Refresh the verified recovery account’s Bar list and select one of its exact saved authority scopes.')
    if (typeof request.package_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.package_id)) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_PACKAGE_REQUIRED', 'Select one exact confirmed recovery point for this Bar.')
    }
    const targetTime = typeof request.target_time === 'string' ? request.target_time : ''
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(targetTime)
      || !Number.isFinite(Date.parse(targetTime)) || Date.parse(targetTime) > Date.now()) {
      throw new BarLocalAdapterError('RECOVERY_TIME_REQUIRED', 'Choose a valid restore time. The Welcome screen converts its local time-zone selection to an explicit timestamp.')
    }
    assertCloudSyncPublicExchange()
    const points = await publicBarRecovery.listRestorePoints(session.access_token, exactOwnedScope)
    const selectedPoint = points.find(point => point.package_id === request.package_id)
    if (!selectedPoint) throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_UNAVAILABLE', 'Refresh the selected Bar’s signed recovery points and choose an exact point returned by the authenticated receiver.')
    if (Date.parse(targetTime) > Date.parse(selectedPoint.recoverable_at)) {
      throw new BarLocalAdapterError('RECOVERY_TIME_AFTER_POINT', 'Choose a restore time at or before this signed cloud point’s last recoverable time.')
    }
    if (!['complete', 'verified_empty'].includes(selectedPoint.external_assets)
      || !['complete', 'verified_empty'].includes(selectedPoint.device_journals)
      || !['complete', 'verified_empty'].includes(selectedPoint.pending_operations)) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_COVERAGE_UNKNOWN', 'The signed recovery point does not prove complete or verified-empty coverage for every artifact group. No package was downloaded.')
    }
    if (passphrase.length > 4096) {
      throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'The recovery-key passphrase is too long.')
    }
    let keyBundleSha256 = ''
    if (passphrase.length < 1) {
      // Custodial recovery: the owner account authorizes reading the escrowed
      // key, so no client-held key file or passphrase is needed.
      const escrowed = await runtime.adminLoadEscrowedRecoveryKey()
      const keyMaterial = typeof escrowed?.key_material === 'string' ? escrowed.key_material : ''
      keyBundleSha256 = createHash('sha256').update(keyMaterial, 'utf8').digest('hex')
      const synthesized = synthesizeRecoveryKeyBundle(keyMaterial)
      recoveryKeys = unlockOwnerRecoveryKeys(synthesized.bundle, synthesized.passphrase)
      synthesized.passphrase = ''
    } else {
      if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The separately held recovery-key file picker is unavailable in this app build.')

      const window = BrowserWindow.fromWebContents(event.sender)
      const keyDialog = { title: 'Choose the separately held Bar recovery-key bundle', properties: ['openFile'], filters: [{ name: 'Bar recovery key bundle', extensions: ['json'] }] }
      const selection = window ? await dialog.showOpenDialog(window, keyDialog) : await dialog.showOpenDialog(keyDialog)
      if (selection.canceled || selection.filePaths.length !== 1) return { cancelled: true }
      const keyInfo = lstatSync(selection.filePaths[0])
      if (!keyInfo.isFile() || keyInfo.isSymbolicLink() || keyInfo.size < 2 || keyInfo.size > 1024 * 1024) {
        throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'Choose a regular recovery-key JSON file no larger than 1 MiB. A link or oversized file is not accepted.')
      }
      const keyFileContents = readFileSync(selection.filePaths[0], 'utf8')
      const keyBundle = JSON.parse(keyFileContents)
      keyBundleSha256 = createHash('sha256').update(keyFileContents, 'utf8').digest('hex')
      const bundleKeys = ['algorithm', 'ciphertext', 'nonce', 'salt', 'tag', 'version']
      if (!keyBundle || typeof keyBundle !== 'object' || Array.isArray(keyBundle)
        || Object.keys(keyBundle).sort().join('|') !== bundleKeys.slice().sort().join('|')) {
        throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The selected recovery-key bundle has an unsupported shape. Choose the separate key file created for this Bar.')
      }
      recoveryKeys = unlockOwnerRecoveryKeys(keyBundle, passphrase)
      passphrase = ''
    }

      const ownedTrust = {
        authority_public_key_b64: exactOwnedScope.authority_public_key_b64,
        authority_key_fingerprint: exactOwnedScope.authority_key_fingerprint
      }
      const cloudScope = {
        business_id: exactOwnedScope.business_id,
        authority_id: exactOwnedScope.authority_id,
        authority_epoch: exactOwnedScope.authority_epoch
      }
      const recoveryStorageRoot = join(basePathUserData, 'bar-local', 'cloud-recovery')
      const scopedRecoveryRoot = join(recoveryStorageRoot, cloudScope.business_id, cloudScope.authority_id, String(cloudScope.authority_epoch))
      const packageRoot = join(scopedRecoveryRoot, 'downloads')
      const materializedRoot = join(scopedRecoveryRoot, 'replacement-sets')
      await fsPromises.mkdir(recoveryStorageRoot, { recursive: true, mode: 0o700 })
      const packageDirectory = join(packageRoot, request.package_id)
      let downloaded
      if (existsSync(packageDirectory)) {
        downloaded = await readDownloadedCloudRecoveryPackage(packageDirectory, cloudScope, ownedTrust)
      } else {
        const project = publicBarRecovery.getProjectConfig()
        if ((await runtime.networkPolicy()) !== 'full') {
          throw new BarLocalAdapterError('NETWORK_POLICY', 'Downloading encrypted recovery packages requires Full Cloud Sync on this Bar. Licence connection and local recovery paths remain available.')
        }
        downloaded = await downloadCloudRecoveryPackage({
          projectOrigin: project.origin,
          publishableKey: project.key,
          jwt: session.access_token,
          timeoutMs: 240_000,
          packageRoot,
          scope: cloudScope,
          packageId: request.package_id
        })
        // Re-read from the immutable on-disk package so the materializer uses
        // the exact bytes that were durably downloaded and acknowledged.
        downloaded = await readDownloadedCloudRecoveryPackage(downloaded.package_directory, cloudScope, ownedTrust)
      }
      if (downloaded.manifest.package_id !== selectedPoint.package_id
        || downloaded.manifest.recoverable_at !== selectedPoint.recoverable_at
        || downloaded.acknowledgement.acknowledgement_id !== selectedPoint.acknowledgement_id
        || downloaded.manifest_signature_b64 !== selectedPoint.manifest_signature_b64) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_CHANGED', 'The downloaded signed manifest or receiver acknowledgement no longer matches the exact point selected. No replacement kit was created.')
      }
      const backupKey = {
        material: recoveryKeys.backupKey,
        kdf: recoveryKeys.backupKeyKdf,
        fingerprint: createHash('sha256').update(recoveryKeys.backupKey).digest('hex')
      }
      const materialized = await materializeCloudRecoveryPackageForReplacement({
        downloaded,
        scope: cloudScope,
        authorityTrust: ownedTrust,
        outputRoot: materializedRoot,
        backupKey,
        walKey: recoveryKeys.walKey,
        targetTime
      })
      if (materialized.external_assets !== selectedPoint.external_assets
        || materialized.device_journals !== selectedPoint.device_journals
        || materialized.pending_operations !== selectedPoint.pending_operations
        || materialized.artifact_reconciliation !== 'not_started') {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_COVERAGE_UNKNOWN', 'The materialized package does not match the exact signed artifact coverage. No candidate was activated.')
      }
      const preparedSelection = {
        set_directory: materialized.set_directory,
        key_bundle_sha256: keyBundleSha256,
        package_id: materialized.package_id,
        business_id: cloudScope.business_id,
        authority_id: cloudScope.authority_id,
        authority_epoch: cloudScope.authority_epoch,
        recoverable_at: materialized.recoverable_at,
        target_time: targetTime,
        external_assets: materialized.external_assets,
        device_journals: materialized.device_journals,
        pending_operations: materialized.pending_operations
      }
      await persistPreparedCloudRecoverySelection(preparedSelection)
      preparedCloudRecoverySelection = Object.freeze(preparedSelection)
      return {
        prepared: true,
        package_id: materialized.package_id,
        recoverable_at: materialized.recoverable_at,
        target_time: targetTime,
        external_assets: materialized.external_assets,
        device_journals: materialized.device_journals,
        pending_operations: materialized.pending_operations,
        artifact_reconciliation: materialized.artifact_reconciliation
      }
    } catch (error) {
      if (error instanceof BarLocalAdapterError) throw error
      throw new BarLocalAdapterError('CLOUD_RECOVERY_PREPARE_FAILED', `${error instanceof Error ? error.message : 'The signed cloud package could not be prepared.'} No replacement candidate was activated; the signed cloud package remains unchanged.` , { cause: error })
    } finally {
      passphrase = ''
      if (request && typeof request === 'object' && !Array.isArray(request)) request.key_passphrase = ''
      recoveryKeys?.backupKey.fill(0)
      recoveryKeys?.walKey.fill(0)
    }
  })
  ipcMain.handle('barLocal:cloudRecoveryDiscardPreparedReplacement', () => {
    return clearPreparedCloudRecoverySelection().then(() => ({ discarded: true }))
  })
  ipcMain.handle('barLocal:cloudRecoveryPreparedReplacementStatus', async () => {
    if (!preparedCloudRecoverySelection) preparedCloudRecoverySelection = await readPreparedCloudRecoverySelection()
    if (!preparedCloudRecoverySelection) return { prepared: false }
    return {
      prepared: true,
      package_id: preparedCloudRecoverySelection.package_id,
      recoverable_at: preparedCloudRecoverySelection.recoverable_at,
      target_time: preparedCloudRecoverySelection.target_time,
      external_assets: preparedCloudRecoverySelection.external_assets,
      device_journals: preparedCloudRecoverySelection.device_journals,
      pending_operations: preparedCloudRecoverySelection.pending_operations,
      artifact_reconciliation: 'not_started'
    }
  })
  ipcMain.handle('barLocal:cloudRecoverySignOut', async () => {
    publicRecoverySessionRevision += 1
    publicRecoverySession = null
    publicRecoveryOwnedBars = []
    publicRecoverySessionLoaded = true
    publicRecoverySessionRefresh = null
    await clearPersistedPublicRecoverySession()
    return { signed_out: true }
  })
  ipcMain.handle('barLocal:getStatus', async () => {
    // A configured Practice profile needs its private PostgreSQL and service
    // restarted after Electron relaunch. Do not expose sign-in until both
    // have resumed and the protected endpoint has been verified.
    if (runtime.training && runtime.status().configured) {
      if (!runtime.trainingSupervisor) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The Practice supervisor is unavailable. Reopen the Practice window.')
      try { await runtime.trainingSupervisor.resumeConfigured(runtime) }
      catch (cause) {
        throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The isolated Practice service could not be resumed. Preserve the Practice profile and reopen the Practice window to retry.', { cause })
      }
    }
    const status = runtime.status()
    if (!workspaceHost) return status
    const workspace = workspaceHost.status()
    return {
      ...status,
      workspace_choice_required: workspace.state === 'chooser',
      active_workspace: workspace.state,
      workspace_generation: workspace.generation,
      workspace_switching: workspace.switching,
      workspace_pending_operations: workspace.pending_operations,
      cloud_started: workspace.cloud_started,
      cloud_startup_error: workspace.cloud_startup_error,
      can_switch_workspace: !workspace.switching
    }
  })
  ipcMain.handle('barLocal:getChooserEntry', () => ({
    ...runtime.localBarChooserEntry(),
    ...((workspaceHost ? workspaceHost.isChooser() : runtime.cloudStartupDeferred)
      ? { saved_profiles: readChooserProfiles(runtime.baseUserDataPath) } : {})
  }))
  ipcMain.handle('barLocal:linkChooserDraft', (_event, request) => runtime.linkLocalBarChooserDraft(request?.profile_id))
  ipcMain.handle('barLocal:adminRecoveryStatus', () => runtime.adminRecoveryStatus())
  ipcMain.handle('barLocal:adminExportDeviceJournal', async (event, request = {}) => {
    if (!dialog?.showSaveDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The till journal export file picker is unavailable in this app build.')
    const window = BrowserWindow.fromWebContents(event.sender)
    const selection = await dialog.showSaveDialog(window, {
      title: 'Save signed Bar till journal',
      defaultPath: 'bar-till-journal.json',
      filters: [{ name: 'Signed Bar till journal', extensions: ['json'] }]
    })
    if (selection.canceled || !selection.filePath) return { canceled: true }
    const bundle = await runtime.createSignedDeviceJournalBundle(request?.reason)
    try {
      writeDurableNewFile(selection.filePath, `${JSON.stringify(bundle)}\n`)
    } catch (cause) {
      if (cause?.code === 'EEXIST') throw new BarLocalAdapterError('VALIDATION_FAILED', 'That file already exists. Choose a new file name so an earlier recovery journal is preserved.', { cause })
      throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The signed till journal could not be saved durably. The original till journal is unchanged; choose another destination and retry.', { cause })
    }
    return { saved: true, file_name: basename(selection.filePath), sequence: bundle.sequence, device_id: bundle.scope.device_id }
  })
  ipcMain.handle('barLocal:adminExportRecoveryOperations', async (event, request = {}) => {
    if (!dialog?.showSaveDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The encrypted recovery package file picker is unavailable in this app build.')
    let offlineGate = null
    try {
      if (request?.offline_mode === true) offlineGate = await runtime.beginOfflineRecoveryExport()
      const window = BrowserWindow.fromWebContents(event.sender)
      const selection = await dialog.showSaveDialog(window, {
        title: 'Save encrypted Bar recovery operations to the recovery kit',
        defaultPath: 'bar-recovery-operations-v2.json',
        filters: [{ name: 'Encrypted Bar recovery operations', extensions: ['json'] }]
      })
      if (selection.canceled || !selection.filePath) return { canceled: true }
      return await runtime.saveEncryptedRecoveryOperationsBundle(request?.reason, selection.filePath, request, offlineGate)
    } finally {
      if (offlineGate) runtime.finishOfflineRecoveryExport(offlineGate)
    }
  })
  ipcMain.handle('barLocal:adminCopyRecoverySet', (_event, request) => runtime.adminCopyRecoverySet(request))
  ipcMain.handle('barLocal:adminChooseRecoveryDestination', async () => {
    if (!dialog) throw new Error('The recovery destination folder picker is unavailable.')
    await runtime.adminStatus()
    const selection = await dialog.showOpenDialog({ title: 'Choose attached recovery drive folder', properties: ['openDirectory'] })
    if (selection.canceled || !selection.filePaths[0]) return { cancelled: true }
    return runtime.adminSetRecoveryDestination({ folder: selection.filePaths[0], confirm: 'SET_RECOVERY_DESTINATION' })
  })
  ipcMain.handle('barLocal:adminRecoveryJob', (_event, id) => runtime.adminRecoveryJob(id))
  ipcMain.handle('barLocal:adminCreateRecoveryBase', (_event, request) => runtime.adminCreateRecoveryBase(request))
  ipcMain.handle('barLocal:adminVerifyRecoveryPoint', (_event, request) => runtime.adminVerifyRecoveryPoint(request))
  ipcMain.handle('barLocal:adminCheckRecoveryKeys', (_event, request) => runtime.adminCheckRecoveryKeys(request))
  ipcMain.handle('barLocal:adminExportRecoveryKeys', async (_event, request) => {
    if (!dialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The recovery key save dialog is unavailable.')
    await runtime.adminStatus()
    const selection = await dialog.showSaveDialog({ title: 'Save encrypted recovery keys', defaultPath: 'bar-recovery-keys.json', filters: [{ name: 'Encrypted recovery keys', extensions: ['json'] }] })
    if (selection.canceled || !selection.filePath) return { cancelled: true }
    const bundle = await runtime.adminExportRecoveryKeys(request)
    const encrypted = bundle.result
    const encryptedReadView = encrypted && typeof encrypted === 'object'
      ? /** @type {{algorithm?: unknown}} */ (encrypted)
      : null
    if (!encryptedReadView || encryptedReadView.algorithm !== 'scrypt-aes-256-gcm') throw new BarLocalAdapterError('INTERNAL_ERROR', 'The service did not return an encrypted recovery key bundle.')
    writeDurableAtomic(selection.filePath, JSON.stringify(encrypted))
    return { saved: true, path: selection.filePath }
  })
  ipcMain.handle('barLocal:trainingLaunch', async () => {
    if (runtime.training) throw new Error('You are already in practice mode.')
    await runtime.adminStatus() // Service enforces the signed-in owner's settings capability.
    if (runtime.getOpenIntents().length) throw new Error('Resolve pending live operations before opening practice mode.')
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (/^(BAR_LOCAL_|PG|SUPABASE_|DATABASE_URL$|ELECTRON_RUN_AS_NODE$|BOROKO_TEST_)/i.test(key)) delete env[key]
    const args = app.isPackaged ? ['--bar-training'] : [app.getAppPath(), '--bar-training']
    const child = spawn(process.execPath, args, { env, windowsHide: true, stdio: 'ignore' })
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref()
    return { opened: true, training: true }
  })
  ipcMain.handle('barLocal:trainingBegin', async (_event, request) => {
    if (!runtime.trainingSupervisor) throw new Error('Practice setup is available only in the isolated practice window.')
    const result = await runtime.trainingSupervisor.start(runtime, request?.pin)
    if (runtime.restartRequired) { app.relaunch({ args: trainingRelaunchArgs(process.argv) }); app.quit() }
    return result
  })
  ipcMain.handle('barLocal:trainingReset', async (_event, request) => {
    if (!runtime.trainingSupervisor) throw new Error('The live workspace cannot be reset by practice controls.')
    await runtime.adminStatus()
    if (runtime.getOpenIntents().length) throw new Error('Resolve the saved practice operations before resetting practice.')
    const result = await runtime.trainingSupervisor.reset(request?.confirm, () => runtime.close())
    app.relaunch({ args: trainingRelaunchArgs(process.argv) }); app.quit()
    return result
  })
  ipcMain.handle('barLocal:serverSetupPreflight', () => serverSetup.preflight())
  ipcMain.handle('barLocal:serverSetupStatus', async () => {
    const status = await serverSetup.status()
    return { ...status, replacement_escrow_session: describeReplacementEscrowSession(serverSetup.readState(), replacementRecoverySelection) }
  })
  ipcMain.handle('barLocal:serverSetupBegin', async (_event, request) => {
    if (request?.workflow !== 'replacement_restore') {
      await clearPreparedCloudRecoverySelection()
    }
    return serverSetup.begin(request)
  })
  ipcMain.handle('barLocal:serverSetupUpdateOwnerEmail', (_event, request) => serverSetup.updateOwnerEmail(request))
  ipcMain.handle('barLocal:serverSetupResume', (_event, request) => finishLocalSetup(() => serverSetup.resume(request)))
  ipcMain.handle('barLocal:serverSetupCancel', () => serverSetup.cancel())
  /** @type {{set_directory:string, key_bundle:Record<string, unknown>, cloud_package_id?:string, cloud_business_id?:string, cloud_authority_id?:string, cloud_authority_epoch?:number, cloud_recoverable_at?:string, cloud_target_time?:string}|null} */
  let replacementRecoverySelection = null
  // The synthetic bundle passphrase stays in main memory only. In escrow mode
  // the operator never types a recovery-key passphrase.
  const escrowPassphrase = () => replacementRecoverySelection?.key_source === 'vendor_escrow'
    ? String(replacementRecoverySelection.escrow_passphrase || '') : ''
  const requireReplacementSetupState = () => {
    const state = serverSetup.readState()
    if (!state || state.workflow !== 'replacement_restore') throw new BarLocalAdapterError('WRONG_SETUP_WORKFLOW', 'Open Restore an existing Bar from the Welcome screen first. No existing Bar was changed.')
    if (!state.install.certificate_fingerprint) throw new BarLocalAdapterError('TLS_IDENTITY_UNAVAILABLE', 'The replacement service has no verified network identity yet. Wait for installation checks to finish; no recovery data was sent.')
    return state
  }
  const replacementTransport = (state) => createHttpTransport({
    base_url: state.install.base_url,
    certificate_fingerprint: state.install.certificate_fingerprint,
    request_timeout_ms: 15000,
    connect_timeout_ms: 5000,
    max_response_bytes: 4 * 1024 * 1024
  })
  const replacementUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  const readSavedCloudRecoveryPoint = (state) => {
    const names = ['replacement_cloud_package_id', 'replacement_cloud_business_id', 'replacement_cloud_authority_id', 'replacement_cloud_authority_epoch', 'replacement_cloud_key_bundle_sha256', 'replacement_cloud_recoverable_at', 'replacement_cloud_target_time']
    const hasKeySource = Object.hasOwn(state, 'replacement_cloud_key_source')
    const present = names.filter(name => Object.hasOwn(state, name))
    if (present.length === 0) return null
    const isExplicitTime = value => typeof value === 'string'
      && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      && Number.isFinite(Date.parse(value))
    if (present.length !== names.length
      || !replacementUuid.test(String(state.replacement_cloud_package_id || ''))
      || !replacementUuid.test(String(state.replacement_cloud_business_id || ''))
      || !replacementUuid.test(String(state.replacement_cloud_authority_id || ''))
      || !Number.isSafeInteger(state.replacement_cloud_authority_epoch) || state.replacement_cloud_authority_epoch < 0
      || !/^[a-f0-9]{64}$/.test(String(state.replacement_cloud_key_bundle_sha256 || ''))
      || (hasKeySource && !['owner_bundle', 'vendor_escrow'].includes(String(state.replacement_cloud_key_source)))
      || !isExplicitTime(state.replacement_cloud_recoverable_at) || !isExplicitTime(state.replacement_cloud_target_time)
      || Date.parse(state.replacement_cloud_target_time) > Date.parse(state.replacement_cloud_recoverable_at)) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', 'Saved cloud recovery identity or time evidence is incomplete. Preserve the staged kit and check recovery status before continuing.')
    }
    return {
      package_id: state.replacement_cloud_package_id,
      business_id: state.replacement_cloud_business_id,
      authority_id: state.replacement_cloud_authority_id,
      authority_epoch: state.replacement_cloud_authority_epoch,
      key_bundle_sha256: state.replacement_cloud_key_bundle_sha256,
      key_source: state.replacement_cloud_key_source === 'vendor_escrow' ? 'vendor_escrow' : 'owner_bundle',
      recoverable_at: state.replacement_cloud_recoverable_at,
      target_time: state.replacement_cloud_target_time
    }
  }
  const readReplacementCandidateStatus = async (state, candidateId) => {
    if (!replacementUuid.test(String(candidateId || ''))) throw new BarLocalAdapterError('RECOVERY_CANDIDATE_MISMATCH', 'The selected recovery candidate identity is invalid. Refresh recovery status before continuing.')
    const transport = replacementTransport(state)
    try {
      const response = await transport.get('/v1/admin/recovery/replacement/status')
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      const candidate = body?.candidate && typeof body.candidate === 'object' && !Array.isArray(body.candidate) ? body.candidate : null
      if (response.status !== 200 || body?.ok !== true || body.candidate_mode !== true || body.operational_routes !== 'blocked'
        || !candidate || candidate.candidate_id !== candidateId || !replacementUuid.test(String(candidate.business_id || ''))
        || !replacementUuid.test(String(candidate.authority_id || '')) || !replacementUuid.test(String(candidate.candidate_instance_id || ''))
        || !Number.isSafeInteger(candidate.authority_epoch) || candidate.authority_epoch < 1
        || typeof candidate.candidate_system_identifier !== 'string' || !/^\d{1,30}$/.test(candidate.candidate_system_identifier)) {
        throw new BarLocalAdapterError('RECOVERY_CANDIDATE_MISMATCH', 'The local service did not confirm the same isolated Bar candidate. No recovery transition was submitted.')
      }
      return candidate
    } finally { transport.close() }
  }
  const selectReplacementTransitionEvidence = async (state, candidateId) => {
    if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The signed recovery-proof file picker is unavailable in this app build.')
    const candidate = await readReplacementCandidateStatus(state, candidateId)
    const proofSelection = await dialog.showOpenDialog({ title: 'Choose the signed old-host and storage-fence proof for this Bar', properties: ['openFile'], filters: [{ name: 'Signed Bar fence proof', extensions: ['json'] }] })
    if (proofSelection.canceled || proofSelection.filePaths.length !== 1) throw new BarLocalAdapterError('RECOVERY_EVIDENCE_REQUIRED', 'Choose the signed host-and-storage fence proof to continue. No recovery action was submitted.')
    const proofPath = proofSelection.filePaths[0]
    const proofInfo = lstatSync(proofPath)
    if (proofInfo.isSymbolicLink() || !proofInfo.isFile() || proofInfo.size < 2 || proofInfo.size > 64 * 1024) {
      throw new BarLocalAdapterError('RECOVERY_EVIDENCE_INVALID', 'The signed fence proof must be a regular JSON file no larger than 64 KiB.')
    }
    let proof
    try { proof = JSON.parse(readFileSync(proofPath, 'utf8')) }
    catch { throw new BarLocalAdapterError('RECOVERY_EVIDENCE_INVALID', 'The selected host-and-storage fence proof is not valid JSON.') }
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)
      || proof.candidate_id !== candidate.candidate_id || proof.business_id !== candidate.business_id
      || proof.authority_id !== candidate.authority_id || proof.candidate_instance_id !== candidate.candidate_instance_id
      || proof.candidate_system_identifier !== candidate.candidate_system_identifier) {
      throw new BarLocalAdapterError('RECOVERY_EVIDENCE_SCOPE_MISMATCH', 'The selected signed proof is for a different Bar or recovery candidate. No action was submitted.')
    }
    const keySelection = await dialog.showOpenDialog({ title: 'Choose the separately saved owner recovery-key bundle', properties: ['openFile'], filters: [{ name: 'Bar recovery key bundle', extensions: ['json'] }] })
    if (keySelection.canceled || keySelection.filePaths.length !== 1) throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Choose the separately saved owner recovery-key bundle. No recovery action was submitted.')
    const keyPath = keySelection.filePaths[0]
    const keyInfo = lstatSync(keyPath)
    if (keyInfo.isSymbolicLink() || !keyInfo.isFile() || keyInfo.size < 2 || keyInfo.size > 1024 * 1024) {
      throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The owner recovery-key bundle must be a regular JSON file no larger than 1 MiB.')
    }
    let keyBundle
    try { keyBundle = JSON.parse(readFileSync(keyPath, 'utf8')) }
    catch { throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The selected owner recovery-key bundle is not valid JSON.') }
    if (!keyBundle || typeof keyBundle !== 'object' || Array.isArray(keyBundle)
      || !Number.isSafeInteger(keyBundle.version) || typeof keyBundle.algorithm !== 'string'
      || typeof keyBundle.salt !== 'string' || typeof keyBundle.nonce !== 'string'
      || typeof keyBundle.ciphertext !== 'string' || typeof keyBundle.tag !== 'string') {
      throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'The selected file is not a supported encrypted owner recovery-key bundle.')
    }
    return { candidate, proof, keyBundle }
  }
  const runReplacementTransition = async (action, request = {}) => {
    const state = requireReplacementSetupState()
    if (state.phase !== 'installed') throw new BarLocalAdapterError('SERVICE_NOT_READY', 'Wait for the isolated local service to reopen before continuing replacement recovery.')
    const candidateId = typeof request?.candidate_id === 'string' ? request.candidate_id : ''
    const passphrase = escrowPassphrase() || (typeof request?.passphrase === 'string' ? request.passphrase : '')
    if (passphrase.length < 12 || passphrase.length > 1024) throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Enter the owner recovery-key passphrase (12–1024 characters). It is used only for this action and is not saved.')
    const { candidate, proof, keyBundle } = await selectReplacementTransitionEvidence(state, candidateId)
    const transport = replacementTransport(state)
    const pathname = action === 'prepare'
      ? '/v1/admin/recovery/replacement/prepare-reconciliation'
      : '/v1/admin/recovery/replacement/activate'
    try {
      const response = await transport.post(pathname, { proof, key_bundle: keyBundle, passphrase })
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      const result = body?.result && typeof body.result === 'object' && !Array.isArray(body.result) ? body.result : null
      const expectedEpoch = action === 'activate' ? candidate.authority_epoch + 1 : candidate.authority_epoch
      if (response.status !== 200 || body?.ok !== true || !result || result.candidate_id !== candidate.candidate_id
        || result.restart_required !== true || result.authority_epoch !== expectedEpoch
        || (action === 'activate' && result.promoted !== true)
        || (action === 'prepare' && result.state !== 'fenced_reconciliation')) {
        const message = typeof body?.error === 'string' ? body.error : 'The local service did not confirm the exact replacement step. Refresh status before retrying.'
        throw new BarLocalAdapterError(typeof body?.code === 'string' ? body.code : 'RECOVERY_TRANSITION_UNCONFIRMED', message)
      }
      return { success: true, restart_required: true, candidate_id: candidate.candidate_id,
        business_id: candidate.business_id, authority_id: candidate.authority_id,
        authority_epoch: result.authority_epoch, state: result.state || 'activated', replayed: result.replayed === true }
    } finally { transport.close() }
  }
  ipcMain.handle('barLocal:prepareReplacementReconciliation', (_event, request) => runReplacementTransition('prepare', request))
  ipcMain.handle('barLocal:activateReplacementCandidate', (_event, request) => runReplacementTransition('activate', request))
  const stageReplacementRecoveryKit = async (sourceDirectory, state) => {
    const sourceStat = await fsPromises.lstat(sourceDirectory)
    if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) throw new BarLocalAdapterError('RECOVERY_KIT_INVALID', 'Choose a normal folder containing the off-computer recovery kit.')
    const sourceRoot = await fsPromises.realpath(sourceDirectory)
    /** @type {Array<{source:string, relative:string, size:bigint}>} */
    const files = []
    let totalBytes = 0n
    const scan = async (directory, prefix = '') => {
      const entries = await fsPromises.readdir(directory, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.name || entry.name === '.' || entry.name === '..' || entry.name.includes('/') || entry.name.includes('\\')) {
          throw new BarLocalAdapterError('RECOVERY_KIT_INVALID', 'The recovery kit contains an unsafe file name.')
        }
        const item = join(directory, entry.name)
        const info = await fsPromises.lstat(item)
        if (info.isSymbolicLink()) throw new BarLocalAdapterError('RECOVERY_KIT_INVALID', 'The recovery kit contains a symbolic link. Choose an unchanged, ordinary recovery folder.')
        const relativeName = prefix ? `${prefix}/${entry.name}` : entry.name
        if (info.isDirectory()) await scan(item, relativeName)
        else if (info.isFile()) {
          files.push({ source: item, relative: relativeName, size: BigInt(info.size) })
          totalBytes += BigInt(info.size)
          if (files.length > 200000) throw new BarLocalAdapterError('RECOVERY_KIT_TOO_LARGE', 'The recovery kit contains too many files to stage safely.')
        } else throw new BarLocalAdapterError('RECOVERY_KIT_INVALID', 'The recovery kit contains a special file that cannot be copied safely.')
      }
    }
    await scan(sourceRoot)
    if (!files.length) throw new BarLocalAdapterError('RECOVERY_KIT_EMPTY', 'The selected folder contains no recovery-kit files.')
    const targetRoot = resolve(join(state.install.data_dir, 'recovery-import'))
    const targetRootInfo = await fsPromises.lstat(targetRoot).catch(() => null)
    if (!targetRootInfo || targetRootInfo.isSymbolicLink() || !targetRootInfo.isDirectory()) {
      throw new BarLocalAdapterError('RECOVERY_IMPORT_STORAGE_UNAVAILABLE', 'The installer did not prepare protected recovery staging for the Bar service. Keep this computer unchanged and contact support.')
    }
    const free = await fsPromises.statfs(targetRoot, { bigint: true })
    const freeBytes = free.bavail * free.bsize
    if (freeBytes < totalBytes + 512n * 1024n * 1024n) {
      throw new BarLocalAdapterError('RECOVERY_IMPORT_SPACE', 'There is not enough free disk space to stage this recovery kit safely. Free space on the local Bar drive and try again.')
    }
    const target = join(targetRoot, `kit-${randomUUID()}`)
    await fsPromises.mkdir(target, { recursive: false, mode: 0o700 })
    try {
      for (const file of files) {
        const destination = join(target, ...file.relative.split('/'))
        const destinationRelative = relative(target, destination)
        if (!destinationRelative || destinationRelative.startsWith('..') || destinationRelative.includes(':')) {
          throw new BarLocalAdapterError('RECOVERY_KIT_INVALID', 'A recovery-kit path escaped its protected staging folder.')
        }
        await fsPromises.mkdir(dirname(destination), { recursive: true, mode: 0o700 })
        const sourceInfo = await fsPromises.lstat(file.source)
        if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile() || BigInt(sourceInfo.size) !== file.size) {
          throw new BarLocalAdapterError('RECOVERY_KIT_CHANGED', 'The recovery kit changed while it was being staged. Keep the original folder unchanged and select it again.')
        }
        await fsPromises.copyFile(file.source, destination, fsConstants.COPYFILE_EXCL)
        const copied = await fsPromises.lstat(destination)
        if (!copied.isFile() || copied.isSymbolicLink() || BigInt(copied.size) !== file.size) {
          throw new BarLocalAdapterError('RECOVERY_KIT_CHANGED', 'A recovery-kit file changed during copying. The imported copy was not accepted.')
        }
      }
      return target
    } catch (error) {
      const stagedRelative = relative(targetRoot, target)
      if (stagedRelative.startsWith('kit-') && !stagedRelative.includes('..') && !stagedRelative.includes('\\')) {
        try { await fsPromises.rm(target, { recursive: true, force: true }) } catch {}
      }
      throw error
    }
  }
  const removeStagedRecoveryKit = async (directory, state) => {
    if (typeof directory !== 'string' || !/^kit-[0-9a-f-]{36}$/i.test(directory.split(/[\\/]/).at(-1) || '')) return
    const targetRoot = resolve(join(state.install.data_dir, 'recovery-import'))
    const target = resolve(directory)
    const child = relative(targetRoot, target)
    if (!child || child.startsWith('..') || child.includes('\\') || child.includes('/')) return
    await fsPromises.rm(target, { recursive: true, force: true })
  }
  ipcMain.handle('barLocal:serverSetupChooseRecoveryKit', async () => {
    const state = requireReplacementSetupState()
    if (!preparedCloudRecoverySelection) preparedCloudRecoverySelection = await readPreparedCloudRecoverySelection()
    if (preparedCloudRecoverySelection) {
      if (state.phase !== 'installed') throw new BarLocalAdapterError('SERVICE_NOT_READY', 'Wait until the isolated replacement service is installed before staging the verified cloud recovery point.')
      if (state.replacement_import_request_id) throw new BarLocalAdapterError('RECOVERY_REQUEST_LOCKED', 'A replacement import request is already saved. Check its exact status before changing the recovery source.')
      const prepared = preparedCloudRecoverySelection
      let stagedDirectory = state.replacement_import_staged_directory
      if (typeof stagedDirectory === 'string') {
        const savedPoint = readSavedCloudRecoveryPoint(state)
        const stagedRoot = resolve(join(state.install.data_dir, 'recovery-import'))
        const stagedChild = relative(stagedRoot, resolve(stagedDirectory))
        const stagedInfo = lstatSync(stagedDirectory)
        if (!savedPoint || savedPoint.package_id !== prepared.package_id || savedPoint.business_id !== prepared.business_id
          || savedPoint.authority_id !== prepared.authority_id || savedPoint.authority_epoch !== prepared.authority_epoch
          || savedPoint.key_bundle_sha256 !== prepared.key_bundle_sha256 || savedPoint.key_source !== prepared.key_source || savedPoint.recoverable_at !== prepared.recoverable_at
          || savedPoint.target_time !== prepared.target_time || !stagedChild || stagedChild.startsWith('..')
          || stagedChild.includes('/') || stagedChild.includes('\\') || !/^kit-[0-9a-f-]{36}$/i.test(stagedChild)
          || !stagedInfo.isDirectory() || stagedInfo.isSymbolicLink()) {
          throw new BarLocalAdapterError('RECOVERY_KIT_ALREADY_SELECTED', 'A different recovery kit is already staged for this replacement. Check its status before changing the recovery source.')
        }
      } else {
        stagedDirectory = await stageReplacementRecoveryKit(prepared.set_directory, state)
        serverSetup.setReplacementRecoveryKitDirectory(stagedDirectory, {
          package_id: prepared.package_id,
          business_id: prepared.business_id,
          authority_id: prepared.authority_id,
          authority_epoch: prepared.authority_epoch,
          key_bundle_sha256: prepared.key_bundle_sha256,
          key_source: prepared.key_source,
          recoverable_at: prepared.recoverable_at,
          target_time: prepared.target_time
        })
      }
      let keyBundle
      let escrowPassphrase = ''
      if (prepared.key_source === 'vendor_escrow') {
        const escrowed = await runtime.adminLoadEscrowedRecoveryKey()
        const keyMaterial = typeof escrowed?.key_material === 'string' ? escrowed.key_material : ''
        if (createHash('sha256').update(keyMaterial, 'utf8').digest('hex') !== prepared.key_bundle_sha256) {
          throw new BarLocalAdapterError('RECOVERY_KEY_MISMATCH', 'The escrowed recovery key changed since this recovery point was prepared. Refresh the recovery source before continuing.')
        }
        const synthesized = synthesizeRecoveryKeyBundle(keyMaterial)
        keyBundle = synthesized.bundle
        escrowPassphrase = synthesized.passphrase
      } else {
      if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The separately held recovery-key file picker is unavailable in this app build.')
      const keySelection = await dialog.showOpenDialog({ title: 'Choose the same separately held Bar recovery-key bundle', properties: ['openFile'], filters: [{ name: 'Bar recovery key bundle', extensions: ['json'] }] })
      if (keySelection.canceled || keySelection.filePaths.length !== 1) return { cancelled: true }
      const keyInfo = lstatSync(keySelection.filePaths[0])
      if (!keyInfo.isFile() || keyInfo.isSymbolicLink() || keyInfo.size < 2 || keyInfo.size > 1024 * 1024) {
        throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', 'Choose the same regular recovery-key JSON file selected on Welcome. A link or oversized file is not accepted.')
      }
      const keyFileContents = readFileSync(keySelection.filePaths[0], 'utf8')
      keyBundle = JSON.parse(keyFileContents)
      const bundleKeys = ['algorithm', 'ciphertext', 'nonce', 'salt', 'tag', 'version']
      if (!keyBundle || typeof keyBundle !== 'object' || Array.isArray(keyBundle)
        || Object.keys(keyBundle).sort().join('|') !== bundleKeys.slice().sort().join('|')
        || createHash('sha256').update(keyFileContents, 'utf8').digest('hex') !== prepared.key_bundle_sha256) {
        throw new BarLocalAdapterError('RECOVERY_KEY_MISMATCH', 'Choose the exact recovery-key bundle used to verify the selected cloud package. No recovery import was started.')
      }
      }
      replacementRecoverySelection = {
        set_directory: stagedDirectory,
        key_bundle: keyBundle,
        key_source: prepared.key_source,
        escrow_passphrase: escrowPassphrase,
        cloud_package_id: prepared.package_id,
        cloud_business_id: prepared.business_id,
        cloud_authority_id: prepared.authority_id,
        cloud_authority_epoch: prepared.authority_epoch,
        cloud_recoverable_at: prepared.recoverable_at,
        cloud_target_time: prepared.target_time
      }
      await clearPreparedCloudRecoverySelection()
      preparedCloudRecoverySelection = null
      return {
        selected: true,
        source: 'verified_cloud',
        key_source: prepared.key_source,
        package_id: prepared.package_id,
        recoverable_at: prepared.recoverable_at,
        target_time: prepared.target_time,
        external_assets: prepared.external_assets,
        device_journals: prepared.device_journals,
        pending_operations: prepared.pending_operations,
        artifact_reconciliation: 'not_started'
      }
    }
    if (!dialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The recovery-kit file picker is unavailable.')
    replacementRecoverySelection = null
    let stagedDirectory = state.replacement_import_staged_directory
    if (state.replacement_import_request_id) {
      if (typeof stagedDirectory !== 'string' || !existsSync(stagedDirectory)) throw new BarLocalAdapterError('RECOVERY_KIT_MISSING', 'The saved encrypted recovery-kit copy is unavailable. Check the import status before selecting different files.')
    } else if (typeof stagedDirectory === 'string' && existsSync(stagedDirectory)) {
      // A kit selected before the first import was already copied into the
      // service-readable protected area. Reuse it after an app restart.
    } else {
      const directory = await dialog.showOpenDialog({ title: 'Choose the off-computer Bar recovery kit folder', properties: ['openDirectory'] })
      if (directory.canceled || !directory.filePaths[0]) return { cancelled: true }
      stagedDirectory = null
      var selectedSourceDirectory = directory.filePaths[0]
    }
    const key = await dialog.showOpenDialog({ title: 'Choose the separately saved Bar recovery key file', properties: ['openFile'], filters: [{ name: 'Bar recovery key', extensions: ['json'] }] })
    if (key.canceled || !key.filePaths[0]) return { cancelled: true }
    try {
      const info = lstatSync(key.filePaths[0])
      if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 1024 * 1024) {
        throw new Error('Choose a regular recovery-key JSON file no larger than 1 MiB. A link or oversized file is not accepted.')
      }
      const keyFileContents = readFileSync(key.filePaths[0], 'utf8')
      const parsed = JSON.parse(keyFileContents)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The selected recovery key is not a JSON object.')
      if (!stagedDirectory) {
        stagedDirectory = await stageReplacementRecoveryKit(selectedSourceDirectory, state)
        serverSetup.setReplacementRecoveryKitDirectory(stagedDirectory)
      }
      const cloudPoint = readSavedCloudRecoveryPoint(state)
      if (cloudPoint && state.replacement_import_staged_directory !== stagedDirectory) {
        throw new BarLocalAdapterError('CLOUD_RECOVERY_POINT_INVALID', 'Saved cloud recovery metadata does not identify the currently staged replacement kit. Preserve it and check recovery status.')
      }
      if (cloudPoint && createHash('sha256').update(keyFileContents, 'utf8').digest('hex') !== cloudPoint.key_bundle_sha256) {
        throw new BarLocalAdapterError('RECOVERY_KEY_MISMATCH', 'Choose the exact recovery-key bundle used to verify the selected cloud package. No recovery import was started.')
      }
      replacementRecoverySelection = {
        set_directory: stagedDirectory,
        key_bundle: parsed,
        ...(cloudPoint ? {
          cloud_package_id: cloudPoint.package_id,
          cloud_business_id: cloudPoint.business_id,
          cloud_authority_id: cloudPoint.authority_id,
          cloud_authority_epoch: cloudPoint.authority_epoch,
          cloud_recoverable_at: cloudPoint.recoverable_at,
          cloud_target_time: cloudPoint.target_time
        } : {})
      }
      return cloudPoint
        ? { selected: true, source: 'verified_cloud', package_id: cloudPoint.package_id, recoverable_at: cloudPoint.recoverable_at, target_time: cloudPoint.target_time }
        : { selected: true }
    } catch (error) {
      throw new BarLocalAdapterError('RECOVERY_KEY_INVALID', error instanceof Error ? error.message : 'The separate recovery-key file could not be read.')
    }
  })
  ipcMain.handle('barLocal:serverSetupCreateTillFreshnessChallenge', async (_event, request = {}) => {
    const state = requireReplacementSetupState()
    if (state.phase !== 'installed') throw new BarLocalAdapterError('SERVICE_NOT_READY', 'Install the isolated replacement service before requesting till-freshness challenges.')
    if (!replacementRecoverySelection?.key_bundle) throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Select the same recovery kit and separate key used for this replacement candidate before requesting a till challenge.')
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).sort().join('|') !== ['candidate_id', 'device_id', 'passphrase'].sort().join('|')) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose one registered till and enter the separate recovery-key passphrase. No challenge was requested.')
    }
    const candidateId = requireUuid(request.candidate_id, 'candidate_id')
    const deviceId = requireUuid(request.device_id, 'device_id')
    if (!dialog?.showSaveDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The till-freshness challenge save dialog is unavailable.')
    let passphrase = escrowPassphrase() || (typeof request.passphrase === 'string' ? request.passphrase : '')
    request.passphrase = ''
    if (passphrase.length < 12 || passphrase.length > 1024) {
      passphrase = ''
      throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Enter the separate recovery-key passphrase (12–1024 characters). It is used only for this challenge and is not saved.')
    }
    let transport = null
    try {
      transport = replacementTransport(state)
      const response = await transport.post('/v1/setup/recovery/replacement/journals/freshness-challenge', {
        device_id: deviceId,
        key_bundle: replacementRecoverySelection.key_bundle,
        passphrase
      })
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      const challenge = body?.challenge && typeof body.challenge === 'object' && !Array.isArray(body.challenge) ? body.challenge : null
      const expectedChallengeKeys = ['format', 'version', 'challenge_id', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch', 'device_id', 'outlet_id', 'journal_key_fingerprint', 'provider_proof_sha256', 'final_primary_lsn', 'nonce', 'issued_at', 'expires_at', 'owner_signature'].sort()
      const challengeKeys = challenge ? Object.keys(challenge).sort() : []
      const issuedAt = typeof challenge?.issued_at === 'string' ? Date.parse(challenge.issued_at) : NaN
      const expiresAt = typeof challenge?.expires_at === 'string' ? Date.parse(challenge.expires_at) : NaN
      if (response.status !== 200 || body?.ok !== true || body.candidate_id !== candidateId || !challenge
        || challengeKeys.join('|') !== expectedChallengeKeys.join('|')
        || challenge.format !== 'bar-local-replacement-till-watermark-challenge' || challenge.version !== 1
        || challenge.candidate_id !== candidateId || challenge.device_id !== deviceId
        || typeof challenge.challenge_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challenge.challenge_id)
        || typeof challenge.business_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challenge.business_id)
        || typeof challenge.authority_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challenge.authority_id)
        || !Number.isSafeInteger(challenge.authority_epoch) || challenge.authority_epoch < 1
        || typeof challenge.outlet_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challenge.outlet_id)
        || typeof challenge.journal_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.journal_key_fingerprint)
        || typeof challenge.provider_proof_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.provider_proof_sha256)
        || typeof challenge.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(challenge.final_primary_lsn)
        || typeof challenge.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.nonce)
        || typeof challenge.owner_signature !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.owner_signature)
        || !Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
        || new Date(issuedAt).toISOString() !== challenge.issued_at || new Date(expiresAt).toISOString() !== challenge.expires_at
        || issuedAt > Date.now() + 60_000 || expiresAt <= Date.now() || expiresAt - issuedAt !== 2 * 60 * 60_000) {
        const message = typeof body?.message === 'string' ? body.message : 'The isolated replacement did not confirm a scoped till-freshness challenge.'
        throw new BarLocalAdapterError(typeof body?.code === 'string' ? body.code : 'RECOVERY_FRESHNESS_CHALLENGE_UNAVAILABLE', `${message} No till operation was changed.`)
      }
      const window = BrowserWindow.getFocusedWindow()
      const options = { title: 'Save one-use till-freshness challenge to the recovery kit', defaultPath: `bar-till-${deviceId.slice(0, 8)}-freshness.json`, filters: [{ name: 'Bar till-freshness challenge', extensions: ['json'] }] }
      const selected = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (selected.canceled || !selected.filePath) return { canceled: true }
      try { writeDurableNewFile(selected.filePath, `${JSON.stringify(challenge)}\n`) }
      catch (cause) {
        if (cause?.code === 'EEXIST') throw new BarLocalAdapterError('VALIDATION_FAILED', 'That challenge file already exists. Choose a new path so the saved one-use challenge is preserved.', { cause })
        throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The till-freshness challenge could not be saved durably. It remains unused; choose another destination.', { cause })
      }
      return { saved: true, file_name: basename(selected.filePath), candidate_id: candidateId,
        device_id: deviceId, challenge_id: challenge.challenge_id, expires_at: challenge.expires_at }
    } finally { passphrase = ''; transport?.close() }
  })
  ipcMain.handle('barLocal:serverSetupStartReplacementImport', async (_event, request) => {
    const state = requireReplacementSetupState()
    if (state.phase !== 'installed') throw new BarLocalAdapterError('SERVICE_NOT_READY', 'Wait until the local service is installed before starting recovery.')
    if (!replacementRecoverySelection) throw new BarLocalAdapterError('RECOVERY_KIT_REQUIRED', 'Choose the off-computer recovery-kit folder and its separate key file first.')
    const passphrase = escrowPassphrase() || (typeof request?.passphrase === 'string' ? request.passphrase : '')
    const targetTime = typeof request?.target_time === 'string' ? request.target_time : ''
    if (passphrase.length < 12 || passphrase.length > 1024) throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Enter the separate recovery passphrase (12–1024 characters). It is used only for this import and is not saved.')
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?(?:Z|[+-]\d\d:\d\d)$/.test(targetTime) || !Number.isFinite(Date.parse(targetTime))) {
      throw new BarLocalAdapterError('RECOVERY_TIME_REQUIRED', 'Choose a recovery time with its local timezone. No default time is selected.')
    }
    if (replacementRecoverySelection.cloud_recoverable_at
      && Date.parse(targetTime) > Date.parse(replacementRecoverySelection.cloud_recoverable_at)) {
      throw new BarLocalAdapterError('RECOVERY_TIME_AFTER_POINT', 'Choose a restore time at or before the selected cloud package’s signed recoverable time.')
    }
    const importPayload = {
      set_directory: replacementRecoverySelection.set_directory,
      key_bundle: replacementRecoverySelection.key_bundle,
      passphrase,
      target_time: targetTime
    }
    const requestId = serverSetup.replacementImportRequestId(importPayload)
    const transport = replacementTransport(state)
    try {
      const response = await transport.post('/v1/setup/recovery/replacement/import', {
        request_id: requestId,
        ...importPayload
      })
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      if (![200, 202].includes(response.status) || body?.ok !== true || body.request_id !== requestId || !['running', 'succeeded', 'activated'].includes(body.status)) {
        const detail = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : 'The service did not confirm a recovery import job.'
        throw new BarLocalAdapterError(typeof body?.code === 'string' ? body.code : 'RECOVERY_IMPORT_UNCONFIRMED', `${detail} Check recovery status before retrying; the result may be uncertain.`)
      }
      return { started: true, request_id: requestId }
    } finally { transport.close() }
  })
  ipcMain.handle('barLocal:serverSetupImportReplacementJournal', async (_event, request = {}) => {
    const state = requireReplacementSetupState()
    if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The signed till journal file picker is unavailable in this app build.')
    const selection = await dialog.showOpenDialog({ title: 'Choose the signed till journal bundle', properties: ['openFile'], filters: [{ name: 'Signed Bar till journal', extensions: ['json'] }] })
    if (selection.canceled || selection.filePaths.length !== 1) return { canceled: true }
    const info = lstatSync(selection.filePaths[0])
    if (info.isSymbolicLink() || !info.isFile() || info.size < 2 || info.size > 32 * 1024 * 1024) {
      throw new BarLocalAdapterError('RECOVERY_JOURNAL_INVALID', 'Choose a regular signed journal JSON file no larger than 32 MiB.')
    }
    let bundle
    try { bundle = JSON.parse(readFileSync(selection.filePaths[0], 'utf8')) }
    catch { throw new BarLocalAdapterError('RECOVERY_JOURNAL_INVALID', 'The selected signed till journal is not valid JSON.') }
    let importPayload = bundle
    if (bundle && typeof bundle === 'object' && !Array.isArray(bundle) && bundle.version === 2
      && bundle.content === 'recovery_exact_operations_v2') {
      const recoveryKey = typeof request?.recovery_key === 'string' ? request.recovery_key.trim() : ''
      if (!/^[0-9a-f]{64}$/.test(recoveryKey)) {
        throw new BarLocalAdapterError('RECOVERY_KEY_REQUIRED', 'Enter the separate 64-character recovery key for this encrypted till package. The key is not saved.')
      }
      importPayload = { bundle, recovery_key: recoveryKey }
    }
    const transport = replacementTransport(state)
    try {
      const response = await transport.post('/v1/setup/recovery/replacement/journals/import', importPayload)
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      if (response.status !== 200 || body?.ok !== true
        || typeof body.candidate_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.candidate_id)
        || !['staged', 'fenced_reconciliation'].includes(String(body.candidate_state))
        || (body.candidate_writable !== undefined && typeof body.candidate_writable !== 'boolean')
        || body.candidate_writable === true || body.promotion_ready !== false
        || !body.evidence || typeof body.evidence !== 'object' || Array.isArray(body.evidence)) {
        const message = typeof body?.message === 'string' ? body.message : 'The isolated service did not confirm signed journal verification.'
        throw new BarLocalAdapterError(typeof body?.code === 'string' ? body.code : 'RECOVERY_JOURNAL_UNVERIFIED', `${message} Check the replacement status before taking another action.`)
      }
      return { imported: true, candidate_id: body.candidate_id, candidate_state: body.candidate_state,
        evidence: body.evidence, promotion_ready: false }
    } finally { transport.close() }
  })
  ipcMain.handle('barLocal:serverSetupReplayReplacementOperation', async (_event, request = {}) => {
    const state = requireReplacementSetupState()
    const operationId = typeof request?.operation_id === 'string' ? request.operation_id : ''
    const recoveryKey = typeof request?.recovery_key === 'string' ? request.recovery_key.trim() : ''
    const pin = typeof request?.pin === 'string' ? request.pin : ''
    const email = typeof request?.email === 'string' ? request.email : ''
    const password = typeof request?.password === 'string' ? request.password : ''
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)
      || !/^[0-9a-f]{64}$/i.test(recoveryKey)
      || !((/^[0-9]{4,12}$/.test(pin) && !email && !password)
        || (!pin && email.length >= 3 && email.length <= 254 && password.length >= 12 && password.length <= 128))) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose one exact pending operation, enter its separate recovery key, and re-authenticate the saved actor with their PIN or owner email and password. Nothing was submitted.')
    }
    if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The signed till journal file picker is unavailable in this app build.')
    const selection = await dialog.showOpenDialog({ title: 'Choose the same signed till recovery package', properties: ['openFile'], filters: [{ name: 'Encrypted Bar till recovery package', extensions: ['json'] }] })
    if (selection.canceled || selection.filePaths.length !== 1) return { canceled: true }
    const info = lstatSync(selection.filePaths[0])
    if (info.isSymbolicLink() || !info.isFile() || info.size < 2 || info.size > 32 * 1024 * 1024) {
      throw new BarLocalAdapterError('RECOVERY_JOURNAL_INVALID', 'Choose the same regular encrypted v2 till journal file used for verification, no larger than 32 MiB.')
    }
    let bundle
    try { bundle = JSON.parse(readFileSync(selection.filePaths[0], 'utf8')) }
    catch { throw new BarLocalAdapterError('RECOVERY_JOURNAL_INVALID', 'The selected signed till journal is not valid JSON.') }
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.version !== 2
      || bundle.content !== 'recovery_exact_operations_v2') {
      throw new BarLocalAdapterError('RECOVERY_JOURNAL_INVALID', 'Only the previously verified encrypted v2 journal contains exact replayable operation payloads. No operation was submitted.')
    }
    const replayPayload = {
      bundle,
      operation_id: operationId,
      recovery_key: recoveryKey,
      ...(pin ? { pin } : { email, password })
    }
    const transport = replacementTransport(state)
    try {
      const response = await transport.post('/v1/setup/recovery/replacement/journals/replay', replayPayload)
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      if (response.status !== 200 || body?.ok !== true || body.promotion_ready !== false
        || body.operation_id !== operationId || typeof body.actor_staff_id !== 'string'
        || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) {
        const message = typeof body?.message === 'string' ? body.message : 'The candidate did not confirm this exact operation replay. Preserve the operation ID and check candidate status before retrying.'
        throw new BarLocalAdapterError(typeof body?.code === 'string' ? body.code : 'RECOVERY_OPERATION_UNKNOWN', message)
      }
      return { replayed: true, operation_id: operationId, actor_staff_id: body.actor_staff_id,
        candidate_id: body.candidate_id, result: body.result, promotion_ready: false,
        limitation: body.limitation }
    } finally { transport.close() }
  })
  ipcMain.handle('barLocal:serverSetupReplacementImportStatus', async () => {
    const state = requireReplacementSetupState()
    const transport = replacementTransport(state)
    try {
      const requestId = typeof state.replacement_import_request_id === 'string' ? state.replacement_import_request_id : null
      if (requestId) {
        try {
          const response = await transport.get(`/v1/setup/recovery/replacement/import?request_id=${encodeURIComponent(requestId)}`)
          const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
          if (response.status === 200 && body?.ok === true && ['running', 'succeeded', 'failed', 'activated'].includes(body.status)) {
            if (body.status === 'running') return { state: 'running' }
            if (body.status === 'failed') return { state: 'failed', message: typeof body.error === 'string' ? body.error : 'The import could not complete. Keep the kit and this computer unchanged.' }
            if (body.status === 'succeeded' && body.candidate && typeof body.candidate === 'object') {
              if (state.replacement_import_staged_directory) {
                await removeStagedRecoveryKit(state.replacement_import_staged_directory, state).catch(() => {})
                serverSetup.clearReplacementRecoveryKitDirectory(state.replacement_import_staged_directory)
              }
              return { state: 'candidate', candidate: body.candidate }
            }
            if (body.status === 'activated') return { state: 'activated', candidate: body.candidate && typeof body.candidate === 'object' ? body.candidate : null }
            return { state: 'restarting', message: 'The recovery chain was imported and verified. Waiting for the isolated replacement service to reopen.' }
          }
        } catch { /* A service restart removes the in-memory job; verify candidate status below. */ }
      }
      const response = await transport.get('/v1/admin/recovery/replacement/status')
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      if (response.status === 200 && body?.ok === true && body.candidate_mode === true) {
        if (state.replacement_import_staged_directory) {
          await removeStagedRecoveryKit(state.replacement_import_staged_directory, state).catch(() => {})
          serverSetup.clearReplacementRecoveryKitDirectory(state.replacement_import_staged_directory)
        }
        return { state: 'candidate', ...body }
      }
      if (response.status === 503 || response.status === 502 || response.status === 404) return { state: 'restarting', message: 'The local service is changing into isolated recovery mode. Keep this window open and check again.' }
      const message = typeof body?.message === 'string' ? body.message : 'Recovery status is not yet available. Keep the recovery kit unchanged and retry the status check.'
      return { state: 'unavailable', message }
    } finally { transport.close() }
  })
  ipcMain.handle('barLocal:serverSetupResetFailedReplacementImport', async () => {
    const state = requireReplacementSetupState()
    const requestId = typeof state.replacement_import_request_id === 'string' ? state.replacement_import_request_id : null
    if (!requestId) throw new BarLocalAdapterError('RECOVERY_REQUEST_NOT_FOUND', 'There is no saved recovery import to reset.')
    const transport = replacementTransport(state)
    try {
      const response = await transport.get(`/v1/setup/recovery/replacement/import?request_id=${encodeURIComponent(requestId)}`)
      const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body : null
      if (response.status !== 200 || body?.ok !== true || body.status !== 'failed' || body.request_id !== requestId) {
        throw new BarLocalAdapterError('RECOVERY_REQUEST_UNRESOLVED', 'The service has not confirmed that this recovery import failed without creating a candidate. Keep the request and kit unchanged; no new restore request was started.')
      }
      const stagedDirectory = state.replacement_import_staged_directory
      const result = serverSetup.resetReplacementImportAfterFailedRequest(requestId)
      replacementRecoverySelection = null
      if (stagedDirectory) await removeStagedRecoveryKit(stagedDirectory, state).catch(() => {})
      return result
    } finally { transport.close() }
  })
  // Retained only for an older dedicated-profile process that has no workspace
  // host. The supported single-window lifecycle switches in place and never
  // uses app.relaunch() or startup-time userData selection.
  const relaunchWorkspace = () => {
    app.relaunch({ args: app.isPackaged ? [] : [app.getAppPath()] })
    setTimeout(() => app.quit(), 150)
  }
  ipcMain.handle('barLocal:selectLocalBarWorkspace', async () => {
    if (!workspaceHost) {
      const result = await runtime.selectLocalBarWorkspace()
      if (result.restart_required) {
        try { relaunchWorkspace() }
        catch (error) { runtime.cancelWorkspaceSelection(); throw error }
      }
      return result
    }
    return await switchWorkspace({ target: 'local_bar', prepare: () => runtime.selectLocalBarWorkspace() })
  })
  ipcMain.handle('barLocal:selectCloudWorkspace', async () => {
    if (!workspaceHost) {
      const result = await runtime.selectCloudWorkspace()
      if (result.restart_required) {
        try { relaunchWorkspace() }
        catch (error) { runtime.cancelWorkspaceSelection(); throw error }
      }
      return result
    }
    return await switchWorkspace({ target: 'cloud', prepare: () => runtime.selectCloudWorkspace(), start: true })
  })
  ipcMain.handle('barLocal:showWorkspaceChooser', async () => {
    if (!workspaceHost) {
      throw new BarLocalAdapterError('WORKSPACE_UNAVAILABLE', 'This app is running an older dedicated workspace and cannot return to the business chooser. Close and reopen the application.')
    }
    return await switchWorkspace({ target: 'chooser', prepare: () => runtime.showWorkspaceChooser() })
  })
  // A new Bar setup switches the same visible window to the isolated Bar
  // profile. The Restaurant window is never left running beside it.
  ipcMain.handle('barLocal:openLocalBarWorkspace', async (_event, request) => {
    if (workspaceHost) {
      runtime.assertCanOpenLocalBarWorkspace()
      const localRoot = runtime.localWorkspaceUserDataPath
      const resumeExisting = request?.resume_existing === true
      if (resumeExisting) {
        const saved = join(localRoot, 'bar-local', 'server-setup', 'server-setup.bin')
        if (!existsSync(saved) && runtime.localBarChooserEntry().status === 'none') {
          throw new BarLocalAdapterError('SETUP_NOT_FOUND', 'No saved local Bar was found in this Windows profile. No new Bar was created. Contact support if you used another profile.')
        }
      } else {
        const prefill = normalizeLocalBarSetupRequest(request)
        // localRoot is ALREADY the dedicated workspace root; dedicatedWorkspacePrefillPath
        // would append local-bar-workspace a second time and the shell would never see it.
        writeDurableAtomic(
          join(localRoot, LOCAL_BAR_SETUP_REQUEST_FILE),
          JSON.stringify(buildWorkspacePrefill(prefill, new Date().toISOString()))
        )
        // Associate only the exact draft that opened a genuinely new Bar
        // workspace. Existing saved attempts are never matched by business name.
        const originProfileId = request && typeof request === 'object' ? request.origin_profile_id : null
        if (isLocalProfileId(originProfileId) && runtime.localBarChooserEntry().status === 'none') {
          writeDurableAtomic(join(localRoot, 'bar-local', 'chooser-link.bin'), (storageForPath?.(localRoot) ?? safeStorage).encryptString(JSON.stringify({ version: 1, profile_id: originProfileId })))
        }
      }
      const mode = resumeExisting ? 'recovery' : 'setup'
      const result = await switchWorkspace({ target: 'local_bar', mode, prepare: () => runtime.enterLocalBarWorkspace({ mode }) })
      // The existing typeof guard permits objects (including arrays) and the
      // spread preserves their enumerable fields; this view adds no validation.
      return { opened: true, .../** @type {Record<string, unknown>} */ (result), workspace: 'local_bar' }
    }
    runtime.assertCanOpenLocalBarWorkspace()
    if (request?.resume_existing === true) {
      const saved = join(dirname(dedicatedWorkspacePrefillPath(app.getPath('userData'))), 'bar-local', 'server-setup', 'server-setup.bin')
      if (!existsSync(saved) && runtime.localBarChooserEntry().status === 'none') throw new BarLocalAdapterError('SETUP_NOT_FOUND', 'No saved local Bar was found in this Windows profile. No new Bar was created. Contact support if you used another profile.')
    } else {
      const prefill = normalizeLocalBarSetupRequest(request)
      writeDurableAtomic(
        dedicatedWorkspacePrefillPath(app.getPath('userData')),
        JSON.stringify(buildWorkspacePrefill(prefill, new Date().toISOString()))
      )
      const originProfileId = request && typeof request === 'object' ? request.origin_profile_id : null
      if (isLocalProfileId(originProfileId) && runtime.localBarChooserEntry().status === 'none') {
        writeDurableAtomic(join(dirname(dedicatedWorkspacePrefillPath(app.getPath('userData'))), 'bar-local', 'chooser-link.bin'), (storageForPath?.(dirname(dedicatedWorkspacePrefillPath(app.getPath('userData')))) ?? safeStorage).encryptString(JSON.stringify({ version: 1, profile_id: originProfileId })))
      }
    }
    writeDurableAtomic(join((/** @type {InitializedBarLocalProfileStateReadView} */ (runtime)).userDataPath, BAR_WORKSPACE_SELECTION_FILE), makeBarWorkspaceSelection('local_bar'))
    runtime.switchingWorkspace = true
    app.relaunch({ args: buildWorkspaceLaunchArguments({ isPackaged: app.isPackaged === true, appPath: app.getAppPath() }) })
    app.exit(0)
    return { opened: true, restart_required: true, workspace: 'dedicated_local_bar' }
  })
  /**
   * A committed owner setup or device pairing is already in the child profile.
   * Publish that profile to the live runtime and re-enter the same window instead
   * of relaunching. The durable setup/pairing record remains the recovery source.
   * @param {() => Promise<unknown>} operation
   */
  const finishLocalSetup = async (operation) => {
    const result = await operation()
    if (!runtime.restartRequired) return result
    if (!workspaceHost) {
      setTimeout(() => {
        try { app.relaunch(); app.exit(0) }
        catch (error) { runtime.logger.error?.('[BarLocal] Restart required after local setup.', error) }
      }, 900)
      return result
    }
    const switched = await switchWorkspace({
      target: 'local_bar',
      mode: 'setup',
      drain: false,
      prepare: () => runtime.enterLocalBarWorkspace({ mode: 'setup' })
    })
    // Preserve the existing object guard and enumerable property spread.
    // The guarded workspace-host branch returns a switch envelope. This expected
    // view preserves its existing enumerable spread without validating it.
    return { ...(result && typeof result === 'object' ? /** @type {Record<string, unknown>} */ (result) : {}), .../** @type {Record<string, unknown>} */ (switched) }
  }
  ipcMain.handle('barLocal:setupOwner', (_event, request) => finishLocalSetup(() => runtime.setupOwner(request)))
  ipcMain.handle('barLocal:pairDevice', (_event, request) => finishLocalSetup(() => runtime.pairDevice(request)))
  ipcMain.handle('barLocal:reconnectServer', (_event, request) => finishLocalSetup(() => runtime.reconnectServer(request)))
  ipcMain.handle('barLocal:resumeProvisioning', (_event, request) => finishLocalSetup(() => runtime.resumeProvisioning(request)))
  ipcMain.handle('barLocal:login', (_event, request) => runtime.login(request))
  ipcMain.handle('barLocal:getServingPrincipal', () => runtime.servingPrincipal())
  ipcMain.handle('barLocal:getServingSession', () => runtime.getServingSession())
  ipcMain.handle('barLocal:getNetworkPolicy', () => runtime.networkPolicy())
  ipcMain.handle('barLocal:activateTillOperator', (_event, request) => runtime.activateTillOperator(request))
  ipcMain.handle('barLocal:deactivateTillOperator', () => runtime.deactivateTillOperator())
  ipcMain.handle('barLocal:verifyManagerPin', (_event, request) => runtime.verifyManagerPin(request))
  ipcMain.handle('barLocal:consumePostSetupNotice', () => runtime.consumePostSetupNotice())
  ipcMain.handle('barLocal:recoverOwnerPassword', (_event, request) => serverSetup.recoverOwnerPassword(request))
  ipcMain.handle('barLocal:changeOwnerEmail', (_event, request) => runtime.changeOwnerEmail(request))
  ipcMain.handle('barLocal:logout', () => runtime.logout())
  ipcMain.handle('barLocal:startPairing', (_event, request) => runtime.startPairing(request))
  ipcMain.handle('barLocal:query', (_event, name, filters) => runtime.query(name, filters))
  ipcMain.handle('barLocal:dailyBriefing', () => createDailyBriefingStore({
    query: (name, filters) => runtime.query(name, filters), userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage
  })())
  const runDeviceDiagnostic = createLocalBarDeviceDiagnostics({ BrowserWindow, screen, localMode: AUTHORITY_MODES.BAR_LOCAL })
  ipcMain.handle('barLocal:deviceTest', (_event, request) => runDeviceDiagnostic(runtime.servingStatus(), request))
  const requireDeviceDiscovery = () => {
    const status = runtime.servingStatus()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL || !status.session_active
      || !status.session?.staff?.capabilities?.includes('settings.manage')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Device discovery requires local settings permission.')
    }
  }
  ipcMain.handle('barLocal:listDisplays', () => {
    requireDeviceDiscovery()
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((display, index) => ({
      id: String(display.id),
      label: `Display ${index + 1} — ${display.size.width} × ${display.size.height}`,
      isPrimary: display.id === primaryId
    }))
  })
  ipcMain.handle('barLocal:listPrinters', async () => {
    requireDeviceDiscovery()
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
    if (!window) return []
    const printers = await window.webContents.getPrintersAsync()
    return printers.map((printer) => ({ name: String(printer.name || '') })).filter((printer) => printer.name)
  })
  ipcMain.handle('barLocal:openDisplay', (_event, kind, options = {}) => {
    const status = runtime.servingStatus()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL || typeof openDisplayWindow !== 'function') {
      throw new BarLocalAdapterError('WORKSPACE_NOT_LOCAL', 'Pinned Bar displays are available only in the local Bar workspace.')
    }
    if (!status.session_active) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before opening a pinned display.')
    if (!status.session?.staff?.capabilities?.includes('settings.manage')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Opening pinned displays needs a local Settings manager.')
    }
    if (!['customer', 'bar', 'kitchen'].includes(String(kind))) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose a supported Bar display before opening it.')
    }
    const displayId = options?.displayId === undefined || options?.displayId === null ? undefined : String(options.displayId)
    if (displayId && !screen.getAllDisplays().some((display) => String(display.id) === displayId)) {
      throw new BarLocalAdapterError('DISPLAY_NOT_FOUND', 'That monitor is not connected to this computer. Refresh the monitor list and choose another one.')
    }
    return openDisplayWindow(String(kind), { displayId, fullScreen: options?.fullScreen === true })
  })
  ipcMain.handle('barLocal:toggleFullScreen', (event, options = {}) => {
    const status = runtime.status()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) {
      throw new BarLocalAdapterError('WORKSPACE_NOT_LOCAL', 'Full screen is available only in the local Bar workspace.')
    }
    if (!status.session_active) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before using full screen.')
    const window = BrowserWindow.fromWebContents(event.sender)
      || BrowserWindow.getFocusedWindow()
      || BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
    if (!window || window.isDestroyed()) return { success: false, error: 'No Bar window is available.' }
    if (options?.stateOnly !== true) window.setFullScreen(!window.isFullScreen())
    return { success: true, fullScreen: window.isFullScreen() }
  })
  ipcMain.handle('barLocal:receiptOutput', async (event, request = {}) => {
    const status = runtime.status()
    const mode = request?.mode === 'pdf' ? 'pdf' : request?.mode === 'print' ? 'print' : request?.mode === 'email' ? 'email' : null
    const saleId = String(request?.saleId || '')
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL || !mode) {
      throw new BarLocalAdapterError('WORKSPACE_NOT_LOCAL', 'Local Bar receipt output is available only in the authenticated local workspace.')
    }
    if (!status.session_active) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before printing or saving a receipt.')
    if (!status.session?.staff?.capabilities?.includes('pos.view')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Viewing a saved local receipt is not allowed for this staff account.')
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(saleId)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Choose a saved local receipt before printing.')
    }
    const verified = await runtime.query('sale.get', { sale_id: saleId })
    const receipt = verified?.data
    if (verified?.complete !== true || verified?.pagination?.has_more !== false
      || verified?.scope?.business_id !== status.session.business_id
      || verified?.scope?.outlet_id !== status.session.outlet_id
      || verified?.scope?.actor_staff_id !== status.session.staff?.staff_id
      || verified?.scope?.device_id !== status.session.device_id
      || verified?.scope?.role !== status.session.staff?.role
      || !Number.isSafeInteger(verified?.snapshot_watermark) || verified.snapshot_watermark < 0
      || !Array.isArray(verified?.unavailable) || verified.unavailable.length > 0
      || receipt?.sale_id !== saleId || !receipt?.receipt_number
      || typeof receipt?.receipt_series !== 'string' || !/^[A-Za-z0-9_-]{1,8}$/.test(receipt.receipt_series)
      || !Array.isArray(receipt?.lines) || !Array.isArray(receipt?.tenders)) {
      throw new BarLocalAdapterError('LOCAL_RECEIPT_UNVERIFIED', 'The saved receipt could not be confirmed in this Bar outlet. Refresh Sales and try again.')
    }
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed()) throw new BarLocalAdapterError('WINDOW_UNAVAILABLE', 'The receipt window is no longer available. Reopen the saved receipt and try again.')
    const businessResult = /** @type {BarLocalBusinessProfileQueryExpectedView} */ (await runtime.query('business.profile', {}))
    const profileData = /** @type {Record<string, unknown>|null|undefined} */ (businessResult?.data)
    const profileScope = businessResult?.scope
    if (businessResult?.complete !== true || businessResult?.pagination?.has_more !== false
      || profileScope?.business_id !== status.session.business_id
      || profileScope?.outlet_id !== status.session.outlet_id
      || profileScope?.actor_staff_id !== status.session.staff.staff_id
      || profileScope?.role !== status.session.staff.role
      || profileScope?.device_id !== status.session.device_id
      || typeof profileScope?.role !== 'string'
      || !Number.isSafeInteger(businessResult?.snapshot_watermark)
      || !Array.isArray(businessResult?.unavailable) || businessResult.unavailable.length > 0
      || !profileData || typeof profileData !== 'object' || Array.isArray(profileData)
      || typeof profileData.name !== 'string' || !profileData.name.trim()
      || typeof profileData.currency !== 'string' || !/^[A-Z]{3}$/.test(profileData.currency)
      || !profileData.profile || typeof profileData.profile !== 'object' || Array.isArray(profileData.profile)) {
      throw new BarLocalAdapterError('LOCAL_BUSINESS_PROFILE_UNVERIFIED', 'Business receipt details could not be confirmed locally. Refresh the Business profile before printing.')
    }
    const profile = /** @type {Record<string, unknown>} */ (profileData.profile)
    const profileLimits = { company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80, logo_data_url: 174786 }
    if (Object.entries(profileLimits).some(([key, max]) => Object.hasOwn(profile, key)
      && (typeof profile[key] !== 'string' || profile[key].length > max))) {
      throw new BarLocalAdapterError('LOCAL_BUSINESS_PROFILE_UNVERIFIED', 'A local business receipt field is malformed. Correct the Business profile before printing.')
    }
    if (typeof profile.logo_data_url === 'string' && profile.logo_data_url) requireDecodedLocalLogo(profile.logo_data_url)
    const footerSnapshot = receipt.receipt_footer_snapshot
    const footerVersion = receipt.receipt_footer_version
    const footerSnapshotPresent = typeof footerSnapshot === 'string'
      && footerSnapshot.length <= 500
      && Number.isSafeInteger(footerVersion) && footerVersion > 0
    const footerSnapshotHistoricallyUnknown = footerSnapshot === null && footerVersion === null
    if (!footerSnapshotPresent && !footerSnapshotHistoricallyUnknown) {
      throw new BarLocalAdapterError('LOCAL_RECEIPT_FOOTER_SNAPSHOT_UNVERIFIED', 'The saved receipt footer snapshot is missing or malformed. Refresh Sales before printing.')
    }
    // Older sales have no immutable footer snapshot. Do not substitute today's
    // setting and make the reprint look historically exact.
    const receiptFooter = footerSnapshotPresent ? footerSnapshot.trim() : ''
    const companyName = String(profile.company_name || '').trim()
    const operatingName = String(profileData.name).trim()
    const receiptHeading = companyName || operatingName
    const secondaryBusinessName = companyName && companyName !== operatingName ? operatingName : ''
    const receiptLabel = `${receipt.receipt_series}-${receipt.receipt_number}`
    const subtotalCents = parseLocalReceiptCents(receipt.subtotal)
    const discountCents = parseLocalReceiptCents(receipt.discount)
    if (subtotalCents === null || discountCents === null || subtotalCents < 0n || discountCents < 0n
      || (receipt.tax_mode === 'inclusive' && (parseLocalReceiptCents(receipt.gross_subtotal) === null || parseLocalReceiptCents(receipt.gross_discount) === null))) {
      throw new BarLocalAdapterError('LOCAL_RECEIPT_UNVERIFIED', 'The saved receipt totals could not be parsed as exact local amounts. Refresh Sales and try again.')
    }
    const localOrder = {
      id: receipt.sale_id,
      receipt_number: receiptLabel,
      created_at: receipt.created_at,
      total: receipt.total,
      authority_mode: 'bar_local',
      _authority_mode: 'bar_local',
      tax_mode: receipt.tax_mode,
      gross_total: receipt.gross_subtotal,
      gross_subtotal: receipt.gross_subtotal,
      gross_discount: receipt.gross_discount,
      discount_total: receipt.tax_mode === 'inclusive' ? receipt.gross_discount : receipt.discount,
      tax_total: receipt.tax,
      tip_total: receipt.tip,
      items: receipt.lines.map((line) => ({
        ...line,
        receipt_amount: line.line_total,
        item_name: line.name,
        modifiers: (Array.isArray(line.modifier_snapshot) ? line.modifier_snapshot : [])
          .map((modifier) => ({ name: modifier?.option_name || modifier?.name }))
          .filter((modifier) => modifier.name),
        item_notes: line.notes,
        price: line.unit_price,
        subtotal: line.line_subtotal,
        net_subtotal: line.line_subtotal,
        gross_subtotal: line.line_subtotal
      })),
      payment_breakdown: receipt.tenders
    }
    const receiptHtml = buildVerifiedLocalReceiptHtml(receipt, profile, profileData.name, profileData.currency, receiptFooter)
    if (mode === 'email') {
      // Optional delivery only. The sale is already committed by the local
      // authority before this handler runs, and a mail failure must never
      // touch or reverse the recorded sale. Requires an explicitly configured
      // sender; the stored SMTP user is not silently reused.
      const recipient = String(request?.to || '').trim()
      let receiptMailConfig = null
      try {
        if (!status.session?.business_id) throw new Error('The active local Bar business could not be verified.')
        receiptMailConfig = createLocalBarReceiptEmailConfigStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage }).get(status.session.business_id)
      } catch (error) {
        return { success: false, code: 'EMAIL_CONFIG_UNAVAILABLE', receipt_number: receiptLabel, error: `Receipt email settings could not be verified: ${error instanceof Error ? error.message : 'protected settings are unavailable'}. The sale remains recorded.` }
      }
      const mailStatus = describeReceiptEmailStatus(receiptMailConfig)
      if (!mailStatus.configured) {
        return { success: false, code: 'EMAIL_NOT_CONFIGURED', receipt_number: receiptLabel, error: `Receipt email is unavailable for this local Bar. ${mailStatus.reason || 'Configure the SMTP details and explicit From address in Manage > Settings > Receipt email.'} The sale remains recorded.` }
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || recipient.length > 254) {
        return { success: false, code: 'EMAIL_RECIPIENT_INVALID', receipt_number: receiptLabel, error: 'Enter a valid customer email address before sending the receipt. The sale remains recorded.' }
      }
      const sent = await sendReceiptEmail({
        to: recipient,
        subject: `Receipt ${receiptLabel} — ${receiptHeading}`,
        html: receiptHtml,
        text: `Receipt ${receiptLabel}\n${receiptHeading}\nTotal: ${profileData.currency} ${receipt.total}\nThis receipt was emailed after the sale was recorded locally.`,
        transportConfig: receiptMailConfig || undefined
      })
      if (!sent.success) {
        return { success: false, code: sent.code || 'EMAIL_SEND_FAILED', receipt_number: receiptLabel, error: `${sent.error || 'The mail server did not accept the receipt.'} The sale remains recorded; retry the same receipt or hand over a printed copy.` }
      }
      return { success: true, receipt_number: receiptLabel, to: recipient, sender: mailStatus.from }
    }
    const createReceiptRenderWindow = async () => {
      const outputWindow = new BrowserWindow({
        show: false,
        parent: window,
        width: 520,
        height: 900,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      })
      try {
        await outputWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(receiptHtml)}`)
        return outputWindow
      } catch (error) {
        if (!outputWindow.isDestroyed()) outputWindow.destroy()
        throw error
      }
    }
    if (mode === 'print') {
      const deviceResult = await runtime.query('device.receipt_profile', { outlet_id: status.session.outlet_id })
      const deviceData = deviceResult?.data
      const deviceScope = deviceResult?.scope
      if (deviceResult?.complete !== true || deviceResult?.pagination?.has_more !== false
        || deviceScope?.business_id !== status.session.business_id
        || deviceScope?.outlet_id !== status.session.outlet_id
        || deviceScope?.actor_staff_id !== status.session.staff.staff_id
        || deviceScope?.role !== status.session.staff.role
        || deviceScope?.device_id !== status.session.device_id
        || typeof deviceScope?.role !== 'string'
        || !Number.isSafeInteger(deviceResult?.snapshot_watermark)
        || !Array.isArray(deviceResult?.unavailable) || deviceResult.unavailable.length > 0
        || !deviceData || typeof deviceData !== 'object' || Array.isArray(deviceData)
        || !deviceData.preferences || typeof deviceData.preferences !== 'object' || Array.isArray(deviceData.preferences)
        || !Number.isSafeInteger(deviceData.version) || deviceData.version < 0) {
        throw new BarLocalAdapterError('LOCAL_DEVICE_PREFERENCES_UNVERIFIED', 'Receipt settings could not be confirmed for this POS computer. Open Manage > System Health > Devices and refresh before printing.')
      }
      const hardware = /** @type {Record<string, unknown>} */ (deviceData.preferences)
      if ((hardware.receipt_print_mode !== undefined && !['windows', 'escpos'].includes(String(hardware.receipt_print_mode)))
        || (hardware.receipt_paper_width !== undefined && !['58mm', '80mm', 'A4'].includes(String(hardware.receipt_paper_width)))
        || (hardware.receipt_printer_name !== undefined && typeof hardware.receipt_printer_name !== 'string')) {
        throw new BarLocalAdapterError('LOCAL_DEVICE_PREFERENCES_UNVERIFIED', 'The saved receipt method, paper width or printer name is malformed. Open Manage > System Health > Devices and correct the settings before printing.')
      }
      const printMode = String(hardware.receipt_print_mode || 'windows')
      if (printMode === 'escpos') {
        const directResult = await printEscPosReceipt({
          order: localOrder,
          business: {
            company_name: secondaryBusinessName,
            lodge_name: receiptHeading,
            address: profile.address,
            city: profile.city,
            country: profile.country,
            phone: profile.phone,
            email: profile.email,
            website: typeof profile.website === 'string' ? profile.website.trim() : '',
            vat_number: profile.vat_number,
            currency: profileData.currency,
            receipt_footer: receiptFooter
          },
          settings: hardware,
          // The caller spends the one-shot kick; the adapter re-checks that the
          // drawer is enabled, electronic and that this was a cash sale.
          openDrawer: request?.openDrawer === true,
          includeWebsite: true,
          defaultFooter: false
        })
        return directResult.success
          ? { success: true, receipt_number: receiptLabel, transport: directResult.transport }
          : { success: false, receipt_number: receiptLabel, error: directResult.error || 'The configured direct printer did not accept the receipt.' }
      }

      const printerName = String(hardware.receipt_printer_name || '').trim()
      if (printerName) {
        const printers = await window.webContents.getPrintersAsync()
        if (!printers.some((printer) => String(printer.name || '') === printerName)) {
          return { success: false, receipt_number: receiptLabel, error: `The saved printer “${printerName}” was not found on this POS computer. Open Manage > System Health > Devices, select a connected printer and save.` }
        }
      }
      const outputWindow = await createReceiptRenderWindow()
      try {
        const paperWidth = String(hardware.receipt_paper_width || '80mm')
        const pageSize = paperWidth === 'A4' ? 'A4' : {
          width: paperWidth === '58mm' ? 58000 : 80000,
          height: Math.min(1000000, Math.max(80000, 70000 + receipt.lines.length * 14000))
        }
        return await new Promise((resolve) => outputWindow.webContents.print({
          silent: Boolean(printerName),
          ...(printerName ? { deviceName: printerName } : {}),
          pageSize,
          printBackground: true,
          margins: { marginType: 'none' }
        }, (success, reason) => {
          resolve(success ? { success: true, receipt_number: receiptLabel }
            : { success: false, receipt_number: receiptLabel, error: String(reason || 'The operating system did not start printing.') })
        }))
      } finally {
        if (!outputWindow.isDestroyed()) outputWindow.close()
      }
    }
    if (!dialog?.showSaveDialog) throw new BarLocalAdapterError('PDF_SAVE_UNAVAILABLE', 'The local PDF save dialog is not available in this app build.')
    const receiptName = receiptLabel
    const safeName = receiptName.replace(/[^a-z0-9.-]+/gi, '-').slice(0, 80) || 'receipt'
    const save = await dialog.showSaveDialog(window, {
      title: 'Save local Bar receipt as PDF', defaultPath: `${safeName}.pdf`,
      filters: [{ name: 'PDF files', extensions: ['pdf'] }]
    })
    if (save.canceled || !save.filePath) return { success: false, cancelled: true }
    const outputWindow = await createReceiptRenderWindow()
    try {
      const pdf = await outputWindow.webContents.printToPDF({ printBackground: true, marginsType: 'none', pageSize: 'A4' })
      writeFileSync(save.filePath, pdf)
      return { success: true, receipt_number: receiptLabel }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'The PDF could not be saved.' }
    } finally {
      if (!outputWindow.isDestroyed()) outputWindow.close()
    }
  })
  const localBarReceiptEmailView = (businessId) => {
    try {
      const config = businessId
        ? createLocalBarReceiptEmailConfigStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage }).get(businessId)
        : null
      const receipt = describeReceiptEmailStatus(config)
      return {
        ...receipt,
        status: config ? (receipt.configured ? 'configured' : 'unavailable') : 'unset',
        host: config?.host || '',
        port: config?.port || 587,
        user: config?.user || '',
        reply_to: config?.reply_to || ''
      }
    } catch (error) {
      return {
        configured: false,
        sender_configured: false,
        from: '',
        status: 'unavailable',
        host: '',
        port: 587,
        user: '',
        reply_to: '',
        reason: error instanceof Error ? error.message : 'Protected local Bar email settings could not be verified.'
      }
    }
  }
  const requireLocalReceiptEmailSettings = (capability) => {
    const status = runtime.servingStatus()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) throw new BarLocalAdapterError('WORKSPACE_NOT_LOCAL', 'Receipt-email settings are available only in the authenticated local Bar workspace.')
    const actorId = resolveLocalBarStaffId(status.session?.staff)
    if (!status.session_active || !status.session?.business_id || !actorId) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before viewing or changing receipt-email settings.')
    if (status.session.staff.role !== 'owner') throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Only the signed-in local Bar owner can view or change SMTP settings.')
    const capabilities = status.session.staff.capabilities
    if (!Array.isArray(capabilities) || !capabilities.includes(capability)) throw new BarLocalAdapterError('CAPABILITY_DENIED', `This local Bar account needs ${capability} permission for receipt-email settings.`)
    return { status, actorId }
  }
  ipcMain.handle('barLocal:receiptEmailStatus', async () => {
    const status = runtime.servingStatus()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL || !status.session_active
      || !status.session?.business_id || !resolveLocalBarStaffId(status.session?.staff)) {
      return { configured: false, sender_configured: false, from: '', status: 'unavailable', reason: 'Sign in to the local Bar to check receipt-email setup.' }
    }
    const view = localBarReceiptEmailView(status.session?.business_id)
    // Cashiers need only the sender's delivery readiness for the receipt
    // action. Keep SMTP host, account name and reply-to in the settings-only
    // Local Bar SMTP configuration details remain owner-only and require settings.manage.
    return {
      configured: view.configured,
      sender_configured: view.sender_configured,
      from: view.from,
      status: view.status,
      reason: view.reason
    }
  })
  ipcMain.handle('barLocal:receiptEmailConfigStatus', async () => {
    const { status } = requireLocalReceiptEmailSettings('settings.manage')
    return localBarReceiptEmailView(status.session.business_id)
  })
  ipcMain.handle('barLocal:saveReceiptEmailConfig', async (_event, request = {}) => {
    const { status, actorId } = requireLocalReceiptEmailSettings('settings.manage')
    try {
      createLocalBarReceiptEmailConfigStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage }).save({
        businessId: status.session.business_id,
        actorId,
        host: request?.host,
        port: request?.port,
        user: request?.user,
        password: request?.password,
        from: request?.from,
        reply_to: request?.reply_to
      })
      const view = localBarReceiptEmailView(status.session.business_id)
      return view.status === 'configured'
        ? { success: true, ...view, message: 'Receipt email settings were saved securely for this local Bar.' }
        : { success: false, ...view, error: 'The settings were written, but their saved state could not be verified.' }
    } catch (error) {
      return { success: false, status: 'unavailable', error: error instanceof Error ? error.message : 'Receipt email settings could not be saved.' }
    }
  })
  ipcMain.handle('barLocal:getControlRecovery', (_event, key) => runtime.getControlRecovery(key))
  ipcMain.handle('barLocal:listDrawerRecovery', () => runtime.listDrawerRecovery())
  ipcMain.handle('barLocal:listDrawerHandoverRecovery', () => runtime.listDrawerHandoverRecovery())
  ipcMain.handle('barLocal:setControlRecovery', (_event, request) => runtime.setControlRecovery(request))
  ipcMain.handle('barLocal:clearControlRecovery', (_event, request) => runtime.clearControlRecovery(request))
  ipcMain.handle('barLocal:requestApprovalForCommand', (_event, request) => runtime.requestApprovalForCommand(request))
  /**
   * @param {() => Promise<unknown>} operation
   * @param {unknown} operationId
   */
  const executeFinancialIntent = async (operation, operationId) => {
    try {
      return await operation()
    } catch (error) {
      // Electron IPC does not reliably preserve custom Error properties.
      // Keep an ambiguous outcome explicit and serializable so the renderer
      // can retry the exact journaled operation rather than inventing a key.
      // The expected-data views below preserve existing thrown-object reads;
      // they do not validate the thrown value or its other fields.
      if (error && typeof error === 'object' && (/** @type {{ outcomeUnknown?: unknown }} */ (error)).outcomeUnknown === true) {
        return {
          ok: false,
          outcome: 'unknown',
          operation_id: (/** @type {{ operationId?: unknown }} */ (error)).operationId || operationId || null,
          error: {
            code: typeof (/** @type {{ code?: unknown }} */ (error)).code === 'string' ? (/** @type {{ code: string }} */ (error)).code : 'UNKNOWN_OUTCOME',
            message: typeof (/** @type {{ message?: unknown }} */ (error)).message === 'string' ? (/** @type {{ message: string }} */ (error)).message : 'The local operation outcome is unknown.',
            retry_same_operation: true
          }
        }
      }
      throw error
    }
  }
  ipcMain.handle('barLocal:command', (_event, request) => {
    if (request?.command === 'business.profile.update' && Object.hasOwn(request?.payload?.profile || {}, 'logo_data_url')) {
      const logo = request.payload.profile.logo_data_url
      if (typeof logo !== 'string') throw new BarLocalAdapterError('VALIDATION_FAILED', 'The local business logo must be supplied as bounded PNG data.')
      if (logo) requireDecodedLocalLogo(logo)
    }
    return executeFinancialIntent(() => runtime.command(request), request?.operation_id)
  })
  ipcMain.handle('barLocal:retryOperation', (_event, operationId) => executeFinancialIntent(() => runtime.retryOperation(operationId), operationId))
  ipcMain.handle('barLocal:nativeHposProductSave', (_event, request) => executeFinancialIntent(() => saveNativeHposBarProduct(runtime, request), request?.operation_key))
  ipcMain.handle('barLocal:nativeHposProductRetry', (_event, operationId) => executeFinancialIntent(() => retryNativeHposBarProduct(runtime, operationId), operationId))
  ipcMain.handle('barLocal:nativeHposMenuRead', (_event, kind) => readNativeHposMenu(runtime, kind))
  /**
   * Shared admission for the offline catalogue transfer. Both directions need
   * the authenticated local Bar authority; nothing here can reach Supabase.
   * @param {string} capability
   */
  const requireLocalCatalogueSession = (capability) => {
    const status = runtime.servingStatus()
    if (status.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) {
      throw new BarLocalAdapterError('WORKSPACE_NOT_LOCAL', 'Catalogue spreadsheet transfer is available only on the authenticated local Bar authority.')
    }
    if (!status.session_active || !status.session?.business_id || !resolveLocalBarStaffId(status.session?.staff)) throw new BarLocalAdapterError('AUTH_INVALID', 'Sign in to the local Bar before transferring catalogue data.')
    const capabilities = status.session?.staff?.capabilities
    if (!Array.isArray(capabilities) || !capabilities.includes(capability)) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'This staff account cannot transfer catalogue data.')
    }
    return status
  }
  const localCatalogueScope = (status) => ({
    business_id: status.session?.business_id || null,
    outlet_id: status.session?.outlet_id || null,
    actor_id: resolveLocalBarStaffId(status.session?.staff)
  })
  const sameLocalCatalogueScope = (left, right) => left.business_id === right.business_id
    && left.outlet_id === right.outlet_id && left.actor_id === right.actor_id
  // A renderer-local busy flag cannot serialize two windows. Keep one main-
  // process importer per immutable batch so a parallel retry cannot race the
  // durable row outcomes or advance beyond a row whose result is still unknown.
  const catalogueImportsInFlight = new Set()
  ipcMain.handle('barLocal:catalogueExport', async (event, request = {}) => {
    const initialStatus = requireLocalCatalogueSession('pos.view')
    const initialScope = localCatalogueScope(initialStatus)
    const menu = await readNativeHposMenu(runtime, 'menu')
    const stock = await readNativeHposMenu(runtime, 'stock')
    const afterReads = requireLocalCatalogueSession('pos.view')
    if (!sameLocalCatalogueScope(initialScope, localCatalogueScope(afterReads))) {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The signed-in Bar, outlet, or operator changed during catalogue export. Reopen the export under the current scope.')
    }
    if (menu?.complete !== true || stock?.complete !== true) {
      throw new BarLocalAdapterError('LOCAL_CATALOGUE_UNVERIFIED', 'The catalogue could not be verified locally. Refresh Products and Stock before exporting.')
    }
    // Combined export must come from one matching business/outlet/watermark.
    if (!menu?.snapshot || !stock?.snapshot || menu.snapshot !== stock.snapshot) {
      throw new BarLocalAdapterError('LOCAL_CATALOGUE_UNVERIFIED', 'The menu and stock snapshots do not match. Refresh Products and Stock before exporting.')
    }
    const buffer = buildCatalogueWorkbook({ menu: menu.rows, stock: stock.rows })
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed() || !dialog?.showSaveDialog) {
      throw new BarLocalAdapterError('PDF_SAVE_UNAVAILABLE', 'The spreadsheet save dialog is not available in this app build.')
    }
    const suggested = typeof request?.defaultName === 'string' && /^[\w .-]{1,80}$/.test(request.defaultName) ? request.defaultName : 'bar-catalogue'
    const save = await dialog.showSaveDialog(window, {
      title: 'Export Bar catalogue as a spreadsheet',
      defaultPath: `${suggested}.xlsx`,
      filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }]
    })
    if (save.canceled || !save.filePath) return { success: false, cancelled: true }
    const beforeWrite = requireLocalCatalogueSession('pos.view')
    if (!sameLocalCatalogueScope(initialScope, localCatalogueScope(beforeWrite))) {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The signed-in Bar, outlet, or operator changed while the save dialog was open. The workbook was not written.')
    }
    writeFileSync(save.filePath, buffer)
    return { success: true, filePath: save.filePath, rows: menu.rows.length }
  })
  ipcMain.handle('barLocal:catalogueImportPreview', async (event) => {
    const status = requireLocalCatalogueSession('menu.manage')
    if (!status.session?.staff?.capabilities?.includes('inventory.manage')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Importing products creates stock, so this account also needs inventory.manage.')
    }
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed() || !dialog?.showOpenDialog) {
      throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The spreadsheet picker is not available in this app build.')
    }
    const selection = await dialog.showOpenDialog(window, {
      title: 'Choose a product spreadsheet to preview',
      properties: ['openFile'],
      filters: [{ name: 'Spreadsheet', extensions: ['xlsx', 'xlsm', 'csv'] }]
    })
    if (selection.canceled || selection.filePaths.length !== 1) return { success: false, cancelled: true }
    const currentStatus = requireLocalCatalogueSession('menu.manage')
    if (!currentStatus.session?.staff?.capabilities?.includes('inventory.manage')
      || !sameLocalCatalogueScope(localCatalogueScope(status), localCatalogueScope(currentStatus))) {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The Bar, outlet, or operator changed while the workbook picker was open. Reopen the workbook preview under the current signed-in scope.')
    }
    const parsed = parseCatalogueWorkbook(selection.filePaths[0])
    if (!parsed.ok) return { success: false, error: parsed.error }
    const actorId = resolveLocalBarStaffId(status.session?.staff)
    const businessId = status.session?.business_id
    if (typeof actorId !== 'string' || typeof businessId !== 'string') {
      throw new BarLocalAdapterError('AUTH_INVALID', 'The local Bar business or operator identity could not be verified; no import plan was created.')
    }
    const plan = createCatalogueImportPlan(parsed, {
      businessId,
      outletId: status.session?.outlet_id || null,
      actorId
    })
    const batchId = plan.preview_id
    if (plan.validation_errors.length === 0) {
      const rows = plan.rows.map((row) => {
        const { row_id, operation_id, row_number, ...product } = row
        return { row_id, operation_id, row_number, name: String(product.name), product }
      })
      createCatalogueImportRecoveryStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage }).createPlan({
        batch_id: batchId,
        preview_id: plan.preview_id,
        plan_hash: plan.plan_hash,
        scope: plan.scope,
        source: plan.source,
        rows
      })
    }
    return {
      success: true,
      ...plan,
      batch_id: plan.validation_errors.length === 0 ? batchId : null,
      fileName: plan.source.file_name,
      sheetName: plan.source.sheet_name
    }
  })
  ipcMain.handle('barLocal:catalogueImportStatus', async () => {
    const status = requireLocalCatalogueSession('menu.manage')
    if (!status.session?.staff?.capabilities?.includes('inventory.manage')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Importing products creates stock, so this account also needs inventory.manage.')
    }
    const store = createCatalogueImportRecoveryStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage })
    const batch = store.status({ business_id: status.session.business_id, outlet_id: status.session.outlet_id || null, actor_id: resolveLocalBarStaffId(status.session.staff) })
    return { success: true, batch: batch ? {
      batch_id: batch.batch_id,
      preview_id: batch.preview_id,
      state: batch.counts.unknown > 0 ? 'unknown' : (batch.counts.unattempted > 0 ? 'pending' : 'complete'),
      scope: batch.scope,
      source: batch.source,
      counts: batch.counts,
      results: batch.rows.map((row) => ({ ...row.product, row_id: row.row_id, operation_id: row.operation_id, row_number: row.row_number, status: row.status, outcome: row.outcome, product_id: row.product_id, inventory_item_id: row.inventory_item_id, error: row.error }))
    } : null }
  })
  ipcMain.handle('barLocal:catalogueImportApply', async (_event, request = {}) => {
    const status = requireLocalCatalogueSession('menu.manage')
    if (!status.session?.staff?.capabilities?.includes('inventory.manage')) {
      throw new BarLocalAdapterError('CAPABILITY_DENIED', 'Importing products creates stock, so this account also needs inventory.manage.')
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some((key) => key !== 'batch_id') || Object.hasOwn(request, 'rows') || Object.hasOwn(request, 'products')) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'Resume a saved catalogue batch by its batch ID only. Replacement row payloads are not accepted.')
    }
    const batchId = String(request?.batch_id || '')
    const scope = { business_id: status.session.business_id, outlet_id: status.session.outlet_id || null, actor_id: resolveLocalBarStaffId(status.session.staff) }
    const store = createCatalogueImportRecoveryStore({ userDataPath: runtime.userDataPath, safeStorage: runtime.safeStorage })
    const batch = store.get(batchId, scope)
    if (!batch) throw new BarLocalAdapterError('VALIDATION_FAILED', 'No saved catalogue import batch was found for this Bar, outlet and operator. Preview the workbook again before importing.')
    if (batch.rows.length > CATALOGUE_IMPORT_LIMIT) throw new BarLocalAdapterError('VALIDATION_FAILED', `Import at most ${CATALOGUE_IMPORT_LIMIT} products at a time.`)
    if (catalogueImportsInFlight.has(batchId)) {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'This exact catalogue batch is already being resolved in another window. Refresh saved import status before retrying it.')
    }
    catalogueImportsInFlight.add(batchId)
    try {
    let scopeChanged = false
    for (let index = 0; index < batch.rows.length; index += 1) {
      const row = batch.rows[index]
      if (row.status === 'committed' || row.status === 'refused') continue
      let currentStatus
      try { currentStatus = requireLocalCatalogueSession('menu.manage') } catch { scopeChanged = true; break }
      if (!currentStatus.session?.staff?.capabilities?.includes('inventory.manage')
        || !sameLocalCatalogueScope(scope, localCatalogueScope(currentStatus))) { scopeChanged = true; break }
      const validated = normalizeCatalogueRow(row.product, row.row_number - 2)
      if (!validated.ok) {
        store.updateRow({ batchId, scope, rowId: row.row_id, status: 'refused', error: validated.error })
        continue
      }
      // Persist uncertainty before dispatch. A restart at any point retries
      // this exact operation ID and immutable normalized row payload.
      store.updateRow({ batchId, scope, rowId: row.row_id, status: 'unknown', outcome: 'dispatch_pending', error: 'This row is being resolved with its saved operation ID.' })
      let outcome
      try {
        outcome = await executeFinancialIntent(() => saveNativeHposBarProduct(runtime, buildProductSaveRequest(validated.row, {
          operationId: row.operation_id,
          outletId: scope.outlet_id
        })), row.operation_id)
      } catch (error) {
        // A thrown exception is not an authoritative refusal: it may be a
        // lost reply, an IPC failure, or an adapter error after dispatch. Only
        // the structured local-service refusal below can close this row.
        store.updateRow({ batchId, scope, rowId: row.row_id, status: 'unknown', outcome: 'unknown', error: error instanceof Error ? error.message : 'The local Bar service did not confirm this row. Resume this exact saved batch before continuing.' })
        break
      }
      const authoritativeResult = outcome?.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result) ? outcome.result : null
      const productId = typeof authoritativeResult?.menu_item_id === 'string' ? authoritativeResult.menu_item_id : null
      const inventoryItemId = typeof authoritativeResult?.inventory_item_id === 'string' ? authoritativeResult.inventory_item_id : null
      const receipt = outcome?.receipt && typeof outcome.receipt === 'object' && !Array.isArray(outcome.receipt) ? outcome.receipt : null
      const receiptVerified = Boolean(receipt
        && receipt.operation_id === row.operation_id
        && typeof receipt.authority_id === 'string' && receipt.authority_id.length > 0
        && typeof receipt.authority_epoch === 'number' && Number.isSafeInteger(receipt.authority_epoch)
        && typeof receipt.commit_sequence === 'number' && Number.isSafeInteger(receipt.commit_sequence))
      const validProductId = typeof productId === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)
      const committed = outcome?.success === true && outcome?.outcome === 'committed_local' && receiptVerified && validProductId
      const explicitlyRefused = outcome?.success === false && outcome?.outcome === 'refused'
      // Any malformed or incomplete committed response may follow a durable
      // write, so leave the exact row unresolved instead of inventing refusal.
      const unknown = !committed && !explicitlyRefused
      const message = typeof outcome?.error === 'string' ? outcome.error : (typeof outcome?.error?.message === 'string' ? outcome.error.message : null)
      store.updateRow({
        batchId,
        scope,
        rowId: row.row_id,
        status: committed ? 'committed' : (unknown ? 'unknown' : 'refused'),
        outcome: committed ? 'committed_local' : (unknown ? 'unknown' : 'refused'),
        productId,
        inventoryItemId,
        error: committed ? null : (message || (unknown ? 'The local Bar did not confirm this row with its exact operation receipt and product identity. Resume this exact batch before importing anything else.' : 'The local Bar authority refused this product row.'))
      })
      if (unknown) break
      try {
        const afterStatus = requireLocalCatalogueSession('menu.manage')
        if (!afterStatus.session?.staff?.capabilities?.includes('inventory.manage')
          || !sameLocalCatalogueScope(scope, localCatalogueScope(afterStatus))) { scopeChanged = true; break }
      } catch { scopeChanged = true; break }
    }
    const updated = store.get(batchId, scope)
    const counts = updated.counts
    const results = updated.rows.map((row) => ({ ...row.product, row_id: row.row_id, operation_id: row.operation_id, row_number: row.row_number, status: row.status, outcome: row.outcome, product_id: row.product_id, inventory_item_id: row.inventory_item_id, error: row.error }))
    return {
      success: counts.committed === batch.rows.length,
      batch_id: batchId,
      results,
      counts,
      ...(scopeChanged ? { scope_changed: true, error: 'The signed-in Bar, outlet, or operator changed. Remaining rows were left unattempted under the saved original batch.' } : {}),
      imported: counts.committed,
      failed: counts.refused + counts.unknown + counts.unattempted
    }
    } finally {
      catalogueImportsInFlight.delete(batchId)
    }
  })
  ipcMain.handle('barLocal:getOpenIntents', () => runtime.getOpenIntents())
  ipcMain.handle('barLocal:getOperation', (_event, operationId) => runtime.getOperation(operationId))
  ipcMain.handle('barLocal:staffRoster', () => runtime.staffRoster())
  ipcMain.handle('barLocal:adminStatus', () => runtime.adminStatus())
  ipcMain.handle('barLocal:adminEntitlement', () => runtime.adminEntitlement())
  ipcMain.handle('barLocal:adminActivateEntitlement', (_event, request) => runtime.adminActivateEntitlement(request?.grant ?? request))
  ipcMain.handle('barLocal:adminImportGrant', async (event) => {
    if (!dialog?.showOpenDialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The grant file picker is unavailable in this app build.')
    const window = BrowserWindow.fromWebContents(event.sender)
    const selection = await dialog.showOpenDialog(window, {
      title: 'Import signed add-on grant',
      properties: ['openFile'],
      filters: [{ name: 'JSON grant', extensions: ['json'] }]
    })
    if (selection.canceled || selection.filePaths.length !== 1) return { canceled: true }
    let grant
    try { grant = JSON.parse(readFileSync(selection.filePaths[0], 'utf8')) } catch {
      throw new BarLocalAdapterError('VALIDATION_FAILED', 'The selected file is not a valid JSON add-on grant.')
    }
    return runtime.adminActivateEntitlement(grant)
  })
  ipcMain.handle('barLocal:adminBackups', () => runtime.adminBackups())
  ipcMain.handle('barLocal:adminRunBackup', (_event, request) => runtime.adminRunBackup(request))
  ipcMain.handle('barLocal:adminVerifyBackup', (_event, request) => runtime.adminVerifyBackup(request))
  ipcMain.handle('barLocal:adminRestoreDrill', (_event, request) => runtime.adminRestoreDrill(request))
  ipcMain.handle('barLocal:adminCreateSupportSnapshot', () => runtime.adminCreateSupportSnapshot())
  ipcMain.handle('barLocal:adminGetSupportSnapshot', () => runtime.adminGetSupportSnapshot())
  ipcMain.handle('barLocal:adminReplicationStatus', () => runtime.adminReplicationStatus())
  ipcMain.handle('barLocal:standbyEnroll', (_event, request) => runtime.standbyEnroll(request))
  ipcMain.handle('barLocal:adminSetDurability', (_event, request) => runtime.adminSetDurability(request))
  ipcMain.handle('barLocal:adminSwitchover', (_event, request) => runtime.adminSwitchover(request))
  ipcMain.handle('barLocal:adminUpdateStatus', () => runtime.adminUpdateStatus())
  ipcMain.handle('barLocal:adminImportUpdatePackage', async () => {
    if (!dialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The local update package picker is unavailable.')
    const selection = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (selection.canceled || selection.filePaths.length !== 1) return { canceled: true }
    const response = await runtime.adminUpdateStatus()
    const candidates = [response, response?.data, response?.result]
    const inboxCandidate = candidates.find((candidate) => candidate && typeof candidate === 'object' && typeof (/** @type {Record<string, unknown>} */ (candidate)).inbox_dir === 'string')
    const inboxDir = inboxCandidate && typeof inboxCandidate === 'object'
      ? (/** @type {Record<string, unknown>} */ (inboxCandidate)).inbox_dir
      : undefined
    if (typeof inboxDir !== 'string' || inboxDir.trim() === '') {
      throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The local service did not provide a valid signed-update inbox path.')
    }
    return importUpdatePackageDirectory({ sourceDir: selection.filePaths[0], inboxDir })
  })
  ipcMain.handle('barLocal:adminStageUpdate', (_event, request) => runtime.adminStageUpdate(request))
  ipcMain.handle('barLocal:adminApplyUpdate', (_event, request) => runtime.adminApplyUpdate(request))
  // -- Desktop application update (separate from the signed service package) --
  // An authorised operator selects a signed offline installer. The manifest is
  // verified against the pinned Ed25519 release key, compatibility and the
  // installer checksum are enforced, unresolved local work blocks installation,
  // and a pre-upgrade encrypted backup is required before the installer runs.
  const desktopUpdateStagingDir = () => join(runtime.userDataPath, 'desktop-updates')
  const desktopUpdateTrust = () => readDesktopUpdateTrust(process.env, (file) => readFileSync(file, 'utf8'),
    app.isPackaged ? join(process.resourcesPath, 'bar-desktop-update-trust', 'trust.json') : undefined)
  const desktopUpdateActive = () => !runtime.training && !runtime.switchingWorkspace && !runtime.desktopUpdateInProgress
    && runtime.mode === AUTHORITY_MODES.BAR_LOCAL && (!workspaceHost || workspaceHost.isLocalBarActive())
  const desktopUpdateCanShowOffer = () => authorizeLocalDesktopRelease({
    productId: buildProductId,
    isActive: desktopUpdateActive,
    verifyManager: () => runtime.adminStatus()
  })
  const desktopRelease = buildProductId === 'hospitality-pos' ? createLocalDesktopReleaseController({
    productId: buildProductId,
    currentVersion: () => app.getVersion(),
    trust: desktopUpdateTrust,
    stagingDir: desktopUpdateStagingDir,
    authorize: desktopUpdateCanShowOffer,
    // Background checks retrieve signed metadata only. Installation and
    // installer downloads still require a freshly verified manager.
    authorizeCheck: async () => desktopUpdateActive()
  }) : null
  let desktopStageBusy = false
  const desktopUpdateStatus = () => readDesktopUpdateState({
    stagingDir: desktopUpdateStagingDir(),
    currentVersion: app.getVersion(),
    productId: buildProductId,
    trust: desktopUpdateTrust()
  })
  const desktopUpdateSelectPackage = async () => {
    // The picker is an update mutation boundary. Re-check the service-issued
    // manager capability in main; a hidden/disabled renderer button is not
    // authorization.
    await runtime.adminStatus()
    if (!dialog) throw new BarLocalAdapterError('SERVICE_UNAVAILABLE', 'The desktop update package picker is unavailable.')
    if (desktopStageBusy) return { ok: false, code: 'UPDATE_ALREADY_IN_PROGRESS', message: 'A desktop update is already being staged.' }
    desktopStageBusy = true
    try {
      const selection = await dialog.showOpenDialog({ properties: ['openDirectory'] })
      if (selection.canceled || selection.filePaths.length !== 1) return { canceled: true }
      return await stageDesktopUpdatePackage({
        sourceDir: selection.filePaths[0], stagingDir: desktopUpdateStagingDir(), productId: buildProductId,
        currentVersion: app.getVersion(), trust: desktopUpdateTrust()
      })
    } finally { desktopStageBusy = false }
  }
  /** @param {unknown} request */
  let desktopUpdateInstallPromise = null
  const desktopUpdateInstall = async (request) => {
    await runtime.adminStatus()
    if (desktopUpdateInstallPromise) {
      return { ok: false, code: 'UPDATE_ALREADY_IN_PROGRESS', message: 'A desktop update is already being prepared on this computer. Wait for that operation to finish.' }
    }
    if (runtime.switchingWorkspace) {
      return { ok: false, code: 'UPDATE_BLOCKED_BY_WORKSPACE_CHANGE', message: 'A business setup or workspace change is already in progress. Finish that transition before preparing an application update.' }
    }
    // Fence new local IPC work and drain operations already inside the main
    // process before checking the durable journal and making the backup.
    runtime.switchingWorkspace = true
    runtime.desktopUpdateInProgress = true
    let installerLaunched = false
    try {
      if (workspaceHost && !(await workspaceHost.waitForIdle(15000))) {
        return { ok: false, code: 'UPDATE_BLOCKED_BY_BUSY_WORK', message: 'Local Bar operations are still finishing. No backup or installer was started; wait for the till to become idle and try again.' }
      }
      const operation = installStagedDesktopUpdate({
        stagingDir: desktopUpdateStagingDir(),
        currentVersion: app.getVersion(),
        productId: buildProductId,
        trust: desktopUpdateTrust(),
        request: request && typeof request === 'object' ? /** @type {{confirm?: unknown, authorized_by?: unknown, reason?: unknown}} */ (request) : {},
        openIntents: () => runtime.getOpenIntents(),
        createBackup: (label) => runtime.adminRunBackup({ label }),
        verifyBackup: (file_name) => runtime.adminVerifyBackup({ file_name }),
        launchInstaller: async (installerPath, args, expected) => {
          // Final trust check after backup creation and pending-marker write.
          // Spawn follows synchronously after the verified file identity so an
          // asynchronous gap cannot silently substitute another staged file.
          let finalPackage
          try {
            finalPackage = await verifyStagedDesktopUpdate({
              stagingDir: desktopUpdateStagingDir(),
              currentVersion: app.getVersion(),
              productId: buildProductId,
              trust: desktopUpdateTrust()
            })
          } catch {
            return {
              ok: false,
              code: 'UPDATE_PRELAUNCH_VERIFY_FAILED',
              message: 'The staged desktop update could not be revalidated immediately before launch. Nothing was started; keep the verified backup and select the approved package again.',
              not_launched: true
            }
          }
          if (!finalPackage.ok || !finalPackage.staged
            || finalPackage.packageIdentity !== expected.packageIdentity
            || finalPackage.staged.manifest.product !== expected.productId
            || finalPackage.staged.manifest.version !== expected.version
            || finalPackage.staged.installer_sha256 !== expected.installerSha256
            || finalPackage.staged.installer_bytes !== expected.installerBytes
            || finalPackage.installerPath !== installerPath) {
            return {
              ok: false,
              code: finalPackage.ok ? 'UPDATE_PACKAGE_CHANGED' : finalPackage.code,
              message: finalPackage.ok
                ? 'The signed desktop update changed immediately before launch. Nothing was started; select and verify the approved package again.'
                : `${finalPackage.message} Nothing was started; select and verify the approved package again.`,
              not_launched: true
            }
          }
          return launchDesktopInstallerWithLockedDigest(finalPackage.installerPath, args, {
            installerSha256: finalPackage.staged.installer_sha256,
            installerBytes: finalPackage.staged.installer_bytes
          })
        },
        quit: () => {
          // Let the IPC reply reach the renderer before the app closes for the
          // installer. The installer itself waits for the process to exit.
          setTimeout(() => {
            try { app.quit() } catch { try { app.exit(0) } catch {} }
          }, 900)
        }
      })
      desktopUpdateInstallPromise = operation
      const result = await operation
      installerLaunched = result?.ok === true && result?.status === 'installing'
      return result
    } finally {
      if (!installerLaunched) {
        runtime.desktopUpdateInProgress = false
        runtime.switchingWorkspace = false
      }
      desktopUpdateInstallPromise = null
    }
  }
  // Expose the desktop update contract on the runtime so application-level
  // update IPC (and the login/chooser shell) can delegate to the same verified
  // local path instead of reporting a suspended workspace.
  runtime.desktopUpdateStatus = desktopUpdateStatus
  runtime.desktopUpdateCanShowOffer = desktopUpdateCanShowOffer
  runtime.desktopUpdateCheck = async (automatic = false, reconnected = false) => {
    const denied = { success: false, code: 'UPDATE_POLICY_DENIED', updateAvailable: false, error: 'An authorized local manager must review updates.' }
    if (!desktopUpdateActive()) return denied
    if (!desktopRelease) return { success: false, code: 'UPDATE_PRODUCT_MISMATCH', error: 'No local release channel is configured.' }
    const manager = await desktopUpdateCanShowOffer()
    if (!automatic && !manager) return denied
    if (manager) {
      const state = await desktopUpdateStatus()
      if (state.availability === 'ready') return await desktopUpdateCanShowOffer()
        ? { success: true, local: true, updateAvailable: true, latestVersion: state.version, state } : denied
    }
    const result = await desktopRelease.check({ automatic, reconnected, includeCached: manager })
    // Clear any previous offer on sign-out or role change, and never expose
    // signed metadata to an unprivileged renderer.
    return manager && await desktopUpdateCanShowOffer() ? result : denied
  }
  runtime.desktopUpdateDownload = async () => {
    if (!desktopRelease) return { success: false, code: 'UPDATE_PRODUCT_MISMATCH', error: 'No local release channel is configured.' }
    if (!await desktopUpdateCanShowOffer()) return { success: false, code: 'UPDATE_POLICY_DENIED', error: 'An authorized local manager must download updates.' }
    if (desktopStageBusy) return { success: false, code: 'UPDATE_ALREADY_IN_PROGRESS', error: 'A desktop update is already being staged.' }
    desktopStageBusy = true
    try {
      const state = await desktopUpdateStatus()
      if (state.availability === 'ready') return { success: true, local: true, alreadyStaged: true, state }
      return await desktopRelease.download()
    } finally { desktopStageBusy = false }
  }
  runtime.desktopUpdateSelectPackage = desktopUpdateSelectPackage
  runtime.desktopUpdateInstall = desktopUpdateInstall
  ipcMain.handle('barLocal:desktopUpdateStatus', () => desktopUpdateStatus())
  ipcMain.handle('barLocal:desktopUpdateSelectPackage', () => desktopUpdateSelectPackage())
  ipcMain.handle('barLocal:desktopUpdateInstall', (_event, request) => desktopUpdateInstall(request))
  ipcMain.handle('barLocal:adminCloudSyncStatus', () => runtime.adminCloudSyncStatus())
  // Renderer access is deliberately config-only. Authenticated recovery
  // requests below obtain the account JWT from main-process safeStorage.
  ipcMain.handle('barLocal:adminCloudRecoveryStatus', () => runtime.adminCloudRecoveryStatus(null))
  ipcMain.handle('barLocal:adminCloudRecoveryStatusSavedSession', async () => {
    const session = await requirePublicRecoverySession()
    return runtime.adminCloudRecoveryStatus(session.access_token)
  })
  ipcMain.handle('barLocal:adminCloudRecoveryRevokeSavedSession', async () => runtime.adminCloudRecoveryRevokeSession())
  ipcMain.handle('barLocal:cloudRecoveryCheckpointSessionStatus', () => runtime.adminCloudRecoveryCheckpointSessionStatus())
  ipcMain.handle('barLocal:cloudRecoveryEnableCheckpointSession', () => runtime.adminCloudRecoveryEnableCheckpointSession())
  ipcMain.handle('barLocal:cloudRecoveryDisableCheckpointSession', () => runtime.adminCloudRecoveryDisableCheckpointSession())
  ipcMain.handle('barLocal:cloudRecoveryLoadEscrowedKey', () => runtime.adminLoadEscrowedRecoveryKey())
  ipcMain.handle('barLocal:licenseStatus', () => runtime.adminLicenseStatus())
  ipcMain.handle('barLocal:forcePromoteStandby', (_event, request) => runtime.adminForcePromoteStandby(request))
  ipcMain.handle('barLocal:refreshEntitlement', () => runtime.adminRefreshEntitlement())
  ipcMain.handle('barLocal:licenceEnrollmentStatus', () => runtime.adminLicenceEnrollmentStatus())
  ipcMain.handle('barLocal:enrollLicence', (_event, input) => runtime.adminEnrollLicence(input))
  ipcMain.handle('barLocal:getEntitlementDeliveryStatus', () => runtime.entitlementDeliveryStatus())
  ipcMain.handle('barLocal:entitlementChangedPing', () => { runtime.broadcastEntitlementChanged({ source: 'signed_import' }); return { ok: true } })
  ipcMain.handle('barLocal:failoverStatus', () => runtime.adminFailoverStatus())
  ipcMain.handle('barLocal:adminCloudRecoveryLinkSavedSession', async () => {
    const session = await requirePublicRecoverySession()
    const linked = await runtime.adminCloudRecoveryLink(session.access_token)
    const ownerLink = linked?.owner_link && typeof linked.owner_link === 'object' && !Array.isArray(linked.owner_link)
      ? linked.owner_link : null
    if (linked?.ok !== true || !ownerLink || ownerLink.status !== 'verified'
      || ownerLink.auth_user_id !== session.user_id || ownerLink.auth_email_verified !== true) {
      throw new BarLocalAdapterError('CLOUD_RECOVERY_OWNER_INVALID', 'The local service did not return a verified owner link for this signed-in recovery account. Its credentials were not saved for automatic backup.')
    }
    const protectedSession = await runtime.adminCloudRecoveryEnrollSession(
      session.access_token, session.refresh_token, ownerLink, session.email
    )
    return { ...linked, service_session: protectedSession?.service_session ?? null }
  })
  ipcMain.handle('barLocal:adminCloudRecoveryUploadSavedSession', async (_event, requestId) => {
    const session = await requirePublicRecoverySession()
    return runtime.adminCloudRecoveryUpload(session.access_token, requestId)
  })
  ipcMain.handle('barLocal:adminCloudSyncConfig', (_event, request) => runtime.adminCloudSyncConfig(request))
  ipcMain.handle('barLocal:adminCloudSyncClaimOwnerLink', (_event, request) => runtime.adminCloudSyncClaimOwnerLink(request))
  ipcMain.handle('barLocal:adminCloudSyncRun', (_event, request) => runtime.adminCloudSyncRun(request))
  ipcMain.handle('barLocal:refreshReadiness', () => runtime.refreshReadiness())
  ipcMain.handle('barLocal:databaseRecoveryStatus', () => runtime.databaseRecoveryStatus())
  ipcMain.handle('barLocal:getCatalogueSnapshot', (_event, options) => runtime.catalogue(options))
  // ---------------------------------------------------------------------------
  // Operator-visible close recovery.
  //
  // A normal desktop quit is deliberately distinct from a Windows service stop.
  // The service records its own `service_shutdown` cutoff in its close(); the
  // desktop quit path below asks the local service to durably record one
  // `desktop_quit` cutoff for this exact Bar authority, commit sequence and WAL
  // flush position, then waits a single bounded deadline for the receiver to
  // acknowledge that exact cutoff. Because the cutoff lives in the service
  // queue, this close remains resumable after the app exits, and an older
  // pending upload can be resumed without losing the newer close. It reuses the
  // existing unresolved-operation quit fence, never claims protection without
  // an acknowledgement, and never blocks a safe close.
  // ---------------------------------------------------------------------------
  const DESKTOP_QUIT_RECOVERY_DEADLINE_MS = 15_000
  // Last successful "what is still missing" read, so a timed-out close can
  // still tell the operator something actionable instead of waiting again.
  let cachedRecoveryMissingPrimitives = /** @type {string[]} */ ([])
  /** @returns {{businessId:string,authorityId:string,epoch:number,commitSequence:number|null}|null} */
  const desktopQuitRecoveryScope = () => {
    const status = /** @type {{authority_mode?:unknown,adapter?:unknown,readiness?:unknown}} */ (runtime.status())
    if (status?.authority_mode !== AUTHORITY_MODES.BAR_LOCAL) return null
    const adapter = /** @type {Record<string, unknown>} */ (status.adapter && typeof status.adapter === 'object' ? status.adapter : {})
    const authority = /** @type {Record<string, unknown>} */ (adapter.authority && typeof adapter.authority === 'object' ? adapter.authority : {})
    const readiness = /** @type {Record<string, unknown>} */ (status.readiness && typeof status.readiness === 'object' ? status.readiness : {})
    const businessId = authority.business_id ?? authority.lodge_id
    const authorityId = authority.authority_id
    const epoch = Number(authority.authority_epoch)
    if (typeof businessId !== 'string' || !businessId || typeof authorityId !== 'string' || !authorityId
      || !Number.isSafeInteger(epoch) || epoch < 1) return null
    const commitSequence = Number.isSafeInteger(readiness.commit_sequence) ? Number(readiness.commit_sequence) : null
    return { businessId, authorityId, epoch, commitSequence }
  }
  /**
   * Race one piece of close work against the single close deadline.
   * @param {Promise<unknown>} work @param {number} deadlineAt
   * @returns {Promise<{ok:boolean,value?:any,error?:any,timeout?:boolean}>}
   */
  const withinDesktopQuitDeadline = async (work, deadlineAt) => {
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) return { ok: false, timeout: true }
    let timer
    const raced = /** @type {{ok:boolean,value?:any,error?:any,timeout?:boolean}} */ (await Promise.race([
      work.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, timeout: true }), remaining) })
    ]))
    if (timer) clearTimeout(timer)
    return raced
  }
  /** @returns {Promise<string[]>} */
  const readCloudRecoveryMissingPrimitives = async () => {
    try {
      const status = /** @type {{recovery_auth?:unknown}|null|undefined} */ (await runtime.adminCloudRecoveryStatus(null))
      const recoveryAuth = /** @type {Record<string, unknown>} */ (status?.recovery_auth && typeof status.recovery_auth === 'object' ? status.recovery_auth : {})
      const automatic = /** @type {Record<string, unknown>} */ (recoveryAuth.automatic_upload_status && typeof recoveryAuth.automatic_upload_status === 'object' ? recoveryAuth.automatic_upload_status : {})
      const missing = Array.isArray(automatic.missing_primitives) ? automatic.missing_primitives.filter((item) => typeof item === 'string') : []
      const reason = typeof recoveryAuth.upload_reason === 'string' && recoveryAuth.upload_reason ? [recoveryAuth.upload_reason] : []
      const merged = /** @type {string[]} */ ([...missing, ...reason].slice(0, 12))
      cachedRecoveryMissingPrimitives = merged
      return merged
    } catch { return cachedRecoveryMissingPrimitives }
  }
  /** Diagnostics are part of the same bounded wait; a timeout falls back to the cache. @param {number} deadlineAt */
  const readCloudRecoveryDiagnosticsWithin = async (deadlineAt) => {
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) return cachedRecoveryMissingPrimitives
    let timer
    const raced = await Promise.race([
      readCloudRecoveryMissingPrimitives().then((value) => ({ ok: /** @type {true} */ (true), value }), () => ({ ok: /** @type {false} */ (false) })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: /** @type {false} */ (false) }), remaining) })
    ])
    if (timer) clearTimeout(timer)
    return raced.ok ? raced.value : cachedRecoveryMissingPrimitives
  }
  /**
   * @param {{deadlineMs:number}} options
   * @returns {Promise<{status:'verified'|'pending'|'timeout'|'unavailable'|'not_applicable',recoverableAt?:string|null,coveredCommitSequence?:number|null,message?:string,missing?:string[],requestId?:string|null,boundCommitSequence?:number|null,cutoffId?:string|null}>}
   */
  const runDesktopQuitRecovery = async ({ deadlineMs }) => {
    if (runtime.mode !== AUTHORITY_MODES.BAR_LOCAL || runtime.training) return { status: 'not_applicable' }
    const scope = desktopQuitRecoveryScope()
    if (!scope) return { status: 'unavailable', message: 'The active local Bar authority scope could not be verified, so no recovery cutoff was recorded.', missing: [] }
    // One deadline for the whole wait: saving the cutoff, the upload, the
    // acknowledgement, and the diagnostics.
    const deadlineAt = Date.now() + Math.max(1, deadlineMs)
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    const lsnAtLeast = (/** @type {unknown} */ value, /** @type {unknown} */ minimum) => {
      const parsed = parsePostgresLsn(value)
      const floor = parsePostgresLsn(minimum)
      return parsed !== null && floor !== null && parsed >= floor
    }
    // The local service owns durability for this close. Save the exact cutoff
    // (business/authority/epoch, commit sequence and WAL flush position) before
    // attempting any upload, so the request survives this app closing, a
    // timeout, or the operator resuming an older upload first.
    const enqueued = await withinDesktopQuitDeadline(runtime.adminCloudRecoveryEnqueueDesktopQuit(), deadlineAt)
    if (!enqueued.ok) {
      return { status: 'unavailable',
        message: enqueued.timeout
          ? 'The recovery request could not be saved before the close window ended. This is not a failure of the saved work; retry the close so the request can be saved.'
          : 'The recovery request could not be saved, so this close is not queued for recovery. ' + (/** @type {{message?:string}} */ (enqueued.error)?.message ?? 'The local recovery service refused it.'),
        missing: await readCloudRecoveryDiagnosticsWithin(deadlineAt) }
    }
    const rawCutoff = /** @type {Record<string, unknown>} */ (enqueued.value?.cutoff && typeof enqueued.value.cutoff === 'object' ? enqueued.value.cutoff : {})
    const cutoffId = typeof rawCutoff.trigger_id === 'string' && uuid.test(rawCutoff.trigger_id) ? rawCutoff.trigger_id : null
    const requestId = typeof rawCutoff.request_id === 'string' && uuid.test(rawCutoff.request_id) ? rawCutoff.request_id : null
    const boundCommitSequence = Number.isSafeInteger(rawCutoff.commit_sequence) && Number(rawCutoff.commit_sequence) >= 0
      ? Number(rawCutoff.commit_sequence) : null
    const boundWalFlushLsn = typeof rawCutoff.wal_flush_lsn === 'string' && parsePostgresLsn(rawCutoff.wal_flush_lsn) !== null
      ? rawCutoff.wal_flush_lsn : null
    if (!cutoffId || !requestId || boundCommitSequence === null || !boundWalFlushLsn
      || rawCutoff.authority_id !== scope.authorityId || Number(rawCutoff.authority_epoch) !== scope.epoch) {
      return { status: 'unavailable', requestId, cutoffId,
        message: 'The local service returned an incomplete close cutoff record, so exact recovery coverage cannot be claimed. Retry the close to save it again.',
        missing: await readCloudRecoveryDiagnosticsWithin(deadlineAt) }
    }
    const sessionResult = await withinDesktopQuitDeadline(requirePublicRecoverySession(), deadlineAt)
    if (!sessionResult.ok) {
      return { status: 'pending', requestId, cutoffId, boundCommitSequence,
        message: sessionResult.timeout
          ? 'Recovery pending. This close is saved durably and will be uploaded in the background.'
          : 'Recovery pending. This close is saved durably and will be uploaded when the Bar’s recovery account is signed in.',
        missing: await readCloudRecoveryDiagnosticsWithin(deadlineAt) }
    }
    const session = /** @type {Awaited<ReturnType<typeof requirePublicRecoverySession>>} */ (sessionResult.value)
    const uploaded = await withinDesktopQuitDeadline(
      runtime.adminCloudRecoveryUpload(session.access_token, null, cutoffId), deadlineAt)
    if (!uploaded.ok) {
      if (uploaded.timeout) {
        return { status: 'timeout', requestId, cutoffId, boundCommitSequence,
          message: 'Recovery pending. The close cutoff is saved durably; upload and verification continue in the background.',
          missing: cachedRecoveryMissingPrimitives }
      }
      return { status: 'pending', requestId, cutoffId, boundCommitSequence,
        message: 'Recovery pending. ' + (/** @type {{message?:string}} */ (uploaded.error)?.message ?? 'The upload has not been acknowledged yet.'),
        missing: await readCloudRecoveryDiagnosticsWithin(deadlineAt) }
    }
    const saved = /** @type {Record<string, unknown>} */ (uploaded.value?.cutoff && typeof uploaded.value.cutoff === 'object' ? uploaded.value.cutoff : rawCutoff)
    const acknowledgement = /** @type {Record<string, unknown>} */ (uploaded.value?.acknowledgement && typeof uploaded.value.acknowledgement === 'object' ? uploaded.value.acknowledgement : {})
    const savedSequence = Number.isSafeInteger(saved.covered_commit_sequence) && Number(saved.covered_commit_sequence) >= 0
      ? Number(saved.covered_commit_sequence) : null
    const coveredAt = typeof saved.recoverable_at === 'string' && Number.isFinite(Date.parse(saved.recoverable_at)) ? saved.recoverable_at : null
    const exactCutoff = saved.trigger_id === cutoffId && saved.request_id === requestId
    const coversSequence = savedSequence !== null && savedSequence >= boundCommitSequence
    const coversWal = lsnAtLeast(saved.covered_wal_flush_lsn, boundWalFlushLsn)
    const acknowledged = saved.state === 'acknowledged'
    const acknowledgementExact = acknowledgement.status === undefined || (
      acknowledgement.status === 'acknowledged'
      && acknowledgement.cutoff_id === cutoffId
      && Number(acknowledgement.covered_commit_sequence) >= boundCommitSequence
      && lsnAtLeast(acknowledgement.covered_wal_flush_lsn, boundWalFlushLsn)
      && acknowledgement.coverage_verified === true && acknowledgement.chain_integrity_verified === true)
    if (exactCutoff && acknowledged && coversSequence && coversWal && coveredAt && acknowledgementExact) {
      return { status: 'verified', recoverableAt: coveredAt, coveredCommitSequence: savedSequence, requestId, cutoffId, boundCommitSequence }
    }
    // The cutoff is durable, but this close's exact proof is incomplete.
    return { status: 'pending', requestId, cutoffId, boundCommitSequence,
      message: !exactCutoff
        ? 'The saved recovery cutoff identity did not match this close. Keep the application open and retry so the exact close is saved again.'
        : acknowledged
          ? 'The receiver acknowledged a recovery point that does not prove coverage of this close’s commit sequence and WAL position.'
          : 'The close cutoff is saved durably, but the receiver has not acknowledged it yet.',
      missing: await readCloudRecoveryDiagnosticsWithin(deadlineAt) }
  }
  /** @param {Awaited<ReturnType<typeof runDesktopQuitRecovery>>} outcome */
  const showDesktopQuitRecoveryDialog = async (outcome) => {
    if (!dialog?.showMessageBox) return
    const verifiedTime = outcome.status === 'verified' && outcome.recoverableAt ? new Date(outcome.recoverableAt).toLocaleString() : null
    const technical = []
    if (outcome.message) technical.push(outcome.message)
    if (Array.isArray(outcome.missing) && outcome.missing.length) technical.push(`Still needed: ${outcome.missing.join('; ')}.`)
    if (outcome.requestId) technical.push(`Saved recovery request: ${outcome.requestId} (retries reuse this exact request).`)
    if (outcome.cutoffId) technical.push(`Saved close cutoff: ${outcome.cutoffId}.`)
    if (typeof outcome.boundCommitSequence === 'number' && outcome.boundCommitSequence > 0) technical.push(`This close is bound to local commit sequence ${outcome.boundCommitSequence}.`)
    if (outcome.status === 'verified' && typeof outcome.coveredCommitSequence === 'number') technical.push(`The acknowledged recovery point covers local commit sequence ${outcome.coveredCommitSequence}.`)
    if (outcome.status !== 'verified') technical.push('Exact commit-sequence and WAL coverage was not acknowledged for this close.')
    technical.push('Saved work stays on this computer until the offsite copy is acknowledged.')
    try {
      const answer = await dialog.showMessageBox({
        type: 'info',
        title: outcome.status === 'verified' ? 'Offsite backup confirmed' : 'Your work is saved',
        message: outcome.status === 'verified'
          ? `Offsite backup confirmed through ${verifiedTime}.`
          : 'Your work is saved. Offsite backup will continue later.',
        detail: outcome.status === 'verified'
          ? 'The encrypted recovery point for this Bar was acknowledged. You can close safely.'
          : 'Everything you entered is saved on this computer. The offsite copy did not finish before closing, so it will continue automatically next time the Bar is open and connected. You can close safely.',
        buttons: outcome.status === 'verified' ? ['Close'] : ['Close', 'Details for support'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      if (outcome.status !== 'verified' && answer.response === 1) {
        await dialog.showMessageBox({
          type: 'info',
          title: 'Details for support',
          message: 'Technical details',
          detail: technical.join('\n\n'),
          buttons: ['Close'],
          defaultId: 0,
          noLink: true
        })
      }
    } catch { /* an unavailable dialog must never block a safe close */ }
  }
  let desktopQuitRecoveryHandled = false
  const handleDesktopQuitRecovery = async () => {
    let outcome
    try {
      outcome = await runDesktopQuitRecovery({ deadlineMs: DESKTOP_QUIT_RECOVERY_DEADLINE_MS })
    } catch (error) {
      outcome = { status: /** @type {'unavailable'} */ ('unavailable'), message: error instanceof Error ? error.message : 'Desktop quit recovery failed.', missing: [] }
    }
    if (outcome.status === 'verified') {
      runtime.logger.info?.({ event: 'cloud_recovery.desktop_quit_verified', recoverable_at: outcome.recoverableAt ?? null, cutoff_id: outcome.cutoffId ?? null, bound_commit_sequence: outcome.boundCommitSequence ?? null, covered_commit_sequence: outcome.coveredCommitSequence ?? null, protection_claimed: true })
      await showDesktopQuitRecoveryDialog(outcome)
    } else if (outcome.status !== 'not_applicable') {
      runtime.logger.warn?.({ event: `cloud_recovery.desktop_quit_${outcome.status}`, request_id: outcome.requestId ?? null, cutoff_id: outcome.cutoffId ?? null, bound_commit_sequence: outcome.boundCommitSequence ?? null, message: outcome.message ?? null, protection_claimed: false })
      await showDesktopQuitRecoveryDialog(outcome)
    }
    runtime.close()
    app.quit()
  }
  // Do not silently abandon unresolved local operations on close. The first
  // quit attempt is blocked with an actionable recovery instruction. A second
  // deliberate quit is allowed so the operator is never permanently trapped,
  // and the durable journal remains on disk for the next recovery attempt.
  let quitFenceAcknowledged = false
  /** @param {import('electron').Event} event */
  const onBeforeQuit = (event) => {
    try {
      runtime.assertSafeToQuit()
    } catch (error) {
      if (!quitFenceAcknowledged) {
        quitFenceAcknowledged = true
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        runtime.logger.error?.(
          '[BarLocal] Quit blocked by unresolved local operations. Recover or retry the saved operation with its original operation ID before closing this till. Quit again only to leave with unresolved operations; the durable journal will remain for recovery.',
          error
        )
        return
      }
      runtime.logger.warn?.(
        '[BarLocal] Quitting with unresolved local operations. The durable journal remains on disk and must be recovered before further trading.',
        error
      )
    }
    // A normal desktop quit is distinct from a Windows service stop (the service
    // records its own `service_shutdown` cutoff in close()). Update and
    // workspace-switch quits skip the recovery window and close immediately.
    if (!desktopQuitRecoveryHandled
      && runtime.mode === AUTHORITY_MODES.BAR_LOCAL
      && !runtime.training
      && !runtime.switchingWorkspace
      && !runtime.desktopUpdateInProgress) {
      desktopQuitRecoveryHandled = true
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      void handleDesktopQuitRecovery()
      return
    }
    runtime.close()
  }
  if (typeof app.on === 'function') app.on('before-quit', onBeforeQuit)
  else app.once('before-quit', onBeforeQuit)
  return runtime
}
