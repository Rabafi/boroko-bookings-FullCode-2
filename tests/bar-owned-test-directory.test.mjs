import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createOwnedTestDirectory, cleanupOwnedTestDirectory } from './helpers/owned-test-directory.mjs'

test('repeated owned scratch cleanup preserves originals and refuses links', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'bar-owned-scratch-test-'))
  const original = path.join(parent, 'original.txt')
  fs.writeFileSync(original, 'retained')
  try {
    for (let i = 0; i < 3; i++) {
      const dir = createOwnedTestDirectory(parent, 'bar-test-')
      fs.writeFileSync(path.join(dir, 'copy.png'), 'temporary')
      cleanupOwnedTestDirectory(dir)
      assert.equal(fs.existsSync(dir), false)
    }
    const dir = createOwnedTestDirectory(parent, 'bar-test-')
    const link = path.join(dir, 'link')
    fs.symlinkSync(parent, link, process.platform === 'win32' ? 'junction' : 'dir')
    assert.throws(() => cleanupOwnedTestDirectory(dir), /Linked/)
    fs.unlinkSync(link)
    cleanupOwnedTestDirectory(dir)
    assert.throws(() => cleanupOwnedTestDirectory(parent), /not created/)
    assert.equal(fs.readFileSync(original, 'utf8'), 'retained')
  } finally { fs.rmSync(parent, { recursive: true, force: true }) }
})
