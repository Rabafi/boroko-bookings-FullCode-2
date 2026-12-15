import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const domain = readFileSync(new URL('../src/main/domains/pos.js', import.meta.url), 'utf8')
const main = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')

function loadDomain(name, dependencies, exported = true) {
  const start = domain.indexOf(exported ? 'export async function ' + name + '(' : 'function ' + name + '(')
  assert.notEqual(start, -1)
  const source = domain.slice(start, domain.indexOf('\n/**', start)).replace(/^export /, '')
  return new Function(...Object.keys(dependencies), source + '\nreturn ' + name)(...Object.values(dependencies))
}

test('floor refresh retains queued tables and pending edits and removes confirmed closed checks', async () => {
  const pending = { id: 'pending', outlet_id: 'B', status: 'running', items: ['local'], _pending_sync: true }
  const otherOutlet = { id: 'other', outlet_id: 'A', status: 'running' }
  let tabs = [pending, otherOutlet, { id: 'closed', outlet_id: 'B', status: 'running' }]
  let tables = []
  const queue = []
  const state = {
    isOnline: false, cacheDir: 'fixture', lodgeId: 'L',
    supabase: { rpc: async () => ({ data: { tables: [], tabs: [{ ...pending, items: ['remote'], _pending_sync: false }] } }) }
  }
  const tableCache = { state, readPosTables: () => tables, writePosTables: (rows) => { tables = rows } }
  const tabCache = { readPosTabs: () => tabs, writePosTabs: (rows) => { tabs = rows } }
  const save = loadDomain('savePosTable', {
    ...tableCache, ensureDir: () => {}, randomUUID: () => 'queued',
    queueOperation: (_type, table, _data, _unused, metadata) => queue.push({ table, ...metadata })
  })
  assert.equal((await save({ name: 'Deck', outlet_id: 'B' })).offline, true)
  const getPendingPosTablePredicate = loadDomain('getPendingPosTablePredicate', {
    readSyncQueue: () => queue, readFailedSyncQueue: () => []
  }, false)
  const readFloor = loadDomain('getPosTablesWithStatus', {
    ...tableCache, ...tabCache, getPendingPosTablePredicate,
    readPosRemoteCached: (_key, fetch) => fetch(), getPosTableStatuses: () => tables,
    isActiveTableTab: (row) => row.status === 'running'
  })
  state.isOnline = true
  await readFloor('B')
  assert.deepEqual(tables.map((row) => row.id), ['queued'])
  assert.deepEqual(tabs, [pending, otherOutlet])
  const fallback = loadDomain('getPosTabs', {
    ...tabCache, fetchRemotePosTabs: async () => [{ ...pending, items: ['remote'] }],
    applyPosTabFilters: (rows, filters) => rows.filter((row) => row.outlet_id === filters.outletId),
    markCachedPosTabsUncertified: (rows) => rows, isActivePosTab: (row) => row.status === 'running'
  })
  assert.deepEqual(await fallback({ status: 'active', outletId: 'B' }), [pending])
  assert.deepEqual(tabs, [pending, otherOutlet])
})

test('normal unscoped POS and kitchen requests are bounded to authenticated outlets', async () => {
  const handlers = new Map()
  const calls = []
  const db = {
    getUserPosOutletFilter: () => ['B', 'C'],
    getPosTablesWithStatus: async (outlet) => { calls.push(outlet); return [{ id: outlet }] },
    getPosTickets: async ({ outlet }) => { calls.push(outlet); return [{ id: outlet }] }
  }
  for (const name of ['pos:getTablesWithStatus', 'pos:getTickets']) {
    const start = main.indexOf("ipcMain.handle('" + name + "'")
    const source = main.slice(start, main.indexOf('\n  ipcMain.handle(', start))
    new Function('ipcMain', 'db', 'requireCapability', 'requireCommercialFeature', source)(
      { handle: (key, fn) => handlers.set(key, fn) }, db, async () => {}, async () => {}
    )
  }
  await assert.rejects(handlers.get('pos:getTickets')({}, { outlet: 'A' }), /Outlet access denied/)
  await assert.rejects(handlers.get('pos:getTablesWithStatus')({}, 'A'), /Outlet access denied/)
  assert.deepEqual(calls, [])
  assert.deepEqual(await handlers.get('pos:getTickets')({}, { station: 'all' }), [{ id: 'B' }, { id: 'C' }])
  assert.deepEqual(await handlers.get('pos:getTablesWithStatus')({}), [{ id: 'B' }, { id: 'C' }])
  assert.deepEqual(calls, ['B', 'C', 'B', 'C'])
})

test('a failed online ticket read with no scoped cached tickets is unavailable', async () => {
  const readTickets = loadDomain('getPosTickets', {
    state: { isOnline: true, lodgeId: 'L', supabase: {} },
    readPosRemoteCached: async () => { throw new Error('Unavailable') },
    readPosTickets: () => [{ id: 'other', outlet_id: 'A' }],
    console: { warn: () => {} }
  })
  await assert.rejects(readTickets({ outlet: 'B' }), /Prep tickets are unavailable/)
  assert.deepEqual(await readTickets({ outlet: 'A' }), [{ id: 'other', outlet_id: 'A' }])
})
