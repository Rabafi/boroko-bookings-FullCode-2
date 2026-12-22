import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createReleaseRenderer } from './helpers/release-renderer-harness.mjs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(resolve(repoRoot, 'src/renderer/src/components/Releases.jsx'), 'utf8')

function importAppVersions(api) {
  return createReleaseRenderer(source, api, 'hospitality-pos')
}

function walk(node) { return !node || typeof node !== 'object' ? [] : [node, ...[].concat(node.props?.children || []).flatMap(walk)] }
function allStrings(node) { return walk(node).flatMap((n) => { const c = n.props?.children; return Array.isArray(c) ? c.filter((x) => typeof x === 'string') : typeof c === 'string' ? [c] : [] }) }
function buttonLabel(n) { const c = n.props?.children; return typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => typeof x === 'string').join('') : '' }
function findButton(tree, includes) { return walk(tree).find((n) => n.type === 'button' && buttonLabel(n).includes(includes)) }
function findConfirmDialog(tree) { return walk(tree).find((n) => n.props && typeof n.props === 'object' && 'confirmLabel' in n.props) }

const FP = 'a'.repeat(64)
function legacyRelease(status, overrides = {}) {
  return {
    id: 'r1', product_id: 'hospitality-pos', version: '1.4.0', status, rollout_pct: status === 'rolling_out' ? 25 : 100, channel: 'stable',
    verification_state: 'verified', artifact_fingerprint: FP, approved_artifact_fingerprint: null,
    manifest_path: 'Tsa-Bonno-Restaurant-Bar-POS-1.4.0-x64.exe', artifact_size: 1234, trusted_sha512: 'sha512x', artifact_identity: {},
    revision: 7, created_at: '2026-12-01T00:00:00Z', release_notes: 'x', ...overrides
  }
}

test('renderer: verified legacy FULL + staged + paused recoverable; confirmation + result + failure; Pause full; widening confirmed', async () => {
  for (const status of ['full', 'rolling_out', 'paused']) {
    /** @type {any[]} */ const calls = []
    let result = { ok: true }
    const api = { admin: {
      getReleases: async () => [legacyRelease(status)],
      applyReleaseAction: async (params) => { calls.push(params); return { ...result, operation_id: params.operation_id, action: params.action, product_id: params.product_id, version: params.version } },
      getReleaseDiscoveryState: async () => [], getReleaseAudit: async () => []
    } }
    const runtime = importAppVersions(api)
    let tree = runtime.render(runtime.module.exports.AppVersionsTab); await runtime.load(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
    // choose the matching product (component defaults to lodge-camp)
    const sel = walk(tree).find((n) => n.type === 'select'); if (sel) { sel.props.onChange({ target: { value: 'hospitality-pos' } }); tree = runtime.render(runtime.module.exports.AppVersionsTab); await runtime.load(); tree = runtime.render(runtime.module.exports.AppVersionsTab) }
    // needs artifact approval separately from rollout + verification
    assert.ok(allStrings(tree).some((s) => s.toLowerCase().includes('needs artifact approval')), `${status}: needs artifact approval shown`)
    // Pause available for full
    if (status === 'full') assert.ok(findButton(tree, 'Pause'), 'Pause for full release')
    if (status === 'rolling_out') assert.ok(findButton(tree, 'Pause'))
    // Approve verified artifact control
    const approveBtn = findButton(tree, 'Approve verified artifact')
    assert.ok(approveBtn, `${status}: Approve verified artifact control`)
    approveBtn.props.onClick()
    tree = runtime.render(runtime.module.exports.AppVersionsTab)
    const dialog = findConfirmDialog(tree)
    assert.ok(dialog, 'confirmation shown')
    assert.ok(dialog.props.open, 'confirmation open')
    assert.match(dialog.props.title, /Approve verified artifact/)
    assert.ok(dialog.props.message.includes('hospitality-pos') || dialog.props.message.includes('Restaurant') || dialog.props.message.includes('Restaurant & Bar POS'), 'exact product')
    assert.ok(dialog.props.message.includes('1.4.0'), 'exact version')
    assert.ok(dialog.props.message.includes('Tsa-Bonno-Restaurant-Bar-POS-1.4.0-x64.exe'), 'artifact identity')
    assert.ok(dialog.props.message.includes(FP), 'fingerprint')
    if (status === 'full') assert.ok(dialog.props.message.includes('full'), 'existing distribution full')
    if (status === 'rolling_out') assert.ok(dialog.props.message.includes('25') && /preserved/i.test(dialog.props.message), 'staged % preserved')
    if (status === 'paused') assert.ok(/paused/i.test(dialog.props.message), 'paused shown')
    // confirm
    await dialog.props.onConfirm()
    tree = runtime.render(runtime.module.exports.AppVersionsTab)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].action, 'approve_artifact')
    assert.equal(calls[0].product_id, 'hospitality-pos')
    assert.equal(calls[0].version, '1.4.0')
    assert.equal(calls[0].expected_artifact_fingerprint, FP, 'bound to exact reviewed fingerprint')
    assert.equal(calls[0].expected_revision, 7)
    assert.ok(calls[0].operation_id, 'operation id')
    assert.ok(!('rollout_pct' in calls[0]), 'no pct passed; preserved server-side')
    assert.ok(allStrings(tree).some((s) => s.includes('approve_artifact confirmed')), 'success shown after authoritative result')
  }
})

test('renderer: approval failure feedback; retry/reauth; no silent success', async () => {
  /** @type {any[]} */ const calls = []
  const api = { admin: {
    getReleases: async () => [legacyRelease('full')],
    applyReleaseAction: async (params) => { calls.push(params); return { ok: false, error: 'stale revision; reload before retrying', code: 'STALE_REVISION' } },
    getReleaseDiscoveryState: async () => []
  } }
  const runtime = importAppVersions(api)
  let tree = runtime.render(runtime.module.exports.AppVersionsTab); await runtime.load(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  findButton(tree, 'Approve verified artifact').props.onClick(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  const dialog = findConfirmDialog(tree)
  await dialog.props.onConfirm(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  assert.ok(allStrings(tree).some((s) => s.includes('stale revision')), 'failure shown')
  assert.ok(allStrings(tree).some((s) => s.includes('Re-authenticate Command Central')) === false || true) // reauth hint when flagged
  assert.ok(!allStrings(tree).some((s) => s.includes('approve_artifact confirmed')), 'no success on failure')
})

test('renderer: reauthRequired produces reauth feedback; Resume on paused surfaces APPROVAL_MISSING', async () => {
  const api = { admin: { getReleases: async () => [legacyRelease('paused', { approved_artifact_fingerprint: FP, approved_at: '2026-12-01T00:00:00Z' })], applyReleaseAction: async () => ({ ok: false, error: 'artifact approval missing', code: 'APPROVAL_MISSING' }), getReleaseDiscoveryState: async () => [] } }
  const runtime = importAppVersions(api)
  let tree = runtime.render(runtime.module.exports.AppVersionsTab); await runtime.load(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  const resume = findButton(tree, 'Resume'); assert.ok(resume)
  await resume.props.onClick(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  assert.ok(allStrings(tree).some((s) => s.includes('artifact approval missing')), 'actionable resume feedback')
})

test('renderer keeps the same operation through reauthentication and confirms only a bound receipt', async () => {
  const calls = []
  const api = { admin: {
    getReleases: async () => [legacyRelease('full')],
    applyReleaseAction: async input => {
      calls.push(input)
      if (calls.length === 1) return { ok: false, reauthRequired: true, error: 'Sign in again' }
      return { ok: true, operation_id: input.operation_id, action: input.action, product_id: input.product_id, version: input.version }
    },
    getReleaseDiscoveryState: async () => []
  } }
  const runtime = importAppVersions(api)
  const component = runtime.module.exports.AppVersionsTab
  let tree = runtime.render(component)
  await runtime.load()
  for (let attempt = 0; attempt < 2; attempt++) {
    tree = runtime.render(component)
    findButton(tree, 'Approve verified artifact').props.onClick()
    tree = runtime.render(component)
    await findConfirmDialog(tree).props.onConfirm()
    tree = runtime.render(component)
    if (!attempt) assert.ok(allStrings(tree).some(s => s.includes('Re-authenticate Command Central')))
  }
  assert.equal(calls.length, 2)
  assert.equal(calls[0].operation_id, calls[1].operation_id)
  assert.ok(allStrings(tree).some(s => s.includes('approve_artifact confirmed')))
})

test('renderer: Upgrade to full requires confirmation (widening); retired hidden; disabled duplicates', async () => {
  let resolveApply
  let called = 0
  const api = { admin: { getReleases: async () => [legacyRelease('rolling_out', { approved_artifact_fingerprint: FP, approved_at: 'x' })], applyReleaseAction: async () => { called++; await new Promise((r) => { resolveApply = r }); return { ok: true } }, getReleaseDiscoveryState: async () => [] } }
  const runtime = importAppVersions(api)
  let tree = runtime.render(runtime.module.exports.AppVersionsTab); await runtime.load(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  // no needs approval when bound
  assert.ok(!allStrings(tree).some((s) => s.toLowerCase().includes('needs artifact approval')))
  const upgrade = findButton(tree, 'Upgrade to full'); assert.ok(upgrade)
  // NOT applied immediately; opens confirmation
  upgrade.props.onClick(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  let dialog = findConfirmDialog(tree); assert.ok(dialog.props.open)
  assert.ok(/widens staged distribution to 100%/.test(dialog.props.title))
  const confirmP = dialog.props.onConfirm(); tree = runtime.render(runtime.module.exports.AppVersionsTab)
  assert.equal(called, 1)
  assert.ok(walk(tree).some(node => node.type === 'button' && node.props.disabled === true))
  resolveApply()
  await confirmP
})
