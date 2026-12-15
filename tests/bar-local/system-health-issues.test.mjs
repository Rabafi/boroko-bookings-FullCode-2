import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HEALTH_RETRY_BASE_MS,
  HEALTH_RETRY_MAX_MS,
  buildSignedOutDiagnosticSummary,
  classifyHealthFailure,
  classifySignedOutStatus,
  collapseHealthIssues,
  healthRetryDelayMs,
  healthIssueKey,
  nextHealthBackoffMs,
  resolveHealthIssues,
  upsertHealthIssue,
} from '../../src/shared/systemHealthIssues.js'

const half = () => 0.5

test('backoff keeps the 15s first cadence, doubles, jitters and caps', () => {
  assert.equal(nextHealthBackoffMs(0, half), HEALTH_RETRY_BASE_MS)
  assert.equal(nextHealthBackoffMs(1, half), HEALTH_RETRY_BASE_MS * 2)
  assert.equal(nextHealthBackoffMs(2, half), HEALTH_RETRY_BASE_MS * 4)
  assert.equal(nextHealthBackoffMs(30, half), HEALTH_RETRY_MAX_MS)
  // Jitter bounds at both random extremes stay inside the capped envelope.
  assert.equal(nextHealthBackoffMs(0, () => 0), Math.round(HEALTH_RETRY_BASE_MS * 0.85))
  assert.equal(nextHealthBackoffMs(0, () => 1), Math.round(HEALTH_RETRY_BASE_MS * 1.15))
  assert.equal(nextHealthBackoffMs(30, () => 1), HEALTH_RETRY_MAX_MS)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const delay = nextHealthBackoffMs(attempt, half)
    assert.ok(delay >= 1000 && delay <= HEALTH_RETRY_MAX_MS, `attempt ${attempt} delay ${delay} bounded`)
  }
})

test('retry stops for denied, signed-out, unsupported and invalid failures', () => {
  const stopCases = [
    [{ code: 'CAPABILITY_DENIED', message: 'nope' }, 'denied'],
    [{ code: 'TENANT_SCOPE_MISMATCH', message: 'nope' }, 'denied'],
    [new Error('SESSION_EXPIRED [support corr-1]: session expired'), 'signed-out'],
    [new Error('LOCAL_SERVICE_UPDATE_REQUIRED [support corr-2]: older service'), 'unsupported'],
    [new Error('This saved Local Bar service does not support this check yet.'), 'unsupported'],
    [{ code: 'VALIDATION_FAILED', message: 'bad input' }, 'invalid'],
    [new Error('Sign in to the local Bar before checking recovery and service status.'), 'signed-out'],
  ]
  for (const [error, category] of stopCases) {
    const classification = classifyHealthFailure(error)
    assert.equal(classification.category, category, JSON.stringify(error?.code || error?.message))
    assert.equal(classification.stop, true)
    assert.equal(healthRetryDelayMs(classification, 0, half), null)
    assert.ok(classification.nextAction.length > 0)
  }
})

test('transient failures retry with backoff; recovery-required is danger', () => {
  for (const error of [
    { code: 'SERVICE_UNAVAILABLE', message: 'down' },
    { code: 'DATABASE_UNAVAILABLE', message: 'down' },
    new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    new Error('Network request timed out'),
  ]) {
    const classification = classifyHealthFailure(error)
    assert.equal(classification.category, 'transient')
    assert.equal(classification.stop, false)
    assert.equal(healthRetryDelayMs(classification, 0, half), HEALTH_RETRY_BASE_MS)
  }
  const recoveryRequired = classifyHealthFailure({ code: 'RECOVERY_REQUIRED', message: 'recover' })
  assert.equal(recoveryRequired.category, 'transient')
  assert.equal(recoveryRequired.severity, 'danger')
})

test('issue keying keeps firstSeen, refreshes lastVerified and counts repeats', () => {
  const fields = { businessId: 'biz-1', authorityEpoch: 3, source: 'recovery-status', cause: 'transient', deviceOrJobId: 'this-bar-service' }
  const key = healthIssueKey(fields)
  assert.equal(key, healthIssueKey({ ...fields }))
  assert.notEqual(key, healthIssueKey({ ...fields, cause: 'denied' }))
  assert.notEqual(key, healthIssueKey({ ...fields, authorityEpoch: 4 }))

  let issues = upsertHealthIssue([], { ...fields, severity: 'warning', message: 'down', nextAction: 'retry' }, '2026-12-13T10:00:00.000Z')
  issues = upsertHealthIssue(issues, { ...fields, severity: 'warning', message: 'still down', nextAction: 'retry' }, '2026-12-13T10:05:00.000Z')
  assert.equal(issues.length, 1)
  assert.equal(issues[0].firstSeen, '2026-12-13T10:00:00.000Z')
  assert.equal(issues[0].lastVerified, '2026-12-13T10:05:00.000Z')
  assert.equal(issues[0].count, 2)
  assert.equal(issues[0].message, 'still down')
})

test('issues resolve only on matching positive evidence', () => {
  const fields = { businessId: 'biz-1', authorityEpoch: 3, source: 'readiness', cause: 'transient', deviceOrJobId: 'this-bar-service' }
  const issues = upsertHealthIssue([], { ...fields, severity: 'warning', message: 'down' }, '2026-12-13T10:00:00.000Z')
  const evidenceFor = (overrides) => [{ businessId: 'biz-1', authorityEpoch: 3, source: 'readiness', deviceOrJobId: 'this-bar-service', ...overrides }]
  assert.equal(resolveHealthIssues(issues, []).length, 1, 'no evidence never resolves')
  assert.equal(resolveHealthIssues(issues, evidenceFor({ authorityEpoch: 4 })).length, 1, 'other epoch keeps the issue')
  assert.equal(resolveHealthIssues(issues, evidenceFor({ source: 'backup-list' })).length, 1, 'other source keeps the issue')
  assert.equal(resolveHealthIssues(issues, evidenceFor({ businessId: 'biz-2' })).length, 1, 'other business keeps the issue')
  assert.equal(resolveHealthIssues(issues, evidenceFor({})).length, 0, 'matching verified read resolves')
})

test('repeated saved issues collapse under one cause with time span and severity', () => {
  const groups = collapseHealthIssues([
    { scope: 'pos_sale', message: 'Sale 12 failed to sync', severity: 'error', at: '2026-12-13T10:00:00.000Z' },
    { scope: 'pos_sale', message: 'Sale 99 failed to sync', at: '2026-12-13T10:30:00.000Z' },
    { scope: 'printer', message: 'Printer offline', at: '2026-12-13T11:00:00.000Z' },
  ])
  assert.equal(groups.length, 2)
  const sale = groups.find((group) => group.primary.message.includes('Sale'))
  assert.equal(sale.count, 2)
  assert.equal(sale.severity, 'danger', 'financial/error severity is never downgraded by collapse')
  assert.equal(sale.firstSeen, '2026-12-13T10:00:00.000Z')
  assert.equal(sale.lastSeen, '2026-12-13T10:30:00.000Z')
  assert.deepEqual(collapseHealthIssues([]), [])
  assert.deepEqual(collapseHealthIssues(null), [])
})

test('signed-out classifier distinguishes unreachable, starting, disk, permission, expired and recovery-required', () => {
  assert.equal(classifySignedOutStatus({ phase: 'service_down', service_reachable: false }).category, 'unreachable')
  assert.equal(classifySignedOutStatus({ phase: 'service_down' }).category, 'unreachable')
  assert.equal(classifySignedOutStatus({ phase: 'restarting', service_reachable: true }).category, 'starting')
  assert.equal(classifySignedOutStatus({ phase: 'database_disabled', service_reachable: true }).category, 'recovery-required')
  assert.equal(classifySignedOutStatus({ phase: 'database_down', service_reachable: true }).category, 'database-down')
  assert.equal(classifySignedOutStatus({ phase: 'ready', service_reachable: true, disk: { state: 'critical' } }).category, 'disk')
  assert.equal(classifySignedOutStatus({ phase: 'ready', service_reachable: true, disk: { state: 'warning' } }).category, 'disk')
  assert.equal(classifySignedOutStatus({ phase: 'ready', service_reachable: true, error_code: 'SESSION_EXPIRED' }).category, 'expired-session')
  assert.equal(classifySignedOutStatus({ phase: 'ready', service_reachable: true, error_code: 'CAPABILITY_DENIED' }).category, 'permission-refusal')
  assert.equal(classifySignedOutStatus({ phase: 'ready', service_reachable: true, disk: { state: 'ok' } }).category, 'ready')
  assert.equal(classifySignedOutStatus(null).category, 'unreachable')
})

test('signed-out diagnostic summary is allowlisted and never leaks poisoned fields', () => {
  const status = {
    phase: 'service_down',
    service_reachable: false,
    checked_at: '2026-12-13T12:00:00.000Z',
    error_code: 'SERVICE_UNAVAILABLE',
    database: { path: 'C:\\SecretPathXYZ\\db', business_name: 'SecretBarXYZ', device_id: 'device-XYZ-123', token: 'SECRET_TOKEN_XYZ' },
    disk: { state: 'unknown', free_bytes: 4096 },
    password: 'SECRET_PW_XYZ',
  }
  const text = buildSignedOutDiagnosticSummary({
    status,
    checkedAtIso: status.checked_at,
    lastReadyAtIso: '2026-12-13T11:00:00.000Z',
    appVersion: '1.2.3',
  })
  for (const leaked of ['SecretBarXYZ', 'device-XYZ-123', 'SecretPathXYZ', 'SECRET_TOKEN_XYZ', 'SECRET_PW_XYZ']) {
    assert.ok(!text.includes(leaked), `summary must not contain ${leaked}`)
  }
  assert.match(text, /format 1/)
  assert.match(text, /Category: unreachable/)
  assert.match(text, /Last successful stage: database ready at 2026-12-13T11:00:00\.000Z/)
  assert.match(text, /App version: 1\.2\.3/)
  assert.match(text, /Nothing was sent automatically/)
  const hostileVersion = buildSignedOutDiagnosticSummary({ status, appVersion: '../../etc/passwd' })
  assert.match(hostileVersion, /App version: unknown/)
})
