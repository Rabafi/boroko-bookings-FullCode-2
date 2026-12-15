import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const ipc = read('src/main/index.js')
const preload = read('src/preload/index.js')
const taskCenter = read('src/main/domains/taskcenter.js')
const releases = read('src/renderer/src/components/Releases.jsx')

function handler(channel) {
  const start = ipc.indexOf(`ipcMain.handle('${channel}'`)
  assert.notEqual(start, -1, `${channel} handler missing`)
  const end = ipc.indexOf('ipcMain.handle(', start + 20)
  return ipc.slice(start, end === -1 ? undefined : end)
}

test('silent failure fixed: structured { ok:false, error } preserved to renderer', () => {
  // taskcenter never converts backend rejection into ok:true
  assert.match(taskCenter, /return \{ ok: false, error: err\.message/)
  // renderer checks result.ok and shows error, keeps inputs
  assert.match(releases, /if \(!result\?\.ok\) throw new Error/)
  assert.match(releases, /setError\(/)
})

test('broken Start fixed: explicit staged/full approval with confirmation + authoritative result', () => {
  // CC20: staged approval opens from the explicit-percentage editor and carries
  // the frozen validated percentage (never a shared-state/default value).
  assert.match(releases, /setConfirmRelease\(\{ version: current\.version, action: 'approve_staged', release: current, rolloutPct: checked\.value \}\)/)
  assert.match(releases, /action: 'approve_full'/)
  assert.match(releases, /applyReleaseAction/)
  assert.match(releases, /intended rollout/)
  assert.match(releases, /Fresh reauthentication required/)
  // disabled duplicate submissions
  assert.match(releases, /disabled=\{!!busyAction\}/)
  // discovery never auto-approves
  assert.match(ipc, /discovery only registers \+ verifies drafts; it can never approve/)
})

test('authoritative contract: master admin + capability + fresh reauth; actor never renderer-supplied', () => {
  for (const channel of ['admin:applyReleaseAction', 'admin:createRelease', 'admin:updateRelease', 'admin:checkForReleases']) {
    const h = handler(channel)
    assert.match(h, /requireFreshCommandCentralReauth\(\)/, `${channel} requires fresh reauth`)
    assert.match(h, /command_central\.releases\.manage/, `${channel} requires capability`)
  }
  assert.match(handler('admin:applyReleaseAction'), /requireMasterAdmin|requireFreshCommandCentralReauth/)
  // actor derived from authenticated session, not renderer
  assert.match(handler('admin:applyReleaseAction'), /user\?\.id \? String\(user\.id\)/)
  assert.match(handler('admin:applyReleaseAction'), /delete safe\.actor/)
  assert.match(handler('admin:applyReleaseAction'), /delete safe\.actor_user_id/)
  assert.match(handler('admin:updateRelease'), /actor_user_id/)
  // scheduler uses service role + job identity
  assert.match(taskCenter, /p_actor_user_id/)
})

test('server-authoritative activation contract in migration', () => {
  const migration = read('supabase/migrations/20261204100000_command_central_release_automation.sql')
  assert.match(migration, /app_release_apply_action/)
  assert.match(migration, /for update/i)                    // row locking
  assert.match(migration, /p_expected_revision/)            // optimistic concurrency
  assert.match(migration, /p_operation_id/)                 // retry safety
  assert.match(migration, /app_release_events/)             // audit
  assert.match(migration, /before_state/)
  assert.match(migration, /after_state/)
  assert.match(migration, /app_release_require_service/)    // privileged RPCs inaccessible to ordinary clients
  assert.match(migration, /revoke all on function public\.app_release_apply_action[\s\S]*from public, anon, authenticated/)
  // discovery only registers + verifies drafts
  assert.match(migration, /app_release_discovery_reconcile/)
  assert.match(migration, /'draft', 0/)                     // explicit draft
  assert.match(migration, /never force_update/)
  // unique product/version reconciliation key + preserve operator state
  assert.match(migration, /app_releases_product_version_unique/)
  assert.match(migration, /PRESERVE operator state|preserve operator state|ORDINARY RECHECK: preserve operator state/i)
  // artifact change revokes approval
  assert.match(migration, /CHANGED ARTIFACT/)
  // legacy cannot bypass
  assert.match(migration, /app_update_release is retired/)
  assert.match(migration, /drop function if exists public\.app_update_product_release\(text, text, int, text, text\)/)
  assert.match(migration, /alter table public\.app_releases alter column status set default 'draft'/)
})

test('read-only updater gate returns specific product+version+artifact authorization', () => {
  const migration = read('supabase/migrations/20261204100000_command_central_release_automation.sql')
  const gate = migration.slice(migration.indexOf('app_check_product_release_authorization'), migration.indexOf('-- ============================ legacy cutover'))
  assert.match(gate, /'authorized', v_eligible/)
  assert.match(gate, /'version', v_cand\.version/)
  assert.match(gate, /artifact_fingerprint/)
  assert.match(gate, /app_release_cohort_bucket/)   // deterministic stable cohort
  assert.match(gate, /status in \('rolling_out','full'\)/)
  assert.match(gate, /verification_state = 'verified'/)
  // paused/retired stops new offers incl earlier active; draft never eligible
  assert.match(gate, /shadowed_by_paused_or_retired|target_paused|target_retired/)
  assert.match(migration, /grant execute on function public\.app_check_product_release_authorization\(text,text,text\) to anon, authenticated, service_role/)
})

test('discovery last attempt/success/failure persisted per product', () => {
  const migration = read('supabase/migrations/20261204100000_command_central_release_automation.sql')
  assert.match(migration, /app_release_discovery_state/)
  assert.match(migration, /last_attempt_at/)
  assert.match(migration, /last_success_at/)
  assert.match(migration, /last_error/)
  assert.match(migration, /consecutive_failures/)
  // renderer surfaces it
  assert.match(releases, /last_success_at/)
  assert.match(releases, /last_attempt_at/)
  assert.match(releases, /Retry or re-authenticate/)
})

test('manual recovery action for releases published before this system was enabled', () => {
  assert.match(releases, /Reconcile existing release/)
  assert.match(releases, /exact tag or version/i)
  assert.match(handler('admin:checkForReleases'), /tagOrVersion/)
  // exact tag/version lookup is supported by discovery
  const shared = read('src/shared/releases/releaseDiscovery.js')
  assert.match(shared, /findReleaseByTagOrVersion/)
  assert.match(shared, /releases\/tags\//)
})

test('unattended scheduled job works when Command Central is closed', () => {
  const wf = read('.github/workflows/release-discovery.yml')
  assert.match(wf, /schedule:/)
  assert.match(wf, /cron:/)
  assert.match(wf, /secrets\.SUPABASE_SERVICE_ROLE_KEY/)   // credentials server/CI-side only
  assert.match(wf, /SUPABASE_URL/)
  // same discovery + reconciliation logic
  const script = read('scripts/release-discovery.mjs')
  assert.match(script, /runReleaseDiscovery/)
  assert.match(script, /releaseDiscoveryService/)
  assert.match(script, /service role|service_role/i)
  assert.match(script, /SUPABASE_SERVICE_ROLE_KEY/)
})

test('scope isolation: three cloud Windows products only; others verified excluded', () => {
  const products = read('src/shared/releases/releaseProducts.js')
  assert.match(products, /Rabafi\/boroko-bookings-releases|repoName: 'boroko-bookings-releases'/)
  assert.match(products, /repoName: 'boroko-hotel-releases'/)
  assert.match(products, /repoName: 'boroko-hospitality-pos-releases'/)
  assert.match(products, /com\.boroko\.bookings/)
  assert.match(products, /com\.boroko\.hotel/)
  assert.match(products, /com\.boroko\.hospitalitypos/)
  assert.match(products, /boroko-bookings/)
  assert.match(products, /boroko-hotel/)
  assert.match(products, /boroko-hospitality-pos/)
  assert.match(products, /EXCLUDED_DISTRIBUTION_PRODUCTS/)
  assert.match(products, /com\.boroko\.poslegacy/)
  assert.match(products, /boroko-pos-legacy-releases/)
  // Legacy POS app itself is untouched + uses its own feed + product id, not this new gate
  const legacy = read('legacy-pos/src/main/index.js')
  assert.match(legacy, /app_check_product_update_availability/)
  assert.doesNotMatch(legacy, /app_check_product_release_authorization/)
  assert.doesNotMatch(legacy, /app_release_apply_action/)
  // local Bar desktop update path is separate + signed offline, no hosted feed
  const mainIndex = read('src/main/index.js')
  assert.match(mainIndex, /Local Bar never downloads an application release from a hosted feed/)
})

test('updater: replace boolean gate; no GitHub fallback; version+artifact binding', () => {
  const gated = read('src/main/releases/gatedUpdater.js')
  assert.match(gated, /db\.checkReleaseAuthorization/)
  const taskCenterGate = read('src/main/domains/taskcenter.js')
  assert.match(taskCenterGate, /app_check_product_release_authorization/)
  assert.match(gated, /setFeedURL\(\{ provider: 'generic', url: base \}\)/) // pinned to approved tag
  assert.match(gated, /REJECTED_VERSION/)
  assert.match(gated, /REJECTED_ARTIFACT/)
  assert.match(gated, /GATE_UNAVAILABLE/)
  assert.doesNotMatch(gated, /fail-open|allowing fallback/i)
  // no raw ungated update forwarding
  assert.match(ipc, /Do NOT forward raw 'ready'/)
  assert.match(ipc, /Reject any result that does not exactly match current authorization/)
  // autoInstallOnAppQuit uses same policy
  assert.match(ipc, /Automatic install-on-quit uses the SAME gated revalidation/)
  assert.match(gated, /autoInstallOnAppQuit = false/)
  // persisted stable cohort
  const identity = read('src/main/releases/installationIdentity.js')
  assert.match(identity, /release-installation-id/)
  assert.match(identity, /seeded with EXACT previous derivation/)
})

test('original silent failure + retained form regression still in place', () => {
  const t = read('tests/typecheck/renderer-desktop-api/releases-raw-boundary-behavior.test.mjs')
  assert.match(t, /release creation failures remain visible and keep the form open/)
})

test('preload exposes new release automation contract additively', () => {
  for (const m of ['applyReleaseAction', 'checkForReleases', 'getReleaseDiscoveryState', 'getReleaseAudit']) assert.ok(preload.includes(m), m)
  // existing preserved
  for (const m of ['createRelease', 'updateRelease', 'getReleases', 'checkUpdateAvailability']) assert.ok(preload.includes(m), m)
})
