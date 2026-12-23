import test from 'node:test'
import assert from 'node:assert/strict'
import { licenceViewIdentity, licenceViewScope, hasRecordedSignedLicence } from '../../src/shared/cloudSyncIntent.js'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const status = () => ({ authority_mode: 'bar_local', training: false, session_active: true,
  adapter: { authority: { business_id: id(1), authority_id: id(2), authority_epoch: 3 } },
  session: { business_id: id(1), authority_epoch: 3, device_id: id(4), staff: { staff_id: id(5), role: 'owner' } } })

test('licence view scope requires exact current authority and owner for account actions', () => {
  const original = status()
  const identity = licenceViewIdentity(original, true)
  assert.equal(identity.ownerId, id(5))
  for (const change of [s => { s.session.staff.role = 'cashier' }, s => { s.session.business_id = id(9) },
    s => { s.session.authority_epoch = 2 }, s => { s.session.device_id = '' }, s => { s.training = true },
    s => { s.session_active = false }, s => { s.adapter.authority.authority_id = '' }]) {
    const changed = status(); change(changed)
    assert.equal(licenceViewIdentity(changed, true), null)
  }
  const otherOwner = status(); otherOwner.session.staff.staff_id = id(6)
  const otherEpoch = status(); otherEpoch.adapter.authority.authority_epoch = 4; otherEpoch.session.authority_epoch = 4
  assert.notEqual(licenceViewScope(identity), licenceViewScope(licenceViewIdentity(otherOwner, true)))
  assert.notEqual(licenceViewScope(identity), licenceViewScope(licenceViewIdentity(otherEpoch, true)))
  const signedOut = status(); signedOut.session_active = false; signedOut.session = null
  assert.equal(licenceViewIdentity(signedOut)?.businessId, id(1))
  assert.equal(licenceViewIdentity(signedOut, true), null)
})

test('only the matching signed local projection records a licence, including base-only grants', () => {
  const identity = licenceViewIdentity(status(), true)
  const response = { ok: true, entitlement: { business_id: id(1), version: 1, features: [],
    digest: 'a'.repeat(64), signer_key_id: 'trusted-key' } }
  assert.equal(hasRecordedSignedLicence(response, identity), true)
  for (const change of [r => { r.ok = false }, r => { r.entitlement.business_id = id(9) },
    r => { r.entitlement.version = 0 }, r => { r.entitlement.digest = null },
    r => { r.entitlement.signer_key_id = '' }]) {
    const changed = structuredClone(response); change(changed)
    assert.equal(hasRecordedSignedLicence(changed, identity), false)
  }
  assert.equal(hasRecordedSignedLicence(response, null), false)
})
