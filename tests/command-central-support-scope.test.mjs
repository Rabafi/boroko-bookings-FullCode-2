import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('support inbox remounts for operator changes and fences asynchronous results', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/AdminCentral.jsx', import.meta.url), 'utf8')
  const support = source.slice(source.indexOf('function SupportTickets'), source.indexOf('// SECTION: Activity Log'))
  assert.match(support, /commandCentralOperatorScope\(user, authRuntimeStatus\)/)
  assert.match(support, /<ScopedSupportTickets key=\{scope\}/)
  assert.match(support, /return \(\) => \{ reads\.invalidate\(\); mutations\.invalidate\(\) \}/)
  assert.match(support, /const request = readFence\.current\.begin\(\)/)
  assert.equal((support.match(/if \(!readFence\.current\.isCurrent\(request\)\) return/g) || []).length, 2)
  assert.equal((support.match(/if \(!mutationFence\.current\.isCurrent\(request\)\) return/g) || []).length, 4)
  assert.match(support, /onClose=\{\(\) => \{ if \(!saving\) setDetail\(null\) \}\}/)
})
