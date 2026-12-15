import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'

type Data = Record<string, unknown>
type CloudRecoveryBridge = {
  adminCloudRecoveryStatus?: (jwt?: string | null) => Promise<unknown>
  adminCloudRecoveryLink?: (jwt: string) => Promise<unknown>
  adminCloudRecoveryUpload?: (jwt: string, requestId: string) => Promise<unknown>
}
type RecoveryAuthSession = { accessToken: string; email: string; userId: string }
function record(value: unknown): Data { return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {} }
function unwrap(value: unknown, key: string): Data { const data = record(value); return record(data[key] ?? record(data.data)[key]) }
function validCloudRecoveryStatus(value: Data, identity: ReturnType<typeof profileKey>): boolean {
  const businessId = identity ? String(identity.authority.business_id ?? identity.authority.lodge_id ?? '') : ''
  const authorityId = identity ? String(identity.authority.authority_id ?? '') : ''
  const epoch = identity ? Number(identity.authority.authority_epoch) : NaN
  if (value.business_id !== businessId || value.separate_from_reporting !== true || typeof value.reason !== 'string' || !value.reason.trim()) return false
  if (value.status === 'disabled') return value.enabled === false
    && value.owner_link === 'not_configured' && value.automatic_backup === 'not_configured'
    && value.last_recoverable_at === null && value.last_acknowledged_at === null
    && value.pending_packages === null && value.restore_available === false
  if (value.authority_id !== authorityId || value.authority_epoch !== epoch
    || !['unprotected', 'protected', 'stale'].includes(String(value.status))
    || !['not_configured', 'verified'].includes(String(value.owner_link))
    || !['not_configured', 'enabled'].includes(String(value.automatic_backup))
    || typeof value.enabled !== 'boolean' || typeof value.restore_available !== 'boolean'
    || !(value.pending_packages === null || Number.isSafeInteger(value.pending_packages) && Number(value.pending_packages) >= 0)) return false
  const validTime = (time: unknown) => time === null || (typeof time === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(time) && Number.isFinite(Date.parse(time)))
  if (!validTime(value.last_recoverable_at) || !validTime(value.last_acknowledged_at)
    || !(value.last_error === null || typeof value.last_error === 'string')) return false
  return value.status !== 'protected' || (value.enabled === true && value.owner_link === 'verified'
    && typeof value.last_recoverable_at === 'string' && value.restore_available === true)
}
function profileKey(profile: Data): { key: string; scopeKey: string; authority: Data; staffId: string } | null {
  const adapter = record(profile.adapter)
  const authority = record(adapter.authority)
  const staff = record(record(profile.session).staff)
  const authorityId = typeof authority.authority_id === 'string' ? authority.authority_id : ''
  const epoch = Number(authority.authority_epoch)
  const staffId = String(staff.staff_id ?? staff.id ?? '')
  const businessId = String(authority.business_id ?? authority.lodge_id ?? '')
  const outletId = String(authority.active_outlet_id ?? record(profile.session).outlet_id ?? '')
  if (!authorityId || !Number.isSafeInteger(epoch) || !staffId) return null
  return { key: `bar-local-recovery-job:${authorityId}:${epoch}:${staffId}`, scopeKey: [authorityId, epoch, businessId, outletId, staffId].join(':'), authority, staffId }
}
function replacementAuthority(identity: ReturnType<typeof profileKey>): { authorityId: string; epoch: number; businessId: string } | null {
  if (!identity) return null
  const authorityId = String(identity.authority.authority_id ?? '')
  const epoch = Number(identity.authority.authority_epoch)
  const businessId = String(identity.authority.business_id ?? identity.authority.lodge_id ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(authorityId) || !Number.isSafeInteger(epoch) || epoch < 1
    || !/^[0-9a-f-]{36}$/i.test(businessId)) return null
  return { authorityId, epoch, businessId }
}
function messageOf(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : ''
  return message.replace(/^BarLocalAdapterError:\s*/i, '').slice(0, 300) || fallback
}
function localDate(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Not confirmed'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}
function elapsedHours(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'Elapsed time not confirmed'
  const totalHours = Math.floor(value)
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return days ? `${days}d ${hours}h old` : `${hours}h old`
}
function elapsedSince(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return 'Elapsed time not confirmed'
  const elapsed = Date.now() - Date.parse(value)
  if (!Number.isFinite(elapsed) || elapsed < 0) return 'This PC clock is before the recorded time'
  const minutes = Math.floor(elapsed / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const remainder = minutes % 60
  return days ? `${days}d ${hours}h ago (PC clock)` : hours ? `${hours}h ${remainder}m ago (PC clock)` : `${remainder}m ago (PC clock)`
}
function identity(value: unknown): string { return typeof value === 'string' && /^\d{1,30}$/.test(value) ? value : '' }
function resolveLocalTargetTime(value: string): string {
  const parsed = new Date(value)
  if (!value || !Number.isFinite(parsed.getTime())) throw new Error('Choose a valid local date and time.')
  const pad = (part: number) => String(part).padStart(2, '0')
  const localValue = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
  if (localValue !== value) throw new Error('That local time is not valid in the selected timezone. Choose another time.')
  return parsed.toISOString()
}

/** Owner-only controls; the service independently enforces capability and write authority. */
export default function BarRecoveryPanel({
  blocked,
  statusSnapshot,
  statusState,
  backupSnapshot,
  backupState,
  onRefresh,
  onJobComplete
}: {
  blocked: boolean
  statusSnapshot: Data
  statusState: 'loading' | 'verified' | 'unavailable'
  backupSnapshot: Data
  backupState: 'loading' | 'verified' | 'unavailable'
  onRefresh: () => void
  onJobComplete: () => void
}) {
  const status = statusSnapshot
  const [job, setJob] = useState<Data>({})
  const [reason, setReason] = useState('')
  const [base, setBase] = useState('')
  const [target, setTarget] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedJob, setSavedJob] = useState('')
  const [pending, setPending] = useState(false)
  const [scopeFingerprint, setScopeFingerprint] = useState('')
  const [replacementIdentity, setReplacementIdentity] = useState<ReturnType<typeof replacementAuthority>>(null)
  const [cloudRecoveryState, setCloudRecoveryState] = useState<'loading'|'verified'|'signed_out'|'unavailable'>('loading')
  const [cloudRecovery, setCloudRecovery] = useState<Data>({})
  const [cloudRecoveryError, setCloudRecoveryError] = useState('')
  const [recoveryAuthConfig, setRecoveryAuthConfig] = useState<Data>({})
  const [cloudUploadBusy, setCloudUploadBusy] = useState(false)
  const [cloudUploadError, setCloudUploadError] = useState('')
  const [cloudUploadMessage, setCloudUploadMessage] = useState('')
  const [recoveryAuthClient, setRecoveryAuthClient] = useState<ReturnType<typeof createClient> | null>(null)
  const [recoveryAuthSession, setRecoveryAuthSession] = useState<RecoveryAuthSession | null>(null)
  const [recoveryEmail, setRecoveryEmail] = useState('')
  const [recoveryPassword, setRecoveryPassword] = useState('')
  const [recoveryEmailCode, setRecoveryEmailCode] = useState('')
  const [recoveryAuthBusy, setRecoveryAuthBusy] = useState(false)
  const [recoveryAuthMessage, setRecoveryAuthMessage] = useState('')
  const [recoveryAuthError, setRecoveryAuthError] = useState('')
  const [recoveryOperationsKey, setRecoveryOperationsKey] = useState('')
  const [recoveryOperationsFile, setRecoveryOperationsFile] = useState<Data>({})
  const [offlineRecoveryMode, setOfflineRecoveryMode] = useState(false)
  const [offlineCandidateId, setOfflineCandidateId] = useState('')
  const [offlineKeyBundle, setOfflineKeyBundle] = useState<Data|null>(null)
  const [offlineKeyBundleName, setOfflineKeyBundleName] = useState('')
  const [offlineKeyPassphrase, setOfflineKeyPassphrase] = useState('')
  const cloudRecoveryRequest = useRef(0)

  useEffect(() => {
    let active = true
    void window.api.barLocal.getStatus().then((value: unknown) => {
      if (!active) return
      const identity = profileKey(record(value))
      if (!identity) { setReplacementIdentity(null); setError('Sign in to the local Bar before managing recovery.'); return }
      setReplacementIdentity(replacementAuthority(identity))
      setSavedJob(identity.key)
      setScopeFingerprint(identity.scopeKey)
    }).catch((cause: unknown) => { if (active) { setReplacementIdentity(null); setError(`The signed-in Bar scope could not be verified. ${messageOf(cause, '')}`.trim()) } })
    return () => { active = false }
  }, [])

  const refreshCloudRecovery = useCallback(async () => {
    const requestId = ++cloudRecoveryRequest.current
    const expectedScope = scopeFingerprint
    if (!expectedScope) {
      setCloudRecoveryState('unavailable')
      setCloudRecoveryError('Sign in to the local Bar so the service can verify this business and operator.')
      return
    }
    setCloudRecoveryState('loading')
    setCloudRecoveryError('')
    try {
      const readCurrentIdentity = async () => {
        const currentProfile = record(await window.api.barLocal.getStatus())
        const currentIdentity = profileKey(currentProfile)
        if (!currentIdentity || currentIdentity.scopeKey !== expectedScope) {
          throw new Error('The active Bar, outlet or operator changed. Cloud recovery status was not applied to this screen.')
        }
        return currentIdentity
      }
      await readCurrentIdentity()
      if (requestId !== cloudRecoveryRequest.current) return
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.adminCloudRecoveryStatus !== 'function') throw new Error('This app build does not expose the separate Supabase recovery status route yet.')
      const configResponse = record(await api.adminCloudRecoveryStatus(null))
      if (requestId !== cloudRecoveryRequest.current) return
      const configIdentity = await readCurrentIdentity()
      if (requestId !== cloudRecoveryRequest.current) return
      const authConfig = record(configResponse.recovery_auth)
      if (configResponse.ok !== true) throw new Error('The local recovery configuration could not be verified.')
      if (authConfig.configured === true) {
        const origin = typeof authConfig.project_origin === 'string' ? authConfig.project_origin : ''
        const publishableKey = typeof authConfig.publishable_key === 'string' ? authConfig.publishable_key : ''
        const parsed = (() => { try { return new URL(origin) } catch { return null } })()
        if (!parsed || parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)
          || parsed.origin !== origin || publishableKey.length < 20 || publishableKey.length > 512 || /\s/.test(publishableKey)) {
          throw new Error('The dedicated recovery account configuration is incomplete or not a trusted Supabase project origin.')
        }
        setRecoveryAuthConfig({
          configured: true,
          project_origin: origin,
          owner_link_available: authConfig.owner_link_available === true,
          owner_link_reason: typeof authConfig.owner_link_reason === 'string' ? authConfig.owner_link_reason : '',
          upload_available: authConfig.upload_available === true,
          upload_reason: typeof authConfig.upload_reason === 'string' ? authConfig.upload_reason : ''
        })
        setRecoveryAuthClient(createClient(origin, publishableKey, {
          auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
        }))
      } else {
        setRecoveryAuthConfig(authConfig)
        setRecoveryAuthClient(null)
      }
      if (recoveryAuthSession) {
        const response = record(await api.adminCloudRecoveryStatus(recoveryAuthSession.accessToken))
        if (requestId !== cloudRecoveryRequest.current) return
        const latestIdentity = await readCurrentIdentity()
        const body = record(response.cloud_recovery ?? record(response.data).cloud_recovery)
        if (response.ok !== true || !validCloudRecoveryStatus(body, latestIdentity)) {
          throw new Error('The authenticated recovery receiver returned incomplete or mismatched evidence. Protection cannot be confirmed for this Bar.')
        }
        if (requestId !== cloudRecoveryRequest.current) return
        setCloudRecovery(body)
        setCloudRecoveryState('verified')
      } else {
        const body = record(configResponse.cloud_recovery ?? record(configResponse.data).cloud_recovery)
        if (configResponse.ok === true && body.status === 'disabled' && validCloudRecoveryStatus(body, configIdentity)) {
          setCloudRecovery(body)
          setCloudRecoveryState('verified')
        } else {
          setCloudRecovery({})
          setCloudRecoveryState(authConfig.configured === true ? 'signed_out' : 'unavailable')
          setCloudRecoveryError(typeof authConfig.reason === 'string' ? authConfig.reason : 'Sign in to the verified recovery account to check cloud protection.')
        }
      }
    } catch (cause) {
      if (requestId !== cloudRecoveryRequest.current) return
      setCloudRecovery({})
      setCloudRecoveryError(messageOf(cause, 'The cloud-recovery status could not be verified.'))
      setCloudRecoveryState('unavailable')
    }
  }, [scopeFingerprint, recoveryAuthSession])

  useEffect(() => { void refreshCloudRecovery() }, [refreshCloudRecovery])

  const requireRecoveryAuthClient = () => {
    if (!recoveryAuthClient || recoveryAuthConfig.configured !== true) {
      throw new Error('The separate cloud-recovery account service is not configured for this Bar.')
    }
    const email = recoveryEmail.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new Error('Enter the email address for the recovery account.')
    }
    return { client: recoveryAuthClient, email }
  }

  const acceptRecoveryAuthSession = (sessionValue: unknown, userValue: unknown) => {
    const session = record(sessionValue)
    const user = record(userValue)
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : ''
    const userId = typeof user.id === 'string' ? user.id : ''
    if (typeof session.access_token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(session.access_token)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      throw new Error('The recovery account did not return a valid sign-in session.')
    }
    if (!email || user.email_confirmed_at == null) {
      throw new Error('Verify the recovery account email before continuing. Use the email code below, or resend the verification email.')
    }
    setRecoveryAuthSession({ accessToken: session.access_token, email, userId })
    setRecoveryAuthMessage(`Signed in to the verified recovery account ${email}. This account is separate from local Bar staff sign-in.`)
    setRecoveryEmailCode('')
    setRecoveryPassword('')
    setRecoveryAuthError('')
  }

  const createRecoveryAccount = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const { client, email } = requireRecoveryAuthClient()
      if (recoveryPassword.length < 12 || recoveryPassword.length > 128) throw new Error('Use a recovery-account password between 12 and 128 characters.')
      const { data, error } = await client.auth.signUp({ email, password: recoveryPassword })
      if (error) throw new Error(error.message)
      if (data.session) acceptRecoveryAuthSession(data.session, data.user)
      else {
        setRecoveryAuthMessage('Check the recovery account email for a verification code. Email entry alone does not verify the account or link it to this Bar.')
        setRecoveryPassword('')
      }
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be created.')) }
    finally { setRecoveryAuthBusy(false) }
  }

  const signInRecoveryAccount = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const { client, email } = requireRecoveryAuthClient()
      if (recoveryPassword.length < 1 || recoveryPassword.length > 128) throw new Error('Enter the recovery-account password.')
      const { data, error } = await client.auth.signInWithPassword({ email, password: recoveryPassword })
      if (error) throw new Error(error.message)
      acceptRecoveryAuthSession(data.session, data.user)
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be verified.')) }
    finally { setRecoveryPassword(''); setRecoveryAuthBusy(false) }
  }

  const verifyRecoveryEmail = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const { client, email } = requireRecoveryAuthClient()
      const code = recoveryEmailCode.trim()
      if (!/^\d{6,10}$/.test(code)) throw new Error('Enter the verification code from the recovery account email.')
      const { data, error } = await client.auth.verifyOtp({ email, token: code, type: 'signup' })
      if (error) throw new Error(error.message)
      acceptRecoveryAuthSession(data.session, data.user)
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account email could not be verified.')) }
    finally { setRecoveryAuthBusy(false) }
  }

  const resendRecoveryVerification = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const { client, email } = requireRecoveryAuthClient()
      const { error } = await client.auth.resend({ type: 'signup', email })
      if (error) throw new Error(error.message)
      setRecoveryAuthMessage('A recovery-account verification email was requested. Check the inbox and enter its code here.')
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The verification email could not be resent.')) }
    finally { setRecoveryAuthBusy(false) }
  }

  const signOutRecoveryAccount = () => {
    setRecoveryAuthSession(null)
    setCloudRecovery({})
    setCloudRecoveryState('signed_out')
    setCloudRecoveryError('Sign in to the verified recovery account to check protection for this Bar.')
    setCloudUploadError('')
    setCloudUploadMessage('')
    setRecoveryAuthMessage('')
    setRecoveryAuthError('')
    void recoveryAuthClient?.auth.signOut({ scope: 'local' }).catch(() => {})
  }

  const linkRecoveryAccountToBar = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      if (!recoveryAuthSession || recoveryAuthConfig.owner_link_available !== true) {
        throw new Error(typeof recoveryAuthConfig.owner_link_reason === 'string' && recoveryAuthConfig.owner_link_reason
          ? recoveryAuthConfig.owner_link_reason
          : 'The protected local authority signer is not available for this Bar.')
      }
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.adminCloudRecoveryLink !== 'function') throw new Error('This app build does not expose the protected owner-link route.')
      const currentProfile = record(await window.api.barLocal.getStatus())
      const currentIdentity = profileKey(currentProfile)
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed. Owner linking was not started.')
      }
      const response = record(await api.adminCloudRecoveryLink(recoveryAuthSession.accessToken))
      const latestProfile = record(await window.api.barLocal.getStatus())
      const latestIdentity = profileKey(latestProfile)
      if (!latestIdentity || latestIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed before owner-link evidence returned. Refresh the correct Bar before continuing.')
      }
      const ownerLink = record(response.owner_link ?? record(response.data).owner_link)
      const authorityId = String(latestIdentity.authority.authority_id ?? '')
      const businessId = String(latestIdentity.authority.business_id ?? latestIdentity.authority.lodge_id ?? '')
      const epoch = Number(latestIdentity.authority.authority_epoch)
      if (response.ok !== true || ownerLink.status !== 'verified' || ownerLink.business_id !== businessId
        || ownerLink.authority_id !== authorityId || ownerLink.authority_epoch !== epoch
        || ownerLink.auth_user_id !== recoveryAuthSession.userId || ownerLink.local_owner_staff_id !== latestIdentity.staffId
        || ownerLink.auth_email_verified !== true || typeof ownerLink.binding_id !== 'string'
        || !/^[0-9a-f-]{36}$/i.test(ownerLink.binding_id)
        || typeof ownerLink.verified_at !== 'string' || !Number.isFinite(Date.parse(ownerLink.verified_at))) {
        throw new Error('The recovery service did not confirm this verified account against the active local Bar owner and authority.')
      }
      setRecoveryAuthMessage('The verified recovery account is linked to this local Bar owner. Refreshing the server-confirmed recovery status…')
      await refreshCloudRecovery()
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be linked to this Bar.')) }
    finally { setRecoveryAuthBusy(false) }
  }

  const uploadCloudRecoveryNow = async () => {
    if (!recoveryAuthSession || recoveryAuthConfig.upload_available !== true || !scopeFingerprint) return
    setCloudUploadBusy(true); setCloudUploadError(''); setCloudUploadMessage('')
    const storageKey = `bar-local-cloud-recovery-upload:v1:${scopeFingerprint}:${recoveryAuthSession.userId}`
    try {
      const currentProfile = record(await window.api.barLocal.getStatus())
      const currentIdentity = profileKey(currentProfile)
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed. No cloud recovery upload was started.')
      }
      let requestId = localStorage.getItem(storageKey) || ''
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        requestId = window.crypto.randomUUID()
        localStorage.setItem(storageKey, requestId)
      }
      setCloudUploadMessage('Creating or resuming the same encrypted recovery package. Local trading remains available.')
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.adminCloudRecoveryUpload !== 'function') throw new Error('This app build does not expose the protected cloud recovery upload route.')
      const response = record(await api.adminCloudRecoveryUpload(recoveryAuthSession.accessToken, requestId))
      const acknowledgement = record(response.acknowledgement ?? record(response.data).acknowledgement)
      const status = record(response.cloud_recovery ?? record(response.data).cloud_recovery)
      const latestProfile = record(await window.api.barLocal.getStatus())
      const latestIdentity = profileKey(latestProfile)
      if (!latestIdentity || latestIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar changed before the cloud receipt returned. Keep this request ID and refresh the correct Bar status.')
      }
      if (response.ok !== true || acknowledgement.status !== 'acknowledged' || acknowledgement.package_id !== requestId
        || !validCloudRecoveryStatus(status, latestIdentity)
        || status.owner_link !== 'verified'
        || status.last_recoverable_at !== acknowledgement.recoverable_at
        || typeof status.last_acknowledged_at !== 'string' || status.restore_available !== true) {
        throw new Error('The server did not confirm the exact uploaded package and recoverable time. Keep this request ID and retry or refresh status.')
      }
      localStorage.removeItem(storageKey)
      setCloudRecovery(status)
      setCloudRecoveryState('verified')
      setCloudUploadMessage(`Cloud recovery confirmed through ${localDate(String(status.last_recoverable_at))}.`)
    } catch (cause) {
      setCloudUploadError(messageOf(cause, 'Cloud recovery could not be confirmed. Keep this request and retry the same package.'))
    } finally { setCloudUploadBusy(false) }
  }

  // A saved operation is status-checked only. An interrupted request is never
  // automatically re-dispatched from this screen.
  useEffect(() => {
    let stopped = false
    const poll = async () => {
      if (!savedJob) return
      let saved: Data
      try {
        const currentProfile = record(await window.api.barLocal.getStatus())
        const currentIdentity = profileKey(currentProfile)
        if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint || currentIdentity.key !== savedJob) {
          setReplacementIdentity(null)
          setError('The active Bar, outlet or operator changed. Saved recovery work is preserved and has not been queried or repeated.')
          return
        }
        setReplacementIdentity(replacementAuthority(currentIdentity))
        const encoded = localStorage.getItem(savedJob)
        if (!encoded) { setPending(false); return }
        saved = record(JSON.parse(encoded))
        if (typeof saved.scope_fingerprint === 'string' && saved.scope_fingerprint !== currentIdentity.scopeKey) {
          setError('This saved recovery request belongs to another local scope. Preserve it and ask the owner to reconcile it before proceeding.')
          return
        }
        const request = record(saved.request)
        const requestId = typeof request.request_id === 'string' ? request.request_id : ''
        if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error('The saved recovery operation ID is invalid. Preserve the record and contact support.')
        setPending(true)
        const result = unwrap(await window.api.barLocal.adminRecoveryJob(requestId), 'job')
        if (stopped) return
        if (typeof result.state === 'string') {
          setJob(result)
          if (['complete', 'failed', 'interrupted'].includes(result.state)) {
            localStorage.removeItem(savedJob)
            setPending(false)
            onJobComplete()
          }
        } else {
          setError('A saved recovery request has no confirmed job status yet. Keep its operation ID; do not create another backup or drill until this one is resolved.')
        }
      } catch (cause) {
        if (!stopped) setError(`The saved recovery request is unresolved. Its status could not be confirmed; do not repeat it. ${messageOf(cause, '')}`.trim())
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), 10000)
    return () => { stopped = true; clearInterval(timer) }
  }, [savedJob, scopeFingerprint, onJobComplete])

  const act = async (kind: 'base' | 'drill' | 'keys' | 'copy') => {
    setBusy(true); setError('')
    try {
      if (reason.trim().length < 8) throw new Error('Enter a reason of at least eight characters.')
      if (kind === 'keys') {
        const result = record(await window.api.barLocal.adminExportRecoveryKeys({ confirm: 'EXPORT_RECOVERY_KEYS', reason: reason.trim(), passphrase }))
        setJob({ state: result.cancelled ? 'cancelled' : 'keys saved', result })
        return
      }
      if (!savedJob) throw new Error('Wait for the signed-in authority to load.')
      const currentIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!currentIdentity || currentIdentity.key !== savedJob || currentIdentity.scopeKey !== scopeFingerprint) {
        setReplacementIdentity(null)
        throw new Error('The active Bar, outlet or operator changed. Refresh this page before starting a recovery action.')
      }
      if (localStorage.getItem(savedJob)) throw new Error('A recovery request is still unresolved. Refresh its status before starting another.')
      const targetTime = kind === 'drill' ? resolveLocalTargetTime(target) : null
      if (kind === 'drill' && !base) throw new Error('Choose an authenticated recovery base.')
      const request_id = crypto.randomUUID()
      const request = {
        request_id,
        reason: reason.trim(),
        confirm: kind === 'base' ? 'CREATE_RECOVERY_BASE' : kind === 'copy' ? 'COPY_RECOVERY_SET' : 'VERIFY_RECOVERY_POINT',
        ...(kind === 'drill' ? { base_id: base, target_time: targetTime } : {})
      }
      localStorage.setItem(savedJob, JSON.stringify({ kind, request, scope_fingerprint: scopeFingerprint }))
      setPending(true)
      const result = kind === 'base' ? await window.api.barLocal.adminCreateRecoveryBase(request)
        : kind === 'copy' ? await window.api.barLocal.adminCopyRecoverySet(request)
          : await window.api.barLocal.adminVerifyRecoveryPoint(request)
      setJob(unwrap(result, 'result'))
    } catch (cause) {
      // The exact request is retained after an uncertain reply; never generate
      // another ID or replay a destructive operation from a generic retry.
      setError(messageOf(cause, 'Recovery request could not be confirmed. Check the saved operation status before acting again.'))
    } finally {
      setBusy(false)
      if (kind === 'keys') setPassphrase('')
    }
  }

  const exportTillJournal = async () => {
    setBusy(true); setError('')
    try {
      if (!scopeFingerprint) throw new Error('Wait for the signed-in Bar and operator scope to load.')
      if (reason.trim().length < 8) throw new Error('Enter a reason of at least eight characters.')
      const currentIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) throw new Error('The active Bar, outlet or operator changed. Refresh before exporting.')
      const result = record(await window.api.barLocal.adminExportDeviceJournal({ reason: reason.trim() }))
      if (result.canceled === true) return
      if (result.saved !== true || !result.sequence || typeof result.sequence !== 'object') throw new Error('The signed till-journal export was not confirmed. Keep the original journal unchanged.')
      setJob({ state: 'signed till journal saved', result })
    } catch (cause) {
      setError(messageOf(cause, 'The signed till-journal export could not be confirmed.'))
    } finally { setBusy(false) }
  }

  const exportRecoveryOperations = async () => {
    setBusy(true); setError(''); setRecoveryOperationsKey(''); setRecoveryOperationsFile({})
    try {
      if (!scopeFingerprint) throw new Error('Wait for the signed-in Bar and operator scope to load.')
      if (reason.trim().length < 8) throw new Error('Enter a reason of at least eight characters.')
      const currentIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) throw new Error('The active Bar, outlet or operator changed. Refresh before exporting.')
      const result = record(await window.api.barLocal.adminExportRecoveryOperations({
        reason: reason.trim(),
        ...(offlineRecoveryMode ? {
          offline_mode: true,
          candidate_id: offlineCandidateId.trim(),
          recovery_key_bundle: offlineKeyBundle,
          passphrase: offlineKeyPassphrase
        } : {})
      }))
      if (result.canceled === true) return
      if (result.saved !== true || !result.sequence || typeof result.sequence !== 'object'
        || typeof result.recovery_key !== 'string' || !/^[0-9a-f]{64}$/.test(result.recovery_key)) {
        throw new Error('The encrypted recovery package was not confirmed. Keep the original protected journal unchanged.')
      }
      setRecoveryOperationsFile({ file_name: result.file_name, device_id: result.device_id, sequence: result.sequence, offline: result.offline === true })
      setRecoveryOperationsKey(result.recovery_key)
    } catch (cause) {
      setError(messageOf(cause, 'The encrypted recovery package could not be confirmed.'))
    } finally {
      setOfflineKeyPassphrase('')
      setOfflineKeyBundle(null)
      setOfflineKeyBundleName('')
      setBusy(false)
    }
  }

  const readState = statusState
  const packages = readState === 'verified' && Array.isArray(status.packages) ? status.packages.map(record) : []
  const archive = record(status.archive)
  const backupSchedule = record(backupSnapshot.schedule)
  const copyPackages = Array.isArray(backupSnapshot.copy_packages) ? backupSnapshot.copy_packages : null
  const latestCopy = copyPackages?.length ? record(copyPackages[0]) : {}
  const copyDestinationStatus = backupSnapshot.copy_destination_status
  const recoveryCopy = record(status.recovery_copy)
  const recoveryCopyState = typeof recoveryCopy.state === 'string' ? recoveryCopy.state : 'unknown'
  const restoreEvidenceStatus = status.restore_evidence_status
  const lastRestore = record(status.last_verified_restore)
  const currentSystemIdentifier = identity(status.current_system_identifier)
  const currentPostgresMajor = typeof status.current_postgres_major === 'string' ? status.current_postgres_major : ''
  const recoveryIdentityReady = Boolean(currentSystemIdentifier && currentPostgresMajor)
  const selectedBase = packages.find(item => item.id === base && item.authenticated === true)
  const selectedBaseMatchesCurrent = Boolean(recoveryIdentityReady && selectedBase
    && selectedBase.database_matches_current === true
    && identity(selectedBase.system_identifier) === currentSystemIdentifier
    && String(selectedBase.postgres_major || '') === currentPostgresMajor)
  const lastRestoreMatchesCurrent = Boolean(recoveryIdentityReady
    && identity(lastRestore.system_identifier) === currentSystemIdentifier)
  const lastRestoreTransaction = typeof lastRestore.last_transaction === 'string'
    ? localDate(lastRestore.last_transaction)
    : 'Not reported by restore evidence'
  const backupHealth = ['healthy', 'stale', 'never', 'failed', 'schedule_missing', 'destination_unavailable'].includes(String(backupSchedule.health))
    ? String(backupSchedule.health).replaceAll('_', ' ')
    : 'not confirmed'
  const lastSuccessfulRun = backupSchedule.run_log_status === 'available'
    ? typeof backupSchedule.last_successful_run_at === 'string' ? localDate(backupSchedule.last_successful_run_at) : 'No success in available log tail'
    : 'Unknown (run log unavailable or not configured)'
  const archiveAge = elapsedSince(archive.last_archived_time)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local device time'
  const statusLabel = readState === 'loading' ? 'Checking' : readState === 'unavailable' ? 'Unavailable' : 'Status verified'
  const statusTone = readState === 'verified' ? 'bar-recovery-status--ok' : readState === 'unavailable' ? 'bar-recovery-status--error' : 'bar-recovery-status--pending'
  const savedJournalResult = record(job.result)
  const savedJournalSequence = record(savedJournalResult.sequence)

  return <section className="bar-recovery-surface" aria-label="Local encrypted recovery">
    <div className="bar-recovery-heading">
      <div><p className="bar-recovery-eyebrow">Database continuity</p><h2>Encrypted recovery</h2><p>Recovery readiness is independent of menu setup and local trading status.</p></div>
      <div className="bar-recovery-heading-actions">
        <span className={`bar-recovery-status ${statusTone}`} role="status">{statusLabel}</span>
      </div>
    </div>
    {error && <p role="alert" className="bar-recovery-alert">{error}</p>}
    {!recoveryIdentityReady && readState === 'verified' && <p role="status" className="bar-recovery-alert">The local recovery status did not provide the current PostgreSQL identity/version. Recovery drills remain disabled until the local service can confirm them.</p>}
    <div className="bar-recovery-summary">
      <div><span>Latest local backup</span><strong>{backupState === 'loading' ? 'Checking…' : backupState !== 'verified' ? 'Unknown' : localDate(backupSchedule.latest_backup_at)}</strong><small>{backupState === 'verified' ? `Schedule ${backupHealth} · last successful run ${lastSuccessfulRun} · package age ${elapsedHours(backupSchedule.latest_backup_age_hours)}.` : 'Backup status could not be verified.'}</small></div>
      <div><span>Separate copies</span><strong>{backupState !== 'verified' ? 'Snapshot copy unknown' : copyDestinationStatus === 'unavailable' ? 'Snapshot copy unavailable' : copyDestinationStatus === 'not_configured' ? 'Snapshot copy not configured' : copyDestinationStatus === 'available' ? `${copyPackages === null ? 'Snapshot list unavailable' : `${copyPackages.length} snapshots listed`}` : 'Snapshot copy unverified'} · {readState !== 'verified' || recoveryCopyState === 'unknown' ? 'recovery set unknown' : recoveryCopyState === 'available' ? 'recovery set present' : recoveryCopyState === 'incomplete' ? 'recovery set incomplete' : recoveryCopyState === 'none' ? 'no recovery set' : recoveryCopyState === 'not_configured' ? 'recovery destination not configured' : 'recovery destination unavailable'}</strong><small>{readState === 'verified' && recoveryCopyState === 'available' ? `${String(recoveryCopy.bases ?? '—')} base(s), ${String(recoveryCopy.wal_files ?? '—')} WAL file(s); ${String(recoveryCopy.files_present ?? '—')}/${String(recoveryCopy.files_expected ?? '—')} recorded files present.` : readState === 'verified' ? String(recoveryCopy.message || 'Recovery-set details were not reported.') : 'Recovery-set copy status could not be verified.'}</small></div>
      <div><span>Last isolated restore</span><strong>{readState !== 'verified' || restoreEvidenceStatus === 'unavailable' ? 'Unknown' : restoreEvidenceStatus === 'none' ? 'None recorded' : !recoveryIdentityReady ? 'Verified · cluster unknown' : lastRestoreMatchesCurrent ? lastRestore.cleanup_complete === true ? 'Verified · current cluster' : 'Verified · cleanup incomplete' : 'Verified · different cluster'}</strong><small>{readState === 'verified' && restoreEvidenceStatus === 'verified' ? `Completed ${localDate(lastRestore.completed_at)} · cluster ${identity(lastRestore.system_identifier) || 'unknown'}.` : 'A package listing is not restore evidence.'}</small></div>
      <div><span>Last verified recovery point</span><strong>{readState !== 'verified' || restoreEvidenceStatus === 'unavailable' ? 'Unknown' : restoreEvidenceStatus === 'none' ? 'None verified' : !lastRestoreMatchesCurrent ? `Other/unknown cluster · ${lastRestoreTransaction}` : lastRestoreTransaction}</strong><small>{readState === 'verified' && restoreEvidenceStatus === 'verified' ? `Isolated restore target ${localDate(lastRestore.requested_time)} · elapsed ${elapsedSince(lastRestore.last_transaction)} · WAL last observed ${localDate(archive.last_archived_time)} (${archiveAge}).` : 'WAL time alone does not confirm a recoverable point.'}</small></div>
    </div>
    <p className="bar-recovery-help">A listed package or WAL timestamp does not prove recovery. A successful isolated restore drill is required; it leaves the live database unchanged.</p>
    <div className="bar-recovery-actions" aria-label="Common recovery actions">
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || readState !== 'verified'} onClick={() => { setBusy(true); setError(''); void window.api.barLocal.adminChooseRecoveryDestination().then(() => onRefresh()).catch(cause => setError(messageOf(cause, 'The recovery destination could not be selected.'))).finally(() => setBusy(false)) }}>Choose separate recovery folder…</button>
      <button type="button" className="bar-recovery-button bar-recovery-button--primary" disabled={blocked || busy || pending || readState !== 'verified' || !recoveryIdentityReady} onClick={() => void act('base')}>Create encrypted recovery base</button>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || readState !== 'verified' || !status.copy_destination} onClick={() => void act('copy')}>Copy recovery set to second destination</button>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || !scopeFingerprint || reason.trim().length < 8} onClick={() => void exportTillJournal()}>Save signed till journal…</button>
      <button type="button" className="bar-recovery-button" disabled={busy || !scopeFingerprint || reason.trim().length < 8} onClick={() => void exportRecoveryOperations()}>Save encrypted recovery operations…</button>
    </div>
    <label className="bar-recovery-label">Reason for backup, copy, drill, key or till-journal export<input value={reason} onChange={event => setReason(event.target.value)} maxLength={500} autoComplete="off" /></label>
    <p className="bar-recovery-help">For online exports, the local service checks backup.manage authority. Offline export requires the separate owner recovery key and freezes this till until verified rejoin. The signed till journal contains redacted headers only. The encrypted recovery package is saved only to the selected file and never uploaded to cloud reporting. Separate-folder reachability is not physical separation evidence.</p>
    <details className="bar-recovery-details">
      <summary>Offline recovery export (host unavailable)</summary>
      <p className="bar-recovery-help">Use this only when the paired Bar service host is definitely unreachable. A permission refusal or uncertain response will not switch to offline mode. Saving an offline package freezes this till’s local operation creation until it rejoins a verified promoted replacement.</p>
      <label className="bar-recovery-label"><input type="checkbox" checked={offlineRecoveryMode} onChange={event => setOfflineRecoveryMode(event.target.checked)} /> I understand this package authorizes recovery and will freeze this till until safe rejoin.</label>
      {offlineRecoveryMode && <>
        <label className="bar-recovery-label">Replacement recovery candidate ID<input value={offlineCandidateId} onChange={event => setOfflineCandidateId(event.target.value)} autoComplete="off" spellCheck={false} /></label>
        <label className="bar-recovery-label">Owner recovery-key bundle JSON<input type="file" accept="application/json,.json" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          setOfflineKeyBundle(null); setOfflineKeyBundleName('')
          if (!file) return
          if (file.size > 64 * 1024) { setError('The selected owner recovery-key bundle is too large. Choose the original recovery-key JSON.'); return }
          void file.text().then(text => {
            const parsed: unknown = JSON.parse(text)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The selected file is not an owner recovery-key bundle.')
            setOfflineKeyBundle(parsed as Data); setOfflineKeyBundleName(file.name); setError('')
          }).catch(cause => setError(messageOf(cause, 'The owner recovery-key bundle could not be read.')))
        }} /></label>
        {offlineKeyBundleName && <p className="bar-recovery-help">Selected in memory: {offlineKeyBundleName}. The bundle and passphrase are cleared after the export attempt.</p>}
        <label className="bar-recovery-label">Recovery-key passphrase<input type="password" value={offlineKeyPassphrase} onChange={event => setOfflineKeyPassphrase(event.target.value)} autoComplete="new-password" /></label>
      </>}
    </details>
    {recoveryOperationsKey && <div className="bar-recovery-job" role="region" aria-label="One-time till recovery key">
      <strong>Encrypted recovery package saved{record(recoveryOperationsFile).offline === true ? ' · till frozen until verified rejoin' : ''}:</strong> {String(recoveryOperationsFile.file_name || '')} · till {String(recoveryOperationsFile.device_id || '')} · {String(record(recoveryOperationsFile.sequence).row_count ?? 0)} operation snapshots.
      <p className="mt-2">Record this one-time recovery key separately from the package. The package does not contain the key, and the key cannot be recovered after dismissal.</p>
      <output aria-label="One-time recovery key" className="mt-2 block select-all break-all font-mono">{recoveryOperationsKey}</output>
      <button type="button" className="bar-recovery-button mt-2" onClick={() => { setRecoveryOperationsKey(''); setRecoveryOperationsFile({}) }}>Dismiss and clear key</button>
      <p className="mt-2">Offline owner authorization also binds the full source-journal watermark and hash to the selected recovery candidate. The displayed sequence counts the package snapshots. Keep the original till and protected profile unchanged until the replacement confirms reconciliation.</p>
    </div>}
    <section className="bar-recovery-details bar-recovery-cloud" aria-labelledby="bar-cloud-recovery-title">
      <div className="bar-recovery-actions"><div><h3 id="bar-cloud-recovery-title">Cloud disaster recovery</h3><p className="bar-recovery-help">Separate from cloud reporting: a reporting upload is not a database backup or restore point.</p></div>
        <button type="button" className="bar-recovery-button" onClick={() => void refreshCloudRecovery()} disabled={!scopeFingerprint || cloudRecoveryState === 'loading'}>{cloudRecoveryState === 'loading' ? 'Checking…' : 'Refresh cloud status'}</button>
      </div>
      <p className="bar-recovery-help">Cloud recovery uses a separate verified account and is independent of local Bar staff sign-in, trading, and reporting uploads. Creating an account does not link it to this Bar; a signed authority proof is required as well.</p>
      {cloudRecoveryState === 'loading' && <p role="status" className="bar-recovery-help">Checking the authenticated cloud-recovery status…</p>}
      {cloudRecoveryState === 'unavailable' && <p role="alert" className="bar-recovery-alert">Cloud-recovery status is unavailable; protection cannot be confirmed. {cloudRecoveryError}</p>}
      {cloudRecoveryState === 'signed_out' && recoveryAuthConfig.configured === true && <>
        <p role="status" className="bar-recovery-pending">{cloudRecoveryError || 'Sign in to a verified recovery account to check its status for this Bar.'}</p>
        <div className="bar-recovery-grid">
          <label className="bar-recovery-label">Recovery account email<input type="email" autoComplete="email" value={recoveryEmail} onChange={event => setRecoveryEmail(event.target.value)} disabled={blocked || recoveryAuthBusy} /></label>
          <label className="bar-recovery-label">Recovery account password<input type="password" autoComplete="current-password" value={recoveryPassword} onChange={event => setRecoveryPassword(event.target.value)} disabled={blocked || recoveryAuthBusy} /></label>
        </div>
        <div className="bar-recovery-actions">
          <button type="button" className="bar-recovery-button" onClick={() => void signInRecoveryAccount()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Signing in…' : 'Sign in to recovery account'}</button>
          <button type="button" className="bar-recovery-button" onClick={() => void createRecoveryAccount()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Creating…' : 'Create recovery account'}</button>
        </div>
        <div className="bar-recovery-grid">
          <label className="bar-recovery-label">Email verification code<input inputMode="numeric" autoComplete="one-time-code" value={recoveryEmailCode} onChange={event => setRecoveryEmailCode(event.target.value.replace(/\D/g, '').slice(0, 10))} disabled={blocked || recoveryAuthBusy} /></label>
          <div className="bar-recovery-actions">
            <button type="button" className="bar-recovery-button" onClick={() => void verifyRecoveryEmail()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Verifying…' : 'Verify email code'}</button>
            <button type="button" className="bar-recovery-button" onClick={() => void resendRecoveryVerification()} disabled={blocked || recoveryAuthBusy}>Resend verification</button>
          </div>
        </div>
        <p className="bar-recovery-help">Use the email code sent by the recovery account service. Email entry alone does not prove mailbox access or authorize backup access. The recovery password and Auth token are kept only in this screen’s memory.</p>
        {recoveryAuthError && <p role="alert" className="bar-recovery-alert">{recoveryAuthError}</p>}
        {recoveryAuthMessage && <p role="status" className="bar-recovery-pending">{recoveryAuthMessage}</p>}
      </>}
      {recoveryAuthConfig.configured === false && <p role="status" className="bar-recovery-pending">{typeof recoveryAuthConfig.reason === 'string' ? recoveryAuthConfig.reason : 'The separate recovery account service is not configured.'} Local Bar trading remains independent.</p>}
      {recoveryAuthSession && <p className="bar-recovery-help">Recovery account: <strong>{recoveryAuthSession.email}</strong> <button type="button" className="bar-recovery-button" onClick={signOutRecoveryAccount} disabled={blocked || recoveryAuthBusy}>Sign out</button></p>}
      {recoveryAuthError && cloudRecoveryState !== 'signed_out' && <p role="alert" className="bar-recovery-alert">{recoveryAuthError}</p>}
      {recoveryAuthMessage && cloudRecoveryState !== 'signed_out' && <p role="status" className="bar-recovery-pending">{recoveryAuthMessage}</p>}
      {cloudRecoveryState === 'verified' && cloudRecovery.status === 'disabled' && <p role="status" className="bar-recovery-pending">Cloud recovery is not configured for this Bar. No owner account has been created or linked.</p>}
      {cloudRecoveryState === 'verified' && <>
        <div className="bar-recovery-list">
          <div><strong>Cloud recovery</strong><span>{cloudRecovery.status === 'protected' ? 'Protected' : cloudRecovery.status === 'stale' ? 'Out of date' : 'Not protected'}</span></div>
          <div><strong>Last recoverable cloud time</strong><span>{typeof cloudRecovery.last_recoverable_at === 'string' ? localDate(cloudRecovery.last_recoverable_at) : 'Not confirmed'}</span></div>
          <div><strong>Owner link</strong><span>{cloudRecovery.owner_link === 'verified' ? 'Linked to verified account' : 'Not configured'}</span></div>
          <div><strong>Automatic backup</strong><span>{cloudRecovery.automatic_backup === 'enabled' ? 'Enabled' : 'Not configured'}</span></div>
          <div><strong>Pending recovery packages</strong><span>{typeof cloudRecovery.pending_packages === 'number' ? String(cloudRecovery.pending_packages) : 'Unknown'}</span></div>
        </div>
        {typeof cloudRecovery.reason === 'string' && <p className="bar-recovery-help">{cloudRecovery.reason}</p>}
        {typeof cloudRecovery.last_error === 'string' && cloudRecovery.last_error && <p role="alert" className="bar-recovery-alert">Last cloud recovery error: {cloudRecovery.last_error}</p>}
        {cloudRecovery.owner_link === 'verified' && <div className="bar-recovery-pending">
          <p className="bar-recovery-help">When enabled, this owner action creates an encrypted recovery point from the current local base and verified WAL. It does not depend on reporting uploads or internet access for local trading.</p>
          <button type="button" className="bar-recovery-button" onClick={() => void uploadCloudRecoveryNow()}
            disabled={blocked || cloudUploadBusy || recoveryAuthBusy || recoveryAuthConfig.upload_available !== true || cloudRecoveryState !== 'verified'}>
            {cloudUploadBusy ? 'Uploading or resuming…' : 'Upload encrypted recovery point'}
          </button>
          {recoveryAuthConfig.upload_available !== true && <p className="bar-recovery-help">{recoveryAuthConfig.upload_reason || 'Automatic upload is unavailable until the protected signing provider and full local recovery inventory are provisioned.'}</p>}
          {cloudUploadMessage && <p role="status" className="bar-recovery-help">{cloudUploadMessage}</p>}
          {cloudUploadError && <p role="alert" className="bar-recovery-alert">{cloudUploadError} The retry keeps the same request ID; do not start a second package.</p>}
        </div>}
        {cloudRecovery.owner_link !== 'verified' && <div role="status" className="bar-recovery-pending">
          <strong>This recovery account is not linked to this Bar.</strong> No matching email or Auth sign-in is treated as a link. Linking requires the signed-in local Bar owner and a protected authority signature for this exact Bar.
          {recoveryAuthSession && <button type="button" className="bar-recovery-button mt-2" onClick={() => void linkRecoveryAccountToBar()} disabled={blocked || recoveryAuthBusy || recoveryAuthConfig.owner_link_available !== true}>
            {recoveryAuthBusy ? 'Checking owner link…' : 'Link verified account to this Bar'}
          </button>}
          {recoveryAuthConfig.owner_link_available !== true && <span className="block mt-1">{recoveryAuthConfig.owner_link_reason || 'The protected local authority-signing provider is not provisioned; linking is unavailable.'}</span>}
          <span className="block mt-1">Local trading and offline recovery remain independent.</span>
        </div>}
        <p className="bar-recovery-help">A protected status requires a confirmed cloud recovery receipt. Reporting uploads are not backups.</p>
      </>}
      <details className="bar-recovery-details">
        <summary>Restore an existing Bar from cloud recovery</summary>
        <p className="bar-recovery-help">To prepare a cloud restore on a blank computer, use <strong>Restore an existing Bar</strong> on Welcome before creating another business. That flow signs in to the verified recovery account, selects a signed point, checks its acknowledgement and Bar identity, and prepares the encrypted package with the separate recovery key for the existing isolated replacement import. This page cannot start or activate a replacement.</p>
        <ol className="bar-recovery-help bar-recovery-coverage">
          <li>Sign in to the verified recovery account that is linked to the Bar.</li>
          <li>Select a server-confirmed recovery point and confirm its recoverable time and exact Bar identity.</li>
          <li>Unlock the encrypted package with the recovery key kept separately from the backup.</li>
          <li>The current cloud-to-replacement path continues only when external files, till journals and pending till work are all verified empty. Points with non-empty or unknown artifact groups remain blocked until the importer can preserve and reconcile them.</li>
          <li>Restore only to the isolated candidate and verify the database base and WAL through the selected time.</li>
          <li>Keep the former host fenced, reconcile uncertain till operations, then re-pair devices before the replacement is authorized to write.</li>
        </ol>
        <p role="note" className="bar-recovery-pending">Cloud restore preparation is available from Welcome. Preparation does not activate a Bar; the old-host fence, final WAL barrier, operation reconciliation and safe till re-pair are still required. Local Bar trading and the off-computer recovery-kit path remain separate.</p>
      </details>
    </section>
    <p role="status" className="bar-recovery-pending"><strong>Replacement restore:</strong> A blank computer can start an isolated restore from Welcome/setup. This page does not authorize that restored copy to trade. Promotion still requires independently verifiable proof that the old host is fenced, bound to this Bar and the next authority epoch, plus reconciliation of uncertain till operations.</p>
    {pending && <p role="status" className="bar-recovery-pending">A recovery operation is saved and unresolved. This page checks its status without repeating it.</p>}
    {job.state && <p role="status" className="bar-recovery-job">Recovery job: {String(job.state)}{job.error ? ` — ${String(job.error)}` : ''}{savedJournalResult.verified === true ? ' — isolated restore verified; live database unchanged.' : ''}{Object.keys(savedJournalSequence).length > 0 ? ` · till ${String(savedJournalResult.device_id || '')} · sequence ${String(savedJournalSequence.first)}–${String(savedJournalSequence.last)} (${String(savedJournalSequence.row_count)} rows) · ${String(savedJournalResult.file_name || 'saved file')}` : ''}</p>}

    <details className="bar-recovery-details">
      <summary>Backup history and verification</summary>
      {readState !== 'verified' ? <p className="bar-recovery-help">Recovery-point history is unavailable until the authenticated status read succeeds.</p>
        : packages.length === 0 ? <p className="bar-recovery-help">No recovery points are recorded yet. Create a recovery base after backup storage is configured.</p>
          : <div className="bar-recovery-list">{packages.map((item, index) => {
            const matches = recoveryIdentityReady && item.database_matches_current === true && identity(item.system_identifier) === currentSystemIdentifier && String(item.postgres_major || '') === currentPostgresMajor
            return <div key={String(item.id || index)}><strong>{String(item.created_at || 'Date unavailable')}</strong><span>{item.authenticated === true ? 'Manifest authenticated' : 'Not authenticated'} · PostgreSQL {String(item.postgres_major || 'unknown')} · {item.system_identifier ? `cluster ${String(item.system_identifier)}` : 'cluster identity unavailable'} · {matches ? 'matches current Bar' : 'database or cluster identity not confirmed for this Bar'} · {String(item.bytes ?? '—')} bytes</span></div>
          })}</div>}
      {readState === 'verified' && <p className="bar-recovery-help">Recovery bases are separate from the encrypted backup packages shown in Local database backup. A base is not a verified restore point until a drill succeeds.</p>}
    </details>

    <details className="bar-recovery-details">
      <summary>Advanced recovery, WAL and point in time</summary>
      <p className="bar-recovery-help">An isolated verification restores to a temporary database and leaves the live Bar untouched. It does not replace a live database. Select the target time explicitly in {timezone}; the request is sent with an unambiguous UTC offset.</p>
      <div className="bar-recovery-grid">
        <label className="bar-recovery-label">Authenticated recovery base<select value={base} onChange={event => setBase(event.target.value)} disabled={readState !== 'verified' || !recoveryIdentityReady}><option value="">Choose a base for this Bar</option>{packages.filter(item => item.authenticated === true && typeof item.id === 'string').map(item => {
          const matches = recoveryIdentityReady && item.database_matches_current === true && identity(item.system_identifier) === currentSystemIdentifier && String(item.postgres_major || '') === currentPostgresMajor
          return <option key={String(item.id)} value={String(item.id)} disabled={!matches}>{String(item.created_at || 'Date unavailable')} · PostgreSQL {String(item.postgres_major || 'unknown')} · {matches ? 'same database and cluster' : 'different or unknown database/cluster identity'}</option>
        })}</select></label>
        <label className="bar-recovery-label">Target date and time<input type="datetime-local" value={target} onChange={event => setTarget(event.target.value)} /></label>
      </div>
      <p className="bar-recovery-help">Selected device timezone: {timezone}. The saved request stores the resolved UTC timestamp.</p>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || !base || !target || !selectedBaseMatchesCurrent || readState !== 'verified'} onClick={() => void act('drill')}>Verify isolated recovery to selected time</button>
    </details>

    <details className="bar-recovery-details">
      <summary>Recovery encryption keys</summary>
      <p className="bar-recovery-help">Export keys only to a protected location separate from the database and backup drive. The passphrase is kept only in memory for this action and cleared afterward.</p>
      <label className="bar-recovery-label">Recovery key passphrase (at least 12 characters)<input type="password" autoComplete="new-password" value={passphrase} onChange={event => setPassphrase(event.target.value)} /></label>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || passphrase.length < 12} onClick={() => void act('keys')}>Save encrypted recovery keys…</button>
    </details>

    <details className="bar-recovery-details">
      <summary>Replacement host coverage and known gaps</summary>
      <ul className="bar-recovery-help bar-recovery-coverage">
        <li><strong>Database and WAL:</strong> {readState !== 'verified' ? 'Status unknown.' : `${packages.length} authenticated recovery package(s); configured database ${String(status.database_name || 'name not supplied')}; PostgreSQL ${currentPostgresMajor || 'version unknown'}; current cluster ${currentSystemIdentifier || 'identity unknown'}; WAL archive ${archive.enabled === true ? 'enabled' : archive.enabled === false ? 'disabled' : 'not confirmed'}, last segment ${archiveAge}. The latest signed second-copy set lists ${String(recoveryCopy.wal_files ?? 'unknown')} WAL file(s). A gap-free chain is proven only by a successful point-in-time restore.`}</li>
        <li><strong>Recovery key:</strong> {readState !== 'verified' ? 'Status unknown.' : status.key_configured === true ? 'Backup key is configured on this host; an owner-held copy stored separately is not confirmed.' : status.key_configured === false ? 'Backup key is not configured on this host.' : 'Key configuration status is unknown.'}</li>
        <li><strong>Business and authority identity:</strong> {replacementIdentity ? `Current verified business ${replacementIdentity.businessId}; authority ${replacementIdentity.authorityId}, epoch ${replacementIdentity.epoch}.` : 'Current business and authority identity are not verified.'} Recovery bases are checked against the current PostgreSQL cluster identity and version, and the configured database name. The PostgreSQL system identifier identifies cluster lineage, not this service instance or physical host. This display does not fence a former host or re-pair a replacement.</li>
        <li><strong>Till journals and pending operations:</strong> Database-resident journals are present only to the extent that they are in the backed-up PostgreSQL database. Device-only till queues and protected local state are not included or confirmed here. Preserve each till and reconcile uncertain operation IDs before replacing the host.</li>
        <li><strong>External files and hardware:</strong> External assets and device files are not confirmed in this recovery set. The signed copy inventory records keys as excluded; a separate physical device is not proven by folder separation. Replacement-host/disk restore, measured recovery time and multi-PC reconnection remain unqualified.</li>
      </ul>
      <p className="bar-recovery-help"><strong>Preparation checklist for a replacement host</strong></p>
      <p className="bar-recovery-help">The existing Welcome/setup flow can stage an isolated restore, verify a signed old-host/storage fence and final WAL position, reconcile till and file evidence, replay exact saved operations, then request activation and re-pairing. The code remains fail-closed until the pinned fencing-provider key is configured and a valid proof for this Bar and next authority epoch is supplied; a manual checkbox or owner confirmation is not enough. Installed migrations and live/physical qualification remain pending.</p>
      <ol className="bar-recovery-help bar-recovery-coverage">
        <li>Keep the old host and its tills available. Before any replacement accepts writes, the old host must be powered off, its storage write access revoked, and it disconnected from the site network; a site infrastructure operator must provide independent proof bound to this Bar and the next authority epoch. This page cannot perform or verify that fence.</li>
        <li>Obtain the separately held recovery-key bundle and passphrase. A key configured on this host is not proof that a usable owner-held copy exists.</li>
        <li>Restore a matching database base and its required WAL to an isolated replacement environment. Confirm the database name, PostgreSQL version, cluster identity, authority identity and requested recovery time before considering cutover.</li>
        <li>Preserve every till's device-only queue, protected state and unresolved operation IDs. Reconcile uncertain operations before re-pairing devices or resuming trading.</li>
        <li>Inventory and restore any external assets or files separately. They are outside the recovery set shown here unless independently confirmed.</li>
        <li>Only after the old authority is fenced and the restored data and device journals are reconciled should the existing Welcome/setup activation route authorize the replacement writer. Reconnect each till to the verified replacement and inspect saved operations before trading; live and physical qualification are still pending.</li>
      </ol>
    </details>
  </section>
}
