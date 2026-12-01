// Read-only scoped snapshot -> actual desktop invoice projection.
// No production writes, session fabrication, payment changes or dataset export.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { importDomain, importState } from '../tests/helpers/domain-test-setup.mjs'
const lodge = '938f5dfc-0a15-4cda-b24b-3ae04c54d0f3'
const query = `select jsonb_build_object(
 'bookings',(select coalesce(jsonb_agg(to_jsonb(b)||jsonb_build_object('customers',jsonb_build_object('name',c.name),'rooms',jsonb_build_object('room_number',r.room_number,'room_type',r.room_type,'rate_per_night',r.rate_per_night))), '[]') from public.bookings b left join public.customers c on c.id=b.customer_id and c.lodge_id=b.lodge_id left join public.rooms r on r.id=b.room_id and r.lodge_id=b.lodge_id where b.lodge_id='${lodge}'),
 'invoices',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.invoices x where x.lodge_id='${lodge}'),
 'booking_invoice_groups',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.booking_invoice_groups x where x.lodge_id='${lodge}'),
 'booking_invoice_group_lines',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.booking_invoice_group_lines x where x.lodge_id='${lodge}'),
 'conference_bookings',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.conference_bookings x where x.lodge_id='${lodge}'),
 'event_booking_rooms',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.event_booking_rooms x where x.lodge_id='${lodge}'),
 'customers',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'lodge_id',lodge_id)),'[]') from public.customers where lodge_id='${lodge}'),
 'refund_approval_log',(select coalesce(jsonb_agg(to_jsonb(x)),'[]') from public.refund_approval_log x where x.lodge_id='${lodge}')
) snapshot;`
const response = await fetch('https://api.supabase.com/v1/projects/oicgpknsmtvcsjacymum/database/query', {
  method: 'POST', headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ query }), signal: AbortSignal.timeout(30000)
})
const result = await response.json()
if (!response.ok) throw Error(result.message || 'Read-only snapshot failed')
const tables = result[0].snapshot
// Compile only the deployed function's scoped SELECT. The management role does
// not impersonate a desktop user or manufacture a session to call the RPC.
async function readSql(sql) {
  const r = await fetch('https://api.supabase.com/v1/projects/oicgpknsmtvcsjacymum/database/query', {
    method: 'POST', headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: sql }), signal: AbortSignal.timeout(30000)
  })
  const b = await r.json()
  if (!r.ok) throw Error(b.message || 'Read-only projection failed')
  return b
}
const definition = (await readSql("select pg_get_functiondef('public.get_invoice_summary(uuid,uuid)'::regprocedure) body;"))[0].body
const projectionStart = definition.toLowerCase().indexOf('return query')
const projectionEnd = definition.toLowerCase().lastIndexOf('end;')
let projection = definition.slice(projectionStart + 'return query'.length, projectionEnd).trim().replace(/;$/, '').replaceAll('p_lodge_id', `'${lodge}'::uuid`).replaceAll('p_booking_id', 'null::uuid')
if (projectionStart < 0 || !/^with\s/i.test(projection) || /\b(insert|update|delete|alter|drop|perform|execute)\b/i.test(projection)) throw Error('Expected pure scoped invoice SELECT')
const sqlRows = await readSql(projection)
const { state } = await importState()
const cache = await importDomain('cacheStore.js')
const bookings = await importDomain('bookings.js')
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hillsview-invoice-readcheck-'))
const previous = { ...state }
const client = { from(table) {
  let rows = [...(tables[table] || [])]
  const q = {
    select() { return q },
    eq(key, value) { rows = rows.filter(x => x[key] === value); return q },
    not(key, operator, value) { rows = rows.filter(x => x[key] !== value); return q },
    in(key, values) { rows = rows.filter(x => values.includes(x[key])); return q },
    order(key, options = {}) { rows.sort((a,b) => String(a[key] || '').localeCompare(String(b[key] || '')) * (options.ascending === false ? -1 : 1)); return q },
    range(start, end) { rows = rows.slice(start, end+1); return q },
    then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject) }
  }
  return q
} }
try {
  Object.assign(state, { lodgeId: lodge, cacheDir, isOnline: true, currentUser: { id: 'read-only-projection', lodge_id: lodge, role: 'admin' }, supabase: client })
  cache.writeCache('customers', tables.customers)
  const rows = await bookings.getBookingInvoices()
  const ids = new Set(rows.flatMap(x => [x.event_id, x.booking_id, ...(x._booking_ids || []), ...(x._event_booking_ids || [])]).filter(Boolean))
  const additional = tables.conference_bookings.filter(x => x.status !== 'cancelled' && !ids.has(x.id) && !ids.has(x.exclusive_booking_id) && (Number(x.total_amount)>0 || Number(x.amount_paid ?? x.deposit_paid)>0)).map(x => {
    const paid=Number(x.amount_paid ?? x.deposit_paid ?? 0), total=Number(x.total_amount || 0)
    return { booking_id:x.id,event_id:x.id,total_amount:total,amount_paid:paid,balance_due:paid>0&&total<=0?null:Math.max(0,total-paid),payment_status:paid>0&&total<=0?'reconciliation_required':x.payment_status,status:'confirmed',reconciliation_required:paid>0&&total<=0 }
  })
  const all = [...rows, ...additional]
  const doofy = rows.find(x => x.event_id === '3f591487-99d1-40f5-9e91-74886c68107d')
  const key = x => x.event_booking_id || x.event_id || x._event_booking_ids?.[0] || x.group_id || x.accommodation_group_id || x.booking_id
  const sqlByKey = new Map(sqlRows.map(x => [key(x),x]))
  const shape = x => ({ invoice:x.invoice_number,total:Number(x.total_amount||0),charges:Number(x.charges_total||0),paid:Number(x.amount_paid||0),balance:x.balance_due===null?null:Number(x.balance_due||0),status:x.booking_status||x.status,reconciliation:!!x.reconciliation_required })
  const differences = all.flatMap(x => {
    const other=sqlByKey.get(key(x)),a=shape(x),b=other?shape(other):null
    return !b || a.total!==b.total || a.paid!==b.paid || a.balance!==b.balance || a.reconciliation!==b.reconciliation ? [{key:key(x),desktop:a,sql:b}] : []
  })
  console.log(JSON.stringify({
    snapshotBookingCount: tables.bookings.length,
    desktopInvoiceCount: all.length,
    totals: all.reduce((a,x)=>({invoiced:a.invoiced+Number(x.total_amount||0),collected:a.collected+Number(x.amount_paid||0),knownOutstanding:a.knownOutstanding+Number(x.balance_due||0),notPaid:a.notPaid+(x.payment_status!=='paid'?1:0)}),{invoiced:0,collected:0,knownOutstanding:0,notPaid:0}),
    collectibleQueueCount: all.filter(x=>Number(x.balance_due)>0&&x.status!=='cancelled'&&!x.reconciliation_required).length,
    collectionSummary: await bookings.getCollectionsSummary(),
    sqlTotals: sqlRows.reduce((a,x)=>({count:a.count+1,total:a.total+Number(x.total_amount||0),charges:a.charges+Number(x.charges_total||0),paid:a.paid+Number(x.amount_paid||0),balance:a.balance+Number(x.balance_due||0),reconciliation:a.reconciliation+(x.reconciliation_required?1:0)}),{count:0,total:0,charges:0,paid:0,balance:0,reconciliation:0}),
    differences,
    doofy: doofy ? {invoice:doofy.invoice_number,rooms:doofy.room_count,paid:doofy.amount_paid,total:doofy.total_amount,balance:doofy.balance_due,reconciliation:doofy.reconciliation_required,childInvoiceNumbers:doofy.child_invoice_numbers,containsP500Booking:doofy._booking_ids?.includes('3fc6247f-f873-4c34-a4f8-1826112094fa'),containsP400Booking:doofy._booking_ids?.includes('dc933611-2016-48b8-b28d-21f859c1632c')} : null
  },null,2))
} finally {
  Object.assign(state, previous)
  const resolved = path.resolve(cacheDir)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('hillsview-invoice-readcheck-')) throw Error('Temporary cleanup target unexpected')
  fs.rmSync(resolved, { recursive: true, force: true })
}
