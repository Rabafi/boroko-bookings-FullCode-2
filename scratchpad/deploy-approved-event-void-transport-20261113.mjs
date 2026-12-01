// Applies ONLY the one-RPC transport permission explicitly approved by the operator.
// It does not select credentials, impersonate an actor, or mutate any payment.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { guardLodgeDisposableQuery } from '../tests/helpers/lodge-management-disposable.mjs'

const disposable = process.argv.includes('--disposable-rollback')
if (!disposable && !process.argv.includes('--approved-production-one-rpc-grant')) throw new Error('Explicit approved production grant flag required')
const ref = disposable ? 'repsrmlomedqrmrdsbga' : 'oicgpknsmtvcsjacymum'
const version = '20261113010000'
const name = 'event_duplicate_void_desktop_transport'
const migration = readFileSync(new URL(`../supabase/migrations/${version}_${name}.sql`, import.meta.url), 'utf8')
const quote = value => `'${value.replaceAll("'", "''")}'`
const body = migration.replace(/^begin;$/m, '').replace(/^commit;$/m, '')
let query = `begin;
select pg_advisory_xact_lock(hashtext('lodge-event-void-transport-migration'));
do $migration_guard$ begin
  if exists(select 1 from supabase_migrations.schema_migrations where version=${quote(version)}
    and (name is distinct from ${quote(name)} or statements is distinct from array[${quote(migration)}]::text[])) then
    raise exception 'Applied migration contents differ; refusing deployment';
  end if;
end $migration_guard$;
${body}
insert into supabase_migrations.schema_migrations(version,name,statements)
values(${quote(version)},${quote(name)},array[${quote(migration)}]::text[])
on conflict(version) do nothing;
select has_function_privilege('anon','public.void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text)','EXECUTE') as desktop_transport_allowed,
       (select max(version) from supabase_migrations.schema_migrations) as latest_migration;
${disposable ? 'rollback;' : 'commit;'}`
if (disposable) query = guardLodgeDisposableQuery(query)
const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST', headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ query }), signal: AbortSignal.timeout(30000)
})
const result = await response.json()
if (!response.ok) throw new Error(`Approved transport deployment failed: ${JSON.stringify(result).slice(0,1000)}`)
const evidence = { checkedAt: new Date().toISOString(), project: ref, version,
  sha256: createHash('sha256').update(migration).digest('hex'), result,
  paymentMutationPerformed: false }
if (!disposable) writeFileSync(new URL('../.tmp/approved-event-void-transport-deployment-20261113.json', import.meta.url), JSON.stringify(evidence,null,2))
console.log(JSON.stringify(evidence,null,2))
