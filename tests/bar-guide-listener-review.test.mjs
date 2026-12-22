import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { reviewedTillListenerMappings } from './helpers/reviewed-till-listeners.mjs'

const source = readFileSync('src/renderer/src/components/hospitality-pos/HposTerminal.jsx', 'utf8')

test('historical Till census follows reviewed handlers across unrelated line moves', () => {
  const mappings = reviewedTillListenerMappings(source)
  assert.equal(mappings.length, 6)
  for (const { currentLine } of mappings) assert.match(source.split(/\r?\n/)[currentLine - 1], /addEventListener/)
  assert.deepEqual(reviewedTillListenerMappings('\n' + source), mappings.map(x => ({ ...x, currentLine: x.currentLine + 1 })))
})

test('historical Till census refuses changed handler behavior or a new global listener', () => {
  const old = 'if (document.visibilityState === "visible") refreshOpenTabs();'
  assert.ok(source.includes(old))
  assert.throws(() => reviewedTillListenerMappings(source.replace(old, 'refreshOpenTabs();')), /effect changed/)
  assert.throws(() => reviewedTillListenerMappings(source + '\nwindow.addEventListener("resize", extra);\n'), /inventory changed/)
})
