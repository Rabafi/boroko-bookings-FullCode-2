import test from 'node:test'
import assert from 'node:assert/strict'
import { createCcReadFence } from '../src/renderer/src/components/command-central/readFence.js'
import { readSupportEvidence } from '../src/renderer/src/components/command-central/supportEvidenceRead.js'

const snapshot = businessId => ({ businessId, revision: 1, observedAt: '2026-12-22T10:00:00Z' })
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('local evidence distinguishes missing, failed, malformed and wrong-company results', async () => {
  const fence = createCcReadFence()
  fence.setScope('a')
  assert.equal((await readSupportEvidence(fence, async () => null, 'a')).status, 'empty')
  assert.equal((await readSupportEvidence(fence, undefined, 'a')).status, 'failed')
  assert.equal((await readSupportEvidence(fence, async () => { throw Error('denied') }, 'a')).status, 'failed')
  assert.equal((await readSupportEvidence(fence, async () => snapshot('b'), 'a')).status, 'failed')
  assert.equal((await readSupportEvidence(fence, async () => ({}), 'a')).status, 'failed')
  assert.deepEqual(await readSupportEvidence(fence, async () => snapshot('a'), 'a'), { status: 'ready', value: snapshot('a') })
})

test('retry, company switch and unmount invalidate earlier evidence', async () => {
  const fence = createCcReadFence()
  fence.setScope('a')
  const first = deferred()
  const old = readSupportEvidence(fence, () => first.promise, 'a')
  assert.equal((await readSupportEvidence(fence, async () => snapshot('a'), 'a')).status, 'ready')
  first.resolve(snapshot('a'))
  assert.equal((await old).status, 'superseded')
  const second = deferred()
  const switched = readSupportEvidence(fence, () => second.promise, 'a')
  fence.setScope('b')
  second.reject(Error('late denial'))
  assert.equal((await switched).status, 'superseded')
  const third = deferred()
  const unmounted = readSupportEvidence(fence, () => third.promise, 'b')
  fence.invalidate()
  third.resolve(snapshot('b'))
  assert.equal((await unmounted).status, 'superseded')
})
