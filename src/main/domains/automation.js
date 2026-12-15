// @ts-check
/**
 * Automation domain — Notification rules, event dispatch, evaluation
 */
import { state } from '../state.js'

/**
 * Supabase RPC builders are awaitable thenables rather than native Promises.
 * The admin client is optional in application state; the type-only view keeps
 * the existing direct-access failure when automation is called without it.
 * @param {string} name
 * @param {Record<string, unknown>} [params]
 * @returns {PromiseLike<{data: unknown, error: unknown}>}
 */
function adminRpc(name, params = {}) {
  return /** @type {NonNullable<typeof state.adminDb>} */ (state.adminDb).rpc(name, params)
}

// CC16: read failures throw (the IPC layer converts them to explicit
// errors). Returning []/zero summaries on failure made broken rule/event
// reads indistinguishable from genuinely empty ones.
/** @returns {Promise<unknown>} */
export async function getNotificationRules() {
  const { data, error } = await adminRpc('app_get_notification_rules')
  if (error) throw error
  return data || []
}

/** @param {unknown} rule @returns {Promise<unknown>} */
export async function upsertNotificationRule(rule) {
  try {
    // Type-only view for the existing property reads; this does not validate
    // values supplied at the IPC boundary.
    const fields = /** @type {Record<string, unknown>} */ (rule)
    const { data, error } = await adminRpc('app_upsert_notification_rule', {
      p_rule_key: fields.rule_key,
      p_label: fields.label,
      p_description: fields.description || '',
      p_enabled: fields.enabled !== false,
      p_severity: fields.severity || 'info',
      p_channel: fields.channel || 'inbox',
      p_cooldown_minutes: fields.cooldown_minutes || 60
    })
    if (error) throw error
    return data || { ok: true }
  } catch (err) {
    console.error('[Automation] upsertNotificationRule error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}

/** @param {unknown} ruleKey @returns {Promise<unknown>} */
export async function evaluateRule(ruleKey) {
  try {
    const { data, error } = await adminRpc('app_evaluate_notification_rule', { p_rule_key: ruleKey })
    if (error) throw error
    return data || { ok: false }
  } catch (err) {
    console.error('[Automation] evaluateRule error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}

/**
 * CC16: read-only preview of what evaluating a rule WOULD create.
 * No events/notifications are written; until the preview RPC is deployed
 * this fails closed with an explicit unavailable envelope.
 * @param {unknown} ruleKey @returns {Promise<unknown>}
 */
export async function previewEvaluateRule(ruleKey) {
  try {
    const { data, error } = await adminRpc('app_evaluate_notification_rule_preview', { p_rule_key: ruleKey })
    if (error) throw error
    return data || { ok: false }
  } catch (err) {
    console.error('[Automation] previewEvaluateRule error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}

/** @returns {Promise<unknown>} */
export async function evaluateAllRules() {
  try {
    const { data, error } = await adminRpc('app_evaluate_all_notification_rules')
    if (error) throw error
    return data || { ok: true, results: [] }
  } catch (err) {
    console.error('[Automation] evaluateAllRules error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message, results: [] }
  }
}

/**
 * CC18: narrow scoped diagnostic counts (per-section availability, no
 * bulk reads). Fails closed with an explicit unavailable envelope until
 * the deployed RPC exists — sections are never fabricated as zero-complete.
 * @param {unknown} [lodgeId] @returns {Promise<unknown>}
 */
export async function getDiagnosticCounts(lodgeId) {
  try {
    const { data, error } = await adminRpc('cc_get_diagnostic_counts', { p_lodge_id: lodgeId || null })
    if (error) throw error
    return data || { ok: false, error: 'Diagnostic counts returned no data' }
  } catch (err) {
    console.error('[Automation] getDiagnosticCounts error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}

/**
 * CC06 persisted Today work-item states. Reads fail closed with an
 * explicit unavailable envelope until the hosted store is deployed —
 * the Today builder then simply runs without persisted states.
 * @param {unknown} [companyId] @returns {Promise<unknown>}
 */
export async function getWorkItemStates(companyId) {
  try {
    const { data, error } = await adminRpc('cc_list_work_item_states', { p_company_id: companyId || null })
    if (error) throw error
    return data || { ok: false, error: 'Work item states returned no data', states: [] }
  } catch (err) {
    console.error('[Automation] getWorkItemStates error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message, states: [] }
  }
}

/**
 * CC06 assignment/snooze/resolution write with optimistic versioning.
 * Actor identity is bound by Main at the IPC boundary, never by the renderer.
 * @param {{issue_id?: unknown, company_id?: unknown, assignee_email?: unknown, snooze_until?: unknown, resolution?: unknown, status?: unknown, severity_at_snooze?: unknown, expected_version?: unknown}} payload
 * @param {string|null} [actorEmail]
 * @returns {Promise<unknown>}
 */
export async function setWorkItemState(payload = {}, actorEmail = null) {
  try {
    const issueId = String(payload?.issue_id || '').trim()
    if (!issueId || issueId.length > 256) throw new Error('A valid work item is required.')
    const expected = payload?.expected_version
    const expectedVersion = expected === undefined || expected === null ? null : Number(expected)
    if (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) {
      throw new Error('Refresh Today before changing this work item.')
    }
    const { data, error } = await adminRpc('cc_set_work_item_state', {
      p_issue_id: issueId,
      p_company_id: payload?.company_id || null,
      p_assignee_email: payload?.assignee_email || null,
      p_snooze_until: payload?.snooze_until || null,
      p_resolution: payload?.resolution || null,
      p_status: payload?.status || null,
      p_severity_at_snooze: payload?.severity_at_snooze || null,
      p_expected_version: expectedVersion,
      p_actor_email: actorEmail
    })
    if (error) {
      if (/cc_set_work_item_state|PGRST202|Could not find the function/i.test(String(error.message || '')) || error.code === 'PGRST202') {
        throw new Error('Work-item assignment/snooze storage is unavailable until the database update is applied. Nothing was changed.')
      }
      throw error
    }
    return data || { ok: false, error: 'Work item state returned no receipt' }
  } catch (err) {
    console.error('[Automation] setWorkItemState error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}

/** @param {unknown} [options] @returns {Promise<unknown>} */
export async function getNotificationEvents(options = {}) {
  const { limit = 50, offset = 0, ruleKey = null, dispatched = null } = /** @type {Record<string, unknown>} */ (options)
  const { data, error } = await adminRpc('app_get_notification_events', {
    p_limit: limit,
    p_offset: offset,
    ...(ruleKey ? { p_rule_key: ruleKey } : {}),
    ...(dispatched !== null ? { p_dispatched: dispatched } : {})
  })
  if (error) throw error
  return data || []
}

/** @returns {Promise<unknown>} */
export async function getNotificationEventSummary() {
  const { data, error } = await adminRpc('app_get_notification_event_summary')
  if (error) throw error
  return data || { total_events: 0, undispatched: 0, active_rules: 0, events_by_rule_7d: {} }
}

/** @param {unknown} eventIds @returns {Promise<unknown>} */
export async function markEventsDispatched(eventIds) {
  try {
    const { data, error } = await adminRpc('app_mark_events_dispatched', { p_event_ids: eventIds })
    if (error) throw error
    return data || { ok: true }
  } catch (err) {
    console.error('[Automation] markEventsDispatched error:', err)
    return { ok: false, error: /** @type {Record<string, unknown>} */ (err).message }
  }
}
