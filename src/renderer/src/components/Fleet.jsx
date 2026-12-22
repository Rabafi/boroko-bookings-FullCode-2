// @ts-check
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Server, AlertTriangle, RefreshCw, Send, Wifi, WifiOff, CheckCircle, Activity, Monitor, X, Clock, AlertCircle } from 'lucide-react'
import { useToast } from './shared/Toast'
import { timeAgo as sharedTimeAgo } from '../utils/timeAgo'
import { DarkConfirmDialog } from './shared/DarkConfirmDialog'
import { ErrorNotice } from './shared/ErrorNotice'
import { ADMIN_READ_SPECS, callDecodedAdminApi, createScopedReadGuard } from '../utils/adminApi'
import {
  DEVICE_SORT_FIELDS,
  companyForDevice,
  deviceNextStep,
  joinDeviceTimeline,
  nextDeviceSort,
  pruneStaleDeviceSelection,
  sortDeviceTimeline
} from './command-central/deviceTimeline'

const timeAgo = sharedTimeAgo

function StatCard({ label, value, color = 'text-white', icon: Icon }) {
  return (
    <div className="bg-gray-800 rounded-xl p-4 flex items-center gap-3">
      {Icon && <div className="p-2 bg-gray-700 rounded-lg"><Icon size={16} className={color} /></div>}
      <div>
        <p className={`text-2xl font-bold ${color}`}>{value}</p>
        <p className="text-xs text-gray-400">{label}</p>
      </div>
    </div>
  )
}

function DeviceDrawer({ device, onClose, onOpenCompany = null }) {
  if (!device) return null
  // Timeline entries are normalized; raw source fields are accepted as a
  // fallback so an older caller cannot render a blank drawer.
  const deviceId = device.deviceId || device.device_id || 'Unknown'
  const lodgeId = device.lodgeId || device.lodge_id || null
  const lodgeLabel = device.lodgeName || device.lodge_name || lodgeId || 'Unknown lodge'
  const clientType = device.clientType || device.client_type || 'unknown'
  const reconciliation = device.reconciliation || device.reconciliation_state || 'unknown'
  const pending = device.pending ?? device.pending_queue_count ?? device.pending_queue ?? null
  const failed = device.failed ?? device.failed_queue_count ?? device.failed_queue ?? null
  const unresolved = device.unresolved ?? device.unresolved_local_count ?? null
  const syncReady = device.syncReady ?? device.replay_auth_ready ?? device.sync_ready
  const heartbeatAt = device.heartbeatAt || device.reported_at || null
  const lastSyncAt = device.lastSyncAt || device.last_successful_sync_at || device.last_sync_at || null
  const topFaults = device.topFaults || device.top_fault_types || device.top_faults || []
  const reportingSources = Array.isArray(device.reportingSources) && device.reportingSources.length
    ? device.reportingSources.join(', ')
    : 'Unknown'
  const isStale = heartbeatAt && (Date.now() - new Date(heartbeatAt).getTime() > 24 * 60 * 60 * 1000)
  const hasIssues = failed > 0 || reconciliation === 'mismatch'
  const nextStep = deviceNextStep({
    failed,
    pending,
    unresolved,
    heartbeatAt,
    lastSyncAt,
    reconciliation,
    syncReady
  })

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }} tabIndex={-1} autoFocus>
      <div className="bg-gray-800 rounded-xl w-full max-w-lg max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
          <div className="flex items-center gap-2">
            <Server size={16} className="text-purple-400" />
            <h3 className="text-white font-semibold text-sm">Device Details</h3>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-white"><X size={16} /></button>
        </div>
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div><p className="text-[10px] text-gray-500 uppercase">Device ID</p><p className="text-xs text-white font-mono break-all">{deviceId}</p></div>
            <div><p className="text-[10px] text-gray-500 uppercase">Customer</p>
              {onOpenCompany && lodgeId ? (
                <button type="button" onClick={() => { onOpenCompany(); onClose() }} className="text-xs text-purple-300 hover:text-purple-200 underline text-left">{lodgeLabel}</button>
              ) : <p className="text-xs text-white">{lodgeLabel}</p>}
              {!onOpenCompany && lodgeId && <p className="text-[10px] text-gray-500">Customer link unavailable for this scope.</p>}
            </div>
            <div><p className="text-[10px] text-gray-500 uppercase">Client Type</p>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${clientType === 'desktop' ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}`}>{clientType}</span>
            </div>
            <div><p className="text-[10px] text-gray-500 uppercase">Reconciliation</p>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${reconciliation === 'clear' ? 'bg-green-500/20 text-green-300' : reconciliation === 'mismatch' ? 'bg-red-500/20 text-red-300' : 'bg-gray-500/20 text-gray-300'}`}>{reconciliation}</span>
            </div>
            <div><p className="text-[10px] text-gray-500 uppercase">App Version</p><p className="text-xs text-gray-300">{device.version || 'Not reported by this source'}</p></div>
            <div><p className="text-[10px] text-gray-500 uppercase">Reporting Sources</p><p className="text-xs text-gray-300">{reportingSources}</p></div>
          </div>
          <div className="border-t border-gray-700 pt-3">
            <p className="text-[10px] text-gray-500 uppercase mb-2">Sync Health</p>
            <div className="grid grid-cols-3 gap-2">
              <div className={`rounded-lg p-2 text-center ${(pending ?? 0) > 0 ? 'bg-amber-950/30 border border-amber-900/40' : 'bg-gray-750 border border-gray-700'}`}>
                <p className="text-lg font-bold text-white">{pending ?? '—'}</p><p className="text-[9px] text-gray-400">Pending</p>
              </div>
              <div className={`rounded-lg p-2 text-center ${(failed ?? 0) > 0 ? 'bg-red-950/30 border border-red-900/40' : 'bg-gray-750 border border-gray-700'}`}>
                <p className={`text-lg font-bold ${(failed ?? 0) > 0 ? 'text-red-400' : 'text-white'}`}>{failed ?? '—'}</p><p className="text-[9px] text-gray-400">Failed</p>
              </div>
              <div className={`rounded-lg p-2 text-center ${(unresolved ?? 0) > 0 ? 'bg-amber-950/30 border border-amber-900/40' : 'bg-gray-750 border border-gray-700'}`}>
                <p className="text-lg font-bold text-white">{unresolved ?? '—'}</p><p className="text-[9px] text-gray-400">Unresolved</p>
              </div>
            </div>
          </div>
          <div className="border-t border-gray-700 pt-3">
            <p className="text-[10px] text-gray-500 uppercase mb-2">Status — separate timestamps</p>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-400">Auth Ready</span>
                {syncReady === true ? <span className="flex items-center gap-1 text-green-400"><CheckCircle size={12} /> Ready</span> : syncReady === false ? <span className="flex items-center gap-1 text-red-400"><AlertCircle size={12} /> Not Ready</span> : <span className="text-gray-400">Unknown</span>}
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-400">Last confirmed sync</span>
                <span className="text-white">{lastSyncAt ? new Date(lastSyncAt).toLocaleString() : 'Never confirmed'}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-400">Last heartbeat (reported)</span>
                <span className={isStale ? 'text-amber-400' : 'text-white'}>{heartbeatAt ? new Date(heartbeatAt).toLocaleString() : 'No heartbeat signal'}</span>
              </div>
            </div>
          </div>
          {topFaults.length > 0 && (
            <div className="border-t border-gray-700 pt-3">
              <p className="text-[10px] text-gray-500 uppercase mb-2">Fault Types</p>
              <div className="flex flex-wrap gap-1">{topFaults.map((f, i) => <span key={i} className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-300">{f}</span>)}</div>
            </div>
          )}
          {(hasIssues || nextStep.kind !== 'healthy') && (
            <div className="bg-amber-950/30 border border-amber-900/40 rounded-lg p-3">
              <p className="text-xs text-amber-300">{nextStep.label}</p>
              <p className="text-[10px] text-amber-300/70 mt-1">Local runbook covers on-site checks. Command Central never replays financial work or forces a device logout.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function OverviewTab({ onOpenDevice, onOpenCompany, companies = [] }) {
  const [devices, setDevices] = useState([])
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const readGuardRef = useRef(null)
  if (!readGuardRef.current) readGuardRef.current = createScopedReadGuard()

  const [syncWarning, setSyncWarning] = useState(null)

  const load = useCallback(async () => {
    const request = readGuardRef.current.begin('fleet-overview')
    setLoading(true)
    setError(null)
    setSyncWarning(null)
    const [rollupResult, summaryResult, syncResult] = await Promise.all([
      callDecodedAdminApi('getFleetHealthRollup', [], ADMIN_READ_SPECS.getFleetHealthRollup),
      callDecodedAdminApi('getFleetHealthSummary', [], ADMIN_READ_SPECS.getFleetHealthSummary),
      callDecodedAdminApi('getSyncQueueStatus', [], ADMIN_READ_SPECS.getSyncQueueStatus)
    ])
    if (!readGuardRef.current.isCurrent(request)) return
    if (!rollupResult.ok) {
      setError(rollupResult.error.message || 'Failed to load fleet health')
    } else {
      // CC19: one timeline joined on (lodge_id, device_id). A failed
      // sync-queue source degrades to fleet-health-only evidence with a
      // visible warning instead of discarding the whole overview.
      const joined = joinDeviceTimeline({
        overviewRows: rollupResult.value,
        syncRows: syncResult.ok ? syncResult.value : []
      })
      setDevices(joined.devices)
      if (!syncResult.ok) setSyncWarning(syncResult.error.message || 'Sync-queue source unavailable — showing fleet-health evidence only.')
      setSummary(summaryResult.ok ? summaryResult.value : null)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const i = setInterval(load, 60000)
    return () => { clearInterval(i); readGuardRef.current.invalidate() }
  }, [load])

  // Index permitted companies by their complete lodge ID only. Two companies
  // may share a display name, so a label must never resolve a company.
  const companyById = useMemo(() => {
    const byId = new Map()
    for (const company of companies || []) {
      const id = company?.lodge_id || company?.id
      if (id) byId.set(String(id), company)
    }
    return byId
  }, [companies])

  // Group devices by complete lodge ID via Map. The display label is read
  // from a device in that ID group; devices without an ID stay unlinked.
  const lodgeGroups = useMemo(() => {
    const groups = new Map()
    for (const device of devices) {
      const lodgeId = device?.lodgeId || device?.lodge_id ? String(device.lodgeId || device.lodge_id) : null
      const key = lodgeId || '__unknown_lodge__'
      if (!groups.has(key)) {
        const company = lodgeId ? companyById.get(lodgeId) : null
        groups.set(key, {
          lodgeId,
          label: lodgeId
            ? (device?.lodgeName || device?.lodge_name || company?.lodge_name || company?.company_name || lodgeId)
            : (device?.lodgeName || device?.lodge_name || 'Unknown lodge'),
          devices: []
        })
      }
      groups.get(key).devices.push(device)
    }
    return [...groups.values()]
  }, [devices, companyById])

  return (
    <div className="space-y-3">
      {syncWarning && (
        <ErrorNotice className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          <p className="text-amber-300 text-xs flex-1">{syncWarning}</p>
          <button onClick={load} className="text-xs text-amber-300 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <StatCard label="Total" value={summary.total_devices} icon={Server} />
          <StatCard label="Healthy" value={summary.healthy_devices} icon={CheckCircle} color="text-green-400" />
          <StatCard label="Stale (>24h)" value={summary.stale_devices} icon={AlertTriangle} color="text-amber-400" />
          <StatCard label="Failed" value={summary.failed_devices} icon={WifiOff} color="text-red-400" />
          <StatCard label="Lodges" value={summary.total_lodges} icon={Monitor} color="text-blue-400" />
        </div>
      )}
      {loading && devices.length === 0 ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center text-gray-500 animate-pulse">Loading fleet...</div>
      ) : error ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center">
          <AlertCircle size={32} className="mx-auto mb-3 text-red-400 opacity-60" />
          <p className="text-red-300 text-sm">{error}</p>
          <button onClick={load} className="mt-3 text-xs text-gray-400 hover:text-white underline">Retry</button>
        </div>
      ) : devices.length === 0 ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center text-gray-500">
          <Server size={32} className="mx-auto mb-3 opacity-40" /><p>No devices reporting yet.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {lodgeGroups.map(({ lodgeId, label, devices: lodgeDevices }) => {
            const company = lodgeId ? companyById.get(lodgeId) : null
            const canOpen = !!(company && onOpenCompany)
            const explanation = !lodgeId
              ? 'No complete company ID was reported for this device group.'
              : !company
                ? 'This company is not in your permitted company list.'
                : !onOpenCompany
                  ? 'Company navigation is unavailable here.'
                  : ''
            return (
            <div key={lodgeId || 'unknown-lodge'} className="bg-gray-800 rounded-xl overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canOpen}
                    title={explanation || undefined}
                    aria-label={canOpen ? `Open ${label} (${lodgeId})` : `${label} unavailable`}
                    onClick={canOpen ? () => onOpenCompany(company) : undefined}
                    className="text-sm font-medium text-white hover:text-purple-300 transition-colors disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:text-gray-400"
                  >{label}</button>
                  {!canOpen && <span className="text-[10px] text-gray-500">{explanation}</span>}
                  <span className="text-xs text-gray-500">{lodgeDevices.length} device{lodgeDevices.length !== 1 ? 's' : ''}</span>
                </div>
                {lodgeDevices.some(d => (d.failed ?? 0) > 0) && <span className="text-xs text-red-400 bg-red-500/10 px-2 py-0.5 rounded-full">Issues</span>}
              </div>
              <div className="divide-y divide-gray-700">
                {lodgeDevices.map(d => (
                  <div key={d.entryId || d.deviceId || d.device_id} className="flex items-center gap-3 px-4 py-2.5 hover:bg-gray-750 cursor-pointer" onClick={() => onOpenDevice(d)}>
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${(d.failed ?? 0) > 0 ? 'bg-red-500' : deviceNextStep(d).kind === 'healthy' ? 'bg-green-500' : 'bg-amber-500'}`} />
                    <div className="flex-1 min-w-0">
                      <span className="text-sm text-gray-200 font-mono text-xs">{(d.deviceId || d.device_id || 'unknown')?.slice(0, 12)}</span>
                      <span className={`ml-2 text-[10px] px-1.5 py-0.5 rounded ${(d.clientType || d.client_type) === 'desktop' ? 'bg-blue-500/10 text-blue-400' : 'bg-green-500/10 text-green-400'}`}>{d.clientType || d.client_type || 'unknown'}</span>
                      <p className="text-[10px] text-gray-500 mt-0.5">Heartbeat: {timeAgo(d.heartbeatAt) || 'never'} · Last confirmed sync: {timeAgo(d.lastSyncAt) || 'never'}</p>
                    </div>
                    <div className="flex items-center gap-4 text-xs">
                      <div className="text-center"><p className={`font-mono ${(d.pending ?? 0) > 0 ? 'text-amber-400' : 'text-gray-500'}`}>{d.pending ?? '—'}</p><p className="text-[10px] text-gray-600">Pending</p></div>
                      <div className="text-center"><p className={`font-mono ${(d.failed ?? 0) > 0 ? 'text-red-400' : 'text-gray-500'}`}>{d.failed ?? '—'}</p><p className="text-[10px] text-gray-600">Failed</p></div>
                      <div className="text-center"><p className={`font-mono ${(d.unresolved ?? 0) > 0 ? 'text-orange-400' : 'text-gray-500'}`}>{d.unresolved ?? '—'}</p><p className="text-[10px] text-gray-600">Unresolved</p></div>
                      <div className="text-center">{d.syncReady === true ? <Wifi size={12} className="text-green-400 mx-auto" /> : d.syncReady === false ? <WifiOff size={12} className="text-red-400 mx-auto" /> : <span className="text-gray-500">—</span>}<p className="text-[10px] text-gray-600">Auth ready</p></div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function DevicesTab({ onOpenDevice, onOpenCompany, companies = [] }) {
  const [timeline, setTimeline] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [warning, setWarning] = useState(null)
  const [sort, setSort] = useState({ field: 'heartbeatAt', direction: 'desc' })
  const readGuardRef = useRef(null)
  if (!readGuardRef.current) readGuardRef.current = createScopedReadGuard()

  const load = useCallback(async () => {
    const request = readGuardRef.current.begin('fleet-devices')
    setLoading(true)
    setError(null)
    setWarning(null)
    const [syncResult, rollupResult] = await Promise.all([
      callDecodedAdminApi('getSyncQueueStatus', [], ADMIN_READ_SPECS.getSyncQueueStatus),
      callDecodedAdminApi('getFleetHealthRollup', [], ADMIN_READ_SPECS.getFleetHealthRollup)
    ])
    if (!readGuardRef.current.isCurrent(request)) return
    if (!syncResult.ok && !rollupResult.ok) {
      setError(syncResult.error.message || rollupResult.error.message || 'Device timeline is unavailable')
    } else {
      // CC19: joined on (lodge_id, device_id); a single failed source
      // degrades with a visible warning rather than blanking the tab.
      const joined = joinDeviceTimeline({
        overviewRows: rollupResult.ok ? rollupResult.value : [],
        syncRows: syncResult.ok ? syncResult.value : []
      })
      setTimeline(joined)
      if (!syncResult.ok) setWarning('Sync-queue source unavailable — showing fleet-health evidence only.')
      else if (!rollupResult.ok) setWarning('Fleet-health source unavailable — showing sync-queue evidence only.')
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => () => { readGuardRef.current.invalidate() }, [])

  const companyById = useMemo(() => {
    const byId = new Map()
    for (const company of companies || []) {
      const id = company?.lodge_id || company?.id
      if (id) byId.set(String(id), company)
    }
    return byId
  }, [companies])

  const devices = useMemo(
    () => sortDeviceTimeline(timeline?.devices || [], sort),
    [timeline, sort]
  )
  const clientTypes = devices.reduce((acc, d) => { const ct = d.clientType || 'unknown'; acc[ct] = (acc[ct] || 0) + 1; return acc }, {})
  const reconStates = devices.reduce((acc, d) => { const rs = d.reconciliation || 'unknown'; acc[rs] = (acc[rs] || 0) + 1; return acc }, {})
  const sortHeader = (field, label, align = 'text-left') => {
    const active = sort.field === field
    return (
      <th key={field} className={`px-4 py-3 ${align}`} aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
        <button type="button" onClick={() => setSort((current) => nextDeviceSort(current, field))} className={`uppercase text-xs font-semibold ${active ? 'text-white' : 'text-gray-400 hover:text-white'}`}>
          {label}{DEVICE_SORT_FIELDS.some((f) => f.field === field) ? (active ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : '') : ''}
        </button>
      </th>
    )
  }

  return (
    <div className="space-y-3">
      {error && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{error}</p>
          <button onClick={load} className="text-xs text-red-400 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}
      {warning && (
        <ErrorNotice className="bg-amber-950/30 border border-amber-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          <p className="text-amber-300 text-xs flex-1">{warning}</p>
          <button onClick={load} className="text-xs text-amber-300 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}
      {loading && devices.length === 0 ? (
        <div className="bg-gray-800 rounded-xl p-8 text-center text-gray-500 animate-pulse">Loading devices...</div>
      ) : devices.length === 0 ? (
        <div className="bg-gray-800 rounded-xl p-8 text-center text-gray-500">No device data.</div>
      ) : (
        <>
          <p className="text-[11px] text-gray-500">Heartbeat, last confirmed sync, queue counts and version are separate signals. Unknown values sort last. App version is not reported by current sources.</p>
          <div className="bg-gray-800 rounded-xl overflow-hidden overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-900 text-gray-400 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3 text-left">Customer</th>
                  <th className="px-4 py-3 text-left">Device</th>
                  <th className="px-4 py-3 text-left">Type</th>
                  <th className="px-4 py-3 text-center">Reconciliation</th>
                  {sortHeader('pending', 'Pending', 'text-right')}
                  {sortHeader('failed', 'Failed', 'text-right')}
                  {sortHeader('unresolved', 'Unresolved', 'text-right')}
                  <th className="px-4 py-3 text-center">Auth</th>
                  {sortHeader('heartbeatAt', 'Heartbeat', 'text-right')}
                  {sortHeader('lastSyncAt', 'Last confirmed sync', 'text-right')}
                  {sortHeader('version', 'Version', 'text-right')}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-700">
                {devices.map((d) => {
                  const company = companyForDevice(d, companyById)
                  return (
                  <tr key={d.entryId} className="hover:bg-gray-750 cursor-pointer" onClick={() => onOpenDevice(d)}>
                    <td className="px-4 py-3 text-xs">
                      {company && onOpenCompany ? (
                        <button type="button" className="text-white hover:text-purple-300 underline" onClick={(e) => { e.stopPropagation(); onOpenCompany(company) }}>{d.lodgeName || company.lodge_name || company.company_name || d.lodgeId}</button>
                      ) : <span className="text-white">{d.lodgeName || 'Unknown'}</span>}
                    </td>
                    <td className="px-4 py-3 text-xs font-mono text-gray-300">{d.deviceId || 'unknown'}</td>
                    <td className="px-4 py-3"><span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${d.clientType === 'desktop' ? 'bg-blue-500/20 text-blue-300' : 'bg-purple-500/20 text-purple-300'}`}>{d.clientType}</span></td>
                    <td className="px-4 py-3 text-center"><span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${d.reconciliation === 'clear' ? 'bg-green-500/20 text-green-300' : d.reconciliation === 'mismatch' ? 'bg-red-500/20 text-red-300' : 'bg-gray-500/20 text-gray-300'}`}>{d.reconciliation || 'unknown'}</span></td>
                    <td className="px-4 py-3 text-right text-xs text-gray-400">{d.pending ?? '—'}</td>
                    <td className="px-4 py-3 text-right text-xs"><span className={(d.failed ?? 0) > 0 ? 'text-red-400 font-semibold' : 'text-gray-400'}>{d.failed ?? '—'}</span></td>
                    <td className="px-4 py-3 text-right text-xs text-gray-400">{d.unresolved ?? '—'}</td>
                    <td className="px-4 py-3 text-center">{d.syncReady === true ? <span className="text-green-400 text-[10px]">Ready</span> : d.syncReady === false ? <span className="text-red-400 text-[10px]">Not Ready</span> : <span className="text-gray-400 text-[10px]">Unknown</span>}</td>
                    <td className="px-4 py-3 text-right text-[10px] text-gray-500">{d.heartbeatAt ? new Date(d.heartbeatAt).toLocaleString() : 'No signal'}</td>
                    <td className="px-4 py-3 text-right text-[10px] text-gray-500">{d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString() : 'Never confirmed'}</td>
                    <td className="px-4 py-3 text-right text-[10px] text-gray-500">{d.version || 'Not reported'}</td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-gray-800 rounded-xl p-4">
              <p className="text-xs font-semibold text-gray-400 mb-3">Client Types</p>
              <div className="flex flex-wrap gap-2">{Object.entries(clientTypes).map(([ct, count]) => (
                <span key={ct} className="text-[10px] px-2 py-1 rounded-full bg-gray-750 border border-gray-700 text-white">{ct} ({count})</span>
              ))}</div>
            </div>
            <div className="bg-gray-800 rounded-xl p-4">
              <p className="text-xs font-semibold text-gray-400 mb-3">Reconciliation</p>
              <div className="flex flex-wrap gap-2">{Object.entries(reconStates).map(([rs, count]) => (
                <span key={rs} className={`text-[10px] px-2 py-1 rounded-full border ${rs === 'clear' ? 'bg-green-950/30 border-green-900/40 text-green-300' : rs === 'mismatch' ? 'bg-red-950/30 border-red-900/40 text-red-300' : 'bg-gray-750 border-gray-700 text-white'}`}>{rs} ({count})</span>
              ))}</div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

// CC19 scoped delivery: notices go only to explicitly selected devices
// for one product, through pushUpdateToDevices (immutable operation ID +
// per-device receipt). Until the hosted contract is deployed the Main
// domain refuses cleanly and nothing is sent.
const FLEET_PUSH_DELIVERY_AVAILABLE = true
const FLEET_PUSH_PRODUCTS = [
  { id: 'hospitality-pos', label: 'Restaurant & Bar POS' },
  { id: 'lodge-camp', label: 'Lodging' },
  { id: 'hotel', label: 'Hotel' }
]

function PushTab() {
  const [pushVersion, setPushVersion] = useState('')
  const [pushMessage, setPushMessage] = useState('')
  const [pushReason, setPushReason] = useState('')
  const [pushProductId, setPushProductId] = useState('hospitality-pos')
  const [availableTargets, setAvailableTargets] = useState([])
  const [targetsError, setTargetsError] = useState('')
  const [selectedKeys, setSelectedKeys] = useState([])
  const [pushing, setPushing] = useState(false)
  const [pushError, setPushError] = useState('')
  const [pushNotice, setPushNotice] = useState('')
  // Nullable frozen draft owns confirmation: the dialog is open exactly
  // while a reviewed draft exists, and edits after review cannot change it.
  const [confirmDraft, setConfirmDraft] = useState(null)
  const pushPendingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const result = await callDecodedAdminApi('getSyncQueueStatus', [], ADMIN_READ_SPECS.getSyncQueueStatus)
        if (cancelled) return
        if (!result.ok) {
          setTargetsError(result.error.message || 'Device list could not be loaded.')
          return
        }
        const rows = Array.isArray(result.value) ? result.value : []
        const seen = new Set()
        const targets = []
        for (const row of rows) {
          const lodgeId = String(row?.lodge_id || '').trim()
          const deviceId = String(row?.device_id || '').trim()
          if (!lodgeId || !deviceId) continue
          const key = `${lodgeId}|${deviceId}`
          if (seen.has(key)) continue
          seen.add(key)
          targets.push({
            key,
            lodgeId,
            deviceId,
            label: `${String(row?.lodge_name || lodgeId)} · ${deviceId}${row?.reported_at ? ` · heartbeat ${String(row.reported_at).slice(0, 10)}` : ''}`
          })
        }
        setAvailableTargets(targets)
      } catch (error) {
        if (!cancelled) setTargetsError(error?.message || 'Device list could not be loaded.')
      }
    })()
    return () => { cancelled = true }
  }, [])

  const toggleTarget = (key) => {
    setSelectedKeys((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key].slice(-100))
  }

  const openReview = () => {
    const version = pushVersion.trim()
    const reason = pushReason.trim()
    if (!version || pushPendingRef.current) return
    if (!reason) {
      setPushError('A reason is required so the review shows why this notice would be sent.')
      setPushNotice('')
      return
    }
    const targets = availableTargets.filter((target) => selectedKeys.includes(target.key))
    if (!targets.length) {
      setPushError('Select at least one device target — fleet-wide push is disabled.')
      setPushNotice('')
      return
    }
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      setPushError('A secure operation reference cannot be created in this window. Restart the desktop app and retry.')
      setPushNotice('')
      return
    }
    setPushError('')
    setPushNotice('')
    // CC19 frozen intent: targets/product/version are frozen into the
    // draft with one stable operation ID; edits after review cannot
    // change them, and a retry reuses the same operation.
    setConfirmDraft(Object.freeze({
      version,
      message: pushMessage.trim(),
      productId: pushProductId,
      targets: Object.freeze(targets.map((target) => Object.freeze({ lodge_id: target.lodgeId, device_id: target.deviceId }))),
      targetLabels: Object.freeze(targets.map((target) => target.label)),
      reason,
      force: false,
      intentRef: globalThis.crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      delivery: 'scoped'
    }))
  }

  const closeReview = () => {
    if (pushPendingRef.current) return
    setConfirmDraft(null)
    setPushError('')
  }

  const confirmFrozenPush = async () => {
    const draft = confirmDraft
    if (!draft) return
    // Synchronous guard: set before any await so a double confirm in the
    // same tick cannot start a second send.
    if (pushPendingRef.current) return
    pushPendingRef.current = true
    setPushing(true)
    setPushError('')
    try {
      const result = await window.api.admin.pushUpdateToDevices({
        operation_id: draft.intentRef,
        product_id: draft.productId,
        version: draft.version,
        message: draft.message,
        force: false,
        targets: draft.targets
      })
      if (!result || result.ok === false) {
        setPushError(typeof result?.error === 'string' ? result.error : 'Scoped device push was not confirmed. Nothing is assumed queued.')
        return
      }
      setConfirmDraft(null)
      setPushVersion('')
      setPushMessage('')
      setPushReason('')
      setSelectedKeys([])
      const requested = Number(result.requested_count || 0)
      const refused = Array.isArray(result.refused) ? result.refused : []
      setPushNotice(`Update notice for v${draft.version}: queued for ${requested} device(s)${refused.length ? `, refused ${refused.length} (${refused.map((entry) => `${entry.device_id}: ${entry.reason}`).join('; ')})` : ''}. Queued is not delivered and not a verified installation; the device must acknowledge receipt and report installation separately.`)
    } catch (error) {
      setPushError(error?.message || 'Scoped device push could not be confirmed. Nothing is assumed queued.')
    } finally {
      pushPendingRef.current = false
      setPushing(false)
    }
  }

  const reviewMessage = confirmDraft
    ? `Product: ${confirmDraft.productId}. Version "${confirmDraft.version}" would be announced to ${confirmDraft.targets.length} selected device(s): ${confirmDraft.targetLabels.join('; ')}.${confirmDraft.message ? ` Message: "${confirmDraft.message}"` : ''} Reason: "${confirmDraft.reason}". Operation reference ${confirmDraft.intentRef} (frozen at review). Devices with stale or unknown inventory are refused per-target and listed in the receipt. A notification is not a publication or a verified installation.${pushError ? ` ${pushError}` : ''}`
    : ''

  return (
    <div className="bg-gray-800 rounded-xl p-4 space-y-4">
      <p className="text-xs font-semibold text-gray-400">Push App Update Notification</p>
      <div><label className="text-xs text-gray-400 block mb-1">Product</label>
        <select value={pushProductId} onChange={e => setPushProductId(e.target.value)} className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2">{FLEET_PUSH_PRODUCTS.map((product) => <option key={product.id} value={product.id}>{product.label}</option>)}</select></div>
      <div><label className="text-xs text-gray-400 block mb-1">Version</label>
        <input type="text" value={pushVersion} onChange={e => setPushVersion(e.target.value)} placeholder="e.g. 1.4.0" className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2" /></div>
      <div><label className="text-xs text-gray-400 block mb-1">Message (optional)</label>
        <textarea value={pushMessage} onChange={e => setPushMessage(e.target.value)} placeholder="What's new..." className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2 h-20" /></div>
      <div><label className="text-xs text-gray-400 block mb-1">Reason (required for review)</label>
        <input type="text" value={pushReason} onChange={e => setPushReason(e.target.value)} placeholder="Why this notice is being prepared" className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2" /></div>
      <div>
        <p className="text-xs text-gray-400 block mb-1">Device targets ({selectedKeys.length} selected)</p>
        {targetsError ? <p className="text-xs text-amber-300" role="alert">{targetsError}</p>
          : availableTargets.length === 0 ? <p className="text-xs text-gray-500">No reporting devices found — scoped push needs at least one known device.</p>
          : <ul className="max-h-44 overflow-y-auto space-y-1 rounded-lg border border-gray-700 bg-gray-900/60 p-2">{availableTargets.map((target) => (
            <li key={target.key}><label className="flex items-center gap-2 text-xs text-gray-300"><input type="checkbox" checked={selectedKeys.includes(target.key)} onChange={() => toggleTarget(target.key)} />{target.label}</label></li>
          ))}</ul>}
      </div>
      <button onClick={openReview} disabled={pushing || !pushVersion.trim()}
        className="bg-purple-600 hover:bg-purple-500 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors disabled:opacity-50 flex items-center gap-2">
        <Send size={12} /> {pushing ? 'Pushing...' : 'Review — Push to Selected Devices'}
      </button>
      <p className="text-[11px] text-gray-500">Scope is explicit devices for one product only — there is no fleet-wide broadcast. Targets are frozen at review with one operation reference, stale/unknown devices are refused per-target in the receipt, and delivery never implies installation. Until the hosted scoped-push contract is deployed, sending refuses cleanly and nothing is sent.</p>
      {pushError && !confirmDraft && <p className="text-xs text-red-300">{pushError}</p>}
      {pushNotice && <p className="text-xs text-green-300 flex items-center gap-1"><CheckCircle size={12} /> {pushNotice}</p>}
      <DarkConfirmDialog open={confirmDraft !== null} tone="warning" title="Push update to selected devices?" message={reviewMessage} confirmLabel="Push to Selected Devices" onConfirm={confirmFrozenPush} onCancel={closeReview} />
    </div>
  )
}

export default function Fleet({ onOpenCompany, companies = [] }) {
  const [tab, setTab] = useState('overview')
  const [selectedDevice, setSelectedDevice] = useState(null)

  // Single drawer for the whole Fleet surface. The customer link resolves
  // by complete lodge_id only, and the selection is invalidated as soon
  // as its company leaves the permitted scope.
  const companyById = useMemo(() => {
    const byId = new Map()
    for (const company of companies || []) {
      const id = company?.lodge_id || company?.id
      if (id) byId.set(String(id), company)
    }
    return byId
  }, [companies])

  useEffect(() => {
    if (!selectedDevice || !(companies?.length > 0)) return
    const pruned = pruneStaleDeviceSelection(selectedDevice, null, new Set(companyById.keys()))
    if (!pruned) setSelectedDevice(null)
  }, [companies, companyById, selectedDevice])

  const selectedCompany = selectedDevice ? companyForDevice(selectedDevice, companyById) : null

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Server className="text-purple-400" size={20} />
        <h2 className="text-white font-semibold text-lg">Fleet</h2>
      </div>
      <div className="flex gap-1 bg-gray-800 rounded-lg p-1">
        {[['overview', 'Overview'], ['devices', 'Devices'], ['push', 'Push']].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex-1 text-xs py-2 rounded-md transition-colors ${tab === id ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'overview' && <OverviewTab onOpenDevice={setSelectedDevice} onOpenCompany={onOpenCompany} companies={companies} />}
      {tab === 'devices' && <DevicesTab onOpenDevice={setSelectedDevice} onOpenCompany={onOpenCompany} companies={companies} />}
      {tab === 'push' && <PushTab />}
      {selectedDevice && (
        <DeviceDrawer
          device={selectedDevice}
          onClose={() => setSelectedDevice(null)}
          onOpenCompany={selectedCompany && onOpenCompany ? () => onOpenCompany(selectedCompany) : null}
        />
      )}
    </div>
  )
}
