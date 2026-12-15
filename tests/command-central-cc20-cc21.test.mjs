import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  validateRolloutPercentage,
  describeRolloutCohort,
  releaseIdentityKey,
  sameReleaseIdentity,
  findReleaseByIdentity,
  needsArtifactApproval,
  releaseActionAvailability,
  releaseIntentFingerprint,
  reuseOrMintOperationId,
  approvedStarterRecoverySources,
  isApprovedStarterRecoverySource,
  isDisposableRecoveryDestination,
  deriveRecoverySteps,
  recoveryOperationSummary
} from '../src/renderer/src/utils/ccReleaseRecovery.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

// Synthetic fixtures only — fake artifacts, no real releases or packages.
const verified = (overrides = {}) => ({
  id: 'rel-1', product_id: 'lodge-camp', channel: 'stable', version: '1.4.0',
  status: 'draft', rollout_pct: 0, revision: 3,
  verification_state: 'verified', artifact_fingerprint: 'FP-1',
  approved_artifact_fingerprint: null, manifest_path: 'fake.exe',
  github_prerelease: false, ...overrides
})

test('CC20 percentage validation rejects blank, zero-as-default, decimal and 101', () => {
  assert.equal(validateRolloutPercentage('', { min: 1 }).ok, false)
  assert.equal(validateRolloutPercentage('   ', { min: 1 }).code, 'empty')
  assert.equal(validateRolloutPercentage(null, { min: 1 }).code, 'empty')
  assert.equal(validateRolloutPercentage(0, { min: 1 }).ok, false) // staged policy: never coerced to 10
  assert.equal(validateRolloutPercentage('0', { min: 1 }).ok, false)
  assert.equal(validateRolloutPercentage('10.5', { min: 1 }).code, 'noninteger')
  assert.equal(validateRolloutPercentage(10.5, { min: 1 }).code, 'noninteger')
  assert.equal(validateRolloutPercentage('101', { min: 1 }).code, 'above_max')
  assert.equal(validateRolloutPercentage(101, { min: 0 }).code, 'above_max')
  assert.equal(validateRolloutPercentage('abc', { min: 1 }).ok, false)
  assert.equal(validateRolloutPercentage(true, { min: 1 }).ok, false)
  assert.deepEqual(validateRolloutPercentage('10', { min: 1 }), { ok: true, value: 10 })
  assert.deepEqual(validateRolloutPercentage(' 25 ', { min: 1 }), { ok: true, value: 25 })
  assert.deepEqual(validateRolloutPercentage(0, { min: 0 }), { ok: true, value: 0 }) // set_rollout policy allows explicit 0
  assert.deepEqual(validateRolloutPercentage(100, { min: 1 }), { ok: true, value: 100 })
})

test('CC20 cohort wording is percentage-only and never invents device counts', () => {
  assert.match(describeRolloutCohort(10), /10 of every 100/)
  assert.match(describeRolloutCohort(100), /All eligible/)
  assert.match(describeRolloutCohort(0), /No installations/)
})

test('CC20 full identity: same version in two products never matches; revision/fingerprint drift fails', () => {
  const a = verified()
  const otherProduct = verified({ product_id: 'hotel' })
  assert.equal(sameReleaseIdentity(a, otherProduct), false)
  assert.equal(sameReleaseIdentity(a, verified({ channel: 'beta' })), false)
  assert.equal(sameReleaseIdentity(a, verified({ revision: 4 })), false)
  assert.equal(sameReleaseIdentity(a, verified({ artifact_fingerprint: 'FP-2' })), false)
  assert.equal(sameReleaseIdentity(a, verified()), true)
  assert.notEqual(releaseIdentityKey(a), releaseIdentityKey(otherProduct))
  const rows = [otherProduct, verified({ revision: 9 }), a]
  assert.equal(findReleaseByIdentity(rows, a), a)
  assert.equal(findReleaseByIdentity(rows, verified({ revision: 4 })), null)
})

test('CC20 availability mirrors server gates and hides mutations with precise reasons', () => {
  assert.equal(releaseActionAvailability(verified(), 'approve_staged').supported, true)
  const unverified = verified({ verification_state: 'unverified' })
  const blocked = releaseActionAvailability(unverified, 'approve_staged')
  assert.equal(blocked.supported, false)
  assert.match(blocked.reason, /verified/)
  // set_rollout requires approval bound to the exact fingerprint
  const rolling = verified({ status: 'rolling_out', rollout_pct: 25 })
  assert.equal(releaseActionAvailability(rolling, 'set_rollout').supported, false)
  const bound = verified({ status: 'rolling_out', rollout_pct: 25, approved_artifact_fingerprint: 'FP-1' })
  assert.equal(releaseActionAvailability(bound, 'set_rollout').supported, true)
  // resume while paused but approval unbound is blocked with the artifact-first reason
  const paused = verified({ status: 'paused', paused_from: 'rolling_out' })
  assert.match(releaseActionAvailability(paused, 'resume').reason, /approve the verified artifact/i)
  const pausedBound = verified({ status: 'paused', approved_artifact_fingerprint: 'FP-1' })
  assert.equal(releaseActionAvailability(pausedBound, 'resume').supported, true)
  // approve_artifact preserves paused state: availability does not require resume first
  assert.equal(needsArtifactApproval(paused), true)
  assert.equal(releaseActionAvailability(paused, 'approve_artifact').supported, true)
  assert.equal(releaseActionAvailability(verified({ status: 'retired' }), 'retire').supported, false)
  assert.equal(releaseActionAvailability(bound, 'pause').supported, true)
})

test('CC20 retained operation ID: same frozen intent reuses, changed intent mints anew', () => {
  let minted = 0
  const mint = () => `op-${++minted}`
  const rel = verified()
  const fp1 = releaseIntentFingerprint(rel, 'pause', null)
  const first = reuseOrMintOperationId(null, fp1, mint)
  const retry = reuseOrMintOperationId({ fingerprint: fp1, operationId: first.operationId }, fp1, mint)
  assert.equal(retry.operationId, first.operationId)
  assert.equal(retry.reused, true)
  assert.equal(minted, 1)
  const changed = reuseOrMintOperationId({ fingerprint: fp1, operationId: first.operationId }, releaseIntentFingerprint(rel, 'resume', null), mint)
  assert.equal(changed.operationId, 'op-2')
  assert.equal(changed.reused, false)
  // percentage is part of the intent: a different pct must not reuse the paused-adjust ID
  const fpPct = releaseIntentFingerprint(rel, 'set_rollout', 25)
  assert.notEqual(fpPct, releaseIntentFingerprint(rel, 'set_rollout', 50))
})

test('CC20 Releases surface: no zero-to-ten coercion, no time-derived reconfirmation ID, legacy adapters gone', () => {
  const src = read('src/renderer/src/components/Releases.jsx')
  assert.doesNotMatch(src, /Number\(rolloutPct\)\s*\|\|\s*10/)
  assert.doesNotMatch(src, /operationId = `cc-/)
  assert.doesNotMatch(src, /:\$\{Date\.now\(\)\}/)
  assert.doesNotMatch(src, /updateRelease\(version/)
  assert.doesNotMatch(src, /editingVersion === rel\.version/)
  assert.match(src, /applyReleaseAction/)
  assert.match(src, /expected_artifact_fingerprint/)
  assert.match(src, /expected_revision/)
  assert.match(src, /findReleaseByIdentity/)
})

test('CC21 picker restricts to approved source types (LodgingOS/HotelOS, not deleted)', () => {
  const familyOf = (c) => c.family
  const companies = [
    { lodge_id: 'a', family: 'lodge-camp', deleted: false },
    { lodge_id: 'b', family: 'hotel', deleted: false },
    { lodge_id: 'c', family: 'hospitality-pos', deleted: false },
    { lodge_id: 'd', family: 'lodge-camp', deleted: true },
    { lodge_id: '', family: 'hotel', deleted: false }
  ]
  assert.deepEqual(approvedStarterRecoverySources(companies, familyOf).map((c) => c.lodge_id), ['a', 'b'])
  assert.equal(isApprovedStarterRecoverySource(companies[2], 'hospitality-pos'), false)
})

test('CC21 disposable destination proof rejects live-source lookalikes', () => {
  const base = { lodge_id: 'source-1', target_mode: 'disposable', target_environment: 'disposable_recovery_directory', live_restore_available: false, recovery_lodge_id: null }
  assert.equal(isDisposableRecoveryDestination(base), true)
  assert.equal(isDisposableRecoveryDestination({ ...base, recovery_lodge_id: 'source-1' }), false)
  assert.equal(isDisposableRecoveryDestination({ ...base, live_restore_available: true }), false)
  assert.equal(isDisposableRecoveryDestination({ ...base, target_mode: 'live' }), false)
  assert.equal(isDisposableRecoveryDestination(null), false)
})

test('CC21 steps derive from authority transitions at every status', () => {
  const byId = (op, ctx) => Object.fromEntries(deriveRecoverySteps(op, ctx).map((s) => [s.id, s]))
  const noOp = byId(null)
  assert.equal(noOp.begin.allowed, true)
  assert.equal(noOp.execute.allowed, false)

  const draft = byId({ status: 'draft', target_mode: 'disposable' })
  assert.equal(draft.stage.allowed, true)
  assert.equal(draft.seal.allowed, false)
  assert.equal(draft.approve.allowed, false)
  assert.equal(draft.discard.allowed, true)

  const sealed = byId({ status: 'sealed', target_mode: 'disposable' })
  assert.equal(sealed.preview.allowed, true)
  assert.equal(sealed.approve.allowed, false) // workspace requires the preview first
  const sealedWithPreview = byId({ status: 'sealed', target_mode: 'disposable' }, { hasPreview: true })
  assert.equal(sealedWithPreview.approve.allowed, true)

  const approved = byId({ status: 'approved', lodge_id: 's', target_mode: 'disposable', target_environment: 'disposable_recovery_directory', recovery_lodge_id: 'r' })
  assert.equal(approved.execute.allowed, true)
  const liveLookalike = byId({ status: 'approved', lodge_id: 's', target_mode: 'disposable', recovery_lodge_id: 's' })
  assert.equal(liveLookalike.execute.allowed, false)

  const executing = byId({ status: 'executing', target_mode: 'disposable' })
  assert.equal(executing.discard.allowed, false)
  assert.equal(executing.execute.phase, 'current')

  const verifiedOp = byId({ status: 'verified', target_mode: 'disposable', recovery_lodge_id: 'r', server_request_binding: 'b', server_table_counts: { bookings: 1 } })
  assert.equal(verifiedOp.verify.allowed, true)
  assert.equal(verifiedOp.discard.allowed, true) // domain allows discard outside executing; UI adds separate review
})

test('CC21 summary surfaces operation/source/destination/case/operator/reason/captured/consistency/expiry from existing data only', () => {
  const now = Date.parse('2026-12-14T00:00:00.000Z')
  const op = {
    operation_id: 'op-1', lodge_id: 'source-1', recovery_lodge_id: null,
    ticket_ref: 'SUP-1042', reason: 'Customer asked for a restore rehearsal',
    status: 'sealed', target_mode: 'disposable', target_environment: 'disposable_recovery_directory',
    expires_at: '2026-12-20T00:00:00.000Z', package_sha256: 'abc123',
    manifest_summary: { lodge_id: 'source-1', generated_at: '2026-12-01T10:00:00.000Z' },
    snapshot_coherence: { snapshot_coherent: false, warnings: [] },
    approved_by: null,
    audit: [{ actor_email: 'ops@example.test' }]
  }
  const s = recoveryOperationSummary(op, null, now)
  assert.equal(s.operationId, 'op-1')
  assert.equal(s.sourceLodgeId, 'source-1')
  assert.equal(s.destinationId, null)
  assert.match(s.destinationLabel, /disposable/i)
  assert.equal(s.caseRef, 'SUP-1042')
  assert.equal(s.operator, 'ops@example.test')
  assert.equal(s.reason, op.reason)
  assert.equal(s.capturedAt, '2026-12-01T10:00:00.000Z')
  assert.match(s.consistencyWarning, /not captured in one transaction/)
  assert.equal(s.expired, false)
  assert.equal(recoveryOperationSummary({ ...op, expires_at: '2026-12-01T00:00:00.000Z' }, null, now).expired, true)
  const empty = recoveryOperationSummary(null, null, now)
  assert.equal(empty.operator, null)
  assert.equal(empty.consistencyWarning, null)
})

test('CC21 surface: list failure keeps workspace with Retry, passphrase never persisted, no new Bar restore button', () => {
  const src = read('src/renderer/src/components/StarterRecoveryWorkspace.jsx')
  assert.match(src, /listError/)
  assert.match(src, /Retry/)
  assert.doesNotMatch(src, /localStorage|sessionStorage/)
  assert.match(src, /approvedStarterRecoverySources/)
  assert.match(src, /recoveryGet/)
  assert.match(src, /deriveRecoverySteps/)
  assert.match(src, /Manage → System Health → Local Recovery/)
  assert.doesNotMatch(src, /runBarRestore|restoreBar\(|recoveryRestoreBar/)
})

test('CC20 staged/full approval binds the reviewed artifact fingerprint (SQL successor + renderer)', () => {
  const sql = read('supabase/migrations/20261215130000_command_central_release_fingerprint_binding.sql')
  const stagedAt = sql.indexOf("p_action in ('approve_staged','approve_full')")
  const guardAt = sql.indexOf("code', 'STALE_FINGERPRINT'")
  const artifactAt = sql.indexOf("p_action = 'approve_artifact' then")
  assert.ok(stagedAt > -1 && guardAt > stagedAt, 'staged/full fingerprint guard sits inside the approval branch')
  assert.ok(artifactAt > guardAt, 'guard precedes the approve_artifact apply block')
  assert.match(sql, /grant execute on function public\.app_release_apply_action\(text,text,text,int,bigint,text,text,text,jsonb,text\) to service_role/)
  assert.match(sql, /not deployed/i)
  const releases = read('src/renderer/src/components/Releases.jsx')
  assert.match(releases, /action === 'approve_artifact' \|\| action === 'approve_staged' \|\| action === 'approve_full'/)
  assert.match(releases, /expected_artifact_fingerprint: rel\.artifact_fingerprint/)
  const domain = read('src/main/domains/taskcenter.js')
  assert.match(domain, /p_expected_artifact_fingerprint: params\.expected_artifact_fingerprint/)
})
