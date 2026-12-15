import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// RS15 source contract for the hosted recovery edge function, superseded by
// the §5 SQL-linked publication (2026-12-14): version allocation moved from
// the edge function into the locked SQL reservation
// (bar_entitlement_publish_reserve_v1), which owns the shared per-business
// high-water mark across every issuer. These assertions pin the invariants
// on both sources (no Deno/live-DB harness exists for the function).
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const read = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')
const edge = read('supabase/functions/bar-recovery-v1/index.ts')
const migration = read('supabase/migrations/20261207160000_bar_entitlement_grant_delivery.sql')
const publishMigration = read('supabase/migrations/20261214121000_bar_entitlement_publish_reservation.sql')

test('RS15 sync path never derives the grant version from the clock', () => {
  assert.doesNotMatch(edge, /signAndPublishGrant\([^)]*Date\.now\(\)/)
  assert.match(edge, /requestedVersion: null/)
  assert.doesNotMatch(edge, /version: Date\.now/)
  assert.doesNotMatch(edge, /signAndPublishGrant\([^)]*Date\.now\(\)/s)
})

test('RS15 allocation is SQL-owned: locked reserve from the shared high-water mark', () => {
  assert.match(edge, /bar_entitlement_publish_reserve_v1/)
  assert.match(publishMigration, /pg_advisory_xact_lock\(hashtextextended\('bar_entitlement_grants:'/)
  assert.match(publishMigration, /select max\(version\) from public\.bar_entitlement_grants/)
  assert.match(publishMigration, /select max\(version\) from public\.bar_entitlement_grant_reservations/)
  // The edge function no longer allocates versions itself.
  assert.doesNotMatch(edge, /latestVersion/)
  assert.doesNotMatch(edge, /\.order\('version', \{ ascending: false \}\)/)
})

test('RS15 reservation fails closed on an unreadable or out-of-range register', () => {
  assert.match(publishMigration, /9007199254740991/)
  assert.match(edge, /entitlement_source_unavailable/)
  assert.match(edge, /No licence was issued\./)
})

test('RS15 insert-once publication and the vendor explicit-version path are preserved', () => {
  assert.match(edge, /bar_entitlement_publish_finalize_v1/)
  assert.match(edge, /entitlement_version_conflict/)
  assert.match(edge, /requestedVersion: version/)
  assert.match(edge, /requestedFeatures: features/)
  assert.match(migration, /unique \(business_id, version\)/)
  assert.match(publishMigration, /on conflict \(business_id, version\) do nothing/)
})

test('RS15 unchanged terms replay the exact stored grant', () => {
  assert.match(publishMigration, /'outcome', 'replay'/)
  assert.match(edge, /reservation\.outcome === 'replay'/)
  assert.match(edge, /issued_at: reservation\.issued_at/)
})
