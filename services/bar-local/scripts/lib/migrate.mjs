import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportSetupProgress } from './setup-progress.mjs'

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'migrations')

function checksumOf(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

// F27 (2026-12-18): supported-predecessor checksum admission. A recorded
// checksum is accepted when it matches the current package file in ANY
// line-ending form (install machines stage CRLF or LF working trees, and
// the recorded form depends on the staging machine), or when it matches a
// verified predecessor blob for a file whose bytes were repaired on
// 2026-12-15 (consolidation 492196ef / repair 435489c3). Predecessor hashes
// below are SHA-256 of the git blobs at 345d6291 (0003/0062/0129 lineage)
// and 3385c41d (0209/0245/0246 lineage), LF and CRLF forms. Anything else
// still fails closed; recorded history is never rewritten. Semantic drift
// between lineages is reconciled by forward migrations, not here.
const PREDECESSOR_CHECKSUMS = new Map([
  ['0003_identity.sql', [
    'a0763681a6d9f4536e7c6109387a8eecffea0bda8edd86eebd405509bb7a5a79',
    '46e71b396d3ce3d365968cdde6c231ecd21349c073d25e28c4e0d93c7df6d777',
    '8b9c2d1d22dc8bd29c814e4e26b50477655db14c300774651cd515216801e8a3',
    'f94518b53c310202fe8f18d92d66f274e4134eedb9c319d2e129ad6e779fd35b'
  ]],
  ['0062_remaining_tip_void.sql', [
    'aeca4ee9bc1abfda412583e82b5327c7525ebf51d91e2f41fd3d146d67c22435',
    '5bb35a528a16da43c51c716525ecc090f5761b23c732734bbef49230d424f4f5'
  ]],
  ['0129_local_period_close_parity.sql', [
    'dfe2113d572975ad99f0c0f62cd0cd3241bcec23fb3d1c861700298aab937ded',
    '265afcf92bc5504647b6754f22b049f4213ac1fc626f0906e4cfd106a3857710'
  ]],
  ['0209_period_close_parity_and_allowlist_repair.sql', [
    '1037951a6a1fcc63cf9721a3efb1aa39bd116b0901f3026ee54d2b8b3755dcc5',
    'ea4798e9daeec934d73e7d842e2e6014c0f81cb2bcb27d9d1ca85fdc599cd93b'
  ]],
  ['0245_tip_only_void.sql', [
    '3e1d4089987e4f3dbf09206bc2bc38cd7304f213d47255bbcc97ba92ba02cc87',
    'db6f9cf81560d754f8fe8b67dfe3f9b439e5ddd6f7b79a970d4e5a9cb329c325'
  ]],
  ['0246_tip_only_void_before_guard.sql', [
    '68e5c3e1891540f87fa56137288125dc811eb80d47d32807fabbebb7ffa40d5a',
    'ea3e6dd8c9e71cc85cd00cb8e9ce60b9785f17dc2c0a05428ecba6719604e86e'
  ]]
])

/** Every recorded checksum this package accepts for one migration file. */
export function acceptedMigrationChecksums(fileName, text) {
  const lf = text.replace(/\r\n/g, '\n')
  const accepted = new Set([
    checksumOf(text),
    checksumOf(lf),
    checksumOf(lf.replace(/\n/g, '\r\n'))
  ])
  for (const predecessor of PREDECESSOR_CHECKSUMS.get(fileName) ?? []) accepted.add(predecessor)
  return accepted
}

export async function listMigrations() {
  const entries = await readdir(MIGRATIONS_DIR, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && /^\d{4}_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

async function migrationsTableExists(client) {
  const result = await client.query("SELECT to_regclass('bar_local.schema_migrations') AS table_name")
  return Boolean(result.rows[0].table_name)
}

export async function runMigrations(client, { log = () => {} } = {}) {
  // Serialize the history check as well as DDL. Checking before the lock lets
  // two installers both execute a pending non-repeatable migration.
  await client.query('SELECT pg_advisory_lock(173552001)')
  try {
    return await runMigrationsLocked(client, { log })
  } finally {
    await client.query('SELECT pg_advisory_unlock(173552001)')
  }
}

async function runMigrationsLocked(client, { log }) {
  const applied = []
  const files = await listMigrations()
  // F27: validate the complete applied history BEFORE applying anything.
  // The applied set must be an exact prefix of this package's ordered set
  // with matching checksums — a database ahead of the package, a missing
  // applied file, or a gap must refuse instead of partially upgrading.
  if (await migrationsTableExists(client)) {
    const history = await client.query('SELECT version, checksum FROM bar_local.schema_migrations ORDER BY version')
    const appliedVersions = history.rows.map((row) => row.version)
    const fileSet = new Set(files)
    const missing = appliedVersions.filter((version) => !fileSet.has(version))
    if (missing.length > 0) {
      throw new Error(`Migration history mismatch: this database has applied migrations that are not in this package (${missing.join(', ')}). Refusing to start; use the matching service package or a reviewed adoption.`)
    }
    for (let i = 0; i < appliedVersions.length; i += 1) {
      if (appliedVersions[i] !== files[i]) {
        throw new Error(`Migration history gap: applied migration ${appliedVersions[i]} follows a missing earlier migration in this package. Refusing to apply a partial history; use a reviewed adoption.`)
      }
    }
    for (const row of history.rows) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, row.version), 'utf8')
      if (!acceptedMigrationChecksums(row.version, sql).has(row.checksum)) {
        throw new Error(`Migration checksum mismatch for ${row.version}. The local database was built from different bytes.`)
      }
    }
  }
  let completed = 0
  for (const fileName of files) {
    reportSetupProgress(`Checking database migration ${fileName}`, completed, files.length)
    const sql = await readFile(path.join(MIGRATIONS_DIR, fileName), 'utf8')
    const checksum = checksumOf(sql)
    const hasTable = await migrationsTableExists(client)
    if (hasTable) {
      const existing = await client.query('SELECT checksum FROM bar_local.schema_migrations WHERE version = $1', [fileName])
      if (existing.rowCount) {
        if (!acceptedMigrationChecksums(fileName, sql).has(existing.rows[0].checksum)) {
          throw new Error(`Migration checksum mismatch for ${fileName}. The local database was built from different bytes.`)
        }
        completed++
        continue
      }
    }
    log(`applying ${fileName}`)
    reportSetupProgress(`Applying database migration ${fileName}`, completed, files.length)
    await client.query('BEGIN')
    try {
      await client.query('SELECT pg_advisory_xact_lock(173552001)')
      await client.query(sql)
      await client.query(
        'INSERT INTO bar_local.schema_migrations (version, checksum, applied_by) VALUES ($1, $2, current_user) ON CONFLICT (version) DO NOTHING',
        [fileName, checksum]
      )
      await client.query('COMMIT')
      applied.push(fileName)
      completed++
      reportSetupProgress('Database migration committed', completed, files.length)
    } catch (error) {
      await client.query('ROLLBACK')
      const diagnostics = [
        error.code ? `SQLSTATE ${error.code}` : null,
        error.position ? `position ${error.position}` : null,
        error.where ? `context: ${error.where}` : null,
        error.hint ? `hint: ${error.hint}` : null
      ].filter(Boolean).join('; ')
      throw new Error(`Migration ${fileName} failed: ${error.message}${diagnostics ? ` (${diagnostics})` : ''}`, { cause: error })
    }
  }
  return applied
}

export async function resetSchema(client) {
  await client.query('DROP SCHEMA IF EXISTS bar_local CASCADE')
}

export async function seedTestGuard(client, clusterIdentity) {  await client.query(
    `INSERT INTO bar_local.test_guard (singleton, cluster_identity)
     VALUES (true, $1)
     ON CONFLICT (singleton) DO UPDATE SET cluster_identity = EXCLUDED.cluster_identity`,
    [clusterIdentity]
  )
}

export async function seedSetupSecret(client, secretHash, ttlHours = 168) {
  const result = await client.query(
    `INSERT INTO bar_local.setup_state (singleton, secret_hash, expires_at)
     VALUES (true, $1, now() + make_interval(hours => $2))
     ON CONFLICT (singleton) DO UPDATE
       SET secret_hash = EXCLUDED.secret_hash, expires_at = EXCLUDED.expires_at
       WHERE bar_local.setup_state.used_at IS NULL
     RETURNING used_at`,
    [secretHash, ttlHours]
  )
  return result.rowCount > 0 && result.rows[0].used_at === null
}
