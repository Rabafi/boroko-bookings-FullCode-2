import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, scryptSync, sign as signBytes } from 'crypto';
import path from 'path';
import { IntentJournal, isUuid, operationPayloadHash, recoverIntentJournal } from './intents.js';
import { completeLegacyBarPairing, createLegacyBarLocalTransport, LegacyBarLocalClient } from './client.js';
import { verifyBarReplacement } from '../../../../src/shared/barLocalReplacement.js';
import { journalProtection } from '../../../../src/shared/barLocalJournalProtection.js';

/**
 * Keep Legacy cloud IPC unreachable after this device commits to local Bar.
 * The renderer must still go through the fixed `pos:bar-local:*` bridge.
 * @param {Pick<import('electron').IpcMain, 'handle'>} ipcMain
 * @param {{ status: () => { authority_mode?: string, restart_required?: boolean, workspace_choice_required?: boolean, provisioning?: boolean } }} runtime
 */
export function installLegacyBarLocalIpcFence(ipcMain, runtime) {
  const registerHandler = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => registerHandler(channel, async (event, ...args) => {
    const status = runtime.status();
    const isLocal = String(channel).startsWith('pos:bar-local:');
    if (status.restart_required && isLocal && channel !== 'pos:bar-local:get-status') {
      throw Object.assign(new Error('Restart this till before signing in or trading. Do not repeat pairing.'), { code: 'LOCAL_RESTART_REQUIRED' });
    }
    if ((status.authority_mode === 'bar_local' || status.workspace_choice_required || status.provisioning) && !isLocal) {
      const error = Object.assign(new Error('This Legacy till is committed to its local Bar authority. This cloud-backed action is blocked until its local workflow is connected.'), { code: 'LOCAL_WORKSPACE_NOT_ROUTED' });
      throw error;
    }
    return listener(event, ...args);
  });
}

export const PROFILE_FILE = 'authority.bin';
const CREDENTIAL_FILE = 'device-credential.bin';
export const PROVISIONING_FILE = 'provisioning.bin';
const JOURNAL_FILE = 'intents.jsonl';
const RECOVERY_EXPORT_HOLD_FILE = 'recovery-export-hold.bin';
const RECOVERY_CHECKPOINT_FILE = 'recovery-checkpoint.bin';
const RECOVERY_CHECKPOINT_RETRY_MS = 2 * 60 * 1000;
const OWNER_RECOVERY_INFO = Buffer.from('bar-local-recovery-owner-ed25519-v1', 'utf8');
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

/** @typedef {Error & {code?: string, cause?: unknown, status?: number}} LegacyRuntimeCodedError */
/** @typedef {Record<string, unknown> & {device_id: string, device_token: string, journal_private_key?: unknown, journal_public_key?: unknown, journal_key_fingerprint?: unknown}} LegacyDeviceCredentialExpectedView */
/** @typedef {Record<string, unknown> & {baseUrl?: string, base_url?: string, certificateFingerprint?: string | null, certificate_fingerprint?: string | null, pairingCode?: string, pairing_code?: string, deviceName?: string, device_name?: string}} LegacyPairDeviceRequestExpectedView */
/** @typedef {Parameters<typeof verifyBarReplacement>[2] & {base_url: string, certificate_fingerprint?: string | null}} LegacyReconnectRequestExpectedView */
/** @typedef {{candidate_id?: unknown, recovery_key_bundle?: unknown, recovery_key_passphrase?: unknown}} LegacyOwnerRecoveryRequestExpectedView */
/** @typedef {{checkpoint: {acknowledged_at: string}}} LegacyRecoveryCheckpointAckExpectedView */
/** @typedef {{version: number, scope: Record<string, unknown>, package_id: string, envelope: Record<string, unknown>, body_json: string, acknowledged_at: string | null}} LegacyRecoveryCheckpointStateExpectedView */
/** @typedef {Record<string, unknown>} LegacyRecoveryCheckpointFrameExpectedView */
/** @typedef {{first: number, last: number, row_count: number, log_sha256: string}} LegacyRecoveryCheckpointSequenceExpectedView */
/** @typedef {{public_key_b64: string, fingerprint: string}} LegacyRecoveryCheckpointRecipientVerifiedView */
/** @typedef {Record<string, unknown> & {authority_id?: unknown, authority_epoch?: unknown, business_id?: unknown, outlet_id?: unknown, device_id?: unknown, command?: unknown, payload_hash?: unknown}} LegacyJournalDetailsExpectedView */
/** @typedef {Record<string, unknown> & {version: number, candidate_id: string, business_id: string, authority_id: string, authority_epoch: number, device_id: string, outlet_id: string, package_id: string, journal_last_sequence: number, journal_row_count: number, journal_sha256: string, bundle_sha256: string, issued_at: string, signature?: string}} LegacyOwnerAuthorizationExpectedView */

/**
 * Read fields from existing Error-like values. The values stay unknown and
 * this helper does not validate a remote error envelope or change fallbacks.
 * @param {unknown} error
 * @param {'code' | 'message' | 'status'} field
 * @returns {unknown}
 */
function runtimeErrorField(error, field) {
  return /** @type {Record<string, unknown> | null | undefined} */ (error)?.[field];
}

function newDeviceJournalIdentity() {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    fingerprint: createHash('sha256').update(pair.publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
  };
}

/** @param {unknown} value @returns {string} */
function stableJournalJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJournalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJournalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** @param {string} filePath @param {string|NodeJS.ArrayBufferView} value */
function writeAtomic(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  let fd;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, value);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, filePath);
    if (process.platform !== 'win32') {
      const directory = openSync(path.dirname(filePath), 'r');
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch {}
    throw error;
  }
}

/** @param {unknown} bundle @param {unknown} passphrase @param {unknown} candidateId */
function unlockOwnerRecoverySigningKey(bundle, passphrase, candidateId) {
  const bundleRecord = bundle && typeof bundle === 'object' && !Array.isArray(bundle)
    ? /** @type {Record<string, unknown>} */ (bundle)
    : null;
  if (!bundleRecord
    || Object.keys(bundleRecord).sort().join(',') !== 'algorithm,ciphertext,nonce,salt,tag,version'
    || bundleRecord.version !== 1 || bundleRecord.algorithm !== 'scrypt-aes-256-gcm'
    || typeof bundleRecord.salt !== 'string' || !/^[a-f0-9]{32}$/i.test(bundleRecord.salt)
    || typeof bundleRecord.nonce !== 'string' || !/^[a-f0-9]{24}$/i.test(bundleRecord.nonce)
    || typeof bundleRecord.tag !== 'string' || !/^[a-f0-9]{32}$/i.test(bundleRecord.tag)
    || typeof bundleRecord.ciphertext !== 'string' || bundleRecord.ciphertext.length > 8192
    || typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 1024
    || !isUuid(candidateId)) {
    throw Object.assign(new Error('Choose the valid owner recovery-key file, enter its passphrase, and enter the exact replacement candidate ID.'), { code: 'RECOVERY_OWNER_KEY_INVALID' });
  }
  let wrappingKey = null;
  let backupKey = null;
  let seed = null;
  try {
    wrappingKey = scryptSync(passphrase, Buffer.from(bundleRecord.salt, 'hex'), 32);
    const decipher = createDecipheriv('aes-256-gcm', wrappingKey, Buffer.from(bundle.nonce, 'hex'));
    decipher.setAuthTag(Buffer.from(bundleRecord.tag, 'hex'));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(bundleRecord.ciphertext, 'base64')), decipher.final()]);
    let decoded;
    try { decoded = JSON.parse(plaintext.toString('utf8')); }
    finally { plaintext.fill(0); }
    if (!decoded || decoded.version !== 2 || typeof decoded.backup_key !== 'string'
      || !/^[a-f0-9]{64}$/i.test(decoded.backup_key)
      || !['raw', 'scrypt'].includes(decoded.backup_key_kdf)
      || typeof decoded.wal_key !== 'string' || !/^[a-f0-9]{64}$/i.test(decoded.wal_key)) {
      throw new Error('Recovery key contents are not valid for a local Bar backup.');
    }
    backupKey = Buffer.from(decoded.backup_key, 'hex');
    seed = Buffer.from(hkdfSync('sha256', backupKey, Buffer.from(candidateId, 'utf8'), OWNER_RECOVERY_INFO, 32));
    const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, seed]), format: 'der', type: 'pkcs8' });
    const publicKey = createPublicKey(privateKey);
    return {
      privateKey,
      publicKey,
      fingerprint: createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    };
  } catch {
    throw Object.assign(new Error('The owner recovery-key file or passphrase could not be verified. No key material was saved.'), { code: 'RECOVERY_OWNER_KEY_INVALID' });
  } finally {
    wrappingKey?.fill(0);
    backupKey?.fill(0);
    seed?.fill(0);
  }
}

/** @typedef {Record<string, unknown> & {authority_mode: 'bar_local', authority_id: string, authority_epoch: number, business_id: string, outlet_id: string, device_id: string, base_url: string}} LegacyAuthorityProfile */
/** @param {unknown} value @returns {LegacyAuthorityProfile} */
function validateProfile(value) {
  const profile = value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null;
  if (!profile
    || profile.authority_mode !== 'bar_local'
    || !isUuid(profile.authority_id) || !Number.isSafeInteger(profile.authority_epoch) || /** @type {number} */ (profile.authority_epoch) < 1
    || !isUuid(profile.business_id) || !isUuid(profile.outlet_id) || !isUuid(profile.device_id)
    || typeof profile.base_url !== 'string') {
    const error = Object.assign(new Error('The saved Legacy Bar authority profile is invalid. Repair or re-pair this till.'), { code: 'AUTHORITY_CONFIG_INVALID' });
    throw error;
  }
  // The profile fields above are the existing validation boundary. Preserve
  // other persisted fields while exposing only the checked required fields.
  return /** @type {LegacyAuthorityProfile} */ (Object.freeze({ ...profile }));
}

export class LegacyBarLocalRuntime {
  /** @param {{ userDataPath: string, safeStorage: import('electron').SafeStorage }} options */
  constructor(options) {
    this.userDataPath = options.userDataPath;
    this.safeStorage = options.safeStorage;
    this.root = path.join(options.userDataPath, 'bar-local');
    this.profilePath = path.join(this.root, PROFILE_FILE);
    this.credentialPath = path.join(this.root, CREDENTIAL_FILE);
    this.provisioningPath = path.join(this.root, PROVISIONING_FILE);
    this.journalPath = path.join(this.root, JOURNAL_FILE);
    this.recoveryExportHoldPath = path.join(this.root, RECOVERY_EXPORT_HOLD_FILE);
    this.recoveryCheckpointPath = path.join(this.root, RECOVERY_CHECKPOINT_FILE);
    this.profile = null;
    this.journal = null;
    this.client = null;
    this.session = null;
    this.recoveryExportHold = null;
    this.recoveryExportHoldCorrupt = false;
    this.recoveryExportInProgress = false;
    this.inFlightMutationCount = 0;
    /** @type {Array<() => void>} */
    this.mutationDrainWaiters = [];
    this.recoveryCheckpointState = null;
    this.recoveryCheckpointError = null;
    this.recoveryCheckpointTimer = null;
    this.recoveryCheckpointRun = null;
    this.recoveryCheckpointDirty = false;
    this.profileError = null;
    this.journalError = null;
    this.provisioning = false;
    this.readiness = null;
    this.restartRequired = false;
    this.#load();
    try { this.recoveryCheckpointState = this.#readRecoveryCheckpointState(); }
    catch (error) { this.recoveryCheckpointError = error; }
    this.cloudStartupDeferred = !this.profile && !this.profileError && !this.#hasCloudChoice();
  }

  #hasCloudChoice() {
    try {
      const choice = JSON.parse(readFileSync(path.join(this.root, 'workspace-choice.json'), 'utf8'));
      return choice?.version === 1 && choice.workspace === 'cloud';
    } catch { return false; }
  }

  hasSavedCloudBusiness() {
    // A saved endpoint or any cached business/queue data requires transition
    // review. Missing files are fresh; unreadable state is never assumed empty.
    try {
      if (existsSync(path.join(this.userDataPath, 'pos-config.json'))) return true;
      const cache = path.join(this.userDataPath, 'pos-cache');
      return existsSync(cache) && readdirSync(cache).length > 0;
    } catch { return true; }
  }

  selectCloudWorkspace() {
    if (this.profile || this.profileError || this.provisioning || this.restartRequired) {
      throw Object.assign(new Error('A paired or recovering local Bar cannot switch to cloud.'), { code: 'WRONG_AUTHORITY' });
    }
    writeAtomic(path.join(this.root, 'workspace-choice.json'), JSON.stringify({ version: 1, workspace: 'cloud' }));
    return { restart_required: this.cloudStartupDeferred };
  }

  /** @param {string} filePath */
  #decrypt(filePath) {
    const encrypted = readFileSync(filePath);
    if (!this.safeStorage.isEncryptionAvailable()) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('Windows secure storage is unavailable; local Bar credentials and profile cannot be opened.');
      error.code = 'SECURE_STORAGE_UNAVAILABLE';
      throw error;
    }
    return this.safeStorage.decryptString(encrypted);
  }

  #readProfile() {
    try {
      return validateProfile(JSON.parse(this.#decrypt(this.profilePath)));
    } catch (error) {
      if (error && runtimeErrorField(error, 'code') === 'ENOENT') {
        if (existsSync(this.credentialPath)) {
          /** @type {LegacyRuntimeCodedError} */
          const recovery = new Error('A paired device credential exists without its committed authority profile. Repair or revoke this pairing before continuing.');
          recovery.code = 'PAIRING_RECOVERY_REQUIRED';
          throw recovery;
        }
        const previousPath = path.join(this.root, 'authority.json');
        try {
          const old = JSON.parse(readFileSync(previousPath, 'utf8'));
          if (old && old.authority_mode === 'bar_local') {
            /** @type {LegacyRuntimeCodedError} */
            const upgrade = new Error('A previous plaintext Bar authority profile requires secure migration. Cloud fallback is disabled for local Bar work.');
            upgrade.code = 'AUTHORITY_PROFILE_UPGRADE_REQUIRED';
            throw upgrade;
          }
          return null;
        } catch (previousError) {
          if (previousError && runtimeErrorField(previousError, 'code') === 'ENOENT') return null;
          if (previousError && runtimeErrorField(previousError, 'code') === 'AUTHORITY_PROFILE_UPGRADE_REQUIRED') throw previousError;
          /** @type {LegacyRuntimeCodedError} */
          const invalid = new Error('A previous Bar authority profile cannot be read safely. Repair is required.');
          invalid.code = 'AUTHORITY_CONFIG_INVALID';
          throw invalid;
        }
      }
      if (error && runtimeErrorField(error, 'code')) throw error;
      /** @type {LegacyRuntimeCodedError} */
      const invalid = new Error('The protected Legacy Bar authority profile is invalid. Repair is required before local trading.');
      invalid.code = 'AUTHORITY_CONFIG_INVALID';
      Object.assign(invalid, { cause: error });
      throw invalid;
    }
  }

  /** @returns {LegacyDeviceCredentialExpectedView} */
  #readCredential() {
    const parsed = JSON.parse(this.#decrypt(this.credentialPath));
    if (!parsed || typeof parsed.device_id !== 'string' || typeof parsed.device_token !== 'string'
      || !isUuid(parsed.device_id) || parsed.device_token.length < 20) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('The protected Legacy Bar device credential is malformed.');
      error.code = 'DEVICE_CREDENTIAL_UNAVAILABLE';
      throw error;
    }
    return /** @type {LegacyDeviceCredentialExpectedView} */ (parsed);
  }

  /** @param {string} filePath @param {string} plaintext */
  #writeProtected(filePath, plaintext) {
    if (!this.safeStorage.isEncryptionAvailable()) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('Windows secure storage is unavailable; device credentials were not saved.');
      error.code = 'SECURE_STORAGE_UNAVAILABLE';
      throw error;
    }
    writeAtomic(filePath, this.safeStorage.encryptString(plaintext));
  }

  #readProvisioning() {
    try {
      const value = JSON.parse(this.#decrypt(this.provisioningPath));
      if (!value || value.kind !== 'pairing' || !value.request || typeof value.request !== 'object') {
        /** @type {LegacyRuntimeCodedError} */
        const error = new Error('The protected pairing recovery record is invalid. Preserve this till for recovery.');
        error.code = 'PROVISIONING_STATE_CORRUPT';
        throw error;
      }
      return value;
    } catch (error) {
      if (error && runtimeErrorField(error, 'code') === 'ENOENT') return null;
      throw error;
    }
  }

  #readRecoveryExportHold() {
    try {
      const value = JSON.parse(this.#decrypt(this.recoveryExportHoldPath));
      if (!value || value.version !== 1 || value.state !== 'export_frozen'
        || !isUuid(value.candidate_id) || !isUuid(value.package_id)
        || !value.scope || typeof value.scope !== 'object' || Array.isArray(value.scope)
        || !isUuid(value.scope.authority_id) || !Number.isSafeInteger(value.scope.authority_epoch)
        || !isUuid(value.scope.business_id) || !isUuid(value.scope.outlet_id) || !isUuid(value.scope.device_id)
        || !Number.isSafeInteger(value.journal_last_sequence) || value.journal_last_sequence < 0
        || !Number.isSafeInteger(value.journal_row_count) || value.journal_row_count < 0
        || !/^[a-f0-9]{64}$/.test(value.journal_sha256) || !/^[a-f0-9]{64}$/.test(value.bundle_sha256)
        || typeof value.created_at !== 'string' || !Number.isFinite(Date.parse(value.created_at))
        || value.released_to_authority_epoch !== null && (!Number.isSafeInteger(value.released_to_authority_epoch)
          || value.released_to_authority_epoch <= value.scope.authority_epoch)) {
        throw Object.assign(new Error('The protected recovery-export hold is malformed. Preserve this till and its journal; local writes remain blocked.'), { code: 'RECOVERY_EXPORT_HOLD_CORRUPT' });
      }
      return value;
    } catch (error) {
      if (error && runtimeErrorField(error, 'code') === 'ENOENT') return null;
      throw error;
    }
  }

  #writeRecoveryExportHold(value) {
    this.recoveryExportHold = value;
    try { this.#writeProtected(this.recoveryExportHoldPath, JSON.stringify(value)); }
    catch (error) { this.recoveryExportHoldCorrupt = true; throw error; }
  }

  #holdBlocksWrites() {
    const hold = this.recoveryExportHold;
    if (!hold) return false;
    return !(this.profile && hold.released_to_authority_epoch === this.profile.authority_epoch
      && hold.scope.authority_id === this.profile.authority_id
      && hold.scope.business_id === this.profile.business_id && hold.scope.outlet_id === this.profile.outlet_id
      && hold.scope.device_id === this.profile.device_id && hold.scope.authority_epoch < this.profile.authority_epoch);
  }

  #assertWritesAllowed() {
    if (this.recoveryExportHoldCorrupt) {
      throw Object.assign(new Error('The protected offline recovery hold could not be confirmed. This till stays paused; preserve its journal and reconnect through verified replacement recovery.'), { code: 'RECOVERY_EXPORT_HOLD_UNAVAILABLE' });
    }
    if (this.#holdBlocksWrites()) {
      throw Object.assign(new Error('This till is safely paused after offline recovery export. Reconnect it to the verified replacement Bar before creating or retrying local operations.'), { code: 'RECOVERY_REJOIN_REQUIRED' });
    }
    if (this.recoveryExportInProgress) {
      throw Object.assign(new Error('A till recovery package is being secured. Wait for it to finish before starting another local operation.'), { code: 'RECOVERY_EXPORT_IN_PROGRESS' });
    }
  }

  /** @template T @param {() => Promise<T>} action @returns {Promise<T>} */
  async #withJournalMutation(action) {
    this.#assertWritesAllowed();
    this.inFlightMutationCount += 1;
    try { return await action(); }
    finally {
      this.inFlightMutationCount -= 1;
      if (this.inFlightMutationCount === 0) {
        for (const resolve of this.mutationDrainWaiters.splice(0)) resolve();
      }
    }
  }

  /** @returns {Promise<void>} */
  #drainInFlightMutations() {
    if (this.inFlightMutationCount === 0) return Promise.resolve();
    return new Promise((resolve) => this.mutationDrainWaiters.push(resolve));
  }

  #releaseTemporaryExportGate() {
    // A persisted or uncertain hold remains authoritative after any file-write
    // error. Only a pre-hold/online attempt may release its temporary gate.
    if (!this.recoveryExportHold && !this.recoveryExportHoldCorrupt) this.recoveryExportInProgress = false;
  }

  #clearRecoveryExportHold() {
    try {
      unlinkSync(this.recoveryExportHoldPath);
      if (process.platform !== 'win32') {
        const directory = openSync(path.dirname(this.recoveryExportHoldPath), 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    } catch (error) {
      if (!error || runtimeErrorField(error, 'code') !== 'ENOENT') throw error;
    }
    this.recoveryExportHold = null;
  }

  #clearProvisioning() {
    try { unlinkSync(this.provisioningPath); }
    catch (error) { if (!error || runtimeErrorField(error, 'code') !== 'ENOENT') throw error; }
  }

  #load() {
    try {
      this.profile = this.#readProfile();
      this.recoveryExportHold = this.#readRecoveryExportHold();
      this.recoveryExportHoldCorrupt = false;
      if (!this.profile && this.recoveryExportHold) {
        throw Object.assign(new Error('A protected offline recovery hold exists without its paired Bar profile. Preserve this till and its recovery files; cloud mode remains blocked.'), { code: 'RECOVERY_EXPORT_HOLD_PROFILE_MISSING' });
      }
      if (!this.profile) return;
      if (this.recoveryExportHold) {
        const holdScope = this.recoveryExportHold.scope;
        const sameIdentity = holdScope.authority_id === this.profile.authority_id
          && holdScope.business_id === this.profile.business_id && holdScope.outlet_id === this.profile.outlet_id
          && holdScope.device_id === this.profile.device_id;
        const stillSameEpoch = holdScope.authority_epoch === this.profile.authority_epoch;
        const safelyRejoined = this.recoveryExportHold.released_to_authority_epoch === this.profile.authority_epoch
          && holdScope.authority_epoch < this.profile.authority_epoch;
        const releasePending = Number.isSafeInteger(this.recoveryExportHold.released_to_authority_epoch)
          && this.recoveryExportHold.released_to_authority_epoch > this.profile.authority_epoch
          && holdScope.authority_epoch === this.profile.authority_epoch;
        if (!sameIdentity || (!stillSameEpoch && !safelyRejoined && !releasePending)) {
          throw Object.assign(new Error('The saved recovery-export hold does not match the paired Bar identity. Preserve the journal and use verified replacement recovery.'), { code: 'RECOVERY_EXPORT_HOLD_SCOPE_MISMATCH' });
        }
        if (safelyRejoined) {
          try { this.#clearRecoveryExportHold(); } catch { /* The protected released marker still proves the verified epoch transition. */ }
        }
      }
      const credential = this.#readCredential();
      if (credential.device_id !== this.profile.device_id) {
        /** @type {LegacyRuntimeCodedError} */
        const error = new Error('The saved device credential does not match the committed Legacy Bar profile.');
        error.code = 'DEVICE_CREDENTIAL_SCOPE_MISMATCH';
        throw error;
      }
      // A crash after profile/credential commit but before staging cleanup
      // leaves a harmless encrypted recovery file. Clear only when the
      // staged secret is exactly the credential already bound to this device.
      try {
        const pending = this.#readProvisioning();
        if (pending && pending.request.deviceToken === credential.device_token) this.#clearProvisioning();
      } catch (error) {
        // Keep unreadable or unrelated recovery evidence for an explicit
        // repair path; it must never replace the committed profile.
        this.provisioningRecoveryError = error;
      }
      try {
        this.journal = new IntentJournal({ filePath: this.journalPath, protection: journalProtection(this.safeStorage) });
      } catch (error) {
        this.journalError = error;
        throw error;
      }
      this.client = this.#createClient(credential.device_token);
    } catch (error) {
      this.profileError = error;
      this.client = null;
      this.journal = null;
    }
  }

  /** @param {string} deviceToken */
  #createClient(deviceToken) {
    return new LegacyBarLocalClient({
      scope: {
        authority_id: this.profile.authority_id,
        authority_epoch: this.profile.authority_epoch,
        business_id: this.profile.business_id,
        outlet_id: this.profile.outlet_id,
        device_id: this.profile.device_id,
        deviceToken
      },
      baseUrl: this.profile.base_url,
      certificateFingerprint: this.profile.certificate_fingerprint,
      // Both startup and pairing create the protected journal before binding a client.
      journal: /** @type {IntentJournal} */ (this.journal),
      onJournalChanged: () => this.#scheduleRecoveryCheckpoint()
    });
  }

  status() {
    const configured = this.profile !== null;
    let provisioningRecovery = null;
    try {
      const pending = this.#readProvisioning();
      if (pending) provisioningRecovery = { pending: true, kind: pending.kind, recoverable: true };
    } catch (error) {
      provisioningRecovery = { pending: true, kind: 'pairing', recoverable: false, code: runtimeErrorField(error, 'code') || 'PROVISIONING_STATE_CORRUPT' };
    }
    return Object.freeze({
      authority_mode: configured || this.profileError ? 'bar_local' : 'cloud',
      configured,
      workspace_choice_required: this.cloudStartupDeferred,
      has_saved_cloud_business: this.hasSavedCloudBusiness(),
      restart_required: this.restartRequired,
      recovery_export_hold: this.recoveryExportHoldCorrupt ? {
        active: true, state: 'unavailable', candidate_id: this.recoveryExportHold?.candidate_id || null,
        package_id: this.recoveryExportHold?.package_id || null,
        journal_last_sequence: this.recoveryExportHold?.journal_last_sequence ?? null,
        created_at: this.recoveryExportHold?.created_at || null
      } : this.recoveryExportHold ? {
        active: this.#holdBlocksWrites(), state: this.recoveryExportHold.state,
        candidate_id: this.recoveryExportHold.candidate_id, package_id: this.recoveryExportHold.package_id,
        journal_last_sequence: this.recoveryExportHold.journal_last_sequence,
        created_at: this.recoveryExportHold.created_at
      } : null,
      provisioning: this.provisioning,
      provisioning_recovery: provisioningRecovery,
      ready_for_local_session: configured && this.client !== null,
      session_active: Boolean(this.session),
      staff: this.session ? this.session.staff : null,
      authority_id: this.profile?.authority_id || null,
      authority_epoch: this.profile?.authority_epoch || null,
      business_id: this.profile?.business_id || null,
      outlet_id: this.profile?.outlet_id || null,
      device_id: this.profile?.device_id || null,
      journal_available: this.journal !== null,
      journal_error: this.journalError
        ? { code: runtimeErrorField(this.journalError, 'code') || 'JOURNAL_UNAVAILABLE', message: runtimeErrorField(this.journalError, 'message') }
        : null,
      pending_intents: this.journal ? this.journal.listOpenIntents().length : null,
      readiness: this.readiness,
      blocked_reason: this.profileError ? { code: runtimeErrorField(this.profileError, 'code') || 'RECOVERY_REQUIRED', message: runtimeErrorField(this.profileError, 'message') } : null
    });
  }

  /** @param {LegacyPairDeviceRequestExpectedView} options */
  async pairDevice(options) {
    if (this.profile || this.profileError) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('This Legacy till already has a Bar authority profile or requires repair.');
      error.code = 'SETUP_ALREADY_COMMISSIONED';
      throw error;
    }
    if (this.provisioning) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('Another Legacy Bar pairing operation is already running.');
      error.code = 'SETUP_IN_PROGRESS';
      throw error;
    }
    if (this.hasSavedCloudBusiness()) {
      throw Object.assign(new Error('This till has saved cloud configuration or business data. Preserve its queue and complete a verified migration before local pairing.'), { code: 'CLOUD_TRANSITION_REQUIRED' });
    }
    if (!this.cloudStartupDeferred) {
      // The cloud workspace is already live in this process (its queue, mesh
      // and Supabase client started at boot). Pairing here would create a
      // second authority. A fresh process must choose local first.
      throw Object.assign(
        new Error('This Legacy till is set to the cloud workspace and that workspace has already started. Local Bar pairing must be chosen from the workspace chooser on a fresh launch.'),
        { code: 'CLOUD_WORKSPACE_ACTIVE' }
      );
    }
    if (!this.safeStorage.isEncryptionAvailable()) {
      /** @type {LegacyRuntimeCodedError} */
      const error = new Error('Windows secure storage is required before pairing this Legacy till.');
      error.code = 'SECURE_STORAGE_UNAVAILABLE';
      throw error;
    }
    let pending = this.#readProvisioning();
    if (pending) {
      if (!pending.request.journalPrivateKey || !pending.request.journalPublicKey || !pending.request.journalKeyFingerprint) {
        throw Object.assign(new Error('This saved Legacy pairing predates signed till journals. Preserve it and use the approved repair process; do not consume another pairing code.'), { code: 'PROVISIONING_RECOVERY_REQUIRED' });
      }
      options = pending.request;
    }
    else {
      const tokenBytes = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
      const journalIdentity = newDeviceJournalIdentity();
      pending = { kind: 'pairing', request: {
        baseUrl: options.baseUrl || options.base_url,
        certificateFingerprint: options.certificateFingerprint || options.certificate_fingerprint,
        pairingCode: options.pairingCode || options.pairing_code,
        deviceName: options.deviceName || options.device_name,
        provisioningId: randomUUID(),
        deviceToken: `bld_${tokenBytes}`,
        journalPrivateKey: journalIdentity.privateKey,
        journalPublicKey: journalIdentity.publicKey,
        journalKeyFingerprint: journalIdentity.fingerprint
      } };
      this.#writeProtected(this.provisioningPath, JSON.stringify(pending));
    }
    this.provisioning = true;
    let result = null;
    try {
      // Recover and durably establish the journal before consuming the code.
      this.journal = new IntentJournal({ filePath: this.journalPath, protection: journalProtection(this.safeStorage) });
      result = await completeLegacyBarPairing(pending.request);
      const profile = validateProfile(result.profile);
      this.#writeProtected(this.credentialPath, JSON.stringify({
        device_id: profile.device_id,
        device_token: result.deviceToken,
        journal_private_key: pending.request.journalPrivateKey,
        journal_public_key: pending.request.journalPublicKey,
        journal_key_fingerprint: pending.request.journalKeyFingerprint
      }));
      try {
        this.#writeProtected(this.profilePath, JSON.stringify(profile));
      } catch (error) {
        try { unlinkSync(this.credentialPath); } catch {}
        throw error;
      }
      this.profile = profile;
      this.#clearProvisioning();
      this.client = new LegacyBarLocalClient({
        scope: { ...this.profile, deviceToken: result.deviceToken },
        journal: this.journal,
        transport: result.transport,
        onJournalChanged: () => this.#scheduleRecoveryCheckpoint()
      });
      return this.status();
    } catch (error) {
      if (result && result.transport) result.transport.close();
      throw error;
    } finally {
      this.provisioning = false;
    }
  }

  async resumeProvisioning() {
    const pending = this.#readProvisioning();
    if (!pending || pending.kind !== 'pairing') {
      throw Object.assign(new Error('There is no saved Legacy Bar pairing to resume.'), { code: 'PROVISIONING_NOT_FOUND' });
    }
    return this.pairDevice({});
  }

  /** @param {Parameters<LegacyBarLocalClient['login']>[0]} staffId @param {Parameters<LegacyBarLocalClient['login']>[1]} pin */
  async login(staffId, pin) {
    if (!this.client) throw this.profileError || Object.assign(new Error('No paired local Bar authority is configured.'), { code: 'WRONG_AUTHORITY' });
    const session = await this.client.login(staffId, pin);
    this.session = { staff: session.staff, outlet_id: session.outlet_id, expires_at: session.expires_at };
    this.#startRecoveryCheckpointRetry();
    this.#scheduleRecoveryCheckpoint();
    return { ok: true, staff: session.staff, outlet_id: session.outlet_id, expires_at: session.expires_at };
  }

  /** @param {LegacyReconnectRequestExpectedView} request */
  async reconnectServer(request) {
    if (!this.profile || this.provisioning) throw new Error('The original local Bar profile is required.');
    const credential = this.#readCredential();
    const transport = createLegacyBarLocalTransport({ baseUrl: request.base_url, certificateFingerprint: request.certificate_fingerprint });
    try {
      const proof = await verifyBarReplacement(
        this.profile,
        credential,
        request,
        (method, pathname, options) => transport.request(method, pathname, options),
        { base_url: transport.baseUrl, fingerprint: transport.fingerprint }
      );
      const next = validateProfile({ ...this.profile, authority_epoch: proof.authority_epoch, base_url: transport.baseUrl, certificate_fingerprint: transport.fingerprint });
      if (this.recoveryExportHold && this.#holdBlocksWrites()) {
        const released = { ...this.recoveryExportHold, released_to_authority_epoch: next.authority_epoch };
        // Persist verified rejoin evidence before switching profiles. If the
        // process stops between these writes, the old epoch stays frozen; once
        // the new protected profile is present, the same marker permits safe
        // startup and can be removed.
        this.#writeRecoveryExportHold(released);
      }
      this.#writeProtected(this.profilePath, JSON.stringify(next));
      this.profile = next; this.restartRequired = true; this.close();
      if (this.recoveryExportHold?.released_to_authority_epoch === next.authority_epoch) {
        try { this.#clearRecoveryExportHold(); } catch { /* A protected release marker is safe to reconcile at next launch. */ }
      }
      this.recoveryExportHoldCorrupt = false;
      this.recoveryExportInProgress = false;
      return { restart_required: true, saved_operations_preserved: true };
    } finally { transport.close(); }
  }

  async logout() {
    const result = await this.#requireClient().logout();
    this.session = null;
    this.#stopRecoveryCheckpointRetry();
    return result;
  }
  /** @param {Parameters<LegacyBarLocalClient['startPairing']>[0]} [options] */
  async startPairing(options = {}) { return this.#requireClient().startPairing(options); }
  async adminStatus() { return this.#requireClient().adminStatus(); }
  async adminBackups() { return this.#requireClient().adminBackups(); }
  /** @param {Parameters<LegacyBarLocalClient['adminRunBackup']>[0]} [request] */
  async adminRunBackup(request = {}) { return this.#requireClient().adminRunBackup(request); }
  /** @param {Parameters<LegacyBarLocalClient['adminVerifyBackup']>[0]} request */
  async adminVerifyBackup(request) { return this.#requireClient().adminVerifyBackup(request); }
  /** @param {Parameters<LegacyBarLocalClient['adminRestoreDrill']>[0]} request */
  async adminRestoreDrill(request) { return this.#requireClient().adminRestoreDrill(request); }
  async adminCreateSupportSnapshot() { return this.#requireClient().adminCreateSupportSnapshot(); }
  async adminGetSupportSnapshot() { return this.#requireClient().adminGetSupportSnapshot(); }
  async adminReplicationStatus() { return this.#requireClient().adminReplicationStatus(); }
  /** @param {Parameters<LegacyBarLocalClient['adminSetDurability']>[0]} request */
  async adminSetDurability(request) { return this.#requireClient().adminSetDurability(request); }
  /** @param {Parameters<LegacyBarLocalClient['adminSwitchover']>[0]} request */
  async adminSwitchover(request) { return this.#requireClient().adminSwitchover(request); }
  async adminUpdateStatus() { return this.#requireClient().adminUpdateStatus(); }
  async adminCloudSyncStatus() { return this.#requireClient().adminCloudSyncStatus(); }
  /** @param {Parameters<LegacyBarLocalClient['adminCloudSyncConfig']>[0]} request */
  async adminCloudSyncConfig(request) { return this.#requireClient().adminCloudSyncConfig(request); }
  /** @param {Parameters<LegacyBarLocalClient['adminCloudSyncRun']>[0]} [request] */
  async adminCloudSyncRun(request = {}) { return this.#requireClient().adminCloudSyncRun(request); }
  /** @param {Parameters<LegacyBarLocalClient['query']>[0]} name @param {Parameters<LegacyBarLocalClient['query']>[1]} [filters] */
  async query(name, filters = {}) { return this.#requireClient().query(name, filters); }
  /** @param {Parameters<LegacyBarLocalClient['writeCustomerDisplay']>[0]} snapshot */
  async writeCustomerDisplay(snapshot) { return this.#requireClient().writeCustomerDisplay(snapshot); }
  async events(after = 0, limit = 200) { return this.#requireClient().events(after, limit); }
  /**
   * @param {Parameters<LegacyBarLocalClient['requestApproval']>[0]} command
   * @param {Parameters<LegacyBarLocalClient['requestApproval']>[1]} payload
   * @param {Parameters<LegacyBarLocalClient['requestApproval']>[2]} pin
   * @param {Parameters<LegacyBarLocalClient['requestApproval']>[3]} [options]
   */
  async requestApproval(command, payload, pin, options = {}) {
    return this.#withJournalMutation(() => this.#requireClient().requestApproval(command, payload, pin, options));
  }
  /**
   * @param {Parameters<LegacyBarLocalClient['command']>[0]} command
   * @param {Parameters<LegacyBarLocalClient['command']>[1]} payload
   * @param {Parameters<LegacyBarLocalClient['command']>[2]} [options]
   */
  async command(command, payload, options = {}) {
    return this.#withJournalMutation(() => this.#requireClient().command(command, payload, options));
  }
  /** @param {Parameters<LegacyBarLocalClient['retry']>[0]} operationId */
  async retry(operationId) {
    return this.#withJournalMutation(() => this.#requireClient().retry(operationId));
  }
  /** @param {Parameters<LegacyBarLocalClient['resolve']>[0]} operationId */
  async resolve(operationId) { return this.#requireClient().resolve(operationId); }
  /** @param {Parameters<LegacyBarLocalClient['getOperation']>[0]} operationId */
  async getOperation(operationId) { return this.#requireClient().getOperation(operationId); }
  /** @param {unknown} reason @param {unknown} filePath */
  async saveSignedDeviceJournalBundle(reason, filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw Object.assign(new Error('Choose a destination for the signed till journal.'), { code: 'VALIDATION_FAILED' });
    }
    const destination = path.resolve(filePath);
    const bundle = await this.createSignedDeviceJournalBundle(reason);
    let fd;
    let created = false;
    try {
      fd = openSync(destination, 'wx', 0o600);
      created = true;
      writeFileSync(fd, JSON.stringify(bundle) + '\n');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      if (process.platform !== 'win32') {
        const directory = openSync(path.dirname(destination), 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
    } catch (cause) {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
      if (created) { try { unlinkSync(destination); } catch {} }
      if (cause && runtimeErrorField(cause, 'code') === 'EEXIST') {
        throw Object.assign(new Error('That file already exists. Choose a new name so an earlier recovery journal is preserved.'), { code: 'VALIDATION_FAILED', cause });
      }
      throw Object.assign(new Error('The signed till journal could not be saved durably. The original till journal is unchanged; choose another destination and retry.'), { code: 'RECOVERY_EXPORT_SAVE_FAILED', cause });
    }
    return { saved: true, file_name: path.basename(destination), device_id: bundle.scope.device_id, sequence: bundle.sequence };
  }
  /** @param {unknown} reason @param {unknown} filePath @param {LegacyOwnerRecoveryRequestExpectedView} [ownerRequest] */
  async saveEncryptedRecoveryOperationsBundle(reason, filePath, ownerRequest = {}) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      throw Object.assign(new Error('Choose a destination for the encrypted recovery package.'), { code: 'VALIDATION_FAILED' });
    }
    this.#assertWritesAllowed();
    if (this.recoveryExportHold) {
      throw Object.assign(new Error('This till already has a protected offline recovery hold. Keep the saved package and reconnect only through verified replacement recovery.'), { code: 'RECOVERY_REJOIN_REQUIRED' });
    }
    const destination = path.resolve(filePath);
    if (existsSync(destination)) {
      throw Object.assign(new Error('That file already exists. Choose a new name so an earlier recovery package is preserved.'), { code: 'VALIDATION_FAILED' });
    }
    this.recoveryExportInProgress = true;
    let createdBundle;
    try {
      await this.#drainInFlightMutations();
      createdBundle = await this.createEncryptedRecoveryOperationsBundle(reason, ownerRequest);
    } catch (error) {
      this.#releaseTemporaryExportGate();
      throw error;
    }
    const { bundle, recoveryKey, offlineOwnerAuthorized, hold } = createdBundle;
    let fd;
    let created = false;
    try {
      // A crash at any point after this protected marker is written leaves
      // the till frozen. The marker is deliberately written before the package
      // file so there is no crash window with a saved offline package and an
      // unfrozen journal.
      if (offlineOwnerAuthorized) this.#writeRecoveryExportHold(hold);
      fd = openSync(destination, 'wx', 0o600);
      created = true;
      writeFileSync(fd, JSON.stringify(bundle) + '\n');
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      if (process.platform !== 'win32') {
        const directory = openSync(path.dirname(destination), 'r');
        try { fsyncSync(directory); } finally { closeSync(directory); }
      }
      return { saved: true, file_name: path.basename(destination), device_id: bundle.scope.device_id,
        sequence: bundle.sequence, recovery_key: recoveryKey.toString('hex'),
        offline_owner_authorized: offlineOwnerAuthorized, owner_authorization: bundle.owner_authorization };
    } catch (cause) {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
      if (created) {
        try {
          unlinkSync(destination);
          if (process.platform !== 'win32') {
            const directory = openSync(path.dirname(destination), 'r');
            try { fsyncSync(directory); } finally { closeSync(directory); }
          }
        } catch { /* Preserve a hold if the partial package cannot be removed durably. */ }
      }
      if (cause && runtimeErrorField(cause, 'code') === 'EEXIST') {
        throw Object.assign(new Error('That file already exists. Choose a new name so an earlier recovery package is preserved.'), { code: 'VALIDATION_FAILED', cause });
      }
      throw Object.assign(new Error(offlineOwnerAuthorized && this.#holdBlocksWrites()
        ? 'The encrypted package could not be saved durably. This till remains frozen because an offline recovery export was started; preserve the journal and reconnect only through verified replacement recovery.'
        : offlineOwnerAuthorized
          ? 'The encrypted package was not saved. The temporary offline hold was safely removed; no package was created.'
        : 'The encrypted recovery package could not be saved durably. The original till journal is unchanged; choose another destination and retry.'), { code: 'RECOVERY_EXPORT_SAVE_FAILED', cause });
    } finally {
      recoveryKey.fill(0);
      this.#releaseTemporaryExportGate();
    }
  }
  /** @param {unknown} reason @param {LegacyOwnerRecoveryRequestExpectedView} [ownerRequest] */
  async createEncryptedRecoveryOperationsBundle(reason, ownerRequest = {}) {
    const candidateId = ownerRequest?.candidate_id;
    const keyBundle = ownerRequest?.recovery_key_bundle;
    const keyPassphrase = ownerRequest?.recovery_key_passphrase;
    if (!isUuid(candidateId) || candidateId !== candidateId.toLowerCase()) {
      throw Object.assign(new Error('Enter the exact lower-case replacement candidate ID that was created for this recovery.'), { code: 'RECOVERY_OWNER_KEY_INVALID' });
    }
    let offlineOwnerAuthorized = false;
    const client = this.#requireClient();
    try {
      await client.probeHealthLive();
    } catch (error) {
      if (runtimeErrorField(error, 'code') === 'SERVICE_UNAVAILABLE' && runtimeErrorField(error, 'status') === 0) offlineOwnerAuthorized = true;
      else throw error;
    }
    // A live/reachable service must make the original capability decision.
    // Offline owner-key authorization is never a fallback from a denial.
    if (!offlineOwnerAuthorized) await client.adminAuthorizeJournalExport(reason);
    const profile = this.profile;
    const credential = this.#readCredential();
    if (!profile || !credential.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw Object.assign(new Error('This Legacy till has no protected, registered journal signing key. Preserve its original profile and journal; unsigned exports cannot be used for recovery.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('Windows protected storage is unavailable. The exact operation journal cannot be verified safely; preserve this till and its original profile.'), { code: 'DEVICE_JOURNAL_PROTECTION_UNAVAILABLE' });
    }
    let privateKey;
    let publicKey;
    try {
      privateKey = createPrivateKey(credential.journal_private_key);
      publicKey = createPublicKey(credential.journal_public_key);
    } catch (cause) {
      throw Object.assign(new Error('The protected Legacy till signing key cannot be opened. Preserve this Windows profile and original journal.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE', cause });
    }
    const derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString();
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw Object.assign(new Error('The Legacy till signing key does not match its registered device identity.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    const source = recoverIntentJournal(this.journalPath, journalProtection(this.safeStorage));
    if (source.truncated_bytes > 0 || source.recovered || source.repaired_newline) {
      throw Object.assign(new Error('The Legacy journal has repaired or incomplete tail evidence. Keep the original till for reconciliation; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
    }
    const records = source.records.filter(record => record.record_type !== 'journal');
    if (records.length > 20000) throw Object.assign(new Error('This till journal exceeds the supported export size. Preserve it and use the approved recovery process.'), { code: 'DEVICE_JOURNAL_EXPORT_LIMIT' });
    const latest = new Map();
    const revisions = new Map();
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      const sourceSequence = Number(record.seq);
      const operationId = typeof record.operation_id === 'string' ? record.operation_id : '';
      if (!Number.isSafeInteger(sourceSequence) || sourceSequence !== index + 1 || !isUuid(operationId)) {
        throw Object.assign(new Error('The Legacy journal sequence or operation identity is incomplete; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      let prior = latest.get(operationId);
      let envelope;
      let actorStaffId = null;
      let approvalHash = null;
      let state;
      if (record.record_type === 'intent') {
        envelope = record.envelope && typeof record.envelope === 'object' && !Array.isArray(record.envelope) ? record.envelope : null;
        actorStaffId = typeof record.actor_staff_id === 'string' ? record.actor_staff_id : null;
        approvalHash = typeof record.approval_hash === 'string' ? record.approval_hash : null;
        state = 'durable_intent';
      } else if (record.record_type === 'intent_state' && prior) {
        envelope = prior.envelope;
        actorStaffId = prior.actor_staff_id;
        approvalHash = prior.approval_hash;
        const rawState = String(record.state || '');
        state = ({ pending: 'durable_intent', submitting: 'sending', uncertain: 'outcome_unknown', committed: 'committed_local', refused: 'terminal_refusal' })[rawState] || rawState;
      } else {
        throw Object.assign(new Error('A Legacy journal state has no original durable command record; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      const revision = (revisions.get(operationId) || 0) + 1;
      if (!envelope || !isUuid(envelope.operation_id) || envelope.operation_id !== operationId
        || envelope.authority_id !== profile.authority_id || envelope.authority_epoch !== profile.authority_epoch
        || envelope.business_id !== profile.business_id || envelope.outlet_id !== profile.outlet_id
        || envelope.device_id !== profile.device_id || typeof envelope.command !== 'string'
        || !Number.isSafeInteger(envelope.contract_version) || !Number.isSafeInteger(envelope.payload_version)
        || !envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)
        || !envelope.expected_versions || typeof envelope.expected_versions !== 'object' || Array.isArray(envelope.expected_versions)
        || !Array.isArray(envelope.dependencies)
        || !(envelope.client_occurred_at === null || typeof envelope.client_occurred_at === 'string')
        || typeof record.payload_hash !== 'string' && !prior
        || prior && record.payload_hash !== undefined && record.payload_hash !== prior.payload_hash
        || actorStaffId !== null && !isUuid(actorStaffId)
        || approvalHash !== null && !/^[0-9a-f]{64}$/.test(approvalHash)
        || !['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal'].includes(state)) {
        throw Object.assign(new Error('A Legacy journal row does not match its verified Bar scope or exact command envelope; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      const payloadHash = prior ? prior.payload_hash : String(record.payload_hash);
      if (!/^[0-9a-f]{64}$/.test(payloadHash) || operationPayloadHash(envelope) !== payloadHash) {
        throw Object.assign(new Error('A Legacy command payload hash does not match its original envelope; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      revisions.set(operationId, revision);
      latest.set(operationId, { sequence: sourceSequence, operation_id: operationId, revision, envelope, payload_hash: payloadHash, actor_staff_id: actorStaffId, approval_hash: approvalHash, state });
    }
    const snapshots = [...latest.values()].filter(item => item.state !== 'draft').sort((a, b) => a.sequence - b.sequence);
    const scope = { authority_id: profile.authority_id, authority_epoch: profile.authority_epoch,
      business_id: profile.business_id, outlet_id: profile.outlet_id, device_id: profile.device_id };
    const frames = snapshots.map((item, index) => ({
      sequence: index + 1,
      source_sequence: item.sequence,
      operation_id: item.operation_id,
      revision: item.revision,
      scope,
      actor_staff_id: item.actor_staff_id,
      command: item.envelope.command,
      payload_hash: item.payload_hash,
      approval_hash: item.approval_hash,
      state: item.state,
      payload_version: item.envelope.payload_version,
      contract_version: item.envelope.contract_version,
      payload: item.envelope.payload,
      expected_versions: item.envelope.expected_versions,
      dependencies: item.envelope.dependencies,
      client_occurred_at: item.envelope.client_occurred_at
    }));
    const inner = { frames };
    const innerText = stableJournalJson(inner);
    if (Buffer.byteLength(innerText, 'utf8') > 20 * 1024 * 1024) throw Object.assign(new Error('The exact operation package is too large for the supported recovery import. Preserve the till and use an approved recovery process.'), { code: 'DEVICE_JOURNAL_EXPORT_LIMIT' });
    const sequence = { first: frames.length ? 1 : 0, last: frames.length, row_count: frames.length,
      // Self-consistency only: the source device does not supply an independent
      // trusted high-water mark to prove that this includes its latest writes.
      log_sha256: createHash('sha256').update(innerText, 'utf8').digest('hex') };
    const rawLastSequence = records.length ? Number(records[records.length - 1].seq) : 0;
    if (!Number.isSafeInteger(rawLastSequence) || rawLastSequence < 0) {
      throw Object.assign(new Error('The raw till journal watermark is invalid; no package was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
    }
    const recoveryKey = randomBytes(32);
    /** @type {ReturnType<typeof unlockOwnerRecoverySigningKey> | null} */
    let ownerKeys = null;
    try {
      ownerKeys = unlockOwnerRecoverySigningKey(keyBundle, keyPassphrase, candidateId);
      const nonce = randomBytes(12);
      const exportedAt = new Date().toISOString();
      const encryption = { algorithm: 'AES-256-GCM', nonce: nonce.toString('base64') };
      const metadata = { format: 'bar-local-device-journal', version: 2, algorithm: 'Ed25519',
        content: 'recovery_exact_operations_v2', payloads_included: true, scope,
        key_fingerprint: fingerprint, sequence, exported_at: exportedAt, encryption };
      const cipher = createCipheriv('aes-256-gcm', recoveryKey, nonce);
      cipher.setAAD(Buffer.from(stableJournalJson(metadata), 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(innerText, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const unsigned = { ...metadata, encryption: { ...encryption, tag: tag.toString('base64') },
        ciphertext_sha256: createHash('sha256').update(ciphertext).digest('hex'), ciphertext: ciphertext.toString('base64') };
      const signature = signBytes(null, Buffer.from(stableJournalJson(unsigned), 'utf8'), privateKey).toString('base64');
      const bundleWithoutOwnerAuthorization = { ...unsigned, signature };
      const issuedAt = new Date().toISOString();
      /** @type {LegacyOwnerAuthorizationExpectedView} */
      const ownerAuthorization = {
        version: 1, candidate_id: candidateId, business_id: profile.business_id,
        authority_id: profile.authority_id, authority_epoch: profile.authority_epoch,
        device_id: profile.device_id, outlet_id: profile.outlet_id, package_id: randomUUID(),
        journal_last_sequence: rawLastSequence, journal_row_count: records.length,
        journal_sha256: createHash('sha256').update(stableJournalJson(source.records), 'utf8').digest('hex'),
        bundle_sha256: createHash('sha256').update(stableJournalJson(bundleWithoutOwnerAuthorization), 'utf8').digest('hex'),
        issued_at: issuedAt
      };
      ownerAuthorization.signature = signBytes(null, Buffer.from(stableJournalJson(ownerAuthorization), 'utf8'), ownerKeys.privateKey).toString('base64');
      ownerKeys.privateKey = null;
      ownerKeys.publicKey = null;
      const bundle = { ...bundleWithoutOwnerAuthorization, owner_authorization: ownerAuthorization };
      if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > 32 * 1024 * 1024) throw new Error('Encrypted package exceeds the supported import size.');
      const hold = offlineOwnerAuthorized ? {
        version: 1, state: 'export_frozen', candidate_id: candidateId,
        package_id: ownerAuthorization.package_id,
        scope: { authority_id: profile.authority_id, authority_epoch: profile.authority_epoch,
          business_id: profile.business_id, outlet_id: profile.outlet_id, device_id: profile.device_id },
        journal_last_sequence: rawLastSequence, journal_row_count: records.length,
        journal_sha256: ownerAuthorization.journal_sha256, bundle_sha256: ownerAuthorization.bundle_sha256,
        created_at: issuedAt, released_to_authority_epoch: null
      } : null;
      return { bundle, recoveryKey, offlineOwnerAuthorized, hold };
    } catch (cause) {
      recoveryKey.fill(0);
      if (cause && runtimeErrorField(cause, 'code') === 'RECOVERY_OWNER_KEY_INVALID') throw cause;
      throw Object.assign(new Error('The exact operation package could not be encrypted and signed. The original till journal is unchanged.'), { code: 'RECOVERY_JOURNAL_ENCRYPTION_FAILED', cause });
    } finally {
      if (ownerKeys) { ownerKeys.privateKey = null; ownerKeys.publicKey = null; }
    }
  }
  /** @param {unknown} reason */
  async createSignedDeviceJournalBundle(reason) {
    const profile = this.profile;
    const credential = this.#readCredential();
    if (!profile || !credential.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw Object.assign(new Error('This Legacy till has no protected, registered journal signing key. Preserve its original profile and journal; unsigned exports cannot be used for recovery.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    let privateKey;
    let publicKey;
    try {
      privateKey = createPrivateKey(credential.journal_private_key);
      publicKey = createPublicKey(credential.journal_public_key);
    } catch (cause) {
      throw Object.assign(new Error('The protected Legacy till signing key cannot be opened. Preserve this Windows profile and original journal.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE', cause });
    }
    const derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString();
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw Object.assign(new Error('The Legacy till signing key does not match its registered device identity.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    const source = recoverIntentJournal(this.journalPath, journalProtection(this.safeStorage));
    const records = source.records.filter(record => record.record_type !== 'journal');
    if (records.length > 20000) throw Object.assign(new Error('This till journal exceeds the supported export size. Preserve it and use the approved recovery process.'), { code: 'DEVICE_JOURNAL_EXPORT_LIMIT' });
    /** @type {Map<string, LegacyJournalDetailsExpectedView>} */
    const metadata = new Map();
    /** @type {Map<string, number>} */
    const revisions = new Map();
    const frames = [];
    for (const record of records) {
      const sequence = Number(record.seq);
      const operationId = typeof record.operation_id === 'string' ? record.operation_id : '';
      if (!Number.isSafeInteger(sequence) || sequence !== frames.length + 1 || !isUuid(operationId)) {
        throw Object.assign(new Error('The Legacy journal sequence or operation identity is incomplete; no export was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      /** @type {LegacyJournalDetailsExpectedView | undefined} */
      let details = metadata.get(operationId);
      let state = String(record.state || '');
      if (record.record_type === 'intent') {
        const envelope = record.envelope && typeof record.envelope === 'object' && !Array.isArray(record.envelope) ? record.envelope : {};
        details = {
          authority_id: record.authority_id ?? envelope.authority_id,
          authority_epoch: record.authority_epoch ?? envelope.authority_epoch,
          business_id: record.business_id ?? envelope.business_id,
          outlet_id: record.outlet_id ?? envelope.outlet_id,
          device_id: record.device_id ?? envelope.device_id,
          command: record.command ?? envelope.command,
          payload_hash: record.payload_hash
        };
        metadata.set(operationId, details);
        state = 'durable_intent';
      } else if (record.record_type !== 'intent_state' || !details) {
        throw Object.assign(new Error('A Legacy journal state has no original signed operation record; no export was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      const normalizedState = ({ pending: 'durable_intent', submitting: 'sending', uncertain: 'outcome_unknown', committed: 'committed_local', refused: 'terminal_refusal' })[state] || state;
      const revision = (revisions.get(operationId) || 0) + 1;
      if (details.authority_id !== profile.authority_id || Number(details.authority_epoch) !== profile.authority_epoch
        || details.business_id !== profile.business_id || details.outlet_id !== profile.outlet_id
        || details.device_id !== profile.device_id || typeof details.command !== 'string'
        || typeof details.payload_hash !== 'string' || !/^[0-9a-f]{64}$/.test(details.payload_hash)
        || !['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal'].includes(normalizedState)) {
        throw Object.assign(new Error('A Legacy journal row does not match its verified Bar, outlet or device scope; no export was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      revisions.set(operationId, revision);
      frames.push({ sequence, operation_id: operationId, revision,
        authority_id: details.authority_id, authority_epoch: profile.authority_epoch,
        business_id: details.business_id, outlet_id: details.outlet_id, device_id: details.device_id,
        command: details.command, payload_hash: details.payload_hash, state: normalizedState });
    }
    const unsigned = {
      format: 'bar-local-device-journal', version: 1, algorithm: 'Ed25519',
      content: 'redacted_reconciliation_headers_v1', payloads_included: false,
      scope: { authority_id: profile.authority_id, authority_epoch: profile.authority_epoch,
        business_id: profile.business_id, outlet_id: profile.outlet_id, device_id: profile.device_id },
      key_fingerprint: fingerprint,
      sequence: { first: frames.length ? 1 : 0, last: frames.length, row_count: frames.length },
      exported_at: new Date().toISOString(), frames
    };
    const signature = signBytes(null, Buffer.from(stableJournalJson(unsigned), 'utf8'), privateKey).toString('base64');
    await this.#requireClient().adminAuthorizeJournalExport(reason);
    return { ...unsigned, signature };
  }
  getOpenIntents() {
    if (!this.journal) {
      // Never report "no unresolved work" when the durable journal could not be
      // read. A paired till must show the recovery block instead of trading on
      // an empty, invented queue.
      if (this.profile) {
        throw this.profileError || Object.assign(
          new Error('The local Bar intent journal is unavailable. Trading is paused until it is recovered.'),
          { code: 'RECOVERY_REQUIRED' }
        );
      }
      return [];
    }
    return this.journal.listOpenIntents().map((intent) => ({
      operation_id: intent.operation_id,
      command: intent.command,
      state: intent.state,
      attempts: intent.attempts,
      created_at: intent.created_at,
      updated_at: intent.updated_at
    }));
  }
  async refreshReadiness() {
    try { this.readiness = await this.#requireClient().healthReady(); return this.readiness; }
    catch (error) { this.readiness = null; throw error; }
  }

  #startRecoveryCheckpointRetry() {
    this.#stopRecoveryCheckpointRetry();
    this.recoveryCheckpointTimer = setInterval(() => this.#scheduleRecoveryCheckpoint(), RECOVERY_CHECKPOINT_RETRY_MS);
    if (typeof this.recoveryCheckpointTimer.unref === 'function') this.recoveryCheckpointTimer.unref();
  }

  #stopRecoveryCheckpointRetry() {
    if (this.recoveryCheckpointTimer) clearInterval(this.recoveryCheckpointTimer);
    this.recoveryCheckpointTimer = null;
  }

  #scheduleRecoveryCheckpoint() {
    if (!this.session || !this.client || this.restartRequired) return;
    this.recoveryCheckpointDirty = true;
    if (this.recoveryCheckpointRun) return;
    this.recoveryCheckpointRun = new Promise((resolve) => setImmediate(resolve))
      .then(async () => {
        while (this.recoveryCheckpointDirty && this.session && this.client && !this.restartRequired) {
          this.recoveryCheckpointDirty = false;
          await this.#runRecoveryCheckpointOnce();
        }
      })
      .catch((error) => { this.recoveryCheckpointError = error; })
      .finally(() => {
        this.recoveryCheckpointRun = null;
        if (this.recoveryCheckpointDirty && this.session && this.client) this.#scheduleRecoveryCheckpoint();
      });
  }

  /** @returns {LegacyRecoveryCheckpointStateExpectedView | null} */
  #readRecoveryCheckpointState() {
    try {
      const value = JSON.parse(this.#decrypt(this.recoveryCheckpointPath));
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
        || !value.scope || typeof value.scope !== 'object' || Array.isArray(value.scope)
        || !isUuid(value.scope.business_id) || !isUuid(value.scope.authority_id)
        || !Number.isSafeInteger(value.scope.authority_epoch) || value.scope.authority_epoch < 1
        || !isUuid(value.scope.outlet_id) || !isUuid(value.scope.device_id)
        || !value.envelope || typeof value.envelope !== 'object' || Array.isArray(value.envelope)
        || value.envelope.format !== 'bar-local-recovery-checkpoint-v1'
        || !isUuid(value.package_id) || value.package_id !== value.envelope.package_id
        || typeof value.body_json !== 'string'
        || !(value.acknowledged_at === null || typeof value.acknowledged_at === 'string' && Number.isFinite(Date.parse(value.acknowledged_at)))) {
        throw Object.assign(new Error('The protected local recovery checkpoint record is malformed. Preserve it and the till journal.'), { code: 'RECOVERY_CHECKPOINT_STATE_INVALID' });
      }
      const parsed = JSON.parse(value.body_json);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || !parsed.checkpoint || stableJournalJson(parsed.checkpoint) !== stableJournalJson(value.envelope)
        || stableJournalJson(value.scope) !== stableJournalJson(value.envelope.scope)) {
        throw Object.assign(new Error('The protected local recovery checkpoint bytes do not match the saved signed envelope.'), { code: 'RECOVERY_CHECKPOINT_STATE_INVALID' });
      }
      return value;
    } catch (error) {
      if (error && runtimeErrorField(error, 'code') === 'ENOENT') return null;
      throw error;
    }
  }

  /** @param {LegacyRecoveryCheckpointStateExpectedView} value */
  #writeRecoveryCheckpointState(value) {
    this.#writeProtected(this.recoveryCheckpointPath, JSON.stringify(value));
    this.recoveryCheckpointState = value;
    this.recoveryCheckpointError = null;
  }

  #currentCheckpointScope() {
    const profile = this.profile;
    if (!profile) throw Object.assign(new Error('The paired Bar profile is required for a local journal checkpoint.'), { code: 'WRONG_AUTHORITY' });
    return {
      business_id: profile.business_id,
      authority_id: profile.authority_id,
      authority_epoch: profile.authority_epoch,
      outlet_id: profile.outlet_id,
      device_id: profile.device_id
    };
  }

  /** @returns {{frames: LegacyRecoveryCheckpointFrameExpectedView[], sequence: LegacyRecoveryCheckpointSequenceExpectedView}} */
  #readCheckpointFrames() {
    const profile = this.profile;
    if (!profile || !this.journal) throw Object.assign(new Error('The protected local journal is unavailable for checkpointing.'), { code: 'RECOVERY_REQUIRED' });
    const source = recoverIntentJournal(this.journalPath, journalProtection(this.safeStorage));
    if (source.truncated_bytes > 0 || source.recovered || source.repaired_newline) {
      throw Object.assign(new Error('The local journal has an incomplete or repaired tail. Preserve it for recovery; no cloud checkpoint was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
    }
    const records = source.records.filter((record) => record.record_type !== 'journal');
    if (records.length > 20000) throw Object.assign(new Error('The local journal exceeds the supported checkpoint size. Preserve it for recovery.'), { code: 'DEVICE_JOURNAL_EXPORT_LIMIT' });
    const latest = new Map();
    const revisions = new Map();
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      const sourceSequence = Number(record.seq);
      const operationId = typeof record.operation_id === 'string' ? record.operation_id : '';
      if (!Number.isSafeInteger(sourceSequence) || sourceSequence !== index + 1 || !isUuid(operationId)) {
        throw Object.assign(new Error('The local journal sequence or operation identity is incomplete; no checkpoint was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      let prior = latest.get(operationId);
      let envelope;
      let actorStaffId = null;
      let approvalHash = null;
      let state;
      if (record.record_type === 'intent') {
        envelope = record.envelope && typeof record.envelope === 'object' && !Array.isArray(record.envelope) ? record.envelope : null;
        actorStaffId = typeof record.actor_staff_id === 'string' ? record.actor_staff_id : null;
        approvalHash = typeof record.approval_hash === 'string' ? record.approval_hash : null;
        state = 'durable_intent';
      } else if (record.record_type === 'intent_state' && prior) {
        envelope = prior.envelope;
        actorStaffId = prior.actor_staff_id;
        approvalHash = prior.approval_hash;
        const rawState = String(record.state || '');
        state = ({ pending: 'durable_intent', submitting: 'sending', uncertain: 'outcome_unknown', committed: 'committed_local', refused: 'terminal_refusal' })[rawState] || rawState;
      } else {
        throw Object.assign(new Error('A local journal state has no original durable command record; no checkpoint was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      const revision = (revisions.get(operationId) || 0) + 1;
      if (!envelope || !isUuid(envelope.operation_id) || envelope.operation_id !== operationId
        || envelope.authority_id !== profile.authority_id || envelope.authority_epoch !== profile.authority_epoch
        || envelope.business_id !== profile.business_id || envelope.outlet_id !== profile.outlet_id
        || envelope.device_id !== profile.device_id || typeof envelope.command !== 'string'
        || !Number.isSafeInteger(envelope.contract_version) || !Number.isSafeInteger(envelope.payload_version)
        || !envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)
        || !envelope.expected_versions || typeof envelope.expected_versions !== 'object' || Array.isArray(envelope.expected_versions)
        || !Array.isArray(envelope.dependencies)
        || !(envelope.client_occurred_at === null || typeof envelope.client_occurred_at === 'string')
        || typeof record.payload_hash !== 'string' && !prior
        || prior && record.payload_hash !== undefined && record.payload_hash !== prior.payload_hash
        || actorStaffId !== null && !isUuid(actorStaffId)
        || approvalHash !== null && !/^[a-f0-9]{64}$/.test(approvalHash)
        || !['durable_intent', 'sending', 'outcome_unknown', 'committed_local', 'terminal_refusal'].includes(state)) {
        throw Object.assign(new Error('A local journal row does not match its verified authority scope or exact command envelope; no checkpoint was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      const payloadHash = prior ? prior.payload_hash : String(record.payload_hash);
      if (!/^[a-f0-9]{64}$/.test(payloadHash) || operationPayloadHash(envelope) !== payloadHash) {
        throw Object.assign(new Error('A local command payload hash does not match its original envelope; no checkpoint was created.'), { code: 'LOCAL_INTENT_RECOVERY_REQUIRED' });
      }
      revisions.set(operationId, revision);
      latest.set(operationId, { sequence: sourceSequence, operation_id: operationId, revision, envelope, payload_hash: payloadHash, actor_staff_id: actorStaffId, approval_hash: approvalHash, state });
    }
    const scope = {
      authority_id: profile.authority_id,
      authority_epoch: profile.authority_epoch,
      business_id: profile.business_id,
      outlet_id: profile.outlet_id,
      device_id: profile.device_id
    };
    const snapshots = [...latest.values()].filter((item) => item.state !== 'draft').sort((a, b) => a.sequence - b.sequence);
    const frames = snapshots.map((item, index) => ({
      sequence: index + 1,
      source_sequence: item.sequence,
      operation_id: item.operation_id,
      revision: item.revision,
      scope,
      actor_staff_id: item.actor_staff_id,
      command: item.envelope.command,
      payload_hash: item.payload_hash,
      approval_hash: item.approval_hash,
      state: item.state,
      payload_version: item.envelope.payload_version,
      contract_version: item.envelope.contract_version,
      payload: item.envelope.payload,
      expected_versions: item.envelope.expected_versions,
      dependencies: item.envelope.dependencies,
      client_occurred_at: item.envelope.client_occurred_at
    }));
    const content = stableJournalJson({ frames });
    if (Buffer.byteLength(content, 'utf8') > 20 * 1024 * 1024) throw Object.assign(new Error('The exact local operation checkpoint is too large. Preserve the till and journal.'), { code: 'DEVICE_JOURNAL_EXPORT_LIMIT' });
    const sequence = {
      first: frames.length ? 1 : 0,
      last: frames.length,
      row_count: frames.length,
      log_sha256: createHash('sha256').update(content, 'utf8').digest('hex')
    };
    return { frames, sequence };
  }

  /** @param {LegacyRecoveryCheckpointFrameExpectedView[]} frames @param {LegacyRecoveryCheckpointSequenceExpectedView} sequence */
  async #createRecoveryCheckpoint(frames, sequence) {
    const client = this.#requireClient();
    const scope = this.#currentCheckpointScope();
    // The client validates key format, service identity, and fingerprint before returning.
    const recipient = /** @type {LegacyRecoveryCheckpointRecipientVerifiedView} */ (await client.getRecoveryCheckpointRecipient());
    const credential = this.#readCredential();
    if (!credential.journal_private_key || !credential.journal_public_key || !credential.journal_key_fingerprint) {
      throw Object.assign(new Error('This paired till has no registered device signing identity for recovery checkpoints.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    const privateKey = createPrivateKey(credential.journal_private_key);
    const publicKey = createPublicKey(credential.journal_public_key);
    const derivedPublicKey = createPublicKey(privateKey).export({ format: 'pem', type: 'spki' }).toString();
    const fingerprint = createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    if (derivedPublicKey !== credential.journal_public_key || fingerprint !== credential.journal_key_fingerprint) {
      throw Object.assign(new Error('The protected device signing key does not match its registered Legacy till identity.'), { code: 'DEVICE_JOURNAL_SIGNING_UNAVAILABLE' });
    }
    const packageId = randomUUID();
    const exportedAt = new Date().toISOString();
    const nonce = randomBytes(12);
    const ephemeral = generateKeyPairSync('x25519');
    const ephemeralDer = ephemeral.publicKey.export({ format: 'der', type: 'spki' });
    const ephemeralPublicKey = ephemeralDer.subarray(ephemeralDer.length - 32);
    const recipientRaw = Buffer.from(recipient.public_key_b64, 'base64');
    const recipientPublicKey = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, recipientRaw]), format: 'der', type: 'spki' });
    const sharedSecret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientPublicKey });
    const scopeSalt = createHash('sha256').update(stableJournalJson({
      format: 'bar-local-recovery-checkpoint-scope-v1',
      business_id: scope.business_id,
      authority_id: scope.authority_id,
      authority_epoch: scope.authority_epoch
    }), 'utf8').digest();
    const encryption = {
      algorithm: 'X25519-HKDF-SHA256-AES-256-GCM',
      ephemeral_public_key_b64: ephemeralPublicKey.toString('base64'),
      nonce_b64: nonce.toString('base64')
    };
    const aad = {
      format: 'bar-local-recovery-checkpoint-v1',
      version: 1,
      scope,
      package_id: packageId,
      sequence,
      exported_at: exportedAt,
      key_fingerprint: recipient.fingerprint,
      encryption
    };
    const contentKey = Buffer.from(hkdfSync('sha256', sharedSecret, scopeSalt,
      Buffer.from('bar-local-recovery-checkpoint-aes-256-gcm-v1', 'utf8'), 32));
    const plaintext = Buffer.from(stableJournalJson({ frames }), 'utf8');
    let ciphertext;
    let tag;
    try {
      const cipher = createCipheriv('aes-256-gcm', contentKey, nonce);
      cipher.setAAD(Buffer.from(stableJournalJson(aad), 'utf8'));
      ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      tag = cipher.getAuthTag();
    } finally {
      sharedSecret.fill(0);
      contentKey.fill(0);
      plaintext.fill(0);
    }
    const unsigned = {
      ...aad,
      encryption: { ...encryption, tag_b64: tag.toString('base64') },
      ciphertext_b64: ciphertext.toString('base64'),
      ciphertext_sha256: createHash('sha256').update(ciphertext).digest('hex')
    };
    const signature = signBytes(null, Buffer.from(stableJournalJson(unsigned), 'utf8'), privateKey).toString('base64');
    const envelope = { ...unsigned, signature_b64: signature };
    return {
      version: 1,
      scope,
      package_id: packageId,
      envelope,
      body_json: stableJournalJson({ checkpoint: envelope }),
      acknowledged_at: null
    };
  }

  async #runRecoveryCheckpointOnce() {
    if (!this.session || !this.client || this.restartRequired) return;
    if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('Windows secure storage is unavailable; the recovery checkpoint remains on this till.'), { code: 'SECURE_STORAGE_UNAVAILABLE' });
    }
    const scope = this.#currentCheckpointScope();
    let state = this.#readRecoveryCheckpointState();
    if (state && stableJournalJson(state.scope) !== stableJournalJson(scope)) {
      throw Object.assign(new Error('A saved checkpoint belongs to another Bar authority epoch. Preserve it; it will not be sent under a different scope.'), { code: 'RECOVERY_CHECKPOINT_SCOPE_MISMATCH' });
    }
    this.recoveryCheckpointState = state;
    if (state && !state.acknowledged_at) {
      const ack = /** @type {LegacyRecoveryCheckpointAckExpectedView} */ (await this.client.uploadRecoveryCheckpoint(state.envelope, state.body_json));
      state = { ...state, acknowledged_at: ack.checkpoint.acknowledged_at };
      this.#writeRecoveryCheckpointState(state);
    }
    const { frames, sequence } = this.#readCheckpointFrames();
    if (state && stableJournalJson(state.envelope.sequence) === stableJournalJson(sequence)) return;
    const next = await this.#createRecoveryCheckpoint(frames, sequence);
    // Save the signed ciphertext envelope before sending. A timeout can only
    // retry these exact bytes and package identity, including after restart.
    this.#writeRecoveryCheckpointState(next);
    const ack = /** @type {LegacyRecoveryCheckpointAckExpectedView} */ (await this.client.uploadRecoveryCheckpoint(next.envelope, next.body_json));
    this.#writeRecoveryCheckpointState({ ...next, acknowledged_at: ack.checkpoint.acknowledged_at });
  }

  #requireClient() {
    if (!this.client) throw this.profileError || Object.assign(new Error('No paired local Bar authority is configured.'), { code: 'WRONG_AUTHORITY' });
    return this.client;
  }

  close() {
    this.#stopRecoveryCheckpointRetry();
    if (this.client && this.client.transport) this.client.transport.close();
    this.client = null;
    this.session = null;
    this.journal = null;
  }
}
