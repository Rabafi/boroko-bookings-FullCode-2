// @ts-check
import { handleStartupRetry } from './startupRetry.js'
/** Read view of existing caught error fields; it documents property use and does not validate thrown values. */
/** @typedef {{message?: unknown, code?: unknown}} ErrorMessageReadView */
/** The catch sites below read existing error-like fields directly; leaves remain unknown and no validation or coercion is claimed. */
/** @typedef {{message?: unknown, code?: unknown, booking_id?: unknown, invoice_number?: unknown}} CaughtErrorExpectedData */
/** Electron updater rejection messages follow the existing Error.message convention; this expected-data view does not validate rejected values or change malformed runtime values. */
/** @typedef {{message?: string}} AutoUpdaterDownloadFailureExpectedView */
/** Expected message field used by IPC error wrappers; this view does not validate thrown values. */
/** @typedef {{message?: string}} IpcCaughtErrorExpectedView */
/** Read view for caught values; `message` remains untrusted and this view does not validate or coerce thrown data. */
/** @typedef {{message?: unknown}} CaughtErrorMessageReadView */
/** The auth:login catch reads these fields from thrown values; leaves remain unknown and the view does not validate them. */
/** @typedef {{message?: unknown, code?: unknown, stack?: unknown}} AuthLoginCaughtErrorReadView */
/** authLogin domain result shapes read by auth:login; leaves stay unknown and these views do not validate the returned data. */
/** @typedef {{mode: string, warning?: unknown}} AuthLoginSuccessReadView */
/** @typedef {{code: unknown, error: unknown, memberships?: unknown}} AuthLoginFailureReadView */
/** @typedef {{id?: unknown, name?: unknown, email?: unknown, shift_id?: unknown, shiftId?: unknown}} StartupStaffExpectedData */
/** @typedef {{profiles?: unknown, active_lodge_id?: unknown}} StartupProfileRegistryExpectedData */
/** @typedef {{lodge_mesh_secret?: unknown}} StartupMeshSettingsExpectedData */

import { app, shell, BrowserWindow, ipcMain, Notification, dialog, Menu, nativeImage, screen, safeStorage, net, session as electronSession, autoUpdater as electronAutoUpdater } from 'electron'
import { installBarRendererNetworkGuard } from './barRendererNetworkGuard.js'
import { join, dirname, basename, resolve, relative as relativePath, isAbsolute } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import fs from 'fs'
import crypto from 'crypto'
import * as XLSX from '@e965/xlsx'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import autoUpdaterPkg from 'electron-updater'
const { autoUpdater } = autoUpdaterPkg
import * as db from './database.js'
import { createGatedUpdater } from './releases/gatedUpdater.js'
import { loadOrCreateInstallationId } from './releases/installationIdentity.js'
import { accountingExportRowCount } from './accountingExportRowCount.js'
import { assertCompleteAccountingExport } from './accountingExportCompleteness.js'
import { showAccountingExportSaveDialog } from './accountingExportSaveDialog.js'

/** @param {string} stage @param {Record<string, unknown>} [details] */
function startupTrace(stage, details = {}) {
  console.info('[STARTUP]', stage, { uptime_ms: Math.round(process.uptime() * 1000), ...details })
}

// Native Error applies ECMAScript ToString to a supplied message. This type view
// models only the constructor signature; it does not validate or coerce message data.
/** @typedef {new (message?: unknown) => Error} ErrorConstructorWithRuntimeMessage */

// Electron IPC serializes arrays by elements only: own properties attached to
// arrays (report/read metadata such as `_source`, `_complete`) are silently
// dropped before the renderer sees them. Transport such arrays as plain
// envelopes at the IPC boundary and rebuild the array in the renderer.
// Only channels whose metadata the renderer consumes are enveloped; every
// other channel keeps its historical bare-array behaviour.
// For listed channels, `{ __rowsTransport: true, rows }` is returned and only
// metadata keys whose array property is not `undefined` are copied without
// truthiness coercion; `null`, false and zero remain distinct from omission.
const IPC_META_KEYS = ['_source', '_complete', '_tender_complete', '_item_detail_complete', '_available']
const TRANSPORT_ENVELOPE_CHANNELS = new Set([
  'reports:occupancy',
  'reports:roomProfitability',
  'reports:maintenanceRows',
  'pos:getOrders',
  'pos:getCashups',
  'pos:getSettlements',
  'pos:getReservationDeposits',
  'pos:getTipBalances',
  'pos:getShiftHistory',
  'pos:getMyOrders',
  'pos:getCertifiedReportHistory',
  'pos:getRecipeVarianceReport',
  'pos:getRecipePreparationLosses',
  'pos:getRecipePreparationLossIngredientSummary',
  'inventory:getItemsWithReadStatus',
  'expenses:getAll'
])
/** @typedef {{ __rowsTransport: true, rows: unknown[], _source?: unknown, _complete?: unknown, _tender_complete?: unknown, _item_detail_complete?: unknown, _available?: unknown }} IpcRowsTransportEnvelope */
/** @typedef {{ success: false, error: unknown, code?: unknown }} MainIpcFailure */
/** @typedef {{ success: true, offline: true, queued: true } | (Record<string, unknown> & { success: unknown, offline: unknown }) | MainIpcFailure} BookingPaymentIpcResult */
/** @typedef {import('../shared/desktopIpcContracts.js').BookingRefundIpcResult} BookingRefundIpcResult */
/** @typedef {import('../shared/desktopIpcContracts.js').BookingRefundGroupIpcResult} BookingRefundGroupIpcResult */
/** The IPC handler forwards the domain result unchanged, adding a till session only on its existing success branch. @typedef {Awaited<ReturnType<typeof db.createPosOrder>> | (Record<string, unknown> & {till_session: {staffId: string, staffName: unknown, outletId: string|null, shiftId: string|null, mode: 'strict'|'shift', inactivityMinutes: number, lastActivityAt: number, expiresAt: number}}) | MainIpcFailure} PosCreateOrderIpcResult */
/** @typedef {{ success: true, new_stock: number, offline: true } | { success: true, new_stock: unknown } | MainIpcFailure} InventoryAdjustStockIpcResult */
/** Hardware settings read from the POS settings store; the existing empty-object fallback is retained and the adapter normalizes this expected view. @typedef {Record<string, unknown> & {escpos_printer_path?: unknown}} InventoryBarcodeLabelHardwareExpectedData */
/** Existing adapter variants; fields absent from one branch stay absent at runtime. @typedef {{success: true, verified: true, transport: 'path', target: string, printed: number, message: string, error?: undefined}|{success: false, error: string, verified?: undefined, transport?: undefined, target?: undefined, printed?: undefined, message?: undefined}} InventoryBarcodeLabelPrintResultReadView */
/** Decorated movement rows always include outlet_id; its value may be null when neither the movement nor item has an outlet. @typedef {{outlet_id: unknown}} InventoryMovementOutletReadView */
/** @typedef {import('../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:retryFailed'>} RetryFailedQueueIpcResult */
/** @param {unknown} value @returns {unknown} */
function toTransport(value) {
  if (Array.isArray(value)) {
    /** @type {unknown[] & Record<string, unknown>} Array metadata is read only after Array.isArray and is part of the existing IPC envelope contract. */
    const rows = /** @type {unknown[] & Record<string, unknown>} */ (value)
    if (IPC_META_KEYS.some((k) => rows[k] !== undefined)) {
      /** @type {{ __rowsTransport: true, rows: unknown[] } & Record<string, unknown>} */
      const envelope = { __rowsTransport: true, rows: rows.map(toTransport) }
      for (const k of IPC_META_KEYS) if (rows[k] !== undefined) envelope[k] = rows[k]
      return envelope
    }
    return rows.map(toTransport)
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto === Object.prototype || proto === null) {
      /** @type {Record<string, unknown>} */
      const out = {}
      for (const k of Object.keys(value)) out[k] = toTransport(/** @type {Record<string, unknown>} */ (value)[k])
      return out
    }
  }
  return value
}
const __ipcMainHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => {
  const wrap = TRANSPORT_ENVELOPE_CHANNELS.has(channel)
  return __ipcMainHandle(channel, async (event, ...args) => {
    const result = await listener(event, ...args)
    return wrap ? toTransport(result) : result
  })
}

// A development terminal (or a parent process) can disappear while Electron is
// still running. Node reports that as an asynchronous EPIPE event on stdout or
// stderr, which a try/catch around console.log cannot intercept. Logging must
// never terminate a POS session, mesh replay, or financial operation.
const brokenPipeHandlerInstalled = Symbol.for('tsa-bonno.broken-pipe-handler-installed')
for (const stream of [process.stdout, process.stderr]) {
  if (!stream) continue
  /** The existing marker is stored directly on the Node streams. */
  const markedStream = /** @type {NodeJS.WriteStream & Partial<Record<typeof brokenPipeHandlerInstalled, unknown>>} */ (stream)
  if (markedStream[brokenPipeHandlerInstalled]) continue
  markedStream[brokenPipeHandlerInstalled] = true
  markedStream.on('error', (error) => {
    // There is no safe output destination once the pipe is closed. Deliberately
    // ignore it rather than allowing Node's unhandled stream error to crash the
    // main process.
    if (error?.code === 'EPIPE') return
  })
}

// Guard synchronous console output errors as well.
for (const method of /** @type {Array<'warn' | 'error' | 'log' | 'info'>} */ (['warn', 'error', 'log', 'info'])) {
  const original = console[method]
  console[method] = (...args) => { try { original(...args) } catch {} }
}
import { state } from './state.js'
import { selectBusinessCrashHistory } from '../shared/tillFirstRun.js'
import { readCache } from './domains/cacheStore.js'
import { createAiOrchestrator, writeAiAuditLog } from './ai/aiOrchestrator.js'
import { buildCapabilitySnapshot, isPosOutletScopedRole, normalizeAppRole } from '../shared/accessControl.js'
import { isCommercialFeatureIncluded } from '../shared/commercialAccess.js'
import { normalizeDayUseReportRow } from '../shared/dayUseReporting.js'
import {
  getEmailConfig,
  normalizeEmailConfigScope,
  saveEmailConfig,
  testEmailConfig,
  sendNotificationEmail,
  sendLicenseEmail,
  sendInvoiceEmail,
  sendPurchaseOrderEmail,
  sendBookingInvoiceEmail,
  sendQuotationEmail,
  sendBookingConfirmationEmail,
  sendBookingCancellationEmail,
  buildSupportTicketEmail,
  buildUpgradeRequestEmail
} from './emailNotifications.js'
import { assertCommandCentralTarget, assertCommandCentralUserTarget, assertMasterAdmin, createActorBoundElevationGate } from './commandCentralAuthorization.js'
import { createLocalLock, releaseLocalLock, createTabLock, releaseTabLock } from './domains/mesh/meshLocks.js'
import {
  connectManualMeshPeer,
  refreshMeshDiscovery
} from './domains/mesh/meshDiscovery.js'
import { getMeshHealthSnapshot } from './domains/mesh/meshState.js'
import {
  normalizePosHardwareSettings,
  openCashDrawer,
  printEscPosReceipt,
  printBarcodeLabels,
  scanNetworkPrinters,
  sendPaymentTerminalTotal as sendPaymentTerminalToDevice,
  getTerminalReservationServiceProvider,
  testPosHardwareDevice
} from './hardware/posHardwareAdapter.js'
import { getProductDefinition, getRuntimeProductId } from '../shared/productIdentity.js'
import { getTillOperatorPolicy, TILL_OPERATOR_MODES } from '../shared/tillOperatorPolicy.js'
import { resolveAuthorizeShiftId } from '../shared/tillAuthorizeShift.js'
import { isBarOnlyMode } from '../shared/propertyTypes.js'
import { cloudCompanySetupRefusal } from '../shared/barLocalCompanySetup.js'
import { LOCAL_BAR_WORKSPACE_DIR } from '../shared/barLocalWorkspace.js'
import { WorkspaceHost } from './workspaceHost.js'
import { registerLocalBarModeDetector } from './barNetworkPolicy.js'
import { createTillOperatorSessionStore, TILL_OPERATOR_SESSION_CODES } from './domains/tillOperatorSession.js'
import { resolveSharedTillHistoryAccess } from './domains/tillOperatorHistory.js'
import { calculatePosFinancialTruth, hasRecordedPosTenderEnvelope } from '../shared/posFinancialTruth.js'
import { buildReportExportRows, escapeSpreadsheetCell, loadCertifiedLocalSalesReport, saveFrozenReportExport, validateReportExportRequest } from '../shared/barLocalPagination.js'
import { summarizeWasteMovements } from '../shared/wasteSummary.js'
import { projectSupportSnapshot } from '../shared/commandCentralIncidents.js'
import { createCommandCentralSupportDraftStore, resolveAuthorizedSupportDraftScope } from './commandCentralSupportDraftStore.js'
import { resolveAuthorizedLeadDraftScope, resolveAuthorizedBroadcastDraftScope, resolveAuthorizedRenewalDraftScope, broadcastDraftScopeKey } from './commandCentralLeadDraftScope.js'
import {
  getBarTradingBackupAutomationStatus,
  configureBarTradingBackupAutomation,
  disableBarTradingBackupAutomation,
  snoozeBarTradingBackupAutomation,
  clearBarTradingBackupAutomationSnooze,
  runBarTradingBackupAutomationOnce,
  evaluateBarTradingBackupAutomationDueAtStartup,
  readBarTradingBackupAutomationTargetForHealth,
  getBarTradingRestoreStagingRoot
} from './domains/barTradingBackupAutomation.js'
import {
  verifyBarTradingPackageAtPath,
  listBarTradingPackages,
  stageBarTradingRestore,
  activateStagedBarTradingRestore
} from './domains/barTradingBackup.js'

// Waste sections for the POS history exports (quantities only, never money).
// The movement ledger has its own completeness: certified sections carry
// detail, anything else is labeled UNAVAILABLE, and operators without the
// stock permission get no waste section at all.
/**
 * @param {{rows: unknown[], source: unknown, complete: boolean} | null | undefined} movementRead
 * @param {boolean} includeWaste
 * @returns {{status: string, items: ReturnType<typeof summarizeWasteMovements>['items'], detail: ReturnType<typeof summarizeWasteMovements>['detail']}}
 * The DB read-status envelope keeps its payload fields unknown; this helper
 * only checks the existing certification flags before passing rows through.
 */
function buildWasteExportSection(movementRead, includeWaste) {
  if (!includeWaste) return { status: 'OMITTED (no stock permission)', items: [], detail: [] }
  if (!movementRead || movementRead.source !== 'server' || movementRead.complete !== true) {
    return { status: `UNAVAILABLE (movement ledger ${movementRead?.source || 'unknown'}, incomplete)`, items: [], detail: [] }
  }
  const summary = summarizeWasteMovements(movementRead?.rows)
  return {
    status: summary.totalEntries ? 'COMPLETE' : 'COMPLETE (no waste recorded)',
    items: summary.items,
    detail: summary.detail
  }
}
import { writePosHistoryExcelArtifact, writePosHistoryJsonArtifact, writePosHistoryPdfArtifact } from './posHistoryExportArtifacts.js'
import { registerBarGuideIpc } from './barGuidesIpc.js'
import { registerBarLocalIpc } from './bar-local/electronRuntime.js'
import { localDesktopUpdateState } from './bar-local/desktopUpdateStatus.js'
import { createLocalDesktopOfferNotifier } from './bar-local/desktopReleaseTransport.js'
import { createProfileStoragePool, startProfileStorageHost, PROFILE_STORAGE_HOST_FLAG } from './bar-local/profileStorage.js'

// A private storage host must stop here: no window, cloud bootstrap or single-instance lock.
if (process.argv.includes(PROFILE_STORAGE_HOST_FLAG)) {
  if (getRuntimeProductId() !== 'hospitality-pos') app.exit(1)
  else startProfileStorageHost({ app, safeStorage })
} else {
const currentDir = dirname(fileURLToPath(import.meta.url))
const BUILD_PRODUCT_ID = getRuntimeProductId()
const BUILD_PRODUCT = getProductDefinition(BUILD_PRODUCT_ID)
const APP_BRAND_NAME = BUILD_PRODUCT.brandName
const APP_WINDOW_TITLE = APP_BRAND_NAME
const APP_EXPORT_PREFIX = 'tsa-bonno'
const INPUT_FOCUS_DEBUG = false
const PRODUCT_LOGO_STEMS = Object.freeze({
  'lodge-camp': 'tsa-bonno-lodgingos',
  hotel: 'tsa-bonno-hotelos',
  'hospitality-pos': 'tsa-bonno-restaurant-bar-os'
})
const APP_LOGO_STEM = PRODUCT_LOGO_STEMS[BUILD_PRODUCT_ID] || 'tsa-bonno-hospitalityos'
// Electron nativeImage does not reliably decode SVG files on Windows. Use the
// generated transparent PNG so splash/window branding cannot resolve empty.
const APP_LOGO_FILENAME = `${APP_LOGO_STEM}-logo-color.png`
const APP_DARK_LOGO_FILENAME = `${APP_LOGO_STEM}-logo-light.png`
/** @type {BrowserWindow | null} */
let activeSplashWindow = null
/** The one persistent application window. Workspace switches reload its renderer. */
/** @type {BrowserWindow | null} */
let persistentMainWindow = null
const sharedTillOperatorSessions = createTillOperatorSessionStore()

/**
 * @param {import('electron').WebContents} webContents
 * @param {unknown} staff Raw auth/database result; fields remain unvalidated.
 * @param {unknown} outletId
 * @param {unknown} shiftId
 * @param {unknown} [policy]
 * @param {unknown} [operatorProof]
 */
function setSharedTillOperatorSession(webContents, staff, outletId, shiftId, policy = null, operatorProof = null) {
  const staffData = /** @type {StartupStaffExpectedData | null | undefined} */ (staff)
  if (!webContents?.id || !staffData?.id) return
  const normalizedPolicy = getTillOperatorPolicy({ operating_profile: { till_operator_policy: policy || {} } })
  return sharedTillOperatorSessions.create({
    webContentsId: webContents.id,
    staffId: staffData.id,
    staffName: staffData.name || staffData.email || 'Till operator',
    outletId,
    shiftId: shiftId || staffData.shift_id || staffData.shiftId || null,
    operatorProof,
    mode: normalizedPolicy.mode,
    inactivityMinutes: normalizedPolicy.inactivityMinutes
  })
}

/** @param {string} filePath @param {unknown} [fallback] @returns {unknown} */
function readStartupJson(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return /** @type {unknown} */ (JSON.parse(fs.readFileSync(filePath, 'utf8')))
  } catch {
    return fallback
  }
}

/** @param {string} userDataDir */
function hasStartupLodgeProfile(userDataDir) {
  const registry = /** @type {StartupProfileRegistryExpectedData | null} */ (readStartupJson(join(userDataDir, 'profiles.json'), null))
  const profiles = registry?.profiles
  return Boolean(registry?.active_lodge_id && Array.isArray(profiles) && profiles.length > 0)
}

/** @param {string} filePath @param {unknown} value */
function writeStartupJson(filePath, value) {
  fs.mkdirSync(dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

/** @param {string} appDataDir @returns {string} */
function getOrCreateLocalDevMeshSecret(appDataDir) {
  const secretPath = join(appDataDir, 'boroko-bookings-local-mesh-secret.json')
  const secretData = /** @type {StartupMeshSettingsExpectedData} */ (readStartupJson(secretPath, {}))
  const existing = String(secretData?.lodge_mesh_secret || '').trim()
  if (existing) return existing

  const secret = crypto.randomUUID() + crypto.randomUUID()
  writeStartupJson(secretPath, {
    lodge_mesh_secret: secret,
    created_at: new Date().toISOString(),
    note: 'Local development mesh secret shared by unpackaged Tsa Bonno desk test instances only.'
  })
  return secret
}

/** @param {string} appDataDir @param {string} devUserDataDir */
function ensureDevDeskMeshSecret(appDataDir, devUserDataDir) {
  try {
    const registry = /** @type {StartupProfileRegistryExpectedData | null} */ (readStartupJson(join(devUserDataDir, 'profiles.json'), null))
    const activeLodgeId = registry?.active_lodge_id
    if (!activeLodgeId) return

    // The value stays unknown so Node retains its native path validation/error behavior.
    // The installed profile registry stores a string lodge id. Preserve the
    // existing path.join coercion/error path if malformed persisted data slips through.
    const settingsPath = join(devUserDataDir, 'boroko-cache', 'profiles', /** @type {string} */ (activeLodgeId), 'settings.json')
    const settings = readStartupJson(settingsPath, null)
    const rows = Array.isArray(settings) ? settings : settings ? [settings] : []
    if (!rows.length) return

    const firstRow = rows[0] || {}
    const settingsData = /** @type {StartupMeshSettingsExpectedData} */ (firstRow)
    if (String(settingsData?.lodge_mesh_secret || '').trim()) return

    rows[0] = {
      .../** @type {object} */ (firstRow),
      lodge_mesh_secret: getOrCreateLocalDevMeshSecret(appDataDir),
      _local_mesh_secret_for_testing: true
    }
    writeStartupJson(settingsPath, rows)
    console.log('[DevDesk] Added shared local development mesh secret to cached settings.')
  } catch (error) {
    console.warn('[DevDesk] Could not prepare local development mesh secret:', /** @type {ErrorMessageReadView} */ (error)?.message || error)
  }
}

/** @param {string} installedUserDataDir @param {string} devUserDataDir */
function seedDevDeskFromInstalledApp(installedUserDataDir, devUserDataDir) {
  try {
    if (!installedUserDataDir || !devUserDataDir || installedUserDataDir === devUserDataDir) return
    if (!fs.existsSync(installedUserDataDir) || hasStartupLodgeProfile(devUserDataDir)) return

    fs.mkdirSync(devUserDataDir, { recursive: true })

    for (const fileName of ['profiles.json', 'lodge-id.json']) {
      const sourcePath = join(installedUserDataDir, fileName)
      const targetPath = join(devUserDataDir, fileName)
      if (fs.existsSync(sourcePath)) fs.copyFileSync(sourcePath, targetPath)
    }

    const sourceProfilesDir = join(installedUserDataDir, 'boroko-cache', 'profiles')
    const targetProfilesDir = join(devUserDataDir, 'boroko-cache', 'profiles')
    if (!fs.existsSync(sourceProfilesDir)) return

    const skippedFiles = new Set([
      'mesh-identity.json',
      'sync-queue.json',
      'sync-failed.json',
      'sync-mesh-quarantine.json',
      'session-nonce.json',
      'renderer-errors.log'
    ])

    fs.cpSync(sourceProfilesDir, targetProfilesDir, {
      recursive: true,
      force: true,
      filter: (sourcePath) => !skippedFiles.has(basename(sourcePath))
    })

    console.log('[DevDesk] Seeded terminal desk profile from installed legacy application data.')
  } catch (error) {
    console.warn('[DevDesk] Could not seed terminal desk profile:', /** @type {ErrorMessageReadView} */ (error)?.message || error)
  }
}

if (process.env.BOROKO_TEST_USER_DATA_DIR) {
  app.setPath('userData', process.env.BOROKO_TEST_USER_DATA_DIR)
} else if (!app.isPackaged) {
  const devDeskName = process.env.BOROKO_DEV_DESK_NAME || `${BUILD_PRODUCT.name} Dev Desk`
  const installedDeskName = process.env.BOROKO_INSTALLED_DESK_NAME || BUILD_PRODUCT.appDataName
  const appDataDir = app.getPath('appData')
  const devUserDataDir = join(appDataDir, devDeskName)
  const installedUserDataDir = join(appDataDir, installedDeskName)
  if (!process.argv.includes('--bar-training')) {
    seedDevDeskFromInstalledApp(installedUserDataDir, devUserDataDir)
    ensureDevDeskMeshSecret(appDataDir, devUserDataDir)
  }
  app.setName(devDeskName)
  app.setPath('userData', devUserDataDir)
}
// Single copy per product only: two copies of the SAME product share the same
// queue files and can erase each other's sales. The lock must be requested
// AFTER the per-product identity above (setName/setPath), otherwise lodge-camp
// and hospitality-pos dev instances share the default identity and the second
// product quits while focusing the first product's window. Packaged builds keep
// distinct appId/userData per product via their installer configs, so Lodge,
// Hotel and Bar can run side by side while same-product doubles still quit.
if (process.argv.includes('--bar-training')) {
  if (BUILD_PRODUCT_ID !== 'hospitality-pos') throw new Error('Practice authority is available only in Bar POS.')
  app.setPath('userData', join(app.getPath('userData'), 'bar-training', 'workspace'))
  app.setName(`${BUILD_PRODUCT.name} — TRAINING`)
}
// The single visible window owns exactly one active business workspace at a
// time. Hospitality POS starts at the neutral chooser; every other product is
// an ordinary cloud application with no local Bar workspace.
const workspaceHost = new WorkspaceHost({ state: BUILD_PRODUCT_ID === 'hospitality-pos' ? 'chooser' : 'cloud' })
/** @type {ReturnType<typeof installBarRendererNetworkGuard> | null} */
let trackBarRendererWindow = null
/**
 * Cloud/Restaurant background work is allowed only while that workspace is
 * active. Other products have no second workspace and stay cloud-active.
 */
function isCloudWorkspaceActive() {
  return BUILD_PRODUCT_ID !== 'hospitality-pos' || workspaceHost.isCloudActive()
}
/** @type {Promise<unknown>|null} */
let cloudWorkspaceStartPromise = null
/** @type {unknown} */
let cloudWorkspaceStartError = null
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    const existing = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed())
    if (!existing) return
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    const handoffFlags = Array.isArray(commandLine) ? commandLine.filter((arg) => typeof arg === 'string' && arg.startsWith('--bar-local-workspace-ready=')) : []
    if (localWorkspaceRendererReady && mainWindowVisible) for (const flag of handoffFlags) void acknowledgeLocalBarWorkspace([flag])
    else for (const flag of handoffFlags) pendingLocalBarHandoffs.add(flag)
  })
}

let localWorkspaceRendererReady = false
let mainWindowVisible = false
const pendingLocalBarHandoffs = new Set()

// CC24 defense-in-depth: preview binding ids with a test-reset execution
// already in flight at this IPC boundary. Membership is taken
// synchronously in the handler's first step, before any await (capability
// checks included), so a double-submitted IPC call can never race the
// domain's synchronous binding consumption. The domain consumption in
// testResetExecution.js remains authoritative for direct domain callers.
const testResetBindingsInFlight = new Set()

/** A local setup handoff is complete only after its dedicated window is visible. */
function acknowledgeLocalBarWorkspace(argv = process.argv) {
  const flag = Array.isArray(argv) ? argv.find((arg) => typeof arg === 'string' && arg.startsWith('--bar-local-workspace-ready=')) : null
  if (!flag) return Promise.resolve(false)
  const value = flag.slice('--bar-local-workspace-ready='.length)
  const match = /^(\d{1,5})\.([a-f0-9]{64})$/.exec(value)
  if (!match) return Promise.resolve(false)
  const port = Number(match[1])
  if (port < 1 || port > 65535) return Promise.resolve(false)
  return fetch(`http://127.0.0.1:${port}/ready/${match[2]}`, {
    method: 'POST',
    signal: AbortSignal.timeout(1500)
  }).then((response) => response.status === 204).catch(() => false)
}

ipcMain.handle('barLocal:rendererReady', () => {
  localWorkspaceRendererReady = true
  if (mainWindowVisible) completeLocalWorkspaceHandoffs()
  return true
})

function completeLocalWorkspaceHandoffs() {
  void acknowledgeLocalBarWorkspace(process.argv)
  const pending = [...pendingLocalBarHandoffs]
  pendingLocalBarHandoffs.clear()
  for (const flag of pending) void acknowledgeLocalBarWorkspace([flag])
}

// -- URL safety guard (used by shell:openExternal and setWindowOpenHandler) ----
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'mailto:'])
/** @param {string} url @returns {boolean} */
function isSafeExternalUrl(url) {
  // Local Bar and the neutral chooser must not launch public web or mail apps.
  if (!isCloudWorkspaceActive()) return false
  try {
    const parsed = new URL(url)
    if (ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return true
    if (parsed.protocol !== 'http:') return false
    return ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  } catch {
    return false
  }
}

/** @param {string} url @returns {boolean} Electron's will-navigate callback supplies a URL string. */
function isAllowedAppNavigation(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:') return true
    if (parsed.protocol === 'about:') return true
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      return parsed.origin === new URL(process.env['ELECTRON_RENDERER_URL']).origin
    }
    return false
  } catch {
    return false
  }
}

/**
 * Electron's dialogs accept an optional parent window. `fromWebContents` can
 * return null after its owning window closes, so use the existing parentless
 * overload in that case. The options, returned promise, and cancellation
 * result remain those of Electron's original dialog call.
 * @param {BrowserWindow | null} parentWindow
 * @param {Electron.SaveDialogOptions} options
 * @returns {Promise<Electron.SaveDialogReturnValue>}
 */
function showSaveDialogForWindow(parentWindow, options) {
  return parentWindow
    ? dialog.showSaveDialog(parentWindow, options)
    : dialog.showSaveDialog(options)
}

/**
 * @param {BrowserWindow | null} parentWindow
 * @param {Electron.OpenDialogOptions} options
 * @returns {Promise<Electron.OpenDialogReturnValue>}
 */
function showOpenDialogForWindow(parentWindow, options) {
  return parentWindow
    ? dialog.showOpenDialog(parentWindow, options)
    : dialog.showOpenDialog(options)
}

/**
 * @param {unknown} payload Renderer-provided fields remain unvalidated.
 */
function appendRendererErrorLog(payload) {
  try {
    const logPath = join(app.getPath('userData'), 'renderer-errors.log')
    const entry = {
      at: new Date().toISOString(),
      // Object spread applies ToObject here; this view models that operation only.
      .../** @type {object} */ (payload),
      lodge_id: state.lodgeId || null
    }
    fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8')
    return { success: true }
  } catch (error) {
    // JSON serialization and Node's filesystem APIs throw Error instances.
    console.error('Renderer error log write failed:', /** @type {Error} */ (error).message)
    return { success: false, error: /** @type {Error} */ (error).message }
  }
}

function getRendererErrorLog(limit = 10, businessOnly = false) {
  try {
    const logPath = join(app.getPath('userData'), 'renderer-errors.log')
    if (!fs.existsSync(logPath)) return []
    const lines = fs.readFileSync(logPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
    const entries = lines.map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { at: null, message: 'Unreadable renderer error entry', raw: line }
      }
    })
    return businessOnly
      ? selectBusinessCrashHistory(entries, state.lodgeId, limit)
      : entries.slice(-Math.max(1, Number(limit) || 10)).reverse()
  } catch (error) {
    // String operations and Node's filesystem APIs throw Error instances.
    console.error('Renderer error log read failed:', /** @type {Error} */ (error).message)
    return []
  }
}

function clearRendererErrorLog() {
  try {
    const logPath = join(app.getPath('userData'), 'renderer-errors.log')
    if (fs.existsSync(logPath)) fs.unlinkSync(logPath)
    return { success: true }
  } catch (error) {
    // Node's filesystem APIs throw Error instances for a failed unlink.
    console.error('Renderer error log clear failed:', /** @type {Error} */ (error).message)
    return { success: false, error: /** @type {Error} */ (error).message }
  }
}

function getAppLogoPath() {
  const packagedPath = join(process.resourcesPath, 'assets', APP_LOGO_FILENAME)
  if (app.isPackaged && fs.existsSync(packagedPath)) return packagedPath

  const devPath = join(app.getAppPath(), 'src', 'main', 'assets', APP_LOGO_FILENAME)
  if (fs.existsSync(devPath)) return devPath

  return null
}

function getAppDarkLogoPath() {
  const packagedPath = join(process.resourcesPath, 'assets', APP_DARK_LOGO_FILENAME)
  if (app.isPackaged && fs.existsSync(packagedPath)) return packagedPath

  const devPath = join(app.getAppPath(), 'src', 'main', 'assets', APP_DARK_LOGO_FILENAME)
  if (fs.existsSync(devPath)) return devPath

  return getAppLogoPath()
}

function createAppLogoNativeImage() {
  try {
    const icoPath = join(process.resourcesPath, 'assets', 'tsa-bonno-icon.ico')
    const devIcoPath = join(app.getAppPath(), 'src', 'main', 'assets', 'tsa-bonno-icon.ico')
    const cwdIcoPath = join(process.cwd(), 'src', 'main', 'assets', 'tsa-bonno-icon.ico')
    const moduleIcoPath = join(fileURLToPath(import.meta.url), '..', 'assets', 'tsa-bonno-icon.ico')

    let logoPath = null
    if (app.isPackaged && fs.existsSync(icoPath)) {
      logoPath = icoPath
    } else if (fs.existsSync(devIcoPath)) {
      logoPath = devIcoPath
    } else if (fs.existsSync(cwdIcoPath)) {
      logoPath = cwdIcoPath
    } else if (fs.existsSync(moduleIcoPath)) {
      logoPath = moduleIcoPath
    } else {
      logoPath = getAppLogoPath()
    }

    if (!logoPath) {
      console.warn('App logo not found in any expected location')
      return null
    }
    const image = nativeImage.createFromPath(logoPath)
    if (image.isEmpty()) {
      console.warn('App logo image loaded but is empty:', logoPath)
      return null
    }
    return image
  } catch (error) {
    console.warn('App logo image load failed:', /** @type {{message?: unknown} | null | undefined} */ (error)?.message || error)
    return null
  }
}

/** @typedef {Omit<import('electron').BrowserWindowConstructorOptions, 'icon'> & { icon: import('electron').NativeImage | undefined }} BrowserWindowOptionsWithExpectedIcon */

/** @param {string} value @param {string} fallback @returns {string} */
function normalizeImportHeader(value, fallback) {
  const cleaned = String(value || '').replace(/\s+/g, ' ').trim()
  return cleaned || fallback
}

/** @typedef {{[key: string]: unknown}} ParsedImportRow */
/** @param {ParsedImportRow[]} rows */
function normalizeParsedImportRows(rows = []) {
  const headerMap = new Map()
  /** @type {string[]} */
  const columns = []
  const normalizedRows = rows.map((row) => {
    /** @type {ParsedImportRow} */
    const next = {}
    Object.entries(row || {}).forEach(([rawKey, value]) => {
      const normalizedKey = normalizeImportHeader(rawKey, '')
      if (!normalizedKey) return
      const count = headerMap.get(normalizedKey) || 0
      const safeKey = count === 0 ? normalizedKey : `${normalizedKey} ${count + 1}`
      headerMap.set(normalizedKey, count + 1)
      if (!columns.includes(safeKey)) columns.push(safeKey)
      next[safeKey] = value
    })
    headerMap.clear()
    return next
  })

  return {
    rows: normalizedRows,
    columns: columns.filter((column) => normalizedRows.some((row) => String(row[column] ?? '').trim() !== ''))
  }
}

/** @typedef {{key: string, label: string, required: boolean}} ImportTemplateField */
/** @param {{type: string, fields: ImportTemplateField[], sample: Record<string, unknown>}} options */
function buildImportTemplateWorkbook({ type, fields, sample }) {
  /** @type {Record<string, unknown>} */
  const headerRow = {}
  fields.forEach((f) => { headerRow[f.label] = '' })

  const dataSheet = XLSX.utils.json_to_sheet([{ ...headerRow, ...sample }])
  dataSheet['!cols'] = fields.map((field) => ({
    wch: Math.max(14, Math.min(28, field.label.length + 4))
  }))
  dataSheet['!autofilter'] = { ref: XLSX.utils.encode_range(XLSX.utils.decode_range(dataSheet['!ref'] || 'A1:A1')) }

  const required = fields.filter((field) => field.required).map((field) => field.label).join(', ') || 'None'
  const readMeRows = [
    [`${APP_BRAND_NAME} Import Template`],
    ['Template type', type],
    ['Use this sheet', 'Import Data'],
    ['Required columns', required],
    ['Row limit', 'Import up to 500 rows at a time. Split larger files before importing.'],
    ['Dates', 'Use YYYY-MM-DD where possible. DD/MM/YYYY is also accepted.'],
    ['Safety', 'Imports create new records only. Existing matches are skipped or reported before saving.'],
    ['Tip', 'Keep the header row unchanged for the fastest auto-mapping.']
  ]
  const readMeSheet = XLSX.utils.aoa_to_sheet(readMeRows)
  readMeSheet['!cols'] = [{ wch: 24 }, { wch: 86 }]

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, dataSheet, 'Import Data')
  XLSX.utils.book_append_sheet(wb, readMeSheet, 'Read Me')
  return wb
}

const PRODUCT_SPLASH_THEMES = Object.freeze({
  'lodge-camp': Object.freeze({
    background: 'linear-gradient(180deg, #0f3d2c 0%, #0c2d23 100%)',
    text: '#ecfdf5',
    title: 'rgba(236, 253, 245, 0.92)',
    subtitle: 'rgba(209, 250, 229, 0.75)',
    status: 'rgba(236, 253, 245, 0.82)',
    track: 'rgba(236, 253, 245, 0.16)',
    trackBorder: 'rgba(236, 253, 245, 0.12)',
    bar: 'linear-gradient(90deg, rgba(52, 211, 153, 0.25), rgba(236, 253, 245, 0.95), rgba(52, 211, 153, 0.25))',
    dot: 'rgba(236, 253, 245, 0.85)'
  }),
  hotel: Object.freeze({
    background: 'linear-gradient(180deg, #241c17 0%, #1a1512 100%)',
    text: '#fffaf5',
    title: 'rgba(255, 250, 245, 0.94)',
    subtitle: 'rgba(231, 184, 150, 0.78)',
    status: 'rgba(255, 250, 245, 0.84)',
    track: 'rgba(255, 250, 245, 0.16)',
    trackBorder: 'rgba(184, 115, 74, 0.35)',
    bar: 'linear-gradient(90deg, rgba(184, 115, 74, 0.25), rgba(255, 250, 245, 0.95), rgba(184, 115, 74, 0.25))',
    dot: '#e7b896'
  }),
  'hospitality-pos': Object.freeze({
    background: 'linear-gradient(180deg, #2f222a 0%, #211920 100%)',
    text: '#fffaf4',
    title: 'rgba(255, 250, 244, 0.94)',
    subtitle: 'rgba(225, 174, 135, 0.8)',
    status: 'rgba(255, 250, 244, 0.84)',
    track: 'rgba(255, 250, 244, 0.16)',
    trackBorder: 'rgba(201, 86, 53, 0.35)',
    bar: 'linear-gradient(90deg, rgba(201, 86, 53, 0.25), rgba(255, 244, 237, 0.95), rgba(201, 86, 53, 0.25))',
    dot: '#e1ae87'
  })
})

function getSplashTheme(productId = BUILD_PRODUCT_ID) {
  return PRODUCT_SPLASH_THEMES[productId] || PRODUCT_SPLASH_THEMES['lodge-camp']
}

function buildSplashHtml(productId = BUILD_PRODUCT_ID) {
  const theme = getSplashTheme(productId)
  const startupMessage = productId === 'hospitality-pos' ? 'Starting the application.' : 'Preparing your workspace.'
  const logoPath = getAppDarkLogoPath()
  const logoMarkup = logoPath
    ? `<img src="data:image/png;base64,${fs.readFileSync(logoPath).toString('base64')}" alt="${escapeHtml(APP_BRAND_NAME)}" />`
    : `<div class="fallback">${escapeHtml(APP_BRAND_NAME)}</div>`

  return `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        html, body {
          width: 100%;
          height: 100%;
          margin: 0;
          background: ${theme.background};
          overflow: hidden;
          font-family: Arial, Helvetica, sans-serif;
        }
        body {
          display: grid;
          place-items: center;
          color: ${theme.text};
          opacity: 0;
          animation: fadeIn 420ms ease-out forwards;
        }
        .card {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 18px;
          padding: 28px 32px;
          animation: lift 700ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
        }
        .logo {
          width: 380px;
          height: 150px;
          display: grid;
          place-items: center;
        }
        .logo img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }
        .fallback {
          font-size: 32px;
          font-weight: 700;
          color: ${theme.text};
        }
        .title {
          font-size: 16px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: ${theme.title};
        }
        .subtitle {
          margin-top: -6px;
          font-size: 13px;
          color: ${theme.subtitle};
        }
        .status {
          width: min(320px, 74vw);
          display: flex;
          flex-direction: column;
          gap: 10px;
          align-items: center;
        }
        .status-text {
          font-size: 12px;
          color: ${theme.status};
        }
        .retry {
          border: 0;
          border-radius: 8px;
          padding: 10px 16px;
          background: ${theme.bar};
          color: ${theme.text};
          font-weight: 700;
          cursor: pointer;
        }
        .progress {
          position: relative;
          width: 100%;
          height: 7px;
          overflow: hidden;
          border-radius: 999px;
          background: ${theme.track};
          box-shadow: inset 0 0 0 1px ${theme.trackBorder};
        }
        .progress::before {
          content: "";
          position: absolute;
          inset: 0 auto 0 0;
          width: 46%;
          border-radius: inherit;
          background: ${theme.bar};
          animation: progressSweep 1.35s ease-in-out infinite;
        }
        .dots {
          display: inline-flex;
          gap: 5px;
          align-items: center;
          height: 12px;
        }
        .dots span {
          width: 6px;
          height: 6px;
          border-radius: 999px;
          background: ${theme.dot};
          animation: pulse 1.1s infinite ease-in-out;
        }
        .dots span:nth-child(2) { animation-delay: 0.15s; }
        .dots span:nth-child(3) { animation-delay: 0.3s; }
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes lift {
          from { transform: translateY(10px) scale(0.985); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes pulse {
          0%, 80%, 100% { transform: translateY(0); opacity: 0.45; }
          40% { transform: translateY(-4px); opacity: 1; }
        }
        @keyframes progressSweep {
          0% { transform: translateX(-110%); }
          100% { transform: translateX(230%); }
        }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="logo">${logoMarkup}</div>
        <div class="title">${escapeHtml(APP_BRAND_NAME)}</div>
        <div class="subtitle">Starting up <span class="dots"><span></span><span></span><span></span></span></div>
        <div class="status" role="status" aria-live="polite">
          <div class="status-text">${escapeHtml(startupMessage)}</div>
          <div class="progress" aria-hidden="true"></div>
          <button class="retry" id="startup-retry" hidden>Restart application</button>
        </div>
      </div>
      <script>document.getElementById('startup-retry')?.addEventListener('click',()=>{location.href='bar-local-retry://restart'})</script>
    </body>
  </html>`
}

function createStartupSplashWindow() {
  if (activeSplashWindow && !activeSplashWindow.isDestroyed()) {
    return activeSplashWindow
  }

  const appIcon = createAppLogoNativeImage() || undefined
  // Keep the historical own `icon` property even when its value is undefined.
  const splashWindow = new BrowserWindow(/** @type {import('electron').BrowserWindowConstructorOptions} */ ({
    width: 420,
    height: 420,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: true,
    frame: false,
    transparent: true,
    show: true,
    skipTaskbar: true,
    alwaysOnTop: false,
    title: `${APP_WINDOW_TITLE} STARTING`,
    icon: appIcon,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  }))

  activeSplashWindow = splashWindow
  splashWindow.once('closed', () => {
    if (activeSplashWindow === splashWindow) activeSplashWindow = null
  })
  splashWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('data:text/html')) return
    event.preventDefault()
    if (url === 'bar-local-retry://restart') {
      app.relaunch()
      app.quit()
    }
  })
  splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildSplashHtml())}`)
  return splashWindow
}

/** Keep a visible native recovery screen when the renderer cannot start. */
/** @param {string} message */
function showStartupProblem(message) {
  const splash = activeSplashWindow && !activeSplashWindow.isDestroyed()
    ? activeSplashWindow
    : createStartupSplashWindow()
  if (splash.isMinimized()) splash.restore()
  splash.show()
  const safeMessage = JSON.stringify(message)
  const update = () => {
    void splash.webContents.executeJavaScript(`(() => { const text=document.querySelector('.status-text'); const retry=document.getElementById('startup-retry'); if(text)text.textContent=${safeMessage}; if(retry)retry.hidden=false })()`).catch(() => {})
  }
  if (splash.webContents.isLoading()) splash.webContents.once('did-finish-load', update)
  else update()
}

/** The scope helper reads this one field from database lookup results; it does not validate or otherwise type the row. */
/** @typedef {{lodge_id?: unknown}} LodgeScopeResourceReadView */
/**
 * @template Resource
 * @template {string} ResourceId
 * @param {string} resourceLabel
 * @param {ResourceId} resourceId
 * @param {(id: ResourceId) => Promise<Resource | null | undefined> | Resource | null | undefined} loader
 * @returns {Promise<Resource | null | undefined>}
 * The supplied database lookup remains the producer; its result stays at its
 * actual type, including unknown, while the existing scope check reads lodge_id.
 */
async function assertResourceBelongsToCurrentLodge(resourceLabel, resourceId, loader) {
  if (!resourceId) throw new Error(`${resourceLabel} id is required`)
  const currentUser = db.getCurrentUser?.()
  if (currentUser?.isMasterAdmin) return null

  const activeProfile = db.getActiveProfile?.()
  const expectedLodgeId = currentUser?.lodge_id || activeProfile?.lodge_id || null
  const resource = await loader(resourceId)

  if (!resource) {
    throw new Error(`${resourceLabel} not found`)
  }

  if (expectedLodgeId && /** @type {LodgeScopeResourceReadView} */ (resource)?.lodge_id && /** @type {LodgeScopeResourceReadView} */ (resource).lodge_id !== expectedLodgeId) {
    throw new Error(`Access denied: ${resourceLabel.toLowerCase()} belongs to another lodge`)
  }

  return resource
}

const MANAGER_MANAGED_STAFF_ROLES = new Set(['cashier', 'supervisor', 'receptionist', 'operations'])

/**
 * Fields read by the existing manager scope policy. The Staff renderer builds
 * this payload; this is only a property-use view and does not validate IPC.
 * @typedef {{ role?: unknown, capability_overrides?: unknown }} ManagerStaffScopePayloadView
 */

/**
 * Fields read from the current actor or the lodge-scoped user lookup.
 * @typedef {{ role?: unknown, isMasterAdmin?: unknown, capability_overrides?: unknown }} ManagerStaffScopeUserView
 */

/**
 * @param {ManagerStaffScopeUserView | null | undefined} actor
 * @param {ManagerStaffScopeUserView | null | undefined} targetUser
 * @param {ManagerStaffScopePayloadView | null | undefined} [payload]
 */
function assertManagerStaffScope(actor, targetUser, payload = {}) {
  if (normalizeAppRole(actor?.role) !== 'manager' || actor?.isMasterAdmin) return
  const currentRole = normalizeAppRole(targetUser?.role || payload?.role || 'receptionist')
  const requestedRole = normalizeAppRole(payload?.role || currentRole)
  if (!MANAGER_MANAGED_STAFF_ROLES.has(currentRole) || !MANAGER_MANAGED_STAFF_ROLES.has(requestedRole)) {
    throw new Error('Managers can manage service-team accounts only. An administrator must assign finance, manager, or owner access.')
  }
  if (payload?.capability_overrides && JSON.stringify(payload.capability_overrides) !== JSON.stringify(targetUser?.capability_overrides || {})) {
    throw new Error('Managers cannot set custom permission exceptions. Ask an administrator to make this access change.')
  }
}

/** @param {unknown} value @param {string} [fallback] @returns {string} */
function slugifyFilenamePart(value, fallback = 'report') {
  return String(value || fallback)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .toLowerCase() || fallback
}

function formatFilenameStamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const pad = /** @param {number} value */ (value) => String(value).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`
}

function buildReportExportFilename({ prefix = APP_EXPORT_PREFIX, reportTitle = 'report', period = '', extension = 'pdf' } = {}) {
  const parts = [
    slugifyFilenamePart(prefix, APP_EXPORT_PREFIX),
    slugifyFilenamePart(reportTitle, 'report'),
    period ? slugifyFilenamePart(period, 'period') : null,
    formatFilenameStamp()
  ].filter(Boolean)
  return `${parts.join('-')}.${extension}`
}

/** @param {{lodgeName?: string, companyName?: string, periodLabel?: string, outletLabel?: string, generatedAt?: string, includeOutlet?: boolean}} input */
function buildWorkbookMetaRows({ lodgeName, companyName, periodLabel, outletLabel, generatedAt, includeOutlet = false }) {
  const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
  const rows = [
    ['Lodge', resolvedLodge]
  ]
  if (companyName && companyName !== resolvedLodge) {
    rows.push(['Company', companyName])
  }
  if (periodLabel) {
    rows.push(['Period', periodLabel])
  }
  if (includeOutlet && outletLabel) {
    rows.push(['Outlet', outletLabel])
  }
  if (generatedAt) {
    rows.push(['Generated', generatedAt])
  }
  rows.push([])
  return rows
}

/** @param {unknown} value @returns {string} */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** @param {unknown} currency @param {unknown} value @returns {string} */
function formatReportMoney(currency, value) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return `${currency} unavailable`
  return `${currency} ${Number(value).toFixed(2)}`
}

function resolveCertifiedPosExportOutletId() {
  const outletFilter = db.getUserPosOutletFilter()
  const user = db.getCurrentUser?.()
  if (isPosOutletScopedRole(user?.role)) {
    if (!Array.isArray(outletFilter) || outletFilter.length !== 1 || !outletFilter[0]) {
      throw new Error('Select exactly one assigned outlet before exporting POS history.')
    }
    return outletFilter[0]
  }
  return Array.isArray(outletFilter) && outletFilter.length === 1 ? outletFilter[0] : null
}

/**
 * The report completeness check reads these expected source-row fields without
 * validating or transforming the row. The view keeps the existing property
 * reads (including their behavior for nullish and primitive values).
 * @param {unknown} [row]
 * @param {string[]} [keys]
 * @returns {number|null}
 */
function recordedReportAmount(row = {}, keys = ['total_cost', 'total', 'amount']) {
  const expectedRow = /** @type {Record<string, unknown> | null | undefined} */ (row)
  for (const key of keys) {
    const raw = expectedRow?.[key]
    if (raw === null || raw === undefined || raw === '') continue
    const value = Number(raw)
    if (Number.isFinite(value)) return value
  }
  return null
}

/** @param {unknown} rows @param {string[]} [amountKeys] @returns {boolean} */
function reportRowsComplete(rows = [], amountKeys = ['total_cost', 'total', 'amount']) {
  return Array.isArray(rows) && rows.every((/** @type {unknown} */ row) => recordedReportAmount(row, amountKeys) !== null)
}

/**
 * @param {unknown} value
 * @param {string} label
 * @param {{rows?: boolean, amountKeys?: string[]}} [options]
 */
function requireCompleteReportRead(value, label, { rows = false, amountKeys } = {}) {
  const expectedValue = /** @type {{_complete?: unknown, complete?: unknown, _source?: unknown, source?: unknown} | null | undefined} */ (value)
  const complete = expectedValue?._complete === true || expectedValue?.complete === true
  const source = expectedValue?._source || expectedValue?.source
  // Report producers supply string source labels; this is only the existing
  // includes() signature view and does not validate or coerce the raw value.
  if (source && !['server', 'server-authoritative'].includes(/** @type {string} */ (source))) throw new Error(`${label} is not server-authoritative.`)
  if (complete !== true) throw new Error(`${label} is incomplete or lacks an explicit server-complete certificate.`)
  if (rows && !reportRowsComplete(value, amountKeys)) throw new Error(`${label} contains rows without recorded amounts.`)
  return value
}

/** @param {number} ms */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * @param {Electron.WebContents} webContents
 * @param {{timeoutMs?: number, minTextLength?: number}} [options]
 */
async function waitForPrintableWebContents(webContents, { timeoutMs = 5000, minTextLength = 1 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const state = await webContents.executeJavaScript(`
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const body = document.body
              const text = body ? body.innerText.replace(/\\s+/g, ' ').trim() : ''
              resolve({
                readyState: document.readyState,
                textLength: text.length,
                scrollHeight: body ? body.scrollHeight : 0,
                childCount: body ? body.children.length : 0
              })
            })
          })
        })
      `, true)
      if (
        state?.readyState !== 'loading' &&
        state?.scrollHeight > 0 &&
        (state?.textLength >= minTextLength || state?.childCount > 0)
      ) {
        return true
      }
    } catch {}
    await delay(150)
  }
  return false
}

/**
 * @param {Electron.WebContents} webContents
 * @param {Electron.WebContentsPrintOptions} [printOptions]
 * @param {{timeoutMs?: number, minTextLength?: number}} [waitOptions]
 */
async function printWebContentsSafely(webContents, printOptions = {}, waitOptions = {}) {
  await waitForPrintableWebContents(webContents, waitOptions)
  await delay(120)
  return await new Promise((resolve) => {
    webContents.print(printOptions, (/** @type {boolean} */ success, /** @type {string} */ failureReason) => {
      resolve(success ? { success: true } : { success: false, error: failureReason || 'Print failed.' })
    })
  })
}

/**
 * @param {Electron.WebContents} webContents
 * @param {Electron.PrintToPDFOptions} [pdfOptions]
 * @param {{timeoutMs?: number, minTextLength?: number}} [waitOptions]
 */
async function printWebContentsToPdfSafely(webContents, pdfOptions = {}, waitOptions = {}) {
  await waitForPrintableWebContents(webContents, waitOptions)
  await delay(120)
  return await webContents.printToPDF(pdfOptions)
}

/** @param {Electron.WebContents} webContents */
async function assertBasicReportPage(webContents) {
  const route = await webContents.executeJavaScript(`
    String(window.location.hash || window.location.pathname || '')
  `, true).catch(() => '')
  if (!route.includes('basic-reports')) {
    throw new Error('Starter PDF and print are only available from the Basic Reports page.')
  }
}

const STARTER_PRINT_OPERATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * @param {string} html
 * @param {Electron.PrintToPDFOptions} [pdfOptions]
 * @param {{timeoutMs?: number, minTextLength?: number}} [waitOptions]
 */
async function renderHtmlToPdfBuffer(html, pdfOptions = {}, waitOptions = {}) {
  const pdfWindow = new BrowserWindow({
    show: false,
    width: 1280,
    height: 1600,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  try {
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    return await printWebContentsToPdfSafely(pdfWindow.webContents, pdfOptions, waitOptions)
  } finally {
    if (!pdfWindow.isDestroyed()) pdfWindow.destroy()
  }
}

const ACCOUNTING_EXPORT_FILE_FORMATS = Object.freeze(['json', 'xlsx', 'csv', 'pdf'])
/** @typedef {'json' | 'xlsx' | 'csv' | 'pdf'} AccountingExportFileFormat */
/**
 * Metadata fields inspected by the certified export artifact path. This is an
 * expected-data view of the server-produced report, not runtime validation.
 * @typedef {{export_id?: unknown, exportId?: unknown, report_run_id?: unknown, reportRunId?: unknown, dataset_hash?: unknown, data_hash?: unknown} | null | undefined} AccountingExportIdentityExpectedData
 */
/** Presentation and serialization fields read from the certified report and lodge settings; leaves remain unknown.
 * The type records the existing serializer's expected source view, not validation of every RPC field.
 * @typedef {NonNullable<Parameters<typeof assertCompleteAccountingExport>[0]> & {lodge_name?: unknown, company_name?: unknown, parameters?: {lodge_id?: unknown} | null, data?: unknown, rows?: unknown, control_totals?: unknown, reconciliations?: unknown, report_type?: unknown, generated_at?: unknown, data_cutoff?: unknown, business_timezone?: unknown, currency?: unknown, schema_version?: unknown, export_version?: unknown}} AccountingExportFileSourceExpectedData
 */
/** Lodge-setting fields used in the export heading; this view does not validate the settings result.
 * @typedef {{lodge_id?: unknown, lodge_name?: unknown, company_name?: unknown} | null | undefined} AccountingExportSettingsExpectedData
 */
/** Fields passed by the export handler to both artifact-registration adapters.
 * @typedef {{artifactType: AccountingExportFileFormat, filePath: string | null, fileHash: string | null, byteCount: number, detailedCompanionPath: string | null, detailedCompanionHash: string | null, artifactError?: unknown}} AccountingArtifactRegistration
 */
const ACCOUNTING_FILE_EXPORT_OPERATIONS = new Set([
  'exportChart',
  'exportLedgerReport',
  'exportAp',
  'exportBank',
  'exportTax',
  'exportBudgets',
  'exportStatements',
  'exportPayrollRegister'
])

/** @param {unknown} result */
function unwrapAccountingExportResponse(result) {
  return (/** @type {{data?: unknown} | null | undefined} */ (result))?.data && typeof (/** @type {{data?: unknown}} */ (result)).data === 'object'
    ? (/** @type {{data?: unknown}} */ (result)).data
    : result
}



/** @param {AccountingExportIdentityExpectedData} source */
function accountingExportIdentity(source) {
  return {
    exportId: source?.export_id || source?.exportId || null,
    reportRunId: source?.report_run_id || source?.reportRunId || null,
    datasetHash: source?.dataset_hash || source?.data_hash || null
  }
}

/** @param {AccountingExportIdentityExpectedData} source @param {AccountingArtifactRegistration} artifact */
async function recordAccountingArtifact(source, artifact) {
  const identity = accountingExportIdentity(source)
  if (identity.exportId) {
    if (typeof db.recordAccountingExportArtifactV3 !== 'function') throw new Error('Server artifact registration is unavailable for this certified export.')
    const result = await db.recordAccountingExportArtifactV3({ exportId: identity.exportId, ...artifact })
    if (result?.success === false || result?.data?.success === false) throw new Error(result?.error || result?.data?.error || 'The server rejected Accounting export artifact registration.')
    return result
  }
  if (identity.reportRunId) {
    if (typeof db.recordReportArtifactResult !== 'function') throw new Error('Server artifact registration is unavailable for this report run.')
    const result = await db.recordReportArtifactResult({ reportRunId: identity.reportRunId, ...artifact })
    if (result?.success === false || result?.data?.success === false) throw new Error(result?.error || result?.data?.error || 'The server rejected Accounting report artifact registration.')
    return result
  }
  throw new Error('The certified export response has no server artifact identity.')
}
/** @param {string} filePath @param {AccountingExportFileFormat} format */
function verifyAccountingExportFile(filePath, format) {
  const saved = fs.statSync(filePath)
  if (!saved.isFile() || saved.size <= 0) throw new Error('The accounting export file was not written or is empty.')
  if (format === 'xlsx') {
    const reopened = XLSX.read(fs.readFileSync(filePath), { type: 'buffer' })
    if (!Array.isArray(reopened.SheetNames) || reopened.SheetNames.length === 0) throw new Error('The accounting XLSX file could not be reopened.')
  } else if (format === 'json') {
    JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } else if (format === 'csv') {
    if (!fs.readFileSync(filePath, 'utf8').trim()) throw new Error('The accounting CSV file could not be reopened.')
  } else if (format === 'pdf') {
    const header = fs.readFileSync(filePath).subarray(0, 4).toString()
    if (header !== '%PDF') throw new Error('The accounting PDF file could not be reopened.')
  }
  return saved
}

/**
 * @typedef {{path: string, value: string}} AccountingExportFlatRow
 * @param {unknown} value
 * @param {string} [path]
 * @param {AccountingExportFlatRow[]} [rows]
 * @returns {AccountingExportFlatRow[]}
 */
function flattenAccountingExportValue(value, path = '', rows = []) {
  if (Array.isArray(value)) {
    if (value.length === 0) rows.push({ path, value: '[]' })
    value.forEach((/** @type {unknown} */ item, /** @type {number} */ index) => flattenAccountingExportValue(item, `${path}[${index}]`, rows))
    return rows
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
    if (keys.length === 0) rows.push({ path, value: '{}' })
    // The existing object guard and Object.keys drive this expected key lookup;
    // payload values remain unknown and are recursively narrowed without validation.
    keys.forEach((key) => flattenAccountingExportValue((/** @type {Record<string, unknown>} */ (value))[key], path ? `${path}.${key}` : key, rows))
    return rows
  }
  rows.push({ path, value: value == null ? '' : String(value) })
  return rows
}

/** @param {AccountingExportFileSourceExpectedData} source */
function accountingExportRows(source) {
  const payload = Object.prototype.hasOwnProperty.call(source, 'data')
    ? source.data
    : Object.prototype.hasOwnProperty.call(source, 'rows')
      ? source.rows
      : source
  const metadata = Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'data'))
  return [
    ...flattenAccountingExportValue(metadata, 'metadata'),
    ...flattenAccountingExportValue(payload, 'data')
  ]
}

/** @param {unknown} value */
function csvCell(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

// Prepayment exports contain operator/customer-controlled ledger text. Prefix
// formula-looking cells so opening the CSV in a spreadsheet cannot execute a
// formula from a name, reference, method, notes, or idempotency value.
/** @param {unknown} value */
function safePrepaymentCsvCell(value) {
  let text = String(value ?? '')
  if (/^[\t\r]/.test(text) || /^[=+\-@]/.test(text)) text = `'${text}`
  return csvCell(text)
}

/**
 * The get_prepayment_export RPC emits to_jsonb(ledger_row) plus customer_name.
 * Values remain unknown because the result is RPC data, not runtime-validated.
 * @typedef {{id: unknown, created_at: unknown, customer_id: unknown, customer_name: unknown, entry_type: unknown, amount: unknown, method: unknown, reference: unknown, notes: unknown, booking_id: unknown, payment_id: unknown, recorded_by: unknown, idempotency_key: unknown}} PrepaymentExportEntryExpectedData
 * @typedef {keyof PrepaymentExportEntryExpectedData} PrepaymentExportColumnKey
 * The get_prepayment_export SQL producer returns this envelope. Its entries
 * and certification fields remain unknown here; the IPC consumer below keeps
 * its existing Array.isArray and strict-true checks as the runtime guards.
 * @typedef {{success?: unknown, error?: unknown, data?: {entries?: unknown, financial_certified?: unknown} | null}} PrepaymentExportResponseExpectedData
 */
/** @type {Array<[PrepaymentExportColumnKey, string]>} */
const PREPAYMENT_EXPORT_COLUMNS = [
  ['id', 'Entry ID'],
  ['created_at', 'Created at'],
  ['customer_id', 'Customer ID'],
  ['customer_name', 'Customer name'],
  ['entry_type', 'Entry type'],
  ['amount', 'Amount'],
  ['method', 'Method'],
  ['reference', 'Reference'],
  ['notes', 'Notes'],
  ['booking_id', 'Booking ID'],
  ['payment_id', 'Payment ID'],
  ['recorded_by', 'Recorded by'],
  ['idempotency_key', 'Operation ID']
]

/** @param {unknown[]} [entries] */
function buildPrepaymentExportCsv(entries = []) {
  const header = PREPAYMENT_EXPORT_COLUMNS.map(([, label]) => csvCell(label)).join(',')
  const rows = entries.map((entry) => PREPAYMENT_EXPORT_COLUMNS.map(([key]) => {
    // Caller has already selected an array from the RPC envelope; this row
    // view preserves direct optional property access without validating fields.
    const value = (/** @type {PrepaymentExportEntryExpectedData|null|undefined} */ (entry))?.[key]
    // Keep numeric amounts machine-readable while treating every ledger text
    // field as hostile spreadsheet input.
    return key === 'amount' ? csvCell(value) : safePrepaymentCsvCell(value)
  }).join(','))
  return `${[header, ...rows].join('\r\n')}\r\n`
}

/** @param {AccountingExportFileSourceExpectedData} source */
function buildAccountingExportCsv(source) {
  const lines = [['record_type', 'path', 'value']]
  const metadataRows = flattenAccountingExportValue(Object.fromEntries(Object.entries(source).filter(([key]) => key !== 'data')), 'metadata')
  const payload = Object.prototype.hasOwnProperty.call(source, 'data') ? source.data : source.rows ?? source
  const dataRows = flattenAccountingExportValue(payload, 'data')
  for (const row of metadataRows) lines.push(['metadata', row.path, row.value])
  for (const row of dataRows) lines.push(['data', row.path, row.value])
  return `${lines.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

/**
 * @param {AccountingExportFileSourceExpectedData} source
 * @param {{fileName?: unknown, companionFilePath?: string|null}} options
 */
function buildAccountingExportPdfHtml(source, { fileName, companionFilePath }) {
  const manifest = source.export_manifest || source.exportManifest || {}
  const controls = source.control_totals || {}
  const reconciliations = source.reconciliations || {}
  const metadata = [
    ['Report type', source.report_type],
    ['Report run', source.report_run_id],
    ['Lodge', source.lodge_name || source.parameters?.lodge_id],
    ['Filters', JSON.stringify(source.parameters || {})],
    ['Generated', source.generated_at],
    ['Data cutoff', source.data_cutoff],
    ['Business timezone', source.business_timezone],
    ['Currency', source.currency],
    ['Row count', accountingExportRowCount(source)],
    ['Dataset hash', source.dataset_hash || source.data_hash],
    ['Completeness', manifest.completeness],
    ['Control totals', JSON.stringify(controls)],
    ['Reconciliations', JSON.stringify(reconciliations)],
    ['Companion detailed file', companionFilePath]
  ]
  const rows = metadata.map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(fileName || 'Accounting export')}</title><style>
    @page{size:A4;margin:16mm}body{font-family:Arial,sans-serif;color:#172033;font-size:12px}h1{font-size:22px;margin:0 0 6px}h2{font-size:14px;margin:22px 0 8px}.notice{padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;margin:16px 0}table{border-collapse:collapse;width:100%}th,td{border:1px solid #dbe3ec;padding:7px;text-align:left;vertical-align:top}th{background:#f8fafc;width:30%}.muted{color:#64748b}</style></head><body>
    <h1>Accounting report summary</h1><div class="muted">${escapeHtml(fileName || '')}</div>
    <div class="notice"><strong>COMPLETE server-authoritative report.</strong> This PDF is a summary. The companion detailed file contains every exported value and must be retained with this PDF.</div>
    <h2>Report identity and controls</h2><table>${rows}</table>
    <p class="muted">Schema: ${escapeHtml(source.schema_version || 'financial-report-v1')} · Export version: ${escapeHtml(source.export_version || '')}</p>
  </body></html>`
}

/**
 * @param {AccountingExportFileSourceExpectedData} source
 * @param {AccountingExportFileFormat} format
 * @param {string|null} [companionFilePath]
 */
function buildAccountingExportEnvelope(source, format, companionFilePath = null) {
  const canonical = JSON.stringify(source)
  return {
    ...source,
    row_count: accountingExportRowCount(source),
    file_format: format,
    file_generated_at: new Date().toISOString(),
    dataset_hash: source.dataset_hash || (source.data_hash ? `sha256:${source.data_hash}` : null),
    companion_file_path: companionFilePath,
    canonical_source_hash: crypto.createHash('sha256').update(canonical).digest('hex')
  }
}

/** @param {string} filePath @param {AccountingExportFileFormat} format @param {AccountingExportFileSourceExpectedData} source @param {string|null} [companionFilePath] */
function writeAccountingExportFile(filePath, format, source, companionFilePath = null) {
  const envelope = buildAccountingExportEnvelope(source, format, companionFilePath)
  if (format === 'json') {
    const bytes = Buffer.from(JSON.stringify(envelope, null, 2), 'utf8')
    fs.writeFileSync(filePath, bytes)
    return { bytes, rowCount: accountingExportRowCount(source) }
  }
  if (format === 'csv') {
    const bytes = Buffer.from(buildAccountingExportCsv(envelope), 'utf8')
    fs.writeFileSync(filePath, bytes)
    return { bytes, rowCount: accountingExportRowCount(source) }
  }
  if (format === 'xlsx') {
    const wb = XLSX.utils.book_new()
    const metadata = flattenAccountingExportValue(Object.fromEntries(Object.entries(envelope).filter(([key]) => key !== 'data')), 'metadata')
    const payload = Object.prototype.hasOwnProperty.call(envelope, 'data') ? envelope.data : envelope.rows ?? envelope
    const dataRows = flattenAccountingExportValue(payload, 'data')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Report metadata', 'Value'],
      ...metadata.map((row) => [row.path, row.value])
    ]), 'Metadata')
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Record type', 'Path', 'Value'],
      ...dataRows.map((row) => ['data', row.path, row.value])
    ]), 'Data')
    const bytes = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    fs.writeFileSync(filePath, bytes)
    return { bytes, rowCount: accountingExportRowCount(source) }
  }
  throw new Error(`Unsupported accounting export format: ${format}`)
}

/**
 * Expected object assembled by the Prepayments receipt producer. IPC fields
 * remain unknown and this view does not validate or coerce them.
 * @typedef {Record<string, unknown>} PrepaymentReceiptExpectedData
 */
/** @param {PrepaymentReceiptExpectedData} [receipt] */
function buildPrepaymentReceiptPdfHtml(receipt = {}) {
  /** @param {unknown} value */
  const money = (value) => {
    if (value === null || value === undefined || value === '') return 'Unavailable'
    const amount = Number(value)
    return Number.isFinite(amount)
      ? `${escapeHtml(receipt.currency || 'P')} ${amount.toFixed(2)}`
      : 'Unavailable'
  }
  const balanceLabel = receipt.balanceState === 'pending'
    ? 'Pending server confirmation'
    : receipt.balanceState === 'unavailable'
      ? 'Unavailable'
      : money(receipt.balance)
  const logo = String(receipt.logo || '').trim()
  const contact = [receipt.phone, receipt.email, receipt.website].filter(Boolean).map(escapeHtml).join(' - ')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #172033; font-family: Arial, Helvetica, sans-serif; font-size: 13px; }
    .page { min-height: 265mm; padding: 4mm; }
    .header { text-align: center; border-bottom: 3px solid #172033; padding-bottom: 18px; }
    .logo { max-width: 190px; max-height: 85px; object-fit: contain; margin: 0 auto 10px; }
    h1 { margin: 0; font-size: 25px; text-transform: uppercase; }
    .muted { color: #64748b; }
    .title { display: flex; justify-content: space-between; margin: 28px 0 18px; }
    .title h2 { margin: 0; font-size: 23px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; padding: 18px; background: #f8fafc; border: 1px solid #dbe3ec; border-radius: 10px; }
    .label { color: #64748b; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }
    .value { margin-top: 5px; font-size: 15px; font-weight: 700; }
    .amount { margin: 22px 0; padding: 24px; text-align: center; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 12px; }
    .amount strong { display: block; margin: 7px 0; color: #047857; font-size: 34px; }
    .warning { margin-top: 24px; padding: 16px; text-align: center; font-weight: 700; color: #92400e; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 10px; }
    .notes { margin-top: 18px; padding: 15px; border: 1px solid #dbe3ec; border-radius: 10px; }
    .footer { margin-top: 55px; border-top: 1px solid #cbd5e1; padding-top: 12px; text-align: center; color: #64748b; font-size: 11px; }
    .provisional { margin-bottom: 14px; padding: 10px; text-align: center; color: #92400e; background: #fffbeb; font-weight: 700; }
  </style></head><body><div class="page">
    ${receipt.provisional ? '<div class="provisional">PROVISIONAL - PENDING SERVER CONFIRMATION</div>' : ''}
    <div class="header">
      ${logo ? `<img class="logo" src="${escapeHtml(logo)}">` : ''}
      <h1>${escapeHtml(receipt.lodgeName || 'Lodge')}</h1>
      ${receipt.companyName && receipt.companyName !== receipt.lodgeName ? `<p>${escapeHtml(receipt.companyName)}</p>` : ''}
      ${receipt.address ? `<p class="muted">${escapeHtml(receipt.address)}</p>` : ''}
      ${contact ? `<p class="muted">${contact}</p>` : ''}
    </div>
    <div class="title"><div><h2>Guest Deposit Receipt</h2><p class="muted">${escapeHtml(receipt.receiptNumber || '')}</p></div>
      <div style="text-align:right"><div class="label">Date issued</div><div class="value">${escapeHtml(new Date(/** Expected receipt date input; this assertion is erased and Date keeps its existing coercion/error behavior. */ /** @type {string | number} */ (receipt.createdAt || Date.now())).toLocaleString('en-BW'))}</div></div></div>
    <div class="grid">
      <div><div class="label">Customer</div><div class="value">${escapeHtml(receipt.customerName || '')}</div></div>
      <div><div class="label">Payment method</div><div class="value">${escapeHtml(String(receipt.method || 'other').replaceAll('_', ' '))}</div></div>
      <div><div class="label">Reference</div><div class="value">${escapeHtml(receipt.reference || '-')}</div></div>
      <div><div class="label">Receipt number</div><div class="value">${escapeHtml(receipt.receiptNumber || '')}</div></div>
    </div>
    <div class="amount"><span>Amount received</span><strong>${money(receipt.amount)}</strong><span>Remaining customer credit: ${balanceLabel}</span></div>
    ${receipt.notes ? `<div class="notes"><div class="label">Notes</div><div class="value">${escapeHtml(receipt.notes)}</div></div>` : ''}
    <div class="warning">This payment is held as customer credit. It does not reserve accommodation or guarantee room availability until a booking is confirmed.</div>
    <div class="footer">Generated by ${escapeHtml(APP_BRAND_NAME)} - ${escapeHtml(receipt.receiptNumber || '')}</div>
  </div></body></html>`
}

/**
 * Purchase-order and supplier rows from getPosPurchaseOrders are read as an
 * expected document view; this does not validate RPC data.
 * @typedef {{description?: unknown, quantity?: unknown, unit_cost?: unknown, total?: unknown}} PurchaseOrderPdfItemExpectedData
 * @typedef {{name?: unknown, contact_person?: unknown, email?: unknown, phone?: unknown}|null} PurchaseOrderPdfSupplierExpectedData
 * @typedef {{id?: unknown, status?: unknown, created_at?: unknown, order_date?: unknown, expected_delivery?: unknown, supplier?: PurchaseOrderPdfSupplierExpectedData, items?: PurchaseOrderPdfItemExpectedData[]|null, total?: unknown, notes?: unknown}} PurchaseOrderPdfExpectedData
 * @typedef {{lodge_name?: unknown, company_name?: unknown}} PurchaseOrderPdfBusinessExpectedData
 * @param {{purchaseOrder?: PurchaseOrderPdfExpectedData|null, business?: PurchaseOrderPdfBusinessExpectedData, currency?: unknown}} input
 */
function buildPurchaseOrderPdfHtml({ purchaseOrder, business = {}, currency = 'P' }) {
  const reference = `PO-${String(purchaseOrder?.id || '').slice(-6).toUpperCase() || 'DRAFT'}`
  const businessName = business.lodge_name || business.company_name || APP_BRAND_NAME
  const supplier = purchaseOrder?.supplier || {}
  // DB projections normally supply date strings; this expected view preserves the existing Date coercion without validating external/cache values.
  const formatDate = (/** @type {unknown} */ value) => value ? new Date(/** @type {string} */ (value)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
  const rows = (purchaseOrder?.items || []).map((/** @type {PurchaseOrderPdfItemExpectedData} */ item) => `<tr><td>${escapeHtml(item.description || 'Stock item')}</td><td class="number">${Number(item.quantity || 0).toFixed(2)}</td><td class="number">${escapeHtml(currency)} ${Number(item.unit_cost || 0).toFixed(2)}</td><td class="number">${escapeHtml(currency)} ${Number(item.total ?? (Number(item.quantity || 0) * Number(item.unit_cost || 0))).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">No stock lines recorded.</td></tr>'
  const isDraft = purchaseOrder?.status === 'draft'
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;color:#30242a;padding:42px;font-size:12px}header{border-bottom:3px solid #d87945;padding-bottom:20px;display:flex;justify-content:space-between}h1{margin:0;font-size:25px}.muted{color:#76636b}.status{display:inline-block;border-radius:12px;padding:5px 10px;background:${isDraft ? '#fff3df' : '#eaf8f0'};font-weight:bold;text-transform:uppercase;font-size:10px}section{margin-top:25px}table{width:100%;border-collapse:collapse;margin-top:12px}th{background:#35242c;color:#fff;text-align:left;padding:10px;font-size:10px;text-transform:uppercase}td{padding:10px;border-bottom:1px solid #eadedb}.number{text-align:right}.total{margin-top:16px;margin-left:auto;width:280px;border-top:2px solid #35242c;padding-top:10px;font-weight:bold;font-size:16px;text-align:right}.footer{position:fixed;bottom:28px;color:#8b777e;font-size:10px}.draft{margin-top:18px;border:1px solid #efd09e;background:#fff3df;padding:10px;color:#794017}</style></head><body><header><div><h1>${escapeHtml(businessName)}</h1><p class="muted">Purchase order ${escapeHtml(reference)}</p></div><div style="text-align:right"><span class="status">${escapeHtml(purchaseOrder?.status || 'draft')}</span><p class="muted">Issued ${escapeHtml(formatDate(purchaseOrder?.created_at || purchaseOrder?.order_date))}</p></div></header>${isDraft ? '<p class="draft">Draft only — do not treat this as an approved supplier order.</p>' : ''}<section><strong>Supplier</strong><p>${escapeHtml(supplier.name || 'Supplier not recorded')}<br>${escapeHtml(supplier.contact_person || '')}${supplier.email ? `<br>${escapeHtml(supplier.email)}` : ''}${supplier.phone ? `<br>${escapeHtml(supplier.phone)}` : ''}</p></section><section><strong>Order lines</strong><table><thead><tr><th>Description</th><th class="number">Quantity</th><th class="number">Unit cost</th><th class="number">Line total</th></tr></thead><tbody>${rows}</tbody></table><div class="total">Total: ${escapeHtml(currency)} ${Number(purchaseOrder?.total || 0).toFixed(2)}</div></section>${purchaseOrder?.expected_delivery ? `<section><strong>Expected delivery</strong><p>${escapeHtml(formatDate(purchaseOrder.expected_delivery))}</p></section>` : ''}${purchaseOrder?.notes ? `<section><strong>Notes</strong><p>${escapeHtml(purchaseOrder.notes)}</p></section>` : ''}<p class="footer">Generated by ${escapeHtml(APP_BRAND_NAME)} · ${escapeHtml(reference)}</p></body></html>`
}

/**
 * Expected result of the shared commercial-document builder used by the
 * renderer and subscription-request domain. This is an IPC expected-data view;
 * it does not validate the renderer payload at runtime.
 * @typedef {Record<string, unknown>} SubscriptionDocumentObjectReadView
 * @typedef {Record<string, unknown> & {
 *   document_type?: unknown, document_number?: unknown, issued_at?: unknown,
 *   customer?: SubscriptionDocumentObjectReadView | null,
 *   package?: SubscriptionDocumentObjectReadView | null,
 *   pricing?: SubscriptionDocumentObjectReadView | null,
 *   totals?: SubscriptionDocumentObjectReadView | null,
 *   notes?: unknown, payment_instructions?: unknown
 * }} SubscriptionDocumentExpectedData
 * @param {SubscriptionDocumentExpectedData} [documentPayload]
 */
function buildSubscriptionRequestDocumentPdfHtml(documentPayload = {}) {
  const customer = documentPayload.customer || {}
  const packageInfo = documentPayload.package || {}
  const pricing = documentPayload.pricing || {}
  const totals = documentPayload.totals || {}
  const addons = Array.isArray(packageInfo.requested_addons) ? packageInfo.requested_addons : []
  const documentType = documentPayload.document_type === 'invoice' ? 'Pro-forma Invoice' : 'Subscription Quote'
  /** @param {unknown} value */
  const money = (value) => `${escapeHtml(totals.currency || 'P')} ${Number(value || 0).toFixed(2)}`
  const addonList = addons.length
    ? addons.map((addon) => `<li>${escapeHtml(String(addon).replaceAll('_', ' '))}</li>`).join('')
    : '<li>No add-ons selected</li>'
  const lineItems = Array.isArray(pricing.lines) ? pricing.lines : []
  const lineRows = lineItems.length
    ? lineItems.map((line) => `<tr>
        <td>${escapeHtml(line.label || line.key || 'Commercial item')}</td>
        <td>${escapeHtml(String(line.billing_basis || 'commercial').replaceAll('_', ' '))}</td>
        <td class="number">${money(line.amount_due_now)}</td>
        <td class="number">${money(line.recurring_amount)}</td>
      </tr>`).join('')
    : `<tr><td>${escapeHtml(packageInfo.package_name || packageInfo.requested_plan || 'Subscription package')}</td><td>Commercial package</td><td class="number">${money(totals.total_due_now)}</td><td class="number">${money(totals.recurring_amount)}</td></tr>`

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm; }
    * { box-sizing: border-box; }
    body { margin: 0; color: #172033; font-family: Arial, Helvetica, sans-serif; font-size: 13px; }
    .page { min-height: 265mm; padding: 4mm; }
    .header { display: flex; justify-content: space-between; gap: 24px; border-bottom: 3px solid #172033; padding-bottom: 18px; }
    h1 { margin: 0; font-size: 24px; text-transform: uppercase; }
    h2 { margin: 22px 0 10px; font-size: 15px; text-transform: uppercase; letter-spacing: .06em; color: #334155; }
    .muted { color: #64748b; }
    .docno { text-align: right; font-weight: 700; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 18px; }
    .box { border: 1px solid #dbe3ec; border-radius: 10px; padding: 14px; background: #f8fafc; }
    .label { color: #64748b; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }
    .value { margin-top: 5px; font-size: 15px; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    th, td { padding: 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
    th { background: #f1f5f9; color: #475569; font-size: 11px; text-transform: uppercase; }
    .number { text-align: right; white-space: nowrap; }
    .total { margin-top: 22px; padding: 18px; border-radius: 12px; background: #ecfdf5; border: 1px solid #a7f3d0; text-align: right; }
    .total strong { display: block; color: #047857; font-size: 30px; }
    .warning { margin-top: 24px; padding: 14px; color: #92400e; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 10px; font-weight: 700; }
    .footer { margin-top: 55px; border-top: 1px solid #cbd5e1; padding-top: 12px; text-align: center; color: #64748b; font-size: 11px; }
  </style></head><body><div class="page">
    <div class="header">
      <div>
        <h1>${escapeHtml(APP_BRAND_NAME)}</h1>
        <p class="muted">Hospitality operating system package request</p>
      </div>
      <div class="docno">
        <div>${escapeHtml(documentType)}</div>
        <div class="muted">${escapeHtml(documentPayload.document_number || '')}</div>
        <div class="muted">${escapeHtml(new Date(/* Expected-data assertion for Date's type signature only; no runtime validation or coercion change. */ /** @type {string | number | Date} */ (documentPayload.issued_at || Date.now())).toLocaleString('en-BW'))}</div>
      </div>
    </div>
    <div class="grid">
      <div class="box">
        <div class="label">Customer</div>
        <div class="value">${escapeHtml(customer.property_name || customer.company_name || 'Prospect')}</div>
        <p class="muted">${escapeHtml(customer.contact_name || '')}</p>
        <p class="muted">${escapeHtml(customer.contact_email || customer.contact_phone || '')}</p>
      </div>
      <div class="box">
        <div class="label">Requested Package</div>
        <div class="value">${escapeHtml(packageInfo.requested_plan || 'Starter')}</div>
        <p class="muted">${escapeHtml(String(packageInfo.room_count || '-'))} rooms, ${escapeHtml(String(packageInfo.user_count || '-'))} users</p>
      </div>
    </div>
    <h2>Itemised Commercial Charges</h2>
    <table>
      <thead><tr><th>Item</th><th>Billing basis</th><th class="number">Due now</th><th class="number">Annual renewal</th></tr></thead>
      <tbody>${lineRows}</tbody>
    </table>
    <p class="muted">“Due now” follows the product’s pricing policy. Bar POS annual bundles include their first annual term; annual renewal shows recurring annual amounts and one-time charges do not recur.</p>
    <h2>Selected Add-ons</h2>
    <div class="box"><ul>${addonList}</ul></div>
    <div class="total"><span>Total due now</span><strong>${money(totals.total_due_now)}</strong></div>
    <div class="warning">${escapeHtml(documentPayload.notes || 'Final pricing must be confirmed by Tsa Bonno before payment activation.')}</div>
    ${documentPayload.payment_instructions ? `<div class="box" style="margin-top:18px"><div class="label">Payment instructions</div><p>${escapeHtml(documentPayload.payment_instructions)}</p></div>` : ''}
    <div class="footer">Generated by ${escapeHtml(APP_BRAND_NAME)} Command Central - ${escapeHtml(documentPayload.document_number || '')}</div>
  </div></body></html>`
}

/**
 * Render the result of the existing report loader and the supplemental reads
 * already selected by the export handler. The report row view is the SQL/RPC
 * producer contract; it does not validate the returned JSON at runtime.
 * @typedef {Awaited<ReturnType<typeof db.loadDetailedReportData>>} DetailedReportData
 * @typedef {Awaited<ReturnType<typeof db.computeReconciliation>>} DetailedReportReconciliation
 * @typedef {{
 *   revenue?: Awaited<ReturnType<typeof db.getRevenueReport>> | null,
 *   occupancy?: Awaited<ReturnType<typeof db.getOccupancyReport>>,
 *   profitability?: Awaited<ReturnType<typeof db.getRoomProfitabilityReport>>,
 *   expenses?: Awaited<ReturnType<typeof db.getExpenses>>,
 *   maintenanceRows?: Awaited<ReturnType<typeof db.getMaintenanceRowsForPeriod>>,
 *   posOrders?: Awaited<ReturnType<typeof db.getPosOrders>>,
 *   posRevenue?: Awaited<ReturnType<typeof db.getPosRevenueSummary>> | null,
  *   inventoryPurchases?: unknown[],
  *   supplyPurchases?: unknown[],
 *   profitLoss?: Awaited<ReturnType<typeof db.getProfitLoss>> | null,
 *   credits?: Awaited<ReturnType<typeof db.getCustomerCreditSummary>>
 * }} DetailedReportSupplementalData
 * @typedef {Record<string, unknown> & {pos_order_items?: {length?: unknown} | null, items?: {length?: unknown} | null}} DetailedReportPosOrderExpectedView
 * Expected request projection sent by the existing renderer export controls.
 * This type does not validate Electron IPC input at runtime.
 * @typedef {{startDate?: string, endDate?: string, currency?: string, lodgeName?: string, companyName?: string, outletLabel?: string, activeTab?: string, reportType?: string}} DetailedReportExportPayload
 * @typedef {Record<string, unknown> & {amount: unknown}} DetailedExportExpenseReadView
 * @typedef {Record<string, unknown> & {total_cost: unknown}} DetailedExportMaintenanceReadView
 * @typedef {Record<string, unknown> & {total_cost: unknown, inventory_items?: (Record<string, unknown> & {name?: unknown, category?: unknown, outlet_id?: unknown}) | null, supply_items?: (Record<string, unknown> & {name?: unknown}) | null}} DetailedExportPurchaseReadView
 * Purchase date view for the existing detail-export filter; SQL date values are strings and offline writers preserve the supplied value. Cache rows remain unvalidated.
 * @typedef {{date: string | number}} DetailedReportPurchaseDateReadView
 * @typedef {Record<string, unknown> & {source: string, total?: number, purchases?: DetailedExportPurchaseReadView[], by_category?: Record<string, number>}} DetailedExportSpendReadView
 * @typedef {Record<string, unknown> & {name?: unknown, qty?: unknown, revenue: unknown, cost?: unknown, margin?: unknown}} DetailedExportTopItemReadView
 * @typedef {{date: string, total: unknown}} DetailedExportDailyReadView
 * @typedef {Record<string, unknown> & {
 *   bookingRevenue: number, regularRevenue: number, eventRevenue: number, retainedRevenue: number,
 *   posRevenue: number, conferenceRevenue: number, poolRevenue: number, totalRevenue: number,
 *   vatAmount: number, netRevenue: number, totalBookings: number, avgBookingValue: number,
 *   refundsIssued: number, outstandingAmount: number, totalExpenses: number,
 *   invCosts: number, supCosts: number, maintenanceCosts: number, totalCosts: number,
 *   grossProfit: number, grossMarginPct: number, bookingPaymentByMethod: Record<string, unknown>,
 *   vatEnabled?: boolean, vatRate?: number, expByCategory?: Record<string, number>
 * }} DetailedExportProfitLossReadView
 * @typedef {Record<string, unknown> & {balance: unknown}} DetailedExportCreditReadView
 * XLSX.read failures and the local missing-sheet assertion throw Error objects;
 * this view only describes the existing optional message.includes check.
 * @typedef {{message?: string|null}} DetailedExportVerificationErrorReadView
 * The existing POS revenue reader normalizes its local projection and certified
 * export rows to numeric totals; this consumer view does not validate its RPC/cache data.
 * @typedef {{total_revenue?: number, total_orders?: number, avg_order?: number, gross_revenue?: number, discount_total?: number, returns_total?: number, tax_total?: number, tip_total?: number, by_payment?: Record<string, number>, by_cashier?: Record<string, number>, top_items?: Array<{name?: unknown, qty?: unknown, revenue?: number, margin?: unknown}>, daily?: Array<{date?: unknown, total?: number}>}} DetailedExportPosRevenueReadView
 * Occupancy rows combine the selected rooms projection with values computed by
 * reports.js; this view describes expected producer fields and does not validate
 * the RPC/cache rows carried through that helper.
 * @typedef {{room_number?: string | null, room_type?: string | null, rate_per_night?: number | string | null, occupied_nights: number, occupancy_rate: number, actual_revenue: number | string, has_event: boolean}} DetailedExportOccupancyExpectedRow
 * Profitability metrics are SQL numeric JSON values or numbers computed by the
 * local reports.js projection. This expected-data view does not validate RPC/cache JSON.
 * @typedef {{room_number?: string | null, occupancy_rate: number, revenue: number, supply_cost: number, maintenance_cost: number, running_cost: number, contribution: number, margin_pct: number}} DetailedExportRoomProfitabilityExpectedRow
 * @param {{lodgeName: unknown, companyName: unknown, reportType: string, startDate: unknown, endDate: unknown, currency: unknown, generatedAt: unknown, data: DetailedReportData, reconciliation: DetailedReportReconciliation, outletLabel: unknown, extraData?: DetailedReportSupplementalData}} input
 * @returns {string}
 */
function buildDetailedReportPdfHtml({ lodgeName, companyName, reportType, startDate, endDate, currency, generatedAt, data, reconciliation, outletLabel, extraData = {} }) {
  const sym = currency || 'P'
  /** @type {Record<string, unknown>} The source object retains ordinary inherited-key lookup behavior. */
  const titleByReport = {
    bookings: 'Booking Register Report',
    payments: 'Payment Transactions Report',
    outstanding: 'Outstanding Balances Report',
    cancelled: 'Cancelled Bookings Report',
    refunds: 'Refunds Report',
    quotations: 'Quotations Report',
    invoices: 'Invoice Register Report',
    exceptions: 'Financial Exceptions Report',
    reconciliation: 'Reconciliation Controls Report',
    expenses: 'Expenses Report',
    pos: 'POS Sales Report',
    costs: 'Stock Costs Report',
    pl: 'Profit & Loss Statement'
  }
  const title = titleByReport[reportType] || 'Detailed Report'

  /** @param {unknown} v */
  function money(v) { return formatReportMoney(sym, v) }

  /** @param {string[]} headers @param {unknown[][]} rows */
  /** @param {string[]} headers @param {unknown[][]} rows */
  function table(headers, rows) {
    const ths = headers.map((h) => `<th style="padding:6px 10px;text-align:left;border-bottom:2px solid #333;font-size:11px;white-space:nowrap;background:#f8fafc">${escapeHtml(h)}</th>`).join('')
    const trs = rows.map((row) => {
      const tds = row.map((cell, i) => {
        const isMoney = typeof cell === 'number'
        return `<td style="padding:5px 10px;border-bottom:1px solid #e2e8f0;font-size:11px;${isMoney ? 'text-align:right;font-variant-numeric:tabular-nums' : ''}">${isMoney ? money(cell) : escapeHtml(String(cell ?? ''))}</td>`
      }).join('')
      return `<tr>${tds}</tr>`
    }).join('')
    return `<table style="width:100%;border-collapse:collapse;margin:16px 0;font-family:system-ui,sans-serif"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`
  }

  let bodyContent = ''

  /** @param {string} label @param {unknown} value @param {unknown} [sub] @param {string} [color] */
  function summaryCard(label, value, sub, color) {
    const bg = color || '#f8fafc'
    return `<div style="flex:1;min-width:140px;padding:10px 14px;background:${bg};border:1px solid #e2e8f0;border-radius:6px">
      <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">${escapeHtml(label)}</div>
      <div style="font-size:16px;font-weight:700;color:#1e293b">${escapeHtml(String(value))}</div>
      ${sub ? `<div style="font-size:9px;color:#94a3b8;margin-top:2px">${escapeHtml(String(sub))}</div>` : ''}
    </div>`
  }

  // Report Info Header
  bodyContent += `
    <div style="margin-bottom:24px;padding-bottom:12px;border-bottom:2px solid #166534">
      <h1 style="font-size:18px;font-weight:700;color:#166534;margin:0">${escapeHtml(title)}</h1>
      <p style="font-size:12px;color:#666;margin:4px 0 0">${escapeHtml(lodgeName)}${companyName ? ' - ' + escapeHtml(companyName) : ''}</p>
      <p style="font-size:11px;color:#888;margin:4px 0 0">Period: ${escapeHtml(startDate)} to ${escapeHtml(endDate)}</p>
      ${outletLabel ? `<p style="font-size:11px;color:#888;margin:2px 0 0">Outlet: ${escapeHtml(outletLabel)}</p>` : ''}
      <p style="font-size:10px;color:#999;margin:4px 0 0">Generated: ${escapeHtml(generatedAt)} | Currency: ${escapeHtml(sym)} | Data: Server-authoritative</p>
    </div>`

  // Date Basis
  /** @type {Record<string, unknown>} The source object retains ordinary inherited-key lookup behavior. */
  const DATE_BASIS = {
    bookings: 'Booking check-in date within the selected period.',
    payments: 'Payment paid_at timestamp within the selected period.',
    cancelled: 'Booking cancelled_at timestamp within the selected period.',
    refunds: 'Refund approval created_at timestamp within the selected period.',
    outstanding: 'Current snapshot, limited by booking check-in period rule.',
    quotations: 'Quotation created_at timestamp within the selected period.',
    invoices: 'Invoice issued_at timestamp within the selected period.',
    exceptions: 'Detected across the selected period.',
    reconciliation: 'Summary of financial totals across the selected period.',
    expenses: 'Expense date within the selected period.',
    pos: 'POS order completion timestamp within the selected period.',
    costs: 'Purchase date within the selected period.',
    pl: 'Profit & Loss for the selected period.'
  }
  if (DATE_BASIS[reportType]) {
    bodyContent += `<p style="font-size:10px;color:#555;margin:0 0 16px;font-style:italic">Date basis: ${escapeHtml(DATE_BASIS[reportType])}</p>`
  }

  // Report-specific content
  if (reportType === 'bookings') {
    const bookings = data.bookings
    const rev = extraData.revenue || {}
    // Narrow the two report helper projections at this consumer; the casts do
    // not validate the underlying cache or RPC data.
    const occ = /** @type {DetailedExportOccupancyExpectedRow[]} */ (extraData.occupancy || [])
    const profit = /** @type {DetailedExportRoomProfitabilityExpectedRow[]} */ (extraData.profitability || [])

    // -- Compute from booking rows (fallback to revenue RPC) ----------------
    const totalRevenue = rev.total_revenue ?? bookings.reduce((s, b) => s + Number(b.gross_total || 0), 0)
    const totalPaid = rev.paid_revenue ?? bookings.reduce((s, b) => s + Number(b.lifetime_amount_paid || 0), 0)
    const totalOutstanding = rev.outstanding_amount ?? bookings.reduce((s, b) => s + Number(b.balance_due || 0), 0)
    const totalBookings = rev.total_bookings ?? bookings.length
    const avgBookingValue = rev.avg_booking_value ?? (totalBookings > 0 ? totalRevenue / totalBookings : 0)
    const confirmedCount = rev.confirmed_count ?? bookings.filter((b) => b.booking_status === 'confirmed').length
    const checkedInCount = rev.checked_in_count ?? bookings.filter((b) => b.booking_status === 'checked_in').length
    const checkedOutCount = rev.checked_out_count ?? bookings.filter((b) => b.booking_status === 'checked_out').length
    const cancelledCount = rev.cancelled_count ?? bookings.filter((b) => b.booking_status === 'cancelled').length
    const totalBookingCount = confirmedCount + checkedInCount + checkedOutCount + cancelledCount
    const paidCount = rev.paid_count ?? bookings.filter((b) => b.payment_status === 'paid').length
    const partialCount = rev.partial_count ?? bookings.filter((b) => b.payment_status === 'partial').length
    const unpaidCount = rev.unpaid_count ?? bookings.filter((b) => !b.payment_status || b.payment_status === 'unpaid').length
    const grossCollected = rev.gross_collected ?? 0
    const refundsIssued = rev.refunds_issued ?? 0
    const retainedRevenue = rev.retained_revenue ?? 0
    const bookingPaymentByMethod = rev.booking_payment_by_method || {}
    const eventCount = rev.event_count ?? bookings.filter((b) => b.booking_type === 'event').length
    const eventBookings = rev.event_bookings ?? []
    const eventRevenue = rev.event_revenue ?? bookings.filter((b) => b.booking_type === 'event').reduce((s, b) => s + Number(b.gross_total || 0), 0)
    const vatEnabled = rev.vat_enabled ?? false
    const vatRate = rev.vat_rate
    const vatAmount = rev.vat_amount ?? 0
    const netRevenue = rev.net_revenue ?? (totalRevenue - vatAmount)

    // -- Occupancy totals ----------------------------------------------------
    const totalOccupiedNights = occ.reduce((s, r) => s + Number(r.occupied_nights || 0), 0)
    const avgOccupancy = occ.length > 0 ? Math.round(occ.reduce((s, r) => s + Number(r.occupancy_rate || 0), 0) / occ.length) : 0
    // The IPC gate requires nonempty dates but does not validate their runtime
    // types. These expected-data assertions only satisfy Date's overload; they
    // preserve the existing Date construction and numeric coercion behavior.
    const totalNights = Math.max(1, Math.round((Number(new Date(/** @type {string | number | Date} */ (endDate))) - Number(new Date(/** @type {string | number | Date} */ (startDate)))) / 86400000) + 1)

    /** @param {string} label @param {number} count @param {number} total @param {string} color */
    function statusRow(label, count, total, color) {
      const pct = total > 0 ? Math.round((count / total) * 100) : 0
      return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <span style="width:80px;font-size:11px;color:#64748b">${escapeHtml(label)}</span>
        <div style="flex:1;height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden">
          <div style="height:8px;width:${pct}%;background:${color};border-radius:4px"></div>
        </div>
        <span style="width:28px;text-align:right;font-size:11px;font-weight:600;color:#334155">${count}</span>
        <span style="width:32px;text-align:right;font-size:10px;color:#94a3b8">${pct}%</span>
      </div>`
    }

    // -- 1. Revenue Summary (6 cards) ---------------------------------------
    bodyContent += `
      <div style="margin:0 0 16px">
        <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">Revenue Summary</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          ${summaryCard('Total Revenue', `${sym} ${totalRevenue.toFixed(2)}`, `${totalBookings} bookings`)}
          ${summaryCard('Total Bookings', totalBookings, `${eventCount > 0 ? eventCount + ' events, ' : ''}${totalBookings - eventCount} rooms`)}
          ${summaryCard('Avg Booking Value', `${sym} ${avgBookingValue.toFixed(2)}`)}
          ${summaryCard('Avg Occupancy', `${avgOccupancy}%`, `${totalOccupiedNights} occupied nights / ${totalNights} total`)}
          ${summaryCard('Net Cash Collected', `${sym} ${totalPaid.toFixed(2)}`, `Refunds ${sym} ${refundsIssued.toFixed(2)} - kept ${sym} ${retainedRevenue.toFixed(2)}`)}
          ${summaryCard('Outstanding', `${sym} ${totalOutstanding.toFixed(2)}`, `${unpaidCount + partialCount} booking${(unpaidCount + partialCount) === 1 ? '' : 's'} still open`, totalOutstanding > 0 ? '#fff5f5' : '#f8fafc')}
        </div>
      </div>`

    // -- 2. VAT Breakdown ----------------------------------------------------
    if (vatEnabled) {
      const vatLabel = vatRate ? `VAT (${vatRate}% inclusive)` : 'VAT (mixed historical rates)'
      bodyContent += `
        <div style="margin:0 0 16px;padding:10px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px">
          <div style="display:flex;flex-wrap:wrap;gap:16px;font-size:12px">
            <span style="color:#92400e;font-weight:600">${escapeHtml(vatLabel)}</span>
            <span style="color:#475569">Gross: <b style="color:#1e293b">${sym} ${totalRevenue.toFixed(2)}</b></span>
            <span style="color:#475569">VAT portion: <b style="color:#92400e">${sym} ${vatAmount.toFixed(2)}</b></span>
            <span style="color:#475569">Net (excl. VAT): <b style="color:#1e293b">${sym} ${netRevenue.toFixed(2)}</b></span>
          </div>
        </div>`
    }

    // -- 3. Booking Status Breakdown -----------------------------------------
    bodyContent += `
      <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
        <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">Booking Status Breakdown</h2>
        ${statusRow('Confirmed', confirmedCount, totalBookingCount, '#3b82f6')}
        ${statusRow('Checked In', checkedInCount, totalBookingCount, '#22c55e')}
        ${statusRow('Checked Out', checkedOutCount, totalBookingCount, '#9ca3af')}
        ${statusRow('Cancelled', cancelledCount, totalBookingCount, '#f87171')}
      </div>`

    // -- 4. Cash Movement & Open Balances ------------------------------------
    bodyContent += `
      <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
        <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">Cash Movement & Open Balances</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          ${summaryCard('Net Cash', `${sym} ${totalPaid.toFixed(2)}`, '', '#ecfdf5')}
          ${summaryCard('Gross Receipts', `${sym} ${grossCollected.toFixed(2)}`)}
          ${summaryCard('Refunds', `${sym} ${refundsIssued.toFixed(2)}`, '', '#fff5f5')}
          ${summaryCard('Fees Kept from Refunds', `${sym} ${retainedRevenue.toFixed(2)}`, '', '#fffbeb')}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          ${summaryCard('Paid', paidCount, '', '#f0fdf4')}
          ${summaryCard('Partial', partialCount, '', '#fefce8')}
          ${summaryCard('Unpaid', unpaidCount, '', '#fff5f5')}
        </div>
        <p style="font-size:9px;color:#94a3b8;margin:8px 0 0">Revenue is based on booked stay value for this period. Cash movement is based on payment events recorded during this period, and fees kept from refunds are shown separately.</p>
      </div>`

    // -- 5. Booking Payment Methods ------------------------------------------
    if (Object.keys(bookingPaymentByMethod).length > 0) {
      const sortedMethods = Object.entries(bookingPaymentByMethod).sort(([, a], [, b]) => Number(b || 0) - Number(a || 0))
      let methodRows = ''
      for (const [method, amount] of sortedMethods) {
        const pct = grossCollected > 0 ? (Number(amount || 0) / grossCollected) * 100 : 0
        methodRows += `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
          <span style="width:100px;font-size:11px;color:#475569">${escapeHtml(method)}</span>
          <div style="flex:1;height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden">
            <div style="height:8px;width:${Math.max(2, pct)}%;background:#10b981;border-radius:4px"></div>
          </div>
          <span style="width:90px;text-align:right;font-size:11px;font-weight:600;color:#1e293b">${sym} ${Number(amount || 0).toFixed(2)}</span>
          <span style="width:32px;text-align:right;font-size:10px;color:#94a3b8">${Math.round(pct)}%</span>
        </div>`
      }
      bodyContent += `
        <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
          <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 4px">Booking Payment Methods</h2>
          <p style="font-size:10px;color:#94a3b8;margin:0 0 10px">How booking money was collected across the selected period.</p>
          ${methodRows}
        </div>`
    }

    // -- 6. Exclusive Events -------------------------------------------------
    if (eventCount > 0) {
      let eventRows = ''
      for (const evt of eventBookings) {
        eventRows += `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;font-size:11px;border-bottom:1px solid #e2e8f0">
          <span style="color:#475569">${escapeHtml(evt.check_in)} -> ${escapeHtml(evt.check_out)} <span style="color:#6366f1;font-size:10px">${evt.nights} night${evt.nights !== 1 ? 's' : ''} - ${evt.room_count} room${evt.room_count !== 1 ? 's' : ''}</span></span>
          <span style="font-weight:600;color:#4f46e5">${sym} ${Number(evt.total || 0).toFixed(2)} <span style="color:#a5b4fc;font-size:10px">(${sym} ${Number(evt.daily_rate || 0).toLocaleString()}/night)</span></span>
        </div>`
      }
      bodyContent += `
        <div style="margin:0 0 16px;padding:14px;background:#eef2ff;border:1px solid #c7d2fe;border-radius:6px">
          <h2 style="font-size:13px;font-weight:700;color:#4338ca;margin:0 0 8px">Exclusive Events (${eventCount})</h2>
          ${eventRows}
          <div style="display:flex;justify-content:space-between;padding-top:6px;font-size:12px;font-weight:700;color:#4338ca;border-top:2px solid #c7d2fe;margin-top:4px">
            <span>Event Revenue Total</span>
            <span>${sym} ${Number(eventRevenue).toFixed(2)}</span>
          </div>
        </div>`
    }

    // -- 7. Room Occupancy Table ---------------------------------------------
    if (occ.length > 0) {
      const bestRoom = occ.reduce((best, r) => Number(r.occupancy_rate || 0) > Number(best?.occupancy_rate || 0) ? r : best, /** @type {DetailedExportOccupancyExpectedRow | null} */ (null))
      let occRows = ''
      for (const room of occ) {
        const rate = Number(room.rate_per_night || 0)
        const nights = Number(room.occupied_nights || 0)
        const pct = Number(room.occupancy_rate || 0)
        const rev = Number(room.actual_revenue || 0)
        const barColor = pct >= 70 ? '#22c55e' : pct >= 30 ? '#facc15' : '#f87171'
        occRows += `<tr>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;font-weight:500;color:#1e293b">${room.has_event ? '<span style="background:#e0e7ff;color:#4f46e5;font-size:8px;padding:1px 4px;border-radius:3px;margin-right:4px">EVENT</span>' : ''}Room ${escapeHtml(String(room.room_number || ''))}</td>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#475569">${escapeHtml(String(room.room_type || ''))}</td>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#475569;text-align:right">${sym} ${rate.toFixed(2)}</td>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;color:#475569;text-align:right">${nights} / ${totalNights}</td>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px">
            <div style="display:flex;align-items:center;gap:6px">
              <div style="flex:1;height:6px;background:#f1f5f9;border-radius:3px;overflow:hidden"><div style="height:6px;width:${pct}%;background:${barColor};border-radius:3px"></div></div>
              <span style="width:32px;text-align:right;font-size:10px;font-weight:600;color:#334155">${pct}%</span>
            </div>
          </td>
          <td style="padding:5px 8px;border-bottom:1px solid #e2e8f0;font-size:11px;font-weight:500;color:#1e293b;text-align:right">${sym} ${rev.toFixed(2)}</td>
        </tr>`
      }
      const occRevenueTotal = occ.reduce((s, r) => s + Number(r.actual_revenue || 0), 0)
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 4px">Room Occupancy - ${totalNights}-day period</h2>
          ${bestRoom && bestRoom.occupancy_rate > 0 ? `<p style="font-size:10px;color:#22c55e;margin:0 0 8px">Best: Room ${escapeHtml(String(bestRoom.room_number))} (${bestRoom.occupancy_rate}%)</p>` : ''}
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead><tr style="background:#f8fafc">
              <th style="padding:5px 8px;text-align:left;border-bottom:2px solid #333;font-size:10px;color:#64748b">Room</th>
              <th style="padding:5px 8px;text-align:left;border-bottom:2px solid #333;font-size:10px;color:#64748b">Type</th>
              <th style="padding:5px 8px;text-align:right;border-bottom:2px solid #333;font-size:10px;color:#64748b">Rate / Night</th>
              <th style="padding:5px 8px;text-align:right;border-bottom:2px solid #333;font-size:10px;color:#64748b">Nights</th>
              <th style="padding:5px 8px;text-align:left;border-bottom:2px solid #333;font-size:10px;color:#64748b">Occupancy</th>
              <th style="padding:5px 8px;text-align:right;border-bottom:2px solid #333;font-size:10px;color:#64748b">Revenue</th>
            </tr></thead>
            <tbody>${occRows}</tbody>
            <tfoot><tr style="background:#f8fafc;border-top:2px solid #e2e8f0">
              <td colspan="3" style="padding:5px 8px;font-size:10px;font-weight:600;color:#64748b;text-transform:uppercase">Totals / Averages</td>
              <td style="padding:5px 8px;font-size:11px;font-weight:600;color:#334155;text-align:right">${totalOccupiedNights} nights total</td>
              <td style="padding:5px 8px;font-size:11px;font-weight:600;color:#334155">${avgOccupancy}% avg</td>
              <td style="padding:5px 8px;font-size:11px;font-weight:700;color:#16a34a;text-align:right">${sym} ${occRevenueTotal.toFixed(2)}</td>
            </tr></tfoot>
          </table>
        </div>`
    }

    // -- 8. Room Profitability Table -----------------------------------------
    if (profit.length > 0) {
      const topRoom = profit.reduce((best, r) => Number(r.contribution || 0) > Number(best?.contribution || 0) ? r : best, /** @type {DetailedExportRoomProfitabilityExpectedRow | null} */ (null))
      let profRows = ''
      for (const room of profit) {
        profRows += `<tr>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;font-weight:500;color:#1e293b">Room ${escapeHtml(String(room.room_number || ''))}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#475569;text-align:right">${Number(room.occupancy_rate || 0)}%</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#1e293b;text-align:right;font-weight:500">${sym} ${Number(room.revenue || 0).toFixed(2)}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#92400e;text-align:right">${sym} ${Number(room.supply_cost || 0).toFixed(2)}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#b91c1c;text-align:right">${sym} ${Number(room.maintenance_cost || 0).toFixed(2)}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#475569;text-align:right">${sym} ${Number(room.running_cost || 0).toFixed(2)}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;font-weight:600;color:${Number(room.contribution || 0) >= 0 ? '#16a34a' : '#b91c1c'};text-align:right">${sym} ${Number(room.contribution || 0).toFixed(2)}</td>
          <td style="padding:4px 6px;border-bottom:1px solid #e2e8f0;font-size:10px;color:#475569;text-align:right">${Number(room.margin_pct || 0)}%</td>
        </tr>`
      }
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 4px">Room Profitability</h2>
          <p style="font-size:9px;color:#94a3b8;margin:0 0 8px">Revenue minus tracked room-supply cost and recorded maintenance cost.</p>
          ${topRoom && topRoom.contribution > 0 ? `<p style="font-size:10px;color:#059669;margin:0 0 6px">Top contribution: Room ${escapeHtml(String(topRoom.room_number))}</p>` : ''}
          <table style="width:100%;border-collapse:collapse;font-size:10px">
            <thead><tr style="background:#f8fafc">
              <th style="padding:4px 6px;text-align:left;border-bottom:2px solid #333;font-size:9px;color:#64748b">Room</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Occupancy</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Revenue</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Supply</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Maint.</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Running</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Contribution</th>
              <th style="padding:4px 6px;text-align:right;border-bottom:2px solid #333;font-size:9px;color:#64748b">Margin</th>
            </tr></thead>
            <tbody>${profRows}</tbody>
          </table>
        </div>`
    }

    // -- 9. Collection Queue (outstanding bookings) --------------------------
    const openBookings = bookings.filter((b) => Number(b.balance_due || 0) > 0.01 && b.booking_status !== 'cancelled')
    if (openBookings.length > 0) {
      const sorted = [...openBookings].sort((a, b) => Number(b.balance_due || 0) - Number(a.balance_due || 0))
      let queueRows = ''
      for (const b of sorted.slice(0, 20)) {
        queueRows += `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 8px;margin-bottom:4px;background:#fff;border:1px solid #e2e8f0;border-radius:4px;font-size:11px">
          <div style="flex:1;min-width:0">
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <span style="font-weight:600;color:#1e293b">${escapeHtml(b.guest_name || 'Guest')}</span>
              <span style="font-size:9px;padding:1px 6px;border-radius:10px;background:${b.booking_status === 'checked_in' ? '#dcfce7;color:#166534' : b.booking_status === 'checked_out' ? '#f1f5f9;color:#475569' : '#fef3c7;color:#92400e'}">${escapeHtml(String(b.booking_status || 'confirmed').replace(/_/g, ' '))}</span>
              <span style="font-size:9px;padding:1px 6px;border-radius:10px;border:1px solid #fecaca;color:#b91c1c;background:#fff5f5">${sym} ${Number(b.balance_due || 0).toFixed(2)} due</span>
            </div>
            <div style="font-size:9px;color:#94a3b8;margin-top:2px">${b.booking_type === 'event' ? 'Full Lodge' : `Room ${escapeHtml(String(b.room_number || ''))}`} - ${escapeHtml(String(b.check_in || ''))} -> ${escapeHtml(String(b.check_out || ''))}</div>
          </div>
        </div>`
      }
      bodyContent += `
        <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
          <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 4px">Collection Queue</h2>
          <p style="font-size:10px;color:#94a3b8;margin:0 0 10px">Most urgent outstanding balances for the selected period.</p>
          ${queueRows}
          ${sorted.length > 20 ? `<p style="font-size:9px;color:#94a3b8;margin:6px 0 0">... and ${sorted.length - 20} more</p>` : ''}
        </div>`
    }

    // -- 10. Booking Details Table -------------------------------------------
    if (bookings.length > 0) {
      bodyContent += `
        <h2 style="font-size:13px;font-weight:700;color:#166534;margin:16px 0 8px">Booking Details</h2>`
      bodyContent += table(
        ['Booking #', 'Invoice #', 'Guest', 'Room', 'Type', 'Check-In', 'Check-Out', 'Nights', 'Status', 'Payment', `Gross (${sym})`, `Paid (${sym})`, `Balance (${sym})`, 'Method'],
        bookings.map((b) => [b.booking_number, b.invoice_number, b.guest_name, `${b.room_number || ''} (${b.room_type || ''})`, b.booking_type, b.check_in, b.check_out, b.nights, b.booking_status, b.payment_status, b.gross_total, b.lifetime_amount_paid, b.balance_due, b.payment_method_summary])
      )
    } else {
      bodyContent += '<p style="color:#888;font-style:italic">No booking records for this period.</p>'
    }
  } else if (reportType === 'payments' && data.payments.length > 0) {
    bodyContent += table(
      ['Timestamp', 'Booking #', 'Invoice #', 'Guest', 'Type', 'Method', `Amount (${sym})`, 'Recorded By'],
      data.payments.map((p) => [p.paid_at, p.booking_number, p.invoice_number, p.guest_name, p.transaction_type, p.payment_method, p.amount, p.recorded_by])
    )
  } else if (reportType === 'outstanding' && data.outstanding.length > 0) {
    bodyContent += table(
      ['Booking #', 'Invoice #', 'Guest', 'Room', 'Check-Out', `Gross (${sym})`, `Paid (${sym})`, `Balance (${sym})`, 'Status', 'Days Overdue', 'Aging'],
      data.outstanding.map((o) => [o.booking_number, o.invoice_number, o.guest_name, o.room_number, o.check_out, o.gross_total, o.amount_paid, o.balance_due, o.payment_status, o.days_overdue, o.aging_bucket])
    )
  } else if (reportType === 'cancelled' && data.cancelled.length > 0) {
    bodyContent += table(
      ['Booking #', 'Guest', 'Room', 'Original Dates', 'Nights', `Original (${sym})`, `Paid (${sym})`, 'Cancelled At', 'Reason', `Refund (${sym})`, `Retained (${sym})`, 'State'],
      data.cancelled.map((c) => [c.booking_number, c.guest_name, c.room_number, `${c.original_check_in} to ${c.original_check_out}`, c.nights, c.original_total, c.amount_paid_before, c.cancelled_at, c.cancellation_reason, c.refund_amount, c.retained_amount, c.final_state])
    )
  } else if (reportType === 'refunds' && data.refunds.length > 0) {
    bodyContent += table(
      ['Timestamp', 'Booking #', 'Guest', `Refund (${sym})`, `Retained (${sym})`, 'Retained %', 'Method', 'Approved By', 'Proof'],
      data.refunds.map((r) => [r.refund_timestamp, r.booking_number, r.guest_name, r.refund_amount, r.retained_amount, `${r.retained_percentage}%`, r.refund_method, r.approved_by, r.proof_reference])
    )
  } else if (reportType === 'quotations' && data.quotations.length > 0) {
    bodyContent += table(
      ['Quotation #', 'Guest', 'Type', 'Event / Group', 'Room', 'Check-In', 'Check-Out', 'Nights', `Daily Rate (${sym})`, `Total (${sym})`, 'Status', 'Created'],
      data.quotations.map((q) => [q.quotation_number, q.guest_name, q.quotation_type === 'exclusive_event' ? 'Event' : 'Room', q.event_group_name || '', q.room_number, q.check_in, q.check_out, q.nights, q.event_daily_rate || '', q.total, q.status, q.created_at])
    )
  } else if (reportType === 'invoices' && data.invoices.length > 0) {
    bodyContent += table(
      ['Invoice #', 'Booking #', 'Guest', 'Room', 'Check-In', 'Check-Out', `Gross (${sym})`, `Paid (${sym})`, `Balance (${sym})`, 'Payment Status', 'Delivery'],
      data.invoices.map((i) => [i.invoice_number, i.booking_number, i.guest_name, i.room_number, i.check_in, i.check_out, i.gross_total, i.amount_paid, i.balance_due, i.payment_status, i.delivery_status])
    )
  } else if (reportType === 'exceptions' && data.exceptions.length > 0) {
    bodyContent += table(
      ['Type', 'Severity', 'Entity', 'Number', 'Description', 'Expected', 'Actual', 'Variance'],
      data.exceptions.map((e) => [e.exception_type, e.severity, e.entity_type, e.entity_number, e.description, e.expected_value, e.actual_value, e.variance])
    )
  } else if (reportType === 'reconciliation') {
    const reconRows = [
      ['Gross Booking Value', money(reconciliation.grossBookingValue)],
      ['Gross Positive Receipts', money(reconciliation.positiveReceipts)],
      ['Refunds Issued', money(reconciliation.refundsIssued)],
      ['Net Cash Movement', money(reconciliation.netCash)],
      ['Retained Fees', money(reconciliation.retainedFees)],
      ['Outstanding Balances', money(reconciliation.outstandingBalances)],
      ['Payment Ledger Total', money(reconciliation.paymentLedgerTotal)],
      ['Booking Amount Paid Snapshot', money(reconciliation.bookingAmountPaidTotal)],
      ['Ledger vs Net Cash Variance', money(reconciliation.ledgerVariance)],
      ['Reconciliation Status', reconciliation.reconciliationStatus]
    ]
    bodyContent += table(['Metric', 'Value'], reconRows)
  } else if (reportType === 'expenses') {
    // These expected row views come from the supplemental database reads; they
    // do not validate the underlying RPC/cache rows.
    const expenses = /** @type {DetailedExportExpenseReadView[]} */ (extraData.expenses || [])
    const maintenanceRows = /** @type {DetailedExportMaintenanceReadView[]} */ (extraData.maintenanceRows || [])
    const totalExpenses = expenses.every((e) => recordedReportAmount(e, ['amount']) !== null)
      // The preceding every() pass checked the same conversion. This assertion
      // preserves the existing second conversion and numeric addition exactly.
      ? expenses.reduce((s, e) => s + /** @type {number} */ (recordedReportAmount(e, ['amount'])), 0)
      : null
    const totalMaintenance = maintenanceRows.every((m) => recordedReportAmount(m, ['actual_cost', 'total_cost']) !== null)
      ? maintenanceRows.reduce((s, m) => s + /** @type {number} */ (recordedReportAmount(m, ['actual_cost', 'total_cost'])), 0)
      : null
    
    // Summary cards
    if (expenses.length > 0 || maintenanceRows.length > 0) {
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">Expenses Summary</h2>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${summaryCard('Operating Expenses', money(totalExpenses), `${expenses.length} entries`)}
            ${summaryCard('Maintenance Costs', money(totalMaintenance), `${maintenanceRows.length} tickets`)}
            ${summaryCard('Total', totalExpenses === null || totalMaintenance === null ? `${sym} unavailable` : money(totalExpenses + totalMaintenance))}
          </div>
        </div>`
    }
    
    // By category breakdown
    if (expenses.length > 0) {
      /** @type {Record<string, number>} */
      const byCategory = {}
      expenses.forEach((e) => {
        const amount = recordedReportAmount(e, ['amount'])
        if (amount === null) return
        byCategory[/** @type {string} */ (e.category || 'Other')] = (byCategory[/** @type {string} */ (e.category || 'Other')] || 0) + amount
      })
      const sortedCats = Object.entries(byCategory).sort((a, b) => b[1] - a[1])
      let catRows = ''
      for (const [cat, amt] of sortedCats) {
        // This is guarded by the exact existing conversion pass; the assertion keeps JS's null comparison behavior and does not claim data validation.
        const pct = /** @type {number} */ (totalExpenses) > 0 ? (amt / /** @type {number} */ (totalExpenses)) * 100 : 0
        catRows += `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
          <span style="width:140px;font-size:11px;color:#475569">${escapeHtml(cat)}</span>
          <div style="flex:1;height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden">
            <div style="height:8px;width:${Math.max(2, pct)}%;background:#f59e0b;border-radius:4px"></div>
          </div>
          <span style="width:90px;text-align:right;font-size:11px;font-weight:600;color:#1e293b">${sym} ${amt.toFixed(2)}</span>
          <span style="width:32px;text-align:right;font-size:10px;color:#94a3b8">${Math.round(pct)}%</span>
        </div>`
      }
      bodyContent += `
        <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
          <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">By Category</h2>
          ${catRows}
        </div>`
    }
    
    if (expenses.length > 0) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:0 0 8px">Expenses</h2>'
      bodyContent += table(
        ['Date', 'Category', 'Description', `Amount (${sym})`],
        [...expenses.map((e) => [e.date || '', e.category || '', e.description || '', recordedReportAmount(e, ['amount'])]),
         ['TOTAL', '', '', totalExpenses]]
      )
    }
    if (maintenanceRows.length > 0) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:16px 0 8px">Maintenance Costs</h2>'
      bodyContent += table(
        ['Date', 'Title', 'Description', 'Room', 'Status', `Cost (${sym})`],
        [...maintenanceRows.map((m) => [m.reported_date || m.date || '', m.title || '', m.description || '', m.room_number || '', m.status || '', recordedReportAmount(m, ['actual_cost', 'total_cost'])]),
         ['TOTAL', '', '', '', '', totalMaintenance]]
      )
    }
    if (expenses.length === 0 && maintenanceRows.length === 0) {
      bodyContent += '<p style="color:#888;font-style:italic">No expense records for this period.</p>'
    }
  } else if (reportType === 'pos') {
    // This expected projection covers only the existing item-count property reads.
    // It does not validate the returned rows or change their current fallback behavior.
    const posOrders = /** @type {DetailedReportPosOrderExpectedView[]} */ (/** @type {unknown} */ (extraData.posOrders || []))
    const posRevenue = /** @type {DetailedExportPosRevenueReadView|null|undefined} */ (extraData.posRevenue)
    if (posRevenue) {
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">POS Revenue Summary</h2>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${summaryCard('Total Revenue', `${sym} ${(posRevenue.total_revenue || 0).toFixed(2)}`, `${posRevenue.total_orders || 0} orders`)}
            ${summaryCard('Avg Order Value', `${sym} ${(posRevenue.avg_order || 0).toFixed(2)}`)}
            ${summaryCard('Gross Sales', `${sym} ${(posRevenue.gross_revenue || 0).toFixed(2)}`)}
            ${summaryCard('Discounts', `${sym} ${(posRevenue.discount_total || 0).toFixed(2)}`, '', '#fff5f5')}
            ${summaryCard('Returns', `${sym} ${(posRevenue.returns_total || 0).toFixed(2)}`, '', '#fff5f5')}
            ${summaryCard('Tax/VAT', `${sym} ${(posRevenue.tax_total || 0).toFixed(2)}`)}
            ${summaryCard('Tips', `${sym} ${(posRevenue.tip_total || 0).toFixed(2)}`, '', '#ecfdf5')}
          </div>
        </div>`
      
      // By Payment Method
      const byPayment = posRevenue.by_payment || {}
      if (Object.keys(byPayment).length > 0) {
        const totalPayment = Object.values(byPayment).reduce((s, v) => s + Number(v || 0), 0)
        let methodRows = ''
        for (const [method, amount] of Object.entries(byPayment).sort((a, b) => b[1] - a[1])) {
          const pct = totalPayment > 0 ? (Number(amount || 0) / totalPayment) * 100 : 0
          methodRows += `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
            <span style="width:100px;font-size:11px;color:#475569">${escapeHtml(method)}</span>
            <div style="flex:1;height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden">
              <div style="height:8px;width:${Math.max(2, pct)}%;background:#10b981;border-radius:4px"></div>
            </div>
            <span style="width:90px;text-align:right;font-size:11px;font-weight:600;color:#1e293b">${sym} ${Number(amount || 0).toFixed(2)}</span>
            <span style="width:32px;text-align:right;font-size:10px;color:#94a3b8">${Math.round(pct)}%</span>
          </div>`
        }
        bodyContent += `
          <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
            <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">By Payment Method</h2>
            ${methodRows}
          </div>`
      }
      
      // By Operator
      const byCashier = posRevenue.by_cashier || {}
      if (Object.keys(byCashier).length > 0) {
        let cashierRows = ''
        for (const [name, amount] of Object.entries(byCashier).sort((a, b) => b[1] - a[1])) {
          cashierRows += `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:11px;border-bottom:1px solid #e2e8f0">
            <span style="color:#475569">${escapeHtml(name)}</span>
            <span style="font-weight:600;color:#1e293b">${sym} ${Number(amount || 0).toFixed(2)}</span>
          </div>`
        }
        bodyContent += `
          <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
            <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">By Operator</h2>
            ${cashierRows}
          </div>`
      }
      
      // Top Selling Items
      const topItems = posRevenue.top_items || []
      if (topItems.length > 0) {
        bodyContent += '<h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">Top Selling Items</h2>'
        bodyContent += table(
          ['#', 'Item', 'Qty Sold', `Revenue (${sym})`, `Margin (${sym})`],
          topItems.map((item, i) => [i + 1, item.name || '', item.qty || 0, Number(item.revenue || 0), item.margin != null ? Number(item.margin) : ''])
        )
      }
      
      // Daily Sales
      const daily = posRevenue.daily || []
      if (daily.length > 0) {
        let dailyRows = ''
        for (const d of daily) {
          const maxDaily = Math.max(...daily.map((x) => x.total || 0))
          const pct = maxDaily > 0 ? ((d.total || 0) / maxDaily) * 100 : 0
          dailyRows += `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
            <span style="width:80px;font-size:10px;color:#475569">${escapeHtml(d.date || '')}</span>
            <div style="flex:1;height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden">
              <div style="height:8px;width:${Math.max(2, pct)}%;background:#6366f1;border-radius:4px"></div>
            </div>
            <span style="width:80px;text-align:right;font-size:11px;font-weight:600;color:#1e293b">${sym} ${(d.total || 0).toFixed(2)}</span>
          </div>`
        }
        bodyContent += `
          <div style="margin:0 0 16px;padding:14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
            <h2 style="font-size:13px;font-weight:700;color:#1e293b;margin:0 0 10px">Daily Sales</h2>
            ${dailyRows}
          </div>`
      }
    }
    if (posOrders.length > 0) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:16px 0 8px">POS Orders</h2>'
      bodyContent += table(
        ['Order #', 'Date', 'Status', `Total (${sym})`, 'Payment', 'Items'],
        posOrders.map((o) => [o.order_number || o.id || '', o.created_at || '', o.status || '', Number(o.total || 0), o.payment_method || '', (o.pos_order_items || o.items || []).length])
      )
    }
    if (posOrders.length === 0 && !posRevenue) {
      bodyContent += '<p style="color:#888;font-style:italic">No POS records for this period.</p>'
    }
  } else if (reportType === 'costs') {
    // The handler loads these rows through the existing server-completeness
    // checks before rendering. These expected-data views do not validate the
    // cached/returned row JSON; the existing amount checks remain authoritative.
    const invPurchases = /** @type {DetailedExportPurchaseReadView[]} */ (extraData.inventoryPurchases || [])
    const supPurchases = /** @type {DetailedExportPurchaseReadView[]} */ (extraData.supplyPurchases || [])
    const totalInv = invPurchases.every((p) => recordedReportAmount(p, ['total_cost']) !== null)
      ? invPurchases.reduce((s, p) => s + /** @type {number} */ (recordedReportAmount(p, ['total_cost'])), 0)
      : null
    const totalSup = supPurchases.every((p) => recordedReportAmount(p, ['total_cost']) !== null)
      ? supPurchases.reduce((s, p) => s + /** @type {number} */ (recordedReportAmount(p, ['total_cost'])), 0)
      : null
    
    // Summary cards
    if (invPurchases.length > 0 || supPurchases.length > 0) {
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">Stock Costs Summary</h2>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${summaryCard('Inventory Purchases', money(totalInv), `${invPurchases.length} entries`)}
            ${summaryCard('Room Supplies', money(totalSup), `${supPurchases.length} entries`)}
            ${summaryCard('Total Stock Costs', totalInv === null || totalSup === null ? `${sym} unavailable` : money(totalInv + totalSup))}
          </div>
        </div>`
    }
    
    if (invPurchases.length > 0) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:0 0 8px">Inventory Purchases</h2>'
      bodyContent += table(
        ['Date', 'Item', 'Category', 'Qty', `Unit Cost (${sym})`, `Total (${sym})`],
        [...invPurchases.map((p) => [p.date || p.purchased_at || '', p.item_name || p.inventory_items?.name || '', p.category || p.inventory_items?.category || '', p.quantity_purchased ?? '', p.unit_cost ?? '', recordedReportAmount(p, ['total_cost'])]),
         ['TOTAL', '', '', '', '', totalInv]]
      )
    }
    if (supPurchases.length > 0) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:16px 0 8px">Room Supply Purchases</h2>'
      bodyContent += table(
        ['Date', 'Item', 'Qty', `Unit Cost (${sym})`, `Total (${sym})`],
        [...supPurchases.map((p) => [p.date || p.purchased_at || '', p.item_name || p.supply_items?.name || '', p.quantity_purchased ?? '', p.unit_cost ?? '', recordedReportAmount(p, ['total_cost'])]),
         ['TOTAL', '', '', '', totalSup]]
      )
    }
    if (invPurchases.length === 0 && supPurchases.length === 0) {
      bodyContent += '<p style="color:#888;font-style:italic">No purchase records for this period.</p>'
    }
  } else if (reportType === 'pl') {
    const pl = extraData.profitLoss
    if (pl) {
      bodyContent += '<h2 style="font-size:14px;color:#166534;margin:0 0 8px">Profit & Loss Statement</h2>'
      const plRows = [
        ['Booking Revenue', Number(pl.bookingRevenue || 0)],
        ['Fees Kept From Refunds', Number(pl.retainedRevenue || 0)],
        ['POS Revenue', Number(pl.posRevenue || 0)],
      ]
      if (pl.conferenceRevenue > 0) plRows.push(['Conference Revenue', Number(pl.conferenceRevenue)])
      if (pl.poolRevenue > 0) plRows.push(['Day Use / Facility Access', Number(pl.poolRevenue)])
      plRows.push(
        ['Total Revenue', Number(pl.totalRevenue || 0)],
        [],
        ['Operating Expenses', Number(pl.totalExpenses || 0)],
        ['Inventory Purchases', Number(pl.invCosts || 0)],
        ['Room Supplies', Number(pl.supCosts || 0)],
        ['Maintenance Repairs', Number(pl.maintenanceCosts || 0)],
        ['Total Costs', Number(pl.totalCosts || 0)],
        ['Total Outgoings', Number((pl.totalExpenses || 0) + (pl.totalCosts || 0))],
        [],
        ['GROSS PROFIT', Number(pl.grossProfit || 0)],
        ['Gross Margin %', `${Number(pl.grossMarginPct || 0).toFixed(1)}%`]
      )
      bodyContent += table(['Line Item', `Amount (${sym})`], plRows.filter((r) => r.length > 0))
      if (pl.totalBookings > 0) {
        bodyContent += '<h3 style="font-size:12px;color:#555;margin:12px 0 6px">Key Metrics</h3>'
        bodyContent += table(['Metric', 'Value'], [
          ['Bookings', String(pl.totalBookings)],
          [`Avg Booking Value (${sym})`, Number(pl.avgBookingValue || 0).toFixed(2)],
          [`Refunds Issued (${sym})`, Number(pl.refundsIssued || 0).toFixed(2)],
          [`Outstanding (${sym})`, Number(pl.outstandingAmount || 0).toFixed(2)]
        ])
      }
    } else {
      bodyContent += '<p style="color:#888;font-style:italic">No P&L data available for this period.</p>'
    }
  } else if (reportType === 'prepayments') {
    const credits = extraData.credits || []
    if (credits.length > 0) {
      const totalBalance = credits.reduce((s, c) => s + Number(c.balance || 0), 0)
      bodyContent += `
        <div style="margin:0 0 16px">
          <h2 style="font-size:13px;font-weight:700;color:#166534;margin:0 0 8px">Customer Credit Summary</h2>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${summaryCard('Total Liability', `${sym} ${totalBalance.toFixed(2)}`, `${credits.length} customers`)}
          </div>
        </div>`
      bodyContent += table(
        ['Customer', `Received (${sym})`, `Allocated (${sym})`, `Refunded (${sym})`, `Balance (${sym})`, 'Last Activity'],
        credits.map((c) => [c.customer_name || '', Number(c.total_receipts || 0), Number(c.total_allocations || 0), Number(c.total_refunds || 0), Number(c.balance || 0), c.last_activity || ''])
      )
    } else {
      bodyContent += '<p style="color:#888;font-style:italic">No customer credit records for this period.</p>'
    }
  } else {
    bodyContent += '<p style="color:#888;font-style:italic">No data available for this report in the selected period.</p>'
  }

  // Reconciliation footer
  bodyContent += `
    <div style="margin-top:32px;padding-top:12px;border-top:2px solid #e2e8f0;font-size:10px;color:#888">
      <p style="margin:0"><strong>Reconciliation:</strong> ${escapeHtml(reconciliation.reconciliationStatus)} | Ledger variance: ${money(reconciliation.ledgerVariance)}</p>
      <p style="margin:4px 0 0">Server as-of: ${escapeHtml(reconciliation.asOf)} | Generated by: ${escapeHtml(APP_BRAND_NAME)} Desktop v${escapeHtml('2.0')}</p>
      <p style="margin:4px 0 0;font-style:italic">Confidential - For internal use only. This report is server-authoritative.</p>
    </div>`

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)} - ${escapeHtml(lodgeName)}</title>
  <style>
    @page { size: A4; margin: 15mm; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; font-size: 12px; color: #1e293b; line-height: 1.4; margin: 0; padding: 20px; }
    table { page-break-inside: auto; }
    tr { page-break-inside: avoid; }
    thead { display: table-header-group; }
    @media print { .no-print { display: none; } }
  </style>
</head>
<body>
  ${bodyContent}
</body>
</html>`
}

/**
 * The certified SQL view returns these order, line and tender fields. The
 * local cache and JSON-backed inputs can still be malformed: these are
 * expected-data views for existing property reads, not runtime validation.
 * @typedef {string | number | boolean | null | undefined} PosHistoryScalar
 * @typedef {Record<string, unknown> & {
 *   quantity: number | string,
 *   item_name?: string | null, name?: string | null,
 *   unit_price?: PosHistoryScalar, price?: PosHistoryScalar,
 *   gross_subtotal?: PosHistoryScalar, gross?: PosHistoryScalar, subtotal?: PosHistoryScalar,
 *   net_subtotal?: PosHistoryScalar, net?: PosHistoryScalar,
 *   discount_allocated?: PosHistoryScalar, discount?: PosHistoryScalar,
 *   tax_allocated?: PosHistoryScalar, tax?: PosHistoryScalar,
 *   cost_snapshot?: PosHistoryScalar, cost?: PosHistoryScalar, total_cost?: PosHistoryScalar,
 *   item_notes?: string | null
 * }} PosHistoryItemExpectedData
 * @typedef {Record<string, unknown> & {
 *   method: string, amount: unknown, type?: string | null,
 *   tender_id?: string | null, tender_index?: PosHistoryScalar, id?: string | null,
 *   reference?: string | null, approval_code?: string | null
 * }} PosHistoryTenderExpectedData
 * @typedef {Record<string, unknown> & {
 *   id: string, created_at: string | null,
 *   pos_order_items?: PosHistoryItemExpectedData[], items?: PosHistoryItemExpectedData[],
 *   payment_breakdown?: PosHistoryTenderExpectedData[] | string | null,
 *   walk_in_name?: string | null, room_id?: string | null,
 *   outlets?: {name?: string | null} | null, outlet_name?: string | null,
 *   _sync_state?: string | null, _pending_sync?: boolean,
 *   payment_method?: string | null, status?: string | null,
 *   total?: PosHistoryScalar, gross_total?: PosHistoryScalar, discount_total?: PosHistoryScalar,
 *   tax_total?: PosHistoryScalar, tip_total?: PosHistoryScalar,
 *   classification?: string | null, transaction_type?: string | null,
 *   business_date?: string | null
 * }} PosHistoryOrderExpectedData
 * @typedef {PosHistoryOrderExpectedData[] & {_source?: unknown, _complete?: unknown}} PosHistoryOrdersExpectedData
 * @typedef {{startDate?: string, endDate?: string, outletId?: string | null}} PosHistoryExportRequest
 * Renderer filters and report settings are expected-data views only; IPC/cache values are not runtime-validated.
 * @typedef {{start?: string | null, end?: string | null}} PosHistoryExportFilterExpectedData
 * @typedef {{currency?: string | null, lodge_name?: string | null, company_name?: string | null}} PosHistorySettingsExpectedData
 * @typedef {{id?: unknown, order_id?: unknown, created_at?: unknown, outlet_id?: unknown, requested_by?: unknown, approved_by?: unknown, approver_name?: unknown, reason?: unknown, _pending_sync?: unknown, _sync_state?: unknown}} PosHistoryVoidExpectedData
 * @typedef {Record<string, unknown> & {_pending_sync?: unknown, _sync_state?: unknown}} PosHistoryPendingOrderExpectedData
 * @typedef {PosHistoryPendingOrderExpectedData[] & {_source?: unknown, _complete?: unknown}} PosHistoryLocalOrdersReadExpectedData
 * @typedef {{status: string, items: ReturnType<typeof summarizeWasteMovements>['items'], detail: ReturnType<typeof summarizeWasteMovements>['detail']}} PosHistoryWasteExportSection
 * @typedef {{reportTitle?: string, lodgeName?: string, companyName?: string, periodLabel?: string, generatedAt?: string, currency?: string, orders?: PosHistoryOrderExpectedData[], voidHistory?: PosHistoryVoidExpectedData[], wasteSection?: PosHistoryWasteExportSection | null, reportRunId?: string, dataHash?: string, companionFilePath?: string}} PosHistoryPdfInput
 */

/** @param {unknown} value @returns {unknown[]} */
function parseMaybeJsonArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

/** @param {PosHistoryOrderExpectedData} [order] @returns {PosHistoryItemExpectedData[]} */
function getPosOrderItems(order = /** @type {PosHistoryOrderExpectedData} */ ({})) {
  return Array.isArray(order.pos_order_items)
    ? order.pos_order_items
    : Array.isArray(order.items)
      ? order.items
      : []
}

/** @param {PosHistoryOrderExpectedData} [order] @returns {PosHistoryTenderExpectedData[]} */
function getPosOrderPayments(order = /** @type {PosHistoryOrderExpectedData} */ ({})) {
  // The POS export SQL emits tender rows with these fields; local/JSON values
  // are not validated here, so preserve the existing array and parse behavior.
  const payments = /** @type {PosHistoryTenderExpectedData[]} */ (parseMaybeJsonArray(order.payment_breakdown))
  // A payment-method label is not a tender allocation. Never synthesize a
  // payment row from the order total in an accounting export.
  return payments
}

/** @param {PosHistoryOrderExpectedData} [order] */
function getPosOrderCustomer(order = /** @type {PosHistoryOrderExpectedData} */ ({})) {
  if (order.walk_in_name) return order.walk_in_name
  if (order.room_id) return 'Room Guest'
  return ''
}

/** @param {PosHistoryOrderExpectedData} [order] */
function getPosOrderOutletName(order = /** @type {PosHistoryOrderExpectedData} */ ({})) {
  return order.outlets?.name || order.outlet_name || ''
}

/** @param {PosHistoryOrderExpectedData} [order] */
function getPosOrderSyncState(order = /** @type {PosHistoryOrderExpectedData} */ ({})) {
  if (order?._sync_state === 'failed') return 'failed'
  if (order?._sync_state === 'pending') return 'pending'
  if (order?._sync_state === 'manual_review_required') return 'needs_attention'
  if (order?._pending_sync === true) return 'pending'
  return 'synced'
}

/** @param {PosHistoryOrderExpectedData[]} [orders] */
function getPosHistorySummary(orders = []) {
  const { controls } = calculatePosFinancialTruth(orders)
  return {
    orderCount: orders.length,
    activeCount: controls.completed_sale_count,
    voidedCount: controls.void_count,
    grossTotal: controls.gross_sales,
    discountTotal: controls.discounts,
    taxTotal: controls.tax,
    tipTotal: controls.tips,
    netTotal: controls.net_recorded_sales,
    returnTotal: controls.returns,
    returnCount: controls.return_count,
    cancelledCount: controls.cancelled_count,
    paymentTotals: controls.tender_totals
  }
}

/**
 * @param {PosHistoryItemExpectedData} [item]
 * @param {string[]} [keys]
 */
function getRecordedPosItemAmount(item = /** @type {PosHistoryItemExpectedData} */ ({}), keys = ['gross_subtotal', 'gross', 'subtotal']) {
  for (const key of keys) {
    const raw = item?.[key]
    if (raw === null || raw === undefined || raw === '') continue
    const value = Number(raw)
    if (Number.isFinite(value)) return value
  }
  return null
}

/** @param {PosHistoryExportRequest} [request] */
async function loadAuthoritativePosHistoryExport({ startDate, endDate, outletId = null } = {}) {
  const response = await db.getPosFinancialReportExportV2({
    startDate: startDate || '1970-01-01',
    endDate: endDate || '2999-12-31',
    outletId
  })
  const envelope = response?.data || response
  if (!envelope || envelope.dataset_status !== 'certified' || !envelope.report_run_id || !envelope.dataset_hash) {
    throw new Error('The server did not certify a complete POS dataset for this export.')
  }
  // This loader attaches the own array metadata immediately below; row shape
  // remains an expected SQL view, not a runtime validation result.
  /** @type {PosHistoryOrdersExpectedData} */
  const rows = (Array.isArray(envelope.rows) ? envelope.rows : []).map((/** @type {PosHistoryOrderExpectedData} */ row) => ({
    ...row,
    pos_order_items: Array.isArray(row.items) ? row.items : [],
    payment_breakdown: Array.isArray(row.tenders) ? row.tenders : row.payment_breakdown
  }))
  rows._source = 'server'
  rows._complete = true
  const localTruth = calculatePosFinancialTruth(rows, { dataset_complete: true })
  const serverControls = envelope.control_totals || {}
  return {
    orders: rows,
    controls: { ...localTruth.controls, ...serverControls },
    reportRunId: envelope.report_run_id,
    dataHash: envelope.dataset_hash,
    databaseCutoff: envelope.database_cutoff_at,
    filters: envelope.filters || {}
  }
}

// Single-flight for the certified export: concurrent callers with the same
// range (StrictMode double-mounts, a report view plus an export click)
// share one multi-MB report statement instead of each running it. Bursts of
// duplicate statements trip the 8s statement timeout for every caller while
// also writing duplicate report runs. Sequential calls always re-run.
const authoritativePosHistoryInflight = new Map()
/** @param {PosHistoryExportRequest} [args] */
async function loadAuthoritativePosHistoryExportDeduped(args = {}) {
  const key = `${args.startDate || ''}|${args.endDate || ''}|${args.outletId || ''}`
  const existing = authoritativePosHistoryInflight.get(key)
  if (existing) return existing
  const promise = loadAuthoritativePosHistoryExport(args).finally(() => {
    if (authoritativePosHistoryInflight.get(key) === promise) authoritativePosHistoryInflight.delete(key)
  })
  authoritativePosHistoryInflight.set(key, promise)
  return promise
}

/**
 * The authoritative loader adds the array metadata after the certified RPC
 * envelope check. Cached order rows are expected projections and remain
 * unvalidated; the existing completeness guards determine export eligibility.
 * @param {PosHistoryOrdersExpectedData} orders
 * @param {PosHistoryVoidExpectedData[]} voidHistory
 * @param {PosHistoryPendingOrderExpectedData[]} [localOrders]
 */
function assertCompletePosHistoryExport(orders, voidHistory, localOrders = []) {
  if (!Array.isArray(orders) || orders._source !== 'server' || orders._complete !== true) {
    throw new Error('POS history export is blocked because the order source is not server-complete. Reconnect and refresh before exporting.')
  }
  if (!Array.isArray(voidHistory)) throw new Error('POS history export is blocked because the void source could not be loaded.')
  const pendingOrders = [...orders, ...(Array.isArray(localOrders) ? localOrders : [])]
    // The cast carries the existing string membership check through includes;
    // it does not validate or coerce cached or RPC-backed row values.
    .filter((row) => /** @type {PosHistoryPendingOrderExpectedData} */ (row)?._pending_sync
      || ['pending', 'failed', 'manual_review_required'].includes(/** @type {string} */ ((/** @type {PosHistoryPendingOrderExpectedData} */ (row))?._sync_state)))
  // Keep the existing Array.includes strict-equality check for persisted status
  // values. This expected-data assertion does not validate or coerce the row.
  const pendingVoids = voidHistory.filter((row) => row?._pending_sync || ['pending', 'failed', 'manual_review_required'].includes(/** @type {string} */ (row?._sync_state)))
  if (pendingOrders.length || pendingVoids.length) {
    throw new Error(`POS history export is blocked while ${pendingOrders.length + pendingVoids.length} financial operation(s) await sync or resolution.`)
  }
  const incompleteItems = orders.flatMap((order) => getPosOrderItems(order).map((item) => ({ order, item })))
    .filter(({ item }) => getRecordedPosItemAmount(item) === null || getRecordedPosItemAmount(item, ['net_subtotal', 'net', 'subtotal']) === null)
  if (incompleteItems.length) {
    throw new Error(`POS history export is blocked because ${incompleteItems.length} server order line(s) have no recorded line amount.`)
  }
  const incompleteTenders = orders.filter((order) =>
    ['sale', 'return'].includes(String(order.classification || '').toLowerCase())
    && !hasRecordedPosTenderEnvelope(order)
  )
  if (incompleteTenders.length) {
    throw new Error(`POS history export is blocked because ${incompleteTenders.length} server transaction(s) have no reconciled recorded tender envelope.`)
  }
  return true
}

/** @param {PosHistoryPdfInput} [input] */
function buildPosHistoryPdfHtml({
  reportTitle = 'POS History',
  lodgeName = '',
  companyName = '',
  periodLabel = '',
  generatedAt = new Date().toLocaleString(),
  currency = 'P',
  orders = [],
  voidHistory = [],
  wasteSection = null,
  reportRunId = '',
  dataHash = '',
  companionFilePath = ''
} = {}) {
  const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
  const summary = getPosHistorySummary(orders)
  const fmt = (/** @type {unknown} */ value) => formatReportMoney(currency, value)
  const orderRows = orders.length
    ? orders.map((order) => `
      <tr>
        <td>${escapeHtml(order.created_at ? new Date(order.created_at).toLocaleString() : '')}</td>
        <td>${escapeHtml(getPosOrderCustomer(order))}</td>
        <td>${escapeHtml(getPosOrderOutletName(order))}</td>
        <td>${escapeHtml(order.payment_method || '')}</td>
        <td>${escapeHtml(order.status || '')}</td>
              <td class="num">${escapeHtml(fmt(order.total))}</td>
        <td class="num">${escapeHtml(getPosOrderItems(order).length)}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="7" class="empty">No POS orders in this period.</td></tr>'
  const itemRows = orders.flatMap((order) => getPosOrderItems(order).map((item) => ({ order, item })))
  const itemTableRows = itemRows.length
    ? itemRows.map(({ order, item }) => `
      <tr>
        <td>${escapeHtml(order.created_at ? new Date(order.created_at).toLocaleString() : '')}</td>
        <td>${escapeHtml(getPosOrderOutletName(order))}</td>
        <td>${escapeHtml(item.item_name || item.name || '')}</td>
        <td class="num">${escapeHtml(Number(item.quantity || 0))}</td>
        <td class="num">${escapeHtml(fmt(item.unit_price || item.price || 0))}</td>
        <td class="num">${escapeHtml(fmt(getRecordedPosItemAmount(item)))}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="6" class="empty">No item lines.</td></tr>'
  const voidRows = voidHistory.length
    ? voidHistory.map((row) => `
      <tr>
        <td>${escapeHtml(row.created_at ? new Date(/** Expected void-history date input; assertion is erased so Date coercion/error behavior is unchanged. */ /** @type {string | number} */ (row.created_at)).toLocaleString() : '')}</td>
        <td>${escapeHtml(row.order_id || '')}</td>
        <td>${escapeHtml(row.approver_name || row.approved_by || '')}</td>
        <td>${escapeHtml(row.reason || '')}</td>
      </tr>
    `).join('')
    : '<tr><td colspan="4" class="empty">No voids in this period.</td></tr>'
  const wasteItems = Array.isArray(wasteSection?.items) ? wasteSection.items : []
  const wasteTableRows = wasteItems.length
    ? wasteItems.map((row) => `
      <tr>
        <td>${escapeHtml(row.label || '')}</td>
        <td>${escapeHtml(row.unit || '')}</td>
        <td class="num">${escapeHtml(row.quantity)}</td>
        <td>${escapeHtml(row.topReason || '')}</td>
        <td class="num">${escapeHtml(row.entries)}</td>
      </tr>
    `).join('')
    : `<tr><td colspan="5" class="empty">${escapeHtml(wasteSection ? `Waste ${wasteSection.status}.` : 'Waste unavailable.')}</td></tr>`
  const paymentCards = Object.entries(summary.paymentTotals).map(([method, amount]) => `
    <div class="card"><div class="label">${escapeHtml(method)}</div><div class="value">${escapeHtml(fmt(amount))}</div></div>
  `).join('')
  return `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>${escapeHtml(reportTitle)}</title>
      <style>
        @page { size: A4; margin: 14mm; }
        * { box-sizing: border-box; }
        body { color: #0f172a; font-family: Arial, sans-serif; font-size: 11px; margin: 0; }
        header { border-bottom: 2px solid #0f172a; margin-bottom: 16px; padding-bottom: 12px; }
        h1 { font-size: 22px; margin: 0 0 4px; }
        h2 { font-size: 14px; margin: 18px 0 8px; }
        .meta { color: #475569; display: flex; flex-wrap: wrap; gap: 8px 18px; }
        .cards { display: grid; gap: 8px; grid-template-columns: repeat(4, 1fr); margin: 12px 0; }
        .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px; }
        .label { color: #64748b; font-size: 9px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
        .value { font-size: 15px; font-weight: 800; margin-top: 4px; }
        table { border-collapse: collapse; page-break-inside: auto; width: 100%; }
        tr { page-break-inside: avoid; }
        th { background: #f1f5f9; color: #475569; font-size: 9px; letter-spacing: .08em; text-align: left; text-transform: uppercase; }
        th, td { border-bottom: 1px solid #e2e8f0; padding: 6px; vertical-align: top; }
        .num { text-align: right; white-space: nowrap; }
        .empty { color: #64748b; padding: 16px; text-align: center; }
        .section { break-inside: avoid; margin-top: 14px; }
      </style>
    </head>
    <body>
      <header>
        <h1>${escapeHtml(resolvedLodge)} - ${escapeHtml(reportTitle)}</h1>
        <div class="meta">
          ${companyName && companyName !== resolvedLodge ? `<div>${escapeHtml(companyName)}</div>` : ''}
          <div>Period: ${escapeHtml(periodLabel)}</div>
          <div>Generated: ${escapeHtml(generatedAt)}</div>
          <div>Report run: ${escapeHtml(reportRunId)}</div>
          <div>Dataset hash: ${escapeHtml(dataHash)}</div>
          <div>Completeness: COMPLETE · Source: server-authoritative</div>
          <div>Detailed companion: ${escapeHtml(companionFilePath || 'not available')}</div>
        </div>
      </header>
      <div class="cards">
        <div class="card"><div class="label">Orders</div><div class="value">${escapeHtml(summary.orderCount)}</div></div>
        <div class="card"><div class="label">Active</div><div class="value">${escapeHtml(summary.activeCount)}</div></div>
        <div class="card"><div class="label">Voids</div><div class="value">${escapeHtml(summary.voidedCount)}</div></div>
        <div class="card"><div class="label">Net Total</div><div class="value">${escapeHtml(fmt(summary.netTotal))}</div></div>
      </div>
      ${paymentCards ? `<div class="cards">${paymentCards}</div>` : ''}
      <section class="section">
        <h2>Orders</h2>
        <table>
          <thead><tr><th>Time</th><th>Customer</th><th>Outlet</th><th>Payment</th><th>Status</th><th class="num">Total</th><th class="num">Items</th></tr></thead>
          <tbody>${orderRows}</tbody>
        </table>
      </section>
      <section class="section">
        <h2>Item Lines</h2>
        <table>
          <thead><tr><th>Time</th><th>Outlet</th><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Subtotal</th></tr></thead>
          <tbody>${itemTableRows}</tbody>
        </table>
      </section>
      <section class="section">
        <h2>Voids</h2>
        <table>
          <thead><tr><th>Time</th><th>Order</th><th>Approver</th><th>Reason</th></tr></thead>
          <tbody>${voidRows}</tbody>
        </table>
      </section>
      <section class="section">
        <h2>Waste (quantities only, no cost values)</h2>
        <div class="meta"><div>Status: ${escapeHtml(wasteSection?.status || 'Unavailable')}</div></div>
        <table>
          <thead><tr><th>Item</th><th>Unit</th><th class="num">Qty Wasted</th><th>Top Reason</th><th class="num">Entries</th></tr></thead>
          <tbody>${wasteTableRows}</tbody>
        </table>
      </section>
    </body>
  </html>`
}

/** Expected row view for the existing room-supplies PDF renderer; payload data is not validated here. */
/** @typedef {Record<string, unknown>} RoomSuppliesPdfExpectedRow */

/** @param {Record<string, unknown>} [param0] */
function buildRoomSuppliesPdfHtml({
  reportTitle,
  lodgeName,
  companyName,
  periodLabel,
  generatedAt,
  currency,
  grandTotal,
  allocations = [],
  byRoom = [],
  byItem = []
} = {}) {
  const resolvedTitle = reportTitle || 'Room Supplies Report'
  const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
  const resolvedCompany = companyName && companyName !== resolvedLodge ? companyName : ''
  const rows = Array.isArray(allocations) ? allocations : []
  const roomRows = Array.isArray(byRoom) ? byRoom : []
  const itemRows = Array.isArray(byItem) ? byItem : []
  const fmtMoney = (/** @type {unknown} */ value) => formatReportMoney(currency || 'P', value)
  const usageTable = rows.length
    ? rows.map((/** @type {RoomSuppliesPdfExpectedRow} */ row) => `
        <tr>
          <td>${escapeHtml(row.entry_date || row.week_start || '')}</td>
          <td>${escapeHtml(row.room_number || '')}</td>
          <td>${escapeHtml(row.supply_name || '')}</td>
          <td>${escapeHtml(row.supply_category || '')}</td>
          <td class="num">${escapeHtml(Number(row.units_used || 0))}</td>
          <td>${escapeHtml(row.supply_unit || '')}</td>
          <td class="num">${escapeHtml(fmtMoney(row.unit_cost || 0))}</td>
          <td class="num">${escapeHtml(fmtMoney(row.total_cost || 0))}</td>
        </tr>
      `).join('')
    : '<tr><td colspan="8" class="empty">No room supply usage was recorded in this period.</td></tr>'
  const roomTable = roomRows.length
    ? roomRows.map((/** @type {RoomSuppliesPdfExpectedRow} */ row) => `
        <tr>
          <td>Room ${escapeHtml(row.room_number || '')}</td>
          <td class="num">${escapeHtml(fmtMoney(row.total || row.total_cost || 0))}</td>
          <td class="num">${escapeHtml(Number(row.item_count || 0))}</td>
          <td class="num">${escapeHtml(Number(row.total_units || 0))}</td>
        </tr>
      `).join('')
    : '<tr><td colspan="4" class="empty">No room totals to show for this period.</td></tr>'
  const itemTable = itemRows.length
    ? itemRows.map((/** @type {RoomSuppliesPdfExpectedRow} */ row) => `
        <tr>
          <td>${escapeHtml(row.name || '')}</td>
          <td>${escapeHtml(row.unit || '')}</td>
          <td class="num">${escapeHtml(Number(row.total_units || 0))}</td>
          <td class="num">${escapeHtml(Number(row.room_count || 0))}</td>
          <td class="num">${escapeHtml(fmtMoney(row.total_cost || 0))}</td>
        </tr>
      `).join('')
    : '<tr><td colspan="5" class="empty">No supply item totals to show for this period.</td></tr>'

  return `<!DOCTYPE html>
  <html>
    <head>
      <meta charset="utf-8" />
      <title>${escapeHtml(resolvedTitle)}</title>
      <style>
        @page { size: A4; margin: 16mm; }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: Arial, Helvetica, sans-serif;
          color: #0f172a;
          background: #fff;
          font-size: 12px;
          line-height: 1.45;
        }
        .page { width: 100%; }
        .header {
          display: flex;
          justify-content: space-between;
          gap: 16px;
          border-bottom: 2px solid #15803d;
          padding-bottom: 12px;
          margin-bottom: 16px;
        }
        .eyebrow {
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.18em;
          color: #047857;
          font-weight: 700;
          margin-bottom: 6px;
        }
        h1 {
          margin: 0;
          font-size: 20px;
          line-height: 1.2;
        }
        .meta {
          margin-top: 6px;
          color: #475569;
        }
        .meta div { margin-top: 2px; }
        .generated {
          color: #64748b;
          font-size: 11px;
          text-align: right;
          white-space: nowrap;
        }
        .summary {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 10px;
          margin-bottom: 16px;
        }
        .card {
          border: 1px solid #dbe4ee;
          border-radius: 10px;
          padding: 10px 12px;
          background: #f8fafc;
        }
        .card .label {
          color: #64748b;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          font-weight: 700;
        }
        .card .value {
          margin-top: 6px;
          font-size: 16px;
          font-weight: 700;
          color: #0f172a;
        }
        .section {
          margin-top: 14px;
          page-break-inside: avoid;
        }
        .section h2 {
          margin: 0 0 8px;
          font-size: 13px;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: #475569;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          font-size: 11px;
        }
        th, td {
          border: 1px solid #dbe4ee;
          padding: 6px 8px;
          vertical-align: top;
        }
        th {
          background: #f1f5f9;
          color: #334155;
          text-align: left;
        }
        td.num, th.num { text-align: right; white-space: nowrap; }
        tr:nth-child(even) td { background: #fafcff; }
        .empty {
          text-align: center;
          color: #64748b;
          font-style: italic;
          padding: 12px 8px;
        }
        .note {
          margin-top: 12px;
          color: #64748b;
          font-size: 10px;
        }
      </style>
    </head>
    <body>
      <div class="page">
        <div class="header">
          <div>
            <div class="eyebrow">Report Export</div>
            <h1>${escapeHtml(resolvedLodge)} - ${escapeHtml(resolvedTitle)}</h1>
            ${resolvedCompany ? `<div class="meta"><div>${escapeHtml(resolvedCompany)}</div></div>` : ''}
            <div class="meta"><div>Period: ${escapeHtml(periodLabel || '')}</div></div>
          </div>
          <div class="generated">Generated: ${escapeHtml(generatedAt || new Date().toLocaleString())}</div>
        </div>

        <div class="summary">
          <div class="card"><div class="label">Total Supply Cost</div><div class="value">${escapeHtml(fmtMoney(grandTotal))}</div></div>
          <div class="card"><div class="label">Rooms Captured</div><div class="value">${roomRows.length}</div></div>
          <div class="card"><div class="label">Supply Items Used</div><div class="value">${itemRows.length}</div></div>
          <div class="card"><div class="label">Usage Entries</div><div class="value">${rows.length}</div></div>
        </div>

        <div class="section">
          <h2>Usage Entries</h2>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Room</th>
                <th>Supply Item</th>
                <th>Category</th>
                <th class="num">Units Used</th>
                <th>Unit</th>
                <th class="num">Unit Cost</th>
                <th class="num">Total Cost</th>
              </tr>
            </thead>
            <tbody>${usageTable}</tbody>
          </table>
        </div>

        <div class="section">
          <h2>Cost By Room</h2>
          <table>
            <thead>
              <tr>
                <th>Room</th>
                <th class="num">Supply Cost</th>
                <th class="num">Items Logged</th>
                <th class="num">Units Used</th>
              </tr>
            </thead>
            <tbody>${roomTable}</tbody>
          </table>
        </div>

        <div class="section">
          <h2>Cost By Item</h2>
          <table>
            <thead>
              <tr>
                <th>Supply Item</th>
                <th>Unit</th>
                <th class="num">Units Used</th>
                <th class="num">Rooms Logged</th>
                <th class="num">Total Cost</th>
              </tr>
            </thead>
            <tbody>${itemTable}</tbody>
          </table>
        </div>

        <div class="note">Room Supplies cost report generated from live allocation history.</div>
      </div>
    </body>
  </html>`
}

// -- Push notification helper -------------------------------------------------
const EDGE_FN_URL = process.env.SUPABASE_URL
  ? `${process.env.SUPABASE_URL}/functions/v1`
  : null
const PUSH_FUNCTION_SECRET = process.env.PUSH_FUNCTION_SECRET || process.env.BOROKO_PUSH_FUNCTION_SECRET || ''

/**
 * @param {unknown} lodgeId
 * @param {unknown} title
 * @param {unknown} body
 * @param {{url?: unknown, tag?: unknown, dedupeKey?: unknown, version?: unknown}} [options]
 */
function notifyLodge(lodgeId, title, body, options = {}) {
  showDesktopNotification({ title, body, sound: true, flash: true })
  // §2/RS12: push is hosted (non-sync) egress — never attempted while a
  // local Bar authority is active, even if hosted env values are present.
  if (!isCloudWorkspaceActive()) return
  if (!EDGE_FN_URL || !lodgeId || !PUSH_FUNCTION_SECRET) return
  fetch(`${EDGE_FN_URL}/send-push`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY || ''}`,
      'x-boroko-function-secret': PUSH_FUNCTION_SECRET
    },
    body: JSON.stringify({
      lodge_id: lodgeId,
      title,
      body,
      url: options.url,
      tag: options.tag,
      dedupeKey: options.dedupeKey,
      version: options.version
    })
  }).catch(() => {})
}

/** @param {{title?: unknown, body?: unknown, sound?: unknown, flash?: unknown}} [options] */
function showDesktopNotification({ title = APP_BRAND_NAME, body = '', sound = true, flash = true } = {}) {
  const safeTitle = String(title || APP_BRAND_NAME)
  const safeBody = String(body || '')

  try {
    if (sound !== false) shell.beep()
  } catch {}

  try {
    if (flash !== false) {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.flashFrame(true)
          setTimeout(() => {
            try {
              if (!win.isDestroyed()) win.flashFrame(false)
            } catch {}
          }, 4500)
        }
      })
    }
  } catch {}

  try {
    if (Notification.isSupported()) {
      new Notification({
        title: safeTitle,
        body: safeBody,
        silent: sound === false
      }).show()
    }
  } catch (error) {
    console.warn('Desktop notification failed:', (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || error)
  }
}

// -- Auto-updater setup -------------------------------------------------------
autoUpdater.autoDownload = false       // let the user review the release before downloading
// Automatic install-on-quit is implemented in the gated updater (same revalidation
// policy); electron-updater's un-gated handler is disabled by createGatedUpdater.
autoUpdater.autoInstallOnAppQuit = false

/**
 * State emitted by the existing updater events and update IPC handlers. The
 * fields reflect those concrete producers; update metadata itself remains the
 * electron-updater SDK's typed value.
 * @typedef {{phase: string, currentVersion: string, version: string|null, releaseName: string, releaseDate: string, releaseNotes: string, progress: {percent: number, transferred: number, total: number, bytesPerSecond: number}|null, error: string}} DesktopUpdateState
 */
/** @type {DesktopUpdateState} */
const updateState = {
  phase: 'idle',
  currentVersion: app.getVersion(),
  version: null,
  releaseName: '',
  releaseDate: '',
  releaseNotes: '',
  progress: null,
  error: ''
}

/** @type {import('../renderer/src/types/desktop-api.js').DesktopUpdateStateReadView|null} */
let localDesktopOffer = null

/** Existing updater object alternatives consumed by the notes normalizer; values stay unvalidated. */
/** @typedef {{note?: unknown, text?: unknown, name?: unknown}} UpdateReleaseNotesExpectedReadView */
/** @param {unknown} notes */
function normalizeReleaseNotes(notes) {
  if (!notes) return ''
  if (typeof notes === 'string') return notes.trim()
  if (Array.isArray(notes)) {
    return notes
      .map((/** @type {unknown} */ entry) => {
        if (typeof entry === 'string') return entry.trim()
        if (!entry || typeof entry !== 'object') return ''
        return String(
          (/** @type {UpdateReleaseNotesExpectedReadView} */ (entry)).note ||
          (/** @type {UpdateReleaseNotesExpectedReadView} */ (entry)).text ||
          (/** @type {UpdateReleaseNotesExpectedReadView} */ (entry)).name || ''
        ).trim()
      })
      .filter(Boolean)
      .join('\n\n')
      .trim()
  }
  if (typeof notes === 'object') {
    return String(
      (/** @type {UpdateReleaseNotesExpectedReadView} */ (notes)).note ||
      (/** @type {UpdateReleaseNotesExpectedReadView} */ (notes)).text ||
      (/** @type {UpdateReleaseNotesExpectedReadView} */ (notes)).name || ''
    ).trim()
  }
  return String(notes).trim()
}

/** @param {Partial<DesktopUpdateState>} [patch] */
function setUpdateState(patch = {}) {
  Object.assign(updateState, patch)
  updateState.currentVersion = app.getVersion()
  return { ...updateState }
}

// Persisted installation identity for staged-rollout cohorts. Seeded once with
// the previous derivation (sha256(userData).slice(24)) and persisted; preserved
// across restarts. NOT a secret.
let cachedInstallationId = null
function getDesktopDeviceIdForUpdater() {
  if (cachedInstallationId) return cachedInstallationId
  try {
    const source = app?.getPath?.('userData') || 'boroko-desktop'
    // legacy identity; replaced by persisted id once loadOrCreateInstallationId runs
    cachedInstallationId = crypto.createHash('sha256').update(String(source)).digest('hex').slice(0, 24)
  } catch { cachedInstallationId = 'desktop-unknown' }
  return cachedInstallationId
}

function initDesktopDeviceIdForUpdater() {
  try {
    const userDataPath = app?.getPath?.('userData') || 'boroko-desktop'
    const result = loadOrCreateInstallationId({ userDataPath })
    cachedInstallationId = result.id
    return result
  } catch { return { id: getDesktopDeviceIdForUpdater(), persisted: false } }
}

/** @type {ReturnType<typeof createGatedUpdater>|null} */
let gatedUpdater = null

/** @param {BrowserWindow} mainWindow Created by createWindow at startup.
 * @param {()=>{desktopUpdateCheck?:(automatic?:boolean,reconnected?:boolean)=>Promise<any>}|null} getLocalRuntime */
function setupAutoUpdater(mainWindow, getLocalRuntime) {
  // Only run in production (not dev mode)
  if (is.dev) return

  // Initialize persisted installation identity BEFORE any rollout cohort check.
  initDesktopDeviceIdForUpdater()

  gatedUpdater = createGatedUpdater({
    autoUpdater,
    app,
    db,
    productId: BUILD_PRODUCT_ID,
    isCloudWorkspaceActive,
    installationId: getDesktopDeviceIdForUpdater(),
    electronAutoUpdater,
    logger: console
  })

  autoUpdater.on('update-available', (info) => {
    // Reject any result that does not exactly match current authorization
    // BEFORE it can be shown. (Nothing can be shown/downloaded/installed under A's approval if it's B.)
    const auth = gatedUpdater?.getLastAuthorization?.()
    if (!auth || !auth.authorized) return
    try { gatedUpdater?.verifyUpdateInfoMatches(info, auth) } catch (err) {
      const payload = setUpdateState({ phase: 'error', error: err?.message || 'rejected update result' })
      mainWindow.webContents.send('update:error', { ...payload, message: payload.error })
      return
    }
    const payload = setUpdateState({
      phase: 'available',
      version: info.version,
      releaseName: info.releaseName || '',
      releaseDate: info.releaseDate || '',
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      progress: null,
      error: ''
    })
    mainWindow.webContents.send('update:available', payload)
  })

  autoUpdater.on('update-not-available', (info) => {
    const payload = setUpdateState({
      phase: 'uptodate',
      version: info?.version || app.getVersion(),
      releaseName: '',
      releaseDate: '',
      releaseNotes: '',
      progress: null,
      error: ''
    })
    mainWindow.webContents.send('update:not-available', payload)
  })

  autoUpdater.on('download-progress', (progress) => {
    const progressPayload = {
      percent: Math.round(progress.percent),
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond
    }
    const payload = setUpdateState({
      phase: 'downloading',
      progress: progressPayload,
      error: ''
    })
    mainWindow.webContents.send('update:progress', { ...payload, ...progressPayload })
  })

  autoUpdater.on('update-downloaded', (info) => {
    // Do NOT forward raw 'ready'. update:ready is emitted by the gated download
    // path only after artifact checksum verification + post-download revalidation.
    // (Keep the listener registered so electron-updater state stays consistent.)
    void info
  })

  autoUpdater.on('error', (err) => {
    console.error('Auto-updater error:', err.message)
    const payload = setUpdateState({
      phase: 'error',
      error: err?.message || 'Could not check for updates.'
    })
    mainWindow.webContents.send('update:error', {
      ...payload,
      message: err?.message || 'Could not check for updates.'
    })
  })

  // Gated check; gate outage => defer (NO unrestricted GitHub fallback).
  const runGatedCheck = async (mainWin, phase) => {
    if (!isCloudWorkspaceActive()) return
    if (!gatedUpdater) return
    const result = await gatedUpdater.checkForUpdates()
    if (!result.success && result.code === 'GATE_UNAVAILABLE') {
      const payload = setUpdateState({ phase: 'error', error: result.error || 'update eligibility could not be checked' })
      mainWin.webContents.send('update:error', { ...payload, message: payload.error, code: 'GATE_UNAVAILABLE', updateAvailable: false })
    }
    return result
  }

  // Check on startup (after a short delay so the app feels snappy)
  setTimeout(() => { runGatedCheck(mainWindow, 'startup').catch(() => {}) }, 8000)

  // Local Bar metadata checks stay quiet offline. Offers require a verified manager.
  const checkLocalDesktopRelease = createLocalDesktopOfferNotifier({
    isLocalActive: () => workspaceHost.isLocalBarActive(),
    check: async reconnected => getLocalRuntime()?.desktopUpdateCheck?.(true, reconnected),
    onClear: () => {
      localDesktopOffer = null
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('update:not-available', { phase: 'uptodate', localBar: true })
    },
    onOffer: ({ version, releaseNotes }) => {
      localDesktopOffer = {
        phase: 'available', currentVersion: app.getVersion(), version,
        releaseName: '', releaseDate: '', releaseNotes, progress: null, error: '', localBar: true
      }
      if (!mainWindow.isDestroyed()) mainWindow.webContents.send('update:available', localDesktopOffer)
    }
  })
  const checkLocalWhenOnline = () => { if (net.isOnline()) void checkLocalDesktopRelease() }
  let localNetworkOnline = net.isOnline()
  setTimeout(checkLocalWhenOnline, 10000)
  setInterval(checkLocalWhenOnline, 60000)
  setInterval(() => {
    const online = net.isOnline()
    if (online && !localNetworkOnline) void checkLocalDesktopRelease(true)
    localNetworkOnline = online
  }, 5000)

  // Then re-check every 4 hours (gated through Command Central rollout)
  setInterval(() => { runGatedCheck(mainWindow, 'periodic').catch(() => {}) }, 4 * 60 * 60 * 1000)

  // Automatic install-on-quit uses the SAME gated revalidation + artifact checks.
  // Attempt a gated install AT MOST ONCE on normal app exit; always finish the
  // original exit (bounded fallback, no recursive quit loop, no duplicate launch).
  let quitGuardActive = false
  let quitInstallHandled = false
  const QUIT_FALLBACK_MS = 6000
  app.on('will-quit', (event) => {
    if (!gatedUpdater || quitGuardActive || quitInstallHandled) return
    if (gatedUpdater.isInstallAttempted && gatedUpdater.isInstallAttempted()) return // explicit install in progress
    if (!gatedUpdater.getDownloaded()) return
    event.preventDefault()
    quitGuardActive = true
    let finished = false
    const finishQuit = () => {
      if (finished) return
      finished = true
      // finish original exit WITHOUT installing on any failure; quitInstallHandled
      // prevents re-entering; app.quit re-fires will-quit but we return early.
      app.quit()
    }
    const fallback = setTimeout(finishQuit, QUIT_FALLBACK_MS)
    Promise.resolve(gatedUpdater.installOnQuit())
      .catch(() => ({ attempted: false, success: false }))
      .then((result) => {
        // NOTE: installer, if any, was invoked at most once inside installOnQuit;
        // success here is handoff, NOT proof installation completed.
        void result
      })
      .finally(() => {
        clearTimeout(fallback)
        quitInstallHandled = true
        // On a gated install attempt, installer owns app teardown on success; on
        // any failure finish original exit WITHOUT installing. Always bounded.
        if (!(gatedUpdater && gatedUpdater.isInstallAttempted && gatedUpdater.isInstallAttempted())) finishQuit()
        else { finished = true; app.quit() }
        quitGuardActive = false
      })
  })
}

/** @returns {import('electron').BrowserWindow} */
function createWindow() {
  if (persistentMainWindow && !persistentMainWindow.isDestroyed()) return persistentMainWindow
  startupTrace('window-create-start')
  const existingSplashWindow = activeSplashWindow && !activeSplashWindow.isDestroyed()
    ? activeSplashWindow
    : null
  const appIcon = createAppLogoNativeImage() || undefined
  const splashWindow = existingSplashWindow || createStartupSplashWindow()

  // Check every option against Electron, with only its exact-optional icon
  // incompatibility represented in this local view. The producer returns
  // NativeImage|null; preserve the existing own `icon` property when absent.
  const mainWindowOptions = /** @satisfies {BrowserWindowOptionsWithExpectedIcon} */ ({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: APP_WINDOW_TITLE,
    // Native chrome stays outside web content, so dialogs cannot sit behind a drag overlay.
    frame: true,
    titleBarStyle: 'default',
    icon: appIcon,
    webPreferences: {
      preload: join(currentDir, '../preload/index.mjs'),
      // sandbox: false required - electron-vite preload uses ESM imports resolved
      // via Node module system, incompatible with sandbox: true in dev HTTP mode.
      // Security enforced via contextIsolation: true (contextBridge) + nodeIntegration: false.
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  // Electron's constructor type excludes an explicitly present undefined icon;
  // this call-boundary assertion retains the checked options and own property.
  const mainWindow = new BrowserWindow(/** @type {import('electron').BrowserWindowConstructorOptions} */ (mainWindowOptions))
  trackBarRendererWindow?.(mainWindow.webContents)
  state.emitAuthRuntimeStatus = (status) => {
    if (BUILD_PRODUCT_ID === 'hospitality-pos' && !workspaceHost.isCloudActive()) return
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('auth:runtime-status', status)
  }
  state.emitAuthRuntimeStatus(db.getAuthRuntimeStatus?.() || state.authRuntimeStatus)

  // -- Proactive Ops AI watcher (lightweight) ---------------------------------
  // Emits ai:alert events to the renderer so Ops AI feels "alive" across screens.
  /** @type {ReturnType<typeof setInterval> | null} */
  let aiWatcherTimer = null
  let lastAttentionSignature = ''

  /** @typedef {{ key: string, type: 'unpaid' | 'briefing', title: string, message: string, action: { label: string, prompt: string }, badge: number }} AiAlertPayload */
  /** @param {AiAlertPayload} payload */
  const emitAiAlert = (payload) => {
    try {
      mainWindow?.webContents?.send('ai:alert', payload)
    } catch {
      // non-fatal
    }
  }

  const computeAttention = async () => {
    // Keep this lightweight; it reads dashboard data, so avoid hot polling.
    // We start with existing dashboard stats + upcoming checkouts heuristics.
    const stats = /** @type {{unpaid_count?: unknown, unpaidCount?: unknown, outstanding_total?: unknown, outstandingTotal?: unknown} | null} */ (await db.getDashboardStats().catch(() => null))
    /** The producer returns cached/query booking rows with check_out; values remain unvalidated. */
    /** @type {{today?: Array<{check_out?: unknown}>, tomorrow?: unknown[], dayAfter?: unknown[]}} */
    const upcoming = await db.getUpcomingCheckins().catch(() => ({ today: [], tomorrow: [], dayAfter: [] }))

    // The current dashboard producer returns snake_case values; retain the
    // existing camelCase compatibility reads without treating either shape as
    // runtime-validated.
    const unpaidCount = Number(stats?.unpaid_count || stats?.unpaidCount || 0)
    const outstandingTotal = Number(stats?.outstanding_total || stats?.outstandingTotal || 0)
    const checkoutsToday = Array.isArray(upcoming?.today)
      ? upcoming.today.filter((b) => String(b.check_out || '').slice(0, 10) === new Date().toISOString().slice(0, 10)).length
      : 0

    return {
      unpaidCount,
      outstandingTotal,
      checkoutsToday
    }
  }

  const startAiWatcher = () => {
    if (BUILD_PRODUCT_ID === 'hospitality-pos') return
    if (aiWatcherTimer) return
    aiWatcherTimer = setInterval(async () => {
      try {
        const user = db.getCurrentUser?.() || null
        if (!user) return // no session

        const attention = await computeAttention()
        const signature = JSON.stringify(attention)
        if (signature === lastAttentionSignature) return
        lastAttentionSignature = signature

        // Emit targeted alerts (proactive suggestions)
        if (attention.unpaidCount > 0) {
          emitAiAlert({
            key: `unpaid:${attention.unpaidCount}:${Math.round(attention.outstandingTotal)}`,
            type: 'unpaid',
            title: 'Unpaid bookings',
            message: `${attention.unpaidCount} booking(s) still owe money. Outstanding ~${(attention.outstandingTotal || 0).toFixed(2)}.`,
            action: { label: 'Review', prompt: 'Show unpaid bookings.' },
            badge: Math.min(99, attention.unpaidCount)
          })
        }
      } catch {
        // silent: watcher is best-effort
      }
    }, 5 * 60_000)

    // Initial pulse a few seconds after boot
    setTimeout(() => {
      computeAttention().then((attention) => {
        const unpaidCount = Number(attention?.unpaidCount || 0)
        const outstandingTotal = Number(attention?.outstandingTotal || 0)
        if (unpaidCount > 0) {
          emitAiAlert({
            key: `briefing:unpaid:${unpaidCount}:${Math.round(outstandingTotal)}`,
            type: 'briefing',
            title: 'Daily briefing',
            message: `${unpaidCount} unpaid booking(s) detected. Tap to open Ops AI.`,
            action: { label: 'Open', prompt: "What needs my attention right now?" },
            badge: Math.min(99, unpaidCount)
          })
        }
      }).catch(() => {})
    }, 6000)
  }

  let didShowWindow = false
  const closeSplashWindow = () => {
    const currentSplash = activeSplashWindow && !activeSplashWindow.isDestroyed()
      ? activeSplashWindow
      : splashWindow
    if (currentSplash.isDestroyed()) return
    try {
      currentSplash.destroy()
    } catch {
      // best-effort
    }
  }
  /** @param {string} reason */
  const showWindowSafely = (reason) => {
    if (didShowWindow || mainWindow.isDestroyed()) return
    didShowWindow = true
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] show requested:', reason)
    mainWindow.show()
    mainWindowVisible = true
    mainWindow.focus()
    mainWindow.webContents.focus()
    if (localWorkspaceRendererReady) completeLocalWorkspaceHandoffs()
    closeSplashWindow()
  }

  mainWindow.on('ready-to-show', () => {
    startupTrace('window-ready-to-show')
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] ready-to-show')
    showWindowSafely('ready-to-show')
    closeSplashWindow()
  })

  // Keep the native loading screen visible; never expose the blank renderer on
  // a timer. The HTML fallback has its own local retry state if modules stall.
  setTimeout(() => {
    if (!didShowWindow) {
      console.warn('[STARTUP] window-ready-timeout', { at_ms: Date.now() })
      showStartupProblem('The application is taking longer than expected. Your saved records are unchanged. Restart to try again.')
    }
  }, 15000)

  mainWindow.on('show', closeSplashWindow)
  mainWindow.on('closed', closeSplashWindow)
  mainWindow.on('closed', () => { state.emitAuthRuntimeStatus = undefined })
  mainWindow.on('closed', () => {
    if (persistentMainWindow === mainWindow) persistentMainWindow = null
    mainWindowVisible = false
  })

  mainWindow.webContents.on('did-finish-load', () => {
    startupTrace('renderer-document-loaded')
    console.log('[WINDOW] did-finish-load', mainWindow.webContents.getURL())
  })

  mainWindow.webContents.on('dom-ready', () => startupTrace('renderer-dom-ready'))
  mainWindow.webContents.on('console-message', (_event, level, message) => {
    if (typeof message === 'string' && message.startsWith('[STARTUP]')) {
      startupTrace('renderer-mark', { level, message: message.slice(0, 400) })
    }
  })
  mainWindow.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (isMainFrame) startupTrace('renderer-navigation-start', { url, isInPlace })
  })

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    console.error('[WINDOW] did-fail-load', {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame
    })
    if (isMainFrame) showStartupProblem('The application screen could not be opened. Your saved records are unchanged. Restart to try again.')
  })

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[WINDOW] render-process-gone', details)
    showStartupProblem('The application screen stopped responding. Your saved records are unchanged. Restart to try again.')
  })

  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level <= 2 || String(message || '').includes('preload')) {
      console.log('[RENDERER]', { level, message, line, sourceId })
    }
  })

  /** @param {string} reason */
  const sendFocusRecovery = (reason) => {
    if (mainWindow.isDestroyed()) return
    if (INPUT_FOCUS_DEBUG) {
      console.log('[WINDOW] focus recovery signal:', {
        reason,
        visible: mainWindow.isVisible(),
        focused: mainWindow.isFocused(),
        minimized: mainWindow.isMinimized()
      })
    }
    mainWindow.webContents.send('window:focus-recovery', {
      reason,
      at: new Date().toISOString()
    })
  }

  mainWindow.on('focus', () => {
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] focus')
    sendFocusRecovery('focus')
  })
  mainWindow.on('blur', () => {
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] blur')
  })
  mainWindow.on('minimize', () => {
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] minimize')
  })
  mainWindow.on('restore', () => {
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] restore')
    sendFocusRecovery('restore')
  })
  mainWindow.on('show', () => {
    if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] show')
  })

  try {
    ipcMain.removeHandler('window:repairInputFocus')
  } catch {
    // handler may not exist yet
  }
  // The optional renderer reason is only logged; keep its raw IPC value unknown.
  // The handler returns success or the existing unnormalized error payload.
  ipcMain.handle('window:repairInputFocus', /** @param {import('electron').IpcMainInvokeEvent} event @param {unknown} [reason] @returns {Promise<{success: true} | {success: false, error: unknown}>} */ async (event, reason = 'renderer-request') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return { success: false, error: 'Window is not available.' }
    try {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      win.focus()
      win.webContents.focus()
      // Send a dummy Shift key event to wake Chromium's compositor/input pipeline
      // when the focused element appears focused but won't accept keyboard input.
      // This is a known Electron-on-Windows issue that minimize/restore normally fixes,
      // but this synthetic event achieves the same reset without visual disruption.
      try {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' })
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' })
      } catch {
        // non-fatal - may not be available in all Electron versions
      }
      if (INPUT_FOCUS_DEBUG) console.log('[WINDOW] repaired input focus:', reason)
      return { success: true }
    } catch (error) {
      return { success: false, error: /** @type {Error} */ (error)?.message || 'Could not repair input focus.' }
    }
  })

  // Right-click context menu with cut/copy/paste/select-all
  mainWindow.webContents.on('context-menu', (_e, params) => {
    /** @type {import('electron').MenuItemConstructorOptions[]} */
    const items = []
    if (params.isEditable) {
      if (params.selectionText.length > 0) items.push({ label: 'Cut', role: 'cut' })
      items.push({ label: 'Copy', role: 'copy', enabled: params.selectionText.length > 0 })
      items.push({ label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste })
      items.push({ type: 'separator' })
      items.push({ label: 'Select All', role: 'selectAll' })
    } else if (params.selectionText.length > 0) {
      items.push({ label: 'Copy', role: 'copy' })
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: mainWindow })
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isSafeExternalUrl(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (handleStartupRetry(event, url, mainWindow.webContents, isAllowedAppNavigation)) return
    if (isAllowedAppNavigation(url)) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) shell.openExternal(url)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    startupTrace('renderer-load-url', { development: true })
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    startupTrace('renderer-load-file', { development: false })
    mainWindow.loadFile(join(currentDir, '../renderer/index.html'))
  }

  // Start proactive Ops AI watcher once window exists.
  // It emits ai:alert events consumed by the floating UI layer.
  startAiWatcher()

  persistentMainWindow = mainWindow
  return mainWindow
}

const POS_DISPLAY_ROUTES = {
  customer: '/pos/customer-display',
  kitchen: '/pos/kitchen-display',
  bar: '/pos/bar-display'
}

const POS_DISPLAY_TITLES = {
  customer: 'Customer Display',
  kitchen: 'Kitchen Tickets',
  bar: 'Bar Tickets'
}

const POS_DISPLAY_LAYOUTS_FILENAME = 'pos-display-layouts.json'

/** @param {unknown} kind @returns {{ width: number, height: number }} */
function getDefaultPosDisplaySize(kind) {
  return kind === 'customer'
    ? { width: 1024, height: 720 }
    : { width: 1280, height: 800 }
}

/** @returns {string} */
function getPosDisplayLayoutsPath() {
  return join(app.getPath('userData'), POS_DISPLAY_LAYOUTS_FILENAME)
}

/** @returns {Record<string, PosDisplayLayoutExpectedData | undefined>} */
function readPosDisplayLayouts() {
  const layouts = readStartupJson(getPosDisplayLayoutsPath(), {})
  // Persisted JSON is still unvalidated; this expected-data view reflects the
  // fields written by savePosDisplayWindowLayout and keeps leaves unknown.
  return layouts && typeof layouts === 'object' && !Array.isArray(layouts) ? /** @type {Record<string, PosDisplayLayoutExpectedData | undefined>} */ (layouts) : {}
}

/** @param {unknown} layouts */
function writePosDisplayLayouts(layouts) {
  writeStartupJson(getPosDisplayLayoutsPath(), layouts && typeof layouts === 'object' ? layouts : {})
}

/** @param {unknown} bounds @returns {{ x: number, y: number, width: number, height: number } | null} */
function normalizeDisplayBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null
  const sourceBounds = /** @type {Record<string, unknown>} */ (bounds)
  const x = Number(sourceBounds.x)
  const y = Number(sourceBounds.y)
  const width = Number(sourceBounds.width)
  const height = Number(sourceBounds.height)
  if (![x, y, width, height].every(Number.isFinite)) return null
  if (width < 480 || height < 320) return null
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/** @param {unknown} displayId @returns {import('electron').Display | null} */
function getDisplayById(displayId) {
  if (displayId === null || displayId === undefined || displayId === '') return null
  return screen.getAllDisplays().find((display) => String(display.id) === String(displayId)) || null
}

/** @param {import('electron').Rectangle | null} a @param {import('electron').Rectangle | null} b @returns {boolean} */
function boundsIntersect(a, b) {
  if (!a || !b) return false
  return a.x < b.x + b.width
    && a.x + a.width > b.x
    && a.y < b.y + b.height
    && a.y + a.height > b.y
}

/** @param {unknown} kind @param {import('electron').Display} display @param {boolean} fullScreen @returns {import('electron').Rectangle} */
function centerBoundsOnDisplay(kind, display, fullScreen) {
  const area = fullScreen ? display.bounds : display.workArea
  if (fullScreen) {
    return {
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height
    }
  }

  const defaultSize = getDefaultPosDisplaySize(kind)
  const width = Math.min(defaultSize.width, area.width)
  const height = Math.min(defaultSize.height, area.height)
  return {
    x: area.x + Math.max(0, Math.round((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.round((area.height - height) / 2)),
    width,
    height
  }
}

/**
 * @typedef {{ bounds: import('electron').Rectangle | null, fullScreen: boolean, restored: boolean, displayId: number | null }} SavedDisplayWindowState
 * Persisted local JSON view written by savePosDisplayWindowLayout; it is not validated on read.
 * @typedef {{ kind?: unknown, bounds?: unknown, displayId?: unknown, displayLabel?: unknown, fullScreen?: unknown, updated_at?: unknown }} PosDisplayLayoutExpectedData
 * @param {string} kind
 * @param {{ displayId?: unknown, fullScreen?: unknown }} [options]
 * @returns {SavedDisplayWindowState}
 */
function getSavedDisplayWindowState(kind, options = {}) {
  // The local JSON writer stores these fields; persisted JSON is not validated here.
  const saved = /** @type {PosDisplayLayoutExpectedData} */ (readPosDisplayLayouts()[kind] || {})
  const requestedDisplay = getDisplayById(options?.displayId)
  const savedFullScreen = saved.fullScreen === true
  const fullScreen = options?.fullScreen === true || (options?.fullScreen === undefined && savedFullScreen)

  if (requestedDisplay) {
    return {
      bounds: centerBoundsOnDisplay(kind, requestedDisplay, fullScreen),
      fullScreen,
      restored: false,
      displayId: requestedDisplay.id
    }
  }

  const savedBounds = normalizeDisplayBounds(saved.bounds)
  const displays = screen.getAllDisplays()
  const savedDisplay = getDisplayById(saved.displayId)
  const boundsStillVisible = savedBounds && displays.some((display) => boundsIntersect(display.bounds, savedBounds))
  if (savedBounds && boundsStillVisible) {
    return {
      bounds: fullScreen && savedDisplay ? centerBoundsOnDisplay(kind, savedDisplay, true) : savedBounds,
      fullScreen,
      restored: true,
      displayId: savedDisplay?.id || screen.getDisplayMatching(savedBounds)?.id || null
    }
  }

  if (savedDisplay) {
    return {
      bounds: centerBoundsOnDisplay(kind, savedDisplay, fullScreen),
      fullScreen,
      restored: true,
      displayId: savedDisplay.id
    }
  }

  return {
    bounds: null,
    fullScreen: options?.fullScreen === true,
    restored: false,
    displayId: null
  }
}

/** @param {string} kind @param {import('electron').BrowserWindow} displayWindow */
function savePosDisplayWindowLayout(kind, displayWindow) {
  if (!displayWindow || displayWindow.isDestroyed()) return
  const bounds = normalizeDisplayBounds(displayWindow.getBounds())
  if (!bounds) return
  const display = screen.getDisplayMatching(bounds)
  const layouts = readPosDisplayLayouts()
  layouts[kind] = {
    kind,
    displayId: display?.id || null,
    displayLabel: display?.label || '',
    bounds,
    fullScreen: displayWindow.isFullScreen(),
    updated_at: new Date().toISOString()
  }
  writePosDisplayLayouts(layouts)
}

/** @param {string} kind @param {import('electron').BrowserWindow} displayWindow */
function rememberPosDisplayWindow(kind, displayWindow) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => savePosDisplayWindowLayout(kind, displayWindow), 350)
  }

  displayWindow.on('move', scheduleSave)
  displayWindow.on('resize', scheduleSave)
  displayWindow.on('enter-full-screen', scheduleSave)
  displayWindow.on('leave-full-screen', scheduleSave)
  displayWindow.on('maximize', scheduleSave)
  displayWindow.on('unmaximize', scheduleSave)
  displayWindow.on('restore', scheduleSave)
  displayWindow.on('close', () => {
    if (saveTimer) clearTimeout(saveTimer)
    savePosDisplayWindowLayout(kind, displayWindow)
  })
}

/** @returns {Array<{ id: string, label: string, isPrimary: boolean, bounds: import('electron').Rectangle, workArea: import('electron').Rectangle, scaleFactor: number }>} */
function listPosSystemDisplays() {
  const primaryId = screen.getPrimaryDisplay()?.id
  return screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    label: display.label || `Display ${index + 1}`,
    isPrimary: display.id === primaryId,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor
  }))
}

/** @param {Record<string, unknown>} [fallback] @returns {Promise<Record<string, unknown>>} */
async function getReceiptBusinessSettings(fallback = {}) {
  try {
    const settings = await db.getSettings()
    return { ...(settings || {}), ...(fallback || {}) }
  } catch {
    return fallback || {}
  }
}

/**
 * @param {string} [kind]
 * @param {{ displayId?: unknown, fullScreen?: unknown }} [options]
 * @returns {{ success: true, kind: string, fullScreen: boolean, restored: boolean, displayId: number | null }}
 */
function openPosDisplayWindow(kind = 'customer', options = {}) {
  // Object.hasOwn above establishes that the dynamic value is one of the
  // fixed route-map keys; the type view does not add runtime validation.
  const displayKind = /** @type {keyof typeof POS_DISPLAY_ROUTES} */ (Object.hasOwn(POS_DISPLAY_ROUTES, kind) ? kind : 'customer')
  const windowState = getSavedDisplayWindowState(displayKind, options || {})
  const defaultSize = getDefaultPosDisplaySize(displayKind)
  const windowBounds = windowState.bounds || defaultSize
  const openFullScreen = windowState.fullScreen === true
  const appIcon = createAppLogoNativeImage() || undefined
  // Check every option against Electron while modeling the icon value returned
  // by createAppLogoNativeImage; keep the existing own property either way.
  const displayWindowOptions = /** @satisfies {BrowserWindowOptionsWithExpectedIcon} */ ({
    ...windowBounds,
    minWidth: 800,
    minHeight: 560,
    autoHideMenuBar: true,
    fullscreen: openFullScreen,
    title: `${APP_BRAND_NAME} - ${POS_DISPLAY_TITLES[displayKind]}`,
    icon: appIcon,
    webPreferences: {
      preload: join(currentDir, '../preload/index.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  // The constructor omits undefined from its exact-optional icon type, while
  // runtime compatibility requires passing this checked object unchanged.
  const displayWindow = new BrowserWindow(/** @type {import('electron').BrowserWindowConstructorOptions} */ (displayWindowOptions))
  trackBarRendererWindow?.(displayWindow.webContents)
  rememberPosDisplayWindow(displayKind, displayWindow)

  displayWindow.webContents.setWindowOpenHandler((details) => {
    if (isSafeExternalUrl(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })
  displayWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppNavigation(url)) return
    event.preventDefault()
    if (isSafeExternalUrl(url)) shell.openExternal(url)
  })

  const route = POS_DISPLAY_ROUTES[displayKind]
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    displayWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${route}`)
  } else {
    displayWindow.loadFile(join(currentDir, '../renderer/index.html'), { hash: route })
  }
  if (openFullScreen) displayWindow.setFullScreen(true)
  displayWindow.show()
  savePosDisplayWindowLayout(displayKind, displayWindow)
  return {
    success: true,
    kind: displayKind,
    fullScreen: openFullScreen,
    restored: windowState.restored,
    displayId: windowState.displayId || null
  }
}

const EXPORT_SECTION_LABELS = {
  bookings: 'Bookings',
  customers: 'Guests',
  rooms: 'Rooms',
  expenses: 'Expenses',
  posOrders: 'POS Orders',
  bookingInvoices: 'Booking Invoices',
  quotations: 'Quotations',
  maintenance: 'Maintenance',
  inventoryItems: 'Inventory Items',
  inventoryPurchases: 'Inventory Purchases',
  supplyItems: 'Supply Items',
  supplyPurchases: 'Supply Purchases',
  conferenceBookings: 'Conference',
  dayUseEntries: 'Day Use & Facility Access',
  users: 'Staff',
  activityLog: 'Activity Log',
  menuItems: 'Menu Items',
  recipes: 'Recipes',
  suppliers: 'Suppliers',
  purchaseOrders: 'Purchase Orders',
  stockMovements: 'Stock Movements',
  shifts: 'Shifts',
  cashDrawerSessions: 'Cash Drawer Sessions',
  checklists: 'Checklists',
  alerts: 'Alerts'
}

const EXPORT_PRESETS = {
  full: Object.keys(EXPORT_SECTION_LABELS),
  finance: ['bookingInvoices', 'expenses', 'posOrders', 'inventoryPurchases', 'supplyPurchases', 'conferenceBookings', 'dayUseEntries'],
  bookingGuest: ['bookings', 'customers', 'bookingInvoices', 'quotations'],
  operations: ['rooms', 'maintenance', 'inventoryItems', 'inventoryPurchases', 'supplyItems', 'supplyPurchases', 'conferenceBookings', 'dayUseEntries'],
  inventory: ['inventoryItems', 'inventoryPurchases', 'supplyItems', 'supplyPurchases'],
  restaurant_full: ['menuItems', 'recipes', 'inventoryItems', 'inventoryPurchases', 'suppliers', 'purchaseOrders', 'stockMovements', 'posOrders', 'expenses', 'users', 'shifts', 'cashDrawerSessions', 'checklists', 'alerts', 'customers', 'activityLog'],
  restaurant_dailyClose: ['posOrders', 'expenses', 'shifts', 'cashDrawerSessions', 'checklists', 'alerts'],
  restaurant_sales: ['posOrders', 'expenses', 'cashDrawerSessions', 'customers'],
  restaurant_stock: ['inventoryItems', 'inventoryPurchases', 'recipes', 'stockMovements'],
  restaurant_purchasing: ['suppliers', 'purchaseOrders', 'inventoryPurchases'],
  restaurant_staff: ['users', 'shifts', 'activityLog'],
  restaurant_customers: ['customers', 'activityLog']
}

/**
 * @typedef {{completed_sale_count?: unknown, gross_sales?: unknown, net_recorded_sales?: unknown, returns?: unknown, void_count?: unknown, tips?: unknown, tender_totals?: unknown}} DailyCloseControlSnapshot
 * @typedef {{lodgeName?: unknown, companyName?: unknown, date?: unknown, currency?: unknown, controls?: DailyCloseControlSnapshot, reportRunId?: unknown, dataHash?: unknown, generatedAt?: unknown}} DailyCloseSummaryOptions
 */
/** @param {DailyCloseSummaryOptions} [param0] @returns {string} */
function buildDailyCloseSummaryPdfHtml({ lodgeName = '', companyName = '', date = '', currency = 'P', controls = {}, reportRunId = '', dataHash = '', generatedAt = new Date().toLocaleString() } = {}) {
  const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
  /** @param {unknown} value */
  const money = (value) => formatReportMoney(currency, value)
  const tenderTotals = /** @type {{}} */ (controls.tender_totals || {})
  const tenderRows = Object.entries(tenderTotals).map(([method, value]) => `<tr><td>${escapeHtml(method)}</td><td class="num">${escapeHtml(money(value))}</td></tr>`).join('') || '<tr><td colspan="2">No certified tenders.</td></tr>'
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(resolvedLodge)} - Daily close ${escapeHtml(date)}</title><style>@page{size:A4;margin:16mm}body{font:12px Arial;color:#172033}header{border-bottom:2px solid #172033;padding-bottom:12px}h1{font-size:22px;margin:0 0 5px}h2{font-size:14px;margin:22px 0 8px}.meta{color:#64748b;display:flex;gap:14px;flex-wrap:wrap}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0}.card{border:1px solid #dbe3ec;border-radius:8px;padding:10px;background:#f8fafc}.label{color:#64748b;font-size:9px;text-transform:uppercase;font-weight:700}.value{font-size:18px;font-weight:800;margin-top:4px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #e2e8f0;padding:7px;text-align:left}th{background:#f1f5f9}.num{text-align:right}.notice{padding:10px;border:1px solid #a7f3d0;background:#ecfdf5;border-radius:8px;margin-top:18px}</style></head><body><header><h1>${escapeHtml(resolvedLodge)} — Daily close summary</h1><div class="meta"><span>Business date: ${escapeHtml(date)}</span><span>Generated: ${escapeHtml(generatedAt)}</span><span>Report run: ${escapeHtml(reportRunId)}</span><span>Dataset hash: ${escapeHtml(dataHash)}</span></div></header><div class="notice"><strong>COMPLETE server-authoritative summary.</strong> Cash-up remains blind to operators; this document contains only the certified close controls available to the authorised report viewer.</div><div class="cards"><div class="card"><div class="label">Completed sales</div><div class="value">${escapeHtml(controls.completed_sale_count || 0)}</div></div><div class="card"><div class="label">Gross sales</div><div class="value">${escapeHtml(money(controls.gross_sales))}</div></div><div class="card"><div class="label">Net recorded sales</div><div class="value">${escapeHtml(money(controls.net_recorded_sales))}</div></div><div class="card"><div class="label">Returns</div><div class="value">${escapeHtml(money(controls.returns))}</div></div><div class="card"><div class="label">Voids</div><div class="value">${escapeHtml(controls.void_count || 0)}</div></div><div class="card"><div class="label">Tips</div><div class="value">${escapeHtml(money(controls.tips))}</div></div></div><h2>Certified tender totals</h2><table><thead><tr><th>Method</th><th class="num">Amount</th></tr></thead><tbody>${tenderRows}</tbody></table><p style="color:#64748b">This printout does not expose expected drawer cash or variance to the operator. Those remain manager-only controls in the cash-up review workflow.</p></body></html>`
}

// These sections can assert financial, stock, payroll-supporting, or cash
// truth.  A workbook containing any of them must never silently substitute a
// cache or an empty fallback for a failed authoritative read.
const FINANCIAL_EXPORT_SECTIONS = new Set([
  'bookings',
  'expenses',
  'posOrders',
  'bookingInvoices',
  'inventoryPurchases',
  'supplyPurchases',
  'conferenceBookings',
  'dayUseEntries',
  'purchaseOrders',
  'stockMovements',
  'shifts',
  'cashDrawerSessions'
])

/**
 * @typedef {keyof typeof EXPORT_SECTION_LABELS} ExportSectionKey
 * @typedef {keyof typeof EXPORT_PRESETS} ExportPresetKey
 * @typedef {{preset?: unknown, sections?: unknown[], startDate?: string, endDate?: string, privacyMode?: unknown, onProgress?: unknown}} FullExportOptionsExpectedData
 * @typedef {{preset: ExportPresetKey, sections: ExportSectionKey[], startDate: string, endDate: string, privacyMode: boolean, requiresComplete: boolean}} NormalizedFullExportOptions
 * @typedef {{stage: string} | {stage: string, current: number|null, total: number|null}} FullExportProgress
 * @typedef {{section: ExportSectionKey, label: string, status: 'COMPLETE'|'INCOMPLETE'|'FAILED', source: 'server'|'local-cache'|'unknown'|'unavailable'|'not-loaded', row_count: number, error: unknown|null}} FullExportSectionStatus
 * @typedef {{row_count?: unknown, rowCount?: unknown, _complete?: unknown, complete?: unknown, source?: unknown}} FullExportReadStatusView
 * @typedef {{id: string, name?: string|null, item_name?: string|null}} FullExportInventoryItemNameExpectedData
 * @typedef {{clock_in: string, clock_out?: string|null, staff_name?: string|null, name?: string|null, role?: string|null, opened_at?: string|null, closed_at?: string|null}} FullExportShiftExpectedData
 * @typedef {{item_id?: string|null, item_name?: unknown}} FullExportPurchaseExpectedData
 * Expected read views for the existing inventory/supply workbook projections.
 * Values remain unknown because these arrays may include cached or queued rows;
 * these views do not validate those rows.
 * @typedef {{name?: unknown, item_name?: unknown, category?: unknown, current_stock?: unknown, stock_quantity?: unknown, reorder_level?: unknown, unit?: unknown, updated_at?: unknown}} FullExportStockItemExpectedData
 * @typedef {{item_name?: unknown, purchase_date?: unknown, created_at?: unknown, quantity?: unknown, quantity_purchased?: unknown, unit_cost?: unknown, total_cost?: unknown, total?: unknown, supplier?: unknown, notes?: unknown}} FullExportStockPurchaseExpectedData
 * Workbook projections below consume arrays returned by the named database
 * readers in collectFullExportData. These views name fields the workbook
 * already reads; remote/cache values remain unvalidated and leaves stay unknown.
 * @typedef {{booking_number: unknown, customer_name: unknown, room_number: unknown, check_in: unknown, check_out: unknown, status: unknown, payment_status: unknown, total_amount: unknown, charges_total: unknown, amount_paid: unknown, payment_method: unknown, notes: unknown, created_at: unknown}} FullExportBookingWorkbookReadView
 * @typedef {{id: unknown, name: unknown, full_name?: unknown, email: unknown, phone: unknown, id_number: unknown, nationality: unknown, is_blacklisted: unknown}} FullExportCustomerWorkbookReadView
 * @typedef {{id: unknown, room_number: unknown, room_type: unknown, rate_per_night: unknown, rate?: unknown, max_occupancy: unknown, max_adults?: unknown, max_children?: unknown, capacity_adults: unknown, capacity_children: unknown, status: unknown}} FullExportRoomWorkbookReadView
 * @typedef {{date: unknown, category: unknown, description: unknown, amount: unknown, paid_by: unknown}} FullExportExpenseWorkbookReadView
 * @typedef {{created_at: unknown, walk_in_name: unknown, room_id: unknown, room_number?: unknown, pos_order_items?: {quantity: unknown, item_name: unknown}[] | null, payment_method: unknown, total: unknown}} FullExportPosOrderWorkbookReadView
 * @typedef {{quotation_number: unknown, customer_name: unknown, customer_email: unknown, customer_phone: unknown, quotation_type: unknown, event_name: unknown, room_name: unknown, room_number: unknown, check_in: unknown, check_out: unknown, event_daily_rate: unknown, status: unknown, total_amount: unknown, created_at: unknown}} FullExportQuotationWorkbookReadView
 * @typedef {{created_at: unknown, room_number: unknown, issue: unknown, description: unknown, priority: unknown, status: unknown, assigned_to_name: unknown, resolved_at: unknown}} FullExportMaintenanceWorkbookReadView
 * @typedef {{id: unknown, booking_date: unknown, start_time: unknown, end_time: unknown, client_name: unknown, company: unknown, attendees: unknown, setup_type: unknown, room_name: unknown, includes_catering: unknown, catering_notes: unknown, total_amount: unknown, deposit_paid: unknown, payment_status: unknown, payment_method: unknown, notes: unknown, created_at: unknown, updated_at: unknown, lodge_id: unknown, event_name?: unknown, customer_name?: unknown, event_date?: unknown, check_in?: unknown, status?: unknown, guest_count?: unknown}} FullExportConferenceBookingWorkbookReadView
 * @typedef {{extras?: {name?: unknown, quantity?: unknown, unit_price?: unknown}[] | null}} FullExportDayUseWorkbookReadView
 * @typedef {{name: unknown, item_name: unknown, category: unknown, selling_price: unknown, price: unknown, is_available: unknown, description: unknown}} FullExportMenuItemWorkbookReadView
 * @typedef {{name: unknown, recipe_name: unknown, menu_item_name: unknown, menu_item: unknown, ingredient_name: unknown, ingredient: unknown, quantity: unknown, unit: unknown, unit_cost: unknown, cost: unknown}} FullExportRecipeWorkbookReadView
 * @typedef {{name: unknown, contact_person: unknown, phone: unknown, email: unknown, category: unknown}} FullExportSupplierWorkbookReadView
 * @typedef {{po_number: unknown, id: unknown, supplier_name: unknown, supplier: unknown, status: unknown, total: unknown, total_amount: unknown, created_at: unknown, approved_at: unknown, received_at: unknown}} FullExportPurchaseOrderWorkbookReadView
 * @typedef {{cashier_name: unknown, opened_at: unknown, closed_at: unknown, opening_float: unknown, closing_total: unknown, declared_total: unknown, variance: unknown}} FullExportCashDrawerWorkbookReadView
 * @typedef {{checklist_type: unknown, status: unknown, items: {is_completed: unknown}[] | null, created_at: unknown}} FullExportChecklistWorkbookReadView
 * @typedef {{severity: unknown, alert_type: unknown, message: unknown, status: unknown, created_at: unknown, resolved_at: unknown}} FullExportAlertWorkbookReadView
 * @typedef {{is_completed: unknown}} FullExportChecklistItemWorkbookReadView
 * The inventory movement producer returns both decorated live rows and local/derived rows; values remain unknown because the fallback can include persisted cache entries.
 * @typedef {{movement_type?: unknown, quantity?: unknown, created_at?: unknown, date?: unknown, item_name?: unknown, item?: unknown, type?: unknown, reference?: unknown, notes?: unknown}} FullExportMovementWorkbookReadView
 * Local activity-log JSON is read without runtime validation; this view only names fields consumed by the workbook projection.
 * @typedef {{timestamp?: unknown, action?: unknown, details?: unknown, user_email?: unknown}} FullExportActivityLogWorkbookReadView
 * `getUsers()` supplies normalized server/cache rows; the export projection retains expected fields as unknown and does not validate persisted data.
 * @typedef {{name?: unknown, email?: unknown, role?: unknown, pwa_enabled?: unknown, created_at?: unknown}} FullExportUserWorkbookReadView
 * `getBookingInvoices()` projects these values from its booking query and invoice query, filters rows without an invoice number, and calculates the three amounts. Cached/query values remain unvalidated at this export consumer.
 * @typedef {{invoice_number: unknown, check_in: unknown, total_amount: unknown, amount_paid: unknown, balance_due: unknown, customer_name?: unknown, customer_email?: unknown, customer_phone?: unknown, room_number?: unknown, check_out?: unknown, status?: unknown, payment_status?: unknown, issued_at?: unknown}} BookingInvoiceWorkbookReadView
 * Options and returned database/cache rows are expected-data views; this path does not validate arbitrary IPC or persisted data.
 */
/** @param {FullExportOptionsExpectedData} [options] @returns {NormalizedFullExportOptions} */
function normalizeExportOptions(options = {}) {
  const preset = Object.hasOwn(EXPORT_PRESETS, /** @type {PropertyKey} */ (options?.preset)) ? /** @type {ExportPresetKey} */ (options.preset) : 'full'
  const selected = /** @type {ExportSectionKey[]} */ (Array.isArray(options?.sections) && options.sections.length > 0
    ? options.sections.filter((/** @type {unknown} */ section) => Object.hasOwn(EXPORT_SECTION_LABELS, /** @type {PropertyKey} */ (section)))
    : EXPORT_PRESETS[preset]
  )
  return {
    preset,
    sections: [...new Set(selected)],
    // The renderer export form supplies these as strings (or omits them); keep
    // the existing coercion/fallback behavior for other inputs unchanged.
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(options?.startDate || '')) ? /** @type {string} */ (options.startDate) : '2000-01-01',
    endDate: /^\d{4}-\d{2}-\d{2}$/.test(String(options?.endDate || '')) ? /** @type {string} */ (options.endDate) : '2099-12-31',
    privacyMode: options?.privacyMode === true,
    requiresComplete: [...new Set(selected)].some((section) => FINANCIAL_EXPORT_SECTIONS.has(section))
  }
}

/** @param {NormalizedFullExportOptions} options @param {ExportSectionKey} key @returns {boolean} */
function includesSection(options, key) {
  return options.sections.includes(key)
}

/** @param {FullExportOptionsExpectedData} [options] */
async function collectFullExportData(options = {}) {
  const normalized = normalizeExportOptions(options)
  const onProgress = typeof options?.onProgress === 'function'
    ? /** @type {(progress: FullExportProgress) => unknown} */ (options.onProgress)
    : null
  /** @type {Map<ExportSectionKey, FullExportSectionStatus>} */
  const sectionStatus = new Map()
  /** @type {FullExportSectionStatus[]} */
  const sectionFailures = []
  /** @param {unknown} value @returns {number} */
  const rowCount = (value) => Array.isArray(value)
    ? value.length
    : Number((/** @type {FullExportReadStatusView|null|undefined} */ (value))?.row_count ?? (/** @type {FullExportReadStatusView|null|undefined} */ (value))?.rowCount ?? 0)
  /** @param {unknown} value @returns {'local-cache'|'server'|'unknown'} */
  const sourceState = (value) => {
    if ((/** @type {FullExportReadStatusView|null|undefined} */ (value))?._complete === false || (/** @type {FullExportReadStatusView|null|undefined} */ (value))?.complete === false) return 'local-cache'
    if ((/** @type {FullExportReadStatusView|null|undefined} */ (value))?._complete === true || (/** @type {FullExportReadStatusView|null|undefined} */ (value))?.source === 'server') return 'server'
    if (state.isOnline === false) return 'local-cache'
    return 'unknown'
  }
  /**
   * @template {'getInventoryItems'|'getSupplyItems'|'getUsers'|'getActivityLog'|'getPosMenuItems'|'getPosRecipes'|'getPosSuppliers'|'getPosPurchaseOrders'|'getInventoryMovements'|'getShiftHistory'|'getCashDrawerSessions'|'getChecklists'|'getExceptionAlerts'} K
   * @param {K} method
   * @param {Parameters<(typeof db)[K]>} args
   * @returns {ReturnType<(typeof db)[K]>}
   */
  const callDb = (method, ...args) => {
    if (typeof db[method] !== 'function') throw new Error(`Database method ${method} is unavailable; authoritative export cannot continue.`)
    // The indexed method and tuple share K; the assertion restores that correlation after the runtime function guard.
    return (/** @type {(...args: Parameters<(typeof db)[K]>) => ReturnType<(typeof db)[K]>} */ (db[method]))(...args)
  }
  /** @param {string} stage @param {number|null} [current] @param {number|null} [total] */
  const progress = (stage, current = null, total = null) => {
    if (onProgress) onProgress({ stage, current, total })
  }
  /**
   * @template T
   * @param {ExportSectionKey} section
   * @param {() => Promise<T>} loader
   * @param {T|[]} fallback
   * @returns {Promise<T|[]>}
   */
  const safe = async (section, loader, fallback) => {
    const label = EXPORT_SECTION_LABELS[section] || section
    try {
      progress(label)
      const value = await loader()
      const source = sourceState(value)
      const complete = source !== 'local-cache'
      sectionStatus.set(section, {
        section,
        label,
        status: complete ? 'COMPLETE' : 'INCOMPLETE',
        source,
        row_count: rowCount(value),
        error: complete ? null : 'The source returned local or offline data instead of a server-authoritative snapshot.'
      })
      if (!complete) {
        sectionFailures.push(/** @type {FullExportSectionStatus} */ (sectionStatus.get(section)))
      }
      return value
    } catch (error) {
      const failure = /** @type {FullExportSectionStatus} */ ({
        section,
        label,
        status: 'FAILED',
        source: 'unavailable',
        row_count: 0,
        // Preserve the existing raw `.message` preference without validating a thrown value.
        error: (/** @type {{message?: unknown}|null|undefined} */ (error))?.message || String(error)
      })
      sectionStatus.set(section, failure)
      sectionFailures.push(failure)
      console.error(`[EXPORT] ${label} failed:`, (/** @type {{message?: unknown}|null|undefined} */ (error))?.message || error)
      return fallback
    }
  }

  const [bookings, customers, rooms, expenses, posOrders, quotations, bookingInvoices, maintenance, inventoryItems, supplyItems, conferenceBookings, dayUseEntries, users, activityLog] = await Promise.all([
    includesSection(normalized, 'bookings') ? safe('bookings', () => db.getAllBookings(), []) : [],
    includesSection(normalized, 'customers') ? safe('customers', () => db.getAllCustomers(), []) : [],
    includesSection(normalized, 'rooms') ? safe('rooms', () => db.getAllRooms(), []) : [],
    includesSection(normalized, 'expenses') ? safe('expenses', () => db.getExpenses(normalized.startDate, normalized.endDate), []) : [],
    includesSection(normalized, 'posOrders') ? safe('posOrders', () => db.getPosOrders(normalized.startDate, normalized.endDate), []) : [],
    includesSection(normalized, 'quotations') ? safe('quotations', () => db.getAllQuotations(), []) : [],
    includesSection(normalized, 'bookingInvoices') ? safe('bookingInvoices', () => db.getBookingInvoices(), []) : [],
    includesSection(normalized, 'maintenance') ? safe('maintenance', () => db.getMaintenanceTickets(), []) : [],
    includesSection(normalized, 'inventoryItems') || includesSection(normalized, 'inventoryPurchases') ? safe('inventoryItems', () => callDb('getInventoryItems', { export_all: true }), []) : [],
    includesSection(normalized, 'supplyItems') || includesSection(normalized, 'supplyPurchases') ? safe('supplyItems', () => callDb('getSupplyItems', { export_all: true }), []) : [],
    includesSection(normalized, 'conferenceBookings') ? safe('conferenceBookings', () => db.getConferenceBookings(normalized.startDate, normalized.endDate), []) : [],
    includesSection(normalized, 'dayUseEntries') ? safe('dayUseEntries', () => db.getPoolDayUse(normalized.startDate, normalized.endDate), []) : [],
    includesSection(normalized, 'users') ? safe('users', () => callDb('getUsers'), []) : [],
    includesSection(normalized, 'activityLog') ? safe('activityLog', () => callDb('getActivityLog', 5000), []) : []
  ])

  // Database/cache item rows are consumed according to the existing export
  // projection. The view does not imply validation of malformed cached rows.
  /** @type {Map<string|null|undefined, string>} */
  const inventoryNameMap = new Map((/** @type {FullExportStockItemExpectedData[]} */ (/** @type {unknown} */ (inventoryItems || []))).map((/** @type {FullExportStockItemExpectedData} */ item) => [
    /** @type {FullExportInventoryItemNameExpectedData} */ (item).id,
    /** @type {FullExportInventoryItemNameExpectedData} */ (item).name || /** @type {FullExportInventoryItemNameExpectedData} */ (item).item_name || ''
  ]))
  /** @type {Map<string|null|undefined, string>} */
  const supplyNameMap = new Map((/** @type {FullExportStockItemExpectedData[]} */ (/** @type {unknown} */ (supplyItems || []))).map((/** @type {FullExportStockItemExpectedData} */ item) => [
    /** @type {FullExportInventoryItemNameExpectedData} */ (item).id,
    /** @type {FullExportInventoryItemNameExpectedData} */ (item).name || /** @type {FullExportInventoryItemNameExpectedData} */ (item).item_name || ''
  ]))
  const inventoryPurchases = includesSection(normalized, 'inventoryPurchases')
    ? (/** @type {FullExportStockPurchaseExpectedData[]} */ (/** @type {unknown} */ (await safe('inventoryPurchases', () => db.getAllInventoryPurchases(), [])))).map((/** @type {FullExportStockPurchaseExpectedData} */ purchase) => ({
        .../** @type {FullExportPurchaseExpectedData & Record<string, unknown>} */ (purchase),
        item_name: /** @type {FullExportPurchaseExpectedData} */ (purchase).item_name || inventoryNameMap.get(/** @type {FullExportPurchaseExpectedData} */ (purchase).item_id) || ''
      }))
    : []
  const supplyPurchases = includesSection(normalized, 'supplyPurchases')
    ? (/** @type {FullExportStockPurchaseExpectedData[]} */ (/** @type {unknown} */ (await safe('supplyPurchases', () => db.getAllSupplyPurchases(), [])))).map((/** @type {FullExportStockPurchaseExpectedData} */ purchase) => ({
        .../** @type {FullExportPurchaseExpectedData & Record<string, unknown>} */ (purchase),
        item_name: /** @type {FullExportPurchaseExpectedData} */ (purchase).item_name || supplyNameMap.get(/** @type {FullExportPurchaseExpectedData} */ (purchase).item_id) || ''
      }))
    : []

  const menuItems = includesSection(normalized, 'menuItems')
    ? (await safe('menuItems', () => callDb('getPosMenuItems'), []) || [])
    : []
  const recipes = includesSection(normalized, 'recipes')
    ? (await safe('recipes', () => callDb('getPosRecipes'), []) || [])
    : []
  const suppliers = includesSection(normalized, 'suppliers')
    ? (await safe('suppliers', () => callDb('getPosSuppliers'), []) || [])
    : []
  const purchaseOrders = includesSection(normalized, 'purchaseOrders')
    ? (await safe('purchaseOrders', () => callDb('getPosPurchaseOrders', normalized.startDate, normalized.endDate), []) || [])
    : []
  const stockMovements = includesSection(normalized, 'stockMovements')
    ? (await safe('stockMovements', () => callDb('getInventoryMovements', { start_date: normalized.startDate, end_date: normalized.endDate, export_all: true }), []) || [])
    : []
  const shifts = includesSection(normalized, 'shifts')
    ? (await safe('shifts', () => callDb('getShiftHistory', normalized.startDate, normalized.endDate), []) || [])
    : []
  const cashDrawerSessions = includesSection(normalized, 'cashDrawerSessions')
    ? (await safe('cashDrawerSessions', () => callDb('getCashDrawerSessions', normalized.startDate, normalized.endDate), []) || [])
    : []
  const checklists = includesSection(normalized, 'checklists')
    ? (await safe('checklists', () => callDb('getChecklists'), []) || [])
    : []
  const alerts = includesSection(normalized, 'alerts')
    ? (await safe('alerts', () => callDb('getExceptionAlerts'), []) || [])
    : []

  const selectedSections = normalized.sections.map((section) => sectionStatus.get(section) || {
    section,
    label: EXPORT_SECTION_LABELS[section] || section,
    status: 'FAILED',
    source: 'not-loaded',
    row_count: 0,
    error: 'The selected section was not loaded.'
  })
  const completeness = selectedSections.every((section) => section.status === 'COMPLETE') ? 'COMPLETE' : 'INCOMPLETE'
  const exportManifest = {
    schema_version: 'data-export-manifest-v1',
    generated_at: new Date().toISOString(),
    data_cutoff: { start_date: normalized.startDate, end_date: normalized.endDate },
    source_mode: completeness === 'COMPLETE' ? 'server-authoritative' : 'partial-or-unavailable',
    completeness,
    requires_complete: normalized.requiresComplete,
    financial_claim: normalized.requiresComplete,
    sections: selectedSections,
    errors: sectionFailures.filter((failure) => normalized.sections.includes(failure.section))
  }

  return {
    options: normalized,
    bookings,
    customers,
    rooms,
    expenses,
    posOrders,
    quotations,
    bookingInvoices,
    maintenance,
    inventoryItems,
    inventoryPurchases,
    supplyItems,
    supplyPurchases,
    conferenceBookings,
    dayUseEntries,
    users,
    activityLog,
    menuItems,
    recipes,
    suppliers,
    purchaseOrders,
    stockMovements,
    shifts,
    cashDrawerSessions,
    checklists,
    alerts,
    exportManifest
  }
}

/** @param {Awaited<ReturnType<typeof collectFullExportData>>} data The workbook consumes the collector's existing projection; its source row types and values pass through unchanged. */
function buildFullExportWorkbook(data) {
  const wb = XLSX.utils.book_new()
  /** @param {ExportSectionKey} key */
  const hasSection = (key) => !data.options || data.options.sections.includes(key)
  const hidePrivate = data.options?.privacyMode === true
  const exportManifest = data.exportManifest || {
    schema_version: 'data-export-manifest-v1',
    completeness: 'INCOMPLETE',
    source_mode: 'unknown',
    requires_complete: true,
    sections: [],
    errors: [{ error: 'No completeness manifest was produced.' }]
  }
  const manifestRows = [
    { Field: 'Schema version', Value: exportManifest.schema_version || 'data-export-manifest-v1' },
    { Field: 'Completeness', Value: exportManifest.completeness || 'INCOMPLETE' },
    { Field: 'Source mode', Value: exportManifest.source_mode || 'unknown' },
    { Field: 'Financial export', Value: exportManifest.financial_claim === true ? 'YES — server-complete required' : 'NO' },
    { Field: 'Generated at', Value: exportManifest.generated_at || '' },
    { Field: 'Data cutoff', Value: `${exportManifest.data_cutoff?.start_date || ''} to ${exportManifest.data_cutoff?.end_date || ''}` },
    ...(exportManifest.sections || []).map((section) => ({
      Field: `Section: ${section.label || section.section}`,
      Value: `${section.status || 'UNKNOWN'} | ${section.source || 'unknown'} | ${section.row_count || 0} rows${section.error ? ` | ${section.error}` : ''}`
    })),
    ...(exportManifest.errors || []).map((failure) => ({
      Field: `Error: ${failure.label || failure.section || 'unknown'}`,
      Value: failure.error || 'Source failed'
    }))
  ]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(manifestRows), 'Export Manifest')

  if (hasSection('bookings')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportBookingWorkbookReadView[]} */ (/** @type {unknown} */ (data.bookings || []))).map(b => ({
      'Booking #': b.booking_number || '',
      'Guest': b.customer_name || '',
      'Room': b.room_number || '',
      'Check-in': b.check_in || '',
      'Check-out': b.check_out || '',
      'Status': b.status || '',
      'Payment Status': b.payment_status || '',
      'Total': Number(b.total_amount || 0) + Number(b.charges_total || 0),
      'Paid': Number(b.amount_paid || 0),
      'Balance': Math.max(0, Number(b.total_amount || 0) + Number(b.charges_total || 0) - Number(b.amount_paid || 0)),
      'Payment Method': b.payment_method || '',
      'Notes': b.notes || '',
      'Created': b.created_at || ''
    }))
  ), 'Bookings')

  if (hasSection('customers')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportCustomerWorkbookReadView[]} */ (/** @type {unknown} */ (data.customers || []))).map(c => ({
      'Name': c.full_name || '',
      'Email': hidePrivate ? '' : (c.email || ''),
      'Phone': hidePrivate ? '' : (c.phone || ''),
      'ID Number': hidePrivate ? '' : (c.id_number || ''),
      'Nationality': c.nationality || '',
      'Blacklisted': c.is_blacklisted ? 'Yes' : 'No'
    }))
  ), 'Guests')

  if (hasSection('rooms')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportRoomWorkbookReadView[]} */ (/** @type {unknown} */ (data.rooms || []))).map(r => ({
      'Room #': r.room_number || '',
      'Type': r.room_type || '',
      'Rate': Number(r.rate || 0),
      'Max Adults': r.max_adults || '',
      'Max Children': r.max_children || '',
      'Status': r.status || ''
    }))
  ), 'Rooms')

  if (hasSection('expenses')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportExpenseWorkbookReadView[]} */ (/** @type {unknown} */ (data.expenses || []))).map(e => ({
      'Date': e.date || '',
      'Category': e.category || '',
      'Description': e.description || '',
      'Amount': Number(e.amount || 0),
      'Paid By': e.paid_by || ''
    }))
  ), 'Expenses')

  if (hasSection('posOrders')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportPosOrderWorkbookReadView[]} */ (/** @type {unknown} */ (data.posOrders || []))).map(o => ({
      'Date': o.created_at || '',
      'Room / Guest': o.walk_in_name || (o.room_number ? `Room ${o.room_number}` : ''),
      'Items': (o.pos_order_items || []).map(i => `${i.quantity}x ${i.item_name}`).join(', '),
      'Payment': o.payment_method || '',
      'Total': Number(o.total || 0)
    }))
  ), 'POS Orders')

  if (hasSection('bookingInvoices')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {BookingInvoiceWorkbookReadView[]} */ (/** @type {unknown} */ (data.bookingInvoices || []))).map(inv => ({
      'Invoice #': inv.invoice_number || '',
      'Guest': inv.customer_name || '',
      'Guest Email': hidePrivate ? '' : (inv.customer_email || ''),
      'Guest Phone': hidePrivate ? '' : (inv.customer_phone || ''),
      'Room': inv.room_number || '',
      'Check-in': inv.check_in || '',
      'Check-out': inv.check_out || '',
      'Booking Status': inv.status || '',
      'Payment Status': inv.payment_status || '',
      'Total': Number(inv.total_amount || 0),
      'Paid': Number(inv.amount_paid || 0),
      'Balance': Number(inv.balance_due || 0),
      'Issued': inv.issued_at || ''
    }))
  ), 'Booking Invoices')

  if (hasSection('quotations')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportQuotationWorkbookReadView[]} */ (/** @type {unknown} */ (data.quotations || []))).map(q => ({
      'Quotation #': q.quotation_number || '',
      'Guest': q.customer_name || '',
      'Email': hidePrivate ? '' : (q.customer_email || ''),
      'Phone': hidePrivate ? '' : (q.customer_phone || ''),
      'Booking Type': q.quotation_type === 'exclusive_event' ? 'Event / Full Lodge' : 'Room Stay',
      'Event / Group': q.event_name || '',
      'Room': q.quotation_type === 'exclusive_event' ? 'Full Lodge' : (q.room_name || q.room_number || ''),
      'Check-in': q.check_in || '',
      'Check-out': q.check_out || '',
      'Daily Rate': q.quotation_type === 'exclusive_event' ? Number(q.event_daily_rate || 0) : '',
      'Status': q.status || '',
      'Total': Number(q.total_amount || 0),
      'Created': q.created_at || ''
    }))
  ), 'Quotations')

  if (hasSection('maintenance')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportMaintenanceWorkbookReadView[]} */ (/** @type {unknown} */ (data.maintenance || []))).map(ticket => ({
      'Created': ticket.created_at || '',
      'Room': ticket.room_number || '',
      'Issue': ticket.issue || ticket.description || '',
      'Priority': ticket.priority || '',
      'Status': ticket.status || '',
      'Assigned To': ticket.assigned_to_name || '',
      'Resolved At': ticket.resolved_at || ''
    }))
  ), 'Maintenance')

  if (hasSection('inventoryItems')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportStockItemExpectedData[]} */ (/** @type {unknown} */ (data.inventoryItems || []))).map((/** @type {FullExportStockItemExpectedData} */ item) => ({
      'Item': item.name || item.item_name || '',
      'Category': item.category || '',
      'Stock': Number(item.current_stock || item.stock_quantity || 0),
      'Reorder Level': Number(item.reorder_level || 0),
      'Unit': item.unit || '',
      'Updated': item.updated_at || ''
    }))
  ), 'Inventory Items')

  if (hasSection('inventoryPurchases')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (data.inventoryPurchases || []).map((/** @type {FullExportStockPurchaseExpectedData} */ purchase) => ({
      'Item': purchase.item_name || '',
      'Date': purchase.purchase_date || purchase.created_at || '',
      'Quantity': Number(purchase.quantity || purchase.quantity_purchased || 0),
      'Unit Cost': Number(purchase.unit_cost || 0),
      'Total': Number(purchase.total_cost || purchase.total || 0),
      'Supplier': purchase.supplier || '',
      'Notes': purchase.notes || ''
    }))
  ), 'Inventory Purchases')

  if (hasSection('supplyItems')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportStockItemExpectedData[]} */ (/** @type {unknown} */ (data.supplyItems || []))).map((/** @type {FullExportStockItemExpectedData} */ item) => ({
      'Item': item.name || item.item_name || '',
      'Category': item.category || '',
      'Stock': Number(item.current_stock || item.stock_quantity || 0),
      'Unit': item.unit || '',
      'Updated': item.updated_at || ''
    }))
  ), 'Supply Items')

  if (hasSection('supplyPurchases')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (data.supplyPurchases || []).map((/** @type {FullExportStockPurchaseExpectedData} */ purchase) => ({
      'Item': purchase.item_name || '',
      'Date': purchase.purchase_date || purchase.created_at || '',
      'Quantity': Number(purchase.quantity || purchase.quantity_purchased || 0),
      'Unit Cost': Number(purchase.unit_cost || 0),
      'Total': Number(purchase.total_cost || purchase.total || 0),
      'Supplier': purchase.supplier || '',
      'Notes': purchase.notes || ''
    }))
  ), 'Supply Purchases')

  if (hasSection('conferenceBookings')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportConferenceBookingWorkbookReadView[]} */ (/** @type {unknown} */ (data.conferenceBookings || []))).map(entry => ({
      'Event': entry.event_name || '',
      'Customer': entry.customer_name || '',
      'Date': entry.event_date || entry.check_in || '',
      'Status': entry.status || '',
      'Guests': entry.guest_count || '',
      'Total': Number(entry.total_amount || 0)
    }))
  ), 'Conference')

  if (hasSection('dayUseEntries')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportDayUseWorkbookReadView[]} */ (/** @type {unknown} */ (data.dayUseEntries || []))).map((entry) => {
      const row = normalizeDayUseReportRow(entry)
      return {
        'Date': row.date,
        'Guest': row.guest,
        'Template': row.templateName,
        'Activity': row.activityLabel,
        'Status': row.statusLabel,
        'Access': row.accessSummary,
        'Start Time': row.startTime,
        'End Time': row.endTime,
        'Duration (hrs)': row.durationHours,
        'Pricing Mode': row.pricingMode,
        'Package': row.packageName,
        'Resource': row.resourceName,
        'Adults': row.adults,
        'Children': row.children,
        'Extras': row.extrasSummary,
        'Extras Total': row.extrasTotal,
        'Deposit': row.depositAmount,
        'Balance Due': row.balanceDue,
        'Total': row.total,
        'Method': row.paymentMethod,
        'Service Notes': row.serviceNotes,
        'Notes': row.notes
      }
    })), 'Day Use & Facility')

  if (hasSection('dayUseEntries')) {
    const templateMap = new Map()
    const resourceMap = new Map()
    const extrasMap = new Map()
    const balances = []
    for (const entry of /** @type {FullExportDayUseWorkbookReadView[]} */ (/** @type {unknown} */ (data.dayUseEntries || []))) {
      const row = normalizeDayUseReportRow(entry)
      const templateKey = row.templateName || row.activityLabel
      const templateSummary = templateMap.get(templateKey) || { 'Type': 'Template', 'Label': templateKey, 'Count': 0, 'Quantity': '', 'Revenue': 0, 'Balance': '' }
      templateSummary.Count += 1
      templateSummary.Revenue += row.total
      templateMap.set(templateKey, templateSummary)

      if (row.resourceName) {
        const resourceSummary = resourceMap.get(row.resourceName) || { 'Type': 'Resource', 'Label': row.resourceName, 'Count': 0, 'Quantity': '', 'Revenue': 0, 'Balance': '' }
        resourceSummary.Count += 1
        resourceSummary.Revenue += row.total
        resourceMap.set(row.resourceName, resourceSummary)
      }

      for (const extra of Array.isArray(entry.extras) ? entry.extras : []) {
        const label = String(extra?.name || '').trim()
        if (!label) continue
        const extraSummary = extrasMap.get(label) || { 'Type': 'Extra', 'Label': label, 'Count': '', 'Quantity': 0, 'Revenue': 0, 'Balance': '' }
        extraSummary.Quantity += Number(extra?.quantity || 0)
        extraSummary.Revenue += Number(extra?.quantity || 0) * Number(extra?.unit_price || 0)
        extrasMap.set(label, extraSummary)
      }

      if (row.balanceDue > 0 && row.status !== 'cancelled') {
        balances.push({ 'Type': 'Outstanding Balance', 'Label': row.guest, 'Count': '', 'Quantity': '', 'Revenue': row.total, 'Balance': row.balanceDue })
      }
    }
    const insightRows = [
      ...Array.from(templateMap.values()),
      ...Array.from(resourceMap.values()),
      ...Array.from(extrasMap.values()),
      ...balances
    ]
    if (insightRows.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(insightRows), 'Day Use Insights')
    }
  }

  if (hasSection('users')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportUserWorkbookReadView[]} */ (/** @type {unknown} */ (data.users || []))).map(u => ({
      'Name': u.name || '',
      'Email': u.email || '',
      'Role': u.role || '',
      'Manager mobile app access': u.pwa_enabled ? 'Yes' : 'No',
      'Created': u.created_at || ''
    }))
  ), 'Staff')

  if (hasSection('activityLog')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportActivityLogWorkbookReadView[]} */ (/** @type {unknown} */ (data.activityLog || []))).map(entry => ({
      'Timestamp': entry.timestamp || '',
      'Action': entry.action || '',
      'Details': entry.details || '',
      'User Email': entry.user_email || ''
    }))
  ), 'Activity Log')

  if (hasSection('menuItems')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportMenuItemWorkbookReadView[]} */ (/** @type {unknown} */ (data.menuItems || []))).map(item => ({
      'Name': item.name || item.item_name || '',
      'Category': item.category || '',
      'Price': Number(item.selling_price || item.price || 0),
      'Available': item.is_available !== false ? 'Yes' : 'No',
      'Description': item.description || ''
    }))
  ), 'Menu Items')

  if (hasSection('recipes')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportRecipeWorkbookReadView[]} */ (/** @type {unknown} */ (data.recipes || []))).map(r => ({
      'Recipe': r.name || r.recipe_name || '',
      'Menu Item': r.menu_item_name || r.menu_item || '',
      'Ingredient': r.ingredient_name || r.ingredient || '',
      'Quantity': Number(r.quantity || 0),
      'Unit': r.unit || '',
      'Cost': Number(r.unit_cost || r.cost || 0)
    }))
  ), 'Recipes')

  if (hasSection('suppliers')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportSupplierWorkbookReadView[]} */ (/** @type {unknown} */ (data.suppliers || []))).map(s => ({
      'Name': s.name || '',
      'Contact Person': s.contact_person || '',
      'Phone': s.phone || '',
      'Email': s.email || '',
      'Category': s.category || ''
    }))
  ), 'Suppliers')

  if (hasSection('purchaseOrders')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportPurchaseOrderWorkbookReadView[]} */ (/** @type {unknown} */ (data.purchaseOrders || []))).map(po => ({
      'PO #': po.po_number || po.id || '',
      'Supplier': po.supplier_name || po.supplier || '',
      'Status': po.status || '',
      'Total': Number(po.total || po.total_amount || 0),
      'Created': po.created_at || '',
      'Approved': po.approved_at || '',
      'Received': po.received_at || ''
    }))
  ), 'Purchase Orders')

  if (hasSection('stockMovements')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportMovementWorkbookReadView[]} */ (/** @type {unknown} */ (data.stockMovements || []))).map(m => ({
      'Date': m.created_at || m.date || '',
      'Item': m.item_name || m.item || '',
      'Type': m.movement_type || m.type || '',
      'Quantity': Number(m.quantity || 0),
      'Reference': m.reference || '',
      'Notes': m.notes || ''
    }))
  ), 'Stock Movements')

  if (hasSection('shifts')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportShiftExpectedData[]} */ (/** @type {unknown} */ (data.shifts || []))).map(s => ({
      'Staff': s.staff_name || s.name || '',
      'Role': s.role || '',
      'Clock In': s.clock_in || s.opened_at || '',
      'Clock Out': s.clock_out || s.closed_at || '',
      'Duration': s.clock_out ? `${Math.round((new Date(s.clock_out).getTime() - new Date(s.clock_in).getTime()) / 3600000)}h` : 'Active'
    }))
  ), 'Shifts')

  if (hasSection('cashDrawerSessions')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportCashDrawerWorkbookReadView[]} */ (/** @type {unknown} */ (data.cashDrawerSessions || []))).map(s => ({
      'Cashier': s.cashier_name || '',
      'Opened': s.opened_at || '',
      'Closed': s.closed_at || '',
      'Opening Float': Number(s.opening_float || 0),
      'Closing Total': Number(s.closing_total || 0),
      'Declared Total': Number(s.declared_total || 0),
      'Variance': s.variance != null ? Number(s.variance) : ''
    }))
  ), 'Cash Drawer')

  if (hasSection('checklists')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportChecklistWorkbookReadView[]} */ (/** @type {unknown} */ (data.checklists || []))).map(c => ({
      // Persisted export rows are consumed as strings here; this assertion
      // preserves the existing replace call and does not validate cache data.
      'Type': (/** @type {string} */ (c.checklist_type || '')).replace(/_/g, ' '),
      'Status': c.status || '',
      'Items Total': Array.isArray(c.items) ? c.items.length : 0,
      'Items Done': Array.isArray(c.items) ? c.items.filter(i => i.is_completed).length : 0,
      'Created': c.created_at || ''
    }))
  ), 'Checklists')

  if (hasSection('alerts')) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    (/** @type {FullExportAlertWorkbookReadView[]} */ (/** @type {unknown} */ (data.alerts || []))).map(a => ({
      'Severity': a.severity || '',
      'Type': a.alert_type || '',
      'Message': a.message || '',
      'Status': a.status || '',
      'Created': a.created_at || '',
      'Resolved': a.resolved_at || ''
    }))
  ), 'Alerts')

  return wb
}

/** @param {string} filePath @param {unknown} error */
function formatFileSaveError(filePath, error) {
  // fs/XLSX failures use the message/code fields already read here; this view does not validate caught values.
  const message = (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unknown file save error.'
  const code = (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.code ? ` (${(/** @type {ErrorMessageReadView|null|undefined} */ (error))?.code})` : ''
  return `Cannot save file "${filePath}"${code}. ${message} Close the file if it is open, check that the folder is available, then try again.`
}

/** @param {import('@e965/xlsx').WorkBook} wb @param {string} filePath */
function writeWorkbookFile(wb, filePath) {
  try {
    fs.mkdirSync(dirname(filePath), { recursive: true })
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    fs.writeFileSync(filePath, buffer)
  } catch (error) {
    throw new Error(formatFileSaveError(filePath, error))
  }
}

/** @param {string} filePath @param {FullExportOptionsExpectedData} [options] */
async function exportAllDataWorkbookToPath(filePath, options = {}) {
  const data = await collectFullExportData(options)
  if (data.exportManifest?.requires_complete === true && data.exportManifest.completeness !== 'COMPLETE') {
    const failed = (data.exportManifest.errors || []).map((failure) => failure.label || failure.section).filter(Boolean)
    const suffix = failed.length > 0 ? ` Failed sections: ${failed.join(', ')}.` : ''
    throw new Error(`Financial export blocked: the authoritative snapshot is INCOMPLETE. Resolve the source errors and retry.${suffix}`)
  }
  if (typeof options?.onProgress === 'function') options.onProgress({ stage: 'writing workbook' })
  const wb = buildFullExportWorkbook(data)
  writeWorkbookFile(wb, filePath)
  if (typeof options?.onProgress === 'function') options.onProgress({ stage: 'complete' })
  return {
    success: true,
    complete: data.exportManifest?.completeness === 'COMPLETE',
    filePath,
    sections: data.options.sections,
    exportManifest: data.exportManifest
  }
}

/** @param {string} key */
function emailAutomationEnabled(key) {
  const config = getEmailConfig()
  return Boolean(config?.host && config?.user && config?.pass && config?.[key] === true)
}

/** Settings normalizes cached/default/remote rows with lodge_id; older cached branding values may be absent and remain unvalidated.
 * @typedef {{lodge_id: unknown, lodge_name?: unknown, company_name?: unknown, currency?: unknown}} LodgeEmailSettingsExpectedView
 */
/** @returns {Promise<LodgeEmailSettingsExpectedView|null>} */
async function getCurrentLodgeSettings() {
  try {
    return /** @type {LodgeEmailSettingsExpectedView} */ (await db.getSettings())
  } catch {
    return null
  }
}

/**
 * Expected booking projection consumed by the lifecycle email templates.
 * getAllBookings reads BOOKING_LIST_SELECT plus the customer join and may
 * merge persisted cache rows; this view does not validate either source.
 * @typedef {Parameters<typeof sendBookingConfirmationEmail>[0]['booking'] & {id?: unknown, customer_email?: string|null}} BookingEmailContextBookingExpectedData
 */

/** @param {string} bookingId */
async function getBookingEmailContext(bookingId) {
  const [bookings, invoices, settings] = await Promise.all([
    db.getAllBookings().catch(() => []),
    db.getBookingInvoices().catch(() => []),
    getCurrentLodgeSettings()
  ])
  /** @type {BookingEmailContextBookingExpectedData[]} */
  const bookingRows = /** @type {BookingEmailContextBookingExpectedData[]} */ (bookings || [])
  /** @type {BookingEmailContextInvoiceExpectedData[]} */
  const invoiceRows = /** @type {BookingEmailContextInvoiceExpectedData[]} */ (invoices || [])
  return {
    booking: bookingRows.find((entry) => entry.id === bookingId),
    invoice: invoiceRows.find((entry) => entry.booking_id === bookingId),
    settings
  }
}

/**
 * This is an expected-data view for the existing invoice email/audit reads;
 * it does not validate IPC, cache, or query data.
 * @typedef {Parameters<typeof sendBookingInvoiceEmail>[0]['invoice'] & {booking_id?: string|null, customer_email?: string|null, customer_name?: string|null, invoice_number?: string|null, lodge_name?: unknown, settings?: {lodge_name?: unknown, currency?: unknown}|null, currency?: unknown}} BookingEmailContextInvoiceExpectedData
 */
/**
 * @param {BookingEmailContextInvoiceExpectedData} invoice
 * @param {{success?: unknown, subject?: unknown, error?: unknown}} result
 */
async function recordSuccessfulInvoiceDelivery(invoice, result) {
  const guestLabel = invoice?.customer_name || invoice?.customer_email || 'guest'
  const invoiceLabel = invoice?.invoice_number || 'invoice'
  db.recordActivity('booking_invoice_emailed', `Invoice emailed - ${invoiceLabel} - ${guestLabel}`)
  await db.recordInvoiceDelivery({
    booking_id: invoice?.booking_id || null,
    invoice_number: invoice?.invoice_number || null,
    delivery_type: 'invoice_email',
    delivery_status: 'completed',
    recipient: invoice?.customer_email || null,
    render_version: 'booking-invoice-v1',
    metadata: {
      subject: result?.subject || null,
      guest_name: invoice?.customer_name || null
    }
  }).catch(() => {})
}

/** @param {BookingEmailContextInvoiceExpectedData} invoice @param {unknown} errorMessage */
async function recordFailedInvoiceDelivery(invoice, errorMessage) {
  await db.recordInvoiceDelivery({
    booking_id: invoice?.booking_id || null,
    invoice_number: invoice?.invoice_number || null,
    delivery_type: 'invoice_email',
    delivery_status: 'failed',
    recipient: invoice?.customer_email || null,
    render_version: 'booking-invoice-v1',
    metadata: {
      error: errorMessage || 'Could not send invoice email'
    }
  }).catch(() => {})
}

/** @param {BookingEmailContextInvoiceExpectedData} invoice */
async function sendBookingInvoiceEmailWithAudit(invoice) {
  try {
    const result = await sendBookingInvoiceEmail({
      // The normal UI path uses DB-projected invoices and enables Send only
      // for a truthy email. Direct main IPC does not validate arbitrary invoice
      // payloads, so this expected-data view guarantees nothing at runtime.
      to: /** @type {string} */ (invoice?.customer_email),
      invoice,
      lodgeName: invoice?.lodge_name || invoice?.settings?.lodge_name || undefined,
      currency: invoice?.currency || invoice?.settings?.currency || 'P'
    })
    if (result?.success) {
      await recordSuccessfulInvoiceDelivery(invoice, result)
    } else {
      await recordFailedInvoiceDelivery(invoice, result?.error || 'Could not send invoice email')
    }
    return result
  } catch (e) {
    await recordFailedInvoiceDelivery(invoice, /** @type {ErrorMessageReadView} */ (e).message || 'Could not send invoice email')
    return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message }
  }
}

/** @param {string} quotationId @param {string} [previousStatus] */
async function maybeSendQuotationEmail(quotationId, previousStatus = '') {
  if (!emailAutomationEnabled('auto_send_quotations')) return
  if (String(previousStatus || '').toLowerCase() === 'sent') return

  const [quotations, settings] = await Promise.all([
    db.getAllQuotations().catch(() => []),
    getCurrentLodgeSettings()
  ])
  const quotation = (quotations || []).find((entry) => entry.id === quotationId)
  if (!quotation?.customer_email) return
  if (String(quotation.status || '').toLowerCase() !== 'sent') return

  const result = await sendQuotationEmail({
    to: quotation.customer_email,
    quotation,
    lodgeName: settings?.lodge_name || undefined,
    settings: settings || {}
  }).catch((error) => ({ success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not send quotation email' }))

  if (result?.success) {
    db.recordActivity('quotation_emailed', `Quotation emailed - ${quotation.quotation_number || quotation.id} - ${quotation.customer_name || quotation.customer_email}`)
  }
}

/** @param {string} bookingId @param {string} status */
async function maybeSendBookingLifecycleEmails(bookingId, status) {
  const normalizedStatus = String(status || '').toLowerCase()
  if (!['confirmed', 'cancelled'].includes(normalizedStatus)) return

  const { booking, invoice, settings } = await getBookingEmailContext(bookingId)
  if (!booking?.customer_email) return

  if (normalizedStatus === 'confirmed' && emailAutomationEnabled('auto_send_booking_confirmation')) {
    const result = await sendBookingConfirmationEmail({
      to: booking.customer_email,
      booking,
      lodgeName: settings?.lodge_name || undefined,
      settings: settings || {},
      currency: settings?.currency || 'P'
    }).catch((error) => ({ success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not send booking confirmation email' }))

    if (result?.success) {
      db.recordActivity('booking_confirmation_emailed', `Booking confirmation emailed - ${booking.invoice_number || booking.id} - ${booking.customer_name || booking.customer_email}`)
    }
  }

  if (normalizedStatus === 'confirmed' && emailAutomationEnabled('auto_send_booking_invoice') && invoice?.customer_email) {
    await sendBookingInvoiceEmailWithAudit(invoice)
  }

  if (normalizedStatus === 'cancelled' && emailAutomationEnabled('auto_send_booking_cancellation')) {
    const result = await sendBookingCancellationEmail({
      to: booking.customer_email,
      booking,
      lodgeName: settings?.lodge_name || undefined,
      settings: settings || {}
    }).catch((error) => ({ success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not send booking cancellation email' }))

    if (result?.success) {
      db.recordActivity('booking_cancellation_emailed', `Booking cancellation emailed - ${booking.invoice_number || booking.id} - ${booking.customer_name || booking.customer_email}`)
    }
  }
}

async function runManagedBackupPolicy(force = false) {
  const policy = db.getManagedBackupPolicy?.()
  const status = db.getBackupInfo?.()?.policy
  if (!policy?.enabled || !policy?.target_dir) {
    return { success: false, skipped: true, reason: 'Managed backup policy is disabled or not configured.' }
  }
  if (!force && status && !status.overdue && status.has_recent_success) {
    return { success: true, skipped: true, reason: 'Managed backup policy is not due yet.' }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const excelPath = join(policy.target_dir, `${APP_EXPORT_PREFIX}-full-${stamp}.xlsx`)

  try {
    fs.mkdirSync(policy.target_dir, { recursive: true })
    await exportAllDataWorkbookToPath(excelPath)
    db.recordManagedBackupRun({ success: true, excelPath })
    return { success: true, excelPath }
  } catch (e) {
    db.recordManagedBackupRun({ success: false, error: /** @type {ErrorMessageReadView} */ (e).message || 'Managed export failed.', excelPath })
    return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message || 'Managed export failed.', excelPath }
  }
}

app.whenReady().then(async () => {
  if (BUILD_PRODUCT_ID === 'hospitality-pos') {
    trackBarRendererWindow = installBarRendererNetworkGuard(electronSession.defaultSession.webRequest, () => workspaceHost.state,
      is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined, () => workspaceHost.generation,
      pathToFileURL(join(currentDir, '../renderer/index.html')).href)
  }
  if (!hasSingleInstanceLock) return
  electronApp.setAppUserModelId(BUILD_PRODUCT.appId)

  // Returns this build's fixed product-identity fields (including the existing
  // allowed route/property arrays); there is no null or error branch here.
  ipcMain.handle('app:getProduct', /** @returns {import('../shared/desktopIpcContracts.js').DesktopIpcResult<'app:getProduct'>} */ () => ({
    id: BUILD_PRODUCT.id,
    name: BUILD_PRODUCT.name,
    brandName: BUILD_PRODUCT.brandName,
    shortName: BUILD_PRODUCT.shortName,
    businessNoun: BUILD_PRODUCT.businessNoun,
    businessNounTitle: BUILD_PRODUCT.businessNounTitle,
    businessNounPlural: BUILD_PRODUCT.businessNounPlural,
    tagline: BUILD_PRODUCT.tagline,
    loginTagline: BUILD_PRODUCT.loginTagline,
    allowedPropertyTypes: BUILD_PRODUCT.allowedPropertyTypes,
    hospitalityModes: BUILD_PRODUCT.hospitalityModes,
    allowedRoutePrefixes: BUILD_PRODUCT.allowedRoutePrefixes,
    defaultHome: BUILD_PRODUCT.defaultHome,
    theme: BUILD_PRODUCT.theme,
    releaseRepo: BUILD_PRODUCT.releaseRepo
  }))

  // Local Bar runtime is main-process owned. Its authority file, protected
  // device credential and durable intent journal never cross the preload
  // boundary. A missing profile remains cloud mode; an explicitly configured
  // local profile fails closed when its service is unavailable.
  // The committed profile is loaded here, before any cloud database or queue
  // initialization, so internet reachability can never select authority.
  /**
   * These are the status shapes produced by the signed local update reader and
   * the fail-closed no-runtime fallback. The fallback has no `notes` property;
   * this expected-data view does not validate IPC or persisted data.
   * @typedef {Awaited<ReturnType<typeof import('./bar-local/desktopAppUpdate.js').readDesktopUpdateState>> | (ReturnType<typeof localDesktopUpdateState> & { notes?: string })} DesktopUpdateStatusProducerExpectedView
   */
  /**
   * The registration function installs these optional application update methods
   * on the returned runtime instance; its public class declaration omits them.
   * @typedef {import('./bar-local/electronRuntime.js').BarLocalElectronRuntime & {
   *   desktopUpdateStatus?: () => Promise<DesktopUpdateStatusProducerExpectedView>,
   *   desktopUpdateCheck?: (automatic?: boolean, reconnected?: boolean) => Promise<any>,
   *   desktopUpdateCanShowOffer?: () => Promise<boolean>,
   *   desktopUpdateDownload?: () => Promise<any>,
   *   desktopUpdateInstall?: (request: unknown) => unknown
   * }} BarLocalRuntimeWithDesktopUpdatesExpectedView
   */
  /** @type {BarLocalRuntimeWithDesktopUpdatesExpectedView|null} */
  let barLocalRuntime = null
  /** @type {unknown} */
  let barLocalStartupError = null
  /** True only for the Bar product, whose single window owns both businesses. */
  const hostManagedWorkspaces = BUILD_PRODUCT_ID === 'hospitality-pos'
  /**
   * Reload the one visible window after the triggering IPC response has been
   * delivered. The generation check rejects a stale scheduled reload after a
   * newer business switch.
   * @param {number} generation
   */
  const reloadWorkspaceRenderer = (generation) => {
    const win = persistentMainWindow
    if (!win || win.isDestroyed()) return
    localWorkspaceRendererReady = false
    setTimeout(() => {
      if (!workspaceHost.isCurrentGeneration(generation)) return
      if (win.isDestroyed()) return
      try { win.webContents.reload() } catch (error) { console.error('[Workspace] Could not reload the visible window:', error) }
    }, 120)
  }
  /** Pause cloud timers before a workspace root is swapped. */
  const onWorkspacePrepare = async () => {
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      try {
        await fs.promises.access(join(currentDir, '../preload/index.mjs'), fs.constants.R_OK)
      } catch {
        throw new Error('The desktop bridge build is missing or unreadable. Close the app and run npm run dev:restaurant-bar again.')
      }
    }
    await db.setBackgroundWorkSuspended(true)
  }
  /** Start any application-level services the target workspace needs. */
  /** @param {{target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined}} request */
  const onWorkspaceStart = async ({ target }) => {
    if (target === 'cloud') await startCloudWorkspace()
  }
  /** Resume or keep cloud background work suspended, then re-enter the renderer. */
  /** @param {{target:'chooser'|'cloud'|'local_bar', mode?:'open'|'setup'|'recovery'|undefined, generation?:number}} request */
  const onWorkspaceSelected = async ({ target, generation }) => {
    await db.setBackgroundWorkSuspended(target !== 'cloud')
    if (typeof generation === 'number') reloadWorkspaceRenderer(generation)
  }
  const profileStorage = hostManagedWorkspaces ? createProfileStoragePool({ nativeStorage: safeStorage, basePath: app.getPath('userData'), workerPath: join(currentDir, 'barStorageWorker.js'), electronPath: process.execPath, appPath: app.getAppPath(), packaged: app.isPackaged }) : null
  app.once('will-quit', () => profileStorage?.close())
  try {
    barLocalRuntime = registerBarLocalIpc({
      ipcMain,
      app,
      safeStorage,
      dialog,
      buildProductId: BUILD_PRODUCT_ID,
      openDisplayWindow: openPosDisplayWindow,
      storageForPath: profileStorage ? (path) => profileStorage.forPath(path) : undefined,
      workspaceHost: hostManagedWorkspaces ? workspaceHost : null,
      baseUserDataPath: app.getPath('userData'),
      localWorkspaceUserDataPath: join(app.getPath('userData'), LOCAL_BAR_WORKSPACE_DIR),
      onWorkspacePrepare: hostManagedWorkspaces ? onWorkspacePrepare : null,
      onWorkspaceStart: hostManagedWorkspaces ? onWorkspaceStart : null,
      onWorkspaceSelected: hostManagedWorkspaces ? onWorkspaceSelected : null
    })
    // A newly opened chooser and a switching workspace have no proven cloud
    // authority. Fence hosted transports until the cloud workspace is active.
    if (hostManagedWorkspaces) registerLocalBarModeDetector(() => !workspaceHost.isCloudActive())
    if (barLocalRuntime.training && barLocalRuntime.status().configured) {
      if (!barLocalRuntime.trainingSupervisor) throw new Error('The isolated Practice supervisor is unavailable. Preserve the Practice profile and reopen Practice.')
      await barLocalRuntime.trainingSupervisor.resumeConfigured(barLocalRuntime)
    }
  } catch (error) {
    barLocalStartupError = error
  }

  // -- Offline Bar customer guides ------------------------------------------
  // Registration keeps the renderer boundary fixed to approved document IDs.
  registerBarGuideIpc({
    ipcMain,
    app,
    shell,
    BrowserWindow,
    dialog,
    fsModule: fs,
    buildProductId: BUILD_PRODUCT_ID,
    currentDir,
    resourcesPath: process.resourcesPath
  });
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  createStartupSplashWindow()

  if (barLocalStartupError !== null) {
    const startupError = /** @type {{code?: unknown, message?: unknown}} */ (barLocalStartupError)
    const code = typeof startupError.code === 'string' ? startupError.code : 'AUTHORITY_UNAVAILABLE'
    const detail = typeof startupError.message === 'string'
      ? startupError.message
      : 'The protected local authority profile could not be opened.'
    try { console.error('[BOOT] Local Bar authority unavailable:', code, detail); } catch {}
    dialog.showErrorBox(
      'Local Bar authority unavailable',
      `This till is committed to local Bar authority, but its protected profile could not be opened (${code}).\n\n${detail}\n\nCloud fallback is disabled. Repair or re-pair this till using the approved local Bar recovery workflow, then restart the application.`
    )
    app.quit()
    return
  }

  // Application-level version read used by the chooser, login and About screens
  // in every workspace. It has no cloud dependency.
  ipcMain.handle('app:getVersion', /** @returns {import('../shared/desktopIpcContracts.js').DesktopIpcResult<'app:getVersion'>} */ () => app.getVersion())

  // -- Desktop update IPC (application-level) ----------------------------------
  // Registered once so the chooser, local Bar and Restaurant screens all get a
  // truthful answer instead of a missing handler. A cloud update check never
  // runs while the local Bar authority is active. Desktop release delivery is a
  // separate, still-unapproved channel; signed local service packages are not
  // application releases and are handled only by the service admin API.
  const localUpdateState = () => localDesktopUpdateState(() => app.getVersion())
  /** @returns {Promise<DesktopUpdateStatusProducerExpectedView>} */
  const localDesktopUpdateStatus = async () => {
    if (!barLocalRuntime || typeof barLocalRuntime.desktopUpdateStatus !== 'function') {
      return localUpdateState()
    }
    return barLocalRuntime.desktopUpdateStatus()
  }
  ipcMain.handle('update:install', async (_event, request) => {
    if (!isCloudWorkspaceActive()) {
      // Desktop application delivery in local Bar mode is a signed offline
      // package verified and installed through the local authority. It never
      // contacts a hosted release feed and never uses the cloud installer path.
      if (!barLocalRuntime || typeof barLocalRuntime.desktopUpdateInstall !== 'function') {
        return { success: false, code: 'UPDATE_UNAVAILABLE', error: localUpdateState().message, state: localUpdateState() }
      }
      return barLocalRuntime.desktopUpdateInstall(request)
    }
    // Gated install: revalidate eligibility + re-verify cached artifact before quitting.
    if (!gatedUpdater) return { success: false, error: 'updater not ready' }
    try { return await gatedUpdater.installUpdate() }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('update:check', async () => {
    if (is.dev) return { success: true, updateAvailable: false, dev: true }
    if (!isCloudWorkspaceActive()) {
      try {
        if (workspaceHost.isLocalBarActive() && barLocalRuntime?.desktopUpdateCheck) return await barLocalRuntime.desktopUpdateCheck(false)
        const state = await localDesktopUpdateStatus()
        return {
          success: true,
          local: true,
          updateAvailable: state.availability === 'ready',
          latestVersion: state.version || '',
          releaseName: '',
          releaseNotes: state.notes || '',
          message: state.message,
          availability: state.availability,
          state: { ...state, phase: state.availability, error: state.availability === 'failed' || state.availability === 'not_configured' ? state.message : '' }
        }
      } catch (error) {
        return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (error)).message, state: localUpdateState() }
      }
    }
    try {
      setUpdateState({ phase: 'checking', error: '' })
      if (!gatedUpdater) return { success: false, error: 'updater not ready', updateAvailable: false }
      const result = await gatedUpdater.checkForUpdates()
      if (!result.success) {
        const msg = result.error || 'update eligibility could not be checked'
        setUpdateState({ phase: 'error', error: msg })
        return { success: false, error: msg, code: result.code || null, updateAvailable: false, state: { ...updateState } }
      }
      if (!result.updateAvailable) {
        setUpdateState({ phase: 'uptodate', error: '' })
        return { success: true, updateAvailable: false, gated: true, deferred: !!result.deferred, reason: result.reason || null, state: { ...updateState } }
      }
      const info = result.updateInfo
      setUpdateState({ phase: 'available', version: result.version || null, error: '' })
      return {
        success: true,
        updateAvailable: true,
        latestVersion: result.version || info?.version,
        authorizedVersion: result.authorizedVersion || result.version || null,
        releaseName: info?.releaseName || '',
        releaseDate: info?.releaseDate || '',
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
        state: { ...updateState }
      }
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('update:download', async () => {
    if (is.dev) return { success: true, dev: true }
    if (!isCloudWorkspaceActive()) {
      try {
        if (workspaceHost.isLocalBarActive() && barLocalRuntime?.desktopUpdateDownload) return await barLocalRuntime.desktopUpdateDownload()
        const state = await localDesktopUpdateStatus()
        if (state.availability === 'ready') return { success: true, local: true, alreadyStaged: true, state }
        return {
          success: false,
          local: true,
          code: state.availability === 'not_configured' ? 'UPDATE_SIGNING_UNAVAILABLE' : 'UPDATE_PACKAGE_REQUIRED',
          error: state.availability === 'not_configured'
            ? state.message
            : 'Choose a signed desktop update package from Manage > System Health. Local Bar never downloads an application release from a hosted feed.',
          state
        }
      } catch (error) {
        return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (error)).message, state: localUpdateState() }
      }
    }
    try {
      setUpdateState({ phase: 'downloading', error: '' })
      if (!gatedUpdater) return { success: false, error: 'updater not ready' }
      const result = await gatedUpdater.downloadUpdate()
      if (!result.success) {
        setUpdateState({ phase: 'error', error: result.error || 'Download failed.' })
        return { success: false, error: result.error || 'Download failed.', code: result.code || null }
      }
      setUpdateState({ phase: 'ready', version: gatedUpdater.getDownloaded()?.version || null, error: '' })
      return { success: true, artifact: result.artifact || null }
    } catch (e) {
      setUpdateState({ phase: 'error', error: (/** @type {AutoUpdaterDownloadFailureExpectedView} */ (e)).message || 'Download failed.' })
      return { success: false, error: (/** @type {AutoUpdaterDownloadFailureExpectedView} */ (e)).message || 'Download failed.' }
    }
  })
  ipcMain.handle('update:getState', async () => {
    if (isCloudWorkspaceActive()) return { ...updateState }
    if (workspaceHost.isLocalBarActive()) {
      if (localDesktopOffer && await barLocalRuntime?.desktopUpdateCanShowOffer?.()) return { ...localDesktopOffer }
      return { phase: 'idle', currentVersion: app.getVersion(), version: null, releaseName: '', releaseDate: '', releaseNotes: '', progress: null, error: '' }
    }
    const state = await localDesktopUpdateStatus()
    return { ...state, phase: state.availability === 'ready' ? 'available' : state.availability,
      localBar: workspaceHost.isLocalBarActive(), error: state.availability === 'failed' || state.availability === 'not_configured' ? state.message : '' }
  })

  if (hostManagedWorkspaces) {
    // The Bar product opens the neutral business chooser first. The cloud
    // database, queues, mesh, timers and cloud IPC handlers start only when
    // Restaurant is explicitly selected. The single visible window is created
    // immediately and survives every later workspace switch.
    createWindow()
    try { console.log('[BOOT] neutral workspace chooser window created'); } catch {}
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
    return
  }

  // Lodge/Hotel boot the cloud workspace before the main window exists.
  const cloudStartupWatchdog = setTimeout(() => {
    console.warn('[BOOT] cloud workspace startup timeout')
    showStartupProblem('Startup is taking longer than expected. Restart the application if it stays on this screen.')
  }, 15000)
  try {
    await startCloudWorkspace()
  } catch {
    if (!persistentMainWindow || persistentMainWindow.isDestroyed()) {
      showStartupProblem('The application could not start. Restart it once, then contact support if this message returns.')
    }
  } finally {
    clearTimeout(cloudStartupWatchdog)
  }

  /**
   * Boot the Restaurant workspace exactly once, inside the same visible window.
   * A failure is recorded and rethrown; retrying would re-register cloud IPC
   * handlers and risk a half-initialized authority, so the chooser must ask the
   * operator to restart instead.
   */
  async function startCloudWorkspace() {
    if (workspaceHost.cloudStarted) return
    if (cloudWorkspaceStartError) throw cloudWorkspaceStartError
    if (cloudWorkspaceStartPromise) return cloudWorkspaceStartPromise
    cloudWorkspaceStartPromise = (async () => {
      try {
        await initializeCloudWorkspace()
        workspaceHost.markCloudStarted()
      } catch (error) {
        cloudWorkspaceStartError = error
        // Keep both original getter reads: guard once, then select the value again.
        // The second-read type assertion preserves that value without validating it.
        const startupErrorView = /** @type {ErrorMessageReadView} */ (error)
        const message = error && typeof error === 'object' && typeof startupErrorView.message === 'string'
          ? /** @type {string} */ (startupErrorView.message)
          : 'The Restaurant workspace could not start.'
        workspaceHost.markCloudStartupFailed(message)
        try { console.error('[BOOT] cloud workspace startup failed:', error) } catch {}
        throw error
      }
    })()
    return cloudWorkspaceStartPromise
  }

  /** @returns {Promise<void>} */
  async function initializeCloudWorkspace() {
  // Init DB
  try { console.log('[BOOT] initDatabase start'); } catch {}
  await db.initDatabase()
  try { console.log('[BOOT] ipc handlers registering'); } catch {}

  // -- Auth ------------------------------------------------------------------
  ipcMain.handle('auth:login', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} email @param {string} password @param {string | null} [selectedLodgeId] @param {'command_central'|null} [destination] @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'auth:login'>>} */ async (_, email, password, selectedLodgeId = null, destination = null) => {
    try {
      console.log('[AUTH] Login attempt')
      const hasBusinessSelectionInput = selectedLodgeId !== null && selectedLodgeId !== undefined
      if (hasBusinessSelectionInput && (typeof selectedLodgeId !== 'string' || !selectedLodgeId.trim())) {
        return { ok: false, code: 'invalid_company_selection', error: 'Choose a valid business before signing in.' }
      }
      const requestedBusinessId = typeof selectedLodgeId === 'string' ? selectedLodgeId.trim() : null
      const hasExplicitBusinessSelection = Boolean(requestedBusinessId)
      if (destination !== null && destination !== 'command_central') {
        return { ok: false, code: 'invalid_sign_in_destination', error: 'Choose a valid sign-in destination.' }
      }
      if (destination === 'command_central' && hasExplicitBusinessSelection) {
        return { ok: false, code: 'invalid_sign_in_destination', error: 'Choose one sign-in destination at a time.' }
      }

      const completeMasterAdminLogin = (masterAdmin) => {
        commandCentralElevation.clear()
        db.clearBackendSession()
        db.setCurrentUser(masterAdmin)
        db.runScheduledFinancialValidation('startup').catch(() => {})
        const savedSessionNonce = db.createSessionNonce(masterAdmin, password)
        return {
          ok: true,
          code: null,
          user: masterAdmin,
          mode: 'online',
          warning: savedSessionNonce
            ? null
            : 'Signed in, but this computer could not save a secure offline session. Enable OS secure storage and sign in again.'
        }
      }

      // Master credentials are always checked first (Hotel/Restaurant parity):
      // a master sign-in presented on the lodge login must reach Command
      // Central even when a lodge is preselected. Dual accounts (master +
      // business memberships) still get the explicit destination choice
      // below; a master-only account opens Command Central directly. A
      // business session is never silently replaced by a master session.
      let masterAdmin = null
      {
        try {
          masterAdmin = await db.checkMasterAdmin(email, password)
          console.log('[AUTH] Master admin result:', masterAdmin ? 'FOUND' : 'NOT FOUND')
        } catch (err) {
          console.error('[AUTH] Master admin check failed:', (/** @type {AuthLoginCaughtErrorReadView} */ (err)).message)
          if ((/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.code === 'MASTER_ADMIN_LOCKED') {
            return { ok: false, code: 'master_admin_locked', error: (/** @type {AuthLoginCaughtErrorReadView} */ (err)).message }
          }
        }
      }

      if (masterAdmin) {
        console.log('[AUTH] Master administrator authenticated')
        if (destination !== 'command_central') {
          // Offer a second destination only when this same credential has also
          // authenticated a business identity and the server returned scoped
          // memberships. Selecting a business below performs its own exact
          // membership login; this master session is never reused for it.
          try {
            const businessAccess = await db.getAuthenticatedProductMemberships(email, password)
            if (businessAccess?.ok && Array.isArray(businessAccess.memberships) && businessAccess.memberships.length > 0) {
              return {
                ok: false,
                code: 'admin_business_selection_required',
                error: 'Choose which authorized workspace to open.',
                memberships: businessAccess.memberships
              }
            }
          } catch (error) {
            console.warn('[AUTH] Business destination verification unavailable:', (/** @type {AuthLoginCaughtErrorReadView} */ (error))?.message)
          }
        }
        return completeMasterAdminLogin(masterAdmin)
      }
      if (destination === 'command_central') {
        return { ok: false, code: 'admin_authentication_required', error: 'This account is not authorized for that destination.' }
      }

      // Regular user login
      console.log('[AUTH] Trying regular user login...')
      const result = await db.loginUser(email, password, requestedBusinessId)

      if (result?.user) {
        console.log('[AUTH] SUCCESS')
        // Any session change clears Command Central elevation; a business
        // sign-in must never inherit a previous master's unlocked window.
        commandCentralElevation.clear()
        db.setCurrentUser(result.user)
        db.runScheduledFinancialValidation('startup').catch(() => {})
        const savedSessionNonce = db.createSessionNonce(result.user, password)
        const successfulResult = /** @type {AuthLoginSuccessReadView} */ (result)

        return {
          ok: true,
          code: null,
          user: result.user,
          mode: successfulResult.mode,
          warning: savedSessionNonce
            ? successfulResult.warning
            : [
              successfulResult.warning,
              'Signed in, but this computer could not save a secure offline session. Enable OS secure storage and sign in again.'
            ].filter(Boolean).join(' ')
        }
      }

      console.warn('[AUTH] FAILED:', (/** @type {AuthLoginFailureReadView|null|undefined} */ (result))?.error)

      return { ok: false, code: (/** @type {AuthLoginFailureReadView|null|undefined} */ (result))?.code || 'sign_in_failed', error: (/** @type {AuthLoginFailureReadView|null|undefined} */ (result))?.error || 'Sign-in failed.', memberships: (/** @type {AuthLoginFailureReadView|null|undefined} */ (result))?.memberships || [] }
    } catch (err) {
      console.error('[AUTH DEBUG][MAIN ERROR]', {
        message: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.message,
        code: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.code,
        stack: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.stack
      })
      console.error('[AUTH TRACE] main auth:login result', {
        ok: false,
        code: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.code || 'auth_ipc_failed',
        error: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.message || 'Main process login failed'
      })
      return {
        ok: false,
        code: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.code || 'auth_ipc_failed',
        error: (/** @type {AuthLoginCaughtErrorReadView|null|undefined} */ (err))?.message || 'Main process login failed'
      }
    }
  })

  ipcMain.handle('auth:healthCheck', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} email */ async (_, email) => {
    try { return await db.runAuthHealthCheck(email) }
    // Expected-data view for the pre-existing error-message fallback. The auth domain returns
    // ordinary failure results; unexpected rejections keep this IPC fallback and are not validated here.
    catch (e) { return { ok: false, code: 'health_check_failed', error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Could not validate auth health.', online: false } }
  })

  ipcMain.handle('auth:sendPasswordReset', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} email */ async (_, email) => {
    try { return await db.sendPasswordResetEmail(email) }
    // Expected-data view for the existing fallback: the auth producer throws Error(message) for
    // its operational failures. Unexpected thrown values remain unvalidated.
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Could not send password reset email.' } }
  })

  // Restores main-process session using a nonce issued during login.
  // Identity is derived from the nonce file - renderer cannot influence which user is restored.
  ipcMain.handle('auth:restoreSession', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} nonce */ (_, nonce) => {
    try {
      const restored = db.restoreUserSession(nonce)
      if (restored) db.runScheduledFinancialValidation('startup').catch(() => {})
      return restored
    } catch { return null }
  })

  ipcMain.handle('auth:restoreSavedSession', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} email @param {string} password @param {string | null} [selectedLodgeId] */ (_, email, password, selectedLodgeId = null) => {
    try {
      const requestedBusinessId = typeof selectedLodgeId === 'string' && selectedLodgeId.trim() ? selectedLodgeId.trim() : null
      const restored = db.restoreSavedTrustedSession(email, password, requestedBusinessId)
      if (restored?.user) db.runScheduledFinancialValidation('startup').catch(() => {})
      return restored
    } catch { return { user: null, nonce: '' } }
  })

  ipcMain.handle('auth:restoreCurrentSession', () => {
    // A restored session is a session change: elevation never carries over
    // it and must be re-earned with a fresh master-password check.
    commandCentralElevation.clear()
    try {
      const restored = db.restoreCurrentTrustedSession?.()
      if (restored) db.runScheduledFinancialValidation('startup').catch(() => {})
      return restored
    } catch (error) { throw error }
  })

  ipcMain.handle('auth:validateSession', async () => {
    return await db.validateCurrentSession()
  })
  ipcMain.handle('auth:getRuntimeStatus', () => db.getAuthRuntimeStatus())

  // Clears the active app session on logout, but keeps the trusted device session.
  // Offline-first front desks must be able to log out and reopen while offline.
  ipcMain.handle('auth:logout', /** @returns {import('../shared/desktopIpcContracts.js').DesktopIpcResult<'auth:logout'>} */ () => {
    commandCentralElevation.clear()
    try { db.logoutCurrentUser(); return { ok: true } } catch { return { ok: true } }
  })

  // -- Lodge Profiles --------------------------------------------------------
  ipcMain.handle('profiles:list', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopProfileListReadView[]>} */ async () => {
    try { return db.getProfiles() }
    catch { return [] }
  })
  ipcMain.handle('profiles:getActive', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopProfileReadView|null>} */ async () => {
    try { return db.getActiveProfile() }
    catch { return null }
  })
  // These handlers preserve raw properties from thrown values; this narrow
  // view does not assert that database rejections are Error instances.
  ipcMain.handle('profiles:select', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} lodgeId @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopProfileSelectResult>} */ async (_, lodgeId) => {
    try { return { success: true, data: await db.selectProfile(lodgeId) } }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message || 'Could not switch lodge.' } }
  })
  ipcMain.handle('profiles:createDraft', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopProfileCreateDraftResult>} */ async () => {
    try { return { success: true, data: await db.createDraftProfile() } }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message || 'Could not create a new lodge profile.' } }
  })
  ipcMain.handle('profiles:removeDraft', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} lodgeId @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopProfileRemoveDraftResult>} */ async (_, lodgeId) => {
    try { return await db.removeDraftProfile(lodgeId) }
    catch (e) { return { success: false, code: (/** @type {ErrorMessageReadView} */ (e)).code || 'remove_draft_failed', error: (/** @type {ErrorMessageReadView} */ (e)).message || 'Could not remove the draft lodge.' } }
  })

  // -- Role enforcement helper ------------------------------------------------
  const commandCentralElevation = createActorBoundElevationGate()

  function getCurrentUserOrRestore() {
    const existing = db.getCurrentUser()
    if (existing) return existing

    try {
      // readSessionNonce returns persisted JSON. This one-field expected view
      // preserves the existing string guard and does not validate the record.
      const storedNonce = /** @type {{nonce?: unknown} | null | undefined} */ (db.readSessionNonce?.())
      const nonce = typeof storedNonce?.nonce === 'string' ? storedNonce.nonce : ''
      if (!nonce) return null
      return db.restoreUserSession?.(nonce) || null
    } catch {
      return null
    }
  }

  /** @param {...string} roles */
  function requireRole(...roles) {
    const user = getCurrentUserOrRestore()
    if (!user) throw new Error('Not authenticated')
    if (roles.length === 1 && roles[0] === 'super_admin') {
      return assertMasterAdmin(user)
    }
    if (user.isMasterAdmin) return
    if (roles.length > 0 && !roles.includes(normalizeAppRole(user.role))) {
      throw new Error('Unauthorized')
    }
  }

  function requireMasterAdmin() {
    return assertMasterAdmin(getCurrentUserOrRestore())
  }

  function requireFreshCommandCentralReauth() {
    const user = requireMasterAdmin()
    // The elevation gate stores the raw actor ID passed at reauthentication.
    // This expected string view does not validate or coerce that auth data.
    commandCentralElevation.assertFresh(/** @type {string} */ (user.id))
    return user
  }

  /** @param {unknown} targetLodgeId */
  function requireCurrentLodgeOrSuperAdmin(targetLodgeId) {
    const user = getCurrentUserOrRestore()
    if (user?.isMasterAdmin === true) return

    const activeProfile = db.getActiveProfile?.()
    const currentLodgeId = String(activeProfile?.lodge_id || '').trim().toLowerCase()
    const requestedLodgeId = String(targetLodgeId || '').trim().toLowerCase()

    if (currentLodgeId && requestedLodgeId && currentLodgeId === requestedLodgeId) {
      return
    }

    throw new Error('Unauthorized')
  }

  /**
   * The master-admin snapshot comes directly from buildCapabilitySnapshot and
   * has no entitlement field; regular snapshots add the existing trial-status
   * result. This expected view preserves that optional runtime shape and does
   * not validate the entitlement returned by its existing producer.
   * @typedef {Record<string, unknown> & {
   *   product_id?: string|null,
   *   commercial_package_key?: string|null,
   *   enterprise_addons?: unknown[],
   *   lodge_id?: string|null,
   *   effective_features?: Record<string, unknown>|null
   * }} CommercialEntitlementExpectedData
   * @typedef {Omit<import('../shared/accessControl.js').CapabilitySnapshot, 'commercialPackageKey'|'commercialAddonKeys'> & {
   *   entitlement?: CommercialEntitlementExpectedData,
   *   commercialPackageKey?: string|null,
   *   commercialAddonKeys?: unknown
   * }} AccessSnapshotExpectedData
   */
  /** @returns {Promise<AccessSnapshotExpectedData>} */
  async function getAccessSnapshot() {
    const user = getCurrentUserOrRestore()
    if (!user) throw new Error('Not authenticated')
    if (user.isMasterAdmin) {
      return buildCapabilitySnapshot({ isMasterAdmin: true })
    }

    const activeProfile = db.getActiveProfile?.()
    const currentLodgeId = activeProfile?.lodge_id
    // The entitlement producer reads its cached/Supabase fields as unknown,
    // while this consumer already treats these values as its expected shape.
    // This view changes no runtime value and performs no validation.
    const entitlement = /** @type {CommercialEntitlementExpectedData} */ (currentLodgeId
      ? await db.getTrialStatus(currentLodgeId)
      : { effective_features: {} })
    const entitlementProductId = entitlement?.product_id || null
    const commercialContextMatches = !entitlementProductId || entitlementProductId === BUILD_PRODUCT_ID

    return {
      ...buildCapabilitySnapshot({
        role: normalizeAppRole(user.role),
        features: entitlement?.effective_features || {},
        productId: commercialContextMatches ? (entitlementProductId || BUILD_PRODUCT_ID) : BUILD_PRODUCT_ID,
        commercialPackageKey: commercialContextMatches ? (entitlement?.commercial_package_key || null) : null,
        commercialAddonKeys: entitlement?.enterprise_addons || [],
        commercialEntitlement: entitlement,
        commercialLodgeId: currentLodgeId || null,
        capabilityOverrides: user?.capability_overrides || {}
      }),
      entitlement
    }
  }

  /** @param {string} featureKey @param {string} [errorMessage] */
  async function requireCommercialFeature(featureKey, errorMessage) {
    const snapshot = await getAccessSnapshot()
    const productId = BUILD_PRODUCT_ID
    const entitlementProductId = snapshot?.entitlement?.product_id || null
    const commercialPackageKey = snapshot?.entitlement?.commercial_package_key || snapshot?.commercialPackageKey || null
    const commercialAddonKeys = snapshot?.entitlement?.enterprise_addons || snapshot?.commercialAddonKeys || []
    const expectedLodgeId = db.getActiveProfile?.()?.lodge_id || snapshot?.entitlement?.lodge_id || null
    if (productId === 'hospitality-pos' && (entitlementProductId !== productId || !commercialPackageKey)) {
      throw new Error(errorMessage || 'The current Bar POS commercial entitlement could not be verified.')
    }
    if (expectedLodgeId && snapshot?.entitlement?.lodge_id && String(snapshot.entitlement.lodge_id).toLowerCase() !== String(expectedLodgeId).toLowerCase()) {
      throw new Error(errorMessage || 'The current Bar POS commercial entitlement could not be verified.')
    }
    if (commercialPackageKey && !isCommercialFeatureIncluded(productId, commercialPackageKey, featureKey, commercialAddonKeys, snapshot?.entitlement, expectedLodgeId)) {
      throw new Error(errorMessage || 'This feature is not included in the current commercial package.')
    }
    return snapshot
  }

  // Table/tab sessions back both restaurant floor tables and Bar open tabs.
  // Bar POS base includes `tabs` but not `tables`, so gating only on `tables`
  // blocks every Bar tab sale with the generic commercial-package error.
  // Accept either feature; packages with neither still fail closed.
  /** @param {string} [errorMessage] */
  async function requireTablesOrTabsFeature(errorMessage) {
    const snapshot = await getAccessSnapshot()
    const productId = BUILD_PRODUCT_ID
    const entitlementProductId = snapshot?.entitlement?.product_id || null
    const commercialPackageKey = snapshot?.entitlement?.commercial_package_key || snapshot?.commercialPackageKey || null
    const commercialAddonKeys = snapshot?.entitlement?.enterprise_addons || snapshot?.commercialAddonKeys || []
    const expectedLodgeId = db.getActiveProfile?.()?.lodge_id || snapshot?.entitlement?.lodge_id || null
    if (productId === 'hospitality-pos' && (entitlementProductId !== productId || !commercialPackageKey)) {
      throw new Error(errorMessage || 'The current Bar POS commercial entitlement could not be verified.')
    }
    if (expectedLodgeId && snapshot?.entitlement?.lodge_id && String(snapshot.entitlement.lodge_id).toLowerCase() !== String(expectedLodgeId).toLowerCase()) {
      throw new Error(errorMessage || 'The current Bar POS commercial entitlement could not be verified.')
    }
    if (commercialPackageKey) {
      const hasTables = isCommercialFeatureIncluded(productId, commercialPackageKey, 'tables', commercialAddonKeys, snapshot?.entitlement, expectedLodgeId)
      const hasTabs = isCommercialFeatureIncluded(productId, commercialPackageKey, 'tabs', commercialAddonKeys, snapshot?.entitlement, expectedLodgeId)
      if (!hasTables && !hasTabs) {
        throw new Error(errorMessage || 'This feature is not included in the current commercial package.')
      }
    }
    return snapshot
  }

  // Bar Base must not accept tender fields that are only available through a
  // commercial add-on. This is deliberately stricter than the generic helper:
  // an unknown Bar entitlement fails closed, while restaurant and explicitly
  // entitled add-on contexts retain their existing behavior.
  /** @typedef {{payment_breakdown?: unknown, payment_method?: unknown, tip_total?: unknown}} BarTenderRequestExpectedData */
  /** @param {BarTenderRequestExpectedData} [payload] */
  async function enforceBarTenderEntitlements(payload = {}) {
    const settings = await db.getSettings()
    if (!isBarOnlyMode(settings)) return
    const breakdown = Array.isArray(payload?.payment_breakdown)
      ? /** @type {Array<{method?: unknown}|null|undefined>} */ (payload.payment_breakdown)
      : []
    const hasVoucher = String(payload?.payment_method || '').trim().toLowerCase() === 'voucher'
      || breakdown.some((tender) => String(tender?.method || '').trim().toLowerCase() === 'voucher')
    const rawTip = payload?.tip_total
    const tip = rawTip === null || rawTip === undefined || rawTip === '' ? 0 : Number(rawTip)
    if (!Number.isFinite(tip)) throw new Error('Tip tender is invalid and has been blocked.')
    if (!hasVoucher && tip === 0) return
    const snapshot = await getAccessSnapshot()
    const entitlement = snapshot?.entitlement || {}
    const productId = BUILD_PRODUCT_ID
    const packageKey = entitlement.commercial_package_key || snapshot?.commercialPackageKey || null
    const addonKeys = entitlement.enterprise_addons || snapshot?.commercialAddonKeys || []
    const expectedLodgeId = db.getActiveProfile?.()?.lodge_id || entitlement.lodge_id || null
    if (productId !== 'hospitality-pos' || entitlement.product_id !== productId || !packageKey) throw new Error('Bar POS commercial entitlement could not be verified. Tender is blocked until the package context is available.')
    if (expectedLodgeId && entitlement.lodge_id && String(entitlement.lodge_id).toLowerCase() !== String(expectedLodgeId).toLowerCase()) throw new Error('Bar POS commercial entitlement could not be verified. Tender is blocked until the package context is available.')
    if (hasVoucher && !isCommercialFeatureIncluded(productId, packageKey, 'vouchers', addonKeys, entitlement, expectedLodgeId)) {
      throw new Error('Voucher tender is not included in the current Bar POS commercial entitlement.')
    }
    if (tip !== 0 && !isCommercialFeatureIncluded(productId, packageKey, 'tips_payouts', addonKeys, entitlement, expectedLodgeId)) {
      throw new Error('Tip tender is not included in the current Bar POS commercial entitlement.')
    }
  }

  /** @param {string} featureName */
  async function requireFeature(featureName) {
    const user = getCurrentUserOrRestore()
    if (!user) throw new Error('Not authenticated')
    if (user.isMasterAdmin || normalizeAppRole(user?.role) === 'super_admin') return

    const activeProfile = db.getActiveProfile?.()
    const currentLodgeId = activeProfile?.lodge_id
    if (!currentLodgeId) throw new Error('No active lodge profile selected')

    const entitlement = await db.getTrialStatus(currentLodgeId)
    if (entitlement?.expired) {
      throw new Error('This subscription has expired. Activate or renew the lodge license to continue.')
    }

    // The online RPC path merges response features through
    // coerceEntitlementResponse; offline cache paths may return stored features
    // as-is. This expected view does not validate cache or RPC data.
    const effectiveFeatures = /** @type {Record<string, unknown>|null|undefined} */ (entitlement?.effective_features)
    if (featureName && effectiveFeatures?.[featureName] === false) {
      throw new Error('This feature is not included in the current subscription plan.')
    }
  }

  /** @param {string} capabilityName @param {string} [errorMessage] */
  async function requireCapability(capabilityName, errorMessage) {
    const snapshot = await getAccessSnapshot()
    if (!capabilityName || snapshot?.capabilities?.[capabilityName] === true) return snapshot

    if (snapshot?.blockedByFeature?.[capabilityName]) {
      throw new Error(errorMessage || 'This action is not included in the current subscription plan.')
    }

    throw new Error(errorMessage || 'Your role does not have access to this action.')
  }

  // Expected IPC request properties; leaf values remain unvalidated.
  /** @param {{idempotencyKey?: unknown, operationId?: unknown, operationKey?: unknown, idempotency_key?: unknown}|null|undefined} payload @param {string} label */
  function requireStablePrepaymentOperation(payload, label) {
    const key = String(payload?.idempotencyKey || payload?.operationId || payload?.operationKey || payload?.idempotency_key || '').trim()
    if (!key || key.length < 8 || key.length > 128 || !/^[A-Za-z0-9:_-]+$/.test(key)) {
      throw new Error(`A stable operation ID between 8 and 128 letters, digits, :, _, or - is required for ${label}.`)
    }
    return key
  }

  /** @param {{notes?: unknown, reason?: unknown}|null|undefined} payload @param {string} label */
  function requirePrepaymentReason(payload, label) {
    if (!String(payload?.notes || payload?.reason || '').trim()) {
      throw new Error(`A reason is required for a prepayment ${label}.`)
    }
  }

  // Read-only POS panels must be able to distinguish an empty result from a
  // source that was unavailable or not entitled.  Keep the IPC value
  // structured-clone safe and non-array so existing operational callers still
  // fail closed to an empty list, while certified dashboards can surface the
  // unavailable state instead of saying "none".
  /**
   * @param {unknown} error
   * @param {string | null | undefined} label
   * @returns {import('../shared/desktopIpcContracts.js').UnavailablePosRead}
   */
  function unavailablePosRead(error, label) {
    return {
      _available: false,
      _source: 'unavailable',
      _label: label || 'POS data',
      _error: (/** @type {ErrorMessageReadView} */ (error))?.message || String(error || 'The source could not be loaded.'),
      rows: []
    }
  }

  const SHARED_TILL_ROLES = new Set(['manager', 'admin', 'supervisor', 'super_admin'])

  async function getSharedTillPolicy() {
    const settings = await db.getSettings().catch(() => ({}))
    return getTillOperatorPolicy(settings)
  }

  /** Shared-Till request aliases read here; payload leaves stay unknown and are not validated. */
  /** @typedef {{cashier_id?: unknown, cashierId?: unknown, waiter_id?: unknown, waiterId?: unknown, outlet_id?: unknown, outletId?: unknown, shift_id?: unknown, shiftId?: unknown}} SharedTillActionRequestExpectedData */
  /** The session store returns null-session failures and a cloned session on success; this view does not add runtime validation. */
  /** @typedef {{success: true, session: NonNullable<ReturnType<typeof sharedTillOperatorSessions.get>>, code?: null, error?: null} | {success: false, session: null, code: string, error: string}} SharedTillAuthorizationExpectedResult */
  /** @typedef {{shared: false, session: null, policy: null, operatorProof?: null|undefined} | {shared: true, session: ReturnType<typeof sharedTillOperatorSessions.get>, policy: ReturnType<typeof getTillOperatorPolicy>, code?: string|null|undefined, error?: string|null|undefined, operatorProof?: string|null|undefined}} SharedTillActionContextExpectedData */
  /** @param {import('electron').IpcMainInvokeEvent} event @param {SharedTillActionRequestExpectedData} [data] @returns {Promise<SharedTillActionContextExpectedData>} */
  async function getSharedTillActionContext(event, data = {}) {
    const user = getCurrentUserOrRestore()
    if (!SHARED_TILL_ROLES.has(normalizeAppRole(user?.role))) {
      return { shared: false, session: null, policy: null }
    }

    const policy = await getSharedTillPolicy()
    const requestedOperatorId = data?.cashier_id || data?.cashierId || data?.waiter_id || data?.waiterId || null
    const outletId = data?.outlet_id || data?.outletId || null
    const shiftId = data?.shift_id || data?.shiftId || null
    // Retry loop-breaker: an interactive retry replays its original bytes with
    // a possibly-closed shift_id, while the server-payload rewrite runs after
    // this gate. Reattribute to the operator's current open shift for the
    // authorize check only; the payload (and journal digest) below is
    // untouched, and any doubt keeps the original shift (fail closed).
    /** @type {unknown} */
    let authorizeShiftId = shiftId
    if (requestedOperatorId && shiftId) {
      const currentOpen = await db.getStaffOpenPosShift(requestedOperatorId).catch(() => null)
      authorizeShiftId = resolveAuthorizeShiftId({ requestedShiftId: shiftId, outletId, openShift: currentOpen })
    }
    const authorized = /** @type {SharedTillAuthorizationExpectedResult} */ (sharedTillOperatorSessions.authorize(event?.sender?.id, {
      outletId,
      operatorId: requestedOperatorId,
      shiftId: authorizeShiftId
    }))
    if (!authorized.success) {
      return { shared: true, session: null, policy, code: authorized.code, error: authorized.error }
    }
    const activeSession = authorized.session
    if (activeSession.mode !== policy.mode || activeSession.inactivityMinutes !== policy.inactivityMinutes) {
      sharedTillOperatorSessions.clear(event?.sender?.id)
      return {
        shared: true,
        session: null,
        policy,
        code: TILL_OPERATOR_SESSION_CODES.EXPIRED,
        error: 'Till settings changed. Verify the operator PIN again.'
      }
    }
    if (state.isOnline && activeSession.shiftId) {
      const openShift = await db.getStaffOpenPosShift(activeSession.staffId).catch(() => null)
      if (!openShift?.id || openShift.id !== activeSession.shiftId || String(openShift.status || 'open').toLowerCase() !== 'open') {
        sharedTillOperatorSessions.clear(event?.sender?.id)
        return {
          shared: true,
          session: null,
          policy,
          code: 'till_shift_closed',
          error: 'The operator shift is closed. Start or select an open shift before continuing.'
        }
      }
    }
    return { shared: true, session: activeSession, policy, operatorProof: sharedTillOperatorSessions.getOperatorProof(event?.sender?.id) }
  }

  // Revalidate the live shared-Till session immediately before any tab
  // mutation. The opaque proof stays in the main process and is attached only
  // to the final RPC payload by the domain layer.
  /** @param {import('electron').IpcMainInvokeEvent} event @param {SharedTillActionRequestExpectedData} [data] @returns {Promise<SharedTillActionContextExpectedData>} */
  async function getTabMutationTillContext(event, data = {}) {
    const session = sharedTillOperatorSessions.get(event?.sender?.id)
    if (!session) return { shared: false, session: null, policy: null, operatorProof: null }
    const context = await getSharedTillActionContext(event, {
      ...(data || {}),
      outlet_id: session.outletId,
      cashier_id: session.staffId,
      waiter_id: session.staffId,
      shift_id: session.shiftId
    })
    if (context.shared && context.error) return context
    if (context.shared && !context.operatorProof) {
      return {
        ...context,
        code: 'till_operator_proof_missing',
        error: 'Unlock Till again before changing this Bar tab.'
      }
    }
    return context
  }

  /** @param {import('electron').IpcMainInvokeEvent} event */
  async function getBarOfflineTabProofError(event) {
    if (state.isOnline) return null
    const settings = await db.getSettings().catch(() => ({}))
    if (!isBarOnlyMode(settings)) return null
    // Unlocked Till (verified operator session, proof optional offline):
    // offline unlocks mint no server proof, but the PIN-verified session is
    // the same trust root the Till uses for offline counter sales. A locked
    // Till (no session at all) still cannot touch tabs.
    if (sharedTillOperatorSessions.getOperatorProof(event?.sender?.id)) return null
    if (sharedTillOperatorSessions.get(event?.sender?.id)) return null
    return {
      success: false,
      code: 'operator_proof_required',
      error: 'Unlock Till with the serving staff PIN before opening or changing a tab while offline.'
    }
  }

  /**
   * @param {Record<string, unknown>|null|undefined} data Existing IPC callers supply an object payload; this expected-data view preserves the spread and does not validate it.
   * @param {SharedTillActionContextExpectedData} tillContext Created by the local authorization helpers above; this describes that returned shape.
   * @param {'order'|'tab'} [kind]
   */
  function buildAuthoritativeTillPayload(data, tillContext, kind = 'order') {
    if (!tillContext?.shared || !tillContext.session) return data
    const session = tillContext.session
    /** @type {Record<string, unknown>} */
    const payload = {
      ...(data || {}),
      outlet_id: session.outletId,
      shift_id: session.shiftId,
      cashier_id: session.staffId,
      cashier_name: session.staffName
    }
    if (tillContext.operatorProof) payload._operator_proof = tillContext.operatorProof
    if (kind === 'tab' || Object.prototype.hasOwnProperty.call(data || {}, 'waiter_id')) {
      payload.waiter_id = session.staffId
      payload.waiter_name = session.staffName
    }
    return payload
  }

  /**
   * @param {import('electron').IpcMainInvokeEvent} event
   * @param {{success?:unknown}|null|undefined} result Database result is consumed only for its existing success flag; this expected-data view does not validate returned data.
   */
  function finalizeSharedTillMutation(event, result) {
    if (result?.success) {
      const session = sharedTillOperatorSessions.get(event?.sender?.id)
      if (session?.mode === TILL_OPERATOR_MODES.STRICT) sharedTillOperatorSessions.consumeStrict(event?.sender?.id)
    }
    return result
  }

  const DEV_ENTERPRISE_PREVIEW_CAPABILITIES = new Set([
    'front_desk_dashboard.view',
    'room_moves.view',
    'room_types.view',
    'floors_sections.view',
    'folios.view',
    'hotel_kpis.view',
    'advanced_housekeeping.view',
    'corporate_accounts.view',
    'rate_plans.view',
    'channel_manager.view',
    'channel_manager.manage',
    'documents.view',
    'documents.manage',
    'documents.generate',
    'hotel_roles.view',
    'payment_gateway.view',
    'payment_gateway.manage',
    'guest_messaging.manage',
    'guest_messaging.send',
    'guest_portal.configure',
    'guest_crm.view',
    'guest_crm.manage',
    'guest_crm.vip',
    'guest_crm.blacklist',
    'night_audit.close',
    'night_audit.reopen',
    'night_audit.checks',
    'checkin.manage',
    'checkout.manage',
    'early_checkin.manage',
    'late_checkout.manage',
    'cancellation.manage',
    'cancellation.approve',
    'room_attributes.view',
    'room_attributes.manage',
    'advanced_rates.view'
  ])

  /** @param {string} capabilityName @param {string} [errorMessage] */
  async function requireCapabilityOrDevEnterprisePreview(capabilityName, errorMessage) {
    try {
      return await requireCapability(capabilityName, errorMessage)
    } catch (error) {
      const canPreview = !app.isPackaged && DEV_ENTERPRISE_PREVIEW_CAPABILITIES.has(capabilityName)
      if (!canPreview) throw error
      console.warn(`[Enterprise Preview] Allowing local development read for ${capabilityName}:`, (/** @type {ErrorMessageReadView | null | undefined} */ (error))?.message || error)
      return await getAccessSnapshot().catch(() => null)
    }
  }

  // -- AI Ops Agent ----------------------------------------------------------
  const ai = createAiOrchestrator({
    appUserDataPath: app.getPath('userData'),
    db,
    requireCapability,
    requireCommercialFeature
  })

  ipcMain.handle('ai:turn', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'ai:turn'>>} */ async (_, payload = {}) => {
    // §2/RS12: AI providers are non-sync egress — zero attempts while a
    // local Bar authority is active (same gate as desktop updates).
    if (!isCloudWorkspaceActive()) return { success: false, error: 'AI assistance is not available in local Bar mode. No network request was made.' }
    try {
      await requireCapability('dashboard.view')
      const message = String(payload?.message || '').trim()
      if (!message) return { success: false, error: 'Message is required.' }
      const model = payload?.model || null
      const route = String(payload?.route || '').trim() || null
      const threadId = String(payload?.threadId || '').trim() || 'default'
      const uiContext = payload?.uiContext && typeof payload.uiContext === 'object' ? payload.uiContext : null
      const result = await ai.turn({ message, model, route, threadId, uiContext })
      return { success: true, ...result }
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message || 'AI request failed.' }
    }
  })

  ipcMain.handle('ai:catalog', async () => {
    try {
      await requireCapability('dashboard.view')
      return { success: true, items: ai.getLocalCatalog() }
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message || 'Could not load assistant topics.', items: [] }
    }
  })

  ipcMain.handle('ai:execute', async (_, payload = {}) => {
    try {
      await requireCapability('dashboard.view')
      const proposalId = String(payload?.proposalId || '').trim()
      if (!proposalId) return { success: false, error: 'proposalId is required.' }
      // The concrete executor ignores arguments, writes its rejection audit,
      // and always throws; await it directly so the existing caught error is
      // returned without asserting a successful result shape.
      await ai.execute()
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message || 'AI action failed.' }
    }
  })

  // -- Collections: Preview (read-only, no AI call) ---------------------------
  // Returns a structured preview of what bulk_record_payment would collect.
  // The UI must show this to the user and require explicit confirmation before
  // calling ai:collections:execute.
  ipcMain.handle('ai:collections:preview', async (_, payload = {}) => {
    try {
      await requireCapability('payments.record')
      const bookingIds = Array.isArray(payload?.booking_ids) ? payload.booking_ids : []
      const method = String(payload?.method || 'cash')
      const HIGH_VALUE_THRESHOLD = 5000

      const allBookings = await db.getAllBookings().catch(() => [])
      const today = new Date().toISOString().slice(0, 10)
      const bookingMap = new Map((Array.isArray(allBookings) ? allBookings : []).map((b) => [b.id, b]))

      const items = []
      let totalAmount = 0
      let skippedCount = 0

      // If no specific IDs passed, use all eligible unpaid bookings
      const idsToProcess = bookingIds.length > 0
        ? bookingIds
        : (Array.isArray(allBookings) ? allBookings : [])
            .filter((b) => b && (b.status || '') !== 'cancelled')
            .map((b) => b.id)

      for (const bookingId of idsToProcess) {
        const b = bookingMap.get(bookingId)
        if (!b) { skippedCount++; continue }
        if ((b.status || '') === 'cancelled') { skippedCount++; continue }

        const total = Number(b.total_amount || 0) + Number(b.charges_total || 0)
        const paid = Number(b.amount_paid || 0)
        const balance = Math.max(0, total - paid)
        if (balance < 0.01) { skippedCount++; continue }

        const checkOut = (b.check_out || '').slice(0, 10)
        const checkIn = (b.check_in || '').slice(0, 10)
        let bucket = 'future'
        if (checkOut < today) bucket = 'overdue'
        else if (checkIn <= today && checkOut >= today) bucket = 'due_today'

        items.push({
          booking_id: bookingId,
          guest: b.customer_name || b.guest_name || 'Guest',
          room_number: b.room_number || null,
          amount: balance,
          bucket,
          check_in: b.check_in,
          check_out: b.check_out,
          status: b.status
        })
        totalAmount += balance
      }

      return {
        success: true,
        type: 'payment_preview',
        total: totalAmount,
        count: items.length,
        skipped: skippedCount,
        method,
        high_value: totalAmount >= HIGH_VALUE_THRESHOLD,
        high_value_threshold: HIGH_VALUE_THRESHOLD,
        items
      }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Preview failed.' }
    }
  })

  // -- Collections: Execute (RPC-safe, streaming via IPC events) -------------
  // Iterates items from a confirmed preview, calls updateBookingPayment for each,
  // and emits progress events to the renderer after every booking.
  ipcMain.handle('ai:collections:execute', async (event, payload = {}) => {
    try {
      await requireCapability('payments.record')

      // P0.6: Bulk actions gate - must also respect AI_ACTIONS_ENABLED
      if (process.env.BOROKO_AI_ACTIONS_ENABLED !== 'true') {
        return { success: false, error: 'AI actions are currently disabled for safety. You can still ask questions and request summaries.' }
      }

      const items = Array.isArray(payload?.items) ? payload.items : []
      const method = String(payload?.method || 'cash')
      const batchKey = `ai:batch:${new Date().toISOString()}`
      const seenIds = new Set()

      if (items.length === 0) return { success: false, error: 'No items to process.' }

      /** @param {Record<string, unknown> & {timestamp: number}} data */
      const emit = (data) => {
        try { event.sender.send('ai:collections:progress', { ...data, timestamp: data.timestamp || Date.now() }) } catch { /* window closed */ }
      }

      emit({ type: 'started', total: items.length, timestamp: Date.now() })

      const results = []
      let successCount = 0
      let skipCount = 0
      let errorCount = 0

      const allBookings = await db.getAllBookings().catch(() => [])
      const bookingMap = new Map((Array.isArray(allBookings) ? allBookings : []).map((b) => [b.id, b]))

      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const { booking_id, guest, amount } = item

        emit({ type: 'processing', index: i, booking_id, guest, amount, total: items.length, timestamp: Date.now() })

        if (seenIds.has(booking_id)) {
          results.push({ booking_id, guest, status: 'skipped', reason: 'duplicate' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id, guest, reason: 'duplicate', timestamp: Date.now() })
          continue
        }
        seenIds.add(booking_id)

        if (!booking_id || !amount || amount < 0.01) {
          results.push({ booking_id, guest, status: 'skipped', reason: 'invalid_data' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id, guest, reason: 'invalid_data', timestamp: Date.now() })
          continue
        }

        const existing = bookingMap.get(booking_id)
        if (existing && (existing.status || '') === 'cancelled') {
          results.push({ booking_id, guest, status: 'skipped', reason: 'cancelled' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id, guest, reason: 'cancelled', timestamp: Date.now() })
          continue
        }
        if (existing && (existing.status || '') === 'checked_out') {
          results.push({ booking_id, guest, status: 'skipped', reason: 'already_checked_out' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id, guest, reason: 'already_checked_out', timestamp: Date.now() })
          continue
        }

        try {
          const intentKey = `${batchKey}:${booking_id}`
          const res = await db.updateBookingPayment(booking_id, amount, method, 'payment', null, intentKey)
          results.push({ booking_id, guest, amount, status: 'paid', ...res })
          successCount++
          emit({ type: 'success', index: i, booking_id, guest, amount, timestamp: Date.now() })
        } catch (e) {
          const errMsg = (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Payment failed'
          results.push({ booking_id, guest, amount, status: 'error', error: errMsg })
          errorCount++
          emit({ type: 'error', index: i, booking_id, guest, amount, error: errMsg, timestamp: Date.now() })
        }
      }

      const summary = {
        success: true,
        total_processed: items.length,
        success_count: successCount,
        skip_count: skipCount,
        error_count: errorCount,
        results
      }

      emit({ type: 'complete', ...summary, timestamp: Date.now() })

      const user = db.getCurrentUser?.() || null
      const lodgeId = db.getActiveProfile?.()?.lodge_id || user?.lodge_id || null
      // P0-6: Distinct audit event for bulk collections execution
      writeAiAuditLog({
        user, lodgeId, event: 'ai.collections.execute',
        payload: {
          source: 'bulk_workflow',
          total_processed: items.length,
          success_count: successCount,
          skip_count: skipCount,
          error_count: errorCount,
          affected_booking_ids: (results || []).filter(r => r.status === 'paid').map(r => r.booking_id).slice(0, 50),
          error_summaries: (results || []).filter(r => r.status === 'error').map(r => ({ booking_id: r.booking_id, error: r.error })).slice(0, 20),
          method
        }
      }, { userDataPath: app.getPath('userData') })

      return summary
    } catch (e) {
      const user = db.getCurrentUser?.() || null
      const lodgeId = db.getActiveProfile?.()?.lodge_id || user?.lodge_id || null
      writeAiAuditLog({
        user, lodgeId, event: 'ai.collections.execute.failed',
        payload: { source: 'bulk_workflow', error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Execution failed.' }
      }, { userDataPath: app.getPath('userData') })
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Execution failed.' }
    }
  })

  // -- Overdue Checkouts: Preview ------------------------------------------------
  ipcMain.handle('ai:overdue:preview', async (_, payload = {}) => {
    try {
      await requireCapability('bookings.view')
      const bookingIds = Array.isArray(payload?.booking_ids) ? payload.booking_ids : []
      const allBookings = await db.getAllBookings().catch(() => [])
      const todayStr = new Date().toISOString().slice(0, 10)

      const overdue = (Array.isArray(allBookings) ? allBookings : [])
        .filter(b => b.check_out && b.check_out.slice(0, 10) < todayStr && (b.status === 'checked_in' || b.status === 'confirmed'))
        .filter(b => bookingIds.length === 0 || bookingIds.includes(b.id))

      const bookings = overdue.map(b => ({
        id: b.id,
        guest: b.customer_name || b.guest_name || 'Guest',
        room: b.room_number || null,
        check_in: b.check_in,
        check_out: b.check_out,
        status: b.status,
        balance: Math.max(0, Number(b.total_amount || 0) + Number(b.charges_total || 0) - Number(b.amount_paid || 0))
      }))

      return {
        success: true,
        count: bookings.length,
        bookings
      }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Overdue preview failed.' }
    }
  })

  // -- Overdue Checkouts: Execute (streaming progress) --------------------------
  ipcMain.handle('ai:overdue:execute', async (event, payload = {}) => {
    try {
      await requireCapability('bookings.manage')

      // P0.6: Bulk actions gate - must also respect AI_ACTIONS_ENABLED
      if (process.env.BOROKO_AI_ACTIONS_ENABLED !== 'true') {
        return { success: false, error: 'AI actions are currently disabled for safety. You can still ask questions and request summaries.' }
      }

      const bookingIds = [...new Set(Array.isArray(payload?.booking_ids) ? payload.booking_ids : [])]
      if (!bookingIds.length) return { success: false, error: 'No booking IDs provided.' }

      const allBookings = await db.getAllBookings().catch(() => [])
      const bookingMap = new Map((Array.isArray(allBookings) ? allBookings : []).map((b) => [b.id, b]))

      /** @param {Record<string, unknown> & {timestamp: number}} data */
      const emit = (data) => {
        try { event.sender.send('ai:overdue:progress', { ...data, timestamp: data.timestamp || Date.now() }) } catch { /* window closed */ }
      }

      emit({ type: 'started', total: bookingIds.length, timestamp: Date.now() })

      const results = []
      let successCount = 0
      let skipCount = 0
      let errorCount = 0

      for (let i = 0; i < bookingIds.length; i++) {
        const id = bookingIds[i]
        emit({ type: 'processing', index: i, booking_id: id, total: bookingIds.length, timestamp: Date.now() })

        const existing = bookingMap.get(id)
        if (existing && (existing.status || '') === 'cancelled') {
          results.push({ booking_id: id, status: 'skipped', reason: 'cancelled' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id: id, reason: 'cancelled', timestamp: Date.now() })
          continue
        }
        if (existing && (existing.status || '') === 'checked_out') {
          results.push({ booking_id: id, status: 'skipped', reason: 'already_checked_out' })
          skipCount++
          emit({ type: 'skipped', index: i, booking_id: id, reason: 'already_checked_out', timestamp: Date.now() })
          continue
        }

        try {
          await db.updateBookingStatus(id, 'checked_out')
          results.push({ booking_id: id, status: 'checked_out' })
          successCount++
          emit({ type: 'success', index: i, booking_id: id, timestamp: Date.now() })
        } catch (e) {
          const errMsg = (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Checkout failed'
          results.push({ booking_id: id, status: 'error', error: errMsg })
          errorCount++
          emit({ type: 'error', index: i, booking_id: id, error: errMsg, timestamp: Date.now() })
        }
      }

      const summary = {
        success: true,
        total_processed: bookingIds.length,
        success_count: successCount,
        skip_count: skipCount,
        error_count: errorCount,
        results
      }
      emit({ type: 'complete', ...summary, timestamp: Date.now() })

      const user = db.getCurrentUser?.() || null
      const lodgeId = db.getActiveProfile?.()?.lodge_id || user?.lodge_id || null
      // P0-6: Distinct audit event for bulk overdue checkout execution
      writeAiAuditLog({
        user, lodgeId, event: 'ai.overdue.execute',
        payload: {
          source: 'bulk_workflow',
          total_processed: bookingIds.length,
          success_count: successCount,
          skip_count: skipCount,
          error_count: errorCount,
          affected_booking_ids: bookingIds.slice(0, 50),
          error_summaries: (results || []).filter(r => r.status === 'error').map(r => ({ booking_id: r.booking_id, error: r.error })).slice(0, 20)
        }
      }, { userDataPath: app.getPath('userData') })

      return summary
    } catch (e) {
      const user = db.getCurrentUser?.() || null
      const lodgeId = db.getActiveProfile?.()?.lodge_id || user?.lodge_id || null
      writeAiAuditLog({
        user, lodgeId, event: 'ai.overdue.execute.failed',
        payload: { source: 'bulk_workflow', error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Execution failed.' }
      }, { userDataPath: app.getPath('userData') })
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Execution failed.' }
    }
  })


  // -- Master Admin Setup -----------------------------------------------------
  // Versioned bootstrap status: present / available / unknown. A failed or
  // offline check is `unknown`, never boolean false (which setup treated as
  // "safe to initialise").
  ipcMain.handle('admin:exists', async () => db.getMasterAdminBootstrapStatus().catch(() => ({ version: 1, status: 'unknown' })))
  ipcMain.handle('admin:getCommandCentralReauthStatus', async () => {
    const user = requireMasterAdmin()
    const status = commandCentralElevation.status(/** @type {string} */ (user.id))
    return { ok: true, verified: status.verified, expires_at: status.expiresAt }
  })
  ipcMain.handle('admin:reauthenticateCommandCentral', async (_, password) => {
    try {
      const user = requireMasterAdmin()
      if (!String(password || '')) throw new Error('Master password is required')
      // Current and restored sessions normalize email but leave ids unvalidated.
      // Gate calls retain the expected string actor-id contract without coercion.
      const verified = await db.checkMasterAdmin(/** @type {string} */ (user.email), String(password))
      if (!verified?.isMasterAdmin || verified.id !== user.id) throw new Error('Master password was not accepted')
      if (db.getCurrentUser() !== user) throw new Error('The Command Central session changed. Sign in and try again.')
      const status = commandCentralElevation.grant(/** @type {string} */ (user.id))
      return { ok: true, verified: true, expires_at: status.expiresAt }
    } catch (error) {
      commandCentralElevation.clear()
      return { ok: false, verified: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not re-authenticate Command Central' }
    }
  })
  ipcMain.handle('admin:setup', async (_, name, email, password) => {
    try { return await db.createMasterAdmin(name, email, password) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Admin: Company & License Management -----------------------------------
  ipcMain.handle('admin:getCompanies', async (_, params = null) => {
    try {
      requireMasterAdmin(); await requireCapability('command_central.companies.manage');
      // CC07: paged directory reads when the renderer sends paging params;
      // the bare-array legacy read stays for portfolio/probe consumers.
      return params ? await db.getCompaniesPage(params) : await db.getAllCompanies()
    }
    catch (e) { console.error('[admin:getCompanies]', (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || e); throw e }
  })
  ipcMain.handle('admin:getCompanyEvidencePack', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.companies.manage'); return await db.getCompanyEvidencePack(lodgeId) }
    catch (e) { console.error('[admin:getCompanyEvidencePack]', (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || e); throw e }
  })
  async function readLocalCompanySupportEvidence(lodgeId, includeAuthority = false) {
    requireMasterAdmin()
    await requireCapability('command_central.companies.manage')
    const target = assertCommandCentralTarget(lodgeId)
    const before = barLocalRuntime?.status()
    if (!barLocalRuntime || before?.authority_mode !== 'bar_local' || before.training
      || !before.session_active || !before.session?.business_id) return null
    const business = before.session.business_id
    const mappedCompany = before.adapter?.identity?.lodge_id || business
    if (mappedCompany !== target) return null
    const authority = before.adapter?.authority
    if (!authority?.authority_id || !Number.isSafeInteger(authority.authority_epoch)) return null
    const response = await barLocalRuntime.adminGetSupportSnapshot()
    const after = barLocalRuntime.status()
    const retained = /** @type {{snapshot?:{authority_id?:unknown,generation?:unknown}}|null} */ (response?.snapshot || null)
    if (after.authority_mode !== 'bar_local' || !after.session_active
      || after.session?.business_id !== business || after.session?.device_id !== before.session.device_id
      || (after.adapter?.identity?.lodge_id || business) !== target
      || after.adapter?.authority?.authority_id !== authority.authority_id
      || after.adapter?.authority?.authority_epoch !== authority.authority_epoch
      || retained?.snapshot?.authority_id !== authority.authority_id || retained.snapshot.generation !== authority.authority_epoch
      || (after.session?.staff?.staff_id || after.session?.staff?.id) !== (before.session.staff?.staff_id || before.session.staff?.id)) return null
    const projected = projectSupportSnapshot(response?.snapshot, business)
    return projected ? { ...projected, businessId: target, ...(includeAuthority ? { authorityId: authority.authority_id } : {}) } : null
  }
  ipcMain.handle('admin:getLocalCompanySupportEvidence', (_, lodgeId) => readLocalCompanySupportEvidence(lodgeId))
  const supportDraftStore = createCommandCentralSupportDraftStore({ userDataPath: app.getPath('userData'), safeStorage })
  const authorizedSupportDraftScope = (lodgeId) => resolveAuthorizedSupportDraftScope({
    getActor: requireMasterAdmin, getGeneration: () => state.authSessionGeneration,
    readEvidence: (id) => readLocalCompanySupportEvidence(id, true),
    requireCapability: () => requireCapability('command_central.companies.manage')
  }, lodgeId)
  ipcMain.handle('admin:getLocalCompanySupportDraft', async (_, lodgeId) => supportDraftStore.read(await authorizedSupportDraftScope(lodgeId)))
  ipcMain.handle('admin:saveLocalCompanySupportDraft', async (_, lodgeId, text, revision) =>
    supportDraftStore.save(await authorizedSupportDraftScope(lodgeId), text, revision))
  ipcMain.handle('admin:getCurrentLocalSupportEvidence', () => {
    requireMasterAdmin()
    const status = barLocalRuntime?.status()
    const businessId = status?.authority_mode === 'bar_local' ? status.adapter?.identity?.lodge_id || status.session?.business_id : null
    return businessId ? readLocalCompanySupportEvidence(businessId) : null
  })
  ipcMain.handle('admin:getLicenses', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.licensing.manage'); return await db.getLicenses() }
    catch (e) { console.error('[admin:getLicenses]', (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || e); throw e }
  })
  // These legacy channels are intentionally retained as explicit refusals for
  // older renderer builds. They must not remain alternate write paths around
  // the governed commercial subscription RPC and its operation/audit envelope.
  const legacyLicenseMutationRefusal = 'Direct license mutation is disabled. Use the Command Central commercial subscription assignment workflow.'
  ipcMain.handle('admin:createLicense', async () => ({ success: false, error: legacyLicenseMutationRefusal }))
  ipcMain.handle('admin:assignCommercialSubscription', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      assertCommandCentralTarget(payload?.lodge_id)
      // High-risk operation contract: the renderer mints one stable
      // operation ID for the frozen assignment intent before the first
      // write and reuses it on receipt-checked retries. Main must never
      // fabricate a per-call UUID here — a fresh ID after an ambiguous
      // timeout would defeat the server operation claim (payload-digest
      // bound, replay returns the original receipt). Actor identity is
      // session-bound, never taken from form fields.
      const operationId = String(payload?.operation_id || '').trim()
      if (!operationId) throw new Error('A stable operation ID for this assignment review is required. Reopen the assignment and try again.')
      // Recheck elevation immediately before the write, after the async
      // capability check: expiry, logout, or an operator switch during
      // review must refuse without any mutation (and never auto-submit).
      requireFreshCommandCentralReauth()
      return await db.assignCommercialSubscription({
        ...(payload || {}),
        operation_id: operationId,
        actor_id: admin.id,
        actor_email: admin.email,
        activated_by: admin.email
      })
    }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('admin:issueSubscriptionContract', async () => ({ success: false, error: legacyLicenseMutationRefusal }))
  ipcMain.handle('admin:updateLicense', async () => ({ success: false, error: legacyLicenseMutationRefusal }))
  ipcMain.handle('admin:deleteLicense', async () => ({ success: false, error: 'Direct license deletion is disabled. Use the governed company lifecycle or subscription workflow.' }))

  // -- Admin: Broadcasts -----------------------------------------------------
  ipcMain.handle('admin:getBroadcasts', async () => {
    try {
      requireMasterAdmin()
      if (workspaceHost.isLocalBarActive()) throw new Error('Hosted announcements are unavailable in the local Bar workspace. Protected local drafts remain available.')
      await requireCapability('command_central.view')
      return await db.getBroadcasts()
    }
    catch (error) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message) || 'Unable to load Command Central broadcasts') }
  })
  ipcMain.handle('admin:getActiveBroadcasts', async () => db.getActiveBroadcasts().catch(() => []))
  ipcMain.handle('admin:getExpenses', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getAdminExpenses() }
    catch (error) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message) || 'Unable to load Command Central expenses') }
  })
  ipcMain.handle('admin:createExpense', async (_, data) => {
    try { requireFreshCommandCentralReauth(); return await db.createAdminExpense(data) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('admin:updateExpense', async (_, id, data) => {
    try { requireFreshCommandCentralReauth(); return await db.updateAdminExpense(id, data) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('admin:deleteExpense', async (_, id) => {
    try { requireFreshCommandCentralReauth(); return await db.deleteAdminExpense(id) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('admin:createBroadcast', async (_, data) => {
    try {
      requireFreshCommandCentralReauth()
      if (workspaceHost.isLocalBarActive()) throw new Error('Hosted announcements are unavailable in the local Bar workspace.')
      return await db.createBroadcast(data)
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  const renewalDraftStore = createCommandCentralSupportDraftStore({ userDataPath: app.getPath('userData'), safeStorage, kind: 'renewal' })
  const authorizedRenewalDraftScope = async (expectedOperator) => {
    const scope = await resolveAuthorizedRenewalDraftScope({
      getActor: requireMasterAdmin, getGeneration: () => state.authSessionGeneration,
      requireCapability: () => requireCapability('command_central.licensing.manage'),
      getAuthorityUrl: () => import.meta.env?.VITE_SUPABASE_URL
    })
    if (scope.operatorId !== expectedOperator) throw new Error('The renewal draft operator changed. Reopen the workspace.')
    return { scope, scopeKey: broadcastDraftScopeKey(scope, state.authSessionGeneration) }
  }
  ipcMain.handle('admin:getRenewalDrafts', async (_, operator) => {
    const { scope, scopeKey } = await authorizedRenewalDraftScope(operator)
    return { scopeKey, draft: renewalDraftStore.read(scope) }
  })
  ipcMain.handle('admin:saveRenewalDrafts', async (_, operator, expectedScopeKey, text, revision) => {
    const { scope, scopeKey } = await authorizedRenewalDraftScope(operator)
    if (scopeKey !== expectedScopeKey) throw new Error('The renewal draft scope changed. Reload protected drafts before saving.')
    return renewalDraftStore.save(scope, text, revision)
  })
  const broadcastDraftStore = createCommandCentralSupportDraftStore({ userDataPath: app.getPath('userData'), safeStorage, kind: 'broadcast' })
  const authorizedBroadcastDraftScope = async (expectedOperator) => {
    const scope = await resolveAuthorizedBroadcastDraftScope({
      getActor: requireMasterAdmin, getGeneration: () => state.authSessionGeneration,
      requireCapability: () => requireCapability('command_central.view'),
      getAuthorityUrl: () => import.meta.env?.VITE_SUPABASE_URL
    })
    if (scope.operatorId !== expectedOperator) throw new Error('The broadcast draft operator changed. Reopen the workspace.')
    return { scope, scopeKey: broadcastDraftScopeKey(scope, state.authSessionGeneration) }
  }
  ipcMain.handle('admin:getBroadcastDrafts', async (_, operator) => {
    const { scope, scopeKey } = await authorizedBroadcastDraftScope(operator)
    return { scopeKey, draft: broadcastDraftStore.read(scope) }
  })
  ipcMain.handle('admin:saveBroadcastDrafts', async (_, operator, expectedScopeKey, text, revision) => {
    const { scope, scopeKey } = await authorizedBroadcastDraftScope(operator)
    if (scopeKey !== expectedScopeKey) throw new Error('The broadcast draft scope changed. Reload protected drafts before saving.')
    return broadcastDraftStore.save(scope, text, revision)
  })
  ipcMain.handle('admin:updateBroadcast', async (_, id, data) => {
    try {
      requireFreshCommandCentralReauth()
      return await db.updateBroadcast(id, data)
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:deleteBroadcast', async (_, id) => {
    try {
      requireFreshCommandCentralReauth()
      return await db.deleteBroadcast(id)
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Admin: Feature Flags --------------------------------------------------
  ipcMain.handle('admin:getLodgeFeatures', async (_, lodgeId) => {
    try { requireCurrentLodgeOrSuperAdmin(lodgeId); return await db.getLodgeFeatures(lodgeId) }
    catch (error) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message) || 'Unable to load lodge feature overrides') }
  })
  ipcMain.handle('admin:setLodgeFeature', async (_, lodgeId, name, enabled, metadata) => {
    try {
      requireFreshCommandCentralReauth()
      return await db.setLodgeFeature(lodgeId, name, enabled, metadata || {})
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:clearLodgeFeature', async (_, lodgeId, name) => {
    try {
      requireFreshCommandCentralReauth()
      return await db.clearLodgeFeature(lodgeId, name)
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:getCommercialEntitlementOverrides', async (_, lodgeId, productId) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.licensing.manage')
      assertCommandCentralTarget(lodgeId)
      return await db.getCommercialEntitlementOverrides(lodgeId, productId)
    } catch (error) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message) || 'Unable to load commercial entitlement overrides') }
  })
  ipcMain.handle('admin:getCommercialTransitionPreview', async (_, lodgeId, productId, targetPackageKey, referenceDate) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.licensing.manage')
      assertCommandCentralTarget(lodgeId)
      return await db.getCommercialTransitionPreview(lodgeId, productId, targetPackageKey, referenceDate || null)
    } catch (error) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to preview the commercial transition' } }
  })
  ipcMain.handle('admin:setCommercialEntitlementOverride', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      assertCommandCentralTarget(payload?.lodge_id)
      return await db.setCommercialEntitlementOverride({
        ...(payload || {}),
        lodge_id: payload.lodge_id,
        operation_id: String(payload?.operation_id || '').trim() || crypto.randomUUID(),
        actor_id: admin.id,
        actor_email: admin.email,
        fresh_auth_at: new Date().toISOString()
      })
    } catch (error) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to save the commercial entitlement override' } }
  })
  ipcMain.handle('admin:revokeCommercialEntitlementOverride', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      assertCommandCentralTarget(payload?.lodge_id)
      return await db.revokeCommercialEntitlementOverride({
        ...(payload || {}),
        lodge_id: payload.lodge_id,
        operation_id: String(payload?.operation_id || '').trim() || crypto.randomUUID(),
        actor_id: admin.id,
        actor_email: admin.email,
        fresh_auth_at: new Date().toISOString()
      })
    } catch (error) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to revoke the commercial entitlement override' } }
  })
  ipcMain.handle('admin:applyCommercialUserRemediation', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      await requireCapability('command_central.security.manage')
      assertCommandCentralTarget(payload?.lodge_id)
      return await db.applyCommercialUserRemediation({
        ...(payload || {}),
        lodge_id: payload.lodge_id,
        operation_id: String(payload?.operation_id || '').trim() || crypto.randomUUID(),
        actor_id: admin.id,
        actor_email: admin.email,
        fresh_auth_at: new Date().toISOString()
      })
    } catch (error) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (error))?.message || 'Unable to apply the commercial user remediation' } }
  })
  ipcMain.handle('admin:getAllLodgeFeatures', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.companies.manage'); return await db.getAllLodgeFeatures() }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load lodge feature overrides') }
  })
  ipcMain.handle('admin:getTestDataResetPreview', async (_, lodgeId, payload) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.destructive.manage')
      assertCommandCentralTarget(lodgeId)
      return await db.getTestDataResetPreview(lodgeId, payload || {})
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:runTestDataReset', async (_, lodgeId, payload) => {
    // Synchronous latch FIRST: before any await, a second submission for
    // the same preview binding is rejected without touching the domain.
    const bindingId = typeof payload?.preview_binding_id === 'string' ? payload.preview_binding_id : ''
    if (bindingId && testResetBindingsInFlight.has(bindingId)) {
      return { success: false, error: 'A test reset for this preview is already in progress. No reset was performed.' }
    }
    if (bindingId) testResetBindingsInFlight.add(bindingId)
    try {
      const admin = requireFreshCommandCentralReauth()
      // Execution carries the same destructive capability and exact-target
      // checks as the preview; elevation alone is not authorisation.
      await requireCapability('command_central.destructive.manage')
      assertCommandCentralTarget(lodgeId)
      requireFreshCommandCentralReauth()
      // Trusted actor/elevation injection: renderer-supplied identity
      // fields are overwritten, never trusted.
      return await db.runTestDataReset(lodgeId, {
        ...(payload || {}),
        actor_id: admin.id,
        actor_email: admin.email,
        fresh_auth_at: new Date().toISOString()
      })
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
    finally { if (bindingId) testResetBindingsInFlight.delete(bindingId) }
  })
  ipcMain.handle('admin:getTestDataResetAudit', async (_, lodgeId, limit) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.destructive.manage')
      assertCommandCentralTarget(lodgeId)
      return await db.getTestDataResetAudit(lodgeId, limit || 20)
    } catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load reset audit history') }
  })

  // -- Admin: Support Tickets ------------------------------------------------
  ipcMain.handle('admin:getCommandCentralSupportPage', async (_, lodgeId, options) => {
    requireMasterAdmin(); await requireCapability('command_central.support.manage')
    requireMasterAdmin()
    if (workspaceHost.isLocalBarActive()) throw new Error('Hosted support history is unavailable in the local Bar workspace.')
    return db.getCommandCentralSupportPage(lodgeId, options || {})
  })
  ipcMain.handle('admin:applyCommandCentralSupportCase', async (_, input) => {
    requireFreshCommandCentralReauth()
    await requireCapability('command_central.support.manage')
    const actor = requireFreshCommandCentralReauth()
    if (workspaceHost.isLocalBarActive()) throw new Error('Hosted support changes are unavailable in the local Bar workspace.')
    return db.applyCommandCentralSupportCase(input, actor)
  })
  ipcMain.handle('admin:getSupportTickets', async (_, filters) => {
    try { requireMasterAdmin(); await requireCapability('command_central.support.manage'); return await db.getSupportTickets(filters || {}) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load support tickets') }
  })
  ipcMain.handle('admin:createSupportTicket', async (_, data) => {
    try {
      requireRole()
      const user = getCurrentUserOrRestore()
      const submitted = data && typeof data === 'object' ? data : {}
      const activeProfile = db.getActiveProfile?.()
      // A normal lodge session may report only against its current company.
      // Command Central retains the explicit target selection needed to support
      // another company, but it is already behind the master-admin boundary.
      const ticketData = user?.isMasterAdmin
        ? submitted
        : {
            ...submitted,
            lodge_id: user?.lodge_id || activeProfile?.lodge_id || null,
            lodge_name: activeProfile?.lodge_name || activeProfile?.company_name || null
          }
      if (!ticketData.lodge_id) throw new Error('An active company is required to create a support request')
      const result = await db.createSupportTicket(ticketData)
      // Fire-and-forget email notification
      const isUpgrade = ticketData.category === 'Upgrade Request'
      const { subject, html } = isUpgrade
        ? buildUpgradeRequestEmail(ticketData)
        : buildSupportTicketEmail(ticketData)
      sendNotificationEmail(subject, html).catch(() => {})
      return result
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:updateSupportTicket', async (_, id, updates) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.support.manage'); return await db.updateSupportTicket(id, updates) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:addSupportTicketMessage', async (_, id, payload) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.support.manage'); return await db.addSupportTicketMessage(id, payload || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // CC10: archive/restore are audited status transitions (never deletes).
  ipcMain.handle('admin:archiveSupportTicket', async (_, id, reason) => {
    requireFreshCommandCentralReauth(); await requireCapability('command_central.support.manage')
    throw new Error('Refresh the case and use the reviewed transition with its original operation ID.')
  })
  ipcMain.handle('admin:restoreSupportTicket', async (_, id, reason) => {
    requireFreshCommandCentralReauth(); await requireCapability('command_central.support.manage')
    throw new Error('Refresh the case and use the reviewed transition with its original operation ID.')
  })
  ipcMain.handle('admin:deleteSupportTicket', async (_, id) => {
    try { requireFreshCommandCentralReauth(); return await db.deleteSupportTicket(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Admin: Activity Logs --------------------------------------------------
  ipcMain.handle('admin:getActivityLogs', async (_, filters) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getActivityLogs(filters || {}) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load Command Central activity') }
  })

  ipcMain.handle('admin:getAuditSummary', async (_, filters) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getAuditSummary(filters || {}) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load Command Central audit summary') }
  })
  ipcMain.handle('admin:recordCommandCentralHealthRun', async (_, payload = {}) => {
    try {
      const actor = requireMasterAdmin()
      return await db.recordCommandCentralHealthRun({ ...payload, actor_id: actor.id, actor_email: actor.email })
    } catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView} */ (error))?.message || 'Unable to record Command Central diagnostic run' } }
  })
  ipcMain.handle('admin:listCommandCentralHealthRuns', async (_, limit) => {
    try { requireMasterAdmin(); return await db.listCommandCentralHealthRuns(limit || 20) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load Command Central diagnostic history') }
  })

  // -- Admin Notifications --------------------------------------------------
  ipcMain.handle('admin:createNotification', async (_, payload) => {
    try { requireFreshCommandCentralReauth(); return { ok: true, id: await db.createNotification(payload) } }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView} */ (error))?.message || 'Failed to create notification' } }
  })
  ipcMain.handle('admin:getNotifications', async (_, filters) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getNotifications(filters || {}) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load Command Central notifications') }
  })
  // CC16: unread-count failures are explicit errors, never a displayed zero.
  ipcMain.handle('admin:getUnreadCount', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getUnreadCount() }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load the unread notification count') }
  })
  ipcMain.handle('admin:markNotificationsRead', /** @param {unknown} _ @param {unknown} ids @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'admin:markNotificationsRead'>>} */ async (_, ids) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return { ok: true, count: await db.markNotificationsRead(ids) } }
    catch (e) { return { ok: false, count: 0, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:cleanupNotifications', /** @param {unknown} _ @param {unknown} days @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'admin:cleanupNotifications'>>} */ async (_, days) => {
    try { requireFreshCommandCentralReauth(); return { ok: true, count: await db.cleanupNotifications(days) } }
    catch (e) { return { ok: false, count: 0, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Release Control --------------------------------------------------------
  ipcMain.handle('admin:getScheduledReleases', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.releases.manage'); return await db.getScheduledReleases() }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load scheduled releases') }
  })
  ipcMain.handle('admin:expireOverdueFeatures', async () => {
    try { requireFreshCommandCentralReauth(); return { ok: true, count: await db.expireOverdueFeatures() } }
    catch (e) { return { ok: false, count: 0, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Notification Automation ----------------------------------------------
  ipcMain.handle('admin:getNotificationRules', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getNotificationRules() }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load notification automation rules') }
  })
  ipcMain.handle('admin:upsertNotificationRule', async (_, rule) => {
    try { requireFreshCommandCentralReauth(); return await db.upsertNotificationRule(rule) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:evaluateRule', async (_, ruleKey) => {
    try { requireFreshCommandCentralReauth(); return await db.evaluateRule(ruleKey) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // CC16: read-only preview needs only the view capability (no elevation,
  // no writes) — it must never dispatch.
  ipcMain.handle('admin:previewEvaluateRule', async (_, ruleKey) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.previewEvaluateRule(ruleKey) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:evaluateAllRules', async () => {
    try { requireFreshCommandCentralReauth(); return await db.evaluateAllRules() }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message, results: [] } }
  })
  ipcMain.handle('admin:getDiagnosticCounts', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getDiagnosticCounts(lodgeId || null) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // CC06: persisted Today work-item states (actor bound here, never by renderer).
  ipcMain.handle('admin:getWorkItemStates', async (_, companyId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getWorkItemStates(companyId || null) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message, states: [] } }
  })
  ipcMain.handle('admin:setWorkItemState', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.support.manage')
      return await db.setWorkItemState(payload || {}, admin.email || null)
    }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:getNotificationEvents', async (_, opts) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getNotificationEvents(opts || {}) }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load notification events') }
  })
  ipcMain.handle('admin:getNotificationEventSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getNotificationEventSummary() }
    catch (error) { throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView} */ (error))?.message) || 'Unable to load the notification event summary') }
  })
  ipcMain.handle('admin:markEventsDispatched', async (_, eventIds) => {
    try { requireFreshCommandCentralReauth(); return await db.markEventsDispatched(eventIds) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Accounting ----------------------------------------------------------
  // These existing failure wrappers inspect only `.message`; the read view does not validate thrown values.
  ipcMain.handle('admin:getMrrSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getMrrSummary() }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load commercial subscription summary', mrr: 0, arr: 0, lodge_count: 0, trials_active: 0, by_plan: {} } }
  })
  ipcMain.handle('admin:getRevenueSummary', async (_, days) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getRevenueSummary(days) }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load customer booking revenue summary', daily: [], total_revenue: 0, payment_count: 0, avg_daily: 0 } }
  })
  ipcMain.handle('admin:getLodgeFinancialSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getLodgeFinancialSummary() }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load customer booking balances', lodges: [] } }
  })
  ipcMain.handle('admin:getCollectionsQueue', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getCollectionsQueue() }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load customer booking collections', queue: [] } }
  })
  ipcMain.handle('admin:getRevenueByMethod', async (_, days) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getRevenueByMethod(days) }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load customer booking payment methods', methods: [] } }
  })
  ipcMain.handle('admin:getGroupedFinancialAggregates', async (_, days) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getGroupedFinancialAggregates(days) }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load grouped financial aggregates', recurring: [], billed: [], received: [], outstanding: [] } }
  })
  ipcMain.handle('admin:generateCommercialInvoice', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.billing.manage')
      assertCommandCentralTarget(payload?.lodge_id)
      requireFreshCommandCentralReauth()
      return await db.generateCommercialInvoice({ ...payload, actor_id: admin.id, actor_email: admin.email })
    } catch (error) {
      return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to generate commercial invoice' }
    }
  })
  ipcMain.handle('admin:recordCommercialPayment', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.billing.manage')
      requireFreshCommandCentralReauth()
      return await db.recordCommercialPayment({ ...payload, actor_id: admin.id, actor_email: admin.email })
    } catch (error) {
      return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to record commercial payment' }
    }
  })
  ipcMain.handle('admin:getCommercialInvoices', async (_, filters = {}) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.billing.manage')
      if (filters?.lodgeId) assertCommandCentralTarget(filters.lodgeId)
      return await db.listCommercialInvoices(filters)
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Unable to load commercial invoices')
    }
  })
  ipcMain.handle('admin:getCommercialBillingSummary', async () => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.billing.manage')
      return await db.getCommercialBillingSummary()
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Unable to load commercial billing summary')
    }
  })

  // -- Task Center ---------------------------------------------------------
  ipcMain.handle('admin:getAdminToday', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getAdminToday() }
    catch { return { ok: false, error: 'Failed to load', summary: {}, overdue_bookings: [], trials_ending: [], failed_devices: [], urgent_tickets: [], lead_followups: [], recent_payments: [] } }
  })

  // -- Global Search -------------------------------------------------------
  ipcMain.handle('admin:globalSearch', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'admin:globalSearch'>>} */ async (_, query, limit) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.globalSearch(query, limit) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message || 'Search unavailable', results: [] } }
  })

  // -- Bulk Actions --------------------------------------------------------
  ipcMain.handle('admin:bulkUpdateStatus', async (_, entityType, entityIds, newStatus) => {
    try { requireFreshCommandCentralReauth(); return await db.bulkUpdateStatus(entityType, entityIds, newStatus) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:bulkDelete', async (_, entityType, entityIds) => {
    try { requireFreshCommandCentralReauth(); return await db.bulkDelete(entityType, entityIds) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:bulkNotify', async (_, entityType, entityIds, message) => {
    try { requireFreshCommandCentralReauth(); return await db.bulkNotify(entityType, entityIds, message) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // -- Deep Fleet Health + App Update Control ------------------------------
  ipcMain.handle('admin:pushUpdateNotification', async (_, version, message, force) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.releases.manage'); return await db.pushUpdateNotification(version, message, force) }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // CC19: scoped device push — actor identity is bound here, never from the renderer.
  ipcMain.handle('admin:pushUpdateToDevices', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.releases.manage')
      return await db.pushUpdateToDevices(payload || {}, admin.email || null)
    }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('admin:getSyncQueueStatus', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getSyncQueueStatus() }
    catch (error) { return { ok: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (error))?.message || 'Unable to load sync queue status', devices: [], stale_count: null, total_devices: null } }
  })

  // -- Release Rollout Control --------------------------------------------
  /** Strip renderer-supplied actor/status overrides; actor always comes from authenticated session. @param {unknown} release */
  function sanitizeReleaseInput(release) {
    const safe = { .../** @type {Record<string, unknown>} */ (release && typeof release === 'object' ? release : {}) }
    delete safe.actor; delete safe.actor_id; delete safe.actor_user_id; delete safe.approved_by; delete safe.actor_kind
    // manual create is always a draft; never allow renderer to set status/rollout
    delete safe.status; delete safe.rollout_pct
    return safe
  }
  /** @param {unknown} e */
  function isReauthError(e) {
    const m = /** @type {any} */ (e)?.message || String(e)
    return /Re-authenticate|Not authenticated|master administrator|requires a master admin/i.test(m)
  }
  ipcMain.handle('admin:createRelease', async (_, release) => {
    try {
      const user = requireFreshCommandCentralReauth()
      await requireCapability('command_central.releases.manage')
      // actor derived from authenticated main-process session, never renderer-supplied
      return await db.createRelease(sanitizeReleaseInput(release), user?.id ? String(user.id) : null)
    }
    catch (e) { return { ok: false, error: /** @type {ErrorMessageReadView} */ (e).message, code: /** @type {any} */ (e)?.code ?? null, reauthRequired: isReauthError(e) } }
  })
  // Existing database and permission failures expose Error.message; these views preserve the
  // current property reads without validating the caught runtime value.
  /** @typedef {{message?: unknown}} AdminThrownErrorExpectedData */
  ipcMain.handle('admin:updateRelease', async (_, version, updates) => {
    try {
      const user = requireFreshCommandCentralReauth()
      await requireCapability('command_central.releases.manage')
      // strip any renderer-supplied actor fields
      const { actor, actor_id, actor_user_id, approved_by, ...safeUpdates } = /** @type {Record<string, unknown>} */ (updates || {})
      void actor; void actor_id; void actor_user_id; void approved_by
      return await db.updateRelease(version, safeUpdates, user?.id ? String(user.id) : null)
    }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message, code: /** @type {any} */ (e)?.code ?? null, reauthRequired: isReauthError(e) } }
  })
  ipcMain.handle('admin:applyReleaseAction', async (_, params) => {
    try {
      const user = requireFreshCommandCentralReauth()
      await requireCapability('command_central.releases.manage')
      const safe = { .../** @type {Record<string, unknown>} */ (params || {}) }
      delete safe.actor; delete safe.actor_id; delete safe.actor_user_id; delete safe.approved_by; delete safe.actor_kind
      return await db.applyReleaseAction(safe, user?.id ? String(user.id) : null)
    }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e)?.message || String(e), code: /** @type {any} */ (e)?.code ?? null, reauthRequired: isReauthError(e) } }
  })
  ipcMain.handle('admin:checkForReleases', async (_, productId, options) => {
    try {
      const user = requireFreshCommandCentralReauth()
      await requireCapability('command_central.releases.manage')
      const safeOptions = { .../** @type {Record<string, unknown>} */ (options || {}) }
      delete safeOptions.actor; delete safeOptions.actor_id; delete safeOptions.actor_user_id
      // exact tag or version lookup for older releases / manual recovery (tagOrVersion); discovery only registers + verifies drafts; it can never approve/start/force
      const tagOrVersion = typeof safeOptions.tagOrVersion === 'string' ? safeOptions.tagOrVersion.slice(0, 256) : undefined
      return await db.checkForReleases(productId || BUILD_PRODUCT_ID, { ...safeOptions, tagOrVersion }, { actorId: user?.id ? String(user.id) : 'command-central' })
    }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e)?.message || String(e), code: /** @type {any} */ (e)?.code ?? null, reauthRequired: isReauthError(e), results: [] } }
  })
  ipcMain.handle('admin:getReleaseDiscoveryState', async (_, productId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getReleaseDiscoveryState(productId || null) }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e)?.message || String(e), rows: [] } }
  })
  ipcMain.handle('admin:getReleaseAudit', async (_, productId, version, limit) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getReleaseAudit(productId || BUILD_PRODUCT_ID, version || null, typeof limit === 'number' ? limit : 100) }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e)?.message || String(e), rows: [] } }
  })
  ipcMain.handle('admin:checkUpdateAvailability', async (_, currentVersion, deviceId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.releases.manage'); return await db.checkUpdateAvailability(currentVersion, deviceId) }
    catch (error) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to check the product update gate', update_available: false } }
  })
  ipcMain.handle('admin:getReleases', async (_, productId) => {
    try { requireMasterAdmin(); return await db.getReleases(productId || BUILD_PRODUCT_ID) }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load product releases') }
  })
  ipcMain.handle('admin:getSurfaceIntelligence', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getSurfaceIntelligence() }
    catch (e) { return { ok: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message, surfaces: [], totals: {} } }
  })

  // -- Admin: Company Stats --------------------------------------------------
  ipcMain.handle('admin:getCompanyStats', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); assertCommandCentralTarget(lodgeId); return await db.getCompanyStats(lodgeId) }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load company statistics') }
  })

  // -- Admin: Billing --------------------------------------------------------
  ipcMain.handle('admin:updateLicenseBilling', async () => ({ success: false, error: legacyLicenseMutationRefusal }))
  ipcMain.handle('admin:getOverdueLicenses', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getOverdueLicenses() }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load overdue licenses') }
  })

  // -- Invoices --------------------------------------------------------------
  ipcMain.handle('admin:getNextInvoiceNumber', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getNextInvoiceNumber() }
    catch (e) { return { error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:createInvoice', async (_, data) => {
    try { requireFreshCommandCentralReauth(); return await db.createInvoice(data) }
    catch (e) { return { error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:getInvoices', async (_, filters) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getInvoices(filters) }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load invoices') }
  })
  ipcMain.handle('admin:getInvoicesByLodge', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getInvoicesByLodge(lodgeId) }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load booking invoices') }
  })
  ipcMain.handle('admin:getClientBookingInvoices', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); assertCommandCentralTarget(lodgeId); return await db.getClientBookingInvoices(lodgeId) }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData} */ (e).message) }
  })
  ipcMain.handle('admin:updateInvoice', async (_, id, data) => {
    try { requireFreshCommandCentralReauth(); return await db.updateInvoice(id, data) }
    catch (e) { return { error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:deleteInvoice', async (_, id) => {
    try { requireFreshCommandCentralReauth(); await db.deleteInvoice(id); return { success: true } }
    catch (e) { return { error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:getInvoiceSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.billing.manage'); return await db.getInvoiceSummary() }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load invoice summary') }
  })
  ipcMain.handle('admin:updateCompany', async (_, lodgeId, updates) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      assertCommandCentralTarget(lodgeId)
      const payload = updates && typeof updates === 'object' ? updates : {}
      const reason = String(payload.reason || '').trim()
      if (reason.length < 8) throw new Error('A reason of at least 8 characters is required for company settings changes')
      return await db.updateCompany(lodgeId, {
        ...payload,
        operation_id: payload.operation_id || crypto.randomUUID(),
        reason,
        actor_id: admin.id,
        actor_email: admin.email
      })
    }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:archiveCompany', async (_, lodgeId) => {
    try { requireMasterAdmin(); assertCommandCentralTarget(lodgeId); return { success: false, error: 'Use the governed company lifecycle workflow with a recorded reason.' } }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:restoreCompany', async (_, lodgeId) => {
    try { requireMasterAdmin(); assertCommandCentralTarget(lodgeId); return { success: false, error: 'Use the governed company lifecycle workflow with a recorded reason.' } }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:applyCompanyLifecycle', async (_, payload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      if (workspaceHost.isLocalBarActive()) throw new Error('Hosted company lifecycle changes are unavailable in the local Bar workspace.')
      assertCommandCentralTarget(payload?.lodge_id)
      return await db.applyCompanyLifecycle({ ...payload, actor_id: admin.id, actor_email: admin.email })
    } catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:permanentlyDeleteCompany', async (_, lodgeId) => {
    try {
      requireMasterAdmin()
      assertCommandCentralTarget(lodgeId)
      return { success: false, error: 'Permanent company deletion is disabled while the governed lifecycle workflow is being implemented.' }
    }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:repairDuplicateEventBookings', async (_, lodgeId) => {
    try { requireFreshCommandCentralReauth(); return await db.repairDuplicateEventBookings(lodgeId) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:getCompanyUsers', async (_, lodgeId) => {
    try { requireMasterAdmin(); await requireCapability('command_central.security.manage'); assertCommandCentralTarget(lodgeId); return await db.getCompanyUsers(lodgeId) }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))(/** @type {AdminThrownErrorExpectedData|null|undefined} */ (error)?.message || 'Unable to load company users') }
  })
  // CC09: credential actions require the security capability on top of the
  // fresh elevation, plus explicit lodge + user targets validated in Main
  // before any domain call; the domain re-resolves the target at execution.
  ipcMain.handle('admin:resetCompanyUserPassword', async (_, lodgeId, userId, password) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.security.manage'); return await db.resetCompanyUserPassword(assertCommandCentralTarget(lodgeId), assertCommandCentralUserTarget(userId), password) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:resetCompanyUserPin', async (_, lodgeId, userId, pin) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.security.manage'); return await db.resetCompanyUserPin(assertCommandCentralTarget(lodgeId), assertCommandCentralUserTarget(userId), pin) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:updateCompanyUserPwaAccess', async (_, lodgeId, userId, payload) => {
    try { requireFreshCommandCentralReauth(); await requireCapability('command_central.security.manage'); return await db.updateCompanyUserPwaAccess(assertCommandCentralTarget(lodgeId), assertCommandCentralUserTarget(userId), payload || {}) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:sendInvoiceEmail', async (_, payload) => {
    try { requireFreshCommandCentralReauth(); return await sendInvoiceEmail(payload) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:getMarketingLeads', async (_, filters) => {
    try {
      requireMasterAdmin(); await requireCapability('command_central.view')
      if (workspaceHost.isLocalBarActive()) throw new Error('Hosted lead history is unavailable in the local Bar workspace.')
      return await db.getMarketingLeads(filters || {})
    }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Unable to load marketing leads') }
  })
  const leadDraftStore = createCommandCentralSupportDraftStore({ userDataPath: app.getPath('userData'), safeStorage, kind: 'lead' })
  const authorizedLeadDraftScope = (id) => resolveAuthorizedLeadDraftScope({
    getActor: requireMasterAdmin, getGeneration: () => state.authSessionGeneration,
    requireCapability: () => requireCapability('command_central.view'),
    getAuthorityUrl: () => import.meta.env?.VITE_SUPABASE_URL
  }, id)
  ipcMain.handle('admin:getLeadDraft', async (_, id) => leadDraftStore.read(await authorizedLeadDraftScope(id)))
  ipcMain.handle('admin:saveLeadDraft', async (_, id, text, revision) =>
    leadDraftStore.save(await authorizedLeadDraftScope(id), text, revision))
  ipcMain.handle('admin:updateMarketingLeadStatus', async (_, id, status) => {
    try { requireFreshCommandCentralReauth(); return await db.updateMarketingLeadStatus(id, status) }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:updateLeadCrm', async (_, id, fields) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.view')
      requireFreshCommandCentralReauth()
      if (workspaceHost.isLocalBarActive()) throw new Error('Hosted lead changes are unavailable in the local Bar workspace.')
      return await db.updateLeadCrm(id, fields || {})
    }
    catch (e) { return { success: false, error: /** @type {AdminThrownErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('admin:getSalesPipelineSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getSalesPipelineSummary() }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Unable to load sales pipeline') }
  })

  // -- Generic Admin Excel Export --------------------------------------------
  /** Column and row view emitted by renderer/src/utils/adminExport.js; payload remains unvalidated at IPC. Cell values stay unknown. */
  /** @typedef {{key: string, header: string, width?: number | undefined}} AdminExportColumnExpectedData */
  /** @typedef {{title?: string | undefined, rows?: Array<Record<string, unknown>> | undefined, sheetName?: string | undefined, columns?: AdminExportColumnExpectedData[] | undefined}} AdminExportPayloadExpectedData */
  ipcMain.handle('admin:exportExcel', async (event, /** @type {unknown} */ payload = {}) => {
    const { title = 'Export', rows = [], sheetName, columns } = /** @type {AdminExportPayloadExpectedData} */ (payload)
    const win = BrowserWindow.fromWebContents(event.sender)
    const { filePath, canceled } = await showSaveDialogForWindow(win, {
      title: `Export ${title} to Excel`,
      defaultPath: `${APP_EXPORT_PREFIX}-${title.toLowerCase().replace(/\s+/g, '-')}-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (canceled || !filePath) return { success: false }
    try {
      const wb = XLSX.utils.book_new()
      // Generated fallback columns intentionally contain only key and header; width is optional.
      /** @type {AdminExportColumnExpectedData[]} */
      const cols = columns || (rows.length ? Object.keys(rows[0]).map(k => ({ key: k, header: k })) : [])
      const headers = cols.map(c => c.header)
      // CC23 defence in depth: formula-leading text cells are written as
      // text (apostrophe prefix), never as spreadsheet formulas. The
      // renderer escapes too; main is the enforcement point for all callers.
      const escapeCell = (/** @type {unknown} */ value) =>
        typeof value === 'string' && /^\s*[=+\-@\t\r|]/.test(value) ? `'${value}` : value
      const data = rows.map(row => cols.map(c => escapeCell(row[c.key] ?? '')))
      const ws = XLSX.utils.aoa_to_sheet([headers, ...data])
      if (cols.length) ws['!cols'] = cols.map(c => ({ wch: c.width || Math.max(12, (c.header || '').length + 4) }))
      XLSX.utils.book_append_sheet(wb, ws, sheetName || title.slice(0, 31))
      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
      fs.writeFileSync(filePath, buffer)
      return { success: true, filePath }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Generic Admin PDF Export (print-to-PDF) ------------------------------
  ipcMain.handle('admin:exportPdf', async (event, /** @type {unknown} */ payload = {}) => {
    const { title = 'Export', rows = [], columns } = /** @type {AdminExportPayloadExpectedData} */ (payload)
    const cols = columns || (rows.length ? Object.keys(rows[0]).map(k => ({ key: k, header: k })) : [])
    const win = BrowserWindow.fromWebContents(event.sender)
    const { filePath, canceled } = await showSaveDialogForWindow(win, {
      title: `Export ${title} to PDF`,
      defaultPath: `${APP_EXPORT_PREFIX}-${title.toLowerCase().replace(/\s+/g, '-')}-${new Date().toISOString().slice(0, 10)}.pdf`,
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return { success: false }
    const printWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
    const headers = cols.map(c => `<th style="padding:8px 12px;border-bottom:2px solid #333;text-align:left;font-size:11px;color:#666;">${escapeHtml(c.header)}</th>`).join('')
    const bodyRows = rows.map(row =>
      `<tr>${cols.map(c => `<td style="padding:6px 12px;border-bottom:1px solid #eee;font-size:12px;">${escapeHtml(String(row[c.key] ?? ''))}</td>`).join('')}</tr>`
    ).join('')
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      body{font-family:-apple-system,sans-serif;padding:40px;color:#111;}
      h1{font-size:18px;margin-bottom:4px;} p.sub{font-size:12px;color:#888;margin-top:0;}
      table{width:100%;border-collapse:collapse;margin-top:16px;}
    </style></head><body>
      <h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(APP_BRAND_NAME)} - Generated ${escapeHtml(new Date().toLocaleString())}</p>
      <table><thead><tr>${headers}</tr></thead><tbody>${bodyRows}</tbody></table>
    </body></html>`
    await printWin.loadURL(`data:text/html,${encodeURIComponent(html)}`)
    const pdfData = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4' })
    fs.writeFileSync(filePath, pdfData)
    printWin.destroy()
    return { success: true, filePath }
  })
  /**
   * The preload forwards this options argument unchanged to the database facade.
   * Retain the legacy getCommercialBillingHistory producer's {productId}
   * property as a compatibility arm; the database facade currently ignores it.
   * This expected input view does not validate arbitrary IPC values.
   * @param {unknown} lodgeId
   * @param {(NonNullable<Parameters<typeof db.getClientCommercialInvoices>[1]> & {productId?: unknown})} [options]
   */
  async function loadClientCommercialInvoices(lodgeId, options = {}) {
    try {
      const user = getCurrentUserOrRestore()
      if (!user || user.isMasterAdmin === true) throw new Error('Subscription billing history requires a signed-in company user.')

      const activeProfile = db.getActiveProfile?.()
      const activeLodgeId = String(activeProfile?.lodge_id || '').trim()
      const requestedLodgeId = String(lodgeId || '').trim()
      if (!activeLodgeId || (requestedLodgeId && requestedLodgeId.toLowerCase() !== activeLodgeId.toLowerCase())) {
        throw new Error('Subscription billing history is limited to the active company.')
      }

      // Keep this defence-in-depth check aligned with the server-side
      // capability-equivalent role allowlist.  The RPC remains the authority
      // because the renderer and IPC process are not a security boundary.
      const role = String(normalizeAppRole(user.role) || '').toLowerCase()
      if (!['finance', 'manager', 'admin', 'super_admin'].includes(role)) {
        throw new Error('Your role is not allowed to view subscription billing history.')
      }
      return await db.getClientCommercialInvoices(activeLodgeId, options)
    } catch (error) {
      return {
        success: false,
        available: false,
        _available: false,
        source: 'unavailable',
        error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Subscription billing history is unavailable.',
        rows: [],
        total: 0
      }
    }
  }

  // `getInvoices` is retained as a compatibility name for released renderers,
  // but now resolves the client commercial ledger instead of guest booking
  // invoices. New renderers should use the explicit commercial name.
  ipcMain.handle('trial:getInvoices', async (_, lodgeId, options) => loadClientCommercialInvoices(lodgeId, options))
  ipcMain.handle('trial:getCommercialInvoices', async (_, lodgeId, options) => loadClientCommercialInvoices(lodgeId, options))
  ipcMain.handle('invoices:getBookingInvoices', async () => {
    const authRequestContext = db.getAuthRequestContext?.()
    try {
      await requireCapability('invoices.view')
      return await db.getBookingInvoices()
    } catch (error) {
      await db.reportAuthRequestFailure?.(error, 'invoices:getBookingInvoices', authRequestContext)
      throw error
    }
  })
  ipcMain.handle('invoices:sendBookingInvoiceEmail', async (_, invoice) => {
    try {
      await requireCapability('invoices.send')
      if (invoice?.booking_id) {
        await assertResourceBelongsToCurrentLodge('Booking', invoice.booking_id, db.getBookingById)
      }
      return await sendBookingInvoiceEmailWithAudit(invoice)
    } catch (e) {
      await recordFailedInvoiceDelivery(invoice, /** @type {ErrorMessageReadView} */ (e).message || 'Could not send invoice email')
      return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message }
    }
  })
  ipcMain.handle('invoices:recordDelivery', async (_, payload = {}) => {
    try {
      await requireCapability('invoices.send')
      if (payload?.booking_id) {
        await assertResourceBelongsToCurrentLodge('Booking', payload.booking_id, db.getBookingById)
      }
      return await db.recordInvoiceDelivery(payload || {})
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('reports:invoiceDeliveryHistory', async (_, payload = {}) => {
    try {
      await requireCapability('invoices.view')
      return await db.getInvoiceDeliveryHistory(payload || {})
    } catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load invoice delivery history') }
  })
  ipcMain.handle('reports:financialAudit', async (_, payload = {}) => {
    try {
      await requireCapability('reports.view')
      return await db.getFinancialAuditLog(payload || {})
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load financial audit log') }
  })
  ipcMain.handle('reports:financialReconciliation', async () => {
    try {
      await requireCapability('reports.view')
      return await db.getFinancialReconciliation()
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load reconciliation summary') }
  })
  ipcMain.handle('reports:financialValidation', async () => {
    try {
      await requireCapability('reports.view')
      return await db.getFinancialValidationSummary()
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load financial validation summary') }
  })
  ipcMain.handle('reports:financialValidationRuns', async (_, limit = 30) => {
    try {
      await requireCapability('reports.view')
      return await db.getFinancialValidationRuns(limit)
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load financial validation history') }
  })
  ipcMain.handle('reports:financialValidationAlerts', async (_, limit = 30) => {
    try {
      await requireCapability('reports.view')
      return db.getFinancialValidationAlerts(limit)
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load financial validation alerts') }
  })
  ipcMain.handle('reports:criticalErrors', async (_, limit = 100) => {
    try {
      await requireCapability('system.health')
      return db.getCriticalErrorLog(limit)
    } catch (e) {
      if (/not authenticated/i.test(/* Expected string view for this existing RegExp.test input; regex coercion is unchanged and this does not validate the caught value. */ (/** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || ''))) return []
      throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to load critical error history')
    }
  })
  ipcMain.handle('reports:clearCriticalErrors', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'reports:clearCriticalErrors'>>} */ async () => {
    try {
      await requireCapability('system.health')
      return db.clearCriticalErrorLog()
    } catch (e) { throw new Error(/* Expected-data view for the existing Error(message) argument; Error keeps its existing runtime coercion, and this does not validate the caught value. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message) || 'Failed to clear critical error history') }
  })
  ipcMain.handle('reports:saveSupportBundle', async (event, limit = 20) => {
    try {
      await requireCapability('system.health')
      const win = BrowserWindow.fromWebContents(event.sender)
      const today = new Date().toISOString().slice(0, 10)
      const result = await showSaveDialogForWindow(win, {
        title: 'Export Support Bundle',
        defaultPath: `${APP_EXPORT_PREFIX}-support-bundle-${today}.json`,
        filters: [{ name: 'JSON Files', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { success: false }

      const payload = {
        ...(await db.getSupportBundle(limit)),
        renderer_errors: getRendererErrorLog(limit)
      }
      fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf8')
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to export support bundle' }
    }
  })
  ipcMain.handle('reports:getSupportBundle', async (_, limit = 20) => {
    try {
      await requireCapability('system.health')
      const payload = {
        ...(await db.getSupportBundle(limit)),
        renderer_errors: getRendererErrorLog(limit)
      }
      return { success: true, bundle: payload }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to get support bundle' }
    }
  })
  ipcMain.handle('reports:exportOfflineSafetyManifest', async (event) => {
    try {
      await requireCapability('bookings.view')
      const win = BrowserWindow.fromWebContents(event.sender)
      const today = new Date().toISOString().slice(0, 10)
      const result = await showSaveDialogForWindow(win, {
        title: 'Export Offline Safety Manifest',
        defaultPath: `offline-safety-manifest-${today}.xlsx`,
        filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      const manifest = await db.getOfflineSafetyData()
      const wb = XLSX.utils.book_new()
      ;[
        ['Arrivals', manifest?.arrivals || []],
        ['Departures', manifest?.departures || []],
        ['In House', manifest?.inHouse || []],
        ['Upcoming', manifest?.upcoming || []]
      ].forEach(([name, rows]) => {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name)
      })
      XLSX.writeFile(wb, result.filePath)
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to export offline safety manifest' }
    }
  })
  ipcMain.handle('reports:retryFinancialValidationRun', async (_, runId) => {
    try {
      await requireCapability('system.health')
      return await db.retryFinancialValidationRun(runId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Could not recover this validation run' } }
  })
  ipcMain.handle('reports:runFinancialValidation', async () => {
    try {
      await requireCapability('system.health')
      return await db.runFinancialValidation({ triggerSource: 'manual' })
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Email Notifications ---------------------------------------------------
  // CC17: central (Command Central) and lodge configurations are separate
  // stores with separate authorization boundaries. scope='central' reads/
  // writes email-config-central.json and requires a master-admin session
  // on top of the capability+role gates; the default lodge scope keeps
  // the legacy email-config.json behavior for lodge Settings and all
  // lodge operational senders. Central reads fall back to the legacy
  // shared file only until the first central save (see emailNotifications).
  // The renderer never receives a credential: reads return '' or the
  // unchanged sentinel only.
  ipcMain.handle('email:getConfig', async (_, scope) => {
    const configScope = normalizeEmailConfigScope(scope)
    if (configScope === 'central') requireMasterAdmin()
    await requireCapability('settings.manage_general')
    const config = getEmailConfig(configScope)
    if (!config) return null
    // Mask password before sending to renderer
    return { ...config, pass: config.pass ? '********' : '' }
  })
  /**
   * Resolve the explicit secret state for save/test. 'unchanged' (or the
   * legacy sentinel alone, for older lodge settings callers) keeps the
   * stored secret; 'clear' removes it; 'replace' requires a new password.
   * @param {Record<string, unknown>} config @returns {string|null} refusal message, or null when resolved
   */
  function resolveEmailSecretForWrite(config, scope = 'lodge') {
    const state = config.secretState
    if (state === 'clear') { config.pass = ''; return null }
    if (state === 'unchanged' || config.pass === '********') {
      const existing = getEmailConfig(scope)
      config.pass = existing?.pass || ''
      return null
    }
    if (state === 'replace' && !String(config.pass || '')) {
      return 'Enter the new password to replace the saved one, or keep the saved password unchanged.'
    }
    return null
  }
  ipcMain.handle('email:saveConfig', async (_, config, scope) => {
    const configScope = normalizeEmailConfigScope(scope)
    if (configScope === 'central') requireMasterAdmin()
    requireRole('admin', 'super_admin')
    await requireCapability('settings.manage_general')
    const refusal = resolveEmailSecretForWrite(config, configScope)
    if (refusal) return { success: false, error: refusal }
    return saveEmailConfig(config, configScope)
  })
  ipcMain.handle('email:test', async (_, config, scope) => {
    const configScope = normalizeEmailConfigScope(scope)
    if (configScope === 'central') requireMasterAdmin()
    requireRole('admin', 'super_admin')
    await requireCapability('settings.manage_general')
    const refusal = resolveEmailSecretForWrite(config, configScope)
    if (refusal) return { success: false, error: refusal }
    return testEmailConfig(config)
  })
  ipcMain.handle('email:sendLicense', async (_, payload) => {
    try { requireMasterAdmin(); await requireCapability('command_central.licensing.manage'); return await sendLicenseEmail(payload) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Users -----------------------------------------------------------------
  ipcMain.handle('users:getAll', async () => {
    try { await requireCapability('staff.view'); return await db.getAllUsers() }
    catch { return [] }
  })
  ipcMain.handle('users:create', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {ManagerStaffScopePayloadView | null | undefined} data
   */ async (_, data) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      const actor = db.getCurrentUser?.()
      assertManagerStaffScope(actor, null, data)
      if (normalizeAppRole(actor?.role) !== 'manager' && data?.role && normalizeAppRole(data.role) !== 'receptionist') {
        await requireCapability('staff.permissions')
      }
      // The Staff renderer sends the create-user payload. Keep malformed direct
      // IPC behavior at createUser's existing property reads; this view adds no validation.
      return { success: true, id: await db.createUser(/** @type {Parameters<typeof db.createUser>[0]} */ (data)) }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('users:update', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   * @param {ManagerStaffScopePayloadView | null | undefined} data
   */ async (_, id, data) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      const actor = db.getCurrentUser?.()
      const targetUser = /** @type {ManagerStaffScopeUserView | null | undefined} */ (await assertResourceBelongsToCurrentLodge('User', id, db.getUserById))
      assertManagerStaffScope(actor, targetUser, data)
      if (normalizeAppRole(actor?.role) !== 'manager' && data?.role) {
        await requireCapability('staff.permissions')
      }
      // The Staff renderer sends the update-user payload. This expected-data
      // assertion preserves the original IPC value and adds no runtime guard.
      await db.updateUser(id, /** @type {Parameters<typeof db.updateUser>[1]} */ (data)); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('users:resetPassword', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   * @param {string} password
   */ async (_, id, password) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      const targetUser = /** @type {ManagerStaffScopeUserView | null | undefined} */ (await assertResourceBelongsToCurrentLodge('User', id, db.getUserById))
      assertManagerStaffScope(db.getCurrentUser?.(), targetUser)
      await db.resetUserPassword(id, password); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('users:delete', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   */ async (_, id) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      const targetUser = /** @type {ManagerStaffScopeUserView | null | undefined} */ (await assertResourceBelongsToCurrentLodge('User', id, db.getUserById))
      assertManagerStaffScope(db.getCurrentUser?.(), targetUser)
      await db.deleteUser(id); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('users:getAccessAudit', async () => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      return { success: true, entries: await db.getStaffAccessAudit(100) }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message, entries: [] } }
  })
  ipcMain.handle('users:changeOwnPin', async (_, data) => {
    // Self-service Staff PIN: any signed-in operator with Till access can
    // change their own PIN. Target is forced to the current user inside the
    // domain + server RPC, so this never needs staff.manage and never lets
    // one operator change another operator's PIN. Admin override stays on
    // users:update (staff.manage).
    try { await requireCapability('pos.view'); return await db.changeOwnStaffPin(data || {}) }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Staff Scheduling & Attendance --------------------------------------------
  // Existing catch handlers read the thrown value's raw `.message` property.
  // This expected view keeps that property unvalidated and preserves the read.
  /** @typedef {{message?: unknown}} MainStaffCatchMessageExpectedData */
  ipcMain.handle('staffScheduling:getSchedule', async (_, date) => {
    try { return await db.getStaffSchedule(date) }
    catch (e) { return [] }
  })
  ipcMain.handle('staffScheduling:getScheduleRange', async (_, startDate, endDate) => {
    try { return await db.getStaffScheduleRange(startDate, endDate) }
    catch (e) { return [] }
  })
  ipcMain.handle('staffScheduling:upsertSchedule', async (_, staffId, scheduleDate, shiftLabel, startTime, endTime, roleAtShift, notes) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      return await db.upsertStaffSchedule(staffId, scheduleDate, shiftLabel, startTime, endTime, roleAtShift, notes)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffScheduling:deleteEntry', async (_, id) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      return await db.deleteStaffScheduleEntry(id)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffScheduling:getAttendanceToday', async () => {
    try { return await db.getStaffAttendanceToday() }
    catch (e) { return [] }
  })
  ipcMain.handle('staffScheduling:getAttendanceRange', async (_, startDate, endDate, staffId) => {
    try { return await db.getStaffAttendanceRange(startDate, endDate, staffId) }
    catch (e) { return [] }
  })
  ipcMain.handle('staffScheduling:getAttendanceDashboard', async () => {
    try { return await db.getStaffAttendanceDashboard() }
    catch (e) { return null }
  })
  ipcMain.handle('staffScheduling:clockIn', async (_, staffId, shiftLabel, notes) => {
    try {
      await requireCapability('staff.manage')
      return await db.clockInStaffHotel(staffId, shiftLabel, notes)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffScheduling:clockOut', async (_, attendanceId, notes) => {
    try {
      await requireCapability('staff.manage')
      return await db.clockOutStaffHotel(attendanceId, notes)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffScheduling:getLeaveRequests', async (_, status, staffId) => {
    try { return await db.getStaffLeaveRequests(status, staffId) }
    catch (e) { return [] }
  })
  ipcMain.handle('staffScheduling:requestLeave', async (_, staffId, leaveType, startDate, endDate, reason) => {
    try {
      await requireCapability('staff.manage')
      return await db.requestStaffLeave(staffId, leaveType, startDate, endDate, reason)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffScheduling:approveLeave', async (_, id, status, rejectionReason) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('staff.manage')
      return await db.approveStaffLeave(id, status, rejectionReason)
    } catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })

  // -- Staff Operations (Phase 4 depth) ------------------------------------
  ipcMain.handle('staffOperations:getStaffDepartments', async () => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getStaffDepartments() }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createStaffDepartment', async (_, name, description, color) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createStaffDepartment(name, description, color) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:updateStaffDepartment', async (_, id, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.updateStaffDepartment(id, payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:deleteStaffDepartment', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.deleteStaffDepartment(id) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getShiftTemplates', async (_, departmentId) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getShiftTemplates(departmentId) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createShiftTemplate', async (_, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createShiftTemplate(payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:updateShiftTemplate', async (_, id, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.updateShiftTemplate(id, payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:deleteShiftTemplate', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.deleteShiftTemplate(id) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getTaskCategories', async () => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getTaskCategories() }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createTaskCategory', async (_, name, color) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createTaskCategory(name, color) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getTaskAssignments', async (_, staffId, status, date) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getTaskAssignments(staffId, status, date) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createTaskAssignment', async (_, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createTaskAssignment(payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:updateTaskAssignment', async (_, id, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.updateTaskAssignment(id, payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:completeTaskAssignment', async (_, id, notes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.completeTaskAssignment(id, notes) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getTrainingChecklists', async (_, departmentId) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getTrainingChecklists(departmentId) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createTrainingChecklist', async (_, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createTrainingChecklist(payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:recordTrainingCompletion', async (_, staffId, checklistId, notes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.recordTrainingCompletion(staffId, checklistId, notes) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getTrainingRecords', async (_, staffId) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getTrainingRecords(staffId) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:createShiftHandover', async (_, payload) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.createShiftHandover(payload) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getShiftHandovers', async (_, date) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getShiftHandovers(date) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getStaffProductivityDashboard', async (_, startDate, endDate) => {
    try {
      // Read-only dashboard. The lodging app embeds it in Staff for Starter
      // teams (staff.view); Hotel/POS keep the Workforce capability path.
      // The Supabase RPC still enforces the product-aware feature gate.
      try { await requireCapability('workforce_scheduling.view') }
      catch { await requireCapability('staff.view') }
      return await db.getStaffProductivityDashboard(startDate, endDate)
    }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:publishWeeklySchedule', async (_, weekStart) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('workforce_scheduling.manage'); return await db.publishWeeklySchedule(weekStart) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })
  ipcMain.handle('staffOperations:getScheduleConflicts', async (_, weekStart) => {
    try { await requireCapability('workforce_scheduling.view'); return await db.getScheduleConflicts(weekStart) }
    catch (e) { return { success: false, error: /** @type {MainStaffCatchMessageExpectedData} */ (e).message } }
  })

  // -- Rooms -----------------------------------------------------------------
  ipcMain.handle('rooms:getAll', async () => {
    try {
      await requireCapability('rooms.view')
      return await db.getAllRooms()
    } catch (error) {
      console.warn('[Rooms] rooms:getAll using cache fallback:', (/** @type {ErrorMessageReadView | null | undefined} */ (error))?.message || error)
      try {
        return await db.getAllRooms()
      } catch {
        return []
      }
    }
  })
  ipcMain.handle('rooms:getCached', async () => {
    try {
      await requireCapability('rooms.view')
      return readCache('rooms')
    } catch {
      return []
    }
  })
  ipcMain.handle('rooms:create', async (_, data) => {
    try {
      await requireCapability('rooms.manage')
      return { success: true, id: await db.createRoom(data) }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('rooms:update', async (_, id, data) => {
    try {
      await requireCapability('rooms.manage')
      await assertResourceBelongsToCurrentLodge('Room', id, db.getRoomById)
      await db.updateRoom(id, data); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('rooms:delete', async (_, id) => {
    try {
      await requireCapability('rooms.manage')
      await assertResourceBelongsToCurrentLodge('Room', id, db.getRoomById)
      await db.deleteRoom(id); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('rooms:updateHousekeeping', async (_, id, status, notes) => {
    try { await requireCapability('housekeeping.manage'); await assertResourceBelongsToCurrentLodge('Room', id, db.getRoomById); await db.updateRoomHousekeeping(id, status, notes); return { success: true } }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Customers -------------------------------------------------------------
  /** Customer query/cache fields consumed by the existing lodge-scope lookup; values stay unvalidated. */
  /** @typedef {Record<string, unknown> & {lodge_id?: unknown}} CustomerScopeLookupExpectedData */
  /** Expected cache row fields used by the date-range IPC join; cache JSON remains unvalidated. */
  /** @typedef {Record<string, unknown> & {id: unknown, status?: string|null, check_in?: string|null, check_out?: string|null, customer_id?: unknown, room_id?: unknown, customer_name?: string|null, customer_phone?: string|null, customer_email?: string|null, room_number?: string|null, room_type?: string|null, rate_per_night?: number|string|null}} CachedBookingDateRangeExpectedData */
  /** @typedef {Record<string, unknown> & {id: unknown, name?: string|null, phone?: string|null, email?: string|null}} CachedCustomerDateRangeExpectedData */
  /** @typedef {Record<string, unknown> & {id: unknown, room_number?: string|null, room_type?: string|null, rate_per_night?: number|string|null}} CachedRoomDateRangeExpectedData */
  /** Booking creation may throw this view after the domain has committed the booking but failed deposit collection. */
  /** @typedef {ErrorMessageReadView & {booking_id?: string}} BookingCreationThrownExpectedData */
  ipcMain.handle('customers:getAll', async () => {
    const authRequestContext = db.getAuthRequestContext?.()
    try { await requireCapability('guests.view'); return await db.getAllCustomers() }
    catch (error) { await db.reportAuthRequestFailure?.(error, 'customers:getAll', authRequestContext); throw error }
  })
  ipcMain.handle('customers:create', async (_, data) => {
    try {
      await requireCapability('guests.manage')
      return { success: true, id: await db.createCustomer(data) }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('customers:update', async (_, id, data) => {
    try {
      await requireCapability('guests.manage')
      await assertResourceBelongsToCurrentLodge('Customer', id, /** @type {(id: unknown) => Promise<(Record<string, unknown> & {lodge_id?: unknown}) | null | undefined>} */ (db.getCustomerById))
      await db.updateCustomer(id, data); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('customers:updateBlacklist', async (_, id, is_blacklisted, reason) => {
    try {
      await requireCapability('guests.blacklist')
      await assertResourceBelongsToCurrentLodge('Customer', id, /** @type {(id: unknown) => Promise<(Record<string, unknown> & {lodge_id?: unknown}) | null | undefined>} */ (db.getCustomerById))
      await db.updateCustomerBlacklist(id, is_blacklisted, reason); return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('customers:getBookings', async (_, id) => {
    try { await requireCapability('guests.view'); await assertResourceBelongsToCurrentLodge('Customer', id, /** @type {(id: unknown) => Promise<(Record<string, unknown> & {lodge_id?: unknown}) | null | undefined>} */ (db.getCustomerById)); return await db.getCustomerBookings(id) }
    catch { return [] }
  })

  // -- Bookings --------------------------------------------------------------
  ipcMain.handle('bookings:getAll', async () => {
    const authRequestContext = db.getAuthRequestContext?.()
    try { await requireCapability('bookings.view'); return await db.getAllBookings() }
    catch (error) { await db.reportAuthRequestFailure?.(error, 'bookings:getAll', authRequestContext); throw error }
  })
  ipcMain.handle('bookings:getCollectionsSummary', async () => {
    const authRequestContext = db.getAuthRequestContext?.()
    try { await requireCapability('bookings.view'); return await db.getCollectionsSummary() }
    catch (error) {
      await db.reportAuthRequestFailure?.(error, 'bookings:getCollectionsSummary', authRequestContext)
      return { count: null, amount: null, unavailable: true, reason: 'read_failed' }
    }
  })
  ipcMain.handle('bookings:getCachedByDateRange', async (_, start, end) => {
    try {
      await requireCapability('bookings.view')
      // These are expected row views for the existing filter/join; no cache validation is added.
      const bookings = /** @type {CachedBookingDateRangeExpectedData[]} */ (readCache('bookings'))
      const customers = /** @type {CachedCustomerDateRangeExpectedData[]} */ (readCache('customers'))
      const rooms = /** @type {CachedRoomDateRangeExpectedData[]} */ (readCache('rooms'))
      return bookings
        .filter((booking) => (
          booking?.status !== 'cancelled' &&
          booking?.check_in <= end &&
          booking?.check_out > start
        ))
        .map((booking) => {
          const customer = customers.find((entry) => entry.id === booking.customer_id)
          const room = rooms.find((entry) => entry.id === booking.room_id)
          return {
            ...booking,
            customer_name: booking.customer_name || customer?.name,
            customer_phone: booking.customer_phone || customer?.phone,
            customer_email: booking.customer_email || customer?.email,
            room_number: booking.room_number || room?.room_number,
            room_type: booking.room_type || room?.room_type,
            rate_per_night: booking.rate_per_night || room?.rate_per_night
          }
        })
        .sort((a, b) => String(a.room_number || '').localeCompare(String(b.room_number || '')))
    } catch {
      return []
    }
  })
  ipcMain.handle('bookings:getPendingOnline', /** @returns {Promise<import('../shared/desktopIpcContracts.js').PendingOnlineBookingReadView[]>} */ async () => {
    try {
      await requireCapability('bookings.view')
      return await db.getPendingOnlineBookings()
    }
    catch { return [] }
  })
  ipcMain.handle('bookings:getByDateRange', async (_, start, end) =>
    requireCapability('bookings.view').then(() => db.getBookingsByDateRange(start, end)).catch(() => [])
  )
  ipcMain.handle('bookings:create', async (_, data) => {
    try {
      await requireCapability('bookings.manage')
      const id = await db.createBooking(data)
      notifyLodge(data.lodge_id, 'ðŸ“‹ New booking created', `Guest arriving ${data.check_in || ''}`, {
        tag: `booking-created:${id}`,
        dedupeKey: `booking-created:${id}`,
        version: id,
        url: '/#/bookings'
      })
      return { success: true, id }
    } catch (e) {
      if ((/** @type {BookingCreationThrownExpectedData} */ (e)).code === 'DEPOSIT_FAILED') {
        notifyLodge(data.lodge_id, 'ðŸ“‹ New booking created', `Guest arriving ${data.check_in || ''}`, {
          tag: `booking-created:${/** @type {BookingCreationThrownExpectedData} */ (e).booking_id}`,
          dedupeKey: `booking-created:${/** @type {BookingCreationThrownExpectedData} */ (e).booking_id}`,
          version: /** @type {BookingCreationThrownExpectedData} */ (e).booking_id,
          url: '/#/bookings'
        })
        return { success: true, id: /** @type {BookingCreationThrownExpectedData} */ (e).booking_id, depositWarning: (/** @type {BookingCreationThrownExpectedData} */ (e)).message }
      }
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:createMultiRoom', async (_, data) => {
    try {
      await requireCapability('bookings.manage')
      const result = await db.createMultiRoomBooking(data)
      notifyLodge(data.lodge_id, 'ðŸ“‹ Multi-room booking created', `${result.bookings?.length || result.booking_ids?.length || 0} rooms arriving ${data.check_in || ''}`, {
        tag: `booking-group-created:${result.group_id}`,
        dedupeKey: `booking-group-created:${result.group_id}`,
        version: result.group_id,
        url: '/#/bookings'
      })
      return { success: true, .../** @type {Record<string, unknown>} */ (result) }
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:update', async (_, id, data) => {
    try {
      await requireCapability('bookings.manage')
      await assertResourceBelongsToCurrentLodge('Booking', id, db.getBookingById)
      await db.updateBooking(id, data)
      return { success: true }
    }
    catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('bookings:updateStatus', async (_, id, status) => {
    try {
      await requireCapability('bookings.manage')
      await assertResourceBelongsToCurrentLodge('Booking', id, db.getBookingById)
      await db.updateBookingStatus(id, status)
      maybeSendBookingLifecycleEmails(id, status).catch(() => {})
      return { success: true }
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  /**
   * Main result variants from database.js: offline queue success is exactly
   * { success: true, offline: true, queued: true }; online success starts
   * { success: true, offline: false } then spreads authoritative RPC data,
   * which can override either field. RPC fields remain unvalidated JSON.
   * Thrown capability/scope/database errors
   * become { success: false, error: unknown } because thrown values are not
   * normalized here.
   */
  ipcMain.handle('bookings:updatePayment', /** @returns {Promise<BookingPaymentIpcResult>} */ async (_, id, amount, method, intentKey) => {
    try {
      await requireCapability('payments.record')
      await assertResourceBelongsToCurrentLodge('Booking', id, db.getBookingById)
      return await db.updateBookingPayment(id, amount, method, 'payment', null, intentKey)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:updateGroupPayment', async (_, groupId, amount, method, intentKey) => {
    try {
      await requireCapability('payments.record')
      return await db.updateGroupInvoicePayment(groupId, amount, method, intentKey)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:getPayments', async (_, bookingId) => {
    try {
      await requireCapability('invoices.view')
      await assertResourceBelongsToCurrentLodge('Booking', bookingId, db.getBookingById)
      return await db.getBookingPayments(bookingId)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:getEventInvoicePayments', async (_, eventId) => {
    try {
      await requireCapability('invoices.view')
      await assertResourceBelongsToCurrentLodge('Event booking', eventId, db.getEventBookingById)
      return await db.getEventInvoicePayments(eventId)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  /**
   * Offline success is a pending-approval request carrying request_id,
   * request, booking_id and refund/retention values; it is not a completed
   * refund. Online success carries the approved refund and optional credit
   * fields. Any thrown capability/scope/database error becomes
   * { success: false, error: unknown } because thrown values are not
   * normalized here.
   */
  ipcMain.handle('bookings:refund', /** @returns {Promise<BookingRefundIpcResult>} */ async (_, bookingId, payload) => {
    try {
      await requireCapability('payments.refund')
      await assertResourceBelongsToCurrentLodge('Booking', bookingId, db.getBookingById)
      return await db.refundBooking(bookingId, payload)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:refundGroup', /** @returns {Promise<BookingRefundGroupIpcResult>} */ async (_, groupId, payload) => {
    try {
      await requireCapability('payments.refund')
      return await db.refundGroupInvoice(groupId, payload)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:createEvent', async (_, data) => {
    try {
      await requireCapability('bookings.manage')
      return { success: true, ...(await db.createEventBooking(data)) }
    } catch (e) {
      if ((/** @type {CaughtErrorExpectedData} */ (e)).code === 'DEPOSIT_FAILED') {
        // Room bookings were created - only deposit recording failed.
        // Return success so the operator knows the event exists; depositWarning signals action needed.
        const eventDedupeId = (/** @type {CaughtErrorExpectedData} */ (e)).booking_id || `${data.event_name || 'event'}:${data.check_in || ''}:${data.check_out || ''}`
        notifyLodge(data.lodge_id, 'ðŸ“‹ Event booking created', `${data.event_name || ''} - deposit not recorded`, {
          tag: `event-booking-deposit-warning:${eventDedupeId}`,
          dedupeKey: `event-booking-deposit-warning:${eventDedupeId}`,
          version: eventDedupeId,
          url: '/#/bookings'
        })
        return { success: true, depositWarning: (/** @type {CaughtErrorExpectedData} */ (e)).message }
      }
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('bookings:reschedule', async (_, bookingId, data) => {
    try {
      await requireCapability('bookings.manage')
      await assertResourceBelongsToCurrentLodge('Booking', bookingId, db.getBookingById)
      return await db.rescheduleBooking(bookingId, {
        newRoomId: data.new_room_id || data.newRoomId,
        newCheckIn: data.new_check_in || data.newCheckIn,
        newCheckOut: data.new_check_out || data.newCheckOut,
        reason: data.reason,
        overpaymentAction: data.overpayment_action || data.overpaymentAction || 'reject',
        allowTotalOverride: data.allow_total_override || data.allowTotalOverride || false,
        overrideTotal: data.override_total || data.overrideTotal || null
      })
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })

  // -- Customer Credit ------------------------------------------------------
  ipcMain.handle('customerCredit:getBalance', async (_, customerId) => {
    try {
      await requireCapability('invoices.view')
      await requireCapability('prepayments.view')
      return await db.getCustomerCreditBalance(customerId)
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:getHistory', async (_, customerId, limit, offset) => {
    try {
      await requireCapability('invoices.view')
      await requireCapability('prepayments.view')
      return await db.getCustomerCreditHistory(customerId, limit, offset)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:getSummary', async (_, search, limit, offset) => {
    try {
      await requireCapability('invoices.view')
      await requireCapability('prepayments.view')
      return await db.getCustomerCreditSummary(search, limit, offset)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:record', async (_, data) => {
    try {
      await requireCapability('payments.record')
      await requireCapability('prepayments.receive')
      requireStablePrepaymentOperation(data, 'receipt')
      return await db.recordCustomerCredit(data)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:applyToBooking', async (_, data) => {
    try {
      await requireCapability('payments.record')
      await requireCapability('prepayments.allocate')
      requireStablePrepaymentOperation(data, 'allocation')
      if (data.bookingId) await assertResourceBelongsToCurrentLodge('Booking', data.bookingId, db.getBookingById)
      return await db.applyCustomerCreditToBooking(data)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:refund', async (_, data) => {
    try {
      await requireCapability('payments.refund')
      await requireCapability('prepayments.refund')
      requireStablePrepaymentOperation(data, 'refund')
      requirePrepaymentReason(data, 'refund')
      return await db.refundCustomerCredit(data)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('customerCredit:reverse', async (_, data) => {
    try {
      await requireCapability('payments.refund')
      await requireCapability('prepayments.reverse')
      requireStablePrepaymentOperation(data, 'reversal')
      requirePrepaymentReason(data, 'reversal')
      return await db.reverseCustomerCreditEntry(data)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })

  // -- Quotations ------------------------------------------------------------
  ipcMain.handle('quotations:getAll', async () => {
    try { await requireCapability('quotations.view'); return await db.getAllQuotations() }
    catch (e) {
      console.error('quotations:getAll failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load quotations')
    }
  })
  ipcMain.handle('quotations:create', async (_, data) => {
    try {
      await requireCapability('quotations.manage')
      const result = await db.createQuotation(data)
      return { success: true, ...result }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('quotations:update', async (_, id, data) => {
    try {
      await requireCapability('quotations.manage')
      await assertResourceBelongsToCurrentLodge('Quotation', id, db.getQuotationById)
      const previousQuotation = (await db.getAllQuotations().catch(() => [])).find((entry) => entry.id === id)
      await db.updateQuotation(id, data)
      if (String(data?.status || '').toLowerCase() === 'sent') {
        maybeSendQuotationEmail(id, previousQuotation?.status || '').catch(() => {})
      }
      return { success: true }
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('quotations:convert', async (_, quotationId, depositAmount, paymentMethod) => {
    try {
      await requireCapability('quotations.manage')
      await assertResourceBelongsToCurrentLodge('Quotation', quotationId, db.getQuotationById)
      const result = await db.convertQuotationToBooking(quotationId, depositAmount, paymentMethod)
      return { success: true, ...result }
    } catch (e) {
      if ((/** @type {CaughtErrorExpectedData} */ (e)).code === 'DEPOSIT_FAILED') {
        return { success: true, booking_id: (/** @type {CaughtErrorExpectedData} */ (e)).booking_id, invoice_number: (/** @type {CaughtErrorExpectedData} */ (e)).invoice_number, depositWarning: (/** @type {CaughtErrorExpectedData} */ (e)).message }
      }
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // -- Reports ---------------------------------------------------------------
  // These error views preserve the existing optional `.message` reads; they do not validate caught values.
  ipcMain.handle('reports:occupancy', async (_, start, end) => {
    try { await requireCapability('reports.view'); return await db.getOccupancyReport(start, end) }
    catch (e) { throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load occupancy report')) }
  })
  ipcMain.handle('reports:revenue', async (_, start, end) => {
    try { await requireCapability('reports.view'); return await db.getRevenueReport(start, end) }
    catch (e) { throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load revenue report')) }
  })
  ipcMain.handle('reports:snapshot', async (_, today) => {
    try { await requireCapability('reports.view'); return await db.getReportsSnapshot(today) }
    catch (e) { throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load reports snapshot')) }
  })
  ipcMain.handle('reports:profitLoss', async (_, start, end) => {
    try { await requireCapability('reports.view'); return await db.getProfitLoss(start, end) }
    catch (e) { throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load profit and loss report')) }
  })
  ipcMain.handle('reports:maintenanceRows', async (_, start, end) => {
    try { await requireCapability('reports.view'); return await db.getMaintenanceRowsForPeriod(start, end) }
    catch (e) { throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load maintenance costs report')) }
  })
  ipcMain.handle('reports:outletProfitLoss', async (_, start, end) => {
    try {
      await requireCapability('reports.view')
      await requireCapability('pos.combined_reports')
      return await db.getOutletProfitLoss(start, end)
    } catch (e) { console.error('reports:outletProfitLoss failed:', e); throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load outlet profit and loss report')) }
  })
  ipcMain.handle('dashboard:bookingPaymentsToday', async () => {
    try { return await db.getTodayBookingPaymentMix() }
    catch { return { total_collected: 0, by_method: {}, payment_count: 0, date: null } }
  })
  ipcMain.handle('requests:getAll', async (_, limit) => {
    try {
      requireRole('receptionist', 'manager', 'admin', 'super_admin')
      return await db.getLodgeSupportTickets(limit)
    } catch {
      return []
    }
  })
  ipcMain.handle('requests:update', async (_, id, updates) => {
    try {
      requireRole('receptionist', 'manager', 'admin', 'super_admin')
      await assertResourceBelongsToCurrentLodge('Support request', id, db.getLodgeSupportTicketById)
      return await db.updateLodgeSupportTicket(id, updates || {})
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('requests:markRead', async (_, id, audience, messageId) => {
    try {
      requireRole('receptionist', 'manager', 'admin', 'super_admin')
      await assertResourceBelongsToCurrentLodge('Support request', id, db.getLodgeSupportTicketById)
      return await db.markLodgeSupportTicketRead(id, audience || 'front_desk', messageId || null)
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('requests:addMessage', async (_, id, payload) => {
    try {
      requireRole('receptionist', 'manager', 'admin', 'super_admin')
      await assertResourceBelongsToCurrentLodge('Support request', id, db.getLodgeSupportTicketById)
      return await db.addLodgeSupportTicketMessage(id, payload || {})
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })
  ipcMain.handle('reports:roomProfitability', async (_, start, end) => {
    try { await requireCapability('reports.view'); return await db.getRoomProfitabilityReport(start, end) }
    catch (e) { console.error('reports:roomProfitability failed:', e); throw new Error(/* Existing Error(message) signature view; Error keeps its prior runtime coercion and this does not validate e. */ /** @type {string} */ ((/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Failed to load room profitability report')) }
  })
  ipcMain.handle('dashboard:stats', async () => {
    try { await requireCapability('dashboard.view'); return await db.getDashboardStats() }
    catch { return null }
  })
  ipcMain.handle('reports:savePDF', async (event, payload = {}) => {
    await requireCapability('reports.view')
    // The IPC event supplies its live sender; preserve the existing null
    // dereference behavior if Electron cannot associate a window.
    const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
    const {
      reportType = 'report',
      reportTitle = 'Report',
      start = '',
      end = '',
      date = ''
    } = payload || {}
    const period = start && end ? `${start}-to-${end}` : date || ''
    const result = await showSaveDialogForWindow(win, {
      title: `Save ${reportTitle} as PDF`,
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: reportTitle || reportType, period, extension: 'pdf' }),
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (result.canceled || !result.filePath) return { success: false }
    try {
      const pdfBuffer = await printWebContentsToPdfSafely(win.webContents, {
        pageSize: 'A4',
        printBackground: false,
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })
      fs.writeFileSync(result.filePath, pdfBuffer)
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('reports:printCurrent', async (event) => {
    try {
      await requireCapability('reports.view')
      // The originating window is an existing caller assumption, not runtime validation.
      const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
      return await printWebContentsSafely(win.webContents, {
        silent: false,
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Print failed.' }
    }
  })

  // -- Notifications ---------------------------------------------------------
  ipcMain.handle('notifications:today', async () => {
    try { await requireCapability('dashboard.view'); return await db.getTodayActivity() }
    catch { return [] }
  })
  ipcMain.handle('notifications:upcoming', async () => {
    try { await requireCapability('dashboard.view'); return await db.getUpcomingCheckins() }
    catch { return [] }
  })

  ipcMain.handle('db:getSyncStatus', async () => { try { return db.getSyncStatus() } catch (e) { return { pending: 0, failed: 0, isOnline: false, failedBookingIds: [] } } })

  // -- Shell -----------------------------------------------------------------
  ipcMain.handle('shell:openExternal', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string} url @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'shell:openExternal'>>} */ async (_, url) => {
    if (!isSafeExternalUrl(url)) return { success: false, error: 'Blocked: unsafe URL protocol' }
    await shell.openExternal(url)
    return { success: true }
  })

  ipcMain.handle('app:setTestOfflineMode', async (_, forceOffline) => {
    if (app.isPackaged && !process.env.BOROKO_TEST_USER_DATA_DIR) {
      return { success: false, error: 'Test offline mode is disabled in production builds.' }
    }
    process.env.BOROKO_TEST_FORCE_OFFLINE = forceOffline ? 'true' : 'false'
    await db.checkOnline?.().catch(() => false)
    return { success: true, forceOffline: process.env.BOROKO_TEST_FORCE_OFFLINE === 'true' }
  })

  // -- Excel Export ----------------------------------------------------------
  // Expected row views for the existing report payload; incoming IPC data is not runtime-validated.
  /** @typedef {{check_in: string|number, check_out: string|number, nights: number, room_count: number, daily_rate: number|string, total: number}} ReportExcelEventExpectedView */
  /** @typedef {DetailedExportOccupancyExpectedRow} ReportExcelOccupancyExpectedView */
  /** @typedef {{date?: unknown, category?: unknown, description?: unknown, amount?: unknown}} ReportExcelExpenseExpectedView */
  ipcMain.handle('reports:saveExcel', async (event, payload = {}) => {
    await requireCapability('reports.view')
    const win = BrowserWindow.fromWebContents(event.sender)
    const {
      occupancy = [],
      revenue = null,
      expenses = [],
      posSales = null,
      invSpend = null,
      supSpend = null,
      profitLoss = null,
      start = '',
      end = '',
      currency,
      reportTitle = 'Finance Workbook',
      lodgeName = '',
      companyName = '',
      outletLabel = '',
      generatedAt = new Date().toLocaleString()
    } = payload || {}
    const period = start && end ? `${start}-to-${end}` : ''
    const { filePath, canceled } = await showSaveDialogForWindow(win, {
      title: `Export ${reportTitle} to Excel`,
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle, period, extension: 'xlsx' }),
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (canceled || !filePath) return { success: false }
    try {
      const wb = XLSX.utils.book_new()
      const sym = currency || 'P'
      const totalDays = Math.max(1, Math.ceil((new Date(end).getTime() - new Date(start).getTime()) / 86400000))
      const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
      const sharedMeta = { lodgeName: resolvedLodge, companyName, periodLabel: `${start} to ${end}`, generatedAt }
      const outletMeta = { ...sharedMeta, outletLabel }

      // Revenue Summary sheet
      const revRows = [
        [`${resolvedLodge} - Revenue Report`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['Metric', 'Value'],
        ['Total Revenue',      `${sym} ${Number(revenue?.total_revenue || 0).toFixed(2)}`],
        ['Regular Bookings',   (revenue?.total_bookings || 0) - (revenue?.event_count || 0)],
        ['Exclusive Events',   revenue?.event_count || 0],
        ['Total Bookings',     revenue?.total_bookings || 0],
        ['Avg Booking Value',  `${sym} ${Number(revenue?.avg_booking_value || 0).toFixed(2)}`]
      ]
      if ((revenue?.event_count || 0) > 0) {
        revRows.push([], ['EXCLUSIVE EVENTS'])
        revRows.push(['Event', 'Dates', 'Nights', 'Rooms', `Daily Rate (${sym})`, `Total (${sym})`])
        ;(revenue.event_bookings || []).forEach((/** @type {ReportExcelEventExpectedView} */ evt, /** @type {number} */ i) => {
          revRows.push([
            `Event ${i + 1}`,
            `${evt.check_in} -> ${evt.check_out}`,
            evt.nights,
            evt.room_count,
            Number(evt.daily_rate).toFixed(2),
            Number(evt.total).toFixed(2)
          ])
        })
        revRows.push(['Event Revenue Total', '', '', '', '', `${sym} ${Number(revenue.event_revenue || 0).toFixed(2)}`])
      }
      if (revenue?.vat_enabled) {
        revRows.push([], ['VAT BREAKDOWN'])
        revRows.push([`VAT Rate`, `${revenue.vat_rate}%`])
        revRows.push([`VAT Amount (inclusive)`, `${sym} ${Number(revenue.vat_amount || 0).toFixed(2)}`])
        revRows.push([`Net Revenue (excl. VAT)`, `${sym} ${Number(revenue.net_revenue || 0).toFixed(2)}`])
      }
      revRows.push(
        [],
        ['BOOKING STATUS'],
        ['Confirmed',          revenue?.confirmed_count   || 0],
        ['Checked In',         revenue?.checked_in_count  || 0],
        ['Checked Out',        revenue?.checked_out_count || 0],
        ['Cancelled',          revenue?.cancelled_count   || 0],
        [],
        ['PAYMENT SUMMARY'],
        ['Paid Bookings',      revenue?.paid_count    || 0],
        ['Partial Payments',   revenue?.partial_count || 0],
        ['Unpaid',             revenue?.unpaid_count  || 0],
        ['Net Cash Collected', `${sym} ${Number(revenue?.paid_revenue      || 0).toFixed(2)}`],
        ['Gross Cash Received',`${sym} ${Number(revenue?.gross_collected   || 0).toFixed(2)}`],
        ['Refunds Issued',     `${sym} ${Number(revenue?.refunds_issued    || 0).toFixed(2)}`],
        ['Fees Kept From Refunds', `${sym} ${Number(revenue?.retained_revenue || 0).toFixed(2)}`],
        ['Outstanding',        `${sym} ${Number(revenue?.outstanding_amount || 0).toFixed(2)}`]
      )
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(revRows), 'Revenue Summary')

      // Room Occupancy sheet
      const occRows = [
        [`${resolvedLodge} - Room Occupancy Report`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['Room', 'Type', `Rate/Night (${sym})`, 'Nights Occupied', 'Total Period Days', 'Occupancy %', `Revenue (${sym})`, 'Note'],
        ...(occupancy || []).map((/** @type {ReportExcelOccupancyExpectedView} */ r) => [
          `Room ${r.room_number}`,
          r.room_type,
          Number(r.rate_per_night).toFixed(2),
          r.occupied_nights,
          totalDays,
          `${r.occupancy_rate}%`,
          Number(r.actual_revenue || 0).toFixed(2),
          r.has_event ? 'Incl. exclusive event' : ''
        ])
      ]
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(occRows), 'Room Occupancy')

      // Expenses sheet
      if (expenses && expenses.length > 0) {
        const expRows = [
          [`${resolvedLodge} - Expenses Report`],
          ...buildWorkbookMetaRows({ ...outletMeta, includeOutlet: true }),
          ['Date', 'Category', 'Description', `Amount (${sym})`],
          ...expenses.map((/** @type {ReportExcelExpenseExpectedView} */ e) => [e.date || '', e.category || '', e.description || '', Number(e.amount || 0).toFixed(2)]),
          [],
          ['TOTAL', '', '', expenses.reduce((/** @type {number} */ s, /** @type {ReportExcelExpenseExpectedView} */ e) => s + Number(e.amount || 0), 0).toFixed(2)]
        ]
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(expRows), 'Expenses')
      }

      // POS Sales sheet
      if (posSales) {
        const posRows = [
          [`${resolvedLodge} - POS Sales Report`],
          ...buildWorkbookMetaRows({ ...outletMeta, includeOutlet: true }),
          ['Metric', 'Value'],
          ['Total Revenue',  `${sym} ${Number(posSales.total_revenue || 0).toFixed(2)}`],
          ['Total Orders',   posSales.total_orders || 0],
          ['Avg Order Value',`${sym} ${Number(posSales.avg_order || 0).toFixed(2)}`]
        ]
        if (posSales.by_payment && Object.keys(posSales.by_payment).length > 0) {
          posRows.push([], ['PAYMENT METHOD BREAKDOWN'])
          for (const [method, amt] of Object.entries(posSales.by_payment)) {
            posRows.push([method, `${sym} ${Number(amt).toFixed(2)}`])
          }
        }
        if (posSales.top_items && posSales.top_items.length > 0) {
          posRows.push([], ['TOP SELLING ITEMS'], ['Item', 'Qty Sold', `Revenue (${sym})`])
          for (const item of posSales.top_items) {
            posRows.push([item.item_name, item.qty, Number(item.revenue || 0).toFixed(2)])
          }
        }
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(posRows), 'POS Sales')
      }

      // Stock Costs sheet
      if (invSpend || supSpend) {
        const costRows = [
          [`${resolvedLodge} - Stock Costs Report`],
          ...buildWorkbookMetaRows({ ...outletMeta, includeOutlet: true }),
          ['Category', `Amount (${sym})`],
          ['Inventory Purchases', Number(invSpend?.total || 0).toFixed(2)],
          ['Room Supplies', Number(supSpend?.total || 0).toFixed(2)],
          ['TOTAL', (Number(invSpend?.total || 0) + Number(supSpend?.total || 0)).toFixed(2)]
        ]
        if (invSpend?.by_category && Object.keys(invSpend.by_category).length > 0) {
          costRows.push([], ['INVENTORY BY CATEGORY'])
          for (const [cat, amt] of Object.entries(invSpend.by_category)) {
            costRows.push([cat, Number(amt).toFixed(2)])
          }
        }
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(costRows), 'Stock Costs')
      }

      // P&L Summary sheet
      if (profitLoss) {
        const pl = profitLoss
        const plRows = [
          [`${resolvedLodge} - Profit & Loss Statement`],
          ...buildWorkbookMetaRows(sharedMeta),
          ['REVENUE', `${sym}`],
          ['Booking Revenue',  Number(pl.bookingRevenue || 0).toFixed(2)],
        ]
        if (pl.regularRevenue > 0 || pl.eventRevenue > 0) {
          plRows.push(['  Regular Revenue', Number(pl.regularRevenue || 0).toFixed(2)])
          if (pl.eventRevenue > 0) plRows.push(['  Event Revenue', Number(pl.eventRevenue || 0).toFixed(2)])
        }
        plRows.push(
          ['Fees Kept From Refunds', Number(pl.retainedRevenue || 0).toFixed(2)],
          ['POS Revenue',      Number(pl.posRevenue || 0).toFixed(2)]
        )
        if (pl.conferenceRevenue > 0) plRows.push(['Conference Revenue', Number(pl.conferenceRevenue).toFixed(2)])
        if (pl.poolRevenue > 0) plRows.push(['Day Use / Facility Access', Number(pl.poolRevenue).toFixed(2)])
        plRows.push(['Total Revenue',    Number(pl.totalRevenue || 0).toFixed(2)])
        if (pl.vatEnabled) {
          plRows.push([`VAT (${pl.vatRate}% inclusive)`, `-${Number(pl.vatAmount || 0).toFixed(2)}`])
          plRows.push(['Net Revenue (excl. VAT)', Number(pl.netRevenue || 0).toFixed(2)])
        }
        plRows.push(
          [],
          ['KEY METRICS', ''],
          ['Bookings', String(pl.totalBookings || 0)],
          ['Avg Booking Value', Number(pl.avgBookingValue || 0).toFixed(2)],
          ['Refunds Issued', Number(pl.refundsIssued || 0).toFixed(2)],
          ['Outstanding', Number(pl.outstandingAmount || 0).toFixed(2)],
          [],
          ['EXPENSES', ''],
          ['Operating Expenses', Number(pl.totalExpenses || 0).toFixed(2)],
          ['Inventory Purchases', Number(pl.invCosts || 0).toFixed(2)],
          ['Room Supplies',      Number(pl.supCosts || 0).toFixed(2)],
          ['Maintenance Repairs', Number(pl.maintenanceCosts || 0).toFixed(2)],
          ['Total Stock & Maintenance Costs', Number(pl.totalCosts || 0).toFixed(2)],
          ['Total Outgoings',    Number((pl.totalExpenses || 0) + (pl.totalCosts || 0)).toFixed(2)],
          [],
          ['GROSS PROFIT', Number(pl.grossProfit || 0).toFixed(2)],
          ['Gross Margin %', `${Number(pl.grossMarginPct || 0).toFixed(1)}%`]
        )
        if (pl.expByCategory && Object.keys(pl.expByCategory).length > 0) {
          plRows.push([], ['EXPENSE BREAKDOWN'])
          for (const [cat, amt] of Object.entries(pl.expByCategory)) {
            plRows.push([cat, Number(amt).toFixed(2)])
          }
        }
        if (pl.bookingPaymentByMethod && Object.keys(pl.bookingPaymentByMethod).length > 0) {
          plRows.push([], ['REVENUE BY PAYMENT METHOD'])
          for (const [method, amt] of Object.entries(pl.bookingPaymentByMethod)) {
            plRows.push([method.charAt(0).toUpperCase() + method.slice(1), Number(amt).toFixed(2)])
          }
        }
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(plRows), 'P&L')
      }

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
      fs.mkdirSync(dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, buffer)
      if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
        throw new Error('File was not written successfully')
      }
      return { success: true, filePath, size: fs.statSync(filePath).size }
    } catch (e) {
      if ((/** @type {CaughtErrorExpectedData} */ (e)).code === 'EBUSY' || (/** @type {CaughtErrorExpectedData} */ (e)).code === 'EACCES') {
        return { success: false, error: `Cannot save file: ${(/** @type {CaughtErrorExpectedData} */ (e)).code === 'EBUSY' ? 'the destination file is open or locked' : 'permission denied'}. Please close the file and try again.` }
      }
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // -- Detailed Reports Export (Server-Authoritative Excel) --------------------
  ipcMain.handle('reports:exportDetailedExcel', /** @param {import('electron').IpcMainInvokeEvent} event @param {DetailedReportExportPayload} payload */ async (event, payload = {}) => {
    await requireCapability('reports.view')
    const win = BrowserWindow.fromWebContents(event.sender)
    const {
      startDate = '',
      endDate = '',
      currency = 'P',
      lodgeName = '',
      companyName = '',
      outletLabel = '',
      activeTab = 'bookings'
    } = payload || {}
    if (!startDate || !endDate) return { success: false, error: 'Date range is required.' }
    const period = `${startDate}-to-${endDate}`
    const { filePath, canceled } = await showSaveDialogForWindow(win, {
      title: 'Export Detailed Reports to Excel',
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'detailed-reports', period, extension: 'xlsx' }),
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (canceled || !filePath) return { success: false, canceled: true }
    try {
      const data = await db.loadDetailedReportData(state.lodgeId, startDate, endDate, outletLabel)
      const reconciliation = db.computeReconciliation(data)
      const generatedAt = new Date().toLocaleString()
      const sym = currency || 'P'
      const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
      const wb = XLSX.utils.book_new()
      /** @type {Array<{section: string, message: unknown}>} */
      const supplementalFailures = []

      const sharedMeta = { lodgeName: resolvedLodge, companyName, periodLabel: `${startDate} to ${endDate}`, currency: sym, outletLabel, generatedAt, asOf: reconciliation.asOf, reconciliationStatus: reconciliation.reconciliationStatus, exportVersion: db.EXPORT_VERSION, exportManifest: data.exportManifest }

      // sanitizeRow returns an array for array inputs; this alias retains that
      // narrow guarantee for the constructed worksheet rows below.
      const sanitizeDetailedExportRow = /** @type {(row: unknown[]) => unknown[]} */ (db.sanitizeRow)

      /** @param {string} sheetName @param {unknown[][]} aoa @param {{headerRow?: number, filter?: boolean}} [opts] */
      function addSheetWithFormatting(sheetName, aoa, opts = {}) {
        const sheet = XLSX.utils.aoa_to_sheet(aoa)
        const numCols = aoa.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0)
        const headerRow = Number.isInteger(opts.headerRow)
          ? /** @type {number} */ (opts.headerRow)
          : aoa.findIndex((row) => Array.isArray(row) && row.length >= 3)
        const widths = Array.from({ length: numCols }, (_, i) => {
          let maxLen = 10
          for (const row of aoa.slice(0, 50)) {
            if (!Array.isArray(row)) continue
            const cell = row[i]
            if (cell != null) maxLen = Math.max(maxLen, Math.min(String(cell).length + 2, 60))
          }
          return { wch: maxLen }
        })
        sheet['!cols'] = widths
        if (headerRow >= 0 && aoa.length > headerRow + 1) {
          sheet['!freeze'] = { xSplit: 0, ySplit: headerRow + 1 }
        }
        if (opts.filter !== false && headerRow >= 0 && aoa.length > headerRow + 1) {
          sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headerRow, c: 0 }, e: { r: aoa.length - 1, c: numCols - 1 } }) }
        }
        if (headerRow >= 0) {
          const headers = aoa[headerRow] || []
          for (let c = 0; c < headers.length; c++) {
            const header = String(headers[c] || '')
            const isDate = /(date|timestamp|check-in|check-out|created|cancelled|issued|due|last payment)/i.test(header)
            const isMoney = header.includes(`(${sym})`) || /(amount|balance|gross|subtotal|tax|cost|revenue|refund|retained|paid|variance)/i.test(header)
            for (let r = headerRow + 1; r < aoa.length; r++) {
              const cell = sheet[XLSX.utils.encode_cell({ r, c })]
              if (!cell) continue
              if (isDate && typeof cell.v === 'string' && /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(cell.v)) {
                const parsed = new Date(cell.v)
                if (!Number.isNaN(parsed.getTime())) {
                  cell.t = 'd'
                  cell.v = parsed
                  cell.z = parsed.getUTCHours() || parsed.getUTCMinutes() ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd'
                }
              } else if (isMoney && typeof cell.v === 'number') {
                cell.z = '#,##0.00;[Red]-#,##0.00'
              }
            }
          }
        }
        XLSX.utils.book_append_sheet(wb, sheet, db.safeSheetName(sheetName))
      }

      /** @param {string} sheetName @param {unknown[][]} meta @param {unknown[]} headers */
      function addEmptySheet(sheetName, meta, headers) {
        const aoa = [
          ...meta,
          headers,
          ['No records for this period']
        ]
        addSheetWithFormatting(sheetName, aoa, { filter: false })
      }

      /** @param {unknown} v */
      function money(v) { return `${sym} ${Number(v || 0).toFixed(2)}` }

      // 1. Report Information sheet
      const infoRows = [
        ...db.buildExportMetaRows(sharedMeta),
        ['REPORT DATE RULES'],
        ['Booking Register', db.DATE_BASIS.bookings],
        ['Payment Transactions', db.DATE_BASIS.payments],
        ['Cancelled Bookings', db.DATE_BASIS.cancellations],
        ['Refunds', db.DATE_BASIS.refunds],
        ['Outstanding Balances', db.DATE_BASIS.outstanding],
        ['Quotations', db.DATE_BASIS.quotations],
        ['Invoice Register', db.DATE_BASIS.invoices],
        [],
        ['RECONCILIATION CONTROLS'],
        ['Per-booking ledger', reconciliation.controls?.perBooking?.status || 'N/A', reconciliation.controls?.perBooking?.variance != null ? money(reconciliation.controls.perBooking.variance) : ''],
        ['Cash reconciliation', reconciliation.controls?.cash?.status || 'N/A', reconciliation.controls?.cash?.variance != null ? money(reconciliation.controls.cash.variance) : ''],
        ['Outstanding reconciliation', reconciliation.controls?.outstanding?.status || 'N/A'],
        ['Refund reconciliation', reconciliation.controls?.refund?.status || 'N/A', reconciliation.controls?.refund?.variance != null ? money(reconciliation.controls.refund.variance) : ''],
        ['Register gross reconciliation', reconciliation.controls?.register?.status || 'N/A'],
        [],
        ['RECONCILIATION SUMMARY'],
        ['Gross Booking Value', money(reconciliation.grossBookingValue)],
        ['Gross Positive Receipts', money(reconciliation.positiveReceipts)],
        ['Refunds Issued', money(reconciliation.refundsIssued)],
        ['Net Cash Movement', money(reconciliation.netCash)],
        ['Retained Fees', money(reconciliation.retainedFees)],
        ['Outstanding Balances', money(reconciliation.outstandingBalances)],
        ['Payment Ledger Total', money(reconciliation.paymentLedgerTotal)],
        ['Booking Amount Paid Snapshot', money(reconciliation.bookingAmountPaidTotal)],
        ['Ledger vs Net Cash Variance', money(reconciliation.ledgerVariance)],
        ['Reconciliation Status', reconciliation.reconciliationStatus]
      ]
      addSheetWithFormatting('Report Info', /** @type {unknown[][]} */ (db.sanitizeRow(infoRows)), { filter: false })

      // 2. Booking Register (always create)
      {
        const bkHeaders = ['Booking Number', 'Invoice Number', 'Guest Name', 'Guest Phone', 'Guest Email', 'Room Number', 'Room Type', 'Booking Type', 'Booking Source', 'Quotation Number', 'Check-In', 'Check-Out', 'Nights', 'Adults', 'Children', 'Booking Status', 'Payment Status', 'Payment Method Summary', `Accommodation (${sym})`, `Folio Charges (${sym})`, `Gross Total (${sym})`, `Lifetime Paid (${sym})`, `Balance Due (${sym})`, 'VAT Rate', `VAT Amount (${sym})`, `Net Excl VAT (${sym})`, 'Created At', 'Created By', 'Notes']
        const bkRows = data.bookings.map((b) => [
          b.booking_number || '', b.invoice_number || '', b.guest_name || '', b.guest_phone || '', b.guest_email || '',
          b.room_number || '', b.room_type || '', b.booking_type || '', b.booking_source || '', b.quotation_number || '',
          b.check_in || '', b.check_out || '', b.nights || 0, b.adults || 0, b.children || 0,
          b.booking_status || '', b.payment_status || '', b.payment_method_summary || 'None',
          Number(b.accommodation_amount || 0), Number(b.folio_charges || 0), Number(b.gross_total || 0),
          Number(b.lifetime_amount_paid || 0), Number(b.balance_due || 0),
          Number(b.vat_rate || 0), Number(b.vat_amount || 0), Number(b.net_excluding_vat || 0),
          b.created_at || '', b.created_by || '', b.notes || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), bkHeaders, ...bkRows.map(sanitizeDetailedExportRow)]
        if (bkRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Booking Register', aoa)
      }

      // 3. Payment Transactions (always create)
      {
        const ptHeaders = ['Payment ID', 'Timestamp', 'Booking Number', 'Invoice Number', 'Guest', 'Transaction Type', 'Payment Method', `Amount (${sym})`, 'Recorded By', 'Idempotency Key', 'Notes']
        const ptRows = data.payments.map((p) => [
          p.payment_id || '', p.paid_at || '', p.booking_number || '', p.invoice_number || '',
          p.guest_name || '', p.transaction_type || '', p.payment_method || '',
          Number(p.amount || 0), p.recorded_by || '', p.idempotency_key || '', p.notes || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), ptHeaders, ...ptRows.map(sanitizeDetailedExportRow)]
        if (ptRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Payment Transactions', aoa)
      }

      // 4. Outstanding Balances (always create)
      {
        const obHeaders = ['Booking Number', 'Invoice Number', 'Guest', 'Room', 'Check-In', 'Check-Out', `Gross Total (${sym})`, `Amount Paid (${sym})`, `Balance Due (${sym})`, 'Payment Status', 'Booking Status', 'Due Date', 'Days Overdue', 'Aging Bucket', 'Last Payment Date', 'Last Payment Method']
        const obRows = data.outstanding.map((o) => [
          o.booking_number || '', o.invoice_number || '', o.guest_name || '', o.room_number || '',
          o.check_in || '', o.check_out || '', Number(o.gross_total || 0), Number(o.amount_paid || 0),
          Number(o.balance_due || 0), o.payment_status || '', o.booking_status || '',
          o.due_date || '', o.days_overdue || 0, o.aging_bucket || '',
          o.last_payment_date || '', o.last_payment_method || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), obHeaders, ...obRows.map(sanitizeDetailedExportRow)]
        if (obRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Outstanding Balances', aoa)
      }

      // 5. Cancelled Bookings (always create)
      {
        const cbHeaders = ['Booking Number', 'Invoice Number', 'Guest', 'Room', 'Original Check-In', 'Original Check-Out', 'Nights', `Original Total (${sym})`, `Amount Paid Before (${sym})`, 'Cancelled At', 'Cancellation Reason', 'Cancelled By', `Refund Amount (${sym})`, `Retained Amount (${sym})`, 'Final State', 'Booking Source', 'Notes']
        const cbRows = data.cancelled.map((c) => [
          c.booking_number || '', c.invoice_number || '', c.guest_name || '', c.room_number || '',
          c.original_check_in || '', c.original_check_out || '', c.nights || 0,
          Number(c.original_total || 0), Number(c.amount_paid_before || 0),
          c.cancelled_at || '', c.cancellation_reason || '', c.cancelled_by || '',
          Number(c.refund_amount || 0), Number(c.retained_amount || 0),
          c.final_state || '', c.booking_source || '', c.notes || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), cbHeaders, ...cbRows.map(sanitizeDetailedExportRow)]
        if (cbRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Cancelled Bookings', aoa)
      }

      // 6. Refunds (always create)
      {
        const rfHeaders = ['Refund ID', 'Refund Timestamp', 'Booking Number', 'Invoice Number', 'Guest', `Amount Paid Before (${sym})`, `Refund Amount (${sym})`, `Retained Amount (${sym})`, 'Retained %', 'Refund Method', 'Requested By', 'Approved By', 'Proof Reference', 'Approval Note', 'Notes', 'Related Payment ID']
        const rfRows = data.refunds.map((r) => [
          r.refund_id || '', r.refund_timestamp || '', r.booking_number || '', r.invoice_number || '',
          r.guest_name || '', Number(r.amount_paid_before || 0), Number(r.refund_amount || 0),
          Number(r.retained_amount || 0), Number(r.retained_percentage || 0),
          r.refund_method || '', r.requested_by || '', r.approved_by || '',
          r.proof_reference || '', r.approval_note || '', r.general_notes || '',
          r.related_payment_id || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), rfHeaders, ...rfRows.map(sanitizeDetailedExportRow)]
        if (rfRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Refunds', aoa)
      }

      // 7. Quotations (always create)
      {
        const qtHeaders = ['Quotation Number', 'Guest', 'Phone', 'Email', 'Type', 'Event/Group Name', 'Daily Rate', 'Room', 'Check-In', 'Check-Out', 'Nights', 'Adults', 'Children', `Subtotal (${sym})`, `Tax (${sym})`, `Total (${sym})`, 'Currency', 'Status', 'Valid Until', 'Created At', 'Created By', 'Parent Quotation', 'Converted Booking', 'Converted Invoice', 'Notes']
        const qtRows = data.quotations.map((q) => [
          q.quotation_number || '', q.guest_name || '', q.guest_phone || '', q.guest_email || '',
          q.quotation_type === 'exclusive_event' ? 'Event' : (q.quotation_type || 'Room'), q.event_group_name || '', Number(q.event_daily_rate || 0),
          q.room_number || '',
          q.check_in || '', q.check_out || '', q.nights || 0, q.adults || 0, q.children || 0,
          Number(q.subtotal || 0), Number(q.tax || 0), Number(q.total || 0),
          q.currency || '', q.status || '', q.valid_until || '', q.created_at || '',
          q.created_by || '', q.parent_quotation_number || '',
          q.converted_booking_number || '', q.converted_invoice_number || '', q.notes || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), qtHeaders, ...qtRows.map(sanitizeDetailedExportRow)]
        if (qtRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Quotations', aoa)
      }

      // 8. Invoice Register (always create)
      {
        const ivHeaders = ['Invoice Number', 'Booking Number', 'Guest', 'Room', 'Check-In', 'Check-Out', 'Nights', 'Issued Date', 'Due Date', `Accommodation (${sym})`, `Folio Charges (${sym})`, `Gross Total (${sym})`, `Amount Paid (${sym})`, `Balance Due (${sym})`, 'Payment Status', 'Booking Status', 'Payment Count', 'Last Payment Date', 'Delivery Status']
        const ivRows = data.invoices.map((i) => [
          i.invoice_number || '', i.booking_number || '', i.guest_name || '', i.room_number || '',
          i.check_in || '', i.check_out || '', i.nights || 0, i.issued_date || '',
          i.due_date || '', Number(i.accommodation_amount || 0), Number(i.folio_charges || 0),
          Number(i.gross_total || 0), Number(i.amount_paid || 0), Number(i.balance_due || 0),
          i.payment_status || '', i.booking_status || '', Number(i.payment_count || 0),
          i.last_payment_date || '', i.delivery_status || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), ivHeaders, ...ivRows.map(sanitizeDetailedExportRow)]
        if (ivRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Invoice Register', aoa)
      }

      // 9. Financial Exceptions (always create)
      {
        const feHeaders = ['Exception Type', 'Severity', 'Entity Type', 'Entity ID', 'Entity Number', 'Description', 'Expected Value', 'Actual Value', 'Variance', 'Detected At']
        const feRows = data.exceptions.map((e) => [
          e.exception_type || '', e.severity || '', e.entity_type || '', e.entity_id || '',
          e.entity_number || '', e.description || '',
          e.expected_value != null ? Number(e.expected_value) : '',
          e.actual_value != null ? Number(e.actual_value) : '',
          e.variance != null ? Number(e.variance) : '',
          e.detected_at || ''
        ])
        const aoa = [...db.buildExportMetaRows(sharedMeta), feHeaders, ...feRows.map(sanitizeDetailedExportRow)]
        if (feRows.length === 0) aoa.push(['No records for this period'])
        addSheetWithFormatting('Financial Exceptions', aoa)
      }

      // 10. Reconciliation Controls (always create)
      {
        const rcHeaders = ['Control', 'Status', `Variance (${sym})`, 'Notes']
        const rcRows = [
          ['Per-booking ledger reconciliation', reconciliation.controls?.perBooking?.status || 'N/A', Number(reconciliation.controls?.perBooking?.variance || 0), 'Sum of |booking.amount_paid - signed payment ledger|'],
          ['Cash reconciliation', reconciliation.controls?.cash?.status || 'N/A', Number(reconciliation.controls?.cash?.variance || 0), 'Signed payment ledger total vs gross receipts minus refunds'],
          ['Outstanding reconciliation', reconciliation.controls?.outstanding?.status || 'N/A', Number(reconciliation.controls?.outstanding?.variance || 0), 'Base booking balance total vs Outstanding Balances report output'],
          ['Refund reconciliation', reconciliation.controls?.refund?.status || 'N/A', Number(reconciliation.controls?.refund?.variance || 0), 'Refund approval total vs absolute refund payment total'],
          ['Booking register gross', reconciliation.controls?.register?.status || 'N/A', Number(reconciliation.controls?.register?.variance || 0), 'Booking Register gross total vs server booking summary']
        ]
        const rcAoa = [
          ...db.buildExportMetaRows(sharedMeta),
          ['OVERALL STATUS', reconciliation.reconciliationStatus],
          [],
          rcHeaders,
          ...rcRows.map(sanitizeDetailedExportRow),
          [],
          ['SUMMARY METRICS'],
          ['Gross Booking Value', 'info', Number(reconciliation.grossBookingValue), ''],
          ['Gross Positive Receipts', 'info', Number(reconciliation.positiveReceipts), ''],
          ['Refunds Issued', 'info', Number(reconciliation.refundsIssued), ''],
          ['Net Cash Movement', 'info', Number(reconciliation.netCash), ''],
          ['Retained Fees', 'info', Number(reconciliation.retainedFees), ''],
          ['Outstanding Balances', 'info', Number(reconciliation.outstandingBalances), ''],
          ['Payment Ledger Total', 'info', Number(reconciliation.paymentLedgerTotal), ''],
          ['Booking Amount Paid Snapshot', 'info', Number(reconciliation.bookingAmountPaidTotal), '']
        ]
        addSheetWithFormatting('Reconciliation', rcAoa)
      }

      if (activeTab === 'expenses') {
        try {
          const [expenses, maintenanceRows] = await Promise.all([
            db.getExpenses(startDate, endDate, outletLabel || 'all'),
            db.getMaintenanceRowsForPeriod(startDate, endDate)
          ])
          // These are expected query/cache row views; the existing readers do
          // not validate their cached JSON rows at this export boundary.
          const expenseRows = /** @type {DetailedExportExpenseReadView[]} */ (expenses || [])
          const maintenanceExportRows = /** @type {DetailedExportMaintenanceReadView[]} */ (maintenanceRows || [])
          const expRows = expenseRows.map((e) => [e.date || '', e.category || '', e.description || '', Number(e.amount || 0)])
          const expAoa = [...db.buildExportMetaRows(sharedMeta), ['Date', 'Category', 'Description', `Amount (${sym})`], ...expRows.map(sanitizeDetailedExportRow)]
          if (expRows.length === 0) expAoa.push(['No expense records for this period'])
          addSheetWithFormatting('Expenses', expAoa)

          const maintRows = maintenanceExportRows.map((m) => [m.reported_date || m.date || '', m.title || '', m.description || '', m.room_number || '', m.status || '', Number(m.total_cost || 0)])
          const maintAoa = [...db.buildExportMetaRows(sharedMeta), ['Date', 'Title', 'Description', 'Room', 'Status', `Cost (${sym})`], ...maintRows.map(sanitizeDetailedExportRow)]
          if (maintRows.length === 0) maintAoa.push(['No maintenance records for this period'])
          addSheetWithFormatting('Maintenance', maintAoa)

          const totalExpenses = expenseRows.reduce((s, e) => s + Number(e.amount || 0), 0)
          const totalMaintenance = maintenanceExportRows.reduce((s, m) => s + Number(m.total_cost || 0), 0)
          const summaryAoa = [
            ...db.buildExportMetaRows(sharedMeta),
            ['EXPENSES SUMMARY'],
            ['Total Operating Expenses', money(totalExpenses)],
            ['Total Maintenance Costs', money(totalMaintenance)],
            ['Combined Total', money(totalExpenses + totalMaintenance)]
          ]
          addSheetWithFormatting('Summary', summaryAoa, { filter: false })
        } catch (error) {
          supplementalFailures.push({ section: 'expenses', message: (/** @type {ErrorMessageReadView} */ (error))?.message || String(error) })
        }
      }

      if (activeTab === 'pos') {
        try {
          const [posRevenue, posOrders] = await Promise.all([
            db.getPosRevenueSummary(startDate, endDate, outletLabel || 'all'),
            db.getPosOrders(startDate, endDate, outletLabel || null)
          ])
          if (posOrders?._complete !== true || posOrders?._source !== 'server' || posRevenue?.complete !== true || posRevenue?.financial_truth !== 'server_confirmed') throw new Error('POS order source is not server-certified and complete.')
          if (posRevenue) {
            const posSummaryAoa = [
              ...db.buildExportMetaRows(sharedMeta),
              ['POS REVENUE SUMMARY'],
              ['Total Revenue', money(posRevenue.total_revenue || 0)],
              ['Gross Sales', money(posRevenue.gross_revenue || 0)],
              ['Discounts', money(posRevenue.discount_total || 0)],
              ['Returns', money(posRevenue.returns_total || 0)],
              ['Tax/VAT', money(posRevenue.tax_total || 0)],
              ['Tips', money(posRevenue.tip_total || 0)],
              ['Total Orders', String(posRevenue.total_orders || 0)],
              ['Avg Order Value', money(posRevenue.avg_order || 0)]
            ]
            addSheetWithFormatting('POS Summary', posSummaryAoa, { filter: false })

            const byPayment = /** @type {Record<string, number>} */ (posRevenue.by_payment || {})
            if (Object.keys(byPayment).length > 0) {
              const payRows = Object.entries(byPayment).sort((a, b) => b[1] - a[1]).map(([method, amt]) => [method, money(amt)])
              addSheetWithFormatting('By Payment Method', [...db.buildExportMetaRows(sharedMeta), ['Method', `Revenue (${sym})`], ...payRows.map(sanitizeDetailedExportRow)])
            }

            const byCashier = /** @type {Record<string, number>} */ (posRevenue.by_cashier || {})
            if (Object.keys(byCashier).length > 0) {
              const cashierRows = Object.entries(byCashier).sort((a, b) => b[1] - a[1]).map(([name, amt]) => [name, money(amt)])
              addSheetWithFormatting('By Operator', [...db.buildExportMetaRows(sharedMeta), ['Operator', `Revenue (${sym})`], ...cashierRows.map(sanitizeDetailedExportRow)])
            }

            const topItems = /** @type {DetailedExportTopItemReadView[]} */ (posRevenue.top_items || [])
            if (topItems.length > 0) {
              const itemRows = topItems.map((item) => [item.name || '', item.qty || 0, money(item.revenue), item.cost != null ? money(item.cost) : '', item.margin != null ? money(item.margin) : ''])
              addSheetWithFormatting('Top Selling Items', [...db.buildExportMetaRows(sharedMeta), ['Item', 'Qty Sold', `Revenue (${sym})`, `Cost (${sym})`, `Margin (${sym})`], ...itemRows.map(sanitizeDetailedExportRow)])
            }

            const daily = /** @type {DetailedExportDailyReadView[]} */ (posRevenue.daily || [])
            if (daily.length > 0) {
              const dailyRows = daily.map((d) => [d.date || '', money(d.total)])
              addSheetWithFormatting('Daily Sales', [...db.buildExportMetaRows(sharedMeta), ['Date', `Total (${sym})`], ...dailyRows.map(sanitizeDetailedExportRow)])
            }
          }
        } catch (error) {
          supplementalFailures.push({ section: 'pos', message: (/** @type {ErrorMessageReadView} */ (error))?.message || String(error) })
        }
      }

      if (activeTab === 'costs') {
        try {
          const [invSpend, supSpend] = await Promise.all([
            db.getInventorySpend(startDate, endDate, outletLabel || 'all'),
            db.getSupplySpend(startDate, endDate)
          ])
          requireCompleteReportRead(invSpend, 'Inventory spend source')
          requireCompleteReportRead(supSpend, 'Supply spend source')
          // These report summaries preserve RPC/cache rows; the views describe
          // the producer fields used below and do not validate their contents.
          const inventorySpend = /** @type {DetailedExportSpendReadView|null|undefined} */ (invSpend)
          const supplySpend = /** @type {DetailedExportSpendReadView|null|undefined} */ (supSpend)
          if (inventorySpend && inventorySpend.purchases) {
            const invRows = inventorySpend.purchases.map((p) => [
              p.date || p.purchased_at || '', p.inventory_items?.name || p.item_name || '',
              p.inventory_items?.category || p.category || '', p.quantity_purchased ?? '',
              p.unit_cost ?? '', recordedReportAmount(p, ['total_cost'])
            ])
            addSheetWithFormatting('Inventory Purchases', [...db.buildExportMetaRows(sharedMeta), ['Date', 'Item', 'Category', 'Qty', `Unit Cost (${sym})`, `Total (${sym})`], ...invRows.map(sanitizeDetailedExportRow)])

            const byCategory = inventorySpend.by_category || {}
            if (Object.keys(byCategory).length > 0) {
              const catRows = Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([cat, amt]) => [cat, money(amt)])
              addSheetWithFormatting('Inventory by Category', [...db.buildExportMetaRows(sharedMeta), ['Category', `Amount (${sym})`], ...catRows.map(sanitizeDetailedExportRow)])
            }
          }
          if (supplySpend && supplySpend.purchases) {
            const supRows = supplySpend.purchases.map((p) => [
              p.date || p.purchased_at || '', p.supply_items?.name || p.item_name || '',
              p.quantity_purchased ?? '', p.unit_cost ?? '', recordedReportAmount(p, ['total_cost'])
            ])
            addSheetWithFormatting('Room Supplies', [...db.buildExportMetaRows(sharedMeta), ['Date', 'Item', 'Qty', `Unit Cost (${sym})`, `Total (${sym})`], ...supRows.map(sanitizeDetailedExportRow)])
          }
          const totalInv = inventorySpend?.total || 0
          const totalSup = supplySpend?.total || 0
          addSheetWithFormatting('Costs Summary', [...db.buildExportMetaRows(sharedMeta), ['STOCK COSTS SUMMARY'], ['Inventory Purchases', money(totalInv)], ['Room Supplies', money(totalSup)], ['Total Stock Costs', money(totalInv + totalSup)]], { filter: false })
        } catch (error) {
          supplementalFailures.push({ section: 'costs', message: (/** @type {ErrorMessageReadView} */ (error))?.message || String(error) })
        }
      }

      if (activeTab === 'pl') {
        try {
          const pl = /** @type {DetailedExportProfitLossReadView|null|undefined} */ (await db.getProfitLoss(startDate, endDate))
          if (pl) {
            const plRows = [
              ['REVENUE', `${sym}`],
              ['Booking Revenue', Number(pl.bookingRevenue || 0).toFixed(2)],
            ]
            if (pl.regularRevenue > 0 || pl.eventRevenue > 0) {
              plRows.push(['  Regular Revenue', Number(pl.regularRevenue || 0).toFixed(2)])
              if (pl.eventRevenue > 0) plRows.push(['  Event Revenue', Number(pl.eventRevenue || 0).toFixed(2)])
            }
            plRows.push(
              ['Fees Kept From Refunds', Number(pl.retainedRevenue || 0).toFixed(2)],
              ['POS Revenue', Number(pl.posRevenue || 0).toFixed(2)]
            )
            if (pl.conferenceRevenue > 0) plRows.push(['Conference Revenue', Number(pl.conferenceRevenue).toFixed(2)])
            if (pl.poolRevenue > 0) plRows.push(['Day Use / Facility Access', Number(pl.poolRevenue).toFixed(2)])
            plRows.push(['Total Revenue', Number(pl.totalRevenue || 0).toFixed(2)])
            if (pl.vatEnabled) {
              plRows.push([`VAT (${pl.vatRate}% inclusive)`, `-${Number(pl.vatAmount || 0).toFixed(2)}`])
              plRows.push(['Net Revenue (excl. VAT)', Number(pl.netRevenue || 0).toFixed(2)])
            }
            plRows.push(
              [],
              ['KEY METRICS', ''],
              ['Bookings', String(pl.totalBookings || 0)],
              ['Avg Booking Value', Number(pl.avgBookingValue || 0).toFixed(2)],
              ['Refunds Issued', Number(pl.refundsIssued || 0).toFixed(2)],
              ['Outstanding', Number(pl.outstandingAmount || 0).toFixed(2)],
              [],
              ['EXPENSES', ''],
              ['Operating Expenses', Number(pl.totalExpenses || 0).toFixed(2)],
              ['Inventory Purchases', Number(pl.invCosts || 0).toFixed(2)],
              ['Room Supplies', Number(pl.supCosts || 0).toFixed(2)],
              ['Maintenance Repairs', Number(pl.maintenanceCosts || 0).toFixed(2)],
              ['Total Stock & Maintenance Costs', Number(pl.totalCosts || 0).toFixed(2)],
              ['Total Outgoings', Number((pl.totalExpenses || 0) + (pl.totalCosts || 0)).toFixed(2)],
              [],
              ['GROSS PROFIT', Number(pl.grossProfit || 0).toFixed(2)],
              ['Gross Margin %', `${Number(pl.grossMarginPct || 0).toFixed(1)}%`]
            )
            if (pl.expByCategory && Object.keys(pl.expByCategory).length > 0) {
              plRows.push([], ['EXPENSE BREAKDOWN'])
              for (const [cat, amt] of Object.entries(pl.expByCategory)) {
                plRows.push([cat, Number(amt).toFixed(2)])
              }
            }
            if (pl.bookingPaymentByMethod && Object.keys(pl.bookingPaymentByMethod).length > 0) {
              plRows.push([], ['REVENUE BY PAYMENT METHOD'])
              for (const [method, amt] of Object.entries(pl.bookingPaymentByMethod)) {
                plRows.push([method.charAt(0).toUpperCase() + method.slice(1), Number(amt).toFixed(2)])
              }
            }
            addSheetWithFormatting('P&L', [...db.buildExportMetaRows(sharedMeta), ...plRows.map(sanitizeDetailedExportRow)])
          }
        } catch (error) {
          supplementalFailures.push({ section: 'pl', message: (/** @type {ErrorMessageReadView} */ (error))?.message || String(error) })
        }
      }

      if (activeTab === 'prepayments') {
        try {
          // This reader returns an array (and rejects malformed server data);
          // the row view follows its cache/RPC projection without validation.
          const credits = /** @type {DetailedExportCreditReadView[]} */ (await db.getCustomerCreditSummary(null, 500, 0))
          if (credits && credits.length > 0) {
            const creditRows = credits.map((c) => [
              c.customer_name || '', Number(c.total_receipts || 0), Number(c.total_allocations || 0),
              Number(c.total_refunds || 0), Number(c.balance || 0), c.last_activity || ''
            ])
            addSheetWithFormatting('Customer Credit', [...db.buildExportMetaRows(sharedMeta), ['Customer', `Received (${sym})`, `Allocated (${sym})`, `Refunded (${sym})`, `Balance (${sym})`, 'Last Activity'], ...creditRows.map(sanitizeDetailedExportRow)])
            const totalBalance = credits.reduce((s, c) => s + Number(c.balance || 0), 0)
            addSheetWithFormatting('Summary', [...db.buildExportMetaRows(sharedMeta), ['PREPAYMENTS SUMMARY'], ['Total Liability', money(totalBalance)], ['Customers with Credit', String(credits.length)]], { filter: false })
          } else {
            addSheetWithFormatting('Customer Credit', [...db.buildExportMetaRows(sharedMeta), ['Customer', `Received (${sym})`, `Allocated (${sym})`, `Refunded (${sym})`, `Balance (${sym})`, 'Last Activity'], ['No customer credit records for this period']], { filter: false })
          }
        } catch (error) {
          supplementalFailures.push({ section: 'prepayments', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      }

      if (supplementalFailures.length > 0) {
        throw new Error(`Detailed Excel export is incomplete: ${supplementalFailures.map((failure) => `${failure.section}: ${failure.message}`).join('; ')}`)
      }

      const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
      fs.mkdirSync(dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, buffer)
      if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
        throw new Error('File was not written successfully')
      }

      // Verify workbook by reopening
      try {
        const verifyWb = XLSX.read(buffer, { type: 'buffer' })
        const requiredSheets = ['Report Info', 'Booking Register', 'Payment Transactions', 'Outstanding Balances', 'Cancelled Bookings', 'Refunds', 'Quotations', 'Invoice Register', 'Financial Exceptions', 'Reconciliation']
        for (const name of requiredSheets) {
          if (!verifyWb.SheetNames.includes(name)) {
            throw new Error(`Workbook verification failed: missing sheet "${name}"`)
          }
        }
      } catch (verifyErr) {
        const verificationError = /** @type {DetailedExportVerificationErrorReadView} */ (verifyErr)
        if (verificationError.message?.includes('verification failed')) throw verifyErr
      }

      const outputHash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
      return { success: true, filePath, size: fs.statSync(filePath).size, reconciliationStatus: reconciliation.reconciliationStatus, exportManifest: data.exportManifest, outputHash }
    } catch (e) {
      // Preserve the original raw filesystem/export error field reads.
      if ((/** @type {ErrorMessageReadView} */ (e)).code === 'EBUSY' || (/** @type {ErrorMessageReadView} */ (e)).code === 'EACCES') {
        return { success: false, error: `Cannot save file: ${(/** @type {ErrorMessageReadView} */ (e)).code === 'EBUSY' ? 'the destination file is open or locked' : 'permission denied'}. Please close the file and try again.` }
      }
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })

  // -- Detailed Reports PDF Export ---------------------------------------------
  ipcMain.handle('reports:exportDetailedPDF', /** @param {import('electron').IpcMainInvokeEvent} event @param {DetailedReportExportPayload} payload */ async (event, payload = {}) => {
    await requireCapability('reports.view')
    const win = BrowserWindow.fromWebContents(event.sender)
    const {
      startDate = '',
      endDate = '',
      currency = 'P',
      lodgeName = '',
      companyName = '',
      outletLabel = '',
      reportType = 'bookings'
    } = payload || {}
    if (!startDate || !endDate) return { success: false, error: 'Date range is required.' }
    const period = `${startDate}-to-${endDate}`
    const result = await showSaveDialogForWindow(win, {
      title: 'Save Detailed Report as PDF',
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: `${reportType}-report`, period, extension: 'pdf' }),
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (result.canceled || !result.filePath) return { success: false, canceled: true }
    try {
      const data = await db.loadDetailedReportData(state.lodgeId, startDate, endDate, outletLabel)
      const reconciliation = db.computeReconciliation(data)
      const sym = currency || 'P'
      const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
      const generatedAt = new Date().toLocaleString()

      // For tabs that need additional data, load it from existing report functions
      /** @type {DetailedReportSupplementalData} */
      let extraData = {}
      /** @type {Array<{section: string, message: unknown}>} */
      const supplementalFailures = []
      if (reportType === 'bookings') {
        try {
          const [revenueData, occupancyData, profitData] = await Promise.all([
            db.getRevenueReport(startDate, endDate),
            db.getOccupancyReport(startDate, endDate),
            db.getRoomProfitabilityReport(startDate, endDate)
          ])
          extraData = { revenue: revenueData || null, occupancy: occupancyData || [], profitability: profitData || [] }
        } catch (error) {
          supplementalFailures.push({ section: 'bookings', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      } else if (reportType === 'expenses') {
        try {
          const [expenses, maintenanceRows] = await Promise.all([
            db.getExpenses(startDate, endDate, outletLabel || 'all'),
            db.getMaintenanceRowsForPeriod(startDate, endDate)
          ])
          requireCompleteReportRead(expenses, 'Expense source', { rows: true, amountKeys: ['amount'] })
          requireCompleteReportRead(maintenanceRows, 'Maintenance cost source', { rows: true, amountKeys: ['total_cost'] })
          extraData = { expenses: expenses || [], maintenanceRows: maintenanceRows || [] }
        } catch (error) {
          supplementalFailures.push({ section: 'expenses', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      } else if (reportType === 'pos') {
        try {
          const [posOrders, posRevenue] = await Promise.all([
            db.getPosOrders(startDate, endDate, outletLabel || null),
            db.getPosRevenueSummary(startDate, endDate, outletLabel || 'all')
          ])
          if (posOrders?._complete !== true || posOrders?._source !== 'server' || posRevenue?.complete !== true || posRevenue?.financial_truth !== 'server_confirmed') throw new Error('POS order source is not server-certified and complete.')
          extraData = { posOrders: posOrders || [], posRevenue: posRevenue || null }
        } catch (error) {
          supplementalFailures.push({ section: 'pos', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      } else if (reportType === 'costs') {
        try {
          const [invPurchases, supPurchases] = await Promise.all([
            db.getAllInventoryPurchases(),
            db.getAllSupplyPurchases()
          ])
          const invFiltered = /** @type {DetailedReportPurchaseDateReadView[]} */ (invPurchases || []).filter((p) => p.date >= startDate && p.date <= endDate)
          const supFiltered = /** @type {DetailedReportPurchaseDateReadView[]} */ (supPurchases || []).filter((p) => p.date >= startDate && p.date <= endDate)
          requireCompleteReportRead(invPurchases, 'Inventory purchase source', { rows: true, amountKeys: ['total_cost'] })
          requireCompleteReportRead(supPurchases, 'Supply purchase source', { rows: true, amountKeys: ['total_cost'] })
          extraData = { inventoryPurchases: invFiltered, supplyPurchases: supFiltered }
        } catch (error) {
          supplementalFailures.push({ section: 'costs', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      } else if (reportType === 'pl') {
        try {
          const profitLoss = await db.getProfitLoss(startDate, endDate)
          extraData = { profitLoss: profitLoss || null }
        } catch (error) {
          supplementalFailures.push({ section: 'pl', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      } else if (reportType === 'prepayments') {
        try {
          const credits = await db.getCustomerCreditSummary(null, 500, 0)
          extraData = { credits: credits || [] }
        } catch (error) {
          supplementalFailures.push({ section: 'prepayments', message: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || String(error) })
        }
      }

      if (supplementalFailures.length > 0) {
        throw new Error(`Detailed PDF export is incomplete: ${supplementalFailures.map((failure) => `${failure.section}: ${failure.message}`).join('; ')}`)
      }

      const html = buildDetailedReportPdfHtml({
        lodgeName: resolvedLodge,
        companyName,
        reportType,
        startDate,
        endDate,
        currency: sym,
        generatedAt,
        data,
        reconciliation,
        outletLabel,
        extraData
      })

      const pdfBuffer = await renderHtmlToPdfBuffer(html, {
        pageSize: 'A4',
        landscape: true,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: '<div style="width:100%;font-size:8px;color:#64748b;text-align:center">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })

      fs.mkdirSync(dirname(result.filePath), { recursive: true })
      fs.writeFileSync(result.filePath, pdfBuffer)
      if (!fs.existsSync(result.filePath) || fs.statSync(result.filePath).size === 0) {
        throw new Error('PDF was not written successfully')
      }
      const outputHash = crypto.createHash('sha256').update(fs.readFileSync(result.filePath)).digest('hex')
      return { success: true, filePath: result.filePath, reconciliationStatus: reconciliation.reconciliationStatus, outputHash, exportManifest: data.exportManifest }
    } catch (e) {
      // Preserve the original raw filesystem/export error field reads.
      if ((/** @type {ErrorMessageReadView} */ (e)).code === 'EBUSY' || (/** @type {ErrorMessageReadView} */ (e)).code === 'EACCES') {
        return { success: false, error: `Cannot save PDF: ${(/** @type {ErrorMessageReadView} */ (e)).code === 'EBUSY' ? 'the destination file is open or locked' : 'permission denied'}. Please close the file and try again.` }
      }
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message }
    }
  })

  // -- Full Data Export -------------------------------------------------------
  // Generic local workbook writer: the renderer supplies rows it already read
  // from the local authority, and the operator chooses the file. No cloud data.
  ipcMain.handle('data:writeWorkbook', /** @param {import('electron').IpcMainInvokeEvent} _ @param {{fileName?: string, sheetName?: string, rows?: unknown[]}} [request] */ async (_, request = {}) => {
    try {
      const rows = Array.isArray(request?.rows) ? request.rows : []
      if (rows.length === 0 || rows.length > 100_000) throw new Error('There is nothing to export.')
      if (rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('The export rows are invalid.')
      const fileName = typeof request?.fileName === 'string' && /^[A-Za-z0-9._-]{1,120}\.xlsx$/.test(request.fileName) ? request.fileName : 'export.xlsx'
      const sheetName = (typeof request?.sheetName === 'string' ? request.sheetName : 'Export').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Export'
      const selection = await dialog.showSaveDialog({ defaultPath: fileName, filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }] })
      if (selection.canceled || !selection.filePath) return { success: false, canceled: true }
      const workbook = XLSX.utils.book_new()
      // Writer-side formula guard: formula-leading text cells are written as
      // text for every caller of this generic writer, not just Reports.
      const safeRows = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, escapeSpreadsheetCell(value)])))
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(safeRows), sheetName)
      XLSX.writeFile(workbook, selection.filePath)
      return { success: true, filePath: selection.filePath }
    } catch (exportError) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (exportError)).message }
    }
  })

  // Trusted local sales-report export: the renderer only approves a
  // selection (scope + snapshot + ids + count). Main checks the signed-in
  // local session's report-read (pos.reports) and export.manage
  // capabilities, rebuilds the exact rows from a fresh certified read,
  // refuses stale snapshots, and writes only after the save picker.
  ipcMain.handle('data:writeSalesReportExport', async (event, /** @type {unknown} */ request = {}) => {
    try {
      /** @typedef {{authority_mode?: unknown, session_active?: unknown, session?: {business_id?: unknown, outlet_id?: unknown, device_id?: unknown, staff?: {id?: unknown, role?: unknown, capabilities?: unknown}}|null}} LocalBarStatusForSalesExport */
      const statusOf = () => /** @type {LocalBarStatusForSalesExport|null} */ (barLocalRuntime?.status() ?? null)
      const boundaryOf = (/** @type {LocalBarStatusForSalesExport|null} */ status) => ({
        capabilities: Array.isArray(status?.session?.staff?.capabilities)
          ? /** @type {string[]} */ (status.session.staff.capabilities)
          : [],
        scope: {
          business_id: String(status?.session?.business_id || ''),
          outlet_id: String(status?.session?.outlet_id || ''),
          device_id: String(status?.session?.device_id || ''),
          actor_staff_id: String(status?.session?.staff?.id || ''),
          role: String(status?.session?.staff?.role || ''),
        },
      })
      const sameExportScope = (/** @type {Record<string, string>} */ left, /** @type {Record<string, string>} */ right) =>
        ['business_id', 'outlet_id', 'device_id', 'actor_staff_id'].every((field) => left[field] === right[field])
        && (!left.role || !right.role || left.role === right.role)
      const initialStatus = statusOf()
      if (!barLocalRuntime || initialStatus?.authority_mode !== 'bar_local' || initialStatus?.session_active !== true || !initialStatus?.session) {
        throw new Error('Sign in to the local Bar before exporting its sales report.')
      }
      const boundary = boundaryOf(initialStatus)
      const validated = validateReportExportRequest(request, boundary)
      const model = await loadCertifiedLocalSalesReport(
        (name, filters) => barLocalRuntime.query(name, filters),
        { from: validated.from, to: validated.to },
      )
      if (!sameExportScope(boundary.scope, /** @type {Record<string, string>} */ (model.scope))) {
        throw new Error('The signed-in Bar, outlet or operator changed. Nothing was exported — refresh the report under the current sign-in.')
      }
      if (model.snapshot_watermark !== validated.snapshot_watermark) {
        return { success: false, stale: true, error: 'This report snapshot is stale — sales changed since it was loaded. Nothing was exported; refresh the report and export again.' }
      }
      const modelIds = model.rows.map((row) => String(row.id))
      const modelIdSet = new Set(modelIds)
      const selectedIds = new Set(validated.ids)
      if (validated.ids.some((id) => !modelIdSet.has(id))
        || (!validated.subset && selectedIds.size !== modelIdSet.size)) {
        throw new Error('The approved selection does not match the current certified report. Nothing was exported — refresh the report and export again.')
      }
      const sourceRows = validated.subset ? model.rows.filter((row) => selectedIds.has(String(row.id))) : model.rows
      const exportRows = buildReportExportRows(sourceRows)
      const columns = ['Receipt', 'ReceiptId', 'Date', 'Table', 'Payment', 'Total', 'Tip', 'Status']
      const revalidate = async () => {
        const now = statusOf()
        if (now?.authority_mode !== 'bar_local' || now?.session_active !== true || !now?.session) return false
        const currentBoundary = boundaryOf(now)
        return currentBoundary.capabilities.includes('pos.reports')
          && currentBoundary.capabilities.includes('export.manage')
          && sameExportScope(boundary.scope, currentBoundary.scope)
      }
      const win = BrowserWindow.fromWebContents(event.sender)
      const saved = await saveFrozenReportExport({
        pickSaveDialog: async () => showSaveDialogForWindow(win, {
          title: validated.format === 'pdf' ? 'Export sales report to PDF' : 'Export sales report to Excel',
          defaultPath: `sales-history-${validated.from}-to-${validated.to}.${validated.format === 'pdf' ? 'pdf' : 'xlsx'}`,
          filters: [{ name: validated.format === 'pdf' ? 'PDF Files' : 'Excel workbook', extensions: [validated.format === 'pdf' ? 'pdf' : 'xlsx'] }],
        }),
        revalidate,
        writeExport: async (filePath) => {
          if (validated.format === 'pdf') {
            const title = validated.subset ? 'Sales history (subset)' : 'Sales history'
            const headers = columns.map((c) => `<th style="padding:8px 12px;border-bottom:2px solid #333;text-align:left;font-size:11px;color:#666;">${escapeHtml(c)}</th>`).join('')
            const bodyRows = exportRows.map((row) => `<tr>${columns.map((c) => `<td style="padding:6px 12px;border-bottom:1px solid #eee;font-size:12px;">${escapeHtml(String(row[c] ?? ''))}</td>`).join('')}</tr>`).join('')
            const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:-apple-system,sans-serif;padding:40px;color:#111;}h1{font-size:18px;margin-bottom:4px;}p.sub{font-size:12px;color:#888;margin-top:0;}table{width:100%;border-collapse:collapse;margin-top:16px;}th,td{white-space:nowrap;}</style></head><body><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(validated.label)} Generated ${escapeHtml(new Date().toLocaleString())}</p><table><thead><tr>${headers}</tr></thead><tbody>${bodyRows}</tbody></table></body></html>`
            const printWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
            try {
              await printWin.loadURL(`data:text/html,${encodeURIComponent(html)}`)
              const pdfData = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4' })
              fs.writeFileSync(filePath, pdfData)
            } finally {
              if (!printWin.isDestroyed()) printWin.destroy()
            }
          } else {
            const dataRows = exportRows.map((row) => columns.map((c) => escapeSpreadsheetCell(row[c] ?? '')))
            const sheetRows = validated.subset ? [[validated.label], [], columns, ...dataRows] : [columns, ...dataRows]
            const ws = XLSX.utils.aoa_to_sheet(sheetRows)
            ws['!cols'] = columns.map((c) => ({ wch: Math.max(12, c.length + 4) }))
            const workbook = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(workbook, ws, validated.subset ? 'Sales (subset)' : 'Sales')
            fs.writeFileSync(filePath, XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }))
          }
        },
      })
      if (!saved.success) return { ...saved, subset: validated.subset, certified: validated.certified }
      return { ...saved, subset: validated.subset, certified: validated.certified, snapshot_watermark: validated.snapshot_watermark, count: exportRows.length, label: validated.label }
    } catch (exportError) {
      return { success: false, error: (/** @type {ErrorMessageReadView} */ (exportError)).message }
    }
  })

  ipcMain.handle('data:exportAll', /** @param {import('electron').IpcMainInvokeEvent} event @param {FullExportOptionsExpectedData} [options] */ async (event, options = {}) => {
    await requireCapability('data.export')
    const win = BrowserWindow.fromWebContents(event.sender)
    try {
      const today = new Date().toISOString().split('T')[0]
      const normalized = normalizeExportOptions(options)
      // Settings may come from the existing cache fallback; this view only
      // describes fields read by this handler and does not validate them.
      /** @type {{property_type?: unknown, business_type?: unknown, hospitality_mode?: unknown, operating_profile?: unknown}} */
      const activeSettings = await db.getSettings().catch(() => ({}))
      const restaurantMode = ['restaurant', 'bar', 'bar_only'].includes(String(activeSettings?.property_type || activeSettings?.business_type || '').toLowerCase())
        || String(activeSettings?.hospitality_mode || activeSettings?.operating_profile || '').toLowerCase() === 'bar_only'
      if (restaurantMode && !String(normalized.preset).startsWith('restaurant_')) {
        return { success: false, error: 'This Bar/restaurant workspace can only export a restaurant-scoped preset. Choose Data & backups → Export Data and select a restaurant preset.' }
      }
      const presetLabel = String(normalized.preset || 'full').replace(/[^a-z0-9]+/gi, '-').toLowerCase()
      const rangeLabel = normalized.startDate === '2000-01-01' && normalized.endDate === '2099-12-31'
        ? 'all-dates'
        : `${normalized.startDate}-to-${normalized.endDate}`
      const privacyLabel = normalized.privacyMode ? '-redacted' : ''
      const { filePath, canceled } = await showSaveDialogForWindow(win, {
        title: 'Export All Lodge Data',
        defaultPath: `${APP_EXPORT_PREFIX}-${presetLabel}-export-${rangeLabel}-${today}${privacyLabel}.xlsx`,
        filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { canceled: true }
      const sender = event.sender
      const result = await exportAllDataWorkbookToPath(filePath, {
        ...normalized,
        onProgress: /** @param {FullExportProgress} progress */ (progress) => {
          try { sender.send('data:exportProgress', progress) } catch {}
        }
      })
      if (result?.success) {
        try {
          await db.recordRestaurantSetupEvidence({
            evidence_key: 'data_export',
            details: { preset: normalized.preset, start_date: normalized.startDate, end_date: normalized.endDate }
          })
        } catch (evidenceError) {
          console.warn('[SETUP READINESS] Export succeeded but setup evidence could not be recorded:', (/** @type {ErrorMessageReadView | null | undefined} */ (evidenceError))?.message || evidenceError)
        }
      }
      return result
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // Show check-in/check-out reminders shortly after startup
  setTimeout(async () => {
    try {
      const { checkins_today, checkouts_today, checkins_tomorrow } = await db.getTodayActivity()
      if (checkins_today.length > 0) {
        new Notification({
          title: 'ðŸ•ï¸ Check-ins Today',
          body: `${checkins_today.length} guest${checkins_today.length > 1 ? 's' : ''} checking in today.`
        }).show()
      }
      if (checkouts_today.length > 0) {
        new Notification({
          title: 'ðŸ•ï¸ Check-outs Today',
          body: `${checkouts_today.length} guest${checkouts_today.length > 1 ? 's' : ''} checking out today.`
        }).show()
      }
      if (checkins_tomorrow.length > 0) {
        new Notification({
          title: 'ðŸ•ï¸ Tomorrow\'s Arrivals',
          body: `${checkins_tomorrow.length} guest${checkins_tomorrow.length > 1 ? 's' : ''} arriving tomorrow.`
        }).show()
      }
    } catch (e) {
      console.error('Notification error:', e)
    }
  }, 4000)

  // -- Activity Log ----------------------------------------------------------
  ipcMain.handle('activity:getAll', async () => {
    try { await requireCapability('settings.view'); return await db.getActivityLog() }
    catch { return [] }
  })
  ipcMain.handle('activity:clear', async () => {
    try { await requireCapability('sync.manage'); db.clearActivityLog(); return { success: true } }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Backups ---------------------------------------------------------------
  ipcMain.handle('backup:getInfo', async () => {
    try { await requireCapability('system.health'); return await db.getBackupInfo() }
    catch { return { backups: [], backupDir: null } }
  })

  // -- Tiered Prepayments advanced workspace -------------------------------
  // These handlers are online/server-authoritative only. Capability checks
  // here are a UI boundary; each RPC repeats lodge, actor, package, and PWA
  // enforcement so direct IPC callers cannot bypass the contract.
  ipcMain.handle('prepayments:getPortfolio', async (_, asOf) => {
    try { await requireCapability('prepayments.reconcile'); return await db.getPrepaymentPortfolio(asOf || null) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:getAging', async (_, asOf) => {
    try { await requireCapability('prepayments.age'); return await db.getPrepaymentAging(asOf || null) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:getReconciliation', async (_, startAt, endAt) => {
    try { await requireCapability('prepayments.reconcile'); return await db.getPrepaymentReconciliation(startAt, endAt) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:getMatchingSuggestions', async (_, limit) => {
    try { await requireCapability('prepayments.match'); return await db.getPrepaymentMatchingSuggestions(limit) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:getConfig', async () => {
    try { await requireCapability('prepayments.age'); return await db.getPrepaymentConfig() }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:setConfig', async (_, payload) => {
    try { await requireCapability('prepayments.configure'); requireStablePrepaymentOperation(payload, 'configuration'); return await db.setPrepaymentConfig(payload || {}) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('prepayments:export', async (event, startAt, endAt) => {
    try {
      await requireCapability('prepayments.export')
      const serverResult = /** @type {PrepaymentExportResponseExpectedData | null | undefined} */ (await db.exportPrepayments(startAt || null, endAt || null))
      if (serverResult?.success === false) return serverResult
      const entries = Array.isArray(serverResult?.data?.entries) ? serverResult.data.entries : []
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showSaveDialogForWindow(win, {
        title: 'Export Guest Deposits ledger',
        defaultPath: `${APP_EXPORT_PREFIX}-prepayments-${formatFilenameStamp()}.csv`,
        filters: [{ name: 'CSV Files', extensions: ['csv'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory']
      })
      if (result.canceled || !result.filePath) {
        return { success: false, canceled: true, fileName: null, rowCount: entries.length }
      }
      const filePath = result.filePath.toLowerCase().endsWith('.csv') ? result.filePath : `${result.filePath}.csv`
      const csvBytes = Buffer.from(buildPrepaymentExportCsv(entries), 'utf8')
      fs.writeFileSync(filePath, csvBytes)
      const artifactSha256 = crypto.createHash('sha256').update(csvBytes).digest('hex')
      let audit
      try {
        audit = await db.recordPrepaymentExportAudit({
          artifactSha256,
          fileName: basename(filePath),
          rowCount: entries.length,
          startAt: startAt || null,
          endAt: endAt || null
        })
      } catch (auditError) {
        return {
          success: false,
          canceled: false,
          fileWritten: true,
          auditRecorded: false,
          fileName: basename(filePath),
          filePath,
          rowCount: entries.length,
          error: `Export was written but authoritative audit recording failed. Keep the file and reconnect before treating it as audit-confirmed. ${(/** @type {ErrorMessageReadView | null | undefined} */ (auditError))?.message || ''}`.trim()
        }
      }
      return {
        success: true,
        canceled: false,
        fileName: basename(filePath),
        filePath,
        rowCount: entries.length,
        source: 'customer_credit_ledger',
        financialCertified: serverResult?.data?.financial_certified === true,
        auditRecorded: audit?.success === true,
        artifactSha256
      }
    } catch (e) {
      return { success: false, canceled: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Guest Deposits export could not be saved.' }
    }
  })
  // Recovery and verification results are metadata-only at the renderer
  // boundary. The protected main process may briefly hold decrypted rows, but
  // no row-bearing field is allowed to cross IPC, including nested rehearsal
  // or verification objects.
  const RECOVERY_IPC_DATA_KEYS = new Set([
    'payload', 'tables', 'sanitizedTables', 'remappedTables', 'decryptedTables',
    'decryptedRows', 'rawRows', 'rows', 'passphrase', 'passphrase_hash'
  ])
  /** The verification producer constructs these outer keys before this recursive sanitizer; nested persisted/server values remain unknown. This is an expected producer view, not validation. @typedef {{success: unknown, operation_id: unknown, recovery_lodge_id: unknown, server_checks: unknown, server: unknown, local_supplemental: unknown}} StarterRecoveryVerificationIpcExpectedView */
  /** @param {unknown} value @returns {unknown} */
  const stripRecoveryIpcData = (value) => {
    if (Array.isArray(value)) return value.map(stripRecoveryIpcData)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !RECOVERY_IPC_DATA_KEYS.has(key))
        .map(([key, nested]) => [key, stripRecoveryIpcData(nested)])
    )
  }
  /** @param {unknown} payload The renderer IPC value remains unvalidated; this helper only preserves the existing object spread behavior. */
  const stripRendererLodgeScope = (payload) => {
    const source = payload && typeof payload === 'object' ? /** @type {Record<string, unknown>} */ (payload) : {}
    const { lodge_id: _lodgeId, lodgeId: _camelLodgeId, ...safePayload } = source
    return safePayload
  }

  ipcMain.handle('backup:starterExport', async (event, options = {}) => {
    try {
      await requireCapability('backup.starter_export')
      if (BUILD_PRODUCT_ID === 'hospitality-pos') {
        throw new Error('Starter backup is available only in LodgingOS and HotelOS.')
      }
      await requireCommercialFeature(
        'starter_backup',
        'Starter backup is not included in the current commercial package.'
      )
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showSaveDialogForWindow(win, {
        // Starter core-data backup is retained as the internal compatibility label.
        title: 'Save Core data recovery export',
        defaultPath: `tsa-bonno-core-data-recovery-${formatFilenameStamp()}.tbbackup`,
        filters: [{ name: 'Tsa Bonno recovery package', extensions: ['tbbackup'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory']
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      const filePath = result.filePath.toLowerCase().endsWith('.tbbackup') ? result.filePath : `${result.filePath}.tbbackup`
      const passphrase = typeof options?.passphrase === 'string' ? options.passphrase : ''
      const backup = await db.writeStarterBackupToPath(filePath, { passphrase, appVersion: app.getVersion() })
      const historyPath = join(app.getPath('userData'), 'starter-backup-history.json')
      let historyEntry = null
      let reminder = null
      let historyRecorded = true
      try {
        historyEntry = db.recordStarterBackupHistory(historyPath, backup)
        reminder = db.getStarterBackupReminder(historyPath, { lodgeId: backup.lodgeId })
      } catch (historyError) {
        historyRecorded = false
        console.warn('[Starter recovery export] local history could not be recorded:', (/** @type {ErrorMessageReadView|null|undefined} */ (historyError))?.message || 'unknown error')
      }
      try {
        await db.recordStarterArtifactAudit({
          action: 'starter_backup_created',
          artifactId: backup.sha256,
          metadata: {
            schema: backup.manifest?.format || 'tsa-bonno-starter-backup-package/v2',
            bytes: backup.bytes,
            complete: backup.complete,
            counts: backup.counts,
            encrypted: backup.encrypted === true
          }
        })
      } catch (auditError) {
        return stripRecoveryIpcData({ ...backup, success: false, fileWritten: true, auditRecorded: false, historyRecorded, historyEntry, reminder, error: `Backup was written but authoritative audit recording failed. Keep the file and reconnect before treating it as audit-confirmed. ${(/** @type {ErrorMessageReadView|null|undefined} */ (auditError))?.message || ''}`.trim() })
      }
      return stripRecoveryIpcData({ ...backup, auditRecorded: true, historyRecorded, historyEntry, reminder })
    } catch (e) {
      return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Starter backup could not be created. No success is claimed.' }
    }
  })
  ipcMain.handle('backup:starterHistory', async () => {
    try {
      await requireCapability('backup.starter_export')
      await requireCommercialFeature('starter_backup', 'Core data recovery exports are not included in the current commercial package.')
      const historyPath = join(app.getPath('userData'), 'starter-backup-history.json')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      return { success: true, ...db.getStarterBackupReminder(historyPath, { lodgeId }) }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Core data recovery export history is unavailable.' } }
  })
  ipcMain.handle('backup:starterVerify', async (_, options = {}) => {
    try {
      await requireCapability('backup.starter_export')
      await requireCommercialFeature('starter_backup', 'Core data recovery exports are not included in the current commercial package.')
      const destination = String(options?.destination || '').trim()
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      const verification = db.verifyStarterBackupAtPath(destination, { passphrase: typeof options?.passphrase === 'string' ? options.passphrase : '', expectedLodgeId: lodgeId })
      if (!verification?.success) return stripRecoveryIpcData(verification)
      return stripRecoveryIpcData(verification)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Core data recovery export verification is unavailable.' } }
  })
  ipcMain.handle('backup:starterOpenFolder', async (_, options = {}) => {
    try {
      await requireCapability('backup.starter_export')
      await requireCommercialFeature('starter_backup', 'Core data recovery exports are not included in the current commercial package.')
      const historyPath = join(app.getPath('userData'), 'starter-backup-history.json')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      const history = db.getStarterBackupHistory(historyPath, { lodgeId })
      const requestedDestination = String(options?.destination || '').trim()
      const selected = requestedDestination
        ? history.find((entry) => resolve(entry.destination) === resolve(requestedDestination))
        : history[0]
      const destination = selected?.destination
      if (!destination) return { success: false, error: 'Create a core data recovery export first so its folder can be opened.' }
      const openError = await shell.openPath(dirname(destination))
      if (openError) return { success: false, error: `Could not open the recovery export folder. ${openError}`.trim() }
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Could not open the recovery export folder.' } }
  })
  ipcMain.handle('backup:starterCopy', async (event, options = {}) => {
    try {
      await requireCapability('backup.starter_export')
      await requireCommercialFeature('starter_backup', 'Core data recovery exports are not included in the current commercial package.')
      const source = String(options?.destination || '').trim()
      const passphrase = typeof options?.passphrase === 'string' ? options.passphrase : ''
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      /**
       * `verifyStarterBackupAtPath` returns this failure shape for invalid paths or
       * failed package validation, and its success DTO only after package
       * validation. This expected result view does not validate an arbitrary IPC
       * or JSON value.
       * @typedef {{success: false, error: string} | {success: true, packageSha256: string, encrypted: boolean, complete: boolean, counts: Record<string, number>}} StarterBackupCopyVerificationExpectedData
       */
      const verification = /** @type {StarterBackupCopyVerificationExpectedData} */ (db.verifyStarterBackupAtPath(source, { passphrase, expectedLodgeId: lodgeId }))
      if (!verification.success) return stripRecoveryIpcData(verification)
      const win = BrowserWindow.fromWebContents(event.sender)
      const targetResult = await showSaveDialogForWindow(win, { title: 'Save another copy of this recovery export', defaultPath: `tsa-bonno-core-data-recovery-copy-${formatFilenameStamp()}.tbbackup`, filters: [{ name: 'Tsa Bonno recovery package', extensions: ['tbbackup'] }], properties: ['showOverwriteConfirmation', 'createDirectory'] })
      if (targetResult.canceled || !targetResult.filePath) return { success: false, canceled: true }
      const target = targetResult.filePath.toLowerCase().endsWith('.tbbackup') ? targetResult.filePath : `${targetResult.filePath}.tbbackup`
      if (resolve(source) === resolve(target)) return { success: false, error: 'Choose a different destination for the additional copy.' }
      const sourceBytes = fs.readFileSync(source)
      db.writeStarterBackupPackageBytes(target, sourceBytes)
      const copied = { success: true, destination: target, fileName: basename(target), bytes: sourceBytes.length, sha256: verification.packageSha256, encrypted: verification.encrypted === true, complete: verification.complete === true, counts: verification.counts }
      const historyPath = join(app.getPath('userData'), 'starter-backup-history.json')
      db.recordStarterBackupHistory(historyPath, { ...copied, lodgeId, at: new Date().toISOString() })
      return copied
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'The recovery export copy could not be saved.' } }
  })
  ipcMain.handle('backup:starterRestoreRehearsal', async (_, options = {}) => {
    try {
      await requireCapability('backup.starter_export')
      await requireCommercialFeature('starter_backup', 'Core data recovery exports are not included in the current commercial package.')
      const historyPath = join(app.getPath('userData'), 'starter-backup-history.json')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      const latest = db.getStarterBackupHistory(historyPath, { lodgeId })[0]
      const destination = String(options?.destination || latest?.destination || '').trim()
      const rehearsalRoot = join(app.getPath('userData'), 'starter-restore-rehearsals')
      const rehearsal = await db.createStarterRestoreRehearsal(destination, rehearsalRoot, { passphrase: typeof options?.passphrase === 'string' ? options.passphrase : '', expectedLodgeId: lodgeId })
      return stripRecoveryIpcData(rehearsal)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView|null|undefined} */ (e))?.message || 'Disposable restore rehearsal is unavailable.' } }
  })
  // --- Recovery workspace: Begin → Stage → Seal → Preview → Approve → Execute → Verify → Discard
  // Support-only, disposable-only. Decryption and validation run in the
  // protected main process; the passphrase never reaches Supabase/PostgreSQL
  // and service-role credentials never ship to the renderer. A recovery is
  // successful only when the disposable server-side restore is confirmed;
  // local rehearsal evidence is never presented as a completed restore.
  // Live-lodge replacement remains blocked.
  ipcMain.handle('backup:recoveryBegin', async (_, payload = {}) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const lodgeId = assertCommandCentralTarget(String(payload?.lodge_id || payload?.lodgeId || ''))
      const op = db.beginStarterRecoveryOperation({ operation_id: payload?.operation_id || payload?.operationId, lodge_id: lodgeId, lodgeId, reason: payload?.reason, ticket_ref: payload?.ticket_ref || payload?.ticketRef })
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery operation could not be started. Command Central support capability is required.' } }
  })
  ipcMain.handle('backup:recoveryChoosePackage', async (event) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showOpenDialogForWindow(win, {
        title: 'Choose Customer Recovery Backup',
        properties: ['openFile'],
        filters: [{ name: 'Tsa Bonno Backup', extensions: ['tbbackup'] }]
      })
      if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true }
      return { success: true, path: result.filePaths[0], fileName: basename(result.filePaths[0]) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'The recovery package could not be selected.' } }
  })
  ipcMain.handle('backup:recoveryStage', async (_, payload = {}) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const op = db.stageStarterRecoveryPackage(String(payload?.operation_id || payload?.operationId || ''), String(payload?.source_path || payload?.sourcePath || payload?.destination || ''), { passphrase: typeof payload?.passphrase === 'string' ? payload.passphrase : '' })
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery package could not be staged.' } }
  })
  ipcMain.handle('backup:recoverySeal', async (_, payload = {}) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const op = db.sealAndValidateStarterRecovery(String(payload?.operation_id || payload?.operationId || ''), { passphrase: typeof payload?.passphrase === 'string' ? payload.passphrase : '' })
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery package could not be sealed.' } }
  })
  ipcMain.handle('backup:recoveryPreview', async (_, operationId) => {
    try {
      // Preview advances the recovery state and appends an audit event; treat
      // it as a sensitive recovery mutation even though it returns metadata.
      requireFreshCommandCentralReauth()
      assertMasterAdmin(db.getCurrentUser?.())
      await requireCapability('command_central.recovery.manage')
      const preview = db.previewStarterRecovery(String(operationId || ''))
      // Strip any PII tables before crossing IPC — metadata only.
      return { success: true, preview: stripRecoveryIpcData(preview) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery preview is unavailable.' } }
  })
  ipcMain.handle('backup:recoveryApprove', async (_, payload = {}) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const op = db.approveStarterRecovery(String(payload?.operation_id || payload?.operationId || ''), { reason: payload?.reason, ticket_ref: payload?.ticket_ref || payload?.ticketRef })
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery operation could not be approved.' } }
  })
  ipcMain.handle('backup:recoveryExecute', async (_, payload = {}) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const op = await db.executeStarterRecovery(String(payload?.operation_id || payload?.operationId || ''), { passphrase: typeof payload?.passphrase === 'string' ? payload.passphrase : '' })
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery execution failed.' } }
  })
  ipcMain.handle('backup:recoveryDiscard', async (_, operationId) => {
    try {
      requireFreshCommandCentralReauth()
      await requireCapability('command_central.recovery.manage')
      const op = db.discardStarterRecoveryOperation(String(operationId || ''))
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery operation could not be discarded.' } }
  })
  ipcMain.handle('backup:recoveryGet', async (_, operationId) => {
    try {
      assertMasterAdmin(db.getCurrentUser?.())
      await requireCapability('command_central.recovery.manage')
      const op = db.getStarterRecoveryOperation(String(operationId || ''))
      return { success: true, operation: stripRecoveryIpcData(op) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery operation not found.' } }
  })
  ipcMain.handle('backup:recoveryList', async () => {
    try {
      assertMasterAdmin(db.getCurrentUser?.())
      await requireCapability('command_central.recovery.manage')
      const ops = db.listStarterRecoveryOperations().map((op) => stripRecoveryIpcData(op))
      return { success: true, operations: ops }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery operations could not be listed.' } }
  })
  ipcMain.handle('backup:recoveryVerify', async (_, operationId) => {
    try {
      // Verification persists the server result and may move the operation
      // back to approved/verified, so it requires the same fresh unlock as
      // the other recovery state transitions.
      requireFreshCommandCentralReauth()
      assertMasterAdmin(db.getCurrentUser?.())
      await requireCapability('command_central.recovery.manage')
      const result = await db.verifyStarterRecoveryOperation(String(operationId || ''))
      // Ensure report tables are not leaked; report already contains only counts/hashes.
      return { success: true, .../** @type {StarterRecoveryVerificationIpcExpectedView} */ (stripRecoveryIpcData(result)) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Recovery verification failed.' } }
  })
  // The user session and sanitized active profile expose the same expected
  // lodge UUID here. Restored user fields may come from persisted JSON; this
  // view does not validate or coerce them.
  /** @typedef {string|null} BackupAutomationLodgeScopeExpectedView */

  // --- Automation: weekly encrypted Starter backup (customer-owned, opt-in)
  ipcMain.handle('backup:automationStatus', async () => {
    try {
      await requireCapability('backup.starter_automation')
      await requireCommercialFeature('starter_backup_automation', 'Weekly backup automation is not included in the current commercial package.')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      return db.getStarterBackupAutomationStatus(/** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Automation status is unavailable.' } }
  })
  ipcMain.handle('backup:automationConfigure', async (_, payload = {}) => {
    try {
      await requireCapability('backup.starter_automation')
      await requireCommercialFeature('starter_backup_automation', 'Weekly backup automation is not included in the current commercial package.')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      const result = db.configureStarterBackupAutomation({ ...stripRendererLodgeScope(payload), lodge_id: /** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId) })
      return result
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Automation could not be configured.' } }
  })
  ipcMain.handle('backup:automationDisable', async () => {
    try {
      await requireCapability('backup.starter_automation')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      return db.disableStarterBackupAutomation(/** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Automation could not be disabled.' } }
  })
  ipcMain.handle('backup:automationSnooze', async () => {
    try {
      await requireCapability('backup.starter_automation')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      return db.snoozeStarterBackupAutomation(/** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Automation snooze failed.' } }
  })
  ipcMain.handle('backup:automationClearSnooze', async () => {
    try {
      await requireCapability('backup.starter_automation')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      return db.clearStarterBackupAutomationSnooze(/** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Automation snooze could not be cleared.' } }
  })
  ipcMain.handle('backup:automationRunNow', async (_, payload = {}) => {
    try {
      await requireCapability('backup.starter_automation')
      await requireCommercialFeature('starter_backup_automation', 'Weekly backup automation is not included in the current commercial package.')
      const lodgeId = db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
      /** The callee passes lodgeId to resolveLodgeId(candidate), which accepts unknown and preserves its existing null-as-absent coercion. Keep the actual nullable value and the other declared option fields unchanged at this IPC boundary. */
      const result = await (/** @type {(options: Omit<Parameters<typeof db.runStarterBackupAutomationOnce>[0], 'lodgeId'> & {lodgeId: BackupAutomationLodgeScopeExpectedView}) => ReturnType<typeof db.runStarterBackupAutomationOnce>} */ (db.runStarterBackupAutomationOnce))({ ...stripRendererLodgeScope(payload), lodgeId: /** @type {BackupAutomationLodgeScopeExpectedView} */ (lodgeId) })
      return result
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Scheduled backup could not be run.' } }
  })
  // --- Bar trading recovery backups (queues, journals, tabs, cash-ups, drafts) ---
  // Renderer-owned durable draft state seam: POS windows answer a collect
  // request with their localStorage records. A missing or timed-out answer
  // marks the archive incomplete instead of silently claiming full coverage.
  const pendingTradingStateRequests = new Map()
  function collectRendererTradingState(timeoutMs = 4000) {
    const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed())
    if (windows.length === 0) return Promise.resolve(null)
    return new Promise((resolveRequest) => {
      const requestId = `trading-state-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
      let settled = false
      /** @param {unknown} value */
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        pendingTradingStateRequests.delete(requestId)
        resolveRequest(value)
      }
      const timer = setTimeout(() => finish(null), timeoutMs)
      pendingTradingStateRequests.set(requestId, { resolve: finish, senderIds: new Set(windows.map((win) => win.webContents.id)) })
      for (const win of windows) {
        try { win.webContents.send('pos:tradingBackup:collectRendererState', requestId) } catch {}
      }
    })
  }
  ipcMain.handle('pos:tradingBackup:rendererStateReply', async (event, requestId, payload = null) => {
    const entry = pendingTradingStateRequests.get(String(requestId || ''))
    if (!entry || !entry.senderIds.has(event.sender.id)) return { success: false }
    let value = null
    try {
      if (payload && typeof payload === 'object' && JSON.stringify(payload).length <= 2_000_000) value = payload
    } catch {}
    entry.resolve(value)
    return { success: true }
  })
  /** Thrown values are read as before; this expected view does not validate or normalize them. */
  /** @typedef {{message?: unknown}} TradingBackupCaughtValueExpectedData */
  /** Successful results are produced after validateBarTradingPackage verifies the package fields and hashes. */
  /** @typedef {{success: true, fileName: string, bytes: number, destination: string, packageSha256: string, snapshot: Record<string, unknown> & {lodge_id?: unknown, captured_at?: unknown, complete?: unknown, warnings?: unknown}, complete: boolean, warnings: unknown[]}} TradingPackageVerificationSuccessExpectedData */
  // The current-user/profile snapshots expose the lodge UUID used by the
  // existing backup scope. Restored fields may come from persisted JSON; this
  // expected view does not validate or coerce that value.
  const resolveTradingLodgeId = () => /** @type {BackupAutomationLodgeScopeExpectedView} */ (
    db.getCurrentUser?.()?.lodge_id || db.getActiveProfile?.()?.lodge_id || null
  )
  /**
   * The helper returns only these concrete results; the exact nonempty error variants let the existing truthiness checks narrow without adding validation.
   * @typedef {{path: string, error?: never} | {error: 'No Bar trading recovery target is configured yet. Set up the scheduled recovery backup first.' | 'Choose a recovery package inside the configured recovery target folder.', path?: never}} TradingPackagePathResolutionExpectedResult
   */
  /**
   * @param {unknown} filePath
   * @returns {TradingPackagePathResolutionExpectedResult}
   */
  function resolveConfiguredTradingPackagePath(filePath) {
    const targetDir = readBarTradingBackupAutomationTargetForHealth()
    if (!targetDir) return { error: 'No Bar trading recovery target is configured yet. Set up the scheduled recovery backup first.' }
    const resolved = resolve(String(filePath || '').trim())
    const relative = relativePath(resolve(targetDir), resolved)
    if (!resolved || !resolved.toLowerCase().endsWith('.tbtrading') || !relative || relative.startsWith('..') || isAbsolute(relative)) {
      return { error: 'Choose a recovery package inside the configured recovery target folder.' }
    }
    return { path: resolved }
  }
  ipcMain.handle('pos:tradingBackup:getStatus', async () => {
    try {
      await requireCapability('pos.manage')
      return getBarTradingBackupAutomationStatus(resolveTradingLodgeId())
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery backup status is unavailable.' } }
  })
  ipcMain.handle('pos:tradingBackup:configure', async (_, payload = {}) => {
    try {
      await requireCapability('pos.manage')
      return configureBarTradingBackupAutomation({ ...stripRendererLodgeScope(payload), lodge_id: resolveTradingLodgeId() })
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery backup automation could not be configured.' } }
  })
  ipcMain.handle('pos:tradingBackup:disable', async () => {
    try {
      await requireCapability('pos.manage')
      return disableBarTradingBackupAutomation(resolveTradingLodgeId())
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery backup automation could not be disabled.' } }
  })
  ipcMain.handle('pos:tradingBackup:snooze', async () => {
    try {
      await requireCapability('pos.manage')
      return snoozeBarTradingBackupAutomation(resolveTradingLodgeId())
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery backup snooze failed.' } }
  })
  ipcMain.handle('pos:tradingBackup:clearSnooze', async () => {
    try {
      await requireCapability('pos.manage')
      return clearBarTradingBackupAutomationSnooze(resolveTradingLodgeId())
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery backup snooze could not be cleared.' } }
  })
  ipcMain.handle('pos:tradingBackup:runNow', async () => {
    try {
      await requireCapability('pos.manage')
      return await runBarTradingBackupAutomationOnce({
        force: true,
        lodgeId: resolveTradingLodgeId(),
        appVersion: app.getVersion(),
        dependencies: { collectRendererState: () => collectRendererTradingState(4000) }
      })
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'The recovery backup could not be run.' } }
  })
  ipcMain.handle('pos:tradingBackup:listPackages', async () => {
    try {
      await requireCapability('pos.manage')
      const targetDir = readBarTradingBackupAutomationTargetForHealth()
      if (!targetDir) return { success: false, error: 'No Bar trading recovery target is configured yet.' }
      return { success: true, target_dir: targetDir, packages: listBarTradingPackages(targetDir, { lodgeId: resolveTradingLodgeId() }) }
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'Recovery packages could not be listed.' } }
  })
  ipcMain.handle('pos:tradingBackup:verifyPackage', async (_, payload = {}) => {
    try {
      await requireCapability('pos.manage')
      const allowed = resolveConfiguredTradingPackagePath(payload.file_path || payload.filePath)
      if (allowed.error) return { success: false, error: allowed.error }
      const verification = verifyBarTradingPackageAtPath(allowed.path, { passphrase: String(payload.passphrase || ''), expectedLodgeId: resolveTradingLodgeId() })
      if (!verification.success) return { success: false, error: verification.error || 'The recovery package could not be verified.' }
      // The local verifier's success branch follows package validation; this
      // view narrows its emitted result and does not validate extra IPC data.
      const verified = /** @type {TradingPackageVerificationSuccessExpectedData} */ (verification)
      return {
        success: true,
        fileName: verified.fileName,
        bytes: verified.bytes,
        destination: verified.destination,
        package_sha256: verified.packageSha256,
        lodge_id: verified.snapshot?.lodge_id || null,
        captured_at: verified.snapshot?.captured_at || null,
        complete: verified.snapshot?.complete === true,
        warnings: verified.snapshot?.warnings || []
      }
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'The recovery package could not be verified.' } }
  })
  ipcMain.handle('pos:tradingBackup:stageRestore', async (_, payload = {}) => {
    try {
      await requireCapability('pos.manage')
      const lodgeId = resolveTradingLodgeId()
      const allowed = resolveConfiguredTradingPackagePath(payload.file_path || payload.filePath)
      if (allowed.error) return { success: false, error: allowed.error }
      return stageBarTradingRestore(allowed.path, {
        passphrase: String(payload.passphrase || ''),
        operationId: String(payload.operation_id || payload.operationId || '').trim(),
        targetRoot: getBarTradingRestoreStagingRoot(lodgeId),
        liveCacheDir: state.cacheDir,
        expectedLodgeId: lodgeId,
        replaceExisting: payload.replace_existing === true || payload.replaceExisting === true
      })
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'The restore could not be staged.' } }
  })
  ipcMain.handle('pos:tradingBackup:activateRestore', async (_, payload = {}) => {
    try {
      await requireCapability('pos.manage')
      const lodgeId = resolveTradingLodgeId()
      const operationId = String(payload.operation_id || payload.operationId || '').trim()
      if (!operationId) return { success: false, error: 'Choose a staged restore to activate.' }
      if (payload.authorized !== true) return { success: false, error: 'Explicit authorization is required to activate a staged Bar trading restore.' }
      const confirmLodgeId = String(payload.confirm_lodge_id || payload.confirmLodgeId || '').trim()
      if (!lodgeId || confirmLodgeId !== String(lodgeId)) return { success: false, error: 'Type the active lodge id to confirm the restore scope.' }
      if (state.isOnline === true) return { success: false, error: 'Activate the restore while the terminal is offline so the running app cannot write over the restored stores. Disconnect the network/Supabase connection, wait for offline mode, then activate again.' }
      return activateStagedBarTradingRestore(operationId, {
        authorized: true,
        confirmLodgeId,
        targetRoot: getBarTradingRestoreStagingRoot(lodgeId),
        liveCacheDir: state.cacheDir
      })
    } catch (e) { return { success: false, error: (/** @type {TradingBackupCaughtValueExpectedData|null|undefined} */ (e))?.message || 'The staged restore could not be activated.' } }
  })
  ipcMain.handle('backup:chooseTargetFolder', async (event) => {
    try {
      await requireCapability('backup.manage')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showOpenDialogForWindow(win, {
        title: 'Choose Managed Backup Folder',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true }
      return { success: true, path: result.filePaths[0] }
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:savePolicy', async (_, updates) => {
    try {
      await requireCapability('backup.manage')
      return { success: true, policy: db.saveManagedBackupPolicy(updates || {}) }
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:runManagedNow', async () => {
    try {
      await requireCapability('backup.manage')
      return await runManagedBackupPolicy(true)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:createManual', async () => {
    try {
      await requireCapability('backup.manage')
      return await db.createManualBackup()
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:verify', async (_, name) => {
    try {
      await requireCapability('backup.manage')
      return db.verifyLocalBackup(name)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:previewRestore', async (_, name) => {
    try {
      await requireCapability('backup.manage')
      return db.previewLocalBackupRestore(name)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:createRestoreRehearsal', async (_, name) => {
    try {
      await requireCapability('backup.manage')
      return db.createRestoreRehearsalPackage(name)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('backup:openFolder', async () => {
    const info = db.getBackupInfo()
    if (info.backupDir) {
      const fs2 = fs
      if (!fs2.existsSync(info.backupDir)) fs2.mkdirSync(info.backupDir, { recursive: true })
      await shell.openPath(info.backupDir)
    }
    return { success: true }
  })
  ipcMain.handle('backup:openManagedFolder', async () => {
    const policy = db.getManagedBackupPolicy?.()
    if (policy?.target_dir) {
      const fs2 = fs
      if (!fs2.existsSync(policy.target_dir)) fs2.mkdirSync(policy.target_dir, { recursive: true })
      await shell.openPath(policy.target_dir)
    }
    return { success: true }
  })

  // -- Booking Charges (Folio) -----------------------------------------------
  ipcMain.handle('charges:getByBooking', async (_, bookingId) => {
    try {
      await requireCapability('bookings.view')
      await assertResourceBelongsToCurrentLodge('Booking', bookingId, db.getBookingById)
      return await db.getBookingCharges(bookingId)
    }
    catch { return [] }
  })
  ipcMain.handle('charges:add', async (_, bookingId, data) => {
    try {
      requireRole('receptionist', 'manager', 'admin', 'super_admin')
      await assertResourceBelongsToCurrentLodge('Booking', bookingId, db.getBookingById)
      return await db.addBookingCharge(bookingId, data)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('charges:delete', async (_, id, reason) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await assertResourceBelongsToCurrentLodge('Charge', id, db.getBookingChargeById)
      return await db.deleteBookingCharge(id, reason)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })

  // -- Rate Overrides (Seasonal Pricing) ------------------------------------
  ipcMain.handle('rateOverrides:getAll', async () => {
    try { await requireCapability('rooms.manage'); return await db.getRateOverrides() }
    catch { return [] }
  })
  ipcMain.handle('rateOverrides:create', async (_, data) => {
    try {
      try { requireRole('manager', 'admin', 'super_admin') } catch { throw new Error('Only managers and admins can create rate overrides. Please ask a manager or admin to do this.') }
      return await db.createRateOverride(data)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('rateOverrides:update', async (_, id, data) => {
    try {
      try { requireRole('manager', 'admin', 'super_admin') } catch { throw new Error('Only managers and admins can edit rate overrides. Please ask a manager or admin to do this.') }
      await assertResourceBelongsToCurrentLodge('Rate override', id, db.getRateOverrideById)
      return await db.updateRateOverride(id, data)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('rateOverrides:delete', async (_, id) => {
    try {
      try { requireRole('manager', 'admin', 'super_admin') } catch { throw new Error('Only managers and admins can delete rate overrides. Please ask a manager or admin to do this.') }
      await assertResourceBelongsToCurrentLodge('Rate override', id, db.getRateOverrideById)
      return await db.deleteRateOverride(id)
    } catch (e) { return { success: false, error: /** @type {IpcCaughtErrorExpectedView} */ (e).message } }
  })
  ipcMain.handle('rateOverrides:getApplicable', async (_, roomId, checkIn, checkOut) =>
    db.getApplicableRate(roomId, checkIn, checkOut)
  )

  // -- Expenses --------------------------------------------------------------
  ipcMain.handle('expenses:getAll', async (_, start, end, outletId) => {
    try { await requireCapability('expenses.view'); return await db.getExpenses(start, end, outletId) }
    catch (e) {
      console.error('expenses:getAll failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load expenses')
    }
  })
  ipcMain.handle('expenses:create', async (_, data) => {
    try {
      await requireCapability('expenses.manage')
      return await db.createExpense(data)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:update', async (_, id, data) => {
    try {
      await requireCapability('expenses.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.updateExpense(id, data)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:delete', async (_, id, operationId) => {
    try {
      await requireCapability('expenses.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.deleteExpense(id, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('backup:chooseStarterAutomationFolder', async (event) => {
    try {
      await requireCapability('backup.starter_automation')
      await requireCommercialFeature('starter_backup_automation', 'Weekly backup automation is not included in the current commercial package.')
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showOpenDialogForWindow(win, {
        title: 'Choose Weekly Backup Folder',
        properties: ['openDirectory']
      })
      if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true }
      return { success: true, path: result.filePaths[0] }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Backup folder could not be selected.' } }
  })
  ipcMain.handle('reports:basicSummary', async (_, rangeDays = 1) => {
    try {
      await requireCapability('reports.basic_view')
      return await db.getStarterBasicReport(rangeDays)
    } catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load Starter basic report') }
  })
  ipcMain.handle('reports:basicSavePDF', async (event, payload = {}) => {
    try {
      await requireCapability('reports.basic_view')
      await assertBasicReportPage(event.sender)
      const rangeDays = Number(payload?.rangeDays)
      if (![1, 7, 30].includes(rangeDays)) return { success: false, error: 'Choose a 1, 7, or 30-day report period before saving.' }
      // The originating window is an existing caller assumption, not runtime validation.
      const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
      const result = await showSaveDialogForWindow(win, {
        title: 'Save Starter Basic Report as PDF',
        defaultPath: buildReportExportFilename({
          prefix: APP_EXPORT_PREFIX,
          reportTitle: 'starter-basic-report',
          period: `${rangeDays}-day`,
          extension: 'pdf'
        }),
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      const pdfBuffer = await printWebContentsToPdfSafely(win.webContents, {
        pageSize: 'A4',
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 40 })
      fs.writeFileSync(result.filePath, pdfBuffer)
      if (!fs.existsSync(result.filePath) || fs.statSync(result.filePath).size === 0) {
        throw new Error('The PDF was not written successfully.')
      }
      const size = fs.statSync(result.filePath).size
      const fileHash = crypto.createHash('sha256').update(pdfBuffer).digest('hex')
      try {
        await db.recordStarterArtifactAudit({
          action: 'starter_report_pdf_saved',
          artifactId: fileHash,
          metadata: { range_days: rangeDays, bytes: size, file_name: basename(result.filePath) }
        })
      } catch (auditError) {
        return { success: false, fileName: basename(result.filePath), size, fileWritten: true, auditRecorded: false, error: `Report PDF was written but authoritative audit recording failed. Keep the file and reconnect before treating it as audit-confirmed. ${(/** @type {ErrorMessageReadView | null | undefined} */ (auditError))?.message || ''}`.trim() }
      }
      return { success: true, fileName: basename(result.filePath), size, sha256: fileHash, auditRecorded: true }
    } catch (e) {
      if ((/** @type {ErrorMessageReadView | null | undefined} */ (e))?.code === 'EBUSY' || (/** @type {ErrorMessageReadView | null | undefined} */ (e))?.code === 'EACCES') {
        return { success: false, error: 'The selected PDF destination is unavailable. Close the file or choose another destination.' }
      }
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Starter Basic Report PDF could not be saved.' }
    }
  })
  ipcMain.handle('reports:basicPrint', async (event, payload = {}) => {
    try {
      await requireCapability('reports.basic_view')
      await assertBasicReportPage(event.sender)
      const operationId = String(payload?.operationId || '').trim()
      if (!STARTER_PRINT_OPERATION_ID_PATTERN.test(operationId)) {
        return { success: false, auditRecorded: false, error: 'A valid print operation ID is required. Refresh the report and try again.' }
      }
      // The originating window is an existing caller assumption, not runtime validation.
      const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
      const printResult = await printWebContentsSafely(win.webContents, {
        silent: false,
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 40 })
      if (printResult?.success === false) return { ...printResult, auditRecorded: false }
      if (printResult?.success !== false) {
        try {
          await db.recordStarterArtifactAudit({
            action: 'starter_report_printed',
            artifactId: `print-${operationId}`,
            metadata: { surface: 'desktop-basic-report', operation_id: operationId }
          })
        } catch (auditError) {
          return { success: false, printed: true, auditRecorded: false, error: `Report was sent to the printer but authoritative audit recording failed. ${(/** @type {ErrorMessageReadView | null | undefined} */ (auditError))?.message || ''}`.trim() }
        }
      }
      return { ...printResult, auditRecorded: true }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Starter Basic Report could not be printed.' }
    }
  })
  ipcMain.handle('expenses:submit', async (_, id, payload, operationId) => {
    try {
      await requireCapability('expenses.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.submitExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:approve', async (_, id, payload, operationId) => {
    try {
      await requireCapability('accounting.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.approveExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:post', async (_, id, payload, operationId) => {
    try {
      await requireCapability('accounting.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.postExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:pay', async (_, id, payload, operationId) => {
    try {
      await requireCapability('accounting.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.payExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:void', async (_, id, payload, operationId) => {
    try {
      await requireCapability('expenses.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.voidExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })
  ipcMain.handle('expenses:reverse', async (_, id, payload, operationId) => {
    try {
      await requireCapability('accounting.manage')
      await assertResourceBelongsToCurrentLodge('Expense', id, db.getExpenseById)
      return await db.reverseExpense(id, payload || {}, operationId)
    } catch (e) { return { success: false, error: (/** @type {ErrorMessageReadView} */ (e)).message } }
  })

  // -- Maintenance -----------------------------------------------------------
  ipcMain.handle('maintenance:getAll', async () => {
    try { await requireCapability('maintenance.view'); return await db.getMaintenanceTickets() }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to load maintenance tickets') }
  })
  ipcMain.handle('maintenance:create', async (_, data) => {
    try {
      await requireCapability('maintenance.manage')
      const result = await db.createMaintenanceTicket(data)
      notifyLodge(data.lodge_id, 'ðŸ”§ New maintenance request', data.issue || data.description || 'A maintenance ticket was raised', {
        tag: `maintenance-created:${result?.id || data.id || data.issue || data.description || 'unknown'}`,
        dedupeKey: `maintenance-created:${result?.id || data.id || data.issue || data.description || 'unknown'}`,
        version: result?.id || data.id || `${data.issue || ''}:${data.description || ''}`,
        url: '/#/alerts'
      })
      return result
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('maintenance:update', async (_, id, data) => {
    try {
      await requireCapability('maintenance.manage')
      await assertResourceBelongsToCurrentLodge('Maintenance ticket', id, db.getMaintenanceTicketById)
      return await db.updateMaintenanceTicket(id, data)
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('maintenance:resolve', async (_, id, roomId) => {
    try {
      await requireCapability('maintenance.manage')
      await assertResourceBelongsToCurrentLodge('Maintenance ticket', id, db.getMaintenanceTicketById)
      return await db.resolveMaintenanceTicket(id, roomId)
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- ID Photo --------------------------------------------------------------
  ipcMain.handle('customers:updateIdPhoto', async (_, id, photo) => {
    try {
      requireRole()
      await assertResourceBelongsToCurrentLodge('Customer', id, db.getCustomerById)
      return await db.updateCustomerIdPhoto(id, photo)
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Forecast --------------------------------------------------------------
  ipcMain.handle('dashboard:forecast', async (_, days) => {
    try { await requireCapability('dashboard.view'); return await db.getForecast(days || 30) }
    catch { return null }
  })

  // -- Receipt PDF Save ------------------------------------------------------
  ipcMain.handle('receipts:savePDF', async (event, guestName) => {
    // The IPC event supplies its live sender; preserve the existing null
    // dereference behavior if Electron cannot associate a window.
    const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
    const receiptPayload = typeof guestName === 'object' && guestName !== null ? guestName : { guestName }
    const safe = (receiptPayload?.defaultFilename || receiptPayload?.guestName || 'receipt').replace(/[^a-z0-9]/gi, '-').toLowerCase()
    const isPrepayment = receiptPayload?.documentType === 'prepayment'
    const result = await showSaveDialogForWindow(win, {
      title: isPrepayment ? 'Save Advance Payment Receipt as PDF' : 'Save Invoice as PDF',
      defaultPath: `${isPrepayment ? 'advance-payment-receipt' : 'invoice'}-${safe}.pdf`,
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (result.canceled || !result.filePath) return { success: false }
    try {
      const pdfBuffer = isPrepayment && receiptPayload.receipt
        ? await renderHtmlToPdfBuffer(
          buildPrepaymentReceiptPdfHtml(receiptPayload.receipt),
          { pageSize: 'A4', printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } },
          { minTextLength: 80 }
        )
        : await printWebContentsToPdfSafely(win.webContents, { pageSize: 'A4', printBackground: true }, { minTextLength: 20 })
      fs.writeFileSync(result.filePath, pdfBuffer)
      db.recordInvoiceDelivery({
        booking_id: receiptPayload?.bookingId || null,
        invoice_number: receiptPayload?.invoiceNumber || null,
        delivery_type: 'receipt_pdf',
        delivery_status: 'completed',
        recipient: receiptPayload?.guestName || null,
        file_path: result.filePath,
        render_version: 'receipt-v1',
        metadata: {
          customer_name: receiptPayload?.guestName || null
        }
      }).catch(() => {})
      return { success: true, filePath: result.filePath }
    } catch (e) {
      db.recordInvoiceDelivery({
        booking_id: receiptPayload?.bookingId || null,
        invoice_number: receiptPayload?.invoiceNumber || null,
        delivery_type: 'receipt_pdf',
        delivery_status: 'failed',
        recipient: receiptPayload?.guestName || null,
        file_path: result?.filePath || null,
        render_version: 'receipt-v1',
        metadata: {
          error: (/** @type {CaughtErrorExpectedData} */ (e)).message || 'Could not save PDF'
        }
      }).catch(() => {})
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('receipts:listPrinters', async (event) => {
    try {
      // The originating window is an existing caller assumption, not runtime validation.
      const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
      return await win.webContents.getPrintersAsync()
    } catch {
      return []
    }
  })
  ipcMain.handle('receipts:printCurrent', async (event, options = {}) => {
    // The IPC event supplies its live sender; preserve the existing null
    // dereference behavior if Electron cannot associate a window.
    const win = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
    if (options?.order && !options.order.receipt_number && options.order._pending_sync !== true) {
      return { success: false, error: 'Printing is blocked until the server-issued receipt number is available.' }
    }
    const hardware = normalizePosHardwareSettings(await db.getPosHardwareSettings().catch(() => ({})))
    const business = await getReceiptBusinessSettings(options?.business || {})
    if ((options?.mode === 'escpos' || hardware.receipt_print_mode === 'escpos') && options?.order) {
      const directResult = await printEscPosReceipt({
        order: options.order,
        business,
        settings: hardware,
        openDrawer: options?.openDrawer === true
      })
      await db.recordPosHardwareEvent?.('receipt_print_escpos', {
        success: directResult.success === true,
        transport: directResult.transport || null,
        target: directResult.target || null,
        error: directResult.error || null,
        order_id: options.order?.id || null,
        entity_id: options.order?.id || null
      }).catch(() => {})
      if (directResult.success || options?.fallbackToBrowser === false) return directResult
    }
    const deviceName = String(options?.deviceName || hardware.receipt_printer_name || '').trim()
    const silent = options?.silent === true && !!deviceName
    return await new Promise((resolve) => {
      printWebContentsSafely(win.webContents, {
        silent,
        deviceName: deviceName || undefined,
        printBackground: true,
        margins: { marginType: 'none' }
      }, { minTextLength: 20 }).then(resolve)
    })
  })

  // -- Quotation PDF Save ----------------------------------------------------
  // quotationId is used to reliably auto-set status='sent' in the backend
  ipcMain.handle('quotations:savePDF', async (event, quotationId, quotationNumber, customerName) => {
    // The IPC event supplies its live sender; preserve the existing null
    // dereference behavior if Electron cannot associate a window.
    const win      = /** @type {BrowserWindow} */ (BrowserWindow.fromWebContents(event.sender))
    const safeName = (customerName    || '').replace(/[^a-z0-9]/gi, '-').toLowerCase()
    const safeNum  = (quotationNumber || 'quotation').replace(/[^a-z0-9]/gi, '-').toLowerCase()
    const safe     = safeName ? `${safeNum}-${safeName}` : safeNum
    const result = await showSaveDialogForWindow(win, {
      title: 'Save Quotation as PDF',
      defaultPath: `${safe}.pdf`,
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
    })
    if (result.canceled || !result.filePath) return { success: false }
    try {
      if (quotationId) {
        await assertResourceBelongsToCurrentLodge('Quotation', quotationId, db.getQuotationById)
      }
      const pdfBuffer = await printWebContentsToPdfSafely(win.webContents, { pageSize: 'A4', printBackground: true }, { minTextLength: 20 })
      fs.writeFileSync(result.filePath, pdfBuffer)
      // Auto-mark as 'sent' in backend - more reliable than relying on frontend
      if (quotationId) {
        const previousQuotation = (await db.getAllQuotations().catch(() => [])).find((entry) => entry.id === quotationId)
        try { await db.markQuotationSent(quotationId) } catch (_) { /* non-fatal */ }
        if (String(previousQuotation?.status || '').toLowerCase() !== 'sent') {
          maybeSendQuotationEmail(quotationId, previousQuotation?.status || '').catch(() => {})
        }
      }
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // -- Quotation Duplicate ---------------------------------------------------
  ipcMain.handle('quotations:duplicate', async (_, id) => {
    try {
      await requireCapability('quotations.manage')
      await assertResourceBelongsToCurrentLodge('Quotation', id, db.getQuotationById)
      const result = await db.duplicateQuotation(id)
      return { success: true, ...result }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // -- POS --------------------------------------------------------------------
  // Successful cache/RPC data remains unknown; only the constructed failure
  // envelope has a shared shape.
  ipcMain.handle('pos:getMenuItems', /** @returns {Promise<unknown>} */ async () => {
    try {
      await requireCapability('pos.view')
      const outletFilter = db.getUserPosOutletFilter()
      return await db.getPosMenuItems(outletFilter)
    } catch (e) { return unavailablePosRead(e, 'Menu') }
  })
  // These IPC argument views follow the existing preload/DesktopApi formals.
  // Renderer values remain unvalidated at this process boundary.
  ipcMain.handle('pos:createMenuItem', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {unknown} data
   */ async (_, data) => {
    try {
      await requireCapability('pos.menu_manage')
      // This is only the domain's expected-data view; the IPC payload remains unvalidated.
      return await db.createPosMenuItem(/** @type {Parameters<typeof db.createPosMenuItem>[0]} */ (data))
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:updateMenuItem', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   * @param {unknown} data
   */ async (_, id, data) => {
    try {
      await requireCapability('pos.menu_manage')
      await assertResourceBelongsToCurrentLodge('POS menu item', id, db.getPosMenuItemById)
      // This is only the domain's expected-data view; the IPC payload remains unvalidated.
      return await db.updatePosMenuItem(id, /** @type {Parameters<typeof db.updatePosMenuItem>[1]} */ (data))
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:deleteMenuItem', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   */ async (_, id) => {
    try {
      await requireCapability('pos.menu_manage')
      await assertResourceBelongsToCurrentLodge('POS menu item', id, db.getPosMenuItemById)
      return await db.deletePosMenuItem(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  // Both POS renderer callers send the fields consumed by the existing main
  // database facade. This is an IPC expected-data view, not runtime validation.
  ipcMain.handle('pos:setBarPackTemplate', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {Parameters<typeof db.setBarPosPackTemplate>[0]} data
   */ async (_, data) => {
    try {
      await requireCapability('pos.menu_manage')
      return await db.setBarPosPackTemplate(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:getOrders', async (_, start, end) => {
    try {
      await requireCapability('pos.reports')
      const outletFilter = db.getUserPosOutletFilter()
      return await db.getPosOrders(start, end, outletFilter)
    } catch (e) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Failed to load POS orders')
    }
  })
  // The report workspace must render the same database-certified dataset as
  // its PDF/XLSX exports. A raw order list is useful for operational history,
  // but it cannot certify financial totals after it crosses process/cache
  // boundaries. Keep pending local operations visible as provisional instead
  // of letting server controls silently exclude them.
  ipcMain.handle('pos:getCertifiedReportHistory', async (_, start, end) => {
    await requireCapability('pos.reports')
    const outletFilter = db.getUserPosOutletFilter()
    try {
      const outletId = resolveCertifiedPosExportOutletId()
      const [authoritative, voidHistory, localOrders] = await Promise.all([
        loadAuthoritativePosHistoryExportDeduped({ startDate: start, endDate: end, outletId }),
        db.getPosVoidHistory(start, end, outletFilter),
        db.getPosOrders(start, end, outletFilter)
      ])
      assertCompletePosHistoryExport(authoritative.orders, voidHistory, localOrders)
      return {
        success: true,
        orders: authoritative.orders,
        source: 'server',
        complete: true,
        tender_complete: true,
        item_detail_complete: true,
        control_totals: authoritative.controls,
        report_run_id: authoritative.reportRunId,
        dataset_hash: authoritative.dataHash,
        database_cutoff_at: authoritative.databaseCutoff
      }
    } catch (error) {
      // Preserve an operational transaction list for investigation, but make
      // its financial state explicitly provisional. This is deliberately not
      // an export fallback and cannot turn cached numbers into report truth.
      // getPosOrders returns cached/server-merged rows with read metadata; the
      // fallback remains the existing empty array and no row data is validated.
      /** @type {PosHistoryLocalOrdersReadExpectedData} */
      const provisionalOrders = await db.getPosOrders(start, end, outletFilter).catch(() => [])
      return {
        success: false,
        orders: Array.isArray(provisionalOrders) ? provisionalOrders : [],
        source: provisionalOrders?._source || 'unavailable',
        complete: false,
        tender_complete: false,
        item_detail_complete: false,
        error: (/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'The server did not certify a complete POS dataset for this report.'
      }
    }
  })
  ipcMain.handle('pos:getVoidHistory', async (_, start, end) => {
    try {
      await requireCapability('pos.reports')
      const outletFilter = db.getUserPosOutletFilter()
      return await db.getPosVoidHistory(start, end, outletFilter)
    } catch (e) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Failed to load POS void history')
    }
  })
  ipcMain.handle('pos:discardLocalVoidRecord', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:discardLocalVoidRecord'>>} */ async (_, overrideId, options = {}) => {
    try {
      await requireCapability('sync.manage')
      return await db.discardLocalPosVoidRecord(overrideId, { reason: options?.reason || '' })
    } catch (e) {
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'This void record could not be discarded.' }
    }
  })
  ipcMain.handle('pos:exportHistoryExcel', async (event, /** @type {unknown} */ payload = {}) => {
    let reportRunId = null
    try {
      await requireCapability('reports.export')
      const certifiedOutletId = resolveCertifiedPosExportOutletId()
      // Electron's sender is this app window; the assertion keeps the existing
      // null pass-through behavior if Electron can no longer resolve it.
      const parentWin = /** @type {BrowserWindow | null} */ (BrowserWindow.fromWebContents(event.sender))
      // Renderer exports supply date filters; this expected view does not validate IPC data.
      const start = (/** @type {PosHistoryExportFilterExpectedData} */ (payload)).start || ''
      const end = (/** @type {PosHistoryExportFilterExpectedData} */ (payload)).end || ''
      const period = start && end ? `${start}-to-${end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(parentWin, {
        title: 'Export POS History to Excel',
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'pos-history', period, extension: 'xlsx' }),
        filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { success: false }

       const outletFilter = db.getUserPosOutletFilter()
       const outletId = certifiedOutletId
       let includeWaste = true
       try { await requireCapability('inventory.view') } catch { includeWaste = false }
       const [authoritative, voidHistory, localOrders, settings, movementRead] = await Promise.all([
         loadAuthoritativePosHistoryExportDeduped({ startDate: start, endDate: end, outletId }),
         db.getPosVoidHistory(start, end, outletFilter),
         db.getPosOrders(start, end, outletFilter),
         /** @type {Promise<PosHistorySettingsExpectedData>} */ (db.getSettings().catch(() => ({}))),
         db.getInventoryMovementsWithReadStatus({ start_date: start, end_date: end, limit: 500 }).catch(() => ({ rows: [], source: 'unavailable', complete: false }))
       ])
       // The authoritative loader emits its expected row projection and metadata;
       // this view does not add runtime validation to the certified response.
       const orders = /** @type {PosHistoryOrdersExpectedData} */ (authoritative.orders)
       reportRunId = authoritative.reportRunId
       assertCompletePosHistoryExport(orders, voidHistory, localOrders)
       const wasteSection = buildWasteExportSection(movementRead, includeWaste)
       const currency = settings?.currency || 'P'
      const resolvedLodge = settings?.lodge_name || settings?.company_name || APP_BRAND_NAME
      const periodLabel = start && end ? `${start} to ${end}` : 'All dates'
      const generatedAt = new Date().toLocaleString()
       const summary = getPosHistorySummary(orders || [])
       Object.assign(summary, {
         ...authoritative.controls,
         orderCount: orders.length,
         activeCount: authoritative.controls.completed_sale_count,
         voidedCount: authoritative.controls.void_count,
         grossTotal: authoritative.controls.gross_sales,
         discountTotal: authoritative.controls.discounts,
         taxTotal: authoritative.controls.tax,
         tipTotal: authoritative.controls.tips,
         netTotal: authoritative.controls.net_recorded_sales,
         returnTotal: authoritative.controls.returns,
         returnCount: authoritative.controls.return_count,
         cancelledCount: authoritative.controls.cancelled_count,
         paymentTotals: authoritative.controls.tender_totals
       })
       const dataHash = authoritative.dataHash

      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        [`${resolvedLodge} - POS History`],
        ...buildWorkbookMetaRows({
          lodgeName: settings?.lodge_name || resolvedLodge,
          companyName: settings?.company_name || '',
          periodLabel,
          generatedAt
        }),
        ['Report run', reportRunId],
        ['Dataset hash', dataHash],
        ['Completeness', 'COMPLETE'],
        ['Source', 'server-authoritative; no pending or cached financial rows'],
        ['Metric', 'Value'],
        ['Orders', summary.orderCount],
        ['Active Orders', summary.activeCount],
        ['Voided Orders', summary.voidedCount],
        [`Gross Total (${currency})`, Number(summary.grossTotal).toFixed(2)],
        [`Discounts (${currency})`, Number(summary.discountTotal).toFixed(2)],
        [`Tax/VAT (${currency})`, Number(summary.taxTotal).toFixed(2)],
        [`Tips (${currency})`, Number(summary.tipTotal).toFixed(2)],
        [`Net Total (${currency})`, Number(summary.netTotal).toFixed(2)],
        [],
        ['Payment Method', `Amount (${currency})`],
        ...Object.entries(summary.paymentTotals).map(([method, amount]) => [method, Number(amount).toFixed(2)])
      ]), 'Summary')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((orders || []).map((order) => ({
        'Order ID': order.id || '',
        'Receipt Number': order.receipt_number || '',
        'Business Date': order.business_date || '',
        'Created At': order.created_at || '',
        'Classification': order.classification || '',
        'Transaction Type': order.transaction_type || '',
        'Original Order ID': order.original_order_id || '',
        'Shift ID': order.shift_id || '',
        'Customer': getPosOrderCustomer(order),
        'Room ID': order.room_id || '',
        'Booking ID': order.booking_id || '',
        'Outlet': getPosOrderOutletName(order),
        'Service Mode': order.service_mode || '',
        'Table': order.table_name || order.tab_name || '',
        'Cashier': order.cashier_name || '',
        'Waiter': order.waiter_name || '',
        'Payment Method': order.payment_method || '',
        'Status': order.status || '',
        'Sync State': getPosOrderSyncState(order),
        [`Gross (${currency})`]: Number(order.gross_total || order.total || 0),
        [`Discount (${currency})`]: Number(order.discount_total || 0),
        [`Tax/VAT (${currency})`]: Number(order.tax_total || 0),
        [`Tip (${currency})`]: Number(order.tip_total || 0),
        [`Total (${currency})`]: Number(order.total || 0),
        'Notes': order.notes || ''
      }))), 'Orders')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((orders || []).flatMap((order) => (
        getPosOrderItems(order).map((item) => ({
          'Order ID': order.id || '',
          'Business Date': order.business_date || '',
          'Created At': order.created_at || '',
          'Classification': order.classification || '',
          'Outlet': getPosOrderOutletName(order),
          'Customer': getPosOrderCustomer(order),
          'Item': item.item_name || item.name || '',
          'Quantity': Number(item.quantity || 0),
          [`Unit Price (${currency})`]: Number(item.unit_price || item.price || 0),
           [`Gross (${currency})`]: getRecordedPosItemAmount(item),
          [`Discount (${currency})`]: Number(item.discount_allocated ?? item.discount ?? 0),
          [`Tax (${currency})`]: Number(item.tax_allocated ?? item.tax ?? 0),
           [`Net (${currency})`]: getRecordedPosItemAmount(item, ['net_subtotal', 'net', 'subtotal']),
          [`Cost (${currency})`]: Number(item.cost_snapshot ?? item.cost ?? item.total_cost ?? 0),
          'Notes': item.item_notes || ''
        }))
      ))), 'Item Lines')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((orders || []).flatMap((order) => (
        getPosOrderPayments(order).map((payment) => ({
          'Order ID': order.id || '',
          'Business Date': order.business_date || '',
          'Created At': order.created_at || '',
          'Classification': order.classification || '',
          'Outlet': getPosOrderOutletName(order),
          'Customer': getPosOrderCustomer(order),
          'Method': payment.method || order.payment_method || '',
          'Tender ID': payment.tender_id || payment.id || '',
          'Tender Index': Number(payment.tender_index ?? 0),
          [`Amount (${currency})`]: Number(payment.amount || 0),
          'Reference': payment.reference || payment.approval_code || ''
        }))
      ))), 'Payments')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((voidHistory || []).map((row) => ({
        'Void ID': row.id || '',
        'Order ID': row.order_id || '',
        'Created At': row.created_at || '',
        'Outlet ID': row.outlet_id || '',
        'Requested By': row.requested_by || '',
        'Approved By': row.approver_name || row.approved_by || '',
        'Reason': row.reason || ''
      }))), 'Voids')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Waste (quantities only, no cost values)'],
        ['Status', wasteSection.status],
        [],
        ['Item', 'Unit', 'Quantity Wasted', 'Top Reason', 'Entries'],
        ...wasteSection.items.map((row) => [row.label, row.unit, row.quantity, row.topReason, row.entries])
      ]), 'Waste Summary')

      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Waste Detail (quantities only, no cost values)'],
        ['Status', wasteSection.status],
        [],
        ['Date', 'Item', 'Unit', 'Quantity', 'Reason', 'Note'],
        ...wasteSection.detail.map((row) => [row.date || '', row.label, row.unit, row.quantity, row.reason, row.note])
      ]), 'Waste Detail')

       const saved = writePosHistoryExcelArtifact(filePath, wb)
       const fileHash = saved.fileHash
       await db.recordReportArtifactResult({ reportRunId, artifactType: 'xlsx', filePath, fileHash, byteCount: saved.byteCount }).catch(() => {})
       return { success: true, filePath, rows: (orders || []).length, reportRunId, dataHash, fileHash }
    } catch (e) {
      if (reportRunId) await db.recordReportArtifactResult({ reportRunId, artifactType: 'xlsx', artifactError: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'POS history export failed' }).catch(() => {})
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not export POS history.' }
    }
  })
  ipcMain.handle('pos:exportHistoryPdf', async (event, /** @type {unknown} */ payload = {}) => {
    let reportRunId = null
    try {
      await requireCapability('reports.export')
      const certifiedOutletId = resolveCertifiedPosExportOutletId()
      // Keep the same expected sender-to-window mapping and null runtime behavior.
      const parentWin = /** @type {BrowserWindow | null} */ (BrowserWindow.fromWebContents(event.sender))
      // Renderer exports supply date filters; this expected view does not validate IPC data.
      const start = (/** @type {PosHistoryExportFilterExpectedData} */ (payload)).start || ''
      const end = (/** @type {PosHistoryExportFilterExpectedData} */ (payload)).end || ''
      const period = start && end ? `${start}-to-${end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(parentWin, {
        title: 'Export POS History as PDF',
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'pos-history', period, extension: 'pdf' }),
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
      if (canceled || !filePath) return { success: false }

       const outletFilter = db.getUserPosOutletFilter()
       const outletId = certifiedOutletId
       let includeWastePdf = true
       try { await requireCapability('inventory.view') } catch { includeWastePdf = false }
       const [authoritative, voidHistory, localOrders, settings, movementReadPdf] = await Promise.all([
         loadAuthoritativePosHistoryExportDeduped({ startDate: start, endDate: end, outletId }),
         db.getPosVoidHistory(start, end, outletFilter),
         db.getPosOrders(start, end, outletFilter),
         /** @type {Promise<PosHistorySettingsExpectedData>} */ (db.getSettings().catch(() => ({}))),
         db.getInventoryMovementsWithReadStatus({ start_date: start, end_date: end, limit: 500 }).catch(() => ({ rows: [], source: 'unavailable', complete: false }))
       ])
       // The authoritative loader emits its expected row projection and metadata;
       // this view does not add runtime validation to the certified response.
       const orders = /** @type {PosHistoryOrdersExpectedData} */ (authoritative.orders)
       reportRunId = authoritative.reportRunId
       assertCompletePosHistoryExport(orders, voidHistory, localOrders)
       const wasteSection = buildWasteExportSection(movementReadPdf, includeWastePdf)
       const summary = getPosHistorySummary(orders || [])
       Object.assign(summary, {
         ...authoritative.controls,
         orderCount: orders.length,
         activeCount: authoritative.controls.completed_sale_count,
         voidedCount: authoritative.controls.void_count,
         grossTotal: authoritative.controls.gross_sales,
         discountTotal: authoritative.controls.discounts,
         taxTotal: authoritative.controls.tax,
         tipTotal: authoritative.controls.tips,
         netTotal: authoritative.controls.net_recorded_sales,
         returnTotal: authoritative.controls.returns,
         returnCount: authoritative.controls.return_count,
         cancelledCount: authoritative.controls.cancelled_count,
         paymentTotals: authoritative.controls.tender_totals
       })
       const dataHash = authoritative.dataHash
      const companionFilePath = filePath.replace(/\.pdf$/i, '.json')
      const companion = writePosHistoryJsonArtifact(companionFilePath, {
        schema_version: 'pos-history-detail-v2',
        report_run_id: reportRunId,
        dataset_hash: dataHash,
        database_cutoff_at: authoritative.databaseCutoff,
        orders,
        void_history: voidHistory,
        waste_status: wasteSection.status,
        waste_summary: wasteSection.items,
        waste_detail: wasteSection.detail,
        control_totals: authoritative.controls
      })
      await db.recordReportArtifactResult({ reportRunId, artifactType: 'json', filePath: companionFilePath, fileHash: companion.fileHash, byteCount: companion.byteCount })
      const html = buildPosHistoryPdfHtml({
        reportTitle: 'POS History',
        lodgeName: settings?.lodge_name || '',
        companyName: settings?.company_name || '',
        periodLabel: start && end ? `${start} to ${end}` : 'All dates',
        generatedAt: new Date().toLocaleString(),
        currency: settings?.currency || 'P',
        orders: orders || [],
        voidHistory: voidHistory || [],
        wasteSection,
        reportRunId,
        dataHash,
        companionFilePath
      })
      const pdfBuffer = await renderHtmlToPdfBuffer(html, {
        pageSize: 'A4',
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })
       const saved = writePosHistoryPdfArtifact(filePath, pdfBuffer)
       const fileHash = saved.fileHash
       await db.recordReportArtifactResult({ reportRunId, artifactType: 'pdf', filePath, fileHash, byteCount: saved.byteCount }).catch(() => {})
       return { success: true, filePath, companionFilePath, rows: (orders || []).length, reportRunId, dataHash, fileHash }
    } catch (e) {
       if (reportRunId) await db.recordReportArtifactResult({ reportRunId, artifactType: 'pdf', artifactError: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'POS history PDF export failed' }).catch(() => {})
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not export POS history PDF.' }
    }
  })
  // Device-records exports: this terminal's saved sales for offline bars.
  // Deliberately separate from the certified pos:exportHistory* path above:
  // no server controls, no report run, no dataset hash, every figure labeled
  // UNCONFIRMED. Certified gates and writers are never touched.
  /** Expected order rows from the existing query/cache reader; this view does not validate row JSON. */
  /** @typedef {Awaited<ReturnType<typeof db.getPosOrders>>[number]} DevicePosRecordsOrderExpectedData */
  /**
   * Expected settings fields from getSettings/cache; this view does not
   * validate persisted settings. lodge_name/company_name are nullable text
   * columns in the baseline settings schema and string inputs in settings.js.
   */
  /** @typedef {Record<string, unknown> & {currency?: unknown, lodge_name?: string | null, company_name?: string | null}} DevicePosRecordsSettingsExpectedData */
  /** @typedef {{count: number, gross: number, pending: number, voids: number}} DevicePosRecordsSummary */
  /**
   * Date strings are expected from HposReports; IPC input remains unvalidated
   * and this helper preserves the caller's existing empty-string defaults.
   * @param {string} start
   * @param {string} end
   * @param {string[] | null} outletFilter
   * @returns {Promise<{orders: DevicePosRecordsOrderExpectedData[], voidHistory: unknown[], settings: DevicePosRecordsSettingsExpectedData}>}
   */
  const loadDevicePosRecords = async (start, end, outletFilter) => {
    const [orders, settings] = await Promise.all([
      db.getPosOrders(start, end, outletFilter).catch(() => []),
      db.getSettings().catch(() => ({})),
    ])
    let voidHistory = /** @type {PosHistoryVoidExpectedData[]} */ ([])
    try {
      voidHistory = await db.getPosVoidHistory(start, end, outletFilter)
    } catch {
      voidHistory = []
    }
    return {
      // Array guards and expected-data views preserve the existing behavior;
      // they do not validate individual cached or RPC rows.
      orders: Array.isArray(orders) ? /** @type {DevicePosRecordsOrderExpectedData[]} */ (orders) : [],
      voidHistory: Array.isArray(voidHistory) ? /** @type {unknown[]} */ (voidHistory) : [],
      settings: /** @type {DevicePosRecordsSettingsExpectedData} */ (settings || {}),
    }
  }
  /** @param {DevicePosRecordsOrderExpectedData[]} [orders] @param {unknown[]} [voidHistory] @returns {DevicePosRecordsSummary} */
  const deviceRecordsSummary = (orders = [], voidHistory = []) => {
    let gross = 0
    let pending = 0
    for (const order of orders) {
      const total = Number(order?.total)
      if (Number.isFinite(total)) gross += total
      if (order?._pending_sync === true) pending += 1
    }
    return { count: orders.length, gross, pending, voids: voidHistory.length }
  }
  /**
   * @param {{lodgeName: unknown, periodLabel: unknown, generatedAt: unknown, currency: unknown, orders: DevicePosRecordsOrderExpectedData[], summary: DevicePosRecordsSummary}} input
   * @returns {string}
   */
  const buildDeviceRecordsPdfHtml = ({ lodgeName, periodLabel, generatedAt, currency, orders, summary }) => {
    const rows = (orders || []).map((order) => `
      <tr>
        <td>${escapeHtml(order.receipt_number || String(order.id || '').slice(0, 8))}</td>
        <td>${escapeHtml(String(order.business_date || order.created_at || '').slice(0, 10))}</td>
        <td>${escapeHtml(order.table_name || order.tab_name || order.service_mode || 'Counter')}</td>
        <td>${escapeHtml(order.status || '')}${order._pending_sync === true ? ' (pending sync)' : ''}</td>
        <td style="text-align:right">${escapeHtml(formatReportMoney(currency, order.total))}</td>
      </tr>`).join('')
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:Arial,sans-serif;color:#222;font-size:12px}
      h1{font-size:18px;margin:0 0 4px} .meta{color:#666;margin-bottom:12px}
      .banner{border:2px dashed #a66;background:#fff6df;padding:10px;font-weight:bold;text-align:center;margin:12px 0}
      table{width:100%;border-collapse:collapse} th,td{border:1px solid #ccc;padding:6px 8px;text-align:left}
      th{background:#f2f2f2} tfoot td{font-weight:bold}
    </style></head><body>
      <h1>${escapeHtml(lodgeName)} — Device sales records</h1>
      <div class="meta">${escapeHtml(periodLabel)} · Generated ${escapeHtml(generatedAt)}</div>
      <div class="banner">UNCONFIRMED — SAVED ON THIS DEVICE ONLY. NOT SERVER-CERTIFIED. PENDING SYNC: ${summary.pending} OF ${summary.count}.</div>
      <table><thead><tr><th>Receipt</th><th>Date</th><th>Table / mode</th><th>Status</th><th style="text-align:right">Total (${escapeHtml(currency)})</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="4">Device total (unconfirmed)</td><td style="text-align:right">${escapeHtml(formatReportMoney(currency, summary.gross))}</td></tr></tfoot></table>
    </body></html>`
  }
  ipcMain.handle('pos:exportDeviceRecordsExcel', async (event, payload = {}) => {
    try {
      await requireCapability('reports.export')
      const parentWin = BrowserWindow.fromWebContents(event.sender)
      const start = payload.start || ''
      const end = payload.end || ''
      const period = start && end ? `${start}-to-${end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(parentWin, {
        title: 'Export Device Sales Records to Excel',
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'device-records-pos', period, extension: 'xlsx' }),
        filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { success: false }
      const outletFilter = db.getUserPosOutletFilter()
      const { orders, voidHistory, settings } = await loadDevicePosRecords(start, end, outletFilter)
      const currency = settings?.currency || 'P'
      const resolvedLodge = settings?.lodge_name || settings?.company_name || APP_BRAND_NAME
      const periodLabel = start && end ? `${start} to ${end}` : 'All dates'
      const summary = deviceRecordsSummary(orders, voidHistory)
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        [`${resolvedLodge} - Device Sales Records`],
        ...buildWorkbookMetaRows({
          lodgeName: settings?.lodge_name || resolvedLodge,
          companyName: settings?.company_name || '',
          periodLabel,
          generatedAt: new Date().toLocaleString()
        }),
        ['Completeness', 'UNCONFIRMED'],
        ['Source', 'device cache; not server-certified; pending rows included'],
        ['Records', summary.count],
        ['Pending sync', summary.pending],
        ['Recorded voids', summary.voids],
        [`Device total (${currency}, unconfirmed)`, Number(summary.gross).toFixed(2)],
      ]), 'Summary')
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((orders || []).map((order) => ({
        'Receipt': order.receipt_number || String(order.id || '').slice(0, 8),
        'Business Date': String(order.business_date || order.created_at || '').slice(0, 10),
        'Table / Mode': order.table_name || order.tab_name || order.service_mode || 'Counter',
        'Status': `${order.status || ''}${order._pending_sync === true ? ' (pending sync)' : ''}`,
        [`Total (${currency}, unconfirmed)`]: Number(order.total || 0).toFixed(2),
        'Tender': Array.isArray(order.payment_breakdown) ? order.payment_breakdown.map((tender) => `${tender.method || tender.type || ''}:${tender.amount ?? ''}`).join(' · ') : '',
      }))), 'Records')
      const saved = writePosHistoryExcelArtifact(filePath, wb)
      return { success: true, filePath, rows: orders.length, unconfirmed: true, fileHash: saved.fileHash }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not export device records.' }
    }
  })
  ipcMain.handle('pos:exportDeviceRecordsPdf', async (event, payload = {}) => {
    try {
      await requireCapability('reports.export')
      const parentWin = BrowserWindow.fromWebContents(event.sender)
      const start = payload.start || ''
      const end = payload.end || ''
      const period = start && end ? `${start}-to-${end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(parentWin, {
        title: 'Export Device Sales Records as PDF',
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'device-records-pos', period, extension: 'pdf' }),
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
      if (canceled || !filePath) return { success: false }
      const outletFilter = db.getUserPosOutletFilter()
      const { orders, settings } = await loadDevicePosRecords(start, end, outletFilter)
      const currency = settings?.currency || 'P'
      const summary = deviceRecordsSummary(orders, [])
      const html = buildDeviceRecordsPdfHtml({
        lodgeName: settings?.lodge_name || settings?.company_name || APP_BRAND_NAME,
        periodLabel: start && end ? `${start} to ${end}` : 'All dates',
        generatedAt: new Date().toLocaleString(),
        currency,
        orders,
        summary
      })
      const pdfBuffer = await renderHtmlToPdfBuffer(html, {
        pageSize: 'A4',
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })
      const saved = writePosHistoryPdfArtifact(filePath, pdfBuffer)
      return { success: true, filePath, rows: orders.length, unconfirmed: true, fileHash: saved.fileHash }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not export device records.' }
    }
  })
  ipcMain.handle('pos:exportDailyCloseSummaryPdf', async (event, payload = {}) => {    let reportRunId = null
    try {
      await requireCapability('reports.export')
      const date = String(payload.date || '').trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { success: false, error: 'A valid business date is required.' }
      const outletId = resolveCertifiedPosExportOutletId()
      const outletFilter = db.getUserPosOutletFilter()
      const [authoritative, voidHistory, localOrders, settings] = await Promise.all([
        loadAuthoritativePosHistoryExportDeduped({ startDate: date, endDate: date, outletId }),
        db.getPosVoidHistory(date, date, outletFilter),
        db.getPosOrders(date, date, outletFilter),
        /** @type {Promise<DevicePosRecordsSettingsExpectedData>} */ (db.getSettings().catch(() => ({})))
      ])
      assertCompletePosHistoryExport(authoritative.orders, voidHistory, localOrders)
      reportRunId = authoritative.reportRunId
      const parentWin = BrowserWindow.fromWebContents(event.sender)
      const wantsPrint = payload.print === true
      let filePath = null
      if (!wantsPrint) {
        const result = await showSaveDialogForWindow(parentWin, {
          title: 'Save certified daily-close summary',
          defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: 'daily-close-summary', period: date, extension: 'pdf' }),
          filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
        })
        if (result.canceled || !result.filePath) return { success: false }
        filePath = result.filePath
      }
      const html = buildDailyCloseSummaryPdfHtml({ lodgeName: settings?.lodge_name || '', companyName: settings?.company_name || '', date, currency: settings?.currency || 'P', controls: authoritative.controls, reportRunId, dataHash: authoritative.dataHash })
      if (wantsPrint) {
        const printWindow = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false } })
        try {
          await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
          const result = await printWebContentsSafely(printWindow.webContents, { silent: false, printBackground: true }, { minTextLength: 20 })
          if (!result?.success) throw new Error(result?.error || 'Daily-close summary print failed.')
        } finally { if (!printWindow.isDestroyed()) printWindow.destroy() }
        return { success: true, printed: true, reportRunId, dataHash: authoritative.dataHash }
      }
      const pdfBuffer = await renderHtmlToPdfBuffer(html, { pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } }, { minTextLength: 20 })
      // Non-print exports reach the artifact writer only after the save-dialog branch
      // returned for a canceled or missing path; the print branch returned above.
      const saved = writePosHistoryPdfArtifact(/** @type {string} */ (filePath), pdfBuffer)
      await db.recordReportArtifactResult({ reportRunId, artifactType: 'pdf', filePath, fileHash: saved.fileHash, byteCount: saved.byteCount })
      return { success: true, filePath, reportRunId, dataHash: authoritative.dataHash, fileHash: saved.fileHash }
    } catch (error) {
      if (reportRunId) await db.recordReportArtifactResult({ reportRunId, artifactType: 'pdf', artifactError: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Daily-close summary failed' }).catch(() => {})
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not create the certified daily-close summary.' }
    }
  })
  /**
   * Offline success is { success:true, id, offline:true, provisional:true,
   * receipt_number, order } (and an optional tab_close_warning); it represents
   * queued provisional work. Online success is the create_pos_order_v3 RPC
   * result unchanged, optionally spread with till_session for shared shift mode;
   * its fields are not JSON-validated. Outlet/till/
   * tab guard failures and caught errors return { success:false, error }, with
   * till errors preserving their code. The RPC result is not JSON-validated.
   */
  ipcMain.handle('pos:createOrder', /** @returns {Promise<PosCreateOrderIpcResult>} */ async (event, data) => {
    try {
      await requireCapability('pos.manage')
      // Enforce outlet access - cashier/supervisor can only create orders for their assigned outlets
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      const tillContext = await getSharedTillActionContext(event, data || {})
      if (tillContext.shared && tillContext.error) {
        return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      }
      if (String(data?.service_mode || '').toLowerCase() === 'tab' || data?.tab_id || data?.tab_name) {
        const tabProofError = await getBarOfflineTabProofError(event)
        if (tabProofError) return tabProofError
      }
      await enforceBarTenderEntitlements(data || {})
      if (data?.booking_id) await assertResourceBelongsToCurrentLodge('Booking', data.booking_id, db.getBookingById)
      if (data?.room_id) await assertResourceBelongsToCurrentLodge('Room', data.room_id, db.getRoomById)
      // The IPC payload remains unvalidated here. This call-site view follows
      // the concrete domain input contract without changing the forwarded value.
      const result = await db.createPosOrder(/** @type {Parameters<typeof db.createPosOrder>[0]} */ (buildAuthoritativeTillPayload(data, tillContext, 'order')))
      if (result?.success && tillContext.shared && (tillContext.session?.mode || tillContext.policy?.mode) === TILL_OPERATOR_MODES.STRICT) {
        sharedTillOperatorSessions.consumeStrict(event?.sender?.id)
      }
      return result?.success && tillContext.shared && tillContext.session?.mode === TILL_OPERATOR_MODES.SHIFT
        ? { ...result, till_session: tillContext.session }
        : result
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:getPendingPosSubmitAttempt', async () => {
    try {
      await requireCapability('pos.view')
      const user = getCurrentUserOrRestore()
      return await db.getPendingPosSubmitAttempt({ lodgeId: db.getActiveProfile?.()?.lodge_id || null, userId: user?.id || null })
    } catch (e) {
      return { success: false, code: (/** @type {ErrorMessageReadView | null | undefined} */ (e))?.code || 'pos_submit_recovery_unavailable', error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'POS sale recovery is unavailable. Do not create a new sale.' }
    }
  })
  ipcMain.handle('pos:saveBarProductWithPacks', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {unknown} data
   */ async (_, data) => {
    try {
      await requireCapability('pos.menu_manage')
      // IPC data remains unvalidated; preserve the exact value at this boundary.
      return await db.saveBarPosProductWithPacks(/** @type {Parameters<typeof db.saveBarPosProductWithPacks>[0]} */ (data))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:saveBarProductWithStock', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {unknown} data
   */ async (_, data) => {
    try {
      // The unified wizard writes both catalog sides: both capabilities.
      await requireCapability('pos.menu_manage')
      await requireCapability('inventory.manage')
      // IPC data remains unvalidated; preserve the exact value at this boundary.
      return await db.saveBarProductWithStock(/** @type {Parameters<typeof db.saveBarProductWithStock>[0]} */ (data))
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:retryProductRequest', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} operationKey
   */ async (_, operationKey) => {
    try {
      await requireCapability('pos.menu_manage')
      await requireCapability('inventory.manage')
      return await db.retryProductRequest(operationKey)
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:discardProductRequest', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} operationKey
   */ async (_, operationKey) => {
    try {
      await requireCapability('pos.menu_manage')
      await requireCapability('inventory.manage')
      return await db.discardProductRequest(operationKey)
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:getProductRequestStatus', async () => {
    try {
      await requireCapability('pos.view')
      return { success: true, requests: await db.getProductRequestStatus() }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:getMenuStockReadiness', async () => {
    // Readable by base Till users without recipe rights: outcome only.
    try {
      await requireCapability('pos.view')
      return await db.getMenuStockReadiness()
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:getUnconfirmedPosUsage', async () => {
    // Unsent sales on this computer (own queue + other-till mesh imports).
    // Counts only, no prices or identities: safe for base Till users.
    try {
      await requireCapability('pos.view')
      return { success: true, ...(await db.getUnconfirmedPosUsage()) }
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('catalog:processPendingPublications', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {unknown} outletIds
   */ async (_, outletIds) => {
    try {
      await requireCapability('pos.manage')
      return await db.processPendingPublicationJobs(Array.isArray(outletIds) ? outletIds : [])
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:voidOrder', async (_, id) => {
    try {
      await requireCapability('pos.void')
      await assertResourceBelongsToCurrentLodge('POS order', id, db.getPosOrderById)
      return await db.voidPosOrder(id)
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message } }
  })
  ipcMain.handle('pos:approveVoidWithPin', async (_, data) => {
    try {
      await requireCapability('pos.view')
      return await db.approvePosVoidWithPin(data)
    } catch (e) {
      console.error('pos:approveVoidWithPin failed:', e)
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message }
    }
  })
  ipcMain.handle('pos:approveDiscountWithPin', async (_, data) => {
    try {
      await requireCapability('pos.view')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      return await db.approvePosDiscountWithPin(data)
    } catch (e) {
      console.error('pos:approveDiscountWithPin failed:', e)
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message }
    }
  })
  ipcMain.handle('pos:createPartialReturnWithPin', async (_, data) => {
    try {
      await requireCapability('pos.view')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      return await db.createPosPartialReturnWithPin(data)
    } catch (e) {
      console.error('pos:createPartialReturnWithPin failed:', e)
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message }
    }
  })
  ipcMain.handle('pos:getCashupSummary', async (_, filters) => {
    try {
      await requireCapability('pos.view')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && filters?.outlet_id && !outletFilter.includes(filters.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      return await db.getPosCashupSummary({ ...(filters || {}), outlet_filter: outletFilter })
    } catch (e) {
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message }
    }
  })
  ipcMain.handle('pos:getCashups', async (_, limit, filters) => {
    try {
      await requireCapability('pos.view')
      return await db.getPosCashups(limit, db.getUserPosOutletFilter(), filters || {})
    } catch (e) { return unavailablePosRead(e, 'Cash-up history') }
  })
  ipcMain.handle('pos:createCashup', async (_, data) => {
    try {
      await requireCapability('pos.cashup')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      return await db.createPosCashupSession({ ...(data || {}), outlet_filter: outletFilter })
    } catch (e) {
      return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e)).message }
    }
  })
  // ErrorMessageReadView models the raw `.message` reads in these IPC catches; it neither validates nor coerces thrown values.
  ipcMain.handle('pos:getTabs', async (_, filters) => {
    try {
      await requireCapability('pos.view')
      const requested = filters && typeof filters === 'object' ? { ...filters } : {}
      const user = db.getCurrentUser?.()
      if (isPosOutletScopedRole(user?.role)) {
        const outletFilter = db.getUserPosOutletFilter()
        if (!Array.isArray(outletFilter) || outletFilter.length === 0) {
          throw new Error('Assign this POS operator to an outlet before loading open checks.')
        }
        const requestedOutlet = requested.outletId || requested.outlet_id || null
        if (requestedOutlet && !outletFilter.includes(requestedOutlet)) {
          throw new Error('Access denied: this operator is not assigned to that outlet.')
        }
        const outletId = requestedOutlet || outletFilter[0]
        requested.outletId = outletId
        requested.outlet_id = outletId
      }
      return await db.getPosTabs(requested)
    }
    catch (e) { return unavailablePosRead(e, 'Open checks') }
  })
  ipcMain.handle('pos:saveTab', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event, data || {})
      if (tillContext.shared && tillContext.error) {
        return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      }
      // Match the concrete domain request view while forwarding the original
      // helper result unchanged; no IPC validation is introduced here.
      const result = await db.savePosTab(/** @type {Parameters<typeof db.savePosTab>[0]} */ (buildAuthoritativeTillPayload(data, tillContext, 'tab')))
      if (result?.success && tillContext.shared && (tillContext.session?.mode || tillContext.policy?.mode) === TILL_OPERATOR_MODES.STRICT) {
        sharedTillOperatorSessions.consumeStrict(event?.sender?.id)
      }
      return result?.success && tillContext.shared && tillContext.session?.mode === TILL_OPERATOR_MODES.SHIFT
        ? { ...result, till_session: tillContext.session }
        : result
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:closeTab', async (event, id) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event)
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.closePosTab(id, 'closed', /** @type {Parameters<typeof db.closePosTab>[2]} */ ({ _operator_proof: tillContext.operatorProof })))
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:updateTabStatus', async (event, id, status) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event)
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.updatePosTabStatus(id, status, /** @type {Parameters<typeof db.updatePosTabStatus>[2]} */ ({ _operator_proof: tillContext.operatorProof })))
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:transferTabWaiter', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event, data || {})
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.transferPosTabWaiter({ ...(data || {}), _operator_proof: tillContext.operatorProof }))
    } catch (e) { return { success: false, code: 'ipc_transport_error', provenance: 'ipc-transport-error', outcome: 'unknown', error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:overrideTableTab', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event, data || {})
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.overridePosTableTab(/** @type {Parameters<typeof db.overridePosTableTab>[0]} */ (buildAuthoritativeTillPayload(data || {}, tillContext, 'tab'))))
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:splitBillByItems', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event, data || {})
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.splitBillByItems(/** @type {Parameters<typeof db.splitBillByItems>[0]} */ (buildAuthoritativeTillPayload(data || {}, tillContext))))
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:splitBillEvenly', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getTabMutationTillContext(event, data || {})
      if (tillContext.shared && tillContext.error) return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      return finalizeSharedTillMutation(event, await db.splitBillEvenly({ ...(data || {}), _operator_proof: tillContext.operatorProof || null }))
    }
    catch (e) { return { success: false, code: 'ipc_transport_error', provenance: 'ipc-transport-error', outcome: 'unknown', error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('pos:getTablesWithStatus', async (_, outletId) => {
    try {
      await requireCapability('pos.view'); await requireCommercialFeature('tables');
      const outletFilter = db.getUserPosOutletFilter()
      const requested = outletId ? String(outletId) : null
      if (outletFilter !== null && (outletFilter.length === 0 || (requested && !outletFilter.includes(requested)))) {
        throw new Error('Outlet access denied or selection required.')
      }
      if (outletFilter !== null && !requested) {
        const results = await Promise.all([...new Set(outletFilter)].map((id) => db.getPosTablesWithStatus(id)))
        const tables = new Map()
        for (const table of results.flat()) {
          if (!tables.has(table.id) || (!tables.get(table.id)?.tab && table.tab)) tables.set(table.id, table)
        }
        return [...tables.values()]
      }
      return await db.getPosTablesWithStatus(requested)
    }
    catch (e) { throw (e instanceof Error ? e : new Error('Floor data could not be loaded.')) }
  })
  ipcMain.handle('pos:getActiveTableTab', async (_, tableName, outletId) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('tables'); return await db.getActivePosTableTab(tableName, outletId || null) }
    catch { return null }
  })
  ipcMain.handle('pos:openTableSession', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      await requireTablesOrTabsFeature()
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      const offlineTabProofError = await getBarOfflineTabProofError(event)
      if (offlineTabProofError) return offlineTabProofError
      const tillContext = await getSharedTillActionContext(event, data || {})
      if (tillContext.shared && tillContext.error) {
        return { success: false, code: tillContext.code || 'till_operator_session_expired', error: tillContext.error }
      }
      return finalizeSharedTillMutation(event, await db.openPosTableSession(/** @type {Parameters<typeof db.openPosTableSession>[0]} */ (buildAuthoritativeTillPayload(data, tillContext, 'tab'))))
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getTables', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('tables'); return await db.getPosTables() }
    catch { return [] }
  })
  ipcMain.handle('pos:saveTable', async (_, data) => {
    try {
      await requireCapability('pos.manage')
      await requireCommercialFeature('tables')
      const outletFilter = db.getUserPosOutletFilter()
      if (outletFilter !== null && data?.outlet_id && !outletFilter.includes(data.outlet_id)) {
        return { success: false, error: 'Access denied: you do not have access to this outlet.' }
      }
      return await db.savePosTable(data || {})
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:deleteTable', async (_, id) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.deletePosTable(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getStations', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('kitchen_tickets'); return await db.getPosStations() }
    catch { return [] }
  })
  ipcMain.handle('pos:saveStation', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('kitchen_tickets'); return await db.savePosStation(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:deleteStation', async (_, id) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('kitchen_tickets'); return await db.deletePosStation(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getTickets', async (_, filters) => {
    try {
      await requireCapability('pos.view'); await requireCommercialFeature('kitchen_tickets');
      const outletFilter = db.getUserPosOutletFilter()
      const f = filters || {}
      const requested = f.outlet || f.outletId || f.outlet_id ? String(f.outlet || f.outletId || f.outlet_id) : null
      if (outletFilter !== null && (outletFilter.length === 0 || (requested && !outletFilter.includes(requested)))) {
        throw new Error('Outlet access denied or selection required.')
      }
      if (outletFilter !== null && !requested) {
        const results = await Promise.all([...new Set(outletFilter)].map((outlet) => db.getPosTickets({ ...f, outlet })))
        return results.flat().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      }
      return await db.getPosTickets(f)
    }
    catch (e) {
      throw (e instanceof Error ? e : new Error('Prep tickets could not be loaded. Retry the read; if it continues, ask an owner to check POS and kitchen access or the service connection.'))
    }
  })
  ipcMain.handle('pos:updateTicketStatus', async (_, id, status) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('kitchen_tickets'); return await db.updatePosTicketStatus(id, status) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:updateTicketStatusWithOperation', async (_, id, status, operationId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('kitchen_tickets'); return await db.updatePosTicketStatusWithOperation(id, status, operationId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getVoidReasonTemplates', async () => {
    try { await requireCapability('pos.view'); return await db.getPosVoidReasonTemplates() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:saveVoidReasonTemplate', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.savePosVoidReasonTemplate(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getShiftHandoverNotes', async (_, shiftId) => {
    try { await requireCapability('pos.view'); return await db.getPosShiftHandoverNotes(shiftId || null) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:saveShiftHandoverNote', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.savePosShiftHandoverNote(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:attachCashupProof', async (_, data) => {
    try {
      // The server RPC distinguishes an operator attaching their own submitted
      // cash-up from a supervisor attaching within an authorized outlet.
      await requireCapability('pos.view')
      const bytes = data?.file_bytes || data?.bytes || data?.file_buffer
      const byteLength = bytes instanceof ArrayBuffer ? bytes.byteLength : ArrayBuffer.isView(bytes) ? bytes.byteLength : 0
      if (!byteLength || byteLength > 8 * 1024 * 1024) return { success: false, error: 'Proof files must be between 1 byte and 8 MB.' }
      return await db.attachPosCashupProof({ ...(data || {}), file_bytes: bytes })
    }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getCashupProofAttachments', async (_, submissionId) => {
    try { await requireCapability('pos.view'); return await db.getPosCashupProofAttachments(submissionId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:createCashupProofSignedUrl', async (_, submissionId, attachmentId) => {
    try { await requireCapability('pos.view'); return await db.createPosCashupProofSignedUrl(submissionId, attachmentId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getCurrentShift', /** @param {import('electron').IpcMainInvokeEvent} _ @param {string|null} outletId @param {string|null} cashierId @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopPosCurrentShiftReadView|null>} */ async (_, outletId, cashierId) => {
    try { await requireCapability('pos.view'); return await db.getCurrentPosShift(outletId || null, cashierId || null) }
    catch { return null }
  })
  ipcMain.handle('pos:openShift', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.openPosShift(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:closeShift', async (_, data) => {
    try {
      await requireCapability('pos.cashup')
      const result = await db.closePosShift(data || {})
      if (result?.success) {
        const closedShift = result.shift || data || {}
        sharedTillOperatorSessions.clearMatching({
          staffId: closedShift.cashier_id || data?.cashier_id,
          outletId: closedShift.outlet_id || data?.outlet_id,
          shiftId: closedShift.id || data?.shift_id,
        })
      }
      return result
    }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getHardwareSettings', async () => {
    try { await requireCapability('system.health'); return await db.getPosHardwareSettings() }
    catch { return {} }
  })
  ipcMain.handle('pos:saveHardwareSettings', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:saveHardwareSettings'>>} */ async (_, data) => {
    try { await requireCapability('settings.manage_general'); return await db.savePosHardwareSettings(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:testHardware', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:testHardware'>>} */ async (_, kind, settingsOverride) => {
    try {
      await requireCapability('settings.manage_general')
      // A local Bar keeps its device preferences in its own database; the
      // caller passes the settings it just read so a test never exercises a
      // different store than the screen shows. Non-object input is ignored.
      const settings = settingsOverride && typeof settingsOverride === 'object' && !Array.isArray(settingsOverride)
        ? settingsOverride
        : await db.getPosHardwareSettings()
      const business = await getReceiptBusinessSettings()
      const result = await testPosHardwareDevice(kind || 'receipt', settings, business)
      /** Adapter result variants expose these values to the audit call; this view does not validate the result. */
      const expectedResult = /** @type {{success: boolean, verified?: unknown, error?: unknown, message?: unknown, transport?: unknown, target?: unknown}} */ (result)
      await db.recordPosHardwareEvent?.('hardware_test', {
        kind: kind || 'receipt',
        success: expectedResult.success === true && expectedResult.verified === true,
        verified: expectedResult.verified === true,
        error: expectedResult.error || null,
        message: expectedResult.message || null,
        transport: expectedResult.transport || null,
        target: expectedResult.target || null
      }).catch(() => {})
      return result
    } catch (e) {
      return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message }
    }
  })
  ipcMain.handle('pos:verifyBarcodeScanner', /** @param {import('electron').IpcMainInvokeEvent} _ @param {unknown} data @returns {Promise<import('../shared/desktopIpcContracts.js').BarcodeScannerVerificationResult>} */ async (_, data) => {
    try {
      await requireCapability('pos.view')
      return await db.verifyPosBarcodeScanner(data || {})
    } catch (e) {
      return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message || 'Barcode scanner verification failed.' }
    }
  })
  ipcMain.handle('pos:getStaff', async () => {
    try { await requireCapability('pos.view'); return await db.getPosStaff() }
    catch { return [] }
  })
  ipcMain.handle('pos:selectStaffWithPin', async (_, data) => {
    try { await requireCapability('pos.view'); return await db.selectPosStaffWithPin(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:verifyManagerPin', async (_, data) => {
    try { await requireCapability('pos.view'); return await db.verifyManagerPinForManage(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getModifierGroups', async () => {
    try { await requireCapability('pos.view'); return await db.getPosModifierGroups() }
    catch { return [] }
  })
  ipcMain.handle('pos:saveModifierGroup', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.savePosModifierGroup(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getPromotions', async () => {
    try { await requireCapability('pos.view'); return await db.getPosPromotions() }
    catch (e) { return unavailablePosRead(e, 'Promotions') }
  })
  ipcMain.handle('pos:savePromotion', async (_, data) => {
    try { await requireCapability('pos.discount'); return await db.savePosPromotion(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getFloorLayout', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('tables'); return await db.getPosFloorLayout() }
    catch { return { areas: [] } }
  })
  ipcMain.handle('pos:saveFloorLayout', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.savePosFloorLayout(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getRecipes', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('recipes'); return await db.getPosRecipes() }
    catch (e) { return unavailablePosRead(e, 'Recipes') }
  })
  ipcMain.handle('pos:saveRecipe', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('recipes'); return await db.savePosRecipe(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:deleteRecipe', async (_, recipeId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('recipes'); return await db.deletePosRecipe(recipeId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getCustomers', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('customer_accounts'); return await db.getPosCustomers() }
    catch { return [] }
  })
  ipcMain.handle('pos:saveCustomer', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('customer_accounts'); return await db.savePosCustomer(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:awardLoyalty', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('loyalty'); return await db.awardLoyaltyPoints(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:queueLoyaltyRepair', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('loyalty'); return await db.queueLoyaltyRepair(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:redeemLoyalty', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('loyalty'); return await db.redeemLoyaltyPoints(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:chargeCustomerAccount', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('customer_accounts'); return await db.chargeCustomerAccount(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:redeemVoucher', async (_, code, amount) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('vouchers'); return await db.redeemVoucher(code, amount) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:recordDelivery', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('delivery_tracking'); return await db.recordDelivery(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:clockInStaff', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.clockInStaff(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:clockOutStaff', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.clockOutStaff(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:clockInStaffWithAttendancePin', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.clockInStaffWithAttendancePin(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getSharedTillHistory', async (event, start, end, options = {}) => {    try {
      await requireCapability('pos.view')
      const access = await resolveSharedTillHistoryAccess({
        sessions: sharedTillOperatorSessions,
        webContentsId: event?.sender?.id,
        policy: await getSharedTillPolicy(),
        isOnline: state.isOnline,
        getOpenShift: (staffId) => db.getStaffOpenPosShift(staffId).catch(() => null)
      })
      if (!access.session) throw new Error(access.error || 'Unlock Till with your Staff PIN to view your sales history.')
      const outletFilter = db.getUserPosOutletFilter()
      return await db.getSharedTillOperatorOrders(start, end, outletFilter, access.session.staffId, {
        refresh: options?.refresh === true,
      })
    } catch (e) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load the PIN-verified Till history')
    }
  })
  ipcMain.handle('pos:getMyOrders', async (_, start, end) => {
    try {
      await requireCapability('pos.view')
      const currentUser = await db.getCurrentUser()
      if (!currentUser?.id) throw new Error('Sign in again before requesting a sale correction.')
      const outletFilter = db.getUserPosOutletFilter()
      const rows = await db.getPosOrders(start, end, outletFilter)
      const filtered = (rows || []).filter((order) => order.cashier_id === currentUser.id)
      Object.defineProperties(filtered, {
        _source: { value: rows?._source || 'unknown', enumerable: true, configurable: true },
        _complete: { value: rows?._complete === true, enumerable: true, configurable: true },
        _tender_complete: { value: rows?._tender_complete === true, enumerable: true, configurable: true },
        _item_detail_complete: { value: rows?._item_detail_complete === true, enumerable: true, configurable: true }
      })
      return filtered
    } catch (e) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load your Till sales')
    }
  })
  ipcMain.handle('pos:getStaffOpenShift', async (_, staffId) => {
    try { await requireCapability('pos.manage'); return await db.getStaffOpenPosShift(staffId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getStaffCashupSubmission', async (_, shiftId) => {
    try { await requireCapability('pos.manage'); return await db.getStaffPosCashupSubmission(shiftId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:activateSharedTillOperator', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const result = await db.activateSharedTillOperator(data || {})
      const policy = await getSharedTillPolicy()
      if (result?.success && result?.staff?.id) {
        const operatorProof = result.operator_proof || null
        const provisionalOfflineUnlock = result.offline === true || result.provisional === true || result.queued === true
        if (!operatorProof && !provisionalOfflineUnlock) return { success: false, code: 'operator_proof_missing', error: 'The server did not issue a shared Till operator proof. Do not take payments; unlock Till again.' }
        const shift = result.shift || await db.getStaffOpenPosShift(result.staff.id).catch(() => null)
        if (!shift?.id) return { success: false, error: 'The staff Till shift could not be confirmed. Refresh Till and try again.' }
        const session = setSharedTillOperatorSession(event.sender, result.staff, data?.outlet_id || data?.outletId, shift.id, policy, operatorProof)
        const { operator_proof: _operatorProof, ...safeResult } = result
        return { ...safeResult, shift, session, till_operator_policy: policy }
      }
      return result?.success ? { ...result, till_operator_policy: policy } : result
    }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getSharedTillOperatorSession', async (event, data = {}) => {
    try {
      await requireCapability('pos.manage')
      const user = getCurrentUserOrRestore()
      if (!SHARED_TILL_ROLES.has(normalizeAppRole(user?.role))) {
        return { success: false, code: TILL_OPERATOR_SESSION_CODES.REQUIRED, error: 'Shared Till activity is not available for this account.', session: null }
      }
      const policy = await getSharedTillPolicy()
      const webContentsId = event.sender?.id
      const session = sharedTillOperatorSessions.get(webContentsId)
      if (!session) {
        return { success: false, code: TILL_OPERATOR_SESSION_CODES.REQUIRED, error: 'Unlock Till with the Staff PIN before continuing.', session: null, till_operator_policy: policy }
      }
      if (session.mode !== TILL_OPERATOR_MODES.SHIFT || policy.mode !== TILL_OPERATOR_MODES.SHIFT) {
        return { success: false, code: TILL_OPERATOR_SESSION_CODES.STRICT, error: 'Strict mode requires a Staff PIN for each order.', session: null, till_operator_policy: policy }
      }
      if (session.inactivityMinutes !== policy.inactivityMinutes) {
        sharedTillOperatorSessions.clear(webContentsId)
        return { success: false, code: TILL_OPERATOR_SESSION_CODES.EXPIRED, error: 'Till settings changed. Verify the operator PIN again.', session: null, till_operator_policy: policy }
      }
      const requestedOutlet = data?.outlet_id || data?.outletId || session.outletId
      const authorized = sharedTillOperatorSessions.authorize(webContentsId, {
        outletId: requestedOutlet,
        operatorId: session.staffId,
        shiftId: session.shiftId,
        renew: false
      })
      if (!authorized.success) return { ...authorized, till_operator_policy: policy }
      let shift = null
      if (state.isOnline && session.shiftId) {
        shift = await db.getStaffOpenPosShift(session.staffId).catch(() => null)
        if (!shift?.id || shift.id !== session.shiftId || String(shift.status || 'open').toLowerCase() !== 'open') {
          sharedTillOperatorSessions.clear(webContentsId)
          return { success: false, code: 'till_shift_closed', error: 'The operator shift is closed. Start or select an open shift before continuing.', session: null, till_operator_policy: policy }
        }
      }
      return { success: true, session: authorized.session, shift, till_operator_policy: policy }
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message, session: null } }
  })
  ipcMain.handle('pos:touchSharedTillOperator', async (event, data) => {
    try {
      await requireCapability('pos.manage')
      const user = getCurrentUserOrRestore()
      if (!SHARED_TILL_ROLES.has(normalizeAppRole(user?.role))) {
        return { success: false, code: TILL_OPERATOR_SESSION_CODES.REQUIRED, error: 'Shared Till activity is not available for this account.' }
      }
      const session = sharedTillOperatorSessions.get(event.sender?.id)
      if (!session) return { success: false, code: TILL_OPERATOR_SESSION_CODES.EXPIRED, error: 'Till has locked. Verify the operator PIN to continue.' }
      if (state.isOnline && session.mode === TILL_OPERATOR_MODES.SHIFT) {
        const operatorProof = sharedTillOperatorSessions.getOperatorProof(event.sender?.id)
        const proofResult = await db.touchSharedTillOperatorProof({
          outlet_id: data?.outlet_id || data?.outletId,
          staff_id: data?.staff_id || data?.staffId,
          shift_id: data?.shift_id || data?.shiftId,
          operator_proof: operatorProof
        })
        if (!proofResult?.success) {
          sharedTillOperatorSessions.clear(event.sender?.id)
          return { success: false, code: proofResult?.code || TILL_OPERATOR_SESSION_CODES.EXPIRED, error: proofResult?.error || 'Till proof renewal failed. Verify the operator PIN again.' }
        }
      }
      const result = sharedTillOperatorSessions.touch(event.sender?.id, {
        outletId: data?.outlet_id || data?.outletId,
        operatorId: data?.staff_id || data?.staffId,
        shiftId: data?.shift_id || data?.shiftId
      })
      return result.success
        ? { success: true, session: result.session }
        : { success: false, code: result.code, error: result.error }
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:lockSharedTillOperator', async (event) => {
    sharedTillOperatorSessions.clear(event.sender?.id)
    return { success: true }
  })
  ipcMain.handle('pos:linkMyShiftAttendance', async (_, data) => { try { await requireCapability('pos.manage'); return await db.linkMyPosShiftToAttendance(data || {}) } catch (e) { return { success:false,error:/** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:clockInSelfForPos', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.clockInSelfForPos(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:clockOutStaffWithAttendancePin', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.clockOutStaffWithAttendancePin(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getActiveShifts', async () => {
    try { await requireCapability('pos.view'); return await db.getActiveShifts() }
    catch { return [] }
  })
  ipcMain.handle('pos:getBarActiveShifts', async () => {
    try { await requireCapability('pos.view'); return await db.getPosBarActiveShifts() }
    catch { return [] }
  })
  ipcMain.handle('pos:openCashDrawerSession', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.openCashDrawerSession(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:closeCashDrawerSession', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.closeCashDrawerSession(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getOpenCashDrawer', async () => {
    try { await requireCapability('pos.view'); return await db.getOpenCashDrawer() }
    catch { return null }
  })
  ipcMain.handle('pos:getSuppliers', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('suppliers'); return await db.getPosSuppliers() }
    catch (e) { return unavailablePosRead(e, 'Suppliers') }
  })
  ipcMain.handle('pos:createSupplier', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('suppliers'); return await db.createPosSupplier(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:submitCashup', async (_, data) => {
    try {
      await requireCapability('pos.manage')
      return await db.submitPosCashup(data || {})
    } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:submitCashupWithAttendancePin', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.submitPosCashupWithAttendancePin(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getMyCashupSubmission', async (_, shiftId) => {
    try { await requireCapability('pos.view'); return await db.getMyPosCashupSubmission(shiftId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getPendingCashupSubmissions', async () => {
    try { await requireCapability('pos.cashup'); return await db.getPendingPosCashupSubmissions() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:reviewCashupSubmission', async (_, data) => {
    try { await requireCapability('pos.cashup'); return await db.reviewPosCashupSubmission(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:openDrawerPeriod', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.openDrawerPeriod(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:recordCashMovement', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.recordCashMovement(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:recordCashCount', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.recordCashCount(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:submitDrawerPeriodCashup', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.submitDrawerPeriodCashup(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:reviewDrawerPeriodCashup', async (_, data) => {
    try { await requireCapability('pos.cashup'); return await db.reviewDrawerPeriodCashup(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getDrawerPeriodState', async (_, outletId) => {
    try { await requireCapability('pos.view'); return await db.getDrawerPeriodState(outletId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:setOutletCashModel', async (_, outletId, cashModel) => {
    try { await requireCapability('pos.manage'); return await db.setOutletCashModel(outletId, cashModel) }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not change how cash is counted.' } }
  })
  ipcMain.handle('pos:updateSupplier', async (_, supplierId, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('suppliers'); return await db.updatePosSupplier(supplierId, data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:createPurchaseOrder', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('purchasing'); return await db.createPurchaseOrder(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:updatePurchaseOrderDraft', async (_, orderId, data) => {
    try { await requireCapability('inventory.manage'); await requireCommercialFeature('purchasing'); return await db.updatePurchaseOrderDraft(orderId, data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  /**
   * Read projection returned by getPosPurchaseOrders for the PDF/email handlers
   * below. The database reader selects/maps these fields, while its shared POS
   * metadata helper currently exposes the general POS-order row view. Values
   * remain the reader's expected data; this assertion does not validate them.
   * @typedef {Record<string, unknown> & {id?: unknown, status?: unknown, created_at?: unknown, order_date?: unknown, expected_delivery?: unknown, total?: unknown, notes?: unknown, supplier?: {name?: unknown, contact_person?: unknown, phone?: unknown, email?: unknown}|null, items?: Array<{description?: unknown, quantity?: unknown, unit_cost?: unknown, total?: unknown}>|null}} PurchaseOrderDocumentReadView
   */
  /** Settings fields read by purchase-order documents; defaults and the settings table use text values. Cached/RPC data remains unvalidated. */
  /** @typedef {Record<string, unknown> & {lodge_name?: string|null, company_name?: string|null, currency?: string|null}} PurchaseOrderDocumentSettingsExpectedView */
  /** @param {unknown} orderId Raw IPC id is compared with strict equality; no coercion or validation is added. */
  const getPurchaseOrderForDocument = async (orderId) => {
    const orders = /** @type {PurchaseOrderDocumentReadView[]} */ (await db.getPosPurchaseOrders())
    const order = (orders || []).find((row) => row.id === orderId)
    if (!order) throw new Error('Purchase order was not found for this business.')
    const settings = /** @type {PurchaseOrderDocumentSettingsExpectedView} */ (await db.getSettings().catch(() => ({})))
    return { order, settings: settings || {} }
  }
  ipcMain.handle('pos:savePurchaseOrderPdf', async (event, orderId) => {
    try {
      await requireCapability('inventory.view'); await requireCommercialFeature('purchasing')
      const { order, settings } = await getPurchaseOrderForDocument(orderId)
      const reference = `po-${String(order.id).slice(-6).toLowerCase()}`
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = await showSaveDialogForWindow(win, { title: 'Save purchase order as PDF', defaultPath: `${reference}.pdf`, filters: [{ name: 'PDF Files', extensions: ['pdf'] }] })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      const pdf = await renderHtmlToPdfBuffer(buildPurchaseOrderPdfHtml({ purchaseOrder: order, business: settings, currency: settings.currency || 'P' }), { pageSize: 'A4', printBackground: true }, { minTextLength: 40 })
      fs.writeFileSync(result.filePath, pdf)
      return { success: true, filePath: result.filePath }
    } catch (error) { return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not save purchase order PDF.' } }
  })
  ipcMain.handle('pos:sendPurchaseOrderEmail', async (_, orderId) => {
    try {
      await requireCapability('inventory.manage'); await requireCommercialFeature('purchasing')
      const { order, settings } = await getPurchaseOrderForDocument(orderId)
      if (order.status !== 'approved') return { success: false, error: 'Approve this purchase order before sending it to the supplier.' }
      const recipient = String(order.supplier?.email || '').trim()
      if (!recipient) return { success: false, error: 'Add an email address to this supplier before sending the purchase order.' }
      const reference = `po-${String(order.id).slice(-6).toLowerCase()}.pdf`
      const pdf = await renderHtmlToPdfBuffer(buildPurchaseOrderPdfHtml({ purchaseOrder: order, business: settings, currency: settings.currency || 'P' }), { pageSize: 'A4', printBackground: true }, { minTextLength: 40 })
      // The email helper reads only id, total and supplier.name; its shared email-record type also includes optional date fields that this helper does not read.
      const sent = await sendPurchaseOrderEmail({ to: recipient, purchaseOrder: /** @type {Parameters<typeof sendPurchaseOrderEmail>[0]['purchaseOrder']} */ (order), businessName: settings.lodge_name || settings.company_name, currency: settings.currency || 'P', pdfBuffer: pdf, filename: reference })
      if (sent?.success) Promise.resolve(db.recordActivity?.('purchase_order_emailed', `Purchase order ${String(order.id).slice(-6).toUpperCase()} emailed to ${recipient}`)).catch(() => {})
      return sent
    } catch (error) { return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Could not email purchase order.' } }
  })
  ipcMain.handle('pos:approvePurchaseOrder', async (_, orderId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('purchasing'); return await db.approvePurchaseOrder(orderId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:receivePurchaseOrder', async (_, orderId, stockLocationId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('purchasing'); return await db.receivePurchaseOrder(orderId, stockLocationId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:createStockTransfer', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('stock_transfers'); return await db.createStockTransfer(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:createChecklist', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('checklists'); return await db.createDailyChecklist(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:completeChecklistItem', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('checklists'); return await db.completeChecklistItem(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getActiveAlerts', async (_, filters) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('alerts'); return await db.getActiveAlerts(filters || {}) }
    catch (e) { return unavailablePosRead(e, 'Alerts') }
  })
  ipcMain.handle('pos:getAlertHistory', async (_, filters) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('alerts'); return await db.getAlertHistory(filters || {}) }
    catch (e) { return unavailablePosRead(e, 'Alert history') }
  })
  ipcMain.handle('pos:recordAlert', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('alerts'); return await db.recordExceptionAlert(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:acknowledgeAlert', async (_, alertId, reason, operationId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('alerts'); return await db.acknowledgeExceptionAlert(alertId, reason, operationId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:resolveAlert', async (_, alertId, reason, operationId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('alerts'); return await db.resolveExceptionAlert(alertId, reason, operationId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:seedBarChecklistTemplates', async () => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('checklists'); return await db.seedBarChecklistTemplates() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getBarChecklistTemplates', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('checklists'); return await db.getBarChecklistTemplates() }
    catch (e) { return unavailablePosRead(e, 'Bar checklist templates') }
  })
  ipcMain.handle('pos:createBarChecklistFromTemplate', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('checklists'); return await db.createBarChecklistFromTemplate(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getPurchaseOrders', async (_, startDate, endDate) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('purchasing'); return await db.getPosPurchaseOrders(startDate, endDate) }
    catch (e) { return unavailablePosRead(e, 'Purchase orders') }
  })
  ipcMain.handle('pos:getPurchasingSnapshot', async () => {
    try {
      await requireCapability('pos.view')
      await requireCapability('inventory.view')
      await requireCommercialFeature('suppliers')
      await requireCommercialFeature('purchasing')
      const [suppliers, orders, inventoryItems] = await Promise.all([
        db.getPosSuppliers().catch(() => []),
        db.getPosPurchaseOrders().catch(() => []),
        db.getInventoryItems().catch(() => [])
      ])
      // Electron IPC must receive a structured-clone-safe value. This explicit
      // JSON normalisation prevents a stale cache or SDK relation object from
      // breaking the entire Purchasing refresh with "could not be cloned".
      return JSON.stringify({
        suppliers: Array.isArray(suppliers) ? suppliers : [],
        orders: Array.isArray(orders) ? orders : [],
        inventoryItems: Array.isArray(inventoryItems) ? inventoryItems : []
      })
    } catch (e) {
      return JSON.stringify({ suppliers: [], orders: [], inventoryItems: [], error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Purchasing data could not be loaded.' })
    }
  })
  ipcMain.handle('pos:getShiftHistory', async (_, startDate, endDate) => {
    try { await requireCapability('pos.view'); return await db.getShiftHistory(startDate, endDate) }
    catch (e) { return unavailablePosRead(e, 'Shift history') }
  })
  ipcMain.handle('pos:getCashDrawerSessions', async (_, startDate, endDate) => {
    try { await requireCapability('pos.view'); return await db.getCashDrawerSessions(startDate, endDate) }
    catch (e) { return unavailablePosRead(e, 'Cash drawer sessions') }
  })
  ipcMain.handle('pos:getChecklists', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('checklists'); return await db.getChecklists() }
    catch (e) { return unavailablePosRead(e, 'Checklists') }
  })
  ipcMain.handle('pos:getExceptionAlerts', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('alerts'); return await db.getExceptionAlerts() }
    catch (e) { return unavailablePosRead(e, 'Exception alerts') }
  })
  ipcMain.handle('pos:generateOwnerDigest', async () => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('owner_digest'); return await db.generateOwnerDigest() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getRestaurantShiftPlans', async (_, startDate, endDate) => {
    try { await requireCapability('pos.view'); return await db.getRestaurantShiftPlans(startDate, endDate) } catch (e) { return unavailablePosRead(e, 'Shift plans') }
  })
  ipcMain.handle('pos:saveRestaurantShiftPlan', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.saveRestaurantShiftPlan(data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:deleteRestaurantShiftPlan', async (_, id) => {
    try { await requireCapability('pos.manage'); return await db.deleteRestaurantShiftPlan(id) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // ── Phase 6.1: Reservations ──────────────────────────────────────────────
  ipcMain.handle('pos:getRestaurantReservations', async (_, startDate, endDate, outletId) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('tables'); return await db.getRestaurantReservations(startDate, endDate, outletId) }
    catch { return [] }
  })
  ipcMain.handle('pos:createRestaurantReservation', async (_, data) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.createRestaurantReservation(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:updateRestaurantReservation', async (_, id, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.updateRestaurantReservation(id, data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:cancelRestaurantReservation', async (_, id, reason) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.cancelRestaurantReservation(id, reason) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:seatRestaurantReservation', async (_, id, tableId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.seatRestaurantReservation(id, tableId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:markRestaurantReservationNoShow', async (_, id, reason) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('tables'); return await db.markRestaurantReservationNoShow(id, reason) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getRestaurantWaitlist', async (_, outletId, includeReservationWaitlist) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('tables'); return await db.getRestaurantWaitlist(outletId, Boolean(includeReservationWaitlist)) }
    catch { return [] }
  })
  ipcMain.handle('pos:createRestaurantWaitlistEntry', async (_, data) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.createRestaurantWaitlistEntry(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:updateRestaurantWaitlistEntry', async (_, id, data) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.updateRestaurantWaitlistEntry(id, data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:removeRestaurantWaitlistEntry', async (_, id, reason) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.removeRestaurantWaitlistEntry(id, reason) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:seatRestaurantWaitlistEntry', async (_, id, tableId) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.seatRestaurantWaitlistEntry(id, tableId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:serviceRestaurantReservationAction', async (_, id, action, tableIds) => {
    try { await requireCapability('pos.service'); await requireCommercialFeature('tables'); return await db.serviceRestaurantReservationAction(id, action, tableIds) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // ── Phase 6.2: Combos ────────────────────────────────────────────────────
  ipcMain.handle('pos:getRestaurantCombos', async (_, outletId) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('recipes'); return await db.getRestaurantCombos(outletId) }
    catch { return [] }
  })
  ipcMain.handle('pos:saveRestaurantCombo', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('recipes'); return await db.saveRestaurantCombo(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:deleteRestaurantCombo', async (_, comboId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('recipes'); return await db.deleteRestaurantCombo(comboId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // ── Phase 6.3: Recipe Variance ───────────────────────────────────────────
  ipcMain.handle('pos:getRecipeVarianceReport', async (_, startDate, endDate, outletId) => {
    try { await requireCapability('reports.view'); await requireCommercialFeature('variance'); return await db.getRecipeVarianceReport(startDate, endDate, outletId) }
    catch (e) { return unavailablePosRead(e, 'Recipe variance') }
  })
  ipcMain.handle('pos:getRecipePreparationLosses', async (_, startDate, endDate, outletId) => {
    try { await requireCapability('reports.view'); await requireCommercialFeature('variance'); return await db.getRecipePreparationLosses(startDate, endDate, outletId) }
    catch (e) { return unavailablePosRead(e, 'Preparation losses') }
  })
  ipcMain.handle('pos:getRecipePreparationLossIngredientSummary', async (_, startDate, endDate, outletId) => {
    try { await requireCapability('reports.view'); await requireCommercialFeature('variance'); return await db.getRecipePreparationLossIngredientSummary(startDate, endDate, outletId) }
    catch (e) { return unavailablePosRead(e, 'Preparation-loss ingredients') }
  })
  // ── Phase 6.5: Prep Batches ──────────────────────────────────────────────
  ipcMain.handle('pos:getRestaurantPrepItems', async () => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('prep'); return await db.getRestaurantPrepItems() }
    catch { return [] }
  })
  ipcMain.handle('pos:saveRestaurantPrepItem', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('prep'); return await db.saveRestaurantPrepItem(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getRestaurantPrepBatches', async (_, startDate, endDate, outletId) => {
    try { await requireCapability('pos.view'); await requireCommercialFeature('prep'); return await db.getRestaurantPrepBatches(startDate, endDate, outletId) }
    catch { return [] }
  })
  ipcMain.handle('pos:createRestaurantPrepBatch', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('prep'); return await db.createRestaurantPrepBatch(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:postRestaurantPrepBatch', async (_, batchId) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('prep'); return await db.postRestaurantPrepBatch(batchId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  // ── Phase 6.6: Kitchen Timing ────────────────────────────────────────────
  ipcMain.handle('pos:recordTicketStatusEvent', async (_, data) => {
    try { await requireCapability('pos.manage'); await requireCommercialFeature('kitchen_tickets'); return await db.recordTicketStatusEvent(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getKitchenTimingReport', async (_, startDate, endDate, outletId, station) => {
    try { await requireCapability('reports.view'); await requireCommercialFeature('performance'); return await db.getKitchenTimingReport(startDate, endDate, outletId, station) }
    catch { return [] }
  })
  // ── Phase 6.7: Purchase Suggestions ──────────────────────────────────────
  ipcMain.handle('pos:getLowStockPurchaseSuggestions', async (_, outletId) => {
    try { await requireCapability('inventory.view'); await requireCommercialFeature('stock_control'); return await db.getLowStockPurchaseSuggestions(outletId) }
    catch (e) { return unavailablePosRead(e, 'Stock suggestions') }
  })
  ipcMain.handle('pos:setPreferredSupplierForInventoryItem', async (_, inventoryItemId, supplierId, lastUnitCost) => {
    try { await requireCapability('inventory.manage'); await requireCommercialFeature('purchasing'); return await db.setPreferredSupplierForInventoryItem(inventoryItemId, supplierId, lastUnitCost) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:convertPurchaseSuggestionsToPo', async (_, supplierId, suggestions, notes) => {
    try { await requireCapability('inventory.manage'); await requireCommercialFeature('purchasing'); return await db.convertPurchaseSuggestionsToPo(supplierId, suggestions, notes) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:recordSettlement', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.recordRestaurantSettlement(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getSettlementBankAccounts', async () => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantSettlementBankAccounts() }
    catch (e) { return [] }
  })
  ipcMain.handle('pos:getSettlements', async (_, businessDate) => {
    try { await requireCapability('reports.view'); return await db.getRestaurantSettlements(businessDate) }
    catch (e) { return unavailablePosRead(e, 'Settlements') }
  })
  ipcMain.handle('pos:recordReservationDeposit', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.recordRestaurantReservationDeposit(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getSettlementExpectedTotal', async (_, startDate, endDate, channel) => {
    try { await requireCapability('reports.view'); return await db.getRestaurantSettlementExpectedTotal(startDate, endDate, channel) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getReservationDeposits', async (_, days) => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantReservationDeposits(days) }
    catch (e) { return unavailablePosRead(e, 'Reservation deposits') }
  })
  ipcMain.handle('pos:getRestaurantOutletControls', async () => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantOutletControls() }
    catch (e) { throw new Error((/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not load outlet control.') }
  })
  ipcMain.handle('pos:getRestaurantStockLocations', async () => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantStockLocations() }
    catch (e) { throw new Error((/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not load stock locations.') }
  })
  ipcMain.handle('pos:getRestaurantStockLocationBalances', async () => {
    try { await requireCapability('inventory.view'); return await db.getRestaurantStockLocationBalances() }
    catch (e) { throw new Error((/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not load stock balances.') }
  })
  ipcMain.handle('pos:createRestaurantStockLocation', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.createRestaurantStockLocation(data || {}) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not create stock location.' } }
  })
  ipcMain.handle('pos:updateRestaurantStockLocation', async (_, locationId, data) => {
    try { await requireCapability('pos.manage'); return await db.updateRestaurantStockLocation(locationId, data || {}) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not update stock location.' } }
  })
  ipcMain.handle('pos:deleteRestaurantStockLocation', async (_, locationId) => {
    try { await requireCapability('pos.manage'); return await db.deleteRestaurantStockLocation(locationId) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not delete stock location.' } }
  })
  ipcMain.handle('pos:setRestaurantOutletStockLocation', async (_, outletId, stockLocationId) => {
    try { await requireCapability('pos.manage'); return await db.setRestaurantOutletStockLocation(outletId, stockLocationId) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not update stock source.' } }
  })
  ipcMain.handle('pos:createRestaurantOutlet', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.createRestaurantOutlet(data || {}) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not create outlet.' } }
  })
  ipcMain.handle('pos:updateRestaurantOutlet', async (_, outletId, data) => {
    try { await requireCapability('pos.manage'); return await db.updateRestaurantOutlet(outletId, data || {}) }
    catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView|null|undefined} */ (e))?.message || 'Could not update outlet.' } }
  })
  ipcMain.handle('pos:recordFeedback', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.recordRestaurantFeedback(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:submitStaffFeedback', async (_, data) => {
    try { await requireCapability('pos.view'); return await db.recordRestaurantFeedback(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getFeedback', async (_, days) => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantFeedback(days) }
    catch { return [] }
  })
  ipcMain.handle('pos:getSetupProgress', async () => {
    try { await requireCapability('pos.manage'); return await db.getRestaurantSetupProgress() }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorExpectedData} */ (e)).message || 'Could not load setup progress') }
  })
  ipcMain.handle('pos:getSetupProgressWithReadStatus', async () => {
    try {
      await requireCapability('pos.manage');
      return await db.getRestaurantSetupProgressWithReadStatus();
    } catch (e) {
      return { source: 'unavailable', complete: false, online: null, rows: [], error: /** @type {ErrorMessageReadView} */ (e).message || 'Setup evidence could not be verified.' };
    }
  })
  ipcMain.handle('pos:setSetupStage', async (_, data) => {
    try { await requireCapability('pos.manage'); return await db.setRestaurantSetupStage(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:createGiftCard', async (_, data) => { try { await requireCapability('pos.manage'); return await db.createRestaurantGiftCard(data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:recordTipPayout', async (_, data) => { try { await requireCapability('pos.manage'); return await db.recordRestaurantTipPayout(data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:getTipPayouts', async (_, days) => { try { await requireCapability('pos.manage'); return await db.getRestaurantTipPayouts(days) } catch (e) { return [] } })
  ipcMain.handle('pos:getTipBalances', async (_, days) => { try { await requireCapability('pos.manage'); return await db.getRestaurantTipBalances(days) } catch (e) { return unavailablePosRead(e, 'Tip balances') } })
  ipcMain.handle('pos:saveReservationPolicy', async (_, data) => { try { await requireCapability('pos.manage'); return await db.saveRestaurantReservationPolicy(data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:recordInventoryLot', async (_, data) => { try { await requireCapability('inventory.manage'); await requireCommercialFeature('stock_control'); return await db.recordRestaurantInventoryLot(data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:updateInventoryLotExpiry', async (_, lotId, data) => { try { await requireCapability('inventory.manage'); await requireCommercialFeature('stock_control'); return await db.updateRestaurantInventoryLotExpiry(lotId, data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:writeOffExpiredInventoryLot', async (_, lotId, data) => { try { await requireCapability('inventory.manage'); await requireCommercialFeature('stock_control'); return await db.writeOffExpiredRestaurantInventoryLot(lotId, data || {}) } catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } } })
  ipcMain.handle('pos:getExpiryLots', async (_, days) => { try { await requireCapability('inventory.view'); await requireCommercialFeature('stock_control'); return await db.getRestaurantExpiryLots(days) } catch (e) { return unavailablePosRead(e, 'Expiry lots') } })
  ipcMain.handle('pos:updateCustomerDisplay', async (_, data) => {
    try { await requireCapability('pos.view'); return await db.updatePosCustomerDisplay(data || {}) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('pos:getCustomerDisplay', async () => {
    try { await requireCapability('pos.view'); return await db.getPosCustomerDisplay() }
    catch {
      throw new Error('The customer display could not be loaded. Refresh it; if the problem continues, ask an owner to check POS access or the service connection.')
    }
  })
  ipcMain.handle('pos:openDisplay', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:openDisplay'>>} */ async (_, kind, options) => {
    try {
      await requireCapability('pos.view')
      return openPosDisplayWindow(kind || 'customer', options || {})
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not open POS display.' }
    }
  })
  ipcMain.handle('pos:openCashDrawer', async (_, data = {}, settingsOverride) => {
    try {
      // Sale-triggered opening is part of an already-authorized POS sale.
      // Manual/no-sale opening is a controlled cash action and needs cash-up
      // authority plus an auditable reason.
      if (data?.order_id) await requireCapability('pos.view')
      else {
        await requireCapability('pos.cashup')
        if (!String(data?.reason || '').trim()) throw new Error('A reason is required to open the cash drawer without a sale.')
      }
      // Same rule as the hardware test: a local caller supplies the device
      // settings it read from the Bar database. Non-object input is ignored.
      const settings = settingsOverride && typeof settingsOverride === 'object' && !Array.isArray(settingsOverride)
        ? settingsOverride
        : await db.getPosHardwareSettings()
      const result = await openCashDrawer(settings)
      await db.recordPosHardwareEvent?.('cash_drawer_open', {
        success: result.success === true,
        error: result.error || null,
        reason: data.reason || null,
        order_id: data.order_id || null,
        amount: data.amount || null,
        transport: result.transport || null,
        target: result.target || null,
        entity_id: data.order_id || null
      }).catch(() => {})
      return result
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not open cash drawer.' }
    }
  })
  ipcMain.handle('pos:listDisplays', async () => {
    try {
      await requireCapability('pos.view')
      return listPosSystemDisplays()
    } catch {
      return []
    }
  })
  ipcMain.handle('pos:scanNetworkPrinters', async () => {
    try {
      await requireCapability('settings.manage_general')
      return await scanNetworkPrinters()
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Network printer scan failed.' }
    }
  })
  ipcMain.handle('pos:sendPaymentTerminalTotal', async (_, data, settingsOverride) => {
    try {
      await requireCapability('pos.view')
      if (BUILD_PRODUCT_ID === 'hospitality-pos' && !isCloudWorkspaceActive() && !getTerminalReservationServiceProvider()) {
        return { success: false, approved: false, unresolved: false, not_charged_service_unavailable: true,
          error: 'Automatic card payment is unavailable until this till can reserve payments with the local Bar service. No charge was sent.' }
      }
      // A local Bar supplies the card-terminal settings it read from its own
      // database. Non-object input is ignored and the saved settings are used.
      const settings = settingsOverride && typeof settingsOverride === 'object' && !Array.isArray(settingsOverride)
        ? settingsOverride
        : await db.getPosHardwareSettings()
      const business = await getReceiptBusinessSettings()
      const result = await sendPaymentTerminalToDevice(settings, {
        ...(data || {}),
        currency: data?.currency || business?.currency || 'BWP'
      })
      await db.recordPosHardwareEvent?.('payment_terminal_send_total', {
        success: result.success === true,
        approved: result.approved === true,
        declined: result.declined === true,
        manual: result.manual === true,
        amount: data?.amount || 0,
        reference: result.reference || data?.reference || null,
        approval_code: result.approval_code || null,
        provider: settings?.payment_terminal_provider || null,
        mode: settings?.payment_terminal_mode || 'manual',
        error: result.error || null
      }).catch(() => {})
      return result
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('pos:getAuditLog', async (_, limit) => {
    try { await requireCapability('pos.view'); return await db.getPosAuditLog(limit || 100) }
    catch (e) { return unavailablePosRead(e, 'Audit log') }
  })
  ipcMain.handle('pos:getActiveBookingForRoom', async (_, roomId) => {
    try { await requireCapability('pos.view'); await assertResourceBelongsToCurrentLodge('Room', roomId, db.getRoomById); return await db.getActiveBookingForRoom(roomId).catch(() => null) }
    catch { return null }
  })
  ipcMain.handle('pos:getActiveEvents', async () => {
    try {
      await requireCapability('pos.view');
      const lodgeId = state.lodgeId;
      const { data, error } = await state.supabase
        .from('conference_bookings')
        .select('id, event_name, event_type, booking_date, start_time, end_time, status, amount_paid, total_amount, balance_due, currency')
        .eq('lodge_id', lodgeId)
        .in('status', ['reserved', 'confirmed', 'active'])
        .order('booking_date', { ascending: true })
        .limit(100);
      if (error) throw new Error(error.message);
      return data || [];
    }
    catch { return [] }
  })

  // -- Outlets ----------------------------------------------------------------
  ipcMain.handle('outlets:getAll', async () => {
    try { return await db.getOutlets() }
    catch { return [] }
  })

  // -- Inventory --------------------------------------------------------------
  ipcMain.handle('inventory:getItems', async () => {
    try { await requireCapability('inventory.view'); return await db.getInventoryItems() }
    catch (e) {
      console.error('inventory:getItems failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load inventory items right now.')
    }
  })
  // Array-owned metadata is not a reliable Electron IPC contract. Keep the
  // legacy list endpoint for existing operational callers, while giving stock
  // controls an explicit server-read envelope so they never promote a cache
  // value to count/availability truth after structured cloning.
  ipcMain.handle('inventory:getItemsWithReadStatus', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'inventory:getItemsWithReadStatus'>>} */ async () => {
    try {
      await requireCapability('inventory.view')
      const rows = await db.getInventoryItems()
      // getInventoryItems attaches this read-status metadata before returning;
      // this expected view does not validate cache/RPC rows or their source.
      const readStatus = /** @type {import('../shared/desktopIpcContracts.js').ReadMetadataRows|null|undefined} */ (rows)
      return {
        items: Array.isArray(rows) ? rows : [],
        source: readStatus?._source || 'unknown',
        complete: readStatus?._complete === true
      }
    } catch (e) {
      console.error('inventory:getItemsWithReadStatus failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load inventory items right now.')
    }
  })
  ipcMain.handle('inventory:getBarStockAging', async (_, outletId) => {
    try {
      await requireCapability('inventory.view')
      return await db.getBarStockAging(outletId || null)
    } catch (e) {
      console.error('inventory:getBarStockAging failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load stock aging right now.')
    }
  })
  ipcMain.handle('users:sendInvite', /**
   * @param {import('electron').IpcMainInvokeEvent} _
   * @param {string} id
   */ async (_, id) => {
    try {
      await requireCapability('staff.manage')
      const targetUser = /** @type {ManagerStaffScopeUserView | null | undefined} */ (await assertResourceBelongsToCurrentLodge('User', id, db.getUserById))
      assertManagerStaffScope(db.getCurrentUser?.(), targetUser)
      return await db.sendUserInviteOrReset(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  // The domain and catch branches already construct these outer variants; the expected-data views preserve unknown RPC IDs and error values.
  ipcMain.handle('inventory:createItem', /** @returns {Promise<import('../shared/desktopIpcContracts.js').InventoryCreateItemIpcResult>} */ async (_, data) => {
    try {
      await requireCapability('inventory.manage')
      return /** @type {import('../shared/desktopIpcContracts.js').InventoryCreateItemIpcResult} */ (await db.createInventoryItem(data))
    } catch (e) { return /** @type {import('../shared/desktopIpcContracts.js').InventoryCreateItemIpcResult} */ ({ success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }) }
  })
  ipcMain.handle('inventory:updateItem', /** @returns {Promise<import('../shared/desktopIpcContracts.js').InventoryUpdateItemIpcResult>} */ async (_, id, data) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory item', id, db.getInventoryItemById)
      return /** @type {import('../shared/desktopIpcContracts.js').InventoryUpdateItemIpcResult} */ (await db.updateInventoryItem(id, data))
    } catch (e) { return /** @type {import('../shared/desktopIpcContracts.js').InventoryUpdateItemIpcResult} */ ({ success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }) }
  })
  ipcMain.handle('inventory:deleteItem', async (_, id) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory item', id, db.getInventoryItemById)
      return await db.deleteInventoryItem(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  // -- Food & Beverage progressive activation ---------------------------------
  // Module activation is a company preference, not a licence grant. Reads are
  // capability-aware but never infer entitlement from the toggle; the server
  // response carries enabled/entitled/can_manage/reason/version. Activation
  // writes require an online server round-trip and stay audited server-side.
  /** This view preserves the existing raw property reads on thrown F&B result objects; it does not validate them. */
  /** @typedef {{message?: unknown, code?: unknown, blockers?: unknown, server_version?: unknown, server_enabled?: unknown}} FnbHandlerErrorReadView */
  ipcMain.handle('fnb:getModulePreferences', async () => {
    try {
      await requireCapability('pos.view')
      return await db.getFnbModulePreferences()
    } catch (e) {
      console.error('fnb:getModulePreferences failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not load F&B module settings right now.')
    }
  })
  ipcMain.handle('fnb:getCachedModulePreferences', async () => {
    try { return await db.getCachedFnbModulePreferences() }
    catch { return [] }
  })
  ipcMain.handle('fnb:setModulePreference', async (_, moduleKey, enabled, expectedVersion) => {
    try {
      await requireCapability('settings.manage_general')
      return await db.setFnbModulePreference(moduleKey, enabled, expectedVersion ?? null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not update the F&B module.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code, blockers: (/** @type {FnbHandlerErrorReadView} */ (e))?.blockers, server_version: (/** @type {FnbHandlerErrorReadView} */ (e))?.server_version, server_enabled: (/** @type {FnbHandlerErrorReadView} */ (e))?.server_enabled } }
  })
  ipcMain.handle('fnb:getToday', async (_, outletId) => {
    try {
      await requireCapability('pos.view')
      return await db.getFnbToday(outletId || null)
    } catch (e) {
      console.error('fnb:getToday failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Today view is unavailable right now.')
    }
  })
  ipcMain.handle('fnb:getConsolidatedReport', async (_, start, end, outletId) => {
    try {
      await requireCapability('reports.view')
      return await db.getFnbConsolidatedReport(start, end, outletId || null)
    } catch (e) {
      console.error('fnb:getConsolidatedReport failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Consolidated report is unavailable right now.')
    }
  })
  ipcMain.handle('fnb:createRoomServiceOrder', async (_, payload, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.createFnbRoomServiceOrder(payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not create the room-service order.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getRoomServiceQueue', async (_, outletId, includeClosed) => {
    try {
      await requireCapability('pos.manage')
      return await db.getFnbRoomServiceQueue(outletId || null, includeClosed === true)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Room-service queue is unavailable.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getMealEntitlements', async (_, includeDepleted) => {
    try {
      await requireCapability('pos.manage')
      return await db.getFnbMealEntitlements(includeDepleted === true)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Meal plans are unavailable.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getFoodSafetyTemplates', async () => {
    try {
      await requireCapability('pos.manage')
      return await db.getFnbFoodSafetyTemplates()
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Check templates are unavailable.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getCorrectiveQueue', async (_, includeClosed) => {
    try {
      await requireCapability('pos.manage')
      return await db.getFnbCorrectiveQueue(includeClosed === true)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Corrective actions are unavailable.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:createFoodSafetyTemplate', async (_, payload, operationId) => {
    try {
      await requireCapability('settings.manage_general')
      return await db.createFnbFoodSafetyTemplate(payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not create the check template.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getSupplierInvoices', async () => {
    try {
      await requireCapability('inventory.manage')
      return await db.getFnbSupplierInvoices()
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Supplier invoices are unavailable.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:updateRoomServiceStatus', async (_, orderId, toStatus, payload, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.updateFnbRoomServiceStatus(orderId, toStatus, payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not update the room-service order.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:createMealEntitlement', async (_, payload, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.createFnbMealEntitlement(payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not grant the meal plan.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:redeemMeal', async (_, entitlementId, payload, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.redeemFnbMeal(entitlementId, payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not redeem the meal.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:createTemperatureLog', async (_, payload, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.createFnbTemperatureLog(payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not record the temperature.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:closeCorrectiveAction', async (_, actionId, closeNote, operationId) => {
    try {
      await requireCapability('pos.manage')
      return await db.closeFnbCorrectiveAction(actionId, closeNote, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not close the corrective action.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:captureSupplierInvoice', async (_, payload, operationId) => {
    try {
      await requireCapability('inventory.manage')
      return await db.captureFnbSupplierInvoice(payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not capture the supplier invoice.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:approveInvoiceMatch', async (_, invoiceId, approve, note, operationId) => {
    try {
      await requireCapability('inventory.manage')
      return await db.approveFnbInvoiceMatch(invoiceId, approve, note || null, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not decide the invoice match.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:handoffInvoiceToAccounting', async (_, invoiceId, operationId) => {
    try {
      await requireCapability('inventory.manage')
      return await db.handoffFnbInvoiceToAccounting(invoiceId, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not hand the invoice to accounting.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('fnb:getDemandRecommendations', async (_, date, outletId) => {
    try {
      await requireCapability('inventory.view')
      return await db.getFnbDemandRecommendations(date, outletId || null)
    } catch (e) {
      console.error('fnb:getDemandRecommendations failed:', e)
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Demand planning is unavailable right now.')
    }
  })
  ipcMain.handle('fnb:approveDemandRecommendation', async (_, recommendationKey, action, payload, operationId) => {
    try {
      await requireCapability('inventory.manage')
      return await db.approveFnbDemandRecommendation(recommendationKey, action, payload || {}, operationId || null)
    } catch (e) { return { success: false, error: (/** @type {FnbHandlerErrorReadView} */ (e))?.message || 'Could not approve the recommendation.', code: (/** @type {FnbHandlerErrorReadView} */ (e))?.code } }
  })
  ipcMain.handle('inventory:discardDraft', async (_, id) => {
    try {
      await requireCapability('inventory.manage')
      return await db.discardDraft(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('inventory:addPurchase', async (_, data) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory item', data?.item_id, db.getInventoryItemById)
      return await db.addInventoryPurchase(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('inventory:getPurchases', async (_, itemId) => {
    try { await requireCapability('inventory.view'); await assertResourceBelongsToCurrentLodge('Inventory item', itemId, db.getInventoryItemById); return await db.getInventoryPurchases(itemId) }
    catch (e) {
      console.error('inventory:getPurchases failed:', e)
      return []
    }
  })
  /**
   * Success is { success:true, new_stock }, with offline additionally marked
   * offline:true; an invalid delta returns { success:false, error }, and
   * caught capability/scope/RPC errors preserve their raw `.message` value.
   * The domain method is the producer for this expected result view; server
   * stock values remain unvalidated.
   */
  ipcMain.handle('inventory:adjustStock', /** @returns {Promise<InventoryAdjustStockIpcResult>} */ async (_, itemId, delta, notes, managerPin, adjustmentId) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory item', itemId, db.getInventoryItemById)
      return /** @type {InventoryAdjustStockIpcResult} */ (await db.adjustInventoryStock(itemId, delta, notes, adjustmentId))
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('inventory:getMovements', async (_, filters) => {
    try {
      await requireCapability('inventory.view')
      if (filters?.item_id) await assertResourceBelongsToCurrentLodge('Inventory item', filters.item_id, db.getInventoryItemById)
      return await db.getInventoryMovements(filters || {})
    } catch (e) {
      console.error('inventory:getMovements failed:', e)
      return []
    }
  })
  ipcMain.handle('inventory:postBarPhysicalCount', async (_, payload = {}) => {
    try {
      await requireCapability('inventory.manage')
      return await db.postBarPhysicalCount(payload || {})
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not post the physical count.' } }
  })
  ipcMain.handle('inventory:postBarSimpleDelivery', async (_, payload = {}) => {
    try {
      await requireCapability('inventory.manage')
      return await db.postBarSimpleDelivery(payload || {})
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not receive the delivery.' } }
  })
  ipcMain.handle('inventory:getBarStockCountHistory', async (_, outletId, limit) => {
    try {
      await requireCapability('inventory.view')
      return await db.getBarStockCountHistory(outletId || null, limit)
    } catch (e) { throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not load the stock operation history.') }
  })
  ipcMain.handle('inventory:findByBarcode', async (_, barcode, outletId) => {
    try {
      await requireCapability('inventory.view')
      return await db.findInventoryItemByBarcode(barcode, outletId || null)
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not look up that barcode.' } }
  })
  ipcMain.handle('inventory:printBarcodeLabels', /** @returns {Promise<import('../shared/desktopIpcContracts.js').InventoryBarcodeLabelPrintIpcResult>} */ async (_, labels = []) => {
    try {
      await requireCapability('inventory.manage')
      const hardware = /** @type {InventoryBarcodeLabelHardwareExpectedData} */ (await db.getPosHardwareSettings().catch(() => ({})))
      // The renderer supplies identifiers only. Re-read canonical, lodge/outlet
      // scoped item data in main so a renderer cannot print arbitrary text or
      // another outlet's barcode.
      const ids = (Array.isArray(labels) ? labels : [])
        .map((entry) => typeof entry === 'string' ? entry : entry?.item_id || entry?.itemId || entry?.id)
        .map((value) => String(value || '').trim())
        .filter((value, index, values) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) && values.indexOf(value) === index)
        .slice(0, 500)
      const allowedOutlets = db.getUserPosOutletFilter()
      const canonical = []
      for (const id of ids) {
        const item = await db.getInventoryItemById(id)
        if (!item?.barcode) continue
        if (allowedOutlets !== null && (!item.outlet_id || !allowedOutlets.map(String).includes(String(item.outlet_id)))) continue
        canonical.push({ name: item.name, barcode: item.barcode })
      }
      if (!canonical.length) return { success: false, error: 'No selected stock item with a valid barcode is available in your outlet scope.' }
      const result = /** @type {InventoryBarcodeLabelPrintResultReadView} */ (await printBarcodeLabels({ labels: canonical, settings: hardware }))
      await db.recordPosHardwareEvent?.('barcode_label_print', {
        success: result?.success === true,
        printed: result?.printed || 0,
        target: result?.target || hardware?.escpos_printer_path || null,
        error: result?.error || null
      }).catch(() => {})
      return result
    } catch (e) { return { success: false, error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not print barcode labels.' } }
  })
  ipcMain.handle('inventory:getMovementsWithReadStatus', async (_, filters = {}) => {
    try {
      await requireCapability('inventory.view')
      const itemId = filters?.item_id || filters?.itemId || null
      const outletFilter = db.getUserPosOutletFilter()
      if (!itemId) {
        // Lodge-wide movement ledger for the Waste card and waste export
        // sections: the domain read supports item-less queries, and decorated
        // rows carry outlet_id, so scope them to the operator outlet instead
        // of refusing the call. Single-item scoping below is unchanged.
        const result = await db.getInventoryMovementsWithReadStatus({
          ...(filters || {}),
          item_id: null,
          limit: Math.min(500, Math.max(1, Number(filters?.limit || 500)))
        })
        const rows = Array.isArray(result?.rows) ? /** @type {InventoryMovementOutletReadView[]} */ (result.rows) : []
        const scoped = outletFilter !== null
          ? rows.filter((row) => outletFilter.map(String).includes(String(row?.outlet_id || '')))
          : rows
        return { ...result, rows: scoped }
      }
      const item = await assertResourceBelongsToCurrentLodge('Inventory item', itemId, db.getInventoryItemById)
      if (outletFilter !== null && (!item?.outlet_id || !outletFilter.map(String).includes(String(item.outlet_id)))) {
        throw new Error('Access denied: this inventory item is outside the operator outlet scope.')
      }
      return await db.getInventoryMovementsWithReadStatus({
        ...(filters || {}),
        item_id: itemId,
        limit: Math.min(200, Math.max(1, Number(filters?.limit || 50)))
      })
    } catch (e) {
      console.error('inventory:getMovementsWithReadStatus failed:', e)
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not load item movement history right now.')
    }
  })
  ipcMain.handle('inventory:getStocktakes', async (_, limit) => {
    try { await requireCapability('inventory.view'); return await db.getInventoryStocktakes(limit) }
    catch (e) {
      console.error('inventory:getStocktakes failed:', e)
      return []
    }
  })
  ipcMain.handle('inventory:getRestaurantStockSnapshot', async (_, movementDate) => {
    try {
      await requireCapability('inventory.view')
      const [items, lowStock, movements, stocktakes] = await Promise.all([
        db.getInventoryItems().catch(() => []),
        db.getLowStockItems().catch(() => []),
        db.getInventoryMovements({ limit: 200, start_date: movementDate, end_date: movementDate }).catch(() => []),
        db.getInventoryStocktakes(12).catch(() => [])
      ])
      // A single JSON string keeps the live stock dashboard resilient when a
      // cached row or database client value is not structured-cloneable.
      return JSON.stringify({
        items: Array.isArray(items) ? items : [],
        lowStock: Array.isArray(lowStock) ? lowStock : [],
        movements: Array.isArray(movements) ? movements : [],
        stocktakes: Array.isArray(stocktakes) ? stocktakes : []
      })
    } catch (e) {
      return JSON.stringify({ items: [], lowStock: [], movements: [], stocktakes: [], error: (/** @type {IpcCaughtErrorExpectedView} */ (e))?.message || 'Could not load restaurant inventory.' })
    }
  })
  ipcMain.handle('inventory:createStocktake', async (_, data) => {
    try {
      await requireCapability('inventory.manage')
      return await db.createInventoryStocktakeSession(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('inventory:getStocktake', async (_, stocktakeId) => {
    try { await requireCapability('inventory.view'); await assertResourceBelongsToCurrentLodge('Inventory stocktake', stocktakeId, db.getInventoryStocktakeById); return await db.getInventoryStocktakeSession(stocktakeId) }
    catch (e) {
      console.error('inventory:getStocktake failed:', e)
      return null
    }
  })
  ipcMain.handle('inventory:saveStocktakeCounts', async (_, stocktakeId, lines) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory stocktake', stocktakeId, db.getInventoryStocktakeById)
      return await db.saveInventoryStocktakeCounts(stocktakeId, lines)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('inventory:postStocktake', async (_, stocktakeId, notes) => {
    try {
      await requireCapability('inventory.manage')
      await assertResourceBelongsToCurrentLodge('Inventory stocktake', stocktakeId, db.getInventoryStocktakeById)
      return await db.postInventoryStocktakeSession(stocktakeId, notes)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Room Supplies ----------------------------------------------------------
  ipcMain.handle('supplies:getItems', async () => {
    try { await requireCapability('supplies.view'); return await db.getSupplyItems().catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('supplies:createItem', async (_, data) => {
    await requireCapability('supplies.manage')
    return await db.createSupplyItem(data)
  })
  ipcMain.handle('supplies:updateItem', async (_, id, data) => {
    await requireCapability('supplies.manage')
    await assertResourceBelongsToCurrentLodge('Supply item', id, db.getSupplyItemById)
    return await db.updateSupplyItem(id, data)
  })
  ipcMain.handle('supplies:deleteItem', async (_, id) => {
    await requireCapability('supplies.manage')
    await assertResourceBelongsToCurrentLodge('Supply item', id, db.getSupplyItemById)
    return await db.deleteSupplyItem(id)
  })
  ipcMain.handle('supplies:addPurchase', async (_, data) => {
    await requireCapability('supplies.manage')
    await assertResourceBelongsToCurrentLodge('Supply item', data?.item_id, db.getSupplyItemById)
    return await db.addSupplyPurchase(data)
  })
  ipcMain.handle('supplies:getPurchases', async (_, itemId) => {
    try { await requireCapability('supplies.view'); await assertResourceBelongsToCurrentLodge('Supply item', itemId, db.getSupplyItemById); return await db.getSupplyPurchases(itemId).catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('supplies:adjustStock', async (_, itemId, delta, notes, managerPin) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply item', itemId, db.getSupplyItemById)
      return await db.adjustSupplyStock(itemId, delta, notes, managerPin)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:getRoomStock', async () => {
    try { await requireCapability('supplies.view'); return await db.getRoomSupplyStock().catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('supplies:loadToRoom', async (_, data) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply item', data?.item_id, db.getSupplyItemById)
      await assertResourceBelongsToCurrentLodge('Room', data?.room_id, db.getRoomById)
      return await db.loadSupplyToRoom(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:useInRoom', async (_, data) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply item', data?.item_id, db.getSupplyItemById)
      await assertResourceBelongsToCurrentLodge('Room', data?.room_id, db.getRoomById)
      return await db.useSupplyInRoom(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:returnFromRoom', async (_, data) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply item', data?.item_id, db.getSupplyItemById)
      await assertResourceBelongsToCurrentLodge('Room', data?.room_id, db.getRoomById)
      return await db.returnSupplyFromRoom(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:getMovements', async (_, limit) => {
    try { await requireCapability('supplies.view'); return await db.getSupplyMovements(limit).catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('supplies:saveAllocations', async (_, weekStart, allocations) => {
    await requireCapability('supplies.manage')
    return await db.saveRoomSupplyAllocations(weekStart, allocations)
  })
  ipcMain.handle('supplies:getAllocations', async (_, start, end) => {
    try { await requireCapability('supplies.view'); return await db.getRoomSupplyAllocations(start, end).catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('supplies:getWeekAllocations', async (_, weekStart) => {
    try { await requireCapability('supplies.view'); return await db.getSupplyAllocationsForWeek(weekStart).catch(() => []) }
    catch { return [] }
  })
  /** Expected renderer-built allocation rows, based on RoomSupplies buildReportExportPayload and the supplies query projection. This is an unvalidated IPC read view. */
  /** @typedef {{entry_date?: string|null, week_start?: string|null, room_number?: string|null, supply_name?: string, supply_category?: string, units_used: number|string, supply_unit?: string, unit_cost?: number|string, total_cost: number|string}} SuppliesExportAllocationExpectedView */
  /** RoomSupplies creates room totals with `room_number` (possibly undefined) and numeric `total`; extra read fields retain existing fallback handling. IPC data remains unvalidated. */
  /** @typedef {{room_number?: string|null, total: number, total_cost?: number|string, item_count?: number|string, total_units?: number|string}} SuppliesExportRoomExpectedView */
  /** RoomSupplies creates item totals with a possibly undefined display name/unit and numeric aggregates; `room_count` remains a fallback read. */
  /** @typedef {{name: string|undefined, unit: string|undefined, total_units: number, room_count?: number|string, total_cost: number}} SuppliesExportItemExpectedView */
  /** RoomSupplies.buildReportExportPayload always sends these fields. This is an expected IPC view only; it does not validate runtime payloads. */
  /** @typedef {{reportTitle: string, start: string, end: string, currency: string, allocations: SuppliesExportAllocationExpectedView[], byRoom: SuppliesExportRoomExpectedView[], byItem: SuppliesExportItemExpectedView[], grandTotal: number, lodgeName: string, companyName: string, generatedAt: string}} SuppliesExportPayloadExpectedView */
  /** Empty IPC argument variant is the existing callback default, not validation or a runtime fallback change. @typedef {SuppliesExportPayloadExpectedView | Record<string, undefined>} SuppliesExportPayloadInputExpectedView */
  ipcMain.handle('supplies:exportReport', /** @param {import('electron').IpcMainInvokeEvent} event @param {SuppliesExportPayloadInputExpectedView} payload */ async (event, payload = {}) => {
    try {
      await requireCapability('supplies.view')
      const win = BrowserWindow.fromWebContents(event.sender)
      const reportTitle = payload.reportTitle || 'Room Supplies Cost Report'
      const period = payload.start && payload.end ? `${payload.start}-to-${payload.end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(win, {
        title: `Export ${reportTitle} to Excel`,
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle, period, extension: 'xlsx' }),
        filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
      })
      if (canceled || !filePath) return { success: false }

      const currency = payload.currency || 'P'
      const allocations = Array.isArray(payload.allocations) ? payload.allocations : []
      const byRoom = Array.isArray(payload.byRoom) ? payload.byRoom : []
      const byItem = Array.isArray(payload.byItem) ? payload.byItem : []
      const grandTotal = Number(payload.grandTotal || 0)
      const resolvedLodge = payload.lodgeName || payload.companyName || APP_BRAND_NAME
      const resolvedCompany = payload.companyName && payload.companyName !== resolvedLodge ? payload.companyName : ''
      const generatedAt = payload.generatedAt || new Date().toLocaleString()

      const wb = XLSX.utils.book_new()

      const summaryRows = [
        [`${resolvedLodge} - ${reportTitle}`],
        ...buildWorkbookMetaRows({
          lodgeName: resolvedLodge,
          companyName: resolvedCompany,
          periodLabel: `${payload.start || ''} to ${payload.end || ''}`,
          generatedAt
        }),
        [],
        ['Metric', 'Value'],
        ['Total Supply Cost', `${currency} ${grandTotal.toFixed(2)}`],
        ['Rooms Captured', byRoom.length],
        ['Supply Items Used', byItem.length],
        ['Usage Entries Logged', allocations.length]
      ]
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Summary')

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(
          allocations.map((row) => ({
            'Date': row.entry_date || row.week_start || '',
            'Room': row.room_number || '',
            'Supply Item': row.supply_name || '',
            'Category': row.supply_category || '',
            'Units Used': Number(row.units_used || 0),
            'Unit': row.supply_unit || '',
            [`Unit Cost (${currency})`]: Number(row.unit_cost || 0),
            [`Total Cost (${currency})`]: Number(row.total_cost || 0)
          }))
        ),
        'Usage Entries'
      )

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(
          byRoom.map((row) => ({
            'Room': row.room_number || '',
            [`Supply Cost (${currency})`]: Number(row.total || row.total_cost || 0),
            'Items Logged': Number(row.item_count || 0),
            'Units Used': Number(row.total_units || 0)
          }))
        ),
        'Cost By Room'
      )

      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(
          byItem.map((row) => ({
            'Supply Item': row.name || '',
            'Unit': row.unit || '',
            'Units Used': Number(row.total_units || 0),
            'Rooms Logged': Number(row.room_count || 0),
            [`Total Cost (${currency})`]: Number(row.total_cost || 0)
          }))
        ),
        'Cost By Item'
      )

      XLSX.writeFile(wb, filePath)
      return { success: true, filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('supplies:exportReportPdf', /** @param {import('electron').IpcMainInvokeEvent} event @param {SuppliesExportPayloadInputExpectedView} payload */ async (event, payload = {}) => {
    try {
      await requireCapability('supplies.view')
      const parentWin = BrowserWindow.fromWebContents(event.sender)
      const reportTitle = payload.reportTitle || 'Room Supplies Cost Report'
      const period = payload.start && payload.end ? `${payload.start}-to-${payload.end}` : ''
      const { filePath, canceled } = await showSaveDialogForWindow(parentWin, {
        title: `Export ${reportTitle} as PDF`,
        defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle, period, extension: 'pdf' }),
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
      if (canceled || !filePath) return { success: false }

      const html = buildRoomSuppliesPdfHtml({
        reportTitle,
        lodgeName: payload.lodgeName || '',
        companyName: payload.companyName || '',
        periodLabel: `${payload.start || ''} to ${payload.end || ''}`,
        generatedAt: payload.generatedAt || new Date().toLocaleString(),
        currency: payload.currency || 'P',
        grandTotal: Number(payload.grandTotal || 0),
        allocations: Array.isArray(payload.allocations) ? payload.allocations : [],
        byRoom: Array.isArray(payload.byRoom) ? payload.byRoom : [],
        byItem: Array.isArray(payload.byItem) ? payload.byItem : []
      })
      const pdfBuffer = await renderHtmlToPdfBuffer(html, {
        pageSize: 'A4',
        printBackground: true,
        margins: { marginType: 'default' }
      }, { minTextLength: 20 })
      fs.writeFileSync(filePath, pdfBuffer)
      return { success: true, filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })
  ipcMain.handle('supplies:getStocktakes', async (_, limit) => {
    try { await requireCapability('supplies.view'); return await db.getSupplyStocktakes(limit) }
    catch (e) {
      console.error('supplies:getStocktakes failed:', e)
      return []
    }
  })
  ipcMain.handle('supplies:getRoomStocktakes', async (_, limit) => {
    try { await requireCapability('supplies.view'); return await db.getRoomSupplyStocktakes(limit) }
    catch (e) {
      console.error('supplies:getRoomStocktakes failed:', e)
      return []
    }
  })
  ipcMain.handle('supplies:createStocktake', async (_, data) => {
    try {
      await requireCapability('supplies.manage')
      return await db.createSupplyStocktakeSession(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:createRoomStocktake', async (_, data) => {
    try {
      await requireCapability('supplies.manage')
      return await db.createRoomSupplyStocktakeSession(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:getStocktake', async (_, stocktakeId) => {
    try { await requireCapability('supplies.view'); await assertResourceBelongsToCurrentLodge('Supply stocktake', stocktakeId, db.getSupplyStocktakeById); return await db.getSupplyStocktakeSession(stocktakeId) }
    catch (e) {
      console.error('supplies:getStocktake failed:', e)
      return null
    }
  })
  ipcMain.handle('supplies:getRoomStocktake', async (_, stocktakeId) => {
    try { await requireCapability('supplies.view'); await assertResourceBelongsToCurrentLodge('Room supply stocktake', stocktakeId, db.getRoomSupplyStocktakeById); return await db.getRoomSupplyStocktakeSession(stocktakeId) }
    catch (e) {
      console.error('supplies:getRoomStocktake failed:', e)
      return null
    }
  })
  ipcMain.handle('supplies:saveStocktakeCounts', async (_, stocktakeId, lines) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply stocktake', stocktakeId, db.getSupplyStocktakeById)
      return await db.saveSupplyStocktakeCounts(stocktakeId, lines)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:saveRoomStocktakeCounts', async (_, stocktakeId, lines) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Room supply stocktake', stocktakeId, db.getRoomSupplyStocktakeById)
      return await db.saveRoomSupplyStocktakeCounts(stocktakeId, lines)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:postStocktake', async (_, stocktakeId, notes) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Supply stocktake', stocktakeId, db.getSupplyStocktakeById)
      return await db.postSupplyStocktakeSession(stocktakeId, notes)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:postRoomStocktake', async (_, stocktakeId, notes) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Room supply stocktake', stocktakeId, db.getRoomSupplyStocktakeById)
      return await db.postRoomSupplyStocktakeSession(stocktakeId, notes)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('supplies:addRoomStocktakeLine', async (_, stocktakeId, data) => {
    try {
      await requireCapability('supplies.manage')
      await assertResourceBelongsToCurrentLodge('Room supply stocktake', stocktakeId, db.getRoomSupplyStocktakeById)
      if (data?.item_id) await assertResourceBelongsToCurrentLodge('Supply item', data.item_id, db.getSupplyItemById)
      if (data?.room_id) await assertResourceBelongsToCurrentLodge('Room', data.room_id, db.getRoomById)
      return await db.addRoomSupplyStocktakeLine(stocktakeId, data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Conference Bookings ----------------------------------------------------
  ipcMain.handle('conference:getAll', async (_, start, end) => {
    const authRequestContext = db.getAuthRequestContext?.()
    try { await requireCapability('conference.view'); return await db.getConferenceBookings(start, end) }
    catch (error) { await db.reportAuthRequestFailure?.(error, 'conference:getAll', authRequestContext); throw error }
  })
  ipcMain.handle('conference:create', async (_, data) => {
    await requireCapability('conference.manage')
    return await db.createConferenceBooking(data)
  })
  ipcMain.handle('conference:update', async (_, id, data) => {
    await requireCapability('conference.manage')
    await assertResourceBelongsToCurrentLodge('Conference booking', id, db.getConferenceBookingById)
    return await db.updateConferenceBooking(id, data)
  })
  ipcMain.handle('conference:delete', async (_, id) => {
    await requireCapability('conference.manage')
    await assertResourceBelongsToCurrentLodge('Conference booking', id, db.getConferenceBookingById)
    return await db.deleteConferenceBooking(id)
  })
  ipcMain.handle('conference:updatePayment', async (_, id, amount, method, intentKey) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Conference booking', id, db.getConferenceBookingById)
    return await db.updateConferenceBookingPayment(id, amount, method, 'payment', null, intentKey)
  })

  // -- Events & Venues -----------------------------------------------------
  ipcMain.handle('events:getAll', async (_, start, end) => {
    const authRequestContext = db.getAuthRequestContext?.()
    try { await requireCapability('conference.view'); return await db.getEventBookings(start, end) }
    catch (error) { await db.reportAuthRequestFailure?.(error, 'events:getAll', authRequestContext); throw error }
  })
  ipcMain.handle('events:getById', async (_, id) => {
    await requireCapability('conference.view')
    return await db.getEventBookingById(id)
  })
  ipcMain.handle('events:getDetails', async (_, id) => {
    const authRequestContext = db.getAuthRequestContext?.()
    try {
      await requireCapability('conference.view')
      return await db.getEventBookingDetails(id)
    } catch (error) { await db.reportAuthRequestFailure?.(error, 'events:getDetails', authRequestContext); throw error }
  })
  ipcMain.handle('events:create', async (_, data) => {
    await requireCapability('conference.manage')
    return await db.createEventVenueBooking(data)
  })
  ipcMain.handle('events:update', async (_, id, data) => {
    await requireCapability('conference.manage')
    await assertResourceBelongsToCurrentLodge('Event booking', id, db.getEventBookingById)
    return await db.updateEventBooking(id, data)
  })
  ipcMain.handle('events:cancel', async (_, id, reason, cancelLinkedRooms) => {
    await requireCapability('conference.manage')
    await assertResourceBelongsToCurrentLodge('Event booking', id, db.getEventBookingById)
    return await db.cancelEventBooking(id, reason, cancelLinkedRooms)
  })
  ipcMain.handle('events:addLineItem', async (_, data) => {
    await requireCapability('conference.manage')
    return await db.addEventLineItem(data)
  })
  ipcMain.handle('events:voidLineItem', async (_, lineItemId, reason) => {
    await requireCapability('payments.record')
    return await db.voidEventLineItem(lineItemId, reason)
  })
  ipcMain.handle('events:updatePayment', async (_, id, amount, method, type, intentKey) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Event booking', id, db.getEventBookingById)
    return await db.updateEventPayment(id, amount, method, type, intentKey)
  })
  ipcMain.handle('events:voidDuplicateEventPayment', async (_, input) => {
    const authRequestContext = db.getAuthRequestContext?.()
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A duplicate receipt correction request is required')
      const user = await db.validateCurrentSession()
      const auth = db.getAuthRuntimeStatus?.()
      if (!user || auth?.status !== 'authenticated' || auth?.reason !== 'server_validation_succeeded' || auth?.tokenPresent !== true || auth?.clientBound !== true) {
        throw new Error('Server verification is unavailable. Reconnect and verify Lodge access before correcting a receipt.')
      }
      requireRole('finance', 'manager', 'admin', 'super_admin')
      await requireCapability('payments.record')
      requireStablePrepaymentOperation({ idempotencyKey: input.p_idempotency_key }, 'event duplicate-payment correction')
      requirePrepaymentReason({ reason: input.p_reason }, 'correction')
      if (typeof input.p_event_id !== 'string' || !input.p_event_id.trim()) throw new Error('Event booking ID is required')
      await assertResourceBelongsToCurrentLodge('Event booking', input.p_event_id, db.getEventBookingById)
      return await db.voidDuplicateEventPayment(input)
    } catch (error) {
      await db.reportAuthRequestFailure?.(error, 'events:voidDuplicateEventPayment', authRequestContext)
      throw error
    }
  })
  ipcMain.handle('events:getPendingPaymentIntent', async (_, id) => {
    await requireCapability('conference.view')
    await assertResourceBelongsToCurrentLodge('Event booking', id, db.getEventBookingById)
    return db.getPendingEventPaymentIntent(id)
  })
  ipcMain.handle('events:recordInvoicePayment', async (_, id, amount, method, intentKey) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Event booking', id, db.getEventBookingById)
    return await db.recordEventInvoicePayment(id, amount, method, intentKey)
  })
  ipcMain.handle('events:checkAvailability', async (_, resourceKey, startAt, endAt, excludeEventId) => {
    await requireCapability('conference.view')
    return await db.checkEventResourceAvailability(resourceKey, startAt, endAt, excludeEventId)
  })
  ipcMain.handle('events:getVenuePackages', async (_, category, activeOnly) => {
    try { return await db.getVenuePackages(category, activeOnly) }
    catch { return [] }
  })
  ipcMain.handle('events:createVenuePackage', async (_, data) => {
    try {
      await requireCapability('conference.manage')
      return await db.createVenuePackage(data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('events:updateVenuePackage', async (_, id, data) => {
    try {
      await requireCapability('conference.manage')
      return await db.updateVenuePackage(id, data)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('events:deleteVenuePackage', async (_, id) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('conference.manage')
      return await db.deleteVenuePackage(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('events:applyPackage', async (_, packageId, eventBookingId, quantity, intentKey) => {
    try {
      await requireCapability('conference.manage')
      return await db.applyVenuePackageToEvent(packageId, eventBookingId, quantity, intentKey)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Venue Management (Phase 6 depth) ------------------------------------
  /** @typedef {{message?: unknown}} VenueManagementCaughtErrorExpectedData */
  ipcMain.handle('venueManagement:getEventLeads', async (_, status) => {
    try { await requireCapability('venue_management.view'); return await db.getEventLeads(status) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:createEventLead', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.createEventLead(data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:updateEventLead', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.updateEventLead(id, data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:convertLeadToBooking', async (_, leadId) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.convertLeadToBooking(leadId) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getVenueAvailabilityRules', async (_, resourceKey) => {
    try { await requireCapability('venue_management.view'); return await db.getVenueAvailabilityRules(resourceKey) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:upsertVenueAvailabilityRule', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.upsertVenueAvailabilityRule(data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getVenueAvailabilityCalendar', async (_, resourceKey, startDate, endDate) => {
    try { await requireCapability('venue_management.view'); return await db.getVenueAvailabilityCalendar(resourceKey, startDate, endDate) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getRunSheet', async (_, eventBookingId) => {
    try { await requireCapability('venue_management.view'); return await db.getRunSheet(eventBookingId) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:createRunSheet', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.createRunSheet(data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:updateRunSheet', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.updateRunSheet(id, data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:finalizeRunSheet', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.finalizeRunSheet(id) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:executeRunSheet', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.executeRunSheet(id) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getEventSuppliers', async (_, eventBookingId) => {
    try { await requireCapability('venue_management.view'); return await db.getEventSuppliers(eventBookingId) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:createSupplierEntry', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.createSupplierEntry(data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:updateSupplierEntry', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.updateSupplierEntry(id, data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:updateSupplierStatus', async (_, id, status, actualAmount) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.updateSupplierStatus(id, status, actualAmount) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getDepositMilestones', async (_, eventBookingId) => {
    try { await requireCapability('venue_management.view'); return await db.getDepositMilestones(eventBookingId) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:createDepositMilestone', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.createDepositMilestone(data) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:markMilestonePaid', async (_, id, paidDate, method, reference) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.markMilestonePaid(id, paidDate, method, reference) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:waiveMilestone', async (_, id, reason) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.waiveMilestone(id, reason) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:settleEvent', async (_, eventBookingId, idempotencyKey, adjustmentAmount, adjustmentType, adjustmentReason, notes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('venue_management.manage'); return await db.settleEvent(eventBookingId, idempotencyKey, adjustmentAmount, adjustmentType, adjustmentReason, notes) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getEventProfitability', async (_, eventBookingId) => {
    try { await requireCapability('venue_management.view'); return await db.getEventProfitability(eventBookingId) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })
  ipcMain.handle('venueManagement:getVenueProfitabilityReport', async (_, startDate, endDate) => {
    try { await requireCapability('venue_management.view'); return await db.getVenueProfitabilityReport(startDate, endDate) }
    catch (e) { return { success: false, error: /** @type {VenueManagementCaughtErrorExpectedData} */ (e).message } }
  })

  // -- Day Use Entries -------------------------------------------------------
  ipcMain.handle('dayuse:getAll', async (_, start, end) => {
    try {
      await requireCapability('pool.view')
      return await db.getDayUseEntries(start, end)
    } catch (e) {
      // A failed read must not look like an empty day. The renderer keeps its
      // last good rows and shows a retry notice instead.
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load Day Use entries')
    }
  })
  ipcMain.handle('dayuse:add', async (_, data) => {
    await requireCapability('pool.manage')
    return await db.addDayUseEntry(data)
  })
  ipcMain.handle('dayuse:delete', async (_, id) => {
    await requireCapability('pool.manage')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.deleteDayUseEntry(id)
  })
  ipcMain.handle('dayuse:updateStatus', async (_, id, status) => {
    await requireCapability('pool.manage')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.updateDayUseEntryStatus(id, status)
  })
  ipcMain.handle('dayuse:settleBalance', async (_, id, method, markCompleted = true) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.settleDayUseEntryBalance(id, method, markCompleted)
  })
  ipcMain.handle('dayuse:summary', async (_, date) => {
    try { await requireCapability('pool.view'); return await db.getDayUseEntrySummary(date).catch(() => ({ total: 0, adults: 0, children: 0, entries: [] })) }
    catch { return { total: 0, adults: 0, children: 0, entries: [] } }
  })
  ipcMain.handle('dayuse:getInventoryItems', async () => {
    try { await requireCapability('pool.manage'); return await db.getDayUseInventoryItems().catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('dayuse:getConfig', async () => {
    try { await requireCapability('pool.view'); return await db.getDayUseConfig() }
    catch { return db.getDayUseConfig().catch(() => ({ templates: [], resources: [] })) }
  })
  ipcMain.handle('dayuse:saveConfig', async (_, data) => {
    await requireCapability('pool.manage')
    return await db.saveDayUseConfig(data, { includeMeta: true })
  })
  ipcMain.handle('dayuse:markChargeOutcome', async (_, id, options) => {
    await requireCapability('pool.manage')
    return await db.markDayUseBookingCharge(id, options)
  })
  ipcMain.handle('dayuse:confirmQueuedCharge', async (_, id, options) => {
    await requireCapability('pool.manage')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.confirmQueuedDayUseCharge(id, options)
  })
  ipcMain.handle('dayuse:resolveBookingCharge', async (_, id, paymentMethod) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.resolveDayUseBookingCharge(id, paymentMethod)
  })
  ipcMain.handle('dayuse:getBillingStatus', async (_, id) => {
    await requireCapability('payments.record')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.getDayUseBillingStatus(id)
  })
  ipcMain.handle('dayuse:updatePaymentMethod', async (_, id, paymentMethod) => {
    await requireCapability('pool.manage')
    await assertResourceBelongsToCurrentLodge('Day use entry', id, db.getDayUseEntryById)
    return await db.updatePoolDayUsePaymentMethod(id, paymentMethod)
  })
  ipcMain.handle('dayuse:getPendingCharges', async () => {
    try {
      await requireCapability('pool.view')
      return await db.getPendingDayUseCharges()
    } catch (e) {
      // Never return an empty recovery list for an unknown financial state.
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load unresolved Day Use charges')
    }
  })

  // -- Analytics & Cost Reports -----------------------------------------------
  ipcMain.handle('reports:posSales', async (_, start, end, outletId) => {
    try { await requireCapability('pos.view'); return await db.getPosRevenueSummary(start, end, outletId) }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load POS sales report') }
  })
  ipcMain.handle('reports:inventorySpend', async (_, start, end, outletId) => {
    try { await requireCapability('inventory.view'); return await db.getInventorySpend(start, end, outletId) }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load inventory spend report') }
  })
  ipcMain.handle('reports:supplySpend', async (_, start, end) => {
    try { await requireCapability('supplies.view'); return await db.getSupplySpend(start, end) }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load supply spend report') }
  })
  ipcMain.handle('inventory:getLowStock', async () => {
    try { await requireCapability('inventory.view'); return await db.getLowStockItems().catch(() => []) }
    catch { return [] }
  })
  ipcMain.handle('reports:nightAudit', async (_, date) => {
    try { await requireCapability('audit.view'); return await db.getNightAudit(date) }
    catch (e) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message || 'Failed to load night audit report') }
  })

  /** Report arrays are expected record projections; arbitrary renderer IPC values remain unvalidated. */
  /** @typedef {Record<string, unknown>} NightAuditExcelRecordExpectedView */
  /** @typedef {Record<string, unknown> & {pos_order_items?: NightAuditExcelRecordExpectedView[]|null}} NightAuditExcelPosOrderExpectedView */
  /** @typedef {{check_ins?: NightAuditExcelRecordExpectedView[]|null, check_outs?: NightAuditExcelRecordExpectedView[]|null, new_bookings?: NightAuditExcelRecordExpectedView[]|null, outstanding?: NightAuditExcelRecordExpectedView[]|null, pos_orders?: NightAuditExcelPosOrderExpectedView[]|null, pos_revenue?: unknown, outstanding_total?: unknown}} NightAuditExcelDataExpectedView */
  ipcMain.handle('reports:saveNightAuditExcel', async (event, payload = {}) => {
    await requireCapability('audit.view')
    const win = BrowserWindow.fromWebContents(event.sender)
    const {
      data = {},
      date = '',
      currency,
      lodgeName = '',
      companyName = '',
      generatedAt = new Date().toLocaleString(),
      reportTitle = 'Night Audit'
    } = payload || {}
    const { filePath, canceled } = await showSaveDialogForWindow(win, {
      title: `Export ${reportTitle} to Excel`,
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle, period: date, extension: 'xlsx' }),
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (canceled || !filePath) return { success: false }
    try {
      const wb = XLSX.utils.book_new()
      const sym = currency || 'P'
      // The source and renderer normally follow getNightAudit, but this view does not validate arbitrary IPC values.
      const safeData = /** @type {NightAuditExcelDataExpectedView} */ (data || {})
      const resolvedLodge = lodgeName || companyName || APP_BRAND_NAME
      const sharedMeta = {
        lodgeName: resolvedLodge,
        companyName,
        periodLabel: date ? `Date: ${date}` : '',
        generatedAt
      }

      // 1. Summary
      const summaryRows = [
        [`${resolvedLodge} - Night Audit Summary`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['Category', 'Count', `Revenue (${sym})`],
        ['Check-ins Today', (safeData.check_ins || []).length, '-'],
        ['Check-outs Today', (safeData.check_outs || []).length, '-'],
        ['New Bookings Created', (safeData.new_bookings || []).length, '-'],
        ['POS Orders Completed', (safeData.pos_orders || []).length, Number(safeData.pos_revenue || 0).toFixed(2)],
        ['Outstanding Balances', (safeData.outstanding || []).length, Number(safeData.outstanding_total || 0).toFixed(2)]
      ]
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Summary')

      // 2. Check-ins
      /** @type {unknown[][]} */ const checkinRows = [
        [`${resolvedLodge} - Check-ins`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['#', 'Guest', 'Room', 'Type', 'Adults', 'Children', `Total (${sym})`, `Paid (${sym})`, 'Status']
      ]
      ;(safeData.check_ins || []).forEach((b) => {
        const roomDisp = b._event_group ? `${b.room_count} rooms` : (b.room_number ? `Room ${b.room_number}` : '-')
        checkinRows.push([
          b.booking_number || '-', b.customer_name, roomDisp, b.room_type || '-',
          b.adults, b.children, Number(b.total_amount || 0).toFixed(2), Number(b.amount_paid || 0).toFixed(2), b.payment_status
        ])
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(checkinRows), 'Check-ins')

      // 3. Check-outs
      /** @type {unknown[][]} */ const checkoutRows = [
        [`${resolvedLodge} - Check-outs`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['#', 'Guest', 'Room', 'Type', 'Adults', 'Children', `Total (${sym})`, `Paid (${sym})`, 'Status']
      ]
      ;(safeData.check_outs || []).forEach((b) => {
        const roomDisp = b._event_group ? `${b.room_count} rooms` : (b.room_number ? `Room ${b.room_number}` : '-')
        checkoutRows.push([
          b.booking_number || '-', b.customer_name, roomDisp, b.room_type || '-',
          b.adults, b.children, Number(b.total_amount || 0).toFixed(2), Number(b.amount_paid || 0).toFixed(2), b.payment_status
        ])
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(checkoutRows), 'Check-outs')

      // 4. New Bookings
      /** @type {unknown[][]} */ const newBookRows = [
        [`${resolvedLodge} - New Bookings`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['#', 'Guest', 'Room', 'Check-in', 'Check-out', `Total (${sym})`, 'Status']
      ]
      ;(safeData.new_bookings || []).forEach((b) => {
        const roomDisp = b._event_group ? `${b.room_count} rooms` : (b.room_number ? `Room ${b.room_number}` : '-')
        newBookRows.push([
          b.booking_number || '-', b.customer_name, roomDisp, b.check_in, b.check_out,
          Number(b.total_amount || 0).toFixed(2), b.status
        ])
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(newBookRows), 'New Bookings')

      // 5. POS
      /** @type {unknown[][]} */ const posRows = [
        [`${resolvedLodge} - POS Orders`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['Time', 'Guest/Room', 'Payment', `Total (${sym})`, 'Items']
      ]
      ;(safeData.pos_orders || []).forEach((o) => {
        // Night-audit producer projects created_at as timestamptz text; this view preserves Date coercion without validating IPC values.
        const time = new Date(/** @type {string} */ (o.created_at)).toLocaleTimeString()
        const items = (o.pos_order_items || []).map((i) => `${i.quantity}x ${i.item_name}`).join(', ')
        posRows.push([time, o.walk_in_name || (o.room_number ? `Room ${o.room_number}` : 'Walk-in'), o.payment_method, Number(o.total || 0).toFixed(2), items])
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(posRows), 'POS Orders')

      // 6. Outstanding
      /** @type {unknown[][]} */ const outstandingRows = [
        [`${resolvedLodge} - Outstanding Balances`],
        ...buildWorkbookMetaRows(sharedMeta),
        ['#', 'Guest', 'Room', 'Check-in', 'Check-out', `Total (${sym})`, `Paid (${sym})`, `Balance (${sym})`]
      ]
      ;(safeData.outstanding || []).forEach((b) => {
        const balance = Math.max(0, Number(b.total_amount || 0) + Number(b.charges_total || 0) - Number(b.amount_paid || 0))
        const roomDisp = b._event_group ? `${b.room_count} rooms` : (b.room_number ? `Room ${b.room_number}` : '-')
        outstandingRows.push([
          b.booking_number || '-', b.customer_name, roomDisp, b.check_in, b.check_out,
          Number(b.total_amount || 0).toFixed(2), Number(b.amount_paid || 0).toFixed(2), balance.toFixed(2)
        ])
      })
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(outstandingRows), 'Outstanding')

      XLSX.writeFile(wb, filePath)
      return { success: true, filePath }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  // -- Settings --------------------------------------------------------------
  ipcMain.handle('settings:get', async () => {
    try { await requireCapability('settings.view'); return await db.getSettings() }
    catch { return null }
  })
  ipcMain.handle('settings:getOutletContext', async () => {
    // Auth-only boot context for outlet-scoped roles (cashier/supervisor) that
    // lack the full-settings capability. Without property_type/hospitality_mode the renderer's
    // RestaurantOnlyRoute defaults to 'lodge' and bounces every /hpos/* route
    // back to '/', which HposLayout bounces to '/hpos/pos' in an infinite
    // navigation loop. Explicit allowlist: routing/mode/identity only, never
    // the full settings row.
    /** @typedef {{lodge_id?: unknown, property_type?: unknown, business_type?: unknown, hospitality_mode?: unknown, operating_mode?: unknown, operating_profile?: unknown, currency?: unknown, lodge_name?: unknown, company_name?: unknown, outlet_name?: unknown, default_outlet_name?: unknown, outlet?: unknown}} OutletContextSettingsExpectedData */
    /** @typedef {{hospitality_mode?: unknown}} OutletContextOperatingProfileExpectedData */
    try {
      if (!getCurrentUserOrRestore()) throw new Error('Not authenticated')
      // The cache/remote settings value is an expected-data view, not runtime
      // validation; retain the existing object guard and field fallbacks.
      const full = /** @type {OutletContextSettingsExpectedData|null} */ (await db.getSettings().catch(() => null))
      if (!full || typeof full !== 'object') return null
      const profile = /** @type {OutletContextOperatingProfileExpectedData} */ (
        full.operating_profile && typeof full.operating_profile === 'object' && !Array.isArray(full.operating_profile)
          ? full.operating_profile
          : {}
      )
      return {
        lodge_id: full.lodge_id || null,
        property_type: full.property_type || null,
        business_type: full.business_type || null,
        hospitality_mode: full.hospitality_mode || profile.hospitality_mode || null,
        operating_mode: full.operating_mode || null,
        operating_profile: profile,
        currency: full.currency || 'P',
        lodge_name: full.lodge_name || '',
        company_name: full.company_name || '',
        outlet_name: full.outlet_name || null,
        default_outlet_name: full.default_outlet_name || null,
        outlet: full.outlet || null
      }
    } catch { return null }
  })
  ipcMain.handle('settings:save', /** @returns {Promise<import('../shared/desktopIpcContracts.js').SettingsSaveIpcResult>} */ async (_, data) => {
    try {
      await requireCapability('settings.manage_general')
      const previousPolicy = getTillOperatorPolicy(await db.getSettings().catch(() => ({})))
      const savedResult = await db.saveSettings(data, { includeMeta: true })
      const saved = savedResult?.data || savedResult
      const saveMeta = savedResult?.meta || {
        persistence: state.isOnline ? 'remote' : 'device_only',
        online: state.isOnline === true,
        pending: state.isOnline !== true,
        skippedColumns: [],
        warnings: []
      }
      const nextPolicy = getTillOperatorPolicy(saved || data || {})
      if (previousPolicy.mode !== nextPolicy.mode || previousPolicy.inactivityMinutes !== nextPolicy.inactivityMinutes) {
        sharedTillOperatorSessions.clearAll()
        await db.recordPosAudit?.('till_operator_policy_changed', {
          entity_type: 'settings',
          entity_id: saved?.lodge_id || data?.lodge_id || null,
          details: {
            before: previousPolicy,
            after: nextPolicy,
            source: 'settings'
          }
        })
      }
      return { success: true, data: saved, meta: saveMeta }
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('settings:updateOperatingProfile', async (_, profile) => {
    try {
      const requestedProfile = profile && typeof profile === 'object' ? { ...profile } : {}
      await requireCapability('settings.manage_general')
      const offline = state.isOnline === false
      const deviceOnlyMeta = {
        persistence: 'device_only',
        online: false,
        pending: true,
        retryRequired: true,
        warnings: ['This computer is offline. The operating profile was saved here only and was not sent to the server. Save again when back online.']
      }
      if (Object.prototype.hasOwnProperty.call(requestedProfile, 'till_operator_policy')) {
        const previousPolicy = getTillOperatorPolicy(await db.getSettings().catch(() => ({})))
        const savedProfile = await db.updateOperatingProfile(requestedProfile)
        const nextPolicy = getTillOperatorPolicy(savedProfile || requestedProfile)
        if (previousPolicy.mode !== nextPolicy.mode || previousPolicy.inactivityMinutes !== nextPolicy.inactivityMinutes) {
          sharedTillOperatorSessions.clearAll()
          await db.recordPosAudit?.('till_operator_policy_changed', {
            entity_type: 'settings',
            entity_id: state.lodgeId || null,
            details: { before: previousPolicy, after: nextPolicy, source: 'operating_profile' }
          })
        }
        return offline
          ? { success: true, data: savedProfile, meta: deviceOnlyMeta }
          : { success: true, data: savedProfile }
      }
      const saved = await db.updateOperatingProfile(requestedProfile)
      return offline
        ? { success: true, data: saved, meta: deviceOnlyMeta }
        : { success: true, data: saved }
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('settings:previewPropertyTypeChange', async (_, targetType) => {
    // Capability, lodge scope, same-product, expected-state and idempotency
    // are enforced by the domain + authoritative server contract; the
    // handler only routes so denial codes reach the renderer unchanged.
    try { return await db.previewPropertyTypeChange(targetType) }
    // Preserve the existing thrown-value property reads; this is an expected
    // error view, not validation or normalization of arbitrary thrown values.
    catch (e) { return { success: false, error: (/** @type {{message: string, code?: string}} */ (e)).message, code: (/** @type {{message: string, code?: string}} */ (e)).code || 'property_transition_failed' } }
  })
  ipcMain.handle('settings:commitPropertyTypeChange', async (_, payload) => {
    try { return await db.commitPropertyTypeChange(payload) }
    catch (e) { return { success: false, error: (/** @type {{message: string, code?: string}} */ (e)).message, code: (/** @type {{message: string, code?: string}} */ (e)).code || 'property_transition_failed' } }
  })
  ipcMain.handle('settings:getPropertyTypeTransitionStatus', async (_, idempotencyKey) => {
    try { return await db.getPropertyTypeTransitionStatus(idempotencyKey) }
    catch (e) { return { success: false, error: (/** @type {{message: string, code?: string}} */ (e)).message, code: (/** @type {{message: string, code?: string}} */ (e)).code || 'property_transition_failed' } }
  })
  ipcMain.handle('settings:refreshSettingsFromServer', async () => {
    // Authoritative post-transition recovery read: bypasses the local cache
    // so a failed-refresh retry can never silently reapply stale
    // classification. Returns the truthful {ok,...} contract verbatim.
    try { return await db.refreshSettingsFromServer() }
    catch (e) { return { ok: false, reason: 'exception', detail: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('auth:status', async (_, email) => {
    try { return await db.getAuthStatus(email) }
    catch { return { online: false, hasOfflineAccess: false, message: 'Could not read sign-in status right now.' } }
  })
  ipcMain.handle('settings:getDiagnostics', async (_, expectedLodgeId) => {
    try {
      await requireCapability('system.health')
      return await db.getLodgeDiagnostics(expectedLodgeId)
    }
    catch (e) { return { error: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('settings:getSystemHealth', async (_, options = {}) => {
    try {
      await requireCapability('system.health')
      return await db.getSystemHealth(options)
    }
    catch (e) { return { error: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('settings:relinkLodge', async (_, newLodgeId) => {
    try {
      await requireCapability('settings.manage_general')
      return await db.relinkLodge(newLodgeId)
    } catch (e) { return { success: false, error: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('settings:resetToNewLodge', async () => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.destructive.manage')
      return { success: true, lodge_id: db.resetToNewLodge() }
    } catch (e) { return { success: false, error: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('setup:initializeCompany', async (_, payload) => {
    // A Bar must never become a cloud company. The settings domain enforces the
    // same rule; this pre-check keeps the actionable refusal in the IPC contract
    // so a renderer that bypasses the setup screen cannot register a cloud Bar.
    const localBarRefusal = cloudCompanySetupRefusal(payload?.settings)
    if (localBarRefusal) return localBarRefusal
    try { return { success: true, data: await db.initializeCompanySetup(payload) } }
    catch (e) { return { success: false, code: (/** @type {{message: string, code?: string}} */ (e)).code || 'setup_failed', error: (/** @type {{message: string}} */ (e)).message || 'Setup failed.' } }
  })
  ipcMain.handle('sync:getStatus', /** @returns {Promise<import('../shared/desktopIpcContracts.js').SyncStatusSnapshot>} */ async () => {
    try { return await Promise.resolve(db.getSyncStatus()) }
    catch { return { pending: 0, failed: 0, isOnline: false, _available: false } }
  })
  ipcMain.handle('sync:getDetails', /** @returns {Promise<import('../shared/desktopIpcContracts.js').SyncDetailsResult>} */ async () => {
    try { await requireCapability('system.health'); return await db.getSyncDetails() }
    catch { return { pending: [], failed: [], _available: false } }
  })
  ipcMain.handle('sync:getOfflineMode', /** @returns {Promise<import('../shared/desktopIpcContracts.js').SyncOfflineModeResult>} */ async () => {
    try { await requireCapability('system.health'); return db.getOfflineModeState() }
    catch (e) { return { enabled: false, error: (/** @type {{message: string}} */ (e)).message } }
  })
  ipcMain.handle('sync:setOfflineMode', /** @param {import('electron').IpcMainInvokeEvent} _ @param {unknown} payload @returns {Promise<import('../shared/desktopIpcContracts.js').SyncOfflineModeWriteResult>} */ async (_, payload) => {
    try {
      await requireCapability('sync.manage')
      // The local writer constructs only the two outcomes in this IPC contract; this view does not validate the request or any persisted data.
      return /** @type {import('../shared/desktopIpcContracts.js').SyncOfflineModeWriteResult} */ (db.setOfflineModeState(payload || {}))
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('sync:exportOfflineOperations', async () => {
    try {
      await requireCapability('sync.manage')
      const today = new Date().toISOString().slice(0, 10)
      const defaultPath = join(app.getPath('documents'), `${APP_EXPORT_PREFIX}-offline-operations-${today}.json`)
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save Offline Operations Bundle',
        defaultPath,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (canceled || !filePath) return { success: false, canceled: true }
      return db.exportOfflineOperationsBundle(filePath, {
        appVersion: app.getVersion(),
        exportedBy: state.currentUser?.id || null
      })
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  /**
   * The database facade returns { success:true, retried:number,
   * remaining:number }, including the no-matching-items case. A caught
   * capability or queue error preserves the thrown value's raw `.message`.
   */
  ipcMain.handle('sync:retryFailed', /** @returns {Promise<RetryFailedQueueIpcResult>} */ async (_, queueIds) => {
    try {
      await requireCapability('sync.manage')
      return await db.retrySyncItems(queueIds)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('sync:clearFailed', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:clearFailed'>>} */ async (_, queueIds) => {
    try {
      await requireCapability('sync.manage')
      return db.clearSyncFailed(queueIds)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('sync:runNow', /** @returns {Promise<import('../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:runNow'>>} */ async () => {
    try {
      await requireCapability('sync.manage')
      return await db.runSyncNow()
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('sync:clearHealthFault', async (_, id) => {
    try {
      await requireCapability('sync.manage')
      return db.clearHealthFault(id)
    } catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })
  ipcMain.handle('sync:getDeviceHealthRollup', async () => {
    try {
      await requireCapability('system.health')
      return await db.getDeviceHealthRollup()
    } catch { return { available: false, devices: [] } }
  })
  ipcMain.handle('admin:getFleetHealthRollup', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getFleetHealthRollup() }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Unable to load fleet health rollup') }
  })
  ipcMain.handle('admin:getFleetHealthSummary', async () => {
    try { requireMasterAdmin(); await requireCapability('command_central.view'); return await db.getFleetHealthSummary() }
    catch (error) { throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Unable to load fleet health summary') }
  })
  ipcMain.handle('trial:getStatus', async (_, lodgeId, options = {}) => {
    try { return await db.getTrialStatus(lodgeId, { forceFresh: options?.forceFresh === true }) }
    catch { return null }
  })
  ipcMain.handle('usage:getSnapshot', /** @returns {Promise<import('../shared/desktopIpcContracts.js').UsageSnapshotResult>} */ async (_, options) => {
    try {
      return await db.getUsageLimitSnapshot(options || {})
    } catch (error) {
      return { error: (/** @type {CaughtErrorExpectedData} */ (error)).message || 'Could not load usage snapshot.' }
    }
  })
  ipcMain.handle('trial:activateKey', async (_, lodgeId, key) => {
    try {
      await requireCapability('settings.manage_subscription')
      return await db.activateLicenseKey(lodgeId, key)
    }
    catch (e) { return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  // -- Data Import (Excel) ---------------------------------------------------
  ipcMain.handle('import:parseExcel', async (event, providedFilePath = '') => {
    await requireCapability('data.import')
    try {
      let filePath = String(providedFilePath || '').trim()
      if (!filePath) {
        const win = BrowserWindow.fromWebContents(event.sender)
        const result = await showOpenDialogForWindow(win, {
          title: 'Select Excel File to Import',
          filters: [{ name: 'Excel Files', extensions: ['xlsx'] }],
          properties: ['openFile']
        })
        if (result.canceled || !result.filePaths[0]) return null
        filePath = result.filePaths[0]
      }
      const ext = String(filePath.split('.').pop() || '').toLowerCase()
      if (ext !== 'xlsx') return { error: 'Choose an Excel file ending in .xlsx.' }

      const stats = fs.statSync(filePath)
      if (stats.size <= 0) return { error: 'The selected Excel file is empty.' }
      if (stats.size > 10 * 1024 * 1024) return { error: 'The selected Excel file is too large. Keep imports under 10 MB.' }

      const workbook = XLSX.read(fs.readFileSync(filePath), {
        type: 'buffer',
        cellDates: false,
        bookVBA: false,
        sheetRows: 501
      })
      const sheetName = workbook.SheetNames.find((name) => {
        const ref = workbook.Sheets[name]?.['!ref']
        return ref && XLSX.utils.sheet_to_json(workbook.Sheets[name], { defval: '', blankrows: false }).length > 0
      }) || workbook.SheetNames[0]
      if (!sheetName) return { error: 'No worksheets were found in this Excel file.' }

      const sheet = workbook.Sheets[sheetName]
      const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '', blankrows: false })
      if (rawRows.length === 0) return { error: 'The selected worksheet has headers only or no data rows.' }
      const { rows, columns } = normalizeParsedImportRows(rawRows)
      if (columns.length === 0) return { error: 'No column headers were found. Put field names in the first row.' }
      return {
        fileName: filePath.split(/[\\/]/).pop(),
        sheetName,
        columns,
        rows: rows.slice(0, 500),
        totalRows: rows.length,
        truncated: rows.length > 500
      }
    } catch (e) {
      return { error: (/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message ? `Could not read this Excel file: ${(/** @type {CaughtErrorMessageReadView | null | undefined} */ (e))?.message}` : 'Could not read this Excel file.' }
    }
  })

  ipcMain.handle('import:execute', async (event, mappedRows, filename, type = 'bookings') => {
    try {
      await requireCapability('data.import')
      const sender = event.sender
      return await db.bulkImportTyped(type, mappedRows, {
        filename,
        onProgress: (progress) => {
          try { sender.send('import:progress', progress) } catch {}
        }
      })
    }
    catch (e) {
      const msg = String((/** @type {CaughtErrorExpectedData} */ (e)).message || '')
      const friendly = msg.includes('Internet connection') ? msg
        : msg.includes('capability') || msg.includes('permission') ? 'You do not have permission to import data.'
        : 'Import could not be started. Please restart the app and try again.'
      return { error: friendly }
    }
  })

  ipcMain.handle('import:dryRun', async (_, mappedRows, type = 'bookings') => {
    try {
      await requireCapability('data.import')
      return db.dryRunImport(type, mappedRows || [])
    } catch (e) { return { error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  /** DataImport supplies this row shape; direct IPC values are not runtime-validated here. */
  /** @typedef {{row: number, errors: string[], error?: string, suggestions?: {room_number?: string[]}}} ImportDryRunErrorExpectedView */
  ipcMain.handle('import:exportErrors', async (event, payload = {}) => {
    await requireCapability('data.import')
    const win = BrowserWindow.fromWebContents(event.sender)
    const rows = Array.isArray(payload.rows) ? payload.rows : []
    const errors = /** @type {ImportDryRunErrorExpectedView[]} */ (Array.isArray(payload.errors) ? payload.errors : [])
    if (!errors.length) return { error: 'Run a dry check first. No row issues were found to export.' }

    const errorRows = errors.map((entry) => {
      const rowNumber = Number(entry.row || 0)
      const source = rows[rowNumber - 1] || {}
      const messages = Array.isArray(entry.errors) ? entry.errors : [entry.error].filter(Boolean)
      return {
        Row: rowNumber || '',
        Issue: messages.join(' '),
        Suggestion: entry.suggestions?.room_number?.length ? `Try room ${entry.suggestions.room_number.join(', ')}` : '',
        ...source
      }
    })
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.json_to_sheet(errorRows)
    ws['!cols'] = Object.keys(errorRows[0] || { Row: '', Issue: '' }).map((key) => ({ wch: Math.max(12, Math.min(42, key.length + 8)) }))
    XLSX.utils.book_append_sheet(wb, ws, 'Rows To Fix')
    const result = await showSaveDialogForWindow(win, {
      title: 'Save Import Issues Workbook',
      defaultPath: `${APP_EXPORT_PREFIX}-import-issues-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    try {
      XLSX.writeFile(wb, result.filePath)
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  ipcMain.handle('import:getTypes', async () => {
    try {
      await requireCapability('data.import')
      return db.getSupportedImportTypes()
    } catch { return [{ key: 'bookings', label: 'Bookings', executable: true }] }
  })

  ipcMain.handle('import:checkDuplicates', async (_, rows) => {
    try {
      await requireCapability('data.import')
      return await db.checkImportDuplicates(rows)
    }
    catch (e) { return { error: (/** @type {CaughtErrorExpectedData} */ (e)).message, duplicates: [] } }
  })

  ipcMain.handle('import:undoBatch', async (_, batchId) => {
    try {
      await requireCapability('data.import')
      return await db.undoImportBatch(batchId)
    }
    catch (e) { return { error: (/** @type {CaughtErrorExpectedData} */ (e)).message } }
  })

  ipcMain.handle('import:getBatches', async () => {
    try {
      await requireCapability('data.import')
      return await db.getImportBatches()
    }
    catch (e) { return [] }
  })

  ipcMain.handle('import:downloadTemplate', async (event, type = 'bookings') => {
    await requireCapability('data.import')
    const win = BrowserWindow.fromWebContents(event.sender)
    // Supported own template keys return fixed arrays; unsupported own keys
    // use the existing bookings fallback. Ordinary object lookup also exposes
    // inherited keys, so this view does not validate the IPC `type` value.
    const fields = /** @type {Parameters<typeof buildImportTemplateWorkbook>[0]['fields']} */ (db.generateImportTemplate(type))
    /** @type {Record<string, Record<string, unknown>>} */
    const samples = {
      bookings: {
      'Guest Name': 'John Smith',
      'Email': 'john@example.com',
      'Phone': '+675 7000 0000',
      'ID / Passport No': 'A12345678',
      'Nationality': 'Papua New Guinea',
      'Room Number': '101',
      'Check-In Date': '2025-01-15',
      'Check-Out Date': '2025-01-18',
      'Adults': 2,
      'Children': 0,
      'Total Amount': '',
      'Amount Paid': 500,
      'Payment Method': 'Cash',
      'Booking Status': 'checked_out',
      'Notes': 'Early check-in'
      },
      guests: { 'Guest Name': 'John Smith', 'Email': 'john@example.com', 'Phone': '+675 7000 0000', 'ID / Passport No': 'A12345678', 'Nationality': 'Papua New Guinea' },
      rooms: { 'Room Number': '101', 'Room Type': 'Standard', 'Rate': 650, 'Max Adults': 2, 'Max Children': 1 },
      inventory: { 'Item Name': 'Coke 330ml', 'Category': 'Drinks', 'Unit': 'bottle', 'Current Stock': 24, 'Reorder Level': 6 },
      supplies: { 'Supply Item': 'Bath Towel', 'Category': 'Linen', 'Unit': 'piece', 'Current Stock': 30, 'Reorder Level': 8 },
      expenses: { 'Date': '2026-04-23', 'Category': 'Repairs', 'Description': 'Plumbing repair', 'Amount': 450, 'Paid By': 'Cash' },
      menu_items: { 'Name': 'Classic Burger', 'Category': 'Food', 'Selling Price': 85.00, 'Cost Price': 32.00, 'Unit': 'portion', 'Available': 'Yes' },
      customers: { 'Name': 'Neo Dube', 'Phone': '+267 7200 0001', 'Email': '', 'Notes': 'loyalty member' },
      ingredients: { 'Name': 'Beef Patty', 'Category': 'Food', 'Unit': 'piece', 'Current Stock': 50, 'Reorder Level': 10, 'Cost Per Unit': 12.00 },
      recipes: { 'Menu Item': 'Classic Burger', 'Ingredient': 'Beef Patty', 'Quantity': 1, 'Unit': 'piece', 'Wastage %': 0 },
      suppliers: { 'Name': 'Fresh Farms', 'Contact Person': 'Thabo', 'Phone': '+267 7300 0001', 'Email': 'thabo@freshfarms.co.bw', 'Category': 'produce' },
      staff: { 'Name': 'Kabelo Moagi', 'Role': 'cashier', 'Email': '', 'Phone': '+267 7400 0001' }
    }
    const wb = buildImportTemplateWorkbook({
      type: String(type || 'bookings'),
      fields,
      sample: samples[type] || samples.bookings
    })
    const result = await showSaveDialogForWindow(win, {
      title: 'Save Import Template',
      defaultPath: `${APP_EXPORT_PREFIX}-${String(type || 'bookings')}-import-template.xlsx`,
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    try {
      XLSX.writeFile(wb, result.filePath)
      return { success: true, filePath: result.filePath }
    } catch (e) {
      return { error: (/** @type {CaughtErrorExpectedData} */ (e)).message }
    }
  })

  const mainWindow = createWindow()
  try { console.log('[BOOT] main window created'); } catch {}
  setupAutoUpdater(mainWindow, () => barLocalRuntime)

  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    runManagedBackupPolicy(false).catch((error) => {
      console.error('Managed weekly backup check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 20_000)

  // Pinned customer displays reopen on their saved monitor after restart.
  // Opt-in per POS computer: System Health > Devices > "Open customer display
  // automatically when the app starts". No saved layout means no window, so a
  // fresh till never surprises the operator with a second screen.
  setTimeout(() => {
    (async () => {
      try {
        const hardware = await db.getPosHardwareSettings().catch(() => null)
        if (!hardware || hardware.display_customer_auto_open !== true) return
        if (hardware.customer_display_enabled === false) return
        // The layout writer stores this shape. Keep persisted JSON unvalidated and
        // preserve direct property access if malformed non-object values are present.
        /** @type {PosDisplayLayoutExpectedData | undefined} */
        const saved = readPosDisplayLayouts()?.customer
        const pinnedId = String(hardware.display_customer_display_id || '').trim()
        if (!pinnedId && (!saved || (!saved.bounds && !saved.displayId))) return
        // Prefer the pinned monitor; an unplugged pin falls back to the saved
        // layout inside getSavedDisplayWindowState.
        const opened = openPosDisplayWindow('customer', pinnedId ? { displayId: pinnedId } : {})
        if (opened?.success === true) {
          await db.recordPosHardwareEvent?.('display_auto_open', {
            kind: 'customer',
            display_id: opened.displayId || saved.displayId || null,
            restored: opened.restored === true
          }).catch(() => {})
        }
      } catch (error) {
        console.warn('Pinned customer display did not auto-open:', (/** @type {ErrorMessageReadView | null | undefined} */ (error))?.message || error)
      }
    })()
  }, 15_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    runManagedBackupPolicy(false).catch((error) => {
      console.error('Managed weekly backup check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 60 * 60 * 1000)

  let starterAutomationSchedulerRunning = false
  /** The startup check deliberately omits its candidate so the producer resolves active state.lodgeId. @typedef {(lodgeIdOverride?: string|null, options?: Parameters<typeof db.evaluateAutomationDueAtStartup>[1]) => ReturnType<typeof db.evaluateAutomationDueAtStartup>} StarterAutomationDueCheckExpectedView */
  /** The run receives the scheduler trigger as historical metadata; the concrete producer ignores it. @typedef {Parameters<typeof db.runStarterBackupAutomationOnce>[0] & {trigger: 'startup'|'periodic_or_reconnect'}} StarterAutomationRunExpectedView */
  /** @param {'startup'|'periodic_or_reconnect'} trigger */
  const runStarterAutomationScheduler = async (trigger) => {
    if (starterAutomationSchedulerRunning) return
    starterAutomationSchedulerRunning = true
    try {
      const due = (/** @type {StarterAutomationDueCheckExpectedView} */ (db.evaluateAutomationDueAtStartup))()
      if (due?.due === true) {
        await db.runStarterBackupAutomationOnce(/** @type {StarterAutomationRunExpectedView} */ ({
          trigger,
          appVersion: app.getVersion()
        }))
      }
    } catch (error) {
      console.warn('Starter weekly backup check did not complete:', (/** @type {ErrorMessageReadView | null | undefined} */ (error))?.message || error)
    } finally {
      starterAutomationSchedulerRunning = false
    }
  }

  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    runStarterAutomationScheduler('startup')
  }, 25_000)

  let tradingAutomationSchedulerRunning = false
  /** The startup check deliberately omits its candidate so the producer resolves active state.lodgeId. @typedef {(lodgeIdOverride?: unknown, options?: Parameters<typeof evaluateBarTradingBackupAutomationDueAtStartup>[1]) => ReturnType<typeof evaluateBarTradingBackupAutomationDueAtStartup>} TradingAutomationDueCheckExpectedView */
  /** @param {'startup'|'interval'} trigger */
  const runTradingAutomationScheduler = async (trigger) => {
    if (tradingAutomationSchedulerRunning) return
    tradingAutomationSchedulerRunning = true
    try {
      const due = (/** @type {TradingAutomationDueCheckExpectedView} */ (evaluateBarTradingBackupAutomationDueAtStartup))()
      if (due?.due === true) {
        await runBarTradingBackupAutomationOnce({
          trigger,
          appVersion: app.getVersion(),
          dependencies: { collectRendererState: () => collectRendererTradingState(4000) }
        })
      }
    } catch (error) {
      console.warn('Bar trading recovery backup check did not complete:', (/** @type {ErrorMessageReadView | null | undefined} */ (error))?.message || error)
    } finally {
      tradingAutomationSchedulerRunning = false
    }
  }

  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    runTradingAutomationScheduler('startup')
  }, 30_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    runTradingAutomationScheduler('interval')
  }, 60 * 60 * 1000)

  // Connectivity is checked more frequently than the weekly schedule, so a
  // backup deferred while offline is retried shortly after the app reconnects.
  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    runStarterAutomationScheduler('periodic_or_reconnect')
  }, 15 * 60 * 1000)

  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    db.runScheduledFinancialValidation('startup').catch((error) => {
      console.error('Startup financial validation check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 30_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    db.runScheduledFinancialValidation('scheduled').catch((error) => {
      console.error('Scheduled financial validation check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 6 * 60 * 60 * 1000)

  // Recover interrupted product saves and pending catalog publications on
  // startup and periodically (which covers reconnects). Publication pauses
  // while all desktops are closed; pending jobs survive and resume here.
  const runCatalogRecoveryScheduler = () => {
    // The producer takes no trigger argument; startup and periodic calls run
    // the same recovery sweep.
    db.recoverPendingProductRequests().catch((error) => {
      console.warn('Catalog recovery check did not complete:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }
  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    runCatalogRecoveryScheduler()
  }, 45_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    runCatalogRecoveryScheduler()
  }, 15 * 60 * 1000)

  // Keep Command Central fleet health current while this desktop app is active.
  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    db.publishDeviceHealth().catch((error) => {
      console.warn('Initial device health heartbeat failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 60_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    db.publishDeviceHealth().catch((error) => {
      console.warn('Scheduled device health heartbeat failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 5 * 60_000)

  // -- Notification Automation Scheduler --------------------------------------
  setTimeout(() => {
    if (!isCloudWorkspaceActive()) return
    db.evaluateAllRules().catch((error) => {
      console.error('Initial notification automation check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 5 * 60_000)

  setInterval(() => {
    if (!isCloudWorkspaceActive()) return
    db.evaluateAllRules().catch((error) => {
      console.error('Scheduled notification automation check failed:', (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || error)
    })
  }, 60 * 60 * 1000)

  ipcMain.handle('app:notify', async (_, payload = {}) => {
    showDesktopNotification({
      title: payload?.title || APP_BRAND_NAME,
      body: payload?.body || '',
      sound: payload?.sound !== false,
      flash: payload?.flash !== false
    })
    return { success: true }
  })
  ipcMain.handle('mesh:lockRoom', async (_, roomId, startDate, endDate) => {
    try {
      const lockId = await createLocalLock(roomId, startDate, endDate);
      return { success: !!lockId, lockId };
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message };
    }
  })
  ipcMain.handle('mesh:unlockRoom', async (_, lockId) => {
    try {
      const released = await releaseLocalLock(lockId);
      return { success: released };
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message };
    }
  })
  ipcMain.handle('mesh:lockTab', async (_, tabId, operatorLabel) => {
    // Till operators hold this while settling so the other till waits.
    try {
      await requireCapability('pos.view')
      return { success: true, ...(await createTabLock(tabId, operatorLabel)) }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message };
    }
  })
  ipcMain.handle('mesh:unlockTab', async (_, lockId) => {
    try {
      await requireCapability('pos.view')
      const released = await releaseTabLock(lockId);
      return { success: released };
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message };
    }
  })
  ipcMain.handle('mesh:getDiagnostics', () => getMeshHealthSnapshot())
  ipcMain.handle('mesh:refreshDiscovery', async () => {
    try {
      await refreshMeshDiscovery()
      return { success: true, mesh: getMeshHealthSnapshot() }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message, mesh: getMeshHealthSnapshot() }
    }
  })
  ipcMain.handle('mesh:connectManualPeer', async (_, address, port) => {
    try {
      const result = await connectManualMeshPeer(address, port)
      return { ...result, mesh: getMeshHealthSnapshot() }
    } catch (e) {
      return { success: false, error: (/** @type {CaughtErrorExpectedData} */ (e)).message, mesh: getMeshHealthSnapshot() }
    }
  })
  ipcMain.handle('app:logRendererError', /** @param {import('electron').IpcMainInvokeEvent} _ @param {unknown} payload */ async (_, payload) => {
    return appendRendererErrorLog(payload || {})
  })
  ipcMain.handle('app:getRendererErrors', async (_, limit) => getRendererErrorLog(limit, true))
  ipcMain.handle('app:clearRendererErrors', async () => clearRendererErrorLog())

  // -- Hotel Domain --------------------------------------------------------
  // These handlers preserve their existing Error.message forwarding. This is
  // an expected caught-error view only; it does not validate thrown values.
  /** @typedef {{message?: string}} HotelHandlerCaughtErrorView */
  ipcMain.handle('hotel:getDashboardStats', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      return await db.getHotelDashboardStats()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load hotel dashboard stats')
    }
  })
  ipcMain.handle('hotel:getArrivals', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      return await db.getHotelArrivals()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load hotel arrivals')
    }
  })
  ipcMain.handle('hotel:getDepartures', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      return await db.getHotelDepartures()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load hotel departures')
    }
  })
  ipcMain.handle('hotel:getInHouse', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      return await db.getHotelInHouse()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load in-house guests')
    }
  })
  ipcMain.handle('hotel:getNoShows', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      return await db.getHotelNoShows()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load no-show guests')
    }
  })
  ipcMain.handle('hotel:getKpis', async (_, days = 7) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('hotel_kpis.view')
      return await db.getHotelKpis(days)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load hotel KPIs')
    }
  })

  // -- Room Types ----------------------------------------------------------
  ipcMain.handle('roomTypes:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('room_types.view')
      return await db.getAllRoomTypes()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load room types')
    }
  })
  ipcMain.handle('roomTypes:create', async (_, data) => {
    try {
      await requireCapability('room_types.manage')
      return { success: true, id: await db.createRoomType(data) }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('roomTypes:update', async (_, id, data) => {
    try {
      await requireCapability('room_types.manage')
      await assertResourceBelongsToCurrentLodge('Room type', id, db.getRoomTypeById)
      await db.updateRoomType(id, data)
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('roomTypes:delete', async (_, id) => {
    try {
      await requireCapability('room_types.manage')
      await assertResourceBelongsToCurrentLodge('Room type', id, db.getRoomTypeById)
      await db.deleteRoomType(id)
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })

  // -- Room Attributes -------------------------------------------------------
  ipcMain.handle('roomAttributes:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('room_attributes.view')
      return await db.getAllRoomAttributes()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load room attributes')
    }
  })
  ipcMain.handle('roomAttributes:create', async (_, data) => {
    try {
      await requireCapability('room_attributes.manage')
      return { success: true, id: await db.createRoomAttribute(data) }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('roomAttributes:update', async (_, id, data) => {
    try {
      await requireCapability('room_attributes.manage')
      await db.updateRoomAttribute(id, data)
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('roomAttributes:delete', async (_, id) => {
    try {
      await requireCapability('room_attributes.manage')
      await db.deleteRoomAttribute(id)
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })

  // -- Floors & Sections -----------------------------------------------------
  ipcMain.handle('floorSections:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('floors_sections.view')
      return await db.getAllFloorSections()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load floors and sections')
    }
  })
  ipcMain.handle('floorSections:create', async (_, data) => {
    try {
      await requireCapability('floors_sections.manage')
      return { success: true, id: await db.createFloorSection(data) }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('floorSections:update', async (_, id, data) => {
    try {
      await requireCapability('floors_sections.manage')
      await assertResourceBelongsToCurrentLodge('Floor or section', id, db.getFloorSectionById)
      await db.updateFloorSection(id, data)
      return { success: true }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })
  ipcMain.handle('floorSections:delete', async (_, id) => {
    try {
      await requireCapability('floors_sections.manage')
      await assertResourceBelongsToCurrentLodge('Floor or section', id, db.getFloorSectionById)
      const result = await db.deleteFloorSection(id)
      return { success: true, ...result }
    } catch (e) { return { success: false, error: (/** @type {HotelHandlerCaughtErrorView} */ (e)).message } }
  })

  // ── Phase 10: Operational Modules ─────────────────────────────────────────
  ipcMain.handle('lostFound:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('lost_found.view')
      return await db.getAllLostFoundItems()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load lost & found items')
    }
  })
  ipcMain.handle('lostFound:create', async (_, data) => {
    try {
      await requireCapability('lost_found.manage')
      return await db.createLostFoundItem(data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to create lost & found item')
    }
  })
  ipcMain.handle('lostFound:update', async (_, id, data) => {
    try {
      await requireCapability('lost_found.manage')
      return await db.updateLostFoundItem(id, data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to update lost & found item')
    }
  })
  ipcMain.handle('lostFound:delete', async (_, id) => {
    try {
      await requireCapability('lost_found.manage')
      return await db.deleteLostFoundItem(id)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to delete lost & found item')
    }
  })
  ipcMain.handle('incidents:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('incident_log.view')
      return await db.getAllIncidents()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load incidents')
    }
  })
  ipcMain.handle('incidents:create', async (_, data) => {
    try {
      await requireCapability('incident_log.manage')
      return await db.createIncident(data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to create incident')
    }
  })
  ipcMain.handle('incidents:update', async (_, id, data) => {
    try {
      await requireCapability('incident_log.manage')
      return await db.updateIncident(id, data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to update incident')
    }
  })
  ipcMain.handle('visitors:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('visitor_register.view')
      return await db.getAllVisitors()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load visitors')
    }
  })
  ipcMain.handle('visitors:create', async (_, data) => {
    try {
      await requireCapability('visitor_register.manage')
      return await db.createVisitor(data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to create visitor')
    }
  })
  ipcMain.handle('visitors:checkout', async (_, id) => {
    try {
      await requireCapability('visitor_register.manage')
      return await db.checkoutVisitor(id)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to checkout visitor')
    }
  })
  ipcMain.handle('linen:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('linen_laundry.view')
      return await db.getAllLinenItems()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load linen items')
    }
  })
  ipcMain.handle('linen:create', async (_, data) => {
    try {
      await requireCapability('linen_laundry.manage')
      return await db.createLinenItem(data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to create linen item')
    }
  })
  ipcMain.handle('linen:getBatches', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('linen_laundry.view')
      return await db.getAllLinenBatches()
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to load linen batches')
    }
  })
  ipcMain.handle('linen:createBatch', async (_, data) => {
    try {
      await requireCapability('linen_laundry.manage')
      return await db.createLinenBatch(data)
    } catch (error) {
      throw new Error((/** @type {HotelHandlerCaughtErrorView} */ (error))?.message || 'Failed to create linen batch')
    }
  })

  // ── Group Blocks, Master Folios, Rooming Lists ─────────────────────────
  ipcMain.handle('groupBlocks:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getAllGroupBlocks()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load group blocks')
    }
  })
  ipcMain.handle('groupBlocks:create', async (_, data) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.createGroupBlock(data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create group block')
    }
  })
  ipcMain.handle('groupBlocks:update', async (_, id, data) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.updateGroupBlock(id, data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update group block')
    }
  })
  ipcMain.handle('groupBlocks:delete', async (_, id) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.deleteGroupBlock(id)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to delete group block')
    }
  })
  ipcMain.handle('masterFolios:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getAllMasterFolios()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load master folios')
    }
  })
  ipcMain.handle('masterFolios:create', async (_, data) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.createMasterFolio(data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create master folio')
    }
  })
  ipcMain.handle('masterFolios:getDebtorAging', async (_, corporateAccountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getDebtorAging(corporateAccountId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load debtor aging')
    }
  })
  ipcMain.handle('masterFolios:checkCreditLimit', async (_, corporateAccountId, additionalAmount) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.checkCreditLimit(corporateAccountId, additionalAmount)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to check credit limit')
    }
  })
  ipcMain.handle('masterFolios:generateStatement', async (_, corporateAccountId, periodStart, periodEnd) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.generateCompanyStatement(corporateAccountId, periodStart, periodEnd)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to generate statement')
    }
  })
  ipcMain.handle('roomingLists:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getAllRoomingLists()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load rooming lists')
    }
  })
  ipcMain.handle('roomingLists:process', async (_, entries, corporateAccountId, groupBlockId, importName) => {
    try {
      await requireCapability('corporate_accounts.manage')
      return await db.processRoomingList(entries, corporateAccountId, groupBlockId, importName)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to process rooming list')
    }
  })
  ipcMain.handle('roomingLists:parseCSV', async (_, csvText) => {
    try {
      return await db.parseRoomingListCSV(csvText)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to parse CSV')
    }
  })

  // ── Corporate Billing ────────────────────────────────────────────────────
  ipcMain.handle('corporateBilling:charge', async (_, accountId, bookingId, amount, description, intentId) => {
    try {
      await requireCapability('corporate_billing.charge')
      return await db.chargeToCorporateAccount(accountId, bookingId, amount, description, { idempotencyKey: intentId })
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to charge corporate account')
    }
  })
  ipcMain.handle('corporateBilling:getOutstanding', async (_, accountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getCorporateOutstanding(accountId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get outstanding')
    }
  })
  ipcMain.handle('corporateBilling:recordPayment', async (_, accountId, invoiceIds, amount, method, reference, intentId) => {
    try {
      await requireCapability('corporate_billing.manage')
      return await db.recordCorporatePayment(accountId, invoiceIds, amount, method, reference, { idempotencyKey: intentId })
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to record payment')
    }
  })
  ipcMain.handle('corporateBilling:getStatement', async (_, accountId, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getCorporateStatement(accountId, start, end)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get statement')
    }
  })
  ipcMain.handle('corporateBilling:checkCreditLimit', async (_, accountId, pendingAmount) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.checkCreditLimitWithPending(accountId, pendingAmount)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to check credit limit')
    }
  })
  ipcMain.handle('corporateBilling:suspend', async (_, accountId, reason) => {
    try {
      await requireCapability('corporate_billing.manage')
      return await db.suspendCorporateAccount(accountId, reason)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to suspend account')
    }
  })
  ipcMain.handle('corporateBilling:reactivate', async (_, accountId) => {
    try {
      await requireCapability('corporate_billing.manage')
      return await db.reactivateCorporateAccount(accountId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to reactivate account')
    }
  })

  // ── Group Operations ────────────────────────────────────────────────────
  ipcMain.handle('groupOperations:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('group_operations.manage')
      return await db.getAllGroupOperations()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load group operations')
    }
  })
  ipcMain.handle('groupOperations:checkinBlock', async (_, blockId) => {
    try {
      await requireCapability('group_operations.manage')
      return await db.checkinGroupBlock(blockId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to check in group')
    }
  })
  ipcMain.handle('groupOperations:checkoutBlock', async (_, blockId) => {
    try {
      await requireCapability('group_operations.manage')
      return await db.checkoutGroupBlock(blockId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to check out group')
    }
  })
  ipcMain.handle('groupOperations:getPickup', async (_, blockId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getGroupBlockPickup(blockId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get pickup')
    }
  })
  ipcMain.handle('groupOperations:releaseUnsold', async (_, blockId) => {
    try {
      await requireCapability('group_operations.manage')
      return await db.releaseUnsoldGroupRooms(blockId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to release unsold rooms')
    }
  })
  ipcMain.handle('groupOperations:createFromRoomingList', async (_, listId) => {
    try {
      await requireCapability('group_operations.manage')
      return await db.createBookingsFromRoomingList(listId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create bookings from rooming list')
    }
  })

  // ── Multi-Property ──────────────────────────────────────────────────────
  ipcMain.handle('multiProperty:getAllGroups', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getAllPropertyGroups()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load property groups')
    }
  })
  ipcMain.handle('multiProperty:createGroup', async (_, data) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.createPropertyGroup(data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create group')
    }
  })
  ipcMain.handle('multiProperty:updateGroup', async (_, id, data) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.updatePropertyGroup(id, data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update group')
    }
  })
  ipcMain.handle('multiProperty:deleteGroup', async (_, id) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.deletePropertyGroup(id)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to delete group')
    }
  })
  ipcMain.handle('multiProperty:getProperties', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getGroupProperties(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get properties')
    }
  })
  ipcMain.handle('multiProperty:addProperty', async (_, groupId, lodgeId, role) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.addPropertyToGroup(groupId, lodgeId, role)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to add property')
    }
  })
  ipcMain.handle('multiProperty:removeProperty', async (_, groupId, lodgeId) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.removePropertyFromGroup(groupId, lodgeId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to remove property')
    }
  })
  ipcMain.handle('multiProperty:getConsolidatedDashboard', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getConsolidatedDashboard(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get consolidated dashboard')
    }
  })
  ipcMain.handle('multiProperty:getConsolidatedOccupancy', async (_, groupId, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getConsolidatedOccupancyReport(groupId, start, end)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get occupancy report')
    }
  })
  ipcMain.handle('multiProperty:getConsolidatedFinancial', async (_, groupId, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getConsolidatedFinancialSummary(groupId, start, end)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get financial summary')
    }
  })
  ipcMain.handle('multiProperty:switchProperty', async (_, lodgeId) => {
    try {
      await requireCapability('multi_property.switch')
      return await db.switchActiveProperty(lodgeId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to switch property')
    }
  })
  ipcMain.handle('multiProperty:getGroupSettings', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getGroupSettings(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get group settings')
    }
  })
  ipcMain.handle('multiProperty:updateGroupSettings', async (_, groupId, key, value) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.updateGroupSettings(groupId, key, value)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update group settings')
    }
  })

  ipcMain.handle('multiProperty:getSharedGuestProfiles', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getSharedGuestProfiles(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get shared guest profiles')
    }
  })
  ipcMain.handle('multiProperty:shareGuestProfile', async (_, groupId, guestId, notes) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.shareGuestProfile(groupId, guestId, notes)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to share guest profile')
    }
  })
  ipcMain.handle('multiProperty:unshareGuestProfile', async (_, groupId, guestId) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.unshareGuestProfile(groupId, guestId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to unshare guest profile')
    }
  })
  ipcMain.handle('multiProperty:getSharedBlacklist', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getSharedBlacklist(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get shared blacklist')
    }
  })
  ipcMain.handle('multiProperty:addBlacklistEntry', async (_, groupId, guestId, email, phone, reason) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.addBlacklistEntry(groupId, guestId, email, phone, reason)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to add blacklist entry')
    }
  })
  ipcMain.handle('multiProperty:removeBlacklistEntry', async (_, groupId, entryId) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.removeBlacklistEntry(groupId, entryId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to remove blacklist entry')
    }
  })
  ipcMain.handle('multiProperty:getSharedCorporateAccounts', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getSharedCorporateAccounts(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get shared corporate accounts')
    }
  })
  ipcMain.handle('multiProperty:shareCorporateAccount', async (_, groupId, corporateAccountId, shareLevel) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.shareCorporateAccount(groupId, corporateAccountId, shareLevel)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to share corporate account')
    }
  })
  ipcMain.handle('multiProperty:unshareCorporateAccount', async (_, groupId, corporateAccountId) => {
    try {
      await requireCapability('multi_property.manage')
      return await db.unshareCorporateAccount(groupId, corporateAccountId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to unshare corporate account')
    }
  })
  ipcMain.handle('multiProperty:getGroupMemberLodges', async (_, groupId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('multi_property.view')
      return await db.getGroupMemberLodges(groupId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to get group member lodges')
    }
  })

  // ── Enterprise operations contracts ────────────────────────────────────
  ipcMain.handle('enterpriseOperations:getRecords', async (_, workflowKey, lodgeId = null) => {
    try {
      if (lodgeId) {
        requireMasterAdmin()
        assertCommandCentralTarget(lodgeId)
      } else {
        await requireCapabilityOrDevEnterprisePreview('front_desk_dashboard.view')
      }
      return await db.getEnterpriseWorkflowRecords(workflowKey, lodgeId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load Enterprise workflow records')
    }
  })
  ipcMain.handle('enterpriseOperations:upsertRecord', async (_, workflowKey, record, lodgeId = null) => {
    try {
      requireFreshCommandCentralReauth()
      if (lodgeId) assertCommandCentralTarget(lodgeId)
      await requireCapability('command_central.companies.manage')
      return await db.upsertEnterpriseWorkflowRecord(workflowKey, record, lodgeId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to save Enterprise workflow record')
    }
  })
  ipcMain.handle('enterpriseOperations:appendEvent', async (_, workflowKey, event, lodgeId = null) => {
    try {
      requireFreshCommandCentralReauth()
      if (lodgeId) assertCommandCentralTarget(lodgeId)
      await requireCapability('command_central.companies.manage')
      return await db.appendEnterpriseWorkflowEvent(workflowKey, event, lodgeId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to append Enterprise workflow event')
    }
  })
  ipcMain.handle('enterpriseOperations:createPaymentLinkRequest', async (_, payload) => {
    try {
      await requireCapability('payment_gateway.view')
      return await db.createPaymentLinkRequest(payload)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create payment link request')
    }
  })
  ipcMain.handle('enterpriseOperations:createChannelSyncItem', async (_, payload) => {
    try {
      await requireCapability('channel_manager.view')
      return await db.createChannelSyncItem(payload)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create channel sync item')
    }
  })
  ipcMain.handle('enterpriseOperations:createDocument', async (_, payload) => {
    try {
      await requireCapability('settings.view')
      return await db.createEnterpriseDocument(payload)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create Enterprise document')
    }
  })

  // ── Guest Messaging ────────────────────────────────────────────────────────────────────────
  ipcMain.handle('guestMessaging:getTemplates', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_messaging.manage')
      return await db.getGuestMessageTemplates()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load message templates')
    }
  })
  ipcMain.handle('guestMessaging:createTemplate', async (_, data) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.createMessageTemplate(data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create template')
    }
  })
  ipcMain.handle('guestMessaging:updateTemplate', async (_, id, data) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.updateMessageTemplate(id, data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update template')
    }
  })
  ipcMain.handle('guestMessaging:deleteTemplate', async (_, id) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.deleteMessageTemplate(id)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to delete template')
    }
  })
  ipcMain.handle('guestMessaging:getTriggers', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_messaging.manage')
      return await db.getGuestMessageTriggers()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load triggers')
    }
  })
  ipcMain.handle('guestMessaging:createTrigger', async (_, data) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.createMessageTrigger(data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create trigger')
    }
  })
  ipcMain.handle('guestMessaging:updateTrigger', async (_, id, data) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.updateMessageTrigger(id, data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update trigger')
    }
  })
  ipcMain.handle('guestMessaging:deleteTrigger', async (_, id) => {
    try {
      await requireCapability('guest_messaging.manage')
      return await db.deleteMessageTrigger(id)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to delete trigger')
    }
  })
  ipcMain.handle('guestMessaging:renderTemplate', async (_, templateId, variables) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_messaging.manage')
      return await db.renderMessageTemplate(templateId, variables)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to render template')
    }
  })
  ipcMain.handle('guestMessaging:getDeliveryStatus', async (_, status) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_messaging.send')
      return await db.getMessageDeliveryStatus(status)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load delivery status')
    }
  })
  ipcMain.handle('guestMessaging:getChannelReadiness', async (_, channel) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_messaging.manage')
      return channel
        ? db.getGuestMessageChannelReadiness(channel)
        : db.getGuestMessageAllChannelReadiness()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load channel readiness')
    }
  })
  ipcMain.handle('guestMessaging:dispatchMessage', async (_, messageId, options) => {
    try {
      await requireCapability('guest_messaging.send')
      return await db.dispatchGuestMessage(messageId, options || {})
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to dispatch guest message')
    }
  })
  // ── Guest Portal ──────────────────────────────────────────────────────────────────────────
  ipcMain.handle('guestPortal:getConfig', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_portal.configure')
      return await db.getGuestPortalConfig()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load portal config')
    }
  })
  ipcMain.handle('guestPortal:updateConfig', async (_, config) => {
    try {
      await requireCapability('guest_portal.configure')
      return await db.updateGuestPortalConfig(config)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update portal config')
    }
  })
  ipcMain.handle('guestPortal:createSession', async (_, email, bookingRef) => {
    try {
      await requireCapability('guest_portal.configure')
      return await db.createGuestPortalSession(email, bookingRef)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to create portal session')
    }
  })
  ipcMain.handle('guestPortal:validateSession', async (_, token) => {
    try {
      return await db.validateGuestPortalSession(token)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to validate session')
    }
  })
  ipcMain.handle('guestPortal:getPendingRequests', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_portal.configure')
      return await db.getPendingGuestPortalRequests()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load portal requests')
    }
  })
  // ── Guest CRM ──────────────────────────────────────────────────────────────────────────────
  ipcMain.handle('guestCRM:getProfile', async (_, customerId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_crm.view')
      return await db.getGuestCRMProfile(customerId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load CRM profile')
    }
  })
  ipcMain.handle('guestCRM:updateProfile', async (_, customerId, data) => {
    try {
      await requireCapability('guest_crm.manage')
      return await db.updateGuestCRMProfile(customerId, data)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to update CRM profile')
    }
  })
  ipcMain.handle('guestCRM:setVipLevel', async (_, customerId, level) => {
    try {
      await requireCapability('guest_crm.vip')
      const currentUser = await db.getCurrentUser()
      return await db.setVipLevel(customerId, level, currentUser?.id || null)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to set VIP level')
    }
  })
  ipcMain.handle('guestCRM:addPreference', async (_, customerId, key, value) => {
    try {
      await requireCapability('guest_crm.manage')
      return await db.addGuestPreference(customerId, key, value)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to add preference')
    }
  })
  ipcMain.handle('guestCRM:setBlacklist', async (_, customerId, blacklisted, reason) => {
    try {
      await requireCapability('guest_crm.blacklist')
      return await db.setBlacklistStatus(customerId, blacklisted, reason)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to set blacklist')
    }
  })
  ipcMain.handle('guestCRM:getStayHistory', async (_, customerId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_crm.view')
      return await db.getGuestStayHistory(customerId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load stay history')
    }
  })
  ipcMain.handle('guestCRM:recordConsent', async (_, customerId, consentType, granted) => {
    try {
      await requireCapability('guest_crm.manage')
      return await db.recordGuestConsent(customerId, consentType, granted)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to record consent')
    }
  })
  ipcMain.handle('guestCRM:search', async (_, query) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_crm.view')
      return await db.searchGuestsCRM(query)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to search')
    }
  })
  ipcMain.handle('guestCRM:listNotes', async (_, customerId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_crm.view')
      return await db.listGuestNotes(customerId)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load CRM notes')
    }
  })
  ipcMain.handle('guestCRM:addNote', async (_, customerId, noteText, noteType) => {
    try {
      await requireCapability('guest_crm.manage')
      return await db.addGuestNote(customerId, noteText, noteType)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to add CRM note')
    }
  })
  ipcMain.handle('guestCRM:getVipList', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('guest_crm.vip')
      return await db.getVIPList()
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load VIP list')
    }
  })
  // ── Payment Foundation ────────────────────────────────────────────────────────────────────
  ipcMain.handle('payments:getProviderConfig', async (_, provider, lodgeId = null) => {
    try {
      if (lodgeId) {
        requireMasterAdmin()
        assertCommandCentralTarget(lodgeId)
      } else {
        await requireCapability('settings.view')
      }
      return await db.getPaymentProviderConfig(lodgeId, provider)
    } catch (error) {
      throw new Error(/** @type {HotelHandlerCaughtErrorView} */ (error)?.message || 'Failed to load payment provider config')
    }
  })
  ipcMain.handle('payments:saveProviderConfig', async (_, payload, lodgeId = null) => {
    try {
      if (lodgeId) {
        requireFreshCommandCentralReauth()
        assertCommandCentralTarget(lodgeId)
      } else {
        await requireCapability('payment_gateway.manage')
      }
      return await db.savePaymentProviderConfig(payload, lodgeId)
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to save payment provider config')
    }
  })
  ipcMain.handle('subscriptionRequests:submit', async (_, request = {}) => {
    try {
      await requireCapability('settings.view')
      return await db.submitSubscriptionRequest(request)
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to submit subscription request')
    }
  })
  ipcMain.handle('subscriptionRequests:getAll', async (_, status, limit, offset) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.licensing.manage')
      return await db.getSubscriptionRequests(status, limit, offset)
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to load subscription requests')
    }
  })
  ipcMain.handle('subscriptionRequests:getById', async (_, requestId) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.licensing.manage')
      return await db.getSubscriptionRequestById(requestId)
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to load subscription request')
    }
  })
  ipcMain.handle('subscriptionRequests:updateStatus', async (_, requestId, status, reviewedBy, rejectionReason) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      return await db.updateSubscriptionRequestStatus(requestId, status, admin.email, rejectionReason)
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to update subscription request status')
    }
  })
  ipcMain.handle('subscriptionRequests:createDocument', async (_, requestId, type, documentInput) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      return await db.createSubscriptionRequestDocument(requestId, type, {
        ...(documentInput || {}),
        reviewed_by: admin.email
      })
    } catch (error) {
      throw new Error((/** @type {IpcCaughtErrorExpectedView} */ (error))?.message || 'Failed to create subscription request document')
    }
  })
  ipcMain.handle('subscriptionRequests:exportDocumentPdf', async (event, documentPayload = {}) => {
    try {
      requireMasterAdmin()
      await requireCapability('command_central.licensing.manage')
      const win = BrowserWindow.fromWebContents(event.sender)
      const docNumber = String(documentPayload.document_number || 'subscription-document').replace(/[^\w.-]+/g, '-')
      const result = await showSaveDialogForWindow(win, {
        title: 'Save subscription document PDF',
        defaultPath: `${docNumber}.pdf`,
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }]
      })
      if (result.canceled || !result.filePath) return { success: false, canceled: true }
      const pdfBuffer = await renderHtmlToPdfBuffer(
        buildSubscriptionRequestDocumentPdfHtml(documentPayload),
        { pageSize: 'A4', printBackground: true },
        { minTextLength: 20 }
      )
      fs.writeFileSync(result.filePath, pdfBuffer)
      return { success: true, filePath: result.filePath }
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to export subscription document PDF')
    }
  })
  ipcMain.handle('subscriptionRequests:activate', async (_, requestId, activatedBy, activationPayload) => {
    try {
      const admin = requireFreshCommandCentralReauth()
      await requireCapability('command_central.licensing.manage')
      return await db.activateSubscriptionRequest(requestId, admin.email, {
        ...(activationPayload || {}),
        actor_id: admin.id,
        actor_email: admin.email,
        activated_by: admin.email
      })
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to activate subscription request')
    }
  })

  // -- Room Moves -------------------------------------------------------------
  ipcMain.handle('roomMoves:getAvailable', async (_, currentRoomId, checkIn, checkOut) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('room_moves.view')
      return await db.getAvailableRoomsForMove(currentRoomId, checkIn, checkOut)
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to load available rooms')
    }
  })
  ipcMain.handle('roomMoves:execute', async (_, bookingId, targetRoomId, reason, actorName) => {
    try {
      await requireCapability('room_moves.manage')
      return await db.executeRoomMove(bookingId, targetRoomId, reason, actorName)
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Room move failed')
    }
  })

  // -- Corporate Accounts -----------------------------------------------------
  ipcMain.handle('corporateAccounts:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('corporate_accounts.view')
      return await db.getAllCorporateAccounts()
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to load corporate accounts')
    }
  })
  ipcMain.handle('corporateAccounts:create', async (_, data) => {
    try {
      await requireCapability('corporate_accounts.view')
      return await db.createCorporateAccount(data)
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Failed to create corporate account')
    }
  })
  ipcMain.handle('corporateAccounts:update', async (_, id, data) => {
    try {
      await requireCapability('corporate_accounts.view')
      return await db.updateCorporateAccount(id, data)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to update corporate account')
    }
  })
  ipcMain.handle('corporateAccounts:delete', async (_, id) => {
    try {
      await requireCapability('corporate_accounts.view')
      return await db.deleteCorporateAccount(id)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to delete corporate account')
    }
  })

  // -- Rate Plans -------------------------------------------------------------
  ipcMain.handle('ratePlans:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_plans.view')
      return await db.getAllRatePlans()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to load rate plans')
    }
  })
  ipcMain.handle('ratePlans:create', async (_, data) => {
    try {
      await requireCapability('rate_plans.view')
      return await db.createRatePlan(data)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to create rate plan')
    }
  })
  ipcMain.handle('ratePlans:update', async (_, id, data) => {
    try {
      await requireCapability('rate_plans.view')
      return await db.updateRatePlan(id, data)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to update rate plan')
    }
  })
  ipcMain.handle('ratePlans:delete', async (_, id) => {
    try {
      await requireCapability('rate_plans.view')
      return await db.deleteRatePlan(id)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to delete rate plan')
    }
  })
  ipcMain.handle('ratePlans:quoteRoomStay', async (_, roomId, checkIn, checkOut, corporateAccountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_plans.view')
      return await db.quoteRoomStayFromPlans(roomId, checkIn, checkOut, corporateAccountId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to quote room stay')
    }
  })

  // -- Channel Manager -------------------------------------------------------
  ipcMain.handle('channelManager:getDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('channel_manager.view')
      return await db.getChannelDashboard()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get channel dashboard')
    }
  })
  ipcMain.handle('channelManager:getMappings', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('channel_manager.view')
      return await db.getAllMappings()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get mappings')
    }
  })
  ipcMain.handle('channelManager:createMapping', async (_, channelKey, sourceType, localId, channelCode, channelName) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.createMapping(channelKey, sourceType, localId, channelCode, channelName)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to create mapping')
    }
  })
  ipcMain.handle('channelManager:updateMapping', async (_, id, channelCode, channelName) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.updateMapping(id, channelCode, channelName)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to update mapping')
    }
  })
  ipcMain.handle('channelManager:deleteMapping', async (_, id) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.deleteMapping(id)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to delete mapping')
    }
  })
  ipcMain.handle('channelManager:getConfigs', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('channel_manager.view')
      return await db.getAllConfigs()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get configs')
    }
  })
  ipcMain.handle('channelManager:createConfig', async (_, channelKey, channelLabel, enabled, syncAvailability, syncRates, importReservations) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.createConfig(channelKey, channelLabel, enabled, syncAvailability, syncRates, importReservations)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to create config')
    }
  })
  ipcMain.handle('channelManager:updateConfig', async (_, id, payload) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.updateConfig(id, payload)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to update config')
    }
  })
  ipcMain.handle('channelManager:enableChannel', async (_, channelKey) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.enableChannel(channelKey)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to enable channel')
    }
  })
  ipcMain.handle('channelManager:disableChannel', async (_, channelKey) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.disableChannel(channelKey)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to disable channel')
    }
  })
  ipcMain.handle('channelManager:processSyncQueue', async (_, channelKey) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.processSyncQueue(channelKey)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to process sync queue')
    }
  })
  ipcMain.handle('channelManager:pushAvailability', async (_, channelKey, payload) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.pushChannelAvailability(channelKey, payload)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to push channel availability')
    }
  })
  ipcMain.handle('channelManager:pushRates', async (_, channelKey, payload) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.pushChannelRates(channelKey, payload)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to push channel rates')
    }
  })
  ipcMain.handle('channelManager:fetchReservations', async (_, channelKey, since) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.fetchChannelReservations(channelKey, since)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to fetch channel reservations')
    }
  })
  ipcMain.handle('channelManager:importReservation', async (_, payload) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.importReservation(payload)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to import reservation')
    }
  })
  ipcMain.handle('channelManager:confirmImport', async (_, importId) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.confirmImport(importId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Could not confirm the imported reservation')
    }
  })
  ipcMain.handle('channelManager:rejectImport', async (_, importId, reason) => {
    try {
      await requireCapability('channel_manager.manage')
      return await db.rejectImport(importId, reason)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to reject this reservation')
    }
  })

  // -- Document System -------------------------------------------------------
  ipcMain.handle('documentSystem:getTemplates', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('documents.view')
      return await db.getAllTemplates()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get templates')
    }
  })
  ipcMain.handle('documentSystem:createTemplate', async (_, templateKey, name, documentType, contentTemplate, variables, branding, numberingPrefix) => {
    try {
      await requireCapability('documents.manage')
      return await db.createTemplate(templateKey, name, documentType, contentTemplate, variables, branding, numberingPrefix)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to create template')
    }
  })
  ipcMain.handle('documentSystem:updateTemplate', async (_, id, payload) => {
    try {
      await requireCapability('documents.manage')
      return await db.updateTemplate(id, payload)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to update template')
    }
  })
  ipcMain.handle('documentSystem:deleteTemplate', async (_, id) => {
    try {
      await requireCapability('documents.manage')
      return await db.deleteTemplate(id)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to delete template')
    }
  })
  ipcMain.handle('documentSystem:renderDocument', async (_, templateKey, subjectType, subjectId) => {
    try {
      await requireCapability('documents.generate')
      return await db.renderDocument(templateKey, subjectType, subjectId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to render document')
    }
  })
  ipcMain.handle('documentSystem:publishDocument', async (_, documentId) => {
    try {
      await requireCapability('documents.manage')
      return await db.publishDocument(documentId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to publish document')
    }
  })
  ipcMain.handle('documentSystem:getDocumentHistory', async (_, subjectType, subjectId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('documents.view')
      return await db.getDocumentHistory(subjectType, subjectId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get document history')
    }
  })
  ipcMain.handle('documentSystem:getDocumentDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('documents.view')
      return await db.getDocumentDashboard()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get document dashboard')
    }
  })

  // -- Hotel Roles ------------------------------------------------------------
  ipcMain.handle('hotelRoles:getTemplates', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('hotel_roles.view')
      return await db.getHotelRoleTemplates()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get role templates')
    }
  })
  ipcMain.handle('hotelRoles:getRoleCapabilities', async (_, roleKey) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('hotel_roles.view')
      return await db.getRoleCapabilities(roleKey)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get role capabilities')
    }
  })

  // -- Payment Gateway Extensions --------------------------------------------
  ipcMain.handle('payments:getPaymentDashboard', async (_, lodgeId = null) => {
    try {
      if (lodgeId) {
        requireMasterAdmin()
        assertCommandCentralTarget(lodgeId)
      } else {
        await requireCapabilityOrDevEnterprisePreview('payment_gateway.view')
      }
      return await db.getPaymentDashboard(lodgeId)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get payment dashboard')
    }
  })
  ipcMain.handle('payments:verifyWebhookSignature', async (_, provider, signature, payloadRaw) => {
    try {
      return await db.verifyWebhookSignature(provider, signature, payloadRaw)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to verify webhook signature')
    }
  })
  // -- Abandoned Payment Recovery ---------------------------------------------
  ipcMain.handle('abandonedPayments:logSession', async (_, bookingId, amount, provider, sessionToken, expiresAt) => {
    try {
      await requireCapability('payment_gateway.manage')
      return await db.logAbandonedSession(bookingId, amount, provider, sessionToken, expiresAt)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to log abandoned payment session')
    }
  })
  ipcMain.handle('abandonedPayments:getSessions', async (_, statusFilter) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('payment_gateway.view')
      return await db.getAbandonedSessions(statusFilter)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get abandoned payment sessions')
    }
  })
  ipcMain.handle('abandonedPayments:recoverSession', async (_, sessionToken) => {
    try {
      await requireCapability('payment_gateway.manage')
      return await db.recoverSession(sessionToken)
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to recover abandoned payment session')
    }
  })
  ipcMain.handle('abandonedPayments:expireSessions', async () => {
    try {
      await requireCapability('payment_gateway.manage')
      return await db.expireSessions()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to expire abandoned payment sessions')
    }
  })
  ipcMain.handle('abandonedPayments:getPendingRecovery', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('payment_gateway.view')
      return await db.getPendingRecoverySessions()
    } catch (error) {
      throw new Error(/** @type {IpcCaughtErrorExpectedView} */ (error)?.message || 'Failed to get pending recovery sessions')
    }
  })

  // -- Rate Calendar ----------------------------------------------------------
  // These handlers preserve their existing Error.message forwarding. This is
  // an expected caught-error view only; it does not validate thrown values.
  /** @typedef {{message?: string}} RateManagementCaughtErrorView */
  ipcMain.handle('rateCalendar:get', async (_, roomTypeId, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_calendar.manage')
      return await db.getRateCalendar(roomTypeId, startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load rate calendar')
    }
  })
  ipcMain.handle('rateCalendar:setEntry', async (_, roomTypeId, date, amount, currency) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.setRateCalendarEntry(roomTypeId, date, amount, currency)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to set rate entry')
    }
  })
  ipcMain.handle('rateCalendar:setBulk', async (_, entries) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.setRateCalendarBulk(entries)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to set bulk rates')
    }
  })
  ipcMain.handle('rateCalendar:setRestriction', async (_, roomTypeId, date, restrictions) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.setRateRestriction(roomTypeId, date, restrictions)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to set restriction')
    }
  })
  ipcMain.handle('rateCalendar:getConflicts', async (_, roomTypeId, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_calendar.manage')
      return await db.getRateConflicts(roomTypeId, startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to check conflicts')
    }
  })
  ipcMain.handle('rateCalendar:getApplicableRate', async (_, roomTypeId, date) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_calendar.manage')
      return await db.getRateCalendarApplicableRate(roomTypeId, date)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to get applicable rate')
    }
  })
  ipcMain.handle('rateCalendar:quoteStayTotal', async (_, roomId, checkIn, checkOut, corporateAccountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_calendar.manage')
      return await db.quoteRateCalendarStayTotal(roomId, checkIn, checkOut, corporateAccountId)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to quote stay total')
    }
  })

  // -- Yield Rules -----------------------------------------------------------
  ipcMain.handle('rateCalendar:getYieldRules', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_rates.view')
      return await db.getYieldRules()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load yield rules')
    }
  })
  ipcMain.handle('rateCalendar:createYieldRule', async (_, data) => {
    try {
      await requireCapability('advanced_rates.manage')
      return await db.createYieldRule(data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to create yield rule')
    }
  })
  ipcMain.handle('rateCalendar:updateYieldRule', async (_, id, data) => {
    try {
      await requireCapability('advanced_rates.manage')
      return await db.updateYieldRule(id, data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to update yield rule')
    }
  })
  ipcMain.handle('rateCalendar:deleteYieldRule', async (_, id) => {
    try {
      await requireCapability('advanced_rates.manage')
      return await db.deleteYieldRule(id)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to delete yield rule')
    }
  })
  ipcMain.handle('rateCalendar:getApplicableYieldAdjustment', async (_, date, currentOccupancyPct) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_rates.view')
      return await db.getApplicableYieldAdjustment(date, currentOccupancyPct)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to get yield adjustment')
    }
  })
  ipcMain.handle('rateCalendar:calculateOccupancyBasedRate', async (_, baseRate, date, roomTypeId) => {
    try {
      await requireCapability('advanced_rates.manage')
      return await db.calculateOccupancyBasedRate(baseRate, date, roomTypeId)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to calculate occupancy based rate')
    }
  })
  ipcMain.handle('rateCalendar:getOccupancyForecast', async (_, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_rates.view')
      return await db.getOccupancyForecast(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to get occupancy forecast')
    }
  })

  // -- Promo Codes -----------------------------------------------------------
  ipcMain.handle('promoCodes:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('promo_codes.manage')
      return await db.getAllPromoCodes()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load promo codes')
    }
  })
  ipcMain.handle('promoCodes:create', async (_, data) => {
    try {
      await requireCapability('promo_codes.manage')
      return await db.createPromoCode(data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to create promo code')
    }
  })
  ipcMain.handle('promoCodes:update', async (_, id, data) => {
    try {
      await requireCapability('promo_codes.manage')
      return await db.updatePromoCode(id, data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to update promo code')
    }
  })
  ipcMain.handle('promoCodes:delete', async (_, id) => {
    try {
      await requireCapability('promo_codes.manage')
      return await db.deletePromoCode(id)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to delete promo code')
    }
  })
  ipcMain.handle('promoCodes:validate', async (_, code, roomTypeId, nights) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('promo_codes.manage')
      return await db.validatePromoCode(code, roomTypeId, nights)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to validate promo code')
    }
  })

  // -- Season Labels ---------------------------------------------------------
  ipcMain.handle('seasonLabels:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('rate_calendar.manage')
      return await db.getAllSeasonLabels()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load season labels')
    }
  })
  ipcMain.handle('seasonLabels:create', async (_, data) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.createSeasonLabel(data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to create season label')
    }
  })
  ipcMain.handle('seasonLabels:update', async (_, id, data) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.updateSeasonLabel(id, data)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to update season label')
    }
  })
  ipcMain.handle('seasonLabels:delete', async (_, id) => {
    try {
      await requireCapability('rate_calendar.manage')
      return await db.deleteSeasonLabel(id)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to delete season label')
    }
  })

  // -- Revenue Manager -------------------------------------------------------
  ipcMain.handle('revenueManager:getForecast', async (_, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('revenue_manager.view')
      return await db.getRevenueForecast(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load revenue forecast')
    }
  })
  ipcMain.handle('revenueManager:upsertForecast', async (_, date, occupancyPct, adr, notes) => {
    try {
      await requireCapability('revenue_manager.view')
      return await db.upsertForecastEntry(date, occupancyPct, adr, notes)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to save forecast entry')
    }
  })
  ipcMain.handle('revenueManager:getCompetitorNotes', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('revenue_manager.view')
      return await db.getCompetitorNotes()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load competitor notes')
    }
  })
  ipcMain.handle('revenueManager:createCompetitorNote', async (_, competitorName, roomTypeId, notedRate, notes) => {
    try {
      await requireCapability('revenue_manager.view')
      return await db.createCompetitorNote(competitorName, roomTypeId, notedRate, notes)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to create competitor note')
    }
  })
  ipcMain.handle('revenueManager:getDemandEvents', async (_, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('revenue_manager.view')
      return await db.getDemandEvents(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to load demand events')
    }
  })
  ipcMain.handle('revenueManager:createDemandEvent', async (_, eventName, eventDate, expectedImpact, notes) => {
    try {
      await requireCapability('revenue_manager.view')
      return await db.createDemandEvent(eventName, eventDate, expectedImpact, notes)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to create demand event')
    }
  })
  ipcMain.handle('revenueManager:getRecommendations', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('revenue_manager.view')
      return await db.getRevenueRecommendations()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to get revenue recommendations')
    }
  })
  ipcMain.handle('revenueManager:approveRecommendation', async (_, recommendation, notes) => {
    try {
      await requireCapability('revenue_manager.view')
      return await db.approveRevenueRecommendation(recommendation, notes)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to approve revenue recommendation')
    }
  })
  ipcMain.handle('revenueManager:rejectRecommendation', async (_, recommendation, reason) => {
    try {
      await requireCapability('revenue_manager.view')
      return await db.rejectRevenueRecommendation(recommendation, reason)
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to reject revenue recommendation')
    }
  })
  ipcMain.handle('revenueManager:applyRecommendation', async (_, recommendation) => {
    try {
      await requireCapability('revenue_manager.view')
      // Always fail closed — never silently apply rates
      // The current producer is an unconditional no-op refusal and accepts no
      // arguments; the IPC request is still received unchanged above.
      return await db.applyRevenueRecommendation()
    } catch (error) {
      throw new Error((/** @type {RateManagementCaughtErrorView} */ (error))?.message || 'Failed to apply revenue recommendation')
    }
  })

  /** Expected read view for Error-producing authorization/domain calls below; this is not runtime validation. */
  /** @typedef {{message?: string}} WorkflowErrorMessageReadView */
  // ── Night Audit (Enterprise) ──────────────────────────────────────────────
  ipcMain.handle('nightAudit:runChecks', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('night_audit.checks')
      return await db.runNightAuditChecks()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Night audit checks failed')
    }
  })
  ipcMain.handle('nightAudit:close', async (_, closedBy, notes, force = false) => {
    try {
      await requireCapability('night_audit.close')
      return await db.closeNightAudit(closedBy, notes, force)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Night audit close failed')
    }
  })
  ipcMain.handle('nightAudit:reopen', async (_, closeId, reopenedBy, reason) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('night_audit.reopen')
      return await db.reopenNightAudit(closeId, reopenedBy, reason)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Night audit reopen failed')
    }
  })
  ipcMain.handle('nightAudit:summary', async (_, date) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('night_audit.checks')
      return await db.getNightAuditSummary(date)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to get night audit summary')
    }
  })
  ipcMain.handle('nightAudit:history', async (_, limit) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('night_audit.checks')
      return await db.getNightAuditHistory(limit)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to get night audit history')
    }
  })
  ipcMain.handle('nightAudit:resolveException', async (_, exceptionId, resolvedBy, notes) => {
    try {
      await requireCapability('night_audit.close')
      return await db.resolveNightAuditException(exceptionId, resolvedBy, notes)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to resolve exception')
    }
  })

  // ── Check-in Workflow ─────────────────────────────────────────────────────
  ipcMain.handle('checkinWorkflow:getChecklist', async (_, bookingId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('checkin.manage')
      return await db.getCheckinChecklist(bookingId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load check-in checklist')
    }
  })
  ipcMain.handle('checkinWorkflow:completeStep', async (_, stepId, completedBy, data) => {
    try {
      await requireCapability('checkin.manage')
      return await db.completeCheckinStep(stepId, completedBy, data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to complete check-in step')
    }
  })
  ipcMain.handle('checkinWorkflow:resetStep', async (_, stepId) => {
    try {
      await requireCapability('checkin.manage')
      return await db.resetCheckinStep(stepId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to reset check-in step')
    }
  })
  ipcMain.handle('checkinWorkflow:getConfig', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('checkin.manage')
      return await db.getCheckinConfig()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load check-in config')
    }
  })
  ipcMain.handle('checkinWorkflow:updateConfig', async (_, config) => {
    try {
      await requireCapability('checkin.manage')
      return await db.updateCheckinConfig(config)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to update check-in config')
    }
  })
  ipcMain.handle('checkinWorkflow:completeHotelCheckin', async (_, bookingId) => {
    try {
      await requireCapability('checkin.manage')
      return await db.completeHotelCheckin(bookingId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to complete hotel check-in')
    }
  })
  ipcMain.handle('checkinWorkflow:completeHotelCheckinWithOverride', async (_, bookingId, overrideReason) => {
    try {
      // Manager override needs desk manage capability; reason is audited on step data + activity log
      await requireCapability('checkin.manage')
      return await db.completeHotelCheckinWithOverride(bookingId, overrideReason)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to complete hotel check-in with override')
    }
  })
  ipcMain.handle('checkoutWorkflow:completeHotelCheckout', async (_, bookingId) => {
    try {
      await requireCapability('checkout.manage')
      return await db.completeHotelCheckout(bookingId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to complete hotel check-out')
    }
  })
  ipcMain.handle('hotel:getApplicableRoomRate', async (_, roomId, date, corporateAccountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('bookings.view')
      return await db.getApplicableRoomRate(roomId, date, corporateAccountId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to resolve room rate')
    }
  })
  ipcMain.handle('hotel:quoteRoomStay', async (_, roomId, checkIn, checkOut, corporateAccountId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('bookings.view')
      return await db.quoteRoomStay(roomId, checkIn, checkOut, corporateAccountId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to quote room stay')
    }
  })

  // ── Check-out Workflow ────────────────────────────────────────────────────
  ipcMain.handle('checkoutWorkflow:getChecklist', async (_, bookingId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('checkout.manage')
      return await db.getCheckoutChecklist(bookingId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load check-out checklist')
    }
  })
  ipcMain.handle('checkoutWorkflow:completeStep', async (_, stepId, completedBy, data) => {
    try {
      await requireCapability('checkout.manage')
      return await db.completeCheckoutStep(stepId, completedBy, data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to complete check-out step')
    }
  })
  ipcMain.handle('checkoutWorkflow:resetStep', async (_, stepId) => {
    try {
      await requireCapability('checkout.manage')
      return await db.resetCheckoutStep(stepId)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to reset check-out step')
    }
  })

  // ── Early Check-in / Late Checkout ────────────────────────────────────────
  ipcMain.handle('earlyLateCheckout:getEarlyPolicies', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('early_checkin.manage')
      return await db.getEarlyPolicies()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load early check-in policies')
    }
  })
  ipcMain.handle('earlyLateCheckout:createEarlyPolicy', async (_, data) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.createEarlyPolicy(data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to create early check-in policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:updateEarlyPolicy', async (_, id, data) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.updateEarlyPolicy(id, data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to update early check-in policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:deleteEarlyPolicy', async (_, id) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.deleteEarlyPolicy(id)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to delete early check-in policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:getLatePolicies', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('late_checkout.manage')
      return await db.getLatePolicies()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load late checkout policies')
    }
  })
  ipcMain.handle('earlyLateCheckout:createLatePolicy', async (_, data) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.createLatePolicy(data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to create late checkout policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:updateLatePolicy', async (_, id, data) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.updateLatePolicy(id, data)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to update late checkout policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:deleteLatePolicy', async (_, id) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.deleteLatePolicy(id)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to delete late checkout policy')
    }
  })
  ipcMain.handle('earlyLateCheckout:getEarlyRequests', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('early_checkin.manage')
      return await db.getEarlyRequests()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load early check-in requests')
    }
  })
  ipcMain.handle('earlyLateCheckout:createEarlyRequest', async (_, bookingId, policyId, time, notes) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.createEarlyRequest(bookingId, policyId, time, notes)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to create early check-in request')
    }
  })
  ipcMain.handle('earlyLateCheckout:approveEarlyRequest', async (_, id) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.approveEarlyRequest(id)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to approve early check-in request')
    }
  })
  ipcMain.handle('earlyLateCheckout:rejectEarlyRequest', async (_, id, notes) => {
    try {
      await requireCapability('early_checkin.manage')
      return await db.rejectEarlyRequest(id, notes)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to reject early check-in request')
    }
  })
  ipcMain.handle('earlyLateCheckout:getLateRequests', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('late_checkout.manage')
      return await db.getLateRequests()
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to load late checkout requests')
    }
  })
  ipcMain.handle('earlyLateCheckout:createLateRequest', async (_, bookingId, policyId, time, notes) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.createLateRequest(bookingId, policyId, time, notes)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to create late checkout request')
    }
  })
  ipcMain.handle('earlyLateCheckout:approveLateRequest', async (_, id) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.approveLateRequest(id)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to approve late checkout request')
    }
  })
  ipcMain.handle('earlyLateCheckout:rejectLateRequest', async (_, id, notes) => {
    try {
      await requireCapability('late_checkout.manage')
      return await db.rejectLateRequest(id, notes)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to reject late checkout request')
    }
  })
  ipcMain.handle('earlyLateCheckout:calculateEarlyFee', async (_, bookingId, time) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('early_checkin.manage')
      return await db.calculateEarlyFee(bookingId, time)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to calculate early check-in fee')
    }
  })
  ipcMain.handle('earlyLateCheckout:calculateLateFee', async (_, bookingId, time) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('late_checkout.manage')
      return await db.calculateLateFee(bookingId, time)
    } catch (error) {
      throw new Error(/** @type {WorkflowErrorMessageReadView} */ (error)?.message || 'Failed to calculate late checkout fee')
    }
  })

  // ── Cancellation Policies ─────────────────────────────────────────────────
  ipcMain.handle('cancellationPolicies:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('cancellation.manage')
      return await db.getAllCancellationPolicies()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load cancellation policies')
    }
  })
  ipcMain.handle('cancellationPolicies:create', async (_, data) => {
    try {
      await requireCapability('cancellation.manage')
      return await db.createCancellationPolicy(data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to create cancellation policy')
    }
  })
  ipcMain.handle('cancellationPolicies:update', async (_, id, data) => {
    try {
      await requireCapability('cancellation.manage')
      return await db.updateCancellationPolicy(id, data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to update cancellation policy')
    }
  })
  ipcMain.handle('cancellationPolicies:delete', async (_, id) => {
    try {
      await requireCapability('cancellation.manage')
      return await db.deleteCancellationPolicy(id)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to delete cancellation policy')
    }
  })
  ipcMain.handle('cancellationPolicies:calculateFee', async (_, bookingId, reason) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('cancellation.manage')
      return await db.calculateCancellationFee(bookingId, reason)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to calculate cancellation fee')
    }
  })
  ipcMain.handle('cancellationPolicies:process', async (_, requestId, approvedBy) => {
    try {
      await requireCapability('cancellation.approve')
      return await db.processCancellation(requestId, approvedBy)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to process cancellation')
    }
  })
  ipcMain.handle('cancellationPolicies:getRequests', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('cancellation.manage')
      return await db.getAllCancellationRequests()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load cancellation requests')
    }
  })
  ipcMain.handle('cancellationPolicies:approve', async (_, requestId, approvedBy) => {
    try {
      await requireCapability('cancellation.approve')
      return await db.approveCancellation(requestId, approvedBy)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to approve cancellation')
    }
  })

  // -- Advanced Reports -------------------------------------------------------
  ipcMain.handle('advancedReports:getOccupancy', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getOccupancy(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getPace', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getPace(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getPickup', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getPickup(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getChannelSource', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getChannelSource(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getDebtorAging', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getAdvancedReportDebtorAging()
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getRatePerformance', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getRatePerformance(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getHousekeepingProductivity', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getHousekeepingProductivity(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getRoomDowntime', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getRoomDowntime(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getGroupPickup', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getGroupPickup(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getCancellationNoShow', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getCancellationNoShow(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getTaxVat', async (_, start, end) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getTaxVat(start, end)
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getDepositLiability', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getDepositLiability()
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })
  ipcMain.handle('advancedReports:getFolioExceptions', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_reports.view')
      return await db.getFolioExceptions()
    } catch (error) {
      return { data: null, error: (/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed' }
    }
  })

  // -- Hotel Folios ----------------------------------------------------------
  ipcMain.handle('folios:getAll', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('folios.view')
      return await db.getHotelFolios()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load hotel folios')
    }
  })
  ipcMain.handle('folios:getEntries', async (_, bookingId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('folios.view')
      return await db.getHotelFolioEntries(bookingId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load folio entries')
    }
  })
  ipcMain.handle('folios:postCharge', async (_, bookingId, data) => {
    try {
      await requireCapability('folios.manage')
      return await db.postHotelFolioCharge(bookingId, data)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })

  // -- Hotel Folio Ledger (independent folio ledger) -------------------------
  ipcMain.handle('folioLedger:getFolios', async (_, bookingId) => {
    try {
      await requireCapability('folios.view')
      return await db.folioLedger.getFolios(bookingId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load ledger folios')
    }
  })
  ipcMain.handle('folioLedger:getLineItems', async (_, folioId) => {
    try {
      await requireCapability('folios.view')
      return await db.folioLedger.getLineItems(folioId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load ledger line items')
    }
  })
  ipcMain.handle('folioLedger:createFolio', async (_, bookingId, guestId, folioType, label, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.createFolio(bookingId, guestId, folioType, label, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:addCharge', async (_, folioId, amount, description, referenceType, referenceId, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.addCharge(folioId, amount, description, referenceType, referenceId, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:addPayment', async (_, folioId, amount, description, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.addPayment(folioId, amount, description, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:transferCharge', async (_, sourceFolioId, targetFolioId, amount, description, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.transferCharge(sourceFolioId, targetFolioId, amount, description, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:splitFolio', async (_, sourceFolioId, targetFolioType, targetLabel, amount, description, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.splitFolio(sourceFolioId, targetFolioType, targetLabel, amount, description, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:voidLineItem', async (_, lineItemId, reason, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.voidLineItem(lineItemId, reason, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:closeFolio', async (_, folioId, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.closeFolio(folioId, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:reopenFolio', async (_, folioId, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.reopenFolio(folioId, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:lockFolio', async (_, folioId, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.lockFolio(folioId, intentId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:getPendingIntentRecovery', async () => {
    await requireCapability('folios.manage')
    return db.folioLedger.getPendingIntentRecovery()
  })
  ipcMain.handle('folioLedger:retryIntent', async (_, intentId) => {
    try {
      await requireCapability('folios.manage')
      return await db.folioLedger.retryIntent(intentId)
    } catch (e) { return { success: false, status: 'rejected', error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('folioLedger:getBalance', async (_, folioId) => {
    try {
      await requireCapability('folios.view')
      return await db.folioLedger.getBalance(folioId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to get folio balance')
    }
  })

  // ── Housekeeping Command Center IPC ───────────────────────────────────────
  ipcMain.handle('housekeepingCommandCenter:getDashboard', async (_, date) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_housekeeping.view')
      return await db.getHousekeepingDashboard(date)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load housekeeping dashboard')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:createAssignment', async (_, roomId, assignedTo, date, shift) => {
    try {
      await requireCapability('housekeeping.assign')
      return await db.createAssignment(roomId, assignedTo, date, shift)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to create assignment')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:updateAssignmentStatus', async (_, id, status, notes) => {
    try {
      await requireCapability('housekeeping.assign')
      return await db.updateAssignmentStatus(id, status, notes)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to update assignment')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:createInspection', async (_, roomId, inspectedBy, checklistResults) => {
    try {
      await requireCapability('housekeeping.inspect')
      return await db.createInspection(roomId, inspectedBy, checklistResults)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to create inspection')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:startTurnaround', async (_, bookingId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_housekeeping.view')
      return await db.startTurnaround(bookingId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to start turnaround')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:completeTurnaround', async (_, turnaroundId) => {
    try {
      await requireCapability('housekeeping.assign')
      return await db.completeTurnaround(turnaroundId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to complete turnaround')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:getTurnaroundTimes', async (_, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_housekeeping.view')
      return await db.getTurnaroundTimes(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load turnaround times')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:getProductivity', async (_, startDate, endDate) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_housekeeping.view')
      return await db.getProductivity(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load productivity data')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:getChecklistItems', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_housekeeping.view')
      return await db.getChecklistItems()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load checklist items')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:createChecklistItem', async (_, data) => {
    try {
      await requireCapability('housekeeping.inspect')
      return await db.createChecklistItem(data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to create checklist item')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:updateChecklistItem', async (_, id, data) => {
    try {
      await requireCapability('housekeeping.inspect')
      return await db.updateChecklistItem(id, data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to update checklist item')
    }
  })
  ipcMain.handle('housekeepingCommandCenter:deleteChecklistItem', async (_, id) => {
    try {
      await requireCapability('housekeeping.inspect')
      return await db.deleteChecklistItem(id)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to delete checklist item')
    }
  })

  // ── Maintenance Enterprise IPC ────────────────────────────────────────────
  ipcMain.handle('maintenanceEnterprise:getAllPreventiveSchedules', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('maintenance.view')
      return await db.getAllPreventiveSchedules()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load preventive schedules')
    }
  })
  ipcMain.handle('maintenanceEnterprise:createPreventiveSchedule', async (_, data) => {
    try {
      await requireCapability('maintenance.preventive')
      return await db.createPreventiveSchedule(data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to create preventive schedule')
    }
  })
  ipcMain.handle('maintenanceEnterprise:updatePreventiveSchedule', async (_, id, data) => {
    try {
      await requireCapability('maintenance.preventive')
      return await db.updatePreventiveSchedule(id, data)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to update preventive schedule')
    }
  })
  ipcMain.handle('maintenanceEnterprise:deletePreventiveSchedule', async (_, id) => {
    try {
      await requireCapability('maintenance.preventive')
      return await db.deletePreventiveSchedule(id)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to delete preventive schedule')
    }
  })
  ipcMain.handle('maintenanceEnterprise:getDuePreventive', async (_, date) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('maintenance.view')
      return await db.getDuePreventiveMaintenance(date)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load due preventive maintenance')
    }
  })
  ipcMain.handle('maintenanceEnterprise:completePreventive', async (_, id, completedBy, notes) => {
    try {
      await requireCapability('maintenance.preventive')
      return await db.completePreventiveMaintenance(id, completedBy, notes)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to complete preventive maintenance')
    }
  })
  ipcMain.handle('maintenanceEnterprise:setRoomOutOfOrder', async (_, roomId, startDate, reason, endDate, ticketId) => {
    try {
      await requireCapability('maintenance.ooo')
      return await db.setRoomOutOfOrder(roomId, startDate, reason, endDate, ticketId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to set room out of order')
    }
  })
  ipcMain.handle('maintenanceEnterprise:setRoomOutOfService', async (_, roomId, startDate, reason, endDate, ticketId) => {
    try {
      await requireCapability('maintenance.ooo')
      return await db.setRoomOutOfService(roomId, startDate, reason, endDate, ticketId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to set room out of service')
    }
  })
  ipcMain.handle('maintenanceEnterprise:returnRoomToService', async (_, downtimeId) => {
    try {
      await requireCapability('maintenance.ooo')
      return await db.returnRoomToService(downtimeId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to return room to service')
    }
  })
  ipcMain.handle('maintenanceEnterprise:getRoomDowntimeHistory', async (_, roomId) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('maintenance.view')
      return await db.getRoomDowntimeHistory(roomId)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load downtime history')
    }
  })
  ipcMain.handle('maintenanceEnterprise:getMaintenanceDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('maintenance.view')
      return await db.getMaintenanceDashboard()
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load maintenance dashboard')
    }
  })
  ipcMain.handle('maintenanceEnterprise:getDowntimeReport', async (_, startDate, endDate) => {
    try {
      await requireCapability('maintenance.preventive')
      return await db.getDowntimeReport(startDate, endDate)
    } catch (error) {
      throw new Error((/** @type {WorkflowErrorMessageReadView} */ (error))?.message || 'Failed to load downtime report')
    }
  })

  // ── Asset Registry & Vendors IPC ──────────────────────────────────────────
  ipcMain.handle('assetRegistry:getAssets', async (_, assetType, status) => {
    try { return await db.getPropertyAssets(assetType, status) }
    catch (e) { return [] }
  })
  ipcMain.handle('assetRegistry:createAsset', async (_, data) => {
    try {
      await requireCapability('maintenance.manage')
      return await db.createPropertyAsset(data)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:updateAsset', async (_, id, data) => {
    try {
      await requireCapability('maintenance.manage')
      return await db.updatePropertyAsset(id, data)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:deleteAsset', async (_, id) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('maintenance.manage')
      return await db.deletePropertyAsset(id)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:getMaintenanceHistory', async (_, assetId) => {
    try { return await db.getAssetMaintenanceHistory(assetId) }
    catch (e) { return [] }
  })
  ipcMain.handle('assetRegistry:logMaintenance', async (_, assetId, ticketId, description, cost, vendorId) => {
    try {
      await requireCapability('maintenance.manage')
      return await db.logAssetMaintenance(assetId, ticketId, description, cost, vendorId)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:getVendors', async (_, specialisation) => {
    try { return await db.getMaintenanceVendors(specialisation) }
    catch (e) { return [] }
  })
  ipcMain.handle('assetRegistry:createVendor', async (_, data) => {
    try {
      await requireCapability('maintenance.manage')
      return await db.createMaintenanceVendor(data)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:updateVendor', async (_, id, data) => {
    try {
      await requireCapability('maintenance.manage')
      return await db.updateMaintenanceVendor(id, data)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetRegistry:deleteVendor', async (_, id) => {
    try {
      requireRole('manager', 'admin', 'super_admin')
      await requireCapability('maintenance.manage')
      return await db.deleteMaintenanceVendor(id)
    } catch (e) { return { success: false, error: /** @type {WorkflowErrorMessageReadView} */ (e).message } }
  })

  // -- Asset Management (Phase 5 depth) ------------------------------------
  // Argument order mirrors DesktopApi/preload forwarding; IPC values are not
  // validated here.
  ipcMain.handle('assetManagement:getAssetCategories', async () => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetCategories() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createAssetCategory', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createAssetCategory(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:updateAssetCategory', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.updateAssetCategory(id, data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:deleteAssetCategory', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.deleteAssetCategory(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetWarranties', async (_, assetId) => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetWarranties(assetId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createAssetWarranty', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createAssetWarranty(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:updateAssetWarranty', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.updateAssetWarranty(id, data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:deleteAssetWarranty', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.deleteAssetWarranty(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetInspections', async (_, assetId) => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetInspections(assetId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createAssetInspection', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createAssetInspection(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:deleteAssetInspection', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.deleteAssetInspection(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetAttachments', async (_, assetId) => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetAttachments(assetId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createAssetAttachment', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createAssetAttachment(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:deleteAssetAttachment', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.deleteAssetAttachment(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetCosts', async (_, assetId) => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetCosts(assetId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:recordAssetCost', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.recordAssetCost(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetCostSummary', async (_, startDate, endDate) => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetCostSummary(startDate, endDate) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getPreventiveTemplates', async (_, categoryId) => {
    try { await requireCapability('asset_registry.view'); return await db.getPreventiveTemplates(categoryId) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createPreventiveTemplate', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createPreventiveTemplate(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:updatePreventiveTemplate', async (_, id, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.updatePreventiveTemplate(id, data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:deletePreventiveTemplate', async (_, id) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.deletePreventiveTemplate(id) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getPreventiveAssignments', async (_, assetId, status) => {
    try { await requireCapability('asset_registry.view'); return await db.getPreventiveAssignments(assetId, status) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:createPreventiveAssignment', async (_, data) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.createPreventiveAssignment(data) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:completePreventiveAssignment', async (_, id, notes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.completePreventiveAssignment(id, notes) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:skipPreventiveAssignment', async (_, id, notes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.skipPreventiveAssignment(id, notes) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:generatePreventiveAssignments', async () => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.generatePreventiveAssignments() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:getAssetDashboard', async () => {
    try { await requireCapability('asset_registry.view'); return await db.getAssetDashboard() }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })
  ipcMain.handle('assetManagement:setAssetRoomSellability', async (_, assetId, affectsSellability, sellabilityNotes) => {
    try { requireRole('manager', 'admin', 'super_admin'); await requireCapability('asset_registry.manage'); return await db.setAssetRoomSellability(assetId, affectsSellability, sellabilityNotes) }
    catch (e) { return { success: false, error: /** @type {ErrorMessageReadView} */ (e).message } }
  })

  // The Error constructor assertions below are expected-data views for existing Error/Supabase messages; they do not validate caught values, and Error retains its existing coercion.
  // ── Operations Compliance IPC ─────────────────────────────────────────────
  ipcMain.handle('operationsCompliance:createLinenStocktake', async (_, items) => {
    try {
      await requireCapability('linen.manage')
      return await db.createLinenStocktake(items)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to create linen stocktake'))
    }
  })
  ipcMain.handle('operationsCompliance:getLinenDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('linen_laundry.view')
      return await db.getLinenDashboard()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load linen dashboard'))
    }
  })
  ipcMain.handle('operationsCompliance:reportDamagedLinen', async (_, itemId, quantity, reason) => {
    try {
      await requireCapability('linen.manage')
      return await db.reportDamagedLinen(itemId, quantity, reason)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to report damaged linen'))
    }
  })
  ipcMain.handle('operationsCompliance:chargeDamagedLinen', async (_, bookingId, linenItemId, quantity, amount) => {
    try {
      await requireCapability('linen.manage')
      return await db.chargeDamagedLinen(bookingId, linenItemId, quantity, amount)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to charge damaged linen'))
    }
  })
  ipcMain.handle('operationsCompliance:claimLostFoundItem', async (_, itemId, claimerName, claimerContact, disposition) => {
    try {
      await requireCapability('lost_found.manage')
      return await db.claimLostFoundItem(itemId, claimerName, claimerContact, disposition)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to claim lost & found item'))
    }
  })
  ipcMain.handle('operationsCompliance:getLostFoundDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('lost_found.view')
      return await db.getLostFoundDashboard()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load lost & found dashboard'))
    }
  })
  ipcMain.handle('operationsCompliance:resolveIncident', async (_, id, resolution, resolvedBy) => {
    try {
      await requireCapability('incidents.manage')
      return await db.resolveIncident(id, resolution, resolvedBy)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to resolve incident'))
    }
  })
  ipcMain.handle('operationsCompliance:getIncidentDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('incident_log.view')
      return await db.getIncidentDashboard()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load incident dashboard'))
    }
  })
  ipcMain.handle('operationsCompliance:getVisitorDashboard', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('visitor_register.view')
      return await db.getVisitorDashboard()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load visitor dashboard'))
    }
  })
  ipcMain.handle('operationsCompliance:getVisitorHistory', async (_, startDate, endDate) => {
    try {
      await requireCapability('visitors.manage')
      return await db.getVisitorHistory(startDate, endDate)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load visitor history'))
    }
  })
  ipcMain.handle('operationsCompliance:getEvacuationList', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('emergency_list.view')
      return await db.getEvacuationList()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load evacuation list'))
    }
  })
  ipcMain.handle('operationsCompliance:exportEvacuationReport', async () => {
    try {
      await requireCapability('emergency.view')
      return await db.exportEvacuationReport()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to export evacuation report'))
    }
  })
  ipcMain.handle('operationsCompliance:createShiftHandover', async (_, data) => {
    try {
      await requireCapability('shift_handover.manage')
      return await db.createComplianceShiftHandover(data)
    } catch (error) {
      return { success: false, error: /** @type {ErrorMessageReadView | null | undefined} */ (error)?.message || 'Failed to create shift handover' }
    }
  })
  ipcMain.handle('operationsCompliance:completeShiftHandover', async (_, id) => {
    try {
      await requireCapability('shift_handover.manage')
      return await db.completeShiftHandover(id)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to complete shift handover'))
    }
  })
  ipcMain.handle('operationsCompliance:getShiftHandoverHistory', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('shift_handover.manage')
      return await db.getShiftHandoverHistory()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load shift handover history'))
    }
  })

  // The Error constructor assertions below are expected-data views for existing Error/Supabase messages; they do not validate caught values, and Error retains its existing coercion.
  // ── Advanced Booking Engine ──────────────────────────────────────────────
  ipcMain.handle('bookingEngine:calculatePrice', async (_, roomTypeId, checkIn, checkOut, numGuests) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_booking_engine.view')
      return await db.calculateBookingPrice(roomTypeId, checkIn, checkOut, numGuests)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to calculate price'))
    }
  })
  ipcMain.handle('bookingEngine:checkAvailability', async (_, roomTypeId, checkIn, checkOut, numRooms) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_booking_engine.view')
      return await db.checkBookingAvailability(roomTypeId, checkIn, checkOut, numRooms)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to check availability'))
    }
  })
  ipcMain.handle('bookingEngine:getUpsells', async (_, roomTypeId, checkIn, checkOut, numGuests) => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_booking_engine.view')
      return await db.getBookingUpsells(roomTypeId, checkIn, checkOut, numGuests)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to get booking upsells'))
    }
  })
  ipcMain.handle('bookingEngine:createIntent', async (_, roomTypeId, checkIn, checkOut, numGuests, priceEstimate, options) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.createBookingEngineIntent(roomTypeId, checkIn, checkOut, numGuests, priceEstimate, options)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to create booking intent'))
    }
  })
  ipcMain.handle('bookingEngine:confirmIntent', async (_, intentOrId, confirmation) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.confirmBookingEngineIntent(intentOrId, confirmation)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to confirm booking intent'))
    }
  })
  ipcMain.handle('bookingEngine:getRules', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_booking_engine.view')
      return await db.getBookingEngineRules()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load booking engine rules'))
    }
  })
  ipcMain.handle('bookingEngine:createRule', async (_, data) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.createBookingEngineRule(data)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to create booking engine rule'))
    }
  })
  ipcMain.handle('bookingEngine:updateRule', async (_, id, data) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.updateBookingEngineRule(id, data)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to update booking engine rule'))
    }
  })
  ipcMain.handle('bookingEngine:deleteRule', async (_, id) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.deleteBookingEngineRule(id)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to delete booking engine rule'))
    }
  })
  ipcMain.handle('bookingEngine:getUpsellsList', async () => {
    try {
      await requireCapabilityOrDevEnterprisePreview('advanced_booking_engine.view')
      return await db.getBookingUpsellsList()
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to load booking engine upsells'))
    }
  })
  ipcMain.handle('bookingEngine:createUpsell', async (_, data) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.createBookingUpsell(data)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to create booking engine upsell'))
    }
  })
  ipcMain.handle('bookingEngine:updateUpsell', async (_, id, data) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.updateBookingUpsell(id, data)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to update booking engine upsell'))
    }
  })
  ipcMain.handle('bookingEngine:deleteUpsell', async (_, id) => {
    try {
      await requireCapability('advanced_booking_engine.manage')
      return await db.deleteBookingUpsell(id)
    } catch (error) {
      throw new Error(/** @type {string} */ ((/** @type {ErrorMessageReadView | null | undefined} */ (error)?.message) || 'Failed to delete booking engine upsell'))
    }
  })

  /** @typedef {import('../shared/desktopIpcContracts.js').RestaurantAccountingArguments} RestaurantAccountingArguments */
  const restaurantAccountingV2Operations = /** @satisfies {Record<keyof RestaurantAccountingArguments, unknown>} */ ({
    getAccounts: ['accounting.read', db.getRestaurantAccountsV2],
    exportChart: ['accounting.export', db.getRestaurantChartExportV3],
    createAccount: ['accounting.manage', db.createRestaurantAccountV2],
    updateAccount: ['accounting.manage', db.updateRestaurantAccountV2],
    setCashFlow: ['accounting.manage', db.setRestaurantAccountCashFlowV2],
    deleteAccount: ['accounting.manage', db.deleteRestaurantAccountV2],
    seedAccounts: ['accounting.manage', db.seedRestaurantAccountsV2],
    postOpeningBalance: ['accounting.manage', db.postRestaurantOpeningBalanceV2],
    getLedger: ['accounting.read', db.getRestaurantLedgerWorkspaceV2],
    getLedgerPage: ['accounting.read', db.getRestaurantLedgerPageV2],
    exportLedger: ['accounting.export', db.getRestaurantLedgerExportV2],
    exportLedgerReport: ['accounting.export', db.getRestaurantLedgerExportV3],
    createJournal: ['accounting.manage', db.createRestaurantJournalV2],
    createManualJournalDraft: ['accounting.manage', db.createRestaurantManualJournalDraftV2],
    createAndSubmitManualJournal: ['accounting.manage', db.createAndSubmitRestaurantManualJournalV2],
    getManualJournalSubmissionStatus: ['accounting.manage', db.getRestaurantManualJournalSubmissionStatusV2],
    submitLegacyJournal: ['accounting.manage', db.submitRestaurantManualJournalV2],
    submitManualJournal: ['accounting.manage', db.submitRestaurantManualJournalV2],
    approveManualJournal: ['accounting.manage', db.approveRestaurantManualJournalV2],
    postManualJournal: ['accounting.manage', db.postRestaurantManualJournalV2],
    reverseJournal: ['accounting.manage', db.reverseRestaurantJournalV2],
    getPosMappings: ['accounting.read', db.getRestaurantPosMappingsV2],
    setPosMapping: ['accounting.manage', db.setRestaurantPosMappingV2],
    setEffectivePosMapping: ['accounting.manage', db.setRestaurantPosMappingEffectiveV2],
    postPosOrder: ['accounting.manage', db.postRestaurantPosOrderV2],
    getAp: ['accounting.read', db.getRestaurantApWorkspaceV2],
    exportAp: ['accounting.export', db.getRestaurantApExportV3],
    getApSupplierStatement: ['accounting.read', db.getRestaurantApSupplierStatementV2],
    setApSettings: ['accounting.manage', db.setRestaurantApGlSettingsV2],
    createBill: ['accounting.manage', db.createRestaurantBillV2],
    submitBill: ['accounting.manage', db.submitRestaurantBillV2],
    approveBill: ['accounting.manage', db.approveRestaurantBillV2],
    payBill: ['accounting.ap_pay', db.payRestaurantBillV2],
    createCreditNote: ['accounting.manage', db.createRestaurantApCreditNoteV2],
    submitCreditNote: ['accounting.manage', db.submitRestaurantApCreditNoteV2],
    approveCreditNote: ['accounting.manage', db.approveRestaurantApCreditNoteV2],
    saveBankAccount: ['accounting.manage', db.saveRestaurantBankAccountV2],
    getBank: ['accounting.read', db.getRestaurantBankWorkspaceV2],
    exportBank: ['accounting.export', db.getRestaurantBankExportV3],
    importBank: ['accounting.manage', db.importRestaurantBankStatementV3],
    getBankCandidates: ['accounting.read', db.getRestaurantBankMatchCandidatesV1],
    proposeBankAllocation: ['accounting.bank_approve', db.proposeRestaurantBankMatchAllocationV1],
    reviewBankAllocation: ['accounting.bank_approve', db.reviewRestaurantBankMatchAllocationV1],
    exceptBank: ['accounting.manage', db.exceptRestaurantBankTransactionV2],
    createReconciliation: ['accounting.manage', db.createRestaurantBankReconciliationV2],
    completeReconciliation: ['accounting.bank_approve', db.completeRestaurantBankReconciliationV2],
    getBankPacket: ['accounting.read', db.getRestaurantBankReconciliationPacketV2],
    matchSettlementToBank: ['accounting.manage', db.matchRestaurantSettlementToBankTransactionV2],
    getTax: ['accounting.read', db.getRestaurantTaxWorkspaceV2],
    getTaxAdjustments: ['accounting.read', db.getRestaurantTaxAdjustmentsV2],
    exportTax: ['accounting.export', db.getRestaurantTaxExportV3],
    setTaxConfig: ['accounting.manage', db.setRestaurantTaxConfigurationV2],
    generateTax: ['accounting.manage', db.generateRestaurantTaxWorkingPaperV2],
    createTaxAmendment: ['accounting.manage', db.createRestaurantTaxAmendmentV2],
    generateTaxAmendment: ['accounting.manage', db.generateRestaurantTaxAmendmentWorkingPaperV2],
    recordTaxAdjustment: ['accounting.manage', db.recordRestaurantTaxAdjustmentV2],
    approveTaxAdjustment: ['accounting.tax_file', db.approveRestaurantTaxAdjustmentV2],
    reviewTax: ['accounting.manage', db.reviewRestaurantTaxWorkingPaperV2],
    approveTax: ['accounting.tax_file', db.approveRestaurantTaxWorkingPaperV2],
    fileTax: ['accounting.tax_file', db.fileRestaurantTaxWorkingPaperV2],
    getTaxPacket: ['accounting.read', db.getRestaurantTaxFilingPacketV2],
    getBudgets: ['accounting.read', db.getRestaurantBudgetMatrixV2],
    exportBudgets: ['accounting.export', db.getRestaurantBudgetExportV3],
    saveBudgets: ['accounting.manage', db.saveRestaurantBudgetMatrixV2],
    approveBudgetVersion: ['accounting.manage', db.approveRestaurantBudgetVersionV2],
    createBudgetTemplate: ['accounting.manage', db.createRestaurantBudgetTemplateV2],
    applyBudgetTemplate: ['accounting.manage', db.applyRestaurantBudgetTemplateV2],
    getStatements: ['accounting.read', db.getRestaurantFinancialStatementsV2],
    exportStatements: ['accounting.export', db.getRestaurantStatementsExportV3],
    getPayroll: ['accounting.payroll_view', db.getRestaurantPayrollWorkspaceV2],
    exportPayrollRegister: ['accounting.payroll_export', db.getRestaurantPayrollExportV3],
    getPayrollRecords: ['accounting.payroll_view', db.getRestaurantPayrollRecordsV2],
    getPayrollReadiness: ['accounting.payroll_manage', db.getRestaurantPayrollReadinessV2],
    setPayrollTerms: ['accounting.payroll_manage', db.setRestaurantPayrollTermsV2],
    setPayrollConfig: ['accounting.payroll_manage', db.setRestaurantPayrollConfigurationV2],
    createPayPeriod: ['accounting.payroll_manage', db.createRestaurantPayPeriodV2],
    setPayrollTime: ['accounting.payroll_manage', db.setRestaurantPayrollTimeV2],
    approvePayrollTime: ['accounting.payroll_manage', db.approveRestaurantPayrollTimeV2],
    calculatePayroll: ['accounting.payroll_manage', db.calculateRestaurantPayrollV2],
    approvePayroll: ['accounting.payroll_manage', db.approveRestaurantPayrollV2],
    exportPayroll: ['accounting.payroll_export', db.exportRestaurantPayrollPaymentsV2],
    setPayrollGl: ['accounting.payroll_manage', db.setRestaurantPayrollGlSettingsV2],
    postPayroll: ['accounting.payroll_manage', db.postRestaurantPayrollV2],
    settlePayroll: ['accounting.payroll_manage', db.settleRestaurantPayrollV2],
    reconcilePayrollSettlement: ['accounting.bank_approve', db.reconcileRestaurantPayrollSettlementV2],
    closePayroll: ['accounting.payroll_manage', db.closeRestaurantPayrollV2],
    setPayrollAttendanceDisposition: ['accounting.payroll_manage', db.setRestaurantPayrollAttendanceDispositionV2],
    getPayrollAttendanceReconciliation: ['accounting.payroll_view', db.getRestaurantPayrollAttendanceReconciliationV2],
    getReadiness: ['accounting.read', db.getRestaurantAccountingReadinessV2],
    getActivationState: ['accounting.read', db.getRestaurantAccountingActivationStateV2],
    prepareHistoricalCutover: ['accounting.manage', db.prepareRestaurantHistoricalCutoverV2],
    approveCutover: ['accounting.manage', db.approveRestaurantHistoricalCutoverV2],
    getCutoverBatches: ['accounting.read', db.getRestaurantHistoricalCutoverBatchesV2],
    getCutoverBatch: ['accounting.read', db.getRestaurantHistoricalCutoverBatchV2],
    applyCutover: ['accounting.manage', db.applyRestaurantHistoricalCutoverV2],
    activateAccounting: ['accounting.manage', db.activateRestaurantAccountingV2],
    suspendAccounting: ['accounting.manage', db.suspendRestaurantAccountingV2],
    getSourceCoverage: ['accounting.read', db.getRestaurantFinancialSourceCoverageV2],
    getPeriodClose: ['accounting.read', db.getRestaurantPeriodCloseV2],
    preparePeriodClose: ['accounting.close', db.prepareRestaurantPeriodCloseV2],
    approvePeriodClose: ['accounting.close', db.approveRestaurantPeriodCloseV2],
    reopenPeriodClose: ['accounting.close', db.reopenRestaurantPeriodCloseV2]
  })
  ipcMain.handle('restaurantAccountingV2:invoke', async (_, operation, args = []) => {
    // The operation table is the concrete IPC dispatch map. Keep its existing
    // truthiness rejection below; this indexed view adds no runtime validation.
    const contract = restaurantAccountingV2Operations[/** @type {keyof typeof restaurantAccountingV2Operations} */ (operation)]
    if (!contract) throw new Error('Unsupported Restaurant Accounting operation')
    const [capability, handler] = contract
    try {
      await requireCapability(capability)
      return await handler(...(Array.isArray(args) ? args : []))
    } catch (error) {
      throw new (/** @type {ErrorConstructorWithRuntimeMessage} */ (Error))((/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || `Restaurant Accounting ${operation} failed`)
    }
  })
  ipcMain.handle('restaurantAccountingV2:exportFile', async (event, payload = {}) => {
    const operation = String(payload?.operation || '')
    const format = String(payload?.format || '').toLowerCase()
    if (!ACCOUNTING_FILE_EXPORT_OPERATIONS.has(operation)) throw new Error('Unsupported Accounting export operation')
    if (!ACCOUNTING_EXPORT_FILE_FORMATS.includes(format)) throw new Error('Unsupported Accounting export format')
    // The existing export allowlist narrows operation to this dispatch table's
    // export keys; retain the following missing-contract error path unchanged.
    const contract = restaurantAccountingV2Operations[/** @type {keyof typeof restaurantAccountingV2Operations} */ (operation)]
    if (!contract) throw new Error('Accounting export contract is unavailable')
    const [capability, handler] = contract
    await requireCapability(capability)
    const parentWin = BrowserWindow.fromWebContents(event.sender)
    const extension = format === 'xlsx' ? 'xlsx' : format
    const baseName = String(payload?.fileName || `accounting-${operation}`).replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || `accounting-${operation}`
    const { filePath, canceled } = await showAccountingExportSaveDialog({ app, dialog, parentWindow: parentWin, options: {
      title: `Export Accounting ${format.toUpperCase()}`,
      defaultPath: buildReportExportFilename({ prefix: APP_EXPORT_PREFIX, reportTitle: baseName, extension }),
      filters: [{ name: `${format.toUpperCase()} Files`, extensions: [extension] }]
    } })
    if (canceled || !filePath) return { success: false, canceled: true }

    /** @type {AccountingExportFileSourceExpectedData | null} */
    let source = null
    /** @type {AccountingExportFileSourceExpectedData | null} */
    let exportSource = null
    let companionFilePath = null
    let companionFileHash = null
    let fileSaved = false
    let artifactRegistrationAttempted = false
    let saved = null
    let rows = 0
    let fileHash = null
    try {
      const response = await handler(...(Array.isArray(payload?.args) ? payload.args : []))
      // This view matches the existing completeness guard's report envelope;
      // that guard checks certification but does not validate every RPC field.
      source = assertCompleteAccountingExport(/** @type {Parameters<typeof assertCompleteAccountingExport>[0]} */ (unwrapAccountingExportResponse(response)))
      /** @type {AccountingExportSettingsExpectedData} */
      const settings = await db.getSettings().catch(() => ({}))
      exportSource = {
        ...source,
        lodge_name: source.lodge_name || settings?.lodge_name || settings?.company_name || source.parameters?.lodge_id || 'Lodge',
        company_name: source.company_name || settings?.company_name || null
      }
      companionFilePath = format === 'pdf' ? filePath.replace(/\.pdf$/i, '.json') : null
      if (companionFilePath) {
        const companion = writeAccountingExportFile(companionFilePath, 'json', exportSource, null)
        const companionStats = verifyAccountingExportFile(companionFilePath, 'json')
        companionFileHash = crypto.createHash('sha256').update(fs.readFileSync(companionFilePath)).digest('hex')
        if (companionStats.size !== companion.bytes.length) throw new Error('The accounting detailed companion was not written completely.')
      }

      if (format === 'pdf') {
        const envelope = buildAccountingExportEnvelope(exportSource, /** @type {AccountingExportFileFormat} */ (format), companionFilePath)
        const html = buildAccountingExportPdfHtml(envelope, { fileName: baseName, companionFilePath })
        const pdfBytes = await renderHtmlToPdfBuffer(html, { pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } }, { minTextLength: 40 })
        fs.writeFileSync(filePath, pdfBytes)
        rows = accountingExportRowCount(exportSource)
      } else {
        // The earlier allowlist check establishes this format union; carry that
        // existing runtime narrowing through Array.includes' type signature.
        const output = writeAccountingExportFile(filePath, /** @type {AccountingExportFileFormat} */ (format), exportSource, null)
        rows = output.rowCount
      }
      saved = verifyAccountingExportFile(filePath, /** @type {AccountingExportFileFormat} */ (format))
      fileHash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
      fileSaved = true
      const identity = accountingExportIdentity(exportSource)
      artifactRegistrationAttempted = true
      await recordAccountingArtifact(exportSource, {
        // The earlier format allowlist check is the existing runtime guard.
        artifactType: /** @type {AccountingExportFileFormat} */ (format),
        filePath,
        fileHash,
        byteCount: saved.size,
        detailedCompanionPath: companionFilePath,
        detailedCompanionHash: companionFilePath ? companionFileHash : null
      })
      return {
        success: true,
        filePath,
        companionFilePath,
        format,
        rows,
        dataHash: identity.datasetHash,
        exportId: identity.exportId,
        reportRunId: identity.reportRunId,
        fileHash,
        byteCount: saved.size,
        artifactStatus: 'complete',
        artifact_status: 'complete'
      }
    } catch (error) {
      const serverError = (/** @type {CaughtErrorMessageReadView | null | undefined} */ (error))?.message || 'Accounting export failed'
      let artifactStatus = artifactRegistrationAttempted ? 'registration_unconfirmed' : 'not_registered'
      let artifactError = ''
      if (source && !artifactRegistrationAttempted) {
        artifactRegistrationAttempted = true
        try {
          await recordAccountingArtifact(source, {
            // The earlier format allowlist check is the existing runtime guard.
            artifactType: /** @type {AccountingExportFileFormat} */ (format),
            filePath: fileSaved ? filePath : null,
            fileHash: fileSaved ? fileHash : null,
            byteCount: fileSaved ? saved?.size || 0 : 0,
            detailedCompanionPath: companionFilePath,
            detailedCompanionHash: companionFileHash,
            artifactError: serverError
          })
          artifactStatus = 'failure_recorded'
        } catch (recordError) {
          artifactStatus = 'failure_record_unconfirmed'
          artifactError = ` Server failure evidence could not be confirmed: ${(/** @type {ErrorMessageReadView | null | undefined} */ (recordError))?.message || 'unknown artifact registration error'}`
        }
      }
      const prefix = fileSaved
        ? `File saved and verified at ${filePath}, but artifact registration failed or could not be confirmed: `
        : 'Accounting export failed: '
      return {
        success: false,
        error: `${prefix}${serverError}${artifactError}`,
        filePath: filePath || null,
        companionFilePath,
        fileSaved,
        artifactStatus,
        artifact_status: artifactStatus
      }
    }
  })
  if (!hostManagedWorkspaces) {
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  }
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

} // ordinary application startup; hidden storage host never enters this branch
