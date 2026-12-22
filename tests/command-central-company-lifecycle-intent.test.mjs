import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readCompanyLifecycleIntent, saveCompanyLifecycleIntent, completeCompanyLifecycleIntent, listCompanyLifecycleIntents } from '../src/renderer/src/components/command-central/companyLifecycleIntent.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const intent = { operationId: id(3), operatorId: id(1), lodgeId: id(2), companyName: 'Same name', action: 'archive',
  reason: 'Reviewed company closure', product: 'hospitality-pos', loadedActiveSubscriptions: 2 }

test('hosted company lifecycle IPC blocks local Bar before invoking the hosted domain', () => {
  const source = readFileSync(new URL('../src/main/index.js', import.meta.url), 'utf8')
  const start = source.indexOf("ipcMain.handle('admin:applyCompanyLifecycle'")
  const end = source.indexOf('ipcMain.handle(', start + 1)
  assert.ok(start >= 0 && end > start)
  const handler = source.slice(start, end)
  const guard = handler.indexOf('if (workspaceHost.isLocalBarActive()) throw')
  const call = handler.indexOf('db.applyCompanyLifecycle(')
  assert.ok(guard >= 0 && call > guard)
})
function storage() {
  const values = new Map()
  return { get length() { return values.size }, key: i => [...values.keys()][i] ?? null,
    getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) }
}

test('uncertain company operation survives restart and cannot change or cross operators', () => {
  const s = storage()
  saveCompanyLifecycleIntent(s, intent)
  assert.deepEqual(readCompanyLifecycleIntent(s, id(1), id(2)), intent)
  assert.equal(readCompanyLifecycleIntent(s, id(9), id(2)), null)
  assert.deepEqual(listCompanyLifecycleIntents(s, id(1)), [intent])
  assert.deepEqual(listCompanyLifecycleIntents(s, id(9)), [])
  assert.throws(() => saveCompanyLifecycleIntent(s, { ...intent, reason: 'Different reason' }), /original retry/)
  assert.throws(() => saveCompanyLifecycleIntent(s, { ...intent, operationId: id(4) }), /original retry/)
  assert.throws(() => completeCompanyLifecycleIntent(s, intent, { success: false }), /unconfirmed/)
  assert.throws(() => completeCompanyLifecycleIntent(s, intent, { success: true, lodge_id: id(9), action: 'archive', deleted: true }), /unconfirmed/)
  assert.deepEqual(readCompanyLifecycleIntent(s, id(1), id(2)), intent)
  completeCompanyLifecycleIntent(s, intent, { success: true, lodge_id: id(2), action: 'archive', deleted: true })
  assert.equal(readCompanyLifecycleIntent(s, id(1), id(2)), null)
})

test('unavailable or malformed storage blocks submission and never clears another operation', () => {
  const s = storage()
  assert.throws(() => saveCompanyLifecycleIntent({ ...s, setItem() { throw Error('denied') } }, intent), /denied/)
  saveCompanyLifecycleIntent(s, intent)
  assert.throws(() => completeCompanyLifecycleIntent(s, { ...intent, operationId: id(4) },
    { success: true, lodge_id: id(2), action: 'archive', deleted: true }), /changed/)
  const key = s.key(0)
  s.setItem(key, JSON.stringify({ ...intent, operatorId: id(9) }))
  assert.throws(() => readCompanyLifecycleIntent(s, id(1), id(2)), /review/)
})
