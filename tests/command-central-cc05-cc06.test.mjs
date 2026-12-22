import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
import {
  CC_ADVANCED_DESTINATIONS, CC_EVERYDAY_DESTINATIONS, CC_SECONDARY_DESTINATIONS,
  destinationForSection, primarySectionForDestination
} from '../src/renderer/src/components/command-central/destinations.js'
import {
  adaptSearchResults, groupSearchResults, initialHighlightIndex, moveHighlight, routeActionForResult
} from '../src/renderer/src/components/command-central/searchAdapter.js'
import {
  createInitialRouteState, legacySectionForRoute, reduceCcRoute
} from '../src/renderer/src/components/command-central/routeReducer.js'
import {
  buildWorkList, isLeadWorkStage, isLiveWorkStatus, normalizeWorkItemStates
} from '../src/renderer/src/components/command-central/workList.js'

test('large cached work lists rank valid dates first and break equal dates by stable identity', () => {
  const rows = [
    { id: 'z', status: 'open', created_at: 'invalid' },
    { id: 'b', status: 'open', created_at: '2026-12-22T10:00:00Z' },
    { id: 'a', status: 'open', created_at: '2026-12-22T10:00:00Z' },
    { id: 'c', status: 'open', created_at: '2026-12-22T09:00:00Z' }
  ]
  const result = buildWorkList({ data: { urgent_tickets: rows } })
  assert.deepEqual(result.items.map((item) => item.entityId), ['c', 'a', 'b', 'z'])
  assert.equal(result.countsBySource.failed_devices, null)
})

// ── CC03 destination alignment ─────────────────────────────────────────────

test('sidebar regroups into six everyday destinations plus Advanced footer', () => {
  assert.deepEqual(CC_EVERYDAY_DESTINATIONS.map((d) => d.label), [
    'Today', 'Customers', 'Support', 'Access & billing', 'Devices', 'History'
  ])
  assert.deepEqual(CC_ADVANCED_DESTINATIONS.map((d) => d.label), [
    'Communications', 'Releases & notices', 'Starter recovery', 'Admin Tools', 'Test Reset'
  ])
  // Every prior section stays reachable: secondaries + advanced cover the rest.
  const reachable = new Set([
    ...CC_EVERYDAY_DESTINATIONS.map((d) => d.section),
    ...Object.values(CC_SECONDARY_DESTINATIONS).flat().map((d) => d.section),
    ...CC_ADVANCED_DESTINATIONS.map((d) => d.section)
  ])
  for (const section of ['dashboard', 'companies', 'tickets', 'licensing', 'subscription-requests', 'finance', 'fleet', 'activity', 'leads', 'implementation', 'communications', 'releases', 'recovery', 'tools']) {
    assert.ok(reachable.has(section), `${section} reachable from a destination`)
  }
})

test('legacy aliases resolve to the right destination at the boundary', () => {
  assert.equal(destinationForSection('cockpit').destinationId, 'today')
  assert.equal(destinationForSection('companies').destinationId, 'customers')
  assert.equal(destinationForSection('leads').itemId, 'prospects')
  assert.equal(destinationForSection('implementation').itemId, 'managed-setup')
  assert.equal(destinationForSection('client-desk').destinationId, 'support')
  assert.equal(destinationForSection('tickets').destinationId, 'support')
  assert.equal(destinationForSection('accounting').itemId, 'finance')
  assert.equal(destinationForSection('bookkeeping').destinationId, 'access-billing')
  assert.equal(destinationForSection('health').destinationId, 'devices')
  assert.equal(destinationForSection('surfaces').destinationId, 'devices')
  assert.equal(destinationForSection('activity').destinationId, 'history')
  assert.equal(destinationForSection('broadcasts').location, 'advanced')
  assert.equal(destinationForSection('email-alerts').itemId, 'communications')
  assert.equal(destinationForSection('search').itemId, 'admin-tools')
  assert.equal(primarySectionForDestination('devices'), 'fleet')
  assert.equal(primarySectionForDestination('support'), 'tickets')
})

// ── CC05 typed search adapter ──────────────────────────────────────────────

test('adapter resolves typed identity from actual SQL shapes, never from titles', () => {
  const { results, dropped } = adaptSearchResults([
    { type: 'lodge', id: 'co-1', title: 'Motswedi', subtitle: 'Bar', icon: 'Home' },
    { type: 'ticket', id: 't-7', title: 'Cash-up disappeared', subtitle: 'Urgent — open', icon: 'LifeBuoy' },
    { type: 'license', id: 'lic-3', title: 'Pro — Motswedi', subtitle: 'active', icon: 'CreditCard' },
    { type: 'lead', id: 'lead-9', title: 'Ann', subtitle: 'Motswedi — new', icon: 'Users' },
    { type: 'device', id: 'rep-5', title: 'dev-1 (desktop)', subtitle: 'mismatch — Motswedi', icon: 'Server' }
  ])
  assert.equal(dropped, 0)
  const byType = Object.fromEntries(results.map((r) => [r.entityType, r]))
  // Lodge rows carry the company id as their id.
  assert.equal(byType.company.companyId, 'co-1')
  assert.equal(byType.company.entityId, 'co-1')
  assert.equal(byType.company.routeAction.recordType, 'company')
  // Ticket/licence/lead/device SQL rows carry no structured company id:
  // the adapter must not invent one from the title or subtitle.
  for (const type of ['ticket', 'license', 'lead', 'device']) {
    assert.equal(byType[type].companyId, null, `${type} companyId stays unknown`)
    assert.equal(byType[type].productId, null, `${type} productId stays unknown`)
    assert.ok(byType[type].entityId, `${type} keeps its immutable id`)
  }
  assert.equal(byType.ticket.routeAction.area, 'client-desk')
  assert.equal(byType.ticket.routeAction.view, 'support')
  assert.equal(byType.license.routeAction.area, 'licensing')
  assert.equal(byType.device.routeAction.area, 'platform')
  assert.equal(byType.device.routeAction.view, 'fleet')
})

test('adapter drops rows without a stable id/type and keeps explicit company/product fields', () => {
  const { results, dropped } = adaptSearchResults([
    { type: 'ticket', title: 'no id here' },
    { id: 'x-1', title: 'no type' },
    'not-a-row',
    { type: 'invoice', id: 'inv-1', title: 'INV-1', subtitle: 'due', lodge_id: 'co-9', product_id: 'bar' }
  ])
  assert.equal(dropped, 3)
  assert.equal(results.length, 1)
  assert.equal(results[0].companyId, 'co-9')
  assert.equal(results[0].productId, 'bar')
  assert.equal(results[0].destinationSection, 'finance')
  assert.deepEqual(adaptSearchResults(null), { results: [], dropped: 0 })
})

test('adapter consumes enriched rows: structured lodge/product ids navigate exactly', () => {
  const { results } = adaptSearchResults([
    { type: 'ticket', id: 't-7', title: 'Cash-up disappeared', subtitle: 'Urgent — open', icon: 'LifeBuoy', lodge_id: 'co-7', company_id: 'co-7', product_id: null },
    { type: 'license', id: 'lic-3', title: 'Pro — Motswedi', subtitle: 'active', icon: 'CreditCard', lodge_id: 'co-7', company_id: 'co-7', product_id: 'bar-pos' },
    { type: 'device', id: 'rep-5', title: 'dev-1 (desktop)', subtitle: 'mismatch — Motswedi', icon: 'Server', lodge_id: 'co-7', company_id: 'co-7', product_id: null },
    { type: 'lead', id: 'lead-9', title: 'Ann', subtitle: 'Motswedi — new', icon: 'Users', lodge_id: null, company_id: null, product_id: null }
  ])
  const byType = Object.fromEntries(results.map((r) => [r.entityType, r]))
  assert.equal(byType.ticket.companyId, 'co-7')
  assert.equal(byType.ticket.routeAction.companyId, 'co-7')
  assert.equal(byType.license.companyId, 'co-7')
  assert.equal(byType.license.productId, 'bar-pos')
  assert.equal(byType.license.routeAction.companyId, 'co-7')
  assert.equal(byType.device.companyId, 'co-7')
  // Leads carry no company identity even when enriched fields are present-but-null.
  assert.equal(byType.lead.companyId, null)
})

test('CC05 hosted search enrichment: structured ids, escaped wildcards, exact-ID match, deterministic order (source only)', () => {
  const sql = (() => { try { return read('supabase/migrations/20261215121000_command_central_search_enrichment.sql') } catch { return '' } })()
  assert.ok(sql, 'enrichment migration must exist')
  // Structured identity from source columns, never from titles.
  assert.match(sql, /l\.lodge_id::text as lodge_id/)
  assert.match(sql, /l\.product_id as product_id/)
  assert.match(sql, /t\.lodge_id::text as lodge_id/)
  assert.match(sql, /dhr\.lodge_id::text as lodge_id/)
  assert.match(sql, /null::text as lodge_id/)
  // Wildcard escaping + normalized query.
  assert.match(sql, /replace\(replace\(replace\(v_query/)
  assert.match(sql, /escape '\\'/)
  // Exact immutable-ID matches per type.
  assert.match(sql, /s\.lodge_id::text = v_query/)
  assert.match(sql, /l\.id::text = v_query/)
  assert.match(sql, /t\.id::text = v_query/)
  assert.match(sql, /ml\.id::text = v_query/)
  assert.match(sql, /dhr\.id::text = v_query/)
  // Deterministic ordering before LIMIT and a clamped limit.
  assert.match(sql, /least\(greatest\(coalesce\(p_limit, 20\), 1\), 100\)/)
  assert.match(sql, /order by lower\(t\.title\), t\.id/)
  // Access gate and grants preserved from the superseded definition.
  assert.match(sql, /app_is_service_role\(\) or public\.app_current_role\(\) = 'super_admin'/)
  assert.match(sql, /grant execute on function public\.app_global_search\(text, int\) to authenticated, service_role/)
  assert.match(sql, /not deployed/i)
})

test('exact ID matches rank first; ambiguous matches require explicit selection', () => {
  const rows = [
    { type: 'ticket', id: 't-1', title: 'Same title', subtitle: 'open' },
    { type: 'ticket', id: 't-2', title: 'Same title', subtitle: 'open' },
    { type: 'company', id: 't-1', title: 'T-One Lodge', subtitle: 'Lodge' }
  ]
  const { results } = adaptSearchResults(rows, 't-1')
  // The two exact-ID rows rank ahead of the non-exact row, order stable.
  assert.ok(results[0].exactMatch && results[1].exactMatch)
  assert.equal(results[2].entityId, 't-2')
  // Two exact matches + one other = ambiguous: nothing pre-highlighted.
  assert.equal(initialHighlightIndex(results, 't-1'), -1)
  // A unique exact ID may be highlighted for Enter.
  const single = adaptSearchResults([{ type: 'ticket', id: 't-9', title: 'Cash-up', subtitle: 'open' }], 't-9').results
  assert.equal(initialHighlightIndex(single, 't-9'), 0)
  // A lone result may be highlighted; several non-exact may not.
  assert.equal(initialHighlightIndex(single, 'cash'), 0)
  const many = adaptSearchResults(rows.slice(0, 2), 'Same').results
  assert.equal(initialHighlightIndex(many, 'Same'), -1)
  assert.equal(moveHighlight(-1, 1, 3), 0)
  assert.equal(moveHighlight(-1, -1, 3), 2)
  assert.equal(moveHighlight(2, 1, 3), 0)
  assert.equal(moveHighlight(0, 0, 0), -1)
})

test('Enter opens via OPEN_RECORD with area/view, and Back restores the prior record (CC05-A shape)', () => {
  const { results } = adaptSearchResults([
    { type: 'ticket', id: 't-42', title: 'Cash-up disappeared', subtitle: 'Urgent — open' }
  ], 't-42')
  const action = routeActionForResult(results[0])
  assert.equal(action.type, 'OPEN_RECORD')
  // From a company record, opening the ticket pushes that record on the stack.
  let state = createInitialRouteState('companies')
  state = reduceCcRoute(state, { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-1' })
  state = reduceCcRoute(state, action)
  assert.equal(state.route.recordType, 'ticket')
  assert.equal(state.route.recordId, 't-42')
  assert.equal(legacySectionForRoute(state.route), 'client-desk')
  state = reduceCcRoute(state, { type: 'BACK' })
  assert.equal(state.route.recordType, 'company')
  assert.equal(state.route.recordId, 'co-1')
})

test('OPEN_RECORD without area/view keeps prior behaviour; invalid area is ignored', () => {
  let state = createInitialRouteState('companies')
  state = reduceCcRoute(state, { type: 'OPEN_RECORD', recordType: 'company', recordId: 'co-2', area: 'nope', view: '' })
  assert.equal(state.route.area, 'companies')
  assert.equal(state.route.recordId, 'co-2')
  // Grouping preserves first-appearance order with flat keyboard indices intact.
  const { results } = adaptSearchResults([
    { type: 'ticket', id: 't-1', title: 'A' },
    { type: 'lodge', id: 'co-1', title: 'B' },
    { type: 'ticket', id: 't-2', title: 'C' }
  ])
  const groups = groupSearchResults(results)
  assert.deepEqual(groups.map((g) => g.entityType), ['ticket', 'company'])
  assert.equal(groups[0].items.length, 2)
})

// ── CC06 ranked work list ──────────────────────────────────────────────────

test('shared predicate: live statuses count, closed/resolved never do', () => {
  for (const s of ['open', 'acknowledged', 'in_progress', 'Open', 'IN_PROGRESS']) assert.ok(isLiveWorkStatus(s), s)
  for (const s of ['closed', 'resolved', 'Closed', '', null, undefined]) assert.ok(!isLiveWorkStatus(s), String(s))
  assert.ok(isLeadWorkStage('new') && isLeadWorkStage('contacted'))
  assert.ok(!isLeadWorkStage('won') && !isLeadWorkStage('lost') && !isLeadWorkStage('dropped'))
})

const NOW = Date.parse('2026-12-14T09:00:00Z')
function todayPayload(overrides = {}) {
  return {
    ok: true,
    failed_devices: [{ lodge_id: 'co-1', lodge_name: 'Motswedi', device_id: 'dev-1', client_type: 'desktop', issue_type: 'sync_failure', failed_queue_count: 3, reconciliation_state: 'mismatch', reported_at: '2026-12-14T08:00:00Z' }],
    urgent_tickets: [{ id: 't-1', title: 'Cash-up', priority: 'Urgent', status: 'acknowledged', created_at: '2026-12-13T10:00:00Z', company_name: 'Motswedi' }],
    overdue_bookings: [{ id: 'b-1', booking_number: 7, lodge_name: 'Reed House', balance: 400, days_overdue: 4, payment_status: 'partial' }],
    lead_followups: [{ id: 'l-1', contact_name: 'Ann', lodge_name: 'Reed', follow_up_at: '2026-12-13T09:00:00Z', stage: 'new', days_overdue: 1 }],
    trials_ending: [{ id: 'co-2', lodge_name: 'Trial Co', trial_ends_at: '2026-12-15T09:00:00Z', days_left: 1 }],
    recent_payments: [{ id: 'p-1', amount: 10 }],
    ...overrides
  }
}

test('work list ranks immediate → waiting/overdue → upcoming with reason and one next step', () => {
  const { items, unavailableSources, countsBySource } = buildWorkList({ data: todayPayload(), now: NOW })
  assert.deepEqual(unavailableSources, [])
  assert.deepEqual(items.map((i) => i.sourceKey), [
    'failed_devices', 'urgent_tickets', 'overdue_bookings', 'lead_followups', 'trials_ending'
  ])
  assert.deepEqual(items.map((i) => i.bucket), [0, 0, 1, 1, 2])
  for (const item of items) {
    assert.ok(item.reason, `${item.id} has a reason`)
    assert.ok(item.nextStep, `${item.id} has one next step`)
    assert.ok(item.section, `${item.id} routes somewhere`)
  }
  assert.equal(items[0].companyId, 'co-1')
  assert.equal(countsBySource.failed_devices, 1)
  // Recent payments are informational, never ranked work.
  assert.ok(!items.some((i) => i.sourceKey === 'recent_payments'))
})

test('closed/resolved tickets and won leads add no live urgency (CC06-A shape)', () => {
  const data = todayPayload({
    urgent_tickets: [
      { id: 't-live', title: 'Live', priority: 'Urgent', status: 'in_progress', created_at: '2026-12-13T10:00:00Z', company_name: 'A' },
      { id: 't-closed', title: 'Closed urgent', priority: 'Critical', status: 'closed', created_at: '2026-12-13T09:00:00Z', company_name: 'B' },
      { id: 't-resolved', title: 'Resolved', priority: 'Urgent', status: 'resolved', created_at: '2026-12-13T09:00:00Z', company_name: 'B' },
      { id: 't-live', title: 'Live (duplicate notice)', priority: 'Urgent', status: 'acknowledged', created_at: '2026-12-13T11:00:00Z', company_name: 'A' }
    ],
    lead_followups: [
      { id: 'l-won', contact_name: 'Won', lodge_name: 'A', follow_up_at: '2026-12-13T09:00:00Z', stage: 'won' }
    ]
  })
  const { items, countsBySource, totalObservations } = buildWorkList({ data, now: NOW })
  const tickets = items.filter((i) => i.sourceKey === 'urgent_tickets')
  assert.equal(tickets.length, 1)
  assert.equal(tickets[0].entityId, 't-live')
  assert.equal(tickets[0].observations, 2)
  assert.equal(countsBySource.urgent_tickets, 1)
  assert.equal(items.filter((i) => i.sourceKey === 'lead_followups').length, 0)
  assert.ok(totalObservations >= 1)
})

test('repeat device failures group under one issue per company+device', () => {
  const data = todayPayload({
    failed_devices: [
      { lodge_id: 'co-1', lodge_name: 'Motswedi', device_id: 'dev-1', client_type: 'desktop', issue_type: 'sync_failure', failed_queue_count: 2, reconciliation_state: 'ok', reported_at: '2026-12-14T07:00:00Z' },
      { lodge_id: 'co-1', lodge_name: 'Motswedi', device_id: 'dev-1', client_type: 'desktop', issue_type: 'mismatch', failed_queue_count: 5, reconciliation_state: 'mismatch', reported_at: '2026-12-14T08:30:00Z' },
      { lodge_id: 'co-1', lodge_name: 'Motswedi', device_id: 'dev-2', client_type: 'desktop', issue_type: 'sync_failure', failed_queue_count: 1, reconciliation_state: 'ok', reported_at: '2026-12-14T08:00:00Z' }
    ]
  })
  const { items, countsBySource } = buildWorkList({ data, now: NOW })
  const devices = items.filter((i) => i.sourceKey === 'failed_devices')
  assert.equal(devices.length, 2)
  assert.equal(countsBySource.failed_devices, 2)
  const dev1 = devices.find((i) => i.entityId === 'dev-1')
  assert.equal(dev1.observations, 2)
  assert.equal(dev1.dueAt, '2026-12-14T08:30:00Z')
  assert.match(dev1.reason, /5 failed/)
  assert.match(dev1.reason, /2 reports grouped/)
})

test('failed or missing sources are unavailable, never zero (CC06-B shape)', () => {
  const failed = buildWorkList({ data: null, loadFailed: true, now: NOW })
  assert.equal(failed.items.length, 0)
  assert.equal(failed.unavailableSources.length, 5)
  for (const source of failed.unavailableSources) assert.equal(failed.countsBySource[source.key], null)

  const refused = buildWorkList({ data: { ok: false, error: 'denied' }, now: NOW })
  assert.equal(refused.unavailableSources.length, 5)
  assert.equal(refused.items.length, 0)

  // One malformed section: only that source is unavailable; valid rows remain.
  const partial = buildWorkList({ data: todayPayload({ overdue_bookings: 'malformed' }), now: NOW })
  assert.deepEqual(partial.unavailableSources.map((s) => s.key), ['overdue_bookings'])
  assert.equal(partial.countsBySource.overdue_bookings, null)
  assert.ok(partial.items.length > 0)

  // A genuinely empty (array) section is a real zero, not unavailable.
  const empty = buildWorkList({ data: todayPayload({ failed_devices: [] }), now: NOW })
  assert.equal(empty.countsBySource.failed_devices, 0)
  assert.ok(!empty.unavailableSources.some((s) => s.key === 'failed_devices'))
})

test('CC06 persisted states annotate assignment and snooze hides until expiry', () => {
  const states = [{
    issue_id: 'urgent_tickets:t-1', assignee_email: 'ops@tsa.example', assignee_name: 'Ops',
    snooze_until: '2026-12-20T09:00:00Z', severity_at_snooze: 'high', version: 3,
    updated_by: 'master-1', updated_at: '2026-12-14T08:00:00Z'
  }]
  const { items, snoozedItems, totalLive, totalSnoozed } = buildWorkList({ data: todayPayload(), now: NOW, states })
  assert.ok(!items.some((i) => i.id === 'urgent_tickets:t-1'), 'snoozed issue leaves the active list')
  assert.equal(snoozedItems.length, 1)
  assert.equal(snoozedItems[0].id, 'urgent_tickets:t-1')
  assert.equal(snoozedItems[0].snoozed, true)
  assert.equal(snoozedItems[0].state.assignee, 'ops@tsa.example')
  assert.equal(snoozedItems[0].state.version, 3)
  assert.equal(totalSnoozed, 1)
  assert.equal(totalLive, items.length)

  // Expired snooze resurfaces in the active list, still annotated.
  const later = Date.parse('2026-12-21T09:00:00Z')
  const resurfaced = buildWorkList({ data: todayPayload(), now: later, states })
  const back = resurfaced.items.find((i) => i.id === 'urgent_tickets:t-1')
  assert.ok(back, 'expired snooze resurfaces the issue')
  assert.equal(back.state.assignee, 'ops@tsa.example')
  assert.equal(resurfaced.snoozedItems.length, 0)
})

test('CC06 worsened severity resurfaces a snoozed issue; explicit resolution suppresses it', () => {
  // t-1 is Urgent/high in the fixture; snoozed while medium -> worsened.
  const worsened = buildWorkList({
    data: todayPayload(), now: NOW,
    states: [{ issueId: 'urgent_tickets:t-1', snoozeUntil: '2026-12-20T09:00:00Z', severityAtSnooze: 'medium' }]
  })
  const back = worsened.items.find((i) => i.id === 'urgent_tickets:t-1')
  assert.ok(back, 'materially worsened issue resurfaces despite an unexpired snooze')
  assert.equal(back.resurfaced, true)

  const resolved = buildWorkList({
    data: todayPayload(), now: NOW,
    states: [{ issue_id: 'urgent_tickets:t-1', resolution: 'Fixed by till restart; verified with Motswedi', status: 'resolved' }]
  })
  assert.ok(!resolved.items.some((i) => i.id === 'urgent_tickets:t-1'))
  assert.equal(resolved.snoozedItems[0].resolvedByState, true)
  assert.equal(resolved.snoozedItems[0].state.resolution, 'Fixed by till restart; verified with Motswedi')
})

test('CC06 normalizeWorkItemStates accepts Map/object shapes and ignores malformed records', () => {
  const asMap = normalizeWorkItemStates(new Map([['urgent_tickets:t-1', { assignee: 'a@x', snooze_until: '2026-12-20T09:00:00Z' }]]))
  assert.equal(asMap.get('urgent_tickets:t-1').assignee, 'a@x')
  const asObject = normalizeWorkItemStates({ 'urgent_tickets:t-2': { assignee_id: 'user-2' } })
  assert.equal(asObject.get('urgent_tickets:t-2').assignee, 'user-2')
  const messy = normalizeWorkItemStates([null, 'junk', { assignee: 'no-key' }, { issue_id: '', assignee: 'blank' }, { issue_id: 'ok:1', version: 'x' }])
  assert.equal(messy.size, 1)
  assert.equal(messy.get('ok:1').version, null)
  assert.equal(normalizeWorkItemStates(undefined).size, 0)
})

test('CC06 persisted store: optimistic versioning, audit identity, fail-closed domain/IPC (source only)', () => {
  const sql = read('supabase/migrations/20261215129000_command_central_work_item_states.sql')
  assert.match(sql, /create table if not exists public\.cc_work_item_states/)
  assert.match(sql, /create or replace function public\.cc_set_work_item_state\(/)
  assert.match(sql, /VERSION_CONFLICT/)
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(format\('cc-work-item:%s'/)
  assert.match(sql, /grant execute on function public\.cc_set_work_item_state\(text,uuid,text,timestamptz,text,text,text,integer,text\) to service_role/)
  assert.doesNotMatch(sql, /grant execute on function public\.cc_set_work_item_state[^;]*authenticated/)
  assert.match(sql, /create or replace function public\.cc_list_work_item_states\(/)
  assert.match(sql, /not deployed/i)
  const domain = read('src/main/domains/automation.js')
  assert.match(domain, /adminRpc\('cc_list_work_item_states'/)
  assert.match(domain, /adminRpc\('cc_set_work_item_state'/)
  assert.match(domain, /p_actor_email: actorEmail/, 'actor is bound by Main, never the renderer')
  assert.match(domain, /Work-item assignment\/snooze storage is unavailable until the database update is applied/)
  const ipc = read('src/main/index.js')
  const setStart = ipc.indexOf("ipcMain.handle('admin:setWorkItemState'")
  assert.notEqual(setStart, -1)
  const setHandler = ipc.slice(setStart, setStart + 420)
  assert.match(setHandler, /requireFreshCommandCentralReauth\(\)/)
  assert.match(setHandler, /requireCapability\('command_central\.support\.manage'\)/)
  assert.match(setHandler, /admin\.email/)
  const today = read('src/renderer/src/components/AdminToday.jsx')
  assert.match(today, /getWorkItemStates\(null\)/)
  assert.match(today, /states: data\?\.work_item_states/)
  assert.match(today, /Snooze 1 day/)
  assert.match(today, /Assign to me/)
  assert.match(today, /Snoozed or resolved — resurfaces automatically/)
})
