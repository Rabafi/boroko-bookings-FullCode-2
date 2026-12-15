import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

/** Real report bodies on repository-derived table columns, not report mocks.
 * Authentication helpers are the enclosing disposable fixture's session stubs.
 */
export async function run({ client, root, work, lodge, lodge2, record }) {
  const sources = []
  const read = file => {
    const value = readFileSync(join(root, file), 'utf8')
    sources.push({ path:file, sha256:createHash('sha256').update(value).digest('hex') })
    return value
  }
  const baseline = read('supabase/migrations/20260526101632_baseline_20260526_remote_schema.sql')
  const body = (source, name) => {
    const start = source.search(new RegExp(`create(?: or replace)? function public\\.${name}\\(`, 'i'))
    assert.ok(start >= 0, `Missing real function ${name}`)
    const opening = source.slice(start).match(/\bas\s+(\$[a-z_]*\$)/i)
    assert.ok(opening, `Missing delimiter for ${name}`)
    const end = source.indexOf(opening[1] + ';', start + opening.index + opening[0].length)
    assert.ok(end > start, `Missing function end ${name}`)
    return source.slice(start, end + opening[1].length + 1)
  }
  const names = ['get_revenue_report','get_outlet_profit_loss_summary','get_profit_loss_summary',
    'get_reports_snapshot','get_room_profitability_summary']
  const bodies = names.map(name => body(baseline,name))
  const manager = body(read('supabase/migrations/20260618200000_pwa_schema_contract_repair.sql'), 'get_manager_dashboard_snapshot')
  const tables = new Set(['booking_charges','refund_approval_log','customers'])
  for (const sql of [...bodies,manager]) for (const hit of sql.matchAll(/(?:from|join)\s+public\.(\w+)/gi)) tables.add(hit[1])
  // Tables shared with the authority fixture are extended with baseline fields;
  // original types remain intact. No production schema is inferred from this.
  for (const name of tables) {
    const table = baseline.match(new RegExp(`CREATE TABLE public\\.${name} \\(([\\s\\S]*?)\\n\\);`))
    assert.ok(table, `Missing baseline table ${name}`)
    for (const sequence of table[0].matchAll(/nextval\('public\.([a-z_0-9]+)/g)) {
      await client.query(`create sequence if not exists public.${sequence[1]}`)
    }
    const exists = (await client.query('select to_regclass($1) as name', ['public.'+name])).rows[0].name
    if (!exists) { await client.query(table[0]); continue }
    const columns = new Set((await client.query('select column_name from information_schema.columns where table_schema=$1 and table_name=$2',['public',name])).rows.map(row=>row.column_name))
    for (const line of table[1].split('\n')) {
      const definition = line.trim().replace(/,$/,'')
      const field = definition.match(/^([a-z_][a-z_0-9]*)\s+(.*)$/)
      if (!field || /^(constraint|primary|unique|check|foreign)$/i.test(field[1]) || columns.has(field[1])) continue
      await client.query(`alter table public.${name} add column ${definition.replace(/ NOT NULL\b/gi,'')}`)
    }
  }
  await client.query('alter table public.bookings add column if not exists charges_total numeric default 0')
  for (const sql of bodies) await client.query(sql)
  await client.query(manager)
  await client.query(read('supabase/migrations/20260619120000_fix_refund_retained_fee_reporting.sql'))
  await client.query(read('supabase/migrations/20260812050000_shared_report_finality.sql'))
  const finance = read('supabase/migrations/20260618130000_financial_mutation_idempotency_and_booking_audit.sql')
  await client.query(finance.slice(0,finance.indexOf('create or replace function public.update_booking(')))
  await client.query(body(baseline,'app_require_lodge_role'))
  await client.query(`create function public.app_reject_pwa_financial_mutation() returns void language plpgsql as $$
    begin if current_setting('test.pwa',true)='true' then raise exception 'Front Desk only' using errcode='42501'; end if; end $$`)
  const eightStart=baseline.indexOf('CREATE FUNCTION public.add_booking_charge(p_booking_id uuid, p_lodge_id uuid, p_description text, p_category text DEFAULT \'other\'::text, p_quantity numeric DEFAULT 1, p_unit_price numeric DEFAULT 0, p_outlet_id uuid DEFAULT NULL::uuid, p_expected_updated_at')
  assert.ok(eightStart>=0,'Missing actual eight-argument booking charge function')
  await client.query(body(baseline.slice(eightStart),'add_booking_charge'))
  await client.query(body(finance,'add_booking_charge'))
  await client.query(read('docs/engineering/day-use/proposed/20261113085000_day_use_billing_guard.sql'))
  await client.query(read('docs/engineering/day-use/proposed/20261113090000_day_use_billing_and_reporting.sql'))
  writeFileSync(join(work,'reporting-source-manifest.json'),JSON.stringify(sources,null,2))
  record('reporting draft installs against actual repository report bodies, refund/finality wrappers and receipt schema')

  const auth = async (id=lodge,role='manager') => client.query("select set_config('test.lodge_id',$1,false),set_config('test.role',$2,false)",[id,role])
  await auth()
  // Move to an otherwise empty service period, keeping authority test history.
  const day = '2027-02-10'
  const id = n => `30000000-0000-4000-8000-${String(n).padStart(12,'0')}`
  const visit = async (n,tender='Cash',status='completed',date=day) => {
    await client.query(`insert into public.pool_day_use(id,lodge_id,date,guest_name,adults,children,status,payment_method,total,deposit_amount,balance_due,extras)
      values($1,$2,$3,$4,1,0,$5,$6,100,40,60,'[]')`,[id(n),lodge,date,'Reporting fixture '+n,status,tender])
    return id(n)
  }
  const booking=id(100)
  await client.query(`insert into public.bookings(id,lodge_id,check_in,check_out,total_amount,charges_total,amount_paid,status,payment_status)
    values($1,$2,'2027-01-30','2027-02-02',500,0,0,'confirmed','unpaid')`,[booking,lodge])
  const receipt = async (n,{voided=false,amount=100,targetLodge=lodge,missingCharge=false}={}) => {
    const charge=id(n+1000)
    if (!missingCharge) await client.query(`insert into public.booking_charges(id,lodge_id,booking_id,description,amount,created_at,voided_at)
      values($1,$2,$3,'Report source', $4,'2027-02-10T10:00:00+02:00',$5)`,[charge,targetLodge,booking,amount,voided?'2027-02-11T10:00:00+02:00':null])
    await client.query(`insert into public.financial_operation_idempotency(lodge_id,operation_key,operation_type,entity_id,request_hash,operation_result,created_at)
      values($1,$2,'add_booking_charge',$3,'fixture-hash',$4::jsonb,'2027-02-10T10:00:00+02:00')`,[targetLodge,'dayuse-charge:'+id(n),booking,JSON.stringify({success:true,id:charge,amount})])
  }
  const report = async (start=day,end=day) => (await client.query('select public.get_day_use_report($1,$2,$3) as result',[lodge,start,end])).rows[0].result
  const status = async n => (await client.query('select public.get_day_use_billing_status($1,$2) as result',[lodge,id(n)])).rows[0].result
  // Model existing rows from before guard installation; trigger is re-enabled
  // immediately after seeding, only within this disposable fixture.
  await client.query('alter table public.pool_day_use disable trigger guard_day_use_billing')
  await visit(1)
  await visit(2,'Cash','cancelled')
  await visit(3,'Charge to booking (pending)')
  await visit(4,'Charge to booking'); await receipt(4)
  await visit(5,'Cash'); await receipt(5) // Stale/corrupt tender never creates second value.
  await visit(6,'Charge to booking'); await receipt(6,{voided:true})
  await visit(7,'Charge to booking'); await receipt(7,{missingCharge:true})
  await visit(8,'Charge to booking'); await receipt(8,{amount:99})
  const first=await report()
  assert.equal(first.direct_value_estimate,100)
  assert.equal(first.deposit_recorded_estimate,40)
  assert.equal(first.balance_due_estimate,60)
  assert.equal(first.booking_owned_value,200)
  assert.equal(first.active_count,7)
  assert.equal(first.cancelled_count,1)
  assert.equal(first.unresolved_count,5)
  assert.equal(first.booking_mismatch_count,1)
  assert.equal(first.complete,false)
  assert.equal(first.cash_collected,null)
  assert.equal(first.cash_ledger_available,false)
  record('report separates cancelled visits, pending/missing/mismatched receipts, posted room ownership and standalone value/deposit/balance estimates',first)
  assert.equal((await status(5)).state,'posted')
  assert.equal((await status(6)).state,'voided')
  assert.equal((await status(7)).state,'inconsistent')
  assert.equal((await status(8)).state,'inconsistent')
  record('server billing status recovers posted and voided charge identity without a local profile or tender marker')
  await client.query(`update public.bookings set charges_total=(select greatest(0,coalesce(sum(amount),0))
    from public.booking_charges where lodge_id=$2 and booking_id=$1 and voided_at is null) where id=$1`,[booking,lodge])
  assert.equal((await report()).booking_mismatch_count,0)
  await client.query('update public.bookings set charges_total=0 where id=$1',[booking])
  record('booking totals must agree with the active charge ledger before the report can be complete')

  // A different lodge's identically named operation cannot claim this visit.
  await visit(9)
  await receipt(9,{targetLodge:lodge2})
  assert.equal((await status(9)).state,'standalone')
  assert.equal((await report()).direct_value_estimate,200)
  record('receipt joins are lodge scoped, including receipt-to-charge and receipt-to-booking joins')
  await receipt(10) // Removed legacy visit with a live charge.
  await client.query('alter table public.pool_day_use enable trigger guard_day_use_billing')
  assert.equal((await report()).orphan_charge_count,1)
  assert.equal((await status(10)).state,'inconsistent')
  record('orphaned live booking charges remain visible as unresolved, including after visit removal')
  // Room stay selected by January; service selected by February. The visit never
  // adds the booking-owned value to February's direct bucket.
  assert.equal((await report('2027-01-01','2027-01-31')).booking_owned_value,0)
  assert.equal((await report()).direct_value_estimate,200)
  record('cross-period service values do not add a room-owned charge to the direct activity bucket')

  // Query all legacy callers, not just the new projection.
  const managerReport=(await client.query('select public.get_manager_dashboard_snapshot($1,$2) as result',[lodge,day])).rows[0].result
  const snapshot=(await client.query('select public.get_reports_snapshot($1,$2) as result',[lodge,day])).rows[0].result
  const profit=(await client.query('select public.get_profit_loss_summary($1,$2,$3) as result',[lodge,day,day])).rows[0].result
  const outlets=(await client.query('select public.get_outlet_profit_loss_summary($1,$2,$3) as result',[lodge,day,day])).rows[0].result
  assert.equal(managerReport.dayUseRevenue,200)
  assert.equal(snapshot.poolRevenue,200)
  assert.equal(profit.poolRevenue,200)
  assert.equal(outlets.outlets.find(row=>row.key==='front_desk')?.bookingRevenue,200)
  for(const result of [managerReport,snapshot,profit,outlets]){
    assert.equal(result.complete,false)
    assert.equal(result._complete,false)
    assert.equal(result.dayUseCashCollected,null)
    assert.equal(result.dayUseReport.unresolved_count,6)
  }
  record('Manager dashboard, desktop snapshot, profit/loss and outlet reports all consume the corrected source and preserve incompleteness')

  await auth(lodge,'viewer')
  await assert.rejects(report(),error=>error.code==='42501')
  await auth(lodge2)
  await assert.rejects(report(),error=>error.code==='42501')
  await auth('')
  await assert.rejects(report(),error=>error.code==='42501')
  await auth()
  await assert.rejects(report('2027-02-11','2027-02-10'),error=>error.code==='22023')
  const grants=(await client.query(`select has_table_privilege('anon','public.day_use_billing_sources','select') as sources,
    has_table_privilege('authenticated','public.day_use_direct_report_rows','select') as direct,
    has_function_privilege('anon','public.get_reports_snapshot_before_day_use_reconciliation(uuid,date)','execute') as internal`)).rows[0]
  assert.deepEqual(grants,{sources:false,direct:false,internal:false})
  record('reports reject no-session, wrong-role, cross-lodge and invalid-date calls; internal views/wrappers are not exposed',grants)

  // Install the real ledger charge implementations, with only the fixture's
  // session-type helper substituted. Test after loading historical rows so
  // source guards also face realistic pre-existing inconsistencies.
  record('booking source guard installs over the repository eight- and nine-argument charge contracts')

  const makePending=async n=>{
    await client.query(`insert into public.pool_day_use(id,lodge_id,date,guest_name,adults,status,payment_method,total,deposit_amount,balance_due,extras)
      values($1,$2,$3,'Recovery fixture',1,'reserved','Charge to booking (pending)',100,0,100,'[]')`,[id(n),lodge,day])
  }
  const charge=async (n,overrides={})=>(await client.query(`select public.add_booking_charge($1,$2,$3,$4,$5,$6,$7,$8,$9) as result`,
    [booking,lodge,overrides.description||'Activity','Activities',1,overrides.amount??100,null,null,'dayuse-charge:'+id(n)])).rows[0].result
  const resolve=async (n,tender,key,revision)=>(await client.query('select public.resolve_day_use_booking_charge($1,$2,$3,$4,$5) as result',
    [lodge,id(n),tender,revision,key])).rows[0].result
  const revision=async n=>(await client.query('select updated_at::text as updated_at from public.pool_day_use where id=$1',[id(n)])).rows[0].updated_at
  await makePending(20)
  await assert.rejects(charge(20,{amount:99}),error=>error.code==='22023')
  const created=await charge(20)
  assert.equal(created.success,true)
  assert.equal((await charge(20)).id,created.id)
  await assert.rejects(client.query('update public.pool_day_use set payment_method=$1 where id=$2',['Cash',id(20)]),error=>error.code==='55000')
  await assert.rejects(client.query('update public.pool_day_use set total=1 where id=$1',[id(20)]),error=>error.code==='55000')
  await assert.rejects(client.query('update public.pool_day_use set lodge_id=$1 where id=$2',[lodge2,id(20)]),error=>error.code==='22023')
  await assert.rejects(client.query('delete from public.pool_day_use where id=$1',[id(20)]),error=>error.code==='55000')
  await assert.rejects(resolve(20,'Cash','recovery-20',await revision(20)),error=>error.code==='55000')
  await client.query('update public.booking_charges set voided_at=now() where id=$1',[created.id])
  const rev20=await revision(20)
  const resolved=await resolve(20,'Cash','recovery-20',rev20)
  assert.equal(resolved.resolution,'voided')
  assert.equal((await resolve(20,'Cash','recovery-20',rev20)).idempotent,true)
  assert.equal((await status(20)).state,'standalone')
  assert.equal((await status(20)).resolution,'voided')
  await assert.rejects(resolve(20,'Card','recovery-20',rev20),error=>error.code==='22023')
  await assert.rejects(client.query('update public.pool_day_use set payment_method=$1 where id=$2',['Charge to booking',id(20)]),error=>error.code==='55000')
  record('posted room charge blocks desk reassignment/deletion; voided recovery is audited and idempotent; voided receipt cannot be marked posted')

  await makePending(21)
  const rev21=await revision(21)
  assert.equal((await resolve(21,'Cash','recovery-21',rev21)).resolution,'no_charge')
  await assert.rejects(charge(21),error=>error.code==='55000')
  const entry21=(await client.query('select payment_method,deposit_amount,balance_due from public.pool_day_use where id=$1',[id(21)])).rows[0]
  assert.equal(entry21.payment_method,'Cash')
  assert.equal(Number(entry21.deposit_amount),0)
  assert.equal(Number(entry21.balance_due),100)
  assert.equal((await status(21)).resolution,'no_charge')
  assert.equal((await report()).direct_value_estimate,400)
  record('server recovery closes an unposted intent, fences delayed replay and never claims cash was collected')

  await makePending(22)
  await client.query('delete from public.pool_day_use where id=$1',[id(22)]).then(()=>assert.fail('pending deletion unexpectedly succeeded'),e=>assert.equal(e.code,'55000'))
  await assert.rejects(client.query('update public.pool_day_use set payment_method=$1 where id=$2',['Charge to booking',id(22)]),error=>error.code==='55000')
  await client.query("select set_config('test.pwa','true',false)")
  await assert.rejects(charge(22),error=>error.code==='42501')
  await client.query("select set_config('test.pwa','false',false)")
  await auth(lodge,'viewer')
  await assert.rejects(charge(22),error=>error.code==='42501')
  await auth()
  record('pending and false-posted transitions fail closed; PWA and unauthorized charge calls remain denied')

  // Two actual database sessions race the room charge against the recovery
  // decision. Exactly one outcome can commit, and the final ledger agrees.
  const { Client } = await import('pg')
  for (const n of [23,24,25]) {
    await makePending(n)
    const rev=await revision(n)
    const options={host:'127.0.0.1',port:client.connectionParameters.port,user:'postgres',database:'postgres',connectionTimeoutMillis:5000}
    const first=new Client(options), second=new Client(options)
    await Promise.all([first.connect(),second.connect()])
    try {
      await Promise.all([first,second].map(c=>c.query("select set_config('test.lodge_id',$1,false),set_config('test.role','manager',false)",[lodge])))
      const requests=[
        first.query('select public.add_booking_charge($1,$2,$3,$4,$5,$6,$7,$8,$9) as result',
          [booking,lodge,'Concurrent activity','Activities',1,100,null,null,'dayuse-charge:'+id(n)]),
        second.query('select public.resolve_day_use_booking_charge($1,$2,$3,$4,$5) as result',
          [lodge,id(n),'Cash',rev,'recovery-race-'+n])
      ]
      const outcomes=await Promise.allSettled(requests)
      assert.equal(outcomes.filter(x=>x.status==='fulfilled' && x.value.rows[0].result.success===true).length,1)
      const final=(await client.query(`select (select count(*) from public.financial_operation_idempotency
        where lodge_id=$1 and operation_key=$2) as charges,
        (select count(*) from public.day_use_billing_resolutions where lodge_id=$1 and entry_id=$3) as resolutions`,
        [lodge,'dayuse-charge:'+id(n),id(n)])).rows[0]
      assert.equal(Number(final.charges)+Number(final.resolutions),1)
    } finally { await Promise.all([first.end(),second.end()]) }
  }
  record('concurrent room-charge dispatch and no-charge recovery serialize to one committed outcome')
}
