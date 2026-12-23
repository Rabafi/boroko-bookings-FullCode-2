import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const admin = read('services/bar-local/src/admin.ts')
const licenceWorker = read('services/bar-local/src/operations/cloudSyncLicenceWorker.ts')
const wizard = read('src/renderer/src/components/hospitality-pos/BarMainServerSetupWizard.jsx')
const readiness = read('src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx')
const task = read('src/renderer/src/components/hospitality-pos/BarCloudSyncSetupTask.jsx')

// RS12: the licence purpose guard must precede the token-refreshing
// getVerifiedOwnerSession call inside the entitlement-refresh handler, so a
// denied policy creates zero external calls (including auth renewal).
test('RS12 licence route and worker guard policy before refreshing the owner session', () => {
  const handlerStart = admin.indexOf("if (pathname === '/v1/admin/entitlement/refresh' && method === 'POST')")
  assert.ok(handlerStart > -1)
  const segment = admin.slice(handlerStart, handlerStart + 4000)
  const guardAt = segment.indexOf("assertNetworkPurpose(ctx, 'licence',")
  const workerAt = segment.indexOf('worker.deliver(')
  assert.ok(guardAt > -1, 'direct licence purpose guard present')
  assert.ok(workerAt > guardAt, 'direct route is guarded before delegating to Cloud Sync')
  const policyAt = licenceWorker.indexOf('const policy = await deps.getPolicy()')
  const policyDenialAt = licenceWorker.indexOf("new CloudSyncLicenceError('NETWORK_POLICY'", policyAt)
  const ownerSessionAt = licenceWorker.indexOf('await deps.sessions.getVerifiedOwnerSession(')
  assert.ok(policyAt > -1 && policyDenialAt > policyAt && ownerSessionAt > policyDenialAt,
    'the worker rejects disallowed policy before the token-refreshing session provider')
  // The old post-session guard must not remain.
  assert.equal(admin.includes("ctx.config.networkPolicy !== 'full'"), false)
})

test('RS12 encrypted-recovery and reporting purposes are gated in admin.ts', () => {
  for (const route of [
    "if (pathname === '/v1/admin/cloud-recovery/status' && method === 'POST')",
    "pathname === '/v1/admin/cloud-recovery/restore-points' || pathname === '/v1/admin/cloud-recovery/download'",
    "if (pathname === '/v1/admin/cloud-recovery/link' && method === 'POST')",
    "if (pathname === '/v1/admin/cloud-recovery/escrowed-key' && method === 'GET')",
    "if (pathname === '/v1/admin/cloud-recovery/upload' && method === 'POST')"
  ]) {
    const at = admin.indexOf(route)
    assert.ok(at > -1, route)
    const segment = admin.slice(at, at + 1200)
    assert.ok(segment.includes("assertNetworkPurpose(ctx, 'encrypted_recovery',"), `${route} gated before network use`)
  }
  const runAt = admin.indexOf("if (pathname === '/v1/admin/cloud-sync/run')")
  assert.ok(admin.slice(runAt, runAt + 800).includes("assertNetworkPurpose(ctx, 'reporting',"))
  // Direct public licence and recovery paths remain closed until Cloud Sync
  // supports those purposes. Reporting stays policy-gated.
  assert.match(admin, /NETWORK_PURPOSE_TRANSPORTS/)
  assert.match(admin, /licence: \{ policies: \[\] as readonly string\[\]/)
  assert.match(admin, /encrypted_recovery: \{\s*policies: \[\] as readonly string\[\]/)
  assert.match(admin, /reporting: \{ policies: \['reporting_only', 'full'\]/)
})

// RS13: wizard handoff replaced by the shared owner task; readiness surfaces
// the same component owner-only.
test('RS13 shared Cloud Sync task replaces the wizard cloud-recovery handoff', () => {
  assert.equal(wizard.includes('Next: check cloud recovery'), false)
  assert.ok(wizard.includes('<BarCloudSyncSetupTask'))
  assert.ok(readiness.includes('<BarCloudSyncSetupTask'))
  assert.ok(readiness.includes('localOwner && <BarCloudSyncSetupTask'))
  // One shared task component, not a second account wizard: account actions
  // delegate to the existing recovery flow surfaces.
  assert.ok(task.includes('Create account / Sign in'))
  assert.ok(task.includes('Import signed licence file'))
  assert.ok(task.includes('Continue offline'))
  assert.ok(task.includes('Manage → System Health → Local Recovery'))
  assert.ok(task.includes('Subscription & Access'))
})

test('RS13 task persists only nonsecret stage state per business', () => {
  assert.ok(task.includes('bar-cloud-sync-setup:'))
  for (const field of ['stage', 'lastAttemptAt', 'issueCode', 'deferredAt']) {
    assert.ok(task.includes(field), field)
  }
  // No credential-shaped persistence in the task component.
  assert.equal(/localStorage[^\n]*(password|token|refresh_token|secret)/i.test(task), false)
  // Progress states follow the chapter machine (account/link/licence/install).
  for (const stage of ['account', 'link', 'licence', 'installed', 'deferred']) {
    assert.ok(task.includes(`'${stage}'`), stage)
  }
})
