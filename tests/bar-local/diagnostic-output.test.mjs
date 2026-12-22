import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { barDiagnosticOutput } from '../../scripts/bar-diagnostic-output.mjs'

test('diagnostic output stays in a new named dist directory', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bar-diagnostic-output-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'dist'))
  const name = 'hospitality-pos-diagnostic-20261222'
  assert.equal(barDiagnosticOutput(root, name), path.join(root, 'dist', name))
  for (const invalid of ['hospitality-pos', '../hospitality-pos', '/tmp/output', 'hospitality-pos-diagnostic-../x']) {
    assert.throws(() => barDiagnosticOutput(root, invalid))
  }
  mkdirSync(path.join(root, 'dist', name))
  assert.throws(() => barDiagnosticOutput(root, name), /already exists/)
})
