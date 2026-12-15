// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelfHealingRetry } from '../../utils/selfHealingRetry';
import { useNavigate } from 'react-router';
import {
  AlertTriangle,
  BriefcaseBusiness,
  CheckCircle2,
  Circle,
  ClipboardList,
  DollarSign,
  ExternalLink,
  Package,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useAccess, useAuth, useSettings } from '../../app-context';
import { createLocalHposControlApi } from './bar-local/hposControlApi.js';
import { canAccessCapability } from '../../../../shared/accessControl';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';
import {
  HposButton,
  HposEmptyState,
  HposNotice,
  HposPageHero,
  HposStatusBadge,
} from './HposUi';
import { createLocalHposControlApi } from './bar-local/hposControlApi.js';


/**
 * Read views mirror the existing SQL/cache producer fields consumed below.
 * The IPC/RPC JSON and persisted cache rows are not validated by these types.
 * @typedef {{id: string, completed?: boolean, is_completed: boolean, text?: string|null, item_label: string, label?: string|null, _pending_sync?: boolean, checklist_id?: string, item_id?: string, expected_version?: number}} HposChecklistItemExpectedView
 * @typedef {{id: string, name?: string|null, type?: string|null, checklist_type: string, items: HposChecklistItemExpectedView[]}} HposChecklistExpectedView
 * @typedef {{id: string, category: string, severity: string, message: string|null, created_at: string, is_resolved: boolean, acknowledged_at: string|null, acknowledged_by: string|null|undefined, acknowledgement_reason: string|null, resolved_at: string|null, resolved_by: string|null|undefined, resolved_reason: string|null, title?: string|null, detail?: string|null, description?: string|null}} HposAlertExpectedView
 * @typedef {{template_key: string, name: string}} HposBarChecklistTemplateExpectedView
 * @typedef {{id: string, created_at: string, title: string, incident_type: string, description: string|null, severity: string, status?: string, version?: number, incident_date?: string}} HposIncidentExpectedView
 * @typedef {HposIncidentExpectedView|(HposIncidentCreateResultExpectedView & {id: string})} HposIncidentDisplayExpectedView
 * @typedef {'stock'|'financial'|'compliance'|'operational'} HposAlertCategory
 * @typedef {{success: boolean, error?: string|null, offline?: boolean, id?: string|null, acknowledged_at?: string|null, acknowledged_by?: string|null, resolved_at?: string|null, resolved_by?: string|null}} HposActionExpectedView
 * @typedef {HposActionExpectedView & {incident?: HposIncidentExpectedView|null}} HposIncidentCreateResultExpectedView
 * @typedef {{message?: string}|null|undefined} HposCaughtErrorExpectedView
 * @typedef {{title: string, incident_type: string, description: string, severity: string}} HposIncidentForm
 * @typedef {{onClose: () => void, localApi?: ReturnType<typeof createLocalHposControlApi>|null, onLogged?: (created: HposIncidentExpectedView|HposIncidentCreateResultExpectedView|null, outcome?: 'created'|'confirmed') => void, onNotice?: (message: string) => void, onError?: (message: string) => void}} HposIncidentLogModalProps
 * @typedef {{categories: string[], value: string, onChange: (value: string) => void, severity: string, onSeverityChange: (value: string) => void, showResolved: boolean, onToggleResolved: () => void}} HposAlertToolbarProps
 */

/** @param {HposChecklistItemExpectedView} item */
/** @param {HposChecklistItemExpectedView} item */
const isComplete = (item) => item.completed === true || item.is_completed === true;

/** @param {HposChecklistItemExpectedView} item @returns {string} */
const itemLabel = (item) => item.text || item.item_label || item.label || 'Checklist item';
const mapLocalChecklist = (row) => {
  const items = Array.isArray(row?.items) ? row.items : [];
  return {
    ...row,
    id: row?.checklist_id,
    name: row?.template_name || row?.checklist_type || 'Daily checklist',
    items: items.map((item) => ({
      ...item,
      id: item?.item_id,
      is_completed: item?.completed === true,
      text: item?.label,
      _checklist_id: row?.checklist_id,
      _version: row?.version
    }))
  };
};

export default function HposControl() {
  const navigate = useNavigate();
  const access = useAccess();
  const { settings } = useSettings();
  const { user } = useAuth();
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const localControlApi = useMemo(() => {
    if (!localAuthority || !settings?.outlet_id || !user?.id) return null;
    try {
      return createLocalHposControlApi({
        bridge: window.api.barLocal,
        businessId: settings?.lodge_id || settings?.id,
        outletId: settings?.outlet_id
      });
    } catch { return null; }
  }, [localAuthority, settings?.lodge_id, settings?.id, settings?.outlet_id, user?.id]);
  const barOnly = isBarOnlyMode(settings);
  const localAuthority = settings?.authority_mode === 'bar_local';
  const canManage = canAccessCapability(access, 'pos.manage');
  // Incident log is a Bar POS base feature (incident_log): it must stay
  // reachable from this base-visible board even without the Growth add-on.
  // BusinessControl's Control & safety tab remains the Growth analytics home.
  // The local contract gates incidents on pos.manage (registry
  // control.incidents.list/log/resolve); cloud capability names only apply
  // outside local authority (R16).
  const canViewIncidents = localAuthority ? canManage : canAccessCapability(access, 'incident_log.view');
  const canLogIncidents = localAuthority ? canManage : (canAccessCapability(access, 'incident_log.manage') || canManage);
  const [checklists, setChecklists] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [alertHistory, setAlertHistory] = useState([]);
  const [barTemplates, setBarTemplates] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [incidentModalOpen, setIncidentModalOpen] = useState(false);
  const [alertCategory, setAlertCategory] = useState('all');
  const [alertSeverity, setAlertSeverity] = useState('all');
  const [showResolved, setShowResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [activeTab, setActiveTab] = useState('checklists');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const alertOperationIds = useRef(/** @type {Map<string, string>} */ (new Map()));
  const checklistOperationIds = useRef(/** @type {Map<string, string>} */ (new Map()));
  const localApi = useMemo(() => localAuthority ? createLocalHposControlApi({
    bridge: window.api.barLocal,
    businessId: String(settings?.lodge_id || settings?.business_id || ''),
    outletId: String(settings?.outlet_id || '')
  }) : null, [localAuthority, settings?.lodge_id, settings?.business_id, settings?.outlet_id]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    setActionError('');
    try {
      if (localControlApi) {
        const [checklistRows, templateRows, incidentRows] = await Promise.all([
          localControlApi.listChecklists(),
          localControlApi.listTemplates(),
          canViewIncidents ? localControlApi.listIncidents({}) : Promise.resolve([]),
        ]);
        setChecklists((Array.isArray(checklistRows) ? checklistRows : []).map(mapLocalChecklist));
        setBarTemplates(Array.isArray(templateRows) ? templateRows : []);
        setIncidents(Array.isArray(incidentRows) ? incidentRows : []);
        // Exception alerts are generated by the cloud workspace; a local Bar
        // has no local producer and must not call the cloud for them.
        setAlerts([]);
        setAlertHistory([]);
        return;
      }
      if (barOnly) {
        // Best-effort seed: templates load from cache offline.
        await window.api?.pos?.seedBarChecklistTemplates?.().catch(() => null);
      }
      const [checklistResult, alertResult, historyResult, templateResult, incidentResult] = await Promise.all([
        window.api?.pos?.getChecklists?.() ?? [],
        window.api?.pos?.getActiveAlerts?.() ?? [],
        window.api?.pos?.getAlertHistory?.({ includeResolved: true }) ?? [],
        barOnly ? (window.api?.pos?.getBarChecklistTemplates?.() ?? []) : [],
        canViewIncidents ? (window.api?.incidents?.getAll?.() ?? []) : [],
      ]);
      // SQL/cache/API shapes remain unvalidated. The guards prove only array-ness; these local views describe rows consumed below.
      setChecklists(Array.isArray(checklistResult) ? /** @type {HposChecklistExpectedView[]} */ (checklistResult) : []);
      setAlerts(Array.isArray(alertResult) ? /** @type {HposAlertExpectedView[]} */ (alertResult) : []);
      setAlertHistory(Array.isArray(historyResult) ? /** @type {HposAlertExpectedView[]} */ (historyResult) : []);
      setBarTemplates(Array.isArray(templateResult) ? /** @type {HposBarChecklistTemplateExpectedView[]} */ (templateResult) : []);
      setIncidents(Array.isArray(incidentResult) ? /** @type {HposIncidentDisplayExpectedView[]} */ (incidentResult) : []);
    } catch (error) {
      setLoadFailed(true);
      setActionError(error?.message || 'Control information could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [barOnly, canViewIncidents, localControlApi]);

  useEffect(() => {
    load();
  }, [load]);

  // Self-heal a failed first load (this screen previously had no retry at all).
  useSelfHealingRetry({ active: loadFailed && !busyId && !loading, retry: load });

  const openItems = useMemo(
    () => checklists.reduce((count, checklist) => count + (checklist.items || []).filter((item) => !isComplete(item)).length, 0),
    [checklists],
  );

  /** @param {HposChecklistItemExpectedView} item */
  const toggleChecklistItem = async (item) => {
    if (isComplete(item) || !item.id || !canManage) return;
    setBusyId(item.id);
    setActionError('');
    setNotice('');
    try {
      if (localControlApi) {
        await localControlApi.setChecklistItem({ checklist_id: item._checklist_id, item_id: item.id, expected_version: item._version });
        await load();
        setNotice(`Completed: ${itemLabel(item)}`);
        return;
      }
      const result = await window.api?.pos?.completeChecklistItem?.({ itemId: item.id });
      if (!result?.success) throw new Error(result?.error || 'Could not complete this item.');
      setChecklists((previous) =>
        previous.map((checklist) => ({
          ...checklist,
          items: (checklist.items || []).map((entry) =>
            entry.id === item.id ? { ...entry, completed: true, is_completed: true, _pending_sync: result?.offline === true ? true : entry?._pending_sync } : entry,
          ),
        })),
      );
      setNotice(result?.offline === true ? `Completed (sends when online): ${itemLabel(item)}` : `Completed: ${itemLabel(item)}`);
    } catch (error) {
      setActionError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not complete this item.');
    } finally {
      setBusyId('');
    }
  };

  /** @param {HposBarChecklistTemplateExpectedView} template */
  const createTemplateChecklist = async (template) => {
    if (!template?.template_key || !canManage) return;
    setBusyId(`template:${template.template_key}`);
    setActionError('');
    try {
      if (localControlApi) {
        await localControlApi.startChecklist(template.template_key);
        setNotice(`${template.name || 'Bar checklist'} started.`);
        await load();
        return;
      }
      const operationId = checklistOperationIds.current.get(template.template_key) || crypto.randomUUID();
      checklistOperationIds.current.set(template.template_key, operationId);
      // The RPC returns a JSON result and the offline path returns its explicit queued envelope.
      const result = /** @type {HposActionExpectedView|null|undefined} */ (await window.api?.pos?.createBarChecklistFromTemplate?.({ templateKey: template.template_key, operationId }));
      if (!result?.success) throw new Error(result?.error || 'Could not start this checklist.');
      // Offline the checklist is queued: keep the operation id so retries
      // replay the same key instead of starting a duplicate checklist.
      if (result?.offline !== true) checklistOperationIds.current.delete(template.template_key);
      setNotice(result?.offline === true ? `${template.name || 'Bar checklist'} started (sends when online).` : `${template.name || 'Bar checklist'} started.`);
      const refreshed = await window.api?.pos?.getChecklists?.();
      setChecklists(Array.isArray(refreshed) ? refreshed : []);
    } catch (error) {
      setActionError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not start this checklist.');
    } finally {
      setBusyId('');
    }
  };

  /** @param {HposAlertExpectedView} alert */
  const acknowledgeAlert = async (alert) => {
    if (!alert.id || !canManage) return;
    const reason = window.prompt('Why is this alert being acknowledged for follow-up?', alert.acknowledgement_reason || '');
    if (!reason || reason.trim().length < 3) return;
    setBusyId(`ack:${alert.id}`);
    setActionError('');
    setNotice('');
    try {
      const operationId = alertOperationIds.current.get(`ack:${alert.id}`) || crypto.randomUUID();
      alertOperationIds.current.set(`ack:${alert.id}`, operationId);
      // Main returns the RPC JSON result unchanged, or the handler failure envelope.
      const result = /** @type {HposActionExpectedView|null|undefined} */ (await window.api?.pos?.acknowledgeAlert?.(alert.id, reason.trim(), operationId));
      if (!result?.success) throw new Error(result?.error || 'Could not acknowledge this alert.');
      if (!result.acknowledged_at) throw new Error('The server did not return acknowledgement evidence. Refresh and retry the original action.');
      const acknowledgedAt = result.acknowledged_at;
      /** @param {HposAlertExpectedView} row */
      const update = (row) => row.id === alert.id ? { ...row, acknowledged_at: acknowledgedAt, acknowledged_by: result.acknowledged_by } : row;
      setAlerts((previous) => previous.map(update));
      setAlertHistory((previous) => previous.map(update));
      alertOperationIds.current.delete(`ack:${alert.id}`);
      setNotice('Alert acknowledged; it remains active until resolved.');
    } catch (error) {
      setActionError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not acknowledge this alert.');
    } finally {
      setBusyId('');
    }
  };

  /** @param {HposAlertExpectedView} alert */
  const resolveAlert = async (alert) => {
    if (!alert.id || !canManage) return;
    const reason = window.prompt('Why is this alert being resolved?', alert.resolved_reason || '');
    if (!reason || reason.trim().length < 3) return;
    setBusyId(alert.id);
    setActionError('');
    setNotice('');
    try {
      const operationId = alertOperationIds.current.get(`resolve:${alert.id}`) || crypto.randomUUID();
      alertOperationIds.current.set(`resolve:${alert.id}`, operationId);
      // Main returns the RPC JSON result unchanged, or the handler failure envelope.
      const result = /** @type {HposActionExpectedView|null|undefined} */ (await window.api?.pos?.resolveAlert?.(alert.id, reason.trim(), operationId));
      if (!result?.success) throw new Error(result?.error || 'Could not resolve this alert.');
      if (!result.resolved_at) throw new Error('The server did not return resolution evidence. Refresh and retry the original action.');
      const resolvedAt = result.resolved_at;
      setAlerts((previous) => previous.filter((row) => row.id !== alert.id));
      setAlertHistory((previous) => previous.map((row) => row.id === alert.id ? { ...row, is_resolved: true, resolved_at: resolvedAt, resolved_by: result.resolved_by, resolved_reason: reason.trim() } : row));
      alertOperationIds.current.delete(`resolve:${alert.id}`);
      setNotice('Alert resolved and removed from the active queue.');
    } catch (error) {
      setActionError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not resolve this alert.');
    } finally {
      setBusyId('');
    }
  };

  const resolveLocalIncident = async (incident) => {
    if (!localApi || !incident?.id || !Number.isSafeInteger(incident?.version) || !canManage) return;
    const resolution = window.prompt('Record the resolution and follow-up for this incident.');
    if (!resolution || resolution.trim().length < 3) return;
    setBusyId(`incident:${incident.id}`);
    setActionError('');
    setNotice('');
    try {
      await localApi.resolveIncident({ incident_id: incident.id, expected_version: incident.version, resolution: resolution.trim() });
      setNotice('Incident resolution was recorded by the local Bar authority.');
      await load();
    } catch (error) {
      setActionError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not resolve this incident. Retry the saved operation if its result is unknown.');
    } finally { setBusyId(''); }
  };

  const visibleAlerts = alerts.filter((alert) => (alertCategory === 'all' || String(alert.category || 'operational').toLowerCase() === alertCategory) && (alertSeverity === 'all' || String(alert.severity || 'info').toLowerCase() === alertSeverity));
  const alertCategories = Array.from(new Set(alertHistory.map((alert) => String(alert.category || 'operational').trim().toLowerCase()).filter(Boolean))).sort();
  const visibleHistory = alertHistory.filter((alert) => (alertCategory === 'all' || String(alert.category || 'operational').toLowerCase() === alertCategory) && (alertSeverity === 'all' || String(alert.severity || 'info').toLowerCase() === alertSeverity));

  return (
    <div className="hpos-page-frame hpos-quick-control-page">
      <HposPageHero
        eyebrow="Service readiness"
        title={barOnly ? 'Bar control board' : 'Restaurant control board'}
        description="Finish today’s opening, service, safety, and closing checks; act on live exceptions before they become handover problems."
        actions={
          <>
            <HposButton icon={RefreshCw} onClick={() => void load()} disabled={loading || Boolean(busyId)}>
              {loading ? 'Checking…' : 'Refresh'}
            </HposButton>
            {!barOnly && canManage && (
              <HposButton icon={ExternalLink} onClick={() => navigate('/restaurant/control-workspace')}>
                Full control workspace
              </HposButton>
            )}
          </>
        }
      />
      {actionError && <HposNotice tone="error">{actionError}</HposNotice>}
      {notice && <HposNotice>{notice}</HposNotice>}

      <section className="hpos-control-overview">
        <article><ClipboardList size={20} /><small>Checklists</small><strong>{loading ? '—' : checklists.length}</strong></article>
        <article className={openItems ? 'is-warning' : 'is-clear'}><Circle size={20} /><small>Open tasks</small><strong>{loading ? '—' : openItems}</strong></article>
        <article className={alerts.length ? 'is-danger' : 'is-clear'}><AlertTriangle size={20} /><small>Active alerts</small><strong>{loading || localControlApi ? '—' : alerts.length}</strong></article>
        <div className="hpos-control-readiness">
          <ShieldCheck size={22} />
          <div><strong>{loadFailed ? 'Service status unavailable' : localControlApi && checklists.length === 0 && barTemplates.length === 0 ? 'No routines configured' : alerts.length || openItems ? 'Service needs attention' : 'Ready for service'}</strong><span>{loadFailed ? 'Control information could not be loaded. Refresh before relying on this board.' : localControlApi && checklists.length === 0 && barTemplates.length === 0 ? 'No checklist templates are configured on this Bar yet, so there is no routine evidence to be ready with.' : alerts.length || openItems ? 'Work through the open items below.' : localControlApi ? 'No open checklist tasks. Exception alerts are not generated on this Bar.' : 'No open checklist tasks or active alerts.'}</span></div>
        </div>
      </section>

      <div className="hpos-control-tabs" role="tablist" aria-label="Control board views">
        <button type="button" role="tab" aria-selected={activeTab === 'checklists'} className={activeTab === 'checklists' ? 'is-active' : ''} onClick={() => setActiveTab('checklists')}>
          <ClipboardList size={15} /> Checklists <span>{checklists.length}</span>
        </button>
        {!localControlApi && <button type="button" role="tab" aria-selected={activeTab === 'alerts'} className={activeTab === 'alerts' ? 'is-active' : ''} onClick={() => setActiveTab('alerts')}>
          <AlertTriangle size={15} /> Alerts <span>{alerts.length}</span>
        </button>}
        {canViewIncidents && (
          <button type="button" role="tab" aria-selected={activeTab === 'incidents'} className={activeTab === 'incidents' ? 'is-active' : ''} onClick={() => setActiveTab('incidents')}>
            <ShieldCheck size={15} /> Incidents <span>{incidents.length}</span>
          </button>
        )}
      </div>

      {loading ? (
        <div className="hpos-list-loading">Loading control board…</div>
      ) : activeTab === 'checklists' ? (
        checklists.length === 0 ? (
          <>
            {barOnly && barTemplates.length > 0 && <section className="hpos-checklist-grid">
              {barTemplates.map((template) => <article className="hpos-checklist-card" key={template.template_key}><header><div><h2>{template.name}</h2><p>Server-seeded Bar Base template</p></div><HposButton disabled={!canManage || busyId === `template:${template.template_key}`} onClick={() => createTemplateChecklist(template)}>{busyId === `template:${template.template_key}` ? 'Starting…' : 'Start checklist'}</HposButton></header></article>)}
            </section>}
            <HposEmptyState icon={ClipboardList} title={barOnly && barTemplates.length ? 'Start a checklist for this shift' : 'No checklists configured'} description={barOnly && barTemplates.length ? 'Templates are provided by the Bar operating profile and cannot be edited from the workstation.' : 'Create opening, service, safety, and closing routines in the full control workspace.'} />
          </>
        ) : (
          <>
          {barOnly && barTemplates.length > 0 && <section className="hpos-checklist-grid">
            {barTemplates.map((template) => <article className="hpos-checklist-card" key={template.template_key}><header><div><h2>{template.name}</h2><p>Server-seeded Bar Base template</p></div><HposButton disabled={!canManage || busyId === `template:${template.template_key}`} onClick={() => createTemplateChecklist(template)}>{busyId === `template:${template.template_key}` ? 'Starting…' : 'Start another'}</HposButton></header></article>)}
          </section>}
          <section className="hpos-checklist-grid">
            {checklists.map((checklist) => {
              const items = checklist.items || [];
              const complete = items.filter(isComplete).length;
              const percentage = items.length ? Math.round((complete / items.length) * 100) : 0;
              return (
                <article key={checklist.id} className="hpos-checklist-card">
                  <header>
                    <div><h2>{checklist.name || checklist.type || checklist.checklist_type || 'Daily checklist'}</h2><p>{complete} of {items.length} complete</p></div>
                    <HposStatusBadge tone={percentage === 100 ? 'success' : 'warning'}>{percentage}%</HposStatusBadge>
                  </header>
                  <div className="hpos-check-progress"><span style={{ width: `${percentage}%` }} /></div>
                  <div className="hpos-checklist-items">
                    {items.map((item, index) => (
                      <button
                        key={item.id || index}
                        type="button"
                        disabled={!canManage || isComplete(item) || busyId === item.id}
                        className={isComplete(item) ? 'is-complete' : ''}
                        onClick={() => toggleChecklistItem(item)}
                      >
                        {isComplete(item) ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                        <span>{itemLabel(item)}</span>
                        {isComplete(item) && item._pending_sync === true && <em>Pending sync</em>}
                        {!isComplete(item) && canManage && <em>{busyId === item.id ? 'Saving…' : 'Mark done'}</em>}
                      </button>
                    ))}
                    {items.length === 0 && <p>No tasks have been added to this checklist.</p>}
                  </div>
                </article>
              );
            })}
          </section>
          </>
        )
      ) : activeTab === 'incidents' ? (
        (localAuthority ? canManage : canViewIncidents) ? (
          <section className="hpos-alert-list" aria-label="Incident log">
            <div className="hpos-alert-toolbar">
              <span>Base Bar POS includes the incident log. Growth analytics stay in Business overview.</span>
              {canLogIncidents && <HposButton onClick={() => setIncidentModalOpen(true)}>Log incident</HposButton>}
            </div>
            {incidents.length === 0 ? (
              <HposEmptyState icon={ShieldCheck} title="No incidents logged" description="Safety, service, staff and security events appear here for manager follow-up." />
            ) : (
              incidents.slice(0, 20).map((row) => {
                // The table projection has no `success` column; the create RPC action envelope does.
                const incident = 'success' in row ? null : row;
                return (
                  <article key={row.id || incident?.created_at}>
                    <span className="hpos-alert-icon"><ShieldCheck size={19} /></span>
                    <div>
                      <strong>{incident?.title || incident?.incident_type || 'Incident'}</strong>
                      <p>{String(incident?.incident_type || 'safety')} · {incident?.description || 'Review for manager follow-up.'}</p>
                      <small>{incident?.created_at ? new Date(incident.created_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Time unavailable'}</small>
                    </div>
                    <HposStatusBadge tone={['critical', 'high'].includes(String(incident?.severity || '').toLowerCase()) ? 'danger' : 'warning'}>{String(incident?.severity || 'medium')}</HposStatusBadge>
                    {localApi && incident?.status === 'open' && canManage && <HposButton disabled={busyId === `incident:${incident.id}`} onClick={() => void resolveLocalIncident(incident)}>{busyId === `incident:${incident.id}` ? 'Saving…' : 'Record resolution'}</HposButton>}
                  </article>
                );
              })
            )}
            {incidentModalOpen && (
              <IncidentLogModal
                localApi={localControlApi}
                onClose={() => setIncidentModalOpen(false)}
                localApi={localApi}
                onLogged={(created, outcome = 'created') => {
                  setIncidents((prev) => (created?.id ? [/** @type {HposIncidentDisplayExpectedView} */ (created), ...prev] : prev));
                  setNotice(outcome === 'confirmed' ? 'The saved incident operation was confirmed by the local Bar authority.' : 'Incident logged for manager follow-up.');
                  load();
                }}
                onNotice={setNotice}
                onError={setActionError}
              />
            )}
          </section>
        ) : (
          <HposEmptyState icon={ShieldCheck} title="Incident log requires permission" description="Ask a manager to grant incident log access." />
        )
      ) : localControlApi ? (
        <HposEmptyState icon={ShieldCheck} title="Alerts are not used on this Bar" description="Exception alerts are generated by the cloud workspace. This local Bar keeps checklists and incidents on this computer." />
      ) : alerts.length === 0 ? (
        <>
          <AlertToolbar categories={alertCategories} value={alertCategory} onChange={setAlertCategory} severity={alertSeverity} onSeverityChange={setAlertSeverity} showResolved={showResolved} onToggleResolved={() => setShowResolved((value) => !value)} />
          <HposEmptyState icon={ShieldCheck} title="No active alerts" description="The live exception queue is clear." />
          {showResolved && <AlertHistoryList alerts={visibleHistory.filter((alert) => alert.is_resolved)} />}
        </>
      ) : (
        <>
        <AlertToolbar categories={alertCategories} value={alertCategory} onChange={setAlertCategory} severity={alertSeverity} onSeverityChange={setAlertSeverity} showResolved={showResolved} onToggleResolved={() => setShowResolved((value) => !value)} />
        <section className="hpos-alert-list">
          {visibleAlerts.map((alert) => {
            const severity = String(alert.severity || 'medium').toLowerCase();
            return (
              <article key={alert.id} className={`is-${severity}`}>
                <span className="hpos-alert-icon"><AlertCategoryIcon category={alert.category} /></span>
                <div>
                  <strong>{alert.message || alert.title || 'Operational alert'}</strong>
                  <p>{formatAlertCategory(alert.category)} · {alert.detail || alert.description || 'Review the source of this alert before resolving it.'}</p>
                  <small>{alert.created_at ? new Date(alert.created_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Time unavailable'}</small>
                </div>
                <HposStatusBadge tone={['critical', 'high'].includes(severity) ? 'danger' : 'warning'}>{severity}</HposStatusBadge>
                {canManage && <div className="hpos-alert-actions">{!alert.acknowledged_at && <HposButton disabled={busyId === `ack:${alert.id}`} onClick={() => acknowledgeAlert(alert)}>{busyId === `ack:${alert.id}` ? 'Acknowledging…' : 'Acknowledge'}</HposButton>}<HposButton disabled={busyId === alert.id} onClick={() => resolveAlert(alert)}>{busyId === alert.id ? 'Resolving…' : 'Resolve'}</HposButton></div>}
              </article>
            );
          })}
        </section>
        {showResolved && <AlertHistoryList alerts={visibleHistory.filter((alert) => alert.is_resolved)} />}
        </>
      )}
    </div>
  );
}

function IncidentLogModal({ onClose, onLogged, onNotice, localApi }) {
  const [form, setForm] = useState({ title: '', incident_type: 'safety', description: '', severity: 'medium' });
  const [saving, setSaving] = useState(false);
  const [loadingRecovery, setLoadingRecovery] = useState(Boolean(localApi));
  const [recoveryReady, setRecoveryReady] = useState(!localApi);
  const [pendingIncident, setPendingIncident] = useState(/** @type {Awaited<ReturnType<NonNullable<typeof localApi>['getPendingIncident']>>} */ (null));
  const [localError, setLocalError] = useState('');
  const [confirmedIncident, setConfirmedIncident] = useState(false);

  const formToRecord = (value) => ({ title: value.title, incident_type: value.incident_type, description: value.description, severity: value.severity });
  const payloadFor = (value) => ({
    category: value.incident_type, severity: value.severity,
    description: [value.title.trim(), value.description.trim()].filter(Boolean).join('\n'), immediate_action: ''
  });
  const sameForm = (left, right) => left.title === right.title && left.incident_type === right.incident_type
    && left.description === right.description && left.severity === right.severity;
  const formFromPending = (pending) => {
    const description = String(pending?.payload?.description || '');
    const [title = '', ...body] = description.split('\n');
    return /** @type {HposIncidentForm} */ ({ title, incident_type: String(pending?.payload?.category || 'safety'), severity: String(pending?.payload?.severity || 'medium'), description: body.join('\n') });
  };

  useEffect(() => {
    if (!localApi) return undefined;
    let active = true;
    Promise.all([localApi.getIncidentDraft(), localApi.getPendingIncident()]).then(([draft, pending]) => {
      if (!active) return;
      const pendingOperation = pending?.command === 'control.incident.log' ? pending : null;
      setPendingIncident(pendingOperation);
      const source = draft || (pendingOperation ? formFromPending(pendingOperation) : null);
      if (source) setForm({
        title: typeof source.title === 'string' ? source.title : '',
        incident_type: typeof source.incident_type === 'string' ? source.incident_type : 'safety',
        description: typeof source.description === 'string' ? source.description : '',
        severity: typeof source.severity === 'string' ? source.severity : 'medium'
      });
      setRecoveryReady(true);
    }).catch((error) => {
      if (!active) return;
      setRecoveryReady(false);
      setLocalError(error?.message || 'Saved incident recovery could not be verified. No incident was sent.');
    }).finally(() => { if (active) setLoadingRecovery(false); });
    return () => { active = false; };
  }, [localApi]);

  useEffect(() => {
    if (!localApi || !recoveryReady || loadingRecovery) return undefined;
    const timer = window.setTimeout(() => {
      localApi.saveIncidentDraft(formToRecord(form)).catch((error) => {
        setRecoveryReady(false);
        setLocalError(error?.message || 'The incident draft could not be protected. No incident was sent.');
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [form, localApi, loadingRecovery, recoveryReady]);

  const retrySavedIncident = async () => {
    if (!localApi || !pendingIncident || !recoveryReady) return;
    setSaving(true); setLocalError('');
    try {
      await localApi.saveIncidentDraft(formToRecord(form));
      const result = await localApi.retryIncident();
      setPendingIncident(null);
      onLogged?.(result ? /** @type {HposIncidentExpectedView} */ (result) : null, 'confirmed');
      let draft;
      try { draft = await localApi.getIncidentDraft(); }
      catch (error) {
        setConfirmedIncident(sameForm(form, formFromPending(pendingIncident)));
        setLocalError(`The saved incident was confirmed, but its separate draft could not be verified. Keep this dialog open; your current text remains visible. ${error?.message || ''}`.trim());
        return;
      }
      const currentForm = draft && typeof draft.title === 'string'
        ? /** @type {HposIncidentForm} */ ({ title: draft.title, incident_type: draft.incident_type || 'safety', description: draft.description || '', severity: draft.severity || 'medium' })
        : formFromPending(pendingIncident);
      setForm(currentForm);
      if (draft && !sameForm(currentForm, formFromPending(pendingIncident))) {
        setConfirmedIncident(false);
        onNotice?.('The saved incident was confirmed. Your separately edited incident is still protected as a draft; review it and submit it when ready.');
      } else {
        try {
          await localApi.clearIncidentDraft();
          onClose();
        } catch (error) {
          setConfirmedIncident(true);
          setLocalError(`The saved incident was confirmed, but its draft marker could not be cleared. Do not submit again from this dialog. ${error?.message || ''}`.trim());
        }
      }
    } catch (error) {
      const pending = await localApi.getPendingIncident().catch(() => pendingIncident);
      setPendingIncident(pending?.command === 'control.incident.log' ? pending : null);
      setLocalError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'The saved incident is still unresolved. Its original details and operation ID are preserved.');
    } finally { setSaving(false); }
  };

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const save = async (event) => {
    event.preventDefault();
    if (saving || loadingRecovery || !recoveryReady || confirmedIncident) return;
    setSaving(true); setLocalError('');
    try {
      const result = localApi
        ? await localApi.logIncident(form)
        : await window.api?.incidents?.create?.(form);
      if (result?.success === false) throw new Error(result?.error || 'Could not log incident.');
      onLogged?.(localApi ? (result?.result || result) : (result?.incident || result || null));
    } catch (error) {
      if (localApi) {
        const pending = await localApi.getPendingIncident().catch(() => null);
        setPendingIncident(pending?.command === 'control.incident.log' ? pending : null);
        if (!pending) {
          try { await localApi.saveIncidentDraft(formToRecord(form)); }
          catch (draftError) { setLocalError(`No incident was sent, and its draft could not be protected. Keep this dialog open. ${draftError?.message || ''}`); }
        }
      }
      onError?.((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not log incident. The original operation has not been replaced.');
      if (localApi) setLocalError((/** @type {HposCaughtErrorExpectedView} */ (error))?.message || 'Could not log incident.');
    } finally { setSaving(false); }
  };

  const close = async () => {
    if (localApi && recoveryReady) {
      try {
        if (confirmedIncident) await localApi.clearIncidentDraft();
        else await localApi.saveIncidentDraft(formToRecord(form));
      } catch (error) { setLocalError(error?.message || 'The draft could not be saved. Keep this dialog open until it is protected.'); return; }
    }
    onClose();
  };

  const pendingDescription = pendingIncident ? String(pendingIncident.payload.description || '') : '';
  const pendingTitle = pendingDescription.split('\n')[0] || 'Incident';
  return (
    <div className="hpos-modal-backdrop">
      <form className="hpos-control-modal" onSubmit={save}>
        <p className="hpos-eyebrow">Compliance and safety</p>
        <h2>Log incident</h2>
        {loadingRecovery && <HposNotice>Checking saved incident recovery…</HposNotice>}
        {localError && <HposNotice tone="error">{localError}</HposNotice>}
        {pendingIncident && <section className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" aria-label="Saved incident awaiting confirmation">
          <strong>Saved incident awaiting confirmation: {pendingTitle}</strong>
          <p className="mt-1">{pendingIncident.payload.category} · {pendingIncident.payload.severity}</p>
          <p className="whitespace-pre-wrap">{pendingDescription}</p>
          <small>Operation {pendingIncident.operation_id}. These exact details stay attached to this operation.</small>
          <button type="button" className="hpos-primary-action mt-3" disabled={saving || loadingRecovery} onClick={() => void retrySavedIncident()}>{saving ? 'Checking saved incident…' : 'Retry saved incident'}</button>
        </section>}
        <label>Title<input required value={form.title} disabled={loadingRecovery || !recoveryReady || confirmedIncident} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Short description" /></label>
        <label>Type<select value={form.incident_type} disabled={loadingRecovery || !recoveryReady || confirmedIncident} onChange={(e) => setForm({ ...form, incident_type: e.target.value })}><option value="safety">Safety</option><option value="service">Service</option><option value="staff">Staff</option><option value="security">Security</option></select></label>
        <label>Severity<select value={form.severity} disabled={loadingRecovery || !recoveryReady || confirmedIncident} onChange={(e) => setForm({ ...form, severity: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
        <label>Description<textarea rows="3" value={form.description} disabled={loadingRecovery || !recoveryReady || confirmedIncident} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
        {pendingIncident && <p className="text-sm text-amber-800">Edited text is kept as a separate protected draft. It will not be sent until the saved incident above is resolved.</p>}
        <div className="hpos-alert-actions"><HposButton onClick={() => void close()}>{confirmedIncident ? 'Clear marker & close' : 'Save draft & close'}</HposButton><button className="hpos-primary-action" disabled={saving || loadingRecovery || !recoveryReady || Boolean(pendingIncident) || confirmedIncident}>{saving ? 'Logging…' : pendingIncident ? 'Resolve saved incident first' : confirmedIncident ? 'Incident already confirmed' : 'Log incident'}</button></div>
      </form>
    </div>
  );
}
/** @param {Record<string, unknown>} value */
function canonicalIncidentPayload(value) {
  return JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
}
/** @param {HposAlertToolbarProps} props */
function AlertToolbar({ categories, value, onChange, severity, onSeverityChange, showResolved, onToggleResolved }) {
  return <div className="hpos-alert-toolbar"><label>Category <select value={value} onChange={/** @param {import('react').ChangeEvent<HTMLSelectElement>} event */ (event) => onChange(event.target.value)}><option value="all">All categories</option>{categories.map((category) => <option key={category} value={category}>{formatAlertCategory(category)}</option>)}</select></label><label>Severity <select value={severity} onChange={/** @param {import('react').ChangeEvent<HTMLSelectElement>} event */ (event) => onSeverityChange(event.target.value)}><option value="all">All severities</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="warning">Warning</option><option value="low">Low</option><option value="info">Info</option></select></label><HposButton onClick={onToggleResolved}>{showResolved ? 'Hide resolved history' : 'Show resolved history'}</HposButton></div>;
}

/** @param {unknown} category */
function formatAlertCategory(category) {
  const value = String(category || 'operational').toLowerCase();
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** @param {{category?: unknown}} props */
function AlertCategoryIcon({ category }) {
  // get_restaurant_alert_history emits only these SQL-constrained categories (20260820130000_bar_setup_alert_checklist_controls.sql).
  const Icon = ({ stock: Package, financial: DollarSign, compliance: ShieldCheck, operational: BriefcaseBusiness })[/** @type {HposAlertCategory} */ (String(category || 'operational').toLowerCase())] || AlertTriangle;
  return <Icon size={19} />;
}

/** @param {{alerts: HposAlertExpectedView[]}} props */
function AlertHistoryList({ alerts }) {
  if (!alerts.length) return null;
  return <section className="hpos-alert-history"><h2>Resolved alert history</h2>{alerts.map((alert) => <article key={`history-${alert.id}`}><strong>{alert.message || 'Operational alert'}</strong><small>{formatAlertCategory(alert.category)} · {alert.resolved_at ? new Date(alert.resolved_at).toLocaleString('en-GB') : 'Resolved time unavailable'}{alert.resolved_reason ? ` · ${alert.resolved_reason}` : ''}</small></article>)}</section>;
}
