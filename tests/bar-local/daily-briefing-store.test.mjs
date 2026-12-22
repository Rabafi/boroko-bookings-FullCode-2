import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDailyBriefingStore } from '../../src/main/bar-local/dailyBriefingStore.js'

test('encrypted briefing cache requires fresh authorization and invalidates on correction or day change', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bar-briefing-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  // The fixture exercises the protected-storage boundary without using OS keys.
  const storage = { isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from(s).map(b => b ^ 0x5a), decryptString: b => b.map(n => n ^ 0x5a).toString() }
  const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device', role: 'manager' }
  let watermark = 12, today = '2026-01-01', allowed = true, historicalReads = 0
  const query = async (name, filters = {}) => {
    if (!allowed) throw Error('Capability denied')
    let data
    if (name === 'bootstrap') data = { business: { id: 'business', currency: 'BWP', timezone: 'Africa/Gaborone' }, settings: { timezone: { value: 'Africa/Gaborone' } } }
    else if (!filters.from) data = { dataset_complete: true, to: today }
    else { historicalReads++; data = { dataset_complete: true, from: filters.from, to: filters.to,
      gross_sales: '30.00', returns: '5.00', net_recorded_sales: '25.00', tax: '2.00', tips: '1.00', completed_sale_count: 2 } }
    return { data, scope, snapshot_watermark: watermark, complete: true, unavailable: [], pagination: { has_more: false }, as_of: '2026-01-01T12:00:00Z' }
  }
  const create = () => createDailyBriefingStore({ query, userDataPath: directory, safeStorage: storage })
  assert.equal((await create()()).amounts.net_recorded_sales, 2500)
  assert.equal(historicalReads, 1)
  const files = readdirSync(join(directory, 'bar-daily-briefings'))
  assert.equal(files.length, 1)
  const file = join(directory, 'bar-daily-briefings', files[0])
  assert.equal(readFileSync(file).includes(Buffer.from('business')), false)
  await create()(); assert.equal(historicalReads, 1)
  allowed = false; await assert.rejects(create()(), /denied/); allowed = true
  watermark++; await create()(); assert.equal(historicalReads, 2)
  today = '2026-01-02'; await create()(); assert.equal(historicalReads, 3)
  writeFileSync(file, 'corrupt'); await create()(); assert.equal(historicalReads, 4)
})

test('weekday median is cached only under the verified scope, setup and watermark', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'bar-weekday-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const storage = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).map(b => b ^ 0x5a),
    decryptString: b => b.map(n => n ^ 0x5a).toString() }
  const scope = { business_id: 'business', outlet_id: 'outlet', actor_staff_id: 'staff', device_id: 'device', role: 'manager' }
  const today = new Date().toISOString().slice(0, 10)
  const date = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10)
  let watermark = 20, version = 2, historicalReads = 0
  const query = async (name, filters = {}) => {
    let data
    if (name === 'bootstrap') data = { business: { id: 'business', currency: 'BWP', timezone: 'UTC' },
      settings: { timezone: { value: 'UTC', version }, currency: { value: 'BWP', version: 2 } } }
    else if (!filters.from) data = { dataset_complete: true, to: today }
    else {
      historicalReads++
      const amount = filters.from === date ? '280.00' : '400.00'
      data = { dataset_complete: true, ...filters, gross_sales: amount, returns: '0',
        net_recorded_sales: amount, tax: '0', tips: '0', completed_sale_count: 1,
        comparison_coverage: { version: 1, closed: true, shift_count: 2, elapsed_microseconds: '28800000000',
          timezone: 'UTC', windows: [['28800000000', '57600000000']] } }
    }
    return { data, scope, snapshot_watermark: watermark, complete: true, unavailable: [],
      pagination: { has_more: false }, as_of: new Date().toISOString() }
  }
  const load = createDailyBriefingStore({ query, userDataPath: directory, safeStorage: storage })
  const first = await load()
  assert.equal(first.comparison.medianCents, 40000)
  assert.equal(first.comparison.deltaCents, -12000)
  assert.equal(first.comparison.percentBps, -3000)
  assert.equal(historicalReads, 5)
  assert.equal(readdirSync(join(directory, 'bar-daily-briefings')).length, 2)
  assert.deepEqual((await load()).comparison, first.comparison)
  assert.equal(historicalReads, 5)
  watermark++
  assert.equal((await load()).comparison.medianCents, 40000)
  assert.equal(historicalReads, 10)
  version = 3
  assert.equal((await load()).comparison, null)
  assert.equal(historicalReads, 11)
})
