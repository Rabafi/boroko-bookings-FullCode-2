import { useCallback, useEffect, useRef, useState } from 'react'
import {
  authorityIdFromStatus,
  clearReportingStatus,
  defaultReportingStatusStorage,
  loadReportingStatus,
  reportingStatusScopeKey,
  saveReportingStatus
} from './barReportingStatusPersistence'

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function safeMessage(error, fallback) {
  const raw = error instanceof Error ? error.message : ''
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^BarLocalAdapterError:\s*/i, '')
    .slice(0, 280) || fallback
}

function localDate(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Not confirmed'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

/**
 * Completed-sales reporting setup (separate from licence activation and from
 * cloud disaster-recovery backups). "Active" is shown only with verified
 * service configuration AND receiver acknowledgement evidence; a saved
 * receiver or an enabled flag alone stays "waiting for acknowledgement".
 * `scope` ({business_id, outlet_id, account_id, authority_id?}) binds the
 * durable retention below to the signed-in Bar; without a complete scope
 * only the in-session retention applies.
 */
export default function LocalBarReportingSetup({ isOwner = false, scope = null }) {
  const [phase, setPhase] = useState('loading')
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [enrollmentCode, setEnrollmentCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  // Last VERIFIED reporting status. A failed refresh retains it (labelled
  // with its verification time) instead of discarding the acknowledgement
  // evidence. Retention is also persisted durably per exact scope (§3), so
  // it survives a cold restart; a scope/account change discards it.
  const retainedStatus = useRef(null)
  const [statusStale, setStatusStale] = useState(false)
  const [statusVerifiedAt, setStatusVerifiedAt] = useState('')
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const scopeKey = reportingStatusScopeKey(scope)
  const previousScopeRef = useRef(scope)
  const previousScopeKeyRef = useRef(scopeKey)

  const refresh = useCallback(async () => {
    setPhase('loading')
    setError('')
    if (!retainedStatus.current) {
      // Cold-start restore (§3): seed retention from the durable store for
      // this exact scope before verifying. Validation/scope checks happen
      // in the persistence helper; a bad record is discarded there.
      const saved = loadReportingStatus(defaultReportingStatusStorage(), scopeRef.current)
      if (saved) retainedStatus.current = { status: saved.status, verifiedAt: saved.verified_at }
    }
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.adminCloudSyncStatus !== 'function') {
        throw new Error('This app build does not expose reporting status. Update the app before relying on reporting setup.')
      }
      const response = record(await bridge.adminCloudSyncStatus())
      const view = record(response.status)
      if (response.ok !== true || typeof view.available !== 'boolean') {
        throw new Error('The local service did not return a complete reporting status.')
      }
      retainedStatus.current = { status: view, verifiedAt: new Date().toISOString() }
      // Durable layer (§3): persist the newly verified status for a cold
      // restart. Authority binding via getStatus is best-effort; a fresh
      // "not available" view clears the saved record instead of saving.
      let persistScope = scopeRef.current
      try {
        if (persistScope && !persistScope.authority_id && typeof bridge?.getStatus === 'function') {
          const authorityId = authorityIdFromStatus(await bridge.getStatus(), persistScope)
          if (authorityId) persistScope = { ...persistScope, authority_id: authorityId }
        }
      } catch { /* authority binding is best-effort; the view is still verified */ }
      saveReportingStatus(defaultReportingStatusStorage(), { scope: persistScope, status: view, verifiedAt: retainedStatus.current.verifiedAt })
      setStatus(view)
      setStatusVerifiedAt(retainedStatus.current.verifiedAt)
      setStatusStale(false)
      setPhase('ready')
    } catch (cause) {
      if (retainedStatus.current) {
        // Keep the last verified status visible, labelled stale, rather than
        // throwing away receiver-acknowledgement evidence on a transient
        // refresh failure. The failed refresh itself stays visible as error.
        setStatus(retainedStatus.current.status)
        setStatusVerifiedAt(retainedStatus.current.verifiedAt)
        setStatusStale(true)
        setPhase('ready')
      } else {
        setStatus(null)
        setPhase('unavailable')
      }
      setError(safeMessage(cause, 'Reporting status could not be verified.'))
    }
  }, [])

  // Scope/account change (other Bar, other operator, sign-out of the
  // previous account): the previous scope's retained/persisted status is
  // discarded - purged for the old account when the account itself changed
  // - and the new scope starts by verifying again.
  useEffect(() => {
    const previousKey = previousScopeKeyRef.current
    if (previousKey && previousKey !== scopeKey) {
      const previousScope = previousScopeRef.current
      const storage = defaultReportingStatusStorage()
      if (String(previousScope?.account_id || '') !== String(scope?.account_id || '')) {
        clearReportingStatus(storage, { accountId: String(previousScope?.account_id || '') })
      } else {
        clearReportingStatus(storage, { scope: previousScope })
      }
      retainedStatus.current = null
      setStatus(null)
      setStatusStale(false)
      setStatusVerifiedAt('')
    }
    previousScopeKeyRef.current = scopeKey
    previousScopeRef.current = scope
  }, [scope, scopeKey])

  useEffect(() => { void refresh() }, [refresh, scopeKey])

  const transport = status?.transport
  // Receipt evidence only: a receiver acknowledgement watermark. A local
  // upload pass that sent nothing (or was never acknowledged) is NOT active,
  // however successful it looked locally. Older services without the
  // explicit flag fall back to the watermark itself.
  const hasReceipt = status?.receiver_acknowledged === true
    || (status?.receiver_acknowledged === undefined
      && status?.acknowledged_watermark !== null && status?.acknowledged_watermark !== undefined)
  // A configured link becomes active only after a receiver acknowledges a batch.
  const stateLabel = phase === 'loading' ? 'Checking…'
    : phase === 'unavailable' ? 'Status unavailable'
    : !status?.available || transport === 'disabled' ? 'Not set up on this service'
    : transport === 'local_test' ? 'Local test receiver only'
    : transport === 'approved' && status.configured === true && status.enabled === true && status.signing_secret_configured === true && hasReceipt ? 'Active'
    : transport === 'approved' ? 'Setup required'
    : 'Setup required'
  const canConfigure = isOwner && transport === 'approved'

  const linkOwner = async () => {
    const code = enrollmentCode.trim()
    if (!/^bol_[A-Za-z0-9_-]{40,96}$/.test(code)) { setError('Enter a valid one-time owner connection code.'); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const bridge = window.api?.barLocal
      const response = record(await bridge.adminCloudSyncClaimOwnerLink({ enrollment_code: code }))
      if (response.ok !== true) throw new Error('The owner connection was not confirmed by the local service.')
      setEnrollmentCode('')
      setNotice('Approve this Bar in the owner portal, then enable reporting here.')
      await refresh()
    } catch (cause) {
      setError(safeMessage(cause, 'The owner connection could not be confirmed.'))
    } finally { setBusy(false) }
  }

  const enableReporting = async () => {
    if (!window.confirm('Enable optional reporting uploads to the server-provisioned receiver? Local trading will continue offline.')) return
    setBusy(true); setError(''); setNotice('')
    try {
      const response = record(await window.api?.barLocal?.adminCloudSyncConfig({ enabled: true }))
      if (response.ok !== true) throw new Error('Reporting could not be enabled by the local service.')
      setNotice('Reporting is enabled. The owner connection must be approved before uploads can be delivered.')
      await refresh()
    } catch (cause) { setError(safeMessage(cause, 'Reporting could not be enabled.')) }
    finally { setBusy(false) }
  }

  const sendNow = async () => {
    setBusy(true); setError(''); setNotice('')
    try {
      const bridge = window.api?.barLocal
      const response = record(await bridge.adminCloudSyncRun({}))
      if (response.ok !== true && response.status !== 'ok') {
        throw new Error(typeof response.error?.message === 'string' ? response.error.message : 'The reporting upload pass did not complete. Check Status details for support below.')
      }
      setNotice('Reporting upload pass requested. Refresh to see the receiver acknowledgement.')
      await refresh()
    } catch (cause) {
      setError(safeMessage(cause, 'The reporting upload pass could not be started.'))
    } finally { setBusy(false) }
  }

  return (
    <div className="mt-4 rounded-xl border border-[#e5d9de] bg-[#faf5f7] p-4">
      <h3 className="text-base font-bold text-[#35242c]">Completed-sales reporting</h3>
      <p className="mt-1 text-sm text-[#806d73]">
        Optional: upload signed reporting events to your server-provisioned owner receiver.
        This is separate from your licence (which only grants access) and from cloud disaster-recovery
        backups in Local Recovery (reporting uploads are not backups). Local trading never depends on it.
      </p>

      {phase === 'loading' && <p role="status" className="mt-3 text-sm text-[#806d73]">Checking reporting status…</p>}
      {phase === 'unavailable' && <div className="mt-3">
        <p role="alert" className="text-sm text-[#8b3027]">Reporting status unavailable. {error || 'Try again with Review status.'}</p>
        <button type="button" onClick={() => void refresh()} disabled={busy} className="mt-2 rounded-lg border border-[#d7c9c8] bg-white px-3 py-1.5 text-xs font-bold text-[#5d464e] disabled:opacity-50">Retry</button>
      </div>}
      {phase === 'ready' && <>
        <p className="mt-3 text-sm font-semibold text-[#35242c]">Reporting status: {stateLabel}</p>
        {statusStale && <p className="mt-1 text-sm text-[#8b5a00]">Showing the last verified reporting status from {localDate(statusVerifiedAt)}. The latest refresh failed, so this is not a live update.</p>}
        {stateLabel === 'Active' && <p className="mt-1 text-sm text-[#5d464e]">Last receiver acknowledgement: {localDate(status.last_acknowledged_at)}{status.acknowledged_watermark !== null && status.acknowledged_watermark !== undefined ? ` · acknowledged watermark ${String(status.acknowledged_watermark)}` : ''}.</p>}
        {stateLabel === 'Not set up on this service' && <p className="mt-1 text-sm text-[#5d464e]">Reporting upload is not provisioned on this Bar service. Ask support to complete reporting setup; no receiver address is asked for until it is.</p>}
        {stateLabel === 'Local test receiver only' && <p className="mt-1 text-sm text-[#5d464e]">This service is limited to a loopback test receiver. Customer reporting is not active.</p>}

        {canConfigure && stateLabel === 'Setup required' && <div className="mt-3">
          <label className="block text-sm font-semibold text-[#35242c]">One-time owner connection code
            <input type="password" value={enrollmentCode} onChange={(event) => setEnrollmentCode(event.target.value)} autoComplete="off" spellCheck={false}
              className="mt-1 w-full rounded-lg border border-[#d7c9c8] bg-white px-3 py-2 text-sm font-normal text-[#35242c]" />
          </label>
          <button type="button" onClick={() => void linkOwner()} disabled={busy || !enrollmentCode.trim()} className="mt-2 rounded-xl bg-[#c95635] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy ? 'Connecting…' : 'Request owner connection'}
          </button>
          {status?.configured === true && status.enabled !== true && <button type="button" onClick={() => void enableReporting()} disabled={busy} className="mt-2 ml-2 rounded-xl border border-[#d7c9c8] bg-white px-4 py-2.5 text-sm font-bold text-[#5d464e] disabled:opacity-50">Enable reporting after approval</button>}
          {status?.configured === true && status.enabled === true && <button type="button" onClick={() => void sendNow()} disabled={busy} className="mt-2 ml-2 rounded-xl border border-[#d7c9c8] bg-white px-4 py-2.5 text-sm font-bold text-[#5d464e] disabled:opacity-50">Send sales now</button>}
        </div>}
        {canConfigure && stateLabel === 'Active' && <button
          type="button" onClick={() => void sendNow()} disabled={busy}
          className="mt-3 rounded-xl border border-[#d7c9c8] bg-white px-4 py-2.5 text-sm font-bold text-[#5d464e] disabled:opacity-50">
          {busy ? 'Sending…' : 'Send sales now'}
        </button>}
        {!isOwner && <p className="mt-2 text-sm text-[#806d73]">Only the signed-in local Bar owner can change reporting setup.</p>}
        <button type="button" onClick={() => void refresh()} disabled={busy} className="mt-3 ml-2 rounded-lg border border-[#d7c9c8] bg-white px-3 py-1.5 text-xs font-bold text-[#5d464e] disabled:opacity-50">Review status</button>
      </>}

      {error && phase === 'ready' && <p role="alert" className="mt-3 text-sm text-[#8b3027]">{error}</p>}
      {notice && <p role="status" className="mt-3 text-sm text-[#245c35]">{notice}</p>}

      {status && <details className="mt-3">
        <summary className="cursor-pointer text-sm font-bold text-[#5d464e]">Reporting details for support</summary>
        <div className="mt-2 space-y-1 text-sm text-[#5d464e]">
          <p>Transport: {String(status.transport || 'unknown')}</p>
          <p>Signing secret configured: {status.signing_secret_configured === true ? 'yes' : 'no'}</p>
          <p>Receiver configured: {status.configured === true ? 'yes' : 'no'} · Enabled: {status.enabled === true ? 'yes' : 'no'}</p>
          {typeof status.receiver_url === 'string' && status.receiver_url && <p>Receiver: {status.receiver_url}</p>}
          {typeof status.pending_events === 'number' && <p>Pending events: {status.pending_events}</p>}
          {typeof status.failed_batches === 'number' && status.failed_batches > 0 && <p>Failed batches: {status.failed_batches}</p>}
          {typeof status.next_due_at === 'string' && <p>Next scheduled attempt: {localDate(status.next_due_at)}</p>}
          {typeof status.last_error_code === 'string' && status.last_error_code && <p>Last error: {status.last_error_code}{typeof status.last_error_message === 'string' && status.last_error_message ? ` — ${status.last_error_message}` : ''}</p>}
        </div>
      </details>}
    </div>
  )
}
