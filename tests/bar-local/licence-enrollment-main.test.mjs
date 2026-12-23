import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLicenceEnrollmentRequest, finishLicenceEnrollment, licenceEnrollmentScope, verifyLicenceEnrollment } from '../../src/main/bar-local/licenceEnrollment.js'
import { consumeCloudSyncIntent, recordCloudSyncIntent } from '../../src/shared/cloudSyncIntent.js'

const id = n => `${String(n).repeat(8)}-1111-4111-8111-${String(n).repeat(12)}`
const status = () => ({ authority_mode: 'bar_local', session_active: true, training: false,
  session: { business_id: id(1), device_id: id(2), authority_epoch: 3, staff: { id: id(3), role: 'owner' } },
  adapter: { authority: { business_id: id(1), authority_id: id(4), authority_epoch: 3 } } })
const account = { action: 'sign_in', email: 'Owner@Example.com', password: 'fixture password' }

test('only the live local owner can send a consented, exact scoped licence request', () => {
  const scope = licenceEnrollmentScope(status())
  const request = buildLicenceEnrollmentRequest(status(), { consent: true, account })
  assert.deepEqual(request, { consent: true, ...scope, account: { ...account, email: 'owner@example.com' } })
  for (const change of [s => { s.training = true }, s => { s.session_active = false },
    s => { s.session.staff.role = 'manager' }, s => { s.session.authority_epoch = 4 },
    s => { s.adapter.authority.business_id = id(5) }, s => { delete s.session.staff.id }]) {
    const s = status(); change(s)
    assert.equal(licenceEnrollmentScope(s), null)
    assert.throws(() => buildLicenceEnrollmentRequest(s, { consent: true, account }))
  }
  assert.throws(() => buildLicenceEnrollmentRequest(status(), { consent: false, account }))
  assert.throws(() => buildLicenceEnrollmentRequest(status(), { consent: true, account, authority_id: id(5) }))
  assert.throws(() => buildLicenceEnrollmentRequest(status(), { consent: true, account: { ...account, token: '123456' } }))
})

test('verification and resend carry only their required fields and response echoes must match', () => {
  for (const account of [{ action: 'verify', email: 'a@example.com', token: '123456' },
    { action: 'resend', email: 'a@example.com' }, { action: 'sign_up', email: 'a@example.com', password: 'fixture password' }]) {
    assert.deepEqual(buildLicenceEnrollmentRequest(status(), { consent: true, account }).account, account)
  }
  assert.throws(() => buildLicenceEnrollmentRequest(status(), { consent: true, account: { action: 'verify', email: 'a@example.com', token: 'abc' } }))
  const scope = licenceEnrollmentScope(status())
  const verified = { ...scope, status: 'verified', binding_id: id(5) }
  assert.deepEqual(verifyLicenceEnrollment({ ok: true, licence_enrollment: verified }, scope), verified)
  assert.equal(verifyLicenceEnrollment({ ok: true, licence_enrollment: { ...scope, status: 'verification_pending' } }, scope).status, 'verification_pending')
  assert.throws(() => verifyLicenceEnrollment({ ok: true, licence_enrollment: { ...verified, device_id: id(6) } }, scope))
  assert.throws(() => verifyLicenceEnrollment({ ok: true, licence_enrollment: { ...verified, binding_id: null } }, scope))
})

test('a failed refresh preserves the verified link and pending verification never refreshes', async () => {
  const verified = { status: 'verified', binding_id: id(5), ...licenceEnrollmentScope(status()) }
  const failed = await finishLicenceEnrollment(verified, async () => { throw Error('offline') })
  assert.deepEqual(failed, { ok: true, licence_enrollment: verified, refresh: { status: 'failed' } })
  const pending = await finishLicenceEnrollment({ status: 'verification_pending' }, async () => assert.fail('no refresh before verification'))
  assert.equal(pending.refresh, null)
  assert.equal((await finishLicenceEnrollment(verified, async () => ({ delivery_status: 'installed' }))).refresh.status, 'installed')
})

test('an owner continuation survives missing or foreign identity and is consumed only by the matching authority', () => {
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }
  assert.equal(recordCloudSyncIntent(storage, { kind: 'account', businessId: id(1), authorityId: id(4), authorityEpoch: 3 }), true)
  assert.equal(consumeCloudSyncIntent(storage, {}), null)
  assert.equal(consumeCloudSyncIntent(storage, { businessId: id(2), authorityId: id(4), authorityEpoch: 3 }), null)
  assert.equal(consumeCloudSyncIntent(storage, { businessId: id(1), authorityId: id(4), authorityEpoch: 3 }).kind, 'account')
  assert.equal(consumeCloudSyncIntent(storage, { businessId: id(1), authorityId: id(4), authorityEpoch: 3 }), null)
})
