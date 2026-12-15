import './stdioGuard.js';
import dotenv from 'dotenv';
import { app, BrowserWindow, dialog, ipcMain, session, safeStorage } from 'electron';
import autoUpdaterPkg from 'electron-updater';
import fetch, { Headers, Request, Response } from 'cross-fetch';
import WebSocket from 'ws';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createHash, randomUUID } from 'crypto';
import { listLegacyCompanies, selectLegacyCompany, selectTrustedCompany, scopeCompanyRows, mergeCompanyRows } from './companyLogin.js';
import { printVerifiedLocalBarReceipt } from './bar-local/receiptPrinter.js';
import { createClient } from '@supabase/supabase-js';
import { normalizePosHardwareSettings } from '../shared/hardwareSettings.js';
import {
  buildCreatePosOrderPayloadV3,
  adaptLegacyPosOrderFinancialPayload,
  buildVoidPayload,
  buildReturnPayloadV3,
  buildFinalizeCashupPayloadV2,
  normalizePaymentBreakdown,
  validateProviderPaymentReferences
} from '../shared/payloads.js';
import {
  createQueueItem,
  isQueueItemReady,
  markItemSyncing,
  markItemSynced,
  markItemFailed,
  isNetworkError
} from '../shared/offlineQueue.js';
import { sanitizePosError } from '../shared/errors.js';
import {
  printEscPosReceipt,
  openCashDrawer as openCashDrawerHardware,
  testPosHardwareDevice,
  sendPaymentTerminalTotal
} from './hardware/posHardwareAdapter.js';
import { LOW_RESOURCE, getLowResourceConfig } from '../shared/lowResource.js';
import { buildPosTotals, normalizeMoney } from '../shared/totals.js';
import { isCommercialFeatureIncluded } from '../../../src/shared/commercialAccess.js';
import { isBarOnlyBusiness, isBarOnlyMode } from '../../../src/shared/propertyTypes.js';
import {
  appendFinancialJournalEvent,
  rebuildFinancialQueueFromJournal
} from './storage/financialJournal.js';
import { installLegacyBarLocalIpcFence, LegacyBarLocalRuntime } from './bar-local/runtime.js';
import {
  protectLegacyQueuePayload,
  resolveLegacyQueuePayload
} from './storage/secureQueueSecrets.js';
import { createLegacyMeshController } from './mesh/legacyMesh.js';

const { autoUpdater } = autoUpdaterPkg;
const LEGACY_POS_PRODUCT_ID = 'hospitality-pos';

// ── Offline Inventory Reservation Helpers ────────────────────────────────────
/** @returns {LegacyInventoryExpectedView[]} Expected inventory cache row reads; no validation is added. */
function readInventoryCache() { return /** @type {LegacyInventoryExpectedView[]} */ (readArrayCacheForCurrentLodge('inventory-items')); }
/** @returns {LegacyInventoryExpectedView[]} Expected menu cache row reads; no validation is added. */
function readMenuCache() { return /** @type {LegacyInventoryExpectedView[]} */ (readArrayCacheForCurrentLodge('pos-menu-items')); }
/** @param {unknown} rows */
function writeInventoryCache(rows) { writeCache('inventory-items', rows); }

/** @param {unknown} value */
function normalizeInventoryStockValue(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** @typedef {{id: string, name?: unknown, price?: unknown, unit?: unknown, inventory_item_id?: unknown, menu_item_id?: unknown, depletion_qty?: unknown, current_stock?: unknown, synced_current_stock?: unknown, [key: string]: unknown}} LegacyInventoryExpectedView */
/** @typedef {{inventory_item_id?: unknown, menu_item_id?: unknown, item_name?: unknown, depletion_qty?: unknown, quantity?: unknown, modifiers?: unknown, item_notes?: unknown}} LegacyInventoryOrderItemExpectedView */
/** Fields read from menu cache when building a mesh-imported display row; cache JSON is not validated. */
/** @typedef {{name?: unknown, price?: unknown, inventory_item_id?: unknown, depletion_qty?: unknown}} LegacyMeshMenuItemExpectedView */
/** @param {LegacyInventoryOrderItemExpectedView} item @returns {(LegacyInventoryExpectedView & {depletion_qty: number})|null} */
function resolveInventoryItemForOrderItem(item) {
  if (item.inventory_item_id) {
    const inv = readInventoryCache().find((i) => i.id === item.inventory_item_id);
    return inv ? { ...inv, depletion_qty: Number(item.depletion_qty) || 1 } : null;
  }
  const menuItems = readMenuCache();
  const menu = menuItems.find((m) => m.id === item.menu_item_id);
  if (menu?.inventory_item_id) {
    const inv = readInventoryCache().find((i) => i.id === menu.inventory_item_id);
    return inv ? { ...inv, depletion_qty: Number(item.depletion_qty) || Number(menu.depletion_qty) || 1 } : null;
  }
  const itemName = String(item.item_name || '').toLowerCase();
  const inv = readInventoryCache().find((i) => String(i.name || '').toLowerCase() === itemName);
  return inv ? { ...inv, depletion_qty: Number(item.depletion_qty) || 1 } : null;
}

/** @param {LegacyInventoryOrderItemExpectedView[]} [items] @returns {Map<string, number>} */
function buildOfflineInventoryUsage(items = []) {
  const usage = new Map();
  for (const item of items) {
    const inv = resolveInventoryItemForOrderItem(item);
    if (!inv) continue;
    const qty = Number(item.quantity) || 0;
    const used = qty * inv.depletion_qty;
    if (used === 0) continue;
    usage.set(inv.id, (usage.get(inv.id) || 0) + used);
  }
  return usage;
}

/** @param {LegacyInventoryOrderItemExpectedView[]} [items] @returns {{inventory_item_id: string, quantity: number}[]} */
function applyOfflinePosInventoryReservation(items = []) {
  const usage = buildOfflineInventoryUsage(items);
  if (usage.size === 0) return [];
  refreshLegacyInventoryProjection();
  return [...usage.entries()].map(([inventory_item_id, quantity]) => ({ inventory_item_id, quantity }));
}

/** @param {LegacyInventoryOrderItemExpectedView[]} [items] @returns {[string, number][]} */
function restoreOfflinePosInventoryReservation(items = []) {
  // Pending returns and voids are requests, not accepted stock movements.
  return [...buildOfflineInventoryUsage(items).entries()];
}

/** @param {LegacyInventoryExpectedView[]} [rows] @returns {(LegacyInventoryExpectedView & {synced_current_stock: number, current_stock: number, pending_pos_reservation: number, _pending_sync?: true, _sync_state?: 'pending'})[]} */
function applyQueuedLegacyInventoryReservations(rows = []) {
  const usage = new Map();
  for (const item of readSyncQueue()) {
    if (item?.functionName !== 'create_pos_order_v3' || item?.status === 'synced') continue;
    const payload = /** @type {LegacyQueuePayloadExpectedView|null|undefined} */ (item?.payload)?.payload || {};
    const orderUsage = buildOfflineInventoryUsage(payload.items || []);
    for (const [inventoryItemId, quantity] of orderUsage.entries()) {
      usage.set(inventoryItemId, (usage.get(inventoryItemId) || 0) + quantity);
    }
  }
  return (rows || []).map((item) => {
    const reserved = usage.get(item?.id) || 0;
    const syncedStock = normalizeInventoryStockValue(item.synced_current_stock ?? item.current_stock);
    return {
      ...item,
      synced_current_stock: syncedStock,
      current_stock: Math.max(0, syncedStock - reserved),
      pending_pos_reservation: reserved,
      ...(reserved ? { _pending_sync: true, _sync_state: 'pending' } : {})
    };
  });
}

function refreshLegacyInventoryProjection() {
  const projected = applyQueuedLegacyInventoryReservations(readInventoryCache());
  writeInventoryCache(projected);
  return projected;
}

// ── Cash-Up Summarizer (main-process authoritative) ────────────────────────
/**
 * Expected row reads in the cache-backed cash-up preview. The order cache is
 * not runtime-validated; these fields describe existing reads only.
 * @typedef {{payment_breakdown?: unknown, total?: unknown, status?: unknown, _pending_sync?: unknown, _sync_state?: unknown}} LegacyCashupOrderExpectedView
 * @typedef {{method?: unknown, type?: unknown, amount?: unknown}} LegacyCashupTenderInputExpectedView
 * @typedef {{method: string, amount: number}} LegacyCashupTenderSummaryReadView
 * @typedef {Record<string, unknown>} LegacyCashupTenderTotalsExpectedView
 */
/** @param {LegacyCashupOrderExpectedView} [order] @returns {LegacyCashupTenderSummaryReadView[]} */
function getOrderPaymentRows(order = {}) {
  const breakdown = /** @type {LegacyCashupTenderInputExpectedView[]} */ (Array.isArray(order.payment_breakdown) ? order.payment_breakdown
    : typeof order.payment_breakdown === 'string'
      ? (() => { try { return JSON.parse(order.payment_breakdown); } catch { return []; } })()
      : []);
  // A legacy payment_method label is not a recorded tender allocation. Keep
  // the row visible for reconciliation, but never turn the order total into
  // an invented cash/card amount in a cash-up preview.
  return breakdown
    .map((/** @type {LegacyCashupTenderInputExpectedView} */ row) => ({
      ...row,
      method: String(row?.method || row?.type || '').trim().toLowerCase(),
      amount: Number(row?.amount)
    }))
    .filter((row) => row.method && Number.isFinite(row.amount) && row.amount !== 0);
}

/** @param {LegacyCashupOrderExpectedView} [order] */
function hasRecordedPosTenderEnvelope(order = {}) {
  const rows = getOrderPaymentRows(order);
  const total = Number(order?.total);
  return rows.length > 0
    && Number.isFinite(total)
    && Math.abs(rows.reduce((sum, row) => sum + Number(row.amount), 0) - Math.abs(total)) <= 0.005;
}

/** @param {LegacyCashupOrderExpectedView[]} [orders] @param {{openingFloat?: number}} [options] */
function summarizeCashupOrders(orders = [], { openingFloat = 0 } = {}) {
  const completed = orders.filter((o) => o?.status === 'completed');
  const voided = orders.filter((o) => o?.status === 'voided');
  /** @type {Record<string, number>} */
  const byMethod = {};
  let grossSales = 0;
  let returnTotal = 0;
  let pendingCount = 0;
  let incompleteTenderCount = 0;

  for (const order of completed) {
    const total = normalizeMoney(order.total);
    const orderSign = total >= 0 ? 1 : -1;
    // A non-empty breakdown is not enough: a partial or unbalanced envelope
    // must not leak a partial cash/card amount into even a cache estimate.
    const paymentRows = hasRecordedPosTenderEnvelope(order) ? getOrderPaymentRows(order) : [];
    if (paymentRows.length === 0) incompleteTenderCount += 1;
    for (const payment of paymentRows) {
      const amount = Number(payment.amount || 0);
      const signedAmount = orderSign < 0 ? -Math.abs(amount) : Math.abs(amount);
      byMethod[payment.method] = normalizeMoney((byMethod[payment.method] || 0) + signedAmount);
    }
    if (total >= 0) grossSales = normalizeMoney(grossSales + total);
    else returnTotal = normalizeMoney(returnTotal + Math.abs(total));
    if (order._pending_sync || order._sync_state === 'pending') pendingCount += 1;
  }

  const netSales = normalizeMoney(completed.reduce((sum, o) => sum + normalizeMoney(o.total), 0));
  const cashSales = normalizeMoney(byMethod.cash || 0);
  return {
    orders_count: completed.length,
    void_count: voided.length,
    pending_count: pendingCount,
    gross_sales: grossSales,
    returns_total: returnTotal,
    net_sales: netSales,
    by_method: byMethod,
    source: 'cache',
    complete: false,
    financial_truth: 'cache_estimate',
    incomplete_tender_count: incompleteTenderCount,
    expected_cash_sales: cashSales,
    expected_cash_drawer: normalizeMoney(openingFloat + cashSales)
  };
}

/** @param {LegacyCashupTenderTotalsExpectedView} [expectedByMethod] @param {LegacyCashupTenderTotalsExpectedView} [countedByMethod] @param {number} [expectedCashDrawer] */
function computeCashupVariances(expectedByMethod = {}, countedByMethod = {}, expectedCashDrawer = 0) {
  /** @type {LegacyCashupTenderTotalsExpectedView} */
  const normalizedExpected = expectedByMethod && typeof expectedByMethod === 'object' ? expectedByMethod : {};
  /** @type {LegacyCashupTenderTotalsExpectedView} */
  const normalizedCounted = countedByMethod && typeof countedByMethod === 'object' ? countedByMethod : {};
  const methods = new Set([...Object.keys(normalizedExpected), ...Object.keys(normalizedCounted), 'cash']);
  /** @type {Record<string, number>} */
  const varianceByMethod = {};

  for (const method of methods) {
    const counted = normalizeMoney(normalizedCounted[method] || 0);
    const expected = method === 'cash'
      ? normalizeMoney(expectedCashDrawer)
      : normalizeMoney(normalizedExpected[method] || 0);
    varianceByMethod[method] = normalizeMoney(counted - expected);
  }

  const countedCash = Number(normalizedCounted.cash) || 0;
  const cashOverShort = normalizeMoney(countedCash - normalizeMoney(expectedCashDrawer));
  varianceByMethod.cash = cashOverShort;
  return { countedCash, cashOverShort, varianceByMethod };
}

// ── Offline Session Helpers ─────────────────────────────────────────────────
/** @typedef {{createdAt: string, email?: string|null, userId?: string|null, name?: string|null, role?: string, lodge_id: string, lodge_name?: string|null, allowed_outlet_ids?: string[], capability_overrides?: Record<string, unknown>|null, session_token?: unknown, session_access_token?: unknown, session_refresh_token?: unknown, session_expires_at?: string|number|null, boroko_session_token?: unknown, boroko_session_expires_at?: string|null, offline_password_hash: string, [key: string]: unknown}} LegacyTrustedSessionExpectedView */
function getTrustedSessionsPath() {
  return path.join(app.getPath('userData'), 'trusted-sessions.json');
}

/** @returns {LegacyTrustedSessionExpectedView[]} Expected persisted record reads; JSON is not validated here. */
function readTrustedSessions() {
  try { return JSON.parse(fs.readFileSync(getTrustedSessionsPath(), 'utf-8')); } catch { return []; }
}

/** @param {LegacyTrustedSessionExpectedView[]} sessions */
function writeTrustedSessions(sessions) {
  try { fs.writeFileSync(getTrustedSessionsPath(), JSON.stringify(sessions, null, 2), 'utf-8'); } catch {}
}

/** @param {unknown} value */
function protectSessionSecret(value) {
  if (!value) return null;
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return {
      encrypted: true,
      value: safeStorage.encryptString(String(value)).toString('base64')
    };
  } catch {
    return null;
  }
}

/** @param {unknown} value */
function resolveSessionSecret(value) {
  if (!value) return null;
  if (typeof value === 'string') return value; // Backward compatibility; rewritten after next online login.
  try {
    if ((/** @type {{encrypted?: unknown}} */ (value)).encrypted !== true || !safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(Buffer.from((/** @type {{value: string}} */ (value)).value, 'base64'));
  } catch {
    return null;
  }
}

/** @param {LegacyCurrentUserExpectedView & {lodge_id: string}} user @param {LegacyAuthSessionExpectedView|null} session @param {string} passwordHash @param {LegacyBorokoSessionExpectedView|null} [borokoSession] @param {LegacyBusinessClassificationExpectedView|null} [businessClassification] */
function buildTrustedSessionRecord(user, session, passwordHash, borokoSession = null, businessClassification = null) {
  const appSession = normalizeBorokoSession(borokoSession);
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    lodge_id: user.lodge_id,
    lodge_name: user.lodge_name || null,
    allowed_outlet_ids: user.allowed_outlet_ids || [],
    capability_overrides: user.capability_overrides || null,
    business_classification: businessClassification,
    session_token: null,
    session_access_token: protectSessionSecret(session?.access_token),
    session_refresh_token: protectSessionSecret(session?.refresh_token),
    session_expires_at: session?.expires_at || null,
    boroko_session_token: protectSessionSecret(appSession?.token),
    boroko_session_expires_at: appSession?.expires_at || null,
    offline_password_hash: passwordHash,
    createdAt: new Date().toISOString()
  };
}

/** @param {string} email @param {string} password @param {string|null} [lodgeId] */
function restoreTrustedSession(email, password, lodgeId = null) {
  const sessions = readTrustedSessions();
  const now = Date.now();
  const maxAge = 14 * 24 * 60 * 60 * 1000;
  const candidates = sessions.filter((s) => {
    if (now - new Date(s.createdAt).getTime() > maxAge) return false;
    return String(s.email || '').toLowerCase() === String(email || '').toLowerCase();
  });
  if (candidates.length === 0) return { user: null, code: 'no_session' };
  if (!password) return { user: null, code: 'password_required' };
  /** The selector's `ok` branch is emitted only with the matching record. */
  /** @type {LegacyTrustedSessionExpectedView} */
  let session;
  try {
    const bcrypt = require('bcryptjs');
    // The producer returns `code: 'ok'` only when it also returns a matching
    // session. It reads nullable lodge_name with `||`, so the persisted null
    // form remains accepted by this existing consumer.
    const selection = selectTrustedCompany(
      /** @type {Parameters<typeof selectTrustedCompany>[0]} */ (candidates),
      email,
      password,
      lodgeId,
      (value, hash) => bcrypt.compareSync(value, hash)
    );
    if (selection.code !== 'ok') return selection;
    session = /** @type {LegacyTrustedSessionExpectedView} */ (selection.session);
  } catch { return { user: null, code: 'verify_failed' }; }
  const restoredUser = {
    id: session.userId,
    email: session.email,
    name: session.name,
    role: session.role,
    status: 'active',
    lodge_id: session.lodge_id,
    lodge_name: session.lodge_name || null,
    allowed_outlet_ids: session.allowed_outlet_ids || [],
    capability_overrides: session.capability_overrides || null
  };
  const accessToken = resolveSessionSecret(session.session_access_token || session.session_token);
  const refreshToken = resolveSessionSecret(session.session_refresh_token);
  const authSession = accessToken || refreshToken
    ? {
        access_token: accessToken || '',
        refresh_token: refreshToken || '',
        expires_at: session.session_expires_at || null
      }
    : null;
  const borokoSession = normalizeBorokoSession({
    session_token: resolveSessionSecret(session.boroko_session_token),
    session_expires_at: session.boroko_session_expires_at
  });
  return { user: restoredUser, code: 'ok', authSession, borokoSession,
    businessClassification: session.business_classification || null };
}

/** @param {LegacyCurrentUserExpectedView & {lodge_id: string}} user @param {LegacyAuthSessionExpectedView|null} session @param {string} password @param {LegacyBorokoSessionExpectedView|null} [borokoSession] @param {LegacyBusinessClassificationExpectedView|null} [businessClassification] */
function saveTrustedSession(user, session, password, borokoSession = null, businessClassification = null) {
  try {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(password, 10);
    const sessions = readTrustedSessions().filter((s) => s.userId !== user.id);
    sessions.push(buildTrustedSessionRecord(user, session, hash, borokoSession, businessClassification));
    writeTrustedSessions(sessions);
  } catch {}
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const devLegacyRoot = path.resolve(__dirname, '..', '..');
const devWorkspaceRoot = path.resolve(devLegacyRoot, '..');
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const USER_SELECT = 'id, auth_user_id, name, email, role, status, lodge_id, allowed_outlet_ids, capability_overrides';

/** @param {string} filePath */
function readJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function loadEnvFiles() {
  const files = app.isPackaged
    ? [path.join(path.dirname(app.getPath('exe')), '.env')]
    : [
        path.join(devWorkspaceRoot, '.env'),
        path.join(devWorkspaceRoot, '.env.local'),
        path.join(devLegacyRoot, '.env'),
        path.join(devLegacyRoot, '.env.local')
      ];
  const merged = {};
  for (const filePath of files) {
    try {
      if (fs.existsSync(filePath)) Object.assign(merged, dotenv.parse(fs.readFileSync(filePath, 'utf-8')));
    } catch {}
  }
  for (const [key, value] of Object.entries(merged)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFiles();

function installFetchCompat() {
  if (typeof globalThis.fetch === 'undefined') globalThis.fetch = fetch;
  if (typeof globalThis.Headers === 'undefined') globalThis.Headers = Headers;
  if (typeof globalThis.Request === 'undefined') globalThis.Request = Request;
  if (typeof globalThis.Response === 'undefined') globalThis.Response = Response;
  if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = WebSocket;
}

installFetchCompat();

/** @type {InstanceType<typeof BrowserWindow>|null} */
let mainWindow = null;
/** @type {InstanceType<typeof BrowserWindow>|null} */
let customerDisplayWindow = null;
/** @type {InstanceType<typeof BrowserWindow>|null} */
let kitchenDisplayWindow = null;

/**
 * Values collected here are runtime state, including cache and RPC payloads.
 * This declaration describes fields already read and written below; it does
 * not validate external or persisted values.
 * @typedef {{id?: string|null, email?: string|null}} LegacyAuthUserInputExpectedView
 * @typedef {{access_token: string, refresh_token: string, expires_at?: string|number|null}} LegacyAuthSessionExpectedView
 * @typedef {{token: string, expires_at: string|null, session_type: string}} LegacyBorokoSessionExpectedView
 * @typedef {{token?: unknown, session_token?: unknown, expires_at?: string|null, session_expires_at?: string|null, session_type?: string}} LegacyBorokoSessionInputExpectedView
 * @typedef {{id?: string|null, auth_user_id?: string|null, name?: string|null, email?: string|null, role?: string, status?: string, lodge_id?: string|null, lodge_name?: string|null, allowed_outlet_ids?: string[], capability_overrides?: Record<string, unknown>|null, [key: string]: unknown}} LegacyCurrentUserExpectedView
 * @typedef {{url: string, key: string, source?: string, lowResource?: Partial<ReturnType<typeof getLowResourceConfig>> & Record<string, unknown>}} LegacySupabaseConfigExpectedView
 * @typedef {{running: boolean, peerCount: number, lastMergeAt: string|null, lastError: string}} LegacyMeshStatusExpectedView
 * @typedef {{supabase: import('@supabase/supabase-js').SupabaseClient|null, supabaseConfig: LegacySupabaseConfigExpectedView|null, authSession: LegacyAuthSessionExpectedView|null, borokoSession: LegacyBorokoSessionExpectedView|null, pendingBorokoSession: LegacyBorokoSessionExpectedView|null, isOnline: boolean, currentUser: LegacyCurrentUserExpectedView|null, lodgeId: string|null, cacheDir: string|null, syncInProgress: boolean, localConfig: LegacySupabaseConfigExpectedView|null, runtimeConfig: LegacySupabaseConfigExpectedView|null, lowResource: ReturnType<typeof getLowResourceConfig>, financialJournalHealthy: boolean, financialJournalError: string, meshStatus: LegacyMeshStatusExpectedView}} LegacyMainStateExpectedView
 */
/** @type {LegacyMainStateExpectedView} */
const state = {
  supabase: null,
  supabaseConfig: null,
  authSession: null,
  borokoSession: null,
  pendingBorokoSession: null,
  isOnline: false,
  currentUser: null,
  lodgeId: null,
  cacheDir: null,
  syncInProgress: false,
  localConfig: null,
  runtimeConfig: null,
  lowResource: getLowResourceConfig(),
  financialJournalHealthy: true,
  financialJournalError: '',
  meshStatus: { running: false, peerCount: 0, lastMergeAt: null, lastError: '' }
};
/** @type {ReturnType<typeof createLegacyMeshController>|null} */
let legacyMeshController = null;

/**
 * These views describe fields read from order payloads and entitlement cache/RPC
 * results. They do not validate values from those external sources.
 * @typedef {{method?: unknown}} LegacyBarTenderExpectedView
 * @typedef {{payment_breakdown?: unknown, payment_method?: unknown, tip_total?: unknown}} LegacyBarTenderBoundaryPayloadExpectedView
 * @typedef {{product_id?: string, commercial_package_key?: string, enterprise_addons?: unknown}} LegacyCommercialEntitlementExpectedView
 */
/** @param {LegacyBarTenderBoundaryPayloadExpectedView} [payload] */
async function enforceLegacyBarBaseTenderBoundary(payload = {}) {
  const settings = readObjectCacheForCurrentLodge('settings');
  if (!isBarOnlyMode(settings)) return;
  const breakdown = Array.isArray(payload.payment_breakdown) ? payload.payment_breakdown : [];
  const hasVoucher = String(payload.payment_method || '').toLowerCase() === 'voucher'
    || breakdown.some((tender) => String(tender?.method || '').toLowerCase() === 'voucher');
  const tip = payload.tip_total === null || payload.tip_total === undefined || payload.tip_total === '' ? 0 : Number(payload.tip_total);
  if (!Number.isFinite(tip)) throw new Error('Tip tender is invalid and has been blocked.');
  if (!hasVoucher && tip === 0) return;
  let entitlement = /** @type {LegacyCommercialEntitlementExpectedView|null} */ (readObjectCacheForCurrentLodge('trial_status'));
  if (state.isOnline && state.supabase && hasLodgeContext()) {
    try {
      const { data, error } = await state.supabase.rpc('get_lodge_entitlement', { p_lodge_id: requireLodgeContext() });
      if (!error && data && typeof data === 'object') {
        entitlement = /** @type {LegacyCommercialEntitlementExpectedView} */ (data);
      }
    } catch {}
  }
  const productId = entitlement?.product_id || null;
  const packageKey = entitlement?.commercial_package_key || null;
  const addonKeys = entitlement?.enterprise_addons || [];
  if (!productId || !packageKey) throw new Error('Bar POS commercial entitlement could not be verified. Tender is blocked until the package context is available.');
  if (hasVoucher && !isCommercialFeatureIncluded(productId, packageKey, 'vouchers', addonKeys)) {
    throw new Error('Voucher tender is not included in the current Bar POS commercial entitlement.');
  }
  if (tip !== 0 && !isCommercialFeatureIncluded(productId, packageKey, 'tips_payouts', addonKeys)) {
    throw new Error('Tip tender is not included in the current Bar POS commercial entitlement.');
  }
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'pos-config.json');
}

function readLocalConfig() {
  try {
    return JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8'));
  } catch { return null; }
}

/** @param {LegacySupabaseConfigExpectedView|null} config */
function writeLocalConfig(config) {
  try {
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf-8');
    state.localConfig = config;
  } catch {}
}

function readRuntimeConfig() {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'legacy-pos-runtime-config.json'),
        path.join(path.dirname(app.getPath('exe')), 'legacy-pos-runtime-config.json')
      ]
    : [
        path.join(devLegacyRoot, 'build', 'generated', 'legacy-pos-runtime-config.json')
      ];

  for (const filePath of candidates) {
    const config = readJsonFile(filePath);
    if (config?.supabaseUrl && config?.supabaseAnonKey) {
      return { url: config.supabaseUrl, key: config.supabaseAnonKey, source: 'runtime' };
    }
  }
  return null;
}

function readEnvConfig() {
  const url = process.env.VITE_SUPABASE_URL || '';
  const key = process.env.VITE_SUPABASE_KEY || '';
  return url && key ? { url, key, source: 'env' } : null;
}

/** @param {{url?: string, key?: string, supabaseUrl?: string, supabaseAnonKey?: string, source?: string}|null} config @param {string} [source] */
function normalizeSupabaseConfig(config, source = 'unknown') {
  const url = config?.url || config?.supabaseUrl || '';
  const key = config?.key || config?.supabaseAnonKey || '';
  return url && key ? { url, key, source: config?.source || source } : null;
}

/** @param {unknown} email */
function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** @param {unknown} value */
function normalizeUuid(value) {
  const id = String(value || '').trim().toLowerCase();
  return UUID_PATTERN.test(id) ? id : null;
}

/** @param {LegacyBorokoSessionInputExpectedView|null} [session] @returns {LegacyBorokoSessionExpectedView|null} */
function normalizeBorokoSession(session = null) {
  const token = String(session?.token || session?.session_token || '').trim();
  if (!token) return null;
  return {
    token,
    expires_at: session?.expires_at || session?.session_expires_at || null,
    session_type: session?.session_type || 'desktop'
  };
}

/** @param {LegacyBorokoSessionInputExpectedView|null} [session] */
function borokoSessionIsUsable(session = null) {
  const normalized = normalizeBorokoSession(session);
  if (!normalized?.token) return false;
  if (!normalized.expires_at) return true;
  const expiresAt = Date.parse(normalized.expires_at);
  return Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000;
}

/** @param {LegacyCurrentUserExpectedView|null} user @param {LegacyAuthUserInputExpectedView|null} [authUser] @returns {LegacyCurrentUserExpectedView|null} */
function normalizeUserProfile(user, authUser = null) {
  if (!user || typeof user !== 'object') return null;
  const {
    session_token: _sessionToken,
    session_expires_at: _sessionExpiresAt,
    session_refresh_token: _sessionRefreshToken,
    access_token: _accessToken,
    refresh_token: _refreshToken,
    password_hash: _passwordHash,
    offline_password_hash: _offlinePasswordHash,
    pin_hash: _pinHash,
    ...safeUser
  } = user;
  return {
    ...safeUser,
    id: normalizeUuid(user.id) || user.id || authUser?.id || null,
    auth_user_id: normalizeUuid(user.auth_user_id || authUser?.id),
    email: normalizeEmail(user.email || authUser?.email),
    role: String(user.role || '').trim().toLowerCase(),
    status: String(user.status || 'active').trim().toLowerCase(),
    lodge_id: normalizeUuid(user.lodge_id),
    lodge_name: user.lodge_name || user.company_name || null,
    allowed_outlet_ids: Array.isArray(user.allowed_outlet_ids) ? user.allowed_outlet_ids : []
  };
}

function hasLodgeContext() {
  return Boolean(normalizeUuid(state.lodgeId));
}

function requireLodgeContext() {
  if (!hasLodgeContext()) {
    throw new Error('This POS login is not linked to a lodge. Sign out, sign in again, or ask an administrator to link this staff profile.');
  }
  state.lodgeId = normalizeUuid(state.lodgeId);
  return state.lodgeId;
}

/** @typedef {{property_type?:unknown,business_type?:unknown,operating_profile?:unknown,commercial_package_key?:unknown,package_key?:unknown,product_family?:unknown,lodge_id?:unknown,product_id?:unknown,success?:unknown}} LegacyBusinessClassificationExpectedView */

/** @returns {Error & {code: 'BAR_LOCAL_AUTHORITY_REQUIRED'}} */
function legacyBarCloudAdmissionError() {
  const error = new Error('This business is classified for Bar-only operation. Cloud Bar sign-in and queue replay are disabled; its identity and queued work are preserved for an approved local transition and reconciliation.');
  error.code = 'BAR_LOCAL_AUTHORITY_REQUIRED';
  return error;
}

/**
 * Resolve Bar-only status from the trusted business profile before cloud login
 * completes. The settings profile is business scoped and membership metadata is
 * supplemental; an unavailable profile cannot authorize cloud Bar operation.
 * @param {string} lodgeId
 * @param {LegacyBusinessClassificationExpectedView|null} [membership]
 */
async function assertLegacyCloudBusinessAllowed(lodgeId, membership = null) {
  if (!normalizeUuid(lodgeId)) throw new Error('The selected business could not be verified. Cloud POS sign-in was stopped.');
  if (membership && isBarOnlyBusiness(membership)) throw legacyBarCloudAdmissionError();
  if (!state.supabase) throw new Error('The selected business type could not be verified. Connect before signing in to this company.');
  const { data, error } = await state.supabase.from('settings')
    .select('lodge_id,property_type,business_type,operating_profile')
    .eq('lodge_id', lodgeId)
    .maybeSingle();
  if (error || !data || typeof data !== 'object' || Array.isArray(data)
    || normalizeUuid(data.lodge_id) !== lodgeId) {
    throw new Error('The selected business operating profile could not be verified. Cloud POS sign-in and queue replay are paused; reconnect or contact support. No queued work was changed.');
  }
  const settingsClassification = {
    property_type: data.property_type,
    business_type: data.business_type,
    operating_profile: data.operating_profile,
    commercial_package_key: membership?.commercial_package_key,
    package_key: membership?.package_key,
    product_family: membership?.product_family,
    lodge_id: lodgeId
  };
  if (isBarOnlyBusiness(settingsClassification)) throw legacyBarCloudAdmissionError();
  if (![settingsClassification.property_type, settingsClassification.business_type].some((value) => typeof value === 'string' && value.trim())) {
    throw new Error('The selected business type is missing. Cloud POS sign-in and queue replay are paused until its profile can be verified.');
  }
  // Older POS settings can remain Restaurant-shaped after a standalone Bar
  // package was assigned. Check the authoritative entitlement for this exact
  // Bar product before cloud login, saved-session restore, queue replay or mesh.
  const { data: entitlementData, error: entitlementError } = await state.supabase.rpc('get_lodge_entitlement', {
    p_lodge_id: lodgeId,
    p_product_id: LEGACY_POS_PRODUCT_ID
  });
  if (entitlementError || !entitlementData || typeof entitlementData !== 'object' || Array.isArray(entitlementData)) {
    throw new Error('The business POS package could not be verified. Cloud sign-in and queue replay are paused; existing work was preserved.');
  }
  const entitlement = /** @type {LegacyBusinessClassificationExpectedView} */ (entitlementData);
  if (normalizeUuid(entitlement.lodge_id) !== lodgeId || entitlement.product_id !== LEGACY_POS_PRODUCT_ID || entitlement.success === false) {
    throw new Error('The business POS package response did not match this company. Cloud sign-in and queue replay are paused; existing work was preserved.');
  }
  const classification = { ...settingsClassification, ...entitlement };
  if (isBarOnlyBusiness(classification)) throw legacyBarCloudAdmissionError();
  return classification;
}

/** @param {string} lodgeId */
function readCompanySettingsForAdmission(lodgeId) {
  const normalizedId = normalizeUuid(lodgeId);
  if (!normalizedId || !state.cacheDir) return null;
  const companySettingsPath = path.join(state.cacheDir, 'companies', normalizedId, 'settings.json');
  let raw = readJsonFile(companySettingsPath, null);
  if (!raw) {
    const rootSettings = readJsonFile(path.join(state.cacheDir, 'settings.json'), null);
    const owner = Array.isArray(rootSettings) ? rootSettings[0] : rootSettings;
    if (normalizeUuid(owner?.lodge_id) !== normalizedId) return null;
    raw = rootSettings;
  }
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const view = /** @type {LegacyBusinessClassificationExpectedView} */ (row);
  if (view.lodge_id && normalizeUuid(view.lodge_id) !== normalizedId) return null;
  return view;
}

/** @param {LegacyCurrentUserExpectedView|null} user @param {LegacyBusinessClassificationExpectedView|null} [savedClassification] */
async function assertLegacyTrustedCloudBusinessAllowed(user, savedClassification = null) {
  const lodgeId = normalizeUuid(user?.lodge_id);
  // A password-unlocked trusted record is an offline recovery path. When the
  // host can reach Supabase, recheck the current business and exact POS
  // entitlement before admitting it; a fresh Bar-only denial must not fall
  // through to an older Restaurant-shaped cache.
  if (state.isOnline) {
    if (!lodgeId) throw new Error('The saved company could not be verified. Cloud POS sign-in and queue replay are paused.');
    await assertLegacyCloudBusinessAllowed(lodgeId);
    return;
  }
  const candidate = savedClassification || /** @type {LegacyBusinessClassificationExpectedView|null|undefined} */ (user?.business_classification);
  const sessionClassification = lodgeId && candidate && normalizeUuid(candidate.lodge_id) === lodgeId
    ? candidate
    : null;
  const cachedClassification = lodgeId ? readCompanySettingsForAdmission(lodgeId) : null;
  const cachedEntitlement = /** @type {LegacyBusinessClassificationExpectedView|null} */ (readCache('trial_status'));
  const matchingCachedEntitlement = cachedEntitlement
    && normalizeUuid(cachedEntitlement.lodge_id) === lodgeId
    && cachedEntitlement.product_id === LEGACY_POS_PRODUCT_ID
    ? cachedEntitlement
    : null;
  const classifications = [sessionClassification, cachedClassification, matchingCachedEntitlement]
    .filter((classification) => classification !== null);
  if (!classifications.length) {
    throw new Error('The saved company type cannot be verified offline. Connect to the internet to review its profile before restoring this cloud POS session. Queued work is preserved.');
  }
  // Either same-business source may carry a newer or older Bar-only marker.
  // Do not let one stale Restaurant-shaped copy mask a Bar identity in the
  // other copy during offline restore.
  const reportedTypes = classifications.flatMap((classification) => [classification.property_type, classification.business_type]);
  if (classifications.some((classification) => isBarOnlyBusiness(classification))
    || reportedTypes.some((value) => typeof value === 'string' && isBarOnlyBusiness({ property_type: value }))) {
    throw legacyBarCloudAdmissionError();
  }
  const propertyTypes = classifications
    .map((classification) => classification.property_type || classification.business_type)
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => String(value).trim().toLowerCase().replace(/[\s-]+/g, '_'));
  if (new Set(propertyTypes).size > 1) {
    throw new Error('The saved company profile changed and its type copies do not agree. Connect to review the same company before restoring cloud operations. Queued work is preserved.');
  }
  const classification = sessionClassification || cachedClassification;
  if (!classification) {
    throw new Error('The saved company type cannot be verified offline. Connect to the internet to review its profile before restoring this cloud POS session. Queued work is preserved.');
  }
  if (![classification.property_type, classification.business_type].some((value) => typeof value === 'string' && value.trim())) {
    throw new Error('The saved company type is missing. Connect before restoring this cloud POS session. Queued work is preserved.');
  }
}

/**
 * Reuse only the cached classification that was stored with this exact business session.
 * @param {unknown} lodgeId
 */
function readCurrentCloudBusinessClassification(lodgeId) {
  const normalizedLodgeId = normalizeUuid(lodgeId);
  if (!normalizedLodgeId) return null;
  const saved = readCache('current-session');
  const classification = saved?.business_classification;
  if (normalizeUuid(saved?.lodgeId) !== normalizedLodgeId
    || normalizeUuid(classification?.lodge_id) !== normalizedLodgeId) return null;
  return /** @type {LegacyBusinessClassificationExpectedView} */ (classification);
}

/** @param {'auth_user_id'|'id'|'email'} column @param {string|null} value @param {LegacyAuthUserInputExpectedView|null} authUser @param {string|null} lodgeId @returns {Promise<LegacyCurrentUserExpectedView|null>} */
async function lookupUserProfileBy(column, value, authUser, lodgeId) {
  if (!value) return null;
  if (!normalizeUuid(lodgeId)) return null;
  // The resolver checks this client before either private lookup runs; retain the existing dereference behavior.
  const supabase = /** @type {NonNullable<typeof state.supabase>} */ (state.supabase);
  let query = supabase.from('users').select(USER_SELECT).eq('lodge_id', lodgeId).limit(2);
  query = column === 'email' ? query.ilike('email', value) : query.eq(column, value);
  const { data, error } = await query.maybeSingle();
  if (error) return null;
  return normalizeUserProfile(data, authUser);
}

/** @param {{message?: unknown}|null} error */
function isMissingRpcError(error) {
  return /could not find the function|schema cache|function .* does not exist|pgrst202/i.test(String(error?.message || ''));
}

/** @param {LegacyAuthUserInputExpectedView|null} authUser @param {string|null} [lodgeId] @returns {Promise<LegacyCurrentUserExpectedView|null>} */
async function resolveCurrentUserProfileViaRpc(authUser, lodgeId = null) {
  // The resolver checks this client before either private lookup runs; retain the existing dereference behavior.
  const supabase = /** @type {NonNullable<typeof state.supabase>} */ (state.supabase);
  const { data, error } = await supabase.rpc('resolve_legacy_pos_staff_profile', {
    p_lodge_id: normalizeUuid(lodgeId)
  });
  if (error) {
    if (isMissingRpcError(error)) return null;
    throw new Error(error.message || 'Could not resolve the POS staff profile.');
  }
  const rows = Array.isArray(data) ? data : (data ? [data] : []);
  const row = rows[0] || null;
  const profile = normalizeUserProfile(row, authUser);
  const borokoSession = normalizeBorokoSession(row);
  if (profile && borokoSession?.token) state.pendingBorokoSession = borokoSession;
  return profile;
}

/** @param {LegacyAuthUserInputExpectedView|null} authUser @param {string|null} [selectedLodgeId] */
async function resolveCurrentUserProfile(authUser, selectedLodgeId = state.lodgeId) {
  if (!state.supabase || !authUser?.id) return null;
  state.pendingBorokoSession = null;
  const authId = normalizeUuid(authUser.id);
  const email = normalizeEmail(authUser.email);
  const profile =
    await resolveCurrentUserProfileViaRpc(authUser, selectedLodgeId) ||
    await lookupUserProfileBy('auth_user_id', authId, authUser, selectedLodgeId) ||
    await lookupUserProfileBy('id', authId, authUser, selectedLodgeId) ||
    await lookupUserProfileBy('email', email, authUser, selectedLodgeId);
  if (!profile) {
    throw new Error('Login succeeded, but this Supabase account is not linked to a Tsa Bonno staff profile.');
  }
  if (profile.status && !['active', 'enabled'].includes(profile.status)) {
    throw new Error(`This staff account is ${profile.status}. Ask an administrator to reactivate it.`);
  }
  if (!profile.lodge_id) {
    throw new Error('Login succeeded, but this staff profile is not linked to a lodge.');
  }
  if (normalizeUuid(selectedLodgeId) && profile.lodge_id !== normalizeUuid(selectedLodgeId)) {
    throw new Error('The staff profile does not belong to the selected company. Sign in again.');
  }
  return profile;
}

/** @param {LegacyCurrentUserExpectedView|null} profile @returns {Promise<LegacyBorokoSessionExpectedView|null>} */
async function issueLegacyBorokoSession(profile) {
  const pending = normalizeBorokoSession(state.pendingBorokoSession);
  state.pendingBorokoSession = null;
  if (borokoSessionIsUsable(pending)) return pending;
  if (!state.supabase || !profile?.lodge_id) return null;
  try {
    const { data, error } = await state.supabase.rpc('authenticate_user_from_supabase', {
      p_lodge_id: profile.lodge_id,
      p_session_type: 'desktop'
    });
    if (error) {
      if (isMissingRpcError(error)) return null;
      throw error;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.authenticated === false || row?.found === false) return null;
    return normalizeBorokoSession(row);
  } catch (error) {
    if (isMissingRpcError(error)) return null;
    throw new Error(error?.message || 'Could not issue Tsa Bonno app session.');
  }
}

/** @param {LegacyBorokoSessionInputExpectedView|null} session @returns {LegacyBorokoSessionExpectedView} */
function requireBorokoSession(session) {
  const normalized = normalizeBorokoSession(session);
  if (!normalized?.token) {
    throw new Error('Login succeeded, but the database did not issue a Tsa Bonno app session for this lodge. Apply the legacy POS app-session migration, then sign in again.');
  }
  return normalized;
}

function resolveSupabaseConfig() {
  const local = normalizeSupabaseConfig(state.localConfig || readLocalConfig(), 'local');
  if (local) return local;
  const runtime = normalizeSupabaseConfig(state.runtimeConfig || readRuntimeConfig(), 'runtime');
  if (runtime) return runtime;
  return readEnvConfig();
}

function buildSupabaseGlobalOptions() {
  const headers = {};
  if (state.borokoSession?.token) {
    headers['x-boroko-session'] = state.borokoSession.token;
    headers['x-boroko-session-token'] = state.borokoSession.token;
  }
  return Object.keys(headers).length > 0
    ? { fetch: globalThis.fetch, headers }
    : { fetch: globalThis.fetch };
}

/** @param {string} url @param {string} key */
function initSupabase(url, key) {
  if (!url || !key) return false;
  installFetchCompat();
  state.supabaseConfig = { url, key };
  state.supabase = createClient(url, key, {
    global: buildSupabaseGlobalOptions(),
    realtime: { transport: WebSocket },
    auth: { persistSession: false, autoRefreshToken: true }
  });
  state.isOnline = true;
  return true;
}

/** @param {{authSession?: LegacyAuthSessionExpectedView|null, borokoSession?: LegacyBorokoSessionInputExpectedView|null}} [context] */
async function applySupabaseContext({ authSession = state.authSession, borokoSession = state.borokoSession } = {}) {
  const config = state.supabaseConfig || resolveSupabaseConfig();
  if (!config?.url || !config?.key) return false;
  state.authSession = authSession || null;
  state.borokoSession = normalizeBorokoSession(borokoSession);
  initSupabase(config.url, config.key);
  if (state.authSession?.access_token && state.authSession?.refresh_token) {
    const { error } = await state.supabase.auth.setSession(state.authSession);
    if (error) throw new Error(error.message);
  }
  return true;
}

function getCacheDir() {
  const userDataPath = app.getPath('userData');
  const dir = path.join(userDataPath, 'pos-cache');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const COMPANY_REFERENCE_CACHES = new Set(['settings', 'outlets', 'pos-staff', 'pos-menu-items', 'pos-catalog-snapshots', 'rooms', 'bookings', 'pos-tables', 'pos-modifier-groups', 'pos-promotions', 'pos-floor-layout']);
const COMPANY_FINANCIAL_CACHES = new Set(['pos-orders', 'pos-cashups', 'pos-shifts', 'inventory-items', 'pos-tickets']);
/** @param {string} name @param {unknown} data */
function scopeCachedValue(name, data) {
  const companyId = normalizeUuid(state.lodgeId);
  if (!companyId || !COMPANY_FINANCIAL_CACHES.has(name)) return data;
  const owner = normalizeUuid(readJsonFile(path.join(state.cacheDir, 'settings.json'))?.lodge_id);
  return scopeCompanyRows(data, companyId, owner);
}
/** @param {string} name */
function referenceCachePath(name) {
  const companyId = normalizeUuid(state.lodgeId);
  if (!companyId || !COMPANY_REFERENCE_CACHES.has(name)) return path.join(state.cacheDir, `${name}.json`);
  const directory = path.join(state.cacheDir, 'companies', companyId);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${name}.json`);
  const legacy = path.join(state.cacheDir, `${name}.json`);
  const legacyOwner = readJsonFile(path.join(state.cacheDir, 'settings.json'));
  if (!fs.existsSync(file) && fs.existsSync(legacy) && normalizeUuid(legacyOwner?.lodge_id) === companyId) fs.copyFileSync(legacy, file);
  return file;
}

/** @param {string} lodgeId */
function assertCompanyQueueSafe(lodgeId) {
  const pending = readSyncQueue();
  if (!Array.isArray(pending)) throw new Error('The pending work store is invalid. Recover it before choosing a company.');
  if (pending.some((item) => item.status !== 'synced' && normalizeUuid(item.lodge_id || (/** @type {LegacyQueuePayloadExpectedView} */ (item.payload))?.lodge_id || (/** @type {LegacyQueuePayloadExpectedView} */ (item.payload))?.p_lodge_id || (/** @type {LegacyQueuePayloadExpectedView} */ (item.payload))?.payload?.lodge_id) !== lodgeId)) {
    throw new Error('This terminal has unresolved work for another company. Sign in to that company and resolve Sync before switching.');
  }
}

/** @param {string} name */
function readCache(name) {
  const filePath = referenceCachePath(name);
  const tmpPath = filePath + '.tmp';
  if (fs.existsSync(tmpPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(tmpPath, 'utf-8'));
      fs.renameSync(tmpPath, filePath);
      return scopeCachedValue(name, data);
    } catch { try { fs.unlinkSync(tmpPath); } catch {} }
  }
  try {
    return scopeCachedValue(name, JSON.parse(fs.readFileSync(filePath, 'utf-8')));
  } catch { return []; }
}

/** @param {{lodge_id?: unknown}|null|undefined} row @param {string|null} lodgeId @param {boolean} [strict] */
function cacheRowBelongsToLodge(row, lodgeId, strict = false) {
  if (!lodgeId) return true;
  const rowLodgeId = normalizeUuid(row?.lodge_id);
  if (!rowLodgeId) return !strict;
  return rowLodgeId === lodgeId;
}

/** @param {string} name @param {{strict?: boolean}} [options] @returns {Record<string, unknown>[]} Expected cache row reads; cache JSON is not validated. */
function readArrayCacheForCurrentLodge(name, { strict = true } = {}) {
  const rows = readCache(name);
  if (!Array.isArray(rows)) return [];
  const lodgeId = normalizeUuid(state.lodgeId);
  if (!lodgeId) return rows;
  return rows.filter((/** @type {Record<string, unknown>} */ row) => cacheRowBelongsToLodge(row, lodgeId, strict));
}

/** @param {string} name @param {{strict?: boolean}} [options] @returns {Record<string, unknown>|null} Expected object read; cache JSON is not validated. */
function readObjectCacheForCurrentLodge(name, { strict = true } = {}) {
  const cached = readCache(name);
  if (!cached || Array.isArray(cached) || typeof cached !== 'object') return null;
  const lodgeId = normalizeUuid(state.lodgeId);
  // readCache parses JSON; the checks above retain the existing object-only
  // behavior and leave the stored object otherwise unvalidated.
  return cacheRowBelongsToLodge(/** @type {Record<string, unknown>} */ (cached), lodgeId, strict)
    ? /** @type {Record<string, unknown>} */ (cached)
    : null;
}

function getLegacyTabScope() {
  /** @typedef {{operating_profile?: {commercial_package_key?: unknown}|null, [key: string]: unknown}} LegacyTabSettingsExpectedView */
  const settings = /** @type {LegacyTabSettingsExpectedView|null} */ (readObjectCacheForCurrentLodge('settings'));
  if (!settings) return { known: false, isBar: false };
  return {
    known: true,
    isBar: isBarOnlyMode(settings) || settings?.operating_profile?.commercial_package_key === 'bar_pos'
  };
}

/** @param {string} name @param {unknown} data */
function writeCache(name, data) {
  const filePath = referenceCachePath(name);
  if (normalizeUuid(state.lodgeId) && COMPANY_FINANCIAL_CACHES.has(name) && Array.isArray(data)) {
    const owner = normalizeUuid(readJsonFile(path.join(state.cacheDir, 'settings.json'))?.lodge_id);
    data = mergeCompanyRows(readJsonFile(filePath), data, state.lodgeId, owner);
  }
  const tmpPath = filePath + '.tmp';
  const financialCache = new Set([
    'sync-queue', 'pos-orders', 'pos-cashups', 'pos-shifts', 'inventory-items'
  ]).has(name);
  try {
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(data, null, 2), null, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch {}
    if (financialCache) throw new Error(`Could not durably save ${name}: ${e.message}`);
    console.warn(`[POS Cache] Could not save ${name}:`, e?.message || e);
  }
}

/** Existing JSONL/JSON queue producer shape. Persisted queue JSON remains unvalidated. */
/** @typedef {{lodge_id?: string|null, p_lodge_id?: string|null, payload?: {items?: LegacyInventoryOrderItemExpectedView[], [key: string]: unknown}, [key: string]: unknown}} LegacyQueuePayloadExpectedView */
/** @typedef {ReturnType<typeof createQueueItem> & {syncedAt?: string, lodge_id?: string|null, _mesh_imported?: boolean, _mesh_source_node_id?: unknown, _mesh_imported_at?: string}} LegacyQueueItemExpectedView */
/** @returns {LegacyQueueItemExpectedView[]} */
function readSyncQueue() { return readCache('sync-queue'); }
/** @param {LegacyQueueItemExpectedView[]} queue */
function writeSyncQueue(queue) { writeCache('sync-queue', queue); }

const FINANCIAL_QUEUE_TYPES = new Set([
  'pos_order', 'pos_return', 'pos_void', 'pos_cashup', 'pos_shift_open', 'pos_shift_close'
]);

/** @param {LegacyQueueItemExpectedView|null|undefined} item */
function isFinancialQueueItem(item) {
  return FINANCIAL_QUEUE_TYPES.has(item?.entityType);
}

function ensureFinancialJournalReady() {
  if (!state.financialJournalHealthy) {
    throw new Error(`Financial operations are locked because the local journal needs repair: ${state.financialJournalError}`);
  }
}

/** @param {LegacyQueueItemExpectedView} queueItem */
function enqueueLegacyQueueItem(queueItem) {
  const financial = isFinancialQueueItem(queueItem);
  if (financial) ensureFinancialJournalReady();
  const protectedItem = {
    ...queueItem,
    payload: protectLegacyQueuePayload(queueItem.payload)
  };
  if (financial) {
    appendFinancialJournalEvent(state.cacheDir, {
      event_type: 'queue_operation',
      queue_item_id: protectedItem.id,
      queue_item: protectedItem
    });
  }
  const queue = readSyncQueue();
  if (!queue.some((item) => item.id === protectedItem.id)) queue.push(protectedItem);
  writeSyncQueue(queue);
  return protectedItem;
}

/** @param {LegacyQueueItemExpectedView} item @param {Partial<LegacyQueueItemExpectedView>} patch */
function journalQueueState(item, patch) {
  if (!isFinancialQueueItem(item)) return;
  appendFinancialJournalEvent(state.cacheDir, {
    event_type: 'queue_state',
    queue_item_id: item.id,
    patch
  });
}

function recoverFinancialQueue() {
  try {
    const recovered = rebuildFinancialQueueFromJournal(state.cacheDir);
    const existing = readSyncQueue();
    const nonFinancial = existing.filter((item) => !isFinancialQueueItem(item));
    const byId = new Map(recovered.map((item) => [item.id, item]));
    for (const item of existing.filter(isFinancialQueueItem)) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    writeSyncQueue([...nonFinancial, ...byId.values()]);
    state.financialJournalHealthy = true;
    state.financialJournalError = '';
  } catch (error) {
    state.financialJournalHealthy = false;
    state.financialJournalError = error?.message || String(error);
    console.error('[Financial Journal] Recovery failed:', error);
  }
}

function getLegacyMeshSecret() {
  const settings = readCache('settings');
  /** @typedef {{lodge_mesh_secret?: unknown}} LegacyMeshSettingsExpectedView */
  const row = /** @type {LegacyMeshSettingsExpectedView|null|undefined} */ (Array.isArray(settings) ? settings[0] : settings);
  return String(row?.lodge_mesh_secret || '').trim();
}

/** @typedef {{id?: string, _queue_id?: string, _depends_on?: string|null, _legacy_entity_type?: string|null, _legacy_entity_id?: string|null, _mesh_source_node_id?: unknown, _mesh_imported_at?: string, table?: string, timestamp?: string, data?: {payload?: {id?: string, cashup_id?: string, items?: LegacyInventoryOrderItemExpectedView[], client_created_at?: string, total?: unknown, gross_total?: unknown, discount_total?: unknown, tax_rate?: unknown, tax_total?: unknown, tip_total?: unknown, [key: string]: unknown}, p_tab_id?: string, [key: string]: unknown}}} LegacyCanonicalMeshItemExpectedView */
/** @param {LegacyCanonicalMeshItemExpectedView} item */
function getLegacyMeshEntity(item = {}) {
  const payload = item.data?.payload || {};
  if (item.table === 'create_pos_order_v3') return { entityType: 'pos_order', entityId: payload.id };
  if (item.table === 'finalize_pos_shift_cashup_v2') return { entityType: 'pos_cashup', entityId: payload.cashup_id };
  if (item.table === 'upsert_pos_tab' || item.table === 'update_pos_tab_status') {
    return { entityType: 'pos_tab', entityId: payload.id || item.data?.p_tab_id };
  }
  if (item.table === 'upsert_pos_table') return { entityType: 'pos_table', entityId: payload.id };
  if (item.table === 'open_pos_shift_with_id') return { entityType: 'pos_shift_open', entityId: payload.id };
  if (item.table === 'close_pos_shift_with_id') return { entityType: 'pos_shift_close', entityId: payload.id };
  return {
    entityType: item._legacy_entity_type || 'pos_config',
    entityId: item._legacy_entity_id || payload.id || item.id || item._queue_id
  };
}

/** @param {LegacyCanonicalMeshItemExpectedView} item */
function cacheImportedLegacyMeshOperation(item = {}) {
  const payload = item.data?.payload || {};
  if (item.table === 'create_pos_order_v3' && payload.id) {
    const orders = /** @type {LegacyPosOrderExpectedView[]} */ (readCache('pos-orders'));
    if (!orders.some((row) => row?.id === payload.id)) {
      const menu = readMenuCache();
      const displayItems = (payload.items || []).map((line) => {
        const menuItem = /** @type {LegacyMeshMenuItemExpectedView} */ (menu.find((row) => row?.id === line.menu_item_id) || {});
        return {
          id: randomUUID(),
          order_id: payload.id,
          menu_item_id: line.menu_item_id,
          item_name: menuItem.name || 'Pending mesh sale item',
          quantity: Number(line.quantity || 0),
          unit_price: Number(menuItem.price || 0),
          subtotal: Number(line.quantity || 0) * Number(menuItem.price || 0),
          inventory_item_id: menuItem.inventory_item_id || null,
          depletion_qty: menuItem.depletion_qty || 1
        };
      });
      const totals = buildPosTotals(displayItems, payload);
      orders.unshift({
        ...payload,
        total: totals.total,
        gross_total: totals.gross_total,
        discount_total: totals.discount_total,
        tax_total: totals.tax_total,
        status: 'pending',
        created_at: payload.client_created_at || item.timestamp || new Date().toISOString(),
        _pending_sync: true,
        _sync_state: 'pending',
        _mesh_imported: true,
        _mesh_source_node_id: item._mesh_source_node_id,
        pos_order_items: displayItems
      });
      writeCache('pos-orders', orders);
    }
  }
}

/** @param {LegacyCanonicalMeshItemExpectedView[]} [items] */
function importLegacyMeshItems(items = []) {
  const existing = readSyncQueue();
  const existingIds = new Set(existing.map((item) => item.id));
  let imported = 0;
  for (const item of items) {
    if (!item?._queue_id || existingIds.has(item._queue_id)) continue;
    if (item._depends_on && !existingIds.has(item._depends_on)) continue;
    const { entityType, entityId } = getLegacyMeshEntity(item);
    enqueueLegacyQueueItem({
      id: item._queue_id,
      type: 'rpc',
      functionName: item.table,
      payload: item.data,
      status: 'pending',
      createdAt: item.timestamp || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      attempts: 0,
      lastError: null,
      dependsOn: item._depends_on || null,
      entityType,
      entityId,
      _mesh_imported: true,
      _mesh_source_node_id: item._mesh_source_node_id,
      _mesh_imported_at: item._mesh_imported_at
    });
    existingIds.add(item._queue_id);
    cacheImportedLegacyMeshOperation(item);
    imported++;
  }
  if (imported > 0) refreshLegacyInventoryProjection();
  return imported;
}

function startLegacyMesh() {
  if (legacyMeshController || !state.cacheDir) return;
  legacyMeshController = createLegacyMeshController({
    cacheDir: state.cacheDir,
    getLodgeId: () => state.lodgeId,
    getMeshSecret: getLegacyMeshSecret,
    isCloudBusinessAdmitted: async () => {
      const runtime = legacyBarLocalRuntime;
      if (!runtime || runtime.cloudStartupDeferred || runtime.status().authority_mode === 'bar_local') return false;
      const lodgeId = normalizeUuid(state.lodgeId);
      if (!lodgeId || normalizeUuid(state.currentUser?.lodge_id) !== lodgeId || !state.supabase) return false;
      try {
        await assertLegacyCloudBusinessAllowed(lodgeId, readCurrentCloudBusinessClassification(lodgeId));
        return true;
      } catch {
        return false;
      }
    },
    readQueue: readSyncQueue,
    importCanonicalItems: importLegacyMeshItems,
    onStatus: (status) => {
      state.meshStatus = status;
    }
  });
  legacyMeshController.start();
}

// ── GitHub Release Updates ─────────────────────────────────────────────────
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

const UPDATE_STARTUP_DELAY_MS = 8000;
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const HEALTH_REPORT_INTERVAL_MS = 15 * 60 * 1000;
let autoUpdaterStarted = false;
let updateCheckInterval = null;
let healthReportInterval = null;

/** @typedef {{phase: string, currentVersion: string, version: string|null, releaseName: string, releaseDate: string, releaseNotes: string, progress: {percent: number, transferred: number, total: number, bytesPerSecond: number}|null, error: string}} LegacyUpdateStateExpectedView */
/** @typedef {LegacyUpdateStateExpectedView & {safety?: {blocked: boolean, blockers: string[], pendingCount: number, failedCount: number, openShiftCount: number, openTabCount: number, unfinalizedCashupCount: number}, message?: string}} LegacyUpdateEventExpectedView */

/** @type {LegacyUpdateStateExpectedView} */
const updateState = {
  phase: 'idle',
  currentVersion: app.getVersion(),
  version: null,
  releaseName: '',
  releaseDate: '',
  releaseNotes: '',
  progress: null,
  error: ''
};

/** @typedef {{note?: unknown, text?: unknown, name?: unknown}} LegacyReleaseNoteExpectedView */
/** @param {unknown} notes */
function normalizeReleaseNotes(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.trim();
  if (Array.isArray(notes)) {
    return notes
      .map((/** @type {unknown} */ entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (!entry || typeof entry !== 'object') return '';
        return String((/** @type {LegacyReleaseNoteExpectedView} */ (entry)).note || (/** @type {LegacyReleaseNoteExpectedView} */ (entry)).text || (/** @type {LegacyReleaseNoteExpectedView} */ (entry)).name || '').trim();
      })
      .filter(Boolean)
      .join('\n\n')
      .trim();
  }
  if (typeof notes === 'object') return String((/** @type {LegacyReleaseNoteExpectedView} */ (notes)).note || (/** @type {LegacyReleaseNoteExpectedView} */ (notes)).text || (/** @type {LegacyReleaseNoteExpectedView} */ (notes)).name || '').trim();
  return String(notes).trim();
}

/** @param {unknown} error */
function formatUpdateError(error) {
  const message = String((/** @type {{message?: unknown}|null|undefined} */ (error))?.message || error || '').trim();
  const lower = message.toLowerCase();
  if (
    lower.includes('err_cert_authority_invalid') ||
    lower.includes('self signed certificate') ||
    lower.includes('unable to verify') ||
    lower.includes('certificate')
  ) {
    return 'Update check could not verify the GitHub certificate. On older POS Windows machines, install current Windows root certificates or check whether antivirus/proxy SSL inspection is replacing GitHub certificates, then try again.';
  }
  return message || 'Could not check for updates.';
}

/** @param {Partial<LegacyUpdateStateExpectedView>} [patch] @returns {LegacyUpdateStateExpectedView} */
function setUpdateState(patch = {}) {
  Object.assign(updateState, patch);
  updateState.currentVersion = app.getVersion();
  return { ...updateState };
}

/** @param {'pos:update-available'|'pos:update-not-available'|'pos:update-progress'|'pos:update-ready'|'pos:update-error'} channel @param {LegacyUpdateEventExpectedView} payload */
function broadcastUpdate(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

/** @typedef {{id?: string, status?: unknown, _pending_sync?: unknown, shift_id?: string}} LegacyUpdateSafetyRecordExpectedView */
function getUpdateInstallSafety() {
  const queue = Array.isArray(readSyncQueue()) ? readSyncQueue() : [];
  const pendingItems = queue.filter((/** @type {LegacyQueueItemExpectedView} */ item) => ['pending', 'syncing'].includes(item.status));
  const failedItems = queue.filter((/** @type {LegacyQueueItemExpectedView} */ item) => ['failed', 'manual_review_required'].includes(item.status));
  const openShifts = (Array.isArray(readCache('pos-shifts')) ? readCache('pos-shifts') : [])
    .filter((/** @type {LegacyUpdateSafetyRecordExpectedView} */ shift) => String(shift?.status || '').toLowerCase() === 'open');
  const openTabs = (Array.isArray(readCache('pos-tabs')) ? readCache('pos-tabs') : [])
    .filter((/** @type {LegacyUpdateSafetyRecordExpectedView} */ tab) => ['open', 'running', 'ready', 'delivered'].includes(String(tab?.status || '').toLowerCase()));
  const unfinalizedCashups = openShifts.filter((shift) =>
    !(readCache('pos-cashups') || []).some((/** @type {LegacyUpdateSafetyRecordExpectedView} */ cashup) =>
      cashup?.shift_id === shift.id && !cashup?._pending_sync
    )
  );
  const blockers = [];

  if (pendingItems.length > 0) blockers.push(`${pendingItems.length} pending sync item(s)`);
  if (failedItems.length > 0) blockers.push(`${failedItems.length} failed/manual review sync item(s)`);
  if (openShifts.length > 0) blockers.push(`${openShifts.length} open shift(s)`);
  if (openTabs.length > 0) blockers.push(`${openTabs.length} open table/tab(s)`);
  if (unfinalizedCashups.length > 0) blockers.push(`${unfinalizedCashups.length} unfinalized cash-up(s)`);

  return {
    blocked: blockers.length > 0,
    blockers,
    pendingCount: pendingItems.length,
    failedCount: failedItems.length,
    openShiftCount: openShifts.length,
    openTabCount: openTabs.length,
    unfinalizedCashupCount: unfinalizedCashups.length
  };
}

function getLegacyPosDeviceId() {
  try {
    const source = app?.getPath?.('userData') || 'boroko-legacy-pos';
    return `legacy-${createHash('sha256').update(String(source)).digest('hex').slice(0, 24)}`;
  } catch {
    return 'legacy-pos-unknown';
  }
}

function getCachedLegacyCatalog(outletId = null) {
  const rows = readCache('pos-catalog-snapshots');
  return (Array.isArray(rows) ? rows : []).find((row) =>
    row?.success === true &&
    row?.snapshot_id &&
    (row?.outlet_id || null) === (outletId || null)
  ) || null;
}

async function getActiveLegacyCatalog(outletId = null) {
  if (!state.isOnline || !state.supabase) {
    const cached = getCachedLegacyCatalog(outletId);
    if (cached) return cached;
    throw new Error('No catalog snapshot is available offline. Connect and publish the POS catalog first.');
  }
  const { data, error } = await state.supabase.rpc('get_active_pos_catalog_snapshot', {
    p_lodge_id: requireLodgeContext(),
    p_outlet_id: outletId || null
  });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error(data?.error || 'No active POS catalog is available.');
  const rows = readCache('pos-catalog-snapshots');
  writeCache('pos-catalog-snapshots', [
    data,
    ...(Array.isArray(rows) ? rows : []).filter((row) =>
      (row?.outlet_id || null) !== (outletId || null)
    )
  ]);
  return data;
}

async function publishLegacyCatalog(outletId = null) {
  if (!state.isOnline || !state.supabase) {
    throw new Error('Catalog publication requires an internet connection.');
  }
  const { data, error } = await state.supabase.rpc('publish_pos_catalog_snapshot', {
    p_lodge_id: requireLodgeContext(),
    p_outlet_id: outletId || null
  });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error(data?.error || 'Could not publish the POS catalog.');
  return getActiveLegacyCatalog(outletId);
}

async function publishAllLegacyCatalogs() {
  const targets = new Set([null]);
  for (const outlet of readCache('outlets') || []) {
    if (outlet?.id) targets.add(outlet.id);
  }
  for (const outletId of targets) {
    await publishLegacyCatalog(outletId);
  }
}

function getLastSuccessfulPosSyncAt(queue = []) {
  let max = 0;
  for (const item of queue) {
    if (item?.status !== 'synced') continue;
    const time = new Date(item.updatedAt || item.syncedAt || item.createdAt || 0).getTime();
    if (Number.isFinite(time) && time > max) max = time;
  }
  return max ? new Date(max).toISOString() : null;
}

function getLegacyPosFaultTypes(queue = []) {
  return [...new Set(queue
    .filter((item) => ['failed', 'manual_review_required'].includes(item.status))
    .map((item) => item.entityType || item.functionName || 'sync_failure')
    .filter(Boolean))]
    .slice(0, 10);
}

async function publishLegacyPosDeviceHealth() {
  if (!state.isOnline || !state.supabase || !state.lodgeId) return { success: false, skipped: true };
  const queue = Array.isArray(readSyncQueue()) ? readSyncQueue() : [];
  const pendingCount = queue.filter((item) => ['pending', 'syncing'].includes(item.status)).length;
  const failedItems = queue.filter((item) => ['failed', 'manual_review_required'].includes(item.status));
  const failedCount = failedItems.length;
  const safety = getUpdateInstallSafety();
  const reconciliationState = failedCount > 0 ? 'mismatch' : pendingCount > 0 ? 'unverifiable' : 'clear';
  try {
    const { data, error } = await state.supabase.rpc('upsert_device_health', {
      p_lodge_id: state.lodgeId,
      p_device_id: getLegacyPosDeviceId(),
      p_client_type: 'legacy_pos',
      p_pending_queue_count: pendingCount,
      p_failed_queue_count: failedCount,
      p_unresolved_local_count: failedCount,
      p_replay_auth_ready: true,
      p_last_successful_sync_at: getLastSuccessfulPosSyncAt(queue),
      p_reconciliation_state: reconciliationState,
      p_top_fault_types: getLegacyPosFaultTypes(queue),
      p_raw_summary: {
        appVersion: app.getVersion(),
        pendingCount,
        failedCount,
        openShiftCount: safety.openShiftCount,
        blockers: safety.blockers,
        lowResource: state.lowResource
      }
    });
    if (error) throw error;
    if (data?.success === false) throw new Error(data.error || 'Could not publish POS health');
    return { success: true };
  } catch (error) {
    console.warn('[POS Health] publish failed:', error?.message || error);
    return { success: false, error: error?.message || String(error) };
  }
}

async function gatePosUpdateCheck() {
  if (!state.supabase || !state.isOnline) return true;
  try {
    const { data, error } = await state.supabase.rpc('app_check_product_update_availability', {
      p_product_id: LEGACY_POS_PRODUCT_ID,
      p_current_version: app.getVersion(),
      p_device_id: getLegacyPosDeviceId()
    });
    if (error) throw error;
    if (data?.update_available === false) {
      setUpdateState({ phase: 'uptodate', version: data.latest_version || app.getVersion(), error: '', progress: null });
      return false;
    }
    return data?.update_available !== false;
  } catch (error) {
    console.warn('[POS Updater] Command Central gate failed, allowing fallback:', error?.message || error);
    return true;
  }
}

async function checkForPosUpdates() {
  if (!app.isPackaged) {
    const devState = setUpdateState({ phase: 'dev', error: '', progress: null });
    return { success: true, updateAvailable: false, dev: true, state: devState };
  }
  if (!state.isOnline) {
    const offlineState = setUpdateState({
      phase: 'offline',
      error: 'Connect to the internet before checking for updates.',
      progress: null
    });
    return { success: false, offline: true, error: offlineState.error, state: offlineState };
  }
  try {
    setUpdateState({ phase: 'checking', error: '', progress: null });
    const allowed = await gatePosUpdateCheck();
    if (!allowed) {
      return { success: true, updateAvailable: false, gated: true, state: { ...updateState } };
    }
    const result = await autoUpdater.checkForUpdates();
    /** @type {Partial<import('builder-util-runtime').UpdateInfo>} */
    const info = result?.updateInfo || {};
    const latestVersion = info.version || null;
    const updateAvailable = Boolean(latestVersion && latestVersion !== app.getVersion());
    return {
      success: true,
      updateAvailable,
      latestVersion,
      releaseName: info.releaseName || '',
      releaseDate: info.releaseDate || '',
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      state: { ...updateState }
    };
  } catch (error) {
    const next = setUpdateState({
      phase: 'error',
      error: formatUpdateError(error),
      progress: null
    });
    return { success: false, error: next.error, state: next };
  }
}

function setupAutoUpdater() {
  if (autoUpdaterStarted) return;
  autoUpdaterStarted = true;

  autoUpdater.on('update-available', (/** @type {import('builder-util-runtime').UpdateInfo} */ info) => {
    const payload = setUpdateState({
      phase: 'available',
      version: info.version,
      releaseName: info.releaseName || '',
      releaseDate: info.releaseDate || '',
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      progress: null,
      error: ''
    });
    broadcastUpdate('pos:update-available', payload);
  });

  autoUpdater.on('update-not-available', (/** @type {import('builder-util-runtime').UpdateInfo} */ info) => {
    const payload = setUpdateState({
      phase: 'uptodate',
      version: info?.version || app.getVersion(),
      releaseName: '',
      releaseDate: '',
      releaseNotes: '',
      progress: null,
      error: ''
    });
    broadcastUpdate('pos:update-not-available', payload);
  });

  autoUpdater.on('download-progress', (/** @type {import('builder-util-runtime').ProgressInfo} */ progress) => {
    const progressPayload = {
      percent: Math.round(progress.percent || 0),
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond
    };
    const payload = setUpdateState({
      phase: 'downloading',
      progress: progressPayload,
      error: ''
    });
    broadcastUpdate('pos:update-progress', payload);
  });

  autoUpdater.on('update-downloaded', (info) => {
    const payload = setUpdateState({
      phase: 'ready',
      version: info.version || updateState.version,
      releaseName: info.releaseName || updateState.releaseName,
      releaseDate: info.releaseDate || updateState.releaseDate,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes) || updateState.releaseNotes,
      error: ''
    });
    broadcastUpdate('pos:update-ready', { ...payload, safety: getUpdateInstallSafety() });
  });

  autoUpdater.on('error', (error) => {
    const payload = setUpdateState({
      phase: 'error',
      error: formatUpdateError(error),
      progress: null
    });
    broadcastUpdate('pos:update-error', { ...payload, message: payload.error });
  });

  if (!app.isPackaged) return;

  setTimeout(() => {
    if (state.isOnline) {
      publishLegacyPosDeviceHealth().catch(() => {});
      checkForPosUpdates().catch(() => {});
    }
  }, UPDATE_STARTUP_DELAY_MS);
  updateCheckInterval = setInterval(() => {
    if (state.isOnline) checkForPosUpdates().catch(() => {});
  }, UPDATE_CHECK_INTERVAL_MS);
  healthReportInterval = setInterval(() => {
    if (state.isOnline) publishLegacyPosDeviceHealth().catch(() => {});
  }, HEALTH_REPORT_INTERVAL_MS);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280, height: 800, minWidth: 1024, minHeight: 600,
    title: 'Tsa Bonno POS Legacy',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (customerDisplayWindow) { customerDisplayWindow.close(); customerDisplayWindow = null; }
    if (kitchenDisplayWindow) { kitchenDisplayWindow.close(); kitchenDisplayWindow = null; }
  });
  return mainWindow;
}

function createDisplayWindow(route, title) {
  const existing = route === 'customer' ? customerDisplayWindow : kitchenDisplayWindow;
  if (existing && !existing.isDestroyed()) { existing.focus(); return existing; }
  const win = new BrowserWindow({
    width: 1024, height: 768, title,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/#/${route}`);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: `/${route}` });
  }
  if (route === 'customer') customerDisplayWindow = win;
  else kitchenDisplayWindow = win;
  win.on('closed', () => {
    if (route === 'customer') customerDisplayWindow = null;
    else kitchenDisplayWindow = null;
  });
  return win;
}

/** Expected row reads from the existing cache and RPC producers; no validation is added. */
/** @typedef {{id?: string, status?: unknown, _pending_sync?: unknown, _sync_state?: unknown, outlet_id?: string|null, total?: unknown, payment_method?: unknown, payment_breakdown?: unknown, items?: LegacyInventoryOrderItemExpectedView[], [key: string]: unknown}} LegacyPosOrderExpectedView */
/** @typedef {{id?: string, _pending_sync?: unknown, _sync_state?: unknown, [key: string]: unknown}} LegacyPosCashupExpectedView */
/** @typedef {{id?: string, _pending_sync?: unknown, _sync_state?: unknown, [key: string]: unknown}} LegacyPosTicketExpectedView */
/** @param {string} orderId @param {Record<string, unknown>} patch */
function patchLocalOrderState(orderId, patch) {
  const cached = /** @type {LegacyPosOrderExpectedView[]} */ (readCache('pos-orders'));
  const idx = cached.findIndex((o) => o.id === orderId);
  if (idx < 0) return false;
  cached[idx] = { ...cached[idx], ...patch };
  writeCache('pos-orders', cached);
  return true;
}

/** @param {string} cashupId @param {Record<string, unknown>} patch */
function patchLocalCashupState(cashupId, patch) {
  const cached = /** @type {LegacyPosCashupExpectedView[]} */ (readCache('pos-cashups'));
  const idx = cached.findIndex((c) => c.id === cashupId);
  if (idx < 0) return false;
  cached[idx] = { ...cached[idx], ...patch };
  writeCache('pos-cashups', cached);
  return true;
}

/** @param {string} ticketId @param {Record<string, unknown>} patch */
function patchLocalTicketState(ticketId, patch) {
  const cached = /** @type {LegacyPosTicketExpectedView[]} */ (readCache('pos-tickets'));
  const idx = cached.findIndex((t) => t.id === ticketId);
  if (idx < 0) return false;
  cached[idx] = { ...cached[idx], ...patch };
  writeCache('pos-tickets', cached);
  return true;
}

/** @param {LegacyPosOrderExpectedView[]} [remoteRows] @param {LegacyPosOrderExpectedView[]} [localRows] @returns {LegacyPosOrderExpectedView[]} */
function mergeOrders(remoteRows = [], localRows = []) {
  const remoteIds = new Set((remoteRows || []).map((r) => r?.id).filter(Boolean));
  const pendingLocal = (localRows || []).filter(
    (r) => r?._pending_sync || ['pending', 'failed', 'manual_review_required'].includes(String(r?._sync_state || ''))
  ).filter((r) => r?.id && !remoteIds.has(r.id));
  return [...pendingLocal, ...(remoteRows || [])];
}

/** @param {LegacyPosOrderExpectedView[]} rows @param {string[]|null} outletFilter */
function applyOutletFilter(rows, outletFilter) {
  if (outletFilter === null) return rows;
  if (!Array.isArray(outletFilter) || outletFilter.length === 0) return [];
  return (rows || []).filter((r) => !r.outlet_id || outletFilter.includes(r.outlet_id));
}

function getUserOutletFilter() {
  const user = state.currentUser;
  if (!user) return [];
  const role = String(user.role || '').toLowerCase();
  if (['manager', 'admin', 'super_admin', 'administrator', 'superadmin'].includes(role)) return null;
  return Array.isArray(user.allowed_outlet_ids) ? user.allowed_outlet_ids : [];
}

async function refreshRemoteOrders() {
  if (!state.isOnline || !state.supabase || !hasLodgeContext()) return;
  try {
    const { data } = await state.supabase
      .from('pos_orders')
      .select('id, room_id, booking_id, walk_in_name, total, gross_total, discount_total, tax_rate, tax_total, tip_total, notes, payment_method, payment_breakdown, outlet_id, service_mode, table_name, tab_name, waiter_name, cashier_id, cashier_name, shift_id, ticket_status, status, created_at, pos_order_items(*), outlets(name)')
      .eq('lodge_id', requireLodgeContext())
      .order('created_at', { ascending: false })
      .limit(state.lowResource.ordersLimit);
    if (data) writeCache('pos-orders', mergeOrders(data, readCache('pos-orders')));
  } catch {}
}

/** @param {LegacyPosOrderExpectedView} order @param {LegacyInventoryOrderItemExpectedView[]} [items] */
function appendPrepTickets(order, items = []) {
  const positiveItems = (items || []).filter((item) => (Number(item.quantity) || 0) > 0);
  if (positiveItems.length === 0) return;
  const tickets = readCache('pos-tickets');
  tickets.unshift({
    id: `ticket-${order.id || randomUUID()}`,
    order_id: order.id,
    lodge_id: normalizeUuid(state.lodgeId),
    table_name: order.table_name || null,
    tab_name: order.tab_name || null,
    waiter_name: order.waiter_name || null,
    room_id: order.room_id || null,
    notes: order.notes || null,
    status: 'new',
    items: positiveItems.map((item) => ({
      item_name: item.item_name,
      quantity: item.quantity,
      modifiers: item.modifiers || [],
      item_notes: item.item_notes || null
    })),
    created_at: new Date().toISOString()
  });
  writeCache('pos-tickets', tickets);
}

/** @param {LegacyPosOrderExpectedView} [order] */
function isCashOrder(order = {}) {
  if (String(order.payment_method || '').toLowerCase() === 'cash') return true;
  const payments = Array.isArray(order.payment_breakdown) ? order.payment_breakdown : [];
  return payments.some((p) => String(p.method || '').toLowerCase() === 'cash' && Number(p.amount || 0) > 0);
}

/** @param {unknown} error */
function formatAuthLoginError(error) {
  const message = String((/** @type {{message?: unknown}|null|undefined} */ (error))?.message || 'Login failed.');
  if (/email not confirmed/i.test(message)) {
    return 'This staff email is not confirmed in Supabase Auth. Reset this staff member password in Tsa Bonno desktop or Command Central, then try again.';
  }
  return message;
}

/** @type {LegacyBarLocalRuntime|null} */
let legacyBarLocalRuntime = null;

/**
 * IPC handlers use the current runtime only after registration initializes it.
 * The later startup replacement also assigns a runtime instance, never null.
 * @returns {LegacyBarLocalRuntime}
 */
function currentLegacyBarLocalRuntime() {
  return /** @type {LegacyBarLocalRuntime} */ (legacyBarLocalRuntime);
}

function registerIpcHandlers() {
  legacyBarLocalRuntime ||= new LegacyBarLocalRuntime({ userDataPath: app.getPath('userData'), safeStorage });
  installLegacyBarLocalIpcFence(ipcMain, legacyBarLocalRuntime);
  ipcMain.handle('pos:bar-local:get-status', () => currentLegacyBarLocalRuntime().status());
  ipcMain.handle('pos:bar-local:reconnect-server', async (_event, request) => {
    const result = await currentLegacyBarLocalRuntime().reconnectServer(request);
    try { app.relaunch(); app.exit(0); } catch (error) { console.error('Replacement connection saved; restart required:', error.message); }
    return result;
  });
  ipcMain.handle('pos:bar-local:select-cloud-workspace', () => {
    const result = currentLegacyBarLocalRuntime().selectCloudWorkspace();
    if (result.restart_required) { try { app.relaunch(); app.exit(0); } catch (error) { console.error('Workspace restart required:', error.message); } }
    return result;
  });
  ipcMain.handle('pos:bar-local:pair-device', async (_event, request) => {
    try { return await currentLegacyBarLocalRuntime().pairDevice(request); }
    finally {
      if (currentLegacyBarLocalRuntime().status().authority_mode === 'bar_local') {
        currentLegacyBarLocalRuntime().restartRequired = true;
        try { app.relaunch(); app.exit(0); } catch (error) { console.error('Local pairing committed; restart required:', error.message); }
      }
    }
  });
  ipcMain.handle('pos:bar-local:resume-provisioning', async () => {
    try { return await currentLegacyBarLocalRuntime().resumeProvisioning(); }
    finally {
      if (currentLegacyBarLocalRuntime().status().authority_mode === 'bar_local') {
        currentLegacyBarLocalRuntime().restartRequired = true;
        try { app.relaunch(); app.exit(0); } catch (error) { console.error('Workspace restart required:', error.message); }
      }
    }
  });
  ipcMain.handle('pos:bar-local:login', (_event, staffId, pin) => currentLegacyBarLocalRuntime().login(staffId, pin));
  ipcMain.handle('pos:bar-local:logout', () => currentLegacyBarLocalRuntime().logout());
  ipcMain.handle('pos:bar-local:start-pairing', (_event, request) => currentLegacyBarLocalRuntime().startPairing(request));
  ipcMain.handle('pos:bar-local:admin-status', () => currentLegacyBarLocalRuntime().adminStatus());
  ipcMain.handle('pos:bar-local:admin-export-device-journal', async (event, request = {}) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const selection = await dialog.showSaveDialog(window, {
      title: 'Save signed Bar till journal',
      defaultPath: 'bar-till-journal.json',
      filters: [{ name: 'Signed Bar till journal', extensions: ['json'] }]
    });
    if (selection.canceled || !selection.filePath) return { canceled: true };
    return currentLegacyBarLocalRuntime().saveSignedDeviceJournalBundle(request?.reason, selection.filePath);
  });
  ipcMain.handle('pos:bar-local:admin-export-recovery-operations', async (event, request = {}) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const selection = await dialog.showSaveDialog(window, {
      title: 'Save encrypted Bar recovery operations to the recovery kit',
      defaultPath: 'bar-recovery-operations-v2.json',
      filters: [{ name: 'Encrypted Bar recovery operations', extensions: ['json'] }]
    });
    if (selection.canceled || !selection.filePath) return { canceled: true };
    return currentLegacyBarLocalRuntime().saveEncryptedRecoveryOperationsBundle(request?.reason, selection.filePath, {
      candidate_id: request?.candidate_id,
      recovery_key_bundle: request?.recovery_key_bundle,
      recovery_key_passphrase: request?.recovery_key_passphrase
    });
  });
  ipcMain.handle('pos:bar-local:admin-backups', () => currentLegacyBarLocalRuntime().adminBackups());
  ipcMain.handle('pos:bar-local:admin-run-backup', (_event, request) => currentLegacyBarLocalRuntime().adminRunBackup(request));
  ipcMain.handle('pos:bar-local:admin-verify-backup', (_event, request) => currentLegacyBarLocalRuntime().adminVerifyBackup(request));
  ipcMain.handle('pos:bar-local:admin-restore-drill', (_event, request) => currentLegacyBarLocalRuntime().adminRestoreDrill(request));
  ipcMain.handle('pos:bar-local:admin-replication-status', () => currentLegacyBarLocalRuntime().adminReplicationStatus());
  ipcMain.handle('pos:bar-local:admin-set-durability', (_event, request) => currentLegacyBarLocalRuntime().adminSetDurability(request));
  ipcMain.handle('pos:bar-local:admin-switchover', (_event, request) => currentLegacyBarLocalRuntime().adminSwitchover(request));
  ipcMain.handle('pos:bar-local:admin-update-status', () => currentLegacyBarLocalRuntime().adminUpdateStatus());
  ipcMain.handle('pos:bar-local:admin-cloud-sync-status', () => currentLegacyBarLocalRuntime().adminCloudSyncStatus());
  ipcMain.handle('pos:bar-local:admin-cloud-sync-config', (_event, request) => currentLegacyBarLocalRuntime().adminCloudSyncConfig(request));
  ipcMain.handle('pos:bar-local:admin-cloud-sync-run', (_event, request) => currentLegacyBarLocalRuntime().adminCloudSyncRun(request));
  ipcMain.handle('pos:bar-local:query', (_event, name, filters) => currentLegacyBarLocalRuntime().query(name, filters));
  ipcMain.handle('pos:bar-local:display-write', async (_event, snapshot) => {
    const result = await currentLegacyBarLocalRuntime().writeCustomerDisplay(snapshot);
    if (result?.success === true && customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      // Invalidate the renderer's view. The local display re-reads the
      // authenticated authority rather than trusting the IPC preview payload.
      customerDisplayWindow.webContents.send('display:update', null);
    }
    return result;
  });
  ipcMain.handle('pos:bar-local:events', (_event, after, limit) => currentLegacyBarLocalRuntime().events(after, limit));
  ipcMain.handle('pos:bar-local:request-approval', (_event, command, payload, pin, options) => currentLegacyBarLocalRuntime().requestApproval(command, payload, pin, options));
  ipcMain.handle('pos:bar-local:command', (_event, command, payload, options) => currentLegacyBarLocalRuntime().command(command, payload, options));
  ipcMain.handle('pos:bar-local:retry', (_event, operationId) => currentLegacyBarLocalRuntime().retry(operationId));
    ipcMain.handle('pos:bar-local:get-open-intents', () => currentLegacyBarLocalRuntime().getOpenIntents());
  ipcMain.handle('pos:bar-local:get-operation', (_event, operationId) => currentLegacyBarLocalRuntime().getOperation(operationId));
  ipcMain.handle('pos:bar-local:resolve-operation', (_event, operationId) => currentLegacyBarLocalRuntime().resolve(operationId));
  ipcMain.handle('pos:bar-local:refresh-readiness', () => currentLegacyBarLocalRuntime().refreshReadiness());
  ipcMain.handle('pos:bar-local:print-receipt', async (_event, saleId) => {
    return printVerifiedLocalBarReceipt({
      runtime: currentLegacyBarLocalRuntime(),
      saleId,
      printer: printEscPosReceipt
    });
  });
  // ── Auth ───────────────────────────────────────────────────────────────────
  ipcMain.handle('pos:auth-login', async (_event, { email, password, lodgeId = null }) => {
    if (!state.supabase) throw new Error('Supabase not configured');
    if (state.currentUser) throw new Error('Sign out before choosing another company.');
    if (state.syncInProgress) throw new Error('Wait for Sync to finish before signing in to a company.');
    state.lodgeId = null;
    state.pendingBorokoSession = null;
    await applySupabaseContext({ authSession: null, borokoSession: null });
    const { data, error } = await state.supabase.auth.signInWithPassword({ email: normalizeEmail(email), password });
    if (error) throw new Error(formatAuthLoginError(error));
    const companies = await listLegacyCompanies(state.supabase, normalizeUuid);
    const selection = selectLegacyCompany(companies, lodgeId, normalizeUuid);
    if (selection.code === 'company_selection_required') return selection;
    assertCompanyQueueSafe(selection.lodgeId);
    let businessClassification;
    try {
      const membership = companies.find((company) => company.lodge_id === selection.lodgeId) || null;
      businessClassification = await assertLegacyCloudBusinessAllowed(selection.lodgeId, membership);
    } catch (error) {
      await state.supabase.auth.signOut().catch(() => {});
      throw error;
    }
    const userData = await resolveCurrentUserProfile(data.user, selection.lodgeId);
    const borokoSession = requireBorokoSession(await issueLegacyBorokoSession(userData));
    await applySupabaseContext({ authSession: data.session, borokoSession });
    state.currentUser = userData;
    state.lodgeId = userData.lodge_id;
    writeCache('current-session', { user: state.currentUser, lodgeId: state.lodgeId, session: data.session,
      borokoSession: state.borokoSession, business_classification: businessClassification, savedAt: new Date().toISOString() });
    // Profile resolution rejects a missing lodge ID; the earlier state assignment also preserves its existing throw behavior.
    saveTrustedSession(/** @type {LegacyCurrentUserExpectedView & {lodge_id: string}} */ (userData), data.session, password, state.borokoSession, businessClassification);
    publishLegacyPosDeviceHealth().catch(() => {});
    return { user: state.currentUser, lodgeId: state.lodgeId };
  });

  ipcMain.handle('pos:auth-restore', async (_event, credentials) => {
    if (credentials?.email && state.currentUser) throw new Error('Sign out before choosing another company.');
    const saved = readCache('current-session');
    if (!credentials?.email && saved?.session?.access_token && state.supabase) {
      try {
        await applySupabaseContext({ authSession: saved.session, borokoSession: saved.borokoSession });
        {
          const { data: authData } = await state.supabase.auth.getUser().catch(() => ({ data: null }));
          const authUser = authData?.user || saved.session?.user || saved.user;
          const userData = await resolveCurrentUserProfile(authUser, saved.lodgeId || saved.user?.lodge_id);
          const businessClassification = await assertLegacyCloudBusinessAllowed(
            userData.lodge_id,
            readCurrentCloudBusinessClassification(userData.lodge_id));
          assertCompanyQueueSafe(userData.lodge_id);
          const borokoSession = requireBorokoSession(await issueLegacyBorokoSession(userData) || state.borokoSession);
          await applySupabaseContext({ authSession: saved.session, borokoSession });
          state.currentUser = userData;
          state.lodgeId = userData.lodge_id;
          writeCache('current-session', { user: state.currentUser, lodgeId: state.lodgeId, session: saved.session,
            borokoSession: state.borokoSession, business_classification: businessClassification, savedAt: new Date().toISOString() });
          publishLegacyPosDeviceHealth().catch(() => {});
          return { user: state.currentUser, lodgeId: state.lodgeId };
        }
      } catch (error) {
        if (error?.code === 'BAR_LOCAL_AUTHORITY_REQUIRED' || /business operating profile could not be verified|business type is missing/i.test(String(error?.message || ''))) {
          await state.supabase.auth.signOut().catch(() => {});
        }
      }
    }
    if (credentials?.email && credentials?.password) {
      const selectedLodgeId = credentials.lodgeId == null ? null : normalizeUuid(credentials.lodgeId);
      if (credentials.lodgeId && !selectedLodgeId) throw new Error('Select a valid company.');
      const result = restoreTrustedSession(credentials.email, credentials.password, selectedLodgeId);
      if (result.code === 'company_selection_required') return result;
      if (result.code === 'ok' && result.user) {
        await assertLegacyTrustedCloudBusinessAllowed(result.user, result.businessClassification || null);
        assertCompanyQueueSafe(result.user.lodge_id);
        state.currentUser = result.user;
        state.lodgeId = result.user.lodge_id;
        if (result.authSession || result.borokoSession) {
          await applySupabaseContext({ authSession: result.authSession, borokoSession: result.borokoSession }).catch(() => {});
        }
        writeCache('current-session', { user: state.currentUser, lodgeId: state.lodgeId,
          session: result.authSession || null, borokoSession: state.borokoSession,
          business_classification: result.businessClassification || null, savedAt: new Date().toISOString() });
        publishLegacyPosDeviceHealth().catch(() => {});
        return { user: state.currentUser, lodgeId: state.lodgeId };
      }
      if (result.code === 'wrong_password') throw new Error('Wrong password.');
      if (result.code === 'no_session') throw new Error('No saved session found. Please connect to the internet to sign in.');
    }
    state.currentUser = null;
    state.lodgeId = null;
    state.authSession = null;
    state.borokoSession = null;
    state.pendingBorokoSession = null;
    writeCache('current-session', null);
    return null;
  });

  ipcMain.handle('pos:auth-has-trusted-session', async (_event, email) => {
    if (!email) return false;
    const sessions = readTrustedSessions();
    const now = Date.now();
    const maxAge = 14 * 24 * 60 * 60 * 1000;
    return sessions.some((s) => {
      if (now - new Date(s.createdAt).getTime() > maxAge) return false;
      return String(s.email || '').toLowerCase() === String(email || '').toLowerCase();
    });
  });

  ipcMain.handle('pos:auth-logout', async () => {
    if (state.supabase) await state.supabase.auth.signOut().catch(() => {});
    state.currentUser = null;
    state.lodgeId = null;
    state.authSession = null;
    state.borokoSession = null;
    state.pendingBorokoSession = null;
    if (state.supabaseConfig?.url && state.supabaseConfig?.key) initSupabase(state.supabaseConfig.url, state.supabaseConfig.key);
    writeCache('current-session', null);
    return true;
  });

  ipcMain.handle('pos:config', async () => {
    state.localConfig = readLocalConfig();
    state.runtimeConfig = readRuntimeConfig();
    const resolved = resolveSupabaseConfig();
    const url = resolved?.url || '';
    const key = resolved?.key || '';
    return {
      url,
      key: key ? '***' : '',
      configured: Boolean(url && key),
      source: resolved?.source || null,
      localConfigExists: Boolean(state.localConfig?.url && state.localConfig?.key),
      runtimeConfigExists: Boolean(state.runtimeConfig?.url && state.runtimeConfig?.key)
    };
  });

  ipcMain.handle('pos:save-config', async (_event, { url, key }) => {
    if (!url || !key) throw new Error('Supabase URL and anon key are required.');
    writeLocalConfig({ url, key });
    initSupabase(url, key);
    return { success: true };
  });

  ipcMain.handle('pos:go-online', async () => { state.isOnline = true; return true; });
  ipcMain.handle('pos:go-offline', async () => { state.isOnline = false; return true; });
  ipcMain.handle('pos:get-is-online', () => state.isOnline);

  // ── Menu Items ─────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-menu-items', async () => {
    const outletFilter = getUserOutletFilter();
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      const { data, error } = await state.supabase
        .from('pos_menu_items')
        .select('id, name, category, price, is_available, barcode, inventory_item_id, depletion_qty, outlet_id, template_kind, lodge_id, created_at, updated_at')
        .eq('lodge_id', lodgeId).order('category').order('name').limit(state.lowResource.menuLimit);
      if (error) throw new Error(error.message);
      if (data && data.length > 0) {
        writeCache('pos-menu-items', data || []);
        return applyOutletFilter(data || [], outletFilter);
      }
      const cached = readMenuCache();
      if (cached && cached.length > 0) return applyOutletFilter(cached, outletFilter);
      return [];
    }
    return applyOutletFilter(readMenuCache(), outletFilter);
  });

  ipcMain.handle('pos:get-menu-item-by-id', async (_event, id) => {
    if (!id) return null;
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_menu_items').select('*')
        .eq('id', id).eq('lodge_id', requireLodgeContext()).single();
      if (error) throw error;
      return data || null;
    }
    return readMenuCache().find((item) => item.id === id) || null;
  });

  ipcMain.handle('pos:create-menu-item', async (_event, data) => {
    const lodgeId = requireLodgeContext();
    const itemId = data.id || randomUUID();
    const payload = { id: itemId, lodge_id: lodgeId, name: data.name, category: data.category || 'Other', price: Number(data.price) || 0, is_available: data.is_available !== false, barcode: data.barcode || null, inventory_item_id: data.inventory_item_id || null, depletion_qty: data.inventory_item_id ? Number(data.depletion_qty) || 1 : null, outlet_id: data.outlet_id || null };

    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('create_pos_menu_item', { payload });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not create POS menu item');
        await publishLegacyCatalog(payload.outlet_id || null);
        return { success: true, id: result?.id };
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineRpcMutation('create_pos_menu_item', { payload }, 'pos_menu_item', itemId, {
            cacheName: 'pos-menu-items',
            localPatch: { id: itemId, ...data, lodge_id: lodgeId, _pending_sync: true, _sync_state: 'pending', _insert: true }
          });
        }
        throw rpcError;
      }
    }
    return queueOfflineRpcMutation('create_pos_menu_item', { payload }, 'pos_menu_item', itemId, {
      cacheName: 'pos-menu-items',
      localPatch: { id: itemId, ...data, lodge_id: lodgeId, _pending_sync: true, _sync_state: 'pending', _insert: true }
    });
  });

  ipcMain.handle('pos:update-menu-item', async (_event, id, data) => {
    const lodgeId = requireLodgeContext();
    const update = { name: data.name, category: data.category, price: Number(data.price), is_available: data.is_available, barcode: data.barcode || null, inventory_item_id: data.inventory_item_id || null, depletion_qty: data.inventory_item_id ? Number(data.depletion_qty) || 1 : null, ...(data.outlet_id !== undefined ? { outlet_id: data.outlet_id || null } : {}) };
    const rpcArgs = { p_id: id, p_lodge_id: lodgeId, payload: update };

    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('update_pos_menu_item', rpcArgs);
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not update POS menu item');
        await publishAllLegacyCatalogs();
        return { success: true };
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineRpcMutation('update_pos_menu_item', rpcArgs, 'pos_menu_item', id, {
            cacheName: 'pos-menu-items',
            localPatch: { id, ...update, _pending_sync: true, _sync_state: 'pending', _updateKey: id }
          });
        }
        throw rpcError;
      }
    }
    return queueOfflineRpcMutation('update_pos_menu_item', rpcArgs, 'pos_menu_item', id, {
      cacheName: 'pos-menu-items',
      localPatch: { id, ...update, _pending_sync: true, _sync_state: 'pending', _updateKey: id }
    });
  });

  ipcMain.handle('pos:delete-menu-item', async (_event, id) => {
    const lodgeId = requireLodgeContext();
    const rpcArgs = { p_id: id, p_lodge_id: lodgeId };
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('delete_pos_menu_item', rpcArgs);
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not delete POS menu item');
        await publishAllLegacyCatalogs();
        return { success: true };
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineRpcMutation('delete_pos_menu_item', rpcArgs, 'pos_menu_item', id, {
            cacheName: 'pos-menu-items',
            localPatch: { id, is_available: false, _pending_sync: true, _sync_state: 'pending', _updateKey: id }
          });
        }
        throw rpcError;
      }
    }
    return queueOfflineRpcMutation('delete_pos_menu_item', rpcArgs, 'pos_menu_item', id, {
      cacheName: 'pos-menu-items',
      localPatch: { id, is_available: false, _pending_sync: true, _sync_state: 'pending', _updateKey: id }
    });
  });

  ipcMain.handle('pos:set-bar-pack-template', async (_event, data) => {
    const lodgeId = requireLodgeContext();
    const payload = { lodge_id: lodgeId, inventory_item_id: data.inventory_item_id, pack_size: Number(data.pack_size), enabled: data.enabled === true };

    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('set_bar_pos_pack_template', { payload });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not update Bar POS template');
        await publishAllLegacyCatalogs();
        return { success: true };
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineRpcMutation('set_bar_pos_pack_template', { payload }, 'pos_menu_item', 'bar-pack');
        }
        throw rpcError;
      }
    }
    return queueOfflineRpcMutation('set_bar_pos_pack_template', { payload }, 'pos_menu_item', 'bar-pack');
  });

  /** @param {string} functionName @param {Record<string, unknown>} rpcArgs @param {string} entityType @param {string} entityId @param {{dependsOn?: string|null, localPatch?: Record<string, unknown>|null, cacheName?: string|null}} [options] */
  function queueOfflineRpcMutation(functionName, rpcArgs, entityType, entityId, { dependsOn = null, localPatch = null, cacheName = null } = {}) {
    const queueItem = createQueueItem({ functionName, payload: rpcArgs, entityType, entityId, dependsOn });
    enqueueLegacyQueueItem(queueItem);
    if (cacheName && localPatch) {
      const cached = readCache(cacheName);
      if (localPatch._insert) {
        cached.unshift(localPatch);
      } else if (localPatch._updateKey) {
        const idx = cached.findIndex((c) => c.id === localPatch._updateKey);
        if (idx >= 0) cached[idx] = { ...cached[idx], ...localPatch };
      }
      writeCache(cacheName, cached);
    }
    return { success: true, offline: true };
  }

  // ── Orders (with automatic offline queue on network error) ─────────────────
  ipcMain.handle('pos:create-order', async (_event, data) => {
    const lodgeId = requireLodgeContext();
    if (!data.shift_id) throw new Error('Open a shift before creating an order.');
    if (!(data.items || []).every((item) => normalizeUuid(item?.menu_item_id))) {
      throw new Error('Every sold item must be linked to a published POS menu item. Refresh or link inventory before selling it.');
    }
    const catalog = state.isOnline
      ? await getActiveLegacyCatalog(data.outlet_id || null)
      : getCachedLegacyCatalog(data.outlet_id || null);
    if (!catalog?.snapshot_id) {
      throw new Error('No catalog snapshot is available for this outlet. Connect and publish the catalog first.');
    }
    const payload = buildCreatePosOrderPayloadV3({
      ...data,
      lodge_id: lodgeId,
      catalog_snapshot_id: catalog.snapshot_id,
      source_device_id: getLegacyPosDeviceId(),
      cashier_id: data.cashier_id || state.currentUser?.id,
      cashier_name: data.cashier_name || state.currentUser?.name
    });
    await enforceLegacyBarBaseTenderBoundary(payload);
    validateProviderPaymentReferences(payload.payment_breakdown, payload.payment_method);
    const estimates = buildPosTotals(data.items || [], data);

    // Offline folio guard: require the cached room or event target to be
    // explicit. The server will revalidate it when the queued RPC replays.
    if (payload.payment_method === 'folio' && !payload.booking_id && !payload.event_booking_id && !state.isOnline) {
      throw new Error('Folio charge requires an active room booking or event cached locally.');
    }

    const queueProvisionalOrder = () => {
      const pendingShift = readCache('pos-shifts').find((shift) =>
        shift.id === payload.shift_id && shift._pending_sync
      );
      const queueItem = createQueueItem({
        functionName: 'create_pos_order_v3',
        payload: { payload },
        entityType: 'pos_order',
        entityId: payload.id,
        dependsOn: pendingShift ? `pos_shift_open-${payload.shift_id}` : null
      });
      enqueueLegacyQueueItem(queueItem);

      const orderRow = {
        ...payload,
        total: estimates.total,
        gross_total: estimates.gross_total,
        discount_total: estimates.discount_total,
        tax_rate: estimates.tax_rate,
        tax_total: estimates.tax_total,
        tip_total: estimates.tip_total,
        status: 'pending',
        created_at: payload.client_created_at,
        _pending_sync: true,
        _sync_state: 'pending',
        _idempotency_key: payload.create_idempotency_key,
        _sync_created_offline: true,
        pos_order_items: (data.items || []).map((item) => ({
          id: randomUUID(), order_id: payload.id, lodge_id: lodgeId, ...item,
          // Quantity × unit price is only a local pricing estimate. Keep the
          // provisional row visibly unposted until the authoritative RPC
          // records the line amount.
          subtotal: item.subtotal ?? item.net_subtotal ?? item.gross_subtotal ?? null
        }))
      };
      const cachedOrders = readCache('pos-orders');
      cachedOrders.unshift(orderRow);
      writeCache('pos-orders', cachedOrders);
      applyOfflinePosInventoryReservation(data.items || []);
      appendPrepTickets(orderRow, orderRow.pos_order_items);
      return { success: true, id: payload.id, offline: true, provisional: true };
    };

    if (!state.isOnline || !state.supabase) {
      return queueProvisionalOrder();
    }

    // Online path
    try {
      const { data: result, error } = await state.supabase.rpc('create_pos_order_v3', { payload });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Order failed');
      appendPrepTickets({ id: result.id || payload.id, ...payload }, result.items || data.items || []);
      await refreshRemoteOrders();
      return result;
    } catch (rpcError) {
      // Network error → queue automatically with same payload
      if (isNetworkError(rpcError)) {
        return { ...queueProvisionalOrder(), queued: true };
      }
      // Business error → do not queue, propagate
      throw rpcError;
    }
  });

  ipcMain.handle('pos:get-orders', async (_event, { startDate, endDate } = {}) => {
    requireLodgeContext();
    const outletFilter = getUserOutletFilter();
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      let query = state.supabase.from('pos_orders')
        .select('id, room_id, booking_id, walk_in_name, total, gross_total, discount_total, tax_rate, tax_total, tip_total, notes, payment_method, payment_breakdown, outlet_id, service_mode, table_name, tab_name, waiter_name, cashier_id, cashier_name, shift_id, ticket_status, status, created_at, pos_order_items(*), outlets(name)')
        .eq('lodge_id', lodgeId);
      if (startDate) query = query.gte('created_at', startDate);
      if (endDate) query = query.lte('created_at', endDate + 'T23:59:59.999Z');
      const { data, error } = await query.order('created_at', { ascending: false }).limit(state.lowResource.ordersLimit);
      if (error) throw new Error(error.message);
      const merged = mergeOrders(data || [], readCache('pos-orders'));
      writeCache('pos-orders', merged);
      return applyOutletFilter(merged, outletFilter).map((order) => ({
        ...order,
        _financial_complete: ['completed', 'settled'].includes(String(order?.status || '').toLowerCase())
          && Number.isFinite(Number(order?.total))
          && hasRecordedPosTenderEnvelope(order)
      }));
    }
    return applyOutletFilter(readCache('pos-orders'), outletFilter).map((order) => ({ ...order, _financial_complete: false }));
  });

  ipcMain.handle('pos:void-order', async (_event, payload) => {
    const lodgeId = requireLodgeContext();
    const voidPayload = buildVoidPayload({
      ...payload,
      lodge_id: lodgeId,
      device_id: getLegacyPosDeviceId()
    });

    // Online path
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('approve_pos_void_with_pin', { payload: voidPayload });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Void failed');
        await refreshRemoteOrders();
        return result;
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineVoid(voidPayload, lodgeId);
        }
        throw rpcError;
      }
    }
    // Offline path
    return queueOfflineVoid(voidPayload, lodgeId);
  });

  function queueOfflineVoid(voidPayload, lodgeId) {
    const cachedOrders = readCache('pos-orders');
    const cachedOrder = cachedOrders.find((o) => o.id === voidPayload.order_id);
    if (!cachedOrder) throw new Error('Order not found in local cache. Go online to void remote orders.');

    const isOrderPending = cachedOrder._pending_sync || cachedOrder._sync_created_offline;
    const queueItem = createQueueItem({
      functionName: 'approve_pos_void_with_pin',
      payload: { payload: voidPayload },
      entityType: 'pos_void',
      entityId: voidPayload.order_id,
      dependsOn: isOrderPending ? `pos_order-${voidPayload.order_id}` : null
    });
    enqueueLegacyQueueItem(queueItem);

    patchLocalOrderState(voidPayload.order_id, {
      _pending_sync: true,
      _sync_state: 'pending',
      _pending_void: true,
      _void_reason: voidPayload.reason
    });

    return { success: true, offline: true, provisional: true, override_log_id: voidPayload.override_log_id };
  }

  ipcMain.handle('pos:partial-return', async (_event, payload) => {
    const lodgeId = requireLodgeContext();
    const { order_id, pin, reason, lines, outlet_id, shift_id } = payload || {};
    if (!order_id || !pin || !shift_id || !String(reason || '').trim() || !Array.isArray(lines) || lines.length === 0) {
      throw new Error('Order, open shift, PIN, reason, and at least one line are required for partial return.');
    }

    const cachedOrders = readCache('pos-orders');
    const parentOrder = cachedOrders.find((o) => o.id === order_id);
    if (!parentOrder) throw new Error('Parent order not found in local cache.');

    const isParentPending = parentOrder._pending_sync || parentOrder._sync_created_offline;
    const returnId = randomUUID();
    const returnIdempotencyKey = `pos-return:${returnId}`;

    for (const line of lines) {
      const parentItem = (parentOrder.pos_order_items || []).find((item) => item.id === (line.line_id || line.id));
      const quantity = Number(line.quantity || 0);
      if (!parentItem || !Number.isInteger(quantity) || quantity <= 0 || quantity > Number(parentItem.quantity || 0)) {
        throw new Error('Return quantities must be positive whole numbers and cannot exceed the sold quantity.');
      }
    }

    const rpcPayload = buildReturnPayloadV3({
      order_id,
      lodge_id: lodgeId,
      return_order_id: returnId,
      shift_id,
      return_idempotency_key: returnIdempotencyKey,
      pin,
      device_id: getLegacyPosDeviceId(),
      reason,
      outlet_id: outlet_id || parentOrder.outlet_id || null,
      override_log_id: randomUUID(),
      lines
    });

    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('create_pos_return_v3', { payload: rpcPayload });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Return failed');
        await refreshRemoteOrders();
        return { success: true, id: result.id || returnId };
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineReturn(rpcPayload, lines, lodgeId, order_id, isParentPending, parentOrder);
        }
        throw rpcError;
      }
    }
    return queueOfflineReturn(rpcPayload, lines, lodgeId, order_id, isParentPending, parentOrder);
  });

  /** Expected line items from the existing `pos_orders.pos_order_items(*)` query/cache projection; this view does not validate parsed cache JSON. */
  /** @typedef {{pos_order_items?: Record<string, unknown>[], walk_in_name?: unknown, room_id?: unknown, booking_id?: unknown}} LegacyPartialReturnParentOrderExpectedView */
  /** @typedef {{menu_item_id: unknown, inventory_item_id: unknown, depletion_qty: unknown, item_name: string, quantity: number, unit_price: number, category: unknown, modifiers: unknown, item_notes: string}} LegacyPartialReturnItemExpectedView */
  /**
   * The offline helper receives only the builder output created above. The
   * builder returns the generated return ID and idempotency key unchanged;
   * its ReturnType utility is `never` because of the separate no-argument
   * overload, so this view records the fields this helper consumes. The view
   * models the existing fallback read of `outlet_id` as undefined because
   * the builder omits that property; it does not claim the field is emitted.
   * @typedef {{return_order_id: string, return_idempotency_key: string, shift_id: unknown, reason: string, outlet_id?: undefined}} LegacyPartialReturnBuiltPayloadExpectedView
   */
  /** @param {LegacyPartialReturnBuiltPayloadExpectedView} rpcPayload @param {Record<string, unknown>[]} lines @param {string|null} lodgeId @param {unknown} parentOrderId @param {unknown} isParentPending @param {LegacyPartialReturnParentOrderExpectedView} parentOrder */
  function queueOfflineReturn(rpcPayload, lines, lodgeId, parentOrderId, isParentPending, parentOrder) {
    const returnId = rpcPayload.return_order_id;
    const queueItem = createQueueItem({
      functionName: 'create_pos_return_v3',
      payload: { payload: rpcPayload },
      entityType: 'pos_return',
      entityId: returnId,
      dependsOn: isParentPending ? `pos_order-${parentOrderId}` : null
    });
    enqueueLegacyQueueItem(queueItem);

    // The map constructs only this shape or null; Boolean removes those null rows.
    // This narrows locally created rows and does not validate the cached parent items.
    const returnItems = /** @type {LegacyPartialReturnItemExpectedView[]} */ (lines.map((line) => {
      const parentItem = (parentOrder.pos_order_items || []).find((pi) => pi.id === line.line_id || pi.menu_item_id === line.menu_item_id);
      if (!parentItem) return null;
      const qty = Math.abs(Number(line.quantity) || 0);
      if (qty <= 0) return null;
      return {
        menu_item_id: parentItem.menu_item_id || null,
        inventory_item_id: parentItem.inventory_item_id || null,
        depletion_qty: parentItem.depletion_qty || 1,
        item_name: `Return: ${parentItem.item_name}`,
        quantity: -qty,
        unit_price: Math.abs(Number(parentItem.unit_price) || 0),
        category: parentItem.category || null,
        modifiers: parentItem.modifiers || [],
        item_notes: `Return for ${parentItem.item_name} (order ${parentOrderId})`
      };
    }).filter(Boolean));

    const returnTotal = normalizeMoney(returnItems.reduce((sum, i) => sum + i.quantity * i.unit_price, 0));
    const returnItemsCached = returnItems.map((item) => ({
      id: randomUUID(), order_id: returnId, lodge_id: lodgeId, ...item,
      subtotal: Number(item.quantity || 0) * Number(item.unit_price || 0)
    }));
    const returnRow = {
      id: returnId,
      lodge_id: lodgeId,
      order_id: parentOrderId,
      items: returnItems,
      total: returnTotal,
      gross_total: returnTotal,
      // The return is provisional until the authoritative RPC records its
      // reversal and tender. Never inherit the original sale's tender here.
      payment_method: null,
      outlet_id: rpcPayload.outlet_id,
      walk_in_name: `Return: ${parentOrder.walk_in_name || 'Guest'}`,
      room_id: parentOrder.room_id || null,
      booking_id: parentOrder.booking_id || null,
      notes: rpcPayload.reason,
      cashier_id: state.currentUser?.id || null,
      cashier_name: state.currentUser?.name || null,
      shift_id: rpcPayload.shift_id,
      status: 'pending',
      created_at: new Date().toISOString(),
      _pending_sync: true,
      _sync_state: 'pending',
      _pending_return: true,
      _idempotency_key: rpcPayload.return_idempotency_key,
      _sync_created_offline: true,
      pos_order_items: returnItemsCached
    };
    const cachedOrders = readCache('pos-orders');
    cachedOrders.unshift(returnRow);
    writeCache('pos-orders', cachedOrders);

    return { success: true, id: returnId, offline: true, provisional: true };
  }

  // ── Cash-Up ────────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-cashup-summary', async (_event, { date, outletId, openingFloat, shiftId } = {}) => {
    const lodgeId = requireLodgeContext();
    if (state.isOnline && state.supabase && shiftId) {
      const { data, error } = await state.supabase.rpc('get_pos_shift_cashup_preview_v2', {
        p_shift_id: shiftId,
        p_lodge_id: lodgeId
      });
      if (error) throw new Error(error.message);
      if (!data?.success) throw new Error(data?.error || 'Could not load shift cash-up preview.');
      return {
        ...data,
        orders_count: data.order_count || 0,
        returns_total: data.returns || 0,
        by_method: data.expected_by_method || {},
        pending_count: 0,
        source: 'server',
        // Blind operator previews intentionally omit monetary expectations.
        // Only a complete server envelope may drive displayed totals/variance.
        complete: data.expected_by_method !== undefined
          && data.gross_sales !== undefined
          && data.net_sales !== undefined,
        financial_truth: data.expected_by_method !== undefined
          && data.gross_sales !== undefined
          && data.net_sales !== undefined
          ? 'server_confirmed'
          : 'operator_blind'
      };
    }
    const outletFilter = getUserOutletFilter();
    let orders = readCache('pos-orders');
    if (date) {
      orders = orders.filter((o) => {
        const created = String(o.created_at || '').slice(0, 10);
        return created === date;
      });
    }
    if (outletId) {
      orders = orders.filter((o) => !o.outlet_id || o.outlet_id === outletId);
    }
    if (outletFilter !== null && Array.isArray(outletFilter)) {
      orders = orders.filter((o) => !o.outlet_id || outletFilter.includes(o.outlet_id));
    }
    return summarizeCashupOrders(orders, { openingFloat: Number(openingFloat) || 0 });
  });

  ipcMain.handle('pos:create-cashup', async (_event, payload) => {
    const lodgeId = requireLodgeContext();
    if (!payload.shift_id) throw new Error('An open shift is required for cash-up.');
    const role = String(state.currentUser?.role || '').toLowerCase();
    if (!['supervisor', 'manager', 'admin', 'super_admin', 'administrator', 'superadmin'].includes(role)) {
      throw new Error('A supervisor or manager must finalize the cash-up.');
    }
    if (!state.isOnline || !state.supabase) {
      throw new Error('Cash-up finalization requires an internet connection. Keep the shift open and sync all sales first.');
    }
    const unresolvedFinancialItems = readSyncQueue().filter((item) =>
      isFinancialQueueItem(item) && item.status !== 'synced'
    );
    if (unresolvedFinancialItems.length > 0) {
      throw new Error(`Sync or resolve ${unresolvedFinancialItems.length} financial queue item(s) before finalizing the cash-up.`);
    }
    const outletFilter = getUserOutletFilter();
    const date = payload.date || new Date().toISOString().slice(0, 10);

    let orders = readCache('pos-orders').filter((o) => {
      const created = String(o.created_at || '').slice(0, 10);
      return created === date;
    });
    if (outletFilter !== null && Array.isArray(outletFilter)) {
      orders = orders.filter((o) => !o.outlet_id || outletFilter.includes(o.outlet_id));
    }
    if (payload.outlet_id) {
      orders = orders.filter((o) => !o.outlet_id || o.outlet_id === payload.outlet_id);
    }

    const computed = summarizeCashupOrders(orders, { openingFloat: Number(payload.opening_float) || 0 });
    const openingFloat = Number(payload.opening_float) || 0;
    const countedByMethod = payload.counted_by_method || {};
    const expectedCashDrawer = computed.expected_cash_drawer;
    const { countedCash, cashOverShort, varianceByMethod } = computeCashupVariances(
      computed.by_method,
      countedByMethod,
      expectedCashDrawer
    );

    const cashupPayload = buildFinalizeCashupPayloadV2({
      cashup_id: payload.id || randomUUID(),
      lodge_id: lodgeId,
      shift_id: payload.shift_id,
      counted_by_method: countedByMethod,
      notes: payload.notes || null
    });
    const localCashup = {
      id: cashupPayload.cashup_id,
      lodge_id: lodgeId,
      shift_id: payload.shift_id,
      date,
      outlet_id: payload.outlet_id || null,
      opening_float: openingFloat,
      expected_cash_drawer: expectedCashDrawer,
      expected_by_method: computed.by_method,
      counted_by_method: countedByMethod,
      variance_by_method: varianceByMethod,
      cash_over_short: cashOverShort,
      orders_count: computed.orders_count,
      void_count: computed.void_count,
      pending_count: computed.pending_count,
      gross_sales: computed.gross_sales,
      returns_total: computed.returns_total,
      net_sales: computed.net_sales,
      notes: payload.notes || null,
      created_by: state.currentUser?.id,
      created_by_name: state.currentUser?.name,
      cashier_id: payload.cashier_id || state.currentUser?.id,
      cashier_name: payload.cashier_name || state.currentUser?.name,
      created_at: new Date().toISOString()
    };

    try {
      const { data: result, error } = await state.supabase.rpc('finalize_pos_shift_cashup_v2', { payload: cashupPayload });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Cash-up failed');
      const cashups = readCache('pos-cashups');
      cashups.unshift({
        ...localCashup,
        id: result.cashup_id || cashupPayload.cashup_id,
        expected_cash_drawer: Number(result.expected_cash_drawer || 0),
        expected_by_method: result.expected_by_method || {},
        counted_by_method: result.counted_by_method || countedByMethod,
        variance_by_method: result.variance_by_method || {},
        source: 'server',
        complete: true,
        financial_truth: 'server_confirmed',
        _pending_sync: false,
        _sync_state: 'synced'
      });
      writeCache('pos-cashups', cashups);
      await refreshRemoteOrders();
      return result;
    } catch (rpcError) {
      if (isNetworkError(rpcError)) {
        throw new Error('Connection was lost before the cash-up was confirmed. The shift remains open; reconnect, sync, and try again.');
      }
      throw rpcError;
    }
  });

  ipcMain.handle('pos:get-cashups', async (_event, { limit = 30 } = {}) => {
    requireLodgeContext();
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      try {
        const { data, error } = await state.supabase.from('pos_cashup_sessions')
          .select('*, outlets(name)').eq('lodge_id', requireLodgeContext())
          .order('created_at', { ascending: false }).limit(limit);
        if (error) throw error;
        const rows = (data || []).map((r) => ({ ...r, outlet_name: r.outlets?.name || null, source: 'server', complete: true, financial_truth: 'server_confirmed' }));
        if (rows.length > 0) writeCache('pos-cashups', rows);
        return rows.length > 0 ? rows : readCache('pos-cashups').slice(0, limit).map((r) => ({ ...r, source: 'cache', complete: false, financial_truth: 'cache_estimate' }));
      } catch { return readCache('pos-cashups').slice(0, limit).map((r) => ({ ...r, source: 'cache', complete: false, financial_truth: 'cache_estimate' })); }
    }
    return readCache('pos-cashups').slice(0, limit).map((r) => ({ ...r, source: 'cache', complete: false, financial_truth: 'cache_estimate' }));
  });

  // ── Outlets ────────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-outlets', async () => {
    const activeLodgeId = hasLodgeContext() ? requireLodgeContext() : null;
    const normalizeOutletRows = (rows = []) => (rows || [])
      .filter(Boolean)
      .filter((row) => row.is_active !== false)
      .map((row, i) => ({
        ...row,
        id: row.id || null,
        lodge_id: normalizeUuid(row.lodge_id) || activeLodgeId,
        name: row.name || `Outlet ${i + 1}`,
        type: row.type || 'accommodation',
        sort_order: Number(row.sort_order ?? i)
      }))
      .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
    const buildVirtualOutlets = () => [
      { id: null, lodge_id: activeLodgeId, name: 'Kitchen', type: 'food', sort_order: 1, _virtual: true },
      { id: null, lodge_id: activeLodgeId, name: 'Bar', type: 'beverage', sort_order: 2, _virtual: true },
      { id: null, lodge_id: activeLodgeId, name: 'Others', type: 'accommodation', sort_order: 3, _virtual: true }
    ];
    if (state.isOnline && state.supabase && activeLodgeId) {
      const lodgeId = activeLodgeId;
      try {
        let { data, error } = await state.supabase.from('outlets')
          .select('id, lodge_id, name, type, sort_order').eq('lodge_id', lodgeId).eq('is_active', true).order('sort_order');
        if (error) {
          const fallback = await state.supabase.from('outlets')
            .select('id, lodge_id, name, type, sort_order, is_active').eq('lodge_id', lodgeId).order('sort_order');
          data = fallback.data;
          error = fallback.error;
        }
        if (error) throw error;
        const normalized = normalizeOutletRows(data || []);
        if (normalized.length > 0) writeCache('outlets', normalized);
        const cached = readArrayCacheForCurrentLodge('outlets');
        if (normalized.length > 0) return normalized;
        if (cached.length > 0) return cached;
        const virtual = buildVirtualOutlets();
        writeCache('outlets', virtual);
        return virtual;
      } catch {
        const cached = readArrayCacheForCurrentLodge('outlets');
        return cached.length > 0 ? cached : buildVirtualOutlets();
      }
    }
    const cached = readArrayCacheForCurrentLodge('outlets');
    return cached.length > 0 ? cached : buildVirtualOutlets();
  });

  // ── Staff ──────────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-staff', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      const { data, error } = await state.supabase.rpc('pos_get_safe_staff', {
        p_lodge_id: lodgeId
      });
      if (error) throw new Error(error.message);
      const safe = Array.isArray(data) ? data : [];
      writeCache('pos-staff', safe);
      return safe;
    }
    const cached = readCache('pos-staff');
    return Array.isArray(cached) ? cached : [];
  });

  ipcMain.handle('pos:get-approver-candidates', async () => {
    const cachedCandidates = () => (Array.isArray(readCache('pos-staff')) ? readCache('pos-staff') : [])
      .filter((u) => u?.has_pin)
      .filter((u) => ['supervisor', 'manager', 'admin', 'super_admin'].includes(String(u.role || '').toLowerCase()));
    if (!state.isOnline || !hasLodgeContext()) return cachedCandidates();
    const { data, error } = await state.supabase.rpc('pos_get_safe_staff', {
      p_lodge_id: requireLodgeContext()
    });
    if (error) return cachedCandidates();
    const rows = Array.isArray(data) ? data : [];
    writeCache('pos-staff', rows);
    return rows
      .filter((u) => u?.has_pin)
      .filter((u) => ['supervisor', 'manager', 'admin', 'super_admin'].includes(String(u.role || '').toLowerCase()));
  });

  // ── Inventory ──────────────────────────────────────────────────────────────
  const INVENTORY_ITEM_SELECT = 'id, name, category, unit, current_stock, reorder_level, selling_price, outlet_id, latest_unit_cost, lodge_id, created_at, updated_at, sku, barcode, is_active';
  const INVENTORY_ITEM_LEGACY_SELECT = 'id, name, category, unit, current_stock, selling_price, outlet_id, latest_unit_cost, lodge_id, created_at';

  ipcMain.handle('pos:get-inventory', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      let { data, error } = await state.supabase.from('inventory_items')
        .select(INVENTORY_ITEM_SELECT).eq('lodge_id', lodgeId);
      if (error && isMissingInventoryCompatibilityColumnError(error)) {
        ({ data, error } = await state.supabase.from('inventory_items')
          .select(INVENTORY_ITEM_LEGACY_SELECT).eq('lodge_id', lodgeId));
      }
      if (error) throw new Error(error.message);
      if (data && data.length > 0) {
        const rows = (data || []).map((item) => ({
          ...item,
          unit_cost: item.latest_unit_cost || 0,
          sku: item.sku || null,
          barcode: item.barcode || null,
          is_active: item.is_active !== false,
          updated_at: item.updated_at || null
        }));
        writeCache('inventory-items', rows);
        return rows;
      }
      const cached = readInventoryCache();
      if (cached && cached.length > 0) return cached;
      return [];
    }
    return readInventoryCache();
  });

  // ── Rooms & Bookings ──────────────────────────────────────────────────────
  ipcMain.handle('pos:get-rooms', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      const { data, error } = await state.supabase.from('rooms')
        .select('id, room_number, room_type, status').eq('lodge_id', lodgeId).order('room_number').limit(200);
      if (error) throw new Error(error.message);
      const rows = (data || []).map((room) => ({
        ...room,
        name: room.room_number,
        number: room.room_number
      }));
      writeCache('rooms', rows);
      return rows;
    }
    return readCache('rooms');
  });

  ipcMain.handle('pos:get-bookings', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await state.supabase.from('bookings')
        .select('id, room_id, customer_id, status, check_in, check_out, customers(name), rooms(room_number)')
        .eq('lodge_id', lodgeId).in('status', ['confirmed', 'checked_in'])
        .lte('check_in', today).gt('check_out', today);
      if (error) throw new Error(error.message);
      const rows = (data || []).map((booking) => ({
        ...booking,
        guest_name: booking.customers?.name || 'Guest',
        customer_name: booking.customers?.name || 'Guest',
        room_number: booking.rooms?.room_number || null
      }));
      writeCache('bookings', rows);
      return rows;
    }
    return readCache('bookings');
  });

  ipcMain.handle('pos:get-events', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const lodgeId = requireLodgeContext();
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await state.supabase.from('conference_bookings')
        .select('id, event_name, event_type, booking_date, start_time, end_time, status, client_name, balance_due')
        .eq('lodge_id', lodgeId)
        .in('status', ['reserved', 'confirmed', 'active'])
        .gte('booking_date', today)
        .order('booking_date', { ascending: true })
        .order('start_time', { ascending: true })
        .limit(state.lowResource.ordersLimit);
      if (error) throw new Error(error.message);
      const rows = data || [];
      writeCache('event-bookings', rows);
      return rows;
    }
    return readCache('event-bookings');
  });

  // ── Tables & Tabs ──────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-tables', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_tables').select('*').eq('lodge_id', requireLodgeContext());
      if (!error && data) writeCache('pos-tables', data);
      return data || readCache('pos-tables');
    }
    return readCache('pos-tables');
  });

  ipcMain.handle('pos:save-table', async (_event, table) => {
    const lodgeId = requireLodgeContext();
    const payload = { ...table, lodge_id: lodgeId };
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('upsert_pos_table', { payload });
        if (error) throw new Error(error.message);
        if (result) {
          const tables = readCache('pos-tables');
          const idx = tables.findIndex((t) => t.id === payload.id);
          if (idx >= 0) tables[idx] = { ...tables[idx], ...payload };
          else tables.push(payload);
          writeCache('pos-tables', tables);
        }
        return result;
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineRpcMutation('upsert_pos_table', { payload }, 'pos_table', payload.id || randomUUID(), {
            cacheName: 'pos-tables',
            localPatch: { id: payload.id, ...payload, _pending_sync: true, _sync_state: 'pending', _updateKey: payload.id, _insert: true }
          });
        }
        throw rpcError;
      }
    }
    return queueOfflineRpcMutation('upsert_pos_table', { payload }, 'pos_table', payload.id || randomUUID(), {
      cacheName: 'pos-tables',
      localPatch: { id: payload.id, ...payload, _pending_sync: true, _sync_state: 'pending', _updateKey: payload.id, _insert: true }
    });
  });

  ipcMain.handle('pos:get-tabs', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_tabs').select('*').eq('lodge_id', requireLodgeContext());
      if (!error && data) writeCache('pos-tabs', data);
      return data || readCache('pos-tabs');
    }
    return readCache('pos-tabs');
  });

  ipcMain.handle('pos:save-tab', async (_event, tab) => {
    const lodgeId = requireLodgeContext();
    const payload = { ...tab, lodge_id: lodgeId };
    const tabScope = getLegacyTabScope();
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('upsert_pos_tab', { payload });
        if (error) throw new Error(error.message);
        if (result) {
          const tabs = readCache('pos-tabs');
          const idx = tabs.findIndex((t) => t.id === payload.id);
          if (idx >= 0) tabs[idx] = { ...tabs[idx], ...payload };
          else tabs.push(payload);
          writeCache('pos-tabs', tabs);
        }
        return result;
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          if (tabScope.isBar || !tabScope.known) return { success: false, error: 'Tab changes require a live connection so the package scope, assigned waiter and active Till shift can be confirmed.' };
          return queueOfflineRpcMutation('upsert_pos_tab', { payload }, 'pos_tab', payload.id || randomUUID(), {
            cacheName: 'pos-tabs',
            localPatch: { id: payload.id, ...payload, _pending_sync: true, _sync_state: 'pending', _updateKey: payload.id, _insert: true }
          });
        }
        throw rpcError;
      }
    }
    if (tabScope.isBar || !tabScope.known) return { success: false, error: 'Tab changes require a live connection so the package scope, assigned waiter and active Till shift can be confirmed.' };
    return queueOfflineRpcMutation('upsert_pos_tab', { payload }, 'pos_tab', payload.id || randomUUID(), {
      cacheName: 'pos-tabs',
      localPatch: { id: payload.id, ...payload, _pending_sync: true, _sync_state: 'pending', _updateKey: payload.id, _insert: true }
    });
  });

  ipcMain.handle('pos:update-tab-status', async (_event, { tabId, status }) => {
    const rpcArgs = { p_tab_id: tabId, p_status: status };
    const tabScope = getLegacyTabScope();
    const offlineTabError = tabScope.isBar || !tabScope.known
      ? 'Tab status changes require a live connection so the package scope, assigned waiter and active Till shift can be confirmed.'
      : null;
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('update_pos_tab_status', rpcArgs);
        if (error) throw new Error(error.message);
        return result;
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          if (offlineTabError) return { success: false, error: offlineTabError };
          return queueOfflineRpcMutation('update_pos_tab_status', rpcArgs, 'pos_tab', tabId, {
            cacheName: 'pos-tabs',
            localPatch: { id: tabId, status, _pending_sync: true, _sync_state: 'pending', _updateKey: tabId }
          });
        }
        throw rpcError;
      }
    }
    if (offlineTabError) return { success: false, error: offlineTabError };
    return queueOfflineRpcMutation('update_pos_tab_status', rpcArgs, 'pos_tab', tabId, {
      cacheName: 'pos-tabs',
      localPatch: { id: tabId, status, _pending_sync: true, _sync_state: 'pending', _updateKey: tabId }
    });
  });

  ipcMain.handle('pos:transfer-tab-waiter', async (_event, data = {}) => {
    const required = ['p_tab_id', 'p_target_waiter_id', 'p_target_shift_id', 'p_operation_id', 'p_expected_tab_version'];
    if (required.some((field) => data?.[field] == null || String(data[field]).trim() === '')) {
      return { success: false, error: 'Tab, target waiter, target shift, version, and a stable transfer key are required.' };
    }
    if (!state.isOnline || !state.supabase) {
      return { success: false, error: 'Waiter transfers require a live connection so ownership and the target active shift can be confirmed.' };
    }
    const rpcArgs = {
      p_tab_id: data.p_tab_id,
      p_target_waiter_id: data.p_target_waiter_id,
      p_target_shift_id: data.p_target_shift_id,
      p_operation_id: data.p_operation_id,
      p_expected_tab_version: Number(data.p_expected_tab_version),
      p_notes: data.p_notes == null ? null : String(data.p_notes)
    };
    try {
      const { data: result, error } = await state.supabase.rpc('transfer_pos_tab_waiter', rpcArgs);
      if (error) throw new Error(error.message);
      return result;
    } catch (error) {
      return { success: false, error: error.message || 'Could not confirm the waiter transfer. Retry with the same transfer key.' };
    }
  });

  // ── Prep Tickets (RPC-based status update) ────────────────────────────────
  ipcMain.handle('pos:get-tickets', async (_event, { station } = {}) => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_prep_tickets')
        .select('*, outlets(name, type)').eq('lodge_id', requireLodgeContext()).order('created_at', { ascending: false }).limit(state.lowResource.ticketsLimit);
      const normalized = (data || []).map((t) => ({
        ...t,
        outlet_name: t.outlets?.name || t.outlet_name || null,
        outlet_type: t.outlets?.type || t.outlet_type || null
      }));
      if (!error && data) writeCache('pos-tickets', normalized);
      const tickets = normalized.length ? normalized : readCache('pos-tickets');
      if (station && station !== 'all') {
        return tickets.filter((t) => {
          const ticketStation = String(t.station || '').toLowerCase();
          if (ticketStation === station) return true;
          const outlet = String(t.outlet_name || '').toLowerCase();
          const type = String(t.outlet_type || '').toLowerCase();
          return station === 'bar'
            ? ticketStation.includes('bar') || outlet.includes('bar') || type.includes('beverage')
            : ticketStation.includes('kitchen') || outlet.includes('kitchen') || outlet.includes('food') || type.includes('food');
        });
      }
      return tickets;
    }
    return readCache('pos-tickets');
  });

  ipcMain.handle('pos:update-ticket-status', async (_event, { ticketId, status }) => {
    const lodgeId = requireLodgeContext();
    const operationId = `legacy-ticket:${ticketId}:${String(status || '').toLowerCase()}`;
    // RPC path (online): single source of truth for status transition
    if (state.isOnline && state.supabase) {
      const { data: result, error } = await state.supabase.rpc('update_pos_prep_ticket_status', {
        p_ticket_id: ticketId,
        p_status: status,
        p_lodge_id: lodgeId,
        p_operation_id: operationId
      });
      if (error) throw new Error(error.message);
      if (!result?.success) throw new Error(result?.error || 'Could not update ticket status');
    } else {
      const queue = readSyncQueue();
      queue.push(createQueueItem({
        functionName: 'update_pos_prep_ticket_status',
        payload: { p_ticket_id: ticketId, p_status: status, p_lodge_id: lodgeId, p_operation_id: operationId },
        entityType: 'pos_ticket',
        entityId: ticketId
      }));
      writeSyncQueue(queue);
    }
    // Always update local cache (online or offline)
    const tickets = readCache('pos-tickets');
    const idx = tickets.findIndex((t) => t.id === ticketId);
    if (idx >= 0) {
      tickets[idx] = { ...tickets[idx], status, _pending_sync: !state.isOnline };
      writeCache('pos-tickets', tickets);
    }
  });

  // ── Hardware ───────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-hardware-settings', () => {
    const rows = readCache('pos-hardware-settings');
    return Array.isArray(rows) && rows[0] ? rows[0] : normalizePosHardwareSettings({});
  });

  ipcMain.handle('pos:save-hardware-settings', (_event, settings) => {
    const normalized = normalizePosHardwareSettings(settings);
    writeCache('pos-hardware-settings', [normalized]);
    return normalized;
  });

  ipcMain.handle('pos:print-receipt', async (_event, { order, business, settings, openDrawer }) => {
    const normalized = normalizePosHardwareSettings(settings || readCache('pos-hardware-settings')?.[0] || {});
    if (order && !order.receipt_number && order._pending_sync !== true) {
      return { success: false, error: 'Printing is blocked until the server-issued receipt number is available.' };
    }
    if (normalized.receipt_print_mode === 'escpos') {
      return printEscPosReceipt({ order: order || {}, business: business || {}, settings: normalized, openDrawer: !!openDrawer });
    }
    return { success: true, message: 'Windows printer mode - use browser print.' };
  });

  ipcMain.handle('pos:open-cash-drawer', async (_event, settings) => {
    const normalized = normalizePosHardwareSettings(settings || readCache('pos-hardware-settings')?.[0] || {});
    return openCashDrawerHardware(normalized);
  });

  ipcMain.handle('pos:test-hardware', async (_event, { kind, settings, business }) => {
    return testPosHardwareDevice(kind, settings || {}, business || {});
  });

  ipcMain.handle('pos:send-payment-terminal-total', async (_event, data = {}) => {
    const normalized = normalizePosHardwareSettings(data.settings || readCache('pos-hardware-settings')?.[0] || {});
    return sendPaymentTerminalTotal(normalized, data);
  });

  ipcMain.handle('pos:get-receipt-printers', () => ['Default', 'POS58', 'POS80', 'TM-T20II', 'TM-T88VI']);
  ipcMain.handle('pos:get-displays', () => []);

  // ── Displays ───────────────────────────────────────────────────────────────
  ipcMain.handle('pos:open-customer-display', () => { createDisplayWindow('customer', 'Customer Display'); return true; });
  ipcMain.handle('pos:close-customer-display', () => { if (customerDisplayWindow) { customerDisplayWindow.close(); customerDisplayWindow = null; } return true; });
  ipcMain.handle('pos:update-customer-display', (_event, snapshot) => {
    writeCache('pos-customer-display', { ...snapshot, updated_at: new Date().toISOString() });
    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) customerDisplayWindow.webContents.send('display:update', snapshot);
    return true;
  });
  ipcMain.handle('pos:get-customer-display', () => { const r = readCache('pos-customer-display'); return r && typeof r === 'object' ? r : null; });
  ipcMain.handle('pos:open-kitchen-display', () => { createDisplayWindow('kitchen', 'Kitchen Display'); return true; });
  ipcMain.handle('pos:close-kitchen-display', () => { if (kitchenDisplayWindow) { kitchenDisplayWindow.close(); kitchenDisplayWindow = null; } return true; });
  ipcMain.handle('pos:open-external-display', (_event, { type }) => { createDisplayWindow(type, type === 'customer' ? 'Customer Display' : 'Kitchen Display'); return true; });

  // ── Shifts (RPC-backed, database is source of truth) ───────────────────────
  ipcMain.handle('pos:get-shifts', async () => {
    requireLodgeContext();
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.rpc('get_pos_shifts', { p_lodge_id: requireLodgeContext() });
      if (error) throw new Error(error.message);
      const shifts = Array.isArray(data) ? data : [];
      if (shifts.length > 0) writeCache('pos-shifts', shifts);
      return shifts.length > 0 ? shifts : readCache('pos-shifts');
    }
    return readCache('pos-shifts');
  });

  ipcMain.handle('pos:open-shift', async (_event, data) => {
    const lodgeId = requireLodgeContext();
    const outletId = normalizeUuid(data?.outlet_id);
    if (!outletId) throw new Error('Select an outlet before opening a shift.');
    const shiftId = data.shift_id || randomUUID();
    const idempotencyKey = `pos-shift-open:${shiftId}`;
    const rpcPayload = {
      shift_id: shiftId,
      lodge_id: lodgeId,
      outlet_id: outletId,
      cashier_id: state.currentUser?.id,
      cashier_name: state.currentUser?.name || state.currentUser?.email,
      opening_float: Number(data.opening_float) || 0,
      notes: data.notes || null,
      create_idempotency_key: idempotencyKey
    };

    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('open_pos_shift_with_id', { payload: rpcPayload });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not open shift');
        const shifts = readCache('pos-shifts');
        shifts.unshift(result.shift || { id: shiftId, ...rpcPayload, status: 'open', opened_at: new Date().toISOString() });
        writeCache('pos-shifts', shifts);
        return result.shift || result;
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          return queueOfflineShiftMutation('open_pos_shift_with_id', rpcPayload, shiftId, 'open', data);
        }
        throw rpcError;
      }
    }
    return queueOfflineShiftMutation('open_pos_shift_with_id', rpcPayload, shiftId, 'open', data);
  });

  ipcMain.handle('pos:close-shift', async (_event, { shiftId, closing_cash, notes }) => {
    void shiftId;
    void closing_cash;
    void notes;
    throw new Error('Shifts can only be closed by completing the server-authoritative Cash-Up.');
  });

  function queueOfflineShiftMutation(functionName, payload, shiftId, status, data) {
    const queueItem = createQueueItem({
      functionName,
      payload: { payload },
      entityType: status === 'open' ? 'pos_shift_open' : 'pos_shift_close',
      entityId: shiftId,
      dependsOn: status === 'closed' ? `pos_shift_open-${shiftId}` : null
    });
    enqueueLegacyQueueItem(queueItem);
    const shifts = readCache('pos-shifts');
    if (status === 'closed') {
      const idx = shifts.findIndex((s) => s.id === shiftId);
      if (idx >= 0) {
        shifts[idx] = {
          ...shifts[idx],
          closing_cash: payload.closing_cash,
          notes: payload.notes || shifts[idx].notes,
          _pending_close: true,
          _pending_sync: true,
          _sync_state: 'pending'
        };
        writeCache('pos-shifts', shifts);
        return { success: true, offline: true, id: shiftId };
      }
    }
    shifts.unshift({
      id: shiftId,
      lodge_id: payload.lodge_id,
      cashier_id: payload.cashier_id || state.currentUser?.id,
      cashier_name: payload.cashier_name || state.currentUser?.name || state.currentUser?.email,
      opening_float: payload.opening_float,
      closing_cash: payload.closing_cash,
      status,
      opened_at: status === 'open' ? new Date().toISOString() : null,
      closed_at: status === 'closed' ? new Date().toISOString() : null,
      notes: payload.notes,
      _pending_sync: true,
      _sync_state: 'pending'
    });
    writeCache('pos-shifts', shifts);
    return { success: true, offline: true, id: shiftId };
  }

  // ── Modifier Groups / Promotions / Floor Layout ──────────────────────────
  // Online data is the shared source of truth. Offline mode uses the last cache.
  ipcMain.handle('pos:get-modifier-groups', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_modifier_groups')
        .select('id, lodge_id, name, applies_to_categories, options, active, updated_at')
        .eq('lodge_id', requireLodgeContext()).eq('active', true).order('updated_at', { ascending: false }).limit(state.lowResource.configLimit);
      if (!error && data) {
        writeCache('pos-modifier-groups', data);
        return data;
      }
    }
    return readCache('pos-modifier-groups');
  });
  ipcMain.handle('pos:save-modifier-groups', async (_event, groups) => {
    const safeGroups = (groups || []).slice(0, 100);
    const lodgeId = requireLodgeContext();
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('upsert_pos_modifier_groups', {
          payload: { lodge_id: lodgeId, groups: safeGroups }
        });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not save modifier groups');
        writeCache('pos-modifier-groups', safeGroups);
        await publishAllLegacyCatalogs();
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          queueOfflineRpcMutation('upsert_pos_modifier_groups', { payload: { lodge_id: lodgeId, groups: safeGroups } }, 'pos_config', 'modifier-groups', {
            cacheName: 'pos-modifier-groups',
            localPatch: { _insert: true, id: 'modifier-groups', lodge_id: lodgeId, groups: safeGroups, _pending_sync: true, _sync_state: 'pending' }
          });
        } else { throw rpcError; }
      }
    } else {
      queueOfflineRpcMutation('upsert_pos_modifier_groups', { payload: { lodge_id: lodgeId, groups: safeGroups } }, 'pos_config', 'modifier-groups', {
        cacheName: 'pos-modifier-groups',
        localPatch: { _insert: true, id: 'modifier-groups', lodge_id: lodgeId, groups: safeGroups, _pending_sync: true, _sync_state: 'pending' }
      });
    }
    writeCache('pos-modifier-groups', safeGroups);
    return true;
  });

  ipcMain.handle('pos:get-promotions', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_promotions')
        .select('id, lodge_id, name, discount_type, discount_value, applies_to_category, active, updated_at')
        .eq('lodge_id', requireLodgeContext()).eq('active', true).order('updated_at', { ascending: false }).limit(state.lowResource.configLimit);
      if (!error && data) {
        writeCache('pos-promotions', data);
        return data;
      }
    }
    return readCache('pos-promotions');
  });
  ipcMain.handle('pos:save-promotions', async (_event, promos) => {
    const safePromos = (promos || []).slice(0, 100);
    const lodgeId = requireLodgeContext();
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('upsert_pos_promotions', {
          payload: { lodge_id: lodgeId, promotions: safePromos }
        });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not save promotions');
        writeCache('pos-promotions', safePromos);
        await publishAllLegacyCatalogs();
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          queueOfflineRpcMutation('upsert_pos_promotions', { payload: { lodge_id: lodgeId, promotions: safePromos } }, 'pos_config', 'promotions', {
            cacheName: 'pos-promotions',
            localPatch: { _insert: true, id: 'promotions', lodge_id: lodgeId, promotions: safePromos, _pending_sync: true, _sync_state: 'pending' }
          });
        } else { throw rpcError; }
      }
    } else {
      queueOfflineRpcMutation('upsert_pos_promotions', { payload: { lodge_id: lodgeId, promotions: safePromos } }, 'pos_config', 'promotions', {
        cacheName: 'pos-promotions',
        localPatch: { _insert: true, id: 'promotions', lodge_id: lodgeId, promotions: safePromos, _pending_sync: true, _sync_state: 'pending' }
      });
    }
    writeCache('pos-promotions', safePromos);
    return true;
  });

  ipcMain.handle('pos:get-floor-layout', async () => {
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      const { data, error } = await state.supabase.from('pos_floor_layouts')
        .select('layout, updated_at').eq('lodge_id', requireLodgeContext()).order('updated_at', { ascending: false }).limit(1);
      if (!error && data?.[0]?.layout) {
        writeCache('pos-floor-layout', data[0].layout);
        return data[0].layout;
      }
    }
    const v = readCache('pos-floor-layout');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { areas: [] };
  });
  ipcMain.handle('pos:save-floor-layout', async (_event, layout) => {
    const safeLayout = { areas: Array.isArray(layout?.areas) ? layout.areas.slice(0, 50) : [], updated_at: new Date().toISOString() };
    const lodgeId = requireLodgeContext();
    if (state.isOnline && state.supabase) {
      try {
        const { data: result, error } = await state.supabase.rpc('upsert_pos_floor_layout', {
          payload: { lodge_id: lodgeId, layout: safeLayout }
        });
        if (error) throw new Error(error.message);
        if (!result?.success) throw new Error(result?.error || 'Could not save floor layout');
      } catch (rpcError) {
        if (isNetworkError(rpcError)) {
          queueOfflineRpcMutation('upsert_pos_floor_layout', { payload: { lodge_id: lodgeId, layout: safeLayout } }, 'pos_config', 'floor-layout', {
            cacheName: 'pos-floor-layout',
            localPatch: { _insert: true, id: 'floor-layout', lodge_id: lodgeId, layout: safeLayout, _pending_sync: true, _sync_state: 'pending' }
          });
        } else { throw rpcError; }
      }
    } else {
      queueOfflineRpcMutation('upsert_pos_floor_layout', { payload: { lodge_id: lodgeId, layout: safeLayout } }, 'pos_config', 'floor-layout', {
        cacheName: 'pos-floor-layout',
        localPatch: { _insert: true, id: 'floor-layout', lodge_id: lodgeId, layout: safeLayout, _pending_sync: true, _sync_state: 'pending' }
      });
    }
    writeCache('pos-floor-layout', safeLayout);
    return true;
  });

  // ── POS History Export ─────────────────────────────────────────────────────
  ipcMain.handle('pos:export-history', async (_event, { startDate, endDate } = {}) => {
    if (!state.isOnline || !state.supabase || !hasLodgeContext()) {
      throw new Error('History export requires an online, server-confirmed POS dataset. Cached or offline rows cannot be exported as financial truth.');
    }
    let q = state.supabase.from('pos_orders')
      .select('id, created_at, walk_in_name, total, payment_method, payment_breakdown, outlet_id, table_name, cashier_name, status, pos_order_items(item_name, quantity, unit_price)')
      .eq('lodge_id', requireLodgeContext());
    if (startDate) q = q.gte('created_at', startDate);
    if (endDate) q = q.lte('created_at', endDate + 'T23:59:59.999Z');
    const { data: orders, error } = await q.order('created_at', { ascending: false }).limit(state.lowResource.exportMaxRows);
    if (error) throw new Error(error.message);
    const rowsToExport = Array.isArray(orders) ? orders : [];
    const financialStatuses = new Set(['completed', 'settled', 'returned', 'refunded']);
    const incomplete = rowsToExport.filter((order) => {
      if (!financialStatuses.has(String(order?.status || '').toLowerCase())) return false;
      const total = Number(order?.total);
      const breakdown = Array.isArray(order?.payment_breakdown) ? order.payment_breakdown : [];
      const tenderTotal = breakdown.reduce((sum, payment) => sum + Number(payment?.amount), 0);
      return !Number.isFinite(total)
        || breakdown.length === 0
        || breakdown.some((payment) => !payment?.method || !Number.isFinite(Number(payment?.amount)))
        || Math.abs(tenderTotal - Math.abs(total)) > 0.005;
    });
    if (incomplete.length > 0) {
      throw new Error(`History export is unavailable: ${incomplete.length} financial order${incomplete.length === 1 ? '' : 's'} lack a complete recorded tender envelope.`);
    }
    const rows = [['Order ID', 'Date', 'Guest', 'Items', 'Total', 'Payment', 'Cashier', 'Status']];
    for (const o of rowsToExport) {
      const items = Array.isArray(o.pos_order_items) ? o.pos_order_items.map((i) => `${i.item_name} x${i.quantity}`).join('; ') : '';
      const breakdown = Array.isArray(o.payment_breakdown) ? o.payment_breakdown : [];
      const paymentLabel = breakdown.length === 1
        ? String(breakdown[0]?.method || 'Tender unavailable')
        : breakdown.length > 1
          ? 'Split tender'
          : 'Tender unavailable';
      rows.push([String(o.id).slice(0, 8), o.created_at || '', o.walk_in_name || '', items, Number.isFinite(Number(o.total)) ? String(o.total) : 'Amount unavailable', paymentLabel, o.cashier_name || '', o.status || '']);
    }
    return rows.map((r) => r.join(',')).join('\n');
  });

  // ── Sync ───────────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-sync-status', () => {
    const queue = readSyncQueue();
    return {
      isOnline: state.isOnline,
      syncInProgress: state.syncInProgress,
      pendingCount: queue.filter((i) => i.status === 'pending').length,
      failedCount: queue.filter((i) => i.status === 'failed' || i.status === 'manual_review_required').length,
      syncedCount: queue.filter((i) => i.status === 'synced').length,
      totalItems: queue.length
    };
  });

  ipcMain.handle('pos:get-sync-queue-detail', () => {
    const queue = readSyncQueue();
    const ENTITY_META = {
      pos_order: { isFinancial: true, displayName: 'Order', manualReviewAction: 'Retry or void locally' },
      pos_return: { isFinancial: true, displayName: 'Return', manualReviewAction: 'Retry or contact admin' },
      pos_void: { isFinancial: true, displayName: 'Void', manualReviewAction: 'Retry or contact admin' },
      pos_cashup: { isFinancial: true, displayName: 'Cash-Up', manualReviewAction: 'Retry or re-enter cash-up' },
      pos_menu_item: { isFinancial: false, displayName: 'Menu Item', manualReviewAction: 'Retry or edit menu item' },
      pos_table: { isFinancial: false, displayName: 'Table', manualReviewAction: 'Retry or edit table' },
      pos_tab: { isFinancial: false, displayName: 'Tab', manualReviewAction: 'Retry or edit tab' },
      pos_shift_open: { isFinancial: true, displayName: 'Open Shift', manualReviewAction: 'Retry or open shift online' },
      pos_shift_close: { isFinancial: true, displayName: 'Close Shift', manualReviewAction: 'Retry or close shift online' },
      pos_ticket: { isFinancial: false, displayName: 'Ticket', manualReviewAction: 'Retry or update ticket' },
      pos_config: { isFinancial: false, displayName: 'Config', manualReviewAction: 'Retry or save config online' }
    };
    return queue.map((item) => {
      const meta = ENTITY_META[item.entityType] || { isFinancial: false, displayName: item.entityType, manualReviewAction: 'Retry' };
      const dependency = item.dependsOn ? queue.find((q) => q.id === item.dependsOn) : null;
      const dependencyState = dependency ? dependency.status : null;
      return {
        id: item.id,
        entityType: item.entityType,
        functionName: item.functionName,
        status: item.status,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        attempts: item.attempts,
        lastError: item.lastError,
        dependsOn: item.dependsOn,
        isFinancial: meta.isFinancial,
        dependencyState,
        displayName: meta.displayName,
        manualReviewAction: meta.manualReviewAction,
        canRetry: item.status === 'failed' || item.status === 'manual_review_required'
      };
    });
  });

  /** Existing POS cache rows read for local sync updates; cache JSON remains unvalidated. */
  /** @typedef {{id: string, [key: string]: unknown}} LegacyLocalCacheEntityExpectedView */
  /** @param {'pos_order'|'pos_return'|'pos_cashup'|'pos_ticket'|'pos_menu_item'|'pos_table'|'pos_tab'|'pos_shift_open'|'pos_shift_close'} entityType @param {string} entityId @param {Record<string, unknown>} patch */
  function patchLocalCacheState(entityType, entityId, patch) {
    if (entityType === 'pos_order' || entityType === 'pos_return') {
      patchLocalOrderState(entityId, patch);
    } else if (entityType === 'pos_cashup') {
      patchLocalCashupState(entityId, patch);
    } else if (entityType === 'pos_ticket') {
      patchLocalTicketState(entityId, patch);
    } else if (entityType === 'pos_menu_item') {
      const cached = /** @type {LegacyLocalCacheEntityExpectedView[]} */ (readCache('pos-menu-items'));
      const idx = cached.findIndex((c) => c.id === entityId);
      if (idx >= 0) { cached[idx] = { ...cached[idx], ...patch }; writeCache('pos-menu-items', cached); }
    } else if (entityType === 'pos_table') {
      const cached = /** @type {LegacyLocalCacheEntityExpectedView[]} */ (readCache('pos-tables'));
      const idx = cached.findIndex((c) => c.id === entityId);
      if (idx >= 0) { cached[idx] = { ...cached[idx], ...patch }; writeCache('pos-tables', cached); }
    } else if (entityType === 'pos_tab') {
      const cached = /** @type {LegacyLocalCacheEntityExpectedView[]} */ (readCache('pos-tabs'));
      const idx = cached.findIndex((c) => c.id === entityId);
      if (idx >= 0) { cached[idx] = { ...cached[idx], ...patch }; writeCache('pos-tabs', cached); }
    } else if (entityType === 'pos_shift_open' || entityType === 'pos_shift_close') {
      const cached = /** @type {LegacyLocalCacheEntityExpectedView[]} */ (readCache('pos-shifts'));
      const idx = cached.findIndex((c) => c.id === entityId);
      if (idx >= 0) { cached[idx] = { ...cached[idx], ...patch }; writeCache('pos-shifts', cached); }
    }
  }

  ipcMain.handle('pos:sync-retry', async () => {
    if (state.syncInProgress) return { skipped: true };
    if (!state.isOnline || !state.supabase) return { skipped: true, reason: 'offline' };
    const syncLodgeId = normalizeUuid(state.currentUser?.lodge_id);
    if (!syncLodgeId || syncLodgeId !== normalizeUuid(state.lodgeId)) {
      return { skipped: true, reason: 'verified_business_login_required' };
    }
    try {
      await assertLegacyCloudBusinessAllowed(syncLodgeId, readCurrentCloudBusinessClassification(syncLodgeId));
    } catch (error) {
      return { skipped: true, reason: 'business_admission_blocked', message: error?.message || 'The business could not be verified for cloud queue replay.' };
    }
    state.syncInProgress = true;
    try {
      const queue = readSyncQueue();
      let synced = 0, failed = 0;

      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        if (item.status !== 'pending' && item.status !== 'failed') continue;
        if (!isQueueItemReady(item, queue)) continue;

        // Recheck the same-business commercial identity immediately before
        // each cloud RPC. If admission changes, leave this item and every
        // dependent row untouched for an approved reconciliation.
        try {
          if (normalizeUuid(state.currentUser?.lodge_id) !== syncLodgeId || normalizeUuid(state.lodgeId) !== syncLodgeId) {
            return { synced, failed, skipped: true, reason: 'verified_business_login_required' };
          }
          await assertLegacyCloudBusinessAllowed(syncLodgeId, readCurrentCloudBusinessClassification(syncLodgeId));
        } catch (error) {
          return { synced, failed, skipped: true, reason: 'business_admission_blocked', message: error?.message || 'The business could not be verified for cloud queue replay.' };
        }

        queue[i] = markItemSyncing(item);
        journalQueueState(item, { status: 'syncing', updatedAt: queue[i].updatedAt });
        writeSyncQueue(queue);

        try {
          const replayPayload = resolveLegacyQueuePayload(item.payload);
          const authoritativeReplayPayload = item.functionName === 'create_pos_order_v3'
            ? {
                ...replayPayload,
                payload: adaptLegacyPosOrderFinancialPayload(replayPayload?.payload)
              }
            : replayPayload;
          const { data: result, error } = await state.supabase.rpc(item.functionName, authoritativeReplayPayload);
          if (error) throw new Error(error.message);
          if (result?.success === false && result?.error) throw new Error(result.error);

          queue[i] = markItemSynced(item);
          journalQueueState(item, { status: 'synced', updatedAt: queue[i].updatedAt });
          synced++;

          patchLocalCacheState(item.entityType, item.entityId, {
            _pending_sync: false,
            _sync_state: 'synced',
            _server_id: result?.id || item.entityId,
            _synced_at: new Date().toISOString()
          });
        } catch (err) {
          if (isNetworkError(err)) {
            queue[i] = markItemFailed(item, err.message);
          } else {
            queue[i] = { ...markItemFailed(item, err.message), status: 'manual_review_required' };
          }
          journalQueueState(item, {
            status: queue[i].status,
            attempts: queue[i].attempts,
            lastError: queue[i].lastError,
            updatedAt: queue[i].updatedAt
          });
          failed++;

          patchLocalCacheState(item.entityType, item.entityId, {
            _sync_state: 'manual_review_required',
            _sync_error: err.message
          });
        }
        writeSyncQueue(queue);
      }

      if (synced > 0) await refreshRemoteOrders();
      refreshLegacyInventoryProjection();
      await publishLegacyPosDeviceHealth().catch(() => {});
      return { synced, failed };
    } finally {
      state.syncInProgress = false;
    }
  });

  // ── Settings ───────────────────────────────────────────────────────────────
  ipcMain.handle('pos:get-settings', async () => {
    const withCommercialContext = async (settings) => {
      if (!settings || typeof settings !== 'object') return settings;
      let entitlement = /** @type {LegacyCommercialEntitlementExpectedView|null} */ (readObjectCacheForCurrentLodge('trial_status'));
      if (state.isOnline && state.supabase && hasLodgeContext()) {
        try {
          const { data, error } = await state.supabase.rpc('get_lodge_entitlement', { p_lodge_id: requireLodgeContext() });
          if (!error && data && typeof data === 'object') {
            entitlement = /** @type {LegacyCommercialEntitlementExpectedView} */ (data);
          }
        } catch {}
      }
      return { ...settings, commercial_entitlement: entitlement || null };
    };
    if (state.isOnline && state.supabase && hasLodgeContext()) {
      try {
        const { data, error } = await state.supabase.from('settings').select('*').eq('lodge_id', requireLodgeContext()).maybeSingle();
        if (!error && data) {
          writeCache('settings', data);
          return await withCommercialContext(data);
        }
      } catch {}
      const cached = readObjectCacheForCurrentLodge('settings');
      if (cached) return await withCommercialContext(cached);
      return null;
    }
    const cached = readObjectCacheForCurrentLodge('settings');
    if (cached) return await withCommercialContext(cached);
    return null;
  });

  ipcMain.handle('pos:get-user-pos-access', () => ({ outletFilter: getUserOutletFilter() }));
  ipcMain.handle('pos:get-app-version', () => app.getVersion());
  ipcMain.handle('pos:get-low-resource-config', () => state.lowResource);
  ipcMain.handle('pos:get-mesh-status', () => ({ ...state.meshStatus }));
  ipcMain.handle('pos:mesh-sync-now', async () => {
    await legacyMeshController?.syncNow?.();
    return { ...state.meshStatus };
  });
  ipcMain.handle('pos:mesh-refresh-discovery', async () => {
    const next = await legacyMeshController?.refreshDiscovery?.();
    return next || { ...state.meshStatus };
  });
  ipcMain.handle('pos:mesh-connect-manual', async (_event, address) => {
    return legacyMeshController?.connectManual?.(address);
  });

  ipcMain.handle('pos:update-get-state', () => ({
    ...updateState,
    safety: getUpdateInstallSafety()
  }));

  ipcMain.handle('pos:update-get-install-safety', () => getUpdateInstallSafety());

  ipcMain.handle('pos:update-check', async () => checkForPosUpdates());

  ipcMain.handle('pos:update-download', async () => {
    if (!app.isPackaged) {
      const devState = setUpdateState({ phase: 'dev', error: '', progress: null });
      return { success: true, dev: true, state: devState };
    }
    if (!state.isOnline) {
      const offlineState = setUpdateState({
        phase: 'offline',
        error: 'Connect to the internet before downloading updates.',
        progress: null
      });
      return { success: false, offline: true, error: offlineState.error, state: offlineState };
    }
    try {
      setUpdateState({ phase: 'downloading', error: '' });
      await autoUpdater.downloadUpdate();
      return { success: true, state: { ...updateState } };
    } catch (error) {
      const next = setUpdateState({
        phase: 'error',
        error: error?.message || 'Update download failed.',
        progress: null
      });
      return { success: false, error: next.error, state: next };
    }
  });

  ipcMain.handle('pos:update-install', (_event, options = {}) => {
    const safety = getUpdateInstallSafety();
    if (safety.blocked && options.force !== true) {
      return { success: false, blocked: true, safety, error: 'Finish sync and close shifts before installing the update.' };
    }
    if (!app.isPackaged) return { success: true, dev: true, safety };
    setUpdateState({ phase: 'installing', error: '' });
    autoUpdater.quitAndInstall(false, true);
    return { success: true, safety };
  });

  ipcMain.handle('pos:get-inventory-diagnostics', async () => {
    const lodgeId = hasLodgeContext() ? requireLodgeContext() : null;
    if (!lodgeId) return { error: 'No lodge context' };
    const cachedInventory = readInventoryCache();
    const cachedOutlets = readArrayCacheForCurrentLodge('outlets');
    const cachedMenuItems = readMenuCache();
    /** @type {{lodge_id: string, outlet_filter: unknown, cached_count: number, remote_count: number|null, bar_outlet_count: number|null, bar_outlet_ids: unknown[], bar_outlet_names: unknown[], linked_menu_inventory_count: number, unlinked_bar_inventory_count: number|null, error: unknown}} */
    const result = {
      lodge_id: lodgeId,
      outlet_filter: getUserOutletFilter(),
      cached_count: cachedInventory.length,
      remote_count: null,
      bar_outlet_count: null,
      bar_outlet_ids: [],
      bar_outlet_names: [],
      linked_menu_inventory_count: cachedMenuItems.filter((item) => item.inventory_item_id).length,
      unlinked_bar_inventory_count: null,
      error: null
    };
    let inventoryRows = cachedInventory;
    let outletRows = cachedOutlets;
    if (state.isOnline && state.supabase) {
      try {
        const [inventoryResult, outletResult] = await Promise.all([
          state.supabase.from('inventory_items')
            .select('id, name, category, outlet_id').eq('lodge_id', lodgeId),
          state.supabase.from('outlets')
            .select('id, name, type, is_active').eq('lodge_id', lodgeId)
        ]);
        if (inventoryResult.error) {
          result.error = inventoryResult.error.message;
        } else {
          inventoryRows = inventoryResult.data || [];
          result.remote_count = inventoryRows.length;
        }
        if (!outletResult.error && outletResult.data) {
          outletRows = outletResult.data.filter((/** @type {Record<string, unknown>} */ outlet) => outlet?.is_active !== false);
        }
      } catch (e) {
        result.error = (/** @type {{message?: unknown}|null|undefined} */ (e))?.message || 'Query failed';
      }
    }
    const isBarOutlet = (/** @type {Record<string, unknown>} */ outlet) => {
      const text = `${outlet?.name || ''} ${outlet?.type || ''}`.toLowerCase();
      return text.includes('bar') || text.includes('beverage') || text.includes('drink');
    };
    const barOutlets = (outletRows || []).filter(isBarOutlet);
    const barOutletIds = barOutlets.map((outlet) => outlet.id).filter(Boolean);
    const linkedInventoryIds = new Set(cachedMenuItems.map((item) => item.inventory_item_id).filter(Boolean));
    const barInventoryRows = barOutletIds.length > 0
      ? (inventoryRows || []).filter((item) => barOutletIds.includes(item.outlet_id))
      : (inventoryRows || []).filter((item) => {
          const text = `${item?.name || ''} ${item?.category || ''}`.toLowerCase();
          return text.includes('bar') || text.includes('beer') || text.includes('wine') || text.includes('spirit') || text.includes('drink');
        });
    result.bar_outlet_ids = barOutletIds;
    result.bar_outlet_names = barOutlets.map((outlet) => outlet.name).filter(Boolean);
    result.bar_outlet_count = barInventoryRows.length;
    result.unlinked_bar_inventory_count = barInventoryRows.filter((item) => !linkedInventoryIds.has(item.id)).length;
    return result;
  });

  ipcMain.handle('pos:get-window-state', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { isFullscreen: false };
    return { isFullscreen: win.isFullScreen() };
  });

  ipcMain.handle('pos:toggle-fullscreen', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { isFullscreen: false };
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return { isFullscreen: next };
  });

  ipcMain.handle('pos:bootstrap-reference-data', async () => {
    /** The existing handler result preserves the current no-context and caught-error fields. */
    /** @type {{menu: boolean, inventory: boolean, settings: boolean, error: unknown, settingsData?: unknown}} */
    const results = { menu: false, inventory: false, settings: false, error: null };
    try {
      const lodgeId = hasLodgeContext() ? requireLodgeContext() : null;
      if (!lodgeId) {
        results.error = 'No lodge selected. Please log in and select a lodge.';
        return results;
      }
      if (state.isOnline && state.supabase) {
        const [menuResult, inventoryResult, settingsResult] = await Promise.allSettled([
          state.supabase.from('pos_menu_items')
            .select('id, name, category, price, is_available, barcode, inventory_item_id, depletion_qty, outlet_id, template_kind, lodge_id, created_at, updated_at')
            .eq('lodge_id', lodgeId).order('category').order('name').limit(state.lowResource.menuLimit),
          state.supabase.from('inventory_items')
            .select(INVENTORY_ITEM_SELECT).eq('lodge_id', lodgeId),
          state.supabase.from('settings').select('*').eq('lodge_id', lodgeId).maybeSingle()
        ]);
        if (menuResult.status === 'fulfilled' && !menuResult.value.error && menuResult.value.data?.length > 0) {
          writeCache('pos-menu-items', menuResult.value.data);
          results.menu = true;
        } else if (menuResult.status === 'fulfilled' && !menuResult.value.error && (!menuResult.value.data || menuResult.value.data.length === 0)) {
          const cached = readMenuCache();
          if (cached && cached.length > 0) results.menu = true;
        }
        if (inventoryResult.status === 'fulfilled' && !inventoryResult.value.error && inventoryResult.value.data?.length > 0) {
          const rows = inventoryResult.value.data.map((/** @type {LegacyInventoryExpectedView} */ item) => ({ ...item, unit_cost: item.latest_unit_cost || 0 }));
          writeCache('inventory-items', rows);
          results.inventory = true;
        } else if (inventoryResult.status === 'fulfilled' && !inventoryResult.value.error && (!inventoryResult.value.data || inventoryResult.value.data.length === 0)) {
          const cached = readInventoryCache();
          if (cached && cached.length > 0) results.inventory = true;
        } else if (inventoryResult.status === 'fulfilled' && inventoryResult.value.error && isMissingInventoryCompatibilityColumnError(inventoryResult.value.error)) {
          const { data: fallbackData, error: fallbackError } = await state.supabase.from('inventory_items')
            .select(INVENTORY_ITEM_LEGACY_SELECT).eq('lodge_id', lodgeId);
          if (!fallbackError && fallbackData?.length > 0) {
            const rows = fallbackData.map((/** @type {LegacyInventoryExpectedView} */ item) => ({ ...item, unit_cost: item.latest_unit_cost || 0 }));
            writeCache('inventory-items', rows);
            results.inventory = true;
          } else {
            const cached = readInventoryCache();
            if (cached && cached.length > 0) results.inventory = true;
          }
        }
        if (settingsResult.status === 'fulfilled' && settingsResult.value.data) {
          writeCache('settings', settingsResult.value.data);
          results.settings = true;
          results.settingsData = settingsResult.value.data;
        } else {
          const cached = readObjectCacheForCurrentLodge('settings');
          if (cached) {
            results.settings = true;
            results.settingsData = cached;
          }
        }
      }
    } catch (e) {
      results.error = (/** @type {{message?: unknown}|null|undefined} */ (e))?.message || 'Bootstrap failed';
    }
    return results;
  });
}

/** @param {unknown} error */
function isMissingInventoryCompatibilityColumnError(error) {
  const msg = String((/** @type {{message?: unknown}|null|undefined} */ (error))?.message || error || '').toLowerCase();
  return msg.includes('column') && (msg.includes('sku') || msg.includes('barcode') || msg.includes('is_active') || msg.includes('updated_at'));
}

// ── Low-memory Electron flags (must be set before app.whenReady) ────────────
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=128');

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

// ── GitHub updater certificate compatibility for Windows POSReady 7 ─────────
// Some supported legacy terminals cannot validate GitHub's modern certificate
// chain. Keep this exception limited to the known GitHub release hosts used by
// electron-updater. Supabase and every other connection retain normal checks.
const GITHUB_UPDATE_CERT_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'githubusercontent.com',
  'raw.githubusercontent.com'
]);

function isGitHubUpdateCertificateHost(url = '') {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return GITHUB_UPDATE_CERT_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  if (isGitHubUpdateCertificateHost(url)) {
    event.preventDefault();
    callback(true);
    return;
  }
  callback(false);
});

// ── App Lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    callback(isGitHubUpdateCertificateHost(request.hostname || request.url) ? 0 : -3);
  });
  state.cacheDir = getCacheDir();
  state.localConfig = readLocalConfig();
  state.runtimeConfig = readRuntimeConfig();
  state.lowResource = getLowResourceConfig(state.localConfig?.lowResource || {});
  // Resolve the device's trusted authority before starting Supabase, replaying
  // the legacy cloud queue, or joining the legacy mesh. A committed or damaged
  // local profile holds all of those cloud paths closed.
  legacyBarLocalRuntime = new LegacyBarLocalRuntime({ userDataPath: app.getPath('userData'), safeStorage });
  const localAuthorityCommitted = legacyBarLocalRuntime.status().authority_mode === 'bar_local';
  const cloudStartupDisabled = localAuthorityCommitted || legacyBarLocalRuntime.cloudStartupDeferred;
  if (cloudStartupDisabled) {
    state.isOnline = false;
  } else {
    recoverFinancialQueue();
    startLegacyMesh();
    const supabaseConfig = resolveSupabaseConfig();
    if (supabaseConfig?.url && supabaseConfig?.key) {
      initSupabase(supabaseConfig.url, supabaseConfig.key);
    }
  }
  registerIpcHandlers();
  createWindow();
  if (!cloudStartupDisabled) setupAutoUpdater();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      if (!cloudStartupDisabled) setupAutoUpdater();
    }
  });
});

app.on('before-quit', () => {
  legacyMeshController?.stop?.();
  legacyBarLocalRuntime?.close?.();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
