import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// §5 item 3 source contract (no live DB, no Deno harness): hosted entitlement
// publication resolves commercial terms in ONE locked SQL reservation,
// freezes issued_at/terms/signer/commercial revision before signing, and
// finalizes insert-once returning the stored winner. The edge function
// signs only frozen terms and never publishes a reduced subset.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')
const edge = read('supabase/functions/bar-recovery-v1/index.ts')
const migration = read('supabase/migrations/20261214121000_bar_entitlement_publish_reservation.sql')

test('SQL reservation takes a per-business advisory lock before allocating from the shared high-water mark', () => {
  assert.match(migration, /pg_advisory_xact_lock\(hashtextextended\('bar_entitlement_grants:'/)
  assert.match(migration, /greatest\(coalesce\(\(select max\(version\) from public\.bar_entitlement_grants/)
  assert.match(migration, /coalesce\(\(select max\(version\) from public\.bar_entitlement_grant_reservations/)
})

test('SQL reservation resolves the commercial decision once, in the locked transaction', () => {
  assert.match(migration, /public\.get_lodge_entitlement\(p_business_id, 'hospitality-pos'\)/)
  assert.match(migration, /commercial_catalog_versions/)
  assert.match(migration, /commercial_addon_prices/)
  assert.match(migration, /required_addon_keys/)
})

test('invalid or missing effective-feature object is an explicit source refusal, never an empty set', () => {
  assert.match(migration, /v_decision->'effective_features'/)
  assert.match(migration, /jsonb_typeof\(v_effective\) <> 'object'/)
  assert.match(migration, /'outcome', 'source_invalid'/)
  // The edge function must not default a missing effective_features object
  // to an empty feature set (old line ~942 behaviour).
  assert.doesNotMatch(edge, /isRecord\(decision\.effective_features\) \? decision\.effective_features : \{\}/)
})

test('a purchased bundle the Bar cannot support refuses as incompatible instead of publishing a subset', () => {
  assert.match(migration, /'outcome', 'incompatible'/)
  assert.match(migration, /unsupported_purchased_addons/)
  assert.match(edge, /entitlement_terms_incompatible/)
})

test('reservation freezes issued_at, terms digest and commercial revision before signing', () => {
  assert.match(migration, /create table if not exists public\.bar_entitlement_grant_reservations/)
  assert.match(migration, /issued_at timestamptz not null/)
  assert.match(migration, /terms_digest text not null/)
  assert.match(migration, /commercial_revision text/)
  assert.match(migration, /'outcome', 'reserved'/)
})

test('finalize re-checks revision, inserts once and returns the stored winner on conflict/replay', () => {
  assert.match(migration, /create or replace function public\.bar_entitlement_publish_finalize_v1/)
  assert.match(migration, /on conflict \(business_id, version\) do nothing/)
  assert.match(migration, /'outcome', 'published'/)
  assert.match(migration, /'outcome', 'replayed'/)
  assert.match(migration, /'outcome', 'revision_stale'/)
  assert.match(migration, /'outcome', 'conflict'/)
})

test('unchanged terms replay the exact stored grant; explicit vendor versions keep exact-version semantics', () => {
  assert.match(migration, /'outcome', 'replay'/)
  assert.match(migration, /p_requested_features is not null/)
  assert.match(migration, /p_requested_version/)
  assert.match(edge, /bar_entitlement_publish_reserve_v1/)
  assert.match(edge, /bar_entitlement_publish_finalize_v1/)
  assert.doesNotMatch(edge, /version = latestVersion/)
  assert.doesNotMatch(edge, /latestVersion \+ 1/)
})

test('edge signs only the frozen reservation terms (frozen issued_at)', () => {
  assert.match(edge, /issued_at: reservation\.issued_at/)
  assert.doesNotMatch(edge, /issued_at: new Date\(\)\.toISOString\(\), expires_at: expiresAt/)
})
