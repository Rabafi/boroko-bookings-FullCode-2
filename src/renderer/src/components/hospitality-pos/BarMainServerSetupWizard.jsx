// @ts-check
import { useCallback, useEffect, useMemo, useState } from 'react'
import BarCloudSyncSetupTask from './BarCloudSyncSetupTask.jsx'
import { SUPPORTED_MARKET_CURRENCIES, assertSupportedMarketCurrency } from '../../../../shared/marketProfiles.js'
import { recordCloudSyncIntent } from '../../../../shared/cloudSyncIntent.js'

const api = () => window.api?.barLocal
const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
const record = (value) => isRecord(value) ? value : {}
const messageOf = (error) => error instanceof Error ? error.message : 'The saved Bar setup could not be confirmed. Refresh before retrying.'

// Discover the operator's time zone from the OS instead of hardcoding one.
// The value is only a default; the operator can still correct it before saving.
function detectedTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof zone === 'string' && zone.trim() ? zone.trim().slice(0, 80) : 'Africa/Gaborone'
  } catch {
    return 'Africa/Gaborone'
  }
}

/**
 * Original local Bar main-server commissioning path. The service owns the
 * preflight, protected setup record, installer state and owner creation; this
 * component only collects the operator's inputs and shows that authoritative
 * state. Password and PIN inputs are never persisted by the renderer.
 * @param {{status: Record<string, unknown>, onBack: () => void}} props
 */
export default function BarMainServerSetupWizard({ status, onBack }) {
  const prefill = record(status.setup_prefill)
  const profile = record(prefill.business_profile)
  const [setup, setSetup] = useState(null)
  const [preflight, setPreflight] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [backBusy, setBackBusy] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({
    business_name: String(prefill.business_name || profile.company_name || ''),
    outlet_name: String(profile.outlet_name || 'Main Bar'),
    owner_name: '',
    owner_email: String(profile.email || ''),
    currency: String(prefill.currency || 'BWP'),
    timezone: detectedTimeZone(),
    device_name: 'Main Bar computer',
    pin: '',
    owner_password: '',
    owner_password_confirm: ''
  })

  const refresh = useCallback(async () => {
    setError('')
    const [nextSetup, nextPreflight] = await Promise.all([
      api()?.serverSetupStatus?.(),
      api()?.serverSetupPreflight?.()
    ])
    if (!isRecord(nextSetup) || !isRecord(nextPreflight)) throw new Error('This app build could not verify the local installer and computer preflight.')
    setSetup(nextSetup)
    setPreflight(nextPreflight)
    return nextSetup
  }, [])

  useEffect(() => {
    let active = true
    // A missing or stopped local service must not spin forever.
    const timer = window.setTimeout(() => {
      if (!active) return
      setError('The local Bar service did not answer. Check that the Bar service is running, then try again.')
      setLoading(false)
    }, 20000)
    Promise.resolve().then(refresh)
      .catch((cause) => { if (active) setError(messageOf(cause)) })
      .finally(() => { window.clearTimeout(timer); if (active) setLoading(false) })
    return () => { active = false; window.clearTimeout(timer) }
  }, [refresh])
  const goBack = async () => {
    if (backBusy) return
    setBackBusy(true)
    setError('')
    try {
      const result = await window.api?.barLocal?.showWorkspaceChooser?.()
      if (result?.workspace !== 'chooser' || (result?.switched !== true && result?.restart_required !== true)) {
        throw new Error('The Bar setup chooser did not confirm this change. Existing records are preserved.')
      }
    } catch (cause) {
      setError(messageOf(cause) || 'Could not open Bar setup choices.')
    } finally { setBackBusy(false) }
  }

  const phase = String(setup?.phase || '')
  const isInstalling = phase === 'installing'
  useEffect(() => {
    if (!isInstalling) return undefined
    let active = true
    const timer = window.setInterval(() => {
      api()?.serverSetupStatus?.().then((result) => {
        if (active && isRecord(result)) setSetup(result)
      }).catch(() => {
        // Keep the last verified progress on screen. The explicit Refresh
        // action surfaces the next service error without inventing a phase.
      })
    }, 4000)
    return () => { active = false; window.clearInterval(timer) }
  }, [isInstalling])

  const blockers = useMemo(() => Array.isArray(preflight?.blockers) ? preflight.blockers.filter(isRecord) : [], [preflight])
  const warnings = useMemo(() => Array.isArray(preflight?.warnings) ? preflight.warnings.filter((item) => typeof item === 'string') : [], [preflight])
  const savedError = record(setup?.last_error)
  const progress = record(setup?.progress)
  const needsOwnerFinish = setup?.available === true && setup?.workflow !== 'replacement_restore'
    && ['installed', 'owner_pending'].includes(phase)
  const mayStart = setup?.available !== true && preflight?.ready === true
  const busyInstall = busy || isInstalling

  const update = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }))
  const begin = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    try {
      if (form.pin.length < 4 || form.pin.length > 12 || !/^\d+$/.test(form.pin)) throw new Error('Choose a 4–12 digit owner PIN. You will enter it again after installation; it is not saved in the setup record.')
      assertSupportedMarketCurrency(form.currency)
      const currentPreflight = await api()?.serverSetupPreflight?.()
      if (!isRecord(currentPreflight) || currentPreflight.ready !== true) {
        setPreflight(isRecord(currentPreflight) ? currentPreflight : null)
        throw new Error('This computer is not ready to install the Bar server. Review the preflight items below, then check again.')
      }
      setPreflight(currentPreflight)
      const result = await api()?.serverSetupBegin?.({
        business_name: form.business_name,
        outlet_name: form.outlet_name,
        owner_name: form.owner_name,
        owner_email: form.owner_email,
        currency: form.currency,
        timezone: form.timezone,
        device_name: form.device_name,
        business_profile: profile,
        pin: form.pin
      })
      if (!isRecord(result) || result.available !== true || !result.phase) throw new Error('The local service did not confirm the protected setup record. Refresh its status before trying again.')
      setSetup(result)
      setForm((previous) => ({ ...previous, pin: '' }))
    } catch (cause) { setError(messageOf(cause)) }
    finally { setBusy(false) }
  }

  const resume = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    try {
      if (form.owner_password.length < 12 || form.owner_password.length > 128 || form.owner_password !== form.owner_password_confirm) {
        throw new Error('Enter the same owner password twice. It must be 12–128 characters. The password is not retained while setup is unfinished.')
      }
      if (!/^\d{4,12}$/.test(form.pin)) throw new Error('Enter the 4–12 digit owner PIN you chose for this setup.')
      const result = await api()?.serverSetupResume?.({ pin: form.pin, owner_password: form.owner_password })
      if (!isRecord(result) || result.available !== true || result.phase !== 'complete') {
        setSetup(isRecord(result) ? result : await api()?.serverSetupStatus?.())
        throw new Error('The owner setup is not yet confirmed complete. Refresh the saved setup status before retrying.')
      }
      setSetup(result)
      setForm((previous) => ({ ...previous, pin: '', owner_password: '', owner_password_confirm: '' }))
      // The owner account now exists: continue directly to Bar sign-in instead
      // of leaving the operator on an unexplained workspace screen.
      try {
        const chosen = await window.api?.barLocal?.selectLocalBarWorkspace?.()
        if (!chosen || chosen.workspace === 'local_bar' || chosen.restart_required) window.location.hash = '#/hpos/pos'
      } catch { /* The completion screen still offers an explicit sign-in action. */ }
    } catch (cause) { setError(messageOf(cause)) }
    finally { setBusy(false) }
  }

  const refreshState = async () => {
    if (busy) return
    setBusy(true)
    try { await refresh() }
    catch (cause) { setError(messageOf(cause)) }
    finally { setBusy(false); setLoading(false) }
  }

  // Setup ends where the operator needs to act next: the local Bar sign-in.
  // Commit the local workspace first; the Bar shell then redirects to the Till
  // route, which shows Login while there is no session.
  // V04: the owner's Cloud Sync choice must survive the sign-in navigation
  // and be consumed once after correct local owner login (readiness).
  const openBarSignIn = async (kind = '') => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.api?.barLocal?.selectLocalBarWorkspace?.()
      if (result && result.workspace && result.workspace !== 'local_bar') {
        throw new Error('The Bar workspace did not confirm the change. Use Bar choices to open your Bar.')
      }
      if (kind) {
        const local = /** @type {{adapter?:{authority?:{business_id?:string,authority_id?:string,authority_epoch?:number}}}|null} */ (await window.api.barLocal.getStatus().catch(() => null))
        const authority = local?.adapter?.authority
        if (authority?.business_id && authority.authority_id && Number.isSafeInteger(authority.authority_epoch)) {
          if (kind === 'defer') {
              try {
                const at = new Date().toISOString()
                window.localStorage.setItem(`bar-cloud-sync-setup:${authority.business_id}:${authority.authority_id}:${authority.authority_epoch}`,
                  JSON.stringify({ stage: 'deferred', deferredAt: at, lastAttemptAt: at, issueCode: null }))
              } catch { /* Offline trading remains available if local storage is unavailable. */ }
            }
            recordCloudSyncIntent(window.localStorage, { kind, businessId: authority.business_id,
            authorityId: authority.authority_id, authorityEpoch: authority.authority_epoch })
        } else if (kind === 'account') {
          throw new Error('The commissioned Bar identity could not be verified. Sign in to the Bar and open Setup Readiness to connect your licence.')
        }
      }
      window.location.hash = '#/hpos/pos'
      // The shell chooses wizard vs sign-in from a startup snapshot. Reload so a
      // committed setup is re-read; an uncommitted one simply returns here.
      window.location.reload()
    } catch (cause) { setError(messageOf(cause)) }
    finally { setBusy(false) }
  }

  const field = (key, label, type = 'text', extra = {}) => <label className="grid gap-1.5 text-sm font-semibold text-slate-800" key={key}>
    <span>{label}</span>
    <input {...extra} type={type} value={form[key]} onChange={update(key)} autoComplete={type === 'password' ? 'new-password' : 'off'} className="min-h-11 rounded-lg border border-[#d7c4b4] bg-white px-3 py-2 font-normal text-slate-900 outline-none focus:border-[#c95635] focus:ring-2 focus:ring-orange-100 disabled:bg-slate-100" disabled={busyInstall || busy} />
  </label>

  return <main className="min-h-screen bg-[linear-gradient(135deg,#f6efe7,#fffaf4)] px-4 py-6 text-slate-900 sm:px-6">
    <section className="mx-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-[#e4d3c5] bg-white shadow-xl" aria-labelledby="bar-main-server-title">
      <header className="bg-[linear-gradient(120deg,#6f8061,#c95635,#a83c26)] px-5 py-5 text-white sm:px-7">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-orange-50">Restaurant &amp; Bar POS · Local setup</p>
        <h1 id="bar-main-server-title" className="mt-2 text-2xl font-bold">Set up this computer as your Bar server</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-orange-50">This creates a new local Bar database on this computer. It works without internet. Use “Connect a till” to join an existing server and “Restore an existing Bar” for a replacement computer.</p>
      </header>
      <div className="grid gap-5 p-5 sm:p-7">
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {loading ? <p role="status" className="text-sm text-slate-600">Checking this computer and saved setup…</p> : <>
          <section className="rounded-xl border border-[#e7d7ca] bg-[#fffaf5] p-4" aria-labelledby="bar-preflight-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 id="bar-preflight-title" className="font-bold">Computer check</h2><p className="mt-1 text-sm text-slate-600">The local service verifies storage, ports, Windows, and the signed server files before installing.</p></div>
              <button type="button" onClick={() => void refreshState()} disabled={busy} className="rounded-lg border border-[#c95635]/50 bg-white px-3 py-2 text-sm font-semibold text-[#8c3827] disabled:opacity-60">{busy ? 'Checking…' : 'Check again'}</button>
            </div>
            {blockers.length > 0 ? <ul className="mt-3 grid gap-2" role="list">{blockers.map((item, index) => <li key={`${String(item.code)}-${index}`} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"><strong>{String(item.code || 'Needs attention').replaceAll('_', ' ')}</strong><span className="ml-2">{String(item.message || 'This computer needs attention before setup.')}</span></li>)}</ul>
              : preflight?.ready === true ? <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">This computer passed the available local setup checks.</p>
              : <p className="mt-3 text-sm text-amber-900">Computer readiness is not confirmed. Refresh the check before continuing.</p>}
            {warnings.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900">{warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul>}
          </section>

          {setup?.available === true && !needsOwnerFinish ? <section className="rounded-xl border border-[#ead7c7] bg-white p-4" aria-live="polite">
            <h2 className="font-bold">Saved setup · {String(phase || 'status unknown').replaceAll('_', ' ')}</h2>
            <p className="mt-1 text-sm text-slate-700">{String(progress.task || 'Setup progress is being checked.')}</p>
            {Number.isSafeInteger(progress.completed) && Number.isSafeInteger(progress.total) && <p className="mt-1 text-xs text-slate-600">Step {progress.completed} of {progress.total}</p>}
            {savedError.message && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{String(savedError.message)}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void refreshState()} disabled={busy || busyInstall} className="rounded-lg bg-[#c95635] px-4 py-2 font-semibold text-white disabled:opacity-60">{busyInstall ? 'Installation in progress…' : 'Refresh saved setup'}</button>
              {setup.can_resume === true && !isInstalling && <button type="button" onClick={async () => { setBusy(true); setError(''); try { const result = await api()?.serverSetupResume?.({}); setSetup(isRecord(result) ? result : await api()?.serverSetupStatus?.()) } catch (cause) { setError(messageOf(cause)) } finally { setBusy(false) } }} disabled={busy} className="rounded-lg border border-[#c95635]/50 px-4 py-2 font-semibold text-[#8c3827] disabled:opacity-60">Continue saved installation</button>}
            </div>
          </section> : null}

          {!setup?.available && <form onSubmit={begin} className="grid gap-4" aria-label="New local Bar owner setup">
            <div><h2 className="font-bold">Business and owner</h2><p className="mt-1 text-sm text-slate-600">Only these details are saved before installation. Choose the owner password after the local service is ready.</p></div>
            <div className="grid gap-3 sm:grid-cols-2">
              {field('business_name', 'Business name', 'text', { required: true, maxLength: 200 })}
              {field('outlet_name', 'Main outlet name', 'text', { required: true, maxLength: 120 })}
              {field('owner_name', 'Owner name', 'text', { required: true, maxLength: 120 })}
              {field('owner_email', 'Owner email', 'email', { required: true, maxLength: 254 })}
              {field('currency', `Currency (${SUPPORTED_MARKET_CURRENCIES.join(', ')})`, 'text', { required: true, minLength: 3, maxLength: 3, pattern: '[A-Za-z]{3}' })}
              {field('timezone', 'Time zone', 'text', { required: true, maxLength: 80 })}
              {field('device_name', 'Main computer name', 'text', { required: true, maxLength: 120 })}
              {field('pin', 'Owner PIN (4–12 digits)', 'password', { required: true, inputMode: 'numeric', minLength: 4, maxLength: 12, pattern: '[0-9]{4,12}' })}
            </div>
            <p className="text-xs leading-5 text-slate-600">The PIN is requested again when the owner account is created and is not kept in the setup record. This computer must have stable power and should remain available while Windows installs the local database and service.</p>
            <button type="submit" disabled={!mayStart || busy} className="min-h-11 rounded-lg bg-[linear-gradient(120deg,#c95635,#a83c26)] px-4 py-2.5 font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? 'Saving protected setup…' : 'Save setup and install Bar server'}</button>
          </form>}

          {needsOwnerFinish && <form onSubmit={resume} className="grid gap-4" aria-label="Finish creating the local Bar owner">
            <div><h2 className="font-bold">{setup?.owner_setup_stage === 'resume' ? 'Resume the owner sign-in setup' : 'Create the offline owner sign-in'}</h2><p className="mt-1 text-sm text-slate-600">{setup?.owner_setup_stage === 'resume' ? 'Enter the same PIN and password used for this saved attempt. If they are unavailable, preserve the setup and contact authorized support.' : 'The verified server is installed. Finish creating the owner account. These credentials stay in this local Bar.'}</p></div>
            <div className="grid gap-3 sm:grid-cols-2">{field('pin', 'Owner PIN (4–12 digits)', 'password', { required: true, inputMode: 'numeric', minLength: 4, maxLength: 12, pattern: '[0-9]{4,12}' })}{field('owner_password', 'Owner password (12–128 characters)', 'password', { required: true, minLength: 12, maxLength: 128 })}{field('owner_password_confirm', 'Confirm owner password', 'password', { required: true, minLength: 12, maxLength: 128 })}</div>
            <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-[linear-gradient(120deg,#c95635,#a83c26)] px-4 py-2.5 font-bold text-white disabled:opacity-60">{busy ? 'Creating the local owner…' : setup?.owner_setup_stage === 'resume' ? 'Resume saved owner setup' : 'Create owner sign-in'}</button>
          </form>}
          {setup?.available === true && phase === 'complete' && <BarCloudSyncSetupTask
            businessName={form.business_name || prefill.business_name || profile.company_name || ''}
            onOpenAccountSetup={() => void openBarSignIn('account')}
            onImportLicence={() => void openBarSignIn('import')}
            onContinueOffline={() => void openBarSignIn('defer')}
          />}
        </>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <p className="text-xs text-slate-500">Restaurant and Lodge records stay in their existing workspace. Bar setup does not use cloud trading.</p>
          <div className="flex flex-wrap items-center gap-2">
            {phase === 'complete' && <button type="button" onClick={() => void openBarSignIn()} disabled={busyInstall || busy} className="min-h-11 rounded-lg bg-[linear-gradient(120deg,#c95635,#a83c26)] px-4 py-2 font-bold text-white disabled:opacity-60">{busy ? 'Opening Bar sign-in…' : 'Sign in to your Bar'}</button>}
            <button type="button" onClick={() => void goBack()} disabled={busyInstall || busy || backBusy} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 underline disabled:opacity-50">{backBusy ? 'Opening Bar choices…' : phase === 'complete' ? 'Bar choices' : 'Back to Bar choices'}</button>
          </div>
        </div>
      </div>
    </section>
  </main>
}
