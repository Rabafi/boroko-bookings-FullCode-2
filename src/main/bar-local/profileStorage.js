// @ts-check
import { Worker } from 'node:worker_threads'
import { mkdirSync } from 'node:fs'
import { resolve, relative, isAbsolute } from 'node:path'

export const PROFILE_STORAGE_HOST_FLAG = '--bar-profile-storage-host'
export const PROFILE_STORAGE_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 15_000

/** @typedef {{isEncryptionAvailable():boolean, encryptString(value:string):Buffer, decryptString(value:Buffer):string}} Storage */

/** Keep Chromium's OS encryption key in its owning profile/process. No renderer IPC is exposed.
 * @param {{nativeStorage:Storage,basePath:string,workerPath:string,electronPath:string,appPath:string,packaged:boolean}} options
 */
export function createProfileStoragePool(options) {
  const base = resolve(options.basePath)
  /** @type {Map<string, {storage:Storage,close:()=>void}>} */
  const contexts = new Map()
  let closed = false
  return {
    /** @param {string} path @returns {Storage} */
    forPath(path) {
      if (closed) throw new Error('Protected profile storage has closed.')
      const root = resolve(path)
      const key = process.platform === 'win32' ? root.toLowerCase() : root
      const baseKey = process.platform === 'win32' ? base.toLowerCase() : base
      if (key === baseKey) return options.nativeStorage
      const child = relative(base, root)
      if (child === '..' || child.startsWith('..\\') || child.startsWith('../') || isAbsolute(child)) throw new Error('Protected storage cannot leave the application profile.')
      const existing = contexts.get(key)
      if (existing) return existing.storage
      const memory = new SharedArrayBuffer(PROFILE_STORAGE_BYTES)
      const state = new Int32Array(memory, 0, 2)
      const bytes = new Uint8Array(memory, 8)
      /** @type {Worker|null} */ let worker = null
      let fenced = false
      const close = () => { fenced = true; worker?.postMessage({ method: 'close' }) }
      /** @param {'available'|'encrypt'|'decrypt'} method @param {string} [value] */
      const call = (method, value) => {
        if (closed || fenced) throw new Error('Protected profile storage is unavailable. Preserve this profile and reopen the app.')
        if (value && Buffer.byteLength(value, 'utf8') > PROFILE_STORAGE_BYTES / 2) throw new Error('Protected profile record exceeds the supported size.')
        if (!worker) {
          mkdirSync(root, { recursive: true, mode: 0o700 })
          worker = new Worker(options.workerPath, { workerData: { memory, root, electronPath: options.electronPath, appPath: options.appPath, packaged: options.packaged } })
          worker.on('error', () => { fenced = true })
          worker.unref()
        }
        bytes.fill(0)
        Atomics.store(state, 1, 0)
        Atomics.store(state, 0, 0)
        worker.postMessage({ method, value })
        if (Atomics.wait(state, 0, 0, TIMEOUT_MS) === 'timed-out') { close(); throw new Error('Protected profile storage timed out. No replacement key was created; reopen the app.') }
        try {
          const length = Atomics.load(state, 1)
          if (length < 1 || length > bytes.length) throw new Error('Protected profile storage returned an invalid reply.')
          const reply = JSON.parse(Buffer.from(bytes.subarray(0, length)).toString('utf8'))
          if (!reply || reply.ok !== true) throw new Error('This Windows profile could not read the protected Bar record. Preserve the original profile for recovery.')
          if (method === 'available' ? typeof reply.value !== 'boolean' : typeof reply.value !== 'string') throw new Error('Protected profile storage returned an invalid value.')
          return reply.value
        } finally { bytes.fill(0) }
      }
      const storage = {
        isEncryptionAvailable: () => call('available') === true,
        encryptString: (/** @type {string} */ value) => Buffer.from(call('encrypt', value), 'base64'),
        decryptString: (/** @type {Buffer} */ value) => String(call('decrypt', value.toString('base64')))
      }
      contexts.set(key, { storage, close })
      return storage
    },
    close() { if (!closed) { for (const context of contexts.values()) context.close(); closed = true } }
  }
}

/** Private child entry: no window, business database, network, filesystem RPC or renderer.
 * @param {{app:import('electron').App,safeStorage:Storage,argv?:string[]}} options
 */
export function startProfileStorageHost({ app, safeStorage, argv = process.argv }) {
  const arg = argv.find((value) => value.startsWith('--bar-profile-storage-root='))
  if (!process.send || !arg) { app.exit(1); return }
  const root = arg.slice('--bar-profile-storage-root='.length)
  if (!isAbsolute(root)) { app.exit(1); return }
  app.setPath('userData', root)
  app.disableHardwareAcceleration()
  process.on('disconnect', () => app.exit(0))
  void app.whenReady().then(() => {
    process.on('message', (/** @type {any} */ request) => {
      let value
      try {
        if (!request || !['available', 'encrypt', 'decrypt'].includes(request.method)) throw new Error('Invalid protected storage method.')
        if (request.method === 'available') value = safeStorage.isEncryptionAvailable()
        else {
          if (!safeStorage.isEncryptionAvailable() || typeof request.value !== 'string' || Buffer.byteLength(request.value, 'utf8') > PROFILE_STORAGE_BYTES / 2) throw new Error('Protected storage unavailable.')
          value = request.method === 'encrypt' ? safeStorage.encryptString(request.value).toString('base64') : safeStorage.decryptString(Buffer.from(request.value, 'base64'))
        }
        process.send?.({ ok: true, value })
      } catch { process.send?.({ ok: false }) }
    })
    process.send?.({ ready: true })
  }).catch(() => app.exit(1))
}
