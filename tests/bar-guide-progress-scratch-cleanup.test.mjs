import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const helper = new URL('./helpers/build-bar-guide-progress-scratch-v11.mjs', import.meta.url).href

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-scratch-lifecycle-'))
  const draft = path.join(base, 'draft')
  fs.mkdirSync(path.join(draft, 'screenshots', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(draft, 'screenshots', 'nested', 'image.png'), 'original')
  fs.mkdirSync(path.join(draft, 'scratch', 'verification-old'), { recursive: true })
  fs.writeFileSync(path.join(draft, 'scratch', 'verification-old', 'image.png'), 'old')
  fs.writeFileSync(path.join(draft, 'builder.py'), 'source')
  return { base, draft }
}

function child(draft, mode) {
  const code = `
    import fs from 'node:fs'; import path from 'node:path';
    import { createOwnedGuideScratch } from ${JSON.stringify(helper)};
    const draft = process.argv[1], mode = process.argv[2];
    const originalCopy = fs.copyFileSync;
    if (mode === 'mutation') fs.copyFileSync = (src, dest, flags) => {
      originalCopy(src, dest, flags);
      fs.utimesSync(dest, 1700000000, 1700000000);
    };
    const owned = createOwnedGuideScratch(draft);
    owned.copy(path.join(draft, 'builder.py'), path.join(owned.root, 'builder.py'));
    owned.copy(path.join(draft, 'screenshots'), path.join(owned.root, 'screenshots'), true);
    if (!fs.existsSync(path.join(owned.root, 'screenshots', 'nested', 'image.png'))) throw Error('missing during call');
    fs.writeFileSync(path.join(owned.root, 'report.json'), 'report');
    fs.writeFileSync(path.join(owned.root, 'manual.pdf'), 'pdf');
    fs.writeFileSync(path.join(owned.root, 'build.log'), 'log');
    if (mode === 'mutation') {
      const image = path.join(owned.root, 'screenshots', 'nested', 'image.png');
      fs.writeFileSync(image, 'tampered');
      fs.utimesSync(image, 1700000000, 1700000000);
    }
    if (mode === 'junction') {
      fs.renameSync(path.join(owned.root, 'screenshots'), path.join(owned.root, 'displaced'));
      fs.symlinkSync(path.join(draft, 'screenshots'), path.join(owned.root, 'screenshots'), 'junction');
    }
    console.log(owned.root);
    if (mode === 'failure') throw Error('simulated build failure');
  `
  return spawnSync(process.execPath, ['--input-type=module', '-e', code, draft, mode], { encoding: 'utf8' })
}

test('each run retires only its own screenshot copies after success or failure', () => {
  const { base, draft } = fixture()
  try {
    const roots = []
    for (const mode of ['success', 'failure', 'success']) {
      const result = child(draft, mode)
      assert.equal(result.status === 0, mode === 'success', result.stderr)
      const root = result.stdout.trim()
      roots.push(root)
      assert.equal(fs.existsSync(path.join(root, 'screenshots')), false)
      for (const name of ['report.json', 'manual.pdf', 'build.log', 'builder.py']) {
        assert.equal(fs.existsSync(path.join(root, name)), true, name)
      }
    }
    assert.equal(new Set(roots).size, 3)
    assert.equal(fs.readFileSync(path.join(draft, 'screenshots', 'nested', 'image.png'), 'utf8'), 'original')
    assert.equal(fs.readFileSync(path.join(draft, 'scratch', 'verification-old', 'image.png'), 'utf8'), 'old')
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('cleanup rejects a replaced screenshot junction and leaves the target untouched', () => {
  const { base, draft } = fixture()
  try {
    const result = child(draft, 'junction')
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /Skipped scratch cleanup/)
    assert.equal(fs.readFileSync(path.join(draft, 'screenshots', 'nested', 'image.png'), 'utf8'), 'original')
    assert.equal(fs.existsSync(path.join(result.stdout.trim(), 'displaced', 'nested', 'image.png')), true)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('cleanup preserves a changed screenshot even with the original size and timestamp', () => {
  const { base, draft } = fixture()
  try {
    const result = child(draft, 'mutation')
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /Screenshot content digest changed/)
    const image = path.join(result.stdout.trim(), 'screenshots', 'nested', 'image.png')
    assert.equal(fs.readFileSync(image, 'utf8'), 'tampered')
    assert.equal(fs.readFileSync(path.join(draft, 'screenshots', 'nested', 'image.png'), 'utf8'), 'original')
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})
