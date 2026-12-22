// @ts-check
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useAuth } from '../app-context'
import { commandCentralOperatorScope } from './command-central/operatorScope'
import { createCcReadFence } from './command-central/readFence'
import { prepareReleaseIntent, completeReleaseIntent, isConfirmedReleaseIntent, isDefinitiveReleaseRefusal, reconcileReleaseIntent } from '../utils/releaseIntentJournal'
import { Rocket, Clock, CheckCircle, AlertTriangle, AlertCircle, RefreshCw, Calendar, Plus, Pause, Play, ArrowUp, X } from 'lucide-react'
import Pagination, { usePagination } from './shared/Pagination'
import { useToast } from './shared/Toast'
import { timeAgo as sharedTimeAgo } from '../utils/timeAgo'
import { DarkConfirmDialog } from './shared/DarkConfirmDialog'
import { ErrorNotice } from './shared/ErrorNotice'
import { compareVersions } from '../../../shared/releases/releaseVersion.js'
import {
  validateRolloutPercentage, describeRolloutCohort, releaseIdentityKey, sameReleaseIdentity,
  findReleaseByIdentity, needsArtifactApproval, releaseActionAvailability,
} from '../utils/ccReleaseRecovery'

const timeAgo = sharedTimeAgo

function timeUntil(dateStr) {
  if (!dateStr) return ''
  const diff = new Date(dateStr).getTime() - Date.now()
  if (diff <= 0) return 'expired'
  const days = Math.floor(diff / 864e5)
  if (days > 0) return `in ${days}d`
  const hrs = Math.floor(diff / 36e5)
  return `in ${hrs}h`
}

const FEATURE_STATUS = {
  active:    { icon: CheckCircle,   color: 'text-green-400',  bg: 'bg-green-500/10',  label: 'Active' },
  scheduled: { icon: Clock,         color: 'text-amber-400',  bg: 'bg-amber-500/10',  label: 'Scheduled' },
  expired:   { icon: AlertTriangle, color: 'text-red-400',    bg: 'bg-red-500/10',    label: 'Expired' }
}

function approvalMessage(rel, action, pct, productLabel) {
  const artifacts = []
  if (rel?.manifest_path) artifacts.push(`artifact ${rel.manifest_path}${rel.artifact_size != null ? ` (${rel.artifact_size} bytes)` : ''}`)
  if (rel?.trusted_sha512) artifacts.push(`sha512 ${String(rel.trusted_sha512)}`)
  if (rel?.artifact_fingerprint) artifacts.push(`fingerprint ${String(rel.artifact_fingerprint)}`)
  const artifactIdentity = artifacts.join('; ') || 'no artifact details'
  const product = productLabel || rel?.product_id || 'selected product'
  if (action === 'approve_artifact') {
    // re-approval of verified artifact; preserves rollout status + percentage + paused
    const status = rel?.status || 'unknown'
    let distribution
    if (status === 'full') distribution = 'full (100%)'
    else if (status === 'rolling_out') distribution = `staged (${rel?.rollout_pct ?? 0}% currently; percentage preserved)`
    else if (status === 'paused') distribution = `paused (${rel?.rollout_pct ?? 0}% preserved; paused-from ${rel?.paused_from || 'prior'}; not eligible until separately resumed)`
    else distribution = `${status} (no distribution change)`
    return `Product ${product}; version v${rel?.version}; verified artifact: ${artifactIdentity}; existing distribution: ${distribution}. ` +
      `Binds approval to the EXACT fingerprint reviewed. No rollout percentage, status, or paused state changes. Fresh reauthentication required.`
  }
  const kind = action === 'approve_full' ? 'full (100%)' : `staged (${pct}%)`
  const revision = rel?.revision === null || rel?.revision === undefined ? 'unknown' : String(rel.revision)
  const verifiedAt = rel?.verified_at ? `verified ${new Date(rel.verified_at).toLocaleString()}` : 'verification time not recorded'
  return `Product ${product}; version v${rel?.version}; channel ${rel?.channel || 'unknown'}; revision ${revision}; verified ${rel?.verification_state || 'unknown'} (${verifiedAt}); ${artifactIdentity}; intended rollout ${kind}. ` +
    `Affected cohort: ${describeRolloutCohort(Number(pct) || 0)} ` +
    `Fresh reauthentication required. You can pause, adjust percentage, or retire afterward. Nothing was started before this confirmation.`
}

const RELEASE_STATUS_COLORS = {
  draft:        'bg-gray-500/20 text-gray-300',
  rolling_out:  'bg-amber-500/20 text-amber-300',
  full:         'bg-green-500/20 text-green-300',
  paused:       'bg-blue-500/20 text-blue-300',
  retired:      'bg-red-500/20 text-red-300'
}

const CHANNEL_COLORS = {
  stable: 'bg-green-500/20 text-green-300',
  beta:   'bg-amber-500/20 text-amber-300',
  dev:    'bg-blue-500/20 text-blue-300'
}

function FeaturesTab() {
  // Scheduled release RPC values are forwarded without array/row validation.
  const [releases, setReleases] = useState(/** @type {unknown} */ ([]))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [expiring, setExpiring] = useState(false)
  const [filter, setFilter] = useState('all')
  const featureFence = useRef(createCcReadFence())
  const expiryBusy = useRef(false)
  useLayoutEffect(() => () => featureFence.current.invalidate(), [])
  const toast = useToast()

  const load = useCallback(async () => {
    const request = featureFence.current.begin()
    setLoading(true)
    setError(null)
    try {
      const data = await window.api.admin.getScheduledReleases()
      if (!featureFence.current.isCurrent(request)) return
      if (!Array.isArray(data) || data.some(row => !row || typeof row !== 'object' || typeof row.status !== 'string')) {
        throw new Error('Feature release list is unavailable.')
      }
      setReleases(data)
    } catch (err) { if (featureFence.current.isCurrent(request)) setError(err?.message || 'Failed to load') }
    if (featureFence.current.isCurrent(request)) setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const counts = releases.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc }, {})
  const filtered = filter === 'all' ? releases : releases.filter(r => r.status === filter)
  const { page, setPage, totalPages, paginated } = usePagination(filtered)

  const runExpiry = async () => {
    if (expiryBusy.current) return
    expiryBusy.current = true
    setExpiring(true)
    try {
      const result = await window.api.admin.expireOverdueFeatures()
      if (result?.ok !== true || !Number.isSafeInteger(result.count) || result.count < 0) {
        throw new Error(result?.error || 'Feature expiry outcome is unknown. Review feature status before retrying.')
      }
      toast.success(`Expired ${result.count} overdue feature(s)`)
      await load()
    } catch (err) { setError(err?.message || 'Feature expiry outcome is unknown. Review feature status before retrying.') }
    finally { expiryBusy.current = false; setExpiring(false) }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">{releases.length} feature releases <span className="text-gray-500">— per-lodge feature expiry only; binary app releases are under App Versions and are not controlled here.</span></p>
        <div className="flex items-center gap-2">
          <button onClick={runExpiry} disabled={expiring}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-amber-600 text-white hover:bg-amber-500 transition-colors disabled:opacity-50">
            <Clock size={13} className={expiring ? 'animate-spin' : ''} /> Expiry Check
          </button>
          <button onClick={load} className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors">
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {['all', 'active', 'scheduled', 'expired'].map(s => (
          <button key={s} onClick={() => setFilter(s)}
            className={`text-xs px-3 py-1.5 rounded-lg transition-colors ${filter === s ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}>
            {s.charAt(0).toUpperCase() + s.slice(1)} ({s === 'all' ? releases.length : (counts[s] || 0)})
          </button>
        ))}
      </div>
      {loading ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center text-gray-500 animate-pulse">Loading...</div>
      ) : error ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center">
          <AlertCircle size={32} className="mx-auto mb-3 text-red-400 opacity-60" />
          <p className="text-red-300 text-sm">{error}</p>
          <button onClick={load} className="mt-3 text-xs text-gray-400 hover:text-white underline">Retry</button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-gray-800 rounded-xl px-6 py-16 text-center text-gray-500">
          <Rocket size={32} className="mx-auto mb-3 opacity-40" /><p>No feature releases.</p>
        </div>
      ) : (
        <div className="bg-gray-800 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-900 text-gray-400 text-xs uppercase">
              <tr>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Lodge</th>
                <th className="px-4 py-3 text-left">Feature</th>
                <th className="px-4 py-3 text-left">Reason</th>
                <th className="px-4 py-3 text-left">Expires</th>
                <th className="px-4 py-3 text-left">Granted</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {paginated.map((r, i) => {
                const st = FEATURE_STATUS[r.status] || FEATURE_STATUS.active
                const Icon = st.icon
                return (
                  <tr key={`${r.lodge_id}-${r.feature_name}`} className={`hover:bg-gray-750 ${i % 2 === 1 ? 'bg-gray-800/60' : ''}`}>
                    <td className="px-4 py-3"><span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-full ${st.bg} ${st.color}`}><Icon size={12} /> {st.label}</span></td>
                    <td className="px-4 py-3 text-xs text-gray-300">{r.lodge_name || r.lodge_id?.slice(0, 8)}</td>
                    <td className="px-4 py-3 text-xs text-purple-300 font-medium">{r.feature_name}</td>
                    <td className="px-4 py-3 text-xs text-gray-400 max-w-48 truncate">{r.reason || '—'}</td>
                    <td className="px-4 py-3 text-xs">
                      {r.expires_at ? <div><span className="text-gray-300">{new Date(r.expires_at).toLocaleDateString()}</span><span className={`ml-1.5 text-[10px] ${r.status === 'expired' ? 'text-red-400' : 'text-amber-400'}`}>{timeUntil(r.expires_at)}</span></div> : <span className="text-gray-600">—</span>}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500">{timeAgo(r.granted_at)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  )
}

/** @param {{actorId:string}} props */
function AppVersionsTab({ actorId }) {
  const [confirmRelease, setConfirmRelease] = useState(/** @type {any} */ (null))
  // Array.isArray below checks only the container, not the RPC row shapes.
  const [releases, setReleases] = useState(/** @type {unknown[]} */ ([]))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [showCreate, setShowCreate] = useState(false)
  const [productId, setProductId] = useState('lodge-camp')
  const [newRelease, setNewRelease] = useState({ version: '', release_notes: '', channel: 'stable', force_update: false, min_version: '', product_id: 'lodge-camp' })
  const [creating, setCreating] = useState(false)
  // Frozen full-identity snapshots (product+channel+version+revision+fingerprint),
  // never a bare version: the same version in another product must not match.
  const [editingRelease, setEditingRelease] = useState(/** @type {any} */ (null))
  const [editingPctText, setEditingPctText] = useState('')
  const [stagingRelease, setStagingRelease] = useState(/** @type {any} */ (null))
  const [stagingPctText, setStagingPctText] = useState('')
  const [discovery, setDiscovery] = useState(/** @type {any} */ (null))
  const [discoveryStale, setDiscoveryStale] = useState(false)
  const [discoveryError, setDiscoveryError] = useState(/** @type {string|null} */ (null))
  const [checking, setChecking] = useState(false)
  const [recoveryTag, setRecoveryTag] = useState('')
  const [busyAction, setBusyAction] = useState(/** @type {string|null} */ (null))
  const [history, setHistory] = useState(/** @type {any} */ (null))
  const listFence = useRef(createCcReadFence())
  const discoveryFence = useRef(createCcReadFence())
  const actionFence = useRef(createCcReadFence())
  const historyFence = useRef(createCcReadFence())
  const busyRef = useRef(false)
  const [discoveryAllowed, setDiscoveryAllowed] = useState(false)
  for (const fence of [listFence, discoveryFence, actionFence, historyFence]) fence.current.setScope(productId)
  useLayoutEffect(() => () => {
    for (const fence of [listFence, discoveryFence, actionFence, historyFence]) fence.current.invalidate()
  }, [])

  useEffect(() => {
    let active = true
    const readStatus = window.api?.barLocal?.getStatus
    if (typeof readStatus === 'function') {
      readStatus().then(status => {
        if (active) setDiscoveryAllowed(status?.active_workspace === 'cloud' && status?.workspace_switching !== true
          && status?.authority_mode !== 'bar_local' && status?.workspace_isolation !== 'dedicated_bar')
      }).catch(() => { if (active) setDiscoveryAllowed(false) })
    }
    return () => { active = false }
  }, [])

  const adminApi = () => (typeof window !== 'undefined' && window.api && window.api.admin) ? window.api.admin : {}

  const load = useCallback(async () => {
    const requestedProduct = productId
    if (!listFence.current.hasScope(requestedProduct)) return
    const request = listFence.current.begin()
    setLoading(true)
    setError(null)
    try {
      const r = await window.api.admin.getReleases(requestedProduct)
      // ignore late responses after a product switch / newer request
      if (!listFence.current.isCurrent(request)) return
      if (!Array.isArray(r)) throw new Error('Release list is unavailable.')
      setReleases(r.filter(row => row?.product_id === requestedProduct))
    } catch (e) { if (listFence.current.isCurrent(request)) setError(e?.message || 'Failed to load') }
    if (listFence.current.isCurrent(request)) setLoading(false)
  }, [productId])

  useEffect(() => { load() }, [load])

  const loadDiscovery = useCallback(async () => {
    const requestedProduct = productId
    if (!discoveryFence.current.hasScope(requestedProduct)) return
    const request = discoveryFence.current.begin()
    const api = adminApi()
    if (typeof api.getReleaseDiscoveryState !== 'function') {
      setDiscoveryStale(true); setDiscoveryError('Discovery state is unavailable from this build.')
      return
    }
    try {
      const rows = await api.getReleaseDiscoveryState(requestedProduct)
      if (!discoveryFence.current.isCurrent(request)) return
      if (!Array.isArray(rows)) {
        // Preserve last known discovery as stale; never show another product's row or a fabricated "never".
        setDiscoveryStale(true); setDiscoveryError(rows?.error || 'Discovery state could not be loaded.')
        return
      }
      setDiscovery(rows.find((r) => r?.product_id === requestedProduct) || null)
      setDiscoveryStale(false); setDiscoveryError(null)
    } catch (e) {
      if (!discoveryFence.current.isCurrent(request)) return
      setDiscoveryStale(true); setDiscoveryError(e?.message || 'Discovery state could not be loaded.')
    }
  }, [productId])

  useEffect(() => { loadDiscovery() }, [loadDiscovery])

  const create = async () => {
    if (!newRelease.version.trim() || busyRef.current || !actionFence.current.hasScope(productId)) return
    busyRef.current = true
    const request = actionFence.current.begin()
    setCreating(true)
    try {
      setError(null); setNotice(null)
      const result = /** @type {{ok?: boolean, error?: string} | null} */ (await window.api.admin.createRelease({ ...newRelease, product_id: productId }))
      if (!actionFence.current.isCurrent(request)) return
      if (!result?.ok) throw new Error(result?.error || 'Release creation failed. Check the release list before retrying.')
      // success only after authoritative result; keep form data on failure
      setShowCreate(false)
      setNewRelease({ version: '', release_notes: '', channel: 'stable', force_update: false, min_version: '', product_id: productId })
      setNotice('Draft created. Run Check for releases to verify artifacts, then review and approve.')
      await load()
    } catch (e) { if (actionFence.current.isCurrent(request)) setError(e?.message || 'Release creation failed. Check the release list before retrying.') }
    finally { if (actionFence.current.isCurrent(request)) { busyRef.current = false; setCreating(false) } }
  }

  // ---- Release automation: discovery + authoritative activation ----
  const checkForReleases = async (tagOrVersion) => {
    if (!discoveryAllowed || busyRef.current || !actionFence.current.hasScope(productId)) return
    busyRef.current = true
    const request = actionFence.current.begin()
    setChecking(true); setError(null); setNotice(null)
    try {
      const api = adminApi()
      if (typeof api.checkForReleases !== 'function') throw new Error('Check for releases is unavailable')
      const requestedProduct = productId
      const result = await api.checkForReleases(requestedProduct, tagOrVersion ? { tagOrVersion } : {})
      if (!actionFence.current.isCurrent(request)) return
      if (!result?.ok) {
        const detail = Array.isArray(result?.results) && result.results[0]?.error ? (result.results[0].error.message || JSON.stringify(result.results[0].error)) : null
        throw new Error(result?.error || detail || 'Release discovery failed. Retry or re-authenticate.')
      }
      setNotice('Release check complete. Review verified drafts before approving.')
      await load(); await loadDiscovery()
    } catch (e) { if (actionFence.current.isCurrent(request)) setError(e?.message || 'Release discovery failed. Retry or re-authenticate.') }
    finally { if (actionFence.current.isCurrent(request)) { busyRef.current = false; setChecking(false) } }
  }

  // Row actions always act on the ROW's product/version/revision/fingerprint,
  // never the selector: a stale list or a product switch during approval must
  // not widen rollout (or retire) a different product's release.
  const rowProductId = (rel) => rel?.product_id || productId

  const mintOperationId = () => typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : ''

  // Single governed adapter for every release mutation (approve staged/full/
  // artifact, adjust percentage, pause, resume, retire). The legacy
  // updateRelease adapters are gone from this surface: they carried no
  // expected revision/fingerprint and matched by version only.
  // The operation ID is persisted once per frozen intent
  // until the server confirms, so a dropped acknowledgement retries with the
  // SAME id and identical payload (server replays without double-applying).
  const applyAction = async (rel, action, rolloutPctValue) => {
    if (!rel) return null
    let pct = rolloutPctValue
    if (action === 'approve_staged' || action === 'set_rollout') {
      const checked = validateRolloutPercentage(rolloutPctValue, {
        min: action === 'approve_staged' ? 1 : 0,
        policyLabel: action === 'approve_staged' ? 'whole-number percentage between 1 and 100' : 'whole-number percentage between 0 and 100'
      })
      if (!checked.ok) { setError(checked.message); return null }
      pct = checked.value
    }
    if (action === 'approve_full') pct = 100
    if (busyRef.current || !actionFence.current.hasScope(productId) || rowProductId(rel) !== productId) return null
    const key = `${releaseIdentityKey(rel)}:${action}`
    busyRef.current = true
    const request = actionFence.current.begin()
    setBusyAction(key); setError(null); setNotice(null)
    try {
      const intent = prepareReleaseIntent(window.localStorage, actorId, rel, action, pct ?? null, mintOperationId)
      const operationId = intent.operationId
      const api = adminApi()
      const result = /** @type {{ok?: boolean, error?: string, code?: string, reauthRequired?: boolean} | null} */ (await api.applyReleaseAction({
        product_id: rowProductId(rel), version: rel.version, action,
        ...(pct !== undefined && pct !== null ? { rollout_pct: pct } : {}),
        ...(rel.revision !== undefined && rel.revision !== null ? { expected_revision: rel.revision } : {}),
        operation_id: operationId,
        ...((action === 'approve_artifact' || action === 'approve_staged' || action === 'approve_full') && rel.artifact_fingerprint ? { expected_artifact_fingerprint: rel.artifact_fingerprint } : {})
      }))
      const confirmed = isConfirmedReleaseIntent(result, rel, action, operationId)
      if (confirmed || isDefinitiveReleaseRefusal(result)) completeReleaseIntent(window.localStorage, intent)
      if (!actionFence.current.isCurrent(request)) return null
      if (!confirmed) {
        const reauth = result?.reauthRequired ? ' Re-authenticate Command Central (fresh reauthentication required) and retry with this same reviewed intent.' : ''
        throw new Error((result?.error || `Release outcome is unknown (operation ${operationId}). Review the audit before retrying the same intent.`) + reauth)
      }
      setNotice(`${action} confirmed for v${rel.version}.`)
      await load(); await loadDiscovery()  // success after authoritative result; refresh list
      return result
    } catch (e) { if (actionFence.current.isCurrent(request)) setError(e?.message || `Could not ${action}`); return null }
    finally { if (actionFence.current.isCurrent(request)) { busyRef.current = false; setBusyAction(null) } }
  }

  // Adjust percentage: re-match the frozen full identity against the current
  // list first, so a revision/fingerprint change since editing opened fails
  // closed instead of writing to a release the operator no longer sees.
  const saveAdjust = async () => {
    if (!editingRelease) return
    const current = findReleaseByIdentity(releases, editingRelease)
    if (!current) {
      setError('This release changed since you opened Adjust (product/channel/version/revision/artifact no longer match). No change was made — review the refreshed row before retrying.')
      setEditingRelease(null)
      return
    }
    const checked = validateRolloutPercentage(editingPctText, { min: 0, policyLabel: 'whole-number percentage between 0 and 100' })
    if (!checked.ok) { setError(checked.message); return }
    const result = await applyAction(current, 'set_rollout', checked.value)
    if (result) setEditingRelease(null)
  }

  // Staged approval: the operator types an explicit percentage (no default),
  // sees the affected cohort, then reviews a confirmation bound to that value.
  const reviewStaged = () => {
    if (!stagingRelease) return
    const current = findReleaseByIdentity(releases, stagingRelease)
    if (!current) {
      setError('This release changed since you opened Stage rollout (product/channel/version/revision/artifact no longer match). No change was made — review the refreshed row before retrying.')
      setStagingRelease(null)
      return
    }
    const checked = validateRolloutPercentage(stagingPctText, { min: 1, policyLabel: 'whole-number percentage between 1 and 100' })
    if (!checked.ok) { setError(checked.message); return }
    setConfirmRelease({ version: current.version, action: 'approve_staged', release: current, rolloutPct: checked.value })
  }

  const showHistory = async (rel) => {
    const api = adminApi()
    if (typeof api.getReleaseAudit !== 'function') { setError('Release history is unavailable from this build.'); return }
    const requestedProduct = rowProductId(rel)
    if (!historyFence.current.hasScope(requestedProduct)) return
    const request = historyFence.current.begin()
    try {
      const rows = await api.getReleaseAudit(requestedProduct, rel.version, 50)
      if (!historyFence.current.isCurrent(request)) return
      if (rows?.ok === false || (!Array.isArray(rows) && !Array.isArray(rows?.rows))) throw new Error('Release audit history is unavailable.')
      const events = Array.isArray(rows) ? rows : rows.rows
      if (reconcileReleaseIntent(window.localStorage, actorId, rel, events)) {
        setNotice('The pending local release operation was reconciled with its matching audit event.')
      }
      setHistory({ productId: requestedProduct, version: rel.version, revision: rel.revision ?? null, rows: events })
    }
    catch (e) { if (historyFence.current.isCurrent(request)) setError(e?.message || 'Could not load audit history') }
  }

  const selectProduct = (next) => {
    for (const fence of [listFence, discoveryFence, actionFence, historyFence]) fence.current.setScope(next)
    busyRef.current = false
    setProductId(next); setReleases([]); setDiscovery(null); setDiscoveryStale(false); setDiscoveryError(null)
    setHistory(null); setEditingRelease(null); setStagingRelease(null); setConfirmRelease(null)
    setError(null); setNotice(null); setCreating(false); setChecking(false); setBusyAction(null)
    setShowCreate(false); setRecoveryTag('')
    setNewRelease({ version: '', release_notes: '', channel: 'stable', force_update: false, min_version: '', product_id: next })
  }

  const labelForProduct = (pid) => pid === 'hotel' ? 'HotelOS' : pid === 'hospitality-pos' ? 'Restaurant & Bar POS' : 'LodgingOS'
  const productLabel = labelForProduct(productId)
  const confirmProductLabel = labelForProduct(confirmRelease?.release?.product_id || productId)
  const repoName = productId === 'hotel' ? 'boroko-hotel-releases' : productId === 'hospitality-pos' ? 'boroko-hospitality-pos-releases' : 'boroko-bookings-releases'

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <select value={productId} onChange={e => selectProduct(e.target.value)} className="text-xs bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-1.5">
            <option value="lodge-camp">LodgingOS</option><option value="hotel">HotelOS</option><option value="hospitality-pos">Hospitality POS</option>
          </select>
          <p className="text-xs text-gray-400">{releases.length} app versions</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => checkForReleases(recoveryTag.trim() || undefined)} disabled={checking || !discoveryAllowed}
            className="text-xs px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-50 transition-colors flex items-center gap-1">
            <RefreshCw size={12} className={checking ? 'animate-spin' : ''} /> {checking ? 'Checking...' : 'Check for releases'}
          </button>
          <button onClick={() => setShowCreate(!showCreate)}
            className="text-xs px-3 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-500 transition-colors flex items-center gap-1">
            <Plus size={12} /> New Release
          </button>
          <button onClick={load} className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white transition-colors flex items-center gap-1">
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
      </div>
      {/* manual recovery for releases published before this system was enabled */}
      <div className="flex items-center gap-2">
        <input type="text" value={recoveryTag} onChange={e => setRecoveryTag(e.target.value)} placeholder="exact tag or version, e.g. v1.4.0"
          className="w-72 bg-gray-800 border border-gray-700 text-white text-xs rounded-lg px-3 py-1.5" />
        <button onClick={() => checkForReleases(recoveryTag.trim() || undefined)} disabled={checking || !discoveryAllowed || !recoveryTag.trim()}
          className="text-xs px-3 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600 hover:text-white disabled:opacity-50">
          Reconcile existing release
        </button>
        <span className="text-[10px] text-gray-500">Recovery for releases published before this system was enabled. Same verification + draft review; never auto-approves.</span>
      </div>
      {!discoveryAllowed && <p className="text-xs text-amber-300">Direct release discovery is unavailable in local or unverified workspaces. Review retained release evidence locally.</p>}
      {/* GitHub publication status + verification + last successful check + rollout status are shown separately */}
      <div className="flex flex-wrap items-center gap-3 text-[10px] text-gray-400 bg-gray-800 rounded-lg px-3 py-2">
        <span>Product: <b className="text-gray-200">{productLabel}</b> <span className="text-gray-500">(binary desktop releases — separate from feature expiry)</span></span>
        <span>Discovery: {discoveryStale ? <span className="text-amber-300">unavailable — showing last known (stale)</span> : discovery ? 'recorded' : 'not recorded'}</span>
        <span>Last successful check: {discovery?.last_success_at ? new Date(discovery.last_success_at).toLocaleString() : 'never'}</span>
        <span>Last attempt: {discovery?.last_attempt_at ? new Date(discovery.last_attempt_at).toLocaleString() : 'never'}</span>
        {discoveryError && <span className="text-red-300">{discoveryError}</span>}
        {discovery?.consecutive_failures > 0 && <span className="text-red-300">Consecutive failures: {discovery.consecutive_failures}</span>}
        {discovery?.last_error && <span className="text-red-300">Last check failed: {typeof discovery.last_error === 'string' ? discovery.last_error : (discovery.last_error.message || JSON.stringify(discovery.last_error))}</span>}
      </div>
      {notice && <div className="bg-green-950/30 border border-green-900/40 rounded-xl p-3 text-green-300 text-xs">{notice}</div>}
      {error && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 flex items-center gap-3">
          <AlertTriangle size={14} className="text-red-400 shrink-0" />
          <p className="text-red-300 text-xs flex-1">{error}</p>
          <button onClick={load} className="text-xs text-red-400 hover:text-white underline">Retry</button>
        </ErrorNotice>
      )}
      {showCreate && (
        <div className="bg-gray-800 rounded-xl p-4 space-y-3">
          <p className="text-xs font-semibold text-gray-400">New Release</p>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="text-[10px] text-gray-500 block mb-1">Version *</label>
              <input type="text" value={newRelease.version} onChange={e => setNewRelease(f => ({ ...f, version: e.target.value }))} placeholder="1.4.0" className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2" /></div>
            <div><label className="text-[10px] text-gray-500 block mb-1">Channel</label>
              <select value={newRelease.channel} onChange={e => setNewRelease(f => ({ ...f, channel: e.target.value }))} className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2">
                <option value="stable">Stable</option><option value="beta">Beta</option><option value="dev">Dev</option>
              </select></div>
          </div>
          <div><label className="text-[10px] text-gray-500 block mb-1">Release Notes</label>
            <textarea value={newRelease.release_notes} onChange={e => setNewRelease(f => ({ ...f, release_notes: e.target.value }))} className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2 h-20" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="text-[10px] text-gray-500 block mb-1">Min Version</label>
              <input type="text" value={newRelease.min_version} onChange={e => setNewRelease(f => ({ ...f, min_version: e.target.value }))} placeholder="1.3.0" className="w-full bg-gray-700 border border-gray-600 text-white text-sm rounded-lg px-3 py-2" /></div>
            <div className="flex items-end"><label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
              <input type="checkbox" checked={newRelease.force_update} onChange={e => setNewRelease(f => ({ ...f, force_update: e.target.checked }))} className="rounded border-gray-600" /> Force update</label></div>
          </div>
          <div className="flex gap-2">
            <button onClick={create} disabled={creating || !newRelease.version.trim()} className="text-xs px-4 py-1.5 rounded-lg bg-purple-600 text-white hover:bg-purple-500 disabled:opacity-50">{creating ? 'Creating...' : 'Create'}</button>
            <button onClick={() => setShowCreate(false)} className="text-xs px-4 py-1.5 rounded-lg bg-gray-700 text-gray-300 hover:bg-gray-600">Cancel</button>
          </div>
        </div>
      )}
      <div className="bg-gray-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-gray-500 animate-pulse">Loading releases...</div>
        ) : releases.length === 0 ? (
          <div className="p-8 text-center text-gray-500"><Rocket size={32} className="mx-auto mb-3 opacity-40" /><p>No releases yet.</p></div>
        ) : (
          <div className="divide-y divide-gray-700">
            {[...releases].sort((a, b) => compareVersions(
              (/** @type {{version?: unknown} | null} */ (b))?.version,
              (/** @type {{version?: unknown} | null} */ (a))?.version
            )).map(rel => (
              <div key={rel.id} className="px-4 py-4 hover:bg-gray-750">
                <div className="flex items-center gap-3 mb-2">
                  <span className="text-sm font-mono font-bold text-white">v{rel.version}</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300">{rel.product_id}</span>
                  {/* Command Central rollout status (separate from GitHub publication + verification) */}
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${RELEASE_STATUS_COLORS[rel.status]}`}>rollout: {rel.status}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${CHANNEL_COLORS[rel.channel]}`}>{rel.channel}</span>
                  {/* GitHub publication status */}
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-700 text-gray-300">github: {rel.github_release_status || (rel.source === 'github_discovery' ? 'published' : 'n/a')}{rel.github_tag ? ` ${rel.github_tag}` : ''}{rel.github_published_at ? ` @ ${new Date(rel.github_published_at).toLocaleDateString()}` : ''}</span>
                  {/* verification results */}
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${rel.verification_state === 'verified' ? 'bg-green-500/20 text-green-300' : rel.verification_state === 'failed' || rel.verification_state === 'changed' ? 'bg-red-500/20 text-red-300' : 'bg-gray-700 text-gray-300'}`}>verify: {rel.verification_state || 'unverified'}</span>
                  {/* approval status separate from rollout status + verification */}
                  {needsArtifactApproval(rel)
                    ? <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-amber-500/20 text-amber-300">Needs artifact approval</span>
                    : rel.verification_state === 'verified' && rel.approved_artifact_fingerprint === rel.artifact_fingerprint && rel.artifact_fingerprint
                      ? <span className="text-[10px] px-2 py-0.5 rounded-full bg-green-500/20 text-green-300">approval bound</span>
                      : null}
                  {rel.force_update && <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-300">forced</span>}
                </div>
                {rel.artifact_changed_at && <div className="text-[10px] text-red-300 mb-1">⚠ Artifact changed at {new Date(rel.artifact_changed_at).toLocaleString()} — prior approval revoked; re-review required.</div>}
                {rel.verification_state === 'failed' && <div className="text-[10px] text-red-300 mb-1">Verification failed{Array.isArray(rel.verification?.reasons) && rel.verification.reasons.length ? `: ${rel.verification.reasons.slice(0, 6).join(', ')}` : ''}. Not eligible.</div>}
                {rel.release_notes && <p className="text-[11px] text-gray-400 mb-2 line-clamp-2">{rel.release_notes}</p>}
                {/* exact artifacts */}
                {(rel.manifest_path || rel.trusted_sha512 || (rel.artifact_identity?.artifacts?.length)) && (
                  <div className="mb-2 text-[10px] text-gray-500 space-y-0.5">
                    {rel.manifest_path && <div>artifact: <span className="text-gray-300 font-mono">{rel.manifest_path}</span>{rel.artifact_size != null ? ` (${rel.artifact_size} bytes)` : ''}</div>}
                    {rel.trusted_sha512 && <div>sha512: <span className="text-gray-300 font-mono break-all">{String(rel.trusted_sha512).slice(0, 24)}…</span></div>}
                    {rel.artifact_fingerprint && <div>fingerprint: <span className="text-gray-300 font-mono">{String(rel.artifact_fingerprint).slice(0, 16)}…</span></div>}
                  </div>
                )}
                <div className="mb-2 text-[10px] text-gray-500">
                  <span>revision <span className="text-gray-300 font-mono">{rel.revision === null || rel.revision === undefined ? 'not recorded' : String(rel.revision)}</span></span>
                  <span> · verified <span className="text-gray-300">{rel.verified_at ? new Date(rel.verified_at).toLocaleString() : 'not recorded'}</span></span>
                  {rel.approved_at && <span> · approved <span className="text-gray-300">{new Date(rel.approved_at).toLocaleString()}</span>{rel.approved_by ? ` by ${rel.approved_by}` : ''}</span>}
                  <span> · distribution intent: {rel.status} at {rel.rollout_pct}% — installed coverage is not recorded on this release row</span>
                  {rel.status === 'paused' && <span className="block text-blue-300">Paused{rel.paused_from ? ` from ${rel.paused_from}` : ''}; rollout {rel.rollout_pct}% is preserved and nothing becomes eligible until this release is separately resumed.</span>}
                </div>
                <div className="flex items-center gap-3 mb-2">
                  <span className="text-[10px] text-gray-500 w-16">Rollout</span>
                  <div className="flex-1 bg-gray-700 rounded-full h-2"><div className="bg-purple-500 rounded-full h-2 transition-all" style={{ width: `${rel.rollout_pct}%` }} /></div>
                  <span className="text-xs text-white font-mono w-10 text-right">{rel.rollout_pct}%</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {editingRelease && sameReleaseIdentity(editingRelease, rel) ? (
                    <>
                      <label className="text-[10px] text-gray-500">New rollout % (0–100)</label>
                      <input type="text" inputMode="numeric" value={editingPctText} onChange={e => setEditingPctText(e.target.value)} placeholder="e.g. 25" className="w-20 text-xs bg-gray-700 border border-gray-600 text-white rounded px-2 py-1" />
                      {(() => { const c = validateRolloutPercentage(editingPctText, { min: 0 }); return c.ok ? <span className="text-[10px] text-gray-400">{describeRolloutCohort(c.value)}</span> : editingPctText.trim() ? <span className="text-[10px] text-red-300">{c.message}</span> : null })()}
                      <button onClick={saveAdjust} disabled={!!busyAction} className="text-[10px] text-green-400 hover:text-green-300 disabled:opacity-40">Save</button>
                      <button onClick={() => setEditingRelease(null)} className="text-[10px] text-gray-500 hover:text-gray-300">Cancel</button>
                    </>
                  ) : releaseActionAvailability(rel, 'set_rollout').supported ? (
                    <button onClick={() => { setEditingRelease(rel); setEditingPctText(String(rel.rollout_pct ?? '')); setError(null) }} disabled={!!busyAction} className="text-[10px] text-purple-400 hover:text-purple-300 disabled:opacity-40 flex items-center gap-1"><ArrowUp size={10} /> Adjust</button>
                  ) : rel.status === 'rolling_out' ? (
                    <span className="text-[10px] text-gray-500">{releaseActionAvailability(rel, 'set_rollout').reason}</span>
                  ) : null}
                  {rel.status === 'draft' && stagingRelease && sameReleaseIdentity(stagingRelease, rel) ? (
                    <>
                      <label className="text-[10px] text-gray-500">Staged rollout % (1–100, no default)</label>
                      <input type="text" inputMode="numeric" value={stagingPctText} onChange={e => setStagingPctText(e.target.value)} placeholder="e.g. 10" className="w-20 text-xs bg-gray-700 border border-gray-600 text-white rounded px-2 py-1" />
                      {(() => { const c = validateRolloutPercentage(stagingPctText, { min: 1 }); return c.ok ? <span className="text-[10px] text-gray-400">{describeRolloutCohort(c.value)}</span> : stagingPctText.trim() ? <span className="text-[10px] text-red-300">{c.message}</span> : null })()}
                      <button onClick={reviewStaged} disabled={!!busyAction} className="text-[10px] text-amber-400 hover:text-amber-300 disabled:opacity-40">Review staged approval…</button>
                      <button onClick={() => setStagingRelease(null)} className="text-[10px] text-gray-500 hover:text-gray-300">Cancel</button>
                    </>
                  ) : rel.status === 'draft' ? (
                    <>
                      {releaseActionAvailability(rel, 'approve_staged').supported
                        ? <button onClick={() => { setStagingRelease(rel); setStagingPctText(''); setError(null) }} disabled={!!busyAction} className="text-[10px] text-amber-400 hover:text-amber-300 disabled:opacity-40 flex items-center gap-1"><Play size={10} /> Stage rollout…</button>
                        : <span className="text-[10px] text-gray-500">{releaseActionAvailability(rel, 'approve_staged').reason}</span>}
                      {releaseActionAvailability(rel, 'approve_full').supported && <button onClick={() => setConfirmRelease({ version: rel.version, action: 'approve_full', release: rel, rolloutPct: 100 })} disabled={!!busyAction} className="text-[10px] text-green-400 hover:text-green-300 disabled:opacity-40">Approve full…</button>}
                    </>
                  ) : null}
                  {rel.status === 'rolling_out' && <>
                    {releaseActionAvailability(rel, 'approve_full').supported
                      ? <button onClick={() => setConfirmRelease({ version: rel.version, action: 'approve_full', release: rel, rolloutPct: 100 })} disabled={!!busyAction} className="text-[10px] text-green-400 hover:text-green-300 disabled:opacity-40">Upgrade to full…</button>
                      : <span className="text-[10px] text-gray-500">{releaseActionAvailability(rel, 'approve_full').reason}</span>}
                    {releaseActionAvailability(rel, 'pause').supported && <button onClick={() => applyAction(rel, 'pause')} disabled={!!busyAction} className="text-[10px] text-blue-400 hover:text-blue-300 disabled:opacity-40 flex items-center gap-1"><Pause size={10} /> Pause</button>}
                  </>}
                  {rel.status === 'full' && releaseActionAvailability(rel, 'pause').supported && <button onClick={() => applyAction(rel, 'pause')} disabled={!!busyAction} className="text-[10px] text-blue-400 hover:text-blue-300 disabled:opacity-40 flex items-center gap-1"><Pause size={10} /> Pause full</button>}
                  {rel.status === 'paused' && (releaseActionAvailability(rel, 'resume').supported
                    ? <button onClick={() => applyAction(rel, 'resume')} disabled={!!busyAction} className="text-[10px] text-amber-400 hover:text-amber-300 disabled:opacity-40 flex items-center gap-1"><Play size={10} /> Resume</button>
                    : <span className="text-[10px] text-gray-500">{releaseActionAvailability(rel, 'resume').reason}</span>)}
                  {/* explicit re-approval of verified artifact; preserves status + percentage + paused */}
                  {needsArtifactApproval(rel) && rel.status !== 'draft' && rel.status !== 'retired' && (releaseActionAvailability(rel, 'approve_artifact').supported
                    ? <button onClick={() => setConfirmRelease({ version: rel.version, action: 'approve_artifact', release: rel })} disabled={!!busyAction} className="text-[10px] text-amber-400 hover:text-amber-300 disabled:opacity-40" title="Bind approval to the exact verified artifact currently published; paused state and percentage are preserved">Approve verified artifact…</button>
                    : <span className="text-[10px] text-gray-500">{releaseActionAvailability(rel, 'approve_artifact').reason}</span>)}
                  {(rel.status === 'rolling_out' || rel.status === 'paused' || rel.status === 'full') && releaseActionAvailability(rel, 'retire').supported && <button onClick={() => applyAction(rel, 'retire')} disabled={!!busyAction} className="text-[10px] text-red-400 hover:text-red-300 disabled:opacity-40">Retire</button>}
                  <button onClick={() => showHistory(rel)} className="text-[10px] text-gray-400 hover:text-white">history</button>
                </div>
                <p className="text-[10px] text-gray-600 mt-2">Created {new Date(rel.created_at).toLocaleString()}</p>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* approval confirmation shows exact version, artifacts, intended percentage before it goes through */}
      <DarkConfirmDialog
        open={!!confirmRelease}
        title={confirmRelease?.action === 'approve_artifact'
          ? `Approve verified artifact for v${confirmRelease?.version || ''} on ${confirmProductLabel}?`
          : confirmRelease?.action === 'approve_full'
            ? `Approve FULL${confirmRelease?.release?.status === 'rolling_out' ? ' (widens staged distribution to 100%)' : ''} rollout of v${confirmRelease?.version || ''} on ${confirmProductLabel}?`
            : `Approve STAGED rollout of v${confirmRelease?.version || ''} on ${confirmProductLabel}?`}
        message={confirmRelease ? approvalMessage(confirmRelease.release, confirmRelease.action, confirmRelease.action === 'approve_full' ? 100 : (confirmRelease.rolloutPct ?? 0), confirmProductLabel) : ''}
        confirmLabel={confirmRelease?.action === 'approve_artifact' ? 'Approve verified artifact' : confirmRelease?.action === 'approve_full' ? 'Approve Full' : 'Approve Staged'}
        onConfirm={async () => {
          if (!confirmRelease) return
          const rel = confirmRelease.release
          const action = confirmRelease.action
          // Frozen percentage from the staging editor; never derived from
          // shared edit state and never defaulted. applyAction mints/retains
          // one operation ID for this exact intent (no time-derived ID).
          const pct = action === 'approve_staged' ? confirmRelease.rolloutPct : action === 'approve_full' ? 100 : undefined
          const current = findReleaseByIdentity(releases, rel)
          setConfirmRelease(null)
          if (!current) {
            setError('This release changed since you opened the confirmation (product/channel/version/revision/artifact no longer match). No change was made — review the refreshed row before retrying.')
            return
          }
          // approve_artifact preserves rollout status + percentage + paused; no pct passed
          await applyAction(current, action, pct)
        }}
        onCancel={() => setConfirmRelease(null)}
      />
      {history && (
        <div className="bg-gray-800 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-gray-300">Audit history — {labelForProduct(history.productId)} v{history.version}{history.revision !== null && history.revision !== undefined ? ` (revision ${history.revision} when opened)` : ''}</p>
            <button onClick={() => setHistory(null)} className="text-[10px] text-gray-500 hover:text-white">Close</button>
          </div>
          {(!history.rows || history.rows.length === 0) ? <p className="text-[10px] text-gray-500">No audit events.</p> : (
            <ul className="space-y-1 max-h-60 overflow-auto">
              {history.rows.map((e, i) => (
                <li key={e.id || i} className="text-[10px] text-gray-400 border-b border-gray-700 pb-1">
                  <span className="text-gray-200">{e.action}</span> by {e.actor_kind}:{e.actor_id} at {e.occurred_at ? new Date(e.occurred_at).toLocaleString() : ''}
                  {(e.before_state || e.after_state) ? ` · status ${e.before_state?.status ?? '?'} → ${e.after_state?.status ?? '?'} · rollout ${e.before_state?.rollout_pct ?? '?'}% → ${e.after_state?.rollout_pct ?? '?'}%` : ''}
                  {e.operation_id ? ` · operation ${e.operation_id}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

export default function Releases() {
  const { user, authRuntimeStatus } = useAuth()
  const scope = commandCentralOperatorScope(user, authRuntimeStatus)
  if (!scope || !user?.id) return <p className="text-sm text-amber-300">Sign in to view releases.</p>
  return <ScopedReleases key={scope} actorId={String(user.id)} />
}

/** @param {{actorId:string}} props */
function ScopedReleases({ actorId }) {
  const [tab, setTab] = useState('features')

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Rocket className="text-purple-400" size={20} />
        <h2 className="text-white font-semibold text-lg">Releases</h2>
      </div>
      <div className="flex gap-1 bg-gray-800 rounded-lg p-1">
        {[['features', 'Features'], ['versions', 'App Versions']].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex-1 text-xs py-2 rounded-md transition-colors ${tab === id ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'features' && <FeaturesTab />}
      {tab === 'versions' && <AppVersionsTab actorId={actorId} />}
    </div>
  )
}
