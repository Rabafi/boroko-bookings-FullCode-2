// @ts-check
/**
 * Command Central route reducer (CC03). One navigation model for the
 * master shell: canonical areas, legacy section aliases, a bounded back
 * stack, and record routes that never carry sensitive data in URLs.
 * Pure — the shell owns rendering; this owns transitions only.
 */

/** Canonical areas (the eleven entries in the UX table). */
export const CC_AREAS = Object.freeze([
  'dashboard', 'companies', 'licensing', 'finance', 'client-desk',
  'communications', 'activity', 'platform', 'recovery', 'implementation', 'tools'
])

/** Legacy section strings accepted from __adminNavigate / sidebar / shortcuts. */
export const CC_SECTION_ALIASES = Object.freeze({
  dashboard: { area: 'dashboard', view: 'overview' },
  cockpit: { area: 'dashboard', view: 'executive' },
  companies: { area: 'companies', view: 'list' },
  licensing: { area: 'licensing', view: 'workbench' },
  'subscription-requests': { area: 'licensing', view: 'requests' },
  finance: { area: 'finance', view: 'office' },
  bookkeeping: { area: 'finance', view: 'office' },
  accounting: { area: 'finance', view: 'office' },
  tickets: { area: 'client-desk', view: 'support' },
  leads: { area: 'client-desk', view: 'leads' },
  'client-desk': { area: 'client-desk', view: 'support' },
  notifications: { area: 'communications', view: 'notifications' },
  broadcasts: { area: 'communications', view: 'broadcasts' },
  'email-alerts': { area: 'communications', view: 'email' },
  communications: { area: 'communications', view: 'notifications' },
  activity: { area: 'activity', view: 'list' },
  health: { area: 'platform', view: 'health' },
  surfaces: { area: 'platform', view: 'surfaces' },
  fleet: { area: 'platform', view: 'fleet' },
  releases: { area: 'platform', view: 'releases' },
  platform: { area: 'platform', view: 'health' },
  recovery: { area: 'recovery', view: 'workspace' },
  implementation: { area: 'implementation', view: 'list' },
  search: { area: 'tools', view: 'search' },
  bulk: { area: 'tools', view: 'bulk' },
  'test-reset': { area: 'tools', view: 'test-reset' },
  tools: { area: 'tools', view: 'search' },
})

const MAX_STACK = 50

/** @param {CcRoute} a @param {CcRoute} b */
function sameRoute(a, b) {
  return a.area === b.area && a.view === b.view && a.recordType === b.recordType
    && a.recordId === b.recordId && a.companyId === b.companyId
}

/** Avoid duplicate selections and a Back loop when returning to the previous route.
 * @param {CcRouteState} state @param {CcRoute} next */
function visitRoute(state, next) {
  if (sameRoute(state.route, next)) return state
  const previous = state.stack[state.stack.length - 1]
  if (previous && sameRoute(previous, next)) return { route: previous, stack: state.stack.slice(0, -1) }
  return { route: next, stack: [...state.stack, state.route].slice(-MAX_STACK) }
}

/**
 * @typedef {{area: string, view: string, recordType: string|null, recordId: string|null, companyId: string|null}} CcRoute
 * @typedef {{route: CcRoute, stack: CcRoute[]}} CcRouteState
 */

/** @param {string} [section] */
export function createInitialRouteState(section = 'dashboard') {
  const resolved = resolveSection(section)
  return { route: resolved, stack: [] }
}

/** @param {string} section */
export function resolveSection(section) {
  const key = String(section || '').trim().toLowerCase()
  const alias = CC_SECTION_ALIASES[key]
  if (alias) return { area: alias.area, view: alias.view, recordType: null, recordId: null, companyId: null }
  return { area: 'dashboard', view: 'overview', recordType: null, recordId: null, companyId: null }
}

/** Legacy section string for the existing render branches. */
/** @param {CcRoute} route */
export function legacySectionForRoute(route) {
  if (route.recordType === 'company') return route.area === 'companies' ? 'companies' : route.area
  const byAreaView = {
    'dashboard:executive': 'cockpit',
    'licensing:requests': 'subscription-requests',
    'client-desk:leads': 'leads',
    'communications:broadcasts': 'broadcasts',
    'communications:email': 'email-alerts',
    'platform:surfaces': 'surfaces',
    'platform:fleet': 'fleet',
    'platform:releases': 'releases',
    'tools:bulk': 'bulk',
    'tools:test-reset': 'test-reset',
    'tools:search': 'search',
  }
  return byAreaView[`${route.area}:${route.view}`] || route.area
}

/**
 * @param {CcRouteState} state
 * @param {{type: string, section?: string, view?: string, recordType?: string, recordId?: string, companyId?: string|null, area?: string}} action
 * @returns {CcRouteState}
 */
export function reduceCcRoute(state, action) {
  if (!state || !action || typeof action.type !== 'string') return state
  if (action.type === 'RESET') return createInitialRouteState('dashboard')
  if (action.type === 'BACK') {
    if (!state.stack.length) return state
    return { route: state.stack[state.stack.length - 1], stack: state.stack.slice(0, -1) }
  }
  if (action.type === 'NAVIGATE') {
    const key = String(action.section || '').trim().toLowerCase()
    if (!CC_SECTION_ALIASES[key]) return state
    const next = resolveSection(key)
    if (action.view && typeof action.view === 'string' && action.view.trim()) next.view = action.view.trim()
    return visitRoute(state, next)
  }
  if (action.type === 'CHANGE_VIEW') {
    const view = String(action.view || '').trim()
    if (!view || state.route.view === view || state.route.recordType) return state
    return { route: { ...state.route, view }, stack: state.stack }
  }
  if (action.type === 'OPEN_RECORD') {
    const recordId = String(action.recordId || '').trim()
    const recordType = String(action.recordType || '').trim()
    if (!recordId || !recordType) return state
    // Optional validated area/view lets search open e.g. a ticket on the
    // Support surface while pushing the current record (CC05). Callers that
    // omit them keep the previous behaviour: stay on the current area/view.
    const area = action.area && CC_AREAS.includes(action.area) ? action.area : state.route.area
    const view = action.view && typeof action.view === 'string' && action.view.trim() ? action.view.trim() : state.route.view
    const next = {
      area, view,
      recordType, recordId,
      // An unrelated search result with no structured company identity must
      // never inherit the previously viewed customer.
      companyId: recordType === 'company' ? recordId : (action.companyId ? String(action.companyId) : null)
    }
    return visitRoute(state, next)
  }
  return state
}
