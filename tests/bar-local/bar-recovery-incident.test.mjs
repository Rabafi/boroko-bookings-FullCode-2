import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildIncidentGuidance } from '../../src/renderer/src/components/hospitality-pos/barRecoveryIncident.js'

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
const ids = (entries) => entries.map((entry) => entry.id)

test('RS10 unverified status: truthful happened/preserved/next, no invented restore', () => {
  const entries = buildIncidentGuidance({ statusState: 'unavailable' })
  const status = entries.find((entry) => entry.id === 'status-unavailable')
  assert.ok(status, 'unavailable status produces guidance')
  assert.match(status.happened, /did not return a complete recovery status/)
  assert.match(status.preserved, /unchanged by a failed status read/)
  assert.match(status.next, /Refresh status/)
  assert.match(status.next, /support code/)
  // The two always-on entries remain: per-till preservation + RS11 gate.
  assert.deepEqual(ids(entries), ['status-unavailable', 'preserve-every-till', 'replacement-gate'])
  for (const entry of entries) {
    assert.ok(entry.happened.length > 20 && entry.preserved.length > 20 && entry.next.length > 20, `${entry.id} is complete`)
    assert.equal(/promot(e|ion) (now|this computer)/i.test(entry.next), false, 'no entry invents an in-panel restore/promotion action')
  }
})

test('RS10 pending saved operation: same request kept, never a second start', () => {
  const busy = buildIncidentGuidance({ statusState: 'verified', pending: true, pollExhausted: true })
  const pendingEntry = busy.find((entry) => entry.id === 'pending-job')
  assert.ok(pendingEntry)
  assert.match(pendingEntry.happened, /automatic status checking has paused/)
  assert.match(pendingEntry.preserved, /original request ID/)
  assert.match(pendingEntry.next, /Do not start the same backup, copy or test again/)
  const quiet = buildIncidentGuidance({ statusState: 'verified' })
  assert.equal(ids(quiet).includes('pending-job'), false, 'no pending entry without a pending operation')
})

test('RS10 ended saved operation keeps its evidence and completion parts', () => {
  for (const jobState of ['failed', 'interrupted']) {
    const entry = buildIncidentGuidance({ jobState }).find((item) => item.id === 'job-ended')
    assert.ok(entry, jobState)
    assert.match(entry.preserved, /stay visible/)
    assert.match(entry.next, /Never edit or delete the saved job evidence/)
  }
  assert.equal(buildIncidentGuidance({ jobState: 'complete' }).some((e) => e.id === 'job-ended'), false)
})

test('RS07/RS10 key-check states: pending, mismatch keeps prior verified, failed never verified', () => {
  const pending = buildIncidentGuidance({ keyCheck: 'pending' }).find((e) => e.id === 'key-check-pending')
  assert.ok(pending)
  assert.match(pending.next, /choose Check/)
  const mismatchKept = buildIncidentGuidance({ keyCheck: 'mismatch', hasVerifiedCheck: true }).find((e) => e.id === 'key-check-mismatch')
  assert.match(mismatchKept.preserved, /earlier verified check stays as it was/)
  assert.match(mismatchKept.happened, /older backup\/WAL key generation/)
  const mismatchNew = buildIncidentGuidance({ keyCheck: 'mismatch', hasVerifiedCheck: false }).find((e) => e.id === 'key-check-mismatch')
  assert.match(mismatchNew.preserved, /Nothing was changed/)
  const failed = buildIncidentGuidance({ keyCheck: 'failed' }).find((e) => e.id === 'key-check-failed')
  assert.match(failed.next, /never reads as verified/)
  assert.equal(buildIncidentGuidance({ keyCheck: 'verified' }).some((e) => e.id.startsWith('key-check')), false, 'verified key check needs no incident entry')
})

test('RS10 offline-frozen till: preserved per till, next step keeps the till unchanged', () => {
  const frozen = buildIncidentGuidance({ offlineFrozen: true }).find((e) => e.id === 'offline-frozen-till')
  assert.ok(frozen)
  assert.match(frozen.happened, /freezes this till/)
  assert.match(frozen.preserved, /does not include other tills/)
  assert.match(frozen.next, /Keep this till and its profile unchanged/)
  assert.match(frozen.next, /one-time recovery key recorded separately/)
})

test('RS10 per-till preservation is always present and scoped honestly', () => {
  for (const input of [{}, { statusState: 'verified' }, { pending: true }]) {
    const entry = buildIncidentGuidance(input).find((e) => e.id === 'preserve-every-till')
    assert.ok(entry)
    assert.match(entry.happened, /only sees this PC/)
    assert.match(entry.preserved, /does not include another till/)
    assert.match(entry.next, /Never reset a till queue/)
    assert.match(entry.next, /signed till journal/)
  }
})

test('RS11 replacement gate: precise unavailable state on this screen, steps to the existing Welcome machine', () => {
  const gate = buildIncidentGuidance({}).find((e) => e.id === 'replacement-gate')
  assert.ok(gate)
  assert.match(gate.happened, /None of them is activated from this screen/)
  assert.match(gate.happened, /forced promotion here stays unavailable/)
  assert.match(gate.next, /Welcome → Restore an existing Bar/)
  assert.match(gate.next, /signed proof bound to this Bar and the next authority epoch/)
  assert.match(gate.next, /original operation IDs/)
  // The gate invents no new storage/recovery mechanics on this surface.
  assert.equal(/stageOfflineRecoveryCandidate|activateOfflineRecoveryCandidate/.test(JSON.stringify(gate)), false)
})

test('RS10/RS11 wiring: panel renders guidance from verified state; RS01 dialog contracts untouched', () => {
  const panel = read('src/renderer/src/components/hospitality-pos/BarRecoveryPanel.tsx')
  assert.ok(panel.includes('buildIncidentGuidance'), 'panel derives guidance via the pure helper')
  assert.ok(panel.includes('If something has gone wrong'), 'guidance section rendered')
  assert.ok(panel.includes('What happened: {entry.happened}'), 'happened line rendered')
  assert.ok(panel.includes('Preserved: {entry.preserved}'), 'preserved line rendered')
  assert.ok(panel.includes('Next safe step: {entry.next}'), 'next-step line rendered')
  assert.ok(panel.includes('incidentGuidance'), 'guidance computed in panel render')
  // RS01 contracts unchanged: dialog literals and latch behaviour intact.
  assert.ok(panel.includes('RECOVERY_AUDIT_ACTION_META'), 'audit dialog meta retained')
  assert.ok(panel.includes('submitLatchRef.current.claim()'), 'submission latch retained')
  const audit = read('src/renderer/src/components/hospitality-pos/barRecoveryAudit.js')
  assert.equal(audit.includes('CREATE_RECOVERY_BASE'), true)
  assert.equal(audit.includes('EXPORT_RECOVERY_KEYS'), true)
  // The existing replacement primitives/wizard the gate points to exist.
  const wizard = read('src/renderer/src/components/hospitality-pos/BarReplacementRestoreWizard.jsx')
  assert.ok(wizard.includes('Restore an existing Bar'), 'Welcome restore wizard surface exists')
  const replacement = read('services/bar-local/src/operations/recoveryReplacement.ts')
  assert.ok(replacement.includes('stageOfflineRecoveryCandidate'), 'offline candidate staging primitive exists')
  assert.ok(replacement.includes('activateOfflineRecoveryCandidate'), 'candidate activation primitive exists')
  assert.ok(replacement.includes('verifyOfflineFenceProof'), 'fence-proof verification primitive exists')
})
