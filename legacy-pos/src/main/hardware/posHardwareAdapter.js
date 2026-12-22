// @ts-check
import fs from 'fs';
import net from 'net';
import { isLocalHardwareTarget, isLocalTerminalBridgeUrl } from '../../../../src/shared/localHardwareNetwork.js';
import {
  appendTerminalDispatch,
  claimTerminalDispatch,
  hasTerminalDispatchElectronApp,
  normalizeTerminalReservation,
  recoverTerminalDispatches,
  terminalDispatchJournalPath,
  transitionTerminalDispatch
} from './terminalDispatchJournal.js';

// The separate Legacy process supplies its live profile detector at startup.
// Until then, only local peripheral destinations are permitted.
let localHardwareOnly = () => true;
export function setLegacyLocalHardwarePolicy(detector) { localHardwareOnly = detector; }

/**
 * Input views at the hardware boundary describe fields read by this adapter.
 * Persisted settings and provider/cache rows are not runtime-validated here.
 * @typedef {Record<string, unknown>} HardwareSettingsExpectedData
 * @typedef {Record<string, unknown>} ReceiptOrderExpectedView
 * @typedef {Record<string, unknown>} ReceiptBusinessExpectedView
 * @typedef {Record<string, unknown>} ReceiptItemExpectedView
 * @typedef {Record<string, unknown>} ReceiptPaymentExpectedView
 * @typedef {{openDrawer?: unknown, includeWebsite?: unknown, defaultFooter?: unknown}} ReceiptBuildOptionsExpectedView
 * @typedef {{
 *   receipt_printer_name: string,
 *   receipt_paper_width: unknown,
 *   receipt_print_mode: 'escpos' | 'windows',
 *   auto_print_receipts: boolean,
 *   receipt_cut_enabled: boolean,
 *   cash_drawer_enabled: boolean,
 *   cash_drawer_command: unknown,
 *   cash_drawer_open_on_cash: boolean,
 *   cash_drawer_open_timing: 'before_receipt' | 'after_payment',
 *   cash_drawer_pin: '1' | '0',
 *   cash_drawer_pulse_on_ms: number,
 *   cash_drawer_pulse_off_ms: number,
 *   escpos_enabled: boolean,
 *   escpos_connection_type: string,
 *   escpos_network_host: string,
 *   escpos_network_port: number,
 *   escpos_printer_path: string,
 *   escpos_codepage: unknown,
 *   escpos_timeout_ms: number,
 *   payment_terminal_provider: string,
 *   payment_terminal_name: string,
 *   payment_terminal_mode: 'manual' | 'local_bridge' | 'provider_api',
 *   payment_terminal_bridge_url: string,
 *   payment_terminal_timeout_ms: number,
 *   customer_display_enabled: boolean,
 *   updated_at: unknown
 * }} NormalizedHardwareAdapterSettings
 * @typedef {{type: 'network', host: string, port: number} | {type: 'path', path: string}} RawPrinterTarget
 * @typedef {Record<string, unknown>} PaymentTerminalBridgeReplyExpectedView
 */

const ESC = 0x1b;
const GS = 0x1d;

const DEFAULT_NETWORK_PORT = 9100;
const DEFAULT_TIMEOUT_MS = 8000;

/** @param {unknown} value @param {boolean} [fallback] @returns {boolean} */
function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return value === true || value === 'true' || value === 1 || value === '1';
}

/** @param {unknown} value @param {number} [fallback] @returns {number} */
function toNumber(value, fallback = 0) {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

/** @param {unknown} value @param {number} fallback @param {number} min @param {number} max @returns {number} */
function clampNumber(value, fallback, min, max) {
  return Math.max(min, Math.min(max, toNumber(value, fallback)));
}

/** @param {unknown} value @returns {number} */
function normalizeMoney(value) {
  const amount = Number(value || 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

/** @param {unknown} value @returns {string} */
function stripControl(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

/** @param {unknown} value @returns {string} */
function sanitizeText(value) {
  return String(value || '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2022\u00b7]/g, '-')
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '?');
}

/** @param {unknown} [value] @returns {Buffer} */
function textBuffer(value = '') {
  return Buffer.from(sanitizeText(value), 'latin1');
}

/** @param {number[]} [values] @returns {Buffer} */
function commandBuffer(values = []) {
  return Buffer.from(values);
}

/** @param {unknown} [codepage] @returns {number} */
function escposCodepageByte(codepage = 'cp437') {
  const normalized = String(codepage || '').toLowerCase();
  if (normalized === 'cp850') return 2;
  if (normalized === 'cp858') return 19;
  if (normalized === 'cp860') return 3;
  if (normalized === 'cp863') return 4;
  if (normalized === 'cp865') return 5;
  return 0;
}

/** @param {unknown} [width] @returns {number} */
function paperColumns(width = '80mm') {
  const normalized = String(width || '').toLowerCase();
  if (normalized.includes('58')) return 32;
  if (normalized.includes('a4')) return 48;
  return 42;
}

/** @param {unknown} value @param {number} width @returns {string[]} */
function wrapText(value, width) {
  const words = sanitizeText(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      line = word;
    } else if (`${line} ${word}`.length <= width) {
      line = `${line} ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/** @param {unknown} left @param {unknown} right @param {number} width @returns {string[]} */
function twoColumn(left, right, width) {
  const safeRight = sanitizeText(right);
  const rightWidth = Math.min(width, safeRight.length);
  const leftWidth = Math.max(1, width - rightWidth - 1);
  const leftLines = wrapText(left, leftWidth);
  return leftLines.map((line, index) => {
    if (index > 0) return line;
    return `${line.padEnd(leftWidth, ' ')} ${safeRight.slice(0, rightWidth).padStart(rightWidth, ' ')}`;
  });
}

/** @param {unknown} pathValue @returns {string} */
function normalizeDevicePath(pathValue) {
  const raw = stripControl(pathValue);
  if (/^(com|lpt)\d+:?$/i.test(raw)) {
    return `\\\\.\\${raw.replace(/:$/, '')}`;
  }
  return raw;
}

/** @param {unknown} pathValue @returns {{host: string, port: number} | null} */
function parseNetworkPath(pathValue) {
  const raw = stripControl(pathValue);
  if (!raw) return null;
  const tcpMatch = raw.match(/^tcp:\/\/([^:/]+)(?::(\d+))?$/i);
  if (tcpMatch) {
    return {
      host: tcpMatch[1],
      port: clampNumber(tcpMatch[2], DEFAULT_NETWORK_PORT, 1, 65535)
    };
  }
  const hostPortMatch = raw.match(/^([a-z0-9.-]+):(\d+)$/i);
  if (hostPortMatch) {
    return {
      host: hostPortMatch[1],
      port: clampNumber(hostPortMatch[2], DEFAULT_NETWORK_PORT, 1, 65535)
    };
  }
  return null;
}

/** @param {HardwareSettingsExpectedData} settings @returns {RawPrinterTarget | null} */
function inferRawTarget(settings) {
  const connectionType = String(settings.escpos_connection_type || 'network').toLowerCase();
  const pathTarget = stripControl(settings.escpos_printer_path);
  const parsedPath = parseNetworkPath(pathTarget);

  if (connectionType === 'network' || parsedPath) {
    return {
      type: 'network',
      host: stripControl(settings.escpos_network_host) || parsedPath?.host || pathTarget,
      port: clampNumber(settings.escpos_network_port || parsedPath?.port, DEFAULT_NETWORK_PORT, 1, 65535)
    };
  }

  if (connectionType === 'path' || connectionType === 'share' || connectionType === 'serial') {
    return { type: 'path', path: normalizeDevicePath(pathTarget) };
  }

  if (pathTarget) {
    return { type: 'path', path: normalizeDevicePath(pathTarget) };
  }

  return null;
}

/**
 * @param {HardwareSettingsExpectedData} [settings]
 * @returns {NormalizedHardwareAdapterSettings}
 */
export function normalizePosHardwareSettings(settings = {}) {
  const escposEnabled = toBool(settings.escpos_enabled, false);
  const receiptPrintMode = String(
    settings.receipt_print_mode || (escposEnabled ? 'escpos' : 'windows')
  ).toLowerCase();
  const paymentMode = String(settings.payment_terminal_mode || 'manual').toLowerCase();
  return {
    receipt_printer_name: stripControl(settings.receipt_printer_name),
    receipt_paper_width: settings.receipt_paper_width || '80mm',
    receipt_print_mode: receiptPrintMode === 'escpos' ? 'escpos' : 'windows',
    auto_print_receipts: toBool(settings.auto_print_receipts, false),
    receipt_cut_enabled: toBool(settings.receipt_cut_enabled, true),
    cash_drawer_enabled: toBool(settings.cash_drawer_enabled, false),
    cash_drawer_command: settings.cash_drawer_command || 'ESC/POS kick',
    cash_drawer_open_on_cash: toBool(settings.cash_drawer_open_on_cash, false),
    cash_drawer_open_timing: settings.cash_drawer_open_timing === 'before_receipt'
      ? 'before_receipt' : 'after_payment',
    cash_drawer_pin: settings.cash_drawer_pin === '1' ? '1' : '0',
    cash_drawer_pulse_on_ms: clampNumber(settings.cash_drawer_pulse_on_ms, 50, 10, 2550),
    cash_drawer_pulse_off_ms: clampNumber(settings.cash_drawer_pulse_off_ms, 250, 10, 2550),
    escpos_enabled: escposEnabled || receiptPrintMode === 'escpos',
    escpos_connection_type: String(settings.escpos_connection_type || 'network').toLowerCase(),
    escpos_network_host: stripControl(settings.escpos_network_host),
    escpos_network_port: clampNumber(settings.escpos_network_port, DEFAULT_NETWORK_PORT, 1, 65535),
    escpos_printer_path: stripControl(settings.escpos_printer_path),
    escpos_codepage: settings.escpos_codepage || 'cp437',
    escpos_timeout_ms: clampNumber(settings.escpos_timeout_ms, DEFAULT_TIMEOUT_MS, 1500, 60000),
    payment_terminal_provider: stripControl(settings.payment_terminal_provider),
    payment_terminal_name: stripControl(settings.payment_terminal_name),
    payment_terminal_mode: ['manual', 'local_bridge', 'provider_api'].includes(paymentMode)
      ? paymentMode : 'manual',
    payment_terminal_bridge_url: stripControl(settings.payment_terminal_bridge_url),
    payment_terminal_timeout_ms: clampNumber(settings.payment_terminal_timeout_ms, DEFAULT_TIMEOUT_MS, 1500, 60000),
    customer_display_enabled: toBool(settings.customer_display_enabled, false),
    updated_at: settings.updated_at || null
  };
}

export function buildCashDrawerPulse(settings = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  const pin = normalized.cash_drawer_pin === '1' ? 1 : 0;
  const on = Math.round(normalized.cash_drawer_pulse_on_ms / 2);
  const off = Math.round(normalized.cash_drawer_pulse_off_ms / 2);
  return commandBuffer([ESC, 0x70, pin, Math.max(1, Math.min(255, on)), Math.max(1, Math.min(255, off))]);
}

/** @param {ReceiptOrderExpectedView} [order] @returns {boolean} */
function isCashOrder(order = {}) {
  /** @type {unknown[]} */
  const payments = Array.isArray(order.payment_breakdown)
    ? order.payment_breakdown
    : typeof order.payment_breakdown === 'string'
      ? (() => { try { const parsed = JSON.parse(order.payment_breakdown); return Array.isArray(parsed) ? /** @type {unknown[]} */ (parsed) : []; } catch { return []; } })()
      : [];
  // The pre-existing array guard does not validate persisted elements.
  return payments.some((payment) => String((/** @type {ReceiptPaymentExpectedView} */ (payment)).method || '').toLowerCase() === 'cash'
    && normalizeMoney((/** @type {ReceiptPaymentExpectedView} */ (payment)).amount) > 0);
}

/** @param {Buffer[]} buffers @param {unknown} [value] */
function pushText(buffers, value = '') {
  buffers.push(textBuffer(`${value}\n`));
}

/** @param {Buffer[]} buffers @param {string} [align] */
function pushAlign(buffers, align = 'left') {
  const code = align === 'center' ? 1 : align === 'right' ? 2 : 0;
  buffers.push(commandBuffer([ESC, 0x61, code]));
}

/** @param {Buffer[]} buffers @param {boolean} enabled */
function pushBold(buffers, enabled) {
  buffers.push(commandBuffer([ESC, 0x45, enabled ? 1 : 0]));
}

/** @param {Buffer[]} buffers @param {number} width @param {string} [value] */
function pushRule(buffers, width, value = '-') {
  pushText(buffers, value.repeat(width));
}

/** @param {unknown} currency @param {unknown} value @returns {string} */
function formatCurrency(currency, value) {
  return `${currency || 'P'} ${normalizeMoney(value).toFixed(2)}`;
}

/** @param {unknown} value @returns {number | null} */
function recordedMoney(value) {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

/** @param {ReceiptItemExpectedView} [item] @returns {number | null} */
function recordedItemAmount(item = {}) {
  for (const key of ['net_subtotal', 'subtotal', 'gross_subtotal']) {
    const amount = recordedMoney(item?.[key]);
    if (amount !== null) return amount;
  }
  return null;
}

/**
 * Existing Array.isArray checks retain their behavior but do not validate rows.
 * @param {ReceiptOrderExpectedView} order
 * @returns {ReceiptItemExpectedView[]}
 */
function receiptItems(order) {
  return Array.isArray(order?.pos_order_items) ? order.pos_order_items : Array.isArray(order?.items) ? order.items : [];
}

/**
 * Existing Array.isArray checks retain their behavior but do not validate rows.
 * @param {ReceiptOrderExpectedView} order
 * @returns {ReceiptPaymentExpectedView[]}
 */
function receiptPayments(order) {
  if (Array.isArray(order?.payment_breakdown)) return order.payment_breakdown;
  if (typeof order?.payment_breakdown === 'string') {
    try {
      const parsed = JSON.parse(order.payment_breakdown);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * @param {ReceiptOrderExpectedView} [order]
 * @param {ReceiptBusinessExpectedView} [business]
 * @param {HardwareSettingsExpectedData} [settings]
 * @param {ReceiptBuildOptionsExpectedView} [options]
 * @returns {Buffer}
 */
export function buildEscPosReceipt(order = {}, business = {}, settings = {}, options = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  const width = paperColumns(normalized.receipt_paper_width);
  const currency = business.currency || 'P';
  const receiptNo = order.receipt_number ||
    (order?._pending_sync === true ? 'PROVISIONAL — PENDING SERVER NUMBER' : 'RECEIPT NUMBER UNAVAILABLE');
  const provisional = order?._pending_sync === true;
  const buffers = [
    commandBuffer([ESC, 0x40]),
    commandBuffer([ESC, 0x74, escposCodepageByte(normalized.escpos_codepage)])
  ];

  if (options.openDrawer === 'before') buffers.push(buildCashDrawerPulse(normalized));

  pushAlign(buffers, 'center');
  pushBold(buffers, true);
  pushText(buffers, business.lodge_name || business.company_name || 'Tsa Bonno POS Legacy');
  pushBold(buffers, false);
  for (const line of [business.company_name, business.address, business.city, business.country].filter(Boolean)) {
    for (const wrapped of wrapText(line, width)) pushText(buffers, wrapped);
  }
  if (options.includeWebsite === true && business.website) {
    for (const wrapped of wrapText(business.website, width)) pushText(buffers, wrapped);
  }
  if (business.phone || business.email) {
    for (const wrapped of wrapText([business.phone, business.email].filter(Boolean).join(' / '), width)) {
      pushText(buffers, wrapped);
    }
  }
  if (business.vat_number) pushText(buffers, `VAT No: ${business.vat_number}`);

  pushAlign(buffers, 'left');
  pushRule(buffers, width);
  if (provisional) {
    pushText(buffers, 'PROVISIONAL — PENDING SERVER CONFIRMATION');
    pushText(buffers, 'Amounts remain estimates until the server confirms this sale.');
    pushRule(buffers, width);
  }
  pushText(buffers, `Receipt: ${receiptNo}`);
  pushText(buffers, `Date: ${new Date(order.created_at || Date.now()).toLocaleString('en-GB')}`);
  if (order.cashier_name) pushText(buffers, `Cashier: ${order.cashier_name}`);
  if (order.outlet_name) pushText(buffers, `Outlet: ${order.outlet_name}`);
  if (order.table_name) pushText(buffers, `Table: ${order.table_name}`);
  if (order.walk_in_name) pushText(buffers, `Guest: ${order.walk_in_name}`);
  if (order.room_id) pushText(buffers, 'Guest: Room guest');
  pushRule(buffers, width);

  for (const item of receiptItems(order)) {
    const quantity = normalizeMoney(item.quantity || 0);
    const unitPrice = recordedMoney(item.unit_price ?? item.price);
    const total = recordedItemAmount(item);
    for (const line of wrapText(item.item_name || 'Item', width)) pushText(buffers, line);
    const unitLabel = unitPrice === null ? 'Unit price unavailable' : `${quantity} x ${formatCurrency(currency, unitPrice)}`;
    const amountLabel = total === null ? 'Amount unavailable' : formatCurrency(currency, total);
    pushText(buffers, twoColumn(unitLabel, amountLabel, width)[0]);
    const modifierText = [
      // The existing array test does not validate persisted modifier rows.
      ...(Array.isArray(item.modifiers) ? /** @type {unknown[]} */ (item.modifiers).map((modifier) => (/** @type {Record<string, unknown>} */ (modifier)).name).filter(Boolean) : []),
      item.item_notes
    ].filter(Boolean).join(', ');
    if (modifierText) {
      for (const line of wrapText(`  ${modifierText}`, width)) pushText(buffers, line);
    }
  }

  pushRule(buffers, width);
  const localBarAuthority = order._authority_mode === 'bar_local' || order.authority_mode === 'bar_local';
  const inclusiveTax = localBarAuthority && order.tax_mode === 'inclusive';
  const taxLabel = inclusiveTax
    ? 'Tax included'
    : localBarAuthority && order.tax_mode !== 'exclusive'
      ? 'Recorded tax (mode unavailable)'
      : 'Tax/VAT';
  /** @type {[string, unknown][]} */
  const totals = [
    [inclusiveTax ? 'Items before discount' : 'Gross', order.gross_total],
    ['Discount', recordedMoney(order.discount_total) !== null && Number(order.discount_total) > 0 ? -Math.abs(Number(order.discount_total)) : null],
    [taxLabel, order.tax_total],
    ['Tip', order.tip_total]
  ].filter(([, v]) => recordedMoney(v) !== null && Number(v) !== 0);
  for (const [label, value] of totals) {
    for (const line of twoColumn(label, formatCurrency(currency, value), width)) pushText(buffers, line);
  }
  pushBold(buffers, true);
  const totalAmount = recordedMoney(order.total);
  for (const line of twoColumn('TOTAL', totalAmount === null ? 'Amount unavailable' : formatCurrency(currency, totalAmount), width)) pushText(buffers, line);
  pushBold(buffers, false);

  const payments = receiptPayments(order);
  if (payments.length) {
    pushRule(buffers, width);
    pushText(buffers, 'Payments');
    for (const payment of payments) {
      const paymentAmount = recordedMoney(payment.amount);
      for (const line of twoColumn(payment.method || 'Tender unavailable', paymentAmount === null ? 'Amount unavailable' : formatCurrency(currency, paymentAmount), width)) {
        pushText(buffers, line);
      }
      if (payment.reference) pushText(buffers, `Ref: ${payment.reference}`);
    }
  } else {
    pushText(buffers, `Method: ${order.payment_method || 'Tender unavailable'}`);
  }

  pushRule(buffers, width);
  pushAlign(buffers, 'center');
  const receiptFooter = stripControl(business.receipt_footer);
  if (receiptFooter) {
    for (const line of wrapText(receiptFooter, width)) pushText(buffers, line);
  } else if (options.defaultFooter !== false) {
    pushText(buffers, 'Thank you for your business');
    pushText(buffers, 'Tsa Bonno POS Legacy');
  }
  pushAlign(buffers, 'left');
  buffers.push(textBuffer('\n\n\n'));

  if (options.openDrawer === 'after') buffers.push(buildCashDrawerPulse(normalized));
  if (normalized.receipt_cut_enabled) buffers.push(commandBuffer([GS, 0x56, 0x42, 0x00]));
  return Buffer.concat(buffers);
}

/**
 * @param {HardwareSettingsExpectedData} [settings]
 * @param {unknown} payload
 */
export async function sendRawEscPos(settings = {}, payload) {
  const normalized = normalizePosHardwareSettings(settings);
  if (!normalized.escpos_enabled && normalized.receipt_print_mode !== 'escpos') {
    return { success: false, error: 'ESC/POS direct mode is not enabled.' };
  }
  const target = inferRawTarget(normalized);
  if (!target || (target.type === 'network' && !target.host) || (target.type === 'path' && !target.path)) {
    return { success: false, error: 'Set an ESC/POS network host, device path, or Windows printer share first.' };
  }
  if (localHardwareOnly() && !isLocalHardwareTarget(target)) {
    return { success: false, error: 'Use a local printer address or local device path for this Bar.' };
  }

  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(/** @type {string | ArrayLike<number>} */ (payload || []));
  try {
    if (target.type === 'network') {
      await sendTcp(target.host, target.port, bytes, normalized.escpos_timeout_ms || DEFAULT_TIMEOUT_MS);
      return { success: true, transport: 'network', target: `${target.host}:${target.port}` };
    }
    await sendPath(target.path, bytes);
    return { success: true, transport: 'path', target: target.path };
  } catch (error) {
    return { success: false, error: (/** @type {{message?: unknown} | null | undefined} */ (error))?.message || 'Could not send ESC/POS command.' };
  }
}

/** @param {string} host @param {number} port @param {Buffer} payload @param {number} [timeoutMs] @returns {Promise<void>} */
function sendTcp(host, port, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    /** @param {Error | undefined} [error] */
    const finish = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error); else resolve();
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.write(payload, (/** @type {Error | undefined} */ error) => {
        if (error) finish(error); else socket.end();
      });
    });
    socket.once('error', finish);
    socket.once('timeout', () => finish(new Error(`Timed out connecting to ${host}:${port}.`)));
    socket.once('close', () => finish());
  });
}

/** @param {string} targetPath @param {Buffer} payload @returns {Promise<void>} */
function sendPath(targetPath, payload) {
  return new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(targetPath);
    stream.once('error', reject);
    stream.once('finish', resolve);
    stream.end(payload);
  });
}

/** @param {{order?: ReceiptOrderExpectedView, business?: ReceiptBusinessExpectedView, settings?: HardwareSettingsExpectedData, openDrawer?: boolean, includeWebsite?: boolean, defaultFooter?: boolean}} [request] */
export async function printEscPosReceipt({ order = {}, business = {}, settings = {}, openDrawer = false, includeWebsite = false, defaultFooter = true } = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  const drawerTiming = openDrawer && normalized.cash_drawer_enabled && isCashOrder(order)
    ? normalized.cash_drawer_open_timing : null;
  const receipt = buildEscPosReceipt(order, business, normalized, {
    openDrawer: drawerTiming === 'before_receipt' ? 'before' : null,
    includeWebsite,
    defaultFooter
  });
  const payload = drawerTiming === 'after_payment'
    ? Buffer.concat([receipt, buildCashDrawerPulse(normalized)])
    : receipt;
  const result = await sendRawEscPos(normalized, payload);
  return result.success
    ? { ...result, message: 'Receipt sent to ESC/POS printer.' }
    : result;
}

/** @param {HardwareSettingsExpectedData} [settings] */
export async function openCashDrawer(settings = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  if (!normalized.cash_drawer_enabled) {
    return { success: false, error: 'Cash drawer is not enabled in POS hardware settings.' };
  }
  const result = await sendRawEscPos(normalized, buildCashDrawerPulse(normalized));
  return result.success
    ? { ...result, message: 'Cash drawer pulse sent.' }
    : result;
}

/** @param {string} [kind] @param {HardwareSettingsExpectedData} [settings] @param {ReceiptBusinessExpectedView} [business] */
export async function testPosHardwareDevice(kind = 'receipt', settings = {}, business = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  if (kind === 'drawer') return openCashDrawer(normalized);
  if (kind === 'payment-terminal') {
    return sendPaymentTerminalTotal(normalized, {
      amount: 1,
      currency: business.currency || 'BWP',
      reference: `TEST-${Date.now()}`,
      test: true
    });
  }
  if (kind === 'escpos' || kind === 'receipt') {
    const testOrder = {
      id: `TEST-${Date.now()}`,
      receipt_number: 'TEST-RECEIPT',
      walk_in_name: 'Hardware Test',
      payment_method: 'cash',
      pos_order_items: [{ item_name: 'Printer test item', quantity: 1, unit_price: 1 }],
      gross_total: 1,
      total: 1,
      created_at: new Date().toISOString()
    };
    return printEscPosReceipt({ order: testOrder, business, settings: normalized, openDrawer: false });
  }
  return {
    success: true,
    kind,
    message: 'Windows printer mode is configured. Use Print Receipt to test.'
  };
}

// §1.1 terminal reply classifier — VERSION terminal-classifier/v2.
// Duplicated VERBATIM in the Modern adapter (src/main/hardware/posHardwareAdapter.js)
// and the Legacy adapter (legacy-pos/src/main/hardware/posHardwareAdapter.js):
// Legacy POS is a separately packaged Electron 22 application whose builder
// ships only legacy-pos/out/**, so it cannot import a module from the Modern
// tree. Keep both copies identical and bump TERMINAL_CLASSIFIER_VERSION in
// both together. A final approval or final no-charge requires ALL of: the
// same request id echoed, the exact minor-unit amount, a currency match and
// a documented provider signal with no contradictory fields.
export const TERMINAL_CLASSIFIER_VERSION = 'terminal-classifier/v2'

/** @param {unknown} value @returns {bigint | null} */
function parseTerminalMinorUnits(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'object') return null
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  if (!match) return null
  return BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'))
}

/**
 * @param {Record<string, unknown>} answer
 * @param {{requestId: unknown, amount: unknown, currency: unknown}} expected
 * @returns {{outcome: string, reason: string, pending: boolean, approvalCode: unknown, providerReference: unknown}}
 */
function classifyTerminalReply(answer, expected) {
  const reply = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : {}
  const approvalCode = reply.approval_code || reply.approvalCode || reply.auth_code || reply.authCode
    || reply.authorization_code || reply.authorizationCode || null
  const providerReference = reply.reference || reply.transaction_id || reply.transactionId
    || reply.rrn || reply.stan || reply.retrieval_reference_number || null
  const providerEvidence = approvalCode || providerReference || null
  const booleanFlags = [reply.approved, reply.authorized, reply.authorised].filter((value) => value === true || value === false)
  const hasApprovalBoolean = booleanFlags.includes(true)
  const hasFailureBoolean = booleanFlags.includes(false)
  const statusValues = [reply.status, reply.state]
    .filter((value) => value !== null && value !== undefined && String(value).trim() !== '')
    .map((value) => String(value).trim().toLowerCase())
  const approvalStatuses = ['approved', 'authorized', 'authorised']
  const noChargeStatuses = ['declined', 'deny', 'denied', 'rejected', 'cancelled', 'canceled', 'reversed']
  const pendingStatuses = ['pending', 'processing', 'unknown']
  const genericFailureStatuses = ['failed', 'failure', 'error']
  const hasApprovalStatus = statusValues.some((value) => approvalStatuses.includes(value))
  const hasNoChargeStatus = statusValues.some((value) => noChargeStatuses.includes(value))
  const pending = statusValues.some((value) => pendingStatuses.includes(value))
  const hasGenericFailureStatus = statusValues.some((value) => genericFailureStatuses.includes(value))
  const responseCode = String(reply.response_code ?? reply.responseCode ?? reply.result_code ?? '').trim()
  const visaApproval = responseCode === '00' && Boolean(approvalCode)
  const hasNonApprovalResponseCode = responseCode !== '' && responseCode !== '00'
  const approvalClaimed = hasApprovalBoolean || hasApprovalStatus || visaApproval
  const contradictory = pending
    || (hasApprovalBoolean && hasFailureBoolean)
    || (hasApprovalStatus && hasNoChargeStatus)
    || (hasApprovalStatus && hasGenericFailureStatus)
    || (approvalClaimed && (hasNoChargeStatus || hasGenericFailureStatus || hasFailureBoolean))
    || (hasNoChargeStatus && (hasApprovalBoolean || hasApprovalStatus || visaApproval || Boolean(approvalCode)))
    || (approvalClaimed && hasNonApprovalResponseCode)
  const echoValues = [reply.request_id, reply.requestId]
    .filter((value) => value !== null && value !== undefined && String(value) !== '')
    .map((value) => String(value))
  const requestEchoMatches = echoValues.length > 0 && echoValues.every((value) => value === String(expected.requestId))
  const requestEchoConflicts = new Set(echoValues).size > 1
  const expectedMinor = parseTerminalMinorUnits(expected.amount)
  const amountFields = [reply.amount, reply.total]
    .filter((value) => value !== null && value !== undefined && String(value).trim() !== '')
  const amountMatches = amountFields.length > 0 && expectedMinor !== null
    && amountFields.every((value) => parseTerminalMinorUnits(value) === expectedMinor)
  const answerCurrency = reply.currency === null || reply.currency === undefined ? '' : String(reply.currency).trim().toUpperCase()
  const currencyMatches = answerCurrency !== '' && answerCurrency === String(expected.currency || 'BWP').trim().toUpperCase()
  const correlated = requestEchoMatches && !requestEchoConflicts && amountMatches && currencyMatches
  if (!contradictory && correlated && approvalClaimed && providerEvidence) {
    return { outcome: 'approved', reason: 'approved', pending, approvalCode, providerReference }
  }
  if (!contradictory && correlated && hasNoChargeStatus && !approvalClaimed && !approvalCode) {
    return { outcome: 'declined', reason: 'declined', pending, approvalCode, providerReference }
  }
  let reason = 'no-approval'
  if (contradictory || requestEchoConflicts) reason = 'contradictory'
  else if (!requestEchoMatches) reason = 'request-echo'
  else if (!amountMatches) reason = 'amount'
  else if (!currencyMatches) reason = 'currency'
  else if (approvalClaimed && !providerEvidence) reason = 'evidence'
  else if (hasFailureBoolean || hasGenericFailureStatus) reason = 'generic-failure'
  return { outcome: 'unresolved', reason, pending, approvalCode, providerReference }
}

/** @param {HardwareSettingsExpectedData} [settings] @param {Record<string, unknown>} [data] */
export async function sendPaymentTerminalTotal(settings = {}, data = {}) {
  // Trusted reservation gate (mirror of the Modern Main journal v2): a
  // qualified Legacy dispatch claims its request_id in the fsync-flushed
  // journal BEFORE the bridge call; concurrent duplicates reach the
  // provider exactly once, failed persistence refuses dispatch (terminal
  // NOT charged), and a failed final-evidence append downgrades the
  // reported outcome to unresolved. Classifier logic in the Inner
  // function below is unchanged. Production (Electron Main) dispatches
  // must carry a reservation tuple; plain-node classifier harness calls
  // without one keep the direct path.
  const isTest = data?.test === true;
  const preNormalized = normalizePosHardwareSettings(settings);
  const willDispatch = !isTest
    && preNormalized.payment_terminal_mode !== 'manual'
    && Boolean(preNormalized.payment_terminal_provider)
    && Boolean(preNormalized.payment_terminal_bridge_url);
  if (!willDispatch) return sendPaymentTerminalTotalInner(settings, data);
  // §1 completion gate: Legacy has no 0267 reservation provider wired in
  // its Main process, so automatic dispatch cannot perform the authoritative
  // reserve/mark_sent protocol here. Production (Electron) automatic card
  // dispatch is therefore unavailable on Legacy until that wiring lands;
  // the journal-only path below remains the plain-node classifier harness
  // surface only. Manual card recording stays available in the till flow.
  if (hasTerminalDispatchElectronApp()) {
    return {
      success: false,
      approved: false,
      unresolved: false,
      not_charged_reservation_required: true,
      error: 'Automatic card payment is unavailable in this Legacy till build until trusted reservation wiring is installed, so the terminal was NOT charged. Record the card payment manually after confirming it on the terminal, or use the updated till app for automatic card payments.'
    };
  }
  const reservation = normalizeTerminalReservation(data);
  if (!reservation && hasTerminalDispatchElectronApp()) {
    return {
      success: false,
      approved: false,
      unresolved: false,
      not_charged_reservation_required: true,
      error: 'A trusted card reservation (request reference bound to this checkout and tender) is required before charging, so the terminal was NOT charged. Reopen the payment screen and send the total again.'
    };
  }
  if (reservation) {
    recoverTerminalDispatches();
    const claim = claimTerminalDispatch(reservation);
    if (!claim.ok) {
      if (claim.reason === 'already_approved') {
        return {
          success: true,
          approved: true,
          verified: true,
          recovered: true,
          duplicate_suppressed: true,
          approval_code: claim.existing?.approval_code || null,
          reference: claim.existing?.provider_reference || null,
          message: 'Card machine already approved this exact request. Complete that sale; do not charge again.',
          recovered_attempt: claim.existing
        };
      }
      if (claim.reason === 'journal_unavailable') {
        return {
          success: false,
          approved: false,
          unresolved: false,
          not_charged_journal: true,
          error: claim.error || 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.'
        };
      }
      const alreadyNoCharge = claim.reason === 'already_resolved_declined' || claim.reason === 'already_resolved_no_charge';
      return {
        success: false,
        approved: false,
        declined: alreadyNoCharge,
        pending: false,
        unresolved: !alreadyNoCharge,
        duplicate_suppressed: true,
        recovered_attempt: claim.existing,
        error: claim.error || 'This card request was already attempted. It was NOT dispatched again.'
      };
    }
    const journalRequestId = reservation.request_id;
    const result = await sendPaymentTerminalTotalInner(settings, { ...data, request_id: journalRequestId });
    const finalState = result?.approved ? 'approved' : result?.declined ? 'declined' : 'unresolved';
    const recorded = transitionTerminalDispatch(journalRequestId, {
      state: finalState,
      approval_code: result?.approval_code || null,
      provider_reference: result?.reference || null
    });
    if (!recorded) {
      return {
        ...result,
        success: false,
        approved: false,
        declined: false,
        unresolved: true,
        journal_finalize_failed: true,
        error: `The card machine outcome could not be recorded safely on this computer${result?.approval_code || result?.reference ? ` (approval/reference: ${result?.approval_code || result?.reference})` : ''}, so it must NOT be treated as settled. Do NOT complete this sale by another tender and do NOT charge again — check the terminal for this amount and ask a manager to reconcile this request.`
      };
    }
    return result;
  }
  // Non-qualified path: journal only when a journal file is configured
  // (production Electron always resolves one and is gated above); the
  // plain-node classifier harness has no journal and dispatches directly.
  if (!terminalDispatchJournalPath()) return sendPaymentTerminalTotalInner(settings, data);
  const journalRequestId = String(data?.request_id || data?.id || '') || cryptoRandomId();
  const journalBase = {
    request_id: journalRequestId,
    amount: normalizeMoney(data?.amount),
    currency: String(data?.currency || 'BWP'),
    reference: String(data?.reference || `POS-${Date.now()}`)
  };
  if (!appendTerminalDispatch({ ...journalBase, state: 'sent', at: new Date().toISOString() })) {
    return {
      success: false,
      approved: false,
      unresolved: false,
      not_charged_journal: true,
      error: 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.'
    };
  }
  const result = await sendPaymentTerminalTotalInner(settings, { ...data, request_id: journalRequestId });
  const finalRecorded = appendTerminalDispatch({
    ...journalBase,
    state: result?.approved ? 'approved' : result?.declined ? 'declined' : 'unresolved',
    approval_code: result?.approval_code || null,
    provider_reference: result?.reference || null,
    at: new Date().toISOString()
  });
  if (!finalRecorded) {
    return {
      ...result,
      success: false,
      approved: false,
      declined: false,
      unresolved: true,
      journal_finalize_failed: true,
      error: 'The card machine outcome could not be recorded safely on this computer, so it must NOT be treated as settled. Do NOT complete this sale by another tender and do NOT charge again — check the terminal for this amount and ask a manager to reconcile this request.'
    };
  }
  return result;
}

async function sendPaymentTerminalTotalInner(settings = {}, data = {}) {
  const normalized = normalizePosHardwareSettings(settings);
  const mode = normalized.payment_terminal_mode;
  const amount = normalizeMoney(data.amount);
  if (mode === 'manual' || !normalized.payment_terminal_provider) {
    return {
      success: false,
      manual: true,
      error: 'Payment terminal is in manual mode. Charge the card machine manually and enter the approval code.'
    };
  }
  if (!normalized.payment_terminal_bridge_url) {
    return {
      success: false,
      error: `Provider ${normalized.payment_terminal_provider} is saved, but no local bridge/API URL is configured.`
    };
  }
  const localOnly = localHardwareOnly();
  if (localOnly && !isLocalTerminalBridgeUrl(normalized.payment_terminal_bridge_url)) {
    return { success: false, approved: false, unresolved: false, not_charged_local_bridge_required: true,
      error: 'Configure a local terminal bridge for this Bar. The terminal was not charged.' };
  }

  const payload = {
    type: data.test ? 'test_sale' : 'sale',
    provider: normalized.payment_terminal_provider,
    terminal: normalized.payment_terminal_name || null,
    amount,
    currency: data.currency || 'BWP',
    reference: data.reference || `POS-${Date.now()}`,
    request_id: data.request_id || data.id || cryptoRandomId(),
    metadata: data.metadata || {}
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), normalized.payment_terminal_timeout_ms);
  try {
    const response = await fetch(normalized.payment_terminal_bridge_url, {
      method: 'POST',
      ...(localOnly ? { redirect: 'error' } : {}),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await response.text();
    // Provider JSON is untrusted. This expected view records fields consumed
    // below without claiming the response was validated.
    let body = /** @type {PaymentTerminalBridgeReplyExpectedView} */ ({});
    try { body = /** @type {PaymentTerminalBridgeReplyExpectedView} */ (text ? JSON.parse(text) : {}); } catch { body = { raw: text }; }
    // Bridges differ (parity with Modern — F06): some answer at the top
    // level, others wrap the terminal answer in data/result. Prefer the
    // nested decision while keeping outer error/status fields readable.
    // Classification below reads `answer`; the raw envelope stays in
    // `terminal` for diagnostics.
    const nested = body && typeof body === 'object'
      ? (body.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? body.data
        : body.result && typeof body.result === 'object' && !Array.isArray(body.result) ? body.result : null)
      : null;
    const answer = nested ? { ...body, ...nested } : body;
    if (!response.ok) {
      return { success: false, approved: false, unresolved: true, error: answer.error || answer.message || `Terminal bridge returned ${response.status}.`, terminal: body };
    }
    const classified = classifyTerminalReply(answer, {
      requestId: payload.request_id,
      amount: payload.amount,
      currency: payload.currency || 'BWP'
    });
    // §1.1: only the shared classifier may release a final outcome. It
    // requires the echoed request id, exact amount and currency together
    // with a documented, non-contradictory provider signal; everything else
    // (missing/mismatched echo, generic approved:false, pending, unknown)
    // stays unresolved and is never labelled declined.
    if (classified.outcome === 'approved') {
      return {
        success: true,
        approved: true,
        message: answer.message || 'Payment approved by terminal.',
        approval_code: classified.approvalCode,
        reference: classified.providerReference,
        terminal: body
      };
    }
    if (classified.outcome === 'declined') {
      return {
        success: false,
        approved: false,
        declined: true,
        pending: false,
        unresolved: false,
        error: answer.error || answer.message || answer.status || 'Payment was not approved by the terminal.',
        terminal: body
      };
    }
    let unresolvedError = answer.error || answer.message || answer.status || 'The terminal reply contains no explicit approval. Check the terminal for this amount before charging again.';
    if (classified.reason === 'evidence') unresolvedError = 'The terminal replied without usable provider evidence (approval code or transaction reference). Check the terminal for this amount before charging again; do not mark this tender paid.';
    else if (classified.reason === 'request-echo') unresolvedError = 'The terminal evidence is bound to a different request. Check the terminal before charging again; do not mark this tender paid.';
    else if (classified.reason === 'amount') unresolvedError = 'The terminal evidence amount does not match the amount sent. Check the terminal before charging again; do not mark this tender paid.';
    else if (classified.reason === 'currency') unresolvedError = 'The terminal evidence currency does not match the amount sent. Check the terminal before charging again; do not mark this tender paid.';
    else if (classified.reason === 'contradictory') unresolvedError = answer.error || answer.message || 'The terminal reply is contradictory or incomplete. Check the terminal for this amount before charging again; do not mark this tender paid.';
    return {
      success: false,
      approved: false,
      declined: false,
      pending: classified.pending,
      unresolved: true,
      error: unresolvedError,
      terminal: body
    };
  } catch (error) {
    return {
      success: false,
      approved: false,
      unresolved: true,
      error: (/** @type {{name?: unknown; message?: unknown} | null | undefined} */ (error))?.name === 'AbortError'
        ? 'Timed out waiting for the payment terminal. Check the terminal for this amount before charging again.'
        : (/** @type {{message?: unknown} | null | undefined} */ (error))?.message || 'Could not reach payment terminal bridge.'
    };
  } finally {
    clearTimeout(timer);
  }
}

function cryptoRandomId() {
  return `pos-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
