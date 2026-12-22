import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertGlobalBroadcastScope } from '../src/shared/commandCentralBroadcastScope.js'

test('only an explicitly global immediate banner is accepted', () => {
  const banner = { title: 'Notice', message: 'Synthetic notice', expires_at: null, productScope: 'all', audience: 'all_companies' }
  assert.deepEqual(assertGlobalBroadcastScope(banner), banner)
  for (const invalid of [null, {}, { ...banner, productScope: 'hospitality-pos' },
    { ...banner, audience: 'selected_companies' }, { ...banner, startIso: '2027-01-01T00:00:00Z' },
    { title: banner.title, message: banner.message }]) {
    assert.throws(() => assertGlobalBroadcastScope(invalid), /global|all products/)
  }
})

test('broadcast creation validates scope before accessing the hosted authority', () => {
  const source = readFileSync(new URL('../src/main/domains/admin.js', import.meta.url), 'utf8')
  const create = source.slice(source.indexOf('export async function createBroadcast('), source.indexOf('export async function updateBroadcast('))
  assert.ok(create.indexOf('assertGlobalBroadcastScope(input)') >= 0)
  assert.ok(create.indexOf('assertGlobalBroadcastScope(input)') < create.indexOf('requireAdmin().rpc('))
})

test('local Bar blocks hosted broadcast reads while retaining the protected draft route', () => {
  const source = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  const start = source.indexOf("ipcMain.handle('admin:getBroadcasts'")
  const handler = source.slice(start, source.indexOf('ipcMain.handle(', start + 1))
  assert.ok(start >= 0)
  assert.ok(handler.indexOf('workspaceHost.isLocalBarActive()') >= 0)
  assert.ok(handler.indexOf('workspaceHost.isLocalBarActive()') < handler.indexOf('db.getBroadcasts()'))
  const draftStart = source.indexOf("ipcMain.handle('admin:getBroadcastDrafts'")
  const draftHandler = source.slice(draftStart, source.indexOf('ipcMain.handle(', draftStart + 1))
  assert.ok(draftStart >= 0 && draftHandler.includes('broadcastDraftStore.read(scope)'))
  assert.doesNotMatch(draftHandler, /db\.getBroadcasts|workspaceHost\.isLocalBarActive/)
})
