import test from 'node:test'
import assert from 'node:assert/strict'
import {
  loadCertifiedLocalSalesReport,
  validateReportExportRequest,
} from '../../src/shared/barLocalPagination.js'

// NEXT-12 (B) gap coverage for the certified loader beyond
// reports-sales-certified.test.mjs: mid-pagination watermark change,
// incomplete-list refusal code, persisted change => uncertified, and
// per-field trusted-export scope mismatch (including operator switch).

const BUS = '11111111-1111-4111-8111-111111111111'
const OUT = '22222222-2222-4222-8222-222222222222'
const DEV = '33333333-3333-4333-8333-333333333333'
const ACTOR = '44444444-4444-4444-8444-444444444444'
const OTHER = '99999999-9999-4999-8999-999999999999'
const scope = { business_id: BUS, outlet_id: OUT, device_id: DEV, actor_staff_id: ACTOR, role: 'manager' }
const idFor = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const D1 = '2026-12-14'

function saleRow(n, receipt) {
  return {
    id: idFor(n), receipt_number: receipt, receipt_series: 'A', business_date: D1,
    status: 'completed', subtotal: '20.00', discount: '0', tax: '0', tip: '0', total: '20.00',
    created_at: '2026-12-14T09:00:00.000Z', original_sale_id: null, actor_staff_id: ACTOR,
    tenders: [{ method: 'cash', amount: '20.00' }],
  }
}
const rows = () => [saleRow(103, 103), saleRow(102, 102), saleRow(101, 101)]

function controlsData(overrides = {}) {
  return {
    net_recorded_sales: '60.00', completed_sale_count: 3, return_count: 0, void_count: 0,
    dataset_complete: true, tender_complete: true, from: D1, to: D1, ...overrides,
  }
}
function envelope(data, { wm = 7, hasMore = false, next = null, complete = true } = {}) {
  return {
    data, complete, scope: { ...scope }, snapshot_watermark: wm,
    pagination: { has_more: hasMore, next_cursor: next }, unavailable: [],
  }
}

function makeServer({ onList = null, controls = controlsData(), controlsWm = null, listComplete = true } = {}) {
  const state = { wm: 7, listCalls: 0, controlsCalls: 0 }
  const query = async (name, filters = {}) => {
    if (name === 'sales.list') {
      state.listCalls += 1
      if (!listComplete) return envelope([], { wm: state.wm, complete: false })
      const offset = filters.cursor ? Number(filters.cursor) : 0
      const limit = Number(filters.limit) || 200
      const slice = rows().slice(offset, offset + limit)
      const hasMore = offset + limit < rows().length
      const result = envelope(slice, { wm: state.wm, hasMore, next: hasMore ? String(offset + limit) : null })
      onList?.(state, result, state.listCalls)
      return result
    }
    if (name === 'reports.sales_controls') {
      state.controlsCalls += 1
      return envelope(controls, { wm: controlsWm ?? state.wm })
    }
    throw new Error(`unexpected query ${name}`)
  }
  return { query, state }
}

const rejection = async (promise) => {
  try { await promise } catch (error) { return error }
  assert.fail('expected the certified read to be refused')
}

test('watermark moving mid-pagination restarts the whole read once, then certifies at the new watermark', async () => {
  const { query, state } = makeServer({
    onList: (s, result, call) => { if (call === 1) s.wm = 8 },
  })
  const model = await loadCertifiedLocalSalesReport(query, { from: D1, to: D1 }, { pageLimit: 2 })
  assert.equal(model.snapshot_watermark, 8)
  assert.deepEqual(model.rows.map((r) => r.id), [idFor(103), idFor(102), idFor(101)])
  // Attempt 1: page 1 at wm7 + page 2 at wm8 (mismatch breaks the read).
  // Attempt 2: two clean pages at wm8, then one controls read.
  assert.equal(state.listCalls, 4)
  assert.equal(state.controlsCalls, 1)
})

test('watermark moving on both attempts withholds certification as not certified (no stale mix)', async () => {
  const { query, state } = makeServer({
    // Advance between page 1 and page 2 of every attempt (pageLimit 2):
    // calls 1 and 3 are first pages; the wm they stamp differs from page 2.
    onList: (s, result, call) => { if (call === 1 || call === 3) s.wm += 1 },
    controlsWm: 99,
  })
  const error = await rejection(loadCertifiedLocalSalesReport(query, { from: D1, to: D1 }, { pageLimit: 2 }))
  assert.equal(error.code, 'REPORTS_SNAPSHOT_STALE')
  assert.match(error.message, /not certified/)
  assert.equal(state.controlsCalls >= 0, true)
})

test('incomplete list envelope is refused as REPORTS_SALES_INCOMPLETE before any controls read', async () => {
  const { query, state } = makeServer({ listComplete: false })
  const error = await rejection(loadCertifiedLocalSalesReport(query, { from: D1, to: D1 }, { pageLimit: 2 }))
  assert.equal(error.code, 'REPORTS_SALES_INCOMPLETE')
  assert.equal(state.controlsCalls, 0, 'controls must not be read/trusted for an incomplete list')
})

test('controls that never confirm dataset_complete stay uncertified after the single retry', async () => {
  const { query, state } = makeServer({ controls: controlsData({ dataset_complete: false }) })
  const error = await rejection(loadCertifiedLocalSalesReport(query, { from: D1, to: D1 }, { pageLimit: 2 }))
  assert.equal(error.code, 'REPORTS_SNAPSHOT_STALE')
  assert.match(error.message, /not certified/)
  assert.equal(state.controlsCalls, 2, 'exactly one whole-read retry')
})

test('trusted export refuses a scope mismatch on every bound field, operator included', () => {
  const boundary = { capabilities: ['pos.reports', 'export.manage'], scope }
  const request = (scopeOverride) => ({
    format: 'excel', from: D1, to: D1, scope: { ...scope, ...scopeOverride }, snapshot_watermark: 7,
    selection: { kind: 'full', count: 3, ids: [idFor(103), idFor(102), idFor(101)], certified_count: 3 },
  })
  // The exact signed-in scope certifies.
  assert.equal(validateReportExportRequest(request({}), boundary).certified, true)
  for (const field of ['business_id', 'outlet_id', 'device_id', 'actor_staff_id', 'role']) {
    assert.throws(
      () => validateReportExportRequest(request({ [field]: OTHER }), boundary),
      (error) => error.code === 'REPORTS_EXPORT_SCOPE_MISMATCH',
      `${field} mismatch must refuse the trusted export`,
    )
  }
})
