// @ts-check
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
/** @typedef {{isEncryptionAvailable(): boolean, encryptString(text: string): Buffer, decryptString(data: Buffer): string}} Storage */
/** @param {Storage} storage */
export function journalProtection(storage) {
  return {
    /** @param {string} text */
    encrypt(text) {
      if (!storage.isEncryptionAvailable()) throw new Error('Secure storage is unavailable. Staff credentials were not saved or submitted.')
      return storage.encryptString(text).toString('base64')
    },
    /** @param {string} text */
    decrypt(text) {
      if (!storage.isEncryptionAvailable()) throw new Error('Secure storage is unavailable. Keep the original journal and recover this Windows profile.')
      return storage.decryptString(Buffer.from(text, 'base64'))
    }
  }
}

/**
 * @param {Record<string, unknown>} record
 * @param {{encrypt(text: string): string, decrypt(text: string): string}|null} protection
 */
export function encodeJournalRecord(record, protection) {
  const envelope = record.envelope !== null && typeof record.envelope === 'object' && !Array.isArray(record.envelope)
    ? /** @type {Record<string, unknown>} */ (record.envelope) : null
  const payload = envelope?.payload ?? record.payload
  if (payload && typeof payload === 'object' && ['pin', 'current_pin', 'new_pin'].some((field) => Object.hasOwn(payload, field))) {
    if (!protection) throw new Error('OS-protected journal storage is required before creating staff. No command was submitted.')
    // Keep only non-secret reconciliation identity outside OS-protected data.
    // A replacement can match a signed frame to the candidate ledger without
    // receiving a PIN or decrypting the original till's safeStorage payload.
    const protectedEnvelope = record.envelope !== null && typeof record.envelope === 'object' && !Array.isArray(record.envelope)
      ? /** @type {Record<string, unknown>} */ (record.envelope) : {}
    const journal_header = {
      version: record.version,
      revision: record.revision,
      authority_id: protectedEnvelope.authority_id,
      authority_epoch: protectedEnvelope.authority_epoch,
      business_id: protectedEnvelope.business_id,
      outlet_id: protectedEnvelope.outlet_id,
      device_id: protectedEnvelope.device_id,
      command: protectedEnvelope.command,
      payload_version: protectedEnvelope.payload_version,
      payload_hash: record.payload_hash,
      approval_hash: record.approval_hash,
      state: record.state
    }
    return JSON.stringify({ protected_journal_record: 1, operation_id: record.operation_id, journal_header, encrypted_record: protection.encrypt(JSON.stringify(record)) })
  }
  return JSON.stringify(record)
}

/** @param {Record<string, unknown>} record */
export function hasJournalSecret(record) {
  const envelope = record.envelope !== null && typeof record.envelope === 'object' && !Array.isArray(record.envelope)
    ? /** @type {Record<string, unknown>} */ (record.envelope) : null
  const payload = envelope?.payload ?? record.payload
  return payload !== null && typeof payload === 'object' && ['pin', 'current_pin', 'new_pin'].some((field) => Object.hasOwn(payload, field))
}

/**
 * Publish an encrypted replacement only after all original records validated.
 * A failed encrypt/write leaves the original journal and operation IDs intact.
 * @param {string} filePath
 * @param {Record<string, unknown>[]} records
 * @param {{encrypt(text: string): string, decrypt(text: string): string}|null} protection
 */
export function protectExistingJournal(filePath, records, protection) {
  if (!protection) throw new Error('OS-protected storage is required to secure the existing operation journal. Keep its original file.')
  const text = records.map(record => encodeJournalRecord(record, protection)).join('\n') + '\n'
  const staging = `${filePath}.protect-${randomUUID()}`
  let fd
  try {
    fd = openSync(staging, 'wx', 0o600)
    writeFileSync(fd, text, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(staging, filePath)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(staging) } catch {}
  }
}

/**
 * @param {Record<string, unknown>} record
 * @param {{encrypt(text: string): string, decrypt(text: string): string}|null} protection
 * @returns {Record<string, unknown>}
 */
export function decodeJournalRecord(record, protection) {
  if (record.protected_journal_record !== 1) return record
  if (!protection || typeof record.encrypted_record !== 'string') throw new Error('The protected operation journal cannot be opened. Keep its original file and recover secure storage.')
  const decoded = /** @type {unknown} */ (JSON.parse(protection.decrypt(record.encrypted_record)))
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('The protected journal record is invalid.')
  const value = /** @type {Record<string, unknown>} */ (decoded)
  if (value.operation_id !== record.operation_id) throw new Error('The protected journal record has an invalid operation identity.')
  const header = record.journal_header
  if (header !== undefined) {
    if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('The protected journal header is invalid.')
    const trusted = /** @type {Record<string, unknown>} */ (header)
    const envelope = value.envelope !== null && typeof value.envelope === 'object' && !Array.isArray(value.envelope)
      ? /** @type {Record<string, unknown>} */ (value.envelope) : {}
    for (const field of ['version', 'revision', 'payload_hash', 'approval_hash', 'state']) {
      if (value[field] !== trusted[field]) throw new Error(`The protected journal header does not match ${field}.`)
    }
    for (const field of ['authority_id', 'authority_epoch', 'business_id', 'outlet_id', 'device_id', 'command', 'payload_version']) {
      if (envelope[field] !== trusted[field]) throw new Error(`The protected journal header does not match ${field}.`)
    }
  }
  return value
}
