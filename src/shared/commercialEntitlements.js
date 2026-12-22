// @ts-check
import { ENTERPRISE_ADDON_CATALOG } from './enterpriseAddons.js'

/** @typedef {'lodge-camp' | 'hotel' | 'hospitality-pos'} CommercialProductId */
/** @typedef {'Starter' | 'Standard' | 'Pro' | 'Enterprise'} InternalPlan */
/** @typedef {'annual_license' | 'initial_purchase' | 'one_time_addon' | 'annual_addon'} CommercialBillingBasis */
/** @typedef {{productId: CommercialProductId, commercialPackageKey: string, displayName: string, name: string, internalPlan: InternalPlan, billingBasis: CommercialBillingBasis, priceBwp: number, includedFeatures: readonly string[], excludedFeatures: readonly string[], upgradeTarget: string | null, eligibleOperatingProfiles: readonly string[] | null, salesCopy: string, hasUsageLimits: boolean, compatibilityPlan: InternalPlan}} CommercialOffer */
/** @typedef {{productId: 'hospitality-pos', addonKey: string, displayName: string, description: string, billingBasis: CommercialBillingBasis, oneTimePriceBwp: number, annualPriceBwp: number, priceCatalogVersion?: string, priceCurrency?: string, priceEffectiveFrom?: string, eligiblePropertyTypes: readonly string[], eligibleOperatingProfiles: readonly string[], eligiblePackageKeys: readonly string[], requiredAddonKeys?: readonly string[], includedFeatures: readonly string[]}} BarPosAddon */
/** @typedef {{productId: 'hotel', addonKey: string, displayName: string, description: string, billingBasis: CommercialBillingBasis, oneTimePriceBwp: number, annualPriceBwp: number | null, eligiblePropertyTypes: readonly string[], eligiblePackageKeys?: readonly string[], includedFeatures: readonly string[], sourceAddon: (typeof ENTERPRISE_ADDON_CATALOG)[number]}} HotelAddon */

export const COMMERCIAL_PRODUCT_IDS = Object.freeze({
  LODGE_CAMP: 'lodge-camp',
  HOTEL: 'hotel',
  HOSPITALITY_POS: 'hospitality-pos'
})

export const COMMERCIAL_BILLING_BASIS = Object.freeze({
  ANNUAL_LICENSE: 'annual_license',
  INITIAL_PURCHASE: 'initial_purchase',
  ONE_TIME_ADDON: 'one_time_addon',
  ANNUAL_ADDON: 'annual_addon'
})

const LODGE_FEATURES = Object.freeze([
  'bookings', 'rooms', 'guests', 'quotations', 'invoices', 'housekeeping', 'maintenance'
])

// Starter exposes a deliberately narrow, read-only operational summary. The
// full `reports` entitlement remains a Standard boundary.
const STARTER_FEATURES = Object.freeze([
  ...LODGE_FEATURES, 'basic_reports', 'starter_backup', 'starter_backup_automation', 'staff_basic', 'prepayments_basic'
])

const STANDARD_FEATURES = Object.freeze([
  ...STARTER_FEATURES, 'reports', 'expenses', 'staff', 'audit', 'conference', 'dayuse', 'import', 'prepayments_management'
])

const PRO_FEATURES = Object.freeze([
  ...STANDARD_FEATURES, 'pwa', 'online_booking', 'pos', 'inventory', 'supplies', 'room_supplies', 'prepayments_advanced'
])

/**
 * Hotel Core must run a normal hotel day without optional add-ons.
 * Premium depth (yield, OTA, guest portal/messaging, multi-property, group ops,
 * advanced analytics) stays outside this list and is granted only via add-ons.
 */
const HOTEL_CORE_FEATURES = Object.freeze([
  ...PRO_FEATURES,
  // Property & inventory
  'hotel_mode', 'room_types', 'physical_inventory', 'floors_sections', 'room_attributes',
  // Front desk day
  'front_desk_dashboard', 'room_moves', 'checkin_workflow', 'early_late_checkout', 'cancellation_policies',
  // Housekeeping & maintenance (basic readiness — not mobile analytics packs)
  'advanced_housekeeping', 'housekeeping_command_center', 'maintenance_enterprise',
  // Financial close
  'folios', 'rate_plans', 'corporate_accounts', 'night_audit_enterprise', 'documents',
  // Team & KPIs
  'hotel_roles', 'hotel_kpis', 'subscription_builder'
])

const BAR_POS_FEATURES = Object.freeze([
  'pos', 'bar_counter_sales', 'bar_product_list', 'modifiers', 'tabs', 'receipts', 'bar_pack_stock', 'inventory',
  'bar_stock_basic', 'low_stock_alerts', 'cash_drawer', 'cash_up', 'staff', 'staff_basic',
  'bar_staff_basic', 'staff_shifts', 'reports', 'bar_reports_basic', 'audit',
  'pwa', 'customer_display', 'bar_board', 'checklists', 'alerts', 'incident_log'
])

/** @type {readonly BarPosAddon[]} */
export const BAR_POS_ADDON_CATALOG = Object.freeze([
  Object.freeze({
    productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
    addonKey: 'bar_stock_purchasing_pro',
    displayName: 'Stock & Purchasing Pro',
    description: 'Supplier purchasing, reorder suggestions, lots and expiry, recipes, wastage, valuation and advanced stock margin control.',
    billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_ADDON,
    oneTimePriceBwp: 0,
    // Fallback display price only — the hosted catalogue version is the
    // pricing authority (F40; see 20261021090000_bar_addon_dependencies_and_prices.sql).
    annualPriceBwp: 2500,
    priceCatalogVersion: '2026-07-commercial-1',
    priceCurrency: 'BWP',
    priceEffectiveFrom: '2026-10-21',
    eligiblePropertyTypes: Object.freeze(['restaurant', 'bar']),
    eligibleOperatingProfiles: Object.freeze(['bar_only']),
    eligiblePackageKeys: Object.freeze(['bar_pos']),
    includedFeatures: Object.freeze([
      'inventory_advanced', 'stock_control', 'suppliers', 'purchasing', 'purchase_suggestions',
      'lots_expiry', 'recipes', 'prep', 'variance', 'wastage', 'stock_valuation',
      'advanced_margin'
    ]),
    requiredAddonKeys: Object.freeze([])
  }),
  Object.freeze({
    productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
    addonKey: 'bar_accounting_workforce',
    displayName: 'Accounting & Workforce',
    description: 'Accounting, supplier finance, bank and tax work, budgets, statements, rosters, workforce analytics, payroll and controlled tip payouts.',
    billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_ADDON,
    oneTimePriceBwp: 0,
    annualPriceBwp: 3500,
    priceCatalogVersion: '2026-07-commercial-1',
    priceCurrency: 'BWP',
    priceEffectiveFrom: '2026-10-21',
    eligiblePropertyTypes: Object.freeze(['restaurant', 'bar']),
    eligibleOperatingProfiles: Object.freeze(['bar_only']),
    eligiblePackageKeys: Object.freeze(['bar_pos']),
    // Accounting requires Stock & Purchasing Pro, as in the hosted catalogue.
    includedFeatures: Object.freeze([
      'restaurant_accounting', 'workforce_management', 'workforce_scheduling',
      'staff_performance', 'performance', 'payroll', 'tips_payouts', 'expenses'
    ]),
    requiredAddonKeys: Object.freeze(['bar_stock_purchasing_pro'])
  }),
  Object.freeze({
    productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
    addonKey: 'bar_growth_multi_outlet',
    displayName: 'Growth & Multi-Outlet',
    description: 'Customer accounts, loyalty, promotions, vouchers, multi-outlet control, central catalogues, owner oversight and advanced trends.',
    billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_ADDON,
    oneTimePriceBwp: 0,
    annualPriceBwp: 2000,
    priceCatalogVersion: '2026-07-commercial-1',
    priceCurrency: 'BWP',
    priceEffectiveFrom: '2026-10-21',
    eligiblePropertyTypes: Object.freeze(['restaurant', 'bar']),
    eligibleOperatingProfiles: Object.freeze(['bar_only']),
    eligiblePackageKeys: Object.freeze(['bar_pos']),
    includedFeatures: Object.freeze([
      'bar_crm', 'customer_accounts', 'loyalty', 'promotions', 'vouchers',
      'multi_outlet_controls', 'multi_outlet_pos', 'central_menu_publishing',
      'stock_transfers', 'owner_mobile_view', 'advanced_reports'
    ]),
    requiredAddonKeys: Object.freeze([])
  })
])

/**
 * Derive the two add-on lists the local shell publishes (F13/F14):
 * - ownedAddons: every bundle this Bar owns (trial includes all; a signed
 *   grant contributes its installed bundles, including ones whose
 *   prerequisites are missing — Settings must still show the switch with
 *   the reason, never silently drop it).
 * - enterpriseAddons: owned AND switched on on this till AND with every
 *   required prerequisite likewise granted (unknown dependency keys fail
 *   closed).
 * Ownership comes from the verified grant/trial projection only; the
 * per-till preference can only hide screens, never grant access.
 * @param {readonly {addonKey:string, includedFeatures?:readonly string[], requiredAddonKeys?:readonly string[]}[]} catalog
 * @param {{trialActive:boolean, enabledKeys:ReadonlySet<string>, preferenceEnabled:(key:string)=>boolean}} options
 * @returns {{ownedAddons:string[], enterpriseAddons:string[]}}
 */
export function deriveLocalAddonLists(catalog, { trialActive, enabledKeys, preferenceEnabled }) {
  const owned = (addon) => {
    const included = Array.isArray(addon.includedFeatures) ? addon.includedFeatures : []
    return trialActive === true || enabledKeys.has(addon.addonKey)
      || (included.length > 0 && included.every((feature) => enabledKeys.has(feature)))
  }
  const granted = (addon) => owned(addon) && preferenceEnabled(addon.addonKey) === true
  // Resolve the full dependency chain. Missing keys and cycles never enable
  // an add-on, even when every member is commercially owned.
  const available = (addon, visiting = new Set()) => {
    if (!granted(addon) || visiting.has(addon.addonKey)) return false
    const next = new Set(visiting).add(addon.addonKey)
    return (Array.isArray(addon.requiredAddonKeys) ? addon.requiredAddonKeys : []).every((key) => {
      const dependency = catalog.find((candidate) => candidate.addonKey === key)
      return dependency ? available(dependency, next) : false
    })
  }
  return {
    ownedAddons: catalog.filter(owned).map((addon) => addon.addonKey),
    enterpriseAddons: catalog.filter((addon) => available(addon)).map((addon) => addon.addonKey)
  }
}

const RESTAURANT_SERVICE_FEATURES = Object.freeze([
  'pos', 'menus', 'modifiers', 'tables', 'tabs', 'receipts', 'kitchen_tickets',
  'bar_tickets', 'stations', 'cash_drawer', 'cash_up', 'staff', 'staff_basic', 'reports'
])

const RESTAURANT_CONTROL_FEATURES = Object.freeze([
  ...RESTAURANT_SERVICE_FEATURES, 'inventory', 'stock_control', 'suppliers', 'purchasing', 'recipes',
  'prep', 'variance', 'performance', 'owner_digest', 'checklists', 'alerts', 'incident_log',
  'restaurant_accounting'
])

const RESTAURANT_GROWTH_FEATURES = Object.freeze([
  ...RESTAURANT_CONTROL_FEATURES, 'loyalty', 'customer_accounts', 'vouchers', 'delivery_tracking',
  'multi_outlet_controls', 'central_menu_publishing', 'stock_transfers', 'owner_mobile_view'
])

const EXCLUDED_LODGE_LIMITS = Object.freeze([
  'No LodgingOS booking, room, or user usage caps',
  'No LodgingOS upgrade ladder'
])

/**
 * @param {{productId: CommercialProductId, commercialPackageKey: string, displayName: string, legacyName?: string, internalPlan: InternalPlan, billingBasis: CommercialBillingBasis, priceBwp: number, includedFeatures?: readonly string[], excludedFeatures?: readonly string[], upgradeTarget?: string | null, eligibleOperatingProfiles?: readonly string[] | null, salesCopy: string, compatibility?: {hasUsageLimits?: boolean}}} options
 * @returns {CommercialOffer}
 */
function offer({
  productId,
  commercialPackageKey,
  displayName,
  legacyName = displayName,
  internalPlan,
  billingBasis,
  priceBwp,
  includedFeatures = [],
  excludedFeatures = [],
  upgradeTarget = null,
  eligibleOperatingProfiles = null,
  salesCopy,
  compatibility = {}
}) {
  return Object.freeze({
    productId,
    commercialPackageKey,
    displayName,
    // `name` is retained for existing renderer/catalog callers. New flows should
    // use displayName so Hotel Core is never confused with the Enterprise key.
    name: legacyName,
    internalPlan,
    billingBasis,
    priceBwp,
    includedFeatures: Object.freeze([...includedFeatures]),
    excludedFeatures: Object.freeze([...excludedFeatures]),
    upgradeTarget,
    eligibleOperatingProfiles: eligibleOperatingProfiles ? Object.freeze([...eligibleOperatingProfiles]) : null,
    salesCopy,
    hasUsageLimits: compatibility.hasUsageLimits !== false,
    compatibilityPlan: internalPlan
  })
}

/** @type {Readonly<Record<CommercialProductId, readonly CommercialOffer[]>>} */
export const COMMERCIAL_PACKAGE_CATALOG = Object.freeze({
  [COMMERCIAL_PRODUCT_IDS.LODGE_CAMP]: Object.freeze([
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.LODGE_CAMP,
      commercialPackageKey: 'starter',
      displayName: 'Starter',
      internalPlan: 'Starter',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 8999,
      includedFeatures: STARTER_FEATURES,
      excludedFeatures: ['reports', 'expenses', 'staff', 'audit', 'pos', 'inventory', 'online_booking'],
      upgradeTarget: 'standard',
      salesCopy: 'Daily lodge operations plus a view-only 1, 7, or 30-day operating summary.'
    }),
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.LODGE_CAMP,
      commercialPackageKey: 'standard',
      displayName: 'Standard',
      internalPlan: 'Standard',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 12999,
      includedFeatures: STANDARD_FEATURES,
      excludedFeatures: ['pos', 'inventory', 'online_booking', 'pwa'],
      upgradeTarget: 'pro',
      salesCopy: 'Owner control with reporting, expenses, staff accountability, audit, and broader operations.'
    }),
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.LODGE_CAMP,
      commercialPackageKey: 'pro',
      displayName: 'Pro',
      internalPlan: 'Pro',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 18999,
      includedFeatures: PRO_FEATURES,
      excludedFeatures: EXCLUDED_LODGE_LIMITS,
      upgradeTarget: null,
      salesCopy: 'Full LodgingOS commercial operations with mobile oversight, direct booking, POS, and stock control.'
    })
  ]),
  [COMMERCIAL_PRODUCT_IDS.HOTEL]: Object.freeze([
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.HOTEL,
      commercialPackageKey: 'hotel_core',
      displayName: 'Hotel Core',
      legacyName: 'Hotel',
      internalPlan: 'Enterprise',
      billingBasis: COMMERCIAL_BILLING_BASIS.INITIAL_PURCHASE,
      priceBwp: 37998,
      includedFeatures: HOTEL_CORE_FEATURES,
      excludedFeatures: EXCLUDED_LODGE_LIMITS,
      salesCopy: 'Hotel-native front desk, reservations, rooms, check-in/out, folios, basic rate plans, corporate settlement, housekeeping, night audit, operational documents, and core reports. Optional services (channels, guest portal, advanced revenue, multi-property) are quoted separately.',
      compatibility: { hasUsageLimits: false }
    })
  ]),
  [COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS]: Object.freeze([
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
      commercialPackageKey: 'bar_pos',
      displayName: 'Bar POS',
      internalPlan: 'Pro',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 4500,
      includedFeatures: BAR_POS_FEATURES,
      excludedFeatures: ['kitchen', 'tables', 'recipes', 'restaurant_production'],
      // No higher Bar package exists: growth is via Bar add-ons (Stock &
      // Purchasing Pro, Accounting & Workforce, Growth & Multi-Outlet). Pointing
      // at restaurant_service would nudge to a package the bar_only filter
      // hides and the quote RPC refuses.
      upgradeTarget: null,
      eligibleOperatingProfiles: ['bar_only'],
      salesCopy: 'Counter sales with modifiers, open tabs and receipts; drink products, pack stock, low-stock alerts, cash-up, staff shifts, reports, Manager mobile oversight, customer display, and bar board.',
      compatibility: { hasUsageLimits: false }
    }),
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
      commercialPackageKey: 'restaurant_service',
      displayName: 'Restaurant Service',
      internalPlan: 'Pro',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 13999,
      includedFeatures: RESTAURANT_SERVICE_FEATURES,
      excludedFeatures: ['stock_control', 'recipes', 'prep', 'variance', 'loyalty', 'multi_outlet_controls'],
      upgradeTarget: 'restaurant_control',
      eligibleOperatingProfiles: ['restaurant_bar'],
      salesCopy: 'POS service with menus, modifiers, tables, tabs, receipts, kitchen and bar tickets, stations, cash-up, and basic staff controls.',
      compatibility: { hasUsageLimits: false }
    }),
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
      commercialPackageKey: 'restaurant_control',
      displayName: 'Restaurant Control',
      internalPlan: 'Pro',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 20999,
      includedFeatures: RESTAURANT_CONTROL_FEATURES,
      excludedFeatures: ['loyalty', 'customer_accounts', 'vouchers', 'delivery_tracking', 'multi_outlet_controls'],
      upgradeTarget: 'restaurant_growth',
      eligibleOperatingProfiles: ['restaurant_bar'],
      salesCopy: 'Restaurant Service plus stock, suppliers, purchasing, recipes, prep, variance, performance, owner digest, checklists, and alerts.',
      compatibility: { hasUsageLimits: false }
    }),
    offer({
      productId: COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS,
      commercialPackageKey: 'restaurant_growth',
      displayName: 'Restaurant Growth',
      internalPlan: 'Pro',
      billingBasis: COMMERCIAL_BILLING_BASIS.ANNUAL_LICENSE,
      priceBwp: 25999,
      includedFeatures: RESTAURANT_GROWTH_FEATURES,
      excludedFeatures: [],
      upgradeTarget: null,
      eligibleOperatingProfiles: ['restaurant_bar'],
      salesCopy: 'Restaurant Control plus loyalty, customer accounts, vouchers, delivery, multi-outlet, central menus, transfers, and owner mobile view.',
      compatibility: { hasUsageLimits: false }
    })
  ])
})

/** @type {readonly HotelAddon[]} */
export const HOTEL_ADDON_CATALOG = Object.freeze(
  ENTERPRISE_ADDON_CATALOG
    .filter((addon) => addon.advertise === true)
    .filter((addon) => Array.isArray(addon.eligiblePropertyTypes) && addon.eligiblePropertyTypes.some((type) => ['hotel', 'resort'].includes(type)))
    .map((addon) => Object.freeze({
      productId: COMMERCIAL_PRODUCT_IDS.HOTEL,
      addonKey: addon.key,
      displayName: addon.label,
      description: addon.description,
      billingBasis: addon.price?.annual ? COMMERCIAL_BILLING_BASIS.ANNUAL_ADDON : COMMERCIAL_BILLING_BASIS.ONE_TIME_ADDON,
      oneTimePriceBwp: Number(addon.price?.setup || 0),
      annualPriceBwp: addon.price?.annual == null ? null : Number(addon.price.annual),
      eligiblePropertyTypes: Object.freeze(addon.eligiblePropertyTypes.filter((type) => ['hotel', 'resort'].includes(type))),
      includedFeatures: Object.freeze([...(addon.moduleKeys || [])]),
      sourceAddon: addon
    }))
)

/** @param {CommercialProductId} productId @returns {readonly CommercialOffer[]} */
export function getCommercialOffers(productId) {
  return COMMERCIAL_PACKAGE_CATALOG[productId] || []
}

/** @param {CommercialProductId} productId @param {unknown} commercialPackageKey @returns {CommercialOffer | null} */
export function getCommercialOffer(productId, commercialPackageKey) {
  return getCommercialOffers(productId).find((entry) => entry.commercialPackageKey === commercialPackageKey) || null
}

/** @param {unknown} addonKey @returns {HotelAddon | null} */
export function getHotelAddon(addonKey) {
  return HOTEL_ADDON_CATALOG.find((entry) => entry.addonKey === addonKey) || null
}

/** @param {CommercialProductId} productId @param {unknown} addonKey @returns {HotelAddon | BarPosAddon | null} */
export function getCommercialAddon(productId, addonKey) {
  if (productId === COMMERCIAL_PRODUCT_IDS.HOTEL) return getHotelAddon(addonKey)
  if (productId === COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS) {
    return BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === addonKey) || null
  }
  return null
}

/**
 * Reverse lookup: which Bar POS add-on owns a commercial feature key?
 * Returns the first catalog add-on whose includedFeatures contains the key,
 * or null for base-package features. Used for small in-app "belongs to"
 * signs so operators can tell at a glance which add-on unlocks a page.
 */
/** @param {string} featureKey @returns {BarPosAddon | null} */
export function getBarAddonForFeature(featureKey) {
  const key = String(featureKey || '').trim()
  if (!key) return null
  return BAR_POS_ADDON_CATALOG.find((addon) => Array.isArray(addon.includedFeatures) && addon.includedFeatures.includes(key)) || null
}

/** @param {CommercialProductId} productId @param {string | null} [propertyType] @returns {(HotelAddon | BarPosAddon)[]} */
export function getCommercialAddonOffers(productId, propertyType = null) {
  if (productId === COMMERCIAL_PRODUCT_IDS.HOTEL) {
    return HOTEL_ADDON_CATALOG.filter((addon) => !propertyType || addon.eligiblePropertyTypes.includes(propertyType))
  }
  if (productId === COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS) {
    return BAR_POS_ADDON_CATALOG.filter((addon) => !propertyType || addon.eligiblePropertyTypes.includes(propertyType))
  }
  return []
}

/**
 * Reverse dependency lookup: every catalog add-on that (transitively)
 * requires `addonKey`. Used when an operator tries to deselect an add-on
 * that other selected add-ons depend on. Deterministic catalog order.
 * @param {CommercialProductId} productId @param {unknown} addonKey
 * @returns {{addonKey: string, displayName: string}[]}
 */
export function getCommercialAddonDependents(productId, addonKey) {
  const catalog = productId === COMMERCIAL_PRODUCT_IDS.HOTEL
    ? HOTEL_ADDON_CATALOG
    : productId === COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS
      ? BAR_POS_ADDON_CATALOG
      : []
  const frontier = new Set([String(addonKey || '').trim()])
  if (!frontier.has('') && frontier.size) {
    const dependents = []
    const seen = new Set(frontier)
    let grew = true
    while (grew) {
      grew = false
      for (const addon of catalog) {
        if (seen.has(addon.addonKey)) continue
        const required = Array.isArray(addon.requiredAddonKeys) ? addon.requiredAddonKeys : []
        if (required.some((key) => frontier.has(key))) {
          seen.add(addon.addonKey)
          frontier.add(addon.addonKey)
          dependents.push({ addonKey: addon.addonKey, displayName: addon.displayName || addon.addonKey })
          grew = true
        }
      }
    }
    return dependents
  }
  return []
}

/**
 * Expand a requested add-on selection with every (transitive) prerequisite
 * in its requiredAddonKeys closure. Unknown or wrong-product keys are
 * dropped. Prerequisites are emitted before their dependents.
 * @param {CommercialProductId} productId @param {unknown[]} addonKeys
 * @returns {string[]}
 */
export function expandCommercialAddonKeys(productId, addonKeys = []) {
  const catalog = productId === COMMERCIAL_PRODUCT_IDS.HOTEL
    ? HOTEL_ADDON_CATALOG
    : productId === COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS
      ? BAR_POS_ADDON_CATALOG
      : []
  const byKey = new Map(catalog.map((addon) => [addon.addonKey, addon]))
  const expanded = []
  const seen = new Set()
  const visiting = new Set()
  const visit = (key) => {
    if (!key || seen.has(key) || visiting.has(key) || !byKey.has(key)) return
    visiting.add(key)
    const required = byKey.get(key)?.requiredAddonKeys
    if (Array.isArray(required)) {
      for (const req of required) visit(String(req || '').trim())
    }
    visiting.delete(key)
    seen.add(key)
    expanded.push(key)
  }
  for (const raw of Array.isArray(addonKeys) ? addonKeys : []) {
    visit(String(raw || '').trim())
  }
  return expanded
}

/**
 * First unmet prerequisite for a selection, as an operator-readable message,
 * or null when every selected add-on's requirements are also selected.
 * @param {CommercialProductId} productId @param {unknown[]} selectedAddonKeys
 * @returns {string | null}
 */
export function getCommercialAddonDependencyError(productId, selectedAddonKeys = []) {
  const catalog = productId === COMMERCIAL_PRODUCT_IDS.HOTEL
    ? HOTEL_ADDON_CATALOG
    : productId === COMMERCIAL_PRODUCT_IDS.HOSPITALITY_POS
      ? BAR_POS_ADDON_CATALOG
      : []
  const selected = new Set((Array.isArray(selectedAddonKeys) ? selectedAddonKeys : []).map((key) => String(key || '').trim()).filter(Boolean))
  for (const key of selected) {
    const addon = catalog.find((entry) => entry.addonKey === key)
    if (!addon) continue
    const required = Array.isArray(addon.requiredAddonKeys) ? addon.requiredAddonKeys : []
    for (const requiredKey of required) {
      if (!selected.has(requiredKey)) {
        const requiredAddon = catalog.find((entry) => entry.addonKey === requiredKey)
        return `${addon.displayName || key} requires ${requiredAddon?.displayName || requiredKey}`
      }
    }
  }
  return null
}

/**
 * Versioned display price for a Bar add-on (F40). Returns the price only
 * when its provenance is complete (catalogue version, currency and
 * effective date); otherwise null so callers show "Price unavailable"
 * instead of presenting an unverifiable estimate.
 * @param {BarPosAddon | Record<string, unknown> | null | undefined} addon
 * @returns {{amount:number, currency:string, catalogVersion:string, effectiveFrom:string} | null}
 */
export function getBarAddonDisplayPrice(addon) {
  if (!addon || typeof addon !== 'object') return null
  const amount = addon.annualPriceBwp
  const catalogVersion = typeof addon.priceCatalogVersion === 'string' ? addon.priceCatalogVersion.trim() : ''
  const currency = typeof addon.priceCurrency === 'string' ? addon.priceCurrency.trim() : ''
  const effectiveFrom = typeof addon.priceEffectiveFrom === 'string' ? addon.priceEffectiveFrom.trim() : ''
  if (addon.billingBasis && addon.billingBasis !== COMMERCIAL_BILLING_BASIS.ANNUAL_ADDON) return null
  if (!Number.isFinite(amount) || amount < 0 || !catalogVersion || !/^[A-Z]{3}$/.test(currency) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || Number.isNaN(Date.parse(effectiveFrom)) ||
      new Date(effectiveFrom).toISOString().slice(0, 10) !== effectiveFrom) return null
  return { amount, currency, catalogVersion, effectiveFrom }
}

/**
 * One finite access explanation for a Bar add-on (W01). Commercial
 * ownership is evaluated BEFORE dependency filtering; the per-till
 * preference can only hide screens, never grant them. Non-owners never
 * receive ownership detail for bundles they cannot open.
 * @param {{catalog?: readonly BarPosAddon[], addonKey:string, trialActive?:boolean,
 *   licenseState?:string, scopeVerified?:boolean, isOwner?:boolean,
 *   ownedKeys?:ReadonlySet<string>, enabledKeys?:ReadonlySet<string>,
 *   preferenceEnabled?:(key:string)=>boolean}} input
 * @returns {{reason:string, visibleChoices:string[], canToggle:boolean, canOpen:boolean,
 *   blockedBy:string|null, actionLabel:string, action:string}}
 */
export function resolveBarAddonState(input) {
  const catalog = Array.isArray(input?.catalog) ? input.catalog : BAR_POS_ADDON_CATALOG
  const addonKey = String(input?.addonKey || '')
  const addon = catalog.find((entry) => entry.addonKey === addonKey) || null
  const ownedKeys = input?.ownedKeys instanceof Set ? input.ownedKeys : new Set(input?.ownedKeys || [])
  const enabledKeys = input?.enabledKeys instanceof Set ? input.enabledKeys : new Set(input?.enabledKeys || [])
  const isOwner = input?.isOwner === true
  const scopeVerified = input?.scopeVerified === true
  const licenseState = typeof input?.licenseState === 'string' ? input.licenseState : 'unknown'
  const preferenceOn = typeof input?.preferenceEnabled === 'function'
    ? input.preferenceEnabled(addonKey) === true
    : enabledKeys.has(addonKey)
  const owned = ownedKeys.has(addonKey)
  const visibleChoices = catalog
    .map((entry) => entry.addonKey)
    .filter((key) => (isOwner ? ownedKeys.has(key) : enabledKeys.has(key)))
  const base = { visibleChoices, blockedBy: null }
  if (!scopeVerified || !addon || !['active', 'trial', 'licensed', 'expired'].includes(licenseState)) {
    return { ...base, reason: 'unverified', canToggle: false, canOpen: false, actionLabel: 'Check the local Bar connection, then try again.', action: 'check-connection' }
  }
  if (licenseState === 'expired') {
    return { ...base, reason: 'expired', canToggle: false, canOpen: false, actionLabel: 'Renew in Subscription & Access.', action: 'renew-license' }
  }
  if (!owned) {
    return isOwner
      ? { ...base, reason: 'not-owned', canToggle: false, canOpen: false, actionLabel: 'Request this add-on in Subscription & Access.', action: 'open-license' }
      : { ...base, reason: 'hidden-here', canToggle: false, canOpen: false, actionLabel: 'This add-on is not showing on this till today.', action: 'none' }
  }
  const required = addon && Array.isArray(addon.requiredAddonKeys) ? addon.requiredAddonKeys : []
  const missingDep = required.find((key) => !ownedKeys.has(key)) || null
  if (missingDep) {
    return isOwner
      ? { ...base, reason: 'prerequisite-missing', canToggle: true, canOpen: false, blockedBy: missingDep, actionLabel: 'Review the prerequisite add-on in Subscription & Access.', action: 'review-prerequisite' }
      : { ...base, reason: 'hidden-here', canToggle: false, canOpen: false, blockedBy: missingDep, actionLabel: 'This add-on is not showing on this till today.', action: 'none' }
  }
  const hiddenDep = required.find((key) => !enabledKeys.has(key)) || null
  if (hiddenDep) {
    return isOwner
      ? { ...base, reason: 'prerequisite-hidden', canToggle: true, canOpen: false, blockedBy: hiddenDep, actionLabel: 'Review the prerequisite add-on in Subscription & Access.', action: 'review-prerequisite' }
      : { ...base, reason: 'hidden-here', canToggle: false, canOpen: false, blockedBy: hiddenDep, actionLabel: 'This add-on is not showing on this till today.', action: 'none' }
  }
  if (!preferenceOn) {
    return { ...base, reason: 'hidden-here', canToggle: isOwner, canOpen: false, actionLabel: isOwner ? 'Show on this till' : '', action: isOwner ? 'show-on-till' : 'none' }
  }
  if (!enabledKeys.has(addonKey)) {
    return { ...base, reason: 'unverified', canToggle: false, canOpen: false, actionLabel: 'Refresh local add-on access before continuing.', action: 'check-connection' }
  }
  return { ...base, reason: 'operational', canToggle: isOwner, canOpen: true, actionLabel: '', action: 'none' }
}

/** @param {{productId?: CommercialProductId, commercialPackageKey?: unknown, internalPlan?: unknown}} [options] @returns {CommercialOffer | null} */
export function resolveCommercialOffer({ productId, commercialPackageKey, internalPlan } = {}) {
  if (!productId) return null
  if (commercialPackageKey) return getCommercialOffer(productId, commercialPackageKey)
  const offers = getCommercialOffers(productId)
  return offers.find((entry) => entry.internalPlan === internalPlan) || null
}

/** @param {{productId?: CommercialProductId, commercialPackageKey?: unknown, operatingProfile?: unknown}} [options] @returns {boolean} */
export function isCommercialSelectionEligible({ productId, commercialPackageKey, operatingProfile } = {}) {
  if (!productId) return false
  const selected = getCommercialOffer(productId, commercialPackageKey)
  if (!selected) return false
  if (!selected.eligibleOperatingProfiles || selected.eligibleOperatingProfiles.length === 0) return true
  // Array.includes accepts any search value at runtime; keep strict equality semantics for unknown input.
  return selected.eligibleOperatingProfiles.includes(/** @type {string} */ (operatingProfile))
}

/** @param {{productId?: CommercialProductId, commercialPackageKey?: unknown, selectedAddonKeys?: string[]}} [options] @returns {string[]} */
export function getCommercialEntitlementKeys({ productId, commercialPackageKey, selectedAddonKeys = [] } = {}) {
  if (!productId) return []
  const offer = getCommercialOffer(productId, commercialPackageKey)
  if (!offer) return []
  const keys = new Set(offer.includedFeatures)
  // Resolve the eligible selection first, then apply prerequisite closure:
  // an add-on whose required add-ons are not themselves selected and
  // eligible contributes no features (F14 — Accounting requires Stock).
  const eligibleAddons = new Map()
  for (const addonKey of selectedAddonKeys) {
    const addon = getCommercialAddon(productId, addonKey)
    // An offer exists only when this exact key matched a string catalog key.
    const eligible = !addon?.eligiblePackageKeys || addon.eligiblePackageKeys.includes(/** @type {string} */ (commercialPackageKey))
    if (eligible && addon && addon.productId === productId) eligibleAddons.set(addon.addonKey, addon)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const addon of [...eligibleAddons.values()]) {
      const required = Array.isArray(addon.requiredAddonKeys) ? addon.requiredAddonKeys : []
      if (required.some((key) => !eligibleAddons.has(key))) {
        eligibleAddons.delete(addon.addonKey)
        changed = true
      }
    }
  }
  for (const addon of eligibleAddons.values()) addon.includedFeatures.forEach((key) => keys.add(key))
  return [...keys]
}
