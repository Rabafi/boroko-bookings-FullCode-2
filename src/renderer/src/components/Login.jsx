// @ts-check
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertTriangle, Eye, EyeOff, Loader2, Mail, RefreshCw, X } from 'lucide-react'
import { useAuth, useProfiles, useSettings } from '../app-context'
import { productLogoColor } from '../assets/productLogos'
import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'
import { isBarOnlyMode } from '../../../shared/propertyTypes'
import { getUiVocabulary } from '../../../shared/uiVocabulary'
import { HOTEL_CHROME } from './hotel/hotelChrome'
import { ErrorNotice } from './shared/ErrorNotice'
import SavedLocalBarLoginChoice from './hospitality-pos/SavedLocalBarLoginChoice'

const BUILD_PRODUCT = getProductDefinition(getRuntimeProductId())
const IS_HOSPITALITY_POS = BUILD_PRODUCT.id === 'hospitality-pos'
const IS_HOTEL = BUILD_PRODUCT.id === 'hotel'

const EMAILS_KEY_PREFIX = 'bb_saved_emails'
const MAX_SAVED = 5

function getEmailStorageKey(profileLodgeId) {
  return profileLodgeId ? `${EMAILS_KEY_PREFIX}_${profileLodgeId}` : `${EMAILS_KEY_PREFIX}_global`
}

function getSavedEmails(storageKey) {
  try { return JSON.parse(localStorage.getItem(storageKey) || '[]') } catch { return [] }
}

function saveEmail(storageKey, email) {
  const list = [email, ...getSavedEmails(storageKey).filter((entry) => entry !== email)].slice(0, MAX_SAVED)
  localStorage.setItem(storageKey, JSON.stringify(list))
}

function removeSavedEmail(storageKey, email) {
  const list = getSavedEmails(storageKey).filter((entry) => entry !== email)
  localStorage.setItem(storageKey, JSON.stringify(list))
}

function initials(email) {
  return email.split('@')[0].slice(0, 2).toUpperCase()
}

/** @param {{initialLoginNotice?: string, consumeLocalSetupNotice?: boolean, onLocalSetupNoticeConsumed?: () => void}} props */
export default function Login({ initialLoginNotice = '', consumeLocalSetupNotice = false, onLocalSetupNoticeConsumed = () => {} }) {
  const { login } = useAuth()
  const { activeProfile, profiles, createDraftProfile } = useProfiles()
  const { settings } = useSettings()
  const navigate = useNavigate()
  const localBarAuthority = settings?.authority_mode === 'bar_local'

  const barOnly = IS_HOSPITALITY_POS && isBarOnlyMode(settings)
  const vocab = useMemo(
    () => getUiVocabulary({
      productId: BUILD_PRODUCT.id,
      propertyType: settings?.property_type || settings?.business_type || (IS_HOSPITALITY_POS ? 'restaurant' : null),
      settings
    }),
    [settings]
  )
  const BUSINESS_NOUN = vocab.noun || BUILD_PRODUCT.businessNoun
  const BUSINESS_NOUN_TITLE = vocab.nounTitle || BUILD_PRODUCT.businessNounTitle
  const productLineLabel = IS_HOSPITALITY_POS ? BUILD_PRODUCT.name : BUILD_PRODUCT.shortName
  const opsLineLabel = barOnly
    ? 'Bar operations'
    : IS_HOSPITALITY_POS
      ? 'Restaurant operations'
      : IS_HOTEL
        ? HOTEL_CHROME.opsLine
        : 'Desktop operations'
  const loginTagline = barOnly
    ? 'Sign in to sell drinks, manage stock, shifts and cash-up.'
    : IS_HOSPITALITY_POS
      ? 'Sign in to run service, kitchen, floor and back-office operations.'
      : BUILD_PRODUCT.loginTagline

  useEffect(() => {
    document.title = BUILD_PRODUCT.name
    const root = document.documentElement
    if (IS_HOTEL) root.dataset.product = 'hotel'
    else if (IS_HOSPITALITY_POS) root.dataset.product = 'hospitality-pos'
  }, [barOnly])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [loading, setLoading] = useState(false)
  const [resetLoading, setResetLoading] = useState(false)
  const [resetMessage, setResetMessage] = useState('')
  const [savedEmails, setSavedEmails] = useState([])
  const [authStatus, setAuthStatus] = useState({
    online: true,
    hasOfflineAccess: false,
    hasTrustedSession: false,
    message: 'Checking sign-in status...'
  })
  const [diagnostics, setDiagnostics] = useState(null)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [expectedLodgeId, setExpectedLodgeId] = useState('')
  const [recoveryLoading, setRecoveryLoading] = useState(false)
  const [recoveryError, setRecoveryError] = useState('')
  const [recoverySuccess, setRecoverySuccess] = useState('')
  const [updateStatus, setUpdateStatus] = useState({ checking: false, available: false, version: '', error: '' })
  const [creatingLodge, setCreatingLodge] = useState(false)
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false)
  const [companyChoices, setCompanyChoices] = useState([])
  const passwordRef = useRef(null)
  const loginInFlightRef = useRef(false)

  const emailStorageKey = getEmailStorageKey(activeProfile?.lodge_id || (localBarAuthority ? settings?.lodge_id : null))
  const hasProfiles = profiles.length > 0
  const hasReadyProfile = activeProfile?.status === 'ready'
  const hasDraftProfile = activeProfile?.status === 'draft'

  const loadDiagnostics = async (expected = '') => {
    setRecoveryLoading(true)
    setRecoveryError('')
    try {
      const data = await window.api.settings.getDiagnostics(expected)
      setDiagnostics(data)
      return data
    } catch (e) {
      setRecoveryError(e.message || `Could not load ${BUSINESS_NOUN} diagnostics.`)
      return null
    } finally {
      setRecoveryLoading(false)
    }
  }

  useEffect(() => {
    setSavedEmails(getSavedEmails(emailStorageKey))
  }, [emailStorageKey])

  useEffect(() => {
    if (localBarAuthority) {
      setAuthStatus({ online: true, hasOfflineAccess: false, hasTrustedSession: false, message: 'Local Bar sign-in' })
      return undefined
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const status = await window.api.auth.getStatus(email)
        if (!cancelled) setAuthStatus(status)
      } catch {
        if (!cancelled) {
          setAuthStatus({
            online: false,
            hasOfflineAccess: false,
            hasTrustedSession: false,
            message: 'Could not read sign-in status right now.'
          })
        }
      }
    }, 150)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [email, activeProfile?.lodge_id, localBarAuthority])

  useEffect(() => {
    if (localBarAuthority) return
    loadDiagnostics()
  }, [activeProfile?.lodge_id, localBarAuthority])

  const selectSavedEmail = (saved) => {
    setEmail(saved)
    setPassword('')
    setError('')
    setWarning('')
    setTimeout(() => passwordRef.current?.focus(), 0)
  }

  const handleRemoveSaved = (event, saved) => {
    event.stopPropagation()
    removeSavedEmail(emailStorageKey, saved)
    setSavedEmails(getSavedEmails(emailStorageKey))
    if (email === saved) setEmail('')
  }

  const attemptLogin = async (selectedLodgeId = null, openLocalRecoverySetup = false) => {
    if (loading || loginInFlightRef.current) return
    loginInFlightRef.current = true
    setError('')
    setWarning('')
    setResetMessage('')

    if (localBarAuthority) {
      setLoading(true)
      try {
        const result = await window.api.barLocal.login({ email: email.trim().toLowerCase(), password })
        if (!result?.session?.staff) {
          setError('The local Bar service did not return a staff session. No cloud sign-in was attempted.')
          return
        }
        saveEmail(emailStorageKey, email.trim().toLowerCase())
        setSavedEmails(getSavedEmails(emailStorageKey))
        await login(result)
        if (consumeLocalSetupNotice) {
          try {
            await window.api.barLocal.consumePostSetupNotice()
            onLocalSetupNoticeConsumed()
          } catch { /* A transient notice cannot undo an authenticated local session. */ }
        }
        const localStaff = result.session.staff
        const capabilities = Array.isArray(localStaff.capabilities) ? localStaff.capabilities : []
        const canOpenRecoverySetup = localStaff.role === 'owner' && capabilities.includes('backup.manage')
        navigate(openLocalRecoverySetup && canOpenRecoverySetup ? '/hpos/system-health?tab=local' : '/hpos/pos', { replace: true })
      } catch (e) {
        setError(e?.message || 'Local Bar sign-in failed. Check the email and password, then try again.')
      } finally {
        loginInFlightRef.current = false
        setLoading(false)
      }
      return
    }

    let latestStatus = authStatus
    try {
      latestStatus = await window.api.auth.getStatus(email)
      setAuthStatus(latestStatus)
    } catch {
      // Fall back to the status already shown in the UI.
    }

    if (!latestStatus?.online && (latestStatus?.hasTrustedSession || authStatus.hasTrustedSession)) {
      try { await handleOpenSavedSession(true) }
      finally { loginInFlightRef.current = false }
      return
    }

    setLoading(true)
    try {
      const res = await window.api.auth.login(email, password, selectedLodgeId)
      if (res?.ok && res.user) {
        saveEmail(emailStorageKey, email.trim().toLowerCase())
        setSavedEmails(getSavedEmails(emailStorageKey))
        if (res.warning) setWarning(res.warning)
        await login(res.user)
      } else if (res?.code === 'company_selection_required') {
        setCompanyChoices(Array.isArray(res.memberships) ? res.memberships : [])
        setError('')
      } else {
        const nextError = res?.error || 'Sign-in failed.'
        setError(nextError)
      }
    } catch (e) {
      const nextError = 'Login failed. Please try again.'
      setError(nextError)
    } finally {
      loginInFlightRef.current = false
      setLoading(false)
    }
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setCompanyChoices([])
    await attemptLogin()
  }

  const handleSelectCompany = async (lodgeId) => {
    setCompanyChoices([])
    await attemptLogin(lodgeId)
  }

  const handleForgotPassword = async () => {
    const targetEmail = email.trim().toLowerCase()
    setError('')
    setWarning('')
    setResetMessage('')
    if (!targetEmail) {
      setError('Enter your email address first, then request a password reset.')
      return
    }
    setResetLoading(true)
    try {
      const result = await window.api.auth.sendPasswordReset(targetEmail)
      if (result?.success === false) {
        setError(result.error || 'Could not send password reset email.')
        return
      }
      setResetMessage(`Password reset email sent to ${targetEmail}.`)
    } catch (e) {
      setError(e.message || 'Could not send password reset email.')
    } finally {
      setResetLoading(false)
    }
  }

  const handleOpenSavedSession = async (alreadyLocked = false) => {
    setError('')
    setWarning('')
    setResetMessage('')
    const targetEmail = email.trim().toLowerCase()
    if (!targetEmail) {
      setError('Enter the staff email for the saved offline session.')
      return
    }
    if (!password) {
      setError('Enter this user password to open the saved offline session.')
      return
    }
    if (!alreadyLocked) {
      if (loading || loginInFlightRef.current) return
      loginInFlightRef.current = true
    }
    setLoading(true)
    try {
      const saved = await window.api.auth.restoreSavedSession?.(targetEmail, password)
      if (!saved?.user) {
        setError(saved?.error || 'The saved trusted session could not be opened. Connect to the internet and sign in again.')
        return
      }
      await login(saved.user)
    } catch (e) {
      setError(e.message || 'Could not open the saved trusted session.')
    } finally {
      setLoading(false)
      if (!alreadyLocked) loginInFlightRef.current = false
    }
  }

  const handleCreateBusiness = async () => {
    setError('')
    setWarning('')
    setCreatingLodge(true)
    try {
      await createDraftProfile()
      navigate('/setup')
    } catch (e) {
      setError(e.message || `Could not create a new ${BUSINESS_NOUN} profile on this computer.`)
    } finally {
      setCreatingLodge(false)
    }
  }

  const handleCheckUpdates = async () => {
    if (localBarAuthority) {
      // Local Bar uses a signed offline desktop package verified by the local
      // authority. Nothing is fetched from a hosted release feed.
      setUpdateStatus({ checking: true, available: false, version: '', error: '' })
      try {
        const res = await window.api.updates.check()
        if (res.success) {
          setUpdateStatus({
            checking: false,
            available: res.updateAvailable === true,
            version: res.latestVersion || '',
            error: res.updateAvailable ? '' : (res.message || 'No signed desktop update package is staged on this computer.')
          })
        } else {
          setUpdateStatus({ checking: false, available: false, version: '', error: res.error || 'Desktop update status could not be read.' })
        }
      } catch (e) {
        setUpdateStatus({ checking: false, available: false, version: '', error: e.message })
      }
      return
    }
    if (!navigator.onLine) {
      setUpdateStatus({ checking: false, available: false, version: '', error: 'Internet connection required to check for updates.' })
      return
    }
    setUpdateStatus({ checking: true, available: false, version: '', error: '' })
    try {
      const res = await window.api.updates.check()
      if (res.success && res.dev) {
        setUpdateStatus({ checking: false, available: false, version: '', error: 'Development builds do not check for desktop updates.' })
      } else if (res.success && res.gated) {
        setUpdateStatus({ checking: false, available: false, version: '', error: 'The release policy has paused desktop update checks. Try again later or contact your administrator.' })
      } else if (res.success) {
        setUpdateStatus({
          checking: false,
          available: res.updateAvailable,
          version: res.latestVersion || (res.dev ? 'Dev' : ''),
          error: ''
        })
      } else {
        const msg = res.error?.includes('net::') ? 'Connection error. Check your internet and try again.' : (res.error || 'Check failed')
        setUpdateStatus({ checking: false, available: false, version: '', error: msg })
      }
    } catch (e) {
      setUpdateStatus({ checking: false, available: false, version: '', error: e.message })
    }
  }

  const handleInstallUpdate = () => {
    window.api.updates.install()
  }

  const handleBackToWelcome = async () => {
    setError('')
    if (!IS_HOSPITALITY_POS || !window.api?.barLocal?.showWorkspaceChooser) {
      navigate(hasProfiles ? '/choose-lodge' : '/welcome')
      return
    }
    if (switchingWorkspace) return
    setSwitchingWorkspace(true)
    let handoffScheduled = false
    try {
      const result = await window.api.barLocal.showWorkspaceChooser()
      if (result?.workspace === 'chooser' && result?.switched === true) { handoffScheduled = true; return }
      throw new Error('The app could not open the business welcome screen. Your Bar setup was kept unchanged.')
    } catch (cause) {
      setError(cause?.message || 'Could not return to the business welcome screen. Your Bar setup was kept unchanged.')
    } finally {
      if (!handoffScheduled) setSwitchingWorkspace(false)
    }
  }


  const shellBg = IS_HOSPITALITY_POS
    ? 'bg-[radial-gradient(circle_at_top_left,rgba(242,181,170,0.34),transparent_28%),radial-gradient(circle_at_top_right,rgba(205,218,183,0.34),transparent_24%),linear-gradient(135deg,#f1dfc6_0%,#d08a64_52%,#6f8061_100%)]'
    : IS_HOTEL
      ? HOTEL_CHROME.shell
      : 'bg-[radial-gradient(circle_at_top_left,rgba(187,247,208,0.28),transparent_24%),radial-gradient(circle_at_top_right,rgba(167,243,208,0.22),transparent_18%),linear-gradient(135deg,#0f3d2c_0%,#166534_55%,#22c55e_100%)]'

  return (
    <div className={`flex min-h-screen items-center justify-center p-4 ${shellBg}`}>
      <div className={IS_HOTEL
        ? `${HOTEL_CHROME.card} p-8`
        : 'w-full max-w-md rounded-[28px] border border-white/60 bg-white/95 p-8 shadow-[0_30px_90px_rgba(15,23,42,0.28)] backdrop-blur'
      }>
        <div className={IS_HOTEL ? HOTEL_CHROME.headerCenter : 'mb-8 text-center'}>
          <div className="mx-auto mb-4 flex h-24 w-72 max-w-full items-center justify-center">
            <img src={productLogoColor} alt={BUILD_PRODUCT.brandName} className="max-h-full max-w-full object-contain" draggable="false" />
          </div>
          <p className={`text-xs font-semibold uppercase tracking-[0.16em] ${IS_HOSPITALITY_POS ? 'text-[#a83c26]' : IS_HOTEL ? HOTEL_CHROME.copperDeep : 'text-emerald-700/70'}`}>
            {opsLineLabel}
          </p>
          <h1 className={`mt-2 text-2xl font-bold tracking-[-0.02em] ${IS_HOTEL ? HOTEL_CHROME.ink : 'text-slate-900'}`}>
            {BUILD_PRODUCT.name}
          </h1>
          <p className={`mt-1 text-sm ${IS_HOTEL ? HOTEL_CHROME.mute : 'text-slate-500'}`}>{loginTagline}</p>
        </div>

        {IS_HOSPITALITY_POS && !localBarAuthority && <SavedLocalBarLoginChoice />}
        {localBarAuthority ? (
          <div className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3" data-testid="selected-lodge-panel">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Selected Bar</p>
            <p className="mt-1 text-sm font-semibold text-slate-800">{settings?.business_name || 'Local Bar'}</p>
            <p className="mt-1 text-xs text-slate-600">Sign-in and Bar records stay on this local authority.</p>
          </div>
        ) : activeProfile ? (
          <div
            className={`mb-4 rounded-xl border px-4 py-3 ${
            hasDraftProfile
              ? 'border-amber-200 bg-amber-50'
              : IS_HOTEL
                ? `${HOTEL_CHROME.softPanelBorder} ${HOTEL_CHROME.softPanelBg}`
                : 'border-green-200 bg-green-50'
          }`}
            data-testid="selected-lodge-panel"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Selected {BUSINESS_NOUN_TITLE}</p>
                <p className="mt-1 text-sm font-semibold text-slate-800">{activeProfile.label || `Untitled ${BUSINESS_NOUN_TITLE}`}</p>
                <p className="mt-1 break-all text-[11px] text-slate-500">{activeProfile.lodge_id}</p>
              </div>
              {hasProfiles && (
                <button
                  type="button"
                  onClick={() => navigate('/choose-lodge')}
                  className={`rounded-[10px] border border-transparent px-2 py-1 text-xs font-semibold transition-colors hover:bg-white/80 ${
                    IS_HOTEL
                      ? HOTEL_CHROME.link
                      : 'text-emerald-700 hover:border-emerald-200 hover:text-emerald-800'
                  }`}
                >
                  Switch {BUSINESS_NOUN_TITLE}
                </button>
              )}
            </div>
            {hasDraftProfile && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-white/70 px-3 py-2 text-xs text-amber-800">
                This {BUSINESS_NOUN} is still being set up. Finish setup before staff sign-in. Command Central sign-in still works below.
              </div>
            )}
          </div>
        ) : (
          <div className="mb-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            No {BUSINESS_NOUN} is selected on this computer yet. Staff sign-in needs a selected {BUSINESS_NOUN} profile. Command Central sign-in still works.
          </div>
        )}

        {localBarAuthority && initialLoginNotice && <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{initialLoginNotice}</div>}

        <div
          className={`mb-5 rounded-2xl border px-4 py-3 text-sm ${
          authStatus.online
            ? authStatus.hasOfflineAccess
              ? 'bg-green-50 border-green-200 text-green-700'
              : 'bg-amber-50 border-amber-200 text-amber-700'
            : 'bg-slate-100 border-slate-300 text-slate-700'
        }`}
          data-testid="login-auth-status"
        >
          {authStatus.message}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              data-testid="login-email-input"
              className="input"
              autoComplete="email"
              required
            />
            {savedEmails.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {savedEmails.map((saved) => (
                  <button
                    key={saved}
                    type="button"
                    onClick={() => selectSavedEmail(saved)}
                    className={`flex items-center gap-1.5 rounded-full border py-1 pl-1.5 pr-2 text-xs transition-colors ${
                      email === saved
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-emerald-300 hover:bg-emerald-50'
                    }`}
                  >
                    <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-bold text-white">
                      {initials(saved)}
                    </span>
                    <span className="max-w-[140px] truncate">{saved}</span>
                    <span
                      role="button"
                      tabIndex={-1}
                      onClick={(e) => handleRemoveSaved(e, saved)}
                      className="ml-0.5 text-slate-400 transition-colors hover:text-red-500"
                    >
                      <X size={11} />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700">Password</label>
            <div className="relative">
                <input
                ref={passwordRef}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                data-testid="login-password-input"
                className="input pr-11"
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 transition-colors hover:text-slate-600"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>

        {error && (
            <ErrorNotice className="rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-600">
              {error}
            </ErrorNotice>
          )}

          {warning && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-700">
              {warning}
            </div>
          )}

          {resetMessage && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">
              {resetMessage}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            data-testid="login-submit-button"
            className="btn-primary mt-2 w-full justify-center"
          >
            {loading
              ? 'Signing in…'
              : !authStatus.online && authStatus.hasTrustedSession
              ? 'Open Saved Session'
              : localBarAuthority || hasReadyProfile
              ? 'Sign In'
              : 'Sign In / Command Central'}
          </button>
          {localBarAuthority && consumeLocalSetupNotice && <div className="space-y-2">
            <button
              type="button"
              disabled={loading || !email.trim() || !password}
              onClick={() => void attemptLogin(null, true)}
              className="mt-2 w-full rounded-xl border border-[#c95635] bg-white px-4 py-3 text-sm font-semibold text-[#a3452d] transition-colors hover:bg-[#fff5f0] disabled:opacity-60"
            >
              Owner: sign in and set up cloud recovery
            </button>
            <p className="text-xs text-slate-500">Use the Bar owner sign-in above. After local authentication, this opens the existing Local Recovery setup. The separate recovery account still needs a verified email and the Bar’s protected authority signature.</p>
          </div>}
        </form>

        {!localBarAuthority && !authStatus.online && authStatus.hasTrustedSession && (
          <button
            type="button"
            onClick={handleOpenSavedSession}
            disabled={loading}
            className="mt-3 w-full rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60"
          >
            Open Saved Session
          </button>
        )}

        {!localBarAuthority && companyChoices.length > 0 && (
          <div className={`mb-5 rounded-xl border p-4 ${
            IS_HOTEL ? `${HOTEL_CHROME.softPanelBorder} ${HOTEL_CHROME.softPanelBg}` : 'border-emerald-200 bg-emerald-50'
          }`}>
            <p className={`text-sm font-semibold ${IS_HOTEL ? HOTEL_CHROME.ink : IS_HOSPITALITY_POS ? 'text-[#7a2e1c]' : 'text-emerald-950'}`}>Which company are you working in?</p>
            <p className={`mt-1 text-xs ${IS_HOTEL ? HOTEL_CHROME.copperDeep : IS_HOSPITALITY_POS ? 'text-[#a83c26]' : 'text-emerald-800'}`}>
              {IS_HOSPITALITY_POS
                ? (barOnly
                  ? 'This email is linked to more than one bar/restaurant company in this app. Choose one to continue.'
                  : 'This email is linked to more than one restaurant/bar company in this app. Choose one to continue.')
                : 'Only companies available in this Tsa Bonno app are shown.'}
            </p>
            <div className="mt-3 space-y-2">
              {companyChoices.map((company) => (
                <button
                  key={company.lodge_id}
                  type="button"
                  disabled={loading}
                  onClick={() => handleSelectCompany(company.lodge_id)}
                  className={`w-full rounded-[10px] border bg-white px-3 py-2.5 text-left transition-colors disabled:opacity-60 ${
                    IS_HOTEL
                      ? 'border-[rgba(184,115,74,0.28)] hover:border-[#b8734a] hover:bg-[rgba(184,115,74,0.05)]'
                      : 'border-emerald-200 hover:border-emerald-500 hover:bg-emerald-100'
                  }`}
                >
                  <span className="block text-sm font-semibold text-slate-900">{company.lodge_display_name || 'Unnamed company'}</span>
                  <span className="mt-0.5 block text-xs text-slate-600">{company.property_type} · {company.role}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!localBarAuthority && <button
          type="button"
          onClick={handleForgotPassword}
          disabled={resetLoading}
          className={`mt-3 flex w-full items-center justify-center gap-2 text-sm font-semibold transition-colors disabled:opacity-60 ${
            IS_HOTEL ? HOTEL_CHROME.link : 'text-emerald-700 hover:text-emerald-800'
          }`}
        >
          {resetLoading ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
          {resetLoading ? 'Sending reset email...' : 'Forgot password?'}
        </button>}

        {!localBarAuthority && <div className="mt-6 text-center">
          <p className="text-sm text-slate-500">
            {hasProfiles ? `Need another ${BUSINESS_NOUN} on this computer?` : 'New to Tsa Bonno?'}{' '}
            <button
              type="button"
              onClick={handleCreateBusiness}
              disabled={creatingLodge}
              className={`font-semibold hover:underline disabled:opacity-60 ${
                IS_HOTEL ? HOTEL_CHROME.link : 'text-emerald-600 hover:text-emerald-700'
              }`}
            >
              {creatingLodge ? (
                <span className="inline-flex items-center gap-1">
                  <Loader2 size={14} className="animate-spin" />
                  Preparing…
                </span>
              ) : (
                hasProfiles ? `Add New ${BUSINESS_NOUN_TITLE} →` : 'Get Started →'
              )}
            </button>
          </p>
        </div>}

        <p className="mt-3 text-center text-xs text-slate-400">
            {localBarAuthority
            ? 'Sign in with your staff email and password for this local Bar. A manager can reset staff access from Team.'
            : `Use the email and password created for the selected ${BUSINESS_NOUN}. If a staff member still cannot sign in, a manager can reset access from Team.`}
        </p>

        <div className="mt-5 border-t border-slate-100 pt-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleCheckUpdates}
              disabled={updateStatus.checking}
              className="text-sm font-medium text-slate-600 hover:text-slate-800 flex items-center gap-2"
            >
              <RefreshCw size={14} className={updateStatus.checking ? 'animate-spin' : ''} />
              {updateStatus.checking ? 'Checking for updates...' : 'Update Software'}
            </button>
            <span className="text-[10px] text-slate-400 font-mono">v{diagnostics?.app_version || '...'}</span>
          </div>

          {updateStatus.error && (
            <div className="mt-3 rounded-xl bg-red-50 border border-red-100 p-3 text-xs text-red-700">
              {updateStatus.error}
            </div>
          )}

          {updateStatus.available && (
            <div className="mt-3 rounded-xl bg-blue-50 border border-blue-200 p-4">
              <p className="text-sm font-bold text-blue-900">New version available!</p>
              <p className="text-xs text-blue-700 mt-1">Version {updateStatus.version} is ready to be installed.</p>
              {localBarAuthority ? (
                <p className="mt-2 text-xs text-blue-700">Sign in, open Manage &gt; System Health, and install it with a manager authorisation. A signed offline package is verified locally; nothing is downloaded from a hosted feed.</p>
              ) : (
                <button
                  onClick={handleInstallUpdate}
                  className="mt-3 w-full rounded-lg bg-blue-600 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
                >
                  Install & Restart Now
                </button>
              )}
            </div>
          )}

          {!updateStatus.checking && !updateStatus.available && !updateStatus.error && updateStatus.version === '' && (
             <p className="mt-2 text-[10px] text-slate-400">
               {localBarAuthority
                 ? 'Desktop updates use a signed offline package chosen by an administrator. Nothing is downloaded from a hosted release feed.'
                 : "Auto-updates run in the background. Use the button above to manually check if you're missing a version."}
             </p>
          )}

          {updateStatus.version && !updateStatus.available && !updateStatus.error && (
            <div className="mt-3 rounded-xl bg-green-50 border border-green-200 p-3 text-xs text-green-700">
              ✓ This computer is running the latest verified version.
            </div>
          )}
        </div>

        <div className="mt-5 text-center">
          <button
            type="button"
              onClick={() => void handleBackToWelcome()}
              disabled={switchingWorkspace}
            className="text-xs text-slate-400 underline hover:text-slate-600"
          >
            {switchingWorkspace ? 'Returning to business selection…' : '← Back to Welcome'}
          </button>
        </div>
      </div>
    </div>
  )
}
