// @ts-check
/**
 * Command Central destination map (CC03 alignment, visual spec).
 * Six everyday destinations plus an Advanced footer group. This is a
 * navigation/render mapping only: legacy sections still resolve at the
 * routeReducer boundary, and hub components are unchanged.
 */

export const CC_EVERYDAY_DESTINATIONS = Object.freeze([
  { id: 'today', label: 'Today', section: 'dashboard', tip: 'Ranked work first, then Summary' },
  { id: 'customers', label: 'Customers', section: 'companies', tip: 'Customer directory and records' },
  { id: 'support', label: 'Support', section: 'tickets', tip: 'Support queue and cases' },
  { id: 'access-billing', label: 'Access & billing', section: 'licensing', tip: 'Licences, subscriptions, finance and reporting' },
  { id: 'devices', label: 'Devices', section: 'fleet', tip: 'Fleet, device health and surfaces' },
  { id: 'history', label: 'History', section: 'activity', tip: 'Audit and activity history' }
])

/** Secondary entries shown indented under their everyday destination. */
export const CC_SECONDARY_DESTINATIONS = Object.freeze({
  customers: Object.freeze([
    { id: 'prospects', label: 'Prospects', section: 'leads', tip: 'Marketing leads pipeline' },
    { id: 'managed-setup', label: 'Managed setup', section: 'implementation', tip: 'Website and payment setup readiness' }
  ]),
  'access-billing': Object.freeze([
    { id: 'subscription-requests', label: 'Subscription requests', section: 'subscription-requests', tip: 'Pending subscription requests' },
    { id: 'finance', label: 'Finance Office', section: 'finance', tip: 'Invoices, expenses and bookkeeping' }
  ])
})

/** Advanced administration, kept in the sidebar footer. */
export const CC_ADVANCED_DESTINATIONS = Object.freeze([
  { id: 'communications', label: 'Communications', section: 'communications', tip: 'Broadcasts and email delivery settings' },
  { id: 'releases-notices', label: 'Releases & notices', section: 'releases', tip: 'Releases and update notices' },
  { id: 'starter-recovery', label: 'Starter recovery', section: 'recovery', tip: 'Guided starter recovery workspace' },
  { id: 'admin-tools', label: 'Admin Tools', section: 'tools', tip: 'Search and bulk actions' },
  // CC24: test reset is isolated from ordinary search/bulk support work.
  { id: 'test-reset', label: 'Test Reset', section: 'test-reset', tip: 'Disposable test-data reset (off by default)' }
])

/** Legacy section/alias -> destination item. Old aliases are preserved here. */
const SECTION_DESTINATION = Object.freeze({
  dashboard: { destinationId: 'today', itemId: 'today', location: 'everyday' },
  cockpit: { destinationId: 'today', itemId: 'today', location: 'everyday' },
  companies: { destinationId: 'customers', itemId: 'customers', location: 'everyday' },
  leads: { destinationId: 'customers', itemId: 'prospects', location: 'secondary' },
  implementation: { destinationId: 'customers', itemId: 'managed-setup', location: 'secondary' },
  'client-desk': { destinationId: 'support', itemId: 'support', location: 'everyday' },
  tickets: { destinationId: 'support', itemId: 'support', location: 'everyday' },
  licensing: { destinationId: 'access-billing', itemId: 'access-billing', location: 'everyday' },
  'subscription-requests': { destinationId: 'access-billing', itemId: 'subscription-requests', location: 'secondary' },
  finance: { destinationId: 'access-billing', itemId: 'finance', location: 'secondary' },
  bookkeeping: { destinationId: 'access-billing', itemId: 'finance', location: 'secondary' },
  accounting: { destinationId: 'access-billing', itemId: 'finance', location: 'secondary' },
  platform: { destinationId: 'devices', itemId: 'devices', location: 'everyday' },
  health: { destinationId: 'devices', itemId: 'devices', location: 'everyday' },
  surfaces: { destinationId: 'devices', itemId: 'devices', location: 'everyday' },
  fleet: { destinationId: 'devices', itemId: 'devices', location: 'everyday' },
  activity: { destinationId: 'history', itemId: 'history', location: 'everyday' },
  communications: { destinationId: 'communications', itemId: 'communications', location: 'advanced' },
  notifications: { destinationId: 'communications', itemId: 'communications', location: 'advanced' },
  broadcasts: { destinationId: 'communications', itemId: 'communications', location: 'advanced' },
  'email-alerts': { destinationId: 'communications', itemId: 'communications', location: 'advanced' },
  releases: { destinationId: 'releases-notices', itemId: 'releases-notices', location: 'advanced' },
  recovery: { destinationId: 'starter-recovery', itemId: 'starter-recovery', location: 'advanced' },
  search: { destinationId: 'admin-tools', itemId: 'admin-tools', location: 'advanced' },
  tools: { destinationId: 'admin-tools', itemId: 'admin-tools', location: 'advanced' },
  bulk: { destinationId: 'admin-tools', itemId: 'admin-tools', location: 'advanced' },
  'test-reset': { destinationId: 'test-reset', itemId: 'test-reset', location: 'advanced' }
})

/** @param {string} section legacy section string (already alias-resolved by the reducer when available) */
export function destinationForSection(section) {
  const key = String(section || '').trim().toLowerCase()
  return SECTION_DESTINATION[key] || SECTION_DESTINATION.dashboard
}

/** @param {string} destinationId @param {string} section */
export function isDestinationActive(destinationId, section) {
  return destinationForSection(section).destinationId === String(destinationId || '')
}

/** Primary legacy section for a destination id (everyday or advanced). @param {string} destinationId */
export function primarySectionForDestination(destinationId) {
  const id = String(destinationId || '')
  const found = [...CC_EVERYDAY_DESTINATIONS, ...CC_ADVANCED_DESTINATIONS].find((d) => d.id === id)
  return found ? found.section : 'dashboard'
}
