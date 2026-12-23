import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSignedOutDiagnosticSummary } from '../../src/shared/systemHealthIssues.js'

test('signed-out diagnostic rejects arbitrary status and classification strings', () => {
  const secret = 'PRIVATE_CUSTOMER_TOKEN'
  const summary = buildSignedOutDiagnosticSummary({
    status: { phase: secret, error_code: secret, disk: { state: secret, free_bytes: null } },
    classification: { category: secret, code: secret, nextStep: secret },
    checkedAtIso: secret, lastReadyAtIso: secret, appVersion: secret
  })
  assert.ok(!summary.includes(secret))
  assert.match(summary, /Database phase: unknown/)
  assert.match(summary, /Disk state: unknown\n/)
  assert.match(summary, /Reference: not recorded/)
  assert.match(summary, /App version: unknown/)
})

test('signed-out diagnostic retains recognized evidence and canonical timestamps', () => {
  const summary = buildSignedOutDiagnosticSummary({
    status: { phase: 'database_down', service_reachable: true, error_code: 'DATABASE_UNAVAILABLE', disk: { state: 'warning', free_bytes: 4096 } },
    checkedAtIso: '2026-12-13T12:00:00.000Z', lastReadyAtIso: '2026-12-13T11:00:00.000Z', appVersion: '1.5.8'
  })
  assert.match(summary, /Database phase: database_down/)
  assert.match(summary, /Result code: DATABASE_UNAVAILABLE/)
  assert.match(summary, /Disk state: warning \(4096 bytes free\)/)
  assert.match(summary, /App version: 1\.5\.8/)
  assert.match(summary, /Reference: 2026-12-13T12:00:00\.000Z/)
})
