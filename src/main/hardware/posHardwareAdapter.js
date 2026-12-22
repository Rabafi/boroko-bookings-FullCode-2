import fs from 'fs'
import net from 'net'
import os from 'os'
import { ECOSYSTEM_BRAND } from '../../shared/brandIdentity.js'
import { localBarModeActive } from '../barNetworkPolicy.js'
import { isLocalHardwareTarget, isLocalTerminalBridgeUrl } from '../../shared/localHardwareNetwork.js'
export { isLocalHardwareHost, isLocalTerminalBridgeUrl } from '../../shared/localHardwareNetwork.js'
import {
  appendTerminalDispatch,
  claimTerminalDispatch,
  hasTerminalDispatchElectronApp,
  normalizeTerminalReservation,
  recoverTerminalDispatches,
  transitionTerminalDispatch
} from './terminalDispatchJournal.js'

const ESC = 0x1b
const GS = 0x1d

const DEFAULT_NETWORK_PORT = 9100
const DEFAULT_TIMEOUT_MS = 8000

/** @typedef {Record<string, unknown>} HardwareRecord */
/** @typedef {Record<string, unknown> | import('../../shared/desktopIpcContracts.js').PosHardwareSettings} HardwareSettingsInput */

/** @param {unknown} value @param {boolean} [fallback] @returns {boolean} */
function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback
  return value === true || value === 'true' || value === 1 || value === '1'
}

/** @param {unknown} value @param {number} [fallback] @returns {number} */
function toNumber(value, fallback = 0) {
  const next = Number(value)
  return Number.isFinite(next) ? next : fallback
}

/** @param {unknown} value @param {number} fallback @param {number} min @param {number} max @returns {number} */
function clampNumber(value, fallback, min, max) {
  return Math.max(min, Math.min(max, toNumber(value, fallback)))
}

/** @param {unknown} value @returns {number} */
function normalizeMoney(value) {
  const amount = Number(value || 0)
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0
}

/** @param {unknown} value @returns {string} */
function stripControl(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
}

/** @param {unknown} value @returns {string} */
function normalizeScannerPrefixOrSuffix(value) {
  // Scanner framing is deliberately limited to printable ASCII.  Prefixes
  // and suffixes are configuration, not a place to store arbitrary control
  // sequences or secrets.
  return stripControl(value).slice(0, 16)
}

/** @param {unknown} value @returns {string} */
function sanitizeText(value) {
  return String(value || '')
    .replace(/[–—]/g, '-')
    .replace(/[•·]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '?')
}

/** @param {unknown} [value] @returns {Buffer} */
function textBuffer(value = '') {
  return Buffer.from(sanitizeText(value), 'latin1')
}

/** @param {number[]} [values] @returns {Buffer} */
function commandBuffer(values = []) {
  return Buffer.from(values)
}

/** @param {unknown} [codepage] @returns {number} */
function escposCodepageByte(codepage = 'cp437') {
  const normalized = String(codepage || '').toLowerCase()
  if (normalized === 'cp850') return 2
  if (normalized === 'cp858') return 19
  if (normalized === 'cp860') return 3
  if (normalized === 'cp863') return 4
  if (normalized === 'cp865') return 5
  return 0
}

/** @param {unknown} [width] @returns {number} */
function paperColumns(width = '80mm') {
  const normalized = String(width || '').toLowerCase()
  if (normalized.includes('58')) return 32
  if (normalized.includes('a4')) return 48
  return 42
}

/** @param {unknown} value @param {number} width @returns {string[]} */
function wrapText(value, width) {
  const words = sanitizeText(value).split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  for (const word of words) {
    if (!line) {
      line = word
    } else if (`${line} ${word}`.length <= width) {
      line = `${line} ${word}`
    } else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

/** @param {unknown} left @param {unknown} right @param {number} width @returns {string[]} */
function twoColumn(left, right, width) {
  const safeRight = sanitizeText(right)
  const rightWidth = Math.min(width, safeRight.length)
  const leftWidth = Math.max(1, width - rightWidth - 1)
  const leftLines = wrapText(left, leftWidth)
  return leftLines.map((line, index) => {
    if (index > 0) return line
    return `${line.padEnd(leftWidth, ' ')} ${safeRight.slice(0, rightWidth).padStart(rightWidth, ' ')}`
  })
}

/** @param {unknown} pathValue @returns {string} */
function normalizeDevicePath(pathValue) {
  const raw = stripControl(pathValue)
  if (/^(com|lpt)\d+:?$/i.test(raw)) {
    return `\\\\.\\${raw.replace(/:$/, '')}`
  }
  return raw
}

/** @param {unknown} pathValue @returns {{ host: string, port: number } | null} */
function parseNetworkPath(pathValue) {
  const raw = stripControl(pathValue)
  if (!raw) return null
  const tcpMatch = raw.match(/^tcp:\/\/([^:/]+)(?::(\d+))?$/i)
  if (tcpMatch) {
    return {
      host: tcpMatch[1],
      port: clampNumber(tcpMatch[2], DEFAULT_NETWORK_PORT, 1, 65535)
    }
  }
  const hostPortMatch = raw.match(/^([a-z0-9.-]+):(\d+)$/i)
  if (hostPortMatch) {
    return {
      host: hostPortMatch[1],
      port: clampNumber(hostPortMatch[2], DEFAULT_NETWORK_PORT, 1, 65535)
    }
  }
  return null
}

/** @param {Record<string, unknown>} settings @returns {{ type: 'network', host: string, port: number } | { type: 'path', path: string } | null} */
function inferRawTarget(settings) {
  const connectionType = String(settings.escpos_connection_type || 'network').toLowerCase()
  const pathTarget = stripControl(settings.escpos_printer_path)
  const parsedPath = parseNetworkPath(pathTarget)

  if (connectionType === 'network' || parsedPath) {
    return {
      type: 'network',
      host: stripControl(settings.escpos_network_host) || parsedPath?.host || pathTarget,
      port: clampNumber(settings.escpos_network_port || parsedPath?.port, DEFAULT_NETWORK_PORT, 1, 65535)
    }
  }

  if (connectionType === 'path' || connectionType === 'share' || connectionType === 'serial') {
    return {
      type: 'path',
      path: normalizeDevicePath(pathTarget)
    }
  }

  if (pathTarget) {
    return {
      type: 'path',
      path: normalizeDevicePath(pathTarget)
    }
  }

  return null
}

/** @param {HardwareSettingsInput} [settings] */
export function normalizePosHardwareSettings(settings = {}) {
  const escposEnabled = toBool(settings.escpos_enabled, false)
  const receiptPrintMode = String(settings.receipt_print_mode || (escposEnabled ? 'escpos' : 'windows')).toLowerCase()
  const paymentMode = String(settings.payment_terminal_mode || 'manual').toLowerCase()
  const barcodeMinLength = Math.max(1, Math.min(128, clampNumber(settings.barcode_scanner_min_length, 4, 1, 128)))
  const barcodeMaxLength = Math.max(barcodeMinLength, Math.min(128, clampNumber(settings.barcode_scanner_max_length, 128, 1, 128)))
  return {
    receipt_printer_name: stripControl(settings.receipt_printer_name),
    receipt_paper_width: settings.receipt_paper_width || '80mm',
    receipt_print_mode: receiptPrintMode === 'escpos' ? 'escpos' : 'windows',
    auto_print_receipts: toBool(settings.auto_print_receipts, false),
    receipt_cut_enabled: toBool(settings.receipt_cut_enabled, true),
    cash_drawer_enabled: toBool(settings.cash_drawer_enabled, false),
    cash_drawer_manual: toBool(settings.cash_drawer_manual, false),
    cash_drawer_command: settings.cash_drawer_command || 'ESC/POS kick',
    cash_drawer_open_on_cash: toBool(settings.cash_drawer_open_on_cash, false),
    cash_drawer_open_timing: settings.cash_drawer_open_timing === 'before_receipt' ? 'before_receipt' : 'after_payment',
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
    payment_terminal_mode: ['manual', 'local_bridge', 'provider_api'].includes(paymentMode) ? paymentMode : 'manual',
    payment_terminal_bridge_url: stripControl(settings.payment_terminal_bridge_url),
    payment_terminal_timeout_ms: clampNumber(settings.payment_terminal_timeout_ms, DEFAULT_TIMEOUT_MS, 1500, 60000),
    barcode_scanner_enabled: toBool(settings.barcode_scanner_enabled, true),
    barcode_scanner_min_length: barcodeMinLength,
    barcode_scanner_max_length: barcodeMaxLength,
    barcode_scanner_inter_key_ms: clampNumber(settings.barcode_scanner_inter_key_ms, 120, 10, 1000),
    barcode_scanner_idle_complete_ms: clampNumber(settings.barcode_scanner_idle_complete_ms, 180, 50, 2000),
    barcode_scanner_accept_enter: toBool(settings.barcode_scanner_accept_enter, true),
    barcode_scanner_accept_tab: toBool(settings.barcode_scanner_accept_tab, true),
    barcode_scanner_prefix: normalizeScannerPrefixOrSuffix(settings.barcode_scanner_prefix),
    barcode_scanner_suffix: normalizeScannerPrefixOrSuffix(settings.barcode_scanner_suffix),
    barcode_scanner_sound_enabled: toBool(settings.barcode_scanner_sound_enabled, true),
    scanner_last_verified_at: settings.scanner_last_verified_at || null,
    scanner_last_terminator: stripControl(settings.scanner_last_terminator),
    scanner_last_character_count: Number.isFinite(Number(settings.scanner_last_character_count)) ? Number(settings.scanner_last_character_count) : null,
    scanner_last_average_inter_key_ms: Number.isFinite(Number(settings.scanner_last_average_inter_key_ms)) ? Number(settings.scanner_last_average_inter_key_ms) : null,
    customer_display_enabled: toBool(settings.customer_display_enabled, false),
    display_welcome_message: stripControl(settings.display_welcome_message).slice(0, 140),
    display_customer_display_id: stripControl(settings.display_customer_display_id).slice(0, 64),
    display_bar_display_id: stripControl(settings.display_bar_display_id).slice(0, 64),
    display_kitchen_display_id: stripControl(settings.display_kitchen_display_id).slice(0, 64),
    display_customer_auto_open: toBool(settings.display_customer_auto_open, false),
    updated_at: settings.updated_at || null
  }
}

/** @param {Record<string, unknown>} [settings] */
export function buildCashDrawerPulse(settings = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  const pin = normalized.cash_drawer_pin === '1' ? 1 : 0
  const on = Math.round(normalized.cash_drawer_pulse_on_ms / 2)
  const off = Math.round(normalized.cash_drawer_pulse_off_ms / 2)
  return commandBuffer([ESC, 0x70, pin, Math.max(1, Math.min(255, on)), Math.max(1, Math.min(255, off))])
}

/** @param {HardwareRecord} [order] */
function isCashOrder(order = {}) {
  const payments = Array.isArray(order.payment_breakdown)
    ? order.payment_breakdown
    : typeof order.payment_breakdown === 'string'
      ? (() => { try { return JSON.parse(order.payment_breakdown) } catch { return [] } })()
      : []
  return payments.some((/** @type {HardwareRecord} */ payment) => String(payment.method || '').toLowerCase() === 'cash' && normalizeMoney(payment.amount) > 0)
}

/** @param {Buffer[]} buffers @param {unknown} [value] */
function pushText(buffers, value = '') {
  buffers.push(textBuffer(`${value}\n`))
}

/** @param {Buffer[]} buffers @param {'left' | 'center' | 'right'} [align] */
function pushAlign(buffers, align = 'left') {
  const code = align === 'center' ? 1 : align === 'right' ? 2 : 0
  buffers.push(commandBuffer([ESC, 0x61, code]))
}

/** @param {Buffer[]} buffers @param {boolean} enabled */
function pushBold(buffers, enabled) {
  buffers.push(commandBuffer([ESC, 0x45, enabled ? 1 : 0]))
}

/** @param {Buffer[]} buffers @param {number} width @param {string} [value] */
function pushRule(buffers, width, value = '-') {
  pushText(buffers, value.repeat(width))
}

/** @param {unknown} currency @param {unknown} value @returns {string} */
function formatCurrency(currency, value) {
  return `${currency || 'P'} ${normalizeMoney(value).toFixed(2)}`
}

/** @param {unknown} value @returns {number | null} */
function recordedMoney(value) {
  if (value === null || value === undefined || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : null
}

/** @param {HardwareRecord} [item] */
function recordedItemAmount(item = {}) {
  for (const key of ['receipt_amount', 'net_subtotal', 'subtotal', 'gross_subtotal']) {
    const amount = recordedMoney(item?.[key])
    if (amount !== null) return amount
  }
  return null
}

/** @param {HardwareRecord} order @returns {HardwareRecord[]} */
function receiptItems(order) {
  return Array.isArray(order?.pos_order_items) ? order.pos_order_items : Array.isArray(order?.items) ? order.items : []
}

/** @param {HardwareRecord} order @returns {HardwareRecord[]} */
function receiptPayments(order) {
  if (Array.isArray(order?.payment_breakdown)) return order.payment_breakdown
  if (typeof order?.payment_breakdown === 'string') {
    try {
      const parsed = JSON.parse(order.payment_breakdown)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/**
 * The record types describe fields this formatter already reads from POS
 * results. They are expectation types only; no runtime validation is added.
 * @param {HardwareRecord} [order]
 * @param {HardwareRecord} [business]
 * @param {Record<string, unknown>} [settings]
 * @param {{openDrawer?: 'before' | 'after' | null, includeWebsite?: boolean, defaultFooter?: boolean}} [options]
 */
export function buildEscPosReceipt(order = {}, business = {}, settings = {}, options = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  const width = paperColumns(normalized.receipt_paper_width)
  const currency = business.currency || 'P'
  const receiptNo = order.receipt_number
    || (order?._pending_sync === true ? 'PROVISIONAL — PENDING SERVER NUMBER' : 'RECEIPT NUMBER UNAVAILABLE')
  const provisional = order?._pending_sync === true
  const buffers = [
    commandBuffer([ESC, 0x40]),
    commandBuffer([ESC, 0x74, escposCodepageByte(normalized.escpos_codepage)])
  ]

  if (options.openDrawer === 'before') buffers.push(buildCashDrawerPulse(normalized))

  pushAlign(buffers, 'center')
  pushBold(buffers, true)
  pushText(buffers, business.lodge_name || business.company_name || ECOSYSTEM_BRAND.name)
  pushBold(buffers, false)
  for (const line of [business.company_name, business.address, business.city, business.country].filter(Boolean)) {
    for (const wrapped of wrapText(line, width)) pushText(buffers, wrapped)
  }
  if (options.includeWebsite === true && business.website) {
    for (const wrapped of wrapText(business.website, width)) pushText(buffers, wrapped)
  }
  if (business.phone || business.email) {
    for (const wrapped of wrapText([business.phone, business.email].filter(Boolean).join(' / '), width)) pushText(buffers, wrapped)
  }
  if (business.vat_number) pushText(buffers, `VAT No: ${business.vat_number}`)

  pushAlign(buffers, 'left')
  pushRule(buffers, width)
  if (provisional) {
    pushText(buffers, 'PROVISIONAL — PENDING SERVER CONFIRMATION')
    pushText(buffers, 'Amounts remain estimates until the server confirms this sale.')
    pushRule(buffers, width)
  }
  pushText(buffers, `Receipt: ${receiptNo}`)
  // POS rows expose created_at as a timestamp string; retain the original
  // Date constructor behavior without adding a runtime parse/validity guard.
  pushText(buffers, `Date: ${new Date(/** @type {string | number} */ (order.created_at) || Date.now()).toLocaleString('en-GB')}`)
  if (order.cashier_name) pushText(buffers, `Cashier: ${order.cashier_name}`)
  if (order.outlet_name) pushText(buffers, `Outlet: ${order.outlet_name}`)
  if (order.table_name) pushText(buffers, `Table: ${order.table_name}`)
  if (order.walk_in_name) pushText(buffers, `Guest: ${order.walk_in_name}`)
  if (order.room_id) pushText(buffers, 'Guest: Room guest')
  pushRule(buffers, width)

  for (const item of receiptItems(order)) {
    const quantity = normalizeMoney(item.quantity || 0)
    const unitPrice = recordedMoney(item.unit_price ?? item.price)
    const total = recordedItemAmount(item)
    for (const line of wrapText(item.item_name || item.name || 'Item', width)) pushText(buffers, line)
    const unitLabel = unitPrice === null ? 'Unit price unavailable' : `${quantity} x ${formatCurrency(currency, unitPrice)}`
    const amountLabel = total === null ? 'Amount unavailable' : formatCurrency(currency, total)
    pushText(buffers, twoColumn(unitLabel, amountLabel, width)[0])
    const modifierText = [
      ...(Array.isArray(item.modifiers) ? item.modifiers.map((/** @type {HardwareRecord} */ mod) => mod.name).filter(Boolean) : []),
      item.item_notes
    ].filter(Boolean).join(', ')
    if (modifierText) {
      for (const line of wrapText(`  ${modifierText}`, width)) pushText(buffers, line)
    }
  }

  pushRule(buffers, width)
  const localBarAuthority = order._authority_mode === 'bar_local' || order.authority_mode === 'bar_local'
  const inclusiveTax = localBarAuthority && order.tax_mode === 'inclusive'
  const taxLabel = inclusiveTax
    ? 'Tax included'
    : localBarAuthority && order.tax_mode !== 'exclusive'
      ? 'Recorded tax (mode unavailable)'
      : 'Tax/VAT'
  const totals = [
    [inclusiveTax ? 'Items before discount' : 'Gross', order.gross_total],
    ['Discount', recordedMoney(order.discount_total) !== null && Number(order.discount_total) > 0 ? -Math.abs(Number(order.discount_total)) : null],
    [taxLabel, order.tax_total],
    ['Tip', order.tip_total]
  ].filter(([, value]) => recordedMoney(value) !== null && Number(value) !== 0)
  for (const [label, value] of totals) {
    for (const line of twoColumn(label, formatCurrency(currency, value), width)) pushText(buffers, line)
  }
  pushBold(buffers, true)
  const totalAmount = recordedMoney(order.total)
  const totalLabel = totalAmount === null ? 'Amount unavailable' : formatCurrency(currency, totalAmount)
  for (const line of twoColumn('TOTAL', totalLabel, width)) pushText(buffers, line)
  pushBold(buffers, false)

  const payments = receiptPayments(order)
  if (payments.length) {
    pushRule(buffers, width)
    pushText(buffers, 'Payments')
    for (const payment of payments) {
      const paymentAmount = recordedMoney(payment.amount)
      for (const line of twoColumn(payment.method || 'Tender unavailable', paymentAmount === null ? 'Amount unavailable' : formatCurrency(currency, paymentAmount), width)) pushText(buffers, line)
      if (payment.reference) pushText(buffers, `Ref: ${payment.reference}`)
    }
  } else {
    pushText(buffers, `Method: ${order.payment_method || 'Tender unavailable'}`)
  }

  pushRule(buffers, width)
  pushAlign(buffers, 'center')
  // A configured receipt footer replaces the generic thank-you line. The
  // default stays byte-identical for callers that pass no options.
  const footerText = typeof business.receipt_footer === 'string' ? business.receipt_footer.trim() : ''
  if (footerText) {
    for (const line of wrapText(footerText, width)) pushText(buffers, line)
  } else if (options.defaultFooter !== false) {
    pushText(buffers, 'Thank you for your business')
  }
  const website = typeof business.website === 'string' ? business.website.trim() : ''
  if (options.includeWebsite && website) pushText(buffers, website)
  pushText(buffers, `Generated by ${ECOSYSTEM_BRAND.name}`)
  pushAlign(buffers, 'left')
  buffers.push(textBuffer('\n\n\n'))

  if (options.openDrawer === 'after') buffers.push(buildCashDrawerPulse(normalized))
  if (normalized.receipt_cut_enabled) buffers.push(commandBuffer([GS, 0x56, 0x42, 0x00]))
  return Buffer.concat(buffers)
}

/** @param {Record<string, unknown>} [settings] @param {Buffer | Uint8Array | number[] | string} [payload] */
export async function sendRawEscPos(settings = {}, payload) {
  const normalized = normalizePosHardwareSettings(settings)
  if (!normalized.escpos_enabled && normalized.receipt_print_mode !== 'escpos') {
    return { success: false, error: 'ESC/POS direct mode is not enabled.' }
  }
  const target = inferRawTarget(normalized)
  if (!target || (target.type === 'network' && !target.host) || (target.type === 'path' && !target.path)) {
    return { success: false, error: 'Set an ESC/POS network host, device path, or Windows printer share first.' }
  }
  if (localBarModeActive() !== false && !isLocalHardwareTarget(target)) {
    return { success: false, error: 'Use a local printer address or local device path for this Bar. Public printer destinations are unavailable.' }
  }

  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || [])
  try {
    if (target.type === 'network') {
      await sendTcp(target.host, target.port, bytes, normalized.escpos_timeout_ms || DEFAULT_TIMEOUT_MS)
      return { success: true, verified: true, transport: 'network', target: `${target.host}:${target.port}` }
    }
    await sendPath(target.path, bytes)
    return { success: true, verified: true, transport: 'path', target: target.path }
  } catch (error) {
    // Both sendTcp and fs.WriteStream reject with Node system Errors.
    const sendError = /** @type {Error} */ (error)
    return { success: false, error: sendError?.message || 'Could not send ESC/POS command.' }
  }
}

/** @param {string} host @param {number} port @param {Buffer} payload @param {number} [timeoutMs] @returns {Promise<void>} */
function sendTcp(host, port, payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false
    const socket = net.createConnection({ host, port })
    /** @param {Error | null} [error] */
    const finish = (error) => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => {
      socket.write(payload, (/** @type {Error | null | undefined} */ error) => {
        if (error) finish(error)
        else socket.end()
      })
    })
    socket.once('error', finish)
    socket.once('timeout', () => finish(new Error(`Timed out connecting to ${host}:${port}.`)))
    socket.once('close', () => finish())
  })
}

/** @param {string} targetPath @param {Buffer} payload @returns {Promise<void>} */
function sendPath(targetPath, payload) {
  return new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(targetPath)
    stream.once('error', reject)
    stream.once('finish', resolve)
    stream.end(payload)
  })
}

/** @param {{order?: HardwareRecord, business?: HardwareRecord, settings?: Record<string, unknown>, openDrawer?: boolean, includeWebsite?: boolean, defaultFooter?: boolean}} [input] */
export async function printEscPosReceipt({ order = {}, business = {}, settings = {}, openDrawer = false, includeWebsite = false, defaultFooter = true } = {}) {
  if (!order?.receipt_number && order?._pending_sync !== true) {
    return { success: false, error: 'Printing is blocked until the server-issued receipt number is available.' }
  }
  const normalized = normalizePosHardwareSettings(settings)
  const drawerTiming = openDrawer && normalized.cash_drawer_enabled && !normalized.cash_drawer_manual && isCashOrder(order)
    ? normalized.cash_drawer_open_timing
    : null
  const receipt = buildEscPosReceipt(order, business, normalized, {
    openDrawer: drawerTiming === 'before_receipt' ? 'before' : null,
    includeWebsite,
    defaultFooter
  })
  const payload = drawerTiming === 'after_payment'
    ? Buffer.concat([receipt, buildCashDrawerPulse(normalized)])
    : receipt
  const result = await sendRawEscPos(normalized, payload)
  return result.success
    ? { ...result, message: 'Receipt sent to ESC/POS printer.' }
    : result
}

/** @param {{labels?: HardwareRecord[], settings?: Record<string, unknown>}} [input] */
export async function printBarcodeLabels({ labels = [], settings = {} } = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  const pathTarget = String(normalized.escpos_printer_path || '').trim()
  if (!normalized.escpos_enabled || normalized.receipt_print_mode !== 'escpos') {
    return { success: false, error: 'Barcode labels require ESC/POS direct printing to be enabled.' }
  }
  if (normalized.escpos_connection_type !== 'path' || !pathTarget) {
    return { success: false, error: 'Barcode labels require a configured local printer output path. Configure and test the ESC/POS device first.' }
  }
  try {
    if (!fs.existsSync(pathTarget)) {
      return { success: false, error: `The configured printer output path does not exist: ${pathTarget}. Reconnect the printer and test it before printing labels.` }
    }
  } catch {
    return { success: false, error: 'The configured printer output path could not be verified. Reconnect the printer and try again.' }
  }
  const rows = Array.isArray(labels) ? labels.slice(0, 500) : []
  if (!rows.length) return { success: false, error: 'Select at least one stock item with a barcode.' }
  const validRows = rows.filter((row) => {
    const barcode = String(row?.barcode || '').trim()
    return Boolean(barcode) && !/[^\x20-\x7e]/.test(barcode) && barcode.length <= 80
  })
  if (!validRows.length) return { success: false, error: 'No selected stock item has a printable barcode.' }
  const buffers = [commandBuffer([ESC, 0x40]), commandBuffer([ESC, 0x61, 0x01])]
  for (const row of validRows) {
    const name = String(row?.name || 'Stock item').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').slice(0, 42)
    const barcode = String(row?.barcode || '').trim()
    if (!barcode || /[^\x20-\x7e]/.test(barcode) || barcode.length > 80) continue
    buffers.push(textBuffer(`${name}\n`))
    // Code 128, subset B.  The output is sent only to the verified configured
    // path; labels contain no financial or supplier information.
    const data = Buffer.from(`{B${barcode}`, 'ascii')
    buffers.push(commandBuffer([GS, 0x68, 0x50, GS, 0x77, 0x02, GS, 0x6b, 0x49, data.length]), data, textBuffer('\n\n'))
  }
  buffers.push(commandBuffer([ESC, 0x64, 0x03]), commandBuffer([ESC, 0x40]))
  const result = await sendRawEscPos({ ...normalized, escpos_connection_type: 'path' }, Buffer.concat(buffers))
  return result.success ? { ...result, printed: validRows.length, message: 'Barcode labels sent to the verified printer output path.' } : result
}

/** @param {HardwareSettingsInput} [settings] */
export async function openCashDrawer(settings = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  if (!normalized.cash_drawer_enabled) {
    return { success: false, error: 'Cash drawer is not enabled in POS hardware settings.' }
  }
  if (normalized.cash_drawer_manual) {
    return { success: false, error: 'This drawer is set to manual (key open) — no electronic kick is attempted.' }
  }
  const result = await sendRawEscPos(normalized, buildCashDrawerPulse(normalized))
  return result.success
    ? { ...result, message: 'Cash drawer pulse sent.' }
    : result
}

/** @param {string} [kind] @param {HardwareSettingsInput} [settings] @param {HardwareRecord} [business] */
export async function testPosHardwareDevice(kind = 'receipt', settings = {}, business = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  if (kind === 'drawer') return openCashDrawer(normalized)
  if (kind === 'payment-terminal') {
    return sendPaymentTerminalTotal(normalized, {
      amount: 1,
      currency: business.currency || 'BWP',
      reference: `TEST-${Date.now()}`,
      test: true
    })
  }
  if (kind === 'escpos' || (kind === 'receipt' && normalized.receipt_print_mode === 'escpos')) {
    const testOrder = {
      id: `TEST-${Date.now()}`,
      receipt_number: 'TEST-RECEIPT',
      walk_in_name: 'Hardware Test',
      payment_method: 'cash',
      pos_order_items: [{ item_name: 'Printer test item', quantity: 1, unit_price: 1 }],
      gross_total: 1,
      total: 1,
      created_at: new Date().toISOString()
    }
    return printEscPosReceipt({ order: testOrder, business, settings: normalized, openDrawer: false })
  }
  return {
    success: true,
    verified: false,
    kind,
    message: 'Windows printer mode is configured, but no receipt was sent. Use Print Receipt to perform and verify a real printer test.'
  }
}

/**
 * Trusted local-authority reservation service (migration 0267), registered
 * by Main (electronRuntime) only while a bar_local client is active. When
 * present, every qualified dispatch reserves at the service BEFORE the
 * provider call and CAS-marks sent immediately before it; the device
 * journal remains recovery evidence and must agree with the reservation
 * tuple. When absent (hosted tills, plain-node harness), the journal-only
 * path below applies unchanged.
 * @typedef {{context: () => Promise<Record<string, unknown>|null>, reserve: (payload: Record<string, unknown>) => Promise<{outcome?: string, error?: {message?: string}}|null>, markSent: (payload: Record<string, unknown>) => Promise<{outcome?: string, error?: {message?: string}}|null>, record: (payload: Record<string, unknown>) => Promise<{outcome?: string, error?: {message?: string}}|null>, releaseNoCharge: (payload: Record<string, unknown>) => Promise<{outcome?: string, error?: {message?: string}}|null>}} TerminalReservationServiceProvider
 */
/** @type {TerminalReservationServiceProvider|null} */
let terminalReservationServiceProvider = null

/** @param {TerminalReservationServiceProvider|null} provider */
export function setTerminalReservationServiceProvider(provider) {
  terminalReservationServiceProvider = provider && typeof provider === 'object' ? provider : null
}

/** @returns {TerminalReservationServiceProvider|null} */
export function getTerminalReservationServiceProvider() {
  return terminalReservationServiceProvider
}

const TERMINAL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The 0267 service payload for one reservation phase, built from the
 * journal-normalized tuple (serving scope already overridden from the
 * verified Main session).
 * @param {Record<string, unknown>} reservation @param {string} phase @param {string|null} [approvalRef]
 * @returns {Record<string, unknown>}
 */
function buildTerminalServicePayload(reservation, phase, approvalRef = null) {
  const moneyFromCents = (/** @type {unknown} */ cents) => (Number(cents || 0) / 100).toFixed(2)
  /** @type {Record<string, unknown>} */ const payload = {
    phase,
    request_id: reservation.request_id,
    fingerprint: reservation.fingerprint,
    amount: moneyFromCents(reservation.card_amount_cents),
    currency: reservation.currency,
    tender_target: 'card',
    binding_kind: reservation.binding_kind,
    quote_hash: reservation.quote_hash,
    tip_amount: moneyFromCents(reservation.tip_cents),
    split_cash_amount: Number(reservation.split_cash_amount || 0).toFixed(2)
  }
  if (approvalRef) payload.approval_ref = String(approvalRef).slice(0, 128)
  if (reservation.checkout_id) payload.checkout_id = reservation.checkout_id
  if (reservation.planned_operation_id) payload.planned_operation_id = reservation.planned_operation_id
  if (reservation.shift_id) payload.shift_id = reservation.shift_id
  if (reservation.binding_kind === 'tab') {
    if (reservation.tab_id) payload.tab_id = reservation.tab_id
    if (reservation.tab_version !== null && reservation.tab_version !== undefined) {
      payload.tab_version = reservation.tab_version
    }
  }
  return payload
}

/** @param {unknown} result @returns {boolean} */
function serviceCallCommitted(result) {
  return Boolean(result && typeof result === 'object' && (/** @type {{outcome?: unknown}} */ (result)).outcome === 'committed_local')
}

/** @param {unknown} result @param {string} fallback @returns {string} */
function serviceCallError(result, fallback) {
  const message = result && typeof result === 'object'
    ? (/** @type {{error?: {message?: unknown}}} */ (result)).error?.message
    : null
  return typeof message === 'string' && message ? message : fallback
}

/**
 * A service-backed dispatch needs a complete, well-formed trusted tuple;
 * anything less refuses BEFORE reserve so the terminal is NOT charged.
 * @param {Record<string, unknown>} reservation
 * @returns {string|null} the incomplete field group, or null when serviceable
 */
function terminalReservationIncompleteField(reservation) {
  if (!['sale', 'tab'].includes(String(reservation.binding_kind || ''))) return 'binding kind'
  if (!/^[0-9a-f]{64}$/.test(String(reservation.quote_hash || ''))) return 'verified quote'
  const uuidFields = [
    ['checkout_id', reservation.checkout_id],
    ['planned_operation_id', reservation.planned_operation_id],
    ['shift_id', reservation.shift_id]
  ]
  for (const [key, value] of uuidFields) {
    if (value && !TERMINAL_UUID_PATTERN.test(String(value))) return key
  }
  if (reservation.binding_kind === 'tab' && !TERMINAL_UUID_PATTERN.test(String(reservation.tab_id || ''))) {
    return 'tab_id'
  }
  return null
}

/**
 * `data` is supplied by existing POS callers; this expectation type does not
 * validate provider responses or alter the bridge's existing JSON handling.
 * @param {HardwareSettingsInput} [settings]
 * @param {{amount?: unknown, test?: unknown, currency?: unknown, reference?: unknown, request_id?: unknown, id?: unknown, metadata?: unknown}} [data]
 */
export async function sendPaymentTerminalTotal(settings = {}, data = {}) {
  // Durable Main-process dispatch reservation (R12 journal v2): a qualified
  // dispatch claims its request_id in the fsync-flushed journal BEFORE the
  // bridge call and is refused when the same request is already active,
  // approved, ambiguous, or legacy-quarantined — concurrent duplicate sends
  // therefore reach the provider exactly once. Every append result is
  // checked (and read back inside the journal): failed persistence refuses
  // dispatch (terminal NOT charged), and a failed final-evidence append
  // downgrades the reported outcome to unresolved so an unrecorded approval
  // or decline can never be acted on as settled. Classifier logic below is
  // unchanged. Manual/unconfigured/test paths cannot charge and skip the
  // journal. Production (Electron Main) dispatches must carry a reservation
  // tuple; direct sends without one are the plain-node classifier harness
  // surface only and are gated in production.
  const isTest = data?.test === true
  const preNormalized = normalizePosHardwareSettings(settings)
  if (localBarModeActive() !== false && preNormalized.payment_terminal_mode !== 'manual'
    && preNormalized.payment_terminal_provider && preNormalized.payment_terminal_bridge_url
    && !isLocalTerminalBridgeUrl(preNormalized.payment_terminal_bridge_url)) {
    return { success: false, approved: false, unresolved: false, not_charged_local_bridge_required: true,
      error: 'This Bar requires a local payment terminal bridge. Configure a local address before sending a payment. The terminal was not charged.' }
  }
  const willDispatch = !isTest
    && preNormalized.payment_terminal_mode !== 'manual'
    && Boolean(preNormalized.payment_terminal_provider)
    && Boolean(preNormalized.payment_terminal_bridge_url)
  if (!willDispatch) return sendPaymentTerminalTotalInner(settings, data)
  const provider = terminalReservationServiceProvider
  let reservation = normalizeTerminalReservation(data)
  if (provider && reservation) {
    // Serving tuple from the verified Main session ONLY (0267): renderer
    // scope claims never widen it, and an operator switch since the claim
    // makes the journal tuple conflict below fail closed.
    let context = null
    try { context = await provider.context?.() } catch { context = null }
    if (!context) {
      return {
        success: false,
        approved: false,
        unresolved: false,
        not_charged_service_unavailable: true,
        error: 'The local Bar authority session could not be verified for this card payment, so the terminal was NOT charged. Sign in on this till and send the total again.'
      }
    }
    const claimedBusiness = reservation.business_id ? String(reservation.business_id) : null
    const claimedOutlet = reservation.outlet_id ? String(reservation.outlet_id) : null
    if ((claimedBusiness && context.business_id && claimedBusiness !== String(context.business_id))
      || (claimedOutlet && context.outlet_id && claimedOutlet !== String(context.outlet_id))) {
      return {
        success: false,
        approved: false,
        unresolved: true,
        tuple_conflict: true,
        error: 'This payment screen is bound to a different Bar or outlet than the signed-in till session, so the card was NOT charged. Reopen the payment screen on the signed-in till and send the total again.'
      }
    }
    reservation = {
      ...reservation,
      business_id: context.business_id ? String(context.business_id) : reservation.business_id,
      outlet_id: context.outlet_id ? String(context.outlet_id) : reservation.outlet_id,
      device_id: context.device_id ? String(context.device_id) : reservation.device_id,
      operator_id: context.operator_id ? String(context.operator_id) : reservation.operator_id,
      authority_id: context.authority_id ? String(context.authority_id) : reservation.authority_id,
      authority_epoch: context.authority_epoch ?? reservation.authority_epoch
    }
    const incompleteField = terminalReservationIncompleteField(reservation)
    if (incompleteField) {
      return {
        success: false,
        approved: false,
        unresolved: false,
        not_charged_reservation_required: true,
        error: `This card payment is missing a valid ${incompleteField} for a trusted reservation, so the terminal was NOT charged. Reopen the payment screen and send the total again.`
      }
    }
  }
  if (!reservation && hasTerminalDispatchElectronApp()) {
    return {
      success: false,
      approved: false,
      unresolved: false,
      not_charged_reservation_required: true,
      error: 'A trusted card reservation (request reference bound to this checkout, tender and quote) is required before charging, so the terminal was NOT charged. Reopen the payment screen and send the total again.'
    }
  }
  if (reservation) {
    // Dispatch-startup reconcile: classify prior attempts (recovery reads
    // run on the real dispatch path, not only in tests). The claim below
    // makes the per-request decision; recovery never re-dispatches.
    recoverTerminalDispatches()
    const claim = claimTerminalDispatch(reservation)
    if (!claim.ok) {
      if (claim.reason === 'already_approved') {
        // Exact-tuple recovery only (the journal compared every field).
        // Confirm the approval at the service under the same reservation
        // before exposing it for consumption; a service refusal keeps the
        // outcome unresolved (approval kept visible for reconciliation).
        const approvalRef = claim.existing?.approval_code || claim.existing?.provider_reference || null
        if (provider) {
          let recordResult = null
          try { recordResult = await provider.record(buildTerminalServicePayload(reservation, 'record', approvalRef)) } catch { recordResult = null }
          if (!serviceCallCommitted(recordResult)) {
            return {
              success: false,
              approved: false,
              unresolved: true,
              duplicate_suppressed: true,
              service_record_failed: true,
              approval_code: claim.existing?.approval_code || null,
              reference: claim.existing?.provider_reference || null,
              terminal_reservation: reservation,
              error: `This exact card request was already approved on this computer, but the local Bar authority did not confirm the recorded approval (${serviceCallError(recordResult, 'no reason given')}). Do NOT charge again — keep the approval reference and ask a manager to reconcile this request.`
            }
          }
        }
        return {
          success: true,
          approved: true,
          verified: true,
          recovered: true,
          duplicate_suppressed: true,
          approval_code: claim.existing?.approval_code || null,
          reference: claim.existing?.provider_reference || null,
          ...(provider ? { terminal_reservation: reservation } : {}),
          message: 'Card machine already approved this exact request. Complete that sale; do not charge again.',
          recovered_attempt: claim.existing
        }
      }
      if (claim.reason === 'journal_unavailable') {
        return {
          success: false,
          approved: false,
          unresolved: false,
          not_charged_journal: true,
          error: claim.error || 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.'
        }
      }
      if (claim.reason === 'tuple_conflict' || claim.reason === 'duplicate_active_checkout') {
        // Approval evidence is deliberately NOT exposed here: this caller
        // is not proven to be the recorded attempt's tender/operator.
        return {
          success: false,
          approved: false,
          declined: false,
          pending: false,
          unresolved: true,
          duplicate_suppressed: true,
          tuple_conflict: claim.reason === 'tuple_conflict',
          ...(claim.conflicts ? { conflicts: claim.conflicts } : {}),
          error: claim.error || 'This card request conflicts with the recorded attempt. It was NOT dispatched again.'
        }
      }
      const alreadyNoCharge = claim.reason === 'already_resolved_declined' || claim.reason === 'already_resolved_no_charge'
      if (provider && alreadyNoCharge) {
        // A lost release response must not wedge the checkout at the
        // service: retrying the release for this exact resolved tuple is
        // idempotent there.
        try { await provider.releaseNoCharge(buildTerminalServicePayload(reservation, 'release_no_charge')) } catch { /* journal state already resolved */ }
      }
      return {
        success: false,
        approved: false,
        declined: alreadyNoCharge,
        pending: false,
        unresolved: !alreadyNoCharge,
        duplicate_suppressed: true,
        recovered_attempt: claim.existing,
        error: claim.error || 'This card request was already attempted. It was NOT dispatched again.'
      }
    }
    const journalRequestId = reservation.request_id
    if (provider) {
      // 0267 reserve BEFORE any provider invocation; a refusal (another
      // till's active attempt for this checkout, tuple conflict) means the
      // terminal is NOT charged and the journal records not_dispatched.
      let reserveResult = null
      try { reserveResult = await provider.reserve(buildTerminalServicePayload(reservation, 'reserve')) } catch { reserveResult = null }
      if (!serviceCallCommitted(reserveResult)) {
        transitionTerminalDispatch(journalRequestId, { state: 'not_dispatched' })
        return {
          success: false,
          approved: false,
          unresolved: false,
          not_charged_service: true,
          error: `The local Bar authority refused this card reservation (${serviceCallError(reserveResult, 'no reason given')}), so the terminal was NOT charged.`
        }
      }
      let sentResult = null
      try { sentResult = await provider.markSent(buildTerminalServicePayload(reservation, 'mark_sent')) } catch { sentResult = null }
      if (!serviceCallCommitted(sentResult)) {
        transitionTerminalDispatch(journalRequestId, { state: 'not_dispatched' })
        return {
          success: false,
          approved: false,
          unresolved: false,
          not_charged_service: true,
          error: `The local Bar authority could not mark this card attempt sent (${serviceCallError(sentResult, 'no reason given')}), so the terminal was NOT charged. Do not charge again until the active attempt is resolved.`
        }
      }
    }
    // Journal prepared -> sent immediately before dispatch (the device
    // evidence now agrees with the service reservation). Failure here
    // refuses the dispatch and releases the service reservation.
    if (!transitionTerminalDispatch(journalRequestId, { state: 'sent' })) {
      if (provider) {
        try { await provider.releaseNoCharge(buildTerminalServicePayload(reservation, 'release_no_charge')) } catch { /* journal refusal stands */ }
      }
      return {
        success: false,
        approved: false,
        unresolved: false,
        not_charged_journal: true,
        error: 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.'
      }
    }
    const result = await sendPaymentTerminalTotalInner(settings, { ...data, request_id: journalRequestId })
    const finalState = result?.approved ? 'approved' : result?.declined ? 'declined' : 'unresolved'
    const recorded = transitionTerminalDispatch(journalRequestId, {
      state: finalState,
      approval_code: result?.approval_code || null,
      provider_reference: result?.reference || null
    })
    if (!recorded) {
      return {
        ...result,
        success: false,
        approved: false,
        declined: false,
        unresolved: true,
        journal_finalize_failed: true,
        error: `The card machine outcome could not be recorded safely on this computer${result?.approval_code || result?.reference ? ` (approval/reference: ${result?.approval_code || result?.reference})` : ''}, so it must NOT be treated as settled. Do NOT complete this sale by another tender and do NOT charge again — check the terminal for this amount and ask a manager to reconcile this request.`
      }
    }
    if (provider && result?.approved) {
      const approvalRef = result.approval_code || result.reference || null
      let recordResult = null
      try { recordResult = await provider.record(buildTerminalServicePayload(reservation, 'record', approvalRef)) } catch { recordResult = null }
      if (!serviceCallCommitted(recordResult)) {
        return {
          ...result,
          success: false,
          approved: false,
          declined: false,
          unresolved: true,
          service_record_failed: true,
          terminal_reservation: reservation,
          error: `Card machine approved${approvalRef ? ` — approval ${approvalRef}` : ''} and the approval is recorded on this computer, but the local Bar authority did not confirm it (${serviceCallError(recordResult, 'no reason given')}). Do NOT complete this sale by another tender and do NOT charge again — keep this approval and ask a manager to reconcile this request.`
        }
      }
    }
    if (provider && result?.declined) {
      // Definitive classifier-verified no-charge: explicitly release the
      // service reservation so a new attempt for this checkout may reserve.
      let releaseResult = null
      try { releaseResult = await provider.releaseNoCharge(buildTerminalServicePayload(reservation, 'release_no_charge')) } catch { releaseResult = null }
      if (!serviceCallCommitted(releaseResult)) {
        return {
          ...result,
          service_release_failed: true,
          terminal_reservation: reservation,
          error: `${result.error || 'The card machine declined this payment. No charge was taken.'} The terminal took no charge, but the local authority still holds this attempt (${serviceCallError(releaseResult, 'release not confirmed')}); a manager may need to reconcile it before another attempt for this checkout.`
        }
      }
    }
    return provider ? { ...result, terminal_reservation: reservation } : result
  }
  const journalRequestId = String(data?.request_id || data?.id || '') || cryptoRandomId()
  const journalBase = {
    request_id: journalRequestId,
    amount: normalizeMoney(data?.amount),
    currency: String(data?.currency || 'BWP'),
    reference: String(data?.reference || `POS-${Date.now()}`)
  }
  if (!appendTerminalDispatch({ ...journalBase, state: 'sent', at: new Date().toISOString() })) {
    return {
      success: false,
      approved: false,
      unresolved: false,
      not_charged_journal: true,
      error: 'The card dispatch could not be recorded safely on this computer, so the terminal was NOT charged. Free device storage and retry.'
    }
  }
  const result = await sendPaymentTerminalTotalInner(settings, { ...data, request_id: journalRequestId })
  const finalRecorded = appendTerminalDispatch({
    ...journalBase,
    state: result?.approved ? 'approved' : result?.declined ? 'declined' : 'unresolved',
    approval_code: result?.approval_code || null,
    provider_reference: result?.reference || null,
    at: new Date().toISOString()
  })
  if (!finalRecorded) {
    return {
      ...result,
      success: false,
      approved: false,
      declined: false,
      unresolved: true,
      journal_finalize_failed: true,
      error: 'The card machine outcome could not be recorded safely on this computer, so it must NOT be treated as settled. Do NOT complete this sale by another tender and do NOT charge again — check the terminal for this amount and ask a manager to reconcile this request.'
    }
  }
  return result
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

async function sendPaymentTerminalTotalInner(settings = {}, data = {}) {
  const normalized = normalizePosHardwareSettings(settings)
  const mode = normalized.payment_terminal_mode
  const amount = normalizeMoney(data.amount)
  if (mode === 'manual' || !normalized.payment_terminal_provider) {
    return {
      success: false,
      manual: true,
      error: 'Payment terminal is in manual mode. Charge the card machine manually and enter the approval code.'
    }
  }
  if (!normalized.payment_terminal_bridge_url) {
    return {
      success: false,
      error: `Provider ${normalized.payment_terminal_provider} is saved, but no local bridge/API URL is configured.`
    }
  }
  const localOnly = localBarModeActive() !== false
  if (localOnly && !isLocalTerminalBridgeUrl(normalized.payment_terminal_bridge_url)) {
    return { success: false, approved: false, unresolved: false, not_charged_local_bridge_required: true,
      error: 'The workspace changed before dispatch. The terminal was not charged. Configure a local payment bridge and review the payment.' }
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
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), normalized.payment_terminal_timeout_ms)
  try {
    const response = await fetch(normalized.payment_terminal_bridge_url, {
      method: 'POST',
      ...(localOnly ? { redirect: /** @type {RequestRedirect} */ ('error') } : {}),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    const text = await response.text()
    /** @type {Record<string, unknown>} */
    let body = {}
    // The bridge contract is expected to return an object; JSON.parse itself
    // does not validate that expectation and this assertion preserves the
    // existing property access/failure behavior for malformed responses.
    try { body = text ? /** @type {Record<string, unknown>} */ (JSON.parse(text)) : {} } catch { body = { raw: text } }
    // Bridges differ: some answer at the top level, others wrap the terminal
    // answer in data/result. Prefer the nested decision while keeping outer
    // error and status fields readable.
    const nested = body && typeof body === 'object'
      ? (body.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? body.data
        : body.result && typeof body.result === 'object' && !Array.isArray(body.result) ? body.result : null)
      : null
    const answer = /** @type {Record<string, unknown>} */ (nested ? { ...body, ...nested } : body)
    if (!response.ok) {
      return { success: false, approved: false, unresolved: true, error: answer.error || answer.message || `Terminal bridge returned ${response.status}.`, terminal: answer }
    }
    const classified = classifyTerminalReply(answer, {
      requestId: payload.request_id,
      amount: payload.amount,
      currency: payload.currency || 'BWP'
    })
    // §1.1: only the shared classifier may release a final outcome. It
    // requires the echoed request id, exact amount and currency together
    // with a documented, non-contradictory provider signal; everything else
    // (missing/mismatched echo, generic approved:false, pending, unknown)
    // stays unresolved and is never labelled declined.
    if (classified.outcome === 'approved') {
      return {
        success: true,
        verified: true,
        approved: true,
        message: answer.message || 'Payment approved by terminal.',
        approval_code: classified.approvalCode,
        reference: classified.providerReference,
        terminal: answer
      }
    }
    if (classified.outcome === 'declined') {
      return {
        success: false,
        approved: false,
        declined: true,
        pending: false,
        unresolved: false,
        error: answer.error || answer.message || answer.status || 'Payment was not approved by the terminal.',
        terminal: answer
      }
    }
    let unresolvedError = answer.error || answer.message || answer.status || 'The terminal reply contains no explicit approval. Check the terminal for this amount before charging again.'
    if (classified.reason === 'evidence') unresolvedError = 'The terminal replied without usable provider evidence (approval code or transaction reference). Check the terminal for this amount before charging again; do not mark this tender paid.'
    else if (classified.reason === 'request-echo') unresolvedError = 'The terminal evidence is bound to a different request. Check the terminal before charging again; do not mark this tender paid.'
    else if (classified.reason === 'amount') unresolvedError = 'The terminal evidence amount does not match the amount sent. Check the terminal before charging again; do not mark this tender paid.'
    else if (classified.reason === 'currency') unresolvedError = 'The terminal evidence currency does not match the amount sent. Check the terminal before charging again; do not mark this tender paid.'
    else if (classified.reason === 'contradictory') unresolvedError = answer.error || answer.message || 'The terminal reply is contradictory or incomplete. Check the terminal for this amount before charging again; do not mark this tender paid.'
    return {
      success: false,
      approved: false,
      declined: false,
      pending: classified.pending,
      unresolved: true,
      error: unresolvedError,
      terminal: answer
    }
  } catch (error) {
    // fetch/Response failures here are native Error or DOMException objects.
    const requestError = /** @type {Error} */ (error)
    return {
      success: false,
      approved: false,
      unresolved: true,
      error: requestError?.name === 'AbortError'
        ? 'Timed out waiting for the payment terminal. Check the terminal for this amount before charging again.'
        : requestError?.message || 'Could not reach payment terminal bridge.'
    }
  } finally {
    clearTimeout(timer)
  }
}

function cryptoRandomId() {
  return `pos-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function localPrinterSubnet() {
  const interfaces = os.networkInterfaces() || {};
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses || []) {
      if (address?.family === 'IPv4' && address?.internal !== true && address?.address && address?.netmask === '255.255.255.0') {
        const parts = String(address.address).split('.');
        if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part))) {
          return { base: parts.slice(0, 3).join('.'), self: address.address };
        }
      }
    }
  }
  return null;
}

/** @param {string} host @param {number} [port] @param {number} [timeoutMs] @returns {Promise<boolean>} */
function probePrinterPort(host, port = DEFAULT_NETWORK_PORT, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    /** @param {boolean} open */
    const finish = (open) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* best-effort close */ }
      resolve(open);
    };
    const socket = net.createConnection({ host, port });
    const guard = setTimeout(() => finish(false), timeoutMs + 250);
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => { clearTimeout(guard); finish(true); });
    socket.once('error', () => { clearTimeout(guard); finish(false); });
    socket.once('timeout', () => { clearTimeout(guard); finish(false); });
  });
}

/** @param {{port?: number, timeoutMs?: number, concurrency?: number}} [options] */
export async function scanNetworkPrinters({ port = DEFAULT_NETWORK_PORT, timeoutMs = 600, concurrency = 48 } = {}) {
  // Connect-only probe: no bytes are ever sent, so tills, routers, and PCs
  // answer (or refuse) without printing anything.
  const targetPort = clampNumber(port, DEFAULT_NETWORK_PORT, 1, 65535);
  const subnet = localPrinterSubnet();
  if (!subnet) {
    return { success: false, error: 'No bar network found on this computer. Connect to the bar WiFi or LAN first.' };
  }
  const hosts = [];
  for (let last = 1; last <= 254; last += 1) {
    const host = `${subnet.base}.${last}`;
    if (host !== subnet.self) hosts.push(host);
  }
  const found = [];
  const batchSize = Math.max(8, Math.min(64, Math.round(Number(concurrency) || 48)));
  for (let index = 0; index < hosts.length; index += batchSize) {
    const batch = hosts.slice(index, index + batchSize);
    const results = await Promise.all(batch.map(async (host) => ({ host, open: await probePrinterPort(host, targetPort, timeoutMs) })));
    for (const result of results) {
      if (result.open) found.push({ host: result.host, port: targetPort });
    }
  }
  return {
    success: true,
    subnet: `${subnet.base}.0/24`,
    port: targetPort,
    found,
    message: found.length
      ? `Found ${found.length} device${found.length === 1 ? '' : 's'} answering on printer port ${targetPort}. Print a test page before saving — only your till printer belongs here.`
      : `No printers answered on ${subnet.base}.0/24 port ${targetPort}. Check the printer is on and on the same WiFi, then try again.`
  };
}
