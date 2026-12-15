
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const repo = process.cwd()
const read = (file) => fs.readFile(path.join(repo, file), 'utf8')

const adminSource = await read('src/main/domains/admin.js')
const resetStart = adminSource.indexOf('export async function runTestDataReset')
assert.ok(resetStart >= 0)
const resetSource = adminSource.slice(resetStart, adminSource.indexOf('\n}', resetStart) + 2).replace(/^export /, '')
const compileReset = new Function('dependencies', [
  'const { state, resetPreviewBindings, callTestDataResetPreviewRpc, latestTestResetAuditIdentity,',
  '  validateResetPreviewBinding, resetPreviewRevision, requireAdmin, logAdminActivity } = dependencies;',
  'return ' + resetSource
].join('\n'))
let arrivals = 0
let releaseBoth
const twoRechecks = new Promise((resolve) => { releaseBoth = resolve })
let mockResetDispatches = 0
const reset = compileReset({
  state: { isOnline: true, currentUser: { id: 'synthetic-actor' } },
  resetPreviewBindings: new Map([['one-binding', {}]]),
  callTestDataResetPreviewRpc: async () => {
    if (++arrivals === 2) releaseBoth()
    await twoRechecks
    return { counts: {} }
  },
  latestTestResetAuditIdentity: async () => 'audit:none',
  validateResetPreviewBinding: () => ({ ok: true }),
  resetPreviewRevision: () => 'unchanged',
  requireAdmin: () => ({ rpc: async (operation) => {
    assert.equal(operation, 'reset_test_data')
    mockResetDispatches++
    return { error: { message: 'mock transport stopped here' } }
  } }),
  logAdminActivity: () => { throw new Error('Not expected in this probe') }
})
await Promise.allSettled([
  reset('synthetic-site', { preview_binding_id: 'one-binding' }),
  reset('synthetic-site', { preview_binding_id: 'one-binding' })
])

const reportSource = await read('src/renderer/src/components/hospitality-pos/HposReports.jsx')
const localStart = reportSource.indexOf("    if (settings?.authority_mode === 'bar_local')", reportSource.indexOf('const load = useCallback'))
const localEnd = reportSource.indexOf('    if (sharedTillHistoryMode)', localStart)
assert.ok(localStart >= 0 && localEnd > localStart)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const load = new AsyncFunction(
  'settings', 'window', 'loadCompleteBarList', 'start', 'end', 'setServerControls', 'setOrders',
  'setVoidHistory', 'setReadCompleteness', 'setHistorySource', 'setLoading', 'setError',
  reportSource.slice(localStart, localEnd)
)
const { loadCompleteBarList } = await import(pathToFileURL(path.join(repo, 'src/shared/barLocalPagination.js')))
const syntheticSnapshots = []
const observed = {}
const scope = { business_id: 'Bar A', outlet_id: 'Outlet A', device_id: 'Till A', actor_staff_id: 'Staff A' }
const query = async (name) => {
  const result = name === 'sales.list'
    ? { data: [{ sale_id: 'receipt before concurrent sale', tenders: [] }], snapshot_watermark: 101, pagination: { has_more: false } }
    : { data: { dataset_complete: true, tender_complete: true, net_recorded_sales: '205.00' }, snapshot_watermark: 102 }
  syntheticSnapshots.push(result.snapshot_watermark)
  return { ...result, scope, complete: true, unavailable: [] }
}
const ignore = () => {}
await load({ authority_mode: 'bar_local' }, { api: { barLocal: { query } } }, loadCompleteBarList,
  '2026-12-01', '2026-12-14', (value) => { observed.controls = value }, (value) => { observed.rows = value },
  ignore, (value) => { observed.completeness = value }, ignore, ignore, (value) => { observed.error = value })

const modern = await import(pathToFileURL(path.join(repo, 'src/main/hardware/posHardwareAdapter.js')))
const legacy = await import(pathToFileURL(path.join(repo, 'legacy-pos/src/main/hardware/posHardwareAdapter.js')))
const journal = await import(pathToFileURL(path.join(repo, 'src/main/hardware/terminalDispatchJournal.js')))
const settings = {
  payment_terminal_mode: 'local_bridge',
  payment_terminal_provider: 'Synthetic',
  payment_terminal_bridge_url: 'http://127.0.0.1:9876/no-network',
  payment_terminal_timeout_ms: 1000
}
const request = { amount: 20, currency: 'BWP', reference: 'test-only', request_id: 'e166993f-83df-4465-bf1a-b8b87515b276' }
const providerCases = {
  matching: { status: 'declined', request_id: request.request_id, amount: 20, currency: 'BWP' },
  missingRequestEcho: { status: 'declined', amount: 20, currency: 'BWP' },
  wrongAmountAndCurrency: { status: 'declined', request_id: request.request_id, amount: 21, currency: 'USD' },
  contradictory: { status: 'approved', approved: false, request_id: request.request_id, amount: 20, currency: 'BWP' }
}
const findings = {}
const originalFetch = globalThis.fetch
try {
  for (const [surface, adapter] of Object.entries({ modern, legacy })) {
    findings[surface] = {}
    for (const [key, reply] of Object.entries(providerCases)) {
      globalThis.fetch = async () => new Response(JSON.stringify(reply))
      const result = await adapter.sendPaymentTerminalTotal(settings, { ...request, test: true })
      findings[surface][key] = { declined: result.declined, unresolved: result.unresolved }
    }
  }

  let fakeProviderDispatches = 0
  const privateFolder = await fs.mkdtemp(path.join(path.dirname((await import('node:url')).fileURLToPath(import.meta.url)), 'probe-journal-'))
  try {
    journal.setTerminalDispatchJournalPath(path.join(privateFolder, 'terminal.jsonl'))
    globalThis.fetch = async () => {
      fakeProviderDispatches++
      return new Response(JSON.stringify(providerCases.matching))
    }
    await Promise.all([
      modern.sendPaymentTerminalTotal(settings, request),
      modern.sendPaymentTerminalTotal(settings, request)
    ])
  } finally {
    journal.setTerminalDispatchJournalPath(null)
    await fs.unlink(path.join(privateFolder, 'terminal.jsonl')).catch(() => {})
    await fs.rmdir(privateFolder)
  }
  findings.modernDuplicateRequest = { requestIds: 1, fakeProviderDispatches }
} finally {
  globalThis.fetch = originalFetch
}

const actualShape = {};
const actualShapeQuery = (name) => query(name).then((result) => name === 'sales.list'
  ? { ...result, data: [{ id: '74ca7000-01d2-4206-9181-0e03962fd920', tenders: [] }] }
  : result);
await load({ authority_mode: 'bar_local' }, { api: { barLocal: { query: actualShapeQuery } } }, loadCompleteBarList,
  '2026-12-01', '2026-12-14', ignore, ignore, ignore, ignore, ignore, ignore, (value) => { actualShape.error = value });

console.log(JSON.stringify({
  F06_R12: findings,
  CC24: { previewBindings: 1, simulatedConcurrentRequests: 2, mockResetDispatches },
  R15: { syntheticSnapshots: syntheticSnapshots.slice(0, 2), observed, databaseShapedReceipt: actualShape }
}, null, 2))
