// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  CloudOff,
  CreditCard,
  Database,
  ListChecks,
  Monitor,
  Printer,
  RefreshCw,
  ScanLine,
  Server,
  Settings2,
  Wifi,
} from 'lucide-react';
import { useAccess, useAuth, useSettings } from '../../app-context';
import { canAccessCapability } from '../../../../shared/accessControl';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import { createBarcodeScannerDecoder } from '../../../../shared/barcodeScanner';
import { playScanBeep } from '../../../../shared/tillSound';
import {
  classifyHealthFailure,
  collapseHealthIssues,
  healthRetryDelayMs,
  resolveHealthIssues,
  upsertHealthIssue,
} from '../../../../shared/systemHealthIssues';
// W06: consolidated notices. The reducer + adapter only re-present the
// producer lists this page already verified (collapsed saved issues,
// RS09 health issues, unsettled payment operations) — no new read, poll
// or persistence. See shared/noticeCenterAdapter.js for the mapping.
import { createNoticeState } from '../../../../shared/noticeCenter';
import { noticeInputSignature, noticeInputsFromSignals, reconcileNotices } from '../../../../shared/noticeCenterAdapter';
import HposNoticeCenter from './HposNoticeCenter';
import BarRecoveryPanel from './BarRecoveryPanel';
import BarReplacementConnection from './BarReplacementConnection';
import { createLocalHposDevicePreferencesApi } from './bar-local/hposDevicePreferencesApi';
import { readDevicePendingState } from './bar-local/hposDevicePendingState.js';
import './bar-recovery.css';
import {
  HposButton,
  HposEmptyState,
  HposNotice,
  HposPageHero,
  HposStatusBadge,
} from './HposUi';
import LocalCatalogueTransfer from './LocalCatalogueTransfer.jsx';

import { parseBarLocalSetupReadiness } from './bar-local/hposSetupReadiness.js';

/** The mesh IPC handlers construct these outer results; the snapshot contract keeps runtime metadata leaves unknown. */
/** @typedef {{success?: boolean, error?: unknown, mesh?: import('../../../../shared/desktopIpcContracts.js').MeshHealthSnapshot}} HposMeshActionExpectedView */

/** The main handlers construct these envelopes; assertions below do not validate IPC/provider data. */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:runNow'>} HposSyncRunNowResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:retryFailed'>} HposSyncRetryFailedResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'sync:clearFailed'>} HposSyncClearFailedResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:discardLocalVoidRecord'>} HposDiscardVoidResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'reports:clearCriticalErrors'>} HposClearIssuesResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:saveHardwareSettings'>} HposSaveHardwareResult */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:testHardware'>} HposHardwareTestResult */
/** Variant-specific test leaves stay unknown; this consumer view permits the existing optional reads without claiming presence or validation. @typedef {HposHardwareTestResult & {verified?: unknown, manual?: unknown, message?: unknown, error?: unknown}} HposHardwareTestExpectedReadView */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').DesktopIpcResult<'pos:openDisplay'>} HposOpenDisplayResult */
/** UI APIs are string-typed; these assertions preserve the existing raw message expressions and Error coercion, without String conversion or runtime validation. */
/** Caught IPC errors are read through their existing `.message`; this view does not validate thrown values. @typedef {{message?: unknown}} HposCaughtErrorExpectedView */
/** Main's listPosSystemDisplays constructs these renderer fields from Electron's display list. */
/** @typedef {{id:string,label:string,isPrimary:boolean,bounds:{width:number,height:number}}} HposDisplayExpectedView */
/** Main's verifier returns the declared success/failure envelope; leaves remain as supplied by that producer. */
/** @typedef {{success?:unknown,error?:unknown,settings?:import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings}} HposBarcodeVerificationExpectedReadView */
/** Native Error performs its existing ToString on an arbitrary message value; this constructor view adds no conversion or validation. */
/** @typedef {new (message?:unknown) => Error} HposErrorConstructorWithRuntimeMessage */
/** The load path stores the exact empty object on rejection; only renderer-read fields are represented here as absent. */
/** @typedef {{pending?:never,failed?:never,isOnline?:never,lastSuccessfulSyncAt?:never}} HposEmptySyncStatusFallback */
/** The load path stores the exact empty object on rejection; only renderer-read fields are represented here as absent. */
/** @typedef {{pending?:never,failed?:never,pendingCount?:never,failedCount?:never}} HposEmptySyncDetailsFallback */
/** This finite draft view covers only the hardware fields this component edits; successful reads still use the concrete producer result. */
/** @typedef {Partial<Pick<import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings,'receipt_printer_name'|'receipt_paper_width'|'receipt_print_mode'|'auto_print_receipts'|'receipt_cut_enabled'|'cash_drawer_enabled'|'cash_drawer_manual'|'cash_drawer_open_on_cash'|'cash_drawer_open_timing'|'cash_drawer_pin'|'cash_drawer_pulse_on_ms'|'cash_drawer_pulse_off_ms'|'escpos_connection_type'|'escpos_network_host'|'escpos_network_port'|'escpos_printer_path'|'escpos_codepage'|'escpos_timeout_ms'|'payment_terminal_provider'|'payment_terminal_name'|'payment_terminal_mode'|'payment_terminal_bridge_url'|'payment_terminal_timeout_ms'|'barcode_scanner_enabled'|'barcode_scanner_min_length'|'barcode_scanner_max_length'|'barcode_scanner_inter_key_ms'|'barcode_scanner_idle_complete_ms'|'barcode_scanner_accept_enter'|'barcode_scanner_accept_tab'|'barcode_scanner_prefix'|'barcode_scanner_suffix'|'scanner_last_verified_at'|'customer_display_enabled'|'display_welcome_message'|'display_customer_display_id'|'display_bar_display_id'|'display_kitchen_display_id'|'display_customer_auto_open'>>} HposHardwareEditorDraft */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').SyncStatusSnapshot|HposEmptySyncStatusFallback|null} HposSyncStatusState */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').SyncDetailsResult|HposEmptySyncDetailsFallback|null} HposSyncDetailsState */
/** @typedef {import('../../../../shared/desktopIpcContracts.js').PosHardwareSettingsResult|HposHardwareEditorDraft} HposHardwareState */
/** @typedef {import('../../app-context.jsx').SettingsRowView & {business_id?: unknown, businessId?: unknown, outletId?: unknown, device_id?: unknown}} HposHealthSettingsReadView */

/** Expected UI projection only; the assertion does not validate persisted row content. Selected leaves remain unknown. */
/** @typedef {Record<string, unknown> & {_queue_id?: unknown, id?: unknown, action?: unknown, event_type?: unknown, type?: unknown, scope?: unknown, operation?: unknown, severity?: unknown, level?: unknown}} PosHealthRowProjection */
/** @param {unknown} row */
const queueId = (row) => /** @type {PosHealthRowProjection | null | undefined} */ (row)?._queue_id || /** @type {PosHealthRowProjection | null | undefined} */ (row)?.id || null;
/** @param {unknown} row */
const eventName = (row) => String(/** @type {PosHealthRowProjection | null | undefined} */ (row)?.action || /** @type {PosHealthRowProjection | null | undefined} */ (row)?.event_type || /** @type {PosHealthRowProjection | null | undefined} */ (row)?.type || 'POS event').replaceAll('_', ' ');
/** @param {unknown} entry */
const issueLabel = (entry) => String(/** @type {PosHealthRowProjection | null | undefined} */ (entry)?.scope || /** @type {PosHealthRowProjection | null | undefined} */ (entry)?.operation || 'system')
  .replaceAll('_', ' ')
  .replace(/\bpos\b/gi, 'sale')
  .replace(/\brpc\b/gi, '')
  .replace(/\s+/g, ' ')
  .trim()
  .replace(/\b\w/g, (ch) => ch.toUpperCase()) || 'System';
/** @param {unknown} entry */
const issueTone = (entry) => {
  const scope = String(/** @type {PosHealthRowProjection | null | undefined} */ (entry)?.scope || /** @type {PosHealthRowProjection | null | undefined} */ (entry)?.operation || '').toLowerCase();
  const level = String(/** @type {PosHealthRowProjection | null | undefined} */ (entry)?.severity || /** @type {PosHealthRowProjection | null | undefined} */ (entry)?.level || '').toLowerCase();
  return scope.includes('financial') || scope.includes('db_init') || level === 'error' ? 'danger' : 'warning';
};
/** @param {string | number | null | undefined} ts */
const issueTime = (ts) => {
  if (!ts) return 'Time unknown';
  // The caller's row projection expects a timestamp scalar; invalid date values
  // still follow the existing Date behavior and this does not validate dates.
  try { return new Date(ts).toLocaleString('en-GB'); } catch { return ts; }
};
/** @param {string} value */
const localDate = (value) => {
  try { return new Date(value).toLocaleDateString('en-GB'); } catch { return value; }
};

/** @param {unknown} value @returns {Record<string, unknown>} */
const localAdminRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
  ? /** @type {Record<string, unknown>} */ (value)
  : {};
/** @param {unknown} value */
const localAdminText = (value) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
/** @param {unknown} value @returns {Record<string, unknown>} */
const unwrapLocalAdminRecord = (value) => {
  let record = localAdminRecord(value);
  for (const key of ['data', 'result']) {
    const nested = localAdminRecord(record[key]);
    if (Object.keys(nested).length > 0) record = nested;
  }
  return record;
};
/** @param {unknown} value */
const localAdminScopeKey = (value) => {
  const status = localAdminRecord(value);
  const adapter = localAdminRecord(status.adapter);
  const authority = localAdminRecord(adapter.authority);
  const session = localAdminRecord(status.session);
  const staff = localAdminRecord(session.staff);
  const authorityId = localAdminText(authority.authority_id);
  const epoch = localAdminText(authority.authority_epoch);
  const staffId = localAdminText(staff.staff_id || staff.id);
  const businessId = localAdminText(authority.business_id || authority.lodge_id);
  const outletId = localAdminText(authority.active_outlet_id || session.outlet_id);
  return authorityId && epoch && staffId && businessId && outletId ? [authorityId, epoch, businessId, outletId, staffId].join(':') : '';
};

/** @param {{canManageBackup: boolean, canManageUpdates: boolean}} props */
function LocalBarSystemHealth({ canManageBackup, canManageUpdates }) {
  const [backupSnapshot, setBackupSnapshot] = useState(/** @type {unknown} */ (null));
  const [recoverySnapshot, setRecoverySnapshot] = useState(/** @type {unknown} */ (null));
  const [updateSnapshot, setUpdateSnapshot] = useState(/** @type {unknown} */ (null));
  const [desktopSnapshot, setDesktopSnapshot] = useState(/** @type {unknown} */ (null));
  const [serviceSnapshot, setServiceSnapshot] = useState(/** @type {unknown} */ (null));
  const [cloudSnapshot, setCloudSnapshot] = useState(/** @type {unknown} */ (null));
  const [supportSnapshot, setSupportSnapshot] = useState(/** @type {Record<string, unknown>|null} */ (null));
  const [readinessSnapshot, setReadinessSnapshot] = useState(/** @type {ReturnType<typeof parseBarLocalSetupReadiness>|null} */ (null));
  const [readStates, setReadStates] = useState({ backup: 'loading', recovery: 'loading', update: 'loading', desktop: 'loading', service: 'loading', cloud: 'loading', readiness: 'loading' });
  const [selectedBackup, setSelectedBackup] = useState('');
  const [selectedPackage, setSelectedPackage] = useState('');
  const [backupLabel, setBackupLabel] = useState('manual');
  const [authorizedBy, setAuthorizedBy] = useState('');
  const [reason, setReason] = useState('');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [applyConfirm, setApplyConfirm] = useState('');
  const [desktopConfirm, setDesktopConfirm] = useState('');
  const [onlineDesktopOffer, setOnlineDesktopOffer] = useState('');
  const desktopOfferScope = useRef('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const refreshSequence = useRef(0);

  const refresh = useCallback(/** @param {{preserveError?: boolean}} [options] */ async (options = {}) => {
    const sequence = ++refreshSequence.current;
    setLoading(true);
    if (!options.preserveError) setError('');
    setBackupSnapshot(null);
    setRecoverySnapshot(null);
    setUpdateSnapshot(null);
    setDesktopSnapshot(null);
    setServiceSnapshot(null);
    setCloudSnapshot(null);
    setReadinessSnapshot(null);
    setReadStates({
      backup: canManageBackup ? 'loading' : 'unauthorized',
      recovery: canManageBackup ? 'loading' : 'unauthorized',
      update: canManageUpdates ? 'loading' : 'unauthorized',
      desktop: canManageUpdates ? 'loading' : 'unauthorized',
      service: canManageUpdates ? 'loading' : 'unauthorized',
      cloud: canManageUpdates ? 'loading' : 'unauthorized',
      readiness: 'loading',
    });
    setSelectedBackup('');
    setSelectedPackage('');
    setRestoreConfirm('');
    setApplyConfirm('');
    setDesktopConfirm('');
    const api = window.api?.barLocal;
    if (!api) {
      const message = 'Local Bar maintenance is not available in this application build.';
      setError((current) => options.preserveError && current ? current + ' ' + message : message);
      setLoading(false);
      return;
    }
    let beforeScope = '';
    try { beforeScope = localAdminScopeKey(await api.getStatus()); } catch { beforeScope = ''; }
    if (sequence !== refreshSequence.current) return;
    if (!beforeScope) {
      setReadStates({ backup: 'unavailable', recovery: 'unavailable', update: 'unavailable', desktop: 'unavailable', service: 'unavailable', cloud: 'unavailable', readiness: 'unavailable' });
      setError('The signed-in Bar, outlet and operator scope could not be verified. Sign in again, then refresh local status.');
      setLoading(false);
      return;
    }
    const [backupResult, recoveryResult, updateResult, desktopResult, serviceResult, cloudResult, readinessResult] = await Promise.allSettled([
      canManageBackup ? api.adminBackups() : Promise.resolve(null),
      canManageBackup ? api.adminRecoveryStatus() : Promise.resolve(null),
      canManageUpdates ? api.adminUpdateStatus() : Promise.resolve(null),
      canManageUpdates && typeof api.desktopUpdateStatus === 'function' ? api.desktopUpdateStatus() : Promise.resolve(null),
      canManageUpdates && typeof api.adminStatus === 'function' ? api.adminStatus() : Promise.resolve(null),
      canManageUpdates && typeof api.adminCloudSyncStatus === 'function' ? api.adminCloudSyncStatus() : Promise.resolve(null),
      typeof api.refreshReadiness === 'function' ? api.refreshReadiness() : Promise.resolve(null),
    ]);
    let afterScope = '';
    try { afterScope = localAdminScopeKey(await api.getStatus()); } catch { afterScope = ''; }
    if (sequence !== refreshSequence.current) return;
    if (afterScope !== beforeScope) {
      setReadStates({ backup: 'unavailable', recovery: 'unavailable', update: 'unavailable', desktop: 'unavailable', service: 'unavailable', cloud: 'unavailable', readiness: 'unavailable' });
      setError('The active Bar or outlet changed while status was loading. Refresh to verify the current scope.');
      setLoading(false);
      return;
    }
    if (desktopOfferScope.current !== afterScope) {
      desktopOfferScope.current = afterScope;
      setOnlineDesktopOffer('');
    }
    const backupPayload = backupResult.status === 'fulfilled' ? unwrapLocalAdminRecord(backupResult.value) : {};
    const recoveryEnvelope = recoveryResult.status === 'fulfilled' ? unwrapLocalAdminRecord(recoveryResult.value) : {};
    const recoveryPayload = localAdminRecord(recoveryEnvelope.recovery);
    const recoveryArchive = localAdminRecord(recoveryPayload.archive);
    const backupSchedule = localAdminRecord(backupPayload.schedule);
    const copyStatusValid = /** @type {unknown[]} */ (['not_configured', 'available', 'unavailable']).includes(backupPayload.copy_destination_status)
      && (backupPayload.copy_packages === null || Array.isArray(backupPayload.copy_packages));
    const restoreEvidenceStatus = recoveryPayload.restore_evidence_status;
    const lastVerifiedRestore = localAdminRecord(recoveryPayload.last_verified_restore);
    const restoreEvidenceValid = /** @type {unknown[]} */ (['verified', 'none', 'unavailable']).includes(restoreEvidenceStatus)
      && (restoreEvidenceStatus !== 'verified' || (lastVerifiedRestore.verified === true
        && typeof lastVerifiedRestore.requested_time === 'string'
        && typeof lastVerifiedRestore.completed_at === 'string'
        && typeof lastVerifiedRestore.base_id === 'string'
        && typeof lastVerifiedRestore.cleanup_complete === 'boolean'
        && Array.isArray(lastVerifiedRestore.checks)));
    const updatePayload = updateResult.status === 'fulfilled' ? unwrapLocalAdminRecord(updateResult.value) : {};
    const serviceEnvelope = serviceResult.status === 'fulfilled' ? unwrapLocalAdminRecord(serviceResult.value) : {};
    const servicePayload = localAdminRecord(serviceEnvelope.status);
    const cloudEnvelope = cloudResult.status === 'fulfilled' ? unwrapLocalAdminRecord(cloudResult.value) : {};
    const cloudPayload = localAdminRecord(cloudEnvelope.status);
    let readinessPayload = null;
    if (readinessResult.status === 'fulfilled' && readinessResult.value !== null) {
      try { readinessPayload = parseBarLocalSetupReadiness(readinessResult.value); } catch { readinessPayload = null; }
    }
    const backupShapeVerified = Array.isArray(backupPayload.packages)
      && typeof backupPayload.configured === 'boolean'
      && typeof backupPayload.schedule_installed === 'boolean'
      && typeof backupPayload.key_configured === 'boolean'
      && copyStatusValid
      && /** @type {unknown[]} */ (['ok', 'failed', 'interrupted', 'unknown']).includes(backupSchedule.last_run_result);
    const recoveryShapeVerified = Array.isArray(recoveryPayload.packages)
      && typeof recoveryArchive.enabled === 'boolean'
      && typeof recoveryPayload.automatic_pruning === 'boolean'
      && restoreEvidenceValid;
    const serviceShapeVerified = typeof localAdminRecord(servicePayload.service).version === 'string'
      && typeof localAdminRecord(servicePayload.database).reachable === 'boolean';
    const cloudShapeVerified = typeof cloudPayload.available === 'boolean';
    /** @type {string[]} */
    const refreshErrors = [];
    if (canManageBackup) {
      if (backupResult.status === 'fulfilled' && backupResult.value !== null && backupShapeVerified) { setBackupSnapshot(backupResult.value); setReadStates((value) => ({ ...value, backup: 'verified' })); }
      else { setReadStates((value) => ({ ...value, backup: 'unavailable' })); refreshErrors.push('Backup: status unavailable'); }
      if (recoveryResult.status === 'fulfilled' && recoveryResult.value !== null && recoveryShapeVerified) { setRecoverySnapshot(recoveryResult.value); setReadStates((value) => ({ ...value, recovery: 'verified' })); }
      else { setReadStates((value) => ({ ...value, recovery: 'unavailable' })); refreshErrors.push('Recovery: status unavailable'); }
    }
    if (canManageUpdates) {
      if (updateResult.status === 'fulfilled' && updateResult.value !== null && typeof updatePayload.status === 'string' && Array.isArray(updatePayload.inbox)) { setUpdateSnapshot(updateResult.value); setReadStates((value) => ({ ...value, update: 'verified' })); }
      else { setReadStates((value) => ({ ...value, update: 'unavailable' })); refreshErrors.push('Service update: status unavailable'); }
      if (desktopResult.status === 'fulfilled' && desktopResult.value !== null) { setDesktopSnapshot(desktopResult.value); setReadStates((value) => ({ ...value, desktop: 'verified' })); }
      else { setReadStates((value) => ({ ...value, desktop: 'unavailable' })); if (desktopResult.status === 'rejected') refreshErrors.push('Desktop update: status unavailable'); }
      if (serviceResult.status === 'fulfilled' && serviceResult.value !== null && serviceShapeVerified) { setServiceSnapshot(serviceResult.value); setReadStates((value) => ({ ...value, service: 'verified' })); }
      else { setReadStates((value) => ({ ...value, service: 'unavailable' })); refreshErrors.push('Local service: status unavailable'); }
      if (cloudResult.status === 'fulfilled' && cloudResult.value !== null && cloudShapeVerified) { setCloudSnapshot(cloudResult.value); setReadStates((value) => ({ ...value, cloud: 'verified' })); }
      else { setReadStates((value) => ({ ...value, cloud: 'unavailable' })); refreshErrors.push('Cloud reporting: status unavailable'); }
    }
    if (readinessPayload) { setReadinessSnapshot(readinessPayload); setReadStates((value) => ({ ...value, readiness: 'verified' })); }
    else { setReadStates((value) => ({ ...value, readiness: 'unavailable' })); refreshErrors.push('Core local service and trading readiness: status unavailable'); }
    if (refreshErrors.length > 0) setError((current) => {
      const names = refreshErrors.map((entry) => entry.split(':')[0].trim());
      const summary = `Could not verify ${[...new Set(names)].join(', ')} status. Use Refresh status after checking local service access; unverified counts remain unknown.`;
      return options.preserveError && current ? `${current} ${summary}` : summary;
    });
    setLoading(false);
  }, [canManageBackup, canManageUpdates]);

  useEffect(() => { void refresh(); }, [refresh]);

  const backup = unwrapLocalAdminRecord(backupSnapshot);
  const recoveryEnvelope = unwrapLocalAdminRecord(recoverySnapshot);
  const recovery = localAdminRecord(recoveryEnvelope.recovery);
  const update = unwrapLocalAdminRecord(updateSnapshot);
  const desktopUpdate = unwrapLocalAdminRecord(desktopSnapshot);
  const serviceEnvelope = unwrapLocalAdminRecord(serviceSnapshot);
  const serviceStatus = localAdminRecord(serviceEnvelope.status);
  const serviceVersion = localAdminRecord(serviceStatus.service).version;
  const serviceDatabase = localAdminRecord(serviceStatus.database);
  const cloudEnvelope = unwrapLocalAdminRecord(cloudSnapshot);
  const cloud = localAdminRecord(cloudEnvelope.status);
  const navigate = useNavigate();
  const localReadiness = readinessSnapshot?.readiness || null;
  const readinessBlockers = readinessSnapshot?.blockers || [];
  const setupOnlyBlockers = readinessBlockers.length > 0 && readinessBlockers.every((entry) => ['empty_catalogue', 'no_active_staff'].includes(entry.code));
  const firstProductRequired = readinessBlockers.length === 1 && readinessBlockers[0]?.code === 'empty_catalogue';
  const packages = (Array.isArray(backup.packages) ? backup.packages : []).map(localAdminRecord);
  const inbox = (Array.isArray(update.inbox) ? update.inbox : []).map(localAdminRecord);
  /** @param {Record<string, unknown>} entry */
  const packageName = (entry) => localAdminText(entry.package || entry.package_name || entry.name);

  useEffect(() => {
    if (!selectedBackup) {
      const latest = localAdminRecord(backup.latest);
      if (typeof latest.file_name === 'string') setSelectedBackup(latest.file_name);
    }
    if (!selectedPackage) {
      const firstName = inbox.map(packageName).find(Boolean) || '';
      if (firstName) setSelectedPackage(firstName);
    }
  }, [backupSnapshot, updateSnapshot, selectedBackup, selectedPackage]);

  const loadSupportSnapshot = useCallback(/** @param {boolean} create */ async (create) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const api = window.api?.barLocal;
      if (!api || typeof api.adminGetSupportSnapshot !== 'function' || typeof api.adminCreateSupportSnapshot !== 'function') {
        throw new Error('Support snapshots are unavailable in this application build. Restart after updating the app.');
      }
      const envelope = unwrapLocalAdminRecord(create ? await api.adminCreateSupportSnapshot() : await api.adminGetSupportSnapshot());
      const snapshot = localAdminRecord(envelope.snapshot);
      if (!snapshot || !Number.isSafeInteger(snapshot.revision)) {
        setSupportSnapshot(null);
        setNotice('No support snapshot exists on this Bar yet. Create one when support asks for diagnostics.');
        return;
      }
      setSupportSnapshot(snapshot);
      setNotice(create
        ? 'Support snapshot revision ' + String(snapshot.revision) + ' created and stored on this Bar.'
        : 'Support snapshot revision ' + String(snapshot.revision) + ' loaded from this Bar.');
    } catch (snapshotError) {
      setError((/** @type {HposThrownMessageReadView} */ (snapshotError))?.message || 'The support snapshot could not be loaded. Refresh status before retrying.');
    } finally {
      setBusy(false);
    }
  }, []);

  const runAction = useCallback(/** @param {string} label @param {() => unknown} action */ async (label, action) => {
    setBusy(true);
    setError('');
    setNotice('');
    let confirmedFailure = false;
    try {
      const result = await action();
      const record = unwrapLocalAdminRecord(result);
      if (record.canceled === true) return;
      if (record.ok === false || record.status === 'failed') {
        confirmedFailure = true;
        throw new Error(localAdminText(record.message || record.error) || label + ' did not complete.');
      }
      const detail = localAdminText(record.file_name || record.installed_version || record.version || record.status);
      setNotice(detail ? label + ' completed: ' + detail : label + ' completed.');
      setRestoreConfirm('');
      setApplyConfirm('');
      await refresh();
    } catch (actionError) {
      const message = /** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (actionError))?.message || label + ' failed.');
      setError(confirmedFailure ? message : 'Could not confirm whether ' + label.toLowerCase() + ' completed. ' + message + ' Refresh status before retrying.');
      // A lost reply can follow a completed operation. Refresh status only; never
      // retry a backup, restore drill, or signed update automatically.
      void refresh({ preserveError: true });
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const runCloudSync = useCallback(async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = unwrapLocalAdminRecord(await window.api.barLocal.adminCloudSyncRun({}));
      const state = localAdminText(response.status);
      if (['failed', 'busy', 'not_configured', 'disabled', 'not_primary'].includes(state) || response.ok === false) {
        throw new Error(localAdminText(response.last_error_message || response.last_error_code || response.message) || `Reporting sync returned ${state || 'an unconfirmed state'}.`);
      }
      setNotice('Reporting sync attempt returned. Check the recorded ingested acknowledgement and remaining queue below; local sales do not wait for this upload.');
      await refresh();
    } catch (cause) {
      setError(`Reporting sync outcome could not be confirmed. Refresh status before taking another action. ${String((/** @type {HposThrownMessageReadView} */ (cause))?.message || 'Local reporting service unavailable.')}`);
      void refresh({ preserveError: true });
    } finally { setBusy(false); }
  }, [refresh]);

  const selectedBackupExists = packages.some((entry) => entry.file_name === selectedBackup);
  const selectedPackageRecord = inbox.find((entry) => packageName(entry) === selectedPackage);
  const selectedPackageExists = selectedPackageRecord?.manifest_present === true && !selectedPackageRecord?.error;
  const restoreReady = selectedBackupExists && authorizedBy.trim().length >= 3
    && reason.trim().length >= 8 && restoreConfirm === 'RESTORE_DRILL';
  const applyReady = update.apply_enabled === true && update.staged_state === 'staged' && authorizedBy.trim().length >= 3
    && reason.trim().length >= 8 && applyConfirm === 'APPLY_UPDATE';
  const desktopReady = desktopUpdate.availability === 'ready' && authorizedBy.trim().length >= 3
    && reason.trim().length >= 8 && desktopConfirm === 'INSTALL_APP_UPDATE';
  const cloudConfigured = cloud.configured === true && cloud.enabled === true;
  const cloudTransport = localAdminText(cloud.transport);
  const cloudModeLabel = readStates.cloud !== 'verified' ? 'Status unavailable'
    : cloudTransport === 'disabled' ? 'Disabled'
    : cloud.available !== true ? 'Status unavailable'
      : cloud.configured !== true ? 'Not configured'
        : cloud.enabled === true ? 'Enabled'
          : cloud.enabled === false ? 'Disabled' : 'Not confirmed';
  const cloudCanRun = canManageUpdates && cloudConfigured && cloudTransport === 'local_test' && cloud.available === true && cloud.signing_secret_configured === true;
  const nextDueLabel = Object.prototype.hasOwnProperty.call(cloud, 'next_due_at')
    ? typeof cloud.next_due_at === 'string' && cloud.next_due_at ? localDate(cloud.next_due_at) : cloud.next_due_at === null ? (cloudModeLabel === 'Enabled' ? 'No next attempt scheduled' : 'Not scheduled while reporting is off') : 'Not reported'
    : 'Unknown';
  const ackLabel = Object.prototype.hasOwnProperty.call(cloud, 'acknowledged_watermark')
    ? cloud.acknowledged_watermark === null ? 'No ingested acknowledgement recorded'
      : Number.isSafeInteger(cloud.acknowledged_watermark) && /** @type {number} */ (cloud.acknowledged_watermark) >= 0 ? `Sequence ${localAdminText(cloud.acknowledged_watermark)}` : 'Unknown'
    : 'Unknown';
  const lastSuccessfulUpload = Object.prototype.hasOwnProperty.call(cloud, 'last_success_at')
    ? typeof cloud.last_success_at === 'string' ? localDate(cloud.last_success_at)
      : cloud.last_success_at === null ? 'No successful upload recorded' : 'Unknown'
    : 'Unknown';
  const cloudErrorReported = Object.prototype.hasOwnProperty.call(cloud, 'last_error_message') && Object.prototype.hasOwnProperty.call(cloud, 'last_error_code');
  const errorLabel = localAdminText(cloud.last_error_message || cloud.last_error_code)
    || (cloudErrorReported && cloud.last_error_message === null && cloud.last_error_code === null ? 'No recorded upload error' : 'Unknown');
  const scheduleLabel = localAdminText(localAdminRecord(backup.schedule).schedule_state)
    || (typeof backup.schedule_installed === 'boolean' ? (backup.schedule_installed ? 'installed' : 'not installed') : 'unverified');
  const recoveryWalLabel = localAdminRecord(recovery.archive).enabled === true ? 'enabled'
    : localAdminRecord(recovery.archive).enabled === false ? 'disabled'
      : 'not confirmed';

  return (
    <>
      {error && <HposNotice tone="error">{error}</HposNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}

      <section className="bar-admin-overview" aria-label="Local Bar service and recovery overview">
        <div className="bar-admin-overview-heading"><div><p>LOCAL DATABASE</p><h2>Service & recovery overview</h2><span>Service access, trading setup and cloud reporting have separate readiness states.</span></div><HposButton icon={RefreshCw} onClick={() => void refresh()} disabled={loading || busy}>Refresh status</HposButton></div>
        <div className="bar-admin-overview-grid">
          <div><span>Core local service</span><strong>{readStates.readiness !== 'verified' ? 'Unavailable / unverified' : 'Authenticated · status received'}<small>{readStates.readiness !== 'verified' ? 'Authentication and service response could not be confirmed.' : localReadiness?.ready ? 'Service responded; no trading-readiness blockers were reported.' : setupOnlyBlockers ? 'Service is responding; first-run staff or catalogue setup remains.' : `Service responded; ${readinessBlockers.length} authority or trading check${readinessBlockers.length === 1 ? '' : 's'} need review.`}</small></strong></div>
          <div><span>Administrative status</span><strong>{!canManageUpdates ? 'Permission required' : readStates.service !== 'verified' ? 'Unavailable' : serviceDatabase.reachable === true ? 'Database reachable' : serviceDatabase.reachable === false ? 'Database unavailable' : 'Database status unknown'}<small>{readStates.service === 'verified' ? `Authenticated maintenance status · local service ${localAdminText(localAdminRecord(serviceStatus.service).version) || 'version unknown'}.` : 'Administrative status read is separate from trading readiness.'}</small></strong></div>
          <div><span>Trading readiness</span><strong>{readStates.readiness !== 'verified' ? 'Unknown' : localReadiness?.ready ? 'Ready' : setupOnlyBlockers ? 'Setup needed' : 'Blocked'}<small>{readStates.readiness !== 'verified' ? 'Core and trading readiness could not be confirmed.' : firstProductRequired ? 'Add the first active product to enable trading.' : setupOnlyBlockers ? 'Complete staff and catalogue setup before trading.' : localReadiness?.ready ? 'Local service checks pass; continue venue and hardware setup.' : 'Review the local authority blocker before trading.'}</small>{readStates.readiness === 'verified' && readinessBlockers.map((blocker) => <small key={blocker.code}>{blocker.label}</small>)}{readStates.readiness === 'verified' && readinessBlockers.some((blocker) => blocker.code === 'empty_catalogue') && <button type="button" className="bar-admin-inline-link" onClick={() => navigate('/hpos/menu')}>Add first product</button>}{readStates.readiness === 'verified' && readinessBlockers.some((blocker) => blocker.code === 'no_active_staff') && <button type="button" className="bar-admin-inline-link" onClick={() => navigate('/staff')}>Set up local staff</button>}</strong></div>
          <div><span>Encrypted backups</span><strong>{readStates.backup !== 'verified' ? readStates.backup === 'unauthorized' ? 'Permission required' : 'Status unavailable' : `${packages.length} package${packages.length === 1 ? '' : 's'} · schedule ${scheduleLabel}`}</strong></div>
          <div><span>Recovery points</span><strong>{readStates.recovery !== 'verified' ? readStates.recovery === 'unauthorized' ? 'Permission required' : 'Status unavailable' : `${Array.isArray(recovery.packages) ? recovery.packages.length : 0} point${Array.isArray(recovery.packages) && recovery.packages.length === 1 ? '' : 's'} · WAL ${recoveryWalLabel}`}</strong></div>
          <div><span>Cloud reporting</span><strong>{cloudModeLabel}</strong><small>{readStates.cloud === 'verified' && cloudModeLabel === 'Disabled' ? 'Local operations remain available; cloud reporting is off.' : readStates.cloud === 'verified' && cloudModeLabel === 'Not configured' ? 'No upload destination is configured.' : readStates.cloud !== 'verified' ? 'Cloud reporting could not be confirmed.' : 'Reporting uploads run separately from local transactions.'}</small></div>
        </div>
        {readStates.cloud === 'verified' && cloud.available === true && <div className="bar-cloud-status-grid">
          <p><span>Last ingested acknowledgement</span><strong>{ackLabel}</strong><small>Last successful upload: {lastSuccessfulUpload}</small></p>
          <p><span>Committed reporting work</span><strong>{Number.isSafeInteger(cloud.pending_events) && /** @type {number} */ (cloud.pending_events) >= 0 ? `${localAdminText(cloud.pending_events)} pending events` : 'Pending event count unknown'} · {Number.isSafeInteger(cloud.prepared_batches) && /** @type {number} */ (cloud.prepared_batches) >= 0 ? `${localAdminText(cloud.prepared_batches)} batches` : 'Batch count unknown'} · {Number.isSafeInteger(cloud.failed_batches) && /** @type {number} */ (cloud.failed_batches) >= 0 ? `${localAdminText(cloud.failed_batches)} failed batches` : 'Failed batch count unknown'}</strong></p>
          <p><span>Next scheduled attempt</span><strong>{nextDueLabel}</strong></p>
          <p><span>Last upload issue</span><strong>{errorLabel}</strong></p>
        </div>}
        {readStates.cloud === 'verified' && cloud.available !== true && <p className="bar-admin-overview-note">The local cloud reporting worker did not provide an authoritative status. Pending work, acknowledgements and schedule remain unknown.</p>}
        {readStates.cloud === 'verified' && cloudCanRun && <div className="bar-admin-cloud-action"><HposButton onClick={() => void runCloudSync()} disabled={busy || loading}>Sync now</HposButton><small>Available only for the configured local-test receiver. Cloud reporting does not gate cashier trading.</small></div>}
        {readStates.cloud === 'verified' && cloudConfigured && cloudTransport !== 'local_test' && <p className="bar-admin-overview-note">Hosted reporting is not enabled from this screen. Its deployment and activation remain a separate decision.</p>}
      </section>

      <section className="hpos-device-panel" aria-label="Local Bar backup and recovery">
        <div className="hpos-section-heading">
          <span><Database size={18} /></span>
          <div><h2>Local database backup</h2><p>Backups are encrypted by the local service. A restore drill verifies a copy in a separate temporary database and leaves the live Bar database in place.</p></div>
          <HposStatusBadge tone={readStates.backup === 'verified' && backup.configured === true ? 'success' : 'warning'}>{readStates.backup !== 'verified' ? readStates.backup === 'unauthorized' ? 'Permission required' : 'Status unavailable' : backup.configured === true ? 'Configured' : 'Check setup'}</HposStatusBadge>
        </div>
        <p className="hpos-help-text">
          {!canManageBackup ? 'Your local session does not include backup management permission.' : readStates.backup === 'loading' ? 'Reading local backup status…' : readStates.backup !== 'verified' ? 'Backup count and schedule are unverified. Refresh status after local service access is restored.' : String(packages.length) + ' backup package' + (packages.length === 1 ? '' : 's') + ' available. Scheduled backups: ' + scheduleLabel + '.'}
          {canManageBackup && backup.key_configured === false ? ' Encryption key is not configured; do not rely on a new backup until setup is corrected.' : ''}
        </p>
        <div className="hpos-form-grid">
          <label>Backup label<input value={backupLabel} onChange={(event) => setBackupLabel(event.target.value)} maxLength={120} /></label>
          <div className="hpos-device-actions"><HposButton tone="primary" icon={Database} onClick={() => void runAction('Backup', () => window.api.barLocal.adminRunBackup({ label: backupLabel.trim() }))} disabled={busy || loading || !canManageBackup || backup.configured !== true || !backupLabel.trim()}>Create encrypted backup</HposButton></div>
        </div>
        <details className="bar-admin-details">
          <summary>Backup history, verification and isolated restore drill</summary>
          <div className="hpos-form-grid">
          <label className="is-wide">Backup to verify or restore-drill
            <select value={selectedBackup} onChange={(event) => setSelectedBackup(event.target.value)}>
              <option value="">Select a backup</option>
              {packages.map((entry, index) => (
                <option key={localAdminText(entry.file_name) || String(index)} value={localAdminText(entry.file_name)}>
                  {localAdminText(entry.file_name) || 'Unnamed backup'} · {localAdminText(entry.created_at) || 'date unavailable'} · {localAdminText(entry.bytes) || '?'} bytes
                </option>
              ))}
            </select>
          </label>
          </div>
        <div className="hpos-device-actions">
          <HposButton onClick={() => void runAction('Backup verification', () => window.api.barLocal.adminVerifyBackup({ file_name: selectedBackup }))} disabled={busy || loading || !canManageBackup || !selectedBackupExists}>Verify selected backup</HposButton>
        </div>
        <div className="hpos-form-grid">
          <label>Manager name for the audit record<input value={authorizedBy} onChange={(event) => setAuthorizedBy(event.target.value)} maxLength={120} autoComplete="name" /></label>
          <label>Reason for the restore drill<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
          <label>Type RESTORE_DRILL to verify an isolated copy<input value={restoreConfirm} onChange={(event) => setRestoreConfirm(event.target.value)} autoComplete="off" /></label>
        </div>
        <p className="hpos-help-text">This action never restores over the live database. It creates a temporary isolated database, checks the restored records and authority identity, then removes the temporary copy.</p>
        <div className="hpos-device-actions">
          <HposButton tone="primary" onClick={() => void runAction('Isolated restore drill', () => window.api.barLocal.adminRestoreDrill({ file_name: selectedBackup, authorized_by: authorizedBy.trim(), reason: reason.trim(), confirm: 'RESTORE_DRILL' }))} disabled={busy || loading || !canManageBackup || !restoreReady}>Run isolated restore drill</HposButton>
        </div>
        </details>
      </section>

      <section className="hpos-device-panel" aria-label="Local Bar support snapshot">
        <div className="hpos-section-heading">
          <span><ClipboardCheck size={18} /></span>
          <div>
            <h3>Support snapshot</h3>
            <p className="hpos-help-text">One canonical, hash-bound evidence pack for Command Central support (authority, licence, sync and recovery state). It is stored on this Bar; hosted submission activates when the Command Central receiver is deployed. Creating one never sends anything by itself.</p>
          </div>
        </div>
        {supportSnapshot ? <p>Latest loaded snapshot: revision {String(supportSnapshot.revision)} · payload hash {String(supportSnapshot.payload_hash || '').slice(0, 12)}…</p> : <p className="hpos-help-text">No snapshot loaded yet. Create one when support asks for diagnostics.</p>}
        <div className="hpos-device-actions">
          <HposButton onClick={() => void loadSupportSnapshot(false)} disabled={busy || loading || !canManageUpdates}>Load latest snapshot</HposButton>
          <HposButton tone="primary" onClick={() => void loadSupportSnapshot(true)} disabled={busy || loading || !canManageUpdates}>Create support snapshot</HposButton>
        </div>
      </section>

      <BarRecoveryPanel
        blocked={!canManageBackup || loading || busy}
        statusSnapshot={recovery}
        statusState={readStates.recovery === 'verified' ? 'verified' : readStates.recovery === 'loading' ? 'loading' : 'unavailable'}
        backupSnapshot={backup}
        backupState={readStates.backup === 'verified' ? 'verified' : readStates.backup === 'loading' ? 'loading' : 'unavailable'}
        onRefresh={refresh}
        onJobComplete={refresh}
      />

      <details className="hpos-device-panel bar-admin-details" aria-label="Signed local Bar service updates">
        <summary>Signed local Bar service updates · {readStates.update === 'verified' ? localAdminText(update.status || 'Status checked') : 'status unavailable'}</summary>
        <div className="bar-admin-details-content">
        <div className="hpos-section-heading">
          <span><Server size={18} /></span>
          <div><h2>Signed Bar service update</h2><p>Updates are verified against the local signing trust and schema/contract compatibility before staging or apply.</p></div>
          <HposStatusBadge tone={update.status === 'staged' ? 'warning' : 'neutral'}>{localAdminText(update.status || 'Status unavailable')}</HposStatusBadge>
        </div>
        <p className="hpos-help-text">
          Local service {localAdminText(update.service_version) || 'version unknown'} · database schema {localAdminText(update.schema_version) || 'unknown'} · contract {localAdminText(update.contract_version) || 'unknown'}.
          {' '}Automatic update discovery: {update.availability_checked === true ? 'checked' : 'not configured'}. This controls the local Bar service. The desktop application update is verified separately below.
        </p>
        <HposNotice>Updates that change database migrations require an authorized Windows administrator on the Main Server. Reconcile saved work on every till and close shifts and tabs first. Use the approved server installer’s guarded upgrade procedure with the existing paths. It verifies an encrypted backup and isolated restore before changing the service. Keep the service stopped and retain the checkpoint if the upgrade fails.</HposNotice>
        {/*
          adminUpdateStatus() reaches remote GET /v1/admin/update through IPC.
          The HTTP/IPC payload is unvalidated; this assertion is only the
          expected string | null | undefined view for this JSX truthiness check.
          localAdminText remains the display boundary for the rendered value.
        */}
        {/** @type {string | null | undefined} */ (update.inbox_error) && <HposNotice tone="error">{localAdminText(update.inbox_error)}</HposNotice>}
        {!canManageUpdates && <p className="hpos-help-text">Your local session does not include local service update permission.</p>}
        <div className="hpos-device-actions">
          <HposButton onClick={() => void runAction('Import signed update package', async () => {
            const result = await window.api.barLocal.adminImportUpdatePackage();
            return result;
          })} disabled={busy || loading || !canManageUpdates}>Choose update package folder</HposButton>
        </div>
        <div className="hpos-form-grid">
          <label className="is-wide">Package from the local update inbox
            <select value={selectedPackage} onChange={(event) => setSelectedPackage(event.target.value)}>
              <option value="">Select a package</option>
              {inbox.map((entry, index) => (
                <option key={packageName(entry) || String(index)} value={packageName(entry)}>
                  {packageName(entry) || 'Unnamed package'}{entry.version ? ' · version ' + localAdminText(entry.version) : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="hpos-device-actions">
          <HposButton onClick={() => void runAction('Update package staging', () => window.api.barLocal.adminStageUpdate({ package: selectedPackage, confirm: 'STAGE_UPDATE' }))} disabled={busy || loading || !canManageUpdates || !selectedPackageExists}>Stage verified package</HposButton>
        </div>
        <p className="hpos-help-text">Applying a staged update changes local service files and may restart the service. It first creates an encrypted checkpoint and must pass an isolated restore drill; unresolved work or failed checks stop the update.</p>
        <div className="hpos-form-grid">
          <label>Manager name for the apply audit<input value={authorizedBy} onChange={(event) => setAuthorizedBy(event.target.value)} maxLength={120} autoComplete="name" /></label>
          <label>Reason for applying the update<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
          <label>Type APPLY_UPDATE to apply the staged update<input value={applyConfirm} onChange={(event) => setApplyConfirm(event.target.value)} autoComplete="off" /></label>
        </div>
        <div className="hpos-device-actions">
          <HposButton tone="primary" onClick={() => void runAction('Signed local service update', () => window.api.barLocal.adminApplyUpdate({ confirm: 'APPLY_UPDATE', authorized_by: authorizedBy.trim(), reason: reason.trim() }))} disabled={busy || loading || !canManageUpdates || !applyReady}>Apply staged update</HposButton>
        </div>
        {update.restart_required === true && <HposNotice tone="warning">{localAdminText(update.message) || 'The Bar service still needs to restart before trading.'}</HposNotice>}
        </div>
      </details>

      <details className="hpos-device-panel bar-admin-details" aria-label="Desktop application update">
        <summary>Desktop application update · {readStates.desktop === 'verified' ? localAdminText(desktopUpdate.availability || 'Status checked') : 'status unavailable'}</summary>
        <div className="bar-admin-details-content">
        <div className="hpos-section-heading">
          <span><Monitor size={18} /></span>
          <div><h2>Desktop application update</h2><p>Signed installers from an approved online release or local package are checked for product and version compatibility. Installation is blocked while local work is unresolved.</p></div>
          <HposStatusBadge tone={desktopUpdate.availability === 'ready' || desktopUpdate.availability === 'failed' || desktopUpdate.availability === 'not_configured' ? 'warning' : 'neutral'}>
            {localAdminText(desktopUpdate.availability || 'Status unavailable')}
          </HposStatusBadge>
        </div>
        <p className="hpos-help-text">
          Installed application {localAdminText(desktopUpdate.currentVersion) || 'version unknown'}
          {desktopUpdate.version ? ' · staged update ' + localAdminText(desktopUpdate.version) : ''}.
          {' '}{localAdminText(desktopUpdate.message) || 'Choose a signed desktop update package to check compatibility.'}
        </p>
        {/** @type {string | null | undefined} */ (desktopUpdate.notes) && <p className="hpos-help-text">Release notes: {localAdminText(desktopUpdate.notes)}</p>}
        {!canManageUpdates && <p className="hpos-help-text">Your local session does not include desktop update permission.</p>}
        <div className="hpos-device-actions">
          <HposButton onClick={() => void runAction('Online desktop update check', async () => {
            const result = await window.api.updates.check();
            if (!result.success) return { ok: false, message: localAdminText(result.error) || 'Online update check is unavailable.' };
            const version = 'latestVersion' in result && result.updateAvailable ? localAdminText(result.latestVersion) : '';
            setOnlineDesktopOffer(version);
            return { ok: true, version: version || 'No newer signed release found' };
          })} disabled={busy || loading || !canManageUpdates}>
            Check approved online release
          </HposButton>
          {onlineDesktopOffer && <HposButton onClick={() => void runAction('Online desktop update download', async () => {
            const result = await window.api.updates.download();
            if (!result.success) return { ok: false, message: localAdminText(result.error) || 'The signed update could not be downloaded.' };
            setOnlineDesktopOffer('');
            return { ok: true, status: 'Signed update staged' };
          })} disabled={busy || loading || !canManageUpdates}>Download signed update {onlineDesktopOffer}</HposButton>}
          <HposButton onClick={() => void runAction('Desktop update package', () => window.api.barLocal.desktopUpdateSelectPackage())} disabled={busy || loading || !canManageUpdates}>
            Choose signed desktop update package
          </HposButton>
        </div>
        <p className="hpos-help-text">An authorized local manager can check the approved application release channel. Releases are verified against the installed signing key before staging. Offline packages remain available.</p>
        <p className="hpos-help-text">
          Installing requires no unresolved local operations and creates an encrypted pre-upgrade backup first. The application closes while the signed installer runs; keep the installer package for recovery.
        </p>
        <div className="hpos-form-grid">
          <label>Manager name for the desktop update audit<input value={authorizedBy} onChange={(event) => setAuthorizedBy(event.target.value)} maxLength={120} autoComplete="name" /></label>
          <label>Reason for the desktop update<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
          <label>Type INSTALL_APP_UPDATE to install<input value={desktopConfirm} onChange={(event) => setDesktopConfirm(event.target.value)} autoComplete="off" /></label>
        </div>
        <div className="hpos-device-actions">
          <HposButton tone="primary" onClick={() => void runAction('Desktop application update', () => window.api.barLocal.desktopUpdateInstall({ confirm: 'INSTALL_APP_UPDATE', authorized_by: authorizedBy.trim(), reason: reason.trim() }))} disabled={busy || loading || !canManageUpdates || !desktopReady}>
            Back up and install desktop update
          </HposButton>
        </div>
        </div>
      </details>

      <details className="hpos-device-panel bar-admin-details" aria-label="Isolated Bar practice workspace">
        <summary>Isolated Bar practice workspace</summary>
        <div className="bar-admin-details-content">
        <div className="hpos-section-heading">
          <span><Monitor size={18} /></span>
          <div><h2>Practice the Bar workflow</h2><p>Opens the existing Hospitality POS in a separate practice profile and database.</p></div>
        </div>
        <p className="hpos-help-text">Practice uses its own local PostgreSQL cluster, credentials and sample catalogue. It cannot open the live Bar authority. The launch is blocked while saved live operations are unresolved.</p>
        {!canManageUpdates && <p className="hpos-help-text">Your local session does not include the settings permission required to open practice mode.</p>}
        <div className="hpos-device-actions">
          <HposButton onClick={() => void runAction('Isolated Bar practice workspace', () => window.api.barLocal.trainingLaunch())} disabled={busy || loading || !canManageUpdates}>
            Open isolated practice
          </HposButton>
        </div>
        </div>
      </details>
    </>
  );
}

export default function HposSystemHealth() {
  const [searchParams] = useSearchParams();
  const access = useAccess();
  const { settings } = useSettings();
  const { user } = useAuth();
  const barOnly = isBarOnlyMode(settings);
  const localBar = (/** @type {({authority_mode?:unknown}|null|undefined)} */ (settings))?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const healthSettings = /** @type {HposHealthSettingsReadView | null | undefined} */ (settings);
  const localBarAuthority = localBar;
  const dataManagementMode = localBarAuthority && searchParams.get('source') === 'data-management';
  // On a local Bar the device preferences live in the Bar's own database, not
  // in the desktop settings cache. The local adapter binds every read/write to
  // the signed-in business, outlet and POS computer.
  const localDeviceApi = useMemo(() => {
    if (!localBar) return null;
    try {
      return createLocalHposDevicePreferencesApi(window.api.barLocal, {
        outletId: String((/** @type {{outlet_id?: unknown}} */ (settings))?.outlet_id || ''),
      });
    } catch {
      return null;
    }
  }, [localBar, settings]);
  // Version of the local device-preference row last read; a save must carry it.
  const localDeviceVersionRef = useRef(0);
  const deviceScopeKey = JSON.stringify([localBar, settings?.business_id || settings?.lodge_id || settings?.id || '', settings?.outlet_id || '', settings?.device_id || '', user?.id || '']);
  const deviceScopeRef = useRef(deviceScopeKey);
  deviceScopeRef.current = deviceScopeKey;
  const [devicePendingState, setDevicePendingState] = useState('checking');
  const devicePendingSequence = useRef(0);
  const refreshDevicePending = useCallback(async () => {
    const sequence = ++devicePendingSequence.current;
    if (!localBar || !localDeviceApi) {
      setDevicePendingState(localBar ? 'unavailable' : 'clear');
      return;
    }
    setDevicePendingState('checking');
    const result = await readDevicePendingState(localDeviceApi, () => sequence === devicePendingSequence.current);
    if (result.state !== 'stale') setDevicePendingState(result.state);
  }, [localBar, localDeviceApi]);
  useEffect(() => {
    void refreshDevicePending();
    return () => { devicePendingSequence.current += 1; };
  }, [refreshDevicePending]);
  const pendingDevicePreferenceSave = devicePendingState === 'pending';
  const readHardwareFresh = useCallback(async () => {
    if (localDeviceApi) {
      const record = await localDeviceApi.load();
      if (deviceScopeRef.current !== deviceScopeKey) throw new Error('The Bar device scope changed.');
      localDeviceVersionRef.current = record.version;
      return record.settings;
    }
    // A local Bar must never fall back to the desktop cache: that would show
    // settings the Till does not use.
    if (localBar) throw new Error('The signed-in Bar outlet could not be verified for device settings. Sign in again and refresh.');
    return await Promise.resolve(window.api?.pos?.getHardwareSettings?.()) || {};
  }, [localBar, localDeviceApi, deviceScopeKey]);
  const navigate = useNavigate();
  const canSync = canAccessCapability(access, 'sync.manage');
  const canManagePos = canAccessCapability(access, 'settings.manage_general');
  const canManageDevices = localBar ? canAccessCapability(access, 'settings.manage') : canManagePos;
  const [localScannerChecked, setLocalScannerChecked] = useState(false);
  const [localReceiptPreview, setLocalReceiptPreview] = useState(/** @type {string[]} */ ([]));
  const deviceTestSequence = useRef(0);
  useEffect(() => {
    deviceTestSequence.current += 1;
    setRunning(false);
    setLocalScannerChecked(false);
    setLocalReceiptPreview([]);
    setScannerVerifying(false);
    setPendingScannerVerification(null);
    return () => { deviceTestSequence.current += 1; };
  }, [localDeviceApi]);
  const runLocalDeviceTest = async (kind, value) => {
    if (!localBar || !canManageDevices || running) return;
    const sequence = ++deviceTestSequence.current;
    setRunning(true); setError(''); setNotice('');
    try {
      const request = kind === 'receipt-preview'
        ? { kind, paperWidth: value === '58mm' || value === 'A4' ? value : '80mm' }
        : { kind, displayId: String(value || '') };
      const result = await window.api?.barLocal?.deviceTest?.(request);
      if (sequence !== deviceTestSequence.current) return;
      if (result?.success !== true || result.kind !== kind) throw new Error('The local device check could not be confirmed.');
      if (kind === 'receipt-preview') {
        if (!Array.isArray(result.lines) || !result.lines.every((line) => typeof line === 'string')) throw new Error('Receipt preview is unavailable.');
        setLocalReceiptPreview(result.lines);
        setNotice('Receipt layout previewed. A physical print has not been tested.');
      } else {
        if (String(result.displayId) !== String(value)) throw new Error('The selected display could not be identified.');
        setNotice('Display identification requested on the selected screen.');
      }
    } catch (cause) {
      if (sequence === deviceTestSequence.current) setError(cause?.message || 'The local device check could not be completed.');
    } finally {
      if (sequence === deviceTestSequence.current) setRunning(false);
    }
  };
  const canAudit = localBar ? canAccessCapability(access, 'settings.manage') : canAccessCapability(access, 'audit.view');
  const canClearIssues = canAccessCapability(access, 'system.health');
  const canManageBackup = canAccessCapability(access, 'backup.manage');
  const canManageUpdates = canAccessCapability(access, 'settings.manage');
  const canViewLocalReports = canAccessCapability(access, 'pos.reports');
  const requestedTab = searchParams.get('tab');
  const initialTab = requestedTab !== null && (['sync', 'issues', 'devices', 'checks'].includes(requestedTab) || (requestedTab === 'audit' && canAudit) || (requestedTab === 'recovery' && localBar))
    ? requestedTab
    : 'sync';
  const [activeTab, setActiveTab] = useState(initialTab);
  useEffect(() => {
    if (requestedTab === 'recovery' && localBar) setActiveTab('recovery');
    else if (!localBar) setActiveTab((current) => current === 'recovery' ? 'sync' : current);
    // Only a URL or workspace change may move the tab. Depending on activeTab
    // here would immediately undo the operator's tab click.
  }, [localBar, requestedTab]);
  // These IPC/cache results are not validated as records. Keep their actual
  // transport values visible to the compiler instead of inferring from null.
  // The component intentionally replaces a failed read with {} before storing it.
  const [status, setStatus] = useState(/** @type {HposSyncStatusState} */ (null));
  // Failed IPC reads become {}; full queue entries remain unknown.
  const [details, setDetails] = useState(/** @type {HposSyncDetailsState} */ (null));
  // Which queue reads were actually verified by the last load. A failed or
  // partial read must never render as a verified-empty queue, and the previous
  // verified status/details are preserved instead of being overwritten with {}.
  const [queueRead, setQueueRead] = useState(/** @type {{loaded:boolean,status:boolean,details:boolean}} */ ({ loaded: false, status: false, details: false }));
  // The IPC producer constructs the settings projection, while this component
  // also keeps an empty local fallback and applies partial UI edits.
  const [hardware, setHardware] = useState(/** @type {HposHardwareState} */ ({}));
  useEffect(() => {
    if (!localBar) return;
    localDeviceVersionRef.current = 0;
    setHardware({});
    setDisplays([]);
  }, [localBar, deviceScopeKey]);
  // Existing Array.isArray checks establish only the outer container.
  const [displays, setDisplays] = useState(/** @type {HposDisplayExpectedView[]} */ ([]));
  const [audit, setAudit] = useState(/** @type {unknown[]} */ ([]));
  const [auditReadOk, setAuditReadOk] = useState(true);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [scannerVerifying, setScannerVerifying] = useState(false);
  const [scannerCaptureCount, setScannerCaptureCount] = useState(0);
  const [pendingScannerVerification, setPendingScannerVerification] = useState(/** @type {import('../../../../shared/barcodeScanner.js').BarcodeScanSuccess | null} */ (null));
  const [criticalErrors, setCriticalErrors] = useState(/** @type {unknown[]} */ ([]));
  // RS09: noncritical saved issues may be deferred to owner review for this
  // session. Danger/financial issues are never deferrable.
  const [deferredIssueKeys, setDeferredIssueKeys] = useState(() => new Set());
  const [unsyncedVoids, setUnsyncedVoids] = useState(/** @type {unknown[]} */ ([]));
  const [rendererErrors, setRendererErrors] = useState(/** @type {unknown[]} */ ([]));
  const [printers, setPrinters] = useState(/** @type {unknown[]} */ ([]));
  const [deviceDiscovery, setDeviceDiscovery] = useState('idle');
  const discoveryGeneration = useRef(0);
  const findLocalDevices = useCallback(async () => {
    if (!localBar || !canManageDevices) return;
    const generation = ++discoveryGeneration.current;
    setDeviceDiscovery('checking');
    const [printerResult, displayResult] = await Promise.allSettled([
      Promise.resolve().then(() => window.api?.barLocal?.listPrinters?.()),
      Promise.resolve().then(() => window.api?.barLocal?.listDisplays?.()),
    ]);
    if (generation !== discoveryGeneration.current || deviceScopeRef.current !== deviceScopeKey) return;
    const printersOk = printerResult.status === 'fulfilled' && Array.isArray(printerResult.value);
    const displaysOk = displayResult.status === 'fulfilled' && Array.isArray(displayResult.value);
    if (printersOk) setPrinters(printerResult.value);
    if (displaysOk) setDisplays(/** @type {HposDisplayExpectedView[]} */ (displayResult.value));
    setDeviceDiscovery(printersOk && displaysOk ? 'checked' : 'partial');
  }, [localBar, canManageDevices, deviceScopeKey]);
  useEffect(() => {
    if (!localBar || !canManageDevices || activeTab !== 'devices') return;
    let timer = 0;
    const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void findLocalDevices(), 500); };
    window.addEventListener('focus', schedule);
    navigator.mediaDevices?.addEventListener?.('devicechange', schedule);
    return () => {
      ++discoveryGeneration.current; window.clearTimeout(timer);
      window.removeEventListener('focus', schedule);
      navigator.mediaDevices?.removeEventListener?.('devicechange', schedule);
    };
  }, [localBar, canManageDevices, activeTab, findLocalDevices]);
  const [showAdvancedScanner, setShowAdvancedScanner] = useState(false);
  const [displayFullScreen, setDisplayFullScreen] = useState(true);
  const [testingAll, setTestingAll] = useState(false);
  const [scanResults, setScanResults] = useState(/** @type {Array<{host: string, port: number}> | null} */ (null));
  const [scanning, setScanning] = useState(false);
  const [drawerReason, setDrawerReason] = useState('');
  const [scanProductName, setScanProductName] = useState('');
  const [morningCheck, setMorningCheck] = useState(/** @type {Array<{label: string, ok: boolean, detail: string}> | null} */ (null));
  const [checkingMorning, setCheckingMorning] = useState(false);
  const [localCardTotalCents, setLocalCardTotalCents] = useState(/** @type {number|null} */ (null));
  const [localCardTotalDate, setLocalCardTotalDate] = useState('');
  const [localCardTotalScopeKey, setLocalCardTotalScopeKey] = useState('');
  const [localCardReportFresh, setLocalCardReportFresh] = useState(false);
  const [localCardTotalError, setLocalCardTotalError] = useState('');
  const [localCardTotalErrorScopeKey, setLocalCardTotalErrorScopeKey] = useState('');
  const [localCardRefreshNonce, setLocalCardRefreshNonce] = useState(0);
  const [helpBusy, setHelpBusy] = useState(false);
  const [mesh, setMesh] = useState(/** @type {HposMeshSnapshotExpected | null} */ (null));
  const [meshBusy, setMeshBusy] = useState(false);
  const [peerAddress, setPeerAddress] = useState('');
  const [peerPort, setPeerPort] = useState('');
  const canCashup = canAccessCapability(access, 'pos.cashup');
  const dailyCheckBusiness = String(healthSettings?.business_id || healthSettings?.businessId || healthSettings?.id || healthSettings?.lodge_id || 'unverified-business');
  const dailyCheckOutlet = String(healthSettings?.outlet_id || healthSettings?.outletId || 'unverified-outlet');
  const dailyCheckDevice = String(healthSettings?.device_id || 'unverified-device');
  const localCardScopeKey = JSON.stringify([
    String(healthSettings?.business_id || healthSettings?.businessId || healthSettings?.id || healthSettings?.lodge_id || ''),
    String(healthSettings?.outlet_id || healthSettings?.outletId || ''),
    String(user?.id || ''),
    String(healthSettings?.device_id || '')
  ]);
  const localCardReportDateReady = !localBarAuthority
    || (localCardReportFresh && localCardTotalScopeKey === localCardScopeKey && /^\d{4}-\d{2}-\d{2}$/.test(localCardTotalDate));
  let dailyCheckDate = new Date().toLocaleDateString('en-CA');
  if (localBarAuthority) {
    // The local service owns the Bar business date. Until its scoped report
    // succeeds, keep reminders unavailable instead of assigning them to the PC date.
    dailyCheckDate = localCardReportDateReady ? localCardTotalDate : 'unverified-date';
  } else {
    try {
      dailyCheckDate = new Intl.DateTimeFormat('en-CA', { timeZone: String(settings?.timezone || 'Africa/Gaborone'), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch { /* retain the existing cloud-mode local calendar fallback */ }
  }
  const dailyChecksKey = `hpos-daily-checks:v3:${dailyCheckBusiness}:${dailyCheckOutlet}:${dailyCheckDevice}:${dailyCheckDate}`;
  // The current screen writes these fields; the object check does not validate
  // values loaded from localStorage or change malformed-data behavior.
  /** @typedef {{open?: Record<string, boolean> | null, close?: Record<string, boolean> | null, cardMachineTotal?: string | null, tillCardTotal?: string | null}} HposDailyChecksExpectedData */
  const [dailyChecks, setDailyChecks] = useState(/** @type {() => HposDailyChecksExpectedData} */ (() => {
    try {
      const raw = window.localStorage?.getItem(dailyChecksKey);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : { open: {}, close: {}, cardMachineTotal: '', tillCardTotal: '' };
    } catch {
      return { open: {}, close: {}, cardMachineTotal: '', tillCardTotal: '' };
    }
  }));
  const [dailyChecksLoadedKey, setDailyChecksLoadedKey] = useState(dailyChecksKey);
  const localDailyChecksReady = !localBarAuthority
    || (localCardReportDateReady && dailyChecksLoadedKey === dailyChecksKey);
  useEffect(() => {
    try {
      const raw = window.localStorage?.getItem(dailyChecksKey);
      const parsed = raw ? JSON.parse(raw) : null;
      setDailyChecks(parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : { open: {}, close: {}, cardMachineTotal: '', tillCardTotal: '' });
    } catch {
      setDailyChecks({ open: {}, close: {}, cardMachineTotal: '', tillCardTotal: '' });
    }
    setDailyChecksLoadedKey(dailyChecksKey);
  }, [dailyChecksKey]);

  const scannerVerification = useCallback(/** @param {import('../../../../shared/barcodeScanner.js').BarcodeScanFailure | import('../../../../shared/barcodeScanner.js').BarcodeScanSuccess} result */ async (result) => {
    setScannerVerifying(false);
    setScannerCaptureCount(0);
    if (!result?.success) {
      setPendingScannerVerification(null);
      setError(`Barcode scan failed: ${result?.code || 'invalid_scan'}.`);
      return;
    }
    setPendingScannerVerification(result);
    setNotice(localBarAuthority ? 'Scan captured. Confirm the input length to finish this check.' : `Barcode captured: ${result.barcode}. Confirm that it matches the product label.`);
  }, [localBarAuthority]);

  const confirmScannerVerification = useCallback(async () => {
    if (localBarAuthority) {
      if (!canManageDevices || !pendingScannerVerification?.success) return;
      setLocalScannerChecked(true);
      setPendingScannerVerification(null);
      setNotice('Scanner keyboard input confirmed for this session. No barcode was saved.');
      setError('');
      return
    }
    const result = pendingScannerVerification;
    if (!result?.success) return;
    try {
      if (localBar) {
        // Persist verification on THIS Bar's per-device preferences (the same
        // settings.manage-gated local adapter as every other device save).
        if (!localDeviceApi) throw new Error('Local device settings are unavailable. Sign in again and refresh; the scanner verification was not saved.');
        const savedLocal = await localDeviceApi.save({ settings: { scanner_last_verified_at: new Date().toISOString() }, expectedVersion: localDeviceVersionRef.current });
        localDeviceVersionRef.current = savedLocal.version;
        setHardware((current) => ({ ...current, ...savedLocal.settings }));
        playScanBeep(true);
        setNotice(`Scanner input verified (${result.characterCount} characters, ${result.terminator || 'idle'} terminator) and saved on this Bar.${scanProductName ? ` This barcode belongs to: ${scanProductName}.` : ''}`);
        setPendingScannerVerification(null);
        return;
      }
      const saved = /** @type {HposBarcodeVerificationExpectedReadView|null|undefined} */ (await window.api?.pos?.verifyBarcodeScanner?.({
        barcode: result.barcode,
        terminator: result.terminator,
        characterCount: result.characterCount,
        averageInterKeyMs: result.averageInterKeyMs,
      }));
      if (saved?.success === false) throw new (/** @type {HposErrorConstructorWithRuntimeMessage} */ (Error))(saved.error || 'Scanner verification failed.');
      if (saved?.settings) setHardware(saved.settings);
      playScanBeep(true);
      setNotice(`Scanner input verified (${result.characterCount} characters, ${result.terminator || 'idle'} terminator).${scanProductName ? ` This barcode belongs to: ${scanProductName}.` : ''}`);
      setPendingScannerVerification(null);
    } catch (verificationError) {
      playScanBeep(false);
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (verificationError))?.message || 'Scanner verification failed.'));
    }
  }, [pendingScannerVerification, scanProductName, localBar, localDeviceApi, canManageDevices]);

  // When a barcode is captured, look it up in the menu so the operator sees
  // the product name, not just numbers. Best-effort: verification works
  // without it.
  useEffect(() => {
    const barcode = pendingScannerVerification?.barcode;
    if (!barcode) {
      setScanProductName('');
      return;
    }
    if (localBarAuthority) {
      setScanProductName('');
      return;
    }
    let active = true;
    const menuLookup = localBar
      ? window.api.barLocal.readHposMenu('menu').then((snapshot) => (snapshot?.complete === true && Array.isArray(snapshot.rows) ? snapshot.rows : []))
      : window.api?.pos?.getMenuItems?.();
    Promise.resolve(menuLookup).then((rows) => {
      if (!active) return;
      const list = Array.isArray(rows) ? rows : [];
      const match = list.find((item) => String(item?.barcode ?? '').trim() === String(barcode).trim());
      setScanProductName(match ? String(match.name || match.item_name || 'Unnamed product') : '');
    }).catch(() => {});
    return () => { active = false; };
  }, [pendingScannerVerification, localBar]);

  useEffect(() => {
    if (!scannerVerifying) return undefined;
    /** @type {number | null} */
    let idleTimer = null;
    const decoder = createBarcodeScannerDecoder({
      minLength: Number(hardware.barcode_scanner_min_length) || 4,
      maxLength: Number(hardware.barcode_scanner_max_length) || 128,
      interKeyMs: Number(hardware.barcode_scanner_inter_key_ms) || 120,
      idleCompleteMs: Number(hardware.barcode_scanner_idle_complete_ms) || 180,
      prefix: hardware.barcode_scanner_prefix || '',
      suffix: hardware.barcode_scanner_suffix || '',
      acceptEnter: hardware.barcode_scanner_accept_enter !== false,
      acceptTab: hardware.barcode_scanner_accept_tab !== false,
    });
    const finishIdle = () => {
      const outcome = /** @type {BarcodeDecoderFlushOutcomeExpected} */ (decoder.flush('idle'));
      if (outcome.type === 'completed') scannerVerification(outcome.result);
    };
    /** @param {KeyboardEvent} event */
    const onKeyDown = (event) => {
      const key = String(event.key || '');
      if (!(key.length === 1 || key === 'Enter' || key === 'NumpadEnter' || key === 'Tab')) return;
      const outcome = /** @type {BarcodeDecoderKeyOutcomeExpected} */ (decoder.consumeKey(event));
      if (outcome.type === 'buffered' || outcome.type === 'completed') event.preventDefault();
      if (idleTimer) window.clearTimeout(idleTimer);
      if (outcome.type === 'buffered') {
        setScannerCaptureCount(outcome.length || 0);
        idleTimer = window.setTimeout(finishIdle, Number(hardware.barcode_scanner_idle_complete_ms) || 180);
      } else if (outcome.type === 'completed') {
        scannerVerification(outcome.result);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (idleTimer) window.clearTimeout(idleTimer);
      decoder.reset();
    };
  }, [hardware, scannerVerification, scannerVerifying]);

  // RS09: one in-flight health read per scope. Concurrent Refresh/action
  // reloads join the running read instead of piling up duplicate IPC reads.
  const loadInFlightRef = useRef(null);
  const load = useCallback(() => {
    if (loadInFlightRef.current?.scope === deviceScopeKey) return loadInFlightRef.current.promise;
    const run = (async () => {
    setLoading(true);
    setError('');
    try {
      // Local Bar: the queue is THIS Bar's unsettled local operations
      // (getOpenIntents), never the hosted desktop sync queue. The final
      // queue verification must compare against the same local source.
      const localQueuePromise = localBar ? (async () => {
        const open = await window.api?.barLocal?.getOpenIntents?.();
        if (!Array.isArray(open)) throw new Error('Local operations could not be checked.');
        return {
          status: { pending: open.length, failed: 0 },
          details: {
            pending: open.map((row) => ({
              id: row?.operation_id, operation_id: row?.operation_id,
              type: row?.command || 'operation', table: row?.command || 'operation',
              dependencyLabel: row?.state ? `Unsettled local operation · ${row.state}` : 'Unsettled local operation on this Bar.',
            })),
            failed: [],
          },
        };
      })() : null;
      const localAuditPromise = localBar && canAudit ? (async () => {
        const result = await window.api.barLocal.query('audit.search', { limit: 100 });
        if (result?.complete !== true || !Array.isArray(result.data)) throw new Error('Local audit trail could not be verified.');
        return result.data.map((row) => ({
          id: row?.id, created_at: row?.created_at, action: row?.action, entity_type: 'Bar',
          details: { ...(row?.after && typeof row.after === 'object' && !Array.isArray(row.after) ? row.after : {}), operation_id: row?.operation_id },
        }));
      })() : null;
      const results = await Promise.allSettled([
        localQueuePromise ? localQueuePromise.then((queue) => queue.status) : window.api?.sync?.getStatus?.(),
        localQueuePromise ? localQueuePromise.then((queue) => queue.details) : window.api?.sync?.getDetails?.(),
        readHardwareFresh(),
        localBar ? window.api?.barLocal?.listDisplays?.() : window.api?.pos?.listDisplays?.(),
        localAuditPromise || (canAudit ? window.api?.pos?.getAuditLog?.(100) : Promise.resolve([])),
        localBar ? Promise.resolve({ success: true, entries: [] }) : (canAudit ? window.api?.users?.getAccessAudit?.() : Promise.resolve({ success: true, entries: [] })),
        window.api?.reports?.criticalErrors?.(12).catch(() => []) || Promise.resolve([]),
        window.api?.app?.getRendererErrors?.(6).catch(() => []) || Promise.resolve([]),
        localBar ? Promise.resolve([]) : (window.api?.pos?.getVoidHistory?.('', '').catch(() => []) || Promise.resolve([])),
        localBar ? window.api?.barLocal?.listPrinters?.().catch(() => []) || Promise.resolve([]) : window.api?.receipts?.listPrinters?.().catch(() => []) || Promise.resolve([]),
      ]);
      if (deviceScopeRef.current !== deviceScopeKey) return;
      const statusValue = results[0].status === 'fulfilled' ? results[0].value : null;
      const detailsValue = results[1].status === 'fulfilled' ? results[1].value : null;
      // A read is only verified when it resolved, is an object, was not marked
      // unavailable by the main handler, and carries the expected queue shape.
      const statusReadOk = Boolean(statusValue && typeof statusValue === 'object' && !Array.isArray(statusValue)
        && statusValue._available !== false
        && Number.isFinite(Number(statusValue.pending)) && Number.isFinite(Number(statusValue.failed)));
      const detailsReadOk = Boolean(detailsValue && typeof detailsValue === 'object' && !Array.isArray(detailsValue)
        && detailsValue._available !== false
        && Array.isArray(detailsValue.pending) && Array.isArray(detailsValue.failed));
      // Preserve the previous verified queue on a failed or partial refresh;
      // overwriting with {} is what made a failed read look like a clear queue.
      if (statusReadOk) setStatus(statusValue);
      if (detailsReadOk) setDetails(detailsValue);
      setQueueRead({ loaded: true, status: statusReadOk, details: detailsReadOk });
      setHardware(results[2].status === 'fulfilled' ? results[2].value || {} : {});
      setDisplays(results[3].status === 'fulfilled' && Array.isArray(results[3].value) ? /** @type {HposDisplayExpectedView[]} */ (results[3].value) : []);
      setAuditReadOk(results[4].status === 'fulfilled');
      const posAudit = results[4].status === 'fulfilled' && Array.isArray(results[4].value) ? results[4].value : [];
      const accessAudit = results[5].status === 'fulfilled' && /** @type {HposAccessAuditResultExpected} */ (results[5].value)?.success !== false && Array.isArray(/** @type {HposAccessAuditResultExpected} */ (results[5].value)?.entries)
        ? /** @type {HposAccessAuditResultExpected} */ (results[5].value).entries.map((entry) => ({ ...entry, _audit_source: 'staff access' }))
        : [];
      setAudit([.../** @type {HposAuditRowExpected[]} */ (posAudit), .../** @type {HposAuditRowExpected[]} */ (accessAudit)]
        .sort((a, b) => new Date(b.created_at || b.timestamp || 0) - new Date(a.created_at || a.timestamp || 0))
        .slice(0, 150));
      setCriticalErrors(results[6].status === 'fulfilled' && Array.isArray(results[6].value) ? /** @type {PosHealthRowProjection[]} */ (results[6].value) : []);
      setRendererErrors(results[7].status === 'fulfilled' && Array.isArray(results[7].value) ? /** @type {PosHealthRowProjection[]} */ (results[7].value) : []);
      const voidRows = results[8].status === 'fulfilled' && Array.isArray(results[8].value) ? /** @type {PosHealthRowProjection[]} */ (results[8].value) : [];
      setUnsyncedVoids(voidRows.filter((row) => row?._pending_sync === true
        || ['pending', 'failed', 'manual_review_required'].includes(String(row?._sync_state || ''))));
      setPrinters(results[9]?.status === 'fulfilled' && Array.isArray(results[9].value) ? results[9].value : []);
    } catch (loadError) {
      if (deviceScopeRef.current === deviceScopeKey) setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (loadError))?.message || 'System status could not be loaded.'));
    } finally {
      if (deviceScopeRef.current === deviceScopeKey) setLoading(false);
    }
    })();
    loadInFlightRef.current = { scope: deviceScopeKey, promise: run };
    return run.finally(() => { if (loadInFlightRef.current?.promise === run) loadInFlightRef.current = null; });
  }, [canAudit, localBar, readHardwareFresh, deviceScopeKey]);

  const loadMesh = useCallback(async () => {
    if (localBar) return; // Legacy POS mesh does not exist in Local Bar authority.
    try {
      const snapshot = await window.api?.mesh?.getDiagnostics?.();
      if (snapshot && typeof snapshot === 'object') setMesh(/** @type {HposMeshSnapshotExpected} */ (snapshot));
    } catch {
      /* mesh panel stays empty; sync status still shows connectivity */
    }
  }, [localBar]);

  /** @param {'refresh'|'connect'} action */
  const meshAction = async (action) => {
    if (localBar) { setError('Nearby-till mesh is not part of a local Bar. Tills connect to the Bar server instead.'); return }
    setMeshBusy(true);
    setNotice('');
    setError('');
    try {
      let result = /** @type {HposMeshActionExpectedView|null|undefined} */ (null);
      if (action === 'refresh') result = /** @type {HposMeshActionExpectedView|null|undefined} */ (await window.api?.mesh?.refreshDiscovery?.());
      if (action === 'connect') {
        const address = String(peerAddress || '').trim();
        if (!address) throw new Error('Type the other till’s address first (for example 192.168.1.20).');
        const port = Number(peerPort) > 0 ? Number(peerPort) : null;
        result = /** @type {HposMeshActionExpectedView|null|undefined} */ (await window.api?.mesh?.connectManualPeer?.(address, port));
        if (result?.success === false) throw new Error(
          // This expectation does not validate the caught value; Error keeps its existing coercion of the raw message.
          /** @type {string} */ (result.error || 'The other till did not answer.')
        );
      }
      if (result?.mesh) setMesh(/** @type {HposMeshSnapshotExpected} */ (result.mesh));
      else await loadMesh();
      setNotice(action === 'refresh' ? 'Looking for nearby tills…' : 'Connection attempt sent — the till appears below when it answers.');
    } catch (meshError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (meshError))?.message || 'The mesh action failed.'));
    } finally {
      setMeshBusy(false);
    }
  };

  useEffect(() => {
    if (localBarAuthority) {
      if (activeTab === 'devices') load();
      else setLoading(false);
      return undefined;
    }
    load();
    if (localBar) return undefined; // No hosted sync push or Legacy mesh in Local Bar authority.
    loadMesh();
    const off = window.api?.sync?.onStatusChanged?.((/** @type {import('../../../../shared/desktopIpcContracts.js').FullSyncStatusSnapshot} */ next) => {
      setStatus((previous) => ({ ...previous, ...next }));
      // A live full status snapshot is a verified status read. Details may still
      // be unverified, so only the status half is marked here.
      if (next && typeof next === 'object' && Number.isFinite(Number(next.pending)) && Number.isFinite(Number(next.failed))) {
        setQueueRead((previous) => previous.status ? previous : { ...previous, loaded: true, status: true });
      }
      if (next?.mesh && typeof next.mesh === 'object') setMesh(next.mesh);
    });
    const offConflict = window.api?.mesh?.onConflictDetected?.((payload) => {
      setError(`The two tills disagree on ${(/** @type {HposMeshConflictEventExpected} */ (payload))?.subject || 'a record'} — a manager should review it in Open tabs or System Health before retrying.`);
    });
    return () => { off?.(); offConflict?.(); };
  }, [load, loadMesh, localBar]);

  const runNow = async () => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localBar) {
        // Local Bar operations already live on this Bar; there is no hosted
        // sync to run. Optional Bar export/reporting sync is a separate,
        // explicitly scoped flow and is never implied by this button.
        await load();
        setNotice('Local operations checked on this Bar. Optional reporting sync, when configured, runs separately.');
        return;
      }
      const result = /** @type {HposSyncRunNowResult|undefined} */ (await window.api?.sync?.runNow?.());
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Sync could not run.'));
      setNotice('Sync check completed.');
      await load();
    } catch (runError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (runError))?.message || 'Sync could not run.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {unknown} [row] */
  const retryFailed = async (row = null) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localBar) {
        // Retry the exact saved local operation(s) under their original IDs.
        const localIds = row ? [queueId(row)].filter(Boolean) : (details?.pending || []).map(queueId).filter(Boolean);
        for (const id of localIds) await window.api.barLocal.retryOperation(id);
        setNotice(`${localIds.length} local operation${localIds.length === 1 ? '' : 's'} retried under the original operation identifier.`);
        await load();
        return;
      }
      const ids = row ? [queueId(row)].filter(Boolean) : (details?.failed || []).map(queueId).filter(Boolean);
      const result = /** @type {HposSyncRetryFailedResult|undefined} */ (await window.api?.sync?.retryFailed?.(ids));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Retry could not be queued.'));
      setNotice(`${Number(result?.retried ?? ids.length)} failed operation${Number(result?.retried ?? ids.length) === 1 ? '' : 's'} returned to the existing sync queue.`);
      await load();
    } catch (retryError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (retryError))?.message || 'Failed operations could not be retried.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {unknown} [row] */
  const clearFailedItems = async (row = null) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localBar) throw new Error('Local Bar operations cannot be cleared from here. Retry the exact operation or resolve it with a manager — clearing financial work is never allowed.');
      const rows = row ? [row] : (details?.failed || []);
      if (rows.some((entry) => (/** @type {PosHealthRowProjection|null|undefined} */ (entry))?.isFinancial)) {
        const okToClear = window.confirm(
          'Some of these are financial operations. Clearing stops retries and records the item for manager review. Clear anyway?',
        );
        if (!okToClear) return;
      }
      const ids = rows.map(queueId).filter(Boolean);
      if (row && ids.length === 0) throw new Error('This failed operation has no reference to clear.');
      const result = /** @type {HposSyncClearFailedResult|undefined} */ (await window.api?.sync?.clearFailed?.(row ? ids : undefined));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Failed operations could not be cleared.'));
      const removed = Number(result?.removed ?? ids.length ?? 0);
      setNotice(`${removed} cleared operation${removed === 1 ? '' : 's'} recorded for manager review on this computer.`);
      await load();
    } catch (clearError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (clearError))?.message || 'Failed operations could not be cleared.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {PosHealthRowProjection} row */
  const discardVoidRecord = async (row) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localBar) throw new Error('There is no local void queue on this Bar: voids are atomic local commands. Nothing was discarded.');
      const overrideId = row?.id || null;
      if (!overrideId) throw new Error('This void record has no reference to discard.');
      const orderShort = String(row?.order_id || '').slice(0, 8) || 'unknown order';
      const okToDiscard = window.confirm(
        `Discard the unconfirmed void record for order ${orderShort} (${row?.reason || 'no reason recorded'})? The server is checked first — a confirmed void is never discarded. Discarding keeps the server state as-is and records the decision for manager review. Discard anyway?`,
      );
      if (!okToDiscard) return;
      const result = /** @type {HposDiscardVoidResult|undefined} */ (await window.api?.pos?.discardLocalVoidRecord?.(overrideId));
      if (!result?.success) throw new Error(/** @type {string} */ (result?.error || 'Void record could not be discarded.'));
      setNotice(result?.resolved === 'synced'
        ? 'The server already recorded that void — marked confirmed.'
        : `Void record discarded (${result?.disposition || 'reviewed'}). Recorded for manager review on this computer.`);
      await load();
    } catch (discardError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (discardError))?.message || 'Void record could not be discarded.'));
    } finally {
      setRunning(false);
    }
  };

  const clearIssues = async () => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposClearIssuesResult|undefined} */ (await window.api?.reports?.clearCriticalErrors?.());
      if ((/** @type {unknown} */ (result?.success)) === false) throw new Error(/** @type {string} */ ((/** @type {{error?: unknown}} */ (result)).error || 'Saved app issues could not be cleared.'));
      setCriticalErrors([]);
      setDeferredIssueKeys(new Set());
      setNotice('Saved app issues cleared on this computer.');
      window.dispatchEvent(new Event('saved-app-issues-cleared'));
    } catch (clearError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (clearError))?.message || 'Saved app issues could not be cleared.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {Partial<import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings>} next @param {string} [successMessage] */
  const saveHardwareWith = async (next, successMessage = '') => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localDeviceApi) {
        if (devicePendingState !== 'clear') throw new Error('Resolve or refresh the saved device change before saving new settings.');
        const saved = await localDeviceApi.save({ settings: next, expectedVersion: localDeviceVersionRef.current });
        if (deviceScopeRef.current !== deviceScopeKey) return;
        localDeviceVersionRef.current = saved.version;
        await refreshDevicePending();
        setHardware((current) => ({ ...current, ...saved.settings }));
        setNotice(successMessage || 'Device settings saved to this Bar.');
        return;
      }
      if (localBar) throw new Error('Local device settings are unavailable. Sign in again and refresh.');
      const result = /** @type {HposSaveHardwareResult|undefined} */ (await window.api?.pos?.saveHardwareSettings?.(next));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Device settings could not be saved.'));
      if (result?.settings) setHardware(result.settings);
      else setHardware(next);
      setNotice(successMessage || 'POS device settings saved on this computer.');
    } catch (saveError) {
      if (deviceScopeRef.current !== deviceScopeKey) return;
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (saveError))?.message || 'Device settings could not be saved.'));
      if (localDeviceApi) {
        await refreshDevicePending();
      }
    } finally {
      if (deviceScopeRef.current === deviceScopeKey) setRunning(false);
    }
  };

  const saveHardware = async () => saveHardwareWith(hardware);

  const recoverDevicePreferenceSave = async () => {
    setRunning(true);
    setError('');
    setNotice('');
    try {
      const deviceApi = localDeviceApi || createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') });
      const saved = await deviceApi.retryPending();
      if (deviceScopeRef.current !== deviceScopeKey) return;
      if (!saved) throw new Error('No saved device preference operation is waiting for recovery. Refresh the device settings.');
      setHardware((current) => ({ ...current, ...saved.settings }));
      localDeviceVersionRef.current = saved.version;
      await refreshDevicePending();
      setNotice('The exact saved device preference request is confirmed. Physical equipment remains untested.');
    } catch (recoveryError) {
      if (deviceScopeRef.current !== deviceScopeKey) return;
      await refreshDevicePending();
      setError(/** @type {string} */ ((/** @type {{message?: string}|null|undefined} */ (recoveryError))?.message || 'The saved device change is still unresolved. Keep it and retry the same recovery action.'));
    } finally {
      if (deviceScopeRef.current === deviceScopeKey) setRunning(false);
    }
  };

  /** @param {'bar'|'kitchen'|'customer'} kind @returns {'display_bar_display_id'|'display_kitchen_display_id'|'display_customer_display_id'} */
  const pinFieldForKind = (kind) => kind === 'bar'
    ? 'display_bar_display_id'
    : kind === 'kitchen'
      ? 'display_kitchen_display_id'
      : 'display_customer_display_id';

  /** @param {'bar'|'kitchen'|'customer'} kind @param {unknown} displayId @param {unknown} displayLabel */
  const pinDisplay = async (kind, displayId, displayLabel) => {
    const field = pinFieldForKind(kind);
    const name = kind === 'customer' ? 'Customer display' : kind === 'bar' ? 'Bar board' : 'Kitchen board';
    // Pin onto freshly loaded settings, not the on-screen form: pinning must
    // never silently commit half-typed edits elsewhere on this page.
    const fresh = await readHardwareFresh().catch(() => null);
    const base = fresh && typeof fresh === 'object' ? fresh : {};
    await saveHardwareWith(
      { ...base, [field]: String(displayId || '') },
        displayId
        ? `${name} pinned to ${displayLabel || 'the selected monitor'}.${localBarAuthority ? ' Use Reopen pinned to open it on this monitor.' : ' It reopens there after restart.'} (Other unsaved edits were not kept — finish typing them first, then press Save.)`
        : `${name} unpinned. It opens on the remembered screen.`,
    );
    await load().catch(() => {});
  };

  const reopenPinnedDisplays = async () => {
    setNotice('');
    setError('');
    const kinds = /** @type {Array<'customer'|'kitchen'|'bar'>} */ (barOnly ? ['customer', 'bar'] : ['customer', 'kitchen', 'bar']);
    const pinned = kinds.filter((kind) => hardware[pinFieldForKind(kind)]);
    if (pinned.length === 0) {
      setError('No display is pinned yet. Pin each screen below first.');
      return;
    }
    setRunning(true);
    try {
      for (const kind of pinned) {
        const displayId = hardware[pinFieldForKind(kind)];
        const result = /** @type {HposOpenDisplayResult|undefined} */ (await (localBar ? window.api?.barLocal?.openDisplay?.(kind, { displayId, fullScreen: displayFullScreen }) : window.api?.pos?.openDisplay?.(kind, { displayId, fullScreen: displayFullScreen })));
        if (result?.success === false) throw new Error(/** @type {string} */ (result.error || `${kind} display could not be opened.`));
      }
      setNotice(`Reopened ${pinned.length} pinned display${pinned.length === 1 ? '' : 's'} on ${pinned.length === 1 ? 'its' : 'their'} pinned screen${displayFullScreen ? ' full screen' : ''}.`);
    } catch (reopenError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (reopenError))?.message || 'Pinned displays could not be reopened.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {'receipt'|'drawer'|'payment-terminal'|'escpos'} kind */
  const testHardware = async (kind) => {
    if (localBarAuthority) {
      setNotice('Local hardware preferences can be saved here. Physical receipt, drawer and terminal tests remain for on-site equipment qualification.');
      return;
    }
    setRunning(true);
    setNotice('');
    setError('');
    try {
      // Pass the settings actually shown in this form so a device test can
      // never test a different store than the one the operator just edited.
      const result = /** @type {HposHardwareTestExpectedReadView|null|undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.(kind, hardware)).catch(() => null));
      if (!result) throw new Error('Device test is unavailable in this app build.');
      // Manual card mode is not a failure: nothing to test, machine as usual.
      if (result?.success === false && result?.manual === true) {
        setNotice(/** @type {string} */ (result.error || 'Manual mode: nothing to test — charge on the machine as usual.'));
        return;
      }
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || result.message || 'Device test failed.'));
      setNotice(/** @type {string} */ (result?.message || `${kind.replaceAll('-', ' ')} test completed.`));
    } catch (testError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (testError))?.message || 'Device test failed.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {'customer'|'kitchen'|'bar'} kind @param {unknown} displayId @param {boolean} [fullScreen] */
  const openDisplay = async (kind, displayId, fullScreen = true) => {
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposOpenDisplayResult|undefined} */ (await (localBar ? window.api?.barLocal?.openDisplay?.(kind, { displayId, fullScreen }) : window.api?.pos?.openDisplay?.(kind, { displayId, fullScreen })));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Display could not be opened.'));
      setNotice(`${kind === 'customer' ? 'Customer' : kind === 'bar' ? 'Bar' : 'Kitchen'} display opened${fullScreen ? ' full screen' : ''}.`);
    } catch (displayError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (displayError))?.message || 'Display could not be opened.'));
    }
  };

  const openCashDrawerTest = async () => {
    if (localBarAuthority) {
      setNotice('Physical drawer testing is reserved for the approved on-site equipment check.');
      return;
    }
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposHardwareTestExpectedReadView|undefined} */ (await window.api?.pos?.testHardware?.('drawer', hardware));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || result.message || 'Cash drawer test failed.'));
      setNotice(/** @type {string} */ (result?.message || 'Cash drawer test completed.'));
    } catch (drawerError) {
      setError(/** @type {string} */ ((/** @type {HposCaughtErrorExpectedView|null|undefined} */ (drawerError))?.message || 'Cash drawer test failed.'));
    } finally {
      setRunning(false);
    }
  };

  const testAllDevices = async () => {
    if (localBarAuthority) {
      setNotice('Local device preferences are available. Receipt, drawer, terminal and scanner checks remain for on-site equipment qualification.');
      return;
    }
    setTestingAll(true);
    setRunning(true);
    setNotice('');
    setError('');
    const outcomes = /** @type {string[]} */ ([]);
    try {
      const receipt = /** @type {HposHardwareTestExpectedReadView|null|undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('receipt', hardware)).catch(() => null));
      outcomes.push(receipt?.success === false
        ? `Receipt: ${/** @type {string} */ (receipt?.error || 'failed')}`
        : receipt?.verified === false
          ? `Receipt: set up, not proven — use Test receipt to print a real page (${/** @type {string} */ (receipt?.message || 'Windows printer mode')})`
          : `Receipt: ${/** @type {string} */ (receipt?.message || 'ok')}`);
      if (hardware.cash_drawer_enabled === true && hardware.cash_drawer_manual !== true) {
        const drawer = /** @type {HposHardwareTestExpectedReadView|null|undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('drawer', hardware)).catch(() => null));
        outcomes.push(`Drawer: ${drawer?.success === false ? /** @type {string} */ (drawer?.error || 'failed') : /** @type {string} */ (drawer?.message || 'ok')}`);
      } else {
        outcomes.push(hardware.cash_drawer_manual === true ? 'Drawer: manual drawer — no kick test' : 'Drawer: skipped (not enabled)');
      }
      const terminal = /** @type {HposHardwareTestExpectedReadView|null|undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('payment-terminal', hardware)).catch(() => null));
      outcomes.push(terminal?.success === false && terminal?.manual === true
        ? `Card terminal: manual mode — nothing to test (${/** @type {string} */ (terminal?.error || 'charge on the machine as usual')})`
        : `Card terminal: ${terminal?.success === false ? /** @type {string} */ (terminal?.error || 'failed') : /** @type {string} */ (terminal?.message || 'ok')}`);
      const scannerState = hardware.scanner_last_verified_at
        ? `Scanner: last verified ${new Date(hardware.scanner_last_verified_at).toLocaleString('en-GB')}`
        : 'Scanner: not yet verified on this computer — use Verify scanner input';
      outcomes.push(scannerState);
      outcomes.push(displays.length
        ? `Displays: ${displays.length} monitor${displays.length === 1 ? '' : 's'} detected`
        : 'Displays: none detected — connect a monitor, then Refresh');
      const failed = outcomes.some((line) => /failed|not yet verified|none detected/i.test(line));
      if (failed) setError(outcomes.join(' · '));
      else setNotice(outcomes.join(' · '));
      await load();
    } catch (testAllError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (testAllError))?.message || outcomes.join(' · ') || 'Device tests could not run.'));
    } finally {
      setTestingAll(false);
      setRunning(false);
    }
  };

  const applyDetectedPrinter = async () => {
    const first = printers.find((printer) => printer?.name)?.name || printers[0]?.name;
    if (!first) {
      setError('No Windows printers were detected on this computer.');
      return;
    }
    setHardware((previous) => ({ ...previous, receipt_printer_name: first }));
    setNotice(`Receipt printer set to ${first}. Save device settings to keep it.`);
  };

  const scanNetwork = async () => {
    if (localBarAuthority) {
      setNotice('Network printer discovery is reserved for the approved on-site equipment check.');
      return;
    }
    setScanning(true);
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposNetworkPrinterScanResultExpected | undefined} */ (await window.api?.pos?.scanNetworkPrinters?.());
      if (result?.success === false) throw new Error(result.error || 'Network printer scan failed.');
      setScanResults(result?.found || []);
      setNotice(result?.message || 'Network scan finished.');
    } catch (scanError) {
      setScanResults([]);
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (scanError))?.message || 'Network printer scan failed.'));
    } finally {
      setScanning(false);
    }
  };

  /** @param {string} host @param {number} port */
  const applyScannedPrinter = (host, port) => {
    setHardware((previous) => ({
      ...previous,
      receipt_print_mode: 'escpos',
      escpos_enabled: true,
      escpos_connection_type: 'network',
      escpos_network_host: host,
      escpos_network_port: port,
    }));
    setNotice(`Direct-print target set to ${host}:${port}. Save device settings, then Test receipt.`);
  };

  const openDrawerNoSale = async () => {
    if (localBarAuthority) {
      setError('Opening the physical drawer from this screen needs an audited local hardware command. No drawer command was sent.');
      return;
    }
    const reason = String(drawerReason || '').trim();
    if (!reason) {
      setError('Type a reason first (for example: change run, float top-up). The reason is written to the audit trail.');
      return;
    }
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const result = await window.api?.pos?.openCashDrawer?.({ reason: `manual_no_sale: ${reason}` }, hardware);
      if (result?.success === false) throw new Error(result.error || 'The drawer did not open.');
      setDrawerReason('');
      setNotice(result?.message || 'Cash drawer opened. The reason was recorded.');
    } catch (drawerError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (drawerError))?.message || 'The drawer did not open.'));
    } finally {
      setRunning(false);
    }
  };

  // Morning check looks but never touches: no test prints, no drawer kicks.
  // It reads detection + saved setup and answers green/red per device.
  const runMorningCheck = async () => {
    if (localBarAuthority) {
      setMorningCheck(null);
      setError('The cloud morning check is not available in local Bar mode. Local settings and detected monitor/printer names are shown; on-site printer, drawer, scanner and terminal checks remain pending.');
      return;
    }
    setCheckingMorning(true);
    setMorningCheck(null);
    try {
      const [printerList, displayList, syncStatus] = await Promise.all([
        Promise.resolve(window.api?.receipts?.listPrinters?.()).catch(() => []) || [],
        Promise.resolve(window.api?.pos?.listDisplays?.()).catch(() => []) || [],
        localBar ? Promise.resolve(null) : (Promise.resolve(window.api?.sync?.getStatus?.()).catch(() => null) || null),
      ]);
      const detectedNames = (Array.isArray(printerList) ? printerList : []).map((printer) => printer?.name).filter(Boolean);
      const printerOk = hardware.receipt_print_mode === 'escpos'
        ? escposTargetConfigured
        : detectedNames.length === 0 || !hardware.receipt_printer_name || detectedNames.includes(hardware.receipt_printer_name);
      const drawerOk = hardware.cash_drawer_manual === true || hardware.cash_drawer_enabled !== true || escposTargetConfigured;
      const scannerOk = hardware.barcode_scanner_enabled === false || scannerAgeDays === null || scannerAgeDays <= 30;
      const pinnedIds = pinnedKinds.map((kind) => String(hardware[pinFieldForKind(kind)] || '')).filter(Boolean);
      const liveIds = new Set((Array.isArray(displayList) ? displayList : []).map((display) => String(display.id)));
      const screensOk = pinnedIds.length === 0 || pinnedIds.some((id) => liveIds.has(id));
      const terminalOk = terminalMode === 'manual' || terminalBridgeReady;
      setMorningCheck([
        localBar
          ? { label: 'Local Bar', ok: true, detail: 'Trading runs on this Bar. Internet is only for optional reporting and recovery — never required to trade.' }
          : { label: 'Internet', ok: syncStatus?.isOnline !== false, detail: syncStatus?.isOnline !== false ? 'Online.' : 'Offline — keep selling, work sends later.' },
        { label: 'Receipt printer', ok: printerOk, detail: hardware.receipt_print_mode === 'escpos' ? (escposTargetConfigured ? 'Direct-print target saved.' : 'No printer target — receipts will fail.') : (hardware.receipt_printer_name ? (printerOk ? `Found: ${hardware.receipt_printer_name}.` : 'Saved printer not found — check the cable or WiFi.') : 'Using the system default printer.') },
        { label: 'Cash drawer', ok: drawerOk, detail: hardware.cash_drawer_manual === true ? 'Manual drawer — opened with the key.' : hardware.cash_drawer_enabled === true ? (drawerOk ? 'Drawer kicks via the receipt printer.' : 'Drawer needs the printer target above.') : 'Disabled — nothing to check.' },
        { label: 'Scanner', ok: scannerOk, detail: hardware.barcode_scanner_enabled === false ? 'Disabled — nothing to check.' : (scannerAgeDays === null ? 'Never tested here — verify below.' : (scannerAgeDays > 30 ? `Last tested ${scannerAgeDays} days ago — re-verify below.` : 'Verified.')) },
        { label: 'Guest screen', ok: screensOk, detail: pinnedIds.length === 0 ? 'No screen pinned — pin one below.' : (screensOk ? 'Pinned screen detected.' : 'Pinned screen missing — check the HDMI cable or pin another.') },
        { label: 'Card machine', ok: terminalOk, detail: terminalMode === 'manual' ? 'Manual mode — switch it on and check its paper.' : (terminalOk ? 'Bridge ready.' : 'Provider or bridge address missing.') },
      ]);
      setNotice('Morning check finished — green means ready, red means fix before the rush.');
    } catch (checkError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (checkError))?.message || 'Morning check could not run.'));
    } finally {
      setCheckingMorning(false);
    }
  };

  const toggleDailyCheck = (/** @type {'open' | 'close'} */ group, /** @type {string} */ key) => {
    if (localBarAuthority && !localDailyChecksReady) return;
    if (localBarAuthority && group === 'close' && key === 'compare'
      && (!cardCompareReady || cardCompareDiffCents !== 0)) return;
    setDailyChecks((previous) => {
      const next = {
        open: { ...(previous.open || {}) },
        close: { ...(previous.close || {}) },
        cardMachineTotal: previous.cardMachineTotal ?? '',
        tillCardTotal: previous.tillCardTotal ?? '',
      };
      next[group][key] = !next[group][key];
      try { window.localStorage?.setItem(dailyChecksKey, JSON.stringify(next)); } catch { /* per-day helper */ }
      return next;
    });
  };

  const setDailyCardTotals = (/** @type {'cardMachineTotal' | 'tillCardTotal'} */ field, /** @type {string} */ value) => {
    if (localBarAuthority && !localDailyChecksReady) return;
    setDailyChecks((previous) => {
      const next = {
        ...previous,
        [field]: value,
        ...(localBarAuthority ? { close: { ...(previous.close || {}), compare: false } } : {})
      };
      try { window.localStorage?.setItem(dailyChecksKey, JSON.stringify(next)); } catch { /* per-day helper */ }
      return next;
    });
  };

  const sendHelpRequest = async () => {
    setHelpBusy(true);
    setNotice('');
    setError('');
    try {
      if (localBar) {
        // Local Bar support reports stay ON this Bar (redacted, manager/
        // owner reviewed). Nothing is sent to the vendor from here.
        const operationId = window.crypto?.randomUUID?.();
        if (!operationId) throw new Error('A safe help-request reference could not be created. Nothing was saved.');
        const result = await window.api.barLocal.command({
          command: 'support.report.create', operation_id: operationId,
          payload: {
            category: 'technical',
            severity: criticalErrors.length > 0 || failed > 0 ? 'high' : 'normal',
            subject: `Bar terminal help request${criticalErrors.length > 0 || failed > 0 ? ' — issues found' : ''}`,
            message: [
              'A staff member pressed "Something is wrong — get help" on the Bar terminal.',
              '',
              `Devices: ${deviceReadiness.map((item) => `${item.label}: ${item.value}`).join(' | ')}`,
              `App issues saved: ${criticalErrors.length}`,
              `Failed operations waiting: ${failed}`,
              `Operations waiting to send: ${pending}`,
              `Internet: ${online ? 'online' : 'offline'}`,
            ].join('\n'),
            diagnostics: { source: 'hpos-system-health' },
            metadata: {},
          },
        });
        if (result?.outcome !== 'committed_local') throw new Error(result?.error?.message || 'The help request was not saved on this Bar. Check saved operations before retrying.');
        setNotice('Help request saved on this Bar for the manager or owner to review. It has not been sent anywhere — never type PINs or card numbers here.');
        return;
      }
      if (typeof window.api?.admin?.createSupportTicket !== 'function') {
        throw new Error('This app build cannot send help requests. Relaunch the app fully and try again.');
      }
      const lines = [
        'A staff member pressed "Something is wrong — get help" on the Bar terminal.',
        '',
        `Devices: ${deviceReadiness.map((item) => `${item.label}: ${item.value}`).join(' | ')}`,
        `App issues saved: ${criticalErrors.length}`,
        `Failed operations waiting: ${failed}`,
        `Operations waiting to send: ${pending}`,
        `Internet: ${online ? 'online' : 'offline'}`,
      ];
      const result = await window.api.admin.createSupportTicket({
        title: `Bar terminal help request${criticalErrors.length > 0 || failed > 0 ? ' — issues found' : ''}`,
        description: lines.join('\n'),
        category: 'Technical Support',
        priority: criticalErrors.length > 0 || failed > 0 ? 'High' : 'Normal',
        source: 'hpos-system-health',
      });
      if (result?.success === false || !result?.id) {
        throw new Error(result?.error || 'The help request was not confirmed. Connect to the internet and try again.');
      }
      setNotice('Help request sent. Support can see your device summary — never type PINs or card numbers here.');
    } catch (helpError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (helpError))?.message || 'The help request could not be sent.'));
    } finally {
      setHelpBusy(false);
    }
  };

  const escposTargetConfigured = Boolean(
    String(hardware.escpos_connection_type || 'network').toLowerCase() === 'network'
      ? hardware.escpos_network_host || hardware.escpos_printer_path
      : hardware.escpos_printer_path,
  );
  const printerNames = printers.map((printer) => printer?.name).filter(Boolean);
  const likelyReceiptPrinters = printerNames.filter(name => /receipt|thermal|epson.*tm[- ]|star.*(tsp|mcp)|bixolon|citizen.*ct[- ]/i.test(name)
    && !/pdf|onenote|fax|xps|office|laser/i.test(name));
  const suggestedReceiptPrinter = likelyReceiptPrinters.length === 1 ? likelyReceiptPrinters[0] : '';
  const savedPrinterMissing = Boolean(hardware.receipt_printer_name)
    && printerNames.length > 0
    && !printerNames.includes(hardware.receipt_printer_name);
  const terminalMode = String(hardware.payment_terminal_mode || 'manual').toLowerCase();
  const terminalBridgeReady = terminalMode !== 'manual'
    && Boolean(hardware.payment_terminal_provider)
    && Boolean(hardware.payment_terminal_bridge_url);
  const scannerVerifiedAt = hardware.scanner_last_verified_at ? new Date(hardware.scanner_last_verified_at) : null;
  const scannerAgeDays = scannerVerifiedAt && !Number.isNaN(scannerVerifiedAt.getTime())
    ? Math.floor((Date.now() - scannerVerifiedAt.getTime()) / 86400000)
    : null;

  const deviceReadiness = useMemo(() => {
    const receipts = hardware.receipt_print_mode === 'escpos'
      ? (escposTargetConfigured
        ? { label: 'Receipts', value: localBarAuthority ? 'ESC/POS saved · test pending' : 'ESC/POS target set', tone: localBarAuthority ? 'warning' : 'success' }
        : { label: 'Receipts', value: 'Needs ESC/POS target', tone: 'danger' })
      : (hardware.receipt_printer_name
        ? (savedPrinterMissing
          ? { label: 'Receipts', value: 'Printer not found on this PC', tone: 'danger' }
          : { label: 'Receipts', value: localBarAuthority ? 'Printer saved · test pending' : 'Windows printer set', tone: localBarAuthority ? 'warning' : 'success' })
        : { label: 'Receipts', value: printers.length ? 'Detected — pick a printer' : 'System default · test pending', tone: 'warning' });
    const drawer = hardware.cash_drawer_manual === true
      ? { label: 'Cash drawer', value: localBarAuthority ? 'Manual drawer · on-site check pending' : 'Manual drawer — key open', tone: localBarAuthority ? 'warning' : 'success' }
      : hardware.cash_drawer_enabled === true
        ? (escposTargetConfigured
          ? { label: 'Cash drawer', value: localBarAuthority ? 'Configured · test pending' : 'Enabled', tone: localBarAuthority ? 'warning' : 'success' }
          : { label: 'Cash drawer', value: 'Needs printer target', tone: 'danger' })
        : { label: 'Cash drawer', value: 'Disabled', tone: 'neutral' };
    const card = terminalMode === 'manual'
      ? { label: 'Card terminal', value: localBarAuthority ? 'Manual mode · on-site check pending' : 'Manual mode', tone: 'neutral' }
      : (terminalBridgeReady
        ? { label: 'Card terminal', value: 'Bridge ready', tone: 'success' }
        : { label: 'Card terminal', value: 'Needs provider + bridge URL', tone: 'danger' });
    const scanner = hardware.barcode_scanner_enabled === false
      ? { label: 'Scanner', value: 'Disabled', tone: 'neutral' }
      : (scannerAgeDays === null
        ? { label: 'Scanner', value: 'Not yet verified', tone: 'warning' }
        : (scannerAgeDays > 30
          ? { label: 'Scanner', value: `Verified ${scannerAgeDays}d ago — re-verify`, tone: 'warning' }
          : { label: 'Scanner', value: 'Verified', tone: 'success' }));
    const screens = displays.length
      ? { label: 'Displays', value: `${displays.length} monitor${displays.length === 1 ? '' : 's'} detected`, tone: 'success' }
      : { label: 'Displays', value: 'None detected', tone: 'warning' };
    return [receipts, drawer, card, scanner, screens];
  }, [displays.length, escposTargetConfigured, hardware.barcode_scanner_enabled, hardware.cash_drawer_enabled, hardware.cash_drawer_manual, hardware.receipt_print_mode, hardware.receipt_printer_name, localBarAuthority, printers.length, savedPrinterMissing, scannerAgeDays, terminalBridgeReady, terminalMode]);

  const displayIds = useMemo(
    () => new Set(displays.map((display) => String(display.id))),
    [displays],
  );
  const pinnedKinds = /** @type {Array<'customer'|'kitchen'|'bar'>} */ (barOnly ? ['customer', 'bar'] : ['customer', 'kitchen', 'bar']);
  const pinnedName = (kind) => kind === 'customer' ? 'Customer display' : kind === 'bar' ? 'Bar board' : 'Kitchen board';

  // Numbered first-time setup: printer → drawer → scanner → screens → card.
  // A disabled device counts as done (nothing to plug in); manual card mode
  // counts as done (works with any machine, no bridge needed).
  const setupSteps = useMemo(() => {
    const printerConfigured = hardware.receipt_print_mode === 'escpos'
      ? escposTargetConfigured
      : Boolean(hardware.receipt_printer_name) && !savedPrinterMissing;
    const printerDone = printerConfigured && !localBarAuthority;
    const drawerDone = hardware.cash_drawer_manual === true
      || hardware.cash_drawer_enabled !== true
      || escposTargetConfigured;
    const scannerDone = hardware.barcode_scanner_enabled === false || (!localBarAuthority && scannerAgeDays !== null);
    const screensDone = !localBarAuthority && pinnedKinds.some((kind) => hardware[pinFieldForKind(kind)] && displayIds.has(String(hardware[pinFieldForKind(kind)])));
    const cardDone = !localBarAuthority && (terminalMode === 'manual' || terminalBridgeReady);
    return [
      { step: 1, label: 'Receipt printer', done: printerDone, hint: localBarAuthority && printerConfigured ? 'Printer preference saved; print test remains for on-site acceptance.' : printerDone ? 'Printer tested and configured.' : 'Pick a detected printer, then Save and test it on site.' },
      { step: 2, label: 'Cash drawer', done: drawerDone && !localBarAuthority, hint: hardware.cash_drawer_manual === true ? (localBarAuthority ? 'Manual drawer preference saved; on-site check remains pending.' : 'Manual drawer — confirm it opens with the key.') : hardware.cash_drawer_enabled === true ? (drawerDone ? 'Drawer kicks via the receipt printer.' : 'Set the printer target first — the drawer cable plugs into the printer.') : 'Disabled — nothing to plug in.' },
      { step: 3, label: 'Barcode scanner', done: scannerDone, hint: hardware.barcode_scanner_enabled === false ? 'Disabled — nothing to plug in.' : localBarAuthority ? 'Scanner preference saved; local verification is pending.' : (scannerDone ? 'Verified with a real scan.' : 'Click Verify scanner input and scan one label.') },
      { step: 4, label: 'Pin screens', done: screensDone, hint: localBarAuthority ? 'Monitor detected; opening and layout checks remain pending.' : screensDone ? 'A screen is pinned to its monitor.' : 'Pin the customer display to the guest-facing monitor below.' },
      { step: 5, label: 'Card machine', done: cardDone, hint: localBarAuthority ? 'Manual card processing remains external; check the terminal on site.' : terminalMode === 'manual' ? 'Manual mode works with any machine.' : (cardDone ? 'Bridge ready.' : 'Enter the provider + bridge URL, then Test.') },
    ];
  }, [displayIds, escposTargetConfigured, hardware, localBarAuthority, pinnedKinds, savedPrinterMissing, scannerAgeDays, terminalBridgeReady, terminalMode]);
  const setupDoneCount = setupSteps.filter((item) => item.done).length;
  const nextSetupStep = setupSteps.find((item) => !item.done) || null;

  // RS09: repeated/dependent saved issues collapse under one keyed cause.
  const collapsedIssues = useMemo(() => collapseHealthIssues(criticalErrors), [criticalErrors]);
  const visibleIssues = collapsedIssues.filter((group) => !deferredIssueKeys.has(group.key));
  const deferredIssues = collapsedIssues.filter((group) => deferredIssueKeys.has(group.key));

  const queueVerified = queueRead.status && queueRead.details;
  const queueUnavailable = queueRead.loaded && !queueRead.status && !queueRead.details;
  // A previously verified details object is kept after a failed refresh so the
  // pending/failed rows stay visible; only a fresh verified read can say empty.
  const preservedDetails = details && Array.isArray(details.pending) && Array.isArray(details.failed) ? details : null;
  const pendingFromStatus = queueRead.status ? Number(status?.pending ?? 0) : null;
  const failedFromStatus = queueRead.status ? Number(status?.failed ?? 0) : null;
  const pendingFromRows = queueRead.details ? (details?.pending?.length ?? 0) : (preservedDetails ? preservedDetails.pending.length : null);
  const failedFromRows = queueRead.details ? (details?.failed?.length ?? 0) : (preservedDetails ? preservedDetails.failed.length : null);
  // Never under-report: if the summary count and the detail rows disagree, show
  // the larger known value and keep the rows visible.
  const combineCount = (fromStatus, fromRows) => {
    const values = [fromStatus, fromRows].filter((value) => value !== null);
    return values.length ? Math.max(...values) : null;
  };
  const pending = combineCount(pendingFromStatus, pendingFromRows);
  const failed = combineCount(failedFromStatus, failedFromRows);
  const online = queueRead.status ? status?.isOnline !== false : null;
  // "Operation queue is clear" requires the summary counts and the detail rows
  // to independently agree that nothing is outstanding. If they disagree, keep
  // the known rows and show that confirmation is pending.
  const statusSaysEmpty = queueRead.status && pendingFromStatus === 0 && failedFromStatus === 0;
  const rowsSayEmpty = queueRead.details && pendingFromRows === 0 && failedFromRows === 0;
  const queueEmptyConfirmed = queueVerified && statusSaysEmpty && rowsSayEmpty && unsyncedVoids.length === 0;
  const queueConfirmationPending = queueRead.loaded && queueVerified && statusSaysEmpty !== rowsSayEmpty;
  const queueAttentionCount = queueUnavailable ? '—' : (pending ?? 0) + (failed ?? 0);
  const queueReadDetail = queueRead.details ? '' : ' Last known value; the queue read could not be verified this refresh.';
  const queueConfirmDetail = queueConfirmationPending ? ' Confirmation pending: the sync summary and the queue details disagree.' : '';

  // W06 notice center (page mount): grouped saved issues + still-open
  // local payment operations, through the existing verified reads above.
  // The sync effect runs once per producer-list change (signature guard),
  // so notice counts track loads, not renders. Payment notices settle
  // only when this load verified the open-intents journal details.
  const noticeScope = useMemo(() => {
    const scopeSettings = /** @type {({lodge_id?:unknown,business_id?:unknown,id?:unknown,outlet_id?:unknown}|null|undefined)} */ (settings);
    return {
      businessId: String(scopeSettings?.lodge_id || scopeSettings?.business_id || scopeSettings?.id || ''),
      outletId: String(scopeSettings?.outlet_id || ''),
    };
  }, [settings]);
  const noticeInputs = useMemo(() => noticeInputsFromSignals({
    collapsedIssues,
    pendingOperations: localBar ? (preservedDetails?.pending || []) : [],
    scope: noticeScope,
  }), [collapsedIssues, localBar, noticeScope, preservedDetails]);
  const [noticeState, setNoticeState] = useState(() => createNoticeState());
  const noticeSignatureRef = useRef('');
  const moneyJournalVerified = localBar && queueRead.details;
  useEffect(() => {
    const signature = noticeInputSignature(noticeInputs);
    if (signature === noticeSignatureRef.current) return;
    noticeSignatureRef.current = signature;
    setNoticeState((previous) => reconcileNotices(previous, noticeInputs, Date.now(), { moneyJournalVerified }).state);
  }, [moneyJournalVerified, noticeInputs]);

  const cards = useMemo(
    () => localBar ? [
      { label: 'Local journal', value: pending === null ? 'Unknown' : pending ? 'Unsettled work' : 'Clear', icon: Database, tone: pending === null ? 'neutral' : pending ? 'warning' : 'success', detail: pending === null ? 'Local operations could not be checked; saved work is preserved.' : pending ? `Unsettled local operations on this Bar.${queueReadDetail}` : `No unsettled local operations.${queueReadDetail}` },
      { label: 'Unsettled local operations', value: pending === null ? 'Unknown' : pending, icon: Database, tone: pending === null ? 'neutral' : pending ? 'warning' : 'success', detail: pending === null ? 'Pending operations could not be verified; saved work is preserved.' : pending ? `Saved operations are awaiting confirmation.${queueReadDetail}${queueConfirmDetail}` : `No queued work is waiting.${queueReadDetail}` },
      { label: 'Local failures', value: '—', icon: AlertTriangle, tone: 'neutral', detail: 'Failed local work stays visible as unsettled operations; nothing is cleared from here.' },
      { label: 'Cloud Sync (reporting)', value: 'Separate', icon: Server, tone: 'neutral', detail: 'Reporting sync is configured and checked in Reporting setup, not here.' },
    ] : [
      { label: 'Connection', value: online === null ? 'Unknown' : online ? 'Online' : 'Offline', icon: online === false ? CloudOff : Wifi, tone: online === null ? 'neutral' : online ? 'success' : 'danger', detail: online === null ? 'Connection state could not be verified from the sync read.' : online ? 'Server-backed work is available.' : 'Approved offline contracts remain available.' },
      { label: 'Waiting to sync', value: pending === null ? 'Unknown' : pending, icon: Database, tone: pending === null ? 'neutral' : pending ? 'warning' : 'success', detail: pending === null ? 'Pending operations could not be verified; saved work is preserved.' : pending ? `Saved operations are awaiting confirmation.${queueReadDetail}${queueConfirmDetail}` : `No queued work is waiting.${queueReadDetail}` },
      { label: 'Needs attention', value: failed === null ? 'Unknown' : failed, icon: AlertTriangle, tone: failed === null ? 'neutral' : failed ? 'danger' : 'success', detail: failed === null ? 'Failed operations could not be verified; saved work is preserved.' : failed ? `Failed operations require manager review.${queueReadDetail}${queueConfirmDetail}` : `No failed operations detected.${queueReadDetail}` },
      { label: 'Last confirmed sync', value: queueRead.status ? (status?.lastSuccessfulSyncAt ? new Date(status.lastSuccessfulSyncAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Not yet') : 'Unknown', icon: Server, tone: 'neutral', detail: queueRead.status ? 'Most recent server-confirmed sync on this computer.' : 'The last confirmed sync time could not be verified.' },
    ],
    [failed, localBar, online, pending, queueConfirmDetail, queueRead.status, queueReadDetail, status],
  );

  const openChecklist = [
    ['float', 'Shift opened with the float counted'],
    ['paper', 'Paper inside the printer (open it and look)'],
    ['receipt', 'Test receipt printed and readable'],
    ['drawer', 'Drawer kicks open (Test drawer below)'],
    ['screen', 'Guest screen on, on its pinned monitor'],
    ['machine', 'Card machine on, charged, paper inside'],
    ['scanner', 'Scanner verified (skip if you never scan)'],
  ];
  const closeChecklist = [
    ['tabs', 'All tabs settled — no open tabs left'],
    ['cash', 'Cash counted and submitted for review'],
    ['settle', 'Card machine settled (end-of-day on the machine)'],
    ['compare', 'Card compare done below — machine and report agree'],
    ['charger', 'Portable card machine back on its charger'],
    ['signout', 'Till signed out, guest screen left tidy'],
  ];
  const parseComparisonCents = (/** @type {unknown} */ value) => {
    const source = String(value ?? '').trim();
    if (!source || !/^-?(0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(source)) return null;
    const negative = source.startsWith('-');
    const unsigned = negative ? source.slice(1) : source;
    const [whole, fraction = ''] = unsigned.split('.');
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0') || '0');
    if (!Number.isSafeInteger(cents)) return null;
    return negative ? -cents : cents;
  };
  const machineTotalCents = localBarAuthority && !localDailyChecksReady
    ? null
    : parseComparisonCents(dailyChecks.cardMachineTotal);
  const scopedLocalCardTotalCents = localCardReportDateReady ? localCardTotalCents : null;
  const localCardTotalErrorIsCurrent = Boolean(localCardTotalError)
    && localCardTotalErrorScopeKey === localCardScopeKey;
  const tillTotalCents = localBarAuthority ? scopedLocalCardTotalCents : parseComparisonCents(dailyChecks.tillCardTotal);
  const cardCompareReady = machineTotalCents !== null && tillTotalCents !== null;
  const cardCompareDiffCents = cardCompareReady ? machineTotalCents - tillTotalCents : null;
  const formatComparisonMoney = (/** @type {number} */ cents) => `${cents < 0 ? '-' : ''}${(Math.abs(cents) / 100).toFixed(2)}`;
  const openDone = openChecklist.filter(([key]) => dailyChecks.open?.[key] === true).length;
  const closeDone = closeChecklist.filter(([key]) => dailyChecks.close?.[key] === true
    && (!localBarAuthority || key !== 'compare' || (cardCompareReady && cardCompareDiffCents === 0))).length;
  const localMachineTotalInvalid = localBarAuthority
    && String(dailyChecks.cardMachineTotal || '').trim() !== ''
    && machineTotalCents === null;

  const tabs = [
    ['sync', 'Sync & queue', Database, queueAttentionCount],
    ['issues', 'App issues', AlertTriangle, criticalErrors.length],
    ['devices', 'Devices & displays', Settings2, displays.length],
    ['checks', 'Daily checks', ClipboardCheck, (openChecklist.length - openDone) + (closeChecklist.length - closeDone)],
    ...(localBar ? [['recovery', 'Backups & recovery', Database, '']] : []),
    ...(canAudit ? [['audit', 'POS audit trail', ListChecks, audit.length]] : []),
  ];

  return (
    <div className="hpos-page-frame hpos-health-page">
      <HposPageHero
        eyebrow="Reliability & devices"
        title="System health"
        description={activeTab === 'recovery' ? undefined : (barOnly ? 'Keep bar sales sync, receipt hardware, displays and the operational audit trail visible from one control desk.' : 'Keep server sync, receipt hardware, customer-facing screens, and the local POS audit trail visible from one restaurant control desk.')}
        actions={activeTab === 'recovery' ? undefined : <HposButton icon={RefreshCw} className={loading ? 'is-loading' : ''} onClick={load} disabled={loading}>Refresh</HposButton>}
      />
      {error && <HposNotice tone="error">{error}</HposNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}
      {/* W06 consolidated notices: unresolved payments go to the till
          recovery surface; grouped saved issues go to the App issues tab.
          No dismiss — notices clear only when their producer verifies. */}
      <HposNoticeCenter
        state={noticeState}
        onAction={(noticeItem) => {
          if (noticeItem.severity === 'unresolved-money') navigate('/hpos/pos');
          else setActiveTab('issues');
        }}
      />

      <div className="hpos-control-tabs" role="tablist" aria-label="System health sections">
        {tabs.map(([id, label, Icon, count]) => (
          <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={activeTab === id ? 'is-active' : ''} onClick={() => setActiveTab(id)}>
            <Icon size={15} /> {label} <span>{count}</span>
          </button>
        ))}
      </div>

      {activeTab === 'recovery' && localBar && (
        <LocalBarRecoveryTab
          canManage={canAccessCapability(access, 'backup.manage')}
          navigate={navigate}
        />
      )}


      {activeTab === 'sync' && (
        <>
          {!loading && queueRead.loaded && !queueVerified && (
            <HposNotice tone="warning">
              {queueUnavailable
                ? 'The operation queue could not be verified. Saved operations are preserved and will retry; refresh before treating the queue as empty.'
                : 'Only part of the operation queue could be verified. Saved operations are preserved; refresh before relying on this list.'}
            </HposNotice>
          )}
          {!loading && queueConfirmationPending && (
            <HposNotice tone="warning">
              The sync summary and the queue details disagree about what is still outstanding. Known work is preserved and confirmation is pending — refresh or run Sync now before treating the queue as empty.
            </HposNotice>
          )}
          <section className="hpos-health-grid" aria-busy={loading}>
            {cards.map((card) => (
              <article key={card.label}>
                <div><span className={`hpos-health-icon is-${card.tone}`}><card.icon size={19} /></span><HposStatusBadge tone={card.tone}>{card.tone}</HposStatusBadge></div>
                <small>{card.label}</small><strong>{loading ? '—' : card.value}</strong><p>{card.detail}</p>
              </article>
            ))}
          </section>
          <section className="hpos-sync-desk">
            <div className="hpos-section-heading">
              <span><Database size={18} /></span>
              <div><h2>Operation queue</h2><p>{localBar ? 'Unsettled operations on this Bar. Retrying replays the exact saved operation under its original identifier; local work is never cleared from here.' : 'Retries keep the original operation identifiers and payloads. Clearing stops retries and records the item for manager review.'}</p></div>
              {(canSync || localBar) && <HposButton tone="primary" icon={RefreshCw} onClick={runNow} disabled={running}>{running ? 'Working…' : localBar ? 'Check local operations' : 'Sync now'}</HposButton>}
            </div>
            {(details?.failed || []).length > 0 && (
              <div className="hpos-sync-list">
                <header><strong>Failed operations</strong>{canSync && <span className="hpos-sync-header-actions"><HposButton onClick={() => retryFailed()} disabled={running}>Retry all failed</HposButton>{!localBar && <HposButton onClick={() => clearFailedItems()} disabled={running}>Clear all failed</HposButton>}</span>}</header>
                {(details.failed || []).map((row) => (
                  <article key={queueId(row) || JSON.stringify(row)}>
                    <span className="hpos-health-icon is-danger"><AlertTriangle size={17} /></span>
                    <div><strong>{String(row.table || row.type || 'Operation').replaceAll('_', ' ')}</strong><p>{row.displayError || row.lastError || 'This operation did not sync.'}</p><small>{row.isFinancial ? 'Financial operation · preserve for review' : row.dependencyLabel || 'Operational item'}</small></div>
                    {row.isFinancial && <HposStatusBadge tone="danger">Financial</HposStatusBadge>}
                    {canSync && <span className="hpos-sync-row-actions"><HposButton onClick={() => retryFailed(row)} disabled={running}>Retry</HposButton>{!localBar && <HposButton onClick={() => clearFailedItems(row)} disabled={running}>Clear</HposButton>}</span>}
                  </article>
                ))}
              </div>
            )}
            {(details?.pending || []).length > 0 && (
              <div className="hpos-sync-list is-pending">
                <header><strong>Waiting for confirmation</strong><HposStatusBadge tone="warning">{(details?.pending || []).length} pending</HposStatusBadge></header>
                {(/** @type {HposSyncDetailsExpected} */ (details).pending || []).slice(0, 20).map((row) => (
                  <article key={queueId(row) || JSON.stringify(row)}>
                    <span className="hpos-health-icon is-warning"><RefreshCw size={17} /></span>
                    <div><strong>{String(row.table || row.type || 'Operation').replaceAll('_', ' ')}</strong><p>{row.dependencyLabel || 'Waiting for the next successful sync.'}</p></div>
                    {row.isFinancial && <HposStatusBadge tone="warning">Financial</HposStatusBadge>}
                    {localBar && (canSync || canManagePos) && <span className="hpos-sync-row-actions"><HposButton onClick={() => retryFailed(row)} disabled={running}>Retry</HposButton></span>}
                  </article>
                ))}
              </div>
            )}
            {unsyncedVoids.length > 0 && (
              <div className="hpos-sync-list">
                <header><strong>Void records awaiting confirmation</strong><HposStatusBadge tone="danger">{unsyncedVoids.length} unconfirmed</HposStatusBadge></header>
                {unsyncedVoids.map((row) => (
                  <article key={row?.id || JSON.stringify(row)}>
                    <span className="hpos-health-icon is-danger"><AlertTriangle size={17} /></span>
                    <div><strong>Void order {String(row?.order_id || '').slice(0, 8) || 'unknown'}</strong><p>{row?.reason || 'No reason recorded.'}</p><small>Financial record · {row?._sync_error || (row?._sync_state === 'pending' ? 'never sent — its queue entry is gone' : 'needs manager review')} · {issueTime(row?.created_at)}</small></div>
                    <HposStatusBadge tone="danger">Financial</HposStatusBadge>
                    {canSync && <span className="hpos-sync-row-actions"><HposButton onClick={() => discardVoidRecord(/** @type {PosHealthRowProjection} */ (row))} disabled={running}>Discard</HposButton></span>}
                  </article>
                ))}
              </div>
            )}
            {!loading && queueEmptyConfirmed && (
              <HposEmptyState icon={CheckCircle2} title="Operation queue is clear" description="No pending or failed operations are waiting on this computer." />
            )}
          </section>
          {!localBar && <section className="hpos-sync-desk" aria-label="Other tills on this network">
            <div className="hpos-section-heading">
              <span><Wifi size={18} /></span>
              <div><h2>Other tills on this network</h2><p>Nearby Bar tills share unsent sales, stock receipts, tabs, shifts, menu changes and counts directly — same Local Mesh as the lodge app. The server still confirms every sale. Staff sign-ins stay on their own till: everyone signs in on each till before going offline.</p></div>
              {canSync && <span className="hpos-sync-header-actions"><HposButton onClick={() => meshAction('refresh')} disabled={meshBusy || running}>{meshBusy ? 'Searching…' : 'Search again'}</HposButton></span>}
            </div>
            <div className="hpos-health-grid">
              <article><div><HposStatusBadge tone={mesh?.running ? 'success' : 'warning'}>{mesh?.running ? 'running' : 'off'}</HposStatusBadge></div><small>This till</small><strong>{mesh?.running ? 'Listening' : mesh?.lastError || 'Not started'}</strong><p>Port {mesh?.httpPort || '…'}</p></article>
              <article><div><HposStatusBadge tone={Number(mesh?.peerCount || 0) > 0 ? 'success' : 'neutral'}>{Number(mesh?.peerCount || 0) > 0 ? 'linked' : 'alone'}</HposStatusBadge></div><small>Nearby tills</small><strong>{Number(mesh?.peerCount || 0)}</strong><p>{Number(mesh?.peerCount || 0) > 0 ? 'Sales and counts flow between tills.' : 'No other till found yet.'}</p></article>
              <article><div><HposStatusBadge tone="neutral">info</HposStatusBadge></div><small>Last share</small><strong>{mesh?.lastQueueMergeAt ? new Date(mesh.lastQueueMergeAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Not yet'}</strong><p>{Number(mesh?.lastQueueRepair?.importedCount || 0)} operation{Number(mesh?.lastQueueRepair?.importedCount || 0) === 1 ? '' : 's'} taken in last pass</p></article>
              <article><div><HposStatusBadge tone={(mesh?.activeLocks || []).filter((lock) => (/** @type {HposMeshLockReadView} */ (lock))?.resourceKind === 'pos-tab').length > 0 ? 'warning' : 'neutral'}>holds</HposStatusBadge></div><small>Tab holds</small><strong>{(mesh?.activeLocks || []).filter((lock) => (/** @type {HposMeshLockReadView} */ (lock))?.resourceKind === 'pos-tab').length}</strong><p>Tabs being settled right now</p></article>
            </div>
            {(mesh?.activeLocks || []).filter((lock) => (/** @type {HposMeshLockReadView} */ (lock))?.resourceKind === 'pos-tab').length > 0 && (
              <div className="hpos-sync-list is-pending">
                {(/** @type {HposMeshSnapshotExpected} */ (mesh).activeLocks || []).filter((lock) => (/** @type {HposMeshLockReadView} */ (lock))?.resourceKind === 'pos-tab').map((lock) => (
                  <article key={/** @type {string|number} */ ((/** @type {HposMeshLockReadView} */ (lock))?.lockId)}>
                    <span className="hpos-health-icon is-warning"><AlertTriangle size={17} /></span>
                    <div><strong>Tab settling{(/** @type {HposMeshLockReadView} */ (lock))?.operator ? ` by ${(/** @type {HposMeshLockReadView} */ (lock)).operator}` : ' on the other till'}</strong><p>Wait a moment, then check Open tabs.</p></div>
                  </article>
                ))}
              </div>
            )}
            {Array.isArray(mesh?.warnings) && mesh.warnings.length > 0 && (
              <div className="hpos-sync-list is-pending">
                {mesh.warnings.slice(0, 3).map((warning, index) => (
                  <article key={`${warning}-${index}`}>
                    <span className="hpos-health-icon is-warning"><Wifi size={17} /></span>
                    <div><strong>Network note</strong><p>{warning}</p></div>
                  </article>
                ))}
              </div>
            )}
            {Array.isArray(mesh?.peers) && mesh.peers.length > 0 && (
              <div className="hpos-display-list" aria-label="Connected tills">
                {mesh.peers.slice(0, 6).map((rawPeer) => {
                  const peer = /** @type {HposMeshPeerReadView} */ (rawPeer);
                  return <article key={/** @type {string|number} */ (peer.nodeId)}>
                    <div><strong>Till ···{String(peer.nodeId || '').slice(-4) || '?'}</strong><span>{/** @type {string} */ (peer.address)}{peer.manual ? ' · added by hand' : ''} · seen {peer.lastSeenAt ? new Date(/** @type {string} */ (peer.lastSeenAt)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'just now'}</span></div>
                  </article>
                })}
              </div>
            )}
            {mesh?.lastTeamSync?.at && (
              <p className="hpos-help-text">Team state (who is in shift, drawer cash, cash-ups) shared {new Date(mesh.lastTeamSync.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} — sign-ins themselves stay on their own till.</p>
            )}
            {canSync && (
              <div className="hpos-form-grid" aria-label="Add a nearby till by address">
                <label className="is-wide">Other till’s address<input value={peerAddress} onChange={(event) => setPeerAddress(event.target.value)} placeholder="Example: 192.168.1.20" inputMode="numeric" /></label>
                <label>Port (optional)<input value={peerPort} onChange={(event) => setPeerPort(event.target.value.replace(/[^0-9]/g, '').slice(0, 5))} placeholder="Blank = automatic" inputMode="numeric" /></label>
              </div>
            )}
            {canSync && <div className="hpos-device-actions"><HposButton tone="primary" onClick={() => meshAction('connect')} disabled={meshBusy || running}>Connect till</HposButton></div>}
          </section>}
          <section className="hpos-health-guidance"><CheckCircle2 size={20} /><div><h2>Financial truth stays server-authoritative</h2><p>Pending work remains visibly queued. A retry reuses the existing operation identifier; this screen never invents a replacement payment, order, or stock movement.</p></div></section>
        </>
      )}

      {activeTab === 'issues' && (
        <>
          <section className="hpos-sync-desk">
            <div className="hpos-section-heading">
              <span><AlertTriangle size={18} /></span>
              <div><h2>Important app issues</h2><p>Saved desktop issues, the same list the top-right warning pill counts.</p></div>
              {canClearIssues && criticalErrors.length > 0 && <HposButton onClick={clearIssues} disabled={running}>Clear saved issues</HposButton>}
            </div>
            {criticalErrors.length === 0 ? (
              <HposEmptyState icon={CheckCircle2} title="No saved app issues" description="No important desktop issues were found recently." />
            ) : (
              <>
              <div className="hpos-sync-list">
                {visibleIssues.map((group) => {
                  const entry = /** @type {PosHealthRowProjection} */ (group.primary || {});
                  return (
                  <article key={group.key}>
                    <span className={`hpos-health-icon is-${issueTone(entry)}`}><AlertTriangle size={17} /></span>
                    <div>
                      <strong>{issueLabel(entry)}</strong>
                      <p>{entry.message || 'No message recorded.'}</p>
                      <small>{issueTime(entry.at)}{group.count > 1 ? ` · same issue seen ${group.count} times · first seen ${issueTime(group.firstSeen)} · last verified ${issueTime(group.lastSeen)}` : ''}</small>
                      {entry.details && typeof entry.details === 'object' && Object.keys(entry.details).length > 0 && (
                        <details className="hpos-issue-details">
                          <summary>Show context</summary>
                          <pre>{JSON.stringify(entry.details, null, 2)}</pre>
                        </details>
                      )}
                      {group.severity !== 'danger' && <HposButton onClick={() => setDeferredIssueKeys((current) => new Set(current).add(group.key))}>Defer to owner review</HposButton>}
                    </div>
                    <HposStatusBadge tone={issueTone(entry)}>{issueTone(entry) === 'danger' ? 'Error' : 'Note'}</HposStatusBadge>
                  </article>
                  );
                })}
              </div>
              {deferredIssues.length > 0 && (
                <p className="hpos-help-text">{deferredIssues.length} noncritical issue{deferredIssues.length === 1 ? '' : 's'} deferred to owner review for this session. <button type="button" className="hpos-secondary-action" onClick={() => setDeferredIssueKeys(new Set())}>Show again</button></p>
              )}
              </>
            )}
          </section>
          <section className="hpos-sync-desk">
            <div className="hpos-section-heading">
              <span><AlertTriangle size={18} /></span>
              <div><h2>Something is wrong — get help</h2><p>One tap sends your device summary to support. Never type PINs, passwords, or card numbers.</p></div>
              <HposButton tone="primary" onClick={sendHelpRequest} disabled={helpBusy || running}>{helpBusy ? 'Sending…' : 'Send problem to support'}</HposButton>
            </div>
          </section>
          <section className="hpos-sync-desk">
            <div className="hpos-section-heading">
              <span><AlertTriangle size={18} /></span>
              <div><h2>Recent crashes</h2><p>Saved crashes recorded for this business. Older computer history is kept separately and is not attributed to this bar.</p></div>
            </div>
            {rendererErrors.length === 0 ? (
              <HposEmptyState icon={CheckCircle2} title="No recent crashes" description="No crashes have been recorded for this business." />
            ) : (
              <div className="hpos-sync-list">
                {rendererErrors.map((entry, index) => (
                  <article key={entry.id || `${entry.at || 'crash'}-${index}`}>
                    <span className="hpos-health-icon is-danger"><AlertTriangle size={17} /></span>
                    <div>
                      <strong>{entry.message || 'Unknown app issue'}</strong>
                      <small>{issueTime(entry.at)}</small>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {activeTab === 'devices' && localBarAuthority && (
        <div className="hpos-device-layout hpos-local-devices">
          <section className="hpos-device-panel is-wide" aria-label="Local device settings">
            <div className="hpos-section-heading"><span><Settings2 size={18} /></span><div><h2>Devices</h2><p>Preferences apply to this POS computer and are saved on this Bar.</p></div></div>
            {canManageDevices && <div className="hpos-device-actions"><HposButton icon={RefreshCw} onClick={() => void findLocalDevices()} disabled={deviceDiscovery === 'checking'}>{deviceDiscovery === 'checking' ? 'Finding devices…' : 'Find devices'}</HposButton></div>}
            {deviceDiscovery === 'partial' && <p role="status">Some device names could not be checked. Reconnect the device and try Find devices.</p>}
            {deviceDiscovery === 'checked' && <p role="status">Device names refreshed. Physical operation still needs an on-site check.</p>}
            {devicePendingState === 'checking' && <p role="status">Checking saved device changes…</p>}
            {devicePendingState === 'unavailable' && <div role="status"><p>Device change status could not be verified. Refresh before saving.</p><HposButton onClick={() => void refreshDevicePending()}>Refresh status</HposButton></div>}
            {pendingDevicePreferenceSave && <div className="hpos-health-guidance" role="status"><AlertTriangle size={18}/><div><strong>A saved device change needs recovery</strong><p>Retry the original request to confirm its outcome.</p><HposButton tone="primary" onClick={recoverDevicePreferenceSave} disabled={running || !canManageDevices}>Recover saved device change</HposButton></div></div>}
            {!canManageDevices && <p className="hpos-help-text">Device changes require settings management access.</p>}
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><Printer size={18}/></span><div><h2>Receipt printer</h2><p>Preview the layout here. Physical printing requires an on-site check.</p></div></div>
            <div className="hpos-form-grid">
              <label>Printer name<input value={hardware.receipt_printer_name || ''} list="local-printer-names" disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, receipt_printer_name: e.target.value })} placeholder="System default"/></label>
              <datalist id="local-printer-names">{printerNames.map(name => <option key={name} value={name}/>)}</datalist>
              <label>Paper width<select value={hardware.receipt_paper_width || '80mm'} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, receipt_paper_width: e.target.value })}><option value="80mm">80 mm</option><option value="58mm">58 mm</option></select></label>
              <label>Print method<select value={hardware.receipt_print_mode || 'windows'} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, receipt_print_mode: e.target.value })}><option value="windows">Windows printer</option><option value="escpos">Direct ESC/POS</option></select></label>
              {hardware.receipt_print_mode === 'escpos' && <><label>Connection<select value={hardware.escpos_connection_type || 'network'} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, escpos_connection_type: e.target.value })}><option value="network">Network</option><option value="share">Windows share</option><option value="serial">Serial</option><option value="path">Device path</option></select></label><label>Host<input value={hardware.escpos_network_host || ''} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, escpos_network_host: e.target.value })}/></label><label>Port<input type="number" min="1" max="65535" value={hardware.escpos_network_port || 9100} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, escpos_network_port: Number(e.target.value) })}/></label><label>Device path or share<input value={hardware.escpos_printer_path || ''} disabled={!canManageDevices} onChange={(e) => setHardware({ ...hardware, escpos_printer_path: e.target.value })}/></label></>}
            </div>
            {!hardware.receipt_printer_name && suggestedReceiptPrinter && canManageDevices && <button type="button" className="hpos-secondary-action" onClick={() => setHardware(current => ({ ...current, receipt_printer_name: suggestedReceiptPrinter }))}>Use {suggestedReceiptPrinter}</button>}
            <div className="hpos-device-actions"><HposButton icon={Printer} onClick={() => void runLocalDeviceTest('receipt-preview', hardware.receipt_paper_width)} disabled={!canManageDevices || running}>Preview receipt</HposButton></div>
            {localReceiptPreview.length > 0 && <pre className="hpos-code-sample" aria-label="Receipt layout preview">{localReceiptPreview.join('\n')}</pre>}
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><ScanLine size={18}/></span><div><h2>Scanner</h2><p>Check keyboard input with a real label. The barcode stays in this session.</p></div></div>
            <div className="hpos-device-toggles"><label><input type="checkbox" disabled={!canManageDevices} checked={hardware.barcode_scanner_enabled !== false} onChange={(e) => setHardware({ ...hardware, barcode_scanner_enabled: e.target.checked })}/><span><strong>Scanner enabled</strong></span></label></div>
            <details><summary>Input settings</summary><div className="hpos-form-grid">
              <label>Minimum length<input type="number" min="1" max="128" disabled={!canManageDevices} value={hardware.barcode_scanner_min_length ?? 4} onChange={(e) => setHardware({ ...hardware, barcode_scanner_min_length: Number(e.target.value) })}/></label>
              <label>Maximum length<input type="number" min="1" max="128" disabled={!canManageDevices} value={hardware.barcode_scanner_max_length ?? 128} onChange={(e) => setHardware({ ...hardware, barcode_scanner_max_length: Number(e.target.value) })}/></label>
              <label>Terminator<select disabled={!canManageDevices} value={hardware.barcode_scanner_accept_enter !== false ? hardware.barcode_scanner_accept_tab !== false ? 'both' : 'enter' : 'tab'} onChange={(e) => setHardware({ ...hardware, barcode_scanner_accept_enter: e.target.value !== 'tab', barcode_scanner_accept_tab: e.target.value !== 'enter' })}><option value="both">Enter or Tab</option><option value="enter">Enter</option><option value="tab">Tab</option></select></label>
              <label>Prefix<input maxLength={16} disabled={!canManageDevices} value={hardware.barcode_scanner_prefix || ''} onChange={(e) => setHardware({ ...hardware, barcode_scanner_prefix: e.target.value })}/></label>
              <label>Suffix<input maxLength={16} disabled={!canManageDevices} value={hardware.barcode_scanner_suffix || ''} onChange={(e) => setHardware({ ...hardware, barcode_scanner_suffix: e.target.value })}/></label>
            </div></details>
            <p role="status">{scannerVerifying ? 'Waiting for a scan…' : pendingScannerVerification ? `Captured ${pendingScannerVerification.characterCount} characters · ${pendingScannerVerification.terminator || 'idle'} terminator` : localScannerChecked ? 'Keyboard input confirmed this session.' : 'Input not checked this session.'}</p>
            <div className="hpos-device-actions">
              {!scannerVerifying && !pendingScannerVerification && <HposButton onClick={() => { setError(''); setNotice('Scan one barcode now.'); setScannerCaptureCount(0); setScannerVerifying(true); }} disabled={!canManageDevices || hardware.barcode_scanner_enabled === false}>Check scanner input</HposButton>}
              {scannerVerifying && <HposButton onClick={() => { setScannerVerifying(false); setScannerCaptureCount(0); }}>Cancel</HposButton>}
              {pendingScannerVerification && <><HposButton onClick={confirmScannerVerification} disabled={!canManageDevices}>Confirm input</HposButton><HposButton onClick={() => setPendingScannerVerification(null)}>Discard</HposButton></>}
            </div>
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><Database size={18}/></span><div><h2>Cash drawer</h2><p>Confirm the physical drawer on site. No drawer action is sent from this screen.</p></div></div>
            <div className="hpos-device-toggles">
              <label><input type="checkbox" disabled={!canManageDevices} checked={hardware.cash_drawer_manual === true} onChange={(e) => setHardware({ ...hardware, cash_drawer_manual: e.target.checked })}/><span><strong>Manual drawer</strong></span></label>
              {hardware.cash_drawer_manual !== true && <label><input type="checkbox" disabled={!canManageDevices} checked={hardware.cash_drawer_enabled === true} onChange={(e) => setHardware({ ...hardware, cash_drawer_enabled: e.target.checked })}/><span><strong>Drawer connected to printer</strong></span></label>}
            </div>
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><CreditCard size={18}/></span><div><h2>Card terminal</h2><p>Manual confirmation</p></div></div>
            <p className="hpos-help-text">Use the bank terminal separately and record its approved result in Sell. No charge is sent from this screen.</p>
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><Monitor size={18}/></span><div><h2>Displays</h2><p>Choose a detected monitor, save, then reopen pinned displays.</p></div></div>
            {displays.length === 0 ? <p>No displays detected. Connect a monitor and refresh.</p> : displays.map(display => <div key={display.id} className="hpos-device-actions"><span>{display.label || `Display ${display.id}`}</span><HposButton onClick={() => void runLocalDeviceTest('identify-display', display.id)} disabled={!canManageDevices || running}>Identify</HposButton></div>)}
            <div className="hpos-form-grid">{pinnedKinds.map(kind => {
              const field = pinFieldForKind(kind)
              return <label key={kind}>{pinnedName(kind)} monitor<select disabled={!canManageDevices} value={String(hardware[field] || '')} onChange={(e) => setHardware({ ...hardware, [field]: e.target.value })}><option value="">Not pinned</option>{Boolean(hardware[field]) && !displayIds.has(String(hardware[field])) && <option value={String(hardware[field])}>Saved monitor not detected</option>}{displays.map(display => <option key={display.id} value={display.id}>{display.label || `Display ${display.id}`}</option>)}</select></label>
            })}</div>
            <div className="hpos-device-actions"><HposButton onClick={reopenPinnedDisplays} disabled={!canManageDevices || running}>Reopen pinned</HposButton></div>
          </section>
          {canManageDevices && <div className="hpos-device-actions"><HposButton tone="primary" onClick={saveHardware} disabled={running || devicePendingState !== 'clear'}>Save device settings</HposButton></div>}
        </div>
      )}
      {activeTab === 'devices' && !localBarAuthority && (
        <div className="hpos-device-layout">
          <section className="hpos-device-panel is-wide" aria-label="Device readiness">
            <div className="hpos-section-heading"><span><Settings2 size={18} /></span><div><h2>Device readiness</h2><p>{localBarAuthority ? `Local device preferences are saved by outlet. Hardware discovery is computer-specific; physical checks remain pending. ${setupDoneCount} of ${setupSteps.length} steps confirmed.` : `Detected on this POS computer. Work the steps in order: ${setupDoneCount} of ${setupSteps.length} done${nextSetupStep ? `. Next: step ${nextSetupStep.step} — ${nextSetupStep.label}: ${nextSetupStep.hint}` : ' — every device is ready.'}`}</p></div>{canManagePos && <HposButton tone="primary" icon={RefreshCw} onClick={testAllDevices} disabled={localBarAuthority || running || testingAll}>{localBarAuthority ? 'On-site checks pending' : testingAll ? 'Testing…' : 'Test all devices'}</HposButton>}</div>
            {localBarAuthority && <p className="hpos-help-text">Local mode does not use cloud printer, scanner, drawer or card-terminal checks. Monitor and printer names below are detected only; no physical test or payment-terminal action is claimed.</p>}
            {localBarAuthority && pendingDevicePreferenceSave && <div className="hpos-health-guidance"><AlertTriangle size={18} /><div><strong>A saved device change needs recovery</strong><p>Retry the exact stored request so a lost reply cannot create a second change. Keep the page open until its outcome is confirmed.</p><HposButton tone="primary" onClick={recoverDevicePreferenceSave} disabled={running}>{running ? 'Resolving…' : 'Recover saved device change'}</HposButton></div></div>}
            <div className="hpos-health-grid">
              {deviceReadiness.map((item) => (
                <article key={item.label}>
                  <div><HposStatusBadge tone={item.tone}>{item.tone}</HposStatusBadge></div>
                  <small>{item.label}</small><strong>{item.value}</strong>
                </article>
              ))}
            </div>
            <ol className="hpos-setup-steps" aria-label="Device setup steps">
              {setupSteps.map((item) => (
                <li key={item.step} className={item.done ? 'is-done' : 'is-next'}>
                  <strong>{item.step}. {item.label}</strong><span>{item.done ? 'Ready' : item.hint}</span>
                </li>
              ))}
            </ol>
            <p className="hpos-help-text">What plugs in where: the receipt printer connects by USB or network; the cash drawer cable plugs into the receipt printer (not the PC); the scanner pairs as a USB/Bluetooth keyboard; the card machine works standalone in Manual mode.</p>
            {canManagePos && !localBarAuthority && <div className="hpos-device-actions"><HposButton onClick={runMorningCheck} disabled={checkingMorning || running}>{checkingMorning ? 'Checking…' : 'Run morning check'}</HposButton></div>}
            {morningCheck && (
              <ul className="hpos-setup-steps" aria-label="Morning check results">
                {morningCheck.map((row) => (
                  <li key={row.label} className={row.ok ? 'is-done' : 'is-next'}>
                    <strong>{row.ok ? '✓' : '✗'} {row.label}</strong><span>{row.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            <details>
              <summary>First day with the till? Read this</summary>
              <div className="hpos-form-grid">
                <p className="hpos-help-text">{localBarAuthority ? 'Save printer, drawer, scanner and display preferences for this POS computer. The existing Reopen pinned control opens saved displays. Local receipt output is routed through the authenticated local service. Confirm the saved printer here; physical printer, scanner and drawer checks still need on-site qualification. Startup auto-open and card-terminal integration are not available in local mode.' : '1. Plug the printer into the PC (USB) or the bar WiFi, then pick it in the printer panel and Save. 2. Plug the drawer cable into the back of the printer, tick Cash drawer connected, Save, then Test drawer. 3. Plug the scanner in, press Verify scanner input, and scan any product. 4. Connect the second monitor, pin the Customer display to it, and tick Open on startup. 5. The card machine needs nothing — Manual mode works out of the box. Finish with Test all devices, then open the Daily checks tab and work the opening list.'}</p>
              </div>
            </details>
          </section>
          <section className="hpos-device-panel" aria-live="polite">
            <div className="hpos-section-heading"><span><ScanLine size={18} /></span><div><h2>Barcode scanner</h2><p>USB/Bluetooth scanners type like a keyboard — confirm with one real scan on this computer.</p></div></div>
            <div className="hpos-form-grid">
              <label><span>Scanner status</span><strong>{scannerVerifying ? `Waiting for scan${scannerCaptureCount ? ` · ${scannerCaptureCount} characters` : '…'}` : pendingScannerVerification ? 'Captured · confirmation required' : hardware.scanner_last_verified_at ? `Verified ${new Date(hardware.scanner_last_verified_at).toLocaleString('en-GB')}${scannerAgeDays !== null && scannerAgeDays > 30 ? ` · ${scannerAgeDays} days ago — re-verify` : ''}` : 'Not tested on this computer'}</strong></label>
              <label><span>Input framing</span><small>{hardware.barcode_scanner_accept_enter !== false ? 'Enter' : ''}{hardware.barcode_scanner_accept_enter !== false && hardware.barcode_scanner_accept_tab !== false ? ' or ' : ''}{hardware.barcode_scanner_accept_tab !== false ? 'Tab' : ''} terminator · idle completion supported</small></label>
            </div>
            <p className="hpos-help-text">{localBarAuthority ? 'Scanner framing preferences can be saved locally. A local audit-backed scanner verification action is not connected yet; no cloud verification is sent.' : 'Plug the scanner in as USB/Bluetooth keyboard mode. Click Verify, scan one real product label, and confirm the captured length and terminator. The audit stores only a one-way hash of the test barcode — never the barcode itself.'}</p>
            {canManagePos && <div className="hpos-form-grid" aria-label="Barcode scanner configuration">
              <label><span>Scanner enabled</span><input type="checkbox" checked={hardware.barcode_scanner_enabled !== false} onChange={(event) => setHardware({ ...hardware, barcode_scanner_enabled: event.target.checked })} /></label>
              <label><span>Minimum characters</span><input type="number" min="1" max="128" value={hardware.barcode_scanner_min_length ?? 4} onChange={(event) => setHardware({ ...hardware, barcode_scanner_min_length: Number(event.target.value) })} /></label>
              <label><span>Maximum characters</span><input type="number" min="1" max="128" value={hardware.barcode_scanner_max_length ?? 128} onChange={(event) => setHardware({ ...hardware, barcode_scanner_max_length: Number(event.target.value) })} /></label>
              <label><span>Terminator keys</span><select value={hardware.barcode_scanner_accept_enter !== false ? hardware.barcode_scanner_accept_tab !== false ? 'enter+tab' : 'enter' : 'tab'} onChange={(event) => { const value = event.target.value; setHardware({ ...hardware, barcode_scanner_accept_enter: value.includes('enter'), barcode_scanner_accept_tab: value.includes('tab') }); }}><option value="enter+tab">Enter or Tab</option><option value="enter">Enter only</option><option value="tab">Tab only</option></select></label>
            </div>}
            {canManagePos && (
              <details open={showAdvancedScanner} onToggle={(/** @type {import('react').SyntheticEvent<HTMLDetailsElement>} */ event) => setShowAdvancedScanner((/** @type {HTMLDetailsElement} */ (event.target)).open)}>
                <summary>Advanced scanner timing & framing</summary>
                <div className="hpos-form-grid" aria-label="Advanced barcode scanner settings">
                  <label><span>Inter-key limit (ms)</span><input type="number" min="10" max="1000" value={hardware.barcode_scanner_inter_key_ms ?? 120} onChange={(event) => setHardware({ ...hardware, barcode_scanner_inter_key_ms: Number(event.target.value) })} /></label>
                  <label><span>Idle completion (ms)</span><input type="number" min="50" max="2000" value={hardware.barcode_scanner_idle_complete_ms ?? 180} onChange={(event) => setHardware({ ...hardware, barcode_scanner_idle_complete_ms: Number(event.target.value) })} /></label>
                  <label><span>Prefix (optional)</span><input maxLength="16" value={hardware.barcode_scanner_prefix || ''} onChange={(event) => setHardware({ ...hardware, barcode_scanner_prefix: event.target.value })} placeholder="e.g. ]C1" /></label>
                  <label><span>Suffix (optional)</span><input maxLength="16" value={hardware.barcode_scanner_suffix || ''} onChange={(event) => setHardware({ ...hardware, barcode_scanner_suffix: event.target.value })} placeholder="Optional framing" /></label>
                </div>
                <p className="hpos-help-text">Only change timing if fast scans are missed or typing is mistaken for scans. Most scanners work with the defaults.</p>
              </details>
            )}
            {pendingScannerVerification && <div className="hpos-health-guidance"><ScanLine size={18} /><div><strong>Captured barcode: <code>{pendingScannerVerification.barcode}</code></strong><p>{pendingScannerVerification.characterCount} characters · {pendingScannerVerification.terminator || 'idle'} terminator{scanProductName ? ` · belongs to: ${scanProductName}` : ' · no product uses this barcode yet — add it in Products if needed'}</p></div></div>}
            <p className="hpos-help-text">Scan beeps follow the till sound switch (top bar, next to the date). A high double-beep means good, a low buzz means bad.</p>
            <div className="hpos-device-actions">
              <HposButton tone="primary" icon={ScanLine} onClick={() => { setError(''); setNotice('Scanner verification is listening. Scan one barcode now.'); setPendingScannerVerification(null); setScannerCaptureCount(0); setScannerVerifying(true); }} disabled={localBarAuthority || !canManagePos || scannerVerifying || hardware.barcode_scanner_enabled === false}>{localBarAuthority ? 'Local scanner check pending' : scannerVerifying ? 'Waiting for scan…' : 'Verify scanner input'}</HposButton>
              {pendingScannerVerification && <HposButton tone="primary" onClick={confirmScannerVerification} disabled={localBarAuthority}>Confirm captured barcode</HposButton>}
              {pendingScannerVerification && <HposButton onClick={() => { setPendingScannerVerification(null); setNotice('Captured barcode discarded.'); }}>Discard</HposButton>}
              {scannerVerifying && <HposButton onClick={() => { setScannerVerifying(false); setScannerCaptureCount(0); setNotice('Scanner verification cancelled.'); }}>Cancel</HposButton>}
            </div>
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><Printer size={18} /></span><div><h2>Receipt printer & cash drawer</h2><p>Settings apply to this POS computer. The drawer cable plugs into the receipt printer.</p></div></div>
            <div className="hpos-form-grid">
              <label className="is-wide">Windows printer name<input disabled={!canManagePos} value={hardware.receipt_printer_name || ''} onChange={(event) => setHardware({ ...hardware, receipt_printer_name: event.target.value })} placeholder="Leave blank to use the system default" list="hpos-printer-list" /></label>
              <datalist id="hpos-printer-list">
                {printerNames.map((name) => (<option key={name} value={name} />))}
              </datalist>
              <label>Print method<select disabled={!canManagePos} value={hardware.receipt_print_mode || 'windows'} onChange={(event) => setHardware({ ...hardware, receipt_print_mode: event.target.value })}><option value="windows">Windows printer</option><option value="escpos">Direct ESC/POS (network / till printer)</option></select></label>
              <label>Paper width<select disabled={!canManagePos} value={hardware.receipt_paper_width || '80mm'} onChange={(event) => setHardware({ ...hardware, receipt_paper_width: event.target.value })}><option value="80mm">80 mm</option><option value="58mm">58 mm</option></select></label>
            </div>
            {printers.length > 0 && (
              <p className="hpos-help-text">Detected printers on this PC: {printerNames.join(', ')}. {hardware.receipt_printer_name ? (savedPrinterMissing ? 'The saved name was not found — pick a detected printer, then Save.' : 'The saved printer matches this PC.') : 'Pick your receipt printer, then Save.'} {!hardware.receipt_printer_name && canManagePos && <button type="button" className="hpos-secondary-action" onClick={applyDetectedPrinter} disabled={running}>Use {printerNames[0]}</button>}</p>
            )}
            {printers.length === 0 && (
              <p className="hpos-help-text">No Windows printers detected yet. Connect or share the till printer, then press Refresh.</p>
            )}
            {hardware.receipt_print_mode === 'escpos' && (
              <div className="hpos-form-grid" aria-label="Direct ESC/POS target">
                <label>Connection<select disabled={!canManagePos} value={hardware.escpos_connection_type || 'network'} onChange={(event) => setHardware({ ...hardware, escpos_connection_type: event.target.value })}><option value="network">Network / IP</option><option value="share">Windows share</option><option value="serial">COM / LPT device</option><option value="path">Raw device path</option></select></label>
                <label>Printer IP or host<input disabled={!canManagePos} value={hardware.escpos_network_host || ''} onChange={(event) => setHardware({ ...hardware, escpos_network_host: event.target.value })} placeholder="e.g. 192.168.1.50" /></label>
                <label>Port<input disabled={!canManagePos} type="number" min="1" max="65535" value={hardware.escpos_network_port ?? 9100} onChange={(event) => setHardware({ ...hardware, escpos_network_port: Number(event.target.value) })} /></label>
                <label className="is-wide">Device path / share (optional)<input disabled={!canManagePos} value={hardware.escpos_printer_path || ''} onChange={(event) => setHardware({ ...hardware, escpos_printer_path: event.target.value })} placeholder="tcp://192.168.1.50:9100, COM3, or \\DESK\ReceiptPrinter" /></label>
                <label>Codepage<select disabled={!canManagePos} value={hardware.escpos_codepage || 'cp437'} onChange={(event) => setHardware({ ...hardware, escpos_codepage: event.target.value })}><option value="cp437">CP437</option><option value="cp850">CP850</option><option value="cp858">CP858</option></select></label>
                <label>Timeout (ms)<input disabled={!canManagePos} type="number" min="1500" max="60000" value={hardware.escpos_timeout_ms ?? 8000} onChange={(event) => setHardware({ ...hardware, escpos_timeout_ms: Number(event.target.value) })} /></label>
              </div>
            )}
            {hardware.receipt_print_mode === 'escpos' && !escposTargetConfigured && (
              <p className="hpos-help-text">Direct printing needs a target: enter the printer IP (or device path), then Save and Test receipt.</p>
            )}
            {hardware.receipt_print_mode === 'escpos' && canManagePos && !localBarAuthority && (
              <div className="hpos-device-actions">
                <HposButton onClick={scanNetwork} disabled={scanning || running}>{scanning ? 'Scanning the bar network…' : 'Find printers on the network'}</HposButton>
              </div>
            )}
            {scanResults && scanResults.length > 0 && (
              <div className="hpos-display-list" aria-label="Found network printers">
                {scanResults.map((found) => (
                  <article key={`${found.host}:${found.port}`}>
                    <div><strong>{found.host}:{found.port}</strong><span>Answered on the printer port — print a test before saving</span></div>
                    <div>{canManagePos && <HposButton tone="primary" onClick={() => applyScannedPrinter(found.host, found.port)}>Use this printer</HposButton>}</div>
                  </article>
                ))}
              </div>
            )}
            <div className="hpos-device-toggles">
              <label><input type="checkbox" disabled={!canManagePos} checked={hardware.auto_print_receipts === true} onChange={(event) => setHardware({ ...hardware, auto_print_receipts: event.target.checked })} /><span><strong>Auto-print receipts</strong><small>Print after the local service confirms the sale. Printing errors never repeat payment.</small></span></label>
              <label><input type="checkbox" disabled={!canManagePos} checked={hardware.receipt_cut_enabled !== false} onChange={(event) => setHardware({ ...hardware, receipt_cut_enabled: event.target.checked })} /><span><strong>Cut receipt paper</strong><small>Automatic cut, if the printer supports it.</small></span></label>
              <label><input type="checkbox" disabled={!canManagePos} checked={hardware.cash_drawer_enabled === true} onChange={(event) => setHardware({ ...hardware, cash_drawer_enabled: event.target.checked })} /><span><strong>Cash drawer connected</strong><small>Kicks via the receipt printer — set the printer above first.</small></span></label>
              <label><input type="checkbox" disabled={!canManagePos} checked={hardware.cash_drawer_manual === true} onChange={(event) => setHardware({ ...hardware, cash_drawer_manual: event.target.checked })} /><span><strong>Manual drawer (no printer)</strong><small>We open it with the key — no kick, no warnings. Money routines keep working.</small></span></label>
              {hardware.cash_drawer_manual !== true && <label><input type="checkbox" disabled={!canManagePos || localBarAuthority} checked={hardware.cash_drawer_open_on_cash === true} onChange={(event) => setHardware({ ...hardware, cash_drawer_open_on_cash: event.target.checked })} /><span><strong>Open on cash payment</strong><small>{localBarAuthority ? 'Automatic drawer kicks are not connected in local mode.' : 'Trigger only after cash is recorded.'}</small></span></label>}
            </div>
            {hardware.cash_drawer_manual === true && <p className="hpos-help-text">Manual drawer: the Till never attempts an electronic kick, so receipts always print cleanly and no warnings appear. Float, drops, paid-outs, and cash-ups work exactly as usual.</p>}
            {hardware.cash_drawer_enabled === true && hardware.cash_drawer_manual !== true && (
              <div className="hpos-form-grid" aria-label="Cash drawer detail">
                <label>Open timing<select disabled={!canManagePos} value={hardware.cash_drawer_open_timing || 'after_payment'} onChange={(event) => setHardware({ ...hardware, cash_drawer_open_timing: event.target.value })}><option value="after_payment">After payment</option><option value="before_receipt">Before receipt</option></select></label>
                <label>Drawer pin<select disabled={!canManagePos} value={hardware.cash_drawer_pin || '0'} onChange={(event) => setHardware({ ...hardware, cash_drawer_pin: event.target.value })}><option value="0">Pin 0 (usual)</option><option value="1">Pin 1</option></select></label>
                <label>Pulse on (ms)<input disabled={!canManagePos} type="number" min="10" max="2550" value={hardware.cash_drawer_pulse_on_ms ?? 50} onChange={(event) => setHardware({ ...hardware, cash_drawer_pulse_on_ms: Number(event.target.value) })} /></label>
                <label>Pulse off (ms)<input disabled={!canManagePos} type="number" min="10" max="2550" value={hardware.cash_drawer_pulse_off_ms ?? 250} onChange={(event) => setHardware({ ...hardware, cash_drawer_pulse_off_ms: Number(event.target.value) })} /></label>
              </div>
            )}
            {canManagePos && <div className="hpos-device-actions"><HposButton tone="primary" onClick={saveHardware} disabled={running}>Save device settings</HposButton><HposButton icon={Printer} onClick={() => testHardware('receipt')} disabled={localBarAuthority || running}>Test receipt</HposButton>{hardware.cash_drawer_manual !== true && <HposButton onClick={openCashDrawerTest} disabled={localBarAuthority || running}>Test drawer</HposButton>}</div>}
            {canCashup && hardware.cash_drawer_manual !== true && (
              <div className="hpos-form-grid" aria-label="Open drawer without a sale">
                <label className="is-wide">Open drawer without a sale (reason is recorded)<input value={drawerReason} onChange={(event) => setDrawerReason(event.target.value)} placeholder="e.g. change run, float top-up" maxLength={120} /></label>
              </div>
            )}
            {canCashup && hardware.cash_drawer_manual !== true && <div className="hpos-device-actions"><HposButton onClick={openDrawerNoSale} disabled={localBarAuthority || running}>Open drawer (no sale)</HposButton></div>}
            {localBarAuthority && <p className="hpos-help-text">Receipt printing uses the saved printer for this POS computer, or the operating system’s printer dialog when no printer is selected. Direct ESC/POS errors stay visible; the recorded sale is never sent again. Cash-drawer and physical printer tests remain disabled until on-site qualification.</p>}
            {!canCashup && <p className="hpos-help-text">Opening the drawer without a sale needs cash-up access — ask a manager.</p>}
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><CreditCard size={18} /></span><div><h2>Card machine (swipe terminal)</h2><p>Bank machines work in Manual mode with zero setup. Bridge mode sends the total at one tap.</p></div></div>
            <div className="hpos-form-grid">
              <label className="is-wide">Provider<input disabled={!canManagePos} value={hardware.payment_terminal_provider || ''} onChange={(event) => setHardware({ ...hardware, payment_terminal_provider: event.target.value })} placeholder="e.g. FNB, Stanbic, Absa, Yoco" list="hpos-terminal-providers" /></label>
              <datalist id="hpos-terminal-providers">
                {['FNB', 'Stanbic', 'Absa', 'Standard Chartered', 'Bank Gaborone', 'Yoco', 'DPO', 'Peach Payments'].map((name) => (<option key={name} value={name} />))}
              </datalist>
              <label>Terminal name<input disabled={!canManagePos} value={hardware.payment_terminal_name || ''} onChange={(event) => setHardware({ ...hardware, payment_terminal_name: event.target.value })} placeholder="Front bar terminal" /></label>
              <label>Mode<select disabled={!canManagePos || localBarAuthority} value={localBarAuthority ? 'manual' : terminalMode} onChange={(event) => setHardware({ ...hardware, payment_terminal_mode: event.target.value })}><option value="manual">Manual — charge on the machine</option>{!localBarAuthority && <><option value="local_bridge">Local device bridge</option><option value="provider_api">Provider API URL</option></>}</select></label>
            </div>
            {!localBarAuthority && terminalMode !== 'manual' && (
              <div className="hpos-form-grid" aria-label="Card terminal bridge">
                <label className="is-wide">Bridge / API URL<input disabled={!canManagePos} value={hardware.payment_terminal_bridge_url || ''} onChange={(event) => setHardware({ ...hardware, payment_terminal_bridge_url: event.target.value })} placeholder="http://127.0.0.1:8787/charge" /></label>
                <label>Timeout (ms)<input disabled={!canManagePos} type="number" min="1500" max="60000" value={hardware.payment_terminal_timeout_ms ?? 8000} onChange={(event) => setHardware({ ...hardware, payment_terminal_timeout_ms: Number(event.target.value) })} /></label>
              </div>
            )}
            <p className="hpos-help-text">{localBarAuthority ? 'Use the bank terminal separately and record its approved payment in the Till. Local card-terminal bridging is not connected; saved provider/name fields are for identification only.' : terminalMode === 'manual' ? 'Manual mode (recommended to start): type the amount into the bank machine, take the card as usual, then enter the approval code at the Till (optional). Works with every machine — no extra setup needed.' : terminalBridgeReady ? 'Bridge mode: the Till sends the sale total to the machine and fills the approval code automatically. Save first, then Test (sends a P1 test, never real money).' : 'If your bank installed till-integration software on this PC, choose a bridge mode and paste the address from the bank technician, then Save and Test. Otherwise stay in Manual mode.'}</p>
            <details>
              <summary>Bank technician? See exactly what the Till sends</summary>
              <div className="hpos-form-grid">
                <p className="hpos-help-text">The Till posts this message to the bridge address and waits for an approval answer. Any helper program that accepts it works — show this to the technician wiring the machine.</p>
                <pre className="hpos-code-sample">{`POST bridge address, body:
{
  "type": "sale",
  "provider": "Your bank",
  "terminal": "Front bar terminal",
  "amount": 250.00,
  "currency": "BWP",
  "reference": "POS-…",
  "request_id": "pos-…"
}

Reply expected:
{ "approved": true, "approval_code": "…", "reference": "…" }`}</pre>
              </div>
            </details>
            {canManagePos && <div className="hpos-device-actions"><HposButton tone="primary" onClick={saveHardware} disabled={running}>Save device settings</HposButton><HposButton icon={CreditCard} onClick={() => testHardware('payment-terminal')} disabled={localBarAuthority || running}>Test card terminal</HposButton></div>}
          </section>
          <section className="hpos-device-panel">
            <div className="hpos-section-heading"><span><Monitor size={18} /></span><div><h2>Customer & preparation displays</h2><p>{localBarAuthority ? 'Pin each screen to a monitor. Use Reopen pinned to open saved screens.' : 'Pin each screen to a monitor — the pin survives restarts and auto-open uses it.'}</p></div>{canManagePos && pinnedKinds.some((kind) => hardware[pinFieldForKind(kind)]) && <HposButton icon={Monitor} onClick={reopenPinnedDisplays} disabled={running}>Reopen pinned</HposButton>}</div>
            <div className="hpos-device-toggles">
              <label><input type="checkbox" disabled={!canManagePos} checked={hardware.customer_display_enabled === true} onChange={(event) => setHardware({ ...hardware, customer_display_enabled: event.target.checked })} /><span><strong>Customer display enabled</strong><small>Show the guest their basket and total.</small></span></label>
              <label><input type="checkbox" disabled={!canManagePos} checked={displayFullScreen} onChange={(event) => setDisplayFullScreen(event.target.checked)} /><span><strong>Open full screen</strong><small>Untick to open as a movable window.</small></span></label>
              <label><input type="checkbox" disabled={!canManagePos || localBarAuthority} checked={hardware.display_customer_auto_open === true} onChange={(event) => setHardware({ ...hardware, display_customer_auto_open: event.target.checked })} /><span><strong>Open customer display on startup</strong><small>{localBarAuthority ? 'Startup auto-open is not connected in local mode; use Reopen pinned.' : 'Reopens on its pinned screen. Save to keep.'}</small></span></label>
            </div>
            <div className="hpos-form-grid">
              <label className="is-wide">Welcome message on the guest screen<input disabled={!canManagePos} value={hardware.display_welcome_message || ''} onChange={(event) => setHardware({ ...hardware, display_welcome_message: event.target.value })} placeholder="e.g. Welcome to our bar — tonight: live music from 8pm" maxLength={140} /></label>
            </div>
            <div className="hpos-form-grid" aria-label="Pin screens to monitors">
              {pinnedKinds.map((kind) => {
                const field = pinFieldForKind(kind);
                const pinnedId = String(hardware[field] || '');
                const pinnedMissing = Boolean(pinnedId) && !displayIds.has(pinnedId);
                return (
                  <label key={kind}><span>{pinnedName(kind)} pinned to</span>
                    <select disabled={!canManagePos} value={pinnedId} onChange={(event) => pinDisplay(kind, event.target.value, displays.find((display) => String(display.id) === String(event.target.value))?.label)}>
                      <option value="">Not pinned — remembered screen</option>
                      {displays.map((display) => (
                        <option key={`${kind}-${display.id}`} value={display.id}>{display.label || `Display ${display.id}`}{display.isPrimary ? ' (Till screen)' : ' (guest screen candidate)'}</option>
                      ))}
                    </select>
                    {pinnedMissing && <small>Pinned screen not detected. Check the HDMI cable is pushed in at both ends and the screen is switched on — or pin another monitor.</small>}
                  </label>
                );
              })}
            </div>
            {displays.length === 0 ? <HposEmptyState icon={Monitor} title="No displays detected" description="Connect a monitor, then press Refresh above. With one screen the display opens as a window you can drag." /> : (
              <>
                <p className="hpos-help-text">{displays.length === 1 ? 'One screen detected: the customer display opens as a window on this screen. Connect a second monitor for a dedicated guest screen.' : `${displays.length} screens detected: pin the customer display to the guest-facing monitor and keep selling on the Till screen.`}</p>
                <div className="hpos-display-list">
                  {displays.map((display) => {
                    const pinnedFor = pinnedKinds.filter((kind) => String(hardware[pinFieldForKind(kind)] || '') === String(display.id));
                    return (
                      <article key={display.id}>
                        <div><strong>{display.label || `Display ${display.id}`}{pinnedFor.length > 0 ? ` · pinned: ${pinnedFor.map(pinnedName).join(', ')}` : ''}</strong><span>{display.isPrimary ? 'Primary · ' : ''}{display.bounds?.width || '—'} × {display.bounds?.height || '—'}</span></div>
                        <div><HposButton onClick={() => openDisplay('customer', display.id, displayFullScreen)}>Customer</HposButton>{!barOnly && <HposButton onClick={() => openDisplay('kitchen', display.id, displayFullScreen)}>Kitchen</HposButton>}<HposButton onClick={() => openDisplay('bar', display.id, displayFullScreen)}>Bar</HposButton></div>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
            {canManagePos && <div className="hpos-device-actions"><HposButton tone="primary" onClick={saveHardware} disabled={running}>Save device settings</HposButton></div>}
          </section>
        </div>
      )}

      {activeTab === 'checks' && (
        <div className="hpos-device-layout">
          <section className="hpos-device-panel" aria-label="Open the bar checklist">
            <div className="hpos-section-heading"><span><ClipboardCheck size={18} /></span><div><h2>Open the bar</h2><p>{localBarAuthority ? (!localCardReportDateReady ? 'Waiting for the local service to confirm this business date.' : !localDailyChecksReady ? `Loading saved reminders for business date ${localCardTotalDate}.` : `Business date ${localCardTotalDate} · ${openDone} of ${openChecklist.length} reminders checked.`) : `Morning routine for this computer · ${openDone} of ${openChecklist.length} checked.`}</p>{localBarAuthority && <small>Checklist ticks are local reminders for the verified outlet and business date; they are not database or hardware verification.</small>}</div></div>
            <div className="hpos-device-toggles">
              {openChecklist.map(([key, label]) => (
                <label key={key}><input type="checkbox" checked={dailyChecks.open?.[key] === true} onChange={() => toggleDailyCheck('open', key)} disabled={localBarAuthority && !localDailyChecksReady} /><span><strong>{label}</strong></span></label>
              ))}
            </div>
            {localDailyChecksReady && openDone === openChecklist.length && <p className="hpos-help-text">{localBarAuthority
              ? 'All local checklist reminders are checked. The live setup and shift checks still decide whether trading can start.'
              : 'Bar is open — enjoy the rush. Run the morning check above if anything looks off.'}</p>}
          </section>
          <section className="hpos-device-panel" aria-label="Close the bar checklist">
            <div className="hpos-section-heading"><span><ClipboardCheck size={18} /></span><div><h2>Close the bar</h2><p>{localBarAuthority ? (!localCardReportDateReady ? 'Waiting for the local service to confirm this business date.' : !localDailyChecksReady ? `Loading saved reminders for business date ${localCardTotalDate}.` : `Business date ${localCardTotalDate} · ${closeDone} of ${closeChecklist.length} reminders checked.`) : `Evening routine for this computer · ${closeDone} of ${closeChecklist.length} checked.`}</p>{localBarAuthority && <small>Checklist ticks are local reminders for the verified outlet and business date; they are not database or hardware verification.</small>}</div></div>
            <div className="hpos-device-toggles">
              {closeChecklist.map(([key, label]) => (
                <label key={key}><input type="checkbox" checked={dailyChecks.close?.[key] === true && (!localBarAuthority || key !== 'compare' || (cardCompareReady && cardCompareDiffCents === 0))} onChange={() => toggleDailyCheck('close', key)} disabled={localBarAuthority && (!localDailyChecksReady || (key === 'compare' && (!cardCompareReady || cardCompareDiffCents !== 0)))} /><span><strong>{label}</strong></span></label>
              ))}
            </div>
            <div className="hpos-form-grid" aria-label="Card compare">
              <label><span>{localBarAuthority ? 'Card machine total (including refunds)' : 'Card machine total (from the machine end-of-day)'}</span><input type="text" inputMode="decimal" value={dailyChecks.cardMachineTotal || ''} onChange={(event) => setDailyCardTotals('cardMachineTotal', event.target.value)} placeholder="0.00 or -0.00" aria-describedby="hpos-card-machine-total-help" aria-invalid={localMachineTotalInvalid || undefined} disabled={localBarAuthority && !localDailyChecksReady} /></label>
              {localBarAuthority
                ? <label><span>Local card tenders{localCardReportDateReady ? ` · ${localCardTotalDate}` : ''}</span><output>{scopedLocalCardTotalCents === null ? (localCardTotalErrorIsCurrent ? 'Unavailable' : 'Loading…') : formatComparisonMoney(scopedLocalCardTotalCents)}</output></label>
                : <label><span>Till card total (from Sales report)</span><input type="text" inputMode="decimal" value={dailyChecks.tillCardTotal || ''} onChange={(event) => setDailyCardTotals('tillCardTotal', event.target.value)} placeholder="0.00 or -0.00" /></label>}
            </div>
            {localBarAuthority && !localCardReportDateReady && <p role="status" className="hpos-help-text">Daily reminders and card comparison stay unavailable until a complete local report confirms the current outlet and business date.</p>}
            {localBarAuthority && localCardReportDateReady && !localDailyChecksReady && <p role="status" className="hpos-help-text">The local report date is confirmed. Saved daily reminders for that date are loading.</p>}
            {localBarAuthority && localCardTotalErrorIsCurrent && <p role="status" className="hpos-help-text">The verified local card total is unavailable and is not treated as zero. {localCardTotalError}</p>}
            <p id="hpos-card-machine-total-help" className="hpos-help-text">{localBarAuthority ? 'Enter the amount from the card machine summary, using a minus sign for net refunds. This is manual terminal evidence; it does not confirm provider settlement. The Till amount comes from the scoped local sales ledger and can include negative corrections.' : 'Enter signed amounts exactly as shown. These comparison values are local notes, not ledger totals.'}</p>
            {localMachineTotalInvalid && <p role="alert" className="hpos-help-text">Enter a valid signed amount with no more than two decimal places. The comparison cannot be completed until this value is corrected.</p>}
            {cardCompareReady && (
              <p className="hpos-help-text">{cardCompareDiffCents === 0 ? 'Card totals agree — tick the compare box above.' : `Out by ${/** @type {number} */ (cardCompareDiffCents) > 0 ? '+' : ''}${formatComparisonMoney(/** @type {number} */ (cardCompareDiffCents))}. Find the missing slip before cash-up — do not tick compare until they agree.`}</p>
            )}
            {!cardCompareReady && !localCardTotalErrorIsCurrent && localDailyChecksReady && <p className="hpos-help-text">Enter the card machine settlement total to compare it with the local Till amount. The comparison note is scoped to this business date, outlet and device.</p>}
          </section>
        </div>
      )}

      {activeTab === 'local' && localBarAuthority && (
        <>
          {dataManagementMode && <LocalCatalogueTransfer />}
          <LocalBarSystemHealth canManageBackup={canManageBackup} canManageUpdates={canManageUpdates} />
          {canManageBackup && <BarReplacementConnection />}
        </>
      )}

      {activeTab === 'audit' && canAudit && (
        <section className="hpos-audit-panel">
          <div className="hpos-section-heading"><span><ListChecks size={18} /></span><div><h2>{barOnly ? 'Bar audit trail' : 'POS audit trail'}</h2><p>{localBar ? 'Latest 100 local sales, cash, stock and operator events from this Bar\u2019s authority. Older events are available through audit search filters.' : 'Recent sales, cash, stock and operator events recorded on this device and queued for authoritative sync where required.'}</p></div></div>
          {!auditReadOk && <HposNotice tone="warning">The audit trail could not be verified on this refresh. Events below may be incomplete — refresh before relying on them.</HposNotice>}
          {audit.length === 0 ? <HposEmptyState icon={ListChecks} title={auditReadOk ? "No audit events found" : "Audit events unavailable"} description={auditReadOk ? "POS actions will appear here as they are recorded." : "The audit read failed. Refresh to retry; an empty-looking trail is not verified-empty."} /> : (
            <div className="hpos-audit-list">
              {audit.map((row, index) => (
                <article key={row.id || `${row.created_at}-${index}`}>
                  <div><strong>{eventName(row)}</strong><span>{row.entity_type ? String(row.entity_type).replaceAll('_', ' ') : 'POS'}</span></div>
                  <p>{row.details?.reason || row.details?.message || row.description || row.entity_id || 'Recorded operational event'}</p>
                  <time>{row.created_at ? new Date(row.created_at).toLocaleString('en-GB') : 'Time unavailable'}</time>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** Local Bar maintenance status is independent from the trading-ready gate.
 * Every displayed value comes from the authenticated current authority scope. */
function LocalBarRecoveryTab({ canManage, navigate }) {
  const [statusSnapshot, setStatusSnapshot] = useState({});
  const [statusState, setStatusState] = useState('loading');
  const [backupSnapshot, setBackupSnapshot] = useState({});
  const [backupState, setBackupState] = useState('loading');
  const [readiness, setReadiness] = useState(null);
  const [readinessState, setReadinessState] = useState('loading');
  const [readinessError, setReadinessError] = useState('');
  const [errors, setErrors] = useState({ recovery: '', backups: '' });
  const [barName, setBarName] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const requestSequence = useRef(0);
  // RS09: keyed issues (business/epoch/source/cause/device), one in-flight
  // read per scope, and bounded backoff state for transient failures only.
  const [healthIssues, setHealthIssues] = useState([]);
  const [deferredHealthKeys, setDeferredHealthKeys] = useState(() => new Set());
  const [failureClass, setFailureClass] = useState(null);
  const retryAttemptRef = useRef(0);
  const inFlightRef = useRef(null);
  const scopeRef = useRef(null);
  const visibleHealthIssues = healthIssues.filter((issue) => !deferredHealthKeys.has(issue.key));
  const deferredHealthIssues = healthIssues.filter((issue) => deferredHealthKeys.has(issue.key));
  const deferHealthIssue = (key) => setDeferredHealthKeys((current) => new Set(current).add(key));
  // W06 notice center (recovery-tab mount): the same banner fed by this
  // tab's RS09 keyed health issues. Deferred noncritical issues stay out
  // of the banner exactly as they already leave the detailed list;
  // danger issues are never deferrable, so they always show.
  const recoveryNoticeInputs = useMemo(
    () => noticeInputsFromSignals({ healthIssues: visibleHealthIssues }),
    [visibleHealthIssues],
  );
  const [recoveryNoticeState, setRecoveryNoticeState] = useState(() => createNoticeState());
  const recoveryNoticeSignatureRef = useRef('');
  useEffect(() => {
    const signature = noticeInputSignature(recoveryNoticeInputs);
    if (signature === recoveryNoticeSignatureRef.current) return;
    recoveryNoticeSignatureRef.current = signature;
    setRecoveryNoticeState((previous) => reconcileNotices(previous, recoveryNoticeInputs, Date.now()).state);
  }, [recoveryNoticeInputs]);

  const refresh = useCallback(({ silent = false } = {}) => {
    if (inFlightRef.current) return inFlightRef.current;
    const run = (async () => {
    const requestId = ++requestSequence.current;
    const api = window.api?.barLocal;
    const track = { recovery: null, backups: null, readiness: null };
    const applyReadOutcomes = () => {
      const scopeForIssues = scopeRef.current;
      const at = new Date().toISOString();
      const deviceOrJobId = 'this-bar-service';
      const evidence = [];
      const failures = [];
      const trackOne = (source, outcome) => {
        const base = { businessId: scopeForIssues?.businessId, authorityEpoch: scopeForIssues?.epoch, source, deviceOrJobId };
        if (!outcome) return;
        if (outcome.ok) evidence.push(base);
        else failures.push({ ...base, message: outcome.message || 'Status could not be verified.', classification: outcome.classification || classifyHealthFailure(new Error(outcome.message || 'Status could not be verified.')) });
      };
      trackOne('recovery-status', track.recovery);
      trackOne('backup-list', track.backups);
      trackOne('readiness', track.readiness);
      setHealthIssues((current) => {
        let next = resolveHealthIssues(current, evidence);
        for (const failure of failures) {
          next = upsertHealthIssue(next, {
            businessId: failure.businessId, authorityEpoch: failure.authorityEpoch, source: failure.source,
            cause: failure.classification.category, deviceOrJobId: failure.deviceOrJobId,
            severity: failure.classification.severity, message: failure.message, nextAction: failure.classification.nextAction,
          }, at);
        }
        return next;
      });
      if (failures.length > 0) {
        retryAttemptRef.current += 1;
        setFailureClass(failures[0].classification);
      } else {
        retryAttemptRef.current = 0;
        setFailureClass(null);
      }
    };
    setRefreshing(true);
    if (!silent) {
      setStatusState('loading'); setBackupState('loading'); setReadinessState('loading');
      setErrors({ recovery: '', backups: '' }); setReadinessError('');
    }
    // Silent retries preserve the last verified snapshot instead of
    // wiping verified cards to Unknown on a transient failed re-read.
    const failPreservingVerified = (setStateFn, clearSnapshot) => setStateFn((current) => {
      if (silent && current === 'verified') return current;
      clearSnapshot();
      return 'unavailable';
    });
    try {
      if (!api?.getStatus || !api?.refreshReadiness || !api?.adminRecoveryStatus || !api?.adminBackups) {
        throw new Error('This app build does not expose all authenticated Local Bar status routes. Update the app before relying on recovery status.');
      }
      const profile = safeRecord(await api.getStatus());
      const scope = localBarStatusScope(profile);
      if (!scope) throw new Error('Sign in to the local Bar before checking recovery and service status.');
      if (scopeRef.current && scopeRef.current.key !== scope.key) {
        setHealthIssues([]);
        setDeferredHealthKeys(new Set());
      }
      scopeRef.current = { key: scope.key, businessId: scope.businessId, epoch: scope.epoch };
      const [recoveryResult, backupResult, readinessResult] = await Promise.allSettled([
        api.adminRecoveryStatus(), api.adminBackups(), api.refreshReadiness(),
      ]);
      const currentProfile = safeRecord(await api.getStatus());
      if (localBarStatusScope(currentProfile)?.key !== scope.key) {
        throw new Error('The Bar, outlet or operator changed while status was loading. Refresh the current authenticated scope.');
      }
      if (requestId !== requestSequence.current) return;
      // Display identity only (header label); authorization still uses the
      // validated scope key above and the service-side checks.
      setBarName(typeof profile.business_name === 'string' && profile.business_name.trim()
        ? profile.business_name.trim()
        : (typeof profile.outlet_name === 'string' ? profile.outlet_name.trim() : ''));

      if (recoveryResult.status === 'fulfilled') {
        const response = safeRecord(recoveryResult.value);
        const snapshot = safeRecord(response.recovery);
        if (response.ok === true && Object.keys(snapshot).length > 0) {
          track.recovery = { ok: true };
          setStatusSnapshot(snapshot); setStatusState('verified');
          setErrors((current) => ({ ...current, recovery: '' }));
        } else {
          track.recovery = { ok: false, message: 'The local service did not return a complete recovery status.', classification: classifyHealthFailure(new Error('The local service did not return a complete recovery status.')) };
          failPreservingVerified(setStatusState, () => setStatusSnapshot({}));
          setErrors((current) => ({ ...current, recovery: 'The local service did not return a complete recovery status.' }));
        }
      } else {
        track.recovery = { ok: false, message: safeErrorMessage(recoveryResult.reason, 'Recovery status could not be verified.'), classification: classifyHealthFailure(recoveryResult.reason) };
        failPreservingVerified(setStatusState, () => setStatusSnapshot({}));
        setErrors((current) => ({ ...current, recovery: safeErrorMessage(recoveryResult.reason, 'Recovery status could not be verified.') }));
      }

      if (backupResult.status === 'fulfilled') {
        const response = safeRecord(backupResult.value);
        if (response.ok === true && Array.isArray(response.packages)) {
          track.backups = { ok: true };
          setBackupSnapshot(response); setBackupState('verified');
          setErrors((current) => ({ ...current, backups: '' }));
        } else {
          track.backups = { ok: false, message: 'The local service did not return a complete backup inventory.', classification: classifyHealthFailure(new Error('The local service did not return a complete backup inventory.')) };
          failPreservingVerified(setBackupState, () => setBackupSnapshot({}));
          setErrors((current) => ({ ...current, backups: 'The local service did not return a complete backup inventory.' }));
        }
      } else {
        track.backups = { ok: false, message: safeErrorMessage(backupResult.reason, 'Backup inventory could not be verified.'), classification: classifyHealthFailure(backupResult.reason) };
        failPreservingVerified(setBackupState, () => setBackupSnapshot({}));
        setErrors((current) => ({ ...current, backups: safeErrorMessage(backupResult.reason, 'Backup inventory could not be verified.') }));
      }

      if (readinessResult.status === 'fulfilled') {
        const row = safeRecord(readinessResult.value);
        const blockers = row.blockers;
        const shapeOk = typeof row.ready === 'boolean' && Array.isArray(blockers)
          && blockers.every((blocker) => typeof blocker === 'string' && blocker.length > 0);
        if (shapeOk
          && row.authority_id === scope.authorityId && row.business_id === scope.businessId
          && Number(row.authority_epoch) === scope.epoch && row.outlet_id === scope.outletId) {
          track.readiness = { ok: true };
          setReadiness({ ready: row.ready, blockers }); setReadinessState('verified');
        } else {
          const mismatchMessage = shapeOk
            ? 'Readiness evidence did not match the signed-in Bar, outlet or authority epoch. Sign in to this Bar, then refresh.'
            : 'The authenticated service returned incomplete readiness evidence.';
          track.readiness = { ok: false, message: mismatchMessage, classification: classifyHealthFailure(new Error(mismatchMessage)) };
          failPreservingVerified(setReadinessState, () => setReadiness(null));
          setReadinessError(mismatchMessage);
        }
      } else {
        track.readiness = { ok: false, message: safeErrorMessage(readinessResult.reason, 'Local service readiness could not be verified.'), classification: classifyHealthFailure(readinessResult.reason) };
        failPreservingVerified(setReadinessState, () => setReadiness(null));
        setReadinessError(safeErrorMessage(readinessResult.reason, 'Local service readiness could not be verified.'));
      }
      applyReadOutcomes();
    } catch (cause) {
      if (requestId !== requestSequence.current) return;
      const message = safeErrorMessage(cause, 'The current Local Bar scope could not be verified.');
      failPreservingVerified(setStatusState, () => setStatusSnapshot({}));
      failPreservingVerified(setBackupState, () => setBackupSnapshot({}));
      failPreservingVerified(setReadinessState, () => setReadiness(null));
      setReadinessError(message);
      setErrors({ recovery: message, backups: message });
      const classification = classifyHealthFailure(cause);
      retryAttemptRef.current += 1;
      setFailureClass(classification);
      setHealthIssues((current) => upsertHealthIssue(current, {
        businessId: scopeRef.current?.businessId, authorityEpoch: scopeRef.current?.epoch,
        source: 'scope', cause: classification.category, deviceOrJobId: 'this-bar-service',
        severity: classification.severity, message, nextAction: classification.nextAction,
      }, new Date().toISOString()));
    } finally {
      if (requestId === requestSequence.current) setRefreshing(false);
    }
    })();
    inFlightRef.current = run;
    return run.finally(() => { if (inFlightRef.current === run) inFlightRef.current = null; });
  }, []);

  useEffect(() => { void refresh(); return () => { requestSequence.current += 1; }; }, [refresh]);

  // RS09 bounded follow-up: one guarded backoff timer replaces the fixed
  // 15s interval. Silent retries keep the last truthful states on screen,
  // stop automatically on verified success, and never run while hidden, on
  // permission denial, unsupported service, permanent invalid input or a
  // signed-out scope — the explicit Refresh status button remains available.
  useEffect(() => {
    const failing = statusState === 'unavailable' || backupState === 'unavailable' || readinessState === 'unavailable' || failureClass !== null;
    if (!failing) return undefined;
    const delay = healthRetryDelayMs(failureClass, retryAttemptRef.current);
    if (delay === null) return undefined;
    const retry = () => {
      if (failureClass.stop || document.visibilityState === 'hidden') return;
      void refresh({ silent: true });
    };
    const timer = window.setTimeout(retry, delay);
    const onVisible = () => { if (document.visibilityState === 'visible') retry(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [statusState, backupState, readinessState, failureClass, refresh]);

  return <div className="bar-recovery-page">
    <section className="bar-recovery-overview" aria-label="Backups and recovery">
      <header className="bar-recovery-overview-heading">
        <div>
          <p className="bar-recovery-eyebrow">Local Bar authority</p>
          <h2>Backups &amp; recovery</h2>
          <p>{barName ? `${barName} · ` : ''}{readinessState === 'verified' ? (readiness?.ready === false ? 'Connected to this Bar’s local service, but trading readiness has blockers.' : 'Connected to this Bar’s local service.') : readinessState === 'loading' ? 'Checking this Bar’s local service…' : 'Local service status could not be verified.'}</p>
          {readinessState !== 'verified' && readinessState !== 'loading' && readinessError && <p role="alert" className="bar-recovery-alert">{readinessError}</p>}
        </div>
        <button type="button" className="bar-recovery-button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? 'Refreshing…' : 'Refresh status'}</button>
      </header>
      {!canManage && <p role="status" className="bar-recovery-help">Your current local role can view recovery status. A Bar owner manages backups and recovery; the local service enforces this.</p>}
      {(errors.recovery || errors.backups || (readinessState === 'verified' && readiness?.ready === false)) && <details className="bar-recovery-details"><summary>Status details for support</summary>
        {errors.recovery && <p className="bar-recovery-help"><strong>Recovery status:</strong> {errors.recovery}</p>}
        {errors.backups && <p className="bar-recovery-help"><strong>Backup list:</strong> {errors.backups}</p>}
        {readinessState === 'verified' && readiness?.ready === false && <p className="bar-recovery-help"><strong>Readiness blockers:</strong> {readiness.blockers.join(', ')}</p>}
      </details>}
      <HposNoticeCenter state={recoveryNoticeState} />
      {healthIssues.length > 0 && (
        <div className="bar-recovery-help" role="status">
          {visibleHealthIssues.map((issue) => (
            <p key={issue.key}>
              <strong>{String(issue.source).replaceAll('-', ' ')}</strong> · {issue.severity === 'danger' ? 'Needs attention' : 'Check needed'} · first seen {issueTime(issue.firstSeen)} · last verified {issueTime(issue.lastVerified)}{issue.count > 1 ? ` · seen ${issue.count} times` : ''} — {issue.message} <em>Next: {issue.nextAction}</em>
              {issue.severity !== 'danger' && <button type="button" className="bar-recovery-button" onClick={() => deferHealthIssue(issue.key)}>Defer to owner review</button>}
            </p>
          ))}
          {deferredHealthIssues.length > 0 && (
            <p>{deferredHealthIssues.length} noncritical check{deferredHealthIssues.length === 1 ? '' : 's'} deferred to owner review this session. <button type="button" className="bar-recovery-button" onClick={() => setDeferredHealthKeys(new Set())}>Show again</button></p>
          )}
        </div>
      )}
    </section>
    <BarRecoveryPanel
      blocked={!canManage}
      statusSnapshot={statusSnapshot}
      statusState={statusState}
      backupSnapshot={backupSnapshot}
      backupState={backupState}
      onRefresh={() => void refresh()}
      onJobComplete={() => void refresh()}
    />
    {canManage && (
      <section className="bar-recovery-overview" aria-label="Reconnect tills after a verified Bar replacement">
        <div className="bar-recovery-overview-heading">
          <div>
            <p className="bar-recovery-eyebrow">Preserve each existing till</p>
            <h2>Reconnect after a verified replacement</h2>
            <p>Use this on each preserved till only after the replacement Bar has been promoted. The service verifies the new authority and retains this till’s saved operations and protected device identity.</p>
          </div>
        </div>
        <BarReplacementConnection />
      </section>
    )}
  </div>;
}

function safeRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function localBarStatusScope(profile) {
  const adapter = safeRecord(profile?.adapter);
  const authority = safeRecord(adapter.authority);
  const session = safeRecord(profile?.session);
  const staff = safeRecord(session.staff);
  const authorityId = authority.authority_id;
  const businessId = authority.business_id || authority.lodge_id;
  const epoch = Number(authority.authority_epoch);
  const outletId = authority.active_outlet_id || session.outlet_id;
  const staffId = staff.staff_id || staff.id;
  if (![authorityId, businessId, outletId, staffId].every((value) => typeof value === 'string' && value.length > 0)
    || !Number.isSafeInteger(epoch) || epoch < 1) return null;
  const key = [authorityId, epoch, businessId, outletId, staffId].join(':');
  return { key, authorityId, businessId, epoch, outletId, staffId };
}

function safeErrorMessage(error, fallback) {
  const record = error && typeof error === 'object' ? /** @type {Record<string, unknown>} */ (error) : {};
  const code = typeof record.code === 'string' ? record.code : '';
  const message = typeof record.message === 'string' ? record.message : (error instanceof Error ? error.message : '');
  // A route absent from the *installed* service is a service-compatibility
  // finding, not an empty or healthy backup state. The current source already
  // registers these routes, so tell the operator to update the app and service
  // together instead of echoing a raw "no such route" string.
  if (code === 'LOCAL_SERVICE_UPDATE_REQUIRED') {
    return 'The Main Server does not support this app. Ask an authorized Windows administrator to upgrade the existing Bar service after reconciling every till and closing shifts and tabs. Backup and recovery status remains unverified.';
  }
  if (code === 'ROUTE_NOT_FOUND' || code === 'QUERY_NOT_REGISTERED' || code === 'COMMAND_NOT_REGISTERED'
    || /no such local bar service route|route[_ ]?not[_ ]?found|route.{0,80}not registered|unknown query|does not support/i.test(message)) {
    return 'This saved Local Bar service does not support this backup or recovery check yet. Update the local Bar app and service together, then refresh. Backup and recovery status stays unverified and is not treated as empty or successful.';
  }
  return message
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^BarLocalAdapterError:\s*/i, '')
    .slice(0, 280) || fallback;
}
