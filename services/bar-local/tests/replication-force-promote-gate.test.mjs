import test from 'node:test'
import assert from 'node:assert/strict'
import { forcePromote } from '../dist/operations/replication.js'

const AUTHORITY_ID = '11111111-1111-4111-8111-111111111111'
const BUSINESS_ID = '22222222-2222-4222-8222-222222222222'
const OWNER_ID = '33333333-3333-4333-8333-333333333333'

const settings = {
  role: 'standby',
  coordinator: 'manual',
  adminDatabaseUrl: null,
  standbyAdminDatabaseUrl: 'postgresql://u:p@127.0.0.1:5432/bar_local',
  pgDataDir: '',
  pgBin: null,
  pgDump: '',
  pgRestore: ''
}

function validProof(overrides = {}) {
  return {
    provider_id: 'prov-1',
    proof_id: 'proof-1',
    case_id: 'case-1',
    old_host_id: 'host-old',
    old_storage_id: 'storage-old',
    system_identifier: 'sys-1',
    business_id: BUSINESS_ID,
    authority_id: AUTHORITY_ID,
    previous_epoch: 1,
    promotion_epoch: 2,
    final_wal_lsn: '0/100',
    old_host_powered_off: true,
    old_storage_write_access_revoked: true,
    completed_at: '2026-12-10T00:00:00.000Z',
    signature: 'sig-1',
    ...overrides
  }
}

function fakeDeps({ verifier } = {}) {
  const state = { promoted: false, logins: 0 }
  const client = {
    async query(sql) {
      const text = String(sql)
      if (text.includes('pg_last_wal_receive_lsn')) {
        return { rows: [{ in_recovery: true, receive_lsn: '0/100', replay_lsn: '0/100', replay_paused: false }] }
      }
      if (text.includes('FROM bar_local.authority WHERE singleton')) {
        return { rows: [{ id: AUTHORITY_ID, epoch: '1', business_id: BUSINESS_ID, system_identifier: 'sys-1' }] }
      }
      if (text.includes('pg_promote')) { state.promoted = true; return { rows: [{ promoted: true }] } }
      if (text.includes("current_setting('default_transaction_read_only')")) return { rows: [{ read_only: 'off' }] }
      if (text.includes('service_failover_promote')) return { rows: [{ result: { authority_epoch: '2' } }] }
      if (text.includes('pg_is_in_recovery() AS in_recovery')) return { rows: [{ in_recovery: false }] }
      if (text.includes('pg_current_wal_lsn')) return { rows: [{ lsn: '0/100' }] }
      if (text.includes('ALTER ROLE bar_local_runtime LOGIN')) state.logins += 1
      return { rows: [] }
    },
    async end() {}
  }
  return {
    state,
    deps: {
      connect: async () => client,
      now: () => new Date('2026-12-10T00:00:00.000Z'),
      sleep: async () => {},
      ...(verifier === undefined ? {} : { verifyVerifiedPromotionFence: verifier })
    }
  }
}

const baseOptions = {
  reason: 'Main server failed and is powered off',
  ownerStaffId: OWNER_ID,
  acknowledgedAt: '2026-12-10T00:00:00.000Z'
}

test('force promotion refuses without a trusted fence verifier, before any promotion', async () => {
  const { state, deps } = fakeDeps()
  await assert.rejects(
    forcePromote(settings, deps, { ...baseOptions, fenceProof: validProof() }),
    (error) => error.code === 'REPLICATION_FENCE_FAILED'
  )
  assert.equal(state.promoted, false)
  assert.equal(state.logins, 0)
})

test('force promotion refuses without a persisted fence proof', async () => {
  const { state, deps } = fakeDeps({ verifier: () => true })
  await assert.rejects(
    forcePromote(settings, deps, { ...baseOptions, fenceProof: null }),
    (error) => error.code === 'REPLICATION_FENCE_FAILED'
  )
  assert.equal(state.promoted, false)
})

test('force promotion refuses a proof bound to a different WAL position', async () => {
  const { state, deps } = fakeDeps({ verifier: () => true })
  await assert.rejects(
    forcePromote(settings, deps, { ...baseOptions, fenceProof: validProof({ final_wal_lsn: '0/200' }) }),
    (error) => error.code === 'REPLICATION_FENCE_FAILED'
  )
  assert.equal(state.promoted, false)
})

test('force promotion refuses when the trusted verifier rejects the proof', async () => {
  const { state, deps } = fakeDeps({ verifier: () => false })
  await assert.rejects(
    forcePromote(settings, deps, { ...baseOptions, fenceProof: validProof() }),
    (error) => error.code === 'REPLICATION_FENCE_FAILED'
  )
  assert.equal(state.promoted, false)
})

test('force promotion proceeds only with a verified, exactly bound fence proof', async () => {
  const seen = []
  const { state, deps } = fakeDeps({
    verifier: (proof, request) => { seen.push({ proof, request }); return true }
  })
  const report = await forcePromote(settings, deps, { ...baseOptions, fenceProof: validProof(), caseId: 'case-1' })
  assert.equal(report.ok, true)
  assert.equal(report.authority_state, 'promoted')
  assert.equal(state.promoted, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].request.system_identifier, 'sys-1')
  assert.equal(seen[0].request.previous_epoch, 1)
  assert.equal(seen[0].request.promotion_epoch, 2)
  assert.equal(seen[0].request.final_wal_lsn, '0/100')
})
