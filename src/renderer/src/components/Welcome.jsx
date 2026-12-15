import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { Loader2 } from 'lucide-react'
import { useProfiles } from '../app-context'
import { productLogoColor } from '../assets/productLogos'
import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'
import { HOTEL_CHROME } from './hotel/hotelChrome'
import { ErrorNotice } from './shared/ErrorNotice'

const BUILD_PRODUCT = getProductDefinition(getRuntimeProductId())
const IS_HOSPITALITY_POS = BUILD_PRODUCT.id === 'hospitality-pos'
const IS_HOTEL = BUILD_PRODUCT.id === 'hotel'

/**
 * @typedef {Awaited<ReturnType<Window['api']['barLocal']['cloudRecoveryListOwnedBars']>>[number]} CloudRecoveryBar
 * @typedef {Awaited<ReturnType<Window['api']['barLocal']['cloudRecoveryListRestorePoints']>>[number]} CloudRecoveryPoint
 * @typedef {Awaited<ReturnType<Window['api']['barLocal']['cloudRecoverySignIn']>>} CloudRecoveryAccount
 * @typedef {Extract<Awaited<ReturnType<Window['api']['barLocal']['cloudRecoveryPrepareReplacement']>>, { prepared: true }>} PreparedCloudRecovery
 * @typedef {() => void | Promise<void>} WelcomeAction
 * @typedef {{
 *   onNeutralCreate?: WelcomeAction,
 *   onNeutralLogin?: WelcomeAction,
 *   onNeutralLocalBar?: WelcomeAction,
 *   onNeutralRestoreLocalBar?: WelcomeAction,
 *   neutralError?: string
 * }} WelcomeProps
 */

/**
 * The main-process recovery client validates the response rows before these IPC producers return them.
 * Rejected callbacks and recovery operations currently use Error/BarLocalAdapterError messages; this
 * is a type-only view for the existing direct `.message` reads, not runtime validation.
 * @typedef {{ message?: string }} WelcomeErrorMessageReadView
 */

/** @param {WelcomeProps} props */
export default function Welcome({ onNeutralCreate, onNeutralLogin, onNeutralLocalBar, onNeutralRestoreLocalBar, neutralError } = {}) {
  const navigate = useNavigate()
  const { createDraftProfile } = useProfiles()
  const [creating, setCreating] = useState(false)
  const [openingLocalBar, setOpeningLocalBar] = useState(false)
  const [openingLocalBarRestore, setOpeningLocalBarRestore] = useState(false)
  const [cloudRecoveryOpen, setCloudRecoveryOpen] = useState(false)
  const [cloudRecoveryEmail, setCloudRecoveryEmail] = useState('')
  const [cloudRecoveryPassword, setCloudRecoveryPassword] = useState('')
  const [cloudRecoveryAccount, setCloudRecoveryAccount] = useState(/** @type {CloudRecoveryAccount | null} */ (null))
  const [cloudRecoveryBars, setCloudRecoveryBars] = useState(/** @type {CloudRecoveryBar[]} */ ([]))
  const [cloudRecoveryScopeKey, setCloudRecoveryScopeKey] = useState('')
  const [cloudRecoveryPoints, setCloudRecoveryPoints] = useState(/** @type {CloudRecoveryPoint[]} */ ([]))
  const [selectedCloudRecoveryPoint, setSelectedCloudRecoveryPoint] = useState('')
  const [cloudRecoveryKeyPassphrase, setCloudRecoveryKeyPassphrase] = useState('')
  const [cloudRecoveryTargetTime, setCloudRecoveryTargetTime] = useState('')
  const [cloudRecoveryPrepared, setCloudRecoveryPrepared] = useState(/** @type {PreparedCloudRecovery | null} */ (null))
  const [cloudRecoveryBusy, setCloudRecoveryBusy] = useState(false)
  const [cloudRecoveryError, setCloudRecoveryError] = useState('')
  const cloudRecoveryRequest = useRef(0)
  const [error, setError] = useState('')

  useEffect(() => {
    const root = document.documentElement
    if (IS_HOTEL) root.dataset.product = 'hotel'
    else if (IS_HOSPITALITY_POS) root.dataset.product = 'hospitality-pos'
    document.title = BUILD_PRODUCT.name
  }, [])

  const handleCreateBusiness = async () => {
    setError('')
    setCreating(true)
    try {
      if (cloudRecoveryPrepared) {
        await window.api.barLocal.cloudRecoveryDiscardPreparedReplacement()
        setCloudRecoveryPrepared(null)
      }
      if (cloudRecoveryAccount) await handleCloudRecoverySignOut()
      if (onNeutralCreate) { await onNeutralCreate(); return }
      await createDraftProfile()
      navigate('/setup')
    } catch (e) {
      setError((/** @type {WelcomeErrorMessageReadView} */ (e)).message || `Could not create a new ${BUILD_PRODUCT.businessNoun} on this computer.`)
    } finally {
      setCreating(false)
    }
  }

  const handleOpenLocalBar = async () => {
    if (!onNeutralLocalBar || openingLocalBar) return
    setError('')
    setOpeningLocalBar(true)
    try {
      if (cloudRecoveryPrepared) {
        await window.api.barLocal.cloudRecoveryDiscardPreparedReplacement()
        setCloudRecoveryPrepared(null)
      }
      if (cloudRecoveryAccount) await handleCloudRecoverySignOut()
      await onNeutralLocalBar()
    } catch (e) {
      setError((/** @type {WelcomeErrorMessageReadView} */ (e)).message || 'Could not open local Bar setup. Your saved businesses are unchanged.')
    } finally {
      setOpeningLocalBar(false)
    }
  }

  const handleRestoreLocalBar = async () => {
    if (!onNeutralRestoreLocalBar || openingLocalBarRestore) return
    setError('')
    setOpeningLocalBarRestore(true)
    try {
      if (cloudRecoveryAccount) await handleCloudRecoverySignOut()
      await onNeutralRestoreLocalBar()
    } catch (e) {
      setError((/** @type {WelcomeErrorMessageReadView} */ (e)).message || 'Could not open the existing Bar recovery setup. Your saved businesses are unchanged.')
    } finally {
      setOpeningLocalBarRestore(false)
    }
  }

  /** @param {CloudRecoveryBar} bar */
  const cloudRecoveryScopeId = (bar) => `${bar.business_id}:${bar.authority_id}:${bar.authority_epoch}`
  const loadCloudRecoveryBars = async () => {
    cloudRecoveryRequest.current += 1
    setCloudRecoveryBusy(true)
    setCloudRecoveryError('')
    try {
      const bars = await window.api.barLocal.cloudRecoveryListOwnedBars()
      setCloudRecoveryBars(Array.isArray(bars) ? bars : [])
      setCloudRecoveryScopeKey('')
      setCloudRecoveryPoints([])
      setSelectedCloudRecoveryPoint('')
      setCloudRecoveryKeyPassphrase('')
      setCloudRecoveryTargetTime('')
      if (!Array.isArray(bars)) throw new Error('The recovery service returned an invalid Bar list.')
      if (bars.length === 0) setCloudRecoveryError('This verified recovery account has no linked Bars available for restore.')
    } catch (e) {
      setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not load the Bars linked to this verified recovery account.')
    } finally {
      setCloudRecoveryBusy(false)
    }
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  const handleCloudRecoverySignIn = async (event) => {
    event.preventDefault()
    if (cloudRecoveryBusy) return
    cloudRecoveryRequest.current += 1
    setCloudRecoveryBusy(true)
    setCloudRecoveryError('')
    try {
      const account = await window.api.barLocal.cloudRecoverySignIn({ email: cloudRecoveryEmail, password: cloudRecoveryPassword })
      setCloudRecoveryAccount(account)
      setCloudRecoveryPassword('')
      const bars = await window.api.barLocal.cloudRecoveryListOwnedBars()
      setCloudRecoveryBars(Array.isArray(bars) ? bars : [])
      setCloudRecoveryScopeKey('')
      setCloudRecoveryPoints([])
      setSelectedCloudRecoveryPoint('')
      setCloudRecoveryKeyPassphrase('')
      setCloudRecoveryTargetTime('')
      if (!Array.isArray(bars)) throw new Error('The recovery service returned an invalid Bar list.')
      if (bars.length === 0) setCloudRecoveryError('This verified recovery account has no linked Bars available for restore. An email match alone does not link or authorize a Bar.')
    } catch (e) {
      setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not sign in to the verified recovery account.')
    } finally {
      setCloudRecoveryBusy(false)
    }
  }

  /** @param {string} scopeKey */
  const handleCloudRecoveryBarSelect = async (scopeKey) => {
    const requestId = ++cloudRecoveryRequest.current
    setCloudRecoveryScopeKey(scopeKey)
    setCloudRecoveryPoints([])
    setSelectedCloudRecoveryPoint('')
    setCloudRecoveryKeyPassphrase('')
    setCloudRecoveryTargetTime('')
    setCloudRecoveryPrepared(null)
    setCloudRecoveryError('')
    if (!scopeKey) { setCloudRecoveryBusy(false); return }
    const bar = cloudRecoveryBars.find((candidate) => cloudRecoveryScopeId(candidate) === scopeKey)
    if (!bar) {
      setCloudRecoveryError('Refresh the authenticated Bar list and select one of its saved authority scopes.')
      return
    }
    setCloudRecoveryBusy(true)
    try {
      const points = await window.api.barLocal.cloudRecoveryListRestorePoints({
        business_id: bar.business_id,
        authority_id: bar.authority_id,
        authority_epoch: bar.authority_epoch
      })
      if (requestId !== cloudRecoveryRequest.current) return
      setCloudRecoveryPoints(Array.isArray(points) ? points : [])
      if (!Array.isArray(points)) throw new Error('The recovery service returned an invalid restore-point list.')
      if (points.length === 0) setCloudRecoveryError('No confirmed cloud recovery points are available for this Bar.')
    } catch (e) {
      if (requestId === cloudRecoveryRequest.current) setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'Could not verify this Bar’s cloud recovery points.')
    } finally {
      if (requestId === cloudRecoveryRequest.current) setCloudRecoveryBusy(false)
    }
  }

  const handleCloudRecoverySignOut = async () => {
    cloudRecoveryRequest.current += 1
    setCloudRecoveryBusy(true)
    try { await window.api.barLocal.cloudRecoverySignOut() } catch { /* Main clears this memory-only session when the application closes. */ }
    setCloudRecoveryAccount(null)
    setCloudRecoveryBars([])
    setCloudRecoveryScopeKey('')
    setCloudRecoveryPoints([])
    setSelectedCloudRecoveryPoint('')
    setCloudRecoveryKeyPassphrase('')
    setCloudRecoveryTargetTime('')
    setCloudRecoveryPassword('')
    setCloudRecoveryError('')
    setCloudRecoveryBusy(false)
  }

  const handlePrepareCloudRecovery = async () => {
    if (cloudRecoveryBusy) return
    const bar = cloudRecoveryBars.find((candidate) => cloudRecoveryScopeId(candidate) === cloudRecoveryScopeKey)
    const point = cloudRecoveryPoints.find((candidate) => candidate.package_id === selectedCloudRecoveryPoint)
    if (!bar || !point) { setCloudRecoveryError('Refresh the authenticated Bar list and select one of its confirmed recovery points.'); return }
    const coverageKnown = ['complete', 'verified_empty'].includes(point.external_assets)
      && ['complete', 'verified_empty'].includes(point.device_journals)
      && ['complete', 'verified_empty'].includes(point.pending_operations)
    if (!coverageKnown) { setCloudRecoveryError('This signed point does not prove complete or verified-empty coverage for all recovery artifacts. No package was downloaded.'); return }
    if (!cloudRecoveryTargetTime) { setCloudRecoveryError('Choose the restore time in this computer’s time zone.'); return }
    const target = new Date(cloudRecoveryTargetTime)
    if (!Number.isFinite(target.getTime())) { setCloudRecoveryError('Choose a valid restore time.'); return }
    if (target.getTime() > Date.now()) { setCloudRecoveryError('Choose a restore time in the past.'); return }
    if (target.getTime() > Date.parse(point.recoverable_at)) { setCloudRecoveryError('Choose a restore time at or before this point’s signed last recoverable time.'); return }
    if (!cloudRecoveryKeyPassphrase) { setCloudRecoveryError('Enter the passphrase for the separately held Bar recovery-key file.'); return }
    setCloudRecoveryBusy(true)
    setCloudRecoveryError('')
    setCloudRecoveryPrepared(null)
    try {
      const result = await window.api.barLocal.cloudRecoveryPrepareReplacement({
        business_id: bar.business_id,
        authority_id: bar.authority_id,
        authority_epoch: bar.authority_epoch,
        package_id: point.package_id,
        target_time: target.toISOString(),
        key_passphrase: cloudRecoveryKeyPassphrase
      })
      if (result?.cancelled === true) return
      if (result?.prepared !== true || result.package_id !== point.package_id
        || result.recoverable_at !== point.recoverable_at || result.target_time !== target.toISOString()
        || result.external_assets !== point.external_assets || result.device_journals !== point.device_journals
        || result.pending_operations !== point.pending_operations || result.artifact_reconciliation !== 'not_started') {
        throw new Error('The main process did not confirm this exact signed point and its authenticated artifact coverage. No replacement candidate was activated.')
      }
      setCloudRecoveryPrepared(result)
      setCloudRecoveryKeyPassphrase('')
    } catch (e) {
      setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'The selected cloud recovery point could not be verified and prepared.')
    } finally {
      setCloudRecoveryKeyPassphrase('')
      setCloudRecoveryBusy(false)
    }
  }

  const handleDiscardPreparedCloudRecovery = async () => {
    if (cloudRecoveryBusy) return
    setCloudRecoveryBusy(true)
    setCloudRecoveryError('')
    try {
      const result = await window.api.barLocal.cloudRecoveryDiscardPreparedReplacement()
      if (result?.discarded !== true) throw new Error('The prepared cloud recovery selection could not be cleared.')
      setCloudRecoveryPrepared(null)
    } catch (e) {
      setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'The prepared cloud recovery selection could not be cleared.')
    } finally { setCloudRecoveryBusy(false) }
  }

  const loadPreparedCloudRecoveryStatus = async () => {
    try {
      const result = await window.api.barLocal.cloudRecoveryPreparedReplacementStatus()
      if (result?.prepared === true) setCloudRecoveryPrepared(result)
      else setCloudRecoveryPrepared(null)
    } catch (e) {
      setCloudRecoveryError((/** @type {WelcomeErrorMessageReadView | null | undefined} */ (e))?.message || 'The saved prepared cloud-recovery selection could not be checked. Preserve it and check recovery status before continuing.')
    }
  }

  /** @param {string} value */
  const localDate = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const selectedCloudPoint = cloudRecoveryPoints.find((point) => point.package_id === selectedCloudRecoveryPoint) || null
  const selectedCloudPointHasUnknownCoverage = Boolean(selectedCloudPoint
    && (!['complete', 'verified_empty'].includes(selectedCloudPoint.external_assets)
      || !['complete', 'verified_empty'].includes(selectedCloudPoint.device_journals)
      || !['complete', 'verified_empty'].includes(selectedCloudPoint.pending_operations)))

  const shellBg = IS_HOSPITALITY_POS
    ? 'bg-[radial-gradient(circle_at_top_left,rgba(242,181,170,0.34),transparent_28%),radial-gradient(circle_at_top_right,rgba(205,218,183,0.34),transparent_24%),linear-gradient(135deg,#f1dfc6_0%,#d08a64_52%,#6f8061_100%)]'
    : IS_HOTEL
      ? HOTEL_CHROME.shell
      : 'bg-[radial-gradient(circle_at_top_left,rgba(187,247,208,0.24),transparent_24%),radial-gradient(circle_at_top_right,rgba(134,239,172,0.16),transparent_18%),linear-gradient(135deg,#0f3d2c_0%,#166534_50%,#22c55e_100%)]'

  return (
    <div className={`min-h-screen flex items-center justify-center px-6 ${shellBg}`}>
      <div className={IS_HOTEL
        ? `${HOTEL_CHROME.card} p-10 text-center`
        : 'w-full max-w-md rounded-[28px] border border-white/50 bg-white/96 p-10 text-center shadow-[0_30px_90px_rgba(15,23,42,0.28)]'
      }>
        <div className="mx-auto mb-4 flex h-28 w-80 max-w-full items-center justify-center"><img src={productLogoColor} alt={BUILD_PRODUCT.brandName} className="max-h-full max-w-full object-contain" draggable="false" /></div>
        <p className={`mb-2 text-[11px] font-bold uppercase tracking-[0.16em] ${IS_HOTEL ? HOTEL_CHROME.copperDeep : 'text-slate-400'}`}>
          {IS_HOTEL ? HOTEL_CHROME.productLine : IS_HOSPITALITY_POS ? 'Restaurant & Bar POS' : 'Welcome'}
        </p>
        <h1 className={`mb-2 text-2xl font-bold tracking-[-0.02em] ${IS_HOTEL ? HOTEL_CHROME.ink : 'text-slate-900'}`}>{BUILD_PRODUCT.name}</h1>
        <p className={`mb-8 text-sm ${IS_HOTEL ? HOTEL_CHROME.mute : 'text-slate-500'}`}>{BUILD_PRODUCT.tagline}</p>

        {(error || neutralError) && (
          <ErrorNotice className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error || neutralError}
          </ErrorNotice>
        )}

        <div className="flex flex-col gap-3">
          {IS_HOSPITALITY_POS && onNeutralRestoreLocalBar && (
            <div>
              <button
                type="button"
                onClick={() => void handleRestoreLocalBar()}
                disabled={creating || openingLocalBar || openingLocalBarRestore || cloudRecoveryBusy}
                className="w-full rounded-lg border border-[#c95635] bg-[#fff7f4] py-2.5 font-semibold text-[#7a2e1c] transition-colors hover:bg-white disabled:opacity-60"
              >
                {openingLocalBarRestore ? <Loader2 size={16} className="mr-2 inline animate-spin" /> : null}
                {openingLocalBarRestore ? 'Opening recovery setup…' : 'Restore an existing Bar'}
              </button>
              <p className="mt-1 text-xs text-gray-500">For a blank replacement computer, start here before creating a new business. You can prepare a verified cloud point here or import an encrypted recovery kit kept off this PC.</p>
            </div>
          )}

          {IS_HOSPITALITY_POS && onNeutralRestoreLocalBar && (
            <div>
              <button
                type="button"
                onClick={() => {
                  if (cloudRecoveryOpen && cloudRecoveryAccount) void handleCloudRecoverySignOut()
                  if (!cloudRecoveryOpen) void loadPreparedCloudRecoveryStatus()
                  setCloudRecoveryOpen((open) => !open)
                  setCloudRecoveryError('')
                }}
                disabled={creating || openingLocalBar || openingLocalBarRestore || cloudRecoveryBusy}
                aria-expanded={cloudRecoveryOpen}
                className="w-full rounded-lg border border-gray-300 bg-white py-2.5 font-semibold text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-60"
              >
                {cloudRecoveryOpen ? 'Hide cloud recovery' : 'Find a cloud recovery point'}
              </button>
              {cloudRecoveryOpen && (
                <div className="mt-2 rounded-lg border border-orange-200 bg-[#fffaf7] p-3 text-left text-sm text-slate-700">
                  <p className="text-xs leading-relaxed text-slate-600">Sign in to the verified Recovery account already linked to the Bar. Email matching alone never grants access. The app downloads ciphertext in the main process, verifies the signed point and receiver acknowledgement, and prepares it for the existing isolated replacement import.</p>
                  {!cloudRecoveryAccount ? (
                    <form className="mt-3 space-y-2" onSubmit={(event) => void handleCloudRecoverySignIn(event)}>
                      <label className="block text-xs font-medium text-slate-700">Recovery account email
                        <input type="email" autoComplete="username" required maxLength={320} value={cloudRecoveryEmail} onChange={(event) => setCloudRecoveryEmail(event.target.value)} className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" />
                      </label>
                      <label className="block text-xs font-medium text-slate-700">Recovery account password
                        <input type="password" autoComplete="current-password" required maxLength={4096} value={cloudRecoveryPassword} onChange={(event) => setCloudRecoveryPassword(event.target.value)} className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" />
                      </label>
                      <button type="submit" disabled={cloudRecoveryBusy || !cloudRecoveryEmail || !cloudRecoveryPassword} className="w-full rounded bg-[#c95635] px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">{cloudRecoveryBusy ? 'Signing in…' : 'Sign in and find my Bars'}</button>
                    </form>
                  ) : (
                    <div className="mt-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span>Signed in as <strong>{cloudRecoveryAccount.email}</strong></span>
                        <button type="button" disabled={cloudRecoveryBusy} onClick={() => void handleCloudRecoverySignOut()} className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 disabled:opacity-60">Sign out</button>
                      </div>
                      <label className="block text-xs font-medium text-slate-700">Choose a linked Bar
                        <select value={cloudRecoveryScopeKey} onChange={(event) => void handleCloudRecoveryBarSelect(event.target.value)} disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared) || cloudRecoveryBars.length === 0} className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900">
                          <option value="">Select a Bar</option>
                          {cloudRecoveryBars.map((bar) => <option key={cloudRecoveryScopeId(bar)} value={cloudRecoveryScopeId(bar)}>Bar {bar.business_id.slice(0, 8)}…{bar.business_id.slice(-4)} · {bar.restore_point_count} confirmed point{bar.restore_point_count === 1 ? '' : 's'} · last recoverable {bar.last_recoverable_at ? localDate(bar.last_recoverable_at) : 'not confirmed'}</option>)}
                        </select>
                      </label>
                      {cloudRecoveryBusy && <p role="status" className="text-xs text-slate-600">Checking the selected Bar’s recovery receipts and authority signatures…</p>}
                      {cloudRecoveryPoints.map((point) => (
                        <label key={point.package_id} className="flex cursor-pointer items-start gap-2 rounded border border-slate-200 bg-white p-2 text-xs">
                          <input type="radio" name="cloud-recovery-point" checked={selectedCloudRecoveryPoint === point.package_id} disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared)} onChange={() => { setSelectedCloudRecoveryPoint(point.package_id); setCloudRecoveryPrepared(null); setCloudRecoveryKeyPassphrase(''); setCloudRecoveryTargetTime('') }} className="mt-0.5 accent-[#c95635]" />
                          <span><strong className="block text-slate-900">Recoverable {localDate(point.recoverable_at)}</strong><span className="text-slate-600">Receiver acknowledgement and Bar authority signature verified · PostgreSQL {point.postgres_major} · {point.object_count} encrypted objects · assets {point.external_assets} · till journals {point.device_journals} · pending till work {point.pending_operations}</span></span>
                        </label>
                      ))}
                      {selectedCloudPoint && <div className="space-y-2 rounded border border-orange-200 bg-white p-2 text-xs">
                        <label className="block font-medium text-slate-700">Restore to time
                          <input type="datetime-local" value={cloudRecoveryTargetTime} onChange={(event) => { setCloudRecoveryTargetTime(event.target.value); setCloudRecoveryPrepared(null) }} disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared)} className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" aria-describedby="cloud-recovery-target-help" />
                        </label>
                        <p id="cloud-recovery-target-help" className="text-slate-600">Choose a time at or before the signed recoverable point: {localDate(selectedCloudPoint.recoverable_at)}. This computer interprets the value in {Intl.DateTimeFormat().resolvedOptions().timeZone || 'its local time zone'} and sends an explicit UTC timestamp. There is no default time.</p>
                        <label className="block font-medium text-slate-700">Separate recovery-key passphrase
                          <input type="password" autoComplete="off" value={cloudRecoveryKeyPassphrase} onChange={(event) => setCloudRecoveryKeyPassphrase(event.target.value)} disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared)} className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" aria-describedby="cloud-recovery-key-help" />
                        </label>
                        <p id="cloud-recovery-key-help" className="text-slate-600">The app will ask you to choose the separately held recovery-key file now, then ask you to choose that same file and enter its passphrase again during replacement setup. The file contents and each passphrase stay in the main process only for verification; the cloud package contains no recovery key.</p>
                        {selectedCloudPointHasUnknownCoverage
                          ? <p role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-900">This signed point does not prove complete or verified-empty coverage for every artifact group. It cannot be prepared for replacement.</p>
                          : <>
                            {(selectedCloudPoint.external_assets === 'complete' || selectedCloudPoint.device_journals === 'complete' || selectedCloudPoint.pending_operations === 'complete')
                              && <p role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-900">Complete artifact groups are retained in their original cloud-encrypted objects inside the recovery set. They are not yet imported or reconciled with the restored Bar. Till journals and pending operations remain unresolved, and old-host fencing and final-WAL checks still block activation.</p>}
                            <button type="button" disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared) || !cloudRecoveryTargetTime || !cloudRecoveryKeyPassphrase || !cloudRecoveryAccount} onClick={() => void handlePrepareCloudRecovery()} className="w-full rounded bg-[#c95635] px-3 py-2 font-semibold text-white disabled:opacity-60">{cloudRecoveryBusy ? 'Downloading and verifying…' : 'Download and prepare this point'}</button>
                          </>}
                      </div>}
                      {cloudRecoveryAccount && cloudRecoveryBars.length > 0 && cloudRecoveryScopeKey && cloudRecoveryPoints.length === 0 && !cloudRecoveryBusy && !cloudRecoveryError && <p role="status" className="text-xs text-slate-600">No confirmed cloud recovery points are available for this Bar.</p>}
                      <button type="button" disabled={cloudRecoveryBusy || Boolean(cloudRecoveryPrepared)} onClick={() => void loadCloudRecoveryBars()} className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-60">Refresh linked Bars</button>
                    </div>
                  )}
                  {cloudRecoveryError && <p role="alert" className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-700">{cloudRecoveryError}</p>}
                  {cloudRecoveryPrepared && <div role="status" className="mt-2 rounded border border-green-200 bg-green-50 px-2 py-2 text-xs text-green-900"><p>Signed cloud point {cloudRecoveryPrepared.package_id} was downloaded, its signature and receiver acknowledgement were rechecked, and the separate-key recovery set was prepared through {localDate(cloudRecoveryPrepared.recoverable_at)}. Signed artifact coverage: external files {cloudRecoveryPrepared.external_assets}, till journals {cloudRecoveryPrepared.device_journals}, pending till work {cloudRecoveryPrepared.pending_operations}. These labels describe package contents only; artifacts have not been imported or reconciled. No Bar was activated. Choose “Restore an existing Bar” to stage this exact set in the original isolated replacement-import flow. Till reconciliation, old-host fencing and final-WAL checks still block activation.</p><p className="mt-1">Clearing this selection leaves the encrypted download on this computer; selecting the same signed point can reuse and reverify it.</p><button type="button" disabled={cloudRecoveryBusy} onClick={() => void handleDiscardPreparedCloudRecovery()} className="mt-2 rounded border border-green-800 px-2 py-1 font-semibold disabled:opacity-60">Clear prepared selection</button></div>}
                </div>
              )}
            </div>
          )}

          <button
            onClick={handleCreateBusiness}
            disabled={creating || openingLocalBar || openingLocalBarRestore}
            className={
              IS_HOTEL
                ? `w-full ${HOTEL_CHROME.primaryBtn}`
                : IS_HOSPITALITY_POS
                  ? 'w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[linear-gradient(135deg,#c95635,#a83c26)] py-2.5 font-semibold text-white transition-colors hover:brightness-105 disabled:opacity-60'
                  : 'w-full inline-flex items-center justify-center gap-2 rounded-lg bg-green-600 py-2.5 font-semibold text-white transition-colors hover:bg-green-700 disabled:opacity-60'
            }
          >
            {creating ? <Loader2 size={16} className="animate-spin" /> : null}
            {creating
              ? 'Preparing setup…'
              : IS_HOTEL
                ? 'Create new hotel'
                : IS_HOSPITALITY_POS && onNeutralCreate
                  ? 'Create cloud Restaurant'
                  : IS_HOSPITALITY_POS
                  ? 'Create new restaurant or bar'
                  : 'Create New Business'}
          </button>

          {IS_HOSPITALITY_POS && onNeutralLocalBar && (
            <div>
              <button
                type="button"
                onClick={() => void handleOpenLocalBar()}
                disabled={creating || openingLocalBar || openingLocalBarRestore}
                className="w-full rounded-lg border border-[#c95635] bg-white py-2.5 font-semibold text-[#7a2e1c] transition-colors hover:bg-[#fff7f4] disabled:opacity-60"
              >
                {openingLocalBar ? <Loader2 size={16} className="mr-2 inline animate-spin" /> : null}
                {openingLocalBar ? 'Opening local Bar setup…' : 'Set up a local Bar'}
              </button>
              <p className="mt-1 text-xs text-gray-500">After creating the local Bar and signing in as its owner, open Manage → System Health → Local Recovery for cloud-recovery status and the available setup steps. It stays unprotected until the recovery service confirms a usable backup. Local trading uses the local Bar service and site network; it does not require internet.</p>
            </div>
          )}

          <button
            onClick={() => onNeutralLogin ? void onNeutralLogin() : navigate('/login')}
            disabled={creating || openingLocalBar || openingLocalBarRestore}
            className={
              IS_HOTEL
                ? `w-full ${HOTEL_CHROME.secondaryBtn}`
                : 'w-full rounded-lg border border-gray-300 py-2.5 font-semibold text-gray-700 transition-colors hover:bg-gray-50'
            }
          >
            {IS_HOSPITALITY_POS && onNeutralLogin ? 'Sign in to Restaurant' : 'Log in'}
          </button>
        </div>

        {IS_HOSPITALITY_POS && onNeutralLocalBar && (
          <p className="mt-4 text-xs leading-relaxed text-slate-500">
            Restaurant uses its cloud business. Local Bar records stay on this computer and use a separate sign-in.
          </p>
        )}
      </div>
    </div>
  )
}
