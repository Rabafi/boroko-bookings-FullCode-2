import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { PRODUCT_IDS } from '../packages/product-config/index.js'
import { barLocalInputFingerprint } from './bar-local-build-inputs.mjs'
import { verifyBarGuidePackage } from './verify-bar-guide-package.mjs'
import { barDiagnosticOutput } from './bar-diagnostic-output.mjs'

const [productId, action] = process.argv.slice(2)
const validActions = new Set(['dev', 'build', 'dist', 'publish'])
if (!PRODUCT_IDS.includes(productId) || !validActions.has(action)) {
  throw new Error(`Usage: node scripts/product-app.mjs <${PRODUCT_IDS.join('|')}> <dev|build|dist|publish>`)
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env, BOROKO_PRODUCT: productId }

function runNode(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: rootDir, env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(script)} ${args.join(' ')} exited with ${code}`)))
  })
}

const electronViteCli = path.join(rootDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const electronBuilderCli = path.join(rootDir, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
const serverPayload = path.join(rootDir, 'build', 'bar-local-server')
const workspaceKey = createHash('sha256')
  .update(process.platform === 'win32' ? rootDir.toLowerCase() : rootDir)
  .digest('hex')
  .slice(0, 20)
const productBuildLockDirectory = path.join(os.tmpdir(), 'tsa-bonno-product-build-locks', workspaceKey)
const productBuildLockPath = path.join(productBuildLockDirectory, `${productId}.lock`)

function readBuildLock() {
  try {
    const stat = statSync(productBuildLockPath)
    let pid = null
    try { pid = Number(JSON.parse(readFileSync(productBuildLockPath, 'utf8')).pid) || null } catch { /* a just-created lock is treated as active briefly */ }
    return { pid, ageMs: Math.max(0, Date.now() - stat.mtimeMs) }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function isBuildProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function acquireProductBuildLock() {
  mkdirSync(productBuildLockDirectory, { recursive: true })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(productBuildLockPath, 'wx', 0o600)
      writeFileSync(fd, JSON.stringify({ pid: process.pid, productId, startedAt: new Date().toISOString() }))
      closeSync(fd)
      return () => {
        const lock = readBuildLock()
        if (lock?.pid === process.pid) unlinkSync(productBuildLockPath)
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const lock = readBuildLock()
      if (lock?.pid && isBuildProcessAlive(lock.pid) || lock && !lock.pid && lock.ageMs < 10000) {
        throw new Error(`A ${productId} build is already running. Wait for it to finish before starting another build.`)
      }
      try { unlinkSync(productBuildLockPath) } catch (unlinkError) { if (unlinkError?.code !== 'ENOENT') throw unlinkError }
    }
  }
  throw new Error(`Could not acquire the ${productId} build lock`)
}

async function withProductBuildLock(runBuild) {
  const release = acquireProductBuildLock()
  try { return await runBuild() } finally { release() }
}

// Automatic Bar server setup installs only from the payload staged at build
// time. A normal build must fail closed when that payload is absent rather
// than shipping a setup screen that cannot work. Local development may omit
// it so unrelated work can still run; the setup screen then explains that the
// server package is missing.
async function ensureServerPayload({ required }) {
  if (productId !== 'hospitality-pos' || process.env.BAR_LOCAL_SKIP_SERVER_STAGE === '1') return
  const manifestPath = path.join(serverPayload, 'manifest.json')
  let current = false
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    current = manifest.source_fingerprint === barLocalInputFingerprint(rootDir)
  } catch { /* missing or invalid stage needs a rebuild */ }
  if (current) {
    await runNode(path.join(rootDir, 'scripts', 'stage-bar-local-server.mjs'), ['--verify-only'])
    return
  }
  if (!required) {
    console.warn('[product-app] Local Bar server payload is not staged. Automatic server setup will be unavailable in this development build. Run: npm run bar-local:stage')
    return
  }
  await runNode(path.join(rootDir, 'scripts', 'stage-bar-local-server.mjs'), [])
}

async function stageDesktopUpdateTrust({ publication = false } = {}) {
  if (productId !== 'hospitality-pos') return
  await runNode(path.join(rootDir, 'scripts', 'stage-bar-desktop-update-trust.mjs'), publication ? ['--require-trust'] : [])
}

async function verifyServerPayloadForPackaging(expectedFingerprint) {
  if (productId !== 'hospitality-pos') return
  if (process.env.BAR_LOCAL_SKIP_SERVER_STAGE === '1') {
    throw new Error('A hospitality POS installer requires the verified local Bar server payload.')
  }
  const manifest = JSON.parse(readFileSync(path.join(serverPayload, 'manifest.json'), 'utf8'))
  if (barLocalInputFingerprint(rootDir) !== expectedFingerprint || manifest.source_fingerprint !== expectedFingerprint) {
    throw new Error('Local Bar inputs changed during the desktop build. Rebuild before packaging.')
  }
  await runNode(path.join(rootDir, 'scripts', 'stage-bar-local-server.mjs'), ['--verify-only'])
}

function checkBarGuidesForPackaging(publication) {
  if (productId !== 'hospitality-pos') return
  try {
    const version = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version
    verifyBarGuidePackage(rootDir, version)
  } catch (error) {
    if (publication) throw new Error(`Approved Bar guides are required for publication. ${error.message}`)
    console.warn(`[product-app] Diagnostic installer only. Approved Bar guides are unavailable. ${error.message}`)
  }
}

function localDiagnosticBuilderArguments() {
  if (process.env.BAR_LOCAL_DIAGNOSTIC_OUTPUT_NAME &&
    (productId !== 'hospitality-pos' || process.env.BAR_LOCAL_UNSIGNED_DIAGNOSTIC !== '1')) {
    throw new Error('A separate diagnostic output requires the unsigned Hospitality POS diagnostic mode.')
  }
  if (productId !== 'hospitality-pos' || process.env.BAR_LOCAL_UNSIGNED_DIAGNOSTIC !== '1') return []
  if (process.platform !== 'win32') throw new Error('The unsigned Windows diagnostic requires Windows.')
  const electronDirectory = path.join(rootDir, 'node_modules', 'electron')
  const distribution = path.join(electronDirectory, 'dist')
  const expected = JSON.parse(readFileSync(path.join(electronDirectory, 'package.json'), 'utf8')).version
  const actual = readFileSync(path.join(distribution, 'version'), 'utf8').trim().replace(/^v/, '')
  if (actual !== expected || !existsSync(path.join(distribution, 'electron.exe'))) {
    throw new Error('The installed Electron distribution does not match its package version.')
  }
  console.warn('[product-app] Building an unsigned local diagnostic with the installed Electron distribution.')
  const output = process.env.BAR_LOCAL_DIAGNOSTIC_OUTPUT_NAME
    ? [`--config.directories.output=${barDiagnosticOutput(rootDir, process.env.BAR_LOCAL_DIAGNOSTIC_OUTPUT_NAME)}`] : []
  return [`--config.electronDist=${distribution}`, '--config.win.signAndEditExecutable=false', '--config.win.signExecutable=false', ...output]
}

if (action === 'dev') {
  await stageDesktopUpdateTrust()
  await ensureServerPayload({ required: false })
  await runNode(electronViteCli, ['dev'])
}
if (action === 'build') {
  await withProductBuildLock(async () => {
    await stageDesktopUpdateTrust()
    await ensureServerPayload({ required: true })
    await runNode(electronViteCli, ['build'])
  })
}
if (action === 'dist') {
  await withProductBuildLock(async () => {
    await stageDesktopUpdateTrust()
    await ensureServerPayload({ required: true })
    const fingerprint = productId === 'hospitality-pos' ? barLocalInputFingerprint(rootDir) : null
    await runNode(electronViteCli, ['build'])
    await verifyServerPayloadForPackaging(fingerprint)
    checkBarGuidesForPackaging(false)
    await runNode(electronBuilderCli, ['--config', `apps/${productId}/electron-builder.json`, '--win', 'nsis', '--publish', 'never', ...localDiagnosticBuilderArguments()])
  })
}
if (action === 'publish') {
  await withProductBuildLock(async () => {
    await stageDesktopUpdateTrust({ publication: true })
    await ensureServerPayload({ required: true })
    const fingerprint = productId === 'hospitality-pos' ? barLocalInputFingerprint(rootDir) : null
    await runNode(electronViteCli, ['build'])
    await verifyServerPayloadForPackaging(fingerprint)
    checkBarGuidesForPackaging(true)
    await runNode(electronBuilderCli, ['--config', `apps/${productId}/electron-builder.json`, '--win', 'nsis', '--publish', 'always'])
  })
}
