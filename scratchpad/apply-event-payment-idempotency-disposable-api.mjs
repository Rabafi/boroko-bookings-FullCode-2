import dotenv from 'dotenv'
import fs from 'node:fs'

dotenv.config({ path: '.env.disposable.local', quiet: true })

const ref = 'repsrmlomedqrmrdsbga'
const version = '20261112090000'
const name = 'event_payment_idempotency_before_balance_guard'
const marker = 'LUNA-REMEDIATION-DISPOSABLE-v1'
const migration = fs.readFileSync('supabase/migrations/20261112090000_event_payment_idempotency_before_balance_guard.sql', 'utf8')
const token = process.env.SUPABASE_ACCESS_TOKEN
if (!token || process.env.LUNA_REMEDIATION_EXPECTED_PROJECT_REF !== ref
  || process.env.LUNA_REMEDIATION_EXPECTED_DATABASE !== 'postgres'
  || process.env.LUNA_REMEDIATION_TARGET_MARKER !== marker) {
  throw new Error('Disposable target guard failed before any API request.')
}

const migrationDelimiter = '$event_payment_migration$'
if (migration.includes(migrationDelimiter)) throw new Error('Migration delimiter collision; refusing to apply.')
const migrationBody = migration.replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const sql = `begin;
select pg_advisory_xact_lock(hashtextextended('luna-event-payment-idempotency-migration',0));
do $guard$
declare
  v_marker record;
  v_existing record;
  v_latest text;
begin
  if to_regclass('public.luna_remediation_db_marker') is null then raise exception 'Disposable marker table missing'; end if;
  select marker, environment_kind, database_name, project_ref, allow_mutation into v_marker
    from public.luna_remediation_db_marker where singleton is true;
  if not found or v_marker.marker <> '${marker}' or v_marker.environment_kind <> 'disposable'
    or v_marker.database_name <> 'postgres' or v_marker.project_ref <> '${ref}' or v_marker.allow_mutation is distinct from true then
    raise exception 'Disposable database identity or mutation marker mismatch';
  end if;
  select version, name, statements into v_existing from supabase_migrations.schema_migrations where version = '${version}';
  if found then
    if v_existing.name <> '${name}' or v_existing.statements is distinct from array[${migrationDelimiter}${migration}${migrationDelimiter}] then
      raise exception 'Conflicting migration history row';
    end if;
  else
    select version into v_latest from supabase_migrations.schema_migrations order by version desc limit 1;
    if v_latest <> '20261111100000' then raise exception 'Unexpected disposable migration head'; end if;
  end if;
end;
$guard$;
${migrationBody}
insert into supabase_migrations.schema_migrations(version,name,statements)
values ('${version}','${name}',array[${migrationDelimiter}${migration}${migrationDelimiter}])
on conflict (version) do nothing;
commit;`

const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ query: sql })
})
const result = await response.json().catch(() => null)
if (!response.ok) throw new Error(`Disposable migration application failed (HTTP ${response.status}): ${String(result?.message || result?.error || 'database rejected the guarded migration').slice(0, 700)}`)
console.log('DISPOSABLE_EVENT_PAYMENT_MIGRATION_APPLIED', JSON.stringify(result?.result || result))
