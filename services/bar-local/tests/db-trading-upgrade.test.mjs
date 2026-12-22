import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { mkdtemp, realpath, rm, readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import pg from 'pg'
import { loadTarget, connectionConfig, assertClusterIdentity } from '../scripts/lib/db-target.mjs'
import { listMigrations, resetSchema, runMigrations, seedSetupSecret, seedTestGuard } from '../scripts/lib/migrate.mjs'
import { TEST_SETUP_SECRET_HASH, sha256Json, sha256Text } from './harness.mjs'
import { openSqliteIntentJournal } from '../../../src/main/bar-local/sqliteIntents.js'
import { IntentJournal as LegacyIntentJournal } from '../../../legacy-pos/src/main/bar-local/intents.js'
import { createEncryptedBackup, loadEncryptionKey, verifyBackupPackage } from '../dist/operations/backup.js'

const executeFile = promisify(execFile)

const migrations = fileURLToPath(new URL('../db/migrations/', import.meta.url))

test('upgrade a synthetic trading database from the 0274 prefix without changing committed evidence', async (t) => {
  const target = loadTarget()
  const migrator = new pg.Client(connectionConfig(target))
  const runtime = new pg.Client(connectionConfig({ ...target, user: process.env.BAR_LOCAL_RUNTIME_USER, maintenance: false }))
  await migrator.connect(); await runtime.connect()
  t.after(async () => { await runtime.end(); await migrator.end() })
  await assertClusterIdentity(migrator, target, { allowUnreadableDataDirectory: true })
  await resetSchema(migrator)
  const files = await listMigrations()
  const prefix = files.filter((file) => file < '0275_')
  for (const file of prefix) {
    const sql = await readFile(path.join(migrations, file), 'utf8')
    await migrator.query('BEGIN')
    try {
      await migrator.query(sql)
      await migrator.query('INSERT INTO bar_local.schema_migrations(version,checksum,applied_by) VALUES ($1,$2,current_user)',
        [file, createHash('sha256').update(sql, 'utf8').digest('hex')])
      await migrator.query('COMMIT')
    } catch (error) { await migrator.query('ROLLBACK'); throw error }
  }
  assert.equal(prefix.at(-1).slice(0, 5), '0274_')
  await seedTestGuard(migrator, target.clusterData)
  await seedSetupSecret(migrator, TEST_SETUP_SECRET_HASH)
  const authority = randomUUID(), business = randomUUID(), outlet = randomUUID(), device = randomUUID()
  const token = sha256Text(`owner-${randomUUID()}`), managerToken = sha256Text(`manager-${randomUUID()}`)
  const commission = (await runtime.query('SELECT bar_local.commission_owner($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS result',
    [authority, business, outlet, 'Upgrade fixture', 'Outlet', 'Owner', sha256Text('1234'), 'test-salt', 100000,
      TEST_SETUP_SECRET_HASH, 'BWP', 'Africa/Gaborone'])).rows[0].result
  const owner = commission.owner_staff_id
  await migrator.query(`INSERT INTO bar_local.devices(id,business_id,outlet_id,name,platform,certificate_fingerprint,token_hash)
    VALUES ($1,$2,$3,'Fixture till','modern','fixture', $4)`, [device, business, outlet, sha256Text(device)])
  const manager = (await migrator.query(`INSERT INTO bar_local.staff(business_id,display_name,role,capabilities,pin_hash,pin_salt,pin_iterations)
    VALUES ($1,'Manager','manager',ARRAY['pos.view','pos.manage','pos.void','pos.cashup','pos.reports'],$2,'test-salt',100000) RETURNING id`,
  [business, sha256Text('5678')])).rows[0].id
  await runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [owner, device, outlet, token])
  await runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)', [manager, device, outlet, managerToken])
  await runtime.query('SELECT bar_local.service_install_signed_entitlement($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [token, device, business, 1, ['bar_accounting_workforce'], 'test-key', new Date().toISOString(), null, sha256Text('fixture-grant')])
  const envelope = (command, payload, operation = randomUUID()) => ({ contract_version: 1, operation_id: operation,
    command, authority_id: authority, authority_epoch: 1, business_id: business, outlet_id: outlet, device_id: device, payload })
  const call = async (fn, env, approvalHash = null) => {
    const result = (await runtime.query(`SELECT bar_local.${fn}($1,$2,$3::jsonb,$4,$5) AS result`,
      [token, device, JSON.stringify(env), sha256Json(env.payload), approvalHash])).rows[0].result
    assert.equal(result.ok, true, JSON.stringify(result.error)); return result
  }
  const product = await call('cmd_catalogue_upsert', envelope('catalogue.upsert', {
    sku: 'UPGRADE-1', name: 'Fixture drink', category: 'Fixture', price: '10.00', tax_rate: '0.14', track_stock: false
  }))
  const shift = await call('cmd_shift_open', envelope('shift.open', { opening_float: '100.00' }))
  await call('cmd_tab_open', envelope('tab.open', { table_label: 'Fixture tab' }))
  const items = [{ product_id: product.result.product_id, quantity: '2' }]
  const quote = (await runtime.query("SELECT bar_local.query_dispatch($1,$2,$3,1,'sales.quote',$4::jsonb) AS result",
    [token, device, authority, JSON.stringify({ shift_id: shift.result.shift_id, items, tip_amount: '0' })])).rows[0].result.data
  assert.match(quote.quote_hash, /^[0-9a-f]{64}$/)
  const saleEnvelope = envelope('sale.commit', { shift_id: shift.result.shift_id, items, discount_amount: '0', tip_amount: '0',
    quote_hash: quote.quote_hash, tenders: [{ method: 'cash', amount: '22.80', tendered: '25.00' }] })
  const sale = await call('cmd_sale_commit', saleEnvelope)
  const returned = envelope('sale.return', { sale_id: sale.result.sale_id,
    lines: [{ sale_line_id: sale.result.receipt.lines[0].sale_line_id, quantity: '1' }], reason: 'Fixture return', disposition: 'restock' })
  const approvalHash = sha256Json(returned.payload)
  const approval = (await runtime.query("SELECT bar_local.service_create_approval($1,$2,$3,'pos.void',$4,'sale',$5) AS result",
    [managerToken, device, manager, approvalHash, sale.result.sale_id])).rows[0].result
  returned.payload.approval_id = approval.approval_id
  await call('cmd_sale_return', returned, approvalHash)

  // Persist the actual pre-upgrade operation identities in both desktop queues.
  // Reopening must retain the uncertain requests and their original payloads.
  const queueDir = await mkdtemp(path.join(os.tmpdir(), 'bar-upgrade-queues-'))
  t.after(async () => {
    const actual = await realpath(queueDir), temporary = await realpath(os.tmpdir())
    assert.ok(actual.startsWith(temporary + path.sep) && path.basename(actual).startsWith('bar-upgrade-queues-'))
    await rm(actual, { recursive: true, force: true })
  })
  const modernPath = path.join(queueDir, 'modern.sqlite'), legacyPath = path.join(queueDir, 'legacy.jsonl')
  const modernEnvelope = { ...saleEnvelope, payload_version: 1 }
  const legacyEnvelope = { ...returned, payload_version: 1 }
  const modern = openSqliteIntentJournal({ filePath: modernPath })
  modern.createIntent(modernEnvelope); modern.markSending(modernEnvelope.operation_id)
  modern.markOutcomeUnknown(modernEnvelope.operation_id, 'REQUEST_TIMEOUT'); modern.close()
  const legacy = new LegacyIntentJournal({ filePath: legacyPath, fsync: true })
  legacy.createIntent({ operationId: legacyEnvelope.operation_id, envelope: legacyEnvelope, actorStaffId: owner })
  legacy.beginAttempt(legacyEnvelope.operation_id); legacy.markUncertain(legacyEnvelope.operation_id, { code: 'REQUEST_TIMEOUT' })

  // Explicit immutable columns avoid comparing newly added migration metadata.
  const evidence = async () => (await migrator.query(`SELECT jsonb_build_object(
    'operations', (SELECT jsonb_agg(jsonb_build_array(operation_id,command,payload_hash,payload,status,commit_sequence) ORDER BY operation_id) FROM bar_local.operations),
    'sales', (SELECT jsonb_agg(jsonb_build_array(id,operation_id,original_sale_id,status,subtotal,tax,total) ORDER BY id) FROM bar_local.sales),
    'lines', (SELECT jsonb_agg(jsonb_build_array(id,sale_id,product_id,quantity,returned_quantity,line_total) ORDER BY id) FROM bar_local.sale_lines),
    'tenders', (SELECT jsonb_agg(jsonb_build_array(id,sale_id,method,amount) ORDER BY id) FROM bar_local.sale_tenders),
    'journals', (SELECT jsonb_agg(jsonb_build_array(id,operation_id,source_type) ORDER BY id) FROM bar_local.journal_entries),
    'tabs', (SELECT jsonb_agg(jsonb_build_array(id,operation_id,status,version) ORDER BY id) FROM bar_local.tabs),
    'outbox', (SELECT jsonb_agg(jsonb_build_array(event_id,operation_id,commit_sequence,event_index,payload_hash,export_batch_id) ORDER BY commit_sequence,event_index) FROM bar_local.outbox),
    'devices', (SELECT jsonb_agg(jsonb_build_array(id,business_id,outlet_id,token_hash) ORDER BY id) FROM bar_local.devices),
    'setup', (SELECT jsonb_build_array(secret_hash,expires_at,used_at) FROM bar_local.setup_state WHERE singleton),
    'licence', (SELECT jsonb_build_array(entitlement_version,entitlement_features,export_key_id) FROM bar_local.authority WHERE singleton)
  ) AS data`)).rows[0].data
  const before = await evidence()
  assert.equal(before.sales.length, 2); assert.ok(before.journals.length > 0); assert.equal(before.tabs.length, 1)
  const applied = await runMigrations(migrator)
  assert.equal(applied[0], '0275_lineage_a_reconciliation.sql')
  assert.deepEqual(await evidence(), before)
  assert.deepEqual(await runMigrations(migrator), [])
  const handshake = (await runtime.query('SELECT bar_local.service_migration_info() AS info')).rows[0].info
  const history = (await migrator.query('SELECT version,checksum FROM bar_local.schema_migrations ORDER BY version')).rows
  assert.equal(handshake.migration_version, files.at(-1))
  assert.equal(handshake.migration_count, files.length)
  assert.equal(handshake.migration_digest, sha256Text(history.map(row => `${row.version}:${row.checksum}`).join('\n')))

  // The test bootstrap is the supported equivalent for this guarded cluster.
  // Production provisioning must refuse the test environment before connecting.
  const bootstrap = fileURLToPath(new URL('../scripts/bootstrap-local.mjs', import.meta.url))
  const provision = fileURLToPath(new URL('../scripts/provision-local.mjs', import.meta.url))
  const rerun = await executeFile(process.execPath, [bootstrap], { timeout: 120000 })
  assert.match(rerun.stdout, /migrations=0/)
  assert.match(rerun.stdout, /setup secret already used; left unchanged/)
  await assert.rejects(executeFile(process.execPath, [provision], { timeout: 30000,
    env: { ...process.env, BAR_LOCAL_PROVISION: '1' } }), (error) => /Refusing to run production provisioning while BAR_LOCAL_TEST_DB=1/.test(error.stderr))
  assert.deepEqual(await evidence(), before)

  const modernAgain = openSqliteIntentJournal({ filePath: modernPath })
  const legacyAgain = new LegacyIntentJournal({ filePath: legacyPath, fsync: true })
  try {
    assert.equal(modernAgain.get(modernEnvelope.operation_id).state, 'outcome_unknown')
    assert.deepEqual(modernAgain.get(modernEnvelope.operation_id).envelope.payload, modernEnvelope.payload)
    assert.equal(legacyAgain.getIntent(legacyEnvelope.operation_id).state, 'uncertain')
    assert.deepEqual(legacyAgain.getIntent(legacyEnvelope.operation_id).envelope.payload, legacyEnvelope.payload)
  } finally { modernAgain.close() }

  // A failed backup must leave no published package; a subsequent real pg_dump
  // must produce a verifiable encrypted package of the same isolated source.
  const backupDir = path.join(queueDir, 'backups')
  const key = loadEncryptionKey({ env: { BAR_LOCAL_BACKUP_KEY: 'ab'.repeat(32) } })
  const backupOptions = { target: { host: target.host, port: target.port, database: target.database,
    // Production backups use the protected administrative connection, which can
    // read objects owned by earlier migration roles as well.
    user: process.env.BAR_LOCAL_BOOTSTRAP_USER || 'postgres', password: process.env.BAR_LOCAL_BOOTSTRAP_PASSWORD || null },
    destinationDir: backupDir, encryptionKey: key, allowTestDatabase: true }
  await assert.rejects(createEncryptedBackup({ ...backupOptions, command: { command: process.execPath, args: ['-e', 'process.exit(3)'] } }),
    (error) => error.code === 'BACKUP_COMMAND_FAILED')
  assert.deepEqual(await readdir(backupDir), [])
  const backup = await createEncryptedBackup(backupOptions)
  assert.equal((await verifyBackupPackage(backup.backup.manifest_path)).sha256, backup.backup.sha256)
  assert.deepEqual(await evidence(), before)
  const replay = await call('cmd_sale_commit', saleEnvelope)
  assert.equal(replay.replayed, true); assert.equal(replay.result.sale_id, sale.result.sale_id)
  const returnReplay = await call('cmd_sale_return', returned, approvalHash)
  assert.equal(returnReplay.replayed, true)
  assert.deepEqual(await evidence(), before)
})
