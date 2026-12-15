import { createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, randomBytes, randomUUID, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { RecoveryReplacementCandidate, ServiceConfig } from '../config.js'
import { signRecoveryReplacementCandidate } from '../config.js'
import { callFunction } from '../db.js'
import type { Pool } from '../pg.js'
import { decryptFile, loadEncryptionKey, verifyRestoredDatabase } from './backup.js'
import type { EncryptionKey } from './backup.js'
import { recoveryRoot, safeRecoveryPath, unlockRecoveryKeys, verifyRecoveryManifest } from './recovery.js'
import type { RecoveryManifest } from './recovery.js'
import { verifyWalArchiveFile } from './walArchive.js'
import type { ReplicationClient } from './replication.js'
import { promotionFenceReplayBarrierReached } from './witness.js'
import { validateCloudRecoveryAcknowledgement, validateCloudRecoveryManifest } from './cloudRecovery.js'
import type { CloudRecoveryDatabaseFileInventoryV1, CloudRecoveryEmbeddedFileRecordV1, CloudRecoveryLegacyBackupManifestRowV1 } from './cloudRecoveryAssetInventory.js'
import { digestCloudRecoveryLegacyBackupManifestRowsV1, validateCloudRecoveryDatabaseFileInventoryV1 } from './cloudRecoveryAssetInventory.js'

const { Client } = pg
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const WAL = /^(?:[0-9A-F]{24}|[0-9A-F]{8}\.history|[0-9A-F]{24}\.[0-9A-F]{8}\.backup)\.wal\.gcm$/i
const MAX_INVENTORY_BYTES = 32 * 1024 * 1024
const MAX_CHECKPOINT_CIPHERTEXT_BYTES = 20 * 1024 * 1024
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

function deriveOwnerRecoveryPublicKey(backupKeyHex: string, candidateId: string): { publicKeyPem: string; fingerprint: string } {
  if (!/^[0-9a-f]{64}$/i.test(backupKeyHex)) throw new Error('The owner recovery key did not derive a 256-bit backup key.')
  const secret = Buffer.from(backupKeyHex, 'hex')
  let seed: Buffer | null = null
  let privateDer: Buffer | null = null
  try {
    if (secret.length !== 32) throw new Error('The owner recovery key did not derive a 256-bit backup key.')
    seed = Buffer.from(hkdfSync('sha256', secret, Buffer.from(candidateId, 'utf8'), Buffer.from('bar-local-recovery-owner-ed25519-v1', 'utf8'), 32))
    privateDer = Buffer.concat([ED25519_PKCS8_SEED_PREFIX, seed])
    const privateKey = createPrivateKey({ key: privateDer, format: 'der', type: 'pkcs8' })
    const publicKey = createPublicKey(privateKey)
    return {
      publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      fingerprint: createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex')
    }
  } finally { secret.fill(0); seed?.fill(0); privateDer?.fill(0) }
}

export interface RecoveryKeyBundle {
  readonly version: number
  readonly algorithm: string
  readonly salt: string
  readonly nonce: string
  readonly ciphertext: string
  readonly tag: string
}

interface RecoverySetInventory {
  readonly version: 1
  readonly id: string
  readonly created_at: string
  readonly database: string
  readonly bases: readonly string[]
  readonly files: readonly { readonly path: string; readonly sha256: string; readonly bytes: number }[]
  readonly encrypted_keys_required_separately: true
  readonly restore_verified: false
  readonly independent_device_verified: false
  readonly signature: string
}

export interface OfflineCandidateImportRequest {
  readonly request_id: string
  readonly request_sha256: string
  readonly set_directory: string
  readonly key_bundle: RecoveryKeyBundle
  readonly passphrase: string
  readonly target_time: string
}

export interface OfflineCandidateImportResult {
  readonly candidate_id: string
  readonly candidate_instance_id: string
  readonly state: 'staged'
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly outlet_ids: readonly string[]
  readonly candidate_system_identifier: string
  readonly candidate_data_dir: string
  readonly candidate_port: number
  readonly verified_restore_point: string
  readonly external_assets: 'database_embedded_only' | 'unknown'
  readonly device_checkpoint_inventory: RecoverySnapshotDeviceCheckpointInventory
  readonly device_journals: 'unknown'
  readonly pending_operations: 'unknown'
  readonly activation_ready: false
  readonly blockers: readonly string[]
}

export interface OfflineTillFreshnessChallengeV1 {
  readonly format: 'bar-local-replacement-till-watermark-challenge'
  readonly version: 1
  readonly challenge_id: string
  readonly candidate_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly device_id: string
  readonly outlet_id: string
  readonly journal_key_fingerprint: string
  readonly provider_proof_sha256: string
  readonly final_primary_lsn: string
  readonly nonce: string
  readonly issued_at: string
  readonly expires_at: string
  /** Authenticates this challenge to the till using the separate recovery key. */
  readonly owner_signature: string
}

/** A checkpoint copied inside the recovered database is useful evidence of a
 * till journal as of that database snapshot. It is not evidence that the till
 * had no later frames, so this structure must never satisfy activation gates.
 */
export interface RecoverySnapshotDeviceCheckpointInventory {
  readonly status: 'available' | 'unavailable'
  readonly coverage: 'database_snapshot_only' | 'unknown'
  readonly expected_device_count: number | null
  readonly checkpointed_device_count: number | null
  readonly devices: readonly {
    readonly device_id: string
    readonly outlet_id: string
    readonly status: string
    readonly key_fingerprint: string | null
    readonly checkpoint: null | {
      readonly package_id: string
      readonly first_sequence: number
      readonly last_sequence: number
      readonly row_count: number
      readonly journal_sha256: string
      readonly ciphertext_sha256: string
      readonly exported_at: string
      readonly acknowledged_at: string
      readonly envelope_matches_row: true
      readonly ciphertext_digest_verified: true
      readonly registered_device_signature_verified: true
    }
  }[]
  readonly completeness_proven: false
  readonly reason: string
}

/** A specific missing proof that keeps external-file coverage unknown. */
interface EmbeddedCashupProofCoverage {
  readonly status: 'verified' | 'verified_empty' | 'unknown'
  readonly destination: 'postgresql_bar_local_cashup_proof_attachments_content' | 'unknown'
  readonly attachment_count: number
  readonly verified_attachment_count: number
  readonly inventory_sha256: string | null
  readonly records: readonly {
    readonly source: 'bar_local.cashup_proof_attachments.content'
    readonly attachment_id: string
    readonly business_id: string
    readonly outlet_id: string
    readonly cashup_id: string
    readonly original_file_name: string
    readonly mime_type: 'application/pdf' | 'image/jpeg' | 'image/png'
    readonly byte_count: number
    readonly sha256: string
    readonly restore_destination: 'postgresql_bar_local_cashup_proof_attachments_content'
    readonly database_content_verified: true
    readonly cashup_reference_verified: true
  }[]
  readonly unresolved_cashup_ids: readonly string[]
  readonly reason: string
}

export type RecoveryExternalAssetUnknownBlocker =
  | 'external_reference_columns_not_supported'
  | 'postgres_large_object_inventory_unavailable'
  | 'unmapped_postgresql_large_objects_present'
  | 'embedded_cashup_proof_rows_not_verified'
  | 'legacy_cashup_proof_reference_not_supported'
  | 'business_profile_unavailable'
  | 'business_profile_fields_not_supported'
  | 'embedded_logo_not_verified'
  | 'cloud_external_assets_retained_not_imported'
  | 'cloud_asset_inventory_missing_or_unknown'
  | 'cloud_embedded_export_manifest_inventory_mismatch'
  | 'cloud_legacy_backup_manifest_inventory_mismatch'

type CandidateExportManifestCoverage = {
  readonly status: 'verified' | 'unknown'
  readonly inventory_sha256: string | null
  readonly expected_count: number | null
  readonly restored_count: number | null
  readonly restore_destination: 'postgresql:bar_local.export_batches.manifest' | 'unknown'
  readonly restored_records: readonly CloudRecoveryEmbeddedFileRecordV1[]
  readonly reason: string
}

type CandidateLegacyBackupManifestCoverage = {
  readonly status: 'verified' | 'unknown'
  readonly disposition: 'verified_empty' | 'excluded_non_operational' | 'unknown'
  readonly expected_count: number | null
  readonly restored_count: number | null
  readonly expected_sha256: string | null
  readonly restored_sha256: string | null
  readonly restore_destination: 'postgresql:bar_local.backup_manifests' | 'unknown'
  readonly referenced_local_backup_copies: 'excluded_not_inspected_or_copied'
  readonly reason: string
}

type BankStatementRecordCoverage =
  | { readonly status: 'verified'; readonly import_count: number; readonly retained_line_count: number; readonly source_file_bytes: 'not_retained'; readonly restore_destination: 'postgresql_bar_local_bank_statement_imports_and_lines'; readonly records: readonly { readonly import_id: string; readonly business_id: string; readonly outlet_id: string; readonly bank_account_id: string; readonly imported_by: string; readonly operation_id: string; readonly statement_hash: string; readonly retained_line_count: number }[] }
  | { readonly status: 'unknown'; readonly import_count: number; readonly unbound_import_count: number; readonly retained_line_count: number; readonly source_file_bytes: 'not_retained'; readonly restore_destination: 'unknown'; readonly records: readonly [] }

type RecoveryExternalAssetCoverage =
  | {
      status: 'database_embedded_only'
      evidence: {
        readonly verification: 'verified_database_only'
        readonly schema_reference_columns: readonly []
        readonly database_embedded_file_columns?: readonly { readonly table: 'cashup_proof_attachments'; readonly column: 'file_name'; readonly bytes_in: 'cashup_proof_attachments.content' }[]
        readonly database_file_label_columns?: readonly { readonly table: 'bank_statement_imports'; readonly column: 'file_name'; readonly original_bytes_retained: false; readonly operational_records: 'bank_statement_lines_and_statement_hash' }[]
        readonly database_embedded_export_manifests?: CandidateExportManifestCoverage
        readonly database_legacy_backup_manifests?: CandidateLegacyBackupManifestCoverage
        readonly bank_statement_record_coverage?: BankStatementRecordCoverage
        readonly database_embedded_cashup_proofs: EmbeddedCashupProofCoverage
        readonly embedded_profile_asset: { readonly business_id: string; readonly record_id: string; readonly field: 'business.profile.logo_data_url'; readonly mime_type: 'image/png'; readonly original_file_name: 'not_retained'; readonly byte_count: number; readonly width: number; readonly height: number; readonly sha256: string; readonly restore_destination: 'bar_local.business.profile.logo_data_url' } | null
        readonly reason: string
      }
    }
  | {
      status: 'unknown'
      evidence: {
        readonly verification: 'unknown'
        readonly blocker: RecoveryExternalAssetUnknownBlocker
        readonly schema_reference_columns?: readonly { readonly table: string; readonly column: string }[]
        readonly database_embedded_file_columns?: readonly { readonly table: 'cashup_proof_attachments'; readonly column: 'file_name'; readonly bytes_in: 'cashup_proof_attachments.content' }[]
        readonly database_file_label_columns?: readonly { readonly table: 'bank_statement_imports'; readonly column: 'file_name'; readonly original_bytes_retained: false; readonly operational_records: 'bank_statement_lines_and_statement_hash' }[]
        readonly database_embedded_export_manifests?: CandidateExportManifestCoverage
        readonly database_legacy_backup_manifests?: CandidateLegacyBackupManifestCoverage
        readonly bank_statement_record_coverage?: BankStatementRecordCoverage
        readonly database_embedded_cashup_proofs?: EmbeddedCashupProofCoverage
        readonly embedded_profile_asset?: { readonly business_id: string; readonly record_id: string; readonly field: 'business.profile.logo_data_url'; readonly mime_type: 'image/png'; readonly original_file_name: 'not_retained'; readonly byte_count: number; readonly width: number; readonly height: number; readonly sha256: string; readonly restore_destination: 'bar_local.business.profile.logo_data_url' } | null
        readonly missing_contract?: readonly ('source_namespace' | 'source_reference_id' | 'authenticated_source_root' | 'candidate_destination_mapping' | 'complete_inventory_attestation')[]
        readonly unknown_profile_keys?: readonly string[]
        readonly cloud_asset_inventory?: {
          readonly status: 'verified' | 'unknown'
          readonly inventory_sha256: string | null
          readonly source_file_sha256: string
          readonly inventory: CloudRecoveryDatabaseFileInventoryV1 | null
          readonly reason: string
        }
        readonly retained_cloud_recovery?: {
          readonly package_id: string
          readonly recoverable_at: string
          readonly manifest_sha256: string
          readonly acknowledgement_id: string
          readonly asset_inventory_status: 'verified' | 'unknown'
          readonly asset_inventory_sha256: string | null
          readonly asset_inventory_source_sha256: string
          readonly objects: readonly { readonly object_id: string; readonly sha256: string; readonly bytes: number }[]
        }
        readonly reason: string
      }
    }

function externalAssetBlockers(coverage: RecoveryExternalAssetCoverage): string[] {
  if (coverage.status !== 'unknown') return []
  return [
    'external_asset_coverage_unknown',
    coverage.evidence.blocker === 'cloud_external_assets_retained_not_imported'
      ? 'cloud_external_assets_retained_not_imported'
      : `external_asset_${coverage.evidence.blocker}`
  ]
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function inspectEmbeddedCashupProofCoverage(
  client: InstanceType<typeof Client>,
  businessId: string
): Promise<EmbeddedCashupProofCoverage> {
  const unresolvedCashupIds = new Set<string>()
  const unknown = (reason: string, attachmentCount = 0, records: EmbeddedCashupProofCoverage['records'] = []): EmbeddedCashupProofCoverage => ({
    status: 'unknown', destination: 'unknown', attachment_count: attachmentCount,
    verified_attachment_count: records.length, inventory_sha256: null, records,
    unresolved_cashup_ids: [...unresolvedCashupIds].sort(), reason
  })
  try {
    const tableState = (await client.query(`SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema='bar_local' AND table_name='cashup_proof_attachments'
    ) AS available`)).rows[0]
    if (tableState?.available !== true) {
      const cashups = (await client.query(`SELECT id::text AS cashup_id, proof_refs
        FROM bar_local.cashups WHERE business_id=$1::uuid ORDER BY id LIMIT 250001`, [businessId])).rows as Array<Record<string, unknown>>
      if (cashups.length > 250000) return unknown('Cash-up proof references exceed the supported recovery inventory size.')
      let refsFound = false
      for (const cashup of cashups) {
        const id = String(cashup.cashup_id ?? '')
        if (!Array.isArray(cashup.proof_refs)) {
          unresolvedCashupIds.add(id)
          return unknown('An older cash-up proof reference is not a valid list and the attachment table is unavailable.')
        }
        if (cashup.proof_refs.length) { refsFound = true; unresolvedCashupIds.add(id) }
      }
      return refsFound
        ? unknown('The database contains legacy cash-up proof references, but no content table exists to verify or restore their files.')
        : {
            status: 'verified_empty', destination: 'unknown', attachment_count: 0,
            verified_attachment_count: 0, inventory_sha256: sha256(canonicalJson([])), records: [],
            unresolved_cashup_ids: [],
            reason: 'No cash-up proof references exist in this database snapshot.'
          }
    }

    const rows = (await client.query(`SELECT a.id::text AS attachment_id,
        a.business_id::text AS business_id, a.outlet_id::text AS outlet_id,
        a.cashup_id::text AS cashup_id, a.file_name, a.mime_type, a.byte_count,
        a.sha256, octet_length(a.content)::integer AS content_bytes,
        encode(sha256(a.content),'hex') AS content_sha256,
        c.id::text AS parent_cashup_id, c.business_id::text AS parent_business_id,
        c.outlet_id::text AS parent_outlet_id
      FROM bar_local.cashup_proof_attachments a
      LEFT JOIN bar_local.cashups c ON c.id=a.cashup_id
      WHERE a.business_id=$1::uuid OR c.business_id=$1::uuid
      ORDER BY a.id LIMIT 250001`, [businessId])).rows as Array<Record<string, unknown>>
    const cashups = (await client.query(`SELECT id::text AS cashup_id,
        business_id::text AS business_id, outlet_id::text AS outlet_id, proof_refs
      FROM bar_local.cashups WHERE business_id=$1::uuid ORDER BY id LIMIT 250001`, [businessId])).rows as Array<Record<string, unknown>>
    if (rows.length > 250000 || cashups.length > 250000) return unknown('Cash-up proof references exceed the supported recovery inventory size.', rows.length)

    const rowsById = new Map<string, Record<string, unknown>>()
    for (const row of rows) {
      const id = String(row.attachment_id ?? '')
      const parentCashupId = String(row.parent_cashup_id ?? '')
      if (!ID.test(id) || rowsById.has(id) || !ID.test(parentCashupId)
          || String(row.business_id) !== businessId || String(row.parent_business_id) !== businessId
          || String(row.outlet_id) !== String(row.parent_outlet_id)
          || String(row.cashup_id) !== parentCashupId) {
        if (ID.test(parentCashupId)) unresolvedCashupIds.add(parentCashupId)
        return unknown('A cash-up proof attachment is not bound to exactly one cash-up in the restored Bar scope.', rows.length)
      }
      const fileName = row.file_name
      const mime = row.mime_type
      const bytes = Number(row.byte_count)
      const digest = String(row.sha256 ?? '')
      if (typeof fileName !== 'string' || fileName.trim().length < 1 || fileName.length > 120
          || /[\x00-\x1f\x7f/\\]/.test(fileName)
          || !['application/pdf', 'image/jpeg', 'image/png'].includes(String(mime))
          || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 614400
          || Number(row.content_bytes) !== bytes || !/^[a-f0-9]{64}$/.test(digest)
          || row.content_sha256 !== digest) {
        unresolvedCashupIds.add(parentCashupId)
        return unknown('A cash-up proof attachment content length or SHA-256 does not match its stored metadata.', rows.length)
      }
      rowsById.set(id, row)
    }

    const referenceCounts = new Map<string, number>()
    const verifiedRows: EmbeddedCashupProofCoverage['records'][number][] = []
    for (const cashup of cashups) {
      const cashupId = String(cashup.cashup_id ?? '')
      if (!ID.test(cashupId) || String(cashup.business_id) !== businessId || !ID.test(String(cashup.outlet_id ?? ''))
          || !Array.isArray(cashup.proof_refs)) {
        if (ID.test(cashupId)) unresolvedCashupIds.add(cashupId)
        return unknown('A cash-up proof_refs value is not a valid scoped JSON array.', rows.length, verifiedRows)
      }
      for (const refValue of cashup.proof_refs) {
        if (!isRecord(refValue) || !Object.prototype.hasOwnProperty.call(refValue, 'attachment_id')) {
          unresolvedCashupIds.add(cashupId)
          return unknown('A legacy or untyped cash-up proof reference has no exact PostgreSQL attachment record mapping.', rows.length, verifiedRows)
        }
        const refKeys = ['attachment_id', 'byte_count', 'file_name', 'mime_type', 'sha256'].sort()
        if (Object.keys(refValue).sort().join('|') !== refKeys.join('|')) {
          unresolvedCashupIds.add(cashupId)
          return unknown('A cash-up attachment reference contains unsupported fields and cannot be mapped safely.', rows.length, verifiedRows)
        }
        const attachmentId = String(refValue.attachment_id ?? '')
        const attachment = rowsById.get(attachmentId)
        if (!attachment || String(attachment.cashup_id) !== cashupId
            || String(attachment.business_id) !== businessId || String(attachment.outlet_id) !== String(cashup.outlet_id)
            || refValue.file_name !== attachment.file_name || refValue.mime_type !== attachment.mime_type
            || Number(refValue.byte_count) !== Number(attachment.byte_count) || refValue.sha256 !== attachment.sha256) {
          unresolvedCashupIds.add(cashupId)
          return unknown('A cash-up proof_refs entry does not match one exact scoped attachment ID, filename, type, size and digest.', rows.length, verifiedRows)
        }
        const count = (referenceCounts.get(attachmentId) ?? 0) + 1
        referenceCounts.set(attachmentId, count)
        if (count > 1) {
          unresolvedCashupIds.add(cashupId)
          return unknown('A cash-up attachment is referenced more than once; preserve the database and keep recovery blocked.', rows.length, verifiedRows)
        }
      }
    }

    for (const [attachmentId, row] of rowsById) {
      if (referenceCounts.get(attachmentId) !== 1) {
        const cashupId = String(row.cashup_id)
        unresolvedCashupIds.add(cashupId)
        return unknown('A stored cash-up proof attachment is missing its unique matching cashup.proof_refs entry.', rows.length, verifiedRows)
      }
      verifiedRows.push({
        source: 'bar_local.cashup_proof_attachments.content',
        attachment_id: attachmentId,
        business_id: String(row.business_id),
        outlet_id: String(row.outlet_id),
        cashup_id: String(row.cashup_id),
        original_file_name: String(row.file_name),
        mime_type: String(row.mime_type) as 'application/pdf' | 'image/jpeg' | 'image/png',
        byte_count: Number(row.byte_count),
        sha256: String(row.sha256),
        restore_destination: 'postgresql_bar_local_cashup_proof_attachments_content',
        database_content_verified: true,
        cashup_reference_verified: true
      })
    }
    verifiedRows.sort((left, right) => left.attachment_id.localeCompare(right.attachment_id))
    const inventorySha = sha256(canonicalJson(verifiedRows))
    return {
      status: verifiedRows.length ? 'verified' : 'verified_empty',
      destination: 'postgresql_bar_local_cashup_proof_attachments_content',
      attachment_count: rows.length,
      verified_attachment_count: verifiedRows.length,
      inventory_sha256: inventorySha,
      records: verifiedRows,
      unresolved_cashup_ids: [],
      reason: verifiedRows.length
        ? 'Every cash-up proof bytea value matches its stored byte count and SHA-256 and is referenced exactly once by its scoped Bar cash-up. The recovery destination is the PostgreSQL attachment row, not an external file path.'
        : 'The PostgreSQL cash-up proof attachment table is present and no cash-up proof files are referenced.'
    }
  } catch {
    return unknown('The restored database could not provide a complete, internally consistent cash-up proof attachment inventory.')
  }
}

async function fsyncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try { handle = await open(directory, 'r'); await handle.sync() }
  catch { /* Directory fsync is unavailable on some Windows filesystems. */ }
  finally { await handle?.close().catch(() => {}) }
}

/** Persist an append-only recovery proof before any marker can refer to it. */
async function writeDurableRecoveryProof(filePath: string, bytes: Buffer): Promise<void> {
  const handle = await open(filePath, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fsyncDirectory(path.dirname(filePath))
}

function backupKeyMaterial(keys: ReturnType<typeof unlockRecoveryKeys>): EncryptionKey {
  const material = Buffer.from(keys.backup_key, 'hex')
  return {
    material,
    kdf: keys.backup_key_kdf,
    fingerprint: createHash('sha256').update(Buffer.concat([Buffer.from('bar-local-backup-key-v1\0'), material])).digest('hex').slice(0, 32)
  }
}

async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const body = await readFile(file)
  return { sha256: sha256(body), bytes: body.length }
}

function assertRegularUnlinked(info: Awaited<ReturnType<typeof lstat>>, label: string, directory = false): void {
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) throw new Error(`${label} must be a regular ${directory ? 'directory' : 'file'}, not a link or special file.`)
}

/**
 * Prove the asset model currently represented by this restored Bar schema.
 * Any unsupported external-file-like schema field, invalid database-backed
 * cash-up proof, or unrecognized profile key keeps the result unknown. The
 * embedded files are the PNG data URL in business.profile (migration 0164),
 * cash-up proof bytea rows (migration 0192), and export-batch manifests only
 * when their exact records match the authenticated cloud asset inventory.
 */
async function inspectCloudEmbeddedExportManifestInventory(
  client: InstanceType<typeof Client>,
  businessId: string,
  inventory: CloudRecoveryDatabaseFileInventoryV1
): Promise<CandidateExportManifestCoverage> {
  const expected = inventory.embedded_export_manifests
  const base = {
    inventory_sha256: inventory.inventory_sha256,
    expected_count: expected.length,
    restore_destination: 'unknown' as const
  }
  try {
    const rows = (await client.query(`SELECT b.batch_id::text AS record_id,
        b.business_id::text AS business_id, b.outlet_id::text AS outlet_id,
        b.authority_id::text AS authority_id, b.authority_epoch::bigint::text AS authority_epoch,
        b.file_name, b.manifest_hash AS sha256,
        octet_length(convert_to(bar_local.canonical_jsonb_text(b.manifest), 'UTF8'))::int AS bytes,
        bar_local.sha256_hex(bar_local.canonical_jsonb_text(b.manifest)) AS calculated_sha256,
        b.manifest->>'schema' AS manifest_schema, b.manifest->>'schema_version' AS manifest_schema_version,
        b.manifest->>'batch_id' AS manifest_batch_id, b.manifest->>'business_id' AS manifest_business_id,
        b.manifest->>'outlet_id' AS manifest_outlet_id, b.manifest->>'authority_id' AS manifest_authority_id,
        b.manifest->>'authority_epoch' AS manifest_authority_epoch,
        outlet.business_id::text AS outlet_business_id
      FROM bar_local.export_batches b
      LEFT JOIN bar_local.outlets outlet ON outlet.id=b.outlet_id
      ORDER BY b.batch_id LIMIT 25001`)).rows as Array<Record<string, unknown>>
    if (rows.length > 25000) {
      return { ...base, status: 'unknown', restored_count: rows.length, restored_records: [],
        reason: 'The restored export-batch inventory exceeds the supported bound; the cloud asset inventory cannot be matched completely.' }
    }
    const restored: CloudRecoveryEmbeddedFileRecordV1[] = []
    let malformed = false
    for (const row of rows) {
      const recordId = String(row.record_id ?? '')
      const rowBusinessId = String(row.business_id ?? '')
      const outletId = String(row.outlet_id ?? '')
      const authorityId = String(row.authority_id ?? '')
      const authorityEpoch = Number(row.authority_epoch)
      const bytes = Number(row.bytes)
      const hash = String(row.sha256 ?? '')
      const calculatedHash = String(row.calculated_sha256 ?? '')
      const fileName = String(row.file_name ?? '')
      if (!ID.test(recordId) || rowBusinessId !== businessId || !ID.test(outletId)
          || row.outlet_business_id !== businessId || !ID.test(authorityId)
          || authorityId !== inventory.authority_id || authorityEpoch !== inventory.authority_epoch
          || !Number.isSafeInteger(bytes) || bytes < 1 || !/^[a-f0-9]{64}$/.test(hash)
          || calculatedHash !== hash
          || fileName !== `bar-export-${recordId}.json` || /[\\/\x00-\x1f\x7f]/.test(fileName)
          || row.manifest_schema !== 'bar-local-export-bundle' || Number(row.manifest_schema_version) !== 1
          || row.manifest_batch_id !== recordId || row.manifest_business_id !== businessId
          || row.manifest_outlet_id !== outletId || row.manifest_authority_id !== authorityId
          || Number(row.manifest_authority_epoch) !== authorityEpoch) {
        malformed = true
        continue
      }
      restored.push({ source: 'bar_local.export_batches.manifest', record_id: recordId,
        business_id: rowBusinessId, outlet_id: outletId, authority_id: authorityId,
        authority_epoch: authorityEpoch, bytes, sha256: hash,
        destination: 'postgresql:bar_local.export_batches.manifest' })
    }
    const expectedSorted = [...expected].sort((left, right) => left.record_id.localeCompare(right.record_id))
    const restoredSorted = [...restored].sort((left, right) => left.record_id.localeCompare(right.record_id))
    const exact = !malformed && rows.length === expectedSorted.length
      && restoredSorted.length === rows.length && stableJson(restoredSorted) === stableJson(expectedSorted)
    if (!exact) {
      return { ...base, status: 'unknown', restored_count: rows.length, restored_records: restoredSorted,
        reason: 'The restored Bar export-batch records do not exactly match the owner-authorized inventory by record ID, scope, size, content hash, and PostgreSQL destination.' }
    }
    return { ...base, status: 'verified', restored_count: rows.length,
      restore_destination: 'postgresql:bar_local.export_batches.manifest', restored_records: restoredSorted,
      reason: 'Every restored export-batch manifest exactly matches the owner-authorized cloud asset inventory and its Bar outlet destination.' }
  } catch {
    return { ...base, status: 'unknown', restored_count: null, restored_records: [],
      reason: 'The restored database could not provide a complete, verifiable export-batch manifest inventory.' }
  }
}

async function inspectLegacyBackupManifestCoverage(
  client: InstanceType<typeof Client>,
  inventory: CloudRecoveryDatabaseFileInventoryV1
): Promise<CandidateLegacyBackupManifestCoverage> {
  const expectedCount = inventory.legacy_backup_manifest_count
  const expectedSha256 = inventory.legacy_backup_manifest_sha256
  const disposition = inventory.legacy_backup_manifest_disposition
  const expectedShapeValid = inventory.status === 'verified'
    && Number.isSafeInteger(expectedCount) && Number(expectedCount) >= 0 && Number(expectedCount) <= 25_000
    && typeof expectedSha256 === 'string' && /^[a-f0-9]{64}$/.test(expectedSha256)
    && disposition === (expectedCount === 0 ? 'verified_empty' : 'excluded_non_operational')
  const unknown = (restoredCount: number | null, restoredSha256: string | null, reason: string): CandidateLegacyBackupManifestCoverage => ({
    status: 'unknown', disposition: 'unknown',
    expected_count: Number.isSafeInteger(expectedCount) && Number(expectedCount) >= 0 ? Number(expectedCount) : null,
    restored_count: restoredCount,
    expected_sha256: typeof expectedSha256 === 'string' && /^[a-f0-9]{64}$/.test(expectedSha256) ? expectedSha256 : null,
    restored_sha256: restoredSha256,
    restore_destination: 'unknown',
    referenced_local_backup_copies: 'excluded_not_inspected_or_copied',
    reason
  })
  if (!expectedShapeValid) {
    return unknown(null, null,
      'The authenticated cloud inventory has a missing or malformed legacy backup-manifest count, digest, or disposition; replacement activation remains blocked.')
  }
  try {
    const table = (await client.query("SELECT to_regclass('bar_local.backup_manifests') IS NOT NULL AS available")).rows[0]
    if (table?.available !== true) {
      return unknown(null, null,
        'The restored database does not contain the legacy backup-manifest registry required by the authenticated cloud inventory.')
    }
    // The legacy registry is PostgreSQL metadata. file_name is fetched only as
    // one signed digest field; it is never interpreted as a path or opened.
    // Referenced local backup copies are historical and non-operational, so
    // they remain explicitly excluded from the restore package.
    const rows = (await client.query(`SELECT id::text AS id, kind, file_name, file_hash,
        from_sequence::text AS from_sequence, to_sequence::text AS to_sequence,
        CASE WHEN verified_at IS NULL THEN NULL ELSE to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS verified_at_utc,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc
      FROM bar_local.backup_manifests ORDER BY id LIMIT 25001`)).rows as Array<Record<string, unknown>>
    if (rows.length > 25_000) {
      return unknown(rows.length, null,
        'The restored legacy backup-manifest registry exceeds the supported signed inventory bound; count and digest coverage remain unknown.')
    }
    const rowsHaveSignedTupleTypes = rows.every(row => typeof row.id === 'string'
      && typeof row.kind === 'string' && typeof row.file_name === 'string' && typeof row.file_hash === 'string'
      && (row.from_sequence === null || typeof row.from_sequence === 'string')
      && (row.to_sequence === null || typeof row.to_sequence === 'string')
      && (row.verified_at_utc === null || typeof row.verified_at_utc === 'string')
      && typeof row.created_at_utc === 'string')
    if (!rowsHaveSignedTupleTypes) {
      return unknown(rows.length, null,
        'The restored legacy backup-manifest rows contain missing or malformed signed metadata; replacement activation remains blocked.')
    }
    const tuples: CloudRecoveryLegacyBackupManifestRowV1[] = rows.map(row => ({
      id: row.id as string, kind: row.kind as string, file_name: row.file_name as string,
      file_hash: row.file_hash as string,
      from_sequence: row.from_sequence as string | null,
      to_sequence: row.to_sequence as string | null,
      verified_at_utc: row.verified_at_utc as string | null,
      created_at_utc: row.created_at_utc as string
    }))
    const restoredSha256 = digestCloudRecoveryLegacyBackupManifestRowsV1(tuples)
    const actualCount = rows.length
    const expectedDisposition = expectedCount === 0 ? 'verified_empty' : 'excluded_non_operational'
    if (restoredSha256 === null || actualCount !== expectedCount || restoredSha256 !== expectedSha256
        || disposition !== expectedDisposition) {
      return unknown(actualCount, restoredSha256,
        'The restored legacy backup-manifest row count or canonical metadata digest differs from the authenticated cloud inventory; replacement activation remains blocked.')
    }
    return {
      status: 'verified', disposition, expected_count: expectedCount, restored_count: actualCount,
      expected_sha256: expectedSha256, restored_sha256: restoredSha256,
      restore_destination: 'postgresql:bar_local.backup_manifests',
      referenced_local_backup_copies: 'excluded_not_inspected_or_copied',
      reason: expectedCount === 0
        ? 'The authenticated inventory and restored Bar database both confirm an empty legacy backup-manifest registry. Referenced local backup copies are outside this operational restore and were not inspected or copied.'
        : `The authenticated inventory and restored Bar database match ${actualCount} historical backup-manifest metadata rows by canonical digest. These rows are non-operational PostgreSQL metadata; referenced local backup copies are outside this restore and were not inspected or copied.`
    }
  } catch {
    return unknown(null, null,
      'The restored database could not verify the legacy backup-manifest registry count and canonical metadata digest against the authenticated cloud inventory.')
  }
}

async function inspectEmbeddedAssetCoverage(
  client: InstanceType<typeof Client>,
  businessId: string,
  cloudRecoveryEvidence: RetainedCloudRecoveryEvidence | null = null
): Promise<RecoveryExternalAssetCoverage> {
  const embeddedCashupProofs = await inspectEmbeddedCashupProofCoverage(client, businessId)
  const detectedFileColumns = (await client.query(`SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema='bar_local'
      AND (column_name ~* '(file|path|uri|url|asset|attachment|image|media|storage|bucket|object_key)'
        OR data_type IN ('bytea','oid'))
      AND NOT (table_name='business' AND column_name='profile')
    ORDER BY table_name, column_name`)).rows
  // Cash-up proof attachments store their bytes in `content bytea` in the
  // selected PostgreSQL base. Their `file_name` is display metadata, not an
  // external path. Do not make every post-0192 database look like it has an
  // unresolved external file solely because that metadata column exists.
  const embeddedFileColumns = detectedFileColumns
    .filter(row => row.table_name === 'cashup_proof_attachments' && row.column_name === 'file_name')
    .map(() => ({ table: 'cashup_proof_attachments' as const, column: 'file_name' as const, bytes_in: 'cashup_proof_attachments.content' as const }))
  const cloudInventory = cloudRecoveryEvidence?.asset_inventory_status === 'verified'
    ? cloudRecoveryEvidence.asset_inventory : null
  const exportManifestCoverage: CandidateExportManifestCoverage = cloudInventory
    ? await inspectCloudEmbeddedExportManifestInventory(client, businessId, cloudInventory)
    : {
      status: 'unknown',
      inventory_sha256: cloudRecoveryEvidence?.asset_inventory?.inventory_sha256 ?? null,
      expected_count: cloudRecoveryEvidence?.asset_inventory?.embedded_export_manifests.length ?? null,
      restored_count: null,
      restore_destination: 'unknown',
      restored_records: [],
      reason: cloudRecoveryEvidence?.asset_inventory_reason
        || 'No authenticated cloud asset inventory is available to bind file-like export records to this Bar.'
    }
  const legacyBackupManifestCoverage = cloudInventory
    ? await inspectLegacyBackupManifestCoverage(client, cloudInventory)
    : null
  const bankStatementFileLabels = detectedFileColumns
    .filter(row => row.table_name === 'bank_statement_imports' && row.column_name === 'file_name')
    .map(() => ({ table: 'bank_statement_imports' as const, column: 'file_name' as const,
      original_bytes_retained: false as const, operational_records: 'bank_statement_lines_and_statement_hash' as const }))
  const refColumns = detectedFileColumns.filter(row =>
    !(row.table_name === 'cashup_proof_attachments' && row.column_name === 'file_name')
      && !(row.table_name === 'cashup_proof_attachments' && row.column_name === 'content'
        && embeddedCashupProofs.status !== 'unknown')
      && !(row.table_name === 'bank_statement_imports' && row.column_name === 'file_name')
      && !(cloudInventory && exportManifestCoverage.status === 'verified'
        && row.table_name === 'export_batches' && row.column_name === 'file_name')
      && !(legacyBackupManifestCoverage?.status === 'verified'
        && row.table_name === 'backup_manifests' && row.column_name === 'file_name'))
  let bankStatementRecordCoverage: BankStatementRecordCoverage | undefined
  if (bankStatementFileLabels.length) {
    const rows = (await client.query(`SELECT i.id::text AS import_id,
        i.business_id::text AS business_id, i.outlet_id::text AS outlet_id,
        i.bank_account_id::text AS bank_account_id, i.imported_by::text AS imported_by,
        i.import_operation_id::text AS operation_id, i.statement_hash,
        count(line.id)::int AS import_line_count,
        (a.id IS NOT NULL AND o.operation_id IS NOT NULL AND s.id IS NOT NULL AND outlet.id IS NOT NULL) AS binding_verified
      FROM bar_local.bank_statement_imports i
      LEFT JOIN bar_local.bank_accounts a ON a.id=i.bank_account_id AND a.business_id=i.business_id AND a.outlet_id=i.outlet_id
      LEFT JOIN bar_local.operations o ON o.operation_id=i.import_operation_id AND o.business_id=i.business_id
      LEFT JOIN bar_local.staff s ON s.id=i.imported_by AND s.business_id=i.business_id
      LEFT JOIN bar_local.outlets outlet ON outlet.id=i.outlet_id AND outlet.business_id=i.business_id
      LEFT JOIN bar_local.bank_statement_lines line ON line.import_operation_id=i.import_operation_id
        AND line.business_id=i.business_id AND line.outlet_id=i.outlet_id
        AND line.bank_account_id=i.bank_account_id AND line.imported_by=i.imported_by
      WHERE i.business_id=$1::uuid
      GROUP BY i.id,a.id,o.operation_id,s.id,outlet.id ORDER BY i.id LIMIT 250001`, [businessId])).rows as Array<Record<string, unknown>>
    const lineTotalResult = (await client.query(`SELECT count(*)::int AS retained_line_count
      FROM bar_local.bank_statement_lines WHERE business_id=$1::uuid`, [businessId])).rows[0] as Record<string, unknown> | undefined
    const retainedLineCount = Number(lineTotalResult?.retained_line_count)
    const importCount = rows.length
    const records = rows.map(row => ({
      import_id: String(row.import_id ?? ''), business_id: String(row.business_id ?? ''),
      outlet_id: String(row.outlet_id ?? ''), bank_account_id: String(row.bank_account_id ?? ''),
      imported_by: String(row.imported_by ?? ''), operation_id: String(row.operation_id ?? ''),
      statement_hash: String(row.statement_hash ?? ''), retained_line_count: Number(row.import_line_count)
    }))
    const recordBindingsValid = rows.length <= 250000 && rows.every((row, index) => {
      const record = records[index]!
      return row.binding_verified === true && ID.test(record.import_id) && record.business_id === businessId
        && ID.test(record.outlet_id) && ID.test(record.bank_account_id) && ID.test(record.imported_by)
        && ID.test(record.operation_id) && /^[a-f0-9]{64}$/.test(record.statement_hash)
        && Number.isSafeInteger(record.retained_line_count) && record.retained_line_count >= 0
    })
    const mappedLineCount = records.reduce((sum, record) => sum + record.retained_line_count, 0)
    if (!Number.isSafeInteger(retainedLineCount) || retainedLineCount < 0
      || !recordBindingsValid || mappedLineCount !== retainedLineCount) {
      const unboundImportCount = rows.filter(row => row.binding_verified !== true).length
      return { status: 'unknown', evidence: {
        verification: 'unknown', blocker: 'external_reference_columns_not_supported',
        schema_reference_columns: [], database_embedded_file_columns: embeddedFileColumns,
        database_file_label_columns: bankStatementFileLabels,
        bank_statement_record_coverage: { status: 'unknown', import_count: Number.isSafeInteger(importCount) ? importCount : 0,
          unbound_import_count: unboundImportCount, retained_line_count: Number.isSafeInteger(retainedLineCount) ? retainedLineCount : 0,
          source_file_bytes: 'not_retained', restore_destination: 'unknown', records: [] },
        database_embedded_cashup_proofs: embeddedCashupProofs,
        missing_contract: ['complete_inventory_attestation'],
        reason: 'Bank statement imports and line rows do not form a complete one-to-one scoped recovery inventory. A missing import, outlet/account/operator/operation binding or unmatched line prevents restore from claiming complete file coverage.'
      } }
    }
    bankStatementRecordCoverage = { status: 'verified', import_count: importCount,
      retained_line_count: retainedLineCount, source_file_bytes: 'not_retained',
      restore_destination: 'postgresql_bar_local_bank_statement_imports_and_lines', records }
  }
  if (embeddedCashupProofs.status === 'unknown') {
    return {
      status: 'unknown',
      evidence: {
        verification: 'unknown',
        blocker: 'embedded_cashup_proof_rows_not_verified',
        database_embedded_file_columns: embeddedFileColumns,
        database_file_label_columns: bankStatementFileLabels,
        bank_statement_record_coverage: bankStatementRecordCoverage,
        database_embedded_cashup_proofs: embeddedCashupProofs,
        reason: embeddedCashupProofs.reason
      }
    }
  }
  const profileRow = (await client.query('SELECT profile FROM bar_local.business WHERE id=$1::uuid', [businessId])).rows[0]
  if (!profileRow || !profileRow.profile || typeof profileRow.profile !== 'object' || Array.isArray(profileRow.profile)) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'business_profile_unavailable',
      database_embedded_file_columns: embeddedFileColumns,
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      reason: 'The restored business profile could not be checked for embedded asset coverage.'
    } }
  }
  const profile = profileRow.profile as Record<string, unknown>
  const allowedProfileKeys = new Set(['company_name', 'address', 'city', 'country', 'phone', 'email', 'website', 'vat_number', 'logo_data_url'])
  const unknownProfileKeys = Object.keys(profile).filter(key => !allowedProfileKeys.has(key))
  if (unknownProfileKeys.length > 0) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'business_profile_fields_not_supported',
      database_embedded_file_columns: embeddedFileColumns,
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      unknown_profile_keys: unknownProfileKeys,
      reason: 'The restored business profile contains fields outside the verified embedded-profile contract.'
    } }
  }
  const logo = profile.logo_data_url
  let logoBytes: Buffer | null = null
  if (logo !== undefined && logo !== null && logo !== ''
    && (typeof logo !== 'string' || logo.length > 174786
      || !/^data:image\/png;base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(logo))) {
    return { status: 'unknown', evidence: {
      verification: 'unknown',
      blocker: 'embedded_logo_not_verified',
      database_embedded_file_columns: embeddedFileColumns,
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      reason: 'The restored logo is not a verified embedded PNG data URL.'
    } }
  }
  if (typeof logo === 'string' && logo !== '') {
    const encoded = logo.slice('data:image/png;base64,'.length)
    logoBytes = Buffer.from(encoded, 'base64')
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const headerValid = logoBytes.length >= 33
      && logoBytes.length <= 131072
      && logoBytes.readUInt32BE(8) === 13
      && logoBytes.toString('ascii', 12, 16) === 'IHDR'
      && logoBytes[24] === 8
      && (logoBytes[25] === 2 || logoBytes[25] === 6)
      && logoBytes[26] === 0 && logoBytes[27] === 0 && logoBytes[28] === 0
      && logoBytes.readUInt32BE(16) >= 1 && logoBytes.readUInt32BE(16) <= 1024
      && logoBytes.readUInt32BE(20) >= 1 && logoBytes.readUInt32BE(20) <= 1024
      && logoBytes.readUInt32BE(16) * logoBytes.readUInt32BE(20) <= 1_000_000
    if (!headerValid || logoBytes.toString('base64') !== encoded
      || !logoBytes.subarray(0, pngSignature.length).equals(pngSignature)) {
      return { status: 'unknown', evidence: {
        verification: 'unknown',
        blocker: 'embedded_logo_not_verified',
        database_embedded_file_columns: embeddedFileColumns,
        database_file_label_columns: bankStatementFileLabels,
        bank_statement_record_coverage: bankStatementRecordCoverage,
        database_embedded_cashup_proofs: embeddedCashupProofs,
        reason: 'The restored logo data URL does not contain canonical Base64-encoded PNG bytes.'
      } }
    }
  }
  const embeddedProfileAsset = logo && logoBytes ? {
    business_id: businessId,
    record_id: businessId,
    field: 'business.profile.logo_data_url' as const,
    mime_type: 'image/png' as const,
    original_file_name: 'not_retained' as const,
    byte_count: logoBytes.length,
    width: logoBytes.readUInt32BE(16),
    height: logoBytes.readUInt32BE(20),
    sha256: sha256(logoBytes),
    restore_destination: 'bar_local.business.profile.logo_data_url' as const
  } : null
  const cloudAssetInventoryEvidence = cloudRecoveryEvidence ? {
    status: cloudRecoveryEvidence.asset_inventory_status,
    inventory_sha256: cloudRecoveryEvidence.asset_inventory?.inventory_sha256 ?? null,
    source_file_sha256: cloudRecoveryEvidence.asset_inventory_source_sha256,
    inventory: cloudRecoveryEvidence.asset_inventory,
    reason: cloudRecoveryEvidence.asset_inventory_reason
  } : undefined
  if (cloudRecoveryEvidence && cloudRecoveryEvidence.asset_inventory_status !== 'verified') {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'cloud_asset_inventory_missing_or_unknown',
      schema_reference_columns: refColumns.map(row => ({ table: String(row.table_name), column: String(row.column_name) })),
      database_embedded_file_columns: embeddedFileColumns,
      database_embedded_export_manifests: exportManifestCoverage,
      ...(legacyBackupManifestCoverage ? { database_legacy_backup_manifests: legacyBackupManifestCoverage } : {}),
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      cloud_asset_inventory: cloudAssetInventoryEvidence,
      reason: `${cloudRecoveryEvidence.asset_inventory_reason} Embedded cash-up proofs and the logo were inspected, but overall file coverage stays unknown.`
    } }
  }
  if (cloudRecoveryEvidence && exportManifestCoverage.status !== 'verified') {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'cloud_embedded_export_manifest_inventory_mismatch',
      schema_reference_columns: refColumns.map(row => ({ table: String(row.table_name), column: String(row.column_name) })),
      database_embedded_file_columns: embeddedFileColumns,
      database_embedded_export_manifests: exportManifestCoverage,
      ...(legacyBackupManifestCoverage ? { database_legacy_backup_manifests: legacyBackupManifestCoverage } : {}),
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      cloud_asset_inventory: cloudAssetInventoryEvidence,
      reason: exportManifestCoverage.reason
    } }
  }
  if (cloudRecoveryEvidence && legacyBackupManifestCoverage?.status !== 'verified') {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'cloud_legacy_backup_manifest_inventory_mismatch',
      schema_reference_columns: refColumns.map(row => ({ table: String(row.table_name), column: String(row.column_name) })),
      database_embedded_file_columns: embeddedFileColumns,
      database_embedded_export_manifests: exportManifestCoverage,
      database_legacy_backup_manifests: legacyBackupManifestCoverage ?? {
        status: 'unknown', disposition: 'unknown', expected_count: null, restored_count: null,
        expected_sha256: null, restored_sha256: null, restore_destination: 'unknown',
        referenced_local_backup_copies: 'excluded_not_inspected_or_copied',
        reason: 'The signed cloud asset inventory is unavailable.'
      },
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      cloud_asset_inventory: cloudAssetInventoryEvidence,
      reason: legacyBackupManifestCoverage?.reason || 'The restored legacy backup-manifest registry could not be verified.'
    } }
  }
  if (refColumns.length > 0) {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'external_reference_columns_not_supported',
      schema_reference_columns: refColumns.map(row => ({ table: String(row.table_name), column: String(row.column_name) })),
      database_embedded_file_columns: embeddedFileColumns,
      database_embedded_export_manifests: exportManifestCoverage,
      ...(legacyBackupManifestCoverage ? { database_legacy_backup_manifests: legacyBackupManifestCoverage } : {}),
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      cloud_asset_inventory: cloudAssetInventoryEvidence,
      missing_contract: [
        'source_namespace', 'source_reference_id', 'authenticated_source_root',
        'candidate_destination_mapping', 'complete_inventory_attestation'
      ],
      reason: 'The restored schema has unsupported file-like references. The listed cloud export manifests were checked separately, but every remaining file column still needs an authenticated Bar record mapping and exact restore destination.'
    } }
  }
  let largeObjectExists: boolean | null = null
  try {
    const largeObjectRows = (await client.query(`SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_largeobject_metadata LIMIT 1
    ) AS exists`)).rows as Array<Record<string, unknown>>
    if (largeObjectRows.length === 1 && typeof largeObjectRows[0]?.exists === 'boolean') {
      largeObjectExists = largeObjectRows[0].exists
    }
  } catch { largeObjectExists = null }
  if (largeObjectExists === null) {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'postgres_large_object_inventory_unavailable',
      schema_reference_columns: [],
      database_embedded_file_columns: embeddedFileColumns,
      database_file_label_columns: bankStatementFileLabels,
      database_embedded_export_manifests: exportManifestCoverage,
      ...(legacyBackupManifestCoverage ? { database_legacy_backup_manifests: legacyBackupManifestCoverage } : {}),
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      missing_contract: ['source_namespace','source_reference_id','authenticated_source_root','candidate_destination_mapping','complete_inventory_attestation'],
      reason: 'The restored database could not verify PostgreSQL large-object storage. File recovery coverage remains unknown.'
    } }
  }
  if (largeObjectExists) {
    return { status: 'unknown', evidence: {
      verification: 'unknown', blocker: 'unmapped_postgresql_large_objects_present',
      schema_reference_columns: [{ table: 'pg_catalog', column: 'pg_largeobject_metadata' }],
      database_embedded_file_columns: embeddedFileColumns,
      database_file_label_columns: bankStatementFileLabels,
      database_embedded_export_manifests: exportManifestCoverage,
      ...(legacyBackupManifestCoverage ? { database_legacy_backup_manifests: legacyBackupManifestCoverage } : {}),
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      missing_contract: ['source_namespace','source_reference_id','authenticated_source_root','candidate_destination_mapping','complete_inventory_attestation'],
      reason: 'The restored database contains PostgreSQL large objects with no authenticated Bar record mapping or safe restore destination. Preserve the candidate and keep activation blocked.'
    } }
  }
  return {
    status: 'database_embedded_only',
    evidence: {
      verification: 'verified_database_only',
      schema_reference_columns: [],
      database_embedded_file_columns: embeddedFileColumns,
      ...(cloudRecoveryEvidence ? {
        database_embedded_export_manifests: exportManifestCoverage,
        database_legacy_backup_manifests: legacyBackupManifestCoverage as CandidateLegacyBackupManifestCoverage
      } : {}),
      database_file_label_columns: bankStatementFileLabels,
      bank_statement_record_coverage: bankStatementRecordCoverage,
      database_embedded_cashup_proofs: embeddedCashupProofs,
      embedded_profile_asset: embeddedProfileAsset,
      reason: bankStatementFileLabels.length
        ? 'The restored Bar schema has no unsupported external-file references. The business logo and cash-up proof files have verified PostgreSQL destinations. Bank statement file names are display metadata only: imported lines and the statement hash are stored in PostgreSQL, while original CSV bytes are not retained and are not claimed as restorable.'
        : 'The restored Bar schema has no unsupported external-file references. The business logo and cash-up proof files have verified PostgreSQL destinations.'
    }
  }
}

function assertDistinctDirectories(candidate: string, protectedPaths: readonly string[]): void {
  const childOf = (parent: string, child: string) => {
    const relative = path.relative(path.resolve(parent), path.resolve(child))
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  }
  for (const protectedPath of protectedPaths) {
    if (childOf(candidate, protectedPath) || childOf(protectedPath, candidate)) {
      throw new Error('The replacement candidate must be separate and non-nested from the current PostgreSQL data, backup, copy and restore-drill directories.')
    }
  }
}

async function chooseLoopbackPort(avoid: readonly number[]): Promise<number> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer()
      server.unref()
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        const selected = typeof address === 'object' && address ? address.port : 0
        server.close(error => error ? reject(error) : resolve(selected))
      })
    })
    if (Number.isInteger(port) && port >= 1024 && !avoid.includes(port)) return port
  }
  throw new Error('A distinct loopback PostgreSQL port could not be reserved. No recovery files were changed.')
}

function quoteCommand(value: string): string {
  if (!value || /[%!"&|<>^\r\n]/.test(value)) throw new Error('Recovery tool paths contain unsupported command characters.')
  return `"${value.replaceAll('\\', '/')}"`
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

async function runTool(command: string, args: readonly string[], timeoutMs: number, outputFile?: string): Promise<void> {
  const output = outputFile ? await open(outputFile, 'a', 0o600) : null
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command, [...args], {
        env: { ...process.env },
        stdio: ['ignore', output?.fd ?? 'ignore', output?.fd ?? 'ignore'],
        windowsHide: true
      })
      let settled = false
      const finish = (error: Error | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => {
        child.kill()
        finish(new Error(`Recovery tool ${path.basename(command)} exceeded its ${Math.ceil(timeoutMs / 1000)} second limit.`))
      }, timeoutMs)
      timer.unref?.()
      child.once('error', error => finish(new Error(`Recovery tool ${path.basename(command)} could not start: ${error.message}`)))
      child.once('close', code => finish(code === 0 ? null : new Error(`Recovery tool ${path.basename(command)} exited with code ${code ?? 'unknown'}.`)))
    })
  } finally {
    await output?.close()
  }
}

function unavailableSnapshotCheckpoints(reason: string): RecoverySnapshotDeviceCheckpointInventory {
  return {
    status: 'unavailable',
    coverage: 'unknown',
    expected_device_count: null,
    checkpointed_device_count: null,
    devices: [],
    completeness_proven: false,
    reason
  }
}

/** Read checkpoint metadata preserved by the selected base backup. This is
 * deliberately labelled snapshot-only: a device can have written more
 * journal frames after the backup, and neither a row nor its timestamp proves
 * that the restored snapshot contains the till's latest watermark.
 */
async function inspectSnapshotDeviceCheckpoints(
  client: InstanceType<typeof Client>,
  businessId: string,
  authorityId: string,
  authorityEpoch: number
): Promise<RecoverySnapshotDeviceCheckpointInventory> {
  try {
    const migration = (await client.query(`SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema='bar_local' AND table_name='device_recovery_checkpoints'
    ) AS available`)).rows[0]
    if (migration?.available !== true) {
      return unavailableSnapshotCheckpoints('The selected backup predates the encrypted till-checkpoint table. No checkpoint inventory is available for this database snapshot.')
    }
    const rows = (await client.query(`SELECT d.id::text AS device_id, d.outlet_id::text AS outlet_id,
        d.status, d.journal_public_key, d.journal_public_key_fingerprint,
        c.package_id::text AS package_id, c.first_sequence, c.last_sequence, c.row_count,
        c.journal_sha256, c.ciphertext_sha256, c.exported_at, c.acknowledged_at, c.envelope
      FROM bar_local.devices d
      LEFT JOIN LATERAL (
        SELECT checkpoint.* FROM bar_local.device_recovery_checkpoints checkpoint
        WHERE checkpoint.business_id=d.business_id AND checkpoint.authority_id=$2::uuid
          AND checkpoint.authority_epoch=$3::bigint AND checkpoint.device_id=d.id
        ORDER BY checkpoint.last_sequence DESC, checkpoint.acknowledged_at DESC
        LIMIT 1
      ) c ON true
      WHERE d.business_id=$1::uuid
      ORDER BY d.id`, [businessId, authorityId, authorityEpoch])).rows as Array<Record<string, unknown>>

    const devices: RecoverySnapshotDeviceCheckpointInventory['devices'][number][] = []
    let checkpointedDeviceCount = 0
    for (const row of rows) {
      const deviceId = String(row.device_id ?? '')
      const outletId = String(row.outlet_id ?? '')
      const deviceStatus = String(row.status ?? '')
      const keyFingerprint = typeof row.journal_public_key_fingerprint === 'string'
        && /^[a-f0-9]{64}$/.test(row.journal_public_key_fingerprint)
        ? row.journal_public_key_fingerprint : null
      if (!ID.test(deviceId) || !ID.test(outletId) || !['active', 'revoked'].includes(deviceStatus)) {
        throw new Error('The recovered device registry contains an unsupported identity or status.')
      }
      if (row.package_id === null || row.package_id === undefined) {
        devices.push({ device_id: deviceId, outlet_id: outletId, status: deviceStatus, key_fingerprint: keyFingerprint, checkpoint: null })
        continue
      }
      const packageId = String(row.package_id)
      const firstSequence = Number(row.first_sequence)
      const lastSequence = Number(row.last_sequence)
      const rowCount = Number(row.row_count)
      const journalSha256 = String(row.journal_sha256 ?? '')
      const ciphertextSha256 = String(row.ciphertext_sha256 ?? '')
      const exportedAt = row.exported_at instanceof Date ? row.exported_at.toISOString() : String(row.exported_at ?? '')
      const acknowledgedAt = row.acknowledged_at instanceof Date ? row.acknowledged_at.toISOString() : String(row.acknowledged_at ?? '')
      const envelope = row.envelope && typeof row.envelope === 'object' && !Array.isArray(row.envelope)
        ? row.envelope as Record<string, unknown> : null
      const scope = envelope?.scope && typeof envelope.scope === 'object' && !Array.isArray(envelope.scope)
        ? envelope.scope as Record<string, unknown> : null
      const sequence = envelope?.sequence && typeof envelope.sequence === 'object' && !Array.isArray(envelope.sequence)
        ? envelope.sequence as Record<string, unknown> : null
      const envelopeMatchesRow = ID.test(packageId)
        && Number.isSafeInteger(firstSequence) && Number.isSafeInteger(lastSequence) && Number.isSafeInteger(rowCount)
        && rowCount >= 0 && rowCount <= 20000
        && firstSequence === (rowCount === 0 ? 0 : 1) && lastSequence === rowCount
        && /^[a-f0-9]{64}$/.test(journalSha256) && /^[a-f0-9]{64}$/.test(ciphertextSha256)
        && keyFingerprint !== null && Number.isFinite(Date.parse(exportedAt)) && Number.isFinite(Date.parse(acknowledgedAt))
        && envelope?.format === 'bar-local-recovery-checkpoint-v1' && envelope.version === 1
        && envelope.package_id === packageId && envelope.key_fingerprint === keyFingerprint
        && envelope.ciphertext_sha256 === ciphertextSha256
        && scope?.business_id === businessId && scope.authority_id === authorityId
        && Number(scope.authority_epoch) === authorityEpoch && scope.outlet_id === outletId && scope.device_id === deviceId
        && Number(sequence?.first) === firstSequence && Number(sequence?.last) === lastSequence
        && Number(sequence?.row_count) === rowCount && sequence?.log_sha256 === journalSha256
        && envelope.exported_at === exportedAt
      if (!envelopeMatchesRow) throw new Error('A recovered till checkpoint does not match its stored identity, scope or watermark.')
      const ciphertextB64 = envelope?.ciphertext_b64
      const signatureB64 = envelope?.signature_b64
      if (typeof ciphertextB64 !== 'string' || typeof signatureB64 !== 'string'
          || ciphertextB64.length > 27_962_028
          || !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertextB64)
          || !/^[A-Za-z0-9+/]{86}==$/.test(signatureB64)) {
        throw new Error('A recovered till checkpoint has an invalid ciphertext or signature encoding.')
      }
      const ciphertext = Buffer.from(ciphertextB64, 'base64')
      const signature = Buffer.from(signatureB64, 'base64')
      if (!ciphertext.length || ciphertext.length > MAX_CHECKPOINT_CIPHERTEXT_BYTES
          || ciphertext.toString('base64') !== ciphertextB64 || signature.length !== 64
          || signature.toString('base64') !== signatureB64
          || createHash('sha256').update(ciphertext).digest('hex') !== ciphertextSha256) {
        throw new Error('A recovered till checkpoint ciphertext digest does not match its signed envelope.')
      }
      if (typeof row.journal_public_key !== 'string' || !row.journal_public_key.trim()) {
        throw new Error('A recovered till checkpoint has no registered signing key to verify its signature.')
      }
      const registeredKey = createPublicKey(row.journal_public_key)
      if (registeredKey.asymmetricKeyType !== 'ed25519'
          || createHash('sha256').update(registeredKey.export({ format: 'der', type: 'spki' })).digest('hex') !== keyFingerprint) {
        throw new Error('A recovered till checkpoint signing key does not match the registered device fingerprint.')
      }
      const unsignedEnvelope = { ...envelope }
      delete unsignedEnvelope.signature_b64
      if (!verifySignature(null, Buffer.from(canonicalJson(unsignedEnvelope), 'utf8'), registeredKey, signature)) {
        throw new Error('A recovered till checkpoint signature is invalid for the registered device key.')
      }
      checkpointedDeviceCount += 1
      devices.push({
        device_id: deviceId,
        outlet_id: outletId,
        status: deviceStatus,
        key_fingerprint: keyFingerprint,
        checkpoint: {
          package_id: packageId,
          first_sequence: firstSequence,
          last_sequence: lastSequence,
          row_count: rowCount,
          journal_sha256: journalSha256,
          ciphertext_sha256: ciphertextSha256,
          exported_at: exportedAt,
          acknowledged_at: acknowledgedAt,
          envelope_matches_row: true,
          ciphertext_digest_verified: true,
          registered_device_signature_verified: true
        }
      })
    }
    return {
      status: 'available',
      coverage: 'database_snapshot_only',
      expected_device_count: devices.length,
      checkpointed_device_count: checkpointedDeviceCount,
      devices,
      completeness_proven: false,
      reason: 'This is the checkpoint inventory captured inside the selected database backup. It does not prove any till has no later offline journal frames; source till packages and independent latest-watermark evidence are still required before activation.'
    }
  } catch {
    return unavailableSnapshotCheckpoints('The selected database snapshot did not provide a complete, internally consistent till-checkpoint inventory. Preserve the source tills and keep replacement activation blocked.')
  }
}

async function connectCandidate(port: number, database: string, user: string): Promise<InstanceType<typeof Client>> {
  const client = new Client({ host: '127.0.0.1', port, database, user, connectionTimeoutMillis: 2500, statement_timeout: 60000, application_name: 'bar-local-offline-recovery-candidate' })
  await client.connect()
  return client
}

async function waitForPausedCandidate(port: number, database: string, deadline: number): Promise<InstanceType<typeof Client>> {
  let lastError: unknown = null
  while (Date.now() < deadline) {
    let client: InstanceType<typeof Client> | null = null
    try {
      client = await connectCandidate(port, database, 'bar_local_migrator')
      const row = (await client.query("SELECT current_setting('data_directory') AS data_directory, current_setting('port')::int AS port, current_setting('transaction_read_only') AS read_only, pg_is_in_recovery() AS in_recovery, pg_get_wal_replay_pause_state() AS pause_state")).rows[0]
      if (row?.in_recovery === true && row.pause_state === 'paused' && row.read_only === 'on' && Number(row.port) === port) return client
      await client.end()
      client = null
    } catch (error) {
      lastError = error
      await client?.end().catch(() => {})
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`The isolated replacement database did not reach a paused read-only recovery point: ${lastError instanceof Error ? lastError.message : 'recovery target or WAL chain is unavailable.'}`)
}

async function readAuthenticatedInventory(setDirectory: string, key: EncryptionKey): Promise<{ inventory: RecoverySetInventory; raw: Buffer; entries: Map<string, { path: string; sha256: string; bytes: number }> }> {
  const setRoot = path.resolve(setDirectory)
  const rootInfo = await lstat(setRoot)
  assertRegularUnlinked(rootInfo, 'Offline recovery-set root', true)
  if ((await realpath(setRoot)).toLowerCase() !== setRoot.toLowerCase()) throw new Error('Offline recovery-set root resolves through a link; import is refused.')
  const inventoryPath = path.join(setRoot, 'recovery-set.json')
  const inventoryInfo = await lstat(inventoryPath)
  assertRegularUnlinked(inventoryInfo, 'Offline recovery-set inventory')
  if (inventoryInfo.size > MAX_INVENTORY_BYTES) throw new Error('Offline recovery-set inventory exceeds the supported size.')
  const raw = await readFile(inventoryPath)
  const value: unknown = JSON.parse(raw.toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Offline recovery-set inventory has an invalid shape.')
  const record = value as Record<string, unknown>
  const expectedKeys = ['version', 'id', 'created_at', 'database', 'bases', 'files', 'encrypted_keys_required_separately', 'restore_verified', 'independent_device_verified', 'signature'].sort()
  if (Object.keys(record).sort().join('|') !== expectedKeys.join('|')
    || record.version !== 1 || typeof record.id !== 'string' || !ID.test(record.id)
    || typeof record.created_at !== 'string' || !Number.isFinite(Date.parse(record.created_at))
    || typeof record.database !== 'string' || !/^bar_local(?:_|$)/.test(record.database)
    || !Array.isArray(record.bases) || record.bases.length < 1 || record.bases.length > 1000
    || record.bases.some(id => typeof id !== 'string' || !ID.test(id))
    || new Set(record.bases).size !== record.bases.length
    || !Array.isArray(record.files) || record.files.length < 1 || record.files.length > 500000
    || record.encrypted_keys_required_separately !== true || record.restore_verified !== false
    || record.independent_device_verified !== false || typeof record.signature !== 'string' || !/^[a-f0-9]{64}$/.test(record.signature)) {
    throw new Error('Offline recovery-set inventory is malformed or uses an unsupported format.')
  }
  const expected = createHmac('sha256', key.material).update(JSON.stringify({ ...record, signature: '' })).digest('hex')
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(record.signature))) throw new Error('Offline recovery-set inventory authentication failed. Keep the source unchanged.')
  const entries = new Map<string, { path: string; sha256: string; bytes: number }>()
  for (const rawEntry of record.files) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) throw new Error('Offline recovery-set file entry is malformed.')
    const entry = rawEntry as Record<string, unknown>
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 1 || entries.has(entry.path)) throw new Error('Offline recovery-set file inventory contains an invalid or repeated path.')
    safeRecoveryPath(setRoot, entry.path)
    entries.set(entry.path, { path: entry.path, sha256: entry.sha256, bytes: Number(entry.bytes) })
  }
  for (const [relative, expectedEntry] of entries) {
    const absolute = safeRecoveryPath(setRoot, relative)
    const info = await lstat(absolute)
    assertRegularUnlinked(info, 'Offline recovery-set member')
    if (!(await realpath(absolute)).toLowerCase().startsWith(setRoot.toLowerCase() + path.sep)) throw new Error('Offline recovery-set member escaped its authenticated folder.')
    const actual = await hashFile(absolute)
    if (actual.sha256 !== expectedEntry.sha256 || actual.bytes !== expectedEntry.bytes) throw new Error(`Offline recovery-set member failed its authenticated digest: ${relative}`)
  }
  return { inventory: record as unknown as RecoverySetInventory, raw, entries }
}

function findInventoryPath(entries: Map<string, { path: string; sha256: string; bytes: number }>, expected: string): string {
  const entry = entries.get(expected)
  if (!entry) throw new Error(`The authenticated recovery-set inventory is missing ${expected}.`)
  return entry.path
}

type RetainedCloudArtifactKind = 'external_asset' | 'device_journal' | 'pending_operations'

interface RetainedCloudRecoveryEvidence {
  readonly package_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly database_name: string
  readonly postgres_major: number
  readonly system_identifier: string
  readonly recoverable_at: string
  readonly manifest_sha256: string
  readonly manifest_signature_verified: true
  readonly authority_key_fingerprint: string
  readonly acknowledgement_id: string
  readonly asset_inventory_status: 'verified' | 'unknown'
  readonly asset_inventory: CloudRecoveryDatabaseFileInventoryV1 | null
  readonly asset_inventory_source_sha256: string
  readonly asset_inventory_reason: string
  readonly artifact_reconciliation: 'not_started'
  readonly artifact_groups: Readonly<Record<RetainedCloudArtifactKind, {
    readonly coverage: 'complete' | 'verified_empty'
    readonly objects: readonly { readonly object_id: string; readonly relative_path: string; readonly sha256: string; readonly bytes: number }[]
    readonly state: 'retained_encrypted_not_reconciled'
  }>>
}

/**
 * Revalidate cloud provenance carried into a recovery set and retain its
 * signed object identities in the candidate evidence. Retention proves only
 * that the ciphertext arrived intact; it does not import external files or
 * reconcile till/pending-operation state.
 */
async function inspectRetainedCloudRecoveryEvidence(
  setRoot: string,
  inventory: RecoverySetInventory,
  entries: Map<string, { path: string; sha256: string; bytes: number }>
): Promise<RetainedCloudRecoveryEvidence | null> {
  const sourceEntry = entries.get('cloud-source.json')
  const artifactEntries = [...entries.keys()].filter(relative => relative.startsWith('cloud-artifacts/'))
  if (!sourceEntry) {
    if (artifactEntries.length) throw new Error('Encrypted cloud artifact objects are present without their authenticated source manifest. Preserve the recovery set; candidate evidence is incomplete.')
    return null
  }
  const sourcePath = safeRecoveryPath(setRoot, sourceEntry.path)
  const source: unknown = JSON.parse(await readFile(sourcePath, 'utf8'))
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('The retained cloud recovery source manifest is malformed; preserve the recovery set.')
  const record = source as Record<string, unknown>
  const sourceKeys = [
    'version', 'package_id', 'scope', 'manifest', 'manifest_signature_b64',
    'authority_public_key_b64', 'authority_key_fingerprint', 'acknowledgement', 'owner_link_trust'
  ].sort()
  const sourceKeysWithInventory = [...sourceKeys, 'asset_inventory'].sort()
  const actualSourceKeys = Object.keys(record).sort().join('|')
  if (![sourceKeys.join('|'), sourceKeysWithInventory.join('|')].includes(actualSourceKeys) || record.version !== 1
    || typeof record.package_id !== 'string' || !ID.test(record.package_id)) {
    throw new Error('The retained cloud recovery source manifest has an unsupported shape; preserve the recovery set.')
  }
  const scope = record.scope
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('The retained cloud recovery source scope is malformed; preserve the recovery set.')
  const cloudScope = scope as Record<string, unknown>
  if (Object.keys(cloudScope).sort().join('|') !== ['business_id', 'authority_id', 'authority_epoch'].sort().join('|')
    || typeof cloudScope.business_id !== 'string' || !ID.test(cloudScope.business_id)
    || typeof cloudScope.authority_id !== 'string' || !ID.test(cloudScope.authority_id)
    || !Number.isSafeInteger(cloudScope.authority_epoch) || Number(cloudScope.authority_epoch) < 0) {
    throw new Error('The retained cloud recovery source does not contain a valid Bar authority scope; preserve the recovery set.')
  }
  const expectedScope = {
    business_id: cloudScope.business_id,
    authority_id: cloudScope.authority_id,
    authority_epoch: Number(cloudScope.authority_epoch)
  }
  const manifest = validateCloudRecoveryManifest(record.manifest, expectedScope)
  if (!manifest || manifest.package_id !== record.package_id || manifest.package_id !== inventory.id
    || manifest.database_name !== inventory.database) {
    throw new Error('The retained cloud recovery manifest does not match its package, scope or database identity; preserve the recovery set.')
  }
  const sourceHasInventory = Object.hasOwn(record, 'asset_inventory')
  const assetInventory: CloudRecoveryDatabaseFileInventoryV1 | null = sourceHasInventory
    && validateCloudRecoveryDatabaseFileInventoryV1(record.asset_inventory, expectedScope)
    ? record.asset_inventory as CloudRecoveryDatabaseFileInventoryV1
    : null
  const assetInventoryStatus = assetInventory
    && assetInventory.external_assets === manifest.external_assets
    ? 'verified' as const : 'unknown' as const
  const assetInventoryReason = assetInventoryStatus === 'verified'
    ? 'The offline recovery-set HMAC covers the exact scope-validated cloud asset inventory.'
    : !sourceHasInventory
      ? 'The cloud package predates the authenticated asset inventory; file coverage remains unknown and candidate activation is blocked.'
      : !assetInventory
        ? 'The retained cloud asset inventory is missing required fields, has an unknown status, or does not match the signed Bar scope.'
        : 'The asset inventory coverage differs from the signed cloud package coverage.'
  const trust = record.owner_link_trust
  if (!trust || typeof trust !== 'object' || Array.isArray(trust)) throw new Error('The retained cloud recovery package has no owner-pinned signer evidence; preserve it and keep the candidate blocked.')
  const trustRecord = trust as Record<string, unknown>
  if (Object.keys(trustRecord).sort().join('|') !== ['authority_public_key_b64', 'authority_key_fingerprint'].sort().join('|')
    || trustRecord.authority_public_key_b64 !== record.authority_public_key_b64
    || trustRecord.authority_key_fingerprint !== record.authority_key_fingerprint
    || typeof record.authority_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(record.authority_key_fingerprint)
    || typeof record.authority_public_key_b64 !== 'string' || typeof record.manifest_signature_b64 !== 'string') {
    throw new Error('The retained cloud manifest signer differs from the owner-pinned recovery authority; preserve the set and keep the candidate blocked.')
  }
  const publicBytes = Buffer.from(record.authority_public_key_b64, 'base64')
  const signatureBytes = Buffer.from(record.manifest_signature_b64, 'base64')
  if (publicBytes.length !== 32 || signatureBytes.length !== 64
    || publicBytes.toString('base64') !== record.authority_public_key_b64
    || signatureBytes.toString('base64') !== record.manifest_signature_b64
    || createHash('sha256').update(publicBytes).digest('hex') !== record.authority_key_fingerprint) {
    throw new Error('The retained cloud manifest signer or signature encoding is invalid; preserve the set and keep the candidate blocked.')
  }
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicBytes]),
    format: 'der', type: 'spki'
  })
  const manifestDigest = createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
  if (publicKey.asymmetricKeyType !== 'ed25519'
    || !verifySignature(null, Buffer.from(canonicalJson(manifest), 'utf8'), publicKey, signatureBytes)) {
    throw new Error('The retained cloud manifest signature is invalid; preserve the set and keep the candidate blocked.')
  }
  const acknowledgement = validateCloudRecoveryAcknowledgement(record.acknowledgement, manifest, manifestDigest)
  if (!acknowledgement) throw new Error('The retained receiver acknowledgement does not confirm this exact signed cloud manifest and object set; preserve the candidate as blocked.')

  const kinds: readonly RetainedCloudArtifactKind[] = ['external_asset', 'device_journal', 'pending_operations']
  const groups = {} as Record<RetainedCloudArtifactKind, RetainedCloudRecoveryEvidence['artifact_groups'][RetainedCloudArtifactKind]>
  const expectedArtifactPaths = new Set<string>()
  for (const kind of kinds) {
    const coverage = manifest[kind === 'device_journal' ? 'device_journals' : kind === 'pending_operations' ? 'pending_operations' : 'external_assets']
    const objects = manifest.objects.filter(object => object.kind === kind)
    const retained = objects.map(object => {
      const relativePath = `cloud-artifacts/${kind}/${object.object_id}.enc`
      const entry = entries.get(relativePath)
      if (!entry || entry.sha256 !== object.sha256 || entry.bytes !== object.bytes) {
        throw new Error(`The authenticated recovery set is missing the exact signed ${kind} ciphertext object ${object.object_id}.`)
      }
      expectedArtifactPaths.add(relativePath)
      return { object_id: object.object_id, relative_path: relativePath, sha256: object.sha256, bytes: object.bytes }
    })
    if ((coverage === 'verified_empty' && retained.length !== 0) || (coverage === 'complete' && retained.length === 0)) {
      throw new Error(`The signed cloud ${kind} coverage does not match its retained object set; preserve the recovery set.`)
    }
    groups[kind] = {
      coverage,
      objects: retained,
      state: 'retained_encrypted_not_reconciled'
    }
  }
  if (artifactEntries.length !== expectedArtifactPaths.size || artifactEntries.some(relative => !expectedArtifactPaths.has(relative))) {
    throw new Error('The authenticated recovery set contains an unexpected, duplicate or unmanifested cloud artifact object; preserve it and keep the candidate blocked.')
  }
  return {
    package_id: manifest.package_id,
    business_id: manifest.business_id,
    authority_id: manifest.authority_id,
    authority_epoch: manifest.authority_epoch,
    database_name: manifest.database_name,
    postgres_major: manifest.postgres_major,
    system_identifier: manifest.system_identifier,
    recoverable_at: manifest.recoverable_at,
    manifest_sha256: manifestDigest,
    manifest_signature_verified: true,
    authority_key_fingerprint: String(record.authority_key_fingerprint),
    acknowledgement_id: acknowledgement.acknowledgement_id,
    asset_inventory_status: assetInventoryStatus,
    asset_inventory: assetInventory,
    asset_inventory_source_sha256: sourceEntry.sha256,
    asset_inventory_reason: assetInventoryReason,
    artifact_reconciliation: 'not_started',
    artifact_groups: groups
  }
}

/** Import and replay an offline recovery set into a new, loopback-only
 * candidate cluster. The result remains paused/read-only; no writer or till
 * routes are enabled here. Device journals and external assets stay unknown
 * unless separate authenticated source contracts prove their coverage. */
export async function stageOfflineRecoveryCandidate(config: ServiceConfig, request: OfflineCandidateImportRequest): Promise<OfflineCandidateImportResult> {
  if (!ID.test(request.request_id) || !/^[a-f0-9]{64}$/.test(request.request_sha256)) throw new Error('The offline recovery import request identity is invalid.')
  if (config.training) throw new Error('Practice mode cannot stage a real Bar recovery candidate.')
  if (!config.setupSecret || config.setupSecret.length < 32) throw new Error('A protected local setup secret of at least 32 characters is required to authenticate a candidate manifest.')
  if (!config.backup.pgBin || !config.backup.pgCtl) throw new Error('The bundled PostgreSQL recovery tools are not configured on this replacement computer.')
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(request.target_time)
    || !Number.isFinite(Date.parse(request.target_time)) || Date.parse(request.target_time) > Date.now()) {
    throw new Error('Choose a past recovery time with an explicit timezone.')
  }
  const keys = unlockRecoveryKeys(request.key_bundle, request.passphrase)
  const backupKey = backupKeyMaterial(keys)
  const walKey = Buffer.from(keys.wal_key, 'hex')
  const { inventory, raw: inventoryBytes, entries } = await readAuthenticatedInventory(request.set_directory, backupKey)
  const setRoot = path.resolve(request.set_directory)
  const cloudRecoveryEvidence = await inspectRetainedCloudRecoveryEvidence(setRoot, inventory, entries)
  if (cloudRecoveryEvidence && Date.parse(request.target_time) > Date.parse(cloudRecoveryEvidence.recoverable_at)) {
    throw new Error('The requested restore time is later than the exact signed cloud package’s confirmed recoverable point. Choose an earlier time or a later acknowledged package.')
  }
  const packageManifests: RecoveryManifest[] = []
  for (const baseId of inventory.bases) {
    const relative = `physical-recovery/${baseId}/manifest.json`
    const manifestPath = safeRecoveryPath(setRoot, findInventoryPath(entries, relative))
    const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(`Recovery base ${baseId} has an invalid manifest.`)
    verifyRecoveryManifest(manifest as RecoveryManifest, backupKey)
    const typed = manifest as RecoveryManifest
    if (typed.id !== baseId || typed.database !== inventory.database) throw new Error(`Recovery base ${baseId} does not match the authenticated set identity.`)
    for (const file of typed.files) {
      const expectedPath = `physical-recovery/${baseId}/${file.encrypted}`
      const entry = entries.get(expectedPath)
      if (!entry || entry.sha256 !== file.sha256 || entry.bytes !== file.bytes) throw new Error(`Recovery base ${baseId} is missing a matching encrypted member for ${file.path}.`)
    }
    packageManifests.push(typed)
  }
  const selected = [...packageManifests].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
  if (!selected || Date.parse(request.target_time) < Date.parse(selected.created_at)) throw new Error('The requested restore point predates the latest complete base in this recovery set. Select a base that covers the chosen time.')
  const walEntries = [...entries.values()].filter(entry => entry.path.startsWith('wal/') && WAL.test(path.posix.basename(entry.path)))
  if (!walEntries.length) throw new Error('This recovery set has no authenticated WAL chain. It cannot produce a verified replacement restore point.')
  const recoveryRootPath = recoveryRoot(config)
  const markerPath = config.recovery?.replacementCandidateStateFile ?? path.join(recoveryRootPath, 'replacement-candidate.json')
  if (await lstat(markerPath).then(() => true, () => false)) throw new Error('A staged recovery candidate already exists. Preserve it and inspect its status before starting another import.')
  const candidateId = randomUUID()
  const ownerRecoveryKey = deriveOwnerRecoveryPublicKey(keys.backup_key, candidateId)
  const candidateInstanceId = `offline-${randomUUID()}`
  const candidateRoot = path.resolve(path.dirname(config.backup.dir), 'replacement-candidates')
  const candidateDataDir = path.join(candidateRoot, candidateId, 'data')
  const protectedPaths = [config.replication.pgDataDir, config.backup.dir, config.backup.drillRoot,
    ...(config.backup.copyToDir ? [config.backup.copyToDir] : []), setRoot]
  assertDistinctDirectories(candidateDataDir, protectedPaths)
  const candidatePort = await chooseLoopbackPort([config.db.port, config.http.port])
  const keyRoot = path.join(recoveryRootPath, 'keys')
  const backupKeyFile = path.join(keyRoot, `${candidateId}.backup.key`)
  const walKeyFile = path.join(keyRoot, `${candidateId}.wal.key`)
  let clusterStarted = false
  let candidateClient: InstanceType<typeof Client> | null = null
  const startedAt = new Date().toISOString()
  await mkdir(path.dirname(markerPath), { recursive: true, mode: 0o700 })
  if (await lstat(markerPath).then(() => true, () => false)) throw new Error('A recovery candidate was staged concurrently. Preserve both records and have an administrator inspect them.')
  await mkdir(path.dirname(candidateDataDir), { recursive: true, mode: 0o700 })
  await mkdir(candidateDataDir, { recursive: false, mode: 0o700 })
  await mkdir(keyRoot, { recursive: true, mode: 0o700 })
  const backupKeyText = keys.backup_key_kdf === 'raw' ? keys.backup_key : `scrypt:${keys.backup_key}`
  await writeFile(backupKeyFile, `${backupKeyText}\n`, { flag: 'wx', mode: 0o600 })
  await writeFile(walKeyFile, `${keys.wal_key}\n`, { flag: 'wx', mode: 0o600 })
  try {
    for (const directory of selected.directories) await mkdir(safeRecoveryPath(candidateDataDir, directory), { recursive: true, mode: 0o700 })
    const packageRoot = path.join(setRoot, 'physical-recovery', selected.id)
    const canonicalPackage = (await realpath(packageRoot)).toLowerCase()
    for (const file of selected.files) {
      const source = safeRecoveryPath(packageRoot, file.encrypted)
      if (!(await realpath(source)).toLowerCase().startsWith(canonicalPackage + path.sep)) throw new Error('A recovery package member escaped its authenticated directory.')
      await decryptFile({ encryptedPath: source, outputPath: safeRecoveryPath(candidateDataDir, file.path), key: backupKey, expectedSha256: file.sha256, expectedPlaintextSha256: file.plaintextSha256 })
    }
    const verifyBackup = path.join(config.backup.pgBin, process.platform === 'win32' ? 'pg_verifybackup.exe' : 'pg_verifybackup')
    await runTool(verifyBackup, [candidateDataDir], 900000)
    const evidenceDir = path.join(candidateDataDir, '.bar-recovery')
    const walDir = path.join(evidenceDir, 'wal')
    await mkdir(walDir, { recursive: true, mode: 0o700 })
    for (const entry of walEntries) {
      const source = safeRecoveryPath(setRoot, entry.path)
      const walName = path.posix.basename(entry.path).slice(0, -8)
      const digest = await verifyWalArchiveFile(walName, path.dirname(source), walKey)
      if (!digest) throw new Error(`Encrypted WAL archive ${walName} could not be authenticated.`)
      const target = path.join(walDir, `${walName.toUpperCase()}.wal.gcm`)
      await writeFile(target, await readFile(source), { flag: 'wx', mode: 0o600 })
      const copiedDigest = await verifyWalArchiveFile(walName, walDir, walKey)
      if (copiedDigest !== digest) throw new Error(`Encrypted WAL archive ${walName} changed during isolated candidate import.`)
    }
    const walTool = path.join(config.service.root, 'scripts', 'wal-archive.mjs')
    const restoreCommand = `${quoteCommand(process.execPath)} ${quoteCommand(walTool)} restore --wal-name "%f" --archive-dir ${quoteCommand(walDir)} --key-file ${quoteCommand(walKeyFile)} --target "%p"`
    const targetTime = request.target_time.replace('T', ' ').replace(/Z$/, '+00:00')
    await writeFile(path.join(candidateDataDir, 'postgresql.auto.conf'), [
      "listen_addresses='127.0.0.1'", `port=${candidatePort}`, 'ssl=off', 'archive_mode=off', 'hot_standby=on',
      'default_transaction_read_only=on', `restore_command=${sqlLiteral(restoreCommand)}`,
      `recovery_target_time=${sqlLiteral(targetTime)}`, "recovery_target_action='pause'", "recovery_target_timeline='latest'", ''
    ].join('\n'), { mode: 0o600 })
    await writeFile(path.join(candidateDataDir, 'pg_hba.conf'), 'host all all 127.0.0.1/32 trust\nhost all all ::1/128 reject\n', { mode: 0o600 })
    await writeFile(path.join(candidateDataDir, 'recovery.signal'), '', { flag: 'wx', mode: 0o600 })
    await runTool(config.backup.pgCtl, ['-D', candidateDataDir, '-l', path.join(candidateDataDir, '.bar-recovery', 'postgres.log'), '-w', '-t', '60', 'start'], 90000)
    clusterStarted = true
    candidateClient = await waitForPausedCandidate(candidatePort, inventory.database, Date.now() + 300000)
    const identity = (await candidateClient.query(`
      SELECT current_setting('data_directory') AS data_directory, current_setting('port')::int AS port,
             current_setting('transaction_read_only') AS read_only, pg_is_in_recovery() AS in_recovery,
             pg_last_wal_replay_lsn()::text AS replay_lsn,
             (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
             bar_local.service_authority() AS authority
    `)).rows[0]
    const actualDataDir = await realpath(String(identity?.data_directory ?? ''))
    if (path.resolve(actualDataDir).toLowerCase() !== path.resolve(candidateDataDir).toLowerCase()
      || Number(identity.port) !== candidatePort || identity.read_only !== 'on' || identity.in_recovery !== true
      || String(identity.system_identifier) !== selected.system_identifier) throw new Error('The paused recovered PostgreSQL instance does not match this isolated candidate and authenticated base identity.')
    const authority = identity.authority as Record<string, unknown> | null
    if (!authority || typeof authority.authority_id !== 'string' || typeof authority.business_id !== 'string'
      || !Number.isSafeInteger(Number(authority.authority_epoch)) || Number(authority.authority_epoch) < 1) throw new Error('The restored database authority and business identity could not be verified.')
    if (cloudRecoveryEvidence && (cloudRecoveryEvidence.business_id !== authority.business_id
      || cloudRecoveryEvidence.authority_id !== authority.authority_id
      || cloudRecoveryEvidence.authority_epoch !== Number(authority.authority_epoch)
      || cloudRecoveryEvidence.database_name !== inventory.database
      || cloudRecoveryEvidence.postgres_major !== Number(selected.postgres_major)
      || cloudRecoveryEvidence.system_identifier !== String(identity.system_identifier))) {
      throw new Error('The signed cloud recovery package and restored database do not match the same Bar business, authority, epoch and PostgreSQL cluster. No candidate was registered; preserve the recovery set.')
    }
    const outletRows = (await candidateClient.query('SELECT id::text AS id FROM bar_local.outlets WHERE business_id=$1::uuid ORDER BY id', [authority.business_id])).rows
    const outletIds = outletRows.map(row => String(row.id))
    if (!outletIds.length || outletIds.some(id => !ID.test(id))) throw new Error('The restored outlet identity is incomplete; the candidate remains unavailable.')
    const verifyResult = await verifyRestoredDatabase({ query: async (sql, params) => {
      const result = await candidateClient!.query(sql, params ? [...params] : undefined)
      return { rows: result.rows as Record<string, unknown>[], rowCount: result.rowCount }
    } }, {
      readOnlySnapshot: true,
      migrationsDir: config.backup.migrationsDir,
      database: inventory.database,
      expectedAuthorityId: authority.authority_id,
      expectedAuthorityEpoch: String(authority.authority_epoch),
      expectedMigrationOwner: 'bar_local_migrator',
      runtimeRole: config.db.user,
      runtimeHost: '127.0.0.1',
      runtimePort: candidatePort,
      runtimeDatabase: inventory.database,
      runtimeUser: config.db.user,
      runtimePassword: config.db.password,
      runtimeProbe: { connect: async () => {
        const runtime = await connectCandidate(candidatePort, inventory.database, config.db.user)
        return { query: async (sql, params) => {
          const result = await runtime.query(sql, params ? [...params] : undefined)
          return { rows: result.rows as Record<string, unknown>[], rowCount: result.rowCount }
        } }
      }, expectedAuthorityId: authority.authority_id }
    })
    if (!verifyResult.ok) throw new Error(`Restored database integrity checks failed: ${verifyResult.checks.filter(check => check.status === 'fail').map(check => check.name).join(', ')}.`)
    let assetCoverage = await inspectEmbeddedAssetCoverage(candidateClient, authority.business_id, cloudRecoveryEvidence)
    const retainedExternalAssets = cloudRecoveryEvidence?.artifact_groups.external_asset
    if (cloudRecoveryEvidence && retainedExternalAssets?.coverage === 'complete') {
      assetCoverage = {
        status: 'unknown',
        evidence: {
          verification: 'unknown',
          blocker: 'cloud_external_assets_retained_not_imported',
          retained_cloud_recovery: {
            package_id: cloudRecoveryEvidence.package_id,
            recoverable_at: cloudRecoveryEvidence.recoverable_at,
            manifest_sha256: cloudRecoveryEvidence.manifest_sha256,
            acknowledgement_id: cloudRecoveryEvidence.acknowledgement_id,
            asset_inventory_status: cloudRecoveryEvidence.asset_inventory_status,
            asset_inventory_sha256: cloudRecoveryEvidence.asset_inventory?.inventory_sha256 ?? null,
            asset_inventory_source_sha256: cloudRecoveryEvidence.asset_inventory_source_sha256,
            objects: retainedExternalAssets.objects.map(({ object_id, sha256, bytes }) => ({ object_id, sha256, bytes }))
          },
          missing_contract: [
            'source_namespace',
            'source_reference_id',
            'authenticated_source_root',
            'candidate_destination_mapping',
            'complete_inventory_attestation'
          ],
          reason: 'The signed cloud package contains encrypted external-asset objects, but no verified inventory maps every object to an exact Bar record and restore destination. The importer cannot attach these bytes without guessing. Preserve the package and keep activation blocked until the asset workflow supplies a scope-bound complete mapping.'
        }
      }
    }
    const deviceCheckpointInventory = await inspectSnapshotDeviceCheckpoints(
      candidateClient, authority.business_id, authority.authority_id, Number(authority.authority_epoch)
    )
    const candidateSystemIdentifier = String(identity.system_identifier)
    const candidate: Omit<RecoveryReplacementCandidate, 'signature'> = {
      version: 1,
      candidate_id: candidateId,
      import_request_id: request.request_id,
      import_request_sha256: request.request_sha256,
      state: 'staged',
      candidate_data_dir: path.resolve(candidateDataDir),
      candidate_port: candidatePort,
      candidate_database: inventory.database,
      candidate_system_identifier: candidateSystemIdentifier,
      business_id: authority.business_id,
      authority_id: authority.authority_id,
      authority_epoch: Number(authority.authority_epoch),
      outlet_ids: outletIds,
      candidate_instance_id: candidateInstanceId,
      owner_recovery_public_key: ownerRecoveryKey.publicKeyPem,
      owner_recovery_key_fingerprint: ownerRecoveryKey.fingerprint,
      external_assets: assetCoverage.status,
      device_journals: 'unknown',
      pending_operations: 'unknown',
      inventory_sha256: sha256(inventoryBytes),
      restore_report_sha256: '',
      activation_proof_sha256: null,
      activated_at: null,
      staged_at: new Date().toISOString()
    }
    await writeFile(path.join(evidenceDir, 'inventory.json'), inventoryBytes, { flag: 'wx', mode: 0o600 })
    const report = {
      version: 1,
      verified: true,
      candidate_id: candidateId,
      isolation_mode: 'loopback_readonly_pause',
      live_data_changed: false,
      requested_time: request.target_time,
      replay_lsn: identity.replay_lsn,
      system_identifier: candidateSystemIdentifier,
      business_id: candidate.business_id,
      authority_id: candidate.authority_id,
      authority_epoch: candidate.authority_epoch,
      outlet_ids: outletIds,
      owner_recovery_authorization: {
        version: 1,
        algorithm: 'Ed25519',
        derivation: 'HKDF-SHA256 from the separately-held owner recovery key, scoped to this candidate ID',
        public_key: ownerRecoveryKey.publicKeyPem,
        fingerprint: ownerRecoveryKey.fingerprint
      },
      schema_checks: verifyResult.checks,
      external_assets: assetCoverage.status,
      external_asset_evidence: assetCoverage.evidence,
      cloud_recovery_artifacts: cloudRecoveryEvidence,
      device_checkpoint_inventory: deviceCheckpointInventory,
      device_journals: candidate.device_journals,
      pending_operations: candidate.pending_operations,
      source_inventory_id: inventory.id,
      source_database: inventory.database,
      restored_at: new Date().toISOString(),
      reconciliation_requirements: {
        external_assets: 'A verified manifest of every required non-database file and its content hash is required. A partial inventory is not complete evidence.',
        device_journals: 'Encrypted v2 frames are verified against each registered Ed25519 till key, decrypted only in memory with the separate recovery key, and checked for exact original operation and source-sequence hashes. The separately held owner recovery key attests each submitted raw journal watermark (last sequence, row count, and digest); this attests the exported snapshot, not actions omitted from the package. Preserve every source till, require a package for every registered device, and establish exact terminal outcomes before promotion. Legacy packages without this owner attestation remain unknown.',
        pending_operations: 'The candidate compares exact operation IDs, scope, command, payload, approval hash, actor and immutable ledger outcomes. One exact pending envelope may be replayed only after the signed old-host fence and final-WAL replay barrier, with the original actor authenticated and original approval/dependencies still valid. Missing actor, approval, dependencies, conflicts or terminal outcomes remain unknown; never invent an ID or substitute a new approval.',
        old_host_fence: 'A pinned external provider must sign proof that the former host is powered off and its storage writes revoked for this exact next epoch, including the final flushed primary LSN. PostgreSQL must replay through that signed LSN before the candidate enters its write-fenced reconciliation phase.'
      },
      activation_ready: false,
      blockers: [
        ...externalAssetBlockers(assetCoverage),
        'protected_device_journals_unknown',
        'pending_local_operations_unknown',
        'external_old_host_storage_fence_not_verified'
      ]
    }
    const reportBytes = Buffer.from(JSON.stringify(report))
    await writeFile(path.join(evidenceDir, 'restore-report.json'), reportBytes, { flag: 'wx', mode: 0o600 })
    const signedCandidate = { ...candidate, restore_report_sha256: sha256(reportBytes) }
    const marker = { ...signedCandidate, signature: signRecoveryReplacementCandidate(signedCandidate, config.setupSecret) }
    const markerTemp = `${markerPath}.${candidateId}.tmp`
    const markerHandle = await open(markerTemp, 'wx', 0o600)
    try { await markerHandle.writeFile(JSON.stringify(marker)); await markerHandle.sync() } finally { await markerHandle.close() }
    await rename(markerTemp, markerPath)
    await candidateClient.end()
    candidateClient = null
    return {
      candidate_id: candidateId,
      candidate_instance_id: candidateInstanceId,
      state: 'staged',
      business_id: candidate.business_id,
      authority_id: candidate.authority_id,
      authority_epoch: candidate.authority_epoch,
      outlet_ids: outletIds,
      candidate_system_identifier: candidateSystemIdentifier,
      candidate_data_dir: candidateDataDir,
      candidate_port: candidatePort,
      verified_restore_point: request.target_time,
      external_assets: assetCoverage.status,
      device_checkpoint_inventory: deviceCheckpointInventory,
      device_journals: 'unknown',
      pending_operations: 'unknown',
      activation_ready: false,
      blockers: [
        ...externalAssetBlockers(assetCoverage),
        'protected_device_journals_unknown',
        'pending_local_operations_unknown',
        'external_old_host_storage_fence_not_verified'
      ]
    }
  } catch (error) {
    if (candidateClient) await candidateClient.end().catch(() => {})
    if (clusterStarted) {
      // Do not stop an unidentified process. A later operator must inspect the
      // candidate's postmaster identity before any cleanup or retry.
      throw new Error(`Recovery candidate import stopped with an unresolved isolated PostgreSQL process state at ${candidateDataDir}: ${error instanceof Error ? error.message : 'unknown error'}. Keep this directory private; activation was not enabled.`)
    }
    throw error
  }
}

export interface OfflineFenceProof {
  readonly version: 1
  readonly provider_id: string
  readonly proof_id: string
  readonly proof_type: 'old_host_power_and_storage_fenced'
  readonly authority_id: string
  readonly business_id: string
  readonly previous_authority_epoch: number
  readonly next_authority_epoch: number
  readonly old_instance_id: string
  readonly old_process_id: string
  readonly candidate_id: string
  readonly candidate_instance_id: string
  readonly candidate_system_identifier: string
  readonly old_host_powered_off: true
  readonly old_storage_write_access_revoked: true
  readonly final_primary_lsn: string
  readonly completed_at: string
  readonly signature: string
}

interface OfflineFinalWalReplayBarrierRecord {
  readonly format: 'bar-local-offline-final-wal-replay-barrier'
  readonly version: 1
  readonly candidate_id: string
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly candidate_instance_id: string
  readonly candidate_system_identifier: string
  readonly provider_proof_sha256: string
  readonly final_primary_lsn: string
  readonly observed_replay_lsn: string
  readonly observed_at: string
  readonly storage_signature: string
}

function offlineFinalWalBarrierPath(candidate: RecoveryReplacementCandidate): string {
  return path.join(candidate.candidate_data_dir, '.bar-recovery', 'final-wal-replay-barrier.json')
}

async function readOfflineFinalWalReplayBarrier(
  config: ServiceConfig,
  candidate: RecoveryReplacementCandidate,
  proof: OfflineFenceProof,
  providerProofSha256: string
): Promise<{ sha256: string; record: OfflineFinalWalReplayBarrierRecord }> {
  if (!config.setupSecret || !/^[a-f0-9]{64}$/.test(providerProofSha256)) {
    throw new Error('The protected local recovery key and exact provider proof digest are required to verify final-WAL evidence.')
  }
  const candidateRoot = path.resolve(candidate.candidate_data_dir)
  if ((await realpath(candidateRoot)).toLowerCase() !== candidateRoot.toLowerCase()) {
    throw new Error('The authenticated candidate data directory resolves through a link; final-WAL evidence is unavailable.')
  }
  const evidenceDirectory = path.join(candidateRoot, '.bar-recovery')
  const directoryInfo = await lstat(evidenceDirectory)
  assertRegularUnlinked(directoryInfo, 'Final-WAL evidence directory', true)
  if ((await realpath(evidenceDirectory)).toLowerCase() !== evidenceDirectory.toLowerCase()) {
    throw new Error('The final-WAL evidence directory resolves through a link.')
  }
  const evidencePath = offlineFinalWalBarrierPath(candidate)
  const info = await lstat(evidencePath)
  assertRegularUnlinked(info, 'Final-WAL replay barrier evidence')
  if (info.size > 64 * 1024) throw new Error('The final-WAL replay barrier evidence exceeds the supported size.')
  const bytes = await readFile(evidencePath)
  const value: unknown = JSON.parse(bytes.toString('utf8'))
  if (!isRecord(value)) throw new Error('The final-WAL replay barrier evidence is malformed.')
  const { storage_signature: signature, ...payload } = value
  const expectedKeys = [
    'format', 'version', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch',
    'candidate_instance_id', 'candidate_system_identifier', 'provider_proof_sha256',
    'final_primary_lsn', 'observed_replay_lsn', 'observed_at'
  ].sort()
  const observedAt = Date.parse(String(payload.observed_at ?? ''))
  if (Object.keys(value).sort().join('|') !== [...expectedKeys, 'storage_signature'].sort().join('|')
      || !safeEqualHex(String(signature ?? ''), signHmacHex(config.setupSecret, payload))
      || payload.format !== 'bar-local-offline-final-wal-replay-barrier' || payload.version !== 1
      || payload.candidate_id !== candidate.candidate_id || payload.business_id !== candidate.business_id
      || payload.authority_id !== candidate.authority_id || Number(payload.authority_epoch) !== candidate.authority_epoch
      || payload.candidate_instance_id !== candidate.candidate_instance_id
      || payload.candidate_system_identifier !== candidate.candidate_system_identifier
      || payload.provider_proof_sha256 !== providerProofSha256
      || payload.final_primary_lsn !== proof.final_primary_lsn
      || typeof payload.observed_replay_lsn !== 'string'
      || !promotionFenceReplayBarrierReached(proof, payload.observed_replay_lsn)
      || typeof payload.observed_at !== 'string' || !Number.isFinite(observedAt)
      || new Date(observedAt).toISOString() !== payload.observed_at
      || observedAt < Date.parse(proof.completed_at)) {
    throw new Error('The durable final-WAL replay receipt does not authenticate this candidate and exact old-host fence boundary.')
  }
  return { sha256: sha256(bytes), record: value as unknown as OfflineFinalWalReplayBarrierRecord }
}

async function persistOfflineFinalWalReplayBarrier(
  config: ServiceConfig,
  candidate: RecoveryReplacementCandidate,
  proof: OfflineFenceProof,
  providerProofSha256: string,
  observedReplayLsn: string,
  observedAt = new Date()
): Promise<{ sha256: string; record: OfflineFinalWalReplayBarrierRecord }> {
  if (!config.setupSecret || !promotionFenceReplayBarrierReached(proof, observedReplayLsn)
      || !Number.isFinite(observedAt.getTime()) || observedAt.getTime() < Date.parse(proof.completed_at)) {
    throw new Error('The observed replay position or protected signing state does not prove the signed final-WAL barrier.')
  }
  const payload = {
    format: 'bar-local-offline-final-wal-replay-barrier' as const,
    version: 1 as const,
    candidate_id: candidate.candidate_id,
    business_id: candidate.business_id,
    authority_id: candidate.authority_id,
    authority_epoch: candidate.authority_epoch,
    candidate_instance_id: candidate.candidate_instance_id,
    candidate_system_identifier: candidate.candidate_system_identifier,
    provider_proof_sha256: providerProofSha256,
    final_primary_lsn: proof.final_primary_lsn,
    observed_replay_lsn: observedReplayLsn,
    observed_at: observedAt.toISOString()
  }
  const record: OfflineFinalWalReplayBarrierRecord = {
    ...payload,
    storage_signature: signHmacHex(config.setupSecret, payload)
  }
  const bytes = Buffer.from(stableJson(record), 'utf8')
  const candidateRoot = path.resolve(candidate.candidate_data_dir)
  if ((await realpath(candidateRoot)).toLowerCase() !== candidateRoot.toLowerCase()) {
    throw new Error('The authenticated candidate data directory resolves through a link; final-WAL evidence was not written.')
  }
  const evidenceDirectory = path.join(candidateRoot, '.bar-recovery')
  const directoryInfo = await lstat(evidenceDirectory)
  assertRegularUnlinked(directoryInfo, 'Final-WAL evidence directory', true)
  if ((await realpath(evidenceDirectory)).toLowerCase() !== evidenceDirectory.toLowerCase()) {
    throw new Error('The final-WAL evidence directory resolves through a link; final-WAL evidence was not written.')
  }
  const evidencePath = offlineFinalWalBarrierPath(candidate)
  try {
    await writeDurableRecoveryProof(evidencePath, bytes)
  } catch (cause) {
    if (!cause || typeof cause !== 'object' || !('code' in cause) || (cause as { code?: unknown }).code !== 'EEXIST') throw cause
    // An interrupted/competing attempt is accepted only if the existing
    // append-only proof is byte-for-byte the same authenticated transition.
    const existing = await readOfflineFinalWalReplayBarrier(config, candidate, proof, providerProofSha256)
    return existing
  }
  return { sha256: sha256(bytes), record }
}

async function verifyCandidateReplayBarrierRuntime(
  pool: Pool,
  candidate: RecoveryReplacementCandidate,
  allowPromotedEpoch = false
): Promise<void> {
  const row = (await pool.query(`SELECT current_setting('data_directory') AS data_directory,
      current_setting('port')::int AS port, current_setting('transaction_read_only') AS read_only,
      pg_is_in_recovery() AS in_recovery,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
      (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch`)).rows[0]
  const acceptedEpochs = allowPromotedEpoch ? [candidate.authority_epoch, candidate.authority_epoch + 1] : [candidate.authority_epoch]
  if (!row || path.resolve(String(row.data_directory ?? '')).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(row.port) !== candidate.candidate_port || String(row.system_identifier) !== candidate.candidate_system_identifier
      || !acceptedEpochs.includes(Number(row.authority_epoch)) || row.in_recovery !== false || row.read_only !== 'off') {
    throw new Error('The active PostgreSQL process is not the exact writable replacement candidate bound to the durable final-WAL replay receipt.')
  }
}

/** Start only the data directory named by the locally authenticated candidate
 * record. It is never derived from an environment flag or the live PG path. */
export async function ensureOfflineCandidatePostgresStarted(config: ServiceConfig): Promise<void> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate) return
  const canonical = await realpath(candidate.candidate_data_dir)
  if (path.resolve(canonical).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()) throw new Error('The authenticated replacement candidate data directory is linked; PostgreSQL was not started.')
  const versionFile = path.join(canonical, 'PG_VERSION')
  const versionInfo = await lstat(versionFile)
  if (!versionInfo.isFile() || versionInfo.isSymbolicLink() || (await readFile(versionFile, 'utf8')).trim() !== '17') throw new Error('The replacement candidate is not a complete supported PostgreSQL cluster.')
  const pidPath = path.join(canonical, 'postmaster.pid')
  if (await lstat(pidPath).then(() => true, () => false)) return
  if (!config.backup.pgCtl) throw new Error('The PostgreSQL control tool is unavailable; no replacement service listener was opened.')
  const logPath = path.join(canonical, '.bar-recovery', 'postgres.log')
  await runTool(config.backup.pgCtl, ['-D', canonical, '-l', logPath, '-w', '-t', '60', 'start'], 90000)
}

/** Verify provider-signed host and storage fencing. This proof is external
 * evidence; neither a local candidate fence nor an owner checkbox satisfies it. */
export async function verifyOfflineFenceProof(config: ServiceConfig, candidate: RecoveryReplacementCandidate, input: unknown, now = new Date()): Promise<{ proof: OfflineFenceProof; sha256: string }> {
  const recovery = config.recovery
  if (!recovery?.fenceProviderId || !recovery.fenceProviderPublicKeyFile) throw new Error('Offline replacement activation is unavailable until an external fencing provider ID and pinned Ed25519 public key are configured.')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A signed external host-and-storage fence proof is required.')
  const raw = input as Record<string, unknown>
  const expectedKeys = ['version', 'provider_id', 'proof_id', 'proof_type', 'authority_id', 'business_id', 'previous_authority_epoch', 'next_authority_epoch', 'old_instance_id', 'old_process_id', 'candidate_id', 'candidate_instance_id', 'candidate_system_identifier', 'old_host_powered_off', 'old_storage_write_access_revoked', 'final_primary_lsn', 'completed_at', 'signature'].sort()
  if (Object.keys(raw).sort().join('|') !== expectedKeys.join('|') || raw.version !== 1
    || raw.provider_id !== recovery.fenceProviderId || raw.proof_type !== 'old_host_power_and_storage_fenced'
    || typeof raw.proof_id !== 'string' || !ID.test(raw.proof_id)
    || raw.authority_id !== candidate.authority_id || raw.business_id !== candidate.business_id
    || raw.previous_authority_epoch !== candidate.authority_epoch || raw.next_authority_epoch !== candidate.authority_epoch + 1
    || typeof raw.old_instance_id !== 'string' || raw.old_instance_id === candidate.candidate_instance_id
    || typeof raw.old_process_id !== 'string' || !raw.old_process_id.trim()
    || raw.candidate_id !== candidate.candidate_id || raw.candidate_instance_id !== candidate.candidate_instance_id
    || raw.candidate_system_identifier !== candidate.candidate_system_identifier
    || raw.old_host_powered_off !== true || raw.old_storage_write_access_revoked !== true
    || typeof raw.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(raw.final_primary_lsn)
    || typeof raw.completed_at !== 'string' || !Number.isFinite(Date.parse(raw.completed_at))
    || Date.parse(raw.completed_at) > now.getTime()
    || typeof raw.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(raw.signature)) {
    throw new Error('The external fence proof is incomplete, stale, or does not bind to this Bar authority, candidate and exact next epoch.')
  }
  const keyPath = path.resolve(recovery.fenceProviderPublicKeyFile)
  const keyInfo = await lstat(keyPath)
  assertRegularUnlinked(keyInfo, 'Pinned fence-provider public key')
  if (keyInfo.size > 16 * 1024 || (await realpath(keyPath)).toLowerCase() !== keyPath.toLowerCase()) throw new Error('The pinned fencing-provider public key is oversized or linked.')
  const publicKey = createPublicKey(await readFile(keyPath))
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('The pinned fencing-provider key must use Ed25519.')
  const proof = raw as unknown as OfflineFenceProof
  const unsigned = { ...proof, signature: undefined }
  delete (unsigned as Record<string, unknown>).signature
  const signature = Buffer.from(proof.signature, 'base64')
  if (signature.length !== 64 || !verifySignature(null, Buffer.from(stableJson(unsigned)), publicKey, signature)) throw new Error('The fencing-provider signature is invalid. The candidate remains isolated.')
  return { proof, sha256: sha256(Buffer.from(stableJson(proof))) }
}

/** A small helper for the explicit activation route. Database epoch advancement
 * must be performed by the proof-consuming atomic SQL function, never by this
 * marker writer alone. */
const candidateMarkerWriteTails = new Map<string, Promise<void>>()

async function withCandidateMarkerWrite<T>(markerPath: string, write: () => Promise<T>): Promise<T> {
  const previous = candidateMarkerWriteTails.get(markerPath) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  const tail = previous.then(() => current)
  candidateMarkerWriteTails.set(markerPath, tail)
  await previous
  try { return await write() }
  finally {
    release()
    if (candidateMarkerWriteTails.get(markerPath) === tail) candidateMarkerWriteTails.delete(markerPath)
  }
}

const OFFLINE_TILL_CHALLENGE_TTL_MS = 2 * 60 * 60 * 1000

function signHmacHex(secret: Buffer | string, value: unknown): string {
  return createHmac('sha256', secret).update(stableJson(value), 'utf8').digest('hex')
}

function safeEqualHex(actual: string, expected: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(expected)) return false
  return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** Issue a nonce for one registered till. The separate recovery key authenticates
 * the challenge to the till UI; only the till's registered Ed25519 signature
 * over that nonce and its raw journal tail can establish freshness. */
export async function issueOfflineReplacementTillFreshnessChallenge(options: {
  config: ServiceConfig
  pool: Pool
  deviceId: string
  keyBundle: RecoveryKeyBundle
  passphrase: string
  now?: () => Date
}): Promise<OfflineTillFreshnessChallengeV1> {
  const { config, pool } = options
  const candidate = config.recovery?.replacementCandidate
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!candidate || !markerPath || !config.recovery?.replacementCandidateMode
      || candidate.state !== 'fenced_reconciliation' || !candidate.activation_proof_sha256) {
    throw new Error('A till freshness challenge can only be issued after the external old-host fence and final-WAL reconciliation are verified.')
  }
  if (!config.setupSecret) throw new Error('The protected candidate signing secret is unavailable; no till challenge was issued.')
  if (!ID.test(options.deviceId)) throw new Error('Select a valid registered till before issuing a freshness challenge.')

  const keys = unlockRecoveryKeys(options.keyBundle, options.passphrase)
  const backupKey = backupKeyMaterial(keys)
  try {
    const fencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
    const fenceInfo = await lstat(fencePath)
    assertRegularUnlinked(fenceInfo, 'Verified old-host fence proof')
    if (fenceInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
    const fenceValue: unknown = JSON.parse(await readFile(fencePath, 'utf8'))
    const verifiedFence = await verifyOfflineFenceProof(config, candidate, fenceValue, (options.now ?? (() => new Date()))())
    if (verifiedFence.sha256 !== candidate.activation_proof_sha256) throw new Error('The current old-host fence proof does not match this candidate. No till challenge was issued.')
    await readOfflineFinalWalReplayBarrier(config, candidate, verifiedFence.proof, verifiedFence.sha256)
    await verifyCandidateReplayBarrierRuntime(pool, candidate)
    const localBackupKey = loadEncryptionKey({ keyFile: config.backup.keyFile })
    try {
      if (backupKey.fingerprint !== localBackupKey.fingerprint) throw new Error('The supplied owner recovery key does not match this replacement candidate.')
    } finally { localBackupKey.material.fill(0) }
    const localWalKey = (await readFile(config.recovery.walKeyFile ?? '', 'utf8')).trim()
    if (localWalKey !== keys.wal_key) throw new Error('The supplied owner recovery key bundle does not match the staged WAL recovery key.')

    const rows = (await pool.query(`SELECT id::text AS device_id, business_id::text AS business_id,
        outlet_id::text AS outlet_id, status, journal_public_key, journal_public_key_fingerprint
      FROM bar_local.devices WHERE id=$1::uuid AND business_id=$2::uuid`, [options.deviceId, candidate.business_id])).rows
    if (rows.length !== 1) throw new Error('The selected till is not registered to this Bar. No freshness challenge was issued.')
    const device = rows[0] as Record<string, unknown>
    const deviceId = String(device.device_id ?? '')
    const outletId = String(device.outlet_id ?? '')
    const status = String(device.status ?? '')
    const keyPem = typeof device.journal_public_key === 'string' ? device.journal_public_key : ''
    const keyFingerprint = typeof device.journal_public_key_fingerprint === 'string' ? device.journal_public_key_fingerprint : ''
    if (deviceId !== options.deviceId || String(device.business_id) !== candidate.business_id
        || !candidate.outlet_ids.includes(outletId) || !['active', 'revoked'].includes(status)
        || !/^[a-f0-9]{64}$/.test(keyFingerprint) || !keyPem) {
      throw new Error('The registered till identity, outlet or signing key is incomplete. Its freshness remains unknown.')
    }
    const publicKey = createPublicKey(keyPem)
    if (publicKey.asymmetricKeyType !== 'ed25519'
        || sha256(publicKey.export({ format: 'der', type: 'spki' })) !== keyFingerprint) {
      throw new Error('The registered till signing key does not match its fingerprint. No challenge was issued.')
    }
    const now = (options.now ?? (() => new Date()))()
    if (!Number.isFinite(now.getTime())) throw new Error('The candidate system time is invalid; no till challenge was issued.')
    const issuedAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + OFFLINE_TILL_CHALLENGE_TTL_MS).toISOString()
    const unsigned = {
      format: 'bar-local-replacement-till-watermark-challenge' as const,
      version: 1 as const,
      challenge_id: randomUUID(),
      candidate_id: candidate.candidate_id,
      business_id: candidate.business_id,
      authority_id: candidate.authority_id,
      authority_epoch: candidate.authority_epoch,
      device_id: deviceId,
      outlet_id: outletId,
      journal_key_fingerprint: keyFingerprint,
      provider_proof_sha256: verifiedFence.sha256,
      final_primary_lsn: verifiedFence.proof.final_primary_lsn,
      nonce: randomBytes(32).toString('hex'),
      issued_at: issuedAt,
      expires_at: expiresAt
    }
    const challenge: OfflineTillFreshnessChallengeV1 = {
      ...unsigned,
      owner_signature: signHmacHex(backupKey.material, unsigned)
    }
    const challengeDirectory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'till-freshness-challenges')
    await mkdir(challengeDirectory, { recursive: true, mode: 0o700 })
    const directoryInfo = await lstat(challengeDirectory)
    assertRegularUnlinked(directoryInfo, 'Till freshness challenge directory', true)
    if ((await realpath(challengeDirectory)).toLowerCase() !== challengeDirectory.toLowerCase()) {
      throw new Error('Till freshness challenge storage resolves through a link; no challenge was issued.')
    }
    const storedPayload = { candidate_id: candidate.candidate_id, challenge }
    const stored = { ...storedPayload, storage_signature: signHmacHex(config.setupSecret, storedPayload) }
    const challengePath = path.join(challengeDirectory, `${challenge.challenge_id}.json`)
    await withCandidateMarkerWrite(markerPath, async () => {
      await writeDurableRecoveryProof(challengePath, Buffer.from(stableJson(stored), 'utf8'))
    })
    return challenge
  } finally {
    backupKey.material.fill(0)
  }
}

/** Consume a challenge only after reconcileEncryptedReplacementJournal has
 * verified the registered device's Ed25519 signature over the challenge and
 * raw journal watermark. Exact transport retries reuse the same receipt. */
export async function consumeOfflineReplacementTillFreshnessChallenge(options: {
  config: ServiceConfig
  candidate: RecoveryReplacementCandidate
  bundle: Record<string, unknown>
  evidence: Record<string, unknown>
  bundleSha256: string
  now?: () => Date
}): Promise<{ challenge_id: string; replayed: boolean; receipt: Record<string, unknown> }> {
  const { config, candidate, bundle, evidence } = options
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath || !config.setupSecret || evidence.signature_verified !== true) {
    throw new Error('A verified device signature and protected candidate storage are required before accepting a till watermark.')
  }
  const freshness = isRecord(bundle.freshness) ? bundle.freshness : null
  const challenge = freshness && isRecord(freshness.challenge) ? freshness.challenge : null
  const watermark = freshness && isRecord(freshness.raw_journal_watermark) ? freshness.raw_journal_watermark : null
  const hold = freshness && isRecord(freshness.hold) ? freshness.hold : null
  const auth = isRecord(bundle.owner_authorization) ? bundle.owner_authorization : null
  if (!challenge || !watermark || !hold || !auth) throw new Error('This till package has no device-signed freshness challenge and durable local journal hold. Its owner-authorized watermark remains evidence only.')
  const expectedHoldKeys = ['format', 'version', 'hold_id', 'device_id', 'outlet_id', 'challenge_id', 'last_sequence', 'row_count', 'journal_sha256', 'committed_at', 'committed'].sort()
  if (Object.keys(hold).sort().join('|') !== expectedHoldKeys.join('|')) throw new Error('The till recovery-hold receipt has unknown or missing fields.')
  const expectedChallengeKeys = ['format', 'version', 'challenge_id', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch', 'device_id', 'outlet_id', 'journal_key_fingerprint', 'provider_proof_sha256', 'final_primary_lsn', 'nonce', 'issued_at', 'expires_at', 'owner_signature'].sort()
  if (Object.keys(challenge).sort().join('|') !== expectedChallengeKeys.join('|')) throw new Error('The till freshness challenge has unknown or missing fields.')
  const challengeId = String(challenge.challenge_id ?? '')
  if (!ID.test(challengeId) || challenge.format !== 'bar-local-replacement-till-watermark-challenge' || challenge.version !== 1
      || challenge.candidate_id !== candidate.candidate_id || challenge.business_id !== candidate.business_id
      || challenge.authority_id !== candidate.authority_id || Number(challenge.authority_epoch) !== candidate.authority_epoch
      || challenge.device_id !== evidence.device_id || challenge.outlet_id !== evidence.outlet_id
      || challenge.journal_key_fingerprint !== evidence.key_fingerprint
      || candidate.state !== 'fenced_reconciliation' || challenge.provider_proof_sha256 !== candidate.activation_proof_sha256
      || typeof challenge.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(challenge.final_primary_lsn)
      || typeof challenge.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.nonce)
      || typeof challenge.owner_signature !== 'string' || !/^[a-f0-9]{64}$/.test(challenge.owner_signature)) {
    throw new Error('The till freshness challenge does not match the candidate, Bar, outlet, device or registered signing key.')
  }
  const issuedAt = Date.parse(String(challenge.issued_at ?? ''))
  const expiresAt = Date.parse(String(challenge.expires_at ?? ''))
  const exportedAt = Date.parse(String(bundle.exported_at ?? ''))
  const now = (options.now ?? (() => new Date()))().getTime()
  if (![issuedAt, expiresAt, exportedAt, now].every(Number.isFinite) || expiresAt - issuedAt !== OFFLINE_TILL_CHALLENGE_TTL_MS
      || new Date(issuedAt).toISOString() !== challenge.issued_at || new Date(expiresAt).toISOString() !== challenge.expires_at
      || issuedAt > now || exportedAt < issuedAt || exportedAt > expiresAt) {
    throw new Error('The till freshness proof was not signed within its challenge validity window.')
  }
  const holdCommittedAt = Date.parse(String(hold.committed_at ?? ''))
  if (hold.format !== 'bar-local-device-recovery-hold' || hold.version !== 1
      || typeof hold.hold_id !== 'string' || !ID.test(hold.hold_id)
      || hold.device_id !== evidence.device_id || hold.outlet_id !== evidence.outlet_id
      || hold.challenge_id !== challengeId || Number(hold.last_sequence) !== Number(watermark.last_sequence)
      || Number(hold.row_count) !== Number(watermark.row_count) || hold.journal_sha256 !== watermark.journal_sha256
      || hold.committed !== true || !Number.isFinite(holdCommittedAt)
      || new Date(holdCommittedAt).toISOString() !== hold.committed_at
      || holdCommittedAt < issuedAt || holdCommittedAt > exportedAt) {
    throw new Error('The device-signed durable recovery hold does not bind to the challenge and exact journal watermark.')
  }
  const lastSequence = Number(watermark.last_sequence)
  const rowCount = Number(watermark.row_count)
  const journalHash = String(watermark.journal_sha256 ?? '')
  if (!Number.isSafeInteger(lastSequence) || lastSequence < 0 || lastSequence > 20000
      || rowCount !== lastSequence || !/^[a-f0-9]{64}$/.test(journalHash)
      || Number(auth.journal_last_sequence) !== lastSequence || Number(auth.journal_row_count) !== rowCount
      || auth.journal_sha256 !== journalHash || auth.device_id !== evidence.device_id
      || typeof auth.package_id !== 'string' || !ID.test(auth.package_id)) {
    throw new Error('The till-signed raw journal watermark does not match the owner-authorized export or exceeds the supported journal limit.')
  }
  const challengeDirectory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'till-freshness-challenges')
  const challengePath = path.join(challengeDirectory, `${challengeId}.json`)
  const challengeInfo = await lstat(challengePath)
  assertRegularUnlinked(challengeInfo, 'Issued till freshness challenge')
  if (challengeInfo.size > 16 * 1024) throw new Error('The stored till challenge exceeds the supported size.')
  const storedValue: unknown = JSON.parse((await readFile(challengePath, 'utf8')))
  if (!isRecord(storedValue) || Object.keys(storedValue).sort().join('|') !== 'candidate_id|challenge|storage_signature'
      || !isRecord(storedValue.challenge) || storedValue.candidate_id !== candidate.candidate_id) {
    throw new Error('The stored till challenge is malformed or belongs to another candidate.')
  }
  const storedPayload = { candidate_id: storedValue.candidate_id, challenge: storedValue.challenge }
  const storedSignature = typeof storedValue.storage_signature === 'string' ? storedValue.storage_signature : ''
  if (!safeEqualHex(storedSignature, signHmacHex(config.setupSecret, storedPayload))
      || stableJson(storedValue.challenge) !== stableJson(challenge)) {
    throw new Error('This challenge was not issued by this replacement candidate or its saved bytes changed.')
  }
  const fencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const fenceInfo = await lstat(fencePath)
  assertRegularUnlinked(fenceInfo, 'Verified old-host fence proof')
  if (fenceInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
  const verifiedFence = await verifyOfflineFenceProof(config, candidate, JSON.parse(await readFile(fencePath, 'utf8')), (options.now ?? (() => new Date()))())
  if (verifiedFence.sha256 !== challenge.provider_proof_sha256 || verifiedFence.proof.final_primary_lsn !== challenge.final_primary_lsn) {
    throw new Error('The challenge no longer matches the independently verified old-host fence and final WAL boundary.')
  }
  if (issuedAt < Date.parse(verifiedFence.proof.completed_at)) throw new Error('The device freshness challenge predates the independently verified old-host fence.')
  const usedPath = path.join(challengeDirectory, `${challengeId}.consumed.json`)
  const bundleDigest = options.bundleSha256
  if (!/^[a-f0-9]{64}$/.test(bundleDigest)) throw new Error('The till package digest is invalid.')
  const receiptPayload = {
    version: 1,
    candidate_id: candidate.candidate_id,
    challenge_id: challengeId,
    device_id: String(evidence.device_id),
    outlet_id: String(evidence.outlet_id),
    package_id: String(auth.package_id),
    bundle_sha256: bundleDigest,
    nonce_sha256: sha256(String(challenge.nonce)),
    journal_last_sequence: lastSequence,
    journal_row_count: rowCount,
    journal_sha256: journalHash,
    journal_key_fingerprint: String(evidence.key_fingerprint),
    hold_id: String(hold.hold_id),
    hold_committed_at: String(hold.committed_at),
    challenge_issued_at: String(challenge.issued_at),
    challenge_expires_at: String(challenge.expires_at),
    response_signed_at: String(bundle.exported_at),
    provider_proof_sha256: String(challenge.provider_proof_sha256),
    final_primary_lsn: String(challenge.final_primary_lsn),
    device_signature_verified: true,
    hold_committed: true
  }
  const receipt = { ...receiptPayload, storage_signature: signHmacHex(config.setupSecret, receiptPayload) }
  return await withCandidateMarkerWrite(markerPath, async () => {
    const prior = await lstat(usedPath).catch(() => null)
    if (prior) {
      assertRegularUnlinked(prior, 'Consumed till freshness receipt')
      if (prior.size > 16 * 1024) throw new Error('The consumed till receipt exceeds the supported size.')
      const priorValue: unknown = JSON.parse((await readFile(usedPath, 'utf8')))
      if (!isRecord(priorValue) || Object.keys(priorValue).sort().join('|') !== [...Object.keys(receiptPayload), 'storage_signature'].sort().join('|')) {
        throw new Error('A prior challenge consumption record is malformed; preserve the candidate evidence.')
      }
      const priorPayload = { ...priorValue }
      delete priorPayload.storage_signature
      if (!safeEqualHex(String(priorValue.storage_signature ?? ''), signHmacHex(config.setupSecret as string, priorPayload))
          || priorValue.bundle_sha256 !== bundleDigest || priorValue.device_id !== receiptPayload.device_id
          || priorValue.journal_sha256 !== journalHash || priorValue.journal_last_sequence !== lastSequence) {
        throw new Error('This one-time challenge was already consumed by a different till package. Preserve both packages.')
      }
      return { challenge_id: challengeId, replayed: true, receipt: priorPayload }
    }
    await writeDurableRecoveryProof(usedPath, Buffer.from(stableJson(receipt), 'utf8'))
    return { challenge_id: challengeId, replayed: false, receipt: receiptPayload }
  })
}

const TILL_FRESHNESS_PROOF_KEYS = ['version', 'candidate_id', 'challenge_id', 'device_id', 'outlet_id', 'package_id', 'bundle_sha256', 'nonce_sha256', 'journal_last_sequence', 'journal_row_count', 'journal_sha256', 'journal_key_fingerprint', 'hold_id', 'hold_committed_at', 'challenge_issued_at', 'challenge_expires_at', 'response_signed_at', 'provider_proof_sha256', 'final_primary_lsn', 'device_signature_verified', 'hold_committed'].sort()

function validateTillFreshnessProof(value: unknown, candidate: RecoveryReplacementCandidate): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== TILL_FRESHNESS_PROOF_KEYS.join('|')) throw new Error('The persisted till freshness receipt has unknown or missing fields.')
  const proof = value
  const sequence = Number(proof.journal_last_sequence)
  const count = Number(proof.journal_row_count)
  const issued = Date.parse(String(proof.challenge_issued_at ?? ''))
  const expires = Date.parse(String(proof.challenge_expires_at ?? ''))
  const signed = Date.parse(String(proof.response_signed_at ?? ''))
  const holdAt = Date.parse(String(proof.hold_committed_at ?? ''))
  if (proof.version !== 1 || proof.candidate_id !== candidate.candidate_id
      || typeof proof.device_id !== 'string' || !ID.test(proof.device_id)
      || typeof proof.outlet_id !== 'string' || !ID.test(proof.outlet_id)
      || typeof proof.package_id !== 'string' || !ID.test(proof.package_id)
      || typeof proof.challenge_id !== 'string' || !ID.test(proof.challenge_id)
      || typeof proof.bundle_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(proof.bundle_sha256)
      || typeof proof.nonce_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(proof.nonce_sha256)
      || !Number.isSafeInteger(sequence) || sequence < 0 || count !== sequence
      || typeof proof.journal_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(proof.journal_sha256)
      || typeof proof.journal_key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(proof.journal_key_fingerprint)
      || typeof proof.hold_id !== 'string' || !ID.test(proof.hold_id)
      || typeof proof.hold_committed_at !== 'string' || !Number.isFinite(holdAt)
      || new Date(holdAt).toISOString() !== proof.hold_committed_at || holdAt < issued || holdAt > signed
      || typeof proof.provider_proof_sha256 !== 'string' || proof.provider_proof_sha256 !== candidate.activation_proof_sha256
      || typeof proof.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(proof.final_primary_lsn)
      || ![issued, expires, signed].every(Number.isFinite) || expires - issued !== OFFLINE_TILL_CHALLENGE_TTL_MS
      || new Date(issued).toISOString() !== proof.challenge_issued_at || new Date(expires).toISOString() !== proof.challenge_expires_at
      || new Date(signed).toISOString() !== proof.response_signed_at || signed < issued || signed > expires
      || proof.device_signature_verified !== true || proof.hold_committed !== true) {
    throw new Error('The persisted till freshness receipt does not prove a complete, candidate-bound device-signed journal watermark.')
  }
  return proof
}

/** Re-read the candidate's current Bar device registry at the activation
 * boundary. A signed completion is not complete if a device was paired,
 * revoked, moved to another outlet, or had its signing identity changed after
 * the completion was written. */
async function assertTillCompletionMatchesCurrentDeviceRegistry(
  pool: Pick<Pool, 'query'>,
  candidate: RecoveryReplacementCandidate,
  completion: { record: Record<string, unknown> }
): Promise<void> {
  const rows = (await pool.query(`SELECT id::text AS device_id, outlet_id::text AS outlet_id,
      status, journal_public_key_fingerprint
    FROM bar_local.devices
    WHERE business_id=$1::uuid
    ORDER BY id
    LIMIT 10001`, [candidate.business_id])).rows as Array<Record<string, unknown>>
  const rawProofs = completion.record.device_freshness_proofs
  if (rows.length < 1 || rows.length > 10000 || !Array.isArray(rawProofs)
      || rows.length !== Number(completion.record.registered_device_count)
      || rawProofs.length !== rows.length) {
    throw new Error('The current registered-till inventory differs from the signed recovery completion. Refresh every till watermark before activation.')
  }
  const proofByDevice = new Map<string, Record<string, unknown>>()
  for (const raw of rawProofs) {
    const proof = validateTillFreshnessProof(raw, candidate)
    const id = String(proof.device_id)
    if (proofByDevice.has(id)) throw new Error('The signed recovery completion contains a duplicate till identity.')
    proofByDevice.set(id, proof)
  }
  const seen = new Set<string>()
  for (const row of rows) {
    const deviceId = String(row.device_id ?? '')
    const outletId = String(row.outlet_id ?? '')
    const status = String(row.status ?? '')
    const fingerprint = typeof row.journal_public_key_fingerprint === 'string'
      ? row.journal_public_key_fingerprint : ''
    const proof = proofByDevice.get(deviceId)
    if (!ID.test(deviceId) || !ID.test(outletId) || !candidate.outlet_ids.includes(outletId)
        || !['active', 'revoked'].includes(status) || !/^[a-f0-9]{64}$/.test(fingerprint)
        || !proof || seen.has(deviceId) || proof.outlet_id !== outletId
        || proof.journal_key_fingerprint !== fingerprint) {
      throw new Error('A registered till was added, removed, moved, revoked with a different key, or lacks a matching signed current watermark. Keep the candidate isolated and refresh the complete inventory.')
    }
    seen.add(deviceId)
  }
  if (seen.size !== proofByDevice.size) {
    throw new Error('The signed till completion contains an identity no longer registered to this Bar; activation remains blocked.')
  }
}

export async function persistOfflineTillFreshnessCompletion(options: {
  config: ServiceConfig
  candidate: RecoveryReplacementCandidate
  registeredDevices: readonly { device_id: string; outlet_id: string; journal_key_fingerprint: string }[]
  proofs: readonly Record<string, unknown>[]
  now?: () => Date
}): Promise<{ sha256: string; record: Record<string, unknown> }> {
  const { config, candidate } = options
  if (!config.setupSecret || candidate.state !== 'fenced_reconciliation' || !candidate.activation_proof_sha256
      || options.registeredDevices.length === 0 || options.registeredDevices.length > 10000
      || options.proofs.length !== options.registeredDevices.length) {
    throw new Error('A complete registered-till proof set after the external fence is required before recording freshness coverage.')
  }
  const fencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const fenceInfo = await lstat(fencePath)
  assertRegularUnlinked(fenceInfo, 'Verified old-host fence proof')
  if (fenceInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
  const verifiedFence = await verifyOfflineFenceProof(config, candidate, JSON.parse(await readFile(fencePath, 'utf8')), (options.now ?? (() => new Date()))())
  if (verifiedFence.sha256 !== candidate.activation_proof_sha256) throw new Error('The current old-host fence proof changed; till coverage was not recorded.')
  await readOfflineFinalWalReplayBarrier(config, candidate, verifiedFence.proof, verifiedFence.sha256)
  const expected = new Map(options.registeredDevices.map(device => [device.device_id, device]))
  if (expected.size !== options.registeredDevices.length) throw new Error('The registered till inventory contains duplicate identities.')
  const proofs = options.proofs.map(proof => validateTillFreshnessProof(proof, candidate)).sort((left, right) => String(left.device_id).localeCompare(String(right.device_id)))
  const seen = new Set<string>()
  for (const proof of proofs) {
    const id = String(proof.device_id)
    const device = expected.get(id)
    if (!device || seen.has(id) || proof.outlet_id !== device.outlet_id
        || proof.journal_key_fingerprint !== device.journal_key_fingerprint
        || proof.provider_proof_sha256 !== verifiedFence.sha256
        || proof.final_primary_lsn !== verifiedFence.proof.final_primary_lsn
        || Date.parse(String(proof.challenge_issued_at)) < Date.parse(verifiedFence.proof.completed_at)) {
      throw new Error('A till freshness receipt is missing, duplicated, or does not bind to the registered outlet, key, and final fenced WAL.')
    }
    seen.add(id)
  }
  if (seen.size !== expected.size) throw new Error('At least one registered till has no signed current-watermark proof; candidate remains isolated.')
  const now = (options.now ?? (() => new Date()))()
  if (!Number.isFinite(now.getTime())) throw new Error('Candidate system time is invalid; till freshness was not recorded.')
  if (proofs.some(proof => Date.parse(String(proof.response_signed_at)) > now.getTime())) throw new Error('The signed till response is later than the candidate system time; freshness was not recorded.')
  const freshnessAsOf = new Date(Math.max(...proofs.map(proof => Date.parse(String(proof.challenge_issued_at))))).toISOString()
  const payload = {
    format: 'bar-local-replacement-device-freshness-completion',
    version: 2,
    candidate_id: candidate.candidate_id,
    business_id: candidate.business_id,
    authority_id: candidate.authority_id,
    authority_epoch: candidate.authority_epoch,
    provider_proof_sha256: verifiedFence.sha256,
    final_primary_lsn: verifiedFence.proof.final_primary_lsn,
    registered_device_count: expected.size,
    freshness_as_of: freshnessAsOf,
    created_at: now.toISOString(),
    device_freshness_proofs: proofs
  }
  const record = { ...payload, storage_signature: signHmacHex(config.setupSecret, payload) }
  const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'till-freshness-completions')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const directoryInfo = await lstat(directory)
  assertRegularUnlinked(directoryInfo, 'Till freshness completion directory', true)
  if ((await realpath(directory)).toLowerCase() !== directory.toLowerCase()) throw new Error('The till freshness completion directory resolves through a link.')
  const bytes = Buffer.from(stableJson(record), 'utf8')
  const digest = sha256(bytes)
  const completionPath = path.join(directory, `${digest}.json`)
  const existing = await lstat(completionPath).catch(() => null)
  if (existing) {
    assertRegularUnlinked(existing, 'Saved till freshness completion')
    if (existing.size > 8 * 1024 * 1024 || sha256(await readFile(completionPath)) !== digest) throw new Error('The saved append-only till freshness completion changed.')
  } else await writeDurableRecoveryProof(completionPath, bytes)
  return { sha256: digest, record }
}

export async function readOfflineTillFreshnessCompletion(config: ServiceConfig, candidate: RecoveryReplacementCandidate,
  expectedSha256?: string): Promise<{ sha256: string; record: Record<string, unknown> }> {
  if (!config.setupSecret || !candidate.activation_proof_sha256) throw new Error('The authenticated candidate and protected setup key are required to verify till completeness.')
  const directory = path.join(candidate.candidate_data_dir, '.bar-recovery', 'till-freshness-completions')
  const directoryInfo = await lstat(directory)
  assertRegularUnlinked(directoryInfo, 'Till freshness completion directory', true)
  if ((await realpath(directory)).toLowerCase() !== directory.toLowerCase()) throw new Error('The till freshness completion directory resolves through a link.')
  const names = await readdir(directory)
  if (!names.length || names.length > 1000) throw new Error('No bounded, authenticated append-only till freshness completion is available.')
  if (names.some(name => !/^[a-f0-9]{64}\.json$/.test(name))) throw new Error('The append-only till freshness completion directory contains an unrecognized entry.')
  const records: Array<{ sha256: string; record: Record<string, unknown> }> = []
  for (const name of names.filter(value => /^[a-f0-9]{64}\.json$/.test(value))) {
    const filePath = path.join(directory, name)
    const info = await lstat(filePath)
    assertRegularUnlinked(info, 'Till freshness completion')
    if (info.size > 8 * 1024 * 1024) throw new Error('A till freshness completion exceeds the supported size.')
    const bytes = await readFile(filePath)
    const digest = sha256(bytes)
    if (name !== `${digest}.json`) throw new Error('An append-only till freshness completion failed its filename digest check.')
    if (expectedSha256 && expectedSha256 !== digest) continue
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    if (!isRecord(value)) throw new Error('The till freshness completion is malformed.')
    const { storage_signature: signature, ...payload } = value
    // Version 1 receipts predate the completion timestamp. Their till proofs
    // still bind the device-signed response to the post-fence challenge window;
    // version 2 additionally proves that each response existed by record time.
    const legacyCompletion = value.version === 1
    const currentCompletion = value.version === 2
    const expectedKeys = ['format', 'version', 'candidate_id', 'business_id', 'authority_id', 'authority_epoch', 'provider_proof_sha256', 'final_primary_lsn', 'registered_device_count', 'freshness_as_of',
      ...(currentCompletion ? ['created_at'] : []), 'device_freshness_proofs', 'storage_signature'].sort()
    const createdAt = currentCompletion ? Date.parse(String(payload.created_at ?? '')) : null
    if (Object.keys(value).sort().join('|') !== expectedKeys.join('|')
        || !safeEqualHex(String(signature ?? ''), signHmacHex(config.setupSecret, payload))
        || payload.format !== 'bar-local-replacement-device-freshness-completion' || (!legacyCompletion && !currentCompletion)
        || payload.candidate_id !== candidate.candidate_id || payload.business_id !== candidate.business_id
        || payload.authority_id !== candidate.authority_id || Number(payload.authority_epoch) !== candidate.authority_epoch
        || payload.provider_proof_sha256 !== candidate.activation_proof_sha256
        || typeof payload.final_primary_lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(payload.final_primary_lsn)
        || !Number.isSafeInteger(payload.registered_device_count) || Number(payload.registered_device_count) < 1 || Number(payload.registered_device_count) > 10000
        || !Array.isArray(payload.device_freshness_proofs) || payload.device_freshness_proofs.length !== Number(payload.registered_device_count)
        || typeof payload.freshness_as_of !== 'string' || !Number.isFinite(Date.parse(payload.freshness_as_of))
        || new Date(Date.parse(payload.freshness_as_of)).toISOString() !== payload.freshness_as_of
        || (currentCompletion && (typeof payload.created_at !== 'string' || !Number.isFinite(createdAt)
          || new Date(createdAt as number).toISOString() !== payload.created_at || (createdAt as number) > Date.now()))) {
      throw new Error('The till freshness completion signature or candidate, authority, epoch, or proof inventory is invalid.')
    }
    const proofs = payload.device_freshness_proofs.map(proof => validateTillFreshnessProof(proof, candidate))
    const ids = new Set(proofs.map(proof => String(proof.device_id)))
    const latestChallengeIssuedAt = Math.max(...proofs.map(proof => Date.parse(String(proof.challenge_issued_at))))
    if (ids.size !== proofs.length || proofs.some(proof => proof.provider_proof_sha256 !== payload.provider_proof_sha256
        || proof.final_primary_lsn !== payload.final_primary_lsn)
        || Date.parse(String(payload.freshness_as_of)) !== latestChallengeIssuedAt) throw new Error('The till freshness completion contains duplicate devices or mismatched final-WAL evidence.')
    const fencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
    const fenceInfo = await lstat(fencePath)
    assertRegularUnlinked(fenceInfo, 'Verified old-host fence proof')
    if (fenceInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
    const fence = await verifyOfflineFenceProof(config, candidate, JSON.parse(await readFile(fencePath, 'utf8')))
    if (fence.sha256 !== payload.provider_proof_sha256 || fence.proof.final_primary_lsn !== payload.final_primary_lsn) throw new Error('The till freshness completion does not match the current external fence proof and final WAL.')
    await readOfflineFinalWalReplayBarrier(config, candidate, fence.proof, fence.sha256)
    if (proofs.some(proof => Date.parse(String(proof.challenge_issued_at)) < Date.parse(fence.proof.completed_at)
        || (currentCompletion && Date.parse(String(proof.response_signed_at)) > (createdAt as number)))) {
      throw new Error('A till response does not postdate the old-host fence or precede its signed completion record.')
    }
    records.push({ sha256: digest, record: value })
  }
  if (!records.length) throw new Error('No valid till freshness completion matches the requested digest.')
  if (expectedSha256 && records.length !== 1) throw new Error('The requested till freshness completion is ambiguous.')
  records.sort((left, right) => Date.parse(String(right.record.freshness_as_of)) - Date.parse(String(left.record.freshness_as_of)))
  if (!expectedSha256 && records.length > 1 && Date.parse(String(records[0].record.freshness_as_of)) === Date.parse(String(records[1].record.freshness_as_of))
      && stableJson(records[0].record) !== stableJson(records[1].record)) throw new Error('Two till freshness completions have the same time and conflict; preserve the isolated candidate.')
  return records[0]
}

export async function writeActivatedCandidateMarker(config: ServiceConfig, candidate: RecoveryReplacementCandidate, proofSha256: string, activatedAt = new Date().toISOString()): Promise<void> {
  if (!config.setupSecret || !/^[a-f0-9]{64}$/.test(proofSha256) || !Number.isFinite(Date.parse(activatedAt))) throw new Error('The candidate activation record is incomplete.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = { ...candidate, state: 'activated', activation_proof_sha256: proofSha256, activated_at: activatedAt }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, { ...payload, signature: marker.signature })
  })
}

async function writeCandidateMarker(config: ServiceConfig, candidate: RecoveryReplacementCandidate, state: RecoveryReplacementCandidate['state'], proofSha256: string | null, activatedAt: string | null): Promise<void> {
  if (!config.setupSecret) throw new Error('The protected local setup secret is unavailable.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...candidate,
      state,
      activation_proof_sha256: proofSha256,
      activated_at: activatedAt
    }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, { ...payload, signature: marker.signature })
  })
}

/** Persist candidate journal status only after an immutable, setup-secret
 * signed completion records the exact current proof for every registered till. */
export async function updateOfflineRecoveryJournalCoverage(options: {
  config: ServiceConfig
  candidate: RecoveryReplacementCandidate
  deviceJournals: RecoveryReplacementCandidate['device_journals']
  pendingOperations: RecoveryReplacementCandidate['pending_operations']
  freshnessCompletionSha256?: string
}): Promise<void> {
  const { config, candidate } = options
  if (options.deviceJournals === 'unknown' && options.pendingOperations === 'unknown') {
    if (options.freshnessCompletionSha256) throw new Error('Unknown till coverage cannot reference a successful freshness completion.')
  } else if (options.deviceJournals === 'reconciled' && options.pendingOperations === 'reconciled'
      && typeof options.freshnessCompletionSha256 === 'string' && /^[a-f0-9]{64}$/.test(options.freshnessCompletionSha256)) {
    await readOfflineTillFreshnessCompletion(config, candidate, options.freshnessCompletionSha256)
  } else {
    throw new Error('Till journals and pending operations can be marked reconciled only with one authenticated complete freshness record.')
  }
  if (!config.setupSecret) throw new Error('The protected local setup secret is unavailable; journal coverage was not changed.')
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath) throw new Error('Replacement-candidate marker storage is not configured.')
  await withCandidateMarkerWrite(markerPath, async () => {
    const payload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...candidate,
      device_journals: options.deviceJournals,
      pending_operations: options.pendingOperations
    }
    const marker = { ...payload, signature: signRecoveryReplacementCandidate(payload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, {
      device_journals: options.deviceJournals,
      pending_operations: options.pendingOperations,
      signature: marker.signature
    })
  })
}

/**
 * The prior package-only refresh could mark both journal fields reconciled
 * even though the immutable restore report correctly retained unknown
 * coverage. Normalize only that exact, authenticated mismatch before
 * the recovery listener starts. The report is not rewritten; a torn marker
 * replacement is retried on the next startup and never opens trading routes.
 */
export async function demoteLegacyOwnerPackageCoverage(config: ServiceConfig): Promise<boolean> {
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || candidate.state === 'activated') return false
  const markerPath = config.recovery?.replacementCandidateStateFile
  if (!markerPath || !config.setupSecret) throw new Error('The protected replacement-candidate marker cannot be normalized without its local signing key.')
  let recoverPromotedStage = false
  let recoveredStageProofSha256: string | null = null
  if (candidate.state === 'staged') {
    const adminUrl = config.replication.adminDatabaseUrl
    if (!adminUrl) throw new Error('The staged replacement runtime cannot be checked against its authenticated candidate identity.')
    const admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-staged-candidate-restart-check')
    let state: Record<string, unknown> | undefined
    try {
      state = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
        current_setting('transaction_read_only') AS read_only,
        current_setting('data_directory') AS data_directory,
        current_setting('port')::int AS port,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
        (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch`)).rows[0]
    } finally { await admin.end() }
    const exactCandidate = Boolean(state && path.resolve(String(state.data_directory ?? '')).toLowerCase() === path.resolve(candidate.candidate_data_dir).toLowerCase()
      && Number(state.port) === candidate.candidate_port && String(state.system_identifier) === candidate.candidate_system_identifier
      && Number(state.authority_epoch) === candidate.authority_epoch)
    if (!exactCandidate) throw new Error('The staged replacement does not match the authenticated candidate identity. No recovery listener was opened.')
    if (state!.in_recovery === false && state!.read_only === 'off') {
      try {
        const proofPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
        const proofInfo = await lstat(proofPath)
        assertRegularUnlinked(proofInfo, 'Verified old-host fence proof')
        if (proofInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
        const verifiedFence = await verifyOfflineFenceProof(config, candidate, JSON.parse(await readFile(proofPath, 'utf8')))
        await readOfflineFinalWalReplayBarrier(config, candidate, verifiedFence.proof, verifiedFence.sha256)
        recoverPromotedStage = true
        recoveredStageProofSha256 = verifiedFence.sha256
      } catch {
        throw new Error('A staged replacement is already writable but has no independently signed fence and durable final-WAL receipt. No recovery listener was opened.')
      }
    } else if (state!.in_recovery !== true || state!.read_only !== 'on') {
      throw new Error('The staged replacement is not the exact isolated read-only restore or an authenticated post-promotion retry. No recovery listener was opened.')
    }
  }
  let demoteForMissingWalBarrier = false
  if (['fenced_reconciliation', 'activation_pending'].includes(candidate.state) && candidate.activation_proof_sha256) {
    let missingBarrierFence: { proof: OfflineFenceProof; sha256: string } | null = null
    try {
      const proofPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
      const proofInfo = await lstat(proofPath)
      assertRegularUnlinked(proofInfo, 'Verified old-host fence proof')
      if (proofInfo.size > 64 * 1024) throw new Error('The saved old-host fence proof exceeds the supported size.')
      const verifiedFence = await verifyOfflineFenceProof(config, candidate, JSON.parse(await readFile(proofPath, 'utf8')))
      if (verifiedFence.sha256 !== candidate.activation_proof_sha256) throw new Error('The old-host fence proof does not match the candidate marker.')
      missingBarrierFence = verifiedFence
      await readOfflineFinalWalReplayBarrier(config, candidate, verifiedFence.proof, verifiedFence.sha256)
      missingBarrierFence = null
    } catch {
      // Older releases persisted the reconciliation marker before proving
      // replay through the provider's final LSN. A recovery-mode cluster can
      // safely be returned to staged/read-only mode; a promoted cluster with
      // no durable replay receipt must remain completely unavailable.
      const adminUrl = config.replication.adminDatabaseUrl
      if (!adminUrl) throw new Error('A pending replacement marker has no authenticated final-WAL replay receipt and its candidate identity cannot be inspected.')
      const admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-final-wal-legacy-check')
      let state: Record<string, unknown> | undefined
      try {
        state = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
          current_setting('transaction_read_only') AS read_only,
          current_setting('data_directory') AS data_directory,
          current_setting('port')::int AS port,
          (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
          pg_last_wal_replay_lsn()::text AS replay_lsn,
          (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch`)).rows[0]
      } finally { await admin.end() }
      const exactCandidate = Boolean(state && path.resolve(String(state.data_directory ?? '')).toLowerCase() === path.resolve(candidate.candidate_data_dir).toLowerCase()
        && Number(state.port) === candidate.candidate_port && String(state.system_identifier) === candidate.candidate_system_identifier
        && Number(state.authority_epoch) === candidate.authority_epoch)
      if (!exactCandidate) {
        throw new Error('A pending replacement marker has no authenticated final-WAL receipt and the connected PostgreSQL identity cannot be verified. No recovery listener was opened.')
      }
      if (state!.in_recovery === false && state!.read_only === 'off') {
        if (!missingBarrierFence || !promotionFenceReplayBarrierReached(missingBarrierFence.proof, state!.replay_lsn)) {
          throw new Error('A promoted replacement lacks authenticated proof that PostgreSQL replay reached the signed final WAL position. No recovery listener was opened.')
        }
        await persistOfflineFinalWalReplayBarrier(config, candidate, missingBarrierFence.proof, missingBarrierFence.sha256, String(state!.replay_lsn))
      } else if (state!.in_recovery === true && state!.read_only === 'on') {
        if (missingBarrierFence && promotionFenceReplayBarrierReached(missingBarrierFence.proof, state!.replay_lsn)) {
          await persistOfflineFinalWalReplayBarrier(config, candidate, missingBarrierFence.proof, missingBarrierFence.sha256, String(state!.replay_lsn))
        }
        demoteForMissingWalBarrier = true
      } else {
        throw new Error('A pending replacement candidate without a final-WAL receipt is not safely paused. No recovery listener was opened.')
      }
    }
  }
  const reportPath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'restore-report.json')
  const reportBytes = await readFile(reportPath)
  if (sha256(reportBytes) !== candidate.restore_report_sha256) throw new Error('The recovery report changed; legacy candidate coverage was not normalized.')
  const parsed: unknown = JSON.parse(reportBytes.toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The recovery report is invalid; legacy candidate coverage was not normalized.')
  const report = parsed as Record<string, unknown>
  const reportMatches = report.verified === true && report.candidate_id === candidate.candidate_id
    && report.business_id === candidate.business_id && report.authority_id === candidate.authority_id
    && Number(report.authority_epoch) === candidate.authority_epoch
  if ((demoteForMissingWalBarrier || recoverPromotedStage) && !reportMatches) {
    throw new Error('The authenticated restore report does not match this candidate; its recovery state was not normalized.')
  }
  const legacyCoverageMismatch = reportMatches && report.device_journals === 'unknown' && report.pending_operations === 'unknown'
    && candidate.device_journals === 'reconciled' && candidate.pending_operations === 'reconciled'
  let demoteLegacyCoverage = false
  if (legacyCoverageMismatch) {
    try { await readOfflineTillFreshnessCompletion(config, candidate) }
    catch { demoteLegacyCoverage = true }
  }
  if (!demoteForMissingWalBarrier && !demoteLegacyCoverage && !recoverPromotedStage) return false

  await withCandidateMarkerWrite(markerPath, async () => {
    const stored: unknown = JSON.parse(await readFile(markerPath, 'utf8'))
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('The saved replacement marker changed before legacy coverage could be normalized.')
    const { signature: storedSignature, ...storedPayload } = stored as Record<string, unknown>
    const { signature: currentSignature, ...currentPayload } = candidate
    if (storedSignature !== currentSignature || stableJson(storedPayload) !== stableJson(currentPayload)) {
      throw new Error('The saved replacement marker changed before legacy coverage could be normalized.')
    }
    const nextPayload: Omit<RecoveryReplacementCandidate, 'signature'> = {
      ...currentPayload,
      ...(demoteForMissingWalBarrier ? {
        state: 'staged' as const,
        activation_proof_sha256: null,
        activated_at: null
      } : {}),
      ...(recoverPromotedStage ? {
        state: 'fenced_reconciliation' as const,
        activation_proof_sha256: recoveredStageProofSha256,
        activated_at: null
      } : {}),
      ...(demoteForMissingWalBarrier || demoteLegacyCoverage || recoverPromotedStage ? {
        device_journals: 'unknown' as const,
        pending_operations: 'unknown' as const
      } : {})
    }
    const marker = { ...nextPayload, signature: signRecoveryReplacementCandidate(nextPayload, config.setupSecret as string) }
    const temporary = `${markerPath}.${randomUUID()}.tmp`
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(marker)); await handle.sync() } finally { await handle.close() }
    await rename(temporary, markerPath)
    await fsyncDirectory(path.dirname(markerPath))
    Object.assign(candidate as unknown as Record<string, unknown>, nextPayload, { signature: marker.signature })
  })
  return true
}

async function ensureCandidatePromotionEnabled(dataDir: string): Promise<void> {
  const configPath = path.join(dataDir, 'postgresql.auto.conf')
  const current = await readFile(configPath, 'utf8')
  const lines = current.split(/\r?\n/)
  const readOnly = lines.filter(line => /^\s*default_transaction_read_only\s*=/.test(line))
  if (readOnly.length !== 1) {
    throw new Error('The staged candidate does not have one unambiguous read-only setting. It was not promoted.')
  }
  if (/^\s*default_transaction_read_only\s*=\s*off\s*(?:#.*)?$/i.test(readOnly[0])) return
  if (!/^\s*default_transaction_read_only\s*=\s*on\s*(?:#.*)?$/i.test(readOnly[0])) throw new Error('The staged candidate is not in its expected read-only configuration. It was not promoted.')
  const updated = lines.map(line => /^\s*default_transaction_read_only\s*=/.test(line) ? 'default_transaction_read_only=off' : line).join('\n')
  const temporary = `${configPath}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(updated); await handle.sync() } finally { await handle.close() }
  await rename(temporary, configPath)
  await fsyncDirectory(path.dirname(configPath))
}

/** Establish the externally fenced, writable-but-nonoperational reconciliation
 * phase. The authority epoch is deliberately unchanged and the HTTP service
 * continues to reject all ordinary trading routes. */
export async function prepareOfflineRecoveryCandidateReconciliation(options: {
  config: ServiceConfig
  proofInput: unknown
  keyBundle: RecoveryKeyBundle
  passphrase: string
  now?: () => Date
}): Promise<{ candidate_id: string; state: 'fenced_reconciliation'; authority_epoch: number; final_primary_lsn: string; restart_required: true }> {
  const { config } = options
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['staged', 'fenced_reconciliation'].includes(candidate.state) || !config.recovery?.replacementCandidateMode) {
    throw new Error('Only an isolated staged candidate can enter fenced exact-operation reconciliation.')
  }
  const keys = unlockRecoveryKeys(options.keyBundle, options.passphrase)
  const importedBackupKey = backupKeyMaterial(keys)
  const localBackupKey = (await import('./backup.js')).loadEncryptionKey({ keyFile: config.backup.keyFile })
  if (importedBackupKey.fingerprint !== localBackupKey.fingerprint) throw new Error('The supplied owner recovery key does not match the staged candidate package.')
  const localWalKey = (await readFile(config.recovery.walKeyFile ?? '', 'utf8')).trim()
  if (localWalKey !== keys.wal_key) throw new Error('The supplied owner recovery key bundle does not match the staged WAL recovery key.')
  const verified = await verifyOfflineFenceProof(config, candidate, options.proofInput, (options.now ?? (() => new Date()))())
  const evidencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const canonicalProof = Buffer.from(stableJson(verified.proof))
  if (candidate.state === 'fenced_reconciliation') {
    if (candidate.activation_proof_sha256 !== verified.sha256 || sha256(await readFile(evidencePath)) !== verified.sha256) {
      throw new Error('A reconciliation retry must use the same externally signed host-and-storage fence proof.')
    }
  } else {
    const priorProof = await lstat(evidencePath).catch(() => null)
    if (priorProof) {
      if (priorProof.isSymbolicLink() || !priorProof.isFile() || priorProof.size > 64 * 1024 || sha256(await readFile(evidencePath)) !== verified.sha256) {
        throw new Error('A prior fence-proof file does not match the verified provider proof; candidate preparation remains blocked.')
      }
    } else {
      // Persist the provider authorization before any candidate state may
      // expose fenced reconciliation. The marker transition occurs only after
      // the final replay boundary and candidate promotion are confirmed.
      await writeDurableRecoveryProof(evidencePath, canonicalProof)
    }
  }

  const adminUrl = config.replication.adminDatabaseUrl
  if (!adminUrl) throw new Error('A protected local PostgreSQL administrative connection is required for fenced reconciliation.')
  const deadline = Date.now() + 5 * 60 * 1000
  let admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-fenced-reconciliation')
  let reachedLsn: string | null = null
  let prepared = false
  try {
    const initial = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
      current_setting('transaction_read_only') AS read_only,
      current_setting('data_directory') AS data_directory,
      current_setting('port')::int AS port,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
      (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
      pg_last_wal_replay_lsn()::text AS replay_lsn`)).rows[0]
    if (!initial || path.resolve(String(initial.data_directory)).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(initial.port) !== candidate.candidate_port || String(initial.system_identifier) !== candidate.candidate_system_identifier
      || Number(initial.authority_epoch) !== candidate.authority_epoch) {
      throw new Error('The connected PostgreSQL process or authority epoch no longer matches the staged candidate.')
    }
    if (initial.in_recovery === true) {
      if (initial.read_only !== 'on') throw new Error('The isolated candidate must remain read-only while WAL is being reconciled.')
      await admin.query('SELECT pg_wal_replay_resume()')
      while (Date.now() < deadline) {
        const row = (await admin.query('SELECT pg_last_wal_replay_lsn()::text AS replay_lsn, pg_is_in_recovery() AS in_recovery')).rows[0]
        reachedLsn = typeof row?.replay_lsn === 'string' ? row.replay_lsn : null
        if (row?.in_recovery === true && reachedLsn && promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) break
        if (row?.in_recovery !== true) throw new Error('PostgreSQL left recovery before the signed old-primary final WAL position was reached.')
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      if (!reachedLsn || !promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) {
        throw new Error('The candidate has not replayed through the signed old-primary final WAL position. Keep trading blocked and restore the missing WAL segments before continuing.')
      }
      await persistOfflineFinalWalReplayBarrier(config, candidate, verified.proof, verified.sha256, reachedLsn,
        (options.now ?? (() => new Date()))())
      await ensureCandidatePromotionEnabled(candidate.candidate_data_dir)
      await admin.query('SELECT pg_reload_conf()')
      const promoted = (await admin.query('SELECT pg_promote(true, 60) AS promoted')).rows[0]
      if (promoted?.promoted !== true) throw new Error('PostgreSQL did not confirm promotion of the fenced candidate.')
    } else if (initial.in_recovery === false && initial.read_only === 'off') {
      reachedLsn = typeof initial.replay_lsn === 'string' ? initial.replay_lsn : null
      if (reachedLsn && promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) {
        await persistOfflineFinalWalReplayBarrier(config, candidate, verified.proof, verified.sha256, reachedLsn,
          (options.now ?? (() => new Date()))())
      } else {
        // PostgreSQL returns NULL after a normal restart. In that case only the
        // immutable receipt written before promotion can prove the historical
        // replay point; current primary WAL is never used as a substitute.
        const durableBarrier = await readOfflineFinalWalReplayBarrier(config, candidate, verified.proof, verified.sha256)
        reachedLsn = durableBarrier.record.observed_replay_lsn
      }
      if (!reachedLsn || !promotionFenceReplayBarrierReached(verified.proof, reachedLsn)) {
        throw new Error('The candidate has no authenticated replay evidence through the signed final-primary WAL position.')
      }
    } else {
      throw new Error('The candidate is neither an isolated read-only restore nor an exact fenced-reconciliation retry.')
    }
    while (Date.now() < deadline) {
      const active = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
        current_setting('transaction_read_only') AS read_only,
        (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier`)).rows[0]
      if (active?.in_recovery === false && active.read_only === 'off'
        && Number(active.authority_epoch) === candidate.authority_epoch
        && String(active.system_identifier) === candidate.candidate_system_identifier) {
        prepared = true
        break
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  } finally {
    await admin.end()
  }
  if (!prepared) throw new Error('The candidate did not enter the expected fenced reconciliation state; authority epoch and operational routes remain blocked.')
  await readOfflineFinalWalReplayBarrier(config, candidate, verified.proof, verified.sha256)
  if (candidate.state === 'staged') await writeCandidateMarker(config, candidate, 'fenced_reconciliation', verified.sha256, null)
  return { candidate_id: candidate.candidate_id, state: 'fenced_reconciliation', authority_epoch: candidate.authority_epoch,
    final_primary_lsn: verified.proof.final_primary_lsn, restart_required: true }
}

/** Consume a provider signature and advance the exact authority epoch only
 * after the recovered DB has been promoted from its paused read-only state.
 * The proof and local pending marker are persisted before changing PostgreSQL;
 * retrying after an uncertain response reuses that same proof ID. */
export async function activateOfflineRecoveryCandidate(options: {
  config: ServiceConfig
  pool: Pool
  proofInput: unknown
  freshnessCompletionSha256: string
  keyBundle: RecoveryKeyBundle
  passphrase: string
  now?: () => Date
}): Promise<{ promoted: true; authority_epoch: number; candidate_id: string; replayed: boolean; restart_required: true }> {
  const { config, pool } = options
  const candidate = config.recovery?.replacementCandidate
  if (!candidate || !['fenced_reconciliation', 'activation_pending'].includes(candidate.state) || !config.recovery?.replacementCandidateMode) throw new Error('Only a fenced-reconciliation or exact activation-retry candidate can be activated.')
  if (candidate.external_assets !== 'complete' && candidate.external_assets !== 'database_embedded_only') throw new Error('External-file coverage is incomplete or unknown. Reconcile every required file before activation.')
  if (candidate.device_journals !== 'reconciled' || candidate.pending_operations !== 'reconciled') throw new Error('Protected till journals and pending local operations are not reconciled. Preserve them and finish reconciliation before activation.')
  const freshnessCompletion = await readOfflineTillFreshnessCompletion(config, candidate, options.freshnessCompletionSha256)
  await assertTillCompletionMatchesCurrentDeviceRegistry(pool, candidate, freshnessCompletion)
  const keys = unlockRecoveryKeys(options.keyBundle, options.passphrase)
  const importedBackupKey = backupKeyMaterial(keys)
  const localBackupKey = (await import('./backup.js')).loadEncryptionKey({ keyFile: config.backup.keyFile })
  if (importedBackupKey.fingerprint !== localBackupKey.fingerprint) throw new Error('The supplied owner recovery key does not match the staged candidate package.')
  const localWalKey = (await readFile(config.recovery.walKeyFile ?? '', 'utf8')).trim()
  if (localWalKey !== keys.wal_key) throw new Error('The supplied owner recovery key bundle does not match the staged WAL recovery key.')
  const verified = await verifyOfflineFenceProof(config, candidate, options.proofInput, (options.now ?? (() => new Date()))())
  const evidencePath = path.join(candidate.candidate_data_dir, '.bar-recovery', 'fence-proof.json')
  const finalWalReplayBarrier = await readOfflineFinalWalReplayBarrier(config, candidate, verified.proof, verified.sha256)
  await verifyCandidateReplayBarrierRuntime(pool, candidate, true)
  if (candidate.state === 'activation_pending' || candidate.state === 'fenced_reconciliation') {
    const proofInfo = await lstat(evidencePath)
    if (proofInfo.isSymbolicLink() || !proofInfo.isFile() || proofInfo.size > 64 * 1024
        || candidate.activation_proof_sha256 !== verified.sha256 || sha256(await readFile(evidencePath)) !== verified.sha256) {
      throw new Error('An activation retry must reuse the exact provider proof already recorded for this candidate.')
    }
  }
  if (candidate.state === 'fenced_reconciliation') {
    await writeCandidateMarker(config, candidate, 'activation_pending', verified.sha256, null)
  }

  const adminUrl = config.replication.adminDatabaseUrl
  if (!adminUrl) throw new Error('A protected local PostgreSQL administrative connection is required to promote this candidate.')
  let admin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-offline-replacement-activation')
  let promoted = false
  try {
    const state = (await admin.query(`SELECT pg_is_in_recovery() AS in_recovery,
      current_setting('transaction_read_only') AS read_only,
      current_setting('data_directory') AS data_directory,
      current_setting('port')::int AS port,
      (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier,
      (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch`)).rows[0]
    if (!state || path.resolve(String(state.data_directory)).toLowerCase() !== path.resolve(candidate.candidate_data_dir).toLowerCase()
      || Number(state.port) !== candidate.candidate_port || String(state.system_identifier) !== candidate.candidate_system_identifier
      || ![candidate.authority_epoch, candidate.authority_epoch + 1].includes(Number(state.authority_epoch))
      || state.in_recovery !== false || state.read_only !== 'off') {
      throw new Error('The connected PostgreSQL identity, writable state, final-WAL barrier or authority epoch no longer matches this fenced candidate.')
    }
    if (state.in_recovery === false && state.read_only === 'off' && Number(state.authority_epoch) === candidate.authority_epoch) {
      promoted = true
    } else if (state.in_recovery === false && state.read_only === 'off' && Number(state.authority_epoch) === candidate.authority_epoch + 1) {
      promoted = true
    } else {
      throw new Error('Final authority activation requires a candidate already promoted through the signed final-WAL barrier in fenced reconciliation. Use Prepare reconciliation first.')
    }
  } finally {
    await admin.end()
  }
  if (!promoted) throw new Error('The PostgreSQL candidate promotion was not confirmed.')

  const deadline = Date.now() + 60000
  let activeAdmin: ReplicationClient | null = null
  let authorityEpoch = candidate.authority_epoch
  while (Date.now() < deadline) {
    try {
      activeAdmin = await (await import('./replication.js')).connectPostgres(adminUrl, 'bar-local-offline-replacement-activation')
      const active = (await activeAdmin.query(`SELECT pg_is_in_recovery() AS in_recovery,
        current_setting('transaction_read_only') AS read_only,
        (bar_local.service_authority()->>'authority_epoch')::bigint AS authority_epoch,
        (SELECT system_identifier::text FROM pg_control_system()) AS system_identifier`)).rows[0]
      if (active?.in_recovery === false && active.read_only === 'off'
        && String(active.system_identifier) === candidate.candidate_system_identifier) {
        authorityEpoch = Number(active.authority_epoch)
        break
      }
      await activeAdmin.end()
      activeAdmin = null
    } catch { await activeAdmin?.end().catch(() => {}); activeAdmin = null }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await activeAdmin?.end()
  if (authorityEpoch !== candidate.authority_epoch && authorityEpoch !== candidate.authority_epoch + 1) throw new Error('Promoted PostgreSQL did not expose the expected candidate authority epoch.')

  const evidence = {
    method: 'offline_candidate_restore',
    provider_signature_verified: 'true',
    candidate_id: candidate.candidate_id,
    business_id: candidate.business_id,
    authority_id: candidate.authority_id,
    authority_epoch: candidate.authority_epoch,
    candidate_instance_id: candidate.candidate_instance_id,
    candidate_system_identifier: candidate.candidate_system_identifier,
    candidate_readonly_identity_verified: true,
    restore_verified: true,
    external_assets: candidate.external_assets,
    device_journals: candidate.device_journals,
    pending_operations: candidate.pending_operations,
    inventory_sha256: candidate.inventory_sha256,
    restore_report_sha256: candidate.restore_report_sha256,
    device_freshness_completion_sha256: freshnessCompletion.sha256,
    device_freshness_proofs: freshnessCompletion.record.device_freshness_proofs,
    device_freshness_final_primary_lsn: freshnessCompletion.record.final_primary_lsn,
    final_wal_replay_barrier_sha256: finalWalReplayBarrier.sha256,
    final_wal_observed_replay_lsn: finalWalReplayBarrier.record.observed_replay_lsn,
    provider_proof_sha256: verified.sha256,
    old_primary_fence_proof: verified.proof
  }
  // Keep the checked device registry and operation outcome set stable through
  // the proof-consuming epoch transition. Use the same authority -> failover
  // lock order as the promotion RPC and normal local writes before taking
  // table locks; this drains existing writers without creating an inverse
  // lock order. The replacement candidate exposes no ordinary write routes,
  // and post-fence replay is blocked once its marker enters activation_pending.
  const activationClient = await pool.connect()
  let activationTransactionOpen = false
  let promotedResult: Record<string, unknown> | null = null
  try {
    await activationClient.query('BEGIN')
    activationTransactionOpen = true
    await activationClient.query('SELECT singleton FROM bar_local.authority WHERE singleton FOR UPDATE')
    await activationClient.query('SELECT singleton FROM bar_local.failover_state WHERE singleton FOR UPDATE')
    await activationClient.query('LOCK TABLE bar_local.devices IN SHARE MODE')
    await activationClient.query('LOCK TABLE bar_local.operations IN SHARE MODE')

    await assertTillCompletionMatchesCurrentDeviceRegistry(activationClient, candidate, freshnessCompletion)
    const unresolvedOperations = (await activationClient.query(`SELECT operation_id::text AS operation_id
      FROM bar_local.operations
      WHERE authority_id=$1::uuid AND business_id=$2::uuid AND status='executing'
      LIMIT 1`, [candidate.authority_id, candidate.business_id])).rows
    if (unresolvedOperations.length) {
      throw new Error('A saved financial operation still has an unknown executing outcome on the isolated candidate. Resolve that exact operation before changing the Bar authority epoch.')
    }

    const promotion = await activationClient.query(`SELECT bar_local.service_failover_promote_offline_candidate(
        $1::uuid, $2::text, $3::text, $4::bigint, $5::jsonb) AS result`, [
      candidate.candidate_id,
      candidate.candidate_instance_id,
      candidate.candidate_system_identifier,
      candidate.authority_epoch,
      evidence
    ])
    promotedResult = promotion.rows[0]?.result && typeof promotion.rows[0].result === 'object'
      && !Array.isArray(promotion.rows[0].result)
      ? promotion.rows[0].result as Record<string, unknown> : null
    if (!promotedResult || promotedResult.promoted !== true || Number(promotedResult.authority_epoch) !== candidate.authority_epoch + 1) {
      throw new Error('The proof-consuming local authority epoch transition did not confirm. The service remains in isolated recovery mode.')
    }
    await activationClient.query('COMMIT')
    activationTransactionOpen = false
  } catch (error) {
    if (activationTransactionOpen) await activationClient.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    activationClient.release()
  }
  await writeActivatedCandidateMarker(config, candidate, verified.sha256, new Date().toISOString())
  return { promoted: true, authority_epoch: candidate.authority_epoch + 1, candidate_id: candidate.candidate_id, replayed: promotedResult.replayed === true, restart_required: true }
}
