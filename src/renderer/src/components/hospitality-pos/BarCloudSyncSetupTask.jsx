// @ts-check
import { useEffect, useState } from 'react'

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
  ['installed', 'Installed on this Bar', 'Licence confirmed locally; reporting and encrypted backup stay separate choices.']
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
 *   onOpenAccountSetup?: () => void,
 *   onImportLicence?: () => void,
 *   onContinueOffline?: () => void,
 * }} props
 */
export default function BarCloudSyncSetupTask({
  businessName = '',
  businessId = '',
  networkPolicy,
  onOpenAccountSetup,
  onImportLicence,
  onContinueOffline
}) {
  const key = storageKey(businessId, businessName)
  const [saved, setSaved] = useState(() => readPersisted(key))
  const [policy, setPolicy] = useState(typeof networkPolicy === 'string' ? networkPolicy : '')
  const [notice, setNotice] = useState('')

  useEffect(() => { setSaved(readPersisted(key)) }, [key])
  useEffect(() => {
    if (typeof networkPolicy === 'string' && networkPolicy) { setPolicy(networkPolicy); return undefined }
    let active = true
    Promise.resolve()
      .then(() => window.api?.barLocal?.getNetworkPolicy?.())
      .then((value) => { if (active) setPolicy(typeof value === 'string' && value ? value : 'offline') })
      .catch(() => { if (active) setPolicy('offline') })
    return () => { active = false }
  }, [networkPolicy])

  const stage = typeof saved.stage === 'string' ? saved.stage : 'not_started'
  const deferred = saved.deferredAt != null || stage === 'deferred'
  const currentIndex = Math.max(0, STAGES.findIndex(([id]) => id === stage))
  const fullAllowed = policy === 'full'
  const licenceAllowed = fullAllowed || policy === 'licence_only'
  const shownName = String(businessName || '').trim() || 'this Bar'

  const advance = (nextStage, issueCode) => {
    const next = persist(key, {
      stage: nextStage,
      lastAttemptAt: new Date().toISOString(),
      ...(issueCode ? { issueCode } : {}),
      ...(nextStage !== 'deferred' ? { deferredAt: null } : { deferredAt: new Date().toISOString() })
    })
    setSaved(next)
  }

  const openAccount = () => {
    advance('account')
    if (typeof onOpenAccountSetup === 'function') onOpenAccountSetup()
    else setNotice('Open Manage → System Health → Local Recovery to create your account or sign in.')
  }
  const openImport = () => {
    advance('licence', 'IMPORT_SIGNED_FILE')
    if (typeof onImportLicence === 'function') onImportLicence()
    else setNotice('Import the signed licence file in Settings → Subscription & Access after signing in as the owner.')
  }
  const continueOffline = () => {
    advance('deferred')
    setNotice('You can keep selling offline within your current access. This task stays here for the owner to resume.')
    if (typeof onContinueOffline === 'function') onContinueOffline()
  }
  const resume = () => {
    advance('account')
    setNotice('')
  }

  return <section className="rounded-xl border border-[#ead7c7] bg-[#fffaf5] p-4" aria-labelledby="bar-cloud-sync-task-title">
    <h2 id="bar-cloud-sync-task-title" className="font-bold">Connect Cloud Sync to get your licence and purchased add-ons</h2>
    <p className="mt-1 text-sm leading-6 text-slate-700">
      For <strong>{shownName}</strong>: create an account or sign in, verify your email, confirm this Bar, and
      receive your licence here. You can keep selling offline within your current access — this step never
      blocks trading, clock-in, cash-up or staff switching.
    </p>
    <p className="mt-1 text-sm leading-6 text-slate-700">
      <strong>What is sent:</strong> your verified account identity, the exact business and authority proof for
      this Bar, and product/compatibility data needed to request your licence. <strong>What stays local:</strong>{' '}
      sales, customer lists, stock, accounting ledgers, journals and backup contents. Reporting and encrypted
      cloud backup are separate choices and are not switched on by connecting for your licence.
    </p>

    {!licenceAllowed && policy && <p role="note" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      Account connection is paused by this Bar’s network policy ({policy}). Nothing will be sent.
      You can continue offline, or import a signed licence file after signing in as the owner.
    </p>}
    {policy === 'licence_only' && <p role="note" className="mt-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-950">
      This Bar is set to licence-only connection: account and licence delivery may proceed, but reporting and encrypted cloud backup stay off unless separately enabled.
    </p>}

    {deferred ? <p className="mt-2 text-sm text-slate-700" role="status">
      Cloud Sync setup is deferred{typeof saved.lastAttemptAt === 'string' ? ` (last touched ${new Date(saved.lastAttemptAt).toLocaleString()})` : ''}.
      {' '}Local trading is unaffected.
    </p> : <ol className="mt-3 grid gap-1.5" aria-label="Cloud Sync setup progress">
      {STAGES.map(([id, label, help], index) => {
        const state = stage === 'installed' || index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'pending'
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

    <div className="mt-3 flex flex-wrap gap-2">
      {deferred
        ? <button type="button" onClick={resume} className="rounded-lg bg-[#c95635] px-4 py-2 font-semibold text-white">Resume Cloud Sync setup</button>
        : <>
          <button type="button" onClick={openAccount} disabled={!licenceAllowed} className="rounded-lg bg-[#c95635] px-4 py-2 font-semibold text-white disabled:opacity-50">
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
    <p className="mt-2 text-xs leading-5 text-slate-500">
      Account creation and linking continue in the existing flow at Manage → System Health → Local Recovery;
      signed licence files are imported in Settings → Subscription &amp; Access. Only the owner sees this task.
    </p>
  </section>
}
