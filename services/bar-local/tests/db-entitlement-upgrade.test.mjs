import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { assertClusterIdentity, connectionConfig, loadTarget } from '../scripts/lib/db-target.mjs'
import { listMigrations, resetSchema, runMigrations, seedSetupSecret, seedTestGuard } from '../scripts/lib/migrate.mjs'
import { TEST_SETUP_SECRET_HASH, sha256Text } from './harness.mjs'

const { Client } = pg
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations')

async function applyPrefix(client, beforeFile) {
  const files = (await listMigrations()).filter((name) => name < beforeFile)
  for (const fileName of files) {
    const sql = await readFile(path.join(MIGRATIONS_DIR, fileName), 'utf8')
    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex')
    await client.query('BEGIN')
    try {
      await client.query(sql)
      await client.query(
        'INSERT INTO bar_local.schema_migrations (version, checksum, applied_by) VALUES ($1, $2, current_user) ON CONFLICT (version) DO NOTHING',
        [fileName, checksum]
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw new Error(`prefix migration ${fileName} failed: ${error.message}`, { cause: error })
    }
  }
  return files.length
}

test('0240 upgrade backfills legacy grant provenance without changing rights (F09/F15)', async (t) => {
  const target = loadTarget()
  const migrator = new Client(connectionConfig({ ...target, user: process.env.BAR_LOCAL_MIGRATOR_USER || 'bar_local_migrator', maintenance: false }))
  const runtime = new Client(connectionConfig({ ...target, user: process.env.BAR_LOCAL_RUNTIME_USER || 'bar_local_runtime', maintenance: false }))
  await migrator.connect()
  await runtime.connect()
  t.after(async () => { await runtime.end(); await migrator.end() })
  await assertClusterIdentity(migrator, target, { allowUnreadableDataDirectory: true })

  await resetSchema(migrator)
  const prefixCount = await applyPrefix(migrator, '0240_signed_entitlement_installation_history.sql')
  assert.ok(prefixCount >= 225, `expected the full pre-0240 prefix, applied ${prefixCount}`)
  await seedTestGuard(migrator, target.clusterData)
  await seedSetupSecret(migrator, TEST_SETUP_SECRET_HASH)

  const authorityId = randomUUID()
  const businessId = randomUUID()
  const outletId = randomUUID()
  const deviceId = randomUUID()
  const ownerTokenHash = sha256Text(`owner-upgrade-${randomUUID()}`)
  const commission = await runtime.query(
    `SELECT bar_local.commission_owner($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result`,
    [authorityId, businessId, outletId, 'Upgrade Bar', 'Main Bar', 'Owner One',
     sha256Text('1234'), 'test-salt', 100000, TEST_SETUP_SECRET_HASH, 'BWP', 'Africa/Gaborone']
  )
  const ownerStaffId = commission.rows[0].result.owner_staff_id
  await migrator.query(
    `INSERT INTO bar_local.devices (id, business_id, outlet_id, name, platform, certificate_fingerprint, token_hash)
     VALUES ($1,$2,$3,'Till 1','modern','test-fingerprint',$4)`,
    [deviceId, businessId, outletId, sha256Text(`device-${deviceId}`)]
  )
  await runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [ownerStaffId, deviceId, outletId, ownerTokenHash])

  const expiryIso = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString()
  // Legacy grant installed through the 0223 six-argument writer.
  await runtime.query('SELECT bar_local.service_set_entitlement($1,$2,$3,$4,$5,$6)', [
    ownerTokenHash, deviceId, 1, ['bar_accounting_workforce'], 'legacy-grant-key', expiryIso
  ])
  const before = (await migrator.query(
    'SELECT entitlement_version, entitlement_features, license_expires_at, export_key_id FROM bar_local.authority WHERE singleton'
  )).rows[0]
  assert.equal(before.entitlement_version, '1')
  assert.equal(before.export_key_id, 'legacy-grant-key')

  // Upgrade through the real migration runner: 0240 applies first, then
  // every later migration in order (the tail grows with each new migration).
  const applied = await runMigrations(migrator)
  assert.equal(applied[0], '0240_signed_entitlement_installation_history.sql')
  assert.ok(applied.length >= 16, `expected 0240 through latest, applied ${applied.length}`)

  const authority = async () => (await runtime.query('SELECT bar_local.service_authority() AS authority')).rows[0].authority
  let view = await authority()
  assert.equal(view.entitlement_version, 1)
  assert.equal(view.entitlement_digest, null, 'no canonical digest before backfill')
  assert.equal(view.entitlement_signer_key_id, null)
  assert.equal(view.export_key_id, 'legacy-grant-key', 'upgrade must not rewrite the legacy export identity')

  // Exact-content replay through the signed entrypoint backfills provenance
  // once, without changing rights or the export identity.
  const canonicalDigest = sha256Text('upgrade-backfill-v1')
  await runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
    ownerTokenHash, deviceId, businessId, 1, ['bar_accounting_workforce'], 'legacy-grant-key',
    new Date().toISOString(), expiryIso, canonicalDigest
  ])
  view = await authority()
  assert.equal(view.entitlement_digest, canonicalDigest)
  assert.equal(view.entitlement_signer_key_id, 'legacy-grant-key')
  assert.equal(view.export_key_id, 'legacy-grant-key')
  assert.deepEqual(view.entitlement_features, ['bar_accounting_workforce'])
  assert.equal(Number((await migrator.query('SELECT count(*)::int AS n FROM bar_local.entitlement_installations')).rows[0].n), 1)

  // Same version, different digest: conflict, installed state untouched.
  await assert.rejects(
    runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
      ownerTokenHash, deviceId, businessId, 1, ['bar_growth_multi_outlet'], 'legacy-grant-key',
      new Date().toISOString(), expiryIso, sha256Text('upgrade-conflict-v1')
    ]),
    (error) => error.detail === 'ENTITLEMENT_VERSION_CONFLICT' || /ENTITLEMENT_VERSION_CONFLICT|different signed grant/.test(error.message || '')
  )

  // The legacy six-argument writer is no longer callable by the runtime role.
  await assert.rejects(
    runtime.query('SELECT bar_local.service_set_entitlement($1,$2,$3,$4,$5,$6)', [
      ownerTokenHash, deviceId, 2, [], 'legacy-grant-key', null
    ]),
    (error) => error.code === '42501' || /permission denied/i.test(error.message || '')
  )

  // A higher signed version installs through the new entrypoint; the legacy
  // export identity is preserved (signer identity stays separate).
  const v2Digest = sha256Text('upgrade-v2')
  await runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
    ownerTokenHash, deviceId, businessId, 2, ['bar_stock_purchasing_pro'], 'new-grant-key',
    new Date().toISOString(), expiryIso, v2Digest
  ])
  view = await authority()
  assert.equal(view.entitlement_version, 2)
  assert.equal(view.entitlement_digest, v2Digest)
  assert.equal(view.entitlement_signer_key_id, 'new-grant-key')
  assert.equal(view.export_key_id, 'legacy-grant-key', 'new installs must not overwrite export_key_id')
  assert.equal(Number((await migrator.query('SELECT count(*)::int AS n FROM bar_local.entitlement_installations')).rows[0].n), 2)

  // Restore latest schema + guard so later suite files share a healthy DB.
  await runMigrations(migrator)
  await seedTestGuard(migrator, target.clusterData)
})
