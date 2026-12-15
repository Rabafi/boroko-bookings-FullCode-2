// Private worker rendezvous keeps synchronous safeStorage consumers on their existing contract.
// Only this thread waits for the hidden Electron host; the host has its own event loop.
import { parentPort, workerData } from 'node:worker_threads'
import { spawn } from 'node:child_process'
const port = parentPort
if (!port) throw new Error('Profile storage requires a private worker port.')
/** @typedef {{method:'available'|'encrypt'|'decrypt'|'close',value?:string}} Request */
const { memory, root, electronPath, appPath, packaged } = workerData
const state = new Int32Array(memory, 0, 2)
const bytes = new Uint8Array(memory, 8)
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const args = [...(packaged ? [] : [appPath]), '--bar-profile-storage-host', `--bar-profile-storage-root=${root}`]
const child = spawn(electronPath, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
let ready = false
let dead = false
/** @type {Request|null} */
let pending = null
/** @param {unknown} result */
const reply = (result) => {
  let buffer = Buffer.from(JSON.stringify(result ?? { ok: false }))
  if (buffer.length > bytes.length) buffer = Buffer.from('{"ok":false}')
  bytes.set(buffer)
  Atomics.store(state, 1, buffer.length)
  Atomics.store(state, 0, 1)
  Atomics.notify(state, 0)
  buffer.fill(0)
  pending = null
}
const fail = () => { dead = true; if (pending) reply({ ok: false }) }
child.on('error', fail)
child.on('exit', () => { fail(); port.close() })
child.on('message', (message) => {
  if (typeof message === 'object' && message !== null && 'ready' in message && message.ready === true) { ready = true; if (pending) child.send(pending); return }
  if (pending) reply(message)
})
port.on('message', (/** @type {Request} */ request) => {
  if (!request || !['available', 'encrypt', 'decrypt', 'close'].includes(request.method)) { reply({ ok: false }); return }
  if (request.method === 'close') { child.kill(); port.close(); return }
  pending = request
  if (dead) reply({ ok: false })
  else if (ready) child.send(request)
})
