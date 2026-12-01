import dotenv from 'dotenv'

dotenv.config({ path: '.env.disposable.local', quiet: true })
const ref = 'repsrmlomedqrmrdsbga'
if (process.env.LUNA_REMEDIATION_EXPECTED_PROJECT_REF !== ref
  || process.env.LUNA_REMEDIATION_EXPECTED_DATABASE !== 'postgres'
  || process.env.LUNA_REMEDIATION_TARGET_MARKER !== 'LUNA-REMEDIATION-DISPOSABLE-v1'
  || !process.env.SUPABASE_ACCESS_TOKEN) throw new Error('Disposable target guard failed')

const fn = "pg_get_functiondef('public.update_event_payment(uuid,uuid,numeric,text,text,text,uuid)'::regprocedure)"
const query = `select
  (select count(*) from public.luna_remediation_db_marker where singleton is true and marker='LUNA-REMEDIATION-DISPOSABLE-v1' and environment_kind='disposable' and database_name='postgres' and project_ref='repsrmlomedqrmrdsbga' and allow_mutation is true) as marker_rows,
  (select max(version) from supabase_migrations.schema_migrations) as latest_version,
  (select count(*) from supabase_migrations.schema_migrations where version='20261112090000' and name='event_payment_idempotency_before_balance_guard') as correction_rows,
  (position('Payment exceeds the current consolidated event invoice balance' in ${fn}) > position('idempotent' in ${fn})) as guard_after_idempotency`
const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify({ query })
})
const result = await response.json().catch(() => null)
if (!response.ok) throw new Error(`Disposable readback failed (HTTP ${response.status}); details suppressed.`)
console.log('DISPOSABLE_EVENT_PAYMENT_POSTCHECK', JSON.stringify(result?.result || result))
