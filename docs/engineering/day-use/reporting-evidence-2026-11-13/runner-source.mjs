import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, appendFileSync, writeFileSync, readFileSync, rmSync, existsSync, statfsSync } from 'node:fs'
import { resolve, join, delimiter } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const { Client } = require('pg')
const root = resolve(import.meta.dirname, '..')
const evidenceRoot = resolve(root, 'docs/engineering/day-use/reporting-evidence-2026-11-13')
const bin = resolve(root, 'services/bar-local/.local/pg17runtime/pgsql/bin')
const suffix = process.platform === 'win32' ? '.exe' : ''
const nonce = `${Date.now()}-${randomBytes(5).toString('hex')}`
const work = mkdtempSync(join(evidenceRoot, `pg-${nonce}-`))
const data = join(work, 'data')
mkdirSync(work, { recursive: true })
const port = await new Promise((resolvePort, reject) => {
  const server = createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolvePort(value)) })
})
const logs = []
let started = false
let direct = null
let activeClient = null
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(PG|DATABASE_URL$|SUPABASE_|BAR_LOCAL_)/.test(key)) delete env[key]
function run(binary, args, name) {
  const result = spawnSync(binary, args, { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: name === 'initdb' ? 180000 : 60000 })
  writeFileSync(join(work, `${name}.stdout.txt`), result.stdout || '')
  writeFileSync(join(work, `${name}.stderr.txt`), result.stderr || '')
  if (result.status !== 0) throw new Error(`${name} failed (${result.status}): ${result.stderr || result.error?.message}`)
}
async function connectReady() {
  const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 1500 })
  await client.connect()
  const row = (await client.query("select current_setting('data_directory') as data, current_setting('port') as port, version() as version")).rows[0]
  if (resolve(row.data).toLowerCase() !== resolve(data).toLowerCase() || Number(row.port) !== port) throw new Error('Disposable PostgreSQL identity mismatch')
  writeFileSync(join(work, 'identity.json'), JSON.stringify({ ...row, nonce, loopback: '127.0.0.1' }, null, 2))
  return client
}
function record(name, details) { logs.push({ name, status: 'PASS', ...details }) }

try {
  const volume = statfsSync(evidenceRoot, { bigint: true })
  const freeBytes = Number(volume.bavail * volume.bsize)
  if (freeBytes < 4 * 1024 ** 3) throw new Error('At least 4 GiB free space is required; no database was initialized.')
  writeFileSync(join(work, 'preflight.json'), JSON.stringify({ free_bytes: freeBytes, required_bytes: 4 * 1024 ** 3, target: data }, null, 2))
  const sources = ['scripts/.day-use-reporting-913c63502876.mjs', ...[
    '20261111120000_day_use_server_authority.sql', '20261111160000_day_use_config_compare_and_swap.sql', '20261111180000_day_use_shared_resource_contract.sql'
  ].map(name => `docs/engineering/day-use/proposed/${name}`)]
  writeFileSync(join(work, 'source-manifest.json'), JSON.stringify(sources.map(path => ({ path, sha256: createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex') })), null, 2))
  // Skip only the initial fixture-file flush. Runtime transactions below still
  // use fsync/full_page_writes/synchronous_commit; this is not a power-loss test.
  run(join(bin, `initdb${suffix}`), ['-D', data, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--no-locale', '--no-sync'], 'initdb')
  appendFileSync(join(data, 'postgresql.conf'), `\nlisten_addresses='127.0.0.1'\nport=${port}\nfsync=on\nfull_page_writes=on\nsynchronous_commit=on\n`)
  try {
    run(join(bin, `pg_ctl${suffix}`), ['-D', data, '-l', join(work, 'postgres.log'), '-w', 'start'], 'pg-start')
    started = true
  } catch (error) {
    const startLog = readFileSync(join(work, 'pg-start.stderr.txt'), 'utf8')
    if (process.platform !== 'win32' || !/could not create restricted token: error code 87/i.test(startLog)) throw error
    direct = spawn(join(bin, `postgres${suffix}`), ['-D', data], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] })
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      if (direct.exitCode !== null) throw new Error('Isolated PostgreSQL child exited before readiness')
      try { const c = await connectReady(); await c.end(); started = true; break } catch {}
      await delay(200)
    }
    if (!started) throw new Error('Direct isolated PostgreSQL startup did not become ready')
  }
  const admin = await connectReady()
  await admin.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create extension if not exists pgcrypto;
    create table public.day_use_config(lodge_id uuid primary key, templates jsonb not null default '[]', resources jsonb not null default '[]', updated_at timestamptz not null default now());
    create table public.pool_day_use(
      id uuid primary key, lodge_id uuid not null, date date not null, guest_name text not null, phone text,
      adults integer default 1, children integer default 0, fee_per_adult numeric default 0, fee_per_child numeric default 0,
      template_key text, template_name text, activity_type text default 'facility', includes_pool boolean default false,
      includes_facility_access boolean default false, includes_braai boolean default false, status text default 'reserved',
      start_time text, end_time text, duration_hours numeric default 0, pricing_mode text default 'per_person',
      flat_fee numeric default 0, hourly_rate numeric default 0, package_name text, package_fee numeric default 0,
      base_total numeric default 0, extras_total numeric default 0, extras jsonb default '[]', total numeric default 0,
      deposit_amount numeric default 0, balance_due numeric default 0, resource_key text, resource_name text,
      resource_type text, service_notes text, payment_method text default 'cash', notes text,
      created_at timestamptz default now(), updated_at timestamptz default now(), created_by uuid
    );
    create table public.inventory_items(id uuid primary key, lodge_id uuid not null, name text, current_stock numeric not null, unit text, latest_unit_cost numeric default 0);
    create table public.inventory_movements(id uuid primary key default gen_random_uuid(), lodge_id uuid, item_id uuid, movement_type text, quantity numeric, unit_cost numeric, total_cost numeric, notes text, reference_type text, reference_id uuid, source text, created_by uuid, created_at timestamptz default now());
    create table public.conference_bookings(id uuid primary key, lodge_id uuid not null, status text not null, booking_date date not null, start_time time not null, end_time time not null);
    create table public.event_booking_resources(
      id uuid primary key default gen_random_uuid(), lodge_id uuid not null, event_booking_id uuid not null references public.conference_bookings(id),
      resource_key text not null, resource_name_snapshot text, resource_type_snapshot text,
      start_at timestamptz not null, end_at timestamptz not null, quantity integer not null default 1,
      exclusive_use boolean not null default true, unit_price_snapshot numeric default 0, subtotal numeric default 0, created_by uuid
    );
    create or replace function public.app_current_lodge_id() returns uuid language sql stable as $$ select nullif(current_setting('test.lodge_id', true), '')::uuid $$;
    create or replace function public.app_current_role() returns text language sql stable as $$ select nullif(current_setting('test.role', true), '') $$;
    create or replace function public.app_current_user_id() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('test.user_id', true), '')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid) $$;
    create or replace function public.app_is_service_role() returns boolean language sql stable as $$ select false $$;
    create or replace function public.app_lodge_access(p_lodge uuid) returns boolean language sql stable as $$ select p_lodge = public.app_current_lodge_id() $$;
  `)
  await admin.end()
  const sqlClient = await connectReady()
  activeClient = sqlClient
  const auth = async (lodge = '11111111-1111-4111-8111-111111111111', role = 'manager') => {
    await sqlClient.query("select set_config('test.lodge_id',$1,false), set_config('test.role',$2,false), set_config('test.user_id',$3,false)", [lodge, role, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
  }
  const authority = readFileSync(resolve(root, 'docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql'), 'utf8')
  await sqlClient.query(authority)
  record('server authority draft installs on an isolated PostgreSQL 17.6 schema', { sql: '20261111120000_day_use_server_authority.sql' })
  const configCas = readFileSync(resolve(root, 'docs/engineering/day-use/proposed/20261111160000_day_use_config_compare_and_swap.sql'), 'utf8')
  await sqlClient.query(configCas)
  record('config compare-and-swap draft installs on the isolated schema', { sql: '20261111160000_day_use_config_compare_and_swap.sql' })
  const legacyIndependentEventId = 'b5b5b5b5-1111-4222-8333-444444444444'
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)', [legacyIndependentEventId,'11111111-1111-4111-8111-111111111111','reserved','2026-12-20','10:00','12:00'])
  await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', ['11111111-1111-4111-8111-111111111111',legacyIndependentEventId,'shared-asset','Shared Asset','2026-12-20T10:00:00+02:00','2026-12-20T11:00:00+02:00'])
  const resources = readFileSync(resolve(root, 'docs/engineering/day-use/proposed/20261111180000_day_use_shared_resource_contract.sql'), 'utf8')
  await sqlClient.query(resources)
  record('shared resource contract draft installs on the isolated schema', { sql: '20261111180000_day_use_shared_resource_contract.sql' })
  const legacyWindowBackfill = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [legacyIndependentEventId])).rows[0]
  if (legacyWindowBackfill.allocation_window_mode !== 'independent' || legacyWindowBackfill.start_at !== '2026-12-20T10:00:00' || legacyWindowBackfill.end_at !== '2026-12-20T11:00:00') throw new Error(`The resource window-mode migration changed a preexisting independent interval: ${JSON.stringify(legacyWindowBackfill)}`)
  record('preexisting event resource windows that differ from the event remain independent and unchanged during mode backfill', legacyWindowBackfill)

  const lodge = '11111111-1111-4111-8111-111111111111'
  const lodge2 = '22222222-2222-4222-8222-222222222222'
  const configLodge = '33333333-3333-4333-8333-333333333333'
  const saveConfig = async (lodgeId, expectedUpdatedAt, name, role = 'manager') => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role',$2,false), set_config('test.user_id',$3,false)", [lodgeId, role, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try {
      return (await client.query('select public.save_day_use_config($1::jsonb) as result', [JSON.stringify({ lodge_id: lodgeId, expected_updated_at: expectedUpdatedAt, templates: [{ key: 'activity', name, capacity_per_slot: 2, max_participants: 2 }], resources: [] })])).rows[0].result
    } finally { await client.end() }
  }
  const initialSaves = await Promise.allSettled([saveConfig(configLodge, null, 'First terminal'), saveConfig(configLodge, null, 'Second terminal')])
  if (initialSaves.filter(result => result.status === 'fulfilled').length !== 1) throw new Error(`Concurrent first Day Use config saves did not elect one winner: ${JSON.stringify(initialSaves)}`)
  const configRevision = (await sqlClient.query(`select to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') as revision from public.day_use_config where lodge_id=$1`, [configLodge])).rows[0].revision
  const revisionSaves = await Promise.allSettled([saveConfig(configLodge, configRevision, 'Revision A'), saveConfig(configLodge, configRevision, 'Revision B')])
  if (revisionSaves.filter(result => result.status === 'fulfilled').length !== 1) throw new Error(`Concurrent same-revision config saves did not elect one winner: ${JSON.stringify(revisionSaves)}`)
  const currentConfigRevision = (await sqlClient.query(`select to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') as revision from public.day_use_config where lodge_id=$1`, [configLodge])).rows[0].revision
  let configRoleRejected = false
  try { await saveConfig(configLodge, currentConfigRevision, 'Unauthorized edit', 'viewer') } catch (error) { configRoleRejected = error.code === '42501' }
  if (!configRoleRejected) throw new Error('Unauthorized Day Use config update was allowed')
  record('config compare-and-swap serializes first creation and same-revision saves; unauthorized edits fail closed', { first_creation: 'one winner', same_revision: 'one winner', unauthorized: 'rejected' })

  await auth(lodge)
  await sqlClient.query('insert into public.day_use_config(lodge_id,templates,resources) values($1,$2::jsonb,$3::jsonb)', [lodge, JSON.stringify([{ key: 'activity', name: 'Activity', capacity_per_slot: 2, max_participants: 2, min_participants: 0, operating_days: [0,1,2,3,4,5,6] }, { key: 'other-activity', name: 'Other Activity', capacity_per_slot: 2, max_participants: 2, min_participants: 0, operating_days: [0,1,2,3,4,5,6] }]), JSON.stringify([
    { key: 'shared-asset', name: 'Shared Asset', type: 'equipment' },
    { key: 'independent-undersized', name: 'Independent Undersized Fixture', type: 'equipment' },
    { key: 'independent-oversized', name: 'Independent Oversized Fixture', type: 'equipment' },
    { key: 'independent-date-shift', name: 'Independent Date Shift Fixture', type: 'equipment' },
    { key: 'independent-window', name: 'Independent Window Fixture', type: 'equipment' },
    { key: 'whole-event-window', name: 'Whole Event Window Fixture', type: 'equipment' },
    { key: 'event-edit-race', name: 'Event Edit Race Fixture', type: 'equipment' }
  ])])
  const stockId = '33333333-3333-4333-8333-333333333333'
  await sqlClient.query('insert into public.inventory_items(id,lodge_id,name,current_stock,unit,latest_unit_cost) values($1,$2,$3,10,$4,7.25)', [stockId, lodge, 'Extra', 'unit'])
  const id = '44444444-4444-4444-8444-444444444444'
  const payload = {
    id, lodge_id: lodge, date: '2026-11-10', guest_name: 'Guest', adults: 2, children: 0,
    fee_per_adult: 20, fee_per_child: 0, template_key: 'activity', template_name: 'Activity',
    activity_type: 'facility', includes_pool: false, includes_facility_access: true, includes_braai: false,
    status: 'reserved', start_time: '10:00', end_time: '12:00', duration_hours: 2, pricing_mode: 'per_person',
    flat_fee: 0, hourly_rate: 0, package_fee: 0, deposit_amount: 0, payment_method: 'Cash',
    resource_key: 'shared-asset', resource_name: 'Shared Asset', resource_type: 'equipment',
    extras: [{ inventory_item_id: stockId, name: 'Extra', quantity: 2, unit_price: 5, subtotal: 10 }],
    notes: '', service_notes: ''
  }
  const add = async (value) => (await sqlClient.query('select public.add_pool_day_use($1::jsonb) as result', [JSON.stringify(value)])).rows[0].result
  const first = await add(payload)
  if (Number(first.total) !== 50) throw new Error(`add total mismatch: ${JSON.stringify(first)}`)
  const firstMovement = (await sqlClient.query("select quantity, unit_cost, total_cost from public.inventory_movements where reference_type='pool_day_use' and reference_id=$1 and movement_type='day_use'", [id])).rows[0]
  if (Number(firstMovement.quantity) !== 2 || Number(firstMovement.unit_cost) !== 7.25 || Number(firstMovement.total_cost) !== 14.5) throw new Error(`Day Use stock movement did not use server inventory cost: ${JSON.stringify(firstMovement)}`)
  const replay = await add(payload)
  if (replay.idempotent !== true) throw new Error('Exact full-slot create retry was not idempotent')
  const stockAfterReplay = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  if (stockAfterReplay !== 8) throw new Error(`Stock changed on idempotent replay: ${stockAfterReplay}`)
  for (const changed of [{ deposit_amount: 1 }, { status: 'cancelled' }, { hourly_rate: 30 }, { duration_hours: 3 }]) {
    let rejected = false
    try { await add({ ...payload, ...changed }) } catch (error) { rejected = /different request|different details/i.test(error.message) }
    if (!rejected) throw new Error(`Changed payload was not rejected: ${JSON.stringify(changed)}`)
  }
  record('create exact replay at a full session is accepted; changed financial/status/hourly/duration fields are rejected; stock is consumed once', { total: first.total, stock_after_replay: stockAfterReplay })

  const createDeleteId = '45454545-4545-4545-8545-454545454545'
  const createDeletePayload = { ...payload, id: createDeleteId, date: '2026-11-18', adults: 1, resource_key: null, resource_name: null, resource_type: null, extras: [{ inventory_item_id: stockId, name: 'Extra', quantity: 1, unit_price: 5 }] }
  const createDelete = await add(createDeletePayload)
  const deleteCreate = (await sqlClient.query('select public.delete_pool_day_use($1,$2,$3) as result', [createDeleteId, lodge, 'delete-create-receipt'])).rows[0].result
  const stockBeforeDeletedReplay = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const deletedCreateReplay = await add(createDeletePayload)
  const stockAfterDeletedReplay = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const resurrectedCount = Number((await sqlClient.query('select count(*) from public.pool_day_use where id=$1', [createDeleteId])).rows[0].count)
  let deletedCreateChangedRejected = false
  try { await add({ ...createDeletePayload, adults: 2 }) } catch (error) { deletedCreateChangedRejected = /different request/i.test(error.message) }
  if (!createDelete.success || deletedCreateReplay.deleted !== true || deletedCreateReplay.idempotent !== true || stockAfterDeletedReplay !== stockBeforeDeletedReplay || resurrectedCount !== 0 || !deletedCreateChangedRejected) throw new Error(`Create replay after delete was not immutable: ${JSON.stringify({ createDelete, deletedCreateReplay, stockBeforeDeletedReplay, stockAfterDeletedReplay, resurrectedCount, deletedCreateChangedRejected })}`)
  record('exact create replay after deletion returns the tombstone and cannot recreate the entry or consume stock', { deleted: deletedCreateReplay.deleted, resurrected_entries: resurrectedCount, stock_before_replay: stockBeforeDeletedReplay, stock_after_replay: stockAfterDeletedReplay })

  // The saved activity key is the canonical capacity identity, including
  // callers that still submit only the saved activity name.
  const capacityScenarios = [
    { date: '2026-11-19', firstKey: 'activity', secondKey: null, secondName: 'Activity' },
    { date: '2026-11-20', firstKey: null, firstName: 'Activity', secondKey: 'activity' }
  ]
  for (const [index, scenario] of capacityScenarios.entries()) {
    const firstId = `56565656-5656-4565-8565-56565656556${index}`
    const secondId = `67676767-6767-4676-8676-67676767676${index}`
    const firstEntry = await add({ ...payload, id: firstId, date: scenario.date, adults: 1, resource_key: null, resource_name: null, resource_type: null, template_key: scenario.firstKey, template_name: scenario.firstName || 'Activity', extras: [] })
    let secondRejected = false
    try { await add({ ...payload, id: secondId, date: scenario.date, adults: 2, resource_key: null, resource_name: null, resource_type: null, template_key: scenario.secondKey, template_name: scenario.secondName || 'Activity', extras: [] }) } catch (error) { secondRejected = /capacity|slot|session/i.test(error.message) }
    if (!firstEntry.success || !secondRejected) throw new Error(`Mixed saved activity identity did not enforce capacity: ${JSON.stringify({ scenario, firstEntry, secondRejected })}`)
  }
  const mixedRaceDate = '2026-11-21'
  const mixedRace = await Promise.all([
    { id: '78787878-7878-4787-8787-787878787871', template_key: 'activity', template_name: 'Activity' },
    { id: '78787878-7878-4787-8787-787878787872', template_key: null, template_name: 'Activity' }
  ].map(async (entry) => {
    try { return { status: 'fulfilled', value: await add({ ...payload, ...entry, date: mixedRaceDate, adults: 2, resource_key: null, resource_name: null, resource_type: null, extras: [] }) } }
    catch (error) { return { status: 'rejected', message: error.message } }
  }))
  if (mixedRace.filter(result => result.status === 'fulfilled').length !== 1) throw new Error(`Concurrent mixed keyed/name-only capacity writes did not elect one winner: ${JSON.stringify(mixedRace)}`)
  const independentActivity = await add({ ...payload, id: '89898989-8989-4898-8989-898989898989', date: mixedRaceDate, adults: 2, template_key: 'other-activity', template_name: 'Other Activity', resource_key: null, resource_name: null, resource_type: null, extras: [] })
  if (!independentActivity.success) throw new Error('A distinct saved activity incorrectly shared another activity capacity identity')
  record('saved template identity merges name-only and keyed capacity across both orderings and concurrency while distinct activities remain independent', { orderings: capacityScenarios.length, concurrent_mixed_winners: 1, distinct_activity: 'accepted' })

  const stockBeforeRollback = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const movesBeforeRollback = Number((await sqlClient.query('select count(*) from public.inventory_movements where item_id=$1', [stockId])).rows[0].count)
  let stockFailureRejected = false
  const overStockId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  try { await add({ ...payload, id: overStockId, date: '2026-11-16', adults: 1, extras: [{ inventory_item_id: stockId, name: 'Extra', quantity: 99, unit_price: 5 }] }) } catch (error) { stockFailureRejected = /Not enough stock/i.test(error.message) }
  const stockAfterRollback = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const movesAfterRollback = Number((await sqlClient.query('select count(*) from public.inventory_movements where item_id=$1', [stockId])).rows[0].count)
  const entryAfterRollback = Number((await sqlClient.query('select count(*) from public.pool_day_use where id=$1', [overStockId])).rows[0].count)
  if (!stockFailureRejected || stockAfterRollback !== stockBeforeRollback || movesAfterRollback !== movesBeforeRollback || entryAfterRollback !== 0) throw new Error('Insufficient-stock failure did not roll back stock, movement and entry atomically')
  record('insufficient stock rolls back the movement and Day Use entry atomically', { stock_before: stockBeforeRollback, stock_after: stockAfterRollback, movements_before: movesBeforeRollback, movements_after: movesAfterRollback })

  // Concurrent same-key retries must serialize before the initial row lookup.
  const concurrentId = '55555555-5555-4555-8555-555555555555'
  const samePayload = { ...payload, id: concurrentId, date: '2026-11-11', adults: 1, resource_key: null, resource_name: null, resource_type: null }
  const concurrentAdd = async () => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return (await client.query('select public.add_pool_day_use($1::jsonb) as result', [JSON.stringify(samePayload)])).rows[0].result }
    finally { await client.end() }
  }
  const results = await Promise.all([concurrentAdd(), concurrentAdd()])
  if (results.filter((result) => result.idempotent === true).length !== 1) throw new Error(`Concurrent same-key replay did not return one receipt: ${JSON.stringify(results)}`)
  record('concurrent same-operation retries return one commit plus one exact replay', { results })

  const replayDeleteId = '5a5a5a5a-5a5a-45a5-85a5-5a5a5a5a5a5a'
  const replayDeletePayload = { ...payload, id: replayDeleteId, date: '2026-11-17', adults: 1, resource_key: null, resource_name: null, resource_type: null, extras: [{ inventory_item_id: stockId, name: 'Extra', quantity: 1, unit_price: 5 }] }
  const replayDeleteCreated = await add(replayDeletePayload)
  const replayDeleteStockBefore = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const replayDeleteReplay = async () => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return (await client.query('select public.add_pool_day_use($1::jsonb) as result', [JSON.stringify(replayDeletePayload)])).rows[0].result }
    finally { await client.end() }
  }
  const replayDeleteDelete = async () => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return (await client.query('select public.delete_pool_day_use($1,$2,$3) as result', [replayDeleteId, lodge, 'delete-replay-race'])).rows[0].result }
    finally { await client.end() }
  }
  const replayDeleteRace = await Promise.all([replayDeleteReplay(), replayDeleteDelete()].map(p => p.then(value => ({ status: 'fulfilled', value }), error => ({ status: 'rejected', message: error.message }))))
  const replayDeleteStockAfter = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const replayDeleteRowsAfter = Number((await sqlClient.query('select count(*) from public.pool_day_use where id=$1', [replayDeleteId])).rows[0].count)
  const replayDeleteReceipt = (await sqlClient.query('select deleted_at is not null as deleted from public.day_use_create_receipts where lodge_id=$1 and entry_id=$2', [lodge, replayDeleteId])).rows[0]
  const replayDeleteMovements = (await sqlClient.query("select movement_type, count(*)::integer as count from public.inventory_movements where reference_type='pool_day_use' and reference_id=$1 group by movement_type order by movement_type", [replayDeleteId])).rows
  if (!replayDeleteCreated.success || replayDeleteRace.some(result => result.status !== 'fulfilled') || replayDeleteRowsAfter !== 0 || replayDeleteReceipt?.deleted !== true || replayDeleteStockAfter !== replayDeleteStockBefore + 1 || replayDeleteMovements.length !== 2 || replayDeleteMovements.some(row => Number(row.count) !== 1)) throw new Error(`Concurrent replay/delete did not preserve one deletion and one stock reversal: ${JSON.stringify({ replayDeleteCreated, replayDeleteRace, replayDeleteRowsAfter, replayDeleteReceipt, replayDeleteStockBefore, replayDeleteStockAfter, replayDeleteMovements })}`)
  record('concurrent exact create replay and delete serialize to one tombstone with no resurrection and one stock reversal', { outcomes: replayDeleteRace.map(result => result.status), remaining_entries: replayDeleteRowsAfter, deleted_receipt: replayDeleteReceipt.deleted, stock_before_race: replayDeleteStockBefore, stock_after_race: replayDeleteStockAfter, movements: replayDeleteMovements })
  const updatePayload = { id: concurrentId, lodge_id: lodge, idempotency_key: 'update-receipt-1', expected_updated_at: null, status: 'cancelled' }
  const updateFirst = (await sqlClient.query('select public.update_pool_day_use($1::jsonb) as result', [JSON.stringify(updatePayload)])).rows[0].result
  const updateReplay = (await sqlClient.query('select public.update_pool_day_use($1::jsonb) as result', [JSON.stringify(updatePayload)])).rows[0].result
  let updateReuseRejected = false
  try { await sqlClient.query('select public.update_pool_day_use($1::jsonb) as result', [JSON.stringify({ ...updatePayload, status: 'reserved' })]) } catch (error) { updateReuseRejected = /different details/i.test(error.message) }
  const statusAfterChangedUpdate = (await sqlClient.query('select status from public.pool_day_use where id=$1', [concurrentId])).rows[0].status
  if (JSON.stringify(updateFirst) !== JSON.stringify(updateReplay) || !updateReuseRejected || statusAfterChangedUpdate !== 'cancelled') throw new Error('Update receipt replay or changed-operation rejection failed')
  record('update replay returns the original receipt and changed operation-key reuse is rejected')

  const originalTemplates = (await sqlClient.query('select templates from public.day_use_config where lodge_id=$1', [lodge])).rows[0].templates
  const closureCases = [
    { closed_dates: ['2026-11-11'] }, { season_start: '2026-11-12' },
    { season_end: '2026-11-10' }, { operating_days: [] }, { operating_days: [0] }, { archived: true }
  ]
  for (const [index, rules] of closureCases.entries()) {
    await sqlClient.query('update public.day_use_config set templates=$2::jsonb where lodge_id=$1', [lodge, JSON.stringify([{ ...originalTemplates[0], ...rules }])])
    let rejected = false
    try { await sqlClient.query('select public.update_pool_day_use($1::jsonb)', [JSON.stringify({ ...updatePayload, idempotency_key: `reopen-closed-${index}`, status: 'reserved' })]) } catch (error) { rejected = /closed|only available|ended|archived/i.test(error.message) }
    const row = (await sqlClient.query('select status from public.pool_day_use where id=$1', [concurrentId])).rows[0]
    if (!rejected || row.status !== 'cancelled') throw new Error(`Reopening bypassed current rules: ${JSON.stringify(rules)}`)
  }
  await sqlClient.query('update public.day_use_config set templates=$2::jsonb where lodge_id=$1', [lodge, JSON.stringify(originalTemplates)])
  record('reopening respects current closed dates, seasons, operating days and archive rules without changing the cancelled entry', { rejected_rule_variants: closureCases.length })

  const exposedHelpers = (await sqlClient.query(`select p.oid::regprocedure::text as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname like 'app_day_use_%' or p.proname in ('app_check_shared_resource_window','app_guard_day_use_resource_catalogue_update','app_guard_day_use_shared_resource','app_guard_event_shared_resource','app_reconcile_event_shared_resources'))
    and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))`)).rows
  if (exposedHelpers.length) throw new Error(`Internal helper functions exposed to clients: ${JSON.stringify(exposedHelpers)}`)
  const rpcGrants = (await sqlClient.query("select has_function_privilege('anon','public.update_pool_day_use(jsonb)','execute') as allowed")).rows[0]
  if (!rpcGrants.allowed) throw new Error('Desktop session cannot execute the guarded update RPC')
  record('internal Day Use and shared-resource helpers are not executable by client roles; guarded desktop RPC remains granted')

  let missingActivityRejected = false
  try { await add({ ...payload, id: '12121212-3434-4567-8989-121212121212', template_key: 'removed-activity', extras: [] }) } catch (error) { missingActivityRejected = error.code === '23503' }
  if (!missingActivityRejected) throw new Error('A missing saved activity key bypassed its saved authority')
  record('a removed saved activity key fails closed instead of inheriting a matching name or becoming an unrestricted one-off')

  // Hold a catalogue edit open. The create must wait for its commit and then
  // enforce the new closure, rather than admitting from an old rule snapshot.
  const ruleWriter = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
  const ruleReader = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
  await ruleWriter.connect(); await ruleReader.connect()
  try {
    await ruleWriter.query('begin')
    await ruleWriter.query('update public.day_use_config set templates=$2::jsonb where lodge_id=$1', [lodge, JSON.stringify([{ ...originalTemplates[0], closed_dates: ['2026-11-17'] }])])
    await ruleReader.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false)", [lodge])
    const blockedCreate = ruleReader.query('select public.add_pool_day_use($1::jsonb)', [JSON.stringify({ ...payload, id: '13131313-3434-4567-8989-121212121212', date: '2026-11-17', extras: [], resource_key: null })])
      .then(() => ({ accepted: true }), error => ({ accepted: false, error }))
    const deadline = Date.now() + 10000
    let waitedForRules = false
    while (Date.now() < deadline) {
      const waiting = (await sqlClient.query('select wait_event_type from pg_stat_activity where pid=$1', [ruleReader.processID])).rows[0]
      if (waiting?.wait_event_type === 'Lock') { waitedForRules = true; break }
      await delay(25)
    }
    await ruleWriter.query('commit')
    const outcome = await blockedCreate
    if (!waitedForRules || outcome.accepted || !/closed/i.test(outcome.error?.message || '')) throw new Error('Create did not serialize with current setup rules')
  } finally { await ruleWriter.query('rollback').catch(() => {}); await ruleWriter.end(); await ruleReader.end() }
  await sqlClient.query('update public.day_use_config set templates=$2::jsonb where lodge_id=$1', [lodge, JSON.stringify(originalTemplates)])
  record('create waits for a concurrent activity-rule edit and enforces the committed closure')

  let noTimeRejected = false
  try { await add({ ...payload, id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', date: '2026-11-11', adults: 1, start_time: null, end_time: null, duration_hours: 0, resource_key: 'shared-asset' }) } catch (error) { noTimeRejected = /start time and activity duration/i.test(error.message) }
  if (!noTimeRejected) throw new Error('Resource assignment without a window was not rejected')

  // Cancellation releases the slot. A remaining entry plus two concurrent
  // requests contend for the final place.
  const busy = '66666666-6666-4666-8666-666666666666'
  const cancelResult = await sqlClient.query('select public.update_pool_day_use($1::jsonb) as result', [JSON.stringify({ id, lodge_id: lodge, idempotency_key: 'cancel-1', expected_updated_at: null, status: 'cancelled' })])
  if (!cancelResult.rows[0].result.success) throw new Error('Cancellation failed')
  const busyPayload = { ...payload, id: busy, date: '2026-11-10', adults: 1, extras: [], resource_key: null, resource_name: null, resource_type: null }
  await add(busyPayload)
  const contenderIds = ['77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888']
  const concurrent = await Promise.all(contenderIds.map(async (newId) => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return await client.query('select public.add_pool_day_use($1::jsonb) as result', [JSON.stringify({ ...payload, id: newId, adults: 1, extras: [], resource_key: null, resource_name: null, resource_type: null })]) }
    finally { await client.end() }
  }).map((promise) => promise.then((result) => ({ status: 'fulfilled', result: result.rows[0].result }), (error) => ({ status: 'rejected', error }))))
  if (concurrent.filter((item) => item.status === 'fulfilled').length !== 1) throw new Error('Two concurrent requests both won the last session place')
  record('concurrent last-place create yields one winner', { outcomes: concurrent.map((item) => item.status) })

  // Resource requests are exclusive and cross-check both business surfaces.
  const eventId = '99999999-9999-4999-8999-999999999999'
  const overlapEventId = '99999999-9999-4999-8999-999999999998'
  const resourceHold = await add({ ...payload, id: 'abababab-1111-4222-8333-444444444444', date: '2026-11-13', adults: 1, extras: [], resource_key: 'shared-asset' })
  if (!resourceHold.success) throw new Error('Could not create the live Day Use resource hold for cross-surface checks')
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6),($7,$2,$3,$4,$8,$9)', [eventId,lodge,'reserved','2026-11-13','12:00','13:00',overlapEventId,'11:00','12:00'])
  let eventResourceConflict = false
  let eventConflictMessage = ''
  try { await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,overlapEventId,'shared-asset','Shared Asset','2026-11-13T11:00:00+02:00','2026-11-13T12:00:00+02:00']) } catch (error) { eventConflictMessage = error.message; eventResourceConflict = /already requested/i.test(error.message) }
  if (!eventResourceConflict) throw new Error(`Lodge Event did not detect the overlapping Day Use resource: ${eventConflictMessage || 'no error returned'}`)
  let dayUseResourceConflict = false
  try { await add({ ...payload, id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', date: '2026-11-13', adults: 1, extras: [], resource_key: 'shared-asset', resource_name: 'Shared Asset' }) } catch (error) { dayUseResourceConflict = /already allocated|already requested/i.test(error.message) }
  if (!dayUseResourceConflict) throw new Error('Day Use did not detect the overlapping event resource')
  await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,eventId,'shared-asset','Shared Asset','2026-11-13T12:00:00+02:00','2026-11-13T13:00:00+02:00'])
  record('shared resource trigger rejects overlap across surfaces and permits adjacent intervals', { day_use_overlap: 'rejected', adjacent_event_interval: 'accepted' })

  const extensionBlockerId = 'acacacac-1111-4222-8333-444444444444'
  const extensionBlocker = await add({ ...payload, id: extensionBlockerId, date: '2026-11-13', adults: 1, extras: [], resource_key: 'shared-asset', resource_name: 'Shared Asset', start_time: '13:00', end_time: '14:00' })
  let endExtensionRejected = false
  try { await sqlClient.query("update public.conference_bookings set end_time='14:00' where id=$1", [eventId]) } catch (error) { endExtensionRejected = /already requested/i.test(error.message) }
  const allocationAfterRejectedExtension = (await sqlClient.query("select to_char(start_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as start_at, to_char(end_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as end_at from public.event_booking_resources where event_booking_id=$1", [eventId])).rows[0]
  if (!extensionBlocker.success || !endExtensionRejected || allocationAfterRejectedExtension.end_at !== '2026-11-13T13:00:00') throw new Error(`Event resource extension did not fail atomically at the full event span: ${JSON.stringify({ extensionBlocker, endExtensionRejected, allocationAfterRejectedExtension })}`)
  await sqlClient.query('select public.delete_pool_day_use($1,$2,$3)', [extensionBlockerId, lodge, 'delete-extension-blocker'])
  await sqlClient.query("update public.conference_bookings set end_time='14:00' where id=$1", [eventId])
  let allocationAfterExtension = (await sqlClient.query("select to_char(start_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as start_at, to_char(end_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as end_at from public.event_booking_resources where event_booking_id=$1", [eventId])).rows[0]
  if (allocationAfterExtension.end_at !== '2026-11-13T14:00:00') throw new Error(`Event resource did not extend with the whole event: ${JSON.stringify(allocationAfterExtension)}`)
  await sqlClient.query("update public.conference_bookings set start_time='12:30', end_time='13:30' where id=$1", [eventId])
  allocationAfterExtension = (await sqlClient.query("select to_char(start_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as start_at, to_char(end_at at time zone 'Africa/Gaborone','YYYY-MM-DD\"T\"HH24:MI:SS') as end_at from public.event_booking_resources where event_booking_id=$1", [eventId])).rows[0]
  if (allocationAfterExtension.start_at !== '2026-11-13T12:30:00' || allocationAfterExtension.end_at !== '2026-11-13T13:30:00') throw new Error(`Event resource did not follow changed start and end times: ${JSON.stringify(allocationAfterExtension)}`)
  record('event resource allocations follow the whole event span; conflicting extension fails atomically and later extension/start changes reconcile', { extension_conflict: 'rejected', end_extension: 'reconciled', start_and_shrink: 'reconciled' })

  const windowPolicyEventId = 'b3b3b3b3-1111-4222-8333-444444444444'
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)', [windowPolicyEventId,lodge,'reserved','2026-11-24','10:00','12:00'])
  const mismatchedEventWindows = [
    ['undersized', 'b1b1b1b1-1111-4222-8333-444444444444', 'independent-undersized', '2026-11-24T10:00:00+02:00', '2026-11-24T11:00:00+02:00'],
    ['oversized', 'b2b2b2b2-1111-4222-8333-444444444444', 'independent-oversized', '2026-11-24T09:00:00+02:00', '2026-11-24T12:00:00+02:00'],
    ['shifted-date', 'b4b4b4b4-1111-4222-8333-444444444444', 'independent-date-shift', '2026-11-25T10:00:00+02:00', '2026-11-25T12:00:00+02:00']
  ]
  const mismatchedWindowOutcomes = []
  for (const [label, eventId, resourceKey, startAt, endAt] of mismatchedEventWindows) {
    await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)', [eventId,lodge,'reserved','2026-11-24','10:00','12:00'])
    await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,eventId,resourceKey,'Independent Window Fixture',startAt,endAt])
    const saved = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [eventId])).rows[0]
    const expectedStart = startAt.slice(0, 19)
    const expectedEnd = endAt.slice(0, 19)
    mismatchedWindowOutcomes.push({ label, mode: saved.allocation_window_mode, window_preserved: saved.start_at === expectedStart && saved.end_at === expectedEnd })
  }
  if (mismatchedWindowOutcomes.some(outcome => outcome.mode !== 'independent' || !outcome.window_preserved)) throw new Error(`Explicit independent event windows were not preserved as entered: ${JSON.stringify(mismatchedWindowOutcomes)}`)
  const independentWindowEventId = mismatchedEventWindows[0][1]
  await sqlClient.query("update public.conference_bookings set end_time='14:00' where id=$1", [independentWindowEventId])
  let independentWindow = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [independentWindowEventId])).rows[0]
  if (independentWindow.start_at !== '2026-11-24T10:00:00' || independentWindow.end_at !== '2026-11-24T11:00:00') throw new Error(`End-only event extension widened an independent allocation: ${JSON.stringify(independentWindow)}`)
  await sqlClient.query("update public.conference_bookings set start_time='11:00' where id=$1", [independentWindowEventId])
  independentWindow = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [independentWindowEventId])).rows[0]
  if (independentWindow.start_at !== '2026-11-24T11:00:00' || independentWindow.end_at !== '2026-11-24T12:00:00') throw new Error(`Independent allocation did not move with the event start while preserving duration: ${JSON.stringify(independentWindow)}`)
  await sqlClient.query("update public.event_booking_resources set start_at='2026-11-25T10:00:00+02:00', end_at='2026-11-25T11:00:00+02:00' where event_booking_id=$1", [independentWindowEventId])
  independentWindow = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [independentWindowEventId])).rows[0]
  if (independentWindow.allocation_window_mode !== 'independent' || independentWindow.start_at !== '2026-11-25T10:00:00' || independentWindow.end_at !== '2026-11-25T11:00:00') throw new Error(`Direct independent resource-window update was not preserved: ${JSON.stringify(independentWindow)}`)
  await sqlClient.query("update public.conference_bookings set booking_date='2026-11-25' where id=$1", [independentWindowEventId])
  independentWindow = (await sqlClient.query('select allocation_window_mode, to_char(start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as start_at, to_char(end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as end_at from public.event_booking_resources where event_booking_id=$1', [independentWindowEventId])).rows[0]
  if (independentWindow.allocation_window_mode !== 'independent' || independentWindow.start_at !== '2026-11-26T10:00:00' || independentWindow.end_at !== '2026-11-26T11:00:00') throw new Error(`Independent allocation did not move with the event date while preserving duration: ${JSON.stringify(independentWindow)}`)
  await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,windowPolicyEventId,'whole-event-window','Whole Event Window Fixture','2026-11-24T10:00:00+02:00','2026-11-24T12:00:00+02:00'])
  const directWindowUpdates = [
    ['partial-end', "update public.event_booking_resources set end_at='2026-11-24T11:00:00+02:00' where event_booking_id=$1", 'whole-event resource'],
    ['shifted-date', "update public.event_booking_resources set start_at='2026-11-25T10:00:00+02:00', end_at='2026-11-25T12:00:00+02:00' where event_booking_id=$1", 'whole-event resource']
  ]
  const directWindowUpdateOutcomes = []
  for (const [label, query, message] of directWindowUpdates) {
    let rejected = false
    try { await sqlClient.query(query, [windowPolicyEventId]) }
    catch (error) { rejected = error.code === '22023' && error.message.toLowerCase().includes(message) }
    directWindowUpdateOutcomes.push({ label, rejected })
  }
  if (directWindowUpdateOutcomes.some(outcome => !outcome.rejected)) throw new Error(`Direct resource allocation update bypassed the whole-event policy: ${JSON.stringify(directWindowUpdateOutcomes)}`)
  let modeOnlyWholeEventRejected = false
  try { await sqlClient.query("update public.event_booking_resources set allocation_window_mode='whole_event' where event_booking_id=$1", [mismatchedEventWindows[0][1]]) }
  catch (error) { modeOnlyWholeEventRejected = error.code === '22023' && error.message.toLowerCase().includes('whole-event resource') }
  if (!modeOnlyWholeEventRejected) throw new Error('Changing only allocation_window_mode bypassed whole-event window validation')
  record('event RPC explicit windows preserve independent timing; whole-event direct updates fail closed and event start changes shift independent windows without changing duration', { independent_windows: mismatchedWindowOutcomes, independent_end_extension: 'preserved', independent_start_shift: 'relative window moved', whole_event_mismatched_updates: directWindowUpdateOutcomes, mode_only_whole_event_rejected: modeOnlyWholeEventRejected, full_span: 'accepted' })

  const eventEditRaceId = 'aeaeaeae-1111-4222-8333-444444444444'
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)', [eventEditRaceId,lodge,'reserved','2026-11-26','10:00','12:00'])
  await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,eventEditRaceId,'event-edit-race','Event Edit Race Fixture','2026-11-26T10:00:00+02:00','2026-11-26T12:00:00+02:00'])
  const extendEvent = async () => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return await client.query("update public.conference_bookings set end_time='14:00' where id=$1", [eventEditRaceId]) }
    finally { await client.end() }
  }
  const allocateAfterEvent = () => add({ ...payload, id: 'afafafaf-1111-4222-8333-444444444444', date: '2026-11-26', adults: 1, extras: [], resource_key: 'event-edit-race', resource_name: 'Event Edit Race Fixture', start_time: '12:00', end_time: '14:00', duration_hours: 2 })
  const eventAllocationRace = await Promise.all([extendEvent(), allocateAfterEvent()].map(p => p.then(value => ({ status: 'fulfilled', value }), error => ({ status: 'rejected', message: error.message }))))
  const eventRaceState = (await sqlClient.query('select event.end_time, to_char(allocation.start_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as resource_start, to_char(allocation.end_at at time zone \'Africa/Gaborone\',\'YYYY-MM-DD\"T\"HH24:MI:SS\') as resource_end from public.conference_bookings event join public.event_booking_resources allocation on allocation.event_booking_id=event.id where event.id=$1', [eventEditRaceId])).rows[0]
  const eventEditWon = eventRaceState.end_time === '14:00:00'
  const dayUseAllocationWon = Number((await sqlClient.query("select count(*) from public.pool_day_use where id='afafafaf-1111-4222-8333-444444444444'")).rows[0].count) === 1
  if (eventAllocationRace.filter(outcome => outcome.status === 'fulfilled').length !== 1 || eventEditWon === dayUseAllocationWon || eventEditWon && eventRaceState.resource_end !== '2026-11-26T14:00:00' || !eventEditWon && eventRaceState.resource_end !== '2026-11-26T12:00:00') throw new Error(`Concurrent event edit/allocation did not preserve one canonical window: ${JSON.stringify({ eventAllocationRace: eventAllocationRace.map(outcome => outcome.status), eventRaceState, eventEditWon, dayUseAllocationWon })}`)
  record('concurrent event edit and overlapping Day Use allocation serialize under the shared resource lock', { outcomes: eventAllocationRace.map(outcome => outcome.status), event_edit_won: eventEditWon, day_use_allocation_won: dayUseAllocationWon, event_resource_end: eventRaceState.resource_end })

  let overlapDayUseConflict = false
  try { await add({ ...payload, id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', date: '2026-11-13', adults: 1, extras: [], start_time: '12:00', end_time: '13:00', resource_key: 'shared-asset' }) } catch (error) { overlapDayUseConflict = /already allocated/i.test(error.message) }
  if (!overlapDayUseConflict) throw new Error('Day Use did not detect the overlapping Lodge Event resource')

  let rescheduleConflict = false
  try { await sqlClient.query("update public.conference_bookings set start_time='11:00', end_time='12:00' where id=$1", [eventId]) } catch (error) { rescheduleConflict = /already requested/i.test(error.message) }
  if (!rescheduleConflict) throw new Error('Rescheduling a Lodge Event onto a Day Use resource window was not blocked')
  await sqlClient.query("update public.conference_bookings set status='cancelled' where id=$1", [eventId])
  const dayUseAfterEventCancel = await add({ ...payload, id: 'cccccccc-1111-4222-8333-444444444444', date: '2026-11-13', adults: 1, extras: [], start_time: '12:00', end_time: '13:00', resource_key: 'shared-asset' })
  if (!dayUseAfterEventCancel.success) throw new Error('A cancelled event did not release its shared resource')
  let reactivationConflict = false
  try { await sqlClient.query("update public.conference_bookings set status='reserved' where id=$1", [eventId]) } catch (error) { reactivationConflict = /already requested/i.test(error.message) }
  if (!reactivationConflict) throw new Error('Reactivating a conflicting Lodge Event was not blocked')
  const eventStatusAfterRejectedReactivate = (await sqlClient.query('select status from public.conference_bookings where id=$1', [eventId])).rows[0].status
  if (eventStatusAfterRejectedReactivate !== 'cancelled') throw new Error('A rejected event reactivation did not roll back the status change')
  record('event reschedule conflict, cancellation release and conflicting reactivation are enforced', { reschedule: 'rejected', cancellation: 'released', reactivation: 'rejected atomically' })

  // An event allocation and a Day Use request start together on the same
  // resource/window. Exactly one writer may acquire the shared identity lock.
  const raceEventId = '99999999-9999-4999-8999-999999999997'
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)', [raceEventId,lodge,'reserved','2026-11-14','10:00','11:00'])
  const eventResourceRace = async () => {
    const client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', connectionTimeoutMillis: 5000 })
    await client.connect()
    await client.query("select set_config('test.lodge_id',$1,false), set_config('test.role','manager',false), set_config('test.user_id',$2,false)", [lodge, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    try { return await client.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,resource_name_snapshot,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,$6,1,true)', [lodge,raceEventId,'shared-asset','Shared Asset','2026-11-14T10:00:00+02:00','2026-11-14T11:00:00+02:00']) }
    finally { await client.end() }
  }
  const dayUseResourceRace = () => add({ ...payload, id: 'dddddddd-1111-4222-8333-444444444444', date: '2026-11-14', adults: 1, extras: [], start_time: '10:00', end_time: '11:00', resource_key: 'shared-asset' })
  const race = await Promise.all([eventResourceRace(), dayUseResourceRace()].map(p => p.then(value => ({ status: 'fulfilled', value }), error => ({ status: 'rejected', message: error.message }))))
  if (race.filter(result => result.status === 'fulfilled').length !== 1) throw new Error(`Cross-surface resource race did not produce exactly one winner: ${JSON.stringify(race)}`)
  record('concurrent Lodge Event and Day Use writers yield exactly one shared-resource winner', { outcomes: race.map(result => result.status) })

  let unknownResourceRejected = false
  try { await add({ ...payload, id: 'eeeeeeee-1111-4222-8333-444444444444', date: '2026-11-15', adults: 1, extras: [], resource_key: 'not-configured' }) } catch (error) { unknownResourceRejected = error.code === '23503' }
  if (!unknownResourceRejected) throw new Error('An allocation using an unconfigured resource key was not rejected')
  let activeResourceRemovalRejected = false
  try { await sqlClient.query("update public.day_use_config set resources='[]'::jsonb where lodge_id=$1", [lodge]) } catch (error) { activeResourceRemovalRejected = error.code === '23503' }
  if (!activeResourceRemovalRejected) throw new Error('Removing a resource with active allocations was not rejected')
  record('resource identity must exist in the shared lodge catalogue and active allocations block its removal')

  // Isolation by lodge uses the same stable key without crossing tenants.
  await auth(lodge2)
  await sqlClient.query('insert into public.day_use_config(lodge_id,templates,resources) values($1,$2::jsonb,$3::jsonb)', [lodge2, JSON.stringify([{ key: 'activity', name: 'Activity', capacity_per_slot: 0, max_participants: 0 }]), JSON.stringify([{ key: 'shared-asset', name: 'Shared Asset', type: 'equipment' }])])
  const isolated = await add({ ...payload, id: 'cccccccc-dddd-4eee-8fff-000000000000', lodge_id: lodge2, adults: 1, extras: [], resource_key: 'shared-asset' })
  if (!isolated.success) throw new Error('Same-key resource in another lodge was not isolated')
  record('shared resource identity is lodge scoped', { second_lodge: lodge2 })

  await auth(lodge, 'viewer')
  let roleRejected = false
  try { await add({ ...payload, id: 'dddddddd-eeee-4fff-8000-111111111111' }) } catch (error) { roleRejected = error.code === '42501' }
  if (!roleRejected) throw new Error('Unauthorized role was allowed to create Day Use')
  await auth(lodge)
  let crossLodgeRejected = false
  try { await add({ ...payload, id: 'eeeeeeee-ffff-4000-8111-222222222222', lodge_id: lodge2 }) } catch (error) { crossLodgeRejected = error.code === '42501' }
  if (!crossLodgeRejected) throw new Error('Cross-lodge create was not rejected')
  record('role and lodge scope guards reject unauthorized and cross-lodge creates')

  const deletePayload = { id: id, lodge_id: lodge, p_idempotency_key: 'delete-dayuse-1' }
  // Existing function signature accepts the stable operation key as a third argument.
  const removed = (await sqlClient.query('select public.delete_pool_day_use($1,$2,$3) as result', [id, lodge, 'delete-dayuse-1'])).rows[0].result
  const removedAgain = (await sqlClient.query('select public.delete_pool_day_use($1,$2,$3) as result', [id, lodge, 'delete-dayuse-1'])).rows[0].result
  const stockAfterDelete = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  if (!removed.success || JSON.stringify(removed) !== JSON.stringify(removedAgain) || stockAfterDelete !== 6) throw new Error(`Delete receipt or cancellation stock policy failed: ${JSON.stringify({ removed, removedAgain, stockAfterDelete })}`)
  const reversibleId = 'abababab-cdcd-4efe-8a8a-121212121212'
  const activeForDelete = await add({ ...payload, id: reversibleId, date: '2026-11-12', adults: 1, resource_key: null, resource_name: null, resource_type: null, extras: [{ inventory_item_id: stockId, name: 'Extra', quantity: 1, unit_price: 5 }] })
  await sqlClient.query('update public.inventory_items set latest_unit_cost=19 where id=$1', [stockId])
  const activeDelete = (await sqlClient.query('select public.delete_pool_day_use($1,$2,$3) as result', [reversibleId, lodge, 'delete-dayuse-active-1'])).rows[0].result
  const activeDeleteAgain = (await sqlClient.query('select public.delete_pool_day_use($1,$2,$3) as result', [reversibleId, lodge, 'delete-dayuse-active-1'])).rows[0].result
  const stockAfterActiveDelete = Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1', [stockId])).rows[0].current_stock)
  const reversal = (await sqlClient.query("select quantity, unit_cost, total_cost from public.inventory_movements where reference_type='pool_day_use' and reference_id=$1 and movement_type='day_use_reversal'", [reversibleId])).rows
  if (reversal.length !== 1 || Number(reversal[0].unit_cost) !== 7.25 || Math.abs(Number(reversal[0].quantity)) !== 1 || Math.abs(Number(reversal[0].total_cost)) !== 7.25) throw new Error(`Reversal did not preserve original inventory cost after catalogue change: ${JSON.stringify(reversal)}`)
  if (!activeForDelete.success || !activeDelete.success || JSON.stringify(activeDelete) !== JSON.stringify(activeDeleteAgain) || stockAfterActiveDelete !== 6) throw new Error(`Active delete receipt did not reverse stock exactly once: ${JSON.stringify({ activeForDelete, activeDelete, activeDeleteAgain, stockAfterActiveDelete })}`)
  record('delete replay returns the receipt; cancelled deletion preserves stock policy and active deletion reverses once at original inventory cost', { stock_after_cancelled_delete: stockAfterDelete, stock_after_active_delete: stockAfterActiveDelete, catalogue_unit_cost: 19, reversed_unit_cost: Number(reversal[0].unit_cost) })


  await (await import('../tests/helpers/day-use-reporting-acceptance.mjs')).run({ client:sqlClient, root, work, lodge, lodge2, record });
  await sqlClient.end()
  writeFileSync(join(work, 'results.json'), JSON.stringify({ nonce, version: JSON.parse(readFileSync(join(work, 'identity.json'), 'utf8')).version, results: logs }, null, 2))
  console.log(JSON.stringify({ evidence: work, results: logs }, null, 2))
} catch (error) {
  logs.push({ status: 'FAIL', error: error.stack || error.message })
  writeFileSync(join(work, 'results.json'), JSON.stringify({ nonce, results: logs }, null, 2))
  console.error(error.stack || error.message)
  process.exitCode = 1
} finally {
  if (started) {
    try {
      if (activeClient) { await activeClient.end().catch(() => {}); activeClient = null }
      const client = await connectReady()
      await client.end()
      const stopped = spawnSync(join(bin, `pg_ctl${suffix}`), ['-D', data, '-m', 'fast', '-w', 'stop'], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 60000 })
      if (stopped.status !== 0) {
        if (direct && direct.exitCode === null) direct.kill()
        throw new Error(`Could not stop verified disposable database: ${stopped.stderr || stopped.error?.message}`)
      }
      started = false
      if (!data.startsWith(work) || existsSync(join(data, 'postmaster.pid'))) throw new Error('Disposable data identity is not safely retired')
      rmSync(data, { recursive: true, force: true })
      writeFileSync(join(work, 'retired.json'), JSON.stringify({ nonce, data, stopped: true, removed: true }, null, 2))
    } catch (error) {
      writeFileSync(join(work, 'cleanup-error.txt'), error.stack || error.message)
      console.error(`Disposable PostgreSQL cleanup needs attention: ${error.message}`)
      process.exitCode = 1
    }
  }
}
