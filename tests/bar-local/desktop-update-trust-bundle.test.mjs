import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readDesktopUpdateTrust } from '../../src/main/bar-local/desktopAppUpdate.js'

test('packaged desktop update trust accepts only an explicitly pinned public key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bar-update-trust-test-'))
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const publicFile = join(dir, 'public.pem')
    const privateFile = join(dir, 'private.pem')
    const output = join(dir, 'bundle')
    const pem = publicKey.export({ type: 'spki', format: 'pem' })
    writeFileSync(publicFile, pem)
    writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
    const clean = { ...process.env }
    for (const name of ['BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE', 'BAR_DESKTOP_UPDATE_KEY_ID', 'BAR_DESKTOP_UPDATE_PUBLIC_KEY_SHA256']) delete clean[name]
    const stage = (env, extra = []) => spawnSync(process.execPath, ['scripts/stage-bar-desktop-update-trust.mjs', '--output', output, ...extra], { env: { ...clean, ...env }, encoding: 'utf8' })
    assert.equal(stage({}).status, 0)
    const bundleFile = join(output, 'trust.json')
    assert.equal(readDesktopUpdateTrust({}, (file) => readFileSync(file, 'utf8'), bundleFile), null)
    assert.notEqual(stage({}, ['--require-trust']).status, 0)
    const env = { BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE: publicFile, BAR_DESKTOP_UPDATE_KEY_ID: 'release-1', BAR_DESKTOP_UPDATE_PUBLIC_KEY_SHA256: fingerprint }
    assert.notEqual(stage({ ...env, BAR_DESKTOP_UPDATE_PUBLIC_KEY_SHA256: '0'.repeat(64) }).status, 0)
    assert.notEqual(stage({ ...env, BAR_DESKTOP_UPDATE_PUBLIC_KEY_FILE: privateFile }).status, 0)
    assert.equal(stage(env, ['--require-trust']).status, 0)
    assert.deepEqual(readDesktopUpdateTrust({}, (file) => readFileSync(file, 'utf8'), bundleFile), { key_id: 'release-1', public_key_pem: pem })
    assert.equal(readDesktopUpdateTrust(env, () => '{"configured":false}', bundleFile), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
