// NEXT-01: the lexical binding gate stays green over the whole Bar corpus.
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkSource, collectFiles, DEFAULT_ROOTS, findUndefinedNames } from '../scripts/check-bindings.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('binding checker flags a deliberate missing hook and duplicate JSX prop', () => {
  const missing = checkSource('export default function X(){ const y = useMissingThing(); return y }', 'fixture.jsx')
  assert.equal(missing.filter((f) => f.kind === 'undefined' && f.name === 'useMissingThing').length, 1)
  const dup = checkSource('export default function X(){ return <div id="a" id="b" /> }', 'fixture.jsx')
  assert.equal(dup.filter((f) => f.kind === 'duplicate-prop').length, 1)
  const clean = checkSource('import { useState } from "react"\nexport default function X(){ const [v] = useState(1); return v }', 'fixture.jsx')
  assert.deepEqual(clean, [])
  const platform = checkSource('export function channel(){ return new MessageChannel() }', 'fixture.js')
  assert.deepEqual(platform, [], 'MessageChannel is a browser platform global')
})

test('Bar corpus has zero undefined-name or duplicate-prop findings', () => {
  const files = collectFiles(DEFAULT_ROOTS.map((dir) => path.join(root, dir)))
  assert.ok(files.length >= 700, `expected the full Bar corpus, got ${files.length} files`)
  const findings = findUndefinedNames(files)
  assert.deepEqual(
    findings.map((f) => `${path.relative(root, f.file)}:${f.line} ${f.name} (${f.kind})`),
    []
  )
})
