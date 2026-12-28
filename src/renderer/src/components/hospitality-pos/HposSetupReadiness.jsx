// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, ClipboardCheck, ExternalLink, RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router';
import { HposButton, HposNotice, HposPageHero, HposStatusBadge } from './HposUi';
import { useAccess, useAuth, useSettings } from '../../app-context';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import { canAccessCapability } from '../../../../shared/accessControl';
import { buildReadyToTradeRows, countVerifiedSellableProducts, parseBarLocalSetupReadiness } from './bar-local/hposSetupReadiness.js';
import { HPOS_LOCAL_RECOVERY_ROUTE } from './bar-local/hposRecoveryRoutes.js';
import { consumeCloudSyncIntent } from '../../../../shared/cloudSyncIntent.js';
import BarCloudSyncSetupTask from './BarCloudSyncSetupTask.jsx';

const STAGES = [
  ['business_profile', 'Business profile', 'Open Settings and save the venue identity and operating profile.', '/settings'],
  ['tax_service', 'Tax & service settings', 'In Settings, save the tax and service-charge treatment used on receipts.', '/settings'],
  ['outlets', 'Outlets', 'Create each physical outlet that needs separate service or reporting.', '/multi-outlet-pos'],
  ['staff_accounts', 'Staff accounts', 'Add every person who needs to use the system.', '/staff'],
  ['staff_roles', 'Roles & access', 'Assign the least access each staff member needs.', '/staff'],
  ['staff_pins', 'Staff PINs', 'Set PINs for shared-terminal attendance and cash-up.', '/staff'],
  ['floor_plan', 'Floor plan', 'Create tables and service areas before taking table orders.', '/restaurant/floor-workspace'],
  ['menu_categories', 'Menu categories', 'Create at least one category, then group saleable items under it.', '/restaurant/menu-production'],
  ['menu_pricing', 'Menu & pricing', 'Add every saleable item with a positive price and availability.', '/restaurant/menu-production'],
  ['modifiers_combos', 'Inventory catalogue', 'Add each stock item with a unit, opening quantity and reorder point.', '/restaurant/inventory'],
  ['kitchen_stations', 'Stock cost basis', 'Enter a real positive unit cost for every item that contributes to cost reporting.', '/restaurant/inventory'],
  ['inventory', 'Menu-to-stock linkage', 'Link each saleable menu item to its stock item so sales consume and report the correct cost.', '/restaurant/menu-production'],
  ['suppliers_purchasing', 'Suppliers & purchasing', 'Add suppliers before creating or receiving purchase orders.', '/restaurant/inventory'],
  ['recipes_prep', 'Recipes & prep', 'Link ingredients or prep batches where stock should be consumed automatically.', '/restaurant/menu-production'],
  ['payments_tips', 'Payment-tender test', 'Run a supervised paid sale and verify the tender appears correctly in Till and reports.', '/hpos/pos'],
  ['receipt_hardware', 'Cash drawer close', 'Open, count and close a drawer so the first cash reconciliation is proven.', '/hpos/cash'],
  ['daily_checklists', 'Manager cash-up approval', 'Submit a staff cash-up and have a manager approve it with their own PIN.', '/hpos/cash'],
  ['guest_policy', 'Daily operational checklists', 'Create opening, service, safety and closing routines.', '/restaurant/control-workspace'],
  ['data_backup', 'End-of-day owner report', 'Generate the owner digest and verify its sales, tender, tax and exception figures.', '/restaurant/cash-close'],
  ['go_live_review', 'Go-live & recovery proof', 'Run a protected data export after the supervised sale and end-of-day controls.', '/data-management'],
];

const BAR_STAGES = [
  ['business_profile', 'Bar profile', 'Open Settings and confirm the bar name, currency and business details.', '/settings'],
  ['tax_service', 'Tax & receipt settings', 'Confirm the local tax mode, default tax rate and receipt series. Service-charge configuration is not exposed by the current local Bar read.', '/settings'],
  ['outlets', 'Selling outlet', 'Confirm the outlet where this till sells and holds stock.', '/settings'],
  ['staff_accounts', 'Staff accounts', 'Add each bartender, cashier and manager who needs to use this till.', '/staff'],
  ['staff_roles', 'Least-privilege roles', 'Assign each active team member the least access needed for their bar duty.', '/staff'],
  ['staff_pins', 'Private staff PINs', 'Set a private attendance/POS PIN for each team member who will use the shared till.', '/staff'],
  ['modifiers_combos', 'Stock catalogue', 'Add the bottles, kegs, mixers, packaged snacks and prepared portions you count.', '/hpos/stock'],
  ['menu_categories', 'Product sections', 'Create clear sections such as Beer, Spirits, Softs, Wine, Snacks and Simple Food.', '/hpos/menu'],
  ['menu_pricing', 'Products & prices', 'Add every sellable product with a positive price and availability.', '/hpos/menu'],
  ['inventory', 'Product-to-stock links', 'Link each product to the exact counted stock item it consumes.', '/hpos/menu'],
  ['payments_tips', 'Paid sale & tender', 'Complete a paid sale in the original Sell page, then verify its saved receipt and matching tender in Sales.', '/hpos/pos'],
  ['receipt_hardware', 'Till devices', 'Open System Health → Devices and complete a successful real receipt, drawer or terminal test on this POS computer.', '/hpos/system-health?tab=devices'],
  ['daily_checklists', 'Approved cash-up', 'Submit a cash-up and have a manager approve it with their own PIN; the report checks the saved cash and card counts.', '/hpos/cash'],
  ['first_completed_shift', 'Your completed shift', 'Clock in with your private PIN, then close your Till shift and clock out on the original Staff page.', '/hpos/team'],
];

// Groups the existing Bar stage keys into six first-run sections.
const BAR_STAGE_GROUPS = [
  { title: 'Venue', keys: ['business_profile', 'tax_service', 'outlets'] },
  { title: 'Team', keys: ['staff_accounts', 'staff_roles', 'staff_pins'] },
  { title: 'Stock & products', keys: ['modifiers_combos', 'menu_categories', 'menu_pricing', 'inventory'] },
  { title: 'First sale', keys: ['payments_tips', 'receipt_hardware'] },
  { title: 'Cash control', keys: ['daily_checklists'] },
  { title: 'Go live', keys: ['first_completed_shift'] },
];

// Only actions confirmed by core readiness and backed by an existing local
// route are offered. Other blockers point at the existing system health page.
const NEXT_LOCAL_ACTION = {
  empty_catalogue: { label: 'Add your first product', route: '/hpos/menu' },
  no_active_staff: { label: 'Add a staff account', route: '/staff' },
};

const LOCAL_STAGE_TITLES = Object.freeze({
  business_profile: 'bar business profile', tax_service: 'Bar tax and receipt settings',
  outlets: 'selling outlet', staff_accounts: 'staff accounts', staff_roles: 'staff roles',
  modifiers_combos: 'stock catalogue', menu_categories: 'product sections',
  menu_pricing: 'product prices', inventory: 'product-to-stock links'
});
const LOCAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A verified Bar query envelope must match the current signed-in scope. */
function validateLocalStageQuery(result, expectedScope, queryName) {
  const scope = result?.scope;
  const pagination = result?.pagination;
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || result.complete !== true || !Array.isArray(result.unavailable) || result.unavailable.length !== 0
    || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
    || typeof result.as_of !== 'string' || !Number.isFinite(Date.parse(result.as_of))
    || !pagination || typeof pagination !== 'object' || Array.isArray(pagination)
    || typeof pagination.has_more !== 'boolean'
    || (pagination.has_more && (typeof pagination.next_cursor !== 'string' || !pagination.next_cursor))
    || !scope || typeof scope !== 'object' || Array.isArray(scope)
    || scope.business_id !== expectedScope.business_id || scope.outlet_id !== expectedScope.outlet_id
    || scope.actor_staff_id !== expectedScope.actor_staff_id || scope.device_id !== expectedScope.device_id
    || scope.role !== expectedScope.role) {
    throw new Error(`The local ${queryName} result did not prove this signed-in Bar scope and a complete snapshot.`);
  }
  return result;
}

/** Read every page under one stable local authority watermark. */
async function collectLocalStageRows(queryName, filters, expectedScope) {
  const rows = [];
  let cursor;
  let watermark;
  for (let page = 0; page < 200; page += 1) {
    const result = validateLocalStageQuery(
      await window.api.barLocal.query(queryName, { ...filters, limit: 200, ...(cursor ? { cursor } : {}) }),
      expectedScope,
      queryName
    );
    if (!Array.isArray(result.data)) throw new Error(`The local ${queryName} result did not contain rows.`);
    if (watermark !== undefined && watermark !== result.snapshot_watermark) {
      throw new Error(`The local ${queryName} data changed while its pages were being read.`);
    }
    watermark = result.snapshot_watermark;
    if (result.data.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`The local ${queryName} result contained an invalid row.`);
    }
    rows.push(...result.data);
    if (!result.pagination.has_more) return { rows, watermark };
    const next = result.pagination.next_cursor;
    if (next === cursor) throw new Error(`The local ${queryName} result repeated a page cursor.`);
    cursor = next;
  }
  throw new Error(`The local ${queryName} list exceeds the supported complete-read limit.`);
}

function localBusinessDateWindow(timeZone, days = 30) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    const to = `${values.year}-${values.month}-${values.day}`;
    const fromDate = new Date(`${to}T00:00:00.000Z`);
    if (!Number.isFinite(fromDate.getTime())) return null;
    fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1));
    return { from: fromDate.toISOString().slice(0, 10), to };
  } catch {
    return null;
  }
}

function minorUnits(value) {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = unsigned.split('.');
  try {
    const amount = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
    return negative ? -amount : amount;
  } catch {
    return null;
  }
}

function validateLocalReportRead(result, expectedScope) {
  const scope = result?.scope;
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || typeof result.complete !== 'boolean' || !Array.isArray(result.unavailable)
    || result.unavailable.some((item) => typeof item !== 'string')
    || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
    || typeof result.as_of !== 'string' || !Number.isFinite(Date.parse(result.as_of))
    || !result.pagination || typeof result.pagination !== 'object' || Array.isArray(result.pagination)
    || result.pagination.has_more !== false
    || !scope || typeof scope !== 'object' || Array.isArray(scope)
    || scope.business_id !== expectedScope.business_id || scope.outlet_id !== expectedScope.outlet_id
    || scope.actor_staff_id !== expectedScope.actor_staff_id || scope.device_id !== expectedScope.device_id
    || scope.role !== expectedScope.role
    || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)
    || !Array.isArray(result.data.shifts)) {
    throw new Error('The local cash-up report did not prove this signed-in Bar scope and a complete shift list.');
  }
  return result;
}

function localStageRow(stageKey, detected, evidence, verificationStatus = 'verified') {
  return {
    stage_key: stageKey,
    detected: verificationStatus === 'verified' && detected === true,
    verification_status: verificationStatus,
    evidence,
    completed_at: null
  };
}

function localUnavailableStage(stageKey) {
  return localStageRow(stageKey, false,
    `The ${LOCAL_STAGE_TITLES[stageKey] || 'local setup'} read was unavailable or did not prove its full scope. Refresh or open its setup page.`,
    'unavailable');
}

/** Read only existing authenticated Bar queries; core readiness is not stage evidence. */
async function readLocalBarStageEvidence(expectedScope) {
  const query = (name, filters = {}) => Promise.resolve()
    .then(() => window.api?.barLocal?.query?.(name, filters))
    .then((result) => validateLocalStageQuery(result, expectedScope, name));
  const [bootstrapResult, profileResult, staffResult, menuResult, stockResult] = await Promise.allSettled([
    query('bootstrap'),
    query('business.profile'),
    collectLocalStageRows('staff.list', { include_suspended: true }, expectedScope),
    collectLocalStageRows('menu.availability', { include_inactive: true }, expectedScope),
    collectLocalStageRows('stock.list', {}, expectedScope)
  ]);
  const bootstrap = bootstrapResult.status === 'fulfilled' && bootstrapResult.value.data
    && typeof bootstrapResult.value.data === 'object' && !Array.isArray(bootstrapResult.value.data)
    ? bootstrapResult.value.data : null;
  const bootstrapWatermark = bootstrapResult.status === 'fulfilled' ? bootstrapResult.value.snapshot_watermark : null;
  const profile = profileResult.status === 'fulfilled' && profileResult.value.data
    && typeof profileResult.value.data === 'object' && !Array.isArray(profileResult.value.data)
    ? profileResult.value.data : null;
  const dateWindow = localBusinessDateWindow(profile?.timezone);
  const optionalUnavailable = new Error('The local business time zone could not be verified for the recent evidence window.');
  const [salesResult, cashupResult, attendanceResult] = await Promise.allSettled(dateWindow ? [
    collectLocalStageRows('sales.list', dateWindow, expectedScope),
    Promise.resolve()
      .then(() => window.api?.barLocal?.query?.('reports.cashup', dateWindow))
      .then((result) => validateLocalReportRead(result, expectedScope)),
    collectLocalStageRows('workforce.attendance.list', {
      ...dateWindow, status: 'closed', staff_id: expectedScope.actor_staff_id
    }, expectedScope)
  ] : [
    Promise.reject(optionalUnavailable), Promise.reject(optionalUnavailable), Promise.reject(optionalUnavailable)
  ]);
  const profileInStep = Boolean(profile && bootstrap && profileResult.value.snapshot_watermark === bootstrapWatermark
    && profile.id === expectedScope.business_id && typeof profile.name === 'string' && profile.name.trim()
    && typeof profile.currency === 'string' && /^[A-Z]{3}$/.test(profile.currency)
    && typeof profile.timezone === 'string' && profile.timezone.trim()
    && profile.profile && typeof profile.profile === 'object' && !Array.isArray(profile.profile));
  const settings = bootstrap?.settings && typeof bootstrap.settings === 'object' && !Array.isArray(bootstrap.settings)
    ? bootstrap.settings : null;
  const settingsSectionValid = Boolean(settings);
  const readSetting = (key) => settings?.[key] && typeof settings[key] === 'object' && !Array.isArray(settings[key])
    ? settings[key].value : undefined;
  const taxInclusive = readSetting('tax_inclusive');
  const taxRate = Number(readSetting('default_tax_rate'));
  const receiptSeries = readSetting('receipt_series');
  const taxConfigVerified = Boolean(bootstrap && settings
    && typeof taxInclusive === 'boolean' && Number.isFinite(taxRate) && taxRate >= 0 && taxRate <= 1
    && typeof receiptSeries === 'string' && /^[A-Za-z0-9_-]{1,8}$/.test(receiptSeries));
  const outlets = Array.isArray(bootstrap?.outlets) ? bootstrap.outlets : null;
  const currentOutlet = bootstrap?.outlet && typeof bootstrap.outlet === 'object' && !Array.isArray(bootstrap.outlet)
    ? bootstrap.outlet : null;
  const outletSectionsValid = Boolean(outlets && currentOutlet && typeof currentOutlet.id === 'string'
    && typeof currentOutlet.name === 'string');
  const outletVerified = Boolean(outlets && currentOutlet && currentOutlet.id === expectedScope.outlet_id
    && typeof currentOutlet.name === 'string' && currentOutlet.name.trim()
    && outlets.some((outlet) => outlet && outlet.id === expectedScope.outlet_id && outlet.name === currentOutlet.name));
  const staff = staffResult.status === 'fulfilled' && Array.isArray(staffResult.value.rows)
    ? staffResult.value.rows : null;
  const activeStaff = staff?.filter((person) => person.status === 'active') || [];
  const staffRowsValid = Boolean(staff && staff.every((person) => LOCAL_UUID.test(String(person.staff_id || ''))
    && typeof person.display_name === 'string' && person.display_name.trim()
    && typeof person.role === 'string' && person.role.trim() && Array.isArray(person.capabilities)
    && person.capabilities.every((capability) => typeof capability === 'string')));
  const menuRows = menuResult.status === 'fulfilled' ? menuResult.value.rows : null;
  const menuShapeValid = Boolean(menuRows && menuRows.every((product) => LOCAL_UUID.test(String(product.product_id || ''))
    && typeof product.sku === 'string' && typeof product.name === 'string'
    && (product.category == null || typeof product.category === 'string') && typeof product.product_active === 'boolean'
    && Number.isFinite(Number(product.price)) && typeof product.track_stock === 'boolean'
    && typeof product.has_recipe === 'boolean'
    && (product.inventory_item_id == null || (typeof product.inventory_item_id === 'string' && LOCAL_UUID.test(product.inventory_item_id)))));
  const menu = menuShapeValid ? menuRows : null;
  const activeProducts = menu?.filter((product) => product.product_active === true) || [];
  const pricedProducts = activeProducts.filter((product) => Number.isFinite(Number(product.price)) && Number(product.price) > 0);
  const categories = new Set(activeProducts.map((product) => String(product.category || '').trim()).filter(Boolean));
  const linkedProducts = activeProducts.filter((product) => {
    const hasInventoryTarget = typeof product.inventory_item_id === 'string' && LOCAL_UUID.test(product.inventory_item_id);
    return (product.track_stock === true && hasInventoryTarget) || product.has_recipe === true;
  });
  const stockRowsRaw = stockResult.status === 'fulfilled' ? stockResult.value.rows : null;
  const stockShapeValid = Boolean(stockRowsRaw && stockRowsRaw.every((item) => LOCAL_UUID.test(String(item.product_id || ''))
    && typeof item.name === 'string' && typeof item.track_stock === 'boolean'
    && Number.isFinite(Number(item.quantity)) && typeof item.active === 'boolean'));
  const stock = stockShapeValid ? stockRowsRaw : null;
  const stockRows = stock?.filter((item) => item.track_stock === true && LOCAL_UUID.test(String(item.product_id || ''))
    && typeof item.name === 'string' && item.name.trim()) || [];
  const salesRowsRaw = salesResult.status === 'fulfilled' ? salesResult.value.rows : null;
  const salesRowsValid = Boolean(salesRowsRaw && salesRowsRaw.every((sale) => {
    if (!LOCAL_UUID.test(String(sale.sale_id || '')) || typeof sale.status !== 'string'
      || !Number.isSafeInteger(Number(sale.receipt_number)) || Number(sale.receipt_number) < 1
      || typeof sale.receipt_series !== 'string' || !sale.receipt_series.trim()
      || !Array.isArray(sale.tenders)) return false;
    if (minorUnits(sale.total) === null) return false;
    return sale.tenders.every((tender) => tender && typeof tender.method === 'string' && minorUnits(tender.amount) !== null);
  }));
  const paidSale = salesRowsValid ? salesRowsRaw.find((sale) => {
    const total = minorUnits(sale.total);
    if (sale.status !== 'completed' || total === null || total <= 0n || sale.tenders.length === 0) return false;
    return sale.tenders.reduce((sum, tender) => sum + minorUnits(tender.amount), 0n) === total;
  }) : null;
  const report = cashupResult.status === 'fulfilled'
    ? (() => { try { return validateLocalReportRead(cashupResult.value, expectedScope); } catch { return null; } })()
    : null;
  const shiftRows = report?.data?.shifts?.filter((shift) => shift && typeof shift === 'object' && !Array.isArray(shift)) || [];
  const paidCashup = shiftRows.find((shift) => LOCAL_UUID.test(String(shift.shift_id || ''))
    && LOCAL_UUID.test(String(shift.cashup_id || ''))
    && shift.shift_status === 'closed' && shift.cashup_status === 'approved'
    && shift.counted_cash_source === 'cashup' && shift.counted_card_source === 'cashup'
    && minorUnits(shift.counted_cash) !== null && minorUnits(shift.counted_card) !== null);
  const attendanceRows = attendanceResult.status === 'fulfilled' ? attendanceResult.value.rows : null;
  const attendanceRowsValid = Boolean(attendanceRows && attendanceRows.every((entry) =>
    LOCAL_UUID.test(String(entry.attendance_id || '')) && entry.staff_id === expectedScope.actor_staff_id
    && entry.status === 'closed' && typeof entry.clocked_out_at === 'string'
    && Number.isFinite(Date.parse(entry.clocked_out_at))
    && (entry.trading_shift_id == null || LOCAL_UUID.test(String(entry.trading_shift_id)))));
  const attendanceShift = attendanceRowsValid && report
    ? attendanceRows.find((entry) => LOCAL_UUID.test(String(entry.trading_shift_id || ''))
      && shiftRows.some((shift) => shift.shift_id === entry.trading_shift_id && shift.shift_status === 'closed'))
    : null;
  const stageRows = [
    profileInStep
      ? localStageRow('business_profile', true, `Verified local business name, currency and time zone for ${profile.name}.`)
      : localUnavailableStage('business_profile'),
    taxConfigVerified
      ? localStageRow('tax_service', true, `Verified tax mode, default rate and receipt series from local settings (${taxInclusive ? 'tax-inclusive' : 'tax-exclusive'}; ${taxRate * 100}% default rate).`)
      : settingsSectionValid ? localStageRow('tax_service', false, 'The local settings read succeeded, but tax mode, rate or receipt series is missing or invalid.')
        : localUnavailableStage('tax_service'),
    outletVerified
      ? localStageRow('outlets', true, `Verified the signed-in selling outlet: ${currentOutlet.name}.`)
      : outletSectionsValid ? localStageRow('outlets', false, 'The local business snapshot did not confirm the signed-in outlet as an active outlet.')
        : localUnavailableStage('outlets'),
    staffRowsValid
      ? localStageRow('staff_accounts', activeStaff.length > 0, activeStaff.length
        ? `Verified ${activeStaff.length} active local staff account${activeStaff.length === 1 ? '' : 's'}. Confirm the full team roster in Staff.`
        : 'The complete local staff list is empty; add a staff account.')
      : localUnavailableStage('staff_accounts'),
    staffRowsValid && activeStaff.length === 0
      ? localStageRow('staff_roles', false, 'The complete local staff list has no active role assignments.')
      : staffRowsValid
        ? localStageRow('staff_roles', false, `Role and capability assignments are present for ${activeStaff.length} active staff account${activeStaff.length === 1 ? '' : 's'}, but least-privilege fit needs an owner review in Staff.`, 'unverified')
        : localUnavailableStage('staff_roles'),
    localStageRow('staff_pins', false, 'The scoped staff list does not expose PIN-presence proof; confirm private PINs in Staff.', 'unverified'),
    stock !== null
      ? localStageRow('modifiers_combos', stockRows.length > 0, stockRows.length
        ? `Verified ${stockRows.length} tracked stock item${stockRows.length === 1 ? '' : 's'} in the current outlet.`
        : 'The complete local stock list is empty; add counted stock items.')
      : localUnavailableStage('modifiers_combos'),
    menu !== null
      ? localStageRow('menu_categories', categories.size > 0, categories.size
        ? `Verified ${categories.size} product section${categories.size === 1 ? '' : 's'} on active products.`
        : 'The verified active catalogue has no product sections yet.')
      : localUnavailableStage('menu_categories'),
    menu !== null
      ? localStageRow('menu_pricing', activeProducts.length > 0 && pricedProducts.length === activeProducts.length,
        activeProducts.length ? `${pricedProducts.length} of ${activeProducts.length} active products have a valid positive price.`
          : 'The verified active catalogue has no sellable products; add or activate a product and set its price.')
      : localUnavailableStage('menu_pricing'),
    menu !== null
      ? localStageRow('inventory', activeProducts.length > 0 && linkedProducts.length === activeProducts.length,
        activeProducts.length ? `${linkedProducts.length} of ${activeProducts.length} active products have an explicit stock target or a configured recipe.`
          : 'No active products are available to link to counted stock yet.')
      : localUnavailableStage('inventory'),
    salesRowsValid
      ? localStageRow('payments_tips', Boolean(paidSale), paidSale
        ? `Verified a completed paid receipt with matching local tender records in the last 30 business days (${paidSale.receipt_series}-${paidSale.receipt_number}).`
        : 'No completed paid receipt with matching tender records was found in the last 30 business days. This does not rule out older sales; verify the next paid sale in Sales.')
      : localUnavailableStage('payments_tips'),
    localStageRow('receipt_hardware', false, 'The local Bar service does not yet provide authenticated per-device physical test evidence; this stage remains unverified.', 'unverified'),
    report && (paidCashup || report.complete === true)
      ? localStageRow('daily_checklists', Boolean(paidCashup), paidCashup
        ? 'Verified a closed Till shift with an approved cash-up and recorded cash and card counts in the current outlet.'
        : 'The complete recent local report contains no approved cash-up with both counted cash and card. Review Cash & Close and approve a submitted count.')
      : localUnavailableStage('daily_checklists'),
    attendanceRowsValid && report
      ? localStageRow('first_completed_shift', Boolean(attendanceShift), attendanceShift
        ? `Verified a closed attendance record and its linked closed Till shift for the signed-in operator (${new Date(attendanceShift.clocked_out_at).toLocaleString('en-GB')}).`
        : 'No closed attendance record linked to a closed Till shift was found for the signed-in operator in the last 30 business days.')
      : localUnavailableStage('first_completed_shift')
  ];
  // Sellable count reuses the verified catalogue read above: an active
  // product with a valid positive price. When that read did not prove its
  // scope (menu is null) the count stays unknown (null), never zero/pass.
  return { rows: stageRows, sellableProductCount: countVerifiedSellableProducts(menu) };
}

export default function HposSetupReadiness() {
  const navigate = useNavigate();
  const access = useAccess();
  const { settings } = useSettings();
  const { user } = useAuth();
  const barOnly = isBarOnlyMode(settings);
  // Use the same authority signal as the shell and the "Local database" header.
  // A local Bar session must never fall through to Restaurant POS IPC handlers.
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const localOwner = localAuthority && user?.role === 'owner';
  const businessId = String(settings?.business_id || settings?.id || settings?.lodge_id || user?.business_id || '');
  const outletId = String(settings?.outlet_id || user?.outlet_id || '');
  const scopeKey = `${localAuthority ? 'local' : 'restaurant'}:${businessId}:${outletId}:${user?.id || ''}:${user?.role || ''}:${settings?.device_id || ''}`;
  // Invalidate in-flight reads as soon as the business or outlet authority
  // changes so a slower response from the previous scope is never applied.
  const activeScope = useRef(scopeKey);
  const readinessRequest = useRef(0);
  const recoveryRequest = useRef(0);
  if (activeScope.current !== scopeKey) {
    activeScope.current = scopeKey;
    readinessRequest.current += 1;
    recoveryRequest.current += 1;
  }
  const localBarMode = barOnly || localAuthority;
  const stages = localBarMode ? BAR_STAGES : STAGES;
  const [rows, setRows] = useState([]);
  const [readStatus, setReadStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [cloudRecoveryProject, setCloudRecoveryProject] = useState({ status: 'checking', message: '' });
  const [localReadiness, setLocalReadiness] = useState(null);
  const [sellableProductCount, setSellableProductCount] = useState(null);

  const load = useCallback(async () => {
    const requestScope = scopeKey;
    const requestId = ++readinessRequest.current;
    const isCurrent = () => activeScope.current === requestScope && readinessRequest.current === requestId;
    setLoading(true); setError(''); setReadStatus(null); setLocalReadiness(null); setSellableProductCount(null);
    try {
      if (localAuthority) {
        const result = await window.api?.barLocal?.refreshReadiness?.();
        if (!isCurrent()) return;
        if (!result) throw new Error('The local Bar service did not confirm readiness.');
        const parsedReadiness = parseBarLocalSetupReadiness(result);
        if (!businessId || !outletId
          || parsedReadiness.readiness.business_id !== businessId
          || parsedReadiness.readiness.outlet_id !== outletId) {
          throw new Error('The local Bar service confirmed readiness for a different business or outlet.');
        }
        setLocalReadiness(parsedReadiness);
        // Read configuration evidence from the existing authenticated local
        // contracts. These reads are independent of trading readiness and do
        // not turn device, sale, cash-up, attendance or shift checks into a pass.
        const stageEvidence = await readLocalBarStageEvidence({
          business_id: businessId,
          outlet_id: outletId,
          actor_staff_id: String(user?.id || ''),
          device_id: String(settings?.device_id || ''),
          role: String(user?.role || '')
        });
        if (!isCurrent()) return;
        setReadStatus({ source: 'local_bar_queries', complete: true, online: true, rows: stageEvidence.rows, error: null });
        setRows(stageEvidence.rows);
        setSellableProductCount(stageEvidence.sellableProductCount);
        return;
      }
      const [status, hardware] = await Promise.all([
        (async () => {
          const readWithStatus = window.api?.pos?.getSetupProgressWithReadStatus;
          if (typeof readWithStatus === 'function') return readWithStatus();
          const legacyRows = await window.api?.pos?.getSetupProgress?.();
          return {
            source: 'legacy',
            complete: false,
            online: null,
            rows: Array.isArray(legacyRows) ? legacyRows : [],
            error: 'This desktop build cannot verify setup evidence freshness. Update the POS and reconnect before relying on readiness.'
          };
        })(),
        Promise.resolve(window.api?.pos?.getHardwareSettings?.()).catch(() => ({})),
      ]);
      if (!isCurrent()) return;
      const safeStatus = status && typeof status === 'object'
        ? { source: 'unavailable', complete: false, online: null, rows: [], error: 'Setup evidence could not be verified.', ...status }
        : { source: 'unavailable', complete: false, online: null, rows: [], error: 'Setup evidence could not be verified.' };
      const detectedRows = Array.isArray(safeStatus.rows) ? safeStatus.rows : [];
      setReadStatus(safeStatus);
      const hardwareVerified = hardware?.hardware_last_test_success === true && Boolean(hardware?.hardware_last_test_at);
      const hardwareEvidence = hardwareVerified
        ? `A successful ${String(hardware.hardware_last_test_kind || 'device')} test was recorded on this POS computer at ${new Date(hardware.hardware_last_test_at).toLocaleString('en-GB')}.`
        : 'No successful real device test has been recorded on this POS computer. Open System Health → Devices and run a test.';
      setRows(detectedRows.map((row) => barOnly && row.stage_key === 'receipt_hardware'
        ? { ...row, detected: hardwareVerified, completed_at: hardwareVerified ? hardware.hardware_last_test_at : null, evidence: hardwareEvidence }
        : row));
    } catch (loadError) {
      if (!isCurrent()) return;
      setReadStatus({ source: 'unavailable', complete: false, online: null, rows: [], error: loadError?.message || 'Setup evidence could not be verified.' });
      setError(localAuthority
        ? 'Local Bar readiness could not be verified.'
        : (loadError?.message || 'Setup progress could not be loaded.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [barOnly, businessId, localAuthority, outletId, scopeKey, settings?.device_id, user?.id, user?.role]);

  useEffect(() => { load(); }, [load]);

  const loadCloudRecovery = useCallback(async () => {
    const requestScope = scopeKey;
    const requestId = ++recoveryRequest.current;
    const isCurrent = () => activeScope.current === requestScope && recoveryRequest.current === requestId;
    if (!localOwner) {
      setCloudRecoveryProject({ status: 'not_applicable', message: '' });
      return;
    }
    setCloudRecoveryProject({ status: 'checking', message: '' });
    try {
      const readCloudRecovery = window.api?.barLocal?.adminCloudRecoveryStatus;
      if (typeof readCloudRecovery !== 'function') {
        if (isCurrent()) setCloudRecoveryProject({ status: 'unavailable', message: '' });
        return;
      }
      const result = await readCloudRecovery();
      if (!isCurrent()) return;
      const auth = result && typeof result === 'object' && !Array.isArray(result)
        ? result.recovery_auth : null;
      if (result?.ok !== true || !auth || typeof auth !== 'object' || Array.isArray(auth)
        || typeof auth.configured !== 'boolean') {
        setCloudRecoveryProject({ status: 'unavailable', message: '' });
      } else if (auth.configured === true) {
        setCloudRecoveryProject({ status: 'configured', message: '' });
      } else {
        setCloudRecoveryProject({
          status: 'not_configured',
          message: typeof auth.reason === 'string' && auth.reason.trim()
            ? auth.reason.trim()
            : 'No separate cloud recovery project is configured for this Bar server.'
        });
      }
    } catch {
      if (isCurrent()) setCloudRecoveryProject({ status: 'unavailable', message: '' });
    }
  }, [localOwner, scopeKey]);

  useEffect(() => { void loadCloudRecovery(); }, [loadCloudRecovery]);

  // V04: consume a wizard Cloud Sync intent exactly once, after correct
  // local owner login, resuming the exact step the owner chose.
  useEffect(() => {
    if (!localOwner) return
    let active = true
    void window.api.barLocal.getStatus().then(raw => {
      const status = /** @type {{adapter?:{authority?:{business_id?:string,authority_id?:string,authority_epoch?:number}}}} */ (raw)
      const authority = status?.adapter?.authority
      if (!active || !authority || authority.business_id !== businessId) return
      const intent = consumeCloudSyncIntent(window.localStorage, { businessId,
        authorityId: authority.authority_id, authorityEpoch: authority.authority_epoch })
      if (intent?.kind === 'import') navigate('/settings')
      // The account task is already open here. Deferred work remains available.
    }).catch(() => {})
    return () => { active = false }
  }, [localOwner, businessId, navigate]);

  // Refresh always rechecks core local readiness and optional cloud recovery.
  const refreshAll = useCallback(async () => {
    await Promise.all([load(), loadCloudRecovery()]);
  }, [load, loadCloudRecovery]);

  // NEXT-04 Ready-to-trade rows (owner-visible panel below). canTrade is the
  // signed-in operator's pos.manage capability from the access context; the
  // sellable count reuses the verified catalogue read in load() and stays
  // null (unknown) whenever that read did not prove its scope. A load error
  // is passed through so unverified gates render as unknown, never passing.
  const readyToTradeRows = useMemo(() => buildReadyToTradeRows({
    readiness: localReadiness?.readiness ?? null,
    loadError: error || null,
    canTrade: canAccessCapability(access, 'pos.manage'),
    sellableProductCount,
  }), [access, error, localReadiness, sellableProductCount]);

  const latest = useMemo(() => new Map(rows.map((row) => [row.stage_key, row])), [rows]);
  const readComplete = readStatus?.complete === true;
  const completed = readComplete ? stages.filter(([key]) => latest.get(key)?.detected === true).length : 0;
  // A "next action" exists only when core readiness confirmed a blocker and
  // that blocker has a real local destination. Otherwise the button is omitted.
  const firstLocalBlocker = localReadiness?.blockers?.[0] || null;
  const nextLocalAction = firstLocalBlocker
    ? NEXT_LOCAL_ACTION[firstLocalBlocker.code] || { label: 'Review local service health', route: '/hpos/system-health' }
    : null;

  useEffect(() => {
    if (loading || !readComplete || completed !== stages.length) return undefined;
    const timer = setTimeout(() => navigate('/hpos/manage', { replace: true }), 3500);
    return () => clearTimeout(timer);
  }, [completed, loading, navigate, readComplete, stages.length]);

  const renderStage = ([key, title, description, route], index) => {
    const row = latest.get(key);
    const localVerification = localAuthority ? row?.verification_status : null;
    const done = readComplete && row?.detected === true && (!localAuthority || localVerification === 'verified');
    const completedAt = row?.completed_at ? new Date(row.completed_at) : null;
    const completedLabel = readComplete && completedAt && !Number.isNaN(completedAt.getTime())
      ? `Authoritative evidence completed ${completedAt.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.`
      : (done ? 'Evidence is present; completion time is not available from the source record.' : '');
    const evidenceLabel = readComplete && row?.evidence
      ? (row?.evidence || 'Checking configuration evidence…')
      : localAuthority
        ? 'This stage needs its own local evidence. Core service readiness does not confirm it.'
        : (row?.evidence ? `Last known evidence (not verified): ${row.evidence}` : 'Evidence unavailable until an online server read succeeds.');
    const statusLabel = done ? 'Detected'
      : localAuthority && localVerification === 'unavailable' ? 'Unavailable'
        : localAuthority && localVerification !== 'verified' ? 'Not verified'
          : readComplete ? 'Not detected' : 'Not verified';
    return <article key={key} className={done ? 'is-done' : ''}>
      <span className="hpos-setup-stage-number">{done ? <CheckCircle2 size={18} /> : String(index + 1).padStart(2, '0')}</span>
      <div><h2>{title}</h2><p><strong>How:</strong> {description}</p><small>{evidenceLabel}</small>{completedLabel && <small>{completedLabel}</small>}</div>
      <HposStatusBadge tone={done ? 'success' : 'warning'}>{statusLabel}</HposStatusBadge>
      <div className="hpos-setup-stage-actions"><HposButton icon={ExternalLink} onClick={() => navigate(route)}>{done ? 'Review' : 'Set up'}</HposButton></div>
    </article>;
  };

  const barStageByKey = useMemo(() => new Map(stages.map((stage) => [stage[0], stage])), [stages]);
  const readinessBlockerCodes = localReadiness?.blockers.map((blocker) => blocker.code) || [];
  const localServiceFaultCodes = ['authority_not_commissioned', 'authority_read_only', 'durable_storage_settings_required', 'authority_fenced', 'local_database_unavailable'];
  // Setup blockers are known only after the authenticated readiness query has
  // succeeded. Unknown future blockers stay visibly blocked instead of being
  // mistaken for a connected service with merely incomplete trading setup.
  const hasLocalServiceFault = readinessBlockerCodes.some((code) =>
    !['empty_catalogue', 'no_active_staff'].includes(code) || localServiceFaultCodes.includes(code)
  );
  const needsFirstProductOnly = readinessBlockerCodes.length === 1 && readinessBlockerCodes[0] === 'empty_catalogue';
  const localTradingSetupOnly = readinessBlockerCodes.length > 0 && readinessBlockerCodes.every((code) => ['empty_catalogue', 'no_active_staff'].includes(code));
  let barStageNumber = 0;

  return <div className="hpos-page-frame hpos-setup-readiness-page">
    <HposPageHero eyebrow="New venue setup" title={localBarMode ? 'Bar setup readiness' : 'Restaurant setup readiness'} description={localBarMode ? 'A focused path from empty till to safe first sale. Each stage advances only when the underlying setup evidence exists.' : 'An evidence-based 20-stage path from first configuration to a safe go-live. A stage only advances when the system detects its underlying setup data.'} actions={<HposButton icon={RefreshCw} onClick={refreshAll} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton>} />
    {localAuthority ? (
      <>
        {error && <HposNotice tone="error">
          <strong>{error}</strong>{' '}The local Bar service did not confirm readiness, so every setup stage stays unverified. Check the local service, then refresh.
          <div className="mt-2"><HposButton icon={RefreshCw} onClick={refreshAll} disabled={loading}>Refresh</HposButton></div>
        </HposNotice>}
        {localReadiness && <HposNotice tone={localReadiness.readiness.ready ? 'success' : 'warning'}>
          <strong>{localReadiness.readiness.ready
            ? 'Local Bar service connected.'
            : localReadiness.blockers.length === 1 && localReadiness.blockers[0].code === 'empty_catalogue'
              ? 'Local Bar service connected; your first product is still needed.'
              : 'Local Bar service connected; some trading checks still need attention.'}</strong>{' '}
          {localReadiness.readiness.ready
            ? 'Core service gates pass. This does not confirm full venue setup or hardware readiness; device tests, cash-up and full commissioning need their own evidence below.'
            : localReadiness.blockers.length === 1 && localReadiness.blockers[0].code === 'empty_catalogue'
              ? 'Add your first product before opening trade. This does not affect the local service, backup or recovery status.'
              : `The local service reported: ${localReadiness.blockers.map((blocker) => blocker.label).join(' ')} Trading remains gated until each item is resolved.`}
          {localReadiness.blockers.some((blocker) => blocker.code === 'empty_catalogue') && <div className="mt-2">
            <HposButton icon={ExternalLink} onClick={() => navigate('/hpos/menu')}>Add your first product</HposButton>
          </div>}
        </HposNotice>}
      </>
    ) : error && <HposNotice tone="error">{error}</HposNotice>}
    {localOwner && <HposNotice tone="warning">
      <strong>Optional cloud recovery.</strong>{' '}
      {cloudRecoveryProject.status === 'checking'
        ? 'Checking optional cloud recovery status. This does not block local setup; core readiness alone determines whether trading is allowed.'
        : cloudRecoveryProject.status === 'configured'
          ? 'A recovery project is configured, but that alone does not protect this Bar. Open Local Recovery to sign in, link the verified owner account and check for a confirmed recoverable point. Cloud recovery is optional and does not affect trading.'
          : cloudRecoveryProject.status === 'not_configured'
            ? `This Bar has no configured cloud recovery project and no confirmed cloud recovery point. ${cloudRecoveryProject.message} Cloud recovery is optional and does not affect trading; core readiness alone determines whether trading is allowed.`
            : cloudRecoveryProject.status === 'unavailable'
              ? 'Cloud recovery status unavailable. Cloud recovery is optional; local setup and trading continue based on core readiness only.'
              : 'Checking optional cloud recovery status. Local setup and trading are governed by core readiness.'}
      <div className="mt-2">
        <HposButton icon={ExternalLink} onClick={() => navigate(HPOS_LOCAL_RECOVERY_ROUTE)}>
          {cloudRecoveryProject.status === 'configured' ? 'Open Local Recovery' : 'Set up cloud recovery'}
        </HposButton>
        {cloudRecoveryProject.status !== 'configured' && nextLocalAction && <HposButton onClick={() => navigate(nextLocalAction.route)}>
          Continue local setup: {nextLocalAction.label}
        </HposButton>}
      </div>
    </HposNotice>}
    {localOwner && <BarCloudSyncSetupTask
      businessName={String(settings?.business_name || settings?.name || '')}
      key={scopeKey}
      businessId={businessId}
      ownerId={String(user?.id || '')}
      ownerAuthorized
      onImportLicence={() => navigate('/settings')}
    />}
    {!loading && readStatus && readStatus.complete !== true && !localAuthority && <HposNotice tone="warning">Setup evidence is not verified{readStatus.online === false ? ' because this POS is offline' : ''}. {readStatus.error || 'Reconnect and refresh before treating any stage as complete.'}</HposNotice>}
    {notice && <HposNotice>{notice}</HposNotice>}
    {!loading && readComplete && completed === stages.length && <HposNotice>All setup evidence is present. This readiness board will now retire from Manage.</HposNotice>}
    <section className="hpos-setup-summary"><div><ClipboardCheck size={24} /><span><small>{loading ? 'Checking setup evidence' : localAuthority && localReadiness ? (localReadiness.readiness.ready ? 'Local service verified' : 'Trade setup incomplete') : readComplete ? 'Setup complete' : 'Setup evidence not verified'}</small><strong>{loading ? '—' : readComplete ? `${completed} / ${stages.length}` : '—'}</strong></span></div><div><span className="hpos-setup-progress"><i style={{ width: `${readComplete ? (completed / stages.length) * 100 : 0}%` }} /></span><p>{loading ? (localAuthority ? 'Checking the local Bar service…' : 'Checking authoritative server evidence…') : localAuthority ? 'Verified local configuration checks are counted below. Device tests, saved sales, cash-up approvals and shift records remain unverified without their own proof.' : !readComplete ? 'Completion is blocked until authoritative server evidence is available.' : completed === stages.length ? 'All setup stages are confirmed.' : `${stages.length - completed} stage${stages.length - completed === 1 ? '' : 's'} still need manager confirmation.`}</p></div></section>
    {localOwner && <section aria-label="Ready to trade">
      <h2 className="hpos-setup-group-title">Ready to trade</h2>
      <p>Each trading gate shows its confirmed state. Unknown means this screen has not verified it yet — it is not a pass. Refresh after fixing a blocked gate.</p>
      {loading ? <p>Checking local readiness…</p> : <div className="hpos-setup-stage-list">
        {readyToTradeRows.map((row, index) => {
          const evidenceDate = row.evidenceAt ? new Date(row.evidenceAt) : null;
          const evidenceLabel = evidenceDate && Number.isFinite(evidenceDate.getTime())
            ? `Evidence ${evidenceDate.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.`
            : 'No evidence time available.';
          const stateLabel = row.state === 'pass' ? 'Pass' : row.state === 'blocked' ? 'Blocked' : 'Unknown';
          const stateTone = row.state === 'pass' ? 'success' : row.state === 'blocked' ? 'danger' : 'warning';
          const nextAction = row.nextAction;
          return <article key={row.key} className={row.state === 'pass' ? 'is-done' : ''}>
            <span className="hpos-setup-stage-number">{row.state === 'pass' ? <CheckCircle2 size={18} /> : String(index + 1).padStart(2, '0')}</span>
            <div>
              <h2>{row.label}</h2>
              <p>{row.reason}</p>
              <small>{evidenceLabel}</small>
              <small>{row.requiredForOperation ? 'Required for operation.' : 'Not required for operation.'} Capability: {row.capability || 'not specified'}.</small>
            </div>
            <HposStatusBadge tone={stateTone}>{stateLabel}</HposStatusBadge>
            <div className="hpos-setup-stage-actions">{nextAction && <HposButton icon={ExternalLink} onClick={() => navigate(nextAction.route)}>{nextAction.label}</HposButton>}</div>
          </article>;
        })}
      </div>}
    </section>}
    <section className="hpos-setup-stage-list" aria-busy={loading}>
      {localBarMode
        ? BAR_STAGE_GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h2 className="hpos-setup-group-title">{group.title}</h2>
              {group.keys.map((key) => {
                const stage = barStageByKey.get(key);
                if (!stage) return null;
                barStageNumber += 1;
                return renderStage(stage, barStageNumber - 1);
              })}
            </section>
          ))
        : stages.map((stage, index) => renderStage(stage, index))}
    </section>
  </div>;
}
