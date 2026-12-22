import test from 'node:test'
import assert from 'node:assert/strict'
import { loadTodayAccountingChecks } from '../../src/renderer/src/components/hospitality-pos/bar-local/todayAccountingChecks.js'
import { buildTodayTasks, todayTaskReasonText } from '../../src/renderer/src/components/hospitality-pos/bar-local/todayTasks.js'

const scope = { business_id:'business',outlet_id:'outlet',actor_staff_id:'staff',device_id:'device',role:'manager' }
const expected = {businessId:'business',outletId:'outlet',actorStaffId:'staff'}
const codes = ['bank_packets','bank_statement_coverage','bank_exceptions','bank_statement_lines','bank_allocations',
  'payroll_runs','ap_invoices','ap_credit_notes','journal_integrity','journal_scope','manual_journals','period_complete']
const envelope = (data, extra={}) => ({data,scope,complete:true,unavailable:[],pagination:{has_more:false},
  snapshot_watermark:4,as_of:'2026-01-01T22:30:00Z',...extra})
const query = async (name, filters) => name === 'bootstrap' ? envelope({business:{id:'business',timezone:'Africa/Gaborone'},settings:{timezone:{value:'Africa/Gaborone'}}})
  : (assert.equal(name,'accounting.period_close.checklist'),assert.deepEqual(filters,{period:'2026-01'}),
    envelope({period:'2026-01',current_assessment:{period:'2026-01',checks:codes.map(code=>({code,count: ['bank_exceptions','payroll_runs','period_complete'].includes(code)?1:0}))}}))

test('Today projects only verified accounting exceptions, excluding the current incomplete month', async()=>{
  const checks=await loadTodayAccountingChecks(query,expected)
  assert.deepEqual(checks.groups,{bank:1,payroll:1,documents:0,close:0})
  const tasks=buildTodayTasks({now:1,accountingChecks:checks})
  assert.deepEqual(tasks.map(x=>x.kind),['bank-review','payroll-review'])
  assert.match(todayTaskReasonText(tasks[0]),/2026-01/)
})

test('Today rejects changed scopes and revisions and leaves missing checks unknown', async()=>{
  await assert.rejects(loadTodayAccountingChecks(async(n,f)=>{
    const r=await query(n,f);return n==='bootstrap'?r:{...r,scope:{...scope,actor_staff_id:'other'}}
  },expected),/changed or are incomplete/)
  await assert.rejects(loadTodayAccountingChecks(async(n,f)=>{
    const r=await query(n,f);return n==='bootstrap'?r:{...r,snapshot_watermark:5}
  },expected),/changed or are incomplete/)
  const partial=await loadTodayAccountingChecks(async(n,f)=>{
    const r=await query(n,f);if(n!=='bootstrap')r.data.current_assessment.checks=r.data.current_assessment.checks.filter(x=>x.code!=='payroll_runs');return r
  },expected)
  assert.equal(partial.groups.payroll,null)
  await assert.rejects(loadTodayAccountingChecks(async()=>{throw Error('denied')},expected),/denied/)
})
