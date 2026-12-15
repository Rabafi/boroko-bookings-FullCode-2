// @ts-check
/**
 * Persisted installation identity for staged-rollout cohort assignment.
 *
 * The identity is created once and persisted in the app's existing userData
 * directory (never re-keyed per session), preserved across restarts, and is
 * NOT a secret. Cohort assignment is deterministic server-side from this id.
 *
 * Back-compat: when no persisted id exists yet, we seed it with the EXACT
 * value the previous updater used — sha256(userDataPath).slice(0,24) — so a
 * device keeps its current rollout cohort across this migration. Persisting it
 * then makes the cohort survive even if the userData path later moves.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const FILE_NAME = 'release-installation-id'

/** @param {string} userDataPath */
export function legacyDerivedInstallationId(userDataPath) {
  // EXACT previous updater identity: sha256(userDataPath).slice(0,24), no prefix.
  return createHash('sha256').update(String(userDataPath || 'boroko-desktop')).digest('hex').slice(0, 24)
}

/**
 * @param {{ userDataPath: string, readFile?: typeof readFileSync, writeFile?: typeof writeFileSync, rename?: typeof renameSync, exists?: typeof existsSync, randomUUID?: () => string }} opts
 * @returns {{ id: string, persisted: boolean, seededFrom: string }}
 */
export function loadOrCreateInstallationId(opts) {
  const userDataPath = opts.userDataPath
  const file = join(userDataPath, FILE_NAME)
  const readFile = opts.readFile ?? readFileSync
  const writeFile = opts.writeFile ?? writeFileSync
  const rename = opts.rename ?? renameSync
  const exists = opts.exists ?? existsSync
  const uuid = opts.randomUUID ?? randomUUID

  // 1) existing persisted identity
  try {
    if (exists(file)) {
      const raw = String(readFile(file, 'utf8')).trim()
      if (isValidId(raw)) return { id: raw, persisted: true, seededFrom: 'file' }
    }
  } catch { /* fall through to recreate */ }

  // 2) seed back-compat: seeded with EXACT previous derivation sha256(userData).slice(24), then persist
  const derived = legacyDerivedInstallationId(userDataPath)
  const tmp = `${file}.tmp-${process.pid}`
  try {
    writeFile(tmp, derived, { encoding: 'utf8', mode: 0o600 })
    rename(tmp, file)
    return { id: derived, persisted: true, seededFrom: 'seeded-from-userData' }
  } catch {
    // read-only / sandboxed FS: keep working, but report non-persisted.
    try { writeFile(file, derived, { encoding: 'utf8', mode: 0o600 }); return { id: derived, persisted: true, seededFrom: 'seeded-from-userData' } } catch {}
    return { id: derived, persisted: false, seededFrom: 'derived-fallback' }
  }
}

/** @param {string} value */
function isValidId(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128 && /^[A-Za-z0-9:_-]+$/.test(value)
}

export const INSTALLATION_ID_FILE = FILE_NAME
