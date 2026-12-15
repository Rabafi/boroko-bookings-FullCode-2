/**
 * Source contract for the proposed Day Use server-authority SQL.
 *
 * This is a STATIC check of the proposal file. It proves the proposal says
 * what it is supposed to say; it does NOT prove the SQL is correct or has
 * been applied to any environment. A separate local disposable fixture tests
 * selected cases, which is not live-schema acceptance.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const proposalPath = resolve(ROOT, 'docs/engineering/day-use/proposed/20261111120000_day_use_server_authority.sql')

test('the proposal exists and is deliberately kept out of the migration folder', () => {
  assert.ok(existsSync(proposalPath), 'the proposal file must exist')
  const migrations = readdirSync(resolve(ROOT, 'supabase/migrations'))
  assert.equal(
    migrations.some((name) => name.includes('day_use_server_authority')),
    false,
    'an unapplied proposal must never sit in supabase/migrations where a runner could apply it'
  )
})

test('the proposal is clearly marked as unapplied and unverified', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /NOT APPLIED/)
  assert.match(sql, /NOT VERIFIED AGAINST A LIVE DATABASE/)
  assert.match(sql, /disposable fixture/)
})

test('F01 the writes resolve the lodge and the role from the session', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /create or replace function public\.app_day_use_require_lodge/)
  assert.match(sql, /public\.app_current_lodge_id\(\)/)
  assert.match(sql, /public\.app_current_role\(\)/)
  assert.match(sql, /public\.app_lodge_access\(p_lodge_id\)/)
  assert.match(sql, /errcode = '42501'/)
  // Every mutating Day Use function must call the guard.
  const mutating = sql.match(/create or replace function public\.(add_pool_day_use|update_pool_day_use|delete_pool_day_use)\b[\s\S]*?\$pool_day_use\$;/g) || []
  assert.equal(mutating.length, 3, 'the three mutating functions must be present')
  for (const body of mutating) {
    assert.match(body, /perform public\.app_day_use_require_lodge\(/)
  }
})

test('F06 the slot is locked deterministically, including an empty slot', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /pg_advisory_xact_lock\(/)
  assert.match(sql, /app_day_use_slot_lock_key/)
  assert.match(sql, /app_day_use_slot_booked_guests/)
  // The reopen path must re-check capacity.
  const updateBody = sql.slice(sql.indexOf('create or replace function public.update_pool_day_use'))
  assert.match(updateBody, /cancelled/)
  assert.match(updateBody, /cannot be reopened/)
})

test('F07 the stock movement is a complete contract', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /insert into public\.inventory_movements/)
  assert.match(sql, /movement_type, quantity, unit_cost, total_cost/)
  assert.match(sql, /select current_stock, coalesce\(latest_unit_cost, 0\) into v_stock, v_inventory_unit_cost/)
  assert.match(sql, /select movement\.unit_cost[\s\S]*?movement_type = 'day_use'/)
  assert.match(sql, /Not enough stock for/)
  // The removal path reverses the stock and records the reversal.
  const deleteBody = sql.slice(sql.indexOf('create or replace function public.delete_pool_day_use'))
  assert.match(deleteBody, /day_use_reversal/)
  assert.match(deleteBody, /current_stock = current_stock \+ v_quantity/)
})

test('F08 a replayed create is validated against the original payload', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /create table if not exists public\.day_use_create_receipts/)
  assert.match(sql, /deleted_at timestamptz/)
  assert.match(sql, /request_hash/)
  assert.match(sql, /already used for a different request/)
  assert.match(sql, /Immutable receipts survive deletes/)
  assert.match(sql, /v_create_receipt\.deleted_at is not null/)
  const deleteBody = sql.slice(sql.indexOf('create or replace function public.delete_pool_day_use'))
  assert.match(deleteBody, /insert into public\.day_use_create_receipts[\s\S]*?deleted_at\)/)
  assert.match(sql, /idempotency_key/)
})

test('N03 saved activities canonicalize legacy name-only rows before slot locking and counting', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /v_template_key := coalesce\(nullif\(v_template->>'key', ''\), v_template_key\)/)
  assert.match(sql, /nullif\(btrim\(coalesce\(e\.template_key, ''\)\), ''\) is null[\s\S]*?e\.template_name[\s\S]*?target\.template_name/)
  assert.match(sql, /app_day_use_slot_lock_key\(v_lodge_id, v_template_key, v_template_name, v_start_time\)/)
})

test('N04 whole-event resources follow the event while explicit independent windows are preserved', () => {
  const sql = readFileSync(resolve(ROOT, 'docs/engineering/day-use/proposed/20261111180000_day_use_shared_resource_contract.sql'), 'utf8')
  assert.match(sql, /Whole-event allocations follow the event's complete date\/time/)
  assert.match(sql, /set start_at = v_new_start,[\s\S]*?end_at = v_new_end[\s\S]*?allocation_window_mode = 'whole_event'/)
  assert.match(sql, /allocation_window_mode = 'independent'[\s\S]*?v_new_start - v_old_start/)
})

test('F02 the desktop session role can execute the Day Use RPCs', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /grant execute on function public\.add_pool_day_use\(jsonb\) to anon, authenticated, service_role;/)
  assert.match(sql, /grant execute on function public\.update_pool_day_use\(jsonb\) to anon, authenticated, service_role;/)
  assert.match(sql, /grant execute on function public\.delete_pool_day_use\(uuid, uuid, text\) to anon, authenticated, service_role;/)
  assert.match(sql, /revoke all on function public\.add_pool_day_use\(jsonb\) from public, anon, authenticated;/)
})

test('the proposal lists the acceptance cases that must pass before it is applied', () => {
  const sql = readFileSync(proposalPath, 'utf8')
  assert.match(sql, /Acceptance cases that MUST pass/)
  assert.match(sql, /concurrent/)
  assert.match(sql, /reversal/)
})
