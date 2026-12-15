import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createProfileStoragePool } from '../src/main/bar-local/profileStorage.js'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(process.env.BAR_PROFILE_STORAGE_TEST_ROOT || tmpdir(), 'bar-profile-storage-test-'))
const helper = join(root, 'host.cjs')
const moduleUrl = pathToFileURL(join(repo, 'src/main/bar-local/profileStorage.js')).href
writeFileSync(helper, `const {app,safeStorage}=require('electron');import(${JSON.stringify(moduleUrl)}).then(({startProfileStorageHost})=>startProfileStorageHost({app,safeStorage})).catch(()=>app.exit(1));`)
const compiled = process.argv.includes('--compiled')
if (compiled) process.env.BOROKO_PRODUCT = 'hospitality-pos'
const parent = { isEncryptionAvailable: () => true, encryptString() { throw Error('Parent key used for child encryption') }, decryptString() { throw Error('Parent key used for child decryption') } }
const pool = createProfileStoragePool({ nativeStorage: parent, basePath: root, workerPath: join(repo, compiled ? 'out/hospitality-pos/main/barStorageWorker.js' : 'src/main/bar-local/profileStorageWorker.js'),
  electronPath: createRequire(import.meta.url)('electron'), appPath: compiled ? repo : helper, packaged: false })
try {
  assert.equal(pool.forPath(root), parent)
  const bar = pool.forPath(join(root, 'local-bar-workspace'))
  const other = pool.forPath(join(root, 'other-isolated-profile'))
  assert.equal(bar.isEncryptionAvailable(), true)
  const encrypted = bar.encryptString('synthetic staff credential and saved operation')
  assert.equal(bar.decryptString(encrypted), 'synthetic staff credential and saved operation')
  assert.throws(() => other.decryptString(encrypted), /protected Bar record/)
  for (let index = 0; index < 10; index++) assert.equal(bar.decryptString(bar.encryptString(`saved-operation-${index}`)), `saved-operation-${index}`)
  assert.throws(() => pool.forPath(join(root, '..', 'escape')), /leave/)
  assert.equal(pool.forPath(join(root, 'local-bar-workspace')), bar)
  writeFileSync(join(root, 'result.json'), JSON.stringify({ passed: true, profileIsolation: true, repeatedJournalProtection: true }))
  console.log(JSON.stringify({ passed: true, profileIsolation: true, repeatedJournalProtection: true, customerDataTouched: false, evidence: root }))
} finally { pool.close() }
assert.throws(() => pool.forPath(root), /closed/)
