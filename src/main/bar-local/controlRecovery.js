// @ts-check

import { createHash, randomUUID } from 'node:crypto'
import { validateLocalLogoPngDataUrl } from '@tsa-bonno/bar-contracts'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const VERSION = 1
const MAX_RECORD_BYTES = 256 * 1024
const ALLOWED_KEYS = /^(?:control:(?:checklist:(?:start|item):[A-Za-z0-9:._-]{1,150}|incident:(?:log|resolve:[A-Za-z0-9-]{1,80})|incident:draft)|cashup:delegated:[0-9a-f-]{36}|attendance:[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}|staff:create:[0-9a-f-]{36}:[0-9a-f-]{36}|staff:(?:status|update):[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}|business\.profile\.update:[0-9a-f-]{36}:[0-9a-f-]{36}|lot:(?:register|expiry):[0-9a-f-]{36}|sale:correction:[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36}:[0-9a-f-]{36})$/i
const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UUID = new RegExp(`^${UUID_SOURCE}$`, 'i')
const STOCK_KEY = new RegExp(`^stock:(conversion|case):(${UUID_SOURCE}):(${UUID_SOURCE}):(${UUID_SOURCE})$`, 'i')
/** @param {unknown} value */
const isPositiveQuantity = (value) => {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)) return false
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) > 0n || BigInt(fraction.padEnd(6, '0') || '0') > 0n
}
/** @param {unknown} lines */
const validSaleCorrectionLines = (lines) => Array.isArray(lines) && lines.length > 0 && lines.length <= 500
  && /** @type {unknown[]} */ (lines).every((line) => line && typeof line === 'object' && !Array.isArray(line)
    && Object.keys(line).length === 2 && UUID.test(String(/** @type {Record<string, unknown>} */ (line).sale_line_id || ''))
    && isPositiveQuantity(/** @type {Record<string, unknown>} */ (line).quantity))
  && new Set(/** @type {unknown[]} */ (lines).map((line) => String(/** @type {Record<string, unknown>} */ (line).sale_line_id).toLowerCase())).size === lines.length
const DRAWER_KEY = new RegExp(`^drawer:(open|movement|count|submit|review|handover):(${UUID_SOURCE}):(period|${UUID_SOURCE})$`, 'i')
const ALLOWED_COMMANDS = new Set([
  'control.checklist.start', 'control.checklist.item.set',
  'control.incident.log', 'control.incident.resolve',
  'cashup.delegated_handover',
  'drawer.period.open', 'drawer.period.movement', 'drawer.period.count',
  'drawer.period.submit', 'drawer.period.review', 'drawer.period.handover',
  'workforce.clock.in', 'workforce.clock.out',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out', 'staff.create', 'staff.status',
  'lot.register', 'lot.expiry.correct', 'sale.return', 'sale.void', 'sale.correct_after_close', 'business.profile.update',
  'stock.unit_conversion.update', 'stock.case.receive'
])
const NEW_RECOVERY_COMMANDS = new Set([
  'workforce.clock.in', 'workforce.clock.out',
  'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out', 'staff.create', 'staff.status', 'staff.update', 'lot.register', 'lot.expiry.correct',
  'sale.return', 'sale.void', 'sale.correct_after_close', 'business.profile.update',
  'stock.unit_conversion.update', 'stock.case.receive'
])
/** @type {Readonly<Record<'open'|'movement'|'count'|'submit'|'review'|'handover',string>>} */
const DRAWER_COMMAND_BY_ACTION = Object.freeze({
  open: 'drawer.period.open',
  movement: 'drawer.period.movement',
  count: 'drawer.period.count',
  submit: 'drawer.period.submit',
  review: 'drawer.period.review',
  handover: 'drawer.period.handover',
})

/** @param {string} dataUrl */
function isValidLocalLogo(dataUrl) {
  try { validateLocalLogoPngDataUrl(dataUrl); return true }
  catch { return false }
}

/** @typedef {{kind:'operation',operation_id:string,command:string,payload:Record<string,unknown>,target_staff_id?:string,pin_required?:boolean}|{kind:'draft',payload:Record<string,unknown>}} ControlRecoveryRecord */
/** @typedef {{business_id:string,outlet_id:string,key:string,record:ControlRecoveryRecord}} ProtectedControlRecovery */

/** @param {string} file @param {Buffer} data */
function writeAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true })
  const staging = `${file}.tmp-${process.pid}-${randomUUID()}`
  let fd
  try {
    fd = openSync(staging, 'wx', 0o600)
    writeFileSync(fd, data)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(staging, file)
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(file), 'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(staging) } catch {}
    throw error
  }
}

/** @param {unknown} value @param {string} key @returns {ControlRecoveryRecord} */
function validateRecord(value, key) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Protected Control recovery data is invalid.')
  const record = /** @type {Record<string, unknown>} */ (value)
  if (!record.payload || typeof record.payload !== 'object' || Array.isArray(record.payload)) throw new Error('Protected Control recovery payload is invalid.')
  const payload = /** @type {Record<string, unknown>} */ (record.payload)
  const drawerKey = DRAWER_KEY.exec(key)
  if (record.kind === 'draft') {
    if (key !== 'control:incident:draft'
        || typeof payload.title !== 'string' || payload.title.length > 300
        || !['safety', 'service', 'staff', 'security'].includes(String(payload.incident_type))
        || typeof payload.description !== 'string' || payload.description.length > 10000
        || !['low', 'medium', 'high', 'critical'].includes(String(payload.severity))) {
      throw new Error('Protected incident draft details are invalid.')
    }
    return /** @type {ControlRecoveryRecord} */ ({ kind: 'draft', payload })
  }
  if (record.kind !== 'operation' || typeof record.operation_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(record.operation_id)
      || typeof record.command !== 'string' || !ALLOWED_COMMANDS.has(record.command)) {
    throw new Error('Protected Control operation recovery data is invalid.')
  }
  if (drawerKey) return validateDrawerRecord(record, payload, drawerKey)
  const keyMatchesCommand = key.startsWith('cashup:delegated:') ? record.command === 'cashup.delegated_handover'
    : key === 'control:incident:log' ? record.command === 'control.incident.log'
    : key.startsWith('control:incident:resolve:') ? record.command === 'control.incident.resolve'
      : key.startsWith('control:checklist:start:') ? record.command === 'control.checklist.start'
        : key.startsWith('control:checklist:item:') ? record.command === 'control.checklist.item.set'
          : key.startsWith('attendance:') ? ['workforce.clock.in', 'workforce.clock.out', 'workforce.attendance.self.clock.in', 'workforce.attendance.self.clock.out'].includes(record.command)
            : key.startsWith('staff:create:') ? record.command === 'staff.create'
              : key.startsWith('staff:status:') ? record.command === 'staff.status'
                : key.startsWith('staff:update:') ? record.command === 'staff.update'
                  : key.startsWith('business.profile.update:') ? record.command === 'business.profile.update'
                    : key.startsWith('stock:conversion:') ? record.command === 'stock.unit_conversion.update'
                      : key.startsWith('stock:case:') ? record.command === 'stock.case.receive'
                  : key.startsWith('lot:register:') ? record.command === 'lot.register'
                : key.startsWith('lot:expiry:') ? record.command === 'lot.expiry.correct'
                  : key.startsWith('sale:correction:') ? ['sale.return', 'sale.void', 'sale.correct_after_close'].includes(record.command) : false
  if (!keyMatchesCommand) throw new Error('Protected Control operation key does not match its command.')
  // Newly added operation records keep only non-secret recovery evidence. A PIN
  // is consumed through the private approval path and must never be persisted.
  /** The finite command-to-field lookup intentionally returns undefined for other accepted commands. */
  /** @type {Partial<Record<string, string[]>>} */
  const NEW_OPERATION_FIELDS = {
    'workforce.clock.in': ['staff_id', 'note', 'approval_id', 'role', 'expected_hours', 'attendance_id'],
    'workforce.clock.out': ['attendance_id', 'note', 'approval_id', 'staff_id'],
    'workforce.attendance.self.clock.in': ['trading_shift_id', 'note', 'approval_id'],
    'workforce.attendance.self.clock.out': ['attendance_id', 'note', 'approval_id'],
    'staff.create': ['display_name', 'role', 'capabilities', 'staff_id', 'approval_id'],
    'staff.status': ['staff_id', 'status', 'reason', 'approval_id'],
    'staff.update': ['staff_id', 'expected_version', 'display_name', 'role', 'reason', 'approval_id'],
    'lot.register': ['product_id', 'lot_code', 'expires_on', 'unit_cost', 'quantity', 'reason', 'approval_id', 'sale_eligible'],
    'lot.expiry.correct': ['lot_id', 'expected_version', 'expires_on', 'reason', 'approval_id'],
    'sale.return': ['sale_id', 'reason', 'lines', 'disposition'],
    'sale.void': ['sale_id', 'reason'],
    'sale.correct_after_close': ['sale_id', 'kind', 'reason', 'lines', 'disposition'],
    'stock.unit_conversion.update': ['product_id', 'expected_product_version', 'expected_conversion_version', 'base_per_bottle', 'bottles_per_case', 'base_per_pour', 'apply_to_existing_lots', 'reason', 'approval_id'],
    'stock.case.receive': ['product_id', 'expected_product_version', 'expected_stock_version', 'expected_conversion_version', 'case_quantity', 'case_unit_cost', 'supplier_reference', 'lot_code', 'expires_on', 'reason']
  }
  const newFields = NEW_OPERATION_FIELDS[record.command]
  if (newFields) {
    if (Object.keys(payload).some((field) => !newFields.includes(field) || /pin|password|secret/i.test(field))) {
      throw new Error('Protected operation recovery details are invalid. No PIN may be saved.')
    }
    const identifiers = ['staff_id', 'approval_id', 'attendance_id', 'trading_shift_id', 'product_id', 'lot_id']
    if (identifiers.some((field) => payload[field] != null && !UUID.test(String(payload[field])))) {
      throw new Error('Protected operation recovery identifiers are invalid.')
    }
    if (record.command === 'staff.status') {
      const targetId = key.split(':')[4]
      if (!UUID.test(String(payload.staff_id || '')) || String(payload.staff_id).toLowerCase() !== String(targetId).toLowerCase()
        || !['active', 'suspended'].includes(String(payload.status))
        || typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.reason.length > 500
        || (payload.approval_id != null && !UUID.test(String(payload.approval_id)))) {
        throw new Error('Protected staff-status recovery details are invalid. No PIN may be saved.')
      }
    }
    if (record.command === 'staff.update') {
      const targetId = key.split(':')[4]
      if (!UUID.test(String(payload.staff_id || '')) || String(payload.staff_id).toLowerCase() !== String(targetId).toLowerCase()
        || !Number.isSafeInteger(payload.expected_version) || Number(payload.expected_version) < 1 || Number(payload.expected_version) > 999999999
        || typeof payload.display_name !== 'string' || !payload.display_name.trim() || payload.display_name.length > 120
        || !['manager', 'cashier'].includes(String(payload.role))
        || typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.reason.length > 500
        || typeof record.pin_required !== 'boolean'
        || (payload.approval_id != null && !UUID.test(String(payload.approval_id)))) {
        throw new Error('Protected staff-update recovery details are invalid. No PIN may be saved.')
      }
      return /** @type {ControlRecoveryRecord} */ ({ kind: 'operation', operation_id: record.operation_id,
        command: record.command, payload, pin_required: record.pin_required })
    }
    if (record.command === 'sale.return' || record.command === 'sale.void' || record.command === 'sale.correct_after_close') {
      const keyParts = key.split(':')
      const saleId = keyParts[5]
      if (!UUID.test(String(payload.sale_id || '')) || String(payload.sale_id).toLowerCase() !== String(saleId).toLowerCase()
        || typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.length > 500
        || (record.command === 'sale.void' && (Object.keys(payload).length !== 2
          || Object.keys(payload).some((field) => !['sale_id', 'reason'].includes(field))))
        || (record.command === 'sale.return' && (Object.keys(payload).length !== 4
          || Object.keys(payload).some((field) => !['sale_id', 'reason', 'lines', 'disposition'].includes(field))
          || !validSaleCorrectionLines(payload.lines)
          || !['restock', 'waste'].includes(String(payload.disposition))))
        || (record.command === 'sale.correct_after_close' && (
          Object.keys(payload).length !== 5
          || Object.keys(payload).some((field) => !['sale_id', 'kind', 'reason', 'lines', 'disposition'].includes(field))
          || !['void', 'return'].includes(String(payload.kind))
          || !['restock', 'waste'].includes(String(payload.disposition))
          || (payload.kind === 'void' && (!Array.isArray(payload.lines) || payload.lines.length !== 0))
          || (payload.kind === 'return' && !validSaleCorrectionLines(payload.lines))))) {
        throw new Error('Protected sale-correction recovery details are invalid. No PIN may be saved.')
      }
    }
  }
  if (record.command === 'cashup.delegated_handover') {
    const fields = ['shift_id', 'expected_shift_version', 'counted_cash', 'notes', 'approval_id', 'attendance_id']
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (typeof record.target_staff_id !== 'string' || !uuid.test(record.target_staff_id)
      || Object.keys(payload).some((field) => !fields.includes(field))
      || typeof payload.shift_id !== 'string' || !uuid.test(payload.shift_id)
      || !Number.isSafeInteger(payload.expected_shift_version) || Number(payload.expected_shift_version) < 1
      || typeof payload.counted_cash !== 'string' || !/^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(payload.counted_cash)
      || (payload.notes != null && (typeof payload.notes !== 'string' || payload.notes.length > 2000))
      || (payload.approval_id != null && (typeof payload.approval_id !== 'string' || !uuid.test(payload.approval_id)))
      || (payload.attendance_id != null && (typeof payload.attendance_id !== 'string' || !uuid.test(payload.attendance_id)))) {
      throw new Error('Protected staff cash-up recovery details are invalid. No PIN may be saved.')
    }
    return { kind: 'operation', operation_id: record.operation_id, command: record.command, payload, target_staff_id: record.target_staff_id }
  }
  if (record.command === 'business.profile.update') {
    const match = /^business\.profile\.update:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(key)
    // The existing checks below validate this candidate's object shape, keys
    // and field values; the record view only permits the keyed reads.
    const profile = /** @type {Record<string, unknown>} */ (payload.profile)
    /** @type {Record<string, number>} */
    const profileLimits = { company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80 }
    if (!match || !payload || Object.keys(payload).some((field) => !['business_name', 'currency', 'timezone', 'profile', 'expected_version', 'reason'].includes(field))
      || typeof payload.business_name !== 'string' || !payload.business_name.trim() || payload.business_name.length > 200
      || typeof payload.currency !== 'string' || !/^[A-Z]{3}$/.test(payload.currency)
      || typeof payload.timezone !== 'string' || !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(payload.timezone) || payload.timezone.length > 80
      || !Number.isSafeInteger(payload.expected_version) || Number(payload.expected_version) < 1
      || typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.reason.length > 500
      || !profile || typeof profile !== 'object' || Array.isArray(profile)
      || (Object.keys(profile).length !== Object.keys(profileLimits).length
        && Object.keys(profile).length !== Object.keys(profileLimits).length + 1)
      || Object.keys(profile).some((field) => !Object.hasOwn(profileLimits, field)
        && field !== 'logo_data_url')
      || Object.keys(profile).some((field) => field !== 'logo_data_url'
        && (typeof profile[field] !== 'string' || profile[field].length > profileLimits[field]))
      || (Object.hasOwn(profile, 'logo_data_url') && (typeof profile.logo_data_url !== 'string'
        || profile.logo_data_url.length > 174786 || (profile.logo_data_url !== '' && !isValidLocalLogo(profile.logo_data_url))))) {
      throw new Error('Protected business-profile recovery details are invalid.')
    }
    return /** @type {ControlRecoveryRecord} */ ({ kind: 'operation', operation_id: record.operation_id,
      command: record.command, payload })
  }
  if (record.command === 'stock.unit_conversion.update') {
    const match = STOCK_KEY.exec(key)
    const productId = String(payload.product_id || '')
    if (!match || match[1].toLowerCase() !== 'conversion'
      || !UUID.test(match[2]) || !UUID.test(match[3]) || !UUID.test(match[4])
      || !Number.isSafeInteger(payload.expected_product_version) || Number(payload.expected_product_version) < 1
      || !Number.isSafeInteger(payload.expected_conversion_version) || Number(payload.expected_conversion_version) < 0
      || !isPositiveQuantity(payload.base_per_bottle) || !Number.isSafeInteger(payload.bottles_per_case)
      || Number(payload.bottles_per_case) < 1 || Number(payload.bottles_per_case) > 1000000
      || !isPositiveQuantity(payload.base_per_pour) || typeof payload.apply_to_existing_lots !== 'boolean'
      || typeof payload.reason !== 'string' || payload.reason.trim().length < 8 || payload.reason.length > 500
      || (payload.approval_id != null && !UUID.test(String(payload.approval_id)))) {
      throw new Error('Protected stock-conversion recovery details are invalid. No PIN may be saved.')
    }
  }
  if (record.command === 'stock.case.receive') {
    const match = STOCK_KEY.exec(key)
    /** @param {unknown} value */
    const nonnegativeMoney = (value) => typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(value)
    /** @param {unknown} value @param {number} max */
    const optionalText = (value, max) => value == null || (typeof value === 'string' && value.length <= max)
    /** @param {unknown} value */
    const optionalDate = (value) => {
      if (value == null) return true
      if (typeof value !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value)) return false
      const date = new Date(`${value}T00:00:00Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
    }
    if (!match || match[1].toLowerCase() !== 'case'
      || !Number.isSafeInteger(payload.expected_product_version) || Number(payload.expected_product_version) < 1
      || !Number.isSafeInteger(payload.expected_stock_version) || Number(payload.expected_stock_version) < 0
      || !Number.isSafeInteger(payload.expected_conversion_version) || Number(payload.expected_conversion_version) < 1
      || !isPositiveQuantity(payload.case_quantity) || !nonnegativeMoney(payload.case_unit_cost)
      || !optionalText(payload.supplier_reference, 160) || !optionalText(payload.lot_code, 120) || !optionalDate(payload.expires_on)
      || typeof payload.reason !== 'string' || payload.reason.trim().length < 3 || payload.reason.length > 500) {
      throw new Error('Protected case-receipt recovery details are invalid. No PIN may be saved.')
    }
  }
  return /** @type {ControlRecoveryRecord} */ ({ kind: 'operation', operation_id: record.operation_id, command: record.command, payload })
}

/** @param {Record<string, unknown>} record @param {Record<string, unknown>} payload @param {RegExpExecArray} keyParts */
function validateDrawerRecord(record, payload, keyParts) {
  const action = /** @type {'open'|'movement'|'count'|'submit'|'review'|'handover'} */ (keyParts[1].toLowerCase())
  const keyOutletId = keyParts[2]
  const reference = keyParts[3]
  const command = DRAWER_COMMAND_BY_ACTION[action]
  if (record.command !== command || !UUID.test(String(record.operation_id || ''))
      || Object.keys(record).some((field) => !['kind', 'operation_id', 'command', 'payload', 'target_staff_id'].includes(field))) {
    throw new Error('Protected shared-drawer recovery command is invalid.')
  }

  const fieldsByAction = {
    open: ['opening_float', 'notes'],
    movement: ['period_id', 'movement_type', 'amount', 'operator_staff_id', 'notes', 'approval_id'],
    count: ['period_id', 'count_type', 'counted_cash', 'operator_staff_id', 'notes', 'approval_id'],
    submit: ['period_id', 'counted_cash', 'notes'],
    review: ['period_id', 'decision', 'notes', 'approval_id'],
    handover: ['shift_id', 'expected_shift_version', 'counted_cash', 'notes', 'attendance_id', 'approval_id'],
  }
  const requiredByAction = {
    open: ['opening_float'],
    movement: ['period_id', 'movement_type', 'amount', 'operator_staff_id'],
    count: ['period_id', 'count_type', 'counted_cash', 'operator_staff_id'],
    submit: ['period_id', 'counted_cash'],
    review: ['period_id', 'decision'],
    handover: ['shift_id', 'expected_shift_version', 'counted_cash'],
  }
  const fields = fieldsByAction[action]
  const required = requiredByAction[action]
  if (!fields || Object.keys(payload).some((field) => !fields.includes(field))
      || required.some((field) => !Object.hasOwn(payload, field))) {
    throw new Error('Protected shared-drawer recovery fields are invalid.')
  }

  /** @param {unknown} value */
  const money = (value) => typeof value === 'string' && /^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(value)
  /** @param {number} maximum */
  const optionalNotes = (maximum) => payload.notes == null || (typeof payload.notes === 'string' && payload.notes.length <= maximum)
  if (action === 'open' && (!money(payload.opening_float) || !optionalNotes(2000))) {
    throw new Error('Protected shared-drawer opening details are invalid.')
  }
  if (action === 'movement' && (!UUID.test(String(payload.period_id))
      || !['drop_to_safe', 'paid_out', 'float_topup', 'pouch_to_drawer', 'drawer_to_pouch'].includes(String(payload.movement_type))
      || !money(payload.amount) || Number(payload.amount) <= 0 || !UUID.test(String(payload.operator_staff_id))
      || !optionalNotes(500) || (payload.movement_type === 'paid_out' && !(typeof payload.notes === 'string' && payload.notes.trim().length > 0)))) {
    throw new Error('Protected shared-drawer movement details are invalid.')
  }
  if (action === 'count' && (!UUID.test(String(payload.period_id)) || payload.count_type !== 'handover'
      || !money(payload.counted_cash) || !UUID.test(String(payload.operator_staff_id)) || !optionalNotes(500))) {
    throw new Error('Protected shared-drawer handover count details are invalid.')
  }
  if (action === 'submit' && (!UUID.test(String(payload.period_id)) || !money(payload.counted_cash) || !optionalNotes(2000))) {
    throw new Error('Protected shared-drawer closing count details are invalid.')
  }
  if (action === 'review' && (!UUID.test(String(payload.period_id)) || !['approve', 'reject'].includes(String(payload.decision))
      || !optionalNotes(2000) || (payload.decision === 'reject' && !(typeof payload.notes === 'string' && payload.notes.trim().length > 0)))) {
    throw new Error('Protected shared-drawer review details are invalid.')
  }
  if (action === 'handover' && (!UUID.test(String(payload.shift_id))
      || !Number.isSafeInteger(payload.expected_shift_version) || Number(payload.expected_shift_version) < 1
      || Number(payload.expected_shift_version) > 999999999 || !money(payload.counted_cash)
      || !optionalNotes(2000) || (payload.attendance_id != null && !UUID.test(String(payload.attendance_id)))
      || (record.target_staff_id != null && !UUID.test(String(record.target_staff_id))))) {
    throw new Error('Protected shared-drawer shift handover details are invalid.')
  }
  if (action !== 'handover' && record.target_staff_id != null) {
    throw new Error('Protected shared-drawer operator reference is not valid for this action.')
  }
  if (Object.hasOwn(payload, 'approval_id') && !UUID.test(String(payload.approval_id))) {
    throw new Error('Protected shared-drawer approval reference is invalid.')
  }

  const expectedReference = action === 'open' ? 'period'
    : action === 'handover' ? String(payload.shift_id)
      : String(payload.period_id)
  if (expectedReference.toLowerCase() !== reference.toLowerCase() || !UUID.test(keyOutletId)) {
    throw new Error('Protected shared-drawer key does not match its outlet or operation reference.')
  }
  return /** @type {ControlRecoveryRecord} */ ({
    kind: 'operation', operation_id: String(record.operation_id), command: String(record.command), payload,
    ...(typeof record.target_staff_id === 'string' ? { target_staff_id: record.target_staff_id } : {})
  })
}

/**
 * Encrypted, per-business/outlet durable staging for Control intents that may
 * be refused before the SQLite intent journal accepts them, plus form drafts.
 * It uses Electron safeStorage and atomic replacement; renderer storage never
 * contains incident text or financial/operational payloads.
 * @param {{userDataPath:string,safeStorage:{isEncryptionAvailable():boolean,encryptString(value:string):Buffer,decryptString(value:Buffer):string}}} options
 */
export function createControlRecoveryStore({ userDataPath, safeStorage }) {
  const directory = join(userDataPath, 'bar-local', 'control-recovery')
  /**
   * @param {string} businessId
   * @param {string} outletId
   * @param {string} key
   * @returns {string}
   */
  const pathFor = (businessId, outletId, key) => {
    const drawerKey = DRAWER_KEY.exec(key)
    const stockKey = STOCK_KEY.exec(key)
    if (!UUID.test(businessId) || !UUID.test(outletId) || (!ALLOWED_KEYS.test(key) && !drawerKey && !stockKey)
        || (drawerKey && drawerKey[2].toLowerCase() !== outletId.toLowerCase())
        || (stockKey && (stockKey[2].toLowerCase() !== businessId.toLowerCase() || stockKey[3].toLowerCase() !== outletId.toLowerCase()))) {
      throw new Error('Control recovery scope or key is invalid.')
    }
    const digest = createHash('sha256').update(`${businessId}:${outletId}:${key}`).digest('hex')
    return join(directory, `${digest}.bin`)
  }
  const ensureEncryption = () => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Protected Control recovery storage is unavailable; no Control action was sent.')
  }
  /**
   * @param {string} businessId
   * @param {string} outletId
   * @param {string} key
   */
  const read = (businessId, outletId, key) => {
    ensureEncryption()
    const file = pathFor(businessId, outletId, key)
    if (!existsSync(file)) return null
    try {
      const decoded = JSON.parse(safeStorage.decryptString(readFileSync(file)))
      if (!decoded || decoded.version !== VERSION || decoded.business_id !== businessId || decoded.outlet_id !== outletId || decoded.key !== key) {
        throw new Error('Protected Control recovery scope does not match the active Bar.')
      }
      return validateRecord(decoded.record, key)
    } catch (cause) {
      throw new Error('Protected Control recovery could not be verified. Keep the saved Bar profile and contact the owner before retrying.', { cause })
    }
  }
  return Object.freeze({
    /** @param {string} businessId @param {string} outletId @param {string} key */
    get(businessId, outletId, key) {
      return read(businessId, outletId, key)
    },
    /** @param {string} businessId @param {string} outletId */
    listDrawerOperations(businessId, outletId) {
      ensureEncryption()
      if (!UUID.test(businessId) || !UUID.test(outletId)) throw new Error('Control recovery scope is invalid.')
      if (!existsSync(directory)) return []
      let files
      try { files = readdirSync(directory) } catch (cause) {
        throw new Error('Saved shared-drawer actions could not be listed safely.', { cause })
      }
      /** @type {Array<{key:string,record:Extract<ControlRecoveryRecord,{kind:'operation'}>}>} */
      const records = []
      for (const name of files) {
        if (!/^[a-f0-9]{64}\.bin$/i.test(name)) continue
        const file = join(directory, name)
        try {
          const info = lstatSync(file)
          if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > MAX_RECORD_BYTES + 1024) {
            throw new Error('Saved recovery record is not a supported regular file.')
          }
          const decoded = JSON.parse(safeStorage.decryptString(readFileSync(file)))
          if (!decoded || decoded.version !== VERSION
              || typeof decoded.business_id !== 'string' || typeof decoded.outlet_id !== 'string'
              || typeof decoded.key !== 'string') throw new Error('Saved recovery scope is invalid.')
          if (decoded.business_id.toLowerCase() !== businessId.toLowerCase()
              || decoded.outlet_id.toLowerCase() !== outletId.toLowerCase()) continue
          if (!/^drawer:/i.test(decoded.key)) continue
          const keyParts = DRAWER_KEY.exec(decoded.key)
          if (!keyParts || keyParts[2].toLowerCase() !== outletId.toLowerCase()) {
            throw new Error('Saved drawer recovery key does not match the active outlet.')
          }
          const expectedFile = pathFor(decoded.business_id, decoded.outlet_id, decoded.key)
          if (expectedFile.toLowerCase() !== file.toLowerCase()) {
            throw new Error('Saved drawer recovery file does not match its protected key.')
          }
          const record = validateRecord(decoded.record, decoded.key)
          if (record.kind !== 'operation' || !Object.values(DRAWER_COMMAND_BY_ACTION).includes(record.command)) {
            throw new Error('Saved drawer command is invalid.')
          }
          records.push({ key: decoded.key, record })
        } catch (cause) {
          throw new Error('Saved shared-drawer actions could not be verified. Keep the local Bar profile and contact the owner before retrying.', { cause })
        }
      }
      return records.sort((a, b) => a.key.localeCompare(b.key))
    },
    /** @param {string} businessId @param {string} outletId */
    listDrawerHandovers(businessId, outletId) {
      return this.listDrawerOperations(businessId, outletId)
        .filter(({ record }) => record.command === 'drawer.period.handover')
    },
    /** @param {string} businessId @param {string} outletId @param {string} key @param {ControlRecoveryRecord} value */
    set(businessId, outletId, key, value) {
      ensureEncryption()
      const file = pathFor(businessId, outletId, key)
      const record = validateRecord(value, key)
      if (record.kind === 'operation' && NEW_RECOVERY_COMMANDS.has(record.command)) {
        const existing = read(businessId, outletId, key)
        if (existing) {
          const oldRecord = /** @type {Extract<ControlRecoveryRecord, {kind:'operation'}>} */ (existing)
          const nextRecord = /** @type {Extract<ControlRecoveryRecord, {kind:'operation'}>} */ (record)
          const withoutApproval = (/** @type {Record<string,unknown>} */ payload) => JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([field]) => field !== 'approval_id').sort(([a], [b]) => a.localeCompare(b))))
          if (oldRecord.operation_id !== nextRecord.operation_id || oldRecord.command !== nextRecord.command
              || withoutApproval(oldRecord.payload) !== withoutApproval(nextRecord.payload)
              || (oldRecord.command === 'staff.update' && oldRecord.pin_required !== nextRecord.pin_required)
              || (oldRecord.payload.approval_id != null && oldRecord.payload.approval_id !== nextRecord.payload.approval_id)) {
            throw new Error('A different protected operation is already saved. Recover it with its original details before starting another action.')
          }
        }
      }
      if (key.startsWith('cashup:delegated:')) {
        const existing = read(businessId, outletId, key)
        if (existing) {
          if (existing.kind !== 'operation' || record.kind !== 'operation'
            || existing.operation_id !== record.operation_id || existing.target_staff_id !== record.target_staff_id
            || existing.payload.shift_id !== record.payload.shift_id
            || existing.payload.expected_shift_version !== record.payload.expected_shift_version
            || existing.payload.counted_cash !== record.payload.counted_cash || existing.payload.notes !== record.payload.notes
            || (existing.payload.approval_id != null && existing.payload.approval_id !== record.payload.approval_id)) {
            throw new Error('A different staff handover is already saved. Recover it before starting another count.')
          }
        }
      }
      if (DRAWER_KEY.test(key)) {
        const existing = read(businessId, outletId, key)
        if (existing) {
          const oldRecord = /** @type {Extract<ControlRecoveryRecord, {kind:'operation'}>} */ (existing)
          const nextRecord = /** @type {Extract<ControlRecoveryRecord, {kind:'operation'}>} */ (record)
          /** @param {Record<string, unknown>} payload */
          const withoutApproval = (payload) => JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([field]) => field !== 'approval_id').sort(([a], [b]) => a.localeCompare(b))))
          if (oldRecord.kind !== 'operation' || nextRecord.kind !== 'operation'
              || oldRecord.operation_id !== nextRecord.operation_id || oldRecord.command !== nextRecord.command
              || withoutApproval(oldRecord.payload) !== withoutApproval(nextRecord.payload)
              || (oldRecord.target_staff_id != null && oldRecord.target_staff_id !== nextRecord.target_staff_id)
              || (oldRecord.payload.approval_id != null && oldRecord.payload.approval_id !== nextRecord.payload.approval_id)) {
            throw new Error('A different shared-drawer operation is already saved. Recover it with its original details before starting another action.')
          }
        }
      }
      const plaintext = JSON.stringify({ version: VERSION, business_id: businessId, outlet_id: outletId, key, record })
      if (Buffer.byteLength(plaintext, 'utf8') > MAX_RECORD_BYTES) throw new Error('Protected Control recovery details are too large to save safely.')
      const encrypted = safeStorage.encryptString(plaintext)
      writeAtomic(file, encrypted)
      return { saved: true }
    },
    /** @param {string} businessId @param {string} outletId @param {string} key @param {string|null} operationId */
    clear(businessId, outletId, key, operationId = null) {
      ensureEncryption()
      const file = pathFor(businessId, outletId, key)
      if (!existsSync(file)) return { cleared: true }
      const current = read(businessId, outletId, key)
      if (operationId !== null && (current?.kind !== 'operation' || current.operation_id !== operationId)) {
        throw new Error('The saved Control operation changed. Its recovery record was preserved.')
      }
      try { unlinkSync(file) } catch (cause) { throw new Error('The Control action is confirmed, but its protected recovery marker could not be cleared.', { cause }) }
      return { cleared: true }
    },
  })
}
