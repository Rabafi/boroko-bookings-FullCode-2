import test from 'node:test'
import assert from 'node:assert/strict'
import { loadBriefingGrossProfit } from '../../src/shared/dailyProfitBriefing.js'

const id = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const scope = { business_id:id(1), outlet_id:id(2), actor_staff_id:id(3), device_id:id(4), role:'manager' }
const dates = ['2026-12-21','2026-12-14','2026-12-07','2026-11-30','2026-11-23']
const briefing = { businessDate:dates[0], scope, watermark:10, closedCoverage:'verified', comparisonBasis:{},
  comparison:{ days:dates.slice(1).map(date=>({date})) } }
const envelope = data => ({ data, complete:true, unavailable:[], pagination:{has_more:false}, scope,
  snapshot_watermark:10, as_of:new Date().toISOString() })
async function query(name, filters) {
  if (name === 'accounting.accounts.list') return envelope([
    {account_code:'4000',type:'revenue'}, {account_code:'5000',type:'expense'},
    {account_code:'1200',type:'asset'}, {account_code:'1000',type:'asset'}])
  const index = dates.indexOf(filters.from), revenue = index === 0 ? '120.00' : '100.00', cost = index === 0 ? '70.00' : '60.00'
  if (name === 'reports.sales_controls') return envelope({ dataset_complete:true, from:filters.from, to:filters.to,
    net_recorded_sales:revenue, tax:'0', tips:'0', completed_sale_count:1, return_count:0, void_count:0 })
  assert.equal(name, 'accounting.journal_entries')
  return envelope([{ id:id(10+index), entry_date:filters.from, source_type:'sale', source_id:id(20+index), lines:[
    {account_code:'1000',debit:revenue,credit:'0',description:'Tender'},
    {account_code:'4000',debit:'0',credit:revenue,description:'Sales revenue'},
    {account_code:'5000',debit:cost,credit:'0',description:'Cost of goods sold'},
    {account_code:'1200',debit:'0',credit:cost,description:'Inventory relieved'} ] }])
}
test('posted POS gross profit bridge reconciles to cents across matching weekdays', async () => {
  const p = await loadBriefingGrossProfit(query, briefing)
  assert.equal(p.currentProfit, 5000)
  assert.equal(p.baselineProfit, 4000)
  assert.equal(p.revenueDelta, 2000)
  assert.equal(p.costDelta, 1000)
  assert.equal(p.profitDelta, p.revenueDelta - p.costDelta)
  assert.equal(p.days.length, 5)
})
test('missing cost, changed scope, stale pages and mismatched sales fail closed', async () => {
  for (const mutate of [
    r => ({...r, scope:{...scope,role:'other'}}),
    r => ({...r, snapshot_watermark:11}),
    r => ({...r, as_of:'2000-01-01T00:00:00Z'}),
    r => ({...r, data:[{...r.data[0], lines:r.data[0].lines.slice(0,2)}]}),
    r => ({...r, data:[]})
  ]) await assert.rejects(loadBriefingGrossProfit(async (name, filters) => {
    const r = await query(name, filters)
    return name === 'accounting.journal_entries' ? mutate(r) : r
  }, briefing))
  assert.equal(await loadBriefingGrossProfit(query, {...briefing, comparison:null}), null)
})
test('explicit POS postings and overlapping sale identities cannot imply cost coverage', async () => {
  for (const duplicate of [false, true]) {
    await assert.rejects(loadBriefingGrossProfit(async (name, filters) => {
      const r = await query(name, filters)
      if (name === 'accounting.journal_entries') {
        const explicit = {...r.data[0], id:id(99), source_type:'pos.sale',
          lines:[{account_code:'1000',debit:'120',credit:'0',description:'POS tender cash'},
            {account_code:'4000',debit:'0',credit:'120',description:'POS net sales'}]}
        r.data = duplicate ? [...r.data, explicit] : [explicit]
      }
      return r
    }, briefing), /Explicit POS posting has no verified cost coverage/)
  }
})

test('product changes require per-journal posted evidence and reconcile to the totals', async () => {
  const withProducts = async (name, filters) => {
    const r = await query(name, filters)
    if (name === 'accounting.journal_entries') {
      assert.equal(filters.product_profit_evidence, true)
      const current = filters.from === dates[0]
      r.data[0].product_profit_evidence = {
        basis: 'posted_direct_sale_lot_cost_v1',
        rows: [
          { product_id: id(50), name: 'Product A', revenue: current ? '80.00' : '50.00', cost: '40.00' },
          { product_id: id(51), name: 'Product B', revenue: current ? '40.00' : '50.00', cost: current ? '30.00' : '20.00' }
        ]
      }
    }
    return r
  }
  const p = await loadBriefingGrossProfit(withProducts, briefing)
  assert.equal(p.productBreakdown.length, 2)
  assert.equal(p.productBreakdown.reduce((sum, row) => sum + row.change, 0), p.profitDelta)
  assert.equal(p.productBreakdown[0].name, 'Product B')
  for (const mutate of [
    e => { delete e.basis },
    e => { e.rows[0].cost = '41.00' },
    e => { e.rows[1].product_id = e.rows[0].product_id },
    e => { e.rows[0].revenue = null }
  ]) {
    const result = await loadBriefingGrossProfit(async (name, filters) => {
      const r = await withProducts(name, filters)
      if (name === 'accounting.journal_entries') mutate(r.data[0].product_profit_evidence)
      return r
    }, briefing)
    assert.equal(result.productBreakdown, null)
    assert.equal(result.currentProfit, p.currentProfit)
  }
  assert.equal((await loadBriefingGrossProfit(query, briefing)).productBreakdown, null)
})

const money = cents => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
function productQuery(values, reverse = false) {
  return async (name, filters) => {
    const reply = await query(name, filters)
    if (name === 'accounting.accounts.list') return reply
    const products = values[dates.indexOf(filters.from)]
    const revenue = products.reduce((n, p) => n + p[1], 0)
    const cost = products.reduce((n, p) => n + p[2], 0)
    if (name === 'reports.sales_controls') {
      reply.data.net_recorded_sales = money(revenue)
      return reply
    }
    const j = reply.data[0]
    j.lines = [
      { account_code: '1000', debit: money(revenue), credit: '0', description: 'Tender' },
      { account_code: '4000', debit: '0', credit: money(revenue), description: 'Sales revenue' },
      { account_code: '5000', debit: money(cost), credit: '0', description: 'Cost of goods sold' },
      { account_code: '1200', debit: '0', credit: money(cost), description: 'Inventory relieved' }
    ]
    const rows = products.map(([idNumber, r, c]) => ({ product_id: id(idNumber), name: `Product ${idNumber}`, revenue: money(r), cost: money(c) }))
    j.product_profit_evidence = { basis: 'posted_direct_sale_lot_cost_v1', rows: reverse ? rows.reverse() : rows }
    return reply
  }
}

test('fractional product averages allocate cents deterministically and reconcile', async () => {
  const values = [
    [[50,200,50],[51,200,50]], [[50,100,50],[51,100,50]],
    [[50,100,50],[51,100,50]], [[50,1,1],[51,1,1]], [[50,1,1],[51,1,1]]
  ]
  const p = await loadBriefingGrossProfit(productQuery(values), briefing)
  const reversed = await loadBriefingGrossProfit(productQuery(values, true), briefing)
  assert.deepEqual(p.productBreakdown, reversed.productBreakdown)
  assert.equal(p.productRounding, 'largest_remainder_cents')
  const a = p.productBreakdown.find(row => row.id === id(50))
  const b = p.productBreakdown.find(row => row.id === id(51))
  assert.deepEqual([a.baselineRevenue, b.baselineRevenue], [51,50])
  assert.deepEqual([a.baselineCost, b.baselineCost], [26,25])
  assert.equal(p.productBreakdown.reduce((n, row) => n + row.change, 0), p.profitDelta)
  assert.equal(p.productBreakdown.reduce((n, row) => n + row.revenueChange, 0), p.revenueDelta)
  assert.equal(p.productBreakdown.reduce((n, row) => n + row.costChange, 0), p.costDelta)
})

test('largest remainders win before product ID and absent products contribute zero', async () => {
  const values = [
    [[50,200,50],[51,200,50]], [[50,100,50],[51,100,50]],
    [[50,100,50],[51,100,50]], [[51,101,51]], [[50,1,1],[51,101,51]]
  ]
  const p = await loadBriefingGrossProfit(productQuery(values), briefing)
  const a = p.productBreakdown.find(row => row.id === id(50))
  const b = p.productBreakdown.find(row => row.id === id(51))
  assert.deepEqual([a.baselineRevenue,b.baselineRevenue], [50,101])
  assert.deepEqual([a.baselineCost,b.baselineCost], [25,51])
  assert.equal(a.change + b.change, p.profitDelta)
})
