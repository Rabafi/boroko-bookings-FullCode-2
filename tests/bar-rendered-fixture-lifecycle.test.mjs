import test from 'node:test'
import assert from 'node:assert/strict'
import { renderedFixtureLifecycle } from './bar-local/fixtures/rendered-fixture-lifecycle.mjs'

function fixture() {
  const controller = new AbortController()
  const hooks = []
  const events = []
  const t = { signal: controller.signal, after: hook => hooks.push(hook) }
  const server = {
    close(callback) { events.push('server close'); callback() },
    closeAllConnections() { events.push('connections close') }
  }
  return { controller, hooks, events, t, server }
}

test('browser closes before server and cleanup is idempotent', async () => {
  const f = fixture()
  const lifecycle = renderedFixtureLifecycle(f.t, f.server)
  await lifecycle.setBrowser({ async close() { f.events.push('browser close') } })
  f.controller.abort()
  await f.hooks[0]()
  await f.hooks[0]()
  assert.deepEqual(f.events, ['browser close', 'server close', 'connections close'])
})

test('a stuck browser close times out and still closes the server', async () => {
  const f = fixture()
  const lifecycle = renderedFixtureLifecycle(f.t, f.server, { closeTimeoutMs: 15 })
  await lifecycle.setBrowser({ close: () => new Promise(() => {}) })
  await assert.rejects(f.hooks[0](), /Browser close timed out/)
  assert.deepEqual(f.events, ['server close', 'connections close'])
})

test('a browser arriving after cancellation is closed immediately', async () => {
  const f = fixture()
  const lifecycle = renderedFixtureLifecycle(f.t, f.server)
  f.controller.abort()
  await assert.rejects(lifecycle.setBrowser({ async close() { f.events.push('late browser close') } }), /cancelled/)
  await f.hooks[0]()
  assert.deepEqual(f.events, ['server close', 'connections close', 'late browser close'])
})
