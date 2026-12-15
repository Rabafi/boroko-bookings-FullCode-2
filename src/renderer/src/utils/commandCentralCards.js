// @ts-check
// Pure helpers for CC07 (customer record), CC09 (credential actions) and
// CC10 (support case workspace). Kept free of React/IPC so the contracts can
// be unit-tested with synthetic fixtures only.

// CC06 open-ticket predicate: open, acknowledged and in_progress are live
// work; resolved and closed are not. The same predicate backs the support
// count in AdminCentral/SupportTickets and getCompanyStats in main.
export const CC_OPEN_TICKET_STATUSES = Object.freeze(['open', 'acknowledged', 'in_progress'])

/** @param {unknown} status @returns {boolean} */
export function isOpenTicketStatus(status) {
  return CC_OPEN_TICKET_STATUSES.includes(String(status || '').trim().toLowerCase())
}

/**
 * Stable directory ordering: the requested key decides, and equal keys fall
 * back to the immutable company ID (ascending in both directions) so paging
 * cannot resurrect or skip a row when names or timestamps tie. Backend
 * paging does not exist yet (getAllCompanies loads one capped list), so this
 * is the confined client-side piece.
 * @template T
 * @param {T[]} rows
 * @param {string} sortKey
 * @param {'asc'|'desc'} sortDir
 * @param {string} [idField]
 * @returns {T[]}
 */
export function sortRowsWithIdTieBreak(rows, sortKey, sortDir, idField = 'lodge_id') {
  const dir = sortDir === 'desc' ? -1 : 1
  /** @param {T} row @returns {string} */
  const idOf = (row) => String(/** @type {Record<string, unknown>} */ (row)?.[idField] ?? '')
  return [...(rows || [])].sort((a, b) => {
    if (sortKey) {
      const aVal = /** @type {Record<string, unknown>} */ (a)?.[sortKey]
      const bVal = /** @type {Record<string, unknown>} */ (b)?.[sortKey]
      let primary = 0
      if (typeof aVal === 'number' && typeof bVal === 'number') primary = aVal - bVal
      else {
        const aStr = String(aVal ?? '').toLowerCase()
        const bStr = String(bVal ?? '').toLowerCase()
        primary = aStr < bStr ? -1 : aStr > bStr ? 1 : 0
      }
      if (primary !== 0) return primary * dir
    }
    const aId = idOf(a)
    const bId = idOf(b)
    return aId < bId ? -1 : aId > bId ? 1 : 0
  })
}

/** @param {unknown} value @returns {string} */
export function maskIdentifier(value) {
  const text = String(value || '').trim()
  if (!text) return 'no identifier on file'
  const at = text.indexOf('@')
  if (at < 1) return `${text.slice(0, 1)}•••`
  return `${text.slice(0, 1)}•••@${text.slice(at + 1)}`
}

/**
 * @typedef {{id?: unknown, auth_user_id?: unknown, name?: unknown, email?: unknown, role?: unknown, status?: unknown, lodge_id?: unknown}} CredentialChooserUser
 * @typedef {{id: string, name: string, maskedIdentifier: string, status: string, role: string, scope: string, active: boolean, label: string}} CredentialChooserOption
 */

/**
 * Target-bound chooser options (CC09): every account for the selected
 * company is listed with masked identifier, name, status, role and scope.
 * Inactive accounts stay visible but flagged; nothing is auto-selected.
 * @param {CredentialChooserUser[]} users
 * @returns {CredentialChooserOption[]}
 */
export function buildCredentialChooserOptions(users) {
  return [...(users || [])]
    .map((user) => {
      const status = String(user?.status || 'active').trim().toLowerCase()
      const name = String(user?.name || '').trim() || 'Unnamed user'
      const role = String(user?.role || '').trim() || '—'
      const maskedIdentifier = maskIdentifier(user?.email)
      return {
        id: String(user?.id ?? ''),
        name,
        maskedIdentifier,
        status,
        role,
        scope: String(user?.lodge_id ?? ''),
        active: status === 'active',
        label: `${name} · ${maskedIdentifier} · ${role} · ${status}${status === 'active' ? '' : ' — PIN reset unavailable'}`
      }
    })
    .filter((option) => option.id)
    .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
}

/**
 * Re-resolve the explicitly chosen immutable ID against a fresh user list at
 * execution time. A disappeared, wrong-scope or inactive account is refused;
 * no substitute account is ever picked implicitly.
 * @param {CredentialChooserUser[]} users
 * @param {string} userId
 * @param {string} [lodgeId]
 * @returns {{ok: true, user: CredentialChooserUser}|{ok: false, code: string, message: string}}
 */
export function resolveChosenCredentialUser(users, userId, lodgeId) {
  if (!String(userId || '').trim()) {
    return { ok: false, code: 'no_choice', message: 'Choose the staff account explicitly first.' }
  }
  const found = (users || []).find((user) => String(user?.id ?? '') === String(userId))
  if (!found) {
    return { ok: false, code: 'target_gone', message: 'That staff account is no longer available for this company. Choose again — no substitute was used.' }
  }
  if (lodgeId && String(found.lodge_id ?? '') !== String(lodgeId)) {
    return { ok: false, code: 'wrong_scope', message: 'That account does not belong to the selected company. Choose again — no substitute was used.' }
  }
  if (String(found.status || 'active').trim().toLowerCase() !== 'active') {
    return { ok: false, code: 'inactive', message: 'PINs can only be reset on active staff accounts. Choose an active account — no substitute was used.' }
  }
  return { ok: true, user: found }
}

/**
 * CC10 save intent. A nonempty body is always a message-mode intent
 * (reply, or reopen when a finished case is returned to live work) and must
 * never degrade to a status-only update. Only an empty body with a changed
 * status is status-only. An internal note is its own intent kind: it never
 * changes status, never reopens, and routes to the isolated internal-note
 * store (visibility 'internal'), never the customer-visible thread.
 * @param {{body?: unknown, status?: unknown, currentStatus?: unknown, internal?: unknown}} input
 * @returns {{kind: 'reply'|'reopen'|'internal_note'|'status'|'noop', mode: 'message'|'status'|'noop', body: string, status: string, internal?: boolean}}
 */
export function resolveSupportSavePlan(input = {}) {
  const body = String(input.body || '').trim()
  const status = String(input.status || '').trim().toLowerCase()
  const currentStatus = String(input.currentStatus || '').trim().toLowerCase()
  if (body && input.internal === true) {
    return { kind: 'internal_note', mode: 'message', body, status: currentStatus, internal: true }
  }
  if (body) {
    const reopening = (currentStatus === 'resolved' || currentStatus === 'closed') && CC_OPEN_TICKET_STATUSES.includes(status)
    return { kind: reopening ? 'reopen' : 'reply', mode: 'message', body, status }
  }
  if (status && status !== currentStatus) {
    return { kind: 'status', mode: 'status', body: '', status }
  }
  return { kind: 'noop', mode: 'noop', body: '', status }
}

/**
 * Stable fingerprint for one frozen support intent. The renderer reuses the
 * minted operation ID for a retry only while this fingerprint is unchanged.
 * @param {string} ticketId
 * @param {{kind: string, body: string, status: string}} plan
 * @returns {string}
 */
export function supportIntentFingerprint(ticketId, plan) {
  return `${ticketId}|${plan.kind}|${plan.status}|${plan.body}|${plan.internal ? 'internal' : 'customer'}`
}

// ── CC12 effective-access decision chain ────────────────────────────────────

/**
 * @param {unknown} value
 */
function aclText(value) {
  const t = value === null || value === undefined ? '' : String(value).trim()
  return t || null
}

/**
 * Explain effective access for one customer+product as an ordered,
 * evidence-bound chain: plan → period → company scope → signed grant →
 * prerequisites → overrides → last confirmed owner choice → role
 * evidence. Undefined evidence is `unknown` (never granted); a loaded
 * absence is `missing`/`blocked`. Remediation is deliberately NOT an
 * input: suspending overflow users never changes entitlement, and this
 * chain never flips the local owner switch — it only reports the last
 * confirmed owner choice as evidence.
 * @param {{companyId?: unknown, productId?: unknown, license?: Record<string, unknown>|null, entitlement?: Record<string, unknown>|null, signedGrant?: Record<string, unknown>|null, prerequisites?: unknown, overrides?: unknown, ownerSwitch?: Record<string, unknown>|null, actorRoles?: unknown, now?: number}} input
 * @returns {{companyId: string|null, productId: string|null, generatedAt: string, steps: Array<{key: string, label: string, state: 'satisfied'|'missing'|'unknown'|'blocked'|'info', detail: string, source: string}>, summary: {effectiveAccess: 'granted'|'denied'|'unknown', primaryBlocker: string|null, nextAction: string}}}
 */
export function buildAccessDecisionChain(input = {}) {
  const now = typeof input?.now === 'number' ? input.now : Date.now()
  const companyId = aclText(input.companyId)
  const productId = aclText(input.productId)
  /** @type {Array<{key: string, label: string, state: 'satisfied'|'missing'|'unknown'|'blocked'|'info', detail: string, source: string}>} */
  const steps = []
  /** @param {string} key @param {string} label @param {string} state @param {string} detail @param {string} source */
  const push = (key, label, state, detail, source) => { steps.push({ key, label, state: /** @type {'satisfied'|'missing'|'unknown'|'blocked'|'info'} */ (state), detail, source }) }
  const expiresAtMs = (/** @type {unknown} */ value) => {
    const text = aclText(value)
    if (!text) return Number.NaN
    const time = new Date(text).getTime()
    return Number.isFinite(time) ? time : Number.NaN
  }

  // 1–3. Plan, period and scope from the license assignment evidence.
  const license = input.license
  const planName = license ? aclText(license.commercial_package_key || license.subscription_plan || license.plan) : null
  if (license === undefined) {
    push('plan', 'Plan', 'unknown', 'License evidence not loaded — assignment cannot be confirmed here.', 'license assignment')
    push('period', 'Assignment period', 'unknown', 'License evidence not loaded — period cannot be confirmed here.', 'license assignment')
    push('scope', 'Company scope', 'unknown', 'License evidence not loaded — scope cannot be confirmed here.', 'license assignment')
  } else if (license === null) {
    push('plan', 'Plan', 'missing', 'No license assignment found for this company/product.', 'license assignment')
    push('period', 'Assignment period', 'missing', 'No assignment period to check.', 'license assignment')
    push('scope', 'Company scope', 'missing', 'No scoped assignment to check.', 'license assignment')
  } else {
    if (planName) push('plan', 'Plan', 'satisfied', `Assigned package: ${planName}.`, 'license assignment')
    else push('plan', 'Plan', 'missing', 'Assignment has no plan/package recorded.', 'license assignment')
    const expiry = expiresAtMs(license.expires_at)
    if (license.is_active === false) {
      push('period', 'Assignment period', 'blocked', 'Assignment is inactive.', 'license assignment')
    } else if (!Number.isFinite(expiry)) {
      push('period', 'Assignment period', 'unknown', 'Assignment expiry is not recorded.', 'license assignment')
    } else if (expiry <= now) {
      push('period', 'Assignment period', 'blocked', `Assignment period ended ${aclText(license.expires_at)}.`, 'license assignment')
    } else {
      push('period', 'Assignment period', 'satisfied', `Active until ${aclText(license.expires_at)}.`, 'license assignment')
    }
    const licenseLodge = aclText(license.lodge_id || license.company_id)
    if (companyId && licenseLodge && licenseLodge !== companyId) {
      push('scope', 'Company scope', 'blocked', `Assignment is scoped to another company (${licenseLodge}).`, 'license assignment')
    } else if (companyId && licenseLodge === companyId) {
      push('scope', 'Company scope', 'satisfied', 'Assignment is scoped to this company.', 'license assignment')
    } else {
      push('scope', 'Company scope', 'unknown', 'Assignment company scope is not recorded.', 'license assignment')
    }
  }

  // 4. Signed grant evidence (delivery/installation is never inferred).
  const grant = input.entitlement ?? input.signedGrant
  if (grant === undefined) {
    push('signed_grant', 'Signed grant', 'unknown', 'Signed grant evidence not loaded — delivery/installation cannot be confirmed here.', 'signed grant')
  } else if (grant === null) {
    push('signed_grant', 'Signed grant', 'missing', 'No signed grant installed for this scope.', 'signed grant')
  } else {
    const grantExpiry = expiresAtMs(grant.expires_at || grant.expiresAt)
    const featureList = Array.isArray(grant.features) ? grant.features : (Array.isArray(grant.entitled_features) ? grant.entitled_features : [])
    const version = aclText(grant.version ?? grant.grant_version) || 'unversioned'
    if (grant.signature_valid === false || grant.valid === false) {
      push('signed_grant', 'Signed grant', 'blocked', 'Signed grant signature did not verify (v' + version + ').', 'signed grant')
    } else if (Number.isFinite(grantExpiry) && grantExpiry <= now) {
      push('signed_grant', 'Signed grant', 'blocked', `Signed grant v${version} expired ${aclText(grant.expires_at || grant.expiresAt)}.`, 'signed grant')
    } else {
      push('signed_grant', 'Signed grant', 'satisfied', `Signed grant v${version} · ${featureList.length} feature(s)${Number.isFinite(grantExpiry) ? ` · expires ${aclText(grant.expires_at || grant.expiresAt)}` : ''}.`, 'signed grant')
    }
  }

  // 5. Prerequisites supplied by the caller (catalogue/dependency evidence).
  if (Array.isArray(input.prerequisites)) {
    for (const raw of input.prerequisites) {
      if (!raw || typeof raw !== 'object') continue
      const row = /** @type {Record<string, unknown>} */ (raw)
      const key = aclText(row.key) || aclText(row.label) || 'prerequisite'
      const label = aclText(row.label) || key
      const detail = aclText(row.detail) || (row.satisfied === true ? 'Satisfied.' : row.satisfied === false ? 'Not satisfied.' : 'Not confirmed.')
      push(`prereq:${key}`, label, row.satisfied === true ? 'satisfied' : row.satisfied === false ? 'missing' : 'unknown', detail, 'prerequisites')
    }
  }

  // 6. Overrides: active exceptions are evidence; expired ones are ignored.
  if (Array.isArray(input.overrides)) {
    const active = input.overrides.filter((row) => row && typeof row === 'object'
      && !row.revoked_at
      && !(expiresAtMs(row.expires_at) <= now))
    if (active.length) {
      const names = active.slice(0, 3).map((row) => aclText(row.feature_key || row.limit_key || row.addon_key || row.package_key) || 'override')
      push('overrides', 'Overrides', 'satisfied', `${active.length} active override(s): ${names.join(', ')}${active.length > 3 ? '…' : ''}.`, 'overrides')
    } else if (input.overrides.length) {
      push('overrides', 'Overrides', 'info', 'Expired or revoked overrides are ignored; package defaults apply.', 'overrides')
    } else {
      push('overrides', 'Overrides', 'info', 'No overrides — package defaults apply.', 'overrides')
    }
  }

  // 7. Last confirmed owner choice (evidence only — never flipped remotely).
  const ownerSwitch = input.ownerSwitch
  if (ownerSwitch && typeof ownerSwitch === 'object') {
    if (ownerSwitch.enabled === false) {
      push('owner_choice', 'Owner choice', 'blocked', 'Owner has this switched off at the Bar — signed access exists but is locally disabled.', 'owner choice')
    } else if (ownerSwitch.enabled === true) {
      const confirmedAt = aclText(ownerSwitch.confirmedAt || ownerSwitch.confirmed_at || ownerSwitch.updated_at)
      push('owner_choice', 'Owner choice', 'satisfied', confirmedAt ? `Owner enabled locally · confirmed ${confirmedAt}.` : 'Owner enabled locally (confirmation time not recorded).', 'owner choice')
    } else {
      push('owner_choice', 'Owner choice', 'unknown', 'Owner choice evidence is incomplete.', 'owner choice')
    }
  } else {
    push('owner_choice', 'Owner choice', 'unknown', 'Last confirmed owner choice not loaded — Command Central cannot confirm or change the local owner switch.', 'owner choice')
  }

  // 8. Role evidence for the acting operator.
  if (Array.isArray(input.actorRoles) && input.actorRoles.length) {
    push('role_evidence', 'Role evidence', 'info', `Acting roles: ${input.actorRoles.map((r) => aclText(r)).filter(Boolean).join(', ') || 'recorded'}.`, 'role evidence')
  } else {
    push('role_evidence', 'Role evidence', 'unknown', 'Actor role evidence not loaded.', 'role evidence')
  }

  const coreKeys = ['plan', 'period', 'scope', 'signed_grant', 'owner_choice']
  const blocker = steps.find((s) => s.state === 'blocked') || steps.find((s) => s.state === 'missing')
  const unknownPrereq = steps.some((s) => s.state === 'unknown' && (coreKeys.includes(s.key) || s.key.startsWith('prereq:')))
  const allCoreSatisfied = coreKeys.every((key) => steps.find((s) => s.key === key)?.state === 'satisfied')
    && !steps.some((s) => s.key.startsWith('prereq:') && s.state !== 'satisfied')
  /** @type {'granted'|'denied'|'unknown'} */
  const effectiveAccess = blocker ? 'denied' : unknownPrereq ? 'unknown' : allCoreSatisfied ? 'granted' : 'unknown'
  let nextAction = 'Load the missing evidence (license, signed grant, owner confirmation) before deciding access.'
  if (blocker) {
    if (blocker.key === 'period') nextAction = 'Renew or reassign the license period, then re-check this chain.'
    else if (blocker.key === 'signed_grant') nextAction = 'Publish a valid signed grant to the installation and confirm the delivery receipt — assignment alone is not installation evidence.'
    else if (blocker.key === 'owner_choice') nextAction = 'Ask the Bar owner to turn this on at the Bar — Command Central cannot flip the local owner switch.'
    else if (blocker.key === 'scope') nextAction = 'Assign the license to this company/product scope.'
    else if (blocker.key === 'plan') nextAction = 'Assign a package to this company/product first.'
    else nextAction = blocker.detail
  } else if (effectiveAccess === 'granted') {
    nextAction = 'No blocker in loaded evidence — keep the signed grant and owner choice under review at renewal.'
  }
  return {
    companyId,
    productId,
    generatedAt: new Date(now).toISOString(),
    steps,
    summary: { effectiveAccess, primaryBlocker: blocker ? blocker.key : null, nextAction }
  }
}

// ── CC11 lead pipeline (shared by ExecutiveCockpit, Today, Leads, Bulk) ─────
// Canonical stages are the CRM stage values. Historic `converted` maps to
// `won` and historic `dropped` maps to `lost` only in the normaliser: the
// sales-CRM migration copied those status values into stage, bulk delete
// writes status='dropped' with stage='lost', and updateLeadCrm keeps stage
// and status equal — so the mapping agrees with the stored schema. Anything
// else stays unrecognised in a review bucket instead of counting as work.

export const CC_LEAD_STAGES = Object.freeze(['new', 'contacted', 'demo_scheduled', 'proposal_sent', 'won', 'lost'])
export const CC_LEAD_HISTORIC_STAGE_MAP = Object.freeze({ converted: 'won', dropped: 'lost' })
export const CC_LEAD_TERMINAL_STAGES = Object.freeze(['won', 'lost'])
export const CC_LEAD_OPEN_STAGES = Object.freeze(CC_LEAD_STAGES.filter((s) => !CC_LEAD_TERMINAL_STAGES.includes(s)))

/** @param {unknown} value @returns {string} */
function leadText(value) {
  return String(value ?? '').trim()
}

/**
 * Normalise a lead stage from a row (stage preferred, then status) or a bare
 * stage/status string. `archived` marks historic dropped rows, which belong
 * in searchable history rather than the active pipeline.
 * @param {unknown} input
 * @returns {{stage: string|null, raw: string, historic: boolean, needsReview: boolean, archived: boolean, terminal: boolean}}
 */
export function normalizeLeadStage(input) {
  const row = input && typeof input === 'object' && !Array.isArray(input)
    ? /** @type {Record<string, unknown>} */ (input)
    : null
  const rawStage = leadText(row ? row.stage : input).toLowerCase()
  const rawStatus = leadText(row ? row.status : '').toLowerCase()
  /** @param {string} raw */
  const canonicalOf = (raw) => {
    if (CC_LEAD_STAGES.includes(raw)) return raw
    return CC_LEAD_HISTORIC_STAGE_MAP[/** @type {'converted'|'dropped'} */ (raw)] || null
  }
  const stageCanonical = canonicalOf(rawStage)
  const statusCanonical = canonicalOf(rawStatus)
  const stage = stageCanonical || statusCanonical
  const raw = rawStage || rawStatus
  const archived = rawStatus === 'dropped' || raw === 'dropped'
  return {
    stage,
    raw,
    historic: !!stage && !CC_LEAD_STAGES.includes(raw) && (CC_LEAD_HISTORIC_STAGE_MAP[/** @type {'converted'|'dropped'} */ (raw)] === stage),
    needsReview: !stage,
    archived,
    terminal: !!stage && CC_LEAD_TERMINAL_STAGES.includes(stage)
  }
}

/** @param {unknown} stageOrRow @returns {boolean} */
export function isLeadWorkStage(stageOrRow) {
  const normalized = normalizeLeadStage(stageOrRow)
  return !!normalized.stage && CC_LEAD_OPEN_STAGES.includes(normalized.stage) && !normalized.archived
}

/**
 * Allowed stage moves for one edit. Same-stage edits (notes, value) stay
 * allowed even on terminal rows; terminal rows cannot change stage, nothing
 * moves back to `new`, and unrecognised stages need review first.
 * @param {unknown} from @param {unknown} to @returns {boolean}
 */
export function isLeadStageTransitionAllowed(from, to) {
  const target = normalizeLeadStage(to)
  if (!target.stage) return false
  const source = normalizeLeadStage(from)
  if (source.stage && source.stage === target.stage) return true
  if (!source.stage) return false
  if (source.terminal) return false
  if (target.stage === 'new') return false
  return true
}

// ── Time zones (CC11 appointments, CC17 broadcast windows) ───────────────────

/** @param {unknown} timeZone @returns {boolean} */
export function isValidTimeZoneId(timeZone) {
  const tz = leadText(timeZone)
  if (!tz) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** @param {number} utcMs @param {string} timeZone @returns {number} wall-clock-minus-UTC offset in ms */
function timeZoneOffsetMs(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(utcMs))
  /** @param {string} type */
  const part = (type) => Number(parts.find((p) => p.type === type)?.value || 0)
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))
  return wallAsUtc - Math.floor(utcMs / 1000) * 1000
}

/**
 * Convert a `datetime-local` wall time in an explicit IANA zone to a UTC ISO
 * instant. Returns null for malformed input or an unknown zone, so callers
 * fail closed instead of storing a zone-less guess.
 * @param {unknown} localValue @param {unknown} timeZone @returns {string|null}
 */
export function zonedLocalToUtcIso(localValue, timeZone) {
  const tz = leadText(timeZone)
  if (!isValidTimeZoneId(tz)) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(leadText(localValue))
  if (!match) return null
  const [, y, mo, d, h, mi, s] = match.map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || (s || 0) > 59) return null
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi, s || 0)
  let utcMs = wallAsUtc - timeZoneOffsetMs(wallAsUtc, tz)
  const refined = wallAsUtc - timeZoneOffsetMs(utcMs, tz)
  if (refined !== utcMs) utcMs = wallAsUtc - timeZoneOffsetMs(refined, tz)
  return new Date(utcMs).toISOString()
}

/**
 * Format an instant as a `datetime-local` value in an explicit zone (the
 * inverse of zonedLocalToUtcIso). Invalid instants yield ''.
 * @param {unknown} iso @param {unknown} timeZone @returns {string}
 */
export function formatInstantForZoneInput(iso, timeZone) {
  const date = new Date(leadText(iso))
  if (Number.isNaN(date.getTime())) return ''
  const tz = isValidTimeZoneId(timeZone) ? leadText(timeZone) : undefined
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(date)
  /** @param {string} type */
  const part = (type) => parts.find((p) => p.type === type)?.value || ''
  if (!part('year')) return ''
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`
}

/** @returns {string} */
function systemTimeZoneId() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

// ── CC11 lead edit reducer ───────────────────────────────────────────────────
// One reducer owns the whole edit draft (stage, follow-up, owner,
// probability, value, notes, losing reason, verified customer link) so the
// drawer, table select and edit panel cannot drift into separate models.
// CC11: owner_id/currency/crm_version are typed server fields (hosted
// migration 20261215122000, source-only until deployed). The payload
// includes them only when changed from the loaded row (or when a loaded
// crm_version exists), so pre-deploy rows keep the legacy save path and
// the domain can fail closed on typed edits until storage exists.

export const LEAD_EDIT_FIELDS = Object.freeze([
  'stage', 'follow_up_at', 'follow_up_timezone', 'owner', 'owner_id', 'probability',
  'estimated_value', 'currency', 'sales_notes', 'lost_reason', 'converted_lodge_id'
])

/**
 * @typedef {{leadId: string, baseStage: string|null, baseStageRaw: string, baseUpdatedAt: string, stage: string, follow_up_at: string, follow_up_timezone: string, owner: string, owner_id: string, baseOwnerId: string, baseCurrency: string, crm_version: number|null, probability: unknown, estimated_value: unknown, currency: string, sales_notes: string, lost_reason: string, converted_lodge_id: string}} LeadEditState
 */

/**
 * @param {Record<string, unknown>|null|undefined} lead
 * @param {{defaultTimeZone?: unknown}} [options]
 * @returns {LeadEditState}
 */
export function createLeadEditState(lead, options = {}) {
  const row = lead && typeof lead === 'object' ? lead : {}
  const normalized = normalizeLeadStage(row)
  const tz = isValidTimeZoneId(options.defaultTimeZone) ? leadText(options.defaultTimeZone) : systemTimeZoneId()
  return {
    leadId: leadText(row.id),
    baseStage: normalized.stage,
    baseStageRaw: normalized.raw,
    baseUpdatedAt: leadText(row.updated_at),
    stage: normalized.stage || '',
    follow_up_at: row.follow_up_at ? formatInstantForZoneInput(row.follow_up_at, tz) : '',
    follow_up_timezone: tz,
    owner: leadText(row.owner ?? row.assigned_to ?? row.owner_name),
    owner_id: leadText(row.owner_id),
    baseOwnerId: leadText(row.owner_id),
    baseCurrency: leadText(row.currency),
    crm_version: Number.isSafeInteger(row.crm_version) && Number(row.crm_version) >= 1 ? Number(row.crm_version) : null,
    probability: row.probability ?? 0,
    estimated_value: row.estimated_value ?? 0,
    currency: leadText(row.currency),
    sales_notes: leadText(row.sales_notes),
    lost_reason: leadText(row.lost_reason),
    converted_lodge_id: leadText(row.converted_lodge_id)
  }
}

/**
 * @param {LeadEditState} state
 * @param {{type?: unknown, field?: unknown, value?: unknown, stage?: unknown, lead?: unknown, options?: {defaultTimeZone?: unknown}}} action
 * @returns {LeadEditState}
 */
export function reduceLeadEdit(state, action = {}) {
  switch (action.type) {
    case 'init':
      return createLeadEditState(
        action.lead && typeof action.lead === 'object' ? /** @type {Record<string, unknown>} */ (action.lead) : {},
        action.options || {}
      )
    case 'field': {
      const field = leadText(action.field)
      if (!LEAD_EDIT_FIELDS.includes(field)) return state
      return { ...state, [field]: action.value }
    }
    case 'stage':
      return { ...state, stage: leadText(action.stage).toLowerCase() }
    case 'reset':
      return createLeadEditState({}, action.options || {})
    default:
      return state
  }
}

/**
 * Validate one lead edit draft. `knownCustomerIds` (array or Set) is the
 * verified-company list for conversion links; pass it whenever the caller
 * has the company directory so a Won link must name a real customer.
 * @param {LeadEditState} state
 * @param {{knownCustomerIds?: Iterable<unknown>|null, nowMs?: number}} [options]
 * @returns {{ok: boolean, errors: Record<string, string>}}
 */
export function validateLeadEdit(state, options = {}) {
  /** @type {Record<string, string>} */
  const errors = {}
  if (!state || !leadText(state.leadId)) errors.lead = 'No lead is open for editing.'
  const stage = leadText(state?.stage).toLowerCase()
  const canonical = CC_LEAD_STAGES.includes(stage) ? stage : null
  if (!canonical) {
    errors.stage = state?.baseStageRaw
      ? `“${state.baseStageRaw}” is not a recognised pipeline stage — this lead needs review before it can be edited.`
      : 'Choose a pipeline stage.'
  } else if (!state.baseStage) {
    errors.stage = 'This lead has an unrecognised stage and needs review before editing.'
  } else if (!isLeadStageTransitionAllowed(state.baseStage, stage)) {
    errors.stage = `This lead cannot move from “${state.baseStage}” to “${stage}”. Finished leads keep their outcome; reopening is a separate reviewed action.`
  }

  const probabilityRaw = state?.probability
  const probability = Number(probabilityRaw)
  if (probabilityRaw === '' || probabilityRaw === null || probabilityRaw === undefined
    || !Number.isFinite(probability) || !Number.isInteger(probability) || probability < 0 || probability > 100) {
    errors.probability = 'Probability must be a whole number between 0 and 100.'
  }

  const valueRaw = state?.estimated_value
  const amount = Number(valueRaw)
  if (valueRaw === '' || valueRaw === null || valueRaw === undefined || !Number.isFinite(amount) || amount < 0) {
    errors.estimated_value = 'Estimated value must be a finite amount of 0 or more.'
  }
  const currency = leadText(state?.currency)
  if (!errors.estimated_value && amount > 0 && !currency) {
    errors.currency = 'Enter the 3-letter currency code for this amount (for example BWP).'
  } else if (currency && !/^[A-Za-z]{3}$/.test(currency)) {
    errors.currency = 'Currency must be a 3-letter code (for example BWP).'
  }
  const ownerId = leadText(state?.owner_id)
  if (ownerId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId)) {
    errors.owner_id = 'Choose a valid lead owner from the list.'
  }

  const followUp = leadText(state?.follow_up_at)
  const zone = leadText(state?.follow_up_timezone)
  if (followUp) {
    if (!zone) errors.follow_up_timezone = 'Choose the time zone for this follow-up time.'
    else if (!isValidTimeZoneId(zone)) errors.follow_up_timezone = `“${zone}” is not a recognised time zone.`
    else if (!zonedLocalToUtcIso(followUp, zone)) errors.follow_up_at = 'Enter a valid follow-up date and time.'
  }
  if (canonical === 'demo_scheduled' && !followUp && !errors.follow_up_at) {
    errors.follow_up_at = 'A demo needs a follow-up date and time in an explicit time zone.'
  }

  if (canonical === 'won' && state.baseStage !== 'won') {
    const link = leadText(state.converted_lodge_id)
    if (!link) {
      errors.converted_lodge_id = 'Link the verified customer company before marking this lead Won.'
    } else if (options.knownCustomerIds != null) {
      const known = new Set([...options.knownCustomerIds].map((v) => leadText(v)).filter(Boolean))
      if (!known.has(link)) errors.converted_lodge_id = 'The linked company is not a verified customer in the directory. Choose again — no substitute was used.'
    }
  }
  if (canonical === 'lost' && state.baseStage !== 'lost' && !leadText(state.lost_reason)) {
    errors.lost_reason = 'Give the reason this lead was lost before saving.'
  }
  return { ok: Object.keys(errors).length === 0, errors }
}

/**
 * Persisted update for updateLeadCrm. Assumes validateLeadEdit passed.
 * CC11 typed fields (owner_id/currency) are included only when changed
 * from the loaded row; expected_version is included when the loaded row
 * carries crm_version, routing post-deploy saves through the optimistic-
 * lock RPC. The follow-up timezone is converted into the stored instant
 * and never persisted as text.
 * @param {LeadEditState} state @returns {Record<string, unknown>}
 */
export function buildLeadUpdatePayload(state) {
  const followUp = leadText(state?.follow_up_at)
  const payload = {
    stage: leadText(state?.stage).toLowerCase(),
    status: leadText(state?.stage).toLowerCase(),
    follow_up_at: followUp ? zonedLocalToUtcIso(followUp, state.follow_up_timezone) : null,
    sales_notes: leadText(state?.sales_notes),
    estimated_value: Number(state?.estimated_value) || 0,
    probability: Number(state?.probability) || 0,
    lost_reason: leadText(state?.lost_reason) || null,
    converted_lodge_id: leadText(state?.converted_lodge_id) || null
  }
  const ownerId = leadText(state?.owner_id)
  if (ownerId !== leadText(state?.baseOwnerId)) payload.owner_id = ownerId || null
  const currency = leadText(state?.currency).toUpperCase()
  if (currency !== leadText(state?.baseCurrency).toUpperCase()) payload.currency = currency || null
  if (Number.isSafeInteger(state?.crm_version)) payload.expected_version = state.crm_version
  return payload
}

/**
 * Confirm a lead save only from an authoritative returned row. The main
 * handler resolves failures as `{success:false,error}` objects (it does not
 * reject), so a resolved promise alone is never success.
 * @param {unknown} result @param {unknown} leadId
 * @returns {{ok: true, row: Record<string, unknown>}|{ok: false, message: string}}
 */
export function isLeadSaveConfirmed(result, leadId) {
  const fail = (/** @type {string} */ message) => ({ ok: false, message })
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return fail('The save returned no authoritative lead row. Your draft is kept — check the outcome before retrying.')
  }
  const row = /** @type {Record<string, unknown>} */ (result)
  const errorText = typeof row.error === 'string' ? row.error.trim()
    : row.error && typeof row.error === 'object' ? leadText(/** @type {Record<string, unknown>} */ (row.error).message) : ''
  if (row.success === false || row.ok === false || errorText) {
    return fail(errorText || 'The lead save was refused. Your draft is kept — correct it and retry.')
  }
  const expected = leadText(leadId)
  if (expected && row.id !== undefined && leadText(row.id) !== expected) {
    return fail('The save returned a different lead. Your draft is kept — reload before retrying.')
  }
  if (expected && row.id === undefined && row.success !== true && row.ok !== true) {
    return fail('The save returned no authoritative lead row. Your draft is kept — check the outcome before retrying.')
  }
  return { ok: true, row }
}

/**
 * Detect that the stored row moved after the draft was opened (stage or
 * updated_at revision), so a stale editor cannot silently overwrite it.
 * @param {LeadEditState} draft @param {unknown} freshRow
 * @returns {{conflict: boolean, message: string}}
 */
export function leadEditConflict(draft, freshRow) {
  if (!draft || !freshRow || typeof freshRow !== 'object') return { conflict: false, message: '' }
  const row = /** @type {Record<string, unknown>} */ (freshRow)
  if (!draft.leadId || leadText(row.id) !== draft.leadId) return { conflict: false, message: '' }
  const freshStage = normalizeLeadStage(row).stage
  const stageChanged = !!draft.baseStage && !!freshStage && freshStage !== draft.baseStage
  const revisionChanged = !!draft.baseUpdatedAt && !!leadText(row.updated_at) && leadText(row.updated_at) !== draft.baseUpdatedAt
    || (Number.isSafeInteger(draft.crm_version) && Number.isSafeInteger(row.crm_version) && row.crm_version !== draft.crm_version)
  if (!stageChanged && !revisionChanged) return { conflict: false, message: '' }
  return {
    conflict: true,
    message: `This lead changed since you opened it (${freshStage || 'unknown stage'}${revisionChanged ? ', updated again' : ''}). Review the current lead, then re-apply your notes — your draft here was not saved over it.`
  }
}

/**
 * Unique past-due follow-ups on open leads (one per lead + due instant).
 * @param {unknown[]} leads @param {number} [nowMs] @returns {Record<string, unknown>[]}
 */
export function dedupeOverdueFollowUps(leads, nowMs = Date.now()) {
  const seen = new Map()
  for (const row of Array.isArray(leads) ? leads : []) {
    if (!row || typeof row !== 'object') continue
    const record = /** @type {Record<string, unknown>} */ (row)
    if (!isLeadWorkStage(record)) continue
    const due = Date.parse(leadText(record.follow_up_at))
    if (!Number.isFinite(due) || due >= nowMs) continue
    const key = `${leadText(record.id) || leadText(record.email)}|${leadText(record.follow_up_at)}`
    if (!seen.has(key)) seen.set(key, record)
  }
  return [...seen.values()].sort((a, b) => Date.parse(leadText(a.follow_up_at)) - Date.parse(leadText(b.follow_up_at)))
}

/**
 * Shared pipeline summary so Cockpit/Today/Leads/Bulk counts agree.
 * Archived (dropped) and unrecognised rows are reported separately, never
 * folded into open stages.
 * @param {unknown[]} leads
 * @returns {{counts: Record<string, number>, archivedCount: number, reviewCount: number, totalActive: number, conversionRate: number}}
 */
export function summarizeLeads(leads) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(CC_LEAD_STAGES.map((s) => [s, 0]))
  let archivedCount = 0
  let reviewCount = 0
  for (const row of Array.isArray(leads) ? leads : []) {
    const normalized = normalizeLeadStage(row)
    if (normalized.archived) { archivedCount += 1; continue }
    if (!normalized.stage) { reviewCount += 1; continue }
    counts[normalized.stage] += 1
  }
  const totalActive = Object.values(counts).reduce((sum, n) => sum + n, 0)
  return {
    counts,
    archivedCount,
    reviewCount,
    totalActive,
    conversionRate: totalActive > 0 ? Math.round((counts.won / totalActive) * 100) : 0
  }
}

/**
 * Searchable archive: historic dropped leads only.
 * @param {unknown[]} leads @param {unknown} search @returns {Record<string, unknown>[]}
 */
export function filterLeadHistory(leads, search) {
  const q = leadText(search).toLowerCase()
  return (Array.isArray(leads) ? leads : []).filter((row) => {
    if (!row || typeof row !== 'object') return false
    const record = /** @type {Record<string, unknown>} */ (row)
    if (!normalizeLeadStage(record).archived) return false
    if (!q) return true
    return [record.contact_name, record.lodge_name, record.email, record.id]
      .some((v) => leadText(v).toLowerCase().includes(q))
  })
}

// ── CC16 notifications (inbox / rules / events transport results) ──────────
// Explicit results only: a failure must never decode as a zero count. The
// decoder stays compatible with older mains that returned a bare `{count}`
// or a bare number (those shapes carry no failure signal and are accepted
// as legacy successes), while any explicit ok:false / success:false / error
// is a failure no matter what count accompanies it.

/** @param {unknown} value @returns {string} */
function notificationErrorText(value) {
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object') {
    const message = /** @type {Record<string, unknown>} */ (value).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return ''
}

/**
 * @param {unknown} result
 * @returns {{ok: true, count: number, empty: boolean}|{ok: false, count: null, error: {code: string, message: string}}}
 */
export function decodeNotificationCountResult(result) {
  /** @param {string} message */
  const fail = (message) => ({ ok: false, count: null, error: { code: 'notification_result_failed', message } })
  let rawCount
  if (typeof result === 'number') {
    rawCount = result
  } else if (result && typeof result === 'object' && !Array.isArray(result)) {
    const row = /** @type {Record<string, unknown>} */ (result)
    if (row.ok === false || row.success === false) {
      return fail(notificationErrorText(row.error) || 'The notification request failed. Unread state was not changed.')
    }
    const errorText = notificationErrorText(row.error)
    if (errorText) return fail(errorText)
    rawCount = row.count
  } else {
    return fail('The notification request returned no explicit result.')
  }
  const count = typeof rawCount === 'string' && rawCount.trim() ? Number(rawCount) : rawCount
  if (typeof count !== 'number' || !Number.isFinite(count) || !Number.isInteger(count) || count < 0) {
    return fail('The notification request did not return a valid count.')
  }
  return { ok: true, count, empty: count === 0 }
}

/** Cleanup success requires an explicit ok (or legacy bare count); ok:false is failure even at count 0. @param {unknown} result */
export function decodeNotificationCleanupResult(result) {
  return decodeNotificationCountResult(result)
}

/**
 * Operator acknowledgement receipt for notification events. Acknowledging
 * records operator review only; it is never provider dispatch proof.
 * @param {unknown} result
 * @returns {{ok: true}|{ok: false, message: string}}
 */
export function decodeNotificationEventAckResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, message: 'Acknowledgement returned no receipt. The event was not marked.' }
  }
  const row = /** @type {Record<string, unknown>} */ (result)
  if (row.ok === false || row.success === false) {
    return { ok: false, message: notificationErrorText(row.error) || 'Acknowledgement was refused. The event was not marked.' }
  }
  const errorText = notificationErrorText(row.error)
  if (errorText) return { ok: false, message: errorText }
  if (row.ok !== true && row.success !== true && typeof row.updated !== 'number') {
    return { ok: false, message: 'Acknowledgement returned no positive receipt. The event was not marked.' }
  }
  return { ok: true }
}

/** @typedef {{unread_only?: unknown, type?: unknown}} NotificationInboxFilter */

/**
 * Candidate IDs for a bounded mark-all: unread rows in the loaded list that
 * match the type filter. IDs are frozen at preview time, so alerts that
 * arrive after the preview are preserved unread.
 * @param {unknown[]} notifications @param {NotificationInboxFilter} [filter] @returns {string[]}
 */
export function notificationMarkAllCandidates(notifications, filter = {}) {
  const type = leadText(filter.type)
  return (Array.isArray(notifications) ? notifications : [])
    .filter((row) => {
      if (!row || typeof row !== 'object') return false
      const record = /** @type {Record<string, unknown>} */ (row)
      if (record.read_at) return false
      if (type && leadText(record.type) !== type) return false
      return !!leadText(record.id)
    })
    .map((row) => leadText(/** @type {Record<string, unknown>} */ (row).id))
}

/**
 * @param {unknown[]} notifications @param {NotificationInboxFilter} filter
 * @param {{audienceLabel?: string, nowIso?: string}} [options]
 * @returns {{audienceLabel: string, filterLabel: string, candidateIds: string[], candidateCount: number, watermarkAt: string|null}}
 */
export function buildMarkAllPreview(notifications, filter = {}, options = {}) {
  const rows = Array.isArray(notifications) ? notifications : []
  let watermarkMs = null
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const created = Date.parse(leadText(/** @type {Record<string, unknown>} */ (row).created_at))
    if (Number.isFinite(created) && (watermarkMs === null || created > watermarkMs)) watermarkMs = created
  }
  const candidateIds = notificationMarkAllCandidates(rows, filter)
  return {
    audienceLabel: leadText(options.audienceLabel) || 'Command Central administrators',
    filterLabel: `${filter.unread_only ? 'Unread only' : 'All shown'} · Type: ${leadText(filter.type) || 'all'}`,
    candidateIds,
    candidateCount: candidateIds.length,
    watermarkAt: watermarkMs !== null ? new Date(watermarkMs).toISOString() : (options.nowIso || null)
  }
}

/**
 * Validate a saved notification rule revision before toggling or previewing.
 * @param {unknown} rule @returns {{ok: boolean, errors: string[]}}
 */
export function validateNotificationRuleRevision(rule) {
  const errors = []
  if (!rule || typeof rule !== 'object') return { ok: false, errors: ['Rule is unavailable. Reload the rules first.'] }
  const record = /** @type {Record<string, unknown>} */ (rule)
  if (!leadText(record.rule_key)) errors.push('The saved rule has no rule key.')
  if (!leadText(record.updated_at)) errors.push('Saved revision timestamp is missing — reload before changing this rule.')
  if (record.severity !== undefined && !['info', 'warning', 'critical'].includes(leadText(record.severity))) {
    errors.push('Saved severity is not recognised.')
  }
  if (record.channel !== undefined && !['inbox', 'email', 'both'].includes(leadText(record.channel))) {
    errors.push('Saved channel is not recognised.')
  }
  if (record.cooldown_minutes !== undefined) {
    const cooldown = Number(record.cooldown_minutes)
    if (!Number.isFinite(cooldown) || !Number.isInteger(cooldown) || cooldown < 0) errors.push('Saved cooldown is not a valid whole number of minutes.')
  }
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') {
    errors.push('Saved enabled state is not recognised.')
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Group identical source events (same rule, entity type and entity) under
 * one outstanding issue, newest observation first.
 * @param {unknown[]} events
 * @returns {Array<{key: string, ruleKey: string, entityType: string, entityId: string, entityLabel: string, count: number, ids: string[], firstAt: string, lastAt: string}>}
 */
export function groupNotificationEventsBySource(events) {
  /** @type {Map<string, {key: string, ruleKey: string, entityType: string, entityId: string, entityLabel: string, count: number, ids: string[], firstAt: string, lastAt: string}>} */
  const groups = new Map()
  for (const row of Array.isArray(events) ? events : []) {
    if (!row || typeof row !== 'object') continue
    const record = /** @type {Record<string, unknown>} */ (row)
    const ruleKey = leadText(record.rule_key)
    const entityType = leadText(record.entity_type)
    const entityId = leadText(record.entity_id)
    const key = `${ruleKey}|${entityType}|${entityId}`
    const at = leadText(record.created_at)
    const existing = groups.get(key)
    if (existing) {
      existing.count += 1
      if (leadText(record.id)) existing.ids.push(leadText(record.id))
      if (at && at > existing.lastAt) existing.lastAt = at
      if (at && (!existing.firstAt || at < existing.firstAt)) existing.firstAt = at
      if (leadText(record.entity_label)) existing.entityLabel = leadText(record.entity_label)
    } else {
      groups.set(key, {
        key, ruleKey, entityType, entityId,
        entityLabel: leadText(record.entity_label),
        count: 1,
        ids: leadText(record.id) ? [leadText(record.id)] : [],
        firstAt: at, lastAt: at
      })
    }
  }
  return [...groups.values()].sort((a, b) => (b.count - a.count) || (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0))
}

/**
 * Transport evidence view for one event row. Fields the store does not
 * report are labelled as such — never invented.
 * @param {Record<string, unknown>} event
 * @returns {{sourceLabel: string, attemptLabel: string, recipientCountLabel: string, providerEvidenceLabel: string, retryLabel: string, lastErrorCategoryLabel: string, operatorStateLabel: string}}
 */
export function notificationEventTransportView(event) {
  const payload = event?.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
    ? /** @type {Record<string, unknown>} */ (event.payload)
    : {}
  /** @param {...unknown} values @returns {unknown} */
  const first = (...values) => values.find((v) => v !== undefined && v !== null && v !== '')
  /** @param {unknown} value @returns {string} */
  const countLabel = (value) => {
    const n = Number(value)
    return value !== undefined && value !== null && value !== '' && Number.isFinite(n) ? String(n) : 'not reported'
  }
  const attempt = first(payload.attempt, payload.attempt_count, event?.attempt_count)
  const recipients = first(
    payload.recipient_count, payload.recipientCount, event?.recipient_count,
    Array.isArray(payload.recipients) ? payload.recipients.length : undefined
  )
  const dispatchedAt = leadText(event?.dispatched_at)
  const provider = first(payload.provider, payload.provider_ref, payload.provider_reference, event?.provider)
  const lastError = first(payload.last_error_category, payload.error_category, payload.last_error, event?.last_error_category)
  const dispatched = event?.dispatched === true
  return {
    sourceLabel: `${leadText(event?.entity_type) || 'unknown source'}${leadText(event?.entity_id) ? ` · ${leadText(event.entity_id)}` : ''} via ${leadText(event?.rule_key) || 'unknown rule'}`,
    attemptLabel: attempt !== undefined ? String(attempt) : 'not reported',
    recipientCountLabel: countLabel(recipients),
    providerEvidenceLabel: provider ? String(provider) : (dispatchedAt ? `Operator-marked dispatched at ${dispatchedAt} (no provider receipt reported)` : 'no provider evidence reported'),
    retryLabel: leadText(first(payload.retry_status, payload.retryStatus)) || (dispatched ? 'operator acknowledgement recorded' : 'awaiting operator acknowledgement'),
    lastErrorCategoryLabel: lastError ? String(lastError) : 'none reported',
    operatorStateLabel: dispatched ? 'Operator-marked dispatched — acknowledgement is not provider proof' : 'Awaiting operator acknowledgement'
  }
}

/**
 * Retention preview for inbox cleanup. Counts cover the loaded list only;
 * the server may hold more, and audit/event history is retained elsewhere.
 * @param {unknown[]} notifications @param {number} [retentionDays] @param {number} [nowMs]
 * @returns {{retentionDays: number, cutoffIso: string, loadedCount: number, eligibleLoadedCount: number, oldestEligibleAt: string|null}}
 */
export function buildNotificationCleanupPreview(notifications, retentionDays = 90, nowMs = Date.now()) {
  const days = Number.isFinite(Number(retentionDays)) && Number(retentionDays) > 0 ? Number(retentionDays) : 90
  const cutoffMs = nowMs - days * 86400000
  const rows = Array.isArray(notifications) ? notifications : []
  let eligibleLoadedCount = 0
  /** @type {number|null} */
  let oldestMs = null
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const created = Date.parse(leadText(/** @type {Record<string, unknown>} */ (row).created_at))
    if (Number.isFinite(created) && created < cutoffMs) {
      eligibleLoadedCount += 1
      if (oldestMs === null || created < oldestMs) oldestMs = created
    }
  }
  return {
    retentionDays: days,
    cutoffIso: new Date(cutoffMs).toISOString(),
    loadedCount: rows.length,
    eligibleLoadedCount,
    oldestEligibleAt: oldestMs !== null ? new Date(oldestMs).toISOString() : null
  }
}

// ── CC17 broadcasts (composer review) and email secret states ──────────────

/**
 * @typedef {{title?: unknown, message?: unknown, productScope?: unknown, audience?: unknown, zone?: unknown, startAt?: unknown, expiresAt?: unknown}} BroadcastDraft
 */

/**
 * Validate a broadcast draft before any review freeze. Product and zone are
 * required; start/expiry are optional but must be explicit zoned instants
 * when given, and expiry must follow start and lie in the future.
 * @param {BroadcastDraft} draft @param {number} [nowMs]
 * @returns {{ok: boolean, errors: Record<string, string>, normalized: {title: string, message: string, productScope: string, audience: string, zone: string, startIso: string|null, expiresIso: string|null}}}
 */
export function validateBroadcastDraft(draft, nowMs = Date.now()) {
  /** @type {Record<string, string>} */
  const errors = {}
  const title = leadText(draft?.title)
  const message = leadText(draft?.message)
  const productScope = leadText(draft?.productScope)
  const audience = leadText(draft?.audience)
  const zone = leadText(draft?.zone)
  if (!title) errors.title = 'Give the announcement a title.'
  if (!message) errors.message = 'Write the announcement message.'
  if (!productScope) errors.productScope = 'Choose the product scope for this announcement.'
  if (!audience) errors.audience = 'Choose the audience for this announcement.'
  if (!zone) errors.zone = 'Choose the business time zone for the start and expiry times.'
  else if (!isValidTimeZoneId(zone)) errors.zone = `“${zone}” is not a recognised time zone.`

  const startRaw = leadText(draft?.startAt)
  const expiresRaw = leadText(draft?.expiresAt)
  const startIso = startRaw && zone ? zonedLocalToUtcIso(startRaw, zone) : null
  const expiresIso = expiresRaw && zone ? zonedLocalToUtcIso(expiresRaw, zone) : null
  if (startRaw && !startIso) errors.startAt = 'Enter a valid start date and time in the chosen zone.'
  if (expiresRaw && !expiresIso) errors.expiresAt = 'Enter a valid expiry date and time in the chosen zone.'
  if (startIso && expiresIso && Date.parse(expiresIso) <= Date.parse(startIso)) {
    errors.expiresAt = 'Expiry must be after the start time.'
  }
  if (expiresIso && Date.parse(expiresIso) <= nowMs) {
    errors.expiresAt = 'Expiry must be in the future — this announcement would already be expired.'
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    normalized: { title, message, productScope, audience, zone, startIso, expiresIso }
  }
}

/**
 * Freeze a reviewed broadcast: recipient/exclusion counts and every
 * audience/schedule field are fingerprinted. Anything the current
 * broadcast store cannot honour (product targeting, targeted audiences,
 * future scheduling) is a local draft only — never a speculative enqueue.
 * @param {BroadcastDraft} draft
 * @param {{recipientCount?: number|null, excludedCount?: number|null, frozenAtIso?: string, nowMs?: number}} [options]
 * @returns {{ok: boolean, errors: Record<string, string>, snapshot: Record<string, unknown>|null}}
 */
export function freezeBroadcastReview(draft, options = {}) {
  const nowMs = options.nowMs ?? Date.now()
  const validation = validateBroadcastDraft(draft, nowMs)
  if (!validation.ok) return { ok: false, errors: validation.errors, snapshot: null }
  const n = validation.normalized
  const recipientCount = typeof options.recipientCount === 'number' && Number.isFinite(options.recipientCount) ? options.recipientCount : null
  const excludedCount = typeof options.excludedCount === 'number' && Number.isFinite(options.excludedCount) ? options.excludedCount : null
  /** @type {string[]} */
  const modeReasons = []
  if (n.productScope !== 'all') modeReasons.push('Product-targeted banners are not supported by the broadcast store, which posts to every lodge user.')
  if (n.audience !== 'all_companies') modeReasons.push('Targeted audiences are not supported by the broadcast store yet.')
  if (n.startIso && Date.parse(n.startIso) > nowMs) modeReasons.push('Future scheduling is not supported by the broadcast store yet.')
  const fingerprint = JSON.stringify({ ...n, recipientCount, excludedCount })
  return {
    ok: true,
    errors: {},
    snapshot: {
      ...n,
      recipientCount,
      excludedCount,
      frozenAtIso: leadText(options.frozenAtIso) || new Date(nowMs).toISOString(),
      scheduleMode: modeReasons.length ? 'local_draft' : 'post_now',
      modeReasons,
      fingerprint
    }
  }
}

/**
 * True only while the draft and frozen counts still match the review.
 * @param {Record<string, unknown>|null|undefined} snapshot @param {BroadcastDraft} draft
 * @param {{recipientCount?: number|null, excludedCount?: number|null, nowMs?: number}} [options]
 * @returns {{current: boolean, reason: string}}
 */
export function isBroadcastReviewCurrent(snapshot, draft, options = {}) {
  if (!snapshot) return { current: false, reason: 'Review the audience and schedule before posting.' }
  const refrozen = freezeBroadcastReview(draft, { ...options, frozenAtIso: leadText(snapshot.frozenAtIso) })
  if (!refrozen.ok || !refrozen.snapshot) return { current: false, reason: 'The draft no longer validates — review it again.' }
  if (refrozen.snapshot.fingerprint !== snapshot.fingerprint) {
    return { current: false, reason: 'Audience, schedule or content changed after review — the frozen review is stale. Review again.' }
  }
  return { current: true, reason: '' }
}

/** Delivery state derivable from the stored banner row (no fabricated delivery). @param {unknown} row @param {number} [nowMs] @returns {'active'|'inactive'|'expired'|'unknown'} */
export function broadcastRowState(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') return 'unknown'
  const record = /** @type {Record<string, unknown>} */ (row)
  const expires = leadText(record.expires_at)
  if (expires && Number.isFinite(Date.parse(expires)) && Date.parse(expires) <= nowMs) return 'expired'
  return record.is_active === true ? 'active' : 'inactive'
}

// ── CC17 email secret states ─────────────────────────────────────────────────
// The renderer never receives a credential: the main read returns either ''
// or the unchanged sentinel. Save/test carry an explicit secretState —
// 'unchanged' keeps the stored secret, 'replace' requires a new one, and
// 'clear' removes it — while the legacy sentinel alone still means
// 'unchanged' for older lodge settings callers.

export const EMAIL_PASSWORD_UNCHANGED_SENTINEL = '********'

/** @param {unknown} passValue @returns {'unchanged'|'unset'} */
export function resolveEmailSecretStateOnLoad(passValue) {
  if (passValue === EMAIL_PASSWORD_UNCHANGED_SENTINEL) return 'unchanged'
  if (!leadText(passValue)) return 'unset'
  // Any other prefilled value is treated as an opaque placeholder, never
  // echoed back as a credential.
  return 'unchanged'
}

/**
 * @param {Record<string, unknown>} config
 * @param {'unchanged'|'replace'|'clear'} [secretState]
 * @returns {{ok: boolean, errors: string[], secretState: string, payload: Record<string, unknown>}}
 */
export function buildEmailConfigPayload(config = {}, secretState) {
  /** @type {string[]} */
  const errors = []
  const derived = secretState === 'replace' || secretState === 'clear' || secretState === 'unchanged'
    ? secretState
    : config.pass === EMAIL_PASSWORD_UNCHANGED_SENTINEL ? 'unchanged'
      : leadText(config.pass) ? 'replace' : 'clear'
  const portRaw = config.port
  const port = portRaw === '' || portRaw === undefined || portRaw === null ? 587 : Number(portRaw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('Port must be a whole number between 1 and 65535.')
  let pass = ''
  if (derived === 'unchanged') {
    pass = EMAIL_PASSWORD_UNCHANGED_SENTINEL
  } else if (derived === 'replace') {
    pass = typeof config.pass === 'string' ? config.pass : leadText(config.pass)
    if (!pass) errors.push('Enter the new password to replace the saved one, or choose Keep saved password.')
    else if (pass === EMAIL_PASSWORD_UNCHANGED_SENTINEL) errors.push('That is the unchanged placeholder, not a new password. Type the replacement password.')
  }
  return {
    ok: errors.length === 0,
    errors,
    secretState: derived,
    payload: {
      ...config,
      port,
      pass,
      secretState: derived
    }
  }
}
