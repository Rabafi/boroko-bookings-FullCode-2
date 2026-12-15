import { createHash } from 'node:crypto'
import { canonicalJson } from '@tsa-bonno/bar-contracts'
import type { CloudRecoveryScopeV1 } from './cloudRecovery.js'
import type { Pool, PoolClient } from '../pg.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/
const MAX_BATCHES = 25_000
const MAX_INVENTORY_EVENTS = 250_000
const MAX_INVENTORY_MANIFEST_BYTES = 8 * 1024 * 1024
const MAX_LEGACY_BACKUP_MANIFESTS = 25_000
const MAX_LEGACY_BACKUP_MANIFEST_BYTES = 8 * 1024 * 1024
const SUPPORTED_DATABASE_SOURCES = Object.freeze([
  'bar_local.export_batches.manifest: database JSON; events are cross-checked against export_batch_items and outbox',
  'bar_local.cashup_proof_attachments.content: database bytea; candidate restore verifies cashup.proof_refs',
  'bar_local.business.profile.logo_data_url: database JSON value; candidate restore verifies canonical PNG',
  'bar_local.bank_statement_imports: database ledger rows and statement hash; original file bytes are not retained',
  'bar_local.backup_manifests: database metadata restored with PostgreSQL; referenced historical local backup copies are explicitly excluded as non-operational'
])

export type CloudRecoveryInventoryQueryV1 = Pick<Pool, 'connect'>

export interface CloudRecoveryEmbeddedFileRecordV1 {
  readonly source: 'bar_local.export_batches.manifest'
  readonly record_id: string
  readonly business_id: string
  readonly outlet_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly bytes: number
  readonly sha256: string
  readonly destination: 'postgresql:bar_local.export_batches.manifest'
}

/** Exact metadata tuple used to compare optional historical local-backup rows across restore. file_name is hashed only and never treated as a path. */
export interface CloudRecoveryLegacyBackupManifestRowV1 {
  readonly id: string
  readonly kind: string
  readonly file_name: string
  readonly file_hash: string
  readonly from_sequence: string | null
  readonly to_sequence: string | null
  readonly verified_at_utc: string | null
  readonly created_at_utc: string
}

export interface CloudRecoveryDatabaseFileInventoryV1 {
  readonly format: 'bar-local-cloud-file-inventory-v1'
  readonly version: 1
  readonly status: 'verified' | 'unknown'
  readonly business_id: string
  readonly authority_id: string
  readonly authority_epoch: number
  readonly external_assets: 'verified_empty' | 'unknown'
  readonly external_file_count: 0 | null
  readonly observed_at: string
  readonly embedded_export_manifests: readonly CloudRecoveryEmbeddedFileRecordV1[]
  readonly legacy_backup_manifest_disposition: 'verified_empty' | 'excluded_non_operational' | 'unknown'
  readonly legacy_backup_manifest_count: number | null
  readonly legacy_backup_manifest_sha256: string | null
  readonly supported_database_sources: readonly string[]
  readonly unsupported_file_columns: readonly string[]
  readonly blockers: readonly string[]
  readonly inventory_sha256: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function unknownInventory(scope: CloudRecoveryScopeV1, blockers: string[], unsupported: string[] = [], legacyCount: number | null = null): CloudRecoveryDatabaseFileInventoryV1 {
  const sortedBlockers = [...new Set(blockers)].sort()
  return Object.freeze({
    format: 'bar-local-cloud-file-inventory-v1', version: 1, status: 'unknown',
    business_id: typeof scope?.business_id === 'string' ? scope.business_id : '',
    authority_id: typeof scope?.authority_id === 'string' ? scope.authority_id : '',
    authority_epoch: Number.isSafeInteger(scope?.authority_epoch) ? scope.authority_epoch : -1,
    external_assets: 'unknown', external_file_count: null, observed_at: new Date().toISOString(),
    embedded_export_manifests: Object.freeze([]), legacy_backup_manifest_disposition: 'unknown',
    legacy_backup_manifest_count: legacyCount, legacy_backup_manifest_sha256: null,
    supported_database_sources: Object.freeze([]), unsupported_file_columns: Object.freeze([...unsupported].sort()),
    blockers: Object.freeze(sortedBlockers), inventory_sha256: null
  })
}

function verifyInventoryHash(value: CloudRecoveryDatabaseFileInventoryV1): boolean {
  const { inventory_sha256: _sha, ...payload } = value
  return typeof value.inventory_sha256 === 'string' && SHA256.test(value.inventory_sha256)
    && digest(canonicalJson(payload)) === value.inventory_sha256
}

/** Digest deterministic normalized rows by UUID order; names are included only inside the digest. */
export function digestCloudRecoveryLegacyBackupManifestRowsV1(
  rows: readonly CloudRecoveryLegacyBackupManifestRowV1[]
): string | null {
  if (!Array.isArray(rows) || rows.length > MAX_LEGACY_BACKUP_MANIFESTS) return null
  if (rows.some(row => !isRecord(row) || typeof row.id !== 'string')) return null
  const sorted = [...rows].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  const seen = new Set<string>()
  let conservativeBytes = sorted.length * 256
  for (const row of sorted) {
    if (!row || !UUID.test(row.id) || seen.has(row.id) || typeof row.kind !== 'string'
      || typeof row.file_name !== 'string' || typeof row.file_hash !== 'string'
      || (row.from_sequence !== null && !/^(0|[1-9][0-9]*)$/.test(row.from_sequence))
      || (row.to_sequence !== null && !/^(0|[1-9][0-9]*)$/.test(row.to_sequence))
      || (row.verified_at_utc !== null && (typeof row.verified_at_utc !== 'string'
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(row.verified_at_utc)))
      || typeof row.created_at_utc !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(row.created_at_utc)) return null
    conservativeBytes += 6 * (Buffer.byteLength(row.kind, 'utf8') + Buffer.byteLength(row.file_name, 'utf8')
      + Buffer.byteLength(row.file_hash, 'utf8') + Buffer.byteLength(row.from_sequence ?? '', 'utf8')
      + Buffer.byteLength(row.to_sequence ?? '', 'utf8') + Buffer.byteLength(row.verified_at_utc ?? '', 'utf8')
      + Buffer.byteLength(row.created_at_utc, 'utf8'))
    if (conservativeBytes > MAX_LEGACY_BACKUP_MANIFEST_BYTES) return null
    seen.add(row.id)
  }
  const normalized = sorted.map(row => ({
    id: row.id, kind: row.kind, file_name: row.file_name, file_hash: row.file_hash,
    from_sequence: row.from_sequence, to_sequence: row.to_sequence,
    verified_at_utc: row.verified_at_utc, created_at_utc: row.created_at_utc
  }))
  const text = canonicalJson(normalized)
  if (Buffer.byteLength(text, 'utf8') > MAX_LEGACY_BACKUP_MANIFEST_BYTES) return null
  return digest(text)
}

/**
 * Enumerate the current Bar's file-like database records without walking the
 * filesystem. The only export file label represents JSON already retained in
 * PostgreSQL. Historical backup_manifests rows are restored as ordinary DB
 * metadata; their referenced local backup copies are explicitly excluded from
 * this operational DB/WAL recovery package and remain visible by count.
 * Cash-up proof bytes and the business logo are database-embedded and are
 * verified again by the replacement candidate's schema-specific inspection.
 */
export async function inspectCloudRecoveryDatabaseFileInventoryV1(
  pool: CloudRecoveryInventoryQueryV1,
  scope: CloudRecoveryScopeV1
): Promise<CloudRecoveryDatabaseFileInventoryV1> {
  if (!scope || !UUID.test(scope.business_id) || !UUID.test(scope.authority_id)
    || !Number.isSafeInteger(scope.authority_epoch) || scope.authority_epoch < 0) {
    return unknownInventory(scope, ['invalid_authority_scope'])
  }

  let client: PoolClient | null = null
  let snapshotStarted = false
  try {
    client = await pool.connect()
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    snapshotStarted = true
    const authorityResult = await client.query<Record<string, unknown>>(
      `SELECT business_id::text AS business_id, authority_id::text AS authority_id,
          authority_epoch::bigint::text AS authority_epoch
        FROM bar_local.authority WHERE singleton`
    )
    const authority = authorityResult.rows[0]
    if (authorityResult.rows.length !== 1 || authority?.business_id !== scope.business_id
      || authority.authority_id !== scope.authority_id || Number(authority.authority_epoch) !== scope.authority_epoch) {
      return unknownInventory(scope, ['active_bar_authority_scope_mismatch'])
    }

    const columnResult = await client.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema='bar_local'
          AND (column_name ~* '(file|path|uri|url|asset|attachment|image|media|storage|bucket|object_key)'
            OR data_type IN ('bytea','oid'))
          AND NOT (table_name='business' AND column_name='profile')
        ORDER BY table_name, column_name`
    )
    const supportedColumns = new Set([
      'cashup_proof_attachments.file_name',
      'cashup_proof_attachments.content',
      'bank_statement_imports.file_name',
      'export_batches.file_name',
      'backup_manifests.file_name'
    ])
    const unsupportedFileColumns = columnResult.rows
      .map(row => `${row.table_name}.${row.column_name}`)
      .filter(column => !supportedColumns.has(column))
    if (unsupportedFileColumns.length) {
      return unknownInventory(scope, ['unsupported_file_record_source_mapping'], unsupportedFileColumns)
    }

    // PostgreSQL large objects are physically present in a base backup, but
    // the Bar schema has no authenticated record-to-object mapping or safe
    // restore destination for them. Refuse to describe coverage as complete
    // if any are present, and fail closed when their catalog cannot be read.
    const largeObjectResult = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata LIMIT 1) AS exists`
    )
    if (largeObjectResult.rows.length !== 1 || typeof largeObjectResult.rows[0]?.exists !== 'boolean') {
      return unknownInventory(scope, ['postgres_large_object_inventory_unavailable'])
    }
    if (largeObjectResult.rows[0].exists) {
      return unknownInventory(scope, ['unmapped_postgresql_large_objects_present'], ['pg_catalog.pg_largeobject_metadata'])
    }

    const requiredExportColumns = new Set([
      'batch_id', 'business_id', 'outlet_id', 'authority_id', 'authority_epoch', 'file_name',
      'manifest_hash', 'manifest', 'event_count', 'from_sequence', 'to_sequence'
    ])
    const exportColumnResult = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='bar_local' AND table_name='export_batches'`
    )
    const exportColumns = new Set(exportColumnResult.rows.map(row => row.column_name))
    if ([...requiredExportColumns].some(column => !exportColumns.has(column))) {
      return unknownInventory(scope, ['export_batch_manifest_schema_not_supported'], unsupportedFileColumns)
    }

    const backupTableResult = await client.query<{ exists: boolean }>(
      `SELECT to_regclass('bar_local.backup_manifests') IS NOT NULL AS exists`
    )
    if (backupTableResult.rows[0]?.exists !== true) {
      return unknownInventory(scope, ['legacy_backup_manifest_registry_unavailable'], unsupportedFileColumns)
    }
    const backupCountResult = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM bar_local.backup_manifests
        WHERE EXISTS (SELECT 1 FROM bar_local.authority a WHERE a.singleton
          AND a.business_id=$1::uuid AND a.authority_id=$2::uuid AND a.authority_epoch=$3::bigint)`,
      [scope.business_id, scope.authority_id, scope.authority_epoch]
    )
    const backupCount = Number(backupCountResult.rows[0]?.count)
    if (!Number.isSafeInteger(backupCount) || backupCount < 0) {
      return unknownInventory(scope, ['legacy_backup_manifest_count_invalid'], unsupportedFileColumns)
    }
    if (backupCount > MAX_LEGACY_BACKUP_MANIFESTS) {
      return unknownInventory(scope, ['legacy_backup_manifest_inventory_exceeds_supported_limit'], unsupportedFileColumns, backupCount)
    }
    const legacyRowsResult = await client.query<Record<string, unknown>>(
      `SELECT id::text AS id, kind, file_name, file_hash, from_sequence::text AS from_sequence,
          to_sequence::text AS to_sequence,
          CASE WHEN verified_at IS NULL THEN NULL ELSE to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS verified_at_utc,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc
        FROM bar_local.backup_manifests ORDER BY id LIMIT $1`, [MAX_LEGACY_BACKUP_MANIFESTS + 1]
    )
    if (legacyRowsResult.rows.length !== backupCount) {
      return unknownInventory(scope, ['legacy_backup_manifest_snapshot_count_mismatch'], unsupportedFileColumns, backupCount)
    }
    const legacyRows: CloudRecoveryLegacyBackupManifestRowV1[] = []
    for (const row of legacyRowsResult.rows) {
      if (typeof row.id !== 'string' || typeof row.kind !== 'string' || typeof row.file_name !== 'string'
        || typeof row.file_hash !== 'string' || (row.from_sequence !== null && typeof row.from_sequence !== 'string')
        || (row.to_sequence !== null && typeof row.to_sequence !== 'string')
        || (row.verified_at_utc !== null && typeof row.verified_at_utc !== 'string')
        || typeof row.created_at_utc !== 'string') {
        return unknownInventory(scope, ['legacy_backup_manifest_row_invalid'], unsupportedFileColumns, backupCount)
      }
      legacyRows.push({ id: row.id, kind: row.kind, file_name: row.file_name, file_hash: row.file_hash,
        from_sequence: row.from_sequence, to_sequence: row.to_sequence,
        verified_at_utc: row.verified_at_utc, created_at_utc: row.created_at_utc })
    }
    const legacyBackupManifestSha256 = digestCloudRecoveryLegacyBackupManifestRowsV1(legacyRows)
    if (!legacyBackupManifestSha256) {
      return unknownInventory(scope, ['legacy_backup_manifest_digest_or_row_invalid'], unsupportedFileColumns, backupCount)
    }
    const otherScopeCountResult = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM bar_local.export_batches
        WHERE business_id IS DISTINCT FROM $1::uuid`, [scope.business_id]
    )
    const otherScopeCount = Number(otherScopeCountResult.rows[0]?.count)
    if (!Number.isSafeInteger(otherScopeCount) || otherScopeCount !== 0) {
      return unknownInventory(scope, ['export_batch_other_or_unscoped_business_records'], unsupportedFileColumns, 0)
    }

    const batchResult = await client.query<Record<string, unknown>>(
      `SELECT batch_id::text AS batch_id, business_id::text AS business_id,
          outlet_id::text AS outlet_id, authority_id::text AS authority_id,
          authority_epoch::bigint::text AS authority_epoch, file_name, manifest_hash,
          manifest, event_count, from_sequence::bigint::text AS from_sequence,
          to_sequence::bigint::text AS to_sequence, outlet.business_id::text AS outlet_business_id,
          octet_length(serialized.manifest_text)::text AS manifest_bytes,
          CASE WHEN octet_length(serialized.manifest_text) <= $3
            THEN serialized.manifest_text END AS manifest_text
        FROM bar_local.export_batches
        LEFT JOIN bar_local.outlets outlet ON outlet.id=export_batches.outlet_id
        CROSS JOIN LATERAL (
          SELECT bar_local.canonical_jsonb_text(export_batches.manifest) AS manifest_text
        ) serialized
        WHERE export_batches.business_id=$1::uuid
        ORDER BY batch_id LIMIT $2`, [scope.business_id, MAX_BATCHES + 1, MAX_INVENTORY_MANIFEST_BYTES]
    )
    if (batchResult.rows.length > MAX_BATCHES) {
      return unknownInventory(scope, ['export_batch_inventory_exceeds_supported_limit'], unsupportedFileColumns, 0)
    }
    const batchIds = new Set<string>()
    const batchRecords: CloudRecoveryEmbeddedFileRecordV1[] = []
    const expectedEvents = new Map<string, { outlet_id: string; events: Array<{ event_id: string; commit_sequence: number; event_index: number; payload_hash: string }> }>()
    let totalEventCount = 0
    let totalManifestBytes = 0
    for (const row of batchResult.rows) {
      const batchId = String(row.batch_id ?? '')
      const outletId = String(row.outlet_id ?? '')
      const epoch = Number(row.authority_epoch)
      const count = Number(row.event_count)
      const fromSequence = Number(row.from_sequence)
      const toSequence = Number(row.to_sequence)
      const manifestBytes = Number(row.manifest_bytes)
      if (!UUID.test(batchId) || batchIds.has(batchId) || row.business_id !== scope.business_id
        || !UUID.test(outletId) || row.outlet_business_id !== scope.business_id
        || row.authority_id !== scope.authority_id || epoch !== scope.authority_epoch
        || !Number.isSafeInteger(count) || count < 1 || count > MAX_INVENTORY_EVENTS
        || !Number.isSafeInteger(fromSequence) || !Number.isSafeInteger(toSequence)
        || fromSequence < 0 || toSequence < fromSequence
        || !Number.isSafeInteger(manifestBytes) || manifestBytes < 1 || manifestBytes > MAX_INVENTORY_MANIFEST_BYTES
        || typeof row.manifest_text !== 'string' || Buffer.byteLength(row.manifest_text, 'utf8') !== manifestBytes
        || typeof row.manifest_hash !== 'string' || !SHA256.test(row.manifest_hash)
        || row.manifest_hash !== digest(row.manifest_text)
        || row.file_name !== `bar-export-${batchId}.json` || /[\\/\x00-\x1f\x7f]/.test(String(row.file_name ?? ''))
        || !isRecord(row.manifest)) {
        return unknownInventory(scope, ['export_batch_record_binding_or_hash_invalid'], unsupportedFileColumns, 0)
      }
      totalEventCount += count
      totalManifestBytes += manifestBytes
      if (!Number.isSafeInteger(totalEventCount) || totalEventCount > MAX_INVENTORY_EVENTS
        || !Number.isSafeInteger(totalManifestBytes) || totalManifestBytes > MAX_INVENTORY_MANIFEST_BYTES) {
        return unknownInventory(scope, ['export_batch_inventory_exceeds_supported_limit'], unsupportedFileColumns, 0)
      }
      let manifest: unknown
      try { manifest = JSON.parse(row.manifest_text) } catch {
        return unknownInventory(scope, ['export_batch_manifest_json_invalid'], unsupportedFileColumns, 0)
      }
      if (!isRecord(manifest) || manifest.schema !== 'bar-local-export-bundle' || manifest.schema_version !== 1
        || manifest.batch_id !== batchId || manifest.business_id !== scope.business_id
        || manifest.outlet_id !== outletId || manifest.authority_id !== scope.authority_id
        || Number(manifest.authority_epoch) !== scope.authority_epoch
        || Number(manifest.event_count) !== count || Number(manifest.from_sequence) !== fromSequence
        || Number(manifest.to_sequence) !== toSequence || !Array.isArray(manifest.events)
        || manifest.events.length !== count) {
        return unknownInventory(scope, ['export_batch_manifest_scope_or_event_count_mismatch'], unsupportedFileColumns, 0)
      }
      const events = manifest.events.map((event: unknown) => {
        if (!isRecord(event) || !UUID.test(String(event.event_id ?? ''))
          || !Number.isSafeInteger(event.commit_sequence) || !Number.isSafeInteger(event.event_index)
          || !SHA256.test(String(event.payload_hash ?? '')) || Number(event.commit_sequence) < 0
          || Number(event.event_index) < 0) return null
        return { event_id: String(event.event_id), commit_sequence: Number(event.commit_sequence),
          event_index: Number(event.event_index), payload_hash: String(event.payload_hash) }
      })
      if (events.some(event => event === null)) {
        return unknownInventory(scope, ['export_batch_manifest_event_invalid'], unsupportedFileColumns, 0)
      }
      const stableEvents = events as Array<{ event_id: string; commit_sequence: number; event_index: number; payload_hash: string }>
      if (new Set(stableEvents.map(event => event.event_id)).size !== stableEvents.length
        || new Set(stableEvents.map(event => `${event.commit_sequence}:${event.event_index}`)).size !== stableEvents.length) {
        return unknownInventory(scope, ['export_batch_manifest_duplicate_event_id'], unsupportedFileColumns, 0)
      }
      batchIds.add(batchId)
      expectedEvents.set(batchId, { outlet_id: outletId, events: stableEvents })
      batchRecords.push(Object.freeze({ source: 'bar_local.export_batches.manifest', record_id: batchId,
        business_id: scope.business_id, outlet_id: outletId, authority_id: scope.authority_id,
        authority_epoch: scope.authority_epoch, bytes: manifestBytes,
        sha256: row.manifest_hash, destination: 'postgresql:bar_local.export_batches.manifest' }))
    }

    if (batchIds.size) {
      const itemResult = await client.query<Record<string, unknown>>(
        `SELECT i.batch_id::text AS batch_id, i.commit_sequence::bigint::text AS commit_sequence,
            i.event_index, i.event_id::text AS event_id, i.payload_hash,
            o.event_id::text AS outbox_event_id, o.payload_hash AS outbox_payload_hash,
            bar_local.sha256_hex(bar_local.canonical_jsonb_text(o.payload)) AS outbox_payload_calculated_hash,
            o.business_id::text AS outbox_business_id, o.outlet_id::text AS outbox_outlet_id,
            o.authority_epoch::bigint::text AS outbox_authority_epoch,
            o.export_batch_id::text AS outbox_batch_id,
            (manifest_event.value->>'event_id'=i.event_id::text
              AND bar_local.canonical_jsonb_text(manifest_event.value->'payload')
                IS NOT DISTINCT FROM bar_local.canonical_jsonb_text(o.payload)) AS manifest_event_matches_outbox
          FROM bar_local.export_batch_items i
          LEFT JOIN bar_local.outbox o ON o.commit_sequence=i.commit_sequence AND o.event_index=i.event_index
          LEFT JOIN bar_local.export_batches b ON b.batch_id=i.batch_id
          LEFT JOIN LATERAL (
            SELECT value FROM jsonb_array_elements(b.manifest->'events') AS manifest_event(value)
            WHERE value->>'event_id'=i.event_id::text LIMIT 1
          ) manifest_event ON TRUE
          WHERE i.batch_id=ANY($1::uuid[])
          ORDER BY i.batch_id,i.commit_sequence,i.event_index LIMIT $2`,
        [[...batchIds], MAX_INVENTORY_EVENTS + 1]
      )
      if (itemResult.rows.length > MAX_INVENTORY_EVENTS) {
        return unknownInventory(scope, ['export_batch_outbox_inventory_exceeds_supported_limit'], unsupportedFileColumns, 0)
      }
      const byBatch = new Map<string, typeof itemResult.rows>()
      for (const item of itemResult.rows) {
        const batchId = String(item.batch_id ?? '')
        const entries = byBatch.get(batchId) ?? []
        entries.push(item)
        byBatch.set(batchId, entries)
      }
      for (const [batchId, expectedRecord] of expectedEvents) {
        const expected = expectedRecord.events
        const actual = byBatch.get(batchId) ?? []
        if (actual.length !== expected.length) {
          return unknownInventory(scope, ['export_batch_outbox_item_count_mismatch'], unsupportedFileColumns, 0)
        }
        for (let index = 0; index < expected.length; index += 1) {
          const item = actual[index]!
          const event = expected[index]!
          if (item.event_id !== event.event_id || Number(item.commit_sequence) !== event.commit_sequence
            || Number(item.event_index) !== event.event_index || item.payload_hash !== event.payload_hash
            || item.outbox_event_id !== event.event_id || item.outbox_payload_hash !== event.payload_hash
            || item.outbox_payload_calculated_hash !== event.payload_hash
            || item.manifest_event_matches_outbox !== true
            || item.outbox_business_id !== scope.business_id || item.outbox_batch_id !== batchId
            || item.outbox_authority_epoch !== String(scope.authority_epoch)
            || item.outbox_outlet_id !== expectedRecord.outlet_id) {
            return unknownInventory(scope, ['export_batch_outbox_binding_mismatch'], unsupportedFileColumns, 0)
          }
        }
      }
    }

    const finalAuthorityResult = await client.query<Record<string, unknown>>(
      `SELECT business_id::text AS business_id, authority_id::text AS authority_id,
          authority_epoch::bigint::text AS authority_epoch
        FROM bar_local.authority WHERE singleton`
    )
    const finalAuthority = finalAuthorityResult.rows[0]
    if (finalAuthorityResult.rows.length !== 1 || finalAuthority?.business_id !== scope.business_id
      || finalAuthority.authority_id !== scope.authority_id
      || Number(finalAuthority.authority_epoch) !== scope.authority_epoch) {
      return unknownInventory(scope, ['active_bar_authority_changed_during_file_inventory'], unsupportedFileColumns, 0)
    }

    const payload = {
      format: 'bar-local-cloud-file-inventory-v1' as const,
      version: 1 as const,
      status: 'verified' as const,
      business_id: scope.business_id,
      authority_id: scope.authority_id,
      authority_epoch: scope.authority_epoch,
      external_assets: 'verified_empty' as const,
      external_file_count: 0 as const,
      observed_at: new Date().toISOString(),
      embedded_export_manifests: Object.freeze(batchRecords),
      legacy_backup_manifest_disposition: backupCount === 0 ? 'verified_empty' as const : 'excluded_non_operational' as const,
      legacy_backup_manifest_count: backupCount,
      legacy_backup_manifest_sha256: legacyBackupManifestSha256,
      supported_database_sources: SUPPORTED_DATABASE_SOURCES,
      unsupported_file_columns: Object.freeze([] as string[]),
      blockers: Object.freeze([] as string[])
    }
    return Object.freeze({ ...payload, inventory_sha256: digest(canonicalJson(payload)) })
  } catch (cause) {
    const code = cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : null
    return unknownInventory(scope, [code === '42P01' || code === '42703'
      ? 'cloud_file_inventory_schema_incomplete'
      : 'cloud_file_inventory_query_unavailable'])
  } finally {
    if (client) {
      if (snapshotStarted) await client.query('ROLLBACK').catch(() => undefined)
      client.release()
    }
  }
}

export function validateCloudRecoveryDatabaseFileInventoryV1(
  value: unknown,
  scope: CloudRecoveryScopeV1
): value is CloudRecoveryDatabaseFileInventoryV1 {
  const expectedTopLevel = [
    'authority_epoch', 'authority_id', 'blockers', 'business_id', 'embedded_export_manifests',
    'external_assets', 'external_file_count', 'format', 'inventory_sha256', 'legacy_backup_manifest_count',
    'legacy_backup_manifest_disposition', 'legacy_backup_manifest_sha256', 'observed_at', 'status', 'supported_database_sources',
    'unsupported_file_columns', 'version'
  ].sort()
  if (!isRecord(value) || Object.keys(value).sort().join('|') !== expectedTopLevel.join('|')
    || value.format !== 'bar-local-cloud-file-inventory-v1' || value.version !== 1
    || value.status !== 'verified' || value.business_id !== scope.business_id
    || value.authority_id !== scope.authority_id || value.authority_epoch !== scope.authority_epoch
    || value.external_assets !== 'verified_empty' || value.external_file_count !== 0
    || !Number.isSafeInteger(value.legacy_backup_manifest_count) || Number(value.legacy_backup_manifest_count) < 0
    || value.legacy_backup_manifest_disposition !== (value.legacy_backup_manifest_count === 0
      ? 'verified_empty' : 'excluded_non_operational') || !Array.isArray(value.embedded_export_manifests)
    || !SHA256.test(String(value.legacy_backup_manifest_sha256 ?? ''))
    || !Array.isArray(value.supported_database_sources) || !Array.isArray(value.unsupported_file_columns)
    || value.unsupported_file_columns.length !== 0 || !Array.isArray(value.blockers) || value.blockers.length !== 0
    || typeof value.observed_at !== 'string' || !Number.isFinite(Date.parse(value.observed_at))
    || new Date(Date.parse(value.observed_at)).toISOString() !== value.observed_at
    || canonicalJson(value.supported_database_sources) !== canonicalJson(SUPPORTED_DATABASE_SOURCES)
    || !verifyInventoryHash(value as unknown as CloudRecoveryDatabaseFileInventoryV1)) return false
  const seen = new Set<string>()
  for (const raw of value.embedded_export_manifests) {
    if (!isRecord(raw) || Object.keys(raw).sort().join('|') !== [
      'authority_epoch', 'authority_id', 'business_id', 'bytes', 'destination', 'outlet_id', 'record_id', 'sha256', 'source'
    ].sort().join('|') || raw.source !== 'bar_local.export_batches.manifest'
      || raw.destination !== 'postgresql:bar_local.export_batches.manifest'
      || raw.business_id !== scope.business_id || raw.authority_id !== scope.authority_id
      || raw.authority_epoch !== scope.authority_epoch || !UUID.test(String(raw.record_id ?? ''))
      || !UUID.test(String(raw.outlet_id ?? '')) || !Number.isSafeInteger(raw.bytes) || Number(raw.bytes) < 1
      || !SHA256.test(String(raw.sha256 ?? '')) || seen.has(String(raw.record_id))) return false
    seen.add(String(raw.record_id))
  }
  return true
}
