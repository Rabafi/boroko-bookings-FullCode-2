// @ts-check
/**
 * CC22 pure logic for the Managed setup surface and PaymentGatewayConfig.
 * No DOM/React access here: form keying, draft storage policy and payment
 * result decoding are pure functions over their inputs (storage objects are
 * injected), so node --test can pin the contracts.
 *
 * Boundaries encoded here:
 * - Managed setup shows only workflows available for the selected product.
 *   Website Build and Payment Links Readiness are Lodge/Hotel implementation
 *   checklists, never a Bar add-on catalogue; the hospitality-pos product
 *   gets no managed-setup workflows and no hosted-payment dependency.
 * - Every form is keyed by operator + tenant + product + workflow. A
 *   missing component yields no key (fail closed, no active-lodge fallback).
 * - Local drafts are nonsecret-only (allowlist). Ambiguous legacy drafts
 *   (keyed only by lodge+workflow, written before operator/product keying)
 *   migrate to a review bucket and are never displayed under a new target.
 */

export const MANAGED_SETUP_WORKFLOWS = Object.freeze([
  Object.freeze({
    id: 'website',
    workflowKey: 'custom_website',
    label: 'Website Build',
    kind: 'checklist',
    productIds: Object.freeze(['lodge-camp', 'hotel']),
    prerequisites: Object.freeze([
      'Property logo, brand colours and hero imagery confirmed',
      'Room type and package pages defined',
      'Domain/DNS status and launch owner recorded'
    ])
  }),
  Object.freeze({
    id: 'payment-readiness',
    workflowKey: 'payment_gateway',
    label: 'Payment Links Readiness',
    kind: 'checklist',
    productIds: Object.freeze(['lodge-camp', 'hotel']),
    prerequisites: Object.freeze([
      'Property-owned merchant/provider details captured',
      'Proof-of-payment review required before activation',
      'Provider keys configured server-side before any live verification'
    ])
  }),
  Object.freeze({
    id: 'gateway',
    workflowKey: 'payment_gateway',
    label: 'Payment Gateway Setup',
    kind: 'provider-config',
    productIds: Object.freeze(['lodge-camp', 'hotel']),
    prerequisites: Object.freeze([
      'Authorised target company selected explicitly',
      'Provider credentials entered only in the save form (never echoed back)'
    ])
  })
])

/** @param {unknown} productId @returns {typeof MANAGED_SETUP_WORKFLOWS[number][]} */
export function availableManagedSetupWorkflows(productId) {
  const product = typeof productId === 'string' ? productId.trim() : ''
  if (!product) return []
  return MANAGED_SETUP_WORKFLOWS.filter((workflow) => workflow.productIds.includes(product))
}

/**
 * Notice shown when the selected product has no managed-setup workflows.
 * @param {unknown} productLabel
 * @returns {string}
 */
export function managedSetupUnavailableNotice(productLabel) {
  const label = typeof productLabel === 'string' && productLabel.trim() ? productLabel.trim() : 'This product'
  return `No managed-setup workflows are available for ${label} in Command Central. `
    + 'Website Build and Payment Links Readiness are Lodge/Hotel implementation checklists, not a Bar add-on catalogue. '
    + 'Local Bar selling does not depend on hosted payment setup, and add-on activation remains under Access & billing.'
}

/**
 * Canonical form key for one operator+tenant+product+workflow form.
 * Returns null when any component is missing: callers must fail closed
 * rather than fall back to an active-lodge or previous-operator form.
 * @param {{operatorId?: unknown, tenantId?: unknown, productId?: unknown, workflowId?: unknown}} input
 * @returns {string|null}
 */
export function managedSetupFormKey(input = {}) {
  const parts = [input.operatorId, input.tenantId, input.productId, input.workflowId]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
  if (parts.some((part) => !part)) return null
  return `cc22:v1:${parts.map((part) => encodeURIComponent(part)).join(':')}`
}

/** Fields permitted in a local managed-setup draft. Everything else is dropped. */
export const MANAGED_DRAFT_FIELDS = Object.freeze(['owner', 'targetDate', 'notes', 'completed', 'updatedAt', 'operationId'])

const SECRET_LIKE_KEY = /(secret|password|passwd|pwd|token|api[_-]?key|private[_-]?key|access[_-]?key|credential|authorization|signature|webhook[_-]?secret)/i

/** @param {unknown} key @returns {boolean} */
export function isSecretLikeKey(key) {
  return typeof key === 'string' && SECRET_LIKE_KEY.test(key)
}

/** @returns {{owner: string, targetDate: string, notes: string, completed: string[], updatedAt: string|null, operationId: string|null}} */
export function emptyManagedDraft() {
  return { owner: '', targetDate: '', notes: '', completed: [], updatedAt: null, operationId: null }
}

/**
 * Reduce any draft-shaped value to the nonsecret allowlist. Secret-like
 * keys, unknown fields and wrongly-typed values never survive.
 * @param {unknown} input
 * @returns {ReturnType<typeof emptyManagedDraft>}
 */
export function sanitizeManagedDraft(input) {
  const draft = emptyManagedDraft()
  if (!input || typeof input !== 'object' || Array.isArray(input)) return draft
  const source = /** @type {Record<string, unknown>} */ (input)
  if (typeof source.owner === 'string') draft.owner = source.owner.slice(0, 120)
  if (typeof source.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(source.targetDate)) draft.targetDate = source.targetDate
  if (typeof source.notes === 'string') draft.notes = source.notes.slice(0, 4000)
  if (Array.isArray(source.completed)) {
    const seen = new Set()
    for (const entry of source.completed) {
      if (typeof entry !== 'string' || !entry) continue
      const task = entry.slice(0, 200)
      if (seen.has(task)) continue
      seen.add(task)
      draft.completed.push(task)
      if (draft.completed.length >= 100) break
    }
  }
  if (typeof source.updatedAt === 'string' && source.updatedAt) draft.updatedAt = source.updatedAt.slice(0, 64)
  if (typeof source.operationId === 'string' && source.operationId) draft.operationId = source.operationId.slice(0, 80)
  return draft
}

/** Legacy pre-CC22 key: lodge+workflow only (ambiguous operator/product). */
export function legacyManagedDraftKey(workflowKey, lodgeId) {
  return `bb:enterprise-workflow:${lodgeId || 'active-lodge'}:${workflowKey}`
}

/** Scoped CC22 draft key for one canonical form key. */
export function scopedManagedDraftKey(formKey) {
  return `bb:managed-setup:${formKey}`
}

/** Review bucket for ambiguous legacy drafts: tenant+workflow only, never auto-applied. */
export function reviewManagedDraftKey(workflowKey, lodgeId) {
  return `bb:managed-setup-review:${lodgeId || 'active-lodge'}:${workflowKey}`
}

/**
 * @typedef {{getItem: (key: string) => string|null, setItem: (key: string, value: string) => void, removeItem: (key: string) => void}} ManagedDraftStorage
 */

/** @param {ManagedDraftStorage} storage @param {string} key @returns {ReturnType<typeof emptyManagedDraft>|null} */
export function readManagedDraft(storage, key) {
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    return sanitizeManagedDraft(JSON.parse(raw))
  } catch {
    return null
  }
}

/** @param {ManagedDraftStorage} storage @param {string} key @param {unknown} draft @returns {{ok: boolean, error: string}} */
export function writeManagedDraft(storage, key, draft) {
  try {
    storage.setItem(key, JSON.stringify(sanitizeManagedDraft(draft)))
    return { ok: true, error: '' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Local draft could not be saved' }
  }
}

/**
 * Move an ambiguous legacy draft into the review bucket without ever
 * displaying it under a new target. The legacy entry is removed only after
 * the review copy is safely written; a storage failure leaves it in place.
 * @param {ManagedDraftStorage} storage
 * @param {{workflowKey: string, lodgeId?: string|null, nowIso?: string}} input
 * @returns {{migrated: boolean, reviewKey: string|null, unreadable: boolean, error: string}}
 */
export function migrateAmbiguousManagedDraft(storage, input) {
  const legacyKey = legacyManagedDraftKey(input.workflowKey, input.lodgeId)
  const reviewKey = reviewManagedDraftKey(input.workflowKey, input.lodgeId)
  let raw
  try {
    raw = storage.getItem(legacyKey)
  } catch {
    return { migrated: false, reviewKey: null, unreadable: false, error: 'Local draft storage could not be read' }
  }
  if (!raw) return { migrated: false, reviewKey: null, unreadable: false, error: '' }

  let payload
  let unreadable = false
  try {
    payload = { migratedAt: input.nowIso || new Date().toISOString(), sourceKey: legacyKey, draft: sanitizeManagedDraft(JSON.parse(raw)) }
  } catch {
    unreadable = true
    payload = { migratedAt: input.nowIso || new Date().toISOString(), sourceKey: legacyKey, unreadable: true }
  }
  try {
    storage.setItem(reviewKey, JSON.stringify(payload))
  } catch (error) {
    return { migrated: false, reviewKey: null, unreadable, error: error instanceof Error ? error.message : 'Review copy could not be saved' }
  }
  try {
    storage.removeItem(legacyKey)
  } catch {
    // Review copy is safe; a stuck legacy key is re-migrated (idempotently) next visit.
  }
  return { migrated: true, reviewKey, unreadable, error: '' }
}

// ── PaymentGatewayConfig decoding (CC22) ────────────────────────────────────
// Provider configuration and the payment dashboard are decoded separately:
// a failed dashboard must never hide known provider settings, and vice
// versa (CC22-B). Rows are redacted of secret-like fields before they enter
// renderer state; unchanged rows keep their identity.

/** @param {unknown} value @returns {string} */
function errorTextOf(value) {
  if (typeof value === 'string' && value.trim()) return value
  if (value && typeof value === 'object' && typeof Reflect.get(value, 'message') === 'string') {
    return Reflect.get(value, 'message')
  }
  return ''
}

/**
 * Strip secret-like fields from one provider row. Returns the same object
 * when nothing was stripped.
 * @param {unknown} row
 * @returns {unknown}
 */
export function redactProviderConfigRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row
  let changed = false
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of Object.keys(row)) {
    if (isSecretLikeKey(key)) { changed = true; continue }
    out[key] = Reflect.get(row, key)
  }
  return changed ? out : row
}

/**
 * @typedef {{ok: boolean, configs: unknown[], empty: boolean, error: string}} DecodedProviderConfig
 * @typedef {{ok: boolean, dashboard: {recent_transactions: unknown[], pending_transactions: unknown[], failed_transactions: unknown[]}, error: string}} DecodedPaymentDashboard
 * @typedef {{verified: boolean, provider: string|null, reason: string|null}} DecodedVerification
 */

export function emptyPaymentDashboard() {
  return { recent_transactions: [], pending_transactions: [], failed_transactions: [] }
}

/**
 * Decode the getProviderConfig result independently of the dashboard.
 * Accepts a bare array or the {data,error} wrapper the main handler returns.
 * @param {unknown} result
 * @param {string} [rejectionMessage]
 * @returns {DecodedProviderConfig}
 */
export function decodeProviderConfigResult(result, rejectionMessage = '') {
  const failure = (/** @type {string} */ error) => ({ ok: false, configs: [], empty: false, error })
  if (result === undefined) return failure(rejectionMessage || 'Provider configuration request failed')
  if (result === null) return failure('Provider configuration request returned no data')
  if (typeof result !== 'object') return failure('Provider configuration returned an unexpected response')
  const explicitError = errorTextOf(Reflect.get(result, 'error'))
  if (explicitError) return failure(explicitError)
  if (Reflect.get(result, 'success') === false) return failure(errorTextOf(Reflect.get(result, 'error')) || 'Provider configuration request failed')
  if (Reflect.get(result, 'ok') === false) return failure('Provider configuration request failed')
  const rows = Array.isArray(result) ? result : Reflect.get(result, 'data')
  if (!Array.isArray(rows)) return failure('Provider configuration did not return a provider list')
  let changed = false
  const configs = rows.map((row) => {
    const redacted = redactProviderConfigRow(row)
    if (redacted !== row) changed = true
    return redacted
  })
  return { ok: true, configs: changed ? configs : rows, empty: rows.length === 0, error: '' }
}

/**
 * Decode the getPaymentDashboard result independently of provider config.
 * A well-formed object passes through untouched (the view guards each
 * transaction list); rejections and explicit errors are failures, never a
 * silent empty success.
 * @param {unknown} result
 * @param {string} [rejectionMessage]
 * @returns {DecodedPaymentDashboard}
 */
export function decodePaymentDashboardResult(result, rejectionMessage = '') {
  const failure = (/** @type {string} */ error) => ({ ok: false, dashboard: emptyPaymentDashboard(), error })
  if (result === undefined) return failure(rejectionMessage || 'Payment dashboard request failed')
  if (result === null) return failure('Payment dashboard request returned no data')
  if (typeof result !== 'object' || Array.isArray(result)) return failure('Payment dashboard returned an unexpected response')
  const explicitError = errorTextOf(Reflect.get(result, 'error'))
  if (explicitError) return failure(explicitError)
  if (Reflect.get(result, 'success') === false) return failure('Payment dashboard request failed')
  if (Reflect.get(result, 'ok') === false) return failure('Payment dashboard request failed')
  return { ok: true, dashboard: /** @type {DecodedPaymentDashboard['dashboard']} */ (result), error: '' }
}

/**
 * Decode a webhook verification result to display-safe fields only. Raw
 * payloads, signatures and extra fields never reach form state or logs.
 * @param {unknown} result
 * @returns {DecodedVerification}
 */
export function decodeVerificationResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { verified: false, provider: null, reason: 'Verification returned an unexpected response.' }
  }
  const verified = Reflect.get(result, 'verified') === true
  const providerRaw = Reflect.get(result, 'provider')
  const reasonRaw = Reflect.get(result, 'reason')
  return {
    verified,
    provider: typeof providerRaw === 'string' && providerRaw.trim() ? providerRaw.slice(0, 80) : null,
    reason: typeof reasonRaw === 'string' && reasonRaw.trim() ? reasonRaw.slice(0, 200) : (verified ? null : 'Verification failed.')
  }
}
