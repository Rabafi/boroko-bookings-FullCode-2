import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../', import.meta.url))

test('actual Electron renderer blocks public-equivalent requests across workspace changes', { timeout: 60000 }, () => {
  const parent = realpathSync(tmpdir())
  const dir = mkdtempSync(join(parent, 'bar-renderer-network-'))
  try {
    const executable = require('electron')
    const result = spawnSync(executable, [join(root, 'tests/bar-local/fixtures/renderer-network-electron.cjs'),
      join(root, 'src/main/barRendererNetworkGuard.js'), dir], { encoding: 'utf8', timeout: 45000, windowsHide: true })
    assert.equal(result.error, undefined, String(result.error || ''))
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const line = result.stdout.split(/\r?\n/).find(value => value.startsWith('{"electron"'))
    assert.ok(line, result.stdout)
    assert.deepEqual(JSON.parse(line), { electron: JSON.parse(line).electron, localRequests: 0, authorizedCloudFixtureRequests: 1, switchBackRequests: 0 })
  } finally {
    const actual = realpathSync(dir)
    assert.ok(actual.startsWith(resolve(parent) + sep) && actual.slice(parent.length + 1).startsWith('bar-renderer-network-'))
    rmSync(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
