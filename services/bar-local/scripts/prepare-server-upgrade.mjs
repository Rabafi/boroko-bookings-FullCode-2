// Elevated installer preflight. Never runs migrations or changes live records.
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { loadConfig } from '../dist/config.js'
import { createEncryptedBackup, createPgDumpSpec, hashFile, loadEncryptionKey, verifyBackupPackage } from '../dist/operations/backup.js'
import { runRestoreDrill } from '../dist/operations/restoreDrill.js'
import { assertUpgradeDrill, assertUpgradeProofIdentity } from './lib/server-upgrade-policy.mjs'

const normalPath = (value) => path.resolve(value).replaceAll('\\', '/').toLowerCase()
const fail = (message) => { throw new Error(message) }

async function identity(config) {
  if (config.failover.role !== 'primary' || !config.backup.databaseUrl || !config.backup.keyConfigured) {
    fail('A primary authority and protected backup connection and key are required for an upgrade.')
  }
  const url = new URL(config.backup.databaseUrl)
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const database = decodeURIComponent(url.pathname.slice(1))
  const port = Number(url.port || 5432)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash
    || !['127.0.0.1', '::1', 'localhost'].includes(host) || database !== config.db.database
    || port !== config.db.port || database !== process.env.BAR_LOCAL_UPGRADE_EXPECTED_DATABASE
    || port !== Number(process.env.BAR_LOCAL_UPGRADE_EXPECTED_PORT) || /^bar_local_test(?:_|$)/.test(database)) {
    fail('The protected backup connection does not match the expected local Bar database and port.')
  }
  const client = new pg.Client({ host, port, database, user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password) || undefined, connectionTimeoutMillis: 10000 })
  await client.connect()
  try {
    const directory = (await client.query('SHOW data_directory')).rows[0]?.data_directory
    if (!directory || !process.env.BAR_LOCAL_UPGRADE_EXPECTED_DATA_DIR
      || normalPath(await realpath(directory)) !== normalPath(await realpath(process.env.BAR_LOCAL_UPGRADE_EXPECTED_DATA_DIR))) {
      fail('The connected PostgreSQL data directory does not match the installed Bar server.')
    }
    const row = (await client.query(`SELECT authority_id::text, authority_epoch::text, business_id::text,
      (SELECT count(*)::int FROM bar_local.operations WHERE status='executing') AS executing,
      (SELECT count(*)::int FROM bar_local.shifts WHERE status='open') AS shifts,
      (SELECT count(*)::int FROM bar_local.tabs WHERE status='open') AS tabs
      FROM bar_local.authority WHERE singleton`)).rows
    if (row.length !== 1 || !/^[0-9a-f-]{36}$/i.test(row[0].authority_id || '')
      || !/^[0-9a-f-]{36}$/i.test(row[0].business_id || '') || !/^[1-9][0-9]*$/.test(row[0].authority_epoch || '')) {
      fail('The Bar authority identity could not be verified.')
    }
    if (row[0].executing || row[0].shifts || row[0].tabs) {
      fail('Close all shifts and tabs and reconcile executing operations before upgrading the Bar server.')
    }
    return { authority_id: row[0].authority_id, authority_epoch: row[0].authority_epoch,
      business_id: row[0].business_id, database, port, data_directory: normalPath(await realpath(directory)) }
  } finally { await client.end() }
}

async function main() {
  const config = loadConfig()
  const current = await identity(config)
  if (process.argv[2] === 'prepare') {
    const url = new URL(config.backup.databaseUrl)
    const target = { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5432),
      database: decodeURIComponent(url.pathname.slice(1)), user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password) || null }
    const spec = createPgDumpSpec(target, { command: config.backup.pgDump })
    const env = { ...(spec.env ?? process.env) }
    delete env.BAR_LOCAL_ADMIN_DATABASE_URL; delete env.BAR_LOCAL_STANDBY_ADMIN_DATABASE_URL
    delete env.BAR_LOCAL_SETUP_SECRET; delete env.BAR_LOCAL_REPLICATION_PASSWORD
    const backup = await createEncryptedBackup({ target, destinationDir: config.backup.dir,
      encryptionKey: loadEncryptionKey({ keyFile: config.backup.keyFile }), label: 'pre-server-upgrade', command: { ...spec, env } })
    const verified = await verifyBackupPackage(backup.backup.manifest_path)
    const drill = await runRestoreDrill({ config, fileName: backup.backup.file_name,
      authorizedBy: 'Windows server installer', reason: 'Explicit Bar server upgrade checkpoint' })
    assertUpgradeDrill(current, verified, drill)
    const after = await identity(config)
    if (JSON.stringify(after) !== JSON.stringify(current)) fail('The Bar authority changed during checkpoint verification.')
    const proof = { identity: current, manifest: backup.backup.manifest_path, sha256: verified.sha256,
      manifest_sha256: await hashFile(backup.backup.manifest_path), evidence: drill.evidence_path,
      evidence_sha256: await hashFile(drill.evidence_path), completed_at: drill.completed_at }
    console.log(JSON.stringify(proof))
  } else if (process.argv[2] === 'recheck') {
    const proof = JSON.parse(process.env.BAR_LOCAL_UPGRADE_PROOF || 'null')
    assertUpgradeProofIdentity(proof, current)
    if (await hashFile(proof.manifest) !== proof.manifest_sha256 || await hashFile(proof.evidence) !== proof.evidence_sha256
      || (await verifyBackupPackage(proof.manifest)).sha256 !== proof.sha256) fail('The upgrade checkpoint or authority changed. Prepare a fresh verified checkpoint.')
    console.log('verified')
  } else fail('Use prepare or recheck.')
}

main().catch((error) => { console.error(`Server upgrade refused: ${error.message}`); process.exitCode = 1 })
