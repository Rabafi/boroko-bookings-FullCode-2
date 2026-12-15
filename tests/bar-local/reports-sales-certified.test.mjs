import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeReportSaleRow,
  normalizeReportSaleRows,
  loadCertifiedLocalSalesReport,
  buildReportExportRows,
  validateReportExportRequest,
  escapeSpreadsheetCell,
  saveFrozenReportExport,
} from '../../src/shared/barLocalPagination.js'

const BUS = '11111111-1111-4111-8111-111111111111'
const OUT = '22222222-2222-4222-8222-222222222222'
const DEV = '33333333-3333-4333-8333-333333333333'
const ACTOR = '44444444-4444-4444-8444-444444444444'
const scope = { business_id: BUS, outlet_id: OUT, device_id: DEV, actor_staff_id: ACTOR, role: 'manager' }
const idFor = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const D1 = '2026-12-14'
const D0 = '2026-12-13'

// Production shape from migration 0253 query_sales_list: `id` (not sale_id),
// money fields preserved verbatim, tenders [{method, amount}].
function saleRow(overrides = {}) {
  return {
    id: idFor(203),
    receipt_number: 9201,
    receipt_series: 'A',
    business_date: D0,
    status: 'completed',
    subtotal: '26.32',
    discount: '0',
    tax: '3.68',
    tip: '0',
    total: '30.00',
    created_at: '2026-12-13T10:00:00.000Z',
    original_sale_id: null,
    actor_staff_id: ACTOR,
    tenders: [{ method: 'cash', amount: '30.00' }],
    ...overrides,
  }
}

// DESC tuple order (business_date, receipt_series, receipt_number, id):
// a return, a void, a same-date/series/number tie pair (higher id first,
// split tender + nonzero tip), a null-series row, then the prior-day
// repeated receipt number.
function fixtureRows() {
  return [
    saleRow({
      id: idFor(209), receipt_number: 9204, receipt_series: 'B', business_date: D1,
      subtotal: '-17.54', tax: '-2.46', tip: '0', total: '-20.00',
      original_sale_id: idFor(199), created_at: '2026-12-14T09:00:00.000Z',
      tenders: [{ method: 'cash', amount: '-20.00' }],
    }),
    saleRow({
      id: idFor(208), receipt_number: 9203, receipt_series: 'B', business_date: D1,
      status: 'voided', subtotal: '10.00', tax: '0', tip: '0', total: '10.00',
      created_at: '2026-12-14T09:05:00.000Z', tenders: [],
    }),
    saleRow({
      id: idFor(207), receipt_number: 9202, receipt_series: 'B', business_date: D1,
      subtotal: '87.72', discount: '2.00', tax: '12.28', tip: '5.00', total: '105.00',
      created_at: '2026-12-14T09:10:00.000Z',
      tenders: [{ method: 'cash', amount: '55.00' }, { method: 'card', amount: '50.00' }],
    }),
    saleRow({
      id: idFor(206), receipt_number: 9202, receipt_series: 'B', business_date: D1,
      subtotal: '43.86', tax: '6.14', tip: '0', total: '50.00',
      created_at: '2026-12-14T09:11:00.000Z', tenders: [{ method: 'card', amount: '50.00' }],
    }),
    saleRow({
      id: idFor(204), receipt_number: 9201, receipt_series: 'B', business_date: D1,
      subtotal: '35.09', tax: '4.91', tip: '0', total: '40.00',
      created_at: '2026-12-14T09:13:00.000Z', tenders: [{ method: 'cash', amount: '40.00' }],
    }),
    saleRow({
      id: idFor(205), receipt_number: 9199, receipt_series: null, business_date: D1,
      subtotal: '26.32', tax: '3.68', tip: '0', total: '30.00',
      created_at: '2026-12-14T09:12:00.000Z', tenders: [{ method: 'cash', amount: '30.00' }],
    }),
    saleRow({}),
  ]
}

const expectedOrder = [209, 208, 207, 206, 204, 205, 203].map(idFor)

function controlsData(overrides = {}) {
  return {
    gross_sales: '255.00', discounts: '2.00', tax: '19.64', tips: '5.00', returns: '20.00',
    net_recorded_sales: '235.00', completed_sale_count: 5, return_count: 1, void_count: 1,
    cancelled_count: 0, pending_count: 0, failed_manual_review_count: 0,
    tender_totals: { cash: '75.00', card: '100.00' }, average_completed_sale: '51.00',
    dataset_complete: true, tender_complete: true, item_complete: false,
    from: D0, to: D1, ...overrides,
  }
}

function envelope(data, { wm = 7, pageScope = scope, hasMore = false, next = null, unavailable = [], complete = true } = {}) {
  return {
    data, complete, scope: { ...pageScope }, snapshot_watermark: wm,
    pagination: { has_more: hasMore, next_cursor: next }, unavailable,
    as_of: '2026-12-14T10:00:00.000Z',
  }
}

// Stateful fake local authority. `state.wm` / `state.controlsWm` /
// `state.controlsScope` can be mutated between calls to simulate a
// concurrent commit landing between the list and controls reads.
function makeServer(rows = fixtureRows()) {
  const state = { wm: 7, controlsWm: 7, controlsScope: scope, controls: controlsData(), calls: [], listCalls: 0, controlsCalls: 0, onList: null }
  const query = async (name, filters = {}) => {
    state.calls.push(name)
    if (name === 'sales.list') {
      state.listCalls += 1
      const offset = filters.cursor ? Number(filters.cursor) : 0
      const limit = Number(filters.limit) || 200
      const slice = rows.slice(offset, offset + limit)
      const hasMore = offset + limit < rows.length
      const result = envelope(slice, { wm: state.wm, hasMore, next: hasMore ? String(offset + limit) : null })
      state.onList?.(state.listCalls, result)
      return result
    }
    if (name === 'reports.sales_controls') {
      state.controlsCalls += 1
      return envelope(state.controls, { wm: state.controlsWm, pageScope: state.controlsScope })
    }
    throw new Error(`unexpected query ${name}`)
  }
  return { query, state }
}

test('0253 id rows are accepted exactly: tip/tax/discount/tender split and original linkage preserved', () => {
  const row = normalizeReportSaleRow(fixtureRows()[2])
  assert.equal(row.id, idFor(207))
  assert.equal(row.sale_id, idFor(207))
  assert.equal(row.tip_total, '5.00')
  assert.equal(row.tax_total, '12.28')
  assert.equal(row.discount_total, '2.00')
  assert.equal(row.payment_method, 'split')
  assert.deepEqual(row.payment_breakdown, [{ method: 'cash', amount: '55.00' }, { method: 'card', amount: '50.00' }])
  const returned = normalizeReportSaleRow(fixtureRows()[0])
  assert.equal(returned.original_sale_id, idFor(199))
  assert.equal(returned.total, '-20.00')
  const voided = normalizeReportSaleRow(fixtureRows()[1])
  assert.equal(voided.status, 'voided')
  assert.equal(voided.payment_method, '')
})

test('legacy sale_id alias is accepted; agreeing aliases are accepted; conflicting aliases are refused', () => {
  const aliasOnly = saleRow()
  delete aliasOnly.id
  aliasOnly.sale_id = idFor(203)
  assert.equal(normalizeReportSaleRow(aliasOnly).id, idFor(203))

  const bothSame = saleRow({ sale_id: idFor(203) })
  assert.equal(normalizeReportSaleRow(bothSame).id, idFor(203))

  const conflict = saleRow({ sale_id: idFor(999) })
  assert.throws(() => normalizeReportSaleRow(conflict), /conflicting|invalid/i)
  assert.throws(() => normalizeReportSaleRows([saleRow(), conflict]), /conflicting|invalid/i)
})

test('malformed rows are refused: missing identity, bad uuid, bad money, bad tender, bad date', () => {
  assert.throws(() => normalizeReportSaleRow(saleRow({ id: undefined })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ id: 'not-a-uuid' })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ total: null })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ tip: 'abc' })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ business_date: '14/12/2026' })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ tenders: [{ method: 'cash', amount: 'x' }] })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(saleRow({ original_sale_id: 'nope' })), /invalid/i)
  assert.throws(() => normalizeReportSaleRow(null), /invalid/i)
  assert.throws(() => normalizeReportSaleRows([saleRow(), saleRow()]), /duplicat/i)
})

test('certified read pages 3+ times in exact tuple order with no duplicates and binds controls', async () => {
  const { query, state } = makeServer()
  const model = await loadCertifiedLocalSalesReport(query, { from: D0, to: D1 }, { pageLimit: 3 })
  assert.deepEqual(model.rows.map((r) => r.id), expectedOrder)
  assert.equal(new Set(model.rows.map((r) => r.id)).size, 7)
  assert.equal(model.snapshot_watermark, 7)
  assert.deepEqual(model.scope, scope)
  assert.equal(model.from, D0)
  assert.equal(model.to, D1)
  assert.equal(model.controls.dataset_complete, true)
  assert.equal(model.selection.count, 7)
  assert.deepEqual([...model.selection.ids], expectedOrder)
  assert.ok(Object.isFrozen(model))
  assert.ok(Object.isFrozen(model.rows))
  assert.equal(state.listCalls, 3)
  assert.equal(state.controlsCalls, 1)
})

test('concurrent commit between list and controls retries the whole read once, then certifies', async () => {
  const { query, state } = makeServer()
  // First controls read sees a newer watermark (a commit landed after the
  // list). The loader must restart BOTH reads; the second attempt's list
  // and controls agree at watermark 8.
  state.controlsWm = 8
  const baseQuery = query
  let advanced = false
  const wrapped = async (name, filters) => {
    const result = await baseQuery(name, filters)
    if (name === 'reports.sales_controls' && !advanced) {
      advanced = true
      state.wm = 8
    }
    return result
  }
  const model = await loadCertifiedLocalSalesReport(wrapped, { from: D0, to: D1 }, { pageLimit: 3 })
  assert.equal(model.snapshot_watermark, 8)
  assert.equal(state.controlsCalls, 2)
  assert.equal(state.listCalls, 6)
})

test('persistent watermark mismatch withholds certification and export model (stale)', async () => {
  const { query, state } = makeServer()
  state.controlsWm = 99
  await assert.rejects(
    loadCertifiedLocalSalesReport(query, { from: D0, to: D1 }, { pageLimit: 3 }),
    /changed|stale/i,
  )
  assert.equal(state.controlsCalls, 2, 'whole read retried exactly once')
})

test('controls scope mismatch is not certified; page scope change mid-read is refused', async () => {
  const a = makeServer()
  a.state.controlsScope = { ...scope, outlet_id: '99999999-9999-4999-8999-999999999999' }
  await assert.rejects(
    loadCertifiedLocalSalesReport(a.query, { from: D0, to: D1 }, { pageLimit: 3 }),
    /changed|stale|scope|operator|business/i,
  )
  assert.equal(a.state.controlsCalls, 2)

  const b = makeServer()
  b.state.onList = (call, result) => {
    if (call === 2) result.scope = { ...result.scope, outlet_id: '99999999-9999-4999-8999-999999999999' }
  }
  await assert.rejects(
    loadCertifiedLocalSalesReport(b.query, { from: D0, to: D1 }, { pageLimit: 3 }),
    /business|operator|scope/i,
  )
  assert.equal(b.state.controlsCalls, 0, 'controls must not be trusted after a mid-read scope change')
})

test('non-empty unavailable, looping cursor, and stale generation are all refused', async () => {
  const a = makeServer()
  a.state.controls = controlsData()
  const origA = a.query
  const withUnavailable = async (name, filters) => {
    const r = await origA(name, filters)
    if (name === 'reports.sales_controls') r.unavailable = ['sales.tenders']
    return r
  }
  await assert.rejects(loadCertifiedLocalSalesReport(withUnavailable, { from: D0, to: D1 }, { pageLimit: 3 }), /unavailable|incomplete|verified/i)

  const looping = async (name) => {
    if (name === 'sales.list') return envelope([saleRow()], { hasMore: true, next: 'same-cursor' })
    return envelope(controlsData(), {})
  }
  await assert.rejects(loadCertifiedLocalSalesReport(looping, { from: D0, to: D1 }, { pageLimit: 3 }), /finish|loading|duplicate/i)

  const b = makeServer()
  let current = true
  b.state.onList = (call) => { if (call === 1) current = false }
  await assert.rejects(
    loadCertifiedLocalSalesReport(b.query, { from: D0, to: D1 }, { pageLimit: 3, isCurrent: () => current }),
    /superseded|stale|changed/i,
  )
})

test('controls counts that disagree with the normalized rows are withheld after one retry', async () => {
  const { query, state } = makeServer()
  state.controls = controlsData({ completed_sale_count: 4 })
  await assert.rejects(
    loadCertifiedLocalSalesReport(query, { from: D0, to: D1 }, { pageLimit: 3 }),
    /changed|stale|mismatch/i,
  )
  assert.equal(state.controlsCalls, 2)
})

test('export rows are exactly the frozen display rows (same ids, same order, same money)', async () => {
  const { query } = makeServer()
  const model = await loadCertifiedLocalSalesReport(query, { from: D0, to: D1 }, { pageLimit: 3 })
  const rows = buildReportExportRows(model)
  assert.deepEqual(rows.map((r) => r.ReceiptId), model.rows.map((r) => r.id))
  assert.deepEqual(rows.map((r) => r.ReceiptId), expectedOrder)
  const split = rows.find((r) => r.ReceiptId === idFor(207))
  assert.equal(split.Payment, 'split')
  assert.equal(split.Tip, 5)
  assert.equal(split.Total, 105)
  const returned = rows.find((r) => r.ReceiptId === idFor(209))
  assert.equal(returned.Total, -20)
  assert.equal(returned.Status, 'completed')
  assert.equal(rows.find((r) => r.ReceiptId === idFor(208)).Status, 'voided')
})

test('spreadsheet formula-leading cells are escaped by the shared writer helper', () => {
  assert.equal(escapeSpreadsheetCell('=2+5'), "'=2+5")
  assert.equal(escapeSpreadsheetCell('+cmd'), "'+cmd")
  assert.equal(escapeSpreadsheetCell('@SUM(A1)'), "'@SUM(A1)")
  assert.equal(escapeSpreadsheetCell('cash'), 'cash')
  assert.equal(escapeSpreadsheetCell(-20), -20)
  assert.equal(escapeSpreadsheetCell(null), null)
})

test('trusted export validation: capabilities, scope, selection+count, subset labelling', async () => {
  const { query } = makeServer()
  const model = await loadCertifiedLocalSalesReport(query, { from: D0, to: D1 }, { pageLimit: 3 })
  const boundary = { capabilities: ['pos.reports', 'export.manage'], scope }
  const request = {
    format: 'excel', from: D0, to: D1, scope: { ...scope }, snapshot_watermark: 7,
    selection: { kind: 'full', count: 7, ids: [...model.selection.ids], certified_count: 7 },
  }
  assert.deepEqual(
    (({ subset, certified }) => ({ subset, certified }))(validateReportExportRequest(request, boundary)),
    { subset: false, certified: true },
  )
  assert.throws(
    () => validateReportExportRequest(request, { ...boundary, capabilities: ['pos.reports'] }),
    /export/,
  )
  assert.throws(
    () => validateReportExportRequest(request, { ...boundary, capabilities: ['export.manage'] }),
    /report/,
  )
  assert.throws(
    () => validateReportExportRequest({ ...request, scope: { ...scope, outlet_id: OUT.replace('2', '9') } }, boundary),
    /scope|outlet/i,
  )
  assert.throws(
    () => validateReportExportRequest({ ...request, selection: { ...request.selection, count: 6 } }, boundary),
    /count|selection/i,
  )
  assert.throws(
    () => validateReportExportRequest({ ...request, selection: { ...request.selection, ids: [...request.selection.ids, idFor(207)] } }, boundary),
    /duplicat|count|selection/i,
  )
  const subset = validateReportExportRequest({
    ...request,
    selection: { kind: 'subset', count: 2, ids: [idFor(207), idFor(205)], certified_count: 7 },
  }, boundary)
  assert.equal(subset.subset, true)
  assert.equal(subset.certified, false)
  assert.match(subset.label, /subset/i)
})

test('cancelled file picker writes nothing; scope change during picker writes nothing', async () => {
  let writes = 0
  const cancelled = await saveFrozenReportExport({
    pickSaveDialog: async () => ({ canceled: true }),
    writeExport: async () => { writes += 1 },
    revalidate: async () => true,
  })
  assert.deepEqual(cancelled, { success: false, canceled: true, written: false })
  assert.equal(writes, 0)

  const staleDuringPick = await saveFrozenReportExport({
    pickSaveDialog: async () => ({ canceled: false, filePath: 'x.xlsx' }),
    writeExport: async () => { writes += 1 },
    revalidate: async () => false,
  })
  assert.equal(staleDuringPick.success, false)
  assert.equal(writes, 0)

  const ok = await saveFrozenReportExport({
    pickSaveDialog: async () => ({ canceled: false, filePath: 'x.xlsx' }),
    writeExport: async (p) => { writes += 1; assert.equal(p, 'x.xlsx') },
    revalidate: async () => true,
  })
  assert.equal(ok.success, true)
  assert.equal(writes, 1)
})

test('renderer and Main wiring use the one certified model and the trusted export boundary', () => {
  const reports = readFileSync(new URL('../../src/renderer/src/components/hospitality-pos/HposReports.jsx', import.meta.url), 'utf8')
  assert.match(reports, /loadCertifiedLocalSalesReport/)
  assert.match(reports, /buildReportExportRows/)
  assert.match(reports, /writeSalesReportExport/)
  assert.doesNotMatch(reports, /!row\.sale_id/)
  const main = readFileSync(new URL('../../src/main/index.js', import.meta.url), 'utf8')
  assert.match(main, /data:writeSalesReportExport/)
  assert.match(main, /validateReportExportRequest/)
  assert.match(main, /saveFrozenReportExport/)
  assert.match(main, /escapeSpreadsheetCell/)
  const preload = readFileSync(new URL('../../src/preload/index.js', import.meta.url), 'utf8')
  assert.match(preload, /writeSalesReportExport/)
})
