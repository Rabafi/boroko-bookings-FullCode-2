import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseBarLocalSetupReadiness } from '../../src/renderer/src/components/hospitality-pos/bar-local/hposSetupReadiness.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const page = readFileSync(join(root, 'src/renderer/src/components/hospitality-pos/HposSetupReadiness.jsx'), 'utf8')

const base = {
  ready: true,
  blockers: [],
  authority_epoch: 2,
  authority_id: 'authority-1',
  business_id: 'business-1',
  outlet_id: 'outlet-1',
  schema_version: '0093',
  commit_sequence: 12,
  cloud_export: 'integration_disabled',
}

test('local readiness parser accepts only the service core-gate contract', () => {
  const result = parseBarLocalSetupReadiness(base)
  assert.equal(result.readiness.ready, true)
  assert.deepEqual(result.blockers, [])
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, ready: false }), /inconsistent/)
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, cloud_export: 'enabled' }), /inconsistent/)
  assert.throws(() => parseBarLocalSetupReadiness({ ...base, blockers: [''] }), /incomplete/)
})

test('local blockers link to the original corrective pages and unknown states stay blocked', () => {
  const result = parseBarLocalSetupReadiness({ ...base, ready: false, blockers: ['empty_catalogue', 'no_active_staff', 'new_blocker'] })
  assert.deepEqual(result.blockers.map(({ code, route }) => [code, route]), [
    ['empty_catalogue', '/hpos/menu'],
    ['no_active_staff', '/staff'],
    ['new_blocker', '/hpos/system-health'],
  ])
  assert.match(result.blockers[2].label, /new blocker/)
  assert.equal(result.readiness.ready, false)
})

test('original setup page uses the local readiness bridge and skips cloud setup/hardware IPC', () => {
  const localBranch = page.slice(page.indexOf('if (localAuthority) {'), page.indexOf('const [status, hardware]'))
  assert.match(localBranch, /barLocal\?\.refreshReadiness\?\./)
  assert.match(localBranch, /parseBarLocalSetupReadiness/)
  assert.doesNotMatch(localBranch, /window\.api\?\.pos/)
  assert.match(page, /localAuthority \? \(/)
  assert.match(page, /Core service gates pass/)
  assert.match(page, /does not confirm full venue setup or hardware readiness/)
})
