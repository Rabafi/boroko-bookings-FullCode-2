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
import { useAccess, useSettings } from '../../app-context';
import { canAccessCapability } from '../../../../shared/accessControl';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import { createBarcodeScannerDecoder } from '../../../../shared/barcodeScanner';
import { playScanBeep } from '../../../../shared/tillSound';
import {
  HposButton,
  HposEmptyState,
  HposNotice,
  HposPageHero,
  HposStatusBadge,
} from './HposUi';
import BarRecoveryPanel from './BarRecoveryPanel.tsx';
import BarReplacementConnection from './BarReplacementConnection.jsx';
import LocalCatalogueTransfer from './LocalCatalogueTransfer.jsx';
import { createLocalHposDevicePreferencesApi } from './bar-local/hposDevicePreferencesApi.js';
import { parseBarLocalSetupReadiness } from './bar-local/hposSetupReadiness.js';

/** Expected UI projection only; assertions at the existing array boundaries do not validate persisted row content. */
/** @typedef {Record<string, unknown> & {_queue_id?: string | number | null, id?: string | number | null, action?: string | null, event_type?: string | null, type?: string | null, scope?: string | null, operation?: string | null, severity?: string | null, level?: string | null, created_at?: string | number | null, timestamp?: string | number | null, detected_at?: string | number | null, at?: string | number | null, message?: string | null, error?: string | null, description?: string | null, entity_type?: string | null, entity_id?: string | number | null, details?: {reason?: string | null, message?: string | null} | null, isFinancial?: boolean, table?: string | null, displayError?: string | null, lastError?: string | null, dependencyLabel?: string | null, order_id?: string | number | null, reason?: string | null, _sync_error?: string | null, _sync_state?: string | null}} PosHealthRowProjection */
/** @typedef {PosHealthRowProjection & {_audit_source?: string}} HposAuditRowExpected */
/** Failed/pending queue rows are persisted data; this view describes fields read by the existing queue panel only. */
/** @typedef {PosHealthRowProjection & {_queue_id?: string | number | null, id?: string | number | null, table?: string | null, type?: string | null, displayError?: string | null, lastError?: string | null, isFinancial?: boolean, dependencyLabel?: string | null}} HposQueueRowExpected */
/** The details handler constructs aggregate fields or its queue-array fallback; neither path validates queue row contents. */
/** @typedef {Omit<Partial<import('../../../../shared/desktopIpcContracts.js').SyncDetailsSnapshot>, 'pending'|'failed'> & {pending?: HposQueueRowExpected[], failed?: HposQueueRowExpected[]}} HposSyncDetailsExpected */
/** Main POS event sends construct this payload; the renderer event boundary remains unvalidated. */
/** @typedef {{subject?: string}} HposMeshConflictEventExpected */
/** Mesh handlers return this snapshot from getMeshHealthSnapshot; peer/lock leaves may originate from persisted or network input and are not validated here. */
/** @typedef {{running?: unknown, lastError?: unknown, httpPort?: unknown, peerCount?: unknown, lastQueueMergeAt?: string|null, lastQueueRepair?: {importedCount?: unknown}|null, activeLocks?: unknown[], warnings?: string[], peers?: unknown[], lastTeamSync?: {at?: string|null}|null}} HposMeshSnapshotExpected */
/** Property-read view of a lock row displayed by the health panel; the snapshot does not validate row contents. */
/** @typedef {{resourceKind?: unknown, lockId?: unknown, operator?: unknown}} HposMeshLockReadView */
/** Property-read view of a peer row from the mesh health snapshot; the row remains unvalidated external data. */
/** @typedef {{nodeId?: unknown, address?: unknown, manual?: unknown, lastSeenAt?: unknown}} HposMeshPeerReadView */
/** The hardware adapter and main handler return these result variants; this view does not validate the IPC value. */
/** @typedef {{success: true, message?: string, verified?: boolean} | {success: false, error: string, message?: string, manual?: boolean}} HposHardwareTestResultExpected */
/** The open-display handler returns its constructed window result or a message failure envelope. */
/** @typedef {{success: true, kind: string, fullScreen: boolean, restored: boolean, displayId: string | null} | {success: false, error: string}} HposOpenDisplayResultExpected */
/** @typedef {{success: true, resolved?: string, disposition?: string} | {success: false, error: string}} HposDiscardVoidResultExpected */
/** @typedef {{success: true, subnet: string, port: number, found: Array<{host: string, port: number}>, message: string} | {success: false, error: string}} HposNetworkPrinterScanResultExpected */
/** Caught values and their message fields stay unvalidated. The following string view records the usual Error.message plus fallback contract; a malformed truthy non-string message still passes through unchanged. */
/** @typedef {{message?: unknown} | null | undefined} HposThrownMessageReadView */
/** The local decoder returns these literal outcome variants; this view records its implementation contract without changing or validating runtime data. */
/** @typedef {import('../../../../shared/barcodeScanner.js').BarcodeScanFailure | import('../../../../shared/barcodeScanner.js').BarcodeScanSuccess} BarcodeDecoderOutcomeResultExpected */
/** @typedef {import('../../../../shared/barcodeScanner.js').BarcodeScanFailure & {error?: unknown}} BarcodeFailureLegacyMessageReadExpected */
/** @typedef {{type: 'ignored'} | {type: 'completed', result: BarcodeDecoderOutcomeResultExpected}} BarcodeDecoderFlushOutcomeExpected */
/** @typedef {BarcodeDecoderFlushOutcomeExpected | {type: 'buffered', length: number, barcode: string}} BarcodeDecoderKeyOutcomeExpected */
/** Main mesh IPC handlers attach a snapshot to both success and error results. The snapshot and transport value remain unvalidated here. */
/** Expected mesh IPC response: handlers forward Error.message on failure; no runtime validation is added, and the mesh snapshot remains unknown. @typedef {{success: true, mesh: unknown} | {success: false, error: string, mesh: unknown}} HposMeshActionResultExpected */
/** The staff access audit RPC projects timestamped row objects; IPC leaves remain unvalidated. */
/** @typedef {Record<string, unknown> & {created_at: string | number | null}} HposStaffAccessAuditEntryExpected */
/** @typedef {{success: true, entries: HposStaffAccessAuditEntryExpected[]} | {success: false, error: string, entries: HposStaffAccessAuditEntryExpected[]}} HposAccessAuditResultExpected */
/** Retry and clear IPC producers construct these success records or return the existing IPC failure envelope; assertions here do not validate transported data. */
/** @typedef {import('../../types/desktop-api').SyncRetryResult} HposSyncRetryResultExpected */
/** @typedef {import('../../types/desktop-api').SyncClearFailedResult} HposSyncClearFailedResultExpected */
/** The main listPosSystemDisplays producer returns these fields; the renderer's Array.isArray check does not validate IPC row contents. */
/** @typedef {{id: string, label: string, isPrimary: boolean, bounds?: {width: number, height: number}}} HposDisplayExpectedData */
/** @typedef {'customer' | 'kitchen' | 'bar'} HposDisplayKind */
/** The local card query envelope has this expected read shape; existing guards below still establish completeness, scope, and exact tender amounts. This view does not validate IPC data. */
/** @typedef {{complete?: unknown, pagination?: {has_more?: unknown} | null, snapshot_watermark?: unknown, unavailable?: unknown, scope?: {business_id?: unknown, outlet_id?: unknown, actor_staff_id?: unknown, device_id?: unknown, role?: unknown} | null, data?: unknown}} HposSalesSummaryEnvelopeExpected */
/** The report body remains external data; its date and tender checks below remain authoritative. */
/** @typedef {{period?: {from?: unknown, to?: unknown} | null, by_tender?: unknown}} HposSalesSummaryDataExpected */
/** SettingsRowView omits legacy optional aliases read by daily-check scoping; they remain unknown and never establish authority here. */
/** @typedef {import('../../app-context.jsx').SettingsRowView & {business_id?: unknown, businessId?: unknown, outletId?: unknown, device_id?: unknown}} HposHealthSettingsReadView */
/** The tab list contains the same Lucide component kind and numeric count in each entry. */
/** @typedef {[string, string, typeof Database, number]} HposHealthTabExpected */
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
          <div><h2>Desktop application update</h2><p>A signed offline installer is verified against the pinned release key, checked for product and version compatibility, and blocked while local work is unresolved. No hosted release feed is used.</p></div>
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
          <HposButton onClick={() => void runAction('Desktop update package', () => window.api.barLocal.desktopUpdateSelectPackage())} disabled={busy || loading || !canManageUpdates}>
            Choose signed desktop update package
          </HposButton>
        </div>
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
  const healthSettings = /** @type {HposHealthSettingsReadView | null | undefined} */ (settings);
  const barOnly = isBarOnlyMode(settings);
  const localBarAuthority = settings?.authority_mode === 'bar_local';
  const canSync = canAccessCapability(access, 'sync.manage');
  const canManagePos = canAccessCapability(access, localBarAuthority ? 'settings.manage' : 'settings.manage_general');
  const canAudit = canAccessCapability(access, 'audit.view');
  const canClearIssues = canAccessCapability(access, 'system.health');
  const canManageBackup = canAccessCapability(access, 'backup.manage');
  const canManageUpdates = canAccessCapability(access, 'settings.manage');
  const canViewLocalReports = canAccessCapability(access, 'pos.reports');
  const requestedTab = searchParams.get('tab');
  const dataManagementMode = localBarAuthority && searchParams.get('source') === 'data-management';
  const localRequestedTab = dataManagementMode || requestedTab === 'local'
    ? 'local'
    : requestedTab === 'devices' ? 'devices' : 'checks';
  const initialTab = localBarAuthority ? localRequestedTab : requestedTab !== null && (['sync', 'issues', 'devices', 'checks'].includes(requestedTab) || (requestedTab === 'audit' && canAudit))
    ? requestedTab
    : 'sync';
  const [activeTab, setActiveTab] = useState(initialTab);
  // These IPC/cache results are not validated as records. Keep their actual
  // transport values visible to the compiler instead of inferring from null.
  // The component intentionally replaces a failed read with {} before storing it.
  const [status, setStatus] = useState(/** @type {Partial<import('../../../../shared/desktopIpcContracts.js').FullSyncStatusSnapshot> | null} */ (null));
  // Failed IPC reads become {}; summary fields remain partial and queue rows unknown.
  const [details, setDetails] = useState(/** @type {HposSyncDetailsExpected | null} */ (null));
  // The IPC producer constructs the settings projection, while this component
  // also keeps an empty local fallback and applies partial UI edits.
  const [hardware, setHardware] = useState(/** @type {Partial<import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings>} */ ({}));
  const [hardwareVersion, setHardwareVersion] = useState(/** @type {number|null} */ (null));
  const [pendingDevicePreferenceSave, setPendingDevicePreferenceSave] = useState(false);
  // Existing Array.isArray checks establish only the outer container.
  // Main constructs display rows, but this expected view does not validate IPC data.
  const [displays, setDisplays] = useState(/** @type {HposDisplayExpectedData[]} */ ([]));
  const [audit, setAudit] = useState(/** @type {HposAuditRowExpected[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [scannerVerifying, setScannerVerifying] = useState(false);
  const [scannerCaptureCount, setScannerCaptureCount] = useState(0);
  const [pendingScannerVerification, setPendingScannerVerification] = useState(/** @type {import('../../../../shared/barcodeScanner.js').BarcodeScanSuccess | null} */ (null));
  const [criticalErrors, setCriticalErrors] = useState(/** @type {PosHealthRowProjection[]} */ ([]));
  const [unsyncedVoids, setUnsyncedVoids] = useState(/** @type {PosHealthRowProjection[]} */ ([]));
  const [rendererErrors, setRendererErrors] = useState(/** @type {PosHealthRowProjection[]} */ ([]));
  // Electron's getPrintersAsync supplies printer names; the IPC array check
  // below does not validate individual values.
  const [printers, setPrinters] = useState(/** @type {Array<{name: string}>} */ ([]));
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
      // The pre-migration expression read result?.error || the code fallback.
      // The shared decoder currently emits code-only failures; this expected
      // view preserves any legacy extra error value without validating it.
      setError(/** @type {string} */ ((/** @type {BarcodeFailureLegacyMessageReadExpected} */ (result))?.error || `Barcode scan failed: ${result?.code || 'invalid_scan'}.`));
      return;
    }
    setPendingScannerVerification(result);
    setNotice(`Barcode captured: ${result.barcode}. Confirm that it matches the product label.`);
  }, []);

  const confirmScannerVerification = useCallback(async () => {
    if (localBarAuthority) {
      setError('Scanner input can be configured locally, but a local scanner-verification audit action is not available yet. No cloud POS check was sent.')
      return
    }
    const result = pendingScannerVerification;
    if (!result?.success) return;
    try {
      const saved = /** @type {import('../../../../shared/desktopIpcContracts.js').BarcodeScannerVerificationResult | undefined} */ (await window.api?.pos?.verifyBarcodeScanner?.({
        barcode: result.barcode,
        terminator: result.terminator,
        characterCount: result.characterCount,
        averageInterKeyMs: result.averageInterKeyMs,
      }));
      // Error keeps its original coercion here; the expected string view does not validate the IPC failure value.
      if (saved?.success === false) throw new Error(/** @type {string} */ (saved.error || 'Scanner verification failed.'));
      if (saved?.settings) setHardware(saved.settings);
      playScanBeep(true);
      setNotice(`Scanner input verified (${result.characterCount} characters, ${result.terminator || 'idle'} terminator).${scanProductName ? ` This barcode belongs to: ${scanProductName}.` : ''}`);
      setPendingScannerVerification(null);
    } catch (verificationError) {
      playScanBeep(false);
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (verificationError))?.message || 'Scanner verification failed.'));
    }
  }, [localBarAuthority, pendingScannerVerification, scanProductName]);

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
    Promise.resolve(window.api?.pos?.getMenuItems?.()).then((rows) => {
      if (!active) return;
      const list = Array.isArray(rows) ? rows : [];
      const match = list.find((item) => String(item?.barcode ?? '').trim() === String(barcode).trim());
      setScanProductName(match ? String(match.name || match.item_name || 'Unnamed product') : '');
    }).catch(() => {});
    return () => { active = false; };
  }, [localBarAuthority, pendingScannerVerification]);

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

  const load = useCallback(async () => {
    if (localBarAuthority) {
      setLoading(true);
      setError('');
      setNotice('');
      try {
        const [displayRows, printerRows] = await Promise.all([
          window.api?.barLocal?.listDisplays?.(),
          window.api?.barLocal?.listPrinters?.()
        ]);
        if (!Array.isArray(displayRows) || !Array.isArray(printerRows)) {
          throw new Error('This app build did not return the local monitor and printer lists. Refresh the app after the local device update is installed.');
        }
        setDisplays(displayRows.filter((row) => row && String(row.id || '')).map((row) => ({
          id: String(row.id), label: String(row.label || `Display ${row.id}`), isPrimary: row.isPrimary === true
        })));
        setPrinters(printerRows.filter((row) => row && String(row.name || '')).map((row) => ({ name: String(row.name) })));
        if (!canManagePos) {
          setHardware({});
          setHardwareVersion(null);
          setError('Saved device preferences are restricted to a local Settings manager. Ask a manager to open Devices.');
          return;
        }
        const deviceApi = createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') });
        const saved = await deviceApi.load();
        if (!saved || !Number.isSafeInteger(saved.version) || !saved.settings || typeof saved.settings !== 'object') {
          throw new Error('The local device preferences did not include a verified version. Refresh before changing hardware settings.');
        }
        setHardware(saved.settings);
        setHardwareVersion(saved.version);
        const pending = await deviceApi.pending();
        setPendingDevicePreferenceSave(Boolean(pending));
      } catch (loadError) {
        setHardware({});
        setHardwareVersion(null);
        setPendingDevicePreferenceSave(false);
        setDisplays([]);
        setPrinters([]);
        setError(`Local device settings could not be verified. ${String((/** @type {HposThrownMessageReadView} */ (loadError))?.message || 'Refresh and try again.')}`);
      } finally {
        setLoading(false);
      }
      return;
    }
    setLoading(true);
    setError('');
    try {
      const results = await Promise.allSettled([
        window.api?.sync?.getStatus?.(),
        window.api?.sync?.getDetails?.(),
        window.api?.pos?.getHardwareSettings?.(),
        window.api?.pos?.listDisplays?.(),
        canAudit ? window.api?.pos?.getAuditLog?.(100) : Promise.resolve([]),
        canAudit ? window.api?.users?.getAccessAudit?.() : Promise.resolve({ success: true, entries: [] }),
        window.api?.reports?.criticalErrors?.(12).catch(() => []) || Promise.resolve([]),
        window.api?.app?.getRendererErrors?.(6).catch(() => []) || Promise.resolve([]),
        window.api?.pos?.getVoidHistory?.('', '').catch(() => []) || Promise.resolve([]),
        window.api?.receipts?.listPrinters?.().catch(() => []) || Promise.resolve([]),
      ]);
      setStatus(results[0].status === 'fulfilled' ? /** @type {Partial<import('../../../../shared/desktopIpcContracts.js').FullSyncStatusSnapshot>} */ (results[0].value || {}) : {});
      setDetails(results[1].status === 'fulfilled' ? /** @type {HposSyncDetailsExpected} */ (results[1].value || {}) : {});
      setHardware(results[2].status === 'fulfilled' ? /** @type {Partial<import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings>} */ (results[2].value || {}) : {});
      setDisplays(results[3].status === 'fulfilled' && Array.isArray(results[3].value) ? /** @type {HposDisplayExpectedData[]} */ (results[3].value) : []);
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
      setPrinters(results[9]?.status === 'fulfilled' && Array.isArray(results[9].value) ? /** @type {Array<{name: string}>} */ (results[9].value) : []);
      if (results[0].status === 'rejected' && results[1].status === 'rejected') {
        throw new Error('System status could not be loaded.');
      }
    } catch (loadError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (loadError))?.message || 'System status could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [canAudit, canManagePos, localBarAuthority, settings?.outlet_id]);

  const loadMesh = useCallback(async () => {
    if (localBarAuthority) return;
    try {
      const snapshot = await window.api?.mesh?.getDiagnostics?.();
      if (snapshot && typeof snapshot === 'object') setMesh(/** @type {HposMeshSnapshotExpected} */ (snapshot));
    } catch {
      /* mesh panel stays empty; sync status still shows connectivity */
    }
  }, [localBarAuthority]);

  /** @param {'refresh'|'connect'} action */
  const meshAction = async (action) => {
    setMeshBusy(true);
    setNotice('');
    setError('');
    try {
      /** @type {HposMeshActionResultExpected | null | undefined} */
      let result = null;
      if (action === 'refresh') result = /** @type {HposMeshActionResultExpected | undefined} */ (await window.api?.mesh?.refreshDiscovery?.());
      if (action === 'connect') {
        const address = String(peerAddress || '').trim();
        if (!address) throw new Error('Type the other till’s address first (for example 192.168.1.20).');
        const port = Number(peerPort) > 0 ? Number(peerPort) : null;
        result = /** @type {HposMeshActionResultExpected | undefined} */ (await window.api?.mesh?.connectManualPeer?.(address, port));
        if (result?.success === false) throw new Error(result.error || 'The other till did not answer.');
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
    loadMesh();
    const off = window.api?.sync?.onStatusChanged?.((next) => {
      setStatus((previous) => ({ ...previous, ...next }));
      if (next?.mesh && typeof next.mesh === 'object') setMesh(/** @type {HposMeshSnapshotExpected} */ (next.mesh));
    });
    const offConflict = window.api?.mesh?.onConflictDetected?.((payload) => {
      setError(`The two tills disagree on ${(/** @type {HposMeshConflictEventExpected} */ (payload))?.subject || 'a record'} — a manager should review it in Open tabs or System Health before retrying.`);
    });
    return () => { off?.(); offConflict?.(); };
  }, [activeTab, load, loadMesh, localBarAuthority]);

  useEffect(() => {
    if (!localBarAuthority || activeTab !== 'checks') return undefined;
    let active = true;
    setLocalCardReportFresh(false);
    setLocalCardTotalCents(null);
    setLocalCardTotalDate('');
    setLocalCardTotalScopeKey('');
    setLocalCardTotalError('');
    setLocalCardTotalErrorScopeKey('');
    if (!canViewLocalReports) {
      setLocalCardTotalError('The local card total needs Sales report access. Ask a manager to review the ledger total.');
      setLocalCardTotalErrorScopeKey(localCardScopeKey);
      return () => { active = false; };
    }
    const outletId = String(healthSettings?.outlet_id || '');
    const businessId = String(healthSettings?.business_id || healthSettings?.businessId || healthSettings?.id || healthSettings?.lodge_id || '');
    const actorId = String(user?.id || '');
    const deviceId = String(healthSettings?.device_id || '');
    if (!outletId || !businessId || !actorId || !deviceId) {
      setLocalCardTotalError('The business, outlet, device or signed-in operator scope is unavailable. Refresh the local workspace before comparing cards.');
      setLocalCardTotalErrorScopeKey(localCardScopeKey);
      return () => { active = false; };
    }
    const assertSummary = (/** @type {unknown} */ response) => {
      const summary = /** @type {HposSalesSummaryEnvelopeExpected | null | undefined} */ (response);
      if (summary?.complete !== true || summary?.pagination?.has_more !== false
        || !Number.isSafeInteger(summary?.snapshot_watermark) || /** @type {number} */ (summary.snapshot_watermark) < 0
        || !Array.isArray(summary?.unavailable) || summary.unavailable.length > 0
        || summary?.scope?.business_id !== businessId || summary?.scope?.outlet_id !== outletId
        || summary?.scope?.actor_staff_id !== actorId || summary?.scope?.device_id !== deviceId
        || typeof summary?.scope?.role !== 'string'
        || !summary?.data || typeof summary.data !== 'object' || Array.isArray(summary.data)) {
        throw new Error('The local Sales report did not return a complete result for this operator and outlet.');
      }
      return /** @type {HposSalesSummaryDataExpected} */ (summary.data);
    };
    const toCents = (/** @type {unknown} */ value) => {
      const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(String(value ?? ''));
      if (!match) throw new Error('The local card tender total contained an invalid money value.');
      const cents = Number(match[2]) * 100 + Number(String(match[3] || '').padEnd(2, '0') || '0');
      if (!Number.isSafeInteger(cents)) throw new Error('The local card tender total was outside the supported exact-money range.');
      return match[1] === '-' ? -cents : cents;
    };
    (async () => {
      try {
        const first = assertSummary(await window.api?.barLocal?.query?.('reports.sales_summary', { outlet_id: outletId }));
        const businessDate = String(first.period?.to || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || String(first.period?.from || '') !== businessDate) {
          throw new Error('The local Sales report did not provide a single current business date.');
        }
        const data = assertSummary(await window.api?.barLocal?.query?.('reports.sales_summary', {
          outlet_id: outletId, from: businessDate, to: businessDate
        }));
        if (String(data.period?.from || '') !== businessDate || String(data.period?.to || '') !== businessDate || !Array.isArray(data.by_tender)) {
          throw new Error('The local card report for the current business date is incomplete.');
        }
        const tenders = /** @type {unknown[]} */ (data.by_tender).map((/** @type {unknown} */ row) => {
          if (!row || typeof row !== 'object' || Array.isArray(row)
            || typeof (/** @type {Record<string, unknown>} */ (row)).method !== 'string'
            || !/** @type {string} */ ((/** @type {Record<string, unknown>} */ (row)).method).trim()
            || !Object.prototype.hasOwnProperty.call(row, 'amount')) {
            throw new Error('The local card report contained an invalid tender row.');
          }
          return {
            method: /** @type {string} */ ((/** @type {Record<string, unknown>} */ (row)).method).toLowerCase(),
            amountCents: toCents((/** @type {Record<string, unknown>} */ (row)).amount)
          };
        });
        const cents = tenders.filter((row) => row.method === 'card')
          .reduce((sum, row) => sum + row.amountCents, 0);
        if (!Number.isSafeInteger(cents)) throw new Error('The local card total exceeded the supported exact-money range.');
        if (!active) return;
        setLocalCardTotalCents(cents);
        setLocalCardTotalDate(businessDate);
        setLocalCardTotalScopeKey(JSON.stringify([businessId, outletId, actorId, deviceId]));
        setLocalCardReportFresh(true);
        setLocalCardTotalErrorScopeKey('');
      } catch (readError) {
        if (active) {
          setLocalCardTotalError(String((/** @type {HposThrownMessageReadView} */ (readError))?.message || 'The local card total could not be verified.'));
          setLocalCardTotalErrorScopeKey(JSON.stringify([businessId, outletId, actorId, deviceId]));
        }
      }
    })();
    const refreshTimer = window.setInterval(() => {
      setLocalCardRefreshNonce((current) => current + 1);
    }, 60_000);
    return () => {
      active = false;
      window.clearInterval(refreshTimer);
      setLocalCardReportFresh(false);
    };
  }, [activeTab, canViewLocalReports, localBarAuthority, localCardRefreshNonce, healthSettings?.business_id, healthSettings?.businessId, healthSettings?.device_id, healthSettings?.id, healthSettings?.lodge_id, healthSettings?.outlet_id, user?.id]);

  const runNow = async () => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      // The expected string-shaped failure view matches runSyncNow results and the handler's Error.message catch path; IPC values remain unvalidated.
      const result = /** @type {{success?: boolean, error?: string} | null | undefined} */ (await window.api?.sync?.runNow?.());
      if (result?.success === false) throw new Error(result.error || 'Sync could not run.');
      setNotice('Sync check completed.');
      await load();
    } catch (runError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (runError))?.message || 'Sync could not run.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {HposQueueRowExpected | null} [row] The existing empty argument retries all; a selected row carries its original queue ID. */
  const retryFailed = async (row = null) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const ids = row ? [queueId(row)].filter(Boolean) : (details?.failed || []).map(queueId).filter(Boolean);
      const result = /** @type {HposSyncRetryResultExpected | undefined} */ (await window.api?.sync?.retryFailed?.(ids));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Retry could not be queued.'));
      setNotice(`${Number(result?.retried ?? ids.length)} failed operation${Number(result?.retried ?? ids.length) === 1 ? '' : 's'} returned to the existing sync queue.`);
      await load();
    } catch (retryError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (retryError))?.message || 'Failed operations could not be retried.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {HposQueueRowExpected | null} [row] The existing empty argument clears all; a selected row carries its original queue ID. */
  const clearFailedItems = async (row = null) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const rows = row ? [row] : (details?.failed || []);
      if (rows.some((entry) => entry?.isFinancial)) {
        const okToClear = window.confirm(
          'Some of these are financial operations. Clearing stops retries and records the item for manager review. Clear anyway?',
        );
        if (!okToClear) return;
      }
      const ids = rows.map(queueId).filter(Boolean);
      if (row && ids.length === 0) throw new Error('This failed operation has no reference to clear.');
      const result = /** @type {HposSyncClearFailedResultExpected | undefined} */ (await window.api?.sync?.clearFailed?.(row ? ids : undefined));
      if (result?.success === false) throw new Error(/** @type {string} */ (result.error || 'Failed operations could not be cleared.'));
      const removed = Number(result?.removed ?? ids.length ?? 0);
      setNotice(`${removed} cleared operation${removed === 1 ? '' : 's'} recorded for manager review on this computer.`);
      await load();
    } catch (clearError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (clearError))?.message || 'Failed operations could not be cleared.'));
    } finally {
      setRunning(false);
    }
  };

  const discardVoidRecord = async (row) => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const overrideId = row?.id || null;
      if (!overrideId) throw new Error('This void record has no reference to discard.');
      const orderShort = String(row?.order_id || '').slice(0, 8) || 'unknown order';
      const okToDiscard = window.confirm(
        `Discard the unconfirmed void record for order ${orderShort} (${row?.reason || 'no reason recorded'})? The server is checked first — a confirmed void is never discarded. Discarding keeps the server state as-is and records the decision for manager review. Discard anyway?`,
      );
      if (!okToDiscard) return;
      const result = /** @type {HposDiscardVoidResultExpected | undefined} */ (await window.api?.pos?.discardLocalVoidRecord?.(overrideId));
      if (!result?.success) throw new Error(result?.error || 'Void record could not be discarded.');
      setNotice(result?.resolved === 'synced'
        ? 'The server already recorded that void — marked confirmed.'
        : `Void record discarded (${result?.disposition || 'reviewed'}). Recorded for manager review on this computer.`);
      await load();
    } catch (discardError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (discardError))?.message || 'Void record could not be discarded.'));
    } finally {
      setRunning(false);
    }
  };

  const clearIssues = async () => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const result = /** @type {{success?: boolean, error?: string} | undefined} */ (await window.api?.reports?.clearCriticalErrors?.());
      if (result?.success === false) throw new Error(result.error || 'Saved app issues could not be cleared.');
      setCriticalErrors([]);
      setNotice('Saved app issues cleared on this computer.');
      window.dispatchEvent(new Event('saved-app-issues-cleared'));
    } catch (clearError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (clearError))?.message || 'Saved app issues could not be cleared.'));
    } finally {
      setRunning(false);
    }
  };

  const saveHardwareWith = async (next, successMessage = 'POS device settings saved on this computer.') => {
    setRunning(true);
    setNotice('');
    setError('');
    try {
      if (localBarAuthority) {
        if (hardwareVersion === null) throw new Error('Refresh verified local device preferences before saving.');
        const deviceApi = createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') });
        const saved = await deviceApi.save({ settings: next, expectedVersion: hardwareVersion });
        setHardware((current) => ({ ...current, ...saved.settings }));
        setHardwareVersion(saved.version);
        setPendingDevicePreferenceSave(false);
        setNotice('Device preferences saved to this Bar database for the current POS computer. Physical equipment remains untested.');
        return;
      }
      const result = /** @type {{success?: boolean, error?: string, settings?: import('../../../../shared/desktopIpcContracts.js').PosHardwareSettings} | undefined} */ (await window.api?.pos?.saveHardwareSettings?.(next));
      if (result?.success === false) throw new Error(result.error || 'Device settings could not be saved.');
      if (result?.settings) setHardware(result.settings);
      else setHardware(next);
      setNotice(successMessage);
    } catch (saveError) {
      if (localBarAuthority) {
        try {
          const deviceApi = createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') });
          setPendingDevicePreferenceSave(Boolean(await deviceApi.pending()));
        } catch { setPendingDevicePreferenceSave(false); }
      }
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (saveError))?.message || 'Device settings could not be saved.'));
    } finally {
      setRunning(false);
    }
  };

  const saveHardware = async () => saveHardwareWith(hardware);

  const recoverDevicePreferenceSave = async () => {
    setRunning(true);
    setError('');
    setNotice('');
    try {
      const deviceApi = createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') });
      const saved = await deviceApi.retryPending();
      if (!saved) throw new Error('No saved device preference operation is waiting for recovery. Refresh the device settings.');
      setHardware((current) => ({ ...current, ...saved.settings }));
      setHardwareVersion(saved.version);
      setPendingDevicePreferenceSave(false);
      setNotice('The exact saved device preference request is confirmed. Physical equipment remains untested.');
    } catch (recoveryError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (recoveryError))?.message || 'The saved device change is still unresolved. Keep it and retry the same recovery action.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {HposDisplayKind} kind */
  const pinFieldForKind = (kind) => kind === 'bar'
    ? 'display_bar_display_id'
    : kind === 'kitchen'
      ? 'display_kitchen_display_id'
      : 'display_customer_display_id';

  /** @param {HposDisplayKind} kind @param {string} displayId @param {string | undefined} displayLabel */
  const pinDisplay = async (kind, displayId, displayLabel) => {
    const field = pinFieldForKind(kind);
    const name = kind === 'customer' ? 'Customer display' : kind === 'bar' ? 'Bar board' : 'Kitchen board';
    // Pin onto freshly loaded settings, not the on-screen form: pinning must
    // never silently commit half-typed edits elsewhere on this page.
    const fresh = localBarAuthority
      ? await createLocalHposDevicePreferencesApi(window.api?.barLocal, { outletId: String(settings?.outlet_id || '') }).load().catch(() => null)
      : await Promise.resolve(window.api?.pos?.getHardwareSettings?.()).catch(() => null);
    const base = fresh && typeof fresh === 'object' ? (fresh.settings || fresh) : {};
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
    const kinds = /** @type {HposDisplayKind[]} */ (barOnly ? ['customer', 'bar'] : ['customer', 'kitchen', 'bar']);
    const pinned = kinds.filter((kind) => hardware[pinFieldForKind(kind)]);
    if (pinned.length === 0) {
      setError('No display is pinned yet. Pin each screen below first.');
      return;
    }
    setRunning(true);
    try {
      for (const kind of pinned) {
        const displayId = hardware[pinFieldForKind(kind)];
        const result = /** @type {HposOpenDisplayResultExpected | undefined} */ (localBarAuthority
          ? await window.api?.barLocal?.openDisplay?.(kind, { displayId, fullScreen: displayFullScreen })
          : await window.api?.pos?.openDisplay?.(kind, { displayId, fullScreen: displayFullScreen }));
        if (result?.success === false) throw new Error(result.error || `${kind} display could not be opened.`);
      }
      setNotice(`Reopened ${pinned.length} pinned display${pinned.length === 1 ? '' : 's'} on ${pinned.length === 1 ? 'its' : 'their'} pinned screen${displayFullScreen ? ' full screen' : ''}.`);
    } catch (reopenError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (reopenError))?.message || 'Pinned displays could not be reopened.'));
    } finally {
      setRunning(false);
    }
  };

  const testHardware = async (kind) => {
    if (localBarAuthority) {
      setNotice('Local hardware preferences can be saved here. Physical receipt, drawer and terminal tests remain for on-site equipment qualification.');
      return;
    }
    setRunning(true);
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposHardwareTestResultExpected | null | undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.(kind)).catch(() => null));
      if (!result) throw new Error('Device test is unavailable in this app build.');
      // Manual card mode is not a failure: nothing to test, machine as usual.
      if (result?.success === false && result?.manual === true) {
        setNotice(result.error || 'Manual mode: nothing to test — charge on the machine as usual.');
        return;
      }
      if (result?.success === false) throw new Error(result.error || result.message || 'Device test failed.');
      setNotice(result?.message || `${kind.replaceAll('-', ' ')} test completed.`);
    } catch (testError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (testError))?.message || 'Device test failed.'));
    } finally {
      setRunning(false);
    }
  };

  /** @param {HposDisplayKind} kind @param {string} displayId @param {boolean} [fullScreen] */
  const openDisplay = async (kind, displayId, fullScreen = true) => {
    setNotice('');
    setError('');
    try {
      const result = /** @type {HposOpenDisplayResultExpected | undefined} */ (localBarAuthority
        ? await window.api?.barLocal?.openDisplay?.(kind, { displayId, fullScreen })
        : await window.api?.pos?.openDisplay?.(kind, { displayId, fullScreen }));
      if (result?.success === false) throw new Error(result.error || 'Display could not be opened.');
      setNotice(`${kind === 'customer' ? 'Customer' : kind === 'bar' ? 'Bar' : 'Kitchen'} display opened${fullScreen ? ' full screen' : ''}.`);
    } catch (displayError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (displayError))?.message || 'Display could not be opened.'));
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
      const result = /** @type {HposHardwareTestResultExpected | undefined} */ (await window.api?.pos?.testHardware?.('drawer'));
      if (result?.success === false) throw new Error(result.error || result.message || 'Cash drawer test failed.');
      setNotice(result?.message || 'Cash drawer test completed.');
    } catch (drawerError) {
      setError(/** @type {string} */ ((/** @type {HposThrownMessageReadView} */ (drawerError))?.message || 'Cash drawer test failed.'));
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
    const outcomes = [];
    try {
      const receipt = /** @type {HposHardwareTestResultExpected | null | undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('receipt')).catch(() => null));
      outcomes.push(receipt?.success === false
        ? `Receipt: ${receipt?.error || 'failed'}`
        : receipt?.verified === false
          ? `Receipt: set up, not proven — use Test receipt to print a real page (${receipt?.message || 'Windows printer mode'})`
          : `Receipt: ${receipt?.message || 'ok'}`);
      if (hardware.cash_drawer_enabled === true && hardware.cash_drawer_manual !== true) {
        const drawer = /** @type {HposHardwareTestResultExpected | null | undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('drawer')).catch(() => null));
        outcomes.push(`Drawer: ${drawer?.success === false ? drawer?.error || 'failed' : drawer?.message || 'ok'}`);
      } else {
        outcomes.push(hardware.cash_drawer_manual === true ? 'Drawer: manual drawer — no kick test' : 'Drawer: skipped (not enabled)');
      }
      const terminal = /** @type {HposHardwareTestResultExpected | null | undefined} */ (await Promise.resolve(window.api?.pos?.testHardware?.('payment-terminal')).catch(() => null));
      outcomes.push(terminal?.success === false && terminal?.manual === true
        ? `Card terminal: manual mode — nothing to test (${terminal?.error || 'charge on the machine as usual'})`
        : `Card terminal: ${terminal?.success === false ? terminal?.error || 'failed' : terminal?.message || 'ok'}`);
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
      const result = /** @type {HposHardwareTestResultExpected | undefined} */ (await window.api?.pos?.openCashDrawer?.({ reason: `manual_no_sale: ${reason}` }));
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
        Promise.resolve(window.api?.sync?.getStatus?.()).catch(() => null) || null,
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
        { label: 'Internet', ok: syncStatus?.isOnline !== false, detail: syncStatus?.isOnline !== false ? 'Online.' : 'Offline — keep selling, work sends later.' },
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
  /** @type {HposDisplayKind[]} */
  const pinnedKinds = barOnly ? ['customer', 'bar'] : ['customer', 'kitchen', 'bar'];
  /** @param {HposDisplayKind} kind */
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

  const pending = Number(status?.pending ?? details?.pendingCount ?? 0);
  const failed = Number(status?.failed ?? details?.failedCount ?? 0);
  const online = status?.isOnline !== false;
  const cards = useMemo(
    () => [
      { label: 'Connection', value: online ? 'Online' : 'Offline', icon: online ? Wifi : CloudOff, tone: online ? 'success' : 'danger', detail: online ? 'Server-backed work is available.' : 'Approved offline contracts remain available.' },
      { label: 'Waiting to sync', value: pending, icon: Database, tone: pending ? 'warning' : 'success', detail: pending ? 'Saved operations are awaiting confirmation.' : 'No queued work is waiting.' },
      { label: 'Needs attention', value: failed, icon: AlertTriangle, tone: failed ? 'danger' : 'success', detail: failed ? 'Failed operations require manager review.' : 'No failed operations detected.' },
      { label: 'Last confirmed sync', value: status?.lastSuccessfulSyncAt ? new Date(status.lastSuccessfulSyncAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Not yet', icon: Server, tone: 'neutral', detail: 'Most recent server-confirmed sync on this computer.' },
    ],
    [failed, online, pending, status],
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

  const tabs = /** @type {HposHealthTabExpected[]} */ (localBarAuthority
    ? [
      ['checks', 'Daily checks', ClipboardCheck, (openChecklist.length - openDone) + (closeChecklist.length - closeDone)],
      ['local', dataManagementMode ? 'Data & backup' : 'Local recovery', Database, 0],
      ['devices', 'Devices & displays', Settings2, displays.length],
    ]
    : [
      ['sync', 'Sync & queue', Database, failed + pending],
      ['issues', 'App issues', AlertTriangle, criticalErrors.length],
      ['devices', 'Devices & displays', Settings2, displays.length],
      ['checks', 'Daily checks', ClipboardCheck, (openChecklist.length - openDone) + (closeChecklist.length - closeDone)],
      ...(canAudit ? [['audit', 'POS audit trail', ListChecks, audit.length]] : []),
    ]);

  return (
    <div className="hpos-page-frame hpos-health-page">
      <HposPageHero
        eyebrow="Reliability & devices"
        title={dataManagementMode ? 'Data & backup' : 'System health'}
        description={dataManagementMode ? 'Create encrypted local backups, transfer the verified local catalogue by spreadsheet, and verify recovery using this Bar’s PostgreSQL authority. Spreadsheet transfer stays inside the local authority and never contacts the cloud.' : localBarAuthority ? 'Keep the Bar database, daily routines, backups and recovery readiness visible from this control desk.' : barOnly ? 'Keep bar sales sync, receipt hardware, displays and the operational audit trail visible from one control desk.' : 'Keep server sync, receipt hardware, customer-facing screens, and the local POS audit trail visible from one restaurant control desk.'}
        actions={<HposButton icon={RefreshCw} className={loading ? 'is-loading' : ''} onClick={() => { void load(); if (localBarAuthority && activeTab === 'checks') setLocalCardRefreshNonce((current) => current + 1); }} disabled={loading}>Refresh</HposButton>}
      />
      {error && <HposNotice tone="error">{error}</HposNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}

      <div className="hpos-control-tabs" role="tablist" aria-label="System health sections">
        {tabs.map(([id, label, Icon, count]) => (
          <button key={id} type="button" role="tab" aria-selected={activeTab === id} className={activeTab === id ? 'is-active' : ''} onClick={() => setActiveTab(id)}>
            <Icon size={15} /> {label} <span>{count}</span>
          </button>
        ))}
      </div>

      {activeTab === 'sync' && (
        <>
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
              <div><h2>Operation queue</h2><p>Retries keep the original operation identifiers and payloads. Clearing stops retries and records the item for manager review.</p></div>
              {canSync && <HposButton tone="primary" icon={RefreshCw} onClick={runNow} disabled={running}>{running ? 'Working…' : 'Sync now'}</HposButton>}
            </div>
            {(details?.failed || []).length > 0 && (
              <div className="hpos-sync-list">
                <header><strong>Failed operations</strong>{canSync && <span className="hpos-sync-header-actions"><HposButton onClick={() => retryFailed()} disabled={running}>Retry all failed</HposButton><HposButton onClick={() => clearFailedItems()} disabled={running}>Clear all failed</HposButton></span>}</header>
                {(details?.failed || []).map((row) => (
                  <article key={queueId(row) || JSON.stringify(row)}>
                    <span className="hpos-health-icon is-danger"><AlertTriangle size={17} /></span>
                    <div><strong>{String(row.table || row.type || 'Operation').replaceAll('_', ' ')}</strong><p>{row.displayError || row.lastError || 'This operation did not sync.'}</p><small>{row.isFinancial ? 'Financial operation · preserve for review' : row.dependencyLabel || 'Operational item'}</small></div>
                    {row.isFinancial && <HposStatusBadge tone="danger">Financial</HposStatusBadge>}
                    {canSync && <span className="hpos-sync-row-actions"><HposButton onClick={() => retryFailed(row)} disabled={running}>Retry</HposButton><HposButton onClick={() => clearFailedItems(row)} disabled={running}>Clear</HposButton></span>}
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
                    {canSync && <span className="hpos-sync-row-actions"><HposButton onClick={() => discardVoidRecord(row)} disabled={running}>Discard</HposButton></span>}
                  </article>
                ))}
              </div>
            )}
            {!loading && !(details?.failed || []).length && !(details?.pending || []).length && unsyncedVoids.length === 0 && (
              <HposEmptyState icon={CheckCircle2} title="Operation queue is clear" description="No pending or failed operations are waiting on this computer." />
            )}
          </section>
          <section className="hpos-sync-desk" aria-label="Other tills on this network">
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
          </section>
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
              <div className="hpos-sync-list">
                {criticalErrors.map((entry, index) => (
                  <article key={entry.id || `${entry.at || 'issue'}-${index}`}>
                    <span className={`hpos-health-icon is-${issueTone(entry)}`}><AlertTriangle size={17} /></span>
                    <div>
                      <strong>{issueLabel(entry)}</strong>
                      <p>{entry.message || 'No message recorded.'}</p>
                      <small>{issueTime(entry.at)}</small>
                      {entry.details && typeof entry.details === 'object' && Object.keys(entry.details).length > 0 && (
                        <details className="hpos-issue-details">
                          <summary>Show context</summary>
                          <pre>{JSON.stringify(entry.details, null, 2)}</pre>
                        </details>
                      )}
                    </div>
                    <HposStatusBadge tone={issueTone(entry)}>{issueTone(entry) === 'danger' ? 'Error' : 'Note'}</HposStatusBadge>
                  </article>
                ))}
              </div>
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

      {activeTab === 'devices' && (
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
          <div className="hpos-section-heading"><span><ListChecks size={18} /></span><div><h2>{barOnly ? 'Bar audit trail' : 'POS audit trail'}</h2><p>Recent sales, cash, stock and operator events recorded on this device and queued for authoritative sync where required.</p></div></div>
          {audit.length === 0 ? <HposEmptyState icon={ListChecks} title="No audit events found" description="POS actions will appear here as they are recorded." /> : (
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
