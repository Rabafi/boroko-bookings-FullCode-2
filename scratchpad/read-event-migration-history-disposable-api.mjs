import dotenv from 'dotenv'
import fs from 'node:fs'
dotenv.config({ path: '.env.disposable.local', quiet: true })
const ref = 'repsrmlomedqrmrdsbga'
if (process.env.LUNA_REMEDIATION_EXPECTED_PROJECT_REF !== ref || process.env.LUNA_REMEDIATION_EXPECTED_DATABASE !== 'postgres'
  || process.env.LUNA_REMEDIATION_TARGET_MARKER !== 'LUNA-REMEDIATION-DISPOSABLE-v1' || !process.env.SUPABASE_ACCESS_TOKEN) throw new Error('Disposable target guard failed')
const migration = fs.readFileSync('supabase/migrations/20261111090000_event_pricing_and_edit_integrity.sql', 'utf8')
const delimiter = '$stored_event_migration$'
if (migration.includes(delimiter)) throw new Error('Migration comparison delimiter collision')
const query = `select version, name,
  statements[1] = ${delimiter}${migration}${delimiter} as local_matches_applied,
  position('Apply consolidated invoice limits only to new receipts' in statements[1]) > 0 as has_retry_order_comment,
  position('Payment exceeds the current consolidated event invoice balance' in statements[1]) as guard_source_position,
  position('if v_event.status in' in statements[1]) as status_replacement_source_position,
  null::text as stored_source_excerpt
from supabase_migrations.schema_migrations where version='20261111090000'`
const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }) })
const result = await response.json().catch(() => null)
if (!response.ok) throw new Error(`Disposable history read failed (HTTP ${response.status}); details suppressed.`)
console.log('DISPOSABLE_PREVIOUS_MIGRATION_HISTORY', JSON.stringify(result?.result || result))
