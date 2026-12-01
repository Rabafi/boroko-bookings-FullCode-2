// @ts-check
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle, ClipboardCheck, ExternalLink, RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router';
import { HposButton, HposNotice, HposPageHero, HposStatusBadge } from './HposUi';
import { useSettings } from '../../app-context';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import { parseBarLocalSetupReadiness } from './bar-local/hposSetupReadiness.js';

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
  ['tax_service', 'Tax & receipt settings', 'Confirm the tax and service-charge treatment printed on every receipt.', '/settings'],
  ['outlets', 'Selling outlet', 'Confirm the outlet where this till sells and holds stock.', '/settings'],
  ['staff_accounts', 'Staff accounts', 'Add each bartender, cashier and manager who needs to use this till.', '/staff'],
  ['staff_roles', 'Least-privilege roles', 'Assign each active team member the least access needed for their bar duty.', '/staff'],
  ['staff_pins', 'Private staff PINs', 'Set a private attendance/POS PIN for each team member who will use the shared till.', '/staff'],
  ['modifiers_combos', 'Stock catalogue', 'Add the bottles, kegs, mixers, packaged snacks and prepared portions you count.', '/hpos/stock'],
  ['menu_categories', 'Product sections', 'Create clear sections such as Beer, Spirits, Softs, Wine, Snacks and Simple Food.', '/hpos/menu'],
  ['menu_pricing', 'Products & prices', 'Add every sellable product with a positive price and availability.', '/hpos/menu'],
  ['inventory', 'Product-to-stock links', 'Link each product to the exact counted stock item it consumes.', '/hpos/menu'],
  ['payments_tips', 'Supervised test sale', 'Run a paid test sale and verify its tender and receipt in Sales.', '/hpos/pos'],
  ['receipt_hardware', 'Till devices', 'Open System Health → Devices and complete a successful real receipt, drawer or terminal test on this POS computer.', '/hpos/system-health?tab=devices'],
  ['daily_checklists', 'Cash-up proof', 'Submit and approve a test cash-up so the opening float and handover are proven.', '/hpos/cash'],
  ['first_completed_shift', 'First completed shift', 'Clock a team member in with their private PIN, then complete and clock out the first supervised bar shift.', '/hpos/team'],
];

// Display-only grouping of the 14 Bar stages into 6 first-run sections.
// Stage keys, evidence, progress math and retirement behavior are unchanged.
const BAR_STAGE_GROUPS = [
  { title: 'Venue', keys: ['business_profile', 'tax_service', 'outlets'] },
  { title: 'Team', keys: ['staff_accounts', 'staff_roles', 'staff_pins'] },
  { title: 'Stock & products', keys: ['modifiers_combos', 'menu_categories', 'menu_pricing', 'inventory'] },
  { title: 'First sale', keys: ['payments_tips', 'receipt_hardware'] },
  { title: 'Cash control', keys: ['daily_checklists'] },
  { title: 'Go live', keys: ['first_completed_shift'] },
];

export default function HposSetupReadiness() {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const barOnly = isBarOnlyMode(settings);
  const localAuthority = settings?.authority_mode === 'bar_local';
  const stages = barOnly ? BAR_STAGES : STAGES;
  const [rows, setRows] = useState([]);
  const [readStatus, setReadStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [localReadiness, setLocalReadiness] = useState(/** @type {ReturnType<typeof parseBarLocalSetupReadiness>|null} */ (null));

  const load = useCallback(async () => {
    setLoading(true); setError(''); setReadStatus(null); setLocalReadiness(null);
    try {
      if (localAuthority) {
        const result = await window.api?.barLocal?.refreshReadiness?.();
        if (!result) throw new Error('The local Bar service did not return readiness evidence.');
        setLocalReadiness(parseBarLocalSetupReadiness(result));
        setRows([]);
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
      setLocalReadiness(null);
      setReadStatus({ source: 'unavailable', complete: false, online: null, rows: [], error: loadError?.message || 'Setup evidence could not be verified.' });
      setError(loadError?.message || 'Setup progress could not be loaded.');
    } finally { setLoading(false); }
  }, [barOnly, localAuthority]);

  useEffect(() => { load(); }, [load]);
  const latest = useMemo(() => new Map(rows.map((row) => [row.stage_key, row])), [rows]);
  const readComplete = readStatus?.complete === true;
  const completed = readComplete ? stages.filter(([key]) => latest.get(key)?.detected === true).length : 0;

  useEffect(() => {
    if (loading || !readComplete || completed !== stages.length) return undefined;
    const timer = setTimeout(() => navigate('/hpos/manage', { replace: true }), 3500);
    return () => clearTimeout(timer);
  }, [completed, loading, navigate, readComplete, stages.length]);

  const renderStage = ([key, title, description, route], index) => {
    const row = latest.get(key); const done = readComplete && row?.detected === true;
    const completedAt = row?.completed_at ? new Date(row.completed_at) : null;
    const completedLabel = readComplete && completedAt && !Number.isNaN(completedAt.getTime())
      ? `Authoritative evidence completed ${completedAt.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.`
      : (done ? 'Evidence is present; completion time is not available from the source record.' : '');
    const evidenceLabel = readComplete
      ? (row?.evidence || 'Checking configuration evidence…')
      : (row?.evidence ? `Last known evidence (not verified): ${row.evidence}` : 'Evidence unavailable until an online server read succeeds.');
    return <article key={key} className={done ? 'is-done' : ''}>
      <span className="hpos-setup-stage-number">{done ? <CheckCircle2 size={18} /> : String(index + 1).padStart(2, '0')}</span>
      <div><h2>{title}</h2><p><strong>How:</strong> {description}</p><small>{evidenceLabel}</small>{completedLabel && <small>{completedLabel}</small>}</div>
      <HposStatusBadge tone={done ? 'success' : 'warning'}>{done ? 'Detected' : readComplete ? 'Not detected' : 'Not verified'}</HposStatusBadge>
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
    <HposPageHero eyebrow="New venue setup" title={barOnly ? 'Bar setup readiness' : 'Restaurant setup readiness'} description={localAuthority ? 'Check the core local authority gates that allow this Bar to trade. This service check does not certify hardware, cash-up, or full venue commissioning.' : barOnly ? 'A focused path from empty till to safe first sale. Each stage advances only when the underlying setup evidence exists.' : 'An evidence-based 20-stage path from first configuration to a safe go-live. A stage only advances when the system detects its underlying setup data.'} actions={<HposButton icon={RefreshCw} onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton>} />
    {localAuthority ? (
      <section className="hpos-setup-stage-list" aria-busy={loading} aria-label="Local Bar authority readiness">
        {error && <HposNotice tone="error">{error}</HposNotice>}
        {loading ? <div className="hpos-list-loading">Checking the local Bar authority…</div> : localReadiness ? (
          <>
            <HposNotice tone={localReadiness.readiness.ready ? 'success' : 'warning'}>
              {localReadiness.readiness.ready
                ? 'The local authority confirms its core trading gates: the authority is commissioned, an active staff account and active product exist, and required database durability checks pass. This does not confirm full venue setup or hardware readiness.'
                : needsFirstProductOnly
                  ? 'The local Bar is connected and authenticated. Trading setup is waiting for the first product; add it in Products, then refresh. This empty catalogue does not block local service, backup or recovery status.'
                  : localTradingSetupOnly && !hasLocalServiceFault
                    ? 'The local Bar is connected and authenticated, but trading setup is incomplete. Resolve the setup items below, then refresh. Local maintenance and recovery status remain separate.'
                    : 'The local authority has blocked trading because one or more authority, staff, catalogue or durability gates are not satisfied. Resolve the listed items, then refresh.'}
            </HposNotice>
            <section className="hpos-setup-summary">
              <div><ClipboardCheck size={24} /><span><small>Local service</small><strong>{hasLocalServiceFault ? 'Blocked' : 'Connected'}</strong></span><span><small>Trading setup</small><strong>{localReadiness.readiness.ready ? 'Ready' : localTradingSetupOnly ? 'Setup needed' : 'Blocked'}</strong></span></div>
              <div className="hpos-setup-local-evidence"><p>Source: authenticated local authority · Cloud reporting: disabled · Commit sequence: {localReadiness.readiness.commit_sequence}</p></div>
            </section>
            {localReadiness.blockers.length > 0 && <section className="hpos-setup-stage-list" aria-label="Local trading blockers">
              {localReadiness.blockers.map((blocker) => <article key={blocker.code}>
                <span className="hpos-setup-stage-number"><Circle size={18} /></span>
                <div><h2>{blocker.label}</h2><small>{blocker.code === 'empty_catalogue' ? 'First product required before trading.' : blocker.code === 'no_active_staff' ? 'An active staff account is required before trading.' : `Authority check: ${blocker.code}`}</small></div>
                <HposStatusBadge tone={['empty_catalogue', 'no_active_staff'].includes(blocker.code) ? 'warning' : 'danger'}>{['empty_catalogue', 'no_active_staff'].includes(blocker.code) ? 'Setup needed' : 'Blocked'}</HposStatusBadge>
                <div className="hpos-setup-stage-actions"><HposButton icon={ExternalLink} onClick={() => navigate(blocker.route)}>{blocker.code === 'empty_catalogue' ? 'Add first product' : 'Review'}</HposButton></div>
              </article>)}
            </section>}
            {localReadiness.readiness.ready && <HposNotice>Core service gates pass. Continue the venue setup checklist on Manage and verify till hardware before opening a live shift.</HposNotice>}
          </>
        ) : <HposNotice tone="warning">Local readiness was not verified. Refresh before relying on this page.</HposNotice>}
      </section>
    ) : <>
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {!loading && readStatus && readStatus.complete !== true && <HposNotice tone="warning">Setup evidence is not verified{readStatus.online === false ? ' because this POS is offline' : ''}. {readStatus.error || 'Reconnect and refresh before treating any stage as complete.'}</HposNotice>}
    {notice && <HposNotice>{notice}</HposNotice>}
    {!loading && readComplete && completed === stages.length && <HposNotice>All setup evidence is present. This readiness board will now retire from Manage.</HposNotice>}
    <section className="hpos-setup-summary"><div><ClipboardCheck size={24} /><span><small>{loading ? 'Checking setup evidence' : readComplete ? 'Setup complete' : 'Setup evidence not verified'}</small><strong>{loading ? '—' : readComplete ? `${completed} / ${stages.length}` : '—'}</strong></span></div><div><span className="hpos-setup-progress"><i style={{ width: `${readComplete ? (completed / stages.length) * 100 : 0}%` }} /></span><p>{loading ? 'Checking authoritative server evidence…' : !readComplete ? 'Completion is blocked until authoritative server evidence is available.' : completed === stages.length ? 'All setup stages are confirmed.' : `${stages.length - completed} stage${stages.length - completed === 1 ? '' : 's'} still need manager confirmation.`}</p></div></section>
    <section className="hpos-setup-stage-list" aria-busy={loading}>
      {barOnly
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
    </>}
  </div>;
}
