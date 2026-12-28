import { BAR_LOCAL_ERROR_CODES, BarLocalError } from './errors.js'
import { validateLocalLogoPngDataUrl } from './localLogo.js'
import { validateCataloguePriceBatch, validateCataloguePricePreview, validateCataloguePriceReversal, validateCataloguePriceReversalPreview } from './cataloguePriceBatch.js'
import { validateTradingCalendar, validateTradingCalendarQuery } from './tradingCalendar.js'
import {
  array, boolean, dateString, enumeration, fail, integer, keys, longText, money, monthString,
  object, optionalBoolean, optionalInteger, optionalMoney, optionalString, optionalUuid,
  pin, quantity, string, uuid, validateItemModifiers, validateItems, validateTenders
} from './validation.js'
import type { Payload } from './validation.js'

export const CONTRACT_VERSION = 1
export const PAYLOAD_VERSION = 1

export const CAPABILITIES = Object.freeze({
  POS_VIEW: 'pos.view',
  POS_MANAGE: 'pos.manage',
  POS_VOID: 'pos.void',
  POS_DISCOUNT: 'pos.discount',
  POS_CASHUP: 'pos.cashup',
  POS_REPORTS: 'pos.reports',
  MENU_MANAGE: 'pos.menu_manage',
  INVENTORY_VIEW: 'inventory.view',
  INVENTORY_MANAGE: 'inventory.manage',
  INVENTORY_APPROVE: 'inventory.approve',
  CUSTOMERS_MANAGE: 'customers.manage',
  VOUCHERS_MANAGE: 'vouchers.manage',
  STAFF_MANAGE: 'staff.manage',
  SETTINGS_MANAGE: 'settings.manage',
  ACCOUNTING_READ: 'accounting.read',
  ACCOUNTING_MANAGE: 'accounting.manage',
  ACCOUNTING_APPROVE: 'accounting.approve',
  BACKUP_MANAGE: 'backup.manage',
  EXPORT_MANAGE: 'export.manage'
})

export const ROLE_CAPABILITIES = Object.freeze({
  owner: Object.freeze(Object.values(CAPABILITIES)),
  manager: Object.freeze([
    CAPABILITIES.POS_VIEW, CAPABILITIES.POS_MANAGE, CAPABILITIES.POS_VOID, CAPABILITIES.POS_DISCOUNT,
    CAPABILITIES.POS_CASHUP, CAPABILITIES.POS_REPORTS, CAPABILITIES.MENU_MANAGE,
    CAPABILITIES.INVENTORY_VIEW, CAPABILITIES.INVENTORY_MANAGE, CAPABILITIES.INVENTORY_APPROVE,
    CAPABILITIES.CUSTOMERS_MANAGE, CAPABILITIES.VOUCHERS_MANAGE, CAPABILITIES.STAFF_MANAGE,
    CAPABILITIES.ACCOUNTING_READ, CAPABILITIES.ACCOUNTING_MANAGE,
    CAPABILITIES.EXPORT_MANAGE
  ]),
  cashier: Object.freeze([
    CAPABILITIES.POS_VIEW, CAPABILITIES.POS_MANAGE, CAPABILITIES.POS_REPORTS,
    CAPABILITIES.INVENTORY_VIEW, CAPABILITIES.CUSTOMERS_MANAGE
  ]),
  stock: Object.freeze([
    CAPABILITIES.POS_VIEW, CAPABILITIES.INVENTORY_VIEW, CAPABILITIES.INVENTORY_MANAGE
  ]),
  finance: Object.freeze([
    CAPABILITIES.POS_VIEW, CAPABILITIES.POS_REPORTS, CAPABILITIES.ACCOUNTING_READ,
    CAPABILITIES.ACCOUNTING_MANAGE, CAPABILITIES.ACCOUNTING_APPROVE, CAPABILITIES.EXPORT_MANAGE
  ])
})

export const ROLES = Object.freeze(Object.keys(ROLE_CAPABILITIES))

export interface CommandDefinition {
  readonly version: number
  readonly capability: string
  readonly approval: string | null
  readonly validate: (payload: Payload) => unknown
  readonly description: string
}

export interface QueryDefinition {
  readonly version: number
  readonly capability: string
  readonly validate: (filters: Payload) => Payload
}

const ITEM_KEYS = ['items']
function validateSaleItems(items: unknown, field = 'items') {
  return array(items, field, { min: 1, max: 200 }).map((value, index) => {
    const path = `${field}[${index}]`
    const row = object(value, path)
    if (!('combo_id' in row)) return validateItems([row], field, { max: 1 })[0]
    keys(row, path, ['combo_id', 'combo_version', 'quantity', 'selections'])
    const comboVersion = integer(row.combo_version, `${path}.combo_version`, { min: 1, max: 999999999 })
    const comboQuantity = quantity(row.quantity, `${path}.quantity`)
    if (!/^[1-9][0-9]{0,3}$/.test(comboQuantity) || Number(comboQuantity) > 1000) {
      fail(`${path}.quantity`, 'must be a whole number from 1 to 1000 for a combo')
    }
    const seen = new Set<string>()
    const selections = array(row.selections, `${path}.selections`, { min: 1, max: 1000 }).map((selection, selectionIndex) => {
      const selectionPath = `${path}.selections[${selectionIndex}]`
      const selected = object(selection, selectionPath)
      keys(selected, selectionPath, ['slot_id', 'menu_item_id', 'modifiers'])
      const slotId = uuid(selected.slot_id, `${selectionPath}.slot_id`)
      const menuItemId = uuid(selected.menu_item_id, `${selectionPath}.menu_item_id`)
      const pair = `${slotId}:${menuItemId}`
      if (seen.has(pair)) fail(`${selectionPath}.menu_item_id`, 'must not repeat in the same combo slot')
      seen.add(pair)
      return { slot_id: slotId, menu_item_id: menuItemId,
        modifiers: validateItemModifiers(selected.modifiers, `${selectionPath}.modifiers`) }
    })
    return { combo_id: uuid(row.combo_id, `${path}.combo_id`), combo_version: comboVersion,
      quantity: comboQuantity, selections }
  })
}

const saleItems = (payload: Payload) => validateSaleItems(payload.items, 'items')
const saleTenders = (payload: Payload) => validateTenders(payload.tenders, 'tenders', { max: 20 })

function optionalDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null
  return dateString(value, field)
}

function objectValue(value: unknown, field: string): Payload {
  return object(value ?? {}, field)
}

function validateSaleCommit(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'shift_id', 'tab_id', 'expected_tab_version', 'customer_id', 'walk_in_name', 'items',
    'tenders', 'discount_amount', 'discount_percent', 'discount_reason', 'tip_amount', 'note', 'promotion_code', 'approval_id', 'quote_hash', 'terminal_request_id', 'terminal_approval_ref', 'terminal_currency', 'terminal_binding_kind', 'terminal_tab_id'
  ])
  const quoteHash = string(payload.quote_hash, 'quote_hash', { min: 64, max: 64, trim: true })
  if (!/^[0-9a-f]{64}$/.test(quoteHash)) fail('quote_hash', 'must be a lowercase SHA-256 digest')
  const tabId = optionalUuid(payload.tab_id, 'tab_id')
  const items = tabId ? (payload.items === undefined ? [] : saleItems(payload)) : saleItems(payload)
  if (!tabId && items.length === 0) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'items or tab_id is required')
  const discountAmount = optionalMoney(payload.discount_amount, 'discount_amount', { maxScale: 2 }) ?? '0.00'
  const discountPercent = optionalMoney(payload.discount_percent, 'discount_percent', { allowZero: true, maxScale: 4 }) ?? '0.0000'
  const discountReason = optionalString(payload.discount_reason, 'discount_reason', { max: 300, trim: true })
  if (Number(discountPercent) > 100) fail('discount_percent', 'must not exceed 100')
  if (Number(discountPercent) > 0 && !discountReason) fail('discount_reason', 'is required for a manual discount')
  if (Number(discountPercent) === 0 && (Number(discountAmount) > 0 || discountReason)) {
    fail('discount_percent', 'must be supplied with a positive manual discount amount and reason')
  }
  const tipAmount = optionalMoney(payload.tip_amount, 'tip_amount', { maxScale: 2 }) ?? '0.00'
  const promotionCode = optionalString(payload.promotion_code, 'promotion_code', { max: 32, trim: true })
  const zeroDueCompensation = Number(discountPercent) === 100 && Number(tipAmount) === 0 && !promotionCode && !tabId
  const tenderRows = zeroDueCompensation && payload.tenders === undefined
    ? []
    : zeroDueCompensation && Array.isArray(payload.tenders) && payload.tenders.length === 0
      ? []
      : saleTenders(payload)
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    tab_id: tabId,
    expected_tab_version: tabId ? integer(payload.expected_tab_version, 'expected_tab_version', { min: 1 }) : null,
    customer_id: optionalUuid(payload.customer_id, 'customer_id'),
    walk_in_name: optionalString(payload.walk_in_name, 'walk_in_name', { max: 120, trim: true }),
    items,
    tenders: tenderRows,
    discount_amount: discountAmount,
    discount_percent: discountPercent,
    discount_reason: discountReason,
    tip_amount: tipAmount,
    note: optionalString(payload.note, 'note', { max: 500, trim: true }),
    promotion_code: promotionCode,
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    quote_hash: quoteHash,
    // Conditional: pre-upgrade queued payloads without these keys must keep
    // their exact canonical hash on replay.
    ...(payload.terminal_request_id !== undefined
      ? { terminal_request_id: optionalUuid(payload.terminal_request_id, 'terminal_request_id') }
      : {}),
    ...(payload.terminal_approval_ref !== undefined
      ? { terminal_approval_ref: string(payload.terminal_approval_ref, 'terminal_approval_ref', { min: 1, max: 128 }) }
      : {}),
    ...(payload.terminal_currency !== undefined
      ? { terminal_currency: string(payload.terminal_currency, 'terminal_currency', { min: 1, max: 8, trim: true }) }
      : {}),
    ...(payload.terminal_binding_kind !== undefined
      ? { terminal_binding_kind: enumeration(payload.terminal_binding_kind, 'terminal_binding_kind', ['sale', 'tab']) }
      : {}),
    ...(payload.terminal_tab_id !== undefined
      ? { terminal_tab_id: optionalUuid(payload.terminal_tab_id, 'terminal_tab_id') }
      : {})
  }
}

function validateTerminalReconcileNoCharge(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['request_id', 'fingerprint', 'approval_id'])
  return {
    request_id: uuid(payload.request_id, 'request_id'),
    fingerprint: string(payload.fingerprint, 'fingerprint', { min: 1, max: 512 }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
  }
}

function validateTerminalIntentRecord(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['request_id', 'fingerprint', 'amount', 'currency', 'approval_ref', 'tender_target', 'binding_kind', 'tab_id', 'quote_hash', 'phase', 'checkout_id', 'planned_operation_id', 'shift_id', 'tab_version', 'tip_amount', 'split_cash_amount'])
  // Reservation lifecycle (0264): phase 'reserve'/'mark_sent' run BEFORE
  // dispatch and carry no approval yet; absent phase is the historic
  // post-approval 'record' behaviour. New fields are conditional so
  // pre-0264 queued payloads keep their exact canonical hash on replay.
  const phase = payload.phase === undefined ? 'record' : enumeration(payload.phase, 'phase', ['reserve', 'mark_sent', 'record'])
  if (phase === 'record' && (typeof payload.approval_ref !== 'string' || !payload.approval_ref)) fail('approval_ref', 'is required to record a terminal approval')
  // New approvals must carry a complete binding: the exact tab for tab
  // settlements, the frozen counter-sale quote otherwise. (Intents stored
  // before binding existed keep SQL-side legacy compatibility.)
  if (payload.binding_kind === undefined) fail('binding_kind', 'is required for a new terminal approval')
  if (payload.binding_kind === 'tab' && (typeof payload.tab_id !== 'string' || !payload.tab_id)) fail('tab_id', 'is required for a tab terminal approval')
  if (payload.binding_kind === 'tab' && (typeof payload.quote_hash !== 'string' || !/^[0-9a-f]{64}$/.test(payload.quote_hash))) fail('quote_hash', 'is required for a tab terminal approval')
  if (payload.binding_kind === 'sale' && (typeof payload.quote_hash !== 'string' || !/^[0-9a-f]{64}$/.test(payload.quote_hash))) fail('quote_hash', 'is required for a counter-sale terminal approval')
  if (payload.tab_version !== undefined && (typeof payload.tab_version !== 'number' || !Number.isInteger(payload.tab_version) || payload.tab_version < 0)) fail('tab_version', 'must be a non-negative integer')
  return {
    request_id: uuid(payload.request_id, 'request_id'),
    fingerprint: string(payload.fingerprint, 'fingerprint', { min: 1, max: 512 }),
    amount: money(payload.amount, 'amount'),
    currency: string(payload.currency, 'currency', { min: 1, max: 8, trim: true }),
    ...(payload.approval_ref !== undefined
      ? { approval_ref: string(payload.approval_ref, 'approval_ref', { min: 1, max: 128 }) }
      : {}),
    tender_target: enumeration(payload.tender_target, 'tender_target', ['card']),
    // Conditional for compatibility with saves from before binding existed.
    ...(payload.binding_kind !== undefined
      ? { binding_kind: enumeration(payload.binding_kind, 'binding_kind', ['sale', 'tab']) }
      : {}),
    ...(payload.tab_id !== undefined ? { tab_id: uuid(payload.tab_id, 'tab_id') } : {}),
    ...(payload.quote_hash !== undefined
      ? { quote_hash: string(payload.quote_hash, 'quote_hash', { min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ }) }
      : {}),
    ...(payload.phase !== undefined ? { phase } : {}),
    ...(payload.checkout_id !== undefined ? { checkout_id: uuid(payload.checkout_id, 'checkout_id') } : {}),
    ...(payload.planned_operation_id !== undefined ? { planned_operation_id: uuid(payload.planned_operation_id, 'planned_operation_id') } : {}),
    ...(payload.shift_id !== undefined ? { shift_id: uuid(payload.shift_id, 'shift_id') } : {}),
    ...(payload.tab_version !== undefined ? { tab_version: payload.tab_version } : {}),
    ...(payload.tip_amount !== undefined ? { tip_amount: optionalMoney(payload.tip_amount, 'tip_amount', { maxScale: 2 }) } : {}),
    ...(payload.split_cash_amount !== undefined ? { split_cash_amount: optionalMoney(payload.split_cash_amount, 'split_cash_amount', { maxScale: 2 }) } : {}),
  }
}

function validateSaleComp(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'shift_id', 'items', 'reason', 'approval_id', 'quote_hash',
    'tenders', 'tip_amount', 'promotion_code', 'tab_id', 'discount_amount'
  ])
  const items = validateSaleItems(payload.items, 'items')
  if (items.length !== 1) fail('items', 'a comp must contain exactly one sale line')
  if ('combo_id' in items[0]) fail('items[0]', 'a comp must reference one standalone menu product')
  const quoteHash = string(payload.quote_hash, 'quote_hash', { min: 64, max: 64, trim: true })
  if (!/^[0-9a-f]{64}$/.test(quoteHash)) fail('quote_hash', 'must be a lowercase SHA-256 digest')
  const tenders = payload.tenders === undefined ? [] : array(payload.tenders, 'tenders', { max: 20 })
  if (tenders.length !== 0) fail('tenders', 'must be empty for a comp')
  const tipAmount = optionalMoney(payload.tip_amount, 'tip_amount', { maxScale: 2 }) ?? '0.00'
  if (!/^-?0(?:\.0+)?$/.test(tipAmount)) fail('tip_amount', 'must be zero for a comp')
  const discountAmount = optionalMoney(payload.discount_amount, 'discount_amount', { maxScale: 2 }) ?? '0.00'
  if (!/^-?0(?:\.0+)?$/.test(discountAmount)) fail('discount_amount', 'must be zero; the authority derives the full comp discount')
  const promotionCode = optionalString(payload.promotion_code, 'promotion_code', { max: 32, trim: true })
  if (promotionCode !== null) fail('promotion_code', 'must be empty for a comp')
  const tabId = optionalUuid(payload.tab_id, 'tab_id')
  if (tabId !== null) fail('tab_id', 'must be empty for a comp')
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    items,
    reason: string(payload.reason, 'reason', { min: 1, max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    quote_hash: quoteHash,
    tenders,
    tip_amount: tipAmount,
    promotion_code: promotionCode,
    tab_id: tabId,
    discount_amount: discountAmount
  }
}

function validateSaleReturn(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['sale_id', 'reason', 'lines', 'disposition', 'approval_id'])
  array(payload.lines, 'lines', { min: 1, max: 200 }).forEach((line, index) => {
    const row = object(line, `lines[${index}]`)
    keys(row, `lines[${index}]`, ['sale_line_id', 'quantity'])
  })
  return {
    sale_id: uuid(payload.sale_id, 'sale_id'),
    reason: longText(payload.reason, 'reason', 500),
    lines: array(payload.lines, 'lines', { min: 1, max: 200 }).map((line, index) => {
      const row = object(line, `lines[${index}]`)
      return {
        sale_line_id: uuid(row.sale_line_id, `lines[${index}].sale_line_id`),
        quantity: quantity(row.quantity, `lines[${index}].quantity`)
      }
    }),
    disposition: enumeration(payload.disposition || 'restock', 'disposition', ['restock', 'waste']),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateSaleVoid(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['sale_id', 'reason', 'approval_id'])
  return {
    sale_id: uuid(payload.sale_id, 'sale_id'),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateSaleCorrectAfterClose(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['sale_id', 'kind', 'reason', 'lines', 'disposition', 'approval_id'])
  const kind = enumeration(payload.kind, 'kind', ['return', 'void'])
  const lines = payload.lines === undefined
    ? []
    : array(payload.lines, 'lines', { min: 0, max: 200 }).map((line, index) => {
      const row = object(line, `lines[${index}]`)
      keys(row, `lines[${index}]`, ['sale_line_id', 'quantity'])
      return {
        sale_line_id: uuid(row.sale_line_id, `lines[${index}].sale_line_id`),
        quantity: quantity(row.quantity, `lines[${index}].quantity`)
      }
    })
  if (kind === 'return' && lines.length === 0) {
    fail('lines', 'At least one sale line is required for a post-close return')
  }
  if (kind === 'void' && lines.length > 0) {
    fail('lines', 'A remaining-sale cancellation calculates its own lines')
  }
  return {
    sale_id: uuid(payload.sale_id, 'sale_id'),
    kind,
    reason: longText(payload.reason, 'reason', 500),
    lines,
    disposition: enumeration(payload.disposition || 'restock', 'disposition', ['restock', 'waste']),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateTabOpen(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['table_label', 'owner_staff_id', 'note'])
  return {
    table_label: optionalString(payload.table_label, 'table_label', { max: 120, trim: true }),
    owner_staff_id: optionalUuid(payload.owner_staff_id, 'owner_staff_id'),
    note: optionalString(payload.note, 'note', { max: 1000, trim: true })
  }
}

function validateTabAdd(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['tab_id', 'expected_version', 'items', 'expected_unit_prices'])
  const items = validateItems(payload.items, 'items', { max: 200 })
  // Optional preview price binding (W10 repeat round): when present it must
  // align 1:1 with items; the server refuses PRICE_CHANGED under the tab
  // lock if any current unit price differs. Absent = legacy behaviour.
  let expectedUnitPrices: string[] | undefined
  if (payload.expected_unit_prices !== undefined) {
    if (!Array.isArray(payload.expected_unit_prices) || payload.expected_unit_prices.length !== items.length) {
      throw new Error('expected_unit_prices must align with items')
    }
    expectedUnitPrices = payload.expected_unit_prices.map((value, index) =>
      optionalMoney(value, `expected_unit_prices[${index}]`, { allowZero: true, maxScale: 2 }) as string)
  }
  return {
    tab_id: uuid(payload.tab_id, 'tab_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    items,
    ...(expectedUnitPrices ? { expected_unit_prices: expectedUnitPrices } : {})
  }
}

function validateTabSettle(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['tab_id', 'expected_version', 'tenders', 'tip_amount', 'customer_id', 'discount_amount', 'promotion_code', 'approval_id', 'quote_hash', 'terminal_request_id', 'terminal_approval_ref', 'terminal_currency', 'terminal_binding_kind', 'terminal_tab_id'])
  const quoteHash = string(payload.quote_hash, 'quote_hash', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  return {
    tab_id: uuid(payload.tab_id, 'tab_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    tenders: saleTenders(payload),
    tip_amount: optionalMoney(payload.tip_amount, 'tip_amount', { maxScale: 2 }) ?? '0.00',
    customer_id: optionalUuid(payload.customer_id, 'customer_id'),
    discount_amount: optionalMoney(payload.discount_amount, 'discount_amount', { maxScale: 2 }) ?? '0.00',
    promotion_code: optionalString(payload.promotion_code, 'promotion_code', { max: 32, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    quote_hash: quoteHash,
    // Conditional: pre-upgrade queued payloads keep their exact hash on replay.
    ...(payload.terminal_request_id !== undefined
      ? { terminal_request_id: optionalUuid(payload.terminal_request_id, 'terminal_request_id') }
      : {}),
    ...(payload.terminal_approval_ref !== undefined
      ? { terminal_approval_ref: string(payload.terminal_approval_ref, 'terminal_approval_ref', { min: 1, max: 128 }) }
      : {}),
    ...(payload.terminal_currency !== undefined
      ? { terminal_currency: string(payload.terminal_currency, 'terminal_currency', { min: 1, max: 8, trim: true }) }
      : {}),
    ...(payload.terminal_binding_kind !== undefined
      ? { terminal_binding_kind: enumeration(payload.terminal_binding_kind, 'terminal_binding_kind', ['sale', 'tab']) }
      : {}),
    ...(payload.terminal_tab_id !== undefined
      ? { terminal_tab_id: optionalUuid(payload.terminal_tab_id, 'terminal_tab_id') }
      : {})
  }
}

function validateTabTransfer(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['tab_id', 'expected_version', 'target_staff_id', 'approval_id', 'reason'])
  return {
    tab_id: uuid(payload.tab_id, 'tab_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    target_staff_id: uuid(payload.target_staff_id, 'target_staff_id'),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    reason: optionalString(payload.reason, 'reason', { max: 300, trim: true })
  }
}

function validateTabSplit(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['source_tab_id', 'expected_version', 'line_ids', 'target_owner_staff_id', 'table_label', 'note', 'approval_id', 'reason'])
  const lineIds = array(payload.line_ids, 'line_ids', { min: 1, max: 200 }).map((lineId, index) => uuid(lineId, `line_ids[${index}]`))
  if (new Set(lineIds).size !== lineIds.length) fail('line_ids', 'must not contain duplicate lines')
  return {
    source_tab_id: uuid(payload.source_tab_id, 'source_tab_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    line_ids: lineIds,
    target_owner_staff_id: optionalUuid(payload.target_owner_staff_id, 'target_owner_staff_id'),
    table_label: optionalString(payload.table_label, 'table_label', { max: 120, trim: true }),
    note: optionalString(payload.note, 'note', { max: 1000, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    reason: optionalString(payload.reason, 'reason', { max: 300, trim: true })
  }
}

function validateTabMerge(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['source_tab_id', 'source_expected_version', 'target_tab_id', 'target_expected_version', 'approval_id', 'reason'])
  const sourceTabId = uuid(payload.source_tab_id, 'source_tab_id')
  const targetTabId = uuid(payload.target_tab_id, 'target_tab_id')
  if (sourceTabId === targetTabId) fail('target_tab_id', 'must differ from the source tab')
  return {
    source_tab_id: sourceTabId,
    source_expected_version: integer(payload.source_expected_version, 'source_expected_version', { min: 1 }),
    target_tab_id: targetTabId,
    target_expected_version: integer(payload.target_expected_version, 'target_expected_version', { min: 1 }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    reason: optionalString(payload.reason, 'reason', { max: 300, trim: true })
  }
}

function validateShiftOpen(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['opening_float', 'note'])
  return {
    opening_float: money(payload.opening_float, 'opening_float', { allowZero: true, maxScale: 2 }),
    note: optionalString(payload.note, 'note', { max: 1000, trim: true })
  }
}

function validateShiftClose(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'counted_cash', 'note'])
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    counted_cash: money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2 }),
    note: optionalString(payload.note, 'note', { max: 1000, trim: true })
  }
}

function validateDrawerMovement(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'type', 'amount', 'reason','source_shift_id','receiver_confirmed','approval_id'])
  const type = enumeration(payload.type, 'type', ['paid_in', 'paid_out', 'float', 'handover', 'count'])
  if(type!=='handover'&&['source_shift_id','receiver_confirmed','approval_id'].some(key=>payload[key]!==undefined)){
    fail('payload','handover fields cannot be attached to an ordinary drawer movement')
  }
  if(type==='handover'&&payload.receiver_confirmed!==true){
    fail('receiver_confirmed','must confirm that the receiving operator counted and received the cash')
  }
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    type,
    amount: money(payload.amount, 'amount', { allowZero: type === 'count', maxScale: 2 }),
    reason: longText(payload.reason, 'reason', 500),
    ...(type==='handover'?{
      source_shift_id:uuid(payload.source_shift_id,'source_shift_id'),
      receiver_confirmed:boolean(payload.receiver_confirmed,'receiver_confirmed'),
      approval_id:optionalUuid(payload.approval_id,'approval_id')
    }:{})
  }
}

function validateCashupSubmit(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'counted_cash', 'counted_card', 'notes', 'proof_refs'])
  const proofRefs = payload.proof_refs === undefined ? [] : array(payload.proof_refs, 'proof_refs', { max: 20 })
    .map((value, index) => string(value, `proof_refs[${index}]`, { min: 1, max: 200, trim: true }))
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    counted_cash: money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2 }),
    counted_card: optionalMoney(payload.counted_card, 'counted_card', { allowZero: true, maxScale: 2 }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    proof_refs: proofRefs
  }
}

function validateCashupProofAttach(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['cashup_id', 'file_name', 'mime_type', 'byte_count', 'sha256', 'file_bytes_b64'])
  const fileName = string(payload.file_name, 'file_name', { min: 1, max: 120, trim: true })
  if (/[\\/\u0000-\u001f]/.test(fileName)) fail('file_name', 'must be a plain file name without path separators or control characters')
  const mimeType = enumeration(payload.mime_type, 'mime_type', ['application/pdf', 'image/jpeg', 'image/png'])
  const byteCount = integer(payload.byte_count, 'byte_count', { min: 1, max: 614400 })
  const sha256 = string(payload.sha256, 'sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  const fileBytesB64 = string(payload.file_bytes_b64, 'file_bytes_b64', { min: 4, max: 820000,
    pattern: /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/ })
  if (fileBytesB64.length % 4 !== 0) fail('file_bytes_b64', 'must be a complete base64 value')
  return { cashup_id: uuid(payload.cashup_id, 'cashup_id'), file_name: fileName, mime_type: mimeType,
    byte_count: byteCount, sha256, file_bytes_b64: fileBytesB64 }
}

function validateCashupReview(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['cashup_id', 'decision', 'reason', 'approval_id'])
  return {
    cashup_id: uuid(payload.cashup_id, 'cashup_id'),
    decision: enumeration(payload.decision, 'decision', ['approved', 'rejected']),
    reason: optionalString(payload.reason, 'reason', { max: 1000, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateCashupHandover(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'expected_shift_version', 'counted_cash', 'notes'])
  const countedCash = money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 })
  if (countedCash.startsWith('-')) fail('counted_cash', 'must be non-negative')
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    expected_shift_version: integer(payload.expected_shift_version, 'expected_shift_version', { min: 1, max: 999999999 }),
    counted_cash: countedCash,
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true })
  }
}

function validateDelegatedCashupHandover(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'expected_shift_version', 'counted_cash', 'notes', 'approval_id', 'attendance_id'])
  const { approval_id, attendance_id, ...count } = payload
  return { ...validateCashupHandover(count), approval_id: optionalUuid(approval_id, 'approval_id'),
    ...(attendance_id !== undefined ? { attendance_id: optionalUuid(attendance_id, 'attendance_id') } : {}) }
}

function validateCashupReopen(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['cashup_id', 'expected_status', 'counted_cash', 'counted_card', 'notes', 'proof_refs', 'reason', 'approval_id'])
  const proofRefs = payload.proof_refs === undefined ? [] : array(payload.proof_refs, 'proof_refs', { max: 20 })
    .map((value, index) => string(value, `proof_refs[${index}]`, { min: 1, max: 200, trim: true }))
  const countedCash = money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2 })
  const countedCard = optionalMoney(payload.counted_card, 'counted_card', { allowZero: true, maxScale: 2 })
  if (countedCash.startsWith('-')) fail('counted_cash', 'must not be negative')
  if (countedCard?.startsWith('-')) fail('counted_card', 'must not be negative')
  return {
    cashup_id: uuid(payload.cashup_id, 'cashup_id'),
    expected_status: enumeration(payload.expected_status, 'expected_status', ['approved', 'rejected']),
    counted_cash: countedCash,
    counted_card: countedCard,
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    proof_refs: proofRefs,
    reason: longText(payload.reason, 'reason', 1000),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateCloseReportApprove(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'outlet_id', 'business_date', 'report_id', 'snapshot_watermark', 'content_sha256',
    'note', 'acknowledge_external_unverified', 'approval_id', 'operator_counted_mobile_money',
    'operator_counted_card'
  ])
  const reportId = string(payload.report_id, 'report_id', { min: 32, max: 32, pattern: /^[a-f0-9]{32}$/ })
  const contentHash = string(payload.content_sha256, 'content_sha256', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  return {
    outlet_id: uuid(payload.outlet_id, 'outlet_id'),
    business_date: dateString(payload.business_date, 'business_date'),
    report_id: reportId,
    snapshot_watermark: integer(payload.snapshot_watermark, 'snapshot_watermark', { min: 0 }),
    content_sha256: contentHash,
    note: optionalString(payload.note, 'note', { max: 1000, trim: true }),
    acknowledge_external_unverified: boolean(payload.acknowledge_external_unverified, 'acknowledge_external_unverified'),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    operator_counted_mobile_money: optionalMoney(payload.operator_counted_mobile_money, 'operator_counted_mobile_money', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 }),
    operator_counted_card: optionalMoney(payload.operator_counted_card, 'operator_counted_card', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 })
  }
}

function validateStockReceive(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'quantity', 'unit_cost', 'supplier_ref', 'lot_code', 'expires_on'])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    quantity: quantity(payload.quantity, 'quantity'),
    unit_cost: optionalMoney(payload.unit_cost, 'unit_cost', { allowZero: true, maxScale: 4 }),
    supplier_ref: optionalString(payload.supplier_ref, 'supplier_ref', { max: 160, trim: true }),
    lot_code: optionalString(payload.lot_code, 'lot_code', { max: 120, trim: true }),
    expires_on: payload.expires_on ? dateString(payload.expires_on, 'expires_on') : null
  }
}

function validateStockAdjust(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'delta', 'reason', 'approval_id'])
  const delta = quantity(payload.delta, 'delta', { allowZero: false, maxScale: 6 })
  if (!delta.startsWith('-')) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'delta must be negative; use stock.receive for increases')
  }
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    delta,
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStockStocktake(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'counted_quantity', 'reason'])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    counted_quantity: quantity(payload.counted_quantity, 'counted_quantity', { allowZero: true }),
    reason: optionalString(payload.reason, 'reason', { max: 500, trim: true })
  }
}

function validateStockCountApply(payload: Payload): Payload {
  const body = object(payload, 'payload')
  keys(body, 'payload', ['count_id', 'reason', 'approval_id', 'disposition_code'])
  return { count_id: uuid(body.count_id, 'payload.count_id'), reason: longText(body.reason, 'payload.reason', 500),
    approval_id: optionalUuid(body.approval_id, 'payload.approval_id'),
    disposition_code: body.disposition_code == null ? null : enumeration(body.disposition_code, 'payload.disposition_code', ['waste', 'comp', 'unexplained']) }
}

function validateStockBatchRecord(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['mode', 'lines', 'notes'])
  const mode = enumeration(payload.mode, 'mode', ['receive', 'count', 'lot_count'])
  if (mode === 'lot_count') {
    const lines = array(payload.lines, 'lines', { min: 1, max: 1 }).map((value) => {
      const row = object(value, 'lines[0]')
      keys(row, 'lines[0]', ['product_id', 'lot_id', 'expected_product_version', 'expected_lot_version',
        'expected_stock_version', 'expected_conversion_version', 'quantity', 'counted_bottles', 'counted_pours', 'reason'])
      const conversion = optionalInteger(row.expected_conversion_version, 'expected_conversion_version', { min: 1 })
      const bottles = conversion === null ? null : integer(row.counted_bottles, 'counted_bottles', { min: 0, max: 1000000000 })
      const pours = conversion === null ? null : nonnegativeStockQuantity(row.counted_pours, 'counted_pours')
      return { product_id: uuid(row.product_id, 'product_id'), lot_id: uuid(row.lot_id, 'lot_id'),
        expected_product_version: integer(row.expected_product_version, 'expected_product_version', { min: 1 }),
        expected_lot_version: integer(row.expected_lot_version, 'expected_lot_version', { min: 1 }),
        expected_stock_version: integer(row.expected_stock_version, 'expected_stock_version', { min: 0 }),
        expected_conversion_version: conversion, quantity: conversion === null ? nonnegativeStockQuantity(row.quantity, 'quantity') : null,
        counted_bottles: bottles, counted_pours: pours, reason: longText(row.reason, 'reason', 500) }
    })
    return { mode, lines, notes: optionalString(payload.notes, 'notes', { max: 1000, trim: true }) }
  }
  const seen = new Set<string>()
  const lines = array(payload.lines, 'lines', { min: 1, max: 200 }).map((value, index) => {
    const path = `lines[${index}]`
    const row = object(value, path)
    keys(row, path, ['product_id', 'quantity', 'expected_stock_version', 'reason'])
    const productId = uuid(row.product_id, `${path}.product_id`)
    if (seen.has(productId)) fail(`${path}.product_id`, 'must not repeat in one stock operation')
    seen.add(productId)
    const version = optionalInteger(row.expected_stock_version, `${path}.expected_stock_version`, { min: 0 })
    if (mode === 'count' && version === null) fail(`${path}.expected_stock_version`, 'is required for every physical count')
    const amount = quantity(row.quantity, `${path}.quantity`, { allowZero: mode === 'count' })
    if (amount.startsWith('-')) fail(`${path}.quantity`, 'must not be negative')
    return { product_id: productId, quantity: amount,
      expected_stock_version: version, reason: longText(row.reason, `${path}.reason`, 500) }
  })
  return { mode, lines, notes: optionalString(payload.notes, 'notes', { max: 1000, trim: true }) }
}

function validateStockItemSave(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'expected_version', 'outlet_id', 'name', 'category', 'unit', 'barcode', 'reorder_level', 'unit_cost', 'opening_stock'])
  const productId = optionalUuid(payload.product_id, 'product_id')
  const version = optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  if (productId && version === null) fail('expected_version', 'is required when editing a counted stock item')
  if (!productId && version !== null) fail('expected_version', 'is only valid when editing a counted stock item')
  const opening = quantity(payload.opening_stock ?? '0', 'opening_stock', { allowZero: true })
  if (opening.startsWith('-')) fail('opening_stock', 'must not be negative')
  if (productId && Number(opening) !== 0) fail('opening_stock', 'cannot be added again when editing stock details')
  const reorder = quantity(payload.reorder_level ?? '0', 'reorder_level', { allowZero: true })
  const cost = optionalMoney(payload.unit_cost, 'unit_cost', { allowZero: true, maxScale: 4 })
  if (reorder.startsWith('-')) fail('reorder_level', 'must not be negative')
  if (cost?.startsWith('-')) fail('unit_cost', 'must not be negative')
  return { product_id: productId, expected_version: version, outlet_id: optionalUuid(payload.outlet_id, 'outlet_id'),
    name: string(payload.name, 'name', { min: 1, max: 200, trim: true }),
    category: optionalString(payload.category, 'category', { max: 80, trim: true }),
    unit: string(payload.unit, 'unit', { min: 1, max: 40, trim: true }),
    barcode: optionalString(payload.barcode, 'barcode', { max: 120, trim: true }),
    reorder_level: reorder, unit_cost: cost, opening_stock: opening }
}

function validateStockWaste(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'quantity', 'reason', 'approval_id'])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    quantity: quantity(payload.quantity, 'quantity'),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStockLotWaste(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['lot_id', 'product_id', 'expected_version', 'quantity', 'reason', 'approval_id'])
  return {
    lot_id: uuid(payload.lot_id, 'lot_id'),
    product_id: uuid(payload.product_id, 'product_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    quantity: quantity(payload.quantity, 'quantity'),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function nonnegativeStockQuantity(value: unknown, field: string) {
  const amount = quantity(value, field, { allowZero: true, maxScale: 6 })
  if (amount.startsWith('-')) fail(field, 'must not be negative')
  return amount
}

function positiveStockQuantity(value: unknown, field: string) {
  const amount = nonnegativeStockQuantity(value, field)
  if (/^0+(?:\.0+)?$/.test(amount)) fail(field, 'must be greater than zero')
  return amount
}

function validateStockUnitConversionUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'product_id', 'expected_product_version', 'expected_conversion_version',
    'base_per_bottle', 'bottles_per_case', 'base_per_pour', 'apply_to_existing_lots', 'reason', 'approval_id'
  ])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    expected_product_version: integer(payload.expected_product_version, 'expected_product_version', { min: 1 }),
    expected_conversion_version: integer(payload.expected_conversion_version, 'expected_conversion_version', { min: 0 }),
    base_per_bottle: positiveStockQuantity(payload.base_per_bottle, 'base_per_bottle'),
    bottles_per_case: integer(payload.bottles_per_case, 'bottles_per_case', { min: 1, max: 1000000 }),
    base_per_pour: positiveStockQuantity(payload.base_per_pour, 'base_per_pour'),
    apply_to_existing_lots: boolean(payload.apply_to_existing_lots, 'apply_to_existing_lots'),
    reason: string(payload.reason, 'reason', { min: 8, max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStockCaseReceive(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'product_id', 'expected_product_version', 'expected_stock_version', 'expected_conversion_version',
    'case_quantity', 'case_unit_cost', 'supplier_reference', 'lot_code', 'expires_on', 'reason'
  ])
  const caseUnitCost = money(payload.case_unit_cost, 'case_unit_cost', { allowZero: true, maxScale: 4, maxIntegerDigits: 10 })
  if (caseUnitCost.startsWith('-')) fail('case_unit_cost', 'must not be negative')
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    expected_product_version: integer(payload.expected_product_version, 'expected_product_version', { min: 1 }),
    expected_stock_version: integer(payload.expected_stock_version, 'expected_stock_version', { min: 0 }),
    expected_conversion_version: integer(payload.expected_conversion_version, 'expected_conversion_version', { min: 1 }),
    case_quantity: positiveStockQuantity(payload.case_quantity, 'case_quantity'),
    case_unit_cost: caseUnitCost,
    supplier_reference: optionalString(payload.supplier_reference, 'supplier_reference', { max: 160, trim: true }),
    lot_code: optionalString(payload.lot_code, 'lot_code', { max: 120, trim: true }),
    expires_on: optionalDate(payload.expires_on, 'expires_on'),
    reason: string(payload.reason, 'reason', { min: 3, max: 500, trim: true })
  }
}

function validateStockLiquorCount(payload: Payload) {
  if (payload.count_id != null) return validateStockCountApply(payload)
  object(payload, 'payload')
  keys(payload, 'payload', [
    'product_id', 'lot_id', 'expected_product_version', 'expected_lot_version',
    'expected_stock_version', 'counted_quantity', 'expected_conversion_version', 'counted_bottles', 'counted_pours',
    'disposition_code', 'reason', 'approval_id'
  ])
  const countedQuantity = payload.counted_quantity === undefined
    ? null
    : nonnegativeStockQuantity(payload.counted_quantity, 'counted_quantity')
  const expectedConversionVersion = optionalInteger(payload.expected_conversion_version, 'expected_conversion_version', { min: 0 })
  const countedBottles = payload.counted_bottles === undefined
    ? null
    : integer(payload.counted_bottles, 'counted_bottles', { min: 0, max: 1000000000 })
  const countedPours = payload.counted_pours === undefined
    ? null
    : nonnegativeStockQuantity(payload.counted_pours, 'counted_pours')
  const usesBottleConversion = expectedConversionVersion !== null || countedBottles !== null || countedPours !== null
  if (usesBottleConversion && (expectedConversionVersion === null || expectedConversionVersion < 1
    || countedBottles === null || countedPours === null)) {
    fail('expected_conversion_version', 'a configured conversion version, whole bottles and measured pours are required together')
  }
  if (!usesBottleConversion && countedQuantity === null) {
    fail('counted_quantity', 'is required when no verified bottle conversion is configured')
  }
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    lot_id: uuid(payload.lot_id, 'lot_id'),
    expected_product_version: integer(payload.expected_product_version, 'expected_product_version', { min: 1 }),
    expected_lot_version: integer(payload.expected_lot_version, 'expected_lot_version', { min: 1 }),
    expected_stock_version: integer(payload.expected_stock_version, 'expected_stock_version', { min: 0 }),
    counted_quantity: countedQuantity,
    expected_conversion_version: expectedConversionVersion,
    counted_bottles: countedBottles,
    counted_pours: countedPours,
    disposition_code: enumeration(payload.disposition_code, 'disposition_code', ['waste', 'comp', 'unexplained']),
    reason: string(payload.reason, 'reason', { min: 1, max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStockLotRelease(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['lot_id', 'expected_version', 'verified_lot_code', 'verified_expires_on', 'no_expiry_confirmed', 'reason', 'approval_id'])
  return {
    lot_id: uuid(payload.lot_id, 'lot_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    verified_lot_code: string(payload.verified_lot_code, 'verified_lot_code', { min: 1, max: 120, trim: true }),
    verified_expires_on: optionalDate(payload.verified_expires_on, 'verified_expires_on'),
    no_expiry_confirmed: boolean(payload.no_expiry_confirmed, 'no_expiry_confirmed'),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStockTransfer(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'to_outlet_id', 'quantity', 'reason'])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    to_outlet_id: uuid(payload.to_outlet_id, 'to_outlet_id'),
    quantity: quantity(payload.quantity, 'quantity'),
    reason: string(payload.reason, 'reason', { min: 8, max: 500, trim: true })
  }
}

function validateSupplierUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'supplier_id', 'expected_version', 'name', 'contact_name', 'phone', 'email', 'address', 'notes', 'active'
  ])
  const supplierId = optionalUuid(payload.supplier_id, 'supplier_id')
  const expectedVersion = optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  if ((supplierId === null) !== (expectedVersion === null)) {
    fail('expected_version', 'supplier_id and expected_version must be supplied together')
  }
  return {
    supplier_id: supplierId,
    expected_version: expectedVersion,
    name: string(payload.name, 'name', { min: 1, max: 160, trim: true }),
    contact_name: optionalString(payload.contact_name, 'contact_name', { max: 160, trim: true }),
    phone: optionalString(payload.phone, 'phone', { max: 40, trim: true }),
    email: optionalString(payload.email, 'email', { max: 200, trim: true }),
    address: optionalString(payload.address, 'address', { max: 500, trim: true }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    active: optionalBoolean(payload.active, 'active', true)
  }
}

function validateSupplierItemSet(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'product_id', 'supplier_id', 'expected_product_version', 'expected_supplier_version', 'expected_version', 'unit_cost'
  ])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    supplier_id: uuid(payload.supplier_id, 'supplier_id'),
    expected_product_version: integer(payload.expected_product_version, 'expected_product_version', { min: 1 }),
    expected_supplier_version: integer(payload.expected_supplier_version, 'expected_supplier_version', { min: 1 }),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 }),
    unit_cost: optionalMoney(payload.unit_cost, 'unit_cost', { allowZero: true, maxScale: 4, maxIntegerDigits: 10 })
  }
}

function validatePurchaseOrderCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['supplier_id', 'expected_supplier_version', 'expected_on', 'notes', 'lines', 'approval_id'])
  const lines = array(payload.lines, 'lines', { min: 1, max: 200 }).map((line, index) => {
    const row = object(line, `lines[${index}]`)
    keys(row, `lines[${index}]`, ['product_id', 'quantity', 'unit_cost', 'tax_rate', 'expected_product_version', 'expected_supplier_item_version', 'expected_unit_cost'])
    const taxRate = optionalMoney(row.tax_rate, `lines[${index}].tax_rate`, { allowZero: true, maxScale: 4 })
    if (taxRate !== null && Number.parseFloat(taxRate) > 1) fail(`lines[${index}].tax_rate`, 'must be between 0 and 1')
    // Optional recommendation binding (W04): when a client creates an order
    // from a reviewed suggestion it pins the product version, preferred-
    // supplier row version and unit cost it reviewed; the server refuses
    // RECOMMENDATION_STALE if any moved. Absent = legacy behaviour.
    const expectedProductVersion = optionalInteger(row.expected_product_version, `lines[${index}].expected_product_version`, { min: 1 })
    const expectedSupplierItemVersion = optionalInteger(row.expected_supplier_item_version, `lines[${index}].expected_supplier_item_version`, { min: 1 })
    const expectedUnitCost = optionalMoney(row.expected_unit_cost, `lines[${index}].expected_unit_cost`, { allowZero: true, maxScale: 4 })
    return {
      product_id: uuid(row.product_id, `lines[${index}].product_id`),
      quantity: quantity(row.quantity, `lines[${index}].quantity`),
      unit_cost: money(row.unit_cost, `lines[${index}].unit_cost`, { allowZero: true, maxScale: 4 }),
      tax_rate: taxRate,
      ...(expectedProductVersion !== undefined ? { expected_product_version: expectedProductVersion } : {}),
      ...(expectedSupplierItemVersion !== undefined ? { expected_supplier_item_version: expectedSupplierItemVersion } : {}),
      ...(expectedUnitCost !== undefined && expectedUnitCost !== null ? { expected_unit_cost: expectedUnitCost } : {})
    }
  })
  if (new Set(lines.map((line) => line.product_id)).size !== lines.length) {
    fail('lines', 'must not contain duplicate products')
  }
  return {
    supplier_id: uuid(payload.supplier_id, 'supplier_id'),
    expected_supplier_version: optionalInteger(payload.expected_supplier_version, 'expected_supplier_version', { min: 1 }),
    expected_on: payload.expected_on ? dateString(payload.expected_on, 'expected_on') : null,
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    lines,
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validatePurchaseOrderCancel(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['purchase_order_id', 'expected_version', 'reason', 'approval_id'])
  return {
    purchase_order_id: uuid(payload.purchase_order_id, 'purchase_order_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    reason: longText(payload.reason, 'reason', 1000),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validatePurchaseOrderReceive(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['purchase_order_id', 'expected_version', 'supplier_reference', 'notes', 'received_on', 'lines'])
  const lines = array(payload.lines, 'lines', { min: 1, max: 200 }).map((line, index) => {
    const row = object(line, `lines[${index}]`)
    keys(row, `lines[${index}]`, ['purchase_order_line_id', 'quantity', 'unit_cost', 'lot_code', 'expires_on', 'receipt_unit', 'expected_conversion_version'])
    const receiptUnit = row.receipt_unit === undefined ? 'base' : string(row.receipt_unit, `lines[${index}].receipt_unit`, { min: 4, max: 4, trim: true })
    if (receiptUnit !== 'base' && receiptUnit !== 'case') fail(`lines[${index}].receipt_unit`, 'must be base or case')
    const expectedConversionVersion = optionalInteger(row.expected_conversion_version, `lines[${index}].expected_conversion_version`, { min: 1 })
    if (receiptUnit === 'case' && expectedConversionVersion === null) fail(`lines[${index}].expected_conversion_version`, 'is required for case receipts')
    if (receiptUnit === 'base' && expectedConversionVersion !== null) fail(`lines[${index}].expected_conversion_version`, 'is only valid for case receipts')
    const receiptQuantity = quantity(row.quantity, `lines[${index}].quantity`)
    if (receiptUnit === 'case' && !/^\d+(?:\.0+)?$/.test(receiptQuantity)) {
      fail(`lines[${index}].quantity`, 'must be a whole number of cases')
    }
    const parsed = {
      purchase_order_line_id: uuid(row.purchase_order_line_id, `lines[${index}].purchase_order_line_id`),
      quantity: receiptQuantity,
      unit_cost: optionalMoney(row.unit_cost, `lines[${index}].unit_cost`, { allowZero: true, maxScale: 4 }),
      lot_code: optionalString(row.lot_code, `lines[${index}].lot_code`, { max: 120, trim: true }),
      expires_on: row.expires_on ? dateString(row.expires_on, `lines[${index}].expires_on`) : null
    }
    // Omit the additive fields for existing base-unit receipts so those saved
    // operation payloads remain compatible with earlier local service schemas.
    return receiptUnit === 'case' ? { ...parsed, receipt_unit: 'case', expected_conversion_version: expectedConversionVersion } : parsed
  })
  return {
    purchase_order_id: uuid(payload.purchase_order_id, 'purchase_order_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    supplier_reference: optionalString(payload.supplier_reference, 'supplier_reference', { max: 160, trim: true }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    received_on: payload.received_on ? dateString(payload.received_on, 'received_on') : null,
    lines
  }
}

function validateCustomerCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['name', 'phone', 'email', 'credit_limit', 'notes', 'marketing_opt_in'])
  const email = optionalString(payload.email, 'email', { max: 200, trim: true })
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('email', 'must be a valid email address')
  return {
    name: string(payload.name, 'name', { min: 1, max: 160, trim: true }),
    phone: optionalString(payload.phone, 'phone', { max: 40, trim: true }),
    email,
    credit_limit: optionalMoney(payload.credit_limit, 'credit_limit', { allowZero: true, maxScale: 2 }) ?? '0.00',
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    marketing_opt_in: optionalBoolean(payload.marketing_opt_in, 'marketing_opt_in') ?? false
  }
}

function validateCustomerProfileUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['customer_id', 'expected_version', 'name', 'phone', 'email', 'notes', 'marketing_opt_in'])
  const email = optionalString(payload.email, 'email', { max: 200, trim: true })
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('email', 'must be a valid email address')
  return {
    customer_id: uuid(payload.customer_id, 'customer_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1, max: 999999999 }),
    name: string(payload.name, 'name', { min: 1, max: 160, trim: true }),
    phone: optionalString(payload.phone, 'phone', { max: 40, trim: true }),
    email,
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    marketing_opt_in: boolean(payload.marketing_opt_in, 'marketing_opt_in')
  }
}

function validateCreditPayment(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['customer_id', 'amount', 'method', 'shift_id', 'reference'])
  return {
    customer_id: uuid(payload.customer_id, 'customer_id'),
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2 }),
    method: enumeration(payload.method, 'method', ['cash', 'card', 'bank_transfer']),
    shift_id: uuid(payload.shift_id, 'shift_id'),
    reference: optionalString(payload.reference, 'reference', { max: 120, trim: true })
  }
}

function validateVoucherIssue(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['amount', 'code', 'expires_on', 'customer_id', 'approval_id'])
  return {
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2 }),
    code: optionalString(payload.code, 'code', { max: 60, trim: true, pattern: /^[A-Za-z0-9_-]+$/ }),
    expires_on: payload.expires_on ? dateString(payload.expires_on, 'expires_on') : null,
    customer_id: optionalUuid(payload.customer_id, 'customer_id'),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateCatalogueUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'expected_version', 'sku', 'name', 'category', 'price', 'tax_rate', 'track_stock', 'active'])
  const productId = optionalUuid(payload.product_id, 'product_id')
  const expectedVersion = optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  if (productId && expectedVersion === null) fail('expected_version', 'is required when updating a product')
    if (!productId && expectedVersion !== null) fail('expected_version', 'is only valid when updating a product')
  return {
    product_id: productId,
    expected_version: expectedVersion,
    sku: string(payload.sku, 'sku', { min: 1, max: 80, trim: true }),
    name: string(payload.name, 'name', { min: 1, max: 200, trim: true }),
    category: optionalString(payload.category, 'category', { max: 80, trim: true }),
    price: money(payload.price, 'price', { allowZero: true, maxScale: 2 }),
    tax_rate: money(String(payload.tax_rate ?? '0'), 'tax_rate', { allowZero: true, maxScale: 4 }),
    track_stock: optionalBoolean(payload.track_stock, 'track_stock', true),
    active: optionalBoolean(payload.active, 'active', true)
  }
}

function validateBarProductSave(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'menu_item_id', 'expected_menu_version', 'inventory_item_id', 'expected_stock_version',
    'name', 'category', 'price', 'barcode', 'depletion_qty', 'is_available', 'stock_mode', 'track_stock',
    'stock_name', 'stock_category', 'stock_unit', 'stock_barcode', 'outlet_id',
    'kitchen_station_id', 'prep_route_version',
    'opening_stock', 'reorder_level', 'unit_cost', 'selling_price',
    'pack6', 'pack12', 'pack24', 'pack6Barcode', 'pack12Barcode', 'pack24Barcode'
  ])
  const menuItemId = optionalUuid(payload.menu_item_id, 'menu_item_id')
  const expectedMenuVersion = optionalInteger(payload.expected_menu_version, 'expected_menu_version', { min: 1 })
  if (menuItemId && expectedMenuVersion === null) fail('expected_menu_version', 'is required when editing a Bar product')
  if (!menuItemId && expectedMenuVersion !== null) fail('expected_menu_version', 'is only valid when editing a Bar product')
  const inventoryItemId = optionalUuid(payload.inventory_item_id, 'inventory_item_id')
  const stockMode = enumeration(payload.stock_mode, 'stock_mode', ['create', 'link'])
  const trackStock = optionalBoolean(payload.track_stock, 'track_stock', true) === true
  if (stockMode === 'link' && !inventoryItemId) fail('inventory_item_id', 'is required when linking existing stock')
  if (stockMode === 'link' && !trackStock) fail('track_stock', 'must be enabled when linking a stock item')
  const expectedStockVersion = optionalInteger(payload.expected_stock_version, 'expected_stock_version', { min: 0 })
  if (stockMode === 'link' && expectedStockVersion === null) fail('expected_stock_version', 'is required when linking stock')
  const openingStock = quantity(payload.opening_stock ?? '0', 'opening_stock', { allowZero: true, maxScale: 6 })
  if (menuItemId && Number(openingStock) > 0) fail('opening_stock', 'must be zero when editing a product; use the Stock receipt workflow instead')
  if (!trackStock && Number(openingStock) > 0) fail('opening_stock', 'requires stock tracking')
  if (stockMode === 'create' && inventoryItemId && !menuItemId) fail('inventory_item_id', 'cannot be supplied for newly created stock')
  const packs = [6, 12, 24].map((size) => ({
    pack_size: size,
    enabled: optionalBoolean(payload[`pack${size}`], `pack${size}`, false),
    barcode: optionalString(payload[`pack${size}Barcode`], `pack${size}Barcode`, { max: 128, trim: true })
  }))
  if (!trackStock && packs.some((pack) => pack.enabled)) fail('packs', 'require a tracked stock product')
  return {
    menu_item_id: menuItemId,
    expected_menu_version: expectedMenuVersion,
    inventory_item_id: inventoryItemId,
    expected_stock_version: expectedStockVersion,
    name: string(payload.name, 'name', { min: 1, max: 200, trim: true }),
    category: string(payload.category, 'category', { min: 1, max: 80, trim: true }),
    price: money(payload.price, 'price', { allowZero: false, maxScale: 2 }),
    barcode: optionalString(payload.barcode, 'barcode', { max: 128, trim: true }),
    depletion_qty: quantity(payload.depletion_qty ?? '1', 'depletion_qty', { allowZero: false }),
    is_available: optionalBoolean(payload.is_available, 'is_available', true),
    ...(payload.kitchen_station_id === undefined ? {} : { kitchen_station_id: optionalUuid(payload.kitchen_station_id, 'kitchen_station_id') }),
    ...(payload.prep_route_version === undefined ? {} : { prep_route_version: optionalInteger(payload.prep_route_version, 'prep_route_version', { min: 1 }) }),
    stock_mode: stockMode,
    track_stock: trackStock,
    stock_name: string(payload.stock_name, 'stock_name', { min: 1, max: 200, trim: true }),
    stock_category: string(payload.stock_category, 'stock_category', { min: 1, max: 80, trim: true }),
    stock_unit: string(payload.stock_unit, 'stock_unit', { min: 1, max: 32, trim: true }),
    stock_barcode: optionalString(payload.stock_barcode, 'stock_barcode', { max: 128, trim: true }),
    outlet_id: optionalUuid(payload.outlet_id, 'outlet_id'),
    opening_stock: openingStock,
    reorder_level: quantity(payload.reorder_level ?? '0', 'reorder_level', { allowZero: true, maxScale: 6 }),
    unit_cost: money(payload.unit_cost ?? '0', 'unit_cost', { allowZero: true, maxScale: 4 }),
    selling_price: money(payload.selling_price ?? payload.price, 'selling_price', { allowZero: true, maxScale: 2 }),
    packs
  }
}

function validateCatalogueAvailability(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'available', 'expected_version'])
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    available: boolean(payload.available, 'available'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateExpenseCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'expense_date', 'category', 'description', 'amount', 'expense_account_code',
    'payment_account_code', 'supplier_id', 'reference'
  ])
  return {
    expense_date: dateString(payload.expense_date, 'expense_date'),
    category: string(payload.category, 'category', { min: 1, max: 80, trim: true }),
    description: longText(payload.description, 'description', 500),
    amount: money(payload.amount, 'amount'),
    expense_account_code: string(payload.expense_account_code, 'expense_account_code', { min: 1, max: 32, trim: true }),
    payment_account_code: string(payload.payment_account_code, 'payment_account_code', { min: 1, max: 32, trim: true }),
    supplier_id: optionalUuid(payload.supplier_id, 'supplier_id'),
    reference: optionalString(payload.reference, 'reference', { max: 120, trim: true })
  }
}

function validateExpenseVoid(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['expense_id', 'expected_version', 'reason', 'approval_id'])
  return {
    expense_id: uuid(payload.expense_id, 'expense_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateBriefingPublish(payload: Payload): Payload {
  object(payload, 'payload')
  keys(payload, 'payload', ['business_date', 'comparison_dates', 'consent', 'calculation_version', 'accounting_consent'])
  const dates = array(payload.comparison_dates, 'comparison_dates', { max: 4 })
    .map((value, index) => dateString(value, `comparison_dates[${index}]`))
  if (![0, 4].includes(dates.length) || new Set(dates).size !== dates.length) fail('comparison_dates', 'must contain zero or four distinct dates')
  if (payload.consent !== true || ![1, 2].includes(payload.calculation_version as number)) fail('payload', 'requires explicit consent and a supported calculation version')
  if (payload.calculation_version === 2 ? payload.accounting_consent !== true : payload.accounting_consent !== undefined) {
    fail('accounting_consent', 'requires separate explicit consent for calculation version 2 only')
  }
  return { business_date: dateString(payload.business_date, 'business_date'), comparison_dates: dates, consent: true,
    calculation_version: payload.calculation_version, ...(payload.calculation_version === 2 ? { accounting_consent: true } : {}) }
}

function validateRecurringExpense(payload: Payload): Payload {
  const body = validateLocalCommand(['template_id','occurrence_id','supplier_id'], ['effective_on','first_due','end_on','expense_date'],
    ['action','template_id','occurrence_id','supplier_id','expected_version','effective_on','first_due','end_on','cadence','amount_policy','amount',
      'currency','category','description','source_reference','expense_account_code','payment_account_code','receipt_required','active',
      'reason','expense_date','reference'])(payload)
  enumeration(body.action, 'action', ['save','generate','discard','post'])
  if (body.action === 'post') {
    uuid(body.occurrence_id, 'occurrence_id')
    integer(body.expected_version, 'expected_version', { min: 1 })
    const fields = ['expense_date','category','description','amount','expense_account_code','payment_account_code','supplier_id','reference']
    validateExpenseCreate(Object.fromEntries(fields.filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]])))
    string(body.currency, 'currency', { min: 3, max: 3 })
  } else if (body.action === 'save' && body.amount_policy === 'fixed') {
    money(body.amount, 'amount', { maxScale: 2, maxIntegerDigits: 12 })
  }
  return body
}

function validateAccountingAccountUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['code', 'name', 'type', 'active', 'expected_version', 'cash_flow_classification', 'parent_code', 'description'])
  const cashFlow = payload.cash_flow_classification === undefined || payload.cash_flow_classification === null
    ? payload.cash_flow_classification
    : enumeration(payload.cash_flow_classification, 'cash_flow_classification', ['cash', 'operating', 'investing', 'financing'])
  // A1: optional parent/description round-trip. Absent = preserve on
  // update; explicit null = clear. Parent existence/type/cycle are
  // enforced authoritatively in SQL under lock.
  const parentCode = payload.parent_code === undefined
    ? undefined
    : payload.parent_code === null
      ? null
      : string(payload.parent_code, 'parent_code', { min: 1, max: 32, trim: true, pattern: /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/ })
  const description = payload.description === undefined
    ? undefined
    : payload.description === null
      ? null
      : string(payload.description, 'description', { min: 0, max: 500, trim: true })
  return {
    code: string(payload.code, 'code', { min: 1, max: 32, trim: true, pattern: /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/ }),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    type: enumeration(payload.type, 'type', ['asset', 'liability', 'equity', 'revenue', 'expense']),
    active: payload.active === undefined ? true : boolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 }),
    ...(cashFlow === undefined ? {} : { cash_flow_classification: cashFlow }),
    ...(parentCode === undefined ? {} : { parent_code: parentCode }),
    ...(description === undefined ? {} : { description: description === '' ? null : description })
  }
}

function validateChecklistStart(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['template_key', 'checklist_date', 'shift_id'])
  return {
    template_key: string(payload.template_key, 'template_key', { min: 1, max: 80, trim: true, pattern: /^[a-z0-9][a-z0-9._-]*$/ }),
    checklist_date: payload.checklist_date === undefined || payload.checklist_date === null ? null : dateString(payload.checklist_date, 'checklist_date'),
    shift_id: optionalUuid(payload.shift_id, 'shift_id')
  }
}

function validateChecklistItemSet(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['checklist_id', 'item_id', 'completed', 'note', 'expected_version'])
  return {
    checklist_id: uuid(payload.checklist_id, 'checklist_id'),
    item_id: uuid(payload.item_id, 'item_id'),
    completed: boolean(payload.completed, 'completed'),
    note: optionalString(payload.note, 'note', { max: 500, trim: true }),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateIncidentLog(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['incident_date', 'category', 'severity', 'description', 'immediate_action'])
  return {
    incident_date: payload.incident_date === undefined || payload.incident_date === null ? null : dateString(payload.incident_date, 'incident_date'),
    category: string(payload.category, 'category', { min: 1, max: 80, trim: true }),
    severity: enumeration(payload.severity, 'severity', ['low', 'medium', 'high', 'critical']),
    description: longText(payload.description, 'description', 2000),
    immediate_action: optionalString(payload.immediate_action, 'immediate_action', { max: 1000, trim: true })
  }
}

function validateIncidentResolve(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['incident_id', 'expected_version', 'resolution'])
  return {
    incident_id: uuid(payload.incident_id, 'incident_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    resolution: longText(payload.resolution, 'resolution', 2000)
  }
}

function validateWorkforceShiftSchedule(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'shift_id', 'staff_id', 'work_date', 'starts_at', 'ends_at', 'break_minutes',
    'role_label', 'notes', 'expected_version'
  ])
  const shiftId = optionalUuid(payload.shift_id, 'shift_id')
  const startsAt = string(payload.starts_at, 'starts_at', { min: 5, max: 5, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ })
  const endsAt = string(payload.ends_at, 'ends_at', { min: 5, max: 5, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ })
  if (startsAt === endsAt) fail('ends_at', 'must differ from starts_at')
  return {
    shift_id: shiftId,
    staff_id: uuid(payload.staff_id, 'staff_id'),
    work_date: dateString(payload.work_date, 'work_date'),
    starts_at: startsAt,
    ends_at: endsAt,
    break_minutes: integer(payload.break_minutes ?? 0, 'break_minutes', { min: 0, max: 720 }),
    role_label: optionalString(payload.role_label, 'role_label', { max: 80, trim: true }),
    notes: optionalString(payload.notes, 'notes', { max: 500, trim: true }),
    expected_version: shiftId
      ? integer(payload.expected_version, 'expected_version', { min: 1 })
      : null
  }
}

function validateWorkforceShiftCancel(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'expected_version', 'reason'])
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    reason: longText(payload.reason, 'reason', 500)
  }
}

function validateWorkforceClockIn(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'workforce_shift_id', 'trading_shift_id', 'note', 'approval_id', 'role', 'expected_hours'])
  // expected_hours is optional: when absent the key must be omitted entirely
  // (an explicit undefined breaks canonical hashing, an explicit null would
  // change the operation hash vs the client's raw payload). Range mirrors
  // the UI and SQL contract: (0, 24].
  const expectedHours = payload.expected_hours === undefined ? undefined : (() => {
    const hours = Number(payload.expected_hours)
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24) fail('expected_hours', 'must be a number of hours between 0 and 24, exclusive of 0')
    return hours
  })()
  return {
    staff_id: optionalUuid(payload.staff_id, 'staff_id'),
    workforce_shift_id: optionalUuid(payload.workforce_shift_id, 'workforce_shift_id'),
    trading_shift_id: optionalUuid(payload.trading_shift_id, 'trading_shift_id'),
    note: optionalString(payload.note, 'note', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    role: optionalString(payload.role, 'role', { max: 40, trim: true }),
    ...(expectedHours !== undefined ? { expected_hours: expectedHours } : {})
  }
}

function validateWorkforceClockOut(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['attendance_id', 'note', 'approval_id'])
  return {
    attendance_id: uuid(payload.attendance_id, 'attendance_id'),
    note: optionalString(payload.note, 'note', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateWorkforceAttendanceRepairClockOut(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['attendance_id', 'confirmed_clocked_out_at', 'reason', 'approval_id'])
  const confirmed = string(payload.confirmed_clocked_out_at, 'confirmed_clocked_out_at', { min: 1, max: 64 })
  if (Number.isNaN(Date.parse(confirmed))) fail('confirmed_clocked_out_at', 'must be a valid timestamp')
  const reason = string(payload.reason, 'reason', { min: 10, max: 1000, trim: true })
  return {
    attendance_id: uuid(payload.attendance_id, 'attendance_id'),
    confirmed_clocked_out_at: confirmed,
    reason,
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateWorkforceAttendanceSelfClockIn(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['trading_shift_id', 'note', 'approval_id'])
  return {
    trading_shift_id: optionalUuid(payload.trading_shift_id, 'trading_shift_id'),
    note: optionalString(payload.note, 'note', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStaffCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['display_name', 'role', 'pin', 'capabilities', 'approval_id'])
  const capabilities = payload.capabilities === undefined
    ? null
    : array(payload.capabilities, 'capabilities', { max: 40 }).map((value, index) => enumeration(value, `capabilities[${index}]`, Object.values(CAPABILITIES)))
  return {
    display_name: string(payload.display_name, 'display_name', { min: 1, max: 120, trim: true }),
    role: enumeration(payload.role, 'role', Object.keys(ROLE_CAPABILITIES)),
    pin: pin(payload.pin),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    capabilities
  }
}

function validateStaffStatus(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'status', 'reason', 'approval_id'])
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    status: enumeration(payload.status, 'status', ['active', 'suspended']),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStaffUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'expected_version', 'display_name', 'role', 'pin', 'capabilities', 'reason', 'approval_id'])
  const role = enumeration(payload.role, 'role', ['manager', 'cashier'])
  const capabilities = payload.capabilities === undefined
    ? undefined
    : array(payload.capabilities, 'capabilities', { max: 40 }).map((value, index) => enumeration(value, `capabilities[${index}]`, Object.values(CAPABILITIES)))
  const roleCapabilities: readonly string[] = ROLE_CAPABILITIES[role]
  if (capabilities && (new Set(capabilities).size !== capabilities.length
    || !capabilities.includes(CAPABILITIES.POS_VIEW)
    || capabilities.some((capability) => !roleCapabilities.includes(capability)))) {
    fail('capabilities', 'must be unique, include pos.view, and stay within the selected role template')
  }
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    display_name: string(payload.display_name, 'display_name', { min: 1, max: 120, trim: true }),
    role,
    pin: payload.pin === undefined ? null : pin(payload.pin),
    ...(capabilities === undefined ? {} : { capabilities: [...capabilities].sort() }),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateStaffChangeOwnPin(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['current_pin', 'pin'])
  const currentPin = pin(payload.current_pin)
  const newPin = pin(payload.pin)
  if (currentPin === newPin) fail('pin', 'must be different from the current PIN')
  return { current_pin: currentPin, pin: newPin }
}

const SETTING_KEYS = [
  'daily_count_limit',
  'cash_model', 'receipt_footer', 'tax_inclusive',
  'allow_negative_stock', 'default_tax_rate', 'receipt_series',
  'discount_approval_threshold_percent'
]

function validateSettingValue(key: string, value: unknown) {
  if (key === 'daily_count_limit') return integer(value, key, { min: 1, max: 10 })
  if (key === 'receipt_footer') return string(value, key, { min: 0, max: 500, trim: true })
  if (key === 'receipt_series') {
    return string(value, key, { min: 1, max: 8, pattern: /^[A-Za-z0-9_-]+$/ })
  }
  if (key === 'cash_model') return enumeration(value, key, ['shared_drawer', 'personal'])
  if (key === 'tax_inclusive' || key === 'allow_negative_stock') {
    return boolean(value, key)
  }
  if (key === 'discount_approval_threshold_percent') {
    const percent = money(String(value ?? ''), key, { allowZero: true, maxScale: 4, maxIntegerDigits: 3 })
    if (Number.parseFloat(percent) > 100) fail(key, 'must be between 0 and 100')
    return percent
  }
  const rate = money(String(value ?? ''), key, { allowZero: true, maxScale: 4, maxIntegerDigits: 1 })
  if (Number.parseFloat(rate) > 1) fail(key, 'must be between 0 and 1')
  return rate
}

function validateSettingsUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['key', 'value', 'expected_version'])
  const key = enumeration(payload.key, 'key', SETTING_KEYS)
  return {
    key,
    value: validateSettingValue(key, payload.value),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 0 })
  }
}

function validateOutletCashModelUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['cash_model', 'expected_version'])
  return {
    cash_model: enumeration(payload.cash_model, 'cash_model', ['shared_drawer', 'personal_bank']),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1, max: 999999999 })
  }
}

function validateBusinessProfileUpdate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['business_name', 'currency', 'timezone', 'profile', 'expected_version', 'reason'])
  const profile = object(payload.profile, 'profile')
  const profileLimits = { company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80 }
  const profileFields = [...Object.keys(profileLimits), 'logo_data_url']
  keys(profile, 'profile', profileFields)
  const cleanProfile: Record<string, string> = Object.fromEntries(Object.entries(profileLimits).map(([key, max]) => [
    key, string(profile[key], `profile.${key}`, { min: 0, max, trim: true })
  ]))
  if (Object.hasOwn(profile, 'logo_data_url')) {
    const logo = string(profile.logo_data_url, 'profile.logo_data_url', { min: 0, max: 174786 })
    if (logo) {
      try { validateLocalLogoPngDataUrl(logo) }
      catch { fail('profile.logo_data_url', 'must be a valid canonical PNG no larger than 128 KiB and 1024 × 1024 pixels') }
    }
    cleanProfile.logo_data_url = logo
  }
  return {
    business_name: string(payload.business_name, 'business_name', { min: 1, max: 200, trim: true }),
    currency: string(payload.currency, 'currency', { min: 3, max: 3, pattern: /^[A-Z]{3}$/ }),
    timezone: string(payload.timezone, 'timezone', { min: 1, max: 80, pattern: /^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)*$/ }),
    profile: cleanProfile,
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    reason: longText(payload.reason, 'reason', 500)
  }
}

function validateJournalPost(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['entry_date', 'memo', 'lines', 'source_type', 'source_id'])
  const lines = array(payload.lines, 'lines', { min: 2, max: 500 }).map((line, index) => {
    const row = object(line, `lines[${index}]`)
    keys(row, `lines[${index}]`, ['account_code', 'debit', 'credit', 'description'])
    return {
      account_code: string(row.account_code, `lines[${index}].account_code`, { min: 1, max: 40, trim: true }),
      debit: optionalMoney(row.debit, `lines[${index}].debit`, { allowZero: true, maxScale: 2 }) ?? '0.00',
      credit: optionalMoney(row.credit, `lines[${index}].credit`, { allowZero: true, maxScale: 2 }) ?? '0.00',
      description: optionalString(row.description, `lines[${index}].description`, { max: 500, trim: true })
    }
  })
  return {
    entry_date: dateString(payload.entry_date, 'entry_date'),
    memo: longText(payload.memo, 'memo', 1000),
    lines,
    source_type: string(payload.source_type, 'source_type', { min: 1, max: 60, trim: true }),
    source_id: optionalUuid(payload.source_id, 'source_id')
  }
}

function validateManualJournalSubmit(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['entry_date','description','reference_number','evidence_ref','lines','source_id','source_type'])
  const journal=validateJournalPost({entry_date:payload.entry_date,memo:payload.description,source_type:'manual.approved',lines:array(payload.lines,'lines',{min:2,max:500}).map((line,index)=>{
    const row=object(line,`lines[${index}]`)
    keys(row,`lines[${index}]`,['account_id','debit','credit','memo'])
    return {account_code:row.account_id,debit:row.debit,credit:row.credit,description:row.memo}
  })})
  // A2: optional source linkage (e.g. the POS sale UUID this repair
  // journal relates to) so the draft can be found from its source
  // receipt instead of by copying the draft UUID. Absent keys stay
  // absent — stored payloads hash identically to pre-A2 submissions.
  const sourceId = payload.source_id === undefined ? undefined : optionalUuid(payload.source_id, 'source_id')
  const sourceType = payload.source_type === undefined ? undefined : optionalString(payload.source_type, 'source_type', { max: 60, trim: true })
  return {entry_date:journal.entry_date,description:journal.memo,reference_number:optionalString(payload.reference_number,'reference_number',{max:200,trim:true}),evidence_ref:string(payload.evidence_ref,'evidence_ref',{min:1,max:1000,trim:true}),lines:journal.lines.map(row=>({account_id:row.account_code,debit:row.debit,credit:row.credit,memo:row.description})),...(sourceId===undefined?{}:{source_id:sourceId}),...(sourceType===undefined?{}:{source_type:sourceType})}
}
function validateManualJournalAction(payload: Payload) {
  object(payload,'payload'); keys(payload,'payload',['draft_id','expected_version'])
  return {draft_id:uuid(payload.draft_id,'draft_id'),expected_version:integer(payload.expected_version,'expected_version',{min:1})}
}
function validatePeriodClosePrepare(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period'])
  return { period: monthString(payload.period, 'period') }
}

function validatePeriodCloseClose(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period', 'expected_version', 'checklist_hash', 'approval_id'])
  return {
    period: monthString(payload.period, 'period'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    checklist_hash: string(payload.checklist_hash, 'checklist_hash', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/i }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validatePeriodCloseReopen(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period', 'expected_version', 'reason', 'approval_id'])
  return {
    period: monthString(payload.period, 'period'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    reason: string(payload.reason, 'reason', { min: 8, max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateModifierGroupUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'modifier_group_id', 'code', 'name', 'required', 'min_selections', 'max_selections',
    'active', 'expected_version'
  ])
  return {
    modifier_group_id: optionalUuid(payload.modifier_group_id, 'modifier_group_id'),
    code: string(payload.code, 'code', { min: 1, max: 32, pattern: /^[A-Za-z0-9_-]+$/, trim: true }),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    required: optionalBoolean(payload.required, 'required', false),
    min_selections: optionalInteger(payload.min_selections, 'min_selections', { min: 0 }) ?? 0,
    max_selections: optionalInteger(payload.max_selections, 'max_selections', { min: 1 }) ?? 1,
    active: optionalBoolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateModifierOptionUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'modifier_option_id', 'modifier_group_id', 'code', 'name', 'price_delta',
    'sort_order', 'active', 'expected_version'
  ])
  return {
    modifier_option_id: optionalUuid(payload.modifier_option_id, 'modifier_option_id'),
    modifier_group_id: uuid(payload.modifier_group_id, 'modifier_group_id'),
    code: string(payload.code, 'code', { min: 1, max: 32, pattern: /^[A-Za-z0-9_-]+$/, trim: true }),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    price_delta: optionalMoney(payload.price_delta, 'price_delta', { allowZero: true, maxScale: 2 }) ?? '0.00',
    sort_order: optionalInteger(payload.sort_order, 'sort_order') ?? 0,
    active: optionalBoolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateProductModifierSet(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'groups', 'expected_version'])
  const groups = array(payload.groups ?? [], 'groups', { max: 50 }).map((group, index) => {
    const path = `groups[${index}]`
    if (typeof group === 'string') return uuid(group, path)
    const row = object(group, path)
    keys(row, path, ['modifier_group_id', 'group_id', 'sort_order'])
    const groupId = optionalUuid(row.modifier_group_id, `${path}.modifier_group_id`)
      ?? optionalUuid(row.group_id, `${path}.group_id`)
    if (!groupId) fail(`${path}.modifier_group_id`, 'is required')
    return {
      modifier_group_id: groupId,
      sort_order: optionalInteger(row.sort_order, `${path}.sort_order`, { min: 0 })
    }
  })
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    groups,
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateRecipeSet(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['product_id', 'lines', 'expected_version'])
  const lines = array(payload.lines ?? [], 'lines', { max: 200 }).map((line, index) => {
    const path = `lines[${index}]`
    const row = object(line, path)
    keys(row, path, ['ingredient_product_id', 'product_id', 'quantity', 'unit_cost'])
    const ingredientId = optionalUuid(row.ingredient_product_id, `${path}.ingredient_product_id`)
      ?? optionalUuid(row.product_id, `${path}.product_id`)
    if (!ingredientId) fail(`${path}.ingredient_product_id`, 'is required')
    return {
      ingredient_product_id: ingredientId,
      quantity: quantity(row.quantity, `${path}.quantity`),
      unit_cost: optionalMoney(row.unit_cost, `${path}.unit_cost`, { allowZero: true, maxScale: 2 }) ?? '0.00'
    }
  })
  const ingredients = lines.map((line) => line.ingredient_product_id)
  if (new Set(ingredients).size !== ingredients.length) fail('lines', 'must not contain duplicate ingredients')
  return {
    product_id: uuid(payload.product_id, 'product_id'),
    lines,
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 0 })
  }
}

function validatePromotionUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'promotion_id', 'code', 'name', 'discount_type', 'percent', 'amount',
    'minimum_subtotal', 'scope', 'product_id', 'category', 'active',
    'starts_on', 'ends_on', 'expected_version'
  ])
  const discountType = enumeration(payload.discount_type, 'discount_type', ['percent', 'amount'])
  const percent = optionalMoney(payload.percent, 'percent', { allowZero: true, maxScale: 4 }) ?? '0.00'
  const amount = optionalMoney(payload.amount, 'amount', { allowZero: true, maxScale: 2 }) ?? '0.00'
  const minimum = optionalMoney(payload.minimum_subtotal, 'minimum_subtotal', { allowZero: true, maxScale: 2 }) ?? '0.00'
  if (Number.parseFloat(percent) > 100) fail('percent', 'must be between 0 and 100')
  if (Number.parseFloat(minimum) < 0) fail('minimum_subtotal', 'must not be negative')
  if (discountType === 'percent' && Number.parseFloat(percent) <= 0) fail('percent', 'must be greater than zero for a percentage promotion')
  if (discountType === 'percent' && Number.parseFloat(amount) !== 0) fail('amount', 'must be zero for a percentage promotion')
  if (discountType === 'amount' && Number.parseFloat(amount) <= 0) fail('amount', 'must be greater than zero for a fixed promotion')
  if (discountType === 'amount' && Number.parseFloat(percent) !== 0) fail('percent', 'must be zero for a fixed promotion')
  return {
    promotion_id: optionalUuid(payload.promotion_id, 'promotion_id'),
    code: string(payload.code, 'code', { min: 1, max: 32, pattern: /^[A-Za-z0-9_-]+$/, trim: true }),
    name: string(payload.name, 'name', { min: 1, max: 160, trim: true }),
    discount_type: discountType,
    percent,
    amount,
    minimum_subtotal: minimum,
    scope: enumeration(payload.scope ?? 'all', 'scope', ['all', 'product', 'category']),
    product_id: optionalUuid(payload.product_id, 'product_id'),
    category: optionalString(payload.category, 'category', { max: 120, trim: true }),
    active: optionalBoolean(payload.active, 'active'),
    starts_on: optionalDate(payload.starts_on, 'starts_on'),
    ends_on: optionalDate(payload.ends_on, 'ends_on'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateLoyaltyProgramUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'program_id', 'outlet_id', 'name', 'earn_rate', 'redeem_value',
    'min_redeem_points', 'active', 'expected_version'
  ])
  const validated: Payload = {
    program_id: optionalUuid(payload.program_id, 'program_id'),
    name: optionalString(payload.name, 'name', { max: 120, trim: true }),
    earn_rate: money(payload.earn_rate, 'earn_rate', { allowZero: true, maxScale: 4 }),
    redeem_value: optionalMoney(payload.redeem_value, 'redeem_value', { allowZero: true, maxScale: 4 }) ?? '0.00',
    min_redeem_points: optionalInteger(payload.min_redeem_points, 'min_redeem_points', { min: 0 }) ?? 0,
    active: optionalBoolean(payload.active, 'active', true),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
  if (payload.outlet_id !== undefined) validated.outlet_id = optionalUuid(payload.outlet_id, 'outlet_id')
  return validated
}

function validateLoyaltyAccountEnrol(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['customer_id'])
  return { customer_id: uuid(payload.customer_id, 'customer_id') }
}

function validateLoyaltyPointsEarn(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['sale_id', 'customer_id', 'reference'])
  return {
    sale_id: uuid(payload.sale_id, 'sale_id'),
    customer_id: uuid(payload.customer_id, 'customer_id'),
    reference: optionalString(payload.reference, 'reference', { max: 200, trim: true })
  }
}

function validateLoyaltyPointsRedeem(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['customer_id', 'points', 'reference', 'sale_id'])
  return {
    customer_id: uuid(payload.customer_id, 'customer_id'),
    points: money(payload.points, 'points', { allowZero: false, maxScale: 0, maxIntegerDigits: 12 }),
    reference: string(payload.reference, 'reference', { min: 1, max: 200, trim: true }),
    sale_id: optionalUuid(payload.sale_id, 'sale_id')
  }
}

function validateLoyaltyPointsAdjust(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['customer_id', 'points', 'reason', 'approval_id'])
  return {
    customer_id: uuid(payload.customer_id, 'customer_id'),
    points: money(payload.points, 'points', { allowZero: false, maxScale: 0, maxIntegerDigits: 12 }),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateTipAllocate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['sale_id', 'staff_id', 'amount', 'points'])
  return {
    sale_id: uuid(payload.sale_id, 'sale_id'),
    staff_id: uuid(payload.staff_id, 'staff_id'),
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2 }),
    points: optionalMoney(payload.points, 'points', { allowZero: false, maxScale: 4 })
  }
}

function validateTipPayout(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'shift_id', 'amount', 'reason', 'approval_id'])
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    shift_id: uuid(payload.shift_id, 'shift_id'),
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2 }),
    reason: longText(payload.reason, 'reason', 500),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateTipPayoutReverse(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['payout_id', 'reason', 'recovery_shift_id', 'approval_id'])
  return {
    payout_id: uuid(payload.payout_id, 'payout_id'),
    reason: longText(payload.reason, 'reason', 500),
    recovery_shift_id: optionalUuid(payload.recovery_shift_id, 'recovery_shift_id'),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateSupportReportCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['category', 'severity', 'subject', 'message', 'diagnostics', 'metadata'])
  return {
    category: string(payload.category, 'category', { min: 1, max: 64, trim: true }),
    severity: enumeration(payload.severity ?? 'normal', 'severity', ['low', 'normal', 'high', 'critical']),
    subject: string(payload.subject, 'subject', { min: 1, max: 200, trim: true }),
    message: string(payload.message, 'message', { min: 1, max: 4000, trim: true }),
    diagnostics: objectValue(payload.diagnostics, 'diagnostics'),
    metadata: objectValue(payload.metadata, 'metadata')
  }
}

const EXPORT_SIGNING_KEYS = ['signature', 'signing_key', 'private_key', 'signature_key_id']

function validateExportBundleCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['limit', ...EXPORT_SIGNING_KEYS])
  if (EXPORT_SIGNING_KEYS.some((key) => key in payload)) {
    throw new BarLocalError(
      BAR_LOCAL_ERROR_CODES.EXPORT_DISABLED,
      'Local export signing is not available in this release. The bundle is recorded unsigned and cloud transport is disabled.'
    )
  }
  return { limit: optionalInteger(payload.limit, 'limit', { min: 1, max: 1000 }) ?? 200 }
}

function validateApInvoiceUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'invoice_id', 'supplier_id', 'invoice_number', 'invoice_date', 'due_date',
    'purchase_order_id', 'lines', 'subtotal', 'tax_total', 'total',
    'payable_account_code', 'tax_account_code', 'expected_version'
  ])
  const lines = array(payload.lines, 'lines', { min: 1, max: 500 }).map((line, index) => {
    const path = `lines[${index}]`
    const row = object(line, path)
    keys(row, path, ['description', 'expense_account_code', 'quantity', 'unit_price', 'tax_rate'])
    const taxRate = optionalMoney(row.tax_rate, `${path}.tax_rate`, { allowZero: true, maxScale: 4 }) ?? '0.00'
    if (Number.parseFloat(taxRate) > 1) fail(`${path}.tax_rate`, 'must be between 0 and 1')
    return {
      description: string(row.description, `${path}.description`, { min: 1, max: 240, trim: true }),
      expense_account_code: string(row.expense_account_code, `${path}.expense_account_code`, { min: 1, max: 40, trim: true }),
      quantity: quantity(row.quantity, `${path}.quantity`),
      unit_price: money(row.unit_price, `${path}.unit_price`, { allowZero: true, maxScale: 2 }),
      tax_rate: taxRate
    }
  })
  return {
    invoice_id: optionalUuid(payload.invoice_id, 'invoice_id'),
    supplier_id: uuid(payload.supplier_id, 'supplier_id'),
    invoice_number: string(payload.invoice_number, 'invoice_number', { min: 1, max: 80, trim: true }),
    invoice_date: dateString(payload.invoice_date, 'invoice_date'),
    due_date: optionalDate(payload.due_date, 'due_date'),
    purchase_order_id: optionalUuid(payload.purchase_order_id, 'purchase_order_id'),
    lines,
    subtotal: money(payload.subtotal, 'subtotal', { allowZero: true, maxScale: 2 }),
    tax_total: money(payload.tax_total, 'tax_total', { allowZero: true, maxScale: 2 }),
    total: money(payload.total, 'total', { allowZero: true, maxScale: 2 }),
    payable_account_code: string(payload.payable_account_code, 'payable_account_code', { min: 1, max: 40, trim: true }),
    tax_account_code: optionalString(payload.tax_account_code, 'tax_account_code', { max: 40, trim: true }),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateApInvoiceApprove(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['invoice_id', 'approval_id'])
  return {
    invoice_id: uuid(payload.invoice_id, 'invoice_id'),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateApPaymentPost(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'invoice_id', 'amount', 'payment_date', 'payment_account_code',
    'method', 'reference', 'approval_id'
  ])
  return {
    invoice_id: uuid(payload.invoice_id, 'invoice_id'),
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2 }),
    payment_date: dateString(payload.payment_date, 'payment_date'),
    payment_account_code: string(payload.payment_account_code, 'payment_account_code', { min: 1, max: 40, trim: true }),
    method: optionalString(payload.method, 'method', { max: 40, trim: true }),
    reference: optionalString(payload.reference, 'reference', { max: 120, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateApPaymentReverse(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['payment_id', 'reversal_date', 'reason', 'approval_id'])
  return {
    payment_id: uuid(payload.payment_id, 'payment_id'),
    reversal_date: optionalDate(payload.reversal_date, 'reversal_date'),
    reason: optionalString(payload.reason, 'reason', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateBankAccountUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'bank_account_id', 'name', 'institution', 'account_number',
    'account_code', 'active', 'expected_version'
  ])
  return {
    bank_account_id: optionalUuid(payload.bank_account_id, 'bank_account_id'),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    institution: optionalString(payload.institution, 'institution', { max: 120, trim: true }),
    account_number: optionalString(payload.account_number, 'account_number', { max: 80, trim: true }),
    account_code: string(payload.account_code, 'account_code', { min: 1, max: 40, trim: true }),
    active: optionalBoolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function bankMoneyCents(value: string): bigint {
  const negative = value.startsWith('-')
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.')
  const cents = BigInt(whole || '0') * 100n + BigInt((fraction + '00').slice(0, 2))
  return negative ? -cents : cents
}

function validateBankStatementImport(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['bank_account_id', 'lines', 'statement_hash', 'file_name', 'opening_balance', 'closing_balance'])
  const evidenceKeys = ['statement_hash', 'file_name', 'opening_balance', 'closing_balance']
  const hasEvidenceHeader = evidenceKeys.some((key) => payload[key] !== undefined)
  const seen = new Set<string>()
  const lines = array(payload.lines, 'lines', { min: 1, max: 1000 }).map((line, index) => {
    const path = `lines[${index}]`
    const row = object(line, path)
    keys(row, path, ['external_ref', 'statement_date', 'amount', 'description', 'debit', 'credit', 'balance_after'])
    const hasDebit = row.debit !== undefined
    const hasCredit = row.credit !== undefined
    const hasBalance = row.balance_after !== undefined
    const hasEvidenceLine = hasDebit || hasCredit || hasBalance
    if (hasEvidenceLine && !(hasDebit && hasCredit && hasBalance)) {
      fail(path, 'debit, credit and balance_after must be supplied together with the statement evidence')
    }
    if (hasEvidenceHeader !== hasEvidenceLine) {
      fail(path, hasEvidenceHeader
        ? 'statement evidence lines require the statement hash, file name and opening/closing balances'
        : 'evidence lines require the statement hash, file name and opening/closing balances')
    }
    const externalRef = string(row.external_ref, `${path}.external_ref`, { min: 1, max: 120, trim: true })
    const statementDate = dateString(row.statement_date, `${path}.statement_date`)
    const amount = money(row.amount, `${path}.amount`, { allowZero: false, maxScale: 2 })
    const description = optionalString(row.description, `${path}.description`, { max: 500, trim: true })
    const dupKey = `${statementDate}|${externalRef}`
    if (seen.has(dupKey)) fail(path, 'duplicates a statement date and reference already present in this import')
    seen.add(dupKey)
    if (!hasEvidenceLine) {
      return { external_ref: externalRef, statement_date: statementDate, amount, description }
    }
    const debit = money(row.debit, `${path}.debit`, { allowZero: true, maxScale: 2 })
    const credit = money(row.credit, `${path}.credit`, { allowZero: true, maxScale: 2 })
    if (debit.startsWith('-')) fail(`${path}.debit`, 'must not be negative')
    if (credit.startsWith('-')) fail(`${path}.credit`, 'must not be negative')
    const debitCents = bankMoneyCents(debit)
    const creditCents = bankMoneyCents(credit)
    if (!((debitCents > 0n && creditCents === 0n) || (creditCents > 0n && debitCents === 0n))) {
      fail(path, 'must have exactly one positive side (debit or credit)')
    }
    if (bankMoneyCents(amount) !== creditCents - debitCents) {
      fail(`${path}.amount`, 'must equal credit minus debit')
    }
    const balanceAfter = money(row.balance_after, `${path}.balance_after`, { allowZero: true, maxScale: 2 })
    return {
      external_ref: externalRef, statement_date: statementDate, amount, description,
      debit, credit, balance_after: balanceAfter
    }
  })
  if (!hasEvidenceHeader) {
    return {
      bank_account_id: uuid(payload.bank_account_id, 'bank_account_id'),
      lines
    }
  }
  for (const key of evidenceKeys) {
    if (payload[key] === undefined) fail(key, 'is required when statement evidence is supplied')
  }
  const statementHash = string(payload.statement_hash, 'statement_hash', { min: 64, max: 64, trim: true }).toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(statementHash)) fail('statement_hash', 'must be a lowercase SHA-256 digest')
  const openingBalance = optionalMoney(payload.opening_balance, 'opening_balance', { allowZero: true, maxScale: 2 })
  if (openingBalance === null) fail('opening_balance', 'is required when statement evidence is supplied')
  const closingBalance = optionalMoney(payload.closing_balance, 'closing_balance', { allowZero: true, maxScale: 2 })
  if (closingBalance === null) fail('closing_balance', 'is required when statement evidence is supplied')
  return {
    bank_account_id: uuid(payload.bank_account_id, 'bank_account_id'),
    statement_hash: statementHash,
    file_name: string(payload.file_name, 'file_name', { min: 1, max: 240, trim: true }),
    opening_balance: openingBalance,
    closing_balance: closingBalance,
    lines
  }
}

function validateBankReconcile(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'statement_line_id', 'journal_entry_id', 'ap_payment_id', 'reconciled_on', 'note'
  ])
  const journalEntryId = optionalUuid(payload.journal_entry_id, 'journal_entry_id')
  const apPaymentId = optionalUuid(payload.ap_payment_id, 'ap_payment_id')
  if ((journalEntryId === null) === (apPaymentId === null)) {
    fail('journal_entry_id', 'exactly one of journal_entry_id or ap_payment_id is required')
  }
  return {
    statement_line_id: uuid(payload.statement_line_id, 'statement_line_id'),
    journal_entry_id: journalEntryId,
    ap_payment_id: apPaymentId,
    reconciled_on: optionalDate(payload.reconciled_on, 'reconciled_on'),
    note: optionalString(payload.note, 'note', { max: 500, trim: true })
  }
}

function validateTaxCodeUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['code', 'name', 'rate', 'active', 'expected_version'])
  const rate = money(payload.rate, 'rate', { allowZero: true, maxScale: 4, maxIntegerDigits: 1 })
  if (Number.parseFloat(rate) > 1) fail('rate', 'must be between 0 and 1')
  return {
    code: string(payload.code, 'code', { min: 1, max: 32, pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, trim: true }),
    name: string(payload.name, 'name', { min: 1, max: 160, trim: true }),
    rate,
    active: optionalBoolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validateTaxReturnPrepare(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period'])
  return { period: monthString(payload.period, 'period') }
}

function validateTaxReturnRecordFiling(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['return_id', 'filing_reference', 'expected_revision'])
  const expectedRevision = optionalInteger(payload.expected_revision, 'expected_revision', { min: 1 })
  if (expectedRevision === null) fail('expected_revision', 'is required to record a filing reference')
  return {
    return_id: uuid(payload.return_id, 'return_id'),
    filing_reference: string(payload.filing_reference, 'filing_reference', { min: 1, max: 120, trim: true }),
    expected_revision: expectedRevision
  }
}

function validatePayrollRunCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'period_start', 'period_end', 'pay_date', 'expense_account_code',
    'payable_account_code', 'deductions_account_code', 'lines'
  ])
  const lines = array(payload.lines ?? [], 'lines', { max: 2000 }).map((line, index) => {
    const path = `lines[${index}]`
    const row = object(line, path)
    keys(row, path, ['employee_ref', 'gross', 'deductions'])
    return {
      employee_ref: string(row.employee_ref, `${path}.employee_ref`, { min: 1, max: 64, trim: true }),
      gross: money(row.gross, `${path}.gross`, { allowZero: true, maxScale: 2 }),
      deductions: optionalMoney(row.deductions, `${path}.deductions`, { allowZero: true, maxScale: 2 }) ?? '0.00'
    }
  })
  return {
    period_start: dateString(payload.period_start, 'period_start'),
    period_end: dateString(payload.period_end, 'period_end'),
    pay_date: dateString(payload.pay_date, 'pay_date'),
    expense_account_code: string(payload.expense_account_code, 'expense_account_code', { min: 1, max: 40, trim: true }),
    payable_account_code: string(payload.payable_account_code, 'payable_account_code', { min: 1, max: 40, trim: true }),
    deductions_account_code: optionalString(payload.deductions_account_code, 'deductions_account_code', { max: 40, trim: true }),
    lines
  }
}

function validatePayrollRunPrepare(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['payroll_run_id', 'expected_version'])
  return {
    payroll_run_id: uuid(payload.payroll_run_id, 'payroll_run_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 })
  }
}

function validatePayrollRunFinalise(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['payroll_run_id', 'expected_version', 'approval_id'])
  return {
    payroll_run_id: uuid(payload.payroll_run_id, 'payroll_run_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validatePayrollSupersede(payload: Payload): Payload {
  object(payload, 'payload')
  keys(payload, 'payload', ['payroll_run_id','expected_version','reason','approval_id'])
  longText(payload.reason, 'reason', 500)
  if (String(payload.reason).trim().length < 8) fail('reason', 'explain the correction in at least eight characters')
  uuid(payload.payroll_run_id, 'payroll_run_id')
  integer(payload.expected_version, 'expected_version', { min: 1 })
  optionalUuid(payload.approval_id, 'approval_id')
  return payload
}

function validatePayrollTermsUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'effective_from', 'effective_to', 'pay_type', 'hourly_rate', 'monthly_salary',
    'overtime_multiplier', 'standard_monthly_hours', 'payment_reference', 'bank_account_name', 'bank_account_number', 'bank_branch_code'])
  const overtimeMultiplier = money(payload.overtime_multiplier, 'overtime_multiplier', { allowZero: false, maxScale: 4 })
  const standardMonthlyHours = money(payload.standard_monthly_hours, 'standard_monthly_hours', { allowZero: false, maxScale: 2 })
  if (Number(overtimeMultiplier) > 5) fail('overtime_multiplier', 'must be at most 5')
  if (Number(standardMonthlyHours) > 744) fail('standard_monthly_hours', 'must be at most 744')
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    effective_from: dateString(payload.effective_from, 'effective_from'),
    effective_to: optionalDate(payload.effective_to, 'effective_to'),
    pay_type: enumeration(payload.pay_type, 'pay_type', ['hourly', 'monthly_salary']),
    hourly_rate: money(payload.hourly_rate, 'hourly_rate', { allowZero: true, maxScale: 4 }),
    monthly_salary: money(payload.monthly_salary, 'monthly_salary', { allowZero: true, maxScale: 2 }),
    overtime_multiplier: overtimeMultiplier,
    standard_monthly_hours: standardMonthlyHours,
    payment_reference: optionalString(payload.payment_reference, 'payment_reference', { max: 120, trim: true }),
    bank_account_name: optionalString(payload.bank_account_name, 'bank_account_name', { max: 160, trim: true }),
    bank_account_number: optionalString(payload.bank_account_number, 'bank_account_number', { max: 80, trim: true }),
    bank_branch_code: optionalString(payload.bank_branch_code, 'bank_branch_code', { max: 40, trim: true })
  }
}

function validatePayrollVersionApproval(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['record_id', 'approval_id'])
  return {
    record_id: uuid(payload.record_id, 'record_id'),
    approval_id: uuid(payload.approval_id, 'approval_id')
  }
}

function validatePayrollConfigUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['jurisdiction_code', 'rule_version', 'effective_from', 'effective_to', 'currency', 'tax_brackets',
    'social_security_rate_percent', 'pension_rate_percent', 'health_fixed_amount', 'source_reference', 'source_document_hash'])
  const brackets = array(payload.tax_brackets, 'tax_brackets', { min: 1, max: 100 }).map((item, index) => {
    const path = `tax_brackets[${index}]`
    const row = object(item, path)
    keys(row, path, ['from', 'to', 'rate_percent'])
    const rate = money(row.rate_percent, `${path}.rate_percent`, { allowZero: true, maxScale: 4 })
    if (Number(rate) > 100) fail(`${path}.rate_percent`, 'must be at most 100')
    return {
      from: money(row.from, `${path}.from`, { allowZero: true, maxScale: 2 }),
      to: optionalMoney(row.to, `${path}.to`, { allowZero: true, maxScale: 2 }),
      rate_percent: rate
    }
  })
  const socialRate = money(payload.social_security_rate_percent, 'social_security_rate_percent', { allowZero: true, maxScale: 4 })
  const pensionRate = money(payload.pension_rate_percent, 'pension_rate_percent', { allowZero: true, maxScale: 4 })
  if (Number(socialRate) > 100) fail('social_security_rate_percent', 'must be at most 100')
  if (Number(pensionRate) > 100) fail('pension_rate_percent', 'must be at most 100')
  return {
    jurisdiction_code: string(payload.jurisdiction_code, 'jurisdiction_code', { min: 2, max: 16, trim: true }),
    rule_version: string(payload.rule_version, 'rule_version', { min: 1, max: 80, trim: true }),
    effective_from: dateString(payload.effective_from, 'effective_from'),
    effective_to: optionalDate(payload.effective_to, 'effective_to'),
    currency: string(payload.currency, 'currency', { min: 3, max: 3, trim: true, pattern: /^[A-Z]{3}$/ }),
    tax_brackets: brackets,
    social_security_rate_percent: socialRate,
    pension_rate_percent: pensionRate,
    health_fixed_amount: money(payload.health_fixed_amount, 'health_fixed_amount', { allowZero: true, maxScale: 2 }),
    source_reference: string(payload.source_reference, 'source_reference', { min: 3, max: 240, trim: true }),
    source_document_hash: string(payload.source_document_hash, 'source_document_hash', { min: 64, max: 64, pattern: /^[a-f0-9]{64}$/ })
  }
}

function validatePayrollTimeUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'period_start', 'period_end', 'regular_hours', 'overtime_hours', 'source_reference'])
  const regularHours = money(payload.regular_hours, 'regular_hours', { allowZero: true, maxScale: 2 })
  const overtimeHours = money(payload.overtime_hours, 'overtime_hours', { allowZero: true, maxScale: 2 })
  if (Number(regularHours) > 744) fail('regular_hours', 'must be at most 744')
  if (Number(overtimeHours) > 744) fail('overtime_hours', 'must be at most 744')
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    period_start: dateString(payload.period_start, 'period_start'),
    period_end: dateString(payload.period_end, 'period_end'),
    regular_hours: regularHours,
    overtime_hours: overtimeHours,
    source_reference: string(payload.source_reference, 'source_reference', { min: 3, max: 240, trim: true })
  }
}

function validatePayrollRosterUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['staff_id', 'period_start', 'period_end', 'disposition', 'reason'])
  const disposition = enumeration(payload.disposition, 'disposition', ['included', 'excluded'])
  const reason = string(payload.reason, 'reason', { min: disposition === 'excluded' ? 8 : 3, max: 500, trim: true })
  const periodStart = dateString(payload.period_start, 'period_start')
  const periodEnd = dateString(payload.period_end, 'period_end')
  if (periodEnd < periodStart) fail('period_end', 'must not be before period_start')
  return {
    staff_id: uuid(payload.staff_id, 'staff_id'),
    period_start: periodStart,
    period_end: periodEnd,
    disposition,
    reason
  }
}

function validatePayrollCalculate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period_start', 'period_end', 'pay_date', 'expense_account_code', 'payable_account_code', 'deductions_account_code'])
  return {
    period_start: dateString(payload.period_start, 'period_start'),
    period_end: dateString(payload.period_end, 'period_end'),
    pay_date: dateString(payload.pay_date, 'pay_date'),
    expense_account_code: string(payload.expense_account_code, 'expense_account_code', { min: 1, max: 40, trim: true }),
    payable_account_code: string(payload.payable_account_code, 'payable_account_code', { min: 1, max: 40, trim: true }),
    deductions_account_code: optionalString(payload.deductions_account_code, 'deductions_account_code', { max: 40, trim: true })
  }
}

function validatePayrollExport(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['payroll_run_id', 'export_kind', 'reason'])
  return {
    payroll_run_id: uuid(payload.payroll_run_id, 'payroll_run_id'),
    export_kind: enumeration(payload.export_kind, 'export_kind', ['payment', 'register']),
    reason: string(payload.reason, 'reason', { min: 8, max: 500, trim: true })
  }
}

function validateBudgetUpsert(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'budget_id', 'name', 'period_start', 'period_end', 'active', 'expected_version', 'lines'
  ])
  const lines = array(payload.lines, 'lines', { min: 1, max: 500 }).map((line, index) => {
    const path = `lines[${index}]`
    const row = object(line, path)
    keys(row, path, ['account_code', 'amount', 'description'])
    return {
      account_code: string(row.account_code, `${path}.account_code`, { min: 1, max: 40, trim: true }),
      amount: money(row.amount, `${path}.amount`, { allowZero: true, maxScale: 2 }),
      description: optionalString(row.description, `${path}.description`, { max: 240, trim: true })
    }
  })
  return {
    budget_id: optionalUuid(payload.budget_id, 'budget_id'),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    period_start: dateString(payload.period_start, 'period_start'),
    period_end: dateString(payload.period_end, 'period_end'),
    active: optionalBoolean(payload.active, 'active'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 1 }),
    lines
  }
}

function optionalTime(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null
  const text = string(value, field, { min: 5, max: 5, trim: true })
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(text)) fail(field, 'must be a 24-hour time')
  return text
}

function validateComboSave(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', [
    'combo_id', 'expected_version', 'name', 'description', 'base_price', 'category', 'active',
    'available_from', 'available_to', 'days_of_week', 'slots'
  ])
  const slots = payload.slots === undefined ? undefined : array(payload.slots, 'slots', { max: 20 }).map((value, index) => {
    const path = `slots[${index}]`
    const row = object(value, path)
    keys(row, path, ['slot_name', 'min_selections', 'max_selections', 'required', 'sort_order', 'items'])
    const items = array(row.items, `${path}.items`, { min: 1, max: 50 }).map((item, itemIndex) => {
      const itemPath = `${path}.items[${itemIndex}]`
      const line = object(item, itemPath)
      keys(line, itemPath, ['menu_item_id', 'price_delta', 'default_selected'])
      return {
        menu_item_id: uuid(line.menu_item_id, `${itemPath}.menu_item_id`),
        price_delta: optionalMoney(line.price_delta, `${itemPath}.price_delta`, { allowZero: true, maxScale: 2 }) ?? '0',
        default_selected: optionalBoolean(line.default_selected, `${itemPath}.default_selected`, false)
      }
    })
    return {
      slot_name: string(row.slot_name, `${path}.slot_name`, { min: 1, max: 80, trim: true }),
      min_selections: integer(row.min_selections, `${path}.min_selections`, { min: 0, max: 100 }),
      max_selections: integer(row.max_selections, `${path}.max_selections`, { min: 1, max: 100 }),
      required: optionalBoolean(row.required, `${path}.required`, true),
      sort_order: integer(row.sort_order, `${path}.sort_order`, { min: 0, max: 100 }),
      items
    }
  })
  const days = payload.days_of_week === undefined
    ? undefined
    : array(payload.days_of_week, 'days_of_week', { max: 7 }).map((day, index) => integer(day, `days_of_week[${index}]`, { min: 0, max: 6 }))
  if (days && new Set(days).size !== days.length) fail('days_of_week', 'must not contain duplicate days')
  return {
    combo_id: optionalUuid(payload.combo_id, 'combo_id'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 0 }),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    description: optionalString(payload.description, 'description', { max: 500, trim: true }),
    base_price: money(payload.base_price, 'base_price', { allowZero: true, maxScale: 2 }),
    category: optionalString(payload.category, 'category', { max: 80, trim: true }),
    active: optionalBoolean(payload.active, 'active', true),
    available_from: optionalTime(payload.available_from, 'available_from'),
    available_to: optionalTime(payload.available_to, 'available_to'),
    ...(days !== undefined ? { days_of_week: days } : {}),
    ...(slots !== undefined ? { slots } : {})
  }
}

function validateComboDelete(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['combo_id', 'expected_version'])
  return {
    combo_id: uuid(payload.combo_id, 'combo_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 0 })
  }
}

function validatePrepItemSave(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['prep_item_id', 'expected_version', 'name', 'produced_product_id', 'default_yield_quantity', 'yield_unit', 'active', 'ingredients'])
  const ingredients = array(payload.ingredients, 'ingredients', { min: 1, max: 100 }).map((value, index) => {
    const path = `ingredients[${index}]`
    const row = object(value, path)
    keys(row, path, ['product_id', 'quantity', 'unit', 'waste_percent'])
    return {
      product_id: uuid(row.product_id, `${path}.product_id`),
      quantity: quantity(row.quantity, `${path}.quantity`),
      unit: optionalString(row.unit, `${path}.unit`, { max: 20, trim: true }),
      waste_percent: optionalMoney(row.waste_percent, `${path}.waste_percent`, { allowZero: true, maxScale: 4 }) ?? '0'
    }
  })
  return {
    prep_item_id: optionalUuid(payload.prep_item_id, 'prep_item_id'),
    expected_version: optionalInteger(payload.expected_version, 'expected_version', { min: 0 }),
    name: string(payload.name, 'name', { min: 1, max: 120, trim: true }),
    produced_product_id: uuid(payload.produced_product_id, 'produced_product_id'),
    default_yield_quantity: quantity(payload.default_yield_quantity, 'default_yield_quantity'),
    yield_unit: string(payload.yield_unit, 'yield_unit', { min: 1, max: 20, trim: true }),
    active: optionalBoolean(payload.active, 'active', true),
    ingredients
  }
}

function validatePrepBatchCreate(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['prep_item_id', 'batch_code', 'planned_yield_quantity', 'actual_yield_quantity', 'unit', 'notes'])
  return {
    prep_item_id: uuid(payload.prep_item_id, 'prep_item_id'),
    batch_code: string(payload.batch_code, 'batch_code', { min: 1, max: 40, trim: true }),
    planned_yield_quantity: quantity(payload.planned_yield_quantity, 'planned_yield_quantity'),
    actual_yield_quantity: quantity(payload.actual_yield_quantity, 'actual_yield_quantity'),
    unit: string(payload.unit, 'unit', { min: 1, max: 20, trim: true }),
    notes: optionalString(payload.notes, 'notes', { max: 500, trim: true })
  }
}

function validatePrepBatchPost(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['batch_id', 'expected_version'])
  return {
    batch_id: uuid(payload.batch_id, 'batch_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 0 })
  }
}

function validateDrawerPeriodOpen(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['opening_float', 'notes'])
  return {
    opening_float: money(payload.opening_float, 'opening_float', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true })
  }
}

function validateDrawerPeriodMovement(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period_id', 'movement_type', 'amount', 'operator_staff_id', 'notes', 'approval_id'])
  return {
    period_id: uuid(payload.period_id, 'period_id'),
    movement_type: enumeration(payload.movement_type, 'movement_type', ['drop_to_safe', 'paid_out', 'float_topup', 'pouch_to_drawer', 'drawer_to_pouch']),
    amount: money(payload.amount, 'amount', { allowZero: false, maxScale: 2, maxIntegerDigits: 12 }),
    operator_staff_id: uuid(payload.operator_staff_id, 'operator_staff_id'),
    notes: optionalString(payload.notes, 'notes', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateDrawerPeriodCount(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period_id', 'count_type', 'counted_cash', 'operator_staff_id', 'notes', 'approval_id'])
  return {
    period_id: uuid(payload.period_id, 'period_id'),
    count_type: enumeration(payload.count_type, 'count_type', ['handover']),
    counted_cash: money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 }),
    operator_staff_id: uuid(payload.operator_staff_id, 'operator_staff_id'),
    notes: optionalString(payload.notes, 'notes', { max: 500, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateDrawerPeriodSubmit(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period_id', 'counted_cash', 'notes'])
  return {
    period_id: uuid(payload.period_id, 'period_id'),
    counted_cash: money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true })
  }
}

function validateDrawerPeriodReview(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['period_id', 'decision', 'notes', 'approval_id'])
  return {
    period_id: uuid(payload.period_id, 'period_id'),
    decision: enumeration(payload.decision, 'decision', ['approve', 'reject']),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id')
  }
}

function validateDrawerPeriodHandover(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['shift_id', 'expected_shift_version', 'counted_cash', 'notes', 'approval_id', 'attendance_id'])
  return {
    shift_id: uuid(payload.shift_id, 'shift_id'),
    expected_shift_version: integer(payload.expected_shift_version, 'expected_shift_version', { min: 1, max: 999999999 }),
    counted_cash: money(payload.counted_cash, 'counted_cash', { allowZero: true, maxScale: 2, maxIntegerDigits: 12 }),
    notes: optionalString(payload.notes, 'notes', { max: 2000, trim: true }),
    approval_id: optionalUuid(payload.approval_id, 'approval_id'),
    ...(payload.attendance_id !== undefined ? { attendance_id: optionalUuid(payload.attendance_id, 'attendance_id') } : {})
  }
}

function validateOwnerAddonSet(payload: Payload): Payload {
  const body = object(payload, 'payload')
  keys(body, 'payload', ['addon_key', 'enabled', 'expected_version'])
  return {
    addon_key: enumeration(body.addon_key, 'payload.addon_key', ['bar_stock_purchasing_pro', 'bar_accounting_workforce'] as const),
    enabled: boolean(body.enabled, 'payload.enabled'),
    expected_version: integer(body.expected_version, 'payload.expected_version', { min: 0, max: 999999999 })
  }
}

function validateDevicePreferencesUpdate(payload: Payload): Payload {
  const body = object(payload, 'payload')
  keys(body, 'payload', ['expected_version', 'preferences'])
  const preferences = object(body.preferences, 'payload.preferences')
  const booleans = [
    'auto_print_receipts', 'receipt_cut_enabled', 'cash_drawer_enabled', 'cash_drawer_manual',
    'cash_drawer_open_on_cash', 'escpos_enabled', 'barcode_scanner_enabled',
    'barcode_scanner_accept_enter', 'barcode_scanner_accept_tab', 'barcode_scanner_sound_enabled',
    'customer_display_enabled', 'display_customer_auto_open'
  ] as const
  const strings: Readonly<Record<string, number>> = {
    receipt_printer_name: 160, escpos_network_host: 253, escpos_printer_path: 512,
    barcode_scanner_prefix: 16, barcode_scanner_suffix: 16, display_welcome_message: 140,
    display_customer_display_id: 128, display_bar_display_id: 128, display_kitchen_display_id: 128,
    payment_terminal_provider: 100, payment_terminal_name: 100, payment_terminal_bridge_url: 512,
    scanner_last_verified_at: 40
  }
  const integers: Readonly<Record<string, readonly [number, number]>> = {
    cash_drawer_pulse_on_ms: [10, 2550], cash_drawer_pulse_off_ms: [10, 2550], escpos_network_port: [1, 65535],
    escpos_timeout_ms: [1500, 60000], barcode_scanner_min_length: [1, 128], barcode_scanner_max_length: [1, 128],
    barcode_scanner_inter_key_ms: [10, 1000], barcode_scanner_idle_complete_ms: [50, 2000],
    payment_terminal_timeout_ms: [1500, 60000]
  }
  const enums: Readonly<Record<string, readonly string[]>> = {
    receipt_paper_width: ['80mm', '58mm'], receipt_print_mode: ['windows', 'escpos'],
    cash_drawer_command: ['ESC/POS kick'], cash_drawer_open_timing: ['after_payment', 'before_receipt'],
    cash_drawer_pin: ['0', '1'], payment_terminal_mode: ['manual', 'local_bridge', 'provider_api'],
    escpos_connection_type: ['network', 'share', 'serial', 'path'], escpos_codepage: ['cp437', 'cp850', 'cp858']
  }
  keys(preferences, 'payload.preferences', [...booleans, ...Object.keys(strings), ...Object.keys(integers), ...Object.keys(enums)])
  const normalized: Payload = {}
  for (const field of booleans) if (preferences[field] !== undefined) normalized[field] = boolean(preferences[field], `payload.preferences.${field}`)
  for (const [field, max] of Object.entries(strings)) {
    if (preferences[field] === undefined) continue
    const value = string(preferences[field], `payload.preferences.${field}`, { min: 0, max, trim: true })
    if (/[\u0000-\u001f\u007f]/.test(value)) fail(`payload.preferences.${field}`, 'cannot contain control characters')
    if (field === 'escpos_printer_path' && value.includes('@')) fail(`payload.preferences.${field}`, 'cannot contain credentials')
    if (field === 'escpos_network_host' && value !== '' && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(value)) fail(`payload.preferences.${field}`, 'must be a host name or IP address without credentials')
    if (field === 'payment_terminal_bridge_url' && value !== '' && !/^https?:\/\/[^\s]+$/i.test(value)) fail(`payload.preferences.${field}`, 'must be an http(s) address')
    if (field === 'scanner_last_verified_at' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)) fail(`payload.preferences.${field}`, 'must be an ISO timestamp')
    normalized[field] = value
  }
  for (const [field, [min, max]] of Object.entries(integers)) if (preferences[field] !== undefined) normalized[field] = integer(preferences[field], `payload.preferences.${field}`, { min, max })
  for (const [field, allowed] of Object.entries(enums)) if (preferences[field] !== undefined) normalized[field] = enumeration(preferences[field], `payload.preferences.${field}`, allowed)
  if (!Object.keys(normalized).length) fail('payload.preferences', 'must include at least one device preference')
  if (typeof normalized.barcode_scanner_min_length === 'number' && typeof normalized.barcode_scanner_max_length === 'number'
    && normalized.barcode_scanner_min_length > normalized.barcode_scanner_max_length) fail('payload.preferences', 'scanner minimum length cannot exceed its maximum')
  return { expected_version: integer(body.expected_version, 'payload.expected_version', { min: 0, max: 999999999 }), preferences: normalized }
}

function validateQueryFilters(payload: Payload, allowed: readonly string[]): Payload {
  const filters = object(payload, 'filters')
  keys(filters, 'filters', allowed)
  return filters
}

function validateSalesMineQuery(payload: Payload): Payload {
  const filters = object(payload, 'filters')
  keys(filters, 'filters', ['from', 'to', 'limit', 'cursor'])
  const from = filters.from === undefined ? undefined : dateString(filters.from, 'from')
  const to = filters.to === undefined ? undefined : dateString(filters.to, 'to')
  const limit = optionalInteger(filters.limit, 'limit', { min: 1, max: 200 })
  const cursor = optionalString(filters.cursor, 'cursor', { max: 80 })
  if (cursor && !/^\d{4}-\d{2}-\d{2}\|[1-9]\d{0,18}$/.test(cursor)) fail('cursor', 'must be a valid local sales cursor')
  if (from && to && to < from) fail('to', 'must be on or after from')
  return { ...(from ? { from } : {}), ...(to ? { to } : {}), ...(limit ? { limit } : {}), ...(cursor ? { cursor } : {}) }
}

function validateSalesQuoteQuery(payload: Payload): Payload {
  const filters = object(payload, 'filters')
  keys(filters, 'filters', ['shift_id', 'items', 'promotion_id', 'tip_amount', 'discount_percent', 'discount_reason'])
  const discountPercent = optionalMoney(filters.discount_percent, 'discount_percent', { allowZero: true, maxScale: 4 }) ?? '0.0000'
  const discountReason = optionalString(filters.discount_reason, 'discount_reason', { max: 300, trim: true })
  if (Number(discountPercent) > 100) fail('discount_percent', 'must not exceed 100')
  if (Number(discountPercent) > 0 && !discountReason) fail('discount_reason', 'is required for a manual discount')
  if (Number(discountPercent) === 0 && discountReason) fail('discount_percent', 'a reason requires a positive discount')
  return {
    shift_id: uuid(filters.shift_id, 'shift_id'),
    items: validateSaleItems(filters.items, 'items'),
    promotion_id: optionalUuid(filters.promotion_id, 'promotion_id'),
    tip_amount: optionalMoney(filters.tip_amount, 'tip_amount', { maxScale: 2 }) ?? '0.00',
    discount_percent: discountPercent,
    discount_reason: discountReason
  }
}

function validateTabSettlementQuoteQuery(payload: Payload): Payload {
  object(payload, 'filters')
  keys(payload, 'filters', ['tab_id', 'expected_version', 'tip_amount'])
  return {
    tab_id: uuid(payload.tab_id, 'tab_id'),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 }),
    tip_amount: optionalMoney(payload.tip_amount, 'tip_amount', { maxScale: 2 }) ?? '0.00'
  }
}

function validateExportBundleGet(payload: Payload): Payload {
  const filters = object(payload, 'filters')
  keys(filters, 'filters', ['batch_id'])
  return { batch_id: uuid(filters.batch_id, 'batch_id') }
}

/** Validation for newly added local-only command payloads. The authoritative
 * input, scope and state checks remain in the scoped PostgreSQL command
 * functions; this boundary keeps every envelope an object and validates any
 * supplied identity/date fields. When allowedKeys is given (F36), unknown
 * top-level fields are rejected — the lists are derived from the SQL bodies
 * and the Modern/Legacy builders so legitimate payloads (and their exact
 * replay hashes) are unchanged: validation never rewrites the body. */
function validateLocalCommand(knownUuid: string[] = [], knownDate: string[] = [], allowedKeys?: string[]) {
  return (payload: Payload): Payload => {
    const body = object(payload, 'payload')
    if (allowedKeys && allowedKeys.length > 0) keys(body, 'payload', allowedKeys)
    for (const field of knownUuid) {
      if (body[field] !== undefined && body[field] !== null && body[field] !== '') uuid(body[field], `payload.${field}`)
    }
    for (const field of knownDate) {
      if (body[field] !== undefined && body[field] !== null && body[field] !== '') dateString(body[field], `payload.${field}`)
    }
    return body
  }
}

/** F18: a NEW journal-reversal body must not carry both date spellings with
 * different values. The SQL resolves entry_date before the reversal_date
 * alias (0226 COALESCE order), so a conflicting pair would silently date
 * the reversal by one field while the caller asked for the other. Refuse
 * here, before dispatch; the body is otherwise returned unchanged (never
 * rewritten), so legitimate single-date payloads keep their exact replay
 * hash. Equal dates are accepted. */
function validateJournalReverse(payload: Payload) {
  const body = validateLocalCommand(['entry_id', 'approval_id'], ['entry_date', 'reversal_date'], ['entry_id', 'reason', 'entry_date', 'reversal_date', 'approval_id'])(payload)
  const entryDate = typeof body.entry_date === 'string' ? body.entry_date.trim() : ''
  const reversalDate = typeof body.reversal_date === 'string' ? body.reversal_date.trim() : ''
  if (entryDate && reversalDate && entryDate !== reversalDate) {
    fail('payload.reversal_date', 'must not conflict with payload.entry_date; supply a single reversal date')
  }
  return body
}

/** Validation for newly added local-only query filters. Scope, capability and
 * completeness are enforced by query_dispatch; identity filters are checked
 * here when present. */
function validateLocalQuery(knownUuid: string[] = []) {
  return (payload: Payload): Payload => {
    const filters = object(payload, 'filters')
    for (const field of knownUuid) {
      if (filters[field] !== undefined && filters[field] !== null && filters[field] !== '') uuid(filters[field], `filters.${field}`)
    }
    return filters
  }
}

function validatePrepTicketStatus(payload: Payload) {
  object(payload, 'payload')
  keys(payload, 'payload', ['ticket_id', 'status', 'expected_version'])
  return {
    ticket_id: uuid(payload.ticket_id, 'ticket_id'),
    status: enumeration(payload.status, 'status', ['new', 'preparing', 'ready', 'served', 'cancelled']),
    expected_version: integer(payload.expected_version, 'expected_version', { min: 1 })
  }
}

const commandDefinitions = {
  'sale.commit': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_DISCOUNT, validate: validateSaleCommit, description: 'Atomically price, stock-deplete, tender, receipt and audit a COUNTER sale, with a discount approval when policy requires it. Saved tabs settle only via tab.settle with their own quote; a tab_id here is refused for new sales (kept accepted for replay of pre-quote committed operations).' },
  'sale.comp': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: CAPABILITIES.POS_DISCOUNT, validate: validateSaleComp, description: 'Allow an authenticated Till operator to comp one fully-priced sale line as a 100% discount; a different manager must approve it, and the exact zero-tax, zero-tender sale and stock evidence are recorded.' },
  'terminal.reconcile_no_charge': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: CAPABILITIES.POS_CASHUP, validate: validateTerminalReconcileNoCharge, description: 'Record an independently approved reconciliation that an unresolved card-terminal attempt took no charge, bound to its exact request id and tender fingerprint. No financial effect.' },
  'terminal.intent_record': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: null, validate: validateTerminalIntentRecord, description: 'Record provider-approved card tender evidence (exact request id, fingerprint, amount, currency, approval reference) in the local authority before sale submission. Idempotent per business request id; a request id reused for a different tender is refused. No financial effect.' },
  'sale.return': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_VOID, validate: validateSaleReturn, description: 'Atomically reverse sale lines and linked stock/tender/credit effects.' },
  'sale.void': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_VOID, validate: validateSaleVoid, description: 'Cancel remaining original sale items and unallocated tip with exact original-linked compensation.' },
  'sale.correct_after_close': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_VOID, validate: validateSaleCorrectAfterClose, description: 'Post a manager-approved current-date compensating return for a closed-day sale without rewriting the closed receipt.' },
  'tab.open': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateTabOpen, description: 'Open an owned tab.' },
  'tab.add': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateTabAdd, description: 'Add priced lines to an open tab and hold stock.' },
  'tab.settle': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_DISCOUNT, validate: validateTabSettle, description: 'Settle an open tab atomically into a sale, with a discount approval when policy requires it.' },
  'tab.transfer': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_MANAGE, validate: validateTabTransfer, description: 'Transfer tab ownership with an exact approval.' },
  'tab.split': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_MANAGE, validate: validateTabSplit, description: 'Move selected open tab lines into a new tab with an exact approval.' },
  'tab.merge': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: CAPABILITIES.POS_MANAGE, validate: validateTabMerge, description: 'Move all open lines from one tab into another with an exact approval.' },
  'shift.open': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateShiftOpen, description: 'Open a staff trading shift and drawer.' },
  'shift.close': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateShiftClose, description: 'Close a shift after checking open tabs and cash evidence.' },
  'drawer.movement': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateDrawerMovement, description: 'Record a drawer movement; paired handovers require outgoing-operator approval and receiving-operator confirmation.' },
  'cashup.submit': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: null, validate: validateCashupSubmit, description: 'Submit counted cash/card evidence for manager review.' },
  'cashup.proof.attach': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: null, validate: validateCashupProofAttach, description: 'Attach a small, hashed PDF or image to the exact submitted local cash-up.' },
  'cashup.handover': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: null, validate: validateCashupHandover, description: 'Atomically close your own shift and submit or correct its blind physical cash count. Self-service: the service enforces own-shift ownership; pos.cashup remains required for review and delegated handover.' },
  'cashup.delegated_handover': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.POS_CASHUP, validate: validateDelegatedCashupHandover, description: 'Assist another operator to submit their blind cash count using their own PIN-bound approval.' },
  'cashup.review': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateCashupReview, description: 'Approve or reject a submitted cash-up with a distinct reviewer.' },
  'cashup.reopen': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateCashupReopen, description: 'Reopen a reviewed cash-up as a new submission revision with an exact approval.' },
  'reports.close.approve': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateCloseReportApprove, description: 'Approve the exact current local close-report snapshot after independent PIN approval.' },
  'stock.receive': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockReceive, description: 'Receive stock into the outlet movement ledger.' },
  'stock.adjust': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockAdjust, description: 'Apply a negative stock adjustment with approval.' },
  'stock.stocktake': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockStocktake, description: 'Reconcile a locked counted quantity against the movement ledger.' },
  'stock.batch.record': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockBatchRecord, description: 'Atomically receive or version-check and count a complete stock batch.' },
  'stock.count.apply': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockCountApply, description: 'Apply one independently approved count variance against its unchanged source revision.' },
  'stock.waste': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockWaste, description: 'Record stock waste with approval.' },
  'stock.lot.waste': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockLotWaste, description: 'Record manager-approved waste from one selected stock lot.' },
  'stock.liquor_count': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockLiquorCount, description: 'Record a blind lot count with a different manager approving the exact variance disposition.' },
  'stock.unit_conversion.update': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockUnitConversionUpdate, description: 'Set owner-approved case, bottle and measured-pour conversions with independent manager approval.' },
  'stock.case.receive': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockCaseReceive, description: 'Receive a case using the saved conversion version into the stock lot ledger.' },
  'stock.lot.release': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateStockLotRelease, description: 'Release a quarantined return lot after an approved physical inspection.' },
  'stock.transfer': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockTransfer, description: 'Transfer stock between outlets on the same local authority.' },
  'supplier.upsert': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateSupplierUpsert, description: 'Create or update a locally owned supplier with optimistic versioning.' },
  'supplier_item.set': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateSupplierItemSet, description: 'Set an outlet-scoped preferred stock supplier with optimistic product, supplier and preference versions.' },
  'purchase_order.create': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validatePurchaseOrderCreate, description: 'Create a priced purchase order with manager approval.' },
  'purchase_order.cancel': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validatePurchaseOrderCancel, description: 'Cancel an unreceived purchase order with manager approval.' },
  'purchase_order.receive': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validatePurchaseOrderReceive, description: 'Receive purchase-order quantities into stock with lot and cost evidence.' },
  'customer.create': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateCustomerCreate, description: 'Create a locally owned customer account.' },
  'customer.profile.update': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateCustomerProfileUpdate, description: 'Update a locally owned customer profile with stale-write protection.' },
  'customer.credit.payment': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateCreditPayment, description: 'Record a customer credit payment against the local credit ledger.' },
  'voucher.issue': { version: 1, capability: CAPABILITIES.VOUCHERS_MANAGE, approval: CAPABILITIES.VOUCHERS_MANAGE, validate: validateVoucherIssue, description: 'Issue a locally owned voucher liability.' },
  'catalogue.upsert': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateCatalogueUpsert, description: 'Create or version-update a catalogue product with stale-write protection.' },
  'catalogue.bar_product.save': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateBarProductSave, description: 'Atomically save a Bar product, its shared stock identity, pack recipes and one-time opening stock.' },
  'catalogue.price.batch': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: CAPABILITIES.POS_DISCOUNT, validate: validateCataloguePriceBatch, description: 'Apply an independently approved, versioned catalogue price batch.' },
  'catalogue.price.reverse': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: CAPABILITIES.POS_DISCOUNT, validate: validateCataloguePriceReversal, description: 'Create an independently approved prospective reversal of a committed price batch.' },
  'catalogue.stock_item.save': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validateStockItemSave, description: 'Create counted stock or edit stock metadata without changing sellability, tax or on-hand quantities.' },
  'catalogue.availability.set': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateCatalogueAvailability, description: 'Mark a catalogue product available or sold out in the current outlet.' },
  'expense.create': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateExpenseCreate, description: 'Record an outlet expense and post its balanced journal entry.' },
  'briefing.publish': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateBriefingPublish, description: 'Publish an owner-consented, server-verified daily sales summary to the local Cloud Sync outbox.' },
  'accounting.expense.recurring': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null,
    validate: validateRecurringExpense, description: 'Manage local recurring expense versions and review drafts, with explicit linked posting.' },
  'expense.void': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateExpenseVoid, description: 'Reverse a posted expense with an approved compensating journal entry.' },
  'accounting.account.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateAccountingAccountUpsert, description: 'Create or update a chart account while preserving posted-usage type integrity.' },
  'control.checklist.start': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateChecklistStart, description: 'Start an outlet checklist from a server-seeded control template.' },
  'control.checklist.item.set': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateChecklistItemSet, description: 'Complete or reopen a checklist item with optimistic versioning.' },
  'control.incident.log': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateIncidentLog, description: 'Log an operational incident with severity and immediate action.' },
  'control.incident.resolve': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateIncidentResolve, description: 'Resolve an operational incident with versioned resolution evidence.' },
  'workforce.shift.schedule': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: null, validate: validateWorkforceShiftSchedule, description: 'Create or version-edit an outlet roster shift for active staff.' },
  'workforce.shift.cancel': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: null, validate: validateWorkforceShiftCancel, description: 'Cancel a scheduled roster shift with versioned audit evidence.' },
  'workforce.clock.in': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.STAFF_MANAGE, validate: validateWorkforceClockIn, description: 'Record one open attendance period for an active staff member only after that staff member’s own PIN is approved for this operation.' },
  'workforce.clock.out': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.STAFF_MANAGE, validate: validateWorkforceClockOut, description: 'Close an open attendance period only after that staff member’s own PIN is approved for this operation; refuse to strand an open Till shift.' },
  'workforce.attendance.self.clock.in': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: CAPABILITIES.POS_VIEW, validate: validateWorkforceAttendanceSelfClockIn, description: 'Open only the signed-in staff member’s attendance after their own PIN is approved for this exact operation.' },
  'workforce.attendance.self.clock.out': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: CAPABILITIES.POS_VIEW, validate: validateWorkforceClockOut, description: 'Close only the signed-in staff member’s attendance after their own PIN is approved; refuse while their Till shift remains open.' },
  'workforce.attendance.repair_clock_out': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.STAFF_MANAGE, validate: validateWorkforceAttendanceRepairClockOut, description: 'Manager-reviewed correction for attendance stranded by a legacy unlinked handover; requires committed handover evidence and a confirmed clock-out time.' },
  'staff.create': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: null, validate: validateStaffCreate, description: 'Create a local staff identity with a service-hashed PIN.' },
  'staff.status': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.STAFF_MANAGE, validate: validateStaffStatus, description: 'Suspend or reactivate a staff identity and revoke sessions.' },
  'staff.update': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, approval: CAPABILITIES.STAFF_MANAGE, validate: validateStaffUpdate, description: 'Edit a non-owner local staff profile with independent approval and an optional service-hashed PIN reset.' },
  'staff.pin.change_own': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: null, validate: validateStaffChangeOwnPin, description: 'Change the signed-in local staff member’s own PIN after verifying the current PIN.' },
  'settings.update': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateSettingsUpdate, description: 'Update an allowlisted versioned local setting.' },
  'settings.trading_calendar.set': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateTradingCalendar, description: 'Schedule an owner-authorized outlet trading calendar revision.' },
  'outlet.cash_model.update': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateOutletCashModelUpdate, description: 'Change the selected local outlet cash model with version and drawer-safety checks.' },
  'business.profile.update': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateBusinessProfileUpdate, description: 'Update the versioned local business identity and contact profile with a reason.' },
  'accounting.manual.submit': {version:1,capability:CAPABILITIES.ACCOUNTING_MANAGE,approval:null,validate:validateManualJournalSubmit,description:'Submit immutable evidence for independent journal approval.'},
  'accounting.manual.approve': {version:1,capability:CAPABILITIES.ACCOUNTING_APPROVE,approval:null,validate:validateManualJournalAction,description:'Independently approve an immutable journal.'},
  'accounting.manual.post': {version:1,capability:CAPABILITIES.ACCOUNTING_MANAGE,approval:null,validate:validateManualJournalAction,description:'Atomically post an independently approved journal.'},
  'accounting.journal.post': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateJournalPost, description: 'Post an immutable balanced local journal with source provenance.' },
  'accounting.period_close.prepare': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePeriodClosePrepare, description: 'Prepare an outlet-scoped period close checklist with a stable operation.' },
  'accounting.period_close.close': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePeriodCloseClose, description: 'Revalidate and close a ready outlet period with a checker PIN proof bound to the checklist.' },
  'accounting.period_close.reopen': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePeriodCloseReopen, description: 'Reopen a closed outlet period with an audited reason and independent checker proof.' },
  'catalogue.modifier_group.upsert': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateModifierGroupUpsert, description: 'Create or version a modifier group with selection limits.' },
  'catalogue.modifier_option.upsert': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateModifierOptionUpsert, description: 'Create or version an option within a modifier group.' },
  'catalogue.product_modifier.set': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateProductModifierSet, description: 'Replace the ordered modifier groups linked to a product.' },
  'catalogue.recipe.set': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateRecipeSet, description: 'Replace a product recipe and its ingredient cost lines.' },
  'promotion.upsert': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validatePromotionUpsert, description: 'Create or version a local code promotion.' },
  'loyalty.program.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLoyaltyProgramUpsert, description: 'Create or version an outlet loyalty programme.' },
  'loyalty.account.enrol': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateLoyaltyAccountEnrol, description: 'Enrol an active customer in the local loyalty programme.' },
  'loyalty.points.earn': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateLoyaltyPointsEarn, description: 'Earn loyalty points for a completed sale exactly once.' },
  'loyalty.points.redeem': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, approval: null, validate: validateLoyaltyPointsRedeem, description: 'Redeem whole loyalty points against a customer balance.' },
  'loyalty.points.adjust': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLoyaltyPointsAdjust, description: 'Adjust loyalty points with a reason and manager approval.' },
  'workforce.tip.allocate': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: null, validate: validateTipAllocate, description: 'Allocate sale tip amounts to an active staff member.' },
  'workforce.tip.payout': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateTipPayout, description: 'Pay out a staff tip balance from an open shift with approval.' },
  'workforce.tip.payout.reverse': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateTipPayoutReverse, description: 'Reverse a paid tip payout with approval and cash evidence.' },
  'support.report.create': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateSupportReportCreate, description: 'Record a redacted local support report.' },
  'export.bundle.create': { version: 1, capability: CAPABILITIES.EXPORT_MANAGE, approval: null, validate: validateExportBundleCreate, description: 'Record an unsigned local outbox export bundle checkpoint.' },
  'accounting.ap.invoice.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateApInvoiceUpsert, description: 'Create or version a draft supplier invoice with exact line totals.' },
  'accounting.ap.invoice.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateApInvoiceApprove, description: 'Approve a draft supplier invoice into a balanced payable journal.' },
  'accounting.ap.payment.post': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateApPaymentPost, description: 'Post an approved supplier payment with balanced journal evidence.' },
  'accounting.ap.payment.reverse': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateApPaymentReverse, description: 'Reverse a posted supplier payment with approval.' },
  'accounting.bank_account.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateBankAccountUpsert, description: 'Create or version a bank account linked to an asset ledger.' },
  'accounting.bank_statement.import': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateBankStatementImport, description: 'Import idempotent bank statement lines for an active account.' },
  'accounting.bank.reconcile': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateBankReconcile, description: 'Reconcile one statement line to exactly one journal or payable payment.' },
  'accounting.tax_code.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateTaxCodeUpsert, description: 'Create or version a local tax code.' },
  'accounting.tax_return.prepare': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateTaxReturnPrepare, description: 'Prepare a hashed local tax return draft for a month.' },
  'accounting.tax_return.record_filing': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateTaxReturnRecordFiling, description: 'Record the external filing reference evidence on a prepared local tax return draft (local record only; never claims authority acceptance).' },
  'accounting.payroll_run.create': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollRunCreate, description: 'Create a draft payroll run with opaque employee references.' },
  'accounting.payroll_run.prepare': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollRunPrepare, description: 'Snapshot and prepare a non-empty draft payroll run.' },
  'accounting.payroll_run.finalise': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollRunFinalise, description: 'Finalise a prepared payroll run into balanced journals with approval.' },
  'accounting.payroll.terms.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollTermsUpsert, description: 'Save versioned effective-dated employee pay terms.' },
  'accounting.payroll.terms.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollVersionApproval, description: 'Independently approve an employee pay-terms version.' },
  'accounting.payroll.config.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollConfigUpsert, description: 'Save versioned, sourced payroll calculation rules without bundled statutory rates.' },
  'accounting.payroll.config.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollVersionApproval, description: 'Independently approve a sourced payroll rules version.' },
  'accounting.payroll.time.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollTimeUpsert, description: 'Save approved-period regular and overtime inputs for an employee.' },
  'accounting.payroll.time.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollVersionApproval, description: 'Independently approve employee time inputs.' },
  'accounting.payroll.roster.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollRosterUpsert, description: 'Record an included or reasoned excluded employee for an exact outlet payroll period.' },
  'accounting.payroll.roster.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollVersionApproval, description: 'Independently approve an exact employee inclusion or exclusion disposition.' },
  'accounting.payroll.run.calculate': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validatePayrollCalculate, description: 'Calculate and snapshot a payroll run from approved terms, rules, and time.' },
  'accounting.payroll.run.supersede': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validatePayrollSupersede, description: 'Independently supersede an unposted payroll snapshot for correction.' },
  'accounting.payroll.export': { version: 1, capability: CAPABILITIES.EXPORT_MANAGE, approval: null, validate: validatePayrollExport, description: 'Create an audited local payment or payroll register export.' },
  'accounting.budget.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateBudgetUpsert, description: 'Create or version an outlet budget with non-negative account lines.' },
  'drawer.period.open': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateDrawerPeriodOpen, description: 'Open one shared drawer period for this outlet with the counted starting change.' },
  'drawer.period.movement': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_VIEW, validate: validateDrawerPeriodMovement, description: 'Record an operator-proven movement of cash in or out of the open shared drawer.' },
  'drawer.period.count': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_VIEW, validate: validateDrawerPeriodCount, description: 'Record an operator-proven handover count of the open shared drawer without changing money.' },
  'drawer.period.submit': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: null, validate: validateDrawerPeriodSubmit, description: 'Submit the blind closing count of the shared drawer for manager review.' },
  'drawer.period.review': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_CASHUP, validate: validateDrawerPeriodReview, description: 'Approve and close or return a submitted shared drawer count with a manager PIN.' },
  'drawer.period.handover': { version: 1, capability: CAPABILITIES.POS_CASHUP, approval: CAPABILITIES.POS_VIEW, validate: validateDrawerPeriodHandover, description: 'Atomically close a staff Till shift and record that operator’s blind count of the open shared drawer.' },
  'catalogue.combo.save': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateComboSave, description: 'Create or version a combo with ordered choice slots and available menu items.' },
  'catalogue.combo.delete': { version: 1, capability: CAPABILITIES.MENU_MANAGE, approval: null, validate: validateComboDelete, description: 'Delete a version-checked combo and its choice slots.' },
  'catalogue.prep_item.save': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validatePrepItemSave, description: 'Create or version a prep item with its produced stock item and ingredient specification.' },
  'stock.prep_batch.create': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validatePrepBatchCreate, description: 'Create a draft preparation batch for a prep item with planned and actual yield.' },
  'stock.prep_batch.post': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: null, validate: validatePrepBatchPost, description: 'Atomically consume batch ingredients and increase produced stock when the whole batch can post.' },
  // Additional authoritative local Bar workflows (Areas 2, 4 and 6). Each is
  // committed by a scoped atomic PostgreSQL command with the original stable
  // operation key; SQL remains the authoritative validator.
  'accounting.journal.reverse': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateJournalReverse, description: 'Post a sign-negated reversal of a manual journal entry with independent approval. Source-generated journals are corrected through their owning workflow.' },
  'accounting.pos_mapping.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['outlet_id', 'mapping_id'], [], ['outlet_id', 'mapping_id', 'mapping_type', 'source_key', 'account_code', 'active', 'expected_version']), description: 'Create or version a scoped POS-to-GL account mapping.' },
  'accounting.pos_order.post': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLocalCommand(['sale_id', 'approval_id'], [], ['sale_id', 'approval_id']), description: 'Post one deterministic, retry-safe journal for a committed local POS sale or the frozen stock cost of one approved complimentary item.' },
  'accounting.gl_duplicate.resolve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLocalCommand(['sale_id', 'compensating_journal_entry_id', 'approval_id'], [], ['sale_id', 'compensating_journal_entry_id', 'approval_id']), description: 'Resolve a pre-unification duplicate sale GL posting with an independently approved compensating manual journal that exactly offsets one duplicate.' },
  'accounting.ap.credit_note.upsert': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['credit_note_id', 'ap_invoice_id', 'invoice_id', 'note_id'], ['note_date'], ['invoice_id', 'note_id', 'credit_note_id', 'ap_invoice_id', 'note_number', 'note_date', 'reason', 'source_document_ref', 'source_document_hash', 'subtotal', 'tax_total', 'total', 'lines', 'expected_version']), description: 'Create or version a draft supplier credit note with exact line evidence.' },
  'accounting.ap.credit_note.submit': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['credit_note_id', 'note_id'], [], ['note_id', 'credit_note_id', 'expected_version']), description: 'Submit a supplier credit note for independent approval.' },
  'accounting.ap.credit_note.approve': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLocalCommand(['credit_note_id', 'note_id', 'approval_id'], [], ['note_id', 'credit_note_id', 'expected_version', 'approval_id']), description: 'Approve a supplier credit note and post its compensating journal.' },
  'accounting.bank.reconciliation.create': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['bank_account_id', 'statement_import_id'], ['reconciliation_date', 'period_start', 'period_end'], ['bank_account_id', 'statement_import_id', 'statement_hash', 'file_name', 'opening_balance', 'closing_balance', 'period_start', 'period_end', 'statement_balance', 'reconciliation_date', 'note']), description: 'Open a bank reconciliation packet from an imported statement.' },
  'accounting.bank.reconciliation.complete': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLocalCommand(['packet_id', 'approval_id'], [], ['packet_id', 'expected_version', 'note', 'approval_id']), description: 'Complete a balanced bank reconciliation packet with independent approval.' },
  'accounting.bank.transaction.except': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['statement_line_id'], [], ['statement_line_id', 'reason']), description: 'Flag a bank statement line as an exception with a reason.' },
  'accounting.bank.allocation.propose': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: null, validate: validateLocalCommand(['statement_line_id', 'journal_entry_id'], [], ['statement_line_id', 'journal_entry_id', 'allocations', 'reason', 'evidence']), description: 'Propose an exact-amount bank allocation for review.' },
  'accounting.bank.allocation.review': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, approval: CAPABILITIES.ACCOUNTING_APPROVE, validate: validateLocalCommand(['proposal_id', 'approval_id'], [], ['proposal_id', 'decision', 'expected_version', 'reason', 'approval_id']), description: 'Accept or reject a proposed bank allocation with independent approval.' },
  'outlet.upsert': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateLocalCommand(['outlet_id'], [], ['outlet_id', 'name', 'code', 'type', 'cash_model', 'active', 'expected_version']), description: 'Create or version an outlet on the local Bar authority with entitlement checks.' },
  'table.save': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['table_id'], [], ['table_id', 'table_number', 'name', 'seats', 'area', 'active', 'expected_version']), description: 'Create, edit or archive a dining table with version and occupancy checks.' },
  'reservation.create': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['table_ids'], ['reservation_date'], ['customer_name', 'customer_phone', 'party_size', 'reservation_date', 'reservation_time', 'duration_minutes', 'source', 'notes', 'table_ids']), description: 'Create a scoped reservation with server-side capacity checking.' },
  'reservation.update': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['reservation_id'], ['reservation_date'], ['reservation_id', 'customer_name', 'customer_phone', 'party_size', 'reservation_date', 'reservation_time', 'duration_minutes', 'notes', 'expected_version', 'table_ids']), description: 'Update a reservation with version checking.' },
  'reservation.action': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['reservation_id'], [], ['reservation_id', 'action', 'table_ids', 'reason']), description: 'Confirm, seat, complete, cancel or mark a reservation no-show with table binding.' },
  'waitlist.create': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand([], ['requested_reservation_date'], ['customer_name', 'customer_phone', 'party_size', 'quoted_wait_minutes', 'notes', 'waitlist_type', 'requested_reservation_date', 'requested_reservation_time', 'requested_duration_minutes']), description: 'Add a guest to the scoped waitlist.' },
  'waitlist.update': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['waitlist_id'], ['requested_reservation_date'], ['waitlist_id', 'customer_name', 'customer_phone', 'party_size', 'quoted_wait_minutes', 'notes', 'expected_version', 'requested_reservation_date', 'requested_reservation_time', 'requested_duration_minutes', 'waitlist_type']), description: 'Update a waitlist entry with version checking.' },
  'waitlist.seat': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['waitlist_id'], [], ['waitlist_id', 'table_ids']), description: 'Seat a waitlist guest at one or more tables.' },
  'waitlist.remove': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['waitlist_id'], [], ['waitlist_id', 'reason']), description: 'Logically remove a waitlist entry with a retained reason.' },
  'ticket.status': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validatePrepTicketStatus, description: 'Advance a scoped prep ticket through legal version-checked states with a caller-supplied stable operation key.' },
  'station.save': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['station_id'], [], ['station_id', 'name', 'type', 'enabled', 'expected_version']), description: 'Create or version a kitchen/bar station.' },
  'station.delete': { version: 1, capability: CAPABILITIES.POS_MANAGE, approval: null, validate: validateLocalCommand(['station_id'], [], ['station_id', 'expected_version']), description: 'Remove a station when it has no active tickets.' },
  'owner.addon.set': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateOwnerAddonSet, description: 'Set a business-scoped owner add-on preference without changing the signed grant.' },
  'device.preferences.update': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, approval: null, validate: validateDevicePreferencesUpdate, description: 'Update safe hardware preferences for this authenticated local Bar device.' },
  'customer_display.write': { version: 1, capability: CAPABILITIES.POS_VIEW, approval: null, validate: validateLocalCommand(['sale_id'], [], ['source', 'table_name', 'staff_name', 'items', 'sale_id', 'cash_received', 'change_due', 'message']), description: 'Write a device-scoped customer-display snapshot from committed local sale evidence only.' },
  'lot.register': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateLocalCommand(['product_id', 'approval_id'], ['expires_on'], ['product_id', 'lot_code', 'expires_on', 'unit_cost', 'quantity', 'reason', 'approval_id', 'sale_eligible']), description: 'Register traceability-only lot metadata for a stock product without changing on-hand quantity.' },
  'lot.expiry.correct': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, approval: CAPABILITIES.INVENTORY_APPROVE, validate: validateLocalCommand(['lot_id', 'approval_id'], ['expires_on'], ['lot_id', 'expected_version', 'expires_on', 'reason', 'approval_id']), description: 'Correct a stock lot expiry date with version checking, reason and full audit history.' }
} satisfies Readonly<Record<string, CommandDefinition>>

export const COMMANDS = Object.freeze(commandDefinitions)

export type CommandName = keyof typeof COMMANDS
export type CommandPayload<C extends CommandName> = ReturnType<(typeof COMMANDS)[C]['validate']>

const queryDefinitions = {
  'drawer.open_shifts': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => validateQueryFilters(payload,['outlet_id','limit','cursor']) },
  'workforce.tip_payouts': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => validateQueryFilters(payload,['outlet_id','limit','cursor']) },
  'accounting.records': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload: Payload) => {
    const filters=object(payload,'filters')
    keys(filters,'filters',['kind','outlet_id','limit','cursor','record_id'])
    return {...filters,kind:enumeration(filters.kind,'kind',['ap_invoices','ap_payments','ap_credit_notes','bank_accounts','bank_statement_lines','bank_reconciliations','bank_statement_imports','bank_reconciliation_packets','bank_exceptions','bank_allocation_proposals','tax_codes','tax_return_periods','payroll_runs','budgets','journal_entries','suppliers']),record_id:optionalUuid(filters.record_id,'record_id')}
  } },
  'accounting.payroll.workspace': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload: Payload) => validateQueryFilters(payload, ['outlet_id', 'limit']) },
  'accounting.payroll.detail': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'record_id', 'limit'])
    return { ...filters, record_id: uuid(filters.record_id, 'record_id') }
  } },
  'accounting.payroll.roster': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'period_start', 'period_end', 'limit', 'cursor'])
    const periodStart = dateString(filters.period_start, 'period_start')
    const periodEnd = dateString(filters.period_end, 'period_end')
    if (periodEnd < periodStart) fail('period_end', 'must not be before period_start')
    return { ...filters, period_start: periodStart, period_end: periodEnd }
  } },
  'accounting.payroll.roster.snapshot': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'record_id', 'limit'])
    return { ...filters, record_id: uuid(filters.record_id, 'record_id') }
  } },
  'bootstrap': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) },
  'briefing.snapshot': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['business_date'])
    return { business_date: dateString(filters.business_date, 'business_date') }
  } },
  'menu.list': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_inactive', 'limit', 'cursor']) },
  'menu.availability': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_inactive', 'available_only', 'limit', 'cursor']) },
  'menu.promotions': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) },
  'menu.modifiers': { version: 1, capability: CAPABILITIES.MENU_MANAGE, validate: (payload) => validateQueryFilters(payload, []) },
  'expenses.list': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'status', 'category', 'limit', 'cursor']) },
  'accounting.expense.recurring': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE,
    validate: (payload) => validateQueryFilters(payload, ['kind','template_id','supplier_id','category','limit','cursor']) },
  'expense.get': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'expense_id']) },
  'accounting.accounts.list': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload) => validateQueryFilters(payload, ['type', 'include_inactive', 'search', 'limit', 'cursor']) },
  'accounting.manual_journal': {version:1,capability:CAPABILITIES.ACCOUNTING_READ,validate:(payload:Payload)=>{object(payload,'filters');keys(payload,'filters',['draft_id','operation_id']);if(Boolean(payload.draft_id)===Boolean(payload.operation_id))throw new Error('Choose one journal draft or submission operation.');return payload.draft_id?{draft_id:uuid(payload.draft_id,'draft_id')}:{operation_id:uuid(payload.operation_id,'operation_id')}}},
  'accounting.manual_journal_drafts': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'status', 'search', 'from', 'to', 'entry_date_from', 'entry_date_to', 'limit', 'cursor'])
    const from = optionalDate(filters.from, 'from')
    const to = optionalDate(filters.to, 'to')
    if (from !== null && to !== null && to < from) fail('to', 'must be on or after from')
    return {
      ...filters,
      outlet_id: optionalUuid(filters.outlet_id, 'outlet_id'),
      status: filters.status === undefined || filters.status === null || filters.status === ''
        ? null
        : enumeration(filters.status, 'status', ['submitted', 'approved', 'posted']),
      search: optionalString(filters.search, 'search', { max: 200, trim: true }),
      from,
      to,
      entry_date_from: optionalDate(filters.entry_date_from, 'entry_date_from'),
      entry_date_to: optionalDate(filters.entry_date_to, 'entry_date_to')
    }
  } },
  'accounting.journal_entries': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['from', 'to', 'account_code', 'limit', 'cursor', 'product_profit_evidence'])
    return {
      ...filters,
      from: optionalDate(filters.from, 'from'),
      to: optionalDate(filters.to, 'to'),
      account_code: optionalString(filters.account_code, 'account_code', { max: 64, trim: true }),
      ...(filters.product_profit_evidence === undefined ? {} : {
        product_profit_evidence: optionalBoolean(filters.product_profit_evidence, 'product_profit_evidence')
      })
    }
  } },
  'accounting.period_close.checklist': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload: Payload) => {
    object(payload, 'filters')
    keys(payload, 'filters', ['period'])
    return { period: monthString(payload.period, 'period') }
  } },
  'tabs.list': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'status', 'limit', 'cursor']) },
  'tab.get': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['tab_id']) },
  'tab.provenance': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['tab_id']) },
  'sales.list': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor']) },
  'sales.suggestions': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) },
  'catalogue.price_preview': { version: 1, capability: CAPABILITIES.MENU_MANAGE, validate: validateCataloguePricePreview },
  'catalogue.price_reversal_preview': { version: 1, capability: CAPABILITIES.MENU_MANAGE, validate: validateCataloguePriceReversalPreview },
  'reports.sales_controls': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to']) },
  'sales.mine': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: validateSalesMineQuery },
  'sales.quote': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: validateSalesQuoteQuery },
  'tabs.settlement_quote': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: validateTabSettlementQuoteQuery },
  'reports.sales_summary': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'shift_id']) },
  'reports.post_close_corrections': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'original_sale_id', 'limit', 'cursor']) },
  'reports.stock': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'threshold']) },
  'reports.slow_movers': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'days']) },
  'reports.cashup': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'shift_id']) },
  'reports.ledger_reconciliation': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload: Payload) => { const filters = validateQueryFilters(payload, ['outlet_id', 'through_sequence', 'limit']); return { ...filters, through_sequence: filters.through_sequence === undefined ? undefined : integer(filters.through_sequence, 'through_sequence', { min: 0 }) } } },
  'control.templates.list': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: (payload) => validateQueryFilters(payload, []) },
  'control.checklists.list': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'status', 'template_key', 'limit', 'cursor']) },
  'control.checklist.get': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: (payload) => { const filters = validateQueryFilters(payload, ['outlet_id', 'checklist_id']); return { ...filters, checklist_id: uuid(filters.checklist_id, 'checklist_id') } } },
  'control.incidents.list': { version: 1, capability: CAPABILITIES.POS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'status', 'severity', 'limit', 'cursor']) },
  'workforce.roster': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'staff_id', 'status', 'limit', 'cursor']) },
  'workforce.performance': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor']) },
  'workforce.attendance.list': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'staff_id', 'status', 'limit', 'cursor']) },
  'workforce.attendance.stranded': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'workforce.attendance.current': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'staff_id']) },
  'workforce.attendance.self': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) },
  'sale.get': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['sale_id', 'receipt_number']) },
  'shift.current': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'cashup.summary': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => validateQueryFilters(payload, ['shift_id', 'outlet_id']) },
  'cashup.proof_attachments': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['cashup_id', 'limit', 'cursor'])
    return { cashup_id: uuid(filters.cashup_id, 'cashup_id'), ...(filters.limit === undefined ? {} : { limit: filters.limit }), ...(filters.cursor === undefined ? {} : { cursor: filters.cursor }) }
  } },
  'cashup.proof_content': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['cashup_id', 'attachment_id'])
    return { cashup_id: uuid(filters.cashup_id, 'cashup_id'), attachment_id: uuid(filters.attachment_id, 'attachment_id') }
  } },
  'cashup.pending': { version: 1, capability: CAPABILITIES.POS_CASHUP, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'cashup.mine': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'shift_id']) },
  'cashup.delegated_candidates': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'cashup.returned_mine': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.list': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'low_only', 'limit', 'cursor']) },
  'stock.history': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'product_id', 'counts_only', 'limit', 'cursor']) },
  'stock.aging': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.lot_expiry': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.lot_balances': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.blind_count_sheet': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.counts': { version: 1, capability: CAPABILITIES.INVENTORY_APPROVE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'stock.daily_count_shortlist': { version: 1, capability: CAPABILITIES.INVENTORY_APPROVE, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'stock.daily_count_sheet': { version: 1, capability: CAPABILITIES.INVENTORY_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'stock.replenishment': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'horizon_days', 'limit', 'cursor']) },
  'settings.trading_calendar': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => validateTradingCalendarQuery(payload, false) },
  'stock.trading_calendar_day': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateTradingCalendarQuery(payload, true) },
  'suppliers.list': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['search', 'include_inactive', 'limit', 'cursor']) },
  'supplier_items.list': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'purchase_orders.list': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'supplier_id', 'status', 'from', 'to', 'limit', 'cursor']) },
  'purchase_order.get': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['purchase_order_id']) },
  'customers.list': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['search', 'limit', 'cursor'])
    return { ...filters, cursor: optionalUuid(filters.cursor, 'cursor') }
  } },
  'vouchers.list': { version: 1, capability: CAPABILITIES.VOUCHERS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['status', 'limit', 'cursor']) },
  'staff.list': { version: 1, capability: CAPABILITIES.STAFF_MANAGE, validate: (payload) => validateQueryFilters(payload, ['include_suspended']) },
  'audit.search': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['from', 'to', 'action', 'operation_id', 'search', 'actor_staff_id', 'limit', 'cursor']) },
  'outbox.status': { version: 1, capability: CAPABILITIES.EXPORT_MANAGE, validate: (payload) => validateQueryFilters(payload, []) },
  'outbox.bundle.get': { version: 1, capability: CAPABILITIES.EXPORT_MANAGE, validate: validateExportBundleGet },
  'loyalty.programs.list': { version: 1, capability: CAPABILITIES.ACCOUNTING_MANAGE, validate: (payload) => validateQueryFilters(payload, []) },
  'loyalty.account.get': { version: 1, capability: CAPABILITIES.CUSTOMERS_MANAGE, validate: (payload) => { const filters = validateQueryFilters(payload, ['customer_id']); return { customer_id: uuid(filters.customer_id, 'customer_id') } } },
  'accounting.trial_balance': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload: Payload) => {
    const filters = validateQueryFilters(payload, ['from', 'to'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'support.reports.list': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor']) },
  'menu.combos': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_inactive', 'limit', 'cursor']) },
  'menu.prep_items': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_inactive', 'limit', 'cursor']) },
  'menu.prep_batches': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'status', 'limit', 'cursor'])
    return { ...filters, status: optionalString(filters.status, 'status', { max: 20, trim: true }) }
  } },
  'reports.recipe_variance': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'reports.liquor_count_variance': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'stock.unit_conversions': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'limit', 'cursor'])
    return { ...filters, outlet_id: optionalUuid(filters.outlet_id, 'outlet_id') }
  } },
  'reports.prep_yield_variance': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'reports.preparation_loss': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'reports.preparation_loss_by_ingredient': { version: 1, capability: CAPABILITIES.INVENTORY_VIEW, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'limit', 'cursor'])
    return { ...filters, from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'outlets.overview': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => {
    const filters = validateQueryFilters(payload, ['from', 'to'])
    return { from: optionalDate(filters.from, 'from'), to: optionalDate(filters.to, 'to') }
  } },
  'drawer.period': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  // Additional authoritative local Bar reads (Areas 4 and 6). Each is served
  // by a scoped query_dispatch branch with complete scope/watermark metadata.
  'accounting.pos_mappings': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'mapping_type', 'limit', 'cursor']) },
  'accounting.ap_supplier_statement': { version: 1, capability: CAPABILITIES.ACCOUNTING_READ, validate: validateLocalQuery(['supplier_id']) },
  'outlets.admin_list': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['include_inactive', 'limit', 'cursor']) },
  'pos.tables': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_inactive', 'limit', 'cursor']) },
  'pos.reservations': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'status', 'limit', 'cursor']) },
  'pos.waitlist': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_seated', 'limit', 'cursor']) },
  'pos.tickets': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'station', 'status', 'from', 'to', 'limit', 'cursor']) },
  'pos.stations': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'include_disabled', 'limit', 'cursor']) },
  'reports.kitchen_timing': { version: 1, capability: CAPABILITIES.POS_REPORTS, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'from', 'to', 'station', 'limit', 'cursor']) },
  'pos.customer_display': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id', 'device_id']) },
  'owner.addon_preferences': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) },
  'device.preferences': { version: 1, capability: CAPABILITIES.SETTINGS_MANAGE, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'device.receipt_profile': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'device.till_profile': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, ['outlet_id']) },
  'business.profile': { version: 1, capability: CAPABILITIES.POS_VIEW, validate: (payload) => validateQueryFilters(payload, []) }
} satisfies Readonly<Record<string, QueryDefinition>>

export const QUERIES = Object.freeze(queryDefinitions)

export type QueryName = keyof typeof QUERIES
export type QueryFilters<Q extends QueryName> = ReturnType<(typeof QUERIES)[Q]['validate']>

export function getCommand(name: string, version = 1): CommandDefinition {
  const command = COMMANDS[name as CommandName] as CommandDefinition | undefined
  if (!command) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.COMMAND_NOT_REGISTERED, `Command ${name} is not registered for local Bar authority.`)
  if (version !== command.version) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `Command ${name} version ${version} is not supported.`)
  return command
}

export function getQuery(name: string, version = 1): QueryDefinition {
  const query = QUERIES[name as QueryName] as QueryDefinition | undefined
  if (!query) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.QUERY_NOT_REGISTERED, `Query ${name} is not registered for local Bar authority.`)
  if (version !== query.version) throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `Query ${name} version ${version} is not supported.`)
  return query
}

const QUERY_ENVELOPE_KEYS = [
  'contract_version', 'authority_id', 'authority_epoch', 'query', 'query_version', 'filters'
]

export function validateQueryEnvelope(envelope: Payload) {
  object(envelope, 'query_envelope')
  keys(envelope, 'query_envelope', QUERY_ENVELOPE_KEYS)
  if (envelope.contract_version !== CONTRACT_VERSION) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `contract_version must be ${CONTRACT_VERSION}`)
  }
  const queryName = string(envelope.query, 'query', { min: 1, max: 80 })
  const queryVersion = envelope.query_version === undefined
    ? 1
    : integer(envelope.query_version, 'query_version', { min: 1 })
  const query = getQuery(queryName, queryVersion)
  const filters = query.validate(object(envelope.filters ?? {}, 'filters'))
  return {
    contract_version: CONTRACT_VERSION,
    authority_id: uuid(envelope.authority_id, 'authority_id'),
    authority_epoch: integer(envelope.authority_epoch, 'authority_epoch', { min: 1 }),
    query: queryName,
    query_version: query.version,
    filters: filters ?? {}
  }
}

const ENVELOPE_KEYS = [
  'contract_version', 'authority_id', 'authority_epoch', 'business_id', 'outlet_id',
  'device_id', 'operation_id', 'command', 'payload_version', 'payload',
  'expected_versions', 'dependencies', 'client_occurred_at'
]

export function validateEnvelope(envelope: Payload) {
  object(envelope, 'envelope')
  keys(envelope, 'envelope', ENVELOPE_KEYS)
  if (envelope.contract_version !== CONTRACT_VERSION) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, `contract_version must be ${CONTRACT_VERSION}`)
  }
  const commandName = string(envelope.command, 'command', { min: 1, max: 80 })
  const payloadVersion = envelope.payload_version === undefined
    ? PAYLOAD_VERSION
    : integer(envelope.payload_version, 'payload_version', { min: 1 })
  const command = getCommand(commandName, payloadVersion)
  const payloadValue = envelope.payload ?? {}
  const payload = command.validate(object(payloadValue, 'payload'))
  const dependencies = envelope.dependencies === undefined
    ? []
    : array(envelope.dependencies, 'dependencies', { max: 50 }).map((value, index) => uuid(value, `dependencies[${index}]`))
  const clientOccurredAt = optionalString(envelope.client_occurred_at, 'client_occurred_at', { max: 40, trim: true })
  if (clientOccurredAt && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(clientOccurredAt)) {
    throw new BarLocalError(BAR_LOCAL_ERROR_CODES.VALIDATION_FAILED, 'client_occurred_at must be an ISO-8601 UTC timestamp')
  }
  return {
    contract_version: CONTRACT_VERSION,
    authority_id: uuid(envelope.authority_id, 'authority_id'),
    authority_epoch: integer(envelope.authority_epoch, 'authority_epoch', { min: 1 }),
    business_id: uuid(envelope.business_id, 'business_id'),
    outlet_id: uuid(envelope.outlet_id, 'outlet_id'),
    device_id: uuid(envelope.device_id, 'device_id'),
    operation_id: uuid(envelope.operation_id, 'operation_id'),
    command: commandName,
    payload_version: command.version,
    payload,
    expected_versions: object(envelope.expected_versions ?? {}, 'expected_versions'),
    dependencies,
    client_occurred_at: clientOccurredAt
  }
}
