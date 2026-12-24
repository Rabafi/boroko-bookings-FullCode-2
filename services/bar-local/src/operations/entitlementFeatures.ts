/**
 * Add-on features this authority understands. Unknown names are refused
 * rather than stored, so a malformed grant cannot invent a capability gate.
 *
 * Kept in a pure module with no database imports: the desktop Main process
 * binds this exact list into the licence-delivery digest, and importing it
 * through entitlementGrants.ts would drag the service `pg` pool (`db.ts`)
 * into the Electron bundle.
 */
export const ENTITLEMENT_FEATURES = Object.freeze([
  'bar_stock_purchasing_pro',
  'bar_accounting_workforce',
  'bar_growth_multi_outlet'
] as const)
