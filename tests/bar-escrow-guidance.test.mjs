import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describeReplacementEscrowSession } from '../src/main/bar-local/escrowGuidance.js'

test('escrow availability reflects the saved workflow and current in-memory selection', () => {
  const state = { workflow: 'replacement_restore', replacement_cloud_key_source: 'vendor_escrow', replacement_cloud_package_id: 'package-a' }
  const selection = { key_source: 'vendor_escrow', cloud_package_id: 'package-a', escrow_passphrase: 'secret' }
  assert.equal(describeReplacementEscrowSession(state, selection), 'available')
  assert.equal(describeReplacementEscrowSession(state, null), 'unavailable')
  assert.equal(describeReplacementEscrowSession(state, { ...selection, cloud_package_id: 'package-b' }), 'unavailable')
  assert.equal(describeReplacementEscrowSession(state, { key_source: 'owner_bundle' }), 'unavailable')
  assert.equal(describeReplacementEscrowSession({ ...state, workflow: 'commission' }, selection), null)
  assert.equal(describeReplacementEscrowSession({ ...state, replacement_cloud_key_source: 'owner_bundle' }, selection), null)
  assert.equal(describeReplacementEscrowSession(null, null), null)
})

test('saved escrow source remains diagnosable after staged directory metadata is cleared', () => {
  const state = { workflow: 'replacement_restore', replacement_cloud_key_source: 'vendor_escrow', replacement_import_request_id: 'saved-request' }
  assert.equal(describeReplacementEscrowSession(state, null), 'unavailable')
  assert.equal(describeReplacementEscrowSession(state, { key_source: 'vendor_escrow' }), 'available')
})

test('unavailable escrow guidance blocks key-dependent actions and offers support only', () => {
  const wizard = readFileSync(new URL('../src/renderer/src/components/hospitality-pos/BarReplacementRestoreWizard.jsx', import.meta.url), 'utf8')
  assert.match(wizard, /Contact support to continue recovery\. Do not start another restore\./)
  assert.match(wizard, /hidden=\{setup\.replacement_escrow_session === 'unavailable'\}/)
  assert.match(wizard, /disabled=\{Boolean\(busy\) \|\| setup\?\.replacement_escrow_session === 'unavailable' \|\| !fenceConfirmed/)
  assert.match(wizard, /disabled=\{Boolean\(busy\) \|\| setup\?\.replacement_escrow_session === 'unavailable' \|\| restoreStatus\.promotion_ready/)
  assert.doesNotMatch(wizard, /use the matching separately held owner recovery-key bundle/)
})
