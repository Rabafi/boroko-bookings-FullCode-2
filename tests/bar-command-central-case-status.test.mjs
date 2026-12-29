import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadCommandCentralSupportPage } from '../src/main/domains/commandCentralSupport.js'
import { projectRecentCaseStatuses } from '../src/renderer/src/components/command-central/supportCaseStatus.js'

const now = Date.parse('2026-12-29T12:00:00Z')
const lodge = '22222222-2222-4222-8222-222222222222'
const row = { id: '11111111-1111-4111-8111-111111111111', lodge_id: lodge, status: 'resolved',
  created_at: '2026-12-27T10:00:00Z', updated_at: '2026-12-29T11:30:00Z',
  title: 'private name', description: 'secret details', resolution: 'private resolution' }
const page = { as_of: '2026-12-29T11:00:00Z', has_more: true, total: 2, open_count: 1, high_count: 0,
  filtered_total: 2, status_counts: { resolved: 1, open: 1 }, rows: [row] }

test('actual scoped RPC adapter response projects only page status evidence', async () => {
  const calls = []
  const db = { rpc: async (name, args) => { calls.push({ name, args }); return { data: page } } }
  const response = await loadCommandCentralSupportPage(db, lodge, { limit: 25 })
  assert.equal(calls[0].name, 'command_central_support_page')
  assert.equal(calls[0].args.p_lodge_id, lodge)
  assert.equal(response.nextCursor.id, row.id)
  const review = projectRecentCaseStatuses(lodge, response, now)
  assert.deepEqual(review.rows, [{ status: 'resolved', updatedAt: '2026-12-29T11:30:00.000Z' }])
  for (const secret of [row.id, row.title, row.description, row.resolution]) assert.ok(!JSON.stringify(review).includes(secret))
})

test('foreign, duplicate, future and malformed evidence fails closed or remains unavailable', async () => {
  assert.equal(projectRecentCaseStatuses('other', page, now), null)
  assert.equal(projectRecentCaseStatuses(lodge, { ...page, rows: [row, row] }, now), null)
  assert.equal(projectRecentCaseStatuses(lodge, { ...page, as_of: '2026-12-30T00:00:00Z' }, now), null)
  assert.equal(projectRecentCaseStatuses(lodge, { ...page, rows: [{ ...row, updated_at: 'invalid' }] }, now).unavailable, 1)
  await assert.rejects(loadCommandCentralSupportPage({ rpc: async () => ({ data: { ...page, rows: [{ ...row, lodge_id: 'other' }] } }) }, lodge), /could not be verified/)
  await assert.rejects(loadCommandCentralSupportPage({ rpc: async () => ({ error: { message: 'Unauthorized' } }) }, lodge), /Unauthorized/)
})

test('desktop bridge retains master, support capability and local authority guards', () => {
  const source = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  const start = source.indexOf("ipcMain.handle('admin:getCommandCentralSupportPage'")
  const end = source.indexOf("ipcMain.handle('admin:applyCommandCentralSupportCase'", start)
  assert.ok(start >= 0 && end > start)
  const bridge = source.slice(start, end)
  const master = bridge.indexOf('requireMasterAdmin()')
  const capability = bridge.indexOf("requireCapability('command_central.support.manage')")
  const local = bridge.indexOf('workspaceHost.isLocalBarActive()')
  const read = bridge.indexOf('db.getCommandCentralSupportPage(')
  assert.ok(master >= 0 && capability > master && local > capability && read > local)
})
