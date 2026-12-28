const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COMMAND = 'briefing.publish'

// Accounting publication requires the current local schema, the effective
// owner add-on and explicit consent. A missing or stale readiness read hides it.
export function canOfferAccountingPublication(readiness, scope, access) {
  const version = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(readiness?.schema_version || '')
  return Boolean(version && Number(version[1]) >= 298 && UUID.test(scope?.business_id || '')
    && UUID.test(scope?.outlet_id || '') && UUID.test(scope?.authority_id || '')
    && Number.isSafeInteger(scope?.authority_epoch) && scope.authority_epoch > 0)
    && readiness.business_id === scope?.business_id && readiness.outlet_id === scope?.outlet_id
    && readiness.authority_id === scope?.authority_id && readiness.authority_epoch === scope?.authority_epoch
    && access?.entitlement?.enterprise_addons?.includes?.('bar_accounting_workforce') === true
    && access?.capabilities?.['accounting.read'] === true
    && access?.capabilities?.['settings.manage'] === true && access?.capabilities?.['pos.reports'] === true
}

// The runtime's status contains the authenticated staff object and the
// independently routed authority. Both must match the report's scope.
export function verifiedBriefingAuthority(status, scope) {
  const authority = status?.adapter?.authority
  const staff = status?.session?.staff
  if (!scope || !authority || !staff || status?.session_active === false
    || (staff.staff_id != null && staff.staff_id !== scope.actor_staff_id)
    || (staff.id != null && staff.id !== scope.actor_staff_id)
    || (staff.staff_id || staff.id) !== scope.actor_staff_id
    || authority.business_id !== scope.business_id || authority.active_outlet_id !== scope.outlet_id
    || !UUID.test(authority.authority_id || '') || !Number.isSafeInteger(authority.authority_epoch) || authority.authority_epoch < 1) return null
  return authority
}

// Persist the reviewed intent before sending. An uncertain result must retain
// the same operation ID and payload until the local authority resolves it.
export function createBriefingPublisher(bridge, scope, storage) {
  if (!bridge?.command || !bridge?.getOpenIntents || !bridge?.retryOperation || !storage
    || ![scope?.businessId, scope?.outletId, scope?.staffId, scope?.authorityId].every(v => UUID.test(v || ''))
    || !Number.isSafeInteger(scope?.epoch) || scope.epoch < 1) {
    throw new Error('A verified local Bar owner session is required.')
  }
  const key = `bar-local:published-briefing:${scope.authorityId}:${scope.epoch}:${scope.businessId}:${scope.outletId}:${scope.staffId}`
  function pending() {
    const raw = storage.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw)
    if (!UUID.test(saved.operation_id || '') || saved.command !== COMMAND || saved.payload?.consent !== true
      || ![1, 2].includes(saved.payload?.calculation_version)
      || (saved.payload.calculation_version === 2 ? saved.payload.accounting_consent !== true : saved.payload.accounting_consent !== undefined)
      || !/^\d{4}-\d{2}-\d{2}$/.test(saved.payload?.business_date || '')
      || !Array.isArray(saved.payload?.comparison_dates)) throw new Error('Saved briefing recovery is unreadable. Contact support before continuing.')
    return saved
  }
  async function send(saved) {
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('The local operation journal is unavailable.')
    const same = open.find(item => item.operation_id === saved.operation_id)
    if (same && (same.command !== COMMAND || same.scope?.business_id !== scope.businessId
      || same.scope?.outlet_id !== scope.outletId || same.scope?.actor_staff_id !== scope.staffId
      || same.scope?.authority_id !== scope.authorityId || same.scope?.authority_epoch !== scope.epoch)) {
      throw new Error('The saved operation belongs to a different session. Contact support.')
    }
    if (!same && open.length) throw new Error('Resolve the other local operation before publishing.')
    const result = same ? await bridge.retryOperation(saved.operation_id) : await bridge.command(saved)
    if (!['committed_local', 'refused'].includes(result?.outcome)) throw new Error('The result is uncertain. Retry the saved publication.')
    storage.removeItem(key)
    if (result.outcome === 'refused') throw new Error(result.error?.message || 'The local authority refused publication.')
    return result
  }
  return {
    pending,
    async publish(businessDate, comparisonDates, options = {}) {
      if (pending()) throw new Error('Resolve the saved publication before starting another.')
      const accounting = options.accountingConsent === true
      const saved = { command: COMMAND, operation_id: globalThis.crypto.randomUUID(), payload: {
        business_date: businessDate, comparison_dates: comparisonDates, consent: true, calculation_version: accounting ? 2 : 1,
        ...(accounting ? { accounting_consent: true } : {})
      } }
      storage.setItem(key, JSON.stringify(saved))
      return send(saved)
    },
    async retry() {
      const saved = pending()
      if (!saved) throw new Error('No saved publication exists.')
      return send(saved)
    }
  }
}
/** Explain the saved payload on retry, even if the current consent control changed. */
export function briefingPublicationConfirmation(pending, day, comparisonCount, includeAccounting) {
  if (pending) {
    const accounting = pending.payload?.calculation_version === 2 && pending.payload?.accounting_consent === true
    return `Retry the saved publication for ${day}? ${accounting ? 'The saved publication includes verified expense and profit figures where available.' : 'The saved publication excludes expenses and profit.'} The original operation will be reused.`
  }
  return `Publish the verified summary for ${day} through Cloud Sync? It includes sales, returns, tax, tips and ${comparisonCount} comparison dates. ${includeAccounting ? 'Verified expense and profit figures may also be included.' : 'Expenses and profit are excluded.'} Cloud Sync must already be enabled.`
}
