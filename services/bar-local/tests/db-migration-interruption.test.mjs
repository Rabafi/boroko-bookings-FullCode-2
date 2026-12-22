import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { loadTarget, connectionConfig, assertClusterIdentity } from '../scripts/lib/db-target.mjs'
import { runMigrations, listMigrations, ADMITTED_LINEAGE_GAPS } from '../scripts/lib/migrate.mjs'

test('disconnected migrations roll back before/after version recording, then safely resume', async () => {
  const target = loadTarget({ maintenance: true })
  const admin = new pg.Client(connectionConfig(target))
  await admin.connect()
  const name = `bar_local_test_migration_${randomBytes(8).toString('hex')}`
  const clients = new Set()
  let created = false
  const connect = async () => {
    const c = new pg.Client(connectionConfig({ ...target, database: name, user: process.env.BAR_LOCAL_MIGRATOR_USER, maintenance: false }))
    await c.connect(); clients.add(c); return c
  }
  const end = async (c) => { clients.delete(c); await c.end() }
  try {
    await assertClusterIdentity(admin, target, { allowAbsentMarker: true })
    const create = (await admin.query("SELECT format('CREATE DATABASE %I OWNER %I',$1::text,$2::text) AS sql", [name, process.env.BAR_LOCAL_MIGRATOR_USER])).rows[0].sql
    await admin.query(create); created = true
    for (const phase of ['before-record', 'after-record']) {
      const c = await connect()
      let interrupted = false
      const proxy = { query: async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO bar_local.schema_migrations')) {
          if (phase === 'after-record') await c.query(sql, params)
          interrupted = true
          await end(c)
          throw new Error(`Synthetic disconnect ${phase}`)
        }
        return c.query(sql, params)
      } }
      await assert.rejects(runMigrations(proxy))
      assert.equal(interrupted, true)
      const check = await connect()
      assert.equal((await check.query("SELECT to_regnamespace('bar_local') AS schema")).rows[0].schema, null,
        `uncommitted DDL and version record rolled back ${phase}`)
      await end(check)
    }
    const a = await connect(), b = await connect()
    const expected = await listMigrations()
    const applied = await Promise.all([runMigrations(a), runMigrations(b)])
    assert.equal(applied[0].length + applied[1].length, expected.length)
    assert.deepEqual(await runMigrations(a), [])
    const history = (await a.query('SELECT version, checksum FROM bar_local.schema_migrations ORDER BY version')).rows
    assert.deepEqual(history.map((row) => row.version), expected)

    // A corrupted historical checksum must stop before any pending tail is applied.
    const tail = history.at(-1)
    await a.query('DELETE FROM bar_local.schema_migrations WHERE version=$1', [tail.version])
    await a.query("UPDATE bar_local.schema_migrations SET checksum=repeat('0',64) WHERE version=$1", [history[1].version])
    const logs = []
    await assert.rejects(runMigrations(a, { log: (line) => logs.push(line) }), /checksum mismatch/)
    assert.deepEqual(logs, [])
    assert.equal((await a.query('SELECT 1 FROM bar_local.schema_migrations WHERE version=$1', [tail.version])).rowCount, 0)
    await a.query('UPDATE bar_local.schema_migrations SET checksum=$2 WHERE version=$1', [history[1].version, history[1].checksum])
    await a.query('INSERT INTO bar_local.schema_migrations(version,checksum,applied_by) VALUES ($1,$2,current_user)', [tail.version, tail.checksum])
    assert.deepEqual(await runMigrations(a), [])

    // Exercise the complete admitted history shape without claiming that this
    // synthetic metadata reproduces the predecessor's effective schema.
    const gaps = [...ADMITTED_LINEAGE_GAPS]
    await a.query('DELETE FROM bar_local.schema_migrations WHERE version=ANY($1::text[])', [gaps])
    assert.deepEqual(await runMigrations(a), [])
    assert.equal((await a.query('SELECT count(*)::int AS n FROM bar_local.schema_migrations WHERE version=ANY($1::text[])', [gaps])).rows[0].n, 0)
  } finally {
    for (const c of clients) await c.end()
    await assertClusterIdentity(admin, target, { allowAbsentMarker: true })
    if (created) {
      const drop = (await admin.query("SELECT format('DROP DATABASE %I',$1::text) AS sql", [name])).rows[0].sql
      await admin.query(drop)
    }
    await admin.end()
  }
})
