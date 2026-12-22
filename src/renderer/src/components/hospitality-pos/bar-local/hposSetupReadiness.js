// @ts-check

const BLOCKER_GUIDANCE = Object.freeze({
  authority_not_commissioned: { label: 'Local Bar setup is not commissioned.', route: '/hpos/setup' },
  no_active_staff: { label: 'Add or activate at least one local staff account.', route: '/staff' },
  empty_catalogue: { label: 'Add at least one active product to the local catalogue.', route: '/hpos/menu' },
  authority_read_only: { label: 'The local database is read-only. Stop trading and ask the owner to review service health.', route: '/hpos/system-health' },
  durable_storage_settings_required: { label: 'Required database durability settings are unavailable. Local writes remain blocked; ask the owner to review service health.', route: '/hpos/system-health' },
  authority_fenced: { label: 'This local authority is fenced. Do not trade until the owner resolves the authority state.', route: '/hpos/system-health' },
  local_database_unavailable: { label: 'The local database is unavailable. Local trading cannot be verified.', route: '/hpos/system-health' },
})

/** @typedef {{ready:boolean, blockers:string[], authority_epoch:number, authority_id:string, business_id:string, outlet_id:string, schema_version:string, commit_sequence:number, cloud_export:'integration_disabled', fenced?:boolean, checked_at?:string}} BarLocalReadiness */

/**
 * NEXT-04 Ready-to-trade rows: one row per trading gate with state,
 * reason, evidence time, capability, required-for-operation flag and the
 * next local action. Unknown/failed reads stay visibly unverified —
 * never rendered as passing. Pure: same inputs, same rows.
 * @param {{readiness: BarLocalReadiness|null, loadError?: string|null, canTrade?: boolean, sellableProductCount?: number|null, checkedAt?: string|null}} input
 * @returns {Array<{key:string,label:string,state:'pass'|'blocked'|'unknown',reason:string,evidenceAt:string|null,capability:string|null,requiredForOperation:boolean,nextAction:{label:string,route:string}|null}>}
 */
export function buildReadyToTradeRows({ readiness, loadError = null, canTrade = null, sellableProductCount = null, checkedAt = null } = {}) {
  const evidenceAt = checkedAt || (typeof readiness?.checked_at === 'string' ? readiness.checked_at : null)
  const blocked = new Set(Array.isArray(readiness?.blockers) ? readiness.blockers : [])
  const row = (/** @type {{key:string,label:string,capability?:string|null,route:string,actionLabel:string}} */ spec) => {
    if (!readiness && loadError) {
      return { key: spec.key, label: spec.label, state: /** @type {'unknown'} */ ('unknown'), reason: 'Local readiness could not be verified. Refresh before trading.', evidenceAt: null, capability: spec.capability || null, requiredForOperation: true, nextAction: { label: 'Refresh readiness', route: '/hpos/system-health' } }
    }
    if (blocked.has(spec.key)) {
      const guidance = BLOCKER_GUIDANCE[spec.key]
      return { key: spec.key, label: spec.label, state: /** @type {'blocked'} */ ('blocked'), reason: guidance?.label || `The local service reported: ${spec.key.replaceAll('_', ' ')}.`, evidenceAt, capability: spec.capability || null, requiredForOperation: true, nextAction: { label: spec.actionLabel, route: guidance?.route || spec.route } }
    }
    return { key: spec.key, label: spec.label, state: /** @type {'pass'} */ ('pass'), reason: 'Confirmed by the local Bar service.', evidenceAt, capability: spec.capability || null, requiredForOperation: true, nextAction: null }
  }
  const serviceRow = row({ key: 'local_database_unavailable', label: 'Local database reachable', route: '/hpos/system-health', actionLabel: 'Review service health' })
  if (!readiness && !loadError) { serviceRow.state = 'unknown'; serviceRow.reason = 'Waiting for the local readiness check.'; serviceRow.evidenceAt = null; serviceRow.nextAction = null }
  if (readiness?.fenced === true && !blocked.has('authority_fenced')) blocked.add('authority_fenced')
  const rows = [
    serviceRow,
    row({ key: 'authority_not_commissioned', label: 'Bar commissioned', route: '/hpos/setup', actionLabel: 'Open Bar setup' }),
    row({ key: 'authority_read_only', label: 'Database writable', capability: 'settings.manage', route: '/hpos/system-health', actionLabel: 'Review service health' }),
    row({ key: 'durable_storage_settings_required', label: 'Durable storage settings', route: '/hpos/system-health', actionLabel: 'Review service health' }),
    row({ key: 'authority_fenced', label: 'Authority not fenced', route: '/hpos/system-health', actionLabel: 'Review authority state' }),
    row({ key: 'accounting_chart_incomplete', label: 'Accounting chart complete', capability: 'accounting.manage', route: '/restaurant-accounting/chart', actionLabel: 'Open chart of accounts' })
  ]
  if (canTrade === null) {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'unknown', reason: 'Operator permission has not been verified on this screen yet.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: null })
  } else if (canTrade === false) {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'blocked', reason: 'This operator cannot trade from the Till. Ask a manager for Till access.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: { label: 'Open My Shift', route: '/hpos/my-shift' } })
  } else {
    rows.push({ key: 'trading_permission', label: 'Trading permission for this operator', state: 'pass', reason: 'This operator may trade.', evidenceAt, capability: 'pos.manage', requiredForOperation: true, nextAction: null })
  }
  if (sellableProductCount === null) {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'unknown', reason: 'Catalogue readiness has not been verified on this screen yet.', evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: null })
  } else if (sellableProductCount < 1) {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'blocked', reason: 'No active sellable product is available yet.', evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: { label: 'Add your first product', route: '/hpos/menu' } })
  } else {
    rows.push({ key: 'sellable_product', label: 'At least one sellable product', state: 'pass', reason: `${sellableProductCount} sellable product${sellableProductCount === 1 ? '' : 's'} available.`, evidenceAt, capability: 'pos.menu_manage', requiredForOperation: true, nextAction: null })
  }
  return rows
}

/**
 * Validate the renderer bridge response and derive only actionable labels.
 * The service remains authoritative; unknown blockers are surfaced verbatim
 * as a human-readable key and never treated as a successful readiness result.
 * @param {unknown} value
 * @returns {{readiness:BarLocalReadiness, blockers:{code:string,label:string,route:string}[]}}
 */
export function parseBarLocalSetupReadiness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The local Bar service returned an invalid readiness response.')
  const row = /** @type {Record<string, unknown>} */ (value)
  const blockers = row.blockers
  if (typeof row.ready !== 'boolean' || !Array.isArray(blockers) || blockers.some((blocker) => typeof blocker !== 'string' || blocker.length === 0)) {
    throw new Error('The local Bar service returned incomplete readiness evidence.')
  }
  if (row.checked_at !== undefined && row.checked_at !== null && (typeof row.checked_at !== 'string' || !Number.isFinite(Date.parse(row.checked_at)))) {
    throw new Error('The local Bar service returned incomplete readiness evidence.')
  }
  if (row.ready !== (blockers.length === 0) || row.cloud_export !== 'integration_disabled'
      || !Number.isSafeInteger(row.authority_epoch) || !Number.isSafeInteger(row.commit_sequence)
      || typeof row.authority_id !== 'string' || typeof row.business_id !== 'string' || typeof row.outlet_id !== 'string'
      || typeof row.schema_version !== 'string') {
    throw new Error('The local Bar service returned inconsistent or incomplete readiness evidence.')
  }
  const readiness = /** @type {BarLocalReadiness} */ ({ ...row, blockers })
  return {
    readiness,
    blockers: blockers.map((code) => ({
      code,
      label: BLOCKER_GUIDANCE[code]?.label || `The local service reported: ${code.replaceAll('_', ' ')}.`,
      route: BLOCKER_GUIDANCE[code]?.route || '/hpos/system-health',
    })),
  }
}
