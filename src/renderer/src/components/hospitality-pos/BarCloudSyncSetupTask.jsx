// @ts-check
import { useEffect, useRef, useState } from 'react'
import { licenceViewIdentity, licenceViewScope, hasRecordedSignedLicence } from '../../../../shared/cloudSyncIntent.js'

/**
 * RS13 owner setup task: "Connect Cloud Sync to get your licence and
 * purchased add-ons". One shared task used by the first-run setup wizard
 * and the setup-readiness surface; it is NOT a second account wizard.
 * Create account / Sign in delegate to the existing verified account flow
 * in BarRecoveryPanel (Manage → System Health → Local Recovery), and the
 * signed licence file import delegates to Settings → Subscription & Access.
 *
 * Stage persistence is local, per business, and nonsecret only:
 * { stage, lastAttemptAt, issueCode, deferredAt }. No credentials, tokens
 * or one-time codes are ever stored here. A deferral is resumable and is
 * never an internet permission; account actions stay behind the RS12
 * network-policy full gate (BarRecoveryPanel direct-auth gate + service).
 */

const STAGES = [
  ['account', 'Create account or sign in', 'Verify your email with the recovery account service.'],
  ['link', 'Confirm this Bar', 'Link the exact business and this computer’s authority.'],
  ['licence', 'Check your licence', 'Receive the signed licence for this Bar.'],
  ['installed', 'Signed licence recorded', 'Local signed grant recorded; reporting and encrypted backup stay separate choices.']
]

function storageKey(businessId, businessName) {
  const identity = String(businessId || '').trim()
    || String(businessName || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    || 'this-bar'
  return `bar-cloud-sync-setup:${identity}`
}

function readPersisted(key) {
  try {
    const raw = window.localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}

function persist(key, patch) {
  try {
    const next = { ...readPersisted(key), ...patch }
    window.localStorage.setItem(key, JSON.stringify(next))
    return next
  } catch { return patch }
}

/**
 * @param {{
 *   businessName?: string,
 *   businessId?: string,
 *   networkPolicy?: string,
 *   ownerAuthorized?: boolean,
 *   ownerId?: string,
 *   onOpenAccountSetup?: () => void,
 *   onImportLicence?: () => void,
 *   onContinueOffline?: () => void,
 * }} props
 */
export default function BarCloudSyncSetupTask({
  businessName = '',
  businessId = '',
  networkPolicy,
  ownerAuthorized = false,
  ownerId = '',
  onOpenAccountSetup,
  onImportLicence,
  onContinueOffline
}) {
  const [identity, setIdentity] = useState(null)
  const [recorded, setRecorded] = useState(false)
  const [delivery, setDelivery] = useState(null)
  const generation = useRef(0)
  const externalScope = JSON.stringify([businessId, ownerAuthorized, ownerId])
  const externalScopeRef = useRef(externalScope)
  if (externalScopeRef.current !== externalScope) {
    externalScopeRef.current = externalScope
    generation.current += 1
  }
  const key = identity ? `bar-cloud-sync-setup:${identity.businessId}:${identity.authorityId}:${identity.authorityEpoch}` : 'bar-cloud-sync-setup:unverified'
  const [saved, setSaved] = useState(() => readPersisted(key))
  const [policy, setPolicy] = useState(typeof networkPolicy === 'string' ? networkPolicy : '')
  const [notice, setNotice] = useState('')
  const [available, setAvailable] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [action, setAction] = useState('sign_in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [linked, setLinked] = useState(false)

  useEffect(() => { setSaved(readPersisted(key)) }, [key])
  useEffect(() => {
    let active = true
    const request = ++generation.current
    setIdentity(null); setRecorded(false); setDelivery(null); setAvailable(false); setFormOpen(false)
    setEmail(''); setPassword(''); setToken(''); setConsent(false); setLinked(false)
    setBusy(false); setNotice(''); setAction('sign_in')
    const current = () => active && request === generation.current
    void (async () => {
      try {
        const status = await window.api?.barLocal?.getStatus?.()
        const next = licenceViewIdentity(status, ownerAuthorized)
        if (!current() || !next || (businessId && businessId !== next.businessId)
          || (ownerAuthorized && ownerId && ownerId !== next.ownerId)) return
        setIdentity(next)
        if (!ownerAuthorized) return
        const [availability, entitlement, deliveryStatus] = await Promise.allSettled([
          window.api.barLocal.licenceEnrollmentStatus(), window.api.barLocal.adminEntitlement(),
          window.api.barLocal.getEntitlementDeliveryStatus()
        ])
        if (!current()) return
        setAvailable(availability.status === 'fulfilled' && availability.value?.available === true)
        setRecorded(entitlement.status === 'fulfilled' && hasRecordedSignedLicence(entitlement.value, next))
        setDelivery(deliveryStatus.status === 'fulfilled' ? deliveryStatus.value : null)
      } catch { /* Unverified identity and licence remain unavailable. */ }
    })()
    return () => { active = false; generation.current += 1 }
  }, [businessId, ownerAuthorized, ownerId])
  useEffect(() => {
    if (typeof networkPolicy === 'string' && networkPolicy) { setPolicy(networkPolicy); return undefined }
    let active = true
    Promise.resolve()
      .then(() => window.api?.barLocal?.getNetworkPolicy?.())
      .then((value) => { if (active) setPolicy(typeof value === 'string' && value ? value : 'offline') })
      .catch(() => { if (active) setPolicy('offline') })
    return () => { active = false }
  }, [networkPolicy])

  // A persisted success is only a hint. The signed local projection is the
  // source of truth for a recorded licence, and does not prove account linking.
  const savedStage = typeof saved.stage === 'string' ? saved.stage : 'not_started'
  const stage = savedStage === 'installed' ? 'licence' : savedStage
  const deferred = saved.deferredAt != null || stage === 'deferred'
  const currentIndex = Math.max(0, STAGES.findIndex(([id]) => id === stage))
  const shownName = String(businessName || '').trim() || 'this Bar'

  const advance = (nextStage, issueCode) => {
    const next = persist(key, {
      stage: nextStage,
      lastAttemptAt: new Date().toISOString(),
      issueCode: issueCode || null,
      ...(nextStage !== 'deferred' ? { deferredAt: null } : { deferredAt: new Date().toISOString() })
    })
    setSaved(next)
  }

  const openAccount = () => {
    if (!identity && !onOpenAccountSetup) { setNotice('The Bar identity could not be verified. Sign in locally as the owner and retry.'); return }
    if (identity) advance('account')
    setNotice('')
    if (ownerAuthorized) setFormOpen(true)
    else if (typeof onOpenAccountSetup === 'function') onOpenAccountSetup()
    else setNotice('Sign in locally as the owner to connect your licence account.')
  }
  const openImport = () => {
    if (identity) advance('licence', 'IMPORT_SIGNED_FILE')
    if (typeof onImportLicence === 'function') onImportLicence()
    else setNotice('Import the signed licence file in Settings → Subscription & Access after signing in as the owner.')
  }
  const continueOffline = () => {
    if (identity) advance('deferred')
    setNotice('You can keep selling offline within your current access. This task stays here for the owner to resume.')
    if (typeof onContinueOffline === 'function') onContinueOffline()
  }
  const resume = () => {
    if (identity) advance('account')
    setNotice('')
  }

  // Recheck the runtime owner and authority after every awaited operation.
  const stillCurrent = async (request, expected) => {
    try {
      const status = await window.api.barLocal.getStatus()
      if (request !== generation.current) return false
      if (licenceViewScope(licenceViewIdentity(status, true)) === expected) return true
    } catch { /* A failed identity read cannot authorize a result. */ }
    if (request === generation.current) {
      setIdentity(null); setRecorded(false); setAvailable(false); setFormOpen(false); setLinked(false)
      setEmail(''); setPassword(''); setToken(''); setConsent(false); setBusy(false)
      setNotice('The local owner or Bar could not be confirmed. Reopen Setup Readiness before trying again.')
    }
    return false
  }
  const submitAccount = async (event) => {
    event.preventDefault()
    if (!ownerAuthorized || !identity || !available || !consent || busy) return
    const request = generation.current, expected = licenceViewScope(identity)
    setBusy(true); setNotice('')
    const account = /** @type {Parameters<typeof window.api.barLocal.enrollLicence>[0]['account']} */ (
      action === 'verify' ? { action, email, token } : action === 'resend' ? { action, email } : { action, email, password })
    try {
      const response = await window.api.barLocal.enrollLicence({ consent: true, account })
      if (!(await stillCurrent(request, expected))) return
      const result = response?.licence_enrollment
      if (response?.ok !== true || !['verified', 'verification_pending', 'verification_sent'].includes(result?.status)) throw new Error('Licence connection could not be verified.')
      if (result.status === 'verified') {
        setLinked(true); setFormOpen(false)
        if (response.refresh?.status === 'installed') {
          const entitlement = await window.api.barLocal.adminEntitlement().catch(() => null)
          if (!(await stillCurrent(request, expected))) return
          const confirmed = hasRecordedSignedLicence(entitlement, identity)
          setRecorded(confirmed); advance('licence')
          setNotice(confirmed ? 'Signed licence recorded on this Bar. Reporting and backup remain separate choices.' : 'Delivery completed. The local signed grant could not be confirmed.')
        }
        else { advance('licence', 'LINK_VERIFIED'); setNotice('Account linked. Licence refresh is pending. You can retry without linking again.') }
      } else {
        setAction('verify'); setNotice('Check your account email for the verification code, then enter it here.')
      }
    } catch (error) { if (request === generation.current) setNotice(error?.message || 'Licence connection could not be completed. You can retry safely.') }
    finally { if (request === generation.current) { setPassword(''); setToken(''); setConsent(false); setBusy(false) } }
  }

  const retryLicence = async () => {
    if (busy || !ownerAuthorized || !identity) return
    const request = generation.current, expected = licenceViewScope(identity)
    setBusy(true); setNotice('')
    try {
      const result = /** @type {{delivery_status?:string}} */ (await window.api.barLocal.refreshEntitlement())
      if (!(await stillCurrent(request, expected))) return
      if (result?.delivery_status !== 'installed') throw new Error('Licence installation is still pending.')
      const entitlement = await window.api.barLocal.adminEntitlement()
      if (!(await stillCurrent(request, expected))) return
      const confirmed = hasRecordedSignedLicence(entitlement, identity)
      setRecorded(confirmed); advance('licence'); setNotice(confirmed ? 'Signed licence recorded on this Bar.' : 'Delivery completed. The local signed grant could not be confirmed.')
    } catch (error) { if (request === generation.current) setNotice(error?.message || 'Licence refresh failed. The verified account link remains saved.') }
    finally {
      if (request === generation.current) {
        const status = await window.api.barLocal.getEntitlementDeliveryStatus().catch(() => null)
        if (request === generation.current) { setDelivery(status); setBusy(false) }
      }
    }
  }

  const deliveryInfo = delivery && typeof delivery === 'object' ? /** @type {Record<string, unknown>} */ (delivery) : null
  const displayTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : null

  return <section className="rounded-xl border border-[#ead7c7] bg-[#fffaf5] p-4" aria-labelledby="bar-cloud-sync-task-title">
    <h2 id="bar-cloud-sync-task-title" className="font-bold">Set up your licence and purchased add-ons</h2>
    <p className="mt-1 text-sm leading-6 text-slate-700">
      For <strong>{shownName}</strong>, connect your licence account or import a signed licence file.
      You can keep selling offline within your current access.
    </p>
    <p className="mt-1 text-sm leading-6 text-slate-700">
      <strong>What is sent:</strong> your verified account identity, the exact business and authority proof for
      this Bar, and product/compatibility data needed to request your licence. <strong>What stays local:</strong>{' '}
      sales, customer lists, stock, accounting ledgers, journals and backup contents. Reporting and encrypted
      cloud backup are separate choices and are not switched on by connecting for your licence.
    </p>

    {ownerAuthorized && !available && <p role="note" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      Licence connection is unavailable. Check the licence-only Cloud Sync policy and service configuration in System Health,
      or continue offline and import a signed licence file. No new details are sent until you confirm.
      {policy ? ` Current policy: ${policy}.` : ''}
    </p>}

    {deferred ? <p className="mt-2 text-sm text-slate-700" role="status">
      Cloud Sync setup is deferred{typeof saved.lastAttemptAt === 'string' ? ` (last touched ${new Date(saved.lastAttemptAt).toLocaleString()})` : ''}.
      {' '}Local trading is unaffected.
    </p> : <ol className="mt-3 grid gap-1.5" aria-label="Cloud Sync setup progress">
      {STAGES.map(([id, label, help], index) => {
        const state = id === 'installed' && recorded ? 'done' : index === currentIndex && !recorded ? 'current' : 'pending'
        return <li key={id} className="flex items-baseline gap-2 text-sm" aria-current={state === 'current' ? 'step' : undefined}>
          <span aria-hidden="true">{state === 'done' ? '✓' : state === 'current' ? '●' : '○'}</span>
          <span><strong>{label}</strong><span className="text-slate-600"> — {help}</span></span>
          <span className="text-xs text-slate-500">{state === 'done' ? 'Done' : state === 'current' ? 'Next' : 'To do'}</span>
        </li>
      })}
    </ol>}

    {typeof saved.issueCode === 'string' && saved.issueCode && <p className="mt-2 text-xs text-slate-600">
      Last step recorded: {String(saved.issueCode).replaceAll('_', ' ').toLowerCase()}
      {typeof saved.lastAttemptAt === 'string' ? ` · ${new Date(saved.lastAttemptAt).toLocaleString()}` : ''}
    </p>}
    {notice && <p role="status" className="mt-2 text-sm text-slate-700">{notice}</p>}
    {ownerAuthorized && identity && deliveryInfo && <div className="mt-2 text-sm text-slate-700" aria-label="Licence delivery status">
      <p>Last verified installation · {displayTime(deliveryInfo.last_verified_success_at) || 'None recorded'}</p>
      <p>Last attempt · {displayTime(deliveryInfo.last_attempt_at) || 'Unknown'} · {typeof deliveryInfo.last_outcome === 'string' ? deliveryInfo.last_outcome : 'Unknown'}</p>
      {displayTime(deliveryInfo.next_eligible_attempt_at) && <p>Next scheduled check eligible after · {displayTime(deliveryInfo.next_eligible_attempt_at)}</p>}
      {deliveryInfo.last_outcome === 'failed' && <p>Review the licence connection and retry when online. Your existing local access remains subject to its validity.</p>}
    </div>}

    <div className="mt-3 flex flex-wrap gap-2">
      {deferred
        ? <button type="button" onClick={resume} className="rounded-lg bg-[#c95635] px-4 py-2 font-semibold text-white">Resume Cloud Sync setup</button>
        : <>
          <button type="button" onClick={openAccount} disabled={ownerAuthorized ? (!identity || !available) : false} className="rounded-lg bg-[#c95635] px-4 py-2 font-semibold text-white disabled:opacity-50">
            Create account / Sign in
          </button>
          <button type="button" onClick={openImport} className="rounded-lg border border-[#c95635]/50 px-4 py-2 font-semibold text-[#8c3827]">
            Import signed licence file
          </button>
          <button type="button" onClick={continueOffline} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 underline">
            Continue offline
          </button>
        </>}
    </div>
    {ownerAuthorized && formOpen && <form onSubmit={submitAccount} className="mt-3 grid gap-2 rounded-lg border border-[#ead7c7] p-3">
      <label>Account action <select value={action} onChange={event => { setAction(event.target.value); setConsent(false); setPassword(''); setToken('') }}>
        <option value="sign_in">Sign in</option><option value="sign_up">Create account</option>
        <option value="verify">Verify email</option><option value="resend">Resend verification code</option>
      </select></label>
      <label>Email <input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} /></label>
      {['sign_in', 'sign_up'].includes(action) && <label>Password <input type="password" autoComplete={action === 'sign_up' ? 'new-password' : 'current-password'} required minLength={action === 'sign_up' ? 12 : undefined} maxLength={256} value={password} onChange={event => setPassword(event.target.value)} /></label>}
      {action === 'sign_up' && <small>Use at least 12 characters for the account password.</small>}
      {action === 'verify' && <label>Verification code <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" required value={token} onChange={event => setToken(event.target.value)} /></label>}
      <label><input type="checkbox" required checked={consent} onChange={event => setConsent(event.target.checked)} /> I consent to send these account details and this Bar’s identity for licence linking only.</label>
      <div className="flex gap-3"><button type="submit" disabled={!consent || busy || !available}>{busy ? 'Connecting…' : 'Confirm licence connection'}</button>
        <button type="button" disabled={busy} onClick={() => { setFormOpen(false); setPassword(''); setToken(''); setConsent(false) }}>Cancel</button></div>
    </form>}
    {ownerAuthorized && identity && available && <button type="button" disabled={busy} onClick={() => void retryLicence()} className="mt-2 underline">{linked ? 'Retry licence refresh' : 'Refresh an existing licence link'}</button>}
    <p className="mt-2 text-xs leading-5 text-slate-500">
      Connect after signing in locally as the owner. Signed licence files are imported in Settings → Subscription &amp; Access.
    </p>
  </section>
}
