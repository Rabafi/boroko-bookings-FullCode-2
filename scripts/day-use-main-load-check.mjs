/**
 * Main-process load check for the Day Use write path.
 *
 * `pool.js` pulls in Electron built-ins through its dependency chain, so the
 * bundle aliases `electron` to a small stub. Evaluating the bundle in Node
 * proves there is no module-top-level reference to `data`, `extras` or
 * `inventoryById` outside `addPoolDayUse`, which would throw a ReferenceError
 * at import time.
 */
import { build } from 'esbuild'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(ROOT, 'src/main/domains/pool.js')

const electronStub = `
const noop = () => {}
export const app = { getPath: () => '.', on: noop, whenReady: () => Promise.resolve(), isPackaged: false }
export const ipcMain = { handle: noop, on: noop }
export const ipcRenderer = { invoke: () => Promise.resolve(), on: noop, send: noop }
export const shell = { openExternal: noop, showSaveDialog: () => Promise.resolve(null), openPath: noop }
export const dialog = { showMessageBox: () => Promise.resolve({ response: 0 }), showErrorBox: noop }
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (v) => Buffer.from(String(v)), decryptString: (v) => String(v) }
export const BrowserWindow = class {}
export const clipboard = { writeText: noop }
export default { app, ipcMain, ipcRenderer, shell, dialog, safeStorage, BrowserWindow, clipboard }
`

const dir = mkdtempSync(join(tmpdir(), 'day-use-load-'))
const stubFile = join(dir, 'electron-stub.mjs')
const outfile = join(dir, 'pool.bundle.mjs')

try {
  writeFileSync(stubFile, electronStub)
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    logLevel: 'error',
    alias: { electron: stubFile },
    define: {
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://stub.invalid',
        VITE_SUPABASE_ANON_KEY: 'stub-anon-key',
        VITE_ENV: 'test'
      })
    },
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
    }
  })
  writeFileSync(outfile, result.outputFiles[0].text)
  const mod = await import(pathToFileURL(outfile).href)
  if (typeof mod.addPoolDayUse !== 'function') {
    throw new Error('addPoolDayUse is not exported')
  }
  console.log('day-use main load check: ok (bundle evaluated; addPoolDayUse exported; no top-level ReferenceError)')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
