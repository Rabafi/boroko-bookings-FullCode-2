// @ts-check
// Local Bar adapter for non-secret, per-device POS hardware preferences.
// Physical device discovery and test execution remain owned by the desktop OS.
import { createHposLocalOps } from './hposLocalOps.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PREFERENCE_FIELDS = new Set([
  'receipt_printer_name', 'receipt_paper_width', 'receipt_print_mode',
  'auto_print_receipts', 'receipt_cut_enabled',
  'cash_drawer_enabled', 'cash_drawer_manual', 'cash_drawer_open_on_cash',
  'cash_drawer_open_timing', 'cash_drawer_pin', 'cash_drawer_pulse_on_ms', 'cash_drawer_pulse_off_ms', 'cash_drawer_command',
  'escpos_enabled', 'escpos_connection_type', 'escpos_network_host', 'escpos_network_port',
  'escpos_printer_path', 'escpos_codepage', 'escpos_timeout_ms',
  'barcode_scanner_enabled', 'barcode_scanner_min_length', 'barcode_scanner_max_length',
  'barcode_scanner_inter_key_ms', 'barcode_scanner_idle_complete_ms', 'barcode_scanner_accept_enter',
  'barcode_scanner_accept_tab', 'barcode_scanner_prefix', 'barcode_scanner_suffix', 'barcode_scanner_sound_enabled',
  'scanner_last_verified_at',
  'customer_display_enabled', 'display_welcome_message', 'display_customer_display_id',
  'display_bar_display_id', 'display_kitchen_display_id', 'display_customer_auto_open',
  'payment_terminal_provider', 'payment_terminal_name', 'payment_terminal_mode',
  'payment_terminal_bridge_url', 'payment_terminal_timeout_ms'
])

/** @param {unknown} value */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** @param {Record<string, unknown>} settings */
function projectSettings(settings) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => PREFERENCE_FIELDS.has(key)))
}

/**
 * @param {any} bridge
 * @param {{outletId: string, storage?: Storage|null}} scope
 */
export function createLocalHposDevicePreferencesApi(bridge, scope) {
  const outletId = String(scope?.outletId || '')
  if (!UUID_RE.test(outletId)) {
    throw new TypeError('The local device preference outlet could not be verified.')
  }

  // Outlet UUIDs are globally unique. The authority result below also binds
  // each adapter instance to its actual business/device before any save.
  const ops = createHposLocalOps(bridge, {
    scopeKey: `hpos:bar-local:device-preferences:${outletId}`,
    storage: scope.storage,
    outletId
  })
  /** @type {{business_id: string, outlet_id: string, device_id: string}|null} */
  let boundScope = null

  const loadRecord = async () => {
    const result = await ops.readOne('device.preferences', { outlet_id: outletId }, false)
    const currentScope = result.scope
    if (!UUID_RE.test(String(currentScope?.business_id || ''))
      || currentScope.outlet_id !== outletId
      || !UUID_RE.test(String(currentScope?.device_id || ''))) {
      throw new Error('Device preferences came from an unverified Bar, outlet or POS computer. Refresh before continuing.')
    }
    const identity = {
      business_id: currentScope.business_id,
      outlet_id: currentScope.outlet_id,
      device_id: currentScope.device_id
    }
    if (boundScope && (boundScope.business_id !== identity.business_id
      || boundScope.outlet_id !== identity.outlet_id || boundScope.device_id !== identity.device_id)) {
      throw new Error('The signed-in Bar or POS computer changed. Reopen Devices before continuing.')
    }
    const row = result.data
    if (!isRecord(row) || !isRecord(row.preferences)
      || !Number.isSafeInteger(row.version) || row.version < 0) {
      throw new Error('The local device preference record is incomplete. Refresh before saving changes.')
    }
    boundScope = identity
    return {
      settings: projectSettings(row.preferences),
      version: row.version,
      updated_at: row.updated_at ?? null
    }
  }

  const operationKey = () => {
    if (!boundScope) throw new Error('Read the current Bar device scope before resolving a saved preference change.')
    return `save:${boundScope.business_id}:${boundScope.outlet_id}:${boundScope.device_id}`
  }

  const readPending = async () => {
    await loadRecord()
    const intent = ops.readIntent(operationKey())
    if (!intent) return null
    if (intent.command !== 'device.preferences.update' || !isRecord(intent.payload)
      || !Number.isSafeInteger(intent.payload.expected_version) || intent.payload.expected_version < 0
      || !isRecord(intent.payload.preferences)) {
      throw new Error('The saved device preference operation is incomplete or does not match this workflow. Keep it unchanged and contact the local administrator.')
    }
    const settings = projectSettings(intent.payload.preferences)
    if (!Object.keys(settings).length || Object.keys(settings).length !== Object.keys(intent.payload.preferences).length) {
      throw new Error('The saved device preference operation contains unsupported fields. Keep it unchanged for reconciliation.')
    }
    return { operationId: intent.operation_id, expectedVersion: intent.payload.expected_version, settings }
  }

  const acceptResult = (result, scopeIdentity) => {
    if (result.success !== true || !isRecord(result.result)
      || result.result.business_id !== scopeIdentity.business_id
      || result.result.outlet_id !== scopeIdentity.outlet_id
      || result.result.device_id !== scopeIdentity.device_id
      || !Number.isSafeInteger(result.result.version) || result.result.version < 1
      || !isRecord(result.result.preferences)) {
      throw new Error(result.error || 'Device preferences were not confirmed for this POS computer.')
    }
    return { settings: projectSettings(result.result.preferences), version: result.result.version, outcome: result.outcome }
  }

  return {
    /** Read a complete, outlet-scoped settings snapshot for this paired device. */
    load: loadRecord,
    /** Read the exact locally saved request without altering it. */
    pending: readPending,
    /** Retry the same operation ID and payload after an uncertain response. */
    async retryPending() {
      const intent = await readPending()
      if (!intent) return null
      const scopeIdentity = boundScope
      if (!scopeIdentity) throw new Error('The local Bar device scope could not be confirmed before recovery.')
      const result = await ops.submit({
        key: operationKey(), command: 'device.preferences.update',
        payload: { preferences: intent.settings, expected_version: intent.expectedVersion },
        operationId: intent.operationId
      })
      return acceptResult(result, scopeIdentity)
    },

    /**
     * Save against the version returned by load(). The common operation helper
     * stores and retries the exact operation ID and payload after an uncertain
     * response; SQL enforces capability, scope, audit and version atomically.
     * @param {{settings: Record<string, unknown>, expectedVersion: number, operationId?: string|null}} request
     */
    async save(request) {
      if (!isRecord(request?.settings) || !Number.isSafeInteger(request.expectedVersion) || request.expectedVersion < 0) {
        throw new TypeError('Load the current device preferences and keep their version before saving.')
      }
      // Re-read scope immediately before dispatch. Keep the caller's expected
      // version untouched so the server can replay an exact pending operation.
      await loadRecord()
      const scopeIdentity = boundScope
      if (!scopeIdentity) throw new Error('The local Bar device scope could not be confirmed before saving.')
      const settings = projectSettings(request.settings)
      if (!Object.keys(settings).length) {
        throw new TypeError('There are no supported device preferences to save.')
      }
      const result = await ops.submit({
        key: `save:${scopeIdentity.business_id}:${scopeIdentity.outlet_id}:${scopeIdentity.device_id}`,
        command: 'device.preferences.update',
        payload: { preferences: settings, expected_version: request.expectedVersion },
        operationId: request.operationId || null
      })
      return acceptResult(result, scopeIdentity)
    }
  }
}
