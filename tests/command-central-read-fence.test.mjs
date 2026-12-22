import test from 'node:test'
import assert from 'node:assert/strict'
import { createCcReadFence } from '../src/renderer/src/components/command-central/readFence.js'

test('only the latest request in the current operator session may publish', () => {
  const fence = createCcReadFence()
  fence.setScope('operator-a:epoch-1')
  const first = fence.begin()
  const second = fence.begin()
  assert.equal(fence.isCurrent(first), false)
  assert.equal(fence.isCurrent(second), true)
  fence.setScope('operator-b:epoch-2')
  assert.equal(fence.isCurrent(second), false)
  const third = fence.begin()
  fence.setScope('operator-a:epoch-1')
  assert.equal(fence.isCurrent(second), false, 'returning to a scope cannot revive an old reply')
  assert.equal(fence.isCurrent(third), false)
  const fourth = fence.begin()
  fence.invalidate()
  assert.equal(fence.isCurrent(fourth), false, 'unmount invalidates outstanding reads')
})
