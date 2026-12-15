import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

test('CC08 snapshot producer is wired end-to-end (Modern + Legacy) behind settings.manage', () => {
  // Modern client -> service producer routes (loopback-only POST, settings.manage).
  const modernClient = read('src/main/bar-local/client.js')
  assert.match(modernClient, /adminCreateSupportSnapshot\(\) \{\s*return this\.#adminRequest\('POST', '\/v1\/admin\/support-snapshot', \{\}, false\)/)
  assert.match(modernClient, /adminGetSupportSnapshot\(\) \{\s*return this\.#adminRequest\('GET', '\/v1\/admin\/support-snapshot'\)/)

  // Modern IPC + preload + types.
  const runtime = read('src/main/bar-local/electronRuntime.js')
  assert.match(runtime, /ipcMain\.handle\('barLocal:adminCreateSupportSnapshot'/)
  assert.match(runtime, /ipcMain\.handle\('barLocal:adminGetSupportSnapshot'/)
  assert.match(read('src/preload/index.js'), /adminCreateSupportSnapshot: \(\) => invoke\('barLocal:adminCreateSupportSnapshot'\)/)
  assert.match(read('src/preload/index.js'), /adminGetSupportSnapshot: \(\) => invoke\('barLocal:adminGetSupportSnapshot'\)/)
  assert.match(read('src/renderer/src/types/desktop-api.d.ts'), /adminCreateSupportSnapshot\(\): Promise<unknown>/)
  assert.match(read('src/renderer/src/types/desktop-api.d.ts'), /adminGetSupportSnapshot\(\): Promise<unknown>/)

  // Legacy parity: validated client, runtime delegate, fixed channels, preload, contract.
  const legacyClient = read('legacy-pos/src/main/bar-local/client.js')
  assert.match(legacyClient, /adminCreateSupportSnapshot\(\) \{[\s\S]*'\/v1\/admin\/support-snapshot'/)
  assert.match(legacyClient, /payload_hash/)
  assert.match(read('legacy-pos/src/main/bar-local/runtime.js'), /adminCreateSupportSnapshot\(\) \{ return this\.#requireClient\(\)\.adminCreateSupportSnapshot\(\)/)
  assert.match(read('legacy-pos/src/main/index.js'), /ipcMain\.handle\('pos:bar-local:admin-create-support-snapshot'/)
  assert.match(read('legacy-pos/src/main/index.js'), /ipcMain\.handle\('pos:bar-local:admin-get-support-snapshot'/)
  assert.match(read('legacy-pos/src/preload/index.js'), /adminCreateSupportSnapshot: \(\) => ipcRenderer\.invoke\('pos:bar-local:admin-create-support-snapshot'\)/)
  assert.match(read('legacy-pos/src/shared/legacyApiContract.d.ts'), /adminGetSupportSnapshot\(\): Promise<unknown>/)

  // Operator surface: System Health section gated on settings.manage, honest about
  // local-only storage until the hosted receiver deploys.
  const health = read('src/renderer/src/components/hospitality-pos/HposSystemHealth.jsx')
  assert.match(health, /aria-label="Local Bar support snapshot"/)
  assert.match(health, /adminCreateSupportSnapshot/)
  assert.match(health, /adminGetSupportSnapshot/)
  assert.match(health, /stored on this Bar; hosted submission activates when the Command Central receiver is deployed/)
  assert.match(health, /disabled=\{busy \|\| loading \|\| !canManageUpdates\}>Load latest snapshot/)
})
