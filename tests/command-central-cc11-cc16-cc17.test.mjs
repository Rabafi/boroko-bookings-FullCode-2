import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  buildEmailConfigPayload,
  buildLeadUpdatePayload,
  buildMarkAllPreview,
  buildNotificationCleanupPreview,
  createLeadEditState,
  decodeNotificationCleanupResult,
  decodeNotificationCountResult,
  decodeNotificationEventAckResult,
  dedupeOverdueFollowUps,
  filterLeadHistory,
  formatInstantForZoneInput,
  freezeBroadcastReview,
  groupNotificationEventsBySource,
  isBroadcastReviewCurrent,
  isLeadSaveConfirmed,
  isLeadStageTransitionAllowed,
  isLeadWorkStage,
  leadEditConflict,
  normalizeLeadStage,
  notificationEventTransportView,
  notificationMarkAllCandidates,
  reduceLeadEdit,
  resolveEmailSecretStateOnLoad,
  summarizeLeads,
  validateBroadcastDraft,
  validateLeadEdit,
  validateNotificationRuleRevision,
  zonedLocalToUtcIso
} from '../src/renderer/src/utils/commandCentralCards.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Synthetic fixtures only — no live data.
const syntheticLead = {
  id: 'lead-1',
  lodge_name: 'Reed House',
  contact_name: 'Ann Example',
  email: 'ann@example.test',
  status: 'contacted',
  stage: 'contacted',
  source: 'website',
  interest: 'hospitality-pos',
  estimated_value: 1200,
  probability: 40,
  currency: 'BWP',
  follow_up_at: '2026-12-20T07:00:00.000Z',
  sales_notes: 'Spoke briefly',
  lost_reason: '',
  converted_lodge_id: '',
  created_at: '2026-12-01T08:00:00.000Z',
  updated_at: '2026-12-10T08:00:00.000Z'
}

test('CC11 normaliser maps historic converted/dropped and quarantines unknown stages', () => {
  assert.deepEqual(normalizeLeadStage('converted').stage, 'won')
  assert.equal(normalizeLeadStage('converted').historic, true)
  const dropped = normalizeLeadStage({ stage: 'lost', status: 'dropped' })
  assert.equal(dropped.stage, 'lost')
  assert.equal(dropped.archived, true)
  const unknown = normalizeLeadStage({ stage: 'mystery', status: 'mystery' })
  assert.equal(unknown.stage, null)
  assert.equal(unknown.needsReview, true)
  assert.equal(isLeadWorkStage('new'), true)
  assert.equal(isLeadWorkStage('converted'), false, 'historic converted is terminal won work, not live follow-up')
  assert.equal(isLeadWorkStage('mystery'), false, 'review bucket is not live work')
  assert.equal(isLeadWorkStage({ stage: 'lost', status: 'dropped' }), false)
})

test('CC11 transitions refuse terminal rewrites, backwards-to-new and unknown sources', () => {
  assert.equal(isLeadStageTransitionAllowed('new', 'contacted'), true)
  assert.equal(isLeadStageTransitionAllowed('contacted', 'contacted'), true, 'same-stage notes edits stay allowed')
  assert.equal(isLeadStageTransitionAllowed('won', 'lost'), false)
  assert.equal(isLeadStageTransitionAllowed('lost', 'new'), false)
  assert.equal(isLeadStageTransitionAllowed('contacted', 'new'), false)
  assert.equal(isLeadStageTransitionAllowed('mystery', 'contacted'), false)
})

test('CC11 reducer owns one draft and converts zoned follow-up times to instants', () => {
  const draft = createLeadEditState(syntheticLead, { defaultTimeZone: 'Africa/Gaborone' })
  assert.equal(draft.baseStage, 'contacted')
  assert.equal(draft.follow_up_at, '2026-12-20T09:00', 'stored instant renders in the operator zone, not UTC wall time')
  const edited = reduceLeadEdit(draft, { type: 'field', field: 'probability', value: 55 })
  assert.equal(edited.probability, 55)
  assert.equal(reduceLeadEdit(edited, { type: 'field', field: 'not_a_field', value: 1 }), edited, 'unknown fields cannot enter the draft')
  assert.equal(zonedLocalToUtcIso('2026-12-20T09:00', 'Africa/Gaborone'), '2026-12-20T07:00:00.000Z')
  assert.equal(zonedLocalToUtcIso('2026-01-15T09:00', 'America/New_York'), '2026-01-15T14:00:00.000Z', 'EST offset')
  assert.equal(zonedLocalToUtcIso('2026-07-15T09:00', 'America/New_York'), '2026-07-15T13:00:00.000Z', 'EDT offset')
  assert.equal(zonedLocalToUtcIso('2026-12-20T09:00', 'Not/AZone'), null)
  assert.equal(formatInstantForZoneInput('2026-12-20T07:00:00.000Z', 'Africa/Gaborone'), '2026-12-20T09:00')
  const payload = buildLeadUpdatePayload(reduceLeadEdit(draft, { type: 'field', field: 'follow_up_at', value: '2026-12-21T09:00' }))
  assert.equal(payload.follow_up_at, '2026-12-21T07:00:00.000Z')
  assert.equal('owner' in payload, false, 'owner has no stored column and is never silently persisted')
  assert.equal('currency' in payload, false, 'currency is validated in the draft only (backend gap)')
})

test('CC11 validation covers probability, amount/currency, zoned demos, verified conversion and lost reasons', () => {
  const base = createLeadEditState(syntheticLead, { defaultTimeZone: 'Africa/Gaborone' })
  assert.equal(validateLeadEdit(base).ok, true)

  const badProbability = reduceLeadEdit(base, { type: 'field', field: 'probability', value: 140 })
  assert.match(validateLeadEdit(badProbability).errors.probability, /between 0 and 100/)
  const nanProbability = reduceLeadEdit(base, { type: 'field', field: 'probability', value: Number.NaN })
  assert.ok(validateLeadEdit(nanProbability).errors.probability)

  const noCurrency = reduceLeadEdit(base, { type: 'field', field: 'currency', value: '' })
  assert.match(validateLeadEdit(noCurrency).errors.currency, /3-letter currency/)
  const negative = reduceLeadEdit(base, { type: 'field', field: 'estimated_value', value: -5 })
  assert.match(validateLeadEdit(negative).errors.estimated_value, /0 or more/)

  const demoNoTime = reduceLeadEdit(base, { type: 'stage', stage: 'demo_scheduled' })
  const demoCleared = reduceLeadEdit(demoNoTime, { type: 'field', field: 'follow_up_at', value: '' })
  assert.match(validateLeadEdit(demoCleared).errors.follow_up_at, /date and time/)
  const demoNoZone = reduceLeadEdit(demoNoTime, { type: 'field', field: 'follow_up_timezone', value: '' })
  assert.match(validateLeadEdit(demoNoZone).errors.follow_up_timezone, /time zone/)

  const wonUnlinked = reduceLeadEdit(base, { type: 'stage', stage: 'won' })
  assert.match(validateLeadEdit(wonUnlinked, { knownCustomerIds: ['company-1'] }).errors.converted_lodge_id, /verified customer/)
  const wonWrongLink = reduceLeadEdit(wonUnlinked, { type: 'field', field: 'converted_lodge_id', value: 'company-unknown' })
  assert.match(validateLeadEdit(wonWrongLink, { knownCustomerIds: ['company-1'] }).errors.converted_lodge_id, /not a verified customer/)
  const wonLinked = reduceLeadEdit(wonUnlinked, { type: 'field', field: 'converted_lodge_id', value: 'company-1' })
  assert.equal(validateLeadEdit(wonLinked, { knownCustomerIds: ['company-1'] }).ok, true)

  const lostNoReason = reduceLeadEdit(base, { type: 'stage', stage: 'lost' })
  assert.match(validateLeadEdit(lostNoReason).errors.lost_reason, /reason this lead was lost/)
})

test('CC11 save confirmation rejects failure envelopes and keeps drafts retryable', () => {
  assert.equal(isLeadSaveConfirmed({ success: false, error: 'database refused' }, 'lead-1').ok, false)
  assert.equal(isLeadSaveConfirmed({ ok: false, count: 0 }, 'lead-1').ok, false)
  assert.equal(isLeadSaveConfirmed(undefined, 'lead-1').ok, false)
  assert.equal(isLeadSaveConfirmed({ id: 'lead-other' }, 'lead-1').ok, false, 'a different row never confirms this save')
  assert.equal(isLeadSaveConfirmed({ stage: 'won' }, 'lead-1').ok, false, 'no row identity, no confirmation')
  const confirmed = isLeadSaveConfirmed({ ...syntheticLead, stage: 'won' }, 'lead-1')
  assert.equal(confirmed.ok, true)
})

test('CC11 conflict detection, overdue dedupe, shared summary and dropped history agree', () => {
  const draft = createLeadEditState(syntheticLead, { defaultTimeZone: 'Africa/Gaborone' })
  assert.equal(leadEditConflict(draft, syntheticLead).conflict, false)
  const moved = { ...syntheticLead, stage: 'proposal_sent', updated_at: '2026-12-11T08:00:00.000Z' }
  assert.equal(leadEditConflict(draft, moved).conflict, true)

  const leads = [
    syntheticLead,
    { ...syntheticLead, id: 'lead-2', stage: 'won', status: 'won', follow_up_at: '2026-12-01T07:00:00.000Z' },
    { ...syntheticLead, id: 'lead-3', stage: 'lost', status: 'dropped', follow_up_at: '2026-12-01T07:00:00.000Z' },
    { ...syntheticLead, id: 'lead-4', stage: 'converted', status: 'converted', follow_up_at: '' },
    { ...syntheticLead, id: 'lead-5', stage: 'mystery', status: 'mystery', follow_up_at: '' },
    { ...syntheticLead, follow_up_at: '2026-12-20T07:00:00.000Z' }
  ]
  const now = Date.parse('2026-12-21T00:00:00.000Z')
  const overdue = dedupeOverdueFollowUps(leads, now)
  assert.deepEqual(overdue.map((l) => l.id), ['lead-1'], 'duplicate row and terminal/archived leads surface once at most')

  const summary = summarizeLeads(leads)
  assert.equal(summary.counts.contacted, 2)
  assert.equal(summary.counts.won, 2, 'won plus historic converted agree in one count')
  assert.equal(summary.archivedCount, 1)
  assert.equal(summary.reviewCount, 1)
  assert.equal(summary.totalActive, 4)
  assert.equal(summary.conversionRate, 50)

  const history = filterLeadHistory(leads, 'ann')
  assert.deepEqual(history.map((l) => l.id), ['lead-3'], 'dropped leads stay searchable in history')
  assert.deepEqual(filterLeadHistory(leads, 'nobody'), [])
})

test('CC16 explicit count decoder never surfaces failure as zero', () => {
  assert.deepEqual(decodeNotificationCountResult({ ok: true, count: 3 }), { ok: true, count: 3, empty: false })
  assert.equal(decodeNotificationCountResult({ ok: true, count: 0 }).empty, true, 'valid empty is distinct from failure')
  assert.equal(decodeNotificationCountResult({ count: 2 }).ok, true, 'legacy bare count remains compatible')
  assert.equal(decodeNotificationCountResult(4).count, 4, 'legacy bare number remains compatible')
  const failed = decodeNotificationCountResult({ ok: false, count: 0, error: 'database offline' })
  assert.equal(failed.ok, false)
  assert.equal(failed.count, null, 'failed mark/cleanup is null, never a displayed zero')
  assert.equal(decodeNotificationCountResult({ success: false, error: 'refused' }).ok, false)
  assert.equal(decodeNotificationCountResult(undefined).ok, false)
  assert.equal(decodeNotificationCountResult({ count: 'many' }).ok, false)
  assert.equal(decodeNotificationCleanupResult({ ok: false, count: 0, error: 'cleanup refused' }).ok, false)
  assert.equal(decodeNotificationCleanupResult({ ok: true, count: 0 }).ok, true)
})

test('CC16 mark-all preview freezes candidates and watermark so later alerts stay unread', () => {
  const notifications = [
    { id: 'n-1', type: 'warning', read_at: null, created_at: '2026-12-20T08:00:00.000Z' },
    { id: 'n-2', type: 'info', read_at: null, created_at: '2026-12-20T09:00:00.000Z' },
    { id: 'n-3', type: 'warning', read_at: '2026-12-20T10:00:00.000Z', created_at: '2026-12-20T10:00:00.000Z' }
  ]
  const preview = buildMarkAllPreview(notifications, { unread_only: true, type: 'warning' })
  assert.deepEqual(preview.candidateIds, ['n-1'])
  assert.equal(preview.watermarkAt, '2026-12-20T10:00:00.000Z', 'watermark is the newest loaded alert')
  assert.match(preview.filterLabel, /Type: warning/)
  notifications.push({ id: 'n-4', type: 'warning', read_at: null, created_at: '2026-12-20T11:00:00.000Z' })
  assert.deepEqual(notificationMarkAllCandidates(notifications, { type: 'warning' }), ['n-1', 'n-4'], 'the frozen preview list itself is unchanged')
  assert.equal(preview.candidateIds.includes('n-4'), false, 'arrivals after the preview are preserved unread')
})

test('CC16 rule revision validation, source grouping, ack receipts and cleanup preview', () => {
  assert.equal(validateNotificationRuleRevision({ rule_key: 'sync_failure', updated_at: '2026-12-01T00:00:00.000Z', severity: 'critical', channel: 'inbox', cooldown_minutes: 60, enabled: true }).ok, true)
  assert.equal(validateNotificationRuleRevision({ rule_key: 'sync_failure', severity: 'critical', channel: 'inbox', cooldown_minutes: 60, enabled: true }).ok, false, 'missing saved revision refuses')
  assert.equal(validateNotificationRuleRevision({ rule_key: 'x', updated_at: '2026-12-01T00:00:00.000Z', severity: 'loud', channel: 'inbox', cooldown_minutes: -1, enabled: true }).ok, false)

  const events = [
    { id: 'e-1', rule_key: 'sync_failure', entity_type: 'lodge', entity_id: 'lodge-1', entity_label: 'Reed', created_at: '2026-12-20T08:00:00.000Z', dispatched: false },
    { id: 'e-2', rule_key: 'sync_failure', entity_type: 'lodge', entity_id: 'lodge-1', entity_label: 'Reed', created_at: '2026-12-20T09:00:00.000Z', dispatched: false },
    { id: 'e-3', rule_key: 'trial_ending', entity_type: 'lodge', entity_id: 'lodge-2', entity_label: 'Mara', created_at: '2026-12-20T07:00:00.000Z', dispatched: true, dispatched_at: '2026-12-20T07:30:00.000Z', payload: { attempt_count: 2, recipient_count: 3, error_category: 'provider_timeout' } }
  ]
  const groups = groupNotificationEventsBySource(events)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].count, 2, 'identical source facts group under one outstanding issue')
  const view = notificationEventTransportView(events[2])
  assert.equal(view.attemptLabel, '2')
  assert.equal(view.recipientCountLabel, '3')
  assert.equal(view.lastErrorCategoryLabel, 'provider_timeout')
  assert.match(view.operatorStateLabel, /not provider proof/)
  assert.match(view.providerEvidenceLabel, /no provider receipt reported/)
  const undispatched = notificationEventTransportView(events[0])
  assert.equal(undispatched.attemptLabel, 'not reported')
  assert.equal(undispatched.recipientCountLabel, 'not reported')

  assert.equal(decodeNotificationEventAckResult({ ok: true, updated: 1 }).ok, true)
  assert.equal(decodeNotificationEventAckResult({ ok: false, error: 'refused' }).ok, false)
  assert.equal(decodeNotificationEventAckResult({}).ok, false)

  const now = Date.parse('2026-12-21T00:00:00.000Z')
  const preview = buildNotificationCleanupPreview([
    { id: 'n-old', created_at: '2026-08-01T00:00:00.000Z' },
    { id: 'n-new', created_at: '2026-12-20T00:00:00.000Z' }
  ], 90, now)
  assert.equal(preview.eligibleLoadedCount, 1)
  assert.equal(preview.loadedCount, 2)
  assert.equal(preview.oldestEligibleAt, '2026-08-01T00:00:00.000Z')
})

test('CC17 broadcast validation, freeze fingerprints and local-draft modes', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z')
  const draft = {
    title: '  Maintenance tonight  ',
    message: 'Counters close at 22:00.',
    productScope: 'all',
    audience: 'all_companies',
    zone: 'Africa/Gaborone',
    startAt: '2026-12-20T18:00',
    expiresAt: '2026-12-21T06:00'
  }
  const validation = validateBroadcastDraft(draft, now)
  assert.equal(validation.ok, true)
  assert.equal(validation.normalized.title, 'Maintenance tonight')
  assert.equal(validation.normalized.startIso, '2026-12-20T16:00:00.000Z')

  assert.equal(validateBroadcastDraft({ ...draft, zone: '' }, now).ok, false)
  assert.equal(validateBroadcastDraft({ ...draft, productScope: '' }, now).ok, false)
  assert.equal(validateBroadcastDraft({ ...draft, expiresAt: '2026-12-20T17:00' }, now).ok, false, 'expiry before start refuses')
  assert.equal(validateBroadcastDraft({ ...draft, startAt: '2026-12-19T18:00', expiresAt: '2026-12-19T20:00' }, now).ok, false, 'already-expired windows refuse')

  const frozen = freezeBroadcastReview(draft, { recipientCount: 12, excludedCount: 2, nowMs: now })
  assert.equal(frozen.ok, true)
  assert.equal(frozen.snapshot.scheduleMode, 'local_draft', 'future start cannot be honoured by the store yet')
  assert.equal(frozen.snapshot.recipientCount, 12)
  assert.equal(isBroadcastReviewCurrent(frozen.snapshot, draft, { recipientCount: 12, excludedCount: 2, nowMs: now }).current, true)
  assert.equal(isBroadcastReviewCurrent(frozen.snapshot, draft, { recipientCount: 13, excludedCount: 2, nowMs: now }).current, false, 'changed recipient count stale-blocks approval')

  const immediate = freezeBroadcastReview({ ...draft, startAt: '' }, { recipientCount: 12, excludedCount: 0, nowMs: now })
  assert.equal(immediate.snapshot.scheduleMode, 'post_now')
  const targeted = freezeBroadcastReview({ ...draft, startAt: '', productScope: 'hospitality-pos' }, { recipientCount: 5, excludedCount: 0, nowMs: now })
  assert.equal(targeted.snapshot.scheduleMode, 'local_draft', 'targeted posts never enqueue speculatively')
})

test('CC17 email secret states are explicit and credentials never round-trip', () => {
  assert.equal(resolveEmailSecretStateOnLoad('********'), 'unchanged')
  assert.equal(resolveEmailSecretStateOnLoad(''), 'unset')
  assert.equal(resolveEmailSecretStateOnLoad(null), 'unset')

  const unchanged = buildEmailConfigPayload({ host: 'smtp.example.test', port: '587', pass: '********' }, 'unchanged')
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.payload.pass, '********', 'unchanged sends only the sentinel; main keeps the stored secret')
  assert.equal(unchanged.payload.secretState, 'unchanged')

  const replaceEmpty = buildEmailConfigPayload({ host: 'smtp.example.test', port: 587, pass: '' }, 'replace')
  assert.equal(replaceEmpty.ok, false)
  const replaceSentinel = buildEmailConfigPayload({ host: 'smtp.example.test', port: 587, pass: '********' }, 'replace')
  assert.equal(replaceSentinel.ok, false, 'the placeholder is never accepted as a new password')
  const replace = buildEmailConfigPayload({ host: 'smtp.example.test', port: 587, pass: 'new-secret' }, 'replace')
  assert.equal(replace.payload.pass, 'new-secret')

  const cleared = buildEmailConfigPayload({ host: 'smtp.example.test', port: 587, pass: '********' }, 'clear')
  assert.equal(cleared.payload.pass, '')
  assert.equal(cleared.payload.secretState, 'clear')

  const badPort = buildEmailConfigPayload({ host: 'smtp.example.test', port: 'not-a-port', pass: 'x' }, 'replace')
  assert.equal(badPort.ok, false)
})

test('CC11 Leads save paths check envelopes and keep the editor on failure', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const leads = component.slice(component.indexOf('function Leads({'), component.indexOf('export default function AdminCentral()'))
  assert.match(leads, /useReducer\(reduceLeadEdit/)
  assert.match(leads, /isLeadSaveConfirmed\(result, id\)/)
  assert.match(leads, /validateLeadEdit\(editDraft/)
  assert.match(leads, /buildLeadUpdatePayload\(leadDraftRef\.current\)/)
  assert.match(leads, /writer\.write\(encodeLeadDraft\(leadDraftRef\.current\)\)/)
  assert.match(leads, /Your draft is kept/)
  assert.match(leads, /id="lead-interest-filter"/)
  assert.match(leads, /htmlFor="lead-interest-filter"/)
  assert.match(leads, /filterLeadHistory\(leads, historySearch\)/)
  assert.match(leads, /Archived dropped leads/)
  assert.match(leads, /dedupeOverdueFollowUps\(activeLeads\)/)
  assert.match(leads, /Dismiss for this session/)
  assert.match(leads, /leadEditConflict\(editDraft, freshEditRow\)/)
  assert.doesNotMatch(leads, /setEditForm/)
  const drawer = component.slice(component.indexOf('function LeadDrawer'), component.indexOf('function Leads({'))
  assert.match(drawer, /Mark Proposal Prepared/)
  assert.match(drawer, /Mark Demo Scheduled/)
  assert.doesNotMatch(drawer, /Send Proposal|Schedule Demo'/)
  assert.match(drawer, /no message is sent and no calendar invite is created/, 'honesty note is present in drawer copy')
})

test('CC11 Cockpit, Bulk and Today agree through the shared normaliser', () => {
  const cockpit = read('src/renderer/src/components/ExecutiveCockpit.jsx')
  assert.match(cockpit, /summarizeLeads\(/)
  assert.match(cockpit, /label: 'Won'/)
  assert.match(cockpit, /Dropped \(archived\)/)
  assert.doesNotMatch(cockpit, /status === 'converted'/)
  const bulk = read('src/renderer/src/components/BulkActions.jsx')
  assert.match(bulk, /normalizeLeadStage\(row\)/)
  assert.match(bulk, /needs review/)
  const workList = read('src/renderer/src/components/command-central/workList.js')
  assert.match(workList, /sharedIsLeadWorkStage/)
})

test('CC16 inbox decodes explicit results, mark-all is preview-frozen, rules never auto-evaluate', () => {
  const notifications = read('src/renderer/src/components/Notifications.jsx')
  assert.match(notifications, /decodeNotificationCountResult\(await window\.api\.admin\.getUnreadCount\(\)\)/)
  assert.match(notifications, /decodeNotificationCleanupResult\(await window\.api\.admin\.cleanupNotifications\(90\)\)/)
  assert.match(notifications, /buildMarkAllPreview\(notifications, filter/)
  assert.doesNotMatch(notifications, /markNotificationsRead\(null\)/)
  assert.match(notifications, /Unread state was not changed/)
  assert.match(notifications, /Retention preview:/)
  const rules = notifications.slice(notifications.indexOf('function RulesTab'), notifications.indexOf('function EventsTab'))
  assert.match(rules, /validateNotificationRuleRevision\(rule\)/)
  assert.match(rules, /groupNotificationEventsBySource/)
  assert.match(rules, /read-only/)
  assert.doesNotMatch(rules, /evaluateRule\(|evaluateAllRules\(/)
  const events = notifications.slice(notifications.indexOf('function EventsTab'))
  assert.match(events, /Events unavailable/)
  assert.match(events, /notificationEventTransportView\(ev\)/)
  assert.doesNotMatch(events, /markEventDispatched\(|decodeNotificationEventAckResult/)
  assert.match(events, /dispatch|delivery/i)
  assert.doesNotMatch(events, /window\.api\.admin\.getNotificationRules\(\)\.then/)
})

test('CC16 backend adapters stop failure-as-zero at domain and IPC layers', () => {
  const domain = read('src/main/domains/notifications.js')
  assert.match(domain, /if \(error\) throw error/)
  assert.doesNotMatch(domain, /if \(error\) return 0/)
  const automation = read('src/main/domains/automation.js')
  assert.doesNotMatch(automation, /getNotificationRules error:[\s\S]*?return \[\]/)
  const main = read('src/main/index.js')
  const markRead = main.slice(main.indexOf("ipcMain.handle('admin:markNotificationsRead'"), main.indexOf("ipcMain.handle('admin:cleanupNotifications'"))
  assert.match(markRead, /return \{ ok: true, count:/)
  assert.match(markRead, /return \{ ok: false, count: 0, error:/)
  const unread = main.slice(main.indexOf("ipcMain.handle('admin:getUnreadCount'"), main.indexOf("ipcMain.handle('admin:markNotificationsRead'"))
  assert.doesNotMatch(unread, /catch \{ return 0 \}/)
  const events = main.slice(main.indexOf("ipcMain.handle('admin:getNotificationEvents'"), main.indexOf("ipcMain.handle('admin:getNotificationEventSummary'"))
  assert.doesNotMatch(events, /catch \{ return \[\] \}/)
})

test('CC17 broadcasts freeze reviews, cancel makes zero calls, trash is a governed archive', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const broadcasts = component.slice(component.indexOf('function Broadcasts({'), component.indexOf('// SECTION: Support Tickets'))
  assert.match(broadcasts, /freezeBroadcastReview\(form/)
  assert.match(broadcasts, /isBroadcastReviewCurrent\(reviewSnapshot, form/)
  assert.match(broadcasts, /Local drafts \(not posted or sent\)/)
  assert.match(broadcasts, /Archive review/)
  assert.match(broadcasts, /Archive this announcement\?/)
  assert.doesNotMatch(broadcasts, /deleteBroadcast\(/)
  assert.doesNotMatch(broadcasts, /<Trash2/)
  const cancel = broadcasts.slice(broadcasts.indexOf('const cancelComposer'), broadcasts.indexOf('const copyDraftText'))
  assert.doesNotMatch(cancel, /window\.api\.admin\./, 'cancel produces zero calls')
  const post = broadcasts.slice(broadcasts.indexOf('const postReviewed'), broadcasts.indexOf('const toggle'))
  assert.match(post, /scheduleMode !== 'post_now'/)
  assert.match(post, /nothing was posted or sent/i)
})

test('CC17 email settings carry explicit secret states and main never returns credentials', () => {
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const email = component.slice(component.indexOf('function EmailSettings'), component.indexOf('function InvoicePreview'))
  assert.match(email, /buildEmailConfigPayload\(config/)
  assert.match(email, /Replace password/)
  assert.match(email, /Clear saved password/)
  assert.match(email, /Keep saved password instead/)
  assert.match(email, /stored separately from this installation/)
  assert.doesNotMatch(email, /no separate central store yet/)
  const main = read('src/main/index.js')
  const emailHandlers = main.slice(main.indexOf("ipcMain.handle('email:getConfig'"), main.indexOf("ipcMain.handle('email:sendLicense'"))
  assert.match(emailHandlers, /pass: config\.pass \? '\*\*\*\*\*\*\*\*' : ''/, 'read returns only the sentinel or empty')
  assert.match(emailHandlers, /state === 'clear'/)
  assert.match(emailHandlers, /state === 'unchanged'/)
  assert.match(emailHandlers, /requireCapability\('settings\.manage_general'\)/)
})

test('CC17 central/lodge email split: separate stores, master-only central scope, central senders use central config', () => {
  const store = read('src/main/emailNotifications.js')
  assert.match(store, /email-config-central\.json/)
  assert.match(store, /export function normalizeEmailConfigScope/)
  assert.match(store, /readEmailConfigFile\(configPath\('central'\)\) \|\| readEmailConfigFile\(configPath\('lodge'\)\)/, 'central read falls back to legacy shared file only until first central save')
  assert.match(store, /fs\.writeFileSync\(configPath\(scope\)/, 'saves write only the scoped store')
  const licenseSend = store.slice(store.indexOf('export async function sendLicenseEmail'), store.indexOf('export async function sendInvoiceEmail'))
  assert.match(licenseSend, /getEmailConfig\('central'\)/)
  const invoiceSend = store.slice(store.indexOf('export async function sendInvoiceEmail'), store.indexOf('export async function sendBookingInvoiceEmail'))
  assert.match(invoiceSend, /getEmailConfig\('central'\)/)
  const main = read('src/main/index.js')
  const handlers = main.slice(main.indexOf("ipcMain.handle('email:getConfig'"), main.indexOf("ipcMain.handle('email:sendLicense'"))
  assert.equal(handlers.split(/requireMasterAdmin\(\)/).length - 1, 3, 'central scope gates get/save/test to master admins')
  assert.match(handlers, /getEmailConfig\(configScope\)/)
  assert.match(handlers, /saveEmailConfig\(config, configScope\)/)
  const component = read('src/renderer/src/components/AdminCentral.jsx')
  const email = component.slice(component.indexOf('function EmailSettings'), component.indexOf('function InvoicePreview'))
  assert.match(email, /getConfig\('central'\)/)
  assert.match(email, /saveConfig\(built\.payload, 'central'\)/)
  const lodgeSettings = read('src/renderer/src/components/Settings.jsx')
  assert.doesNotMatch(lodgeSettings, /getConfig\('central'\)/, 'lodge settings stay on the lodge scope')
})

test('CC11 typed owner/currency/version fields flow through draft, validation, payload and conflict', () => {
  const ownerA = '11111111-1111-4111-8111-111111111111'
  const ownerB = '22222222-2222-4222-8222-222222222222'
  const typedLead = { ...syntheticLead, owner_id: ownerA, currency: 'BWP', crm_version: 2 }
  const base = createLeadEditState(typedLead, { defaultTimeZone: 'Africa/Gaborone' })
  assert.equal(base.owner_id, ownerA)
  assert.equal(base.crm_version, 2)
  // Unchanged typed fields stay out of the payload; the version routes the
  // save through the optimistic-lock RPC once storage exists.
  const unchanged = buildLeadUpdatePayload(base)
  assert.equal('owner_id' in unchanged, false)
  assert.equal('currency' in unchanged, false)
  assert.equal(unchanged.expected_version, 2)
  // Changed owner/currency persist as typed fields.
  const edited = reduceLeadEdit(base, { type: 'field', field: 'owner_id', value: ownerB })
  const recurrency = reduceLeadEdit(edited, { type: 'field', field: 'currency', value: 'usd' })
  const payload = buildLeadUpdatePayload(recurrency)
  assert.equal(payload.owner_id, ownerB)
  assert.equal(payload.currency, 'USD')
  assert.equal(payload.expected_version, 2)
  // Clearing owner/currency is an explicit typed change (null), not omission.
  const cleared = buildLeadUpdatePayload(reduceLeadEdit(base, { type: 'field', field: 'owner_id', value: '' }))
  assert.equal(cleared.owner_id, null)
  // Invalid owner identity is refused at validation.
  const badOwner = reduceLeadEdit(base, { type: 'field', field: 'owner_id', value: 'not-a-master' })
  assert.match(validateLeadEdit(badOwner).errors.owner_id, /valid lead owner/)
  assert.equal(validateLeadEdit(recurrency).ok, true)
  // A newer crm_version on the fresh row is a conflict even at the same stage.
  assert.equal(leadEditConflict(base, { ...typedLead, crm_version: 3 }).conflict, true)
})

test('CC11 hosted owner/currency columns + versioned RPC and fail-closed domain (source only)', () => {
  const sql = read('supabase/migrations/20261215122000_command_central_lead_owner_currency.sql')
  assert.match(sql, /add column if not exists owner_id uuid references public\.master_admins\(id\) on delete set null/)
  assert.match(sql, /add column if not exists currency text check \(currency is null or currency ~ '\^\[A-Z\]\{3\}\$'\)/)
  assert.match(sql, /add column if not exists crm_version integer not null default 1 check \(crm_version >= 1\)/)
  assert.match(sql, /p_expected_version integer default null/)
  assert.match(sql, /LEAD_VERSION_CONFLICT/)
  assert.match(sql, /crm_version = crm_version \+ 1/)
  assert.match(sql, /p_clear_owner boolean default false/)
  assert.match(sql, /grant execute on function public\.update_lead_crm\(uuid,text,timestamptz,text,numeric,int,text,uuid,uuid,boolean,text,integer\)/)
  assert.match(sql, /not deployed/i)
  const domain = read('src/main/domains/admin.js')
  const start = domain.indexOf('export async function updateLeadCrm')
  const fn = domain.slice(start, domain.indexOf('export async function getSalesPipelineSummary', start))
  assert.match(fn, /rpc\('update_lead_crm'/)
  assert.match(fn, /p_expected_version: expectedVersion/)
  assert.match(fn, /A verified lead revision is required/)
  assert.match(fn, /The versioned lead update is unavailable/)
  assert.doesNotMatch(fn, /\.update\(/, 'no direct unversioned write')
  assert.match(fn, /This lead changed since you opened it/)
})

test('CC16 notification preview is read-only, mirrors dispatch queries, and needs only view capability (source only)', () => {
  const sql = read('supabase/migrations/20261215125000_command_central_notification_preview.sql')
  assert.match(sql, /create or replace function public\.app_evaluate_notification_rule_preview\(p_rule_key text\)/)
  assert.match(sql, /stable/)
  assert.doesNotMatch(sql, /insert into public\.notification_events/i, 'preview must never write events')
  assert.doesNotMatch(sql, /insert into public\.admin_notifications/i, 'preview must never write notifications')
  assert.match(sql, /cooldown_active/)
  assert.match(sql, /would_create_count/)
  for (const rule of ['trial_ending', 'trial_expired', 'sync_failure', 'license_expiring', 'support_urgent', 'lead_followup_overdue']) {
    assert.match(sql, new RegExp(`when '${rule}'`), `${rule} branch mirrored`)
  }
  assert.match(sql, /grant execute on function public\.app_evaluate_notification_rule_preview\(text\) to authenticated, service_role/)
  assert.match(sql, /not deployed/i)
  const domain = read('src/main/domains/automation.js')
  assert.match(domain, /rpc\('app_evaluate_notification_rule_preview'|adminRpc\('app_evaluate_notification_rule_preview'/)
  const ipc = read('src/main/index.js')
  const start = ipc.indexOf("ipcMain.handle('admin:previewEvaluateRule'")
  assert.notEqual(start, -1)
  const handler = ipc.slice(start, start + 260)
  assert.match(handler, /requireCapability\('command_central\.view'\)/)
  assert.doesNotMatch(handler, /requireFreshCommandCentralReauth/, 'preview is read-only: no elevation, no dispatch')
  const surface = read('src/renderer/src/components/NotificationAutomation.jsx')
  assert.match(surface, /previewEvaluateRule\(ruleKey\)/)
  assert.match(surface, /Previewing what this rule would create — nothing is sent/)
  assert.match(surface, /Would create \{previews\[rule\.rule_key\]\.result\.would_create_count\} notification\(s\) — preview only, nothing sent/)
  assert.match(surface, /In cooldown — running now would create nothing/)
})

test('CC18 diagnostic counts are narrow, per-section available, and fail closed (source only)', () => {
  const sql = read('supabase/migrations/20261215126000_command_central_diagnostic_counts.sql')
  assert.match(sql, /create or replace function public\.cc_get_diagnostic_counts\(\s*p_lodge_id uuid default null\s*\)/)
  for (const section of ['companies_active', 'licenses_active', 'tickets_open_urgent', 'devices_failed_24h', 'leads_overdue']) {
    assert.match(sql, new RegExp(`'${section}'`), `${section} section present`)
  }
  assert.match(sql, /exception when others then/, 'each section fails independently')
  assert.match(sql, /'available', false, 'error', SQLSTATE\)/, 'failed sections name their error class, never a fabricated zero')
  assert.match(sql, /not_lodge_scoped/)
  assert.doesNotMatch(sql, /select \* from|jsonb_agg\(row_to_json/, 'no bulk row reads')
  const domain = read('src/main/domains/automation.js')
  assert.match(domain, /adminRpc\('cc_get_diagnostic_counts'/)
  assert.match(domain, /ok: false, error:/)
  const ipc = read('src/main/index.js')
  const start = ipc.indexOf("ipcMain.handle('admin:getDiagnosticCounts'")
  assert.notEqual(start, -1)
  assert.match(ipc.slice(start, start + 320), /requireCapability\('command_central\.view'\)/)
  const health = read('src/renderer/src/components/SystemHealth.jsx')
  assert.match(health, /id: 'diagnostic-counts'/)
  assert.match(health, /method: 'getDiagnosticCounts', args: \[null\]/)
  assert.match(health, /an unavailable section is never a zero/)
})
