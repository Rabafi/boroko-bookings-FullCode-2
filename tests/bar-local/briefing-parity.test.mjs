// Run explicitly after building bar-local-service. This checks the local
// report-to-phone contract, using synthetic report responses only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { loadDailySalesBriefing } from '../../src/shared/dailySalesBriefing.js'
import { projectPublishedBriefing } from '../../services/bar-local/dist/ownerBriefingProjection.js'
import { parsePublishedBriefing, selectPublishedBriefing } from '../../manager-pwa/src/lib/publishedBriefing.js'

const fixture = JSON.parse(await readFile(new URL('../fixtures/bar-briefing-parity.json', import.meta.url), 'utf8'))
const id = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`
const authorityId = id(1), businessId = id(2), outletId = id(3), staffId = id(4), deviceId = id(5)
const scope = { business_id: businessId, outlet_id: outletId, actor_staff_id: staffId, device_id: deviceId, role: 'owner' }
const projectionScope = { authorityId, businessId, outletId, epoch: 1, date: fixture.businessDate }
const fields = model => ({ ...model.amounts, count: model.count, average_cents: model.averageCents })

test('synthetic closed-day report, emitted summary and phone parser agree field by field', async t => {
  let previous
  for (const item of fixture.cases) {
    const query = async (name, filters = {}) => {
      let data
      if (name === 'bootstrap') data = { business: { id: businessId, currency: 'BWP', timezone: 'Africa/Gaborone' },
        settings: { timezone: { value: 'Africa/Gaborone', version: 2 }, currency: { value: 'BWP', version: 2 } } }
      else if (!filters.from) data = { dataset_complete: true, to: '2026-12-22' }
      else data = { dataset_complete: true, from: filters.from, to: filters.to, ...item.report }
      return { data, scope, snapshot_watermark: item.watermark, complete: true, unavailable: [],
        pagination: { has_more: false }, as_of: '2026-12-22T08:00:00Z' }
    }
    const model = await loadDailySalesBriefing(query, { businessId, outletId, actorStaffId: staffId })
    assert.equal(model.businessDate, fixture.businessDate)
    const projected = projectPublishedBriefing({ version: 1, calculation_version: 1, revision: item.revision,
      business_date: model.businessDate, authority_id: authorityId, authority_epoch: 1,
      business_id: businessId, outlet_id: outletId, source_watermark: model.watermark,
      currency: model.currency, timezone: model.timezone, published_at: '2026-12-22T08:00:00Z',
      count: model.count, average_cents: model.averageCents, amounts: model.amounts,
      coverage: { closed_shift_windows: false, comparable_weekdays: 0, expense: false, profit: false }, comparison: null }, projectionScope)
    assert.ok(projected, item.name)
    const phone = parsePublishedBriefing({ ok: true, bar: { key_id: 'synthetic-bar', business_id: businessId, outlet_id: outletId },
      period: { from: fixture.businessDate, to: fixture.businessDate }, snapshot: projected, received_at: '2026-12-22T08:01:00Z' })
    assert.ok(phone, item.name)
    const emitted = { ...projected.amounts, count: projected.count, average_cents: projected.average_cents }
    const received = { ...phone.snapshot.amounts, count: phone.snapshot.count, average_cents: phone.snapshot.average_cents }
    const observed = { name: item.name, expected: item.expected, local: fields(model), emitted, phone: received }
    t.diagnostic(JSON.stringify(observed))
    assert.deepEqual(observed.local, item.expected, item.name)
    assert.deepEqual(emitted, item.expected, item.name)
    assert.deepEqual(received, item.expected, item.name)
    if (previous && item.revision > previous.snapshot.revision) {
      assert.equal(selectPublishedBriefing(previous, phone), phone)
      assert.equal(selectPublishedBriefing(phone, previous), phone)
    }
    previous = phone
  }
})
