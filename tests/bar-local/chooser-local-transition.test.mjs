import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerBarLocalIpc } from '../../src/main/bar-local/electronRuntime.js'
import { WorkspaceHost } from '../../src/main/workspaceHost.js'
import { writeLocalBarChooserSummary } from '../../src/main/bar-local/chooserEntry.js'

const authority = { authority_mode: 'bar_local', product: 'hospitality-pos',
  business_id: 'e513f287-3c0d-4a8a-9e30-3c498de85b99',
  outlet_ids: ['1fa934c2-981b-4d4e-8c02-1851cd96c4ea'], active_outlet_id: '1fa934c2-981b-4d4e-8c02-1851cd96c4ea',
  authority_id: 'a7cf64e8-bf07-4bb6-ac6e-7129c6b26fc7', authority_epoch: 1, contract_version: 1, base_url: 'http://127.0.0.1:4317' }

function makeFixture(t, decryptAuthority) {
  const root = mkdtempSync(join(tmpdir(), 'bar-chooser-transition-'))
  const child = join(root, 'local-bar-workspace', 'bar-local')
  mkdirSync(child, { recursive: true })
  writeFileSync(join(child, 'authority.bin'), 'protected-authority')
  writeFileSync(join(child, 'device-credential.bin'), 'protected-device-credential')
  writeLocalBarChooserSummary({ barRoot: child, label: 'Saved Bar', completion: 'complete' })
  const handlers = new Map(), selections = []
  const host = new WorkspaceHost({ state: 'chooser' })
  const storage = { isEncryptionAvailable: () => true,
    decryptString(value) { const text = value.toString(); return text === 'protected-authority' ? decryptAuthority() : text.replace(/^encrypted:/, '') },
    encryptString(value) { return Buffer.from('encrypted:' + value) } }
  const runtime = registerBarLocalIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    app: { getPath: () => root, getAppPath: () => process.cwd(), once() {}, on() {} }, safeStorage: storage,
    buildProductId: 'hospitality-pos', workspaceHost: host, onWorkspaceSelected: async (item) => selections.push(item) })
  t.after(() => { runtime.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, child, runtime, host, handlers, selections }
}

test('completed saved Bar is validated after selection and routes to local login in the same host', async (t) => {
  let attempts = 0
  const f = makeFixture(t, () => { if (++attempts <= 2) throw new Error('parent context unavailable'); return JSON.stringify(authority) })
  const before = await f.handlers.get('barLocal:getChooserEntry')({})
  assert.equal(before.status, 'recovery')
  assert.equal(before.completion_status, 'complete')
  const selected = await f.handlers.get('barLocal:selectLocalBarWorkspace')({})
  const status = await f.handlers.get('barLocal:getStatus')({})
  assert.equal(selected.workspace, 'local_bar')
  assert.equal(status.active_workspace, 'local_bar')
  assert.equal(status.authority_mode, 'bar_local')
  assert.equal(status.configured, true)
  assert.equal(status.workspace_choice_required, false)
  assert.equal(f.selections.length, 1)
  assert.equal(f.selections[0].generation, 2)
  assert.equal(f.host.generation, 2)
  assert.equal(readFileSync(join(f.child, 'device-credential.bin'), 'utf8'), 'protected-device-credential')
  assert.equal(f.runtime.session, null)
})

test('genuinely unreadable child fails closed on the original chooser without changing saved files', async (t) => {
  const f = makeFixture(t, () => { throw new Error('cannot decrypt') })
  const before = readFileSync(join(f.child, 'authority.bin'))
  await assert.rejects(f.handlers.get('barLocal:selectLocalBarWorkspace')({}), /authority profile is invalid|secure storage/i)
  const status = await f.handlers.get('barLocal:getStatus')({})
  assert.equal(status.active_workspace, 'chooser')
  assert.equal(status.workspace_choice_required, true)
  assert.equal(status.configured, false)
  assert.deepEqual(readFileSync(join(f.child, 'authority.bin')), before)
  assert.equal(readFileSync(join(f.child, 'device-credential.bin'), 'utf8'), 'protected-device-credential')
  assert.ok(f.selections.every((item) => item.target !== 'local_bar'))
})


test('same-window Bar opening uses profile-specific safeStorage rather than the chooser key', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bar-owned-profile-context-'))
  const localRoot = join(root, 'local-bar-workspace')
  const child = join(localRoot, 'bar-local')
  mkdirSync(child, { recursive: true })
  const storage = (key) => ({ isEncryptionAvailable: () => true, encryptString: (value) => Buffer.from(key + ':' + value),
    decryptString(value) { const text = value.toString(); if (!text.startsWith(key + ':')) throw new Error('Wrong profile encryption context'); return text.slice(key.length + 1) } })
  const parentStorage = storage('parent'), localStorage = storage('local')
  const protectedConfig = localStorage.encryptString(JSON.stringify(authority))
  writeFileSync(join(child, 'authority.bin'), protectedConfig)
  writeFileSync(join(child, 'device-credential.bin'), 'original-protected-device-credential')
  writeLocalBarChooserSummary({ barRoot: child, label: 'Saved Bar', completion: 'complete' })
  const handlers = new Map()
  const host = new WorkspaceHost({ state: 'chooser' })
  const runtime = registerBarLocalIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    app: { getPath: () => root, getAppPath: () => process.cwd(), once() {}, on() {} }, safeStorage: parentStorage,
    storageForPath: (path) => path === root ? parentStorage : localStorage, buildProductId: 'hospitality-pos', workspaceHost: host })
  t.after(() => { runtime.close(); rmSync(root, { recursive: true, force: true }) })
  assert.equal((await handlers.get('barLocal:getChooserEntry')({})).status, 'recovery')
  await handlers.get('barLocal:selectLocalBarWorkspace')({})
  const status = await handlers.get('barLocal:getStatus')({})
  assert.equal(status.configured, true)
  assert.equal(status.authority_mode, 'bar_local')
  assert.equal(status.workspace_choice_required, false)
  assert.equal(runtime.safeStorage, localStorage)
  assert.equal(readFileSync(join(child, 'device-credential.bin'), 'utf8'), 'original-protected-device-credential')
  assert.throws(() => parentStorage.decryptString(readFileSync(join(child, 'authority.bin'))), /Wrong profile/)
  await handlers.get('barLocal:showWorkspaceChooser')({})
  assert.equal(runtime.safeStorage, parentStorage)
  assert.equal((await handlers.get('barLocal:getStatus')({})).active_workspace, 'chooser')
})
