import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  ADMIN_READ_SPECS,
  callDecodedAdminApi,
  createScopedReadGuard,
  decodeAdminResult
} from '../src/renderer/src/utils/adminApi.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('CC04 decoder distinguishes valid empty arrays from every failure envelope', () => {
  const spec = ADMIN_READ_SPECS.getActivityLogs
  const empty = decodeAdminResult('getActivityLogs', [], spec)
  assert.equal(empty.ok, true)
  assert.equal(empty.empty, true)
  assert.deepEqual(empty.value, [])

  for (const [result, code] of [
    [null, 'null_response'],
    [undefined, 'missing_response'],
    ['raw scalar', 'malformed_response'],
    [{ error: 'audit unavailable' }, 'explicit_error'],
    [{ ok: false, error: 'refused', }, 'explicit_error'],
    [{ ok: false }, 'ok_false'],
    [{ success: false }, 'success_false'],
    [{ results: [] }, 'malformed_container']
  ]) {
    const decoded = decodeAdminResult('getActivityLogs', result, spec)
    assert.equal(decoded.ok, false, JSON.stringify(result))
    assert.equal(decoded.error.code, code, JSON.stringify(result))
    assert.equal(decoded.value, null)
  }
})

test('CC04 decoder enforces row identity, row types and requested scope', () => {
  const scoped = { ...ADMIN_READ_SPECS.getActivityLogs, scopeId: 'lodge-b' }
  const valid = decodeAdminResult('getActivityLogs', [{ id: 'a1', lodge_id: 'lodge-b', action: 'x' }], scoped)
  assert.equal(valid.ok, true)

  const noId = decodeAdminResult('getActivityLogs', [{ lodge_id: 'lodge-b' }], scoped)
  assert.equal(noId.ok, false)
  assert.equal(noId.error.code, 'missing_row_identity')

  const wrongScope = decodeAdminResult('getActivityLogs', [{ id: 'a2', lodge_id: 'lodge-a' }], scoped)
  assert.equal(wrongScope.ok, false)
  assert.equal(wrongScope.error.code, 'scope_mismatch')

  const scalarRow = decodeAdminResult('getActivityLogs', [7], scoped)
  assert.equal(scalarRow.ok, false)
  assert.equal(scalarRow.error.code, 'malformed_row')

  const search = decodeAdminResult('globalSearch', { ok: true, results: [{ id: 't1', type: 'ticket', title: 'Cash-up' }] }, ADMIN_READ_SPECS.globalSearch)
  assert.equal(search.ok, true)
  assert.equal(search.value.length, 1)
  const searchNoType = decodeAdminResult('globalSearch', { ok: true, results: [{ id: 't1', title: 'Cash-up' }] }, ADMIN_READ_SPECS.globalSearch)
  assert.equal(searchNoType.ok, false)
  assert.equal(searchNoType.error.code, 'malformed_row')
  // The search RPC failure envelope used by Check-states must not decode
  // as an empty successful result set.
  const searchFailed = decodeAdminResult('globalSearch', { ok: false, error: 'Test lookup refused', results: [] }, ADMIN_READ_SPECS.globalSearch)
  assert.equal(searchFailed.ok, false)
  assert.match(searchFailed.error.message, /Test lookup refused/)
})

test('CC04 decoder accepts documented alternative containers and a null summary only where allowed', () => {
  const leads = decodeAdminResult('getMarketingLeads', { leads: [{ id: 'lead-1' }] }, ADMIN_READ_SPECS.getMarketingLeads)
  assert.equal(leads.ok, true)
  assert.equal(leads.value.length, 1)
  const bareLeads = decodeAdminResult('getMarketingLeads', [{ id: 'lead-2' }], ADMIN_READ_SPECS.getMarketingLeads)
  assert.equal(bareLeads.ok, true)

  const summary = decodeAdminResult('getFleetHealthSummary', null, ADMIN_READ_SPECS.getFleetHealthSummary)
  assert.equal(summary.ok, true)
  assert.equal(summary.value, null)
  const summaryArray = decodeAdminResult('getFleetHealthSummary', [], ADMIN_READ_SPECS.getFleetHealthSummary)
  assert.equal(summaryArray.ok, false)
})

test('CC04 push receipt requires a positive receipt shape', () => {
  const spec = ADMIN_READ_SPECS.pushUpdateNotification
  assert.equal(decodeAdminResult('pushUpdateNotification', { ok: true }, spec).ok, true)
  assert.equal(decodeAdminResult('pushUpdateNotification', { success: true }, spec).ok, true)
  for (const result of [[], {}, { ok: false, error: 'refused' }, null]) {
    const decoded = decodeAdminResult('pushUpdateNotification', result, spec)
    assert.equal(decoded.ok, false, JSON.stringify(result))
  }
  assert.equal(decodeAdminResult('pushUpdateNotification', [], spec).error.code, 'missing_receipt')
})

test('CC04 callDecodedAdminApi maps unavailable methods and transport rejections to failures', async () => {
  globalThis.window = { api: { admin: {} } }
  const unavailable = await callDecodedAdminApi('getActivityLogs', [], ADMIN_READ_SPECS.getActivityLogs)
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.error.code, 'method_unavailable')

  globalThis.window = { api: { admin: { getMarketingLeads: async () => { throw new Error('synthetic missing response') } } } }
  const rejected = await callDecodedAdminApi('getMarketingLeads', [{}], ADMIN_READ_SPECS.getMarketingLeads)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'transport_error')
  assert.match(rejected.error.message, /synthetic missing response/)

  globalThis.window = { api: { admin: { getMarketingLeads: async () => [] } } }
  const emptyOk = await callDecodedAdminApi('getMarketingLeads', [{}], ADMIN_READ_SPECS.getMarketingLeads)
  assert.equal(emptyOk.ok, true)
  assert.equal(emptyOk.empty, true)
})

test('CC04 scoped guard applies only the exact current key+sequence (A to B to A)', () => {
  const guard = createScopedReadGuard()
  const firstA = guard.begin('company-a')
  assert.equal(guard.isCurrent(firstA), true)
  const b = guard.begin('company-b')
  assert.equal(guard.isCurrent(firstA), false)
  assert.equal(guard.isCurrent(b), true)
  const secondA = guard.begin('company-a')
  assert.equal(guard.isCurrent(firstA), false, 'first A must stay stale after A to B to A')
  assert.equal(guard.isCurrent(b), false)
  assert.equal(guard.isCurrent(secondA), true)

  // A late failure from an older request must not end the current loading.
  let loading = true
  const settle = (request) => { if (guard.isCurrent(request)) loading = false }
  settle(firstA)
  assert.equal(loading, true)
  settle(secondA)
  assert.equal(loading, false)

  guard.invalidate()
  assert.equal(guard.isCurrent(secondA), false)
})

test('CC01 Fleet groups by complete lodge ID and Push confirmation is owned by PushTab', () => {
  const fleet = read('src/renderer/src/components/Fleet.jsx')
  const overview = fleet.slice(fleet.indexOf('function OverviewTab'), fleet.indexOf('function DevicesTab'))
  assert.match(overview, /function OverviewTab\(\{ onOpenDevice, onOpenCompany, companies = \[\] \}\)/)
  assert.match(overview, /new Map\(\)/)
  assert.match(overview, /companyById\.get\(lodgeId\)/)
  assert.doesNotMatch(overview, /co\.lodge_name ===/)
  assert.doesNotMatch(overview, /lodge_id\?\.slice\(0, 8\)|lodge_id\.slice\(0, 8\)/)
  assert.match(overview, /<button[^>]*type="button"[^>]*disabled=\{!canOpen\}/s)
  assert.match(overview, /No complete company ID was reported/)
  assert.match(fleet, /<OverviewTab onOpenDevice=\{setSelectedDevice\} onOpenCompany=\{onOpenCompany\} companies=\{companies\} \/>/)

  const push = fleet.slice(fleet.indexOf('function PushTab'), fleet.indexOf('export default function Fleet'))
  assert.match(push, /const \[confirmDraft, setConfirmDraft\] = useState\(null\)/)
  assert.match(push, /Object\.freeze\(\{\s*version,/)
  assert.match(push, /targets: Object\.freeze\(targets\.map/, 'CC19: draft freezes explicit device targets')
  assert.match(push, /open=\{confirmDraft !== null\}/)
  assert.match(push, /pushPendingRef\.current = true/)
  assert.doesNotMatch(push, /pushForm/)
  assert.doesNotMatch(push, /setConfirmPush/)
  assert.match(fleet, /FLEET_PUSH_DELIVERY_AVAILABLE = true/, 'CC19 scoped delivery wired; Main fails closed until hosted contract deploys')
  assert.match(push, /pushUpdateToDevices\(\{\s*operation_id: draft\.intentRef/)

  const parent = fleet.slice(fleet.indexOf('export default function Fleet'))
  assert.doesNotMatch(parent, /confirmPush/)
})

test('CC01 AdminCentral activity is scoped and Leads imports its error icon', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const companies = component.slice(component.indexOf('function Companies'), component.indexOf('function Licensing'))
  assert.doesNotMatch(companies, /activityLogs\.filter/)
  assert.match(companies, /callDecodedAdminApi\('getActivityLogs', \[\{ lodge_id: lodgeId, limit: 10 \}\]/)
  assert.match(companies, /scopeId: lodgeId/)
  assert.match(companies, /useScopedRead\(/)
  assert.match(component, /AlertCircle/)
  assert.match(component, /from 'lucide-react'/)
  assert.match(component, /callDecodedAdminApi\('getMarketingLeads'/)
  assert.match(component, /leadsReadGuardRef\.current\.isCurrent\(request\)/)
})

test('CC04 globalSearch failure is not reported as success by main or taskcenter', () => {
  const ipc = read('src/main/index.js')
  const handler = ipc.slice(ipc.indexOf("ipcMain.handle('admin:globalSearch'"), ipc.indexOf("ipcMain.handle('admin:bulkUpdateStatus'"))
  assert.match(handler, /ok: false/)
  assert.doesNotMatch(handler, /ok: true, results: \[\]/)
  const taskcenter = read('src/main/domains/taskcenter.js')
  const today = taskcenter.slice(taskcenter.indexOf('export async function getAdminToday'), taskcenter.indexOf('export async function bulkUpdateStatus'))
  assert.doesNotMatch(today, /data \|\| \{ ok: true/)
  assert.match(today, /returned no data/)
  assert.match(taskcenter, /returned no receipt/)
})
