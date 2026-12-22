// Direct invocation only. Creates and stops a fresh loopback-only PostgreSQL.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { openSync, closeSync, existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.NODE_TEST_CONTEXT) throw new Error('Run this disposable fixture directly.')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'services/bar-local/package.json'))
const { Client } = require('pg')
const bin = path.join(root, 'services/bar-local/.local/pg17runtime/pgsql/bin')
const exe = name => path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''))
const tmp = path.join(root, '.tmp')
await mkdir(tmp, { recursive: true })
if ((await realpath(tmp)).toLowerCase() !== tmp.toLowerCase()) throw new Error('Linked temporary directory refused.')
const work = await mkdtemp(path.join(tmp, 'cc-support-disposable-'))
const data = path.join(work, 'data')
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(PG|DATABASE_URL$|SUPABASE_)/i.test(key)) delete env[key]
const server = net.createServer()
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
const port = server.address().port
await new Promise(resolve => server.close(resolve))
const run = (name, args) => {
  const result = spawnSync(exe(name), args, { cwd: root, env, windowsHide: true, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${name} failed: ${result.error?.message || result.stderr || result.stdout}`)
  return result.stdout
}
let child, verified = false
async function verify() {
  const client = new Client({ host: '127.0.0.1', port, user: 'cc_test', database: 'postgres', connectionTimeoutMillis: 1000 })
  try {
    await client.connect()
    const { rows } = await client.query("select current_setting('data_directory') as data, current_setting('port') as port")
    if (path.resolve(rows[0].data).toLowerCase() !== data.toLowerCase() || Number(rows[0].port) !== port) {
      throw new Error('Disposable cluster identity mismatch')
    }
    verified = true
  } finally { await client.end().catch(() => {}) }
}
try {
  run('initdb', ['-D', data, '-U', 'cc_test', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
  const log = openSync(path.join(work, 'postgres.log'), 'wx')
  child = spawn(exe('postgres'), ['-D', data, '-h', '127.0.0.1', '-p', String(port)], { cwd: root, env, windowsHide: true, stdio: ['ignore', log, log] })
  closeSync(log)
  let startupError
  child.on('error', error => { startupError = error })
  for (let i = 0; i < 120 && !verified; i++) {
    if (startupError || child.exitCode !== null) break
    try { await verify() } catch (error) {
      if (/identity mismatch/.test(error.message)) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  if (!verified) throw startupError || new Error('Disposable PostgreSQL did not start.')
  for (const file of ['tests/fixtures/command-central-support/setup.sql', 'supabase/migrations/20261222120000_command_central_scoped_support.sql', 'tests/fixtures/command-central-support/assertions.sql']) {
    console.log(`Applying ${file}`)
    run('psql', ['-X', '-h', '127.0.0.1', '-p', String(port), '-U', 'cc_test', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', path.join(root, file)])
  }
  console.log('PASS: scoped paging, permissions, lifecycle replay, conflicts and audit.')
} finally {
  if (verified) {
    await verify()
    run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
  } else if (child && child.exitCode === null) child.kill()
  if (existsSync(path.join(data, 'postmaster.pid'))) throw new Error(`Cluster not confirmed stopped; preserved ${work}`)
  if (path.resolve(await realpath(work)) !== path.resolve(work) || !work.startsWith(tmp + path.sep + 'cc-support-disposable-')) {
    throw new Error('Unexpected disposable cleanup path.')
  }
  await rm(work, { recursive: true })
}
