import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { signedBytes } from '../next35-live-till-fence/fence.mjs'

const fail = code => { throw new Error(code) }
const digest = value => createHash('sha256').update(signedBytes(value)).digest('hex')
const maxBytes = 8 * 1024 * 1024

// Qualification storage only. A crashed writer leaves its lock in place. It
// requires reviewed recovery; no process guesses whether that writer is dead.
function checkDirectory(path) {
  if (!isAbsolute(path) || resolve(path) !== path) fail('invalid-store-path')
  let current = path
  for (;;) {
    const stat = lstatSync(current)
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('unsafe-store-path')
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  if (realpathSync(path) !== path) fail('unsafe-store-path')
}
function regularFile(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) fail('invalid-store-file')
}
function syncDirectory(path) {
  // Windows does not expose a portable directory fsync through Node. Its
  // power-loss guarantees must be qualified on the installed filesystem.
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function writeNew(path, content) {
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, content, 'utf8'); fsyncSync(fd) } finally { closeSync(fd) }
}
function serialize(state) {
  const text = JSON.stringify({ state, sha256: digest(state) })
  if (Buffer.byteLength(text) > maxBytes) fail('store-limit')
  return text
}
function load(path) {
  regularFile(path)
  let envelope
  try { envelope = JSON.parse(readFileSync(path, 'utf8')) } catch { fail('store-corrupt') }
  if (!envelope || !envelope.state || envelope.sha256 !== digest(envelope.state) || envelope.state.version !== 1) fail('store-corrupt')
  return envelope.state
}

export function createHoldStore(directory, identity) {
  if (!isAbsolute(directory) || resolve(directory) !== directory) fail('invalid-store-path')
  checkDirectory(dirname(directory))
  // Explicit creation only. An existing or damaged profile is never replaced.
  mkdirSync(directory, { mode: 0o700 })
  checkDirectory(directory)
  writeNew(join(directory, 'state.json'), serialize({ version: 1, identity, active_hold: null, holds: {}, admissions: {} }))
  syncDirectory(directory)
  syncDirectory(dirname(directory))
  return openHoldStore(directory, identity)
}

export function openHoldStore(directory, identity) {
  checkDirectory(directory)
  const statePath = join(directory, 'state.json'), lockPath = join(directory, 'writer.lock')
  const read = () => {
    const state = load(statePath)
    if (!signedBytes(state.identity).equals(signedBytes(identity)) || !state.holds || !state.admissions) fail('store-identity-mismatch')
    return state
  }
  read()
  return {
    transact(work) {
      checkDirectory(directory)
      let fd
      try { fd = openSync(lockPath, 'wx', 0o600) } catch (error) {
        if (error.code === 'EEXIST') fail('store-locked-recovery-required')
        throw error
      }
      const token = randomUUID()
      let staging
      try {
        writeFileSync(fd, token, 'utf8'); fsyncSync(fd)
        const state = read()
        const result = work(state)
        if (result && typeof result.then === 'function') fail('async-store-transaction')
        staging = join(directory, `state-${randomUUID()}.tmp`)
        writeNew(staging, serialize(state))
        renameSync(staging, statePath)
        staging = undefined
        syncDirectory(directory)
        return result
      } finally {
        closeSync(fd)
        if (staging) { try { unlinkSync(staging) } catch {} }
        // Never remove a lock that no longer belongs to this transaction.
        regularFile(lockPath)
        if (readFileSync(lockPath, 'utf8') !== token) fail('store-lock-changed')
        unlinkSync(lockPath)
        syncDirectory(directory)
      }
    }
  }
}
