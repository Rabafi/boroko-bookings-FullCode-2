import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')
const proposalPath = resolve(root, 'docs/engineering/day-use/proposed/20261111180000_day_use_shared_resource_contract.sql')
const migrationDirectory = resolve(root, 'supabase/migrations')
const sql = readFileSync(proposalPath, 'utf8')

test('shared resource authority remains an unapplied Day Use proposal', () => {
  assert.match(sql, /DRAFT ONLY/)
  assert.doesNotMatch(sql, /approved for production|apply this migration/i)
  assert.equal(existsSync(resolve(migrationDirectory, '20261111180000_day_use_shared_resource_contract.sql')), false)
})

test('both product surfaces use one lodge-scoped configured resource key and shared lock', () => {
  assert.match(sql, /select coalesce\(resources, '\[\]'::jsonb\)[\s\S]*?from public\.day_use_config[\s\S]*?for share/)
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\('shared-resource:'/)
  assert.match(sql, /create trigger pool_day_use_shared_resource_guard/)
  assert.match(sql, /create trigger event_booking_resources_shared_guard/)
  assert.match(sql, /resource_key = v_key/)
  assert.match(sql, /allocation\.start_at < p_end_at[\s\S]*?allocation\.end_at > p_start_at/)
})

test('resource removals and mismatched event lodge identities fail closed', () => {
  assert.match(sql, /app_guard_day_use_resource_catalogue_update/)
  assert.match(sql, /active Day Use or Lodge Event allocation/)
  assert.match(sql, /The Lodge Event and resource must belong to the same lodge/)
  assert.match(sql, /This resource is no longer configured for this lodge/)
})

test('the current limits are explicit in the proposal', () => {
  assert.match(sql, /Shared-capacity resource allocations are not supported/)
  assert.match(sql, /one exclusive allocation over its explicit duration/)
  assert.match(sql, /multiple Day Use allocations,[\s\S]*?buffers, maintenance windows/)
})

test('event reschedules lock the catalogue before acquiring resource locks', () => {
  const body = sql.slice(sql.indexOf('as $event_reconcile$'))
  assert.match(body, /perform 1 from public\.day_use_config[\s\S]*?for share;[\s\S]*?pg_advisory_xact_lock/)
})

test('event allocation writers preserve explicit independent windows and validate whole-event rows', () => {
  const body = sql.slice(sql.indexOf('create or replace function public.app_guard_event_shared_resource'))
  assert.match(body, /select lodge_id, booking_date, start_time, end_time[\s\S]*?from public\.conference_bookings/)
  assert.match(body, /v_expected_start := \(v_event\.booking_date \+ v_event\.start_time\)/)
  assert.match(body, /v_expected_end := \(v_event\.booking_date \+ v_event\.end_time\)/)
  assert.match(body, /new\.allocation_window_mode is null[\s\S]*?then 'whole_event'[\s\S]*?else 'independent'/)
  assert.match(body, /new\.allocation_window_mode = 'whole_event'[\s\S]*?new\.start_at is distinct from v_expected_start or new\.end_at is distinct from v_expected_end/)
  assert.match(sql, /allocation_window_mode = 'independent'[\s\S]*?v_new_start - v_old_start/)
  assert.match(sql, /Explicit\s+-- independent windows move by the event's start delta while preserving/)
  assert.match(body, /before insert or update of lodge_id, resource_key, start_at, end_at, exclusive_use, event_booking_id, allocation_window_mode/)
})
