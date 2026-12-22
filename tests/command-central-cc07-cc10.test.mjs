import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  CC_OPEN_TICKET_STATUSES,
  buildCredentialChooserOptions,
  isOpenTicketStatus,
  maskIdentifier,
  resolveChosenCredentialUser,
  resolveSupportSavePlan,
  sortRowsWithIdTieBreak,
  supportIntentFingerprint
} from '../src/renderer/src/utils/commandCentralCards.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Synthetic fixtures only — no live data.
const syntheticUsers = [
  { id: 'user-b', name: 'Second Admin', email: 'second.admin@example.test', role: 'admin', status: 'active', lodge_id: 'lodge-a' },
  { id: 'user-a', name: 'First Admin', email: 'first.admin@example.test', role: 'admin', status: 'active', lodge_id: 'lodge-a' },
  { id: 'user-c', name: 'Retired Manager', email: 'retired@example.test', role: 'manager', status: 'disabled', lodge_id: 'lodge-a' }
]

test('CC07/CC10 open predicate counts acknowledged work and excludes finished cases', () => {
  assert.deepEqual([...CC_OPEN_TICKET_STATUSES], ['open', 'acknowledged', 'in_progress'])
  for (const status of ['open', 'acknowledged', 'in_progress', 'OPEN', ' In_Progress ']) {
    assert.equal(isOpenTicketStatus(status), true, status)
  }
  for (const status of ['resolved', 'closed', '', null, undefined]) {
    assert.equal(isOpenTicketStatus(status), false, String(status))
  }
})

test('CC07 directory sort is stable with lodge_id tie-break in both directions', () => {
  const rows = [
    { lodge_id: 'lodge-c', lodge_name: 'Sunset Lodge' },
    { lodge_id: 'lodge-a', lodge_name: 'Sunset Lodge' },
    { lodge_id: 'lodge-b', lodge_name: 'Sunset Lodge' },
    { lodge_id: 'lodge-d', lodge_name: 'Alpha Lodge' }
  ]
  const asc = sortRowsWithIdTieBreak(rows, 'lodge_name', 'asc').map((r) => r.lodge_id)
  assert.deepEqual(asc, ['lodge-d', 'lodge-a', 'lodge-b', 'lodge-c'])
  const desc = sortRowsWithIdTieBreak(rows, 'lodge_name', 'desc').map((r) => r.lodge_id)
  assert.deepEqual(desc, ['lodge-a', 'lodge-b', 'lodge-c', 'lodge-d'], 'ties keep ascending ID order even when descending')
  // Input is not mutated.
  assert.deepEqual(rows.map((r) => r.lodge_id), ['lodge-c', 'lodge-a', 'lodge-b', 'lodge-d'])
})

test('CC09 chooser masks identifiers and flags inactive accounts without auto-selecting', () => {
  assert.equal(maskIdentifier('first.admin@example.test'), 'f•••@example.test')
  assert.equal(maskIdentifier(''), 'no identifier on file')
  const options = buildCredentialChooserOptions(syntheticUsers)
  assert.equal(options.length, 3)
  assert.equal(options[0].id, 'user-a', 'options sorted by name: First Admin before Second Admin regardless of response order')
  const retired = options.find((o) => o.id === 'user-c')
  assert.equal(retired.active, false)
  assert.match(retired.label, /disabled — PIN reset unavailable/)
  assert.doesNotMatch(options.map((o) => o.label).join(' '), /first\.admin@/)
})

test('CC09 execution re-resolution refuses gone, wrong-scope and inactive targets with no substitute', () => {
  assert.equal(resolveChosenCredentialUser(syntheticUsers, 'user-b', 'lodge-a').ok, true)
  assert.equal(resolveChosenCredentialUser(syntheticUsers, 'user-b', 'lodge-a').user.id, 'user-b')
  assert.equal(resolveChosenCredentialUser(syntheticUsers, '', 'lodge-a').code, 'no_choice')
  assert.equal(resolveChosenCredentialUser(syntheticUsers, 'user-missing', 'lodge-a').code, 'target_gone')
  assert.equal(resolveChosenCredentialUser(syntheticUsers, 'user-c', 'lodge-a').code, 'inactive')
  const wrongScope = resolveChosenCredentialUser(
    [{ ...syntheticUsers[0], lodge_id: 'lodge-other' }],
    'user-b',
    'lodge-a'
  )
  assert.equal(wrongScope.code, 'wrong_scope')
})

test('CC10 save intent never degrades a nonempty body to status-only', () => {
  const reply = resolveSupportSavePlan({ body: '  Please advise  ', status: 'resolved', currentStatus: 'open' })
  assert.equal(reply.mode, 'message')
  assert.equal(reply.kind, 'reply')
  assert.equal(reply.body, 'Please advise')

  const reopen = resolveSupportSavePlan({ body: 'Still broken', status: 'open', currentStatus: 'closed' })
  assert.equal(reopen.kind, 'reopen')
  assert.equal(reopen.mode, 'message')

  const statusOnly = resolveSupportSavePlan({ body: '   ', status: 'acknowledged', currentStatus: 'open' })
  assert.deepEqual({ kind: statusOnly.kind, mode: statusOnly.mode }, { kind: 'status', mode: 'status' })

  const noop = resolveSupportSavePlan({ body: '', status: 'open', currentStatus: 'open' })
  assert.equal(noop.kind, 'noop')

  const fingerprint = supportIntentFingerprint('ticket-1', reply)
  assert.equal(fingerprint, supportIntentFingerprint('ticket-1', reply))
  assert.notEqual(fingerprint, supportIntentFingerprint('ticket-1', reopen))
})

test('CC07 getCompanyStats splits maintenance and support counts under the CC06 open predicate', () => {
  const admin = read('src/main/domains/admin.js')
  const stats = admin.slice(admin.indexOf('export async function getCompanyStats'), admin.indexOf('export async function getLicenses'))
  assert.match(stats, /OPEN_TICKET_STATUSES = \['open', 'acknowledged', 'in_progress'\]/)
  assert.match(stats, /from\('maintenance_tickets'\)[^;]*\.in\('status', OPEN_TICKET_STATUSES\)/)
  assert.match(stats, /from\('support_tickets'\)[^;]*\.in\('status', OPEN_TICKET_STATUSES\)/)
  assert.match(stats, /open_maintenance: maintenance\.count/)
  assert.match(stats, /open_support: supportTickets\.count/)
})

test('CC10 addSupportTicketMessage forwards the operation ID and never silently downgrades closed', () => {
  const admin = read('src/main/domains/admin.js')
  const fn = admin.slice(admin.indexOf('export async function addSupportTicketMessage'), admin.indexOf('export async function deleteSupportTicket'))
  assert.match(fn, /p_operation_id: operationId/)
  assert.match(fn, /replayed/)
  assert.doesNotMatch(fn, /p_status: 'resolved'/)
})

test('CC10 internal-note intent never changes status and fingerprints apart from customer replies', () => {
  const note = resolveSupportSavePlan({ body: 'Asked supplier for logs', status: 'resolved', currentStatus: 'open', internal: true })
  assert.equal(note.kind, 'internal_note')
  assert.equal(note.mode, 'message')
  assert.equal(note.internal, true)
  assert.equal(note.status, 'open', 'internal notes keep the current status (no silent resolve/reopen)')
  const reply = resolveSupportSavePlan({ body: 'Asked supplier for logs', status: 'open', currentStatus: 'open' })
  assert.notEqual(
    supportIntentFingerprint('ticket-1', note),
    supportIntentFingerprint('ticket-1', reply),
    'the same text as a customer reply is a different intent'
  )
})

test('CC10 hosted internal-note store: visibility backfill, isolated RPC, lodge views exclude internal (source only)', () => {
  const sql = read('supabase/migrations/20261215123000_command_central_support_internal_notes.sql')
  assert.match(sql, /add column if not exists visibility text not null default 'customer'/)
  assert.match(sql, /check \(visibility in \('customer', 'internal'\)\)/)
  assert.match(sql, /metadata->>'source' = 'command_central_update'/)
  assert.match(sql, /create or replace function public\.add_support_ticket_internal_note\(/)
  assert.match(sql, /'internal'/)
  assert.match(sql, /idempotency_conflict/)
  assert.match(sql, /grant execute on function public\.add_support_ticket_internal_note\(uuid,uuid,text,text,text,text,text,text\) to service_role/)
  assert.doesNotMatch(sql, /grant execute on function public\.add_support_ticket_internal_note[^;]*authenticated/)
  // Lodge-facing thread + unread paths exclude internal rows.
  assert.equal(sql.split(/<> 'internal'/).length - 1, 3)
  assert.match(sql, /not deployed/i)
})

test('CC10 domain/IPC/renderer: internal routing fail-closed, audited archive/restore, persisted scoped drafts', () => {
  const admin = read('src/main/domains/admin.js')
  const addFn = admin.slice(admin.indexOf('export async function addSupportTicketMessage'), admin.indexOf('export async function transitionSupportTicketArchive'))
  assert.match(addFn, /rpc\('add_support_ticket_internal_note'/)
  const internalBranch = addFn.slice(addFn.indexOf("payload.visibility === 'internal'"), addFn.indexOf('// CC10: forward'))
  assert.doesNotMatch(internalBranch, /add_lodge_support_ticket_message/, 'internal notes never fall back to the customer reply path')
  assert.match(addFn, /Internal notes are unavailable until the database support update is applied/)
  assert.match(admin, /visibility: 'internal',\s*\n\s*metadata: \{ source: 'command_central_update' \}/)
  const archiveFn = admin.slice(admin.indexOf('async function transitionSupportTicketArchive'), admin.indexOf('export async function deleteSupportTicket'))
  assert.match(archiveFn, /cleanReason\.length < 8/)
  assert.match(archiveFn, /support_ticket_archived/)
  assert.match(archiveFn, /support_ticket_restored/)
  assert.match(archiveFn, /\.eq\('status', ticket\.status\)/)
  const ipc = read('src/main/index.js')
  for (const channel of ['admin:archiveSupportTicket', 'admin:restoreSupportTicket', 'admin:updateSupportTicket', 'admin:addSupportTicketMessage']) {
    const start = ipc.indexOf(`ipcMain.handle('${channel}'`)
    assert.notEqual(start, -1, `${channel} handler exists`)
    assert.match(ipc.slice(start, start + 400), /requireCapability\('command_central\.support\.manage'\)/, `${channel} requires support capability`)
  }
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  assert.match(component, /Internal note only — never shown to the customer/)
  assert.match(component, /visibility: plan\.internal \? 'internal' : 'customer'/)
  assert.match(component, /window\.api\.admin\.applyCommandCentralSupportCase\(intent\)/)
  assert.match(component, /saveSupportLifecycleIntent\(window\.localStorage/)
  assert.match(component, /cc10-support-draft:/)
  assert.match(component, /'closed', 'archived'/)
})

test('CC07 Companies detail uses one scoped loader keyed by selected company ID', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const companies = component.slice(component.indexOf('function Companies'), component.indexOf('function parseUpgradeRequest'))
  assert.match(companies, /const \[selectedId, setSelectedId\] = useState/)
  assert.match(companies, /`company-stats:\$\{selected\.lodge_id\}`/)
  assert.match(companies, /callDecodedAdminApi\('getCompanyStats'/)
  assert.match(companies, /sortRowsWithIdTieBreak\(visibleCompanies, companySortKey, companySortDir, 'lodge_id'\)/)
  assert.match(companies, /Open maintenance tickets/)
  assert.match(companies, /Open support tickets/)
  assert.match(companies, /hospitality-pos/)
  const client360 = read('src/renderer/src/components/Client360.jsx')
  assert.match(client360, /`client360:\$\{lodgeId\}:\$\{scope\}`/)
  assert.match(client360, /client360Scope\(company\?\.lodge_id, user, authRuntimeStatus\)/)
  assert.match(client360, /evidenceFence\.current\.isCurrent\(request\)/)
  assert.match(client360, /useScopedRead\(/)
  assert.match(client360, /getCommandCentralSupportPage\(lodgeId/)
  assert.match(client360, /supportPage\?\.open_count/)
})

test('CC09 staff view keeps only the target-bound PIN opener; obsolete editors and first-admin lookup are gone', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const companies = component.slice(component.indexOf('function Companies'), component.indexOf('function parseUpgradeRequest'))
  assert.doesNotMatch(companies, /users\.find\(u => u\.role === 'admin'\)/)
  assert.doesNotMatch(companies, /resetCompanyUserPassword/)
  assert.doesNotMatch(companies, /updateCompanyUserPwaAccess/)
  assert.doesNotMatch(companies, /Reset Admin Password/)
  assert.match(companies, /buildCredentialChooserOptions\(pinResetUsers\)/)
  assert.match(companies, /Choose the staff account…/)
  const confirm = companies.slice(companies.indexOf('const confirmPinReset'), companies.indexOf('return (', companies.indexOf('const confirmPinReset')))
  assert.match(confirm, /getCompanyUsers\(pinResetTarget\.lodge_id\)/, 'fresh user list is fetched at execution')
  assert.match(confirm, /resolveChosenCredentialUser\(/)
  assert.doesNotMatch(confirm, /toast\.success\(`[^`]*\$\{pin\}/, 'the PIN value never appears in a toast')
})

test('CC10 SupportTickets refuses instead of degrading, keeps scoped drafts, and drops the trash/delete dialog', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const support = component.slice(component.indexOf('function SupportTickets'), component.indexOf('// ═', component.indexOf('function SupportTickets') + 10))
  assert.match(support, /resolveSupportSavePlan\(/)
  assert.match(support, /typeof window\.api\.admin\.addSupportTicketMessage !== 'function'/)
  assert.match(support, /Reply sending is unavailable/)
  assert.match(support, /operation_id: intent\.operationId/)
  assert.match(support, /savePendingSupportIntent\(window\.localStorage/)
  assert.match(support, /draftsRef\.current\.set\(draftKey\(detail\)/)
  assert.match(support, /clearDraft\(current\)/, 'confirmed saves clear the scoped draft via the shared helper')
  assert.doesNotMatch(support, /!!confirmState\?\.type === 'ticket'/)
  assert.doesNotMatch(support, /<Trash2 size=\{13\} \/>/)
  assert.doesNotMatch(support, /deleteSupportTicket/)
})
