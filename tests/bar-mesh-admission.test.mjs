import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import './helpers/domain-test-setup.mjs'
import { state } from '../src/main/state.js'

test('legacy mesh admission fences the authenticated product, tenant and session generation', async () => {
  const saved = { ...state }
  const cacheDir = mkdtempSync(join(tmpdir(), 'bar-mesh-admission-'))
  const product = globalThis.__TSA_BONNO_PRODUCT__
  try {
    globalThis.__TSA_BONNO_PRODUCT__ = 'hospitality-pos'
    Object.assign(state, {
      cacheDir, lodgeId: 'lodge-a', authSessionGeneration: 7, isOnline: false, replayAuthReady: false,
      authRuntimeStatus: { status: 'offline_trusted' },
      currentUser: { id: 'staff-a', lodge_id: 'lodge-a', business_classification: {
        verified: true, product_id: 'hospitality-pos', lodge_id: 'lodge-a', property_type: 'restaurant'
      } }
    })
    const auth = await import('../src/main/domains/authSession.js')
    const scope = auth.captureLegacyMeshAdmissionScope()
    assert.ok(scope)
    assert.equal(await auth.isLegacyMeshBusinessAdmitted(scope), true)
    state.authSessionGeneration += 1
    assert.equal(auth.isLegacyMeshAdmissionScopeCurrent(scope), false)
    assert.equal(await auth.isLegacyMeshBusinessAdmitted(scope), false)
    const current = auth.captureLegacyMeshAdmissionScope()
    state.currentUser = { ...state.currentUser, business_classification: { ...state.currentUser.business_classification, lodge_id: 'lodge-b' } }
    assert.equal(await auth.isLegacyMeshBusinessAdmitted(current), false)
    state.currentUser = { ...state.currentUser, business_classification: { ...state.currentUser.business_classification, lodge_id: 'lodge-a', hospitality_mode: 'bar_only' } }
    assert.equal(await auth.isLegacyMeshBusinessAdmitted(current), false)
    state.currentUser = { ...state.currentUser, lodge_id: 'lodge-b' }
    assert.equal(auth.captureLegacyMeshAdmissionScope(), null)
  } finally {
    Object.assign(state, saved)
    rmSync(cacheDir, { recursive: true, force: true })
    if (product === undefined) delete globalThis.__TSA_BONNO_PRODUCT__
    else globalThis.__TSA_BONNO_PRODUCT__ = product
  }
})
