import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Database, HardDrive, Loader2 } from 'lucide-react'
import { buildSignedOutDiagnosticSummary, classifySignedOutStatus } from '../../../../shared/systemHealthIssues'
import BarRecoveryHelp from './BarRecoveryHelp'

function formatFreeBytes(value) {
  const bytes = Number(value)
  if (!Number.isFinite(bytes) || bytes < 0) return null
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

const PHASE_COPY = {
  service_down: {
    title: 'Reconnecting to the local server',
    body: 'The local Bar service is not responding right now. We keep retrying automatically — saved sales and records are preserved. If this does not clear within a few minutes, ask the owner or manager for help.',
    progress: 30,
  },
  database_down: {
    title: 'Reconnecting to the local database',
    body: 'The database is not responding right now. We keep retrying automatically — saved sales and records are preserved, and trading resumes as soon as it is back. If this does not clear within a few minutes, ask the owner or manager for help.',
    progress: 50,
  },
  restarting: {
    title: 'Local database is recovering',
    body: 'PostgreSQL is recovering saved data. Please wait — do not turn off this PC.',
    progress: 70,
  },
  database_disabled: {
    title: 'Local database auto-restart is off for this Bar',
    body: 'Ask support to check this Bar’s database setup, then retry.',
    progress: 50,
  },
  unknown: {
    title: 'Could not confirm the local database',
    body: 'Checking again automatically. If this keeps failing, send the support code from System Health → Local Recovery.',
    progress: 50,
  },
  ready: {
    title: 'Local database ready',
    body: 'You can sign in now.',
    progress: 100,
  },
}

/**
 * Sign-in recovery experience: when the local Bar service/database is down,
 * show clear progress while the service watchdog (and, best-effort, this
 * app) restarts it, instead of a raw login error. Also warns before disk
 * space runs out — low disk is what took the database down in the first place.
 */
export default function DatabaseRecoveryPanel() {
  const [status, setStatus] = useState(null)
  const [readySince, setReadySince] = useState(0)
  const [lastReadyAt, setLastReadyAt] = useState(null)
  const [showDiagnostic, setShowDiagnostic] = useState(false)
  const [copyNote, setCopyNote] = useState('')
  const [appVersion, setAppVersion] = useState('unknown')
  const [diskCollapsed, setDiskCollapsed] = useState(() => {
    try { return window.sessionStorage?.getItem('hpos-disk-warning-collapsed') === '1' } catch { return false }
  })
  const setDiskCollapsedPersisted = (collapsed) => {
    setDiskCollapsed(collapsed)
    try {
      if (collapsed) window.sessionStorage?.setItem('hpos-disk-warning-collapsed', '1')
      else window.sessionStorage?.removeItem('hpos-disk-warning-collapsed')
    } catch { /* best-effort */ }
  }

  const probe = useCallback(async () => {
    try {
      const bridge = window.api?.barLocal
      if (typeof bridge?.databaseRecoveryStatus !== 'function') return null
      return await bridge.databaseRecoveryStatus()
    } catch {
      return { phase: 'service_down', service_reachable: false, database: null, disk: null }
    }
  }, [])

  useEffect(() => {
    let active = true
    Promise.resolve(window.api?.updates?.getVersion?.())
      .then((version) => { if (active && typeof version === 'string') setAppVersion(version) })
      .catch(() => {})
    return () => { active = false }
  }, [])

  // Status only: Windows SCM owns service restart. The app never starts
  // services itself, so a maintenance stop or failover fence is respected.
  useEffect(() => {
    let active = true
    let timer = null
    const poll = async () => {
      // No background probing while this view is hidden; the next visible
      // poll resumes the same cadence.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        timer = setTimeout(poll, 5000)
        return
      }
      const next = await probe()
      if (!active) return
      if (next) {
        setStatus(next)
        if (next.phase === 'ready') {
          setReadySince((current) => current || Date.now())
          setLastReadyAt((current) => current || new Date().toISOString())
        } else {
          setReadySince(0)
        }
      }
      const delay = next?.phase === 'ready' ? 30000 : 1000
      timer = setTimeout(poll, delay)
    }
    void poll()
    return () => { active = false; if (timer) clearTimeout(timer) }
  }, [probe])

  useEffect(() => {
    // Clear the collapse choice when the warning clears (next episode
    // starts expanded). Critical always expands regardless of the choice.
    const state = status?.disk?.state
    if (state !== 'warning' && diskCollapsed) {
      setDiskCollapsedPersisted(false)
    }
  }, [status?.disk?.state]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!status) return <BarRecoveryHelp />
  const disk = status.disk && typeof status.disk === 'object' ? status.disk : null
  const diskState = typeof disk?.state === 'string' ? disk.state : null
  const diskFree = formatFreeBytes(disk?.free_bytes)
  const phase = typeof status.phase === 'string' ? status.phase : 'unknown'
  const databaseDown = phase !== 'ready'
  const showReadyFlash = phase === 'ready' && readySince > 0 && Date.now() - readySince < 4000
  const showDiskWarning = diskState === 'warning' || diskState === 'critical'

  if (!databaseDown && !showDiskWarning && !showReadyFlash) return <BarRecoveryHelp />

  const copy = PHASE_COPY[phase] || PHASE_COPY.unknown
  const signedOut = classifySignedOutStatus(status)
  const diagnosticText = buildSignedOutDiagnosticSummary({
    status,
    classification: signedOut,
    checkedAtIso: typeof status.checked_at === 'string' ? status.checked_at : new Date().toISOString(),
    lastReadyAtIso: lastReadyAt || undefined,
    appVersion,
  })
  const copyDiagnostic = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(diagnosticText)
      setCopyNote('Copied. Nothing was sent automatically.')
    } catch {
      setCopyNote('Copy was blocked here — select the summary text above and copy it manually.')
    }
  }

  return (
    <div className="mb-5 space-y-3" aria-live="polite">
      {databaseDown && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          <div className="flex items-start gap-2">
            <Database size={18} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-bold">{copy.title}</p>
              <p className="mt-1">{copy.body}</p>
              <p className="mt-1 font-semibold">Check: {signedOut.label}. {signedOut.nextStep}</p>
              <p className="mt-1">Saved sales, baskets, pairing and journals on this PC are preserved while this check runs — nothing is deleted, moved or reset.</p>
              <div
                className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-amber-200/70"
                role="progressbar"
                aria-label="Database recovery progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={copy.progress}
              >
                <div className="h-full rounded-full bg-[#c95635] transition-all duration-700" style={{ width: `${copy.progress}%` }} />
              </div>
            </div>
            <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin" aria-label="Working" />
          </div>
        </section>
      )}
      {showReadyFlash && (
        <p className="rounded-2xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-semibold text-green-800" role="status">
          Local database ready — you can sign in now.
        </p>
      )}
      {showDiskWarning && diskState === 'warning' && diskCollapsed ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900" role="alert">
          <div className="flex items-center justify-between gap-2">
            <p className="inline-flex items-center gap-1.5 font-bold"><HardDrive size={16} /> Low disk space{diskFree ? ` — ${diskFree} free` : ''}</p>
            <button type="button" onClick={() => setDiskCollapsedPersisted(false)} className="font-bold underline">Show details</button>
          </div>
        </section>
      ) : showDiskWarning && (
        <section
          className={`rounded-2xl border px-4 py-3 text-sm ${diskState === 'critical' ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
          role="alert"
        >
          <div className="flex items-start gap-2">
            <HardDrive size={18} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-bold inline-flex items-center gap-1.5">
                <AlertTriangle size={15} />
                {diskState === 'critical' ? 'Critically low disk space' : 'Low disk space'}
                {diskFree ? ` — ${diskFree} free on this PC` : ''}
              </p>
              <p className="mt-1">
                {diskState === 'critical'
                  ? 'Trading is paused to protect saved data until space is freed. Copy backups to another drive or free space on this PC, then sign in again.'
                  : 'Free space on this PC soon, or copy recovery backups to another drive (System Health → Local Recovery), so the database cannot run out of space.'}
              </p>
              {diskState === 'warning' && (
                <button type="button" onClick={() => setDiskCollapsedPersisted(true)} className="mt-2 font-bold underline">Hide details</button>
              )}
            </div>
          </div>
        </section>
      )}
      {(databaseDown || showDiskWarning) && (
        <section className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700" aria-label="Safe summary for support">
          <p className="font-bold">Share a safe summary with support</p>
          <p className="mt-1">This preview is built only from the sign-in check above — no business, device, path or account details. Nothing is sent automatically; copy it only to support you contacted.</p>
          {showDiagnostic ? (
            <>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-lg bg-white p-2 text-xs">{diagnosticText}</pre>
              <div className="mt-2 flex gap-4">
                <button type="button" onClick={() => void copyDiagnostic()} className="font-bold underline">Copy summary</button>
                <button type="button" onClick={() => { setShowDiagnostic(false); setCopyNote('') }} className="font-bold underline">Hide summary</button>
              </div>
              {copyNote && <p className="mt-1 font-semibold" role="status">{copyNote}</p>}
            </>
          ) : (
            <button type="button" onClick={() => setShowDiagnostic(true)} className="mt-1 font-bold underline">Show safe summary preview</button>
          )}
        </section>
      )}
      <BarRecoveryHelp />
    </div>
  )
}
