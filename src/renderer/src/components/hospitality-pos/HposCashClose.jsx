// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, RefreshCw, ShieldCheck, WalletCards, XCircle } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl'
import { HposButton, HposNotice, HposPageHero } from './HposUi'
import HposCashupProofs from './HposCashupProofs'
import HposDrawerClose from './HposDrawerClose'
import { createLocalHposCashupApi, createLocalHposCloseReportApi } from './bar-local/hposCashupApi'
import { useSelfHealingRetry } from '../../utils/selfHealingRetry'
import { createLocalHposOpenChecksApi } from './bar-local/hposOpenChecksApi'
import { createLocalHposDrawerApi } from './bar-local/hposDrawerApi'
import { createBarLocalOutletAdminApi } from '../restaurant-accounting/barLocalOutletAdminApi'
import { cashupApprovalAllowed, formatRecordedMoney, getCashupEvidence } from './hposCashupState'

const amount = (value, currency) => formatRecordedMoney(value, currency)
// '' for one, 's' otherwise — used only for queue-count sentences.
const safePlural = (count) => (count === 1 ? '' : 's')

const submissionVariance = (submission) => getCashupEvidence(submission).variance
const businessDateKey = (date, timeZone) => new Intl.DateTimeFormat('en-CA', {
  timeZone: timeZone || 'Africa/Gaborone', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(date)
const localAuthorityScopeMatches = (left, right) => Boolean(left && right)
  && ['business_id', 'authority_id', 'authority_epoch', 'outlet_id', 'actor_staff_id', 'device_id', 'role']
    .every((key) => left[key] === right[key])
const CLOSE_REPORT_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const CLOSE_REPORT_SIGNED_MONEY = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/
const closeReportMoneyCents = (value) => {
  if (typeof value !== 'string' || !CLOSE_REPORT_SIGNED_MONEY.test(value)) return null
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2))
  return negative ? -cents : cents
}
const closeReportCountMatches = (approval, kind, expectedValue) => {
  const prefix = kind === 'card' ? 'card' : 'mobile_money'
  const expected = closeReportMoneyCents(approval?.[`expected_${prefix}_at_count`])
  const counted = closeReportMoneyCents(approval?.[`operator_counted_${prefix}`])
  const difference = closeReportMoneyCents(approval?.[`${prefix}_difference`])
  const reportExpected = closeReportMoneyCents(typeof expectedValue === 'number' && Number.isFinite(expectedValue)
    ? String(expectedValue) : expectedValue)
  return approval?.[`${prefix}_count_evidence_status`] === 'manager_approved_operator_count'
    && expected !== null && expected === reportExpected
    && counted !== null && difference !== null && difference === counted - expected
    && (kind !== 'card' || approval.card_provider_acknowledged === null)
}
const closeReportManualCountRequirements = (report) => {
  const external = report?.external_settlement
  if (!external) {
    return { cardRequired: false, mobileRequired: false, invalid: true, missing: false }
  }
  if (external.status === 'no_external_tenders') {
    const approval = report?.report_approval?.status === 'manager_approved' ? report.report_approval : {}
    const validEmpty = external.evidence_only === true && external.provider_acknowledged === null
      && external.external_tender_entry_count === 0
      && (approval.operator_counted_card === null || approval.operator_counted_card === undefined)
      && (approval.operator_counted_mobile_money === null || approval.operator_counted_mobile_money === undefined)
      && (approval.expected_card_at_count === null || approval.expected_card_at_count === undefined)
      && (approval.expected_mobile_money_at_count === null || approval.expected_mobile_money_at_count === undefined)
      && (approval.card_difference === null || approval.card_difference === undefined)
      && (approval.mobile_money_difference === null || approval.mobile_money_difference === undefined)
      && approval.external_settlement_acknowledged !== true
    return { cardRequired: false, mobileRequired: false, invalid: !validEmpty, missing: false }
  }
  if (external.status !== 'unverified_external') {
    return { cardRequired: false, mobileRequired: false, invalid: true, missing: false }
  }
  const mobileCount = external.mobile_money_tender_entry_count
  const totalCount = external.external_tender_entry_count
  const cardCountFieldPresent = external.card_tender_entry_count !== null && external.card_tender_entry_count !== undefined
  const cardCount = Number.isSafeInteger(external.card_tender_entry_count)
    ? external.card_tender_entry_count
    : Number.isSafeInteger(totalCount) && Number.isSafeInteger(mobileCount) ? totalCount - mobileCount : null
  if (external.evidence_only !== true || external.provider_acknowledged !== null
      || !Number.isSafeInteger(totalCount) || totalCount < 1
      || !Number.isSafeInteger(mobileCount) || mobileCount < 0
      || (cardCountFieldPresent && (!Number.isSafeInteger(external.card_tender_entry_count) || external.card_tender_entry_count < 0))
      || !Number.isSafeInteger(cardCount) || cardCount < 0
      || (Number.isSafeInteger(totalCount) && cardCount + mobileCount !== totalCount)) {
    return { cardRequired: false, mobileRequired: false, invalid: true, missing: false }
  }
  const approval = report?.report_approval?.status === 'manager_approved' ? report.report_approval : {}
  const cardRequired = cardCount > 0
  const mobileRequired = mobileCount > 0
  const cardValid = !cardRequired || closeReportCountMatches(approval, 'card', external.expected_card)
  const mobileValid = !mobileRequired || closeReportCountMatches(approval, 'mobile_money', external.expected_mobile_money)
  const hasCardEvidence = ['expected_card_at_count', 'operator_counted_card', 'card_difference']
    .some((key) => approval[key] !== null && approval[key] !== undefined)
  const hasMobileEvidence = ['expected_mobile_money_at_count', 'operator_counted_mobile_money', 'mobile_money_difference']
    .some((key) => approval[key] !== null && approval[key] !== undefined)
  return {
    cardRequired,
    mobileRequired,
    invalid: (!cardRequired && hasCardEvidence)
      || (!mobileRequired && hasMobileEvidence)
      || (cardRequired && hasCardEvidence && !cardValid)
      || (mobileRequired && hasMobileEvidence && !mobileValid),
    missing: (cardRequired && !cardValid && !hasCardEvidence)
      || (mobileRequired && !mobileValid && !hasMobileEvidence)
  }
}
const closeReportManualDraftComplete = (report, cardDraft, mobileDraft) => {
  const requirements = closeReportManualCountRequirements(report)
  if (requirements.invalid) return false
  const external = report?.external_settlement
  if (external?.status === 'no_external_tenders') return !requirements.missing
  if (external?.status !== 'unverified_external') return false
  const approval = report?.report_approval?.status === 'manager_approved' ? report.report_approval : {}
  const matches = (kind, draft, required) => {
    if (!required) return true
    const prefix = kind === 'card' ? 'card' : 'mobile_money'
    const saved = approval[`operator_counted_${prefix}`]
    const raw = saved !== null && saved !== undefined ? String(saved) : String(draft || '')
    const counted = closeReportMoneyCents(raw)
    const expectedValue = external[`expected_${prefix}`]
    const expected = closeReportMoneyCents(typeof expectedValue === 'number' && Number.isFinite(expectedValue)
      ? String(expectedValue) : expectedValue)
    const editedSaved = saved !== null && saved !== undefined && String(draft || '') !== ''
      && closeReportMoneyCents(String(draft)) !== closeReportMoneyCents(String(saved))
    return counted !== null && expected !== null && !editedSaved
  }
  return matches('card', cardDraft, requirements.cardRequired)
    && matches('mobile_money', mobileDraft, requirements.mobileRequired)
}
const closeReportApprovalIdentityMatches = (report, scope, businessDate) => {
  const approval = report?.report_approval
  return report?.projection_complete === true && report?.report_state === 'manager_reviews_complete'
    && Array.isArray(report?.manager_review_gaps) && report.manager_review_gaps.length === 0
    && report?.business_id === scope?.business_id
    && report?.outlet_id === scope?.outlet_id && report?.business_date === businessDate
    && approval?.status === 'manager_approved' && approval?.cryptographic_signature === false
    && approval.report_id === report.report_id && approval.business_id === report.business_id
    && approval.outlet_id === report.outlet_id && approval.business_date === report.business_date
    && approval.content_sha256 === report.content_sha256
    && Number.isSafeInteger(approval.snapshot_watermark) && approval.snapshot_watermark >= 0
    && Number.isSafeInteger(approval.commit_sequence) && approval.snapshot_watermark < approval.commit_sequence
    && approval.commit_sequence === report.snapshot_watermark
    && CLOSE_REPORT_UUID.test(String(approval.actor_staff_id || ''))
    && CLOSE_REPORT_UUID.test(String(approval.approved_by_staff_id || ''))
    && approval.approved_by_staff_id !== approval.actor_staff_id
    && CLOSE_REPORT_UUID.test(String(approval.approval_id || ''))
    && CLOSE_REPORT_UUID.test(String(approval.operation_id || ''))
    && (approval.supersedes_approval_id === null || approval.supersedes_approval_id === undefined
      || (CLOSE_REPORT_UUID.test(String(approval.supersedes_approval_id))
        && approval.supersedes_approval_id !== approval.approval_id))
    && Number.isFinite(Date.parse(String(approval.approved_at || '')))
}
const closeReportProofCoverageComplete = (report) => Array.isArray(report?.cashups)
  && report.cashups.every((cashup) => cashup && CLOSE_REPORT_UUID.test(String(cashup.cashup_id || ''))
    && Array.isArray(cashup.proof_attachments))
const closeReportApprovalEvidenceComplete = (report, scope, businessDate) => {
  const external = report?.external_settlement
  const approval = report?.report_approval || {}
  if (!closeReportApprovalIdentityMatches(report, scope, businessDate)
      || !closeReportProofCoverageComplete(report)
      || !external || external.provider_acknowledged !== null || external.evidence_only !== true) return false
  if (external.status === 'no_external_tenders') {
    return external.external_tender_entry_count === 0
      && approval.external_settlement_acknowledged === false
      && (approval.operator_counted_card === null || approval.operator_counted_card === undefined)
      && (approval.operator_counted_mobile_money === null || approval.operator_counted_mobile_money === undefined)
  }
  if (external.status !== 'unverified_external' || approval.external_settlement_acknowledged !== true) return false
  const requirements = closeReportManualCountRequirements(report)
  return !requirements.invalid && !requirements.missing
}

export default function HposCashClose() {
  const { user } = useAuth()
  const { settings } = useSettings()
  const access = useAccess()
  const canCloseCashup = canAccessCapability(access, 'pos.cashup')
  const isLocalBar = user?.localAuthority === true || user?.authority_mode === 'bar_local'
  const currency = settings?.currency || ''
  const localCashupScope = useMemo(() => ({
    businessId: String(user?.lodge_id || ''),
    outletId: String(settings?.outlet_id || ''),
    actorStaffId: String(user?.id || ''),
    deviceId: String(settings?.device_id || ''),
    role: String(user?.role || ''),
    outletName: String(settings?.outlet_name || '')
  }), [user?.lodge_id, user?.id, user?.role, settings?.outlet_id, settings?.device_id, settings?.outlet_name])
  const localCashupScopeKey = [localCashupScope.businessId, localCashupScope.outletId,
    localCashupScope.actorStaffId, localCashupScope.deviceId, String(user?.role || '')].join('|')
  const currentLocalScopeKeyRef = useRef(localCashupScopeKey)
  currentLocalScopeKeyRef.current = localCashupScopeKey
  const [storedPendingCashups, setStoredPendingCashups] = useState([])
  const [openTabsCount, setOpenTabsCount] = useState(null)
  const [openTabsScopeKey, setOpenTabsScopeKey] = useState('')
  const [outletRefreshKey, setOutletRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewUnavailable, setReviewUnavailable] = useState('')
  const [notice, setNotice] = useState('')
  // Offline reads still list this device's submitted cash-ups for provisional
  // review (queued, final at sync). Only an empty offline list stays
  // unavailable — an empty device proves nothing about the server queue.
  const [provisionalReview, setProvisionalReview] = useState(false)
  const [reviewDraft, setReviewDraft] = useState(null)
  const [reviewNotes, setReviewNotes] = useState('')
  const [managerPin, setManagerPin] = useState('')
  const [summaryDate, setSummaryDate] = useState(() => businessDateKey(new Date(), settings?.timezone || 'Africa/Gaborone'))
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [closeReport, setCloseReport] = useState(null)
  const [closeReportScope, setCloseReportScope] = useState(null)
  const [closeReportScopeKey, setCloseReportScopeKey] = useState('')
  const [closeReportLoading, setCloseReportLoading] = useState(false)
  const [closeReportError, setCloseReportError] = useState('')
  const [closeReportRecoveryError, setCloseReportRecoveryError] = useState('')
  const [closeReportNotice, setCloseReportNotice] = useState('')
  const [closeReportPin, setCloseReportPin] = useState('')
  const [closeReportNote, setCloseReportNote] = useState('')
  const [operatorCountedCard, setOperatorCountedCard] = useState('')
  const [operatorCountedMobileMoney, setOperatorCountedMobileMoney] = useState('')
  const [acknowledgeExternalUnverified, setAcknowledgeExternalUnverified] = useState(false)
  const [closeReportOperationId, setCloseReportOperationId] = useState('')
  const [closeReportApprovalBusy, setCloseReportApprovalBusy] = useState(false)
  const [closeReportRecovery, setCloseReportRecovery] = useState([])
  const [closeReportProofCashupId, setCloseReportProofCashupId] = useState('')
  const [localCashupRecovery, setLocalCashupRecovery] = useState([])
  const [localCashupRecoveryError, setLocalCashupRecoveryError] = useState('')
  const [localCashupRecoveryScopeKey, setLocalCashupRecoveryScopeKey] = useState('')
  const [localTabsReadError, setLocalTabsReadError] = useState('')
  const [cashupDataScopeKey, setCashupDataScopeKey] = useState('')
  const cashupScopeCurrent = !isLocalBar || cashupDataScopeKey === localCashupScopeKey
  // Awaiting-review queue is oldest submission first (the server defines
  // membership; this only orders the complete verified list for display).
  const pendingCashups = (cashupScopeCurrent ? storedPendingCashups : []).slice().sort((a, b) =>
    String(a?.submitted_at || '9999').localeCompare(String(b?.submitted_at || '9999'))
    || String(a?.id || '').localeCompare(String(b?.id || '')))
  // Shared drawers close once per outlet; personal Till submissions above are
  // a separate flow and stay untouched.
  const [drawerOutlets, setDrawerOutlets] = useState([])
  const [drawerOutletId, setDrawerOutletId] = useState('')
  const [outletsError, setOutletsError] = useState('')
  const [outletsScopeKey, setOutletsScopeKey] = useState('')
  // Outlet setup (outlet + cash counting) now lives in Settings → Outlets.
  // This page links there; the server still enforces admin-only + zero open
  // activity for switches.

  const revealReviewActions = (event) => {
    const actionBar = event.currentTarget?.closest('article')?.querySelector('.hpos-cashup-review-actions')
    if (!actionBar) return
    window.requestAnimationFrame(() => actionBar.scrollIntoView({ block: 'end', behavior: 'smooth' }))
  }

  const refresh = useCallback(async () => {
    if (!canCloseCashup) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setReviewUnavailable('')
    setLocalTabsReadError('')
    setOutletRefreshKey((value) => value + 1)
    const requestedScopeKey = localCashupScopeKey
    try {
      if (isLocalBar) {
        if ([localCashupScope.businessId, localCashupScope.outletId, localCashupScope.actorStaffId, localCashupScope.deviceId].some((value) => !value)
          || !['owner', 'manager'].includes(localCashupScope.role)) {
          throw new Error('The signed-in Bar, outlet, staff or till identity is unavailable. Refresh the local session before reviewing cash-ups.')
        }
        const bridge = window.api.barLocal
        const localCashupApi = createLocalHposCashupApi(bridge, localCashupScope)
        const localTabsApi = createLocalHposOpenChecksApi(bridge, {
          businessId: localCashupScope.businessId,
          outletId: localCashupScope.outletId,
          actorStaffId: localCashupScope.actorStaffId
        })
        const [pendingResult, recoveryResult, tabsResult] = await Promise.allSettled([
          localCashupApi.listPending(),
          localCashupApi.listRecovery(),
          localTabsApi.listActiveTabs()
        ])
        if (currentLocalScopeKeyRef.current !== requestedScopeKey) return
        if (recoveryResult.status === 'fulfilled') {
          setLocalCashupRecovery(recoveryResult.value)
          setLocalCashupRecoveryError('')
          setLocalCashupRecoveryScopeKey(requestedScopeKey)
        } else {
          setLocalCashupRecovery([])
          setLocalCashupRecoveryError(recoveryResult.reason?.message || 'Saved local cash-up decisions could not be checked. No new review can start safely.')
          setLocalCashupRecoveryScopeKey(requestedScopeKey)
        }
        if (tabsResult.status === 'fulfilled') {
          setOpenTabsCount(tabsResult.value.length)
          setOpenTabsScopeKey(requestedScopeKey)
          setLocalTabsReadError('')
        } else {
          setOpenTabsCount(null)
          setOpenTabsScopeKey(requestedScopeKey)
          setLocalTabsReadError(tabsResult.reason?.message || 'Open tabs could not be verified from the local Bar service.')
        }
        if (pendingResult.status !== 'fulfilled') throw pendingResult.reason || new Error('Local cash-up submissions could not be read.')
        setStoredPendingCashups(pendingResult.value)
        setCashupDataScopeKey(requestedScopeKey)
        setProvisionalReview(false)
        setReviewUnavailable('')
        return
      }

      setLocalCashupRecovery([])
      setLocalCashupRecoveryError('')
      setLocalCashupRecoveryScopeKey('')
      setOpenTabsScopeKey('restaurant')
      const result = await window.api?.pos?.getPendingCashupSubmissions?.()
      if (result?.success === false) throw new Error(result.error || 'Cash-up review could not be loaded.')
      if (!result || !Array.isArray(result.submissions)) throw new Error('Cash-up review returned an incomplete server response.')
      if (result.offline === true || result.complete === false) {
        if (result.submissions.length === 0) throw new Error('Cash-up review is unavailable until the server confirms the current submissions. Reconnect and refresh before relying on an empty queue.')
        setProvisionalReview(true)
      } else {
        setProvisionalReview(false)
      }
      setStoredPendingCashups(result.submissions)
      // Unresolved-item link: open tabs must be settled before close.
      // Best-effort and never fatal to the cash-up review itself.
      try {
        const tabRows = (await window.api?.pos?.getTabs?.({ status: 'active' })) || []
        const open = (Array.isArray(tabRows) ? tabRows : []).filter(
          (row) => !['closed', 'paid', 'cancelled', 'voided'].includes(String(row.status || '').toLowerCase()),
        )
        setOpenTabsCount(open.length)
      } catch {
        setOpenTabsCount(null)
      }
    } catch (loadError) {
      if (isLocalBar && currentLocalScopeKeyRef.current !== requestedScopeKey) return
      const message = loadError?.message || 'Cash-up review could not be loaded.'
      setError(message)
      setReviewUnavailable(message)
      setProvisionalReview(false)
      setStoredPendingCashups([])
      if (isLocalBar) setCashupDataScopeKey('')
    } finally {
      if (!isLocalBar || currentLocalScopeKeyRef.current === requestedScopeKey) setLoading(false)
    }
  }, [canCloseCashup, isLocalBar, localCashupScope, localCashupScopeKey])

  useEffect(() => { refresh() }, [refresh])

  // Self-heal failed review reads; never while a review draft is open.
  useSelfHealingRetry({
    active: Boolean(error || reviewUnavailable) && !busy && !reviewDraft,
    retry: () => refresh(),
  })

  // Venue cash models drive which queues show: an all-drawer bar sees only
  // Drawer close, an all-pouches bar sees only personal reviews. A queue is
  // hidden only when no outlet uses its model AND nothing is still waiting in
  // it — an older cash-up from before a model switch always stays surfaced.
  const [allOutlets, setAllOutlets] = useState([])
  const [outletsLoaded, setOutletsLoaded] = useState(false)
  useEffect(() => {
    let active = true
    setOutletsLoaded(false)
    setOutletsError('')
    setOutletsScopeKey('')
    setAllOutlets([])
    setDrawerOutlets([])
    setDrawerOutletId('')
    const acceptOutlets = (rows) => {
      if (!active) return
      const all = rows
      const shared = all.filter((row) => row?.cash_model === 'shared_drawer')
      setAllOutlets(all)
      setDrawerOutlets(shared)
      setDrawerOutletId((current) => current && shared.some((row) => row.id === current) ? current : shared[0]?.id || '')
      setOutletsScopeKey(isLocalBar ? localCashupScopeKey : 'restaurant')
      setOutletsLoaded(true)
    }
    const failOutlets = (cause) => {
      if (!active) return
      setAllOutlets([])
      setDrawerOutlets([])
      setDrawerOutletId('')
      setOutletsError(cause?.message || 'Outlet cash-counting setup could not be verified. Both cash-up queues remain available.')
    }
    if (isLocalBar) {
      Promise.resolve().then(async () => {
        if (!localCashupScope.businessId || !localCashupScope.outletId || !localCashupScope.actorStaffId) {
          throw new Error('The signed-in Bar outlet scope is unavailable. Refresh the local session before checking cash queues.')
        }
        const { outlets } = await createBarLocalOutletAdminApi(window.api.barLocal, {
          businessId: localCashupScope.businessId,
          outletId: localCashupScope.outletId,
          staffId: localCashupScope.actorStaffId
        }).loadAdminList()
        if (!outlets.some((row) => row.id === localCashupScope.outletId)) {
          throw new Error('The active outlet is missing from the verified local outlet list. Keep both cash-up queues visible and refresh the local session.')
        }
        acceptOutlets(outlets)
      }).catch(failOutlets)
    } else {
      Promise.resolve().then(() => window.api?.outlets?.getAll?.()).then((rows) => {
        if (!Array.isArray(rows)) throw new Error('Outlet cash-counting setup returned an incomplete list.')
        acceptOutlets(rows)
      }).catch(failOutlets)
    }
    return () => { active = false }
  }, [isLocalBar, localCashupScope.businessId, localCashupScope.outletId, localCashupScope.actorStaffId, localCashupScopeKey, outletRefreshKey])
  const outletDataCurrent = !isLocalBar || outletsScopeKey === localCashupScopeKey
  const outletsReady = outletsLoaded && outletDataCurrent
  const hasPersonalOutlets = allOutlets.some((row) => row?.cash_model !== 'shared_drawer')
  const hasSharedOutlets = drawerOutlets.length > 0
  // Money-reviews summary: personal awaiting comes from the pending list;
  // drawer awaiting comes from one lightweight state read per shared outlet
  // (same getDrawerPeriodState contract the drawer card uses, offline-first).
  // Counts never merge money — they only tell the manager where to scroll.
  const [drawerReviewCounts, setDrawerReviewCounts] = useState({ awaiting: 0, open: 0, loaded: false })
  const [drawerReadError, setDrawerReadError] = useState('')
  const [drawerCountsScopeKey, setDrawerCountsScopeKey] = useState('')
  // Older drawer counts from before a model switch: a non-shared outlet can
  // still hold an open or submitted period, and hiding it would bury money.
  const [olderDrawers, setOlderDrawers] = useState([])
  // Per-outlet period status (R09 queue order): returned (rejected) drawer
  // counts are reviewed before unresolved saved decisions and awaiting
  // counts. Scope-keyed like the counts above; stale rows never render.
  const [drawerPeriodRows, setDrawerPeriodRows] = useState([])
  const [drawerPeriodRowsScopeKey, setDrawerPeriodRowsScopeKey] = useState('')
  useEffect(() => {
    let active = true
    if (!outletsReady) return () => { active = false }
    if (allOutlets.length === 0) {
      setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: true })
      setDrawerCountsScopeKey(outletsScopeKey)
      setOlderDrawers([])
      setDrawerPeriodRows([])
      setDrawerPeriodRowsScopeKey(outletsScopeKey)
      return () => { active = false }
    }
    setDrawerReviewCounts({ awaiting: 0, open: 0, loaded: false })
    setDrawerReadError('')
    setDrawerCountsScopeKey('')
    setOlderDrawers([])
    setDrawerPeriodRows([])
    setDrawerPeriodRowsScopeKey('')
    const readDrawer = async (outlet) => {
      if (isLocalBar) {
        const api = createLocalHposDrawerApi(window.api.barLocal, {
          businessId: localCashupScope.businessId, outletId: outlet.id,
          actorId: localCashupScope.actorStaffId, deviceId: localCashupScope.deviceId,
        })
        const state = await api.read()
        return { outlet, period: state.period }
      }
      const result = await window.api?.pos?.getDrawerPeriodState?.(outlet.id)
      if (!result || result.success === false) throw new Error(result?.error || 'Drawer state could not be verified.')
      return { outlet, period: result.period || null }
    }
    Promise.allSettled(allOutlets.map(readDrawer)).then((results) => {
      if (!active) return
      let awaiting = 0
      let open = 0
      const older = []
      const periodRows = []
      const failures = []
      for (const result of results) {
        if (result.status !== 'fulfilled') {
          failures.push(result.reason?.message || 'A drawer period could not be verified.')
          continue
        }
        const { outlet, period } = result.value
        if (!period) continue
        periodRows.push({ outletId: outlet.id, outletName: outlet.name || 'Service outlet', status: period.status })
        const shared = outlet?.cash_model === 'shared_drawer'
        if (period.status === 'submitted') {
          if (shared) awaiting += 1
          else older.push({ outletId: outlet.id, outletName: outlet.name || 'Service outlet', status: period.status })
        } else if (period.status === 'open' || period.status === 'rejected') {
          if (shared) open += 1
          else older.push({ outletId: outlet.id, outletName: outlet.name || 'Service outlet', status: period.status })
        }
      }
      setDrawerReviewCounts({ awaiting, open, loaded: failures.length === 0 })
      setDrawerCountsScopeKey(outletsScopeKey)
      setDrawerReadError(failures.length ? `${failures.length} drawer period${failures.length === 1 ? '' : 's'} could not be verified. Keep the drawer queue visible and refresh after checking the local service. ${failures[0]}` : '')
      setOlderDrawers(older)
      setDrawerPeriodRows(periodRows)
      setDrawerPeriodRowsScopeKey(outletsScopeKey)
    })
    return () => { active = false }
  }, [allOutlets, isLocalBar, localCashupScope.actorStaffId, localCashupScope.businessId, localCashupScope.deviceId, outletsReady, outletsScopeKey])
  // Visibility: a queue shows when its model is in use, or when older items
  // from before a switch still wait. Loading and unknown outlets fail open to
  // today's layout so nothing flickers away before the truth arrives.
  const visiblePendingCashups = pendingCashups
  const visibleOpenTabsCount = !isLocalBar || openTabsScopeKey === localCashupScopeKey ? openTabsCount : null
  const localTabsStatusCurrent = !isLocalBar || openTabsScopeKey === localCashupScopeKey
  const visibleLocalCashupRecovery = isLocalBar && localCashupRecoveryScopeKey === localCashupScopeKey ? localCashupRecovery : []
  const localCashupRecoveryCurrent = !isLocalBar || localCashupRecoveryScopeKey === localCashupScopeKey
  const visibleOlderDrawers = outletDataCurrent ? olderDrawers : []
  const visibleDrawerPeriodRows = outletDataCurrent && drawerPeriodRowsScopeKey === outletsScopeKey ? drawerPeriodRows : []
  const returnedDrawers = visibleDrawerPeriodRows.filter((row) => row.status === 'rejected')
  const visibleDrawerReviewCounts = outletDataCurrent && drawerCountsScopeKey === outletsScopeKey
    ? drawerReviewCounts : { awaiting: 0, open: 0, loaded: false }
  const visibleDrawerReadError = outletDataCurrent && drawerCountsScopeKey === outletsScopeKey ? drawerReadError : ''
  const cashupQueueLoading = loading || (!cashupScopeCurrent && !reviewUnavailable)
  const showPersonal = cashupQueueLoading || !outletsReady || outletsError !== '' || hasPersonalOutlets || visiblePendingCashups.length > 0
  const showDrawer = cashupQueueLoading || !outletsReady || outletsError !== '' || hasSharedOutlets || visibleOlderDrawers.length > 0
  const olderPersonal = outletsReady && !hasPersonalOutlets && visiblePendingCashups.length > 0
  const allSharedVenue = outletsReady && allOutlets.length > 0 && !hasPersonalOutlets
  const allPersonalVenue = outletsReady && allOutlets.length > 0 && !hasSharedOutlets && visibleOlderDrawers.length === 0
  const returnedSectionRef = useRef(null)
  const personalSectionRef = useRef(null)
  const drawerSectionRef = useRef(null)
  const scrollToSection = (ref) => {
    try {
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch {
      /* scroll is best-effort */
    }
  }

  const beginReview = (submission, decision) => {
    if (isLocalBar && !cashupScopeCurrent) {
      setError('The submitted cash-ups belong to an earlier Bar session scope. Refresh the current local outlet queue before reviewing.')
      return
    }
    if (isLocalBar && localCashupRecoveryError) {
      setError(localCashupRecoveryError)
      return
    }
    if (isLocalBar && localCashupRecovery.length > 0) {
      setError('Resolve the saved local cash-up decision below before starting another review.')
      return
    }
    const operationId = isLocalBar ? window.crypto?.randomUUID?.() : null
    if (isLocalBar && !operationId) {
      setError('A stable local review ID could not be created. Refresh before starting this decision.')
      return
    }
    setError('')
    setNotice('')
    setReviewNotes('')
    setManagerPin('')
    setReviewDraft({ submission, decision, operationId, scopeKey: localCashupScopeKey })
  }

  const review = async () => {
    const submission = reviewDraft?.submission
    const decision = reviewDraft?.decision
    if (!submission || !decision || busy) return
    if (isLocalBar && reviewDraft.scopeKey !== localCashupScopeKey) {
      setError('The signed-in Bar, outlet or operator changed. No review was sent; refresh the current outlet queue.')
      setReviewDraft(null)
      return
    }
    if (!managerPin.trim()) {
      setError('Enter the reviewing manager PIN.')
      return
    }
    if (decision === 'reject' && !reviewNotes.trim()) {
      setError('Enter a correction note before returning this cash-up.')
      return
    }
    // Server totals are unavailable offline, so a provisional approval accepts
    // the counted cash sight-unseen against them. The queue replays the same
    // authoritative review at sync, where the numbers reconcile — the banner
    // above says exactly this, so the approval is never mistaken for final.
    if (decision === 'approve' && !cashupApprovalAllowed(submission) && !provisionalReview) {
      setError('Approval blocked: expected and counted cash must both be recorded before this cash-up can be approved. Return it for correction.')
      return
    }
    setBusy(true)
    setError('')
    try {
      if (isLocalBar) {
        const api = createLocalHposCashupApi(window.api.barLocal, localCashupScope)
        await api.review({
          cashupId: submission.id,
          decision: decision === 'approve' ? 'approved' : 'rejected',
          reason: reviewNotes.trim() || null,
          pin: managerPin.trim(),
          operationId: reviewDraft.operationId
        })
        setNotice(decision === 'approve'
          ? 'Cash-up review committed by the local Bar authority; the Till shift is closed.'
          : 'Cash-up returned for correction by the local Bar authority.')
        setReviewDraft(null)
        setReviewNotes('')
        setManagerPin('')
        await refresh()
        return
      }
      const result = await window.api?.pos?.reviewCashupSubmission?.({
        submission_id: submission.id,
        decision,
        notes: reviewNotes.trim() || null,
        manager_pin: managerPin.trim(),
      })
      if (!result?.success) throw new Error(result?.error || 'Cash-up review could not be saved.')
      if (result?.offline) {
        setNotice(decision === 'approve'
          ? 'Approval saved on this device and queued. The Till shift closure becomes final when sync confirms it against server totals.'
          : 'Return saved on this device and queued. It becomes final when sync confirms it.')
      } else {
        setNotice(decision === 'approve' ? 'Cash-up approved and the Till shift is closed.' : 'Cash-up returned to the operator for correction.')
      }
      setReviewDraft(null)
      setReviewNotes('')
      setManagerPin('')
      await refresh()
    } catch (reviewError) {
      const message = reviewError?.message || 'Cash-up review could not be saved.'
      if (isLocalBar && reviewError?.outcome === 'refused') {
        setReviewDraft(null)
        await refresh()
      }
      setError(message)
    } finally {
      setBusy(false)
    }
  }

  const retryLocalCashupReview = async (operationId) => {
    if (!isLocalBar || !operationId || busy || !cashupScopeCurrent) return
    setBusy(true)
    setError('')
    try {
      const api = createLocalHposCashupApi(window.api.barLocal, localCashupScope)
      await api.recover(operationId)
      setNotice('The saved cash-up decision was confirmed under its original operation ID.')
      await refresh()
    } catch (recoveryError) {
      setError(recoveryError?.message || 'The saved local cash-up decision is still unresolved. Keep its operation ID and retry the same decision.')
    } finally { setBusy(false) }
  }

  const dailyCloseSummary = async (print = false) => {
    if (isLocalBar) {
      setError('Local Bar close reports are read from the local cash-up snapshot. No cloud PDF export was requested.')
      return
    }
    if (summaryBusy) return
    setSummaryBusy(true); setError(''); setNotice('')
    try {
      const result = await window.api?.pos?.exportDailyCloseSummaryPdf?.({ date: summaryDate, print })
      if (!result?.success) throw new Error(result?.error || 'The certified daily-close summary could not be created.')
      setNotice(print ? 'Certified daily-close summary sent to the printer.' : `Certified daily-close summary saved${result.filePath ? `: ${result.filePath}` : '.'}`)
    } catch (summaryError) { setError(summaryError?.message || 'The certified daily-close summary could not be created.') }
    finally { setSummaryBusy(false) }
  }

  const refreshLocalCloseReport = useCallback(async (isCurrent = () => true, businessDate = summaryDate) => {
    if (!isLocalBar) return
    const requestedScopeKey = localCashupScopeKey
    const stillCurrent = () => isCurrent() && currentLocalScopeKeyRef.current === requestedScopeKey
    setCloseReportLoading(true)
    setCloseReportError('')
    setCloseReportRecoveryError('')
    setCloseReportNotice('')
    setCloseReport(null)
    setCloseReportRecovery([])
    setCloseReportPin('')
    setCloseReportNote('')
    setOperatorCountedCard('')
    setOperatorCountedMobileMoney('')
    setAcknowledgeExternalUnverified(false)
    setCloseReportOperationId('')
    setCloseReportScope(null)
    setCloseReportScopeKey('')
    try {
      const api = createLocalHposCloseReportApi(window.api.barLocal)
      const [reportResult, recoveryResult] = await Promise.allSettled([
        api.read(businessDate),
        api.openApprovals()
      ])
      if (!stillCurrent()) return
      let reportScopeForRecovery = null
      if (reportResult.status === 'fulfilled') {
        const { report, scope } = reportResult.value
        if (scope.business_id !== localCashupScope.businessId || scope.outlet_id !== localCashupScope.outletId
          || scope.actor_staff_id !== localCashupScope.actorStaffId || scope.device_id !== localCashupScope.deviceId
          || scope.role !== localCashupScope.role) {
          throw new Error('The close report belongs to a different Bar, outlet, operator, role or till. Refresh the active local session before using it.')
        }
        reportScopeForRecovery = scope
        setCloseReport(report)
        setCloseReportScope(scope)
        setCloseReportScopeKey(requestedScopeKey)
      } else setCloseReportError(reportResult.reason?.message || 'The local close report could not be loaded.')
      if (recoveryResult.status === 'fulfilled') {
        const { scope, operations } = recoveryResult.value
        if (scope.business_id !== localCashupScope.businessId || scope.outlet_id !== localCashupScope.outletId
          || scope.actor_staff_id !== localCashupScope.actorStaffId || scope.device_id !== localCashupScope.deviceId
          || scope.role !== localCashupScope.role) {
          throw new Error('Saved report approvals belong to a different active local scope. Preserve the journal and return to that Bar session.')
        }
        if (reportScopeForRecovery && !localAuthorityScopeMatches(scope, reportScopeForRecovery)) {
          throw new Error('The report snapshot and saved approval journal came from different local authority epochs. Refresh the report before continuing.')
        }
        if (!reportScopeForRecovery) {
          setCloseReportScope(scope)
          setCloseReportScopeKey(requestedScopeKey)
        }
        setCloseReportRecovery(operations)
      }
      else {
        setCloseReportRecovery([])
        setCloseReportRecoveryError(recoveryResult.reason?.message || 'Saved approval status is unavailable. No new approval can be started safely.')
      }
    } catch (loadError) {
      if (!stillCurrent()) return
      setCloseReport(null)
      setCloseReportScope(null)
      setCloseReportScopeKey('')
      setCloseReportError(loadError?.message || 'The local close report could not be loaded.')
      setCloseReportRecoveryError('Saved approval status could not be checked. Do not begin a new close-report approval until the saved operation journal is available.')
    } finally {
      if (stillCurrent()) setCloseReportLoading(false)
    }
  }, [isLocalBar, summaryDate, localCashupScope.businessId, localCashupScope.outletId, localCashupScope.actorStaffId, localCashupScope.deviceId, localCashupScope.role, localCashupScopeKey])

  useEffect(() => {
    if (!isLocalBar) return undefined
    let active = true
    void refreshLocalCloseReport(() => active)
    return () => { active = false }
  }, [isLocalBar, refreshLocalCloseReport])

  // Self-heal a failed close-report load only while nothing is typed or
  // saved (the refresh resets PIN/counts/operation id by design).
  useSelfHealingRetry({
    active: isLocalBar && Boolean(closeReportError || closeReportRecoveryError)
      && !busy && !closeReportPin && !closeReportOperationId
      && !operatorCountedCard && !operatorCountedMobileMoney && !acknowledgeExternalUnverified,
    retry: () => refreshLocalCloseReport(),
  })

  useEffect(() => {
    setCloseReportOperationId('')
    setCloseReportPin('')
    setCloseReportNote('')
    setOperatorCountedCard('')
    setOperatorCountedMobileMoney('')
    setAcknowledgeExternalUnverified(false)
  }, [summaryDate])

  const approveCloseReport = async () => {
    if (!closeReport || closeReport.business_date !== summaryDate || !closeReportScope
      || closeReportScopeKey !== localCashupScopeKey || closeReportApprovalBusy) return
    if (closeReportRecovery.length > 0) {
      setCloseReportError('Resolve the saved close-report operation below before starting another approval. Retry only its original operation ID and snapshot.')
      return
    }
    if (!(closeReportReadyForApproval || closeReportNeedsEvidenceCompletion) || !closeReportCanApprove) {
      setCloseReportError('Resolve the report gaps and required manual statement comparisons before asking a different manager to approve this exact snapshot.')
      return
    }
    const operationId = closeReportOperationId || window.crypto?.randomUUID?.()
    if (!operationId) {
      setCloseReportError('A stable approval identity could not be created. Refresh the report before trying again.')
      return
    }
    setCloseReportOperationId(operationId)
    setCloseReportApprovalBusy(true)
    setCloseReportError('')
    setCloseReportNotice('')
    try {
      const api = createLocalHposCloseReportApi(window.api.barLocal)
      await api.approve({
        report: closeReport,
        expectedScope: closeReportScope,
        businessDate: summaryDate,
        pin: closeReportPin,
        note: closeReportNote,
        operatorCountedCard: operatorCountedCard || (closeReport.report_approval?.status === 'manager_approved' ? closeReport.report_approval?.operator_counted_card : '') || '',
        operatorCountedMobileMoney: operatorCountedMobileMoney || (closeReport.report_approval?.status === 'manager_approved' ? closeReport.report_approval?.operator_counted_mobile_money : '') || '',
        acknowledgeExternalUnverified: acknowledgeExternalUnverified
          || closeReport.report_approval?.external_settlement_acknowledged === true,
        operationId
      })
      setCloseReportPin('')
      setCloseReportNote('')
      setOperatorCountedCard('')
      setOperatorCountedMobileMoney('')
      setAcknowledgeExternalUnverified(false)
      setCloseReportOperationId('')
      await refreshLocalCloseReport()
      setCloseReportNotice(closeReport.report_approval?.status === 'manager_approved'
        ? 'The different manager completed missing evidence for this exact saved close-report snapshot. Earlier approval evidence remains in the audit record; provider settlement remains unverified.'
        : 'The different manager approved this exact saved close-report snapshot. Provider card/mobile settlement remains unverified.')
    } catch (approvalError) {
      setCloseReportPin('')
      if (approvalError?.outcome === 'refused') setCloseReportOperationId('')
      if (approvalError?.outcome === 'refused') await refreshLocalCloseReport(() => true, summaryDate)
      setCloseReportError(approvalError?.message || 'Close-report approval was not confirmed. Check the saved operation before making another decision.')
    } finally { setCloseReportApprovalBusy(false) }
  }

  const retryCloseReportApproval = async (record) => {
    const operationId = record?.operation_id
    const businessDate = String(record?.payload?.business_date || '')
    if (!operationId || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || !closeReportScope
      || closeReportScopeKey !== localCashupScopeKey || closeReportApprovalBusy) return
    setCloseReportApprovalBusy(true)
    setCloseReportError('')
    try {
      const api = createLocalHposCloseReportApi(window.api.barLocal)
      await api.recover(operationId, { expectedScope: closeReportScope })
      setCloseReportOperationId('')
      setCloseReportPin('')
      setSummaryDate(businessDate)
      await refreshLocalCloseReport(() => true, businessDate)
      setCloseReportNotice('The saved close-report approval was confirmed for its original operation ID.')
    } catch (recoveryError) {
      if (recoveryError?.outcome === 'refused') {
        setCloseReportOperationId('')
        await refreshLocalCloseReport(() => true, businessDate)
      }
      setCloseReportError(recoveryError?.message || 'The saved close-report operation is unresolved. Keep its ID and retry the same operation after checking service status.')
    } finally { setCloseReportApprovalBusy(false) }
  }

  const exportExactCloseReport = async () => {
    if (!closeReport || closeReport.business_date !== summaryDate || !closeReportScope
      || closeReportScopeKey !== localCashupScopeKey || !closeReport.content_sha256
      || !closeReportApprovalEvidenceComplete(closeReport, closeReportScope, summaryDate)) {
      setCloseReportError('Export is available only after the current outlet and business-date snapshot has complete, identity-matched manager approval evidence. Refresh the report before exporting.')
      return
    }
    const savedSnapshot = closeReport
    const savedScope = closeReportScope
    setCloseReportLoading(true)
    setCloseReportError('')
    try {
      const { report: currentSnapshot, scope: currentScope } = await createLocalHposCloseReportApi(window.api.barLocal).read(summaryDate)
      const sameScope = localAuthorityScopeMatches(currentScope, savedScope)
        && currentScope.business_id === localCashupScope.businessId
        && currentScope.outlet_id === localCashupScope.outletId
        && currentScope.actor_staff_id === localCashupScope.actorStaffId
        && currentScope.device_id === localCashupScope.deviceId
        && currentScope.role === localCashupScope.role
      const sameApprovedSnapshot = currentSnapshot.report_id === savedSnapshot.report_id
        && currentSnapshot.business_date === savedSnapshot.business_date
        && currentSnapshot.outlet_id === savedSnapshot.outlet_id
        && currentSnapshot.snapshot_watermark === savedSnapshot.snapshot_watermark
        && currentSnapshot.content_sha256 === savedSnapshot.content_sha256
        && currentSnapshot.report_approval?.approval_id === savedSnapshot.report_approval?.approval_id
        && currentSnapshot.report_approval?.commit_sequence === savedSnapshot.report_approval?.commit_sequence
      if (!sameScope) throw new Error('The signed-in Bar authority, outlet, operator, till or epoch changed. Return to the original scope before exporting.')
      if (!sameApprovedSnapshot || !closeReportApprovalEvidenceComplete(currentSnapshot, currentScope, summaryDate)) {
        setCloseReport(currentSnapshot)
        setCloseReportScope(currentScope)
        setCloseReportScopeKey(localCashupScopeKey)
        throw new Error('The report changed since it was approved or its current approval evidence is incomplete. The latest verified snapshot has been loaded; review and approve it before exporting.')
      }
      const artifact = {
        format: 'tsa-bonno-local-close-report-snapshot-v1',
        snapshot: currentSnapshot
      }
      const blob = new Blob([JSON.stringify(artifact, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `close-of-night-${currentSnapshot.business_date}-${String(currentSnapshot.outlet_id).slice(0, 8)}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      setCloseReportNotice(`Saved the current, independently approved ${currentSnapshot.business_date} snapshot and content hash. This operator approval is not a cryptographic signature.`)
    } catch (exportError) {
      setCloseReportError(exportError?.message || 'The exact close-report snapshot could not be exported.')
    } finally { setCloseReportLoading(false) }
  }

  const externalSettlementUnverified = closeReport?.external_settlement?.status === 'unverified_external'
  const closeReportManualRequirements = closeReportManualCountRequirements(closeReport)
  const closeReportApprovalStatus = closeReport?.report_approval?.status || 'unavailable'
  const closeReportReadyForApproval = closeReport?.projection_complete === true
    && closeReport?.report_state === 'manager_reviews_complete'
    && closeReport?.business_date === summaryDate
    && Array.isArray(closeReport?.manager_review_gaps) && closeReport.manager_review_gaps.length === 0
    && closeReportProofCoverageComplete(closeReport)
    && closeReportScopeKey === localCashupScopeKey
    && closeReportScope?.business_id === localCashupScope.businessId
    && closeReportScope?.outlet_id === localCashupScope.outletId
    && closeReportScope?.actor_staff_id === localCashupScope.actorStaffId
    && closeReportScope?.device_id === localCashupScope.deviceId
    && closeReportScope?.role === localCashupScope.role
    && closeReportApprovalStatus !== 'manager_approved'
  const closeReportApprovedIdentityValid = closeReportApprovalIdentityMatches(closeReport, closeReportScope, summaryDate)
  const closeReportApprovalEvidenceIsComplete = closeReportApprovalEvidenceComplete(closeReport, closeReportScope, summaryDate)
  const closeReportNeedsEvidenceCompletion = closeReportApprovalStatus === 'manager_approved'
    && closeReportApprovedIdentityValid && !closeReportApprovalEvidenceIsComplete
  const closeReportCompSales = Array.isArray(closeReport?.sales)
    ? closeReport.sales.filter((sale) => sale?.comp && CLOSE_REPORT_UUID.test(String(sale.sale_id || ''))) : []
  const closeReportUnpostedCompSales = closeReportCompSales.filter((sale) =>
    sale.comp.stock_cost_posting?.status === 'not_posted' || sale.comp.sales_discount_posting?.status === 'not_posted')
  const closeReportCompsWithoutJournal = Number.isSafeInteger(closeReport?.counts?.comps_without_journal)
    && closeReport.counts.comps_without_journal >= 0 ? closeReport.counts.comps_without_journal : null
  const closeReportCompsWithoutCogs = Number.isSafeInteger(closeReport?.counts?.comps_without_cogs_journal)
    && closeReport.counts.comps_without_cogs_journal >= 0 ? closeReport.counts.comps_without_cogs_journal : null
  const closeReportCompsWithoutSalesDiscount = Number.isSafeInteger(closeReport?.counts?.comps_without_sales_discount_journal)
    && closeReport.counts.comps_without_sales_discount_journal >= 0 ? closeReport.counts.comps_without_sales_discount_journal : null
  const closeReportCompsWithoutCompleteJournal = Number.isSafeInteger(closeReport?.counts?.comps_without_complete_journal)
    && closeReport.counts.comps_without_complete_journal >= 0 ? closeReport.counts.comps_without_complete_journal : null
  const closeReportCanApprove = (closeReportReadyForApproval || closeReportNeedsEvidenceCompletion)
    && closeReportRecovery.length === 0
    && closeReportManualDraftComplete(closeReport, operatorCountedCard, operatorCountedMobileMoney)

  const reviewEvidence = reviewDraft ? getCashupEvidence(reviewDraft.submission) : null

  if (!canCloseCashup) {
    return <div className="hpos-page-frame hpos-service-cash">
      <HposPageHero eyebrow="Money control" title="Cash & close" description="Operators submit a physical cash count in My Cash-up. A supervisor or manager reviews the server-calculated result." />
      <HposNotice tone="warning">You can submit your own cash-up, but you do not have permission to review or close another operator’s Till shift.</HposNotice>
    </div>
  }

  return <div className="hpos-page-frame hpos-service-cash">
    <HposPageHero
      eyebrow="Money control"
      title="Cash & close"
      description={allSharedVenue ? 'Review the shared drawer count against the server total.' : allPersonalVenue ? "Review each seller's cash-up against server-confirmed Till totals." : 'Review submitted physical cash counts against the server-confirmed Till totals. This page does not create a second drawer ledger.'}
      actions={<div className="hpos-service-hero-actions"><span className="hpos-report-group" aria-label="Daily report"><label>Report date<input type="date" value={summaryDate} onChange={(event) => setSummaryDate(event.target.value)} disabled={summaryBusy || closeReportLoading || closeReportApprovalBusy} /></label>{isLocalBar ? <><HposButton icon={RefreshCw} onClick={() => refreshLocalCloseReport()} disabled={closeReportLoading || closeReportApprovalBusy}>{closeReportLoading ? 'Refreshing report…' : 'Refresh report'}</HposButton><HposButton icon={WalletCards} onClick={exportExactCloseReport} disabled={!closeReportApprovalEvidenceIsComplete || closeReport.business_date !== summaryDate || !closeReportScope || closeReportScope.business_id !== localCashupScope.businessId || closeReportScope.outlet_id !== localCashupScope.outletId || closeReportScope.actor_staff_id !== localCashupScope.actorStaffId || closeReportScope.device_id !== localCashupScope.deviceId || closeReportScope.role !== localCashupScope.role || closeReportScopeKey !== localCashupScopeKey || closeReportLoading || closeReportApprovalBusy}>Export approved snapshot</HposButton></> : <><HposButton icon={WalletCards} onClick={() => dailyCloseSummary(false)} disabled={summaryBusy}>{summaryBusy ? 'Building…' : 'Save report PDF'}</HposButton><HposButton icon={WalletCards} onClick={() => dailyCloseSummary(true)} disabled={summaryBusy}>Print report</HposButton></>}</span><HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</HposButton></div>}
    />
    {error && <HposNotice tone="error">{error}</HposNotice>}
    {notice && <HposNotice><CheckCircle2 size={17} />{notice}</HposNotice>}
    {outletsError && <HposNotice tone="warning">{outletsError} Keep both personal cash-ups and drawer close available below; the venue-wide queue is not verified as all clear.</HposNotice>}
    {visibleDrawerReadError && <HposNotice tone="warning">{visibleDrawerReadError}</HposNotice>}
    {isLocalBar && localTabsStatusCurrent && localTabsReadError && <HposNotice tone="warning">Open-tab status is unavailable from the local Bar service: {localTabsReadError} Refresh before assuming tabs are settled.</HposNotice>}
    {isLocalBar && localCashupRecoveryCurrent && localCashupRecoveryError && <HposNotice tone="error">{localCashupRecoveryError} New local cash-up reviews stay blocked until the saved operation journal can be checked.</HposNotice>}
    {returnedDrawers.length > 0 && <><div ref={returnedSectionRef} id="money-reviews-returned" /><section className="hpos-cashup-review" aria-label="Returned drawer counts"><div><p className="hpos-eyebrow">Returned first · recount</p><h2>{returnedDrawers.length} drawer count{returnedDrawers.length === 1 ? '' : 's'} returned for correction</h2><p>Returned counts come before saved decisions to recover and counts awaiting review. A recount is a fresh closing count checked against the original drawer boundary; every earlier attempt stays preserved. The server review stays authoritative.</p></div>{returnedDrawers.map((row) => <div key={row.outletId}><p className="hpos-cashup-review-note"><strong>{row.outletName}</strong> — returned for correction.</p><HposDrawerClose outletId={row.outletId} /></div>)}</section></>}
    {isLocalBar && visibleLocalCashupRecovery.length > 0 && <section className="hpos-cashup-review" aria-label="Saved local cash-up decisions"><div><p className="hpos-eyebrow">Local operation recovery</p><h2>Saved cash-up decision to resolve</h2><p>Retry uses the same operation ID and original saved decision. Keep the operation until the local authority confirms it.</p></div>{visibleLocalCashupRecovery.map((record) => <p key={record.operation_id} className="hpos-cashup-review-note">Cash-up {String(record.payload.cashup_id).slice(0, 8)} · {String(record.payload.decision).replaceAll('_', ' ')} · {record.state || 'outcome unknown'} <HposButton onClick={() => retryLocalCashupReview(record.operation_id)} disabled={busy || !cashupScopeCurrent}>Retry saved decision</HposButton></p>)}</section>}
    {isLocalBar && <section className="hpos-cashup-review" aria-label="Local close-of-night report">
      <header className="hpos-cashup-review-header"><div><p className="hpos-eyebrow">Local authority · exact snapshot</p><h2>Close-of-night report</h2><p>This report is read from the local Bar database for one outlet and business date. Card and mobile totals are manual comparisons; no provider settlement is claimed.</p></div></header>
      {closeReportError && <HposNotice tone="error">{closeReportError}</HposNotice>}
      {closeReportNotice && <HposNotice><CheckCircle2 size={17} />{closeReportNotice}</HposNotice>}
      {closeReportRecoveryError && <HposNotice tone="error">{closeReportRecoveryError}</HposNotice>}
      {closeReportRecovery.length > 0 && <HposNotice tone="warning">A saved close-report operation must be resolved before another approval can start. Use the exact retry action below; any open statement evidence belongs to that saved operation.</HposNotice>}
      {closeReportOperationId && <HposNotice tone="warning">This approval has a saved operation ID. Its snapshot, statement amounts and acknowledgement are locked; retry this same operation to resolve an uncertain reply.</HposNotice>}
      {closeReportApprovalStatus === 'manager_approved' && closeReportManualRequirements.invalid && <HposNotice tone="error">The saved manual settlement evidence does not match this report’s external tenders. Preserve the approval record and refresh before relying on it.</HposNotice>}
      {closeReportLoading && <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={20} /><span>Reading the current local snapshot…</span></div>}
      {!closeReportLoading && (!closeReport || closeReportScopeKey !== localCashupScopeKey) && !closeReportError && <p className="hpos-cashup-review-note">The current local snapshot has not been verified for this Bar session scope yet. Refresh the report before relying on totals.</p>}
      {closeReport && closeReportScopeKey === localCashupScopeKey && <>
        <div className="hpos-cashup-review-values"><span>Business date<strong>{closeReport.business_date}</strong></span><span>Outlet<strong>{settings?.outlet_name || 'This outlet'}</strong></span><span>Report state<strong>{closeReport.report_state === 'manager_reviews_complete' ? 'Ready for manager review' : closeReport.report_state === 'no_close_evidence' ? 'Verified no close activity' : 'Reconciliation needed'}</strong></span></div>
        <details className="hpos-recovery-details"><summary>Details for support</summary><p>Snapshot sequence {closeReport.snapshot_watermark} · outlet ID {String(closeReport.outlet_id)} · business {String(closeReport.business_id)}</p></details>
        {closeReport.report_state === 'no_close_evidence' && <HposNotice>This is a verified empty report for the selected outlet and date. There is no close activity to approve.</HposNotice>}
        {closeReportNeedsEvidenceCompletion && <HposNotice tone="warning">The earlier approval is preserved, but this snapshot is missing required independent settlement evidence. A different manager must complete it before export.</HposNotice>}
        <div className="hpos-cashup-review-values"><span>Net tendered<strong>{closeReport.totals?.net_tendered == null ? 'Unavailable' : amount(closeReport.totals.net_tendered, currency)}</strong></span><span>Refunds & corrections<strong>{closeReport.totals?.refunds_and_corrections == null ? 'Unavailable' : amount(closeReport.totals.refunds_and_corrections, currency)}</strong></span><span>Discounts<strong>{closeReport.totals?.discounts == null ? 'Unavailable' : amount(closeReport.totals.discounts, currency)}</strong></span><span>Tax<strong>{closeReport.totals?.tax == null ? 'Unavailable' : amount(closeReport.totals.tax, currency)}</strong></span><span>Tips<strong>{closeReport.totals?.tips == null ? 'Unavailable' : amount(closeReport.totals.tips, currency)}</strong></span></div>
        <div className="hpos-cashup-review-values"><span>Personal cash-ups<strong>{closeReport.counts?.cashups ?? 'Unavailable'}</strong></span><span>Drawer periods<strong>{closeReport.counts?.drawer_periods ?? 'Unavailable'}</strong></span><span>Open tabs<strong>{closeReport.counts?.currently_open_tabs ?? 'Unavailable'}</strong></span><span>Unposted sales<strong>{closeReport.counts?.sales_without_journal ?? 'Unavailable'}</strong></span></div>
        {(closeReportCompsWithoutJournal !== null || closeReportCompsWithoutCogs !== null || closeReportCompsWithoutSalesDiscount !== null || closeReportCompsWithoutCompleteJournal !== null) && <>
          <div className="hpos-cashup-review-values">
            <span>Comps without a linked journal<strong>{closeReportCompsWithoutJournal ?? 'Unavailable'}</strong></span>
            <span>Comps without a verified COGS posting<strong>{closeReportCompsWithoutCogs ?? 'Unavailable'}</strong></span>
            <span>Comps without a verified Sales Discounts posting<strong>{closeReportCompsWithoutSalesDiscount ?? 'Unavailable'}</strong></span>
            <span>Comps without both verified pairs<strong>{closeReportCompsWithoutCompleteJournal ?? 'Unavailable'}</strong></span>
          </div>
          {closeReportCompsWithoutJournal !== null && closeReportCompsWithoutJournal > 0 && <HposNotice tone="warning">Approved complimentary items are included in the linked sale evidence. Frozen stock cost is inventory evidence only; this report does not post or claim a COGS expense unless an actual linked journal entry is present.</HposNotice>}
          {closeReportCompsWithoutCogs !== null && closeReportCompsWithoutCogs > 0 && <HposNotice tone="warning">Some approved comps have no verified COGS posting. The close report does not post automatically or choose accounts. Review the exact sale in General Ledger after its COGS and inventory mappings are configured.</HposNotice>}
          {closeReportCompsWithoutSalesDiscount !== null && closeReportCompsWithoutSalesDiscount > 0 && <HposNotice tone="warning">Some comps have no verified Sales Discounts contra-revenue posting. Configure a distinct revenue-type discount mapping with source key comp in the original General Ledger. The menu value and frozen stock cost remain separate amounts.</HposNotice>}
          {closeReportCompSales.map((sale) => {
            const stockStatus = sale.comp.stock_cost_posting?.status
            const discountStatus = sale.comp.sales_discount_posting?.status
            const needsPosting = stockStatus === 'not_posted' || discountStatus === 'not_posted'
            const needsReconciliation = stockStatus === 'unavailable' || discountStatus === 'unavailable'
            return <div className="hpos-cashup-review-note" key={sale.sale_id}>
              <strong>{needsReconciliation ? 'Comp journal needs reconciliation' : needsPosting ? 'Comp ledger posting needed' : 'Verified comp ledger snapshot'} · {sale.business_date || closeReport.business_date}</strong>
              <p>Sale ID: <code>{sale.sale_id}</code> · {sale.comp.name || 'Item'} · Reason: {sale.comp.reason}</p>
              <p>Menu value / Sales Discount: {sale.comp.menu_value_discount} P · Frozen stock cost: {sale.comp.stock_cost ?? 'Unavailable'} P · Approved by: {sale.comp.approved_by_name || sale.comp.approved_by_staff_id}</p>
              <p>COGS and inventory: {stockStatus} · {sale.comp.stock_cost_posting?.reason}</p>
              <p>Sales Discounts contra-revenue: {discountStatus} · {sale.comp.sales_discount_posting?.reason}</p>
              <p>The comp is a 100% discount: tax is removed and no tender is recorded. Frozen stock cost remains separate from the menu-value discount.</p>
              {needsReconciliation && <HposNotice tone="error">A linked journal does not prove both exact pairs. Do not repost it; an accounting manager must reconcile the existing journal.</HposNotice>}
              {needsPosting && <HposButton onClick={() => { window.location.hash = '/restaurant/general-ledger' }}>Open General Ledger</HposButton>}
            </div>
          })}
          {closeReportCompsWithoutCogs !== null && closeReportCompsWithoutCogs > 0 && closeReportUnpostedCompSales.length === 0 && <HposNotice tone="warning">The service reports unposted comp costs but did not return an exact unposted sale row. Refresh the report and use its linked sale evidence for accounting reconciliation.</HposNotice>}
        </>}
        <HposNotice tone={externalSettlementUnverified ? 'warning' : undefined}>{externalSettlementUnverified ? `External settlement is unverified. Local card ${closeReport.external_settlement.expected_card ?? 'unknown'} and mobile-money ${closeReport.external_settlement.expected_mobile_money ?? 'unknown'} totals do not confirm payment-provider settlement.` : 'The local report found no external tenders to reconcile. This is not a provider settlement check.'}</HposNotice>
        {Array.isArray(closeReport.manager_review_gaps) && closeReport.manager_review_gaps.length > 0 && <div className="hpos-cashup-review-note"><strong>Remaining report gaps:</strong><ul>{closeReport.manager_review_gaps.map((gap) => <li key={gap}>{String(gap).replaceAll('_', ' ')}</li>)}</ul></div>}
        {!closeReportProofCoverageComplete(closeReport) && <HposNotice tone="error">This service response did not bind each cash-up&apos;s proof list to the hashed report snapshot. Manager approval and export are blocked until the local Bar service provides complete proof coverage.</HposNotice>}
        {closeReportProofCoverageComplete(closeReport) && closeReport.cashups.length > 0 && <details className="hpos-cashup-review-note">
          <summary>Cash-up proof files ({closeReport.cashups.reduce((count, cashup) => count + cashup.proof_attachments.length, 0)})</summary>
          <p>The report hash covers each cash-up&apos;s attachment IDs, names, sizes and file hashes. Opening a file checks that its current local record still matches this saved snapshot and verifies the content hash.</p>
          {closeReport.cashups.map((cashup) => <article key={cashup.cashup_id} className="hpos-cashup-review-note">
            <strong>Cash-up {String(cashup.cashup_id).slice(0, 8)} · {cashup.proof_attachments.length} proof file{cashup.proof_attachments.length === 1 ? '' : 's'}</strong>
            {cashup.proof_attachments.length === 0 ? <p>No proof files were attached to this verified report snapshot.</p> : <>
              <HposButton onClick={() => setCloseReportProofCashupId((current) => current === cashup.cashup_id ? '' : cashup.cashup_id)}>
                {closeReportProofCashupId === cashup.cashup_id ? 'Hide proof files' : 'View proof files'}
              </HposButton>
              {closeReportProofCashupId === cashup.cashup_id && <HposCashupProofs
                submissionId={cashup.cashup_id}
                localAuthority
                localScope={localCashupScope}
                expectedAttachments={cashup.proof_attachments}
              />}
            </>}
          </article>)}
        </details>}
        <details className="hpos-cashup-review-note"><summary>View linked sales, tenders, drawer and journal evidence</summary><p>Export the exact snapshot to retain all returned evidence, including sale and journal links. The content hash identifies this projection; it is not a digital signature.</p><pre style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(closeReport, null, 2)}</pre></details>
        <div className="hpos-cashup-review-note"><strong>Snapshot content SHA-256</strong><div style={{ overflowWrap: 'anywhere' }}>{closeReport.content_sha256}</div><p>Approval status: {closeReportApprovalStatus.replaceAll('_', ' ')}{closeReport.report_approval?.approved_by_staff_id ? ` · approved by ${closeReport.report_approval.approved_by_staff_id}` : ''}{closeReport.report_approval?.approved_at ? ` · ${new Date(closeReport.report_approval.approved_at).toLocaleString()}` : ''}. Approval is independent manager evidence, not a cryptographic signature.</p></div>
        {(closeReportReadyForApproval || closeReportNeedsEvidenceCompletion) && closeReportRecovery.length === 0 && <div className="hpos-cashup-review-list"><article><header><div><strong>{closeReportNeedsEvidenceCompletion ? 'Complete missing approval evidence' : 'Independent manager approval'}</strong><span>{closeReportNeedsEvidenceCompletion ? 'The previous approval is immutable. A different authorized owner or manager must approve only the missing evidence for this same snapshot; the service preserves the earlier record.' : 'A different authorized owner or manager must enter their PIN. The service rechecks this exact snapshot and rejects it if any local operation changes the watermark.'}</span></div></header>
          {externalSettlementUnverified && <>
            {closeReportManualRequirements.cardRequired && <label className="hpos-my-cashup-notes"><span>Manual card statement net total (required)</span><input inputMode="decimal" type="text" value={closeReport.report_approval?.status === 'manager_approved' && closeReport.report_approval?.operator_counted_card != null ? closeReport.report_approval.operator_counted_card : operatorCountedCard} onChange={(event) => setOperatorCountedCard(event.target.value)} disabled={closeReportApprovalBusy || !!closeReportOperationId || (closeReport.report_approval?.status === 'manager_approved' && closeReport.report_approval?.operator_counted_card != null)} aria-label="Manual card statement net total" aria-describedby="close-report-manual-count-help" /></label>}
            {closeReportManualRequirements.mobileRequired && <label className="hpos-my-cashup-notes"><span>Manual mobile-money statement net total (required)</span><input inputMode="decimal" type="text" value={closeReport.report_approval?.status === 'manager_approved' && closeReport.report_approval?.operator_counted_mobile_money != null ? closeReport.report_approval.operator_counted_mobile_money : operatorCountedMobileMoney} onChange={(event) => setOperatorCountedMobileMoney(event.target.value)} disabled={closeReportApprovalBusy || !!closeReportOperationId || (closeReport.report_approval?.status === 'manager_approved' && closeReport.report_approval?.operator_counted_mobile_money != null)} aria-label="Manual mobile-money statement net total" aria-describedby="close-report-manual-count-help" /></label>}
            {(closeReportManualRequirements.cardRequired || closeReportManualRequirements.mobileRequired) && <p id="close-report-manual-count-help" className="hpos-cashup-review-note">Enter each statement’s net Pula amount, including negative refund adjustments. This is a manual comparison only, not provider confirmation.</p>}
            <label className="hpos-my-cashup-notes"><span><input type="checkbox" checked={acknowledgeExternalUnverified || closeReport.report_approval?.external_settlement_acknowledged === true} onChange={(event) => setAcknowledgeExternalUnverified(event.target.checked)} disabled={closeReportApprovalBusy || !!closeReportOperationId || closeReport.report_approval?.external_settlement_acknowledged === true} /> I understand these external totals are not provider-confirmed settlement.</span></label>
            {closeReportManualRequirements.invalid && <HposNotice tone="error">A saved statement comparison does not match this report or its tender entries. Preserve the existing approval and refresh the local report before continuing.</HposNotice>}
            {!closeReportManualRequirements.invalid && (closeReportManualRequirements.cardRequired || closeReportManualRequirements.mobileRequired)
              && !closeReportManualDraftComplete(closeReport, operatorCountedCard, operatorCountedMobileMoney)
              && <p className="hpos-cashup-review-note">Enter each required signed statement net amount with up to two decimal places. Negative amounts are allowed for net refund adjustments.</p>}
          </>}
          <label className="hpos-my-cashup-notes"><span>Approval note (optional)</span><textarea rows="2" maxLength={500} value={closeReportNote} onChange={(event) => setCloseReportNote(event.target.value)} disabled={closeReportApprovalBusy || !!closeReportOperationId} /></label>
          <label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Different manager PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={closeReportPin} onChange={(event) => setCloseReportPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={closeReportApprovalBusy} /></label>
          {externalSettlementUnverified && <p className="hpos-cashup-review-note">Enter manual totals if you have the statements. The independent approval confirms only that the report displays external settlement as unverified; it does not settle card or mobile-money providers.</p>}
          <footer><HposButton tone="primary" icon={CheckCircle2} onClick={approveCloseReport} disabled={closeReportApprovalBusy || !!closeReportRecoveryError || (!closeReportPin && !closeReportOperationId) || !closeReportCanApprove || (externalSettlementUnverified && !(acknowledgeExternalUnverified || closeReport.report_approval?.external_settlement_acknowledged === true))}>{closeReportApprovalBusy ? 'Saving approval…' : closeReportOperationId ? 'Retry exact saved approval' : closeReportNeedsEvidenceCompletion ? 'Complete missing evidence' : 'Approve this exact snapshot'}</HposButton></footer>
        </article></div>}
        {closeReportApprovalStatus === 'manager_approved' && !closeReportApprovedIdentityValid && <HposNotice tone="error">The saved manager approval identity does not match this report snapshot. Export and evidence completion are blocked; refresh the local report and operation journal.</HposNotice>}
      </>}
      {closeReportRecovery.length > 0 && <div className="hpos-cashup-review-note"><strong>Saved report approval to resolve</strong>{closeReportRecovery.map((record) => <p key={record.operation_id}>Operation {record.operation_id} · {record.status || 'outcome unknown'} <HposButton onClick={() => retryCloseReportApproval(record)} disabled={closeReportApprovalBusy || !closeReportScope || closeReportScopeKey !== localCashupScopeKey}>Retry exact {record.payload.business_date} snapshot · seq {record.payload.snapshot_watermark}</HposButton></p>)}</div>}
    </section>}
    {visibleOpenTabsCount != null && visibleOpenTabsCount > 0 && (
      <HposNotice tone="warning">
        {visibleOpenTabsCount} open tab{visibleOpenTabsCount === 1 ? ' is' : 's are'} still unsettled. Settle or resume
        them before closing — unpaid tabs do not appear in cash-up totals.{' '}
        <HposButton onClick={() => { window.location.hash = '/hpos/checks' }}>Review open tabs</HposButton>
      </HposNotice>
    )}
    {!loading && !reviewUnavailable && (
      <section className="hpos-cashup-review" aria-label="Money reviews summary">
        <div><p className="hpos-eyebrow">Money reviews</p><h2>{(() => {
          const personal = showPersonal ? pendingCashups.length : 0
          const olderSubmitted = visibleOlderDrawers.filter((row) => row.status === 'submitted').length
          const drawers = (visibleDrawerReviewCounts.loaded ? visibleDrawerReviewCounts.awaiting : 0) + olderSubmitted
          if (outletsError) return 'Outlet review scope unavailable'
          if (!visibleDrawerReviewCounts.loaded) return 'Checking reviews…'
          if (!showPersonal && showDrawer) return drawers > 0 ? `Drawer: ${drawers} waiting` : 'All clear — nothing waiting'
          if (!showDrawer && showPersonal) return personal > 0 ? `Personal: ${personal} waiting` : 'All clear — nothing waiting'
          const total = personal + drawers
          if (total === 0) return 'All clear — nothing waiting'
          return `${total} waiting (${personal} personal · ${drawers} drawer)`
        })()}</h2><p>{allSharedVenue ? 'This venue counts one shared drawer — reviews live under Drawer close.' : 'Personal cash-ups and shared drawers stay separate below — counts never mix money, they only say where to look.'}</p></div>
        {returnedDrawers.length > 0 && <p className="hpos-cashup-review-note">Returned first: {returnedDrawers.length} drawer count{returnedDrawers.length === 1 ? '' : 's'} need{safePlural(returnedDrawers.length)} a recount above.</p>}
        {isLocalBar && visibleLocalCashupRecovery.length > 0 && <p className="hpos-cashup-review-note">Unresolved next: {visibleLocalCashupRecovery.length} saved cash-up decision{safePlural(visibleLocalCashupRecovery.length)} to recover above.</p>}
        <div className="hpos-cashup-review-actions">
          {returnedDrawers.length > 0 && <HposButton onClick={() => scrollToSection(returnedSectionRef)}>Go to returned</HposButton>}
          {showPersonal && <HposButton onClick={() => scrollToSection(personalSectionRef)}>Go to personal</HposButton>}
          {showDrawer && <HposButton onClick={() => scrollToSection(drawerSectionRef)}>Go to drawer</HposButton>}
        </div>
      </section>
    )}
    {showPersonal && (<><div ref={personalSectionRef} id="money-reviews-personal" />
    {olderPersonal && !loading && !reviewUnavailable && <HposNotice>Older personal cash-ups from before this venue switched still need a decision below.</HposNotice>}
    {cashupQueueLoading ? <div className="hpos-service-loading"><RefreshCw className="is-spinning" size={22} /><span>Loading submitted cash-ups…</span></div> : reviewUnavailable ? <section data-testid="cashup-review-unavailable" className="hpos-service-cash-open"><WalletCards size={28} /><p className="hpos-eyebrow">Review unavailable</p><h2>Cash-up review is not verified</h2><p>{reviewUnavailable} No empty-queue conclusion is being shown. Refresh after checking the local Bar service or server connection.</p><HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>Refresh review</HposButton></section> : pendingCashups.length === 0 ? <section className="hpos-service-cash-open"><WalletCards size={28} /><p className="hpos-eyebrow">{outletsError ? 'Current-outlet check' : 'No pending handovers'}</p><h2>{outletsError ? 'Venue queue is unverified' : 'Cash-up review is clear'}</h2><p>{outletsError ? 'This outlet has no submitted cash-ups in its verified local list, but outlet cash-counting setup could not be checked, so a venue-wide clear state cannot be confirmed.' : 'No operator cash-ups are waiting for a manager decision. Completed reviews remain in the authoritative audit history.'}</p>{drawerOutlets.length > 0 && <p className="hpos-cashup-review-note">Clock-outs without Till sales create no cash-up — nothing to review here. Shared drawer reviews live below in Drawer close.</p>}</section> : <section className="hpos-cashup-review"><div><p className="hpos-eyebrow">Supervisor review</p><h2>{olderPersonal ? `${pendingCashups.length} older personal cash-up${pendingCashups.length === 1 ? '' : 's'} still needs a decision` : `${pendingCashups.length} cash-up${pendingCashups.length === 1 ? '' : 's'} awaiting a decision`}</h2><p>Expected cash and variance are calculated by the server from posted tenders, returns and the configured tip policy.</p></div>{provisionalReview && <HposNotice tone="warning">You are offline. These are this device's submitted cash-ups only — the server may hold more. Reviews here are saved on this device and queued, and become final when sync confirms them.</HposNotice>}<div className="hpos-cashup-review-list">{pendingCashups.map((submission) => { const variance = submissionVariance(submission); const deciding = reviewDraft?.submission?.id === submission.id; return <article key={submission.id}><header><div><strong>{submission.cashier_name || 'Till operator'}</strong><span>{submission.outlet_name || 'Service outlet'} · {submission.submitted_at ? new Date(submission.submitted_at).toLocaleString('en-GB') : 'Submitted time unavailable'}</span></div><span className={variance !== null && Math.abs(variance) < 0.01 ? 'is-balanced' : 'is-variance'}>{variance === null ? 'Variance unavailable' : Math.abs(variance) < 0.01 ? 'Balanced' : `${variance > 0 ? 'Over' : 'Short'} ${amount(Math.abs(variance), currency)}`}</span></header>{submission.notes && <p className="hpos-cashup-review-note">Operator note: {submission.notes}</p>}<div className="hpos-cashup-review-values"><span>Expected cash<strong>{amount(submission.expected_cash_drawer, currency)}</strong></span><span>Counted cash<strong>{amount(submission.counted_by_method?.cash, currency)}</strong></span>{Number(submission.cash_tips_retained || 0) > 0 && <span>Cash tips retained<strong>{amount(submission.cash_tips_retained, currency)}</strong></span>}</div>{isLocalBar ? <HposCashupProofs submissionId={submission.id} canUpload={submission.status === 'submitted' && canCloseCashup} localAuthority localScope={localCashupScope} /> : <HposCashupProofs submissionId={submission.id} canUpload={submission.status === 'submitted'} />}{!deciding ? (<footer><HposButton icon={XCircle} onClick={() => beginReview(submission, 'reject')} disabled={busy}>Return for correction</HposButton><HposButton tone="primary" icon={CheckCircle2} onClick={() => beginReview(submission, 'approve')} disabled={busy || !cashupApprovalAllowed(submission)}>Approve & close shift</HposButton>{!busy && !cashupApprovalAllowed(submission) && <span className="hpos-cashup-review-note">Approval needs expected and counted cash — return for correction.</span>}</footer>) : (<><label className="hpos-my-cashup-notes"><span>{reviewDraft.decision === 'reject' ? 'Correction note (required)' : 'Approval note (optional)'}</span><textarea rows="3" value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} disabled={busy} /></label><label className="hpos-cashup-review-pin"><span><ShieldCheck size={17} /> Manager PIN</span><input type="password" inputMode="numeric" value={managerPin} onFocus={revealReviewActions} onChange={(event) => setManagerPin(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={busy} /></label>{!reviewEvidence?.complete && !provisionalReview && <p className="hpos-cashup-review-note">Approval is blocked because expected and counted cash are unavailable. Return this cash-up for correction after the authoritative values are restored.</p>}{!reviewEvidence?.complete && provisionalReview && <p className="hpos-cashup-review-note">Server totals are unavailable offline. Approving accepts the counted cash of {amount(reviewDraft.submission.counted_by_method?.cash, currency)} without them — the decision is queued and becomes final at sync.</p>}<footer className="hpos-cashup-review-actions"><HposButton onClick={() => setReviewDraft(null)} disabled={busy}>Cancel</HposButton><HposButton tone="primary" icon={reviewDraft.decision === 'reject' ? XCircle : CheckCircle2} onClick={review} disabled={busy || (reviewDraft.decision === 'approve' && !reviewEvidence?.complete && !provisionalReview)}>{busy ? 'Saving…' : reviewDraft.decision === 'reject' ? 'Return for correction' : 'Approve & close shift'}</HposButton></footer></>)}</article> })}</div></section>}</>)}
    {showDrawer && (<><div ref={drawerSectionRef} id="money-reviews-drawer" />
    {outletsError && <section className="hpos-cashup-review" aria-label="Shared drawer queue unavailable"><div><p className="hpos-eyebrow">Shared drawer close</p><h2>Drawer outlet list unavailable</h2><p>The local Bar could not verify which outlets use a shared drawer. No outlet queue is hidden. Check the local service and refresh this page before closing any drawer.</p></div><HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>Refresh cash-up queues</HposButton></section>}
    {visibleDrawerReadError && <section className="hpos-cashup-review" aria-label="Drawer state unavailable"><div><p className="hpos-eyebrow">Shared drawer close</p><h2>Drawer state not verified</h2><p>{visibleDrawerReadError} Refresh before assuming no shared drawer needs review.</p></div><HposButton icon={RefreshCw} onClick={refresh} disabled={loading}>Refresh drawer state</HposButton></section>}
    {drawerOutlets.length > 0 && (
      <section className="hpos-cashup-review" aria-label="Shared drawer close">
        <div><p className="hpos-eyebrow">Shared drawer</p><h2>Drawer close</h2><p>One blind count per shared drawer. This is separate from personal Till cash-ups.</p></div>
        {drawerOutlets.length === 1 ? (
          <p className="hpos-cashup-review-note">Shared outlet: {drawerOutlets[0]?.name || 'Service outlet'}</p>
        ) : (
          <label className="hpos-my-shift-outlet"><span>Shared outlet</span><select value={drawerOutletId} onChange={(event) => setDrawerOutletId(event.target.value)}>{drawerOutlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}</select></label>
        )}
        {drawerOutletId && (returnedDrawers.some((row) => row.outletId === drawerOutletId)
          ? <p className="hpos-cashup-review-note">This drawer&apos;s count was returned for correction — recount it in “Returned first” above.</p>
          : <HposDrawerClose outletId={drawerOutletId} />)}
      </section>
    )}
    {visibleOlderDrawers.filter((row) => row.status !== 'rejected').map((row) => (
      <section key={row.outletId} className="hpos-cashup-review" aria-label="Older drawer review">
        <div><p className="hpos-eyebrow">Older drawer review</p><h2>{row.outletName}</h2><p>This outlet now counts separate pouches, but a drawer count from before the switch still needs a decision.</p></div>
        <HposDrawerClose outletId={row.outletId} />
      </section>
    ))}</>)}
    <section className="hpos-cashup-review" aria-label="Outlet setup moved">
      <div><p className="hpos-eyebrow">Outlet setup</p><h2>How this outlet counts cash</h2><p>Outlet setup now lives in Settings → Outlets. Switching still needs an admin and zero open Till shifts, drawer periods or reviews.</p></div>
      <HposButton onClick={() => { window.location.hash = '/settings?tab=outlets' }}>Open Outlet setup in Settings</HposButton>
    </section>
  </div>
}
