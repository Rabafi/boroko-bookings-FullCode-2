import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { Loader2 } from 'lucide-react'
import { useProfiles } from '../app-context'
import { productLogoColor } from '../assets/productLogos'
import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'
import { HOTEL_CHROME } from './hotel/hotelChrome'
import { ErrorNotice } from './shared/ErrorNotice'
import BarReplacementRestoreWizard from './hospitality-pos/BarReplacementRestoreWizard'
import DatabaseRecoveryPanel from './hospitality-pos/DatabaseRecoveryPanel'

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
  const { createDraftProfile, profiles } = useProfiles()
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
  const [showBarRestore, setShowBarRestore] = useState(false)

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

        {/* RS09 signed-out route to help: same local service/disk check as the
            sign-in screen, shown only when a business already exists on this
            PC (a fresh setup has no Bar service to reach yet). The panel
            renders nothing when the service is healthy, never deletes local
            files and never starts services. */}
        {IS_HOSPITALITY_POS && Array.isArray(profiles) && profiles.length > 0 && <DatabaseRecoveryPanel />}

        <div className="flex flex-col gap-3">
          {IS_HOSPITALITY_POS && <button
            type="button"
            onClick={() => setShowBarRestore((current) => !current)}
            className="w-full rounded-lg border border-[#c95635]/40 bg-white py-2.5 font-semibold text-[#8c3827] transition-colors hover:bg-orange-50"
          >
            Restore an existing Bar
          </button>}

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

        {IS_HOSPITALITY_POS && showBarRestore && <BarReplacementRestoreWizard onClose={() => setShowBarRestore(false)} />}
      </div>
    </div>
  )
}
