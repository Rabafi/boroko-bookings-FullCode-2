import { createHash } from 'node:crypto'
import type { Pool } from '../pg.js'
import type { ServiceConfig } from '../config.js'
import { recoveryStatus } from './recovery.js'

/**
 * CC08 local producer: build a complete, canonical-hashed support
 * snapshot from verified local evidence and retain it in
 * bar_local.support_snapshots with a locally allocated revision.
 * Submission to the hosted revision store happens through the existing
 * signed sync path once deployed; this module is the Bar-side origin.
 * Mirrors src/shared/barSupportSnapshot.js payload semantics.
 */

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value === undefined ? null : value)
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

type Evidence = {
  authority_id: string
  business_id: string
  generation: number | string
  licence: {
    signed_grant_version?: number | string | null
    installed_at?: string | null
    assignment_state?: string | null
    installation_ack?: boolean | null
  } | null
  reporting: {
    last_verified_sequence?: number | string | null
    last_verified_at?: string | null
  } | null
  pending_operations?: number | string | null
}

function intOrNull(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

export function buildSupportSnapshotPayload(
  evidence: Evidence,
  revision: number,
  recoveryLatestCreatedAt: string | null,
  productVersion: string
): Record<string, unknown> {
  const licence = evidence.licence ?? {}
  const reporting = evidence.reporting ?? {}
  const grantVersion = intOrNull(licence.signed_grant_version)
  return {
    kind: 'bar-support-snapshot',
    version: 1,
    authority_id: evidence.authority_id,
    business_id: evidence.business_id,
    revision,
    generation: intOrNull(evidence.generation),
    product_id: 'hospitality-pos',
    product_version: productVersion,
    observed_at: new Date().toISOString(),
    complete: true,
    categories: {
      licence: {
        last_verified_sequence: grantVersion,
        last_verified_at: licence.installed_at ?? null
      },
      reporting: {
        last_verified_sequence: intOrNull(reporting.last_verified_sequence),
        last_verified_at: reporting.last_verified_at ?? null
      },
      recovery: {
        last_verified_sequence: null,
        last_verified_at: recoveryLatestCreatedAt
      }
    },
    licence: {
      assignment_state: licence.assignment_state ?? null,
      signed_grant_version: grantVersion,
      delivery_state: null,
      installation_ack: licence.installation_ack === true
    },
    local_state: {
      trading_active: null,
      pending_operations: intOrNull(evidence.pending_operations)
    }
  }
}

export async function createSupportSnapshot(
  config: ServiceConfig,
  pool: Pool
): Promise<{ revision: number; payload_hash: string; snapshot: Record<string, unknown> }> {
  if (config.training) throw new Error('Practice mode cannot create a live support snapshot.')
  let recoveryLatestCreatedAt: string | null = null
  try {
    const status = await recoveryStatus(config)
    const latest = status.packages.find((entry) => entry.authenticated)
    recoveryLatestCreatedAt = latest?.created_at || null
  } catch { /* recovery category stays unknown, never guessed */ }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('bar-support-snapshot', 0))")
    const evidenceResult = await client.query('SELECT bar_local.service_support_snapshot_evidence() AS evidence')
    const evidence = evidenceResult.rows[0]?.evidence as Evidence | undefined
    if (!evidence?.authority_id || !evidence?.business_id) {
      throw new Error('This Bar authority has not been commissioned yet.')
    }
    const revisionResult = await client.query(
      'SELECT COALESCE(max(revision), 0) + 1 AS next_revision FROM bar_local.support_snapshots WHERE authority_id = $1',
      [evidence.authority_id]
    )
    const revision = Number(revisionResult.rows[0]?.next_revision)
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Could not allocate a snapshot revision.')
    const snapshot = buildSupportSnapshotPayload(evidence, revision, recoveryLatestCreatedAt, config.service.version)
    const payloadHash = sha256Hex(canonicalJson(snapshot))
    await client.query(
      `INSERT INTO bar_local.support_snapshots (authority_id, business_id, revision, generation, payload, payload_hash, complete)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, true)`,
      [evidence.authority_id, evidence.business_id, revision, intOrNull(evidence.generation), JSON.stringify(snapshot), payloadHash]
    )
    await client.query('COMMIT')
    return { revision, payload_hash: payloadHash, snapshot }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function getLatestSupportSnapshot(
  pool: Pool
): Promise<{ revision: number; payload_hash: string; created_at: string; snapshot: Record<string, unknown> } | null> {
  const result = await pool.query(
    `SELECT revision, payload_hash, payload, created_at
       FROM bar_local.support_snapshots
      ORDER BY revision DESC
      LIMIT 1`
  )
  const row = result.rows[0] as { revision: number | string; payload_hash: string; payload: Record<string, unknown>; created_at: Date | string } | undefined
  if (!row) return null
  const recomputed = sha256Hex(canonicalJson(row.payload))
  if (recomputed !== row.payload_hash) {
    throw new Error('Stored support snapshot failed its hash check; keep the evidence and contact support before relying on it.')
  }
  return {
    revision: Number(row.revision),
    payload_hash: row.payload_hash,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    snapshot: row.payload
  }
}
