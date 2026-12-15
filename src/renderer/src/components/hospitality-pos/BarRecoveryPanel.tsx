import { useCallback, useEffect, useRef, useState } from 'react'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'
import {
  RECOVERY_AUDIT_ACTION_META,
  RECOVERY_POLL_MAX_ATTEMPTS,
  createSubmissionLatch,
  decideSavedJobPoll,
  recoveryPollDelay,
  sameRecoveryScope,
  validateAuditReason
} from './barRecoveryAudit'
import { buildProtectionSnapshot } from './barRecoveryProtection'
import { classifyKeyCheckError, isValidKeyBundleShape, parseKeyCheckProof } from './barRecoveryKeyCheck'
import { buildIncidentGuidance } from './barRecoveryIncident'
import { paginateRecoveryTimeline, RECOVERY_TIMELINE_PAGE_SIZE } from './barRecoveryTimeline'

type Data = Record<string, unknown>
type CloudRecoveryBridge = {
  adminCloudRecoveryStatus?: () => Promise<unknown>
  adminCloudRecoveryStatusSavedSession?: () => Promise<unknown>
  adminCloudRecoveryLinkSavedSession?: () => Promise<unknown>
  adminCloudRecoveryRevokeSavedSession?: () => Promise<unknown>
  adminCloudRecoveryUploadSavedSession?: (requestId: string) => Promise<unknown>
  cloudRecoverySignIn?: (request: { email: string; password: string; expected_project_origin: string }) => Promise<unknown>
  cloudRecoverySignUp?: (request: { email: string; password: string; expected_project_origin: string }) => Promise<unknown>
  cloudRecoveryVerifyOtp?: (request: { email: string; token: string; expected_project_origin: string }) => Promise<unknown>
  cloudRecoveryResendVerification?: (request: { email: string; expected_project_origin: string }) => Promise<unknown>
  cloudRecoverySessionStatus?: () => Promise<unknown>
  cloudRecoverySignOut?: () => Promise<unknown>
  cloudRecoveryCheckpointSessionStatus?: () => Promise<unknown>
  cloudRecoveryEnableCheckpointSession?: () => Promise<unknown>
  cloudRecoveryDisableCheckpointSession?: () => Promise<unknown>
}
type RecoveryAuthSession = { email: string; userId: string }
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
  if (value.status !== 'protected') return true
  const recoverableAt = typeof value.last_recoverable_at === 'string' ? Date.parse(value.last_recoverable_at) : NaN
  const acknowledgedAt = typeof value.last_acknowledged_at === 'string' ? Date.parse(value.last_acknowledged_at) : NaN
  return value.enabled === true && value.owner_link === 'verified'
    && Number.isFinite(recoverableAt) && Number.isFinite(acknowledgedAt)
    && recoverableAt <= acknowledgedAt && value.restore_available === true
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
function cloudRecoveryCapabilityMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (/(?:no such route|(?:route|query).{0,80}(?:not registered|unregistered|not supported)|unknown query)/i.test(message)) {
    return 'This local Bar service does not expose cloud-recovery status. Protection is unverified; no cloud backup is assumed. Update the local Bar app and service together, then refresh.'
  }
  return messageOf(error, 'The cloud-recovery status could not be verified.')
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
  const [base, setBase] = useState('')
  const [target, setTarget] = useState('')
  const [passphrase, setPassphrase] = useState('')
  // RS07: after a key export saves, the check stays pending until the owner
  // reopens the saved file. Cancellation leaves it pending; only nonsecret
  // status (state + file name) is kept here, never bundle/passphrase content.
  const [keyCheckPending, setKeyCheckPending] = useState(false)
  const [keyCheckNotice, setKeyCheckNotice] = useState('')
  const [keyCheckFileName, setKeyCheckFileName] = useState('')
  // RS07 trusted check: the reopened encrypted bundle + passphrase live
  // only until the attempt finishes (then both are cleared). Verified
  // state holds ONLY the service's nonsecret proof + source file name.
  const [keyCheckBundle, setKeyCheckBundle] = useState<Data | null>(null)
  const [keyCheckPassphrase, setKeyCheckPassphrase] = useState('')
  const [keyCheckBusy, setKeyCheckBusy] = useState(false)
  const [keyCheckVerified, setKeyCheckVerified] = useState<{ checked_at: string; bundle_sha256: string; key_generation: string; wal_key_generation: string; business_id: string; authority_id: string; source: string } | null>(null)
  const [keyCheckOutcome, setKeyCheckOutcome] = useState<'pending' | 'mismatch' | 'failed'>('pending')
  // RS06: post-choice destination notice (volume free space from the service).
  const [destinationNotice, setDestinationNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedJob, setSavedJob] = useState('')
  const [pending, setPending] = useState(false)
  const [scopeFingerprint, setScopeFingerprint] = useState('')
  // RS01 controlled audit dialog: one discriminated action, an immutable
  // snapshot of its input captured at open, and an always-empty reason.
  // Escape/Cancel before the latch claims sends nothing.
  type RecoveryAuditAction = 'base' | 'copy' | 'drill' | 'keys' | 'till-journal' | 'recovery-operations'
  type AuditIntent = {
    action: RecoveryAuditAction
    key: string
    scopeKey: string
    actorLabel: string
    summary: string[]
    baseId?: string
    targetTimeIso?: string
    passphrase?: string
    offline?: { candidateId: string; keyBundle: unknown; passphrase: string; freshnessChallenge: unknown } | null
  }
  const [auditIntent, setAuditIntent] = useState<AuditIntent | null>(null)
  const [auditReason, setAuditReason] = useState('')
  const [auditError, setAuditError] = useState('')
  const [auditSubmitting, setAuditSubmitting] = useState(false)
  const auditTriggerRef = useRef<HTMLElement | null>(null)
  const auditReasonRef = useRef<HTMLTextAreaElement | null>(null)
  const submitLatchRef = useRef(createSubmissionLatch())
  const aliveRef = useRef(true)
  // RS02: bounded saved-job polling. The completion callback is kept in a
  // ref so a parent re-render cannot restart the poll loop/backoff.
  const [pollNonce, setPollNonce] = useState(0)
  const [pollExhausted, setPollExhausted] = useState(false)
  const onJobCompleteRef = useRef(onJobComplete)
  useEffect(() => { onJobCompleteRef.current = onJobComplete }, [onJobComplete])
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false; setAuditReason('') }
  }, [])
  const [replacementIdentity, setReplacementIdentity] = useState<ReturnType<typeof replacementAuthority>>(null)
  const [replicationState, setReplicationState] = useState<'idle'|'loading'|'verified'|'unavailable'>('idle')
  const [replicationReport, setReplicationReport] = useState<Data>({})
  // Area 4A: owner-facing standby enrollment + verification. No credentials or
  // certificate material enter renderer; main process reads protected files.
  const [standbyPrimaryHost, setStandbyPrimaryHost] = useState('')
  const [standbyPrimaryPort, setStandbyPrimaryPort] = useState('')
  const [standbyDataDir, setStandbyDataDir] = useState('')
  const [standbyConfirm, setStandbyConfirm] = useState(false)
  const [standbyEnrollBusy, setStandbyEnrollBusy] = useState(false)
  const [standbyEnrollError, setStandbyEnrollError] = useState('')
  const [standbyEnrollBlocker, setStandbyEnrollBlocker] = useState('')
  const [standbyEnrollNotice, setStandbyEnrollNotice] = useState('')
  const [failoverState, setFailoverState] = useState(null)
  useEffect(() => {
    let active = true
    window.api?.barLocal?.failoverStatus?.().then((response) => {
      if (active) setFailoverState(record(response?.failover))
    }).catch(() => { if (active) setFailoverState(null) })
    return () => { active = false }
  }, [])
  const [promotePassword, setPromotePassword] = useState('')
  const [promoteReason, setPromoteReason] = useState('')
  const [promoteConfirm, setPromoteConfirm] = useState('')
  const [promoteAcknowledged, setPromoteAcknowledged] = useState(false)
  const [promoteBusy, setPromoteBusy] = useState(false)
  const [promoteError, setPromoteError] = useState('')
  const [promoteNotice, setPromoteNotice] = useState('')
  const [lastEnrollmentState, setLastEnrollmentState] = useState<'Enrollment pending' | 'Catching up' | 'Current' | 'Unavailable' | 'Seed verified · Windows service registration pending' | 'Seed verified' | ''>('')
  const [timelineLimit, setTimelineLimit] = useState(RECOVERY_TIMELINE_PAGE_SIZE)
  // Exact enrolled standby identity (application_name) + scope + verification
  // time from the enrollment read-back. `Current` is re-derived from a FRESH
  // replication report containing THIS replica; aggregate streaming counts
  // alone never restore the badge after the exact replica disappears or lags.
  const [enrolledStandby, setEnrolledStandby] = useState<{ applicationName: string; scopeKey: string; verifiedAt: number } | null>(null)
  const enrolledStandbyScope = useRef('')
  const enrolledStandbyRef = useRef<typeof enrolledStandby>(null)
  useEffect(() => { enrolledStandbyRef.current = enrolledStandby }, [enrolledStandby])
  useEffect(() => {
    // Scope/outlet/operator change discards the previous enrollment badge.
    if (scopeFingerprint && enrolledStandbyScope.current && enrolledStandbyScope.current !== scopeFingerprint) {
      setEnrolledStandby(null)
      setLastEnrollmentState((current) => current === 'Current' ? 'Unavailable' : current)
    }
    if (scopeFingerprint) enrolledStandbyScope.current = scopeFingerprint
  }, [scopeFingerprint])
  // RS07: a scope change discards any pending key-check status from the
  // previous Bar/operator; the saved file itself is untouched.
  useEffect(() => {
    setKeyCheckPending(false)
    setKeyCheckNotice('')
    setKeyCheckFileName('')
    setKeyCheckBundle(null)
    setKeyCheckPassphrase('')
    setKeyCheckBusy(false)
    setKeyCheckVerified(null)
    setKeyCheckOutcome('pending')
    setDestinationNotice('')
  }, [scopeFingerprint])
  const [cloudRecoveryState, setCloudRecoveryState] = useState<'loading'|'verified'|'signed_out'|'unavailable'|'unconfigured'>('loading')
  // RS17: per-purpose evidence for the owner summary rows (account link,
  // installed licence, reporting, encrypted backup stay independent).
  const [licenceDelivery, setLicenceDelivery] = useState<Data>({})
  const [reportingStatus, setReportingStatus] = useState<Data>({})
  const [purposeBusy, setPurposeBusy] = useState(false)
  const loadPurposeRows = useCallback(async () => {
    try {
      const delivery = record(await window.api?.barLocal?.getEntitlementDeliveryStatus?.())
      if (Object.keys(delivery).length) setLicenceDelivery(delivery)
    } catch { /* licence row stays not-checked */ }
    try {
      const response = record(await window.api?.barLocal?.adminCloudSyncStatus?.())
      if (response.ok === true) setReportingStatus(record(response.status))
    } catch { /* reporting row stays not-checked */ }
  }, [])
  useEffect(() => { void loadPurposeRows() }, [loadPurposeRows])
  const [cloudSetupOpen, setCloudSetupOpen] = useState(false)
  const cloudStageHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const [recoveryVerificationPending, setRecoveryVerificationPending] = useState(false)
  const [cloudRecovery, setCloudRecovery] = useState<Data>({})
  const [cloudRecoveryError, setCloudRecoveryError] = useState('')
  const [recoveryAuthConfig, setRecoveryAuthConfig] = useState<Data>({})
  const [cloudUploadBusy, setCloudUploadBusy] = useState(false)
  const [cloudUploadError, setCloudUploadError] = useState('')
  const [cloudUploadMessage, setCloudUploadMessage] = useState('')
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
  const [offlineFreshnessChallenge, setOfflineFreshnessChallenge] = useState<Data|null>(null)
  const [offlineFreshnessChallengeName, setOfflineFreshnessChallengeName] = useState('')
  const [checkpointSession, setCheckpointSession] = useState<Data>({})
  const [checkpointSessionState, setCheckpointSessionState] = useState<'loading'|'verified'|'unavailable'>('loading')
  const [checkpointSessionError, setCheckpointSessionError] = useState('')
  const [checkpointSessionBusy, setCheckpointSessionBusy] = useState(false)
  const cloudRecoveryRequest = useRef(0)
  const replicationRequest = useRef(0)
  const automaticUploadStatus = record(recoveryAuthConfig.automatic_upload_status)
  const automaticUploadLabels: Record<string, string> = {
    not_configured: 'Not configured', unprotected: 'No confirmed automatic recovery point',
    uploading: 'Preparing or uploading', protected: 'Protected by the scheduled uploader',
    stale: 'Scheduled recovery point is out of date', failed: 'Last automatic attempt needs attention'
  }
  const automaticUploadLabel = typeof automaticUploadStatus.status === 'string'
    ? automaticUploadLabels[automaticUploadStatus.status] ?? 'Status unavailable'
    : ''

  // Single customer-facing cloud stage, derived only from verified reads:
  // a failed read never advances to Setup, and no stage shows Protected
  // without the receiver-verified status above.
  const cloudIsDisabled = cloudRecoveryState === 'verified' && cloudRecovery.status === 'disabled'
  const cloudStage: 'checking' | 'read_failed' | 'setup_required' | 'create_or_sign_in' | 'link' | 'first_backup' | 'protected' =
    cloudRecoveryState === 'loading' ? 'checking'
    : cloudRecoveryState === 'unavailable' ? 'read_failed'
    : cloudRecoveryState === 'unconfigured' || cloudIsDisabled ? 'setup_required'
    : cloudRecoveryState === 'signed_out' ? 'create_or_sign_in'
    : cloudRecovery.owner_link !== 'verified' ? (recoveryAuthSession ? 'link' : 'create_or_sign_in')
    : cloudRecovery.status === 'protected' ? 'protected'
    : 'first_backup'
  const cloudCardStatus =
    cloudStage === 'checking' ? 'Checking…'
    : cloudStage === 'read_failed' ? 'Status unavailable'
    : cloudStage === 'setup_required' ? 'Setup required'
    : cloudStage === 'create_or_sign_in' ? 'Not signed in'
    : cloudStage === 'link' ? 'Signed in — not linked'
    : cloudStage === 'first_backup' ? 'Linked — first backup pending'
    : 'Protected'
  const cloudStageTitle =
    cloudStage === 'read_failed' ? 'Cloud backup — status unavailable'
    : cloudStage === 'setup_required' ? 'Cloud backup — Setup required'
    : cloudStage === 'create_or_sign_in' ? 'Create or sign in'
    : cloudStage === 'link' ? 'Link this Bar'
    : cloudStage === 'first_backup' ? 'Create the first backup'
    : cloudStage === 'protected' ? 'Protected' : 'Cloud backup'
  useEffect(() => {
    if (cloudSetupOpen) cloudStageHeadingRef.current?.focus()
  }, [cloudSetupOpen])
  const openCloudSetup = () => setCloudSetupOpen(true)

  const refreshCheckpointSession = useCallback(async () => {
    setCheckpointSessionState('loading')
    setCheckpointSessionError('')
    try {
      const api = window.api?.barLocal as CloudRecoveryBridge | undefined
      if (typeof api?.cloudRecoveryCheckpointSessionStatus !== 'function') {
        throw new Error('This app build does not expose automatic protection status.')
      }
      const data = unwrap(await api.cloudRecoveryCheckpointSessionStatus(), 'checkpoint_session')
      if (typeof data.enabled !== 'boolean') throw new Error('The local service did not return a verifiable automatic protection status.')
      setCheckpointSession(data)
      setCheckpointSessionState('verified')
    } catch (error) {
      setCheckpointSessionState('unavailable')
      setCheckpointSessionError(error instanceof Error ? error.message : 'Automatic protection status is unavailable.')
    }
  }, [])
  useEffect(() => { void refreshCheckpointSession() }, [refreshCheckpointSession])
  const changeCheckpointSession = async (enable: boolean) => {
    if (checkpointSessionBusy) return
    setCheckpointSessionBusy(true)
    setCheckpointSessionError('')
    try {
      const api = window.api?.barLocal as CloudRecoveryBridge | undefined
      const response = enable
        ? await api?.cloudRecoveryEnableCheckpointSession?.()
        : await api?.cloudRecoveryDisableCheckpointSession?.()
      const data = unwrap(response, 'checkpoint_session')
      if (typeof data.enabled !== 'boolean' || data.enabled !== enable) {
        throw new Error('The local service did not confirm the automatic protection change.')
      }
      setCheckpointSession(data)
      setCheckpointSessionState('verified')
    } catch (error) {
      setCheckpointSessionError(error instanceof Error ? error.message : 'Automatic protection could not be changed.')
    } finally {
      setCheckpointSessionBusy(false)
    }
  }

  const loadScopeIdentity = useCallback(async () => {
    try {
      const value: unknown = await window.api.barLocal.getStatus()
      const identity = profileKey(record(value))
      if (!identity) { setReplacementIdentity(null); setError('Sign in to the local Bar before managing recovery.'); return }
      setReplacementIdentity(replacementAuthority(identity))
      setSavedJob(identity.key)
      setScopeFingerprint(identity.scopeKey)
      setError('')
    } catch (cause) {
      setReplacementIdentity(null)
      setError(`The signed-in Bar scope could not be verified. ${messageOf(cause, '')}`.trim())
    }
  }, [])

  useEffect(() => { void loadScopeIdentity() }, [loadScopeIdentity])

  // The parent Refresh button cannot re-fire this read, so retry silently
  // until the scope resolves instead of leaving cloud/standby dead.
  useSelfHealingRetry({ active: !scopeFingerprint, retry: loadScopeIdentity })

  const refreshReplication = useCallback(async () => {
    const requestId = ++replicationRequest.current
    const expectedScope = scopeFingerprint
    setReplicationState('loading')
    setReplicationReport({})
    if (!expectedScope) {
      setReplicationState('unavailable')
      return
    }
    const currentScopeMatches = async () => {
      const current = profileKey(record(await window.api.barLocal.getStatus()))
      return Boolean(current && current.scopeKey === expectedScope)
    }
    try {
      if (!(await currentScopeMatches())) throw new Error('scope changed')
      const response = record(await window.api.barLocal.adminReplicationStatus())
      if (requestId !== replicationRequest.current) return
      if (!(await currentScopeMatches())) throw new Error('scope changed')
      const report = unwrap(response, 'replication')
      const automatic = record(report.automatic_failover)
      const standbys = report.streaming_standbys
      const limitations = report.limitations
      if (response.ok !== true
        || !['primary', 'standby', 'unknown'].includes(String(report.role))
        || !Array.isArray(standbys)
        || !Array.isArray(limitations)
        || !Number.isSafeInteger(report.caught_up_standbys) || Number(report.caught_up_standbys) < 0
        || typeof automatic.verified !== 'boolean' || typeof automatic.detail !== 'string'
        || !(report.synchronous_commit === null || typeof report.synchronous_commit === 'string')
        || !(report.synchronous_standby_names === null || typeof report.synchronous_standby_names === 'string')) {
        throw new Error('invalid status')
      }
      setReplicationReport(report)
      setReplicationState('verified')
      // Revalidate the exact enrolled standby against THIS fresh report and
      // renew its verification timestamp only while it is still uniquely
      // present, streaming and unlagged. A disappeared/lagging replica keeps
      // its old timestamp and loses the Current badge in derivation below.
      const enrolled = enrolledStandbyRef.current
      if (enrolled && enrolled.scopeKey === expectedScope && String(report.role) === 'primary') {
        const rows = (standbys as Array<Record<string, unknown>>).filter((row) => String(row?.application_name ?? '') === enrolled.applicationName)
        if (rows.length === 1 && String(rows[0].state ?? '') === 'streaming' && Number(rows[0].replay_lag_bytes ?? -1) === 0) {
          setEnrolledStandby({ ...enrolled, verifiedAt: Date.now() })
        }
      }
    } catch {
      if (requestId !== replicationRequest.current) return
      setReplicationReport({})
      setReplicationState('unavailable')
    }
  }, [scopeFingerprint])

  // One authoritative enrollment action. Renderer sends ONLY non-secret
  // connection fields + explicit confirmation. Passwords, admin URLs, replication
  // password, CA cert paths, pgpass, TLS key material are never sent to renderer.
  const submitStandbyEnrollment = useCallback(async () => {
    if (standbyEnrollBusy || !standbyConfirm) return
    setStandbyEnrollBusy(true); setStandbyEnrollError(''); setStandbyEnrollBlocker(''); setStandbyEnrollNotice('')
    setLastEnrollmentState('Enrollment pending')
    const expectedScope = scopeFingerprint
    if (!expectedScope) { setStandbyEnrollError('Sign in to the local Bar before enrolling a standby.'); setLastEnrollmentState('Unavailable'); setStandbyEnrollBusy(false); return }
    const trimmedHost = standbyPrimaryHost.trim()
    const port = Number(standbyPrimaryPort)
    if (!trimmedHost) { setStandbyEnrollError('Enter the primary server host name or IP.'); setLastEnrollmentState('Unavailable'); setStandbyEnrollBusy(false); return }
    if (!Number.isInteger(port) || port < 1 || port > 65535) { setStandbyEnrollError('Enter a valid primary port.'); setLastEnrollmentState('Unavailable'); setStandbyEnrollBusy(false); return }
    if (!standbyDataDir.trim()) { setStandbyEnrollError('Choose an empty standby PostgreSQL data directory on this PC.'); setLastEnrollmentState('Unavailable'); setStandbyEnrollBusy(false); return }
    try {
      const api = window.api.barLocal as typeof window.api.barLocal & { standbyEnroll?: (request: unknown) => Promise<Data> }
      if (typeof api.standbyEnroll !== 'function') throw new Error('This app build does not expose standby enrollment.')
      const result = await api.standbyEnroll({
        primary_host: trimmedHost,
        primary_port: port,
        standby_data_dir: standbyDataDir.trim(),
        confirm: true
      })
      if (result?.ok !== true) {
        const blocker = typeof result?.blocker === 'string' ? result.blocker
          : typeof result?.code === 'string' ? result.code : ''
        if (blocker) setStandbyEnrollBlocker(blocker)
        // Seed verified + service registration pending is a precise partial
        // result, not a generic failure, when main returns it as ok=false only
        // because service registration wasn't requested. It is shown as pending.
        if (result?.standby_state === 'Seed verified · Windows service registration pending' || result?.service_registration_pending === true && result?.seed_verified === true) {
          setLastEnrollmentState('Seed verified · Windows service registration pending')
        } else {
          setLastEnrollmentState('Unavailable')
        }
        throw new Error(String(result?.error || result?.message || 'Standby enrollment could not be confirmed. No standby was accepted.'))
      }
      const returnedState = String(result?.standby_state || '')
      if (returnedState === 'Current' && result?.current === true
        && result?.exact_standby_verified === true && result?.service_registered === true && result?.service_running === true
        && result?.service_registration_mode === 'windows_service' && result?.service_confirmed === true
        && result?.service_name && result?.data_directory && result?.application_name && result?.replay_watermark) {
        setLastEnrollmentState('Current')
        setEnrolledStandby({ applicationName: String(result.application_name), scopeKey: expectedScope, verifiedAt: Date.now() })
      } else if (returnedState === 'Seed verified · Windows service registration pending' || (result?.seed_verified === true && result?.service_registration_pending === true)) {
        setLastEnrollmentState('Seed verified · Windows service registration pending')
      } else if (returnedState === 'Catching up') setLastEnrollmentState('Catching up')
      else if (returnedState === 'Seed verified') setLastEnrollmentState('Seed verified')
      else if (returnedState === 'Unavailable') setLastEnrollmentState('Unavailable')
      else if (returnedState === 'Enrollment pending') setLastEnrollmentState('Enrollment pending')
      else setLastEnrollmentState('Catching up')
      setStandbyEnrollNotice(returnedState === 'Seed verified · Windows service registration pending'
        ? 'Seed verified · Windows service registration pending. Register/protect the exact standby Windows service, then refresh; replay status alone is insufficient.'
        : returnedState === 'Current'
          ? 'Current: exact standby identity, Windows service registration, replay status and primary match read back for this replica.'
          : 'Seed verified. Confirming matching standby replay + Windows service registration before Current…')
      setStandbyConfirm(false)
      await refreshReplication()
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Standby enrollment failed.'
      setStandbyEnrollError(detail)
      setLastEnrollmentState(current => current === 'Seed verified · Windows service registration pending' ? current : 'Unavailable')
    } finally {
      setStandbyEnrollBusy(false)
    }
  }, [standbyEnrollBusy, standbyConfirm, scopeFingerprint, standbyPrimaryHost, standbyPrimaryPort, standbyDataDir, refreshReplication])

  // Verified standby enrollment state — derived ONLY from verified evidence.
  const replicationLimitations = Array.isArray(replicationReport.limitations)
    ? (replicationReport.limitations as unknown[]).filter((item): item is string => typeof item === 'string')
    : []
  const streamingStandbys = Array.isArray(replicationReport.streaming_standbys) ? replicationReport.streaming_standbys as Array<Record<string, unknown>> : []
  const caughtUpStandbys = typeof replicationReport.caught_up_standbys === 'number' && Number.isSafeInteger(replicationReport.caught_up_standbys) ? Number(replicationReport.caught_up_standbys) : 0
  const streamingListReadable = !replicationLimitations.includes('Streaming standby list could not be read.')
  let standbyEnrollmentState: 'Enrollment pending' | 'Catching up' | 'Current' | 'Unavailable' | 'Seed verified · Windows service registration pending' | 'Seed verified' = 'Unavailable'
  if (standbyEnrollBusy) standbyEnrollmentState = 'Enrollment pending'
  else if (lastEnrollmentState === 'Seed verified · Windows service registration pending') standbyEnrollmentState = 'Seed verified · Windows service registration pending'
  else if (lastEnrollmentState === 'Seed verified' && !streamingStandbys.length) standbyEnrollmentState = 'Seed verified'
  else if (lastEnrollmentState === 'Seed verified') standbyEnrollmentState = 'Catching up'
  else if (lastEnrollmentState === 'Current') {
    // `Current` comes only from `standbyEnroll` verifying FRESH evidence for
    // THIS uniquely matched standby. Aggregate counts cannot establish it:
    // the exact enrolled application_name must be present in a fresh report,
    // under the same scope, unlagged, and not older than the enrollment
    // verification without a fresh revalidation.
    const enrolledMatch = enrolledStandby && enrolledStandby.scopeKey === scopeFingerprint
      ? streamingStandbys.filter((standby) => String(standby.application_name ?? '') === enrolledStandby.applicationName)
      : []
    const enrolledLag = enrolledMatch.length === 1 ? Number(enrolledMatch[0].replay_lag_bytes ?? -1) : null
    const enrolledStreaming = enrolledMatch.length === 1 && String(enrolledMatch[0].state ?? '') === 'streaming'
    if (replicationState === 'verified' && String(replicationReport.role) === 'primary' && streamingListReadable
      && enrolledStandby && enrolledMatch.length === 1 && enrolledStreaming && enrolledLag === 0) standbyEnrollmentState = 'Current'
    else if (replicationState === 'verified' && enrolledMatch.length === 1) standbyEnrollmentState = 'Catching up'
    else if (replicationState === 'unavailable' || (replicationState === 'verified' && streamingListReadable)) standbyEnrollmentState = 'Unavailable'
    else standbyEnrollmentState = 'Enrollment pending'
  } else if (lastEnrollmentState === 'Unavailable') standbyEnrollmentState = 'Unavailable'
  else if (lastEnrollmentState === 'Enrollment pending' && replicationState === 'verified') standbyEnrollmentState = 'Enrollment pending'
  else if (replicationState === 'unavailable') standbyEnrollmentState = 'Unavailable'
  else if (replicationState === 'idle' || replicationState === 'loading') standbyEnrollmentState = 'Enrollment pending'
  else if (replicationState === 'verified' && String(replicationReport.role) === 'primary' && streamingListReadable) {
    if (streamingStandbys.length === 0) standbyEnrollmentState = 'Enrollment pending'
    else if (lastEnrollmentState === 'Catching up') standbyEnrollmentState = 'Catching up'
    else if (caughtUpStandbys < streamingStandbys.length || streamingStandbys.some((standby) => Number(standby.replay_lag_bytes ?? -1) > 0)) standbyEnrollmentState = 'Catching up'
    else standbyEnrollmentState = 'Catching up'
  }

  const synchronousCommit = typeof replicationReport.synchronous_commit === 'string' ? replicationReport.synchronous_commit : null
  const synchronousStandbyNames = typeof replicationReport.synchronous_standby_names === 'string' ? replicationReport.synchronous_standby_names : null
  const synchronousTargets = synchronousStandbyNames && synchronousStandbyNames.trim() ? synchronousStandbyNames : 'none configured'
  // Separate display; do not claim one-vs-two acknowledgement unless PostgreSQL
  // configuration actually says FIRST/ANY with N.
  const ackMatch = synchronousStandbyNames?.match(/\b(FIRST|ANY)\s+(\d+)\b/i) || synchronousStandbyNames?.match(/\b(FIRST|ANY)\s+(\d+)\s*\(/i)
  const ackCount = ackMatch ? Number(ackMatch[2]) : null
  const ackMethod = ackMatch ? ackMatch[1].toUpperCase() : null
  const acknowledgementDetail = synchronousCommit === 'off'
    ? 'No synchronous standby acknowledgement required for commit (synchronous_commit=off); async standbys still protect ongoing replication, not this commit.'
    : synchronousStandbyNames && ackMatch
      ? `${synchronousCommit || 'unknown'} · ${ackMethod} ${ackCount} · ${ackCount === 1 ? 'one standby must acknowledge' : `${ackCount} standbys must acknowledge`} (${synchronousStandbyNames})`
      : synchronousStandbyNames
        ? `${synchronousCommit || 'unknown'} · ${synchronousTargets} · one-vs-two acknowledgement not inferred from named targets`
        : `${synchronousCommit || 'unknown'} · no synchronous standby named; per-commit acknowledgement not configured or unknown`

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
      const configResponse = record(await api.adminCloudRecoveryStatus())
      if (requestId !== cloudRecoveryRequest.current) return
      const configIdentity = await readCurrentIdentity()
      if (requestId !== cloudRecoveryRequest.current) return
      const authConfig = record(configResponse.recovery_auth)
      const sessionStatus = typeof api.cloudRecoverySessionStatus === 'function'
        ? record(await api.cloudRecoverySessionStatus())
        : (() => { throw new Error('This app build does not expose the protected recovery-account session store.') })()
      if (configResponse.ok !== true) throw new Error('The local recovery configuration could not be verified.')
      if (authConfig.configured === true) {
        const origin = typeof authConfig.project_origin === 'string' ? authConfig.project_origin : ''
        const publishableKey = typeof authConfig.publishable_key === 'string' ? authConfig.publishable_key : ''
        const parsed = (() => { try { return new URL(origin) } catch { return null } })()
        if (!parsed || parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)
          || parsed.origin !== origin || publishableKey.length < 20 || publishableKey.length > 512 || /\s/.test(publishableKey)) {
          throw new Error('The dedicated recovery account configuration is incomplete or not a trusted Supabase project origin.')
        }
        if (sessionStatus.signed_in === true && sessionStatus.project_origin !== origin) {
          throw new Error('The saved recovery account belongs to a different project than this Bar. Sign it out and use the recovery project configured for this Bar.')
        }
        if (sessionStatus.signed_in === true) {
          const email = typeof sessionStatus.email === 'string' ? sessionStatus.email.trim().toLowerCase() : ''
          const userId = typeof sessionStatus.user_id === 'string' ? sessionStatus.user_id : ''
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
            throw new Error('The protected recovery-account session has an invalid identity. Sign out and sign in again.')
          }
          setRecoveryAuthSession({ email, userId })
        } else setRecoveryAuthSession(null)
        if (typeof sessionStatus.session_error === 'string' && sessionStatus.session_error) {
          setRecoveryAuthError(`${sessionStatus.session_error} The protected record was preserved; sign in again to replace it safely.`)
        }
        setRecoveryAuthConfig({
          configured: true,
          project_origin: origin,
          owner_link_available: authConfig.owner_link_available === true,
          owner_link_reason: typeof authConfig.owner_link_reason === 'string' ? authConfig.owner_link_reason : '',
          upload_available: authConfig.upload_available === true,
          upload_reason: typeof authConfig.upload_reason === 'string' ? authConfig.upload_reason : '',
          automatic_upload_status: record(authConfig.automatic_upload_status),
          service_session: record(authConfig.service_session)
        })
        // §5 follow-up 1 (R18): recovery-account auth NEVER constructs a
        // Supabase client in the renderer. Sign-up/sign-in/verify/resend go
        // through the trusted Main path (cloudRecoverySignUp etc.), which
        // enforces the encrypted-recovery purpose (full policy) and the
        // configured project origin in Main before any network call. This
        // read only explains a closed purpose; actions fail closed in
        // Main with the same reason.
        const accountAuthPolicy = typeof api.getNetworkPolicy === 'function' ? await api.getNetworkPolicy() : 'offline'
        if (requestId !== cloudRecoveryRequest.current) return
        if (accountAuthPolicy !== 'full') {
          setRecoveryAuthError('Recovery-account sign-up/sign-in is disabled by this Bar network policy. Only Cloud Sync may use the internet on this Bar; use local backup/restore, or ask the owner to change the Main Server network policy.')
        }
      } else {
        setRecoveryAuthSession(null)
        setRecoveryAuthConfig(authConfig)
      }
      if (sessionStatus.signed_in === true && authConfig.configured === true) {
        if (typeof api.adminCloudRecoveryStatusSavedSession !== 'function') throw new Error('This app build does not expose protected recovery status requests.')
        const response = record(await api.adminCloudRecoveryStatusSavedSession())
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
        } else if (authConfig.configured !== true) {
          // Verified read, service simply not provisioned: Setup required —
          // distinct from a failed read ('unavailable' below in catch).
          setCloudRecovery({})
          setCloudRecoveryState('unconfigured')
          setCloudRecoveryError(typeof authConfig.reason === 'string' ? authConfig.reason : '')
        } else {
          setCloudRecovery({})
          setCloudRecoveryState('signed_out')
          setCloudRecoveryError(typeof authConfig.reason === 'string' ? authConfig.reason : 'Sign in to the verified recovery account to check cloud protection.')
        }
      }
    } catch (cause) {
      if (requestId !== cloudRecoveryRequest.current) return
      setCloudRecovery({})
      setCloudRecoveryError(cloudRecoveryCapabilityMessage(cause))
      setCloudRecoveryState('unavailable')
    }
  }, [scopeFingerprint])

  useEffect(() => { void refreshCloudRecovery() }, [refreshCloudRecovery])

  const requireRecoveryAccountEmail = () => {
    if (recoveryAuthConfig.configured !== true) {
      throw new Error('The separate cloud-recovery account service is not configured for this Bar.')
    }
    const email = recoveryEmail.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new Error('Enter the email address for the recovery account.')
    }
    return email
  }

  const expectedRecoveryOrigin = () => {
    const expectedOrigin = typeof recoveryAuthConfig.project_origin === 'string' ? recoveryAuthConfig.project_origin : ''
    if (!expectedOrigin) throw new Error('Enter the recovery-account password for the configured recovery project.')
    return expectedOrigin
  }

  // Validate a Main-persisted session summary (sign-in, sign-up-with-session
  // or verified OTP all arrive through this one shape; JWTs never leave Main).
  const applyVerifiedRecoverySession = async (rawResponse: unknown, email: string) => {
    const response = record(rawResponse)
    const expectedOrigin = expectedRecoveryOrigin()
    const userId = typeof response.user_id === 'string' ? response.user_id : ''
    const savedEmail = typeof response.email === 'string' ? response.email.trim().toLowerCase() : ''
    if (response.signed_in !== true || response.project_origin !== expectedOrigin
      || savedEmail !== email || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      throw new Error('The verified recovery account could not be saved to this computer’s protected session store.')
    }
    setRecoveryAuthSession({ email: savedEmail, userId })
    setRecoveryVerificationPending(false)
    setRecoveryAuthMessage(`Signed in to the verified recovery account ${savedEmail}. Its session is protected by this computer’s secure storage and is never saved in browser storage.`)
    setRecoveryEmailCode('')
    setRecoveryPassword('')
    setRecoveryAuthError('')
    await refreshCloudRecovery()
  }

  const persistVerifiedRecoverySession = async (email: string, password: string) => {
    const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
    if (typeof api.cloudRecoverySignIn !== 'function') throw new Error('This app build does not expose the protected recovery-account session store.')
    const expectedOrigin = expectedRecoveryOrigin()
    if (password.length < 1 || password.length > 128) {
      throw new Error('Enter the recovery-account password for the configured recovery project.')
    }
    await applyVerifiedRecoverySession(
      await api.cloudRecoverySignIn({ email, password, expected_project_origin: expectedOrigin }), email)
  }

  const createRecoveryAccount = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const email = requireRecoveryAccountEmail()
      if (recoveryPassword.length < 12 || recoveryPassword.length > 128) throw new Error('Use a recovery-account password between 12 and 128 characters.')
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.cloudRecoverySignUp !== 'function') throw new Error('This app build does not expose the protected recovery-account sign-up route.')
      const response = record(await api.cloudRecoverySignUp({ email, password: recoveryPassword, expected_project_origin: expectedRecoveryOrigin() }))
      if (response.signed_in === true) await applyVerifiedRecoverySession(response, email)
      else if (response.verification_pending === true) {
        setRecoveryVerificationPending(true)
        setRecoveryAuthMessage('Check the recovery account email for a verification code. Email entry alone does not verify the account or link it to this Bar.')
      } else throw new Error('The recovery account sign-up did not confirm a signed-in or verification-pending state.')
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be created.')) }
    finally { setRecoveryPassword(''); setRecoveryAuthBusy(false) }
  }

  const signInRecoveryAccount = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const email = requireRecoveryAccountEmail()
      if (recoveryPassword.length < 1 || recoveryPassword.length > 128) throw new Error('Enter the recovery-account password.')
      await persistVerifiedRecoverySession(email, recoveryPassword)
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be verified.')) }
    finally { setRecoveryPassword(''); setRecoveryAuthBusy(false) }
  }

  const verifyRecoveryEmail = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const email = requireRecoveryAccountEmail()
      const code = recoveryEmailCode.trim()
      if (!/^\d{6,10}$/.test(code)) throw new Error('Enter the verification code from the recovery account email.')
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.cloudRecoveryVerifyOtp !== 'function') throw new Error('This app build does not expose the protected email-verification route.')
      // Main verifies the code and persists the returned session itself;
      // the password is never re-sent just to obtain a session.
      await applyVerifiedRecoverySession(
        await api.cloudRecoveryVerifyOtp({ email, token: code, expected_project_origin: expectedRecoveryOrigin() }), email)
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account email could not be verified.')) }
    finally { setRecoveryPassword(''); setRecoveryAuthBusy(false) }
  }

  const resendRecoveryVerification = async () => {
    setRecoveryAuthBusy(true); setRecoveryAuthError(''); setRecoveryAuthMessage('')
    try {
      const email = requireRecoveryAccountEmail()
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.cloudRecoveryResendVerification !== 'function') throw new Error('This app build does not expose the protected verification resend route.')
      const response = record(await api.cloudRecoveryResendVerification({ email, expected_project_origin: expectedRecoveryOrigin() }))
      if (response.sent !== true) throw new Error('The recovery account service did not confirm the verification email was resent.')
      setRecoveryVerificationPending(true)
      setRecoveryAuthMessage('A recovery-account verification email was requested. Check the inbox and enter its code here.')
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The verification email could not be resent.')) }
    finally { setRecoveryPassword(''); setRecoveryAuthBusy(false) }
  }

  const signOutRecoveryAccount = async () => {
    setRecoveryAuthBusy(true)
    setRecoveryAuthError('')
    let clearError = ''
    let serviceSessionCleared = record(recoveryAuthConfig.service_session).signed_in !== true
    const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
    if (record(recoveryAuthConfig.service_session).signed_in === true) {
      try {
        if (typeof api.adminCloudRecoveryRevokeSavedSession !== 'function') throw new Error('This app build cannot remove the protected service session.')
        const response = record(await api.adminCloudRecoveryRevokeSavedSession())
        const serviceSession = record(response.service_session ?? record(response.data).service_session)
        if (response.ok !== true || serviceSession.signed_in !== false) throw new Error('The local service did not confirm removal of its protected recovery session.')
        serviceSessionCleared = true
      } catch (cause) { clearError = messageOf(cause, 'The protected service recovery session could not be removed.') }
    }
    try {
      if (typeof api.cloudRecoverySignOut === 'function') await api.cloudRecoverySignOut()
    } catch (cause) { clearError = [clearError, messageOf(cause, 'The recovery account could not be signed out on this computer.')].filter(Boolean).join(' ') }
    setRecoveryAuthSession(null)
    setRecoveryVerificationPending(false)
    setCloudRecovery({})
    setCloudRecoveryState('signed_out')
    setCloudRecoveryError('Sign in to the verified recovery account to check protection for this Bar.')
    setCloudUploadError('')
    setCloudUploadMessage('')
    setRecoveryAuthMessage('')
    setRecoveryPassword('')
    if (serviceSessionCleared) setRecoveryAuthConfig(current => ({ ...current, service_session: { signed_in: false } }))
    if (clearError) setRecoveryAuthError(`${clearError} Local Bar trading is unaffected.`)
    setRecoveryAuthBusy(false)
  }

  const revokeSavedServiceSession = async () => {
    setRecoveryAuthBusy(true)
    setRecoveryAuthError('')
    try {
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.adminCloudRecoveryRevokeSavedSession !== 'function') throw new Error('This app build cannot remove the protected service session.')
      const response = record(await api.adminCloudRecoveryRevokeSavedSession())
      const serviceSession = record(response.service_session ?? record(response.data).service_session)
      if (response.ok !== true || serviceSession.signed_in !== false) throw new Error('The local service did not confirm removal of its protected recovery session.')
      setRecoveryAuthConfig(current => ({ ...current, service_session: { signed_in: false } }))
      setRecoveryAuthMessage('The protected automatic-upload session was removed from this Bar service. Local trading is unaffected.')
    } catch (cause) {
      setRecoveryAuthError(`${messageOf(cause, 'The protected service recovery session could not be removed.')} It remains stored until the service confirms removal.`)
    } finally { setRecoveryAuthBusy(false) }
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
      if (typeof api.adminCloudRecoveryLinkSavedSession !== 'function') throw new Error('This app build does not expose protected owner-link requests.')
      const currentProfile = record(await window.api.barLocal.getStatus())
      const currentIdentity = profileKey(currentProfile)
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed. Owner linking was not started.')
      }
      const response = record(await api.adminCloudRecoveryLinkSavedSession())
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
      setRecoveryAuthConfig(current => ({ ...current, service_session: record(response.service_session ?? record(response.data).service_session) }))
      setRecoveryAuthMessage('The verified recovery account is linked to this local Bar owner. Refreshing the server-confirmed recovery status…')
      // One decision, not a setup project: linking the exact Bar enables
      // offsite protection by default. The off switch stays in this panel, and
      // a failure here never invalidates the verified link above.
      await changeCheckpointSession(true)
      // A linked account receives its published licence without a file step.
      // V04: display the ACTUAL refresh outcome (the coordinator also
      // persists it); a licence failure never invalidates the verified link.
      try {
        const refreshed = await window.api.barLocal.refreshEntitlement?.() as { entitlement?: { version?: unknown } } | undefined
        const version = refreshed?.entitlement?.version
        setRecoveryAuthMessage(typeof version === 'number' || typeof version === 'string'
          ? `The verified recovery account is linked to this local Bar owner. Licence version ${version} was installed from Cloud Sync.`
          : 'The verified recovery account is linked to this local Bar owner. The licence check finished — open Subscription & Access to see the installed rights.')
      } catch (cause) {
        setRecoveryAuthMessage(`The verified recovery account is linked to this local Bar owner. Licence refresh did not complete (${messageOf(cause, 'retry from Subscription & Access')}). The link stays valid — retry the licence check any time.`)
      }
      await refreshCloudRecovery()
      void loadPurposeRows()
    } catch (cause) { setRecoveryAuthError(messageOf(cause, 'The recovery account could not be linked to this Bar.')) }
    finally { setRecoveryAuthBusy(false) }
  }

  const uploadCloudRecoveryNow = async () => {
    if (!recoveryAuthSession || recoveryAuthConfig.upload_available !== true || !scopeFingerprint) return
    setCloudUploadBusy(true); setCloudUploadError(''); setCloudUploadMessage('')
    try {
      const currentProfile = record(await window.api.barLocal.getStatus())
      const currentIdentity = profileKey(currentProfile)
      if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed. No cloud recovery upload was started.')
      }
      const storageScope = [currentIdentity.authority.business_id ?? currentIdentity.authority.lodge_id ?? '',
        currentIdentity.authority.authority_id ?? '', currentIdentity.authority.authority_epoch ?? ''].join(':')
      const storageKey = `bar-local-cloud-recovery-upload:v1:${storageScope}`
      let requestId = localStorage.getItem(storageKey) || ''
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        requestId = window.crypto.randomUUID()
        localStorage.setItem(storageKey, requestId)
      }
      setCloudUploadMessage('Creating or resuming the same encrypted recovery package. Local trading remains available.')
      const api = window.api.barLocal as typeof window.api.barLocal & CloudRecoveryBridge
      if (typeof api.adminCloudRecoveryUploadSavedSession !== 'function') throw new Error('This app build does not expose protected cloud recovery upload requests.')
      const response = record(await api.adminCloudRecoveryUploadSavedSession(requestId))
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
  // automatically re-dispatched from this screen. Checking is bounded
  // (attempt cap + jittered backoff, barRecoveryAudit.recoveryPollDelay);
  // when it pauses, the saved record stays put and offers a manual recheck.
  // Pending state clears only on a terminal reply that echoes the exact
  // saved request ID/kind. An unreadable saved record is preserved, never
  // deleted, by every path below.
  useEffect(() => {
    if (!savedJob) return
    let stopped = false
    let timer: number | undefined
    let attempt = 0
    setPollExhausted(false)
    const schedule = () => {
      if (stopped) return
      if (attempt >= RECOVERY_POLL_MAX_ATTEMPTS) { setPollExhausted(true); return }
      const delay = recoveryPollDelay(attempt)
      attempt += 1
      timer = window.setTimeout(() => void poll(), delay)
    }
    const poll = async () => {
      if (!savedJob) return
      let saved: Data
      try {
        const currentProfile = record(await window.api.barLocal.getStatus())
        const currentIdentity = profileKey(currentProfile)
        if (!currentIdentity || currentIdentity.scopeKey !== scopeFingerprint || currentIdentity.key !== savedJob) {
          setReplacementIdentity(null)
          setError('The active Bar, outlet or operator changed. Saved recovery work is preserved and has not been queried or repeated.')
          schedule()
          return
        }
        setReplacementIdentity(replacementAuthority(currentIdentity))
        const encoded = localStorage.getItem(savedJob)
        if (!encoded) { setPending(false); return }
        saved = record(JSON.parse(encoded))
        if (typeof saved.scope_fingerprint === 'string' && saved.scope_fingerprint !== currentIdentity.scopeKey) {
          setError('This saved recovery request belongs to another local scope. Preserve it and ask the owner to reconcile it before proceeding.')
          schedule()
          return
        }
        const request = record(saved.request)
        const requestId = typeof request.request_id === 'string' ? request.request_id : ''
        if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error('The saved recovery operation ID is invalid. Preserve the record and contact support.')
        setPending(true)
        const result = unwrap(await window.api.barLocal.adminRecoveryJob(requestId), 'job')
        if (stopped) return
        // RS02: the pure decision (barRecoveryAudit.decideSavedJobPoll) is
        // the only path that may clear the saved record — a terminal reply
        // echoing the exact saved request. Restart rehydrates the same
        // record and polls the same ID; it never re-dispatches.
        const decision = decideSavedJobPoll(saved, result)
        if (decision.action === 'preserve' && decision.reason === 'missing-state') {
          setError('A saved recovery request has no confirmed job status yet. Keep its operation ID; do not create another backup or drill until this one is resolved.')
          schedule()
          return
        }
        setJob(result)
        if (decision.action === 'clear') {
          localStorage.removeItem(savedJob)
          setPending(false)
          onJobCompleteRef.current()
          return
        }
        if (decision.action === 'preserve') {
          setError('The returned job status does not match the saved recovery request. The saved record is preserved; ask the owner to reconcile it before acting again.')
          schedule()
          return
        }
        schedule()
      } catch (cause) {
        if (!stopped) {
          setError(`The saved recovery request is unresolved. Its status could not be confirmed; do not repeat it. ${messageOf(cause, '')}`.trim())
          schedule()
        }
      }
    }
    void poll()
    return () => { stopped = true; if (timer !== undefined) window.clearTimeout(timer) }
  }, [savedJob, scopeFingerprint, pollNonce])

  // RS01: one controlled, labelled dialog replaces every native prompt and
  // the shared remembered reason. Opening captures an immutable snapshot of
  // the selected input plus the current actor/scope; the reason always
  // starts empty for the action. Escape/Cancel before submission emits
  // zero requests and restores focus to the triggering control.
  const closeAuditDialog = () => {
    if (submitLatchRef.current.claimed) return
    setAuditIntent(null)
    setAuditReason('')
    setAuditError('')
    auditTriggerRef.current?.focus()
  }

  // A scope change while the dialog is open (and nothing dispatched yet)
  // closes it closed: the captured intent no longer describes this session.
  useEffect(() => {
    if (auditIntent && scopeFingerprint && auditIntent.scopeKey !== scopeFingerprint && !submitLatchRef.current.claimed) {
      setAuditIntent(null)
      setAuditReason('')
      setAuditError('')
      setError('The active Bar, outlet or operator changed while the confirmation was open. Nothing was sent. Refresh before trying again.')
      auditTriggerRef.current?.focus()
    }
  }, [scopeFingerprint, auditIntent])

  useEffect(() => {
    if (auditIntent) auditReasonRef.current?.focus()
  }, [auditIntent])

  const openAudit = async (action: RecoveryAuditAction, trigger?: HTMLElement | null) => {
    auditTriggerRef.current = trigger ?? null
    setError('')
    try {
      const currentProfile = record(await window.api.barLocal.getStatus())
      const currentIdentity = profileKey(currentProfile)
      if (!currentIdentity || (action !== 'till-journal' && action !== 'recovery-operations' && action !== 'keys' && currentIdentity.key !== savedJob)
        || currentIdentity.scopeKey !== scopeFingerprint) {
        throw new Error('The active Bar, outlet or operator changed. Refresh this page before starting a recovery action.')
      }
      const staff = record(record(currentProfile.session).staff)
      const staffLabel = String(staff.name ?? staff.full_name ?? staff.email ?? currentIdentity.staffId)
      const businessLabel = String(currentProfile.business_name ?? currentIdentity.authority.business_id ?? currentIdentity.authority.lodge_id ?? 'this Bar')
      const actorLabel = `${staffLabel} · ${businessLabel} · authority epoch ${String(currentIdentity.authority.authority_epoch ?? 'unknown')}`
      const intent: AuditIntent = {
        action,
        key: currentIdentity.key,
        scopeKey: currentIdentity.scopeKey,
        actorLabel,
        summary: []
      }
      if (action === 'base') {
        intent.summary = ['An encrypted recovery base will be created on this PC now.']
      } else if (action === 'copy') {
        if (localStorage.getItem(currentIdentity.key)) throw new Error('A recovery request is still unresolved. Refresh its status before starting another.')
        intent.summary = [`Destination: ${String(status.copy_destination ?? 'not configured')}`]
      } else if (action === 'drill') {
        if (localStorage.getItem(currentIdentity.key)) throw new Error('A recovery request is still unresolved. Refresh its status before starting another.')
        if (!base) throw new Error('Choose an authenticated recovery base.')
        const targetTimeIso = resolveLocalTargetTime(target)
        intent.baseId = base
        intent.targetTimeIso = targetTimeIso
        intent.summary = [
          `Base: ${String(selectedBase?.created_at ?? base)}`,
          `Target time: ${localDate(targetTimeIso)} (${timezone})`,
          'Live trading data is not changed.'
        ]
      } else if (action === 'keys') {
        if (passphrase.length < 12) throw new Error('Enter the recovery key passphrase (at least 12 characters) on the recovery keys card first.')
        intent.passphrase = passphrase
        intent.summary = ['The passphrase entered on the recovery keys card will be used for this export and cleared afterwards.']
      } else if (action === 'till-journal') {
        intent.summary = ['A signed till-journal header bundle will be saved to a file you choose.']
      } else {
        intent.offline = offlineRecoveryMode
          ? { candidateId: offlineCandidateId, keyBundle: offlineKeyBundle, passphrase: offlineKeyPassphrase, freshnessChallenge: offlineFreshnessChallenge }
          : null
        intent.summary = offlineRecoveryMode
          ? ['Offline package: saving it freezes this till until it rejoins a verified replacement.', `Candidate: ${offlineCandidateId.trim() || 'not entered'}`]
          : ['An encrypted recovery-operations package will be saved to a file you choose.']
      }
      if (action === 'base' && localStorage.getItem(currentIdentity.key)) {
        throw new Error('A recovery request is still unresolved. Refresh its status before starting another.')
      }
      setAuditReason('')
      setAuditError('')
      setAuditIntent(intent)
    } catch (cause) {
      setError(messageOf(cause, 'This recovery action could not be prepared. Nothing was changed.'))
    }
  }

  const handleAuditDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      if (!submitLatchRef.current.claimed) {
        event.preventDefault()
        closeAuditDialog()
      }
      return
    }
    if (event.key !== 'Tab') return
    // Bounded focus trap: keep Tab cycling inside the dialog.
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    )).filter((element) => element.offsetParent !== null)
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const confirmAudit = async () => {
    const intent = auditIntent
    if (!intent) return
    // Synchronous latch before any await: a second click/Enter in the same
    // frame observes the claim and dispatches nothing.
    if (!submitLatchRef.current.claim()) return
    const validation = validateAuditReason(auditReason)
    if (!validation.ok) {
      submitLatchRef.current.release()
      setAuditError(validation.error)
      auditReasonRef.current?.focus()
      return
    }
    setAuditError('')
    setAuditSubmitting(true)
    try {
      await dispatchAuditAction(intent, validation.reason)
    } finally {
      submitLatchRef.current.release()
      if (aliveRef.current) {
        setAuditSubmitting(false)
        setAuditIntent(null)
        setAuditReason('')
        auditTriggerRef.current?.focus()
      }
    }
  }

  // Dispatch reads ONLY the immutable intent captured at open (plus a fresh
  // scope recheck immediately before the first send). Job actions keep
  // their persist-before-send contract; direct-file exports keep theirs.
  const dispatchAuditAction = async (intent: AuditIntent, auditReason: string) => {
    const isJob = intent.action === 'base' || intent.action === 'copy' || intent.action === 'drill'
    setBusy(true)
    setError('')
    try {
      const currentIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!currentIdentity || !sameRecoveryScope(intent, currentIdentity)) {
        if (isJob) setReplacementIdentity(null)
        throw new Error(isJob
          ? 'The active Bar, outlet or operator changed. Refresh this page before starting a recovery action.'
          : 'The active Bar, outlet or operator changed. Refresh before exporting.')
      }
      if (intent.action === 'keys') {
        const result = record(await window.api.barLocal.adminExportRecoveryKeys({ confirm: 'EXPORT_RECOVERY_KEYS', reason: auditReason, passphrase: intent.passphrase ?? '' }))
        if (result.cancelled === true) {
          // Save cancelled: no file was written, so there is nothing to check.
          setJob({ state: 'cancelled', result })
          setKeyCheckPending(false); setKeyCheckNotice(''); setKeyCheckFileName('')
          return
        }
        // RS07: a confirmed save is "saved, check pending" — never verified
        // until the owner reopens the file and the trusted check passes.
        // A fresh save supersedes any earlier in-session verified claim.
        setJob({ state: 'keys saved — check pending', result })
        setKeyCheckPending(result.saved === true)
        setKeyCheckNotice('')
        setKeyCheckFileName('')
        setKeyCheckBundle(null)
        setKeyCheckPassphrase('')
        setKeyCheckVerified(null)
        setKeyCheckOutcome('pending')
        return
      }
      if (intent.action === 'till-journal') {
        const result = record(await window.api.barLocal.adminExportDeviceJournal({ reason: auditReason }))
        if (result.canceled === true) return
        if (result.saved !== true || !result.sequence || typeof result.sequence !== 'object') throw new Error('The signed till-journal export was not confirmed. Keep the original journal unchanged.')
        setJob({ state: 'signed till journal saved', result })
        return
      }
      if (intent.action === 'recovery-operations') {
        setRecoveryOperationsKey(''); setRecoveryOperationsFile({})
        const offline = intent.offline
        if (offline) {
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(offline.candidateId.trim())) throw new Error('Enter the exact replacement candidate ID from its isolated recovery status.')
          if (!offline.keyBundle) throw new Error('Select the separate owner recovery-key bundle before exporting offline.')
          if (offline.passphrase.length < 12) throw new Error('Enter the separate recovery-key passphrase; it is cleared after this attempt.')
          const challenge = record(offline.freshnessChallenge)
          if (offline.freshnessChallenge && challenge.candidate_id !== offline.candidateId.trim()) throw new Error('The selected till challenge belongs to a different candidate. Request or select the matching one-use challenge.')
        }
        const result = record(await window.api.barLocal.adminExportRecoveryOperations({
          reason: auditReason,
          ...(offline ? {
            offline_mode: true,
            candidate_id: offline.candidateId.trim(),
            recovery_key_bundle: offline.keyBundle,
            passphrase: offline.passphrase,
            ...(offline.freshnessChallenge ? { freshness_challenge: offline.freshnessChallenge } : {})
          } : {})
        }))
        if (result.canceled === true) return
        if (result.saved !== true || !result.sequence || typeof result.sequence !== 'object'
          || typeof result.recovery_key !== 'string' || !/^[0-9a-f]{64}$/.test(result.recovery_key)) {
          throw new Error('The encrypted recovery package was not confirmed. Keep the original protected journal unchanged.')
        }
        setRecoveryOperationsFile({ file_name: result.file_name, device_id: result.device_id, sequence: result.sequence, offline: result.offline === true, freshness_challenge_id: result.freshness_challenge_id })
        setRecoveryOperationsKey(result.recovery_key)
        return
      }
      // Job actions: persist the exact request before the first send. After
      // an uncertain reply the saved record is status-checked only; a new
      // request ID is never generated for the same intent.
      if (localStorage.getItem(intent.key)) throw new Error('A recovery request is still unresolved. Refresh its status before starting another.')
      const request_id = crypto.randomUUID()
      const request = {
        request_id,
        reason: auditReason,
        confirm: RECOVERY_AUDIT_ACTION_META[intent.action].confirmLiteral,
        ...(intent.action === 'drill' ? { base_id: intent.baseId, target_time: intent.targetTimeIso } : {})
      }
      localStorage.setItem(intent.key, JSON.stringify({ kind: intent.action, request, scope_fingerprint: intent.scopeKey }))
      setPending(true)
      const result = intent.action === 'base' ? await window.api.barLocal.adminCreateRecoveryBase(request)
        : intent.action === 'copy' ? await window.api.barLocal.adminCopyRecoverySet(request)
          : await window.api.barLocal.adminVerifyRecoveryPoint(request)
      setJob(unwrap(result, 'result'))
    } catch (cause) {
      // The exact request is retained after an uncertain reply; never generate
      // another ID or replay a destructive operation from a generic retry.
      // File-picker cancellation returns normally above with no saved claim.
      setError(messageOf(cause, intent.action === 'till-journal'
        ? 'The signed till-journal export could not be confirmed.'
        : intent.action === 'recovery-operations'
          ? 'The encrypted recovery package could not be confirmed.'
          : 'Recovery request could not be confirmed. Check the saved operation status before acting again.'))
    } finally {
      setBusy(false)
      if (intent.action === 'keys') setPassphrase('')
      if (intent.action === 'recovery-operations') {
        setOfflineKeyPassphrase('')
        setOfflineKeyBundle(null)
        setOfflineKeyBundleName('')
        setOfflineFreshnessChallenge(null)
        setOfflineFreshnessChallengeName('')
      }
    }
  }

  const readState = statusState
  const packages = readState === 'verified' && Array.isArray(status.packages) ? status.packages.map(record) : []
  const timelinePage = paginateRecoveryTimeline(packages, { limit: timelineLimit })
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
  // RS07: verified proof from this session's trusted check, or the
  // service-persisted proof for this Bar's current key generation.
  const persistedKeyCheck = parseKeyCheckProof(record(status.recovery_key_check))
  const verifiedKeyCheck = keyCheckVerified
    ?? (persistedKeyCheck ? { ...persistedKeyCheck, source: 'saved check on this Bar' } : null)
  // RS10/RS11: truthful incident guidance derived only from the verified
  // state already on this screen (what happened / what is preserved /
  // next safe step). Replacement activation stays gated to Welcome.
  const incidentKeyCheck = keyCheckOutcome === 'mismatch' ? 'mismatch'
    : keyCheckOutcome === 'failed' ? 'failed'
    : !verifiedKeyCheck && keyCheckPending ? 'pending'
    : null
  const incidentGuidance = buildIncidentGuidance({
    statusState: readState,
    pending,
    pollExhausted,
    jobState: typeof job.state === 'string' ? job.state : undefined,
    keyCheck: incidentKeyCheck,
    hasVerifiedCheck: Boolean(verifiedKeyCheck),
    offlineFrozen: recoveryOperationsFile.offline === true
  })
  const savedJournalResult = record(job.result)
  const savedJournalSequence = record(savedJournalResult.sequence)

  // RS03/RS04: one truthful protection snapshot over the verified reads
  // above. Facts stay per-source; the owner summary and its single primary
  // action are derived from it, never from a sibling card's glow.
  const protection = buildProtectionSnapshot({
    statusState: readState,
    status,
    backupState,
    backup: backupSnapshot,
    pendingUnresolved: pending,
    cloud: {
      state: cloudRecoveryState,
      status: typeof cloudRecovery.status === 'string' ? cloudRecovery.status : null,
      lastRecoverableAt: typeof cloudRecovery.last_recoverable_at === 'string' ? cloudRecovery.last_recoverable_at : null
    }
  })
  const factOr = <T,>(fact: { read: string; value?: T }, availableLine: (value: T) => string, emptyLine: string, failedLine: string): string =>
    fact.read === 'loading' ? 'Checking…'
      : fact.read !== 'available' ? failedLine
        : fact.value === null || fact.value === undefined ? emptyLine
          : availableLine(fact.value)
  const pcSaveLine = factOr(protection.pcSave,
    (value) => `Saved ${localDate(value.createdAt)} · encrypted backup package${protection.mostRecentAttempt && protection.mostRecentAttempt.result === 'failed' ? ` · latest scheduled attempt failed ${localDate(protection.mostRecentAttempt.at)}` : ''}`,
    'No backup yet', 'Couldn’t check backups')
  const copyLine = factOr(protection.independentCopy,
    (value) => value.state === 'available'
      ? `Copy present${value.createdAt ? ` · saved ${localDate(value.createdAt)}` : ''}${record(status.recovery_copy).independent_device_verified === true ? '' : ' · separate physical drive not verified'}`
      : value.state === 'incomplete' ? 'Copy incomplete — retry needed'
        : value.state === 'none' ? 'No separate copy yet'
          : value.state === 'not_configured' ? 'No separate drive set up'
            : 'Separate copy could not be checked',
    'No separate copy yet', 'Couldn’t check copies')
  const lastTestLine = factOr(protection.lastTest,
    (value) => `Last tested ${localDate(value.completedAt)} using the ${value.sourceCreatedAt ? localDate(value.sourceCreatedAt) : 'recorded'} copy — live data unchanged`,
    'Not tested yet', 'Couldn’t check tests')
  const cloudSummaryLine = protection.cloud.read === 'loading' ? 'Checking…'
    : protection.cloud.read !== 'available' ? 'Couldn’t check Cloud Sync'
      : protection.cloud.value?.status === 'protected'
        ? `Protected${typeof protection.cloud.value.lastRecoverableAt === 'string' ? ` · last recoverable ${localDate(protection.cloud.value.lastRecoverableAt)}` : ''}`
        : 'Not set up — licence delivery and encrypted recovery live here'

  const revealPanelSection = (id: string, focusId?: string) => {
    const element = document.getElementById(id)
    if (element instanceof HTMLDetailsElement) element.open = true
    element?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    if (focusId) document.getElementById(focusId)?.focus()
    else if (element instanceof HTMLDetailsElement) element.querySelector('summary')?.scrollIntoView({ block: 'start' })
  }

  const chooseRecoveryDestination = () => {
    setBusy(true); setError(''); setDestinationNotice('')
    void window.api.barLocal.adminChooseRecoveryDestination()
      .then((result) => {
        const payload = record(record(result).result ?? record(record(result).data).result ?? result)
        const freeBytes = typeof payload.free_bytes === 'string' && /^\d{1,30}$/.test(payload.free_bytes)
          ? Number(payload.free_bytes) : null
        if (freeBytes !== null && Number.isFinite(freeBytes)) {
          setDestinationNotice(`Recovery folder set. This drive has ${(freeBytes / 1024 ** 3).toFixed(1)} GB free for the copy. A separate folder alone does not prove a separate physical drive.`)
        }
        onRefresh()
      })
      .catch(cause => setError(messageOf(cause, 'The recovery destination could not be selected.')))
      .finally(() => setBusy(false))
  }

  // RS07 check step: reopen the saved file by the owner's action, run
  // format/limit checks here, then dispatch to the trusted local-service
  // check (POST /v1/admin/recovery/keys/check via main). Only the
  // encrypted bundle is held, and only until the attempt finishes; the
  // passphrase is cleared after every attempt. Neither is ever rendered.
  // Cancellation leaves the check pending.
  const handleRecoveryKeyCheckFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return // Cancellation leaves the check pending.
    if (file.size > 64 * 1024) {
      setKeyCheckFileName('')
      setKeyCheckBundle(null)
      setKeyCheckOutcome('failed')
      setKeyCheckNotice('That file is too large to be the saved recovery-key file. Check still pending — choose the original bar-recovery-keys.json you saved.')
      return
    }
    void file.text().then((text) => {
      const parsed: unknown = JSON.parse(text)
      const bundle = record(parsed)
      if (!isValidKeyBundleShape(bundle)) {
        setKeyCheckFileName('')
        setKeyCheckBundle(null)
        setKeyCheckOutcome('failed')
        setKeyCheckNotice('That file is not a valid encrypted recovery-key file (format check failed). Check still pending — choose the original bar-recovery-keys.json you saved. Earlier saved keys remain valid; nothing was changed.')
        return
      }
      setKeyCheckBundle(bundle)
      setKeyCheckFileName(file.name)
      setKeyCheckOutcome('pending')
      setKeyCheckNotice('File reopened. Enter the passphrase used when this file was saved and choose Check — the local service will verify it against this Bar. The passphrase is cleared after the attempt and is never shown.')
    }).catch(() => {
      setKeyCheckFileName('')
      setKeyCheckBundle(null)
      setKeyCheckOutcome('failed')
      setKeyCheckNotice('The selected file could not be read as JSON. Check still pending — choose the original bar-recovery-keys.json you saved.')
    })
  }

  const handleCheckRecoveryKey = async () => {
    if (keyCheckBusy || !keyCheckBundle || keyCheckPassphrase.length < 12 || keyCheckPassphrase.length > 1024 || !scopeFingerprint) return
    const expectedScope = scopeFingerprint
    const bundle = keyCheckBundle
    const passphrase = keyCheckPassphrase
    const sourceName = keyCheckFileName
    const hadVerified = Boolean(keyCheckVerified)
    setKeyCheckBusy(true)
    setKeyCheckNotice('')
    try {
      const currentIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!currentIdentity || currentIdentity.scopeKey !== expectedScope) {
        throw new Error('The active Bar, outlet or operator changed. Reopen the saved key file and check again for the current Bar.')
      }
      const api = window.api.barLocal as typeof window.api.barLocal & { adminCheckRecoveryKeys?: (request: unknown) => Promise<unknown> }
      if (typeof api.adminCheckRecoveryKeys !== 'function') {
        throw new Error('This app build does not expose the trusted recovery-key check. Update the local Bar app and service together, then check again.')
      }
      const response = record(await api.adminCheckRecoveryKeys({ key_bundle: bundle, passphrase }))
      const proof = parseKeyCheckProof(unwrap(response, 'result'))
      if (!proof) throw new Error('The local service did not confirm this recovery key for this Bar.')
      const afterIdentity = profileKey(record(await window.api.barLocal.getStatus()))
      if (!afterIdentity || afterIdentity.scopeKey !== expectedScope) {
        throw new Error('The active Bar, outlet or operator changed during the check. Reopen the saved key file and check again for the current Bar; any earlier verified check stays as it was.')
      }
      setKeyCheckVerified({ ...proof, source: sourceName || 'reopened saved file' })
      setKeyCheckPending(false)
      setKeyCheckOutcome('pending')
      setKeyCheckNotice('')
    } catch (cause) {
      const outcome = classifyKeyCheckError(cause)
      setKeyCheckOutcome(outcome)
      if (outcome === 'mismatch') {
        setKeyCheckNotice(`That recovery key belongs to a different Bar, so the check was refused. Choose your own saved bar-recovery-keys.json for this Bar. Nothing was changed${hadVerified ? '; your earlier verified check stays as it was' : ' — check still pending'}.`)
      } else {
        setKeyCheckNotice(`${messageOf(cause, 'The recovery key could not be checked.')} Nothing was changed — check still pending. Reopen the saved file and try again.`)
      }
    } finally {
      setKeyCheckPassphrase('')
      setKeyCheckBundle(null)
      if (aliveRef.current) setKeyCheckBusy(false)
    }
  }

  const runNextAction = (trigger: HTMLElement) => {
    switch (protection.nextAction.target) {
      case 'save': void openAudit('base', trigger); break
      case 'copy':
        if (!status.copy_destination) chooseRecoveryDestination()
        else void openAudit('copy', trigger)
        break
      case 'test': revealPanelSection('bar-point-in-time', 'bar-recovery-base-select'); break
      case 'cloud': openCloudSetup(); document.getElementById('bar-cloud-stage-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break
      case 'refresh': onRefresh(); break
      case 'progress': document.getElementById('bar-recovery-job-status')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break
      case 'history': revealPanelSection('bar-recovery-history'); break
      case 'keys': revealPanelSection('bar-recovery-keys-section', 'bar-recovery-key-passphrase'); break
      default: break
    }
  }

  const forcePromoteThisComputer = async () => {
    if (promoteBusy) return
    setPromoteBusy(true); setPromoteError(''); setPromoteNotice('')
    try {
      const result = record(await window.api.barLocal.forcePromoteStandby({
        password: promotePassword, reason: promoteReason.trim(), confirm: promoteConfirm.trim()
      }))
      setPromotePassword(''); setPromoteConfirm(''); setPromoteAcknowledged(false)
      setPromoteNotice(result.ok === true
        ? 'This computer is now the main server. Reconnect every till to it before trading.'
        : 'Promotion was not confirmed. Keep every server stopped for trading and read the status below.')
      await refreshReplication()
    } catch (error) {
      setPromoteError(error instanceof Error ? error.message : 'Promotion failed.')
    } finally { setPromoteBusy(false) }
  }

  return <section className="bar-recovery-surface" aria-label="Local encrypted recovery">
    {error && <p role="alert" className="bar-recovery-alert">{error}</p>}
    {!recoveryIdentityReady && readState === 'verified' && <p role="status" className="bar-recovery-alert">The local recovery status did not provide the current PostgreSQL identity/version. Recovery drills remain disabled until the local service can confirm them.</p>}
    <section className="bar-recovery-owner-summary" aria-label="Your protection at a glance">
      <h3 className="bar-recovery-section-title">Your protection at a glance</h3>
      <div className="bar-recovery-list">
        <div><strong>Last save on this PC</strong><span>{pcSaveLine}</span></div>
        <div><strong>Copy on a separate drive</strong><span>{copyLine}</span></div>
        <div><strong>Last tested</strong><span>{lastTestLine}</span></div>
        <div><strong>Recovery account</strong><span>{recoveryAuthSession ? `Signed in as ${recoveryAuthSession.email}` : 'Not signed in'}</span><button type="button" className="bar-recovery-button" onClick={openCloudSetup}>Manage</button></div>
        <div><strong>Installed licence</strong><span>{licenceDelivery.last_outcome === 'installed'
          ? `Installed${licenceDelivery.last_success_at ? ` · checked ${localDate(String(licenceDelivery.last_success_at))}` : ''}`
          : licenceDelivery.last_outcome ? `Last check: ${String(licenceDelivery.last_outcome)}${licenceDelivery.last_error_code ? ` (${String(licenceDelivery.last_error_code)})` : ''}` : 'Not checked yet'}</span><button type="button" className="bar-recovery-button" disabled={purposeBusy} onClick={() => { setPurposeBusy(true); void window.api?.barLocal?.refreshEntitlement?.().catch(() => {}).finally(() => { void loadPurposeRows(); setPurposeBusy(false) }) }}>{purposeBusy ? 'Checking…' : 'Check licence'}</button></div>
        <div><strong>Reporting (Cloud Sync)</strong><span>{reportingStatus.available === true
          ? `On${reportingStatus.last_success_at || reportingStatus.last_synced_at || reportingStatus.last_run_at ? ` · last sync ${localDate(String(reportingStatus.last_success_at || reportingStatus.last_synced_at || reportingStatus.last_run_at))}` : ''}`
          : reportingStatus.available === false ? 'Not available on this Bar' : 'Not checked yet'}</span><button type="button" className="bar-recovery-button" disabled={purposeBusy} onClick={() => { setPurposeBusy(true); void loadPurposeRows().finally(() => setPurposeBusy(false)) }}>Refresh</button></div>
        <div><strong>Encrypted backup (Cloud Sync)</strong><span>{cloudSummaryLine}</span><button type="button" className="bar-recovery-button" onClick={openCloudSetup}>Manage</button></div>
      </div>
      <div className="bar-recovery-actions">
        <button type="button" className="bar-recovery-button bar-recovery-button--primary" disabled={protection.nextAction.target === 'none'} onClick={(event) => runNextAction(event.currentTarget)}>{protection.nextAction.label}</button>
        <a className="bar-recovery-button bar-recovery-emergency-link" href="#bar-recovery-emergency">I need to recover my Bar</a>
      </div>
      {protection.nextAction.hint && <p className="bar-recovery-help">{protection.nextAction.hint}</p>}
    </section>
    <div className="bar-recovery-summary bar-recovery-protection" aria-label="Protection">
      <div className="bar-recovery-card">
        <span>Backup on this PC</span>
        <strong>{backupState === 'loading' ? 'Checking…' : backupState !== 'verified' ? 'Unknown — status unavailable' : backupSchedule.latest_backup_at ? `Latest verified: ${localDate(backupSchedule.latest_backup_at)}` : 'No backup recorded yet'}</strong>
        <small>Covers a database problem on a healthy computer. {backupState === 'verified' ? `Schedule ${backupHealth} · last successful run ${lastSuccessfulRun}.` : 'Backup status could not be verified — differs from “no backups”.'}{readState === 'verified' && restoreEvidenceStatus === 'verified' ? ` Last isolated restore verified ${localDate(lastRestore.completed_at)}.` : ''}{record(backupSnapshot.disk).backup_state === 'critical' ? ` Backup drive critically full${typeof record(backupSnapshot.disk).backup_free_bytes === 'number' ? ` (${(Number(record(backupSnapshot.disk).backup_free_bytes) / 1024 ** 3).toFixed(1)} GB free)` : ''} — copy backups to another drive; trading continues.` : record(backupSnapshot.disk).backup_state === 'warning' ? ' Backup drive space is low — copy backups to another drive soon.' : ''}</small>
        <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || readState !== 'verified' || !recoveryIdentityReady} onClick={(event) => void openAudit('base', event.currentTarget)}>Back up now</button>
      </div>
      <div className="bar-recovery-card">
        <span>Copy on another drive</span>
        <strong>{readState !== 'verified' || recoveryCopyState === 'unknown' ? 'Unknown' : recoveryCopyState === 'available' ? 'Recovery set present' : recoveryCopyState === 'incomplete' ? 'Recovery set incomplete' : recoveryCopyState === 'none' ? 'No recovery set yet' : 'Destination not configured'}</strong>
        <small>Covers losing this PC’s disk. {readState === 'verified' ? String(recoveryCopy.message || 'Choose a separate folder, then copy the recovery set off this PC. A folder on the same disk does not survive PC loss.') : 'Recovery-set copy status could not be verified.'}{status.copy_destination ? ` Destination: ${String(status.copy_destination)} — a configured folder alone does not prove a separate physical drive; confirm the drive before relying on this copy.` : ''}</small>
        {destinationNotice && <small role="status">{destinationNotice}</small>}
        {!status.copy_destination
          ? <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || readState !== 'verified'} onClick={chooseRecoveryDestination}>Choose recovery folder…</button>
          : <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || readState !== 'verified'} onClick={(event) => void openAudit('copy', event.currentTarget)}>Copy to another drive</button>}
      </div>
      <div className="bar-recovery-card">
        <span>Standby PC</span>
        <strong>{standbyEnrollmentState}</strong>
        <small>Covers loss of the main server when a second PC is enrolled as its standby. {replicationState === 'verified' ? `Exact enrolled replica: ${enrolledStandby ? enrolledStandby.applicationName : 'none recorded this session'}.` : 'Standby status could not be verified. An ordinary till is not a standby.'}</small>
        <button type="button" className="bar-recovery-button" disabled={!scopeFingerprint || replicationState === 'loading'} onClick={() => void refreshReplication()}>{replicationState === 'loading' ? 'Checking…' : 'Refresh standby status'}</button>
      </div>
      <div className="bar-recovery-card">
        <span>Cloud backup</span>
        <strong>{cloudCardStatus}</strong>
        <small>{cloudStage === 'setup_required' ? "Cloud backup hasn't been set up for this Bar. Your till can still trade." : cloudStage === 'read_failed' ? 'Cloud status could not be read. Nothing is assumed protected.' : cloudStage === 'protected' ? `Last recoverable ${localDate(cloudRecovery.last_recoverable_at)}. Cloud backup is optional and never blocks trading.` : cloudStage === 'first_backup' ? 'Linked to a verified recovery account. No recoverable cloud point is confirmed yet.' : cloudStage === 'link' ? 'Signed in to a recovery account that is not linked to this Bar yet.' : cloudStage === 'create_or_sign_in' ? 'Sign in to a separate recovery account to check cloud protection.' : 'Covers site-wide loss (Supabase). Cloud backup is optional and never blocks trading.'}{blocked ? ' The Bar owner completes cloud setup.' : ''}</small>
        {cloudStage === 'checking' ? <button type="button" className="bar-recovery-button" disabled>Checking…</button>
          : cloudStage === 'read_failed' ? <button type="button" className="bar-recovery-button" disabled={!scopeFingerprint} onClick={() => void refreshCloudRecovery()}>Retry</button>
          : (cloudStage === 'protected' || cloudStage === 'first_backup') && recoveryAuthConfig.upload_available === true
            ? <button type="button" className="bar-recovery-button" disabled={blocked || cloudUploadBusy || recoveryAuthBusy || cloudRecoveryState !== 'verified'} onClick={() => void uploadCloudRecoveryNow()}>{cloudUploadBusy ? 'Uploading…' : cloudStage === 'protected' ? 'Back up now' : 'Create first backup'}</button>
            : <button type="button" id="bar-cloud-card-action" className="bar-recovery-button" onClick={openCloudSetup}>{cloudStage === 'setup_required' ? 'Review setup' : cloudStage === 'link' ? 'Link this Bar' : cloudStage === 'first_backup' ? 'Create first backup' : cloudStage === 'protected' ? 'Review status' : 'Set up cloud backup'}</button>}
      </div>
    </div>
    {(statusState === 'unavailable' || backupState === 'unavailable') && <p role="status" className="bar-recovery-help">Recovery status unavailable. Try again with Refresh status above — if it still fails, send the support code from Status details for support.</p>}
    {cloudSetupOpen && <section className="bar-recovery-cloud-stage" aria-labelledby="bar-cloud-stage-title">
      <div className="bar-recovery-actions">
        <h3 id="bar-cloud-stage-title" tabIndex={-1} ref={cloudStageHeadingRef}>{cloudStageTitle}</h3>
        <button type="button" className="bar-recovery-button" onClick={() => { setCloudSetupOpen(false); document.getElementById('bar-cloud-card-action')?.focus() }}>Close</button>
      </div>
      {!recoveryAuthSession && record(recoveryAuthConfig.service_session).signed_in === true && <div role="status" className="bar-recovery-pending"><strong>A protected recovery session is still stored by this Bar service.</strong> Sign in as the local Bar owner to review or remove it. <button type="button" className="bar-recovery-button" onClick={() => void revokeSavedServiceSession()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Removing…' : 'Remove protected service session'}</button></div>}
      {recoveryAuthSession && <p className="bar-recovery-help">Recovery account: <strong>{recoveryAuthSession.email}</strong>{record(recoveryAuthConfig.service_session).signed_in === true ? ' · protected automatic-upload session saved on this Bar service' : ''} <button type="button" className="bar-recovery-button" onClick={() => void signOutRecoveryAccount()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Signing out…' : 'Sign out and remove saved session'}</button></p>}
      {cloudStage === 'checking' && <p role="status" className="bar-recovery-help">Checking the authenticated cloud-recovery status…</p>}
      {cloudStage === 'read_failed' && <>
        <p role="alert" className="bar-recovery-alert">Read failed — cloud backup status could not be checked. Nothing is assumed protected. Local trading is unaffected.</p>
        <button type="button" className="bar-recovery-button" disabled={!scopeFingerprint || cloudRecoveryState === 'loading'} onClick={() => void refreshCloudRecovery()}>Retry</button>
      </>}
      {cloudStage === 'setup_required' && <>
        <p role="status" className="bar-recovery-help">Cloud backup hasn’t been set up for this Bar. Your till can still trade. Ask support to complete backup setup.</p>
        <button type="button" className="bar-recovery-button" disabled={!scopeFingerprint || cloudRecoveryState === 'loading'} onClick={() => void refreshCloudRecovery()}>{cloudRecoveryState === 'loading' ? 'Checking…' : 'Review status'}</button>
      </>}
      {cloudStage === 'create_or_sign_in' && <>
        <p className="bar-recovery-help">Use a separate verified recovery account — not your local Bar sign-in. Creating an account does not link it to this Bar.</p>
        <div className="bar-recovery-grid">
          <label className="bar-recovery-label">Recovery account email<input type="email" autoComplete="email" value={recoveryEmail} onChange={event => setRecoveryEmail(event.target.value)} disabled={blocked || recoveryAuthBusy} /></label>
          <label className="bar-recovery-label">Recovery account password<input type="password" autoComplete="current-password" value={recoveryPassword} onChange={event => setRecoveryPassword(event.target.value)} disabled={blocked || recoveryAuthBusy} /></label>
        </div>
        <div className="bar-recovery-actions">
          <button type="button" className="bar-recovery-button" onClick={() => void signInRecoveryAccount()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Signing in…' : 'Sign in to recovery account'}</button>
          <button type="button" className="bar-recovery-button" onClick={() => void createRecoveryAccount()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Creating…' : 'Create recovery account'}</button>
        </div>
        {recoveryVerificationPending && <div>
          <p className="bar-recovery-help">Verify your email: enter the code sent to your recovery account email, and re-enter the password above so this PC can save a protected session. The password is kept only in this screen’s memory.</p>
          <div className="bar-recovery-grid">
            <label className="bar-recovery-label">Email verification code<input inputMode="numeric" autoComplete="one-time-code" value={recoveryEmailCode} onChange={event => setRecoveryEmailCode(event.target.value.replace(/\D/g, '').slice(0, 10))} disabled={blocked || recoveryAuthBusy} /></label>
            <div className="bar-recovery-actions">
              <button type="button" className="bar-recovery-button" onClick={() => void verifyRecoveryEmail()} disabled={blocked || recoveryAuthBusy}>{recoveryAuthBusy ? 'Verifying…' : 'Verify email code'}</button>
              <button type="button" className="bar-recovery-button" onClick={() => void resendRecoveryVerification()} disabled={blocked || recoveryAuthBusy}>Resend verification</button>
            </div>
          </div>
        </div>}
      </>}
      {cloudStage === 'link' && <div role="status" className="bar-recovery-pending">
        <strong>This recovery account is not linked to this Bar.</strong> No matching email or sign-in is treated as a link. Linking requires the signed-in local Bar owner and a protected authority signature for this exact Bar.
        {recoveryAuthSession && <button type="button" className="bar-recovery-button mt-2" onClick={() => void linkRecoveryAccountToBar()} disabled={blocked || recoveryAuthBusy || recoveryAuthConfig.owner_link_available !== true}>{recoveryAuthBusy ? 'Checking owner link…' : 'Link verified account to this Bar'}</button>}
        {recoveryAuthConfig.owner_link_available !== true && <span className="block mt-1">{recoveryAuthConfig.owner_link_reason || 'The protected local authority-signing provider is not provisioned; linking is unavailable.'}</span>}
        <span className="block mt-1">Local trading and offline recovery remain independent.</span>
      </div>}
      {(cloudStage === 'first_backup' || cloudStage === 'protected') && <div>
        <p className="bar-recovery-help">{cloudStage === 'protected' ? `Protected — last recoverable ${localDate(cloudRecovery.last_recoverable_at)}. Reporting uploads are not backups.` : 'Linked, but no recoverable cloud point is confirmed yet. Creating the first backup changes that only when the receiver confirms it.'}</p>
        <button type="button" className="bar-recovery-button" onClick={() => void uploadCloudRecoveryNow()} disabled={blocked || cloudUploadBusy || recoveryAuthBusy || recoveryAuthConfig.upload_available !== true || cloudRecoveryState !== 'verified'}>{cloudUploadBusy ? 'Uploading or resuming…' : cloudStage === 'protected' ? 'Back up now' : 'Create first backup'}</button>
        {recoveryAuthConfig.upload_available !== true && <p className="bar-recovery-help">{recoveryAuthConfig.upload_reason || 'Automatic upload is unavailable until the protected signing provider and full local recovery inventory are provisioned.'}</p>}
        {cloudUploadMessage && <p role="status" className="bar-recovery-help">{cloudUploadMessage}</p>}
        {cloudUploadError && <p role="alert" className="bar-recovery-alert">{cloudUploadError} The retry keeps the same request ID; do not start a second package.</p>}
      </div>}
      {recoveryAuthError && <p role="alert" className="bar-recovery-alert">{recoveryAuthError}</p>}
      {recoveryAuthMessage && <p role="status" className="bar-recovery-pending">{recoveryAuthMessage}</p>}
      <details className="bar-recovery-details"><summary>Details for support</summary>
        {automaticUploadLabel && <p className="bar-recovery-help"><strong>Local scheduled backup: {automaticUploadLabel}</strong>{typeof automaticUploadStatus.last_recoverable_at === 'string' && <span className="block">Last scheduler-confirmed recoverable time: {localDate(automaticUploadStatus.last_recoverable_at)}.</span>}{typeof automaticUploadStatus.next_due_at === 'string' && <span className="block">Next scheduled attempt: {localDate(automaticUploadStatus.next_due_at)}.</span>}{typeof automaticUploadStatus.reason === 'string' && <span className="block">{automaticUploadStatus.reason}</span>}{Array.isArray(automaticUploadStatus.missing_primitives) && automaticUploadStatus.missing_primitives.length > 0 && <span className="block">Still needed: {automaticUploadStatus.missing_primitives.filter((item): item is string => typeof item === 'string').join('; ')}.</span>}{typeof automaticUploadStatus.last_error === 'string' && automaticUploadStatus.last_error && <span className="block" role="alert">Last attempt: {automaticUploadStatus.last_error}</span>}</p>}
        {cloudRecoveryError && <p className="bar-recovery-help">Status check: {cloudRecoveryError}</p>}
        {typeof recoveryAuthConfig.reason === 'string' && recoveryAuthConfig.reason && <p className="bar-recovery-help">Setup: {recoveryAuthConfig.reason}</p>}
        {cloudRecoveryState === 'verified' && <div className="bar-recovery-list">
          <div><strong>Cloud recovery</strong><span>{cloudRecovery.status === 'protected' ? 'Protected' : cloudRecovery.status === 'stale' ? 'Out of date' : 'Not protected'}</span></div>
          <div><strong>Last recoverable cloud time</strong><span>{typeof cloudRecovery.last_recoverable_at === 'string' ? localDate(cloudRecovery.last_recoverable_at) : 'Not confirmed'}</span></div>
          <div><strong>Owner link</strong><span>{cloudRecovery.owner_link === 'verified' ? 'Linked to verified account' : 'Not configured'}</span></div>
          <div><strong>Receiver-reported automatic upload</strong><span>{cloudRecovery.automatic_backup === 'enabled' ? 'Enabled' : 'Not reported'}</span></div>
          <div><strong>Pending recovery packages</strong><span>{typeof cloudRecovery.pending_packages === 'number' ? String(cloudRecovery.pending_packages) : 'Unknown'}</span></div>
          {typeof cloudRecovery.reason === 'string' && cloudRecovery.reason && <div><strong>Receiver note</strong><span>{cloudRecovery.reason}</span></div>}
          {typeof cloudRecovery.last_error === 'string' && cloudRecovery.last_error && <div><strong>Last cloud recovery error</strong><span>{cloudRecovery.last_error}</span></div>}
        </div>}
        <p className="bar-recovery-help"><strong>Offsite protection.</strong> Lets this Bar save encrypted backups to your recovery account without you staying signed in. It renews automatically, expires if the Bar stops using it, and you can turn it off here. Local trading is never affected.</p>
        {checkpointSessionState === 'loading' && <p role="status">Checking offsite protection…</p>}
        {checkpointSessionState === 'unavailable' && <>
          <p role="alert" className="bar-recovery-alert">{checkpointSessionError || 'Offsite protection status is unavailable.'}</p>
          <button type="button" className="bar-recovery-button" onClick={() => void refreshCheckpointSession()}>Try again</button>
        </>}
        {checkpointSessionState === 'verified' && <>
          <p role="status">{checkpointSession.enabled === true ? 'Offsite protection is on.' : 'Offsite protection is off.'}</p>
          {checkpointSessionError && <p role="alert" className="bar-recovery-alert">{checkpointSessionError}</p>}
          <button type="button" className="bar-recovery-button mt-2" disabled={blocked || checkpointSessionBusy} onClick={() => void changeCheckpointSession(checkpointSession.enabled !== true)}>{checkpointSessionBusy ? 'Saving…' : checkpointSession.enabled === true ? 'Turn off offsite protection' : 'Turn on offsite protection'}</button>
        </>}
      </details>
    </section>}
    <h3 id="bar-recovery-emergency" className="bar-recovery-section-title">Recover this Bar</h3>
    <div className="bar-recovery-summary bar-recovery-incidents" aria-label="Recover this Bar">
      <div className="bar-recovery-card"><span>Main server failed — standby survived</span><strong>Keep every server stopped for trading until fencing is verified</strong><small>Guidance checks the enrolled standby’s identity and replay first. Forced promotion stays unavailable until a verified fence proof for the old host and its storage exists — an owner acknowledgement alone never promotes a copy. Tills reconnect only after reconciliation by original operation IDs.</small><button type="button" className="bar-recovery-button" onClick={() => { const el = document.getElementById('bar-lan-standby'); if (el) { (el as HTMLDetailsElement).open = true; el.scrollIntoView({ behavior: 'smooth', block: 'start' }) } void refreshReplication() }}>Open standby guidance</button></div>
      <div className="bar-recovery-card"><span>Restore on a replacement PC</span><strong>Use Welcome → Restore an existing Bar on the new PC</strong><small>Restore from a separate-drive copy or an approved cloud recovery point on the replacement computer, verify it in isolation first, and only then activate it as the main server. This screen cannot make a replacement writable.</small><button type="button" className="bar-recovery-button" onClick={() => void window.api.barLocal.showWorkspaceChooser?.()}>Go to Welcome / Restore an existing Bar</button></div>
    </div>
    <section className="bar-recovery-guidance" aria-label="If something has gone wrong">
      <h4 className="bar-recovery-section-title">If something has gone wrong</h4>
      <div className="bar-recovery-list">
        {incidentGuidance.map((entry) => <div key={entry.id}><strong>{entry.title}</strong><span>What happened: {entry.happened}</span><span>Preserved: {entry.preserved}</span><span>Next safe step: {entry.next}</span></div>)}
      </div>
    </section>
    <details id="bar-lan-standby" className="bar-recovery-details" onToggle={event => {
      if (event.currentTarget.open) void refreshReplication()
    }}>
      <summary>LAN standby and failover status</summary>
      <div className="bar-recovery-actions">
        <p className="bar-recovery-help">This checks PostgreSQL replication on the current Bar. A standby is a separate recovery copy, not a till, and status alone does not qualify safe takeover.</p>
        <button type="button" className="bar-recovery-button" onClick={() => void refreshReplication()} disabled={!scopeFingerprint || replicationState === 'loading'}>
          {replicationState === 'loading' ? 'Checking…' : 'Refresh standby status'}
        </button>
      </div>
      {replicationState === 'idle' && <p role="status" className="bar-recovery-help">Standby status has not been checked.</p>}
      {replicationState === 'loading' && <p role="status" className="bar-recovery-help">Checking the authenticated local replication status…</p>}
      {replicationState === 'unavailable' && <p role="alert" className="bar-recovery-alert">LAN standby status is unavailable. Refresh or confirm that this local service supports replication status. No replica count or failover readiness is assumed.</p>}
      <div className="bar-recovery-list" aria-label="Standby enrollment state">
        <div><strong>Standby enrollment</strong><span>{standbyEnrollmentState}</span></div>
        <div><strong>Acknowledgement policy</strong><span>{replicationState === 'verified' ? acknowledgementDetail : 'Unknown · verified PostgreSQL policy not read'}</span></div>
      </div>
      {replicationState === 'verified' && <>
        <div className="bar-recovery-list">
          <div><strong>Database role</strong><span>{String(replicationReport.role) === 'primary' ? 'Primary' : String(replicationReport.role) === 'standby' ? 'Standby' : 'Unknown'}</span></div>
          <div><strong>Streaming standby links</strong><span>{String(replicationReport.role) === 'primary'
            ? streamingListReadable ? `${streamingStandbys.length} reported by PostgreSQL` : 'Unknown · PostgreSQL list could not be read'
            : String(replicationReport.role) === 'standby' ? 'Not reported from a standby host' : 'Not confirmed'}</span></div>
          <div><strong>Observed synchronous settings</strong><span>{`commit=${synchronousCommit || 'unknown'} · targets=${synchronousTargets}`}</span></div>
          <div><strong>Aggregate replication health · caught-up standbys (not exact standby confirmation)</strong><span>{String(replicationReport.role) === 'primary' && streamingListReadable ? String(caughtUpStandbys) : 'Not confirmed from this host'}</span></div>
          <div><strong>Automatic failover</strong><span>{record(replicationReport.automatic_failover).verified === true ? 'Service reports verified' : 'Not verified'}</span></div>
        </div>
        {String(replicationReport.role) === 'primary' && streamingListReadable && streamingStandbys.length === 0 && <p role="status" className="bar-recovery-pending">PostgreSQL reports no connected streaming standbys for this primary.</p>}
        {record(replicationReport.automatic_failover).verified !== true && <p className="bar-recovery-help">{String(record(replicationReport.automatic_failover).detail || 'Automatic failover is not verified.')}</p>}
        {replicationLimitations.length > 0 && <ul className="bar-recovery-help">{replicationLimitations.slice(0, 4).map((item, index) => <li key={index}>{item}</li>)}</ul>}
        <p className="bar-recovery-help">Synchronous settings are observed from the service’s administrative connection. They do not prove that every Bar transaction used synchronous acknowledgement or that both standbys confirmed a commit. Ordinary tills are not replicas.</p>
      </>}

      <form className="bar-recovery-label" onSubmit={event => { event.preventDefault(); void submitStandbyEnrollment() }} aria-label="Enroll a real standby PC">
        {failoverState && failoverState.fenced === true && <div className="bar-recovery-pending">
          <strong>This computer has been superseded</strong>
          <p role="alert" className="bar-recovery-alert">Another computer was promoted as the main server. This copy is fenced and cannot accept sales. To keep it as a backup, enroll it as a standby of the new main server below. To make it main again, a verified fence proof for the currently promoted server is required first; forced promotion is unavailable until then.</p>
          <p className="bar-recovery-help">Fenced · promoted epoch {String(failoverState.promoted_epoch ?? 'unknown')} · this copy’s epoch {String(failoverState.fence_epoch ?? 'unknown')}{failoverState.fence_reason ? ` · ${String(failoverState.fence_reason)}` : ''}</p>
        </div>}
        <h3>Enroll a standby PC</h3>
        <p className="bar-recovery-help">
          Use this on the intended standby PC only, after its setup prerequisites are ready. No passwords, private keys or certificate contents are sent from this screen. Ordinary tills are not replicas.
        </p>
        <details className="bar-recovery-details"><summary>Setup prerequisites for support</summary>
          <p className="bar-recovery-help">PostgreSQL 17 tools, protected replication/admin secrets, trusted CA + TLS already provisioned, empty standby directory, Windows administrator approval, `enroll-standby.ps1`, `bar-replication.mjs`, compiled `dist`, `InstallDir`, `PgBin`, `NodePath`.</p>
        </details>
        <label className="bar-recovery-label">Primary server host or IP<input value={standbyPrimaryHost} onChange={event => setStandbyPrimaryHost(event.target.value)} placeholder="bar-primary.local" autoComplete="off" spellCheck={false} /></label>
        <label className="bar-recovery-label">Primary PostgreSQL port<input value={standbyPrimaryPort} onChange={event => setStandbyPrimaryPort(event.target.value)} placeholder="55432" inputMode="numeric" autoComplete="off" spellCheck={false} /></label>
        <label className="bar-recovery-label">Empty standby PostgreSQL data directory<input value={standbyDataDir} onChange={event => setStandbyDataDir(event.target.value)} placeholder="C:\ProgramData\Tsa Bonno\BarLocalStandby\pgdata" autoComplete="off" spellCheck={false} /></label>
        <label className="bar-recovery-label"><input type="checkbox" checked={standbyConfirm} onChange={event => setStandbyConfirm(event.target.checked)} /> Confirm full-database standby seeding on this PC after reviewing primary, directory, TLS + protected credentials. Existing data is never deleted.</label>
        {standbyEnrollError && <p role="alert" className="bar-recovery-alert">{standbyEnrollError}</p>}
        {standbyEnrollBlocker && <p role="alert" className="bar-recovery-alert">Blocker: {standbyEnrollBlocker}</p>}
        {standbyEnrollNotice && <p role="status" className="bar-recovery-pending">{standbyEnrollNotice}</p>}
        <button type="submit" className="bar-recovery-button bar-recovery-button--primary" disabled={standbyEnrollBusy || !scopeFingerprint || !standbyConfirm || !standbyPrimaryHost.trim() || !standbyDataDir.trim()}>{standbyEnrollBusy ? 'Enrollment pending…' : 'Enroll standby'}</button>
      </form>
      <details className="bar-recovery-details">
        <summary>Advanced · Owner: make this computer the main server (manual recovery only — automatic takeover not qualified)</summary>
        <p role="alert" className="bar-recovery-alert"><strong>Unavailable in this build.</strong> Forced promotion is turned off until a verified fence proof proves the old server and its storage cannot write. An owner confirmation alone cannot prove that, so this computer will not promote itself from this screen.</p>
        <p className="bar-recovery-help">Keeping an old server powered on - even disconnected - while this copy also trades could accept the same sales twice and lose money. Until a qualified fencing provider is provisioned, keep every server stopped for trading when the main server is lost, and use the verified planned replacement path (which fences the old primary over a verified connection before promoting) or an approved recovery provider. A returning old computer must be isolated before it can write; it is never assumed fenced without proof.</p>
        <div className="mt-3 grid gap-2">
          <label>Owner password<input type="password" value={promotePassword} onChange={event => setPromotePassword(event.target.value)} autoComplete="current-password" disabled /></label>
          <label>Reason<input value={promoteReason} onChange={event => setPromoteReason(event.target.value)} maxLength={500} placeholder="e.g. Main server motherboard failed; PC powered off" disabled /></label>
          <label>Type PROMOTE to confirm<input value={promoteConfirm} onChange={event => setPromoteConfirm(event.target.value)} disabled /></label>
          <label><input type="checkbox" checked={promoteAcknowledged} onChange={event => setPromoteAcknowledged(event.target.checked)} disabled /> I confirm the old main server is powered off and disconnected, and I accept that unrecovered sales may be lost.</label>
          <button type="button" className="bar-recovery-button" disabled aria-disabled="true" title="Unavailable until a verified fence proof for the old server is provisioned" onClick={() => void forcePromoteThisComputer()}>Unavailable — verified fence proof required</button>
        </div>
        {promoteError && <p role="alert" className="bar-recovery-alert">{promoteError}</p>}
        {promoteNotice && <p role="status" className="bar-recovery-pending">{promoteNotice}</p>}
      </details>
      <p className="bar-recovery-help">Standby enrollment alone does not qualify safe takeover. Till reconnection, Supabase recovery and shutdown upload remain separate.</p>
    </details>
    <p className="bar-recovery-help">A listed package or WAL timestamp does not prove recovery. A successful isolated restore drill is required; it leaves the live database unchanged.</p>
    <details id="bar-recovery-keys-section" className="bar-recovery-details">
      <summary>Offline recovery export (host unavailable)</summary>
      <p className="bar-recovery-help">Use this only when the paired Bar service host is definitely unreachable. A permission refusal or uncertain response will not switch to offline mode. Saving an offline package freezes this till’s local operation creation until it rejoins a verified promoted replacement. For replacement activation, use the one-use challenge saved from the fenced replacement; without it, the package is owner-authorized evidence only and cannot prove the latest till watermark.</p>
      <label className="bar-recovery-label"><input type="checkbox" checked={offlineRecoveryMode} onChange={event => {
        const enabled = event.target.checked
        setOfflineRecoveryMode(enabled)
        if (!enabled) {
          setOfflineCandidateId(''); setOfflineKeyBundle(null); setOfflineKeyBundleName(''); setOfflineKeyPassphrase('')
          setOfflineFreshnessChallenge(null); setOfflineFreshnessChallengeName('')
        }
      }} /> I understand this package authorizes recovery and will freeze this till until safe rejoin.</label>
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
        <label className="bar-recovery-label">One-use freshness challenge JSON<input type="file" accept="application/json,.json" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          setOfflineFreshnessChallenge(null); setOfflineFreshnessChallengeName('')
          if (!file) return
          if (file.size > 64 * 1024) { setError('The selected till-freshness challenge is too large. Choose the JSON saved by the fenced replacement.'); return }
          void file.text().then(text => {
            const parsed: unknown = JSON.parse(text)
            const challenge = record(parsed)
            if (challenge.format !== 'bar-local-replacement-till-watermark-challenge' || challenge.version !== 1
              || typeof challenge.candidate_id !== 'string' || typeof challenge.device_id !== 'string'
              || typeof challenge.challenge_id !== 'string' || typeof challenge.owner_signature !== 'string') {
              throw new Error('The selected file is not a replacement till-freshness challenge.')
            }
            if (offlineCandidateId.trim() && challenge.candidate_id !== offlineCandidateId.trim()) throw new Error('This challenge belongs to a different replacement candidate. Enter the matching candidate ID.')
            setOfflineFreshnessChallenge(challenge); setOfflineFreshnessChallengeName(file.name); setError('')
          }).catch(cause => setError(messageOf(cause, 'The till-freshness challenge could not be read.')))
        }} /></label>
        {offlineFreshnessChallengeName && <p className="bar-recovery-help">Selected in memory: {offlineFreshnessChallengeName} · till {String(offlineFreshnessChallenge?.device_id || 'unknown')} · expires {String(offlineFreshnessChallenge?.expires_at || 'unknown')}. It is cleared after this export attempt.</p>}
        <label className="bar-recovery-label">Recovery-key passphrase<input type="password" value={offlineKeyPassphrase} onChange={event => setOfflineKeyPassphrase(event.target.value)} autoComplete="new-password" /></label>
      </>}
      <h4 className="bar-recovery-section-title">Recovery keys and till exports for the replacement path</h4>
      <p className="bar-recovery-help">Restoring from cloud backup does not use these files: the verified recovery account escrows this Bar’s recovery keys. Export keys here only for the separate‑drive / owner‑held copy and the offline replacement path above. Keep saved keys — earlier backups still need them. Export keys only to a protected location separate from the database and backup drive. The passphrase is kept only in memory for this action and cleared afterward.</p>
      <label className="bar-recovery-label">Recovery key passphrase (at least 12 characters)<input id="bar-recovery-key-passphrase" type="password" autoComplete="new-password" value={passphrase} onChange={event => setPassphrase(event.target.value)} /></label>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || passphrase.length < 12} onClick={(event) => void openAudit('keys', event.currentTarget)}>Save encrypted recovery keys…</button>
      {(keyCheckPending || verifiedKeyCheck) && <div role="status" className={verifiedKeyCheck && !keyCheckPending ? 'bar-recovery-job' : 'bar-recovery-pending'}>
        {verifiedKeyCheck && !keyCheckPending
          ? <><strong>Recovery key verified for this Bar.</strong> <span>Checked {localDate(verifiedKeyCheck.checked_at)} · source: {verifiedKeyCheck.source}. This Bar’s service proved the reopened file unlocks this Bar’s backup and WAL keys. Keep the file separate from your backup drive. If a backup or WAL key is rotated, or this Bar’s authority changes, the check must be done again before this reads as verified.</span></>
          : <><strong>Recovery keys saved — check pending.</strong> <span>Saving the file does not prove it can unlock your backups. Reopen the exact file you saved, then enter its passphrase and choose Check; the local service verifies it against this Bar.</span></>}
        {keyCheckPending && <>
          <label className="bar-recovery-label">Check my recovery key — reopen the saved file<input type="file" accept="application/json,.json" aria-label="Check my recovery key file" onChange={handleRecoveryKeyCheckFile} /></label>
          {keyCheckBundle && keyCheckFileName && <span className="block mt-1">Selected: {keyCheckFileName}. The file contents and passphrase are not shown.</span>}
          {keyCheckBundle && <label className="bar-recovery-label">Recovery key passphrase for this check<input type="password" autoComplete="off" value={keyCheckPassphrase} onChange={event => setKeyCheckPassphrase(event.target.value)} /></label>}
          {keyCheckBundle && <button type="button" className="bar-recovery-button" disabled={blocked || busy || keyCheckBusy || !scopeFingerprint || keyCheckPassphrase.length < 12 || keyCheckPassphrase.length > 1024} onClick={() => void handleCheckRecoveryKey()}>{keyCheckBusy ? 'Checking…' : 'Check recovery key'}</button>}
        </>}
        {keyCheckNotice && <span className={keyCheckOutcome === 'mismatch' ? 'block mt-1 bar-recovery-alert' : 'block mt-1'}>{keyCheckNotice}</span>}
      </div>}
      <p className="bar-recovery-help">For online exports, the local service checks backup.manage authority. Offline export requires the separate owner recovery key and freezes this till until verified rejoin. The signed till journal contains redacted headers only. The encrypted recovery package is saved only to the selected file and never uploaded to cloud reporting. Separate-folder reachability is not physical separation evidence.</p>
      <div className="bar-recovery-actions">
        <button type="button" className="bar-recovery-button" disabled={blocked || busy || !scopeFingerprint} onClick={(event) => void openAudit('till-journal', event.currentTarget)}>Save signed till journal…</button>
        <button type="button" className="bar-recovery-button" disabled={busy || !scopeFingerprint} onClick={(event) => void openAudit('recovery-operations', event.currentTarget)}>Save encrypted recovery operations…</button>
      </div>
    </details>
    {recoveryOperationsKey && <div className="bar-recovery-job" role="region" aria-label="One-time till recovery key">
      <strong>Encrypted recovery package saved{record(recoveryOperationsFile).offline === true ? ' · till frozen until verified rejoin' : ''}:</strong> {String(recoveryOperationsFile.file_name || '')} · till {String(recoveryOperationsFile.device_id || '')} · {String(record(recoveryOperationsFile.sequence).row_count ?? 0)} operation snapshots.
      {recoveryOperationsFile.offline === true && <p className="mt-2">{typeof recoveryOperationsFile.freshness_challenge_id === 'string' ? `Device-signed post-fence watermark and durable hold included for challenge ${recoveryOperationsFile.freshness_challenge_id}.` : 'Owner-authorized evidence only. This package does not prove the latest journal watermark and cannot authorize replacement activation.'}</p>}
      <p className="mt-2">Record this one-time recovery key separately from the package. The package does not contain the key, and the key cannot be recovered after dismissal.</p>
      <output aria-label="One-time recovery key" className="mt-2 block select-all break-all font-mono">{recoveryOperationsKey}</output>
      <button type="button" className="bar-recovery-button mt-2" onClick={() => { setRecoveryOperationsKey(''); setRecoveryOperationsFile({}) }}>Dismiss and clear key</button>
      <p className="mt-2">Offline owner authorization also binds the full source-journal watermark and hash to the selected recovery candidate. The displayed sequence counts the package snapshots. Keep the original till and protected profile unchanged until the replacement confirms reconciliation.</p>
    </div>}
    <div id="bar-recovery-job-status">
      {pending && <p role="status" className="bar-recovery-pending">A recovery operation is saved and unresolved. This page checks its status without repeating it.{pollExhausted && <> Automatic checking has paused after repeated attempts — the saved request is kept unchanged. <button type="button" className="bar-recovery-button" onClick={() => { setPollExhausted(false); setPollNonce((current) => current + 1) }}>Check status now</button></>}</p>}
      {job.state && <p role="status" className="bar-recovery-job">Recovery job: {String(job.state)}{job.error ? ` — ${String(job.error)}` : ''}{savedJournalResult.verified === true ? ' — isolated restore verified; live database unchanged.' : ''}{Object.keys(savedJournalSequence).length > 0 ? ` · till ${String(savedJournalResult.device_id || '')} · sequence ${String(savedJournalSequence.first)}–${String(savedJournalSequence.last)} (${String(savedJournalSequence.row_count)} rows) · ${String(savedJournalResult.file_name || 'saved file')}` : ''}</p>}
    </div>

    <h3 className="bar-recovery-section-title">More recovery details</h3>
    <details className="bar-recovery-details">
      <summary>Local database backup packages</summary>
      {backupState !== 'verified'
        ? <p className="bar-recovery-help">The encrypted backup package list could not be verified. It is not treated as empty; refresh before relying on existing backups.</p>
        : !Array.isArray(backupSnapshot.packages)
          ? <p className="bar-recovery-help">The local service did not return a verifiable backup package list. Nothing is assumed about existing backups.</p>
          : backupSnapshot.packages.length === 0
            ? <p className="bar-recovery-help">The encrypted backup package list was verified and is empty. No database backup has been recorded in the configured destination yet.</p>
            : <div className="bar-recovery-list">{backupSnapshot.packages.map((item, index) => {
              const row = record(item)
              const encryption = record(row.encryption)
              return <div key={String(row.file_name || index)}><strong>{String(row.file_name || 'Backup package')}</strong><span>{row.label ? `${String(row.label)} · ` : ''}{localDate(row.created_at)} · {String(row.bytes ?? '—')} bytes · SHA-256 {String(row.sha256 || 'not reported').slice(0, 16)}… · {typeof encryption.algorithm === 'string' ? encryption.algorithm : 'encryption not reported'}</span></div>
            })}</div>}
      <p className="bar-recovery-help">These encrypted backup packages are separate from PITR recovery bases and isolated restore drills. A listed package is not restore evidence; a successful isolated drill is still required.</p>
    </details>

    <details id="bar-recovery-history" className="bar-recovery-details">
      <summary>Backup history and verification</summary>
      {readState !== 'verified' ? <p className="bar-recovery-help">Recovery-point history is unavailable until the authenticated status read succeeds.</p>
        : packages.length === 0 ? <p className="bar-recovery-help">No recovery points are recorded yet. Create a recovery base after backup storage is configured.</p>
          : <><div className="bar-recovery-list">{timelinePage.items.map((item, index) => {
            const matches = recoveryIdentityReady && item.database_matches_current === true && identity(item.system_identifier) === currentSystemIdentifier && String(item.postgres_major || '') === currentPostgresMajor
            return <div key={String(item.id || index)}><strong>{String(item.created_at || 'Date unavailable')}</strong><span>{item.authenticated === true ? 'Manifest authenticated' : 'Not authenticated'} · PostgreSQL {String(item.postgres_major || 'unknown')} · {item.system_identifier ? `cluster ${String(item.system_identifier)}` : 'cluster identity unavailable'} · {matches ? 'matches current Bar' : 'database or cluster identity not confirmed for this Bar'} · {String(item.bytes ?? '—')} bytes</span></div>
          })}</div>{timelinePage.hasMore && <button type="button" className="bar-recovery-button" onClick={() => setTimelineLimit((current) => current + RECOVERY_TIMELINE_PAGE_SIZE)}>Show older recovery points ({timelinePage.items.length} of {timelinePage.total} shown)</button>}</>}
      {readState === 'verified' && <p className="bar-recovery-help">Recovery bases are separate from the encrypted backup packages shown in Local database backup. A base is not a verified restore point until a drill succeeds.</p>}
    </details>

    <details id="bar-point-in-time" className="bar-recovery-details">
      <summary>Advanced recovery, WAL and point in time</summary>
      <p className="bar-recovery-help">An isolated verification restores to a temporary database and leaves the live Bar untouched. It does not replace a live database. Select the target time explicitly in {timezone}; the request is sent with an unambiguous UTC offset.</p>
      <div className="bar-recovery-grid">
        <label className="bar-recovery-label">Authenticated recovery base<select id="bar-recovery-base-select" value={base} onChange={event => setBase(event.target.value)} disabled={readState !== 'verified' || !recoveryIdentityReady}><option value="">Choose a base for this Bar</option>{packages.filter(item => item.authenticated === true && typeof item.id === 'string').map(item => {
          const matches = recoveryIdentityReady && item.database_matches_current === true && identity(item.system_identifier) === currentSystemIdentifier && String(item.postgres_major || '') === currentPostgresMajor
          return <option key={String(item.id)} value={String(item.id)} disabled={!matches}>{String(item.created_at || 'Date unavailable')} · PostgreSQL {String(item.postgres_major || 'unknown')} · {matches ? 'same database and cluster' : 'different or unknown database/cluster identity'}</option>
        })}</select></label>
        <label className="bar-recovery-label">Target date and time<input type="datetime-local" value={target} onChange={event => setTarget(event.target.value)} /></label>
      </div>
      <p className="bar-recovery-help">Selected device timezone: {timezone}. The saved request stores the resolved UTC timestamp.</p>
      <button type="button" className="bar-recovery-button" disabled={blocked || busy || pending || !base || !target || !selectedBaseMatchesCurrent || readState !== 'verified'} onClick={(event) => void openAudit('drill', event.currentTarget)}>Verify isolated recovery to selected time</button>
    </details>


    <details className="bar-recovery-details">
      <summary>Replacement host coverage and known gaps</summary>
      <ul className="bar-recovery-help bar-recovery-coverage">
        <li><strong>Database and WAL:</strong> {readState !== 'verified' ? 'Status unknown.' : `${packages.length} authenticated recovery package(s); configured database ${String(status.database_name || 'name not supplied')}; PostgreSQL ${currentPostgresMajor || 'version unknown'}; current cluster ${currentSystemIdentifier || 'identity unknown'}; WAL archive ${archive.available === false ? 'status unavailable' : archive.enabled === true ? 'enabled' : archive.enabled === false ? 'disabled' : 'not confirmed'}, last segment ${archiveAge}. The latest signed second-copy set lists ${String(recoveryCopy.wal_files ?? 'unknown')} WAL file(s). A gap-free chain is proven only by a successful point-in-time restore.`}</li>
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
    {auditIntent && <div className="bar-recovery-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeAuditDialog() }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bar-recovery-audit-title"
        className="bar-recovery-dialog"
        onKeyDown={handleAuditDialogKeyDown}
      >
        <h3 id="bar-recovery-audit-title" className="bar-recovery-section-title">{RECOVERY_AUDIT_ACTION_META[auditIntent.action].title}</h3>
        <p>{RECOVERY_AUDIT_ACTION_META[auditIntent.action].consequence}</p>
        <p className="bar-recovery-help">Acting as <strong>{auditIntent.actorLabel}</strong>. The selection below is fixed for this confirmation; changing the Bar, outlet or operator will stop it before anything is sent.</p>
        <ul className="bar-recovery-help bar-recovery-coverage">
          {auditIntent.summary.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
        <label className="bar-recovery-label">Audit reason
          <textarea
            ref={auditReasonRef}
            rows={3}
            maxLength={500}
            value={auditReason}
            disabled={auditSubmitting}
            aria-describedby="bar-recovery-audit-reason-hint"
            placeholder="Why is this action being taken?"
            onChange={(event) => { setAuditReason(event.target.value); setAuditError('') }}
          />
        </label>
        <p id="bar-recovery-audit-reason-hint" className="bar-recovery-help">At least 8 characters, up to 500. Recorded with this action{auditReason.trim().length > 0 ? ` · ${auditReason.trim().length} character${auditReason.trim().length === 1 ? '' : 's'} entered` : ''}.</p>
        {auditError && <p role="alert" className="bar-recovery-alert">{auditError}</p>}
        <div className="bar-recovery-actions">
          <button type="button" className="bar-recovery-button" disabled={auditSubmitting} onClick={closeAuditDialog}>Cancel</button>
          <button type="button" className="bar-recovery-button bar-recovery-button--primary" disabled={auditSubmitting || !validateAuditReason(auditReason).ok} onClick={() => void confirmAudit()}>{auditSubmitting ? 'Working…' : RECOVERY_AUDIT_ACTION_META[auditIntent.action].confirmLabel}</button>
        </div>
        <p className="bar-recovery-help">Escape or Cancel closes this dialog and sends nothing. Once confirmed, leaving this screen does not cancel the operation.</p>
      </div>
    </div>}
  </section>
}
