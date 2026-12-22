import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readPendingSupportIntent, savePendingSupportIntent } from '../src/renderer/src/components/command-central/supportPendingIntent.js'

const storageFixture = () => {
  const values = new Map()
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
}
const intent = { operationId: 'operation-1', fingerprint: 'reply-1',
  plan: { mode: 'message', kind: 'reply', status: 'open', body: 'Original', internal: false },
  draft: { notes: 'Original', status: 'open', internalNote: false } }

test('unknown replies retain the original identity and payload across reload and refuse replacement', () => {
  const storage = storageFixture()
  assert.equal(readPendingSupportIntent(storage, 'actor:lodge:ticket'), null)
  savePendingSupportIntent(storage, 'actor:lodge:ticket', intent)
  assert.deepEqual(readPendingSupportIntent(storage, 'actor:lodge:ticket'), intent)
  assert.deepEqual(savePendingSupportIntent(storage, 'actor:lodge:ticket', { ...intent, operationId: 'new-id' }), intent)
  assert.throws(() => savePendingSupportIntent(storage, 'actor:lodge:ticket', { ...intent, fingerprint: 'different' }), /unknown outcome/)
  assert.equal(readPendingSupportIntent(storage, 'other-actor:lodge:ticket'), null)
  storage.removeItem('actor:lodge:ticket')
  assert.equal(readPendingSupportIntent(storage, 'actor:lodge:ticket'), null)
})

test('storage failure or corrupt identity refuses sending', () => {
  const storage = storageFixture()
  storage.setItem('k', '{broken')
  assert.throws(() => readPendingSupportIntent(storage, 'k'))
  assert.throws(() => savePendingSupportIntent(storage, 'k', intent))
  assert.throws(() => savePendingSupportIntent({ ...storageFixture(), setItem() { throw new Error('unavailable') } }, 'k', intent), /unavailable/)
})

test('main refuses ID-less fallback when the reply contract is missing', () => {
  const source = readFileSync(new URL('../src/main/domains/admin.js', import.meta.url), 'utf8')
  const fn = source.slice(source.indexOf('export async function addSupportTicketMessage'), source.indexOf('async function transitionSupportTicketArchive'))
  assert.equal((fn.match(/\.rpc\('add_lodge_support_ticket_message'/g) || []).length, 1)
  assert.match(fn, /Safe support replies require the database support update/)
})

test('main sends exactly one ID-bound request on missing contract or ambiguous transport failure', async () => {
  const source = readFileSync(new URL('../src/main/domains/admin.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const fn = source.slice(source.indexOf('export async function addSupportTicketMessage'), source.indexOf('async function transitionSupportTicketArchive'))
  const normalized = fn.replace('export async function', 'async function')
  for (const failure of [{ message: 'PGRST202: p_operation_id not found' }, { message: 'network timeout' }]) {
    const calls = []
    const db = { rpc: async (name, args) => { calls.push({ name, args }); return { data: null, error: failure } } }
    const add = new Function('state', 'requireAdmin', 'getSupportAuthor', `${normalized}; return addSupportTicketMessage`)(
      { isOnline: true }, () => db, () => ({ sender_type: 'command_central' }))
    await assert.rejects(add('ticket', { lodge_id: 'lodge', body: 'reply', operation_id: 'operation-1' }))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].name, 'add_lodge_support_ticket_message')
    assert.equal(calls[0].args.p_operation_id, 'operation-1')
  }
})
