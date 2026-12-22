// @ts-check
import React, { useEffect, useMemo, useState, useCallback, Suspense, lazy } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  Plus,
  Pencil,
  ShieldCheck,
  User,
  CalendarPlus,
  LogIn,
  LogOut,
  XCircle,
  CreditCard,
  Sparkles,
  ClipboardList,
  FolderOpen,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  BedDouble,
  CheckCircle2,
  Trash2,
  Lock,
  Users2,
  Eye,
  EyeOff,
  Mail,
  Briefcase,
  BarChart3
} from 'lucide-react'
import { Modal } from './shared/Modal'
import { createLocalStaffApi } from './hospitality-pos/bar-local/hposStaffLocalApi.js'
import { ErrorNotice } from './shared/ErrorNotice'
import UsageLimitIndicator from './shared/UsageLimitIndicator'
import UsageUpgradePrompt from './shared/UpgradePromptModal'
import UpgradeNudgeBanner from './shared/UpgradeNudgeBanner'
import { useAccess, useAuth, useSettings, useFeatures } from '../app-context'
import { isBarOnlyMode, isRestaurantOnly } from '../../../shared/propertyTypes'
import {
  CAPABILITY_LABELS,
  ROLE_DEFINITIONS,
  STAFF_STATUS_LABELS,
  buildCapabilitySnapshot,
  getRoleOptions,
  canAccessCapability,
  isPwaEligibleRole,
  isPosOutletScopedRole,
  normalizeAppRole,
  normalizeStaffStatus
} from '../../../shared/accessControl'
import { MONTHLY_USAGE_RESET_COPY, canCreateUser, getEarlyUpgradePromptState, getEffectiveUsageLimits, normalizeSubscriptionPlan } from '../../../shared/subscriptionPlans'

import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'

const HotelRolesConfig = lazy(() => import('./HotelRolesConfig'))
const StaffProductivityPanel = lazy(() => import('./shared/StaffProductivityPanel'))

/** Expected users:getAll projection after the main process removes password and PIN verifiers; IPC data is not runtime-validated. */
/** @typedef {{id: string, auth_user_id?: string|null, name?: string|null, email: string, role?: string|null, status?: string|null, created_at?: string|null, last_sign_in_at?: string|null, last_desktop_sign_in_at?: string|null, last_pwa_sign_in_at?: string|null, last_activity_at?: string|null, invite_sent_at?: string|null, password_updated_at?: string|null, pwa_password_set_at?: string|null, pwa_enabled?: boolean|null, pwa_disabled_reason?: string|null, allowed_outlet_ids?: unknown, capability_overrides?: Record<string, unknown>, local_capabilities?: string[], version?: number, has_pin?: unknown}} StaffUserExpectedView */
/** Form fields sent to users:create/update; optional PWA fields preserve the existing omitted-property behavior. */
/** @typedef {{name: string, email: string, pin: string, role: string, status: string, pwa_enabled: boolean, pwa_password: string, pwa_disabled_reason: string, allowed_outlet_ids: unknown[], capability_overrides: Record<string, unknown>, local_capabilities?: string[]}} StaffFormExpectedView */
/** Existing users:create/update payload fields; this type does not validate renderer or IPC data. */
/** @typedef {{name: string, email: string, role: string, status: string, allowed_outlet_ids: unknown[], capability_overrides: Record<string, unknown>, pin?: string, pwa_enabled?: boolean, pwa_password?: string, pwa_disabled_reason?: string}} StaffUserMutationPayloadExpectedView */
/** `usage:getSnapshot` forwards getUsageLimitSnapshot output or `{error}` on a caught failure; this view does not validate IPC. */
/** @typedef {{plan?: string, limits?: Record<string, number>, statuses?: {users?: {isBlocked: boolean, isAbovePlan?: boolean, isInGrace: boolean, remainingGrace: number|null}}, usage?: Record<string, unknown>, monthlyResetCopy?: string, recommendation?: unknown, error?: unknown}} StaffUsageSnapshotExpectedView */
/** Access-audit RPC rows are passed through without runtime validation. */
/** @typedef {{id: string|number, action: string, created_at: string, actor_name?: string|null, staff_name?: string|null, before_snapshot?: Record<string, unknown>|null, after_snapshot?: Record<string, unknown>|null}} StaffRestaurantAuditRowExpectedView */
/** Expected users:getAccessAudit result; the handler may instead return `{success:false,error}`. */
/** @typedef {{success?: boolean, error?: string, entries?: StaffRestaurantAuditRowExpectedView[]}} StaffAccessAuditResultExpectedView */
/** activity:getAll rows are passed through from the database/cache without runtime validation. */
/** @typedef {{id: string|number, action: string, timestamp: string, description: string, user_name?: string|null}} StaffActivityEntryExpectedView */
/** Expected mutation results returned by these main IPC handlers; the assertion does not validate IPC data. */
/** @typedef {{success?: boolean, error?: string, id?: string, mode?: string}} StaffMutationResultExpectedView */
/** Outlet projection used by this page; getAll IPC data is not runtime-validated here. */
/** @typedef {{id: string|null, name: string, type?: string|null}} StaffOutletExpectedView */
/** @typedef {{message?: string|null}|null|undefined} StaffCaughtErrorExpectedView */
/** Entitlement fields read from the auth/access provider by this page. */
/** @typedef {{plan?: string, lodge_id?: string|null, lodge_name?: string|null}} StaffEntitlementExpectedView */
/** Lodge identity fields read from settings; this expected view does not validate context data. */
/** @typedef {{lodge_id?: string|null, lodge_name?: string|null, company_name?: string|null}} StaffLodgeSettingsExpectedView */
/** @typedef {{icon: typeof ClipboardList, color: string, bg: string, label: string}} StaffActionConfigExpectedView */
/** @typedef {import('../../../shared/desktopIpcContracts.js').BackupInfoReadResult} StaffBackupInfoExpectedView */
/** @typedef {{capabilities?: Record<string, boolean|undefined>}} StaffCapabilitySnapshotExpectedView */
/** @typedef {{value: string, label?: string}} StaffRoleOptionExpectedView */
/** Return value read by the existing Local Staff API from its browser storage key. */
/** @typedef {ReturnType<ReturnType<typeof createLocalStaffApi>['pending']>} StaffPendingLocalOperationView */
/** Protected local status intent projection. It contains no approval PIN. */
/** @typedef {{key:string, command:'staff.status', operation_id:string, payload:{staff_id:string, status:'active'|'suspended', reason:string, approval_id?:string}, target_staff_id:string, target_name:string}} StaffStatusRecoveryExpectedView */
/** Protected local profile-update projection. It contains no new PIN or approver PIN. */
/** @typedef {{key:string,command:'staff.update',operation_id:string,payload:{staff_id:string,expected_version:number,display_name:string,role:string,reason:string,approval_id?:string},pin_required:boolean,target_staff_id:string,target_name:string}} StaffUpdateRecoveryExpectedView */

// Performance (staff activity) lives inside the Staff page for the lodging
// app so Starter teams can see it. Other products keep the existing
// Enterprise Workforce surface untouched.
const IS_LODGE_APP = getProductDefinition(getRuntimeProductId()).id === 'lodge-camp'

// Keep aligned with packages/bar-contracts/src/registry.ts. Local profile
// editing can remove permissions from a template, never add to it.
const LOCAL_ROLE_CAPABILITIES = Object.freeze({
  cashier: ['pos.view', 'pos.manage', 'pos.reports', 'inventory.view', 'customers.manage'],
  manager: ['pos.view', 'pos.manage', 'pos.void', 'pos.discount', 'pos.cashup', 'pos.reports', 'pos.menu_manage',
    'inventory.view', 'inventory.manage', 'inventory.approve', 'customers.manage', 'vouchers.manage', 'staff.manage',
    'accounting.read', 'accounting.manage', 'export.manage']
})

/** @type {StaffFormExpectedView} */
const emptyForm = {
  name: '',
  email: '',
  pin: '',
  approverPin: '',
  role: 'receptionist',
  status: 'active',
  pwa_enabled: false,
  pwa_password: '',
  pwa_disabled_reason: '',
  allowed_outlet_ids: [],
  capability_overrides: {},
  local_capabilities: []
}

const emptyResetForm = {
  password: '',
  confirmPassword: '',
  approverPin: ''
}

const MANAGER_MANAGED_ROLES = new Set(['cashier', 'supervisor', 'receptionist', 'operations'])

const RESTAURANT_CAPABILITY_KEYS = new Set([
  'pos.view', 'pos.manage', 'pos.void', 'pos.discount', 'pos.price_override',
  'pos.menu_manage', 'pos.cashup', 'pos.reports', 'pos.combined_reports',
  'reports.export',
  'inventory.view', 'inventory.manage', 'staff.view', 'staff.manage',
  'staff.permissions', 'reports.view', 'expenses.view', 'expenses.manage',
  'settings.view', 'settings.manage_general', 'system.health', 'sync.manage',
  'data.export', 'accounting.read', 'accounting.manage', 'accounting.export',
  'accounting.ap_pay', 'accounting.bank_approve', 'accounting.tax_file',
  'accounting.payroll_view', 'accounting.payroll_manage', 'accounting.close'
])

/** @param {string} role @param {boolean} [restaurantMode] */
function staffRoleLabel(role, restaurantMode = false) {
  if (!restaurantMode) return ROLE_DEFINITIONS[role]?.label || role || 'Staff'
  return /** @type {Record<string, string>} */ ({
    cashier: 'Till operator / cashier',
    supervisor: 'Service supervisor',
    finance: 'Finance & reporting',
    manager: 'Service manager',
    admin: 'Business owner / admin'
  })[role] || ROLE_DEFINITIONS[role]?.label || 'Restaurant staff'
}

/** @param {string} role @param {boolean} [restaurantMode] */
function staffRoleHighlights(role, restaurantMode = false) {
  if (!restaurantMode) return ROLE_DEFINITIONS[role]?.highlights || []
  return /** @type {Record<string, string[]>} */ ({
    cashier: ['Take orders', 'Take payment', 'Assigned outlets'],
    supervisor: ['Service oversight', 'Voids & discounts', 'Cash close'],
    finance: ['Payment review', 'Expenses', 'Sales reports'],
    manager: ['Daily operations', 'Team access', 'Stock & cash control'],
    admin: ['Business setup', 'Access control', 'Recovery & subscription']
  })[role] || ROLE_DEFINITIONS[role]?.highlights || []
}

/** @param {StaffCapabilitySnapshotExpectedView|null|undefined} snapshot @param {boolean} [restaurantMode] */
function visibleCapabilityEntries(snapshot, restaurantMode = false) {
  return Object.entries(snapshot?.capabilities || {}).filter(([capability, allowed]) => (
    allowed && (!restaurantMode || RESTAURANT_CAPABILITY_KEYS.has(capability))
  ))
}

/** @param {string} role */
function isManagerManagedRole(role) {
  return MANAGER_MANAGED_ROLES.has(normalizeAppRole(role))
}

/** @param {string} role */
function roleTone(role) {
  return /** @type {Record<string, string>} */ ({
    cashier: 'bg-orange-100 text-orange-700',
    supervisor: 'bg-teal-100 text-teal-700',
    receptionist: 'bg-emerald-100 text-emerald-700',
    operations: 'bg-amber-100 text-amber-700',
    finance: 'bg-sky-100 text-sky-700',
    manager: 'bg-violet-100 text-violet-700',
    admin: 'bg-rose-100 text-rose-700'
  })[role] || 'bg-gray-100 text-gray-600'
}

/** @param {string} role @param {boolean} restaurantMode */
function roleDescription(role, restaurantMode) {
  if (!restaurantMode) return ROLE_DEFINITIONS[role]?.description || ROLE_DEFINITIONS.receptionist.description
  return /** @type {Record<string, string>} */ ({
    cashier: 'Takes orders, payments, and open tabs at assigned outlets.',
    supervisor: 'Supervises service, approves discounts and voids, and reviews outlet sales.',
    finance: 'Reviews payments, refunds, expenses, settlements, and sales reports.',
    manager: 'Runs daily service operations, staff access, stock, cash controls, and owner reporting.',
    admin: 'Owns business configuration, subscriptions, recovery tools, and high-risk controls.'
  })[role] || ROLE_DEFINITIONS[role]?.description || 'Service operational access.'
}

/** @param {string|number|null|undefined} value */
function formatShortDate(value) {
  if (!value) return ''
  return new Date(value).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
}

/** @param {string|number|null|undefined} value */
function formatDateTime(value) {
  if (!value) return ''
  return new Date(value).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** @param {string} status */
function statusTone(status) {
  return {
    active: 'bg-emerald-100 text-emerald-700',
    suspended: 'bg-amber-100 text-amber-700',
    archived: 'bg-slate-200 text-slate-700'
  }[/** @type {'active'|'suspended'|'archived'} */ (normalizeStaffStatus(status))] || 'bg-slate-100 text-slate-600'
}

function summarizeActivity(staffUser, localAuthority = false) {
  const items = []
  if (staffUser.last_desktop_sign_in_at) items.push(`Desktop sign-in ${formatDateTime(staffUser.last_desktop_sign_in_at)}`)
  if (staffUser.last_pwa_sign_in_at) items.push(`Mobile sign-in ${formatDateTime(staffUser.last_pwa_sign_in_at)}`)
  if (staffUser.last_activity_at) items.push(`Last activity ${formatDateTime(staffUser.last_activity_at)}`)
  if (staffUser.invite_sent_at && !staffUser.last_sign_in_at) items.push(`Invite sent ${formatDateTime(staffUser.invite_sent_at)}`)
  if (staffUser.password_updated_at) items.push(`Password updated ${formatDateTime(staffUser.password_updated_at)}`)
  // The local staff read deliberately does not expose PIN presence, so it
  // must not claim that no PIN exists.
  if (!localAuthority) items.push(staffUser.has_pin || staffUser.pin_hash ? 'Approval PIN set' : 'No approval PIN')
  return items
}

/** @param {StaffFormExpectedView} form @param {StaffUserExpectedView|null} [existingUser] */
/** @param {StaffFormExpectedView} form @param {StaffUserExpectedView|null} [existingUser] @returns {StaffUserMutationPayloadExpectedView} */
function buildUserPayload(form, existingUser = null) {
  /** @type {StaffUserMutationPayloadExpectedView} */
  const payload = {
    name: form.name,
    email: form.email,
    role: form.role,
    status: form.status,
    allowed_outlet_ids: Array.isArray(form.allowed_outlet_ids) ? form.allowed_outlet_ids : [],
    capability_overrides: form.capability_overrides && typeof form.capability_overrides === 'object' ? form.capability_overrides : {}
  }

  if (form.pin) payload.pin = form.pin

  const pwaEligible = isPwaEligibleRole(form.role)
  const existingEligible = isPwaEligibleRole(existingUser?.role)
  const pwaToggleChanged = form.pwa_enabled !== (existingUser?.pwa_enabled === true)
  const pwaReasonChanged = !form.pwa_enabled && (form.pwa_disabled_reason || '') !== (existingUser?.pwa_disabled_reason || '')
  const pwaPasswordChanged = Boolean(form.pwa_password)

  if (!existingUser) {
    if (pwaEligible) {
      payload.pwa_enabled = form.pwa_enabled === true
      if (form.pwa_password) payload.pwa_password = form.pwa_password
      if (!form.pwa_enabled && form.pwa_disabled_reason) payload.pwa_disabled_reason = form.pwa_disabled_reason
    }
    return payload
  }

  if (pwaPasswordChanged) payload.pwa_password = form.pwa_password
  if (pwaToggleChanged) payload.pwa_enabled = form.pwa_enabled === true
  if (pwaReasonChanged) payload.pwa_disabled_reason = form.pwa_disabled_reason

  if (existingEligible && !pwaEligible) {
    payload.role = form.role
  }

  return payload
}

function StaffMembers() {
  const navigate = useNavigate()
  const { user: currentUser } = useAuth()
  const access = useAccess()
  const features = useFeatures()
  const starterAccessLite = features?.staff_basic === true && features?.staff !== true
  const pwaFeatureEnabled = features?.pwa === true
  const { settings } = useSettings()
  const entitlementView = /** @type {StaffEntitlementExpectedView|null|undefined} */ (access?.entitlement)
  const propertyType = settings?.property_type || settings?.business_type || 'lodge'
  const restaurantMode = isRestaurantOnly(propertyType)
  const barOnly = isBarOnlyMode(settings)
  const [pendingLocalStaff, setPendingLocalStaff] = useState(/** @type {StaffPendingLocalOperationView} */ (null))
  const [pendingLocalStatus, setPendingLocalStatus] = useState(/** @type {StaffStatusRecoveryExpectedView[]} */ ([]))
  const [pendingLocalUpdates, setPendingLocalUpdates] = useState(/** @type {StaffUpdateRecoveryExpectedView[]} */ ([]))
  const [localEditReason, setLocalEditReason] = useState('')
  const [localApprovalPin, setLocalApprovalPin] = useState('')
  const propertyLabel = barOnly ? 'bar' : restaurantMode ? 'restaurant' : 'lodge'
  const currentRole = normalizeAppRole(currentUser?.role)
  // Same committed local signal as the Bar shell. Local Bar staff reads and
  // creates use the local adapter; cloud IPC is not registered in this workspace.
  const localAuthority = settings?.authority_mode === 'bar_local' || currentUser?.localAuthority === true
  const localStaffApi = useMemo(() => {
    if (!localAuthority) return null
    try {
      return createLocalStaffApi(window.api.barLocal, {
        businessId: settings?.lodge_id || settings?.id,
        outletId: settings?.outlet_id,
        staffId: currentUser?.id
      })
    } catch { return null }
  }, [localAuthority, settings?.lodge_id, settings?.id, settings?.outlet_id, currentUser?.id])
  const canManageStaff = canAccessCapability(access, 'staff.manage')
  const canSetRoles = canManageStaff && !starterAccessLite && ['admin', 'super_admin'].includes(currentRole)
  const isLimitedStaffManager = canManageStaff && currentRole === 'manager'

  const [users, setUsers] = useState([])
  const [statusRequest, setStatusRequest] = useState(null)
  const [statusPin, setStatusPin] = useState('')
  const [statusBusy, setStatusBusy] = useState(false)
  const [statusError, setStatusError] = useState('')
  const [usageSnapshot, setUsageSnapshot] = useState(null)
  const usageLimits = usageSnapshot?.limits || getEffectiveUsageLimits(access?.entitlement || {})
  const [showUpgradePrompt, setShowUpgradePrompt] = useState(false)
  const [showModal, setShowModal] = useState(false)
  const [editingId, setEditingId] = useState(/** @type {StaffUserExpectedView['id']|null} */ (null))
  const [editingUser, setEditingUser] = useState(/** @type {StaffUserExpectedView|null} */ (null))
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [outlets, setOutlets] = useState(/** @type {{id: string|null, name: string, type?: string|null}[]} */ ([]))
  const [outletsReady, setOutletsReady] = useState(false)
  const [resetTarget, setResetTarget] = useState(/** @type {StaffUserExpectedView|null} */ (null))
  const [resetForm, setResetForm] = useState(emptyResetForm)
  const [resetError, setResetError] = useState('')
  const [resetLoading, setResetLoading] = useState(false)
  const [inviteLoadingId, setInviteLoadingId] = useState(/** @type {StaffUserExpectedView['id']|null} */ (null))
  const [inviteNotice, setInviteNotice] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(/** @type {StaffUserExpectedView|null} */ (null))
  const [deleteError, setDeleteError] = useState('')
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [showCreatePassword, setShowCreatePassword] = useState(false)
  const [showPin, setShowPin] = useState(false)
  const [showPwaPassword, setShowPwaPassword] = useState(false)
  const [showResetPassword, setShowResetPassword] = useState(false)
  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [sortBy, setSortBy] = useState(/** @type {'role_asc'|'name_asc'|'name_desc'|'created_desc'|'pwa_first'} */ ('role_asc'))
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState(/** @type {'active'|'suspended'|'archived'|'all'} */ ('active'))
  const [loadingUsers, setLoadingUsers] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [statusTarget, setStatusTarget] = useState(/** @type {{staff: StaffUserExpectedView, status: 'active'|'suspended'}|null} */ (null))
  const [statusReason, setStatusReason] = useState('')
  const [statusSaving, setStatusSaving] = useState(false)
  const [pendingStatusPins, setPendingStatusPins] = useState(/** @type {Record<string,string>} */ ({}))
  const [pendingUpdatePins, setPendingUpdatePins] = useState(/** @type {Record<string,string>} */ ({}))
  const [pendingUpdateApprovalPins, setPendingUpdateApprovalPins] = useState(/** @type {Record<string,string>} */ ({}))
  const [showPermissionOverrides, setShowPermissionOverrides] = useState(false)
  const currentPlan = normalizeSubscriptionPlan(usageSnapshot?.plan || entitlementView?.plan || 'Starter')
  const statusTargetHasPending = Boolean(statusTarget && pendingLocalStatus.some((action) => action.target_staff_id === statusTarget.staff.id))
  const statusTargetApprovalSaved = Boolean(statusTarget && pendingLocalStatus.some((action) => action.target_staff_id === statusTarget.staff.id
    && action.payload.status === statusTarget.status && action.payload.reason === statusReason && action.payload.approval_id))

  useEffect(() => {
    let active = true
    setOutletsReady(false)
    // A local Bar owns its outlet list. The cloud outlet API is not the
    // authority there, so assigning a cashier must read the signed-in Bar's
    // own outlets instead of showing an empty list.
    const read = localAuthority
      ? Promise.resolve(window.api?.barLocal?.query?.('bootstrap', {})).then((result) => {
        const scope = result?.scope
        const rows = result?.data?.outlets
        if (result?.complete !== true || result?.pagination?.has_more !== false
          || !scope || !Array.isArray(rows)) {
          throw new Error('The local outlet list could not be verified.')
        }
        return rows.filter((row) => row && typeof row.id === 'string' && typeof row.name === 'string')
      })
      : window.api.outlets.getAll()
    read
      .then(d => { if (active) setOutlets(Array.isArray(d) ? d : []) })
      .catch(() => { if (active) setOutlets([]) })
      .finally(() => { if (active) setOutletsReady(true) })
    return () => { active = false }
  }, [localAuthority])

  const availableRoles = useMemo(() => {
    return getRoleOptions().filter(/** @param {StaffRoleOptionExpectedView} role */ (role) => {
      if (localAuthority && !['manager', 'cashier'].includes(role.value)) return false
      if (role.value === 'super_admin') return false
      if (starterAccessLite && !['receptionist', 'operations'].includes(role.value)) return false
      if (restaurantMode && ['receptionist', 'operations'].includes(role.value)) return false
      if (isLimitedStaffManager && !isManagerManagedRole(role.value)) return false
      if (role.value === 'admin') return currentUser?.role === 'admin' || currentUser?.role === 'super_admin' || currentUser?.isMasterAdmin
      return true
    })
  }, [currentUser?.isMasterAdmin, currentUser?.role, isLimitedStaffManager, localAuthority, restaurantMode, starterAccessLite])

  const load = useCallback(async () => {
    setLoadingUsers(true)
    setLoadError('')
    try {
      let data
      if (localAuthority) {
        if (!localStaffApi) throw new Error('Your local Bar staff service is unavailable. Sign in again on this Bar; no cloud staff data was used.')
        data = await localStaffApi.list()
      } else {
        data = await window.api.users.getAll()
      }
      setUsers(Array.isArray(data) ? data : [])
      // A local Bar's limits come from its own entitlement, not the cloud
      // usage snapshot. Keep the local staff count as the used value.
      if (!localAuthority) {
        window.api.usage.getSnapshot?.().then((snapshot) => {
          if (!snapshot?.error) setUsageSnapshot(snapshot)
        }).catch(() => {})
      }
    } catch (loadFailure) {
      setUsers([])
      setLoadError((/** @type {{message?: string}|null|undefined} */ (loadFailure))?.message || 'Could not load the service team. Check the connection, then try again.')
    } finally {
      setLoadingUsers(false)
    }
  }, [localStaffApi, localAuthority])

  const adminCount = useMemo(
    () => users.filter((user) => normalizeAppRole(user.role) === 'admin' && ['active', 'suspended'].includes(normalizeStaffStatus(user.status))).length,
    [users]
  )
  const cloudUserLimitStatus = usageSnapshot?.statuses?.users || canCreateUser({ plan: access?.entitlement?.plan || 'Starter', used: users.length, limits: usageLimits })
  // One derived value for every consumer on this page. A local Bar's staff
  // capacity belongs to its own entitlement and local service, so the cloud
  // plan cap must never block, warn or upsell here.
  const userLimitStatus = localAuthority
    ? { ...cloudUserLimitStatus, isBlocked: false, isAbovePlan: false }
    : cloudUserLimitStatus
  const staffEarlyPrompt = getEarlyUpgradePromptState({
    plan: currentPlan,
    bookingsUsage: usageSnapshot?.usage?.monthlyBookings ?? 0,
    roomsUsage: usageSnapshot?.usage?.rooms ?? 0,
    usersUsage: usageSnapshot?.usage?.users ?? users.length,
    limits: usageLimits
  })
  const showStaffEarlyPrompt = !localAuthority && !userLimitStatus.isBlocked && staffEarlyPrompt.shouldPrompt

  const sortedUsers = useMemo(() => {
    const roleLabel = (/** @type {StaffUserExpectedView} */ user) => {
      const snapshot = buildCapabilitySnapshot({
        role: user.role,
        features: access?.features || {}
      })
          const roleInfo = ROLE_DEFINITIONS[snapshot.role] || ROLE_DEFINITIONS[restaurantMode ? 'cashier' : 'receptionist']
      return staffRoleLabel(snapshot.role, restaurantMode) || roleInfo.label || snapshot.role || ''
    }

    return [...users].sort((a, b) => {
      switch (sortBy) {
        case 'name_asc':
          return String(a.name || '').localeCompare(String(b.name || ''))
        case 'name_desc':
          return String(b.name || '').localeCompare(String(a.name || ''))
        case 'created_desc':
          return String(b.created_at || '').localeCompare(String(a.created_at || ''))
        case 'pwa_first': {
          const aEnabled = isPwaEligibleRole(a.role) && a.pwa_enabled === true
          const bEnabled = isPwaEligibleRole(b.role) && b.pwa_enabled === true
          if (aEnabled !== bEnabled) return aEnabled ? -1 : 1
          return String(a.name || '').localeCompare(String(b.name || ''))
        }
        case 'role_asc':
        default:
          return roleLabel(a).localeCompare(roleLabel(b)) || String(a.name || '').localeCompare(String(b.name || ''))
      }
    })
  }, [access?.features, restaurantMode, sortBy, users])
  const filteredUsers = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()
    return sortedUsers.filter((staffUser) => {
      const statusMatches = statusFilter === 'all' || normalizeStaffStatus(staffUser.status) === statusFilter
      if (!statusMatches) return false
      if (!needle) return true
      const snapshot = buildCapabilitySnapshot({
        role: staffUser.role,
        features: access?.features || {},
        capabilityOverrides: staffUser.capability_overrides || {}
      })
      return [staffUser.name, staffUser.email, staffRoleLabel(snapshot.role, restaurantMode)]
        .some((value) => String(value || '').toLowerCase().includes(needle))
    })
  }, [access?.features, restaurantMode, searchQuery, sortedUsers, statusFilter])
  const hasStaffFilters = Boolean(searchQuery.trim()) || statusFilter !== 'active'
  const userLimitMessage = localAuthority
    ? ''
    : userLimitStatus.isAbovePlan
      ? `This ${propertyLabel} is above the ${usageSnapshot?.plan || access?.entitlement?.plan || 'Starter'} plan limits. Existing records remain available, but new records are restricted until usage is reduced or the plan is upgraded.`
      : userLimitStatus.isBlocked
        ? `Staff creation is restricted because this ${propertyLabel} has reached the ${usageSnapshot?.plan || access?.entitlement?.plan || 'Starter'} user limit.`
        : ''
  const rolePreview = useMemo(() => {
    const previousRole = editingUser?.role || (restaurantMode ? 'cashier' : 'receptionist')
    const fromSnapshot = buildCapabilitySnapshot({
      role: previousRole,
      features: access?.features || {},
      capabilityOverrides: editingUser?.capability_overrides || {}
    })
    const toSnapshot = buildCapabilitySnapshot({
      role: form.role,
      features: access?.features || {},
      capabilityOverrides: form.capability_overrides || {}
    })
    // Same relevance filter as the rest of the page: never preview lodging or
    // other out-of-scope permissions for a Bar/restaurant team.
    const relevant = (capability) => !restaurantMode || RESTAURANT_CAPABILITY_KEYS.has(capability)
    const gained = Object.keys(toSnapshot.capabilities || {}).filter((capability) => (
      toSnapshot.capabilities?.[capability] === true && fromSnapshot.capabilities?.[capability] !== true
    )).filter(relevant)
    const lost = Object.keys(fromSnapshot.capabilities || {}).filter((capability) => (
      fromSnapshot.capabilities?.[capability] === true && toSnapshot.capabilities?.[capability] !== true
    )).filter(relevant)
    return {
      fromSnapshot,
      toSnapshot,
      gained,
      lost
    }
  }, [access?.features, editingUser?.capability_overrides, editingUser?.role, form.capability_overrides, form.role, restaurantMode])

  useEffect(() => {
    load()
  }, [load])

  // Last-active-owner check for the local flow, derived from the current
  // staff list (fresh row for the target when present). Row buttons use the
  // same derivation inline; handlers below re-check it so direct invocation
  // of a handler cannot bypass the disabled button. The local staff adapter
  // re-checks against its own fresh staff list, and the local service
  // re-checks under lock as the authoritative guard.
  const isLastActiveLocalOwner = (/** @type {{id?: string, role?: string|null, status?: string|null}|null|undefined} */ staffUser) => {
    if (!localAuthority || !staffUser) return false
    const current = users.find((row) => row.id === staffUser.id) || staffUser
    return String(current.role || '').toLowerCase() === 'owner'
      && normalizeStaffStatus(current.status) === 'active'
      && users.filter((row) => String(row.role || '').toLowerCase() === 'owner' && normalizeStaffStatus(row.status) === 'active').length <= 1
  }

  const openAdd = () => {
    if (!localAuthority && userLimitStatus.isBlocked) {
      setShowUpgradePrompt(true)
      return
    }
    setEditingId(null)
    setEditingUser(null)
    setLocalEditReason('')
    setLocalApprovalPin('')
    setForm({ ...emptyForm, role: localAuthority ? 'cashier' : restaurantMode ? 'cashier' : 'receptionist' })
    setResetForm(emptyResetForm)
    setShowCreatePassword(false)
    setShowPin(false)
    setShowPwaPassword(false)
    setShowPermissionOverrides(false)
    setError('')
    setShowModal(true)
  }

  const openEdit = (/** @type {StaffUserExpectedView} */ user) => {
    if (isLastActiveLocalOwner(user)) {
      setInviteNotice('At least one active owner must remain. The last active owner cannot be edited here; activate another owner first.')
      return
    }
    setEditingId(user.id)
    setEditingUser(user)
    setLocalEditReason('')
    setLocalApprovalPin('')
    setForm({
      // users:getAll preserves the raw database/cache name; the edit form
      // expects the producer's ordinary text value without validating it.
      name: /** @type {string} */ (user.name),
      email: user.email,
      pin: '',
      // The role is passed through from the safe-user projection unchanged.
      role: /** @type {string} */ (user.role || (restaurantMode ? 'cashier' : 'receptionist')),
      status: normalizeStaffStatus(user.status),
      pwa_enabled: user.pwa_enabled === true,
      pwa_password: '',
      pwa_disabled_reason: user.pwa_disabled_reason || '',
      allowed_outlet_ids: Array.isArray(user.allowed_outlet_ids) ? user.allowed_outlet_ids : [],
      capability_overrides: user.capability_overrides && typeof user.capability_overrides === 'object' ? user.capability_overrides : {},
      local_capabilities: Array.isArray(user.local_capabilities) ? user.local_capabilities : []
    })
    setShowPin(false)
    setShowPwaPassword(false)
    const roleCapabilities = LOCAL_ROLE_CAPABILITIES[user.role] || []
    const selectedLocalCapabilities = Array.isArray(user.local_capabilities) ? user.local_capabilities : roleCapabilities
    setShowPermissionOverrides(localAuthority
      ? selectedLocalCapabilities.length !== roleCapabilities.length || roleCapabilities.some((capability) => !selectedLocalCapabilities.includes(capability))
      : Object.keys(user.capability_overrides || {}).length > 0)
    setError('')
    setShowModal(true)
  }

  const openResetPassword = (/** @type {StaffUserExpectedView} */ user) => {
    setResetTarget(user)
    setResetForm(emptyResetForm)
    setShowResetPassword(false)
    setShowResetConfirm(false)
    setResetError('')
  }

  const openDelete = (/** @type {StaffUserExpectedView} */ user) => {
    setDeleteTarget(user)
    setDeleteError('')
  }

  const handleSave = async (/** @type {React.FormEvent<HTMLFormElement>} */ event) => {
    event.preventDefault()
    setLoading(true)
    setError('')

    if (localAuthority) {
      if (!form.name.trim()) { setLoading(false); setError('Enter the staff member’s name.'); return }
      if (editingId && editingUser && isLastActiveLocalOwner(editingUser)) { setLoading(false); setError('At least one active owner must remain. The last active owner cannot be edited here; activate another owner first.'); return }
      try {
        if (editingId && editingUser) {
          await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).update({
            targetStaffId: editingId, expectedVersion: editingUser.version, displayName: form.name,
            role: form.role, capabilities: form.local_capabilities || [],
            newPin: form.pin, reason: localEditReason, approverPin: localApprovalPin
          })
          setInviteNotice(`${form.name.trim()} was updated in the local Bar database. Their active sessions were revoked.`)
        } else if (editingId) {
          throw new Error('The selected local staff record could not be verified. Refresh the Staff page before editing.')
        } else {
          await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).create(window.localStorage, { display_name: form.name, role: form.role, pin: form.pin })
          setInviteNotice(`${form.name.trim()} was created in the local Bar database. Give the staff member their ID from the list and their PIN in person.`)
        }
        setPendingLocalStaff(null); setLocalApprovalPin(''); setLocalEditReason('')
        setShowModal(false); setForm({ ...emptyForm, role: 'cashier' }); await load()
      } catch (cause) {
        setError((/** @type {StaffCaughtErrorExpectedView} */ (cause))?.message || 'The local staff operation remains unresolved. Retry its saved operation before starting another update.')
        setPendingLocalStaff((/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).pending(window.localStorage))
        try {
          const rows = await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).list()
          setPendingLocalStatus(await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).listPendingStatusActions(rows))
          setPendingLocalUpdates(await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).listPendingUpdateActions(rows))
        } catch { /* keep the exact protected recovery marker and current form visible */ }
      }
      finally { setLoading(false) }
      return
    }

    if (starterAccessLite) {
      const isExistingStarterOwner = editingUser && normalizeAppRole(editingUser.role) === 'admin' && normalizeAppRole(form.role) === 'admin'
      if (!['receptionist', 'operations'].includes(form.role) && !isExistingStarterOwner) {
        setLoading(false)
        setError('Starter users can only use the Receptionist or Operations role templates.')
        return
      }
      if (Object.keys(form.capability_overrides || {}).length > 0 || form.pwa_enabled || (form.allowed_outlet_ids || []).length > 0) {
        setLoading(false)
        setError('Starter user access uses fixed role templates. Custom permissions and outlet assignments are available on Standard; Manager mobile app access is available on Pro.')
        return
      }
    }

    if (isLimitedStaffManager && !isManagerManagedRole(form.role)) {
      setLoading(false)
      setError('Managers can create and maintain service-team accounts only. Ask an administrator to assign manager, finance, or owner access.')
      return
    }

    if (form.pin && (form.pin.length < 4 || form.pin.length > 6)) {
      setLoading(false)
      setError('Approval PIN must be 4–6 digits.')
      return
    }

    if (form.pwa_password && form.pwa_password.length < 6) {
      setLoading(false)
      setError('Manager mobile app password must be at least 6 characters.')
      return
    }

    if (form.pwa_enabled && !isPwaEligibleRole(form.role)) {
      setLoading(false)
      setError('Only Manager and Admin roles can receive manager mobile app access.')
      return
    }

    if (form.pwa_enabled && !form.pwa_password && !editingUser?.pwa_password_set_at) {
      setLoading(false)
      setError('Set a separate manager mobile app password before enabling access.')
      return
    }

    if (isPosOutletScopedRole(form.role) && !outletsReady) {
      setLoading(false)
      setError('Outlet access is still loading. Wait a moment, then select at least one outlet.')
      return
    }

    if (isPosOutletScopedRole(form.role) && outlets.length === 0) {
      setLoading(false)
      setError(`Set up a POS outlet before adding a ${barOnly ? 'cashier or bar supervisor' : 'till operator or service supervisor'}. They cannot sell without an assigned outlet.`)
      return
    }

    if (isPosOutletScopedRole(form.role) && form.allowed_outlet_ids.length === 0) {
      setLoading(false)
      setError('Select at least one outlet for this role. Without an outlet, this user will be blocked from POS.')
      return
    }

    let result
    if (editingId) {
      if (localAuthority) {
        if (!localStaffApi) { setLoading(false); setError('Your local Bar staff service is unavailable. Sign in again on this Bar; no cloud staff change was made.'); return }
        const base = new Set(Array.isArray(editingUser?.capabilities) ? editingUser.capabilities : [])
        for (const [key, value] of Object.entries(form.capability_overrides || {})) {
          if (value === true) base.add(key)
          else if (value === false) base.delete(key)
        }
        base.add('pos.view')
        const localRole = ['manager', 'admin', 'super_admin', 'supervisor'].includes(String(form.role)) ? 'manager' : 'cashier'
        try {
          result = await localStaffApi.update({
            targetStaffId: editingId, expectedVersion: Number(editingUser?.version),
            displayName: form.name, role: localRole, capabilities: [...base].sort(),
            reason: 'Updated from the Bar team screen', newPin: form.pin || '',
            approverPin: form.approverPin || ''
          })
        } catch (error) {
          setLoading(false)
          setError(error?.message || 'The local staff change could not be saved.')
          return
        }
      } else {
        result = await window.api.users.update(editingId, buildUserPayload(form, editingUser))
      }
    } else {
      // Same effective status as the rest of the page (never blocks locally).
      if (userLimitStatus.isBlocked) {
        const plan = entitlementView?.plan || 'Starter'
        const nextPlan = plan === 'Starter' ? 'Standard' : 'Pro'
        setLoading(false)
        setError(`User limit reached: ${plan} allows up to ${usageLimits.users} staff accounts. Upgrade to ${nextPlan} for ${nextPlan === 'Standard' ? '5' : 'unlimited'} users.`)
        return
      }
      if (localAuthority) {
        if (!localStaffApi) { setLoading(false); setError('Your local Bar staff service is unavailable. Sign in again on this Bar; no cloud staff account was created.'); return }
        // A local Bar account signs in with staff ID + private PIN; there is
        // no email password. The visible PIN field is the credential.
        if (!/^\d{4,12}$/.test(String(form.pin || ''))) {
          setLoading(false)
          setError('Set a private staff PIN between 4 and 12 digits.')
          return
        }
        const localRole = ['manager', 'admin', 'super_admin', 'supervisor'].includes(String(form.role)) ? 'manager' : 'cashier'
        try {
          result = await localStaffApi.create(window.localStorage, {
            display_name: form.name,
            role: localRole,
            pin: form.pin
          })
        } catch (error) {
          setLoading(false)
          setError(error?.message || 'The local staff account could not be created.')
          return
        }
      } else {
        if (!resetForm.password) {
          setLoading(false)
          setError('Password is required for new staff')
          return
        }
        if (resetForm.password.length < 6) {
          setLoading(false)
          setError('Desktop password must be at least 6 characters.')
          return
        }
        result = await window.api.users.create({
          ...buildUserPayload(form),
          password: resetForm.password
        })
      }
    }

    setLoading(false)
    const expectedResult = /** @type {StaffMutationResultExpectedView} */ (result)
    if (expectedResult?.success === false) {
      setError(expectedResult.error || 'Failed to save staff account.')
      return
    }

    setShowModal(false)
    setResetForm(emptyResetForm)
    load()
  }

  const retryLocalStaffCreate = async () => {
    if (!localAuthority || !pendingLocalStaff || loading) return
    setLoading(true); setError('')
    try {
      await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).retry(window.localStorage)
      setPendingLocalStaff(null); setInviteNotice('The saved local staff operation was confirmed by the local authority.'); await load()
    } catch (cause) { setError((/** @type {StaffCaughtErrorExpectedView} */ (cause))?.message || 'The saved local staff operation remains unresolved.'); setPendingLocalStaff((/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).pending(window.localStorage)) }
    finally { setLoading(false) }
  }

  const handleResetPassword = async (/** @type {React.FormEvent<HTMLFormElement>} */ event) => {
    event.preventDefault()
    if (localAuthority) { setResetError('Password reset is not available for local Bar identities. No hosted request was sent.'); return }
    setResetLoading(true)
    setResetError('')

    if (!resetForm.password || resetForm.password.length < 6) {
      setResetLoading(false)
      setResetError('Desktop password must be at least 6 characters.')
      return
    }

    if (resetForm.password !== resetForm.confirmPassword) {
      setResetLoading(false)
      setResetError('Password confirmation does not match.')
      return
    }

    if (localAuthority) {
      if (!localStaffApi) { setResetLoading(false); setResetError('Your local Bar staff service is unavailable. Sign in again on this Bar; no cloud password was touched.'); return }
      const base = Array.isArray(resetTarget?.capabilities) ? resetTarget.capabilities : []
      const localRole = ['manager', 'admin', 'super_admin', 'supervisor'].includes(String(resetTarget?.role)) ? 'manager' : 'cashier'
      try {
        await localStaffApi.update({
          targetStaffId: resetTarget?.id, expectedVersion: Number(resetTarget?.version),
          displayName: resetTarget?.name || '', role: localRole,
          capabilities: [...new Set([...base, 'pos.view'])].sort(),
          reason: 'PIN reset from the Bar team screen',
          newPin: resetForm.password, approverPin: resetForm.approverPin || ''
        })
        setResetLoading(false)
        setResetTarget(null)
        setResetForm(emptyResetForm)
        setInviteNotice('Staff PIN updated.')
        await load()
      } catch (error) {
        setResetLoading(false)
        setResetError(error?.message || 'The local staff PIN could not be reset.')
      }
      return
    }
    const result = await window.api.users.resetPassword(resetTarget?.id, resetForm.password)
    setResetLoading(false)

    if (result?.success === false) {
      setResetError(result.error || 'Failed to reset password.')
      return
    }

    setResetTarget(null)
    setResetForm(emptyResetForm)
    setInviteNotice(`Password updated for ${resetTarget?.email || 'staff account'}.`)
    await load()
  }

  const handleSendInvite = async (/** @type {StaffUserExpectedView} */ staffUser) => {
    if (localAuthority) { setInviteNotice('Local Bar staff sign in with their staff ID and PIN. No hosted request was sent.'); return }
    setInviteLoadingId(staffUser.id)
    setInviteNotice('')
    try {
      if (localAuthority) { setInviteNotice('Local Bar staff sign in with a private Staff PIN — no email invite is needed.'); return }
      const result = await window.api.users.sendInvite(staffUser.id)
      if (result?.success === false) {
        setInviteNotice(result.error || 'Could not send invite or reset link.')
        return
      }
      const action = result.mode === 'invite' ? 'Invite' : 'Password reset link'
      setInviteNotice(`${action} sent to ${staffUser.email}.`)
      await load()
    } catch (e) {
      setInviteNotice((/** @type {StaffCaughtErrorExpectedView} */ (e))?.message || 'Could not send invite or reset link.')
    } finally {
      setInviteLoadingId(null)
    }
  }

  const handleDelete = async () => {
    if (localAuthority) {
      setDeleteError('Local Bar staff are suspended instead of deleted, so their sales and cash history stay intact. Use Suspend on the staff row.')
      return
    }
    setDeleteLoading(true)
    setDeleteError('')

    const result = /** @type {StaffMutationResultExpectedView} */ (await window.api.users.delete(deleteTarget?.id))
    setDeleteLoading(false)

    if (result?.success === false) {
      setDeleteError(result.error || 'Failed to delete staff account.')
      return
    }

    setDeleteTarget(null)
    await load()
  }

  const handleStatusChange = async (staffUser, status) => {
    const nextStatus = normalizeStaffStatus(status)
    if (localAuthority) {
      if (!localStaffApi) { setInviteNotice('Your local Bar staff service is unavailable. Sign in again on this Bar; no cloud status change was made.'); return }
      if (nextStatus === 'suspended' && isLastActiveLocalOwner(staffUser)) { setInviteNotice('At least one active owner must remain. The last active owner cannot be suspended; activate another owner first.'); return }
      setStatusRequest({ staffUser, status: nextStatus })
      setStatusPin('')
      setStatusError('')
      return
    }
    const result = await window.api.users.update(staffUser.id, { status: nextStatus })
    if (result?.success === false) {
      setInviteNotice(result.error || 'Could not update staff status.')
      return
    }
    const mobileAccessStep = nextStatus === 'active' && pwaFeatureEnabled && isPwaEligibleRole(staffUser.role) && staffUser.pwa_enabled !== true
      ? ' To restore Manager app access, open Edit and enable Manager mobile app access.'
      : ''
    setInviteNotice(`${staffUser.name} is now ${STAFF_STATUS_LABELS[nextStatus].toLowerCase()}.${mobileAccessStep}`)
    await load()
  }

  const confirmStatusChange = async () => {
    if (!statusRequest || statusBusy) return
    if (statusRequest.status === 'suspended' && isLastActiveLocalOwner(statusRequest.staffUser)) {
      setStatusError('At least one active owner must remain. The last active owner cannot be suspended; activate another owner first.')
      return
    }
    if (!/^\d{4,12}$/.test(String(statusPin || ''))) {
      setStatusError('Enter the approver’s Staff PIN (4–12 digits).')
      return
    }
    setStatusBusy(true)
    setStatusError('')
    try {
      await localStaffApi.changeStatus({
        targetStaffId: statusRequest.staffUser.id,
        status: statusRequest.status === 'active' ? 'active' : 'suspended',
        reason: 'Status changed from the Bar team screen',
        pin: statusPin
      })
      setInviteNotice(`${statusRequest.staffUser.name} is now ${STAFF_STATUS_LABELS[statusRequest.status].toLowerCase()}.`)
      setStatusRequest(null)
      setStatusPin('')
      await load()
    } catch (error) {
      setStatusError(error?.message || 'Could not update staff status.')
    } finally {
      setStatusBusy(false)
    }
  }

  const loadLocalStatusRecoveries = async () => {
    const rows = await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).list()
    setPendingLocalStatus(await (/** @type {NonNullable<typeof localStaffApi>} */ (localStaffApi)).listPendingStatusActions(rows))
  }

  const submitLocalStaffStatus = async (/** @type {React.FormEvent<HTMLFormElement>} */ event) => {
    event.preventDefault()
    if (!localAuthority || !localStaffApi || !statusTarget || statusSaving) return
    if (statusTarget.status === 'suspended' && isLastActiveLocalOwner(statusTarget.staff)) {
      setStatusError('At least one active owner must remain. The last active owner cannot be suspended; activate another owner first.')
      return
    }
    setStatusSaving(true); setStatusError(''); setInviteNotice('')
    try {
      await localStaffApi.changeStatus({
        targetStaffId: statusTarget.staff.id,
        status: statusTarget.status,
        reason: statusReason,
        pin: statusPin
      })
      setInviteNotice(`${statusTarget.staff.name || 'Staff member'} is now ${STAFF_STATUS_LABELS[statusTarget.status].toLowerCase()}.`)
      setStatusTarget(null); setStatusReason(''); setStatusPin('')
      await load()
    } catch (cause) {
      setStatusError((/** @type {StaffCaughtErrorExpectedView} */ (cause))?.message || 'The local status action remains saved for exact retry.')
      try { await loadLocalStatusRecoveries() } catch { /* retain the exact submitted details and visible error */ }
    } finally { setStatusSaving(false); setStatusPin('') }
  }

  const retryLocalStaffStatus = async (action) => {
    if (!localAuthority || !localStaffApi || statusSaving) return
    if (action.payload.status === 'suspended' && isLastActiveLocalOwner({ id: action.target_staff_id })) {
      setStatusError('At least one active owner must remain. The last active owner cannot be suspended; activate another owner first. The saved action is unchanged.')
      return
    }
    setStatusSaving(true); setStatusError(''); setInviteNotice('')
    try {
      await localStaffApi.retryStatus({
        targetStaffId: action.target_staff_id,
        pin: String(pendingStatusPins[action.operation_id] || '')
      })
      setInviteNotice(`${action.target_name || 'Staff member'} is now ${STAFF_STATUS_LABELS[action.payload.status].toLowerCase()}.`)
      await load()
    } catch (cause) {
      setStatusError((/** @type {StaffCaughtErrorExpectedView} */ (cause))?.message || 'The saved local status action remains unresolved.')
      try { await loadLocalStatusRecoveries() } catch { /* keep saved recovery visible until it can be verified */ }
    } finally {
      setPendingStatusPins((current) => ({ ...current, [action.operation_id]: '' }))
      setStatusSaving(false)
    }
  }

  const setCapabilityOverride = (capability, value) => {
    setForm((current) => {
      const next = { ...(current.capability_overrides || {}) }
      if (value === null) {
        delete next[capability]
      } else {
        next[capability] = value
      }
      return {
        ...current,
        capability_overrides: next
      }
    })
  }

  return (
    <div className={restaurantMode ? 'restaurant-staff-members' : ''}>
      <div className="restaurant-staff-toolbar mb-5 flex items-center justify-between">
        <div>
          <p className="text-sm text-slate-500">
            {loadingUsers
              ? 'Loading service team…'
              : hasStaffFilters
                ? `${filteredUsers.length} of ${users.length} staff member${users.length !== 1 ? 's' : ''}`
                : `${users.length} staff member${users.length !== 1 ? 's' : ''}`}
          </p>
          <p className="mt-1 text-xs text-slate-400">{starterAccessLite ? 'Invite one additional lodge user with a safe Receptionist or Operations role. Suspend or reactivate access as needed.' : 'Role templates set who can serve, take payment, manage stock, close shifts, and approve exceptions.'}</p>
          {!localAuthority && <div className="mt-2">
            <UsageLimitIndicator label="Users" used={usageSnapshot?.usage?.users ?? users.length} limit={usageLimits.users} />
          </div>}
          {!localAuthority && <p className="mt-2 text-xs text-slate-400">{usageSnapshot?.monthlyResetCopy || MONTHLY_USAGE_RESET_COPY}</p>}
          {userLimitMessage && (
            <p className="mt-2 text-xs text-rose-600">{userLimitMessage}</p>
          )}
          {!localAuthority && <div className="mt-3">
            <UpgradeNudgeBanner
              visible={showStaffEarlyPrompt}
              message="You’re approaching your plan limits. Consider upgrading to avoid interruptions."
              sessionKey="boroko:upgrade-nudge:staff"
              lodgeId={entitlementView?.lodge_id || (/** @type {StaffLodgeSettingsExpectedView|null|undefined} */ (settings))?.lodge_id || ''}
              lodgeName={entitlementView?.lodge_name || (/** @type {StaffLodgeSettingsExpectedView|null|undefined} */ (settings))?.lodge_name || (/** @type {StaffLodgeSettingsExpectedView|null|undefined} */ (settings))?.company_name || ''}
              plan={currentPlan}
              usage={usageSnapshot?.usage || { monthlyBookings: 0, rooms: 0, users: users.length }}
              recommendation={staffEarlyPrompt}
              trigger="banner"
              onUpgrade={() => setShowUpgradePrompt(true)}
            />
          </div>}
          {localAuthority && <p className="mt-2 text-xs text-slate-500">Staff identities, roles and PIN verifiers are stored by this Bar’s local authority.</p>}
          {pendingLocalStaff && <div role="alert" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p>The last staff change has an unresolved result. Retry the same saved operation before creating another account.</p><button type="button" onClick={retryLocalStaffCreate} disabled={loading || statusSaving} className="mt-2 rounded-lg border border-amber-500 px-3 py-1.5 font-medium disabled:opacity-50">Retry saved operation</button></div>}
          {pendingLocalStatus.map((action) => <div key={action.operation_id} role="alert" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p><strong>Staff access change unresolved.</strong> {action.target_name || action.target_staff_id} is saved as {STAFF_STATUS_LABELS[action.payload.status].toLowerCase()}. Reason: {action.payload.reason} Operation ID: {action.operation_id}. Retry reuses the same action.</p>
            {!action.payload.approval_id && <label className="mt-3 block"><span>Independent approver Staff PIN</span><input type="password" inputMode="numeric" autoComplete="one-time-code" value={pendingStatusPins[action.operation_id] || ''} onChange={(event) => setPendingStatusPins((current) => ({ ...current, [action.operation_id]: event.target.value.replace(/\D/g, '').slice(0, 12) }))} disabled={statusSaving} className="input mt-1 w-48" placeholder="4–12 digits" /><small className="mt-1 block text-xs">The PIN is used for approval only and is never saved.</small></label>}
            <button type="button" onClick={() => void retryLocalStaffStatus(action)} disabled={statusSaving || (!action.payload.approval_id && !/^\d{4,12}$/.test(pendingStatusPins[action.operation_id] || ''))} className="mt-2 rounded-lg border border-amber-500 px-3 py-1.5 font-medium disabled:opacity-50">{statusSaving ? 'Checking saved change…' : 'Retry saved status change'}</button>
          </div>)}
          {statusError && !statusTarget && <ErrorNotice className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{statusError}</ErrorNotice>}
          {inviteNotice && (
            <p className={`mt-2 text-xs ${/could not|requires|failed|error/i.test(inviteNotice) ? 'text-red-600' : 'text-emerald-600'}`}>
              {inviteNotice}
            </p>
          )}
        </div>
        <div className="restaurant-staff-controls flex items-center gap-3">
          <label className="sr-only" htmlFor="staff-search">Find a staff member</label>
          <input
            id="staff-search"
            className="input min-w-[190px]"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Find a staff member"
          />
          <label className="sr-only" htmlFor="staff-status-filter">Filter by account status</label>
          <select
            id="staff-status-filter"
            className="input w-auto min-w-[126px]"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="active">Active staff</option>
            <option value="all">All statuses</option>
            <option value="suspended">Suspended</option>
            {!localAuthority && <option value="archived">Archived</option>}
          </select>
          <select
            className="input w-auto min-w-[170px]"
            value={sortBy}
            onChange={(event) => setSortBy(event.target.value)}
          >
            <option value="role_asc">Role</option>
            <option value="name_asc">Name A-Z</option>
            <option value="name_desc">Name Z-A</option>
            <option value="created_desc">Newest added</option>
            {!localAuthority && <option value="pwa_first">Manager mobile app enabled first</option>}
          </select>
          {canManageStaff && (
            <button
              onClick={openAdd}
              disabled={(!localAuthority && userLimitStatus.isBlocked) || Boolean(pendingLocalStaff) || pendingLocalStatus.length > 0}
              className="restaurant-staff-add btn-primary disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Plus size={15} /> {starterAccessLite ? 'Add User' : 'Add Staff'}
            </button>
          )}
        </div>
      </div>

      {loadingUsers ? (
        <div className="restaurant-staff-state">
          <RotateCcw size={19} className="animate-spin" />
          <p>Loading the service team…</p>
        </div>
      ) : loadError ? (
        <div className="restaurant-staff-state restaurant-staff-state-error">
          <XCircle size={20} />
          <div>
            <p className="font-semibold">The service team could not be loaded</p>
            <p className="mt-1 text-sm">{loadError}</p>
            <button type="button" onClick={load} className="restaurant-staff-retry">Try again</button>
          </div>
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="restaurant-staff-state">
          <Users2 size={22} />
          <div>
            <p className="font-semibold">{hasStaffFilters ? 'No staff match these filters' : 'No staff accounts yet'}</p>
            <p className="mt-1 text-sm">
              {hasStaffFilters
                ? 'Clear the search or status filter to see other accounts.'
                : 'Add the people who need to take orders, accept payments, or supervise service.'}
            </p>
            {hasStaffFilters ? (
              <button type="button" onClick={() => { setSearchQuery(''); setStatusFilter('active') }} className="restaurant-staff-retry">Clear filters</button>
            ) : canManageStaff ? (
              <button type="button" onClick={openAdd} className="restaurant-staff-retry">Add first staff member</button>
            ) : null}
          </div>
        </div>
      ) : (
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {filteredUsers.map((staffUser) => {
          const snapshot = buildCapabilitySnapshot({
            role: staffUser.role,
            features: access?.features || {},
            capabilityOverrides: staffUser.capability_overrides || {}
          })
          const capabilitiesForDisplay = localAuthority && Array.isArray(staffUser.local_capabilities)
            ? Object.fromEntries(Object.keys(snapshot.capabilities).map((capability) => [capability, staffUser.local_capabilities.includes(capability)]))
            : snapshot.capabilities
      const roleInfo = ROLE_DEFINITIONS[snapshot.role] || ROLE_DEFINITIONS[restaurantMode ? 'cashier' : 'receptionist']
          const pwaEligible = isPwaEligibleRole(staffUser.role)
          const pwaEnabled = pwaEligible && staffUser.pwa_enabled === true
          const isSelf = staffUser.id === currentUser?.id
          const canManageThisStaff = canManageStaff && (!isLimitedStaffManager || isManagerManagedRole(snapshot.role))
          const localOwner = String(currentUser?.role || '').toLowerCase() === 'owner'
          const localOwnerOnlyRole = ['owner', 'manager', 'stock', 'finance'].includes(String(staffUser.role || '').toLowerCase())
          const localActiveOwners = users.filter((row) => String(row.role || '').toLowerCase() === 'owner' && normalizeStaffStatus(row.status) === 'active').length
          const localLastActiveOwner = String(staffUser.role || '').toLowerCase() === 'owner' && normalizeStaffStatus(staffUser.status) === 'active' && localActiveOwners <= 1
          const canManageLocalStatus = canManageThisStaff && !isSelf && (localOwner || !localOwnerOnlyRole)
          const localTargetRole = String(staffUser.role || '').toLowerCase()
          const canManageLocalProfile = canManageThisStaff && !isSelf
            && ['manager', 'cashier'].includes(localTargetRole)
            && (localOwner || localTargetRole === 'cashier')
          const isLastAdmin = normalizeAppRole(staffUser.role) === 'admin' && ['active', 'suspended'].includes(normalizeStaffStatus(staffUser.status)) && adminCount <= 1
          const activitySummary = summarizeActivity(staffUser, localAuthority)
          // A local Bar's real permissions are the ones the local service
          // issued to this staff row (typically a short list), not the cloud
          // role template that grants everything including lodging features.
          const displayedCapabilities = localAuthority && Array.isArray(staffUser.capabilities)
            ? Object.fromEntries(staffUser.capabilities.map((name) => [name, true]))
            : snapshot.capabilities
          const capabilityLabel = (capability) => CAPABILITY_LABELS[capability]
            || String(capability || '').replaceAll('_', ' ').replaceAll('.', ' · ')
          const hasOverrides = Object.keys(staffUser.capability_overrides || {}).length > 0
          const deleteBlockedReason = isSelf
            ? 'You cannot delete the account you are currently signed in with.'
            : isLastAdmin
              ? `You cannot delete the last admin in this ${propertyLabel}.`
              : normalizeStaffStatus(staffUser.status) !== 'archived'
                ? 'Archive this account first. Permanent deletion is reserved for already archived staff.'
              : ''

          return (
            <div key={staffUser.id} className={`bb-card p-5 ${restaurantMode ? 'restaurant-staff-card' : ''}`}>
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="restaurant-staff-avatar w-11 h-11 bg-green-100 rounded-2xl flex items-center justify-center">
                    {snapshot.role === 'manager' || snapshot.role === 'admin'
                      ? <ShieldCheck size={18} className="text-green-600" />
                      : <User size={18} className="text-green-500" />}
                  </div>
                  <div>
                    <p className="font-semibold text-slate-800">{/** @type {string} */ (staffUser.name)}</p>
                    {!localAuthority ? <p className="mt-0.5 text-xs text-slate-500">{staffUser.email}</p> : <p className="mt-0.5 text-xs text-slate-500">Staff ID: {staffUser.id}</p>}
                    <div className="mt-2 flex items-center gap-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${roleTone(snapshot.role)}`}>
                        {staffRoleLabel(snapshot.role, restaurantMode)}
                      </span>
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusTone(staffUser.status)}`}>
                        {STAFF_STATUS_LABELS[normalizeStaffStatus(staffUser.status)]}
                      </span>
                      <span className="text-xs text-slate-400">
                        {Object.values(displayedCapabilities).filter(Boolean).length} active permissions
                      </span>
                    </div>
                  </div>
                </div>

                {canManageThisStaff && !localAuthority && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      onClick={() => openEdit(staffUser)}
                      className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-green-50 hover:text-green-600"
                    >
                      <Pencil size={13} /> Edit
                    </button>
                    <button
                      onClick={() => openResetPassword(staffUser)}
                      className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Lock size={13} /> Reset Password
                    </button>
                    {/* A local Bar has no email invite/reset link: staff are
                        created here and their PIN is reset here. */}
                    {!localAuthority && (
                    <button
                      onClick={() => handleSendInvite(staffUser)}
                      disabled={inviteLoadingId === staffUser.id}
                      className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-60"
                    >
                      <Mail size={13} /> {inviteLoadingId === staffUser.id ? 'Sending...' : (staffUser.auth_user_id ? 'Send Reset Link' : 'Send Invite')}
                    </button>
                    )}
                    {!starterAccessLite && !localAuthority && (
                      <button
                        onClick={() => openDelete(staffUser)}
                        disabled={Boolean(deleteBlockedReason)}
                        title={deleteBlockedReason || 'Delete staff'}
                        className={`flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors ${
                          deleteBlockedReason
                            ? 'cursor-not-allowed text-slate-300'
                            : 'text-red-500 hover:bg-red-50 hover:text-red-700'
                        }`}
                      >
                        <Trash2 size={13} /> Delete
                      </button>
                    )}
                  </div>
                )}
                {localAuthority && canManageLocalProfile && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(staffUser)}
                    disabled={loading || statusSaving || Boolean(pendingLocalStaff) || pendingLocalStatus.length > 0 || pendingLocalUpdates.length > 0}
                    title="Edit the local staff profile; an independent manager approval is required."
                    className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-green-50 hover:text-green-600 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Pencil size={13} /> Edit
                  </button>
                  </div>
                )}
              </div>

              <p className="mt-4 text-sm text-slate-500">{roleDescription(snapshot.role, restaurantMode)}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {staffRoleHighlights(snapshot.role, restaurantMode).map((highlight) => (
                  <span key={highlight} className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-600">
                    {highlight}
                  </span>
                ))}
                {staffUser.id === currentUser?.id && (
                  <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded-full">(you)</span>
                )}
                {hasOverrides && (
                  <span className="rounded-full bg-sky-100 px-2 py-1 text-xs text-sky-700">
                    Custom permission overrides
                  </span>
                )}
                {isLimitedStaffManager && !isManagerManagedRole(snapshot.role) && (
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-600">
                    Administrator-controlled account
                  </span>
                )}
                {!localAuthority && pwaFeatureEnabled && pwaEligible && (
                  <span className={`text-xs px-2 py-1 rounded-full ${
                    pwaEnabled ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-100 text-amber-700'
                  }`}>
                    {pwaEnabled ? 'Manager mobile app ready' : 'Manager mobile app turned off'}
                  </span>
                )}
                {!localAuthority && pwaFeatureEnabled && pwaEligible && staffUser.pwa_password_set_at && (
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-500">
                    Mobile app password updated {formatShortDate(staffUser.pwa_password_set_at)}
                  </span>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {activitySummary.map((item) => (
                  <span key={item} className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-600">
                    {item}
                  </span>
                ))}
              </div>
              {!localAuthority && pwaFeatureEnabled && pwaEligible && !pwaEnabled && normalizeStaffStatus(staffUser.status) === 'active' && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 mt-3">
                  {canManageThisStaff
                    ? 'To allow sign-in to the Manager app, open Edit and enable Manager mobile app access.'
                    : 'An administrator can enable Manager app sign-in in Users & Access.'}
                </p>
              )}

              {canManageThisStaff && !localAuthority && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {normalizeStaffStatus(staffUser.status) === 'active' && !isSelf && (
                    <button
                      onClick={() => handleStatusChange(staffUser, 'suspended')}
                      className="rounded-lg border border-amber-200 px-3 py-1.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-50"
                    >
                      Suspend
                    </button>
                  )}
                  {!starterAccessLite && normalizeStaffStatus(staffUser.status) !== 'archived' && !isSelf && (
                    <button
                      onClick={() => handleStatusChange(staffUser, 'archived')}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                    >
                      Archive
                    </button>
                  )}
                  {normalizeStaffStatus(staffUser.status) !== 'active' && (
                    <button
                      onClick={() => handleStatusChange(staffUser, 'active')}
                      className="rounded-lg border border-emerald-200 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-50"
                    >
                      Restore Active
                    </button>
                  )}
                </div>
              )}
              {localAuthority && canManageLocalStatus && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {normalizeStaffStatus(staffUser.status) === 'active' && (
                    <button
                      type="button"
                      onClick={() => handleStatusChange(staffUser, 'suspended')}
                      disabled={statusSaving || loading || Boolean(pendingLocalStaff) || pendingLocalStatus.length > 0 || localLastActiveOwner}
                      title={localLastActiveOwner ? 'At least one active owner must remain.' : 'Suspend staff access'}
                      className="rounded-lg border border-amber-200 px-3 py-1.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >Suspend</button>
                  )}
                  {normalizeStaffStatus(staffUser.status) === 'suspended' && (
                    <button
                      type="button"
                      onClick={() => handleStatusChange(staffUser, 'active')}
                      disabled={statusSaving || loading || Boolean(pendingLocalStaff) || pendingLocalStatus.length > 0}
                      className="rounded-lg border border-emerald-200 px-3 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >Reactivate</button>
                  )}
                </div>
              )}

              <div className="mt-4 border-t border-slate-100 pt-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Allowed actions</p>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(displayedCapabilities)
                    .filter(([, allowed]) => allowed)
                    .slice(0, 8)
                    .map(([capability]) => (
                      <span key={capability} className="text-xs bg-green-50 text-green-700 px-2 py-1 rounded-full">
                        {capabilityLabel(capability)}
                      </span>
                    ))}
                </div>
              </div>
            </div>
          )
        })}
      </div>
      )}

      {showModal && (
        <Modal
          title={starterAccessLite ? (editingId ? 'Edit User Access' : 'Add User') : (editingId ? 'Edit Staff Member' : 'Add Staff Member')}
          onClose={() => {
            setShowModal(false)
            setResetForm(emptyResetForm)
          }}
          size="lg"
          footer={(
            <div className="restaurant-staff-modal-footer">
              <p>{starterAccessLite ? 'Starter uses fixed role templates and records account changes on the server.' : 'Role templates are the normal way to assign access. Changes are recorded in Access audit.'}</p>
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowModal(false)} className="btn-secondary">Cancel</button>
                <button type="submit" form="staff-member-form" disabled={loading} className="btn-primary min-w-[132px]">
                  {loading ? 'Saving…' : editingId ? 'Save changes' : starterAccessLite ? 'Add user' : 'Add staff'}
                </button>
              </div>
            </div>
          )}
        >
          <form id="staff-member-form" onSubmit={handleSave} className="space-y-4">
            {restaurantMode && (
              <div className="restaurant-staff-dialog-intro">
                <User size={18} />
                <div>
                  <p className="font-semibold">Set up a service account</p>
                  <p>{localAuthority ? 'Create a staff identity in this Bar. The local authority protects the PIN and assigns access from the role.' : 'Choose a role first, then assign an outlet for anyone who will use the till.'}</p>
                </div>
              </div>
            )}
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Full Name *</label>
              <input className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
            </div>
            {/* A local Bar account has no email identity: staff sign in with
                staff ID + private PIN, so do not show an empty cloud field. */}
            {!localAuthority && <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Email *</label>
              <input type="email" className="input" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required />
            </div>}
            {!editingId && !localAuthority && (
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">{restaurantMode ? 'Staff sign-in password *' : 'Desktop Password *'}</label>
                <div className="relative">
                  <input
                    type={showCreatePassword ? 'text' : 'password'}
                    className="input pr-10"
                    value={resetForm.password}
                    onChange={(event) => setResetForm((current) => ({ ...current, password: event.target.value }))}
                    placeholder="Min 6 characters"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword((current) => !current)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showCreatePassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            )}
            {(restaurantMode || ['supervisor', 'manager', 'admin'].includes(form.role)) && (
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">
                  {restaurantMode ? 'Staff PIN' : 'Approval PIN'} <span className="font-normal text-slate-400">{localAuthority ? '(4–12 digits)' : '(4–6 digits)'}</span>
                </label>
                <div className="relative">
                  <input
                    type={showPin ? 'text' : 'password'}
                    inputMode="numeric"
                    className="input pr-10"
                    placeholder={editingId ? 'Leave blank to keep existing PIN' : restaurantMode ? 'Set a private numeric staff PIN' : 'Set a numeric PIN (optional)'}
                    value={form.pin}
                    onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, localAuthority ? 12 : 6) })}
                    maxLength={localAuthority ? 12 : 6}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPin((current) => !current)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {localAuthority ? 'The local authority stores a protected verifier. Give the PIN to the staff member in person; it is never shown again.' : restaurantMode ? 'Used for private shared-terminal attendance. Supervisor and manager roles can also use it for approved POS actions.' : 'Used to approve POS actions without a full login.'}
                </p>
              </div>
            )}
            {localAuthority && editingId && <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Approver Staff PIN <span className="font-normal text-slate-400">(4–12 digits)</span></label>
              <input type="password" inputMode="numeric" className="input" value={form.approverPin || ''} onChange={(e) => setForm({ ...form, approverPin: e.target.value.replace(/\D/g, '').slice(0, 12) })} maxLength={12} placeholder="Owner or manager approving this change" />
              <p className="mt-1 text-xs text-slate-400">Required on the local Bar to approve a staff change.</p>
            </div>}
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">{restaurantMode ? 'Service role' : 'Role Template'}</label>
              <select
                className="input"
                value={form.role}
                onChange={(event) => {
                  const nextRole = event.target.value
                  setForm((current) => ({
                    ...current,
                    role: nextRole,
                    ...(localAuthority ? {
                      // Retain only permissions common to both templates. An owner can
                      // explicitly select additional permissions in the new template.
                      local_capabilities: (current.local_capabilities || []).filter((capability) => (LOCAL_ROLE_CAPABILITIES[nextRole] || []).includes(capability))
                    } : {}),
                    allowed_outlet_ids: [], // reset outlet access when role changes
                    pwa_enabled: isPwaEligibleRole(nextRole) ? current.pwa_enabled : false,
                    pwa_disabled_reason: isPwaEligibleRole(nextRole)
                      ? current.pwa_disabled_reason
                      : 'Only Manager and Admin roles can use the manager mobile app.'
                  }))
                }}
              >
                {availableRoles.map((role) => (
                  <option key={role.value} value={role.value}>{staffRoleLabel(role.value, restaurantMode)}</option>
                ))}
              </select>
              <p className="mt-2 text-xs text-slate-500">
                {roleDescription(form.role, restaurantMode)}
              </p>
            </div>

            {!localAuthority && <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Account Status</label>
              <select
                className="input"
                value={form.status}
                onChange={(event) => setForm((current) => ({ ...current, status: event.target.value }))}
              >
                {Object.entries(STAFF_STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
              <p className="mt-2 text-xs text-slate-500">
                Active staff can sign in. Suspended staff keep history but cannot use the app. Archived staff are hidden from day-to-day operations until restored.
              </p>
            </div>}

            {!localAuthority && !starterAccessLite && (rolePreview.gained.length > 0 || rolePreview.lost.length > 0) && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-medium text-slate-800">Role change preview</p>
                {rolePreview.gained.length > 0 && (
                  <div className="mt-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Will gain</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {rolePreview.gained.slice(0, 10).map((capability) => (
                        <span key={capability} className="rounded-full bg-emerald-100 px-2 py-1 text-xs text-emerald-700">
                          {CAPABILITY_LABELS[capability]}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {rolePreview.lost.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-rose-700">Will lose</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {rolePreview.lost.slice(0, 10).map((capability) => (
                        <span key={capability} className="rounded-full bg-rose-100 px-2 py-1 text-xs text-rose-700">
                          {CAPABILITY_LABELS[capability]}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {localAuthority && editingId && editingUser && ['manager', 'cashier'].includes(form.role) && (
              <div className="restaurant-staff-permissions rounded-2xl border border-slate-200 bg-slate-50">
                <button
                  type="button"
                  className="restaurant-staff-permissions-toggle"
                  onClick={() => setShowPermissionOverrides((current) => !current)}
                  aria-expanded={showPermissionOverrides}
                >
                  <span>
                    <span className="block text-sm font-semibold text-slate-800">Local permissions</span>
                    <span className="mt-1 block text-xs text-slate-500">
                      {(form.local_capabilities || []).length} of {(LOCAL_ROLE_CAPABILITIES[form.role] || []).length} permissions enabled. A different authorised staff member must approve changes.
                    </span>
                  </span>
                  {showPermissionOverrides ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </button>
                {showPermissionOverrides && (
                  <div className="border-t border-slate-200 px-4 pb-4 pt-3">
                    <p className="mb-3 text-xs text-slate-600">Choose from this role’s local permissions. The local authority rejects any permission outside the role template.</p>
                    <div className="space-y-2">
                      {(LOCAL_ROLE_CAPABILITIES[form.role] || []).map((capability) => (
                        <label key={capability} className="flex cursor-pointer items-center gap-3 rounded-lg bg-white px-3 py-2 text-sm text-slate-700">
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded"
                            checked={(form.local_capabilities || []).includes(capability)}
                            onChange={(event) => setForm((current) => {
                              const selected = new Set(current.local_capabilities || [])
                              if (event.target.checked) selected.add(capability)
                              else selected.delete(capability)
                              return { ...current, local_capabilities: [...selected].sort() }
                            })}
                          />
                          <span>{CAPABILITY_LABELS[capability] || capability}</span>
                        </label>
                      ))}
                    </div>
                    {!(form.local_capabilities || []).includes('pos.view') && (
                      <p className="mt-3 text-xs text-amber-800">Keep “View POS” enabled so this account can sign in to the local Bar.</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {!localAuthority && canSetRoles && (
              <div className="restaurant-staff-permissions rounded-2xl border border-slate-200 bg-slate-50">
                <button
                  type="button"
                  className="restaurant-staff-permissions-toggle"
                  onClick={() => setShowPermissionOverrides((current) => !current)}
                  aria-expanded={showPermissionOverrides}
                >
                  <span>
                    <span className="block text-sm font-semibold text-slate-800">Custom permission exceptions</span>
                    <span className="mt-1 block text-xs text-slate-500">
                      {Object.keys(form.capability_overrides || {}).length > 0
                        ? `${Object.keys(form.capability_overrides || {}).length} custom ${Object.keys(form.capability_overrides || {}).length === 1 ? 'exception is' : 'exceptions are'} active.`
                        : 'Optional. The selected role already provides the normal service access.'}
                    </span>
                  </span>
                  {showPermissionOverrides ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </button>
                {showPermissionOverrides && (
                  <div className="border-t border-slate-200 px-4 pb-4 pt-3">
                    <p className="mb-3 text-xs text-amber-700">Use Allow or Block only for an approved exception. Leave an action on Default to follow the role template.</p>
                    <div className="space-y-2">
                      {Object.entries(CAPABILITY_LABELS)
                        .filter(([capability]) => !restaurantMode || RESTAURANT_CAPABILITY_KEYS.has(capability))
                        .map(([capability, label]) => {
                          const overrideValue = Object.prototype.hasOwnProperty.call(form.capability_overrides || {}, capability)
                            ? form.capability_overrides[capability]
                            : null
                          return (
                            <div key={capability} className="restaurant-staff-permission-row">
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-slate-700">{label}</p>
                                <p className="text-xs text-slate-400">
                                  Role default: {rolePreview.toSnapshot.allowedByRole?.[capability] ? 'allowed' : 'blocked'}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
                                <button type="button" onClick={() => setCapabilityOverride(capability, null)} className={`rounded-md px-2 py-1 text-xs ${overrideValue === null ? 'bg-slate-800 text-white' : 'text-slate-500'}`}>Default</button>
                                <button type="button" onClick={() => setCapabilityOverride(capability, true)} className={`rounded-md px-2 py-1 text-xs ${overrideValue === true ? 'bg-emerald-600 text-white' : 'text-slate-500'}`}>Allow</button>
                                <button type="button" onClick={() => setCapabilityOverride(capability, false)} className={`rounded-md px-2 py-1 text-xs ${overrideValue === false ? 'bg-rose-600 text-white' : 'text-slate-500'}`}>Block</button>
                              </div>
                            </div>
                          )
                        })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* POS Outlet Access — only shown for outlet-scoped roles (cashier / supervisor) */}
            {!localAuthority && isPosOutletScopedRole(form.role) && !outletsReady && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                Loading POS outlets before this account can be assigned to service.
              </div>
            )}

            {!localAuthority && isPosOutletScopedRole(form.role) && outletsReady && outlets.length === 0 && (
              <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <div>
                  <p className="text-sm font-semibold text-amber-900">Set up an outlet before assigning service access</p>
                  <p className="mt-1 text-xs text-amber-800">{barOnly ? 'Cashiers, bartenders and bar supervisors' : 'Waiters and service supervisors'} must belong to at least one POS outlet before they can use the till.</p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setShowModal(false)
                    navigate('/multi-outlet-pos')
                  }}
                >
                  Set up outlets
                </button>
              </div>
            )}

            {!localAuthority && isPosOutletScopedRole(form.role) && outletsReady && outlets.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <p className="text-sm font-medium text-slate-800">POS Outlet Access</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Select which outlets this {staffRoleLabel(form.role, restaurantMode)} can access.
                    At least one outlet is required.
                  </p>
                </div>
                {outlets.map(o => (
                  <label key={o.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-1 py-1 text-sm text-slate-700 hover:bg-white">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded"
                      checked={form.allowed_outlet_ids.includes(o.id)}
                      onChange={(event) => setForm(current => ({
                        ...current,
                        allowed_outlet_ids: event.target.checked
                          ? [...current.allowed_outlet_ids, o.id]
                          : current.allowed_outlet_ids.filter(id => id !== o.id)
                      }))}
                    />
                    <span className="font-medium">{o.name}</span>
                  </label>
                ))}
                {form.allowed_outlet_ids.length === 0 && (
                  <p className="text-xs text-amber-600">⚠️ No outlets selected — this user will be blocked from POS until an outlet is assigned.</p>
                )}
              </div>
            )}

            {!localAuthority && pwaFeatureEnabled && isPwaEligibleRole(form.role) && (
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <p className="text-sm font-medium text-slate-800">Manager mobile app access</p>
                  <p className="mt-1 text-xs text-slate-500">An active Manager or Admin also needs this setting enabled to sign in to the Manager app with their account password.</p>
                </div>

                <>
                  <label className="flex items-start gap-3 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={form.pwa_enabled}
                      onChange={(event) => setForm((current) => ({
                        ...current,
                        pwa_enabled: event.target.checked,
                        pwa_disabled_reason: event.target.checked ? '' : (current.pwa_disabled_reason || 'Manager mobile app access has been turned off.')
                      }))}
                      className="mt-1"
                    />
                    <span>
                      Enable manager mobile app for this user
                      <span className="mt-1 block text-xs text-slate-500">Only Manager and Admin roles can sign in to the browser-based manager app.</span>
                    </span>
                  </label>

                  <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">
                        Manager mobile app password {editingId && <span className="font-normal text-slate-400">(leave blank to keep current)</span>}
                    </label>
                    <div className="relative">
                      <input
                        type={showPwaPassword ? 'text' : 'password'}
                        className="input pr-10"
                        value={form.pwa_password}
                        onChange={(event) => setForm({ ...form, pwa_password: event.target.value })}
                        placeholder={editingUser?.pwa_password_set_at ? 'Leave blank to keep current password' : 'Min 6 characters'}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPwaPassword((current) => !current)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        {showPwaPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-slate-500">
                      {editingUser?.pwa_password_set_at
                        ? `Current mobile app password last updated ${formatShortDate(editingUser.pwa_password_set_at)}.`
                        : 'Set a separate password for the manager mobile app.'}
                    </p>
                  </div>

                  {!form.pwa_enabled && (
                    <div>
                      <label className="mb-1 block text-sm font-medium text-slate-700">Disable Reason</label>
                      <input
                        className="input"
                        value={form.pwa_disabled_reason}
                        onChange={(event) => setForm({ ...form, pwa_disabled_reason: event.target.value })}
                        placeholder="Why is manager mobile app access turned off?"
                      />
                    </div>
                  )}
                </>
              </div>
            )}

            {!canSetRoles && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-700">
                <Lock size={14} className="mt-0.5 flex-shrink-0" />
                You can create and update service-team accounts. Administrator approval is required for finance, manager, owner, or custom-permission access.
              </div>
            )}
            {error && <ErrorNotice className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600">{error}</ErrorNotice>}
          </form>
        </Modal>
      )}

      {!localAuthority && <UsageUpgradePrompt
        open={showUpgradePrompt}
        onClose={() => setShowUpgradePrompt(false)}
        onUpgrade={() => {
          setShowUpgradePrompt(false)
          navigate('/settings', { state: { activeTab: 'license' } })
        }}
        resourceLabel="Staff users"
        currentPlan={usageSnapshot?.plan || entitlementView?.plan || 'Starter'}
        used={usageSnapshot?.usage?.users ?? users.length}
        limit={usageLimits.users}
        grace={0}
        status={userLimitStatus}
        message={userLimitMessage || `Upgrade to add more staff users for this ${propertyLabel}.`}
        usage={usageSnapshot?.usage}
        recommendation={usageSnapshot?.recommendation}
        lodgeName={access?.entitlement?.lodge_name || settings?.lodge_name || settings?.company_name || ''}
        lodgeId={access?.entitlement?.lodge_id || settings?.lodge_id || ''}
      />}

      {statusRequest && <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
        <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
          <h3 className="text-lg font-semibold text-slate-800">{statusRequest.status === 'active' ? 'Activate' : 'Suspend'} {statusRequest.staffUser.name}?</h3>
          <p className="mt-1 text-sm text-slate-600">Enter the approving owner or manager Staff PIN. The local Bar records who approved the change.</p>
          {statusError && <p className="mt-2 text-sm text-red-600">{statusError}</p>}
          <input type="password" inputMode="numeric" className="input mt-3" value={statusPin} onChange={(event) => setStatusPin(event.target.value.replace(/\D/g, '').slice(0, 12))} maxLength={12} placeholder="Approver Staff PIN" autoFocus />
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStatusRequest(null)} disabled={statusBusy}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={confirmStatusChange} disabled={statusBusy}>{statusBusy ? 'Saving…' : 'Confirm'}</button>
          </div>
        </div>
      </div>}
      {resetTarget && (
        <Modal
          title={`Reset Password — ${/** @type {string} */ (resetTarget.name)}`}
          onClose={() => {
            if (!resetLoading) {
              setResetTarget(null)
              setResetForm(emptyResetForm)
              setResetError('')
            }
          }}
          size="sm"
        >
          <form onSubmit={handleResetPassword} className="space-y-4">
            {localAuthority && <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Approver Staff PIN</label>
              <input type="password" inputMode="numeric" className="input" value={resetForm.approverPin || ''} onChange={(event) => setResetForm((current) => ({ ...current, approverPin: event.target.value.replace(/\D/g, '').slice(0, 12) }))} maxLength={12} placeholder="Owner or manager approving this reset" />
            </div>}
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">New Desktop Password</label>
              <div className="relative">
                <input
                  type={showResetPassword ? 'text' : 'password'}
                  className="input pr-10"
                  value={resetForm.password}
                  onChange={(event) => setResetForm((current) => ({ ...current, password: event.target.value }))}
                  placeholder="Min 6 characters"
                />
                <button
                  type="button"
                  onClick={() => setShowResetPassword((current) => !current)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  {showResetPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">Confirm Password</label>
              <div className="relative">
                <input
                  type={showResetConfirm ? 'text' : 'password'}
                  className="input pr-10"
                  value={resetForm.confirmPassword}
                  onChange={(event) => setResetForm((current) => ({ ...current, confirmPassword: event.target.value }))}
                  placeholder="Repeat the new password"
                />
                <button
                  type="button"
                  onClick={() => setShowResetConfirm((current) => !current)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  {showResetConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              This changes this business&apos;s staff password only. A linked shared Supabase sign-in password is not changed.
            </p>
            {resetError && <ErrorNotice className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600">{resetError}</ErrorNotice>}
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setResetTarget(null)} className="btn-secondary flex-1">Cancel</button>
              <button type="submit" disabled={resetLoading} className="btn-primary flex-1">
                {resetLoading ? 'Saving...' : 'Reset Password'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {statusTarget && (
        <Modal
          title={`${statusTarget.status === 'suspended' ? 'Suspend' : 'Reactivate'} ${statusTarget.staff.name || 'staff member'}`}
          onClose={() => {
            if (!statusSaving) { setStatusTarget(null); setStatusReason(''); setStatusPin(''); setStatusError('') }
          }}
          size="sm"
        >
          <form onSubmit={submitLocalStaffStatus} className="space-y-4">
            <p className="text-sm text-slate-600">This action changes local sign-in access and revokes the staff member’s active sessions. Another authorized staff member must approve it with their PIN.</p>
            <label className="block text-sm font-medium text-slate-700">Reason for this access change
              <textarea required maxLength={500} rows={3} className="input mt-1 w-full" value={statusReason} onChange={(event) => setStatusReason(event.target.value)} disabled={statusSaving || statusTargetHasPending} placeholder="Explain why access is changing" />
            </label>
            <label className="block text-sm font-medium text-slate-700">{statusTargetApprovalSaved ? 'Staff PIN approval already saved' : 'Independent approver Staff PIN'}
              {!statusTargetApprovalSaved && <input required type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={12} className="input mt-1 w-full" value={statusPin} onChange={(event) => setStatusPin(event.target.value.replace(/\D/g, '').slice(0, 12))} disabled={statusSaving} placeholder="4–12 digits" />}
              <small className="mt-1 block text-xs text-slate-500">{statusTargetApprovalSaved ? 'Retry uses the same saved approval and operation ID.' : 'The local authority checks that this PIN belongs to a different authorized staff member. It is never saved.'}</small>
            </label>
            {statusError && <ErrorNotice className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{statusError}</ErrorNotice>}
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => { setStatusTarget(null); setStatusReason(''); setStatusPin(''); setStatusError('') }} disabled={statusSaving} className="btn-secondary flex-1">Cancel</button>
              <button type="submit" disabled={statusSaving || !statusReason.trim() || (!statusTargetApprovalSaved && !/^\d{4,12}$/.test(statusPin))} className="btn-primary flex-1 disabled:cursor-not-allowed disabled:opacity-60">{statusSaving ? 'Saving…' : statusTargetHasPending ? 'Retry saved status change' : statusTarget.status === 'suspended' ? 'Approve suspension' : 'Approve reactivation'}</button>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title={`Delete Staff — ${/** @type {string} */ (deleteTarget.name)}`}
          onClose={() => {
            if (!deleteLoading) {
              setDeleteTarget(null)
              setDeleteError('')
            }
          }}
          size="sm"
        >
          <div className="space-y-4">
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700">
              <p className="font-semibold">This will permanently delete this staff account.</p>
              <p className="mt-1">{deleteTarget.email}</p>
            </div>
            <p className="text-sm text-slate-500">
              This action removes the staff member from this {propertyLabel}. It cannot be undone from the Staff screen.
            </p>
            {deleteError && <ErrorNotice className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-600">{deleteError}</ErrorNotice>}
            <div className="flex gap-3 pt-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="btn-secondary flex-1">Cancel</button>
              <button type="button" disabled={deleteLoading} onClick={handleDelete} className="flex-1 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60">
                {deleteLoading ? 'Deleting...' : 'Delete Staff'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

const ACTION_CONFIG = {
  staff_account_created: { icon: Users2, color: 'text-emerald-700', bg: 'bg-emerald-50', label: 'Staff added' },
  staff_account_updated: { icon: Pencil, color: 'text-sky-700', bg: 'bg-sky-50', label: 'Account updated' },
  staff_role_changed: { icon: ShieldCheck, color: 'text-violet-700', bg: 'bg-violet-50', label: 'Role changed' },
  staff_status_changed: { icon: User, color: 'text-amber-700', bg: 'bg-amber-50', label: 'Status changed' },
  staff_outlet_access_changed: { icon: ClipboardList, color: 'text-sky-700', bg: 'bg-sky-50', label: 'Outlet access' },
  staff_permissions_changed: { icon: ShieldCheck, color: 'text-violet-700', bg: 'bg-violet-50', label: 'Permissions' },
  staff_mobile_access_changed: { icon: Mail, color: 'text-indigo-700', bg: 'bg-indigo-50', label: 'Mobile access' },
  staff_approval_pin_changed: { icon: Lock, color: 'text-amber-700', bg: 'bg-amber-50', label: 'Approval PIN' },
  staff_password_changed: { icon: Lock, color: 'text-rose-700', bg: 'bg-rose-50', label: 'Password changed' },
  staff_auth_linked: { icon: CheckCircle2, color: 'text-emerald-700', bg: 'bg-emerald-50', label: 'Sign-in linked' },
  staff_account_deleted: { icon: Trash2, color: 'text-rose-700', bg: 'bg-rose-50', label: 'Staff removed' },
  staff_invite_sent: { icon: Mail, color: 'text-indigo-700', bg: 'bg-indigo-50', label: 'Invite sent' },
  staff_password_reset_sent: { icon: Mail, color: 'text-indigo-700', bg: 'bg-indigo-50', label: 'Reset link sent' },
  staff_password_reset: { icon: Lock, color: 'text-rose-700', bg: 'bg-rose-50', label: 'Password changed' },
  booking_created:   { icon: CalendarPlus,  color: 'text-green-600',  bg: 'bg-green-50',  label: 'New Booking' },
  check_in:          { icon: LogIn,          color: 'text-teal-600',   bg: 'bg-teal-50',   label: 'Check-in' },
  check_out:         { icon: LogOut,         color: 'text-blue-600',   bg: 'bg-blue-50',   label: 'Check-out' },
  booking_cancelled: { icon: XCircle,        color: 'text-red-500',    bg: 'bg-red-50',    label: 'Cancelled' },
  booking_confirmed: { icon: CheckCircle2,   color: 'text-green-600',  bg: 'bg-green-50',  label: 'Confirmed' },
  booking_updated:   { icon: ClipboardList,  color: 'text-gray-500',   bg: 'bg-gray-50',   label: 'Updated' },
  payment_updated:   { icon: CreditCard,     color: 'text-purple-600', bg: 'bg-purple-50', label: 'Payment' },
  housekeeping_updated: { icon: Sparkles,    color: 'text-amber-500',  bg: 'bg-amber-50',  label: 'Housekeeping' },
  room_created:         { icon: BedDouble,      color: 'text-green-600',  bg: 'bg-green-50',  label: 'Room Added' },
  event_booking_created:{ icon: CalendarPlus,  color: 'text-indigo-600', bg: 'bg-indigo-50', label: 'Event Booking' }
}

const FILTER_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'booking_created', label: 'New Bookings' },
  { value: 'check_in', label: 'Check-ins' },
  { value: 'check_out', label: 'Check-outs' },
  { value: 'payment_updated', label: 'Payments' },
  { value: 'housekeeping_updated', label: 'Housekeeping' },
  { value: 'booking_cancelled', label: 'Cancellations' }
]

const RESTAURANT_AUDIT_FILTER_OPTIONS = [
  { value: 'all', label: 'All changes' },
  { value: 'account', label: 'Accounts & access' },
  { value: 'security', label: 'Security' }
]

/** @param {string} action */
function isRestaurantSecurityAudit(action) {
  return ['staff_password_changed', 'staff_approval_pin_changed', 'staff_mobile_access_changed', 'staff_auth_linked'].includes(action)
}

/** @param {StaffRestaurantAuditRowExpectedView} row */
function formatRestaurantAuditEntry(row) {
  const before = row?.before_snapshot || {}
  const after = row?.after_snapshot || {}
  const staffName = row?.staff_name || after.name || before.name || 'Staff account'
  const role = after.role || before.role

  switch (row?.action) {
    case 'staff_account_created':
      return `${staffName} was added as ${staffRoleLabel(/** @type {string} */ (role), true)}.`
    case 'staff_account_deleted':
      return `${staffName} was permanently removed after being archived.`
    case 'staff_role_changed':
      return `${staffName}'s role changed from ${staffRoleLabel(/** @type {string} */ (before.role), true)} to ${staffRoleLabel(/** @type {string} */ (after.role), true)}.`
    case 'staff_status_changed':
      return `${staffName}'s status changed from ${STAFF_STATUS_LABELS[normalizeStaffStatus(before.status)] || before.status || 'unknown'} to ${STAFF_STATUS_LABELS[normalizeStaffStatus(after.status)] || after.status || 'unknown'}.`
    case 'staff_outlet_access_changed':
      return `${staffName}'s assigned POS outlet access changed.`
    case 'staff_permissions_changed':
      return `${staffName}'s custom permission exceptions changed.`
    case 'staff_mobile_access_changed':
      return `${staffName}'s manager mobile app access changed.`
    case 'staff_approval_pin_changed':
      return `${staffName}'s approval PIN changed.`
    case 'staff_password_changed':
      return `${staffName}'s sign-in password changed.`
    case 'staff_auth_linked':
      return `${staffName}'s sign-in account was linked.`
    default: {
      const changes = []
      if (before.name !== after.name && after.name) changes.push('name')
      if (before.email !== after.email && after.email) changes.push('email')
      if (changes.length) return `${staffName}'s ${changes.join(' and ')} changed.`
      return `${staffName}'s account details changed.`
    }
  }
}

/** @param {string} iso */
function fmt(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** @param {string} iso */
function fmtDate(iso) {
  const date = new Date(iso)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })
}

/** @param {number} bytes */
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ActivityLog({ restaurantMode = false }) {
  const access = useAccess()
  const { settings } = useSettings()
  const { user } = useAuth()
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const canClear = !restaurantMode && canAccessCapability(access, 'sync.manage')
  const [entries, setEntries] = useState(/** @type {StaffActivityEntryExpectedView[]} */ ([]))
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const [backupInfo, setBackupInfo] = useState(/** @type {StaffBackupInfoExpectedView|null} */ (null))
  const [showBackups, setShowBackups] = useState(false)
  const [auditError, setAuditError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setAuditError('')
    try {
      if (localAuthority) {
        // No local staff-access audit query exists yet. Never call cloud IPC
        // from a local Bar; say plainly what is available instead.
        setEntries([])
        setBackupInfo(null)
        setAuditError('Staff access history is stored in this Bar’s local audit log, but this screen does not read it yet. Use System Health for local status.')
        return
      }
      if (restaurantMode) {
        const result = /** @type {StaffAccessAuditResultExpectedView} */ (await window.api.users.getAccessAudit())
        if (result?.success === false) throw new Error(result.error || 'Could not load the staff access audit.')
        setEntries((result?.entries || []).map((row) => ({
          ...row,
          timestamp: row.created_at,
          description: formatRestaurantAuditEntry(row),
          user_name: row.actor_name || 'System or offline sync'
        })))
        setBackupInfo(null)
        return
      }
      const [log, info] = await Promise.all([
        window.api.activity.getAll(),
        window.api.backup.getInfo()
      ])
      setEntries(Array.isArray(log) ? log : [])
      setBackupInfo(info)
    } catch (error) {
      setEntries([])
      setAuditError((/** @type {StaffCaughtErrorExpectedView} */ (error))?.message || 'Could not load this activity record.')
    } finally {
      setLoading(false)
    }
  }, [restaurantMode, localAuthority])

  useEffect(() => {
    load()
  }, [load])

  const handleClear = async () => {
    if (!window.confirm('Clear all activity log entries? This cannot be undone.')) return
    await window.api.activity.clear()
    setEntries([])
  }

  const restaurantEntries = /** @type {StaffActivityEntryExpectedView[]} */ (restaurantMode ? entries : entries)
  const visibleFilters = restaurantMode ? RESTAURANT_AUDIT_FILTER_OPTIONS : FILTER_OPTIONS
  const filtered = filter === 'all'
    ? restaurantEntries
    : restaurantMode
      ? restaurantEntries.filter((entry) => filter === 'security' ? isRestaurantSecurityAudit(entry.action) : !isRestaurantSecurityAudit(entry.action))
      : restaurantEntries.filter((entry) => entry.action === filter)
  const grouped = filtered.reduce((accumulator, entry) => {
    const day = new Date(entry.timestamp).toDateString()
    if (!accumulator[day]) accumulator[day] = []
    accumulator[day].push(entry)
    return accumulator
  }, {})

  const lastBackup = backupInfo?.backups?.[0]

  return (
    <div className={restaurantMode ? 'restaurant-staff-audit' : ''}>
      {restaurantMode && (
        <div className="restaurant-staff-audit-note">
          <ShieldCheck size={17} />
          <span><strong>Server-backed access audit.</strong> It records staff account and access changes. Sales, stock, tips, and cash actions remain in their own ledgers.</span>
        </div>
      )}
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <div className="flex gap-1.5 flex-wrap">
          {visibleFilters.map((option) => (
            <button
              key={option.value}
              onClick={() => setFilter(option.value)}
              className={`text-xs px-3 py-1.5 rounded-full font-medium transition-colors ${
                filter === option.value
                  ? 'bg-green-600 text-white'
                  : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={load}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-green-600 px-3 py-1.5 bg-white border border-gray-200 rounded-lg hover:bg-green-50 transition-colors"
          >
            <RotateCcw size={12} /> Refresh
          </button>
          {canClear && entries.length > 0 && (
            <button
              onClick={handleClear}
              className="flex items-center gap-1.5 text-xs text-red-500 hover:text-red-700 px-3 py-1.5 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors"
            >
              <Trash2 size={12} /> Clear Log
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-400 text-sm">Loading {restaurantMode ? 'access audit' : 'activity'}...</div>
      ) : auditError ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4 text-sm text-amber-800">
          <p className="font-semibold">{restaurantMode ? 'Access audit is unavailable' : 'Activity is unavailable'}</p>
          <p className="mt-1">{auditError}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 text-gray-400">
          <ClipboardList size={40} className="mx-auto mb-3 opacity-30" />
          <p className="text-sm">{restaurantMode ? 'No staff access changes recorded yet' : 'No activity recorded yet'}</p>
          <p className="text-xs mt-1">{restaurantMode ? 'Adding, changing, suspending, or removing a staff account will appear here.' : 'Actions like check-ins, bookings and payments will appear here.'}</p>
        </div>
      ) : (
        <div className="space-y-6">
          {Object.entries(grouped).map(([day, dayEntries]) => (
            <div key={day}>
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2 px-1">
                {fmtDate(dayEntries[0].timestamp)}
                <span className="ml-2 text-gray-300 normal-case font-normal">
                  {dayEntries.length} event{dayEntries.length !== 1 ? 's' : ''}
                </span>
              </p>
              <div className="space-y-1">
                {dayEntries.map((entry) => {
                  // The fixed config object is indexed by persisted action strings; the fallback remains for unmapped actions.
                  const actionConfigByString = /** @type {Record<string, StaffActionConfigExpectedView|undefined>} */ (ACTION_CONFIG)
                  const config = actionConfigByString[entry.action] || {
                    icon: ClipboardList, color: 'text-gray-500', bg: 'bg-gray-50', label: entry.action
                  }
                  const Icon = config.icon
                  return (
                    <div key={entry.id} className="flex items-start gap-3 bg-white rounded-lg px-4 py-3 border border-gray-100 hover:border-gray-200 transition-colors">
                      <div className={`w-7 h-7 rounded-full ${config.bg} flex items-center justify-center flex-shrink-0 mt-0.5`}>
                        <Icon size={13} className={config.color} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-gray-800 leading-snug">{entry.description}</p>
                        <p className="text-xs text-gray-400 mt-0.5">
                          {fmt(entry.timestamp)}
                          {entry.user_name && entry.user_name !== 'System' && (
                            <span className="ml-2 text-gray-400">· {entry.user_name}</span>
                          )}
                        </p>
                      </div>
                      <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ${config.bg} ${config.color} font-medium`}>
                        {config.label}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {!restaurantMode && <div className="mt-6 border border-gray-200 rounded-xl overflow-hidden">
        <button
          onClick={() => setShowBackups(!showBackups)}
          className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-gray-100 transition-colors"
        >
          <div className="flex items-center gap-2 text-sm font-medium text-gray-700">
            <FolderOpen size={15} className="text-green-600" />
            Automatic Backups
            {lastBackup ? (
              <span className="text-xs text-gray-400 font-normal ml-1">· Last backup {new Date(lastBackup.created).toLocaleString()}</span>
            ) : (
              <span className="text-xs text-gray-400 font-normal ml-1">· No backups yet</span>
            )}
          </div>
          {showBackups ? <ChevronUp size={15} className="text-gray-400" /> : <ChevronDown size={15} className="text-gray-400" />}
        </button>

        {showBackups && (
          <div className="px-4 py-3 bg-white">
            <p className="text-xs text-gray-500 mb-3">
              Backups run automatically on startup, every hour, and after each check-in or check-out. The 10 most recent backups are kept.
            </p>
            {/* Keep the original comparison: optional chaining yields undefined when absent, and JavaScript's `undefined > 0` is false. */}
            {/** @type {number} */ (backupInfo?.backups?.length) > 0 ? (
              <div className="space-y-1.5 mb-3">
                {/** @type {StaffBackupInfoExpectedView} */ (backupInfo).backups.map((backup, index) => (
                  <div key={backup.name} className="flex items-center justify-between text-xs text-gray-600 bg-gray-50 rounded px-3 py-2">
                    <div className="flex items-center gap-2">
                      {index === 0 && (
                        <span className="bg-green-100 text-green-700 px-1.5 py-0.5 rounded text-[10px] font-medium">Latest</span>
                      )}
                      <span className="font-mono text-gray-500">{backup.name.replace('backup-', '').replace('.json', '').replace(/-/g, ' ').trim()}</span>
                    </div>
                    <span className="text-gray-400">{fmtSize(backup.size)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-400 mb-3 italic">No backups found yet.</p>
            )}
            <button
              onClick={() => window.api.backup.openFolder()}
              className="flex items-center gap-2 text-xs text-green-600 hover:text-green-800 px-3 py-2 bg-green-50 rounded-lg hover:bg-green-100 transition-colors"
            >
              <FolderOpen size={13} /> Open backups folder
            </button>
          </div>
        )}
      </div>}
    </div>
  )
}

function RolesAndPermissions({ restaurantMode = false }) {
  const access = useAccess()
  const roles = getRoleOptions().filter((role) => role.value !== 'super_admin' && (!restaurantMode || !['receptionist', 'operations'].includes(role.value)))

  return (
    <div className={`space-y-4 ${restaurantMode ? 'restaurant-staff-roles' : ''}`}>
      <div className="restaurant-staff-roles-intro bg-white rounded-2xl shadow-sm p-5">
        <div className="flex items-center gap-3 mb-3">
          <Users2 size={18} className="text-green-600" />
          <div>
            <h2 className="text-base font-semibold text-gray-800">{restaurantMode ? 'Service role templates' : 'Role Templates'}</h2>
            <p className="text-sm text-gray-500 mt-1">{restaurantMode ? 'Choose the least access needed for the job. Restaurant & Bar controls are shown here; the server enforces every assignment.' : 'Use these templates when assigning staff. Plan-limited modules are hidden automatically when the current subscription does not include them.'}</p>
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {roles.map((role) => {
          const snapshot = buildCapabilitySnapshot({
            role: role.value,
            features: access?.features || {}
          })
          const blocked = Object.keys(snapshot.blockedByFeature || {})
          const visibleBlocked = blocked.filter((capability) => !restaurantMode || RESTAURANT_CAPABILITY_KEYS.has(capability))
          return (
            <div key={role.value} className={`restaurant-staff-role-card rounded-2xl border p-5 bg-white shadow-sm ${access?.role === role.value ? 'border-green-300' : 'border-gray-200'}`}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-semibold text-gray-800">{staffRoleLabel(role.value, restaurantMode)}</p>
                  <p className="text-sm text-gray-500 mt-1">{roleDescription(role.value, restaurantMode)}</p>
                </div>
                <span className={`text-xs px-2 py-1 rounded-full ${roleTone(role.value)}`}>
                  {visibleCapabilityEntries(snapshot, restaurantMode).length} live permissions
                </span>
              </div>

              <div className="flex flex-wrap gap-2 mt-4">
                {staffRoleHighlights(role.value, restaurantMode).map((highlight) => (
                  <span key={highlight} className="text-xs bg-gray-100 text-gray-600 px-2 py-1 rounded-full">{highlight}</span>
                ))}
              </div>

              <div className="mt-4">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Key access</p>
                <div className="flex flex-wrap gap-2">
                  {visibleCapabilityEntries(snapshot, restaurantMode)
                    .slice(0, 10)
                    .map(([capability]) => (
                      <span key={capability} className="text-xs bg-green-50 text-green-700 px-2 py-1 rounded-full">
                        {CAPABILITY_LABELS[capability]}
                      </span>
                    ))}
                </div>
              </div>

              {visibleBlocked.length > 0 && (
                <div className="mt-4 p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <p className="text-xs font-semibold text-amber-800 uppercase tracking-wide">Unavailable on current plan</p>
                  <div className="flex flex-wrap gap-2 mt-2">
                      {visibleBlocked.slice(0, 6).map((capability) => (
                      <span key={capability} className="text-xs bg-white text-amber-700 px-2 py-1 rounded-full border border-amber-200">
                        {CAPABILITY_LABELS[capability]}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function Staff() {
  const [tab, setTab] = useState('staff')
  const [searchParams, setSearchParams] = useSearchParams()
  const features = useFeatures()
  const starterAccessLite = features?.staff_basic === true && features?.staff !== true
  const hasHotelRoles = features?.hotel_roles === true
  const access = useAccess()
  const { settings } = useSettings()
  const propertyType = settings?.property_type || settings?.business_type || 'lodge'
  const restaurantMode = isRestaurantOnly(propertyType)
  const barOnly = isBarOnlyMode(settings)

  const localAuthority = settings?.authority_mode === 'bar_local'
  const propertyLabel = barOnly ? 'bar' : restaurantMode ? 'restaurant' : 'lodge'
  const canViewPerformance = IS_LODGE_APP && canAccessCapability(access, 'staff.view')
  const showPerformanceTab = IS_LODGE_APP && canViewPerformance

  useEffect(() => {
    const tabParam = searchParams.get('tab')
    if (localAuthority) {
      setTab('staff')
      return
    }
    if (starterAccessLite) {
      setTab(tabParam === 'performance' && showPerformanceTab ? 'performance' : 'staff')
      return
    }
    if (tabParam) setTab(tabParam)
  }, [searchParams, starterAccessLite, showPerformanceTab, localAuthority])

  const tabs = [
    { key: 'staff', label: starterAccessLite ? 'User Accounts' : 'Staff Members', icon: User },
    ...(showPerformanceTab ? [{ key: 'performance', label: 'Performance', icon: BarChart3 }] : []),
    ...(!localAuthority && !starterAccessLite ? [{ key: 'roles', label: restaurantMode ? 'Service roles & access' : 'Roles & Permissions', icon: ShieldCheck }] : []),
    ...(!localAuthority && !starterAccessLite && hasHotelRoles && !restaurantMode ? [{ key: 'hotel-roles', label: 'Hotel Roles', icon: Briefcase }] : []),
    ...(!localAuthority && !starterAccessLite ? [{ key: 'activity', label: restaurantMode ? 'Access audit' : 'Activity Log', icon: ClipboardList }] : [])
  ]

  return (
    <div className={`mx-auto flex max-w-7xl flex-col gap-6 ${restaurantMode ? 'restaurant-staff-workspace' : ''}`}>
      <div className="bb-page-header">
        <div>
          <p className={`text-xs font-semibold uppercase tracking-[0.22em] ${restaurantMode ? 'restaurant-staff-kicker' : 'text-emerald-700/70'}`}>{barOnly ? 'Bar operations' : restaurantMode ? 'Restaurant operations' : 'People & Access'}</p>
          <h1 className="bb-page-header-title mt-2">{starterAccessLite ? 'Users & Access' : barOnly ? 'Your bar team' : restaurantMode ? 'Your service team' : 'Staff'}</h1>
          <p className="bb-page-header-subtitle">
            {starterAccessLite ? 'Manage the two user accounts included with Starter. Invite, reset, suspend, or reactivate a safe fixed role.' : barOnly ? 'Add cashiers, bartenders and managers, assign only the access they need, and keep every shift accountable.' : restaurantMode ? 'Add the people who run service, assign their access, and keep accountability clear.' : 'Manage your team, assign role templates, and review operational activity.'}
          </p>
        </div>
        <div className="hidden items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-2 text-xs md:flex">
          <ShieldCheck size={14} className="text-green-600" />
          <span className="text-slate-600">Current role: {staffRoleLabel(access?.role, restaurantMode)}</span>
        </div>
      </div>

      <div className={`bb-card flex gap-1 p-2 ${restaurantMode ? 'restaurant-staff-tabs' : ''}`}>
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => { setTab(key); setSearchParams({ tab: key }, { replace: true }) }}
            className={`flex items-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === key
                ? restaurantMode
                  ? 'restaurant-staff-tab-active text-white'
                  : 'bg-gradient-to-r from-emerald-500 to-green-600 text-white shadow-[0_10px_24px_rgba(22,101,52,0.24)]'
                : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'
            }`}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>

      {tab === 'staff' && <StaffMembers />}
      {tab === 'performance' && showPerformanceTab && <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading performance...</div>}><StaffProductivityPanel /></Suspense>}
      {!localAuthority && tab === 'roles' && <RolesAndPermissions restaurantMode={restaurantMode} />}
      {!localAuthority && tab === 'hotel-roles' && <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading...</div>}><HotelRolesConfig /></Suspense>}
      {!localAuthority && tab === 'activity' && <ActivityLog restaurantMode={restaurantMode} />}
    </div>
  )
}
