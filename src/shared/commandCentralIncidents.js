// @ts-check
// Only structured, reviewed classifications participate in grouping. Free text,
// device names, customer input and stack traces are deliberately never read.
const CAUSES = new Set(['cloud-sync-scope', 'local-outcome-unknown', 'authentication-required', 'forbidden',
  'insufficient-disk', 'update-package-invalid', 'network-policy', 'stock-unavailable', 'recovery-unverified'])
const WORKFLOWS = new Set(['cloud-sync', 'sale', 'recovery', 'licence', 'setup', 'update', 'stock'])
const CLASSES = new Set(['timeout', 'permission', 'configuration', 'storage', 'unavailable', 'integrity', 'unknown'])
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)(?:\.\d{1,4})?)?$/
/** @param {string} a @param {string} b */
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
/** @param {unknown} value */
const token = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? value : null
/** @param {unknown} value */
const version = (value) => typeof value === 'string' && VERSION.test(value) ? value : null
/** @param {unknown} value */
const time = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null

// The retained snapshot identifies the Bar service version. It does not
// establish a supported-version policy or a fleet-wide incident population.
/** @param {string|null} serviceVersion @param {'known'|'stale'} freshness */
export function supportVersionReview(serviceVersion, freshness) {
  const nextAction = freshness === 'stale' ? 'Request a fresh authorized support snapshot.'
    : serviceVersion ? 'Review the recorded version against approved support guidance.'
      : 'Check the local Bar service version in System Health.'
  return { status: 'unknown', nextAction }
}

/** Project explicitly permitted structured incident evidence. Installation and
 * attempt IDs are used only for deduplication and are never returned in keys.
 * Unknown or unverified installations do not enter the denominator.
 * @param {{signals?:unknown,installations?:unknown,authorizedAuthorities?:unknown,now?:number,minSample?:number,windowMs?:number}} input
 */
export function groupSupportIncidents({ signals, installations, authorizedAuthorities, now = Date.now(), minSample = 5, windowMs = 30 * 86400000 }) {
  if (!Array.isArray(signals) || !Array.isArray(installations) || !Array.isArray(authorizedAuthorities)
    || !Number.isSafeInteger(minSample) || minSample < 1 || !Number.isFinite(windowMs) || windowMs <= 0) return []
  const authorized = new Set(authorizedAuthorities.map(token).filter(Boolean))
  const eligible = new Map()
  const latest = new Map()
  for (const row of installations) {
    if (!row || typeof row !== 'object') continue
    const authority = token(row.authority_id), app = version(row.app_version), component = version(row.component_version)
    const at = time(row.observed_at)
    if (!authority || !authorized.has(authority) || at === null || at > now || now - at > windowMs) continue
    const prior = latest.get(authority)
    const classification = row.verified === true && row.eligible === true && app && component ? JSON.stringify([app, component]) : null
    if (!prior || at > prior.at) latest.set(authority, { at, classification })
    else if (at === prior.at && classification !== prior.classification) latest.set(authority, { at, classification: null })
  }
  for (const [authority, observation] of latest) {
    if (!observation.classification) continue
    const key = observation.classification
    if (!eligible.has(key)) eligible.set(key, new Set())
    eligible.get(key).add(authority)
  }
  const attempts = new Map()
  for (const row of signals) {
    if (!row || typeof row !== 'object') continue
    const authority = token(row.authority_id), attempt = token(row.attempt_id)
    const app = version(row.app_version), component = version(row.component_version), at = time(row.observed_at)
    if (!authority || !authorized.has(authority) || !attempt || !app || !component || at === null || at > now
      || now - at > windowMs || row.verified !== true || !CAUSES.has(row.cause) || !WORKFLOWS.has(row.workflow)
      || !CLASSES.has(row.failure_class)) continue
    const key = JSON.stringify([row.cause, app, component, row.workflow, row.failure_class])
    // An attempt is scoped to an installation. Conflicting classifications
    // for the same attempt cannot establish separate incidents or a cause.
    const identity = JSON.stringify([authority, attempt])
    const previous = attempts.get(identity)
    const resolved = row.resolved === true && row.resolution_verified === true
    if (!previous) {
      attempts.set(identity, { key, authority, first: at, last: at, resolvedAt: resolved ? at : null })
      continue
    }
    if (previous.key !== key) previous.key = null
    previous.first = Math.min(previous.first, at)
    if (at > previous.last) {
      previous.last = at
      previous.resolvedAt = resolved ? at : null
    } else if (at === previous.last && !resolved) {
      // Conflicting observations at the latest timestamp cannot prove a
      // resolution. This is independent of input order.
      previous.resolvedAt = null
    }
  }
  const groups = new Map()
  for (const entry of [...attempts.values()].filter(entry => entry.key !== null)
    .sort((a, b) => a.first - b.first || compare(a.key, b.key))) {
    if (!groups.has(entry.key)) groups.set(entry.key, { attempts: 0, resolved: 0, first: entry.first, last: entry.last, sites: new Set(), priorResolved: new Map(), recurrence: 0 })
    const group = groups.get(entry.key)
    group.attempts++; group.last = Math.max(group.last, entry.last); group.sites.add(entry.authority)
    if ((group.priorResolved.get(entry.authority) ?? Infinity) < entry.first) group.recurrence++
    if (entry.resolvedAt !== null) {
      group.resolved++
      // Attempts can overlap. Retain the earliest verified resolution so a
      // later-resolving older attempt cannot hide a subsequent recurrence.
      group.priorResolved.set(entry.authority, Math.min(group.priorResolved.get(entry.authority) ?? Infinity, entry.resolvedAt))
    }
  }
  return [...groups.entries()].sort(([a], [b]) => compare(a, b)).map(([key, group]) => {
    const [cause, appVersion, componentVersion, workflow, failureClass] = JSON.parse(key)
    const population = eligible.get(JSON.stringify([appVersion, componentVersion])) || new Set()
    const affected = [...group.sites].filter((id) => population.has(id)).length
    return { key, cause, appVersion, componentVersion, workflow, failureClass, occurrences: group.attempts,
      installations: group.sites.size, firstSeen: new Date(group.first).toISOString(), lastSeen: new Date(group.last).toISOString(),
      verifiedResolutions: group.resolved, recurrence: group.recurrence, eligible: population.size,
      affectedEligible: affected, association: population.size >= minSample ? affected / population.size : null }
  })
}

/** A retained, hash-checked Bar snapshot can establish only the fields it
 * contains. Missing steps and incident history stay unknown.
 * @param {unknown} envelope @param {string} businessId @param {number} [now]
 */
export function projectSupportSnapshot(envelope, businessId, now = Date.now()) {
  if (!envelope || typeof envelope !== 'object') return null
  const wrapper = /** @type {Record<string, any>} */ (envelope)
  const s = wrapper.snapshot
  const observed = time(s?.observed_at)
  if (!s || s.kind !== 'bar-support-snapshot' || s.version !== 1 || s.complete !== true || s.business_id !== businessId
    || !token(s.authority_id) || !Number.isSafeInteger(s.revision) || s.revision < 1 || wrapper.revision !== s.revision
    || observed === null || observed > now) return null
  const ack = typeof s.licence?.installation_ack === 'boolean' ? s.licence.installation_ack : null
  const assigned = ['assigned', 'unassigned'].includes(s.licence?.assignment_state) ? s.licence.assignment_state : null
  const pending = Number.isSafeInteger(s.local_state?.pending_operations) && s.local_state.pending_operations >= 0 ? s.local_state.pending_operations : null
  /** @param {unknown} value */
  const date = (value) => {
    const at = time(value)
    return at === null || at > observed ? null : new Date(at).toISOString()
  }
  const freshness = /** @type {'known'|'stale'} */ (now - observed > 86400000 ? 'stale' : 'known')
  const serviceVersion = s.product_id === 'hospitality-pos' ? version(s.product_version) : null
  return { businessId, authorityId: s.authority_id, revision: s.revision, observedAt: new Date(observed).toISOString(),
    generation: Number.isSafeInteger(s.generation) && s.generation > 0 ? s.generation : null,
    freshness, serviceVersion, versionReview: supportVersionReview(serviceVersion, freshness),
    licenceAssignment: assigned, licenceAcknowledged: ack, pendingOperations: pending,
    lastReportingReceipt: date(s.categories?.reporting?.last_verified_at),
    lastRecoveryEvidence: date(s.categories?.recovery?.last_verified_at),
    lastSyncAttempt: null, incidentCoverage: 'unknown', protectionCoverage: 'unknown' }
}

// A retained view can remain open past its freshness window. Re-evaluate
// against the clock before offering guidance or preparing a new draft.
/** @param {NonNullable<ReturnType<typeof projectSupportSnapshot>>|null} snapshot @param {number} [now] */
export function refreshSupportSnapshotFreshness(snapshot, now = Date.now()) {
  if (!snapshot || !Number.isFinite(now)) return null
  const observed = time(snapshot.observedAt)
  if (observed === null || observed > now) return null
  const freshness = /** @type {'known'|'stale'} */ (now - observed > 86400000 ? 'stale' : 'known')
  return { ...snapshot, freshness, versionReview: supportVersionReview(snapshot.serviceVersion, freshness) }
}

/** Project separate actionable facts from one authorized retained snapshot.
 * An old observation establishes a need to refresh, never a current fault.
 * This does not establish an incident population or a resolved incident.
 * @param {any} snapshot @param {number} [now]
 */
export function localSupportFollowups(snapshot, now = Date.now()) {
  if (!snapshot || !token(snapshot.businessId) || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1
    || !['known', 'stale'].includes(snapshot.freshness) || !Number.isFinite(now)) return []
  const observed = time(snapshot.observedAt)
  if (observed === null || observed > now) return []
  const stale = snapshot.freshness === 'stale' || now - observed > 86400000
  const generation = Number.isSafeInteger(snapshot.generation) && snapshot.generation > 0 ? snapshot.generation : 'unknown'
  const issues = []
  if (stale) issues.push({ issue: 'refresh', reason: 'Snapshot is stale; current state is unknown',
    nextStep: 'Request a fresh authorized snapshot', urgent: false })
  else {
    if (snapshot.licenceAssignment === 'assigned' && snapshot.licenceAcknowledged === false) {
      issues.push({ issue: 'licence', reason: 'Licence acknowledgement missing',
        nextStep: 'Review licence installation acknowledgement', urgent: false })
    }
    if (Number.isSafeInteger(snapshot.pendingOperations) && snapshot.pendingOperations > 0) {
      issues.push({ issue: 'pending', reason: `${snapshot.pendingOperations} pending operation(s)`,
        nextStep: 'Review local operations in System Health', urgent: true })
    }
  }
  return issues.map(({ issue, reason, nextStep, urgent }) => ({
    id: `local-support:${snapshot.businessId}:${issue}:${generation}:${snapshot.revision}`,
    bucket: urgent ? 0 : 2, kind: 'local_support', sourceKey: 'local_support',
    companyId: snapshot.businessId, entityId: snapshot.businessId, title: 'Local Bar support follow-up',
    reason: `${reason} · observed ${new Date(observed).toISOString()}`, nextStep,
    section: 'companies', status: null, dueAt: null, severity: urgent ? 'high' : 'medium', observations: 1, localOnly: true
  }))
}

/** Read-only local checks. No step runs a command or establishes root cause.
 * @param {ReturnType<typeof refreshSupportSnapshotFreshness>} snapshot */
export function supportReviewGuidance(snapshot) {
  if (!snapshot) return { nextAction: 'Request authorized support evidence.', checks: [] }
  if (snapshot.freshness === 'stale') return {
    nextAction: 'Request a fresh authorized support snapshot.',
    checks: [{ id: 'freshness', label: 'Review the snapshot observation time and request a fresh authorized snapshot.' }]
  }
  const checks = []
  if (snapshot.licenceAssignment === 'assigned' && snapshot.licenceAcknowledged === false) {
    checks.push({ id: 'licence', label: 'Review licence installation acknowledgement in Licensing on the local Bar.' })
  }
  if (typeof snapshot.pendingOperations === 'number' && snapshot.pendingOperations > 0) {
    checks.push({ id: 'operations', label: 'Inspect pending operations in local System Health before any retry.' })
  }
  checks.push({ id: 'cases', label: 'Review the selected company’s cases and confirm the reported symptom.' })
  return { nextAction: checks[0].label, checks }
}

/** Add an operator-attested review to the editable local draft. Saving is a
 * separate explicit action. The check must still be applicable to the snapshot.
 * @param {string} draft @param {string} checkId
 * @param {ReturnType<typeof refreshSupportSnapshotFreshness>} snapshot @param {number} [now] */
export function appendSupportReviewNote(draft, checkId, snapshot, now = Date.now()) {
  const current = refreshSupportSnapshotFreshness(snapshot, now)
  const check = supportReviewGuidance(current).checks.find(item => item.id === checkId)
  if (!current || !check || typeof draft !== 'string') throw new Error('This review step is no longer available. Refresh the evidence.')
  const marker = `Operator-reported review (snapshot ${current.revision}, ${check.id}):`
  if (draft.includes(marker)) return draft
  const note = `${marker} ${check.label} Recorded ${new Date(now).toISOString()}.`
  const result = `${draft.trimEnd()}\n${note}`
  if (result.length > 12000) throw new Error('The local draft is too long to add this review.')
  return result
}

/** Local draft text only. It never sends a message or suggests a remote fix.
 * @param {ReturnType<typeof projectSupportSnapshot>} snapshot @param {number|null} openCases
 */
export function supportDraftForSnapshot(snapshot, openCases) {
  if (!snapshot) return ''
  /** @param {unknown} value */
  const show = (value) => value === null ? 'Unknown' : String(value)
  const next = supportReviewGuidance(snapshot).nextAction
  const cases = Number.isSafeInteger(openCases) && Number(openCases) >= 0 ? openCases : null
  return ['Support review', 'Symptom: Awaiting confirmation', 'Confirmed impact: Unknown',
    `Known state: snapshot ${snapshot.revision}, observed ${snapshot.observedAt} (${snapshot.freshness}); Bar service version ${show(snapshot.serviceVersion)}.`,
    `Version support status: Unknown. ${snapshot.versionReview.nextAction}`,
    `Licence assignment: ${show(snapshot.licenceAssignment)}; acknowledgement: ${show(snapshot.licenceAcknowledged)}; pending local operations: ${show(snapshot.pendingOperations)}; open cases: ${show(cases)}.`,
    `Last reporting receipt: ${show(snapshot.lastReportingReceipt)}; last Sync attempt: Unknown.`,
    `Last recovery evidence: ${show(snapshot.lastRecoveryEvidence)}. Incident history and protection coverage: Unknown.`,
    'Attempted safe steps: None recorded in this snapshot.', `Recommended next action: ${next}`].join('\n')
}

// Reviewed instructions for an operator to copy or follow locally. These are
// deliberately read-only and never include commands, credentials or dispatch.
/** @type {Readonly<Record<string, string>>} */
const LOCAL_DIAGNOSTIC_STEPS = Object.freeze({
  health: 'Open Manage → System Health and review the local service status.',
  licence: 'Open Licensing and review the installation acknowledgement.',
  recovery: 'Open Local Recovery and review the latest verified backup evidence.'
})

/** @param {string} [stepId] */
export function supportDiagnosticInstructions(stepId) {
  if (stepId !== undefined) return Object.hasOwn(LOCAL_DIAGNOSTIC_STEPS, stepId) ? LOCAL_DIAGNOSTIC_STEPS[stepId] : null
  return Object.entries(LOCAL_DIAGNOSTIC_STEPS).map(([id, label]) => ({ id, label }))
}

/** Prepare a local review only. The caller must supply current server-verified
 * permissions and scope; this is never an authorization or dispatch endpoint.
 * @param {any} input */
export function planSupportDiagnosticRequest({ snapshot, actorId, permissions, requestId, reason, expiresAt, confirmed, now = Date.now() }) {
  const current = refreshSupportSnapshotFreshness(snapshot, now)
  const expiry = time(expiresAt)
  if (!current || current.freshness !== 'known' || !token(current.businessId) || !token(current.authorityId) || !token(actorId) || !token(requestId)
    || !Array.isArray(permissions) || !permissions.includes('command_central.support.manage')
    || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500
    || expiry === null || expiry <= now || expiry - now > 86400000 || confirmed !== true) return null
  return { requestId, businessId: current.businessId, authorityId: current.authorityId, actorId,
    snapshotRevision: current.revision, reason: reason.trim(), createdAt: new Date(now).toISOString(), expiresAt: new Date(expiry).toISOString(),
    status: 'local-only', instructions: supportDiagnosticInstructions() }
}

/** Project only verified transport evidence matching the exact request scope.
 * A local plan cannot establish delivery or acknowledgement by itself.
 * @param {any} plan @param {any} evidence @param {number} [now] */
export function supportDiagnosticRequestState(plan, evidence, now = Date.now()) {
  if (!plan || plan.status !== 'local-only' || !Number.isFinite(now)) return 'unknown'
  const expiry = time(plan.expiresAt), created = time(plan.createdAt)
  if (expiry === null || created === null || created > now || expiry <= created) return 'unknown'
  if (evidence && evidence.verified === true && evidence.requestId === plan.requestId
    && evidence.businessId === plan.businessId && evidence.authorityId === plan.authorityId) {
    const at = time(evidence.observedAt)
    if (at !== null && at >= created && at <= now && at < expiry && ['queued', 'delivered', 'acknowledged', 'failed'].includes(evidence.status)) return evidence.status
  }
  return now >= expiry ? 'expired' : 'local-only'
}

/** Limit prior resolutions to verified history for this exact company and
 * authority, with a matching version. Unavailable history stays unknown.
 * @param {any} snapshot @param {unknown} history @param {number} [now] */
export function supportCaseReviewContext(snapshot, history, now = Date.now()) {
  const current = refreshSupportSnapshotFreshness(snapshot, now)
  if (!current || !token(current.businessId) || !token(current.authorityId) || !current.serviceVersion || !Array.isArray(history)) return []
  return history.filter(row => {
    const resolved = time(row?.resolvedAt)
    return row && row.verified === true && row.businessId === current.businessId
      && row.authorityId === current.authorityId && row.serviceVersion === current.serviceVersion
      && token(row.caseId) && typeof row.resolution === 'string' && row.resolution.trim().length > 0
      && row.resolution.trim().length <= 1000 && resolved !== null && resolved <= now
  })
    .map(row => ({ caseId: row.caseId, resolution: row.resolution.trim(), resolvedAt: row.resolvedAt }))
    .sort((a, b) => Date.parse(b.resolvedAt) - Date.parse(a.resolvedAt) || compare(a.caseId, b.caseId))
}
